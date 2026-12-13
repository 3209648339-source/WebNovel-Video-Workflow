'use strict';
const { createHash } = require('node:crypto');
const scope = require('./writing-revision-scope-state.cjs');
const recovery = require('./writing-review-recovery.cjs');
const SCHEMA = 'shengjiang.automatic-repair-budget.v1',
  ADDITIONAL_ROUNDS = 2;
const sha = (v) =>
  createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v))
    .digest('hex');
const copy = (v) => structuredClone(v);
const fail = (message) => {
  throw Object.assign(new Error(message), { code: 'WRITING_REPAIR_BUDGET_SOURCE' });
};
const maximum = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 2);
function source(service, run) {
  return {
    identity: scope.sourceIdentity(run),
    packagingSha256: sha(run.packaging || null),
    providerFingerprintsSha256: sha(run.providerFingerprints || null),
    reviewOnlyFeedbackSha256: sha(run.reviewOnlyFeedback || null),
    revisionInstructionSha256: sha(run.revisionInstruction || null),
    authoringContextSha256: sha({
      outline: run.outline,
      ledger: run.ledger,
      shortContinuity: run.shortContinuity,
      approvedFirstHalf: run.approvedFirstHalf
    }),
    feedbackStateSha256: sha({ backlogs: run.feedbackBacklogs, pending: run.pendingScoreFeedback }),
    refreshPackaging: !!run.refreshPackaging,
    documentHash: service.store._get(run.projectId).documentHashes[
      run.input.kind === 'article' ? 'article' : 'novel'
    ]
  };
}
function flow(run, targetKey, editorialContext) {
  const { chapters, ...identity } = scope.sourceIdentity(run);
  return sha({
    identity,
    targetKey,
    editorialContext,
    providerFingerprints: run.providerFingerprints || null,
    revisionInstruction: run.revisionInstruction || null,
    reviewOnlyFeedback: run.reviewOnlyFeedback || null
  });
}
function ensure(run, targetKey, editorialContext, maxRepairRounds) {
  run.repairBudgets ||= {};
  const binding = flow(run, targetKey, editorialContext);
  let state = run.repairBudgets[targetKey];
  if (!state || state.binding !== binding)
    state = run.repairBudgets[targetKey] = {
      schema: SCHEMA,
      targetKey,
      binding,
      limit: maximum(maxRepairRounds),
      used: 0,
      applied: [],
      window: 0
    };
  if (
    state.schema !== SCHEMA ||
    !Number.isSafeInteger(state.limit) ||
    state.limit < 0 ||
    !Array.isArray(state.applied) ||
    state.used !== state.applied.length ||
    state.used > state.limit
  )
    fail('自动返修预算记录不一致，未继续调用。');
  return state;
}
function artifact(service, run, id, hash) {
  const a = service.artifact(run, id);
  if (
    !a ||
    a.projectId !== run.projectId ||
    a.runId !== run.id ||
    a.sha256 !== sha(a.content) ||
    (hash && hash !== a.sha256)
  )
    fail('自动返修预算的真实来源工件失配，未继续调用。');
  return a;
}
function pendingValue(
  service,
  run,
  {
    targetKey,
    body,
    context,
    round,
    reports,
    unavailableEditors,
    adjudication,
    summary,
    dependencies,
    editorialContext,
    planSource,
    invocation
  }
) {
  const state = ensure(run, targetKey, editorialContext, service.maxRepairRounds);
  if (state.used < state.limit) return false;
  const decision = adjudication?.artifactId
    ? { ...copy(adjudication), sha256: artifact(service, run, adjudication.artifactId).sha256 }
    : null;
  if (planSource) verifyPlanSource(service, run, planSource);
  return {
    schema: SCHEMA,
    targetKey,
    source: source(service, run),
    ...(invocation ? { invocation: copy(invocation) } : {}),
    ...(planSource ? { planSource: copy(planSource) } : {}),
    bodySha256: sha(body),
    contextSha256: context.contextSha256,
    summaryArtifactId: summary.id,
    summaryArtifactSha256: summary.sha256,
    budget: copy(state),
    recoveryBinding: recovery.binding(run, targetKey, body, dependencies),
    checkpoint: {
      context: copy(context),
      round,
      reports: copy(reports),
      unavailableEditors: copy(unavailableEditors),
      adjudication: decision,
      reportSources: reports.map((report) => {
        const a = artifact(service, run, report.artifactId);
        return { id: a.id, sha256: a.sha256 };
      })
    },
    ordinaryResumeAllowed: false,
    modelReviewPassed: false,
    authorApproved: false
  };
}
function markPending(run, value, a) {
  run.repairBudgetPending = {
    schema: SCHEMA,
    artifactId: a.id,
    artifactSha256: a.sha256,
    targetKey: value.targetKey,
    used: value.budget.used,
    limit: value.budget.limit,
    bodySha256: value.bodySha256,
    summaryArtifactId: value.summaryArtifactId,
    summaryArtifactSha256: value.summaryArtifactSha256
  };
  delete run.repairBudgetResume;
  run.quality = {
    ...run.quality,
    modelReviewPassed: false,
    reviewInProgress: false,
    requiresCurrentReview: true
  };
  run.scoreCheckpoint = {
    ...run.scoreCheckpoint,
    targetKey: value.targetKey,
    nextAction: 'awaiting_repair_budget'
  };
}
function pause(service, run, options) {
  const value = pendingValue(service, run, options);
  if (!value) return false;
  const a = service.add(
    run,
    'repair_budget_pending',
    '自动返修额度已用完，当前稿和实际意见保留',
    JSON.stringify(value),
    {
      machineOnly: true,
      adoptable: false,
      reviewedSha256: value.bodySha256,
      contextSha256: value.contextSha256
    }
  );
  markPending(run, value, a);
  service.write(run);
  return true;
}
function planDependencies(context, type) {
  const dependencies = copy(context);
  delete dependencies[type];
  return dependencies;
}
function verifyPlanSource(service, run, ref) {
  const a = artifact(service, run, ref.artifactId, ref.artifactSha256);
  if (a.stepId !== ref.type) fail('返修额度的方案类型与实际来源不符。');
  // Use the active workflow pointer where one exists; an archived same-type
  // artifact is never sufficient proof of the current plan.
  const chapter = ref.type === 'state' && run.chapters?.find((c) => c.number === ref.chapterNumber),
    gate = ref.gateKey && run.longform?.gates?.[ref.gateKey],
    pending = run.pendingPlanValidation;
  const id = gate
    ? gate.artifactId
    : chapter?.pendingStateValidation?.artifactId ||
      (pending?.type === ref.type && pending.artifactId);
  if ((ref.gateKey && !gate) || (id && id !== ref.artifactId))
    fail('方案当前工作流来源已变化，旧额度未移到新方案。');
  const last = service
    .artifacts?.(run)
    ?.filter(
      (item) =>
        item.stepId === ref.type && (!ref.chapterNumber || item.stateChapter === ref.chapterNumber)
    )
    .at(-1);
  if (last && last.id !== ref.artifactId) fail('当前方案已有新工件，未复用旧额度。');
  return a;
}
async function pausePlan(service, run, options, { add, persist }) {
  const value = pendingValue(service, run, options);
  if (!value) return false;
  const a = await add(
    'repair_budget_pending',
    '方案自动返修额度已用完，当前材料和实际意见保留',
    JSON.stringify(value),
    {
      machineOnly: true,
      adoptable: false,
      reviewTarget: 'plan',
      reviewedSha256: value.bodySha256,
      contextSha256: value.contextSha256
    }
  );
  markPending(run, value, a);
  await persist?.();
  return true;
}
function verifyDraftSource(service, run, ref) {
  const pending = run.pendingDraft;
  if (!pending || sha(pending) !== sha(ref) || run.chapters?.some((c) => c.number === ref.number))
    fail('篇幅候选来源已变化或已经入章，旧额度未重用。');
  const a = artifact(service, run, ref.artifactId, ref.artifactSha256),
    body = a.content.trim(),
    { runtimeMetrics, countWriting } = require('./writing-validation.cjs'),
    characters =
      run.input.kind === 'short'
        ? runtimeMetrics(body, run.input).bodyCharacters
        : countWriting(body, run.input);
  if (
    a.stepId !== 'draft' ||
    sha(body) !== ref.bodySha256 ||
    characters !== ref.characters ||
    a.providerId !== ref.binding.providerId ||
    a.model !== ref.binding.model ||
    ref.bindingSha256 !== sha(ref.binding) ||
    !Number.isSafeInteger(ref.hardLow) ||
    !Number.isSafeInteger(ref.hardHigh) ||
    ref.hardLow < 1 ||
    ref.hardHigh < ref.hardLow ||
    (characters >= ref.hardLow && characters <= ref.hardHigh)
  )
    fail('篇幅暂停缺少真实未合规候选与冻结范围。');
  return body;
}
function pauseLength(service, run, { targetKey, editorialContext, invocation }) {
  const state = ensure(run, targetKey, editorialContext, service.maxRepairRounds);
  if (state.used < state.limit) return false;
  const draftSource = copy(run.pendingDraft),
    body = verifyDraftSource(service, run, draftSource),
    context = {
      body,
      artifactSha256: sha(body),
      contextSha256: sha({
        draftBinding: editorialContext,
        hardLow: draftSource.hardLow,
        hardHigh: draftSource.hardHigh
      }),
      hardLow: draftSource.hardLow,
      hardHigh: draftSource.hardHigh,
      characters: draftSource.characters
    };
  const summary = service.add(
    run,
    'draft_length_summary',
    '最新候选尚未满足本章篇幅，未入章',
    JSON.stringify(context),
    {
      machineOnly: true,
      adoptable: false,
      reviewedSha256: sha(body),
      contextSha256: context.contextSha256
    }
  );
  const value = {
    schema: SCHEMA,
    targetKey,
    source: source(service, run),
    draftSource,
    invocation: copy(invocation),
    bodySha256: sha(body),
    contextSha256: context.contextSha256,
    summaryArtifactId: summary.id,
    summaryArtifactSha256: summary.sha256,
    budget: copy(state),
    checkpoint: { context },
    ordinaryResumeAllowed: false,
    modelReviewPassed: false,
    authorApproved: false
  };
  const a = service.add(
    run,
    'repair_budget_pending',
    '本章篇幅调整额度已用完，最新候选保留',
    JSON.stringify(value),
    {
      machineOnly: true,
      adoptable: false,
      reviewedSha256: value.bodySha256,
      contextSha256: value.contextSha256
    }
  );
  markPending(run, value, a);
  service.write(run);
  return true;
}
function verifiedPending(service, run, pointer = run.repairBudgetPending) {
  if (!pointer || pointer.schema !== SCHEMA) fail('当前没有可增加额度的自动返修暂停。');
  const a = artifact(service, run, pointer.artifactId, pointer.artifactSha256);
  if (a.stepId !== 'repair_budget_pending') fail('返修额度工件类型不符。');
  const value = JSON.parse(a.content);
  if (
    value.schema !== SCHEMA ||
    value.targetKey !== pointer.targetKey ||
    value.bodySha256 !== pointer.bodySha256 ||
    value.budget.used !== pointer.used ||
    value.budget.limit !== pointer.limit ||
    sha(value.source) !== sha(source(service, run))
  )
    fail('当前稿、要求、范围、包装或编辑来源已变化，请按实际新来源处理，未移用旧返修额度。');
  if (value.draftSource) {
    const body = verifyDraftSource(service, run, value.draftSource),
      summary = artifact(service, run, value.summaryArtifactId, value.summaryArtifactSha256);
    if (
      summary.stepId !== 'draft_length_summary' ||
      summary.reviewedSha256 !== sha(body) ||
      summary.contextSha256 !== value.contextSha256 ||
      sha(JSON.parse(summary.content)) !== sha(value.checkpoint.context) ||
      value.checkpoint.context.body !== body
    )
      fail('篇幅额度的真实候选及程序计数回执失配。');
    return { artifact: a, value };
  }
  if (value.planSource) {
    const plan = verifyPlanSource(service, run, value.planSource);
    if (
      plan.sha256 !== value.bodySha256 ||
      value.checkpoint.context.reviewTarget !== 'plan' ||
      value.checkpoint.context.planType !== value.planSource.type
    )
      fail('方案额度的实际材料与审读对象不符。');
  }
  const summary = artifact(service, run, value.summaryArtifactId, value.summaryArtifactSha256);
  if (
    summary.stepId !== (value.planSource ? 'plan_score_summary' : 'review_summary') ||
    summary.reviewedSha256 !== value.bodySha256 ||
    summary.contextSha256 !== value.contextSha256 ||
    sha(value.checkpoint.context.body) !== value.bodySha256 ||
    value.checkpoint.context.contextSha256 !== value.contextSha256
  )
    fail('返修暂停缺少实际同版审读，未增加额度。');
  const saved = JSON.parse(summary.content);
  if (
    saved.quality?.modelReviewPassed === true ||
    sha(saved.reports) !== sha(value.checkpoint.reports)
  )
    fail('返修暂停的真实意见与审读工件不符。');
  for (const ref of value.checkpoint.reportSources) {
    const a = artifact(service, run, ref.id, ref.sha256);
    if (a.reviewedSha256 !== value.bodySha256 || a.contextSha256 !== value.contextSha256)
      fail('返修额度不能复用不同正文或上下文的旧票。');
  }
  if (value.checkpoint.adjudication?.artifactId)
    artifact(
      service,
      run,
      value.checkpoint.adjudication.artifactId,
      value.checkpoint.adjudication.sha256
    );
  return { artifact: a, value };
}
function authorize(service, run, request, requestId, fingerprint) {
  if (!['needs_review', 'failed', 'interrupted', 'cancelled'].includes(run.status))
    fail('仅当前闲置的返修暂停可以增加额度。');
  if (
    !request ||
    request.confirm !== true ||
    Object.keys(request).some(
      (k) => !['pendingArtifactId', 'pendingArtifactSha256', 'confirm'].includes(k)
    )
  )
    fail('请明确对当前暂停增加最多两轮返修额度。');
  const pointer = run.repairBudgetPending;
  if (
    !pointer ||
    request.pendingArtifactId !== pointer.artifactId ||
    request.pendingArtifactSha256 !== pointer.artifactSha256
  )
    fail('返修额度请求已经过期，请核对当前稿与意见。');
  const { value } = verifiedPending(service, run);
  if (sha(run.repairBudgets?.[pointer.targetKey]) !== sha(value.budget))
    fail('本轮自动返修计数已变化，旧额度请求未重放。');
  if (typeof service.assistant?.connectionFingerprint === 'function')
    for (const seat of run.editors) {
      const p = service.assistant.provider(seat.providerId),
        fingerprint = service.assistant.connectionFingerprint(p, service.assistant.secret(p));
      if (p.model !== seat.model || fingerprint !== run.providerFingerprints?.[seat.providerId])
        fail('设置中的实际模型连接已改变，请明确按新来源处理，未沿用旧报告增加返修额度。');
    }
  const next = {
    ...copy(value.budget),
    limit: ADDITIONAL_ROUNDS,
    used: 0,
    applied: [],
    window: value.budget.window + 1,
    grantRequestId: requestId
  };
  const grant = {
    schema: SCHEMA,
    requestId,
    pendingArtifactId: pointer.artifactId,
    pendingArtifactSha256: pointer.artifactSha256,
    source: copy(value.source),
    previousBudget: copy(value.budget),
    nextBudget: copy(next),
    additionalRounds: ADDITIONAL_ROUNDS,
    requirementsChanged: false,
    oldVotesTransferred: false,
    authorApproved: false
  };
  run.repairBudgets[pointer.targetKey] = next;
  run.resumeReceipts[requestId] = fingerprint;
  const a = service.add(
    run,
    'repair_budget_grant',
    '用户明确增加最多两轮返修额度',
    JSON.stringify(grant),
    { machineOnly: true, adoptable: false }
  );
  run.repairBudgetResume = {
    ...copy(pointer),
    grantArtifactId: a.id,
    grantArtifactSha256: a.sha256
  };
  delete run.repairBudgetPending;
  run.status = 'queued';
  delete run.error;
  run.canResume = false;
  service.write(run);
}
function verifiedGrant(service, run, pointer = run.repairBudgetResume) {
  if (!pointer) fail('当前没有已明确增加的返修额度。');
  const { value } = verifiedPending(service, run, pointer),
    grant = JSON.parse(
      artifact(service, run, pointer.grantArtifactId, pointer.grantArtifactSha256).content
    );
  if (
    grant.schema !== SCHEMA ||
    grant.pendingArtifactId !== pointer.artifactId ||
    grant.pendingArtifactSha256 !== pointer.artifactSha256 ||
    sha(grant.source) !== sha(value.source) ||
    sha(grant.nextBudget) !== sha(run.repairBudgets?.[pointer.targetKey])
  )
    fail('新返修额度与实际授权工件不一致，未新增调用。');
  return { value, grant };
}
function restore(service, run, { targetKey, body, dependencies }) {
  const pointer = run.repairBudgetResume;
  if (!pointer || pointer.targetKey !== targetKey) return null;
  const { value } = verifiedGrant(service, run, pointer);
  if (
    value.bodySha256 !== sha(body) ||
    value.recoveryBinding !== recovery.binding(run, targetKey, body, dependencies)
  )
    fail('新返修额度与当前来源或已保存审读不一致，未新增调用。');
  return copy(value.checkpoint);
}
function recordApplied(
  run,
  { targetKey, editorialContext, maxRepairRounds, artifactId, sourceBodySha256 }
) {
  const state = ensure(run, targetKey, editorialContext, maxRepairRounds);
  if (state.applied.some((a) => a.artifactId === artifactId)) return;
  if (state.used >= state.limit) fail('自动返修额度已经用完，未写入额外修订。');
  state.applied.push({ artifactId, sourceBodySha256 });
  state.used = state.applied.length;
  if (run.repairBudgetResume?.targetKey === targetKey) delete run.repairBudgetResume;
  // The next chapter/version write persists this count with the actual revision.
}
function publicState(run) {
  const p = run.repairBudgetPending,
    targetKey = p?.targetKey || run.scoreCheckpoint?.targetKey,
    s = targetKey && run.repairBudgets?.[targetKey];
  if (!s) return null;
  return {
    schema: SCHEMA,
    status: p ? 'awaiting_budget' : 'active',
    targetKey,
    used: s.used,
    limit: s.limit,
    additionalRounds: ADDITIONAL_ROUNDS,
    ordinaryResumeAllowed: !p,
    ...(p
      ? {
          pendingArtifactId: p.artifactId,
          pendingArtifactSha256: p.artifactSha256,
          bodySha256: p.bodySha256,
          summaryArtifactId: p.summaryArtifactId
        }
      : {})
  };
}
function supersede(service, run, { requestId, instruction, editors }) {
  const previous = run.repairBudgetPending || run.repairBudgetResume;
  if (!previous) return;
  artifact(service, run, previous.artifactId, previous.artifactSha256);
  service.add(
    run,
    'repair_budget_history',
    '明确新处理：原自动返修暂停及意见保留',
    JSON.stringify({
      previous: copy(previous),
      requestId,
      instruction: instruction || '',
      editorsChanged: editors !== undefined,
      oldVotesTransferred: false,
      issuesAutomaticallyResolved: false
    }),
    { machineOnly: true, adoptable: false }
  );
  delete run.repairBudgetPending;
  delete run.repairBudgetResume;
}
module.exports = {
  SCHEMA,
  ADDITIONAL_ROUNDS,
  ensure,
  pause,
  pausePlan,
  pauseLength,
  planDependencies,
  verifiedPending,
  verifiedGrant,
  authorize,
  restore,
  recordApplied,
  publicState,
  supersede
};
