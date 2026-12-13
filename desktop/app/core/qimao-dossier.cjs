'use strict';
const q=require('./qimao-ranking.cjs');
const archive=require('./qimao-archive.cjs');
const {createHash}=require('node:crypto');
const {editionCover}=require('./book-cover-image.cjs');
const SCHEMA='reignix.qimao.dossier.v1';
const compact=s=>q.plain(s).replace(/\s/g,'');
function profile(html,id) {
  const url=q.bookUrl(id);
  const title=q.plain(q.field(q.field(html,'div','title'),'span','txt'));
  const author=q.plain(q.field(html,'div','sub-title').match(/作者[：:]\s*<em\b[^>]*>\s*<a\b[^>]*>([\s\S]*?)<\/a>/)?.[1]);
  const latest=q.field(html,'span','update-chapter-title');
  const last=latest.match(/href=["'](?:https:\/\/www\.qimao\.com)?\/shuku\/(\d+)-(\d+)\/["']/);
  if(!title || !author || last?.[1]!==id)throw Error('七猫作品页的书号、书名或作者未能核实。');
  const tags=q.field(html,'div','tags-wrap');
  const topics=[...tags.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map(m=>q.plain(m[1]));
  const stats=q.plain(q.field(html,'div','statistics-wrap')).replace(/\s/g,'');
  const header=q.field(html,'div','book-information');
  const image=header.match(/<div\b[^>]*class=["']wrap-pic["'][^>]*>\s*(<img\b[^>]*>)/i)?.[1] || '';
  return {platform:'qimao',platformName:'七猫中文网',bookId:id,title,author,url,bookstoreUrl:url,abstract:q.plain(q.field(html,'p','intro')),
    coverUrl:q.plain(image.match(/<img\b[^>]*\ssrc=["']([^"']+)["']/i)?.[1]),
    creationStatus:q.plain(tags.match(/<em\b[^>]*>([^<]+)<\/em>/)?.[1]),category:topics.join(' · '),topics:[],
    profile:{wordsLabel:stats.match(/^[\d.]+[万亿]?字/)?.[0] || ''},latestChapter:q.plain(latest),latestId:last[2],latestUpdateDay:q.plain(q.field(html,'span','update-time')).slice(0,10)};
}
function readDirectory(body,base,acceptSharedPrefix){
  const raw=JSON.parse(body)?.data?.chapters;
  if(!Array.isArray(raw) || !raw.length || raw.length>30000)throw Error('七猫作品目录暂不可用。');
  const entries=raw.map((c,i)=>{
    const n=Number(c.index), id=String(c.id), seconds=Number(c.update_time);
    if(n!==i+1 || !/^[1-9]\d{0,16}$/.test(id) || !c.title)throw Error('七猫作品目录缺少连续的章节编号。');
    return {n,id,title:c.title.trim(),words:/^\d+$/.test(String(c.words))?Number(c.words):null,
      updatedDay:Number.isSafeInteger(seconds)&&seconds>0&&seconds<1e11?q.day(seconds*1000):null,
      url:q.ORIGIN+'/shuku/'+base.bookId+'-'+id+'/',public:String(c.is_vip)==='0'};
  });
  if(new Set(entries.map(c=>c.id)).size!==entries.length)throw Error('七猫目录出现重复章节。');
  if(entries.at(-1).id===base.latestId)return {entries};
  const last=entries.findIndex(c=>c.id===base.latestId && compact(c.title)===compact(base.latestChapter));
  if(!acceptSharedPrefix || last<0)throw Error('七猫目录与作品页最新章不一致。');
  // A later edition of the directory can contain the book page's exact last chapter.
  // A day touched by an unconfirmed chapter cannot be reported as complete.
  const boundaryDays=entries.slice(last).map(c=>c.updatedDay);
  const through=boundaryDays.every(Boolean)?q.offset(boundaryDays.sort()[0],-1):null;
  return {entries:entries.slice(0,last+1),catalogPartial:true,catalogVerifiedThrough:through};
}
function directory(body,base){return readDirectory(body,base,false).entries;}
function sample(html,base,c){
  const meta=compact(q.field(html,'dl','chapter-tips'));
  if(compact(q.field(html,'h2','chapter-title'))!==compact(c.title) || !meta.includes('书名：'+compact(base.title)+'作者：'+compact(base.author)+'本章字数：'+c.words+'更新时间：'))return '';
  const article=html.match(/<div\b[^>]*class=["']article["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const body=[...article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m=>q.plain(m[1])).filter(Boolean).join('\n');
  const n=compact(body).length;
  if(!c.words || n<100 || n<c.words*.82 || n>c.words*1.35)return '';
  if(body.length<=6400)return body;
  const mid=Math.floor(body.length/2);
  return body.slice(0,1700)+'\n〔中段节选〕\n'+body.slice(mid-850,mid+850)+'\n〔章末节选〕\n'+body.slice(-1900);
}
function publications(entries,end,conflicts=[]){
  const groups=new Map(),begin=q.offset(end,-89);
  for(const c of entries){
    if(!c.updatedDay || c.updatedDay<begin || c.updatedDay>end)continue;
    const p=groups.get(c.updatedDay) || {day:c.updatedDay,published:0,publishedWords:0};
    p.published++;p.publishedWords=c.words===null || p.publishedWords===null?null:p.publishedWords+c.words;
    groups.set(p.day,p);
  }
  const dates=entries.map(c=>c.updatedDay).filter(Boolean).sort();
  if(entries.length && dates.length===entries.length)for(let d=dates[0]>begin?dates[0]:begin;d<=end;d=q.offset(d,1))
    if(!groups.has(d))groups.set(d,{day:d,published:0,publishedWords:0});
  for(const d of conflicts)groups.delete(d);
  return [...groups.values()].sort((a,b)=>a.day.localeCompare(b.day));
}
const pending=new WeakMap();
async function materials(db,id,read,now,force,imageFetch) {
  db.exec('CREATE TABLE IF NOT EXISTS qimao_book_profiles(book TEXT PRIMARY KEY, observed TEXT NOT NULL, payload TEXT NOT NULL)');
  const cache=db.prepare('SELECT * FROM qimao_book_profiles WHERE book=?').get(id);
  const prior=cache?JSON.parse(cache.payload):null;
  if(prior && Object.hasOwn(prior,'coverData') && !force && now()-Date.parse(cache.observed)<(prior.chapters.filter(c=>c.sample).length===3 && !prior.catalogStale && !prior.catalogPartial && (!prior.coverUrl || prior.coverData)?900000:30000))return prior;
  if(!pending.has(db))pending.set(db,new Map());
  const jobs=pending.get(db);
  if(jobs.has(id))return jobs.get(id);
  const task=(async()=>{
    try {
      const [html,list]=await Promise.allSettled([q.source(read,q.bookUrl(id)),q.source(read,q.ORIGIN+'/qimaoapi/api/book/chapter-list?book_id='+id)]);
      if(html.status==='rejected')throw html.reason;
      const base=profile(html.value,id);
      const same=prior?.title===base.title && prior.author===base.author ? prior : null;
      const cover=await editionCover('qimao',id,[base.coverUrl],same,imageFetch);
      Object.assign(base,cover);
      let verified;
      try{
        if(list.status==='rejected')throw list.reason;
        verified=readDirectory(list.value,base,true);
      }catch{
        const checkedAt=new Date(now()).toISOString();
        if(same?.latestId===base.latestId && same.latestUpdateDay===base.latestUpdateDay && same.catalog?.length)
          return {...same,...base,catalogStale:true,catalogObservedAt:same.catalogObservedAt || same.profileObservedAt,profileObservedAt:checkedAt};
        const partial={...base,catalog:[],chapters:[],chapterTotal:null,catalogStale:true,profileObservedAt:checkedAt};
        if(!prior || !prior.catalog?.length)db.prepare('INSERT OR REPLACE INTO qimao_book_profiles VALUES(?,?,?)').run(id,checkedAt,JSON.stringify(partial));
        return partial;
      }
      const {entries,...coverage}=verified;
      const chapters=await Promise.all(entries.slice(0,3).map(async c=>{
        let text='';
        if(c.public)try{text=sample(await q.source(read,c.url),base,c);}catch{}
        return {n:c.n,id:c.id,title:c.title,url:c.public?c.url:'',provider:'七猫中文网',sample:text,words:c.words};
      }));
      const catalog=entries.map(({updatedDay,words})=>({updatedDay,words}));
      const catalogDay=entries.at(-1).updatedDay;
      const updateConflicts=q.validDay(base.latestUpdateDay) && catalogDay && catalogDay!==base.latestUpdateDay?[catalogDay,base.latestUpdateDay]:[];
      const value={...base,...coverage,catalog,updateConflicts,chapterTotal:coverage.catalogPartial?null:entries.length,chapters,profileObservedAt:new Date(now()).toISOString()};
      if(prior && prior.title===base.title && prior.author===base.author)for(const c of chapters){
        const old=prior.chapters.find(p=>p.id===c.id && p.title===c.title && p.words===c.words && p.url===c.url);
        if(!c.sample && c.url && old?.sample){c.sample=old.sample;c.cached=true;}
      }
      db.prepare('INSERT OR REPLACE INTO qimao_book_profiles VALUES(?,?,?)').run(id,value.profileObservedAt,JSON.stringify(value));
      return value;
    }catch(e){if(prior)return {...prior,profileStale:true};throw e;}
  })().finally(()=>jobs.delete(id));
  jobs.set(id,task);return task;
}
async function get(db,input,read,now=Date.now,archiveFetch){
  const id=input.bookId;q.bookUrl(id);
  const lastDay=q.offset(q.day(now()),-1);
  if(input.asOf && (!q.validDay(input.asOf) || input.asOf>lastDay))throw Error('七猫统计日无效。');
  let snap=q.selected(db,input.snapshotId,input.asOf) || archive.storedSelection(db,input.snapshotId,input.asOf,lastDay);
  if(input.snapshotId && !snap) throw Error('所选七猫榜单快照尚未同步。');
  if(input.view==='history'){
    const ref=snap?.items.find(b=>b.id===id) || q.selected(db)?.items.find(b=>b.id===id);
    return archive.fill(db,q.history(db,id,input.asOf || snap?.asOf || lastDay,input.days || 7,snap),ref,now,archiveFetch);
  }
  if(!snap && !input.asOf){try{snap=await q.collect(read,now);q.remember(db,snap);}catch{}}
  const member=snap?.items.find(b=>b.id===id);
  let material;
  try {
    material=await materials(db,id,read,now,input.force===true,archiveFetch);
    if(member && (member.title!==material.title || member.author!==material.author))throw Error('七猫书目与原榜身份不符。');
  } catch(error) {
    if(!member)throw error;
    const url=q.bookUrl(id);
    material={platform:'qimao',platformName:'七猫中文网',bookId:id,title:member.title,author:member.author,
      url,bookstoreUrl:url,abstract:member.abstract,category:member.category,topics:member.topics || [],
      profileStatus:'board-only',profile:{wordsLabel:member.wordsLabel || ''},catalog:[],chapters:[],chapterTotal:null,
      catalogStale:true,openingIssue:'已核对七猫日榜。作品页暂未核实，目录和开篇待读取。'};
  }
  const {catalog,...base}=material;
  const asOf=snap?.asOf || input.asOf || lastDay, history=await archive.fill(db,q.history(db,id,asOf,7,snap),base,now,archiveFetch);
  const checkedCatalog=base.catalogObservedAt || base.profileObservedAt;
  const catalogEnd=base.catalogPartial ? base.catalogVerifiedThrough : (base.catalogStale || base.profileStale) && checkedCatalog ? q.day(checkedCatalog) : asOf;
  history.publications=catalogEnd?publications(catalog,catalogEnd<asOf?catalogEnd:asOf,base.updateConflicts):[];
  const count=base.chapters.filter(c=>c.sample).length;
  return {...base,schema:SCHEMA,asOf,boardKind:'daily-heat',boardLabel:'七猫昨日热度合排',boardUrl:member?.sourceUrl || snap?.sourceUrl || q.SOURCE,
    snapshotId:snap?.id || null,observedAt:snap?.fetchedAt || null,rank:member?.rank??null,heatDisplay:member?.heatDisplay??null,tied:member?member.tied:false,
    history,openingIssue:base.openingIssue || (count===3?'':'已核对公开开篇 '+count+'/3 章'),members:member?[{label:member.channelLabel,rank:member.channelRank,sourceUrl:member.sourceUrl}]:[],
    related:(snap?.items||[]).filter(b=>b.id!==id && b.category===base.category).slice(0,4).map(b=>({bookId:b.id,title:b.title,author:b.author,rank:b.rank,reason:'同榜 · '+b.category})),
    evidenceId:createHash('sha256').update(JSON.stringify([id,base.title,base.author,base.abstract,base.chapters])).digest('hex')};
}
function isDossier(d,id){
  return d?.schema===SCHEMA && d.bookId===id && d.platform==='qimao' && d.bookstoreUrl===q.bookUrl(id) && d.title && d.author &&
    d.history?.bookId===id && d.history.end===d.asOf && Array.isArray(d.members) && Array.isArray(d.chapters) && d.chapters.every((c,i)=>
      c.n===i+1 && c.n<=3 && /^\d+$/.test(c.id) && (!c.url || c.url===q.ORIGIN+'/shuku/'+id+'-'+c.id+'/'));
}
module.exports={get,isDossier,profile,directory,sample,publications};
