'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { archivePath } = require('./assistant-event-archive.cjs');
const { legacyEntries } = require('./request-ledger.cjs');
const owned = (row, id) => row.projectId === id && row.scope !== 'workspace';
function collectAssistant(host, id) {
  const assistant = host.assistant,
    chats = assistant.chats,
    keys = new Set([id]),
    runs = chats.runs.filter((row) => owned(row, id));
  for (const row of chats.conversations || []) if (owned(row, id)) keys.add(row.sessionKey);
  for (const row of runs) keys.add(assistant.chatSessionKey(row));
  for (const key of Object.keys(chats.sessions))
    if (key.startsWith('$account:') && key.endsWith(':' + id)) keys.add(key);
  // A workspace can point at this project while retaining unrelated messages.
  for (const row of chats.conversations || [])
    if (row.scope === 'workspace') keys.delete(row.sessionKey);
  for (const row of chats.runs)
    if (row.scope === 'workspace') keys.delete(assistant.chatSessionKey(row));
  const paths = [],
    workspaceHashes = new Set();
  assistant.contextStore.assertRoot();
  for (const key of Object.keys(chats.sessions))
    if (key === '$workspace' || (key.startsWith('$account:') && key.endsWith(':$workspace')))
      workspaceHashes.add(
        crypto
          .createHash('sha256')
          .update('chat:' + key)
          .digest('hex')
      );
  for (const row of [...(chats.conversations || []), ...chats.runs])
    if (row.scope === 'workspace') {
      const key = row.sessionKey || assistant.chatSessionKey(row);
      workspaceHashes.add(
        crypto
          .createHash('sha256')
          .update('chat:' + key)
          .digest('hex')
      );
    }
  for (const key of keys)
    if (typeof key === 'string')
      paths.push(
        path.join(
          assistant.contextStore.dir,
          crypto
            .createHash('sha256')
            .update('chat:' + key)
            .digest('hex')
        )
      );
  for (const row of runs)
    if (typeof row.id === 'string' && row.id) {
      const file = archivePath(assistant.dir, row.id);
      if (fs.existsSync(file)) paths.push(file);
    }
  // Model request capsules have independent random scope hashes. Read only each
  // canonical record's leading ownership field, never infer ownership from text.
  // Workspace scopes remain shared even when their snapshot names this project.
  for (const entry of fs.readdirSync(assistant.contextStore.dir, { withFileTypes: true })) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      !/^[a-f0-9]{64}$/.test(entry.name) ||
      workspaceHashes.has(entry.name)
    )
      continue;
    const dir = path.join(assistant.contextStore.dir, entry.name),
      objects = path.join(dir, 'objects');
    if (fs.existsSync(objects)) {
      if (fs.lstatSync(objects).isSymbolicLink())
        throw Object.assign(new Error('上下文目录包含链接，未执行永久删除。'), {
          code: 'TRASH_UNSAFE_PATH'
        });
      for (const name of fs.readdirSync(objects)) {
        if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
        const file = path.join(objects, name);
        if (fs.lstatSync(file).isSymbolicLink())
          throw Object.assign(new Error('上下文归档包含链接，未执行永久删除。'), {
            code: 'TRASH_UNSAFE_PATH'
          });
        for (const [key, value] of legacyEntries(file)) {
          if (key === 'bindings') {
            if (value?.projectId === id) paths.push(file);
            break;
          }
          if (key === 'payload') break;
        }
      }
    }
    const latest = path.join(dir, 'latest.json');
    if (fs.existsSync(latest)) {
      if (fs.lstatSync(latest).isSymbolicLink())
        throw Object.assign(new Error('上下文索引包含链接，未执行永久删除。'), {
          code: 'TRASH_UNSAFE_PATH'
        });
      const value = JSON.parse(fs.readFileSync(latest, 'utf8'));
      if (value.bindings?.projectId === id) paths.push(latest);
    }
  }
  return {
    sessionKeys: [...keys].filter((x) => typeof x === 'string'),
    runIds: runs.map((x) => x.id),
    paths
  };
}
function replace(owner, key, next, persist) {
  const previous = owner[key];
  owner[key] = next;
  try {
    persist();
  } catch (e) {
    owner[key] = previous;
    throw e;
  }
}
// Only open retired workflow indexes when explicitly purging a project. Their
// background services must never be started to maintain historical records.
function* retiredMediaIndexes(host) {
  for (const [folder, name] of [
    ['video-workflows', 'workflows.json'],
    ['canvas-quality', 'runs.json']
  ]) {
    const file = path.join(folder, name);
    const records = host.read(file, null);
    if (records) yield { folder, file, records };
  }
}
function cleanupMetadata(h, id, job) {
  const keys = new Set(job.sessionKeys || [id]);
  replace(
    h.generation,
    'tasks',
    { ...h.generation.tasks, items: h.generation.tasks.items.filter((x) => x.projectId !== id) },
    () => h.generation.write('tasks.json', h.generation.tasks)
  );
  const chats = h.assistant.chats,
    next = {
      ...chats,
      sessions: { ...chats.sessions },
      runs: chats.runs.filter((x) => !owned(x, id)),
      conversations: (chats.conversations || []).filter((x) => !owned(x, id))
    };
  if (chats.contextSegments) next.contextSegments = { ...chats.contextSegments };
  for (const key of keys) {
    delete next.sessions[key];
    if (next.contextSegments) delete next.contextSegments[key];
  }
  replace(h.assistant, 'chats', next, () => h.assistant.persist());
  if (fs.existsSync(h.knowledge.file)) {
    const memory = h.knowledge.read();
    memory.items = memory.items.filter((x) => x.projectId !== id);
    memory.tombstones = memory.tombstones.filter((x) => x.projectId !== id);
    h.knowledge.write(memory);
  }
  for (const { file, records } of retiredMediaIndexes(h)) {
    const items = records.items.filter((x) => x.projectId !== id);
    if (items.length !== records.items.length) h.write(file, { ...records, items });
  }
  replace(
    h,
    'jobs',
    h.jobs.filter((x) => x.projectId !== id),
    () => h.write('jobs.json', h.jobs)
  );
  // Receipts must retain their request identity so a deleted project cannot be
  // recreated or billed again by replaying an old key. Only cached payloads go.
  if (h.requestLedger) h.requestLedger.clearProjectResults(id);
  else {
    const nextLedger = Object.assign(Object.create(null), h.ledger);
    for (const key of Object.keys(nextLedger)) {
      const r = nextLedger[key]?.result;
      if (r && (r.projectId === id || r.id === id))
        nextLedger[key] = { ...nextLedger[key], result: undefined, resultExpired: true };
    }
    replace(h, 'ledger', nextLedger, () => h.write('requests-ledger.json', h.ledger));
  }
  const view = h.read('view.json', {});
  if (view.projectId === id) h.write('view.json', { projectId: '', route: 'projects' });
}
// Walk incoming foreign keys, including future project-owned child tables.
// SQLite remains the authority: an unhandled cycle fails the whole transaction.
function deleteProjectRows(db, id) {
  const quote = (name) => '"' + name.replaceAll('"', '""') + '"',
    tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all(),
    edges = [];
  for (const { name } of tables) {
    const groups = new Map();
    for (const fk of db.prepare('PRAGMA foreign_key_list(' + quote(name) + ')').all()) {
      if (!groups.has(fk.id)) groups.set(fk.id, []);
      groups.get(fk.id).push(fk);
    }
    for (const group of groups.values())
      edges.push({ child: name, parent: group[0].table, keys: group });
  }
  function remove(table, where, trail) {
    if (trail.includes(table))
      throw Object.assign(new Error('资料关联存在循环，已保留全部资料，未部分删除。'), {
        code: 'TRASH_DEPENDENCY'
      });
    for (const edge of edges.filter((x) => x.parent === table)) {
      const fields = edge.keys.map((x) => quote(x.from)).join(','),
        targets = edge.keys.map((x) => quote(x.to || 'id')).join(',');
      remove(
        edge.child,
        '(' +
          fields +
          ') IN (SELECT ' +
          targets +
          ' FROM ' +
          quote(table) +
          ' WHERE ' +
          where +
          ')',
        [...trail, table]
      );
    }
    db.prepare('DELETE FROM ' + quote(table) + ' WHERE ' + where).run(id);
  }
  const tableNames = new Set(tables.map((t) => t.name));
  if (tableNames.has('chain_items') && tableNames.has('chain_runs')) {
    db.prepare(
      'DELETE FROM chain_items WHERE run_id IN (SELECT id FROM chain_runs WHERE project_id=?)'
    ).run(id);
  }
  if (tableNames.has('chain_budget_grants')) {
    db.prepare('DELETE FROM chain_budget_grants WHERE project_id=?').run(id);
  }
  if (tableNames.has('chain_runs')) {
    db.prepare('DELETE FROM chain_runs WHERE project_id=?').run(id);
  }
  remove('projects', 'id=?', []);
}
module.exports = { collectAssistant, cleanupMetadata, deleteProjectRows, retiredMediaIndexes };
