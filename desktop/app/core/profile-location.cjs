'use strict';
// Default desktop storage is outside redirected AppData and shared by desktop and agent.
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const {
  readDefaultProfile,
  prepareDefaultProfile,
  rememberDefaultProfile
} = require('./profile-default-path.cjs');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const CACHE_DIRS = new Set([
  'cache',
  'code cache',
  'gpucache',
  'dawngraphitecache',
  'dawnwebgpucache',
  'dawncache',
  'grshadercache',
  'shadercache',
  'blob_storage',
  'network',
  'session storage',
  'local storage',
  'dictionaries',
  'videodecodestats',
  'shared dictionary',
  'shared_proto_db',
  'crashpad',
  'browsermetrics'
]);
const TRANSIENT = new Set([
  '.profile-migration.json',
  'agent-connection.json',
  'devtoolsactiveport',
  'lockfile',
  'lock',
  'singletonlock',
  'singletoncookie',
  'singletonport',
  'dips',
  'dips-wal',
  'dips-shm',
  'declarative_performance_observer.db',
  'declarative_performance_observer.db-journal'
]);
const MANAGED_JSON = [
  'Local State',
  'Preferences',
  'assistant/providers.json',
  'assistant/chats.json',
  'generation/providers.json',
  'generation/tasks.json',
  'jobs.json',
  'view.json',
  'requests-ledger.json',
  'skills/index.json',
  'canvas-quality/runs.json',
  'video-workflows/workflows.json'
];
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}
function atomicJson(io, file, value) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  io.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  io.renameSync(tmp, file);
}
function jsonFile(io, file) {
  try {
    return JSON.parse(io.readFileSync(file, 'utf8'));
  } catch (e) {
    fail(
      'PROFILE_INVALID_JSON',
      '旧资料中的配置或记录无法完整读取：' + path.basename(file) + '；原件保持，未启动空资料库。'
    );
  }
}
// Media can be many gigabytes. Hash a bounded buffer, and reject a file that
// changes identity, size or modification time while its bytes are being read.
function digestFile(io, file) {
  const before = io.lstatSync(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink())
    fail('PROFILE_SOURCE_TYPE', '资料摘要要求普通文件，未读取链接。');
  const same = (st) =>
    st.isFile() &&
    st.dev === before.dev &&
    st.ino === before.ino &&
    st.size === before.size &&
    st.mtimeNs === before.mtimeNs;
  let fd;
  try {
    fd = io.openSync(file, 'r');
    if (!same(io.fstatSync(fd, { bigint: true })))
      fail('PROFILE_MIGRATION_CHANGED', '读取摘要前文件已发生变化，未迁移。');
    const h = crypto.createHash('sha256'),
      block = Buffer.allocUnsafe(1024 * 1024);
    let size = 0,
      n;
    while ((n = io.readSync(fd, block, 0, block.length, null)) > 0) {
      h.update(block.subarray(0, n));
      size += n;
    }
    if (
      BigInt(size) !== before.size ||
      !same(io.fstatSync(fd, { bigint: true })) ||
      !same(io.lstatSync(file, { bigint: true }))
    )
      fail('PROFILE_MIGRATION_CHANGED', '读取摘要期间文件大小、版本或修改时间发生变化，原件保留。');
    return { size, sha256: h.digest('hex'), modifiedAtNs: String(before.mtimeNs) };
  } finally {
    if (fd !== undefined) io.closeSync(fd);
  }
}
function fileHeader(io, file, length) {
  const fd = io.openSync(file, 'r');
  try {
    const b = Buffer.alloc(length),
      n = io.readSync(fd, b, 0, length, 0);
    return b.subarray(0, n);
  } finally {
    io.closeSync(fd);
  }
}
function skip(name, top) {
  const lower = name.toLowerCase();
  return (
    (top && CACHE_DIRS.has(lower)) || TRANSIENT.has(lower) || /\.tmp(?:-|\.|$)|-shm$/i.test(name)
  );
}
function filesIn(io, root) {
  const files = [];
  function visit(dir, rel = '') {
    for (const e of io.readdirSync(dir, { withFileTypes: true })) {
      if (skip(e.name, !rel)) continue;
      const r = rel ? path.join(rel, e.name) : e.name,
        p = path.join(dir, e.name),
        st = io.lstatSync(p);
      if (st.isSymbolicLink()) fail('PROFILE_SOURCE_LINK', '旧资料包含链接，需先核对后迁移：' + r);
      if (st.isDirectory()) visit(p, r);
      else if (st.isFile()) files.push({ path: r, ...digestFile(io, p) });
      else fail('PROFILE_SOURCE_TYPE', '旧资料中存在不能迁移的文件类型：' + r);
    }
  }
  visit(root);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
function inspect(io, dir) {
  let providers = 0,
    records = 0;
  for (const rel of MANAGED_JSON) {
    const file = path.join(dir, rel);
    if (!io.existsSync(file)) continue;
    const v = jsonFile(io, file);
    if (rel.endsWith('providers.json')) {
      if (
        !v ||
        !Array.isArray(v.items) ||
        v.items.some((p) => !p || typeof p.id !== 'string' || !p.id) ||
        new Set(v.items.map((p) => p.id)).size !== v.items.length
      )
        fail('PROFILE_INVALID_JSON', '旧模型配置结构无效，原件保持。');
      if (
        rel === 'assistant/providers.json' &&
        (typeof v.defaultProviderId !== 'string' ||
          (v.defaultProviderId && !v.items.some((p) => p.id === v.defaultProviderId)))
      )
        fail('PROFILE_INVALID_JSON', '旧文字模型默认配置无效，未迁移。');
      if (
        rel === 'generation/providers.json' &&
        (!v.defaults ||
          ['image', 'video'].some(
            (k) =>
              typeof v.defaults[k] !== 'string' ||
              (v.defaults[k] && !v.items.some((p) => p.id === v.defaults[k] && p.kind === k))
          ))
      )
        fail('PROFILE_INVALID_JSON', '旧媒体模型默认配置无效，未迁移。');
      providers += v.items.length;
    } else if (rel === 'assistant/chats.json') {
      if (!v || !v.sessions || !Array.isArray(v.runs))
        fail('PROFILE_INVALID_JSON', '旧助手会话结构无效，原件保持。');
      records +=
        v.runs.length +
        Object.values(v.sessions).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
    } else if (rel === 'jobs.json') records += Array.isArray(v) ? v.length : 0;
    else if (Array.isArray(v?.items)) records += v.items.length;
  }
  let projects = 0,
    deletedProjects = 0,
    sqliteHash = null;
  const dbFile = path.join(dir, 'studio.sqlite');
  if (io.existsSync(dbFile)) {
    const header = fileHeader(io, dbFile, 100);
    if (header.length < 100 || header.subarray(0, 16).toString('binary') !== 'SQLite format 3\0')
      fail('PROFILE_INVALID_SQLITE', '旧项目数据库文件头无效，未交给数据库引擎恢复或覆盖。');
    let db;
    try {
      db = new DatabaseSync(dbFile, { readOnly: true });
      const check = db.prepare('PRAGMA quick_check').all();
      if (check.some((r) => Object.values(r)[0] !== 'ok'))
        fail('PROFILE_INVALID_SQLITE', '旧项目数据库完整性检查未通过，未迁移。');
      const tables = db
          .prepare(
            "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
          )
          .all(),
        digest = crypto.createHash('sha256');
      digest.update('[');
      let firstTable = true;
      for (const t of tables) {
        const q = '\"' + t.name.replaceAll('\"', '\"\"') + '\"',
          columns = db.prepare('PRAGMA table_info(' + q + ')').all(),
          hasJson = columns.some((c) => c.name === 'json');
        if (!firstTable) digest.update(',');
        firstTable = false;
        digest.update(JSON.stringify({ table: t.name, sql: t.sql }).slice(0, -1) + ',\"rows\":[');
        let firstRow = true;
        for (const row of db.prepare('SELECT * FROM ' + q).iterate()) {
          if (hasJson && typeof row.json === 'string') {
            let value;
            try {
              value = JSON.parse(row.json);
            } catch {
              fail('PROFILE_INVALID_SQLITE', '旧项目数据库中存在无法解析的记录，未丢弃或跳过。');
            }
            if (t.name === 'projects') {
              projects++;
              if (value?.deletedAt) deletedProjects++;
            }
          }
          if (!firstRow) digest.update(',');
          firstRow = false;
          digest.update(JSON.stringify(row, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
        }
        digest.update(']}');
      }
      digest.update(']');
      sqliteHash = digest.digest('hex');
    } catch (e) {
      if (e.code?.startsWith('PROFILE_')) throw e;
      fail(
        'PROFILE_INVALID_SQLITE',
        '旧项目数据库无法安全读取，可能仍在使用或需要恢复；未启动空资料库。'
      );
    } finally {
      db?.close();
    }
  }
  const files = filesIn(io, dir),
    contentFiles = files.filter(
      (f) =>
        /^(?:assets|exports|writing|skills)[\\/]/.test(f.path) &&
        f.size > 0 &&
        !/(?:index\.json|\.md)$/i.test(f.path)
    );
  return {
    files,
    signature: sha(JSON.stringify(files.map(({ path, size, sha256 }) => ({ path, size, sha256 })))),
    snapshotSignature: sha(JSON.stringify(files)),
    meaningful: providers > 0 || projects > 0 || records > 0 || contentFiles.length > 0,
    providers,
    projects,
    deletedProjects,
    records,
    sqliteHash
  };
}
function assertInactive(io, dir, isAlive) {
  const f = path.join(dir, 'agent-connection.json');
  if (io.existsSync(f)) {
    let d;
    try {
      d = JSON.parse(io.readFileSync(f, 'utf8'));
    } catch {
      fail('PROFILE_SOURCE_ACTIVE', '旧资料的运行记录无法核对，请先正常退出所有旧版窗口。');
    }
    if (isAlive(d.pid))
      fail(
        'PROFILE_SOURCE_ACTIVE',
        '旧资料仍有运行中的软件进程（PID ' +
          d.pid +
          '），请先正常退出后再迁移；不会复制正在写入的数据库。'
      );
  }
}
function candidates(io, { home, appData, localAppData, legacySources }) {
  if (legacySources) return legacySources.map((p) => path.resolve(p));
  const list = [],
    packages = path.join(localAppData, 'Packages');
  if (io.existsSync(packages))
    for (const e of io.readdirSync(packages, { withFileTypes: true }))
      if (e.isDirectory() && /^OpenAI\.Codex_/i.test(e.name))
        list.push(path.join(packages, e.name, 'LocalCache', 'Roaming', '生姜自媒体'));
  list.push(path.join(appData, '生姜自媒体'));
  return list;
}
function prepareProfileLocation(options = {}) {
  const location = locateProfile(options);
  const home = options.home || os.homedir();
  if (
    location.profileMode === 'default' &&
    location.dataDir !== path.join(home, '.shengjiang-studio')
  ) {
    fs.mkdirSync(location.dataDir, { recursive: true });
    rememberDefaultProfile(home, location.dataDir);
  }
  return location;
}

function locateProfile({
  home = os.homedir(),
  appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
  localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
  customDataDir = process.env.SJ_DATA_DIR,
  argv = process.argv,
  defaultDataDir,
  legacySources,
  fsImpl = fs,
  isProcessAlive = processAlive,
  onProgress = () => {}
} = {}) {
  const updatedProfile = require('./update-install.cjs').parseUpdateProfile(argv);
  if (updatedProfile) customDataDir = updatedProfile;
  const io = fsImpl;
  if (customDataDir)
    return {
      dataDir: path.resolve(customDataDir),
      profileMode: 'custom',
      migration: { status: 'custom_profile_no_migration' }
    };
  const target = defaultDataDir || readDefaultProfile(home),
    parent = path.dirname(target),
    lock = target + '.migration.lock',
    journal = target + '.migration.json';
  if (io.existsSync(target)) {
    if (!io.lstatSync(target).isDirectory() || io.lstatSync(target).isSymbolicLink())
      fail('PROFILE_TARGET_INVALID', '固定资料位置不是普通目录，未启动或覆盖。');
    return {
      dataDir: target,
      profileMode: 'default',
      migration: { status: 'existing_target_kept' }
    };
  }
  io.mkdirSync(parent, { recursive: true });
  let fd;
  try {
    try {
      fd = io.openSync(lock, 'wx', 0o600);
      io.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let old;
      try {
        old = JSON.parse(io.readFileSync(lock, 'utf8'));
      } catch {
        fail('PROFILE_MIGRATION_BUSY', '资料迁移锁无法核对，未覆盖；请保留现场检查。');
      }
      if (isProcessAlive(old.pid))
        fail('PROFILE_MIGRATION_BUSY', '另一个软件进程正在准备资料迁移，请稍后重开。');
      io.unlinkSync(lock);
      fd = io.openSync(lock, 'wx', 0o600);
      io.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    }
    if (io.existsSync(target))
      return {
        dataDir: target,
        profileMode: 'default',
        migration: { status: 'existing_target_kept' }
      };
    let pending;
    if (io.existsSync(journal)) {
      pending = jsonFile(io, journal);
      if (pending.target !== target || pending.schema !== 'shengjiang.profile-migration.v1')
        fail('PROFILE_MIGRATION_CONFLICT', '已有迁移日志与固定目标不一致，未覆盖。');
    }
    const seen = new Set(),
      found = [];
    for (const source of candidates(io, { home, appData, localAppData, legacySources })) {
      if (!io.existsSync(source)) continue;
      const st = io.lstatSync(source, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink())
        fail('PROFILE_SOURCE_LINK', '旧资料入口不是普通目录，未自动迁移。');
      const key = st.dev + ':' + st.ino;
      if (seen.has(key)) continue;
      seen.add(key);
      assertInactive(io, source, isProcessAlive);
      onProgress({ phase: 'inspecting' });
      const detail = inspect(io, source);
      if (detail.meaningful) found.push({ source, sourceIdentity: key, ...detail });
    }
    if (!found.length) {
      if (pending && pending.status !== 'committed')
        fail(
          'PROFILE_MIGRATION_CONFLICT',
          '迁移尚未完成但原资料来源不可见，已保留日志和暂存目录。'
        );
      return { dataDir: target, profileMode: 'default', migration: { status: 'no_legacy_data' } };
    }
    if (new Set(found.map((s) => s.signature)).size > 1)
      fail(
        'PROFILE_MIGRATION_CONFLICT',
        '发现多份不同的旧资料，不能自动覆盖或混合。请先核对来源：' +
          found.map((s) => s.source).join('；')
      );
    const chosen = found[0];
    if (
      pending &&
      pending.status !== 'committed' &&
      (pending.sourceSignature !== chosen.signature ||
        (pending.sourceSnapshotSignature &&
          pending.sourceSnapshotSignature !== chosen.snapshotSignature) ||
        (pending.sourceIdentity
          ? pending.sourceIdentity !== chosen.sourceIdentity
          : pending.source !== chosen.source))
    )
      fail(
        'PROFILE_MIGRATION_CONFLICT',
        '旧资料在上次迁移后发生变化，已保留暂存与原件，未使用旧快照覆盖。'
      );
    const stage =
      pending && pending.status !== 'committed'
        ? pending.stage
        : target + '.migration-stage-' + crypto.randomUUID();
    if (
      path.dirname(path.resolve(stage)) !== parent ||
      !path.basename(stage).startsWith(path.basename(target) + '.migration-stage-') ||
      (io.existsSync(stage) && io.lstatSync(stage).isSymbolicLink())
    )
      fail('PROFILE_MIGRATION_CONFLICT', '迁移暂存位置无效，未移动文件。');
    io.mkdirSync(stage, { recursive: true });
    const log = {
      schema: 'shengjiang.profile-migration.v1',
      status: 'copying',
      source: chosen.source,
      sourceIdentity: chosen.sourceIdentity,
      sourceSignature: chosen.signature,
      sourceSnapshotSignature: chosen.snapshotSignature,
      sqliteHash: chosen.sqliteHash,
      target,
      stage,
      startedAt: pending?.startedAt || new Date().toISOString(),
      files: chosen.files,
      counts: {
        providers: chosen.providers,
        projects: chosen.projects,
        deletedProjects: chosen.deletedProjects
      },
      pid: process.pid
    };
    atomicJson(io, journal, log);
    try {
      let completed = 0;
      for (const f of chosen.files) {
        onProgress({ phase: 'copying', completed: completed++, total: chosen.files.length });
        const src = path.join(chosen.source, f.path),
          dest = path.join(stage, f.path);
        io.mkdirSync(path.dirname(dest), { recursive: true });
        if (io.existsSync(dest)) {
          if (io.lstatSync(dest).isSymbolicLink() || digestFile(io, dest).sha256 !== f.sha256)
            fail('PROFILE_MIGRATION_CONFLICT', '暂存文件与已冻结旧源不一致，未覆盖：' + f.path);
        } else {
          const tmp = dest + '.profile-copy.tmp';
          if (io.existsSync(tmp) && io.lstatSync(tmp).isSymbolicLink())
            fail('PROFILE_MIGRATION_CONFLICT', '迁移单文件暂存包含链接，未覆盖。');
          io.copyFileSync(src, tmp);
          if (digestFile(io, tmp).sha256 !== f.sha256)
            fail('PROFILE_MIGRATION_COPY', '单文件暂存字节校验失败：' + f.path);
          io.renameSync(tmp, dest);
        }
        if (digestFile(io, dest).sha256 !== f.sha256)
          fail('PROFILE_MIGRATION_COPY', '资料复制后的字节校验不一致：' + f.path);
      }
      onProgress({ phase: 'verifying' });
      assertInactive(io, chosen.source, isProcessAlive);
      const after = inspect(io, chosen.source),
        staged = inspect(io, stage);
      if (
        after.snapshotSignature !== chosen.snapshotSignature ||
        staged.signature !== chosen.signature ||
        staged.sqliteHash !== chosen.sqliteHash ||
        staged.projects !== chosen.projects ||
        staged.deletedProjects !== chosen.deletedProjects
      )
        fail(
          'PROFILE_MIGRATION_CHANGED',
          '复制期间源资料或暂存版本发生变化，保留原件与日志，未启用半份资料。'
        );
      log.status = 'verified';
      atomicJson(io, journal, log);
      atomicJson(io, path.join(stage, '.profile-migration.json'), {
        schema: log.schema,
        source: log.source,
        sourceSignature: log.sourceSignature,
        counts: log.counts,
        verifiedAt: new Date().toISOString(),
        originalKept: true
      });
      if (io.existsSync(target))
        fail('PROFILE_MIGRATION_CONFLICT', '迁移期间目标资料目录已出现，未覆盖。');
      io.renameSync(stage, target);
      log.status = 'committed';
      log.committedAt = new Date().toISOString();
      atomicJson(io, journal, log);
      return {
        dataDir: target,
        profileMode: 'default',
        migration: {
          status: 'migrated',
          source: chosen.source,
          originalKept: true,
          counts: log.counts
        }
      };
    } catch (e) {
      log.status = 'failed';
      log.errorCode = e.code || 'PROFILE_MIGRATION_COPY';
      try {
        atomicJson(io, journal, log);
      } catch {}
      if (e.code?.startsWith('PROFILE_')) throw e;
      fail(
        'PROFILE_MIGRATION_COPY',
        '资料迁移未完成，原件、日志及暂存目录已保留，可在排除读写故障后恢复。'
      );
    }
  } finally {
    if (fd !== undefined) {
      io.closeSync(fd);
      try {
        io.unlinkSync(lock);
      } catch {}
    }
  }
}
function prepareProfileStartup(options = {}) {
  const home = options.home || os.homedir(),
    custom = options.customDataDir ?? process.env.SJ_DATA_DIR,
    argv = options.argv || process.argv;
  const updated = require('./update-install.cjs').parseUpdateProfile(argv);
  if (custom || updated) return { location: prepareProfileLocation(options) };
  const target = prepareDefaultProfile(home, options.installedExecutable),
    resolvedOptions = { ...options, home, argv, customDataDir: custom, defaultDataDir: target };
  if (fs.existsSync(target)) return { location: prepareProfileLocation(resolvedOptions) };
  const roots = candidates(fs, {
    home,
    appData: options.appData || process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
    localAppData:
      options.localAppData || process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
    legacySources: options.legacySources
  });
  if (!roots.some((p) => fs.existsSync(p)) && !fs.existsSync(target + '.migration.json'))
    return { location: prepareProfileLocation(resolvedOptions) };
  return { pending: true, target, options: resolvedOptions };
}
module.exports = { prepareProfileLocation, prepareProfileStartup };
