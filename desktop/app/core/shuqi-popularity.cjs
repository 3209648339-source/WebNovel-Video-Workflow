'use strict';
const {isPackagedObservation}=require('./bookstore-legacy-batches.cjs');

// Combined Shuqi popularity board.
// The public male/female popularity lists only expose order, so each listed
// title is confirmed against the publisher's public H5 book endpoint before a
// numeric popularity value is accepted. No value is inferred from the order.
const crypto = require('node:crypto');
const q = require('./shuqi-ranking.cjs');
const { day, offset } = require('./qimao-ranking.cjs');

const SCHEMA = 'reignix.shuqi.popularity.v1';
const ID = 'shuqi-popularity';
const NAME = '书旗人气榜';
const CHANNEL = 'all';
const SOURCE = 'https://www.shuqi.com/ranklist?rank=boyhot';
const SOURCE_FEMALE = 'https://www.shuqi.com/ranklist?rank=girlhot';
const PAGE_SIZE = 10;
const PAGES = 5;
const MAX_ITEMS = 50;

function decode(value) {
  return String(value || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}
function pageUrl(kind, page) {
  return `https://www.shuqi.com/ranklist?rank=${kind}${page > 1 ? `&page=${page}` : ''}`;
}
function boardRows(html, kind, page) {
  const cards = [...String(html || '').matchAll(/<li\b[^>]*class="clearfix"[^>]*>([\s\S]*?)<\/li>/gi)];
  if (cards.length !== PAGE_SIZE) throw Error('书旗人气榜第 ' + page + ' 页未完整返回。');
  return cards.map((card, index) => {
    const block = card[1];
    const id = block.match(/href="\/book\/(\d+)\.html"/)?.[1];
    const title = block.match(/<h3>([\s\S]*?)<\/h3>/)?.[1];
    const author = block.match(/href="\/author\/[^"?]+(?:\?aid=\d+)?"[^>]*>([\s\S]*?)<\/a>/)?.[1];
    const category = block.match(/class="bkcate-icon"[^>]*>([\s\S]*?)<\/span>/)?.[1];
    if (!id || !title || !author) throw Error('书旗人气榜第 ' + page + ' 页作品字段不完整。');
    return { id, title: decode(title), author: decode(author), category: decode(category || ''), officialRank: (page - 1) * PAGE_SIZE + index + 1, kind };
  });
}
async function readDetail(book, request, now) {
  const url = q.coverUrl(book.id);
  const page = await request(url, { cache:'no-store', redirect:'error', signal: AbortSignal.timeout(15000) });
  if (!page.ok) throw Object.assign(Error('书旗作品页 HTTP ' + page.status),{httpStatus:page.status});
  const state = require('./qidian-readership.cjs').pageState(await page.text());
  const data = (state?.cover || state?.h5book)?.bookInfo?.data;
  const at = now();
  // Confirm off-shelf candidates too so a failed fetch cannot silently change the ranking.
  if (!data || !['0','1'].includes(String(data.shelfStatus))) throw Error('书旗作品状态无法核对。');
  const popularity = q.popularityFromCover(data, book, at, {includeOffShelf:true});
  if (popularity == null) throw Error('书旗作品身份或人气值无法核对。');
  return { popularity, readers: Number.isSafeInteger(data.readingNum) ? data.readingNum : null,
    words: Number.isSafeInteger(data.realTimeWordCount) ? data.realTimeWordCount : null,
    listedOnly: String(data.shelfStatus) === '0', observedAt: new Date(at).toISOString() };
}
async function collect(read, now = Date.now, request = fetch) {
  const started = now();
  const boards = [];
  for (const kind of ['boyhot', 'girlhot']) {
    const pageRows = [];
    for (let page = 1; page <= PAGES; page++) {
      const html = await read(pageUrl(kind, page));
      pageRows.push(...boardRows(html, kind, page));
    }
    boards.push(...pageRows);
  }
  const unique = new Map();
  for (const row of boards) if (!unique.has(row.id)) unique.set(row.id, row);
  const list = [...unique.values()];
  if (list.length < MAX_ITEMS) throw Error('书旗男女人气榜作品数量不足。');
  const details = new Map();
  let cursor = 0, restriction;
  async function worker() {
    while (!restriction && cursor < list.length) {
      const row = list[cursor++];
      let last;
      for (let attempt = 0; !restriction && attempt < 2; attempt++) {
        try { details.set(row.id, await readDetail(row, request, now)); last = null; break; }
        catch (error) {
          last = error;
          if ([401,403,405,429].includes(error.httpStatus)) {restriction=error;break;}
          if (attempt===0) await new Promise((resolve) => setTimeout(resolve, 120));
        }
      }
      if (last) details.delete(row.id);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  if (restriction) throw restriction;
  if (details.size !== list.length) throw Error('书旗人气合榜有 ' + (list.length - details.size) + ' 本候选作品尚未核实，将保留上次完整榜单。');
  const observed = [...details.values()].map((d) => d.observedAt).sort()[0] || new Date(now()).toISOString();
  const asOf = day(new Date(now()).toISOString());
  const items = list
    .filter((row) => !details.get(row.id).listedOnly)
    .map((row) => ({ ...row, ...details.get(row.id) }))
    .sort((a, b) => b.popularity - a.popularity || a.officialRank - b.officialRank)
    .slice(0, MAX_ITEMS)
    .map((row, index) => {
      const at = row.observedAt || observed;
      return {
        id: row.id, bookId: row.id, title: row.title, author: row.author,
        rank: index + 1, channel: CHANNEL, channelLabel: NAME, boardKind: 'popularity',
        url: q.bookUrl(row.id), sourceUrl: pageUrl(row.kind, Math.ceil(row.officialRank / PAGE_SIZE)), boardTag: NAME + '第 ' + (index + 1) + ' 名',
        category: row.category || '', rankObservedAt: at, ...(row.listedOnly ? { listedOnly: true } : {}),
        metricState: 'measured', popularity: row.popularity,
        popularitySourceUrl: q.coverUrl(row.id), popularityObservedAt: at,
        ...(row.readers == null ? {} : { readers: row.readers, readerObservedAt: at, readerSourceUrl: q.coverUrl(row.id) }),
        ...(row.words == null ? {} : { words: row.words }),
        metrics: { '人气值': row.popularity }, officialKind: row.kind, officialRank: row.officialRank
      };
    });
  if (items.length < MAX_ITEMS) throw Error('书旗人气榜可核实作品不足 50 本。');
  const fetchedAt = new Date(now()).toISOString();
  if (day(fetchedAt) !== asOf) throw Error('书旗人气榜核对跨过北京时间零点，请刷新。');
  const evidence = crypto.createHash('sha256').update(JSON.stringify(items.map(({ popularityObservedAt, readerObservedAt, rankObservedAt, ...row }) => row))).digest('hex');
  const snapshot = {
    schema: SCHEMA, id: ID + '-' + asOf + '-' + evidence.slice(0, 20),
    sourceId: ID, sourceName: NAME, sourceUrl: SOURCE, sourcePageUrl: SOURCE, sourceUpdatedAt: null,
    platform: 'shuqi', kind: 'novel', mode: 'ranking', boardKind: 'popularity', channel: CHANNEL,
    asOf, fetchedAt, collectedAt: fetchedAt, status: 'ok', origin: 'official', stale: false,
    items, duplicates: [], sourcePositions: MAX_ITEMS,
    candidateCount: list.length, offShelfCount:[...details.values()].filter(d=>d.listedOnly).length, warnings: []
  };
  if (!valid(snapshot)) throw Error('书旗人气榜作品或人气值未能核实。');
  return snapshot;
}
function valid(s) {
  if (s?.schema !== SCHEMA || s.platform !== 'shuqi' || s.boardKind !== 'popularity' || s.channel !== CHANNEL ||
      s.sourceId !== ID || s.sourceUrl !== SOURCE || !q.validDay(s.asOf) || !Number.isFinite(Date.parse(s.fetchedAt)) ||
      day(s.fetchedAt) !== s.asOf || !new RegExp('^' + ID + '-' + s.asOf + '-[a-f0-9]{20}$').test(s.id) ||
      s.sourcePositions !== MAX_ITEMS || !Array.isArray(s.items) || s.items.length !== MAX_ITEMS) return false;
  const ids = new Set();
  for (const [index, row] of s.items.entries()) {
    const at = Date.parse(row?.popularityObservedAt);
    if(isPackagedObservation('shuqi',row?.id,row?.popularityObservedAt,row?.popularity))return false;
    if (!q.digits(row?.id) || row.bookId !== row.id || row.rank !== index + 1 || row.boardKind !== 'popularity' ||
        row.channel !== CHANNEL || ids.has(row.id) || !row.title || !row.author || row.url !== q.bookUrl(row.id) ||
        !Number.isSafeInteger(row.popularity) || row.popularity < 0 || row.metricState !== 'measured' ||
        row.popularitySourceUrl !== q.coverUrl(row.id) || !Number.isFinite(at) || day(at) !== s.asOf ||
        at > Date.parse(s.fetchedAt) || (index > 0 && row.popularity > s.items[index - 1].popularity) ||
        row.readers != null && (!Number.isSafeInteger(row.readers) || row.readers < 0 || row.readerSourceUrl !== q.coverUrl(row.id))) return false;
    ids.add(row.id);
  }
  return true;
}
function init(db) {
  db.exec('CREATE TABLE IF NOT EXISTS shuqi_popularity_boards (id TEXT PRIMARY KEY, day TEXT NOT NULL, at TEXT NOT NULL, payload TEXT NOT NULL); CREATE INDEX IF NOT EXISTS shuqi_popularity_boards_day ON shuqi_popularity_boards(day,at)');
}
function selected(db, id, asOf) {
  init(db);
  let row = db.prepare(`SELECT payload FROM shuqi_popularity_boards WHERE (? IS NULL OR id=?) AND (? IS NULL OR day=?) ORDER BY day DESC,at DESC LIMIT 1`).get(id??null,id??null,asOf??null,asOf??null);
  if (!row && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cloud_ranking_snapshots'").get())
    row = db.prepare("SELECT payload FROM cloud_ranking_snapshots WHERE board_id=? AND status='ok'").get(ID);
  if (!row && id && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_snapshots'").get())
    row = db.prepare('SELECT json AS payload FROM research_snapshots WHERE id=?').get(id);
  if (!row) return null;
  const snapshot = JSON.parse(row.payload);
  return valid(snapshot) && (!id || id===snapshot.id) && (!asOf || asOf===snapshot.asOf) ? snapshot : null;
}
const restored = new WeakSet();
function restoreObservations(db) {
  if (restored.has(db)) return;
  q.init(db);
  db.exec('CREATE TABLE IF NOT EXISTS shuqi_popularity_imports (board TEXT,id TEXT,at TEXT,PRIMARY KEY(board,id))');
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const mark = db.prepare('INSERT OR REPLACE INTO shuqi_popularity_imports VALUES(?,?,?)');
  db.exec('SAVEPOINT shuqi_named_history');
  try {
    for (const [table, timestamp, check] of [
      ['shuqi_popularity_boards','at',valid], ['shuqi_boards','observed',q.valid],
      ['shuqi_subscribe_boards','observed',require('./shuqi-subscribe.cjs').valid]
    ]) {
      if (!has.get(table)) continue;
      const prior = db.prepare(`SELECT b.id,b.payload,b.${timestamp} AS at FROM ${table} b WHERE NOT EXISTS
        (SELECT 1 FROM shuqi_popularity_imports m WHERE m.board=? AND m.id=b.id AND m.at=b.${timestamp})`).all(table);
      for (const row of prior) {
        let snapshot;
        try {snapshot=JSON.parse(row.payload);} catch {continue;}
        if (!check(snapshot) || snapshot.stale || snapshot.error) continue;
        for (const b of snapshot.items) q.recordPopularity(db,b.id,snapshot.asOf,b);
        mark.run(table,row.id,row.at);
      }
    }
    db.exec('RELEASE shuqi_named_history');
    restored.add(db);
  } catch (error) {
    db.exec('ROLLBACK TO shuqi_named_history; RELEASE shuqi_named_history');
    throw error;
  }
}
function history(db, book, end, days, pinned) {
  if (![7,14,30,90].includes(days) || !q.validDay(end)) throw Error('书旗观测日期范围无效。');
  init(db);
  const first=offset(end,-days);
  const records=new Map();
  for (const {payload} of db.prepare('SELECT payload FROM shuqi_popularity_boards WHERE day BETWEEN ? AND ? ORDER BY at').all(first,end)) {
    const s=JSON.parse(payload);
    if (valid(s)) records.set(s.asOf,s);
  }
  if (pinned) records.set(end,pinned);
  restoreObservations(db);
  const identity = (pinned || records.get(end))?.items.find(b=>b.id===book) ||
    [...records.values()].reverse().map(s=>s.items.find(b=>b.id===book)).find(Boolean);
  const lastAt=pinned?.items.find(b=>b.id===book)?.popularityObservedAt || pinned?.fetchedAt || end+'T15:59:59.999Z';
  const observations=require('./shuqi-history.cjs');
  const cover=q.coverUrl(book);
  const samples=identity ? db.prepare(`SELECT day,at,value,url FROM shuqi_book_popularity
    WHERE book=? AND title=? AND author=? AND day BETWEEN ? AND ? AND at<=? ORDER BY at`)
    .all(book,identity.title,identity.author,first,end,lastAt)
    .filter(p=>{
      if(isPackagedObservation('shuqi',book,p.at,p.value) || q.day(p.at)!==p.day || !Number.isSafeInteger(p.value) || p.value<0)return false;
      if(p.url===cover)return true;
      const source=observations.sourceInfo(p.url);
      return source?.original===cover && source.capture===p.at;
    }) : [];
  const daily=new Map(samples.map(p=>[p.day,p]));
  const point=date=>{
    const s=records.get(date), b=s?.items.find(row=>row.id===book && row.title===identity?.title && row.author===identity?.author);
    const observed=daily.get(date);
    const measure=b && (!observed || b.popularityObservedAt>=observed.at) ?
      {at:b.popularityObservedAt,url:b.popularitySourceUrl,value:b.popularity} : observed;
    return {day:date,state:b?'ranked':s?'outside':'missing',rank:b?.rank??null,observedAt:s?.fetchedAt??null,
      sourceUrl:b?.sourceUrl || s?.sourceUrl || null,popularity:measure?.value??null,
      metricSourceName:measure?(measure.url===cover?'书旗作品页':'书旗作品页存档'):null,metricSourceUrl:measure?.url??null,metricObservedAt:measure?.at??null,
      popularitySourceUrl:measure?.url??null,popularityObservedAt:measure?.at??null};
  };
  const previous=point(first);
  const points=require('./bookstore-board-days.cjs').dailyChanges(Array.from({length:days},(_,i)=>point(offset(first,i+1))),previous,'popularity');
  const intraday=samples.filter(p=>p.day===end).map(({at,value,url})=>({at,value,url}));
  const today=points.at(-1);
  if(today.popularity!=null && !intraday.some(p=>p.at===today.popularityObservedAt))intraday.push({at:today.popularityObservedAt,value:today.popularity,url:today.popularitySourceUrl});
  return observations.subscriptionReadership(db,{bookId:book,end,days,identity:identity?{title:identity.title,author:identity.author}:null,
    boardKind:'popularity',channel:'all',trendMetric:'popularity',points,previous,publications:[],
    intraday:{bookId:book,day:end,popularity:intraday},
    trendSourceUrl:SOURCE,ranked:points.filter(p=>p.rank!=null).length,observed:points.filter(p=>p.observedAt).length},identity,lastAt);
}

function supplementHistory(db,local,remote,pinned) {
  const book=pinned?.items.find(b=>b.id===local?.bookId);
  if(!book || !remote || remote.boardKind!=='popularity' || remote.bookId!==book.id || remote.days!==local.days ||
    remote.end!==local.end || remote.identity?.title!==book.title || remote.identity?.author!==book.author ||
    !Array.isArray(remote.points) || remote.points.length!==local.days ||
    !remote.points.every((p,i)=>p?.day===offset(local.end,i+1-local.days)))return local;
  const observations=require('./shuqi-history.cjs'),cover=q.coverUrl(book.id);
  const first=local.previous.day;
  function eligible(day,at,value,url){
    if(!Number.isSafeInteger(value) || value<0 || !q.validDay(day) || day<first || day>=local.end ||
      !Number.isFinite(Date.parse(at)) || q.day(at)!==day)return false;
    const source=observations.sourceInfo(url);
    return url===cover || source?.original===cover && source.capture===at;
  }
  db.exec('SAVEPOINT shuqi_public_backfill');
  try {
    for(const p of [remote.previous,...remote.points].filter(Boolean)){
      const at=p.popularityObservedAt,url=p.popularitySourceUrl,value=p.popularity;
      if(!eligible(p.day,at,value,url) || isPackagedObservation('shuqi',book.id,at,value))continue;
      if(url===cover)q.recordPopularity(db,book.id,p.day,{...book,popularity:value,popularitySourceUrl:url,popularityObservedAt:at});
      else observations.rememberArchivePopularity(db,book,p.day,at,url,value);
    }
    for(const group of Array.isArray(remote.readerIntradayDays)?remote.readerIntradayDays:[]){
      if(!q.validDay(group?.day) || group.day<first || group.day>=local.end || !Array.isArray(group.readers))continue;
      for(const p of group.readers)if(Number.isFinite(Date.parse(p?.at)) && q.day(p.at)===group.day)
        observations.rememberReadership(db,book,p,true);
    }
    db.exec('RELEASE shuqi_public_backfill');
  }catch(error){db.exec('ROLLBACK TO shuqi_public_backfill; RELEASE shuqi_public_backfill');throw error;}
  return {...local,...history(db,book.id,local.end,local.days,pinned),publications:local.publications};
}
function remember(db, s) {
  if (!valid(s) || s.stale || s.error) return;
  init(db);
  require('./bookstore-board-days.cjs').remember(db,s);
  db.prepare('INSERT INTO shuqi_popularity_boards VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload WHERE excluded.at>=shuqi_popularity_boards.at')
    .run(s.id,s.asOf,s.fetchedAt,JSON.stringify(s));
  for (const row of s.items) {
    q.recordPopularity(db, row.id, s.asOf, row);
    if (row.readers != null) require('./shuqi-history.cjs').rememberReadership(db, row, {
      at: row.readerObservedAt, value: row.readers, url: row.readerSourceUrl
    });
  }
}

module.exports = { SCHEMA, ID, NAME, SOURCE, SOURCE_FEMALE, MAX_ITEMS, pageUrl, boardRows, collect, valid, remember, selected, history, supplementHistory };
