'use strict';
// A bounded search aid over the actual text. It makes no semantic findings and
// never rewrites prose or replaces the complete manuscript in a model request.
const { createHash } = require('node:crypto');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const RULES = Object.freeze([
  [
    'time',
    /[零〇一二两三四五六七八九十百\d]{1,8}(?:年|月|日|号|天|分钟)|昨天|昨日|昨晚|前天|今天|今日|明天|次日|第二天|上月|下月|月底|月初|半个月/
  ],
  [
    'sources-and-objects',
    /原件|副本|复印件|抄件|初稿|底稿|誊清|底册|批注|收据|存根|寄出|投递|签收|带走|收回|交还|拿回|夹进|交给|放回/
  ],
  [
    'place-and-knowledge',
    /隔着|隔壁|窗外|班车|回到|赶到|到场|没来|没见过|从未见|第一次见|听不清|听不真|不知道|不认得|知情|已经知道|才知道/
  ],
  [
    'measurement-and-inference',
    /天平|毫升|微克|千克|平方米|摄氏|浓度|读数|误差|修正值|中间值|平均值|偏高|偏低|显色|证实|证明|不成立|因此|所以|对得上/
  ],
  [
    'quotation-balance',
    /[“”「」『』]/,
    (text) =>
      [
        ['“', '”'],
        ['「', '」'],
        ['『', '』']
      ].some(([a, b]) => text.split(a).length !== text.split(b).length)
  ]
]);
function evenly(values, max) {
  if (values.length <= max) return values;
  return Array.from(
    { length: max },
    (_, i) => values[Math.round((i * (values.length - 1)) / (max - 1))]
  );
}
function selectPositions(values, max, sourceLength) {
  if (values.length <= max) return values;
  const selected = new Map(),
    add = (p) => {
      if (selected.size < max) selected.set(p.start, p);
    };
  // Reserve representation for every nonempty third of the source, including a
  // sparse middle between a dense beginning and a lone ending.
  for (let band = 0; band < 3; band++)
    for (const p of evenly(
      values.filter((p) => Math.min(2, Math.floor((p.start * 3) / sourceLength)) === band),
      4
    ))
      add(p);
  for (const p of evenly(values, max)) add(p);
  if (selected.size < max)
    for (const p of values) {
      add(p);
      if (selected.size === max) break;
    }
  return [...selected.values()].sort((a, b) => a.start - b.start);
}
function continuityReadingIndex(source) {
  if (typeof source !== 'string') throw new TypeError('连续性阅读索引需要实际原文字符串。');
  const base = {
    schema: 'shengjiang.continuity-reading-index.v1',
    sourceSha256: sha(source),
    coordinate: 'utf16',
    sourceCharacters: source.length,
    machineOnly: true,
    automaticVerdict: false,
    replacesFullText: false,
    coverageClaim: 'bounded_search_hits_not_complete_fact_verification'
  };
  if (source.length > 2000000)
    return {
      ...base,
      skippedReason: 'SOURCE_TOO_LARGE_FOR_OPTIONAL_INDEX',
      groups: [],
      candidates: []
    };
  const paragraphs = [];
  let start = null,
    end = 0;
  const flush = () => {
    if (start !== null) paragraphs.push({ start, end, quote: source.slice(start, end) });
    start = null;
  };
  for (const m of source.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if (!m[0]) continue;
    const line = m[0].replace(/(?:\r\n|\n|\r)$/, ''),
      text = line.trim();
    if (
      !text ||
      /^(?:#{1,6}\s|第[零〇一二两三四五六七八九十百\d]+章(?:\s|$)|Bab\s+\d+(?:\s|$))/i.test(text)
    ) {
      flush();
      continue;
    }
    if (start === null) start = m.index + line.indexOf(text);
    end = m.index + line.trimEnd().length;
  }
  flush();
  const chosen = new Map(),
    groups = [];
  for (const [kind, pattern, predicate] of RULES) {
    const hits = paragraphs.filter((p) => (predicate ? predicate(p.quote) : pattern.test(p.quote))),
      selected = selectPositions(hits, 12, source.length);
    groups.push({
      kind,
      totalMatchingParagraphs: hits.length,
      shownParagraphs: selected.length,
      omittedMatchingParagraphs: hits.length - selected.length
    });
    for (const p of selected) {
      if (!chosen.has(p.start)) chosen.set(p.start, { ...p, kinds: [] });
      chosen.get(p.start).kinds.push(kind);
    }
  }
  const candidates = [...chosen.values()]
    .sort((a, b) => a.start - b.start)
    .map((p, i) => {
      let offset = 0,
        end = p.quote.length;
      if (end > 160) {
        const at = Math.min(
          ...RULES.filter(([k]) => p.kinds.includes(k)).map(([, r]) => r.exec(p.quote).index)
        );
        offset = Math.max(0, at - 55);
        end = Math.min(p.quote.length, offset + 160);
        if (offset && /[\uDC00-\uDFFF]/.test(p.quote[offset])) offset++;
        if (end < p.quote.length && /[\uD800-\uDBFF]/.test(p.quote[end - 1])) end--;
      }
      return {
        id: 'c' + (i + 1),
        kinds: p.kinds,
        start: p.start + offset,
        end: p.start + end,
        paragraphStart: p.start,
        paragraphEnd: p.end,
        quote: p.quote.slice(offset, end),
        excerptOnly: offset !== 0 || end !== p.quote.length,
        automaticVerdict: false
      };
    });
  return {
    ...base,
    groups,
    candidates,
    kindsReferTo: 'full_source_paragraph_not_only_excerpt',
    note: '仅定位时序、来源持有、地点知情、计量推论和引号不对称的段落。按正文前中后三段预留非空区间代表，有界展示，每类至多12段，每摘录至多160个UTF16单元；未展示数如实保留。引号不对称可能是合法跨段引语，不能自动补字或判错。需回完整原文核主体、先后和证明范围。命中不是错误，零命中不是通过。'
  };
}
module.exports = { continuityReadingIndex };
