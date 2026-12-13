'use strict';
const { REFERENCE_READ_ONLY } = require('./research-reference.cjs');
const fs = require('node:fs'),
  path = require('node:path'),
  zlib = require('node:zlib');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
// Stream the legacy top-level object one receipt at a time. Import commits as a
// single transaction before the obsolete JSON file is removed; no identity TTL.
function* legacyEntries(file) {
  const fd = fs.openSync(file, 'r'),
    decoder = new (require('node:string_decoder').StringDecoder)('utf8'),
    buffer = Buffer.alloc(65536);
  let started = false,
    ended = false,
    quoted = false,
    escape = false,
    depth = 0,
    part = '',
    afterComma = false;
  function* consume(text) {
    for (const c of text) {
      if (!started) {
        if (/\s/.test(c)) continue;
        if (c !== '{') fail('LEDGER_INVALID', '旧请求账本格式无效，已保留原件。');
        started = true;
        continue;
      }
      if (ended) {
        if (!/\s/.test(c)) fail('LEDGER_INVALID', '旧请求账本尾部无效，已保留原件。');
        continue;
      }
      if (!quoted && depth === 0 && (c === ',' || c === '}')) {
        if (part.trim()) {
          const pair = JSON.parse('{' + part + '}');
          const keys = Object.keys(pair);
          if (keys.length !== 1) fail('LEDGER_INVALID', '旧请求账本记录无效。');
          yield [keys[0], pair[keys[0]]];
        } else if (c === ',' || afterComma) fail('LEDGER_INVALID', '旧请求账本分隔无效。');
        part = '';
        afterComma = c === ',';
        if (c === '}') ended = true;
        continue;
      }
      part += c;
      if (quoted) {
        if (escape) escape = false;
        else if (c === '\\') escape = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        if (--depth < 0) fail('LEDGER_INVALID', '旧请求账本结构无效。');
      }
    }
  }
  try {
    let n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)))
      yield* consume(decoder.write(buffer.subarray(0, n)));
    yield* consume(decoder.end());
    if (!ended || quoted || depth) fail('LEDGER_INVALID', '旧请求账本不完整，已保留原件。');
  } finally {
    fs.closeSync(fd);
  }
}
class RequestLedger {
  constructor(db, dataDir, { maxResults = 256, maxResultBytes = 16 * 1024 * 1024 } = {}) {
    this.db = db;
    this.maxResults = maxResults;
    this.maxResultBytes = maxResultBytes;
    this.legacyCleanupPending = false;
    this.legacyCleanupError = null;
    db.exec(
      'CREATE TABLE IF NOT EXISTS request_ledger(key TEXT PRIMARY KEY,hash TEXT,pending INTEGER NOT NULL,at TEXT,result BLOB,project_id TEXT,result_expired INTEGER NOT NULL DEFAULT 0);CREATE TABLE IF NOT EXISTS request_ledger_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);'
    );
    const file = path.join(dataDir, 'requests-ledger.json');
    if (fs.existsSync(file)) {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [key, entry] of legacyEntries(file)) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            fail('LEDGER_INVALID', '旧请求回执无效，未跳过或覆盖。');
          const existing = db.prepare('SELECT hash FROM request_ledger WHERE key=?').get(key);
          if (existing) {
            if (existing.hash !== (entry.hash ?? null))
              fail('LEDGER_CONFLICT', '旧请求账本与已有请求身份冲突，已保留两份记录并停止启动。');
          } else this.put(key, entry);
        }
        db.prepare(
          'INSERT INTO request_ledger_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
        ).run('legacy_imported', new Date().toISOString());
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      try {
        fs.unlinkSync(file);
      } catch (e) {
        if (e.code !== 'ENOENT') {
          this.legacyCleanupPending = true;
          this.legacyCleanupError = e.code || 'LEDGER_CLEANUP';
        }
      }
    }
    this.prune();
  }
  get(key) {
    const row = this.db.prepare('SELECT * FROM request_ledger WHERE key=?').get(key);
    if (!row) return;
    let result;
    if (row.result !== null)
      try {
        result = JSON.parse(zlib.gunzipSync(row.result).toString('utf8'));
      } catch {
        fail('LEDGER_INVALID', '请求回执无法完整读取，请核对实际任务；不会再次执行旧请求。');
      }
    return {
      hash: row.hash,
      ...(row.pending ? { pending: true } : {}),
      at: row.at,
      ...(row.result_expired ? { resultExpired: true } : {}),
      ...(row.result !== null ? { result } : {})
    };
  }
  put(key, entry, projectId) {
    const result =
      entry.result === undefined
        ? null
        : zlib.gzipSync(Buffer.from(JSON.stringify(entry.result)), { level: 1 });
    this.db
      .prepare(
        'INSERT INTO request_ledger VALUES(?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET hash=excluded.hash,pending=excluded.pending,at=excluded.at,result=excluded.result,project_id=excluded.project_id,result_expired=excluded.result_expired'
      )
      .run(
        key,
        entry.hash ?? null,
        entry.pending ? 1 : 0,
        entry.at ?? null,
        result,
        entry.result?.projectId ??
          entry.result?.project?.id ??
          projectId ??
          entry.result?.id ??
          null,
        entry.resultExpired ? 1 : 0
      );
  }
  delete(key) {
    this.db.prepare('DELETE FROM request_ledger WHERE key=?').run(key);
  }
  prune() {
    let count = 0,
      bytes = 0;
    for (const row of this.db
      .prepare(
        'SELECT key,length(result) bytes FROM request_ledger WHERE pending=0 AND result IS NOT NULL ORDER BY at DESC,rowid DESC'
      )
      .iterate()) {
      count++;
      bytes += row.bytes;
      if (count > this.maxResults || bytes > this.maxResultBytes)
        this.db
          .prepare('UPDATE request_ledger SET result=NULL,result_expired=1 WHERE key=?')
          .run(row.key);
    }
  }
  clearProjectResults(id) {
    this.db
      .prepare(
        'UPDATE request_ledger SET result=NULL,result_expired=1 WHERE project_id=? AND pending=0'
      )
      .run(id);
  }
  // Compatibility for local diagnostic callers; normal dispatch uses keyed SQL.
  view() {
    const self = this;
    return new Proxy(Object.create(null), {
      get: (_, key) => (typeof key === 'string' ? self.get(key) : undefined),
      set: (_, key, value) => {
        self.put(key, value);
        return true;
      },
      deleteProperty: (_, key) => {
        self.delete(key);
        return true;
      },
      ownKeys: () =>
        self.db
          .prepare('SELECT key FROM request_ledger')
          .all()
          .map((x) => x.key),
      getOwnPropertyDescriptor: (_, key) =>
        self.db.prepare('SELECT key FROM request_ledger WHERE key=?').get(key)
          ? { enumerable: true, configurable: true }
          : undefined
    });
  }
}
const READ_ONLY = new Set([
  'app.state',
  'writing.draft.get',
  'video.editDraft.get',
  'novelcatch.status',
  'research.catalog',
  'novel.topic.get',
  'novel.topic.list',
  'video.jianying.get',
  'video.jianying.list',
  'video.jianying.results',
  'video.jianying.environment',
  'library.dissections.progress',
  ...REFERENCE_READ_ONLY,
  'assistant.hosted.quota',
  'screenplay.document.read',
  'project.get',
  'project.context',
  'project.history',
  'project.trash.list',
  'request.get',
  'request.list',
  'job.list',
  'agent.catalog'
]);
module.exports = { RequestLedger, READ_ONLY, legacyEntries };
