'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const {
  collectAssistant,
  cleanupMetadata,
  deleteProjectRows,
  retiredMediaIndexes
} = require('./project-trash-metadata.cjs');
const RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
function ownedChild(parent, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id))
    fail('TRASH_UNSAFE_PATH', '关联资料标识无效，未执行永久删除。');
  return path.join(parent, id);
}
function legacyTrashLookup(db) {
  return (
    db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='legacy_preserved_trash'")
      .get() &&
    db.prepare('SELECT 1 FROM legacy_preserved_trash WHERE project_id=? AND deleted_at=?')
  );
}
function isLegacyTrashHeld(db, project) {
  return Boolean(legacyTrashLookup(db)?.get(project.id, project.deletedAt));
}
// Only software-owned paths are eligible. Never follow a junction or remove an
// imported original outside this profile. Failed I/O remains in a durable queue.
class ProjectTrash {
  constructor(host) {
    this.host = host;
    this.root = fs.realpathSync(host.dataDir);
    const root = fs.statSync(this.root);
    this.rootIdentity = { dev: root.dev, ino: root.ino };
    host.store.db.exec(
      'CREATE TABLE IF NOT EXISTS trash_cleanup(id TEXT PRIMARY KEY,json TEXT NOT NULL)'
    );
  }
  safe(target) {
    const root = fs.lstatSync(this.host.dataDir);
    if (
      root.isSymbolicLink() ||
      !root.isDirectory() ||
      root.dev !== this.rootIdentity.dev ||
      root.ino !== this.rootIdentity.ino ||
      fs.realpathSync(this.host.dataDir) !== this.root
    )
      fail('TRASH_UNSAFE_PATH', '软件资料目录已变化，已停止删除。');
    const p = path.resolve(target),
      rel = path.relative(this.root, p);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel))
      fail('TRASH_UNSAFE_PATH', '清理路径超出软件资料目录，已停止删除。');
    let cur = this.root;
    for (const part of rel.split(path.sep)) {
      cur = path.join(cur, part);
      if (fs.existsSync(cur) && fs.lstatSync(cur).isSymbolicLink())
        fail('TRASH_UNSAFE_PATH', '清理路径包含链接，已停止删除。');
    }
    return p;
  }
  remove(target) {
    const p = this.safe(target);
    if (!fs.existsSync(p)) return;
    if (fs.lstatSync(p).isDirectory()) {
      for (const item of fs.readdirSync(p)) this.remove(path.join(p, item));
      fs.rmdirSync(p);
    } else fs.unlinkSync(p);
  }
  busy(id, { includeExternalRequests = true } = {}) {
    const h = this.host;
    return (
      (includeExternalRequests &&
        !!h.store.db
          .prepare("SELECT 1 FROM requests WHERE project_id=? AND status='running' LIMIT 1")
          .get(id)) ||
      h.writing.hasActiveProject(id) ||
      h.canvas.hasActive(id) ||
      h.screenplay.hasActive(id) ||
      (!!h.store.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chain_runs'")
        .get() &&
        !!h.store.db
          .prepare(
            "SELECT 1 FROM chain_runs WHERE project_id=? AND status IN ('running','pausing') LIMIT 1"
          )
          .get(id)) ||
      h.jianyingDraft?.hasActive(id) ||
      h.assistant.chats.runs.some(
        (t) => t.projectId === id && ['queued', 'running'].includes(t.status)
      ) ||
      h.generation.tasks.items.some(
        (t) =>
          (t.kind === 'image' || (t.kind === 'video' && t.videoWorkflow === 'screenplay-v1')) &&
          t.projectId === id &&
          ![
            'complete',
            'completed',
            'failed',
            'cancelled',
            'interrupted',
            'submission_unknown'
          ].includes(t.status)
      )
    );
  }
  retry() {
    const db = this.host.store.db,
      errors = [];
    for (const row of db.prepare('SELECT id,json FROM trash_cleanup').all()) {
      const job = JSON.parse(row.json),
        remaining = [];
      if (db.prepare('SELECT id FROM projects WHERE id=?').get(row.id)) {
        errors.push({
          projectId: row.id,
          code: 'TRASH_METADATA_PENDING',
          message: '永久删除已登记，正在等待完成资料清理。'
        });
        continue;
      }
      if (job.metadataPending) {
        try {
          cleanupMetadata(this.host, row.id, job);
          job.metadataPending = false;
          db.prepare('UPDATE trash_cleanup SET json=? WHERE id=?').run(JSON.stringify(job), row.id);
        } catch (e) {
          errors.push({
            projectId: row.id,
            code: e.code || 'TRASH_IO',
            message: '作品已移除，关联资料清理尚未完成：' + e.message
          });
          continue;
        }
      }
      for (const file of job.paths) {
        try {
          this.remove(file);
        } catch (e) {
          remaining.push(file);
          errors.push({ projectId: row.id, code: e.code || 'TRASH_IO', message: e.message });
        }
      }
      if (remaining.length)
        db.prepare('UPDATE trash_cleanup SET json=? WHERE id=?').run(
          JSON.stringify({ ...job, paths: remaining }),
          row.id
        );
      else db.prepare('DELETE FROM trash_cleanup WHERE id=?').run(row.id);
    }
    return errors;
  }
  purge(args) {
    const h = this.host,
      db = h.store.db,
      id = args.projectId || args.id;
    if (args.projectId && args.id && args.projectId !== args.id)
      fail('PROJECT_SCOPE', '作品 ID 不一致。');
    const p = h.store._get(id, { includeDeleted: true });
    h.store._expected(p, args.expectedRevision);
    if (args.confirmPermanent !== true)
      fail('TRASH_CONFIRM_REQUIRED', '永久删除无法恢复，请明确选择永久删除。');
    if (!p.deletedAt) fail('TRASH_REQUIRED', '请先将作品移入回收站，再明确选择永久删除。');
    if (this.busy(id)) fail('PROJECT_BUSY', '作品还有运行中的任务，请停止后再永久删除。');
    const paths = new Set(),
      tables = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => r.name)
      );
    const runIds = tables.has('writing_runs')
      ? db
          .prepare('SELECT id FROM writing_runs WHERE project_id=?')
          .all(id)
          .map((r) => r.id)
      : [];
    for (const runId of runIds)
      paths.add(ownedChild(path.join(this.root, 'exports', 'writing'), runId));
    if (tables.has('screenplay_video_assemblies')) {
      // Use the owner in SQLite and the assembly service's fixed output root,
      // since exported copies can live outside the profile.
      const assemblyRoot = h.screenplay.video.assembly.root;
      for (const row of db
        .prepare('SELECT id FROM screenplay_video_assemblies WHERE project_id=?')
        .iterate(id))
        paths.add(ownedChild(assemblyRoot, row.id));
    }
    const shared = new Set();
    if (tables.has('jianying_draft_jobs')) {
      const draftRoot = path.resolve(h.jianyingDraft.root);
      for (const row of db
        .prepare('SELECT id,json FROM jianying_draft_jobs WHERE project_id=?')
        .iterate(id)) {
        ownedChild(draftRoot, row.id);
        const output = JSON.parse(row.json).outputPath;
        if (
          typeof output !== 'string' ||
          path.dirname(path.resolve(output)) !== draftRoot ||
          !path.basename(output).endsWith('-' + row.id)
        )
          fail('TRASH_UNSAFE_PATH', '剪映草稿路径无效，未执行永久删除。');
        this.safe(output);
        if (
          fs.existsSync(output) &&
          path.dirname(fs.realpathSync(output)) !== fs.realpathSync(draftRoot)
        )
          fail('TRASH_UNSAFE_PATH', '剪映草稿路径已变化，未执行永久删除。');
        paths.add(output);
        paths.add(path.join(draftRoot, '.partial-' + row.id));
      }
    }
    for (const table of ['projects', 'history'])
      for (const row of db
        .prepare(
          "SELECT json_extract(json,'$.assets') AS assets FROM " +
            table +
            ' WHERE ' +
            (table === 'projects' ? 'id' : 'project_id') +
            '<>?'
        )
        .iterate(id))
        for (const a of JSON.parse(row.assets || '[]')) shared.add(a.id + a.ext);
    const collectAssets = (items) => {
      for (const a of items)
        if (!shared.has(a.id + a.ext)) {
          if (!/^[\w-]+$/.test(a.id) || !/^\.[a-z0-9]+$/i.test(a.ext))
            fail('TRASH_UNSAFE_PATH', '素材登记路径无效，未执行永久删除。');
          paths.add(path.join(h.store.assetsDir, a.id + a.ext));
        }
    };
    collectAssets(p.assets || []);
    for (const row of db
      .prepare("SELECT json_extract(json,'$.assets') AS assets FROM history WHERE project_id=?")
      .iterate(id))
      collectAssets(JSON.parse(row.assets || '[]'));
    for (const table of ['canvas_finals'])
      if (tables.has(table))
        for (const row of db.prepare('SELECT id FROM ' + table + ' WHERE project_id=?').all(id))
          paths.add(ownedChild(path.join(this.root, 'exports'), row.id));
    for (const j of h.jobs.filter((x) => x.projectId === id))
      paths.add(ownedChild(path.join(this.root, 'exports'), j.id));
    for (const t of h.generation.tasks.items.filter((x) => x.projectId === id))
      for (const f of t.outputFiles || []) {
        if (!/^[a-f0-9-]+-\d+\.(png|jpg|webp|mp4)$/i.test(f.name))
          fail('TRASH_UNSAFE_PATH', '生成文件名无效，未执行永久删除。');
        paths.add(path.join(h.generation.filesDir, f.name));
      }
    for (const { folder, records } of retiredMediaIndexes(h))
      for (const item of records.items.filter((x) => x.projectId === id))
        paths.add(ownedChild(path.join(this.root, folder), item.id));
    // Project bundle exports have random directory names; their local manifest is
    // the ownership record. Unrelated exports and user-selected copies stay put.
    const exports = path.join(this.root, 'exports');
    if (fs.existsSync(exports))
      for (const entry of fs.readdirSync(exports, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const outer = path.join(exports, entry.name),
          dirs = [outer];
        for (const child of fs.readdirSync(outer, { withFileTypes: true }))
          if (child.isDirectory() && !child.isSymbolicLink())
            dirs.push(path.join(outer, child.name));
        for (const dir of dirs) {
          const manifest = path.join(dir, 'manifest.json');
          if (fs.existsSync(manifest)) {
            this.safe(manifest);
            let m;
            try {
              m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
            } catch {
              continue;
            }
            if (m.projectId === id) paths.add(dir);
          }
        }
      }
    const assistant = collectAssistant(h, id);
    for (const file of assistant.paths) paths.add(file);
    paths.add(ownedChild(path.join(this.root, 'chain-deliverables'), id));
    paths.add(ownedChild(path.join(this.root, 'narration-audio'), id));
    const oldJob = db.prepare('SELECT json FROM trash_cleanup WHERE id=?').get(id);
    if (oldJob) for (const target of JSON.parse(oldJob.json).paths) paths.add(target);
    for (const target of paths) this.safe(target);
    // The journal and SQLite owner deletion commit together. A failed transaction
    // cannot erase chats or task metadata. After commit the durable queue owns all
    // retryable JSON/file cleanup; it never reports an unfinished cleanup as done.
    db.exec('PRAGMA secure_delete=ON');
    h.store._transaction(() => {
      db.prepare('INSERT OR REPLACE INTO trash_cleanup VALUES(?,?)').run(
        id,
        JSON.stringify({
          paths: [...paths],
          sessionKeys: assistant.sessionKeys,
          runIds: assistant.runIds,
          metadataPending: true,
          at: new Date().toISOString()
        })
      );
      for (const row of db
        .prepare("SELECT id FROM jobs WHERE json_extract(json,'$.projectId')=?")
        .iterate(id))
        db.prepare('DELETE FROM jobs WHERE id=?').run(row.id);
      deleteProjectRows(db, id);
    });
    const errors = this.retry();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return {
      projectId: id,
      permanentlyDeleted: true,
      cleanupPending: errors.some((e) => e.projectId === id),
      errors: errors.filter((e) => e.projectId === id)
    };
  }
  sweep(at = Date.now()) {
    const errors = [],
      deleted = [];
    const db = this.host.store.db;
    for (const row of this.host.store.db.prepare('SELECT id,json FROM trash_cleanup').all()) {
      const owner = this.host.store.db
        .prepare('SELECT revision FROM projects WHERE id=?')
        .get(row.id);
      if (owner) {
        const job = JSON.parse(row.json);
        try {
          if (owner.revision !== job.revision)
            fail('TRASH_REVISION_CHANGED', '永久删除登记后作品有新修改，请重新核对再删除。');
          deleted.push(
            this.purge({
              projectId: row.id,
              expectedRevision: job.revision,
              confirmPermanent: true
            })
          );
        } catch (e) {
          errors.push({ projectId: row.id, code: e.code || 'TRASH_IO', message: e.message });
        }
      }
    }
    errors.push(...this.retry());
    const legacyHold = legacyTrashLookup(db);
    for (const p of this.host.store._projectList(true)) {
      const time = Date.parse(p.deletedAt);
      if (
        Number.isFinite(time) &&
        at - time >= RETENTION_MS &&
        !legacyHold?.get(p.id, p.deletedAt)
      ) {
        try {
          deleted.push(
            this.purge({ projectId: p.id, expectedRevision: p.revision, confirmPermanent: true })
          );
        } catch (e) {
          errors.push({ projectId: p.id, code: e.code || 'TRASH_IO', message: e.message });
        }
      }
    }
    return { deleted, errors, retentionDays: 3 };
  }
}
module.exports = { ProjectTrash, RETENTION_MS, isLegacyTrashHeld };
