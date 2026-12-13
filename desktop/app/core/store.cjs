'use strict';

const fs = require('node:fs');
const interactiveDrama = require('../ui/interactive-model.js');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const catalog = require('./catalog.cjs');
const flow = require('./workflow.cjs');
const { normalizeFinalOptions } = require('./legacy-final-options.cjs');
const projectHistory = require('./project-history.cjs');
const screenplaySchema = require('./screenplay-schema.cjs');
const mediaFileIO = require('./media-file-io.cjs');
const { inspectImportedMedia } = require('./asset-media-metadata.cjs');

const DOCS = new Set(catalog.documents.map((x) => x.key));
const STAGES = new Map(catalog.stages.map((x, i) => [x.key, { ...x, index: i }]));
const TYPES = new Set(catalog.nodeTypes.map((x) => x.key));
const MAX_TEXT = 2_000_000;
const MAX_LONG_NOVEL_TEXT = 20_000_000;
const MAX_PROJECT_JSON_BYTES = 25 * 1024 * 1024;
const PROJECT_PACKAGE_SCHEMA = 'shengjiang.project-export.v1';
const INTERACTIVE_PACKAGE_SCHEMA = 'shengjiang.interactive-project-export.v1';
const MAX_SECONDS = 21600;
const MEDIA = {
  '.png': ['image', 'image/png'],
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.webp': ['image', 'image/webp'],
  '.gif': ['image', 'image/gif'],
  '.bmp': ['image', 'image/bmp'],
  '.mp4': ['video', 'video/mp4'],
  '.mov': ['video', 'video/quicktime'],
  '.mkv': ['video', 'video/x-matroska'],
  '.webm': ['video', 'video/webm'],
  '.m4v': ['video', 'video/mp4'],
  '.avi': ['video', 'video/x-msvideo'],
  '.mp3': ['audio', 'audio/mpeg'],
  '.wav': ['audio', 'audio/wav'],
  '.m4a': ['audio', 'audio/mp4'],
  '.aac': ['audio', 'audio/aac'],
  '.ogg': ['audio', 'audio/ogg'],
  '.flac': ['audio', 'audio/flac'],
  '.txt': ['text', 'text/plain'],
  '.md': ['text', 'text/markdown'],
  '.srt': ['text', 'text/plain'],
  '.vtt': ['text', 'text/vtt'],
  '.json': ['text', 'application/json'],
  '.csv': ['text', 'text/csv']
};

function fail(code, message, details) {
  const e = new Error(message);
  e.code = code;
  if (details) e.details = details;
  throw e;
}
function containsPath(root, file) {
  const relative = path.relative(root, file);
  return (
    !relative ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  );
}
async function checkedAgentAsset(sourcePath, source, roots) {
  if (path.relative(path.resolve(sourcePath), source))
    fail('AGENT_IMPORT_SOURCE', '请让外部连接使用本地普通素材文件。');
  const protectedRoots = await Promise.all(roots.map((root) => fs.promises.realpath(root)));
  if (protectedRoots.some((root) => containsPath(root, source)))
    fail('AGENT_IMPORT_SOURCE', '此文件位于软件或本机资料目录，不能由外部连接导入。');
  const expectedSource = await fs.promises.lstat(source, { bigint: true });
  if (!expectedSource.isFile() || expectedSource.nlink !== 1n)
    fail('AGENT_IMPORT_SOURCE', '请让外部连接使用本地普通素材文件。');
  return expectedSource;
}
function now() {
  return new Date().toISOString();
}
function uuid() {
  return crypto.randomUUID();
}
function clone(x) {
  return JSON.parse(JSON.stringify(x));
}
function hash(x) {
  return crypto
    .createHash('sha256')
    .update(typeof x === 'string' ? x : JSON.stringify(x))
    .digest('hex');
}
function fileHash(file) {
  const digest = crypto.createHash('sha256'),
    fd = fs.openSync(file, 'r'),
    buffer = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)))
      digest.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return digest.digest('hex');
}
function obj(x, label = '参数') {
  if (!x || typeof x !== 'object' || Array.isArray(x)) fail('invalid_input', `${label}必须是对象`);
  return x;
}
function text(x, label, max = MAX_TEXT, empty = true) {
  if (typeof x !== 'string' || x.length > max || x.includes('\0') || (!empty && !x.trim()))
    fail('invalid_input', `${label}不能为空或超过 ${max} 个字符`);
  return x;
}
function projectSettings(raw = {}, previous = {}) {
  obj(raw, '项目设置');
  const allowed = new Set(catalog.projectSettings.map((field) => field.key));
  for (const key of Object.keys(raw))
    if (!allowed.has(key)) fail('invalid_project_setting', `不支持的项目设置字段：${key}`);
  return Object.fromEntries(
    catalog.projectSettings.map((field) => [
      field.key,
      text(
        Object.hasOwn(raw, field.key) ? raw[field.key] : (previous[field.key] ?? ''),
        field.title,
        field.maxLength
      )
    ])
  );
}
function identifier(x, label = '标识') {
  if (
    typeof x !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x) ||
    x === '.' ||
    x === '..'
  )
    fail('invalid_id', `${label}格式不正确`);
  return x;
}
function number(x, label, min, max) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max)
    fail('invalid_number', `${label}必须在 ${min} 至 ${max} 之间`);
  return x;
}
function array(x, label, max) {
  if (!Array.isArray(x) || x.length > max)
    fail('invalid_input', `${label}必须是数组且不超过 ${max} 项`);
  return x;
}
function unique(items, label) {
  const seen = new Set();
  for (const x of items) {
    if (seen.has(x.id)) fail('duplicate_id', `${label}标识重复：${x.id}`);
    seen.add(x.id);
  }
}
function escapeHtml(x) {
  return String(x).replace(
    /[&<>"']/g,
    (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]
  );
}
function csvCell(x) {
  let s = String(x ?? '');
  if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

class StudioStore {
  validateDocumentContent(project, key, content) {
    if (!DOCS.has(key)) fail('invalid_document', '未知文档类型');
    const maximum =
      key === 'novel' && project?.creation?.kind === 'long' ? MAX_LONG_NOVEL_TEXT : MAX_TEXT;
    return text(content, '文档内容', maximum);
  }
  constructor(dataDir, { ffprobePath, probeMedia = false } = {}) {
    text(dataDir, '数据目录', 32768, false);
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.dataDir = fs.realpathSync(this.dataDir);
    this.importMediaProbe =
      probeMedia === true
        ? inspectImportedMedia
        : typeof probeMedia === 'function'
          ? probeMedia
          : null;
    this.importFfprobePath = ffprobePath;
    this.assetsDir = path.join(this.dataDir, 'assets');
    fs.mkdirSync(this.assetsDir, { recursive: true });
    if (fs.realpathSync(this.assetsDir) !== this.assetsDir)
      fail('unsafe_path', '素材目录不能是指向其他位置的链接');
    this.db = new DatabaseSync(path.join(this.dataDir, 'studio.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS history(project_id TEXT NOT NULL REFERENCES projects(id), revision INTEGER NOT NULL,
        date TEXT NOT NULL, summary TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(project_id,revision));
      CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), status TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS request_sources(project_id TEXT NOT NULL REFERENCES projects(id),sha256 TEXT NOT NULL,json TEXT NOT NULL,PRIMARY KEY(project_id,sha256));
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS shot_adoptions(project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, request_hash TEXT NOT NULL, PRIMARY KEY(project_id,id));
    `);
    if (!this.db.prepare('SELECT id FROM settings WHERE id=1').get())
      this.db
        .prepare('INSERT INTO settings VALUES(1,?)')
        .run(JSON.stringify({ theme: 'sakura', serverUrl: '' }));
    // A process restart cannot prove whether an external worker finished a claimed request.
    this._transaction(() => {
      for (const row of this.db.prepare("SELECT json FROM requests WHERE status='running'").all()) {
        const r = JSON.parse(row.json);
        r.status = 'interrupted';
        r.updatedAt = now();
        r.error = '软件已重启，上次正在处理的请求结果不确定；请核对后再提交新请求。';
        this._writeRequest(r);
      }
    });
  }
  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
  _transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  _get(id, { includeDeleted = false } = {}) {
    identifier(id, '项目标识');
    const row = this.db.prepare('SELECT json FROM projects WHERE id=?').get(id);
    if (!row) fail('not_found', '项目不存在');
    const p = JSON.parse(row.json);
    if (p.deletedAt && !includeDeleted)
      fail('project_deleted', '作品已在回收站，请先恢复再继续操作');
    return this._decorate(p);
  }
  _rawProject(id) {
    const row = this.db.prepare('SELECT json FROM projects WHERE id=?').get(id);
    const p = row ? JSON.parse(row.json) : null;
    return p?.deletedAt ? null : p;
  }
  _projectList(deleted = false) {
    // Polling needs the work directory, never every novel, document and canvas.
    // SQLite projects only the existing summary fields; source rows stay intact.
    return this.db
      .prepare(
        `SELECT json_object(
      'id',json_extract(json,'$.id'),'name',json_extract(json,'$.name'),
      'type',json_extract(json,'$.type'),'market',json_extract(json,'$.market'),
      'brief',json_extract(json,'$.brief'),'revision',json_extract(json,'$.revision'),
      'createdAt',json_extract(json,'$.createdAt'),'updatedAt',json_extract(json,'$.updatedAt'),
      'deletedAt',json_extract(json,'$.deletedAt'),'shotCount',json_array_length(json,'$.shots'),
      'assetCount',json_array_length(json,'$.assets'),
      'interactiveDrama',json_type(json,'$.interactiveDrama')='object',
      'documentCharacters',(SELECT coalesce(sum(length(trim(value))),0) FROM json_each(projects.json,'$.documents') WHERE type='text'),
      'savedDocumentCount',(SELECT count(*) FROM json_each(projects.json,'$.documents') WHERE type='text' AND length(trim(value))>0),
      'creation',json_extract(json,'$.creation')) AS json,
      json_array_length(json,'$.interactiveDrama.draft.nodes') AS interactive_scenes,
      json_array_length(json,'$.interactiveDrama.versions') AS interactive_versions,
      json_extract(json,'$.deletedAt') AS deleted_at FROM projects ORDER BY rowid DESC`
      )
      .all()
      .filter((row) => Boolean(row.deleted_at) === deleted)
      .map((row) => {
        const summary = JSON.parse(row.json);
        if (summary.interactiveDrama) {
          summary.interactiveDrama = true;
          summary.interactiveProgress = { scenes: row.interactive_scenes, versions: row.interactive_versions };
        } else delete summary.interactiveDrama;
        return summary;
      });
  }
  workflowBlockReason(p, target) {
    return flow.guard(p, target, (id) => this._rawProject(id));
  }
  assertWorkflow(p, target) {
    const reason = this.workflowBlockReason(p, target);
    if (reason) fail('workflow_prerequisite', reason);
  }
  _expected(p, value) {
    if (!Number.isSafeInteger(value) || value < 1)
      fail('revision_required', '请带上当前项目版本再保存');
    if (p.revision !== value)
      fail('revision_conflict', `项目已更新至版本 ${p.revision}，请刷新后再保存`, {
        expectedRevision: value,
        actualRevision: p.revision
      });
  }
  _decorate(p) {
    // Legacy projects have no settings. Normalize and rehash on read without
    // inventing a new revision; older requests must not reuse an incomplete context hash.
    p.settings = projectSettings(p.settings);
    p.creation = flow.normalizeCreation(p.creation, p.type, { legacy: true });
    // Stable legacy identity; new/recreated nodes receive fresh identities in _canvas.
    for (const n of p.canvas.nodes)
      if (!n.instanceId) n.instanceId = hash(`legacy-node:${p.id}:${n.id}`).slice(0, 32);
    p.sourceInput = flow.normalizeSource(p.sourceInput);
    for (const key of DOCS) if (p.documents[key] === undefined) p.documents[key] = '';
    p.sourceStatus = flow.sourceState(p, (id) => this._rawProject(id));
    if (p.sourceStatus.status === 'changed')
      this._invalidate(p, p.creation?.kind === 'video' ? 'storyboard' : 'script');
    p.documentHashes = Object.fromEntries(
      Object.entries(p.documents).map(([k, v]) => [k, hash(v)])
    );
    p.contentHash = hash({
      brief: p.brief,
      market: p.market,
      settings: p.settings,
      creation: p.creation,
      sourceInput: p.sourceInput,
      sourceStatus: p.sourceStatus,
      documents: p.documents,
      shots: p.shots,
      characters: p.characters,
      assets: p.assets.map((a) => ({ id: a.id, sha256: a.sha256 })),
      canvas: p.canvas,
      timeline: p.timeline,
      ...(p.screenplay ? { screenplay: p.screenplay } : {}),
      ...(p.interactiveDrama ? { interactiveDrama: p.interactiveDrama } : {})
    });
    for (const r of p.reviews)
      r.current =
        r.sourceHash === p.contentHash || Object.values(p.documentHashes).includes(r.sourceHash);
    return p;
  }
  _context(p) {
    return clone({
      projectId: p.id,
      revision: p.revision,
      contentHash: p.contentHash,
      name: p.name,
      type: p.type,
      market: p.market,
      brief: p.brief,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      settings: p.settings,
      creation: p.creation,
      sourceInput: p.sourceInput,
      sourceStatus: p.sourceStatus,
      workflow: flow.workflow(p, (id) => this._rawProject(id)),
      documents: p.documents,
      shots: p.shots,
      characters: p.characters,
      ...(p.interactiveDrama ? { interactiveDrama: {
        draft: p.interactiveDrama.draft,
        adoptedVersions: p.interactiveDrama.versions.map((v) => v.number),
        ...(p.interactiveDrama.sourceNovel ? { sourceNovel: p.interactiveDrama.sourceNovel } : {})
      } } : {}),
      ...(p.screenplay ? { screenplay: p.screenplay } : {})
    });
  }
  _invalidate(p, key) {
    const index = STAGES.get(key)?.index ?? 0;
    for (const [stage, state] of Object.entries(p.stages))
      if (STAGES.get(stage)?.index >= index && state.status === 'complete') {
        state.status = 'stale';
        state.reason = '上游内容已修改，需要重新检查';
        state.staleAt = now();
      }
  }
  _bindSource(p, input) {
    const kind = p.creation?.kind ?? p.type;
    const comic = p.type === 'script' && p.creation?.videoFormat === 'comic';
    const allowed = kind === 'video' ? ['script'] : comic ? ['novel', 'article', 'script'] : ['novel', 'article'];
    if (!allowed.includes(input.document))
      fail(
        'source_type_mismatch',
        kind === 'video' ? '视频制作需要选择已有剧本。' : '请选择此工作区支持的改编来源。'
      );
    const content = text(input.content, '来源正文', MAX_TEXT, false);
    if (input.mode === 'project' && input.projectId !== p.id) {
      const visited = new Set([p.id]);
      let cursor = input.projectId;
      while (cursor) {
        if (visited.has(cursor)) fail('source_cycle', '来源不能形成循环改编依赖。');
        visited.add(cursor);
        const ancestor = this._rawProject(cursor)?.sourceInput;
        if (visited.size > 64)
          fail('source_chain_limit', '改编依赖超过 64 层，请导入明确的原文快照。');
        cursor =
          ancestor?.mode === 'project' && !ancestor.detached && ancestor.projectId !== cursor
            ? ancestor.projectId
            : null;
      }
    }
    if (input.projectId === p.id && input.document === 'script')
      fail('source_cycle', '不能把当前项目的剧本绑定为自身来源。');
    const dependencyHash =
      input.mode === 'project' && input.projectId !== p.id
        ? flow.lineageHash(this._rawProject(input.projectId), (id) => this._rawProject(id))
        : undefined;
    p.sourceInput = flow.normalizeSource({
      ...input,
      content,
      hash: hash(content),
      boundAt: now(),
      dependencyHash
    });
    if (kind === 'video') p.documents.script = content;
    this._invalidate(p, kind === 'video' ? 'storyboard' : 'script');
  }
  _syncDocumentNodes(p) {
    // A document reference has one source of truth. Media and storyboard refs
    // belong to other namespaces, even if an imported shot ID is a document key.
    for (const node of p.canvas.nodes)
      if (
        !['image', 'video', 'audio', 'final', 'storyboard'].includes(node.type) &&
        DOCS.has(node.refId)
      )
        node.content = p.documents[node.refId];
  }
  _commit(p, summary) {
    const previous = this.db.prepare('SELECT json FROM projects WHERE id=?').get(p.id);
    const priorHistory = this.db
      .prepare('SELECT json FROM history WHERE project_id=? AND revision=?')
      .get(p.id, p.revision);
    p.revision += 1;
    p.updatedAt = now();
    this._syncDocumentNodes(p);
    this._decorate(p);
    const json = JSON.stringify(p);
    const historical = projectHistory.encode(
      previous ? JSON.parse(previous.json) : null,
      p,
      priorHistory?.json
    );
    this.db.prepare('UPDATE projects SET revision=?,json=? WHERE id=?').run(p.revision, json, p.id);
    this.db
      .prepare('INSERT INTO history VALUES(?,?,?,?,?)')
      .run(p.id, p.revision, p.updatedAt, summary, historical);
    return p;
  }
  _mutate(args, summary, fn, dirtyStage) {
    return this._transaction(() => {
      const p = this._get(this._projectId(args));
      this._expected(p, args.expectedRevision);
      fn(p);
      if (dirtyStage) this._invalidate(p, dirtyStage);
      return this._commit(p, summary);
    });
  }
  _projectId(args) {
    const hasProjectId = Object.hasOwn(args, 'projectId');
    const hasId = Object.hasOwn(args, 'id');
    if (hasProjectId && hasId && args.projectId !== args.id) {
      fail('project_id_mismatch', 'projectId 与 id 指向不同项目，请只指定当前项目');
    }
    return identifier(hasProjectId ? args.projectId : args.id, '项目标识');
  }
  _asset(p, id, expectedType) {
    identifier(id, '素材标识');
    const asset = p.assets.find((a) => a.id === id);
    if (!asset) fail('asset_not_found', '素材不属于当前项目或已经不存在');
    if (expectedType && asset.type !== expectedType)
      fail(
        'asset_type_mismatch',
        `该位置需要${{ image: '图片', video: '视频', audio: '音频' }[expectedType] || expectedType}素材`
      );
    return asset;
  }
  _assetLibrary(raw, type) {
    obj(raw, '资产分类');
    const allowed =
      type === 'image' ? ['character', 'scene', 'object'] : type === 'audio' ? ['voice'] : [];
    if (!allowed.includes(raw.category))
      fail('asset_category_mismatch', '图片可存为角色、场景或道具；音频可存为音色');
    const sourceNodes = array(raw.sourceNodes ?? [], '来源节点', 2000).map((s) => ({
      nodeId: identifier(obj(s, '来源节点').nodeId, '来源节点'),
      instanceId: identifier(s.instanceId, '来源节点实例')
    }));
    if (new Set(sourceNodes.map((s) => `${s.nodeId}:${s.instanceId}`)).size !== sourceNodes.length)
      fail('duplicate_asset_source', '资产来源节点不能重复');
    const archivedAt = text(raw.archivedAt ?? now(), '归档时间', 80, false);
    if (!Number.isFinite(Date.parse(archivedAt)))
      fail('invalid_archive_date', '归档时间格式不正确');
    return {
      name: text(raw.name, '资产名称', 200, false).trim(),
      category: raw.category,
      sourceNodes,
      archivedAt
    };
  }
  _character(p, c, previous) {
    obj(c, '角色');
    const result = {
      id: c.id ? identifier(c.id, '角色标识') : uuid(),
      name: text(c.name, '角色名', 200, false),
      description: text(c.description ?? '', '人物小传'),
      voice: text(c.voice ?? '', '音色说明', 2000)
    };
    const voiceAssetId = Object.hasOwn(c, 'voiceAssetId') ? c.voiceAssetId : previous?.voiceAssetId;
    if (voiceAssetId !== undefined && voiceAssetId !== null && voiceAssetId !== '') {
      this._asset(p, voiceAssetId, 'audio');
      result.voiceAssetId = voiceAssetId;
    }
    return result;
  }
  _shot(p, input, existing) {
    obj(input, '镜头');
    const shot = {
      id: input.id ? identifier(input.id, '镜号') : uuid(),
      title: text(input.title ?? existing?.title ?? '', '镜头标题', 200),
      script: text(input.script ?? existing?.script ?? '', '对应剧本'),
      scale: text(input.scale ?? existing?.scale ?? '', '景别', 100),
      movement: text(input.movement ?? existing?.movement ?? '', '运镜', 200),
      prompt: text(input.prompt ?? existing?.prompt ?? '', '镜头提示词'),
      duration: number(input.duration ?? existing?.duration ?? 5, '镜头时长', 0.05, MAX_SECONDS)
    };
    for (const [key, type] of [
      ['imageAssetId', 'image'],
      ['videoAssetId', 'video']
    ]) {
      const value = Object.hasOwn(input, key) ? input[key] : existing?.[key];
      if (value) {
        this._asset(p, value, type);
        shot[key] = value;
      }
    }
    const references = Object.hasOwn(input, 'references')
      ? input.references
      : Object.hasOwn(input, 'inputs')
        ? input.inputs
        : (existing?.references ?? existing?.inputs);
    if (references !== undefined)
      shot.references = this._references(
        p,
        array(references, '镜头参考素材', 10000).map((r) => ({
          ...obj(r, '参考素材'),
          role: r.role || 'reference_image'
        })),
        10000
      );
    if (existing?.sourceShotIds) shot.sourceShotIds = existing.sourceShotIds;
    if (existing?.assetIds) shot.assetIds = existing.assetIds;
    if (existing?.mediaCandidates) shot.mediaCandidates = existing.mediaCandidates;
    if (existing?.videoAdoptions) shot.videoAdoptions = existing.videoAdoptions;
    return shot;
  }
  _adoptShotVideo(args) {
    return this._transaction(() => {
      const p = this._get(args.projectId);
      const adoptionId = identifier(args.adoptionId, '采用记录标识');
      const fields = [
        'shotId',
        'sourceShotHash',
        'sourceAssetId',
        'sourceSha256',
        'candidateAssetId',
        'compositeAssetId',
        'coverAssetId',
        'duration'
      ];
      const requestHash = hash(Object.fromEntries(fields.map((k) => [k, args[k] ?? null])));
      const prior = this.db
        .prepare('SELECT request_hash FROM shot_adoptions WHERE project_id=? AND id=?')
        .get(p.id, adoptionId);
      if (prior) {
        if (prior.request_hash !== requestHash)
          fail('idempotency_conflict', '这个采用请求已用于不同内容，请刷新后重试');
        return p;
      }
      this._expected(p, args.expectedRevision);
      this.assertWorkflow(p, 'storyboard');
      const shot = p.shots.find((s) => s.id === identifier(args.shotId, '镜号'));
      if (!shot) fail('shot_not_found', '镜头不存在或已经删除');
      if (hash(shot) !== args.sourceShotHash || shot.videoAssetId !== args.sourceAssetId)
        fail('shot_source_changed', '镜头或主视频已修改，未采用旧结果');
      const source = this._asset(p, args.sourceAssetId, 'video'),
        candidate = this._asset(p, args.candidateAssetId, 'video'),
        composite = this._asset(p, args.compositeAssetId, 'video');
      if (
        source.sha256 !== args.sourceSha256 ||
        fileHash(this._resolveRegistered(source)) !== source.sha256
      )
        fail('asset_integrity', '原片内容已经变化，未采用旧结果');
      for (const a of [candidate, composite])
        if (fileHash(this._resolveRegistered(a)) !== a.sha256)
          fail('asset_integrity', '候选或合成视频与登记内容不一致');
      if (composite.id === source.id || composite.id === candidate.id)
        fail('invalid_composite', '采用结果必须是单独登记的完整合成视频');
      if (args.coverAssetId) this._resolveRegistered(this._asset(p, args.coverAssetId, 'image'));
      if (
        [...p.timeline.clips, ...p.timeline.audio].some(
          (c) => c.shotId === shot.id || c.assetId === source.id
        )
      )
        fail('shot_on_timeline', '镜头已用于剪辑时间线，请先解除时间线引用，再采用补拍结果');
      const duration = number(args.duration, '合成视频时长', 0.05, MAX_SECONDS);
      if ((shot.videoAdoptions ?? []).length >= 1000)
        fail('limit_exceeded', '该镜头采用记录已达上限');
      shot.assetIds = [
        ...new Set(
          [
            ...(shot.assetIds ?? []),
            source.id,
            candidate.id,
            composite.id,
            args.coverAssetId
          ].filter(Boolean)
        )
      ];
      shot.mediaCandidates = [
        ...new Set([...(shot.mediaCandidates ?? []), source.id, candidate.id])
      ];
      shot.videoAdoptions = [
        ...(shot.videoAdoptions ?? []),
        {
          id: adoptionId,
          sourceAssetId: source.id,
          candidateAssetId: candidate.id,
          compositeAssetId: composite.id,
          sourceSha256: source.sha256,
          sourceShotHash: args.sourceShotHash,
          duration,
          adoptedAt: now()
        }
      ];
      shot.videoAssetId = composite.id;
      shot.duration = duration;
      if (args.coverAssetId) shot.imageAssetId = args.coverAssetId;
      this._invalidate(p, 'storyboard');
      const result = this._commit(p, '采用镜头补拍合成视频');
      this.db
        .prepare('INSERT INTO shot_adoptions VALUES(?,?,?)')
        .run(p.id, adoptionId, requestHash);
      return result;
    });
  }
  _generation(p, raw, nodeType) {
    obj(raw, '节点生成配置');
    const allowed = new Set([
      'kind',
      'mode',
      'source',
      'providerId',
      'model',
      'prompt',
      'references',
      'resolution',
      'duration',
      'aspectRatio',
      'size',
      'workflowId',
      'operation',
      'audio',
      'bgm',
      'isRec',
      'offPeak',
      'watermark',
      'seed',
      'style',
      'movementAmplitude',
      'frameDurations',
      'framePrompts',
      'subjects'
    ]);
    for (const key of Object.keys(raw))
      if (!allowed.has(key))
        fail(
          'invalid_generation_field',
          `节点生成配置不支持字段：${key}；密钥和外部地址请使用模型设置`
        );
    const kind = raw.kind ?? nodeType;
    if (!['image', 'video'].includes(nodeType) || kind !== nodeType)
      fail('invalid_generation_kind', '只有图片或视频节点可保存对应的生成配置');
    const modes =
      kind === 'image'
        ? ['text-to-image', 'image-to-image', 'external']
        : ['text-to-video', 'image-to-video', 'motion-transfer', 'external'];
    const mode = raw.mode ?? (kind === 'image' ? 'text-to-image' : 'text-to-video');
    if (!modes.includes(mode)) fail('invalid_generation_mode', '生成方式与当前节点类型不兼容');
    const source = raw.source ?? 'provider';
    if (!['provider', 'external'].includes(source))
      fail('invalid_generation_source', '生成来源应为软件模型或外部 Agent');
    const references = this._references(p, raw.references ?? []);
    const result = {
      kind,
      mode,
      source,
      prompt: text(raw.prompt ?? '', '生成提示词', 200000),
      references
    };
    for (const key of ['providerId', 'workflowId'])
      if (raw[key])
        result[key] = identifier(raw[key], key === 'providerId' ? '模型配置标识' : '工作流标识');
    if (raw.model !== undefined && raw.model !== '') {
      const model = text(raw.model, '模型 ID', 300);
      if (
        !/^[A-Za-z0-9_][A-Za-z0-9_./:-]{0,299}$/.test(model) ||
        model.includes('..') ||
        /:\/\//.test(model)
      )
        fail('invalid_generation_parameter', '模型 ID 不能包含地址、空白或控制字符');
      result.model = model;
    }
    for (const [key, label, limit] of [
      ['resolution', '生成分辨率', 80],
      ['aspectRatio', '画面比例', 40],
      ['size', '图片尺寸', 40]
    ])
      if (raw[key] !== undefined) {
        const value = text(raw[key], label, limit);
        if (/[\x00-\x1f\\/]/.test(value) || /https?:|data:/i.test(value))
          fail('invalid_generation_parameter', `${label}不能包含地址或控制字符`);
        result[key] = value;
      }
    if (raw.duration !== undefined) result.duration = number(raw.duration, '生成时长', 1, 120);
    for (const key of ['audio', 'bgm', 'isRec', 'offPeak', 'watermark'])
      if (raw[key] !== undefined) {
        if (typeof raw[key] !== 'boolean') fail('invalid_generation_parameter', `${key}应为布尔值`);
        result[key] = raw[key];
      }
    if (raw.seed !== undefined) result.seed = number(raw.seed, '随机种子', 0, 2147483647);
    for (const key of ['operation', 'style', 'movementAmplitude'])
      if (raw[key] !== undefined) result[key] = text(raw[key], key, 100);
    if (raw.frameDurations !== undefined)
      result.frameDurations = array(raw.frameDurations, '逐段时长', 12).map((n) =>
        number(n, '逐段时长', 1, 30)
      );
    if (raw.framePrompts !== undefined)
      result.framePrompts = array(raw.framePrompts, '逐段提示词', 12).map((n) =>
        text(n, '逐段提示词', 5000)
      );
    if (raw.subjects !== undefined)
      result.subjects = array(raw.subjects, 'Vidu主体', 7).map((s) => {
        obj(s, 'Vidu主体');
        if (Object.keys(s).some((k) => !['name', 'assetIds', 'voiceId', 'serverId'].includes(k)))
          fail('invalid_generation_parameter', '主体分组含不支持字段');
        const assetIds = array(s.assetIds ?? [], '主体图片', 3).map((id) => {
          identifier(id, '主体素材');
          if (!references.some((r) => r.assetId === id && r.role !== 'reference_audio'))
            fail('invalid_generation_parameter', '主体必须引用本次已选择的参考图片');
          return id;
        });
        const out = { name: text(s.name, '主体名称', 30), assetIds };
        for (const key of ['voiceId', 'serverId']) if (s[key]) out[key] = text(s[key], key, 200);
        return out;
      });
    return result;
  }
  _references(p, raw, limit = 32) {
    const references = array(raw, '生成参考素材', limit).map((r) => {
      obj(r, '参考素材');
      if (Object.keys(r).some((k) => !['assetId', 'role', 'url'].includes(k)))
        fail('invalid_generation_reference', '参考素材只接受本项目素材标识、用途与公开 HTTPS 地址');
      const assetId = identifier(r.assetId, '参考素材标识');
      if (
        ![
          'first_frame',
          'last_frame',
          'character',
          'scene',
          'object',
          'reference_image',
          'reference_video',
          'reference_audio'
        ].includes(r.role)
      )
        fail('invalid_reference_role', '参考素材用途无效');
      this._asset(
        p,
        assetId,
        r.role === 'reference_video' ? 'video' : r.role === 'reference_audio' ? 'audio' : 'image'
      );
      const ref = { assetId, role: r.role };
      if (r.url) {
        text(r.url, '参考素材公开地址', 8192, false);
        let u;
        try {
          u = new URL(r.url);
        } catch {
          fail('invalid_reference_url', '参考素材地址格式无效');
        }
        const host = u.hostname.toLowerCase().replace(/\.$/, '');
        // DNS and redirects are checked again by the runtime immediately before transmission.
        if (
          u.protocol !== 'https:' ||
          u.username ||
          u.password ||
          u.hash ||
          /[\x00-\x20\\]/.test(r.url) ||
          !host.includes('.') ||
          /^[\d.]+$/.test(host) ||
          host.includes(':') ||
          /(^|\.)(localhost|local|internal|home|lan)$/.test(host)
        )
          fail(
            'invalid_reference_url',
            '参考素材需使用无账号密码的公网 HTTPS 域名地址，不能使用本机或内网地址'
          );
        ref.url = u.href;
      }
      return ref;
    });
    if (new Set(references.map((r) => `${r.assetId}\0${r.role}`)).size !== references.length)
      fail('duplicate_generation_reference', '同一素材的同一用途无需重复添加');
    return references;
  }
  _textGeneration(raw, nodeType) {
    obj(raw, '文字生成配置');
    if (!['topic', 'text', 'script', 'prompt'].includes(nodeType))
      fail('invalid_text_generation', '只有选题、文本、剧本或提示词节点可以运行文字模型');
    for (const key of Object.keys(raw))
      if (
        ![
          'providerId',
          'instruction',
          'source',
          'splitOutput',
          'skillId',
          'skillVersion',
          'skillMode'
        ].includes(key)
      )
        fail('invalid_text_generation', `文字配置不支持字段：${key}`);
    const v = {
      instruction: text(raw.instruction ?? '', '文字生成要求', 200000),
      splitOutput: raw.splitOutput ?? false
    };
    if (typeof v.splitOutput !== 'boolean')
      fail('invalid_text_generation', '分类派生开关必须是布尔值');
    if (raw.providerId) v.providerId = identifier(raw.providerId, '文字模型配置标识');
    if (raw.skillId || raw.skillVersion) {
      v.skillId = identifier(raw.skillId, '技能标识');
      if (typeof raw.skillVersion !== 'string' || !/^[a-f0-9]{64}$/.test(raw.skillVersion))
        fail('invalid_skill_version', '请选择技能的完整版本后再保存');
      v.skillVersion = raw.skillVersion;
      v.skillMode = raw.skillMode ?? 'references';
      if (!['references', 'on-demand'].includes(v.skillMode))
        fail('invalid_skill_mode', '技能读取方式不正确');
    } else if (raw.skillMode !== undefined && raw.skillMode !== 'references')
      fail('invalid_skill_mode', '请先选择技能再启用按需读取');
    if (raw.source !== undefined && raw.source !== null) {
      const s = obj(raw.source, '文字来源');
      const allowed =
        s.kind === 'document'
          ? ['kind', 'document']
          : s.kind === 'node'
            ? ['kind', 'nodeId']
            : s.kind === 'shot'
              ? ['kind', 'shotId', 'field']
              : [];
      if (!allowed.length || Object.keys(s).some((k) => !allowed.includes(k)))
        fail('invalid_canvas_source', '来源必须是当前作品的文档、节点或镜头，不能指定其他作品');
      if (s.kind === 'document') {
        if (!DOCS.has(s.document)) fail('document_not_found', '来源文档不存在');
        v.source = { kind: 'document', document: s.document };
      }
      if (s.kind === 'node') v.source = { kind: 'node', nodeId: identifier(s.nodeId, '来源节点') };
      if (s.kind === 'shot') {
        if (!['script', 'prompt'].includes(s.field))
          fail('invalid_canvas_source', '镜头来源请选择对应剧本或提示词');
        v.source = { kind: 'shot', shotId: identifier(s.shotId, '来源镜号'), field: s.field };
      }
    }
    return v;
  }
  _canvas(p, raw) {
    obj(raw, '画布');
    const nodes = array(raw.nodes, '画布节点', 2000).map((n) => {
      obj(n, '节点');
      if (!TYPES.has(n.type)) fail('invalid_node_type', '未知的画布节点类型');
      const v = {
        id: identifier(n.id, '节点标识'),
        type: n.type,
        title: text(n.title ?? '', '节点标题', 300),
        x: number(n.x, '节点横坐标', -1e6, 1e6),
        y: number(n.y, '节点纵坐标', -1e6, 1e6),
        content: text(n.content ?? '', '节点内容')
      };
      v.instanceId = p.canvas.nodes.find((previous) => previous.id === n.id)?.instanceId ?? uuid();
      if (n.refId) {
        identifier(n.refId, '引用标识');
        if (['image', 'video', 'audio', 'reference_audio', 'asset', 'final'].includes(n.type)) {
          const asset = this._asset(
            p,
            n.refId,
            n.type === 'asset'
              ? undefined
              : n.type === 'final'
                ? 'video'
                : n.type === 'reference_audio'
                  ? 'audio'
                  : n.type
          );
          if (n.type === 'asset' && !['image', 'video', 'audio'].includes(asset.type))
            fail('asset_type_mismatch', '素材卡只接受图片、视频或音频');
        } else if (n.type === 'storyboard') {
          if (!p.shots.some((s) => s.id === n.refId))
            fail('shot_not_found', '拉片节点引用的镜头不存在');
        } else if (!DOCS.has(n.refId)) fail('document_not_found', '文本节点引用的文档不存在');
        v.refId = n.refId;
      }
      if (n.width !== undefined) v.width = number(n.width, '节点宽度', 80, 10000);
      if (n.height !== undefined) v.height = number(n.height, '节点高度', 40, 10000);
      if (n.generation !== undefined) v.generation = this._generation(p, n.generation, n.type);
      if (n.textGeneration !== undefined)
        v.textGeneration = this._textGeneration(n.textGeneration, n.type);
      if (n.finalOptions !== undefined) {
        if (n.type !== 'final') fail('invalid_final_options', '只有成片节点可以设置成片参数');
        v.finalOptions = normalizeFinalOptions(n.finalOptions);
        if (v.finalOptions.bgmAssetId) this._asset(p, v.finalOptions.bgmAssetId, 'audio');
      }
      if (n.assetRole !== undefined) {
        const assetType =
          n.type === 'asset' && n.refId ? p.assets.find((a) => a.id === n.refId)?.type : n.type;
        const roles =
          assetType === 'image'
            ? ['character', 'scene', 'object', 'reference_image', 'first_frame', 'last_frame']
            : assetType === 'video'
              ? ['reference_video']
              : ['audio', 'reference_audio'].includes(assetType)
                ? ['reference_audio']
                : [];
        if (!roles.includes(n.assetRole)) fail('invalid_asset_role', '素材用途与节点类型不匹配');
        v.assetRole = n.assetRole;
      }
      if (n.origin !== undefined) {
        const o = obj(n.origin, '派生来源');
        if (!/^[a-f0-9]{64}$/.test(o.sourceHash)) fail('invalid_canvas_origin', '派生来源哈希无效');
        v.origin = {
          runId: identifier(o.runId, '任务标识'),
          batchId: identifier(o.batchId, '派生批次'),
          sourceNodeId: identifier(o.sourceNodeId, '来源节点'),
          sourceHash: o.sourceHash
        };
      }
      if (n.parentId) v.parentId = identifier(n.parentId, '分组标识');
      if (n.memberIds !== undefined) {
        if (n.type !== 'group') fail('invalid_group', '只有分组节点可以设置成员');
        v.memberIds = array(n.memberIds, '分组成员', 2000).map((id) => identifier(id, '成员标识'));
        if (new Set(v.memberIds).size !== v.memberIds.length)
          fail('invalid_group', '分组中不能重复添加同一个节点');
      }
      return v;
    });
    unique(nodes, '节点');
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes)
      if (n.parentId && (n.parentId === n.id || byId.get(n.parentId)?.type !== 'group'))
        fail('invalid_group', '节点只能归属于画布中另一个有效分组');
    const groupParents = new Map();
    const setParent = (childId, parentId) => {
      if (!byId.has(childId) || childId === parentId)
        fail('invalid_group', '分组成员必须是画布中其他现存节点');
      if (groupParents.has(childId) && groupParents.get(childId) !== parentId)
        fail('invalid_group', '同一个节点不能同时属于两个分组');
      groupParents.set(childId, parentId);
    };
    for (const n of nodes) {
      if (n.parentId) setParent(n.id, n.parentId);
      for (const id of n.memberIds ?? []) setParent(id, n.id);
    }
    for (const n of nodes) {
      const parents = new Set([n.id]);
      let current = n.id;
      while (groupParents.has(current)) {
        current = groupParents.get(current);
        if (parents.has(current)) fail('group_cycle', '分组不能互相包含形成循环');
        parents.add(current);
      }
    }
    const pairs = new Set();
    const graph = new Map(nodes.map((n) => [n.id, []]));
    const edges = array(raw.edges, '画布连线', 8000).map((e) => {
      obj(e, '连线');
      const edge = {
        id: identifier(e.id, '连线标识'),
        source: identifier(e.source),
        target: identifier(e.target)
      };
      const a = byId.get(edge.source),
        b = byId.get(edge.target);
      if (!a || !b) fail('node_not_found', '连线的起点或终点不存在');
      if (a.id === b.id) fail('self_connection', '节点不能连接自己');
      const pair = `${a.id}\0${b.id}`;
      if (pairs.has(pair)) fail('duplicate_connection', '这两个节点已经连接，无需重复连线');
      pairs.add(pair);
      if (!catalog.compatibility[a.type]?.includes(b.type))
        fail(
          'incompatible_connection',
          `${catalog.nodeTypes.find((n) => n.key === a.type).title}不能直接连接到${catalog.nodeTypes.find((n) => n.key === b.type).title}，请使用兼容的中间节点`
        );
      graph.get(a.id).push(b.id);
      return edge;
    });
    unique(edges, '连线');
    const indegree = new Map(nodes.map((n) => [n.id, 0]));
    for (const e of edges) indegree.set(e.target, indegree.get(e.target) + 1);
    const queue = nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
    let visited = 0;
    for (let head = 0; head < queue.length; head++) {
      const id = queue[head];
      visited++;
      for (const next of graph.get(id)) {
        indegree.set(next, indegree.get(next) - 1);
        if (!indegree.get(next)) queue.push(next);
      }
    }
    if (visited !== nodes.length) fail('connection_cycle', '这些连线形成循环，无法确定执行顺序');
    const v = obj(raw.viewport ?? { x: 0, y: 0, zoom: 1 }, '视图');
    const canvas = {
      nodes,
      edges,
      viewport: {
        x: number(v.x, '视图横坐标', -1e7, 1e7),
        y: number(v.y, '视图纵坐标', -1e7, 1e7),
        zoom: number(v.zoom, '缩放', 0.05, 8)
      }
    };
    if (this.pinCanvasSkill) {
      const bindingKey = (config) => `${config.skillId}:${config.skillVersion}`;
      const pinned = new Set(p.canvas.nodes.flatMap(({ textGeneration }) =>
        textGeneration?.skillId ? [bindingKey(textGeneration)] : []));
      for (const { textGeneration } of nodes) {
        if (!textGeneration?.skillId) continue;
        const key = bindingKey(textGeneration);
        if (pinned.has(key)) continue;
        this.pinCanvasSkill(textGeneration);
        pinned.add(key);
      }
    }
    return canvas;
  }
  _timeline(p, raw) {
    obj(raw, '时间线');
    const make = (items, audio) =>
      array(items, '轨道片段', 10000).map((c) => {
        obj(c, '片段');
        const asset = this._asset(p, c.assetId);
        if (
          audio
            ? !['audio', 'video'].includes(asset.type)
            : !['image', 'video'].includes(asset.type)
        )
          fail(
            'timeline_asset_type',
            audio ? '音轨只接受音频或视频中的声音' : '画面轨只接受图片或视频'
          );
        const clip = {
          id: identifier(c.id, '片段标识'),
          assetId: c.assetId,
          start: number(c.start, '时间线起点', 0, MAX_SECONDS),
          in: number(c.in ?? 0, '素材入点', 0, MAX_SECONDS),
          duration: number(c.duration, '片段时长', 0.05, MAX_SECONDS),
          volume: number(c.volume ?? 1, '音量', 0, 4)
        };
        if (clip.start + clip.duration > MAX_SECONDS || clip.in + clip.duration > MAX_SECONDS)
          fail('timeline_too_long', '片段超出 6 小时的编辑上限');
        if (c.shotId) {
          if (!p.shots.some((s) => s.id === c.shotId))
            fail('shot_not_found', '片段引用的镜头不存在');
          clip.shotId = c.shotId;
        }
        if (c.track !== undefined) {
          if (!Number.isInteger(c.track)) fail('invalid_track', '轨道编号必须为整数');
          clip.track = number(c.track, '轨道编号', 0, 31);
        }
        return clip;
      });
    const clips = make(raw.clips ?? [], false),
      audio = make(raw.audio ?? [], true);
    unique([...clips, ...audio], '片段');
    const width = number(raw.width ?? 720, '画面宽度', 64, 7680),
      height = number(raw.height ?? 1280, '画面高度', 64, 7680);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width % 2 || height % 2)
      fail('invalid_resolution', '视频宽高必须为偶数整数');
    return { clips, audio, width, height, fps: number(raw.fps ?? 24, '帧率', 1, 120) };
  }
  _refreshRequest(r, p) {
    if (['waiting', 'running', 'completed', 'interrupted'].includes(r.status))
      r.stale = p.revision !== r.sourceRevision || p.contentHash !== r.sourceHash;
    return r;
  }
  _request(id, projectId) {
    identifier(id, '请求标识');
    const row = this.db.prepare('SELECT json FROM requests WHERE id=?').get(id);
    if (!row) fail('not_found', '请求不存在');
    const r = JSON.parse(row.json);
    if (projectId !== undefined && identifier(projectId, '项目标识') !== r.projectId) {
      fail('project_id_mismatch', '请求不属于当前作品，请重新读取当前作品的请求');
    }
    if (r.sourceRef) {
      const source = this.db
        .prepare('SELECT json FROM request_sources WHERE project_id=? AND sha256=?')
        .get(r.projectId, r.sourceRef);
      if (!source || hash(source.json) !== r.sourceRef) {
        fail(
          'REQUEST_SOURCE_INTEGRITY',
          '请求依据的原始材料无法完整读回，当前作品与候选均已保留。'
        );
      }
      r.source = JSON.parse(source.json);
      delete r.sourceRef;
    }
    return this._refreshRequest(r, this._get(r.projectId));
  }
  _writeRequest(r) {
    const stored = { ...r };
    if (r.source) {
      const source = JSON.stringify(r.source),
        sha256 = hash(source);
      this.db
        .prepare('INSERT OR IGNORE INTO request_sources VALUES(?,?,?)')
        .run(r.projectId, sha256, source);
      stored.sourceRef = sha256;
      delete stored.source;
    }
    this.db
      .prepare(
        'INSERT INTO requests VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,json=excluded.json'
      )
      .run(r.id, r.projectId, r.status, JSON.stringify(stored));
  }
  _createRequest(args) {
    return this._transaction(() => {
      const p = this._get(args.projectId);
      this._expected(p, args.expectedRevision);
      if (!DOCS.has(args.target))
        fail('invalid_target', '当前文字请求需选择有效文档；图片与视频请使用对应生成入口');
      this.assertWorkflow(p, args.target);
      const instruction = text(args.instruction, '创作要求', 100000, false),
        date = now();
      const r = {
        id: uuid(),
        projectId: p.id,
        projectName: p.name,
        target: args.target,
        instruction,
        sourceRevision: p.revision,
        sourceHash: p.contentHash,
        sourceDocumentHash: p.documentHashes[args.target],
        source: this._context(p),
        status: 'waiting',
        createdAt: date,
        updatedAt: date,
        content: ''
      };
      this._writeRequest(r);
      return r;
    });
  }
  _claimRequest(args) {
    return this._transaction(() => {
      const r = this._request(args.id, args.projectId);
      if (r.status !== 'waiting') fail('request_state', '只有等待中的请求可以开始处理');
      r.status = 'running';
      r.worker = text(args.worker ?? 'Agent', '执行者', 200, false);
      r.updatedAt = now();
      this._writeRequest(r);
      return r;
    });
  }
  _cancelRequest(args) {
    return this._transaction(() => {
      const r = this._request(args.id, args.projectId);
      if (r.status === 'adopted') fail('request_state', '已采用请求不能取消，请通过项目历史恢复');
      if (r.status !== 'cancelled') {
        r.status = 'cancelled';
        r.updatedAt = now();
        this._writeRequest(r);
      }
      return r;
    });
  }
  _completeRequest(args) {
    return this._transaction(() => {
      const r = this._request(args.id, args.projectId);
      if (
        r.status === 'completed' &&
        r.content === args.content &&
        r.sourceRevision === args.sourceRevision
      )
        return r;
      if (!['waiting', 'running'].includes(r.status))
        fail('request_state', '该请求已取消、中断或结束，不能写入结果');
      if (args.sourceRevision !== r.sourceRevision)
        fail('source_revision_mismatch', '结果使用的源版本与请求不一致');
      // A candidate belongs to the frozen source, even if the current work has changed.
      r.content = this.validateDocumentContent(r.source, r.target, args.content);
      if (!r.content.trim()) fail('invalid_input', '候选内容不能为空');
      r.status = 'completed';
      r.updatedAt = now();
      r.candidateHash = hash(r.content);
      this._refreshRequest(r, this._get(r.projectId));
      this._writeRequest(r);
      return r;
    });
  }
  _adoptRequest(args) {
    return this._transaction(() => {
      const r = this._request(args.id, args.projectId);
      if (r.status !== 'completed') fail('request_state', '只有已完成的候选才能采用');
      const p = this._get(r.projectId);
      this._expected(p, args.expectedRevision);
      if (
        p.revision !== r.sourceRevision ||
        p.contentHash !== r.sourceHash ||
        p.documentHashes[r.target] !== r.sourceDocumentHash
      ) {
        fail('candidate_stale', '候选依据的项目已变化，请重新审阅并提交新请求；不会覆盖现有正文');
      }
      this.assertWorkflow(p, r.target);
      p.documents[r.target] = r.content;
      this._invalidate(p, r.target);
      const result = this._commit(p, '采用 Agent 候选');
      r.status = 'adopted';
      r.adoptedRevision = result.revision;
      r.updatedAt = now();
      this._writeRequest(r);
      return result;
    });
  }
  _requests(projectId = null) {
    return this.db
      .prepare(
        `SELECT json_set(json_remove(r.json,'$.source','$.sourceRef','$.instruction','$.content'),
    '$.instruction',substr(coalesce(json_extract(r.json,'$.instruction'),''),1,500),'$.instructionLength',length(coalesce(json_extract(r.json,'$.instruction'),'')),
    '$.content',substr(coalesce(json_extract(r.json,'$.content'),''),1,500),'$.contentLength',length(coalesce(json_extract(r.json,'$.content'),'')),'$.summaryOnly',json('true')) AS json,
    p.revision AS revision,json_extract(p.json,'$.contentHash') AS contentHash FROM requests r JOIN projects p ON p.id=r.project_id
    WHERE json_extract(p.json,'$.deletedAt') IS NULL AND (? IS NULL OR r.project_id=?) ORDER BY r.rowid DESC LIMIT 1000`
      )
      .all(projectId, projectId)
      .map((row) => this._refreshRequest(JSON.parse(row.json), row));
  }

  dispatch(command, args = {}) {
    obj(args);
    switch (command) {
      case 'app.state':
        return {
          projects: this._projectList(),
          trashedProjects: this._projectList(true),
          settings: JSON.parse(this.db.prepare('SELECT json FROM settings WHERE id=1').get().json),
          catalog: clone(catalog),
          requests: this._requests(),
          jobs: this.db
            .prepare('SELECT json FROM jobs ORDER BY rowid DESC LIMIT 200')
            .all()
            .map((r) => JSON.parse(r.json))
        };
      case 'project.trash.list':
        return { projects: this._projectList(true) };
      case 'project.delete':
        return this._transaction(() => {
          const p = this._get(this._projectId(args));
          this._expected(p, args.expectedRevision);
          if (
            this.db
              .prepare("SELECT id FROM requests WHERE project_id=? AND status='running' LIMIT 1")
              .get(p.id)
          )
            fail('project_busy', '作品还有正在处理的文字请求，请先停止任务再移入回收站');
          p.deletedAt = now();
          p.purgeAfter = new Date(Date.parse(p.deletedAt) + 3 * 24 * 60 * 60 * 1000).toISOString();
          return this._commit(p, '作品移入回收站，三天后永久删除');
        });
      case 'project.recover':
        return this._transaction(() => {
          const p = this._get(this._projectId(args), { includeDeleted: true });
          this._expected(p, args.expectedRevision);
          if (!p.deletedAt) fail('project_not_deleted', '作品不在回收站，无需恢复');
          const { RETENTION_MS, isLegacyTrashHeld } = require('./project-trash.cjs');
          if (Date.now() - Date.parse(p.deletedAt) >= RETENTION_MS && !isLegacyTrashHeld(this.db, p))
            fail('project_expired', '作品已超过三天恢复期，将自动永久清理。');
          delete p.deletedAt;
          delete p.purgeAfter;
          return this._commit(p, '从回收站恢复作品');
        });
      case 'project.create':
        return this._transaction(() => {
          const name = text(args.name, '项目名称', 200, false).trim();
          if (!catalog.projectTypes.includes(args.type))
            fail('invalid_project_type', '项目类型必须为小说、文章、剧本或综合项目');
          const creation = flow.normalizeCreation(
            args.creation ??
              (args.type === 'bundle' && args.interactiveDrama === true
                ? { kind: 'video' }
                : ['article', 'script', 'video'].includes(args.type)
                  ? { kind: args.type }
                  : null),
            args.type
          );
          const market = args.market ?? '中国';
          if (!catalog.markets.includes(market)) fail('invalid_market', '请选择已支持的目标市场');
          if (
            args.scriptContent !== undefined &&
            (args.type !== 'script' ||
              typeof args.scriptContent !== 'string' ||
              !args.scriptContent.trim())
          )
            fail('invalid_script_content', '已有剧本需要非空文本及剧本作品类型。');
          const initialScript =
            args.scriptContent === undefined ? '' : text(args.scriptContent, '已有剧本');
          const screenplaySource = args.screenplaySource;
          if (screenplaySource !== undefined && (args.type !== 'script' || initialScript))
            fail('invalid_script_source', '请在已有文本和作品来源中选择一种。');
          if (args.screenplaySettings !== undefined && args.type !== 'script')
            fail('invalid_script_settings', '仅剧本作品支持初始剧本设置。');
          const date = now();
          if (
            args.interactiveDrama !== undefined &&
            (args.interactiveDrama !== true || args.type !== 'bundle')
          )
            fail('invalid_interactive_drama', '互动剧需要新建独立综合作品。');
          const p = this._decorate({
            ...(args.interactiveDrama ? { interactiveDrama: interactiveDrama.blank() } : {}),
            id: uuid(),
            name,
            type: args.type,
            market,
            brief: text(args.brief ?? '', '项目说明', 20000),
            settings: projectSettings(args.settings),
            creation,
            sourceInput: null,
            revision: 1,
            createdAt: date,
            updatedAt: date,
            documents: Object.fromEntries(
              [...DOCS].map((k) => [k, k === 'script' ? initialScript : ''])
            ),
            shots: [],
            assets: [],
            characters: [],
            canvas: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
            timeline: { clips: [], audio: [], width: 720, height: 1280, fps: 24 },
            stages: Object.fromEntries(catalog.stages.map((s) => [s.key, { status: 'pending' }])),
            reviews: []
          });
          let inheritedScreenplay;
          if (screenplaySource !== undefined) {
            const source = obj(screenplaySource, '剧本改编来源');
            if (source.mode === 'project') {
              const original = this._get(source.projectId);
              this._expected(original, source.expectedRevision);
              const document = source.document ?? 'novel';
              if (document === 'script') {
                if (p.creation?.videoFormat !== 'comic' || original.type !== 'script' || original.interactiveDrama)
                  fail('invalid_script_source', '请为下沉剧选择线性剧本作品。');
                inheritedScreenplay = screenplaySchema.view(original);
                screenplaySchema.assertSynced(original, inheritedScreenplay);
                if (!original.screenplay)
                  inheritedScreenplay.episodes =
                    screenplaySchema.splitNumberedEpisodes(original.documents.script) ||
                    inheritedScreenplay.episodes;
                p.documents.script = original.documents.script;
              } else if (document !== 'novel') {
                fail('invalid_script_source', '请选择软件已有小说或剧本。');
              }
              this._bindSource(p, {
                mode: 'project',
                document,
                projectId: original.id,
                title: original.name,
                revision: original.revision,
                content: original.documents[document]
              });
            } else if (source.mode === 'import') {
              this._bindSource(p, {
                mode: 'import',
                document: 'novel',
                title: text(source.title ?? '导入原文', '来源标题', 300, false),
                content: source.content
              });
            } else {
              fail('invalid_script_source', '请选择软件已有小说或导入自己的小说。');
            }
            this._decorate(p);
          }
          if (args.screenplaySettings !== undefined || inheritedScreenplay) {
            const data = screenplaySchema.initial(p);
            data.settings = {
              ...inheritedScreenplay?.settings,
              ...(args.screenplaySettings === undefined
                ? {}
                : screenplaySchema.object(args.screenplaySettings))
            };
            const episodes = inheritedScreenplay
              ? inheritedScreenplay.episodes.map((episode) => ({ ...episode, id: uuid(), plan: '' }))
              : p.creation?.videoFormat === 'comic' && initialScript
                ? screenplaySchema.splitNumberedEpisodes(initialScript)
                : null;
            if (episodes) data.episodes = episodes;
            screenplaySchema.save(p, data, { contentChanged: Boolean(episodes) });
          }
          if (args.interactiveNovelSource !== undefined) {
            const from = obj(args.interactiveNovelSource, '互动故事来源');
            if (!p.interactiveDrama || !Number.isSafeInteger(from.revision) || from.revision < 1)
              fail('invalid_interactive_source', '请选择互动稿对应的小说版本。');
            const original = this._get(from.projectId);
            if (original.type !== 'novel' || from.revision > original.revision)
              fail('invalid_interactive_source', '请选择已经保存的小说版本。');
            const source = from.revision === original.revision ? original :
              projectHistory.decode(this.db, original.id, from.revision);
            if (!source.documents.novel?.trim())
              fail('invalid_interactive_source', '所选版本没有已保存的小说正文，请选择有正文的版本。');
            p.interactiveDrama.sourceNovel = {
              title: source.name, revision: from.revision, content: source.documents.novel
            };
            this._decorate(p);
          }
          // Screenplay inheritance above rewrites documents.script and the
          // screenplay after the first decoration; re-hash before persisting so the
          // returned receipt, DB row and history revision 1 match the final content.
          this._decorate(p);
          const json = JSON.stringify(p);
          this.db.prepare('INSERT INTO projects VALUES(?,?,?)').run(p.id, 1, json);
          this.db
            .prepare('INSERT INTO history VALUES(?,?,?,?,?)')
            .run(p.id, 1, date, '创建项目', json);
          return p;
        });
      case 'project.get':
        return this._get(args.id);
      case 'project.workflow':
        return flow.workflow(this._get(this._projectId(args)), (id) => this._rawProject(id));
      case 'project.setup':
        return this._mutate(args, '设置创作方式', (p) => {
          const creation = flow.normalizeCreation(args.creation, p.type);
          if (JSON.stringify(creation) !== JSON.stringify(p.creation)) {
            p.creation = creation;
            this._invalidate(p, 'foundation');
          }
        });
      case 'project.source.bind':
        return this._mutate(args, '绑定改编来源', (p) => {
          const source = this._get(args.sourceProjectId),
            key = args.sourceDocument;
          this._bindSource(p, {
            mode: 'project',
            document: key,
            projectId: source.id,
            title: source.name,
            revision: source.revision,
            content: source.documents[key]
          });
        });
      case 'project.source.import':
        return this._mutate(args, '导入改编原文', (p) => {
          this._bindSource(p, {
            mode: 'import',
            document: args.sourceDocument,
            title: text(args.title ?? '导入原文', '来源标题', 300, false),
            content: args.content
          });
        });
      case 'project.context': {
        if (!Object.hasOwn(args, 'projectId') && !Object.hasOwn(args, 'id'))
          fail('project_id_required', '读取项目上下文必须明确指定 projectId 或 id');
        if (
          Object.hasOwn(args, 'projectId') &&
          Object.hasOwn(args, 'id') &&
          args.projectId !== args.id
        )
          fail('project_id_mismatch', 'projectId 与 id 指向不同项目，请只指定当前项目');
        const id = Object.hasOwn(args, 'projectId') ? args.projectId : args.id;
        return this._context(this._get(id));
      }
      case 'project.save':
        return this._mutate(args, '更新项目资料', (p) => {
          const patch = obj(args.patch);
          for (const key of Object.keys(patch))
            if (!['name', 'brief', 'market', 'settings', 'interactiveDrama'].includes(key))
              fail('invalid_patch', `不能直接修改项目字段：${key}`);
          if (Object.hasOwn(patch, 'interactiveDrama')) {
            if (!p.interactiveDrama) fail('invalid_interactive_drama', '请选择一部互动剧作品。');
            interactiveDrama.change(p.interactiveDrama, patch.interactiveDrama, p.assets);
          }
          if (Object.hasOwn(patch, 'name'))
            p.name = text(patch.name, '项目名称', 200, false).trim();
          if (Object.hasOwn(patch, 'brief')) {
            const next = text(patch.brief, '项目说明', 20000);
            if (next !== p.brief) {
              p.brief = next;
              this._invalidate(p, 'foundation');
            }
          }
          if (Object.hasOwn(patch, 'market')) {
            if (!catalog.markets.includes(patch.market)) fail('invalid_market', '目标市场无效');
            if (patch.market !== p.market) {
              p.market = patch.market;
              this._invalidate(p, 'foundation');
            }
          }
          if (Object.hasOwn(patch, 'settings')) {
            obj(patch.settings, '项目设置');
            const next = projectSettings(patch.settings, p.settings);
            if (
              catalog.projectSettings.some((field) => next[field.key] !== p.settings[field.key])
            ) {
              p.settings = next;
              this._invalidate(p, 'foundation');
            }
          }
        });
      case 'document.save':
        return this._mutate(args, '保存文档', (p) => {
          if (!DOCS.has(args.key)) fail('invalid_document', '未知文档类型');
          // An original screenplay must be able to receive its first handwritten
          // page. Adapted works keep their source-change checks, and model requests
          // still use the unmodified workflow guard.
          const originalScreenplay =
            args.key === 'script' && (p.creation?.kind || p.type) === 'script' && !p.sourceInput;
          if (!originalScreenplay) this.assertWorkflow(p, args.key);
          p.documents[args.key] = this.validateDocumentContent(p, args.key, args.content);
          this._invalidate(p, args.key);
        });
      case 'shot.save':
        return this._mutate(
          args,
          '保存图文分镜',
          (p) => {
            this.assertWorkflow(p, 'storyboard');
            obj(args.shot, '镜头');
            const old = p.shots.find((s) => s.id === args.shot.id);
            if (p.shots.length >= 2000 && !old) fail('limit_exceeded', '每个项目最多 2000 个镜头');
            const shot = this._shot(p, args.shot, old);
            if (old) p.shots[p.shots.indexOf(old)] = shot;
            else p.shots.push(shot);
          },
          'storyboard'
        );
      case 'shot.video.adopt':
        return this._adoptShotVideo(args);
      case 'shot.remove':
        return this._mutate(
          args,
          '删除图文分镜',
          (p) => {
            const id = identifier(args.shotId, '镜号');
            if (!p.shots.some((s) => s.id === id)) fail('shot_not_found', '镜头不存在');
            if (
              p.canvas.nodes.some((n) => n.type === 'storyboard' && n.refId === id) ||
              [...p.timeline.clips, ...p.timeline.audio].some((c) => c.shotId === id)
            )
              fail('shot_in_use', '该镜头仍被画布或时间线引用，请先解除关联');
            p.shots = p.shots.filter((s) => s.id !== id);
          },
          'storyboard'
        );
      case 'shots.merge':
        return this._mutate(
          args,
          '合并图文分镜',
          (p) => {
            this.assertWorkflow(p, 'storyboard');
            const ids = array(args.shotIds, '合并镜号', 2000);
            if (ids.length < 2 || new Set(ids).size !== ids.length)
              fail('invalid_merge', '请选至少两个不同的镜头');
            ids.forEach((x) => identifier(x, '镜号'));
            const selected = p.shots.filter((s) => ids.includes(s.id));
            if (selected.length !== ids.length) fail('shot_not_found', '选中的镜头不存在');
            const firstIndex = p.shots.indexOf(selected[0]);
            if (!selected.every((s, i) => p.shots.indexOf(s) === firstIndex + i))
              fail('non_adjacent_shots', '只能合并相邻镜头，避免改变故事顺序');
            const first = selected[0],
              duration = selected.reduce((n, s) => n + s.duration, 0);
            if (duration > MAX_SECONDS) fail('invalid_duration', '合并时长超过上限');
            const byReference = new Map();
            for (const s of selected)
              for (const r of s.references ??
                s.inputs ??
                (s.imageAssetId ? [{ assetId: s.imageAssetId, role: 'reference_image' }] : []))
                byReference.set(`${r.assetId}\0${r.role || 'reference_image'}`, {
                  ...r,
                  role: r.role || 'reference_image'
                });
            const references = this._references(p, [...byReference.values()], 10000);
            const merged = {
              ...first,
              duration,
              script: selected
                .map((s) => s.script)
                .filter(Boolean)
                .join('\n\n'),
              prompt: selected
                .map((s) => s.prompt)
                .filter(Boolean)
                .join('\n\n'),
              references,
              sourceShotIds: [
                ...new Set(selected.flatMap((s) => [s.id, ...(s.sourceShotIds ?? [])]))
              ],
              assetIds: [
                ...new Set(
                  [
                    ...selected.flatMap((s) => [
                      s.imageAssetId,
                      s.videoAssetId,
                      ...(s.assetIds ?? [])
                    ]),
                    ...references.map((r) => r.assetId)
                  ].filter(Boolean)
                )
              ]
            };
            text(merged.script, '合并剧本');
            text(merged.prompt, '合并提示词');
            p.shots.splice(firstIndex, selected.length, merged);
            for (const n of p.canvas.nodes)
              if (n.type === 'storyboard' && ids.includes(n.refId)) n.refId = first.id;
            for (const c of [...p.timeline.clips, ...p.timeline.audio])
              if (ids.includes(c.shotId)) c.shotId = first.id;
          },
          'storyboard'
        );
      case 'canvas.save':
        return this._mutate(
          args,
          '保存画布',
          (p) => {
            p.canvas = this._canvas(p, args.canvas);
          },
          'storyboard'
        );
      case 'canvas.node.saveAsset':
        return this._mutate(
          args,
          '画布素材存入项目资产',
          (p) => {
            const n = p.canvas.nodes.find((n) => n.id === identifier(args.nodeId, '节点标识'));
            if (!n) fail('node_not_found', '节点不存在或已经删除');
            if (!['image', 'audio'].includes(n.type) || !n.refId)
              fail('node_asset_missing', '请先生成或导入图片、配音或参考音频，再存入项目资产');
            const a = this._asset(p, n.refId, n.type);
            this._resolveRegistered(a);
            const sourceNodes = [...(a.library?.sourceNodes ?? [])];
            if (!sourceNodes.some((s) => s.nodeId === n.id && s.instanceId === n.instanceId))
              sourceNodes.push({ nodeId: n.id, instanceId: n.instanceId });
            a.library = this._assetLibrary(
              {
                name: args.name,
                category: args.category,
                sourceNodes,
                archivedAt: a.library?.archivedAt ?? now()
              },
              a.type
            );
          },
          'assets'
        );
      case 'timeline.save':
        return this._mutate(
          args,
          '保存时间线',
          (p) => {
            this.assertWorkflow(p, 'edit');
            p.timeline = this._timeline(p, args.timeline);
          },
          'edit'
        );
      case 'character.save':
        return this._mutate(
          args,
          '保存角色',
          (p) => {
            const c = obj(args.character, '角色');
            const next = this._character(
              p,
              c,
              p.characters.find((x) => x.id === c.id)
            );
            const i = p.characters.findIndex((x) => x.id === next.id);
            if (i < 0) {
              if (p.characters.length >= 1000) fail('limit_exceeded', '每个项目最多 1000 个角色');
              p.characters.push(next);
            } else p.characters[i] = next;
          },
          'outline'
        );
      case 'character.voice.bind':
        return this._mutate(
          args,
          '绑定角色音色',
          (p) => {
            const c = p.characters.find((c) => c.id === identifier(args.characterId, '角色标识'));
            if (!c) fail('character_not_found', '当前作品中没有这个角色');
            if (args.assetId === null) {
              delete c.voiceAssetId;
              return;
            }
            const a = this._asset(p, args.assetId, 'audio');
            this._resolveRegistered(a);
            c.voiceAssetId = a.id;
            a.library = this._assetLibrary(
              {
                name: a.library?.name ?? a.name,
                category: 'voice',
                sourceNodes: a.library?.sourceNodes ?? [],
                archivedAt: a.library?.archivedAt ?? now()
              },
              a.type
            );
          },
          'voice'
        );
      case 'review.save':
        return this._mutate(args, '记录编辑意见', (p) => {
          const r = obj(args.review, '编辑意见');
          if (!STAGES.has(r.stage)) fail('invalid_stage', '未知阶段');
          if (!['pass', 'revise', 'pending', 'reject'].includes(r.verdict))
            fail('invalid_verdict', '意见结论应为 pass、revise、pending 或 reject');
          if (typeof r.sourceHash !== 'string' || !/^[a-f0-9]{64}$/i.test(r.sourceHash))
            fail('invalid_source_hash', '编辑意见必须注明审读材料的 SHA256');
          if (p.reviews.length >= 10000) fail('limit_exceeded', '编辑意见条数超过上限');
          p.reviews.push({
            id: uuid(),
            stage: r.stage,
            editor: text(r.editor, '编辑身份', 200, false),
            content: text(r.content, '意见内容', MAX_TEXT, false),
            verdict: r.verdict,
            sourceHash: r.sourceHash.toLowerCase(),
            recordedAt: now(),
            sourceRevision: p.revision,
            provenance: 'recorded-opinion-not-author-approval'
          });
        });
      case 'stage.complete':
        return this._mutate(args, '标记阶段完成', (p) => {
          this.assertWorkflow(p, args.stage);
          const stage = STAGES.get(args.stage);
          if (!stage) fail('invalid_stage', '未知制作阶段');
          const missing = stage.requiredDocuments.filter((k) => !p.documents[k].trim());
          if (missing.length)
            fail('stage_inputs_missing', '阶段材料尚未齐全：' + missing.join('、'));
          if (
            args.stage === 'storyboard' &&
            (!p.shots.length ||
              p.shots.some((s) => !s.script.trim() || !s.scale.trim() || !s.movement.trim()))
          )
            fail('stage_inputs_missing', '拉片需有镜头、对应剧本、景别与运镜');
          if (args.stage === 'assets' && !p.assets.length)
            fail('stage_inputs_missing', '还没有登记正式资产');
          if (args.stage === 'edit' && !p.timeline.clips.length)
            fail('stage_inputs_missing', '画面时间线为空');
          const unresolved = p.reviews.filter(
            (r) => r.stage === args.stage && r.current && ['revise', 'reject'].includes(r.verdict)
          );
          if (unresolved.length) fail('review_unresolved', '当前材料仍有要求修改或否决的编辑意见');
          p.stages[args.stage] = {
            status: 'complete',
            completedAt: now(),
            sourceHash: p.contentHash,
            scope: 'local-stage-only-not-published'
          };
        });
      case 'project.history': {
        const p = this._get(args.id, { includeDeleted: true });
        return {
          history: this.db
            .prepare(
              'SELECT revision,date,summary FROM history WHERE project_id=? ORDER BY revision DESC'
            )
            .all(p.id)
        };
      }
      case 'project.restore':
        return this._mutate(args, `恢复历史版本 ${args.revision}`, (p) => {
          if (!Number.isSafeInteger(args.revision) || args.revision < 1)
            fail('invalid_revision', '历史版本号无效');
          const row = this.db
            .prepare('SELECT json FROM history WHERE project_id=? AND revision=?')
            .get(p.id, args.revision);
          if (!row) fail('not_found', '历史版本不存在');
          const old = projectHistory.decode(this.db, p.id, args.revision);
          delete old.deletedAt;
          delete old.purgeAfter;
          old.settings = projectSettings(old.settings);
          old.sourceInput = flow.normalizeSource(old.sourceInput);
          if (!old.creation && p.creation) old.creation = p.creation;
          const currentRevision = p.revision;
          const originalCreatedAt = p.createdAt;
          if (!Object.hasOwn(old, 'screenplay')) delete p.screenplay;
          Object.assign(p, old, { revision: currentRevision, createdAt: originalCreatedAt });
          for (const a of p.assets) this._resolveRegistered(a);
          this._invalidate(p, 'foundation');
        });
      case 'settings.save':
        return this._transaction(() => {
          const patch = obj(args.patch);
          for (const key of Object.keys(patch))
            if (!['theme', 'serverUrl'].includes(key))
              fail('invalid_setting', '不支持的设置字段；不能把密钥写入这里');
          const settings = JSON.parse(
            this.db.prepare('SELECT json FROM settings WHERE id=1').get().json
          );
          if (patch.theme !== undefined) {
            if (!catalog.themes.includes(patch.theme)) fail('invalid_theme', '主题无效');
            settings.theme = patch.theme;
          }
          if (patch.serverUrl !== undefined) {
            text(patch.serverUrl, '服务器地址', 2000);
            if (patch.serverUrl) {
              let u;
              try {
                u = new URL(patch.serverUrl);
              } catch {
                fail('invalid_server_url', '服务器地址格式无效');
              }
              if (
                !['http:', 'https:'].includes(u.protocol) ||
                u.username ||
                u.password ||
                u.search ||
                u.hash
              )
                fail(
                  'invalid_server_url',
                  '服务器地址只能填写不含账号、查询参数和密钥的 HTTP 地址'
                );
            }
            settings.serverUrl = patch.serverUrl;
          }
          this.db.prepare('UPDATE settings SET json=? WHERE id=1').run(JSON.stringify(settings));
          return settings;
        });
      case 'request.create':
        return this._createRequest(args);
      case 'request.list':
        return { requests: this._requests(args.projectId || null) };
      case 'request.get':
        return this._request(args.id, args.projectId);
      case 'request.claim':
        return this._claimRequest(args);
      case 'request.cancel':
        return this._cancelRequest(args);
      case 'request.complete':
        return this._completeRequest(args);
      case 'request.adopt':
        return this._adoptRequest(args);
      default:
        fail('unknown_command', `不支持的命令：${String(command).slice(0, 100)}`);
    }
  }

  importAsset(projectId, sourcePath, expectedRevision) {
    return this._importAsset(projectId, sourcePath, expectedRevision);
  }
  async importAssetAsync(
    projectId,
    sourcePath,
    expectedRevision,
    { expectedSha256, signal, beforeCommit, voiceCharacterId, protectedSourceRoots } = {}
  ) {
    text(sourcePath, '素材路径', 32768, false);
    if (!path.isAbsolute(sourcePath)) fail('invalid_asset_path', '素材必须来自本地绝对路径');
    if (
      protectedSourceRoots &&
      process.platform === 'win32' &&
      path.parse(sourcePath).root.startsWith('\\\\')
    )
      fail('AGENT_IMPORT_SOURCE', '请让外部连接使用本地普通素材文件。');
    const source = await fs.promises.realpath(sourcePath);
    const expectedSource = protectedSourceRoots
      ? await checkedAgentAsset(sourcePath, source, protectedSourceRoots)
      : undefined;
    const ext = path.extname(source).toLowerCase();
    if (!MEDIA[ext])
      fail(
        'unsupported_asset',
        `无法导入“${path.basename(source)}”：不支持 ${ext || '无扩展名'} 格式。支持：${Object.keys(MEDIA).join('、')}。`
      );
    if (voiceCharacterId) this._validateVoiceImport(voiceCharacterId, source);
    this._assetImportTarget(projectId, expectedRevision, voiceCharacterId);
    if ((await fs.promises.realpath(this.assetsDir)) !== this.assetsDir)
      fail('unsafe_path', '素材目录发生变化');
    const id = uuid(),
      dest = path.join(this.assetsDir, id + ext);
    let copied = false;
    try {
      const info = await mediaFileIO.scan(source, {
        destination: dest,
        expectedSha256,
        expectedSource,
        signal
      });
      copied = true;
      if (signal?.aborted) fail('asset_import_cancelled', '素材导入已停止');
      const metadata =
        this.importMediaProbe && ['video', 'audio'].includes(MEDIA[ext][0])
          ? await this.importMediaProbe(dest, { ffprobePath: this.importFfprobePath, signal })
          : null;
      if ((await fs.promises.realpath(this.assetsDir)) !== this.assetsDir)
        fail('unsafe_path', '素材目录发生变化');
      // The directory check yields to the event loop. Check cancellation again
      // before handing ownership of the verified copy to the transaction.
      if (signal?.aborted) fail('asset_import_cancelled', '素材导入已停止');
      return this._registerImportedAsset(
        projectId,
        expectedRevision,
        { ...this._assetImportRecord(id, source, ext, info), ...metadata },
        dest,
        voiceCharacterId,
        beforeCommit
      );
    } catch (error) {
      if (copied) {
        try {
          if ((await fs.promises.realpath(this.assetsDir)) !== this.assetsDir)
            throw new Error('asset directory changed');
          await fs.promises.unlink(dest);
        } catch {
          this.lastMaintenanceWarning =
            '素材导入未提交，临时副本未能确认清理；原始失败原因已保留。';
        }
      }
      throw error;
    }
  }
  _validateVoiceImport(characterId, sourcePath) {
    identifier(characterId, '角色标识');
    if (
      typeof sourcePath !== 'string' ||
      !['.wav', '.mp3', '.m4a'].includes(path.extname(sourcePath).toLowerCase())
    )
      fail('unsupported_voice_file', '角色音色仅支持 WAV、MP3 或 M4A 文件');
  }
  importCharacterVoice(projectId, characterId, sourcePath, expectedRevision) {
    this._validateVoiceImport(characterId, sourcePath);
    return this._importAsset(projectId, sourcePath, expectedRevision, characterId);
  }
  async importCharacterVoiceAsync(
    projectId,
    characterId,
    sourcePath,
    expectedRevision,
    options = {}
  ) {
    this._validateVoiceImport(characterId, sourcePath);
    return this.importAssetAsync(projectId, sourcePath, expectedRevision, {
      ...options,
      voiceCharacterId: characterId
    });
  }
  _importAsset(projectId, sourcePath, expectedRevision, voiceCharacterId) {
    text(sourcePath, '素材路径', 32768, false);
    if (!path.isAbsolute(sourcePath)) fail('invalid_asset_path', '素材必须来自本地绝对路径');
    const source = fs.realpathSync(sourcePath);
    const stat = fs.statSync(source);
    if (!stat.isFile()) fail('invalid_asset', '请选择普通素材文件');
    if (stat.size > 2 * 1024 ** 3) fail('asset_too_large', '单个素材不能超过 2 GB');
    const ext = path.extname(source).toLowerCase();
    if (!MEDIA[ext])
      fail(
        'unsupported_asset',
        `无法导入“${path.basename(source)}”：不支持 ${ext || '无扩展名'} 格式。支持：${Object.keys(MEDIA).join('、')}；程序和脚本不能作为素材导入。`
      );
    if (voiceCharacterId) this._validateVoiceImport(voiceCharacterId, source);
    this._assetImportTarget(projectId, expectedRevision, voiceCharacterId);
    if (fs.realpathSync(this.assetsDir) !== this.assetsDir)
      fail('unsafe_path', '素材目录发生变化，拒绝写入');
    const id = uuid(),
      dest = path.join(this.assetsDir, id + ext);
    let copied = false;
    try {
      fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
      copied = true;
      const info = { size: fs.statSync(dest).size, sha256: fileHash(dest) };
      return this._registerImportedAsset(
        projectId,
        expectedRevision,
        this._assetImportRecord(id, source, ext, info),
        dest,
        voiceCharacterId
      );
    } catch (error) {
      if (copied) {
        try {
          if (fs.realpathSync(this.assetsDir) === this.assetsDir) fs.unlinkSync(dest);
        } catch {}
      }
      throw error;
    }
  }
  _assetImportRecord(id, source, ext, { size, sha256 }) {
    const [type, mime] = MEDIA[ext];
    return {
      id,
      name: path.basename(source),
      type,
      mime,
      ext,
      size,
      sha256,
      relativePath: 'assets/' + id + ext,
      importedAt: now()
    };
  }
  _assetImportTarget(projectId, expectedRevision, voiceCharacterId) {
    const project = this._get(projectId);
    this._expected(project, expectedRevision);
    if (project.assets.length >= 10000) fail('limit_exceeded', '素材数超过上限');
    const character = voiceCharacterId
      ? project.characters.find((item) => item.id === voiceCharacterId)
      : null;
    if (voiceCharacterId && !character) fail('character_not_found', '当前作品中没有这个角色');
    return { project, character };
  }
  _registerImportedAsset(
    projectId,
    expectedRevision,
    asset,
    destination,
    voiceCharacterId,
    beforeCommit
  ) {
    return this._transaction(() => {
      beforeCommit?.();
      const { project, character } = this._assetImportTarget(
        projectId,
        expectedRevision,
        voiceCharacterId
      );
      if (!character) {
        project.assets.push(asset);
        this._invalidate(project, 'assets');
        return this._commit(project, '导入素材');
      }
      const existing = project.assets.find((item) => {
        if (item.type !== 'audio' || item.sha256 !== asset.sha256) return false;
        try {
          return fileHash(this._resolveRegistered(item)) === item.sha256;
        } catch {
          return false;
        }
      });
      const voiceAsset = existing ?? asset;
      if (existing) fs.unlinkSync(destination);
      else project.assets.push(asset);
      voiceAsset.library = this._assetLibrary(
        {
          name: voiceAsset.library?.name ?? voiceAsset.name,
          category: 'voice',
          sourceNodes: voiceAsset.library?.sourceNodes ?? [],
          archivedAt: voiceAsset.library?.archivedAt ?? now()
        },
        'audio'
      );
      character.voiceAssetId = voiceAsset.id;
      this._invalidate(project, 'voice');
      return this._commit(project, '导入并绑定角色音色');
    });
  }
  _resolveRegistered(asset) {
    if (!/^assets\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(asset.relativePath ?? ''))
      fail('unsafe_asset_path', '素材记录路径无效');
    const dest = path.resolve(this.dataDir, asset.relativePath);
    let real;
    try {
      real = fs.realpathSync(dest);
    } catch {
      fail('asset_missing', `素材文件已丢失：${asset.name}`);
    }
    if (real !== dest || path.dirname(real) !== this.assetsDir || !fs.statSync(real).isFile())
      fail('unsafe_asset_path', '素材路径已改变或不在本项目素材库内');
    return real;
  }
  resolveAsset(projectId, assetId) {
    return this._resolveRegistered(this._asset(this._get(projectId), assetId));
  }

  async importProject(sourcePath, { beforeCommit } = {}) {
    text(sourcePath, '项目包路径', 32768, false);
    if (!path.isAbsolute(sourcePath) || path.extname(sourcePath).toLowerCase() !== '.json')
      fail('invalid_import_path', '请选择本软件导出的项目 JSON 文件');
    let source;
    try {
      source = await fs.promises.realpath(sourcePath);
    } catch {
      fail('import_file_missing', '项目包文件不存在');
    }
    const inputStat = await fs.promises.stat(source);
    if (!inputStat.isFile() || inputStat.size > MAX_PROJECT_JSON_BYTES)
      fail('import_too_large', '项目 JSON 必须是不超过 25 MiB 的普通文件');
    let pkg;
    try {
      pkg = JSON.parse(await fs.promises.readFile(source, 'utf8'));
    } catch {
      fail('invalid_import_json', '项目包不是有效 JSON');
    }
    obj(pkg, '项目包');
    if (pkg.schema !== PROJECT_PACKAGE_SCHEMA && pkg.schema !== INTERACTIVE_PACKAGE_SCHEMA)
      fail('unsupported_import_schema', '仅支持REIGNIX导出的项目包');
    const old = obj(pkg.project, '项目数据');
    if (pkg.schema === INTERACTIVE_PACKAGE_SCHEMA && !old.interactiveDrama)
      fail('invalid_interactive_drama', '互动剧项目包缺少故事与分支数据，请重新导出完整项目包。');
    const name = text(old.name, '项目名称', 200, false),
      brief = text(old.brief ?? '', '项目说明', 20000);
    const settings = projectSettings(old.settings);
    const creation = flow.normalizeCreation(old.creation, old.type, { legacy: true });
    const sourceInput = flow.normalizeSource(old.sourceInput);
    if (sourceInput?.mode === 'project') sourceInput.detached = true;
    if (old.type !== 'video' && !catalog.projectTypes.includes(old.type))
      fail('invalid_project_type', '项目包的项目类型无效');
    if (!catalog.markets.includes(old.market)) fail('invalid_market', '项目包的目标市场无效');
    identifier(old.id, '原项目标识');
    if (!Number.isSafeInteger(old.revision) || old.revision < 1)
      fail('invalid_revision', '项目包的版本号无效');
    obj(old.documents, '项目文档');
    for (const key of Object.keys(old.documents))
      if (!DOCS.has(key)) fail('invalid_document', `项目包包含未知文档：${key}`);
    const documents = Object.fromEntries(
      [...DOCS].map((key) => [
        key,
        this.validateDocumentContent({ creation }, key, old.documents[key] ?? '')
      ])
    );
    const sourceRoot = path.dirname(source),
      assetMap = new Map(),
      assetsToCopy = [],
      assets = [];
    let totalBytes = 0;
    for (const raw of array(old.assets ?? [], '项目素材', 10000)) {
      obj(raw, '素材');
      identifier(raw.id, '原素材标识');
      if (assetMap.has(raw.id)) fail('duplicate_id', '项目包有重复素材标识');
      if (typeof raw.ext !== 'string' || !MEDIA[raw.ext] || raw.ext !== raw.ext.toLowerCase())
        fail('unsupported_asset', '项目包包含不支持的素材格式');
      if (raw.type !== MEDIA[raw.ext][0])
        fail('asset_type_mismatch', '项目包的素材类型与扩展名不一致');
      if (
        typeof raw.relativePath !== 'string' ||
        !/^assets\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(raw.relativePath) ||
        raw.relativePath !== `assets/${raw.id}${raw.ext}`
      )
        fail('unsafe_asset_path', '项目包素材只能引用同包 assets 目录内的登记文件');
      if (
        !Number.isSafeInteger(raw.size) ||
        raw.size < 0 ||
        raw.size > 2 * 1024 ** 3 ||
        typeof raw.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(raw.sha256)
      )
        fail('invalid_asset_manifest', '项目包素材的大小或哈希记录无效');
      totalBytes += raw.size;
      if (totalBytes > 8 * 1024 ** 3) fail('import_too_large', '单个项目包素材总量不能超过 8 GB');
      const expected = path.resolve(sourceRoot, raw.relativePath);
      let real;
      try {
        real = await fs.promises.realpath(expected);
      } catch {
        fail('asset_missing', `项目包缺少素材：${text(raw.name ?? raw.id, '素材名', 1000)}`);
      }
      if (real !== expected || path.dirname(real) !== path.join(sourceRoot, 'assets'))
        fail('unsafe_asset_path', '项目包素材不能通过链接指向包外文件');
      const stat = await fs.promises.stat(real);
      if (!stat.isFile() || stat.size !== raw.size)
        fail('asset_integrity', '项目包素材大小与登记不一致');
      const id = uuid(),
        a = {
          id,
          name: text(raw.name, '素材名称', 1000, false),
          type: MEDIA[raw.ext][0],
          mime: MEDIA[raw.ext][1],
          ext: raw.ext,
          size: raw.size,
          sha256: raw.sha256.toLowerCase(),
          relativePath: `assets/${id}${raw.ext}`,
          importedAt: now()
        };
      if (raw.library !== undefined) a.library = this._assetLibrary(raw.library, a.type);
      assetMap.set(raw.id, id);
      assetsToCopy.push({ source: real, asset: a });
      assets.push(a);
    }
    const mapAsset = (id) => {
      if (!assetMap.has(id)) fail('asset_not_found', '项目包内容引用了未登记的素材');
      return assetMap.get(id);
    };
    const date = now();
    const p = {
      id: uuid(),
      name: name.slice(0, 194) + '（导入副本）',
      type: old.type,
      market: old.market,
      brief,
      settings,
      creation,
      sourceInput,
      revision: 1,
      createdAt: date,
      updatedAt: date,
      documents,
      shots: [],
      assets,
      characters: [],
      canvas: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
      timeline: { clips: [], audio: [], width: 720, height: 1280, fps: 24 },
      stages: Object.fromEntries(catalog.stages.map((s) => [s.key, { status: 'pending' }])),
      reviews: [],
      metadata: {
        importedSnapshotOnly: true,
        sourceProjectId: old.id,
        sourceRevision: old.revision,
        importedAt: date,
        note: '这是导出时的当前快照副本；未恢复源项目历史、请求队列、账号或凭据。'
      }
    };
    p.characters = array(old.characters ?? [], '角色资料', 1000).map((c) => {
      obj(c, '角色');
      identifier(c.id, '角色标识');
      return this._character(p, {
        ...c,
        voiceAssetId: c.voiceAssetId ? mapAsset(c.voiceAssetId) : null
      });
    });
    unique(p.characters, '角色');
    p.shots = array(old.shots ?? [], '图文分镜', 2000).map((s) => {
      obj(s, '镜头');
      identifier(s.id, '镜号');
      const input = { ...s };
      for (const key of ['imageAssetId', 'videoAssetId'])
        if (input[key]) input[key] = mapAsset(input[key]);
      if (s.references !== undefined || s.inputs !== undefined)
        input.references = array(s.references ?? s.inputs, '镜头参考素材', 10000).map((r) => {
          obj(r, '参考素材');
          const mapped = { ...r, assetId: mapAsset(r.assetId) };
          delete mapped.url;
          return mapped;
        });
      const shot = this._shot(p, input);
      if (s.assetIds !== undefined)
        shot.assetIds = [...new Set(array(s.assetIds, '合并镜头素材', 10000).map(mapAsset))];
      if (s.sourceShotIds !== undefined)
        shot.sourceShotIds = [
          ...new Set(
            array(s.sourceShotIds, '合并镜号来源', 2000).map((id) => identifier(id, '来源镜号'))
          )
        ];
      if (s.mediaCandidates !== undefined)
        shot.mediaCandidates = [
          ...new Set(
            array(s.mediaCandidates, '镜头视频候选', 10000).map(
              (id) => this._asset(p, mapAsset(id), 'video').id
            )
          )
        ];
      if (s.videoAdoptions !== undefined)
        shot.videoAdoptions = array(s.videoAdoptions, '视频采用记录', 1000).map((raw) => {
          obj(raw, '视频采用记录');
          const r = {
            id: identifier(raw.id, '采用标识'),
            adoptedAt: text(raw.adoptedAt, '采用时间', 80, false),
            duration: number(raw.duration, '合成时长', 0.05, MAX_SECONDS)
          };
          for (const key of ['sourceAssetId', 'candidateAssetId', 'compositeAssetId'])
            r[key] = this._asset(p, mapAsset(raw[key]), 'video').id;
          for (const key of ['sourceSha256', 'sourceShotHash']) {
            if (!/^[a-f0-9]{64}$/.test(raw[key] ?? ''))
              fail('invalid_adoption_hash', '视频采用记录摘要无效');
            r[key] = raw[key];
          }
          return r;
        });
      return shot;
    });
    unique(p.shots, '镜头');
    if (old.screenplay !== undefined)
      p.screenplay = screenplaySchema.normalize(old.screenplay, p, { mapAsset });
    if (old.interactiveDrama !== undefined) {
      if (p.type !== 'bundle') fail('invalid_interactive_drama', '项目包中的互动剧类型无效。');
      p.interactiveDrama = interactiveDrama.normalize(old.interactiveDrama, p.assets, mapAsset);
    }
    const importedCanvas = clone(obj(old.canvas ?? p.canvas, '画布'));
    for (const n of array(importedCanvas.nodes, '画布节点', 2000)) {
      obj(n, '节点');
      if (
        ['image', 'video', 'audio', 'reference_audio', 'asset', 'final'].includes(n.type) &&
        n.refId
      )
        n.refId = mapAsset(n.refId);
      if (n.generation !== undefined) {
        obj(n.generation, '节点生成配置');
        for (const r of array(n.generation.references ?? [], '生成参考素材', 32)) {
          obj(r, '参考素材');
          r.assetId = mapAsset(r.assetId);
          delete r.url;
        }
        for (const subject of n.generation.subjects ?? [])
          subject.assetIds = (subject.assetIds ?? []).map(mapAsset);
        // Model configuration belongs to this installation and must be chosen again after import.
        delete n.generation.providerId;
      }
      if (n.textGeneration !== undefined) {
        obj(n.textGeneration, '文字生成配置');
        delete n.textGeneration.providerId;
      }
      if (n.finalOptions?.bgmAssetId)
        n.finalOptions.bgmAssetId = mapAsset(n.finalOptions.bgmAssetId);
    }
    p.canvas = this._canvas(p, importedCanvas);
    for (const asset of p.assets)
      if (asset.library)
        for (const source of asset.library.sourceNodes) {
          const oldNode = importedCanvas.nodes.find(
            (n) => n.id === source.nodeId && n.instanceId === source.instanceId
          );
          if (oldNode)
            source.instanceId = p.canvas.nodes.find((n) => n.id === source.nodeId).instanceId;
        }
    const importedTimeline = clone(obj(old.timeline ?? p.timeline, '时间线'));
    for (const c of [
      ...array(importedTimeline.clips ?? [], '画面片段', 10000),
      ...array(importedTimeline.audio ?? [], '音频片段', 10000)
    ]) {
      obj(c, '时间线片段');
      c.assetId = mapAsset(c.assetId);
    }
    p.timeline = this._timeline(p, importedTimeline);
    p.reviews = array(old.reviews ?? [], '编辑记录', 10000).map((r) => {
      obj(r, '编辑记录');
      if (!STAGES.has(r.stage) || !['pass', 'revise', 'pending', 'reject'].includes(r.verdict))
        fail('invalid_review', '项目包的编辑阶段或结论无效');
      if (typeof r.sourceHash !== 'string' || !/^[a-f0-9]{64}$/i.test(r.sourceHash))
        fail('invalid_source_hash', '项目包编辑记录缺少有效材料哈希');
      return {
        id: uuid(),
        stage: r.stage,
        editor: text(r.editor, '编辑身份', 200, false),
        content: text(r.content, '编辑意见', MAX_TEXT, false),
        verdict: r.verdict,
        sourceHash: r.sourceHash.toLowerCase(),
        recordedAt: date,
        sourceRevision: 1,
        provenance: 'imported-opinion-not-author-approval'
      };
    });
    this._syncDocumentNodes(p);
    this._decorate(p);
    // New files are private until their project and history are committed.
    // Copying and hashing each file together keeps disk work outside the SQLite write lock.
    const copied = [];
    try {
      for (const { source: input, asset } of assetsToCopy) {
        if ((await fs.promises.realpath(input)) !== input)
          fail('unsafe_asset_path', '项目包素材不能通过链接指向包外文件');
        if ((await fs.promises.realpath(this.assetsDir)) !== this.assetsDir)
          fail('unsafe_path', '素材目录发生变化，拒绝导入');
        const destination = path.join(this.assetsDir, asset.id + asset.ext);
        const info = await this._copyPackageAsset(input, destination, asset);
        copied.push(destination);
        if (info.size !== asset.size) fail('asset_integrity', '项目包素材大小与登记不一致');
        if (this.importMediaProbe && ['video', 'audio'].includes(asset.type)) {
          Object.assign(
            asset,
            await this.importMediaProbe(destination, {
              ffprobePath: this.importFfprobePath
            })
          );
        }
      }
      if ((await fs.promises.realpath(this.assetsDir)) !== this.assetsDir)
        fail('unsafe_path', '素材目录发生变化，拒绝导入');
      const json = JSON.stringify(p);
      beforeCommit?.();
      return this._transaction(() => {
        this.db.prepare('INSERT INTO projects VALUES(?,?,?)').run(p.id, 1, json);
        this.db
          .prepare('INSERT INTO history VALUES(?,?,?,?,?)')
          .run(p.id, 1, date, '导入当前快照副本（不含源历史）', json);
        return p;
      });
    } catch (e) {
      for (const file of copied) {
        try {
          if ((await fs.promises.realpath(this.assetsDir)) !== this.assetsDir)
            throw new Error('asset directory changed');
          await fs.promises.unlink(file);
        } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT')
            this.lastMaintenanceWarning = '导入未提交，临时素材副本未能清理。';
        }
      }
      throw e;
    }
  }

  async _copyPackageAsset(source, destination, asset) {
    try {
      return await mediaFileIO.scan(source, {
        destination,
        maxBytes: asset.size,
        expectedSha256: asset.sha256
      });
    } catch (error) {
      if (['MEDIA_FILE_LIMIT', 'MEDIA_FILE_CHANGED', 'OUTPUT_INTEGRITY'].includes(error.code))
        fail('asset_integrity', `素材内容与登记不一致：${asset.name}`);
      throw error;
    }
  }

  async exportProject(projectId, format, outDir, { beforeCommit } = {}) {
    if (!['txt', 'html', 'csv', 'json'].includes(format))
      fail('unsupported_export', '支持 TXT、HTML、CSV 和 JSON 导出');
    text(outDir, '导出目录', 32768, false);
    if (!path.isAbsolute(outDir)) fail('invalid_export_path', '导出目录必须为本地绝对路径');
    const p = this._get(projectId);
    const shotAssetIds = new Set(p.shots.flatMap((shot) => [shot.imageAssetId, shot.videoAssetId]));
    const assets = p.assets
      .filter((asset) => format === 'json' || (format === 'html' && shotAssetIds.has(asset.id)))
      .map((asset) => ({ asset, source: this._resolveRegistered(asset) }));
    const assetsById = new Map(p.assets.map((asset) => [asset.id, asset]));
    await fs.promises.mkdir(outDir, { recursive: true });
    const base = await fs.promises.realpath(outDir);
    const target = path.join(
      base,
      `shengjiang-${p.id}-r${p.revision}-${Date.now()}-${uuid().slice(0, 8)}`
    );
    const staging = await fs.promises.mkdtemp(path.join(base, '.reignix-export-'));
    try {
      const files = [],
        assetDir = path.join(staging, 'assets');
      if (assets.length) await fs.promises.mkdir(assetDir);
      for (const { asset, source } of assets) {
        const rel = `assets/${asset.id}${asset.ext}`,
          copied = path.join(staging, rel);
        const info = await this._copyPackageAsset(source, copied, asset);
        if (info.size !== asset.size)
          fail('asset_integrity', `素材内容与导入时不一致，未生成损坏项目包：${asset.name}`);
        files.push({ path: rel, size: info.size });
      }
      const filename = `project.${format}`;
      let output;
      if (format === 'json') {
        const snapshot = clone(p);
        for (const shot of snapshot.shots)
          for (const references of [shot.references, shot.inputs])
            for (const reference of references ?? []) delete reference.url;
        for (const n of snapshot.canvas.nodes) {
          if (n.generation) {
            delete n.generation.providerId;
            for (const r of n.generation.references ?? []) delete r.url;
          }
          if (n.textGeneration) delete n.textGeneration.providerId;
        }
        output = JSON.stringify(
          {
            schema: snapshot.interactiveDrama ? INTERACTIVE_PACKAGE_SCHEMA : PROJECT_PACKAGE_SCHEMA,
            exportedAt: now(),
            project: snapshot,
            notice: '仅含当前项目；不含全局设置、账号、密钥、模型绑定或参考素材临时托管地址。'
          },
          null,
          2
        );
        if (Buffer.byteLength(output, 'utf8') > MAX_PROJECT_JSON_BYTES)
          fail(
            'export_too_large',
            '项目 JSON 超过当前可重新导入的 25 MiB 上限，未生成不完整项目包。原作品已保留；可先导出 TXT/HTML 阅读稿，项目分卷拆包尚未支持。'
          );
      }
      if (format === 'txt')
        output =
          `${p.name}\n类型：${p.type}　目标市场：${p.market}\n版本：${p.revision}\n\n${p.brief}\n\n` +
          catalog.documents.map((d) => `【${d.title}】\n${p.documents[d.key]}\n`).join('\n') +
          '\n【图文拉片】\n' +
          p.shots
            .map(
              (s, i) =>
                `${i + 1}. ${s.title || s.id}\n镜号：${s.id}\n景别：${s.scale}　运镜：${s.movement}　时长：${s.duration}秒\n剧本：${s.script}\n提示词：${s.prompt}\n`
            )
            .join('\n');
      if (format === 'csv')
        output =
          '\ufeff' +
          [
            [
              '序号',
              '稳定镜号',
              '标题',
              '景别',
              '运镜',
              '时长(秒)',
              '对应剧本',
              '镜头提示词',
              '图片素材',
              '视频素材'
            ],
            ...p.shots.map((s, i) => [
              i + 1,
              s.id,
              s.title,
              s.scale,
              s.movement,
              s.duration,
              s.script,
              s.prompt,
              assetsById.get(s.imageAssetId)?.name ?? '',
              assetsById.get(s.videoAssetId)?.name ?? ''
            ])
          ]
            .map((row) => row.map(csvCell).join(','))
            .join('\r\n');
      if (format === 'html') {
        const h = escapeHtml;
        const assetLink = (id, image) => {
          if (!id) return '';
          const a = assetsById.get(id);
          if (!a) return '';
          return image
            ? `<img src="${h(a.relativePath)}" alt="${h(a.name)}" loading="lazy">`
            : `<a href="${h(a.relativePath)}">${h(a.name)}</a>`;
        };
        output =
          `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'"><title>${h(p.name)}</title><style>body{font:16px/1.75 system-ui,sans-serif;color:#302b3b;background:#faf8fc;max-width:1150px;margin:40px auto;padding:24px}h1{color:#995675}section{background:white;padding:24px;border-radius:16px;margin:20px 0}pre{white-space:pre-wrap;font:inherit;word-break:break-word}table{width:100%;border-collapse:collapse}td,th{border:1px solid #ddd;padding:10px;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}img{max-width:160px;max-height:220px}small{color:#777}@media print{body{background:white;margin:0;padding:0}section{break-inside:avoid}}</style><h1>${h(p.name)}</h1><p>${h(p.brief)}</p><small>REIGNIX · ${h(p.market)} · 版本 ${p.revision} · 本地导出，未发布</small>` +
          catalog.documents
            .filter((d) => p.documents[d.key])
            .map(
              (d) => `<section><h2>${h(d.title)}</h2><pre>${h(p.documents[d.key])}</pre></section>`
            )
            .join('') +
          `<section><h2>图文拉片</h2><p>镜头和对应剧本的图文表；不是预演视频。</p><table><thead><tr><th>镜号</th><th>景别 / 运镜</th><th>画面</th><th>对应剧本</th><th>提示词 / 时长</th></tr></thead><tbody>` +
          p.shots
            .map(
              (s, i) =>
                `<tr><td>${i + 1}<br>${h(s.title || s.id)}</td><td>${h(s.scale)}<br>${h(s.movement)}</td><td>${assetLink(s.imageAssetId, true)}${assetLink(s.videoAssetId, false)}</td><td>${h(s.script)}</td><td>${h(s.prompt)}<br>${s.duration} 秒</td></tr>`
            )
            .join('') +
          `</tbody></table></section><footer>项目资料由创作者提供；编辑意见与本地阶段标记不代表作者批准或平台发布。</footer></html>`;
      }
      await fs.promises.writeFile(path.join(staging, filename), output, {
        encoding: 'utf8',
        flag: 'wx'
      });
      files.unshift({ path: filename, size: Buffer.byteLength(output, 'utf8') });
      const exportedFiles = files.map((file) => file.path);
      if (format !== 'csv') {
        const manifest = {
          schema: 'shengjiang.export-manifest.v1',
          projectId: p.id,
          revision: p.revision,
          format,
          exportedAt: now(),
          files
        };
        await fs.promises.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2), {
          encoding: 'utf8',
          flag: 'wx'
        });
        exportedFiles.push('manifest.json');
      }
      beforeCommit?.();
      fs.renameSync(staging, target);
      return {
        projectId: p.id,
        revision: p.revision,
        format,
        path: path.join(target, filename),
        directory: target,
        files: exportedFiles
      };
    } catch (e) {
      // Only the unique directory created by this call is owned by the failed export.
      const cleanup = path.resolve(staging);
      if (
        path.dirname(cleanup) === base &&
        path.basename(cleanup).startsWith('.reignix-export-')
      ) {
        try {
          if ((await fs.promises.realpath(cleanup)) !== cleanup)
            throw new Error('export directory changed');
          await fs.promises.rm(cleanup, {
            recursive: true,
            force: true,
            maxRetries: 3,
            retryDelay: 10
          });
        } catch {
          this.lastMaintenanceWarning = '导出未完成，临时副本未能清理；原作品与素材仍保留。';
        }
      }
      throw e;
    }
  }
}

module.exports = { StudioStore, StudioError: Error };
