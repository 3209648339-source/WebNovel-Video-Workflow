'use strict';
// Model choices are payload. Request identity and acceptance are runtime facts.
const { createHash } = require('node:crypto');
const { verifiedRejectedNoGeneration } = require('./provider-transport.cjs');
const VERSION = 'shengjiang.author-expression.v1',
  REQUEST = 'shengjiang.author-expression-request.v1',
  RECOVERY = 'shengjiang.author-expression-recovery.v1';
const LIMITS = Object.freeze({
  inputEvidence: 8,
  quote: 240,
  choices: 8,
  choice: 600,
  reason: 600,
  unknowns: 8,
  unknown: 400,
  payload: 12000
});
const FIELDS = ['idea', 'requirements', 'topic', 'lane', 'audience', 'stance', 'tone'];
const sha = (v) =>
    createHash('sha256')
      .update(typeof v === 'string' ? v : JSON.stringify(v))
      .digest('hex'),
  copy = (v) => structuredClone(v),
  object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const fail = (code, message, details) => {
  throw Object.assign(new Error(message), {
    code,
    category: 'writing',
    ...(details ? { details } : {})
  });
};
const selected = (r) =>
  r.authorExpressionVersion === VERSION &&
  ['short', 'long'].includes(r.input?.kind) &&
  !r.input.longformVersion;
const chief = (run) => run.editors.find((e) => e.role === 'chief') || run.editors[0];
const check = (signal) => {
  if (signal?.aborted) fail('WRITING_CANCELLED', '作者表达选择已经停止，迟到回答不进入有效材料。');
};
function contract(inputFields) {
  return {
    schema: VERSION,
    authority: 'software_runtime',
    requiredFields: ['inputEvidence', 'choices', 'unknowns'],
    template: {
      inputEvidence: Object.keys(inputFields).length
        ? [{ field: Object.keys(inputFields)[0], quote: '从该input字段连续复制的真实短原句' }]
        : [],
      choices: [{ choice: '本稿一项具体表达选择', reason: '为什么服务本稿的人物处境与要求' }],
      unknowns: []
    },
    limits: copy(LIMITS),
    minimumEvidence: Object.keys(inputFields).length ? 1 : 0,
    notice:
      '模型只输出这三个payload字段；不输出schema/SHA/身份/批准/正文/题名/导语/章回。未知可留空，不凑数量；句中提到书名、章节或角色不是关键词禁令，按当前角色类型填写选择与理由。'
  };
}
function diagnostics(raw, inputFields) {
  const errors = [];
  let v;
  const add = (path, expected, actual) => {
    if (errors.length < 64) errors.push({ path, expected, actual });
  };
  if (typeof raw !== 'string' || raw.length > LIMITS.payload) {
    add(
      '$',
      'complete JSON payload <= ' + LIMITS.payload + ' characters',
      typeof raw === 'string' ? raw.length : typeof raw
    );
    return { errors };
  }
  const trimmed = raw.trim(),
    fence = trimmed.match(/^```(?:json)?[\t ]*\r?\n([\s\S]*)\r?\n```$/i);
  try {
    v = JSON.parse(fence ? fence[1] : raw);
  } catch {
    add('$', 'complete JSON object with inputEvidence/choices/unknowns', 'invalid JSON');
    return { errors };
  }
  const shape = (x, keys, path) => {
    if (!object(x)) {
      add(path, 'object', typeof x);
      return false;
    }
    for (const k of keys)
      if (!Object.hasOwn(x, k)) add(path + '.' + k, 'required field', 'missing');
    for (const k of Object.keys(x))
      if (!keys.includes(k)) add(path + '.' + k, 'no additional field', 'unexpected');
    return true;
  };
  const text = (x, max, path) => {
    if (typeof x !== 'string' || !x.trim() || x.length > max || x.includes('\0'))
      add(
        path,
        'nonempty string <= ' + max + ' characters without NUL',
        typeof x === 'string' ? x.length : typeof x
      );
  };
  if (!shape(v, ['inputEvidence', 'choices', 'unknowns'], '$')) return { errors };
  for (const [key, min, max] of [
    ['inputEvidence', Object.keys(inputFields).length ? 1 : 0, LIMITS.inputEvidence],
    ['choices', 1, LIMITS.choices],
    ['unknowns', 0, LIMITS.unknowns]
  ])
    if (!Array.isArray(v[key]) || v[key].length < min || v[key].length > max)
      add(
        '$.' + key,
        'array with ' + min + '..' + max + ' items',
        Array.isArray(v[key]) ? v[key].length : typeof v[key]
      );
  if (Array.isArray(v.inputEvidence))
    for (const [i, e] of v.inputEvidence.entries()) {
      const p = '$.inputEvidence[' + i + ']';
      if (!shape(e, ['field', 'quote'], p)) continue;
      const ownField =
        typeof e.field === 'string' &&
        Object.hasOwn(inputFields, e.field) &&
        typeof inputFields[e.field] === 'string';
      if (!ownField) add(p + '.field', 'one of actual input string fields', e.field);
      text(e.quote, LIMITS.quote, p + '.quote');
      if (ownField && typeof e.quote === 'string' && !inputFields[e.field].includes(e.quote))
        add(
          p + '.quote',
          'continuous unchanged substring of actual input.' + e.field,
          'quote not found'
        );
    }
  if (Array.isArray(v.choices))
    for (const [i, c] of v.choices.entries()) {
      const p = '$.choices[' + i + ']';
      if (shape(c, ['choice', 'reason'], p)) {
        text(c.choice, LIMITS.choice, p + '.choice');
        text(c.reason, LIMITS.reason, p + '.reason');
      }
    }
  if (Array.isArray(v.unknowns))
    v.unknowns.forEach((s, i) => text(s, LIMITS.unknown, '$.unknowns[' + i + ']'));
  return { errors, payload: v };
}
function validateAuthorPayload(raw, inputFields) {
  const d = diagnostics(raw, inputFields);
  if (d.errors.length)
    fail(
      'WRITING_AUTHOR_PROTOCOL',
      '作者表达选择回复未符合本阶段结构或真实输入引文要求；原回答已保留，未作为正文或有效作者材料。',
      { schema: 'shengjiang.author-expression-diagnostic.v1', errors: d.errors }
    );
  return copy(d.payload);
}
function verified(service, run, id, expected) {
  const a = service.artifact(run, id);
  if (
    !a ||
    a.runId !== run.id ||
    a.projectId !== run.projectId ||
    typeof a.content !== 'string' ||
    sha(a.content) !== a.sha256 ||
    (expected && a.sha256 !== expected)
  )
    fail('WRITING_AUTHOR_SOURCE', '作者阶段工件来源或字节不符，未重发或补造材料。');
  return a;
}
function inputFields(run) {
  return Object.fromEntries(
    FIELDS.filter((k) => typeof run.input[k] === 'string' && run.input[k].trim()).map((k) => [
      k,
      run.input[k]
    ])
  );
}
function sourceBinding(service, run) {
  if (typeof run.guides?.content !== 'string' || sha(run.guides.content) !== run.guides.sha256)
    fail('WRITING_AUTHOR_SOURCE', '作者表达准备的冻结指南实际字节不符，未沿用声明SHA。');
  try {
    if (!require('./writing-craft.cjs').selectWritingSkills(run.skills, 'author'))
      throw Error('Missing frozen skills');
  } catch {
    fail('WRITING_AUTHOR_SOURCE', '作者表达准备的冻结技能实际字节或版本不符。');
  }
  const upstream = ['reference', 'reader'].map((step) => {
    const a = service.last(run, step);
    if (!a) fail('WRITING_AUTHOR_SOURCE', '作者阶段缺少已读要求或阅读期待材料。');
    verified(service, run, a.id, a.sha256);
    return { step, artifactId: a.id, sha256: a.sha256 };
  });
  const seat = chief(run);
  return {
    schema: REQUEST,
    version: VERSION,
    projectId: run.projectId,
    runId: run.id,
    inputSha256: sha(run.input),
    inputFieldsSha256: sha(inputFields(run)),
    upstream,
    guideSha256: run.guides.sha256,
    skillsVersion: run.skills.version,
    seat: seat.seat,
    providerId: seat.providerId,
    model: seat.model,
    connectionFingerprint: run.providerFingerprints?.[seat.providerId] || null
  };
}
function requestValue(service, run, state) {
  const a = verified(service, run, state.requestArtifactId, state.requestArtifactSha256);
  let v;
  try {
    v = JSON.parse(a.content);
  } catch {
    fail('WRITING_AUTHOR_SOURCE', '作者阶段软件请求记录损坏。');
  }
  if (
    a.stepId !== 'author_request' ||
    a.authorExpressionVersion !== VERSION ||
    v.schema !== REQUEST ||
    v.authority !== 'software_runtime' ||
    v.binding.projectId !== run.projectId ||
    v.binding.runId !== run.id ||
    sha(v.binding) !== state.requestSha256 ||
    sha(v.inputFields) !== v.binding.inputFieldsSha256 ||
    sha(v.responseContract) !== sha(contract(v.inputFields))
  )
    fail('WRITING_AUTHOR_SOURCE', '作者阶段冻结合同或软件绑定不符。');
  for (const u of v.binding.upstream) verified(service, run, u.artifactId, u.sha256);
  return { artifact: a, value: v };
}
function bundle(service, run) {
  const state = run.authorExpression;
  if (!state) return null;
  if (
    state.version !== VERSION ||
    !Array.isArray(state.submissions) ||
    state.submissions.some(
      (s, i) =>
        !object(s) ||
        s.ordinal !== i + 1 ||
        !Number.isSafeInteger(s.sourceCall) ||
        s.sourceCall < 1 ||
        (i > 0 && s.sourceCall <= state.submissions[i - 1].sourceCall) ||
        ![1, 2].includes(s.protocolAttempt)
    )
  )
    fail('WRITING_AUTHOR_SOURCE', '作者阶段持久状态版本或提交记录损坏。');
  const request = requestValue(service, run, state),
    raw = [];
  for (const a of service
    .artifacts(run)
    .filter((a) => a.stepId === 'author_raw' && a.authorRequestSha256 === state.requestSha256)) {
    verified(service, run, a.id, a.sha256);
    const sub = state.submissions.find((s) => s.ordinal === a.submissionOrdinal);
    if (
      a.authorExpressionVersion !== VERSION ||
      a.requestArtifactId !== request.artifact.id ||
      a.requestArtifactSha256 !== request.artifact.sha256 ||
      a.incomplete === true ||
      !sub ||
      a.sourceCall !== sub.sourceCall ||
      a.protocolAttempt !== sub.protocolAttempt ||
      a.seat !== request.value.binding.seat ||
      a.providerId !== request.value.binding.providerId ||
      a.model !== request.value.binding.model
    )
      fail('WRITING_AUTHOR_SOURCE', '作者原始响应与持久请求身份不符。');
    raw.push(a);
  }
  raw.sort((a, b) => a.submissionOrdinal - b.submissionOrdinal);
  if (
    raw.length > 2 ||
    raw.some((a, i) => a.protocolAttempt !== i + 1) ||
    new Set(raw.map((a) => a.submissionOrdinal)).size !== raw.length ||
    state.submissions.some(
      (s) => s.protocolAttempt !== raw.filter((a) => a.submissionOrdinal < s.ordinal).length + 1
    )
  )
    fail('WRITING_AUTHOR_SOURCE', '作者阶段完整回复次数或身份异常，未选择性复用。');
  const last = state.submissions.at(-1);
  let disposition = raw.some((a) => a.submissionOrdinal === last?.ordinal)
      ? 'reply_saved'
      : last
        ? 'unknown'
        : 'prepared',
    errorRecord = null;
  if (last && !raw.some((a) => a.submissionOrdinal === last.ordinal)) {
    const errors = service
      .artifacts(run)
      .filter(
        (a) =>
          a.stepId === 'author_submission_error' && a.authorRequestSha256 === state.requestSha256
      )
      .map((a) => {
        verified(service, run, a.id, a.sha256);
        let value;
        try {
          value = JSON.parse(a.content);
        } catch {
          fail('WRITING_AUTHOR_SOURCE', '作者请求错误回执损坏。');
        }
        return { artifact: a, value };
      })
      .filter((e) => e.value.submissionOrdinal === last.ordinal);
    if (errors.length > 1) fail('WRITING_AUTHOR_SOURCE', '作者同次提交出现歧义错误回执。');
    const found = last.errorArtifactId
      ? {
          artifact: verified(service, run, last.errorArtifactId, last.errorArtifactSha256),
          value: errors.find((e) => e.artifact.id === last.errorArtifactId)?.value
        }
      : errors[0];
    if (found) {
      const { artifact: a, value } = found;
      if (
        a.stepId !== 'author_submission_error' ||
        a.authorExpressionVersion !== VERSION ||
        a.authorRequestSha256 !== state.requestSha256 ||
        value?.requestSha256 !== state.requestSha256 ||
        value.submissionOrdinal !== last.ordinal ||
        value.sourceCall !== last.sourceCall
      )
        fail('WRITING_AUTHOR_SOURCE', '作者请求错误回执与提交不符。');
      errorRecord = value.error;
      if (verifiedRejectedNoGeneration(errorRecord)) disposition = 'rejected_no_generation';
      else if (reliablyNotSent(errorRecord)) disposition = 'not_sent';
    }
  }
  return { state, request, raw, last, disposition, errorRecord };
}
function reliablyNotSent(e) {
  const t = e?.transport;
  return (
    e?.outputMode === 'not_sent' &&
    !e.partialArtifactId &&
    !e.partialResponse &&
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
function recoveryInfo(service, run, artifactSnapshot) {
  if (Array.isArray(artifactSnapshot))
    service = {
      artifacts: () => artifactSnapshot,
      artifact: (_run, id) => artifactSnapshot.find((a) => a.id === id),
      last: (_run, step) => artifactSnapshot.filter((a) => a.stepId === step).at(-1)
    };
  const none = {
    schema: RECOVERY,
    authority: 'software_runtime',
    projectId: run.projectId,
    runId: run.id,
    applicability: selected(run) ? 'author' : 'none',
    state: 'none',
    ordinaryResumeAllowed: true
  };
  if (!selected(run) || !run.authorExpression) return none;
  try {
    const b = bundle(service, run);
    if (!b.state.completedArtifactId && sha(sourceBinding(service, run)) !== b.state.requestSha256)
      fail('WRITING_AUTHOR_SOURCE', '待完成表达准备的当前来源已经变化。');
    let state = b.disposition;
    if (b.raw.length) {
      try {
        validateAuthorPayload(b.raw.at(-1).content, b.request.value.inputFields);
        state = 'local_recovery';
      } catch (e) {
        if (e.code !== 'WRITING_AUTHOR_PROTOCOL') throw e;
        if (b.disposition === 'reply_saved')
          state = b.raw.length >= 2 ? 'invalid_exhausted' : 'invalid_response';
      }
    }
    if (b.state.completedArtifactId) {
      validatedArtifact(service, run, b, b.state.completedArtifactId);
      state = 'complete';
    }
    const retryNotBeforeAt = verifiedRejectedNoGeneration(b.errorRecord)?.retryNotBeforeAt || null,
      notBefore = Date.parse(retryNotBeforeAt);
    return {
      ...none,
      state,
      ordinaryResumeAllowed:
        !['unknown', 'invalid_exhausted'].includes(state) &&
        !(
          state === 'rejected_no_generation' &&
          Number.isFinite(notBefore) &&
          Date.now() < notBefore
        ),
      requestSha256: b.state.requestSha256,
      completeRawResponses: b.raw.length,
      maximumCompleteRawResponses: 2,
      submissionOrdinal: b.last?.ordinal || 0,
      localRequestId: b.errorRecord?.transport?.localRequestId || null,
      retryNotBeforeAt,
      result: state === 'unknown' ? 'unknown' : null,
      billingOutcome: 'unknown',
      sameTaskUnknownRetryAvailable: false
    };
  } catch {
    return { ...none, state: 'source_unverified', ordinaryResumeAllowed: false };
  }
}
function validatedArtifact(service, run, b, id) {
  const a = verified(
      service,
      run,
      id,
      b.state.completedArtifactId === id ? b.state.completedArtifactSha256 : undefined
    ),
    raw = b.raw.find((r) => r.id === a.rawResponseArtifactId);
  if (
    a.stepId !== 'author' ||
    a.authorExpressionVersion !== VERSION ||
    a.authorRequestSha256 !== b.state.requestSha256 ||
    a.authority !== 'software_runtime' ||
    !raw ||
    a.rawResponseSha256 !== raw.sha256
  )
    fail('WRITING_AUTHOR_SOURCE', '有效作者材料缺少严格绑定的真实原始响应。');
  const payload = validateAuthorPayload(raw.content, b.request.value.inputFields),
    expected = materializedValue(b, payload, raw);
  if (a.content !== JSON.stringify(expected, null, 2))
    fail('WRITING_AUTHOR_SOURCE', '有效作者材料不能从实际原答逐字重建。');
  return a;
}
function materializedValue(b, payload, raw) {
  return {
    schema: VERSION,
    authority: 'software_runtime',
    interpretationAuthority: 'model_candidate',
    requestArtifactId: b.request.artifact.id,
    requestArtifactSha256: b.request.artifact.sha256,
    requestSha256: b.state.requestSha256,
    rawResponseArtifactId: raw.id,
    rawResponseSha256: raw.sha256,
    payload,
    authorApproved: false,
    proseGenerated: false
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
    ],
    transport = error.transport
      ? Object.fromEntries(
          keys
            .filter((k) => error.transport[k] !== undefined)
            .map((k) => [k, copy(error.transport[k])])
        )
      : undefined;
  return {
    code:
      typeof error.code === 'string' && /^[A-Z0-9_]{1,100}$/.test(error.code)
        ? error.code
        : 'WRITING_AUTHOR_FAILED',
    ...(error.outputMode ? { outputMode: error.outputMode } : {}),
    ...(error.partialArtifactId ? { partialArtifactId: error.partialArtifactId } : {}),
    ...(error.partialResponse !== undefined ? { partialResponse: { present: true } } : {}),
    ...(transport ? { transport } : {})
  };
}
async function ensureAuthorStage(service, run, signal = new AbortController().signal) {
  if (!selected(run)) fail('WRITING_AUTHOR_SOURCE', '当前任务没有新作者表达协议，未迁移旧材料。');
  check(signal);
  let b = bundle(service, run);
  if (b?.state.completedArtifactId)
    return validatedArtifact(service, run, b, b.state.completedArtifactId);
  if (!b) {
    const binding = sourceBinding(service, run),
      fields = inputFields(run),
      requestSha256 = sha(binding),
      value = {
        schema: REQUEST,
        authority: 'software_runtime',
        binding,
        inputFields: fields,
        responseContract: contract(fields)
      },
      existing = service
        .artifacts(run)
        .filter((a) => a.stepId === 'author_request' && a.authorRequestSha256 === requestSha256);
    if (existing.length > 1) fail('WRITING_AUTHOR_SOURCE', '作者请求记录重复，未选择性复用。');
    const a =
      existing[0] ||
      service.add(run, 'author_request', '作者表达选择的冻结请求', JSON.stringify(value, null, 2), {
        authorExpressionVersion: VERSION,
        authorRequestSha256: requestSha256,
        authority: 'software_runtime',
        adoptable: false,
        machineOnly: true
      });
    verified(service, run, a.id, a.sha256);
    if (a.content !== JSON.stringify(value, null, 2))
      fail('WRITING_AUTHOR_SOURCE', '已保存作者请求内容与实际源不一致。');
    run.authorExpression = {
      version: VERSION,
      requestSha256,
      requestArtifactId: a.id,
      requestArtifactSha256: a.sha256,
      submissions: []
    };
    service.write(run);
    b = bundle(service, run);
  }
  const assertCurrent = () => {
    check(signal);
    if (sha(sourceBinding(service, run)) !== b.state.requestSha256)
      fail(
        'WRITING_AUTHOR_SOURCE',
        '作者请求期间实际输入、上游材料或连接变化，未用新源清除原请求。'
      );
  };
  assertCurrent();
  if (b.disposition === 'unknown')
    fail(
      'WRITING_AUTHOR_UNCERTAIN',
      '本次作者表达请求没有可核对的完整回复，结果与费用未知。本任务不提供重发；原记录已保留，请新建任务并选择可用连接。'
    );
  if (b.disposition === 'rejected_no_generation') {
    const at = Date.parse(verifiedRejectedNoGeneration(b.errorRecord)?.retryNotBeforeAt);
    if (Number.isFinite(at) && Date.now() < at)
      fail('PROVIDER_HTTP_429', '服务商建议的等待时间尚未到，未重新提交作者请求。');
  }
  const resumingRejection = b.disposition === 'rejected_no_generation';
  let submittedThisOperation = 0;
  service.phase(run, 'author');
  let correction;
  while (true) {
    let raw = b.raw.at(-1),
      payload;
    if (raw) {
      try {
        payload = validateAuthorPayload(raw.content, b.request.value.inputFields);
      } catch (error) {
        if (error.code !== 'WRITING_AUTHOR_PROTOCOL') throw error;
        correction = {
          rawResponseArtifactId: raw.id,
          rawResponseSha256: raw.sha256,
          diagnostic: copy(error.details)
        };
        if (b.raw.length >= 2 || (resumingRejection && submittedThisOperation)) throw error;
      }
    }
    if (payload) {
      assertCurrent();
      const candidates = service
        .artifacts(run)
        .filter((a) => a.stepId === 'author' && a.authorRequestSha256 === b.state.requestSha256);
      if (candidates.length > 1) fail('WRITING_AUTHOR_SOURCE', '有效作者材料重复，未选择性读取。');
      const a =
        candidates[0] ||
        service.add(
          run,
          'author',
          '本作表达选择（已校验的模型候选）',
          JSON.stringify(materializedValue(b, payload, raw), null, 2),
          {
            authorExpressionVersion: VERSION,
            authorRequestSha256: b.state.requestSha256,
            authority: 'software_runtime',
            rawResponseArtifactId: raw.id,
            rawResponseSha256: raw.sha256,
            derivedFromActualResponses: true,
            adoptable: false,
            machineOnly: true,
            authorApproved: false
          }
        );
      validatedArtifact(service, run, b, a.id);
      b.state.completedArtifactId = a.id;
      b.state.completedArtifactSha256 = a.sha256;
      service.write(run);
      return a;
    }
    assertCurrent();
    if (b.raw.length >= 2)
      fail('WRITING_AUTHOR_PROTOCOL', '两份作者完整回复均无效，未发起第三次调用。');
    const ordinal = (b.state.submissions.at(-1)?.ordinal || 0) + 1,
      attempt = b.raw.length + 1,
      sourceCall = (run.callCount || 0) + 1,
      submission = {
        ordinal,
        protocolAttempt: attempt,
        sourceCall,
        status: 'inflight',
        startedAt: new Date().toISOString()
      };
    b.state.submissions.push(submission);
    service.write(run);
    const context = {
        requiresJson: true,
        authorExpressionProtocol: VERSION,
        authorRequestSha256: b.state.requestSha256,
        responseContract: copy(b.request.value.responseContract),
        authorInputFields: copy(b.request.value.inputFields),
        reader: verified(
          service,
          run,
          b.request.value.binding.upstream[1].artifactId,
          b.request.value.binding.upstream[1].sha256
        ).content,
        analysis: verified(
          service,
          run,
          b.request.value.binding.upstream[0].artifactId,
          b.request.value.binding.upstream[0].sha256
        ).content,
        ...(correction ? { authorProtocolCorrection: correction } : {})
      },
      prompt =
        '本阶段只生成本稿表达选择，不生成小说正文、整篇文章、导语、题名或章节。只输出responseContract.template同层JSON payload，逐项遵守共享limits；inputEvidence只取authorInputFields的连续短原句，choices写有限具体写法及理由，unknowns保留未定部分。模型只作候选判断，不输出机器身份或批准。' +
        (correction
          ? '上一份完整回复不符合本阶段协议。请一次处理authorProtocolCorrection.diagnostic的全部差异，输出完整纠正JSON；不复印原来的小说，不改写或剥离它来冒充正文交付。'
          : '');
    let answer, captured;
    const captureCompleteResponse = (text, meta) => {
      if (captured) fail('WRITING_AUTHOR_SOURCE', '一次作者提交不能保存两份完整响应。');
      if (meta.sourceCall !== sourceCall || typeof text !== 'string')
        fail('WRITING_AUTHOR_SOURCE', '作者返回缺少当前真实调用编号或完整文字回执。');
      const binding = b.request.value.binding,
        a = service.add(run, 'author_raw', '作者阶段完整原始回复（未校验，不可采用）', text, {
          authorExpressionVersion: VERSION,
          authorRequestSha256: b.state.requestSha256,
          requestArtifactId: b.request.artifact.id,
          requestArtifactSha256: b.request.artifact.sha256,
          submissionOrdinal: ordinal,
          protocolAttempt: attempt,
          sourceCall,
          seat: binding.seat,
          providerId: binding.providerId,
          model: binding.model,
          adoptable: false
        });
      verified(service, run, a.id, a.sha256);
      captured = a;
      submission.status = 'raw_received';
      submission.rawArtifactId = a.id;
      submission.rawArtifactSha256 = a.sha256;
      service.write(run);
    };
    submittedThisOperation++;
    try {
      answer = await service.model(run, chief(run), prompt, context, signal, {
        captureCompleteResponse
      });
    } catch (error) {
      const value = {
          schema: 'shengjiang.author-submission-error.v1',
          requestSha256: b.state.requestSha256,
          submissionOrdinal: ordinal,
          sourceCall,
          error: safeError(error)
        },
        a = service.add(
          run,
          'author_submission_error',
          '作者请求实际错误回执',
          JSON.stringify(value),
          {
            authorExpressionVersion: VERSION,
            authorRequestSha256: b.state.requestSha256,
            adoptable: false,
            machineOnly: true
          }
        );
      submission.errorArtifactId = a.id;
      submission.errorArtifactSha256 = a.sha256;
      submission.status = captured
        ? 'raw_received'
        : verifiedRejectedNoGeneration(value.error)
          ? 'rejected_no_generation'
          : reliablyNotSent(value.error)
            ? 'not_sent'
            : 'unknown';
      service.write(run);
      throw error;
    }
    if (!captured) captureCompleteResponse(answer, { sourceCall: run.callCount });
    check(signal);
    assertCurrent();
    b = bundle(service, run);
  }
}
module.exports = {
  VERSION,
  REQUEST,
  RECOVERY,
  LIMITS,
  selected,
  contract,
  diagnostics,
  validateAuthorPayload,
  ensureAuthorStage,
  recoveryInfo
};
