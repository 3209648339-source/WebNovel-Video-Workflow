'use strict';
// Only new short tasks opt in. Identity is software-owned; model text is never
// normalized into a matching quote, and all edits are validated before applying.
const { createHash } = require('node:crypto');
const { verifiedRejectedNoGeneration } = require('./provider-transport.cjs');
const reviewRecovery = require('./writing-review-recovery.cjs');
const PLAN_PATCH_PROTOCOL = 'shengjiang.plan-patch.v1';
const REQUEST = 'shengjiang.plan-patch-request.v1',
  RECOVERY = 'shengjiang.plan-patch-recovery.v1';
const hash = (v) =>
  createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v ?? null))
    .digest('hex');
const copy = (v) => JSON.parse(JSON.stringify(v)),
  object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const selected = (run) =>
  run?.input?.kind === 'short' && run.planPatchProtocolVersion === PLAN_PATCH_PROTOCOL;
function fail(code, message, details) {
  throw Object.assign(new Error(message), {
    code,
    category: 'writing',
    ...(details ? { details } : {})
  });
}
function check(signal) {
  if (signal?.aborted) fail('WRITING_CANCELLED', '方案修补已停止，完整迟到原答保留但未采用。');
}
function verified(run, lookup, id, expected) {
  let a;
  try {
    a = lookup(id);
  } catch {}
  if (
    !a ||
    a.projectId !== run.projectId ||
    a.runId !== run.id ||
    typeof a.content !== 'string' ||
    a.sha256 !== hash(a.content) ||
    (expected && a.sha256 !== expected)
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '方案修补的真实来源、身份或工件字节不符，未重发请求。');
  return a;
}
function fingerprint(run) {
  return hash({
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
    refreshPackaging: !!run.refreshPackaging
  });
}
function operationId(run) {
  const value = Object.keys(run.resumeReceipts || {}).at(-1) || run.requestId;
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;
}
function requiresExactPatch(artifact) {
  return artifact?.internalPlanning?.complete === true || artifact?.internalPlanningRepair === true;
}
function assertBoundedPatch(raw, patch) {
  if (
    Object.hasOwn(patch, 'content') ||
    !Array.isArray(patch.replacements) ||
    !patch.replacements.length ||
    patch.replacements.length > 24 ||
    raw.length > 12000 ||
    patch.replacements.some(
      (p) =>
        typeof p?.quote !== 'string' ||
        typeof p?.replacement !== 'string' ||
        p.quote.length > 2000 ||
        p.replacement.length > 2000
    )
  )
    fail(
      'WRITING_REVIEW',
      '内部任务组装的方案只能返回有界精确补丁，不能重写完整方案；本轮最多24处，每处原句与替换各不超过2000字符，答复最多12000字符。'
    );
}
function responseContract(type, exactOnly = false) {
  return {
    schema: 'shengjiang.plan-patch-response.v1',
    authority: 'software_runtime',
    expectedResponseRole: 'plan_patch',
    planType: type,
    sourceAuthority: 'current_body_only',
    readOnlyUpstream: [
      'author',
      'reader',
      'proposal_when_not_current_body',
      'reports_unverified_quotes'
    ],
    alternatives: [
      {
        replacements: [{ quote: '当前body唯一连续真实原句', replacement: '该处实际修后内容' }],
        changes: []
      },
      ...(exactOnly ? [] : [{ content: '完整修后当前阶段方案' }])
    ],
    limits: exactOnly
      ? {
          responseCharacters: 12000,
          planCharacters: 200000,
          replacements: 24,
          quoteCharacters: 2000,
          replacementCharacters: 2000
        }
      : { responseCharacters: 250000, planCharacters: 200000, replacements: 200 },
    notice:
      (exactOnly
        ? '仅使用有界replacements，不得输出content或复制整份方案。'
        : '两种格式只选一种。') +
      '此步修补当前阶段方案，不生成小说正文、导语或新增章节；方案字符数不等于正文篇幅。模型须真实重读报告和body，不能将只读上游句子当受改原句。'
  };
}
function safeError(error) {
  const keys = [
    'schema',
    'localRequestId',
    'protocol',
    'mode',
    'startedAt',
    'httpStatus',
    'complete',
    'partial',
    'bytesReceived',
    'eventCount',
    'outputCharacters',
    'reasoningCharacters',
    'toolArgumentCharacters',
    'requestBytes',
    'rejection',
    'attempts'
  ];
  return {
    code:
      typeof error?.code === 'string' && /^[A-Z0-9_]{1,100}$/.test(error.code)
        ? error.code
        : 'WRITING_PLAN_PATCH_FAILED',
    ...(error?.outputMode ? { outputMode: error.outputMode } : {}),
    ...(error?.partialArtifactId ? { partialArtifactId: error.partialArtifactId } : {}),
    ...(error?.partialResponse !== undefined ? { partialResponse: { present: true } } : {}),
    ...(error?.transport
      ? {
          transport: Object.fromEntries(
            keys
              .filter((k) => error.transport[k] !== undefined)
              .map((k) => [k, copy(error.transport[k])])
          )
        }
      : {})
  };
}
function notSent(error) {
  const t = error?.transport;
  return (
    error?.outputMode === 'not_sent' &&
    !error.partialArtifactId &&
    !error.partialResponse &&
    (!t ||
      (t.complete === false &&
        t.partial === false &&
        !t.bytesReceived &&
        !t.eventCount &&
        !t.outputCharacters &&
        !t.reasoningCharacters &&
        !t.toolArgumentCharacters &&
        !t.httpStatus &&
        !(t.attempts || []).some((a) => a.httpStatus || a.bytesReceived)))
  );
}
function isPartial(error) {
  return !!(
    error?.partialArtifactId ||
    error?.partialResponse ||
    error?.transport?.partial ||
    error?.outputMode === 'partial'
  );
}
function parse(raw) {
  if (typeof raw !== 'string' || raw.length > 250000)
    fail('WRITING_REVIEW', '方案实质修稿未返回完整有效文本。');
  try {
    const value = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
    if (!object(value)) fail('WRITING_REVIEW', '方案实质修稿必须为JSON对象。');
    return value;
  } catch (error) {
    if (error.code === 'WRITING_REVIEW') throw error;
    fail('WRITING_REVIEW', '方案实质修稿未返回有效JSON，原响应已保存。');
  }
}
function diagnostic(raw, body, scopeContext, error) {
  const errors = [];
  let patch;
  try {
    patch = parse(raw);
  } catch {
    errors.push({ path: '$', expected: 'complete JSON object', receivedShape: typeof raw });
  }
  if (patch) {
    if (Object.hasOwn(patch, 'replacements') && Object.hasOwn(patch, 'content'))
      errors.push({
        path: '$',
        expected: 'exactly one of replacements/content',
        receivedShape: 'both fields'
      });
    if (Object.hasOwn(patch, 'replacements')) {
      if (
        !Array.isArray(patch.replacements) ||
        !patch.replacements.length ||
        patch.replacements.length > 200
      )
        errors.push({
          path: '$.replacements',
          expected: 'array of 1..200 exact nonoverlapping edits',
          receivedShape: Array.isArray(patch.replacements)
            ? patch.replacements.length
            : typeof patch.replacements
        });
      else
        for (const [i, p] of patch.replacements.entries()) {
          if (errors.length >= 64) break;
          const path = '$.replacements[' + i + ']';
          if (!object(p)) {
            errors.push({
              path,
              expected: 'object with quote/replacement',
              receivedShape: typeof p
            });
            continue;
          }
          if (
            typeof p.quote !== 'string' ||
            !p.quote.trim() ||
            p.quote.length > 200000 ||
            p.quote.includes('\0')
          ) {
            errors.push({
              path: path + '.quote',
              expected: 'nonempty unchanged current-body string <=200000 without NUL',
              receivedShape: typeof p.quote
            });
            continue;
          }
          let occurrences = 0;
          for (let at = body.indexOf(p.quote); at >= 0; at = body.indexOf(p.quote, at + 1))
            occurrences++;
          if (
            occurrences !== 1 ||
            (p.expectedOccurrences !== undefined && p.expectedOccurrences !== occurrences)
          )
            errors.push({
              path: path + '.quote',
              expected: 'one exact current-body occurrence; no fuzzy matching',
              actualOccurrences: occurrences,
              quoteSha256: hash(p.quote),
              quoteLength: p.quote.length,
              readOnlyUpstreamMatches: Object.entries(scopeContext || {})
                .filter(
                  ([, text]) => typeof text === 'string' && text !== body && text.includes(p.quote)
                )
                .map(([key]) => key)
                .slice(0, 8)
            });
          if (
            typeof p.replacement !== 'string' ||
            p.replacement.length > 200000 ||
            p.replacement.includes('\0') ||
            p.replacement === p.quote
          )
            errors.push({
              path: path + '.replacement',
              expected: 'actually changed string <=200000 without NUL',
              receivedShape: typeof p.replacement
            });
        }
    } else if (
      typeof patch.content !== 'string' ||
      !patch.content.trim() ||
      patch.content.length > 200000 ||
      patch.content.includes('\0') ||
      hash(patch.content) === hash(body)
    )
      errors.push({
        path: '$.content',
        expected: 'complete changed current plan <=200000 without NUL',
        receivedShape: typeof patch.content
      });
  }
  if (!errors.length)
    errors.push({
      path: '$',
      expected: 'all exact edits and complete outline contract must validate together',
      receivedShape: 'invalid exact patch'
    });
  return {
    schema: 'shengjiang.plan-patch-diagnostic.v1',
    originalCode: error.code || 'WRITING_REVIEW',
    reason: error.message,
    errors: errors.slice(0, 64),
    sourceAuthority: 'current_body_only',
    notice:
      '上游材料和未核实意见均不是受改源。模型须重读真实当前body作判断；不由软件补句、删除坏补丁或部分采用。'
  };
}
function validatePlanPatch(raw, { body, type, scopeContext = {}, exactOnly = false }) {
  try {
    const patch = parse(raw);
    if (exactOnly) assertBoundedPatch(raw, patch);
    let content, applied;
    if (Object.hasOwn(patch, 'replacements')) {
      if (Object.hasOwn(patch, 'content')) fail('WRITING_REVIEW', '精确补丁和完整方案不能混用。');
      applied = require('./writing-plan-review.cjs').applyExactPlanEdits(body, patch.replacements, {
        type
      });
      content = applied.content;
    } else content = patch.content;
    if (
      typeof content !== 'string' ||
      !content.trim() ||
      content.length > 200000 ||
      content.includes('\0') ||
      hash(content) === hash(body)
    )
      fail(
        'WRITING_NO_EFFECT',
        '主编未产生实际有效的新方案，原稿与评分保留，不能伪造返修或新分数。'
      );
    if (type === 'outline') {
      const before = parse(body),
        after = parse(content);
      if (
        !Array.isArray(before.chapters) ||
        !Array.isArray(after.chapters) ||
        before.chapters.length !== after.chapters.length
      )
        fail('WRITING_REVIEW', '低分修后细纲须保持完整原章数。');
    }
    return { patch, content, applied };
  } catch (error) {
    if (!['WRITING_REVIEW', 'WRITING_NO_EFFECT'].includes(error.code)) throw error;
    fail('WRITING_PLAN_PATCH_PROTOCOL', error.message, diagnostic(raw, body, scopeContext, error));
  }
}
function sourceValue({ run, lookup, state }) {
  const a = verified(run, lookup, state.requestArtifactId, state.requestArtifactSha256);
  let value;
  try {
    value = JSON.parse(a.content);
  } catch {}
  if (
    !value ||
    a.stepId !== 'plan_patch_context' ||
    a.planPatchProtocolVersion !== PLAN_PATCH_PROTOCOL ||
    a.planPatchRequestSha256 !== state.requestSha256 ||
    value.schema !== REQUEST ||
    value.authority !== 'software_runtime' ||
    hash(value) !== state.requestSha256 ||
    value.projectId !== run.projectId ||
    value.runId !== run.id ||
    value.fingerprint !== fingerprint(run) ||
    value.targetKey !== 'plan:' + value.type ||
    !Number.isSafeInteger(value.round) ||
    value.round < 1
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '方案修补的冻结请求或当前配置绑定不符，未迁移旧授权。');
  const source = verified(run, lookup, value.sourceArtifactId, value.sourceSha256);
  if (
    source.stepId !== value.type ||
    value.context?.body !== source.content ||
    value.context?.artifactSha256 !== source.sha256 ||
    typeof value.context?.contextSha256 !== 'string' ||
    value.contextSha256 !== value.context.contextSha256 ||
    typeof value.prompt !== 'string' ||
    value.context.expectedResponseRole !== 'plan_patch' ||
    hash(value.context.responseContract) !==
      hash(responseContract(value.type, requiresExactPatch(source)))
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '方案修补的冻结全文、上下文或阶段不符。');
  const frozenRun = {
      ...run,
      shortReviewRecovery: { ...value.scoreRecovery, resumeAllowed: true }
    },
    score = reviewRecovery.restore({
      run: frozenRun,
      targetKey: value.targetKey,
      body: source.content,
      dependencies: { context: value.scopeContext, sourceArtifactId: source.id },
      lookup
    });
  if (
    !score ||
    score.round !== value.round ||
    hash(score.context) !== hash(value.scoreContext) ||
    hash(score.reports) !== hash(value.context.reports) ||
    score.context.contextSha256 !== value.contextSha256
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '本次修补缺少可验证的原轮真实评分断点，未重复评分补造来源。');
  return { artifact: a, value, source, score };
}
function bundle({ run, lookup, artifacts }) {
  const state = run.planPatchPending;
  if (!state) return null;
  if (state.schema !== PLAN_PATCH_PROTOCOL || !Array.isArray(state.submissions))
    fail('WRITING_PLAN_PATCH_SOURCE', '方案修补持久状态版本或提交记录损坏。');
  const request = sourceValue({ run, lookup, state }),
    list = typeof artifacts === 'function' ? artifacts() : artifacts || [],
    raw = [];
  if (
    state.submissions.some(
      (s, i) =>
        !object(s) ||
        s.ordinal !== i + 1 ||
        !Number.isSafeInteger(s.sourceCall) ||
        s.sourceCall < 1 ||
        !Number.isSafeInteger(s.protocolAttempt) ||
        s.protocolAttempt < 1 ||
        s.protocolAttempt > 2 ||
        typeof s.operationId !== 'string'
    )
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '方案修补提交次序或操作绑定损坏。');
  const same = (a) => a.planPatchRequestSha256 === state.requestSha256;
  const rawPointers = new Set(state.submissions.map((s) => s.rawArtifactId).filter(Boolean));
  for (const s of state.submissions)
    if (s.rawArtifactId) verified(run, lookup, s.rawArtifactId, s.rawArtifactSha256);
  for (const a of list.filter(
    (a) => (same(a) && a.kind === 'plan_patch_raw') || rawPointers.has(a.id)
  )) {
    verified(run, lookup, a.id, a.sha256);
    const s = state.submissions.find((s) => s.ordinal === a.submissionOrdinal);
    if (
      !same(a) ||
      a.kind !== 'plan_patch_raw' ||
      a.stepId !== 'plan_discussion' ||
      a.planPatchProtocolVersion !== PLAN_PATCH_PROTOCOL ||
      a.requestArtifactId !== request.artifact.id ||
      a.requestArtifactSha256 !== request.artifact.sha256 ||
      a.incomplete === true ||
      !s ||
      a.sourceCall !== s.sourceCall ||
      a.protocolAttempt !== s.protocolAttempt ||
      a.operationId !== s.operationId ||
      a.sourceArtifactId !== request.source.id ||
      a.sourceSha256 !== request.source.sha256 ||
      a.contextSha256 !== request.value.contextSha256 ||
      hash(a.reviewer) !== hash(request.value.reviewer) ||
      a.scoreRound !== request.value.round
    )
      fail('WRITING_PLAN_PATCH_SOURCE', '完整方案原答与冻结请求、来源或席位不符。');
    raw.push(a);
  }
  raw.sort((a, b) => a.submissionOrdinal - b.submissionOrdinal);
  if (
    raw.length > 2 ||
    raw.some((a, i) => a.protocolAttempt !== i + 1) ||
    new Set(raw.map((a) => a.submissionOrdinal)).size !== raw.length
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '方案完整原答预算或次序异常，未选择性复用。');
  for (const [i, s] of state.submissions.entries())
    if (s.protocolAttempt !== raw.filter((a) => a.submissionOrdinal < s.ordinal).length + 1)
      fail('WRITING_PLAN_PATCH_SOURCE', '方案提交与完整答复预算不一致。');
  for (const a of raw.slice(0, -1)) {
    try {
      validatePlanPatch(a.content, {
        body: request.source.content,
        type: request.value.type,
        scopeContext: request.value.scopeContext,
        exactOnly: requiresExactPatch(request.source)
      });
      fail('WRITING_PLAN_PATCH_SOURCE', '已有有效完整原答后不能再生成一份修补答复。');
    } catch (e) {
      if (e.code !== 'WRITING_PLAN_PATCH_PROTOCOL') throw e;
    }
  }
  const errorFor = (submission) => {
    const errors = list.filter(
      (a) =>
        same(a) &&
        a.stepId === 'plan_patch_submission_error' &&
        a.submissionOrdinal === submission.ordinal
    );
    if (errors.length > 1) fail('WRITING_PLAN_PATCH_SOURCE', '同次方案提交存在重复错误回执。');
    const a = submission.errorArtifactId
      ? verified(run, lookup, submission.errorArtifactId, submission.errorArtifactSha256)
      : errors[0];
    if (a) {
      verified(run, lookup, a.id, a.sha256);
      let value;
      try {
        value = JSON.parse(a.content);
      } catch {}
      if (
        a.stepId !== 'plan_patch_submission_error' ||
        a.planPatchProtocolVersion !== PLAN_PATCH_PROTOCOL ||
        a.submissionOrdinal !== submission.ordinal ||
        !same(a) ||
        value?.requestSha256 !== state.requestSha256 ||
        value.submissionOrdinal !== submission.ordinal ||
        value.sourceCall !== submission.sourceCall ||
        value.operationId !== submission.operationId
      )
        fail('WRITING_PLAN_PATCH_SOURCE', '方案提交错误回执与实际请求不符。');
      return value.error;
    }
    return null;
  };
  // A later submission is only legal after an actual invalid complete answer or
  // a durable known-stop receipt. Derive manual budgets from receipts, not flags.
  const manualOperations = new Set();
  for (let i = 1; i < state.submissions.length; i++) {
    const previous = state.submissions[i - 1],
      next = state.submissions[i],
      previousRaw = raw.some((a) => a.submissionOrdinal === previous.ordinal);
    if (!previousRaw) {
      const e = errorFor(previous);
      if (
        (!verifiedRejectedNoGeneration(e) && !notSent(e)) ||
        next.operationId === previous.operationId
      )
        fail('WRITING_PLAN_PATCH_SOURCE', '未知或相同手动操作之后不能追加方案提交。');
      manualOperations.add(next.operationId);
    } else if (manualOperations.has(next.operationId))
      fail('WRITING_PLAN_PATCH_SOURCE', '同一手动恢复操作不能追加第二次模型提交。');
  }
  const last = state.submissions.at(-1);
  let disposition = last ? 'unknown' : 'prepared',
    errorRecord = null;
  if (last && raw.some((a) => a.submissionOrdinal === last.ordinal)) disposition = 'reply_saved';
  else if (last) {
    errorRecord = errorFor(last);
    disposition = verifiedRejectedNoGeneration(errorRecord)
      ? 'provider_rejected'
      : notSent(errorRecord)
        ? 'not_sent'
        : isPartial(errorRecord)
          ? 'partial'
          : 'unknown';
  }
  return { state, request, raw, last, disposition, errorRecord, list, manualOperations };
}
function validated(b) {
  const raw = b.raw.at(-1);
  return raw
    ? {
        ...validatePlanPatch(raw.content, {
          body: b.request.source.content,
          type: b.request.value.type,
          scopeContext: b.request.value.scopeContext,
          exactOnly: requiresExactPatch(b.request.source)
        }),
        response: raw
      }
    : null;
}
function findDerived({ run, lookup }, b, result) {
  const list = b.list.filter(
    (a) => a.stepId === b.request.value.type && a.planPatchRequestSha256 === b.state.requestSha256
  );
  if (list.length > 1)
    fail('WRITING_PLAN_PATCH_SOURCE', '同一方案修补存在重复候选，未选择性采用。');
  if (!list.length) return null;
  const a = verified(run, lookup, list[0].id, list[0].sha256);
  if (
    !result ||
    (requiresExactPatch(b.request.source) && a.internalPlanningRepair !== true) ||
    a.content !== result.content ||
    a.sourceArtifactId !== b.request.source.id ||
    a.sourceSha256 !== b.request.source.sha256 ||
    a.rawResponseArtifactId !== result.response.id ||
    a.rawResponseSha256 !== result.response.sha256 ||
    a.requestArtifactId !== b.request.artifact.id ||
    a.requestArtifactSha256 !== b.request.artifact.sha256 ||
    a.scoreRound !== b.request.value.round ||
    a.planPatchProtocolVersion !== PLAN_PATCH_PROTOCOL
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '已保存修后方案不能从实际原答与原始全文重建。');
  return a;
}
function assertCurrent({ run, lookup, artifact, context, type }, b, result) {
  if (type !== undefined && type !== b.request.value.type)
    fail('WRITING_PLAN_PATCH_SOURCE', '待恢复方案修补属于不同阶段。');
  const derived = findDerived({ run, lookup }, b, result);
  if (
    artifact &&
    ((artifact.id !== b.request.source.id && artifact.id !== derived?.id) ||
      artifact.sha256 !== hash(artifact.content))
  )
    fail('WRITING_PLAN_PATCH_SOURCE', '实际待审方案已不是原请求或其严格关联的修后方案。');
  if (context) {
    const frozen = copy(b.request.value.scopeContext),
      actual = copy(context);
    for (const key of ['proposal', 'volume'])
      if (derived && frozen[key] === b.request.source.content && actual[key] === derived.content)
        actual[key] = frozen[key];
    if (hash(actual) !== hash(frozen))
      fail('WRITING_PLAN_PATCH_SOURCE', '方案修补的实际上游上下文已变化，未按新源移用旧请求。');
  }
  return derived;
}
function recoveryInfo({ run, lookup, artifacts }) {
  const none = {
    schema: RECOVERY,
    authority: 'software_runtime',
    applicability: selected(run) ? 'plan_patch' : 'none',
    state: 'none',
    status: 'none',
    ordinaryResumeAllowed: true,
    ordinaryResumeAvailable: true
  };
  if (!selected(run) || !run.planPatchPending) return none;
  try {
    const b = bundle({ run, lookup, artifacts });
    let state = b.disposition,
      result;
    if (state === 'reply_saved' || state === 'prepared') {
      try {
        result = validated(b);
        if (result)
          state = findDerived({ run, lookup }, b, result)
            ? 'derived_local_recovery'
            : 'valid_raw_local_recovery';
      } catch (e) {
        if (e.code !== 'WRITING_PLAN_PATCH_PROTOCOL') throw e;
        state = b.raw.length >= 2 ? 'exhausted_invalid_responses' : 'invalid_response_can_correct';
      }
    }
    const proof = verifiedRejectedNoGeneration(b.errorRecord),
      retryNotBeforeAt = proof?.retryNotBeforeAt || null,
      at = Date.parse(retryNotBeforeAt),
      waiting = state === 'provider_rejected' && Number.isFinite(at) && Date.now() < at,
      allowed = !['unknown', 'partial', 'exhausted_invalid_responses'].includes(state) && !waiting;
    return {
      ...none,
      state,
      status: state,
      ordinaryResumeAllowed: allowed,
      ordinaryResumeAvailable: allowed,
      manualRetryAvailable: ['provider_rejected', 'not_sent'].includes(state) && !waiting,
      maxCompleteResponses: 2,
      completeResponses: b.raw.length,
      submissionCount: b.state.submissions.length,
      source: {
        artifactId: b.request.source.id,
        sha256: b.request.source.sha256,
        contextSha256: b.request.value.contextSha256,
        planType: b.request.value.type,
        round: b.request.value.round
      },
      rawResponses: b.raw.map((a) => ({ id: a.id, sha256: a.sha256 })),
      lastOperationId: b.last?.operationId || null,
      retryNotBeforeAt,
      billingOutcome: 'unknown',
      sameTaskUnknownRetryAvailable: false
    };
  } catch {
    return {
      ...none,
      state: 'source_unverified',
      status: 'source_unverified',
      ordinaryResumeAllowed: false,
      ordinaryResumeAvailable: false
    };
  }
}
async function prepare({
  run,
  lookup,
  artifacts,
  add,
  persist,
  source,
  type,
  round,
  scopeContext,
  scoreContext,
  context,
  prompt,
  reviewer
}) {
  if (!selected(run))
    fail('WRITING_PLAN_PATCH_SOURCE', '当前任务未选择新方案修补协议，未迁移旧任务。');
  if (run.planPatchPending) return bundle({ run, lookup, artifacts });
  verified(run, lookup, source.id, source.sha256);
  const value = copy({
      schema: REQUEST,
      authority: 'software_runtime',
      projectId: run.projectId,
      runId: run.id,
      fingerprint: fingerprint(run),
      targetKey: 'plan:' + type,
      type,
      round,
      sourceArtifactId: source.id,
      sourceSha256: source.sha256,
      contextSha256: context.contextSha256,
      scopeContext,
      scoreContext,
      context: {
        ...context,
        responseContract: responseContract(type, requiresExactPatch(source)),
        expectedResponseRole: 'plan_patch'
      },
      prompt,
      reviewer,
      scoreRecovery: run.shortReviewRecovery
    }),
    requestSha256 = hash(value);
  const existing = (typeof artifacts === 'function' ? artifacts() : artifacts || []).filter(
    (a) => a.stepId === 'plan_patch_context' && a.planPatchRequestSha256 === requestSha256
  );
  if (existing.length > 1) fail('WRITING_PLAN_PATCH_SOURCE', '方案冻结请求重复。');
  const a =
    existing[0] ||
    (await add('plan_patch_context', '方案修补的冻结来源与同轮真实评分', JSON.stringify(value), {
      planPatchProtocolVersion: PLAN_PATCH_PROTOCOL,
      planPatchRequestSha256: requestSha256,
      adoptable: false,
      machineOnly: true,
      authorApproved: false
    }));
  verified(run, lookup, a.id, a.sha256);
  if (a.content !== JSON.stringify(value))
    fail('WRITING_PLAN_PATCH_SOURCE', '已保存方案请求字节与实际请求不一致。');
  run.planPatchPending = {
    schema: PLAN_PATCH_PROTOCOL,
    requestSha256,
    requestArtifactId: a.id,
    requestArtifactSha256: a.sha256,
    submissions: []
  };
  await persist?.();
  return bundle({ run, lookup, artifacts });
}
async function obtain({
  run,
  lookup,
  artifacts,
  add,
  persist,
  model,
  signal,
  artifact,
  context,
  type
}) {
  let b = bundle({ run, lookup, artifacts });
  if (!b) fail('WRITING_PLAN_PATCH_SOURCE', '缺少方案修补持久请求。');
  check(signal);
  let latest;
  try {
    latest = validated(b);
  } catch (e) {
    if (e.code !== 'WRITING_PLAN_PATCH_PROTOCOL') throw e;
  }
  assertCurrent({ run, lookup, artifact, context, type }, b, latest);
  if (['unknown', 'partial'].includes(b.disposition))
    fail(
      'WRITING_PLAN_PATCH_UNCERTAIN',
      '本次方案修补结果或费用未知；原记录保留，未重发同源请求。'
    );
  const manual = ['provider_rejected', 'not_sent'].includes(b.disposition),
    operation = operationId(run);
  if (!operation) fail('WRITING_PLAN_PATCH_SOURCE', '方案修补缺少实际启动或继续请求编号。');
  if (manual) {
    if (b.last.operationId === operation)
      fail(
        'WRITING_PLAN_PATCH_RETRY_REQUIRED',
        '本次提交已明确停止，须新的手动继续请求，未在后台循环。'
      );
    const at = Date.parse(verifiedRejectedNoGeneration(b.errorRecord)?.retryNotBeforeAt);
    if (Number.isFinite(at) && Date.now() < at)
      fail('PROVIDER_HTTP_429', '服务商建议的等待时间尚未到，未重新提交方案修补。');
  }
  let submitted = 0;
  while (true) {
    let result, correction;
    try {
      result = validated(b);
    } catch (error) {
      if (error.code !== 'WRITING_PLAN_PATCH_PROTOCOL') throw error;
      correction = {
        rawResponseArtifactId: b.raw.at(-1).id,
        rawResponseSha256: b.raw.at(-1).sha256,
        diagnostic: copy(error.details),
        previousRaw: b.raw.at(-1).content
      };
      if (b.raw.length >= 2 || (manual && submitted)) throw error;
      if (b.manualOperations.has(operation))
        fail(
          'WRITING_PLAN_PATCH_RETRY_REQUIRED',
          '该手动恢复操作已经提交一次；完整坏答保留，需新的继续请求才能使用剩余一次纠正。'
        );
    }
    if (result) {
      check(signal);
      assertCurrent({ run, lookup, artifact, context, type }, b, result);
      return { ...result, bundle: b, derived: findDerived({ run, lookup }, b, result) };
    }
    check(signal);
    assertCurrent({ run, lookup, artifact, context, type }, b, null);
    if (b.raw.length >= 2)
      fail('WRITING_PLAN_PATCH_PROTOCOL', '两份完整方案修补回复均无效，未发起第三次调用。');
    const sourceCall = (run.callCount || 0) + 1,
      ordinal = b.state.submissions.length + 1,
      protocolAttempt = b.raw.length + 1,
      submission = {
        ordinal,
        protocolAttempt,
        sourceCall,
        operationId: operation,
        status: 'inflight',
        startedAt: new Date().toISOString()
      };
    b.state.submissions.push(submission);
    await persist?.();
    let captured;
    const captureCompleteResponse = async (text, meta) => {
      if (captured || typeof text !== 'string' || meta?.sourceCall !== sourceCall)
        fail('WRITING_PLAN_PATCH_SOURCE', '方案完整返回缺少唯一真实调用编号或文字回执。');
      const v = b.request.value,
        a = await add('plan_discussion', '主编方案修补完整原答（未校验，不可采用）', text, {
          kind: 'plan_patch_raw',
          planPatchProtocolVersion: PLAN_PATCH_PROTOCOL,
          planPatchRequestSha256: b.state.requestSha256,
          requestArtifactId: b.request.artifact.id,
          requestArtifactSha256: b.request.artifact.sha256,
          sourceArtifactId: b.request.source.id,
          sourceSha256: b.request.source.sha256,
          contextSha256: v.contextSha256,
          reviewer: copy(v.reviewer),
          scoreRound: v.round,
          submissionOrdinal: ordinal,
          protocolAttempt,
          sourceCall,
          operationId: operation,
          adoptable: false,
          authorApproved: false
        });
      verified(run, lookup, a.id, a.sha256);
      captured = a;
      submission.status = 'raw_received';
      submission.rawArtifactId = a.id;
      submission.rawArtifactSha256 = a.sha256;
      await persist?.();
    };
    const v = b.request.value,
      seat = run.editors.find((s) => s.seat === v.reviewer.seat),
      requestContext = {
        ...copy(v.context),
        requiresJson: true,
        planPatchProtocol: PLAN_PATCH_PROTOCOL,
        planPatchRequestSha256: b.state.requestSha256,
        ...(correction ? { planPatchCorrection: correction } : {})
      },
      prompt =
        v.prompt +
        (correction
          ? '\n上一份完整原答未通过严格协议。请一次处理planPatchCorrection.diagnostic全部差异，重新阅读当前body与实际报告，输出完整JSON。错误原句可能仅在只读上游；不得移用上游句子、删去坏补丁后声称整轮已修，或让软件模糊匹配。保留真实实质问题，取舍由你按本版全文判断；不要编造已经修复或伪造新评分。'
          : '');
    submitted++;
    let answer;
    try {
      answer = await model(seat, prompt, requestContext, signal, { captureCompleteResponse });
    } catch (error) {
      const value = {
          schema: 'shengjiang.plan-patch-submission-error.v1',
          requestSha256: b.state.requestSha256,
          submissionOrdinal: ordinal,
          sourceCall,
          operationId: operation,
          error: safeError(error)
        },
        a = await add(
          'plan_patch_submission_error',
          '方案修补实际提交错误回执',
          JSON.stringify(value),
          {
            planPatchProtocolVersion: PLAN_PATCH_PROTOCOL,
            planPatchRequestSha256: b.state.requestSha256,
            submissionOrdinal: ordinal,
            adoptable: false,
            machineOnly: true
          }
        );
      submission.errorArtifactId = a.id;
      submission.errorArtifactSha256 = a.sha256;
      submission.status = captured ? 'raw_received' : 'stopped';
      await persist?.();
      throw error;
    }
    if (!captured) await captureCompleteResponse(answer, { sourceCall: run.callCount });
    check(signal);
    b = bundle({ run, lookup, artifacts });
    assertCurrent({ run, lookup, artifact, context, type }, b, null);
  }
}
async function complete({ run, persist }) {
  delete run.planPatchPending;
  await persist?.();
}
module.exports = {
  PLAN_PATCH_PROTOCOL,
  REQUEST,
  RECOVERY,
  selected,
  recoveryInfo,
  responseContract,
  requiresExactPatch,
  assertBoundedPatch,
  validatePlanPatch,
  prepare,
  obtain,
  complete,
  bundle,
  assertCurrent,
  findDerived
};
