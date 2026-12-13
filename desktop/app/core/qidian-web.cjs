'use strict';

const {setTimeout:delay}=require('node:timers/promises');
const bookUrl=id=>'https://www.qidian.com/book/'+id+'/';
const permitted=url=>/^https:\/\/www\.qidian\.com\/(?:book\/[1-9]\d{4,14}|rank\/yuepiao(?:\/page[23])?)\/$/.test(url);
const publicSessions=new WeakSet();

// Runs in a fresh anonymous browser. Only the published book or ranking panel is returned.
function visiblePanel(){
  const text=n=>n?.innerText?.trim() || '';
  const url=location.origin+location.pathname;
  if(/WAF拦截页面|访问过于频繁|安全验证/i.test(document.title))return {url,limited:true};
  if(document.querySelector('#bookName')){
    const total=document.querySelector('.month-ticket .mon-info #monthCount');
    const author=document.querySelector('a.writer-name');
    if(!total || !author || text(total.previousElementSibling)!=='本月票数' || !total.getClientRects().length)return null;
    return {url,title:text(document.querySelector('#bookName')),author:text(author),label:'本月票数',
      value:text(total),rankText:text(total.parentElement.querySelector('.rank')).replace(/\s+/g,''),at:new Date().toISOString()};
  }
  const period=/(\d{4})年(\d{1,2})月起点小说月票排行/.exec(document.title);
  if(!period)return null;
  const rows=[];
  for(const entry of document.querySelectorAll('li[data-rid]')){
    const link=entry.querySelector('.book-mid-info h2 a[data-bid]');
    if(!link)continue;
    const categories=entry.querySelectorAll('p.author a');
    const rank=text(entry.querySelector('.rank-tag'));
    const tally=text(entry.querySelector('.book-right-info .total p')).replace(/\s+/g,'');
    rows.push({rank:Number(rank),id:link.dataset.bid,url:link.href,title:text(link),author:text(categories[0]),
      category:text(categories[1]),abstract:text(entry.querySelector('.intro')).slice(0,520),
      display:/^([\d,.]+[万亿]?)月票$/.exec(tally)?.[1]?.replace(/,/g,'') || null});
  }
  return {url,month:period[1]+'-'+period[2].padStart(2,'0'),rows,at:new Date().toISOString()};
}
const expression='('+visiblePanel.toString()+')()';

function desktopReader(BrowserWindow,session,scopeSignal){
  const guest=session.fromPartition('qidian-public-boards',{cache:false});
  if(!publicSessions.has(guest)){
    guest.setPermissionRequestHandler((_w,_p,reply)=>reply(false));
    guest.setPermissionCheckHandler(()=>false);
    guest.on('will-download',e=>e.preventDefault());
    publicSessions.add(guest);
  }
  let limitedUntil=0;
  const read=async url=>{
    if(!permitted(url) || scopeSignal?.aborted || limitedUntil>Date.now())return null;
    const win=new BrowserWindow({show:false,webPreferences:{session:guest,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    const stop=()=>{if(!win.isDestroyed())win.destroy();};
    const deadline=setTimeout(stop,10000);
    scopeSignal?.addEventListener('abort',stop,{once:true});
    try {
      win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      for(const event of ['will-navigate','will-redirect'])win.webContents.on(event,(e,to)=>{if(to!==url)e.preventDefault();});
      await win.loadURL(url);
      for(let attempt=0;attempt<5 && !win.isDestroyed() && win.webContents.getURL()===url;attempt++){
        const panel=await win.webContents.executeJavaScript(expression);
        if(panel?.limited){limitedUntil=Date.now()+600000;return null;}
        if(panel?.url===url && (panel.label || panel.rows?.length))return panel;
        if(attempt<4)await delay(200);
      }
      return null;
    } catch {return null;}
    finally {clearTimeout(deadline);scopeSignal?.removeEventListener('abort',stop);stop();}
  };
  read.limited=()=>limitedUntil>Date.now();
  return read;
}

// The dedicated service accepts only a Qidian book number or one of three ranking pages.
function serverReader(endpoint){
  if(!endpoint || endpoint!=='http://qidian-browser:9515' && !/^http:\/\/127\.0\.0\.1:[1-9]\d{1,4}$/.test(endpoint))return null;
  const pending=new Map(),lanes=[Promise.resolve(),Promise.resolve()];
  let next=0,limitedUntil=0;
  async function read(url){
    if(limitedUntil>Date.now())return null;
    const book=/\/book\/(\d+)\/$/.exec(url);
    const page=/\/page([23])\/$/.exec(url)?.[1] || '1';
    const path=book?'/book/'+book[1]:'/rank/'+page;
    try{
      const res=await fetch(endpoint+path,{redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'});
      if(!res.ok){
        if(res.status===429)limitedUntil=Date.now()+1000*Math.max(1,Math.min(3600,Number(res.headers.get('retry-after')) || 600));
        await res.body?.cancel();return null;
      }
      const panel=await res.json();
      return panel?.url===url?panel:null;
    }catch{return null;}
  }
  const query=url=>{
    if(pending.has(url))return pending.get(url);
    if(pending.size>=8 || !permitted(url))return Promise.resolve(null);
    const lane=next++%lanes.length,run=lanes[lane].then(()=>read(url)).finally(()=>pending.delete(url));
    lanes[lane]=run.catch(()=>null);pending.set(url,run);return run;
  };
  query.limited=()=>limitedUntil>Date.now();
  return query;
}
function bookCard(panel,book,now){
  if(!panel || panel.url!==bookUrl(book.id) || panel.title!==book.title || panel.author!==book.author ||
    panel.label!=='本月票数' || !/^(?:0|[1-9]\d{0,9})$/.test(panel.value) || !/^排名[1-9]\d*/.test(panel.rankText))return null;
  const stamp=Date.parse(panel.at);
  if(!Number.isFinite(stamp) || stamp>now || now-stamp>120000)return null;
  const lead=/^排名1·差(\d{1,10})票被后一名追上/.exec(panel.rankText);
  return {id:book.id,title:book.title,author:book.author,sourceUrl:panel.url,observedAt:new Date(stamp).toISOString(),
    method:'official-book',monthlyVotes:Number(panel.value),dailyVotes:null,...(lead && Number(lead[1])<=Number(panel.value)?{officialLead:Number(lead[1])}:{})};
}
module.exports={desktopReader,serverReader,bookCard};
