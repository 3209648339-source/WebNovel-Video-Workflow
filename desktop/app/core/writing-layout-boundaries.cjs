'use strict';
// The model chooses source-derived IDs; only this module owns coordinates and
// whitespace edits. A candidate is an option, never a decision to split prose.
const crypto = require('node:crypto');
const LAYOUT_BOUNDARY_SCHEMA = 'shengjiang.layout-boundary-decisions.v2';
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
function fail(message) {
  throw Object.assign(new Error(message), { code: 'WRITING_LAYOUT_BOUNDARY' });
}
function sourceValid(source) {
  if (
    !source ||
    !Number.isSafeInteger(source.chapter) ||
    source.chapter < 1 ||
    typeof source.text !== 'string' ||
    !source.text.trim() ||
    source.text.length > 200000 ||
    source.text.includes('\0') ||
    source.sha256 !== hash(source.text)
  )
    fail('分段候选需要当前章完整冻结原文与正确源SHA，未修改正文。');
}
function quotedPositions(text) {
  const inside = new Uint8Array(text.length + 1),
    stack = [],
    pairs = new Map([
      ['“', '”'],
      ['‘', '’'],
      ['「', '」'],
      ['『', '』']
    ]),
    closing = new Set(pairs.values());
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (pairs.has(c)) stack.push(pairs.get(c));
    else if (closing.has(c)) {
      if (stack.at(-1) === c) stack.pop();
    } else if (c === '"') {
      let slashes = 0;
      for (let j = i - 1; j >= 0 && text[j] === '\\'; j--) slashes++;
      if (slashes % 2 === 0) {
        if (stack.at(-1) === '"') stack.pop();
        else stack.push('"');
      }
    }
    inside[i + 1] = stack.length ? 1 : 0;
  }
  return inside;
}
function makeBoundaries(source) {
  sourceValid(source);
  const text = source.text,
    quoted = quotedPositions(text),
    segments = [],
    gaps = [],
    candidates = [];
  let cursor = 0,
    match;
  const blank =
    /(?:\r\n|\n|\r(?!\n))[\t \u00a0\u3000]*(?:(?:\r\n|\n|\r(?!\n))[\t \u00a0\u3000]*)+/g;
  while ((match = blank.exec(text))) {
    segments.push({ start: cursor, end: match.index });
    gaps.push({ start: match.index, end: blank.lastIndex });
    cursor = blank.lastIndex;
  }
  segments.push({ start: cursor, end: text.length });
  let paragraph = 0,
    split = 0,
    merge = 0;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  for (const segment of segments) {
    const value = text.slice(segment.start, segment.end);
    if (!/\S/u.test(value)) continue;
    segment.paragraph = ++paragraph;
    const terminal = /[。！？]+[”’」』）)\]】》〉"]*/gu;
    let point;
    while ((point = terminal.exec(value))) {
      const at = point.index + point[0].length;
      let after = at;
      while (after < value.length && /\s/u.test(value[after])) after++;
      if (
        quoted[segment.start + at] ||
        !/\S/u.test(value.slice(0, at)) ||
        !/\S/u.test(value.slice(after))
      )
        continue;
      const start = segment.start + at,
        end = segment.start + after;
      candidates.push({
        id: 'S' + String(++split).padStart(4, '0'),
        action: 'split',
        paragraph: segment.paragraph,
        start,
        end,
        replacement: eol + eol,
        before: text.slice(Math.max(segment.start, start - 32), start).trim(),
        after: text.slice(end, Math.min(segment.end, end + 32)).trim()
      });
    }
  }
  for (let i = 0; i < gaps.length; i++) {
    const left = segments[i],
      right = segments[i + 1];
    if (!left.paragraph || !right.paragraph) continue;
    const gap = gaps[i];
    candidates.push({
      id: 'M' + String(++merge).padStart(4, '0'),
      action: 'merge',
      paragraph: left.paragraph,
      start: gap.start,
      end: gap.end,
      replacement: '',
      before: text.slice(Math.max(left.start, left.end - 32), left.end).trim(),
      after: text.slice(right.start, Math.min(right.end, right.start + 32)).trim()
    });
  }
  if (candidates.length > 12000) fail('本章分段候选过多，未生成未经选择的自动分段。');
  return candidates.sort((a, b) => a.start - b.start || a.end - b.end);
}
function createLayoutBoundaryCatalog(source) {
  const candidates = makeBoundaries(source);
  return {
    schema: LAYOUT_BOUNDARY_SCHEMA,
    chapter: source.chapter,
    sourceSha256: source.sha256,
    candidates: candidates.map(({ id, action, paragraph, before, after }) => ({
      id,
      action,
      paragraph,
      before,
      after
    }))
  };
}
function parseLayoutBoundaryResponse(raw) {
  const invalid = () => {
    throw Object.assign(
      new Error(
        '纯排版响应不是完整JSON或受限的单个json容器；原回答已保留，未补字符或修正内部内容。'
      ),
      { code: 'WRITING_JSON' }
    );
  };
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2000000) invalid();
  const rawResponseSha256 = hash(raw),
    document = raw.trim();
  try {
    return {
      value: JSON.parse(document),
      envelope: {
        kind: 'whole-json',
        rawResponseSha256,
        jsonDocumentSha256: hash(document),
        leadingExplanationCharacters: 0,
        trailingExplanationCharacters: 0,
        outsideExplanationUsed: false
      }
    };
  } catch {}
  const first = raw.indexOf('```'),
    last = first < 0 ? -1 : raw.indexOf('```', first + 3);
  if (first < 0 || last < 0 || raw.indexOf('```', last + 3) >= 0) invalid();
  const prefix = raw.slice(0, first),
    suffix = raw.slice(last + 3),
    lineStart = Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r')) + 1;
  if (prefix.slice(lineStart).trim() || !/^[\t ]*(?:\r\n|\n|\r|$)/.test(suffix)) invalid();
  const plain = (value) => {
    const s = value.trim();
    if (
      s.length > 240 ||
      /[{}\[\]()（）【】｛｝［］<>`"'\\=;]/u.test(s) ||
      /(?:^|\r?\n)\s*(?:(?:const|let|var|function|class|import|export|return|throw|if|else|for|while|try|catch|def|print|console|require|await|async|select|insert|update|delete|drop)\b|\/\/|\/\*|#)/i.test(
        s
      )
    )
      invalid();
    if (s) {
      let parsed = false;
      try {
        JSON.parse(s);
        parsed = true;
      } catch {}
      if (parsed) invalid();
    }
    return s.length;
  };
  const leadingExplanationCharacters = plain(prefix),
    trailingExplanationCharacters = plain(suffix);
  if (leadingExplanationCharacters + trailingExplanationCharacters > 400) invalid();
  const fenced = raw
    .slice(first, last + 3)
    .match(/^```json[\t ]*(?:\r\n|\n|\r)([\s\S]*?)(?:\r\n|\n|\r)[\t ]*```$/);
  if (!fenced) invalid();
  const body = fenced[1].trim();
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    invalid();
  }
  if (
    (leadingExplanationCharacters || trailingExplanationCharacters) &&
    (!value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      !Object.hasOwn(value, 'boundaryDecisions'))
  )
    invalid();
  return {
    value,
    envelope: {
      kind: 'single-json-fence',
      rawResponseSha256,
      jsonDocumentSha256: hash(body),
      leadingExplanationCharacters,
      trailingExplanationCharacters,
      outsideExplanationUsed: false
    }
  };
}
function applyLayoutBoundaryDecisions(reply, source) {
  const candidates = makeBoundaries(source),
    byId = new Map(candidates.map((c) => [c.id, c]));
  if (
    !reply ||
    typeof reply !== 'object' ||
    Array.isArray(reply) ||
    Object.keys(reply).some((k) => !['chapter', 'sourceSha256', 'boundaryDecisions'].includes(k)) ||
    reply.chapter !== source.chapter ||
    reply.sourceSha256 !== source.sha256
  )
    fail('分段选择的章号、源SHA或协议字段不符，未接受模型自报坐标或新文字。');
  const decisions = reply.boundaryDecisions;
  if (!Array.isArray(decisions) || !decisions.length || decisions.length > 500)
    fail('分段选择必须包含有界的实际边界决定，不能用空选择冒充已排版。');
  const seen = new Set(),
    selected = [];
  for (const decision of decisions) {
    if (
      !decision ||
      typeof decision !== 'object' ||
      Array.isArray(decision) ||
      Object.keys(decision).some((k) => !['id', 'action', 'reason'].includes(k)) ||
      typeof decision.id !== 'string' ||
      seen.has(decision.id) ||
      typeof decision.reason !== 'string' ||
      !decision.reason.trim() ||
      decision.reason.length > 2000
    )
      fail('每个分段选择必须是唯一候选ID与明确操作，并逐项给出阅读依据。');
    const boundary = byId.get(decision.id);
    if (!boundary || decision.action !== boundary.action)
      fail('分段ID不存在或与原边界操作互斥，整章候选未应用。');
    seen.add(decision.id);
    selected.push({ ...boundary, reason: decision.reason.trim() });
  }
  selected.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < selected.length; i++)
    if (selected[i - 1].end > selected[i].start || selected[i - 1].start === selected[i].start)
      fail('分段选择涉及重叠或互斥边界，未应用。');
  const pieces = [],
    changes = [],
    preserved = [];
  let sourceAt = 0,
    resultAt = 0;
  for (const edit of selected) {
    const keep = source.text.slice(sourceAt, edit.start);
    pieces.push(keep);
    if (keep)
      preserved.push({
        sourceStart: sourceAt,
        sourceEnd: edit.start,
        resultStart: resultAt,
        resultEnd: resultAt + keep.length,
        sha256: hash(keep)
      });
    resultAt += keep.length;
    const removed = source.text.slice(edit.start, edit.end);
    if (/\S/u.test(removed) || removed === edit.replacement)
      fail('边界没有实际空白变化或会覆盖非空白字符，未应用。');
    pieces.push(edit.replacement);
    changes.push({
      id: edit.id,
      action: edit.action,
      reason: edit.reason,
      sourceStart: edit.start,
      sourceEnd: edit.end,
      resultStart: resultAt,
      resultEnd: resultAt + edit.replacement.length,
      sourceWhitespaceSha256: hash(removed),
      replacementWhitespaceSha256: hash(edit.replacement)
    });
    resultAt += edit.replacement.length;
    sourceAt = edit.end;
  }
  const tail = source.text.slice(sourceAt);
  pieces.push(tail);
  if (tail)
    preserved.push({
      sourceStart: sourceAt,
      sourceEnd: source.text.length,
      resultStart: resultAt,
      resultEnd: resultAt + tail.length,
      sha256: hash(tail)
    });
  const content = pieces.join('');
  if (content === source.text || content.replace(/\s/gu, '') !== source.text.replace(/\s/gu, ''))
    fail('边界选择未形成实际排版或造成非空白字节漂移，未应用。');
  return {
    patch: {
      replacements: [
        {
          chapter: source.chapter,
          quote: source.text,
          replacement: content,
          sourceSha256: source.sha256
        }
      ]
    },
    evidence: {
      schema: LAYOUT_BOUNDARY_SCHEMA,
      chapter: source.chapter,
      sourceSha256: source.sha256,
      sha256: hash(content),
      coordinate: 'utf16',
      candidateCount: candidates.length,
      selectedCount: selected.length,
      changes,
      preserved
    }
  };
}
module.exports = {
  LAYOUT_BOUNDARY_SCHEMA,
  createLayoutBoundaryCatalog,
  parseLayoutBoundaryResponse,
  applyLayoutBoundaryDecisions
};
