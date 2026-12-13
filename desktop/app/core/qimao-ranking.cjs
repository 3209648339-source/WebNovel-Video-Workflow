'use strict';

const {createHash} = require('node:crypto');
const ORIGIN = 'https://www.qimao.com';
const SOURCE = ORIGIN + '/paihang/';
const NAME = '七猫昨日热度 · 男女生日榜合排';
const SCHEMA = 'reignix.qimao.daily-heat.v1';
const channels = {boy:'男生', girl:'女生'};
const day = t => new Date(new Date(t).getTime() + 8 * 3600000).toISOString().slice(0,10);
const offset = (d,n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0,10);
const validDay = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && offset(d,0) === d;
const boardUrl = ch => SOURCE + ch + '/hot/date/';
const digits = id => typeof id === 'string' && /^[1-9]\d{0,16}$/.test(id);
function bookUrl(id) {
  if (!digits(id)) throw Error('七猫作品编号无效。');
  return ORIGIN+'/shuku/'+id+'/';
}
function plain(s) {
  return String(s ?? '').replace(/<[^>]*>/g,'').replace(/&nbsp;|&#160;/gi,' ').replace(/&quot;/g,'"')
    .replace(/&apos;|&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();
}
function field(html,tag,cls) {
  const re=new RegExp('<'+tag+'\\b(?=[^>]*\\bclass=["\\x27][^"\\x27]*\\b'+cls+'\\b[^"\\x27]*["\\x27])[^>]*>([\\s\\S]*?)</'+tag+'>','i');
  return html.match(re)?.[1] ?? '';
}
async function source(read,url,at) {
  const r=await read(url);
  if(typeof r==='string') return r;
  if(!r || r.url && r.url!==url || typeof r.text!=='string') throw Error('七猫来源返回了其他页面。');
  const responseDate=r.sourceDate || r.responseDate;
  if(at && responseDate && day(responseDate)!==day(at)) throw Error('七猫来源日期与本次日榜核对日期不一致。');
  return r.text;
}
function heatValue(display) {
  const m=String(display).match(/^(\d{1,12}(?:\.\d{1,4})?)(万|亿)?$/);
  if(!m) return null;
  const n=Number(m[1]) * ({万:1e4,亿:1e8}[m[2]] || 1);
  return Number.isFinite(n) && n<=Number.MAX_SAFE_INTEGER ? Number(n.toFixed(4)) : null;
}
function checkLanding(html,ch) {
  const active=[...html.matchAll(/<a\b([^>]*)>(日榜)<\/a>/g)].some(m=>
    /\bclass=["']tab active["']/.test(m[1]) && m[1].includes('"/paihang/'+ch+'/hot/date/"'));
  if(!active || !html.includes('基于昨日书籍热度排行')) throw Error('七猫榜单统计规则或频道未能核实。');
  const rows=[];
  for(const [,raw] of html.matchAll(/<li\b[^>]*class=["']rank-list-item["'][^>]*>([\s\S]*?)<\/li>/g)){
    const a=raw.match(/<a\b(?=[^>]*class=["']s-book-title["'])(?=[^>]*href=["'](?:https:\/\/www\.qimao\.com)?\/shuku\/(\d+)\/["'])[^>]*>([\s\S]*?)<\/a>/);
    if(!a || !/>\s*热度\s*</.test(raw))throw Error('七猫首页缺少书号或指标名称。');
    rows.push({id:a[1],title:plain(a[2]),author:plain(field(raw,'span','s-book-info').match(/<a\b[^>]*>([\s\S]*?)<\/a>/)?.[1]),
      rank:Number(plain(field(raw,'span','rank-number'))),heatDisplay:plain(field(raw,'em','rank-num'))+plain(field(raw,'em','rank-unit'))});
  }
  if(!rows.length)throw Error('七猫日榜首页没有作品。');
  return rows;
}
function pageUrl(ch,page){
  return ORIGIN+'/qimaoapi/api/rank/book-list?is_girl='+(ch==='girl'?1:0)+'&rank_type=1&date_type=1&page='+page;
}
function parsePage(raw,ch,page,first) {
  const data=JSON.parse(raw)?.data, meta=data?.page_data, rows=data?.table_data;
  const size=Number(meta?.page_size),total=Number(meta?.count);
  if(!Number.isSafeInteger(total) || total<1 || total>500 || size!==20 || Number(meta?.page)!==page ||
    first && total!==first.total || !Array.isArray(rows) || rows.length!==Math.min(size,total-(page-1)*size))
    throw Error('七猫'+channels[ch]+'日榜分页不齐全。');
  const items=rows.map((b,i)=>{
    const id=String(b.book_id), url=bookUrl(id), title=String(b.title || '').trim(), author=String(b.author || '').trim();
    const heatDisplay=String(b.number ?? '')+String(b.unit ?? ''), heat=heatValue(heatDisplay);
    if(b.book_url!==url || !title || !author || heat===null)throw Error('七猫作品链接、身份或热度未能核对。');
    const channelRank=(page-1)*size+i+1,channelLabel=channels[ch]+'日榜';
    return {id,bookId:id,title,author,url,channel:ch,channelLabel,channelRank,sourceUrl:boardUrl(ch),
      heat,heatDisplay,metrics:{昨日热度:heatDisplay},category:[b.category1_name,b.category2_name].filter(Boolean).join(' · '),
      topics:[b.category1_name,b.category2_name].filter(Boolean),abstract:String(b.intro || '').trim(),wordsLabel:String(b.words_num || ''),
      boardKind:'daily-heat',boardTag:channelLabel+'第 '+channelRank+' 名'};
  });
  return {total,items};
}
async function readChannel(read,ch,at){
  const [html,raw]=await Promise.all([source(read,boardUrl(ch),at),source(read,pageUrl(ch,1),at)]);
  const landing=checkLanding(html,ch), first=parsePage(raw,ch,1);
  if(first.items.length!==landing.length || first.items.some((b,i)=>b.id!==landing[i].id || b.title!==landing[i].title ||
    b.author!==landing[i].author || b.channelRank!==landing[i].rank || b.heatDisplay!==landing[i].heatDisplay))
    throw Error('七猫'+channels[ch]+'日榜首页与分页数据不一致。');
  const items=[...first.items], last=Math.ceil(first.total/20);
  for(let p=2;p<=last;p+=2){
    const pages=await Promise.all([p,p+1].filter(n=>n<=last).map(async n=>parsePage(await source(read,pageUrl(ch,n),at),ch,n,first)));
    for(const page of pages)items.push(...page.items);
  }
  if(items.length!==first.total || new Set(items.map(b=>b.id)).size!==first.total || items.some((b,i)=>i && items[i-1].heat<b.heat))
    throw Error('七猫'+channels[ch]+'日榜存在重复、漏项或热度倒序。');
  return items;
}
async function collect(read,now=Date.now) {
  const start=now(), [boy,girl]=await Promise.all(['boy','girl'].map(ch=>readChannel(read,ch,start)));
  const finish=now(), asOf=offset(day(start),-1);
  if(day(finish)!==day(start))throw Error('核对跨过北京时间零点，请重新读取同一天的两张日榜。');
  const all=[...boy,...girl].sort((a,b)=>b.heat-a.heat || a.channelRank-b.channelRank || a.channel.localeCompare(b.channel));
  if(new Set(all.map(b=>b.id)).size!==all.length)throw Error('七猫两张日榜存在重复书号，合排名次待核。');
  let rank=0;
  const items=all.slice(0,50).map((b,i)=>{
    if(!i || b.heat!==all[i-1].heat)rank=i+1;
    return {...b,rank,tied:all[i+1]?.heat===b.heat || rank!==i+1};
  });
  const cutoff=items.at(-1)?.heat;
  const cutoffTies=all.slice(items.length).filter(b=>b.heat===cutoff).length;
  const fetchedAt=new Date(finish).toISOString();
  const id='qimao-'+asOf+'-'+createHash('sha256').update(JSON.stringify(items)).digest('hex').slice(0,20);
  return {schema:SCHEMA,id,kind:'novel',mode:'ranking',boardKind:'daily-heat',platform:'qimao',sourceId:'qimao-public',
    sourceName:NAME,sourceUrl:SOURCE,sourcePageUrl:SOURCE,origin:'official',sourceUpdatedAt:null,asOf,fetchedAt,collectedAt:fetchedAt,status:'ok',stale:false,
    coverage:{boy:boy.length,girl:girl.length},cutoffTies,items,warnings:['按两张官方日榜的昨日热度合排前 '+items.length+' 部。同档热度并列，原榜名次见各书。']};
}
function valid(s) {
  if(s?.schema!==SCHEMA || s.boardKind!=='daily-heat' || s.platform!=='qimao' || s.sourceId!=='qimao-public' || s.sourceUrl!==SOURCE || !validDay(s.asOf) || !Number.isFinite(Date.parse(s.fetchedAt)) ||
    s.asOf!==offset(day(s.fetchedAt),-1) || !Object.keys(channels).every(ch=>Number.isSafeInteger(s.coverage?.[ch]) && s.coverage[ch]>0) ||
    !Array.isArray(s.items) || s.items.length!==Math.min(50,s.coverage.boy+s.coverage.girl) || new Set(s.items.map(b=>b?.id)).size!==s.items.length)return false;
  const positions=new Map();let rank=0;
  return s.items.every((b,i)=>{
    if(!b || !Object.hasOwn(channels,b.channel) || !digits(b.id) || b.url!==bookUrl(b.id) || b.sourceUrl!==boardUrl(b.channel) ||
      !b.title || !b.author || b.heat==null || b.heat!==heatValue(b.heatDisplay) || b.channelRank!==(positions.get(b.channel) || 0)+1 ||
      b.channelRank>s.coverage[b.channel] || i && b.heat>s.items[i-1].heat)return false;
    positions.set(b.channel,b.channelRank);
    if(!i || b.heat!==s.items[i-1].heat)rank=i+1;
    return b.rank===rank && b.bookId===b.id && b.boardKind==='daily-heat' && b.channelLabel===channels[b.channel]+'日榜' &&
      b.boardTag===b.channelLabel+'第 '+b.channelRank+' 名' && b.metrics?.昨日热度===b.heatDisplay;
  });
}
function init(db){
  db.exec('CREATE TABLE IF NOT EXISTS qimao_last_failure (id INTEGER PRIMARY KEY,at TEXT NOT NULL,message TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS qimao_daily_boards (id TEXT PRIMARY KEY, day TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL); CREATE INDEX IF NOT EXISTS qimao_days ON qimao_daily_boards(day,observed)');
}
function remember(db,snap){
  if(!valid(snap) || snap.stale || snap.error)return;
  init(db);
  db.prepare('DELETE FROM qimao_last_failure WHERE at<=?').run(snap.fetchedAt);
  db.prepare('INSERT INTO qimao_daily_boards VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=qimao_daily_boards.observed')
    .run(snap.id,snap.asOf,snap.fetchedAt,JSON.stringify(snap));
}
function selected(db,id,asOf){
  init(db);
  const row=id?db.prepare('SELECT payload FROM qimao_daily_boards WHERE id=?').get(id):
    asOf?db.prepare('SELECT payload FROM qimao_daily_boards WHERE day=? ORDER BY observed DESC LIMIT 1').get(asOf):
    db.prepare('SELECT payload FROM qimao_daily_boards ORDER BY day DESC,observed DESC LIMIT 1').get();
  const snap=row?JSON.parse(row.payload):null;
  return snap && (!asOf || snap.asOf===asOf) && valid(snap)?snap:null;
}
function failed(db,at,message){
  init(db);db.prepare('INSERT OR REPLACE INTO qimao_last_failure VALUES(1,?,?)').run(at,String(message).slice(0,240));
}
function view(db,snapshot,now=Date.now()){
  const error=db.prepare('SELECT at,message FROM qimao_last_failure WHERE at>=?').get(snapshot.fetchedAt);
  return {...snapshot,publicPreview:true,attemptedAt:error?.at || snapshot.fetchedAt,
    stale:!!error || snapshot.asOf!==offset(day(now),-1),...(error?{error:{message:error.message}}:{}),
    cache:{expiresAt:new Date(Date.parse(snapshot.fetchedAt)+3600000).toISOString()}};
}
function history(db,id,end,days,selection){
  if(!digits(id) || !validDay(end) || ![7,14,30,90].includes(days))throw Error('七猫作品或所选日期范围无效。');
  init(db);
  const first=offset(end,1-days), rows=db.prepare('SELECT day,payload FROM qimao_daily_boards WHERE day BETWEEN ? AND ? ORDER BY observed').all(offset(first,-1),end);
  const byDay=new Map(rows.map(r=>[r.day,JSON.parse(r.payload)]));
  if(selection)byDay.set(end,selection);
  const point=date=>{
    const snap=byDay.get(date), b=snap?.items.find(v=>v.id===id);
    const observed=b || (snap && !snap.partial);
    return {day:date,state:b?'ranked':observed?'outside':'missing',rank:b?.rank??null,heat:b?.heat??null,heatDisplay:b?.heatDisplay??null,
      channelRank:b?.channelRank??null,channelLabel:b?.channelLabel??null,observedAt:observed?snap.fetchedAt:null,sourceUrl:b?.sourceUrl || (observed?SOURCE:null),
      ...(b?.heat!=null?{metricObservedAt:snap.fetchedAt,metricSourceUrl:b.sourceUrl || SOURCE,
        metricSourceName:snap.partial?'七猫大热日榜公开存档':'七猫官方大热日榜'}:{}),
      ...(b && snap.partial?{archivedAt:snap.fetchedAt,rankSourceName:'双频道公开存档可核实的合排名次'}:{})};
  };
  const points=Array.from({length:days},(_,i)=>point(offset(first,i)));
  return {bookId:id,end,days,points,previous:point(offset(first,-1)),observed:points.filter(p=>p.observedAt).length,ranked:points.filter(p=>p.rank!==null).length};
}
module.exports={ORIGIN,SOURCE,NAME,SCHEMA,bookUrl,boardUrl,plain,field,source,day,offset,validDay,heatValue,collect,valid,remember,selected,failed,view,history};
