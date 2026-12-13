'use strict';
// The model supplies judgments and source choices. Only this runtime records
// exact source resolution; the actual response bytes remain a separate artifact.
const { createHash } = require('node:crypto');
const {
  buildReaderSourceCatalog,
  normalizeReaderSourceSelections,
  READER_SOURCE_SELECTION_SCHEMA
} = require('./writing-reader-source-catalog.cjs');
const {
  readerIssueReferenceContract,
  readerIssueReferenceInstruction
} = require('./writing-reader-review.cjs');
const reviewRecovery = require('./writing-review-recovery.cjs');
const { manuscriptView } = require('./writing-manuscript-view.cjs');
const { verifiedRejectedNoGeneration } = require('./provider-transport.cjs');
const SUBMISSIONS = 'shengjiang.reader-submissions.v1';
const sha = (v) =>
    createHash('sha256')
      .update(typeof v === 'string' ? v : JSON.stringify(v))
      .digest('hex'),
  copy = (v) => structuredClone(v);
const parse = (v) =>
  typeof v === 'string'
    ? JSON.parse(
        v
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
      )
    : copy(v);
const fail = (message) => {
  throw Object.assign(new Error(message), { code: 'WRITING_READER_SOURCE_BINDING' });
};
const selected = (run) =>
  run.input?.kind === 'short' &&
  run.readerReviewSelectionVersion === READER_SOURCE_SELECTION_SCHEMA;
function verified(service, run, id, expectedSha) {
  const a = service.artifact(run, id);
  if (
    !a ||
    a.runId !== run.id ||
    a.projectId !== run.projectId ||
    typeof a.content !== 'string' ||
    sha(a.content) !== a.sha256 ||
    (expectedSha && a.sha256 !== expectedSha)
  )
    fail('读者来源工件的实际任务、作品或字节已变化，未复用失配记录。');
  return a;
}
function expected(run, context) {
  return {
    projectId: run.projectId,
    runId: run.id,
    bodySha256: context.artifactSha256,
    contextSha256: context.contextSha256,
    history: context.previousReaderObservations ?? null,
    sourceSelectionTemplateVersion: context.readerSelectionContract?.templateVersion ?? 1
  };
}
function legacyContract(modelView) {
  return {
    schema: READER_SOURCE_SELECTION_SCHEMA,
    quoteCount: modelView.quotes.length,
    historyCount: modelView.history.length,
    template: {
      readerReview: {
        selection: {
          firstResistance: {
            decision: 'none|optional|issue',
            quoteId: '本次目录短ID',
            reason: '实际判断',
            impact: '阅读影响'
          },
          checks: ['voice', 'momentum', 'payoff'].map((axis) => ({
            axis,
            decision: 'keep|optional|issue',
            quoteId: '本次目录短ID',
            relatedQuoteIds: [],
            reason: '实际判断',
            impact: '阅读影响'
          })),
          historyResponses: modelView.history.map((h) => ({
            observationRef: h.observationRef,
            decision: '按该旧观察实际情况从allowedDecisions选择',
            quoteId: '当前目录短ID',
            reason: '当前有据处置',
            impact: '阅读影响'
          }))
        }
      }
    },
    notice:
      '此模板不替你选择判断或问题；optional/issue/still-applies仍须issueId指向本报告真实对应的问题，其他评分和补丁格式不变。'
  };
}
function contractV2(modelView, catalog) {
  const previous = legacyContract(modelView),
    field =
      'optional时填本报告advisories的P2/P3唯一id；issue/still-applies时填issues的P0/P1唯一id；none/keep/resolved/counterevidence时省略本字段',
    selection = previous.template.readerReview.selection;
  return {
    ...previous,
    templateVersion: 2,
    instructionSha256: sha(instruction(2)),
    sourceBinding: {
      authority: 'software_runtime',
      projectId: catalog.projectId,
      runId: catalog.runId,
      artifactSha256: catalog.bodySha256,
      contextSha256: catalog.contextSha256,
      historySha256: catalog.historySha256,
      catalogSha256: catalog.catalogSha256
    },
    issueReferenceContract: readerIssueReferenceContract(),
    template: {
      readerReview: {
        selection: {
          firstResistance: { ...selection.firstResistance, relatedQuoteIds: [], issueId: field },
          checks: selection.checks.map((entry) => ({ ...entry, issueId: field })),
          historyResponses: selection.historyResponses.map((entry) => ({
            ...entry,
            relatedQuoteIds: [],
            issueId: field
          }))
        }
      }
    },
    notice:
      '模板内issueId是条件字段，不能对所有decision照填。' +
      readerIssueReferenceInstruction() +
      ' relatedQuoteIds三类均可用，最多两条；跨anchor须选真实对应原句。sourceBinding/templateVersion由软件冻结，仅定位本次来源，不要求模型回抄，不能改变正文或补丁权限。'
  };
}
function contract(modelView, catalog, version = 2) {
  const previous = contractV2(modelView, catalog);
  if (version === 2) return previous;
  if (version !== 3) fail('读者来源合同版本未知。');
  const selection = previous.template.readerReview.selection,
    judgment = (entry) => {
      const result = { ...entry, reason: '必填：真实判断、具体依据及对阅读的实际影响' };
      delete result.impact;
      return result;
    };
  return {
    ...previous,
    templateVersion: 3,
    instructionSha256: sha(instruction(3)),
    template: {
      readerReview: {
        selection: {
          firstResistance: judgment(selection.firstResistance),
          checks: selection.checks.map(judgment),
          historyResponses: selection.historyResponses.map(judgment)
        }
      }
    },
    judgmentTextContract: {
      reason: {
        required: true,
        maxLength: 1200,
        includes: 'actual_judgment_evidence_and_reading_effect'
      },
      impact: {
        required: false,
        maxLength: 800,
        missingOrBlankMeans: 'not_separately_provided',
        softwareFill: false
      }
    },
    issueAnchorContract: {
      schema: 'shengjiang.reader-issue-anchor-contract.v1',
      relationship: 'model_asserted_same_issue',
      anchorSource: 'same_report_unique_issueId',
      bothQuotesMustBeCurrent: true,
      quoteOverlapRequired: false,
      semanticRelationshipVerified: false
    },
    notice:
      readerIssueReferenceInstruction() +
      ' reason必须包含真实判断、依据和阅读影响；impact可省略或为空，不代表阅读已通过，软件不会补写或复制reason。若提供impact须为至多800字符且不含空字符的字符串。本版本由问题自身的真实quote提供anchor；各项issueId已是你明确声明的同一问题关联，不再要求relatedQuoteIds重复该anchor。当前所选原文和问题anchor分别核逐字来源，语义关联仍是你的判断；软件不会改变score、decision、issueId或问题。relatedQuoteIds仅供你另选有用对照片段。'
  };
}
function storedContract(value, a) {
  if (
    value.templateVersion === undefined &&
    !Object.hasOwn(value, 'readerSelectionContract') &&
    !Object.hasOwn(value, 'readerSelectionInstruction') &&
    a.readerSelectionTemplateVersion === undefined
  )
    return legacyContract(value.modelView);
  if (
    ![2, 3].includes(value.templateVersion) ||
    a.readerSelectionTemplateVersion !== value.templateVersion ||
    !value.readerSelectionContract ||
    value.readerSelectionInstruction !== instruction(value.templateVersion) ||
    sha(value.readerSelectionContract) !==
      sha(contract(value.modelView, value.catalog, value.templateVersion))
  )
    fail('读者选择模板版本缺失、未知或保存合同与实际来源不符；未升级旧任务或套用当前示例。');
  return copy(value.readerSelectionContract);
}
function catalogFromContext(service, run, context) {
  const a = verified(
      service,
      run,
      context.readerCatalogArtifactId,
      context.readerCatalogArtifactSha256
    ),
    value = parse(a.content);
  if (
    a.stepId !== 'reader_source_catalog' ||
    value.projectId !== run.projectId ||
    value.runId !== run.id ||
    value.catalog.body !== context.body ||
    value.catalog.bodySha256 !== context.artifactSha256 ||
    value.catalog.contextSha256 !== context.contextSha256
  )
    fail('本轮读者目录不属于当前实际正文与上下文。');
  const rebuilt = buildReaderSourceCatalog({ ...expected(run, context), body: context.body });
  if (
    sha(rebuilt.catalog) !== sha(value.catalog) ||
    sha(value.modelView) !== sha(rebuilt.modelView) ||
    sha(context.readerSourceCatalog) !== sha(rebuilt.modelView) ||
    sha(context.readerSelectionContract) !== sha(storedContract(value, a))
  )
    fail('读者目录或实际发给模型的编号表无法从当前真实来源逐字重建。');
  return { artifact: a, ...value, ...rebuilt };
}
function attachCatalog(value, a) {
  return {
    ...copy(value.context),
    readerSourceCatalog: copy(value.modelView),
    readerSelectionContract: storedContract(value, a),
    readerCatalogArtifactId: a.id,
    readerCatalogArtifactSha256: a.sha256,
    readerReviewSelectionVersion: READER_SOURCE_SELECTION_SCHEMA
  };
}
const completedSourceBinding = (run) =>
  sha({
    input: run.input,
    editors: run.editors,
    providerFingerprints: run.providerFingerprints,
    guides: run.guides,
    skills: run.skills,
    revisionScope: run.revisionScope,
    revisionInstruction: run.revisionInstruction,
    reviewOnlyFeedback: run.reviewOnlyFeedback,
    chapters: (run.chapters || []).map(({ number, title, text, sha256 }) => ({
      number,
      title,
      text,
      sha256
    }))
  });
// A completed two-seat body review may proceed to the distinct packaged source.
// Its missing third response remains unknown; this never authorizes a same-source retry.
function completedPackagingTransition(service, run, context, targetKey, bundle) {
  if (
    bundle.pointer.status !== 'responses_complete' ||
    bundle.pointer.completedSourceBinding !== completedSourceBinding(run) ||
    bundle.pointer.targetKey !== 'body:current_body:0:false' ||
    targetKey !== 'body:current_body:0:true' ||
    bundle.context.packagingIncluded !== false ||
    context.packagingIncluded !== true ||
    typeof service.currentScoredReview !== 'function'
  )
    return null;
  const all = service.artifacts(run),
    view = manuscriptView(run, all, 'body');
  if (
    view.content !== bundle.context.body ||
    !view.savedMetrics ||
    view.savedMetrics.sourceSha256 !== context.artifactSha256 ||
    sha(context.body) !== context.artifactSha256 ||
    context.artifactSha256 === bundle.context.artifactSha256
  )
    return null;
  const summary = all.findLast(
    (a) =>
      a.stepId === 'review_summary' &&
      a.reviewedSha256 === bundle.context.artifactSha256 &&
      a.contextSha256 === bundle.context.contextSha256
  );
  if (!summary) return null;
  verified(service, run, summary.id, summary.sha256);
  const quality = parse(summary.content).quality;
  if (
    summary.scoreReviewPassed !== true ||
    quality?.feedbackTargetKey !== bundle.pointer.targetKey ||
    quality.round !== bundle.pointer.round ||
    quality.contextSha256 !== bundle.context.contextSha256 ||
    quality.contractChecks?.valid !== true ||
    quality.pendingSubstantiveFeedback?.length !== 0
  )
    return null;
  for (const score of quality.scores || [])
    if (score.valid === true) {
      const report = verified(service, run, score.reportArtifactId);
      if (
        report.readerCatalogArtifactId !== bundle.catalog.id ||
        report.readerCatalogArtifactSha256 !== bundle.catalog.sha256
      )
        return null;
    }
  if (!service.currentScoredReview(run, quality, bundle.context.body)) return null;
  return {
    mode: 'completed_body_to_packaging',
    authority: 'software_runtime',
    reviewSummaryArtifactId: summary.id,
    reviewSummaryArtifactSha256: summary.sha256,
    previousReaderCatalogArtifactId: bundle.catalog.id,
    previousReaderCatalogArtifactSha256: bundle.catalog.sha256,
    previousBodySha256: bundle.context.artifactSha256,
    nextBodySha256: context.artifactSha256,
    oldVotesTransferred: false,
    unknownRequestsResolved: false
  };
}
function prepareContext(service, run, context, { targetKey, dependencies, round }) {
  if (!selected(run) || !context.readerReviewRequired || context.reviewTarget === 'plan')
    return context;
  if (context.readerCatalogArtifactId) {
    catalogFromContext(service, run, context);
    return context;
  }
  const previous = requestBundle(service, run),
    unknown = previous?.requests.filter((x) => x.state === 'unknown') || [];
  let supersededUnknownRequests = [],
    completedStageTransition = null;
  if (unknown.length) {
    completedStageTransition = completedPackagingTransition(
      service,
      run,
      context,
      targetKey,
      previous
    );
    if (!completedStageTransition) assertNewSourceAuthorization(service, run, context, previous);
    supersededUnknownRequests = archiveUnknownRequests(service, run, previous);
  }
  const built = buildReaderSourceCatalog({ ...expected(run, context), body: context.body }),
    binding = reviewRecovery.binding(run, targetKey, context.body, dependencies),
    value = {
      schema: 'shengjiang.reader-selection-request.v1',
      projectId: run.projectId,
      runId: run.id,
      targetKey,
      round,
      binding,
      context: copy(context),
      ...built,
      templateVersion: 3,
      readerSelectionContract: contract(built.modelView, built.catalog, 3),
      readerSelectionInstruction: instruction(3),
      ...(completedStageTransition ? { completedStageTransition } : {})
    };
  const text = JSON.stringify(value),
    a = service.add(run, 'reader_source_catalog', '本轮读者原文范围与引用目录', text, {
      adoptable: false,
      machineOnly: true,
      authority: 'software_runtime',
      readerSelectionVersion: READER_SOURCE_SELECTION_SCHEMA,
      readerSelectionTemplateVersion: 3,
      reviewedSha256: context.artifactSha256,
      contextSha256: context.contextSha256,
      quoteCount: built.catalog.quotes.length,
      historyCount: built.catalog.history.length,
      contentCharacters: text.length
    });
  run.readerSelectionPending = {
    schema: value.schema,
    artifactId: a.id,
    sha256: a.sha256,
    targetKey,
    round,
    binding,
    ...(supersededUnknownRequests.length ? { supersededUnknownRequests } : {}),
    ...(completedStageTransition ? { completedStageTransition } : {})
  };
  if (unknown.length) delete run.readerNewSourceAuthorization;
  service.write(run);
  return attachCatalog(value, a);
}
function restoreContext(service, run, { targetKey, body, dependencies }) {
  const pointer = run.readerSelectionPending;
  if (!selected(run) || !pointer || pointer.targetKey !== targetKey) return null;
  if (pointer.binding !== reviewRecovery.binding(run, targetKey, body, dependencies)) return null;
  const a = verified(service, run, pointer.artifactId, pointer.sha256),
    value = parse(a.content);
  if (
    a.stepId !== 'reader_source_catalog' ||
    value.binding !== pointer.binding ||
    value.targetKey !== targetKey ||
    value.round !== pointer.round ||
    value.context.body !== body
  )
    fail('已保存的读者选择请求与当前实际源绑定不一致。');
  const context = attachCatalog(value, a);
  catalogFromContext(service, run, context);
  return {
    context,
    round: value.round,
    reports: [],
    unavailableEditors: [],
    readerSelectionRecovery: true
  };
}
function completeContext(service, run, context) {
  if (selected(run) && run.readerSelectionPending?.artifactId === context.readerCatalogArtifactId) {
    run.readerSelectionPending.status = 'responses_complete';
    run.readerSelectionPending.completedSourceBinding = completedSourceBinding(run);
    service.write(run);
  }
}
function pendingRequest(run, context, seat) {
  if (run.readerSelectionPending?.artifactId !== context.readerCatalogArtifactId)
    fail('实际评分请求缺少同版目录指针。');
  return run.readerSelectionPending.requests?.[String(seat.seat)];
}
function matchingRawArtifacts(service, run, context, seat) {
  const result = service
    .artifacts(run)
    .filter(
      (a) =>
        a.stepId === 'editor_report_raw' &&
        a.readerCatalogArtifactId === context.readerCatalogArtifactId &&
        a.reviewedSha256 === context.artifactSha256 &&
        a.contextSha256 === context.contextSha256 &&
        a.seat === seat.seat &&
        a.providerId === seat.providerId &&
        a.model === seat.model
    );
  for (const a of result) {
    verified(service, run, a.id, a.sha256);
    if (
      a.readerCatalogArtifactSha256 !== context.readerCatalogArtifactSha256 ||
      a.incomplete === true
    )
      fail('同版原始回复的目录身份或完整性未通过，未作为新回执。');
  }
  return result;
}
function rejectionReceipt(service, run, context, seat, prior) {
  if (prior?.submissionTrackingVersion !== SUBMISSIONS) return null;
  if (
    !Array.isArray(prior.submissions) ||
    !prior.submissions.length ||
    prior.submissions.at(-1).ordinal !== prior.submissionOrdinal ||
    prior.submissions.at(-1).protocolAttempt !== prior.attempt
  )
    fail('提交历史缺少当前准确序号，未恢复拒绝授权。');
  const candidates = service
    .artifacts(run)
    .filter(
      (a) =>
        a.stepId === 'provider_rejection' &&
        a.readerCatalogArtifactId === context.readerCatalogArtifactId &&
        a.seat === seat.seat &&
        a.providerId === seat.providerId &&
        a.model === seat.model &&
        a.submissionOrdinal === prior.submissionOrdinal
    );
  if (candidates.length > 1) fail('同次提交出现歧义拒绝回执，未选择性恢复。');
  if (!candidates.length) {
    if (prior.status === 'rejected_no_generation') fail('明确拒绝状态缺少真实回执。');
    return null;
  }
  const a = verified(service, run, candidates[0].id, candidates[0].sha256),
    v = parse(a.content),
    p = verifiedRejectedNoGeneration({ code: v.errorCode, transport: v.transport });
  if (
    !p ||
    v.schema !== 'shengjiang.reader-provider-rejection.v1' ||
    v.projectId !== run.projectId ||
    v.runId !== run.id ||
    v.seat !== seat.seat ||
    v.providerId !== seat.providerId ||
    v.model !== seat.model ||
    v.readerCatalogArtifactId !== context.readerCatalogArtifactId ||
    v.readerCatalogArtifactSha256 !== context.readerCatalogArtifactSha256 ||
    v.artifactSha256 !== context.artifactSha256 ||
    v.contextSha256 !== context.contextSha256 ||
    v.submissionOrdinal !== prior.submissionOrdinal ||
    v.protocolAttempt !== prior.attempt ||
    sha(v.proof) !== sha(p) ||
    (prior.rejectionArtifactId && prior.rejectionArtifactId !== a.id) ||
    (prior.rejectionArtifactSha256 && prior.rejectionArtifactSha256 !== a.sha256)
  )
    fail('拒绝回执与本次提交或来源不符，未授权重发。');
  return { artifact: a, value: v };
}
function rejectedError(receipt, message) {
  const v = receipt.value;
  return Object.assign(new Error(message), {
    code: 'PROVIDER_HTTP_429',
    assistantError: true,
    category: 'provider',
    providerId: v.providerId,
    providerName: v.providerName || v.providerId,
    model: v.model,
    seat: v.seat,
    transport: copy(v.transport)
  });
}
function assertReceipt(service, run, context, seat, receipts) {
  const prior = pendingRequest(run, context, seat),
    hasNewRaw = receipts.some((a) => !(prior?.responseArtifactIds || []).includes(a.id)),
    rejection = hasNewRaw ? null : rejectionReceipt(service, run, context, seat, prior);
  if (rejection) {
    const grant = prior.retryAuthorization;
    if (
      !grant ||
      grant.rejectionArtifactId !== rejection.artifact.id ||
      grant.rejectionArtifactSha256 !== rejection.artifact.sha256
    )
      throw rejectedError(
        rejection,
        '服务商已完整拒绝本次请求，未返回生成内容。原拒绝与尝试记录保留；请明确手动重试，不会自动再次提交。'
      );
    const at = Date.parse(rejection.value.proof.retryNotBeforeAt);
    if (Number.isFinite(at) && Date.now() < at)
      throw rejectedError(
        rejection,
        '服务商建议在 ' + new Date(at).toISOString() + ' 后再手动继续，当前没有重发。'
      );
    return;
  }
  if (prior?.status === 'inflight' && !hasNewRaw)
    throw Object.assign(
      new Error(
        '该席同版读者判断曾发起，但没有可核对的完整raw回执；结果和费用未知。原记录保留，普通继续不会重复提交。'
      ),
      {
        code: 'WRITING_READER_SOURCE_UNCERTAIN',
        details: {
          seat: seat.seat,
          attempt: prior.attempt,
          maximumAttempts: 2,
          catalogArtifactId: context.readerCatalogArtifactId,
          mayHaveAlreadyConsumed: true
        }
      }
    );
}
function authorizeRejectedRetry(service, run, args, requestId) {
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    Object.keys(args).some((k) => !['localRequestId', 'confirm'].includes(k)) ||
    args.confirm !== true ||
    typeof args.localRequestId !== 'string' ||
    typeof requestId !== 'string' ||
    !requestId
  )
    fail('请明确选择本次拒绝回执后手动重试。');
  const pointer = run.readerSelectionPending;
  if (!selected(run) || !pointer) fail('当前任务没有可重试的同源拒绝记录。');
  const a = verified(service, run, pointer.artifactId, pointer.sha256),
    context = attachCatalog(parse(a.content), a);
  catalogFromContext(service, run, context);
  const matches = [];
  for (const seat of run.editors) {
    const prior = pendingRequest(run, context, seat);
    if (!prior || prior.submissionTrackingVersion !== SUBMISSIONS) continue;
    const receipts = matchingRawArtifacts(service, run, context, seat);
    if (
      receipts.length >= 2 ||
      receipts.some((x) => !(prior.responseArtifactIds || []).includes(x.id))
    )
      continue;
    const rejection = rejectionReceipt(service, run, context, seat, prior);
    if (rejection?.value.proof.localRequestId === args.localRequestId)
      matches.push({ prior, rejection });
  }
  if (matches.length !== 1)
    fail('该拒绝回执不属于当前唯一提交，旧失败或未知请求不能升级为重试授权。');
  const { prior, rejection } = matches[0],
    at = Date.parse(rejection.value.proof.retryNotBeforeAt);
  if (Number.isFinite(at) && Date.now() < at)
    throw rejectedError(
      rejection,
      '服务商建议在 ' + new Date(at).toISOString() + ' 后再手动继续，当前没有重发。'
    );
  prior.status = 'rejected_no_generation';
  prior.rejectionArtifactId = rejection.artifact.id;
  prior.rejectionArtifactSha256 = rejection.artifact.sha256;
  prior.retryAuthorization = {
    requestId,
    rejectionArtifactId: rejection.artifact.id,
    rejectionArtifactSha256: rejection.artifact.sha256,
    authorizedAt: new Date().toISOString()
  };
}
function rejectionRecoveryInfo(service, run) {
  if (run.error?.code !== 'PROVIDER_HTTP_429') return null;
  const notApplicable = {
    schema: 'shengjiang.reader-rejection-recovery.v1',
    applicability: 'not_applicable',
    manualRetryAvailable: false,
    billingOutcome: 'unknown'
  };
  if (
    !selected(run) ||
    !run.readerSelectionPending ||
    run.readerSelectionPending.status === 'responses_complete' ||
    [
      'reference',
      'reader',
      'author',
      'proposal',
      'volume',
      'outline',
      'plan_review',
      'packaging',
      'draft',
      'short_state'
    ].includes(run.error.step || run.currentStep)
  )
    return notApplicable;
  const unknown = {
    schema: 'shengjiang.reader-rejection-recovery.v1',
    applicability: 'reader',
    manualRetryAvailable: false,
    billingOutcome: 'unknown'
  };
  try {
    const pointer = run.readerSelectionPending,
      a = verified(service, run, pointer.artifactId, pointer.sha256),
      context = attachCatalog(parse(a.content), a);
    catalogFromContext(service, run, context);
    const seat = run.editors.find((s) => s.seat === run.error.seat);
    if (!seat) return unknown;
    const prior = pendingRequest(run, context, seat),
      receipts = matchingRawArtifacts(service, run, context, seat);
    if (receipts.some((x) => !(prior?.responseArtifactIds || []).includes(x.id)))
      return notApplicable;
    if (receipts.length >= 2) return unknown;
    const rejection = rejectionReceipt(service, run, context, seat, prior);
    if (!rejection) return unknown;
    const p = rejection.value.proof;
    return {
      ...unknown,
      manualRetryAvailable: true,
      localRequestId: p.localRequestId,
      rejectionArtifactId: rejection.artifact.id,
      rejectionArtifactSha256: rejection.artifact.sha256,
      retryNotBeforeAt: p.retryNotBeforeAt,
      errorType: p.errorType,
      errorCode: p.errorCode,
      limitKind: p.limitKind
    };
  } catch {
    return unknown;
  }
}
const REQUEST_RECOVERY = 'shengjiang.reader-request-recovery.v1',
  REQUEST_HISTORY = 'shengjiang.reader-request-history.v1';
function safeTransport(value) {
  if (!value || value.schema !== 'shengjiang.provider-transport.v1') return null;
  const out = { schema: value.schema };
  const strings = [
      'localRequestId',
      'mode',
      'protocol',
      'startedAt',
      'timeoutPhase',
      'terminationReason'
    ],
    numbers = [
      'requestBytes',
      'firstByteTimeoutMs',
      'idleTimeoutMs',
      'totalTimeoutMs',
      'bytesReceived',
      'eventCount',
      'outputCharacters',
      'reasoningCharacters',
      'toolArgumentCharacters',
      'elapsedMs',
      'httpStatus'
    ];
  for (const k of strings)
    if (
      typeof value[k] === 'string' &&
      value[k].length <= 200 &&
      /^[A-Za-z0-9_.:+-]+$/.test(value[k])
    )
      out[k] = value[k];
  for (const k of numbers) if (Number.isFinite(value[k]) && value[k] >= 0) out[k] = value[k];
  for (const k of ['complete', 'partial']) if (typeof value[k] === 'boolean') out[k] = value[k];
  out.attempts = (Array.isArray(value.attempts) ? value.attempts : []).map((a) => {
    const r = {};
    for (const k of [
      'attempt',
      'bytesReceived',
      'elapsedMs',
      'httpStatus',
      'retryAfterMs',
      'retryDelayMs'
    ])
      if (Number.isFinite(a[k]) && a[k] >= 0) r[k] = a[k];
    for (const k of ['startedAt', 'outcome', 'retrySuppressed'])
      if (typeof a[k] === 'string' && a[k].length <= 200 && /^[A-Za-z0-9_.:+-]+$/.test(a[k]))
        r[k] = a[k];
    return r;
  });
  return out;
}
function requestErrorEvidence(service, run, context, seat, prior) {
  const found = [];
  for (const candidate of service
    .artifacts(run)
    .filter(
      (a) =>
        a.stepId === 'editor_error' &&
        a.seat === seat.seat &&
        a.providerId === seat.providerId &&
        a.model === seat.model &&
        a.reviewedSha256 === context.artifactSha256 &&
        a.contextSha256 === context.contextSha256
    )) {
    const a = verified(service, run, candidate.id, candidate.sha256);
    let f;
    try {
      f = parse(a.content).scoreFailure;
    } catch {
      continue;
    }
    const t = safeTransport(f?.transport),
      start = Date.parse(prior.startedAt),
      at = Date.parse(t?.startedAt);
    if (
      f?.schema !== 'shengjiang.score-request-failure.v1' ||
      f.seat !== seat.seat ||
      f.providerId !== seat.providerId ||
      f.model !== seat.model ||
      f.artifactSha256 !== context.artifactSha256 ||
      f.contextSha256 !== context.contextSha256 ||
      f.protocolAttempt !== prior.attempt ||
      !Number.isFinite(start) ||
      !Number.isFinite(at) ||
      at < start ||
      !t ||
      t.complete !== false
    )
      continue;
    found.push({
      artifactId: a.id,
      artifactSha256: a.sha256,
      errorCode:
        typeof f.errorCode === 'string' && /^[A-Z0-9_]{1,100}$/.test(f.errorCode)
          ? f.errorCode
          : null,
      sourceCall: Number.isSafeInteger(f.sourceCall) ? f.sourceCall : null,
      transportSha256: sha(f.transport),
      transport: t
    });
  }
  return found.length === 1
    ? { ...found[0], evidenceComplete: true }
    : {
        artifactId: null,
        artifactSha256: null,
        errorCode: null,
        sourceCall: null,
        transportSha256: null,
        transport: null,
        evidenceComplete: false,
        candidateCount: found.length
      };
}
function requestBundle(service, run) {
  const pointer = run.readerSelectionPending;
  if (!selected(run) || !pointer) return null;
  const a = verified(service, run, pointer.artifactId, pointer.sha256),
    value = parse(a.content),
    context = attachCatalog(value, a);
  catalogFromContext(service, run, context);
  if (
    value.binding !== pointer.binding ||
    value.targetKey !== pointer.targetKey ||
    value.round !== pointer.round
  )
    fail('当前读者请求指针与已保存来源不符，未推断重发状态。');
  const requests = [];
  for (const [key, prior] of Object.entries(pointer.requests || {})) {
    if (
      !prior ||
      prior.seat !== Number(key) ||
      typeof prior.providerId !== 'string' ||
      typeof prior.model !== 'string'
    )
      fail('读者提交身份不完整，未推断新回执。');
    const seat = { seat: prior.seat, providerId: prior.providerId, model: prior.model },
      receipts = matchingRawArtifacts(service, run, context, seat),
      fresh = receipts.filter((r) => !(prior.responseArtifactIds || []).includes(r.id));
    let state = 'not_applicable';
    if (fresh.length) state = 'reply_saved';
    else if (rejectionReceipt(service, run, context, seat, prior)) state = 'verified_rejection';
    else if (prior.status === 'not_sent') state = 'not_sent';
    else if (prior.status === 'inflight') state = 'unknown';
    requests.push({
      seat,
      prior,
      receipts,
      fresh,
      state,
      ...(state === 'unknown'
        ? { errorEvidence: requestErrorEvidence(service, run, context, seat, prior) }
        : {})
    });
  }
  return { pointer: copy(pointer), catalog: a, value, context, requests };
}
function requestRecoveryInfo(service, run) {
  const none = {
    schema: REQUEST_RECOVERY,
    authority: 'software_runtime',
    projectId: run.projectId,
    runId: run.id,
    applicability: 'not_applicable',
    ordinaryResumeAllowed: true
  };
  if (
    !selected(run) ||
    !run.readerSelectionPending ||
    run.readerSelectionPending.status === 'responses_complete'
  )
    return none;
  try {
    const b = requestBundle(service, run);
    if (!b) return none;
    const current = b.requests.filter((x) =>
        run.editors.some(
          (s) =>
            s.seat === x.seat.seat && s.providerId === x.seat.providerId && s.model === x.seat.model
        )
      ),
      unknown = b.requests.filter((x) => x.state === 'unknown'),
      authorization = unknown.length ? newSourceAuthorization(service, run, b) : null;
    if (!current.length && !unknown.length) return none;
    const authorized = authorization?.canContinue === true,
      entries = unknown.length ? b.requests : current;
    return {
      schema: REQUEST_RECOVERY,
      authority: 'software_runtime',
      projectId: run.projectId,
      runId: run.id,
      applicability: 'reader',
      state: unknown.length
        ? authorized
          ? 'new_source_authorized'
          : 'unknown'
        : current.some((x) => x.state === 'verified_rejection')
          ? 'verified_rejection'
          : current.some((x) => x.state === 'reply_saved')
            ? 'reply_saved'
            : 'not_sent',
      ordinaryResumeAllowed: unknown.length
        ? authorized
        : !current.some((x) => x.state === 'verified_rejection'),
      readerCatalogArtifactId: b.catalog.id,
      readerCatalogArtifactSha256: b.catalog.sha256,
      artifactSha256: b.context.artifactSha256,
      contextSha256: b.context.contextSha256,
      ...(authorized ? { authorizedWork: authorization.mode } : {}),
      requests: entries.map((x) => ({
        seat: x.seat.seat,
        providerId: x.seat.providerId,
        model: x.seat.model,
        state: x.state,
        submissionOrdinal: x.prior.submissionOrdinal ?? null,
        protocolAttempt: x.prior.attempt ?? null,
        localRequestId: x.errorEvidence?.transport?.localRequestId ?? null,
        errorArtifactId: x.errorEvidence?.artifactId ?? null,
        errorArtifactSha256: x.errorEvidence?.artifactSha256 ?? null,
        newRawArtifactIds: x.fresh.map((a) => a.id),
        result: x.state === 'unknown' ? 'unknown' : null,
        billingOutcome: 'unknown'
      }))
    };
  } catch {
    return {
      schema: REQUEST_RECOVERY,
      authority: 'software_runtime',
      projectId: run.projectId,
      runId: run.id,
      applicability: 'reader',
      state: 'source_unverified',
      ordinaryResumeAllowed: false,
      requests: [],
      billingOutcome: 'unknown'
    };
  }
}
function archiveUnknownRequests(service, run, bundle = requestBundle(service, run)) {
  if (!bundle) return [];
  const refs = [];
  for (const x of bundle.requests.filter((x) => x.state === 'unknown')) {
    const pending = {
      seat: x.prior.seat,
      providerId: x.prior.providerId,
      model: x.prior.model,
      status: x.prior.status,
      submissionTrackingVersion: x.prior.submissionTrackingVersion ?? null,
      submissionOrdinal: x.prior.submissionOrdinal ?? null,
      attempt: x.prior.attempt ?? null,
      startedAt: x.prior.startedAt ?? null,
      responseArtifactIds: copy(x.prior.responseArtifactIds || []),
      submissions: (x.prior.submissions || []).map((s) => ({
        ordinal: s.ordinal ?? null,
        protocolAttempt: s.protocolAttempt ?? null,
        status: s.status ?? null,
        startedAt: s.startedAt ?? null,
        rawArtifactIds: copy(s.rawArtifactIds || []),
        rejectionArtifactId: s.rejectionArtifactId ?? null,
        rejectionArtifactSha256: s.rejectionArtifactSha256 ?? null,
        localRequestId: s.localRequestId ?? null
      }))
    };
    const identity = {
        projectId: run.projectId,
        runId: run.id,
        readerCatalogArtifactId: bundle.catalog.id,
        readerCatalogArtifactSha256: bundle.catalog.sha256,
        artifactSha256: bundle.context.artifactSha256,
        contextSha256: bundle.context.contextSha256,
        targetKey: bundle.pointer.targetKey,
        round: bundle.pointer.round,
        binding: bundle.pointer.binding,
        pending,
        errorEvidence: x.errorEvidence
      },
      historyKey = sha(identity),
      payload = {
        schema: REQUEST_HISTORY,
        authority: 'software_runtime',
        historyKey,
        ...identity,
        result: 'unknown',
        billingOutcome: 'unknown',
        serverDisposition: 'unknown',
        resolved: false
      },
      content = JSON.stringify(payload),
      existing = service
        .artifacts(run)
        .filter((a) => a.stepId === 'reader_request_history' && a.historyKey === historyKey);
    if (existing.length > 1) fail('同一未知提交存在歧义历史，未选择性覆盖。');
    let a = existing[0];
    if (a) {
      verified(service, run, a.id, a.sha256);
      if (a.content !== content) fail('未知提交历史字节变化，未覆盖旧记录。');
    } else
      a = service.add(
        run,
        'reader_request_history',
        '旧来源未确认请求 · 结果与费用仍未知',
        content,
        {
          adoptable: false,
          machineOnly: true,
          authority: 'software_runtime',
          historyKey,
          readerCatalogArtifactId: bundle.catalog.id,
          seat: x.seat.seat,
          providerId: x.seat.providerId,
          model: x.seat.model
        }
      );
    refs.push({ artifactId: a.id, sha256: a.sha256, historyKey, seat: x.seat.seat });
  }
  return refs;
}
function newSourceAuthorization(service, run, bundle) {
  const grant = run.readerNewSourceAuthorization;
  if (
    !grant ||
    grant.readerCatalogArtifactId !== bundle.catalog.id ||
    grant.readerCatalogArtifactSha256 !== bundle.catalog.sha256
  )
    return null;
  const event = verified(service, run, grant.eventArtifactId, grant.eventArtifactSha256);
  if (grant.mode === 'body_revision') {
    if (
      event.stepId !== 'user_feedback' ||
      sha(event.content) !== grant.instructionSha256 ||
      run.revisionScope?.instructionSha256 !== grant.instructionSha256 ||
      sha(run.revisionScope) !== grant.revisionScopeSha256 ||
      !Array.isArray(grant.sourceChapters) ||
      !grant.sourceChapters.length
    )
      fail('正文新来源授权与实际反馈或冻结范围不同，未重发。');
    const changed = grant.sourceChapters.some((s) =>
        run.chapters?.some(
          (c) => c.number === s.number && c.sha256 !== s.sha256 && sha(c.text) === c.sha256
        )
      ),
      pending =
        typeof run.revisionInstruction === 'string' &&
        sha(run.revisionInstruction) === grant.instructionSha256;
    return { mode: 'body_revision', canContinue: changed || pending, changedBody: changed };
  }
  if (grant.mode === 'editor_rebinding') {
    const v = parse(event.content);
    if (
      event.stepId !== 'editor_rebinding' ||
      v.source !== 'explicit_writing_resume_editors' ||
      v.editorBindingSha256 !== run.editorBindingSha256 ||
      sha(v.currentEditors) !== sha(run.editors) ||
      v.connectionFingerprintAuthority !== 'software_runtime' ||
      !Array.isArray(v.previousConnectionFingerprints) ||
      !Array.isArray(v.currentConnectionFingerprints) ||
      !v.currentEditors.some((e) =>
        v.previousEditors.some((old) => {
          const before = v.previousConnectionFingerprints.find((x) => x.seat === old.seat)?.sha256,
            after = v.currentConnectionFingerprints.find((x) => x.seat === e.seat)?.sha256;
          return (
            old.seat === e.seat &&
            (old.providerId !== e.providerId || old.model !== e.model) &&
            /^[a-f0-9]{64}$/.test(before || '') &&
            /^[a-f0-9]{64}$/.test(after || '') &&
            after === run.providerFingerprints?.[e.providerId] &&
            before !== after
          );
        })
      )
    )
      fail('没有实际更换编辑模型，未以称呼或相同配置重发未知请求。');
    return { mode: 'editor_rebinding', canContinue: true };
  }
  fail('未知审读缺少实际新来源授权，未重发。');
}
function assertNewSourceAuthorization(service, run, context, bundle) {
  const auth = newSourceAuthorization(service, run, bundle);
  if (
    !auth?.canContinue ||
    (auth.mode === 'body_revision' &&
      (!auth.changedBody || context.artifactSha256 === bundle.context.artifactSha256))
  )
    throw Object.assign(
      new Error(
        '旧读者请求结果仍未知。返修工作可以按已冻结授权继续，但尚未形成实际新稿时，不能只追加要求或换上下文重发审读。'
      ),
      { code: 'WRITING_READER_SOURCE_UNCERTAIN' }
    );
}
function rawResponses(service, run, context, seat) {
  if (!context.readerCatalogArtifactId) return [];
  catalogFromContext(service, run, context);
  const result = matchingRawArtifacts(service, run, context, seat);
  for (const a of result) {
    verified(service, run, a.id, a.sha256);
    if (a.incomplete === true) fail('原始评分回执明确未完整结束，未解析或重发。');
  }
  if (result.length > 2) fail('同一席同版读者目录已有超过两份原始回复，未选择性移签或继续计费。');
  assertReceipt(service, run, context, seat, result);
  return result;
}
async function model(service, run, seat, context, work) {
  const receipts = rawResponses(service, run, context, seat),
    prior = pendingRequest(run, context, seat),
    attempt = receipts.length + 1;
  if (attempt > 2) fail('同席同版已有两份完整raw，未提交第三份协议答复。');
  const submissions = copy(prior?.submissions || []),
    ordinal = (prior?.submissionOrdinal ?? prior?.attempt ?? 0) + 1;
  if (submissions.length && prior.retryAuthorization)
    submissions.at(-1).manualRetryAuthorization = copy(prior.retryAuthorization);
  if (
    submissions.length &&
    receipts.some((a) => !(prior.responseArtifactIds || []).includes(a.id))
  ) {
    submissions.at(-1).status = 'raw_received';
    submissions.at(-1).rawArtifactIds = receipts
      .filter((a) => !(prior.responseArtifactIds || []).includes(a.id))
      .map((a) => a.id);
  }
  submissions.push({
    ordinal,
    protocolAttempt: attempt,
    status: 'inflight',
    startedAt: new Date().toISOString()
  });
  const pointer = run.readerSelectionPending;
  pointer.requests ||= {};
  const request = (pointer.requests[String(seat.seat)] = {
    seat: seat.seat,
    providerId: seat.providerId,
    model: seat.model,
    attempt,
    submissionTrackingVersion: SUBMISSIONS,
    submissionOrdinal: ordinal,
    submissions,
    ...(prior && !prior.submissionTrackingVersion ? { legacyPriorRequest: copy(prior) } : {}),
    status: 'inflight',
    responseArtifactIds: receipts.map((a) => a.id),
    startedAt: new Date().toISOString()
  });
  service.write(run);
  try {
    return await work();
  } catch (error) {
    const proof = verifiedRejectedNoGeneration(error);
    if (proof) {
      const payload = {
          schema: 'shengjiang.reader-provider-rejection.v1',
          projectId: run.projectId,
          runId: run.id,
          seat: seat.seat,
          providerId: seat.providerId,
          providerName: seat.displayName || seat.name || seat.providerId,
          model: seat.model,
          readerCatalogArtifactId: context.readerCatalogArtifactId,
          readerCatalogArtifactSha256: context.readerCatalogArtifactSha256,
          artifactSha256: context.artifactSha256,
          contextSha256: context.contextSha256,
          submissionOrdinal: ordinal,
          protocolAttempt: attempt,
          errorCode: error.code,
          proof,
          transport: copy(error.transport)
        },
        a = service.add(
          run,
          'provider_rejection',
          '服务商完整拒绝回执（不是模型答复）',
          JSON.stringify(payload),
          {
            adoptable: false,
            machineOnly: true,
            authority: 'software_runtime',
            seat: seat.seat,
            providerId: seat.providerId,
            model: seat.model,
            readerCatalogArtifactId: context.readerCatalogArtifactId,
            submissionOrdinal: ordinal
          }
        );
      request.status = 'rejected_no_generation';
      request.rejectionArtifactId = a.id;
      request.rejectionArtifactSha256 = a.sha256;
      Object.assign(request.submissions.at(-1), {
        status: 'rejected_no_generation',
        rejectionArtifactId: a.id,
        rejectionArtifactSha256: a.sha256,
        localRequestId: proof.localRequestId
      });
      service.write(run);
    } else if (
      error.outputMode === 'not_sent' &&
      !error.partialArtifactId &&
      !error.partialResponse?.text &&
      !error.transport?.bytesReceived &&
      !(error.transport?.attempts || []).some((a) => a.httpStatus)
    ) {
      request.status = 'not_sent';
      request.submissions.at(-1).status = 'not_sent';
      service.write(run);
    }
    throw error;
  }
}
function normalize(service, run, raw, context) {
  const value = catalogFromContext(service, run, context);
  return normalizeReaderSourceSelections(parse(raw), value.catalog, expected(run, context));
}
function materialize(service, run, { rawArtifact, report, resolution, context, seat }) {
  const raw = verified(service, run, rawArtifact.id, rawArtifact.sha256);
  if (
    raw.stepId !== 'editor_report_raw' ||
    raw.readerCatalogArtifactId !== context.readerCatalogArtifactId ||
    raw.readerCatalogArtifactSha256 !== context.readerCatalogArtifactSha256 ||
    raw.reviewedSha256 !== context.artifactSha256 ||
    raw.contextSha256 !== context.contextSha256 ||
    raw.seat !== seat.seat ||
    raw.providerId !== seat.providerId ||
    raw.model !== seat.model
  )
    fail('读者来源解析缺少当前席的真实原始回复。');
  const resolved = normalize(service, run, raw.content, context);
  if (sha(resolved.report) !== sha(report) || sha(resolved.resolution) !== sha(resolution))
    fail('内部报告不是当前原始回答与目录的确定性解析结果。');
  const payload = {
    ...resolution,
    rawResponseArtifactId: raw.id,
    rawResponseSha256: raw.sha256,
    catalogArtifactId: context.readerCatalogArtifactId,
    catalogArtifactSha256: context.readerCatalogArtifactSha256
  };
  const all = service.artifacts(run),
    existingRes = all.filter(
      (a) => a.stepId === 'reader_source_resolution' && a.rawResponseArtifactId === raw.id
    );
  if (existingRes.length > 1) fail('同一实际回复存在多份歧义引用解析记录。');
  let res = existingRes[0];
  if (res) {
    verified(service, run, res.id, res.sha256);
    if (sha(parse(res.content)) !== sha(payload)) fail('原始回复的引用解析记录已变化。');
  } else {
    const content = JSON.stringify(payload);
    res = service.add(run, 'reader_source_resolution', '读者引文的软件解析记录', content, {
      adoptable: false,
      machineOnly: true,
      authority: 'software_runtime',
      rawResponseArtifactId: raw.id,
      rawResponseSha256: raw.sha256,
      readerCatalogArtifactId: context.readerCatalogArtifactId,
      reviewedSha256: context.artifactSha256,
      contextSha256: context.contextSha256,
      quoteCount: resolution.quoteResolutions.length,
      contentCharacters: content.length
    });
  }
  const existing = all.filter(
    (a) => a.stepId === 'editor_report' && a.rawResponseArtifactId === raw.id
  );
  if (existing.length > 1) fail('同一原始回答存在多份歧义内部报告。');
  if (existing[0]) {
    const a = existing[0];
    verified(service, run, a.id, a.sha256);
    if (a.content !== JSON.stringify(report) || a.readerResolutionArtifactId !== res.id)
      fail('已解析报告与实际raw或解析记录不同。');
    return a;
  }
  return service.add(
    run,
    'editor_report',
    '第' + seat.seat + '席阅读报告 · 原句由软件解析',
    JSON.stringify(report),
    {
      providerId: seat.providerId,
      model: seat.model,
      seat: seat.seat,
      adoptable: false,
      scoreRound: raw.scoreRound,
      feedbackTargetKey: raw.feedbackTargetKey,
      feedbackHistorySha256: raw.feedbackHistorySha256,
      reviewedSha256: context.artifactSha256,
      contextSha256: context.contextSha256,
      scoreProtocol: 'shengjiang.editor-report.v2',
      readerReviewContract: READER_SOURCE_SELECTION_SCHEMA,
      derivedFromRaw: true,
      authority: 'software_runtime',
      modelJudgmentFieldsUnmodified: true,
      modelVerbatimCopyClaimed: false,
      rawResponseArtifactId: raw.id,
      rawResponseSha256: raw.sha256,
      readerCatalogArtifactId: context.readerCatalogArtifactId,
      readerCatalogArtifactSha256: context.readerCatalogArtifactSha256,
      readerResolutionArtifactId: res.id,
      readerResolutionArtifactSha256: res.sha256,
      validVote: false
    }
  );
}
function verifyParsed(service, run, a, { body, contextSha256, history } = {}) {
  if (
    selected(run) &&
    a.stepId === 'editor_report' &&
    a.readerReviewContract !== READER_SOURCE_SELECTION_SCHEMA
  )
    fail('本轮新任务缺少选择协议的实际raw与软件解析记录，未把旧literal报告静默升级。');
  if (a.readerReviewContract !== READER_SOURCE_SELECTION_SCHEMA && !a.derivedFromRaw)
    return parse(a.content);
  const ca = verified(service, run, a.readerCatalogArtifactId, a.readerCatalogArtifactSha256),
    value = parse(ca.content),
    context = attachCatalog(value, ca);
  if (
    (body !== undefined && body !== context.body) ||
    (contextSha256 !== undefined && contextSha256 !== context.contextSha256) ||
    (history !== undefined && sha(history) !== sha(context.previousReaderObservations ?? null))
  )
    fail('内部读者报告与当前实际受审范围或历史来源不一致。');
  const raw = verified(service, run, a.rawResponseArtifactId, a.rawResponseSha256);
  if (
    raw.stepId !== 'editor_report_raw' ||
    raw.seat !== a.seat ||
    raw.model !== a.model ||
    raw.providerId !== a.providerId ||
    raw.readerCatalogArtifactId !== ca.id ||
    raw.readerCatalogArtifactSha256 !== ca.sha256 ||
    raw.reviewedSha256 !== context.artifactSha256 ||
    raw.contextSha256 !== context.contextSha256 ||
    a.reviewedSha256 !== context.artifactSha256 ||
    a.contextSha256 !== context.contextSha256
  )
    fail('内部报告的原始模型回复身份不一致。');
  const normalized = normalize(service, run, raw.content, context),
    res = verified(service, run, a.readerResolutionArtifactId, a.readerResolutionArtifactSha256),
    payload = {
      ...normalized.resolution,
      rawResponseArtifactId: raw.id,
      rawResponseSha256: raw.sha256,
      catalogArtifactId: ca.id,
      catalogArtifactSha256: ca.sha256
    };
  if (
    res.stepId !== 'reader_source_resolution' ||
    sha(parse(res.content)) !== sha(payload) ||
    a.content !== JSON.stringify(normalized.report) ||
    a.authority !== 'software_runtime' ||
    a.derivedFromRaw !== true
  )
    fail('原始回复、目录、解析记录和内部报告无法相互逐字验证。');
  return normalized.report;
}
function historyArtifacts(service, run) {
  const all = service.artifacts(run);
  for (const a of all)
    if (
      a.stepId === 'editor_report' &&
      (a.readerReviewContract === READER_SOURCE_SELECTION_SCHEMA || a.derivedFromRaw)
    )
      verifyParsed(service, run, a);
  return all;
}
function legacyInstruction() {
  return '本轮readerReview使用context.readerSelectionContract的新选择协议：只给readerReview:{selection:{firstResistance,checks,historyResponses}}，不在readerReview回抄schema/SHA/quote/relatedQuotes/observationId。各项选择context.readerSourceCatalog.quotes内的quoteId，对照片段用relatedQuoteIds（最多2）；历史回应从readerSourceCatalog.history选observationRef，逐项覆盖。完整语义模板见readerSelectionContract.template，所有判断都要由你阅读实际完整body作出，目录仅定位，不能代替原文。firstResistance先指出首处想跳读、困惑或期待落空；确无阻力decision=none仍选实际承担阅读任务的片段；checks恰好voice、momentum、payoff三轴，看具体人物欲望与互相回应、净变化与当前到期承诺，不靠分数、句式计数或后文作用免责。decision/reason/impact必须真实具体，不按问题配额编造。firstResistance可none/optional/issue；checks可keep/optional/issue；历史按每项allowedDecisions真实选择，同SHA不能resolved，旧实质问题不能降为optional。实质阻力用issue并在issues中标P0/P1；纯取舍才optional并在advisories标P2/P3，必须issueId指向本报告真实对应原句的问题。必要时relatedQuoteIds选该问题anchor所在原句，不挂无关问题；非问题判断不填issueId。reason<=1200、impact<=800字符，relatedQuoteIds可空，historyResponses无历史时[]。其余评分、issues/advisories.quote和补丁格式照原合同，不改正文；程序仅从实际保存的目录解析引文，不声称你逐字复制，更不能替你证明文学质量或作者通过。';
}
function anchorInstruction() {
  return '本轮templateVersion=3，readerReview仍只输出{selection:{firstResistance,checks,historyResponses}}，不在readerReview回抄schema/SHA/quote/relatedQuotes/observationId或软件解析字段。firstResistance和每个检查/历史回应必须选择当前readerSourceCatalog内quoteId，给出真实decision以及非空reason；reason须把自己的判断、具体依据和对理解、兴趣或人物感受的阅读影响一起说清，不另填重复文字。impact为可选字段，缺失或空白只表示未单独提供，软件不会从reason复制、补写或据此宣称已完成审读；若提供须为字符串，不超过800字符且不含空字符。checks恰好voice、momentum、payoff三轴，历史用observationRef完整逐项覆盖给定观察，遵守其allowedDecisions。同SHA不能resolved，旧实质问题不能降为optional，不以高分或后文有作用免除当前实质问题。firstResistance可none/optional/issue；checks可keep/optional/issue；历史可still-applies/resolved/counterevidence/optional。issueId必须由你明确选择本报告同一问题的唯一编号；它声明本项当前来源与该问题有关，问题自身issues/advisories.quote是该问题的唯一anchor来源，必须为同版body连续原句。两端引文可以位于不同段或章，不要求文字重叠，也不要求在relatedQuoteIds重复填写问题anchor；relatedQuoteIds仅在你需要额外对照时选最多两条真实来源。软件只按你已给出的issueId查自身anchor并核两端逐字真实性，保存model_asserted_same_issue，不能替你证明语义相关。不要挂无关问题；不相关就真实纠正判断或关联，不能靠复制anchor制造语义成立。reason<=1200字符，历史为空时historyResponses=[]；其余真实score、coverage、issues/advisories严重度、慢校与反馈处置合同保持，不删或降级已有实质问题，不改正文，不冒称文学合格或作者通过。';
}
function instruction(value = 3) {
  const version =
    typeof value === 'object' && value !== null ? (value.templateVersion ?? 1) : value;
  if (version === 1) return legacyInstruction();
  if (![2, 3].includes(version)) fail('读者选择指令版本未知，未改用当前指令。');
  const text =
    readerIssueReferenceInstruction() +
    '\n' +
    (version === 3 ? anchorInstruction() : legacyInstruction());
  if (typeof value === 'object' && value.instructionSha256 !== sha(text))
    fail('读者选择指令与冻结合同不符，未改用当前指令。');
  return text;
}
module.exports = {
  READER_SOURCE_SELECTION_SCHEMA,
  selected,
  prepareContext,
  restoreContext,
  completeContext,
  rawResponses,
  model,
  normalize,
  authorizeRejectedRetry,
  rejectionRecoveryInfo,
  requestRecoveryInfo,
  archiveUnknownRequests,
  materialize,
  verifyParsed,
  historyArtifacts,
  instruction
};
