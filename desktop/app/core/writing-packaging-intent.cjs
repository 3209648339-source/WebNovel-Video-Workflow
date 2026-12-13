'use strict';
const { CHAPTER_TARGET_SOURCE } = require('./writing-chapter-targets.cjs');
// Parse control language only. Never rewrite the user's request or manuscript.
// One lexical result supplies both the refresh flag and individual field locks.
const ACTION =
  /(?:重新(?:写|撰写|生成)|再写|重写|返修|修正|修订|修补|改|换|调整|优化|补|生成|缩短|扩写|删除)/;
const NEGATIVE =
  /(?:不要|不能|不许|不准|不得|禁止|勿|别|无需|无须|不用|不必|不需要|不要求|不改|不动)/;
function reportedControlClause(value) {
  const text = String(value),
    introduction = '(?:(?:下面|以下|下列|这里|这些|这)(?:的)?(?:是|为)\\s*)?',
    source = '(?:报告|审读报告|审读|编辑|副编|主编|参考|旧|上轮|上一轮)',
    label =
      '(?:' +
      source +
      '(?:的)?(?:意见|建议|反馈|原文|摘录|内容)|引用原文|原文引用|引文|原文|参考原句)';
  // A source label introduces material, not the author's adoption of it.
  // Anchor at the clause start so "请按报告建议修改标题" remains a request.
  if (new RegExp('^\\s*' + introduction + label + '\\s*[:：]').test(text)) return true;
  return /^\s*(?:E\d+|第.{1,6}席|用户|作者|报告|审读报告|编辑|副编|主编|审读意见|旧意见|他|她|有人|对方|参考(?:文|稿|小说)?|原文|上一轮|上轮|上次|此前|以前|旧要求).{0,12}(?:说|写|认为|提到|提出|要求|建议)/.test(
    text
  );
}
// Keeping a source verbatim is a write lock. Keeping an attribute (voice,
// facts, or consistency with a revised source) is not a whole-text lock.
// Shared by body/chapter scope and packaging, so the same clause cannot mean
// "synchronize" in one parser and "preserve all original bytes" in another.
function originalTextPreserved(clause, target) {
  const t = '(?:' + target + ')',
    gap = '\\s*[:：]?\\s*',
    part =
      '(?:(?:的|中的|中)?(?:(?:全部|所有)?(?:原字节|字节|正文|原文|文字|内容)|主体|(?:用户)?手改的?(?:正文|原文|文字|内容|部分|句子|段落)))?',
    modifiers =
      '(?:(?:都|也|仍|必须|请|一律|全部|完整|已经?采用|已经?定稿|已审过|已通过|按原样|原样|逐字节|逐字)\\s*)*',
    exact = '(?:原样|不变|不动|不改|原字节|字节|原文|逐字节|逐字)',
    end = '\\s*(?:(?:即可|就好|就行|就可以)(?:了|吧)?|吧)?\\s*(?:$|[（(])',
    retained = '(?:' + exact + '\\s*)*' + end;
  return new RegExp(
    t +
      gap +
      part +
      '\\s*' +
      modifiers +
      '(?:(?:保持|保留)\\s*' +
      retained +
      '|(?:不变|不动|不改)' +
      end +
      ')|(?:保持|保留)\\s*(?:现有的?|当前的?|全部|所有|已采用的)?' +
      t +
      gap +
      part +
      '\\s*' +
      modifiers +
      retained +
      '|' +
      t +
      '[^。！？\\n]{0,100}(?:原字节|字节|逐字节|逐字)[^。！？\\n]{0,12}(?:保持|保留|不变|不动)' +
      retained
  ).test(clause);
}
// Empty guide/description content is a field boundary, not a voice or style
// attribute. Keep this local to packaging; do not expand body/chapter locks.
function emptyPackagingPreserved(clause, ending) {
  const field = '(?:导语|简介|description)',
    targets = '(' + field + '(?:\\s*(?:、|和|与|以及|及)\\s*' + field + ')*)',
    gap = '\\s*[:：]?\\s*',
    empty = '(?:空白|空)',
    end = '\\s*(?:(?:即可|就好|就行|就可以)(?:了|吧)?|吧)?\\s*(?:$|[（(])';
  if (ending === '？') return [];
  const match =
    clause.match(
      new RegExp(
        targets + gap + '(?:(?:都|也|仍|必须|请)\\s*)*(?:保持|保留)\\s*(?:为\\s*)?' + empty + end,
        'i'
      )
    ) ||
    clause.match(
      new RegExp('(?:保持|保留)\\s*' + targets + gap + '(?:为\\s*)?' + empty + end, 'i')
    );
  if (
    !match ||
    /(?:如果|假如|假设|若|是否|要不要|请问|不是说|并非(?:说|要求)|(?:没有|没|未)(?:说|要求))/.test(
      clause.slice(0, match.index)
    )
  )
    return [];
  return fields(match[1]);
}
// A finite property constraint is neither a byte lock nor an edit grant.
// Require the named property/conversion to finish the clause: a paragraph,
// quoted wording, or "any character" must continue through the strict locks.
function negativeAttributeConstraint(
  clause,
  target = CHAPTER_TARGET_SOURCE +
    '|整篇正文|全部正文|所有正文|正文|文稿|原稿|全文|整篇|全稿|所有章节|全部章节|原文|标题|书名|题名|导语|简介|description|包装'
) {
  const t = '(?:' + target + ')',
    negative = '(?:不要|不能|不许|不准|不得|禁止|勿|别|无需|无须|不用|不必|不需要|不要求|不)',
    adverbs = '(?:(?:再|重新|继续|进行|实际|直接|自动|立刻|马上|擅自)\\s*)*',
    change = '(?:改变|更改|修改|改动|改写|变动|调整|修正|修订|改|动|换)',
    property =
      '(?:叙述视角|叙事视角|视角|叙述人称|第一人称|第三人称|人称|语言风格|叙述风格|风格|口吻|语气|人物设定|既有设定|设定|前后事实|既有事实|既定事实|事实)',
    properties = property + '(?:\\s*(?:和|及|与|、)\\s*' + property + ')*',
    possessive = '\\s*(?:的|中的|中)?\\s*',
    conversion = '(?:改成|改为|写成|写为|变成)',
    genre = '(?:说明文|议论文|说明书|剧本|大纲|报告|清单)',
    end = '\\s*(?:(?:即可|就好|就行|就可以)(?:了|吧)?|吧)?\\s*(?:$|[（(])';
  return new RegExp(
    negative +
      adverbs +
      change +
      '\\s*' +
      t +
      possessive +
      properties +
      end +
      '|' +
      negative +
      adverbs +
      '(?:对|把|将)\\s*' +
      t +
      possessive +
      properties +
      '\\s*(?:进行|做)?' +
      change +
      end +
      '|' +
      t +
      possessive +
      properties +
      '\\s*' +
      negative +
      adverbs +
      change +
      end +
      '|' +
      t +
      '\\s*' +
      negative +
      adverbs +
      change +
      possessive +
      properties +
      end +
      '|' +
      negative +
      adverbs +
      '(?:把|将)?\\s*' +
      t +
      '\\s*' +
      conversion +
      genre +
      end +
      '|' +
      t +
      '\\s*' +
      negative +
      adverbs +
      conversion +
      genre +
      end
  ).test(clause);
}
function controlText(value) {
  let s = String(value);
  for (const quote of [
    /“[^”]*”/g,
    /「[^」]*」/g,
    /『[^』]*』/g,
    /"[^"]*"/g,
    /'[^']*'/g,
    /《[^》]*》/g
  ])
    s = s.replace(quote, (m) => ' '.repeat(m.length));
  return s;
}
function fields(clause) {
  const all = /包装/.test(clause),
    out = [];
  if (all || /标题|书名|题名/.test(clause)) out.push('title');
  if (all || /导语/.test(clause)) out.push('guide');
  if (all || /简介|description/i.test(clause)) out.push('description');
  return out;
}
function explicitBody(clause) {
  const s = clause.replace(
    /(?:导语|标题|书名|简介|description)(?:的|中)?(?:原文|全文)/gi,
    '包装字段'
  );
  return new RegExp(
    CHAPTER_TARGET_SOURCE + '|正文|文稿|原稿|原文|全文|全稿|整篇|所有章节|全部章节'
  ).test(s);
}
function packagingRevisionIntent(value, { bodyIntent } = {}) {
  const targets = new Set(),
    locked = new Set(),
    bodyClauses = [];
  let pending = [],
    carry = 0,
    qualitySubject = [];
  const apply = (items, polarity) => {
    for (const field of items) (polarity > 0 ? targets : locked).add(field);
  };
  const flush = () => {
    if (carry) apply(pending, carry);
    pending = [];
    carry = 0;
  };
  // Only the list delimiter carries a shared verb across "标题、导语". Hard
  // clauses do not borrow another clause's action or negative instruction.
  const controls = controlText(value).replace(new RegExp(CHAPTER_TARGET_SOURCE, 'g'), (target) =>
    target.replace(/[、，,]/g, '及')
  );
  const parts = controls.split(/([、，,。！？；;\n]|并且|但是|同时|并|且|但)/);
  for (let index = 0; index < parts.length; index++) {
    if (index % 2) {
      if (parts[index] !== '、') flush();
      if (!['，', ','].includes(parts[index])) qualitySubject = [];
      continue;
    }
    const clause = parts[index],
      named = fields(clause);
    if (reportedControlClause(clause)) {
      flush();
      qualitySubject = [];
      bodyClauses.push(clause);
      continue;
    }
    // "标题不要太平淡，请优化一下" rejects a quality, not an edit. Only
    // this explicit quality subject may cross one comma into an edit verb.
    const qualityOnly =
      named.length &&
      !explicitBody(clause) &&
      /^(?:\s*(?:标题|书名|题名|导语|简介|description)\s*)+(?:不要|不能|别)\s*(?:太|过于|过分)(?:平淡|生硬|俗套|空泛|冗长|啰嗦|长|短|拗口|夸张)\s*$/i.test(
        clause
      );
    if (qualityOnly) {
      flush();
      qualitySubject = [...named];
      continue;
    }
    const inherited =
      !named.length && !explicitBody(clause) && ACTION.test(clause) && !NEGATIVE.test(clause)
        ? qualitySubject
        : [];
    qualitySubject = [];
    if (!named.length || explicitBody(clause)) bodyClauses.push(clause);
    // This new rule needs the original prefix of a shared list and of "并非";
    // the existing tokenizer and the original preservation rules stay intact.
    let emptyClause = clause;
    for (
      let prior = index - 1;
      prior >= 1 &&
      (parts[prior] === '、' || (parts[prior] === '并' && emptyClause.startsWith('非')));
      prior -= 2
    )
      emptyClause = parts[prior - 1] + parts[prior] + emptyClause;
    const preserved = originalTextPreserved(clause, '标题|书名|题名|导语|简介|description|包装'),
      emptyLocks = preserved ? [] : emptyPackagingPreserved(emptyClause, parts[index + 1]);
    if (emptyLocks.length) {
      apply(
        [...pending.filter((field) => field === 'guide' || field === 'description'), ...emptyLocks],
        -1
      );
      pending = [];
      carry = 0;
      const otherPolarity = NEGATIVE.test(clause) ? -1 : ACTION.test(clause) ? 1 : 0;
      if (otherPolarity)
        apply(
          named.filter((field) => !emptyLocks.includes(field)),
          otherPolarity
        );
      continue;
    }
    if (negativeAttributeConstraint(clause) && !preserved) {
      flush();
      continue;
    }
    const polarity = preserved || NEGATIVE.test(clause) ? -1 : ACTION.test(clause) ? 1 : 0;
    if (polarity) {
      apply([...pending, ...named, ...inherited], polarity);
      pending = [];
      carry = polarity;
    } else pending.push(...named);
  }
  flush();
  const intent = typeof bodyIntent === 'function' ? bodyIntent(bodyClauses.join('。')) : null;
  return {
    targets: [...targets],
    lockedTargets: [...locked],
    bodyRequested: intent === 'body' || intent === 'ambiguous'
  };
}
function packagingChangeRequested(value) {
  return packagingRevisionIntent(value).targets.length > 0;
}
module.exports = {
  packagingRevisionIntent,
  packagingChangeRequested,
  originalTextPreserved,
  negativeAttributeConstraint,
  reportedControlClause
};
