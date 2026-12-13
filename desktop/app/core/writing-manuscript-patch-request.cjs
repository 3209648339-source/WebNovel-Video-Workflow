'use strict';
const { createHash } = require('node:crypto');
const PATCH_PROTOCOL_SCHEMA = 'shengjiang.manuscript-patch-protocol.v1';
const REQUEST_SCHEMA = 'shengjiang.manuscript-patch-request.v1';
const hash = (text) => createHash('sha256').update(text).digest('hex');
function error(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}
const auditSnapshot = (value) => freeze(JSON.parse(JSON.stringify(value)));
function isPatchProtocolError(e) {
  if (!e || e.category === 'provider') return false;
  const p = e.patchProtocol;
  return (
    p?.schema === PATCH_PROTOCOL_SCHEMA &&
    ((e.code === 'WRITING_PATCH_JSON' &&
      ['JSON_INVALID', 'JSON_OBJECT_REQUIRED'].includes(p.reason)) ||
      (e.code === 'WRITING_REVIEW' && ['QUOTE_NOT_FOUND', 'QUOTE_NOT_UNIQUE'].includes(p.reason)))
  );
}
function parse(content) {
  let raw;
  try {
    raw = JSON.parse(
      content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  } catch (cause) {
    throw error('WRITING_PATCH_JSON', '正文补丁没有返回完整有效JSON；原响应保留。', {
      cause,
      patchProtocol: { schema: PATCH_PROTOCOL_SCHEMA, reason: 'JSON_INVALID' }
    });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw error('WRITING_PATCH_JSON', '正文补丁必须返回JSON对象。', {
      patchProtocol: { schema: PATCH_PROTOCOL_SCHEMA, reason: 'JSON_OBJECT_REQUIRED' }
    });
  return raw;
}

// Exact current chapter text is highlighted after a bad quote. This is source
// selection, never fuzzy correction or an automatically constructed patch.
function correctionSources(context, diagnostic) {
  if (!Number.isSafeInteger(diagnostic.chapter)) return [];
  const candidates = [
    ...(context.chapters || [])
      .filter((c) => c?.number === diagnostic.chapter)
      .map((c) => ({ chapter: c.number, text: c.text, sha256: c.sha256 })),
    ...(context.patchSources || []).filter(
      (c) => c?.chapter === diagnostic.chapter && typeof c.text === 'string'
    )
  ];
  const valid = candidates.filter(
    (c) => typeof c.text === 'string' && typeof c.sha256 === 'string' && hash(c.text) === c.sha256
  );
  if (!valid.length) return [];
  if (valid.some((c) => c.sha256 !== valid[0].sha256 || c.text !== valid[0].text))
    throw error('WRITING_DOCUMENT_CHANGED', '协议纠正的当前章来源互相冲突，未选一个猜测。');
  return [
    {
      ...valid[0],
      authority: 'same_frozen_source_only_not_new_permission',
      submittedQuotePresent:
        typeof diagnostic.quote === 'string' && valid[0].text.includes(diagnostic.quote),
      notice:
        '以下是错误章当前完整原文。报告引文和previousResponse均可能错误，不能作为原句来源；需由模型重读此原文，再提交全批合法补丁。'
    }
  ];
}

// The caller saves every actual response before returning an artifact, supplies
// the unchanged source/write guards, and applies the validated batch only after
// this function succeeds. No model, storage, fuzzy matching, or score logic here.
async function requestManuscriptPatch({
  initial,
  prompt = '',
  context,
  modelGenerated = false,
  ask,
  validate,
  assertSource,
  onProtocolError,
  signal
} = {}) {
  if (
    typeof validate !== 'function' ||
    typeof assertSource !== 'function' ||
    typeof onProtocolError !== 'function' ||
    typeof modelGenerated !== 'boolean'
  )
    throw new TypeError('正文补丁请求需要校验、来源及错误留证回调，并明确是否模型生成。');
  const contextText = JSON.stringify(context);
  if (typeof contextText !== 'string') throw new TypeError('正文补丁需要冻结上下文。');
  const frozenContext = freeze(JSON.parse(contextText));
  if (
    typeof frozenContext.body !== 'string' ||
    typeof frozenContext.artifactSha256 !== 'string' ||
    hash(frozenContext.body) !== frozenContext.artifactSha256
  )
    throw error('WRITING_DOCUMENT_CHANGED', '正文补丁上下文实际body与来源SHA不一致，未请求纠正。');
  const contextSha256 = hash(contextText),
    bodySha256 = hash(frozenContext.body),
    records = [];
  const active = () => {
    if (signal?.aborted) throw error('WRITING_CANCELLED', '已停止正文补丁协议纠正，实际响应保留。');
  };
  const ready = async () => {
    active();
    await assertSource();
    active();
  };
  const guarded = async (callback) => {
    await ready();
    active();
    let result,
      failed = false,
      primary,
      afterFailed = false,
      after;
    try {
      result = await callback();
    } catch (e) {
      failed = true;
      primary = e;
    }
    try {
      await ready();
      active();
    } catch (e) {
      afterFailed = true;
      after = e;
    }
    if (failed) {
      if (signal?.aborted && primary?.code !== 'WRITING_CANCELLED') active();
      if (afterFailed && isPatchProtocolError(primary)) throw after;
      throw primary;
    }
    if (afterFailed) throw after;
    return result;
  };
  const saved = (artifact) => {
    if (
      !artifact ||
      typeof artifact.id !== 'string' ||
      !artifact.id ||
      typeof artifact.content !== 'string' ||
      typeof artifact.sha256 !== 'string' ||
      hash(artifact.content) !== artifact.sha256
    )
      throw error(
        'WRITING_PATCH_ARTIFACT',
        '正文补丁必须使用已保存且实际字节与SHA一致的响应工件。'
      );
    return { artifact, id: artifact.id, content: artifact.content, sha256: artifact.sha256 };
  };
  const intact = (current) => {
    if (
      current.artifact.id !== current.id ||
      current.artifact.content !== current.content ||
      current.artifact.sha256 !== current.sha256
    )
      throw error(
        'WRITING_PATCH_ARTIFACT',
        '已保存的正文补丁响应在处理期间变化，未以被改对象替代真实原响应。'
      );
  };
  const evidence = () =>
    auditSnapshot({ schema: REQUEST_SCHEMA, bodySha256, contextSha256, responses: records });
  let current = saved(initial);
  for (let attempt = 1; attempt <= 2; attempt++) {
    active();
    intact(current);
    let raw, result, problem;
    try {
      await ready();
      active();
      raw = parse(current.content);
      result = await guarded(() => validate(raw));
      active();
      intact(current);
      if (
        !result ||
        !Array.isArray(result.normalized?.revisions) ||
        !result.normalized.revisions.length
      )
        throw error('WRITING_PATCH_VALIDATION', '校验器未返回实际非空正文修订，未空放行。');
    } catch (e) {
      problem = e;
    }
    if (!problem) {
      records.push({
        attempt,
        artifactId: current.id,
        artifactSha256: current.sha256,
        valid: true
      });
      active();
      return {
        artifact: current.artifact,
        raw,
        result,
        protocolAttempts: attempt,
        corrected: attempt === 2,
        evidence: evidence()
      };
    }
    if (!modelGenerated || !isPatchProtocolError(problem)) throw problem;
    const detail = problem.patchProtocol,
      patchIndex = Number.isSafeInteger(detail.patchIndex) ? detail.patchIndex : null,
      offending =
        patchIndex !== null && Array.isArray(raw?.replacements)
          ? raw.replacements[patchIndex]
          : null;
    const diagnostic = auditSnapshot({
      code: problem.code,
      reason: detail.reason,
      message: String(problem.message),
      chapter: Number.isSafeInteger(detail.chapter) ? detail.chapter : null,
      patchIndex,
      ...(typeof offending?.quote === 'string' ? { quote: offending.quote } : {}),
      ...(Number.isSafeInteger(detail.occurrenceCount)
        ? { occurrenceCount: detail.occurrenceCount }
        : {})
    });
    records.push({
      attempt,
      artifactId: current.id,
      artifactSha256: current.sha256,
      valid: false,
      error: diagnostic
    });
    const errorSnapshot = freeze(
        error(problem.code, problem.message, {
          patchProtocol: auditSnapshot(problem.patchProtocol)
        })
      ),
      artifactSnapshot = auditSnapshot(current.artifact);
    await guarded(() =>
      onProtocolError({
        artifact: artifactSnapshot,
        error: errorSnapshot,
        attempt,
        diagnostic,
        evidence: evidence()
      })
    );
    active();
    intact(current);
    if (attempt === 2)
      throw error(
        'WRITING_PATCH_PROTOCOL',
        '正文补丁在一次真实协议纠正后仍未通过；两次实际响应与错误均保留，技术暂停，不应用任何部分。',
        { cause: problem, patchRequestEvidence: evidence() }
      );
    if (typeof ask !== 'function') throw new TypeError('正文补丁协议纠正需要实际模型请求回调。');
    const correctionPrompt =
      prompt +
      '\n上一份模型正文补丁未通过精确协议校验，原批次未应用任何一条。本次仅允许一次真实协议纠正，不是新的质量返修轮。准确错误：' +
      JSON.stringify(diagnostic) +
      '。重新阅读同一冻结body及chapters/patchSources，逐字复制当前源中唯一存在的quote，再由你真实提交完整合法补丁；保留原schema与授权范围。不能模糊匹配、猜删字、改源SHA或只声称已修，不能要求程序替你构造replacement。patchProtocolCorrection.currentSources提供错误章当前完整原文，逐字读取；若上次quote来自报告误引而当前原文根本没有那句话，不要重复伪造同一quote，应据实际本章重新判断所需修正，再真实提交全批。程序不替你更改或删除任何补丁。只输出完整补丁JSON。';
    const correctionContext = freeze({
      ...frozenContext,
      patchProtocolCorrection: {
        schema: REQUEST_SCHEMA,
        attempt: 2,
        bodySha256,
        sourceContextSha256: contextSha256,
        error: diagnostic,
        currentSources: correctionSources(frozenContext, diagnostic),
        previousResponse: {
          artifactId: current.id,
          sha256: current.sha256,
          content: current.content
        }
      }
    });
    const next = saved(await guarded(() => ask(correctionPrompt, correctionContext, 2)));
    active();
    intact(current);
    if (next.id === current.id)
      throw error(
        'WRITING_PATCH_ARTIFACT',
        '协议纠正没有返回新保存的实际响应工件，未将缓存冒充新模型提交。'
      );
    current = next;
  }
}
module.exports = { requestManuscriptPatch, isPatchProtocolError, PATCH_PROTOCOL_SCHEMA };
