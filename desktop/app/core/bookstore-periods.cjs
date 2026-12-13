'use strict';
const {day,offset,validDay}=require('./qimao-ranking.cjs');
const sources=require('./bookstore-period-sources.cjs');
const sq=require('./shuqi-ranking.cjs'),pop=require('./shuqi-popularity.cjs');
const zh=require('./zongheng-ranking.cjs'),fl=require('./faloo-ranking.cjs');
const {isPackagedObservation}=require('./bookstore-legacy-batches.cjs');
const active=new WeakMap();
const falooFirstPasses=new WeakMap();
const falooPostLanes=new WeakMap();
const count=value=>Number.isSafeInteger(value) && value>=0;
const same=(a,b)=>a?.title===b.title && a.author===b.author;
const table=(db,name)=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const MONTH='month', WEEK='week';
const WEEK_MS=604800000;
function init(db){
  db.exec('CREATE TABLE IF NOT EXISTS bookstore_lifetime_sources(identity TEXT PRIMARY KEY,meta TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS bookstore_metric_counters(identity TEXT NOT NULL,at TEXT NOT NULL,value INTEGER NOT NULL,url TEXT NOT NULL,PRIMARY KEY(identity,at,url));'+
    'CREATE TABLE IF NOT EXISTS bookstore_event_pages(identity TEXT NOT NULL,page INTEGER NOT NULL,stamp TEXT NOT NULL,next TEXT,total INTEGER,PRIMARY KEY(identity,page));'+
    'CREATE TABLE IF NOT EXISTS bookstore_undated_pages(identity TEXT NOT NULL,page INTEGER NOT NULL,amount INTEGER NOT NULL,PRIMARY KEY(identity,page));'+
    'CREATE TABLE IF NOT EXISTS bookstore_public_events(identity TEXT NOT NULL,event TEXT NOT NULL,day TEXT NOT NULL,kind TEXT NOT NULL,value INTEGER NOT NULL,url TEXT NOT NULL,PRIMARY KEY(identity,event));'+
    'CREATE TABLE IF NOT EXISTS faloo_forum_page_audits(identity TEXT,page INTEGER,stamp TEXT,total INTEGER,listed INTEGER,ids TEXT NOT NULL,PRIMARY KEY(identity,page));'+
    'CREATE TABLE IF NOT EXISTS faloo_tip_census(identity TEXT PRIMARY KEY,start TEXT NOT NULL,asOf TEXT NOT NULL,pages INTEGER NOT NULL,source TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS faloo_post_origins(identity TEXT,event TEXT,day TEXT NOT NULL,PRIMARY KEY(identity,event));');
}
function board(db,p,id,snapshotId,asOf){
  const s=p==='shuqi'?pop.selected(db,snapshotId,asOf):p==='zongheng'?zh.selected(db,snapshotId,asOf):fl.selected(db,{snapshotId,asOf});
  const row=s?.items.find(item=>item.id===id);
  if(!row)throw Error('所选快照中没有这本书，请刷新对应榜单后重试。');
  return {row,s};
}
function cachedMaterial(db,p,id){
  if(p==='zongheng')return null;
  const cfg=p==='shuqi'?['shuqi_profiles','book']:['faloo_dossiers','book'];
  if(!table(db,cfg[0]))return null;
  const row=db.prepare('SELECT payload FROM '+cfg[0]+' WHERE '+cfg[1]+'=?').get(id);
  return row?JSON.parse(row.payload):null;
}
async function metadata(db,b,request,now) {
  const stored=db.prepare('SELECT meta FROM bookstore_lifetime_sources WHERE identity=?').get(b.key);
  const old=stored?JSON.parse(stored.meta):{};
  const m={...old};
  const raw=cachedMaterial(db,b.platform,b.id),cache=same(raw,b)?raw:null;
  const read=url=>sources.read(url,request);
  if(b.platform==='shuqi'){
    const summary=cache?.catalogSummary;
    if(!m.start && validDay(summary?.openings?.[0]?.day))Object.assign(m,{start:summary.openings[0].day,startUrl:summary.sourceUrl,startLabel:'首章公开日'});
    if(!m.start){
      const url='https://www.shuqi.com/reader?bid='+b.id;
      try{const start=sources.catalogStart(await read(url),b);if(start)Object.assign(m,{start,startUrl:url,startLabel:'首章公开日'});}catch{}
    }
    if(!m.start && request===fetch){
      try{
        const dir=await require('./shuqi-reader.cjs').mobileCatalog(b.id);
        const first=dir.chapterList?.[0]?.volumeList?.[0],start=first?.dateOpen?.slice(0,10);
        if(String(dir.bookId)===b.id && dir.bookName===b.title && dir.authorName===b.author && validDay(start))
          Object.assign(m,{start,startUrl:sq.catalogUrl(b.id),startLabel:'首章公开日'});
      }catch{}
    }
    if(!m.authorId){
      try{
        const html=await read(sq.coverUrl(b.id));
        const state=require('./qidian-readership.cjs').pageState(html);
        const data=(state?.cover || state?.h5book)?.bookInfo?.data;
        if(String(data?.bookId)===b.id && data.bookName===b.title && data.authorName===b.author && sources.digits(data.authorId))m.authorId=String(data.authorId);
      }catch{}
    }
  }else if(b.platform==='zongheng'){
    const dossier=require('./zongheng-dossier.cjs');
    if(!m.start || !m.forumId || m.clickCheckedDay!==day(now()) || m.startLabel==='官网建书日'){
      try{
        const at=new Date(now()).toISOString(),url=zh.bookUrl(b.id);
        const info=dossier.profile(await read(url),b.id,at);
        if(!same(info,b))throw Error('纵横作品身份不一致。');
        if(sources.digits(info.forumId))m.forumId=String(info.forumId);
        if(!m.start && validDay(info.createdDay))Object.assign(m,{start:info.createdDay,startLabel:'官网建书日',startUrl:url});
        const clicks=info.profile.statistics.find(item=>item.label==='总点击');
        if(count(clicks?.value)){
          db.prepare('INSERT OR REPLACE INTO bookstore_metric_counters VALUES(?,?,?,?)').run(b.key,at,clicks.value,url);
          m.clickCheckedDay=day(at);
        }
        if(m.startLabel!=='首章官网日期'){
          const catalogUrl=dossier.catalogUrl(b.id);
          const first=dossier.directory(await read(catalogUrl),info)[0]?.updatedAt?.slice(0,10);
          if(validDay(first))Object.assign(m,{start:first,startLabel:'首章官网日期',startUrl:catalogUrl});
        }
      }catch{}
    }
  }else if(!m.start || !m.linkedForum){
    const known=cache?.chapters?.[0];
    if(!m.start && validDay(known?.updatedDay) && known.updateSourceUrl)Object.assign(m,{start:known.updatedDay,startUrl:known.updateSourceUrl,startLabel:'首章官网日期'});
    if(cache?.forumUrl===sources.pageUrl(b,1))m.linkedForum=true;
    if(!m.start || !m.linkedForum)try{
      const dossier=require('./faloo-dossier.cjs'),url=fl.desktopBookUrl(b.id),html=await read(url);
      const profile=dossier.desktopProfile(html,b.id);
      if(!same(profile,b))throw Error('飞卢书目与榜单作品不符。');
      m.linkedForum=html.includes('//p.faloo.com/m/3/'+b.id+'.html');
      const stat=profile.statistics.find(s=>s.label==='总点击');
      if(count(stat?.value))db.prepare('INSERT OR REPLACE INTO bookstore_metric_counters VALUES(?,?,?,?)').run(b.key,new Date(now()).toISOString(),stat.value,url);
      const reference={...profile,bookId:b.id};
      let first=profile.entries[0];
      if(!m.start && (!first || /(?:\.{2,}|…)\s*$/.test(first.title))){
        try{const dir=dossier.officialCatalog(await read(fl.catalogUrl(b.id)),reference);first=dir.entries.find(r=>r.id===first?.id) || dir.entries[0];}catch{}
      }
      if(!m.start && first){
        const chapterUrl=fl.desktopChapterUrl(b.id,first.id),html=await read(chapterUrl);
        let chapter=dossier.desktopChapter(html,reference,first);
        if(!chapter.updatedDay && /(?:\.{2,}|…)\s*$/.test(first.title)){
          const full=sources.plain(html.match(/<h1>([^<]{1,750})<\/h1>/iu)?.[1]);
          const name=full.startsWith(b.title)?full.slice(b.title.length).trim():'';
          const prefix=first.title.replace(/(?:\.{2,}|…)\s*$/,'').replace(/\s+/gu,' ').trim();
          if(prefix.length>=5 && name.replace(/\s+/gu,' ').startsWith(prefix))chapter=dossier.desktopChapter(html,reference,{...first,title:name});
        }
        if(validDay(chapter.updatedDay))Object.assign(m,{start:chapter.updatedDay,startUrl:chapterUrl,startLabel:'首章官网日期'});
      }
    }catch{}
  }
  db.prepare('INSERT INTO bookstore_lifetime_sources VALUES(?,?) ON CONFLICT(identity) DO UPDATE SET meta=excluded.meta').run(b.key,JSON.stringify(m));
  return {...b,...m};
}
function pages(db,key){
  return db.prepare('SELECT page,stamp,next,total FROM bookstore_event_pages WHERE identity=? ORDER BY page').all(key);
}
async function falooPostDay(db,book,row,request,today){
  const saved=db.prepare('SELECT day FROM faloo_post_origins WHERE identity=? AND event=?');
  const prior=saved.get(book.key,row.id);
  if(prior)return prior.day;
  if(!falooPostLanes.has(db))falooPostLanes.set(db,{tail:Promise.resolve(),next:0});
  const lane=falooPostLanes.get(db);
  const work=lane.tail.then(async()=>{
    const found=saved.get(book.key,row.id);
    if(found)return found.day;
    const wait=lane.next-Date.now();
    if(wait>0)await require('node:timers/promises').setTimeout(wait);
    lane.next=Date.now()+450;
    const date=sources.falooPosted(await sources.read(row.url,request),book,row.id);
    if(!validDay(date) || date>today)return null;
    db.prepare('INSERT OR REPLACE INTO faloo_post_origins VALUES(?,?,?)').run(book.key,row.id,date);
    return date;
  });
  lane.tail=work.catch(()=>{});
  return work;
}
async function collectPage(db,b,page,cursor,request,today){
  const url=sources.pageUrl(b,page,cursor);
  const content=await sources.read(url,request);
  const result=b.platform==='shuqi'?sources.shuqiPage(content,b,page,url):b.platform==='faloo'?sources.falooPage(content,b,page,url):sources.forumPage(content,b);
  const undated=result.records.filter(r=>!r.day);
  let i=0;
  async function resolveDates(){
    while(i<undated.length){
      const row=undated[i++];
      try{row.day=await falooPostDay(db,b,row,request,today);}
      catch(error){if(b.platform==='faloo' && /HTTP (?:401|403|429|503)\b/.test(error.message)){i=undated.length;throw error;}row.day=null;}
      if(!row.day)result.undated=(result.undated || 0)+1;
    }
  }
  if(undated.length){
    const results=await Promise.allSettled(Array.from({length:Math.min(2,undated.length)},resolveDates));
    const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
  }
  db.exec('SAVEPOINT bookstore_event_page');
  try{
    const write=db.prepare('INSERT INTO bookstore_public_events VALUES(?,?,?,?,?,?) ON CONFLICT(identity,event) DO UPDATE SET day=excluded.day,kind=excluded.kind,value=excluded.value,url=excluded.url');
    for(const r of result.records){
      if(!r.day && result.undated)continue;
      if(!validDay(r.day) || r.day>today || !count(r.value))throw Error('公开记录日期或数值异常。');
      write.run(b.key,r.id,r.day,r.kind,r.value,r.url);
    }
    db.prepare('INSERT INTO bookstore_event_pages VALUES(?,?,?,?,?) ON CONFLICT(identity,page) DO UPDATE SET stamp=excluded.stamp,next=excluded.next,total=excluded.total')
      .run(b.key,page,today,result.next??null,result.total??null);
    db.prepare('INSERT OR REPLACE INTO bookstore_undated_pages VALUES(?,?,?)').run(b.key,page,result.undated || 0);
    if(b.platform==='faloo')db.prepare('INSERT OR REPLACE INTO faloo_forum_page_audits VALUES(?,?,?,?,?,?)')
      .run(b.key,page,today,result.total,result.listed,JSON.stringify(result.visibleIds));
    db.exec('RELEASE bookstore_event_page');
  }catch(err){db.exec('ROLLBACK TO bookstore_event_page; RELEASE bookstore_event_page');throw err;}
  return result;
}
function spread(available,limit){
  if(available.length<=limit)return available;
  return Array.from({length:limit},(_,i)=>available[Math.round(i*(available.length-1)/(limit-1))]);
}
async function events(db,b,request,today,force){
  if(b.platform==='shuqi' && !b.authorId || b.platform==='zongheng' && !b.forumId)return {seen:0,total:null,complete:false,issue:'书评目录尚未核实。'};
  let list=pages(db,b.key),issue='';
  const reuse=list.length>1 && list[0].stamp===today && !force;
  try{
    if(!list.length || list[0].stamp!==today || force){
      const prior=list[0];
      const firstAudit=b.platform==='faloo'?db.prepare('SELECT ids,listed FROM faloo_forum_page_audits WHERE identity=? AND page=1').get(b.key):null;
      const fresh=await collectPage(db,b,1,'',request,today);
      if(firstAudit && (firstAudit.ids!==JSON.stringify(fresh.visibleIds) || firstAudit.listed!==fresh.listed)){
        db.prepare('DELETE FROM faloo_forum_page_audits WHERE identity=? AND page>1').run(b.key);
      }
      if(prior && (b.platform==='zongheng' && prior.next!==fresh.next || fresh.total!=null && prior.total!==fresh.total)){
        db.prepare('DELETE FROM bookstore_event_pages WHERE identity=? AND page>1').run(b.key);
      }
      list=pages(db,b.key);
    }
    if(!reuse && b.platform==='zongheng'){
      let last=list.at(-1);
      const visited=new Set(list.slice(0,-1).map(p=>p.next));
      for(let i=0;i<32 && last?.next;i++){
        if(visited.has(last.next))throw Error('书圈返回重复分页，已保留核实记录。');
        visited.add(last.next);
        const result=await collectPage(db,b,last.page+1,last.next,request,today);
        last={page:last.page+1,next:result.next};
      }
    }else if(!reuse || b.platform==='faloo'){
      const total=list[0].total;
      if(!Number.isSafeInteger(total) || total<1 || total>100000)throw Error('书评总页数尚未核实。');
      const done=b.platform==='faloo'?new Set(db.prepare('SELECT page FROM faloo_forum_page_audits WHERE identity=? AND stamp=? AND total=?').all(b.key,today,total).map(r=>r.page)):new Set(list.map(r=>r.page));
      const pending=spread(Array.from({length:total},(_,i)=>i+1).filter(p=>!done.has(p)),40);
      let i=0;
      async function work(){while(i<pending.length)await collectPage(db,b,pending[i++],'',request,today);}
      const results=await Promise.allSettled(Array.from({length:Math.min(2,pending.length)},work));
      const failure=results.find(r=>r.status==='rejected');if(failure)throw failure.reason;
    }
  }catch(err){issue=err.message;}
  list=pages(db,b.key);
  const total=b.platform==='zongheng'?(list.length && list.at(-1).next===''?list.length:null):list[0]?.total??null;
  const undated=db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM bookstore_undated_pages WHERE identity=?').get(b.key).n;
  const allPages=!issue && total!=null && list.length===total;
  let complete=allPages && !undated;
  if(b.platform==='faloo' && allPages){
    const audited=db.prepare('SELECT page,listed,ids FROM faloo_forum_page_audits WHERE identity=? AND stamp=? AND total=? ORDER BY page').all(b.key,today,total);
    const visible=new Set(audited.flatMap(row=>JSON.parse(row.ids))),listed=audited[0]?.listed;
    const cardsMatch=audited.length===total && count(listed) && audited.every((row,i)=>row.page===i+1 && row.listed===listed) && visible.size===listed;
    complete=cardsMatch && !undated;
    if(!complete){
      issue=cardsMatch?'':count(listed)?'官网目录标示 '+listed+' 条，已核公开帖子 '+visible.size+' 条。':'当前无法核实官网目录的总条数。';
      if(undated)issue+='另有 '+undated+' 条记录的发帖日或金额尚未核实。';
      db.prepare('DELETE FROM faloo_tip_census WHERE identity=? AND asOf=?').run(b.key,today);
    }
    if(complete && validDay(b.start) && b.start<=today)db.prepare('INSERT INTO faloo_tip_census VALUES(?,?,?,?,?) ON CONFLICT(identity) DO UPDATE SET start=excluded.start,asOf=excluded.asOf,pages=excluded.pages,source=excluded.source WHERE excluded.asOf>=faloo_tip_census.asOf')
      .run(b.key,b.start,today,total,sources.pageUrl(b,1));
  }
  return {seen:list.length,total,allPages,undated,complete,issue};
}
function bucket(date,period){return period===MONTH?date.slice(0,7)+'-01':zh.weekStart(date);}
function next(start,period){
  if(period===WEEK)return offset(start,7);
  const dt=new Date(start+'T00:00:00Z');dt.setUTCMonth(dt.getUTCMonth()+1);return dt.toISOString().slice(0,10);
}
function periodRows(rows,start,end,period,sum,complete,baselineUrl){
  const by=new Map();
  for(const r of rows){
    if(!count(r.value) && !r.outside || !validDay(r.day) || r.day<start || r.day>end)continue;
    const key=bucket(r.day,period),prev=by.get(key);
    if(sum && prev){prev.value+=r.value;prev.events++;if(r.day>prev.date){prev.url=r.url;prev.date=r.day;}continue;}
    if(!prev || r.day>=prev.date)by.set(key,{value:r.value,date:r.day,url:r.url,events:sum?1:null,rounded:Boolean(r.rounded),outside:r.outside || null,evidence:r.evidence});
  }
  const result=[];
  for(let p=bucket(start,period);p<=end;p=next(p,period)){
    const finish=offset(next(p,period),-1),known=by.get(p);
    result.push({start:p<start?start:p,end:finish>end?end:finish,open:finish>end,
      value:known?.value??(sum && complete?0:null),events:known?.events??(sum && complete?0:null),
      outside:known?.outside || null,observedDay:known?.date??null,rounded:known?.rounded || false,url:known?.url || (sum && complete?baselineUrl:null),
      ...(known?.evidence?{evidence:known.evidence}:{})});
  }
  return result;
}
function originals(db,b,s){
  const end=s.asOf,rows=require('./bookstore-board-days.cjs').readings(db,b,s);
  if(b.platform==='shuqi'){
    rows.push({day:end,at:b.popularityObservedAt,value:b.popularity,url:b.popularitySourceUrl});
  }else if(b.platform==='faloo'){
    for(const r of db.prepare('SELECT day,stamp AS at,rewards AS value,source AS url FROM faloo_reward_observations WHERE book=? AND title=? AND author=? AND stamp<=? ORDER BY stamp').all(b.id,b.title,b.author,s.fetchedAt))rows.push(r);
    rows.push({day:end,at:b.metricObservedAt,value:b.weeklyRewards,url:b.metricSourceUrl || b.sourceUrl});
  }else{
    for(const a of db.prepare('SELECT week,items FROM zongheng_new_book_archives WHERE week<? ORDER BY week').all(zh.weekStart(end))){
      const r=JSON.parse(a.items).find(i=>i.id===b.id && same(i,b));
      if(count(r?.popularity))rows.push({day:offset(a.week,6),value:r.popularity,url:zh.SOURCE,closed:true});
    }
    rows.push({day:end,at:b.popularityObservedAt,value:b.popularity,url:b.popularitySourceUrl || b.sourceUrl});
  }
  return rows.filter(r=>count(r.value) && r.url && (!r.at || !isPackagedObservation(b.platform,b.id,r.at,r.value)))
    .sort((a,b)=>a.day.localeCompare(b.day));
}
function weeklyPositions(db,b,s){
  const rows=[];
  for(const a of db.prepare('SELECT week,items,checked_limit FROM zongheng_new_book_archives WHERE week<? ORDER BY week').all(zh.weekStart(s.asOf))){
    const date=offset(a.week,6);
    if(!b.start || date<b.start)continue;
    const entries=JSON.parse(a.items),book=entries.find(row=>row.id===b.id);
    if(book && !same(book,b))continue;
    if(book && book.rank<=50)rows.push({day:date,value:book.rank,url:zh.SOURCE});
    else if(entries.length>=50 && a.checked_limit>=50)rows.push({day:date,value:null,outside:50,url:zh.SOURCE});
  }
  rows.push({day:s.asOf,value:b.rank,url:s.sourceUrl});return rows;
}
function clicks(db,b,end){
  const rows=[];
  if(!['zongheng','faloo'].includes(b.platform))return rows;
  for(const r of db.prepare('SELECT at,value,url FROM bookstore_metric_counters WHERE identity=? ORDER BY at').all(b.key))
    rows.push({day:day(r.at),at:r.at,value:r.value,url:r.url});
  if(b.platform==='faloo'){
    for(const name of ['faloo_dated_clicks','faloo_total_click_observations']){
      if(!table(db,name))continue;
      for(const r of db.prepare('SELECT at,value,source AS url,'+(name==='faloo_dated_clicks'?'rounded':'0')+' AS rounded FROM '+name+' WHERE book=? AND title=? AND author=? ORDER BY at').all(b.id,b.title,b.author))
        rows.push({day:day(r.at),at:r.at,value:r.value,url:r.url,rounded:Boolean(r.rounded)});
    }
  }
  return rows.filter(r=>r.day<=end && count(r.value)).sort((a,c)=>a.day.localeCompare(c.day) || String(a.at || '').localeCompare(String(c.at || '')));
}
function scope(rows,period){return new Set(rows.map(r=>bucket(r.day,period))).size;}
function observedPeriods(rows){return Math.max(scope(rows,WEEK),scope(rows,MONTH));}
async function primeFalooTips(db,book,request,now){
  const id=book?.bookId;
  if(!request || !sources.digits(id) || !book.title || !book.author)return;
  const b={id,title:book.title,author:book.author,platform:'faloo',linkedForum:true};
  const url=sources.pageUrl(b,1);
  if(book.forumUrl!==url)return;
  init(db);
  const today=day(now());
  b.key=JSON.stringify([b.platform,id,b.title,b.author]);
  if(db.prepare('SELECT 1 FROM faloo_forum_page_audits WHERE identity=? AND page=1 AND stamp=?').get(b.key,today))return;
  if(!falooFirstPasses.has(db))falooFirstPasses.set(db,new Map());
  const requests=falooFirstPasses.get(db),last=requests.get(b.key);
  if(last && now()-last.at<3600000)return last.work;
  const work=(async()=>{
    const listing=sources.falooPage(await sources.read(url,request),b,1,url);
    const tips=listing.records.filter(row=>row.kind==='tips').slice(0,5);
    const save=db.prepare('INSERT INTO bookstore_public_events VALUES(?,?,?,?,?,?) ON CONFLICT(identity,event) DO UPDATE SET day=excluded.day,kind=excluded.kind,value=excluded.value,url=excluded.url');
    for(const row of tips){
      const date=row.day||await falooPostDay(db,b,row,request,today);
      if(date)save.run(b.key,row.id,date,'tips',row.value,row.url);
    }
  })().catch(()=>{});
  if(requests.size>150)requests.delete(requests.keys().next().value);
  requests.set(b.key,{at:now(),work});
  return work;
}
function tipTimeline(db, book, end, since) {
  const id=book?.id || book?.bookId;
  if(!sources.digits(id) || !book.title || !book.author || !validDay(end) || (since && !validDay(since)))return [];
  init(db);
  const identity=JSON.stringify(['faloo',id,book.title,book.author]);
  const posts=db.prepare(`SELECT event,day,value,url FROM bookstore_public_events
    WHERE identity=? AND kind='tips' AND day BETWEEN ? AND ? ORDER BY day,event`)
    .all(identity,since || '0001-01-01',end);
  const dates=new Map();
  const forum=sources.pageUrl({platform:'faloo',id},1);
  const census=db.prepare('SELECT start,asOf,pages,source AS sourceUrl FROM faloo_tip_census WHERE identity=?').get(identity);
  const proof=census && census.sourceUrl===forum && validDay(census.start) && validDay(census.asOf) && count(census.pages) && census.pages>0?{complete:true,...census}:null;
  const covered=date=>proof && date>=proof.start && date<=proof.asOf;
  for(const post of posts){
    if(!validDay(post.day) || !sources.digits(post.event) || !count(post.value) ||
       post.url!=='https://p.faloo.com/3_'+id+'_'+post.event+'_0_1.html')continue;
    const point=dates.get(post.day) || {day:post.day,value:0,events:0,url:post.url,receipts:[],partial:!covered(post.day),...(covered(post.day)?{coverage:proof}:{})};
    point.value+=post.value;
    point.events++;
    point.receipts.push({url:post.url,value:post.value});
    dates.set(post.day,point);
  }
  if(since && proof){
    const last=end<proof.asOf?end:proof.asOf;
    for(let d=since>proof.start?since:proof.start;d<=last;d=offset(d,1)){
      if(!dates.has(d))dates.set(d,{day:d,value:0,events:0,url:forum,receipts:[],partial:false,coverage:proof});
    }
  }
  return [...dates.values()].sort((a,b)=>a.day.localeCompare(b.day));
}
async function build(db,input,request,now){
  const {platform,bookId,snapshotId,asOf,force}=input;
  if(!['shuqi','zongheng','faloo'].includes(platform) || !sources.digits(bookId) || asOf!=null && (!validDay(asOf) || asOf>day(now())))throw Error('作品或观测日无效。');
  init(db);
  const {row,s}=board(db,platform,String(bookId),snapshotId,asOf);
  const key=JSON.stringify([platform,row.id,row.title,row.author]);
  const b=await metadata(db,{...row,platform,key},request,now);
  const end=s.asOf;
  if(platform==='zongheng')await zh.primeArchives(db,{asOf:end,since:b.start || offset(end,-89)},request,now);
  const original=originals(db,b,s);
  const elapsed=b.start?(Date.parse(end)-Date.parse(b.start)):0;
  const primarySpan=original.length?Date.parse(end)-Date.parse(original[0].day):0;
  const multi=scope(original,WEEK)>=2;
  const sufficient=multi && (!elapsed || primarySpan+WEEK_MS>=elapsed*.8);
  let series=original,complete=false,coverage=null,metric=platform==='faloo'?'weeklyRewards':'popularity';
  let baseUrl=s.sourceUrl,secondary='';
  if(sufficient && platform==='faloo')coverage=await events(db,b,request,day(now()),force===true);
  if(!sufficient){
    coverage=await events(db,b,request,day(now()),force===true);
    const rows=db.prepare('SELECT day,kind,value,url FROM bookstore_public_events WHERE identity=? AND day<=? ORDER BY day,event').all(key,end);
    const byKind=kind=>rows.filter(r=>r.kind===kind);
    let kind=platform==='faloo'?'tips':'reviews',alternative=byKind(kind);
    if(kind==='tips' && scope(alternative,WEEK)<2 && scope(byKind('reviews'),WEEK)>scope(alternative,WEEK)){kind='reviews';alternative=byKind(kind);}
    if(alternative.length && (!multi || alternative[0].day<original[0].day && scope(alternative,WEEK)>=2)){
      series=alternative;metric=kind;complete=coverage.complete;
      baseUrl=platform==='zongheng'?'https://forum.zongheng.com/'+b.forumId+'.html':sources.pageUrl(b,1);
      secondary=kind==='tips'?'按官网打赏帖标题所列点数求和，每帖计一次。':'按公开主帖发表日期计数，同一条书评只计一次。';
    }
    if(observedPeriods(series)<2){
      const verified=clicks(db,b,end);
      if(observedPeriods(verified)>=2){series=verified;metric='clicks';complete=false;baseUrl=verified.at(-1).url;
        secondary='各期取最后一次有日期的累计点击数，观测来源随数据点显示。';}
      else if(platform==='zongheng'){
        const ranks=weeklyPositions(db,b,s);
        if(observedPeriods(ranks)>=2){series=ranks;metric='rank';baseUrl=zh.SOURCE;complete=false;
          secondary='各期取最后一次核实的官网名次。官网往期完整榜单可确认前 50 外，图中单列该状态。';}
      }
    }
  }
  let start=b.start,startLabel=b.startLabel,startUrl=b.startUrl;
  const earliest=[original[0],series[0]].filter(Boolean).sort((a,b)=>a.day.localeCompare(b.day))[0];
  if(!validDay(start) || start>end || earliest && earliest.day<start){
    start=earliest?.day || end;startLabel='最早可核公开记录';startUrl=earliest?.url || baseUrl;
  }
  const sum=['reviews','tips'].includes(metric);
  const labels={rank:['新书榜名次','名'],clicks:['累计点击','次'],weeklyRewards:['周打赏','点'],popularity:[platform==='zongheng'?'新书榜人气值':'人气值',''],reviews:['公开书评数','条'],tips:['公开打赏帖合计','点']};
  return {schema:'reignix.bookstore.periods.v1',platform,bookId:b.id,title:b.title,author:b.author,snapshotId:s.id,rank:b.rank,
    ...(platform==='faloo' && {tipTimeline:tipTimeline(db,b,end)}),
    start,end,startLabel,startUrl,metric,label:labels[metric][0],unit:labels[metric][1],fallback:sum || metric==='clicks',
    method:secondary || (platform==='zongheng'?'已结周取官网周榜值，本周取所选榜单的实测值。':'取各期最后一次核实的原榜读数。'),
    monthMethod:sum?'':'按月显示月内最后一次可核实的读数。',coverage:sum || !['clicks','rank'].includes(metric)?coverage:null,sourceUrl:baseUrl,
    weeks:periodRows(series,start,end,WEEK,sum,complete,baseUrl),months:periodRows(series,start,end,MONTH,sum,complete,baseUrl)};
}
function get(db,input,request=fetch,now=Date.now){
  let inflight=active.get(db);if(!inflight){inflight=new Map();active.set(db,inflight);}
  const key=JSON.stringify([input.platform,input.bookId,input.snapshotId,input.asOf]);
  if(!inflight.has(key))inflight.set(key,build(db,input,request,now).finally(()=>inflight.delete(key)));
  return inflight.get(key);
}
module.exports={get,periodRows,metadata,events,tipTimeline,primeFalooTips};
