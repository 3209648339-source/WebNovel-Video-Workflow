'use strict';
// Deterministic contract checks and evidence validation, never a literary PASS.
const crypto = require('node:crypto');
const { isIndonesian, countKata } = require('./writing-market.cjs');
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const countWriting = (value, input) =>
  isIndonesian(input) ? countKata(value) : countEffective(value);
const countEffective = (value) =>
  Array.from(String(value ?? '')).filter((c) => !/[\s\u200b\ufeff]/u.test(c)).length;
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function plain(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('INVALID_REVIEW', `${label}必须是对象。`);
  return value;
}
function bounded(value, label, max = 20000) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    fail('INVALID_REVIEW', `${label}为空、过长或含非法字符。`);
  return value;
}
function extractManuscript(value) {
  const text = String(value ?? '')
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n');
  let lines = text.split('\n');
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0 && end < 100) lines = lines.slice(end + 1);
  }
  const introHead = /^(?:#{1,6}\s*)?(?:第[0零]章(?:[\s:：·.-]*导语)?|导语)\s*$/u;
  const chapterHead =
    /^(?:#{1,6}\s*)?(?:第[一二三四五六七八九十百千万零〇\d]+[章节回](?:[\s:：·.-].*)?|Bab\s+\d+(?:[\s:—.-].*)?)$/iu;
  const separator = lines.findIndex((l) => l.trim() === '.....'),
    explicitIntro = lines.findIndex((l) => introHead.test(l.trim()));
  const firstChapter = lines.findIndex(
    (l) => chapterHead.test(l.trim()) && !introHead.test(l.trim())
  );
  const inferredIntro =
    explicitIntro < 0 && separator >= 0 && (firstChapter < 0 || firstChapter > separator);
  const intro = [],
    body = [];
  let inIntro = false,
    chapters = 0;
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (introHead.test(trimmed)) {
      inIntro = true;
      return;
    }
    if (trimmed === '.....') {
      inIntro = false;
      return;
    }
    if (chapterHead.test(trimmed)) {
      inIntro = false;
      chapters++;
      return;
    }
    if (/^#{1,6}\s/.test(trimmed) || trimmed === '全文完' || /^《[^》\n]{1,200}》$/.test(trimmed))
      return;
    if (inIntro || (inferredIntro && index < separator)) intro.push(line);
    else body.push(line);
  });
  return {
    text,
    body: body.join('\n'),
    intro: intro.join('\n'),
    chapters,
    hasIntro: explicitIntro >= 0 || inferredIntro,
    hasSeparator: separator >= 0,
    completeMarker:
      lines
        .filter((l) => l.trim())
        .at(-1)
        ?.trim() === '全文完'
  };
}
function sourceOverlap(reference, body, { minimum = 15, limit = 30 } = {}) {
  if (
    !Number.isInteger(minimum) ||
    minimum < 8 ||
    minimum > 200 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200
  )
    throw new Error('重合候选参数超出范围。');
  // Normalize layout only for this candidate scan, never for artifact identity.
  const source = String(reference ?? '').replace(/\s+/g, ''),
    target = String(body ?? '').replace(/\s+/g, '');
  if (source.length < minimum || target.length < minimum) return [];
  const windows = new Set();
  for (let i = 0; i <= source.length - minimum; i++) windows.add(source.slice(i, i + minimum));
  const found = [];
  for (let i = 0; i <= target.length - minimum && found.length < limit; i++) {
    if (!windows.has(target.slice(i, i + minimum))) continue;
    let end = i + minimum;
    while (end < target.length && end - i < 600 && source.includes(target.slice(i, end + 1))) end++;
    found.push({
      code: 'SOURCE_OVERLAP_CANDIDATE',
      quote: target.slice(i, end),
      normalizedOffset: i,
      length: end - i,
      automaticVerdict: false
    });
    i = end - 1;
  }
  return found;
}
function targetLengthMetrics(totalCharacters, input = {}) {
  const target = input.targetTotalWords;
  return Number.isSafeInteger(target) && target > 0
    ? {
        targetTotalWords: target,
        minimumBodyCharacters: input.minWords,
        maximumTotalCharacters: input.maxWords,
        targetDeviationCharacters: totalCharacters - target,
        remainingToTarget: target - totalCharacters
      }
    : {};
}
function runtimeMetrics(value, input = {}) {
  const p = extractManuscript(value),
    bodyCharacters = countWriting(p.body, input),
    introCharacters = countWriting(p.intro, input);
  return {
    bodyCharacters,
    introCharacters,
    totalCharacters: bodyCharacters + introCharacters,
    chapterHeadings: p.chapters,
    ...targetLengthMetrics(bodyCharacters + introCharacters, input),
    ...(isIndonesian(input)
      ? {
          countUnit: 'words',
          bodyWords: bodyCharacters,
          introWords: introCharacters,
          counter: 'whitespace_lexical_units',
          rawBodyCharacters: countEffective(p.body)
        }
      : {})
  };
}
function validateManuscript(
  value,
  {
    kind = 'short',
    minWords,
    maxWords,
    reference = '',
    complete = false,
    expectedChapters,
    targetMarket,
    market,
    targetTotalWords,
    lengthMode
  } = {}
) {
  const locale = { targetMarket, market },
    indonesian = isIndonesian(locale),
    unit = indonesian ? 'kata' : '字';
  const parsed = extractManuscript(value),
    isLong = ['long', 'long-chapter', 'chapter'].includes(kind),
    isArticle = kind === 'article';
  const minimum = minWords ?? (isLong ? 2000 : isArticle ? 0 : 8000),
    maximum = maxWords ?? (isLong ? 3500 : isArticle ? 200000 : 30000);
  if (
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum < 0 ||
    maximum < minimum
  )
    throw new Error('本次字数上下限无效。');
  const bodyCharacters = countWriting(parsed.body, locale),
    introCharacters = countWriting(parsed.intro, locale),
    totalCharacters = bodyCharacters + introCharacters;
  const blocking = [],
    candidates = [],
    add = (code, message, details = {}) =>
      blocking.push({ code, severity: 'P1', message, ...details });
  if (!bodyCharacters) add('EMPTY_BODY', '没有可计数的正文。');
  if (bodyCharacters < minimum)
    add(
      'BODY_BELOW_MINIMUM',
      `纯章节正文 ${bodyCharacters} ${unit}，未达到本次下限 ${minimum} ${unit}。`
    );
  if (totalCharacters > maximum)
    add(
      'TOTAL_ABOVE_MAXIMUM',
      `正文加导语 ${totalCharacters} ${unit}，超过本次上限 ${maximum} ${unit}。`
    );
  if (expectedChapters !== undefined) {
    if (!Number.isSafeInteger(expectedChapters) || expectedChapters < 1 || expectedChapters > 100)
      throw new Error('本次明确章数合同无效。');
    if (parsed.chapters !== expectedChapters)
      add(
        'CHAPTER_COUNT_MISMATCH',
        `本次要求 ${expectedChapters} 章，当前实际 ${parsed.chapters} 章，不能用评分覆盖缺章。`,
        { expectedChapters, actualChapters: parsed.chapters }
      );
  }
  if (complete && !isLong && !isArticle && !introCharacters)
    add('INTRO_EMPTY', '完结短篇须有非空正式导语，不把估计预留字数当固定导语配额。');
  if (complete && !isLong && !isArticle && !parsed.completeMarker)
    add('COMPLETION_MARKER_MISSING', '完结短篇最后一个非空行须为“全文完”。');
  if (complete && parsed.hasIntro && !parsed.hasSeparator)
    add('INTRO_SEPARATOR_MISSING', '正式导语与第一章之间缺少独立一行五个半角句点。');
  if (isLong && parsed.completeMarker)
    add('CHAPTER_HAS_BOOK_END_MARKER', '连载单章不能自行标记整书“全文完”。');
  if (/\ufffd|[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(parsed.text))
    add('INVALID_TEXT_CHARACTER', '文本含替换字符或异常控制字符。');
  for (const match of parsed.body.matchAll(
    /(?:待补充|待续写|此处省略|正文略|\bTODO\b|\[插入[^\]]*\])/g
  ))
    add('PLACEHOLDER_FOUND', '正文含未完成占位内容。', { quote: match[0], offset: match.index });
  if (!isArticle && !indonesian) {
    for (const match of (parsed.body + '\n' + parsed.intro).matchAll(/[；;]|——/g))
      add(
        'FICTION_PUNCTUATION_CONTRACT',
        '当前小说文字合同不使用分号或中文破折号，请按句意重写，不机械换标点。',
        { quote: match[0], offset: match.index }
      );
    for (const match of parsed.body.matchAll(/([^\s])\1{3,}/gu))
      candidates.push({
        code: 'REPEATED_CHARACTER_CANDIDATE',
        quote: match[0],
        offset: match.index,
        automaticVerdict: false
      });
  }
  const overlaps = sourceOverlap(reference, parsed.body);
  candidates.push(...overlaps);
  const paragraphs = parsed.body
      .split(/\n\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean),
    one = paragraphs.filter((p) => (p.match(/。/g) || []).length === 1),
    narrative = paragraphs.filter((p) => !/[“”「」『』]/.test(p));
  if (!isLong && !isArticle && !indonesian)
    paragraphs.forEach((p, i) => {
      const n = countEffective(p);
      if (n > 70)
        candidates.push({
          code: 'PARAGRAPH_READING_BEAT_REVIEW',
          paragraph: i + 1,
          length: n,
          quote: p.slice(0, 200),
          automaticVerdict: false
        });
    });
  return {
    metrics: {
      countUnit: indonesian ? 'words' : 'characters',
      artifactSha256: sha256(String(value ?? '')),
      bodyCharacters,
      introCharacters,
      totalCharacters,
      chapterHeadings: parsed.chapters,
      paragraphs: paragraphs.length,
      onePeriodParagraphRatio: paragraphs.length ? one.length / paragraphs.length : null,
      narrativeOnePeriodRatio: narrative.length
        ? narrative.filter((p) => (p.match(/。/g) || []).length === 1).length / narrative.length
        : null,
      minWords: minimum,
      maxWords: maximum,
      ...targetLengthMetrics(totalCharacters, {
        targetTotalWords,
        minWords: minimum,
        maxWords: maximum
      })
    },
    blocking,
    candidates,
    qualityVerdict: 'not_determined',
    humanReadingVerified: false,
    sourceIndependenceVerified: false
  };
}
function parseEditorReport(raw, { artifactSha256, contextSha256, body = '', finishReason } = {}) {
  if (finishReason && !['stop', 'end_turn', 'completed'].includes(finishReason))
    fail('REVIEW_TRUNCATED', '编辑响应未正常完成，不能计为有效审读。');
  let report = raw;
  if (typeof raw === 'string') {
    const input = raw
      .trim()
      .replace(/^```(?:json)?\s*\n?/i, '')
      .replace(/\n?```$/, '');
    if (input.length > 200000) fail('INVALID_REVIEW', '编辑响应过长。');
    try {
      report = JSON.parse(input);
    } catch {
      fail('INVALID_REVIEW', '编辑未返回有效JSON；原响应应保留，不计通过。');
    }
  }
  plain(report, '编辑报告');
  if (report.schema !== 'shengjiang.editor-report.v1')
    fail('INVALID_REVIEW', '编辑报告schema不匹配。');
  for (const key of ['artifactSha256', 'contextSha256']) {
    if (!/^[a-f0-9]{64}$/.test(report[key] || ''))
      fail('REVIEW_HASH_MISMATCH', '编辑报告缺少完整工件或上下文SHA。');
    const expected = key === 'artifactSha256' ? artifactSha256 : contextSha256;
    if (expected && report[key] !== expected)
      fail('REVIEW_HASH_MISMATCH', '编辑报告针对的工件或上下文已变化，不能移票。');
  }
  if (report.reviewedScope !== 'full') fail('REVIEW_INCOMPLETE', '编辑未声明读完本次完整工件。');
  if (!['pass', 'revise', 'needs_review'].includes(report.verdict))
    fail('INVALID_REVIEW', '编辑没有有效明确结论。');
  bounded(report.summary, '编辑结论', 12000);
  const coverage = plain(report.coverage, '审读覆盖');
  for (const axis of ['reader', 'logic', 'style', 'proofreading', 'requirements'])
    if (coverage[axis] !== true) fail('REVIEW_INCOMPLETE', `编辑缺少${axis}审读轴。`);
  if (!Array.isArray(report.issues) || report.issues.length > 300)
    fail('INVALID_REVIEW', '编辑问题清单无效。');
  const ids = new Set();
  const issues = report.issues.map((issue) => {
    plain(issue, '问题');
    const id = bounded(issue.id, '问题ID', 80);
    if (ids.has(id)) fail('INVALID_REVIEW', '问题ID重复。');
    ids.add(id);
    if (!['P0', 'P1', 'P2', 'P3'].includes(issue.severity))
      fail('INVALID_REVIEW', '问题严重度无效。');
    const quote = bounded(issue.quote, '实际原句', 3000);
    if (!body || !body.includes(quote))
      fail(
        'REVIEW_EVIDENCE_MISMATCH',
        '编辑引用的原句不在当前受审文本中，不能把推测作为既定错误。'
      );
    return {
      id,
      severity: issue.severity,
      quote,
      location: bounded(issue.location, '问题位置', 300),
      reason: bounded(issue.reason, '问题原因', 6000),
      suggestion: bounded(issue.suggestion, '修正建议', 6000),
      acceptance: bounded(issue.acceptance, '修复验收条件', 3000)
    };
  });
  const proofreading = plain(report.proofreading, '独立文字校对记录');
  if (
    proofreading.completed !== true ||
    proofreading.scope !== 'full' ||
    !Number.isSafeInteger(proofreading.unresolved) ||
    proofreading.unresolved < 0
  )
    fail('PROOFREADING_INCOMPLETE', '未完成本次全文模型校对记录。');
  if (!Array.isArray(proofreading.standardTerms) || proofreading.standardTerms.length > 500)
    fail('INVALID_REVIEW', '标准词表格式无效。');
  const standardTerms = proofreading.standardTerms.map((item) => {
    plain(item, '标准词');
    const term = bounded(item.term, '标准写法', 120);
    if (
      !Array.isArray(item.variants) ||
      item.variants.some((v) => typeof v !== 'string' || v.length > 120)
    )
      fail('INVALID_REVIEW', '允许变体格式无效。');
    return { term, variants: [...item.variants] };
  });
  if (report.verdict === 'pass' && (issues.length || proofreading.unresolved))
    fail('PASS_WITH_UNRESOLVED_ISSUES', '编辑报告仍有问题或待确认校对项，不能计通过。');
  return {
    schema: report.schema,
    artifactSha256: report.artifactSha256,
    contextSha256: report.contextSha256,
    reviewedScope: 'full',
    verdict: report.verdict,
    summary: report.summary,
    coverage: { ...coverage },
    issues,
    proofreading: {
      completed: true,
      scope: 'full',
      standardTerms,
      unresolved: proofreading.unresolved,
      kind: 'model-self-reported'
    },
    modelOnly: true,
    automated: true,
    humanReviewed: false,
    validVote: report.verdict === 'pass' && issues.length === 0 && proofreading.unresolved === 0
  };
}
function parseScoredEditorReport(
  raw,
  { artifactSha256, contextSha256, body = '', reviewScope = 'full', finishReason } = {}
) {
  if (finishReason && !['stop', 'end_turn', 'completed'].includes(finishReason))
    fail('REVIEW_TRUNCATED', '评分报告响应未完整结束，不得计分。');
  let report = raw;
  if (typeof raw === 'string') {
    const input = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '');
    if (input.length > 250000) fail('INVALID_REVIEW', '评分报告过长。');
    try {
      report = JSON.parse(input);
    } catch {
      fail('INVALID_REVIEW', '评分报告不是完整JSON，原响应保留。');
    }
  }
  plain(report, '评分报告');
  if (report.schema !== 'shengjiang.editor-report.v2')
    fail('SCORING_REQUIRED', '当前软件须真实v2评分；旧报告和旧pass不能推断为任何分数。');
  const reportedFinish = report.finishReason ?? report.finish_reason;
  if (
    report.truncated === true ||
    report.complete === false ||
    report.transport?.complete === false ||
    report.transport?.framingComplete === false ||
    (reportedFinish && !['stop', 'end_turn', 'completed'].includes(reportedFinish))
  )
    fail('REVIEW_TRUNCATED', '评分响应自报截断、传输未完成或异常结束，不能计为完整评分。');
  if (
    typeof report.score !== 'number' ||
    !Number.isFinite(report.score) ||
    report.score < 0 ||
    report.score > 100
  )
    fail('SCORING_REQUIRED', '须提供0到100的真实有限数字score，不接受缺分、字符串或推断分数。');
  for (const key of ['artifactSha256', 'contextSha256']) {
    if (
      !/^[a-f0-9]{64}$/.test(report[key] || '') ||
      ((key === 'artifactSha256' ? artifactSha256 : contextSha256) &&
        report[key] !== (key === 'artifactSha256' ? artifactSha256 : contextSha256))
    )
      fail('REVIEW_HASH_MISMATCH', '评分报告不属于当前工件或冻结上下文。');
  }
  const reportedScope = report.reviewedScope,
    allowed = new Set(['full', 'current_body']);
  if (['first_half', 'second_half'].includes(reviewScope)) allowed.add(reviewScope);
  if (!allowed.has(reportedScope))
    fail('REVIEW_INCOMPLETE', '报告范围与实际送审正文不符，不能用半篇声明代表全文或另一半。');
  bounded(report.summary, '评分依据', 12000);
  const coverage = plain(report.coverage, '评分覆盖');
  for (const axis of ['reader', 'logic', 'style', 'proofreading', 'requirements'])
    if (coverage[axis] !== true)
      fail('REVIEW_INCOMPLETE', '未完整审读本轮' + axis + '，不能计分。');
  const proofreading = plain(report.proofreading, '本轮文字核对');
  if (
    proofreading.completed !== true ||
    !allowed.has(proofreading.scope) ||
    !Number.isSafeInteger(proofreading.unresolved) ||
    proofreading.unresolved < 0
  )
    fail('PROOFREADING_INCOMPLETE', '未声明完成本轮实际正文的文字核对。');
  if (!Array.isArray(proofreading.standardTerms) || proofreading.standardTerms.length > 500)
    fail('INVALID_REVIEW', '标准词表须为有界数组。');
  const notes = (value, label) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 300)
      fail('INVALID_REVIEW', label + '须为有界数组。');
    return value.map((item, index) => {
      const obj =
        typeof item === 'string'
          ? { note: item }
          : item && typeof item === 'object' && !Array.isArray(item)
            ? { ...item }
            : { raw: item };
      const quote = typeof obj.quote === 'string' ? obj.quote : null,
        verified = !!quote && body.includes(quote);
      return {
        ...obj,
        id: typeof obj.id === 'string' && obj.id.trim() ? obj.id : `${label}-${index + 1}`,
        evidenceVerified: verified,
        evidenceScope: verified ? 'current_body' : 'unverified_review_observation',
        unapplied: true
      };
    });
  };
  return {
    schema: report.schema,
    score: report.score,
    scoreValid: true,
    artifactSha256: report.artifactSha256,
    contextSha256: report.contextSha256,
    reviewedScope: reportedScope,
    reportedScope,
    scopeComplete: true,
    ...(reportedFinish ? { finishReason: reportedFinish } : {}),
    verdict: typeof report.verdict === 'string' ? report.verdict : null,
    summary: report.summary,
    coverage: { ...coverage },
    issues: notes(report.issues, 'issue'),
    advisories: notes(report.advisories, 'advisory'),
    proofreading: {
      ...proofreading,
      reportedScope: proofreading.scope,
      kind: 'model-self-reported'
    },
    modelOnly: true,
    automated: true,
    humanReviewed: false,
    validVote: false,
    feedbackResolutionClaimed: false
  };
}
module.exports = {
  countWriting,
  countEffective,
  effectiveCharacters: countEffective,
  sha256,
  extractManuscript,
  runtimeMetrics,
  sourceOverlap,
  detectSourceOverlap: sourceOverlap,
  validateManuscript,
  parseEditorReport,
  parseScoredEditorReport
};
