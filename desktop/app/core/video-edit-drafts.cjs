'use strict';
const crypto = require('node:crypto');
const COMMANDS = Object.freeze([
  'video.editDraft.get',
  'video.editDraft.save',
  'video.editDraft.clear'
]);
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function validate(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !['baseRevision', 'baseTimeline', 'timeline'].includes(key)) ||
    !Number.isSafeInteger(value.baseRevision) ||
    value.baseRevision < 0
  )
    fail('VIDEO_DRAFT_INVALID', '时间线恢复稿格式不正确。');
  const timeline = (entry) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      Object.keys(entry).some((key) => !['clips', 'audio', 'width', 'height', 'fps'].includes(key))
    )
      fail('VIDEO_DRAFT_INVALID', '恢复稿只保存时间线，不接受额外配置。');
    for (const key of ['clips', 'audio']) {
      if (!Array.isArray(entry[key]) || entry[key].length > 10000)
        fail('VIDEO_DRAFT_INVALID', '恢复稿片段数量不正确。');
      for (const clip of entry[key]) {
        if (
          !clip ||
          typeof clip !== 'object' ||
          Array.isArray(clip) ||
          Object.keys(clip).some(
            (name) =>
              !['id', 'assetId', 'shotId', 'start', 'in', 'duration', 'volume', 'track'].includes(
                name
              )
          )
        )
          fail('VIDEO_DRAFT_INVALID', '恢复稿片段包含不支持的字段。');
        for (const name of ['id', 'assetId', 'shotId'])
          if (
            (name !== 'shotId' || clip[name] !== undefined) &&
            (typeof clip[name] !== 'string' ||
              !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(clip[name]))
          )
            fail('VIDEO_DRAFT_INVALID', '恢复稿素材标识不正确。');
        for (const name of ['start', 'in', 'duration', 'volume', 'track'])
          if (
            clip[name] !== undefined &&
            clip[name] !== null &&
            (typeof clip[name] !== 'number' ||
              !Number.isFinite(clip[name]) ||
              Math.abs(clip[name]) > 10000000)
          )
            fail('VIDEO_DRAFT_INVALID', '恢复稿片段数值不正确。');
      }
    }
    for (const key of ['width', 'height', 'fps'])
      if (!Number.isFinite(entry[key]) || entry[key] <= 0 || entry[key] > 100000)
        fail('VIDEO_DRAFT_INVALID', '恢复稿画面参数不正确。');
  };
  timeline(value.baseTimeline);
  timeline(value.timeline);
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, 'utf8') > 4 * 1024 * 1024)
    fail('VIDEO_DRAFT_INVALID', '时间线恢复稿过大，请先缩小编辑范围。');
  return JSON.parse(json);
}
class VideoEditDrafts {
  constructor({ store, getAccountId }) {
    this.store = store;
    this.db = store.db;
    this.getAccountId = getAccountId;
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS video_edit_drafts (key TEXT PRIMARY KEY, revision INTEGER NOT NULL, json TEXT NOT NULL)'
    );
  }
  identity(args) {
    if (!Object.hasOwn(args, 'accountId') || args.accountId !== (this.getAccountId() || null))
      fail('VIDEO_DRAFT_ACCOUNT', '账号已切换，未读取或修改其他账号的恢复稿。');
    if (
      typeof args.projectId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(args.projectId)
    )
      fail('VIDEO_DRAFT_INVALID', '请选择恢复稿所属作品。');
    this.store.dispatch('project.get', { id: args.projectId });
    return crypto
      .createHash('sha256')
      .update(JSON.stringify([args.accountId, args.projectId]))
      .digest('hex');
  }
  dispatch(command, args = {}) {
    if (!COMMANDS.includes(command)) fail('VIDEO_DRAFT_COMMAND', '未知时间线恢复稿操作。');
    if (
      Object.keys(args).some(
        (key) => !['accountId', 'projectId', 'expectedRevision', 'draft'].includes(key)
      )
    )
      fail('VIDEO_DRAFT_INVALID', '恢复稿操作包含额外字段。');
    const key = this.identity(args);
    const row = this.db.prepare('SELECT revision,json FROM video_edit_drafts WHERE key=?').get(key);
    const previous = row
      ? { revision: row.revision, draft: JSON.parse(row.json) }
      : { revision: 0, draft: null };
    if (command === 'video.editDraft.get') return previous;
    if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision !== previous.revision)
      fail('VIDEO_DRAFT_CONFLICT', '另一窗口已更新恢复稿，当前调整仍保留；请先核对另一窗口。');
    const draft = command === 'video.editDraft.clear' ? null : validate(args.draft);
    const revision = previous.revision + 1;
    this.db
      .prepare(
        'INSERT INTO video_edit_drafts (key,revision,json) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision,json=excluded.json'
      )
      .run(key, revision, JSON.stringify(draft));
    return { revision, draft };
  }
}
module.exports = { VideoEditDrafts, COMMANDS };
