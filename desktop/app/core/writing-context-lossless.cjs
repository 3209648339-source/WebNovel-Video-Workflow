'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const schema = 'shengjiang.lossless-writing-context.v1';
const reserved = new Set(['$sameValue', '$textSlice', '$objectRows', '__losslessContext']);
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const copy = (value) => JSON.parse(JSON.stringify(value));
const size = (value) => JSON.stringify(value).length;
const pinned = (path) =>
  ['body', 'input.requirements', 'input.idea'].includes(path.join('.')) ||
  /^patchProtocolCorrection\.currentSources\.\d+\.text$/.test(path.join('.'));
const fail = (message) => {
  throw Object.assign(new Error(message), {
    code: 'CONTEXT_LOSSLESS_INVALID',
    category: 'context'
  });
};

// Only repeated representation is removed. No prose, facts, issues, authority,
// or source files are summarized. This is an opt-in fallback for an oversized
// frozen writing request, not a substitute for splitting irreducible material.
function compactWritingContext(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source))
    fail('无损写作上下文必须是对象。');
  const original = copy(source),
    sourceSha256 = hash(original),
    audit = {
      schema,
      sourceSha256,
      sourceCharacters: size(original),
      duplicateObjects: 0,
      duplicateTexts: 0,
      objectTables: 0,
      lossySummary: false,
      roundTripVerified: false
    };
  let collision = false,
    nodes = 0;
  function inspect(v) {
    if (++nodes > 200000) fail('写作上下文节点数超过无损投影上限，原文保留。');
    if (v && typeof v === 'object') {
      if (Object.keys(v).some((k) => reserved.has(k))) collision = true;
      Object.values(v).forEach(inspect);
    }
  }
  inspect(original);
  if (collision)
    return {
      context: original,
      audit: {
        ...audit,
        applied: false,
        reason: 'reserved_source_key',
        projectedCharacters: audit.sourceCharacters
      }
    };
  const seen = new Map();
  function objects(v, path = []) {
    if (!v || typeof v !== 'object') return v;
    const serialized = JSON.stringify(v);
    if (serialized.length > 200) {
      const previous = seen.get(serialized);
      if (previous && path[0] !== 'input') {
        const ref = { $sameValue: previous };
        if (size(ref) < serialized.length) {
          audit.duplicateObjects++;
          return ref;
        }
      }
      seen.set(serialized, path);
    }
    return Array.isArray(v)
      ? v.map((x, i) => objects(x, [...path, String(i)]))
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, objects(x, [...path, k])]));
  }
  const projected = objects(original),
    entries = [];
  function strings(v, path = []) {
    if (typeof v === 'string' && v.length >= 64) entries.push({ path, text: v });
    else if (v && typeof v === 'object' && !Object.hasOwn(v, '$sameValue'))
      for (const [k, x] of Object.entries(v)) strings(x, [...path, k]);
  }
  strings(projected);
  entries.sort(
    (a, b) => Number(pinned(b.path)) - Number(pinned(a.path)) || b.text.length - a.text.length
  );
  const anchors = [];
  for (const entry of entries) {
    let replaced = false;
    if (!pinned(entry.path))
      for (const anchor of anchors) {
        const start = anchor.text.indexOf(entry.text);
        if (start < 0) continue;
        const ref = { $textSlice: [anchor.path, start, entry.text.length] };
        if (size(ref) >= size(entry.text)) continue;
        const parent = entry.path.slice(0, -1).reduce((v, k) => v[k], projected);
        parent[entry.path.at(-1)] = ref;
        audit.duplicateTexts++;
        replaced = true;
        break;
      }
    if (!replaced) anchors.push(entry);
  }
  function tables(v) {
    if (Array.isArray(v)) {
      const rows = v.map(tables);
      if (
        rows.length >= 2 &&
        rows.every(
          (x) =>
            x &&
            typeof x === 'object' &&
            !Array.isArray(x) &&
            !Object.keys(x).some((k) => reserved.has(k)) &&
            JSON.stringify(Object.keys(x)) === JSON.stringify(Object.keys(rows[0]))
        )
      ) {
        const table = {
          $objectRows: { columns: Object.keys(rows[0]), rows: rows.map((x) => Object.values(x)) }
        };
        if (size(table) < size(rows) * 0.9) {
          audit.objectTables++;
          return table;
        }
      }
      return rows;
    }
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tables(x)]));
    return v;
  }
  const context = tables(projected);
  context.__losslessContext = {
    schema,
    sourceSha256,
    notice:
      '这是完整冻结上下文的无损表示，不是摘要。body及input原始要求保持原文。仅含$sameValue的对象代表其路径处的完整同值；仅含$textSlice的对象为[原上下文路径,UTF-16起点,长度]，代表该处原文连续片段；仅含$objectRows的对象等价于对象数组：columns给每列键名，rows按相同顺序给所有字段值。路径从还原后的context根开始，数组下标用字符串。所有引用的全文均在本次上下文内，路径对应值须实际阅读；不代表外部省略材料，不改变SHA、批准或问题状态。'
  };
  const decoded = expandWritingContext(context);
  if (!isDeepStrictEqual(decoded, original) || hash(decoded) !== sourceSha256)
    fail('无损投影未能完整还原冻结来源，未发送。');
  audit.roundTripVerified = true;
  audit.projectedCharacters = size(context);
  audit.applied = audit.projectedCharacters < audit.sourceCharacters;
  return {
    context: audit.applied ? context : original,
    audit: {
      ...audit,
      ...(!audit.applied
        ? { reason: 'no_size_benefit', projectedCharacters: audit.sourceCharacters }
        : {})
    }
  };
}

// Used as a deterministic integrity check before sending, and by regression QA.
// The model receives the readable notation and complete source values; it does
// not need to execute this decoder or fetch an omitted archive.
function expandWritingContext(context) {
  if (context?.__losslessContext?.schema !== schema) fail('无损上下文协议标识不符。');
  const meta = context.__losslessContext;
  function untables(v) {
    if (!v || typeof v !== 'object') return v;
    if (Object.hasOwn(v, '$objectRows')) {
      if (Object.keys(v).length !== 1) fail('表格标记混入其他字段。');
      const t = v.$objectRows;
      if (
        !t ||
        !Array.isArray(t.columns) ||
        !Array.isArray(t.rows) ||
        t.columns.some((k) => typeof k !== 'string') ||
        new Set(t.columns).size !== t.columns.length ||
        t.rows.some((r) => !Array.isArray(r) || r.length !== t.columns.length)
      )
        fail('无损对象表格不完整。');
      return t.rows.map((r) => Object.fromEntries(t.columns.map((k, i) => [k, untables(r[i])])));
    }
    return Array.isArray(v)
      ? v.map(untables)
      : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, untables(x)]));
  }
  const root = untables(
      Object.fromEntries(Object.entries(context).filter(([k]) => k !== '__losslessContext'))
    ),
    active = new Set(),
    cache = new Map();
  const validPath = (path) =>
    Array.isArray(path) &&
    path.every(
      (k) => typeof k === 'string' && !['__proto__', 'constructor', 'prototype'].includes(k)
    );
  function at(path) {
    if (!validPath(path)) fail('无损引用路径无效。');
    let v = root;
    for (const k of path) {
      if (!v || typeof v !== 'object' || !Object.hasOwn(v, k)) fail('无损引用的来源不存在。');
      v = v[k];
    }
    return expand(v, path);
  }
  function expand(v, path = []) {
    if (!v || typeof v !== 'object') return v;
    const key = JSON.stringify(path);
    if (active.has(key)) fail('无损引用形成循环。');
    if (cache.has(key)) return copy(cache.get(key));
    active.add(key);
    let result;
    if (Object.hasOwn(v, '$sameValue')) {
      if (Object.keys(v).length !== 1) fail('完整值引用混入其他字段。');
      result = at(v.$sameValue);
    } else if (Object.hasOwn(v, '$textSlice')) {
      if (Object.keys(v).length !== 1 || !Array.isArray(v.$textSlice) || v.$textSlice.length !== 3)
        fail('原文片段引用无效。');
      const [sourcePath, start, length] = v.$textSlice,
        text = at(sourcePath);
      if (
        typeof text !== 'string' ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(length) ||
        start < 0 ||
        length < 1 ||
        start + length > text.length
      )
        fail('原文引用超出真实来源范围。');
      result = text.slice(start, start + length);
    } else
      result = Array.isArray(v)
        ? v.map((x, i) => expand(x, [...path, String(i)]))
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expand(x, [...path, k])]));
    active.delete(key);
    cache.set(key, result);
    return result;
  }
  const decoded = expand(root);
  if (hash(decoded) !== meta.sourceSha256) fail('无损上下文还原SHA不符。');
  return decoded;
}
module.exports = { compactWritingContext, expandWritingContext };
