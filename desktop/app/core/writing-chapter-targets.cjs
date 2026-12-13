'use strict';
const NUMBER = '[零〇一二两三四五六七八九十百千万0-9０-９]+';
// A comma after a completed “章” begins a separate clause. Without this,
// “返修第4章，第5、8章逐字保留” becomes one falsely editable target.
const LIST =
  '第' + NUMBER + '(?:\\s*(?:(?:章)?\\s*(?:、|以及|和|及|与)|，|,)\\s*第?' + NUMBER + ')+章';
const RANGE = '第' + NUMBER + '(?:章)?\\s*(?:[—–－-]|至|到)\\s*第?' + NUMBER + '章';
const CHAPTER_TARGET_SOURCE = '(?:' + LIST + '|' + RANGE + '|第' + NUMBER + '章)';
function parseChapterNumber(value) {
  value = String(value).replace(/[０-９]/g, (c) => String(c.charCodeAt(0) - 0xff10));
  if (/^\d+$/.test(value)) return Number(value);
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
    },
    units = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
  let total = 0,
    section = 0,
    n = 0;
  for (const c of value) {
    if (c in digits) n = digits[c];
    else if (c in units) {
      const u = units[c];
      if (u === 10000) {
        total += (section + n) * u;
        section = 0;
        n = 0;
      } else {
        section += (n || 1) * u;
        n = 0;
      }
    } else return NaN;
  }
  return total + section + n;
}
function chapterTargets(value) {
  return [...String(value).matchAll(new RegExp(CHAPTER_TARGET_SOURCE, 'g'))].map((m) => ({
    text: m[0],
    index: m.index,
    end: m.index + m[0].length,
    range: new RegExp('^' + RANGE + '$').test(m[0]),
    numbers: [...m[0].matchAll(new RegExp(NUMBER, 'g'))].map((x) => parseChapterNumber(x[0]))
  }));
}
function unquotedFeedback(value) {
  return String(value)
    .replace(/[“「『"][^”」』"]*[”」』"]/g, '')
    .replace(/'[^']*'/g, '');
}
function directChapterTargets(value) {
  const s = String(value),
    targets = chapterTargets(s);
  return targets.filter((target, i) => {
    const prefix = s.slice(i ? targets[i - 1].end : 0, target.index);
    return !/(?:参照|参考|对照|结合|依据|根据|核对|比对|引用|阅读|审读|复查|涉及|按照|按|见)(?:当前|现有|已保存|已经保存|原来的|原有|上次的)?\s*$/.test(
      prefix
    );
  });
}
// Commas inside a chapter enumeration belong to the target, not to a new
// instruction. All other separators retain the old feedback/scope boundaries.
function feedbackClauses(value, { scope = false } = {}) {
  const s = String(value),
    targets = chapterTargets(s),
    out = [];
  let start = 0;
  const separators = scope ? /[，,、。！？；;\n]|(?:并且|但是|且|但)/g : /[，,。！？；;\n]/g;
  for (const m of s.matchAll(separators)) {
    if (targets.some((t) => m.index >= t.index && m.index < t.end)) continue;
    out.push(s.slice(start, m.index));
    start = m.index + m[0].length;
  }
  out.push(s.slice(start));
  return out;
}
module.exports = {
  CHAPTER_TARGET_SOURCE,
  parseChapterNumber,
  chapterTargets,
  directChapterTargets,
  unquotedFeedback,
  feedbackClauses
};
