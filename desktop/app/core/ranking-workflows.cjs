'use strict';

// The server publishes these instructions and the desktop gives the same instructions to 阿探.
const workflows = {
  faloo: {
    id:'faloo-weekly-rewards',version:3,commands:['research.query','research.cloud.bookDetail'],
    description:'读取飞卢官方周打赏榜前五十位、同书周打赏点数、作品更新与公开前三章。',
    arguments:'刷新用 research.query，传 kind:novel、mode:ranking、sourceId:faloo-weekly-rewards、limit:50、force:true。单书用 research.cloud.bookDetail，传 platform:faloo、bookId、view:dossier、snapshotId。历史用 view:history、asOf、days:7、14、30 或 90。',
    steps:['保留原榜位次、书号、来源和观测时间。','周打赏按点计，周一另起统计期。作品页累计数据分别引用。','按实际目录数据核对更新，逐章区分完整正文、公开节选和受限入口。']
  },
  zongheng: {
    id:'zongheng-new-book',version:5,commands:['research.query','research.cloud.bookDetail'],
    description:'读取纵横官方新书榜前五十名、同书人气、往期榜单和可核实的公开开篇。',
    arguments:'榜单用 research.query，传 kind:novel、mode:ranking、sourceId:zongheng-new-book、limit:50、force:true。单书用 research.cloud.bookDetail，传 platform:zongheng、bookId、view:dossier，已知快照可传 snapshotId。历史用 view:history、days:7、14、30 或 90。',
    steps:['引用官网原名次、popularity、popularityObservedAt 和 popularitySourceUrl。','每日走势用同书在北京时间当天末次核实的人气。dailyChange 是同一榜期相邻自然日的差额，dailyChangePercent 是相对前日的百分比。周一换期、缺测或前日为零按返回字段说明。官网周榜按期号引用。','公开试读只按取得的原文解读，按章说明覆盖。']
  },
  shuqi: {
    id:'shuqi-subscription',version:5,commands:['research.query','research.cloud.bookDetail'],
    description:'读取书旗官方订阅总榜原名次、作品人气及公开前三章。',
    arguments:'调用 research.query，传 kind:novel、mode:ranking、limit:50、force:true、sourceId:shuqi-popularity。单书用 research.cloud.bookDetail，传 platform:shuqi、bookId、view:dossier。历史用 view:history、asOf 和 days:7、14、30 或 90。',
    steps:['男女人气榜合并后按官方作品页人气值降序排列，每条保留作品页来源和观测时间。','作品页正在阅读、人气和字数来自同一次官方核对；疑似下架或身份不符时不补造。','章节分析引用已核实的公开试读；缺测日期留空。']
  },
  qimao: {
    id:'qimao-yesterday-heat',version:2,commands:['research.query','research.cloud.bookDetail'],
    description:'核对七猫大热榜昨日热度、原频道名次与公开前三章。',
    arguments:'用 research.query 传 kind:novel、mode:ranking、sourceId:qimao-public、limit:50、force:true。单书用 research.cloud.bookDetail 传 platform:qimao、原书号 bookId、view:dossier。历史用 view:history、asOf 和 days:7、14、30 或 90。',
    steps:['按两张官方日榜的昨日热度合排，引用 asOf、heatDisplay、channelLabel、channelRank、sourceUrl 和 fetchedAt。同档并列，沿用官网精度。','七猫热度没有去重人数单位。按书号、书名、作者核对本书公开章节，并区分未观测日期。']
  },
  jinjiang: {
    id: 'jinjiang-monthly-romance', version: 3,
    commands: ['research.query', 'research.cloud.bookDetail'],
    description: '核对晋江官方月度言情榜前五十名，以及作品的官方书目、首次发表记录和公开前三章。',
    arguments: '用 research.query 传 kind:novel、mode:ranking、sourceId:jinjiang-monthly、limit:50，重新取榜时传 force:true。用 research.cloud.bookDetail 传 platform:jinjiang 和原榜作品的 bookId、view:dossier。逐章核对开篇、章末钩子、行动、人物关系、转折和写法，每项绑定本章的原文。',
    steps: ['保留月度言情榜的原名次、晋江作品编号、书名、作者、作品积分和来源链接。',
      '积分沿用官网单位。区分作品发表时间、榜单统计期和本次观测时间。',
      '单书资料核对作品编号。有关开篇的分析须有可核实的试读依据。']
  },
  qidian: {
    id:'qidian-daily-month-votes', version:6, commands:['research.qidian.rank','research.cloud.bookDetail'],
    description:'读取起点当前自然月的月票排行，核对作品票数、名次和来源时间。',
    arguments:'刷新调用 research.qidian.rank，传 board:monthly 和 force:true。按工具返回的 rank 排名，引用 monthDisplay、voteSourceUrl 和 voteObservedAt。单书用 research.cloud.bookDetail，传 platform:qidian、board:monthly、bookId、asOf。作品档案用 view:dossier，近一个月走势用 view:history、days:30，公开试读用 view:opening。',
    steps:['核对书号、书名、作者及月票来源。保留来源标出的万或亿精度。',
      '月票按张计。超过前面作品时更新顺序，同票沿用来源原顺序。',
      '趋势只比较同书、同来源、同指标的真实观测，正文分析引用已读章节。']
  },
  fanqie: {
    id:'fanqie-ranking-dossier', version:2, commands:['research.fanqie.rank','research.cloud.bookDetail'],
    description:'读取番茄官网小说索引、所选分榜或指定作品档案。榜单与分析均引用工具实际取得的数据和日期。',
    arguments:'索引用 research.fanqie.rank，传 index:true、action:view 或 search，搜索时传 query。分榜用 provider:official、gender:m/f、list:read/new、categoryId、page。单书用 research.cloud.bookDetail，传 platform:fanqie、bookId、view:dossier，可传 snapshotId。',
    steps:['读取番茄官网索引或指定分榜，保存原榜范围、作品编号和来源日期。',
      '打开对应作品档案，核对在读、同分榜历史与公开试读覆盖。',
      '用可追溯的数据和章节分析变化与开篇，单列缺少证据的部分。']
  }
};

const supportedBookstores=new Set(['fanqie','qidian','jinjiang','qimao','shuqi','zongheng','faloo']);
for(const workflow of Object.values(workflows)) {
  workflow.steps.push(
    '按本书书号、作者和章名核对前三章。区分完整正文、公开节选、章首预览、可见试读画面、简介和目录。逐条附真实短引及章节、段落或画面页码。章末判断须读到该章收束。',
    '定位前500字的入场行动，写明设定经哪个事件讲清、读者比谁早知道什么；区分金手指或现实底牌首次出现与第一次生效，材料未显示时说明截止位置。逐章讲人物因何行动、对方反应和后果，标明受压、兑现或释放处及翻页要解答的问题。合读三章时用各章证据解释主角目标、关系变化与写法迁移条件。'
  );
}

function bookstorePlatforms({platforms,includeQimao,includeShuqi,includeZongheng,includeFaloo}={}) {
  if(platforms===undefined)return ['fanqie','qidian','jinjiang',...(includeQimao===true?['qimao']:[]),
    ...(includeShuqi===true?['shuqi']:[]),...(includeZongheng===true?['zongheng']:[]),...(includeFaloo===true?['faloo']:[])];
  if(!Array.isArray(platforms)||platforms.length<2||platforms.length>supportedBookstores.size||
      new Set(platforms).size!==platforms.length||[...platforms].some(platform=>!supportedBookstores.has(platform)))
    throw Object.assign(new Error('请选择有效且不重复的书城。'),{code:'RESEARCH_ARGUMENT'});
  return platforms;
}

function agentTools(platform, availableCommands) {
  const skill = platform==='bookstores'?{commands:['research.cloud.refresh'],description:'从服务器重新读取所选书城榜单并据实分析。',
    arguments:'调用 research.cloud.refresh，传 kind:novel 和 scope:bookstores。系统根据用户点名或书城数量绑定实际查询范围。飞卢引用周打赏榜原名次和打赏点数，纵横引用新书榜原名次和人气，七猫引用昨日热度和原频道名次，书旗引用官方订阅总榜名次和作品页人气。用户要起点本日月票或日票排行时加 qidianBoard:daily。默认读取起点本月月票。observed-books 只在已核作品中排序，no-verified-daily 表示已查但暂无日票读数。按张计票。checkedAt 是本次检查时间，每条读数使用自己的 observedAt、指标、来源和日期。比较前两名时使用 comparison.text。',steps:[]}:
    Object.hasOwn(workflows, platform) && workflows[platform];
  if (!skill) return null;
  return [{ type:'function', function:{ name:'studio_command', description:skill.description,
    parameters:{ type:'object', properties:{
      command:{type:'string', enum:skill.commands.filter(command => availableCommands.has(command))},
      arguments:{type:'object',description:skill.arguments + ' ' + skill.steps.join(' ')}
    }, required:['command','arguments'], additionalProperties:false } } }];
}

function bookForAgent(detail,platform) {
  if(!detail || !supportedBookstores.has(platform) || !Array.isArray(detail.chapters))return detail;
  const {coverData,chapters,...book}=detail;
  if(platform==='fanqie' && book.history?.publications)
    book.history={...book.history,publications:book.history.publications.map(({day,published})=>({day,published}))};
  book.chapters=chapters.map(ch=>{
    const {text,sample,excerpts,...meta}=ch;
    if(ch.readStatus==='locked' || ch.free===false)return meta;
    const source=sample || text;
    if(!source || typeof source!=='string')return {...meta,...(excerpts?.length?{excerpts:excerpts.slice(0,8)}:{})};
    const parts=source.split(/\n〔(?:中段|章中|章末)节选〕\n/);
    if(ch.sampleScope==='excerpts' && parts.length!==3)
      return {...meta,openingEvidence:{sourceUrl:ch.sourceUrl || ch.url,scope:'公开节选（位置未标明）',
        segments:[{position:'位置未标明',text:Array.from(source).slice(0,500).join('')}]}};
    const first=parts[0].match(/(?:\s*\S){1,500}/u)?.[0] || '';
    const segments=[{position:'章首',character:1,text:first}];
    const openingOnly=ch.sampleScope==='opening-only';
    if(!openingOnly && (parts.length===3 || source.length>first.length)) {
      if(parts.length===3) {
        segments.push({position:'中段节选',text:Array.from(parts[1]).slice(0,330).join('')},
          {position:'章末节选',text:Array.from(parts[2]).slice(-360).join('')});
      } else {
        const chars=Array.from(source);
        const section=(position,start,end)=>({position,
          character:chars.slice(0,start).filter(c=>/\S/u.test(c)).length+1,text:chars.slice(start,end).join('')});
        const middle=Math.max(Array.from(first).length,Math.floor(chars.length/2)-165);
        const end=Math.max(Array.from(first).length,chars.length-360);
        if(middle<end)segments.push(section('中段节选',middle,Math.min(end,middle+330)));
        if(end<chars.length)segments.push(section('章末节选',end,chars.length));
      }
    }
    return {...meta,openingEvidence:{sourceUrl:ch.sourceUrl || ch.url,scope:openingOnly?'仅章首':
      segments.length===1?'完整短章':'章首、中段或章末节选',segments}};
  });
  return book;
}

function summarizeBookstore(platform,snap) {
  const ids={fanqie:'fanqie-public',qidian:'qidian-public',jinjiang:'jinjiang-monthly',qimao:'qimao-public',shuqi:'shuqi-popularity',zongheng:require('./zongheng-ranking.cjs').ID,faloo:require('./faloo-ranking.cjs').ID};
  const daily=platform==='qidian' && snap?.boardKind==='daily-month-votes';
  const zh=platform==='zongheng';
  const fl=platform==='faloo';
  const subscription=platform==='shuqi' && snap?.boardKind==='subscribe';
  const popularity=platform==='shuqi' && snap?.boardKind==='popularity';
  const checkedEmpty=Array.isArray(snap?.items) && snap.items.length===0 &&
    (daily && snap.status==='no-verified-daily' || zh && require('./zongheng-ranking.cjs').valid(snap) && !snap.stale);
  if(!Object.hasOwn(ids,platform) || !snap?.items?.length && !checkedEmpty)throw Object.assign(Error('该书城本次未返回可核对的榜单。'),{status:503,code:'BOOKSTORE_UNAVAILABLE'});
  const rows=snap.items.slice(0,50).map(b=>({
    id:b.bookId || b.id,title:b.title,author:b.author,rank:platform==='shuqi'||zh||fl?b.rank:b.displayPosition || b.rank,url:b.url,
    value:fl?b.weeklyRewards:zh?b.popularity:popularity?b.popularity:subscription?b.popularity??null:platform==='shuqi'?b.rank:platform==='qimao'?b.heatDisplay:platform==='fanqie'?b.readers:platform==='jinjiang'?b.metrics?.作品积分:daily?b.dailyVotes:b.monthDisplay ?? b.monthlyVotes,
    observedAt:fl?b.metricObservedAt:zh?b.popularityObservedAt:popularity?b.popularityObservedAt:platform==='shuqi'?snap.fetchedAt:b.readerObservedAt || b.voteObservedAt || b.checkedAt || snap.fetchedAt,
    sourceUrl:fl?b.metricSourceUrl:zh?b.popularitySourceUrl:popularity?b.popularitySourceUrl:platform==='shuqi'?b.sourceUrl:b.readerSourceUrl || b.sourceUrl || b.voteSourceUrl || b.memberships?.[0]?.sourceUrl || snap.sourceUrl,
    ...(zh||fl||popularity?{trendLabel:b.trendLabel,trendUnit:b.trendUnit,trendPreview:b.trendPreview}:{}),
    ...(platform==='qimao'?{channelLabel:b.channelLabel,channelRank:b.channelRank,tied:b.tied,sourceName:b.channelLabel+' · 七猫大热榜'}:{}),
    ...(platform==='shuqi'?{sourceRank:b.rank,rankSourceUrl:b.sourceUrl,rankObservedAt:b.rankObservedAt || snap.fetchedAt}:{}),
    ...(subscription||popularity?{metricSourceUrl:b.popularitySourceUrl,metricObservedAt:b.popularityObservedAt,metricState:b.metricState,
      trendMetric:b.trendMetric,trendLabel:b.trendLabel,trendUnit:b.trendUnit,trendGranularity:b.trendGranularity,trendPreview:b.trendPreview}:{}),
    ...(daily && b.captureWindow?{captureWindow:b.captureWindow,observationLabel:observation(b)}:{}),
    ...(platform==='qidian'?{sourceName:qidianSource(b,snap),rankSourceUrl:b.rankUrl,
      ...(!daily?{publishedRank:b.publishedRank ?? b.rank,rankObservedAt:b.rankObservedAt}:{}),
      ...(b.voteMethod==='official-book' && b.rank===1 && Number.isSafeInteger(b.officialLead)?{officialLead:b.officialLead}:{})}:{})
  }));
  return {schema:'reignix.bookstore-board.v1',platform,id:snap.id,boardId:popularity?snap.sourceId:subscription?snap.sourceId:ids[platform],name:snap.sourceName,
    metric:fl?'周打赏':zh?'人气':popularity?'人气值':subscription?'人气值':platform==='shuqi'?require('./shuqi-ranking.cjs').METRIC:platform==='qimao'?'昨日热度':platform==='fanqie'?'在读人数':platform==='jinjiang'?'作品积分':daily?'本日月票':'本月月票',
    asOf:snap.asOf || new Date(Date.parse(snap.fetchedAt)+8*3600000).toISOString().slice(0,10),
    checkedAt:snap.check?.attemptedAt || snap.pageCheckedAt || snap.collectedAt || snap.fetchedAt,
    sourceUrl:snap.sourceUrl,stale:Boolean(snap.stale || snap.error),rows,
    ...(popularity?{scope:'official-popularity',orderedBy:'rank',channel:'all'}:subscription?{scope:'official-subscription',orderedBy:'rank',channel:snap.channel}:platform==='shuqi'?{scope:'official-click',orderedBy:'rank'}:{}),
    ...(platform==='qimao'?{scope:'combined-daily-heat'}:{}),...(daily?{scope:'observed-books'}:{}),
    ...(zh||fl?{scope:zh?'official-new-book':'official-weekly-rewards',orderedBy:'rank'}:{}),
    ...(checkedEmpty?{status:zh?'official-empty':'no-verified-daily'}:{}),
    ...(platform==='qidian' && snap.check?.officialStatus==='limited'?{officialStatus:'limited'}:{})};
}
function qidianSource(b,snap){
  if(b.method==='same-day-difference')return '起点逐书月票余额核算';
  if(b.voteMethod==='official-book')return '起点中文网作品页';
  if(b.method==='mobile-screenshot')return '起点读书月票截图';
  if(b.voteMethod==='mobile-card' || b.method==='mobile-card')return '起点读书月票页';
  if(b.voteMethod==='mobile-detail')return '起点读书作品页';
  if(b.voteSourceUrl?.startsWith('https://www.qidiantu.com/'))return '起点图月票走势';
  if(b.voteSourceUrl?.startsWith('https://www.shuhuangdian.com/'))return '书荒殿月票榜';
  return snap.sourceName;
}
const beijing=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const fmtTime=stamp=>Number.isFinite(Date.parse(stamp))?beijing.format(new Date(stamp)):'未披露';
const windowClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const observation=row=>row.observationLabel || (row.captureWindow?'手机截图 '+windowClock.format(new Date(row.captureWindow.from))+'–'+windowClock.format(new Date(row.captureWindow.to)):fmtTime(row.observedAt));
function compareLeaders(board){
  const rows=board.top || board.rows || [], first=rows.find(b=>b.rank===1), second=rows.find(b=>b.rank===2);
  if(board.platform==='qimao'){
    const [a,b]=rows;
    if(!a || !b)return null;
    return {firstId:a.id,secondId:b.id,gap:null,basis:'published-display',text:'官网显示《'+a.title+'》昨日热度 '+a.value+'，《'+b.title+'》'+b.value+'。'+(a.rank===b.rank?'公开热度同档，并列。':'')};
  }
  if(!first || !second || first.id===second.id)return null;
  if(board.platform==='shuqi')return {firstId:first.id,secondId:second.id,gap:null,basis:'published-rank',
    text:board.scope==='official-subscription'?'官方订阅榜公开了两书的名次，订阅量差额未公开。':'书旗点击榜公开了两书的名次，点击量差额待核。'};
  if(first.captureWindow || second.captureWindow)return {firstId:first.id,secondId:second.id,gap:null,basis:null,
    text:'《'+first.title+'》观测于 '+observation(first)+'，《'+second.title+'》观测于 '+observation(second)+'（北京时间）。两书在同一时刻的票差待核。'};
  const a=Date.parse(first.observedAt),b=Date.parse(second.observedAt);
  const texts=[];
  let firstObserved,secondsApart;
  if(Number.isFinite(a) && Number.isFinite(b)){
    const ms=a-b;
    firstObserved=ms===0?'same':ms>0?'later':'earlier';secondsApart=Math.floor(Math.abs(ms)/1000);
    texts.push('《'+first.title+'》观测于 '+fmtTime(first.observedAt)+'，《'+second.title+'》观测于 '+fmtTime(second.observedAt)+'（北京时间）。');
    if(ms && secondsApart)texts.push('榜首比第二名'+(ms>0?'晚':'早')+'观测 '+(secondsApart>=60?Math.floor(secondsApart/60)+' 分 ':'')+secondsApart%60+' 秒。');
    else if(ms)texts.push('两次观测相差不足一秒，先读到《'+(ms>0?second.title:first.title)+'》。');
  }
  const whole=value=>typeof value==='number' && Number.isSafeInteger(value) && value>=0 || typeof value==='string' && /^\d{1,15}$/.test(value);
  const unit=metricUnit(board.platform);
  let gap=null,basis=null;
  if(board.platform==='qidian' && board.scope!=='observed-books' && first.sourceName==='起点中文网作品页' && Number.isSafeInteger(first.officialLead) && first.officialLead>=0 && whole(first.value) && first.officialLead<=Number(first.value)){
    gap=first.officialLead;basis='published';texts.push('在榜首作品页的同一次观测中，起点显示领先后一名 '+gap.toLocaleString('zh-CN')+' 票。');
  }else if(firstObserved==='same' && first.sourceUrl===second.sourceUrl && first.sourceUrl && whole(first.value) && whole(second.value) && Number(first.value)>=Number(second.value)){
    gap=Number(first.value)-Number(second.value);basis='same-observation';texts.push('这批读数中两书相差 '+gap.toLocaleString('zh-CN')+(unit?' '+unit:'')+'。');
  }else texts.push('两条读数未能核实同一时刻的精确差额。');
  return {firstId:first.id,secondId:second.id,firstObserved,secondsApart,gap,basis,text:texts.join('')};
}

function metricUnit(platform) {
  return {qidian:'票',jinjiang:'分',zongheng:'',faloo:'点',qimao:''}[platform] ?? '人';
}

function bookstoreFacts(boards) {
  return boards.flatMap(board=>board.top.slice(0,3).map(row=>{
    const month = board.platform==='qidian' && board.scope!=='observed-books';
    const subscription=board.scope==='official-subscription';
    const order=subscription?'订阅榜第':board.scope==='observed-books'?'已核作品中第':month?'本月月票第':board.platform==='zongheng'?'新书榜第':board.platform==='faloo'?'周打赏榜第':board.platform==='fanqie'?'在读索引第':board.platform==='qimao'?'昨日热度合排第':board.platform==='shuqi'?'点击榜第':'来源榜第';
    const unit=metricUnit(board.platform);
    const value=row.value==null?'尚无读数':String(row.value)+unit;
    const stamp=observation(row);
    const supplemental=subscription && row.value!=null?' · 作品页人气读数 '+fmtTime(row.metricObservedAt)+'（北京时间） · '+row.metricSourceUrl:'';
    return {id:(subscription?'shuqi-'+board.channel:board.platform)+'-'+row.id,source:(row.sourceName || board.name)+' · 统计日 '+board.asOf+' · 观测 '+stamp+'（北京时间） · '+row.sourceUrl+supplemental,
      text:'《'+row.title+'》 · '+row.author+'，'+order+' '+row.rank+' 名'+(month && row.publishedRank && row.publishedRank!==row.rank?'（来源原榜第 '+row.publishedRank+' 名）':'')+(row.channelLabel?'（'+row.channelLabel+'第 '+row.channelRank+' 名）':'')+(subscription?(row.value==null?'':'，作品页人气值 '+row.value):board.platform==='shuqi'?'':'，'+board.metric+' '+value)+'。',
      check:'下次按相同书号复核《'+row.title+'》的'+(subscription?'本频道订阅榜名次和可查人气值。':board.metric+(board.scope==='observed-books'?'及当次已核作品范围。':board.platform==='shuqi'?'。':'及来源榜名次。'))};
  }));
}

function leaderReport(request,boards,unavailable=[]){
  if(!/(第一名|榜首|前两名|前二名)/.test(request) || !/第二名|领先|票差|差距|前两名/.test(request) ||
      /思路|选题|拆解|故事|写作|建议|走势|走向|预测| JSON|按.*格式|生成|前三|前十|前[3-9]|前\d{2}|所有作品/i.test(request))return null;
  const lines=[];
  for(const board of boards){
    if(board.status==='official-empty'){
      lines.push('**'+board.name+'**　'+fmtTime(board.checkedAt)+'（北京时间）已查，官网本次暂无上榜作品。');
      continue;
    }
    if(board.status==='no-verified-daily'){
      lines.push('**'+board.name+'**　'+fmtTime(board.checkedAt)+'（北京时间）已查，当天可核实日票的作品为 0 部。');
      continue;
    }
    const top=board.top.filter(row=>row.rank===1 || row.rank===2).sort((a,b)=>a.rank-b.rank);
    if(!top.length)continue;
    lines.push('**'+board.name+'**　统计日 '+board.asOf+'，共 '+board.count+' 部。');
    for(const row of top){
      const unit=metricUnit(board.platform);
      const value=row.value==null?'尚无读数':(/^\d+$/.test(String(row.value))?Number(row.value).toLocaleString('zh-CN'):String(row.value))+(unit?' '+unit:'');
      const shown=board.scope==='official-subscription' && row.value!=null?'，作品页人气值 '+Number(row.value).toLocaleString('zh-CN'):board.platform==='shuqi'?'':'，'+board.metric+' '+value;
      lines.push((board.scope==='observed-books'?'已核作品中第 ':'第 ')+row.rank+' 名《'+row.title+'》｜'+row.author+shown+'。观测于 '+observation(row)+'（北京时间）。'
        +(row.sourceUrl?' [数据来源]('+row.sourceUrl+')':''));
    }
    if(board.comparison)lines.push(board.comparison.text.replace(/^.*?（北京时间）。/u,''));
    if(board.officialStatus==='limited')lines.push('本轮起点官网限制访问，票数取自上列观测时刻。');
  }
  const names={fanqie:'番茄',qidian:'起点',jinjiang:'晋江',qimao:'七猫',shuqi:'书旗',zongheng:'纵横',faloo:'飞卢','shuqi-subscribe':'书旗订阅总榜',
    'shuqi-male-subscribe':'书旗男频订阅榜','shuqi-female-subscribe':'书旗女频订阅榜'};
  if(unavailable.length)lines.push('本次尚未取得'+unavailable.map(id=>names[id] || id).join('、')+'的榜单。');
  return lines.join('\n\n').trim() || null;
}

module.exports = { workflows, agentTools, bookForAgent, bookstorePlatforms, bookstoreFacts, compareLeaders, summarizeBookstore, leaderReport };
