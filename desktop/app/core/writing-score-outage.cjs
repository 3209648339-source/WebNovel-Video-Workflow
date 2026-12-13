'use strict';
const failures = new WeakMap();
const SCHEMA = 'shengjiang.score-request-failure.v1';
const clone = (value) => JSON.parse(JSON.stringify(value));
function pureNoResponse(p) {
  if (
    p?.schema !== SCHEMA ||
    !['PROVIDER_NETWORK', 'PROVIDER_TIMEOUT'].includes(p.errorCode) ||
    p.cancelled ||
    p.protocolAttempt !== 1 ||
    p.responsesReceived !== 0 ||
    p.savedReportArtifactIds?.length !== 0 ||
    p.partialResponseObserved ||
    p.partialArtifactId
  )
    return false;
  const t = p.transport;
  if (
    t?.schema !== 'shengjiang.provider-transport.v1' ||
    t.complete !== false ||
    t.partial !== false ||
    ![
      'bytesReceived',
      'eventCount',
      'outputCharacters',
      'reasoningCharacters',
      'toolArgumentCharacters'
    ].every((k) => t[k] === 0) ||
    !Array.isArray(t.attempts) ||
    !t.attempts.length
  )
    return false;
  return (
    t.attempts.every(
      (a) =>
        a.bytesReceived === 0 &&
        (a.httpStatus === undefined ||
          (Number.isInteger(a.httpStatus) && a.httpStatus >= 200 && a.httpStatus < 300))
    ) &&
    (t.httpStatus === undefined ||
      (Number.isInteger(t.httpStatus) && t.httpStatus >= 200 && t.httpStatus < 300))
  );
}
function recordScoreFailure(
  e,
  { seat, context, attempt, responsesReceived, savedReportArtifactIds, signal }
) {
  const proof = {
    schema: SCHEMA,
    seat: seat.seat,
    providerId: seat.providerId,
    model: seat.model,
    artifactSha256: context.artifactSha256,
    contextSha256: context.contextSha256,
    reviewTarget: context.reviewTarget === 'plan' ? 'plan' : 'body',
    planType: context.planType || null,
    errorCode: e?.code || 'UNKNOWN',
    cancelled: !!signal?.aborted || ['CANCELLED', 'WRITING_CANCELLED'].includes(e?.code),
    protocolAttempt: attempt + 1,
    responsesReceived,
    savedReportArtifactIds: [...savedReportArtifactIds],
    sourceCall: e?.sourceCall ?? null,
    partialResponseObserved: e?.partialResponse !== undefined,
    partialArtifactId: e?.partialArtifactId || null,
    transport: e?.transport ? clone(e.transport) : null
  };
  if (e && typeof e === 'object') {
    failures.set(e, proof);
    try {
      e.scoreRequestFailure = clone(proof);
    } catch {}
  }
  return proof;
}
function scoreFailure(e) {
  return e && typeof e === 'object' ? failures.get(e) || null : null;
}
module.exports = { SCORE_FAILURE_SCHEMA: SCHEMA, pureNoResponse, recordScoreFailure, scoreFailure };
