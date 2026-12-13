'use strict';
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {readerUrl,catalogUrl}=require('./shuqi-ranking.cjs');
function executable(){
  const candidates=process.platform==='win32'?[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean)
    .flatMap(root=>[path.join(root,'Microsoft/Edge/Application/msedge.exe'),path.join(root,'Google/Chrome/Application/chrome.exe')]):
    process.platform==='darwin'?['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']:['/usr/bin/chromium','/usr/bin/chromium-browser'];
  return candidates.find(f=>fs.existsSync(f));
}
// Chromium renders the same public book reader the user opens. The profile is temporary and contains no account.
async function withBrowser(fn){
  const exe=executable();
  if(!exe)throw Error('当前环境没有可用的书旗公开阅读浏览器。');
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'reignix-shuqi-'));
  let proc,ws;
  try{
    proc=spawn(exe,['--headless','--disable-gpu','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check',
      '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+dir,'about:blank'],{stdio:'ignore',windowsHide:true});
    let launchError;proc.once('error',e=>{launchError=e;});
    let port=0;
    for(let i=0;i<60 && !port;i++){
      if(launchError || proc.exitCode!==null)throw Error('书旗公开阅读浏览器启动失败。');
      try{port=Number((await fsp.readFile(path.join(dir,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]);}catch{}
      if(!port)await delay(100);
    }
    if(!Number.isInteger(port) || port<=0 || port>65535)throw Error('书旗阅读浏览器未就绪。');
    const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(2500)})).json();
    const tab=tabs.find(t=>t.type==='page' && t.url==='about:blank');
    if(!tab?.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:'+port+'/devtools/page/'))throw Error('未找到本次书旗阅读页。');
    ws=new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('书旗阅读连接超时。')),3000);
      ws.onopen=()=>{clearTimeout(timer);resolve();};
      ws.onerror=()=>{clearTimeout(timer);reject(Error('书旗阅读连接失败。'));};
    });
    let seq=0;const pending=new Map();
    let onEvent;
    ws.onmessage=({data})=>{
      const msg=JSON.parse(data),cb=pending.get(msg.id);
      if(cb){pending.delete(msg.id);cb(msg);}
      else if(msg.method)onEvent?.(msg.method,msg.params);
    };
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('书旗阅读页未及时响应。'));},method==='Page.navigate'?12000:5000);
      pending.set(id,msg=>{clearTimeout(timer);if(msg.error)reject(Error('书旗阅读页暂不可用。'));else resolve(msg.result);});
      ws.send(JSON.stringify({id,method,params}));
    });
    return await fn(call,listener=>{onEvent=listener;});
  }finally{
    if(ws && ws.readyState===1){try{ws.send(JSON.stringify({id:999999,method:'Browser.close'}));}catch{}}
    ws?.close();
    if(proc && proc.exitCode===null){
      const ended=new Promise(resolve=>proc.once('exit',resolve));
      await Promise.race([ended,delay(1200)]);
      if(proc.exitCode===null){proc.kill();await Promise.race([ended,delay(1000)]);}
    }
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('reignix-shuqi-'))
      await fsp.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
  }
}
function visibleChapter(){
  const doc=document.querySelector('iframe')?.contentDocument;
  const heading=doc?.querySelector('h1.sq-title');
  if(!heading?.getBoundingClientRect().height)return null;
  const paragraphs=[...doc.querySelectorAll('p.sand-p')].filter(p=>p.getBoundingClientRect().height>0).map(p=>p.innerText.trim()).filter(Boolean);
  return {url:location.href,book:document.title,title:heading.innerText.trim(),paragraphs};
}
let active=0;
const visibleTitle = value => String(value || '').replace(/\s+/gu,' ').trim();
// Visit the normal guest catalogue. The official page loads one public metadata
// response for the list it displays. Keep only fields needed for that list.
async function mobileCatalog(id){
  const url=catalogUrl(id);
  return withBrowser(async(call,listen)=>{
    const matching=new Set();
    let ready;
    listen((method,p)=>{
      if(method==='Network.responseReceived' && p.response?.status===200){
        const source=new URL(p.response.url);
        if(source.origin==='https://ocean.shuqireader.com' && source.pathname==='/webapi/bcspub/openapi/book/chapterlist')
          matching.add(p.requestId);
      }
      if(method==='Network.loadingFinished' && matching.has(p.requestId) && p.encodedDataLength<=12000000)ready=p.requestId;
    });
    await call('Network.enable',{maxTotalBufferSize:18000000,maxResourceBufferSize:14000000});
    await call('Page.navigate',{url});
    for(let i=0;i<45;i++){
      await delay(250);
      if(!ready)continue;
      const shown=(await call('Runtime.evaluate',{expression:"({url:location.href,title:document.querySelector('.rightWrap h4')?.innerText,author:document.querySelector('.rightWrap p.ellipsis')?.innerText})",returnByValue:true})).result?.value;
      if(shown?.url!==url || !shown.title || !shown.author)continue;
      const packet=await call('Network.getResponseBody',{requestId:ready});
      if(!packet.body || packet.body.length>16000000)throw Error('书旗目录数据大小异常。');
      const j=JSON.parse(packet.base64Encoded?Buffer.from(packet.body,'base64').toString('utf8'):packet.body).data;
      if(String(j?.bookId)!==id || visibleTitle(j.bookName)!==visibleTitle(shown.title) || visibleTitle(j.authorName)!==visibleTitle(shown.author) ||
          !Array.isArray(j.chapterList) || !Number.isSafeInteger(Number(j.chapterNum)) || Number(j.chapterNum)>30000)
        throw Error('书旗目录与可见作品身份不符。');
      const chapterList=j.chapterList.map(volume=>({volumeList:volume.volumeList.map(c=>({
        chapterId:c.chapterId,chapterName:c.chapterName,wordCount:c.wordCount,dateOpen:c.dateOpen,
        isFreeRead:c.isFreeRead,payStatus:c.payStatus,chapterPrice:c.chapterPrice,shelf:c.shelf,chapterLockDesc:Boolean(c.chapterLockDesc)
      }))}));
      return {bookId:id,bookName:j.bookName,authorName:j.authorName,chapterNum:j.chapterNum,chapterList};
    }
    throw Error('书旗手机目录本次未加载完整。');
  });
}
function matchesOpening(view, url, title, chapter) {
  return view?.url===url && typeof view.book==='string' && visibleTitle(view.title)===visibleTitle(chapter.title) &&
    visibleTitle(view.book.replace(/\s*书旗小说\s*$/,''))===visibleTitle(title);
}
async function samples(id,title,chapters){
  const open=chapters.filter(c=>c.open && c.n>=1 && c.n<=3);
  if(!open.length || active>=2)return new Map();
  active++;
  try{
    const verified=new Map();
    let failure;
    for(const c of open){
      // The reader restores the last chapter in a profile even when the deep link names another.
      try{await withBrowser(async call=>{
        const url=readerUrl(id,c.id);
        await call('Page.navigate',{url});
        for(let i=0;i<20;i++){
          await delay(300);
          const reply=await call('Runtime.evaluate',{expression:'('+visibleChapter.toString()+')()',returnByValue:true});
          const r=reply.result?.value;
          if(!matchesOpening(r,url,title,c))continue;
          const body=r.paragraphs.join('\n'),length=body.replace(/\s/g,'').length;
          if(length<100 || length<c.words*.8 || length>c.words*1.45)continue;
          const mid=Math.floor(body.length/2);
          verified.set(c.id,body.length<=1900?body:body.slice(0,610)+'\n〔中段节选〕\n'+body.slice(mid-305,mid+305)+'\n〔章末节选〕\n'+body.slice(-680));
          break;
        }
      });}catch(error){
        failure=error;
        if(!verified.size)break;
      }
    }
    if(!verified.size && failure)throw failure;
    return verified;
  }finally{active--;}
}
function serverReader(endpoint){
  if(!endpoint || endpoint!=='http://shuqi-browser:9516' && !/^http:\/\/127\.0\.0\.1:[1-9]\d{1,4}$/.test(endpoint))return undefined;
  const read=async(id,title,chapters)=>{
    readerUrl(id,chapters[0].id);
    const r=await fetch(endpoint+'/books/'+id+'/opening',{redirect:'error',signal:AbortSignal.timeout(38000)});
    if(!r.ok)throw Error('独立服务本次未能核实书旗公开正文。');
    const reply=await r.json();
    if(reply.bookId!==id || reply.title!==title || !Array.isArray(reply.chapters))throw Error('书旗试读作品身份不符。');
    const result=new Map();
    for(const c of chapters){
      const got=reply.chapters.find(v=>v.id===c.id && v.title===c.title && v.words===c.words);
      if(c.open && got && typeof got.sample==='string' && got.sample.length>=100 && got.sample.length<=2300)result.set(c.id,got.sample);
    }
    return result;
  };
  read.catalog=async id=>{
    catalogUrl(id);
    const r=await fetch(endpoint+'/books/'+id+'/catalog',{redirect:'error',signal:AbortSignal.timeout(23000)});
    if(!r.ok)throw Error('独立服务本次未读到书旗手机目录。');
    const doc=await r.json();
    if(doc.bookId!==id)throw Error('独立服务返回的书旗目录书号不符。');
    return doc;
  };
  return read;
}
module.exports={samples,serverReader,matchesOpening,mobileCatalog};
