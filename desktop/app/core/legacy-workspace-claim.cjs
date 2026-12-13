'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { scan } = require('./media-file-io.cjs');
const { rebaseLegacyRecords } = require('./legacy-workspace-paths.cjs');

const MAX_FILE_BYTES = 64 * 1024 ** 3;
const CLAIM_SCHEMA = 'reignix.legacy-workspace-claim.v1';
const roots = [
  'studio.sqlite',
  'studio.sqlite-wal',
  'assets',
  'exports',
  'jobs.json',
  'view.json',
  'requests-ledger.json',
  'writing',
  'writing-research',
  'skills',
  'context-capsules',
  'generation/tasks.json',
  'generation/outputs',
  'generation/settings-trial.json',
  'assistant/chats.json',
  'assistant/run-events',
  'assistant/team-materials',
  'assistant/memory.json',
  'chain-deliverables',
  'narration-audio',
  'novel-topics',
  'research',
  'research-hub',
  'research-media',
  'media-transcription',
  'canvas-quality',
  'video-workflows',
  'operator'
].map((relative) => relative.split('/').join(path.sep));

const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const unavailable = () => fail('LEGACY_WORKSPACE_UNAVAILABLE', '当前账号没有可接收的旧工作区。');
const unsafe = () =>
  fail('LEGACY_WORKSPACE_PATH', '旧资料中有链接或重定向路径。原资料已保留，请先核对目录。');
const changed = () =>
  fail(
    'LEGACY_WORKSPACE_SOURCE_CHANGED',
    '复制期间旧资料发生变化，原资料已保留。请关闭旧版软件后重试。'
  );
const ownerKey = (account) => crypto.createHash('sha256').update(account).digest('hex');

function stat(file) {
  try {
    return fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function checked(file, { folder = false, optional = false } = {}) {
  const info = stat(file);
  if (!info && optional) return null;
  if (
    !info ||
    info.isSymbolicLink() ||
    (folder ? !info.isDirectory() : !info.isFile()) ||
    path.relative(file, fs.realpathSync.native(file))
  )
    unsafe();
  return info;
}

function readMarker(file, optional = false) {
  if (!checked(file, { optional })) return null;
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('LEGACY_WORKSPACE_RECORD', '旧工作区的接收记录无法读取，原资料已保留。');
  }
  if (
    value?.schema !== CLAIM_SCHEMA ||
    !/^[a-f0-9]{64}$/u.test(value.owner || '') ||
    !/^[a-f0-9-]{36}$/u.test(value.id || '') ||
    !['copying', 'ready'].includes(value.state)
  )
    fail('LEGACY_WORKSPACE_RECORD', '旧工作区的接收记录无效，原资料已保留。');
  return value;
}

function writeMarker(file, value) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
    fs.renameSync(temporary, file);
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function sourceSnapshot(root) {
  const files = [];
  const dirs = [];
  const visit = (relative) => {
    const file = path.join(root, relative);
    const info = stat(file);
    if (!info) changed();
    if (info.isSymbolicLink() || path.relative(file, fs.realpathSync.native(file))) unsafe();
    if (info.isDirectory()) {
      dirs.push(relative);
      for (const name of fs.readdirSync(file).sort()) {
        if (/(?:-shm|\.tmp(?:[.-].*)?)$/iu.test(name)) continue;
        visit(path.join(relative, name));
      }
    } else if (info.isFile()) {
      if (info.size > BigInt(MAX_FILE_BYTES))
        fail('LEGACY_WORKSPACE_FILE_LIMIT', '旧工作区包含超过迁移上限的单个文件，原资料已保留。');
      files.push({
        relative,
        info,
        version: [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(':')
      });
    } else unsafe();
  };
  for (const relative of roots) {
    const parts = relative.split(path.sep);
    if (parts.length > 1) {
      const parent = path.join(root, ...parts.slice(0, -1));
      if (!checked(parent, { folder: true, optional: true })) continue;
    }
    if (stat(path.join(root, relative))) visit(relative);
  }
  return {
    files,
    dirs,
    signature: JSON.stringify([dirs, files.map(({ relative, version }) => [relative, version])])
  };
}

function available(root) {
  return roots.some((relative) => {
    const parts = relative.split(path.sep);
    const parent = parts.length > 1 ? stat(path.join(root, parts[0])) : null;
    return parent?.isSymbolicLink() || Boolean(stat(path.join(root, relative)));
  });
}

function legacyWorkspacePath(profileDir, accountId) {
  return path.join(
    path.resolve(profileDir),
    'account-workspaces',
    ownerKey('legacy\0' + accountId)
  );
}

function legacyLocation(profileDir, accountId) {
  const parent = path.join(profileDir, 'account-workspaces');
  const owner = ownerKey(accountId);
  const ownerDir = path.join(parent, owner);
  return {
    parent,
    owner,
    ownerDir,
    directory: legacyWorkspacePath(profileDir, accountId),
    marker: path.join(parent, '.legacy-claim.json')
  };
}

function stageMatches(location, record) {
  if (!checked(location.directory, { folder: true, optional: true })) return false;
  const own = readMarker(path.join(location.directory, '.legacy-import.json'));
  if (own.owner !== location.owner || own.id !== record.id || own.state !== 'ready')
    fail('LEGACY_WORKSPACE_RECORD', '旧工作区位置已有其他资料，未覆盖。');
  return true;
}

function legacyDirectory(profileDir, accountId) {
  const location = legacyLocation(profileDir, accountId);
  checked(location.parent, { folder: true });
  checked(location.ownerDir, { folder: true });
  const record = readMarker(location.marker, true);
  if (
    !record ||
    record.owner !== location.owner ||
    record.state !== 'ready' ||
    !stageMatches(location, record)
  )
    unavailable();
  return location.directory;
}

function claimState(profileDir, accountId) {
  if (!accountId) return 'unavailable';
  const location = legacyLocation(profileDir, accountId);
  checked(location.parent, { folder: true });
  const record = readMarker(location.marker, true);
  if (record && record.owner !== location.owner) return 'unavailable';
  if (record?.state === 'ready') {
    legacyDirectory(profileDir, accountId);
    return 'owned';
  }
  return record || available(profileDir) ? 'available' : 'unavailable';
}

async function stageLegacyWorkspace(
  profileDir,
  accountId,
  { signal, assertCurrent, authorizePublish }
) {
  assertCurrent();
  const location = legacyLocation(profileDir, accountId);
  checked(profileDir, { folder: true });
  checked(location.parent, { folder: true });
  checked(location.ownerDir, { folder: true });
  let record = readMarker(location.marker, true);
  if (record?.owner && record.owner !== location.owner) unavailable();
  if (record?.state === 'ready') return legacyDirectory(profileDir, accountId);
  if (record && stageMatches(location, record)) {
    await authorizePublish();
    assertCurrent();
    writeMarker(location.marker, { ...record, state: 'ready' });
    return location.directory;
  }
  const snapshot = sourceSnapshot(profileDir);
  if (!snapshot.files.length) unavailable();
  if (
    snapshot.files.some(({ relative }) => relative === 'studio.sqlite-wal') &&
    !snapshot.files.some(({ relative }) => relative === 'studio.sqlite')
  )
    fail('LEGACY_WORKSPACE_DATABASE', '旧数据库仅剩日志文件，未启用不完整的资料。原资料已保留。');
  if (!record) {
    record = {
      schema: CLAIM_SCHEMA,
      owner: location.owner,
      id: crypto.randomUUID(),
      state: 'copying'
    };
    writeMarker(location.marker, record);
  }
  const stage = fs.mkdtempSync(path.join(location.parent, '.legacy-stage-'));
  let committed = false;
  try {
    for (const relative of snapshot.dirs)
      fs.mkdirSync(path.join(stage, relative), { recursive: true, mode: 0o700 });
    for (const { relative, info } of snapshot.files) {
      assertCurrent();
      const input = path.join(profileDir, relative);
      checked(input);
      const destination = path.join(stage, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      const first = await scan(input, {
        destination,
        signal,
        expectedSource: info,
        maxBytes: MAX_FILE_BYTES
      });
      await scan(destination, { signal, expectedSha256: first.sha256, maxBytes: MAX_FILE_BYTES });
    }
    if (sourceSnapshot(profileDir).signature !== snapshot.signature) changed();
    rebaseLegacyRecords({ source: profileDir, stage, target: location.directory, signal });
    await authorizePublish();
    assertCurrent();
    if (sourceSnapshot(profileDir).signature !== snapshot.signature) changed();
    if (stat(location.directory))
      fail('LEGACY_WORKSPACE_RECORD', '旧工作区位置已有其他资料，未覆盖。');
    writeMarker(path.join(stage, '.legacy-import.json'), { ...record, state: 'ready' });
    fs.renameSync(stage, location.directory);
    committed = true;
    writeMarker(location.marker, { ...record, state: 'ready' });
    return location.directory;
  } finally {
    if (
      !committed &&
      path.dirname(stage) === location.parent &&
      path.basename(stage).startsWith('.legacy-stage-') &&
      checked(stage, { folder: true, optional: true })
    )
      fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { claimState, legacyDirectory, stageLegacyWorkspace, legacyWorkspacePath };
