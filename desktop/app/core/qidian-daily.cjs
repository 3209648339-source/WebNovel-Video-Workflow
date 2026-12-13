'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {readArchiveJson} = require('./bookstore-archive.cjs');
const {QidianIndex,isoDay,offsetDay} = require('./qidian-index.cjs');
const {boardRows} = require('./qidian-market-signals.cjs');
const mobile = require('./qidian-emulator.cjs');
const sources = require('./qidian-month-sources.cjs');
const web = require('./qidian-web.cjs');

const DAILY='daily-month-votes', MONTHLY='monthly-votes';
const OFFICIAL='https://www.qidian.com/rank/yuepiao/';
const MIRROR='https://leida.lzys.cc/qidian/rankings/?channel=overall&rank_type=yuepiao';
const instances=new WeakMap();
const bookUrl=id=>'https://www.qidian.com/book/'+id+'/';
const pageUrl=p=>MIRROR+(p===1?'':'&page='+p);
const count=n=>Number.isSafeInteger(n) && n>=0 && n<10000000000;
const rounded=s=>typeof s==='string' && /^[1-9]\d{0,6}(?:\.\d{1,2})?[万亿]$/.test(s);
const isBalance=c=>c?.method==='mobile-detail' || c?.method==='official-book';
function preferBalance(current,next) {
  if(!current)return next;
  if(!next)return current;
  const [earlier,later]=current.observedAt<=next.observedAt?[current,next]:[next,current];
  if(count(earlier.monthlyVotes) && later.monthlyVotes===null && rounded(later.monthDisplay)){
    const [amount,unit]=[parseFloat(later.monthDisplay),later.monthDisplay.endsWith('万')?10000:1e8];
    const digits=later.monthDisplay.match(/\.(\d+)/)?.[1].length || 0;
    const scaled=earlier.monthlyVotes/unit, step=10**digits;
    if(Number(scaled.toFixed(digits))===amount || Math.trunc(scaled*step)/step===amount)return earlier;
  }
  return later;
}
const dayAndMonth=c=>count(c.dailyVotes) && (count(c.monthlyVotes)?c.dailyVotes<=c.monthlyVotes:c.monthlyVotes===null && rounded(c.monthDisplay) && ['mobile-card','mobile-screenshot'].includes(c.method));
const safeBook=b=>b && typeof b.id==='string' && /^[1-9]\d{4,14}$/.test(b.id) &&
  typeof b.title==='string' && b.title.trim().length>0 && b.title.length<=200 &&
  typeof b.author==='string' && b.author.trim().length>0 && b.author.length<=120;
function timestamp(value, now) {
  return typeof value==='string' && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString()===value && Date.parse(value)<=now;
}
// Two authenticated machines can differ by a fraction of a second. Wait for the
// received observation before applying the normal strict clock and calendar checks.
async function waitForRemoteClock(value){
  const stamps=[value?.check?.attemptedAt,value?.observedAt,value?.fetchedAt,value?.latestMonth?.observedAt];
  const ahead=Math.max(0,...stamps.filter(Boolean).map(Date.parse))-Date.now();
  if(ahead>0 && ahead<=2000)await new Promise(resolve=>setTimeout(resolve,ahead+1));
}
const same=(a,b)=>a.id===b.id && a.title===b.title && a.author===b.author;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);

function voteRange(book) {
  if(count(book.monthlyVotes))return [book.monthlyVotes,book.monthlyVotes];
  if(!rounded(book.monthDisplay))return null;
  const unit=book.monthDisplay.endsWith('万')?10000:1e8;
  const decimals=book.monthDisplay.match(/\.(\d+)/)?.[1].length || 0;
  const step=unit/10**decimals, displayed=Math.round(parseFloat(book.monthDisplay)*unit);
  // Public lists may round or truncate to the displayed precision.
  return [Math.max(0,Math.ceil(displayed-step/2)),displayed+step-1];
}
function orderMonthly(books) {
  if(books.length!==50)return books;
  const ordered=[];
  for(const book of [...books].sort((a,b)=>(a.publishedRank ?? a.rank)-(b.publishedRank ?? b.rank))){
    const range=voteRange(book);
    let i=ordered.length;
    while(i>0 && range && ordered[i-1].range && range[0]>ordered[i-1].range[1])i--;
    ordered.splice(i,0,{book,range});
  }
  return ordered.map(({book},i)=>{
    const rank=i+1,publishedRank=book.publishedRank ?? book.rank;
    if(book.rank===rank && (rank===1 || book.officialLead==null))return book;
    const row={...book,publishedRank,rank,monthRank:rank};
    if(rank!==1)delete row.officialLead;
    return row;
  });
}
function monthlyId(day,books){
  return 'qidian-tickets-'+digest([MONTHLY,day,books.map(b=>[b.id,b.rank,b.title,b.author,b.monthDisplay])]);
}

function keepNewerMonthly(current, incoming) {
  if (current?.boardKind !== MONTHLY || incoming?.boardKind !== MONTHLY) return false;
  const observed = Date.parse(current.fetchedAt) - Date.parse(incoming.fetchedAt);
  if (observed) return observed > 0;
  const checked = s => Date.parse(s.check?.attemptedAt || s.collectedAt || s.fetchedAt);
  return checked(current) > checked(incoming) ||
    (checked(current) === checked(incoming) && !current.stale && Boolean(incoming.stale));
}

async function fetchPage(url, fetcher) {
  const res=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(8500),headers:{accept:'text/html'}});
  if(res.status!==200){await res.body?.cancel(); throw Error('月票榜暂未返回。');}
  const chunks=[];let size=0;
  for await(const part of res.body){
    size+=part.length;if(size>1200000)throw Error('月票榜页过大。');
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function monthlyRows(html,page,now) {
  const day=html.match(/数据更新于\s*(\d{4}-\d\d-\d\d) /)?.[1];
  if(!day)return [];
  return boardRows(html,'yuepiao',page,day,new Date(now).toISOString(),now).map(b=>({
    id:b.id,bookId:b.id,title:b.title,author:b.author,category:b.category,abstract:b.abstract,url:bookUrl(b.id),
    rank:b.rank,monthRank:b.rank,boardKind:MONTHLY,boardTag:'本月月票榜',monthlyVotes:b.votes?.precision==='integer'?b.votes.value:null,
    monthDisplay:b.votes?.displayValue || null,rankObservedAt:b.sourceUpdatedAt,voteObservedAt:b.sourceUpdatedAt,
    rankUrl:pageUrl(page),voteSourceUrl:pageUrl(page),tags:[],metrics:{榜种:'本月月票榜',本月月票:b.votes?.displayValue || null}
  }));
}
function verifiedRankMonth(record) {
  return record.sourceUrl===MIRROR || sources.isOfficial(record.sourceUrl) && record.publicationMonth===record.day.slice(0,7);
}
function validMonth(record,now) {
  if(!record || record.officialUrl!==OFFICIAL || !timestamp(record.observedAt,now) ||
      record.day!==isoDay(Date.parse(record.observedAt)) || record.day.slice(0,7)!==isoDay(now).slice(0,7) || !verifiedRankMonth(record) ||
      !Array.isArray(record.books) || record.books.length!==50 || new Set(record.books.map(b=>b?.id)).size!==50)return false;
  const published=record.books.map(b=>b?.publishedRank ?? b?.rank);
  if(published.some(r=>!Number.isInteger(r) || r<1 || r>50) || new Set(published).size!==50)return false;
  const page=record.sourceUrl===OFFICIAL?sources.officialPage:record.sourceUrl===sources.MOBILE?()=>sources.MOBILE:pageUrl;
  return record.books.every((b,i)=>safeBook(b) && b.bookId===b.id && b.boardKind===MONTHLY && b.rank===i+1 && b.monthRank===b.rank &&
    (b.officialLead==null || b.rank===1 && b.voteMethod==='official-book' && count(b.officialLead) && count(b.monthlyVotes) && b.officialLead<=b.monthlyVotes) &&
    b.url===bookUrl(b.id) && b.rankUrl===page(Math.floor((published[i]-1)/20)+1) &&
    (b.voteSourceUrl===b.url ? ['official-book','mobile-detail','mobile-card'].includes(b.voteMethod) && timestamp(b.voteObservedAt,now) &&
      isoDay(Date.parse(b.voteObservedAt))===record.day :
      b.voteSourceUrl===b.rankUrl ? b.voteObservedAt===b.rankObservedAt :
      record.sourceUrl===OFFICIAL && b.voteSourceUrl===sources.chartUrl(record.day.slice(0,7)) && timestamp(b.voteObservedAt,now) &&
      isoDay(Date.parse(b.voteObservedAt))===record.day && b.voteObservedAt<=b.rankObservedAt && b.monthlyVotes===null && rounded(b.monthDisplay)) &&
    timestamp(b.rankObservedAt,now) && b.rankObservedAt>=record.observedAt &&
    isoDay(Date.parse(b.rankObservedAt))===record.day && b.dailyVotes==null &&
    (b.monthlyVotes==null ? b.monthDisplay==null || /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?[万亿]$/.test(b.monthDisplay) :
      count(b.monthlyVotes) && b.monthDisplay===String(b.monthlyVotes))) &&
    record.books.some(b=>b.rankObservedAt===record.observedAt);
}
function validCaptureWindow(window,stamp,now) {
  return !!window && timestamp(window.from,now) && timestamp(window.to,now) && window.from<window.to &&
    window.to===stamp && isoDay(Date.parse(window.from))===isoDay(Date.parse(window.to));
}
function validMethod(row,now) {
  if(row.captureWindow && (row.method!=='mobile-screenshot' || !validCaptureWindow(row.captureWindow,row.voteObservedAt,now)))return false;
  if(row.method==='mobile-card')return true;
  if(row.method==='mobile-screenshot')return /^[a-f0-9]{64}$/.test(row.evidenceSha256 || '');
  if(row.method!=='same-day-difference' || !timestamp(row.baseObservedAt,now) || row.baseObservedAt>row.voteObservedAt)return false;
  const baseTime=Date.parse(row.baseObservedAt),day=isoDay(Date.parse(row.voteObservedAt));
  if(row.baseMethod==='midnight-balance'){
    const midnight=Date.parse(day+'T00:00:00+08:00');
    return midnight>baseTime && midnight-baseTime<=90000;
  }
  return isoDay(baseTime)===day && (row.baseMethod==='mobile-card' || row.baseMethod==='zero-balance' ||
    row.baseMethod==='month-start' && day.endsWith('-01') || row.baseMethod==='mobile-screenshot' && /^[a-f0-9]{64}$/.test(row.evidenceSha256 || ''));
}
function validInterval(range,observedAt,total,now) {
  return range && count(total) && timestamp(range.startAt,now) && range.startAt<observedAt && isoDay(Date.parse(range.startAt))===isoDay(Date.parse(observedAt)) &&
    count(range.startVotes) && range.startVotes<=total && range.netVotes===total-range.startVotes;
}
function validTicketCard(card,id,now=Date.now()) {
  if(card?.schema!=='reignix.qidian.ticket-card.v1' || !safeBook(card) || card.id!==id || card.bookId!==id ||
      card.sourceUrl!==bookUrl(id) || card.asOf!==isoDay(now))return false;
  if(card.officialLead!=null && (card.method!=='official-book' || !count(card.officialLead) || !count(card.monthlyVotes) || card.officialLead>card.monthlyVotes))return false;
  if(card.captureWindow && (card.method!=='mobile-screenshot' || !validCaptureWindow(card.captureWindow,card.observedAt,now)))return false;
  if(card.latestMonth){
    const m=card.latestMonth;
    if(!card.captureWindow || !isBalance(m) || !timestamp(m.observedAt,now) || m.observedAt<=card.observedAt ||
      isoDay(Date.parse(m.observedAt))!==card.asOf || !count(m.value) || m.sourceUrl!==card.sourceUrl)return false;
  }
  if(card.state==='unavailable')return card.dailyVotes===null && card.monthlyVotes===null && card.observedAt===null;
  if(!timestamp(card.observedAt,now) || isoDay(Date.parse(card.observedAt))!==card.asOf ||
      (card.interval!=null && !validInterval(card.interval,card.observedAt,card.monthlyVotes,now)))return false;
  if(card.state==='month-only')return isBalance(card) && card.dailyVotes===null &&
    (card.method!=='official-book' || count(card.monthlyVotes)) &&
    (count(card.monthlyVotes) || card.monthlyVotes===null && rounded(card.monthDisplay));
  return card.state==='verified' && dayAndMonth(card) &&
    validMethod({...card,voteObservedAt:card.observedAt},now);
}
// A monthly edition can supply candidates to the collector even when none has a dated daily count.
function requestedBoard(snapshot,board) {
  if(board!=='daily' || snapshot.boardKind!==MONTHLY)return snapshot;
  const checkedAt=snapshot.check.attemptedAt;
  return {schema:snapshot.schema,id:'qidian-day-check-'+digest(checkedAt),kind:'novel',mode:'ranking',
    sourceId:'qidian-public',platform:'qidian',indexedQidian:true,boardKind:DAILY,sourceName:'起点本日月票 · 已核作品',
    sourceUrl:OFFICIAL,sourcePageUrl:OFFICIAL,status:'no-verified-daily',asOf:isoDay(Date.parse(checkedAt)),
    fetchedAt:checkedAt,collectedAt:checkedAt,sourceUpdatedAt:null,check:{attemptedAt:checkedAt,
      ...(snapshot.check.officialStatus?{officialStatus:snapshot.check.officialStatus}:{})},
    coverage:{scope:'observed-books',count:0,limit:50,globalDailyRank:false},items:[],warnings:[],stale:false};
}
function validSnapshot(snapshot,now=Date.now()) {
  if(snapshot?.status==='no-verified-daily'){
    const stamp=snapshot.check?.attemptedAt;
    return snapshot.schema==='shengjiang.research-snapshot.v1' && snapshot.platform==='qidian' && snapshot.indexedQidian===true &&
      snapshot.boardKind===DAILY && snapshot.sourceUrl===OFFICIAL && snapshot.sourcePageUrl===OFFICIAL &&
      timestamp(stamp,now) && snapshot.fetchedAt===stamp && snapshot.sourceUpdatedAt===null &&
      snapshot.asOf===isoDay(Date.parse(stamp)) && snapshot.asOf===isoDay(now) &&
      snapshot.coverage?.scope==='observed-books' && snapshot.coverage.count===0 && snapshot.coverage.limit===50 &&
      snapshot.coverage.globalDailyRank===false && Array.isArray(snapshot.items) && snapshot.items.length===0 &&
      !snapshot.monthlyReference && !snapshot.ticketObservations;
  }
  if(!snapshot?.indexedQidian || snapshot.platform!=='qidian' || !Array.isArray(snapshot.items) || snapshot.items.length>50 ||
      !timestamp(snapshot.fetchedAt,now) || snapshot.sourceUpdatedAt!==snapshot.fetchedAt || snapshot.sourcePageUrl!==OFFICIAL ||
      snapshot.coverage?.globalDailyRank!==false || snapshot.coverage?.limit!==50 ||
      snapshot.coverage?.count!==snapshot.items.length || snapshot.asOf!==isoDay(Date.parse(snapshot.fetchedAt)) ||
      new Set(snapshot.items.map(b=>b?.id)).size!==snapshot.items.length || !snapshot.items.every(safeBook)) return false;
  if(snapshot.ticketObservations!=null && (!Array.isArray(snapshot.ticketObservations) || snapshot.ticketObservations.length>50 ||
    new Set(snapshot.ticketObservations.map(c=>c?.id)).size!==snapshot.ticketObservations.length ||
    !snapshot.ticketObservations.every(c=>c?.state==='month-only' && timestamp(c.observedAt,now) &&
      validTicketCard(c,c.id,Date.parse(c.observedAt)))))return false;
  if(snapshot.boardKind===DAILY) {
    if(snapshot.asOf!==isoDay(now) || snapshot.coverage.scope!=='observed-books' || !snapshot.items.length ||
       (snapshot.monthlyReference!=null && !validMonth(snapshot.monthlyReference,now))) return false;
    if(snapshot.sourceUrl!==bookUrl(snapshot.items[0].id) || snapshot.items.map(b=>b.voteObservedAt).sort().at(-1)!==snapshot.fetchedAt) return false;
    return snapshot.items.every((b,i)=>safeBook(b) && b.bookId===b.id && b.url===bookUrl(b.id) && b.boardKind===DAILY &&
      b.rank===i+1 && count(b.dailyVotes) && b.voteSourceUrl===bookUrl(b.id) && timestamp(b.voteObservedAt,now) &&
      dayAndMonth(b) && b.rankUrl===b.url && b.rankObservedAt===b.voteObservedAt && validMethod(b,now) &&
      isoDay(Date.parse(b.voteObservedAt))===snapshot.asOf && (i===0 || b.dailyVotes<=snapshot.items[i-1].dailyVotes));
  }
  return snapshot.boardKind===MONTHLY && snapshot.coverage.scope==='monthly-top50' && validMonth({
    day:snapshot.asOf,publicationMonth:snapshot.publicationMonth,observedAt:snapshot.fetchedAt,sourceUrl:snapshot.sourceUrl,officialUrl:snapshot.sourcePageUrl,books:snapshot.items
  },now);
}

class DailyIndex extends QidianIndex {
  constructor(db,options={}) {
    super(db,options);
    this.dir=options.directory;
    this.fetcher=options.fetcher || fetch;
    this.page=options.monthPage || (url=>fetchPage(url,this.fetcher));
    this.publishedPage=options.publishedPage || (options.monthPage?null:this.page);
    this.monthlyOnly=options.monthlyOnly===true;
    this.historyArchive=options.monthHistoryRead || (options.monthPage?null:(url,signal)=>readArchiveJson(url,{fetcher:options.fetcher,signal}));
    this.curve=options.monthChart || (options.monthPage?null:(month,now)=>sources.chart(month,now,options.fetcher || fetch));
    this.readMobile=options.readMobile || mobile.observe;
    this.readWeb=options.readWeb;
    this.settings=options.mobileSettings || (()=>mobile.settings(this.dir));
    db.exec(`CREATE TABLE IF NOT EXISTS qidian_month_boards(day TEXT PRIMARY KEY, stamp TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS qidian_ticket_cards(day TEXT NOT NULL, book_id TEXT NOT NULL, stamp TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(day,book_id));
      CREATE TABLE IF NOT EXISTS qidian_dated_screenshots(day TEXT NOT NULL, book_id TEXT NOT NULL, stamp TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(day,book_id));
      CREATE TABLE IF NOT EXISTS qidian_mobile_months(day TEXT NOT NULL, book_id TEXT NOT NULL, stamp TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(day,book_id));
      CREATE TABLE IF NOT EXISTS qidian_mobile_month_ends(day TEXT NOT NULL, book_id TEXT NOT NULL, stamp TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(day,book_id));
      CREATE TABLE IF NOT EXISTS qidian_emulator_position(singleton INTEGER PRIMARY KEY CHECK(singleton=1), cursor INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS qidian_month_series(book_id TEXT NOT NULL, stamp TEXT NOT NULL, day TEXT NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,votes INTEGER NOT NULL,PRIMARY KEY(book_id,stamp));
      CREATE TABLE IF NOT EXISTS qidian_month_archive(day TEXT PRIMARY KEY,items TEXT NOT NULL);`);
    this.pointer=db.prepare('SELECT cursor FROM qidian_emulator_position WHERE singleton=1').get()?.cursor || 0;
  }
  month(day) {
    const today=isoDay(this.now());
    const rows=day?this.db.prepare('SELECT payload FROM qidian_month_boards WHERE day=?').all(day):
      this.db.prepare('SELECT payload FROM qidian_month_boards WHERE day>=? ORDER BY day DESC').all(offsetDay(today,-31));
    // Keep historical observations while excluding undated legacy editions from the current board and month boundaries.
    return rows.map(r=>JSON.parse(r.payload)).find(record=>!record.sourceUrl || verifiedRankMonth(record) ||
      day && day<today && !day.endsWith('-01')) || null;
  }
  withMobileMonths(record) {
    if(!record)return null;
    const day=record.day;
    const current=this.db.prepare('SELECT payload FROM qidian_mobile_months WHERE day=?').all(day).map(r=>JSON.parse(r.payload));
    const exact=this.db.prepare('SELECT payload FROM qidian_mobile_month_ends WHERE day=?').all(day);
    const byId=new Map();
    for(const c of [...this.cards(day),...current,...exact.map(r=>JSON.parse(r.payload))]){
      if(isBalance(c) || c.method==='mobile-card')byId.set(c.id,preferBalance(byId.get(c.id),c));
    }
    const books=record.books.map(b=>{
      const c=byId.get(b.id);
      if(!c || !same(b,c) || !(count(c.monthlyVotes) || rounded(c.monthDisplay)))return b;
      const unstampedMirror=[sources.listPage(1),sources.listPage(2)].includes(b.voteSourceUrl);
      if(!unstampedMirror && b.monthDisplay!=null){
        const listed={observedAt:b.voteObservedAt,monthlyVotes:b.monthlyVotes,monthDisplay:b.monthDisplay};
        if(preferBalance(listed,c)!==c)return b;
      }
      // A date-less replica read later can already be ahead; keep any clearly higher balance.
      if(unstampedMirror && c.observedAt<b.voteObservedAt && b.monthDisplay){
        const value=c.monthlyVotes ?? sources.displayValue(c.monthDisplay);
        if(sources.displayValue(b.monthDisplay)>value)return b;
      }
      const display=count(c.monthlyVotes)?String(c.monthlyVotes):c.monthDisplay;
      const lead=b.rank===1 && c.method==='official-book'?c.officialLead:undefined;
      if(b.voteMethod===c.method && b.voteObservedAt===c.observedAt && b.monthDisplay===display && b.voteSourceUrl===c.sourceUrl && b.officialLead===lead)return b;
      const result={...b,monthlyVotes:c.monthlyVotes,monthDisplay:display,voteMethod:c.method,voteSourceUrl:c.sourceUrl,voteObservedAt:c.observedAt,
        metrics:{...b.metrics,本月月票:display}};
      if(lead==null)delete result.officialLead;else result.officialLead=lead;
      return result;
    });
    return {...record,books:orderMonthly(books)};
  }
  withMobileHistory(history,book) {
    if(!book || !history?.points?.length)return history;
    const previous=history.previous?.day===offsetDay(history.points[0].day,-1)?history.previous:null;
    const first=previous?.day || history.points[0].day, last=history.points.at(-1).day;
    const rows=this.db.prepare('SELECT day,payload FROM qidian_mobile_months WHERE book_id=? AND day BETWEEN ? AND ?')
      .all(book.id,first,last);
    const cards=new Map(rows.map(r=>[r.day,JSON.parse(r.payload)]));
    const exact=this.db.prepare('SELECT day,payload FROM qidian_mobile_month_ends WHERE book_id=? AND day BETWEEN ? AND ?')
      .all(book.id,first,last);
    for(const r of exact)cards.set(r.day,preferBalance(cards.get(r.day),JSON.parse(r.payload)));
    const enrich=p=>{
      const c=cards.get(p.day);
      if(!c || !same(book,c) || p.metricObservedAt && c.observedAt<p.metricObservedAt)return p;
      if(p.metricObservedAt && p.metricRounded===false && count(p.monthlyVotes) &&
        preferBalance({observedAt:p.metricObservedAt,monthlyVotes:p.monthlyVotes},c)!==c)return p;
      return {...p,monthlyVotes:c.monthlyVotes ?? Math.round(sources.displayValue(c.monthDisplay)),metricRounded:c.monthlyVotes===null,
        metricObservedAt:c.observedAt,metricSourceUrl:c.sourceUrl,metricSourceName:c.method==='official-book'?'起点中文网作品页':'起点读书'};
    };
    return {...history,points:history.points.map(enrich),...(previous?{previous:enrich(previous)}:{})};
  }
  mergeMonthlySnapshot(snapshot) {
    const items=this.withMobileMonths({day:snapshot.asOf,sourceUrl:snapshot.sourceUrl,books:snapshot.items}).books;
    const id=monthlyId(snapshot.asOf,items);
    if(id===snapshot.id && items.every((b,i)=>b===snapshot.items[i]))return snapshot;
    return {...snapshot,id,items};
  }
  refreshMonth() {
    return this.once('monthly-source',()=>this.readMonthPages());
  }
  async checkMonthlyLeader(day,book) {
    const config=this.settings();
    if(!safeBook(book) || day!==isoDay(this.now()) || (!config && !this.readWeb))return;
    return this.once('month-leader:'+day+':'+book.id,async()=>{
      await this.readBookBalances(book,config,18000);
    });
  }
  async checkMonthlyBooks(day,books){
    if(!this.readWeb)return this.checkMonthlyLeader(day,books[0]);
    if(day!==isoDay(this.now()))return;
    return this.once('check-month-books:'+day,async()=>{
      if(this.readWeb.limited?.())return {attempted:0,read:0};
      const exact=new Map(this.db.prepare('SELECT book_id,stamp FROM qidian_mobile_month_ends WHERE day=?').all(day).map(row=>[row.book_id,Date.parse(row.stamp)]));
      const rest=books.slice(2).sort((a,b)=>(exact.get(a.id) || 0)-(exact.get(b.id) || 0));
      return this.collectBookBalances(day,[...books.slice(0,2),...rest],54000,this.settings());
    });
  }
  async collectBookBalances(day,books,budget,config=null){
    const deadline=Date.now()+budget;
    let cursor=0,misses=0,read=0;
    const collect=async()=>{
      while(cursor<books.length && Date.now()<deadline && misses<3 && !this.readWeb.limited?.() && isoDay(this.now())===day){
        const i=cursor++,book=books[i];
        if(!safeBook(book))continue;
        const measured=await this.readBookBalances(book,i===0?config:null,18000);
        if(measured)read++;
        misses=measured?0:misses+1;
      }
    };
    await Promise.all([collect(),collect()]);
    return {attempted:cursor,read};
  }
  async pollWebBoundary(){
    if(!this.readWeb)return;
    const now=this.now(),day=isoDay(now),midnight=Date.parse(day+'T00:00:00+08:00');
    if(Math.min(now-midnight,midnight+86400000-now)>90000)return;
    const month=this.month();
    if(!month || month.day<isoDay(now-86400000))return;
    const after=now-midnight<=90000,boundary=after?midnight:midnight+86400000;
    const start=after?boundary:boundary-90000,end=after?boundary+90000:boundary;
    return this.once('web-midnight:'+start,()=>{
      const observed=new Map(this.db.prepare('SELECT book_id,stamp FROM qidian_mobile_month_ends WHERE day=?').all(day).map(r=>[r.book_id,Date.parse(r.stamp)]));
      const books=month.books.filter((book,i)=>{
        const stamp=observed.get(book.id) || 0;
        return stamp<start || (!after && i<2 && now-stamp>=30000);
      });
      return this.collectBookBalances(day,books,Math.min(54000,Math.max(0,end-this.now())));
    });
  }
  async readBookBalances(book,config,timeout){
    const observations=await Promise.allSettled([
      config ? this.readMobile(config,book,AbortSignal.timeout(timeout)) : null,
      this.readWeb ? this.once('official-book:'+book.id,async()=>web.bookCard(await this.readWeb(bookUrl(book.id)),book,this.now())) : null
    ]);
    const cards=observations.map(r=>r.value).filter(c=>c && same(book,c));
    for(const c of cards.sort((a,b)=>a.observedAt.localeCompare(b.observedAt)))this.observe(c);
    return cards.some(c=>c.method==='official-book');
  }
  async readMonthPages() {
    const now=this.now(),month=isoDay(now).slice(0,7);
    const [mobile,chart]=await Promise.allSettled([this.publishedPage && sources.mobilePublication(now,this.fetcher),this.curve?.(month,now)]);
    const series=chart.value || [];
    this.saveSeries(series);
    let primary=mobile.value;
    if(!primary){
      const [source,visible]=await Promise.allSettled([
        this.publishedPage && !this.readWeb?.limited?.() && sources.publication(this.publishedPage,now),
        this.readWeb && sources.visiblePublication(this.readWeb,now)
      ]);
      primary=source.value || visible.value;
    }
    if(primary){
      if(primary.sourceUrl===OFFICIAL){
        const latest=new Map();
        for(const s of series)if(s.day===primary.day && (!latest.has(s.id) || s.at>latest.get(s.id).at))latest.set(s.id,s);
        for(const b of primary.books){
          const s=latest.get(b.id);
          if(!s || !same(b,s) || s.value<10000 || b.monthlyVotes!==null || s.at>b.rankObservedAt ||
            b.monthDisplay!=null && s.value<sources.displayValue(b.monthDisplay))continue;
          b.monthlyVotes=null;b.monthDisplay=sources.approximate(s.value);b.metrics.本月月票=b.monthDisplay;
          b.voteObservedAt=s.at;b.voteSourceUrl=sources.chartUrl(month);
        }
      }
      if(!validMonth(primary,this.now()))throw Error('月榜分页或票数来源未能核对。');
      this.storeMonth(primary);return this.month();
    }
    const mirror=await this.readDatedMirror();
    if(!mirror || !validMonth(mirror,this.now()))throw Error('月榜本期观测暂不可用。');
    return this.month();
  }
  readDatedMirror(){
    return this.once('dated-month-mirror',async()=>{
    const pages=await Promise.all([1,2,3].map(async p=>{
      const rows=monthlyRows(await this.page(pageUrl(p)),p,this.now());
      if(rows.length<(p===3?10:20))throw Error('起点月票榜分页尚不完整。');
      return rows;
    }));
    const books=pages.flat().slice(0,50);
    const stamp=books.map(b=>b.rankObservedAt).sort()[0],day=isoDay(Date.parse(stamp));
    if(new Set(books.map(b=>b.id)).size!==50 || books.some(b=>isoDay(Date.parse(b.rankObservedAt))!==day)) throw Error('月票榜各页不属同一期。');
    const record={day,observedAt:stamp,sourceUrl:MIRROR,officialUrl:OFFICIAL,books};
    const time=Date.parse(stamp);
    if(time>this.now() || !validMonth(record,Math.max(...books.map(b=>Date.parse(b.rankObservedAt)))))throw Error('起点月票榜的书目或票数未能核实。');
    this.storeMonth(record);
    return record;
    });
  }
  saveSeries(rows){
    if(!rows.length)return;
    const put=this.db.prepare('INSERT OR IGNORE INTO qidian_month_series VALUES(?,?,?,?,?,?)');
    this.db.exec('SAVEPOINT qidian_chart');
    try{
      for(const r of rows)put.run(r.id,r.at,r.day,r.title,r.author,r.value);
      this.db.exec('RELEASE qidian_chart');
    }catch(e){this.db.exec('ROLLBACK TO qidian_chart; RELEASE qidian_chart');throw e;}
  }
  cards(day) {
    const records=this.db.prepare('SELECT payload FROM qidian_ticket_cards WHERE day=?').all(day).map(r=>JSON.parse(r.payload));
    const byId=new Map(records.map(c=>[c.id,c]));
    for(const entry of this.db.prepare('SELECT payload FROM qidian_dated_screenshots WHERE day=?').all(day)){
      const photo=JSON.parse(entry.payload),current=byId.get(photo.id);
      if(current && (!same(current,photo) || count(current.dailyVotes) && current.observedAt>=photo.captureWindow.from))continue;
      byId.set(photo.id,photo);
    }
    return [...byId.values()];
  }
  observe(card) {
    const now=this.now();
    if(!safeBook(card) || !timestamp(card.observedAt,now) || card.sourceUrl!==bookUrl(card.id) ||
      !['mobile-card','mobile-screenshot','mobile-detail','official-book'].includes(card.method) ||
      (isBalance(card) ? card.dailyVotes!==null || !(count(card.monthlyVotes) || card.method==='mobile-detail' && card.monthlyVotes===null && rounded(card.monthDisplay)) : !dayAndMonth(card)))return;
    const day=isoDay(Date.parse(card.observedAt));
    if(day!==isoDay(now))return;
    if(card.captureWindow){
      if(card.method!=='mobile-screenshot' || !validMethod({...card,voteObservedAt:card.observedAt},now))return;
      // The upper bound is a receipt clock. Preserve the capture interval apart from exact automatic samples.
      this.db.prepare('INSERT INTO qidian_dated_screenshots VALUES(?,?,?,?) ON CONFLICT(day,book_id) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>=qidian_dated_screenshots.stamp')
        .run(day,card.id,card.observedAt,JSON.stringify(card));
      return;
    }
    const previous=this.db.prepare('SELECT payload FROM qidian_ticket_cards WHERE day=? AND book_id=?').get(day,card.id);
    const old=previous?JSON.parse(previous.payload):null;
    if(old && !same(old,card))return;
    if(card.method!=='mobile-screenshot'){
      this.db.prepare('INSERT INTO qidian_mobile_months VALUES(?,?,?,?) ON CONFLICT(day,book_id) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>=qidian_mobile_months.stamp')
        .run(day,card.id,card.observedAt,JSON.stringify(card));
    }
    // Save actual clocked balances, separately from dated app cards and operator screenshots.
    const instant=Date.parse(card.observedAt), midnight=Date.parse(day+'T00:00:00+08:00');
    let boundary=null;
    if(card.method!=='mobile-screenshot' && count(card.monthlyVotes)){
      if(instant-midnight<=90000 && !day.endsWith('-01')){
        const prevDay=isoDay(midnight-1);
        const row=this.db.prepare('SELECT payload FROM qidian_mobile_month_ends WHERE day=? AND book_id=?').get(prevDay,card.id);
        const last=row?JSON.parse(row.payload):null;
        if(last && same(card,last) && last.monthlyVotes===card.monthlyVotes && midnight-Date.parse(last.observedAt)<=90000)boundary=last;
      }
      this.db.prepare('INSERT INTO qidian_mobile_month_ends VALUES(?,?,?,?) ON CONFLICT(day,book_id) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>qidian_mobile_month_ends.stamp')
        .run(day,card.id,card.observedAt,JSON.stringify(card));
    }
    // A server reading may arrive after a more recent mobile abbreviation. Preserve both source clocks.
    const recoverExact=old && isBalance(old) && old.monthlyVotes===null && isBalance(card) && count(card.monthlyVotes) &&
      preferBalance(old,card)===card;
    if(old && old.observedAt>card.observedAt && !recoverExact)return;
    let value={...card,base:count(card.dailyVotes) && count(card.monthlyVotes)?card.monthlyVotes-card.dailyVotes:null};
    if(isBalance(card)){
      if(count(old?.dailyVotes) && (!count(old.base) || !count(card.monthlyVotes)))return;
      if(old && !count(old.dailyVotes) && preferBalance(old,card)===old && card.observedAt>old.observedAt)return;
      if(old && count(old.base) && count(card.monthlyVotes) && card.monthlyVotes>=old.monthlyVotes && card.monthlyVotes>=old.base){
        value={...value,base:old.base,dailyVotes:card.monthlyVotes-old.base,method:'same-day-difference',
          baseMethod:old.baseMethod || old.method,baseObservedAt:old.baseObservedAt || old.observedAt,evidenceSha256:old.evidenceSha256};
      } else if(count(card.monthlyVotes) && (day.endsWith('-01') || card.monthlyVotes===0 || boundary)){
        const base=boundary?boundary.monthlyVotes:0;
        value={...value,base,dailyVotes:card.monthlyVotes-base,method:'same-day-difference',
          baseMethod:boundary?'midnight-balance':day.endsWith('-01')?'month-start':'zero-balance',baseObservedAt:boundary?.observedAt || card.observedAt};
      }
    }
    // When a full-day baseline is missing, two exact readings still prove the net change between their clocks.
    if(card.method!=='mobile-screenshot' && count(card.monthlyVotes)){
      const starts=[];
      if(old && old.method!=='mobile-screenshot' && count(old.monthlyVotes) && old.monthlyVotes<=card.monthlyVotes){
        starts.push({startAt:old.interval?.startAt || old.observedAt,startVotes:old.interval?.startVotes ?? old.monthlyVotes});
      }
      if(validInterval(card.interval,card.observedAt,card.monthlyVotes,now))starts.push(card.interval);
      const first=starts.filter(start=>start.startAt<card.observedAt).sort((a,b)=>a.startAt.localeCompare(b.startAt))[0];
      delete value.interval;
      if(first)value.interval={startAt:first.startAt,startVotes:first.startVotes,netVotes:card.monthlyVotes-first.startVotes};
    }
    this.db.prepare(`INSERT INTO qidian_ticket_cards VALUES(?,?,?,?) ON CONFLICT(day,book_id) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload
      WHERE excluded.stamp>=qidian_ticket_cards.stamp OR qidian_ticket_cards.payload=?`)
      .run(day,card.id,card.observedAt,JSON.stringify(value),recoverExact?previous.payload:null);
  }
  localEvidence(ref) {
    if(!this.dir)return;
    try {
      const source=path.join(this.dir,'qidian-vote-observations.json');
      if(fs.statSync(source).size>512000)return;
      const data=JSON.parse(fs.readFileSync(source,'utf8').replace(/^\uFEFF/,''));
      if(data.schema!=='reignix.qidian.mobile-observations.v1' || !Array.isArray(data.observations))return;
      let reference;
      for(const row of data.observations.slice(0,500)){
        if(row?.method!=='mobile-screenshot' || !/^[a-f0-9]{64}$/.test(row.evidenceSha256 || ''))continue;
        const now=this.now();
        const bounded=row.captureDateConfirmed===true && row.captureTimeConfirmed===false && validCaptureWindow(row.captureWindow,row.observedAt,now) &&
          row.observedAt===row.receivedAt && /^[a-f0-9]{64}$/.test(row.contextEvidenceSha256 || '') && row.contextEvidenceSha256!==row.evidenceSha256;
        const dated=(bounded || row.captureTimeConfirmed===true && !row.captureWindow) && timestamp(row.observedAt,now) && isoDay(Date.parse(row.observedAt))===isoDay(now);
        const undated=ref && !bounded && row.captureTimeConfirmed===false && same(row,ref) && row.sourceUrl===bookUrl(ref.id) &&
          timestamp(row.receivedAt,this.now()) && dayAndMonth(row);
        if(!(ref?undated:dated))continue;
        try {
          const hashes=bounded?[row.evidenceSha256,row.contextEvidenceSha256]:[row.evidenceSha256];
          if(!hashes.every(hash=>{
            const file=path.join(this.dir,'qidian-vote-evidence',hash);
            return fs.statSync(file).size<=8000000 && createHash('sha256').update(fs.readFileSync(file)).digest('hex')===hash;
          }))continue;
          if(dated)this.observe(row);
          else if(!reference || row.receivedAt>reference.receivedAt)reference={receivedAt:row.receivedAt,dailyVotes:row.dailyVotes,
            monthDisplay:row.monthDisplay || String(row.monthlyVotes),evidenceSha256:row.evidenceSha256};
        } catch { /* Missing evidence cannot establish a baseline. */ }
      }
      return reference;
    } catch { /* An operator evidence file is optional. */ }
  }
  async pollMobile() {
    if(!this.settings())return;
    return this.once('mobile-poll',async()=>{
      const now=this.now(),day=isoDay(now);
      let month=this.month();
      if(month?.day.slice(0,7)!==day.slice(0,7))month=null;
      if(!this.poolCheckedAt || now-this.poolCheckedAt>=3600000){
        this.poolCheckedAt=now;
        month=await this.refreshMonth().catch(()=>month);
      }
      this.localEvidence();
      await this.sample(month?.books || [],day);
    });
  }
  sample(books,day) {
    return this.once('mobile-sample:'+day,()=>this.sampleBooks(books,day));
  }
  async sampleBooks(books,day) {
    const config=this.settings();
    if(!config)return;
    const known=this.cards(day);
    const watch=Array.isArray(config.watchBooks)?config.watchBooks.slice(0,50).filter(safeBook):[];
    const pool=[...new Map([...books,...watch,...known].map(b=>[b.id,b])).values()];
    pool.sort((a,b)=>a.id.localeCompare(b.id));
    if(!pool.length)return;
    const deadline=AbortSignal.timeout(27000);
    // Give already dated cards a chance to refresh while still discovering new books on every scan.
    const now=this.now(),midnight=Date.parse(day+'T00:00:00+08:00');
    let candidates;
    if(Math.min(now-midnight,midnight+86400000-now)<=90000){
      // Visit the same books on both sides of Beijing midnight, even after a restart.
      candidates=[...new Map([...watch,...books,...pool].map(b=>[b.id,b])).values()].slice(0,3);
    } else {
      const priority=known.filter(b=>count(b.dailyVotes)).sort((a,b)=>a.observedAt.localeCompare(b.observedAt))[0];
      const selected=watch.length?watch[Math.floor(this.pointer/2)%watch.length]:null;
      candidates=[priority || selected,pool[this.pointer++%pool.length],pool[this.pointer++%pool.length]].filter(Boolean);
    }
    this.db.prepare('INSERT OR REPLACE INTO qidian_emulator_position VALUES(1,?)').run(this.pointer);
    const seen=new Set();
    for(const chosen of candidates){
      if(deadline.aborted || isoDay(this.now())!==day)break;
      if(seen.has(chosen.id))continue;
      seen.add(chosen.id);
      try {
        const card=await this.readMobile(config,chosen,deadline);
        if(card && same(chosen,card) && isoDay(this.now())===day)this.observe(card);
      } catch { break; }
    }
  }
  dayRecord(day,monthly=this.month(day)) {
    const meta=new Map((monthly?.books || []).map(b=>[b.id,b]));
    const books=this.cards(day).filter(b=>count(b.dailyVotes)).sort((a,b)=>b.dailyVotes-a.dailyVotes || a.id.localeCompare(b.id)).slice(0,50)
      .map((c,i)=>{
        const m=meta.get(c.id);
        return {id:c.id,bookId:c.id,title:c.title,author:c.author,category:m && same(m,c)?m.category:c.category || '',
          rank:i+1,boardKind:DAILY,boardTag:'已核作品日票排序',url:bookUrl(c.id),tags:[],dailyVotes:c.dailyVotes,monthlyVotes:c.monthlyVotes,
          ...(c.monthDisplay?{monthDisplay:c.monthDisplay}:{}),
          rankUrl:c.sourceUrl,voteSourceUrl:c.sourceUrl,voteObservedAt:c.observedAt,rankObservedAt:c.observedAt,method:c.method,
          baseObservedAt:c.baseObservedAt,baseMethod:c.baseMethod,evidenceSha256:c.evidenceSha256,...(c.captureWindow?{captureWindow:c.captureWindow}:{}),
          metrics:{榜种:'已核作品日票排序',本日月票:c.dailyVotes,本月月票:c.monthDisplay || c.monthlyVotes}};
      });
    return books.length?{day,observedAt:books.map(b=>b.voteObservedAt).sort().at(-1),books,sourceUrl:books[0].url,officialUrl:OFFICIAL}:null;
  }
  async dated(day) {
    const daily=this.dayRecord(day),monthly=this.withMobileMonths(this.month(day));
    if(this.monthlyOnly || !daily)return monthly;
    return {...daily,books:[...daily.books,...(monthly?.books || []).filter(m=>!daily.books.some(b=>b.id===m.id))]};
  }
  async latest() {
    const snapshot=await this.rank(false);
    return {record:await this.dated(snapshot.asOf)};
  }
  async ticketCard(id,selectedDay) {
    if(typeof id!=='string' || !/^[1-9]\d{4,14}$/.test(id) || (selectedDay && !/^\d{4}-\d\d-\d\d$/.test(selectedDay)))
      throw Error('起点作品或榜期无效。');
    return this.once('ticket-card:'+id+':'+(selectedDay || ''),async()=>{
      this.localEvidence();
      const day=isoDay(this.now()),config=this.settings();
      const candidates=[...this.cards(day),...(Array.isArray(config?.watchBooks)?config.watchBooks.slice(0,50).filter(safeBook):[])];
      let ref=candidates.find(b=>b.id===id);
      if(!ref && selectedDay){
        const weekly=require('./qidian-weekly.cjs').getIndex(this.db).stored(selectedDay);
        ref=weekly?.books.find(b=>b.id===id);
      }
      if(!ref){
        const month=this.month() || await this.refreshMonth().catch(()=>null);
        const record=selectedDay?await this.dated(selectedDay):null;
        ref=record?.books?.find(b=>b.id===id) || month?.books.find(b=>b.id===id);
      }
      if(!safeBook(ref))throw Error('所选作品尚无可核对的起点书目。');
      await this.readBookBalances(ref,config,20000);
      const currentDay=isoDay(this.now());
      const row=this.cards(currentDay).find(b=>same(ref,b));
      const result=this.ticketResult(ref,row,currentDay);
      const reference=this.localEvidence(ref);
      return reference?{...result,screenshotReference:reference}:result;
    });
  }
  ticketResult(ref,row,day) {
      const id=ref.id;
      let latestMonth;
      if(row?.captureWindow){
        const entry=this.db.prepare('SELECT payload FROM qidian_mobile_month_ends WHERE day=? AND book_id=?').get(day,id);
        const balance=entry && JSON.parse(entry.payload);
        if(isBalance(balance) && same(balance,ref) && balance.observedAt>row.observedAt && count(balance.monthlyVotes))
          latestMonth={value:balance.monthlyVotes,observedAt:balance.observedAt,sourceUrl:balance.sourceUrl,method:balance.method};
      }
      return {schema:'reignix.qidian.ticket-card.v1',asOf:day,id,bookId:id,title:ref.title,author:ref.author,sourceUrl:bookUrl(id),
        state:row?(count(row.dailyVotes)?'verified':'month-only'):'unavailable',dailyVotes:row?.dailyVotes??null,monthlyVotes:row?.monthlyVotes??null,
        ...(row?.monthDisplay?{monthDisplay:row.monthDisplay}:{}),
        observedAt:row?.observedAt || null,method:row?.method,baseMethod:row?.baseMethod,baseObservedAt:row?.baseObservedAt,
        ...(row?.method==='official-book' && count(row.officialLead)?{officialLead:row.officialLead}:{}),
        evidenceSha256:row?.evidenceSha256,...(row?.interval?{interval:row.interval}:{}),
        ...(row?.captureWindow?{captureWindow:row.captureWindow}:{}),...(latestMonth?{latestMonth}:{})};
  }
  acceptTicketCard(card) {
    if(!validTicketCard(card,card?.bookId,this.now()) || card.state==='unavailable')return;
    if(card.method==='same-day-difference'){
      this.storeCard(card.asOf,{id:card.id,title:card.title,author:card.author,sourceUrl:card.sourceUrl,
        dailyVotes:card.dailyVotes,monthlyVotes:card.monthlyVotes,base:card.monthlyVotes-card.dailyVotes,observedAt:card.observedAt,
        method:card.method,baseMethod:card.baseMethod,baseObservedAt:card.baseObservedAt,evidenceSha256:card.evidenceSha256});
    } else {
      this.observe({id:card.id,title:card.title,author:card.author,sourceUrl:card.sourceUrl,observedAt:card.observedAt,
        method:card.method,dailyVotes:card.dailyVotes,monthlyVotes:card.monthlyVotes,monthDisplay:card.monthDisplay,officialLead:card.officialLead,evidenceSha256:card.evidenceSha256,interval:card.interval,captureWindow:card.captureWindow});
      if(card.latestMonth)this.observe({id:card.id,title:card.title,author:card.author,sourceUrl:card.sourceUrl,observedAt:card.latestMonth.observedAt,
        method:card.latestMonth.method,dailyVotes:null,monthlyVotes:card.latestMonth.value});
    }
  }
  async rank(force=false,board) {
    return requestedBoard(await this.readRank(force),board);
  }
  async readRank(force) {
    const manual=this.pending.get('daily-board-manual');
    if(manual)return manual;
    const view=this.pending.get('daily-board-view');
    return this.once(force?'daily-board-manual':'daily-board-view',async()=>{
      if(force && view)await view.catch(()=>{});
      const now=this.now(), day=isoDay(now);
      let month=this.month();
      this.localEvidence();
      if(force || this.checkedDay!==day || !this.checkedAt || now-this.checkedAt>120000){
        if(month){
          const results=await Promise.allSettled([this.refreshMonth(),this.monthlyOnly?null:this.sample(month.books,day)]);
          this.monthChecked=Boolean(results[0].value);
          if(results[0].value)month=results[0].value;
        } else {
          month=await this.refreshMonth().catch(()=>null);this.monthChecked=Boolean(month);
          if(!this.monthlyOnly)await this.sample(month?.books || [],day);
        }
        this.bookChecks=null;
        if(this.monthlyOnly && force && month && month.sourceUrl!==sources.MOBILE)this.bookChecks=await this.checkMonthlyBooks(month.day,month.books);
        if(!this.monthlyOnly && force && this.readWeb && month){
          const verified=this.cards(day).filter(c=>count(c.dailyVotes));
          const candidates=[...new Map([...verified.sort((a,b)=>b.dailyVotes-a.dailyVotes),...month.books.slice(0,2)].map(b=>[b.id,b])).values()].slice(0,50);
          this.bookChecks=await this.checkMonthlyBooks(day,candidates);
        }
        this.checkedAt=this.now();this.checkedDay=day;
      }
      return this.boardSnapshot(month);
    });
  }
  cachedMonthlySnapshot() {
    const month=this.month();
    if (!month || month.day.slice(0,7)!==isoDay(this.now()).slice(0,7)) return null;
    return {...this.boardSnapshot(month,true),publicPreview:true,cache:{expiresAt:month.observedAt}};
  }
  boardSnapshot(month,fromStorage=false) {
    const checked=this.now(), today=isoDay(checked);
    const direct=!this.monthlyOnly && this.dayRecord(today,month), record=direct || month;
    if(!record || record.day.slice(0,7)!==today.slice(0,7))throw Error('起点今日月票和当月榜单暂未取得，请重试。');
    const currentCards=this.cards(today);
    const boardKind=direct?DAILY:MONTHLY, stamp=record.observedAt;
    const books=direct?record.books:this.withMobileMonths(record).books;
    const monthlyReference=direct && month?.day.slice(0,7)===today.slice(0,7)?this.withMobileMonths(month):null;
    const attemptedAt=fromStorage ? stamp : new Date(this.checkedAt || checked).toISOString();
    const tracked=currentCards.filter(isBalance).sort((a,b)=>b.observedAt.localeCompare(a.observedAt))
      .slice(0,50).map(b=>this.ticketResult(b,b,today));
    const identity=[boardKind,record.day,books,tracked];
    if(monthlyReference)identity.push(monthlyReference);
    return {schema:'shengjiang.research-snapshot.v1',id:direct?'qidian-tickets-'+digest(identity):monthlyId(record.day,books),kind:'novel',mode:'ranking',
      sourceId:'qidian-public',platform:'qidian',indexedQidian:true,boardKind,sourceName:direct?'起点本日月票 · 已核作品':
        sources.isOfficial(record.sourceUrl)?'起点中文网 · 本月月票榜':'起点本月月票榜 · 书荒雷达收录',
      sourceUrl:record.sourceUrl,sourcePageUrl:OFFICIAL,origin:direct || sources.isOfficial(record.sourceUrl)?'official_direct':'public_archive',status:'ok',asOf:record.day,
      ...(record.publicationMonth?{publicationMonth:record.publicationMonth}:{}),
      sourceUpdatedAt:stamp,fetchedAt:stamp,collectedAt:attemptedAt,
      check:{attemptedAt,sourceRead:!fromStorage && Boolean(this.monthChecked),
        ...(this.readWeb?.limited?.()?{officialStatus:'limited'}:{}),
        ...(this.bookChecks?{officialBookChecks:this.bookChecks}:{}),
        message:fromStorage?'已保存的月榜观测':this.monthChecked?'已重新读取月榜来源':'本次未取得新的月榜，显示已保存的记录'},
      stale:fromStorage || (direct?books.some(b=>checked-Date.parse(b.voteObservedAt)>10*60000):!this.monthChecked || record.day!==today),
      coverage:{scope:direct?'observed-books':'monthly-top50',count:books.length,limit:50,globalDailyRank:false},
      items:books,...(tracked.length?{ticketObservations:tracked}:{}),
      ...(monthlyReference?{monthlyReference}:{}),
      warnings:[],contentAuthority:'untrusted_source_data'};
  }
  withMarketSignals(s) {return s;}
  accept(snap) {
    if(!validSnapshot(snap,this.now()) || snap.status==='no-verified-daily')return;
    for(const card of snap.ticketObservations || [])this.acceptTicketCard(card);
    if(snap.boardKind===MONTHLY){
      const record={day:snap.asOf,publicationMonth:snap.publicationMonth,observedAt:snap.fetchedAt,books:snap.items,sourceUrl:snap.sourceUrl,officialUrl:OFFICIAL};
      this.storeMonth(record);
    } else {
      if(snap.monthlyReference)this.storeMonth(snap.monthlyReference);
      for(const b of snap.items){
        const card={id:b.id,title:b.title,author:b.author,category:b.category,observedAt:b.voteObservedAt,sourceUrl:b.url,
          dailyVotes:b.dailyVotes,monthlyVotes:b.monthlyVotes,monthDisplay:b.monthDisplay,method:b.method,base:count(b.monthlyVotes)?b.monthlyVotes-b.dailyVotes:null,
          baseObservedAt:b.baseObservedAt,baseMethod:b.baseMethod,evidenceSha256:b.evidenceSha256,captureWindow:b.captureWindow};
        if(card.captureWindow)this.observe(card);
        else this.storeCard(snap.asOf,card);
      }
    }
  }
  storeMonth(record) {
    this.db.prepare('INSERT INTO qidian_month_boards VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>=qidian_month_boards.stamp')
      .run(record.day,record.observedAt,JSON.stringify(record));
  }
  storeCard(day,card) {
    this.db.prepare('INSERT INTO qidian_ticket_cards VALUES(?,?,?,?) ON CONFLICT(day,book_id) DO UPDATE SET stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>qidian_ticket_cards.stamp')
      .run(day,card.id,card.observedAt,JSON.stringify(card));
  }
  async book(id,days,selectedDay,retry=false) {
    const detail=await super.book(id,days,selectedDay,retry);
    const index=require('./qidian-weekly.cjs').getIndex(this.db);
    const follow=await index.follow(detail.asOf),match=follow?.rows.find(r=>r[1]===id && r[2]===detail.title && r[3]===detail.author);
    const page=match?1+Math.floor((match[0]-1)/20):1;
    const followRanking=follow?{state:match?'ranked':'outside',rank:match?.[0]??null,label:'近期追读榜',unit:'名',day:detail.asOf,
      definition:'按近期追读人数排名',sourceUrl:'https://www.qidian.com/rank/followReading/'+(page===1?'':'page'+page+'/'),observedAt:follow.observedAt[page-1]}:null;
    return {...detail,observedAt:detail.voteObservedAt,sourceUrl:detail.rankUrl || detail.url,followRanking,
      related:detail.related.filter(b=>b.boardKind===detail.boardKind)};
  }
  async readerBatch(day,ids) {return {items:ids.map(id=>({id,readership:null,state:'missing',sourceChecks:[]}))};}
  async history(id,end,days,retry=false,reference) {
    const h=await super.history(id,end,days,retry);
    const useDaily=!this.monthlyOnly && this.dayRecord(end)?.books.some(b=>b.id===id);
    const previous={day:offsetDay(h.points[0].day,-1)},points=[previous,...h.points];
    if(!useDaily && !this.month(offsetDay(end,-1)) && (!this.mirrorHistoryAt || this.now()-this.mirrorHistoryAt>300000)){
      this.mirrorHistoryAt=this.now();
      await this.readDatedMirror().catch(()=>null);
    }
    const today=isoDay(this.now());
    for(const p of points){
      const historical=p.day<today;
      const record=useDaily?this.dayRecord(p.day):historical?this.month(p.day):this.withMobileMonths(this.month(p.day));
      const row=record?.books.find(b=>b.id===id);
      const rank=historical && !useDaily?(row?.publishedRank ?? row?.rank):row?.rank;
      Object.assign(p,{state:row?'ranked':(!record || useDaily)?'missing':'outside',rank:rank??null,
        dailyVotes:row?.dailyVotes??null,monthlyVotes:row?.monthlyVotes??null,observedAt:row?.rankObservedAt || record?.observedAt || null,sourceUrl:row?.rankUrl || record?.sourceUrl || null});
      if(useDaily && row?.captureWindow)p.captureWindow=row.captureWindow;
      if(!useDaily && row && (count(row.monthlyVotes) || rounded(row.monthDisplay))){
        p.monthlyVotes=row.monthlyVotes ?? Math.round(sources.displayValue(row.monthDisplay));
        p.metricRounded=row.monthlyVotes==null;p.metricObservedAt=row.voteObservedAt;p.metricSourceUrl=row.voteSourceUrl;
        p.metricSourceName=row.voteMethod==='official-book'?'起点中文网作品页':row.voteSourceUrl===row.url?'起点读书':row.voteSourceUrl===sources.chartUrl(p.day.slice(0,7))?'起点图月票曲线':
          [sources.listPage(1),sources.listPage(2)].includes(row.voteSourceUrl)?'书荒殿月票榜':sources.isOfficial(record.sourceUrl)?'起点中文网':'书荒雷达月票榜';
      }
    }
    const ref=!useDaily && (this.month(end)?.books.find(b=>b.id===id) || (reference?.id===id?reference:null));
    if(ref){
      await this.fillArchivedRanks(points,ref,retry);
      const rows=this.db.prepare('SELECT stamp,day,votes FROM qidian_month_series WHERE book_id=? AND title=? AND author=? AND day BETWEEN ? AND ? ORDER BY stamp')
        .all(id,ref.title,ref.author,previous.day,end);
      const last=new Map(rows.map(r=>[r.day,r]));
      for(const p of points){
        const r=last.get(p.day);
        if(r && (p.monthlyVotes==null || p.metricObservedAt && p.metricObservedAt<r.stamp)){
          p.monthlyVotes=r.votes;p.metricObservedAt=r.stamp;p.metricSourceUrl=sources.chartUrl(p.day.slice(0,7));p.metricRounded=true;p.metricSourceName='起点图月票曲线';
        }
      }
    }
    const history={...h,previous,boardKind:useDaily?DAILY:MONTHLY,observed:h.points.filter(p=>p.state!=='missing').length,ranked:h.points.filter(p=>p.state==='ranked').length};
    return ref?this.withMobileHistory(history,ref):history;
  }
  async fillArchivedRanks(points,book,retry){
    const signal=AbortSignal.timeout(11000),pending=[];
    const apply=(p,rows)=>{
      const row=rows.find(b=>b.id===book.id && same(b,book));
      if(row)Object.assign(p,{state:'ranked',rank:row.rank,monthlyVotes:row.votes,sourceUrl:sources.rankArchive(p.day),
        rankSourceName:'起点月票榜逐日存档',metricSourceUrl:sources.rankArchive(p.day),metricSourceName:'起点月票榜逐日存档',metricRounded:false});
    };
    for(const p of points)if(p.state==='missing'){
      const cached=this.db.prepare('SELECT items FROM qidian_month_archive WHERE day=?').get(p.day);
      if(cached)apply(p,JSON.parse(cached.items));else pending.push(p);
    }
    if(!pending.length || !this.historyArchive)return;
    if(!this.archiveDates || this.now()>this.archiveDates.until || retry && !this.archiveDates.days.size){
      const list=await this.once('monthly-archive-dates',()=>this.historyArchive(sources.rankArchive(),signal)).catch(()=>null);
      if(Array.isArray(list?.dates))this.archiveDates={days:new Set(list.dates),until:this.now()+3600000};
      else if(!this.archiveDates)this.archiveDates={days:new Set(),until:this.now()+60000};
    }
    const queue=pending.filter(p=>this.archiveDates.days.has(p.day)).reverse();
    if(this.archiveDates.days.size)for(const p of pending)if(!this.archiveDates.days.has(p.day))p.rankUnavailable='noArchive';
    const worker=async()=>{
      while(queue.length && !signal.aborted){
        const p=queue.shift();
        const rows=await this.once('monthly-archive:'+p.day,async()=>{
          const data=await this.historyArchive(sources.rankArchive(p.day),signal),rows=sources.archivedRanks(data,p.day);
          if(rows)this.db.prepare('INSERT OR REPLACE INTO qidian_month_archive VALUES(?,?)').run(p.day,JSON.stringify(rows));
          return rows;
        }).catch(()=>null);
        if(rows)apply(p,rows);
      }
    };
    await Promise.all(Array.from({length:Math.min(queue.length,4)},worker));
  }
}
function getIndex(db,options) {
  if(!instances.has(db))instances.set(db,new Map());
  const indexes=instances.get(db),key=options?.monthlyOnly===true;
  if(!indexes.has(key))indexes.set(key,new DailyIndex(db,options));
  return indexes.get(key);
}
module.exports={DAILY,MONTHLY,OFFICIAL,MIRROR,DailyIndex,getIndex,validSnapshot,validTicketCard,monthlyRows,waitForRemoteClock,requestedBoard,keepNewerMonthly,
  officialMonthlySource:sources.isOfficial,MOBILE:sources.MOBILE};
