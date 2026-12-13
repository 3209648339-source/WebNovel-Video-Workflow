'use strict';

const crypto = require('node:crypto');
const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const copy = (value) => JSON.parse(JSON.stringify(value));
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function text(value, label, max = 2000000, empty = true) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    value.includes('\0') ||
    (!empty && !value.trim())
  )
    fail('invalid_screenplay', `${label}不能为空或超过 ${max} 字符`);
  return value;
}
function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value))
    fail('invalid_screenplay', '剧本记录标识格式不正确');
  return value;
}
function list(value, label, max) {
  if (!Array.isArray(value) || value.length > max)
    fail('invalid_screenplay', `${label}超过上限或格式不正确`);
  return value;
}
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('invalid_screenplay', '剧本记录必须是对象');
  return value;
}
function unique(values, label) {
  if (new Set(values).size !== values.length) fail('invalid_screenplay', `${label}不能重复`);
}
function compose(episodes) {
  if (episodes.length === 1) return episodes[0].content;
  return episodes.map((e) => `【${e.title}】\n${e.content}`).join('\n\n');
}
function splitNumberedEpisodes(content) {
  const heading =
    /^(?:#{1,6}\s+)?(?:【|\[)?(第\s*[0-9０-９一二三四五六七八九十百零〇两]+\s*集(?:[ \t：:、.·—-].*)?)(?:】|\])?\s*$/gmu;
  const normalized = content.replace(/\r\n?/g, '\n');
  const matches = [...normalized.matchAll(heading)];
  if (!matches.length) return null;
  const preface = normalized.slice(0, matches[0].index).trim();
  const episodes = matches.map((match, index) => {
    const title = match[1]
      .trim()
      .replace(/[】\]]$/, '')
      .trim();
    const body = normalized.slice(match.index + match[0].length, matches[index + 1]?.index).trim();
    return {
      id: crypto.randomUUID(),
      title,
      content: index === 0 && preface ? [preface, body].filter(Boolean).join('\n\n') : body,
      summary: '',
      plan: ''
    };
  });
  return episodes.every((episode) => episode.content) ? episodes : null;
}
// Rule for projects that have shots but no persisted screenplay: the single
// derived episode owns every shot while there is a full script. The UI mirrors
// this exact function (app/ui/app.js derivedShotMeta) when seeding the canvas.
function derivedShotMeta(project) {
  const episodeId = project.documents.script ? 'legacy-script' : '';
  return Object.fromEntries(
    project.shots.map((s) => [s.id, { episodeId, assetIds: [] }])
  );
}
function initial(project) {
  const content = project.documents.script || '';
  const episodeId = 'legacy-script';
  return {
    schema: 1,
    scriptHash: hash(content),
    settings: { style: '', ratio: '9:16', density: 'standard' },
    episodes: content ? [{ id: episodeId, title: '剧本全文', content, summary: '', plan: '' }] : [],
    assets: [],
    shotMeta: derivedShotMeta(project)
  };
}
function normalize(raw, project, { mapAsset = (value) => value } = {}) {
  object(raw);
  if (raw.schema !== 1 || !/^[a-f0-9]{64}$/.test(raw.scriptHash || ''))
    fail('invalid_screenplay', '剧本结构版本或正文摘要无效');
  const episodes = list(raw.episodes, '分集', 1000).map((e) => {
    object(e);
    return {
      id: id(e.id),
      title: text(e.title, '分集名称', 200, false).trim(),
      content: text(e.content, '分集正文'),
      summary: text(e.summary ?? '', '分集概要', 100000),
      plan: text(e.plan ?? '', '分镜规划', 300000)
    };
  });
  unique(
    episodes.map((e) => e.id),
    '分集标识'
  );
  text(compose(episodes), '剧本总正文');
  if (hash(compose(episodes)) !== raw.scriptHash)
    fail('invalid_screenplay', '分集正文与保存的摘要不一致，不能覆盖当前剧本全文');
  const assets = list(raw.assets ?? [], '资产需求', 1000).map((a) => {
    object(a);
    if (!['character', 'scene', 'object'].includes(a.kind))
      fail('invalid_screenplay', '资产需求只支持角色、场景和道具');
    const result = {
      id: id(a.id),
      kind: a.kind,
      name: text(a.name, '资产名称', 200, false).trim(),
      description: text(a.description ?? '', '资产说明', 100000),
      prompt: text(a.prompt ?? '', '图片提示词', 100000)
    };
    if (a.imageAssetId) {
      const mapped = mapAsset(id(a.imageAssetId));
      if (!project.assets.some((item) => item.id === mapped && item.type === 'image'))
        fail('asset_not_found', '绑定图片不属于这部作品');
      result.imageAssetId = mapped;
    }
    return result;
  });
  unique(
    assets.map((a) => a.id),
    '资产需求标识'
  );
  const assetIds = new Set(assets.map((a) => a.id)),
    episodeIds = new Set(episodes.map((e) => e.id));
  const shotMeta = {};
  object(raw.shotMeta ?? {});
  for (const [shotId, value] of Object.entries(raw.shotMeta ?? {})) {
    id(shotId);
    object(value);
    // A shot removed through the common Store command must not leave a live reference.
    if (!project.shots.some((s) => s.id === shotId)) continue;
    const episodeId = value.episodeId ? id(value.episodeId) : '';
    if (episodeId && !episodeIds.has(episodeId)) fail('invalid_screenplay', '镜头引用的分集不存在');
    const references = list(value.assetIds ?? [], '镜头资产需求', 1000).map(id);
    unique(references, '镜头资产需求');
    if (references.some((ref) => !assetIds.has(ref)))
      fail('invalid_screenplay', '镜头引用的资产需求不存在');
    shotMeta[shotId] = { episodeId, assetIds: references };
    if (value.videoPrompt !== undefined)
      shotMeta[shotId].videoPrompt = text(value.videoPrompt, '视频提示词', 5000);
  }
  const settings = object(raw.settings ?? {});
  if (settings.ratio !== undefined && !['9:16', '16:9', '1:1'].includes(settings.ratio))
    fail('invalid_screenplay', '图片比例不受支持');
  if (settings.density !== undefined && !['fewer', 'standard', 'more'].includes(settings.density))
    fail('invalid_screenplay', '分镜密度不受支持');
  return {
    schema: 1,
    scriptHash: raw.scriptHash,
    episodes,
    assets,
    shotMeta,
    settings: {
      style: text(settings.style ?? '', '风格要求', 20000),
      ratio: settings.ratio ?? '9:16',
      density: settings.density ?? 'standard'
    }
  };
}
function view(project) {
  return project.screenplay ? normalize(project.screenplay, project) : initial(project);
}
function assertSynced(project, data) {
  if (data.scriptHash !== hash(project.documents.script))
    fail(
      'screenplay_source_changed',
      '剧本全文在其它入口修改过。请先查看差异并重新导入当前全文，避免覆盖新内容。'
    );
}
function save(project, data, { contentChanged = false } = {}) {
  if (contentChanged) project.documents.script = compose(data.episodes);
  data.scriptHash = hash(project.documents.script);
  project.screenplay = normalize(data, project);
}

module.exports = {
  hash,
  copy,
  text,
  id,
  list,
  object,
  fail,
  compose,
  splitNumberedEpisodes,
  derivedShotMeta,
  initial,
  normalize,
  view,
  assertSynced,
  save
};
