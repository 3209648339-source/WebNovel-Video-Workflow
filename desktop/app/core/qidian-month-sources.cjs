'use strict';

const {clean}=require('./qidian-publication.cjs');
const {isoDay}=require('./qidian-index.cjs');
const OFFICIAL='https://www.qidian.com/rank/yuepiao/';
const MOBILE='https://m.qidian.com/rank/yuepiao/';
const LIST='https://www.shuhuangdian.com/desktop/booklist/8';
const isOfficial=url=>url===OFFICIAL || url===MOBILE;
const chartUrl=month=>'https://www.qidiantu.com/yuepiao/'+month.replace('-','');
const officialPage=p=>OFFICIAL+(p===1?'':'page'+p+'/');
const listPage=p=>LIST+(p===1?'':'?page='+p);
const rankArchive=day=>'https://raw.githubusercontent.com/siweimidu/QiDianRankTracker/main/data/yuepiao/'+
  (day?'snapshots/ranks_'+day.replace(/-/g,'')+'.json':'dates.json');
function archivedRanks(data,day){
  if(data?.date!==day || data.board?.slug!=='yuepiao' || data.board?.channel!=='male' || data.board.metric!=='月票' ||
    !Array.isArray(data.categories))return null;
  const groups=data.categories.filter(g=>g?.name==='全部' && g.chanid==='-1');
  const rows=groups[0]?.books;
  if(groups.length!==1 || !Array.isArray(rows) || rows.length!==30 || new Set(rows.map(b=>b.bid)).size!==30 ||
    !rows.every((b,i)=>b.rank===i+1 && /^[1-9]\d{4,14}$/.test(b.bid) && b.bookUrl==='https://www.qidian.com/book/'+b.bid+'/' &&
      b.title && b.author && b.metricLabel==='月票' && Number.isSafeInteger(b.metric) && b.metric>=0 &&
      (i===0 || rows[i-1].metric>=b.metric)))return null;
  return rows.map(b=>({id:b.bid,title:b.title,author:b.author,rank:b.rank,votes:b.metric}));
}
const valueText=s=>/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?[万亿]?$/.test(s);
const approximate=(v)=>v>=10000 ? String(Number((v/10000).toFixed(2)))+'万' : String(v);
const num=s=>parseFloat(s)*({万:10000,亿:1e8}[s.slice(-1)]||1);

function row(rank,id,title,author,category,display,stamp,url,abstract=''){
  const exact=/^\d+$/.test(display);
  return {id,bookId:id,rank,monthRank:rank,title,author,category,abstract,tags:[],
    url:'https://www.qidian.com/book/'+id+'/',boardKind:'monthly-votes',boardTag:'本月月票榜',
    monthlyVotes:exact?Number(display):null,monthDisplay:display,rankObservedAt:stamp,voteObservedAt:stamp,
    rankUrl:url,voteSourceUrl:url,metrics:{榜种:'本月月票榜',本月月票:display}};
}
function officialRows(html,p,stamp){
  const text=clean(html);
  if(!/月票榜|月票排行榜/.test(text) || !/<th\b[^>]*>\s*月票\s*<\/th>/i.test(html))return [];
  const rows=[];
  for(const [,cells] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const anchors=[...cells.matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a>/gi)];
    const link=anchors.find(m=>/\bclass=["'][^"']*\bname\b/.test(m[1]));
    if(!link)continue;
    const id=/\bdata-bid=["']([1-9]\d{4,14})["']/.exec(link[1])?.[1];
    const href=/\bhref=["']([^"']+)["']/.exec(link[1])?.[1];
    const author=anchors.find(m=>/\bclass=["'][^"']*\bauthor\b/.test(m[1]));
    const category=anchors.find(m=>/\bclass=["'][^"']*\btype\b/.test(m[1]));
    const rank=Number(/class=["'][^"']*\brank-tag\b[^"']*["'][^>]*>\s*(\d+)/i.exec(cells)?.[1]);
    const value=clean(/<td\b[^>]*class=["'][^"']*\bmonth\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i.exec(cells)?.[1]||'').replace(/,/g,'');
    if(!id || !href || new URL(href,OFFICIAL).href.replace(/\/?$/,'/')!=='https://www.qidian.com/book/'+id+'/' ||
      !author || !valueText(value) || rank!==(p-1)*20+rows.length+1)return [];
    rows.push(row(rank,id,clean(link[2]),clean(author[2]),clean(category?.[2]||'').replace(/^「|」$/g,''),value,stamp,officialPage(p)));
  }
  return rows;
}
function parseSeries(data,month,now){
  if(!Array.isArray(data) || data.length>150000)throw Error('月票曲线格式无效。');
  const rows=[];
  for(const item of data){
    if(!Array.isArray(item) || item.length!==7)continue;
    const [epoch,date,value,,rawId,title,author]=item, id=String(rawId);
    if(!Number.isSafeInteger(epoch) || epoch>now || !Number.isSafeInteger(value) || value<0 || value>1e9 ||
       typeof date!=='string' || !date.startsWith(month+'-') || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(date) ||
       Date.parse(date.replace(' ','T')+'+08:00')!==epoch || !/^[1-9]\d{4,14}$/.test(id) ||
       typeof title!=='string' || !title || title.length>200 || typeof author!=='string' || !author || author.length>120)continue;
    rows.push({id,title,author,value,at:new Date(epoch).toISOString(),day:date.slice(0,10)});
  }
  if(!rows.length)throw Error('没有可校时的月票观测。');
  return rows;
}
async function readResponse(url,fetcher,headers,signal=AbortSignal.timeout(8500)){
  const response=await fetcher(url,{redirect:'error',cache:'no-store',signal,headers:{accept:'text/html',...headers}});
  if(response.status!==200){await response.body?.cancel();throw Error('来源未返回榜单。');}
  return response;
}
async function bodyText(response){
  const chunks=[];let size=0;
  for await(const chunk of response.body){size+=chunk.length;if(size>8*1024*1024)throw Error('来源响应过大。');chunks.push(chunk);}
  return Buffer.concat(chunks).toString('utf8');
}
async function readText(url,fetcher,headers={}){
  return bodyText(await readResponse(url,fetcher,headers));
}
async function chart(month,now,fetcher){
  const page=chartUrl(month);
  const chartData=new URL('/get_yuepiao_data.php',page);
  chartData.search=new URLSearchParams({month:month.replace('-',''),_:String(now)}).toString();
  const text=await readText(chartData.href,fetcher,{accept:'application/json',referer:page,'x-requested-with':'XMLHttpRequest'});
  return parseSeries(JSON.parse(text),month,now);
}
function exactPublication(source,day,stamp,groups){
  const books=groups.flat().slice(0,50);
  if(books.length!==50 || new Set(books.map(b=>b.id)).size!==50 || books.some((b,i)=>!b.title || !b.author || b.rank!==i+1 ||
      (i>0 && num(books[i-1].monthDisplay)<num(b.monthDisplay)))) throw Error('月榜原名次与同页票数不符。');
  return {day,publicationMonth:day.slice(0,7),observedAt:stamp,sourceUrl:source,officialUrl:OFFICIAL,books};
}
async function publication(page,now){
  const day=isoDay(now),stamp=new Date(now).toISOString();
  const groups=await Promise.all([1,2,3].map(async p=>{
    const html=await page(officialPage(p));
    const title=/<title\b[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] || '';
    const period=/(\d{4})年(\d{1,2})月起点小说月票排行/.exec(title);
    if(!period || period[1]+'-'+period[2].padStart(2,'0')!==day.slice(0,7))throw Error('起点官网月榜期次待核。');
    return officialRows(html,p,stamp).slice(0,20);
  }));
  return exactPublication(OFFICIAL,day,stamp,groups);
}
function mobileRows(data,page,month,stamp){
  const selected=key=>{
    const filter=data?.filters?.find(item=>item.key===key);
    return filter?.items?.[filter.selectedIndex]?.value;
  };
  if(data?.gender!=='male' || data.pageNum!==page || selected('catId')!==-1 || selected('yearmonth')!==month ||
     !Array.isArray(data.records) || data.records.length<(page===3?10:20) || data.records.length>20)throw Error('起点手机官网月榜期次或分页待核。');
  return data.records.map((book,i)=>{
    const rank=(page-1)*20+i+1;
    const display=/^([\d,.]+[万亿]?)月票$/.exec(book.rankCnt)?.[1].replace(/,/g,'');
    if(book.rankNum!==rank || typeof book.bid!=='string' || !/^[1-9]\d{4,14}$/.test(book.bid) || !display || !valueText(display))throw Error('起点手机官网月票行待核。');
    return row(rank,book.bid,clean(book.bName),clean(book.bAuth),clean(book.cat),display,stamp,MOBILE,clean(book.desc).slice(0,520));
  });
}
async function mobilePublication(now,fetcher){
  const day=isoDay(now),month=day.slice(0,7).replace('-',''),stamp=new Date(now).toISOString();
  const signal=AbortSignal.timeout(8500);
  const response=await readResponse(MOBILE,fetcher,{},signal);
  const cookies=response.headers.getSetCookie().map(cookie=>cookie.split(';',1)[0]);
  const csrf=cookies.find(cookie=>cookie.startsWith('_csrfToken='))?.slice('_csrfToken='.length);
  const html=await bodyText(response);
  const context=/<script\b[^>]*\bid="vite-plugin-ssr_pageContext"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if(!context || !csrf)throw Error('起点手机官网榜单暂未返回。');
  const first=mobileRows(JSON.parse(context)?.pageContext?.pageProps?.pageData,1,month,stamp);
  // The public ranking page loads later rows through this same anonymous session.
  const rest=await Promise.all([2,3].map(async p=>{
    const url=new URL('/webcommon/rank/yuepiaolist',MOBILE);
    url.search=new URLSearchParams({gender:'male',pageNum:String(p),catId:'-1',yearmonth:month,_csrfToken:csrf});
    const page=await readResponse(url.href,fetcher,{accept:'application/json',referer:MOBILE,cookie:cookies.join('; ')},signal);
    const payload=JSON.parse(await bodyText(page));
    return mobileRows(payload.code===0?payload.data:null,p,month,stamp);
  }));
  return exactPublication(MOBILE,day,stamp,[first,...rest]);
}
async function visiblePublication(read,now){
  const day=isoDay(now),month=day.slice(0,7);
  const groups=await Promise.all([1,2,3].map(async p=>{
    const url=officialPage(p), panel=await read(url),needed=p===3?10:20;
    if(panel?.url!==url || panel.month!==month || !Array.isArray(panel.rows) || panel.rows.length<needed ||
      !Number.isFinite(Date.parse(panel.at)) || isoDay(Date.parse(panel.at))!==day)throw Error('起点官网月榜期次待核。');
    return panel.rows.slice(0,needed).map((b,i)=>{
      if(b.rank!==(p-1)*20+i+1 || !/^[1-9]\d{4,14}$/.test(b.id) || b.url!=='https://www.qidian.com/book/'+b.id+'/' ||
        !b.title || !b.author || b.title.length>200 || b.author.length>120)throw Error('起点官网月榜书目待核。');
      return row(b.rank,b.id,b.title,b.author,b.category,b.display && valueText(b.display)?b.display:null,panel.at,url,b.abstract);
    });
  }));
  const books=groups.flat();
  if(new Set(books.map(b=>b.id)).size!==50)throw Error('起点官网月榜分页发生变化。');
  return {day,publicationMonth:month,observedAt:books.map(b=>b.rankObservedAt).sort()[0],sourceUrl:OFFICIAL,officialUrl:OFFICIAL,books};
}
module.exports={OFFICIAL,MOBILE,LIST,isOfficial,officialPage,listPage,chartUrl,rankArchive,archivedRanks,publication,mobilePublication,visiblePublication,chart,approximate,displayValue:num,readText,parseSeries};
