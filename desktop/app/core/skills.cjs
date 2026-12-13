'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const { crc32 } = require('node:zlib');
const { isWithdrawnWritingMaterial } = require('./writing-public-materials.cjs');

const COMMANDS = ['skills.list', 'skills.get', 'skills.read', 'skills.import', 'skills.remove'];
const EXTENSIONS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.csv', '.toml']);
const KINDS = new Set(['text', 'image', 'video', 'general']);
const LIMITS = Object.freeze({
  entries: 1024,
  files: 256,
  fileBytes: 256 * 1024,
  totalBytes: 4 * 1024 * 1024,
  zipBytes: 32 * 1024 * 1024
});
const copy = (value) => JSON.parse(JSON.stringify(value));
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function requireShareableWritingSkill(bundle) {
  if (bundle.files.some((file) => isWithdrawnWritingMaterial(file.content)))
    fail(
      'skill_private_moved',
      '此历史技能已转入服务端。请选择当前通用写作说明以继续使用文字节点。'
    );
}
function text(value, label, max = 200, optional = false) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    value.includes('\0') ||
    (!optional && !value.trim())
  )
    fail('invalid_skill_input', `${label}格式不正确`);
  return value;
}
function identifier(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value))
    fail('invalid_skill_id', '技能标识格式不正确');
  return value;
}
function relative(value, directory = false) {
  text(value, '技能文件路径', 1024);
  const normalized = value.replace(/\\/g, '/').replace(directory ? /\/$/ : /$^/, '');
  if (
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || /[:\x00-\x1f]/.test(part))
  )
    fail('unsafe_skill_path', '技能文件必须使用包内相对路径，不能越出目录');
  return normalized;
}
function decode(buffer, label, unicode = false) {
  let value;
  try {
    value = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    if (unicode) fail('invalid_skill_encoding', `${label}不是有效的 UTF-8 文本`);
    try {
      value = new TextDecoder('gb18030', { fatal: true }).decode(buffer);
    } catch {
      fail('invalid_skill_encoding', `${label}不是可读取的 UTF-8 或 GBK 文本`);
    }
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/.test(value))
    fail('invalid_skill_text', `${label}包含二进制或无效文本`);
  return value.replace(/^\ufeff/, '');
}
function metadata(entry, fallback) {
  const front = entry.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? '';
  const field = (name) =>
    front
      .match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1]
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
  return {
    name: (field('name') || fallback).slice(0, 200),
    description: (field('description') || '').slice(0, 2000)
  };
}
function canonical(bundle) {
  return JSON.stringify({
    name: bundle.name,
    description: bundle.description,
    kind: bundle.kind,
    files: bundle.files.map((file) => [file.path, file.content])
  });
}

// Imported packages are immutable text snapshots. No package file is executed or
// extracted to its original path, and removal never destroys a referenced version.
class SkillsService {
  constructor({ dataDir }) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.root = path.join(fs.realpathSync(dataDir), 'skills');
    fs.mkdirSync(this.root, { recursive: true });
    if (fs.realpathSync(this.root) !== this.root)
      fail('unsafe_skill_storage', '技能存储目录不能是符号链接');
    this.indexPath = path.join(this.root, 'index.json');
    this.bundled = new Map();
    this.queue = Promise.resolve();
    if (!fs.existsSync(this.indexPath)) this._save({ skills: [] });
  }
  _index() {
    let index;
    try {
      index = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
    } catch {
      fail('skill_library_corrupt', '技能索引无法读取，请保留文件后恢复备份');
    }
    if (!index || !Array.isArray(index.skills)) fail('skill_library_corrupt', '技能索引格式不正确');
    return index;
  }
  _save(index) {
    const temp = path.join(this.root, `.index-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify(index), { flag: 'wx', encoding: 'utf8' });
      fs.renameSync(temp, this.indexPath);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  _metadata(record) {
    const result = copy(record);
    delete result.versions;
    delete result.removedAt;
    return result;
  }
  _lookup(id, version) {
    identifier(id);
    const record = this._index().skills.find((skill) => skill.id === id);
    if (!record || (record.removedAt && !version))
      fail('skill_not_found', '技能已移除或不存在，请重新选择');
    version ??= record.version;
    if (!/^[a-f0-9]{64}$/.test(version) || !record.versions.includes(version))
      fail('skill_version_not_found', '技能版本不存在；不会静默替换成新版本');
    return { record, version };
  }
  _bundle(id, version) {
    const found = this._lookup(id, version);
    const bundled = this.bundled.get(found.version);
    const bundle = bundled?.id === id ? bundled.bundle : this._storedBundle(found.version);
    requireShareableWritingSkill(bundle);
    return { ...found, bundle };
  }
  _storedBundle(version) {
    let bundle;
    try {
      bundle = JSON.parse(fs.readFileSync(path.join(this.root, `${version}.json`), 'utf8'));
    } catch {
      fail('skill_snapshot_missing', '技能版本快照损坏或缺失，请重新导入');
    }
    if (
      !Array.isArray(bundle?.files) ||
      !bundle.files.length ||
      bundle.files.length > LIMITS.files ||
      bundle.files.some(
        (file) =>
          typeof file?.path !== 'string' ||
          typeof file.content !== 'string' ||
          file.sha256 !== digest(file.content) ||
          file.bytes !== Buffer.byteLength(file.content, 'utf8')
      ) ||
      digest(canonical(bundle)) !== version
    )
      fail('skill_snapshot_changed', '技能版本快照校验失败，未读取被改动的内容');
    return bundle;
  }
  mountBundled({ sourcePath, name, legacyName }) {
    const index = this._index();
    const id = 'builtin-' + identifier(path.basename(sourcePath));
    const record =
      index.skills.find((skill) => skill.id === id) ||
      index.skills.find((skill) => skill.name === name) ||
      (legacyName ? index.skills.find((skill) => skill.name === legacyName) : undefined);
    const bundle = this._makeBundle(
      this._directory(fs.realpathSync(sourcePath)),
      name,
      'text',
      name
    );
    requireShareableWritingSkill(bundle);
    const version = digest(canonical(bundle));
    const saved = this._record(record, id, bundle, version);
    this.bundled.set(version, { id: saved.id, bundle });
    if (!record || record.version !== version || record.removedAt) this._saveRecord(index, saved);
  }
  // Keep historical canvas bindings resolvable through application upgrades.
  // Merely listing or reading a bundled skill does not create a profile copy.
  pinBundled({ skillId, skillVersion }) {
    const mounted = this.bundled.get(skillVersion);
    if (!mounted || mounted.id !== skillId) return;
    this._writeBundle(skillVersion, mounted.bundle);
    this._storedBundle(skillVersion);
  }
  list() {
    return {
      skills: this._index()
        .skills.filter((skill) => !skill.removedAt)
        .map((skill) => this._metadata(skill))
    };
  }
  get(args) {
    const { record, bundle, version } = this._bundle(args.id, args.version);
    return {
      ...this._metadata(record),
      name: bundle.name,
      description: bundle.description,
      kind: bundle.kind,
      version,
      fileCount: bundle.files.length,
      byteSize: bundle.files.reduce((sum, file) => sum + file.bytes, 0),
      files: bundle.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })),
      entryContent: bundle.files.find((file) => file.path === 'SKILL.md').content
    };
  }
  read(args) {
    const { version, bundle } = this._bundle(args.id, args.version),
      filePath = relative(args.path);
    const file = bundle.files.find((file) => file.path === filePath);
    if (!file) fail('skill_file_not_found', '技能包中没有这个文本文件');
    return { id: args.id, version, path: file.path, content: file.content, sha256: file.sha256 };
  }
  freeze(config) {
    const { skillId, skillVersion, skillMode = 'references' } = config;
    if (!skillId && !skillVersion) return undefined;
    if (!skillId || !skillVersion || !['references', 'on-demand'].includes(skillMode))
      fail('invalid_skill_binding', '请选择完整技能版本和读取方式');
    const details = this.get({ id: skillId, version: skillVersion });
    if (!['text', 'general'].includes(details.kind))
      fail('skill_kind_mismatch', '文字节点只能使用文字或通用技能');
    const result = {
      id: skillId,
      version: skillVersion,
      name: details.name,
      mode: skillMode,
      entryContent: details.entryContent,
      files: details.files,
      references: [],
      warnings: []
    };
    if (skillMode === 'references') {
      const referenced = new Set();
      const candidates = [
        ...details.entryContent.matchAll(/\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)
      ].map((match) => match[1]);
      candidates.push(
        ...[
          ...details.entryContent.matchAll(/`([^`\r\n]+\.(?:md|txt|json|yaml|yml|csv|toml))`/gi)
        ].map((match) => match[1])
      );
      for (let value of candidates) {
        if (/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(value)) continue;
        value = value.split('#')[0];
        if (!value) continue;
        try {
          value = decodeURIComponent(value);
        } catch {
          result.warnings.push('入口存在无效的引用编码');
          continue;
        }
        if (value.startsWith('./')) value = value.slice(2);
        let normalized;
        try {
          normalized = relative(value);
        } catch {
          result.warnings.push(`未读取越界引用：${value.slice(0, 200)}`);
          continue;
        }
        if (normalized === 'SKILL.md' || referenced.has(normalized)) continue;
        if (!details.files.some((file) => file.path === normalized)) {
          result.warnings.push(`入口引用未在包中找到：${normalized}`);
          continue;
        }
        referenced.add(normalized);
        result.references.push(this.read({ id: skillId, version: skillVersion, path: normalized }));
      }
    }
    if (JSON.stringify(result).length > 350000)
      fail(
        'skill_context_limit',
        '技能入口和显式引用超过本次文字任务上限，请减少引用或改用按需读取'
      );
    return result;
  }
  async execute(command, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args))
      fail('invalid_skill_input', '技能参数必须是对象');
    if (command === 'skills.list') return this.list();
    if (command === 'skills.get') return this.get(args);
    if (command === 'skills.read') return this.read(args);
    if (command === 'skills.remove') {
      const index = this._index(),
        { record } = this._lookup(args.id);
      index.skills.find((skill) => skill.id === record.id).removedAt = now();
      this._save(index);
      return { id: record.id, removed: true, snapshotsPreserved: true };
    }
    if (command !== 'skills.import') fail('unknown_command', '未知技能操作');
    const task = this.queue.then(() => this._import(args));
    this.queue = task.catch(() => {});
    return task;
  }
  _directory(source) {
    const files = [];
    let entries = 0,
      total = 0;
    const walk = (dir, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (++entries > LIMITS.entries) fail('skill_package_limit', '技能包文件数量超过上限');
        if (entry.isSymbolicLink()) fail('unsafe_skill_symlink', '技能包不能包含符号链接');
        if (
          entry.isDirectory() &&
          ['.git', 'node_modules', '__pycache__', '.venv'].includes(entry.name)
        )
          continue;
        const rel = relative(prefix + entry.name),
          full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full, `${rel}/`);
        else if (entry.isFile() && EXTENSIONS.has(path.extname(rel).toLowerCase())) {
          const fd = fs.openSync(full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
          try {
            const stat = fs.fstatSync(fd),
              resolved = fs.realpathSync(full),
              local = path.relative(source, resolved);
            if (
              !stat.isFile() ||
              local.startsWith('..') ||
              path.isAbsolute(local) ||
              fs.lstatSync(full).isSymbolicLink()
            )
              fail('unsafe_skill_symlink', '技能文件越出用户选择的目录');
            if (
              stat.size > LIMITS.fileBytes ||
              total + stat.size > LIMITS.totalBytes ||
              files.length >= LIMITS.files
            )
              fail('skill_package_limit', '技能文本包超过大小或数量上限');
            const bytes = fs.readFileSync(fd);
            if (bytes.length > LIMITS.fileBytes || total + bytes.length > LIMITS.totalBytes)
              fail('skill_package_limit', '技能文件读取期间超过大小上限');
            total += bytes.length;
            files.push({ path: rel, content: decode(bytes, rel) });
          } finally {
            fs.closeSync(fd);
          }
        }
      }
    };
    walk(source);
    return files;
  }
  async _zip(source) {
    const unzipper = require('unzipper');
    let archive;
    try {
      archive = await unzipper.Open.file(source);
    } catch {
      fail('invalid_skill_zip', '无法读取 ZIP 技能包，请检查文件是否完整');
    }
    if (archive.files.length > LIMITS.entries) fail('skill_package_limit', 'ZIP 技能包条目过多');
    const files = [],
      names = new Set();
    let total = 0;
    for (const entry of archive.files) {
      const name = decode(entry.pathBuffer, 'ZIP 文件名', entry.isUnicode),
        rel = relative(name, entry.type === 'Directory');
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (mode === 0xa000) fail('unsafe_skill_symlink', 'ZIP 技能包不能包含符号链接');
      if (entry.type === 'Directory') continue;
      if (names.has(rel.toLowerCase()))
        fail('duplicate_skill_path', '技能包中存在重复或大小写冲突的文件路径');
      names.add(rel.toLowerCase());
      if (!EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
      if (entry.flags & 1) fail('encrypted_skill_zip', '不支持加密技能包，请先解密后重新导入');
      if (![0, 8].includes(entry.compressionMethod))
        fail('unsupported_skill_zip', '技能 ZIP 使用了不支持的压缩方式');
      if (
        entry.uncompressedSize > LIMITS.fileBytes ||
        total + entry.uncompressedSize > LIMITS.totalBytes ||
        files.length >= LIMITS.files
      )
        fail('skill_package_limit', '技能文本包超过大小或数量上限');
      const chunks = [];
      let size = 0;
      const stream = entry.stream();
      try {
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > LIMITS.fileBytes || total + size > LIMITS.totalBytes) {
            stream.destroy();
            fail('skill_package_limit', '技能 ZIP 解压文本超过大小上限');
          }
          chunks.push(chunk);
        }
      } catch (error) {
        if (error.code === 'skill_package_limit') throw error;
        fail('invalid_skill_zip', 'ZIP 文件内容损坏或不完整');
      }
      const bytes = Buffer.concat(chunks);
      if (
        size !== entry.uncompressedSize ||
        (typeof crc32 === 'function' && crc32(bytes) >>> 0 !== entry.crc32 >>> 0)
      )
        fail('invalid_skill_zip', 'ZIP 文件校验失败，未导入损坏的文本');
      total += size;
      files.push({ path: rel, content: decode(bytes, rel) });
    }
    return files;
  }
  async _import(args) {
    text(args.sourcePath, '技能包路径', 32768);
    if (!path.isAbsolute(args.sourcePath)) fail('unsafe_skill_path', '请选择本地完整技能包路径');
    const source = fs.realpathSync(args.sourcePath),
      stat = fs.lstatSync(args.sourcePath),
      actual = fs.statSync(source);
    if (stat.isSymbolicLink()) fail('unsafe_skill_symlink', '技能包来源不能是符号链接');
    const local = path.relative(source, this.root);
    if (local === '' || (!local.startsWith('..') && !path.isAbsolute(local)))
      fail('unsafe_skill_path', '不能把当前技能存储目录重新递归导入');
    const kind = args.kind ?? 'text';
    if (!KINDS.has(kind)) fail('invalid_skill_kind', '请选择文字、图片、视频或通用技能类型');
    let files;
    if (actual.isDirectory()) files = this._directory(source);
    else if (actual.isFile() && path.extname(source).toLowerCase() === '.zip') {
      if (actual.size > LIMITS.zipBytes) fail('skill_package_limit', 'ZIP 技能包超过 32 MiB');
      files = await this._zip(source);
    } else fail('unsupported_skill_source', '请选择含 SKILL.md 的目录或 ZIP 文件');
    const bundle = this._makeBundle(
      files,
      args.name,
      kind,
      path.basename(source, path.extname(source))
    );
    requireShareableWritingSkill(bundle);
    const version = digest(canonical(bundle)),
      index = this._index();
    let record;
    if (args.id !== undefined) {
      identifier(args.id);
      record = index.skills.find((skill) => skill.id === args.id);
      if (!record) fail('skill_not_found', '指定的更新技能不存在');
    }
    const saved = this._record(record, crypto.randomUUID(), bundle, version);
    this._writeBundle(version, bundle);
    this._saveRecord(index, saved);
    return this.get({ id: saved.id, version });
  }
  _makeBundle(files, displayName, kind, fallback) {
    const entries = files.filter((file) => path.posix.basename(file.path) === 'SKILL.md');
    if (entries.length !== 1)
      fail('skill_entry_required', '技能包必须恰好有一个 SKILL.md 入口；多个技能请分别导入');
    const prefix = entries[0].path.slice(0, -'SKILL.md'.length);
    if (prefix)
      files = files
        .filter((file) => file.path.startsWith(prefix))
        .map((file) => ({ ...file, path: file.path.slice(prefix.length) }));
    if (!entries[0].content.trim()) fail('skill_entry_required', 'SKILL.md 入口不能为空');
    const names = new Set();
    for (const file of files) {
      if (names.has(file.path.toLowerCase()))
        fail('duplicate_skill_path', '技能文件路径大小写冲突');
      names.add(file.path.toLowerCase());
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    const meta = metadata(entries[0].content, fallback),
      name = displayName === undefined ? meta.name : text(displayName, '技能名称');
    return {
      name,
      description: meta.description,
      kind,
      entry: 'SKILL.md',
      files: files.map((file) => ({
        ...file,
        bytes: Buffer.byteLength(file.content, 'utf8'),
        sha256: digest(file.content)
      }))
    };
  }
  _record(record, newId, bundle, version) {
    return {
      id: record?.id ?? newId,
      name: bundle.name,
      description: bundle.description,
      kind: bundle.kind,
      version,
      entry: 'SKILL.md',
      fileCount: bundle.files.length,
      byteSize: bundle.files.reduce((sum, file) => sum + file.bytes, 0),
      importedAt: now(),
      versions: [...new Set([...(record?.versions ?? []), version])]
    };
  }
  _writeBundle(version, bundle) {
    const dest = path.join(this.root, `${version}.json`);
    if (fs.existsSync(dest)) return;
    const temp = path.join(this.root, `.skill-${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, JSON.stringify(bundle), { flag: 'wx', encoding: 'utf8', mode: 0o600 });
      if (!fs.existsSync(dest)) fs.renameSync(temp, dest);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  _saveRecord(index, record) {
    const position = index.skills.findIndex((skill) => skill.id === record.id);
    if (position < 0) index.skills.push(record);
    else index.skills[position] = record;
    this._save(index);
  }
}

module.exports = { SkillsService, SKILL_COMMANDS: COMMANDS, SKILL_LIMITS: LIMITS };
