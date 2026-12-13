'use strict';
const { isIndonesian } = require('./writing-market.cjs');
// This is a script-leak guard, not a claim to detect literary quality or every
// non-Indonesian sentence. Original cited source bytes and protocol IDs remain data.
function assertLongformLanguage(
  value,
  input,
  { structured = false, allowedSourceQuotes = [] } = {}
) {
  if (!isIndonesian(input)) return;
  const fragments = [],
    quotes = new Set(allowedSourceQuotes.filter((v) => typeof v === 'string'));
  function walk(v, path = [], parent = null) {
    // Only a verified evidence entry can preserve its source label and original
    // quote. A field named source/id elsewhere must not hide a creative subtree.
    const evidenceField = path.length === 3 && path[0] === 'evidence' && Number.isInteger(path[1]);
    const verifiedEvidence =
      evidenceField && parent?.sourceType === 'user_provided' && quotes.has(parent.quote);
    if (typeof v === 'string' && verifiedEvidence && ['source', 'quote'].includes(path[2])) return;
    if (typeof v === 'string') fragments.push(v);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i], v));
    else if (v && typeof v === 'object')
      Object.entries(v).forEach(([k, x]) => walk(x, [...path, k], v));
  }
  if (structured) walk(value);
  else fragments.push(String(value ?? ''));
  if (fragments.some((s) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s)))
    throw Object.assign(
      Error(
        '印尼长篇的当前文本出现中文或日文字符，未采用为有效规划或正文；请按印尼语重做，原响应已保留。'
      ),
      { code: 'LONGFORM_LANGUAGE' }
    );
}
module.exports = { assertLongformLanguage };
