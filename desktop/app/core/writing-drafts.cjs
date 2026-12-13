'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DRAFT_COMMANDS = ['writing.draft.get', 'writing.draft.save', 'writing.draft.clear'];
const READ_ONLY = new Set(['writing.draft.get']);
const VALUES = new Set(
  'market track sceneScale visualStyle lengthMode targetTotalWords bodyTargetWords bodyMaximumWords minWords maxWords chapterCount wordRange targetWords targetVolumes chaptersPerRun idea lane audience stance tone researchMode referenceTitle referenceContent referenceMode referenceLink referenceSupplement name executionMode approvalMode editorCount requirements editingArchetype narrativeMode'.split(
    ' '
  )
);
const TOP = new Set(
  'version kind values shortLengthDrafts shortSchemeMeta seatChoices seatProfiles referenceOpen advancedOpen referenceSupplementLink requestId lastFingerprint fingerprint assistantHandoffId'.split(
    ' '
  )
);
const SHORT_SCHEME_META_KEYS = new Set(
  'selectedTopic kernel categories tags prefs subEditorEnabled subEditorCount subEditorModels'.split(
    ' '
  )
);
const SELECTED_TOPIC_KEYS = new Set(
  'jobId candidateId title seed executionCard'.split(' ')
);
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function strings(value, allowed, limit, shortReference = false) {
  if (!object(value)) fail('WRITING_DRAFT_INVALID', '草稿字段格式不正确。');
  for (const [key, text] of Object.entries(value)) {
    if (!allowed.has(key) || typeof text !== 'string')
      fail('WRITING_DRAFT_INVALID', '草稿包含不支持或过长的字段。');
    const withinLimit =
      shortReference && key === 'referenceContent'
        ? text.trim().length <= 100000
        : text.length <= limit;
    if (!withinLimit) fail('WRITING_DRAFT_INVALID', '草稿包含不支持或过长的字段。');
  }
}
function validateDraft(draft, kind) {
  if (!object(draft) || Object.keys(draft).some((key) => !TOP.has(key)))
    fail('WRITING_DRAFT_INVALID', '只保存创作表单，不接收额外配置或凭据。');
  if (![1, 2].includes(draft.version) || draft.kind !== kind)
    fail('WRITING_DRAFT_INVALID', '草稿类型或版本不正确。');
  strings(draft.values, VALUES, 60000, kind === 'short');
  if (draft.assistantHandoffId !== undefined &&
      (typeof draft.assistantHandoffId !== 'string' || !/^[a-f0-9-]{36}$/i.test(draft.assistantHandoffId)))
    fail('WRITING_DRAFT_INVALID', '草稿来源会话标识无效。');
  for (const key of ['referenceOpen', 'advancedOpen'])
    if (Object.hasOwn(draft, key) && typeof draft[key] !== 'boolean')
      fail('WRITING_DRAFT_INVALID', '草稿展开状态不正确。');
  for (const key of ['referenceSupplementLink', 'requestId', 'lastFingerprint', 'fingerprint'])
    if (Object.hasOwn(draft, key) && (typeof draft[key] !== 'string' || draft[key].length > 250000))
      fail('WRITING_DRAFT_INVALID', '草稿请求标识不正确。');
  if (
    draft.seatChoices !== undefined &&
    (!Array.isArray(draft.seatChoices) ||
      draft.seatChoices.length > 3 ||
      draft.seatChoices.some((value) => typeof value !== 'string' || value.length > 200))
  )
    fail('WRITING_DRAFT_INVALID', '编辑配置仅保存最多三位配置编号。');
  if (draft.seatProfiles !== undefined) {
    if (!Array.isArray(draft.seatProfiles) || draft.seatProfiles.length > 3)
      fail('WRITING_DRAFT_INVALID', '编辑偏好格式不正确。');
    for (const profile of draft.seatProfiles)
      strings(profile, new Set(['displayName', 'workInstructions']), 4000);
  }
  if (draft.shortLengthDrafts !== undefined) {
    if (
      !object(draft.shortLengthDrafts) ||
      Object.keys(draft.shortLengthDrafts).some((key) => !['中国', '印尼'].includes(key))
    )
      fail('WRITING_DRAFT_INVALID', '篇幅草稿市场不正确。');
    for (const value of Object.values(draft.shortLengthDrafts))
      strings(
        value,
        new Set(['lengthMode', 'targetTotalWords', 'minWords', 'maxWords', 'chapterCount']),
        40
      );
  }
  if (draft.shortSchemeMeta !== undefined) {
    const meta = draft.shortSchemeMeta;
    if (!object(meta) || Object.keys(meta).some((key) => !SHORT_SCHEME_META_KEYS.has(key)))
      fail('WRITING_DRAFT_INVALID', '短篇草稿元数据包含不支持的字段。');
    if (meta.kernel !== undefined && (typeof meta.kernel !== 'string' || meta.kernel.length > 200))
      fail('WRITING_DRAFT_INVALID', '短篇草稿精神内核格式不正确。');
    for (const listKey of ['categories', 'tags', 'prefs', 'subEditorModels']) {
      if (meta[listKey] === undefined) continue;
      if (
        !Array.isArray(meta[listKey]) ||
        meta[listKey].length > 20 ||
        meta[listKey].some((v) => typeof v !== 'string' || v.length > 200)
      )
        fail('WRITING_DRAFT_INVALID', '短篇草稿标签或副编配置格式不正确。');
    }
    if (meta.subEditorEnabled !== undefined && typeof meta.subEditorEnabled !== 'boolean')
      fail('WRITING_DRAFT_INVALID', '短篇草稿副编开关格式不正确。');
    if (
      meta.subEditorCount !== undefined &&
      (!Number.isSafeInteger(meta.subEditorCount) || meta.subEditorCount < 1 || meta.subEditorCount > 3)
    )
      fail('WRITING_DRAFT_INVALID', '短篇草稿副编数量格式不正确。');
    if (meta.selectedTopic !== undefined && meta.selectedTopic !== null) {
      const topic = meta.selectedTopic;
      if (!object(topic) || Object.keys(topic).some((key) => !SELECTED_TOPIC_KEYS.has(key)))
        fail('WRITING_DRAFT_INVALID', '短篇草稿选题摘要格式不正确。');
      for (const k of ['jobId', 'candidateId', 'title', 'seed']) {
        if (topic[k] !== undefined && (typeof topic[k] !== 'string' || topic[k].length > 40005))
          fail('WRITING_DRAFT_INVALID', '短篇草稿选题内容格式不正确。');
      }
      if (topic.executionCard !== undefined && topic.executionCard !== null && !object(topic.executionCard))
        fail('WRITING_DRAFT_INVALID', '短篇草稿选题执行卡格式不正确。');
    }
  }
  if (Buffer.byteLength(JSON.stringify(draft), 'utf8') > 1024 * 1024)
    fail('WRITING_DRAFT_INVALID', '草稿过大，请缩小参考材料后重试保存。');
  return JSON.parse(JSON.stringify(draft));
}

class WritingDraftService {
  constructor({ dataDir, getAccountId }) {
    this.root = path.resolve(dataDir, 'writing-drafts');
    this.getAccountId = getAccountId;
  }
  identity(args) {
    const current = this.getAccountId() || null;
    if (
      !Object.hasOwn(args, 'accountId') ||
      args.accountId !== current ||
      (current !== null && (typeof current !== 'string' || current.length > 200))
    )
      fail('WRITING_DRAFT_ACCOUNT', '账号已切换，未读取或修改其他账号的草稿。');
    if (!['short', 'long'].includes(args.kind))
      fail('WRITING_DRAFT_KIND', '请选择短篇或长篇草稿。');
    return crypto
      .createHash('sha256')
      .update(JSON.stringify([current, args.kind]))
      .digest('hex');
  }
  checkRoot() {
    if (
      fs.existsSync(this.root) &&
      (!fs.lstatSync(this.root).isDirectory() || fs.lstatSync(this.root).isSymbolicLink())
    )
      fail('WRITING_DRAFT_PATH', '草稿目录不是独立本机目录。');
  }
  read(file, kind) {
    if (!fs.existsSync(file)) return { kind, revision: 0, draft: null };
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1100000)
      fail('WRITING_DRAFT_INVALID', '草稿文件格式异常，原文件保留。');
    let record;
    try {
      record = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      fail('WRITING_DRAFT_INVALID', '草稿文件无法读取，原文件保留。');
    }
    if (
      !object(record) ||
      record.kind !== kind ||
      !Number.isSafeInteger(record.revision) ||
      record.revision < 1
    )
      fail('WRITING_DRAFT_INVALID', '草稿记录不完整，原文件保留。');
    if (record.draft !== null) record.draft = validateDraft(record.draft, kind);
    return { kind, revision: record.revision, draft: record.draft, updatedAt: record.updatedAt };
  }
  dispatch(command, args = {}) {
    if (!DRAFT_COMMANDS.includes(command)) fail('WRITING_DRAFT_COMMAND', '未知草稿操作。');
    const key = this.identity(args);
    this.checkRoot();
    const file = path.join(this.root, key + '.json');
    if (command === 'writing.draft.get') return this.read(file, args.kind);
    if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0)
      fail('WRITING_DRAFT_REVISION', '请先读取当前草稿版本。');
    const draft = command === 'writing.draft.clear' ? null : validateDraft(args.draft, args.kind);
    fs.mkdirSync(this.root, { recursive: true });
    // Desktop and standalone hosts already hold the OS canonical-profile lock.
    // Synchronous compare-and-write serializes windows in that owner process;
    // do not add a persistent lock file that could survive a process crash.
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    let tempFd;
    try {
      const previous = this.read(file, args.kind);
      if (previous.revision !== args.expectedRevision)
        fail(
          'WRITING_DRAFT_CONFLICT',
          '另一窗口已经修改草稿，当前填写仍保留；请先复制当前内容，再重新打开核对。'
        );
      this.identity(args);
      const record = {
        kind: args.kind,
        revision: previous.revision + 1,
        draft,
        updatedAt: new Date().toISOString()
      };
      tempFd = fs.openSync(temp, 'wx', 0o600);
      fs.writeFileSync(tempFd, JSON.stringify(record));
      fs.fsyncSync(tempFd);
      fs.closeSync(tempFd);
      tempFd = undefined;
      fs.renameSync(temp, file);
      return record;
    } finally {
      if (tempFd !== undefined) fs.closeSync(tempFd);
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
}
module.exports = { WritingDraftService, DRAFT_COMMANDS, READ_ONLY };
