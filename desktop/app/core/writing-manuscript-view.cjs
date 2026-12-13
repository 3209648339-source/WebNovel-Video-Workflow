'use strict';
const { createHash } = require('node:crypto');
const { isIndonesian } = require('./writing-market.cjs');
const { runtimeMetrics } = require('./writing-validation.cjs');
const hash = (s) => createHash('sha256').update(s).digest('hex');
function chapterBody(chapters, kind, input = {}) {
  const indonesian = kind === 'long' && !!input.longformVersion && isIndonesian(input);
  return chapters
    .map((c) =>
      kind === 'article'
        ? c.text
        : `${indonesian ? 'Bab ' + c.number + ' — ' : '第' + c.number + '章 '}${String(c.title || '').replace(indonesian ? /^Bab\s+\d+(?:\s*[—:.-])?\s*/i : /^第[一二三四五六七八九十\d]+章\s*/, '')}\n\n${c.text}`
    )
    .join('\n\n');
}
function intact(a) {
  return (
    !!a &&
    typeof a.content === 'string' &&
    a.sha256 === hash(a.content) &&
    !a.interrupted &&
    !a.incomplete &&
    !['provider_interrupted_response', 'interrupted_response'].includes(a.kind)
  );
}
function currentSources(a, chapters, kind) {
  if (!intact(a) || !chapters.length) return false;
  if (Array.isArray(a.sourceChapters))
    return (
      a.sourceChapters.length === chapters.length &&
      a.sourceChapters.every(
        (c, i) =>
          c.number === chapters[i].number &&
          c.sha256 === chapters[i].sha256 &&
          hash(chapters[i].text) === c.sha256
      )
    );
  // Legacy artifacts did not persist source hashes; compare complete chapter text,
  // rather than treating a matching excerpt as a current manuscript.
  if (kind === 'article')
    return a.content.replace(/^# [^\n]+\n+/, '').trim() === chapters[0].text.trim();
  const chunks = a.content
    .split(/(?=^(?:第\d+章|Bab\s+\d+)\s)/im)
    .filter((s) => /^(?:第\d+章|Bab\s+\d+)\s/i.test(s));
  return (
    chunks.length === chapters.length &&
    chunks.every(
      (s, i) =>
        Number(
          s
            .match(/^(?:第(\d+)章|Bab\s+(\d+))/i)
            .slice(1)
            .find(Boolean)
        ) === chapters[i].number &&
        s
          .slice(s.indexOf('\n'))
          .replace(/\s*全文完\s*$/, '')
          .trim() === chapters[i].text.trim()
    )
  );
}
function manuscriptView(run, artifacts, part = 'body') {
  if (!['first_half', 'second_half', 'body', 'full'].includes(part))
    throw Object.assign(new Error('请选择前半、后半、正文或完整成稿。'), {
      code: 'WRITING_MANUSCRIPT_PART'
    });
  const chapters = (run.chapters || []).filter(
      (c) => typeof c.text === 'string' && c.sha256 === hash(c.text)
    ),
    kind = run.input?.kind;
  // Never silently skip a damaged chapter and display the rest as a full draft.
  if (chapters.length !== (run.chapters || []).length) return empty(part);
  const valid = artifacts.filter(intact),
    last = (step) => valid.findLast((a) => a.stepId === step),
    boundary = run.approvedFirstHalf?.chapters?.length || 0;
  const front = chapters.slice(0, boundary),
    locked =
      boundary > 0 &&
      run.approvedFirstHalf.chapters.every(
        (s, i) => front[i]?.number === s.number && front[i]?.sha256 === s.sha256
      ),
    rear = locked ? chapters.slice(boundary) : [];
  let first =
    run.awaitingApproval?.type === 'first_half'
      ? valid.find((a) => a.id === run.awaitingApproval.artifactId)
      : valid.find((a) => a.id === run.approvedFirstHalf?.artifactId) || last('first_half');
  const firstChapters = first
    ? chapters.slice(0, first.generatedChapterCount || boundary || chapters.length)
    : [];
  if (
    !first ||
    first.stepId !== 'first_half' ||
    first.kind !== 'partial_manuscript' ||
    !currentSources(first, firstChapters, kind)
  )
    first = null;
  const delivery = valid.find((a) => a.id === run.deliveryArtifactId),
    full =
      delivery &&
      delivery.stepId === 'delivery' &&
      ['manuscript', 'chapter', 'article'].includes(delivery.kind) &&
      run.status === 'ready_for_user' &&
      delivery.adoptable === true &&
      run.quality?.artifactSha256 === delivery.sha256 &&
      currentSources(delivery, chapters, kind) &&
      (kind !== 'long' ||
        !run.input.longformVersion ||
        delivery.content === chapterBody(chapters, kind, run.input))
        ? delivery
        : null;
  const second = last('second_half'),
    secondCurrent = rear.length && second && currentSources(second, rear, kind) ? second : null;
  const parts = {
    first_half: { available: !!first },
    second_half: { available: rear.length > 0 },
    body: { available: chapters.length > 0 },
    full: { available: !!full }
  };
  let content = '',
    artifact,
    modelReviewed = false,
    complete = false;
  if (part === 'first_half' && first) {
    content = first.content;
    artifact = first;
    modelReviewed = first.modelReviewed === true;
  }
  if (part === 'second_half' && rear.length) {
    content = secondCurrent?.content || chapterBody(rear, kind, run.input);
    artifact = secondCurrent;
    modelReviewed = !!secondCurrent?.modelReviewed || !!full;
    complete = !!secondCurrent || !!full;
  }
  if (part === 'body' && chapters.length) {
    content = chapterBody(chapters, kind, run.input);
    const q = run.quality;
    modelReviewed =
      (!!full && (!q?.shortReview || full.modelReviewed === true)) ||
      (q?.reviewedSha256 === hash(content) &&
        q.modelReviewPassed === true &&
        q.reviewInProgress !== true &&
        q.requiresCurrentReview !== true &&
        q.userRevisionPending !== true);
    complete = !!full;
  }
  if (part === 'full' && full) {
    content = full.content;
    artifact = full;
    modelReviewed = full.modelReviewed === true;
    complete = true;
  }
  const metrics = content
    ? {
        ...runtimeMetrics(content, run.input),
        countUnit: isIndonesian(run.input) ? 'words' : 'characters',
        sourceSha256: hash(content),
        scope: part
      }
    : null;
  // This is a count of the current saved material, not a new candidate or a pass.
  // Never borrow a stale delivery or packaging that the run has invalidated.
  let savedMetrics = null;
  if (
    kind === 'short' &&
    chapters.length &&
    !run.refreshPackaging &&
    typeof run.packaging?.title === 'string' &&
    run.packaging.title.trim() &&
    typeof run.packaging?.guide === 'string' &&
    run.packaging.guide.trim()
  ) {
    const prefix =
      run.packaging.prefix === undefined
        ? `# ${run.packaging.title}\n\n${run.packaging.guide}\n\n.....`
        : run.packaging.prefix;
    if (typeof prefix === 'string' && runtimeMetrics(prefix, run.input).introCharacters > 0) {
      const saved = prefix + '\n\n' + chapterBody(chapters, kind, run.input) + '\n\n全文完';
      savedMetrics = {
        ...runtimeMetrics(saved, run.input),
        countUnit: isIndonesian(run.input) ? 'words' : 'characters',
        sourceSha256: hash(saved),
        scope: 'saved_body_and_intro',
        packagingReviewPending: !full
      };
    }
  }
  return {
    part,
    title:
      part === 'first_half'
        ? '前半正文'
        : part === 'second_half'
          ? '后半正文'
          : part === 'full'
            ? '完整成稿'
            : '已保存正文',
    content,
    sha256: content ? hash(content) : null,
    available: !!content,
    complete,
    modelReviewed,
    adoptable: part === 'full' && !!full,
    artifactId: artifact?.id || null,
    parts,
    metrics,
    savedMetrics
  };
}
function empty(part) {
  return {
    part,
    title: '正文',
    content: '',
    sha256: null,
    available: false,
    complete: false,
    modelReviewed: false,
    adoptable: false,
    artifactId: null,
    parts: Object.fromEntries(
      ['first_half', 'second_half', 'body', 'full'].map((p) => [p, { available: false }])
    )
  };
}
function issueSummary(run, artifacts) {
  // Only the most recent current-version review is presented as unresolved.
  // Historic comments stay in details and cannot become new issues by themselves.
  if (!['needs_review', 'failed', 'interrupted'].includes(run.status))
    return { items: [], unresolved: 0, total: 0 };
  const plan = !!run.pendingPlanValidation,
    allowed = plan
      ? [
          'plan_issue_dispositions',
          'plan_review_summary',
          'plan_editor_report',
          'plan_editor_final_report'
        ]
      : ['issue_dispositions', 'review_summary', 'editor_report', 'editor_final_report'];
  let currentSha = plan
    ? artifacts.find((a) => a.id === run.pendingPlanValidation.artifactId)?.sha256
    : run.quality?.reviewedSha256;
  const selected = artifacts.filter(
    (a) =>
      allowed.includes(a.stepId) &&
      (!currentSha || a.reviewedSha256 === currentSha || a.sourceSha256 === currentSha)
  );
  const items = [];
  let disposition = false;
  for (const a of selected.toReversed()) {
    let v;
    try {
      v = JSON.parse(a.content);
    } catch {
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (currentSha && v.artifactSha256 && v.artifactSha256 !== currentSha) continue;
    const resolved = v.dispositions || v.policy || v;
    const list = Array.isArray(resolved.blocking)
      ? resolved.blocking
      : Array.isArray(v.issues)
        ? v.issues
        : [];
    if (Array.isArray(resolved.blocking)) disposition = true;
    for (const i of list)
      if (
        i &&
        typeof i === 'object' &&
        typeof i.quote === 'string' &&
        typeof i.reason === 'string' &&
        !items.some((x) => x.quote === i.quote && x.reason === i.reason)
      )
        items.push({
          severity: i.severity,
          location: i.location,
          quote: i.quote,
          reason: i.reason,
          suggestion: i.suggestion
        });
    if (disposition || items.length) break;
  }
  return { items, unresolved: items.length, total: items.length };
}
module.exports = { chapterBody, manuscriptView, issueSummary };
