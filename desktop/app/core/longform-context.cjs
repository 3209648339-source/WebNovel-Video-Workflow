'use strict';

// Source-addressed context planning only. This module never summarizes prose,
// calls a model, approves a gate, or claims a literary/cross-chunk review passed.
const { createHash } = require('node:crypto');
const { estimateTokens, resolveBudget } = require('./context-budget.cjs');
const GLOBAL = Object.freeze([
  'project_brief',
  'market_evidence',
  'outline_preflight',
  'world',
  'characters',
  'proposal'
]);
const SCHEMA = 'shengjiang.longform-context.v1';
const corpora = new WeakMap();
const sha = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const clone = (value) => structuredClone(value);
function fail(code, message, details) {
  throw Object.assign(new Error(message), {
    code,
    category: 'context',
    ...(details ? { details } : {})
  });
}
function integer(value, min = 1) {
  return Number.isSafeInteger(value) && value >= min;
}
function sourceError(message) {
  fail('LONGFORM_CONTEXT_SOURCE_CHANGED', message);
}

function liveGateRoots(run) {
  const lf = run?.longform;
  if (!lf || !lf.gates) fail('LONGFORM_CONTEXT_ARGUMENT', '缺少长篇阶段状态。');
  const n = lf.nextChapter || run.chapters.length + 1,
    v = lf.currentVolume;
  const keys = [
    ...GLOBAL,
    `volume:${v}`,
    `story_blocks:${v}`,
    ...(lf.window ? [`outline:${v}:${lf.window.start}`] : []),
    ...(lf.batch ? [`execution_batch:${v}:${lf.batch.start}`] : []),
    `execution_card:${v}:${n}`
  ];
  return keys.filter((key) => lf.gates[key]?.status === 'approved');
}

function selectGateMaterials({ run, readArtifact, rootKeys } = {}) {
  if (typeof readArtifact !== 'function' || !run?.longform?.gates)
    fail('LONGFORM_CONTEXT_ARGUMENT', '阶段材料读取参数不完整。');
  const gates = run.longform.gates,
    roots = rootKeys ?? liveGateRoots(run),
    inputSha256 = sha(run.input),
    materials = {},
    visiting = new Set(),
    visited = new Set();
  if (!Array.isArray(roots) || roots.some((key) => typeof key !== 'string'))
    fail('LONGFORM_CONTEXT_ARGUMENT', '依赖根必须是明确阶段标识。');
  function visit(key) {
    if (visiting.has(key)) fail('LONGFORM_CONTEXT_DEPENDENCY', '阶段材料依赖循环。');
    if (visited.has(key)) return;
    if (['__proto__', 'constructor', 'prototype'].includes(key))
      fail('LONGFORM_CONTEXT_DEPENDENCY', '非法阶段材料标识。');
    const g = Object.hasOwn(gates, key) ? gates[key] : null;
    if (!g || g.status !== 'approved' || g.key !== key)
      fail('LONGFORM_CONTEXT_DEPENDENCY', '阶段依赖缺失或未确认：' + key);
    if (
      !g.binding ||
      !Array.isArray(g.binding.parents) ||
      sha(g.binding) !== g.bindingSha256 ||
      g.binding.inputSha256 !== inputSha256
    )
      sourceError('阶段依赖版本或用户合同变化：' + key);
    const a = readArtifact(g.artifactId);
    if (
      !a ||
      a.id !== g.artifactId ||
      typeof a.content !== 'string' ||
      a.sha256 !== g.sha256 ||
      sha(a.content) !== g.sha256
    )
      sourceError('阶段工件与来源SHA不一致：' + key);
    visiting.add(key);
    for (const parent of g.binding.parents) {
      if (!parent || typeof parent.key !== 'string' || gates[parent.key]?.sha256 !== parent.sha256)
        sourceError('阶段上游来源变化：' + key);
      visit(parent.key);
    }
    visiting.delete(key);
    visited.add(key);
    materials[key] = { artifactId: g.artifactId, sha256: g.sha256, content: a.content };
  }
  for (const key of roots) visit(key);
  const selected = Object.keys(materials),
    manifest = {
      schema: SCHEMA,
      rootKeys: [...roots],
      sources: selected.map((key) => ({
        key,
        artifactId: materials[key].artifactId,
        sha256: materials[key].sha256
      })),
      excludedApprovedGateCount:
        Object.values(gates).filter((g) => g.status === 'approved').length - selected.length,
      selection: 'explicit_parent_dependency_closure',
      lossySummary: false
    };
  manifest.sha256 = sha(manifest);
  return { materials, manifest };
}

function paragraphRanges(text) {
  // Every UTF-16 unit, including paragraph separators, belongs to exactly one
  // range. No arbitrary character truncation or sentence fragments are used.
  const result = [];
  let start = 0;
  for (const m of text.matchAll(/\r?\n[\t ]*\r?\n+/g)) {
    const end = m.index + m[0].length;
    if (text.slice(start, end).trim()) {
      result.push({ start, end });
      start = end;
    }
  }
  if (start < text.length) {
    if (!text.slice(start).trim() && result.length) result[result.length - 1].end = text.length;
    else result.push({ start, end: text.length });
  }
  return result;
}

function buildChapterCorpus(chapters) {
  if (!Array.isArray(chapters)) fail('LONGFORM_CONTEXT_ARGUMENT', '章节来源必须是数组。');
  const sources = [],
    byNumber = new Map(),
    prefixes = new Map();
  let prefix = sha([]),
    bytes = 0,
    last = 0;
  for (const chapter of chapters) {
    if (
      !integer(chapter?.number) ||
      chapter.number <= last ||
      typeof chapter.text !== 'string' ||
      !chapter.text.trim() ||
      sha(chapter.text) !== chapter.sha256
    )
      sourceError('章节编号、实际正文或来源SHA不一致。');
    if (last && chapter.number !== last + 1) sourceError('章节来源不连续，不能声明完整覆盖。');
    const source = Object.freeze({
      number: chapter.number,
      text: chapter.text,
      sha256: chapter.sha256,
      artifactId: chapter.artifactId || null
    });
    prefixes.set(chapter.number, prefix);
    prefix = sha({ previous: prefix, number: source.number, sha256: source.sha256 });
    sources.push(source);
    byNumber.set(source.number, { source, paragraphs: paragraphRanges(source.text) });
    bytes += Buffer.byteLength(source.text);
    last = chapter.number;
  }
  prefixes.set(last + 1, prefix);
  const corpus = Object.freeze({
    schema: SCHEMA,
    chapterCount: sources.length,
    firstChapter: sources[0]?.number || 1,
    lastChapter: last,
    sourceBytes: bytes,
    sha256: prefix
  });
  corpora.set(corpus, { sources, byNumber, prefixes });
  return corpus;
}
function dataFor(corpus) {
  const data = corpora.get(corpus);
  if (!data) fail('LONGFORM_CONTEXT_ARGUMENT', '请使用本模块校验后创建的章节来源集。');
  return data;
}
function sourceChapters(
  corpus,
  { startChapter = corpus.firstChapter, endChapter = corpus.lastChapter } = {}
) {
  return dataFor(corpus).sources.filter((c) => c.number >= startChapter && c.number <= endChapter);
}
function assertCorpusCurrent(corpus, chapters) {
  const data = dataFor(corpus);
  if (
    !Array.isArray(chapters) ||
    chapters.length !== data.sources.length ||
    chapters.some(
      (c, i) =>
        c.number !== data.sources[i].number ||
        c.sha256 !== data.sources[i].sha256 ||
        sha(c.text) !== c.sha256
    )
  )
    sourceError('章节来源已改版，不能复用旧上下文或覆盖清单。');
  return true;
}
function chapterDependencyBinding(corpus, chapterNumber, contract = {}) {
  const data = dataFor(corpus),
    prefix = data.prefixes.get(chapterNumber);
  if (!prefix) fail('LONGFORM_CONTEXT_ARGUMENT', '目标章号不在连续来源范围内。');
  return {
    schema: SCHEMA,
    chapterNumber,
    previousSourcePrefixSha256: prefix,
    contractSha256: sha(contract)
  };
}

function retrieveParagraphs({
  corpus,
  references = [],
  terms = [],
  beforeChapter = Infinity
} = {}) {
  const data = dataFor(corpus);
  if (
    !Array.isArray(references) ||
    !Array.isArray(terms) ||
    terms.some((t) => typeof t !== 'string' || !t.trim())
  )
    fail('LONGFORM_CONTEXT_ARGUMENT', '原段检索条件无效。');
  const found = new Map(),
    add = (entry, range, reason) => {
      const key = entry.source.number + ':' + range.start + ':' + range.end;
      if (found.has(key)) {
        found.get(key).reasons.push(reason);
        return;
      }
      found.set(key, {
        chapter: entry.source.number,
        sourceSha256: entry.source.sha256,
        start: range.start,
        end: range.end,
        coordinate: 'utf16',
        quote: entry.source.text.slice(range.start, range.end),
        reasons: [reason]
      });
    };
  for (const ref of references) {
    const entry = data.byNumber.get(ref?.chapter);
    if (!entry || ref.chapter >= beforeChapter || entry.source.sha256 !== ref.sourceSha256)
      sourceError('远因原段引用的章节或来源SHA已失效。');
    if (
      !integer(ref.start, 0) ||
      !integer(ref.end) ||
      ref.end <= ref.start ||
      ref.end > entry.source.text.length
    )
      fail('LONGFORM_CONTEXT_REFERENCE', '原段坐标超出真实来源范围。');
    for (const range of entry.paragraphs)
      if (range.start < ref.end && range.end > ref.start)
        add(entry, range, 'explicit_source_reference');
  }
  for (const entry of data.byNumber.values())
    if (entry.source.number < beforeChapter)
      for (const range of entry.paragraphs) {
        const text = entry.source.text.slice(range.start, range.end);
        for (const term of terms)
          if (text.includes(term)) add(entry, range, 'literal_match:' + term);
      }
  return {
    schema: SCHEMA,
    sourceCorpusSha256: corpus.sha256,
    paragraphs: [...found.values()].sort((a, b) => a.chapter - b.chapter || a.start - b.start),
    coverageClaim: 'actual_source_paragraphs_only_not_complete_semantic_dependencies',
    completeSemanticDependencies: false,
    lossySummary: false
  };
}

function contextMeasure(context, provider = {}, budgetOptions = {}) {
  const budget = resolveBudget(provider, budgetOptions),
    reserve = budgetOptions.contextOverheadTokens ?? 2048;
  if (!integer(reserve, 0) || reserve >= budget.inputLimitTokens)
    fail('LONGFORM_CONTEXT_BUDGET', '上下文规则预留无效。');
  const json = JSON.stringify(context),
    estimatedTokens = estimateTokens(json) + reserve;
  return {
    bytes: Buffer.byteLength(json),
    characters: json.length,
    estimatedTokens,
    budget,
    reservedOutsideContextTokens: reserve,
    withinBudget: estimatedTokens <= budget.inputLimitTokens,
    estimateMethod: 'conservative_estimate_not_provider_tokenizer',
    finalWireBudgetRequired: true
  };
}

function chapterContext({
  corpus,
  chapterNumber,
  dependencyRefs = [],
  queryTerms = [],
  nearbyCount = 2,
  baseContext = {},
  provider = {},
  budgetOptions = {}
} = {}) {
  const data = dataFor(corpus);
  if (!integer(nearbyCount, 0)) fail('LONGFORM_CONTEXT_ARGUMENT', '近邻章数无效。');
  const binding = chapterDependencyBinding(corpus, chapterNumber),
    prior = data.sources.filter((c) => c.number < chapterNumber),
    nearby = prior.slice(Math.max(0, prior.length - nearbyCount)),
    retrieved = retrieveParagraphs({
      corpus,
      references: dependencyRefs,
      terms: queryTerms,
      beforeChapter: chapterNumber
    });
  // Search misses are not proof of irrelevance. Retain all earlier source text
  // until an independently checked semantic-dependency protocol is integrated.
  const context = {
    ...baseContext,
    previousChapters: prior.map((c) => ({ number: c.number, text: c.text, sha256: c.sha256 }))
  };
  const measurement = contextMeasure(context, provider, budgetOptions);
  const manifest = {
    ...binding,
    nearbyChapterNumbers: nearby.map((c) => c.number),
    retrievedSourceRanges: retrieved.paragraphs.map(({ quote, ...ref }) => ref),
    historyPolicy: 'full_original_history_or_explicit_stop',
    fullPriorTextIncluded: measurement.withinBudget,
    completeSemanticDependencies: false,
    noSearchMatchMeansIrrelevant: false,
    lossySummary: false
  };
  if (!measurement.withinBudget)
    return {
      action: 'needs_split',
      context: null,
      manifest,
      measurement,
      error: {
        code: 'LONGFORM_CONTEXT_NEEDS_SPLIT',
        message: '完整前文超出本次预算；近邻与关键词原段不能证明远因完整，未删前文或以摘要继续。'
      },
      retrieval: retrieved
    };
  return { action: 'ready', context, manifest, measurement, retrieval: retrieved };
}

function planFullCoverageReview({
  corpus,
  baseContext = {},
  provider = {},
  budgetOptions = {},
  startChapter,
  endChapter,
  maxSegmentsPerChunk = Number.MAX_SAFE_INTEGER
} = {}) {
  const data = dataFor(corpus),
    start = startChapter ?? corpus.firstChapter,
    end = endChapter ?? corpus.lastChapter;
  if (
    !integer(start) ||
    !integer(end) ||
    start > end ||
    !data.byNumber.has(start) ||
    !data.byNumber.has(end) ||
    !integer(maxSegmentsPerChunk)
  )
    fail('LONGFORM_CONTEXT_ARGUMENT', '全覆盖审读范围或块段数无效。');
  const selected = data.sources.filter((c) => c.number >= start && c.number <= end),
    sourceBindings = selected.map((c) => ({
      chapter: c.number,
      sha256: c.sha256,
      characters: c.text.length
    }));
  const binding = {
    schema: SCHEMA,
    startChapter: start,
    endChapter: end,
    maxSegmentsPerChunk,
    sourceBindings,
    baseContextSha256: sha(baseContext),
    budget: resolveBudget(provider, budgetOptions),
    contextOverheadTokens: budgetOptions.contextOverheadTokens ?? 2048
  };
  const chunks = [];
  let pending = [],
    pendingTokens = 0;
  const emptyMeasure = contextMeasure(
    { ...baseContext, sourceSegments: [] },
    provider,
    budgetOptions
  );
  const failure = (reason, source) => ({
    action: 'needs_split',
    error: { code: 'LONGFORM_CONTEXT_NEEDS_SPLIT', message: reason },
    blockingSource: source || null,
    fullOriginalCoveragePlanned: false,
    sourceBindings,
    budget: emptyMeasure.budget
  });
  if (!emptyMeasure.withinBudget) return failure('必读合同和规则自身已超窗，不能靠拆正文解决。');
  function flush() {
    if (!pending.length) return;
    const context = { ...baseContext, sourceSegments: pending },
      measurement = contextMeasure(context, provider, budgetOptions);
    if (!measurement.withinBudget)
      fail('LONGFORM_CONTEXT_BUDGET', '分块实际序列化预算校验失败，未提供超限请求。');
    chunks.push({ id: 'chunk-' + (chunks.length + 1), segments: pending, measurement });
    pending = [];
    pendingTokens = 0;
  }
  for (const source of selected)
    for (const range of data.byNumber.get(source.number).paragraphs) {
      const segment = {
        chapter: source.number,
        sourceSha256: source.sha256,
        start: range.start,
        end: range.end,
        coordinate: 'utf16',
        text: source.text.slice(range.start, range.end)
      };
      const standalone = contextMeasure(
        { ...baseContext, sourceSegments: [segment] },
        provider,
        budgetOptions
      );
      if (!standalone.withinBudget)
        return failure('单个完整原段已超窗；未把段落截成残句，须更大窗口或明确新的分段授权。', {
          chapter: source.number,
          sourceSha256: source.sha256,
          ...range
        });
      // Conservative cheap packing; final JSON is measured again at every flush.
      const cost = estimateTokens(segment) + 8;
      if (
        pending.length &&
        (pending.length >= maxSegmentsPerChunk ||
          emptyMeasure.estimatedTokens + pendingTokens + cost >
            emptyMeasure.budget.inputLimitTokens)
      )
        flush();
      pending.push(segment);
      pendingTokens += cost;
    }
  flush();
  const rangeManifest = chunks.map((c) => ({
    id: c.id,
    segments: c.segments.map(({ text, ...segment }) => ({ ...segment, textSha256: sha(text) }))
  }));
  const planSha256 = sha({ ...binding, chunks: rangeManifest });
  return {
    action: 'planned',
    schema: SCHEMA,
    binding,
    planSha256,
    chunks,
    coverage: {
      fullOriginalCoveragePlanned: true,
      originalChapterCount: selected.length,
      originalCharacters: selected.reduce((n, c) => n + c.text.length, 0),
      originalBytes: selected.reduce((n, c) => n + Buffer.byteLength(c.text), 0),
      lossySummary: false,
      semanticReviewCompleted: false,
      crossChunkCausalityReviewCompleted: false,
      mayClaimWholeBookReview: false
    },
    nextAction:
      'Run and validate every chunk, then separately review cross-chunk continuity and unresolved remote dependencies. Planning alone is never a review pass.'
  };
}

function verifyCoverageReceipts({ plan, corpus, receipts = [], readArtifact } = {}) {
  const data = dataFor(corpus);
  if (plan?.action !== 'planned' || typeof readArtifact !== 'function' || !Array.isArray(receipts))
    fail('LONGFORM_CONTEXT_COVERAGE', '覆盖核验缺少完整计划或实际响应读取入口。');
  const manifest = plan.chunks.map((c) => ({
    id: c.id,
    segments: c.segments.map(({ text, ...segment }) => ({ ...segment, textSha256: sha(text) }))
  }));
  if (sha({ ...plan.binding, chunks: manifest }) !== plan.planSha256)
    sourceError('分块审读计划已改版。');
  if (
    plan.binding.sourceBindings.length !==
      plan.binding.endChapter - plan.binding.startChapter + 1 ||
    plan.binding.sourceBindings.some((c, i) => c.chapter !== plan.binding.startChapter + i)
  )
    fail('LONGFORM_CONTEXT_COVERAGE', '全覆盖计划的章节范围缺漏或重复。');
  const covered = new Map();
  for (const source of plan.binding.sourceBindings) {
    const actual = data.byNumber.get(source.chapter)?.source;
    if (!actual || actual.sha256 !== source.sha256 || actual.text.length !== source.characters)
      sourceError('全覆盖审读中的章节已经改版。');
    covered.set(source.chapter, []);
  }
  for (const chunk of plan.chunks)
    for (const segment of chunk.segments) {
      const c = data.byNumber.get(segment.chapter)?.source;
      if (
        !c ||
        !covered.has(segment.chapter) ||
        c.sha256 !== segment.sourceSha256 ||
        c.text.slice(segment.start, segment.end) !== segment.text
      )
        sourceError('分块内容不再匹配真实原段。');
      covered.get(segment.chapter).push([segment.start, segment.end]);
    }
  for (const [chapter, ranges] of covered) {
    ranges.sort((a, b) => a[0] - b[0]);
    let offset = 0;
    for (const [start, end] of ranges) {
      if (start !== offset || end <= start)
        fail('LONGFORM_CONTEXT_COVERAGE', '全覆盖计划有缺漏或重复原段。');
      offset = end;
    }
    if (offset !== data.byNumber.get(chapter).source.text.length)
      fail('LONGFORM_CONTEXT_COVERAGE', '全覆盖计划未包含章节末尾。');
  }
  const seen = new Set(),
    completed = [];
  for (const receipt of receipts) {
    const chunk = plan.chunks.find((c) => c.id === receipt.chunkId);
    if (!chunk || seen.has(receipt.chunkId) || receipt.planSha256 !== plan.planSha256)
      fail('LONGFORM_CONTEXT_COVERAGE', '分块回执重复、越界或来自旧计划。');
    seen.add(receipt.chunkId);
    const a = readArtifact(receipt.artifactId),
      sourceBindings = manifest.find((c) => c.id === receipt.chunkId).segments;
    if (
      !a ||
      a.id !== receipt.artifactId ||
      a.sha256 !== receipt.artifactSha256 ||
      sha(a.content) !== a.sha256 ||
      !a.providerId ||
      !a.model ||
      a.contextPlanSha256 !== plan.planSha256 ||
      a.contextChunkId !== chunk.id ||
      a.contextSourceBindingsSha256 !== sha(sourceBindings)
    )
      fail('LONGFORM_CONTEXT_COVERAGE', '缺少同版完整原段的实际模型响应证据。');
    completed.push(chunk.id);
  }
  return {
    complete: completed.length === plan.chunks.length,
    completedChunkIds: completed,
    missingChunkIds: plan.chunks.filter((c) => !seen.has(c.id)).map((c) => c.id),
    semanticReviewCompleted: false,
    crossChunkCausalityReviewCompleted: false,
    mayClaimWholeBookReview: false,
    note: 'Only actual source delivery and response coverage verified; content quality, issue resolution and cross-chunk reasoning still require review.'
  };
}

function requireFullContextFit({
  context,
  provider = {},
  budgetOptions = {},
  corpus,
  startChapter,
  endChapter
} = {}) {
  const measurement = contextMeasure(context, provider, budgetOptions);
  if (measurement.withinBudget) return { context, measurement };
  let plan;
  if (corpus && corpus.chapterCount)
    plan = planFullCoverageReview({ corpus, provider, budgetOptions, startChapter, endChapter });
  fail(
    'LONGFORM_CONTEXT_NEEDS_SPLIT',
    '本轮必读完整材料超过上下文预算，已停止；请使用更大窗口或完成带来源SHA的分块审读及跨块核验，不能把摘要当全文。',
    {
      measurement,
      coveragePlan: plan
        ? {
            action: plan.action,
            planSha256: plan.planSha256 || null,
            chunks: plan.chunks?.length || 0,
            coverage: plan.coverage || null,
            error: plan.error || null
          }
        : null
    }
  );
}

function compactLongformContext({
  run,
  context,
  readArtifact,
  provider = {},
  budgetOptions = {}
} = {}) {
  if (!context || typeof context !== 'object' || Array.isArray(context))
    fail('LONGFORM_CONTEXT_ARGUMENT', '长篇上下文必须是对象。');
  const selected = selectGateMaterials({ run, readArtifact });
  // Never rewrite an already frozen review input. The caller should select the
  // material closure before computing its reviewer context hash.
  const bound = typeof context.contextSha256 === 'string',
    projected = bound
      ? context
      : {
          ...context,
          ...(context.longform
            ? { longform: { ...context.longform, materials: selected.materials } }
            : {})
        };
  const fit = requireFullContextFit({ context: projected, provider, budgetOptions });
  return {
    context: fit.context,
    manifest: {
      ...selected.manifest,
      reviewBindingPreserved: bound,
      allOriginalProsePreserved: true,
      lossySummary: false
    },
    measurement: fit.measurement
  };
}

module.exports = {
  SCHEMA,
  liveGateRoots,
  selectGateMaterials,
  buildChapterCorpus,
  sourceChapters,
  assertCorpusCurrent,
  chapterDependencyBinding,
  retrieveParagraphs,
  chapterContext,
  contextMeasure,
  planFullCoverageReview,
  verifyCoverageReceipts,
  requireFullContextFit,
  compactLongformContext
};
