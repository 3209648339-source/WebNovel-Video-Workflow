'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const JSON_LIMIT = 64 * 1024 * 1024;
const MANAGED_PATHS = new Set([
  'assets',
  'exports',
  'generation',
  'writing',
  'writing-research',
  'assistant',
  'skills',
  'context-capsules',
  'chain-deliverables',
  'narration-audio',
  'research-media',
  'research-hub'
]);
const JOB_PATHS = new Set([
  'outputPath',
  'manifestPath',
  'sourcePath',
  'tempPath',
  'installedPath',
  'filePath',
  'folder',
  'directory',
  'path'
]);
const DRAFT_PATHS = new Set([
  'path',
  'media_path',
  'font_path',
  'draft_fold_path',
  'draft_root_path',
  'draft_json_file'
]);
const DRAFT_JSON = ['draft_info.json', 'draft_content.json', 'draft_meta_info.json'];
const ACTIVE_AGENT_TABLES = [
  'agent_access_receipts',
  'agent_access_usage',
  'agent_access_minutes',
  'agent_access_settings',
  'agent_access_tokens'
];
const digest = (value) => createHash('sha256').update(value).digest('hex');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const invalid = () =>
  fail('LEGACY_WORKSPACE_INVALID_DATA', '旧工作区中的任务或产物记录无法校验，原资料已保留。');

function ordinaryFile(file, optional = false) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    path.relative(file, fs.realpathSync.native(file)) ||
    stat.size > JSON_LIMIT
  )
    invalid();
  return stat;
}

function readJson(file) {
  ordinaryFile(file);
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return { raw, value: JSON.parse(raw) };
  } catch {
    invalid();
  }
}

function sourceAliases(source) {
  const marker = path.join(source, '.profile-migration.json');
  if (!ordinaryFile(marker, true)) return [source];
  const { value } = readJson(marker);
  return value?.schema === 'shengjiang.profile-migration.v1' &&
    value.originalKept === true &&
    typeof value.source === 'string' &&
    path.isAbsolute(value.source)
    ? [source, path.resolve(value.source)]
    : [source];
}

function inside(root, file) {
  const remainder = path.relative(root, file);
  return remainder &&
    remainder !== '..' &&
    !remainder.startsWith('..' + path.sep) &&
    !path.isAbsolute(remainder)
    ? remainder
    : '';
}

function internalRelative(aliases, value) {
  if (!path.isAbsolute(value)) return '';
  for (const root of aliases) {
    const relative = inside(root, value);
    if (relative && MANAGED_PATHS.has(relative.split(path.sep)[0])) return relative;
  }
  return '';
}

function relocate(data, fields, aliases, target) {
  let modified = false;
  function visit(subject) {
    if (subject === null || typeof subject !== 'object') return;
    for (const [key, child] of Object.entries(subject)) {
      if (typeof child === 'string' && fields.has(key)) {
        const relative = internalRelative(aliases, child);
        if (relative) {
          subject[key] = path.join(target, relative);
          modified = true;
        }
      } else visit(child);
    }
  }
  visit(data);
  return modified;
}

function rewriteFile(file, fields, aliases, target) {
  if (!ordinaryFile(file, true)) return;
  const { value } = readJson(file);
  if (relocate(value, fields, aliases, target)) fs.writeFileSync(file, JSON.stringify(value));
}

function draftPackage(job, aliases, stage, target) {
  const folder = typeof job.outputPath === 'string' && internalRelative(aliases, job.outputPath);
  if (
    job.status !== 'complete' ||
    !folder ||
    !folder.startsWith(['exports', 'jianying-drafts', ''].join(path.sep))
  )
    return;
  for (const filename of DRAFT_JSON) {
    if (!Object.hasOwn(job.manifest || {}, filename)) continue;
    const file = path.join(stage, folder, filename);
    const { raw, value } = readJson(file);
    if (digest(raw) !== job.manifest[filename]) invalid();
    if (!relocate(value, DRAFT_PATHS, aliases, target)) continue;
    const moved = JSON.stringify(value);
    fs.writeFileSync(file, moved);
    job.manifest[filename] = digest(moved);
  }
}

function rebaseLegacyRecords({ source, stage, target, signal }) {
  signal?.throwIfAborted();
  const aliases = sourceAliases(source);
  for (const file of ['jobs.json', path.join('generation', 'tasks.json')])
    rewriteFile(path.join(stage, file), JOB_PATHS, aliases, target);
  const file = path.join(stage, 'studio.sqlite');
  if (!fs.existsSync(file)) return;
  const db = new DatabaseSync(file);
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; BEGIN IMMEDIATE;'
    );
    const exists = (name) =>
      db.prepare("SELECT 1 FROM sqlite_schema WHERE name=? AND type='table'").get(name);
    for (const table of ACTIVE_AGENT_TABLES) if (exists(table)) db.exec('DELETE FROM ' + table);
    // Permission to erase in the former shared profile does not carry into
    // the account's acquired copy. The untouched source retains its journal.
    if (exists('trash_cleanup')) db.exec('DELETE FROM trash_cleanup');
    if (exists('projects')) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS legacy_preserved_trash (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          deleted_at TEXT NOT NULL
        );
        INSERT OR IGNORE INTO legacy_preserved_trash(project_id,deleted_at)
        SELECT id,json_extract(json,'$.deletedAt') FROM projects
        WHERE typeof(json_extract(json,'$.deletedAt'))='text'
      `);
    }
    if (exists('chain_budget_grants'))
      db.prepare('UPDATE chain_budget_grants SET revoked_at=? WHERE revoked_at IS NULL').run(
        new Date().toISOString()
      );
    for (const table of ['jobs', 'screenplay_video_assemblies', 'jianying_draft_jobs']) {
      if (!exists(table)) continue;
      const rows = db.prepare('SELECT id,json FROM ' + table + ' ORDER BY rowid');
      const update = db.prepare('UPDATE ' + table + ' SET json=? WHERE id=?');
      for (const row of rows.iterate()) {
        signal?.throwIfAborted();
        let value;
        try {
          value = JSON.parse(row.json);
        } catch {
          invalid();
        }
        if (table === 'jianying_draft_jobs') draftPackage(value, aliases, stage, target);
        if (relocate(value, JOB_PATHS, aliases, target)) update.run(JSON.stringify(value), row.id);
      }
    }
    if (
      db
        .prepare('PRAGMA quick_check')
        .all()
        .some((row) => Object.values(row)[0] !== 'ok')
    )
      invalid();
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    if (error.code?.startsWith('SQLITE_') || error.code?.startsWith('ERR_SQLITE')) invalid();
    throw error;
  } finally {
    db.close();
  }
}

module.exports = { rebaseLegacyRecords };
