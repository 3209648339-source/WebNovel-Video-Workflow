'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { WebCloudStorageService } = require('./web-cloud-storage.cjs');
const { RainyunS3Client } = require('./rainyun-s3.cjs');

function fakeStorage() {
  let counter = 0;
  const objects = new Map();
  const s3 = {
    async headObject({key}) {
      return objects.has(key) ? { exists: true, status: 200, etag: objects.get(key).etag } : { exists: false, status: 404 };
    },
    async getObject({key}) { return objects.get(key) ?? { exists: false, status: 404 }; },
    async putObject({ key, body, baseEtag }) {
      if (baseEtag !== (objects.get(key)?.etag ?? null)) throw Object.assign(new Error('conflict'), { status: 409 });
      const etag = '"rev-' + (++counter) + '"';
      objects.set(key, { exists: true, body, etag });
      return { etag };
    }
  };
  return { service: new WebCloudStorageService({ s3 }), s3 };
}
const chapter = { id: 'c1', title: '第一章', content: '雨停了。' };
const book = { id: 'n', title: '雨', kind: 'short', genre: '日常', characters: '', premise: '', chapters: [chapter] };
const episode = { id: 'e', title: '第一集', content: '1-1 天台 日 外' };
const data = { schemaVersion: 3, scriptStyle: 'interactive', novelProjects: [book], scriptEpisodes: [episode] };

test('直接提交损坏的新版存档、重复编号或降级覆写时，旧稿与对象版本保持不变', async () => {
  const { service, s3 } = fakeStorage();
  const stored = await service.saveWorkspace('A', data);
  const before = await service.loadWorkspace('A');
  let writes = 0;
  s3.putObject = async () => { writes++; throw new Error('写入存储前应拒绝损坏数据'); };
  const malformed = [
    { novelProjects: [book, book] },
    { novelProjects: [{ ...book, chapters: [chapter, chapter] }] },
    { novelProjects: [{ ...book, chapters: [{ ...chapter, content: null }] }] },
    { novelProjects: [{ ...book, chapters: [{ ...chapter, id: ' ' }] }] },
    { novelProjects: [{ ...book, chapters: [{ ...chapter, title: false }] }] },
    { novelProjects: [{ ...book, kind: 'unknown' }] },
    { novelProjects: [{ ...book, characters: {} }] },
    { scriptEpisodes: [episode, episode] },
    { scriptEpisodes: [{ ...episode, content: [] }] },
    { scriptEpisodes: [{ ...episode, title: null }] },
    { scriptEpisodes: [null] }
  ];
  for (const invalid of malformed) {
    await assert.rejects(service.saveWorkspace('B', { ...data, ...invalid }), { status: 400, code: 'WEB_STORAGE_INVALID' });
    for (const schemaVersion of [undefined, 1, 2, 3]) {
      const request = { ...data, ...invalid, schemaVersion, baseEtag: stored.etag };
      await assert.rejects(service.saveWorkspace('A', request), { status: 400, code: 'WEB_STORAGE_INVALID' });
    }
  }
  assert.equal(writes, 0);
  assert.deepEqual(await service.loadWorkspace('A'), before);
  assert.equal((await service.loadWorkspace('B')).exists, false);
});

test('兼容旧版首次建档和不同小说独立章号，新建的空正文原样保存', async () => {
  const { service } = fakeStorage();
  const blank = { id: 'c2', title: '', content: '', extra: '保留' };
  const books = [
    { id: 'book-1', kind: 'short', chapters: [chapter, blank] },
    { id: 'book-2', kind: 'long', chapters: [chapter] }
  ];
  for (const schemaVersion of [undefined, 1, 2, 3]) {
    const id = 'reader-' + String(schemaVersion);
    await service.saveWorkspace(id, { schemaVersion, novelProjects: books, scriptEpisodes: [blank] });
    const { workspace } = await service.loadWorkspace(id);
    assert.deepEqual(workspace.novelProjects, books);
    assert.deepEqual(workspace.scriptEpisodes, [blank]);
  }
});

test('旧工作区可读，新存档完整保留互动剧本、长设置和超百份方案，分账号存储', async () => {
  const { service, s3 } = fakeStorage();
  await s3.putObject({ key: service.workspaceKey('A'), body: Buffer.from(JSON.stringify({ ...data, schemaVersion: 2 })), baseEtag: null });
  const old = await service.loadWorkspace('A');
  assert.equal(old.workspace.schemaVersion, 2);
  const update = await service.saveWorkspace('A', {
    ...data, baseEtag: old.etag, videoPlans: Array.from({length: 101}, (_,i) => ({id:i})),
    settings: { customRules: '文'.repeat(200001) }
  });
  const next = await service.loadWorkspace('A');
  assert.equal(next.etag, update.etag);
  assert.equal(next.workspace.schemaVersion, 3);
  assert.equal(next.workspace.scriptStyle, 'interactive');
  assert.equal(next.workspace.videoPlans.length, 101);
  assert.equal(next.workspace.settings.customRules.length, 200001);
  assert.equal(next.workspace.baseEtag, undefined);
  assert.equal((await service.loadWorkspace('B')).exists, false);
});

test('首次并发创建只接受一次，失效和缺失版本无法覆盖已有手稿', async () => {
  const { service } = fakeStorage();
  const results = await Promise.allSettled([service.saveWorkspace('A', data), service.saveWorkspace('A', data)]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(results.find(x => x.status === 'rejected').reason.status, 409);
  const before = await service.loadWorkspace('A');
  for (const baseEtag of [null, undefined, '"stale"']) {
    await assert.rejects(service.saveWorkspace('A', { ...data, baseEtag }), { code: 'WORKSPACE_CONFLICT' });
  }
  assert.equal((await service.loadWorkspace('A')).etag, before.etag);
});

test('版本服务异常、超限、空对象、损坏字段和未知版本都不写入', async () => {
  const { service, s3 } = fakeStorage();
  for (const payload of [{}, { ...data, schemaVersion: 4 }, { ...data, scriptStyle: 'invalid' },
      { ...data, settings: { checkedDays: [{}] } }, { ...data, baseEtag: '*' }, { ...data, baseEtag: 'a\nb' }]) {
    await assert.rejects(service.saveWorkspace('A', payload), { status: 400 });
  }
  await assert.rejects(service.saveWorkspace('A', { ...data, scriptTitle: 'a'.repeat(15*1024*1024) }), { status: 413 });
  s3.headObject = async () => ({exists: false, status: 403});
  await assert.rejects(service.saveWorkspace('A', data), { status: 503 });
  assert.equal((await service.loadWorkspace('A')).exists, false);
});

test('S3 条件写入区分新建和更新，冲突响应转换为业务错误，普通上传不加条件', async () => {
  const client = new RainyunS3Client({ endpoint: 'https://offline.example', region: 'offline', accessKey:'fake', secretKey:require('node:crypto').randomBytes(32).toString('hex') });
  const calls = [];
  client._send = async ({extraHeaders}) => {
    calls.push(extraHeaders);
    return { ok: calls.length <= 3, status: calls.length <= 3 ? 200 : 412, headers: { etag: '"ok"' } };
  };
  const obj = { bucket: 'test-private', key: 'a/b.json', body: Buffer.from('{}') };
  await client.putObject({ ...obj, baseEtag:null });
  await client.putObject({ ...obj, baseEtag:'"rev1"' });
  await client.putObject(obj);
  await assert.rejects(client.putObject({ ...obj, baseEtag:'"stale"' }), { code:'WORKSPACE_CONFLICT', status:409 });
  assert.equal(calls[0]['if-none-match'], '*');
  assert.equal(calls[1]['if-match'], '"rev1"');
  assert.equal(calls[2]['if-match'], undefined);
  assert.equal(calls[2]['if-none-match'], undefined);
});
