'use strict';

// Chat navigation is deliberately different from a manuscript review. The UI's
// public task remains unchanged; only the model-facing list/get response is an
// explicit index. Complete returned records are frozen separately, never cut and
// presented as a complete reading of the work.
const { materialHash } = require('./context-capsule.cjs');
const { selected: isShortWorkbench } = require('./writing-short-workbench.cjs');
const scalar = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
function pick(value, keys) {
  return Object.fromEntries(
    keys
      .filter((k) => value && value[k] !== undefined && scalar(value[k]))
      .map((k) => [k, value[k]])
  );
}
const TASK = [
  'id',
  'projectId',
  'kind',
  'name',
  'status',
  'stage',
  'currentStep',
  'message',
  'errorCode',
  'error',
  'createdAt',
  'updatedAt',
  'startedAt',
  'finishedAt',
  'canResume',
  'canVerifyStateOnly',
  'chapterCount',
  'targetChapterCount',
  'callCount',
  'volumeNumber',
  'volumeStart',
  'volumeEnd',
  'adoptedSha',
  'deliveryArtifactId',
  'bookReviewCompleted',
  'workflowStateNote'
];
const QUALITY = [
  'schema',
  'reviewMode',
  'scale',
  'threshold',
  'comparison',
  'selectedEditors',
  'requiredPasses',
  'requiredEditors',
  'passedEditors',
  'allScoresPassed',
  'scoreGatePassed',
  'round',
  'reviewScope',
  'reviewedSha256',
  'artifactSha256',
  'contextSha256',
  'unappliedFeedbackPreserved',
  'unappliedFeedbackCount',
  'feedbackCountScope',
  'historicalFeedbackPreserved',
  'allFeedbackResolved',
  'feedbackResolutionClaimed',
  'substantiveFeedbackResolved',
  'unresolvedSubstantiveCount',
  'modelOnly',
  'automated',
  'humanReviewed',
  'authorApproved',
  'modelReviewPassed'
];
function qualityIndex(value) {
  if (!value || typeof value !== 'object') return value ?? null;
  const result = pick(value, QUALITY);
  for (const key of ['selectedEditors', 'requiredEditors', 'passedEditors'])
    if (Array.isArray(value[key])) result[key] = value[key].filter(scalar);
  if (Array.isArray(value.scores))
    result.scores = value.scores.map((score) =>
      pick(score, [
        'seat',
        'role',
        'score',
        'valid',
        'meetsThreshold',
        'reportArtifactId',
        'reportedScope'
      ])
    );
  if (value.contractChecks) {
    result.contractChecks = {
      ...pick(value.contractChecks, ['valid']),
      metrics: pick(value.contractChecks.metrics, Object.keys(value.contractChecks.metrics || {})),
      blockingCount: Array.isArray(value.contractChecks.blocking)
        ? value.contractChecks.blocking.length
        : 0
    };
  }
  for (const key of [
    'pendingSubstantiveFeedback',
    'historicalFeedback',
    'feedbackDecisions',
    'feedbackDecisionRecords',
    'reportFeedbackDecisionErrors'
  ])
    if (Array.isArray(value[key])) result[key + 'Count'] = value[key].length;
  return result;
}
function shortQualityIndex(value, detail) {
  if (!value || typeof value !== 'object') return value ?? null;
  const result = pick(value, [
    'artifactSha256',
    'reviewedSha256',
    'modelReviewPassed',
    'authorApproved'
  ]);
  const review = value.shortReview;
  if (review && ['passed', 'issues', 'unavailable'].includes(review.status)) {
    const issues = Array.isArray(review.issues)
      ? review.issues.filter((issue) => typeof issue === 'string' && issue.trim())
      : [];
    result.shortReview = {
      ...pick(review, ['status', 'artifactSha256', 'repairStatus']),
      issueCount: issues.length,
      ...(detail ? { issues: issues.slice(0, 6) } : {})
    };
  }
  return result;
}
function currentShortRevision(task) {
  const revision = task.shortRevisionResult;
  if (
    task.status !== 'ready_for_user' ||
    !task.deliveryArtifactId ||
    !['applied', 'retained_original', 'no_changes_needed'].includes(revision?.status)
  )
    return;
  const candidateUpdated = revision.status === 'applied';
  const expectedDelivery = candidateUpdated
    ? revision.deliveryArtifactId
    : revision.sourceDeliveryArtifactId;
  if (task.deliveryArtifactId !== expectedDelivery) return;
  return {
    ...pick(revision, ['status', 'reviewArtifactId']),
    candidateUpdated,
    issueCount: Array.isArray(revision.issues)
      ? revision.issues.filter((issue) => typeof issue === 'string' && issue.trim()).length
      : 0
  };
}
function taskIndex(task, { detail = false, prefix = 'writing' } = {}) {
  const out = pick(task, TASK),
    input = task.input || {},
    shortWorkbench = isShortWorkbench(task);
  if (task.error && typeof task.error === 'object')
    out.error = pick(task.error, ['code', 'message', 'category', 'retryable']);
  if (!out.kind && input.kind) out.kind = input.kind;
  out.input = pick(input, [
    'kind',
    'name',
    'market',
    'targetMarket',
    'textLanguage',
    'countUnit',
    'minWords',
    'maxWords',
    'chapterCount',
    'targetWords',
    'targetVolumes',
    'executionMode',
    ...(shortWorkbench ? ['shortWorkflowVersion'] : ['approvalMode'])
  ]);
  if (!shortWorkbench && input.chapterContract)
    out.input.chapterContract = pick(input.chapterContract, Object.keys(input.chapterContract));
  if (!shortWorkbench && task.approvedFirstHalf)
    out.approvedFirstHalf = {
      ...pick(task.approvedFirstHalf, ['artifactId', 'sha256', 'at', 'approvedAt', 'source']),
      confirmed: true,
      protectedChapterCount: Array.isArray(task.approvedFirstHalf.chapters)
        ? task.approvedFirstHalf.chapters.length
        : undefined
    };
  if (!shortWorkbench && task.shortReviewRecovery)
    out.shortReviewRecovery = pick(task.shortReviewRecovery, [
      'scope',
      'phase',
      'step',
      'round',
      'targetKey',
      'resumeAllowed',
      'reviewScope',
      'artifactId',
      'sha256',
      'artifactSha256',
      'contextSha256'
    ]);
  out.currentState = {
    observedAt: new Date().toISOString(),
    taskUpdatedAt: task.updatedAt || null,
    status: task.status,
    currentStep: task.currentStep || null,
    ...(shortWorkbench
      ? {
          reviewMeaning:
            'quality.shortReview 是当前交付候选对应的终审。lastShortRevision 是最近一次返修的结果。candidateUpdated 为 false 时，当前候选仍对应原稿终审，返修复核以 lastShortRevision 为准。作者采用以实际记录为准。'
        }
      : {
          reviewScope: task.quality?.reviewScope || task.shortReviewRecovery?.scope || null,
          firstHalfAuthorConfirmed: !!task.approvedFirstHalf,
          awaitingAuthorApproval: !!task.awaitingApproval,
          scoreMeaning:
            'quality.scores 仅属于 quality.reviewScope / round / reviewedSha256 对应的审读，不是整部作品或其他阶段的分数。历史工件与历史聊天不能覆盖这里的当前状态。'
        })
  };
  if (
    (!shortWorkbench || task.canResume === true) &&
    /CONTEXT_(?:NEEDS_SPLIT|TOO_LARGE)/.test(task.error?.code || task.errorCode || '')
  )
    out.recoveryCapability = {
      source: 'current_software_capability_not_a_completion_receipt',
      preferredAction: 'retry_current_step',
      scopeChanged: false,
      recoveryAlreadyCompleted: false,
      notice: shortWorkbench
        ? '本轮停在未完成步骤。可以沿用本轮模型和已保存材料恢复。是否恢复以明确执行回执为准。'
        : '这是历史窗口失败记录，不代表当前软件仍需同样体积的输入。当前受管流程支持先无损整理重复结构、按完整原文分批恢复，优先在原任务、原模型、原稿和原批准边界下重试未完成步骤。只读询问仅说明可恢复，不启动。不能默认要求用户换模型、缩小创作范围或删正文；只有当前恢复实际证明必需规则或受保护材料本身超过硬窗口时，才解释容量限制及有证据的下一步。'
    };
  if (!shortWorkbench && task.awaitingApproval !== undefined)
    out.awaitingApproval =
      typeof task.awaitingApproval === 'object'
        ? pick(task.awaitingApproval, ['artifactId', 'sha256', 'title', 'type', 'gate', 'stage'])
        : task.awaitingApproval;
  if (task.quality !== undefined)
    out.quality = shortWorkbench
      ? shortQualityIndex(task.quality, detail)
      : qualityIndex(task.quality);
  if (shortWorkbench) {
    const revision = currentShortRevision(task);
    if (revision) out.lastShortRevision = revision;
  }
  if (!shortWorkbench && task.issueSummary)
    out.issueSummary = {
      ...pick(task.issueSummary, ['unresolved', 'total']),
      returnedIssueCount: Array.isArray(task.issueSummary.items)
        ? task.issueSummary.items.length
        : 0,
      detailsIncluded: false
    };
  const artifacts = Array.isArray(task.artifacts) ? task.artifacts : [];
  out.artifactCount = artifacts.length;
  out.detailRead = {
    command: prefix + '.get',
    arguments: { projectId: task.projectId, id: task.id }
  };
  if (detail) {
    out.steps = (task.steps || []).map((step) => ({
      ...pick(step, [
        'id',
        'title',
        'message',
        'status',
        'effectiveStatus',
        'isCurrentStep',
        'currentAttempt',
        'artifactId',
        'startedAt',
        'completedAt',
        'errorCode',
        'error'
      ]),
      ...(step.error && typeof step.error === 'object'
        ? { error: pick(step.error, ['code', 'message', 'category', 'retryable']) }
        : {}),
      ...(step.history ? { historicalMetadataIncluded: false } : {})
    }));
    out.artifacts = artifacts.map((a) =>
      pick(a, [
        'id',
        'runId',
        'projectId',
        'stepId',
        'title',
        'kind',
        'sha256',
        'createdAt',
        'characters',
        'sourceSha256',
        'artifactSha256',
        'contextSha256',
        'modelOnly',
        'humanReviewed',
        'authorApproved',
        'adoptable'
      ])
    );
    out.approvals = (task.approvals || []).map((a) =>
      pick(a, ['artifactId', 'sha256', 'type', 'at', 'approvedAt', 'source'])
    );
    if (task.longform)
      out.longform = pick(task.longform, [
        'schema',
        'currentVolume',
        'phase',
        'stage',
        'currentChapter',
        'targetVolumes',
        'targetWords'
      ]);
    out.readCommands = {
      artifact: {
        command: prefix + '.artifact',
        arguments: {
          projectId: task.projectId,
          id: task.id,
          artifactId: '从 artifacts 选择实际 id'
        }
      },
      manuscript: {
        command: prefix + '.manuscript',
        arguments: {
          projectId: task.projectId,
          id: task.id,
          part: shortWorkbench ? 'body 或 full' : 'first_half 或 second_half 或 body 或 full'
        }
      }
    };
  }
  return out;
}
function projectWritingResult(command, result, { archive } = {}) {
  const list = command.endsWith('.list'),
    prefix = command.startsWith('longform.') ? 'longform' : 'writing',
    hasShortWorkbench = list
      ? (result.items || []).some(isShortWorkbench)
      : isShortWorkbench(result),
    view = list
      ? {
          items: (result.items || []).map((task) => taskIndex(task, { prefix })),
          returnedCount: (result.items || []).length
        }
      : taskIndex(result, { detail: true, prefix });
  return {
    ...view,
    schema: 'shengjiang.assistant-writing-index.v1',
    sourceSha256: materialHash(result),
    ...(archive ? { archiveRef: archive(result) } : {}),
    fullTextIncluded: false,
    readCoverage: list ? 'task_directory_only' : 'task_status_and_artifact_directory_only',
    notice: hasShortWorkbench
      ? '这是任务状态与工件目录。请分别依据 quality.shortReview 和 lastShortRevision 判断当前候选的终审与最近一次返修结果。writing.get 可查看终审状态及部分具体问题。完整终审意见见对应版本的终审工件，阅读正文可使用 manuscript，省略的任务记录可从本轮归档读取。'
      : '这是当前任务状态与工件目录，未包含正文、方案全文、技能审计或完整审读讨论，不能据此声称通读、审读通过或作者批准。writing.get / longform.get 可查看任务状态与全部返回工件目录；需原文时按实际工件 ID 使用 artifact 或 manuscript。省略的任务记录完整保留在本轮归档，可用 assistant.context.read 分段读取。计数与评分保留来源值，不代表问题已解决。'
  };
}
module.exports = { projectWritingResult, taskIndex };
