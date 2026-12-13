'use strict';

const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const rank=require('./faloo-ranking.cjs');
const {plain}=require('./qimao-ranking.cjs');
const {editionCover}=require('./book-cover-image.cjs');

const SCHEMA='reignix.faloo.dossier.v1';
const PROFILE_VERSION=4;
const PROFILE_TTL=3600000;
const SAMPLE_LIMIT=12000;
const OLD_OPENING_LIMIT=4000;
const REQUEST_INTERVAL=2200;
const RATE_LIMIT_PAUSE=15000;
const MAX_PENDING_BOOKS=2;
const lanes=new WeakMap();
const clickTables=new WeakSet();
const radarBook=/^https:\/\/leida\.lzys\.cc\/book\/[1-9]\d{0,14}\/$/;
const radarCache=new WeakMap();

const attr=(tag,name)=>tag?.match(new RegExp('(?:^|\\s)'+name+'\\s*=\\s*"([^"]*)"','i'))?.[1] || '';
const chapterTitleKey=title=>title.replace(/\s+/gu,' ').trim();
const chapterLinkTitle=html=>plain(html.replace(/<font\b[^>]*>\s*\[图\]\s*<\/font>/giu,''));
const hidden=(html,id)=>{
  const tag=[...html.matchAll(/<input\b[^>]*>/gi)].find(m=>attr(m[0],'id')===id)?.[0];
  return plain(attr(tag,'value'));
};
const number=value=>/^\d{1,15}$/.test(value || '')?Number(value):null;
const noticeTitle=title=>/^(?:[【（(]\s*)?(?:上架感言|入[ＶV]感言|签约感言|作者的话|请假条|请个假|更新公告|上架通知)(?:\s*[:：，,。！!）)】].*)?$/u.test(title) ||
  /^坚持原创[，,、]杜绝违规承诺书[！!。]?$/u.test(title) || /^感谢.{1,120}的\s*(?:\d+(?:\.\d+)?\s*(?:万\s*)?(?:VIP\s*)?点?\s*)?打赏[！!。~～\s]*$/iu.test(title);
const noticeVolume=title=>/^(?:作品相关|书籍相关|作者的话|作者公告|感谢楼|打赏感谢|感谢打赏|公告|请假条)$/u.test(title);

function officialTime(value){
  const m=String(value||'').trim().match(/^(\d{4}-\d\d-\d\d)(?:\s+(\d\d)(?::(\d\d)|时))?$/u);
  if(!m||!rank.validDay(m[1])||m[2]&&(+m[2]>23||+m[3]>59))return null;
  return {day:m[1],stamp:m[2]?new Date(m[1]+'T'+m[2]+':'+(m[3]||'00')+':00+08:00').toISOString():null,
    precision:m[3]?'minute':m[2]?'hour':'day'};
}

function publishedCover(value){
  return /^https?:\/\/img\.faloo\.com\/Novel\/\d+x\d+\/\d+\/\d+\/\d+\.jpg$/i.test(value)
    ? value.replace(/^http:/,'https:') : '';
}

function latest(href, title, time, sourceUrl, bookId){
  const chapter=href?.match(new RegExp('^(?:https?:)?//(?:wap|b)\\.faloo\\.com/'+bookId+'_([1-9]\\d{0,7})\\.html$'));
  return chapter&&title&&time?{id:chapter[1],title,day:time.day,at:time.stamp,precision:time.precision,sourceUrl}:null;
}

function chapterParagraphs(value){
  return [...value.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map(m=>plain(m[1])).filter(text=>text && !/^(?:飞卢小说网提醒您|飞卢小说网独家签约小说|飞卢小说[，,]飞要你好看[！!]?$|读书三件事[：:]\s*阅读[，,、]\s*收藏[，,、]\s*加打赏[！!。]?$)/.test(text));
}
function publicText(body,sourceUrl){
  const text=chapterParagraphs(body).join('\n');
  if(text.length<80)return {sample:'',readStatus:'unavailable'};
  const evidence={readStatus:'verified',publicPreview:true,sourceUrl,wordCount:[...text.replace(/\s/gu,'')].length,
    wordCountBasis:'public-text',wordCountEstimated:true};
  if(text.length<=SAMPLE_LIMIT)return {...evidence,sample:text,sampleScope:'full'};
  const middleMark='\n〔章中节选〕\n',endMark='\n〔章末节选〕\n';
  const width=Math.floor((SAMPLE_LIMIT-middleMark.length-endMark.length)/3),middle=Math.floor((text.length-width)/2);
  return {...evidence,sample:text.slice(0,width)+middleMark+text.slice(middle,middle+width)+endMark+text.slice(-width),sampleScope:'excerpts'};
}

function profile(html,bookId){
  const title=plain(html.match(/<h1 class="name">([\s\S]{1,450}?)<\/h1>/)?.[1]);
  const pageTitle=plain(html.match(/<title>([\s\S]{1,800}?)<\/title>/i)?.[1]);
  const author=pageTitle.startsWith(title+'_') ?
    pageTitle.slice(title.length+1).match(/^(.+?)小说_[^_]+_飞卢小说网$/)?.[1] : null;
  if(hidden(html,'hidNovelID')!==bookId || (!title||!author) || hidden(html,'hidNovelName')!==title)
    throw Error('飞卢官网作品编号、书名或作者未核实。');
  const src=rank.bookUrl(bookId);
  const header=html.slice(html.indexOf('<h1 class="name">'),html.indexOf('<div id="novel_intro"'));
  const shown=plain(header.match(/<li class="color999">[\s\S]{0,280}?<a\b[^>]*>([^<]+)<\/a>/i)?.[1]);
  if(shown && shown!==author && !author.startsWith(shown.replace(/[.…]+$/,'')))
    throw Error('飞卢官方作品页显示的作者与网页资料不符。');
  const intro=html.match(/<div id="novel_intro"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const abstract=chapterParagraphs(intro).filter(x=>!/^本小说及人物纯属虚构/.test(x)).join('\n').slice(0,2400);
  const category=plain(header.match(/<a[^>]*href="\/\/wap\.faloo\.com\/y_[^"]+">([^<]+)<\/a>/i)?.[1]);
  const coverUrl=publishedCover(hidden(html,'hidCoverUrl'));
  const latestLink=header.match(/<a class="newNode" href="([^"]+)"[^>]*>([^<]+)<\/a>/u);
  const latestInfo=latest(latestLink?.[1],plain(latestLink?.[2]),officialTime(plain(header.match(/更新时间：([^<]+)/)?.[1])),src,bookId);
  const times=html.match(/<li class="textHide">(\d+(?:\.\d+)?(?:万|亿)?)字(?:<i[^>]*>\|<\/i>)?/u);
  const creationStatus=plain(header.match(/<i class="tag textHide">([^<]+)<\/i>/u)?.[1]);
  const score=header.match(/>(\d+(?:\.\d+)?)分\s*\/\s*(\d+)人已评</u);
  const ownTags=html.match(/<div class="tagList clearfix">([\s\S]*?)<\/div>/u)?.[1] || '';
  const topics=[...new Set([...ownTags.matchAll(/<a class="tag2" href="\/\/wap\.faloo\.com\/tag_\d+\.html"[^>]*>([^<]{1,80})<\/a>/gu)]
    .map(tag=>plain(tag[1])).filter(Boolean))].slice(0,12);
  const preview=html.match(/<div class="catalogLayout itemLayout">[\s\S]{0,500}?<div class="nodeList display_flex">([\s\S]{0,6000}?)<\/div>/)?.[1];
  const entries=[];
  if(preview){
    for(const [,id,node,label] of preview.matchAll(/<a href="\/\/wap\.faloo\.com\/([1-9]\d{2,10})_([1-9]\d{0,7})\.html"[^>]*>([\s\S]{1,350}?)<\/a>/gi)){
      if(id!==bookId || entries.some(ch=>ch.id===node))throw Error('飞卢目录作品编号或章节编号未核实。');
      const chapterTitle=chapterLinkTitle(label);
      if(chapterTitle&&!noticeTitle(chapterTitle))entries.push({n:entries.length+1,id:node,title:chapterTitle,url:rank.chapterUrl(bookId,node)});
    }
  }
  const chapterTotal=Number(html.match(/class="countText">本书已更(\d+)章/)?.[1]) || null;
  return {platform:rank.PLATFORM,platformName:'飞卢小说网',bookId,title,author,category,abstract,url:src,bookstoreUrl:src,
    sourceName:'飞卢小说网 · 官方作品页',coverUrl,topics,latestInfo,creationStatus,wordCountDisplay:times?.[1]||null,
    catalogSourceUrl:src,directoryUrl:preview?rank.catalogUrl(bookId):'',chapterTotal,entries,
    score:score&&Number(score[1])<=10?Number(score[1]):null,scoreCount:number(score?.[2])};
}

function desktopProfile(html,bookId){
  const fields=new Map([...html.matchAll(/<meta\b[^>]*>/gi)].map(([tag])=>[attr(tag,'name')||attr(tag,'property'),plain(attr(tag,'content'))]));
  const title=fields.get('og:novel:book_name'),author=fields.get('og:novel:author');
  const sourceUrl=rank.desktopBookUrl(bookId);
  if(hidden(html,'hidNovelID')!==bookId||!title||!author||
    fields.get('og:novel:read_url')?.replace(/^http:/,'https:')!==sourceUrl)throw Error('飞卢官网桌面书目身份未核实。');
  const latestInfo=latest(fields.get('og:novel:latest_chapter_url'),fields.get('og:novel:latest_chapter_name'),
    officialTime(fields.get('og:novel:update_time')),sourceUrl,bookId);
  const block=html.match(/<h2>《[^<]{1,260}》目录<\/h2>([\s\S]{1,175000}?)(?=<h2>|$)/u)?.[1] || '';
  const entries=[];
  for(const [,id,node,label] of block.matchAll(/<a href="\/\/b\.faloo\.com\/([1-9]\d{2,10})_([1-9]\d{0,7})\.html"[^>]*>([^<]{1,350})<\/a>/giu)){
    const name=plain(label);
    if(id===bookId&&name&&!noticeTitle(name)&&!entries.some(e=>e.id===node))entries.push({n:entries.length+1,id:node,title:name,url:rank.chapterUrl(bookId,node)});
    if(entries.length>=6)break;
  }
  const statistics=[['总点击',number(fields.get('og:novel:click_cnt')),'次'],
    ['总鲜花',number(html.match(/总鲜花数：\s*<span class="colorHei">(\d+)<\/span>/u)?.[1]),'朵'],
    ['总打赏',number(html.match(/总打赏(?:点数|数)?：\s*<span class="colorHei">(\d+)<\/span>/u)?.[1]),'点'],
    ['总收藏',number(html.match(/总收藏(?:数)?：\s*<span class="colorHei">(\d+)<\/span>/u)?.[1]),'次'],
    ['月阅读数',number(html.match(/月阅读数：\s*<span class="colorHei">(\d+)<\/span>/u)?.[1]),'次'],
    ['月鲜花数',number(html.match(/月鲜花数：\s*<span class="colorHei">(\d+)<\/span>/u)?.[1]),'朵']
  ].filter(([,value])=>value!=null).map(([label,value,unit])=>({label,value,unit,sourceUrl}));
  const catalogPath=new URL(rank.desktopCatalogUrl(bookId)).pathname;
  const directoryUrl=html.includes('href="//b.faloo.com'+catalogPath+'"')?rank.desktopCatalogUrl(bookId):'';
  const subscriptionUrl=rank.subscriptionUrl(bookId);
  const linkedSubscription=html.includes('href="'+subscriptionUrl.slice(6)+'"') || html.includes('href="'+subscriptionUrl+'"');
  const forumUrl='https://p.faloo.com/m/3/'+bookId+'.html';
  return {title,author,category:fields.get('og:novel:category')||'',latestInfo,sourceUrl,statistics,entries,
    directoryUrl,subscriptionUrl:linkedSubscription?subscriptionUrl:null,forumUrl:html.includes(forumUrl.slice(6))?forumUrl:null,
    coverUrl:publishedCover(fields.get('og:image')),abstract:(fields.get('og:description') || '').slice(0,2400)};
}

function officialCatalog(html,reference){
  const start=html.indexOf('<div class="nodeListLayout">');
  const title=plain(html.match(/<div class="novelName">《([^<]{1,300})》目录<\/div>/u)?.[1]);
  const nav=html.match(/<div class="navMap display_flex">([\s\S]{1,1500}?)<\/div>/u)?.[1] || '';
  const head=html.match(/<div class="novelInfo">([\s\S]{1,1500}?)<\/div>/u)?.[1] || '';
  const author=plain(head.match(/>作者[:：]([^<]{1,200})<\/a>/u)?.[1]);
  const chapterTotal=number(head.match(/已写(\d+)章/u)?.[1]);
  const chapterList=html.slice(start);
  if(start<0||title!==reference.title||author!==reference.author||chapterTotal==null||
    !nav.includes('href="//wap.faloo.com/'+reference.bookId+'.html"'))throw Error('飞卢官方目录作品身份或章数未核实。');
  const sections=[...chapterList.matchAll(/<div class="volume(?: [\w-]+)*">[\s\S]{0,220}?<div class="volume_name[^>]*>([^<]{0,80})/giu)]
    .map(match=>({at:match.index,name:plain(match[1])}));
  const entries=[], volumeOpenings=[], seen=new Set(), notices=new Set(),storyTitles=new Map(),freeChapters=[];
  const freeIds=new Set([...chapterList.matchAll(/\bid="tts_audio_play_bt_(\d+)_(\d+)"/g)].filter(m=>m[1]===reference.bookId).map(m=>m[2]));
  if(!sections.length)sections.push({at:0,name:''});
  for(const [i,section] of sections.entries()){
    const content=chapterList.slice(section.at,sections[i+1]?.at);
    const volumeOpening=[];
    for(const [,id,node,label] of content.matchAll(/<a\b[^>]*href="(?:https?:)?\/\/wap\.faloo\.com\/([1-9]\d{2,10})_([1-9]\d{0,7})\.html"[^>]*>([\s\S]{0,700}?)<\/a>/giu)){
      const name=chapterLinkTitle(label);
      if(id!==reference.bookId||!name||seen.has(node))continue;
      seen.add(node);
      if(noticeVolume(section.name)||noticeTitle(name)){notices.add(node);continue;}
      storyTitles.set(node,name);
      if(freeIds.has(node))freeChapters.push([node,name]);
      const add=list=>{
        if(list.length<3&&!list.some(ch=>ch.id===node))list.push({n:list.length+1,id:node,title:name,url:rank.chapterUrl(id,node)});
      };
      add(entries);
      add(volumeOpening);
    }
    if(volumeOpening.length===3)volumeOpenings.push(volumeOpening);
  }
  if(!seen.size)throw Error('飞卢官方目录暂未返回可核章节。');
  return {chapterTotal,visibleChapterCount:seen.size,entries,volumeOpenings,notices,storyTitles,freeChapters,sourceUrl:rank.catalogUrl(reference.bookId)};
}

function subscriptionChapters(html,identity,directory,today){
  const {bookId,title,author}=identity;
  const heading=plain(html.match(/<h1\b[^>]*class="c_con_t_title"[^>]*>([\s\S]{1,500}?)<\/h1>/iu)?.[1]);
  const by=plain(html.match(/<a\b[^>]*class="url"[^>]*>\s*作者[：:]\s*([^<]+)<\/a>/iu)?.[1]);
  const sourceUrl=rank.subscriptionUrl(bookId);
  if(hidden(html,'hidNovelID')!==bookId || heading!=='《'+title+'》订阅' || by!==author ||
     !html.includes('href="//b.faloo.com/'+bookId+'.html"') || !html.includes('发布时间') || !html.includes('章节字数'))
    throw Error('飞卢公开订阅目录的作品身份或列名未核实。');
  const parts=[...html.matchAll(/<div\b(?=[^>]*\bclass="c_con_no_detail")(?=[^>]*\bid="novel([1-9]\d{0,7})")[^>]*>/gi)];
  const records=[],seen=new Set();
  for(const [i,row] of parts.entries()){
    const id=row[1],part=html.slice(row.index,parts[i+1]?.index);
    const link=part.match(/<div class="c_con_no_de_name"\s*>\s*<a\b[^>]*href="(?:https?:)?\/\/b\.faloo\.com\/([1-9]\d{2,10})_([1-9]\d{0,7})\.html"[^>]*>([^<]{1,420})<\/a>/iu);
    const name=plain(link?.[3]);
    const date=part.match(/<div class="c_con_no_de_time1">\s*(\d{2}|\d{4})(-\d\d-\d\d)\s*<\/div>/iu);
    const day=date?(date[1].length===2?'20':'')+date[1]+date[2]:'';
    const words=number(part.match(/<div class="c_con_no_de_number1">\s*(\d+)\s*<\/div>/iu)?.[1]);
    if(!name || link[1]!==bookId || link[2]!==id || seen.has(id) || !rank.validDay(day) || day>today || words==null)
      throw Error('飞卢公开订阅目录含有无法核实的章节、日期或字数。');
    seen.add(id);
    if(noticeTitle(name) || directory?.notices.has(id))continue;
    const listed=directory?.storyTitles.get(id);
    if(listed && chapterTitleKey(name)!==chapterTitleKey(listed))continue;
    records.push({id,title:name,day,words});
  }
  return {sourceUrl,records};
}

function officialDesktopCatalog(html,identity){
  const {bookId,title,author}=identity,src=rank.desktopCatalogUrl(bookId);
  const heading=plain(html.match(/<h1\b[^>]*class="c_con_t_title"[^>]*>([\s\S]{1,500}?)<\/h1>/iu)?.[1]);
  const head=html.match(/<div class="c_con_t_title1">([\s\S]*?)<\/div>/iu)?.[1]||'';
  const by=plain(head.match(/<a\b[^>]*class="url"[^>]*>\s*作者[：:]\s*([^<]+)<\/a>/iu)?.[1]);
  const chapterTotal=number(head.match(/已写(\d+)章/u)?.[1]);
  if(heading!=='《'+title+'》目录' || by!==author || chapterTotal==null || !html.includes('href="//b.faloo.com/'+bookId+'.html"'))
    throw Error('飞卢桌面目录的书名、作者或本书章数未核实。');
  const sections=[...html.matchAll(/<div class="c_con_title">([^<]{1,420})<\/div>/giu)];
  const seen=new Set(),notices=new Set(),storyTitles=new Map(),entries=[],volumeOpenings=[],freeChapters=[];
  for(const [i,section] of sections.entries()){
    const volume=plain(section[1]).replace(title+'之','');
    const part=html.slice(section.index,sections[i+1]?.index),opening=[];
    for(const match of part.matchAll(/<a\b[^>]*href="(?:https?:)?\/\/b\.faloo\.com\/([1-9]\d{2,10})_([1-9]\d{0,7})\.html"[^>]*>\s*<span class="width\d+">([^<]{1,350})<\/span>/giu)){
      const [,owner,id,label]=match,name=plain(label);
      if(owner!==bookId || !name || !plain(attr(match[0],'title')).startsWith(title+':') || seen.has(id))continue;
      seen.add(id);
      if(noticeVolume(volume) || noticeTitle(name)){notices.add(id);continue;}
      storyTitles.set(id,name);
      if(/<div class="c_con_li_detail_p">\s*$/.test(part.slice(Math.max(0,match.index-65),match.index)))freeChapters.push([id,name]);
      const chapter={id,title:name,url:rank.chapterUrl(bookId,id)};
      if(entries.length<3)entries.push({n:entries.length+1,...chapter});
      if(opening.length<3)opening.push({n:opening.length+1,...chapter});
    }
    if(opening.length===3)volumeOpenings.push(opening);
  }
  // Desktop catalogs put the work's acknowledgments and supplementary material in a separate volume.
  for(const section of html.split(/(?=<div class="(?:c_con_rl_data|c_con_mainbody|c_con_relation)">)/u)){
    if(!section.startsWith('<div class="c_con_rl_data">'))continue;
    const heading=section.match(/^<div class="c_con_rl_data">\s*<div class="c_con_free">\s*\[小说相关\]\s*<span class="c_con_fr_roll">([^<]{1,420})<\/span>/u)?.[1];
    if(!heading || !chapterTitleKey(plain(heading)).startsWith(chapterTitleKey(title)+' '))continue;
    for(const row of section.matchAll(/(<div class="c_con_rl_d_frame"[^>]*>)[\s\S]{0,320}?<div class="c_con_rl_d_f_detail">\s*<a\b[^>]*href="(?:https?:)?\/\/b\.faloo\.com\/([1-9]\d{2,10})_([1-9]\d{0,7})\.html"[^>]*>([\s\S]{0,700}?)<\/a>/giu)){
      const [,frame,owner,id,label]=row;
      if(owner!==bookId || seen.has(id) || !chapterLinkTitle(label) || !plain(attr(frame,'title')).startsWith(title+':'))continue;
      seen.add(id);
      notices.add(id);
    }
  }
  if(!seen.size)throw Error('飞卢桌面目录未返回可核章节。');
  return {chapterTotal,visibleChapterCount:seen.size,storyTitles,entries,volumeOpenings,notices,freeChapters,sourceUrl:src};
}

function directoryOpening(directory,previews){
  if(!directory?.entries.length)return null;
  const confirmed=directory.volumeOpenings.find(opening=>previews.some(preview=>opening.every((chapter,i)=>
    chapter.id===preview?.[i]?.id&&chapterTitleKey(chapter.title)===chapterTitleKey(preview[i].title))));
  return confirmed||directory.entries;
}

function restoreChapter(html,reference,chapter){
  const label=html.match(/<h1\b[^>]*class="nodeTitle(?: [^"]*)?"[^>]*>([\s\S]{1,2000}?)<\/h1>/i);
  const tag=label?.[0].slice(0,label[0].indexOf('>')+1);
  const chapterTitle=plain(label?.[1].split(/<br\s*\/?>/i).at(-1).split(/<span\b/i)[0]);
  const author=plain(html.match(/<span class="author display_flex_center">[\s\S]{0,280}?<a\b[^>]*>([\s\S]{1,180}?)<\/a>/i)?.[1]);
  if(!label || attr(tag,'nlid')!==reference.bookId || attr(tag,'ndid')!==chapter.id ||
    hidden(html,'hidNovelID')!==reference.bookId || hidden(html,'hidNodeID')!==chapter.id ||
    hidden(html,'hidNovelName')!==reference.title || chapterTitleKey(chapterTitle)!==chapterTitleKey(chapter.title) || author!==reference.author)
    return {sample:'',readStatus:'identity-unverified'};
  const from=html.search(/<div class="nodeContent\s*"[^>]*>/i);
  const to=from<0?-1:html.indexOf('<div class="nodeEnd"',from);
  const body=to<0?'':html.slice(from,to);
  if(/class="(?:noLogin|noSub|buyTip)\b|请登录后|尚未订阅|请订阅后|购买本章后|付费阅读/.test(body))
    return {sample:'',readStatus:'locked'};
  return publicText(body,chapter.url);
}

function desktopChapter(html,reference,chapter){
  const src=rank.desktopChapterUrl(reference.bookId,chapter.id);
  const title=plain(html.match(/<h1>([^<]{1,750})<\/h1>/iu)?.[1]);
  const name=plain(html.match(/<a\b[^>]*id="novelName"[^>]*>([^<]{1,300})<\/a>/iu)?.[1]);
  const author=plain(html.match(/<span class="c_l_i_item">[\s\S]{0,240}?<a href="\/\/b\.faloo\.com\/l_0_1\.html\?t=2&k=[^"]+"[^>]*>([^<]{1,200})<\/a>/iu)?.[1]);
  if(hidden(html,'hidNovelID')!==reference.bookId||hidden(html,'hidNodeID')!==chapter.id||name!==reference.title||author!==reference.author||
    chapterTitleKey(title)!==chapterTitleKey(reference.title+' '+chapter.title))return {sample:'',readStatus:'identity-unverified'};
  const marked=officialTime(plain(html.match(/<span class="c_l_i_item">更新时间：([^<]+)<\/span>/u)?.[1]));
  const time=marked?{updatedDay:marked.day,updatedAt:marked.stamp,updatePrecision:marked.precision,updateSourceUrl:src}:{};
  const body=html.match(/<div class="noveContent">([\s\S]{0,300000}?)<\/div>/iu)?.[1] || '';
  if(/class="c_c1"|请登录后|尚未订阅|请订阅后|购买本章后|付费阅读/u.test(body))return {sample:'',readStatus:'locked',...time};
  return {...publicText(body,src),...time};
}
function sameBook(a,b){
  return a.title===b.title && a.author===b.author;
}

function openCache(db){
  db.exec(`CREATE TABLE IF NOT EXISTS faloo_dossiers(book TEXT PRIMARY KEY,stamp TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS faloo_publication_chapters(book TEXT,title TEXT,author TEXT,chapter TEXT,chapter_title TEXT NOT NULL,
      day TEXT NOT NULL,words INTEGER NOT NULL,source TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(book,title,author,chapter));
    CREATE INDEX IF NOT EXISTS faloo_publications_by_day ON faloo_publication_chapters(book,title,author,day);
    CREATE TABLE IF NOT EXISTS faloo_free_catalogs(book TEXT,title TEXT,author TEXT,entries TEXT NOT NULL,at TEXT NOT NULL,
      PRIMARY KEY(book,title,author));
    CREATE TABLE IF NOT EXISTS faloo_free_chapter_updates(book TEXT,title TEXT,author TEXT,chapter TEXT,chapter_title TEXT NOT NULL,
      day TEXT NOT NULL,words INTEGER,source TEXT NOT NULL,at TEXT NOT NULL,PRIMARY KEY(book,title,author,chapter));
    CREATE TABLE IF NOT EXISTS faloo_free_attempts(book TEXT,title TEXT,author TEXT,chapter TEXT,at INTEGER NOT NULL,PRIMARY KEY(book,title,author,chapter));
    CREATE INDEX IF NOT EXISTS faloo_free_chapters_by_day ON faloo_free_chapter_updates(book,title,author,day)`);
}
function cached(db,id){
  openCache(db);
  const row=db.prepare('SELECT payload FROM faloo_dossiers WHERE book=?').get(id);
  if(!row)return null;
  try{
    const value=JSON.parse(row.payload);
    for(const ch of value.chapters || [])if(ch.sample && !ch.sampleScope)ch.sampleScope=ch.sample.length>=OLD_OPENING_LIMIT?'opening-only':'full';
    return value;
  }catch{return null;}
}
function remember(db,profile){
  openCache(db);
  db.prepare(`INSERT INTO faloo_dossiers VALUES(?,?,?) ON CONFLICT(book) DO UPDATE
    SET stamp=excluded.stamp,payload=excluded.payload WHERE excluded.stamp>=faloo_dossiers.stamp`)
    .run(profile.bookId,profile.profileObservedAt,JSON.stringify(profile));
}

function rememberPublications(db,identity,listing,at){
  openCache(db);
  const write=db.prepare(`INSERT INTO faloo_publication_chapters VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(book,title,author,chapter) DO UPDATE SET chapter_title=excluded.chapter_title,day=excluded.day,
      words=excluded.words,source=excluded.source,at=excluded.at WHERE excluded.at>=faloo_publication_chapters.at`);
  db.exec('SAVEPOINT faloo_publications');
  try{
    for(const row of listing.records)write.run(identity.bookId,identity.title,identity.author,row.id,row.title,row.day,row.words,listing.sourceUrl,at);
    db.exec('RELEASE faloo_publications');
  }catch(error){db.exec('ROLLBACK TO faloo_publications; RELEASE faloo_publications');throw error;}
}

function rememberFreeUpdate(db,identity,chapter,at){
  if(!chapter.updatedDay || !chapter.updateSourceUrl || chapter.updatedDay>rank.day(at))return;
  db.prepare(`INSERT INTO faloo_free_chapter_updates VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(book,title,author,chapter) DO UPDATE SET chapter_title=excluded.chapter_title,day=excluded.day,
      words=excluded.words,source=excluded.source,at=excluded.at WHERE excluded.at>=faloo_free_chapter_updates.at`)
    .run(identity.bookId,identity.title,identity.author,chapter.id,chapter.title,chapter.updatedDay,chapter.wordCount??null,chapter.updateSourceUrl,at);
}

async function completeFreeUpdates(db,identity,read,history,now,limit){
  const key=[identity.bookId,identity.title,identity.author];
  const directory=db.prepare('SELECT entries,at FROM faloo_free_catalogs WHERE book=? AND title=? AND author=?').get(...key);
  if(!directory)return;
  const entries=JSON.parse(directory.entries);
  if(!entries.length)return;
  const lane=pacingLane(db),pendingKey=JSON.stringify(['update',...key,history.end,history.days,limit]);
  if(lane.updates.has(pendingKey))return lane.updates.get(pendingKey);
  if(lane.updates.size>=MAX_PENDING_BOOKS || lane.pausedUntil>Date.now())return;
  const work=(async()=>{
    const earliest=rank.offset(history.end,1-history.days);
    const known=new Map(db.prepare('SELECT chapter,chapter_title,day FROM faloo_free_chapter_updates WHERE book=? AND title=? AND author=?').all(...key).map(row=>[row.chapter,row]));
    const recentAttempts=new Set(db.prepare('SELECT chapter FROM faloo_free_attempts WHERE book=? AND title=? AND author=? AND at>?').all(...key,now()-PROFILE_TTL).map(r=>r.chapter));
    let missing=0;
    for(let i=entries.length-1;i>=0 && missing<limit;i--){
      const [id,title]=entries[i],old=known.get(id);
      if(old?.chapter_title===title){if(old.day<earliest)break;continue;}
      if(recentAttempts.has(id))continue;
      const url=rank.desktopChapterUrl(identity.bookId,id);
      let html;
      const reading=lane.tail.then(()=>pacedRead(lane,read,url));
      lane.tail=reading.catch(()=>{});
      try{html=await reading;}catch{break;}
      const chapter=desktopChapter(html,identity,{id,title});
      if(chapter.readStatus==='identity-unverified' && (!hidden(html,'hidNovelID') || !hidden(html,'hidNodeID'))){
        lane.pausedUntil=Math.max(lane.pausedUntil,Date.now()+RATE_LIMIT_PAUSE);
        break;
      }
      missing++;
      if(!chapter.updatedDay){db.prepare('INSERT OR REPLACE INTO faloo_free_attempts VALUES(?,?,?,?,?)').run(...key,id,now());continue;}
      rememberFreeUpdate(db,identity,{id,title,...chapter},new Date(now()).toISOString());
      // Earlier entries remain unconfirmed, including books that reorder old chapters.
      if(chapter.updatedDay<earliest)break;
    }
  })().finally(()=>lane.updates.delete(pendingKey));
  lane.updates.set(pendingKey,work);
  return work;
}

function clickTable(db){
  if(clickTables.has(db))return;
  db.exec(`CREATE TABLE IF NOT EXISTS faloo_total_click_observations(
    book TEXT NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,day TEXT NOT NULL,
    at TEXT NOT NULL,value INTEGER NOT NULL,source TEXT NOT NULL,
    PRIMARY KEY(book,title,author,at));
    CREATE INDEX IF NOT EXISTS faloo_total_clicks_day ON faloo_total_click_observations(day);
    CREATE TABLE IF NOT EXISTS faloo_book_click_attempts(book TEXT,title TEXT,author TEXT,day TEXT,at INTEGER NOT NULL,
      PRIMARY KEY(book,title,author,day));
    CREATE TABLE IF NOT EXISTS faloo_dated_clicks(book TEXT,title TEXT,author TEXT,at TEXT,value INTEGER,source TEXT,rounded INTEGER,PRIMARY KEY(book,title,author,at));`);
  clickTables.add(db);
}

function radarReading(html,identity,url,now){
  const id=identity.bookId||identity.id;
  const title=plain(html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1]);
  const author=plain(html.match(/<p class="detail-author">\s*作者：\s*<a\b[^>]*>([^<]+)<\/a>/)?.[1]);
  const link=html.match(/<a\b[^>]*\bclass="[^"]*\bsource-read-btn\b[^"]*"[^>]*>/)?.[0];
  const clock=html.match(/<p class="sync-time">数据更新于\s*(\d{4}-\d\d-\d\d \d\d:\d\d)<\/p>/)?.[1];
  const section=html.match(/<section\b[^>]*\bid="platform-data"[^>]*>([\s\S]*?)<\/section>/)?.[1] || '';
  const metric=section.match(/<strong[^>]*>([\d,]+(?:\.\d+)?)(万|亿)?<\/strong>\s*<span>总点击<\/span>/);
  if(!radarBook.test(url)||title!==identity.title||author!==identity.author||attr(link,'href')!==rank.desktopBookUrl(id)||!clock||!metric)return null;
  const ms=Date.parse(clock.replace(' ','T')+':00+08:00');
  const value=Math.round(Number(metric[1].replace(/,/g,''))*({万:1e4,亿:1e8}[metric[2]]||1));
  if(!Number.isSafeInteger(value)||value<0||!Number.isFinite(ms)||ms>now||rank.day(ms)!==clock.slice(0,10))return null;
  return {at:new Date(ms).toISOString(),value,url,rounded:Boolean(metric[2])};
}

async function datedClicks(identity,request=fetch,now=Date.now){
  const signal=AbortSignal.timeout(6500);
  async function page(url){
    const res=await request(url,{signal,redirect:'error'});
    if(!res.ok){await res.body?.cancel();throw Error('历史点击来源暂不可用');}
    const chunks=[];let bytes=0;
    for await(const part of res.body){bytes+=part.byteLength;if(bytes>750000)throw Error('历史点击页面过大');chunks.push(part);}
    return Buffer.concat(chunks).toString('utf8');
  }
  const html=await page('https://leida.lzys.cc/faloo/library/?'+new URLSearchParams({q:identity.title}));
  const paths=[...new Set([...html.matchAll(/href="(\/book\/[1-9]\d{0,14}\/)"/g)].map(m=>m[1]))].slice(0,3);
  for(const path of paths){
    const url='https://leida.lzys.cc'+path;
    const point=radarReading(await page(url),identity,url,now());
    if(point)return point;
  }
  return null;
}

async function refreshDatedClicks(db,identity,request,now){
  if(!request||!identity)return;
  const key=JSON.stringify([identity.id || identity.bookId,identity.title,identity.author]);
  if(!radarCache.has(db))radarCache.set(db,new Map());
  const cache=radarCache.get(db),old=cache.get(key);
  if(old && old.until>now())return old.work;
  const work=datedClicks(identity,request,now).then(point=>{if(point)observeClicks(db,identity,point);}).catch(()=>{});
  if(cache.size>150)cache.delete(cache.keys().next().value);
  cache.set(key,{work,until:now()+3600000});
  return work;
}

function observeClicks(db,identity,point){
  const id=identity.bookId||identity.id;
  if(!rank.digits(id)||!identity.title||!identity.author||!point||!(point.url===rank.desktopBookUrl(id)||radarBook.test(point.url))||
    !Number.isSafeInteger(point.value)||point.value<0||typeof point.at!=='string'||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(point.at)||!Number.isFinite(Date.parse(point.at)))return;
  clickTable(db);
  if(radarBook.test(point.url)){
    db.prepare('INSERT OR REPLACE INTO faloo_dated_clicks VALUES(?,?,?,?,?,?,?)').run(id,identity.title,identity.author,point.at,point.value,point.url,point.rounded?1:0);
    return;
  }
  db.prepare('INSERT OR IGNORE INTO faloo_total_click_observations VALUES(?,?,?,?,?,?,?)')
    .run(id,identity.title,identity.author,rank.day(point.at),point.at,point.value,point.url);
}

function clickHistory(db,history,identity,now){
  if(!identity)return {...history,clickTimeline:[]};
  const id=identity.bookId||identity.id;
  const first=rank.offset(history.end,1-history.days),clock=now();
  const cutoff=rank.offset(rank.day(clock),-91);
  clickTable(db);
  db.prepare('DELETE FROM faloo_total_click_observations WHERE day<?').run(cutoff);
  const clickTimeline=db.prepare(`SELECT at,value,source AS url FROM faloo_total_click_observations
    WHERE book=? AND title=? AND author=? AND day BETWEEN ? AND ? AND at<=? ORDER BY at`)
    .all(id,identity.title,identity.author,first,history.end,new Date(clock).toISOString())
    .map(({at,value,url})=>({at,value,url}));
  const archive=db.prepare(`SELECT at,value,source AS url,rounded FROM faloo_dated_clicks WHERE book=? AND title=? AND author=?
    AND at<=? AND date(at,'+8 hours') BETWEEN ? AND ? ORDER BY at`).all(id,identity.title,identity.author,new Date(clock).toISOString(),first,history.end);
  return {...history,clickTimeline:[...clickTimeline,...archive.map(p=>({...p,rounded:Boolean(p.rounded)}))].sort((a,b)=>a.at.localeCompare(b.at))};
}

const restricted=error=>error.code==='FALOO_TEMPORARY' || /HTTP (?:301|302|307|308|401|403|429|503)\b/.test(error.message);
const readyMaterials=value=>value.chapters.length===3 && value.chapters.every(ch=>ch.readStatus==='verified'||ch.readStatus==='locked');
const temporary=message=>Object.assign(new Error(message),{code:'FALOO_TEMPORARY'});

function pacingLane(db){
  if(!lanes.has(db))lanes.set(db,{pending:new Map(),updates:new Map(),tail:Promise.resolve(),nextAt:0,pausedUntil:0,background:false});
  return lanes.get(db);
}

async function pacedRead(lane,get,url){
  const wait=lane.nextAt-Date.now();
  if(lane.pausedUntil>Date.now())throw temporary('飞卢官网要求暂停公开试读请求，请稍后重试。');
  if(wait>0)await delay(wait);
  lane.nextAt=Date.now()+REQUEST_INTERVAL;
  try{return await get(url);}
  catch(error){
    if([403,429,503].includes(error.httpStatus))lane.pausedUntil=Math.max(Date.now()+RATE_LIMIT_PAUSE,error.retryAfterAt||0);
    throw error;
  }
}

async function captureBoardClick(db,snapshot,get,now=Date.now,active=()=>true){
  const clock=now(),date=rank.day(clock),age=clock-Date.parse(snapshot?.fetchedAt);
  if(!active()||!rank.valid(snapshot)||snapshot.stale||snapshot.error||snapshot.asOf!==date||age<0||age>=PROFILE_TTL)return false;
  const lane=pacingLane(db);
  if(lane.background||lane.pausedUntil>Date.now())return false;
  lane.background=true;
  let captured=false;
  try{
    clickTable(db);
    db.prepare('DELETE FROM faloo_book_click_attempts WHERE day<?').run(date);
    const exists=db.prepare('SELECT 1 FROM faloo_total_click_observations WHERE book=? AND title=? AND author=? AND day=? LIMIT 1');
    const claim=db.prepare(`INSERT INTO faloo_book_click_attempts VALUES(?,?,?,?,?) ON CONFLICT(book,title,author,day)
      DO UPDATE SET at=excluded.at WHERE excluded.at-faloo_book_click_attempts.at>=900000`);
    for(const row of snapshot.items){
      if(!active() || rank.day(now())!==date || lane.pausedUntil>Date.now())break;
      const key=[row.id,row.title,row.author,date];
      if(exists.get(...key))continue;
      // Release the lane between books so opening a selected book can go first.
      if(lane.nextAt>Date.now())await delay(lane.nextAt-Date.now(),undefined,{ref:false});
      await lane.tail;
      if(!active() || rank.day(now())!==date || lane.pausedUntil>Date.now())break;
      if(exists.get(...key) || !claim.run(...key,now()).changes)continue;
      const work=lane.tail.then(async()=>{
        if(!active())return;
        const profile=desktopProfile(await pacedRead(lane,get,rank.desktopBookUrl(row.id)),row.id);
        if(!active() || rank.day(now())!==date || !sameBook(profile,row))return;
        const clicks=profile.statistics.find(stat=>stat.label==='总点击');
        if(clicks){
          observeClicks(db,row,{at:new Date(now()).toISOString(),value:clicks.value,url:profile.sourceUrl});
          captured=true;
        }
      });
      lane.tail=work.catch(()=>{});
      await lane.tail;
    }
  }finally{lane.background=false;}
  return captured;
}

function unavailableMaterials(id,expected,old,error){
  const limited=restricted(error);
  if(old&&(!expected||sameBook(old,expected)))return {...old,profileStale:true,catalogIssue:error.message,
    openingIssue:(limited?'飞卢官网限制了本次访问。':'本次作品资料未能复核。')+
      (old.chapters.some(ch=>ch.sample)?'当前显示此前核实的公开试读。':'当前保留此前核实的作品资料。')};
  if(!expected)throw error;
  const url=rank.bookUrl(id);
  return {platform:rank.PLATFORM,platformName:'飞卢小说网',bookId:id,title:expected.title,author:expected.author,
    category:expected.category,abstract:expected.abstract,url,bookstoreUrl:url,topics:[],chapters:[],
    sourceName:'飞卢小说网 · 官方周打赏榜',catalogSourceUrl:null,catalogIssue:error.message,
    openingIssue:limited?'飞卢官网限制了本次作品页访问。此处保留官网榜单记录，公开试读暂不可用。':'官网作品页身份未核实，公开试读暂不可用。',
    profileStatus:'unavailable',profileObservedAt:expected.rankObservedAt};
}

async function readMaterials(db,id,expected,get,now,old,publicFetch){
  let mobile,desktop,failed;
  try{
    const found=profile(await get(rank.bookUrl(id)),id);
    if(expected&&!sameBook(found,expected))throw Error('所选榜单与飞卢作品页的书名或作者不一致。');
    mobile=found;
  }catch(error){failed=error;}
  if(!restricted(failed || {}))try{
    const found=desktopProfile(await get(rank.desktopBookUrl(id)),id);
    if((mobile||expected)&&!sameBook(found,mobile||expected))throw Error('飞卢官方两处作品书名或作者不一致。');
    desktop=found;
  }catch(error){failed ||= error;}
  if(!mobile&&!desktop)return unavailableMaterials(id,expected,old,failed || Error('飞卢公开作品资料暂不可用。'));
  const src=rank.bookUrl(id);
  const {entries:mobileEntries,latestInfo:mobileLatest,...identity}=mobile || {
    platform:rank.PLATFORM,platformName:'飞卢小说网',bookId:id,title:desktop.title,author:desktop.author,category:desktop.category,
    abstract:desktop.abstract || expected?.abstract,url:src,bookstoreUrl:src,sourceName:'飞卢小说网 · 官方作品页',topics:[]
  };
  const previous=old&&sameBook(old,identity)?old:null;
  const forumUrl=desktop?.forumUrl||previous?.forumUrl||null;
  const periods=require('./bookstore-periods.cjs');
  const tipWork=periods.primeFalooTips(db,{...identity,forumUrl},publicFetch,now);
  const profileObservedAt=new Date(now()).toISOString();
  const officialClicks=desktop?.statistics.find(stat=>stat.label==='总点击');
  if(officialClicks)observeClicks(db,identity,{at:profileObservedAt,value:officialClicks.value,url:desktop.sourceUrl});
  const currentLatest=desktop?.latestInfo && (!mobileLatest || desktop.latestInfo.day>=mobileLatest.day)?desktop.latestInfo:mobileLatest;
  const savedLatest=previous?.latestChapterId && previous.latestUpdatedDay?{id:previous.latestChapterId,title:previous.latestChapter,
    day:previous.latestUpdatedDay,at:previous.latestUpdatedAt,precision:previous.latestUpdatePrecision,sourceUrl:previous.latestUpdateSourceUrl}:null;
  const latestInfo=currentLatest && (!savedLatest || currentLatest.day>=savedLatest.day)?currentLatest:savedLatest;
  let directory, catalogIssue;
  if(identity.directoryUrl||desktop?.directoryUrl)try{directory=officialCatalog(await get(rank.catalogUrl(id)),identity);}
  catch(error){catalogIssue=error.message;}
  if(desktop?.directoryUrl && (!directory || directory.visibleChapterCount<directory.chapterTotal))try{
    const alternate=officialDesktopCatalog(await get(desktop.directoryUrl),identity);
    if(!directory || alternate.visibleChapterCount>=directory.visibleChapterCount){directory=alternate;catalogIssue=undefined;}
  }catch(error){if(!directory)catalogIssue=error.message;}
  if(directory?.freeChapters?.length)db.prepare(`INSERT INTO faloo_free_catalogs VALUES(?,?,?,?,?) ON CONFLICT(book,title,author)
    DO UPDATE SET entries=excluded.entries,at=excluded.at WHERE excluded.at>=faloo_free_catalogs.at`)
    .run(id,identity.title,identity.author,JSON.stringify(directory.freeChapters),profileObservedAt);
  let subscription,subscriptionIssue;
  if(desktop?.subscriptionUrl)try{
    subscription=subscriptionChapters(await get(desktop.subscriptionUrl),identity,directory,rank.day(now()));
    rememberPublications(db,identity,subscription,profileObservedAt);
  }catch(error){subscriptionIssue=error.message;}
  const opening=directoryOpening(directory,[mobileEntries,desktop?.entries]);
  const entries=(opening || (mobileEntries?.length>=3?mobileEntries:
    desktop?.entries?.length?desktop.entries:mobileEntries || [])).slice(0,3);
  const statistics=(desktop?.statistics || []).map(stat=>({...stat,observedAt:profileObservedAt}));
  const words=identity.wordCountDisplay || expected?.wordCountDisplay;
  if(words)statistics.push({label:'作品字数',value:words,unit:'字',sourceUrl:identity.wordCountDisplay?src:expected?.sourceUrl,
    observedAt:identity.wordCountDisplay?profileObservedAt:expected?.rankObservedAt});
  const coverUrls=[identity.coverUrl,desktop?.coverUrl].filter(Boolean);
  if(!coverUrls.length && previous?.coverUrl)coverUrls.push(previous.coverUrl);
  const coverWork=publicFetch && coverUrls.length?editionCover('faloo',id,coverUrls,previous,publicFetch):null;
  for(const verified of previous?.profile?.statistics || []){
    if(!statistics.some(stat=>stat.label===verified.label))statistics.push(verified);
  }
  let chapters=[];
  for(const chapter of entries){
    try{
      let fromDesktop;
      if(desktop)try{fromDesktop=desktopChapter(await get(rank.desktopChapterUrl(id,chapter.id)),identity,chapter);}
      catch(error){if(restricted(error))throw error;}
      const result=fromDesktop && ['verified','locked'].includes(fromDesktop.readStatus)?fromDesktop:
        {...fromDesktop,...restoreChapter(await get(chapter.url),identity,chapter)};
      const observedAt=new Date(now()).toISOString();
      chapters.push({...chapter,...result,observedAt});
      if(result.updatedDay)rememberFreeUpdate(db,identity,{...chapter,...result},observedAt);
    }
    catch(error){
      chapters.push({...chapter,sample:'',readStatus:restricted(error)?'limited':'unavailable'});
    }
  }
  const completeOld=old&&sameBook(identity,old)&&readyMaterials(old);
  const degraded=chapters.length<3 || chapters.some(ch=>ch.readStatus!=='verified' && ch.readStatus!=='locked');
  await tipWork;
  if(previous&&degraded){
    const matching=(a,b)=>a && a.id===b.id && a.title===b.title && a.url===b.url && a.n===b.n;
    const canReuse=ch=>['limited','unavailable'].includes(ch.readStatus);
    if(completeOld && ((!chapters.length && !directory) || (chapters.length===old.chapters.length && chapters.every((ch,i)=>canReuse(ch) && matching(old.chapters[i],ch)))))
      return {...old,profileStale:true,openingIssue:'本次官网未能复核完整开篇。当前显示此前核实的公开试读。'};
    if(!chapters.length && !directory)chapters=old.chapters.map(ch=>({...ch,sampleCached:!!ch.sample}));
    chapters=chapters.map(ch=>{
      const saved=canReuse(ch) && old.chapters.find(previous=>previous.sample && matching(previous,ch));
      return saved ? {...saved,sampleCached:true,observedAt:saved.observedAt||old.profileObservedAt} : ch;
    });
  }
  const verified=chapters.filter(ch=>ch.sample).length;
  const cover=await coverWork;
  const exact=db.prepare('SELECT chapter_title,day,words,source FROM faloo_publication_chapters WHERE book=? AND title=? AND author=? AND chapter=?');
  chapters=chapters.map(ch=>{
    const release=exact.get(id,identity.title,identity.author,ch.id);
    if(!release || chapterTitleKey(ch.title)!==chapterTitleKey(release.chapter_title))return ch;
    return {...ch,publishedDay:release.day,publicationSourceUrl:release.source,wordCount:release.words,
      wordCountBasis:'published-chapter',wordCountEstimated:false,wordCountSourceUrl:release.source};
  });
  const material={...identity,profileVersion:PROFILE_VERSION,profileObservedAt,chapters,wordCountDisplay:words||previous?.wordCountDisplay||null,
    coverUrl:cover?.coverUrl||coverUrls[0]||'',coverData:cover?.coverData||(!publicFetch && coverUrls.includes(previous?.coverUrl)?previous.coverData:'')||'',
    topics:identity.topics?.length?identity.topics:previous?.topics||[],forumUrl,
    subscriptionSourceUrl:subscription?.sourceUrl||previous?.subscriptionSourceUrl||null,
    subscriptionObservedAt:subscription?profileObservedAt:previous?.subscriptionObservedAt||null,subscriptionIssue,
    latestChapter:latestInfo?.title||'',latestChapterId:latestInfo?.id||null,latestUpdatedAt:latestInfo?.at||null,
    latestUpdatedDay:latestInfo?.day||null,latestUpdatePrecision:latestInfo?.precision||null,latestUpdateSourceUrl:latestInfo?.sourceUrl||null,
    latestIsNotice:!!(latestInfo&&(noticeTitle(latestInfo.title)||directory?.notices.has(latestInfo.id)||latestInfo===savedLatest&&previous?.latestIsNotice)),
    latestObservedAt:latestInfo===savedLatest?(previous?.latestObservedAt||previous?.profileObservedAt):profileObservedAt,
    chapterTotal:directory?.chapterTotal??identity.chapterTotal??previous?.chapterTotal??null,visibleChapterCount:directory?.visibleChapterCount??previous?.visibleChapterCount??null,
    catalogSummary:directory?{sourceUrl:directory.sourceUrl,chapterCount:directory.visibleChapterCount,declaredChapterCount:directory.chapterTotal,
      storyChapters:directory.storyTitles.size,nonStoryEntries:directory.notices.size,
      ...(subscription && {datedSubscriptionChapters:subscription.records.length,subscriptionSourceUrl:subscription.sourceUrl})}:previous?.catalogSummary??null,
    chapterTotalSourceUrl:directory?.sourceUrl||(identity.chapterTotal?identity.catalogSourceUrl:null)||previous?.chapterTotalSourceUrl||null,
    directoryUrl:directory?.sourceUrl||desktop?.directoryUrl||identity.directoryUrl||previous?.directoryUrl||null,
    catalogSourceUrl:directory?.sourceUrl||identity.catalogSourceUrl||desktop?.sourceUrl,catalogIssue,
    profile:{provider:'飞卢小说网',sourceUrl:desktop?.sourceUrl||previous?.profile?.sourceUrl||src,statistics,
      score:identity.score??previous?.profile?.score??null,scoreCount:identity.scoreCount??previous?.profile?.scoreCount??null,firstChapterUpdatedDay:chapters[0]?.updatedDay||null,
      firstChapterUpdateSourceUrl:chapters[0]?.updateSourceUrl||null},
    openingIssue:verified===3?'':'本轮核对公开开篇 '+verified+'/3 章。'+
    (chapters.some(ch=>ch.readStatus==='locked')?'部分章节需在飞卢登录或订阅。':
      chapters.some(ch=>ch.readStatus==='limited')?'飞卢限制了部分章节的公开访问。':'')};
  remember(db,material);
  return material;
}

function publicationHistory(db,history,material){
  if(!material)return history;
  const first=rank.offset(history.end,1-history.days);
  const traces=new Map(material.chapters.filter(ch=>ch.updatedDay && ch.updateSourceUrl).map(ch=>[ch.id,ch]));
  if(material.latestChapterId&&!material.latestIsNotice&&material.latestUpdatedDay&&material.latestUpdateSourceUrl&&!traces.has(material.latestChapterId)){
    traces.set(material.latestChapterId,{id:material.latestChapterId,title:material.latestChapter,updatedDay:material.latestUpdatedDay,updateSourceUrl:material.latestUpdateSourceUrl});
  }
  openCache(db);
  const ids=[...traces.keys()];
  const datesOrIds=ids.length?' OR chapter IN ('+ids.map(()=>'?').join(',')+')':'';
  const archiveKey=[material.bookId,material.title,material.author,first,history.end,...ids];
  const free=db.prepare(`SELECT chapter,chapter_title,day,words,source FROM faloo_free_chapter_updates
    WHERE book=? AND title=? AND author=? AND (day BETWEEN ? AND ?${datesOrIds})`).all(...archiveKey);
  for(const row of free){
    const live=material.chapters.find(ch=>ch.id===row.chapter);
    if(live && chapterTitleKey(live.title)!==chapterTitleKey(row.chapter_title))continue;
    traces.set(row.chapter,{id:row.chapter,title:row.chapter_title,updatedDay:row.day,updateSourceUrl:row.source,wordCount:row.words,wordCountEstimated:row.words!=null});
  }
  const released=db.prepare(`SELECT chapter,chapter_title,day,words,source,at FROM faloo_publication_chapters
    WHERE book=? AND title=? AND author=? AND (day BETWEEN ? AND ?${datesOrIds})`)
    .all(...archiveKey);
  for(const row of released){
    const live=material.chapters.find(ch=>ch.id===row.chapter);
    if(live && chapterTitleKey(live.title)!==chapterTitleKey(row.chapter_title))continue;
    traces.set(row.chapter,{id:row.chapter,title:row.chapter_title,updatedDay:row.day,updateSourceUrl:row.source,wordCount:row.words,wordCountEstimated:false,published:true,observedAt:row.at});
  }
  const dates=new Map();
  for(const chapter of traces.values()){
    if(chapter.updatedDay<first||chapter.updatedDay>history.end)continue;
    const rows=dates.get(chapter.updatedDay)||[];
    rows.push(chapter);
    dates.set(chapter.updatedDay,rows);
  }
  const publications=[...dates.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([day,rows])=>({
    day,published:rows.length,publishedWords:rows.every(ch=>Number.isSafeInteger(ch.wordCount))?rows.reduce((sum,ch)=>sum+ch.wordCount,0):null,
    words:null,sourceUrl:rows[0].updateSourceUrl,sourceUrls:[...new Set(rows.map(ch=>ch.updateSourceUrl))],
    chapters:[...rows].sort((a,b)=>Number(a.id)-Number(b.id)).map(ch=>({id:ch.id,title:ch.title,wordCount:ch.wordCount??null,wordCountEstimated:ch.wordCountEstimated===true,
      basis:ch.published?'chapter-release':'chapter-update',sourceUrl:ch.updateSourceUrl,chapterUrl:rank.desktopChapterUrl(material.bookId,ch.id)})),
    publicationBasis:rows.every(ch=>ch.published)?'chapter-release':rows.some(ch=>ch.published)?'chapter-release-and-update':'chapter-update',
    publishedWordsEstimated:rows.every(ch=>Number.isSafeInteger(ch.wordCount)) && rows.some(ch=>ch.wordCountEstimated===true),partial:true
  }));
  return {...history,publications,publicationBasis:publications.length && publications.every(p=>p.publicationBasis==='chapter-release')?'chapter-release':'chapter-update',publicationPartial:true};
}

function materialFor(db,id,expected,get,now,force,publicFetch){
  const old=cached(db,id);
  const oldAt=Date.parse(old?.profileObservedAt),clock=now();
  if(old&&old.profileVersion===PROFILE_VERSION&&(!expected||sameBook(old,expected))&&!force&&
    Number.isFinite(oldAt)&&oldAt<=clock&&clock-oldAt<PROFILE_TTL&&rank.day(oldAt)===rank.day(clock)&&readyMaterials(old))return old;
  const lane=pacingLane(db),key=JSON.stringify([id,expected?.title,expected?.author]);
  if(lane.pending.has(key))return lane.pending.get(key);
  if(lane.pending.size>=MAX_PENDING_BOOKS)
    return unavailableMaterials(id,expected,old,Error('飞卢作品资料正在读取，请稍后重试。'));
  const task=lane.tail.then(()=>readMaterials(db,id,expected,url=>pacedRead(lane,get,url),now,old,publicFetch)).finally(()=>lane.pending.delete(key));
  lane.pending.set(key,task);
  lane.tail=task.catch(()=>{});
  return task;
}

async function get(db,input,read=rank.read,now=Date.now,publicFetch){
  const id=input.bookId;
  rank.bookUrl(id);
  if(!publicFetch && read===rank.read)publicFetch=fetch;
  const snapshot=rank.selected(db,{snapshotId:input.snapshotId,asOf:input.asOf});
  if(input.snapshotId&&!snapshot)throw Error('所选飞卢榜单快照尚未同步。');
  const end=input.asOf || snapshot?.asOf || rank.day(now());
  const history=rank.history(db,id,{snapshotId:input.snapshotId,asOf:end,days:input.days??7},now);
  const row=snapshot?.items.find(item=>item.id===id);
  const periods=require('./bookstore-periods.cjs');
  await refreshDatedClicks(db,row,publicFetch,now);
  if(input.view==='history'){
    const material=cached(db,id);
    if(material&&(!row||sameBook(material,row)))await Promise.all([periods.primeFalooTips(db,material,publicFetch,now),completeFreeUpdates(db,material,read,history,now,32)]);
    history.tipTimeline=periods.tipTimeline(db,row||material,end,rank.offset(end,1-history.days));
    return publicationHistory(db,clickHistory(db,history,row||material,now),material&&(!row||sameBook(material,row))?material:null);
  }
  const base=await materialFor(db,id,row,read,now,input.force===true,publicFetch);
  if(input.view!=='opening' && !base.profileStale && base.profileVersion===PROFILE_VERSION)await completeFreeUpdates(db,base,read,history,now,3);
  history.tipTimeline=periods.tipTimeline(db,row||base,end,rank.offset(end,1-history.days));
  const chapterEvidence=base.chapters.map(({observedAt,...evidence})=>evidence);
  const evidenceId=createHash('sha256').update(JSON.stringify([id,base.title,base.author,base.abstract,chapterEvidence])).digest('hex');
  return {...base,schema:SCHEMA,asOf:end,boardKind:rank.BOARD,boardLabel:rank.NAME,
    boardUrl:row?.sourceUrl || rank.SOURCE,snapshotId:snapshot?.id || null,
    observedAt:row?.rankObservedAt || snapshot?.fetchedAt || null,rank:row?.rank??null,
    weeklyRewards:row?.weeklyRewards??null,metricDisplay:row?.metricDisplay??null,metricSourceUrl:row?.metricSourceUrl??null,
    metricObservedAt:row?.metricObservedAt??null,history:publicationHistory(db,clickHistory(db,history,row||base,now),base),evidenceId,
    members:row?[{label:rank.NAME,rank:row.rank,sourceUrl:row.sourceUrl}]:[],
    related:(snapshot?.items || []).filter(r=>r.id!==id && r.category===base.category).slice(0,4)
      .map(r=>({bookId:r.id,title:r.title,author:r.author,rank:r.rank,reason:'同榜 · '+r.category}))};
}

function isDossier(value,id){
  return value?.schema===SCHEMA && value.platform===rank.PLATFORM && value.bookId===id && value.bookstoreUrl===rank.bookUrl(id) &&
    Boolean(value.title&&value.author&&value.history?.bookId===id&&value.history.end===value.asOf) &&
    value.boardKind===rank.BOARD && Array.isArray(value.chapters) && value.chapters.length<=3 &&
    value.chapters.every((chapter,i)=>chapter.n===i+1&&chapter.url===rank.chapterUrl(id,chapter.id)&&
      typeof chapter.sample==='string' && chapter.sample.length<=SAMPLE_LIMIT &&
      (!chapter.sample||[chapter.url,rank.desktopChapterUrl(id,chapter.id)].includes(chapter.sourceUrl)));
}

module.exports={SCHEMA,profile,desktopProfile,officialCatalog,officialDesktopCatalog,subscriptionChapters,restoreChapter,desktopChapter,get,isDossier,captureBoardClick,datedClicks};

