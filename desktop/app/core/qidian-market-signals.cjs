'use strict';

const { clean } = require('./qidian-publication.cjs');

const ORIGIN = 'https://leida.lzys.cc';
const RANKINGS = ORIGIN + '/qidian/rankings/';
const DAY = 86400000;
const MAX_BYTES = 256 * 1024;
const MAX_DETAIL_PAGES = 5;
const readers = new WeakMap();
const boardNames = { readindex: '阅读指数榜', hotsales: '畅销榜', yuepiao: '月票榜', recom: '推荐榜' };

function isMarketSourceUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(ORIGIN + '/')) return false;
  const path = value.slice(ORIGIN.length);
  if (/^\/book\/[1-9]\d{0,14}\/$/.test(path)) return true;
  if (!/^\/qidian\/rankings\/\?[a-z0-9_=&]+$/.test(path)) return false;
  const query = new URL(value).searchParams;
  const keys = [...query.keys()];
  if (new Set(keys).size !== keys.length || keys.some(k => !['rank_type','channel','page'].includes(k))) return false;
  const type = query.get('rank_type');
  return Object.hasOwn(boardNames, type) &&
    (query.has('channel') ? query.get('channel') === 'overall' : type !== 'readindex') &&
    (!query.has('page') || /^[1-5]$/.test(query.get('page'))) &&
    !/&&|[&=]$/.test(path);
}

function boardUrl(type, page) {
  return RANKINGS + '?' + (type === 'readindex' ? 'channel=overall&' : '') + 'rank_type=' + type +
    (page === 1 ? '' : '&page=' + page);
}

const text = html => clean(html ?? '').normalize('NFC');
const shanghaiDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
const safeId = id => typeof id === 'string' && /^[1-9]\d{4,14}$/.test(id);
function attr(tag, name) {
  return (tag.match(new RegExp('\\s' + name + '=(["\'])(.*?)\\1', 'i')) || [])[2] || '';
}
function timestamp(raw, asOf, observedAt, now) {
  if (!raw || raw.slice(0,10) !== asOf || !/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)) return null;
  const ms = Date.parse(raw.replace(' ', 'T') + ':00+08:00'), observed = Date.parse(observedAt);
  if (!Number.isFinite(ms) || !Number.isFinite(observed) || shanghaiDay(ms) !== asOf || ms > observed || observed > now) return null;
  return new Date(ms).toISOString();
}
function monthValue(visible, hover) {
  const shown = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?(万|亿)?$/.exec(visible);
  if (!shown || (!shown[3] && shown[2])) return null;
  const factor = { '万': 10000, '亿': 100000000 }[shown[3]] || 1;
  const value = Math.round(Number(visible.replace(/[万亿]$/, '')) * factor);
  if (!Number.isSafeInteger(value)) return null;
  if (hover) {
    if (!/^(0|[1-9]\d*)$/.test(hover) || !Number.isSafeInteger(Number(hover))) return null;
    const exact = Number(hover);
    const step = factor / (10 ** (shown[2]?.length || 0));
    // The mirror can round or truncate abbreviated cells. Never infer precise digits from that cell.
    if (!shown[3] ? exact !== value : exact < value - step / 2 || exact >= value + step) return null;
    // Numeric tooltips on some snapshots are simply the expansion of a rounded caption.
    if (!shown[3] || exact !== value) return { value: exact, displayValue: hover, precision: 'integer' };
  }
  return { value, displayValue: visible, precision: shown[3] ? 'rounded' : 'integer' };
}

function boardRows(html, type, page, asOf, observedAt, now) {
  const name = boardNames[type];
  if (text(html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]) !== '起点' + name + ' · 书荒雷达') return [];
  const selected = [...html.matchAll(/(<a\b[^>]*\baria-current="true"[^>]*>)([^<]*)<\/a>/g)];
  if (!selected.some(m => text(m[2]) === '全部' && attr(m[1], 'href').replace(/&amp;/g, '&') === '?rank_type=' + type + '&channel=overall')) return [];
  const meta = html.match(/<div\s+class="ranking-results-meta"[^>]*>\s*<span>第\s*(\d+)\s*页<\/span>\s*<span>数据更新于\s*([^<]+)<\/span>/);
  if (!meta || Number(meta[1]) !== page) return [];
  const sourceUpdatedAt = timestamp(meta[2].trim(), asOf, observedAt, now);
  if (!sourceUpdatedAt) return [];
  const rows = [];
  const ids = new Set();
  for (const match of html.matchAll(/<article\s+class="book-row(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/article>/g)) {
    const row = match[1];
    const save = row.match(/<button\b[^>]*\bdata-save-book="qidian:\d+"[^>]*>/)?.[0] || '';
    const id = attr(save,'data-save-book').slice(7);
    const titleTag = row.match(/(<a\b[^>]*\bclass="row-title"[^>]*>)([^<]+)<\/a>/);
    const title = text(titleTag?.[2]);
    const author = text(row.match(/<div class="book-meta">\s*<a\b[^>]*>([^<]+)<\/a>/)?.[1]);
    const rankTag = row.match(/(<span\b[^>]*\bdata-rank="\d+"[^>]*>)(\d+)<\/span>/);
    const rank = Number(rankTag?.[2]);
    const cover = row.match(/<img\b[^>]*\bsrc="https:\/\/bookcover\.yuewen\.com\/qdbimg\/\d+\/(\d+)\/[^"]+"[^>]*>/);
    if (!safeId(id) || ids.has(id) || !title || !author || text(attr(save,'aria-label')) !== '将《' + title + '》加入书架' ||
        (cover && cover[1] !== id) || rank !== (page - 1)*20 + rows.length + 1 || attr(rankTag?.[1] || '', 'data-rank') !== String(rank)) return [];
    const dl = row.match(/<dl\b[^>]*\bclass="row-metrics"[^>]*>([\s\S]*?)<\/dl>/)?.[1] || '';
    const metric = dl.match(/<dt>月票<\/dt>\s*(<dd\b[^>]*>)([^<]*)<\/dd>/);
    const detailPath = attr(titleTag?.[1] || '', 'href');
    const category=text(row.match(/<div class="book-meta">\s*<a\b[^>]*>[^<]+<\/a>\s*<span>·<\/span>\s*<span>([^<]+)<\/span>/)?.[1]);
    const abstract=text(row.match(/<p class="row-summary">([\s\S]*?)<\/p>/)?.[1]);
    rows.push({ id,title,author,rank,sourceUpdatedAt,detailPath,category,abstract,
      votes: metric ? monthValue(text(metric[2]), attr(metric[1],'title')) : null });
    ids.add(id);
  }
  return rows.length > 0 && rows.length <= 20 ? rows : [];
}

function detailValue(html, book, asOf, observedAt, now) {
  const title = text(html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1]);
  const author = text(html.match(/<p class="detail-author">\s*作者：\s*<a\b[^>]*>([^<]+)<\/a>/)?.[1]);
  const source = html.match(/<a\b[^>]*\bclass="[^"]*\bsource-read-btn\b[^"]*"[^>]*>/)?.[0] || '';
  if (title !== book.title || author !== book.author || attr(source, 'href') !== 'https://www.qidian.com/book/' + book.id + '/') return null;
  const stamp = html.match(/<p class="sync-time">数据更新于\s*([^<]+)<\/p>/)?.[1];
  const sourceUpdatedAt = timestamp(stamp?.trim(), asOf, observedAt, now);
  const section = html.match(/<h2>平台数据<\/h2>\s*<div class="metric-grid">([\s\S]*?)<\/section>/)?.[1] || '';
  const metric = section.match(/(<strong\b[^>]*>)([^<]+)<\/strong>\s*<span>月票<\/span>/);
  const votes = metric && monthValue(text(metric[2]),attr(metric[1],'title'));
  return sourceUpdatedAt && votes ? { sourceUpdatedAt,votes } : null;
}

async function readPage(url, {signal}) {
  const response = await fetch(url,{method:'GET',redirect:'error',signal});
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(Error('公开榜页暂不可用'),{status:response.status,retryAfter:response.headers.get('retry-after')});
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw Error('公开榜页超出大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function retryTime(value, now) {
  const raw = String(value ?? '').trim();
  let delay = 60000;
  if (/^\d{1,10}$/.test(raw)) delay = Number(raw) * 1000;
  else if (Number.isFinite(Date.parse(raw))) delay = Date.parse(raw) - now;
  return now + Math.max(1000,delay);
}

function sourceState(read) {
  if (!readers.has(read)) readers.set(read, { pages:new Map(), tail:Promise.resolve(), retry:0 });
  return readers.get(read);
}

function acquire(state,url,read,clock,signal) {
  let job = state.pages.get(url);
  if (!job || job.controller.signal.aborted) {
    job = {controller:new AbortController(), consumers:0};
    const task = state.tail.then(async () => {
      if (job.controller.signal.aborted || state.retry > clock()) return null;
      try {
        const requestSignal = AbortSignal.any([job.controller.signal,AbortSignal.timeout(3500)]);
        const result = await abortable(Promise.resolve(read(url,{signal:requestSignal})),requestSignal);
        if (!result) return null;
        if (typeof result === 'object' && result.status != null && result.status !== 200) {
          if (result.status === 429) state.retry = Math.max(state.retry,retryTime(result.retryAfter,clock()));
          return null;
        }
        const html = typeof result === 'string' ? result : result.html;
        const claimed = typeof result === 'object' ? result.observedAt : null;
        if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_BYTES) return null;
        if (claimed != null && (typeof claimed !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(claimed) ||
            !Number.isFinite(Date.parse(claimed)) || Date.parse(claimed) > clock())) return null;
        return {html, observedAt:new Date(claimed == null ? clock() : Date.parse(claimed)).toISOString()};
      } catch (error) {
        if (error?.status === 429) state.retry = Math.max(state.retry,retryTime(error.retryAfter,clock()));
        return null;
      }
    });
    job.task = task;
    state.pages.set(url,job);
    // Only a completion marker stays on the queue. The HTML is released after parsing.
    state.tail = task.then(() => undefined).finally(() => {
      if (state.pages.get(url) === job) state.pages.delete(url);
    });
  }
  job.consumers++;
  return abortable(job.task,signal).finally(() => {
    job.consumers--;
    if (!job.consumers) job.controller.abort();
  });
}

function abortable(promise,signal) {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve,reject) => {
    const abort = () => resolve(null);
    signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(() => signal.removeEventListener('abort',abort));
  });
}

async function collect(bookRows, { asOf,now=Date.now,read=readPage,detailUrls={},ready=true,signal:externalSignal }={}) {
  const clock = typeof now === 'function' ? now : () => now;
  const time = clock(), state = sourceState(read);
  const empty = () => ({asOf,signals:[],retryAt:state.retry>clock()?new Date(state.retry).toISOString():null});
  if (!ready || !Number.isFinite(time) || state.retry>time || externalSignal?.aborted ||
      ![shanghaiDay(time),shanghaiDay(time-DAY)].includes(asOf) || !Array.isArray(bookRows)) return empty();
  const books = new Map();
  const conflicts = new Set();
  for (const b of bookRows.slice(0,50)) {
    const id = String(b?.bookId ?? b?.id ?? '');
    if (!safeId(id) || typeof b.title!=='string' || typeof b.author!=='string' || !b.title.trim() || !b.author.trim()) continue;
    const book = {id,title:b.title.trim().normalize('NFC'),author:b.author.trim().normalize('NFC')};
    const prior = books.get(id);
    if (prior && (prior.title!==book.title || prior.author!==book.author)) conflicts.add(id);
    books.set(id,book);
  }
  for (const id of conflicts) books.delete(id);
  if (!books.size) return empty();
  const budget=AbortSignal.timeout(15000);
  const signal=externalSignal ? AbortSignal.any([externalSignal,budget]) : budget;
  const indexed=new Map(), votes=new Map(), detailPaths=new Map(), indexConflicts=new Set();
  const indexIds=new Set(), indexStamps=new Set();
  const done=()=>signal.aborted || state.retry>clock();
  const fetchOne=url=>acquire(state,url,read,clock,signal);
  function record(book,value,sourceUrl,sourceUpdatedAt,observedAt,kind) {
    const rank=kind==='readingIndexRank';
    return {bookId:book.id,title:book.title,author:book.author,kind,label:rank?'阅读指数榜':'本月月票',
      ...value,unit:rank?'名':'张',period:rank?asOf:asOf.slice(0,7),sourceUrl,provider:'书荒雷达',sourceUpdatedAt,observedAt};
  }
  for (const type of ['readindex','hotsales']) {
    for (let page=1;page<=5&&!done();page++) {
      if (type==='hotsales' && [...books.keys()].every(id=>indexed.has(id)||votes.has(id))) break;
      const url=boardUrl(type,page);
      const result=await fetchOne(url);
      if (!result) continue;
      const rows=boardRows(result.html,type,page,asOf,result.observedAt,clock());
      if (type==='readindex' && rows.length) indexStamps.add(rows[0].sourceUpdatedAt);
      for (const row of rows) {
        if (type==='readindex') {
          if (indexIds.has(row.id)) {
            indexed.delete(row.id);
            indexConflicts.add(row.id);
          }
          indexIds.add(row.id);
        }
        const book=books.get(row.id);
        if (!book || row.title!==book.title || row.author!==book.author) continue;
        const detail=ORIGIN+row.detailPath;
        if (isMarketSourceUrl(detail) && detail.startsWith(ORIGIN+'/book/')) detailPaths.set(row.id,detail);
        if (type==='readindex') {
          if (!indexConflicts.has(row.id)) indexed.set(row.id,record(book,{value:row.rank,displayValue:String(row.rank),precision:'rank'},url,row.sourceUpdatedAt,result.observedAt,'readingIndexRank'));
        } else if (row.votes && !votes.has(row.id)) votes.set(row.id,record(book,row.votes,url,row.sourceUpdatedAt,result.observedAt,'monthlyVotes'));
      }
    }
    // A new publication during pagination can move works between pages.
    if (type==='readindex' && indexStamps.size>1) indexed.clear();
  }
  let detailCount=0;
  for (const book of books.values()) {
    if (done() || detailCount>=MAX_DETAIL_PAGES) break;
    if (indexed.has(book.id)||votes.has(book.id)) continue;
    const hint=detailPaths.get(book.id) || (detailUrls instanceof Map ? detailUrls.get(book.id) : Object.hasOwn(detailUrls??{},book.id) && detailUrls[book.id]);
    const url=typeof hint==='string'&&hint.startsWith('/') ? ORIGIN+hint : hint;
    if (!isMarketSourceUrl(url) || !url.startsWith(ORIGIN+'/book/')) continue;
    detailCount++;
    const result=await fetchOne(url);
    if (!result) continue;
    const parsed=detailValue(result.html,book,asOf,result.observedAt,clock());
    if (parsed) votes.set(book.id,record(book,parsed.votes,url,parsed.sourceUpdatedAt,result.observedAt,'monthlyVotes'));
  }
  return {...empty(),signals:[...books.keys()].map(id=>indexed.get(id)||votes.get(id)).filter(Boolean)};
}

module.exports = { collect, isMarketSourceUrl, boardRows };
