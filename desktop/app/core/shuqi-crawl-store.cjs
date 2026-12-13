'use strict';

const {gunzipSync} = require('node:zlib');
const {createHash} = require('node:crypto');
const origin = 'https://data.commoncrawl.org/';
const prefixes = ['com,shuqi)/','com,shuqi,t)/','cn,com,aliwx)/','com,shuqi,ognv)/'];
const collectionId = /^CC-MAIN-(20\d\d)-(0[1-9]|[1-4]\d|5[0-3])$/;
const blockSize = 65536;

async function bytes(response, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('公开存档超过读取范围');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function range(request, url, start, length, signal) {
  const r = await request(url,{signal,redirect:'error',headers:{Range:'bytes='+start+'-'+(start+length-1),'Accept-Encoding':'identity'}});
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range') || '');
  if (r.status !== 206 || !m || +m[1] !== start || +m[2] !== Math.min(start+length,+m[3])-1 ||
      !Number.isSafeInteger(+m[3]) || +m[3] <= start) throw Error('公开存档字节位置不符');
  const data = await bytes(r,length);
  if (data.length !== +m[2]-start+1) throw Error('公开存档返回不完整');
  return {data,size:+m[3]};
}

function nearbyCollection(id, start, end) {
  const m = collectionId.exec(id);
  if (!m) return false;
  const jan4 = new Date(Date.UTC(+m[1],0,4));
  const monday = +jan4 + (7*(+m[2]-1) - (jan4.getUTCDay()+6)%7)*86400000;
  // Collection IDs name a publication week. Only the capture timestamp assigns a data point to a day.
  return monday+14*86400000 >= start && monday-35*86400000 <= end;
}

async function blocksFor(prefix, root, size, read) {
  let lo=0, hi=size;
  while (hi-lo > 2*blockSize) {
    const mid=Math.floor((lo+hi)/2);
    const {data}=await read(root+'cluster.idx',mid,2048);
    const line=data.toString('utf8').split('\n')[1];
    if (!line?.includes('\t')) throw Error('小说网站存档索引不完整');
    if (line.split('\t',1)[0] < prefix) lo=mid;
    else hi=mid;
  }
  const begin=Math.max(0,lo-blockSize);
  let finish=Math.min(size,hi+blockSize);
  const first=await read(root+'cluster.idx',begin,finish-begin);
  let lines=first.data.toString('utf8').split('\n');
  if(begin) lines.shift();
  let tail=lines.pop();
  const key=line=>line.split('\t',1)[0];
  while(finish<size && (!lines.length || key(lines.at(-1))<prefix || key(lines.at(-1)).startsWith(prefix))){
    const step=Math.min(blockSize,size-finish);
    if(finish-begin>8*blockSize)throw Error('该域名的索引分页待继续核对');
    const part=await read(root+'cluster.idx',finish,step);
    const next=(tail+part.data.toString('utf8')).split('\n');
    tail=next.pop();lines.push(...next);finish+=step;
  }
  if(finish===size && tail)lines.push(tail);
  const pred=lines.findLastIndex(line=>key(line)<=prefix);
  if(pred<0)throw Error('缺少该域名的索引边界');
  return [lines[pred],...lines.slice(pred+1).filter(line=>key(line).startsWith(prefix))];
}

function base32(data) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let value=0,bits=0,result='';
  for(const byte of data){
    value=(value<<8)|byte;bits+=8;
    while(bits>=5){bits-=5;result+=alphabet[(value>>>bits)&31];}
  }
  return bits?result+alphabet[(value<<(5-bits))&31]:result;
}

function unpack(record, compressed, at) {
  const raw=gunzipSync(compressed,{maxOutputLength:5000000});
  const sep=Buffer.from('\r\n\r\n'),head=raw.indexOf(sep),httpEnd=raw.indexOf(sep,head+4);
  if(head<1 || head>16000 || httpEnd<head+4 || httpEnd-head>64000)throw Error('无效网页存档响应');
  const headers=new Map(raw.subarray(0,head).toString('utf8').split('\r\n').slice(1).map(l=>{
    const sep=l.indexOf(': ');return [l.slice(0,sep).toLowerCase(),l.slice(sep+2)];
  }));
  const length=Number(headers.get('content-length')),end=head+4+length;
  if(headers.get('warc-type')!=='response' || headers.get('warc-target-uri')!==record.url ||
     Date.parse(headers.get('warc-date'))!==Date.parse(at) || !/^HTTP\/\d(?:\.\d)? 200\b/.test(raw.subarray(head+4,httpEnd).toString('latin1')) ||
     !Number.isSafeInteger(length) || end<=httpEnd+4 || end>raw.length ||
     headers.get('warc-payload-digest')!=='sha1:'+record.digest)throw Error('网页存档身份或日期不符');
  let data=raw.subarray(httpEnd+4,end);
  if(base32(createHash('sha1').update(data).digest())!==record.digest)throw Error('网页原文摘要不符');
  if(data[0]===0x1f && data[1]===0x8b)data=gunzipSync(data,{maxOutputLength:4000000});
  return data.toString('utf8');
}

async function recover({targets, wanted, request, cached, canonical, captureDate, day, consume, timeoutMs=18000}) {
  const signal=AbortSignal.timeout(timeoutMs);
  const read=(url,start,length)=>cached('range:'+url+'|'+start+'|'+length,()=>range(request,url,start,length,signal));
  const dates=[...wanted.keys()].sort(),from=Date.parse(dates[0]+'T00:00:00+08:00'),to=Date.parse(dates.at(-1)+'T23:59:59+08:00');
  const targetsSet=new Set(targets);
  for(const u of ['https://shuqi.com/','https://aliwx.com.cn/','https://ognv.shuqi.com/'])if(targetsSet.has('https://www.shuqi.com/'))targetsSet.add(u);
  let collections;
  try{
    collections=await cached('raw:collections',async()=>{
      const r=await request(origin+'crawl-data/index.html',{signal,redirect:'error'});
      if(!r.ok)throw Error('网页存档批次目录暂不可用');
      const html=(await bytes(r,500000)).toString('utf8');
      const ids=[...new Set(Array.from(html.matchAll(/href=["']\.\/(CC-MAIN-20\d\d-\d\d)\/index\.html["']/g),m=>m[1]))];
      if(!ids.length)throw Error('网页存档批次目录无效');
      return ids;
    });
  }catch{return 'unavailable';}
  const selected=collections.filter(id=>nearbyCollection(id,from,to));
  const jobs=selected.flatMap(id=>prefixes.map(prefix=>({id,prefix})));
  let cursor=0,checked=0,available=0;
  async function work({id,prefix}){
    const root=origin+'cc-index/collections/'+id+'/indexes/';
    const lines=await cached('blocks:'+id+prefix,async()=>{
      const {size}=await read(root+'cluster.idx',0,1);
      return blocksFor(prefix,root,size,read);
    });
    for(const line of lines){
      const [,name,start,count]=line.split('\t');
      if(!/^cdx-\d+\.gz$/.test(name) || !/^\d{1,12}$/.test(start) || !/^\d{1,7}$/.test(count) || +count<1 || +count>2000000)throw Error('作品存档索引分片位置不符');
      const entries=await cached('cdx:'+id+name+'|'+start,async()=>{
        const part=await read(root+name,+start,+count);
        const text=gunzipSync(part.data,{maxOutputLength:12000000}).toString('utf8');
        const found=[];
        for(const rec of text.trimEnd().split('\n')){
          const cut=rec.indexOf(' '),mid=rec.indexOf(' ',cut+1);
          if(!prefixes.some(p=>rec.startsWith(p)))continue;
          const row=JSON.parse(rec.slice(mid+1)),at=captureDate(rec.slice(cut+1,mid));
          if(row.status==='200' && row.mime==='text/html' && at && canonical(row.url))found.push({row,at});
        }
        return found;
      });
      for(const {row,at} of entries){
        const target=canonical(row.url);
        if(!targetsSet.has(target) || !wanted.has(day(at)))continue;
        const filename=row.filename || '',stamp=at.replace(/\D/g,'').slice(0,14);
        if(!filename.startsWith('crawl-data/'+id+'/segments/') || !/^crawl-data\/CC-MAIN-20\d\d-\d\d\/segments\/[\d.]+\/warc\/CC-MAIN-[\d-]+\.warc\.gz$/.test(filename) ||
           !/^\d{1,12}$/.test(row.offset) || !/^\d{1,7}$/.test(row.length) || +row.length<1 || +row.length>2000000 ||
           !/^[A-Z2-7]{32}$/.test(row.digest))continue;
        const source='https://index.commoncrawl.org/'+id+'/'+stamp+'id_/'+row.url;
        await cached('warc:'+source,async()=>{
          const packet=await range(request,origin+filename,+row.offset,+row.length,signal);
          consume(target,at,source,unpack(row,packet.data,at));
        });
      }
    }
    checked++;
  }
  async function worker(){
    while(cursor<jobs.length && !signal.aborted){
      const job=jobs[cursor++];
      try{await work(job);available++;}catch{/* A different collection may still contain this edition. */}
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  return checked===jobs.length?'checked':available?'partial':'unavailable';
}

module.exports={recover,unpack};
