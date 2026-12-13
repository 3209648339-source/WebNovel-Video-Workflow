'use strict';

const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {setTimeout: delay} = require('node:timers/promises');
const run = promisify(execFile);
const PACKAGE = 'com.qidian.QDReader';

// Only a dedicated, configured local emulator may be controlled by the collector.
function settings(directory) {
  if (!directory) return null;
  try {
    const config = JSON.parse(fs.readFileSync(path.join(directory, 'qidian-emulator.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (!path.isAbsolute(config.adb) || !fs.statSync(config.adb).isFile() ||
        !/^(?:emulator-\d{2,5}|127\.0\.0\.1:\d{2,5})$/.test(config.serial) ||
        !Number.isInteger(config.port) || config.port < 1 || config.port > 65535) return null;
    return config;
  } catch { return null; }
}

function elements(xml) {
  return [...xml.matchAll(/<node\s+([^>]+)/g)].map(match => {
    const attrs = Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a => [a[1], a[2]
      .replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')]));
    const box = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(attrs.bounds);
    if (attrs.package !== PACKAGE || !box) return null;
    const [left,top,right,bottom] = box.slice(1).map(Number);
    return {text:attrs.text || attrs['content-desc'] || '', id:(attrs['resource-id'] || '').split('/').pop(),
      x:(left+right)/2, y:(top+bottom)/2, left, right, top, bottom};
  }).filter(Boolean);
}

function whole(text) {
  if(!/^(?:0|[1-9]\d{0,9}|[1-9]\d{0,2}(?:,\d{3})+)$/.test(text))return null;
  const value=Number(text.replace(/,/g,''));
  return Number.isSafeInteger(value) && value<10000000000 ? value : null;
}
const roundedMonth=text=>/^[1-9]\d{0,6}(?:\.\d{1,2})?[万亿]$/.test(text);
function detailMonth(nodes){
  const texts=id=>nodes.filter(n=>n.id===id).map(n=>n.text.trim());
  const candidates=texts('yuepiaoCount');
  const counts=texts('tvMonthCount'),units=texts('tvMonthUnit');
  if(counts.length===1 && units.length<=1 && texts('tvMonthDes').includes('月票')){
    const unit=units[0] || '';
    if(['','票','张','万','亿'].includes(unit))candidates.push(counts[0]+(['万','亿'].includes(unit)?unit:''));
  }
  const valid=[...new Set(candidates.filter(s=>whole(s)!==null || roundedMonth(s)))];
  if(valid.length!==1)return null;
  const value=whole(valid[0]);
  return value===null?{monthlyVotes:null,monthDisplay:valid[0]}:{monthlyVotes:value};
}
function voteCard(nodes) {
  const monthValue=text=>whole(text)!==null || roundedMonth(text);
  const pair=(day,month)=>{
    const dailyVotes=whole(day),monthlyVotes=whole(month);
    if(dailyVotes===null || !monthValue(month))return null;
    if(monthlyVotes!==null)return dailyVotes<=monthlyVotes?{dailyVotes,monthlyVotes}:null;
    return {dailyVotes,monthlyVotes:null,monthDisplay:month};
  };
  const inline=label=>{
    const values=nodes.flatMap(n=>{
      const s=n.text.trim(),match=s.match(new RegExp('^(?:'+label+'[：:\\s]+([0-9,.万亿]+)|([0-9,.万亿]+)[\\s，,：:]+(?:'+label+'))$'));
      if(!match)return [];
      return [match[1] || match[2]];
    });
    return values.length===1?values[0]:null;
  };
  const inlineDay=inline('本日实时月票'),inlineMonth=inline('本月月票');
  if(inlineDay!==null && inlineMonth!==null)return pair(inlineDay,inlineMonth);
  const dayLabel = nodes.filter(n => n.text === '本日实时月票');
  const monthLabel = nodes.filter(n => n.text === '本月月票');
  if (dayLabel.length !== 1 || monthLabel.length !== 1) return null;
  const day = dayLabel[0], month = monthLabel[0];
  const spacing = month.x-day.x;
  if (spacing <= 0 || Math.abs(day.y-month.y)>Math.max(day.bottom-day.top,month.bottom-month.top)) return null;
  function value(label) {
    const height = Math.max(1,label.bottom-label.top);
    const numbers = nodes.filter(n => monthValue(n.text) && n.y<label.y && n.bottom>=label.top-height*2.5 &&
      Math.abs(n.x-label.x)<spacing*.45);
    if(numbers.length!==1)return '';
    const value=numbers[0];
    const units=nodes.filter(n=>/^[万亿]$/.test(n.text) && n.left>=value.right-2 && n.left-value.right<spacing*.21 &&
      Math.abs(n.y-value.y)<=height*.6);
    return units.length>1?'':value.text+(units[0]?.text || '');
  }
  const dailyVotes=value(day), monthlyVotes=value(month);
  return pair(dailyVotes,monthlyVotes);
}

async function readBook(config, book, signal) {
  if (!/^[1-9]\d{4,14}$/.test(book.id)) return null;
  async function adb(...args) {
    const result=await run(config.adb,['-P',String(config.port),'-s',config.serial,...args],
      {windowsHide:true,encoding:'utf8',timeout:7000,signal,maxBuffer:1800000});
    return result.stdout;
  }
  async function tree() {
    // One fixed filename in the emulator's temp directory, no reader account or app files.
    const dump=await adb('shell','uiautomator','dump','/data/local/tmp/reignix-qidian-window.xml');
    if (!dump.includes('dumped')) return [];
    return elements(await adb('exec-out','cat','/data/local/tmp/reignix-qidian-window.xml'));
  }
  if ((await adb('get-state')).trim()!=='device') return null;
  const uri='qdreader://app/showBook?query={"bookId":'+book.id+'}';
  await adb('shell','am','start','-W','-a','android.intent.action.VIEW','-d',"'"+uri+"'",'-p',PACKAGE);
  let rows;
  for(let attempt=0;attempt<2;attempt++){
    rows=await tree();
    if(rows.some(n=>n.text===book.title) && rows.some(n=>n.text===book.author)) break;
    if(attempt===1)return null;
    await delay(350,undefined,{signal});
  }
  const balance=detailMonth(rows);
  const button=rows.find(n=>n.id==='yuepiaoStatus' && n.text==='月票') || rows.find(n=>n.text==='月票');
  const result={id:book.id,title:book.title,author:book.author,monthlyVotes:null,...balance,dailyVotes:null,
    observedAt:new Date().toISOString(),sourceUrl:'https://www.qidian.com/book/'+book.id+'/',method:'mobile-detail'};
  if (!button) return result.monthlyVotes===null && !result.monthDisplay?null:result;
  await adb('shell','input','tap',String(Math.round(button.x)),String(Math.round(button.y)));
  let retried=false;
  for(let attempt=0;attempt<2;attempt++){
    const sheet=await tree(), values=voteCard(sheet);
    if(values){
      const observedAt=new Date().toISOString();
      await adb('shell','input','keyevent','KEYCODE_BACK');
      const detail=await tree();
      if(!detail.some(n=>n.text===book.title) || !detail.some(n=>n.text===book.author))return null;
      const card={...result,...values,method:'mobile-card',observedAt};
      if(values.monthlyVotes!==null)delete card.monthDisplay;
      return card;
    }
    if(sheet.some(n=>/请求太频繁|请先登录|登录后查看/.test(n.text))){
      return {...result,deferUntil:Date.now()+15*60000};
    }
    if(sheet.some(n=>n.text==='网络连接失败')){
      const retry=sheet.filter(n=>n.text==='点击刷新');
      if(!retried && attempt===0 && retry.length===1 && sheet.some(n=>n.text==='月票')){
        retried=true;
        await adb('shell','input','tap',String(Math.round(retry[0].x)),String(Math.round(retry[0].y)));
        await delay(350,undefined,{signal});
        continue;
      }
      await adb('shell','input','keyevent','KEYCODE_BACK');
      break;
    }
    if(attempt===0)await delay(350,undefined,{signal});
  }
  return result.monthlyVotes===null && !result.monthDisplay ? null : result;
}

async function observe(config,book,signal) {
  // A product backend and a local desktop can share one emulator. SQLite releases the
  // exclusive writer on process exit, including a crash during a screen read.
  const serial=config.serial.replace(/[^a-z\d]/gi,'-');
  const lock=new DatabaseSync(path.join(os.tmpdir(),'reignix-qidian-'+config.port+'-'+serial+'.sqlite'));
  try {
    const limit=Date.now()+4500;
    for(;;){
      try { lock.exec('BEGIN IMMEDIATE');break; }
      catch(e){
        if(e.errcode!==5 && e.errcode!==6)throw e;
        if(signal.aborted || Date.now()>=limit)return null;
        await delay(180,undefined,{signal});
      }
    }
    lock.exec('CREATE TABLE IF NOT EXISTS wait_until(id INTEGER PRIMARY KEY,epoch INTEGER NOT NULL)');
    if(lock.prepare('SELECT epoch FROM wait_until WHERE id=1').get()?.epoch>Date.now())return null;
    const card=await readBook(config,book,signal);
    if(card?.deferUntil){
      lock.prepare('INSERT OR REPLACE INTO wait_until VALUES(1,?)').run(card.deferUntil);
      delete card.deferUntil;
    }
    lock.exec('COMMIT');
    return card?.dailyVotes==null && card?.monthlyVotes==null && !card?.monthDisplay ? null : card;
  } finally { lock.close(); }
}

module.exports={settings,elements,detailMonth,voteCard,observe};
