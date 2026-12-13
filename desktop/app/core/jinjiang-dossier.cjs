'use strict';

const {createHash} = require('node:crypto');
const {readArchiveJson} = require('./bookstore-archive.cjs');
const {editionCover} = require('./book-cover-image.cjs');
const {MONTHLY_URL,MONTHLY_NAME,isMonthlySnapshot,parseMonthlyRanking} = require('./jinjiang-ranking.cjs');
const {bookUrl,officialBook,isVerifiedBook,synopsis} = require('./jinjiang-book.cjs');
const SCHEMA='reignix.jinjiang.dossier.v1';
const DAY=86400000;
const caches=new WeakMap();
const shDay=time=>new Date(new Date(time).getTime()+8*3600000).toISOString().slice(0,10);
const offset=(day,n)=>new Date(Date.parse(day)+n*DAY).toISOString().slice(0,10);
const dayValid=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && offset(d,0)===d;
const desk=id=>'https://www.jjwxc.net/onebook.php?novelid='+id;
const chapterUrl=(id,n)=>desk(id)+'&chapterid='+n;
function txt(html) {
  return String(html||'').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'').replace(/&nbsp;|&#160;/gi,' ')
    .replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
    .replace(/&amp;/gi,'&').replace(/[ \t\u3000]+/g,' ').replace(/\s*\n\s*/g,'\n').trim();
}
function attribute(tag,name){
  return txt(tag.match(new RegExp('\\b'+name+'\\s*=\\s*["\\x27]([^"\\x27]*)["\\x27]','i'))?.[1]);
}
function directory(html,base){
  const heading=txt(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  if(!heading.startsWith('《'+base.title+'》'+base.author+'_晋江文学城')) throw Error('晋江目录的书名与作者未能核对。');
  const rows=[],seen=new Set();let identity=false;
  for(const tr of html.matchAll(/<tr\b[^>]*\bitemprop=["']chapter["'][^>]*>([\s\S]*?)<\/tr>/gi)){
    const cells=[...tr[1].matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
    const n=Number(txt(cells[0]?.[2])), links=[...(cells[1]?.[2]||'').matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
    const a=links.find(m=>attribute(m[1],'itemprop')==='url' && txt(m[2]));
    if(!Number.isSafeInteger(n)||n<1||seen.has(n)) throw Error('晋江目录的章节编号重复或缺失。');
    seen.add(n);
    let url='',title=a?txt(a[2]):'第 '+n+' 章';
    for(const link of a?[a]:[]){
      const href=attribute(link[1],'href'),rel=attribute(link[1],'rel');
      let parsed;
      try{parsed=new URL(href || rel,desk(base.bookId));}catch{continue;}
      if(!['www.jjwxc.net','my.jjwxc.net'].includes(parsed.hostname) || !['http:','https:'].includes(parsed.protocol)) continue;
      if(parsed.searchParams.get('novelid')!==base.bookId || parsed.searchParams.get('chapterid')!==String(n)) throw Error('晋江目录包含其他作品或章节的地址。');
      identity=true;
      if(href && parsed.hostname==='www.jjwxc.net' && parsed.pathname==='/onebook.php') url=chapterUrl(base.bookId,n);
    }
    const wordCell=cells.find(m=>attribute(m[1],'itemprop')==='wordCount');
    const count=txt(wordCell?.[2]).replace(/,/g,'');
    const date=tr[1].match(/章节首发时间[：:]\s*(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)/);
    rows.push({n,title,summary:txt(cells[2]?.[2]).slice(0,180),words:/^\d+$/.test(count)?Number(count):null,
      publishedDay:date&&dayValid(date[1])?date[1]:null,url});
  }
  if(!identity || !rows.length) throw Error('晋江尚未返回可核对的本书目录。');
  rows.sort((a,b)=>a.n-b.n);
  return rows;
}
function chapter(html,base,entry){
  const title=txt(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]).replace(/[\s\u3000]+/g,'');
  const work=('《'+base.title+'》'+base.author).replace(/[\s\u3000]+/g,'');
  const id=[...html.matchAll(/<input\b[^>]*>/gi)].some(([tag])=>attribute(tag,'name')==='novelid'&&attribute(tag,'value')===base.bookId);
  if(!id || !title.startsWith(work+'^第'+entry.n+'章^') || !title.endsWith('晋江文学城')) return '';
  const block=html.match(/<div\b[^>]*\bid=["']paragraph_comment_content["'][^>]*>([\s\S]*?)<\/div>/i);
  const body=txt(block?.[1]),len=body.replace(/\s/g,'').length;
  if(!entry.words || !len) return '';
  if(entry.words<100 ? len!==entry.words : len<100 || len<entry.words*.83 || len>entry.words*1.35) return '';
  if(body.length<=6500) return body;
  const mid=Math.floor(body.length/2);
  return body.slice(0,1700)+'\n〔中段节选〕\n'+body.slice(mid-850,mid+850)+'\n〔章末节选〕\n'+body.slice(-1900);
}
function init(db){
  if(caches.has(db)) return caches.get(db);
  db.exec('CREATE TABLE IF NOT EXISTS jinjiang_monthly_observations (observed_at TEXT PRIMARY KEY, day TEXT NOT NULL, snapshot_id TEXT NOT NULL, items TEXT NOT NULL); CREATE INDEX IF NOT EXISTS jinjiang_monthly_day ON jinjiang_monthly_observations(day,observed_at)');
  db.exec('CREATE TABLE IF NOT EXISTS jinjiang_archived_scores(day TEXT PRIMARY KEY, observed_at TEXT NOT NULL, items TEXT NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS jinjiang_verified_profiles(book TEXT PRIMARY KEY, profile TEXT NOT NULL)');
  const cache=new Map();caches.set(db,cache);return cache;
}
function remember(db,snap){
  if(!db || !isMonthlySnapshot(snap)) return;
  const at=snap.fetchedAt || snap.collectedAt, t=Date.parse(at);
  if(!Number.isFinite(t)) return;
  const items=snap.items.map(b=>({bookId:b.id,title:b.title,author:b.author,category:b.category,rank:b.rank,points:b.metrics.作品积分,url:b.url}));
  init(db);
  db.prepare('INSERT OR IGNORE INTO jinjiang_monthly_observations VALUES (?,?,?,?)').run(new Date(t).toISOString(),shDay(t),String(snap.id||''),JSON.stringify(items));
}
function selected(db,{snapshotId,asOf}={},now=Date.now()){
  init(db);
  if(asOf && (!dayValid(asOf) || asOf>shDay(now))) throw Error('晋江观测日期无效。');
  const exact=snapshotId && db.prepare('SELECT * FROM jinjiang_monthly_observations WHERE snapshot_id=? ORDER BY observed_at DESC LIMIT 1').get(snapshotId);
  if(exact && (!asOf || exact.day===asOf)) return exact;
  if(snapshotId) return null;
  return db.prepare('SELECT * FROM jinjiang_monthly_observations WHERE day=? ORDER BY observed_at DESC LIMIT 1').get(asOf || shDay(now));
}
function history(db,id,end,days,selection){
  bookUrl(id);init(db);
  if(!dayValid(end) || ![7,14,30,90].includes(days)) throw Error('请选择 7、14、30 或 90 天的晋江记录。');
  const first=offset(end,1-days);
  const saved=db.prepare('SELECT * FROM jinjiang_monthly_observations WHERE day BETWEEN ? AND ? ORDER BY observed_at').all(offset(first,-1),end);
  const daily=new Map(saved.map(r=>[r.day,r]));
  if(selection?.day===end)daily.set(end,selection);
  const point=day=>{
    const snap=daily.get(day),book=snap&&JSON.parse(snap.items).find(b=>b.bookId===id);
    return {day,state:book?'ranked':snap?'outside':'missing',rank:book?.rank??null,points:book?.points??null,observedAt:snap?.observed_at||null,sourceUrl:snap?MONTHLY_URL:null,
      ...(book?.points!=null?{metricObservedAt:snap.observed_at,metricSourceUrl:MONTHLY_URL,metricSourceName:'晋江官方言情月榜'}:{})};
  };
  const points=Array.from({length:days},(_,i)=>point(offset(first,i)));
  return {bookId:id,end,days,points,previous:point(offset(first,-1)),observed:points.filter(p=>p.state!=='missing').length,ranked:points.filter(p=>p.rank!==null).length};
}
const archiveUrl=day=>'https://raw.githubusercontent.com/dylan-byte-max/novel-tracker/main/data/jjwxc/history/'+day+'.json';
const archiveJobs=new WeakMap();
async function scoreDay(db,day,fetcher,now,signal,retry){
  const prior=db.prepare('SELECT * FROM jinjiang_archived_scores WHERE day=?').get(day);
  if(prior && day<shDay(now()) && Object.hasOwn(JSON.parse(prior.items)[0] || {},'romanceRank'))return prior;
  if(!archiveJobs.has(db))archiveJobs.set(db,new Map());
  const jobs=archiveJobs.get(db),last=jobs.get(day);
  if(last && (last.pending || !retry && last.until>now()))return last.task;
  const task=(async()=>{
    const data=await readArchiveJson(archiveUrl(day),{fetcher,signal,limit:600000});
    const at=Date.parse(String(data.update_time).replace(' ','T')+'+08:00');
    if(data.update_date!==day || !Number.isFinite(at) || at>now() || shDay(at)!==day || data.platform!=='jjwxc' ||
      data.source!=='晋江文学城·积分月榜' || data.source_url!=='https://www.jjwxc.net/topten.php?orderstr=5&t=2' ||
      !Array.isArray(data.books) || data.books.length!==50 || data.total_count!==50)return prior;
    const items=data.books.filter(b=>typeof b.book_id==='string' && /^[1-9]\d{2,19}$/.test(b.book_id) &&
      b.book_url===desk(b.book_id) && typeof b.book_name==='string' && typeof b.author==='string' && Number.isSafeInteger(b.score) && b.score>=0)
      .map(b=>({id:b.book_id,title:b.book_name,author:b.author,points:b.score}));
    if(items.length!==50 || new Set(items.map(b=>b.id)).size!==50)return prior;
    // An ordered prefix of the combined board contains every preceding romance entry.
    // A book missing from that prefix cannot establish absence from the romance top 50.
    const channelOrder=data.books.every((b,i)=>b.rank===i+1 && ['言情','纯爱','百合','无CP'].includes(b.genre) &&
      b.channel===b.genre && b.all_tags?.[1]===b.genre && (i===0 || data.books[i-1].score>=b.score));
    let position=0;
    const scores=new Set(),tied=new Set();
    if(channelOrder)for(const b of data.books.filter(b=>b.genre==='言情')){
      if(scores.has(b.score))tied.add(b.score);
      scores.add(b.score);
    }
    for(const [i,item] of items.entries()){
      if(channelOrder){
        item.romanceRank=null;
        if(data.books[i].genre==='言情'){
          position++;
          if(!tied.has(item.points))item.romanceRank=position;
        }
      }
    }
    const stamp=new Date(at).toISOString(),payload=JSON.stringify(items);
    const write=db.prepare('INSERT INTO jinjiang_archived_scores VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,items=excluded.items WHERE excluded.observed_at>=jinjiang_archived_scores.observed_at').run(day,stamp,payload);
    return write.changes?{day,observed_at:stamp,items:payload}:prior;
  })().catch(()=>prior);
  const slot={pending:true,task};jobs.set(day,slot);
  try{const row=await task;slot.until=now()+(row && Object.hasOwn(JSON.parse(row.items)[0]||{},'romanceRank')?300000:15000);return row;}finally{slot.pending=false;
    for(const [key,v] of jobs)if(!v.pending && v.until<=now())jobs.delete(key);}
}
async function scoreHistory(db,ref,end,days,snap,fetcher,now,retry=false){
  const result=history(db,ref.bookId,end,days,snap);
  if(!ref.title || !ref.author)return result;
  const candidates=[result.previous,...result.points].filter(p=>p.points==null).reverse();
  const saved=db.prepare('SELECT * FROM jinjiang_archived_scores WHERE day BETWEEN ? AND ?').all(result.previous.day,end);
  const byDay=new Map(saved.map(row=>[row.day,row]));
  function apply(p,row){
    if(!row || snap && row.observed_at>snap.observed_at)return;
    const book=JSON.parse(row.items).find(b=>b.id===ref.bookId && b.title===ref.title && b.author===ref.author);
    if(book)Object.assign(p,{points:book.points,metricObservedAt:row.observed_at,metricSourceUrl:archiveUrl(p.day),metricSourceName:'晋江作品积分公开存档'});
    if(p.state==='missing' && book?.romanceRank)Object.assign(p,{state:'ranked',rank:book.romanceRank,observedAt:row.observed_at,
      sourceUrl:archiveUrl(p.day),rankSourceName:'晋江月榜存档 · 言情顺位'});
  }
  for(const p of candidates)apply(p,byDay.get(p.day));
  const missing=fetcher?candidates.filter(p=>p.state!=='ranked' || p.day===shDay(now())):[];
  const signal=AbortSignal.timeout(14500);
  let cursor=0;
  async function read(){
    while(cursor<missing.length && !signal.aborted){
      const p=missing[cursor++];
      apply(p,await scoreDay(db,p.day,fetcher,now,signal,retry));
    }
  }
  await Promise.all(Array.from({length:Math.min(4,missing.length)},read));
  return {...result,observed:result.points.filter(p=>p.state!=='missing').length,ranked:result.points.filter(p=>p.rank!=null).length};
}
function publications(catalog,end) {
  const complete=catalog.length && catalog.every((ch,i)=>ch.n===i+1 && ch.publishedDay);
  const byDay=new Map();
  for(const ch of catalog){
    if(!ch.publishedDay || ch.publishedDay>end) continue;
    const v=byDay.get(ch.publishedDay)||{published:0,publishedWords:0};
    v.published++; v.publishedWords=ch.words===null || v.publishedWords===null?null:v.publishedWords+ch.words;
    byDay.set(ch.publishedDay,v);
  }
  return Array.from({length:90},(_,i)=>offset(end,i-89)).filter(day=>byDay.has(day) || (complete && day>=catalog[0].publishedDay))
    .map(day=>({day,...(byDay.get(day)||{published:0,publishedWords:0})}));
}
async function checkedPage(fetchPage,url){
  const raw=await fetchPage(url);
  if(typeof raw==='string') return raw;
  if(raw?.url && raw.url!==url) throw Error('晋江返回的页面地址与作品不一致。');
  return raw?.text || '';
}
async function materials(db,base,fetchPage,now,force){
  const cache=init(db),key=JSON.stringify([base.bookId,base.title,base.author]),prior=cache.get(key);
  if(prior && (prior.pending || (!force && now()<prior.expires))) return prior.task;
  const task=(async()=>{
    const page=await checkedPage(fetchPage,desk(base.bookId));
    const catalog=directory(page,base);
    const image=[...page.matchAll(/<img\b[^>]*>/gi)].find(([tag])=>attribute(tag,'itemprop')==='image')?.[0] || '';
    const coverSources=[attribute(image,'src'),attribute(image,'_src')];
    const openings=await Promise.all(catalog.filter(ch=>ch.n<=3).map(async c=>{
      const ch={...c,title:c.summary && c.title!==c.summary?c.title+' · '+c.summary:c.title,provider:'晋江文学城',sample:''};
      if(ch.url) try{ch.sample=chapter(await checkedPage(fetchPage,ch.url),base,ch);}catch{}
      return ch;
    }));
    return {catalog,openings,coverSources,checkedDay:shDay(now())};
  })();
  const slot={pending:true,task};cache.set(key,slot);
  try{
    const value=await task;slot.pending=false;slot.value=value;slot.expires=now()+(value.openings.filter(c=>c.sample).length===3?900000:45000);
    if(cache.size>32) for(const [k,v] of cache) if(!v.pending && k!==key){cache.delete(k);break;}
    return value;
  }catch(e){
    if(prior?.value){
      const fallback={...prior.value,cached:true};
      cache.set(key,{task:Promise.resolve(fallback),value:prior.value,pending:false,expires:now()+15000});
      return fallback;
    }
    cache.delete(key);throw e;
  }
}
async function get(db,input,fetchPage,now=Date.now,base,archiveFetch){
  const id=input.bookId;bookUrl(id);
  const date=shDay(now()),requested=input.asOf || date;
  if(!dayValid(requested) || requested>date) throw Error('晋江观测日期无效。');
  let snap=selected(db,input,now());
  const saved=db.prepare('SELECT profile FROM jinjiang_verified_profiles WHERE book=?').get(id);
  const prior=saved?JSON.parse(saved.profile):null;
  if(input.view==='history'){
    const ref=(snap && JSON.parse(snap.items).find(b=>b.bookId===id)) || base || prior;
    return scoreHistory(db,ref || {bookId:id},requested,input.days||7,snap,archiveFetch,now,input.force===true);
  }
  if(!base){
    try{base=await officialBook(id,fetchPage,now);}
    catch(e){if(!isVerifiedBook(prior,id))throw e;base=prior;}
  }
  if(!isVerifiedBook(base,id)) throw Error('晋江作品信息未能核对。');
  const loadBoard=async()=>{
    if(snap || requested!==date || input.snapshotId) return;
    try{
      const items=parseMonthlyRanking(await checkedPage(fetchPage,MONTHLY_URL));
      remember(db,{sourceUrl:MONTHLY_URL,sourceName:MONTHLY_NAME,items,fetchedAt:new Date(now()).toISOString()});
      snap=selected(db,input,now());
    }catch{}
  };
  const [content]=await Promise.all([materials(db,base,fetchPage,now,input.force===true).catch(()=>({catalog:[],openings:[]})),loadBoard()]);
  const entries=snap?JSON.parse(snap.items):[], member=entries.find(b=>b.bookId===id);
  if(member && (member.title!==base.title || member.author!==base.author)) throw Error('晋江榜单和目录的书名或作者不同。');
  const same=prior?.title===base.title && prior.author===base.author ? prior : null;
  const cover=await editionCover('jinjiang',id,content.coverSources || [same?.coverUrl],same,archiveFetch);
  if(base!==prior || cover.coverUrl!==prior?.coverUrl || cover.coverData!==prior?.coverData)
    db.prepare('INSERT OR REPLACE INTO jinjiang_verified_profiles VALUES(?,?)').run(id,JSON.stringify({...base,...cover}));
  const asOf=snap?.day||requested, hist=await scoreHistory(db,base,asOf,7,snap,archiveFetch,now,input.force===true);
  hist.publications=publications(content.catalog,content.cached && content.checkedDay<asOf?content.checkedDay:asOf);
  const count=content.openings.filter(c=>c.sample).length,latest=content.catalog.at(-1);
  return {...base,...cover,abstract:synopsis(base.abstract),schema:SCHEMA,bookId:id,asOf,rank:member?.rank??null,points:member?.points??null,
    snapshotId:snap?.snapshot_id||null,observedAt:snap?.observed_at||null,words:base.stats.wordCount,chapterTotal:content.catalog.length||null,
    latestChapter:latest?[latest.title,latest.summary,latest.publishedDay].filter(Boolean).join('　'):'',
    history:hist,chapters:content.openings,members:member?[{label:'言情月榜',rank:member.rank,sourceUrl:MONTHLY_URL}]:[],
    related:entries.filter(b=>b.bookId!==id && b.category===member?.category).slice(0,4).map(b=>({...b,reason:'同一言情月榜 · '+b.category})),
    openingIssue:count===3?'':'已核对公开开篇 '+count+'/3 章',boardLabel:'晋江言情月榜',boardUrl:MONTHLY_URL,
    evidenceId:createHash('sha256').update(JSON.stringify([id,base.title,base.author,content.openings,base.abstract])).digest('hex')};
}
function isDossier(d,id){
  return d?.schema===SCHEMA && isVerifiedBook({...d,schema:'reignix.jinjiang.book.v1'},id) &&
    d.history?.bookId===id && d.history.end===d.asOf && Array.isArray(d.chapters) && Array.isArray(d.related) &&
    d.chapters.every(ch=>[1,2,3].includes(ch.n) && (!ch.url || ch.url===chapterUrl(id,ch.n)));
}
module.exports={SCHEMA,get,remember,selected,history,directory,chapter,publications,isDossier};

