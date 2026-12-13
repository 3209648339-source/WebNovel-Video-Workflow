'use strict';
const {QQ,clean,normalized,page,resolveId,parseCatalog,chapterHeader} = require('./qidian-publication.cjs');

const publishers = require('./qidian-publisher.cjs');
const mobile = 'https://m.qidian.com';

function mobileData(html) {
  const script=html.match(/<script\b[^>]*\bid=["']vite-plugin-ssr_pageContext["'][^>]*>([\s\S]*?)<\/script>/i);
  return script && JSON.parse(script[1]).pageContext?.pageProps?.pageData;
}

async function mobileEdition(book,read) {
  if(!/^[1-9]\d{4,14}$/.test(book.id) || !book.title || !book.author)return null;
  const sourceUrl=mobile+'/book/'+book.id+'/catalog/';
  const page=mobileData(await read(sourceUrl));
  if(String(page?.bookId)!==book.id || normalized(page.bookName)!==normalized(book.title) ||
    normalized(page.authorInfo?.authorName)!==normalized(book.author) || !Array.isArray(page.vs))return null;
  const chapters=[], opening=[],ids=new Set();
  let allVolumes=true, contiguous=true;
  for(const volume of page.vs) {
    if(!volume || !Array.isArray(volume.cs) || !Number.isInteger(volume.cCnt) || volume.cCnt<0)return null;
    const narrative=!/^(?:作品相关|作品公告|公告栏)$/.test(clean(volume.vN));
    if(volume.cs.length!==volume.cCnt){allVolumes=false;if(narrative)contiguous=false;}
    for(const row of volume.cs || []) {
      const cid=String(row.id), published=row.uT, title=clean(row.cN);
      if(!/^[1-9]\d{4,14}$/.test(cid) || ids.has(cid) || !title ||
        typeof published!=='string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(published) ||
        !Number.isFinite(Date.parse(published.replace(' ','T')+'+08:00')))return null;
      ids.add(cid);
      const chapter={cid,title,published,free:volume.vS===0 && (row.vS==null || row.vS===0),
        words:Number.isSafeInteger(row.cnt)&&row.cnt>0?row.cnt:null,url:mobile+'/chapter/'+book.id+'/'+cid+'/'};
      chapters.push(chapter);
      if(contiguous && narrative && opening.length<3 && !publishers.ignore(title))
        opening.push({...chapter,number:opening.length+1});
    }
  }
  const complete=chapters.length>0 && allVolumes && chapters.length===page.chapterTotalCnt;
  if(!opening.length)return null;
  return {id:book.id,provider:'起点中文网',sourceUrl,complete,chapters,opening,totalChapters:page.chapterTotalCnt,
    words:complete && chapters.every(ch=>ch.words!=null)?chapters.reduce((n,ch)=>n+ch.words,0):null,
    latest:complete?chapters.at(-1).title:'',updatedAt:page.updateTime};
}

function mobileChapter(html,ref,book) {
  if(!ref.free)return null;
  const data=mobileData(html), b=data?.bookInfo, ch=data?.chapterInfo;
  if(String(b?.bookId)!==book.id || normalized(b.bookName)!==normalized(book.title) ||
    normalized(b.authorName)!==normalized(book.author) || String(ch?.chapterId)!==ref.cid ||
    normalized(ch.chapterName)!==normalized(ref.title) || ch.vipStatus!==0 || ch.price!==0 ||
    ch.wordsCount!==ref.words || typeof ch.content!=='string')return null;
  const text=ch.content.split(/<\/?p\b[^>]*>|<br\s*\/?>/i).map(clean).filter(Boolean).join('\n');
  const length=text.replace(/\s/g,'').length;
  if(ref.words<100 || ref.words>18000 || length<ref.words*.9 || length>ref.words*1.25 || /[\uE000-\uF8FF\uFFFD]/u.test(text))return null;
  return {...ref,text,provider:'起点中文网公开试读'};
}

function chapterNumber(title) {
  const n=title.match(/^(?:第\s*0*([一二三123])\s*[章节回]|0*([123])[.、：:\s])/u);
  return n ? ({一:1,二:2,三:3})[n[1]] || Number(n[1] || n[2]) : 0;
}
function catalogChapters(html,id) {
  const found=new Map();
  for(const a of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href=a[1].match(/\bhref=["'](?:https:)?\/\/book\.qq\.com\/book-read\/(\d+)\/(\d+)["']/i);
    if(!href || href[1]!==id)continue;
    const title=clean(a[2].match(/<span\b[^>]*class="name"[^>]*>([\s\S]*?)<\/span>/i)?.[1] ?? a[2]);
    const number=chapterNumber(title);
    if(number && !found.has(number))found.set(number,{number,title,url:QQ+'/book-read/'+id+'/'+href[2]});
  }
  return [...found.values()].sort((a,b)=>a.number-b.number);
}
function publicChapter(html,ref,id,book) {
  const head=chapterHeader(html,id,book);
  if(!head || (ref.title ? normalized(ref.title)!==normalized(head.title) : chapterNumber(head.title)!==ref.number) ||
      head.words<100 || head.words>18000)return null;
  const section=html.match(/<div\b[^>]*class="chapter-content isTxt"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  if(!section || /购买本章|解锁本章|订阅本章|请登录后阅读|本章未完.{0,8}付费/.test(section))return null;
  const text=Array.from(section.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi),p=>clean(p[1])).filter(Boolean).join('\n');
  const length=text.replace(/\s/g,'').length;
  if(length<head.words*.9 || length>head.words*1.25)return null;
  return {...ref,...head,text,provider:'QQ 阅读公开试读'};
}
async function qqEdition(book,read) {
  const id=await resolveId(book,read);
  if(!id)return null;
  const html=await read(QQ+'/book-chapter/'+id);
  const edition=parseCatalog(html,id,book);
  // Older directory layouts can still identify a free preview in each individual reader header.
  if(!edition && html.includes('og:novel:book_name'))return null;
  const refs=edition?.chapters.length ? edition.chapters.filter(ch=>!publishers.ignore(ch.title)).slice(0,3).map((ch,i)=>({
    number:i+1,title:ch.title, free:ch.free,url:QQ+'/book-read/'+id+'/'+ch.cid})) : catalogChapters(html,id);
  const first=new Map();
  for(const ch of refs)if(!first.has(ch.number))first.set(ch.number,ch);
  return {...(edition || {id,complete:false,chapters:[]}),opening:[...first.values()].sort((a,b)=>a.number-b.number)};
}
async function readEdition(book,read=page) {
  let catalog=null;
  try { catalog=await qqEdition(book,read); } catch {}
  if (catalog?.complete && catalog.opening.length===3) return catalog;
  let official=null;
  try {official=await mobileEdition(book,read);}catch {}
  return official || (catalog?.opening.length ? catalog : await publishers.discover(book,read) || catalog);
}
async function readOpening(book,read=page,edition) {
  const result={bookId:book.id,chapters:[]};
  try {
    const catalog=edition===undefined ? await readEdition(book,read) : edition;
    if(!catalog)return result;
    if(catalog.provider && catalog.provider!=='起点中文网')
      result.chapters=catalog.opening.filter(ref=>ref.text).map(ref=>({...ref,url:ref.sampleUrl}));
    else if(!catalog.provider){
      const chapters=await Promise.all(catalog.opening.filter(ref=>ref.free!==false).map(async ref=>{
        try{return publicChapter(await read(ref.url),ref,catalog.id,book);}catch{return null;}
      }));
      result.chapters=chapters.filter(Boolean);
    }
    if(result.chapters.length<3){
      const official=catalog.provider==='起点中文网'?catalog:await mobileEdition(book,read);
      const missing=(official?.opening || []).filter(ref=>ref.free && !result.chapters.some(c=>c.number===ref.number) &&
        (!catalog.opening.some(c=>c.number===ref.number) || catalog.opening.some(c=>c.number===ref.number && normalized(c.title)===normalized(ref.title))));
      const found=await Promise.all(missing.map(async ref=>{try{return mobileChapter(await read(ref.url),ref,book);}catch{return null;}}));
      result.chapters.push(...found.filter(Boolean));
      result.chapters.sort((a,b)=>a.number-b.number);
    }
  } catch {}
  return result;
}
module.exports={readEdition,readOpening,catalogChapters,publicChapter};
