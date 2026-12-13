'use strict';

// Model observations only. Deterministic manuscript/authorization contracts stay
// in their own validators and cannot be waived by this module or a model score.
const KINDS = new Set(['editor-issue', 'editor-advisory', 'editor-proofreading']);
const DECISIONS = new Set(['rejected-with-evidence', 'resolved-in-current-body']);
const has = (value, key) => Object.hasOwn(value, key);
const record = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const text = (value) =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
const digest = (value) =>
  require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
function feedbackSignature(t) {
  return digest({
    seat: t.seat,
    kind: t.kind,
    issueId: t.issueId,
    quote: t.quote ?? null,
    reason: t.reason ?? null,
    note: t.note ?? null,
    proofreading: t.kind === 'editor-proofreading' ? t.original?.unresolved : null
  });
}
function mergeBlockingFeedback(historical, current) {
  const out = [];
  for (const t of copy(historical || [])) {
    const same = out.find((v) => feedbackSignature(v) === feedbackSignature(t));
    if (same) {
      same.sourceReports = [
        ...new Map(
          [...(same.sourceReports || []), ...(t.sourceReports || [])].map((r) => [
            r.reportArtifactId,
            r
          ])
        ).values()
      ];
      same.observations.push(...(t.observations || []));
      if (t.severity === 'P0') same.severity = 'P0';
      continue;
    }
    const historyId =
      t.historyId || digest({ id: t.threadId, origins: t.sourceReports || t.observations });
    out.push({
      ...t,
      carried: true,
      currentlyReported: false,
      originalThreadId: t.originalThreadId || t.threadId,
      threadId: 'history:' + historyId,
      historyId
    });
  }
  for (const incoming of current) {
    const t = copy(incoming),
      same = out.find((x) => feedbackSignature(x) === feedbackSignature(t));
    if (same) {
      same.currentlyReported = true;
      same.observations = [...(same.observations || []), ...(t.observations || [])];
      continue;
    }
    out.push({ ...t, currentlyReported: true });
  }
  return out;
}

function fail(message, feedbackDecisionProtocol) {
  throw Object.assign(new Error(message), {
    code: 'WRITING_FEEDBACK_DECISION',
    ...(feedbackDecisionProtocol ? { feedbackDecisionProtocol } : {})
  });
}

function copy(value) {
  try {
    return structuredClone(value);
  } catch {
    fail('反馈证据须为可保存的数据。');
  }
}

function identity(value, label) {
  if (!(text(value) || (typeof value === 'number' && Number.isSafeInteger(value))))
    fail(label + '无效。');
  return String(value).trim();
}

function threadId(seat, namespace, id) {
  // Tuple encoding avoids collisions from punctuation inside model issue IDs.
  return 'feedback:' + JSON.stringify([identity(seat, '编辑席位'), namespace, id]);
}

function severity(note) {
  const given = record(note) && text(note.severity) ? note.severity.trim().toUpperCase() : null;
  if (['P0', 'P1', 'P2', 'P3'].includes(given)) return given;
  const headline = typeof note === 'string' ? note : record(note) ? note.note : '';
  const prefixed =
    typeof headline === 'string' && headline.match(/^\s*(?:\[|【|\()?(P[0-3])(?:\b|[：:])/iu);
  return prefixed ? prefixed[1].toUpperCase() : null;
}

function collectBlockingFeedback(reports) {
  if (!Array.isArray(reports)) fail('编辑反馈须为数组。');
  const threads = new Map();
  function add(report, note, id, kind, reportedAs, level) {
    let key = threadId(report.seat, kind === 'editor-proofreading' ? 'proofreading' : 'issue', id);
    const signature = (value) =>
      digest({
        quote: value?.quote ?? null,
        reason: value?.reason ?? null,
        note: typeof value === 'string' ? value : (value?.note ?? null)
      });
    if (threads.has(key) && signature(threads.get(key).original) !== signature(note))
      key += ':observation:' + signature(note);
    const observation = {
      reportedAs,
      reportArtifactId: report.artifactId ?? null,
      original: copy(note)
    };
    const existing = threads.get(key);
    if (existing) {
      existing.observations.push(observation);
      if (level === 'P0' || (level === 'P1' && existing.severity !== 'P0'))
        existing.severity = level;
      return;
    }
    const original = copy(note);
    threads.set(key, {
      threadId: key,
      seat: report.seat,
      issueId: id,
      kind,
      severity: level || 'unrated',
      ...(typeof note === 'string'
        ? { note }
        : {
            ...(has(note, 'note') ? { note: copy(note.note) } : {}),
            ...(has(note, 'reason') ? { reason: copy(note.reason) } : {}),
            ...(has(note, 'quote') ? { quote: copy(note.quote) } : {}),
            ...(has(note, 'evidenceVerified') ? { evidenceVerified: note.evidenceVerified } : {})
          }),
      original,
      observations: [observation],
      observationOnly: true
    });
  }
  for (const report of reports) {
    if (!record(report)) fail('编辑报告结构无效。');
    identity(report.seat, '编辑席位');
    if (
      report.authority === 'software_runtime' ||
      report.source === 'runtime_contract' ||
      report.kind === 'deterministic-contract'
    )
      fail('程序硬合同不能进入编辑反馈裁决。');
    for (const field of ['issues', 'advisories']) {
      const notes = report[field] === undefined ? [] : report[field];
      if (!Array.isArray(notes)) fail(field + '须为数组。');
      for (const [index, note] of notes.entries()) {
        if (!(record(note) || text(note))) fail('反馈条目须为文字或对象。');
        const level = severity(note);
        if (
          note.blocking !== true &&
          (field === 'advisories' ? !['P0', 'P1'].includes(level) : ['P2', 'P3'].includes(level))
        )
          continue;
        const id =
          record(note) && has(note, 'id')
            ? identity(note.id, '问题ID')
            : `${field === 'issues' ? 'issue' : 'advisory'}-${index + 1}`;
        add(
          report,
          note,
          id,
          field === 'issues' ? 'editor-issue' : 'editor-advisory',
          field,
          level
        );
      }
    }
    if (report.proofreading !== undefined) {
      if (!record(report.proofreading)) fail('文字校对记录结构无效。');
      const count = report.proofreading.unresolved;
      if (count !== undefined && (!Number.isSafeInteger(count) || count < 0))
        fail('校对未清项须为非负整数。');
      if (count > 0)
        add(report, report.proofreading, 'unresolved', 'editor-proofreading', 'proofreading', 'P1');
    }
  }
  return [...threads.values()];
}

function exactKeys(value, allowed, required, label) {
  if (
    !record(value) ||
    Object.keys(value).some((key) => !allowed.includes(key)) ||
    required.some((key) => !has(value, key))
  )
    fail(label + '结构无效。');
}

function specificReason(reason) {
  if (!text(reason) || [...reason.replace(/\s/gu, '')].length < 8) return false;
  const compact = reason.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
  // These statements are conclusions, not explanations of the current evidence.
  if (
    /^(?:主编|作者|我|本轮|当前|现在|正文|已经|现已|已|确认|认为|判断|全部|均|都|这个问题|这一问题|问题|该项|此项|这一项|完成|修复|修好|解决|处理|没有问题|没问题|通过|达标|的|了)+$/u.test(
      compact
    )
  )
    return false;
  return !['fixed', 'resolved', 'done', 'fixedincurrentbody', 'resolvedincurrentbody'].includes(
    compact
  );
}

function scalar(value) {
  return (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function validateEvidence(evidence, body, metrics) {
  const errors = [];
  for (const [index, entry] of evidence.entries()) {
    if (!record(entry)) fail('每条裁决证据须为对象。');
    if (entry.source === 'body') {
      exactKeys(entry, ['source', 'quote'], ['source', 'quote'], '正文证据');
      if (!text(entry.quote)) fail('正文证据须有非空逐字引文。');
      if (!body.includes(entry.quote)) errors.push({ index, code: 'BODY_QUOTE_MISMATCH' });
    } else if (entry.source === 'metrics') {
      exactKeys(entry, ['source', 'key', 'value'], ['source', 'key', 'value'], '程序指标证据');
      if (!text(entry.key) || !scalar(entry.value)) fail('程序指标须有明确键和有限标量值。');
      // A model's self-assigned score/verdict is not a deterministic text metric,
      // even if a caller accidentally includes it in the metrics object.
      if (/score|verdict|评分|分数|通过结论/iu.test(entry.key))
        errors.push({ index, code: 'NON_DETERMINISTIC_METRIC' });
      else if (!has(metrics, entry.key)) errors.push({ index, code: 'METRIC_NOT_FOUND' });
      else if (!scalar(metrics[entry.key]) || !Object.is(metrics[entry.key], entry.value)) {
        errors.push({ index, code: 'METRIC_VALUE_MISMATCH' });
      }
    } else fail('裁决只能引用当前正文或传入的程序指标。');
  }
  return errors;
}

function validateFeedbackDecisions(input) {
  if (!record(input)) fail('反馈裁决参数结构无效。');
  const { threads, decisions = [], body, metrics = {} } = input;
  if (
    !Array.isArray(threads) ||
    !Array.isArray(decisions) ||
    typeof body !== 'string' ||
    !record(metrics)
  ) {
    fail('裁决需要已存线程、裁决数组、当前正文及程序指标对象。');
  }
  const known = new Map();
  for (const thread of threads) {
    if (
      !record(thread) ||
      !text(thread.threadId) ||
      !KINDS.has(thread.kind) ||
      known.has(thread.threadId)
    )
      fail('已存线程无效、重复，或混入程序硬合同。');
    known.set(thread.threadId, thread);
  }
  const unknown = [],
    duplicates = [],
    invalid = [],
    seen = new Map();
  for (const [decisionIndex, decision] of decisions.entries()) {
    exactKeys(
      decision,
      ['threadId', 'decision', 'reason', 'evidence'],
      ['threadId', 'decision', 'reason', 'evidence'],
      '裁决'
    );
    if (!text(decision.threadId)) {
      invalid.push({
        decisionIndex,
        receivedType: decision.threadId === null ? 'null' : typeof decision.threadId
      });
      continue;
    }
    if (!known.has(decision.threadId)) unknown.push({ decisionIndex, threadId: decision.threadId });
    if (seen.has(decision.threadId))
      duplicates.push({
        decisionIndex,
        firstDecisionIndex: seen.get(decision.threadId),
        threadId: decision.threadId
      });
    else seen.set(decision.threadId, decisionIndex);
  }
  if (unknown.length || duplicates.length || invalid.length)
    fail('裁决引用未知线程或重复线程。', {
      schema: 'shengjiang.feedback-decision-protocol.v1',
      reason: 'THREAD_SCOPE_MISMATCH',
      allowedThreadIds: [...known.keys()],
      unknown,
      duplicates,
      invalid
    });
  const submitted = new Map();
  for (const decision of decisions) {
    exactKeys(
      decision,
      ['threadId', 'decision', 'reason', 'evidence'],
      ['threadId', 'decision', 'reason', 'evidence'],
      '裁决'
    );
    if (
      !DECISIONS.has(decision.decision) ||
      !specificReason(decision.reason) ||
      !Array.isArray(decision.evidence) ||
      decision.evidence.length === 0
    ) {
      fail('须逐项说明具体理由，并引用非空当前证据作驳回或当前正文已解决的裁决。');
    }
    const errors = validateEvidence(decision.evidence, body, metrics);
    if (
      threadSourceUnchanged(known.get(decision.threadId), body) &&
      decision.decision === 'resolved-in-current-body'
    )
      errors.push({ code: 'UNCHANGED_SOURCE_REQUIRES_COUNTEREVIDENCE_REJECTION' });
    submitted.set(decision.threadId, { decision, errors });
  }
  const dispositions = [],
    unresolved = [];
  for (const thread of threads) {
    const attempt = submitted.get(thread.threadId);
    if (!attempt || attempt.errors.length) {
      unresolved.push({
        ...copy(thread),
        disposition: 'unresolved',
        unresolvedReason: attempt ? 'invalid-current-evidence' : 'missing-decision',
        ...(attempt
          ? { attemptedDecision: copy(attempt.decision), evidenceErrors: attempt.errors }
          : {})
      });
      continue;
    }
    dispositions.push({
      threadId: thread.threadId,
      seat: thread.seat,
      issueId: thread.issueId,
      ...copy(attempt.decision),
      evidenceValidated: true
    });
  }
  // Valid source references are an auditable disposition, not a patch command,
  // a literary quality certificate, or an override of deterministic validators.
  return { dispositions, unresolved };
}

function threadSourceUnchanged(thread, body) {
  return (
    thread?.carried === true &&
    thread.sourceReports?.some(
      (s) => s.artifactSha256 === require('./writing-validation.cjs').sha256(body)
    )
  );
}
function scoreReportDispositions({ threads, reports, body, metrics }) {
  const candidates = new Map(),
    errors = [];
  for (const report of reports)
    for (const decision of Array.isArray(report.feedbackDecisions)
      ? report.feedbackDecisions
      : []) {
      const t = threads.find((t) => t.threadId === decision?.threadId);
      if (!t || t.currentlyReported) {
        errors.push({
          reportArtifactId: report.artifactId,
          threadId: decision?.threadId || null,
          reason: 'not-an-unreported-historical-thread'
        });
        continue;
      }
      try {
        const checked = validateFeedbackDecisions({
          threads: [t],
          decisions: [decision],
          body,
          metrics
        });
        if (checked.dispositions.length) {
          const group = candidates.get(t.threadId) || [];
          group.push({ ...checked.dispositions[0], reportArtifactId: report.artifactId });
          candidates.set(t.threadId, group);
        } else
          errors.push({
            reportArtifactId: report.artifactId,
            threadId: t.threadId,
            reason: 'invalid-current-evidence'
          });
      } catch {
        errors.push({
          reportArtifactId: report.artifactId,
          threadId: t.threadId,
          reason: 'invalid-decision-protocol'
        });
      }
    }
  const decisions = [],
    records = [];
  for (const [threadId, group] of candidates) {
    if (new Set(group.map((d) => d.decision)).size !== 1) {
      errors.push({ threadId, reason: 'conflicting-dispositions' });
      continue;
    }
    const { decision, reason, evidence } = group[0];
    decisions.push({ threadId, decision, reason, evidence });
    records.push({
      threadId,
      decision,
      reason,
      evidence,
      evidenceValidated: true,
      source: 'current-full-score-report',
      reportArtifactIds: [...new Set(group.map((d) => d.reportArtifactId))]
    });
  }
  return { decisions, records, errors };
}
module.exports = {
  collectBlockingFeedback,
  validateFeedbackDecisions,
  mergeBlockingFeedback,
  feedbackSignature,
  scoreReportDispositions
};
