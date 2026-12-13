'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const execute = promisify(execFile);
const PAGE = 'https://www.douyin.com/hot';
const WEB = 'https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1';
const KIND = 'douyin-hot';

function sourceTime(raw) {
  if (!raw) return null;
  let value = raw;
  if (typeof raw === 'number' || /^\d{10,13}$/.test(raw)) {
    value = Number(raw) * (Number(raw) < 1e12 ? 1000 : 1);
  } else if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d$/.test(raw)) {
    value = raw.replace(' ', 'T') + '+08:00';
  } else if (typeof raw !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(raw)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function parseBoard(payload) {
  const body = payload?.data?.data ?? payload?.data ?? payload;
  if (payload?.ok === false || Number(payload?.status_code || body?.status_code || 0) !== 0 ||
      !Array.isArray(body?.word_list)) throw new Error('抖音未返回热点榜。');
  const rows = body.word_list;
  const hasPositions = rows.some(row => row && (row.position != null || row.rank != null));
  const items = [], ids = new Set(), ranks = new Set();
  for (const [index, row] of rows.entries()) {
    const rawId = row?.sentence_id;
    const id = typeof rawId === 'number' && !Number.isSafeInteger(rawId) ? '' : String(rawId ?? '');
    const rank = hasPositions ? Number(row?.position ?? row?.rank) : index + 1;
    const title = typeof row?.word === 'string' ? row.word.trim().slice(0, 200) : '';
    if (!title || !/^[1-9]\d{0,29}$/.test(id) || !Number.isSafeInteger(rank) || rank < 1 ||
        (!hasPositions && row.is_n1) || ids.has(id) || ranks.has(rank)) continue;
    const heat = row.hot_value;
    const metrics = (typeof heat === 'number' && Number.isFinite(heat) && heat >= 0 ||
      typeof heat === 'string' && /^\d+(?:\.\d+)?(?:万|亿)?$/.test(heat.trim()))
      ? { hot_value: heat } : {};
    ids.add(id);
    ranks.add(rank);
    items.push({ id, title, rank, url: PAGE + '/' + id, metrics,
      publishedAt: sourceTime(row.event_time), timestampLabel: '事件时间' });
  }
  return { items: items.sort((a, b) => a.rank - b.rank), sourceUpdatedAt: sourceTime(body.active_time),
    sourceRowCount: rows.length };
}

function cliBinary() {
  const configured = process.env.REIGNIX_DOUYIN_CLI;
  if (configured && path.isAbsolute(configured)) return configured;
  const local = process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'douyin-open-cli/bin/douyin-open-cli.exe')
    : path.join(os.homedir(), '.local/bin/douyin-open-cli');
  return fs.existsSync(local) ? local : 'douyin-open-cli';
}

async function runCli(args) {
  const { stdout } = await execute(cliBinary(), args, { windowsHide: true, timeout: 7000, maxBuffer: 3 * 1024 * 1024 });
  return stdout;
}

// Only invoke a read command actually advertised by the installed official binary.
// Releases with no public ranking/search command can still serve their other use cases.
function commands(help) {
  const listing = String(help).split(/^Available Commands:[ \t]*\r?$/m)[1] || '';
  const section = listing.split(/\r?\n(?=\S)/, 1)[0];
  return new Set([...section.matchAll(/^  ([a-z][\w-]*)[ \t]+\S/gm)].map(match => match[1]));
}
const hotNames = ['hot-search', 'hot-list', 'hotspot', 'hot', 'trending', 'billboard'];
async function readCli(mode, input = {}, run = runCli) {
  let root;
  try { root = commands(await run(['--help'])); }
  catch { throw new Error('抖音开放 CLI 在采集端不可用。'); }
  const ranking = mode === 'ranking';
  let command = ranking ? hotNames.find(name => root.has(name)) : null;
  if (!command && root.has('search')) command = 'search';
  if (!command && !ranking && root.has('video')) command = 'video';
  const missing = ranking ? '当前抖音开放 CLI 未提供热榜命令。' : '当前抖音开放 CLI 未提供关键词搜索命令。';
  if (!command) throw new Error(missing);
  const args = [command];
  let help = await run([...args, '--help']);
  const sub = commands(help);
  if (sub.size || (ranking && command === 'search') || command === 'video') {
    const names = ranking ? (command === 'search' ? hotNames : ['list', 'ranking', ...hotNames]) : command === 'video' ? ['search'] : ['general', 'video'];
    const leaf = names.find(name => sub.has(name));
    if (!leaf) throw new Error(missing);
    args.push(leaf);
    help = await run([...args, '--help']);
  }
  if (!ranking) {
    const flag = String(help).match(/--(keyword|query)\b/)?.[0];
    if (!flag || !input.query) throw new Error(missing);
    args.push(flag + '=' + input.query);
    const count = String(help).match(/--(count|limit)\b/)?.[0];
    if (count && input.limit) args.push(count, String(input.limit));
  }
  if (/--json\b/.test(help)) args.push('--json');
  try {
    const payload = JSON.parse(await run(args));
    if (!payload || payload.ok === false) throw Error();
    return payload;
  } catch { throw new Error('抖音开放 CLI 本次未返回可核对的数据，请检查采集端授权。'); }
}

function valid(snapshot) {
  if (snapshot?.boardKind !== KIND || snapshot.platform !== 'douyin' ||
      !['official-cli', 'official-web', 'managed'].includes(snapshot.collectionMethod) ||
      !Array.isArray(snapshot.items) || !snapshot.items.length) return false;
  const ids = new Set();
  return snapshot.items.every((row, index, rows) => {
    if (!row?.id || ids.has(row.id) || typeof row.title !== 'string' || !row.title.trim() ||
        !Number.isSafeInteger(row.rank) || row.rank <= (index ? rows[index - 1].rank : 0) ||
        !/^https:\/\/www\.douyin\.com\/(?:hot\/\d+|search\/[^\s]+)$/.test(row.url) ||
        !row.metrics || Object.keys(row.metrics).some(key => key !== 'hot_value')) return false;
    ids.add(row.id);
    return true;
  });
}

function searchItems(payload, limit) {
  const data = payload?.data?.data ?? payload?.data;
  const rows = Array.isArray(data) ? data : data?.items ?? data?.aweme_list ?? data?.results;
  if (payload?.ok === false || !Array.isArray(rows)) throw Error('抖音开放 CLI 未返回作品搜索结果。');
  const items = [], seen = new Set();
  for (const raw of rows) {
    const row = raw?.aweme_info || raw;
    const rawId = row?.aweme_id ?? row?.item_id;
    const id = String(rawId ?? '');
    if (typeof rawId === 'number' && !Number.isSafeInteger(rawId)) continue;
    const title = typeof (row?.desc ?? row?.title) === 'string' ? (row.desc ?? row.title).trim().slice(0, 500) : '';
    if (!/^[1-9]\d{7,29}$/.test(id) || !title || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, title, url: 'https://www.douyin.com/video/' + id, rank: null,
      author: String(row.author?.nickname || '').slice(0, 120), publishedAt: sourceTime(row.create_time), metrics: {} });
    if (items.length >= limit) break;
  }
  if (rows.length && !items.length) throw Error('抖音开放 CLI 未返回可核对的作品。');
  return items;
}

async function collect({ readWeb, readManaged, cli = readCli }) {
  const warnings = [];
  for (const [method, label, read] of [
    ['official-cli', '抖音开放 CLI', () => cli('ranking')],
    ['official-web', '抖音官网热榜', readWeb],
    ['managed', '抖音热榜 · 第三方备用', readManaged]
  ]) {
    if (!read) continue;
    try {
      const data = await read();
      const parsed = method === 'managed' ? data : parseBoard(data);
      const items = method === 'managed' ? parsed.items.filter(row => Number.isSafeInteger(row.rank) && row.rank > 0)
        .map(row => ({ ...row, metrics: row.metrics?.hot_value == null ? {} : { hot_value: row.metrics.hot_value } }))
        .sort((a, b) => a.rank - b.rank) : parsed.items;
      const actual = method === 'managed' && ['official-cli', 'official-web'].includes(parsed.collectionMethod)
        ? parsed.collectionMethod : method;
      const name = actual === method ? label : actual === 'official-cli' ? '抖音开放 CLI' : '抖音官网热榜';
      const result = { boardKind: KIND, platform: 'douyin', sourceId: KIND, sourceName: name,
        sourceUrl: actual === 'official-web' ? WEB : PAGE, sourcePageUrl: PAGE, collectionMethod: actual,
        sourceUpdatedAt: parsed.sourceUpdatedAt || null, items, warnings: [...warnings] };
      if (valid(result)) return result;
    } catch (error) {
      if (method === 'official-cli' && /^当前抖音开放 CLI 未提供|^抖音开放 CLI 在采集端不可用/.test(error.message)) {
        warnings.push(error.message);
        continue;
      }
    }
    warnings.push(label + '本次未取得可核对的榜单。');
  }
  throw new Error(warnings.join(' '));
}

module.exports = { KIND, PAGE, WEB, sourceTime, parseBoard, searchItems, valid, collect, readCli };
