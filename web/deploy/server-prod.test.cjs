'use strict';
// Exercise the same three JS files as the image over loopback sockets. No production profile or secrets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');

test('网页生产入口在并发改稿时只接收同一版本的一份修改，跨账号和旧页写入均隔离', { timeout: 15000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moli-local-workspace-'));
  const servers = [];
  const originalEnv = { ...process.env };
  t.after(() => {
    for (const server of servers) { server.close(); server.closeAllConnections(); }
    for (const key of ['PORT', 'MOLI_DIST_DIR', 'MOLI_STORAGE_SECRET_FILE', 'MOLI_MEMBERSHIP_URL']) {
      if (key in originalEnv) process.env[key] = originalEnv[key];
      else delete process.env[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'storage-adapter'));
  fs.mkdirSync(path.join(dir, 'deploy'));
  for (const file of ['rainyun-s3.cjs', 'web-cloud-storage.cjs']) {
    fs.copyFileSync(path.join(__dirname, '../storage-adapter', file), path.join(dir, "storage-adapter", file));
  }
  fs.copyFileSync(path.join(__dirname, 'server-prod.cjs'), path.join(dir, 'deploy', 'server-prod.cjs'));
  const localUrl = (s) => 'http://127.0.0.1:' + s.address().port;
  const docs = new Map();
  const conditions = [];
  let counter = 0;
  const waiting = [];
  let race = false;
  const fixture = http.createServer(async (req, res) => {
    if (req.url === '/api/me') {
      const id = /^Bearer local-([AB])$/.exec(req.headers.authorization || '')?.[1];
      if (!id) return res.writeHead(401).end();
      return res.end(JSON.stringify({ user: { id } }));
    }
    if (!req.url.startsWith('/fixture/') || !req.url.endsWith('/workspace.json')) return res.writeHead(400).end();
    if (req.method === 'PUT') {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      const current = docs.get(req.url);
      const expected = req.headers['if-match'];
      const create = req.headers['if-none-match'];
      conditions.push([expected, create]);
      if (current ? current.etag !== expected : create !== '*') return res.writeHead(412).end();
      const etag = '"r' + (++counter) + '"';
      docs.set(req.url, { body, etag });
      return res.writeHead(200, { etag }).end();
    }
    const old = docs.get(req.url);
    if (!old) return res.writeHead(404).end();
    if (race && req.method === 'HEAD') {
      // Let both writers see the same version. The PUT precondition must still resolve the race.
      waiting.push(res);
      if (waiting.length === 2) {
        race = false;
        for (const r of waiting) r.writeHead(200, { etag: old.etag }).end();
      }
      return;
    }
    res.writeHead(200, { etag: old.etag }).end(old.body);
  });
  servers.push(fixture);
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const stub = path.join(dir, 'fixture.env');
  fs.writeFileSync(stub, ['MOLI_S3_BUCKET=fixture', 'MOLI_S3_ENDPOINT=' + localUrl(fixture),
    'MOLI_S3_ACCESS_KEY=local-test', 'MOLI_S3_SECRET_KEY=local-test'].join('\n'));
  Object.assign(process.env, {
    PORT: '0', MOLI_STORAGE_SECRET_FILE: stub, MOLI_MEMBERSHIP_URL: localUrl(fixture),
    MOLI_DIST_DIR: path.join(__dirname, '../moli-web/dist')
  });
  const listen = http.Server.prototype.listen;
  let site;
  try {
    // Keep this test local even though the real container serves all interfaces.
    http.Server.prototype.listen = function () {
      site = this;
      servers.push(site);
      return listen.call(this, 0, '127.0.0.1');
    };
    require(path.join(dir, 'deploy', 'server-prod.cjs'));
  } finally { http.Server.prototype.listen = listen; }
  await once(site, 'listening');
  const url = localUrl(site);
  const route = url + '/reignix/api/web-storage/workspace';
  async function client(id, data) {
    const res = await fetch(route, { method: data ? 'PUT' : 'GET',
      headers: { Authorization: 'Bearer local-' + id, 'Content-Type': 'application/json' },
      body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(4000) });
    return { status: res.status, json: await res.json() };
  }
  const make = (content, baseEtag = null) => ({
    schemaVersion: 3, baseEtag, scriptEpisodes: [{ id: 's', title: '第一集', content: '分集稿' }],
    novelProjects: [{ id: 'n', kind: 'short', title: '测试', genre: '', premise: '', characters: '',
      updatedAt: new Date().toISOString(), chapters: [{ id: 'c', title: '首章', content }] }]
  });
  assert.equal((await fetch(url + '/healthz')).status, 200);
  if (fs.existsSync(path.join(process.env.MOLI_DIST_DIR, 'index.html'))) {
    const index = await (await fetch(url + '/')).text();
    const asset = index.match(/src=["']([^"']+\.js)["']/)?.[1];
    assert.ok(asset);
    assert.equal((await fetch(new URL(asset, url))).status, 200);
  }
  assert.equal((await client('invalid')).status, 401);
  assert.equal((await client('A')).json.exists, false);
  const first = await client('A', make('原件'));
  assert.equal(first.status, 200);
  assert.equal((await client('B')).json.exists, false);
  assert.equal((await client('A', make('旧页'))).status, 409);
  const before = (await client('A')).json;
  assert.equal(before.etag, first.json.etag);
  race = true;
  const revisions = ['手改甲', '手改乙'];
  const answers = await Promise.all(revisions.map((text) => client('A', make(text, before.etag))));
  assert.deepEqual(answers.map((x) => x.status).sort(), [200, 409]);
  const last = (await client('A')).json;
  assert.equal(last.workspace.novelProjects[0].chapters[0].content, revisions[answers.findIndex((x) => x.status === 200)]);
  assert.equal(last.workspace.scriptEpisodes[0].content, '分集稿');
  assert.deepEqual(conditions, [[undefined, '*'], [before.etag, undefined], [before.etag, undefined]]);
  assert.equal((await client('A', make('延迟回包', before.etag))).status, 409);
  assert.equal((await client('A')).json.etag, last.etag);
});
