'use strict';

const {createHash}=require('node:crypto');
const {plain,day,offset,validDay}=require('./qimao-ranking.cjs');
const {isPackagedObservation,isPackagedSnapshot}=require('./bookstore-legacy-batches.cjs');

const ID='faloo-weekly-rewards';
const PLATFORM='faloo';
const BOARD=ID;
const NAME='飞卢·周打赏榜';
const METRIC='周打赏';
const UNIT='点';
const SCHEMA='reignix.faloo.weekly-rewards.v1';
const ORIGIN='https://b.faloo.com';
const MOBILE='https://wap.faloo.com';
const LIMIT=50;
const PAGE_SIZE=30;
const digits=id=>typeof id==='string' && /^[1-9]\d{2,10}$/.test(id);
const count=value=>Number.isSafeInteger(value) && value>=0;

function pageUrl(page){
  if(page!==1&&page!==2)throw Error('飞卢周打赏榜页码无效。');
  return ORIGIN+'/y_0_0_0_0_0_13_'+page+'.html';
}
const SOURCE=pageUrl(1);
const SNAPSHOT_PREFIX='faloo-weekly-reward-';

function bookUrl(bookId){
  if(!digits(bookId))throw Error('飞卢作品编号无效。');
  return MOBILE+'/'+bookId+'.html';
}
function chapterUrl(bookId,chapterId){
  bookUrl(bookId);
  if(!/^[1-9]\d{0,7}$/.test(chapterId))throw Error('飞卢章节编号无效。');
  return MOBILE+'/'+bookId+'_'+chapterId+'.html';
}
function catalogUrl(bookId){
  bookUrl(bookId);
  return MOBILE+'/booklist_'+bookId+'.html';
}
function desktopBookUrl(bookId){
  bookUrl(bookId);
  return ORIGIN+'/'+bookId+'.html';
}
function desktopChapterUrl(bookId,chapterId){
  chapterUrl(bookId,chapterId);
  return ORIGIN+'/'+bookId+'_'+chapterId+'.html';
}
function desktopCatalogUrl(bookId){
  bookUrl(bookId);
  return ORIGIN+'/html_'+Math.floor(Number(bookId)/1000)+'_'+bookId+'/';
}
function subscriptionUrl(bookId){
  bookUrl(bookId);
  return ORIGIN+'/buy_'+bookId+'.html';
}
function allowed(input){
  if(typeof input!=='string')return false;
  const catalog=input.match(/^https:\/\/b\.faloo\.com\/html_\d{1,8}_([1-9]\d{2,10})\/$/);
  return (
    input===pageUrl(1)||input===pageUrl(2)||
    /^https:\/\/wap\.faloo\.com\/(?:(?:booklist_)?[1-9]\d{2,10}|[1-9]\d{2,10}_[1-9]\d{0,7})\.html$/.test(input)||
    /^https:\/\/b\.faloo\.com\/[1-9]\d{2,10}(?:_[1-9]\d{0,7})?\.html$/.test(input)||
    /^https:\/\/b\.faloo\.com\/buy_[1-9]\d{2,10}\.html$/.test(input)||
    Boolean(catalog&&input===desktopCatalogUrl(catalog[1]))
  );
}

function weekStart(date){
  const utc=new Date(date+'T00:00:00Z');
  return offset(date,-((utc.getUTCDay()+6)%7));
}

async function read(url,fetchImpl=fetch){
  if(!allowed(url))throw Error('飞卢公开来源地址无效。');
  const response=await fetchImpl(url,{headers:{Accept:'text/html'},cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(12000)});
  if(!response.ok){
    const retryAfter=response.headers.get('retry-after') || '';
    const retryAfterAt=/^\d{1,8}$/.test(retryAfter)?Date.now()+Number(retryAfter)*1000:Date.parse(retryAfter);
    throw Object.assign(new Error('飞卢公开页面返回 HTTP '+response.status+'。'),{httpStatus:response.status,retryAfterAt});
  }
  if(response.url && response.url!==url)throw Error('飞卢公开页面跳转到其他地址。');
  const chunks=[];
  let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>4_000_000)throw Error('飞卢页面超出读取上限。');
    chunks.push(chunk);
  }
  const data=Buffer.concat(chunks);
  const head=data.toString('ascii',0,Math.min(data.length,4000));
  const utf8=/charset\s*=\s*["']?utf-?8\b/i.test(response.headers.get('content-type') || '') ||
    /charset\s*=\s*["']?utf-?8\b/i.test(head);
  return new TextDecoder(utf8?'utf-8':'gb18030').decode(data);
}

function bookCards(html,page){
  // The publisher lays visible books out in pairs. A full page can end with a single card.
  const error=()=>Error('飞卢榜单第 '+page+' 页作品列表结构不完整。');
  const start=/<div\b[^>]*\bid="BookContent"[^>]*>/i.exec(html);
  if(!start || !/\bclass="TwoBox02"/i.test(start[0]))throw error();
  const tags=/<\/?div\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let depth=1,previousEnd=start.index+start[0].length,cardStart=0,groupSize=0;
  tags.lastIndex=previousEnd;
  const cards=[];
  for(let tag;(tag=tags.exec(html));){
    if(depth<=2 && html.slice(previousEnd,tag.index).trim())throw error();
    const closing=tag[0][1]==='/';
    if(closing){
      if(depth===3)cards.push(html.slice(cardStart,tag.index));
      if(depth===2 && groupSize===0)throw error();
      if(--depth===0){
        if(!cards.length || cards.length>PAGE_SIZE)throw error();
        const pager=html.slice(tags.lastIndex).match(/<div\b[^>]*class="pageliste_body"[^>]*>([\s\S]*?)<\/div\s*>/i)?.[1] || '';
        const current=pager.match(/<span class="pagelist_curr">([^<]+)/)?.[1]?.trim();
        const otherPage=new URL(pageUrl(page===1?2:1)).pathname;
        if(current!==(page===1?'分页：首页':'[02]') || !pager.includes('href="'+otherPage+'"'))
          throw Error('飞卢周打赏榜分页标识或相邻页链接不符。');
        return cards;
      }
    } else {
      if(depth===1){
        if(!/\bclass="TwoBox02_01"/i.test(tag[0]))throw error();
        groupSize=0;
      }
      if(depth===2){
        if(!/\bclass="TwoBox02_02"/i.test(tag[0]) || ++groupSize>2)throw error();
        cardStart=tags.lastIndex;
      }
      depth++;
    }
    previousEnd=tags.lastIndex;
  }
  throw error();
}

function rows(html,page,observedAt,precedingCount=(page-1)*PAGE_SIZE){
  const url=pageUrl(page);
  if(!html.includes('<title>打赏排行榜_飞卢小说网</title>') ||
    !/<span[^>]*title="小说库_周打赏">小说库_周打赏小说<\/span>/u.test(html)){
    throw Error('飞卢周打赏排行榜不符。');
  }
  if(!Number.isInteger(precedingCount) || (page===1 ? precedingCount!==0 : precedingCount<1 || precedingCount>PAGE_SIZE))
    throw Error('飞卢前页可见作品数无效。');
  const chunks=bookCards(html,page);
  return chunks.map((chunk,index)=>{
    const book=chunk.match(/<h1\b[^>]*>\s*<a href="\/\/b\.faloo\.com\/([1-9]\d{2,10})\.html"[^>]*>([\s\S]{1,250}?)<\/a>/);
    const id=book?.[1],title=plain(book?.[2]);
    const authorCell=chunk.match(/<div class="TwoBox02_09">([\s\S]*?)<\/div>/)?.[1] || '';
    const author=plain(authorCell.match(/<a\b[^>]*>([\s\S]{1,200}?)<\/a>/)?.[1]);
    const category=plain(chunk.match(/<a href="\/\/b\.faloo\.com\/l_\d+_\d+_1\.html"[^>]*>([\s\S]{1,120}?)<\/a>/)?.[1]);
    const abstract=plain(chunk.match(/<div class="TwoBox02_06">\s*<a\b[^>]*>([\s\S]{1,3000}?)<\/a>/)?.[1]);
    const value=chunk.match(/<span>周打赏：(\d{1,15})<\/span>/)?.[1];
    const weeklyRewards=Number(value);
    const wordCountDisplay=chunk.match(/<span>字数：(\d{1,12}(?:\.\d{1,3})?(?:万|亿)?)<\/span>/)?.[1] || null;
    if(!digits(id)||!title||!author||!value||!count(weeklyRewards))
      throw Error('飞卢第 '+page+' 页第 '+(index+1)+' 条缺少同书身份或周打赏读数。');
    return {id,bookId:id,title,author,category,abstract,wordCountDisplay,url:bookUrl(id),rank:precedingCount+index+1,
      sourcePage:page,sourceIndex:index+1,
      sourceUrl:url,rankSourceUrl:url,rankObservedAt:observedAt,metricSourceUrl:url,metricObservedAt:observedAt,
      weeklyRewards,metricDisplay:String(weeklyRewards),trendPreview:[{observedAt,value:weeklyRewards,sourceUrl:url}],
      trendLabel:METRIC,trendUnit:UNIT,boardKind:BOARD,metrics:{[METRIC]:weeklyRewards}};
  });
}

function validPreview(row,period){
  const points=row.trendPreview;
  if(row.trendLabel!==METRIC||row.trendUnit!==UNIT||!Array.isArray(points)||points.length<1||points.length>18) return false;
  const last=points.at(-1);
  return last?.observedAt===row.metricObservedAt && last?.value===row.weeklyRewards && last?.sourceUrl===row.metricSourceUrl &&
    points.every((point,i)=>typeof point?.observedAt==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(point.observedAt) &&
      Number.isFinite(Date.parse(point.observedAt)) && count(point.value) && day(point.observedAt)>=period &&
      (point.sourceUrl===pageUrl(1)||point.sourceUrl===pageUrl(2)) &&
      (!i || points[i-1].observedAt<point.observedAt));
}

function valid(s){
  if(s?.schema!==SCHEMA||s.sourceId!==ID||s.platform!==PLATFORM||s.boardKind!==BOARD||s.sourceUrl!==SOURCE||
    !validDay(s.asOf)||!Number.isFinite(Date.parse(s.fetchedAt))||day(s.fetchedAt)!==s.asOf||
    s.period!==weekStart(s.asOf)||!(/^[a-f0-9]{64}$/.test(s.evidenceSha256 || ''))||
    s.id!==SNAPSHOT_PREFIX+s.asOf+'-'+s.evidenceSha256.slice(0,20)||
    s.sourcePositions!==LIMIT||!Array.isArray(s.items)||s.items.length!==LIMIT||isPackagedSnapshot(s))return false;
  const pageCounts=s.sourcePageCounts;
  if(pageCounts!==undefined && (!Array.isArray(pageCounts) || pageCounts.length!==2 ||
      !pageCounts.every(n=>Number.isInteger(n) && n>=1 && n<=PAGE_SIZE) || pageCounts[0]+pageCounts[1]<LIMIT))return false;
  const firstCount=pageCounts?.[0] ?? PAGE_SIZE;
  const ids=new Set();
  // Official rank follows page position. The reward shown in each row may already have changed.
  return s.items.every((row,index)=>{
    const page=index<firstCount?1:2;
    const pageIndex=index+1-(page===2?firstCount:0);
    if(!digits(row?.id)||row.id!==row.bookId||ids.has(row.id)||!row.title||!row.author||
      row.rank!==index+1||row.url!==bookUrl(row.id)||row.boardKind!==BOARD||
      !count(row.weeklyRewards)||isPackagedObservation(PLATFORM,row.id,row.metricObservedAt,row.weeklyRewards)||
      row.metricDisplay!==String(row.weeklyRewards)||!validPreview(row,s.period)||
      (pageCounts || row.sourcePage!=null || row.sourceIndex!=null) && (row.sourcePage!==page || row.sourceIndex!==pageIndex)||
      row.sourceUrl!==pageUrl(page)||row.metricSourceUrl!==row.sourceUrl||row.rankSourceUrl!==row.sourceUrl||
      !Number.isFinite(Date.parse(row.metricObservedAt))||row.metricObservedAt!==row.rankObservedAt||
      row.metricObservedAt>s.fetchedAt||day(row.metricObservedAt)!==s.asOf)return false;
    ids.add(row.id);
    return true;
  });
}

async function collect(get=read,now=Date.now){
  const start=day(now());
  const sources=await Promise.all([1,2].map(async page=>{
    const html=await get(pageUrl(page));
    return {page,html,at:new Date(now()).toISOString()};
  }));
  const fetchedAt=new Date(now()).toISOString(),asOf=day(fetchedAt);
  if(start!==asOf)throw Error('飞卢榜单核对跨过北京时间零点，请刷新。');
  const [first,second]=sources;
  const firstRows=rows(first.html,1,first.at);
  const secondRows=rows(second.html,2,second.at,firstRows.length);
  const sourcePageCounts=[firstRows.length,secondRows.length];
  const visible=[...firstRows,...secondRows];
  if(visible.length<LIMIT)throw Error('飞卢两页合计只有 '+visible.length+' 条可见作品，未能核满前 '+LIMIT+' 本。');
  const items=visible.slice(0,LIMIT);
  const evidence=items.map(row=>[row.id,row.title,row.author,row.rank,row.weeklyRewards]);
  if(firstRows.length!==PAGE_SIZE)evidence.push(sourcePageCounts);
  const evidenceSha256=createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
  const snapshot={schema:SCHEMA,platform:PLATFORM,id:SNAPSHOT_PREFIX+asOf+'-'+evidenceSha256.slice(0,20),
    kind:'novel',mode:'ranking',sourceId:ID,sourceName:NAME,sourceUrl:SOURCE,sourcePageUrl:SOURCE,
    boardKind:BOARD,asOf,period:weekStart(asOf),fetchedAt,collectedAt:fetchedAt,origin:'official',
    status:'ok',sourcePositions:LIMIT,sourcePageCounts,stale:false,evidenceSha256,items,warnings:[]};
  if(!valid(snapshot))throw Error('飞卢两页名次、作品身份与周打赏数据未能相互核实，请刷新。');
  return snapshot;
}

const initialized=new WeakSet();
function init(db){
  if(initialized.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS faloo_reward_boards (
    id TEXT PRIMARY KEY, day TEXT NOT NULL, stamp TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS faloo_reward_boards_day ON faloo_reward_boards(day,stamp);
    CREATE TABLE IF NOT EXISTS faloo_reward_observations (
    book TEXT NOT NULL, day TEXT NOT NULL, minute TEXT NOT NULL, stamp TEXT NOT NULL,
    rank INTEGER NOT NULL, rewards INTEGER NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, PRIMARY KEY(book,day,minute));
    CREATE INDEX IF NOT EXISTS faloo_reward_observations_day ON faloo_reward_observations(day);`);
  initialized.add(db);
}
function remember(db,snapshot){
  if(!valid(snapshot)||snapshot.stale||snapshot.error)return false;
  init(db);
  require('./bookstore-board-days.cjs').init(db);
  db.exec('SAVEPOINT faloo_board');
  try{
    require('./bookstore-board-days.cjs').remember(db,snapshot);
    db.prepare(`INSERT INTO faloo_reward_boards VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>=faloo_reward_boards.stamp`)
      .run(snapshot.id,snapshot.asOf,snapshot.fetchedAt,JSON.stringify(snapshot));
    const write=db.prepare(`INSERT INTO faloo_reward_observations VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(book,day,minute)
      DO UPDATE SET stamp=excluded.stamp,rank=excluded.rank,rewards=excluded.rewards,source=excluded.source,title=excluded.title,author=excluded.author
      WHERE excluded.stamp>=faloo_reward_observations.stamp`);
    for(const row of snapshot.items)
      write.run(row.id,snapshot.asOf,row.metricObservedAt.slice(0,16),row.metricObservedAt,row.rank,row.weeklyRewards,row.sourceUrl,row.title,row.author);
    const cutoff=offset(snapshot.asOf,-91);
    db.prepare('DELETE FROM faloo_reward_boards WHERE day<?').run(cutoff);
    db.prepare('DELETE FROM faloo_reward_observations WHERE day<?').run(cutoff);
    db.exec('RELEASE faloo_board');
    return true;
  }catch(error){
    db.exec('ROLLBACK TO faloo_board; RELEASE faloo_board');
    throw error;
  }
}
function selected(db,{snapshotId,asOf}={}){
  init(db);
  const candidates=snapshotId?db.prepare('SELECT payload FROM faloo_reward_boards WHERE id=?').iterate(snapshotId):
    asOf?db.prepare('SELECT payload FROM faloo_reward_boards WHERE day=? ORDER BY stamp DESC').iterate(asOf):
      db.prepare('SELECT payload FROM faloo_reward_boards ORDER BY day DESC,stamp DESC').iterate();
  for(const {payload} of candidates){
    let snap;
    try{snap=JSON.parse(payload);}catch{continue;}
    if(!valid(snap)||(asOf&&snap.asOf!==asOf))continue;
    for(const row of snap.items)row.trendPreview=row.trendPreview.filter(point=>
      !isPackagedObservation(PLATFORM,row.id,point.observedAt,point.value));
    return snap;
  }
  return null;
}

function withTrends(db,snapshot){
  if(!valid(snapshot))return null;
  init(db);
  const points=db.prepare(`SELECT book,day,stamp,rewards,source,title,author FROM faloo_reward_observations WHERE day BETWEEN ? AND ? AND stamp<=? ORDER BY stamp`)
    .all(snapshot.period,snapshot.asOf,snapshot.fetchedAt);
  const byBook=new Map(snapshot.items.map(row=>[row.id,[]]));
  for(const point of points){
    if(!isPackagedObservation(PLATFORM,point.book,point.stamp,point.rewards))byBook.get(point.book)?.push(point);
  }
  return {...snapshot,items:snapshot.items.map(row=>{
    const samples=new Map();
    for(const point of (row.trendPreview || [])){
      if(isPackagedObservation(PLATFORM,row.id,point.observedAt,point.value))continue;
      if(count(point.value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(point.observedAt)){
        const date=day(point.observedAt);
        if(date>=snapshot.period && date<=snapshot.asOf && point.observedAt<=row.metricObservedAt)
          samples.set(point.observedAt,{day:date,stamp:point.observedAt,rewards:point.value,source:point.sourceUrl});
      }
    }
    for(const point of byBook.get(row.id))
      if(point.stamp<=row.metricObservedAt&&point.title===row.title&&point.author===row.author)samples.set(point.stamp,point);
    const history=[...samples.values()].sort((a,b)=>a.stamp.localeCompare(b.stamp));
    const daily=new Map();
    const today=[];
    for(const p of history){
      if(p.day===snapshot.asOf)today.push(p);
      else daily.set(p.day,p);
    }
    const preview=[...daily.values(),...today.slice(-12)].map(p=>({observedAt:p.stamp,value:p.rewards,sourceUrl:p.source}));
    if(!preview.length||preview.at(-1).observedAt!==row.metricObservedAt)
      preview.push({observedAt:row.metricObservedAt,value:row.weeklyRewards,sourceUrl:row.metricSourceUrl});
    return {...row,trendPreview:preview,trendLabel:METRIC,trendUnit:UNIT};
  })};
}

function history(db,bookId,{snapshotId,asOf,days=7}={},now=Date.now){
  bookUrl(bookId);
  const today=day(now()),end=asOf||today;
  if(!validDay(end)||end>today||![7,14,30,90].includes(days))throw Error('飞卢榜单观测范围无效。');
  const pinned=snapshotId?selected(db,{snapshotId,asOf:end}):null;
  if(snapshotId&&!pinned)throw Error('所选飞卢榜单快照尚未同步。');
  init(db);
  const from=offset(end,-days);
  const daysByBoard=new Map();
  for(const {day:date} of db.prepare('SELECT DISTINCT day FROM faloo_reward_boards WHERE day BETWEEN ? AND ?').all(from,end)){
    const edition=date===end && pinned ? pinned : selected(db,{asOf:date});
    if(edition)daysByBoard.set(date,edition);
  }
  const samples=db.prepare('SELECT * FROM faloo_reward_observations WHERE book=? AND day BETWEEN ? AND ? ORDER BY stamp')
    .all(bookId,from,end).filter(row=>(!pinned||row.day!==end||row.stamp<=pinned.fetchedAt) &&
      !isPackagedObservation(PLATFORM,bookId,row.stamp,row.rewards));
  const daily=new Map(samples.map(row=>[row.day,row]));
  const entry=pinned?.items.find(row=>row.id===bookId);
  const reference=entry||daysByBoard.get(end)?.items.find(row=>row.id===bookId);
  for(const [date,value] of daily){if(reference&&(value.title!==reference.title||value.author!==reference.author))daily.delete(date);}
  if(entry)daily.set(end,{rank:entry.rank,rewards:entry.weeklyRewards,source:entry.sourceUrl,stamp:entry.metricObservedAt});
  if(pinned&&!entry)daily.delete(end);
  for(const [date,edition] of daysByBoard){
    if(!daily.has(date)||date===end&&pinned)continue;
    const row=edition.items.find(row=>row.id===bookId);
    if(row&&(!reference||row.title===reference.title&&row.author===reference.author))
      daily.set(date,{rank:row.rank,rewards:row.weeklyRewards,source:row.sourceUrl,stamp:row.metricObservedAt});
    else daily.delete(date);
  }
  const at=date=>{
    const publication=daysByBoard.get(date)?.fetchedAt,row=daily.get(date);
    return {day:date,state:row?'ranked':publication?'outside':'missing',rank:row?.rank??null,
      weeklyRewards:row?.rewards??null,sourceUrl:row?.source||(publication?SOURCE:null),observedAt:row?.stamp||publication||null,
      metricSourceUrl:row?.source||null,metricObservedAt:row?.stamp||null,period:weekStart(date)};
  };
  const previous=at(from);
  const points=require('./bookstore-board-days.cjs').dailyChanges(
    Array.from({length:days},(_,i)=>at(offset(from,i+1))), previous, 'weeklyRewards', weekStart);
  const intraday=samples.filter(row=>row.day===end&&(!reference||row.title===reference.title&&row.author===reference.author))
    .map(row=>({at:row.stamp,value:row.rewards,url:row.source}));
  if(entry&&!intraday.some(row=>row.at===entry.metricObservedAt))
    intraday.push({at:entry.metricObservedAt,value:entry.weeklyRewards,url:entry.sourceUrl});
  intraday.sort((a,b)=>a.at.localeCompare(b.at));
  return {bookId,end,days,points,previous,boardKind:BOARD,trendMetric:'weeklyRewards',
    publications:[],intraday:{bookId,day:end,weeklyRewards:intraday},observed:points.filter(row=>row.state!=='missing').length,
    ranked:points.filter(row=>row.rank!=null).length};
}

module.exports={PLATFORM,ID,BOARD,NAME,METRIC,UNIT,SCHEMA,SOURCE,SNAPSHOT_PREFIX,LIMIT,MOBILE,ORIGIN,allowed,bookUrl,chapterUrl,catalogUrl,pageUrl,
  desktopBookUrl,desktopChapterUrl,desktopCatalogUrl,subscriptionUrl,
  day,offset,validDay,weekStart,digits,rows,read,valid,collect,remember,selected,withTrends,history};

