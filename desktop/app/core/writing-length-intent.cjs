'use strict';
// New CN short-fiction requests only. Reading a saved run never invokes this resolver.
const SCHEMA = 'shengjiang.short-length-contract.v2',
  LOWER = 8000,
  UPPER = 30000,
  TOLERANCE = 0.05;
const NUM = '(?:\\d+(?:\\.\\d+)?\\s*[kKwW万千]?|[零〇一二两三四五六七八九十百千万]+)';
function fail(message, details) {
  throw Object.assign(new Error(message), {
    code: 'WRITING_LENGTH_INTENT',
    ...(details ? { details } : {})
  });
}
function number(value) {
  const s = value.replace(/\s/g, '');
  let n;
  if (/[万千百][一二两三四五六七八九]$/u.test(s))
    fail(`“${s}”省略了数位，无法确定唯一字数。请写完整数位（如一万八千字）或阿拉伯数字。`);
  if (/^\d/.test(s)) {
    const m = s.match(/^(\d+(?:\.\d+)?)([kKwW万千]?)$/);
    if (!m) return NaN;
    n = Number(m[1]) * ({ k: 1000, K: 1000, 千: 1000, w: 10000, W: 10000, 万: 10000 }[m[2]] || 1);
  } else {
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
    let total = 0,
      part = 0,
      current = 0;
    for (const c of s) {
      if (Object.hasOwn(digits, c)) {
        current = digits[c];
        continue;
      }
      const unit = { 十: 10, 百: 100, 千: 1000, 万: 10000 }[c];
      if (!unit) return NaN;
      if (unit === 10000) {
        total += (part + current || 1) * unit;
        part = 0;
        current = 0;
      } else {
        part += (current || 1) * unit;
        current = 0;
      }
    }
    n = total + part + current;
  }
  return Number.isSafeInteger(n) ? n : NaN;
}
function checked(value, label) {
  if (!Number.isSafeInteger(value) || value < LOWER || value > UPPER)
    fail(`${label}须为 ${LOWER}—${UPPER} 的整数，当前为 ${String(value)}。`);
  return value;
}
function lastIndex(text, re) {
  let at = -1;
  for (const m of text.matchAll(
    new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
  ))
    at = m.index;
  return at;
}
function visible(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^\s*>.*$/gm, '')
    .replace(/[“「『"][^”」』"]*[”」』"]/g, '')
    .replace(/(?<=\d)[,，](?=\d{3}(?:\D|$))/g, '');
}
function parseShortLengthIntent(entries = []) {
  let selected = null;
  const merge = (candidate, override) => {
    if (!selected || override) {
      selected = candidate;
      return;
    }
    const conflict = () =>
      fail(
        `本次篇幅要求冲突：“${selected.sourceText}”与“${candidate.sourceText}”。请明确目标或范围，不能自动放宽。`,
        { previous: selected.sourceText, current: candidate.sourceText }
      );
    if (selected.mode === 'target' && candidate.mode === 'target') {
      if (selected.targetTotalWords !== candidate.targetTotalWords) conflict();
      return;
    }
    const a = selected,
      b = candidate,
      target =
        a.mode === 'target' ? a.targetTotalWords : b.mode === 'target' ? b.targetTotalWords : null;
    const min = Math.max(a.minWords ?? LOWER, b.minWords ?? LOWER),
      max = Math.min(a.maxWords ?? UPPER, b.maxWords ?? UPPER);
    if (min >= max || (target !== null && (target < min || target > max))) conflict();
    selected = {
      ...a,
      ...(target !== null ? { mode: 'target', targetTotalWords: target } : { mode: 'range' }),
      ...(a.minWords !== undefined || b.minWords !== undefined ? { minWords: min } : {}),
      ...(a.maxWords !== undefined || b.maxWords !== undefined ? { maxWords: max } : {}),
      sourceText: (a.sourceText + '；' + b.sourceText).slice(0, 240)
    };
  };
  for (const entry of entries) {
    if (!entry || typeof entry.text !== 'string') continue;
    let reference = false;
    for (const original of visible(entry.text).split(/[，,。！？!?；;\n]+/u)) {
      const clause = original.trim();
      if (!clause) continue;
      const clean = clause.replace(/(?:没有|无需|无|不用|不提供)参考(?:文|小说|全文)?/g, ''),
        ref = lastIndex(clean, /(?:参考|原文|范文|对标|样文)/u),
        newWork = lastIndex(
          clean,
          /(?:新稿|本次(?:创作|写作|新稿|目标|要求)|新作品|另写|重新创作|我要写|我想写|帮我写|给我写)/u
        );
      if (ref >= 0 || newWork >= 0) reference = ref > newWork;
      else if (
        /^(?:(?:现在|接下来|然后|请|帮我|给我|我要|我想|想要|要求|本次)\s*)*(?:写|创作|生成)(?:一|个|篇|部|本|[零〇一二两三四五六七八九十百千万\d])/u.test(
          clean
        )
      )
        reference = false;
      if (reference) continue;
      const ignored = (at, end) => {
        const pre = clause.slice(0, at),
          post = clause.slice(end),
          scopePre = pre.replace(/正文(?:加|和|与|及|\+)导语/gu, '全文'),
          scope = lastIndex(
            scopePre,
            /(?:每章|单章|各章|每一章|每章节|每段|导语|标题|简介|参考|原文)/u
          ),
          whole = lastIndex(scopePre, /(?:全文|整篇|总共|总字数|总计|合计|加导语|正文加导语)/u);
        const current = pre.split(/但是|不过|而是|现在|目前|本次|最终|最后定为/u).pop();
        if (
          /以前|原先|原来|之前|此前|先前|上次|曾经|最初|旧(?:要求|方案|合同|计划)|例如|比如|举例|示例|假设|假如/u.test(
            current
          )
        )
          return true;
        const localChapter = lastIndex(pre, new RegExp('第\\s*' + NUM + '\\s*章', 'u')),
          narrative = lastIndex(
            pre,
            /(?:故事|剧情|情节|设定)(?:里|中)|(?:他|她|主角|女主|男主|人物|角色)(?:要|曾|正在)?(?:写|创作|收到|读)/u
          ),
          wholeInstruction = lastIndex(
            pre,
            /(?:全文|整篇|全稿|新稿|总字数|本次目标|我要写|我想写|帮我写)/u
          );
        if (Math.max(localChapter, narrative) > wholeInstruction) return true;
        if (scope > whole || /^(?:每章|一章|的每章|一段)/u.test(post)) return true;
        if (
          /(?:不要|不用|不必|无需|别|不能|不许|不想|不是)\s*(?:再|重新)?\s*(?:写|用|改为|改成|调整为|调整成|设为|设置为|变成|控制在|超过)?\s*$/u.test(
            pre
          ) &&
          !/(?:不要|不能)超过\s*$/u.test(pre)
        )
          return true;
        if (/(?:如果|假如|要不要|是否)/u.test(pre) || /(?:行吗|可以吗|好吗|吗)$/u.test(post))
          return true;
        return !(
          at === 0 ||
          /(?:写|创作|生成|新稿|全文|整篇|字数|篇幅|范围|目标|正文|总共|总计|合计|约|大约|大概|控制|限制|上限|下限|至少|不少于|不低于|最多|至多|不超过|不能超过|不要超过|不多于|不高于|改为|改成|调整为|最终)/u.test(
            pre
          )
        );
      };
      // A missing unit is valid only at a whole clause boundary and immediately
      // after a length instruction. "目标收入2万" must not become a length target.
      const bareAllowed = (at) =>
        at === 0 ||
        /(?:字数|篇幅|目标|全文|正文|整篇|写|创作|生成|上限|下限|至少|不少于|不低于|最多|至多|不超过|不能超过|不要超过|不多于|不高于|改为|改成|调整为|约)\s*(?:为|是|[:：=])?\s*$/u.test(
          clause.slice(0, at)
        );
      const unit = '(?:字|字符|(?=\\s*(?:左右|上下)?\\s*$))';
      const ranges = [],
        range = new RegExp(
          '(' + NUM + ')\\s*(?:字|字符)?\\s*(?:到|至|—|–|-|~|～)\\s*(' + NUM + ')\\s*' + unit,
          'gu'
        );
      for (const m of clause.matchAll(range)) {
        if (
          ignored(m.index, m.index + m[0].length) ||
          (!/(?:字|字符)\s*$/u.test(m[0]) && !bareAllowed(m.index))
        )
          continue;
        let lo = number(m[1]),
          hi = number(m[2]);
        const suffix = m[2].trim().match(/[kKwW万千]$/)?.[0];
        if (lo < LOWER && /^\d+(?:\.\d+)?$/.test(m[1].trim()) && suffix) lo = number(m[1] + suffix);
        checked(lo, '篇幅下限');
        checked(hi, '篇幅上限');
        if (lo >= hi) fail('明确字数范围的下限须小于上限，以容纳非空正文与导语。');
        merge(
          {
            mode: 'range',
            minWords: lo,
            maxWords: hi,
            source: 'user_text',
            sourceText: clause.slice(0, 240)
          },
          /(?:改为|改成|调整为|最终采用|最终定为)/u.test(clause.slice(0, m.index))
        );
        ranges.push([m.index, m.index + m[0].length]);
      }
      const scalar = new RegExp('(' + NUM + ')\\s*' + unit, 'gu');
      for (const m of clause.matchAll(scalar)) {
        if (
          ranges.some(([a, b]) => m.index >= a && m.index < b) ||
          ignored(m.index, m.index + m[0].length) ||
          (!/(?:字|字符)\s*$/u.test(m[0]) && !bareAllowed(m.index))
        )
          continue;
        const n = checked(number(m[1]), '篇幅数值'),
          pre = clause.slice(0, m.index),
          post = clause.slice(m.index + m[0].length);
        const upper =
          /(?:上限(?:为|是|:)?|最多|至多|不超过|不多于|不高于|不要超过|不能超过)\s*$/u.test(pre) ||
          /^\s*(?:以内|以下|封顶)/u.test(post);
        const lower =
          /(?:下限(?:为|是|:)?|至少|不少于|不低于)\s*$/u.test(pre) || /^\s*(?:以上|起)/u.test(post);
        const candidate = {
          mode: upper || lower ? 'range' : 'target',
          ...(upper ? { maxWords: n } : lower ? { minWords: n } : { targetTotalWords: n }),
          source: 'user_text',
          sourceText: clause.slice(0, 240)
        };
        merge(candidate, /(?:改为|改成|调整为|最终采用|最终定为)/u.test(pre));
      }
    }
  }
  return selected;
}
function resolveShortLength(input = {}) {
  if (input.lengthMode !== undefined && !['target', 'range'].includes(input.lengthMode))
    fail('篇幅模式请选择 target 或 range。');
  const textIntent = parseShortLengthIntent([
    { source: 'idea', text: input.idea },
    { source: 'requirements', text: input.requirements }
  ]);
  const targetField = input.targetTotalWords !== undefined,
    rangeFields = input.minWords !== undefined || input.maxWords !== undefined;
  const mode = input.lengthMode || (targetField ? 'target' : textIntent?.mode || 'range');
  if (mode === 'range' && targetField) fail('明确区间模式不能同时提交中心目标 targetTotalWords。');
  if (mode === 'range' && textIntent?.mode === 'target')
    fail('字段选择明确区间，但本次文字要求是中心目标；请统一篇幅要求。');
  let minWords,
    maxWords,
    targetTotalWords,
    source,
    sourceText = textIntent?.sourceText;
  if (mode === 'target') {
    targetTotalWords = checked(
      targetField ? input.targetTotalWords : textIntent?.targetTotalWords,
      '正文加导语目标'
    );
    if (
      textIntent?.targetTotalWords !== undefined &&
      textIntent.targetTotalWords !== targetTotalWords
    )
      fail(
        `目标字段 ${targetTotalWords} 与本次文字要求 ${textIntent.targetTotalWords} 不一致，未更改要求。`
      );
    const defaultMin = Math.max(LOWER, Math.ceil(targetTotalWords * (1 - TOLERANCE))),
      defaultMax = Math.min(UPPER, Math.floor(targetTotalWords * (1 + TOLERANCE)));
    minWords = Math.max(defaultMin, textIntent?.minWords ?? LOWER);
    maxWords = Math.min(defaultMax, textIntent?.maxWords ?? UPPER);
    for (const [key, value] of [
      ['minWords', minWords],
      ['maxWords', maxWords]
    ])
      if (input[key] !== undefined && input[key] !== value)
        fail(
          `中心目标 ${targetTotalWords} 对应 ${minWords}—${maxWords} 字，${key}=${input[key]} 与之冲突；不能由模型或旧默认放宽。`
        );
    if (minWords >= maxWords || targetTotalWords < minWords || targetTotalWords > maxWords)
      fail('中心目标与明确上下限没有可行交集，请统一篇幅要求。');
    source = textIntent ? 'user_text' : 'target_field';
  } else {
    minWords =
      input.minWords !== undefined ? Number(input.minWords) : (textIntent?.minWords ?? LOWER);
    maxWords =
      input.maxWords !== undefined
        ? Number(input.maxWords)
        : (textIntent?.maxWords ?? Math.min(UPPER, Math.ceil(minWords * 1.2)));
    try {
      checked(minWords, '正文下限');
      checked(maxWords, '正文加导语上限');
      if (minWords >= maxWords) fail('正文下限须小于正文加导语上限，为非空导语保留空间。');
    } catch (e) {
      if (!textIntent) e.code = 'WRITING_LENGTH';
      throw e;
    }
    if (
      (textIntent?.minWords !== undefined && minWords !== textIntent.minWords) ||
      (textIntent?.maxWords !== undefined && maxWords !== textIntent.maxWords)
    )
      fail(
        `明确参数 ${minWords}—${maxWords} 与本次文字“${textIntent.sourceText}”冲突，未放宽范围。`
      );
    source = textIntent ? 'user_text' : rangeFields ? 'explicit_range' : 'legacy_default';
  }
  const lengthContract = {
    schema: SCHEMA,
    mode,
    source,
    ...(targetTotalWords !== undefined ? { targetTotalWords } : {}),
    minWords,
    maxWords,
    toleranceRatio: mode === 'target' ? TOLERANCE : 0,
    countUnit: 'characters',
    scope: 'body_plus_intro',
    bodyMinimumScope: 'chapter_body',
    ...(sourceText ? { sourceText } : {}),
    rangeClamped:
      mode === 'target' &&
      (minWords !== Math.ceil(targetTotalWords * 0.95) ||
        maxWords !== Math.floor(targetTotalWords * 1.05))
  };
  if (mode === 'range' && input.maxWords === undefined && textIntent?.maxWords === undefined)
    lengthContract.maxWordsSource = 'software_default';
  return {
    lengthMode: mode,
    ...(targetTotalWords !== undefined ? { targetTotalWords } : {}),
    minWords,
    maxWords,
    lengthContract
  };
}
function bindChatShortLength(args, sources) {
  const intent = parseShortLengthIntent(
    (sources || []).map((m, i) => ({ source: m.id || 'message-' + i, text: m.content }))
  );
  if (!intent) {
    if (args.targetTotalWords !== undefined || args.lengthMode === 'target')
      fail('本次用户没有明确中心目标，助手不能自行编造 targetTotalWords。');
    return { ...args };
  }
  const bound = { ...args };
  for (const key of ['minWords', 'maxWords', 'targetTotalWords', 'lengthMode']) delete bound[key];
  if (intent.mode === 'target') {
    const target = intent.targetTotalWords;
    Object.assign(bound, { lengthMode: 'target', targetTotalWords: target });
    // Preserve explicit tighter limits from the user's sources, intersected with
    // the center envelope. Never pass parse defaults 8000/30000 as target bounds.
    if (intent.minWords !== undefined || intent.maxWords !== undefined)
      Object.assign(bound, {
        minWords: Math.max(LOWER, Math.ceil(target * 0.95), intent.minWords ?? LOWER),
        maxWords: Math.min(UPPER, Math.floor(target * 1.05), intent.maxWords ?? UPPER)
      });
  } else
    Object.assign(bound, {
      lengthMode: 'range',
      minWords: intent.minWords ?? LOWER,
      ...(intent.maxWords !== undefined ? { maxWords: intent.maxWords } : {})
    });
  return bound;
}
function creationLengthFields(input) {
  return input?.lengthContract
    ? {
        lengthMode: input.lengthMode,
        ...(input.targetTotalWords !== undefined
          ? { targetTotalWords: input.targetTotalWords }
          : {}),
        minWords: input.minWords,
        maxWords: input.maxWords,
        lengthContract: structuredClone(input.lengthContract)
      }
    : {};
}
// Metadata is validated without reparsing old premise/reference text or creating a
// new target when reading a legacy project. The real writing run remains authority.
function normalizeCreationLength(raw) {
  const keys = ['lengthMode', 'targetTotalWords', 'minWords', 'maxWords', 'lengthContract'];
  if (!keys.some((k) => raw[k] !== undefined)) return {};
  if (raw.kind !== 'short') fail('新篇幅合同仅适用于中文短篇创作资料。');
  const c = raw.lengthContract;
  if (!c) {
    const resolved = resolveShortLength(
      Object.fromEntries(keys.filter((k) => k !== 'lengthContract').map((k) => [k, raw[k]]))
    );
    if (raw.targetWords !== (resolved.targetTotalWords ?? resolved.minWords))
      fail('作品目标与篇幅合同不一致。');
    return creationLengthFields(resolved);
  }
  const allowed = [
    'schema',
    'mode',
    'source',
    'targetTotalWords',
    'minWords',
    'maxWords',
    'toleranceRatio',
    'countUnit',
    'scope',
    'bodyMinimumScope',
    'sourceText',
    'rangeClamped',
    'maxWordsSource'
  ];
  if (
    typeof c !== 'object' ||
    Array.isArray(c) ||
    Object.keys(c).some((k) => !allowed.includes(k)) ||
    c.schema !== SCHEMA ||
    !['target', 'range'].includes(c.mode) ||
    !['user_text', 'target_field', 'explicit_range', 'legacy_default'].includes(c.source) ||
    c.countUnit !== 'characters' ||
    c.scope !== 'body_plus_intro' ||
    c.bodyMinimumScope !== 'chapter_body' ||
    typeof c.rangeClamped !== 'boolean' ||
    (c.sourceText !== undefined &&
      (typeof c.sourceText !== 'string' ||
        c.sourceText.length > 240 ||
        c.sourceText.includes('\0')))
  )
    fail('作品篇幅合同格式不完整或无效。');
  const lo = checked(c.minWords, '正文下限'),
    hi = checked(c.maxWords, '正文加导语上限');
  if (lo >= hi || raw.lengthMode !== c.mode || raw.minWords !== lo || raw.maxWords !== hi)
    fail('作品篇幅合同与公开范围不一致。');
  if (
    c.maxWordsSource !== undefined &&
    (c.maxWordsSource !== 'software_default' ||
      c.mode !== 'range' ||
      hi !== Math.min(UPPER, Math.ceil(lo * 1.2)))
  )
    fail('软件默认上限与篇幅合同不一致。');
  if (c.mode === 'target') {
    const target = checked(c.targetTotalWords, '目标');
    if (
      raw.targetTotalWords !== target ||
      raw.targetWords !== target ||
      c.toleranceRatio !== TOLERANCE ||
      lo < Math.max(LOWER, Math.ceil(target * 0.95)) ||
      hi > Math.min(UPPER, Math.floor(target * 1.05)) ||
      lo > target ||
      hi < target
    )
      fail('作品中心目标与允许范围不一致。');
  } else if (
    c.targetTotalWords !== undefined ||
    raw.targetTotalWords !== undefined ||
    raw.targetWords !== lo ||
    c.toleranceRatio !== 0
  )
    fail('明确区间不能混入中心目标。');
  return creationLengthFields({
    lengthMode: c.mode,
    targetTotalWords: c.targetTotalWords,
    minWords: lo,
    maxWords: hi,
    lengthContract: c
  });
}
module.exports = {
  SCHEMA,
  LOWER,
  UPPER,
  TOLERANCE,
  parseShortLengthIntent,
  resolveShortLength,
  bindChatShortLength,
  creationLengthFields,
  normalizeCreationLength
};
