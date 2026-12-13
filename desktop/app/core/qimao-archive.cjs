'use strict';
const q=require('./qimao-ranking.cjs');
const {readArchiveJson}=require('./bookstore-archive.cjs');
const repository='JTsuixin/QimaoRankTracker';
const commitsUrl='https://api.github.com/repos/'+repository+'/commits?path=data&per_page=100';
const jobs=new WeakMap();
function fileUrl(sha,capture){
  return 'https://raw.githubusercontent.com/'+repository+'/'+sha+'/data/qimao_ranks_'+capture.replaceAll('-','')+'.json';
}
function init(db){
  db.exec('CREATE TABLE IF NOT EXISTS qimao_archive_days (day TEXT PRIMARY KEY, stamp TEXT NOT NULL, source TEXT NOT NULL, books TEXT NOT NULL)');
  if(!jobs.has(db))jobs.set(db,{tasks:new Map(),index:null,until:0});return jobs.get(db);
}
async function commits(state,fetcher,now,signal){
  if(state.index && state.until>now())return state.index;
  if(state.job)return state.job;
  state.job=(async()=>{
    const r=await fetcher(commitsUrl,{headers:{accept:'application/vnd.github+json','user-agent':'REIGNIX-Bookstore'},redirect:'error',signal});
    if(!r.ok){await r.body?.cancel();throw Error('七猫存档日期暂不可用。');}
    let n=0;const parts=[];
    for await(const chunk of r.body){n+=chunk.length;if(n>1e6)throw Error('七猫存档索引过大。');parts.push(chunk);}
    const index=new Map();
    for(const c of JSON.parse(Buffer.concat(parts))){
      const stamp=c.commit?.committer?.date, at=Date.parse(stamp);
      if(c.commit?.message!=='[Auto] Update Qimao daily ranks' || !/^[0-9a-f]{40}$/.test(c.sha) || !Number.isFinite(at) || at>now())continue;
      // The archive names its files in UTC. Only use commits whose UTC and Beijing dates agree.
      const capture=q.day(at);
      if(capture!==stamp.slice(0,10) || index.has(capture))continue;
      index.set(capture,{stamp,source:fileUrl(c.sha,capture)});
    }
    state.index=index;state.until=now()+3600000;return index;
  })().finally(()=>{state.job=null});
  return state.job;
}
function books(data,capture){
  if(data?.date!==capture || !Array.isArray(data.categories))throw Error('七猫存档日期不符。');
  const all=[],floor=[];
  for(const [channel,label,group] of [['boy','男生','male'],['girl','女生','female']]){
    const sets=data.categories.filter(g=>g.name===label+'大热榜' && g.channel===group);
    if(sets.length!==1 || sets[0].books?.length!==20)throw Error('七猫存档缺少官方日榜前二十。');
    let previous=Infinity;
    for(const [i,raw] of sets[0].books.entries()){
      const id=/^https:\/\/www\.qimao\.com\/shuku\/([1-9]\d{0,16})\/$/.exec(raw.url)?.[1], heat=q.heatValue(raw.reads);
      if(!id || !raw.title || !raw.author || heat===null || heat>previous)throw Error('七猫存档的书目、顺序或热度无效。');
      all.push({id,title:raw.title,author:raw.author,channelLabel:label+'日榜',channelRank:i+1,channel,heat,heatDisplay:raw.reads});
      previous=heat;
    }
    floor.push(previous);
  }
  if(new Set(all.map(b=>b.id)).size!==all.length)throw Error('七猫存档书号重复。');
  const boundary=Math.max(...floor);
  for(const b of all)b.rank=b.heat>=boundary?1+all.filter(x=>x.heat>b.heat).length:null;
  return all;
}
async function fill(db,history,ref,now,fetcher){
  if(!ref?.title || !ref.author)return history;
  const state=init(db), signal=AbortSignal.timeout(history.days>7?18000:9500);
  const saved=db.prepare('SELECT * FROM qimao_archive_days WHERE day BETWEEN ? AND ?').all(history.previous.day,history.end);
  const have=new Map(saved.map(r=>[r.day,r]));
  const points=[history.previous,...history.points].filter(p=>p.state==='missing').reverse();
  function apply(p,r){
    if(!r)return;
    const b=JSON.parse(r.books).find(x=>x.id===history.bookId && x.title===ref.title && x.author===ref.author);
    if(!b)return;
    Object.assign(p,{channelLabel:b.channelLabel,channelRank:b.channelRank,heat:b.heat,heatDisplay:b.heatDisplay,metricSourceUrl:r.source,
      metricObservedAt:r.stamp,metricSourceName:'七猫大热日榜公开存档',archivedAt:r.stamp});
    if(b.rank!==null)Object.assign(p,{rank:b.rank,state:'ranked',sourceUrl:r.source,observedAt:r.stamp,rankSourceName:'双频道公开存档可核实的合排名次'});
  }
  for(const p of points)apply(p,have.get(p.day));
  const missing=points.filter(p=>!have.has(p.day));
  if(fetcher && missing.length){
    const index=await commits(state,fetcher,now,signal).catch(()=>null);
    if(index){
      let cursor=0;
      async function worker(){
        while(cursor<missing.length && !signal.aborted){
          const p=missing[cursor++],capture=q.offset(p.day,1),meta=index.get(capture);
          if(!meta)continue;
          let task=state.tasks.get(p.day);
          if(!task){
            task=(async()=>{
              const raw=await readArchiveJson(meta.source,{fetcher,signal,limit:720000});
              const row={day:p.day,stamp:meta.stamp,source:meta.source,books:JSON.stringify(books(raw,capture))};
              db.prepare('INSERT OR IGNORE INTO qimao_archive_days VALUES (?,?,?,?)').run(row.day,row.stamp,row.source,row.books);
              return row;
            })().catch(()=>null).finally(()=>state.tasks.delete(p.day));
            state.tasks.set(p.day,task);
          }
          apply(p,await task);
        }
      }
      await Promise.all(Array.from({length:Math.min(4,missing.length)},worker));
    }
  }
  return {...history,observed:history.points.filter(p=>p.observedAt || p.archivedAt).length,ranked:history.points.filter(p=>p.rank!=null).length};
}
async function prefix(db,now,fetcher){
  const capture=q.day(now()),day=q.offset(capture,-1),state=init(db);
  let row=db.prepare('SELECT * FROM qimao_archive_days WHERE day=?').get(day);
  if(!row){
    const signal=AbortSignal.timeout(9000),index=await commits(state,fetcher,now,signal),entry=index.get(capture);
    if(!entry)return null;
    const raw=await readArchiveJson(entry.source,{fetcher,signal,limit:720000});
    row={day,stamp:entry.stamp,source:entry.source,books:JSON.stringify(books(raw,capture))};
    db.prepare('INSERT OR IGNORE INTO qimao_archive_days VALUES(?,?,?,?)').run(day,row.stamp,row.source,row.books);
  }
  const snap=selection(row);
  return {schema:'reignix.bookstore-board.v1',id:snap.id,boardId:'qimao-public',platform:'qimao',asOf:day,checkedAt:new Date(now()).toISOString(),
    name:'七猫昨日热度 · 公开存档可核实排名',scope:'verified-daily-heat-prefix',partial:true,metric:'昨日热度',sourceUrl:row.source,stale:false,
    coverageNote:'男女生日榜各收录前 20 本，可确认合排前 '+snap.items.length+' 本的名次，末位还可能有其他作品并列。',rows:snap.items.map(b=>({id:b.id,title:b.title,author:b.author,rank:b.rank,value:b.heatDisplay,
      channelLabel:b.channelLabel,channelRank:b.channelRank,tied:b.tied,sourceName:'七猫大热日榜公开存档',sourceUrl:row.source,
      url:q.bookUrl(b.id),observedAt:row.stamp,observationLabel:'存档于 '+new Date(Date.parse(row.stamp)+8*3600000).toISOString().slice(0,16).replace('T',' ')+'（北京时间）'}))};
}
function selection(row){
  const all=JSON.parse(row.books),verified=all.filter(b=>b.rank!==null).sort((a,b)=>a.rank-b.rank || a.channelRank-b.channelRank || a.channel.localeCompare(b.channel));
  const boundary=Math.max(...all.filter(b=>b.channelRank===20).map(b=>b.heat));
  function tiedAtThisRank(book) {
    if(verified.some(other=>other.id!==book.id && other.rank===book.rank))return true;
    // A book beyond either archived prefix may have the same displayed heat as its last row.
    return book.heat===boundary ? null : false;
  }
  return {id:'qimao-archive-'+row.day,asOf:row.day,fetchedAt:row.stamp,sourceUrl:row.source,partial:true,
    items:verified.map(b=>({...b,sourceUrl:row.source,tied:tiedAtThisRank(b)}))};
}
function storedSelection(db,id,day,latest){
  const date=id?/^qimao-archive-(\d{4}-\d\d-\d\d)$/.exec(id)?.[1]:day || latest;
  if(!date || !q.validDay(date) || date>latest || day && date!==day)return null;
  init(db);
  const row=db.prepare('SELECT * FROM qimao_archive_days WHERE day=?').get(date);
  return row?selection(row):null;
}
module.exports={fill,books,prefix,storedSelection};
