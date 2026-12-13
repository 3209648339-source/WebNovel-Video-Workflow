'use strict';
// Only disposable browser caches and media.cjs's exact interrupted render scratch
// layout are candidates. No business document, journal, credential or *.tmp sweep.
const fs = require('node:fs'),
  path = require('node:path');
const COMMANDS = ['maintenance.cache.inspect', 'maintenance.cache.clear'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RENDER_DIR = /^\.shengjiang-render-[a-z0-9]{6}$/i;
const RENDER_FILE = /^(?:clip-\d+\.mp4|concat\.txt|joined\.mp4|mixed\.mp4)$/;
const ENGINE_ROOTS = [
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'DawnCache',
  'GrShaderCache',
  'ShaderCache'
];
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const REASONS = {
  UNSAFE_PATH: '路径不是可验证的普通缓存位置，已保留。',
  LINK: '检测到链接或重解析路径，未跟随。',
  HARDLINK: '检测到多链接文件，已保留。',
  IO: '部分缓存无法读取或删除，已保留。',
  CHANGED: '文件或目录在检查后发生变化，已保留。',
  UNKNOWN_RUNTIME: '暂时无法核对运行任务，已保留。',
  MEDIA_BUSY: '媒体任务正在运行，临时片段已保留。',
  ACTIVE_PATH: '运行任务涉及此位置，已保留。',
  UNRECOGNIZED: '临时目录含非本软件约定的文件，整目录已保留。',
  ENGINE_RUNNING: '图形与代码缓存由运行中的浏览器管理，本次仅统计，不直接删除。',
  BROWSER_UNAVAILABLE: '当前环境未提供浏览器缓存清理接口。',
  LIMIT: '缓存文件过多或层级过深，未完整统计，已保留。'
};
const normalize = (value) => {
  const r = path.resolve(value);
  return process.platform === 'win32' ? r.toLowerCase() : r;
};
const samePath = (a, b) => normalize(a) === normalize(b);
const inside = (root, value) => {
  const rel = path.relative(normalize(root), normalize(value));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
};
const overlaps = (a, b) => inside(a, b) || inside(b, a);
const identity = (s) =>
  [
    String(s.dev),
    String(s.ino),
    String(s.size),
    String(s.mtimeNs ?? s.mtimeMs),
    String(s.ctimeNs ?? s.ctimeMs)
  ].join(':');
const directoryIdentity = (s) => String(s.dev) + ':' + String(s.ino);
const link = (s) =>
  s.isSymbolicLink() ||
  s.isReparsePoint?.() === true ||
  s.reparsePoint === true ||
  Boolean(Number(s.fileAttributes || 0) & 0x400);
const aggregate = (items, code, files = 0, bytes = 0) => {
  const found = items.find((x) => x.code === code);
  if (found) {
    found.files += files;
    found.bytes += bytes;
  } else items.push({ code, reason: REASONS[code] || REASONS.IO, files, bytes });
};
function category(key, label, description) {
  return {
    key,
    label,
    description,
    bytes: 0,
    files: 0,
    eligibleBytes: 0,
    eligibleFiles: 0,
    eligible: false,
    blocked: [],
    estimated: true
  };
}
class CacheMaintenance {
  constructor({
    dataDir,
    getRuntimeState,
    clearBrowserCache,
    io = fs,
    maxEntries = 200000,
    maxDepth = 32
  } = {}) {
    if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir))
      fail('CACHE_DIRECTORY', '缓存维护需要明确的本机资料目录。');
    this.io = io;
    this.dataDir = path.resolve(dataDir);
    this.getRuntimeState = getRuntimeState;
    this.clearBrowserCache = clearBrowserCache;
    this.maxEntries = maxEntries;
    this.maxDepth = maxDepth;
    this.clearing = false;
  }
  async dispatch(command, args = {}) {
    if (command === 'maintenance.cache.inspect') return this.inspect();
    if (command === 'maintenance.cache.clear') return this.clear(args);
    fail('UNKNOWN_COMMAND', '未知缓存维护操作。');
  }
  async runtime() {
    try {
      const r = await this.getRuntimeState?.();
      return r &&
        r.known === true &&
        typeof r.mediaBusy === 'boolean' &&
        Array.isArray(r.activePaths) &&
        r.activePaths.every((p) => typeof p === 'string' && path.isAbsolute(p))
        ? { known: true, mediaBusy: r.mediaBusy === true, activePaths: r.activePaths }
        : { known: false, mediaBusy: true, activePaths: [] };
    } catch {
      return { known: false, mediaBusy: true, activePaths: [] };
    }
  }
  anchor() {
    const s = this.io.lstatSync(this.dataDir, { bigint: true });
    if (!s.isDirectory() || link(s)) fail('CACHE_UNSAFE_PATH', REASONS.UNSAFE_PATH);
    const root = this.io.realpathSync(this.dataDir);
    return { root, identity: directoryIdentity(s) };
  }
  guard(anchor, file, expected) {
    if (!inside(anchor.root, file)) fail('CACHE_UNSAFE_PATH', REASONS.UNSAFE_PATH);
    const root = this.io.lstatSync(this.dataDir, { bigint: true });
    if (
      !root.isDirectory() ||
      link(root) ||
      directoryIdentity(root) !== anchor.identity ||
      !samePath(this.io.realpathSync(this.dataDir), anchor.root)
    )
      fail('CACHE_CHANGED', REASONS.CHANGED);
    const rel = path.relative(anchor.root, file),
      parts = rel ? rel.split(path.sep) : [];
    let current = anchor.root,
      stat = root;
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      stat = this.io.lstatSync(current, { bigint: true });
      if (link(stat)) fail('CACHE_LINK', REASONS.LINK);
      if (!samePath(this.io.realpathSync(current), current)) fail('CACHE_LINK', REASONS.LINK);
      if (i < parts.length - 1 && !stat.isDirectory())
        fail('CACHE_UNSAFE_PATH', REASONS.UNSAFE_PATH);
    }
    if (expected && identity(stat) !== expected) fail('CACHE_CHANGED', REASONS.CHANGED);
    return stat;
  }
  errorCode(e) {
    return e.code === 'CACHE_LINK'
      ? 'LINK'
      : e.code === 'CACHE_CHANGED'
        ? 'CHANGED'
        : e.code === 'CACHE_UNSAFE_PATH'
          ? 'UNSAFE_PATH'
          : 'IO';
  }
  scanTree(anchor, root, cat, candidates) {
    let count = 0;
    const walk = (file, depth) => {
      if (++count > this.maxEntries || depth > this.maxDepth) {
        aggregate(cat.blocked, 'LIMIT');
        return;
      }
      let s;
      try {
        s = this.guard(anchor, file);
      } catch (e) {
        if (e.code === 'ENOENT') return;
        aggregate(cat.blocked, this.errorCode(e), 1);
        return;
      }
      if (s.isDirectory()) {
        let names;
        try {
          names = this.io.readdirSync(file);
        } catch {
          aggregate(cat.blocked, 'IO');
          return;
        }
        for (const name of names) {
          if (count > this.maxEntries) break;
          walk(path.join(file, name), depth + 1);
        }
        return;
      }
      if (!s.isFile()) {
        aggregate(cat.blocked, 'UNSAFE_PATH', 1);
        return;
      }
      const bytes = Number(s.size);
      cat.files++;
      cat.bytes += bytes;
      if (s.nlink > 1n) {
        aggregate(cat.blocked, 'HARDLINK', 1, bytes);
        return;
      }
      candidates.push({ file, bytes, identity: identity(s) });
    };
    walk(root, 0);
  }
  scanRender(anchor, cat, runtime) {
    const candidates = [],
      parents = [],
      exportsDir = path.join(anchor.root, 'exports');
    let exportsNames, exportsIdentity;
    try {
      const s = this.guard(anchor, exportsDir);
      if (!s.isDirectory()) {
        aggregate(cat.blocked, 'UNSAFE_PATH');
        return { candidates, parents };
      }
      exportsIdentity = directoryIdentity(s);
      exportsNames = this.io.readdirSync(exportsDir);
    } catch (e) {
      if (e.code !== 'ENOENT') aggregate(cat.blocked, this.errorCode(e));
      return { candidates, parents };
    }
    for (const name of exportsNames) {
      if (!UUID.test(name)) continue;
      const parent = path.join(exportsDir, name);
      let names, parentIdentity;
      try {
        const p = this.guard(anchor, parent);
        if (!p.isDirectory()) continue;
        parentIdentity = directoryIdentity(p);
        names = this.io.readdirSync(parent);
      } catch (e) {
        aggregate(cat.blocked, this.errorCode(e));
        continue;
      }
      for (const child of names) {
        if (!RENDER_DIR.test(child)) continue;
        const root = path.join(parent, child);
        let entries, s;
        try {
          s = this.guard(anchor, root);
          if (!s.isDirectory()) {
            aggregate(cat.blocked, 'UNSAFE_PATH');
            continue;
          }
          entries = this.io.readdirSync(root);
        } catch (e) {
          aggregate(cat.blocked, this.errorCode(e));
          continue;
        }
        if (entries.length > this.maxEntries) {
          aggregate(cat.blocked, 'LIMIT');
          continue;
        }
        const files = [];
        let invalid = false;
        for (const entry of entries) {
          const file = path.join(root, entry);
          try {
            const st = this.guard(anchor, file);
            if (!st.isFile() || !RENDER_FILE.test(entry) || st.nlink > 1n) {
              invalid = true;
              aggregate(
                cat.blocked,
                st.nlink > 1n ? 'HARDLINK' : 'UNRECOGNIZED',
                1,
                st.isFile() ? Number(st.size) : 0
              );
              continue;
            }
            files.push({
              file,
              bytes: Number(st.size),
              identity: identity(st),
              root,
              ancestors: [
                { file: exportsDir, identity: exportsIdentity },
                { file: parent, identity: parentIdentity },
                { file: root, identity: directoryIdentity(s) }
              ]
            });
          } catch (e) {
            invalid = true;
            aggregate(cat.blocked, this.errorCode(e), 1);
          }
        }
        const bytes = files.reduce((n, f) => n + f.bytes, 0);
        cat.files += files.length;
        cat.bytes += bytes;
        let blocked = invalid
          ? 'UNRECOGNIZED'
          : !runtime.known
            ? 'UNKNOWN_RUNTIME'
            : runtime.mediaBusy
              ? 'MEDIA_BUSY'
              : runtime.activePaths.some((active) => overlaps(active, root))
                ? 'ACTIVE_PATH'
                : null;
        if (blocked) {
          aggregate(cat.blocked, blocked, files.length, bytes);
          continue;
        }
        candidates.push(...files);
        parents.push({ file: root, identity: directoryIdentity(s) });
      }
    }
    return { candidates, parents };
  }
  async scan() {
    const runtime = await this.runtime(),
      categories = [
        category('browser_http', '网页加载缓存', '可重新下载的网页资源，由浏览器自身清理。'),
        category(
          'render_temp',
          '已中断合成临时片段',
          '仅识别导出任务目录内临时片段；完整成片、素材和任务工件始终保留。'
        ),
        category('engine_cache', '图形与代码缓存', '运行中仅统计；不直接删除浏览器正在管理的文件。')
      ],
      files = new Map(),
      parents = [];
    let anchor;
    try {
      anchor = this.anchor();
    } catch {
      for (const cat of categories) aggregate(cat.blocked, 'UNSAFE_PATH');
      return { categories, files, parents, runtime, anchor: null };
    }
    const browser = categories[0],
      web = [];
    this.scanTree(anchor, path.join(anchor.root, 'Cache'), browser, web);
    if (!runtime.known)
      aggregate(
        browser.blocked,
        'UNKNOWN_RUNTIME',
        web.length,
        web.reduce((n, f) => n + f.bytes, 0)
      );
    if (typeof this.clearBrowserCache !== 'function')
      aggregate(
        browser.blocked,
        'BROWSER_UNAVAILABLE',
        web.length,
        web.reduce((n, f) => n + f.bytes, 0)
      );
    if (runtime.activePaths.some((active) => overlaps(active, path.join(anchor.root, 'Cache'))))
      aggregate(
        browser.blocked,
        'ACTIVE_PATH',
        web.length,
        web.reduce((n, f) => n + f.bytes, 0)
      );
    if (!browser.blocked.length && web.length) {
      browser.eligible = true;
      browser.eligibleFiles = web.length;
      browser.eligibleBytes = browser.bytes;
    }
    files.set(browser.key, web);
    const render = this.scanRender(anchor, categories[1], runtime);
    files.set('render_temp', render.candidates);
    parents.push(...render.parents);
    categories[1].eligibleFiles = render.candidates.length;
    categories[1].eligibleBytes = render.candidates.reduce((n, f) => n + f.bytes, 0);
    categories[1].eligible = render.candidates.length > 0;
    const engine = categories[2],
      engineFiles = [];
    for (const name of ENGINE_ROOTS)
      this.scanTree(anchor, path.join(anchor.root, name), engine, engineFiles);
    if (engine.files || engine.blocked.length)
      aggregate(engine.blocked, 'ENGINE_RUNNING', engine.files, engine.bytes);
    const saved = category(
      'saved_exports',
      '导出目录占用',
      '只读总占用（含临时片段），不计入缓存合计。可用“打开导出目录”核对后自行整理；不会按年龄自动删除。'
    );
    saved.informational = true;
    this.scanTree(anchor, path.join(anchor.root, 'exports'), saved, []);
    categories.push(saved);
    return { categories, files, parents, runtime, anchor };
  }
  publicScan(scan) {
    const totals = { bytes: 0, files: 0, eligibleBytes: 0, eligibleFiles: 0 };
    for (const c of scan.categories)
      if (!c.informational) for (const key of Object.keys(totals)) totals[key] += c[key];
    return {
      schema: 'shengjiang.cache-maintenance.v1',
      scannedAt: new Date().toISOString(),
      estimated: true,
      busy: this.clearing,
      categories: scan.categories,
      totals,
      preserved:
        '模型密钥与安全存储、全部作品和版本、素材与成片、创作任务工件、聊天历史与压缩记录、榜单快照和监控全部保留。',
      notes: [
        '只清理明确白名单中的可再生缓存，文件大小为估算，实际释放空间以系统为准。',
        '导出目录只读占用另列，不计入缓存合计，也不会自动删除。',
        '不会清除 Cookie、站点存储、Local State 或当前诊断日志。'
      ]
    };
  }
  async inspect() {
    return this.publicScan(await this.scan());
  }
  async clear(args = {}) {
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).some((k) => !['keys', 'requestId'].includes(k)) ||
      !Array.isArray(args.keys) ||
      !args.keys.length ||
      new Set(args.keys).size !== args.keys.length ||
      args.keys.some((key) => !['browser_http', 'render_temp'].includes(key))
    )
      fail('CACHE_ARGUMENT', '请选择可清理的缓存类别；不接受文件路径或业务资料。');
    if (this.clearing) fail('CACHE_BUSY', '缓存正在清理，请稍候。');
    this.clearing = true;
    try {
      const before = await this.scan(),
        results = [];
      for (const key of args.keys) {
        const cat = before.categories.find((c) => c.key === key),
          result = {
            key,
            removedBytes: 0,
            removedFiles: 0,
            estimated: key === 'browser_http',
            blocked: structuredClone(cat.blocked),
            failures: []
          };
        results.push(result);
        if (!cat.eligible || !before.anchor) continue;
        if (key === 'browser_http') {
          const current = await this.scan(),
            fresh = current.categories.find((c) => c.key === key);
          if (!fresh.eligible) {
            result.blocked = fresh.blocked;
            continue;
          }
          try {
            await this.clearBrowserCache();
            const after = await this.scan(),
              remaining = after.categories.find((c) => c.key === key);
            result.removedBytes = Math.max(0, fresh.bytes - remaining.bytes);
            result.removedFiles = Math.max(0, fresh.files - remaining.files);
          } catch {
            aggregate(result.failures, 'IO');
          }
          continue;
        }
        for (const item of before.files.get(key) || []) {
          const runtime = await this.runtime();
          if (
            !runtime.known ||
            runtime.mediaBusy ||
            runtime.activePaths.some((active) => overlaps(active, item.root))
          ) {
            aggregate(
              result.blocked,
              !runtime.known ? 'UNKNOWN_RUNTIME' : runtime.mediaBusy ? 'MEDIA_BUSY' : 'ACTIVE_PATH',
              1,
              item.bytes
            );
            continue;
          }
          try {
            for (const parent of item.ancestors) {
              const st = this.guard(before.anchor, parent.file);
              if (!st.isDirectory() || directoryIdentity(st) !== parent.identity)
                fail('CACHE_CHANGED', REASONS.CHANGED);
            }
            const s = this.guard(before.anchor, item.file, item.identity);
            if (!s.isFile() || s.nlink > 1n) fail('CACHE_CHANGED', REASONS.CHANGED);
            this.io.unlinkSync(item.file);
            result.removedFiles++;
            result.removedBytes += item.bytes;
          } catch (e) {
            aggregate(result.failures, this.errorCode(e), 1, item.bytes);
          }
        }
        for (const parent of before.parents) {
          try {
            const s = this.guard(before.anchor, parent.file);
            if (!s.isDirectory() || directoryIdentity(s) !== parent.identity) continue;
            if (this.io.readdirSync(parent.file).length === 0) this.io.rmdirSync(parent.file);
          } catch {
            /* Nonempty, changed or occupied directories are retained. */
          }
        }
      }
      const remaining = this.publicScan(await this.scan());
      return {
        schema: 'shengjiang.cache-clear.v1',
        finishedAt: new Date().toISOString(),
        removedBytes: results.reduce((n, r) => n + r.removedBytes, 0),
        removedFiles: results.reduce((n, r) => n + r.removedFiles, 0),
        estimated: results.some((r) => r.estimated),
        partial: results.some((r) => r.failures.length || r.blocked.length),
        categories: results,
        remaining
      };
    } finally {
      this.clearing = false;
    }
  }
}
module.exports = { CacheMaintenance, COMMANDS };
