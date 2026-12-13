'use strict';
const { clean, normalized, page } = require('./qidian-publication.cjs');

const publishers = { 'xxsy.net':'潇湘书院', 'hongxiu.com':'红袖读书', 'readnovel.com':'小说阅读网', 'xs.cn':'小说言情网' };
const permitted = /^https:\/\/(?:www|m)\.(xxsy\.net|hongxiu\.com|readnovel\.com|xs\.cn)\/(?:bookquery|bq[a-z]?)\/[a-z0-9]{3,80}\/?$/i;
const ignore = title => /^(?:第\s*[一二三\d零〇]+\s*章\s*)?(?:欢迎收藏|上架感言|新书预告|作品公告)[！!。.\s]*$/.test(title);
const positive = n => Number.isSafeInteger(n) && n > 0 ? n : null;

function publisherEdition(html, sourceUrl, book) {
  const domain = sourceUrl.match(permitted)?.[1];
  if (!domain) return null;
  const meta = new Map([...html.matchAll(/<meta\b[^>]*property="(og:[^"]+)"[^>]*content="([^"]*)"[^>]*>/gi)].map(m => [m[1],clean(m[2])]));
  const script = html.match(/<script\b[^>]*id="vite-plugin-ssr_pageContext"[^>]*>([\s\S]*?)<\/script>/);
  const state = script ? JSON.parse(script[1]).pageContext?.pageProps?.pageData : null;
  const b = state?.bookInfo;
  const prefix = 'https://www.qidian.com/chapter/'+book.id+'/';
  if (b ? String(b.bookId)!==book.id || normalized(b.bookName)!==normalized(book.title) || normalized(b.authorName)!==normalized(book.author)
    : normalized(meta.get('og:novel:book_name'))!==normalized(book.title) || normalized(meta.get('og:novel:author'))!==normalized(book.author) ||
      !meta.get('og:novel:latest_chapter_url')?.startsWith(prefix)) return null;
  const provider = publishers[domain], chapters = new Map();
  function add(cid,title,words) {
    if (/^[1-9]\d{4,14}$/.test(cid) && title && !ignore(title) && !chapters.has(cid)) chapters.set(cid,{cid,title:clean(title),words:positive(Number(words)),url:prefix+cid+'/'});
  }
  for (const volume of state?.catalog?.vs || [])
    for (const ch of volume.cs || []) add(String(ch.id),ch.cN,ch.cnt);
  if (!chapters.size) {
    for (const link of html.matchAll(/<a\b([^>]+)>([^<]{1,180})<\/a>/gi)) {
      const target=link[1].match(/\bhref="(https:\/\/www\.qidian\.com\/chapter\/\d+\/(\d+)\/)"/);
      if (!target?.[1].startsWith(prefix)) continue;
      const words=link[1].match(/\btitle="[^"]*?(?:章节字数[：:]\s*([\d]+)|([\d]+)\s*字)[^"]*"/);
      if (words) add(target[2],link[2],words[1]||words[2]);
    }
  }
  const opening=[...chapters.values()].slice(0,3).map((r,i)=>({...r,number:i+1}));
  const block=html.match(/<section\b[^>]*class="bq-section bq-preview"[^>]*>([\s\S]*?)<\/section>/i)?.[1];
  const offeredTitle=clean(b?.firstChapterTitle || block?.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)?.[1]);
  const body=state?.firstChapterContent || block?.match(/<div class="bq-prose">([\s\S]*?)<\/div>/)?.[1] || '';
  const offeredText=clean(String(body).replace(/<br\s*\/?>|<\/p>/gi,'\n')).trim();
  const sample=opening.find(ch=>ch.title===offeredTitle && (!b || String(b.firstChapterId)===ch.cid));
  if (sample?.words>=100 && offeredText.replace(/\s/g,'').length >= sample.words*.90 && offeredText.replace(/\s/g,'').length <= sample.words*1.25)
    Object.assign(sample,{text:offeredText,provider:provider+'公开试读',sampleUrl:sourceUrl});
  const desc=clean(html.match(/<meta\s+name="description"\s+content="([^"]*)"/i)?.[1]);
  const latest=meta.get('og:novel:latest_chapter_name') || state?.recentChapters?.at(-1)?.chapterName || '';
  const updateTime=Number(b?.updateTime);
  const updatedAt=meta.get('og:novel:update_time') || (Number.isFinite(updateTime) && updateTime>0 ?
    new Date(updateTime+8*3600000).toISOString().slice(0,19).replace('T',' ') : '');
  return {id:book.id,provider,sourceUrl,complete:false,chapters:[],opening,latest,updatedAt,
    words:positive(b?.allWords),wordsLabel:desc.match(/[\d.]+\s*万字/)?.[0],totalChapters:positive(b?.allChapters) || positive(Number(desc.match(/全书(\d+)章/)?.[1])),
    favorites:positive(b?.collectAll),recommendations:positive(b?.recommendTicketAll),names:b?.roleNames?.filter(v=>typeof v==='string').slice(0,8)};
}

async function discover(book,read=page) {
  if (!book.author || !book.title || !/^[1-9]\d{4,14}$/.test(book.id)) return null;
  const tried=new Set();
  let best=null;
  for (const query of [book.title+' '+book.author+' 潇湘书院',book.title+' '+book.author,book.title+' 起点 红袖读书']) {
    let search;
    try { search=await read('https://www.so.com/s?'+new URLSearchParams({q:query})); } catch {continue;}
    const candidates=[...new Set([...search.matchAll(/(?:data-mdurl|href)="(https:\/\/[^"<>\s]+)"/gi)].map(m=>m[1]).filter(s=>permitted.test(s)&&!tried.has(s)))];
    candidates.sort((a,b)=>Number(!a.includes('www.xxsy.net'))-Number(!b.includes('www.xxsy.net')));
    for (const url of candidates.slice(0,2)) {
      tried.add(url);
      try {
        const edition=publisherEdition(await read(url),url,book);
        if (!edition) continue;
        const score=x=>(x?.opening.some(ch=>ch.text)?8:0)+(x?.opening?.length||0)+(x?.words?1:0);
        if (!best || score(edition)>score(best)) best=edition;
        if (score(best)>=4) return best;
      } catch {}
    }
  }
  return best;
}
module.exports={discover,publisherEdition,ignore};

