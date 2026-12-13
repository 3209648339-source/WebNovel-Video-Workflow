'use strict';
// Historical objections are non-voting evidence. A precise patch only proves
// which bytes changed; a current full model report/discussion must still give
// an explicit reason and actual current evidence to dispose of an old issue.
const { sha256 } = require('./writing-validation.cjs');
const {
  collectBlockingFeedback,
  feedbackSignature,
  mergeBlockingFeedback
} = require('./writing-feedback-decisions.cjs');
const clone = (value) => JSON.parse(JSON.stringify(value));
function observedReport(raw, identity, artifactId) {
  if (typeof raw === 'string')
    raw = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const validId = (id) =>
    (typeof id === 'string' && id.trim() && !id.includes('\0')) || Number.isSafeInteger(id);
  const notes = (items, field) =>
    Array.isArray(items)
      ? items
          .map((n, index) => {
            const fallback = 'invalid-observation-' + field + '-' + (index + 1);
            if (typeof n === 'string' && n.trim())
              return n.includes('\0') ? { id: fallback, note: n } : n;
            if (n && typeof n === 'object' && !Array.isArray(n))
              return Object.hasOwn(n, 'id') && !validId(n.id) ? { ...n, id: fallback } : n;
            return null;
          })
          .filter((n) => n !== null)
      : [];
  return {
    ...identity,
    artifactId,
    issues: notes(raw.issues, 'issues'),
    advisories: notes(raw.advisories, 'advisories'),
    ...(Number.isSafeInteger(raw.proofreading?.unresolved) && raw.proofreading.unresolved >= 0
      ? { proofreading: raw.proofreading }
      : {})
  };
}
function invalidReportThreads(a) {
  try {
    const report = observedReport(
      a.content,
      { ...(a.reviewer || a), artifactSha256: a.reviewedSha256, contextSha256: a.contextSha256 },
      a.id
    );
    if (!report) return [];
    return collectBlockingFeedback([report]).map((t) => ({
      ...t,
      sourceReports: origins(t, [report], () => a),
      invalidReportObservation: true
    }));
  } catch {
    return [];
  }
}
function origins(thread, reports, artifact) {
  const refs = [...(thread.sourceReports || [])];
  for (const report of reports) {
    const notes = collectBlockingFeedback([report]);
    if (!notes.some((t) => feedbackSignature(t) === feedbackSignature(thread))) continue;
    const a = artifact(report.artifactId),
      identity = a.reviewer || a;
    refs.push({
      reportArtifactId: a.id,
      reportSha256: a.sha256,
      artifactSha256: report.artifactSha256,
      contextSha256: report.contextSha256,
      seat: identity.seat,
      providerId: identity.providerId,
      model: identity.model,
      reviewTarget: a.reviewTarget === 'plan' ? 'plan' : 'body',
      planType: a.planType || null
    });
  }
  return [...new Map(refs.map((r) => [r.reportArtifactId, r])).values()];
}
function verifyThreads(threads, artifact) {
  try {
    return threads.every(
      (thread) =>
        Array.isArray(thread.sourceReports) &&
        thread.sourceReports.length > 0 &&
        thread.sourceReports.some((ref) => {
          const a = artifact(ref.reportArtifactId),
            identity = a.reviewer || a;
          if (
            sha256(a.content) !== a.sha256 ||
            a.sha256 !== ref.reportSha256 ||
            a.reviewedSha256 !== ref.artifactSha256 ||
            a.contextSha256 !== ref.contextSha256 ||
            identity.seat !== ref.seat ||
            identity.providerId !== ref.providerId ||
            identity.model !== ref.model
          )
            return false;
          const raw = observedReport(a.content, { seat: ref.seat }, a.id);
          return collectBlockingFeedback([raw]).some(
            (t) => feedbackSignature(t) === feedbackSignature(thread)
          );
        })
    );
  } catch {
    return false;
  }
}
function stateFromQuality(
  previous,
  quality,
  reports,
  artifact,
  { targetKey, artifactSha256, contextSha256 }
) {
  const issues = quality.pendingSubstantiveFeedback.map((thread) => {
    const sourceReports = origins(thread, reports, artifact),
      historyId =
        thread.historyId || sha256(JSON.stringify({ threadId: thread.threadId, sourceReports }));
    return { ...clone(thread), historyId, sourceReports };
  });
  const old = previous || {};
  return {
    ...old,
    schema: 'shengjiang.feedback-backlog.v1',
    targetKey,
    artifactSha256: old.issues?.length ? old.artifactSha256 : artifactSha256,
    contextSha256: old.issues?.length ? old.contextSha256 : contextSha256,
    issues,
    scores: clone(quality.scores),
    instruction:
      '历史实质问题不是旧票；旧quote只定位旧意见。必须核当前正文证据，或真实关联修稿后同版完整模型复验，不得用更高分或省略issues清除。'
  };
}
function loadBacklog(run, targetKey, artifacts) {
  run.feedbackBacklogs ||= {};
  if (run.feedbackBacklogs[targetKey]) return run.feedbackBacklogs[targetKey];
  const old =
    run.pendingScoreFeedback?.targetKey === targetKey
      ? run.pendingScoreFeedback
      : run.scoreCheckpoint?.targetKey === targetKey &&
          run.quality?.pendingSubstantiveFeedback?.length
        ? {
            targetKey,
            artifactSha256: run.quality.artifactSha256,
            contextSha256: run.quality.contextSha256,
            issues: run.quality.pendingSubstantiveFeedback
          }
        : null;
  if (!old) return { targetKey, issues: [], repairLinks: [] };
  const issues = clone(old.issues || []).map((t) => {
    if (t.sourceReports?.length) return t;
    const available = typeof artifacts === 'function' ? artifacts() : artifacts,
      reports = [];
    for (const a of available) {
      if (
        !['editor_report', 'plan_editor_report'].includes(a.stepId) ||
        sha256(a.content) !== a.sha256
      )
        continue;
      try {
        const raw = JSON.parse(
            a.content
              .trim()
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/, '')
          ),
          identity = a.reviewer || a;
        reports.push({ ...raw, ...identity, artifactId: a.id });
      } catch {}
    }
    return { ...t, sourceReports: origins(t, reports, (id) => available.find((a) => a.id === id)) };
  });
  return (run.feedbackBacklogs[targetKey] = {
    ...clone(old),
    schema: 'shengjiang.feedback-backlog.v1',
    issues,
    repairLinks: []
  });
}
function previousFeedback(state) {
  return state?.issues?.length
    ? { ...clone(state), issues: mergeBlockingFeedback(state.issues, []) }
    : null;
}
function linkedCandidates(
  threads,
  {
    sources,
    result,
    responseArtifactId,
    responseArtifactSha256,
    responseIdentity,
    evidenceArtifactId,
    evidenceArtifactSha256,
    sourceArtifactId,
    sourceArtifactSha256,
    revisionArtifactId,
    sourceBodySha256,
    resultBodySha256
  }
) {
  if (result.metadata.mode !== 'exact-replacements' || sourceBodySha256 === resultBodySha256)
    return [];
  const links = [];
  for (const t of threads) {
    if (typeof t.quote !== 'string' || !t.quote) continue;
    let occurrences = 0;
    for (const s of sources)
      for (let at = s.text.indexOf(t.quote); at >= 0; at = s.text.indexOf(t.quote, at + 1))
        occurrences++;
    if (occurrences !== 1) continue;
    for (const chapter of result.metadata.chapters) {
      const s = sources.find((s) => s.chapter === chapter.chapter),
        next = result.normalized.revisions.find((v) => v.chapter === chapter.chapter);
      if (!s || !next) continue;
      const changes = chapter.changes.filter((c) => {
        if (next.text.includes(t.quote) || (c.sourceStart === 0 && c.sourceEnd === s.text.length))
          return false;
        const at = s.text.indexOf(t.quote);
        if (at < 0) return false;
        return c.sourceStart < at + t.quote.length && c.sourceEnd > at;
      });
      if (changes.length)
        links.push({
          threadId: t.threadId,
          historyId: t.historyId || null,
          signature: feedbackSignature(t),
          sourceBodySha256,
          resultBodySha256,
          chapter: chapter.chapter,
          sourceChapterSha256: s.sha256,
          resultChapterSha256: chapter.sha256,
          responseArtifactId,
          responseArtifactSha256,
          responseIdentity: clone(responseIdentity),
          evidenceArtifactId,
          evidenceArtifactSha256,
          sourceArtifactId,
          sourceArtifactSha256,
          revisionArtifactId,
          changes: clone(changes)
        });
    }
  }
  return links;
}
function verifiedLinkedResolutions(
  threads,
  links,
  { body, reports, artifact, artifactSha256, contextSha256, historyContext, eligible = false }
) {
  // These are verified repair links, not automatic semantic resolutions.
  // scoredQuality retains one only when a current report explicitly disposes it.
  if (!eligible) return [];
  const current = collectBlockingFeedback(reports),
    resolved = [];
  for (const t of threads) {
    if (current.some((c) => feedbackSignature(c) === feedbackSignature(t))) continue;
    const link = (links || []).find(
      (l) =>
        l.signature === feedbackSignature(t) &&
        l.resultBodySha256 === artifactSha256 &&
        l.sourceBodySha256 !== artifactSha256
    );
    if (!link) continue;
    try {
      const revision = artifact(link.revisionArtifactId),
        evidence = artifact(link.evidenceArtifactId),
        response = artifact(link.responseArtifactId),
        identity = response.reviewer || response,
        meta = JSON.parse(evidence.content);
      if (
        !reports.length ||
        !historyContext?.issues?.some((i) => feedbackSignature(i) === feedbackSignature(t)) ||
        reports.some(
          (r) =>
            artifact(r.artifactId).feedbackHistorySha256 !== sha256(JSON.stringify(historyContext))
        ) ||
        sha256(body) !== artifactSha256 ||
        sha256(revision.content) !== revision.sha256 ||
        revision.sha256 !== artifactSha256 ||
        sha256(evidence.content) !== evidence.sha256 ||
        evidence.sha256 !== link.evidenceArtifactSha256 ||
        sha256(response.content) !== response.sha256 ||
        response.sha256 !== link.responseArtifactSha256 ||
        !link.responseIdentity ||
        ['seat', 'providerId', 'model'].some((k) => identity[k] !== link.responseIdentity[k]) ||
        meta.mode !== 'exact-replacements' ||
        meta.sourceResponseArtifactId !== response.id
      )
        continue;
      const c = meta.chapters.find((c) => c.chapter === link.chapter);
      if (
        !c ||
        c.sourceSha256 !== link.sourceChapterSha256 ||
        c.sha256 !== link.resultChapterSha256 ||
        !link.changes.every((change) =>
          c.changes.some((v) => JSON.stringify(v) === JSON.stringify(change))
        )
      )
        continue;
      const frozen = artifact(link.sourceArtifactId);
      if (sha256(frozen.content) !== frozen.sha256 || frozen.sha256 !== link.sourceArtifactSha256)
        continue;
      const source = JSON.parse(frozen.content);
      if (
        sha256(source.body) !== link.sourceBodySha256 ||
        !source.sources?.every((s) => sha256(s.text) === s.sha256)
      )
        continue;
      const patch = JSON.parse(
        response.content
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
      );
      let replay;
      if (source.kind === 'plan') {
        const applied = require('./writing-plan-review.cjs').applyExactPlanEdits(
          source.body,
          patch.replacements,
          { type: source.planType }
        );
        replay = { normalized: { revisions: [{ chapter: 0, text: applied.content }] } };
        if (applied.sha256 !== artifactSha256) continue;
      } else
        replay = require('./writing-manuscript-patch.cjs').normalizeManuscriptPatch(patch, {
          sources: source.sources,
          allowedChapters: source.allowedChapters
        });
      const changed = replay.normalized.revisions.find((v) => v.chapter === link.chapter);
      if (!changed || sha256(changed.text) !== link.resultChapterSha256) continue;
      const ranges = [];
      for (const v of replay.normalized.revisions) {
        const before = source.sources.find((s) => s.chapter === v.chapter),
          at = source.body.indexOf(before.text);
        if (at < 0 || source.body.indexOf(before.text, at + 1) >= 0)
          throw Error('ambiguous body source');
        ranges.push({ at, end: at + before.text.length, text: v.text });
      }
      let rebuilt = source.body;
      for (const r of ranges.sort((a, b) => b.at - a.at))
        rebuilt = rebuilt.slice(0, r.at) + r.text + rebuilt.slice(r.end);
      if (sha256(rebuilt) !== artifactSha256) continue;
      resolved.push({
        threadId: t.threadId,
        historyId: t.historyId || null,
        signature: feedbackSignature(t),
        disposition: 'model-rechecked-after-linked-patch',
        link: clone(link),
        artifactSha256,
        contextSha256,
        currentReportArtifactIds: reports.map((r) => r.artifactId),
        modelOnly: true,
        programSemanticResolutionClaimed: false
      });
    } catch {}
  }
  return resolved;
}
module.exports = {
  origins,
  verifyThreads,
  stateFromQuality,
  loadBacklog,
  previousFeedback,
  linkedCandidates,
  verifiedLinkedResolutions,
  invalidReportThreads
};
