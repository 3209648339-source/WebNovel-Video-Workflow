'use strict';
const q = require('./shuqi-ranking.cjs');
const {pageState, shuqiMetric} = require('./qidian-readership.cjs');

const archivedTop = require('./shuqi-rank-archive.json');
const readerCaptures = require('./shuqi-reader-archive.json');
const homepageHosts = new Set(['www.shuqi.com','shuqi.com','ognv.shuqi.com','www.aliwx.com.cn','aliwx.com.cn']);
const seededHomepages = new Map(readerCaptures.map(c => [c.source, c]));
const archiveHost = 'https://web.archive.org';
const maxRank = 50;
const lists = [q.ORIGIN + '/rank', q.SOURCE, ...Array.from({length: 5}, (_, i) => q.pageUrl(i + 1))];
const sessions = new WeakMap();
const subscriptionTables = new WeakSet();
const readingTables = new WeakSet();

function init(db) {
  if (sessions.has(db)) return sessions.get(db);
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_history_evidence (
    book TEXT NOT NULL, day TEXT NOT NULL, field TEXT NOT NULL, stamp TEXT NOT NULL, source TEXT NOT NULL,
    value INTEGER, words INTEGER, PRIMARY KEY(book,day,field))`);
  const state = {index: new Map(), replay: new Map()};
  sessions.set(db, state);
  return state;
}

function canonical(raw) {
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port || u.hash) return null;
    if (homepageHosts.has(u.hostname) && u.pathname === '/' && !u.search) return 'https://' + u.hostname + '/';
    if (u.hostname === 't.shuqi.com' && !u.search) {
      const book = /^\/(?:book|cover)\/([1-9]\d{3,14})(?:\.html|\/)?$/.exec(u.pathname) ||
        /^\/v2\/query\/([1-9]\d{3,14})\/[1-9]\d{0,14}(?:\.html)?\/?$/.exec(u.pathname);
      if (book) return q.coverUrl(book[1]);
    }
    if (!homepageHosts.has(u.hostname)) return null;
    if (u.pathname === '/rank' && !u.search) return lists[0];
    if (u.pathname !== '/ranklist') return null;
    const board=u.searchParams.get('rank');
    if(['allOrder','boyOrder','girlOrder'].includes(board)){
      const page=u.searchParams.get('page');
      if(u.searchParams.size===1 || u.searchParams.size===2 && /^[1-5]$/.test(page))
        return q.ORIGIN+'/ranklist?rank='+board+(page?'&page='+page:'');
      return null;
    }
    if(board!=='allClick')return null;
    if (u.searchParams.size === 1) return q.SOURCE;
    const page = u.searchParams.get('page');
    return u.searchParams.size === 2 && /^[1-5]$/.test(page) ? q.pageUrl(Number(page)) : null;
  } catch { return null; }
}

function captureDate(stamp) {
  const parts = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(stamp);
  if (!parts) return null;
  const [,y,m,d,h,min,s] = parts, iso = y+'-'+m+'-'+d+'T'+h+':'+min+':'+s+'.000Z';
  return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString() === iso ? iso : null;
}

const crawlIndex = 'https://index.commoncrawl.org';
function sourceInfo(url) {
  if (typeof url !== 'string') return null;
  const wayback = /^https:\/\/web\.archive\.org\/web\/(\d{14})\/(https?:\/\/.+)$/.exec(url);
  const crawl = /^https:\/\/index\.commoncrawl\.org\/(CC-MAIN-20\d\d-(?:0[1-9]|[1-4]\d|5[0-3]))\/(\d{14})id_\/(https?:\/\/.+)$/.exec(url);
  const stamp = wayback?.[1] || crawl?.[2];
  const original = canonical(wayback?.[2] || crawl?.[3] || url);
  const capture = stamp ? captureDate(stamp) : null;
  if (!original || (stamp && !capture)) return null;
  return {original, capture, ...(crawl ? {collection:crawl[1]} : {})};
}

function isHomepage(original) {
  return original.endsWith('/') && homepageHosts.has(new URL(original).hostname);
}

// The publisher renders the same book ID, author and readingNum together on its storefront.
// Rank, popularity and positions in a recommendation carousel carry different meanings.
function homepageReadings(html, at) {
  const state = pageState(html);
  if (state?.aliasName !== 'pc-web-bookstore' || state.biz !== 'pc' || !Array.isArray(state.modulesInfos) ||
      !Number.isSafeInteger(state.timestamp) || state.timestamp < 1 || state.timestamp > 4102444800 ||
      q.day(state.timestamp * 1000) !== q.day(at)) throw Error('书旗首页存档的页面或数据日期不符。');
  const linked = new Set(Array.from(html.matchAll(/\bhref=["']\/book\/([1-9]\d{3,14})\.html["']/g), m => m[1]));
  const books = new Map(), conflicted = new Set();
  for (const section of state.modulesInfos) {
    if (!Array.isArray(section?.data?.books)) continue;
    for (const row of section.data.books) {
      const id = String(row?.bookId);
      const title = typeof row?.bookName === 'string' && row.bookName.trim();
      const author = typeof row?.authorName === 'string' && row.authorName.trim();
      if (!linked.has(id) || !title || !author || !Number.isSafeInteger(row.readingNum) || row.readingNum < 0) continue;
      const prior = books.get(id);
      if (prior && (prior.title !== title || prior.author !== author || prior.readers !== row.readingNum)) conflicted.add(id);
      books.set(id,{id,title,author,readers:row.readingNum});
    }
  }
  for (const id of conflicted) books.delete(id);
  return books;
}

function put(db, id, day, field, stamp, source, value, words = null, editionId = null) {
  const info = sourceInfo(source);
  if (!q.digits(id) || !q.validDay(day) || !info || !Number.isFinite(Date.parse(stamp)) ||
      q.day(stamp) !== day || (info.capture && Date.parse(info.capture) !== Date.parse(stamp))) return;
  if (field === 'readers') {
    if (!Number.isSafeInteger(value) || value < 0) return;
    if (info.original !== q.coverUrl(id)) {
      if (!info.capture || !isHomepage(info.original) || editionId !== id) return;
      const known = seededHomepages.get(source);
      if (known && known.readers[id] !== value) return;
      words = null;
    }
  } else if (field === 'popularity') {
    if (!Number.isSafeInteger(value) || value < 0 || info.original !== q.coverUrl(id)) return;
    words = null;
  } else {
    if (field !== 'rank' || !lists.includes(info.original)) return;
    // Only a complete observed board can establish that a book was outside the top fifty.
    if (value == null && (info.capture || info.original !== q.SOURCE)) return;
    if (value != null && (!Number.isInteger(value) || value < 1 || value > maxRank)) return;
    if (value != null && info.original !== q.SOURCE && info.original !== q.pageUrl(Math.ceil(value / 10)) &&
        !(info.original === lists[0] && value <= 10)) return;
    if (info.capture && info.original === q.SOURCE && value > 10) return;
  }
  const at = new Date(stamp).toISOString();
  init(db);
  db.prepare(`INSERT INTO shuqi_history_evidence VALUES(?,?,?,?,?,?,?) ON CONFLICT(book,day,field)
    DO UPDATE SET stamp=excluded.stamp, source=excluded.source, value=excluded.value,
      words=COALESCE(excluded.words,shuqi_history_evidence.words)
    WHERE excluded.stamp>shuqi_history_evidence.stamp OR (excluded.stamp=shuqi_history_evidence.stamp AND
      (excluded.field='readers' OR shuqi_history_evidence.value IS NULL OR excluded.value<shuqi_history_evidence.value))`)
    .run(id,day,field,at,source,value,Number.isSafeInteger(words) && words > 0 ? words : null);
}

function remember(db, h, id, end, days, channel, reference) {
  if (h?.bookId !== id || h.end !== end || h.days !== days || ![7,14,30,90].includes(days) ||
      (channel ? h.channel!==channel || h.boardKind!=='subscribe' : h.channel!=null || h.boardKind==='subscribe') ||
      !q.validDay(end) || !Array.isArray(h.points) || h.points.length !== days ||
      !h.points.every((p,i) => p?.day === q.offset(end, i+1-days))) return false;
  const points = h.previous?.day === q.offset(end,-days) ? [h.previous,...h.points] : h.points;
  init(db);
  q.init(db);
  db.exec('SAVEPOINT shuqi_received_history');
  try {
    const saveRank=channel && subscriptionRankWriter(db,id,channel);
    const readingBook=channel==='all' && readingIdentity(reference,id)?reference:null;
    for (const p of points) {
      if ((p.state === 'ranked' && p.rank != null) || (p.state === 'outside' && p.rank == null)) {
        if(saveRank)saveRank(p);
        else put(db,id,p.day,'rank',p.observedAt,p.sourceUrl,p.rank ?? null);
      }
      if (!channel && p.readers != null) put(db,id,p.day,'readers',p.metricObservedAt,p.metricSourceUrl,p.readers,p.wordsEstimated ? null : p.words,p.metricEditionId);
      if (readingBook && p.metricEditionId===id && Number.isFinite(Date.parse(p.metricObservedAt)) && q.day(p.metricObservedAt)===p.day)
        rememberReadership(db,readingBook,{at:p.metricObservedAt,value:p.readers,url:p.metricSourceUrl});
      if (p.popularity != null) put(db,id,p.day,'popularity',p.popularityObservedAt,p.popularitySourceUrl,p.popularity);
    }
    for(const daysAgo of [7,30]){
      const p=h.readerBaselines?.[daysAgo];
      if(!channel && p?.day===q.offset(end,-daysAgo) && p.readers!=null)
        put(db,id,p.day,'readers',p.metricObservedAt,p.metricSourceUrl,p.readers,null,p.metricEditionId);
    }
    const series=h.intraday;
    q.importIntraday(db,id,end,channel && series ? {bookId:series.bookId,day:series.day,popularity:series.popularity} : series);
    if(channel && series?.bookId===id && series.day===end)
      require('./shuqi-subscribe.cjs').importRankIntraday(db,id,channel,end,series.rank);
    if(readingBook && Array.isArray(h.readerIntradayDays) && h.readerIntradayDays.length<=days){
      for(const group of h.readerIntradayDays){
        if(!q.validDay(group?.day) || group.day<=q.offset(end,-days) || group.day>end ||
          !Array.isArray(group.readers) || group.readers.length>1440)continue;
        for(const point of group.readers){
          if(Number.isFinite(Date.parse(point?.at)) && q.day(point.at)===group.day)rememberReadership(db,readingBook,point);
        }
      }
    }
    db.exec('RELEASE shuqi_received_history');
  } catch (e) { db.exec('ROLLBACK TO shuqi_received_history; RELEASE shuqi_received_history'); throw e; }
  return true;
}

function read(db, id, end, days, snapshot, channel) {
  if (channel) return subscriptionHistory(db,id,end,days,channel,snapshot);
  const h = q.history(db, id, end, days, snapshot);
  init(db);
  const points = new Map([h.previous,...h.points].map(p => [p.day,p]));
  const rows = db.prepare('SELECT * FROM shuqi_history_evidence WHERE book=? AND day BETWEEN ? AND ?')
    .all(id,h.previous.day,end);
  for (const capture of readerCaptures) {
    const value = capture.readers[id];
    if (value == null) continue;
    const at = sourceInfo(capture.source).capture, day = q.day(at);
    if (points.has(day)) rows.push({day,field:'readers',stamp:at,source:capture.source,value});
  }
  const edition=archivedTop.top.find(b=>b.id===id);
  if(edition){
    const archivedAt=sourceInfo(archivedTop.source).capture, date=q.day(archivedAt);
    if(points.has(date))rows.push({day:date,field:'rank',stamp:archivedAt,source:archivedTop.source,value:edition.rank});
  }
  // The cross-store checker also retains first-party Shuqi observations, keyed by the original edition.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qidian_reader_days'").get()) {
    const prior = db.prepare("SELECT day,observed,payload FROM qidian_reader_days WHERE provider='书旗' AND metric='正在阅读' AND day BETWEEN ? AND ?").all(h.previous.day,end);
    for (const row of prior) {
      let m;
      try { m = JSON.parse(row.payload); } catch { continue; }
      if (m?.editionId === id && m.provider === '书旗' && m.label === '正在阅读' && m.sourceUrl === q.coverUrl(id) &&
          m.editionUrl === m.sourceUrl && m.observedAt === row.observed && m.day === row.day &&
          Number.isFinite(Date.parse(row.observed)) && q.day(row.observed) === row.day && !m.stale && Number.isSafeInteger(m.count) && m.count >= 0)
        rows.push({day:row.day,field:'readers',stamp:row.observed,source:m.sourceUrl,value:m.count});
    }
  }
  for (const r of rows) {
    const p = points.get(r.day), info = sourceInfo(r.source), archived = info?.capture;
    if (r.field === 'rank') {
      if (snapshot?.asOf === r.day && p.state !== 'missing') continue;
      if (p.state !== 'missing' && p.observedAt >= r.stamp) continue;
      Object.assign(p,{state:r.value == null ? 'outside' : 'ranked',rank:r.value,observedAt:r.stamp,sourceUrl:r.source,
        rankSourceName:archived ? '书旗点击榜网页存档' : q.NAME});
    } else if (r.field === 'popularity') {
      if (p.popularity!=null && p.popularityObservedAt>=r.stamp) continue;
      Object.assign(p,{popularity:r.value,popularityObservedAt:r.stamp,popularitySourceUrl:r.source});
    } else {
      if (p.readers != null && p.metricObservedAt >= r.stamp) continue;
      const home = archived && isHomepage(info.original);
      const name = home ? (info.original.includes('aliwx.com.cn') ? '阿里文学官网首页存档' : '书旗官网首页存档') :
        archived ? '书旗作品页存档' : '书旗作品页';
      Object.assign(p,{readers:r.value,metricObservedAt:r.stamp,metricSourceUrl:r.source,
        metricEditionId:id,metricSourceName:name+' · 正在阅读'});
      if (r.words != null) p.words = r.words;
    }
  }
  h.ranked = h.points.filter(p => p.rank != null).length;
  h.observed = h.points.filter(p => p.state !== 'missing' || p.readers != null || p.popularity != null).length;
  return h;
}

function subscriptionRankCoverage(points){
  const ranks=points.filter(point=>point.state==='ranked' && point.sourceUrl && point.observedAt)
    .map(({day,rank,observedAt,sourceUrl})=>({day,rank,observedAt,sourceUrl}));
  const milestones=[30,10,3,1].flatMap(limit=>{
    const visits=ranks.filter(point=>point.rank<=limit);
    return visits.length?[{limit,days:visits.length,first:visits[0]}]:[];
  });
  return {days:points.length,observedDays:points.filter(point=>point.state!=='missing').length,rankedDays:ranks.length,
    first:ranks[0] || null,last:ranks.at(-1) || null,
    best:ranks.reduce((best,point)=>!best || point.rank<best.rank?point:best,null),milestones};
}

function readingIdentity(book,id){
  return q.digits(id) && (book?.bookId || book?.id)===id &&
    typeof book.title==='string' && book.title.length>0 && typeof book.author==='string' && book.author.length>0 &&
    !['delisted','identity-mismatch'].includes(book.profileStatus || book.metricState);
}

function readerEvidence(id,point,homepageVerified=false){
  if(!point || !Number.isSafeInteger(point.value) || point.value<0 || !Number.isFinite(Date.parse(point.at)))return null;
  const info=sourceInfo(point.url),at=new Date(point.at).toISOString();
  if(!info || info.capture && Date.parse(info.capture)!==Date.parse(at))return null;
  if(info.original!==q.coverUrl(id)){
    if(!homepageVerified || !info.capture || !isHomepage(info.original))return null;
  }else if(!info.capture && point.url!==q.coverUrl(id))return null;
  return {at,value:point.value,url:point.url};
}

function initReadership(db){
  if(readingTables.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_verified_readership (
    book TEXT NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,day TEXT NOT NULL,minute TEXT NOT NULL,
    at TEXT NOT NULL,value INTEGER NOT NULL,source TEXT NOT NULL, PRIMARY KEY(book,title,author,day,minute));`);
  readingTables.add(db);
}

function rememberReadership(db,book,point,homepageVerified=false){
  const id=book?.bookId || book?.id;
  if(!readingIdentity(book,id))return;
  const observation=readerEvidence(id,point,homepageVerified);
  if(!observation)return;
  const {at,value,url}=observation,day=q.day(at);
  initReadership(db);
  db.prepare(`INSERT INTO shuqi_verified_readership VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(book,title,author,day,minute) DO UPDATE SET at=excluded.at,value=excluded.value,source=excluded.source
    WHERE excluded.at>shuqi_verified_readership.at`).run(id,book.title,book.author,day,at.slice(0,16),at,value,url);
}

function rememberArchivePopularity(db,book,date,at,url,value){
  const id=book?.bookId || book?.id,info=sourceInfo(url);
  if(!readingIdentity(book,id) || !q.validDay(date) || !Number.isFinite(Date.parse(at)) || q.day(at)!==date ||
    info?.original!==q.coverUrl(id) || info.capture!==at || !Number.isSafeInteger(value) || value<0)return;
  q.init(db);
  db.prepare(`INSERT INTO shuqi_book_popularity VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(book,title,author,day,minute)
    DO UPDATE SET at=excluded.at,value=excluded.value,url=excluded.url WHERE excluded.at>shuqi_book_popularity.at`)
    .run(id,book.title,book.author,date,at.slice(0,16),at,value,url);
}

function subscriptionReadership(db,history,book,latestAt){
  const id=history.bookId;
  if(history.channel!=='all' || !readingIdentity(book,id))return history;
  initSubscription(db);
  if(db.prepare('SELECT conflicted FROM shuqi_subscribe_identity WHERE book=? AND channel=?').get(id,history.channel)?.conflicted===1)return history;
  const from=history.previous.day,end=history.end,byMinute=new Map();
  function take(raw,homepageVerified=false){
    const point=readerEvidence(id,raw,homepageVerified);
    if(!point)return;
    const date=q.day(point.at),key=point.at.slice(0,16);
    if(date<from || date>end || latestAt && date===end && point.at>latestAt)return;
    if(!byMinute.has(key) || byMinute.get(key).at<point.at)byMinute.set(key,point);
  }
  initReadership(db);
  for(const row of db.prepare(`SELECT at,value,source AS url FROM shuqi_verified_readership
    WHERE book=? AND title=? AND author=? AND day BETWEEN ? AND ?`).all(id,book.title,book.author,from,end))take(row,true);
  // Older workspaces saved dated archive receipts by the publisher's edition ID.
  // Only restore actual persisted receipts with their matching replay timestamp.
  init(db);
  const otherEdition=db.prepare(`SELECT 1 FROM shuqi_verified_readership
    WHERE book=? AND (title<>? OR author<>?) LIMIT 1`).get(id,book.title,book.author);
  if(!otherEdition){
    for(const row of db.prepare(`SELECT day,stamp AS at,value,source AS url FROM shuqi_history_evidence
      WHERE book=? AND field='readers' AND day BETWEEN ? AND ?`).all(id,from,end)){
      const source=sourceInfo(row.url);
      if(source?.capture===row.at && q.day(row.at)===row.day)take(row,true);
    }
  }
  // Older installations retain the H5 title, author, time and source in click snapshots.
  // The click rank itself never enters this series or the subscription history.
  q.init(db);
  const old=db.prepare(`SELECT payload FROM shuqi_boards WHERE day BETWEEN ? AND ? AND json_valid(payload)
    AND EXISTS(SELECT 1 FROM json_each(payload,'$.items') AS item WHERE json_extract(item.value,'$.id')=?
      AND json_extract(item.value,'$.readers') IS NOT NULL)`).all(from,end,id);
  for(const row of old){
    const snapshot=JSON.parse(row.payload);
    if(!q.valid(snapshot))continue;
    const previous=snapshot.items.find(v=>v.id===id && v.title===book.title && v.author===book.author && !v.currentTitle);
    if(previous && Date.parse(previous.readerObservedAt)<=Date.parse(snapshot.fetchedAt))
      take({at:previous.readerObservedAt,value:previous.readers,url:previous.readerSourceUrl});
  }
  const byDay=new Map();
  for(const point of [...byMinute.values()].sort((a,b)=>a.at.localeCompare(b.at))){
    const day=q.day(point.at);
    if(!byDay.has(day))byDay.set(day,[]);
    byDay.get(day).push(point);
  }
  function readingOn(point){
    const reading=byDay.get(point.day)?.at(-1);
    if(history.boardKind==='popularity')return reading?{...point,readers:reading.value,readerObservedAt:reading.at,readerSourceUrl:reading.url}:point;
    return reading?{...point,readers:reading.value,metricObservedAt:reading.at,metricSourceUrl:reading.url,
      metricEditionId:id,metricSourceName:(reading.url===q.coverUrl(id)?'书旗作品页':isHomepage(sourceInfo(reading.url).original)?'书旗首页存档':'书旗作品页存档')+' · 正在阅读'}:point;
  }
  const points=history.points.map(readingOn);
  return {...history,points,previous:readingOn(history.previous),intraday:{...history.intraday,readers:byDay.get(end) || []},
    observed:points.filter(p=>p.state!=='missing' || p.popularity!=null || p.readers!=null).length,
    readerIntradayDays:[...byDay].filter(([day])=>day>from).map(([day,readers])=>({day,readers}))};
}

function subscriptionHistory(db,id,end,days,channel,snapshot) {
  const source=require('./shuqi-subscribe.cjs');
  if(!q.validDay(end) || ![7,14,30,90].includes(days) || !Object.hasOwn(source.BOARDS,channel))throw Error('书旗订阅榜观测范围无效。');
  const from=q.offset(end,-days);
  initSubscription(db);
  const blocked=db.prepare('SELECT conflicted FROM shuqi_subscribe_identity WHERE book=? AND channel=?').get(id,channel)?.conflicted===1;
  const popularities=blocked?new Map():q.popularityHistory(db,id,from,end);
  init(db);
  const archives=blocked?[]:db.prepare(`SELECT * FROM shuqi_history_evidence WHERE book=? AND field='popularity' AND day BETWEEN ? AND ?`)
    .all(id,from,end);
  for(const row of archives){
    if((popularities.get(row.day)?.popularityObservedAt || '')<row.stamp){
      popularities.set(row.day,{popularity:row.value,popularityObservedAt:row.stamp,popularitySourceUrl:row.source});
    }
  }
  const receipts=new Map(db.prepare(`SELECT * FROM shuqi_subscribe_history_rank
    WHERE book=? AND channel=? AND day BETWEEN ? AND ?`).all(id,channel,from,end).map(row=>[row.day,row]));
  const collectedRanks=source.dailyRanks(db,id,channel,from,end);
  const point=date=>{
    const board=snapshot?.asOf===date ? snapshot : source.selected(db,{channel,asOf:date});
    const book=board?.items.find(row=>row.id===id);
    const receipt=receipts.get(date);
    const historic=board || receipt ? null : collectedRanks.get(date);
    const fromReceipt=receipt && snapshot?.asOf!==date && (!board || board.fetchedAt<receipt.stamp);
    const rank=fromReceipt ? receipt.rank : book?.rank ?? historic?.rank ?? null;
    const verified=fromReceipt || Boolean(board || historic);
    return {day:date,rank,state:rank!=null?'ranked':verified?'outside':'missing',
      observedAt:fromReceipt?receipt.stamp:book?.rankObservedAt || board?.fetchedAt || historic?.observedAt || null,
      sourceUrl:fromReceipt?receipt.source:book?.sourceUrl || board?.sourceUrl || historic?.sourceUrl || null,
      rankSourceName:verified ? source.BOARDS[channel].name : null,...popularities.get(date)};
  };
  const points=Array.from({length:days},(_,i)=>point(q.offset(from,i+1)));
  const popularity=blocked?[]:q.popularityIntraday(db,id,end);
  const rank=source.rankIntraday(db,id,channel,end);
  const observedValues=key=>points.filter(p=>p[key]!=null).map(p=>p[key]);
  const counts=observedValues('popularity'),ranks=observedValues('rank');
  const trendMetric=counts.length && (new Set(counts).size>1 || new Set(ranks).size<=1 && counts.length>=ranks.length)?'popularity':'rank';
  return {bookId:id,end,days,points,previous:point(from),boardKind:'subscribe',channel,
    trendMetric,
    intraday:{bookId:id,day:end,popularity,rank},rankCoverage:subscriptionRankCoverage(points),
    ranked:points.filter(p=>p.rank!=null).length,observed:points.filter(p=>p.state!=='missing' || p.popularity!=null).length};
}

function initSubscription(db) {
  if(subscriptionTables.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_subscribe_history_rank (
    book TEXT NOT NULL, channel TEXT NOT NULL, day TEXT NOT NULL, rank INTEGER, stamp TEXT NOT NULL,
    source TEXT NOT NULL, PRIMARY KEY(book,channel,day));
    CREATE TABLE IF NOT EXISTS shuqi_subscribe_identity (
      book TEXT NOT NULL, channel TEXT NOT NULL, conflicted INTEGER NOT NULL, observed INTEGER NOT NULL,
      PRIMARY KEY(book,channel))`);
  subscriptionTables.add(db);
}

function recordSubscriptionIdentity(db,id,channel,conflicted,observed){
  initSubscription(db);
  db.prepare(`INSERT INTO shuqi_subscribe_identity VALUES(?,?,?,?) ON CONFLICT(book,channel) DO UPDATE SET
    conflicted=excluded.conflicted,observed=excluded.observed WHERE excluded.observed>=shuqi_subscribe_identity.observed`)
    .run(id,channel,conflicted?1:0,observed);
}

function archivedRankSource(channel,url,rank,at){
  const source=require('./shuqi-subscribe.cjs'),info=sourceInfo(url);
  return info?.capture && Date.parse(info.capture)===Date.parse(at) && Number.isInteger(rank) && rank>=1 &&
    (rank<=10 && (info.original===lists[0] || info.original===source.sourceUrl(channel)) ||
      source.validRankSource(channel,info.original,rank));
}
function subscriptionRankWriter(db,id,channel) {
  const source=require('./shuqi-subscribe.cjs');
  initSubscription(db);
  const persist=db.prepare(`INSERT INTO shuqi_subscribe_history_rank VALUES(?,?,?,?,?,?)
    ON CONFLICT(book,channel,day) DO UPDATE SET rank=excluded.rank,stamp=excluded.stamp,source=excluded.source
    WHERE excluded.stamp>=shuqi_subscribe_history_rank.stamp`);
  return p=>{
    const validSource=p.rank==null?p.sourceUrl===source.sourceUrl(channel):source.validRankSource(channel,p.sourceUrl,p.rank);
    if(!Number.isFinite(Date.parse(p.observedAt)) || q.day(p.observedAt)!==p.day ||
      !(validSource || archivedRankSource(channel,p.sourceUrl,p.rank,p.observedAt)))return;
    persist.run(id,channel,p.day,p.rank ?? null,new Date(p.observedAt).toISOString(),p.sourceUrl);
  };
}

function withReaderBaselines(db, history, snapshot, available) {
  if(history.channel)return history;
  const month = available || (history.days >= 30 ? history : read(db,history.bookId,history.end,30,snapshot));
  const byDay = new Map([month.previous,...month.points].map(p=>[p.day,p]));
  const current = byDay.get(history.end);
  const readerBaselines = {};
  const changes = {};
  for(const days of [7,30]){
    const p=byDay.get(q.offset(history.end,-days));
    if(p?.readers!=null)readerBaselines[days]={day:p.day,readers:p.readers,metricObservedAt:p.metricObservedAt,metricSourceUrl:p.metricSourceUrl,metricEditionId:history.bookId};
    changes['delta'+days]=current?.readers!=null && p?.readers!=null ? current.readers-p.readers : null;
  }
  return {...history,readerBaselines,...changes,intraday:q.intraday(db,history.bookId,history.end)};
}

function initialHistory(db, id, end, snapshot, channel, book=snapshot?.items?.find(row=>row.id===id)) {
  const all = subscriptionReadership(db,read(db,id,end,90,snapshot,channel),book);
  const metric=channel?all.trendMetric:'rank';
  const ranges=[7,14,30,90];
  const earliest=channel?all.points.findIndex(p=>p.rank!=null || p.popularity!=null || p.readers!=null):-1;
  const days = (earliest>=0 && ranges.find(range=>range>=all.days-earliest)) ||
    ranges.find(days => all.points.slice(-days).filter(point => point[metric] != null).length >= 2) ||
    (channel && ranges.find(days=>all.points.slice(-days).some(point=>point[metric]!=null))) || 7;
  const points = all.points.slice(-days);
  const history = {...all,days,points,previous:all.points.at(-days-1) || all.previous,
    ...(all.readerIntradayDays?{readerIntradayDays:all.readerIntradayDays.filter(p=>p.day>=points[0].day)}:{}),
    observed:points.filter(p => p.state !== 'missing' || p.readers != null || p.popularity != null).length,
    ranked:points.filter(p => p.rank != null).length};
  return withReaderBaselines(db,history,snapshot,all);
}

async function body(response, limit) {
  if (!response.ok) throw Error('书旗网页存档暂不可用');
  let size = 0;
  const chunks = [];
  for await (const c of response.body) {
    if ((size += c.length) > limit) throw Error('书旗网页存档超出大小限制');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function shared(cache, key, now, work, ttl) {
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.job;
  for (const [k,v] of cache) if (v.until <= now) cache.delete(k);
  const entry = {until: now+ttl};
  entry.job = work().catch(e => { entry.until = Math.min(entry.until,now+60000); throw e; });
  cache.set(key,entry);
  return entry.job;
}

async function fill(db, h, ref, fetcher = fetch, now = Date.now) {
  const state = init(db), points = [h.previous,...h.points], cutoff = q.offset(h.end,-90);
  const wanted = new Map(points.map(p => [p.day,p]));
  const targets = [],subscribe=h.boardKind!=='popularity' && h.channel && require('./shuqi-subscribe.cjs');
  const profileMetric=h.channel?'popularity':'readers';
  const subscriptionReaders=h.channel==='all' && readingIdentity(ref,h.bookId);
  const needsProfile=point=>point[profileMetric]==null || subscriptionReaders && point.readers==null;
  if (points.some(needsProfile) && ref?.title && ref.author) targets.push(q.coverUrl(h.bookId));
  if (!h.channel && points.some(p => p.state === 'missing')) targets.push(...lists);
  if(subscribe && points.some(p=>p.state==='missing'))
    targets.push(lists[0],subscribe.sourceUrl(h.channel),...Array.from({length:5},(_,i)=>subscribe.pageUrl(h.channel,i+1)));
  if ((!h.channel || subscriptionReaders) && points.some(p => p.readers == null)) targets.push(q.ORIGIN+'/','https://www.aliwx.com.cn/');
  const numeric = t => new Date(t).toISOString().replace(/\D/g,'').slice(0,14);
  const from = numeric(Date.parse(cutoff+'T00:00:00+08:00'));
  const to = numeric(Date.parse(h.end+'T23:59:59+08:00'));
  const limit = AbortSignal.timeout(6500);
  const waybackTargets=targets.map(target=>({target,search:target}));
  const cover=q.coverUrl(h.bookId);
  if(targets.includes(cover))waybackTargets.push({target:cover,search:'https://t.shuqi.com/v2/query/'+h.bookId+'/*'});
  let next = 0, completed = 0;
  function consume(target, at, source, html) {
    const date = q.day(at);
    if (isHomepage(target)) {
      const books = homepageReadings(html,at);
      for (const b of books.values()) {
        put(db,b.id,date,'readers',at,source,b.readers,null,b.id);
        rememberReadership(db,b,{at,value:b.readers,url:source},true);
      }
      return;
    }
    if (target === q.coverUrl(h.bookId)) {
      const m = shuqiMetric(html,ref,h.bookId,q.bookUrl(h.bookId),Date.parse(at));
      const state=pageState(html);
      const book=state.cover?.bookInfo?.data || state.h5book?.bookInfo?.data;
      const identity={id:h.bookId,title:ref.title,author:ref.author};
      const subscriptionEvidence=h.channel && require('./shuqi-subscribe.cjs').bookEvidence(html,identity,Date.parse(at));
      const popularity=h.channel?subscriptionEvidence?.popularity
        :q.popularityFromCover(book,identity,Date.parse(at));
      const archivedReader=subscriptionReaders && m && ['measured','unavailable'].includes(subscriptionEvidence?.metricState) && String(book?.shelfStatus)!=='0';
      if (popularity==null && !(m && !h.channel) && !archivedReader) throw Error('书旗存档作品或读数不符');
      if (!h.channel && m) put(db,h.bookId,date,'readers',at,source,m.count,book?.realTimeWordCount);
      if(archivedReader)rememberReadership(db,ref,{at,value:m.count,url:source});
      if (popularity!=null) {
        put(db,h.bookId,date,'popularity',at,source,popularity);
        rememberArchivePopularity(db,ref,date,at,source,popularity);
      }
      return;
    }
    // The landing page contains several independently numbered charts. Parse each labeled subscription section once.
    if(target===lists[0] || subscribe){
      const service=require('./shuqi-subscribe.cjs');
      for(const channel of Object.keys(service.BOARDS)){
        const landing=target===lists[0];
        if(!landing && target.split('&')[0]!==service.sourceUrl(channel))continue;
        let captured;
        try{captured=landing?service.landingRows(html,channel):service.rows(html,channel,Number(new URL(target).searchParams.get('page') || 1));}catch{continue;}
        const current=service.selected(db,{channel});
        for(const book of captured){
          if(!current?.items.some(b=>b.id===book.id && b.title===book.title && b.author===book.author))continue;
          subscriptionRankWriter(db,book.id,channel)({day:date,rank:book.rank,sourceUrl:source,observedAt:at});
        }
      }
      if(subscribe && target!==lists[0])return;
    }
    const books = target === lists[0] ? q.landing(html) : q.rows(html,target === q.SOURCE ? 1 : Number(target.slice(-1)));
    for (const book of books) put(db,book.id,date,'rank',at,source,book.rank);
  }
  async function processTarget({target,search}) {
    const captures = await shared(state.index,[search,from,to].join('|'),now(),async () => {
      const query = new URLSearchParams({url:search,from,to,output:'json',fl:'timestamp,original',filter:'statuscode:200'});
      const res = await fetcher(archiveHost+'/cdx/search/cdx?'+query,{signal:limit,redirect:'error'});
      const index = JSON.parse(await body(res,400000));
      if (!Array.isArray(index) || index.length && (index[0]?.[0] !== 'timestamp' || index[0]?.[1] !== 'original'))
        throw Error('书旗网页存档日期索引无效');
      return index.slice(1).filter(r => Array.isArray(r) && captureDate(r[0]) && canonical(r[1]) === target);
    },6*3600000);
    const metric = target === q.coverUrl(h.bookId) || isHomepage(target);
    let replayFailed = false;
    for (const [stamp,original] of [...captures].reverse()) {
      if (limit.aborted) throw Error('书旗网页存档读取超时');
      const at = captureDate(stamp), date = q.day(at), p = wanted.get(date);
      if (!p || (metric ? !needsProfile(p) : p.state !== 'missing')) continue;
      const source = archiveHost+'/web/'+stamp+'/'+original;
      await shared(state.replay,source,now(),async () => {
        const res = await fetcher(archiveHost+'/web/'+stamp+'id_/'+original,{signal:limit,redirect:'error'});
        if (Date.parse(res.headers.get('memento-datetime')) !== Date.parse(at)) throw Error('书旗网页存档回放日期不符');
        const html = await body(res,2500000);
        consume(target,at,source,html);
      },6*3600000).catch(() => { replayFailed = true; });
    }
    if (replayFailed) throw Error('部分书旗网页回放尚未核实');
  }
  async function worker() {
    while (next < waybackTargets.length && !limit.aborted) {
      const target = waybackTargets[next++];
      try { await processTarget(target); completed++; } catch { /* Retain independent observations if an archive is unavailable. */ }
    }
  }
  // Common Crawl exposes a CDX index and a timestamped, unmodified replay for each collection.
  // A timegate can recover a dated page even when the CDX list is temporarily unavailable.
  const crawl = readCrawl(state, targets, wanted, h, fetcher, now, consume);
  const raw = targets.length ? require('./shuqi-crawl-store.cjs').recover({targets,wanted,request:fetcher,canonical,
    captureDate,day:q.day,consume,cached:(key,work)=>shared(state.index,key,now(),work,6*3600000)}) : Promise.resolve('checked');
  const [, , crawlStatus, rawStatus]=await Promise.all([worker(),worker(),crawl,raw]);
  return completed === waybackTargets.length && (crawlStatus==='checked' || rawStatus==='checked') ? 'checked' :
    completed || crawlStatus!=='unavailable' || rawStatus!=='unavailable' ? 'partial' : 'unavailable';
}

async function readCrawl(state, targets, wanted, history, request, now, consume) {
  if (!targets.length) return 'checked';
  const signal=AbortSignal.timeout(11000);
  const requestPage = (url) => request(url,{signal,redirect:'manual'});
  const first=Date.parse(history.previous.day+'T00:00:00+08:00'), last=Date.parse(history.end+'T23:59:59+08:00');
  const stamp = t => new Date(t).toISOString().replace(/\D/g,'').slice(0,14);
  const source = (collection,time,target) => crawlIndex+'/'+collection+'/'+time+'id_/'+target;
  let collections;
  try {
    const all=await shared(state.index,'commoncrawl:collections',now(),async () => {
      const rows=JSON.parse(await body(await requestPage(crawlIndex+'/collinfo.json'),1000000));
      if (!Array.isArray(rows) || !rows.length) throw Error('网页存档目录未返回');
      const valid=rows.filter(c => /^CC-MAIN-20\d{2}-(?:0[1-9]|[1-4]\d|5[0-3])$/.test(c?.id) &&
        c['cdx-api']===crawlIndex+'/'+c.id+'-index' && c.timegate===crawlIndex+'/'+c.id+'/')
        .map(c=>({id:c.id,start:Date.parse(c.from+'Z'),end:Date.parse(c.to+'Z')}))
        .filter(c=>Number.isFinite(c.start) && Number.isFinite(c.end) && c.start<=c.end);
      if(!valid.length)throw Error('网页存档没有有效采集时段');
      return valid;
    },6*3600000);
    collections=all.filter(c=>c.end>=first && c.start<=last).slice(0,6);
  } catch { return 'unavailable'; }
  const tasks=targets.flatMap(target=>collections.map(c=>({c,target})));
  let checked=0, reached=0, index=0;
  async function lookup({c,target}) {
    const from=stamp(Math.max(c.start,first)), to=stamp(Math.min(c.end,last));
    const key=[c.id,target,from,to].join('|');
    const entries=await shared(state.index,key,now(),async () => {
      const query=new URLSearchParams({url:target,from,to,output:'json',filter:'status:200'});
      const r=await request(crawlIndex+'/'+c.id+'-index?'+query,{signal:AbortSignal.any([signal,AbortSignal.timeout(2600)]),redirect:'error'});
      if (r.status===404) {
        const msg=await body(new Response(r.body),4096);
        if (/No Captures found|No CDX Lines found/i.test(msg)) return [];
      }
      const text=await body(r,400000);
      return [...new Set(text.trim().split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l))
        .filter(row=>canonical(row.url)===target && captureDate(row.timestamp) && row.timestamp>=from && row.timestamp<=to && row.status==='200')
        .map(row=>row.timestamp))].sort().reverse();
    },6*3600000).catch(()=>null);
    const candidates=entries || [to];
    const dates=new Set();
    for(const time of candidates){
      if(signal.aborted)throw Error('存档超时');
      const date=q.day(captureDate(time));
      if(entries && (dates.has(date) || !wanted.has(date)))continue;
      if(entries)dates.add(date);
      const url=source(c.id,time,target);
      await shared(state.replay,url,now(),async () => {
        let res=await requestPage(url);
        let capture=sourceInfo(url);
        if([301,302,307,308].includes(res.status)){
          const location=res.headers.get('location');
          if(!location)throw Error('网页存档缺少原地址');
          const redirect=new URL(location,url).href;
          capture=sourceInfo(redirect);
          if(capture?.collection!==c.id || capture.original!==target ||
              entries && capture.capture!==captureDate(time))throw Error('网页存档日期或地址不符');
          res=await requestPage(redirect);
        }
        if(res.status===404 && !entries)return;
        const at=Date.parse(res.headers.get('memento-datetime'));
        if(!capture || !Number.isFinite(at) || at<c.start || at>c.end)
          throw Error('书旗网页存档日期不符');
        if(at<first || at>last || !wanted.has(q.day(at)))return;
        const exact=source(c.id,stamp(at),target);
        if(at!==Date.parse(capture.capture)){
          if(entries)throw Error('书旗网页回放不是索引记录的采集时刻');
          await res.body?.cancel();
          res=await requestPage(exact);
          if(Date.parse(res.headers.get('memento-datetime'))!==at)throw Error('无法复核书旗网页的原采集时间');
        }
        const html=await body(res,2500000);
        consume(target,new Date(at).toISOString(),exact,html);
      },6*3600000);
    }
    reached++;
    if(entries)checked++;
  }
  async function worker(){
    while(index<tasks.length && !signal.aborted){
      const task=tasks[index++];
      try{await lookup(task);}catch{ /* Other archives and targets retain their own evidence. */ }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  return checked===tasks.length?'checked':reached?'partial':'unavailable';
}

module.exports = {read, remember, fill, sourceInfo, withReaderBaselines, initialHistory, homepageReadings,
  recordSubscriptionIdentity,rememberReadership,rememberArchivePopularity,subscriptionReadership};
