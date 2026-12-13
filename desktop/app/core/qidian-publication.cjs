'use strict';
const QQ = 'https://book.qq.com';
const DAY = 86400000;
const clean = value => String(value ?? '').replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/g,' ')
  .replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim();
const normalized = value => clean(value).normalize('NFKC').replace(/\s+/g,'');
const integer = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const stamp = value => /^\d{4}-\d{2}-\d{2} [0-2]\d:[0-5]\d:[0-5]\d$/.test(value) &&
  new Date(Date.parse(value.replace(' ','T')+'Z')).toJSON()?.slice(0,19) === value.replace(' ','T');
const dayAt = (day, offset) => new Date(Date.parse(day)+offset*DAY).toISOString().slice(0,10);

async function page(url, headerOnly = false) {
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(9000)});
  if (!response.ok) throw Object.assign(Error('公开书目暂不可用。'),{status:response.status});
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let result='', bytes=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) return result+decoder.decode();
      bytes+=value.byteLength;
      if(bytes>(headerOnly ? 420000 : 8*1024*1024)) throw Error('页面超出书目读取范围。');
      result+=decoder.decode(value,{stream:true});
      if (headerOnly) {
        const header = result.indexOf('class="read-header"');
        const end = header < 0 ? -1 : result.indexOf('</div>',header);
        if(end>=0)return result.slice(0,end+6);
      }
    }
  } finally { await reader.cancel().catch(()=>{}); }
}

function searchIds(html,book) {
  const cards=[...html.matchAll(/<a\b[^>]*\bhref=["'](?:https:)?\/\/book\.qq\.com\/book-detail\/([1-9]\d{3,14})["'][^>]*>/gi)];
  const ids=new Set();
  for(let i=0;i<cards.length;i++){
    const card=cards[i], title=card[0].match(/\btitle=["']([^"']*)["']/i)?.[1];
    if(normalized(title)!==normalized(book.title))continue;
    const chunk=html.slice(card.index+card[0].length,cards[i+1]?.index ?? html.length);
    const author=chunk.match(/<a\b[^>]*href=["'](?:https:)?\/\/book\.qq\.com\/book-writer\/\d+["'][^>]*>([\s\S]*?)<\/a>/i)?.[1];
    if(normalized(author)===normalized(book.author))ids.add(card[1]);
  }
  return [...ids];
}

async function resolveId(book,read) {
  if(!book.title || !book.author)return null;
  let ids=[];
  try { ids=searchIds(await read(QQ+'/so/'+encodeURIComponent(book.title)),book); } catch {}
  if(ids.length)return ids.length===1 ? ids[0] : null;
  try {
    const json=JSON.parse(await read('https://weread.qq.com/web/search/global?'+new URLSearchParams({keyword:book.title})));
    const matches=(Array.isArray(json.books)?json.books:[]).map(b=>b?.bookInfo).filter(b=>b &&
      normalized(b.title)===normalized(book.title) && normalized(b.author)===normalized(book.author) && /^[1-9]\d{3,14}$/.test(String(b.bookId)));
    ids=[...new Set(matches.map(b=>String(b.bookId)))];
    return ids.length===1 ? ids[0] : null;
  } catch {return null;}
}

// The public directory uses Nuxt's compact serializer. Decode scalar arguments and named fields as data.
const literal = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null/iy;
const scalar = /"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?|[$\w]+/y;
function catalogState(html) {
  const script=html.match(/<script\b[^>]*>\s*window\.__NUXT__=\(function\(([\w$,]+)\)\{([\s\S]*?)<\/script>/);
  if(!script)return null;
  const end=script[2].lastIndexOf('}('), args=script[2].slice(end+2).replace(/\)\);\s*$/,'');
  const names=script[1].split(','), vars=new Map();
  let cursor=0;
  for(const name of names) {
    literal.lastIndex=cursor;
    const m=literal.exec(args);
    if(!m)return null;
    vars.set(name,JSON.parse(m[0]));
    cursor=literal.lastIndex;
    if(cursor<args.length && args[cursor++]!==',')return null;
  }
  if(cursor!==args.length || end<0)return null;
  const data=script[2].slice(0,end);
  function take(token){return vars.has(token)?vars.get(token):JSON.parse(token);}
  function field(text,name){
    const key=new RegExp('(?:^|[,{])'+name+':').exec(text);
    if(!key)return null;
    scalar.lastIndex=key.index+key[0].length;
    const m=scalar.exec(text);
    if(!m)return null;
    try {return take(m[0]);} catch{return null;}
  }
  const segment=data.indexOf('bookChapters:['), start=data.indexOf('bookInfo:{');
  if(segment<0 || start<0 || start>segment)return null;
  const info=data.slice(start+9,segment);
  const chapters=[];
  const item=/\{cid:([^,]+),chapterName:("(?:\\.|[^"\\])*"|[\w$]+),free:([\w$]+),purchased:[\w$]+,publishTime:("(?:\\.|[^"\\])*"|[\w$]+)\}/y;
  cursor=segment+'bookChapters:['.length;
  while(data[cursor]!==']'){
    item.lastIndex=cursor;
    const m=item.exec(data);
    if(!m)return null;
    const [cid,title,free,published]=m.slice(1).map(take);
    if(!Number.isSafeInteger(cid) || cid<1 || typeof title!=='string' || !stamp(published))return null;
    chapters.push({cid,title,free:free===1||free===true,published});
    cursor=item.lastIndex;
    if(data[cursor]===',')cursor++;
  }
  return {chapters,field:key=>field(info,key)};
}

function parseCatalog(html,id,book) {
  const meta=new Map([...html.matchAll(/<meta\b[^>]*property="(og:[^"]+)"[^>]*content="([^"]*)"[^>]*>/gi)].map(m=>[m[1],clean(m[2])]));
  if(meta.get('og:novel:read_url')!==QQ+'/book-detail/'+id || normalized(meta.get('og:novel:book_name'))!==normalized(book.title) ||
      normalized(meta.get('og:novel:author'))!==normalized(book.author))return null;
  let state=null;
  try { state=catalogState(html); } catch {}
  const get=key=>state?.field(key);
  const matched=String(get('bid'))===id && normalized(get('title'))===normalized(book.title) && normalized(get('author'))===normalized(book.author);
  const chapters=matched ? state.chapters : [];
  const count=matched ? integer(get('totalChapters')) : null;
  const ids=new Set(chapters.map(c=>c.cid));
  const latest=meta.get('og:novel:latest_chapter_url');
  const latestId=Number(latest?.split('/').at(-1));
  const complete=chapters.length>0 && chapters.length===count && ids.size===count && ids.has(latestId);
  const rating=Number(html.match(/rating-item--score[^>]*>[\s\S]{0,300}?class="rating-count"[^>]*>([\d.]+)</)?.[1]);
  return {id,sourceUrl:QQ+'/book-chapter/'+id,latest:meta.get('og:novel:latest_chapter_name')||'',
    updatedAt:meta.get('og:novel:update_time')||'',words:matched?integer(get('totalWords')):null,
    totalChapters:count,score:rating>0&&rating<=10?rating:null,scoreCount:matched?integer(get('scoreNum')):null,
    favorites:matched?integer(get('favorCount')):null,fans:matched?integer(get('fansCount')):null,complete,chapters};
}

function publications(edition,end) {
  if(!edition?.complete)return [];
  const totals=new Map();
  const words=new Map(), measured=edition.provider==='起点中文网';
  for(const ch of edition.chapters) {
    const d=ch.published.slice(0,10);
    totals.set(d,(totals.get(d)||0)+1);
    if(measured)words.set(d, Number.isSafeInteger(ch.words) && words.get(d)!==null ? (words.get(d)||0)+ch.words : null);
  }
  const first=[...totals.keys()].sort()[0],out=[];
  for(let i=-89;i<=0;i++){
    const day=dayAt(end,i);
    if(day>=first)out.push({day,published:totals.get(day)||0,...(measured?{publishedWords:words.has(day)?words.get(day):0,sourceUrl:edition.sourceUrl}:{})});
  }
  return out;
}

function chapterHeader(html,id,book) {
  const h=html.match(/<div\b[^>]*class="read-header"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const title=clean(h.match(/<h1\b[^>]*class="chapter-title"[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
  const named=h.match(/<a\b[^>]*class="book-title ypc-link"[^>]*>([\s\S]*?)<\/a>/i);
  const author=h.match(/作者名[：:]\s*<\/label>\s*<(?:span|a)\b[^>]*>([^<]*)<\/(?:span|a)>/);
  const count=h.match(/本章字数[：:]\s*<\/label>\s*<span\b[^>]*>\s*(\d{1,6})\s*字\s*<\/span>/)?.[1];
  if(!h.includes('/book-detail/'+id+'"') || !named || !author || normalized(named[1])!==normalized(book.title) ||
    normalized(author[1])!==normalized(book.author) || !count || !title)return null;
  return {title,words:Number(count)};
}

async function dayWords(db,book,edition,day,read=page) {
  if(!edition?.complete || !publications(edition,day).some(p=>p.day===day))return {day,total:null,measured:0,publishedWords:null};
  const todays=edition.chapters.filter(c=>c.published.slice(0,10)===day);
  if(edition.provider==='起点中文网'){
    const measured=todays.filter(ch=>Number.isSafeInteger(ch.words));
    return {day,total:todays.length,measured:measured.length,
      publishedWords:measured.length===todays.length?measured.reduce((sum,ch)=>sum+ch.words,0):null};
  }
  db.exec('CREATE TABLE IF NOT EXISTS qidian_public_chapter_words(edition TEXT,cid INTEGER,published TEXT,words INTEGER,checked INTEGER,PRIMARY KEY(edition,cid))');
  const lookup=db.prepare('SELECT words,checked,published FROM qidian_public_chapter_words WHERE edition=? AND cid=?');
  const put=db.prepare('INSERT OR REPLACE INTO qidian_public_chapter_words VALUES(?,?,?,?,?)');
  let measured=0, words=0, requests=0, pending=0, paused=false;
  for(const ch of todays) {
    const row=lookup.get(edition.id,ch.cid);
    let value=null;
    if(row?.published===ch.published && Date.now()-row.checked<7*DAY)value=row.words;
    else if(requests<10 && !paused) {
      requests++;
      try {
        const url=QQ+'/book-read/'+edition.id+'/'+ch.cid;
        const head=chapterHeader(await read(url,true),edition.id,book);
        if(head && normalized(head.title)===normalized(ch.title)){
          value=head.words;put.run(edition.id,ch.cid,ch.published,value,Date.now());
        }
      } catch(e){if([403,429].includes(e.status))paused=true;}
    } else pending++;
    if(value!=null){measured++;words+=value;}
  }
  return {day,total:todays.length,measured,publishedWords:measured===todays.length?words:null,
    more:!paused&&pending>0&&measured+pending===todays.length,paused};
}
async function honors(book,read=page) {
  const sourceUrl='https://book.qidian.com/honor/'+book.id;
  const html=await read(sourceUrl);
  const data=html.match(/g_data\.data\s*=\s*(\{[\s\S]*?\})(?=[,;]\s*g_data|;?\s*<\/script>)/)?.[1];
  if(!data)return null;
  const raw=JSON.parse(data),meta=raw.bookInfo;
  if(String(meta?.bookId)!==book.id || normalized(meta.bookName)!==normalized(book.title) || normalized(meta.authorName)!==normalized(book.author))return null;
  const events=(Array.isArray(raw.honors)?raw.honors:[]).filter(e=>String(e.bookId)===book.id && typeof e.desc==='string' && stamp(e.time+' 00:00:00'))
    .map(e=>({day:e.time,text:clean(e.desc).slice(0,130)}));
  const badges=(Array.isArray(raw.stamps)?raw.stamps:[]).filter(e=>String(e.bookId)===book.id && typeof e.badgeName==='string' && stamp(e.updateTime+':00'))
    .map(e=>({day:e.updateTime.slice(0,10),text:clean(e.badgeName)+' · '+clean(e.badgeGoal).slice(0,100)}));
  return {sourceUrl,events:[...events,...badges].sort((a,b)=>b.day.localeCompare(a.day)).slice(0,80)};
}
module.exports={QQ,clean,normalized,page,resolveId,parseCatalog,publications,chapterHeader,dayWords,honors};
