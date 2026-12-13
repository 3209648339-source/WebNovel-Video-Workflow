'use strict';
// Shared parsing helpers for vendor command-line adapters.
const fs = require('node:fs');
const path = require('node:path');

const MAX_OUTPUTS = 4;

function pick(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function jsonOf(result) {
  const text = String(result?.stdout || '').trim();
  if (!text) return null;
  const candidates = [text];
  const last = text.split(/\r?\n/).filter(Boolean).pop();
  if (last) candidates.push(last);
  const start = text.search(/[[{]/);
  if (start >= 0) candidates.push(text.slice(start));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {}
  }
  return null;
}

function messageOf(result) {
  const text = String(result?.stderr || '').trim() || String(result?.stdout || '').trim();
  return text
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-3)
    .join(' ')
    .slice(0, 400);
}

function isLoginFailure(result, json) {
  const text = `${result?.stdout || ''} ${result?.stderr || ''} ${JSON.stringify(json || {})}`;
  if (/未登录|登陆|凭证|credentials|ACCESS_TOKEN|Not logged in|auth login|login/i.test(text))
    return true;
  return false;
}

function parseStatus(value) {
  const text = String(value ?? '').toLowerCase();
  if (/(success|succeed|completed|complete|done|finished)/.test(text)) return 'complete';
  if (/(fail|error|cancel|reject|expired)/.test(text)) return 'failed';
  return 'processing';
}

function mediaFiles(dir, kind) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const exts = kind === 'video' ? ['.mp4', '.mov', '.webm'] : ['.png', '.jpg', '.jpeg', '.webp'];
  return names
    .filter((name) => exts.includes(path.extname(name).toLowerCase()))
    .map((name) => path.join(dir, name))
    .filter((file) => {
      try {
        return fs.statSync(file).size > 0;
      } catch {
        return false;
      }
    })
    .slice(0, MAX_OUTPUTS);
}

// Collect model identifiers from unknown CLI JSON shapes without inventing names.
function collectModelIds(value, depth = 0, out = new Map()) {
  if (depth > 6 || value === null || typeof value !== 'object') return out;
  if (Array.isArray(value)) {
    for (const item of value) collectModelIds(item, depth + 1, out);
    return out;
  }
  for (const key of ['model', 'modelName', 'model_name', 'modelId', 'model_id', 'key']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && /^[\w.:-]{1,120}$/.test(candidate)) {
      const name = typeof value.name === 'string' ? value.name : candidate;
      out.set(candidate, { id: candidate, name: `${name}` === candidate ? candidate : name });
    }
  }
  for (const child of Object.values(value)) collectModelIds(child, depth + 1, out);
  return out;
}

module.exports = {
  MAX_OUTPUTS,
  pick,
  jsonOf,
  messageOf,
  isLoginFailure,
  parseStatus,
  mediaFiles,
  collectModelIds
};
