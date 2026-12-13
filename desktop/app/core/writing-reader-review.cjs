'use strict';

// Source/protocol checks, never a classifier for good prose or an AI detector.
// These records belong to model review; they cannot confer author approval.
const { createHash } = require('node:crypto');
const SCHEMA = 'shengjiang.reader-review.v1';
const HISTORY_SCHEMA = 'shengjiang.reader-observations.v1';
const AXES = Object.freeze(['voice', 'momentum', 'payoff']);
const ISSUE_REFERENCE_CONTRACT = Object.freeze({
  schema: 'shengjiang.reader-issue-reference-contract.v1',
  field: 'issueId',
  valueTypes: Object.freeze(['non_blank_string', 'safe_integer']),
  maxStringLength: 160,
  requiredFor: Object.freeze(['optional', 'issue', 'still-applies']),
  forbiddenFor: Object.freeze(['none', 'keep', 'resolved', 'counterevidence']),
  targets: Object.freeze({
    optional: Object.freeze({
      field: 'advisories',
      kind: 'advisory',
      severities: Object.freeze(['P2', 'P3'])
    }),
    issue: Object.freeze({
      field: 'issues',
      kind: 'issue',
      severities: Object.freeze(['P0', 'P1'])
    }),
    'still-applies': Object.freeze({
      field: 'issues',
      kind: 'issue',
      severities: Object.freeze(['P0', 'P1'])
    })
  })
});
function readerIssueReferenceContract() {
  return structuredClone(ISSUE_REFERENCE_CONTRACT);
}
function readerIssueReferenceInstruction() {
  return 'issueId 是条件必填字段：decision=optional 时必须填写本报告 advisories 内唯一存在、P2/P3且非blocking的问题id；decision=issue/still-applies 时必须填写本报告 issues 内唯一存在的P0/P1问题id；decision=none/keep/resolved/counterevidence 时省略issueId。编号只关联本报告实际同源原句，不能引用旧稿、重复编号或无关问题；不得为补字段改变判断、降级实质问题或让软件代选关联。';
}
const sha = (value) => createHash('sha256').update(value).digest('hex');
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 1200) =>
  typeof value === 'string' && !!value.trim() && value.length <= max && !value.includes('\0');
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function fail(message, details) {
  throw Object.assign(new Error(message), {
    code: 'WRITING_READER_REVIEW',
    ...(details
      ? { details: { schema: 'shengjiang.reader-review-diagnostic.v1', ...details } }
      : {})
  });
}
function parse(value) {
  return typeof value === 'string'
    ? JSON.parse(
        value
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
      )
    : value;
}
function id(value) {
  return typeof value === 'string' && value.trim() && value.length <= 160
    ? value
    : Number.isSafeInteger(value)
      ? String(value)
      : null;
}
function currentQuote(value, body) {
  return text(value, 600) && body.includes(value);
}
const readerHistoryDecisionGuidance =
  '若旧观察是 optional，而你核对当前正文后仍判断为可选建议，回应写 optional，issueId 指向本报告 advisories 中同一建议的 P2/P3 编号。若你确实认定当前仍有实质阅读障碍，回应才写 still-applies，并用本报告 issues 中同一问题的 P0/P1 编号。请根据原文独立裁定；不能为了匹配编号虚构实质问题、降低严重度或删除旧观察。每个 observationRef 单独回应，即使两项引用同一建议。';
function readerIssueReferenceIndex(report, body) {
  const byId = new Map(),
    entries = [];
  for (const field of ['issues', 'advisories']) {
    for (const [index, note] of (Array.isArray(report?.[field]) ? report[field] : []).entries()) {
      const key = object(note) ? id(note.id) : null;
      if (!key) continue;
      const path = field + '[' + index + ']';
      const ref = {
        id: key,
        kind: field === 'issues' ? 'issue' : 'advisory',
        field,
        severity: String(note.severity || '').toUpperCase(),
        quote: typeof note.quote === 'string' ? note.quote : null,
        quotePath: path + '.quote',
        idPath: path + '.id',
        blocking: note.blocking === true,
        currentQuoteVerified: typeof body === 'string' && currentQuote(note.quote, body)
      };
      entries.push(ref);
      byId.set(key, byId.has(key) ? null : ref);
    }
  }
  return { byId, entries };
}
function readerIssueReferenceProblem(byId, decision, issueId) {
  const key = id(issueId),
    target = ISSUE_REFERENCE_CONTRACT.targets[decision];
  if (!byId.has(key)) return 'ISSUE_ID_UNKNOWN';
  const ref = byId.get(key);
  if (!ref) return 'ISSUE_ID_DUPLICATE';
  if (
    !target ||
    ref.field !== target.field ||
    !target.severities.includes(ref.severity) ||
    (decision === 'optional' && ref.blocking)
  )
    return 'ISSUE_REFERENCE_CATEGORY_MISMATCH';
  return null;
}
function historyItems(history) {
  if (history === null || history === undefined) return [];
  if (
    !object(history) ||
    history.schema !== HISTORY_SCHEMA ||
    !Array.isArray(history.observations) ||
    history.observations.length > 6
  )
    fail('旧阅读观察必须是运行时给定的有界来源记录。');
  const ids = new Set();
  for (const h of history.observations) {
    if (
      !object(h) ||
      !id(h.id) ||
      ids.has(h.id) ||
      !digest(h.artifactSha256) ||
      !text(h.reportArtifactId, 200) ||
      !digest(h.reportSha256) ||
      !['issue', 'optional'].includes(h.decision) ||
      !text(h.quote, 600) ||
      !text(h.reason, 1200)
    )
      fail('旧阅读观察缺少唯一编号或原报告来源。');
    ids.add(h.id);
  }
  return history.observations;
}

// Earlier instructions ambiguously said "also give historyResponses". Accept
// that one explicit top-level location without inventing or editing any reply.
// The returned view is separate from the saved, byte-preserved model artifact.
function normalizeReaderHistoryShape(report) {
  if (!object(report) || !object(report.readerReview) || report.historyResponses === undefined)
    return report;
  if (report.readerReview.historyResponses !== undefined)
    fail(
      'historyResponses 同时出现在报告顶层和 readerReview 内；须只保留 readerReview.historyResponses，不能合并或选择其中一份。',
      {
        path: 'readerReview.historyResponses',
        reason: 'AMBIGUOUS_HISTORY_RESPONSE_LOCATION',
        receivedPaths: ['historyResponses', 'readerReview.historyResponses']
      }
    );
  const { historyResponses, ...rest } = report;
  return { ...rest, readerReview: { ...report.readerReview, historyResponses } };
}
function readerHistoryResponseContract({ artifactSha256, history = null } = {}) {
  const items = historyItems(history);
  return {
    schema: 'shengjiang.reader-history-response-contract.v1',
    path: 'readerReview.historyResponses',
    artifactSha256,
    expectedCount: items.length,
    expectedObservationIds: items.map((h) => h.id),
    observations: items.map((h) => ({
      observationId: h.id,
      priorDecision: h.decision,
      priorArtifactSha256: h.artifactSha256,
      reportArtifactId: h.reportArtifactId,
      reportSha256: h.reportSha256,
      sameBodySha256: h.artifactSha256 === artifactSha256,
      allowedDecisions: [
        'still-applies',
        'counterevidence',
        ...(h.artifactSha256 === artifactSha256 ? [] : ['resolved']),
        ...(h.decision === 'optional' ? ['optional'] : [])
      ]
    })),
    instruction:
      '每个给定 observationId 恰好一条实际回应；不自行选择解决结论。当前引文及问题编号均须通过同版核验，旧观察仍以 previousReaderObservations 的来源为准。'
  };
}
function historyCoverageDiagnostic(responses, contract) {
  const list = Array.isArray(responses) ? responses : [],
    expected = contract.expectedObservationIds,
    counts = new Map(),
    invalidResponseIndexes = [];
  for (const [i, response] of list.entries()) {
    if (!object(response) || !id(response.observationId)) {
      invalidResponseIndexes.push(i);
      continue;
    }
    counts.set(response.observationId, (counts.get(response.observationId) || 0) + 1);
  }
  const receivedObservationIds = [...counts.keys()],
    missingObservationIds = expected.filter((k) => !counts.has(k)),
    unexpectedObservationIds = receivedObservationIds.filter((k) => !expected.includes(k)),
    duplicateObservationIds = receivedObservationIds.filter((k) => counts.get(k) > 1);
  if (
    Array.isArray(responses) &&
    list.length === expected.length &&
    !missingObservationIds.length &&
    !unexpectedObservationIds.length &&
    !duplicateObservationIds.length &&
    !invalidResponseIndexes.length
  )
    return null;
  return {
    path: contract.path,
    reason: 'HISTORY_RESPONSE_COVERAGE',
    expectedCount: expected.length,
    receivedCount: Array.isArray(responses) ? list.length : null,
    receivedType: responses === null ? 'null' : typeof responses,
    expectedObservationIds: expected,
    receivedObservationIds,
    missingObservationIds,
    unexpectedObservationIds,
    duplicateObservationIds,
    invalidResponseIndexes,
    historyResponseContract: contract
  };
}

function validateReaderReview(
  raw,
  {
    body,
    artifactSha256,
    required = false,
    history = null,
    sourceSelection = false,
    sourceSelectionTemplateVersion = 1
  } = {}
) {
  if (![1, 2, 3].includes(sourceSelectionTemplateVersion))
    fail('读者来源合同版本未知，未替换为当前合同。');
  const original = parse(raw),
    report = normalizeReaderHistoryShape(original),
    review = report?.readerReview;
  if (!review) {
    if (required)
      fail(
        '本轮小说正文缺少 readerReview：须用当前引文说明首处阅读阻力、人物声纹、净推进和期待兑现，不能只给分数或 coverage。'
      );
    return { reported: false, evidenceVerified: false, modelOnly: true, humanReviewed: false };
  }
  if (
    typeof body !== 'string' ||
    sha(body) !== artifactSha256 ||
    !object(review) ||
    review.schema !== SCHEMA ||
    review.artifactSha256 !== artifactSha256
  )
    fail('读者体验证据未绑定本轮实际正文 SHA。');
  const prior = historyItems(history),
    contract = readerHistoryResponseContract({ artifactSha256, history }),
    responses = review.historyResponses === undefined ? [] : review.historyResponses,
    historyDiagnostic = historyCoverageDiagnostic(responses, contract);
  const quoteErrors = [];
  function inspectQuote(quote, path) {
    const reason =
      typeof quote !== 'string' || !quote.trim()
        ? 'QUOTE_MISSING'
        : quote.length > 600
          ? 'QUOTE_TOO_LONG'
          : quote.includes('\0')
            ? 'QUOTE_INVALID_CHARACTER'
            : !body.includes(quote)
              ? 'QUOTE_NOT_IN_CURRENT_BODY'
              : null;
    if (reason)
      quoteErrors.push({
        path,
        reason,
        ...(typeof quote === 'string'
          ? {
              quote: quote.slice(0, 640),
              quoteLength: quote.length,
              quoteTruncated: quote.length > 640
            }
          : { receivedType: quote === null ? 'null' : typeof quote }),
        expected: 'verbatim_contiguous_current_body_without_added_quotation_marks'
      });
  }
  function inspectEntry(entry, path) {
    if (!object(entry)) return;
    inspectQuote(entry.quote, path + '.quote');
    if (Array.isArray(entry.relatedQuotes))
      entry.relatedQuotes.forEach((quote, i) =>
        inspectQuote(quote, path + '.relatedQuotes[' + i + ']')
      );
  }
  inspectEntry(review.firstResistance, 'readerReview.firstResistance');
  if (Array.isArray(review.checks))
    review.checks.forEach((entry, i) => inspectEntry(entry, 'readerReview.checks[' + i + ']'));
  if (Array.isArray(review.historyResponses))
    review.historyResponses.forEach((entry, i) =>
      inspectEntry(entry, 'readerReview.historyResponses[' + i + ']')
    );
  if (historyDiagnostic)
    fail(
      'readerReview.historyResponses 须逐项回应本轮 ' +
        contract.expectedCount +
        ' 条旧阅读观察，当前收到 ' +
        (historyDiagnostic.receivedCount ?? '非数组') +
        ' 条。缺失编号：' +
        JSON.stringify(historyDiagnostic.missingObservationIds) +
        '；未知编号：' +
        JSON.stringify(historyDiagnostic.unexpectedObservationIds) +
        '；重复编号：' +
        JSON.stringify(historyDiagnostic.duplicateObservationIds) +
        '。按 diagnostic.historyResponseContract 完整填写嵌套数组；旧高分或省略问题不构成处置。',
      { ...historyDiagnostic, violations: quoteErrors, totalViolations: quoteErrors.length }
    );
  if (quoteErrors.length) {
    const first = quoteErrors[0],
      shown = quoteErrors
        .slice(0, 3)
        .map((e) => e.path + ' = ' + JSON.stringify(e.quote ?? e.receivedType))
        .join('；');
    fail(
      '读者引文核验失败：' +
        shown +
        '。原因 ' +
        first.reason +
        '；必须复制当前正文中的逐字连续片段，不得自行补开头或结尾引号、改标点或拼接句子。共' +
        quoteErrors.length +
        '处，逐项纠正 diagnostic.violations，不改正文。',
      {
        path: first.path,
        reason: first.reason,
        quote: first.quote,
        artifactSha256,
        violations: quoteErrors.slice(0, 24),
        totalViolations: quoteErrors.length,
        violationsTruncated: quoteErrors.length > 24
      }
    );
  }
  const { byId: references, entries: referenceEntries } = readerIssueReferenceIndex(report, body),
    issueQuoteErrors = [],
    issueAnchorBindings = [];
  function referenceDiagnostic(entry, path, reason) {
    const target = ISSUE_REFERENCE_CONTRACT.targets[entry.decision],
      actual = id(entry.issueId),
      allowedReferences = referenceEntries
        .filter(
          (ref) =>
            references.get(ref.id) &&
            ref.currentQuoteVerified &&
            target &&
            ref.field === target.field &&
            target.severities.includes(ref.severity) &&
            !(entry.decision === 'optional' && ref.blocking)
        )
        .map(({ currentQuoteVerified, ...ref }) => ref);
    return {
      path:
        (sourceSelection ? path.replace(/^readerReview\./, 'readerReview.selection.') : path) +
        '.issueId',
      normalizedPath: path + '.issueId',
      inputPath:
        (sourceSelection ? path.replace(/^readerReview\./, 'readerReview.selection.') : path) +
        '.issueId',
      ...(sourceSelection
        ? { selectionPath: path.replace(/^readerReview\./, 'readerReview.selection.') + '.issueId' }
        : {}),
      reason,
      decision: entry.decision,
      actualID:
        entry.issueId === undefined
          ? null
          : typeof entry.issueId === 'string'
            ? entry.issueId.slice(0, 200)
            : entry.issueId,
      actualIDPresent: Object.hasOwn(entry, 'issueId'),
      ...(typeof entry.issueId === 'string' && entry.issueId.length > 200
        ? { actualIDTruncated: true }
        : {}),
      allowedReferences,
      duplicateReferenceIds: [...references]
        .filter(([, value]) => value === null)
        .map(([key]) => key),
      ...(actual && references.get(actual)
        ? { actualReference: referenceEntries.find((ref) => ref.id === actual) }
        : {}),
      issueReferenceContract: readerIssueReferenceContract(),
      artifactSha256,
      instruction:
        '只核对本报告当前实际问题关联；allowedReferences 是有效编号与当前原句的范围，不是软件推荐。由模型判断是否同一问题，不能按语义自动补编号、改正文、改decision/reason/impact、删除旧实质问题或降级凑通过。没有真正对应项时不得硬选。'
    };
  }
  function checkEntry(entry, allowed, label, path) {
    if (!object(entry)) fail(label + '须为判断对象。', { path, reason: 'ENTRY_NOT_OBJECT' });
    if (!allowed.includes(entry.decision))
      fail(label + '的 decision 不合法。', {
        path: path + '.decision',
        reason: 'INVALID_DECISION',
        allowed,
        received: entry.decision
      });
    if (!text(entry.reason, 1200))
      fail(label + '须说明具体原因（reason，1至1200字符）。', {
        path: path + '.reason',
        reason: 'INVALID_REASON'
      });
    if (sourceSelectionTemplateVersion === 3) {
      if (
        Object.hasOwn(entry, 'impact') &&
        (typeof entry.impact !== 'string' ||
          entry.impact.length > 800 ||
          entry.impact.includes('\0'))
      )
        fail(label + '可选 impact 若提供，须为不超过800字符且不含空字符的字符串。', {
          path: path + '.impact',
          reason: 'INVALID_IMPACT',
          optional: true
        });
    } else if (!text(entry.impact, 800))
      fail(label + '须说明阅读影响（impact，1至800字符）。', {
        path: path + '.impact',
        reason: 'INVALID_IMPACT'
      });
    if (
      entry.relatedQuotes !== undefined &&
      (!Array.isArray(entry.relatedQuotes) ||
        entry.relatedQuotes.length > 2 ||
        entry.relatedQuotes.some((q) => !currentQuote(q, body)))
    )
      fail(label + '补充引文最多两条，且都须来自当前正文。');
    const issue = id(entry.issueId),
      needsIssue = ISSUE_REFERENCE_CONTRACT.requiredFor.includes(entry.decision);
    if (!needsIssue) {
      if (entry.issueId !== undefined && entry.issueId !== null && entry.issueId !== '')
        fail(
          label + '保留或反证判断不能同时引用未解决问题。',
          referenceDiagnostic(entry, path, 'ISSUE_ID_FORBIDDEN')
        );
      return;
    }
    if (!issue)
      fail(
        label +
          '的 ' +
          path +
          '.issueId 条件必填，当前缺少有效编号；须由模型从本报告真实对应项明确关联，不能自动补填。',
        referenceDiagnostic(
          entry,
          path,
          entry.issueId === undefined ||
            entry.issueId === null ||
            entry.issueId === '' ||
            (typeof entry.issueId === 'string' && !entry.issueId.trim())
            ? 'ISSUE_ID_MISSING'
            : 'ISSUE_ID_INVALID'
        )
      );
    const problem = readerIssueReferenceProblem(references, entry.decision, issue);
    if (problem === 'ISSUE_ID_UNKNOWN')
      fail(
        label +
          '的 ' +
          path +
          '.issueId 引用未知编号 ' +
          JSON.stringify(issue) +
          '；只能引用本报告当前唯一存在的问题。',
        referenceDiagnostic(entry, path, problem)
      );
    if (problem === 'ISSUE_ID_DUPLICATE')
      fail(
        label +
          '的 ' +
          path +
          '.issueId 引用重复编号 ' +
          JSON.stringify(issue) +
          '；无法唯一关联本报告问题。',
        referenceDiagnostic(entry, path, problem)
      );
    if (problem) {
      const diagnostic = referenceDiagnostic(entry, path, problem);
      diagnostic.repairFieldPaths = [
        diagnostic.path.replace(/\.issueId$/, '.decision'),
        diagnostic.path
      ];
      diagnostic.instruction =
        '核对本项实际判断以及同报告问题的分类、编号和严重度。由审读者依据当前正文逐项判断哪个字段有误，保留有据的原判断和分数。' +
        readerHistoryDecisionGuidance;
      fail(
        label +
          '严重度不一致：实质阅读问题须在 issues 标 P0/P1，纯审美取舍才可在 advisories 标 P2/P3。',
        diagnostic
      );
    }
    const note = references.get(issue);
    const quotes = [entry.quote, ...(entry.relatedQuotes || [])],
      anchorCurrent = currentQuote(note.quote, body);
    if (sourceSelectionTemplateVersion === 3 && anchorCurrent) {
      const start = body.indexOf(note.quote),
        input = sourceSelection ? path.replace(/^readerReview\./, 'readerReview.selection.') : path;
      issueAnchorBindings.push({
        schema: 'shengjiang.reader-issue-anchor-binding.v1',
        path: input + '.issueId',
        issueId: entry.issueId,
        anchorPath: note.quotePath,
        anchorQuote: note.quote,
        anchorQuoteSha256: sha(note.quote),
        anchorFirstExactRange: { start, end: start + note.quote.length },
        anchorRangeMeaning: 'first_exact_match_not_model_selected_location',
        entryQuoteSha256: sha(entry.quote),
        relatedQuoteSha256s: (entry.relatedQuotes || []).map(sha),
        artifactSha256,
        relationship: 'model_asserted_same_issue',
        authority: 'software_runtime',
        semanticRelationshipVerified: false,
        literaryQualityProven: false,
        modelJudgmentFieldsUnmodified: true
      });
    }
    if (
      !anchorCurrent ||
      (sourceSelectionTemplateVersion !== 3 &&
        !quotes.some((q) => q.includes(note.quote) || note.quote.includes(q)))
    ) {
      const input = sourceSelection
          ? path.replace(/^readerReview\./, 'readerReview.selection.')
          : original.historyResponses !== undefined
            ? path.replace(/^readerReview\.historyResponses/, 'historyResponses')
            : path,
        entryPath = input + '.issueId',
        entryQuotePath = input + (sourceSelection ? '.quoteId' : '.quote'),
        relatedQuotesPath = input + (sourceSelection ? '.relatedQuoteIds' : '.relatedQuotes'),
        anchorPath = note.quotePath;
      const detail = {
        issueId: issue,
        issueQuotePath: anchorPath,
        issueQuote: typeof note.quote === 'string' ? note.quote : null,
        issueQuoteIsCurrent: anchorCurrent,
        entryPath,
        normalizedEntryPath: path + '.issueId',
        entryQuotePath,
        entryQuote: entry.quote,
        entryQuotes: quotes,
        relatedQuotesPath,
        normalizedRelatedQuotesPath: path + '.relatedQuotes',
        availableRelatedQuotes: anchorCurrent ? [note.quote] : []
      };
      if (!anchorCurrent)
        issueQuoteErrors.push({
          ...detail,
          path: anchorPath,
          inputPath: anchorPath,
          normalizedPath: anchorPath,
          reason: 'ISSUE_QUOTE_NOT_IN_CURRENT_BODY',
          repairFieldPaths: [anchorPath],
          instruction:
            '问题引句本身不是当前正文中的有效连续原串，只改来源编号不能修复。由模型重核同一问题的当前证据，仅纠正 ' +
            anchorPath +
            ' 的无效引文；保留原问题编号、实质判断、严重度、理由、建议和有效分数，不改正文。必须逐字复制同一连续范围并保留真实标点与换行，或由模型选择确能证明同一问题的当前连续短引文；不得自动补换行、去空白、拼接片段、降级或删掉实质问题来过门。若无当前证据，不得编造引文。'
        });
      else
        issueQuoteErrors.push({
          ...detail,
          path: entryPath,
          inputPath: entryPath,
          normalizedPath: path + '.issueId',
          reason: 'ISSUE_QUOTE_MISMATCH',
          repairFieldPaths: [entryPath, entryQuotePath, relatedQuotesPath],
          instruction:
            '问题引句已是当前连续原文，但本项来源没有覆盖它。若确属同一跨段或跨章问题，保留当前主引文，' +
            (sourceSelection
              ? '由模型从本次目录选择对应anchor的编号放入 ' + relatedQuotesPath
              : '并把对应问题的真实当前anchor放入本项relatedQuotes') +
            '（最多两条），说明两处如何共同构成该问题。若是无关问题，不得硬塞引句凑通过；核对正确问题关联，保留已有实质问题及有效问题引句。不得改正文、凭语义自动放行或将问题改成keep。'
        });
    }
  }
  checkEntry(
    review.firstResistance,
    ['none', 'optional', 'issue'],
    '首处阅读阻力',
    'readerReview.firstResistance'
  );
  if (
    !Array.isArray(review.checks) ||
    review.checks.length !== AXES.length ||
    !AXES.every((axis) => review.checks.filter((c) => c?.axis === axis).length === 1)
  )
    fail('读者体验须紧凑记录 voice、momentum、payoff 三个不同检查，不要求逐段 JSON。');
  for (const [i, c] of review.checks.entries())
    checkEntry(
      c,
      ['keep', 'optional', 'issue'],
      '读者体验 ' + c.axis,
      'readerReview.checks[' + i + ']'
    );
  for (const [i, response] of responses.entries()) {
    const previous = prior.find((h) => h.id === response.observationId);
    const path = 'readerReview.historyResponses[' + i + ']',
      detail = {
        path: path + '.decision',
        observationId: previous.id,
        historyResponseContract: contract
      };
    if (response.decision === 'resolved' && previous.artifactSha256 === artifactSha256)
      fail('正文 SHA 未变化，不能把旧阅读问题标为已修改解决；须具体反证或保留。', {
        ...detail,
        reason: 'SAME_BODY_CANNOT_RESOLVE'
      });
    if (response.decision === 'optional' && previous.decision === 'issue')
      fail('旧实质阅读问题不能直接降为可选建议；须当前具体反证或实际修稿复验。', {
        ...detail,
        reason: 'SUBSTANTIVE_HISTORY_CANNOT_DOWNGRADE'
      });
    checkEntry(
      response,
      ['still-applies', 'resolved', 'counterevidence', 'optional'],
      '旧阅读观察回应',
      path
    );
  }
  if (issueQuoteErrors.length) {
    const first = issueQuoteErrors[0];
    fail(
      '读者问题引文核验失败：' +
        first.path +
        '，原因 ' +
        first.reason +
        '。' +
        first.instruction +
        '共 ' +
        issueQuoteErrors.length +
        ' 项，按 diagnostic.violations 的实际 reason/path 逐项核对。',
      {
        ...first,
        artifactSha256,
        violations: issueQuoteErrors,
        totalViolations: issueQuoteErrors.length
      }
    );
  }
  const result = {
    ...structuredClone(review),
    historyResponses: structuredClone(responses),
    historyResponsesSourcePath:
      original.historyResponses !== undefined
        ? 'historyResponses'
        : 'readerReview.historyResponses',
    reported: true,
    evidenceVerified: true,
    artifactSha256,
    historyObservationIds: prior.map((h) => h.id),
    modelOnly: true,
    humanReviewed: false,
    authorApproved: false,
    literaryQualityProven: false
  };
  // Version authority is a caller-supplied, verified frozen contract, never a
  // model field. A legacy/literal response cannot opt itself into version 3.
  delete result.sourceSelectionTemplateVersion;
  delete result.issueAnchorBindings;
  if (sourceSelectionTemplateVersion === 3)
    Object.assign(result, { sourceSelectionTemplateVersion: 3, issueAnchorBindings });
  return result;
}

function readerReviewInstruction({ artifactSha256, history = null } = {}) {
  const contract = readerHistoryResponseContract({ artifactSha256, history }),
    count = contract.expectedCount;
  return (
    readerIssueReferenceInstruction() +
    '\n' +
    `小说正文的读者审读是唯一评分 JSON 内的 readerReview 属性。先独立读实际正文，再看方案解释或历史分数。请把上述评分示例的最后一个右花括号留到 readerReview 填完后再闭合，勿生成第二个顶层 JSON。完整输出的顶层 schema 始终为 "shengjiang.editor-report.v2"；以下 schema、artifactSha256、firstResistance、checks 和 historyResponses 全部填写在嵌套的 readerReview 对象中。schema="${SCHEMA}"，artifactSha256="${artifactSha256}"。firstResistance:{decision:"none|optional|issue",quote:"首处想跳读、困惑或期待落空的当前原句；确无阻力则举一处承担阅读任务的实际片段",reason:"具体原因",impact:"对理解、兴趣、人物感受的实际影响",issueId:"optional/issue 时引用本报告实际编号，其余省略"}；checks 仅三项，每项 {axis:"voice|momentum|payoff",decision:"keep|optional|issue",quote:"当前连续短引文",relatedQuotes:["必要时最多两处对照原句"],reason:"实际判断",impact:"具体阅读影响",issueId:"仅 optional/issue 填"}。voice 看人物欲望、回应和各人语气是否可信，不要求每人刻意口癖；momentum 看场景与段落有何新信息、选择、关系或情绪变化，相同主题换人重复不自动算推进；payoff 看本轮范围内承诺与情绪是否实际兑现，不能要求尚未送审的后文，留白与伏笔不自动算错。quote 每条最多600字，reason 最多1200字，impact 最多800字。不按检测词、句式频率、段长或负面问题配额判错，不强求发现问题。实质阅读阻力即使事实无误且分数高，也必须进入 issues 的 P0/P1；只改变个人审美选择而不损害人物、推进或阅读理解的才可 optional，须引用 advisories 的 P2/P3，并说明不构成实质损害的原因。issueId 必须唯一且对应本项 quote 或 relatedQuotes 中的当前引文，不得用无关问题凑检查。同一问题横跨多段或多章时，保留本项当前主引文，并在 relatedQuotes 内加入该 issueId 的 issues/advisories.quote 实际原句作为anchor（最多两条对照），说明两处联系；不可只因语义相关而省掉明确anchor，也不为通过校验牵强挂无关问题。${count ? `context.previousReaderObservations 提供${count}条有来源的旧观察，不是旧票或当前正文。必须在 readerReview 对象内部给 historyResponses 数组（完整路径 readerReview.historyResponses，禁止放报告顶层），逐条 {observationId:"给定id",decision:"still-applies|resolved|counterevidence|optional",quote:"当前短引文",reason:"当前证据如何支持处理",impact:"实际阅读影响",issueId:"still-applies 引当前 P0/P1；optional 引当前 P2/P3，其余省略"}。同 SHA 不得 resolved；旧 issue 不得直接变 optional；counterevidence 须具体说明原判断为何不成立，不能靠更高分或后面有作用概括抹去当场重复。旧 optional 可以有据保留，不为清零强改。` : 'readerReview.historyResponses 给空数组。'}完整历史回应清单（每个id恰好一项，缺一即未完成；只填真实判断，不预选处理结论）：${JSON.stringify(contract)}。程序只检查来源和协议，不能证明文学质量；这些是模型读者判断，不冒称真人审稿或作者批准。`
  );
}

// Read-only historical context, bounded by latest observed report per seat and six
// actual observations. No semantic extraction from summaries or silent vote.
function readerHistoryFromArtifacts(artifacts, { targetKey, artifactSha256, limit = 6 } = {}) {
  if (!Array.isArray(artifacts) || !Number.isSafeInteger(limit) || limit < 0 || limit > 6)
    throw new TypeError('阅读历史需要工件数组及 0–6 的上限。');
  const seats = new Map();
  const sourceObservations = (r) => {
    const candidates = [];
    if (r.readerReview?.schema === SCHEMA) {
      for (const item of [
        r.readerReview.firstResistance,
        ...(Array.isArray(r.readerReview.checks) ? r.readerReview.checks : [])
      ])
        if (object(item) && ['issue', 'optional'].includes(item.decision))
          candidates.push({ ...item, legacy: false });
    } else
      for (const note of Array.isArray(r.advisories) ? r.advisories : [])
        if (object(note) && ['P2', 'P3'].includes(String(note.severity).toUpperCase()))
          candidates.push({ ...note, decision: 'optional', legacy: true });
    return candidates.filter((c) => text(c.quote, 600) && text(c.reason, 1200));
  };
  for (const a of artifacts) {
    if (
      a?.stepId !== 'editor_report' ||
      typeof a.content !== 'string' ||
      sha(a.content) !== a.sha256 ||
      !digest(a.reviewedSha256) ||
      !text(a.id, 200)
    )
      continue;
    const tagged = typeof a.feedbackTargetKey === 'string';
    if (tagged ? a.feedbackTargetKey !== targetKey : a.reviewedSha256 !== artifactSha256) continue;
    try {
      const r = parse(a.content),
        seat = (a.reviewer || a).seat;
      if (r.reviewTarget === 'plan' || r.artifactSha256 !== a.reviewedSha256 || !id(seat)) continue;
      const candidates = sourceObservations(r);
      if (!candidates.length) continue;
      const previous = seats.get(String(seat));
      if (!previous || String(a.createdAt || '') >= String(previous.a.createdAt || ''))
        seats.set(String(seat), { a, candidates });
    } catch {}
  }
  const observations = [],
    seen = new Set();
  let available = 0;
  const entries = [...seats.values()].sort((x, y) =>
    String(y.a.createdAt || '').localeCompare(String(x.a.createdAt || ''))
  );
  for (const { a, candidates } of entries) {
    for (const candidate of candidates) {
      if (!text(candidate.quote, 600) || !text(candidate.reason, 1200)) continue;
      const signature = sha(
        JSON.stringify([candidate.quote, candidate.reason, candidate.decision])
      );
      if (seen.has(signature)) continue;
      seen.add(signature);
      available++;
      if (observations.length >= limit) continue;
      observations.push({
        id: 'reader:' + sha(JSON.stringify([a.id, a.sha256, signature])).slice(0, 32),
        reportArtifactId: a.id,
        reportSha256: a.sha256,
        artifactSha256: a.reviewedSha256,
        seat: (a.reviewer || a).seat,
        decision: candidate.decision,
        quote: candidate.quote,
        reason: candidate.reason,
        ...(AXES.includes(candidate.axis) ? { axis: candidate.axis } : {}),
        legacy: candidate.legacy === true,
        currentTextEvidence: false,
        historyOnly: true
      });
    }
  }
  return {
    schema: HISTORY_SCHEMA,
    targetKey: targetKey || null,
    observations,
    availableObservations: available,
    omittedObservations: available - observations.length,
    completeHistoryClaimed: false,
    originalReportsPreserved: true,
    instruction:
      '原报告中的观察仅作历史定位；当前引文需重新核读。未展示的更早意见仍在原工件，实质 P1 由独立完整反馈积压继续处理。'
  };
}

module.exports = {
  SCHEMA,
  HISTORY_SCHEMA,
  AXES,
  validateReaderReview,
  readerReviewInstruction,
  readerHistoryFromArtifacts,
  normalizeReaderHistoryShape,
  readerHistoryResponseContract,
  readerIssueReferenceContract,
  readerIssueReferenceInstruction,
  readerIssueReferenceIndex,
  readerIssueReferenceProblem,
  readerHistoryDecisionGuidance
};
