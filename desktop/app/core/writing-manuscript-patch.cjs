'use strict';
// Pure normalization only: callers supply the frozen chapter sources and the
// explicit authorized scope, then retain their own adjudication and write guards.
// No file/database/model access and no mutation of any caller-owned value.
const { sha256 } = require('./writing-validation.cjs');
const { applyExactPlanEdits } = require('./writing-plan-review.cjs');
const MAX_TEXT = 200000,
  MAX_EDITS = 200;
function fail(message, code = 'WRITING_REVIEW') {
  throw Object.assign(new Error(message), { code });
}
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}
function validChapter(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
function nonempty(value) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_TEXT &&
    !value.includes('\0')
  );
}
function jsonCopy(value) {
  try {
    const raw = JSON.stringify(value);
    if (typeof raw !== 'string' || raw.length > 2000000)
      fail('正文返修响应过大或不是有效JSON对象。');
    return JSON.parse(raw);
  } catch (error) {
    if (error.code === 'WRITING_REVIEW') throw error;
    fail('正文返修响应必须为可保存的JSON对象。');
  }
}
function ranges(source, content, positions) {
  const changes = [],
    preserved = [];
  let sourceAt = 0,
    resultAt = 0;
  for (const p of positions) {
    const gap = p.at - sourceAt;
    if (gap) {
      const bytes = source.slice(sourceAt, p.at);
      if (content.slice(resultAt, resultAt + gap) !== bytes)
        fail('补丁未涉及区间不一致，未返回部分修订。');
      preserved.push({
        sourceStart: sourceAt,
        sourceEnd: p.at,
        resultStart: resultAt,
        resultEnd: resultAt + gap,
        sha256: sha256(bytes)
      });
      resultAt += gap;
    }
    changes.push({
      patchIndex: p.patchIndex,
      sourceStart: p.at,
      sourceEnd: p.end,
      resultStart: resultAt,
      resultEnd: resultAt + p.replacement.length,
      quoteSha256: sha256(p.quote),
      replacementSha256: sha256(p.replacement)
    });
    sourceAt = p.end;
    resultAt += p.replacement.length;
  }
  if (sourceAt < source.length) {
    const bytes = source.slice(sourceAt);
    if (content.slice(resultAt) !== bytes) fail('补丁末尾未涉及区间不一致，未返回部分修订。');
    preserved.push({
      sourceStart: sourceAt,
      sourceEnd: source.length,
      resultStart: resultAt,
      resultEnd: content.length,
      sha256: sha256(bytes)
    });
  }
  return { changes, preserved };
}

/**
 * normalizeManuscriptPatch(patch, {sources, allowedChapters, allowEmpty=false})
 * sources: [{chapter: nonnegative integer, text, sha256}], including chapter 0
 * only when the caller explicitly supplies its current packaging source.
 * Input: either revisions:[{chapter,text}] OR replacements:[{chapter,quote,replacement}].
 * Output: {normalized:{...patch,revisions}, metadata:{schema,mode,coordinate,chapters}}.
 * Decisions/changes are deep-copied unchanged; they are NOT adjudicated here.
 */
function normalizeManuscriptPatch(patch, { sources, allowedChapters, allowEmpty = false } = {}) {
  if (!record(patch)) fail('正文返修必须返回JSON对象。');
  const full = Object.hasOwn(patch, 'revisions'),
    exact = Object.hasOwn(patch, 'replacements');
  if (full === exact) fail('完整章节和原句补丁必须选择且只选择一种，不能混用。');
  const entries = full ? patch.revisions : patch.replacements;
  if (!Array.isArray(entries) || entries.length > MAX_EDITS || (!entries.length && !allowEmpty))
    fail('正文返修缺少有界的实际修改数组。');
  if (
    !Array.isArray(sources) ||
    sources.length > 10000 ||
    !Array.isArray(allowedChapters) ||
    allowedChapters.length > 10000 ||
    typeof allowEmpty !== 'boolean'
  )
    fail('正文返修需要调用方明确提供冻结原文与授权章节。');
  const sourceMap = new Map(),
    allowed = new Set();
  for (const item of sources) {
    if (
      !record(item) ||
      !validChapter(item.chapter) ||
      sourceMap.has(item.chapter) ||
      !nonempty(item.text) ||
      typeof item.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(item.sha256) ||
      sha256(item.text) !== item.sha256.toLowerCase()
    )
      fail('冻结章节缺失、重复、为空或原文与SHA不一致，原稿保留。');
    sourceMap.set(item.chapter, { text: item.text, sha256: item.sha256.toLowerCase() });
  }
  for (const chapter of allowedChapters) {
    if (!validChapter(chapter) || allowed.has(chapter))
      fail('明确授权的返修章节无效或重复。', 'WRITING_REVISION_SCOPE');
    allowed.add(chapter);
  }
  // Validate every entry before any assembly. Frozen sources are never modified.
  const groups = new Map();
  for (let index = 0; index < entries.length; index++) {
    const item = entries[index];
    if (!record(item) || !validChapter(item.chapter) || !sourceMap.has(item.chapter))
      fail('返修指定了未知章节或新增章节，原稿保留。');
    if (!allowed.has(item.chapter))
      fail(`第${item.chapter}章不在本次明确返修范围内，未部分修改。`, 'WRITING_REVISION_SCOPE');
    const source = sourceMap.get(item.chapter);
    if (Object.hasOwn(item, 'sourceSha256') && item.sourceSha256 !== source.sha256)
      fail('补丁引用了旧版章节SHA，原稿保留。');
    if (full) {
      if (
        !nonempty(item.text) ||
        item.text === source.text ||
        Object.hasOwn(item, 'quote') ||
        Object.hasOwn(item, 'replacement') ||
        groups.has(item.chapter)
      )
        fail('完整修后章节为空、未变化、重复或混入原句补丁字段。');
    } else {
      if (
        !nonempty(item.quote) ||
        typeof item.replacement !== 'string' ||
        item.replacement.length > MAX_TEXT ||
        item.replacement.includes('\0') ||
        item.quote === item.replacement ||
        Object.hasOwn(item, 'text')
      )
        fail('正文原句补丁须给真实非空原句及实际变化，不能混入完整章节。');
      for (const field of ['allOccurrences', 'occurrence', 'expectedOccurrences'])
        if (Object.hasOwn(item, field))
          fail('原句须在当前章唯一；模型不能自行选择次数、位置或修改全部重复句。');
    }
    if (!groups.has(item.chapter)) groups.set(item.chapter, []);
    groups.get(item.chapter).push({ ...item, patchIndex: index });
  }
  const revisions = [],
    chapters = [];
  // Only after every entry's source and authorization was checked, classify the
  // narrow generated-quote protocol failure. Never infer or repair a quotation.
  if (exact)
    for (const [chapter, items] of groups) {
      const source = sourceMap.get(chapter);
      for (const item of items) {
        let occurrences = 0;
        for (
          let at = source.text.indexOf(item.quote);
          at >= 0;
          at = source.text.indexOf(item.quote, at + 1)
        )
          occurrences++;
        if (occurrences !== 1)
          throw Object.assign(
            new Error(
              !occurrences
                ? '当前材料原句不存在或出现次数与用户明确范围不同；请保持原字词、标点与换行。'
                : '精确补丁的原句须唯一；重复时必须由用户明确次数或出现位置，不能默改全部。'
            ),
            {
              code: 'WRITING_REVIEW',
              patchProtocol: {
                schema: 'shengjiang.manuscript-patch-protocol.v1',
                reason: !occurrences ? 'QUOTE_NOT_FOUND' : 'QUOTE_NOT_UNIQUE',
                chapter,
                patchIndex: item.patchIndex
              }
            }
          );
      }
    }
  for (const chapter of [...groups.keys()].sort((a, b) => a - b)) {
    const source = sourceMap.get(chapter),
      items = groups.get(chapter);
    let text, evidence;
    if (exact) {
      const applied = applyExactPlanEdits(
        source.text,
        items.map(({ quote, replacement, patchIndex }) => ({ quote, replacement, patchIndex }))
      );
      text = applied.content;
      evidence = ranges(source.text, text, applied.changes);
    } else {
      text = items[0].text;
      evidence = {
        changes: [
          {
            patchIndex: items[0].patchIndex,
            sourceStart: 0,
            sourceEnd: source.text.length,
            resultStart: 0,
            resultEnd: text.length,
            quoteSha256: source.sha256,
            replacementSha256: sha256(text)
          }
        ],
        preserved: []
      };
    }
    if (!nonempty(text) || text === source.text) fail('修后章节为空或没有实际变化，原稿保留。');
    revisions.push({ chapter, text });
    chapters.push({ chapter, sourceSha256: source.sha256, sha256: sha256(text), ...evidence });
  }
  const normalized = jsonCopy(patch);
  delete normalized.replacements;
  normalized.revisions = revisions;
  return {
    normalized,
    metadata: {
      schema: 'shengjiang.manuscript-patch.v1',
      mode: exact ? 'exact-replacements' : 'full-chapters',
      coordinate: 'utf16',
      chapters
    }
  };
}
module.exports = { normalizeManuscriptPatch };
