'use strict';
// node --test cloud-sync.test.cjs ../storage-adapter/*.test.cjs
// 编译实际 TS，以内存 localStorage 和替代 fetch 驱动，无真实凭据、浏览器档案或网络。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const vm = require('node:vm');
const { buildSync } = require('esbuild');
const { WebCloudStorageService } = require('../storage-adapter/web-cloud-storage.cjs');

const js = buildSync({
  absWorkingDir: __dirname,
  stdin: { contents: "export * from './src/services/cloudSync'; export * from './src/services/api';", resolveDir: __dirname },
  bundle: true, platform: 'node', write: false, format: 'cjs', external: ['vue']
}).outputFiles[0].text;

function fixture(storage) {
  const data = new Map();
  const calls = [];
  const timers = new Map();
  let timer = 0;
  const local = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, val) => data.set(key, String(val)),
    removeItem: (key) => data.delete(key)
  };
  const context = {
    module: { exports: {} }, localStorage: local, AbortSignal,
    require: (key) => { assert.equal(key, 'vue'); return { ref: (value) => ({ value }) }; },
    window: { setTimeout(fn) { timers.set(++timer, fn); return timer; }, clearTimeout(n) { timers.delete(n); } },
    fetch: async (url, opts) => {
      assert.ok(url.startsWith('/reignix/api/'));
      if (storage) {
        assert.equal(url, '/reignix/api/web-storage/workspace');
        const id = /^Bearer offline-([A-Z])$/.exec(opts.headers.Authorization)?.[1];
        assert.ok(id);
        try {
          const value = opts.method === 'PUT'
            ? await storage.saveWorkspace(id, JSON.parse(opts.body))
            : await storage.loadWorkspace(id);
          return { ok: true, status: 200, json: async () => value };
        } catch (err) {
          if (!err.status) throw err;
          return { ok: false, status: err.status, json: async () => ({ error: { code: err.code, message: err.message } }) };
        }
      }
      const { promise, resolve } = Promise.withResolvers();
      calls.push({
        url, method: opts.method, body: opts.body && JSON.parse(opts.body),
        reply: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body })
      });
      return promise;
    }
  };
  vm.runInNewContext(js, context);
  const app = context.module.exports;
  const login = (id) => { app.saveSession('offline-' + id, { id }); app.bindWorkspace(id); };
  login('A');
  return { app, data, local, login, calls, timers };
}
const chapter = { id: 'c1', title: '第一章', content: '  雨停了。\n\n' };
const episode = { id: 'e1', title: '第一集', content: '1-1 天台 日 外\n△雨停。' };
const book = (name) => ({
  id: 'book-1', kind: 'long', title: name, genre: '日常', premise: '送伞', characters: '母女',
  updatedAt: '2026-12-12', chapters: [{ ...chapter, content: name + '正文' }]
});
const novels = (name) => JSON.stringify([book(name)]);
const stored = (name, etag = '"rev1"') => ({
  exists: true, etag, workspace: { schemaVersion: 2, novelProjects: [book(name)], scriptEpisodes: [episode], scriptTitle: '第一部', scriptStyle: 'interactive' }
});
const saved = (etag) => ({ ok: true, etag, savedAt: '2026-12-12', bytes: 123 });
const flush = () => new Promise((resolve) => setImmediate(resolve));

const broken = [
  { novelProjects: [book('甲'), book('乙')] },
  { novelProjects: [{ ...book('甲'), kind: 'other' }] },
  { novelProjects: [{ ...book('甲'), chapters: null }] },
  { novelProjects: [{ ...book('甲'), chapters: [chapter, chapter] }] },
  { novelProjects: [{ ...book('甲'), chapters: [{ ...chapter, content: {} }] }] },
  { novelProjects: [{ ...book('甲'), chapters: [{ ...chapter, title: null }] }] },
  { novelProjects: [{ ...book('甲'), chapters: [{ ...chapter, id: ' ' }] }] },
  { scriptEpisodes: [null] },
  { scriptEpisodes: [episode, episode] },
  { scriptEpisodes: [{ ...episode, id: 9 }] },
  { scriptEpisodes: [{ ...episode, title: [] }] },
  { scriptEpisodes: [{ ...episode, content: false }] }
];

test('嵌套云档或导入损坏时，整份拒绝，不覆盖本地小说、剧本、规则与待同步状态', async () => {
  const { app, data, calls } = fixture();
  data.set(app.LS_KEYS.novels, novels('本机好稿'));
  data.set(app.LS_KEYS.scripts, JSON.stringify([episode]));
  data.set(app.LS_KEYS.customRules, '原规则');
  data.set(app.LS_KEYS.pending, '{"etag":"old"}');
  const before = [...data];
  for (const changes of broken) {
    const response = stored('云端替换');
    Object.assign(response.workspace, changes, { settings: { customRules: '新规则' } });
    assert.throws(() => app.applyWorkspaceToLocal(response.workspace), /未写入/);
    const result = app.hydrateWorkspaceFromCloud(true);
    calls.at(-1).reply(response);
    assert.equal(await result, false);
    assert.equal(app.cloudSyncState.value, 'error');
    assert.deepEqual([...data], before);
    assert.equal(app.cloudHydrationTick.value, 0);
  }
});

test('本机小说或剧本嵌套损坏时，其他模块触发全量同步也不能发出请求', async () => {
  for (const changes of broken) {
    const { app, data, calls } = fixture();
    const books = JSON.stringify(changes.novelProjects ?? [book('未动')]);
    const scripts = JSON.stringify(changes.scriptEpisodes ?? [episode]);
    data.set(app.LS_KEYS.novels, books);
    data.set(app.LS_KEYS.scripts, scripts);
    assert.throws(() => app.collectLocalWorkspaceSnapshot(), /未写入/);
    assert.equal(await app.pushWorkspaceToCloudNow('更新设置'), null);
    assert.equal(app.cloudSyncState.value, 'error');
    assert.equal(calls.length, 0);
    assert.equal(data.get(app.LS_KEYS.novels), books);
    assert.equal(data.get(app.LS_KEYS.scripts), scripts);
  }
});

test('旧档、未开稿的章节与分集、跨书相同章号以及额外字段可无损往返', async () => {
  const { app, data, calls } = fixture();
  const blank = { id: 'c2', title: '', content: '', note: '保留' };
  const books = [
    { id: 'a', kind: 'short', chapters: [chapter, blank] },
    { id: 'b', kind: 'long', chapters: [chapter] },
    { id: 'c', kind: 'short', chapters: [] }
  ];
  for (const schemaVersion of [undefined, 1, 2, 3]) {
    app.applyWorkspaceToLocal({ schemaVersion, novelProjects: books, scriptEpisodes: [episode, blank] });
    assert.equal(data.get(app.LS_KEYS.novels), JSON.stringify(books));
    assert.equal(data.get(app.LS_KEYS.scripts), JSON.stringify([episode, blank]));
  }
  assert.equal(app.cloudHydrationTick.value, 4);
  const put = app.pushWorkspaceToCloudNow();
  await flush();
  assert.deepEqual(calls[0].body.novelProjects, books);
  assert.deepEqual(calls[0].body.scriptEpisodes, [episode, blank]);
  calls[0].reply(saved('"v1"'));
  assert.ok(await put);
  assert.equal(app.cloudHydrationTick.value, 4);
});

test('前端 API 到存储服务往返，两个客户端争写时保留本地分支，备份确认后才拉取新稿', async () => {
  const memory = new Map();
  let n = 0;
  const storage = new WebCloudStorageService({ s3: {
    async getObject({ key }) { return memory.get(key) ?? { exists: false, status: 404 }; },
    async headObject({ key }) { return memory.get(key) ?? { exists: false, status: 404 }; },
    async putObject({ key, body, baseEtag }) {
      assert.equal(baseEtag, memory.get(key)?.etag ?? null);
      const obj = { exists: true, body, etag: '"v' + (++n) + '"' };
      memory.set(key, obj);
      return obj;
    }
  } });
  const a = fixture(storage);
  const b = fixture(storage);
  assert.equal(await a.app.hydrateWorkspaceFromCloud(), false);
  a.data.set(a.app.LS_KEYS.scriptStyle, 'interactive');
  a.data.set(a.app.LS_KEYS.novels, novels('初稿'));
  assert.ok(await a.app.pushWorkspaceToCloudNow());
  assert.equal(await b.app.hydrateWorkspaceFromCloud(), true);
  assert.equal(b.data.get(b.app.LS_KEYS.scriptStyle), 'interactive');
  a.data.set(a.app.LS_KEYS.novels, novels('新版'));
  assert.ok(await a.app.pushWorkspaceToCloudNow());
  b.data.set(b.app.LS_KEYS.novels, novels('分支'));
  assert.equal(await b.app.pushWorkspaceToCloudNow(), null);
  assert.equal(b.app.cloudSyncState.value, 'error');
  assert.equal(await b.app.hydrateWorkspaceFromCloud(), false);
  assert.match(b.data.get(b.app.LS_KEYS.novels), /分支/);
  assert.equal(await b.app.hydrateWorkspaceFromCloud(true), true);
  assert.match(b.data.get(b.app.LS_KEYS.novels), /新版/);
  b.login('B');
  assert.equal(await b.app.hydrateWorkspaceFromCloud(), false);
  assert.equal(b.app.collectLocalWorkspaceSnapshot().novelProjects.length, 0);
});

test('换账号隔离作品、对话、规则，撤销旧定时器，保留无归属旧键和原账号未同步稿', async () => {
  const { app, data, login, calls, timers } = fixture();
  data.set('moli_web_novel_projects_v1', '旧手稿');
  data.set(app.LS_KEYS.novels, novels('第1稿'));
  data.set(app.LS_KEYS.xiaoyuChat, '对话');
  data.set(app.LS_KEYS.customRules, '规则');
  app.scheduleCloudSync();
  assert.equal(timers.size, 1);
  login('B');
  assert.equal(timers.size, 0);
  assert.equal(app.collectLocalWorkspaceSnapshot().novelProjects.length, 0);
  assert.equal(data.get(app.LS_KEYS.xiaoyuChat), undefined);
  assert.equal(app.getUserCustomRules(), '');
  login('A');
  assert.equal(await app.hydrateWorkspaceFromCloud(), false);
  assert.equal(data.get(app.LS_KEYS.novels), novels('第1稿'));
  assert.equal(data.get('moli_web_novel_projects_v1'), '旧手稿');
  assert.equal(calls.length, 0);
});

test('拉取中切换账户与旧保存回执不能写入新会话', async () => {
  const { app, login, calls, data } = fixture();
  const get = app.hydrateWorkspaceFromCloud();
  login('B');
  calls[0].reply(stored('A'));
  assert.equal(await get, false);
  assert.equal(data.has(app.LS_KEYS.novels), false);
  const put = app.pushWorkspaceToCloudNow();
  await flush();
  login('C');
  calls[1].reply(saved('B'));
  assert.equal(await put, null);
  assert.equal(app.cloudLastSavedAt.value, '');
  assert.equal(app.cloudSyncState.value, 'idle');
});

test('旧响应不得覆盖较新拉取、拉取期间的编辑或者损坏存档', async () => {
  const { app, calls, data } = fixture();
  const first = app.hydrateWorkspaceFromCloud();
  const second = app.hydrateWorkspaceFromCloud();
  calls[1].reply(stored('新'));
  assert.equal(await second, true);
  calls[0].reply(stored('旧'));
  assert.equal(await first, false);
  assert.match(data.get(app.LS_KEYS.novels), /新/);
  const editing = app.hydrateWorkspaceFromCloud();
  data.set(app.LS_KEYS.novels, novels('手改'));
  app.scheduleCloudSync();
  calls[2].reply(stored('旧'));
  assert.equal(await editing, false);
  assert.match(data.get(app.LS_KEYS.novels), /手改/);
  assert.equal(app.cloudSyncState.value, 'saving');
  data.set(app.LS_KEYS.novels, '{');
  assert.equal(await app.pushWorkspaceToCloudNow(), null);
  assert.equal(calls.length, 3);
  assert.equal(app.cloudSyncState.value, 'error');
});

test('空档、失败、错误架构和本机空间不足彼此区分，部分写入回滚', async () => {
  const { app, calls, data, local } = fixture();
  const p = app.hydrateWorkspaceFromCloud();
  calls[0].reply({ exists: false, workspace: null });
  assert.equal(await p, false);
  assert.equal(app.cloudSyncState.value, 'idle');
  const bad = app.hydrateWorkspaceFromCloud();
  calls[1].reply({ error: { message: '测试中断' } }, 503);
  assert.equal(await bad, false);
  assert.equal(app.cloudSyncState.value, 'error');
  assert.match(app.cloudSyncMessage.value, /测试中断/);
  const broken = app.hydrateWorkspaceFromCloud();
  calls[2].reply({ exists: true, etag: 'v', workspace: { schemaVersion: 300 } });
  assert.equal(await broken, false);
  assert.equal(app.cloudSyncState.value, 'error');
  data.set(app.LS_KEYS.novels, novels('第1稿'));
  const set = local.setItem;
  local.setItem = (k,v) => { if (k === app.LS_KEYS.scripts) throw new Error('quota'); set(k,v); };
  const rollback = app.hydrateWorkspaceFromCloud();
  calls[3].reply(stored('不完整'));
  assert.equal(await rollback, false);
  assert.equal(data.get(app.LS_KEYS.novels), novels('第1稿'));
  assert.match(app.cloudSyncMessage.value, /存储空间/);
});

test('连续保存串行提交，前次回执不能宣告新稿已同步，冲突保留本地稿', async () => {
  const { app, data, calls } = fixture();
  const p = app.hydrateWorkspaceFromCloud();
  calls[0].reply(stored('旧'));
  assert.equal(await p, true);
  data.set(app.LS_KEYS.novels, novels('第1稿'));
  const save1 = app.pushWorkspaceToCloudNow();
  await flush();
  assert.equal(calls[1].body.baseEtag, '"rev1"');
  assert.equal(calls[1].body.scriptStyle, 'interactive');
  data.set(app.LS_KEYS.novels, novels('第2稿'));
  const save2 = app.pushWorkspaceToCloudNow();
  assert.equal(calls.length, 2);
  calls[1].reply(saved('"rev2"'));
  assert.equal(await save1, null);
  await flush();
  assert.equal(app.cloudSyncState.value, 'saving');
  assert.equal(calls[2].body.baseEtag, '"rev2"');
  assert.deepEqual(calls[2].body.novelProjects, [book('第2稿')]);
  calls[2].reply(saved('"rev3"'));
  assert.equal((await save2).etag, '"rev3"');
  assert.equal(app.hasPendingEdits(), false);
  data.set(app.LS_KEYS.novels, novels('第3稿'));
  const save3 = app.pushWorkspaceToCloudNow();
  await flush();
  calls[3].reply({ error: { message: '版本冲突' } }, 409);
  assert.equal(await save3, null);
  assert.equal(app.hasPendingEdits(), true);
  assert.equal(await app.hydrateWorkspaceFromCloud(), false);
  assert.equal(data.get(app.LS_KEYS.novels), novels('第3稿'));
  assert.equal(calls.length, 4);
});

test('两条文本通道保留模型截断原因，退出响应不会注销后来登录者', async () => {
  const { app, calls, login } = fixture();
  const choice = { finish_reason: 'length', message: { content: '半句' } };
  const assistant = app.sendAssistantMessage([]);
  calls[0].reply({ completion: { choices: [choice] } });
  assert.equal((await assistant).finishReason, 'length');
  const model = app.runCreditTextModel({ model: 'offline', messages: [] });
  calls[1].reply({ result: { choices: [choice] } });
  assert.equal((await model).finishReason, 'length');
  const logout = app.logoutAccount();
  login('B');
  calls[2].reply({ ok: true });
  await logout;
  assert.equal(app.getSavedUser().id, 'B');
});

test('本机坏档可导出当前账号原文，显式恢复仍拒绝覆盖拉取期间的改动', async () => {
  const { app, data, calls, login } = fixture();
  data.set(app.LS_KEYS.novels, novels('另一账号作品'));
  login('B');
  const raw = '[{"id": "坏档里的原文"';
  data.set(app.LS_KEYS.novels, raw);
  data.set(app.LS_KEYS.scripts, JSON.stringify([episode]));
  data.set(app.LS_KEYS.xiaoyuChat, '私人对话');
  const backup = app.localBackup();
  assert.equal(backup.kind, 'recovery');
  assert.equal(backup.data.recoveryFields.novels, raw);
  assert.equal(backup.data.recoveryFields.scripts, JSON.stringify([episode]));
  assert.doesNotMatch(JSON.stringify(backup), /另一账号作品|私人对话|offline-/);
  assert.throws(() => app.applyWorkspaceToLocal(backup.data));
  assert.equal(await app.hydrateWorkspaceFromCloud(), false);
  assert.equal(calls.length, 0);
  const get = app.hydrateWorkspaceFromCloud(true);
  data.set(app.LS_KEYS.novels, raw + '手改');
  calls[0].reply(stored('云稿'));
  assert.equal(await get, false);
  assert.equal(data.get(app.LS_KEYS.novels), raw + '手改');
  const recover = app.hydrateWorkspaceFromCloud(true);
  calls[1].reply(stored('云稿'));
  assert.equal(await recover, true);
  assert.equal(app.localBackup().kind, 'workspace');
  assert.equal(data.get(app.LS_KEYS.novels), novels('云稿'));
});
