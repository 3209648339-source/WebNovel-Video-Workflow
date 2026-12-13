'use strict';
// Adapter for the software-owned longform workflow. Reports are never prose.
const { createHash } = require('node:crypto');
const C = require('./longform-context.cjs');
const { runCoverageReview } = require('./longform-context-review.cjs');
const { compileChapterDependencies } = require('./longform-context-compile.cjs');
const { selectWritingSkills } = require('./writing-craft.cjs');
const { scoringPolicy } = require('./writing-score-policy.cjs');
const { estimateTokens } = require('./context-budget.cjs');
const SCHEMA = 'shengjiang.longform-source-coverage-bundle.v1';
const sha = (v) =>
  createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v))
    .digest('hex');
const clone = (v) => structuredClone(v);
function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}
function providerFor(s, seat) {
  return s.assistant?.provider?.(seat.providerId) || {};
}
function bindingFor(r, seat) {
  return {
    seat: seat.seat,
    providerId: seat.providerId,
    model: seat.model,
    providerFingerprint: r.providerFingerprints?.[seat.providerId] || null,
    guideSha256: r.guides?.sha256 || null,
    skillsVersion: r.skills?.version || null
  };
}
function contextSizing(s, r, context, stage = 'volume_review_chunk', seat = r.editors[0]) {
  const provider = providerFor(s, seat),
    selected = r.skills ? selectWritingSkills(r.skills, stage) : null;
  // Include the real guide/skill/input overhead, plus framing/score protocol. The
  // ordinary model method still checks the final projected complete request.
  const framing = {
    input: r.input,
    guide: r.guides?.content || '',
    references: selected?.references || [],
    promptReserve: 'x'.repeat(6000)
  };
  const sizingContext = stage.startsWith('volume_review_')
    ? { ...context, reviewBinding: { schema: 'shengjiang.longform-coverage-review.v1' } }
    : context;
  const exact = s.measureLongformRequest?.(r, seat, stage, 'x'.repeat(6000), sizingContext);
  const overhead = Number.isFinite(exact?.estimatedTokens)
    ? Math.max(2048, exact.estimatedTokens - estimateTokens(JSON.stringify(sizingContext)))
    : estimateTokens(JSON.stringify(framing)) + 4096;
  return { provider, budgetOptions: { contextOverheadTokens: overhead } };
}
function needsCoverage(s, r, context, stage = 'volume_review', prompt = '', seats = r.editors) {
  if (!s.assistant?.provider) return false;
  if (typeof s.measureLongformRequest === 'function')
    return seats.some(
      (seat) => !s.measureLongformRequest(r, seat, stage, prompt, context).withinBudget
    );
  return seats.some((seat) => {
    const { provider, budgetOptions } = contextSizing(
      s,
      r,
      context.longform ? { longform: context.longform } : {},
      stage,
      seat
    );
    return !C.contextMeasure(context, provider, budgetOptions).withinBudget;
  });
}
function artifactChecked(s, r, id, expectedSha) {
  const a = s.artifact(r, id);
  if (a.sha256 !== expectedSha || sha(a.content) !== expectedSha)
    fail('LONGFORM_REVIEW_ARTIFACT_CHANGED', '原文覆盖回执工件不一致。');
  return a;
}
function observedInvalidResponse(s, r, checkpoint) {
  const ref = checkpoint?.lastInvalidResponse;
  if (!ref) return [];
  const a = artifactChecked(s, r, ref.artifactId, ref.artifactSha256);
  let v;
  try {
    v = JSON.parse(
      a.content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  } catch {
    return [{ kind: 'unreadable_partial_review', artifactId: a.id, sha256: a.sha256 }];
  }
  return ['issues', 'sourceRequests', 'remoteRequests']
    .filter((key) => v[key] !== undefined && (!Array.isArray(v[key]) || v[key].length))
    .map((key) => ({ kind: 'unvalidated_' + key, artifactId: a.id, sha256: a.sha256 }));
}
function partialOpen(partial) {
  const issues = new Map(),
    decisions = new Map();
  for (const item of Object.values(partial || {})) {
    for (const issue of item.result.issues || [])
      if (issue.blocking || ['P0', 'P1'].includes(issue.priority)) issues.set(issue.id, issue);
    if (item.phase === 'resolution') decisions.set(item.result.issueId, item.result);
  }
  return [...issues.values()].filter(
    (issue) => decisions.get(issue.id)?.decision !== 'not_an_issue'
  );
}
function sourceSnapshot(r, focus) {
  return r.chapters.map((c) => ({
    number: c.number,
    text: focus?.number === c.number ? focus.text : c.text,
    sha256: focus?.number === c.number ? focus.sha256 : c.sha256
  }));
}
async function sourceCoverage(
  s,
  r,
  { baseContext, startChapter, endChapter, scope = 'volume', focusChapter = null, signal }
) {
  const liveSnapshotSha256 = sha(sourceSnapshot(r, null)),
    sources = sourceSnapshot(r, focusChapter),
    corpus = C.buildChapterCorpus(sources),
    sourceBindings = sources.map(({ number, sha256 }) => ({ number, sha256 }));
  const binding = {
    scope,
    startChapter,
    endChapter,
    focusChapter: focusChapter && { number: focusChapter.number, sha256: focusChapter.sha256 },
    sourceCorpusSha256: corpus.sha256,
    baseContextSha256: sha(baseContext),
    editors: r.editors.map((seat) => bindingFor(r, seat))
  };
  const key = sha(binding);
  r.longform.sourceCoverage ||= {};
  const cache = (r.longform.sourceCoverage[key] ||= { binding, bindingSha256: key, seats: {} });
  if (sha(cache.binding) !== key)
    fail('LONGFORM_REVIEW_SOURCE_CHANGED', '原文覆盖记录绑定已改变。');
  const assertSourcesCurrent = () => {
    if (
      sha(sourceSnapshot(r, null)) !== liveSnapshotSha256 ||
      sha(r.editors.map((seat) => bindingFor(r, seat))) !== sha(binding.editors)
    )
      fail('LONGFORM_REVIEW_SOURCE_CHANGED', '分块审读期间章节或编辑配置变化。');
  };
  const reports = [],
    unavailable = [],
    unresolved = [];
  for (const seat of r.editors) {
    const id = String(seat.seat),
      state = (cache.seats[id] ||= { partial: {}, checkpoint: null });
    try {
      const { provider, budgetOptions } = contextSizing(
        s,
        r,
        baseContext,
        'volume_review_chunk',
        seat
      );
      const result = await runCoverageReview({
        corpus,
        baseContext,
        provider,
        budgetOptions,
        startChapter,
        endChapter,
        scope,
        focusChapter,
        reviewerBinding: bindingFor(r, seat),
        checkpoint: state.checkpoint,
        signal,
        saveCheckpoint: async (checkpoint) => {
          state.checkpoint = checkpoint;
          s.write(r);
        },
        readArtifact: (id) => s.artifact(r, id),
        assertSourcesCurrent,
        onValidatedResult: async (item) => {
          state.partial[item.id] = {
            phase: item.phase,
            result: item.result,
            receipt: item.receipt
          };
          s.write(r);
        },
        ask: ({ stage, prompt, context, signal }) => s.ask(r, stage, prompt, context, signal, seat)
      });
      const reportId = state.reportArtifactId,
        reportSha = sha(result.report);
      let a;
      if (reportId && state.reportSha256 === reportSha)
        a = artifactChecked(s, r, reportId, reportSha);
      else {
        a = s.add(
          r,
          'longform_coverage_report',
          '原文逐块审读报告 · ' + seat.seat,
          JSON.stringify(result.report),
          {
            providerId: seat.providerId,
            model: seat.model,
            seat: seat.seat,
            scope,
            sourceCorpusSha256: corpus.sha256,
            modelOnly: true,
            authorApproved: false
          }
        );
        state.reportArtifactId = a.id;
        state.reportSha256 = a.sha256;
        s.write(r);
      }
      reports.push({
        seat: seat.seat,
        binding: bindingFor(r, seat),
        artifactId: a.id,
        sha256: a.sha256,
        report: result.report,
        modelContext: result.modelContext
      });
      unresolved.push(...result.report.unresolved.map((issue) => ({ ...issue, seat: seat.seat })));
    } catch (error) {
      if (
        signal?.aborted ||
        [
          'WRITING_CANCELLED',
          'LONGFORM_REVIEW_SOURCE_CHANGED',
          'LONGFORM_REVIEW_ARTIFACT_CHANGED',
          'LONGFORM_CONTEXT_CORPUS_CHANGED',
          'LONGFORM_CONTEXT_SOURCE_CHANGED'
        ].includes(error.code)
      )
        throw error;
      const details = {
        seat: seat.seat,
        providerId: seat.providerId,
        model: seat.model,
        code: error.code || 'UNKNOWN',
        message: s.assistant?.redact
          ? s.assistant.redact(String(error.message))
          : String(error.message),
        validVote: false
      };
      const a = s.add(
        r,
        'longform_coverage_error',
        '该席原文审读未完成，不计票',
        JSON.stringify(details),
        { ...details, authorApproved: false }
      );
      unavailable.push({ ...details, errorArtifactId: a.id, errorArtifactSha256: a.sha256 });
      state.error = details;
      unresolved.push(
        ...partialOpen(state.partial).map((issue) => ({ ...issue, seat: seat.seat })),
        ...observedInvalidResponse(s, r, state.checkpoint).map((issue) => ({
          ...issue,
          seat: seat.seat
        }))
      );
      s.write(r);
    }
  }
  assertSourcesCurrent();
  const eligible = reports
    .filter((item) => item.report.status === 'complete')
    .map((item) => item.seat);
  const bundle = {
    schema: SCHEMA,
    binding,
    sourceBindings,
    eligibleSeatIds: eligible,
    reports: reports.map(({ report, modelContext, ...ref }) => ref),
    unavailable,
    unresolved,
    modelOnly: true,
    authorApproved: false
  };
  const a = s.add(
    r,
    'longform_coverage_bundle',
    '同版原文覆盖与各席独立证据',
    JSON.stringify(bundle),
    { scope, sourceCorpusSha256: corpus.sha256, modelOnly: true, authorApproved: false }
  );
  const reference = {
    artifactId: a.id,
    sha256: a.sha256,
    scope,
    sourceCorpusSha256: corpus.sha256,
    startChapter,
    endChapter,
    focusChapter: binding.focusChapter
  };
  cache.bundle = reference;
  s.write(r);
  if (unresolved.length)
    fail(
      'LONGFORM_REVIEW_UNRESOLVED',
      '真实分块审读仍有实质问题或待核原文；已保留全部席位证据，不能用多数票覆盖。',
      { reference, unresolved }
    );
  if (eligible.length < scoringPolicy(r.editors.length).requiredPasses)
    fail(
      'LONGFORM_REVIEW_INCOMPLETE',
      '实际完成全原文审读的编辑不足本轮票门；完成块和故障已保存，可恢复。',
      { reference, unavailable }
    );
  return {
    reference,
    bundle,
    reports,
    modelContext: {
      sourceCoverage: {
        reference,
        eligibleSeatIds: eligible,
        unavailable,
        reports: reports.map((item) => ({ seat: item.seat, ...item.modelContext })),
        readingBoundary:
          'Each eligible editor independently read every original segment and the actual boundaries. This context contains their source-bound synthesis, not a claim of a new one-shot reading.'
      }
    }
  };
}
function assertCoverageBundle(s, r, reference, { focusChapter = null } = {}) {
  if (!reference || typeof reference.artifactId !== 'string')
    fail('LONGFORM_REVIEW_COVERAGE', '缺少完整原文覆盖证据。');
  const a = artifactChecked(s, r, reference.artifactId, reference.sha256),
    bundle = JSON.parse(a.content);
  if (
    bundle.schema !== SCHEMA ||
    bundle.binding.scope !== reference.scope ||
    bundle.binding.sourceCorpusSha256 !== reference.sourceCorpusSha256 ||
    bundle.binding.startChapter !== reference.startChapter ||
    bundle.binding.endChapter !== reference.endChapter ||
    sha(bundle.binding.focusChapter) !== sha(reference.focusChapter || null) ||
    sha(bundle.binding.editors) !== sha(r.editors.map((seat) => bindingFor(r, seat)))
  )
    fail('LONGFORM_REVIEW_SOURCE_CHANGED', '原文覆盖配置或范围不符。');
  const current = sourceSnapshot(r, focusChapter).map(({ number, sha256: sourceSha, text }) => {
    if (sha(text) !== sourceSha) fail('LONGFORM_REVIEW_SOURCE_CHANGED', '章节实际字节改变。');
    return { number, sha256: sourceSha };
  });
  if (sha(current) !== sha(bundle.sourceBindings))
    fail('LONGFORM_REVIEW_SOURCE_CHANGED', '覆盖证据对应的章节版本已变化。');
  const reports = bundle.reports.map((ref) => {
    const report = JSON.parse(artifactChecked(s, r, ref.artifactId, ref.sha256).content);
    if (
      report.binding.sourceCorpusSha256 !== reference.sourceCorpusSha256 ||
      report.binding.scope !== reference.scope ||
      report.binding.focusChapterSha256 !== (reference.focusChapter?.sha256 || null) ||
      sha(report.receiptManifest) !== report.manifestSha256 ||
      report.binding.reviewerBindingSha256 !== sha(ref.binding) ||
      report.status !== 'complete'
    )
      fail('LONGFORM_REVIEW_COVERAGE', '某席没有完整同版原文回执。');
    for (const receipt of report.receiptManifest.receipts) {
      const item = artifactChecked(s, r, receipt.artifactId, receipt.artifactSha256);
      if (item.providerId !== ref.binding.providerId || item.model !== ref.binding.model)
        fail('LONGFORM_REVIEW_COVERAGE', '覆盖回执不是对应独立编辑的实际响应。');
    }
    return { ...ref, report };
  });
  for (const item of reports) {
    const evidence = item.report.chapterEvidence,
      selected = r.chapters.filter(
        (c) => c.number >= reference.startChapter && c.number <= reference.endChapter
      );
    if (
      !Array.isArray(evidence) ||
      selected.some(
        (c) =>
          !evidence.some(
            (e) =>
              e.chapter === c.number &&
              e.sourceSha256 === c.sha256 &&
              typeof e.quote === 'string' &&
              c.text.includes(e.quote)
          )
      )
    )
      fail('LONGFORM_REVIEW_COVERAGE', '某席缺少每章同版真实引文。');
  }
  const eligible = reports.map((item) => item.seat);
  if (
    new Set(eligible).size !== eligible.length ||
    reports.some(
      (item) => !r.editors.some((seat) => sha(bindingFor(r, seat)) === sha(item.binding))
    )
  )
    fail('LONGFORM_REVIEW_COVERAGE', '覆盖证据席位重复或不属于当前配置。');
  if (
    bundle.unresolved.length ||
    eligible.length < scoringPolicy(r.editors.length).requiredPasses ||
    sha(eligible) !== sha(bundle.eligibleSeatIds)
  )
    fail('LONGFORM_REVIEW_COVERAGE', '完整原文覆盖仍未达到本轮票门。');
  return { ...bundle, reports };
}
async function prepareVolumeCoverage(s, r, options) {
  return sourceCoverage(s, r, { ...options, scope: 'volume' });
}
async function chapterWritingContext(
  s,
  r,
  chapterNumber,
  baseContext,
  signal,
  { stage = 'execution_card', prompt = '', requestExtras = {}, forceCompile = false } = {}
) {
  const previousChapters = r.chapters
      .filter((c) => c.number < chapterNumber)
      .map((c) => ({ number: c.number, text: c.text, sha256: c.sha256 })),
    full = { ...baseContext, previousChapters };
  const old = r.longform.chapterDependencies?.[chapterNumber];
  if (
    !forceCompile &&
    !needsCoverage(s, r, { ...full, ...requestExtras }, stage, prompt, [r.editors[0]])
  )
    return { context: full, compiled: false };
  const corpus = C.buildChapterCorpus(previousChapters),
    chapterPlan = r.outline[chapterNumber - 1],
    seat = r.editors[0],
    binding = {
      sourceCorpusSha256: corpus.sha256,
      chapterPlanSha256: sha(chapterPlan),
      baseContextSha256: sha(baseContext),
      reviewer: bindingFor(r, seat)
    },
    key = sha(binding);
  r.longform.chapterDependencies ||= {};
  let state = r.longform.chapterDependencies[chapterNumber];
  if (state && state.bindingSha256 !== key) {
    r.longform.chapterDependencyHistory ||= [];
    r.longform.chapterDependencyHistory.push({ chapter: chapterNumber, ...state });
    state = null;
  }
  state ||= r.longform.chapterDependencies[chapterNumber] = {
    binding,
    bindingSha256: key,
    checkpoint: null
  };
  const { provider, budgetOptions } = contextSizing(
    s,
    r,
    baseContext,
    'longform_context_compile',
    seat
  );
  const result = await compileChapterDependencies({
    corpus,
    chapterNumber,
    chapterPlan,
    baseContext,
    provider,
    budgetOptions,
    reviewerBinding: bindingFor(r, seat),
    checkpoint: state.checkpoint,
    signal,
    assertModelContextFits: async (context) => {
      if (needsCoverage(s, r, { ...context, ...requestExtras }, stage, prompt, [r.editors[0]]))
        fail(
          'LONGFORM_CONTEXT_NEEDS_SPLIT',
          '本章所需完整历史原段与实际请求仍超过当前模型窗口；已保留选材回执，未删原文。'
        );
    },
    saveCheckpoint: async (checkpoint) => {
      state.checkpoint = checkpoint;
      s.write(r);
    },
    readArtifact: (id) => s.artifact(r, id),
    assertSourcesCurrent: () => {
      if (
        sha(
          r.chapters
            .filter((c) => c.number < chapterNumber)
            .map((c) => ({ number: c.number, text: c.text, sha256: c.sha256 }))
        ) !== sha(previousChapters) ||
        sha(r.outline[chapterNumber - 1]) !== binding.chapterPlanSha256
      )
        fail('LONGFORM_COMPILE_SOURCE_CHANGED', '本章准备期间前文或章纲变化。');
    },
    ask: ({ stage, prompt, context, signal }) => s.ask(r, stage, prompt, context, signal, seat)
  });
  const a = s.add(
    r,
    'longform_dependency_manifest',
    '本章全历史选材实际回执',
    JSON.stringify(result.coverageManifest),
    {
      chapter: chapterNumber,
      sourceCorpusSha256: corpus.sha256,
      modelOnly: true,
      authorApproved: false
    }
  );
  state.manifestArtifactId = a.id;
  state.manifestSha256 = a.sha256;
  s.write(r);
  if (result.action !== 'ready')
    fail(
      'LONGFORM_COMPILE_UNRESOLVED',
      '全历史原段准备仍有章纲与事实冲突，已停在当前实时准备前，未改已确认规划。',
      { unresolved: result.unresolved }
    );
  return {
    context: result.modelContext,
    compiled: true,
    reference: { artifactId: a.id, sha256: a.sha256 },
    binding
  };
}
async function chapterReviewContext(
  s,
  r,
  chapterNumber,
  body,
  editorialContext,
  signal,
  { requestContext = {}, prompt = '', stage = 'review' } = {}
) {
  const { previousChapters: ignored, sourceCoverage: ignoredCoverage, ...base } = editorialContext,
    previousChapters = r.chapters
      .filter((c) => c.number < chapterNumber)
      .map((c) => ({ number: c.number, text: c.text, sha256: c.sha256 })),
    full = { ...base, previousChapters };
  if (
    !previousChapters.length ||
    !needsCoverage(
      s,
      r,
      { ...requestContext, ...full, body, sourceCoverage: undefined },
      stage,
      prompt
    )
  )
    return { context: full, coverage: null };
  const coverage = await sourceCoverage(s, r, {
    baseContext: base,
    startChapter: previousChapters[0].number,
    endChapter: previousChapters.at(-1).number,
    scope: 'chapter_history',
    focusChapter: { number: chapterNumber, text: body, sha256: sha(body) },
    signal
  });
  return {
    context: { ...base, previousChapters: previousChapters.slice(-2), ...coverage.modelContext },
    coverage: coverage.reference
  };
}
module.exports = {
  SCHEMA,
  contextSizing,
  needsCoverage,
  prepareVolumeCoverage,
  assertCoverageBundle,
  chapterWritingContext,
  chapterReviewContext
};
