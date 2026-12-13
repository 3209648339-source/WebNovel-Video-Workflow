'use strict';
const {createHash}=require('node:crypto');
const q=require('./shuqi-ranking.cjs');
const observations=require('./shuqi-history.cjs');
const {shuqiMetric,pageState}=require('./qidian-readership.cjs');
const {plain}=require('./qimao-ranking.cjs');
const {fetchCover,shuqiCoverUrl}=require('./book-cover-image.cjs');
const SCHEMA='reignix.shuqi.dossier.v1';
const positive=n=>Number.isSafeInteger(n) && n>0;
function names(list, key) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(v => typeof v === 'string' ? v : v?.[key])
    .filter(v => typeof v === 'string' && v.trim() && v.length <= 60).map(v => v.trim()))].slice(0,24);
}
function publisherRecommendations(html,state,id,observedAt){
  const start=html.indexOf('<div class="recommend-books">');
  const end=html.indexOf('<h2>图书信息</h2>',start);
  if(start<0 || end<0)return [];
  const section=html.slice(start,end);
  if(!section.includes('<h2>相关推荐</h2>'))return [];
  const visible=[...section.matchAll(/<h3\s+class="text"[^>]*>([\s\S]*?)<\/h3>\s*<p\s+class="sub-text"[^>]*>([\s\S]*?)<\/p>/g)];
  const works=state?.recoBooks?.data?.data;
  if(!Array.isArray(works))return [];
  const seen=new Set();
  return visible.slice(0,6).flatMap(([,label,name])=>{
    const title=plain(label),author=plain(name);
    const candidates=works.filter(work=>work?.bookSource==='book' && work.title===title && work.author===author && q.digits(String(work.bookid)));
    const bookId=String(candidates[0]?.bookid);
    if(!title || title.length>160 || !author || author.length>60 || candidates.length!==1 || bookId===id || seen.has(bookId))return [];
    seen.add(bookId);
    return [{bookId,title,author,url:q.bookUrl(bookId),sourceUrl:q.coverUrl(id),observedAt}];
  });
}
function pcAuthorLink(html,book){
  const identity=html.match(/<meta\s+name="mobile-agent"\s+content="format=html5;url=([^"]+)"[^>]*>/i)?.[1];
  const title=plain(html.match(/<span\s+class="bname"[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
  const link=html.match(/<div\s+class="bauthor"[^>]*>\s*作者[：:]\s*<a\s+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
  if(identity!==q.coverUrl(book.bookId) || title!==book.title || plain(link?.[2])!==book.author)return null;
  return q.authorUrl(link[1],book.author);
}
function parseAuthor(html,name,sourceUrl){
  if(sourceUrl!==q.authorUrl(sourceUrl,name) || !/<div\s+class="authormain-page"/.test(html) ||
    plain(html.match(/<p\s+class="am-name"[^>]*>([\s\S]*?)<\/p>/i)?.[1])!==name)return null;
  const biography=plain(html.match(/<p\s+class="am-name-bottom"[^>]*>([\s\S]*?)<\/p>/i)?.[1]).slice(0,200);
  const list=html.match(/<div\s+class="am-title-pen"[^>]*>\s*<span[^>]*>([^<]*)<\/span>\s*<span[^>]*>的作品<\/span>/i);
  const listEnd=list?html.indexOf('<div class="comp-web-bottom">',list.index):-1;
  const works=[],seen=new Set();
  if(listEnd>0 && plain(list[1])===name){
    for(const [,bookId,label] of html.slice(list.index,listEnd).matchAll(/<a\b[^>]*href="\/book\/([1-9]\d{3,14})\.html"[^>]*>\s*<p\s+class="am-right-title"[^>]*>([\s\S]*?)<\/p>/gi)){
      const title=plain(label);
      if(!title || title.length>160 || seen.has(bookId))continue;
      seen.add(bookId);
      works.push({bookId,title,author:name,url:q.bookUrl(bookId)});
      if(works.length===8)break;
    }
  }
  return {name,sourceUrl,...(biography?{biography}:{}),works};
}
async function authorProfile(db,book,ranked,read,now){
  let sourceUrl=q.authorUrl(ranked?.authorSourceUrl,book.author);
  const sourcePage=sourceUrl ? ranked.sourceUrl : q.bookUrl(book.bookId);
  if(!sourceUrl){
    try{sourceUrl=pcAuthorLink(await read(sourcePage,AbortSignal.timeout(2700)),book);}catch{return null;}
  }
  if(!sourceUrl)return null;
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_author_pages(url TEXT PRIMARY KEY,checked TEXT NOT NULL,payload TEXT NOT NULL)`);
  const cached=db.prepare('SELECT checked,payload FROM shuqi_author_pages WHERE url=?').get(sourceUrl);
  const prior=cached && JSON.parse(cached.payload);
  let info;
  if(prior && now()-Date.parse(cached.checked)<24*3600000)info=prior;
  else{
    try{
      const parsed=parseAuthor(await read(sourceUrl,AbortSignal.timeout(2700)),book.author,sourceUrl);
      if(parsed){
        const observedAt=new Date(now()).toISOString();
        info={...parsed,observedAt};
        db.prepare(`INSERT INTO shuqi_author_pages VALUES(?,?,?) ON CONFLICT(url) DO UPDATE SET
          checked=excluded.checked,payload=excluded.payload WHERE excluded.checked>=shuqi_author_pages.checked`)
          .run(sourceUrl,observedAt,JSON.stringify(info));
      }
    }catch{ /* The verified work or ranking page still identifies the public author link. */ }
  }
  return {...(info || {name:book.author,sourceUrl,works:[]}),sourcePage,
    works:(info?.works || []).filter(work=>work.bookId!==book.bookId).slice(0,4)};
}
function profile(html,id,observedAt){
  const state=pageState(html);
  const cover=state?.cover || state?.h5book;
  const b=cover?.bookInfo?.data;
  if(String(b?.bookId)!==id || !b.bookName || !b.authorName)throw Error('书旗作品页未能核实书号、书名和作者。');
  const title=b.bookName.trim(),author=b.authorName.trim(),abstract=plain(b.desc || b.intro);
  const metric=shuqiMetric(html,{title,author,abstract},id,q.bookUrl(id),observedAt);
  let heroes=b.heroName;
  if(typeof heroes==='string'){try{heroes=JSON.parse(heroes);}catch{heroes=[];}}
  const tagSection=html.match(/<div\b[^>]*class="tag-section"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const badges=[...tagSection.matchAll(/<span\b[^>]*>([^<>]{1,24})<\/span>/gi)].map(m=>plain(m[1]));
  const score=b.scoreInfo?.bookScore,rating=score!=null && score!=='' ? Number(score) : null;
  const stars=b.scoreInfo?.commentPeopleNum;
  const latestAt=Number(b.lastChapter?.updateTime);
  const observed=new Date(observedAt);
  const at=Number.isFinite(observed.valueOf())?observed.toISOString():null;
  const publisherRelated=at?publisherRecommendations(html,cover,id,at):[];
  return {bookId:id,title,author,abstract,readers:metric?.count??null,words:positive(b.realTimeWordCount)?b.realTimeWordCount:null,
    platform:'shuqi',platformName:'书旗小说',url:q.bookUrl(id),bookstoreUrl:q.bookUrl(id),category:b.className || '',topics:names(b.tag,'tagName'),
    coverUrl:shuqiCoverUrl(b.imgUrl),heroes:names(heroes,'name'),bookBadges:names(badges,'name'),
    chapterTotal:Number(b.chapterNum) || null,latestId:String(b.lastChapter?.chapterId || ''),firstId:String(b.firstChapter?.chapterId || ''),
    latestChapter:b.lastChapter?.chapterName || '',latestUpdatedAt:positive(latestAt) && latestAt<=4102444800?new Date(latestAt*1000).toISOString():null,
    creationStatus:String(b.state)==='2'?'完结':String(b.state)==='1'?'连载':'',
    ...(publisherRelated.length?{publisherRelated}:{}),
    profile:{provider:'书旗',sourceUrl:q.coverUrl(id),fieldVersion:2,
      score:Number.isFinite(rating) && rating>=0 && rating<=10?rating:null,
      scoreCount:Number.isSafeInteger(stars) && stars>=0?stars:null,
      ...(metric && at?{readership:{label:metric.label,count:metric.count,displayCount:metric.displayCount,sourceUrl:metric.sourceUrl,observedAt:at}}:{}),
      popularity:q.popularityFromCover(b,{id,title,author},observedAt)}};
}
async function observeReading(db,id,read,now,reference,aliases=[],channel){
  const html=await read(q.coverUrl(id)), observedAt=now();
  const exactEvidence=channel && require('./shuqi-subscribe.cjs').bookEvidence;
  const checked=exactEvidence && reference && exactEvidence(html,{...reference,id},observedAt);
  if(checked?.metricState==='delisted'){
    observations.recordSubscriptionIdentity(db,id,channel,false,observedAt);
    throw Object.assign(Error('书旗作品页显示该书已下架。'),{code:'SHUQI_DELISTED',observedAt:checked.metricObservedAt});
  }
  const base=profile(html,id,observedAt);
  if(reference && (reference.author!==base.author || (reference.title!==base.title && !aliases.includes(base.title)))){
    if(channel)observations.recordSubscriptionIdentity(db,id,channel,true,observedAt);
    throw Object.assign(Error('书旗作品的书名或作者与所选记录不符。'),{code:'SHUQI_PROFILE_IDENTITY'});
  }
  if(exactEvidence){
    const publisher=checked?.popularity!=null ? checked : exactEvidence(html,{id,title:base.title,author:base.author},observedAt);
    if(reference)observations.recordSubscriptionIdentity(db,id,channel,false,observedAt);
    if(publisher?.metricState==='delisted')throw Object.assign(Error('书旗作品页显示该书已下架。'),{code:'SHUQI_DELISTED',observedAt:publisher.metricObservedAt});
    base.profile.popularity=publisher?.popularity ?? null;
  }
  const at=new Date(observedAt).toISOString();
  q.measure(db,id,at,base.readers,base.words);
  if(channel==='all' && base.profile.readership)
    observations.rememberReadership(db,base,{at,value:base.profile.readership.count,url:base.profile.readership.sourceUrl});
  q.recordPopularity(db,id,q.day(at),{title:base.title,author:base.author,popularity:base.profile.popularity,popularitySourceUrl:base.profile.sourceUrl,popularityObservedAt:at});
  base.profile.checkedAt=at;
  return base;
}
function catalog(html,book){
  const m=html.match(/<i\b[^>]*class="page-data js-dataChapters"[^>]*>([\s\S]*?)<\/i>/i);
  if(!m)throw Error('书旗作品目录暂未返回。');
  const j=JSON.parse(m[1].trim().replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'));
  return catalogEntries(j,book);
}
function catalogEntries(j,book){
  if(String(j?.bookId)!==book.bookId || j.bookName!==book.title || j.authorName!==book.author || !Array.isArray(j.chapterList))
    throw Error('书旗目录身份与作品页不符。');
  const all=j.chapterList.flatMap(v=>v.volumeList);
  if(!all.length || all.length>30000 || all.length!==Number(j.chapterNum) || all.length!==book.chapterTotal ||
     String(all[0]?.chapterId)!==book.firstId || String(all.at(-1)?.chapterId)!==book.latestId)throw Error('书旗目录和作品页的收录范围不同。');
  const ids=new Set();
  return all.map((c,i)=>{
    const id=String(c.chapterId);
    if(!q.digits(id) || ids.has(id) || !c.chapterName)throw Error('书旗目录有重复或缺少章节身份。');
    ids.add(id);
    const date=typeof c.dateOpen==='string'?c.dateOpen.slice(0,10):null;
    const words=typeof c.wordCount==='string' && /^[1-9]\d*$/.test(c.wordCount)?Number(c.wordCount):c.wordCount;
    return {id,n:i+1,title:c.chapterName.trim(),words:positive(words)?words:null,day:q.validDay(date)?date:null,
      open:c.isFreeRead===true && String(c.payStatus)==='0' && [0,'0','0.0','0.00'].includes(c.chapterPrice) && String(c.shelf)==='1' && !c.chapterLockDesc};
  });
}
async function readDirectory(book,read,readMobile){
  if(readMobile){
    try{return {entries:catalogEntries(await readMobile(book.bookId),book),sourceUrl:q.catalogUrl(book.bookId)};}
    catch(mobileError){
      try{const url=q.ORIGIN+'/reader?bid='+book.bookId;return {entries:catalog(await read(url),book),sourceUrl:url};}
      catch(pcError){throw Error(mobileError.message+' '+pcError.message);}
    }
  }
  const url=q.ORIGIN+'/reader?bid='+book.bookId;
  return {entries:catalog(await read(url),book),sourceUrl:url};
}
function publications(entries,end,observedDay,totalWords){
  const byDay=new Map(),start=q.offset(end,-90),complete=entries.length>0 && entries.every(c=>q.validDay(c.day));
  for(const c of entries){
    if(!c.day)continue;
    const point=byDay.get(c.day) || {day:c.day,published:0,publishedWords:0};
    point.published++;point.publishedWords=c.words==null || point.publishedWords==null?null:point.publishedWords+c.words;
    byDay.set(c.day,point);
  }
  if(complete){
    const first=[...byDay.keys()].sort()[0];
    for(let day=start>first?start:first;day<=end && day<=observedDay;day=q.offset(day,1))
      if(!byDay.has(day))byDay.set(day,{day,published:0,publishedWords:0});
  }
  const sorted=[...byDay.values()].sort((a,b)=>a.day.localeCompare(b.day));
  if(complete && positive(totalWords) && sorted.every(r=>r.publishedWords!==null) &&
     sorted.reduce((sum,r)=>sum+r.publishedWords,0)===totalWords){
    let sum=0;
    for(const r of sorted){sum+=r.publishedWords;r.words=sum;r.wordsEstimated=r.day!==observedDay;}
  }
  return sorted.filter(r=>r.day>=start && r.day<=end && r.day<=observedDay);
}
function catalogSummary(entries,sourceUrl,observedAt){
  if(!entries.length || !sourceUrl || !observedAt)return null;
  const observedDay=q.day(observedAt);
  const dates=entries.map(entry=>entry.day).filter(date=>q.validDay(date) && date<=observedDay).sort();
  const words=entries.filter(entry=>entry.words!=null);
  return {sourceUrl,observedAt,chapterCount:entries.length,datedChapters:dates.length,wordCountChapters:words.length,
    firstPublishedDay:dates[0] || null,latestPublishedDay:dates.at(-1) || null,
    openings:entries.slice(0,3).map(({id,n,day})=>({id,n,day:q.validDay(day) && day<=observedDay?day:null}))};
}
function storedCatalogSummary(book){
  if(book.catalogSummary || !book.catalog?.length || book.catalog.length!==book.chapterTotal || !Array.isArray(book.chapters))
    return book.catalogSummary;
  const entries=book.catalog.map((entry,i)=>({...entry,id:book.chapters[i]?.id,n:i+1}));
  if(entries.slice(0,3).some(entry=>!q.digits(entry.id)))return undefined;
  return catalogSummary(entries,book.catalogSourceUrl,book.catalogObservedAt || book.profileObservedAt);
}
const pending=new WeakMap();
async function materials(db,id,read,now,force,render,imageFetch,readMobile,observeProfile){
  db.exec('CREATE TABLE IF NOT EXISTS shuqi_profiles(book TEXT PRIMARY KEY,observed TEXT NOT NULL,payload TEXT NOT NULL)');
  const row=db.prepare('SELECT * FROM shuqi_profiles WHERE book=?').get(id),prior=row?JSON.parse(row.payload):null;
  if(prior?.profile?.fieldVersion===2 && !force && now()-Date.parse(row.observed)<(
      prior.chapters.filter(c=>c.sample).length===3 && (!prior.coverUrl || prior.coverData && !prior.coverStale)?900000:45000)){
    const summary=storedCatalogSummary(prior);
    return summary?{...prior,catalogSummary:summary}:prior;
  }
  if(!pending.has(db))pending.set(db,new Map());
  const jobs=pending.get(db);
  const active=jobs.get(id);
  if(active){
    if(!force || active.force)return active.promise;
    // An ordinary lookup may have skipped the reader because all three samples were cached.
    try{await active.promise;}catch{ /* The forced lookup has its own source requests. */ }
    return materials(db,id,read,now,true,render,imageFetch,readMobile,observeProfile);
  }
  const job=(async()=>{
    let base;
    try{base=await observeProfile();}catch(e){if(prior)return {...prior,profileStale:true};throw e;}
    const at=base.profile.checkedAt;
    let entries=[],issue='',catalogSourceUrl=null;
    const sameCover=base.coverUrl && base.coverUrl===prior?.coverUrl && prior.title===base.title && prior.author===base.author;
    const [catalogResult,image]=await Promise.allSettled([
      readDirectory(base,read,readMobile).then(result=>({...result,observedAt:new Date(now()).toISOString()})),
      !force && sameCover && prior.coverData && !prior.coverStale ? prior.coverData : fetchCover(base.coverUrl,null,{shuqi:true,request:imageFetch})
    ]);
    if(catalogResult.status==='fulfilled'){entries=catalogResult.value.entries;catalogSourceUrl=catalogResult.value.sourceUrl;}
    else issue=catalogResult.reason.message;
    base.coverData=image.status==='fulfilled'?image.value:'';
    base.coverStale=Boolean(base.coverUrl && !base.coverData);
    if(base.coverStale && sameCover && prior.coverData)base.coverData=prior.coverData;
    const retained=!entries.length && prior?.title===base.title && prior.author===base.author && prior.firstId===base.firstId &&
      prior.latestId===base.latestId && prior.chapterTotal===base.chapterTotal && prior.words===base.words && prior.catalog?.length;
    const opening=retained?prior.chapters.map(c=>({...c,open:c.url===q.readerUrl(id,c.id)})):entries.slice(0,3);
    const chapters=opening.map(c=>({n:c.n,id:c.id,title:c.title,url:c.open?q.readerUrl(id,c.id):'',provider:'书旗小说',words:c.words,sample:''}));
    for(const c of chapters){
      const old=prior?.title===base.title && prior.author===base.author && prior.chapters.find(v=>v.id===c.id && v.title===c.title && v.words===c.words && v.url===c.url);
      if(c.url && old?.sample)Object.assign(c,{sample:old.sample,sampleCached:true,
        ...(old.sampleObservedAt && {sampleObservedAt:old.sampleObservedAt})});
    }
    const wanted=opening.filter((c,i)=>c.open && c.words && (force || !chapters[i].sample));
    const verified=[];
    if(wanted.length){
      try{
        const samples=await render(id,base.title,wanted);
        for(const entry of wanted){
          const sample=samples.get(entry.id);
          if(typeof sample!=='string' || !sample.trim())continue;
          Object.assign(chapters[entry.n-1],{sample,sampleObservedAt:new Date(now()).toISOString(),sampleCached:false});
          verified.push(entry.id);
        }
      }catch(e){issue=e.message;}
    }
    const catalogObservedAt=retained?(prior.catalogObservedAt || prior.profileObservedAt):catalogResult.value?.observedAt || null;
    const summary=retained?storedCatalogSummary(prior):catalogSummary(entries,catalogSourceUrl,catalogObservedAt);
    const value={...base,profileObservedAt:at,catalogSourceUrl:retained?prior.catalogSourceUrl:catalogSourceUrl,
      catalogObservedAt,...(summary?{catalogSummary:summary}:{}),
      catalog:retained?prior.catalog:entries.map(({day,words})=>({day,words})),...(retained?{catalogStale:true}:{}),chapters,
      openingIssue:chapters.filter(c=>c.sample).length===3?'':('已核对公开正文 '+chapters.filter(c=>c.sample).length+'/3 章。'+issue)};
    db.prepare('INSERT OR REPLACE INTO shuqi_profiles VALUES(?,?,?)').run(id,at,JSON.stringify(value));
    return force?{...value,openingCheck:{checkedAt:new Date(now()).toISOString(),chapterIds:verified}}:value;
  })().finally(()=>jobs.delete(id));
  jobs.set(id,{force,promise:job});return job;
}
function freshOpening(doc){
  const check=doc?.openingCheck;
  if(!Number.isFinite(Date.parse(check?.checkedAt)) || !Array.isArray(check.chapterIds))return [];
  return doc.chapters.filter(c=>c.sample && c.url===q.readerUrl(doc.bookId,c.id) && check.chapterIds.includes(c.id));
}
function mergeOpeningChecks(local,remote){
  if(!remote || ['bookId','title','author','asOf','snapshotId'].some(k=>local[k]!==remote[k]))return local;
  const preferRemote=(local.profileStale || local.catalogStale) && !remote.profileStale && !remote.catalogStale;
  const [base,other]=preferRemote?[remote,local]:[local,remote];
  const cover=base.coverStale && base.coverUrl && base.coverUrl===other.coverUrl && other.coverData && !other.coverStale && !other.profileStale && other.openingCheck
    ? {coverData:other.coverData,coverStale:false} : null;
  const verified=new Set(freshOpening(base).map(c=>c.id)), extra=freshOpening(other);
  let added=false;
  const chapters=base.chapters.map(c=>{
    if(verified.has(c.id))return c;
    const match=extra.find(v=>v.id===c.id && v.n===c.n && v.title===c.title && v.words===c.words && v.url===c.url);
    if(!match)return c;
    verified.add(c.id);added=true;
    return {...c,sample:match.sample};
  });
  if(!added)return cover?{...base,...cover}:base;
  const checkedAt=new Date(Math.max(...[base,other].map(v=>Date.parse(v.openingCheck?.checkedAt)).filter(Number.isFinite))).toISOString();
  const value={...base,...cover,chapters,openingCheck:{checkedAt,chapterIds:[...verified]}};
  if(chapters.filter(c=>c.sample).length===3)value.openingIssue='';
  return {...value,evidenceId:evidenceId(value)};
}
function evidenceId(book){
  const chapters=book.chapters.map(({sampleCached,sampleObservedAt,...material})=>material);
  return createHash('sha256').update(JSON.stringify([book.bookId,book.title,book.author,book.abstract,chapters])).digest('hex');
}
function publicationRange(rows,from,end){
  return (Array.isArray(rows)?rows:[]).filter(p=>q.validDay(p?.day) && p.day>=from && p.day<=end &&
    Number.isSafeInteger(p.published) && p.published>=0 &&
    (p.publishedWords==null || Number.isSafeInteger(p.publishedWords) && p.publishedWords>=0) &&
    (p.words==null || Number.isSafeInteger(p.words) && p.words>=0));
}
function catalogVersion(book){
  if(!q.digits(book?.bookId) || !q.digits(book.firstId) || !q.digits(book.latestId) ||
    !book.title || !book.author || !positive(book.chapterTotal) || !positive(book.words))return null;
  return createHash('sha256').update(JSON.stringify([book.bookId,book.title,book.author,
    book.firstId,book.latestId,book.chapterTotal,book.words])).digest('hex');
}
function withKnownPublications(current,previous){
  if(!current?.history || !previous?.history?.publications?.length)return current;
  const version=catalogVersion(current);
  if(!version || version!==catalogVersion(previous))return current;
  if(!current.catalogSummary && previous.catalogSummary)
    current={...current,catalogSummary:previous.catalogSummary,catalogSourceUrl:current.catalogSourceUrl || previous.catalogSourceUrl,
      catalogObservedAt:current.catalogObservedAt || previous.catalogObservedAt,catalogStale:true};
  const start=q.offset(current.asOf,-90);
  const old=publicationRange(previous.history.publications,start,current.asOf);
  const present=new Map((current.history.publications || []).map(p=>[p.day,p]));
  let filled=false;
  for(const p of old){
    const newer=present.get(p.day);
    if(!newer){present.set(p.day,p);filled=true;}
    else if(newer.published===p.published && newer.publishedWords===p.publishedWords && newer.words==null && p.words!=null){
      present.set(p.day,{...newer,words:p.words,wordsEstimated:p.wordsEstimated});filled=true;
    }
  }
  return filled?{...current,catalogStale:true,catalogSourceUrl:current.catalogSourceUrl || previous.catalogSourceUrl,history:{...current.history,publications:[...present.values()].sort((a,b)=>a.day.localeCompare(b.day))}}:current;
}
function withKnownChapters(current,previous){
  current=withKnownPublications(current,previous);
  if(!previous || current.bookId!==previous.bookId || current.title!==previous.title || current.author!==previous.author)return current;
  if(!current.authorProfile && previous.authorProfile)current={...current,authorProfile:previous.authorProfile};
  if(!current.publisherRelated && current.profileStale && !current.profileStatus && previous.publisherRelated)
    current={...current,publisherRelated:previous.publisherRelated};
  if(previous.profile?.fieldVersion===2 && current.profile?.fieldVersion!==2){
    current={...current,profile:previous.profile,coverUrl:previous.coverUrl,coverData:previous.coverData,
      topics:previous.topics,heroes:previous.heroes,bookBadges:previous.bookBadges,
      latestUpdatedAt:current.latestId===previous.latestId?previous.latestUpdatedAt:null,
      abstract:current.abstract || previous.abstract};
    current.evidenceId=evidenceId(current);
  }else if(!current.coverData && current.coverUrl && current.coverUrl===previous.coverUrl && previous.coverData){
    current={...current,coverData:previous.coverData};
  }
  const chapters=current.chapters.map(ch=>{
    if(ch.sample || !ch.url)return ch;
    const saved=previous.chapters.find(c=>c.n===ch.n && c.id===ch.id && c.title===ch.title && c.url===ch.url && c.words===ch.words && c.sample);
    return saved?{...ch,sample:saved.sample,sampleCached:true,
      ...(saved.sampleObservedAt && {sampleObservedAt:saved.sampleObservedAt})}:ch;
  });
  if(chapters.every((c,i)=>c===current.chapters[i]))return current;
  const count=chapters.filter(c=>c.sample).length;
  const result={...current,chapters,openingIssue:count===3?'':'已核对公开正文 '+count+'/3 章。'};
  return {...result,evidenceId:evidenceId(result)};
}
function storedProfile(db,id){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shuqi_profiles'").get())return null;
  const row=db.prepare('SELECT payload FROM shuqi_profiles WHERE book=?').get(id);
  return row?JSON.parse(row.payload):null;
}
function catalogDays(book,end){
  if(!book?.catalog?.length)return [];
  const catalogObservedAt=book.catalogObservedAt || book.profileObservedAt;
  const rows=publications(book.catalog,end,q.day(catalogObservedAt),book.words);
  const version=catalogVersion(book);
  const catalogSourceUrl=book.catalogSourceUrl;
  return version && catalogSourceMatches(book.bookId,catalogSourceUrl)
    ? rows.map(point=>({...point,catalogObservedAt,catalogSourceUrl,catalogVersion:version})) : rows;
}
function catalogSourceMatches(id,url){
  return url===q.catalogUrl(id) || url===q.ORIGIN+'/reader?bid='+id;
}
function catalogStamp(id,point){
  if(!/^[a-f0-9]{64}$/.test(point.catalogVersion) || !catalogSourceMatches(id,point.catalogSourceUrl))return null;
  const at=Date.parse(point.catalogObservedAt);
  return Number.isFinite(at) && point.day<=q.day(at)?new Date(at).toISOString():null;
}
function rememberCatalog(db,id,from,end,received){
  const checked=publicationRange(received,from,end)
    .map(point=>({point,stamp:catalogStamp(id,point)})).filter(row=>row.stamp);
  if(!checked.length)return;
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_catalog_history(
    book TEXT NOT NULL, day TEXT NOT NULL, version TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY(book,day))`);
  const save=db.prepare(`INSERT INTO shuqi_catalog_history VALUES(?,?,?,?,?) ON CONFLICT(book,day) DO UPDATE
    SET version=excluded.version,observed=excluded.observed,payload=excluded.payload
    WHERE excluded.observed>=shuqi_catalog_history.observed`);
  db.exec('SAVEPOINT shuqi_catalog_receipt');
  try{
    for(const {point,stamp} of checked)
      save.run(id,point.day,point.catalogVersion,stamp,JSON.stringify({...point,catalogObservedAt:stamp}));
    db.exec('RELEASE shuqi_catalog_receipt');
  }catch(error){db.exec('ROLLBACK TO shuqi_catalog_receipt; RELEASE shuqi_catalog_receipt');throw error;}
}
function calendar(db,id,from,end,stored,received,profile=stored){
  const rows=new Map();
  const version=catalogVersion(profile);
  const saved=version && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shuqi_catalog_history'").get()
    ? db.prepare('SELECT payload FROM shuqi_catalog_history WHERE book=? AND version=? AND day BETWEEN ? AND ?')
      .all(id,version,from,end).map(row=>JSON.parse(row.payload)) : [];
  for(const group of [received,saved,catalogDays(stored,end)]){
    for(const p of publicationRange(group,from,end)){
      const prior=rows.get(p.day),stamp=catalogStamp(id,p);
      if(!stamp && (p.catalogSourceUrl || p.catalogObservedAt || p.catalogVersion))continue;
      if(!prior || stamp && stamp>=(catalogStamp(id,prior) || ''))rows.set(p.day,p);
    }
  }
  return [...rows.values()].sort((a,b)=>a.day.localeCompare(b.day));
}
function subscriptionChannel({channel,snapshotId}){
  const source=require('./shuqi-subscribe.cjs');
  const pinned=source.snapshotChannel(snapshotId);
  if(channel!=null && (!Object.hasOwn(source.BOARDS,channel) || snapshotId && pinned!==channel))
    throw Error('书旗订阅榜频道与快照不符。');
  return channel || pinned || null;
}
function selectedBoard(db,input,channel){
  return channel ? require('./shuqi-subscribe.cjs').selected(db,{channel,snapshotId:input.snapshotId,asOf:input.asOf})
    : q.selected(db,input.snapshotId,input.asOf);
}
function cachedDossier(db,{bookId,snapshotId,asOf},channel){
  if(channel){
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shuqi_subscribe_dossiers'").get())return null;
    const row=db.prepare(`SELECT payload FROM shuqi_subscribe_dossiers WHERE book=? AND channel=?
      AND (? IS NULL OR day=?) AND (? IS NULL OR snapshot=?) ORDER BY day DESC,observed DESC LIMIT 1`)
      .get(bookId,channel,asOf??null,asOf??null,snapshotId??null,snapshotId??null);
    return row?JSON.parse(row.payload):null;
  }
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shuqi_cloud_dossiers'").get())return null;
  const row=db.prepare('SELECT payload FROM shuqi_cloud_dossiers WHERE book=? AND (? IS NULL OR day=?) AND (? IS NULL OR snapshot=?) ORDER BY day DESC,observed DESC LIMIT 1')
    .get(bookId,asOf??null,asOf??null,snapshotId??null,snapshotId??null);
  return row?JSON.parse(row.payload):null;
}
// Keep the server's verified view available when this desktop restarts offline.
function cloudCache(db,input,received){
  const {bookId,snapshotId,asOf}=input;
  const channel=subscriptionChannel(input);
  const previous=cachedDossier(db,input,channel),base=received || previous;
  if(!isDossier(base,bookId) || (base.channel || null)!==channel ||
      snapshotId && base.snapshotId!==snapshotId || asOf && base.asOf!==asOf)return null;
  let doc=received?withKnownChapters(received,previous):previous;
  const raw=storedProfile(db,bookId);
  if(raw)doc=withKnownChapters(doc,{...raw,history:{publications:catalogDays(raw,doc.asOf)}});
  if(observations.remember(db,doc.history,bookId,doc.asOf,doc.history.days,channel,doc)){
    const snapshot=selectedBoard(db,{snapshotId:snapshotId || doc.snapshotId,asOf:doc.asOf},channel);
    const publications=calendar(db,bookId,q.offset(doc.asOf,-90),doc.asOf,null,doc.history.publications,doc);
    const merged=observations.initialHistory(db,bookId,doc.asOf,snapshot,channel,doc);
    doc={...doc,...(channel?{trendMetric:merged.trendMetric}:{}),history:{...doc.history,...merged,publications}};
  }
  if(received){
    // A successful reread is a receipt for this request. Offline content can outlive it.
    const {openingCheck,...saved}=doc;
    if(channel){
      db.exec(`CREATE TABLE IF NOT EXISTS shuqi_subscribe_dossiers(book TEXT, channel TEXT, day TEXT, snapshot TEXT,
        observed TEXT, payload TEXT NOT NULL, PRIMARY KEY(book,channel,day))`);
      db.prepare(`INSERT INTO shuqi_subscribe_dossiers VALUES(?,?,?,?,?,?) ON CONFLICT(book,channel,day) DO UPDATE SET
        snapshot=excluded.snapshot,observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=shuqi_subscribe_dossiers.observed`)
        .run(bookId,channel,doc.asOf,doc.snapshotId??null,doc.profileObservedAt,JSON.stringify(saved));
    }else{
      db.exec('CREATE TABLE IF NOT EXISTS shuqi_cloud_dossiers(book TEXT, day TEXT, snapshot TEXT, observed TEXT, payload TEXT NOT NULL, PRIMARY KEY(book,day))');
      db.prepare('INSERT INTO shuqi_cloud_dossiers VALUES(?,?,?,?,?) ON CONFLICT(book,day) DO UPDATE SET snapshot=excluded.snapshot,observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=shuqi_cloud_dossiers.observed')
        .run(bookId,doc.asOf,doc.snapshotId??null,doc.profileObservedAt,JSON.stringify(saved));
    }
  }
  return doc;
}
function addCalendar(db,h,stored,received,profile=stored){
  return {...h,publications:calendar(db,h.bookId,h.previous.day,h.end,stored,received,profile)};
}
function boardOnlyDetail(book,now,error){
  const delisted=error?.code==='SHUQI_DELISTED' || book.metricState==='delisted';
  const conflict=error?.code==='SHUQI_PROFILE_IDENTITY' || book.metricState==='identity-mismatch';
  const availability=conflict?'identity-mismatch':delisted?'delisted':'unavailable';
  const observedAt=error?.observedAt || (delisted && book.metricObservedAt) || new Date(now()).toISOString();
  return {bookId:book.id,title:book.title,author:book.author,category:book.category,abstract:book.abstract,
    platform:'shuqi',platformName:'书旗小说',url:book.url,bookstoreUrl:book.url,topics:[],chapters:[],catalog:[],
    profileStatus:availability,profileObservedAt:observedAt,
    openingIssue:conflict?'书旗作品页身份与订阅榜记录不符，公开试读暂不可用。':
      delisted?'书旗作品页已下架，公开试读不可用。':'书旗作品页资料暂未核实，公开试读暂不可用。'};
}
function savedHistory(db,input,received){
  const {bookId:id,asOf:end,days=7}=input;
  const channel=subscriptionChannel(input);
  const snapshot=selectedBoard(db,input,channel);
  const stored=storedProfile(db,id),cached=cachedDossier(db,input,channel);
  const reference=snapshot?.items.find(book=>book.id===id) || cached || stored;
  if(received && !observations.remember(db,received,id,end,days,channel,reference))return null;
  const history=observations.subscriptionReadership(db,
    observations.withReaderBaselines(db,observations.read(db,id,end,days,snapshot,channel),snapshot),reference);
  if(received)rememberCatalog(db,id,history.previous.day,end,received.publications);
  return addCalendar(db,history,stored,received?.publications || cached?.history?.publications,stored || cached);
}

async function get(db,input,read=q.read,now=Date.now,render=require('./shuqi-reader.cjs').samples,archiveFetch=fetch,imageFetch=fetch,readCatalog){
  const id=input.bookId;q.bookUrl(id);
  const pop=input.board==='popularity' || /^shuqi-popularity-/.test(input.snapshotId || '') ? require('./shuqi-popularity.cjs') : null;
  const channel=pop?null:subscriptionChannel(input);
  const source=channel && require('./shuqi-subscribe.cjs');
  const reader=require('./shuqi-reader.cjs');
  const readMobile=readCatalog || render?.catalog || (render===reader.samples && read===q.read?reader.mobileCatalog:null);
  const today=q.day(now());
  if(input.asOf && (!q.validDay(input.asOf) || input.asOf>today))throw Error('书旗观测日期无效。');
  const snap=pop?pop.selected(db,input.snapshotId,input.asOf):selectedBoard(db,input,channel);
  const cached=pop?null:cloudCache(db,input);
  const end=input.asOf || snap?.asOf || cached?.asOf || today;
  const ranked=snap?.items.find(book=>book.id===id);
  const aliases=ranked?(snap.duplicates || []).filter(d=>d.id===id && d.author===ranked.author).map(d=>d.title):[];
  if (pop && input.snapshotId && !snap) throw Error('所选书旗人气榜快照尚未同步。');
  if (pop && input.view==='history') {
    const days=input.days || 7,stored=storedProfile(db,id);
    const initial=pop.history(db,id,end,days,snap);
    if(!ranked || !input.force && days<14 || initial.points.every(p=>p.popularity!=null && p.readers!=null))
      return addCalendar(db,initial,stored);
    const archiveStatus=await observations.fill(db,initial,ranked,archiveFetch,now);
    return {...addCalendar(db,pop.history(db,id,end,days,snap),stored),archiveStatus};
  }
  let reference=ranked || cached;
  let observation,profileError;
  function observeProfile(){
    observation ??= observeReading(db,id,read,now,reference,aliases,channel).catch(error=>{profileError=error;throw error;});
    return observation;
  }
  if(input.view==='history'){
    if(input.snapshotId && !snap && !cached)throw Error('所选书旗快照尚未同步。');
    const days=input.days || 7;
    let stored=storedProfile(db,id);
    const initial=observations.read(db,id,end,days,snap,channel);
    const history=observations.subscriptionReadership(db,initial,reference || stored);
    if(input.force===true){
      reference ||= stored;
      let currentReadingObservedAt=null,currentPopularityObservedAt=null;
      const limited=/HTTP (?:403|429)/.test(stored?.openingIssue || '');
      if(!stored?.catalog?.length && !cached?.history?.publications?.length &&
          (!stored || now()-Date.parse(stored.profileObservedAt)>=(limited?600000:45000))){
        try{stored=await materials(db,id,read,now,false,async()=>new Map(),imageFetch,readMobile,observeProfile);}catch{ /* Keep verified rank and readership available. */ }
        reference ||= stored;
      }
      if(end===today || !reference){
        try{
          const current=await observeProfile();
          if(channel || !reference)reference=current;
          if(q.day(current.profile.checkedAt)===end){
            if(current.readers!=null)currentReadingObservedAt=current.profile.checkedAt;
            if(current.profile.popularity!=null)currentPopularityObservedAt=current.profile.checkedAt;
          }
        }catch{ /* Archived ranks can still be recovered by book ID. */ }
      }
      const confirmed=ranked && profileError ? boardOnlyDetail(ranked,now,profileError) : reference || stored;
      const archiveStatus=await observations.fill(db,history,confirmed,archiveFetch,now);
      const refreshed=observations.subscriptionReadership(db,
        observations.withReaderBaselines(db,observations.read(db,id,end,days,snap,channel),snap),confirmed);
      return {...addCalendar(db,refreshed,stored,cached?.history?.publications,stored || cached),
        archiveStatus,...(end===today?(channel?{currentPopularityObservedAt,...(channel==='all'?{currentReadingObservedAt}:{})}:{currentReadingObservedAt}):{})};
    }
    return addCalendar(db,observations.withReaderBaselines(db,history,snap),stored,cached?.history?.publications,stored || cached);
  }
  if(input.snapshotId && !snap && !cached)throw Error('所选书旗快照尚未同步。');
  if(!channel && !snap && cached && !input.force && cached.history.publications?.length &&
      cached.chapters.length && cached.chapters.every(c=>!c.url || c.sample))return cached;
  let result;
  try{result=await materials(db,id,read,now,input.force===true,render,imageFetch,readMobile,observeProfile);}
  catch(e){
    if((channel || pop) && ranked)result=boardOnlyDetail(ranked,now,e);
    else if(cached)return {...cached,profileStale:true};
    else throw e;
  }
  if(channel && end===today && !input.force && !result.profileStatus){
    try{
      const current=await observeProfile();
      result={...result,readers:current.readers,publisherRelated:current.publisherRelated,
        profile:current.profile,profileObservedAt:current.profile.checkedAt};
    }catch{result={...result,profileStale:true};}
  }
  if(channel && ranked && profileError && !result.profileStatus)result=boardOnlyDetail(ranked,now,profileError);
  const {catalog,...base}=result;
  if(!snap && cached && (base.title!==cached.title || base.author!==cached.author))
    throw Error('当前书旗作品页与所选快照的书名或作者不符。');
  const b=ranked;
  const confirmedAlias=b && (snap.duplicates || []).find(d=>d.id===id && d.author===b.author && d.title===base.title);
  if(b && (base.title!==b.title && !confirmedAlias || base.author!==b.author))throw Error('书旗所选榜单的书名或作者与当前作品页已有差异。');
  if(channel){
    const author=await authorProfile(db,base,b,read,now);
    if(author)base.authorProfile=author;
  }
  const history=pop?pop.history(db,id,end,input.days || 7,snap):observations.initialHistory(db,id,end,snap,channel,base);
  history.publications=calendar(db,id,q.offset(end,-90),end,result);
  if(!snap && cached){
    // The remote snapshot owns the rank. A local read can repair the profile and opening independently.
    return withKnownChapters({...cached,...base,...(channel?{trendMetric:history.trendMetric}:{}),
      profileStale:Boolean(base.profileStale),catalogStale:Boolean(base.catalogStale),history,evidenceId:evidenceId(base)},cached);
  }
  const boardLabel=pop?pop.NAME:channel?(snap?.sourceName || source.BOARDS[channel].name):q.NAME;
  return withKnownChapters({...base,schema:SCHEMA,asOf:end,boardKind:pop?'popularity':channel?'subscribe':'click',
    ...(pop?{channel:'all',trendMetric:'popularity',popularity:b?.popularity??null,popularitySourceUrl:b?.popularitySourceUrl,officialKind:b?.officialKind,officialRank:b?.officialRank}:{}),
    ...(channel?{channel,trendMetric:history.trendMetric}:{}),boardLabel,boardUrl:b?.sourceUrl || (channel?source.sourceUrl(channel):q.SOURCE),
    snapshotId:snap?.id || null,observedAt:b?.rankObservedAt || snap?.fetchedAt || null,rank:b?.rank??null,...(confirmedAlias && b.title!==base.title?{rankedTitle:b.title}:{}),members:b?[{label:boardLabel,rank:b.rank,sourceUrl:b.sourceUrl}]:[],
    history,related:(snap?.items || []).filter(x=>x.id!==id && x.category===base.category).slice(0,4).map(x=>({bookId:x.id,title:x.title,author:x.author,rank:x.rank,reason:'同榜 · '+x.category})),
    evidenceId:evidenceId(base)},cached);
}
function isDossier(d,id){
  return q.digits(id) && d?.schema===SCHEMA && d.platform==='shuqi' && d.bookId===id && d.bookstoreUrl===q.bookUrl(id) &&
    typeof d.title==='string' && d.title.length>0 && typeof d.author==='string' && d.author.length>0 &&
    q.validDay(d.asOf) && Number.isFinite(Date.parse(d.profileObservedAt)) && d.history?.bookId===id && d.history.end===d.asOf &&
    Array.isArray(d.members) && Array.isArray(d.chapters) &&
    validDossierBoard(d) && validPublisherDetails(d) &&
    d.chapters.length<=3 && d.chapters.every((c,i)=>c?.n===i+1 && q.digits(c.id) && typeof c.title==='string' && typeof c.sample==='string' && c.sample.length<=2300 && (c.url===q.readerUrl(id,c.id) || !c.url && !c.sample));
}
function validPublisherDetails(detail){
  const work=entry=>q.digits(entry?.bookId) && entry.bookId!==detail.bookId &&
    typeof entry.title==='string' && entry.title.length>0 && entry.title.length<=160 &&
    typeof entry.author==='string' && entry.author.length>0 && entry.author.length<=60 && entry.url===q.bookUrl(entry.bookId);
  const author=detail.authorProfile,related=detail.publisherRelated,readership=detail.profile?.readership;
  if(author!=null && (author.name!==detail.author || !author.sourceUrl || author.sourceUrl!==q.authorUrl(author.sourceUrl,detail.author) ||
    author.sourcePage!==q.bookUrl(detail.bookId) && author.sourcePage!==detail.boardUrl ||
    author.observedAt!=null && !Number.isFinite(Date.parse(author.observedAt)) ||
    author.biography!=null && (typeof author.biography!=='string' || author.biography.length>200) ||
    !Array.isArray(author.works) || author.works.length>4 || author.works.some(entry=>!work(entry) || entry.author!==detail.author)))return false;
  if(related!=null && (!Array.isArray(related) || related.length>6 || related.some(entry=>!work(entry) ||
    entry.sourceUrl!==q.coverUrl(detail.bookId) || !Number.isFinite(Date.parse(entry.observedAt)))))return false;
  const catalog=detail.catalogSummary;
  if(catalog!=null){
    const dated=date=>date===null || q.validDay(date) && date<=q.day(catalog.observedAt);
    if(!catalogSourceMatches(detail.bookId,catalog.sourceUrl) || !Number.isFinite(Date.parse(catalog.observedAt)) ||
      !positive(catalog.chapterCount) || catalog.chapterCount!==detail.chapterTotal ||
      ![catalog.datedChapters,catalog.wordCountChapters].every(n=>Number.isSafeInteger(n) && n>=0 && n<=catalog.chapterCount) ||
      ![catalog.firstPublishedDay,catalog.latestPublishedDay].every(dated) || catalog.firstPublishedDay>catalog.latestPublishedDay ||
      Boolean(catalog.datedChapters)!==Boolean(catalog.firstPublishedDay && catalog.latestPublishedDay) ||
      !Array.isArray(catalog.openings) || catalog.openings.length!==Math.min(catalog.chapterCount,3) ||
      catalog.openings.some((entry,i)=>!entry || entry.n!==i+1 || !q.digits(entry.id) ||
        detail.chapters[i] && entry.id!==detail.chapters[i].id || !dated(entry.day)))return false;
  }
  return readership==null || readership.label==='正在阅读' && readership.sourceUrl===q.coverUrl(detail.bookId) &&
    Number.isSafeInteger(readership.count) && readership.count>=0 && Number.isFinite(Date.parse(readership.observedAt));
}
function validDossierBoard(d){
  if(d.boardKind==='popularity')return d.channel==='all' && d.history.boardKind==='popularity' && d.history.channel==='all' && /^shuqi-popularity-/.test(d.snapshotId || '') && (d.rank==null?d.members.length===0:Number.isInteger(d.rank) && d.rank>=1 && d.rank<=50 && d.members[0]?.rank===d.rank);
  if(d.boardKind!=='subscribe')return d.channel==null && d.history.channel==null;
  const source=require('./shuqi-subscribe.cjs');
  if(!Object.hasOwn(source.BOARDS,d.channel) || d.history.channel!==d.channel || d.history.boardKind!=='subscribe')return false;
  if(d.snapshotId!=null && (typeof d.snapshotId!=='string' || !d.snapshotId.startsWith('shuqi-subscribe-'+d.channel+'-')))return false;
  if(d.rank==null)return d.boardUrl===source.sourceUrl(d.channel) && d.members.length===0;
  return source.validRankSource(d.channel,d.boardUrl,d.rank) && d.members.length===1 &&
    d.members[0]?.rank===d.rank && d.members[0].sourceUrl===d.boardUrl;
}
module.exports={get,isDossier,profile,observeReading,catalog,catalogEntries,readDirectory,publications,cloudCache,withKnownChapters,savedHistory,freshOpening,mergeOpeningChecks};
