'use strict';

const crypto = require('node:crypto');
const FORMAT = 'reignix.project-history-delta.v1';
const MAX_DEPTH = 24;
const isObject = (value) => value !== null && typeof value === 'object';
const copy = (value) => JSON.parse(JSON.stringify(value));

function canonical(value) {
  if (!isObject(value)) return value;
  if (Array.isArray(value)) return value.map(canonical);
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonical(value[key])])
  );
}

function hash(value) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

function fail() {
  throw Object.assign(new Error('历史版本的完整性校验失败，已保留当前作品和原历史。'), {
    code: 'HISTORY_INTEGRITY'
  });
}

function textChange(before, after, at) {
  let start = 0;
  let end = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before[start] === after[start]) start++;
  while (end < limit - start && before[before.length - end - 1] === after[after.length - end - 1])
    end++;
  return {
    at,
    op: 'text',
    start,
    remove: before.length - start - end,
    insert: after.slice(start, after.length - end)
  };
}

function changes(before, after, at = [], out = []) {
  if (before === after) return out;
  if (typeof before === 'string' && typeof after === 'string' && before.length > 256) {
    out.push(textChange(before, after, at));
  } else if (
    isObject(before) &&
    isObject(after) &&
    Array.isArray(before) === Array.isArray(after) &&
    (!Array.isArray(before) || before.length === after.length)
  ) {
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(after, key)) out.push({ at: [...at, key], op: 'delete' });
    }
    for (const key of Object.keys(after)) {
      if (Object.hasOwn(before, key)) changes(before[key], after[key], [...at, key], out);
      else out.push({ at: [...at, key], op: 'set', value: after[key] });
    }
  } else {
    out.push({ at, op: 'set', value: after });
  }
  return out;
}

function encode(previous, next, previousHistory) {
  const full = JSON.stringify(next);
  if (
    full.length < 32768 ||
    !previousHistory ||
    !previous ||
    previous.id !== next.id ||
    previous.revision !== next.revision - 1
  )
    return full;

  const baseline = JSON.parse(previousHistory);
  const isDelta = baseline.historyEncoding === FORMAT;
  const depth = isDelta ? baseline.depth : 0;
  const baseHash = hash(previous);
  // Imported or repaired projects may no longer match their last history row.
  // In that case a new full checkpoint keeps the next revision restorable.
  if (
    (isDelta ? baseline.resultHash : hash(baseline)) !== baseHash ||
    !Number.isInteger(depth) ||
    depth < 0 ||
    depth >= MAX_DEPTH
  )
    return full;

  const delta = JSON.stringify({
    historyEncoding: FORMAT,
    baseRevision: previous.revision,
    depth: depth + 1,
    baseHash,
    resultHash: hash(next),
    assets: next.assets || [],
    changes: changes(previous, next)
  });
  return delta.length < full.length * 0.8 ? delta : full;
}

function applyChange(result, change) {
  if (
    !isObject(change) ||
    !Array.isArray(change.at) ||
    change.at.some((key) => typeof key !== 'string')
  )
    fail();
  if (change.at.length === 0) {
    if (change.op !== 'set' || !Object.hasOwn(change, 'value')) fail();
    return copy(change.value);
  }

  let owner = result;
  for (const key of change.at.slice(0, -1)) {
    if (!isObject(owner) || !Object.hasOwn(owner, key)) fail();
    owner = owner[key];
  }
  if (!isObject(owner)) fail();
  const key = change.at.at(-1);
  if (change.op === 'delete' && Object.hasOwn(owner, key)) {
    delete owner[key];
  } else if (change.op === 'set' && Object.hasOwn(change, 'value')) {
    Object.defineProperty(owner, key, {
      value: copy(change.value),
      writable: true,
      enumerable: true,
      configurable: true
    });
  } else if (change.op === 'text') {
    const { start, remove, insert } = change;
    const text = owner[key];
    if (
      !Object.hasOwn(owner, key) ||
      typeof text !== 'string' ||
      typeof insert !== 'string' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(remove) ||
      start < 0 ||
      remove < 0 ||
      start + remove > text.length
    )
      fail();
    owner[key] = text.slice(0, start) + insert + text.slice(start + remove);
  } else {
    fail();
  }
  return result;
}

function decode(db, projectId, revision, remaining = MAX_DEPTH) {
  const row = db
    .prepare('SELECT json FROM history WHERE project_id=? AND revision=?')
    .get(projectId, revision);
  if (!row) fail();
  let record;
  try {
    record = JSON.parse(row.json);
  } catch {
    fail();
  }
  if (!isObject(record)) fail();
  if (!Object.hasOwn(record, 'historyEncoding')) {
    if (record.id !== projectId || record.revision !== revision) fail();
    return record;
  }
  if (
    record.historyEncoding !== FORMAT ||
    remaining < 1 ||
    record.baseRevision !== revision - 1 ||
    !Number.isInteger(record.depth) ||
    record.depth < 1 ||
    record.depth > MAX_DEPTH ||
    !Array.isArray(record.changes)
  )
    fail();

  let result = decode(db, projectId, record.baseRevision, remaining - 1);
  if (hash(result) !== record.baseHash) fail();
  for (const change of record.changes) result = applyChange(result, change);
  if (
    !isObject(result) ||
    result.id !== projectId ||
    result.revision !== revision ||
    hash(result) !== record.resultHash ||
    JSON.stringify(result.assets || []) !== JSON.stringify(record.assets)
  )
    fail();
  return result;
}

module.exports = { encode, decode, FORMAT, MAX_DEPTH };
