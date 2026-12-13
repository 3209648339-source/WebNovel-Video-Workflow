'use strict';
const { createHash } = require('node:crypto');
const hash = (v) =>
  createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v))
    .digest('hex');
const clone = (v) => JSON.parse(JSON.stringify(v));
const SCHEMA = 'shengjiang.short-review-recovery.v1';
const contextError = (e) => /^(?:CONTEXT_|PROVIDER_CONTEXT_LIMIT)/.test(e?.code || '');
function binding(run, targetKey, body, dependencies) {
  return hash({
    targetKey,
    body,
    input: run.input,
    editors: run.editors,
    providerFingerprints: run.providerFingerprints,
    guides: run.guides,
    skills: run.skills,
    revisionScope: run.revisionScope,
    revisionInstruction: run.revisionInstruction,
    reviewOnlyFeedback: run.reviewOnlyFeedback,
    approvedFirstHalf: run.approvedFirstHalf,
    packaging: run.packaging,
    refreshPackaging: !!run.refreshPackaging,
    dependencies
  });
}
function arm(run, error) {
  if (
    run.input?.kind === 'short' &&
    (contextError(error) || error?.code === 'WRITING_PATCH_PROTOCOL') &&
    run.shortReviewRecovery
  )
    run.shortReviewRecovery.resumeAllowed = true;
}
function restore({ run, targetKey, body, dependencies, lookup }) {
  const pointer = run.shortReviewRecovery;
  if (run.input?.kind !== 'short' || !pointer?.resumeAllowed || pointer.targetKey !== targetKey)
    return null;
  if (pointer.binding !== binding(run, targetKey, body, dependencies)) return null;
  const bad = () => {
    throw Object.assign(
      new Error('已保存审读断点的原始工件或来源校验失败；原文与问题保留，未复用失配评分。'),
      { code: 'WRITING_RECOVERY_SOURCE_CHANGED' }
    );
  };
  let artifact;
  try {
    artifact = lookup(pointer.artifactId);
  } catch {
    bad();
  }
  if (!artifact || artifact.sha256 !== pointer.sha256 || hash(artifact.content) !== pointer.sha256)
    bad();
  let value;
  try {
    value = JSON.parse(artifact.content);
  } catch {
    bad();
  }
  if (
    value.schema !== SCHEMA ||
    value.binding !== pointer.binding ||
    value.targetKey !== targetKey ||
    value.context?.body !== body ||
    value.context?.artifactSha256 !== hash(body) ||
    !Number.isSafeInteger(value.round) ||
    value.round < 1 ||
    !Array.isArray(value.reports) ||
    !Array.isArray(value.reportSources) ||
    !value.reports.length ||
    value.reports.length !== value.reportSources.length
  )
    bad();
  for (const report of value.reports) {
    const ref = value.reportSources.find((s) => s.id === report.artifactId);
    let source;
    try {
      source = lookup(report.artifactId);
    } catch {
      bad();
    }
    if (
      !ref ||
      !source ||
      hash(source.content) !== ref.sha256 ||
      source.sha256 !== ref.sha256 ||
      report.artifactSha256 !== value.context.artifactSha256 ||
      report.contextSha256 !== value.context.contextSha256
    )
      bad();
    const seat = run.editors.find((s) => s.seat === report.seat);
    if (
      !seat ||
      seat.providerId !== report.providerId ||
      seat.model !== report.model ||
      report.scoreValid !== true ||
      report.scopeComplete !== true
    )
      bad();
  }
  if (new Set(value.reports.map((r) => r.seat)).size !== value.reports.length) bad();
  if (value.adjudication) {
    let source;
    try {
      source = lookup(value.adjudication.artifactId);
    } catch {
      bad();
    }
    if (
      !source ||
      hash(source.content) !== value.adjudication.sha256 ||
      source.sha256 !== value.adjudication.sha256
    )
      bad();
  }
  return clone(value);
}
async function save({
  run,
  targetKey,
  body,
  dependencies,
  context,
  reports,
  unavailableEditors = [],
  round,
  adjudication = null,
  lookup,
  add,
  persist
}) {
  if (run.input?.kind !== 'short') return;
  const sourceBinding = binding(run, targetKey, body, dependencies),
    reportSources = reports.map((report) => {
      const a = lookup(report.artifactId);
      if (!a || hash(a.content) !== a.sha256)
        throw Object.assign(new Error('评分原始工件缺失，未保存恢复断点。'), {
          code: 'WRITING_RECOVERY_SOURCE_CHANGED'
        });
      return { id: a.id, sha256: a.sha256 };
    });
  if (!reports.length) return;
  let decision = null;
  if (adjudication?.artifactId) {
    const a = lookup(adjudication.artifactId);
    if (!a || hash(a.content) !== a.sha256)
      throw Object.assign(new Error('讨论原始工件缺失，未保存恢复断点。'), {
        code: 'WRITING_RECOVERY_SOURCE_CHANGED'
      });
    decision = { ...adjudication, sha256: a.sha256 };
  }
  const value = {
    schema: SCHEMA,
    binding: sourceBinding,
    targetKey,
    context,
    reports,
    reportSources,
    unavailableEditors,
    round,
    adjudication: decision,
    authorApproved: false,
    modelReviewTransferred: false
  };
  const a = await add(
    'review_recovery_checkpoint',
    '同版审读恢复断点（不是作者采用）',
    JSON.stringify(value),
    {
      machineOnly: true,
      adoptable: false,
      authorApproved: false,
      reviewedSha256: hash(body),
      contextSha256: context.contextSha256
    }
  );
  run.shortReviewRecovery = {
    schema: SCHEMA,
    targetKey,
    binding: sourceBinding,
    artifactId: a.id,
    sha256: a.sha256,
    round,
    resumeAllowed: false
  };
  await persist?.();
}
module.exports = { binding, arm, restore, save };
