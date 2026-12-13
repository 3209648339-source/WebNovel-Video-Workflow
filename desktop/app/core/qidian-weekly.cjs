'use strict';

const {createHash} = require('node:crypto');
const {QidianIndex,isoDay,offsetDay} = require('./qidian-index.cjs');
const seed = require('./qidian-weekly-seed.json');
const OFFICIAL = 'https://www.qidian.com/rank/recom/';
const BOARD = 'weekly-recom';
const FOLLOW = 'https://www.qidian.com/rank/followReading/';
const followPage = p => FOLLOW + (p===1?'':'page'+p+'/');
const label = '起点周推荐榜';
const instances = new WeakMap();
const officialPage = page => OFFICIAL + (page === 1 ? '' : 'page'+page+'/');
const mirrorPage = page => 'https://leida.lzys.cc/qidian/rankings/?channel=overall&rank_type=recom'+(page===1?'':'&page='+page);
const indexPage = p => 'https://leida.lzys.cc/qidian/rankings/?channel=overall&rank_type=readindex'+(p===1?'':'&page='+p);
const bookUrl = id => 'https://www.qidian.com/book/'+id+'/';

function weekStart(day) { return offsetDay(day,-((new Date(day+'T00:00:00Z').getUTCDay()+6)%7)); }
function plain(value) {
  return String(value || '').replace(/<[^>]+>/g,'').replace(/&nbsp;|&#160;/gi,' ').replace(/&quot;/g,'"')
    .replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();
}
function attr(tag,name) {
  return plain(tag?.match(new RegExp('\\s'+name+'\\s*=\\s*["\\x27]([^"\\x27]*)["\\x27]','i'))?.[1]);
}
function classElement(html, tag, name) {
  const pattern = new RegExp('<'+tag+'\\b([^>]*)>([\\s\\S]*?)</'+tag+'>','gi');
  for (const m of html.matchAll(pattern))
    if (attr(' '+m[1],'class').split(/\s+/).includes(name)) return {tag:m[1],text:plain(m[2])};
}
function row(rank,id,title,author,category,weeklyVotes,observedAt,rankUrl) {
  return {rank,id,bookId:id,title,author,category,tags:[],url:bookUrl(id),boardTag:'周推荐榜',boardKind:BOARD,
    weeklyVotes,rankObservedAt:observedAt,rankUrl,voteObservedAt:weeklyVotes===null?null:observedAt,
    voteSourceUrl:weeklyVotes===null?null:rankUrl,metrics:{榜种:'周推荐榜',周推荐票:weeklyVotes}};
}
function officialRows(html,page,stamp) {
  if (!/本周作品推荐票数排行/.test(plain(html)) || !/<th\b[^>]*>\s*推荐\s*<\/th>/i.test(html)) return [];
  const active = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].filter(m=>attr(' '+m[1],'class').split(/\s+/).includes('act'));
  if (!active.some(m=>attr(' '+m[1],'data-rank-type')==='1' && plain(m[2]).includes('周榜')) ||
      !active.some(m=>attr(' '+m[1],'data-chanid')==='-1')) return [];
  const rows=[];
  for(const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const s=tr[1], name=classElement(s,'a','name'), votes=classElement(s,'td','month')?.text.replace(/,/g,'');
    if(!name || !/^\d+$/.test(votes || '')) continue;
    const rank=Number(/class=["'][^"']*\brank-tag\b[^"']*["'][^>]*>\s*(\d+)/i.exec(s)?.[1]);
    const id=attr(' '+name.tag,'data-bid');
    let url;
    try {url=new URL(attr(' '+name.tag,'href'),OFFICIAL);} catch {return [];}
    if (url.origin!=='https://www.qidian.com' || url.pathname.replace(/\/?$/,'/')!=='/book/'+id+'/') return [];
    rows.push(row(rank,id,name.text,classElement(s,'a','author')?.text,classElement(s,'a','type')?.text.replace(/^「|」$/g,''),Number(votes),stamp,officialPage(page)));
  }
  return rows;
}
function followRows(html) {
  if(!/<h3\b[^>]*>[\s\S]{0,160}?近期追读人数排行[\s\S]{0,100}?<\/h3>/i.test(html)) return [];
  const rows=[];
  for(const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells=tr[1],name=classElement(cells,'a','name'),author=classElement(cells,'a','author');
    if(!name || !author) continue;
    const n=Number(/class=["'][^"']*\brank-tag\b[^"']*["'][^>]*>\s*(\d+)/i.exec(cells)?.[1]);
    const id=attr(' '+name.tag,'data-bid');
    const href=attr(' '+name.tag,'href');
    if(!/^[1-9]\d{4,14}$/.test(id) || !href || new URL(href,FOLLOW).href.replace(/\/?$/,'/')!==bookUrl(id)) return [];
    rows.push([n,id,name.text,author.text]);
  }
  return rows;
}
function verifiedFollow(value) {
  if(value?.rows?.length!==50 || value.observedAt?.length!==3 || new Set(value.rows.map(r=>r[1])).size!==50) return false;
  const times=value.observedAt.map(Date.parse);
  return times.every(Number.isFinite) && times.every(t=>isoDay(t)===isoDay(times[0])) &&
    value.rows.every(([n,id,title,author],i)=>n===i+1 && /^[1-9]\d{4,14}$/.test(id) && !!title && !!author);
}
function mirrorRows(html,page,now) {
  const day=html.match(/数据更新于\s*(\d{4}-\d\d-\d\d) /)?.[1];
  if(!day || !Number.isFinite(Date.parse(day)) || weekStart(day)!==weekStart(isoDay(now))) return [];
  return require('./qidian-market-signals.cjs').boardRows(html,'recom',page,day,new Date(now).toISOString(),now).map(b=>({
    ...row(b.rank,b.id,b.title,b.author,b.category,null,b.sourceUpdatedAt,mirrorPage(page)), abstract:b.abstract
  }));
}
function validBooks(books) {
  if(!Array.isArray(books) || books.length!==50 || new Set(books.map(b=>b?.id)).size!==50) return false;
  return books.every((b,i)=>b && b.rank===i+1 && /^[1-9]\d{4,14}$/.test(b.id) && b.bookId===b.id &&
    typeof b.title==='string' && b.title.trim() && typeof b.author==='string' && b.author.trim() && typeof b.category==='string' && b.category.trim() && b.url===bookUrl(b.id) &&
    b.boardKind===BOARD && (b.rankUrl===officialPage(1+Math.floor(i/20)) || b.rankUrl===mirrorPage(1+Math.floor(i/20))) &&
    Number.isFinite(Date.parse(b.rankObservedAt)) && (b.weeklyVotes===null || (Number.isSafeInteger(b.weeklyVotes) && b.weeklyVotes>=0 &&
      Number.isFinite(Date.parse(b.voteObservedAt)) && weekStart(isoDay(Date.parse(b.voteObservedAt)))===weekStart(isoDay(Date.parse(b.rankObservedAt))) &&
      [1,2,3].some(p=>b.voteSourceUrl===officialPage(p)) && (b.rankUrl!==officialPage(1+Math.floor(i/20)) ||
       (b.voteObservedAt===b.rankObservedAt && (!i || books[i-1].weeklyVotes>=b.weeklyVotes))))));
}
function record(books,sourceUrl) {
  if(!validBooks(books) || ![OFFICIAL,mirrorPage(1)].includes(sourceUrl) || books.some((b,i)=>b.rankUrl!==(sourceUrl===OFFICIAL?officialPage:mirrorPage)(1+Math.floor(i/20)) || (sourceUrl===OFFICIAL && b.weeklyVotes===null))) throw Error('起点周推荐榜的分页、原名次或作品未能完整核对。');
  const times=books.map(b=>Date.parse(b.rankObservedAt)), first=Math.min(...times);
  if(Math.max(...times)-first>86400000 || books.some(b=>weekStart(isoDay(Date.parse(b.rankObservedAt)))!==weekStart(isoDay(first)))) throw Error('分页不属于同一周榜。');
  return {boardKind:BOARD,day:isoDay(first),observedAt:new Date(first).toISOString(),weekStart:weekStart(isoDay(first)),sourceUrl,officialUrl:OFFICIAL,books};
}
function isWeekly(snapshot,now) {
  if(snapshot?.boardKind!==BOARD || snapshot.indexedQidian!==true) return false;
  try {
    const r=record(snapshot.items,snapshot.sourceUrl);
    return r.day===snapshot.asOf && r.weekStart===snapshot.weekStart && r.observedAt===snapshot.fetchedAt &&
      (now===undefined || (r.weekStart===weekStart(isoDay(now)) && snapshot.items.every(b=>Date.parse(b.rankObservedAt)<=now+60000)));
  } catch { return false; }
}
async function loadPage(url,fetcher=fetch) {
  const r=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(8500),headers:{accept:'text/html'}});
  if(r.status!==200){await r.body?.cancel();throw Error('本次未取得公开榜单。');}
  const chunks=[];let bytes=0;
  for await(const chunk of r.body){bytes+=chunk.length;if(bytes>1600000)throw Error('榜单页面过大。');chunks.push(chunk);}
  return Buffer.concat(chunks).toString('utf8');
}
class WeeklyIndex extends QidianIndex {
  constructor(db,options={}) {
    super(db,options);
    this.page=options.weeklyPage || (url=>loadPage(url,options.fetcher));
    db.exec('CREATE TABLE IF NOT EXISTS qidian_weekly_days (day TEXT PRIMARY KEY, observed_at TEXT NOT NULL, payload TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS qidian_follow_days (day TEXT PRIMARY KEY, observed_at TEXT NOT NULL, payload TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS qidian_reading_index_days (day TEXT PRIMARY KEY, observed_at TEXT NOT NULL, payload TEXT NOT NULL)');
    if(verifiedFollow(seed.following) && Date.parse(seed.following.observedAt[2])<=this.now()) this.saveFollow(seed.following);
    const initial=record(seed.rows.map(([n,id,t,a,g,v])=>row(n,id,t,a,g,Number(v),seed.observedAt,officialPage(1+Math.floor((n-1)/20)))),OFFICIAL);
    if(Date.parse(seed.observedAt)<=this.now() && !this.stored(initial.day)) this.save(initial);
  }
  stored(day) {
    const entry=day?this.db.prepare('SELECT payload FROM qidian_weekly_days WHERE day=?').get(day):
      this.db.prepare('SELECT payload FROM qidian_weekly_days ORDER BY day DESC LIMIT 1').get();
    return entry?JSON.parse(entry.payload):null;
  }
  save(value) {
    this.db.prepare('INSERT INTO qidian_weekly_days VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,payload=excluded.payload WHERE excluded.observed_at>=qidian_weekly_days.observed_at')
      .run(value.day,value.observedAt,JSON.stringify(value));
  }
  async source(primary,now) {
    const stamp=new Date(now).toISOString();
    const pages=await Promise.all([1,2,3].map(async p=>{
      const html=await this.page(primary?officialPage(p):mirrorPage(p));
      const rows=primary?officialRows(html,p,stamp):mirrorRows(html,p,now);
      if(rows.length<(p===3?10:20) || rows.length>20 || rows.some((b,i)=>b.rank!==(p-1)*20+i+1)) throw Error('分页不完整。');
      return rows;
    }));
    return record(pages.flat().slice(0,50),primary?OFFICIAL:mirrorPage(1));
  }
  async latest(force=false) {
    return this.once('weekly',async()=>{
      const now=this.now(),week=weekStart(isoDay(now));
      let previous=this.stored();
      if(previous?.weekStart!==week || Date.parse(previous.observedAt)>now+60000) previous=null;
      if(!force && this.lastCheck && previous && now-this.lastCheck<300000)
        return {record:previous,checkedAt:this.lastCheck,failed:this.lastCheckFailed};
      const results=await Promise.allSettled([this.source(true,now),this.source(false,now)]);
      const primary=results[0].value, mirror=results[1].value;
      if(mirror && previous && mirror.day<previous.day) this.save(mirror);
      const evidence=[previous,primary].filter(Boolean);
      const value=[previous,primary,mirror].filter(Boolean).sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt) || Number(b.sourceUrl===OFFICIAL)-Number(a.sourceUrl===OFFICIAL))[0];
      if(!value) throw Error('本周起点推荐榜暂未取得，请稍后刷新。');
      const metadata=new Map((mirror?.books || []).map(b=>[b.id,b]));
      for(const b of value.books){
        const extra=metadata.get(b.id);
        if(!b.abstract && extra?.title===b.title && extra.author===b.author) b.abstract=extra.abstract;
        if(b.weeklyVotes!==null) continue;
        const match=evidence.flatMap(s=>s.books).filter(x=>x.id===b.id && x.title===b.title && x.author===b.author &&
          x.weeklyVotes!==null && x.voteObservedAt<=b.rankObservedAt).sort((a,c)=>c.voteObservedAt.localeCompare(a.voteObservedAt))[0];
        if(match) Object.assign(b,{weeklyVotes:match.weeklyVotes,voteObservedAt:match.voteObservedAt,voteSourceUrl:match.voteSourceUrl,metrics:{...b.metrics,周推荐票:match.weeklyVotes}});
      }
      this.save(value);
      this.lastCheck=now; this.lastCheckFailed=!primary && (!mirror || value!==mirror);
      return {record:value,checkedAt:now,failed:this.lastCheckFailed};
    });
  }
  saveFollow(value) {
    this.db.prepare('INSERT INTO qidian_follow_days VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,payload=excluded.payload WHERE excluded.observed_at>qidian_follow_days.observed_at')
      .run(isoDay(Date.parse(value.observedAt[0])),value.observedAt[0],JSON.stringify(value));
  }
  async follow(day) {
    const now=this.now();
    if(day===isoDay(now) && (!this.lastFollowCheck || now-this.lastFollowCheck>300000)) await this.once('following',async()=>{
      try {
        const pages=await Promise.all([1,2,3].map(async p=>{
          const h=await this.page(followPage(p)),rows=followRows(h);
          if(rows.length<(p===3?10:20) || rows.length>20 || rows.some(([rank],i)=>rank!==(p-1)*20+i+1)) throw Error('追读榜分页不完整。');
          return {rows,at:new Date(this.now()).toISOString()};
        }));
        const value={rows:pages.flatMap(p=>p.rows).slice(0,50),observedAt:pages.map(p=>p.at)};
        if(verifiedFollow(value)) this.saveFollow(value);
      } catch { /* Today's independently observed board remains available. */ }
      this.lastFollowCheck=this.now();
    });
    const saved=this.db.prepare('SELECT payload FROM qidian_follow_days WHERE day=?').get(day);
    return saved?JSON.parse(saved.payload):null;
  }
  async readingIndex(book,day) {
    const now=this.now();
    if(day>=offsetDay(isoDay(now),-7) && (!this.lastIndexCheck || now-this.lastIndexCheck>1800000)) await this.once('reading-index',async()=>{
      try {
        const pages=await Promise.all([1,2,3].map(async p=>{
          const html=await this.page(indexPage(p));
          const sourceDay=html.match(/数据更新于\s*(\d{4}-\d\d-\d\d) /)?.[1];
          if(!sourceDay || sourceDay<offsetDay(isoDay(now),-7) || sourceDay>isoDay(now)) throw Error('阅读指数榜日期不符。');
          const at=new Date(this.now()).toISOString();
          const rows=require('./qidian-market-signals.cjs').boardRows(html,'readindex',p,sourceDay,at,this.now());
          if(rows.length<(p===3?10:20))throw Error('阅读指数榜分页不完整。');
          return {day:sourceDay,stamp:rows[0].sourceUpdatedAt,rows:rows.map(b=>[b.rank,b.id,b.title,b.author])};
        }));
        const obs={day:pages[0].day,observedAt:pages.map(p=>p.stamp),rows:pages.flatMap(p=>p.rows).slice(0,50)};
        if(verifiedFollow(obs)) this.db.prepare('INSERT INTO qidian_reading_index_days VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,payload=excluded.payload WHERE excluded.observed_at>qidian_reading_index_days.observed_at')
          .run(obs.day,obs.observedAt[0],JSON.stringify(obs));
      } catch { /* Only complete dated public charts may be shown. */ }
      this.lastIndexCheck=this.now();
    });
    const saved=this.db.prepare('SELECT payload FROM qidian_reading_index_days WHERE day<=? AND day>=? ORDER BY day DESC LIMIT 1').get(day,offsetDay(day,-7));
    if(!saved) return null;
    const obs=JSON.parse(saved.payload),match=obs.rows.find(b=>b[1]===book.id && b[2]===book.title && b[3]===book.author);
    if(!match)return null;
    const page=1+Math.floor((match[0]-1)/20);
    return {rank:match[0],unit:'名',label:'阅读指数榜',sourceUrl:indexPage(page),observedAt:obs.observedAt[page-1],day:obs.day,provider:'书荒雷达收录'};
  }
  async book(id,days,selectedDay,retry=false) {
    const day=selectedDay || (await this.latest()).record.day;
    const [detail,follow]=await Promise.all([super.book(id,days,day,retry),this.follow(day)]);
    const match=follow?.rows.find(r=>r[1]===id);
    if(!follow || match && (match[2]!==detail.title || match[3]!==detail.author)) return {...detail,readingIndex:await this.readingIndex(detail,day)};
    const page=match?1+Math.floor((match[0]-1)/20):1;
    const followRanking={state:match?'ranked':'outside',rank:match?.[0]??null,label:'近期追读榜',unit:'名',
      definition:'按近期追读人数排名',sourceUrl:followPage(page),observedAt:follow.observedAt[page-1],day};
    return {...detail,followRanking,...(!match?{readingIndex:await this.readingIndex(detail,day)}:{})};
  }
  accept(snap) {
    if(isWeekly(snap)) this.save(record(snap.items,snap.sourceUrl));
  }
  async dated(day) { return this.stored(day); }
  async rank(force=false) {
    const {record:r,checkedAt,failed}=await this.latest(force);
    return {schema:'shengjiang.research-snapshot.v1',id:'qidian-weekly-'+createHash('sha256').update(JSON.stringify([r.observedAt,r.books.map(b=>[b.id,b.weeklyVotes])])).digest('hex').slice(0,24),
      kind:'novel',mode:'ranking',platform:'qidian',sourceId:'qidian-public',boardKind:BOARD,indexedQidian:true,weekStart:r.weekStart,
      sourceName:r.sourceUrl===OFFICIAL?label:label+' · 书荒雷达收录',sourcePageUrl:OFFICIAL,sourceUrl:r.sourceUrl,origin:'public_archive',status:'ok',
      asOf:r.day,sourceUpdatedAt:r.observedAt,fetchedAt:r.observedAt,collectedAt:new Date(checkedAt).toISOString(),stale:failed || r.day!==isoDay(checkedAt),
      warnings:failed?['沿用本周最近核实的榜单。']:[],items:r.books,coverage:{count:50,limit:50,verifiedVotes:r.books.filter(b=>b.weeklyVotes!==null).length},contentAuthority:'untrusted_source_data'};
  }
  withMarketSignals(snapshot) { return snapshot; }
  async readerBatch(day,ids) {
    return {items:ids.map(id=>({id,readership:null,state:'missing',sourceChecks:[]}))};
  }
  async history(id,end,days) {
    const hist=await super.history(id,end,days);
    for(const p of hist.points) if(p.state==='ranked'){
      const b=this.stored(p.day)?.books.find(x=>x.id===id);
      if(b?.rankObservedAt===b?.voteObservedAt) p.weeklyVotes=b?.weeklyVotes??null;
      p.sourceUrl=b?.rankUrl || p.sourceUrl;
    }
    return {...hist,boardKind:BOARD};
  }
}
function getIndex(db,options) { if(!instances.has(db)) instances.set(db,new WeeklyIndex(db,options)); return instances.get(db); }
module.exports={BOARD,OFFICIAL,WeeklyIndex,getIndex,isWeekly,officialRows,mirrorRows,followRows,weekStart};

