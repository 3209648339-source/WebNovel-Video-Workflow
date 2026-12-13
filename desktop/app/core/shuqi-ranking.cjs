'use strict';
const {isPackagedObservation}=require('./bookstore-legacy-batches.cjs');
const {createHash}=require('node:crypto');
const {plain,day,offset,validDay}=require('./qimao-ranking.cjs');
const {shuqiMetric,pageState}=require('./qidian-readership.cjs');
const ORIGIN='https://www.shuqi.com';
const SOURCE=ORIGIN+'/ranklist?rank=allClick';
const NAME='书旗点击榜', METRIC='点击榜名次', SCHEMA='reignix.shuqi.click.v1', ID='shuqi-public';
const pageUrl=n=>SOURCE+'&page='+n;
const digits=id=>typeof id==='string' && /^[1-9]\d{3,14}$/.test(id);
const count=value=>Number.isSafeInteger(value) && value>=0;
function bookUrl(id){
  if(!digits(id))throw Error('书旗作品编号无效。');
  return ORIGIN+'/book/'+id+'.html';
}
const coverUrl=id=>{bookUrl(id);return 'https://t.shuqi.com/book/'+id;};
function authorUrl(href,author){
  try{
    const url=new URL(href,ORIGIN);
    const segment=/^\/author\/([^/]+)$/.exec(url.pathname)?.[1];
    const name=segment && decodeURIComponent(segment);
    if(url.origin!==ORIGIN || url.username || url.password || url.hash || !name || name.length>60 ||
        name!==name.trim() || /[\/\\\u0000-\u001f\u007f]/.test(name) || author!=null && name!==author ||
        !/^\?aid=[1-9]\d{0,14}$/.test(url.search))return null;
    return ORIGIN+'/author/'+encodeURIComponent(name)+url.search;
  }catch{return null;}
}
function popularityFromCover(info,book,at,{includeOffShelf=false}={}){
  if (String(info?.bookId)!==book.id || info.bookName?.trim()!==book.title || info.authorName?.trim()!==book.author ||
      /有声|漫画|改编/.test(info.className || '') || (!includeOffShelf && String(info.shelfStatus)==='0') || !count(info.popularity)) return null;
  if (info.serverTime!=null) {
    const time=Number(info.serverTime);
    if (!Number.isSafeInteger(time) || time<1 || time>4102444800 || day(time*1000)!==day(at)) return null;
  }
  return info.popularity;
}
function officialRankSummary(board){
  if(board?.scope!=='official-click' || ![METRIC,'正在阅读'].includes(board.metric) ||
      !Array.isArray(board.rows) || board.rows.length>50)return null;
  const ranks=new Set(), books=new Set(), rows=[];
  for(const row of board.rows){
    const rank=row?.sourceRank ?? (board.metric===METRIC ? row?.rank : null);
    const sourceUrl=row?.rankSourceUrl || (board.metric===METRIC ? row?.sourceUrl : null);
    const observedAt=row?.rankObservedAt || (board.metric===METRIC ? row?.observedAt : null);
    if(!digits(row?.id) || books.has(row.id) || !Number.isInteger(rank) || rank<1 || rank>50 ||
        ranks.has(rank) || sourceUrl!==pageUrl(Math.ceil(rank/10)) || !Number.isFinite(Date.parse(observedAt)) ||
        day(observedAt)!==board.asOf || row.url!==bookUrl(row.id))return null;
    books.add(row.id);ranks.add(rank);
    rows.push({id:row.id,title:row.title,author:row.author,url:row.url,rank,value:rank,sourceUrl,observedAt,
      sourceRank:rank,rankSourceUrl:sourceUrl,rankObservedAt:observedAt});
  }
  return {...board,metric:METRIC,orderedBy:'rank',rows:rows.sort((a,b)=>a.rank-b.rank)};
}
function catalogUrl(id){bookUrl(id);return 'https://t.shuqi.com/catalog/'+id+'/';}
function readerUrl(id,cid){
  bookUrl(id);
  if(!digits(cid))throw Error('书旗章节编号无效。');
  return 'https://t.shuqi.com/reader/'+id+'/?forceChapterId='+cid;
}
function rows(html,page){
  if(!/<(?:div|a)\b[^>]*class="nav active"[^>]*>\s*(?:<[^>]+>\s*)*点击榜\s*</.test(html) ||
     ![...html.matchAll(/class="cp-wp-page active"[^>]*>([\s\S]*?)<\//g)].some(m=>plain(m[1])===String(page)))
    throw Error('书旗点击榜或页码与请求不符。');
  const items=[];
  for(const [,card] of html.matchAll(/<li\b[^>]*class="clearfix"[^>]*>([\s\S]*?)<\/li>/gi)){
    if(!card.includes('ranklinst-bk'))continue;
    const m=card.match(/<a\b[^>]*href="\/book\/(\d+)\.html"[^>]*>\s*<h3>([\s\S]*?)<\/h3>/i);
    const id=m?.[1],title=plain(m?.[2]),author=plain(card.match(/class="bkuser-icon"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i)?.[1]);
    if(!digits(id) || !title || !author || !card.includes('data-bid="'+id+'"'))throw Error('书旗分页缺少可核实的书号或作者。');
    const category=plain(card.match(/class="bkcate-icon"[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
    const abstract=plain(card.match(/class="ranklist-des"[^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    const rank=(page-1)*10+items.length+1;
    items.push({id,bookId:id,title,author,category,abstract,rank,url:bookUrl(id),sourceUrl:pageUrl(page),boardTag:'点击榜第 '+rank+' 名',boardKind:'click'});
  }
  if(items.length!==10)throw Error('书旗点击榜第 '+page+' 页未完整返回。');
  return items;
}
function landing(html){
  const m=html.match(/<div\b[^>]*class="comp-ranks-2 js-ranks-2"[^>]*data-clog="点击榜"[^>]*>([\s\S]*?)<div class="cp-ranks-more">/i);
  if(!m)throw Error('未找到书旗官方点击榜。');
  const top=[...m[1].matchAll(/href="\/book\/(\d+)\.html"[^>]*>[\s\S]*?<i class="no">(\d+)<\/i>\s*<span class="bn">([\s\S]*?)<\/span>\s*<span class="au">([\s\S]*?)<\/span>/g)]
    .map(a=>({id:a[1],rank:Number(a[2]),title:plain(a[3]),author:plain(a[4])}));
  if(top.length!==10)throw Error('书旗榜首页的前十名不完整。');
  return top;
}
const allowed=url=>typeof url==='string' && (/^https:\/\/www\.shuqi\.com\/(?:rank|ranklist\?rank=allClick&page=[1-5]|(?:chapter|reader)\?bid=[1-9]\d{3,14}|book\/[1-9]\d{3,14}\.html)$/.test(url) ||
  /^https:\/\/t\.shuqi\.com\/book\/[1-9]\d{3,14}$/.test(url) || authorUrl(url)===url);
async function read(url,signal){
  if(!allowed(url))throw Error('书旗公开来源地址无效。');
  const timeout=AbortSignal.timeout(12000);
  const response=await fetch(url,{redirect:'error',signal:signal?AbortSignal.any([timeout,signal]):timeout});
  if(!response.ok)throw Error('书旗公开页面返回 HTTP '+response.status+'。');
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>12000000)throw Error('书旗页面超出大小限制。');chunks.push(chunk);}
  return Buffer.concat(chunks).toString('utf8');
}
async function collect(get=read,now=Date.now){
  const start=now();
  const [home,first]=await Promise.all([get(ORIGIN+'/rank'),get(pageUrl(1))]);
  const top=landing(home),pages=rows(first,1);
  if(top.some((b,i)=>['id','title','author','rank'].some(k=>b[k]!==pages[i][k])))throw Error('书旗两处官网前十名尚未一致。');
  for(const p of [2,4]){
    const pair=await Promise.all([p,p+1].map(async n=>rows(await get(pageUrl(n)),n)));
    pages.push(...pair.flat());
  }
  const identities=new Map(),items=[],duplicates=[];
  for(const b of pages){
    const prior=identities.get(b.id);
    if(prior){duplicates.push({id:b.id,rank:b.rank,title:b.title,author:b.author,firstRank:prior.rank});continue;}
    identities.set(b.id,b);items.push(b);
  }
  const deadline=AbortSignal.timeout(8500);
  let next=0,limited=false;
  async function readCovers(){
    while(next<items.length && !deadline.aborted && !limited){
      const b=items[next++];
      try{
        const html=await get(coverUrl(b.id),deadline), observedAt=now(), data=pageState(html);
        const info=(data?.cover || data?.h5book)?.bookInfo?.data;
        const alias=info && duplicates.find(d=>d.id===b.id && d.author===b.author && d.title===info.bookName && info.authorName===b.author);
        const book=alias?{...b,title:alias.title}:b;
        const m=shuqiMetric(html,book,b.id,b.url,observedAt), popularity=popularityFromCover(info,book,observedAt);
        if(alias && alias.title!==b.title && (m || popularity!=null))b.currentTitle=alias.title;
        if(popularity!=null)Object.assign(b,{popularity,popularitySourceUrl:coverUrl(b.id),popularityObservedAt:new Date(observedAt).toISOString()});
        if(m){
          b.readers=m.count;b.readerSourceUrl=m.sourceUrl;b.readerObservedAt=new Date(observedAt).toISOString();
          b.metrics={正在阅读:m.count.toLocaleString('zh-CN')+' 人'};
          if(Number.isSafeInteger(info?.realTimeWordCount) && info.realTimeWordCount>0)b.words=info.realTimeWordCount;
        }
      }catch(e){if(/HTTP (403|429)/.test(e.message))limited=true;}
    }
  }
  await Promise.all(Array.from({length:4},readCovers));
  const end=now(),asOf=day(end);
  if(day(start)!==asOf)throw Error('书旗核对跨过北京时间零点，请重新刷新。');
  const fetchedAt=new Date(end).toISOString();
  const id='shuqi-'+asOf+'-'+createHash('sha256').update(JSON.stringify(pages.map(({readerObservedAt,popularityObservedAt,...b})=>b))).digest('hex').slice(0,20);
  return {schema:SCHEMA,id,kind:'novel',mode:'ranking',boardKind:'click',platform:'shuqi',sourceId:ID,sourceName:NAME,sourceUrl:SOURCE,sourcePageUrl:SOURCE,
    origin:'official',sourceUpdatedAt:null,asOf,fetchedAt,collectedAt:fetchedAt,status:'ok',stale:false,items,duplicates,sourcePositions:50,
    warnings:duplicates.length?['官方前 50 个位置有重复书号，保留首次出现的名次，其余作品沿用官网位置。']:[]};
}
function valid(s){
  if(s?.schema!==SCHEMA || s.sourceId!==ID || s.platform!=='shuqi' || s.boardKind!=='click' || s.sourceUrl!==SOURCE ||
    !validDay(s.asOf) || !Number.isFinite(Date.parse(s.fetchedAt)) || day(s.fetchedAt)!==s.asOf ||
    !new RegExp('^shuqi-'+s.asOf+'-[a-f0-9]{20}$').test(s.id) || s.sourcePositions!==50 ||
    !Array.isArray(s.items) || !s.items.length || !Array.isArray(s.duplicates) || s.items.length+s.duplicates.length!==50)return false;
  const seen=new Map(),ranks=new Set();
  for(const b of s.items){
    if(!b || !digits(b.id) || b.bookId!==b.id || seen.has(b.id) || !b.title || !b.author || !Number.isInteger(b.rank) ||
       b.rank<1 || b.rank>50 || ranks.has(b.rank) || (seen.size && b.rank<=s.items[seen.size-1].rank) ||
       b.url!==bookUrl(b.id) || b.sourceUrl!==pageUrl(Math.ceil(b.rank/10)) ||
       b.readers!=null && (!Number.isSafeInteger(b.readers) || b.readers<0 || b.readerSourceUrl!==coverUrl(b.id) ||
         !Number.isFinite(Date.parse(b.readerObservedAt)) || day(b.readerObservedAt)!==s.asOf) ||
       b.popularity!=null && (!verifiedPopularity(b,b.id,s.asOf) || Date.parse(b.popularityObservedAt)>Date.parse(s.fetchedAt)))return false;
    seen.set(b.id,b.rank);ranks.add(b.rank);
  }
  for(const d of s.duplicates){
    if(!d || !d.title || !d.author || !seen.has(d.id) || d.firstRank!==seen.get(d.id) || !Number.isInteger(d.rank) || d.rank<=d.firstRank || d.rank>50 || ranks.has(d.rank))return false;
    ranks.add(d.rank);
  }
  return ranks.size===50 && s.items.every(b=>!b.currentTitle || s.duplicates.some(d=>d.id===b.id && d.author===b.author && d.title===b.currentTitle));
}
const initialized=new WeakSet();
const intradayRetention=new WeakMap();
function init(db){
  if(initialized.has(db))return;
  db.exec('CREATE TABLE IF NOT EXISTS shuqi_boards(id TEXT PRIMARY KEY, day TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL); CREATE INDEX IF NOT EXISTS shuqi_dates ON shuqi_boards(day,observed); CREATE TABLE IF NOT EXISTS shuqi_measures(book TEXT,day TEXT,observed TEXT,readers INTEGER,words INTEGER,PRIMARY KEY(book,day))');
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_intraday(book TEXT,day TEXT,field TEXT,minute TEXT,at TEXT,value INTEGER NOT NULL,
    PRIMARY KEY(book,day,field,minute)); CREATE INDEX IF NOT EXISTS shuqi_intraday_day ON shuqi_intraday(day)`);
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_book_popularity(
    book TEXT,title TEXT,author TEXT,day TEXT,minute TEXT,at TEXT,value INTEGER NOT NULL,url TEXT NOT NULL,
    PRIMARY KEY(book,title,author,day,minute))`);
  initialized.add(db);
}
function recordAt(db,id,date,field,at,value){
  if(!digits(id) || !count(value) || !['readers','rank','popularity'].includes(field) ||
     field==='rank' && (value<1 || value>50) ||
     !Number.isFinite(Date.parse(at)) || day(at)!==date)return;
  const stamp=new Date(at).toISOString();
  db.prepare(`INSERT INTO shuqi_intraday VALUES(?,?,?,?,?,?) ON CONFLICT(book,day,field,minute) DO UPDATE SET
    at=excluded.at,value=excluded.value WHERE excluded.at>=shuqi_intraday.at`).run(id,date,field,stamp.slice(0,16),stamp,value);
  if(date>(intradayRetention.get(db) || '')){
    db.prepare('DELETE FROM shuqi_intraday WHERE day<?').run(offset(date,-90));intradayRetention.set(db,date);
  }
}
function importIntraday(db,id,date,series){
  if(series?.bookId!==id || series.day!==date)return;
  for(const field of ['readers','rank','popularity']){
    if(!Array.isArray(series[field]) || series[field].length>1440)continue;
    for(const p of series[field]){
      if(p && Number.isSafeInteger(p.value) && p.url===(field==='rank'?pageUrl(Math.ceil(p.value/10)):coverUrl(id)))
        recordAt(db,id,date,field,p.at,p.value);
    }
  }
}
function intraday(db,id,date){
  bookUrl(id);if(!validDay(date))throw Error('书旗观测日期无效。');
  init(db);
  const found={readers:new Map(),rank:new Map(),popularity:new Map()};
  function accept(field,at,value){
    if(!found[field] || !Number.isFinite(Date.parse(at)) || day(at)!==date || !Number.isSafeInteger(value) ||
       value<0 || (field==='rank' && (value<1 || value>50)))return;
    const stamp=new Date(at).toISOString(),minute=stamp.slice(0,16),prior=found[field].get(minute);
    if(!prior || prior.at<stamp)found[field].set(minute,{at:stamp,value,url:field==='rank'?pageUrl(Math.ceil(value/10)):coverUrl(id)});
  }
  for(const p of db.prepare('SELECT field,at,value FROM shuqi_intraday WHERE book=? AND day=?').all(id,date))accept(p.field,p.at,p.value);
  // Earlier versions stored each distinct board but only the final readership count for a day.
  const snapshots=db.prepare(`SELECT b.observed, json_extract(item.value,'$.rank') AS rank,
    json_extract(item.value,'$.readerObservedAt') AS readAt, json_extract(item.value,'$.readers') AS readers,
    json_extract(item.value,'$.readerSourceUrl') AS readUrl,json_extract(item.value,'$.sourceUrl') AS rankUrl
    FROM shuqi_boards b, json_each(b.payload,'$.items') AS item WHERE b.day=? AND json_extract(item.value,'$.id')=?`).all(date,id);
  for(const p of snapshots){
    if(p.rankUrl===pageUrl(Math.ceil(p.rank/10)))accept('rank',p.observed,p.rank);
    if(p.readUrl===coverUrl(id))accept('readers',p.readAt,p.readers);
  }
  const reading=db.prepare('SELECT observed,readers FROM shuqi_measures WHERE book=? AND day=?').get(id,date);
  if(reading)accept('readers',reading.observed,reading.readers);
  const ordered=m=>[...m.values()].sort((a,b)=>a.at.localeCompare(b.at));
  return {bookId:id,day:date,readers:ordered(found.readers),rank:ordered(found.rank),
    ...(found.popularity.size?{popularity:ordered(found.popularity)}:{})};
}
function remember(db,s){
  if(!valid(s) || s.stale || s.error)return;
  init(db);db.exec('SAVEPOINT shuqi_snapshot');
  try{
    db.prepare('INSERT INTO shuqi_boards VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=shuqi_boards.observed').run(s.id,s.asOf,s.fetchedAt,JSON.stringify(s));
    for(const b of s.items){
      recordAt(db,b.id,s.asOf,'rank',s.fetchedAt,b.rank);
      if(b.readers!=null)measure(db,b.id,b.readerObservedAt,b.readers,b.words??null);
      recordPopularity(db,b.id,s.asOf,b);
    }
    db.exec('RELEASE shuqi_snapshot');
  }catch(e){db.exec('ROLLBACK TO shuqi_snapshot; RELEASE shuqi_snapshot');throw e;}
}
function selected(db,id,date){
  init(db);
  const row=id?db.prepare('SELECT payload FROM shuqi_boards WHERE id=?').get(id):date?db.prepare('SELECT payload FROM shuqi_boards WHERE day=? ORDER BY observed DESC LIMIT 1').get(date):db.prepare('SELECT payload FROM shuqi_boards ORDER BY day DESC,observed DESC LIMIT 1').get();
  if(!row)return null;
  const s=JSON.parse(row.payload);return valid(s) && (!date || date===s.asOf)?s:null;
}
function measure(db,id,at,readers,words){
  if(!digits(id) || !Number.isFinite(Date.parse(at)) || !Number.isSafeInteger(readers) || readers<0)return;
  const stamp=new Date(at).toISOString(), date=day(stamp);
  init(db);db.prepare('INSERT INTO shuqi_measures VALUES(?,?,?,?,?) ON CONFLICT(book,day) DO UPDATE SET observed=excluded.observed,readers=excluded.readers,words=COALESCE(excluded.words,shuqi_measures.words) WHERE excluded.observed>=shuqi_measures.observed').run(id,date,stamp,readers,words);
  recordAt(db,id,date,'readers',stamp,readers);
}
function verifiedPopularity(value,id,date){
  return count(value?.popularity) && !isPackagedObservation('shuqi',id,value.popularityObservedAt,value.popularity) && value.popularitySourceUrl===coverUrl(id) &&
    Number.isFinite(Date.parse(value.popularityObservedAt)) && day(value.popularityObservedAt)===date;
}
function recordPopularity(db,id,date,value){
  if(!digits(id) || !verifiedPopularity(value,id,date))return;
  init(db);
  recordAt(db,id,date,'popularity',value.popularityObservedAt,value.popularity);
  if(value.title && value.author){
    const at=value.popularityObservedAt;
    db.prepare(`INSERT INTO shuqi_book_popularity VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(book,title,author,day,minute) DO UPDATE SET
      at=excluded.at,value=excluded.value,url=excluded.url WHERE excluded.at>=shuqi_book_popularity.at`)
      .run(id,value.title,value.author,date,at.slice(0,16),at,value.popularity,value.popularitySourceUrl);
  }
}
function popularityHistory(db,id,from,end){
  const readerSource=coverUrl(id);
  init(db);
  const popularities=new Map(db.prepare(`SELECT day,at AS popularityObservedAt,value AS popularity
    FROM shuqi_intraday WHERE book=? AND field='popularity' AND day BETWEEN ? AND ? ORDER BY at`)
    .all(id,from,end).filter(row=>!isPackagedObservation('shuqi',id,row.popularityObservedAt,row.popularity))
    .map(row=>[row.day,{...row,popularitySourceUrl:readerSource}]));
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shuqi_profiles'").get()){
    const row=db.prepare('SELECT payload FROM shuqi_profiles WHERE book=? AND json_valid(payload)').get(id);
    if(row){
      const saved=JSON.parse(row.payload), profile=saved.profile;
      const at=profile?.checkedAt || saved.profileObservedAt;
      if(saved.bookId===id && profile?.provider==='书旗' && Number.isFinite(Date.parse(at))){
        const date=day(at);
        const observation={popularity:profile.popularity,popularitySourceUrl:profile.sourceUrl,popularityObservedAt:at};
        if(date>=from && date<=end && verifiedPopularity(observation,id,date) &&
            Date.parse(at)>Date.parse(popularities.get(date)?.popularityObservedAt || '1970-01-01'))
          popularities.set(date,observation);
      }
    }
  }
  return popularities;
}
function popularityIntraday(db,id,date){
  const url=coverUrl(id);
  init(db);
  return db.prepare(`SELECT at,value FROM shuqi_intraday WHERE book=? AND day=? AND field='popularity' ORDER BY at`)
    .all(id,date).filter(row=>!isPackagedObservation('shuqi',id,row.at,row.value)).map(row=>({...row,url}));
}
function history(db,id,end,days,snap){
  const readerSource=coverUrl(id);
  if(!validDay(end) || ![7,14,30,90].includes(days))throw Error('书旗日期范围无效。');
  init(db);
  const from=offset(end,-days);
  const boards=new Map(db.prepare(`SELECT d.day,(SELECT payload FROM shuqi_boards b WHERE b.day=d.day
    ORDER BY observed DESC,id DESC LIMIT 1) AS payload FROM (SELECT DISTINCT day FROM shuqi_boards WHERE day BETWEEN ? AND ?) d`)
    .all(from,end).map(r=>[r.day,JSON.parse(r.payload)]));
  const measures=new Map(db.prepare('SELECT * FROM shuqi_measures WHERE book=? AND day BETWEEN ? AND ?')
    .all(id,from,end).filter(r=>verifiedDayReading(r,r.day)).map(r=>[r.day,r]));
  const popularities=popularityHistory(db,id,from,end);
  const minuteReadings = db.prepare(`SELECT day, MAX(minute) AS minute FROM shuqi_intraday
    WHERE book=? AND field='readers' AND day BETWEEN ? AND ? GROUP BY day`).all(id,from,end);
  const readingAtMinute = db.prepare(`SELECT at AS observed,value AS readers FROM shuqi_intraday
    WHERE book=? AND day=? AND field='readers' AND minute=?`);
  for (const {day:date,minute} of minuteReadings) {
    const reading = readingAtMinute.get(id,date,minute), previous = measures.get(date);
    if (verifiedDayReading(reading,date) && (!previous || Date.parse(reading.observed)>Date.parse(previous.observed)))
      measures.set(date,{...reading,words:previous?.words ?? null});
  }
  const olderBoards = db.prepare(`SELECT b.observed,b.payload FROM shuqi_boards b
    WHERE b.day=? AND b.id<>? AND b.observed>? AND EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(b.payload) THEN b.payload ELSE '{}' END,'$.items') item
      WHERE json_extract(item.value,'$.id')=? AND json_extract(item.value,'$.readers') IS NOT NULL
    ) ORDER BY b.observed DESC,b.id DESC`);
  function latestReading(previous, board, book, date) {
    if (book?.readerSourceUrl !== readerSource || board.stale || board.error) return previous;
    const reading = { observed:book.readerObservedAt, readers:book.readers };
    const time = Date.parse(reading.observed);
    if (!verifiedDayReading(reading,date) || time > Date.parse(board.fetchedAt) ||
        (previous && time <= Date.parse(previous.observed))) return previous;
    return { ...reading, words:book.words ?? previous?.words ?? null };
  }
  const point=date=>{
    const stored = boards.get(date);
    const board = snap?.asOf === date ? snap : stored;
    const b = board?.items.find(x=>x.id===id);
    let m = latestReading(measures.get(date),board,b,date);
    if (stored && stored !== board) m = latestReading(m,stored,stored.items.find(x=>x.id===id),date);
    // Older backups may only contain raw snapshots. A later rank list can omit a book or its count.
    if (stored && (!m || Date.parse(stored.fetchedAt) > Date.parse(m.observed))) {
      for (const row of olderBoards.iterate(date,stored.id,m?.observed || '',id)) {
        if (m && Date.parse(row.observed) <= Date.parse(m.observed)) break;
        let earlier;
        try { earlier = JSON.parse(row.payload); } catch { continue; }
        if (!valid(earlier) || earlier.asOf !== date || earlier.fetchedAt !== row.observed) continue;
        m = latestReading(m,earlier,earlier.items.find(x=>x.id===id),date);
      }
    }
    return {day:date,state:b?'ranked':board && !board.duplicates.length?'outside':'missing',rank:b?.rank??null,readers:m?.readers??null,words:m?.words??null,observedAt:board?.fetchedAt || null,
      sourceUrl:b?.sourceUrl || (board?SOURCE:null),metricObservedAt:m?.observed || null,metricSourceUrl:m?readerSource:null,metricSourceName:m?'书旗作品页 · 正在阅读':null,
      ...(popularities.get(date) || {})};
  };
  const points=Array.from({length:days},(_,i)=>point(offset(from,i+1)));
  return {bookId:id,end,days,points,previous:point(from),observed:points.filter(p=>p.observedAt || p.metricObservedAt).length,ranked:points.filter(p=>p.rank!=null).length};
}
function verifiedDayReading(reading,date){
  return reading && Number.isSafeInteger(reading.readers) && reading.readers>=0 &&
    Number.isFinite(Date.parse(reading.observed)) && day(reading.observed)===date;
}
module.exports={init,ID,ORIGIN,SOURCE,NAME,METRIC,SCHEMA,allowed,digits,bookUrl,coverUrl,authorUrl,catalogUrl,readerUrl,pageUrl,read,rows,landing,collect,valid,remember,selected,measure,recordPopularity,popularityFromCover,popularityHistory,popularityIntraday,officialRankSummary,history,intraday,importIntraday,day,offset,validDay};
