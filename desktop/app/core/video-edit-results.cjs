'use strict';
// Completed editor outputs are immutable receipts, not guesses based on asset names.
const crypto = require('node:crypto');
const io = require('./media-file-io.cjs');
const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const id = (value) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value))
    fail('EDIT_RESULT_ARGUMENT', '制作结果编号无效。');
  return value;
};
class VideoEditResults {
  constructor({ store, getAccountId = () => 'local' }) {
    this.store = store;
    this.getAccountId = getAccountId;
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS video_edit_results(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,owner_account_id TEXT NOT NULL,json TEXT NOT NULL,hash TEXT NOT NULL)'
    );
    store.db.exec(
      'CREATE INDEX IF NOT EXISTS video_edit_results_project ON video_edit_results(project_id,owner_account_id)'
    );
  }
  project(projectId) {
    const p = this.store._get(id(projectId));
    if (p.deletedAt) fail('EDIT_RESULT_PROJECT_DELETED', '作品已在回收站。');
    return p;
  }
  assertOwner(owner) {
    if (owner !== this.getAccountId())
      fail('EDIT_RESULT_ACCOUNT_CHANGED', '账号已切换，请在当前账号重新制作。');
  }
  asset(p, assetId) {
    const a = this.store._asset(p, id(assetId));
    if (!/^[a-f0-9]{64}$/i.test(a.sha256 || ''))
      fail('EDIT_RESULT_INTEGRITY', '制作素材缺少完整性记录。');
    return { id: a.id, name: a.name, type: a.type, sha256: a.sha256 };
  }
  async record({
    projectId,
    asset,
    ownerAccountId = this.getAccountId(),
    tool = '视频混剪',
    title,
    metadata,
    timeline,
    subtitleSrt = '',
    subtitleStyle = null,
    processing = {},
    effects = [],
    editability = 'finished-video',
    message,
    sourceAssetIds = []
  }) {
    this.assertOwner(ownerAccountId);
    const p = this.project(projectId),
      output = this.asset(p, asset.id);
    if (output.type !== 'video' || !['tracks', 'finished-video'].includes(editability))
      fail('EDIT_RESULT_ARGUMENT', '只有制作完成的视频可以交接到剪映。');
    for (const field of ['duration', 'width', 'height', 'fps'])
      if (!(Number.isFinite(metadata?.[field]) && metadata[field] > 0))
        fail('EDIT_RESULT_MEDIA', '成片规格无法读取，未登记为完成结果。');
    const sourceIds = [
      ...new Set([
        ...sourceAssetIds,
        ...(timeline?.clips || []).map((v) => v.assetId),
        ...(timeline?.audio || []).map((v) => v.assetId)
      ])
    ];
    const result = {
      schema: 'reignix.video-edit-result.v1',
      id: crypto.randomUUID(),
      projectId: p.id,
      ownerAccountId,
      title: String(title || asset.name || '已完成成片').slice(0, 180),
      tool: String(tool).slice(0, 80),
      createdAt: new Date().toISOString(),
      outputAssetId: asset.id,
      outputAsset: output,
      ...clone(metadata),
      editability,
      timeline: timeline ? clone(timeline) : null,
      subtitleSrt,
      subtitleStyle: clone(subtitleStyle),
      processing: clone(processing),
      effects: clone(effects),
      sourceAssets: sourceIds.map((assetId) => this.asset(p, assetId)),
      message:
        message ||
        (editability === 'tracks'
          ? '已保存制作时的画面、独立音轨与字幕，可继续分轨编辑。'
          : '保留已完成成片的画面与声音，进入剪映继续剪辑；已合成的字幕和效果仍在原画面中。')
    };
    if (editability === 'tracks' && !timeline?.clips?.length)
      fail('EDIT_RESULT_ARGUMENT', '制作时间线没有画面。');
    await this.verify(result);
    this.assertOwner(ownerAccountId);
    this.validate(result);
    this.store.db
      .prepare('INSERT INTO video_edit_results VALUES(?,?,?,?,?)')
      .run(result.id, p.id, ownerAccountId, JSON.stringify(result), digest(result));
    return result;
  }
  validate(result) {
    this.assertOwner(result.ownerAccountId);
    const p = this.project(result.projectId);
    const expected = [
      result.outputAsset,
      ...(result.editability === 'tracks' ? result.sourceAssets : [])
    ];
    for (const saved of expected) {
      let current;
      try {
        current = this.asset(p, saved.id);
        this.store.resolveAsset(p.id, saved.id);
      } catch {
        fail('EDIT_RESULT_SOURCE_MISSING', '这个完成结果的成片或源素材已缺失，请重新制作。');
      }
      if (current.sha256 !== saved.sha256 || current.type !== saved.type)
        fail('EDIT_RESULT_INTEGRITY', '完成结果的素材已经变化，不能替换成其他版本导出。');
    }
    return p;
  }
  get({ projectId, resultId }) {
    this.project(projectId);
    const row = this.store.db
      .prepare(
        'SELECT json,hash FROM video_edit_results WHERE id=? AND project_id=? AND owner_account_id=?'
      )
      .get(id(resultId), projectId, this.getAccountId());
    if (!row) fail('EDIT_RESULT_NOT_FOUND', '当前账号或作品中没有这个制作完成结果。');
    const result = JSON.parse(row.json);
    if (digest(result) !== row.hash)
      fail('EDIT_RESULT_INTEGRITY', '制作完成记录校验失败，请重新制作。');
    this.validate(result);
    return result;
  }
  public(result, projectName) {
    const {
      id,
      projectId,
      title,
      tool,
      createdAt,
      outputAssetId,
      duration,
      width,
      height,
      fps,
      editability,
      message
    } = result;
    return {
      id,
      projectId,
      projectName,
      title,
      tool,
      createdAt,
      outputAssetId,
      duration,
      width,
      height,
      fps,
      editability,
      message,
      available: true
    };
  }
  outputAssets({ projectId }) {
    this.project(projectId);
    const owner = this.getAccountId();
    const rows = this.store.db
      .prepare('SELECT json,hash FROM video_edit_results WHERE owner_account_id=? AND project_id=?')
      .all(owner, projectId);
    const outputAssetIds = new Set();
    for (const row of rows) {
      let result;
      try {
        result = JSON.parse(row.json);
      } catch {
        fail('EDIT_RESULT_INTEGRITY', '无法确认已有成片，请检查完成记录后重试。');
      }
      if (
        digest(result) !== row.hash ||
        result.projectId !== projectId ||
        result.ownerAccountId !== owner
      )
        fail('EDIT_RESULT_INTEGRITY', '无法确认已有成片，请检查完成记录后重试。');
      // Missing source files do not turn a previously rendered output into an original input.
      outputAssetIds.add(id(result.outputAssetId));
    }
    return { outputAssetIds: [...outputAssetIds] };
  }
  list({ projectId, outputAssetIdsOnly = false } = {}) {
    if (outputAssetIdsOnly === true) return this.outputAssets({ projectId });
    if (projectId) this.project(projectId);
    const rows = projectId
      ? this.store.db
          .prepare(
            'SELECT id,project_id,json FROM video_edit_results WHERE owner_account_id=? AND project_id=? ORDER BY rowid DESC LIMIT 1000'
          )
          .all(this.getAccountId(), projectId)
      : this.store.db
          .prepare(
            'SELECT id,project_id,json FROM video_edit_results WHERE owner_account_id=? ORDER BY rowid DESC LIMIT 1000'
          )
          .all(this.getAccountId());
    const items = [];
    for (const row of rows) {
      let project;
      try {
        project = this.project(row.project_id);
      } catch {
        continue;
      }
      try {
        const result = this.get({ projectId: row.project_id, resultId: row.id });
        items.push(this.public(result, project.name));
      } catch (error) {
        let result;
        try {
          result = JSON.parse(row.json);
        } catch {
          result = {};
        }
        if (result.ownerAccountId && result.ownerAccountId !== this.getAccountId()) continue;
        items.push({
          ...this.public(result, project.name),
          id: row.id,
          projectId: row.project_id,
          title: result.title || '已保存的制作结果',
          available: false,
          message: /^EDIT_RESULT_/.test(error.code || '')
            ? error.message
            : '制作结果暂不可用，请检查成片及源素材是否完整。'
        });
      }
    }
    return { items };
  }
  snapshot(result) {
    this.validate(result);
    return result.editability === 'tracks'
      ? { name: result.title, timeline: clone(result.timeline), assets: clone(result.sourceAssets) }
      : {
          name: result.title,
          timeline: {
            width: result.width,
            height: result.height,
            fps: result.fps,
            clips: [
              {
                id: 'finished-video',
                assetId: result.outputAssetId,
                start: 0,
                in: 0,
                duration: result.duration,
                volume: 1
              }
            ],
            audio: []
          },
          assets: [clone(result.outputAsset)]
        };
  }
  async verify(result) {
    this.validate(result);
    const file = this.store.resolveAsset(result.projectId, result.outputAssetId);
    if ((await io.hashFile(file, { maxBytes: 20 * 1024 ** 3 })) !== result.outputAsset.sha256)
      fail('EDIT_RESULT_INTEGRITY', '已完成成片的文件校验失败，请重新制作。');
    this.validate(result);
  }
}
module.exports = { VideoEditResults, digest };
