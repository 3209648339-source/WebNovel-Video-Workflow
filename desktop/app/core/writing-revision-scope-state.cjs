'use strict';
// A scope disposition records an unresolved observation. It is not a literary
// verdict, a vote, permission to edit, or evidence that an issue was fixed.
const { createHash } = require('node:crypto');
const { chapterBody } = require('./writing-manuscript-view.cjs');
const SCHEMA = 'shengjiang.revision-authorization-pending.v1';
const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const copy = (value) => structuredClone(value);
function sourceIdentity(run) {
  if (run.guides?.content !== undefined && hash(run.guides.content) !== run.guides.sha256)
    throw Object.assign(new Error('冻结指南的实际内容与来源 SHA 不一致，未恢复。'), {
      code: 'WRITING_GUIDE_CHANGED'
    });
  const chapters = (run.chapters || []).map((c) => {
    if (typeof c.text !== 'string' || hash(c.text) !== c.sha256)
      throw Object.assign(new Error('当前章节字节与来源 SHA 不一致，未按旧授权继续。'), {
        code: 'WRITING_DOCUMENT_CHANGED'
      });
    return { number: c.number, title: c.title, sha256: c.sha256 };
  });
  const lockedPackaging = (run.revisionScope?.lockedPackaging || []).map((field) => ({
    field,
    present: Object.hasOwn(run.packaging || {}, field),
    sha256: hash({ value: run.packaging?.[field] })
  }));
  return {
    projectId: run.projectId,
    runId: run.id,
    chapters,
    scopeSha256: hash(run.revisionScope || null),
    inputSha256: hash(run.input),
    guideSha256: run.guides?.sha256 || null,
    skillsVersion: run.skills?.version || null,
    editorsSha256: hash(run.editors || []),
    lockedPackaging
  };
}
function issueQuotes(issue, reports) {
  const quotes = [issue.quote];
  for (const report of reports || []) {
    if (report.seat !== issue.seat) continue;
    const reader = report.readerReview || {};
    for (const note of [
      reader.firstResistance,
      ...(reader.checks || []),
      ...(reader.historyResponses || [])
    ]) {
      if (note && String(note.issueId) === String(issue.issueId))
        quotes.push(note.quote, ...(note.relatedQuotes || []));
    }
  }
  return [...new Set(quotes.filter((q) => typeof q === 'string' && q.trim()))];
}
function exactRanges(body, text) {
  const ranges = [];
  if (typeof text !== 'string' || !text.length) return ranges;
  for (let start = body.indexOf(text); start >= 0; start = body.indexOf(text, start + 1))
    ranges.push({ start, end: start + text.length });
  return ranges;
}
const overlap = (a, b) => a.start < b.end && b.start < a.end;
function currentRanges(run, body, packaging) {
  const chapters = run.chapters.flatMap((c) => {
    const block = chapterBody([c], run.input.kind, run.input),
      blocks = exactRanges(body, block),
      ranges = blocks.length ? blocks : exactRanges(body, c.text);
    return ranges.map((range) => ({
      ...range,
      chapter: c.number,
      sourceSha256: c.sha256,
      includesHeading: blocks.length > 0
    }));
  });
  const fields = [];
  if (packaging && run.packaging) {
    const p = run.packaging,
      prefix =
        run.input.kind === 'article'
          ? `# ${p.title}\n\n`
          : p.prefix || `# ${p.title}\n\n${p.guide}\n\n.....`;
    if (body.startsWith(prefix))
      for (const field of ['title', 'guide'])
        for (const range of exactRanges(prefix, p[field]).filter((s) =>
          field === 'title' ? s.start === 2 : s.start >= `# ${p.title}\n`.length
        ))
          fields.push({
            ...range,
            packagingField: field,
            sourceSha256: hash(p[field]),
            locked: (run.revisionScope.lockedPackaging || []).includes(field)
          });
  }
  return { chapters, fields };
}
function classify({
  run,
  body,
  issues = [],
  reports = [],
  packaging = false,
  chapterNumber = null,
  scopeNumbers = null
}) {
  if (!run.revisionScope) return null;
  sourceIdentity(run);
  const allowed = run.revisionScope.chapters.filter(
    (n) => (!chapterNumber || n === chapterNumber) && (!scopeNumbers || scopeNumbers.includes(n))
  );
  const sources = currentRanges(run, body, packaging);
  const dispositions = [];
  for (const issue of issues) {
    const bindings = [];
    for (const quote of issueQuotes(issue, reports)) {
      const quoteRanges = exactRanges(body, quote);
      if (!quoteRanges.length) continue; // Historical quotes are never current anchors.
      const matches = sources.chapters
          .filter((s) => quoteRanges.some((q) => overlap(q, s)))
          .map((s) => ({ ...s, quoteSha256: hash(quote) })),
        fields = sources.fields.filter((s) => quoteRanges.some((q) => overlap(q, s)));
      if (matches.length)
        bindings.push({
          quote,
          quoteRanges,
          matches,
          ambiguous:
            quoteRanges.length > 1 || new Set(matches.map((m) => m.chapter)).size < matches.length
        });
      for (const field of fields) bindings.push({ quote, quoteRanges, ...field });
      // A current heading/separator that cannot be tied to a saved source is not
      // permission to edit. Keep it pending rather than trusting model location.
      if (!matches.length && !fields.length)
        bindings.push({ quote, quoteRanges, matches: [], unmapped: true });
    }
    const outside = bindings.some(
      (b) => b.unmapped || b.locked || b.matches?.some((m) => !allowed.includes(m.chapter))
    );
    if (outside)
      dispositions.push({
        issue: copy(issue),
        disposition: bindings.some((b) => b.unmapped)
          ? 'source_location_unmapped'
          : bindings.some((b) => b.ambiguous)
            ? 'source_location_ambiguous'
            : 'outside_frozen_scope',
        bindings,
        substantiveIssueResolved: false
      });
  }
  const noEditableBody = !allowed.length && !packaging;
  return dispositions.length || noEditableBody
    ? {
        reason: noEditableBody ? 'reviewed_body_read_only' : 'outside_frozen_scope',
        allowedChapters: allowed,
        dispositions
      }
    : null;
}
function create({ run, body, targetKey, contextSha256, summary, classification }) {
  const identity = sourceIdentity(run);
  return {
    schema: SCHEMA,
    status: 'awaiting_authorization',
    identity,
    identitySha256: hash(identity),
    targetKey,
    reviewedSha256: hash(body),
    contextSha256,
    reviewSummaryArtifactId: summary.id,
    reviewSummaryArtifactSha256: summary.sha256,
    ...copy(classification),
    savedChapterCount: run.chapters.length,
    packagingPending: !!run.refreshPackaging,
    ordinaryResumeAllowed: false,
    modelReviewPassed: false,
    authorApproved: false,
    createdAt: new Date().toISOString()
  };
}
function verify(service, run) {
  const state = run.revisionAuthorizationPending;
  if (!state) return null;
  const a = service.artifact(run, state.artifactId);
  if (state.schema !== SCHEMA || a.sha256 !== state.artifactSha256 || hash(a.content) !== a.sha256)
    throw Object.assign(new Error('待处理范围证据与原工件不一致，未恢复。'), {
      code: 'WRITING_REVISION_SCOPE_STATE'
    });
  const saved = JSON.parse(a.content);
  const { artifactId, artifactSha256, ...pendingContent } = state;
  if (
    saved.schema !== SCHEMA ||
    hash(pendingContent) !== hash(saved) ||
    saved.identitySha256 !== hash(saved.identity) ||
    saved.identity.projectId !== run.projectId ||
    saved.identity.runId !== run.id ||
    saved.identitySha256 !== state.identitySha256
  )
    throw Object.assign(new Error('待处理范围来源绑定无效，未恢复。'), {
      code: 'WRITING_REVISION_SCOPE_STATE'
    });
  const summary = service.artifact(run, saved.reviewSummaryArtifactId);
  if (
    summary.sha256 !== saved.reviewSummaryArtifactSha256 ||
    hash(summary.content) !== summary.sha256 ||
    summary.reviewedSha256 !== saved.reviewedSha256 ||
    summary.contextSha256 !== saved.contextSha256
  )
    throw Object.assign(new Error('待处理意见的同版审读来源失配，未恢复。'), {
      code: 'WRITING_REVISION_SCOPE_STATE'
    });
  return { state, saved, current: hash(sourceIdentity(run)) === saved.identitySha256 };
}
function publicState(run) {
  const s = run.revisionAuthorizationPending;
  if (!s) return null;
  return {
    schema: s.schema,
    status: s.status,
    reason: s.reason,
    artifactId: s.artifactId,
    artifactSha256: s.artifactSha256,
    allowedChapters: s.allowedChapters,
    issueCount: s.dispositions?.length || 0,
    issues: (s.dispositions || []).map((d) => ({
      threadId: d.issue.threadId,
      issueId: d.issue.issueId,
      seat: d.issue.seat,
      severity: d.issue.severity,
      reason: d.issue.reason || d.issue.note || '',
      quote: d.issue.quote || '',
      disposition: d.disposition,
      chapters: [...new Set(d.bindings.flatMap((b) => (b.matches || []).map((m) => m.chapter)))],
      resolved: false
    })),
    savedChapterCount: run.chapters?.length ?? s.savedChapterCount,
    packagingPending: !!run.refreshPackaging,
    ordinaryResumeAllowed: false,
    modelReviewPassed: false
  };
}
function recordRepair(
  run,
  { targetKey, bodySha256, resultBodySha256, contextSha256, summary, editorialContext }
) {
  const { chapters, ...identity } = sourceIdentity(run),
    key = hash({
      targetKey,
      identity,
      editorialContext,
      providerFingerprints: run.providerFingerprints || null
    });
  run.reviewRepairHistory ||= {};
  const state =
    run.reviewRepairHistory[targetKey]?.key === key
      ? run.reviewRepairHistory[targetKey]
      : { key, versions: [] };
  if (!state.versions.some((v) => v.bodySha256 === bodySha256))
    state.versions.push({
      bodySha256,
      contextSha256,
      summaryArtifactId: summary.id,
      summaryArtifactSha256: summary.sha256
    });
  state.lastResultBodySha256 = resultBodySha256;
  run.reviewRepairHistory[targetKey] = state;
  return state.versions.find((v) => v.bodySha256 === resultBodySha256) || null;
}
module.exports = { SCHEMA, sourceIdentity, classify, create, verify, publicState, recordRepair };
