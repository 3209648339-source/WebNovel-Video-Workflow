import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vue from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import ts from 'typescript';

const file = new URL('../src/components/IntelView.vue', import.meta.url);
const src = compileScript(parse(readFileSync(file, 'utf8'), { filename: 'IntelView.vue' }).descriptor, { id: 'intel' }).content;
const js = ts.transpileModule(src, {compilerOptions: {target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS}}).outputText;
const wire = (id,kind='novel',rank=17) => ({boardId:id,snapshot:{id:'v1',kind,platform:id.split('-')[0],
  asOf:'2026-12-11',collectedAt:'2026-12-12T09:01:00Z',status:'ok',
  items:[{bookId:'303',id:'303',title:'样本',author:'作者',rank,metrics:{'字数':100,'本月月票':'123','热度':'623'}}]}});
const mount = async (novel=[],media=[])=>{
  const api={fetchAllCloudRankings:async()=>({novel:{boards:novel},media:{boards:media},errors:[]})};
  const exp={},seeds=[];
  new Function('require','exports',js)(name=> name==='vue'?vue:name.endsWith('/api')?api:
    name.endsWith('/cloudSync')?{getAgentModelForRole:()=> 'kimi-k3.1-pro'}:{},exp);
  const app = vue.createRenderer({insert(){},remove(){},createComment(){return {}}}).createApp(
    {...exp.default, render:()=>null},
    {user:{id:'isolated',permissions:{create:true}},liveConnected:true,onSeedWriting:v=>seeds.push(v)});
  const s = app.mount({}).$.setupState;
  await vue.nextTick();
  return {app,s,api,seeds};
};
test('区分榜期、采集时刻和分榜缺失；零值可见，指标不依赖对象键顺序', async()=>{
  const fq=wire('fanqie-public');
  Object.assign(fq.snapshot,{coverage:{unavailable:['a','b']}});
  fq.snapshot.items[0].metrics={'名次变化':'3','7日增量':'3','在读':0};
  const {s,app}=await mount([fq,wire('qidian-public')]);
  assert.equal(s.currentBoard.updatedAt,'2026-12-11');
  assert.match(s.currentBoard.collectedAt,/17:01/);
  assert.match(s.currentBoard.issue,/2 个分榜/);
  assert.equal(s.currentBoard.items[0].metric,'0在读');
  assert.equal(s.boards[1].items[0].metric,'123月票');
  app.unmount();
});
test('七猫失败保留旧榜、纵横空榜和冷却均不能显示刷新成功',async()=>{
  const qm=wire('qimao-public'),zh=wire('zongheng-new-book');zh.snapshot.items=[];
  const {s,api,app}=await mount([qm,zh]);
  api.refreshCloudRanking=async()=>({boards:[{...qm,snapshot:{...qm.snapshot,stale:true,items:[],error:{message:'HTTP 405'}}}],refreshedCount:0});
  await s.handleRefreshCurrentBoard();
  assert.equal(s.currentBoard.items.length,1);assert.equal(s.currentBoard.stale,true);assert.match(s.statusNote,/未取得/);
  s.selectBoard(zh.boardId);
  api.refreshCloudRanking=async()=>({boards:[zh],refreshedCount:0});
  await s.handleRefreshCurrentBoard();assert.match(s.statusNote,/未取得可用/);
  api.refreshCloudRanking=async()=>({boards:[zh],refreshedCount:0,cooldownRemainingMs:3100});
  await s.handleRefreshCurrentBoard();assert.match(s.statusNote,/4 秒/);app.unmount();
});
test('自媒体跨站检索保留微博第17，不调用单书接口；返回恢复完整榜',async()=>{
  const {s,api,app}=await mount([], [wire('youtube-charts','media',8),wire('weibo-hot','media')]);
  let calls=0;api.fetchBookDossier=async()=>{calls++;return {}};
  s.switchKind('media');s.search='样本';await s.handleCloudSearch();
  assert.equal(s.ncResults[1].rank,17);
  await s.openDetail(s.ncResults[1]);assert.equal(calls,0);
  s.selectBoard('youtube-charts');assert.equal(s.search,'');assert.equal(s.statusNote,'');assert.equal(s.filteredItems.length,1);
  app.unmount();
});
test('来自起点的搜索命中仍用起点和原榜期；查询失败不冒充余额不足',async()=>{
  const {s,api,app}=await mount([wire('qidian-public')]);
  api.searchNovelCatchBooks=async()=>{throw Error('网络断开')};
  let args;api.fetchBookDossier=async p=>{args=p;return {bookId:'303',title:'样本'}};
  s.search='样本';await s.handleCloudSearch();assert.doesNotMatch(s.statusNote,/积分|余额/);
  await s.openDetail(s.ncResults[0]);assert.equal(args.platform,'qidian');assert.equal(args.bookId,'303');
  assert.equal(args.asOf,'2026-12-11');assert.equal(args.snapshotId,'v1');app.unmount();
});
test('换书后旧详情不能串入新书；仅选择的模型收到当前书公开片段',async()=>{
  const {s,api,app}=await mount([wire('qidian-public')]);
  let finish;const req=[];
  api.fetchBookDossier=({bookId})=>bookId==='1'?new Promise(ok=>finish=ok):Promise.resolve({bookId:'303',title:'样本',chapters:[
    {number:1,text:'甲站在廊下。',title:'一'},{number:2,text:'禁用样本',free:false},{n:4,sample:'不该出现'}]});
  const b=s.currentBoard.items[0];const a=s.openDetail({...b,bookId:'1'});
  await s.openDetail(b);finish({abstract:'陈旧回复'});await a;
  assert.notEqual(s.dossier.abstract,'陈旧回复');
  api.runCreditTextModel=async input=>{req.push(input);return {content:'拆解结果', finishReason:'stop'}};
  await s.runAiDissect();assert.equal(req[0].model,'kimi-k3.1-pro');
  assert.match(req[0].messages[1].content,/甲站在廊下/);
  assert.doesNotMatch(req[0].messages[1].content,/陈旧回复|禁用样本|不该出现/);app.unmount();
});
test('选定模型失败或截断不静默切换，不把报错送入立项',async()=>{
  const {s,api,app,seeds}=await mount([wire('qidian-public')]);
  api.fetchBookDossier=async()=>({bookId:'404',abstract:'其他书'});
  api.runCreditTextModel=async()=>{throw Error('测试响应失败')};
  let charged=0;api.sendAssistantMessage=async()=>{charged++;return {content:'不应出现'}};
  const b=s.currentBoard.items[0];await s.openDetail(b);assert.match(s.dossier.error,/不一致/);
  await s.runAiDissect();s.sendToWriting(b);assert.equal(seeds.length,0);assert.equal(charged,0);
  api.runCreditTextModel=async()=>({finishReason:'length',content:'半句话'});
  await s.runAiDissect();assert.equal(s.aiDissectText,'');assert.ok(s.aiError);app.unmount();
});
test('换平台后迟到的搜索和刷新不能冒名显示',async()=>{
  const fq=wire('fanqie-public'),{s,api,app}=await mount([fq],[wire('weibo-hot','media')]);
  let answer;
  api.searchNovelCatchBooks=()=>new Promise(resolve=>answer=resolve);
  s.search='样本';const request=s.handleCloudSearch();s.switchKind('media');answer({data:{books:[]}});await request;
  assert.equal(s.ncResults.length,0);
  s.switchKind('novel');api.refreshCloudRanking=()=>new Promise(resolve=>answer=resolve);
  const pending=s.handleRefreshCurrentBoard();s.switchKind('media');answer({refreshedCount:1,boards:[fq]});await pending;
  assert.equal(s.currentBoard.platform,'weibo');assert.doesNotMatch(s.statusNote,/番茄/);app.unmount();
});

test('微博热点把平台与采集时间带给阿探，不把来源编号说成书号', async()=>{
  const row=wire('weibo-hot','media');
  const {s,app}=await mount([],[row]);
  s.switchKind('media');const entry=s.currentBoard.items[0];
  await s.openDetail(entry);
  const context=s.evidenceFor(entry);
  assert.doesNotMatch(context,/书号|章节样本/);
  assert.match(context,/微博热搜.*原榜第 17 名/);
  assert.match(context,/采集 12\/12 17:01/);
  assert.equal(entry.bookId,undefined);assert.equal(entry.id,'303');
  app.unmount();
});
test('七猫旧榜、番茄分榜缺失在跨站结果、拆解材料和立项时仍可识别', async()=>{
  const old=wire('qimao-public'), partial=wire('fanqie-public');
  Object.assign(old.snapshot,{asOf:'2026-12-01',stale:true});
  partial.snapshot.coverage={unavailable:['f/read/1017','f/read/746']};
  const {s,api,app,seeds}=await mount([old,partial]);
  api.searchNovelCatchBooks=async()=>({data:{books:[]}});
  api.fetchBookDossier=async p=>({bookId:p.bookId,title:p.title,abstract:'本书简介'});
  s.search='样本';await s.handleCloudSearch();
  assert.equal(s.ncResults.length,2);
  const [cat, fq]=s.ncResults;
  await s.openDetail(cat);assert.match(s.evidenceFor(cat),/缓存/);
  assert.match(s.evidenceFor(cat),/2026-12-01/);
  s.sendToWriting(cat);assert.match(seeds[0].summary,/七猫中文.*缓存/);
  await s.openDetail(fq);assert.match(s.evidenceFor(fq),/2 个分榜未核实/);
  assert.doesNotMatch(s.evidenceFor(fq),/七猫中文/);app.unmount();
});
test('跨站搜书能区分真实零在读和未返回在读，并注明增量周期',async()=>{
  const {s,api,app}=await mount([wire('qidian-public')]);
  api.searchNovelCatchBooks=async()=>({data:{books:[
    {id:'a',name:'雨夜',current_ssr:{value:0},delta7:{value:800}},
    {id:'b',name:'雨夜二',current_ssr:{value:null}}
  ]}});
  s.search='雨夜';await s.handleCloudSearch();
  const [a,b]=s.ncResults;
  assert.equal(a.metric,'0在读');assert.match(a.delta,/7 日增量/);
  assert.equal(b.metric,'未提供在读数');app.unmount();
});

test('刷新时已打开的详情保留旧观测时间，不套用新榜时间',async()=>{
  const first=wire('weibo-hot','media'), next=wire('weibo-hot','media',1);
  Object.assign(next.snapshot,{id:'v2',collectedAt:'2026-12-12T09:11:00Z'});
  const {s,api,app}=await mount([],[first]);s.switchKind('media');
  let done;api.refreshCloudRanking=()=>new Promise(ok=>done=ok);
  const pending=s.handleRefreshCurrentBoard();await s.openDetail(s.currentBoard.items[0]);
  done({refreshedCount:1,boards:[next]});await pending;
  assert.equal(s.currentBoard.items[0].rank,1);
  const info=s.evidenceFor(s.selectedEntry);
  assert.match(info,/原榜第 17 名.*17:01.*榜单已变化/);
  assert.doesNotMatch(info,/17:11/);
  app.unmount();
});

function freshWire(id,kind,count=15) {
  const b=wire(id,kind,1);
  Object.assign(b.snapshot,{id:'v2',collectedAt:'2026-12-12T09:11:00Z'});
  b.snapshot.items=Array.from({length:count},(_,i)=>({...b.snapshot.items[0],id:String(i+1),rank:i+1,
    title:'新榜第'+(i+1)+'条',metrics:kind==='media'?{热度:10139343-i}:{在读:i+1}}));
  return b;
}
const settleRows=async s=>{
  const until=Date.now()+3500;
  while(s.entering && Date.now()<until) await new Promise(done=>setTimeout(done,20));
  assert.equal(s.entering,false);
};

for (const [kind,id,n] of [['novel','fanqie-public',16],['media','toutiao-hot',12]]) {
  test(kind+' 当页刷新先清空，确认新榜后逐条出现，切回和翻页不重播',async()=>{
    const old=wire(id,kind);
    const {s,api,app}=await mount(kind==='novel'?[old,wire('qidian-public')]:[],kind==='media'?[old,wire('weibo-hot','media')]:[]);
    s.switchKind(kind);s.selectBoard(id);
    assert.equal(s.displayRows.length,1);
    let reply, calls=0;
    api.refreshCloudRanking=(target,k)=>{calls++;assert.equal(target,id);assert.equal(k,kind);return new Promise(done=>reply=done)};
    const seen=[];const stop=vue.watch(()=>s.displayRows.length,v=>seen.push(v),{flush:'sync'});
    const pending=s.handleRefreshCurrentBoard();
    assert.equal(s.waiting,true);assert.match(s.liveMessage,/正在核对/);
    assert.equal(s.displayRows.length,0);await s.handleRefreshAll();assert.equal(calls,1);
    reply({kind,refreshedCount:1,boards:[freshWire(id,kind,16)]});await pending;
    assert.equal(s.displayRows.length,1);assert.equal(s.displayRows[0].title,'新榜第1条');
    if(kind==='media')assert.equal(s.displayRows[0].metric,'10139343 热度');
    await settleRows(s);stop();assert.deepEqual(seen,Array.from({length:n+1},(_,i)=>i));
    if(kind==='media'){
      s.page=2;assert.equal(s.displayRows[0].rank,13);assert.equal(s.displayRows.length,4);
    }
    s.selectBoard(kind==='media'?'weibo-hot':'qidian-public');s.selectBoard(id);
    assert.equal(s.entering,false);assert.equal(s.displayRows.length,n);
    app.unmount();
  });
}
test('全榜回执含旧数据和缺站时，只有本次核实的平台可展示，历史需主动查看',async()=>{
  const dy=wire('douyin-hot','media'), wb=wire('weibo-hot','media'), tt=wire('toutiao-hot','media');
  const {s,api,app}=await mount([],[tt,dy,wb]);s.switchKind('media');
  let reply;
  api.refreshCloudRanking=(id,kind)=>{assert.equal(id,undefined);assert.equal(kind,'media');return new Promise(ok=>reply=ok)};
  const pending=s.handleRefreshAll();assert.equal(s.refreshingAll,true);
  s.selectBoard(wb.boardId);assert.equal(s.waiting,true);assert.equal(s.displayRows.length,0);
  reply({refreshedCount:1,cooldownRemainingMs:1200,boards:[freshWire(dy.boardId,'media'),wb]});
  await pending;assert.equal(s.displayRows.length,0);assert.match(s.liveMessage,/1\/3.*2 秒/);
  s.viewPrevious();assert.equal(s.displayRows.length,1);assert.match(s.liveMessage,/上次榜单/);
  s.selectBoard(tt.boardId);assert.equal(s.displayRows.length,0);assert.match(s.liveMessage,/未取得对应榜单/);
  s.selectBoard(dy.boardId);assert.equal(s.displayRows.length,12);
  app.unmount();
});
test('断网、重复快照、旧时间与来源错误均不冒充刷新成功，重试成功可恢复',async()=>{
  const orig=wire('fanqie-public');const {s,api,app}=await mount([orig]);
  for (const patch of [null,{}, {id:'older',collectedAt:'2026-12-11T08:10:00Z'}, {sourceId:'qidian-public'}, {kind:'media'}, {status:'failed'}]) {
    api.refreshCloudRanking=async()=>{
      if(!patch)throw Error('offline');
      return {refreshedCount:1,boards:[{...orig,snapshot:{...orig.snapshot,...patch}}]};
    };
    await s.handleRefreshCurrentBoard();assert.equal(s.historyOnly,true);assert.equal(s.displayRows.length,0);
    assert.doesNotMatch(s.liveMessage,/已核对/);
  }
  api.refreshCloudRanking=async()=>({refreshedCount:1,boards:[freshWire(orig.boardId,'novel',2)]});
  await s.handleRefreshCurrentBoard();assert.equal(s.displayRows[0].title,'新榜第1条');app.unmount();
});
test('两类刷新独立，切页时终止逐条显示，迟到回复只更新对应来源',async()=>{
  const {s,api,app}=await mount([wire('fanqie-public')],[wire('weibo-hot','media')]);
  const finish={};api.refreshCloudRanking=(id,k)=>new Promise(ok=>finish[k]=ok);
  const one=s.handleRefreshAll();s.switchKind('media');const two=s.handleRefreshCurrentBoard();
  finish.novel({refreshedCount:1,boards:[freshWire('fanqie-public','novel')]});await one;
  assert.equal(s.waiting,true);assert.equal(s.displayRows.length,0);assert.doesNotMatch(s.liveMessage,/番茄/);
  finish.media({refreshedCount:1,boards:[freshWire('weibo-hot','media')]});await two;
  assert.equal(s.displayRows.length,1);
  s.switchKind('novel');await new Promise(ok=>setTimeout(ok,100));
  assert.equal(s.displayRows.length,15);assert.ok(s.displayRows.every(r=>r.platform==='fanqie'));app.unmount();
});
test('阿探整理按当前类型和选择的模型执行，未确认不发起，缓存不发送，转选题携带来源',async()=>{
  const old=wire('weibo-hot','media');old.snapshot.stale=true;
  const {s,api,app,seeds}=await mount([wire('qidian-public')],[old,wire('toutiao-hot','media')]);
  s.switchKind('media');s.selectBoard('toutiao-hot');const calls=[];
  api.runCreditTextModel=async req=>{calls.push(req);return {content:'测试整理',finishReason:'stop'}};
  s.openOrganize();assert.equal(calls.length,0);await s.organize();
  assert.equal(calls[0].model,'kimi-k3.1-pro');assert.match(calls[0].messages[1].content,/今日头条/);
  assert.doesNotMatch(calls[0].messages[1].content,/起点|微博/);assert.equal(s.organizeText,'测试整理');
  s.closeOrganize();s.startTopic(s.displayRows[0]);assert.match(seeds[0].summary,/今日头条.*第 17 名/);
  app.unmount();
});

test('微博热榜允许服务端声明的采集来源，拒绝套用其他平台和未知来源',async()=>{
  const active=wire('weibo-hot','media');active.snapshot.sourceId='tikhub-weibo';
  const {app,s,api}=await mount([],[active]);s.switchKind('media');
  assert.equal(s.currentBoard.platform,'weibo');
  const live=freshWire('weibo-hot','media',52);live.snapshot.sourceId='tikhub-weibo';
  api.refreshCloudRanking=async()=>({refreshedCount:1,boards:[live]});
  await s.handleRefreshCurrentBoard();assert.equal(s.currentBoard.items.length,52);assert.equal(s.displayRows.length,1);
  for(const wrong of [{platform:'douyin'},{sourceId:'tikhub-other'}]){
    const b={...live,snapshot:{...live.snapshot,...wrong,collectedAt:'2026-12-12T09:12:00Z'}};
    api.refreshCloudRanking=async()=>({refreshedCount:1,boards:[b]});
    await s.handleRefreshCurrentBoard();assert.equal(s.displayRows.length,0);assert.equal(s.historyOnly,true);
  }
  app.unmount();
});

test('采集时刻虽新，来源停留在十月的热榜只能主动查看，昨日小说榜仍按榜期显示',async()=>{
  const book=wire('qimao-public');book.snapshot.sourceUpdatedAt='2026-12-11T00:00:00Z';
  const old=wire('tikhub-xiaohongshu','media');
  Object.assign(old.snapshot,{platform:'xiaohongshu',sourceUpdatedAt:'2026-10-27T07:16:45Z'});
  const {s,api,app}=await mount([book],[old]);
  assert.equal(s.currentBoard.stale,false);assert.equal(s.displayRows.length,1);
  s.switchKind('media');assert.equal(s.historyOnly,true);assert.equal(s.displayRows.length,0);
  assert.match(s.liveMessage,/10.27.*24 小时/);assert.equal(s.usable.length,0);
  const call=freshWire(old.boardId,'media',20);
  Object.assign(call.snapshot,{platform:'xiaohongshu',sourceUpdatedAt:old.snapshot.sourceUpdatedAt});
  api.refreshCloudRanking=async()=>({refreshedCount:1,boards:[call]});
  await s.handleRefreshAll();assert.match(s.liveMessage,/0\/1.*10.27/);assert.equal(s.displayRows.length,0);
  s.viewPrevious();assert.equal(s.displayRows.length,1);
  call.snapshot.sourceUpdatedAt='2026-12-12T09:10:00Z';
  await s.handleRefreshCurrentBoard();assert.equal(s.currentBoard.stale,false);assert.equal(s.currentBoard.items.length,20);
  app.unmount();
});
