'use strict';

const NUMBER = '(?:[+-]?[0-9０-９]+(?:\\.[0-9０-９]+)?|[零〇一二两三四五六七八九十百千万亿]+)';
const COUNT = NUMBER + '(?:\\s*(?:至|到|[-~～—]|或(?:者)?)\\s*' + NUMBER + ')?';
const END = '\\s*(?:个)?\\s*章(?:节)?';
const PLANNING = [
  new RegExp('^\\s*(?:篇幅\\s*[:：=]?\\s*)?(' + COUNT + ')' + END + '\\s*$', 'gu'),
  new RegExp(
    '(?:分(?:成|为)?|写成|写为|写|按|要求|需要|安排|规划|计划|改为|改成|调整为|调整成)\\s*(' +
      COUNT +
      ')' +
      END,
    'gu'
  ),
  new RegExp('(?:总共|一共|共|合计|总计)(?:写|分成|分为)?\\s*(' + COUNT + ')' + END, 'gu'),
  new RegExp(
    '(?:正文章数|章节总数|章节数|总章数|章数)\\s*(?:定为|设为|改为|改成|调整为|为|是|[:：=])?\\s*(' +
      COUNT +
      ')(?:' +
      END +
      ')?',
    'gu'
  ),
  new RegExp(
    '(?:全文|全篇|全稿|正文|新稿|本稿|本文)(?:一共|共|分成|分为|分|写成)?\\s*(' + COUNT + ')' + END,
    'gu'
  )
];
const REFERENCE =
  /参考(?:文章|文|稿|小说|作品|书|故事)|原(?:文|稿|作|书|著)|源(?:文|稿)|样例|示例/gu;
const TARGET =
  /新(?:稿|作|小说|故事)|本(?:稿|次|篇|书|文)|这(?:篇|本)(?:小说|故事|稿)?|现在(?:请|要)?|最终/gu;
const NON_COMMAND =
  /不要|不用|不必|无需|不需要|不固定|不强制|不限定|不规定|不按|不照|不得|(?:^|请|千万|一定|记得|切记|务必|这篇|本稿|新稿|\s)别|勿|并非|不是|例如|比如|譬如|举例|示例|样例|假设|假如|可选|可以|建议|考虑/;
const HISTORICAL = /以前|原先|原来|之前|此前|先前|上次|曾经|最初|先说|旧(?:要求|方案|合同|计划)/;
const OVERRIDE = /改为|改成|调整为|调整成|现在|目前|最终|最后确定|最后定为/;

function fail(message) {
  throw Object.assign(new Error(message), { code: 'WRITING_CHAPTER_CONTRACT' });
}

function checkedCount(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100)
    fail('短篇明确章数必须是1至100的安全整数。');
  return value;
}

function parseCount(raw) {
  const text = raw
    .replace(/\s/g, '')
    .replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10));
  if (/^\d+$/u.test(text)) return checkedCount(Number(text));
  if (text === '一百') return 100;
  const digits = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9
  };
  const tens = text.match(/^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/u);
  if (tens)
    return checkedCount((tens[1] ? digits[tens[1]] : 1) * 10 + (tens[2] ? digits[tens[2]] : 0));
  if (/^[零〇一二两三四五六七八九]+$/u.test(text))
    return checkedCount(Number([...text].map((ch) => digits[ch]).join('')));
  fail('无法确定唯一整数章数：“' + raw + '”。请明确1至100的章数，不使用范围、备选或小数。');
}

function lastMarker(text, expression) {
  const matches = [...text.matchAll(expression)];
  return matches.length ? matches[matches.length - 1].index : -1;
}

// Only quoted material explicitly attributed to a source/example is masked.
// A user's own “要求是‘分十章’” remains a current instruction.
function maskSourceQuotes(text) {
  const pairs = { '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"' };
  let result = text;
  for (let index = 0; index < text.length; index++) {
    const close = pairs[text[index]];
    if (!close) continue;
    const end = text.indexOf(close, index + 1);
    if (end < 0) continue;
    const before = text.slice(Math.max(0, index - 40), index);
    if (
      /(?:参考(?:文章|文|稿|小说)|原(?:文|稿|作|书)|引用|示例|例如|比如)[^。；;\n]{0,24}$/u.test(
        before
      )
    ) {
      result =
        result.slice(0, index) +
        result.slice(index, end + 1).replace(/[^\r\n]/g, ' ') +
        result.slice(end + 1);
    }
    index = end;
  }
  return result;
}

function currentPrefix(prefix) {
  return prefix.split(/但(?:是)?|不过|而是|现在|目前|本次|最终|最后确定|最后定为/u).pop();
}

function textCandidates(text, source) {
  const masked = maskSourceQuotes(text),
    candidates = [];
  let carriedReference = false;
  for (const part of masked.matchAll(/[^,，。；;\n！？!?]+/gu)) {
    const clause = part[0],
      original = text.slice(part.index, part.index + clause.length).trim();
    const matches = PLANNING.flatMap((pattern) => [...clause.matchAll(pattern)])
      .map((match) => ({ match, numberIndex: match.index + match[0].indexOf(match[1]) }))
      .sort((a, b) => a.numberIndex - b.numberIndex);
    const seenNumbers = new Set();
    let previousNumberEnd = 0;
    for (const { match, numberIndex } of matches) {
      if (seenNumbers.has(numberIndex)) continue;
      seenNumbers.add(numberIndex);
      // Some patterns start at “新稿/本稿”; include that subject in the scope
      // prefix, rather than mistaking the complete match for an unscoped tail.
      const prefix = clause.slice(0, numberIndex),
        semanticPrefix = currentPrefix(prefix);
      if (NON_COMMAND.test(semanticPrefix) || HISTORICAL.test(semanticPrefix)) continue;
      // A plot's ordinal chapter reference is not a whole-manuscript plan.
      if (
        new RegExp('第\\s*' + NUMBER + '\\s*章', 'u').test(semanticPrefix) &&
        !/(?:全文|全篇|全稿|新稿|本稿|本文|章数)/u.test(semanticPrefix)
      )
        continue;
      if (/^\s*(?:左右|上下|以内|以上|以下)/u.test(clause.slice(match.index + match[0].length)))
        continue;
      const ref = lastMarker(prefix, REFERENCE),
        target = lastMarker(prefix, TARGET);
      if (ref > target) continue;
      if (ref < 0 && target < 0 && carriedReference)
        fail('参考结构之后的章数归属不清：“' + original + '”。请明确新稿章数。');
      if (
        new RegExp(NUMBER + END + '\\s*或(?:者)?\\s*(?:改为|改成)?\\s*' + NUMBER, 'u').test(clause)
      )
        fail('同一句给出了备选章数：“' + original + '”。请明确新稿采用哪一个。');
      const localChange = clause.slice(previousNumberEnd, numberIndex);
      candidates.push({
        chapterCount: parseCount(match[1]),
        source,
        sourceText: original,
        override: OVERRIDE.test(localChange)
      });
      previousNumberEnd = numberIndex + match[1].length;
    }
    const ref = lastMarker(clause, REFERENCE),
      target = lastMarker(clause, TARGET);
    if (ref >= 0 || target >= 0) carriedReference = ref > target;
  }
  return candidates;
}

function resolveShortChapterContract(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('短篇章数合同输入必须是对象。');
  const hasField = Object.hasOwn(input, 'chapterCount') && input.chapterCount !== undefined;
  const fieldCount = hasField ? checkedCount(input.chapterCount) : undefined;
  let current;
  for (const source of ['idea', 'requirements']) {
    if (input[source] === undefined || input[source] === null || input[source] === '') continue;
    if (typeof input[source] !== 'string') fail('章数合同的想法和补充要求必须是文字。');
    for (const candidate of textCandidates(input[source], source)) {
      if (!current || candidate.chapterCount === current.chapterCount || candidate.override)
        current = candidate;
      else
        fail(
          '当前要求中的章数冲突：“' +
            current.sourceText +
            '”与“' +
            candidate.sourceText +
            '”。请明确采用哪一个。'
        );
    }
  }
  if (hasField) {
    if (current && current.chapterCount !== fieldCount)
      fail(
        '显式chapterCount=' +
          fieldCount +
          '与当前文字要求' +
          current.chapterCount +
          '章冲突，请统一参数与要求。'
      );
    return {
      chapterCount: fieldCount,
      source: 'chapterCount',
      ...(current ? { sourceText: current.sourceText } : {}),
      explicit: true
    };
  }
  if (current)
    return {
      chapterCount: current.chapterCount,
      source: current.source,
      sourceText: current.sourceText,
      explicit: true
    };
  const minimum = Number(input.minWords ?? 8000);
  if (!Number.isFinite(minimum) || minimum < 0) fail('默认章数需要有效的正文下限minWords。');
  return {
    chapterCount: checkedCount(Math.max(1, Math.ceil(minimum / 1000))),
    source: 'default',
    explicit: false
  };
}

function shortChapterCount(input) {
  return resolveShortChapterContract(input).chapterCount;
}

module.exports = { shortChapterCount, resolveShortChapterContract };
