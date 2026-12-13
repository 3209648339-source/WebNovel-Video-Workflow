'use strict';
const crypto = require('node:crypto');
const { normalizeCreationLength } = require('./writing-length-intent.cjs');
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
function error(code, message) {
  const e = new Error(message);
  e.code = code;
  throw e;
}
const KINDS = ['short', 'long', 'article', 'script', 'video'];
function normalizeCreation(raw, type, { legacy = false } = {}) {
  if (raw == null && legacy) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    error('creation_required', '请先选择创作类型并完成新建作品信息。');
  const keys = [
    'kind',
    'premise',
    'genre',
    'theme',
    'targetWords',
    'targetVolumes',
    'videoFormat',
    'lengthMode',
    'targetTotalWords',
    'minWords',
    'maxWords',
    'lengthContract'
  ];
  if (Object.keys(raw).some((key) => !keys.includes(key)))
    error('invalid_creation', '创作信息包含不支持的字段。');
  const kind = raw.kind;
  if (!KINDS.includes(kind) || (!legacy && kind === 'video' && type !== 'bundle'))
    error('invalid_creation', '请选择短篇、长篇、文章或剧本。');
  if (type !== 'bundle' && (['short', 'long'].includes(kind) ? type !== 'novel' : type !== kind))
    error('creation_type_mismatch', '创作方式与作品类型不一致。');
  const result = { kind };
  if (raw.videoFormat !== undefined) {
    const valid = (kind === 'video' && raw.videoFormat === 'short-film') ||
      (kind === 'script' && raw.videoFormat === 'comic');
    if (!valid) error('invalid_creation', '视频制作类型与创作方式不一致。');
    result.videoFormat = raw.videoFormat;
  }
  for (const [key, label, max] of [
    ['premise', '故事前提', 20000],
    ['genre', '题材', 200],
    ['theme', '主题锚定', 300]
  ]) {
    const value = raw[key] ?? '';
    if (typeof value !== 'string' || value.includes('\0') || value.length > max)
      error('invalid_creation', `${label}格式不正确或超出 ${max} 字。`);
    result[key] = value.trim();
  }
  if (['short', 'long'].includes(kind)) {
    for (const [key, label] of [
      ['premise', '故事前提'],
      ['genre', '题材'],
      ['theme', '主题锚定']
    ])
      if (!result[key]) error('creation_incomplete', `请填写${label}。`);
    const min = kind === 'short' ? 1000 : 20000,
      max = kind === 'short' ? 100000 : 20000000;
    if (!Number.isSafeInteger(raw.targetWords) || raw.targetWords < min || raw.targetWords > max)
      error('invalid_creation', `目标字数应为 ${min} 至 ${max} 的整数。`);
    const volumes = kind === 'short' ? 1 : raw.targetVolumes;
    if (!Number.isSafeInteger(volumes) || volumes < 1 || volumes > 1000)
      error('invalid_creation', '目标卷数应为 1 至 1000 的整数。');
    result.targetWords = raw.targetWords;
    result.targetVolumes = volumes;
  }
  Object.assign(result, normalizeCreationLength(raw));
  return result;
}
function normalizeSource(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) error('invalid_source', '改编来源格式无效。');
  if (
    !['novel', 'article', 'script'].includes(raw.document) ||
    typeof raw.content !== 'string' ||
    !raw.content.trim() ||
    raw.content.length > 2000000 ||
    raw.content.includes('\0')
  )
    error('invalid_source', '来源必须包含有效的小说、文章或剧本文本。');
  if (typeof raw.title !== 'string' || raw.title.length > 300 || raw.title.includes('\0'))
    error('invalid_source', '来源标题格式无效。');
  if (raw.hash !== digest(raw.content)) error('source_integrity', '来源快照与哈希不一致。');
  if (!['project', 'import'].includes(raw.mode)) error('invalid_source', '来源方式无效。');
  if (
    raw.mode === 'project' &&
    (typeof raw.projectId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(raw.projectId) ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision < 1)
  )
    error('invalid_source', '来源作品标识或版本无效。');
  const source = {
    mode: raw.mode,
    document: raw.document,
    title: raw.title,
    content: raw.content,
    hash: raw.hash,
    boundAt: typeof raw.boundAt === 'string' ? raw.boundAt.slice(0, 100) : ''
  };
  if (raw.mode === 'project') {
    source.projectId = raw.projectId;
    source.revision = raw.revision;
  }
  if (raw.detached === true) source.detached = true;
  if (raw.dependencyHash !== undefined) {
    if (typeof raw.dependencyHash !== 'string' || !/^[a-f0-9]{64}$/.test(raw.dependencyHash))
      error('invalid_source', '来源链指纹格式无效。');
    source.dependencyHash = raw.dependencyHash;
  }
  return source;
}
// Freeze derivation identity separately from document bytes. An upstream script
// can retain its wording while being rebound to different source material.
function lineageHash(p, lookup) {
  const chain = [],
    visited = new Set();
  while (p?.sourceInput) {
    if (visited.has(p.id) || visited.size > 64) {
      chain.push({ invalid: 'cycle-or-depth' });
      break;
    }
    visited.add(p.id);
    const s = p.sourceInput;
    chain.push({
      mode: s.mode,
      document: s.document,
      hash: s.hash,
      projectId: s.mode === 'project' ? s.projectId : null,
      detached: !!s.detached
    });
    if (s.mode !== 'project' || s.detached || s.projectId === p.id) break;
    p = lookup?.(s.projectId);
    if (!p) chain.push({ missing: s.projectId });
  }
  return digest(JSON.stringify(chain));
}
function sourceState(p, lookup, visited = new Set()) {
  const source = p.sourceInput;
  if (!source) return { status: 'missing' };
  if (source.mode === 'import' || source.detached)
    return {
      status: 'snapshot',
      document: source.document,
      title: source.title,
      hash: source.hash
    };
  if (visited.size > 64) return { status: 'changed', reason: '来源链过长，请导入明确的原文快照。' };
  if (visited.has(p.id)) return { status: 'changed', reason: '来源出现循环依赖，请重新选择来源。' };
  visited.add(p.id);
  const current = source.projectId === p.id ? p : lookup?.(source.projectId);
  const content = current?.documents?.[source.document];
  if (typeof content !== 'string')
    return {
      status: 'changed',
      document: source.document,
      projectId: source.projectId,
      reason: '来源作品已不可用；请重新选择来源或明确导入文本。'
    };
  const currentHash = digest(content);
  if (current !== p && current.sourceInput) {
    const upstream = sourceState(current, lookup, visited);
    if (upstream.status === 'changed')
      return {
        status: 'changed',
        document: source.document,
        projectId: source.projectId,
        hash: source.hash,
        currentHash,
        dependencyHash: digest(JSON.stringify(upstream)),
        reason: '上游作品的改编来源已变化；请先核对上游作品，再重新绑定。'
      };
  }
  if (current !== p) {
    const dependencyHash = lineageHash(current, lookup);
    if (
      (source.dependencyHash && source.dependencyHash !== dependencyHash) ||
      (!source.dependencyHash && current.sourceInput)
    )
      return {
        status: 'changed',
        document: source.document,
        projectId: source.projectId,
        hash: source.hash,
        currentHash,
        dependencyHash,
        reason: '上游作品的原文关联已变更或尚未核验来源链；请核对后重新绑定，旧产物保留待复核。'
      };
  }
  return {
    status: currentHash === source.hash ? 'current' : 'changed',
    document: source.document,
    projectId: source.projectId,
    hash: source.hash,
    currentHash,
    reason:
      currentHash !== source.hash ? '来源正文已修改；请核对并重新绑定来源，旧产物保留待复核。' : ''
  };
}
function guard(p, target, lookup) {
  const creation = p.creation,
    source = sourceState(p, lookup),
    docs = p.documents;
  if (target === 'novel' && creation && !['short', 'long'].includes(creation.kind))
    return '请先从小说创作新建短篇或长篇作品；文章、剧本与视频项目不能跳过小说创作设置。';
  if (creation?.kind === 'long' && target === 'volumeOutline' && !docs.outline?.trim())
    return '请先完成故事总纲，再规划分卷。';
  if (creation?.kind === 'long' && target === 'chapterOutline' && !docs.volumeOutline?.trim())
    return '请先完成当前卷规划，再展开章节细纲。';
  if (target === 'novel' && creation && ['short', 'long'].includes(creation.kind)) {
    if (!docs.outline?.trim()) return '请先完成故事大纲，再创作小说正文。';
    if (creation.kind === 'long' && !docs.volumeOutline?.trim())
      return '请先完成分卷规划，再创作长篇正文。';
    if (creation.kind === 'long' && !docs.chapterOutline?.trim())
      return '请先完成当前章节细纲，再创作长篇正文。';
  }
  const downstream = [
    'script',
    'storyboard',
    'shots',
    'prompts',
    'voice',
    'edit',
    'video',
    'assets'
  ];
  if (!downstream.includes(target)) return '';
  if (source.status === 'changed') return source.reason;
  // A video assembled from registered local media can be edited without inventing
  // a screenplay. Adapted projects still pass the source-change check above.
  if (
    target === 'edit' &&
    (creation?.kind === 'video' || p.type === 'video') &&
    (p.assets || []).some((a) => ['image', 'video'].includes(a.type))
  )
    return '';
  const hasStory = !!(
    docs.novel?.trim() ||
    docs.article?.trim() ||
    (p.sourceInput && ['novel', 'article'].includes(p.sourceInput.document))
  );
  const hasScript = !!(docs.script?.trim() || p.sourceInput?.document === 'script');
  if (
    target === 'script' &&
    !hasStory &&
    !(hasScript && (!creation || creation.kind === 'video' || creation.kind === 'script'))
  )
    return '请先写好或导入小说、文章，再进入剧本创作。';
  if (['storyboard', 'shots', 'prompts', 'voice', 'edit', 'video'].includes(target) && !hasScript)
    return '请先完成剧本，或导入已有剧本，再进入分镜与镜头提示词。';
  return '';
}
function workflow(p, lookup) {
  const kind =
    p.creation?.kind ??
    (p.type === 'novel' ? 'unselected' : p.type === 'bundle' ? 'mixed' : p.type);
  const sequences = {
    short: ['foundation', 'research', 'dissection', 'topic', 'outline', 'novel', 'review'],
    long: [
      'foundation',
      'research',
      'dissection',
      'topic',
      'outline',
      'volumeOutline',
      'chapterOutline',
      'novel',
      'review'
    ],
    article: ['foundation', 'research', 'dissection', 'topic', 'outline', 'article', 'review'],
    script: [
      ...(p.documents.script?.trim() && !p.sourceInput ? [] : ['source']),
      'script',
      'storyboard',
      'prompts',
      'assets',
      'review'
    ],
    video: ['source', 'storyboard', 'prompts', 'assets', 'review'],
    unselected: ['setup', 'outline', 'novel', 'review'],
    mixed: ['foundation', 'novel', 'article', 'script', 'storyboard', 'review']
  };
  const labels = {
    setup: '选择短篇或长篇',
    foundation: '创作定位',
    research: '扫榜与证据',
    dissection: '对标拆解',
    topic: '主题设计',
    outline: '故事大纲',
    volumeOutline: '分卷规划',
    chapterOutline: '章节细纲',
    novel: '小说正文',
    article: '文章正文',
    source: '选择或导入原文',
    script: '剧本创作',
    storyboard: '图文拉片',
    prompts: '镜头提示词',
    assets: '正式资产',
    voice: '配音与音乐',
    edit: '剪辑与合成',
    review: '质检与讨论',
    publish: '交付准备'
  };
  const source = sourceState(p, lookup);
  const steps = (sequences[kind] ?? sequences.mixed).map((key) => {
    const reason = guard(p, key, lookup);
    return {
      key,
      title: key === 'source' && kind === 'video' ? '选择或导入剧本' : labels[key],
      enabled: !reason,
      reason,
      status:
        key === 'source'
          ? source.status === 'missing'
            ? 'pending'
            : source.status === 'changed'
              ? 'stale'
              : 'complete'
          : key === 'setup'
            ? 'pending'
            : (p.stages[key]?.status ?? 'pending')
    };
  });
  return {
    projectId: p.id,
    kind,
    legacy: !p.creation,
    notice: !p.creation ? '旧版作品资料保留；可补充创作方式，新的分镜步骤仍需对应剧本。' : '',
    source,
    steps,
    nextStep: steps.find((s) => s.enabled && s.status !== 'complete')?.key ?? 'review'
  };
}
module.exports = {
  normalizeCreation,
  normalizeSource,
  sourceState,
  lineageHash,
  guard,
  workflow,
  digest
};
