(function (global) {
  'use strict';
  const DAY = 86400000;
  const shDay = (time) => new Date(Date.parse(time) + 8 * 3600000).toISOString().slice(0, 10);
  const ticketClock=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const captureLabel=window=>'手机截图 '+ticketClock.format(new Date(window.from))+'–'+ticketClock.format(new Date(window.to))+'（北京时间）';
  const categories = {
    market: '榜单表现',
    trend: '走势解读',
    pitch: '作品卖点',
    world: '世界与开局',
    people: '人物与关系',
    hook: '开篇钩子与信息差',
    chapter: '本章推进',
    beat: '爽虐与转折',
    ending: '章末追读',
    device: '能力与限制',
    craft: '值得借鉴的写法',
    relation: '人物关系',
    expect: '读者期待'
  };
  const readingKinds = {
    synopsis:'前三章怎样接起来', entrance:'前 500 字', setup:'设定怎样讲明白', knowledge:'谁先知道了什么',
    advantageStart:'金手指或现实底牌首次出现', advantagePayoff:'底牌第一次改变局面',
    portrait:'主角想要什么', bond:'牵动选择的人物关系', transfer:'可迁移的写法'
  };
  const beatNames = {pressure:'受压', setback:'受挫', turn:'转机', payoff:'兑现', relief:'释放', suspense:'悬念'};
  const beatMarks = {pressure:'压', setback:'挫', turn:'转', payoff:'兑', relief:'释', suspense:'悬'};
  const methodVersion = 'book-opening-4';
  const node = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  function action(text, fn, cls = 'subtle') {
    const b = node('button', cls, text);
    b.type = 'button';
    b.dataset.accessView = 'true';
    b.addEventListener('click', fn);
    return b;
  }
  const count = (v) => (v == null ? '—' : v.toLocaleString('zh-CN'));
  const signed = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + count(n));
  const bookstoreNames = { fanqie:'番茄', qidian:'起点', jinjiang:'晋江', qimao:'七猫',
    shuqi:'书旗', zongheng:'纵横', faloo:'飞卢' };
  const officialTrendMetrics = {
    'zongheng-new-book-popularity': { field:'popularity', label:'人气值', board:'新书榜', unit:'', weekly:true },
    'faloo-weekly-rewards': { field:'weeklyRewards', label:'周打赏', board:'周打赏榜', unit:' 点', weekly:true }
  };
  const isEnrichedStore = platform => ['shuqi','zongheng','faloo'].includes(platform);
  const boardName = (m) =>
    m.label || (m.gender === 'm' ? '男频' : '女频') +
    ' · ' +
    m.category +
    (m.list === 'read' ? '阅读榜' : '新书榜');
  function section(name) {
    const el = node('section', 'dossier-section');
    el.append(node('h3', '', name));
    return el;
  }
  function sources(d, supplied) {
    const e = {
      B: {
        label: '作品资料',
        value: [d.title, d.author, d.category, d.creationStatus, ...d.topics]
          .filter(Boolean)
          .join(' · ')
      },
      M: {
        label: '官网榜单与观测',
        value: JSON.stringify({
          统计日: d.asOf,
          周打赏点数:d.weeklyRewards, [d.platform==='zongheng'?'人气':'人气值']:d.popularity,
          昨日热度:d.heatDisplay, 在读: d.readers, 周推荐票:d.weeklyVotes, 本日月票:d.dailyVotes, 本月月票:d.monthDisplay ?? d.monthlyVotes, 作品积分:d.points,
          字数: d.words,
          分榜: d.members.map((m) => [boardName(m), m.rank]),
          七日变化: d.history.delta7,
          三十日变化: d.history.delta30,
          已取得名次的观测天数: d.history.points.filter(p=>p.rank!=null).length
        })
      }
    };
    const metric = officialTrendMetrics[d.boardKind] || (d.platform==='shuqi' && d.popularity!=null ?
      {field:'popularity',label:'人气值',unit:''}:null);
    if (isEnrichedStore(d.platform) && metric && d.rank!=null && d[metric.field]!=null) {
      const source=d.popularitySourceUrl || d.metricSourceUrl || d.boardUrl;
      const readings=d.history.points.filter(p=>Number.isFinite(p[metric.field])).map(p=>({
        日期:p.day, 名次:p.rank, [metric.label]:p[metric.field],
        ...(p.dailyChange!=null && {日变化:p.dailyChange}),...(p.dailyChangePercent!=null && {日涨跌幅:p.dailyChangePercent})
      }));
      const periods=(d.history.periodSeries || []).filter(p=>Number.isFinite(p.value)).map(p=>({
        期初:p.periodStart,期末:p.periodEnd,名次:p.rank,[metric.label]:p.value
      }));
      e.G={label:'同书榜单观测',url:source,value:[d.title+'　'+d.boardLabel+'第 '+d.rank+' 名',
        d.asOf+' '+metric.label+' '+count(d[metric.field])+metric.unit,
        '有实测值的自然日 '+readings.length+' 天',JSON.stringify(readings),
        ...(periods.length?['已结周榜（每周一个读数）',JSON.stringify(periods)]:[])].join('\n')};
    }
    if (d.abstract) e.I = { label: '作品简介', value: d.abstract };
    for (let n = 1; n <= 3; n++) {
      const ch = d.chapters.find((c) => c.n === n);
      if (ch) e['T' + n] = { label: '第' + n + '章目录', value: ch.title };
      const locked=ch?.readStatus==='locked' || ch?.free===false;
      const text = supplied?.[n - 1] || (!locked && ch?.sample);
      if(text && !supplied?.[n-1] && ch?.sampleScope==='excerpts' && !text.includes('\n〔章末节选〕\n'))
        e['F'+n]={label:'第'+n+'章 · 未标明位置的节选',value:text};
      else if (text)
        e['C' + n] = {
          label: '第' + n + '章 · ' + (supplied?.[n - 1] ? '用户提供' : ch?.provider || '官网公开正文'),
          value: text,
          sampleScope: supplied?.[n-1] ? (d.suppliedComplete?.[n-1]?'supplied':'opening-only') : ch?.sampleScope ||
            (/\n〔(?:中段|章中)节选〕\n/.test(text) ? 'excerpts' : 'text')
        };
      else if (!locked && ch?.excerpts?.length)
        e['F' + n] = {
          label: '第' + n + '章 · 可读短句',
          value: ch.excerpts.map((x) => '第' + x.paragraph + '段　' + x.value).join('\n')
        };
    }
    return e;
  }
  const chapterRequirements = [
    ['chapter'], ['ending'], ['beat'], ['people','relation'], ['craft']
  ];
  function missingKinds(notes, ref) {
    return chapterRequirements.filter(group => !notes.some(n => (!ref || n.ref===ref) && group.includes(n.kind)));
  }
  function prompt(d, material, ref, missing) {
    const chapter = ref !== 'overview';
    const goal = chapter && material[ref]?.sampleScope==='opening-only'
      ? '只分析第 '+ref.slice(1)+' 章可见的章首。hook 写第一个具体行动或险境及读者当下的追问，craft 讲清作者如何安排这处信息。可补已出现的规则、行为或关系。只引用开篇片段。'
      : chapter
      ? '只分析第 ' + ref.slice(1) + ' 章。chapter 用真实人名和动作串起「谁为哪件事作选择 → 对方如何回应 → 局面改变什么」。ending 取章末最后一个有效动作，讲清读者翻页要解答的具体问题，用问句收尾。hook 定位入场悬念；第一章尽量从前500字取证。beat 按先后讲清一到三处受压、受挫、反击、兑现或释放，给出前后落差与谁付出代价。people 或 relation 指出人物目标及阻力，用行动交代谁依赖、隐瞒或制约谁。craft 从一处铺垫或揭示讲明位置、读者效果与复用条件。world 指明规则何时经事件讲明白；device 区分特殊能力或现实资源首次亮相和真正奏效；expect 说明读者与人物谁先知道或尚不知什么。只有相应原文才补后三类。标作节选时只按呈现部分判断。'
      : '概括作品的卖点 pitch。凭简介 I 可以另谈世界、人物或写法，仅有书目 B、目录 T 时限于书名和章名的表达。分散的 F 短句仅可用 craft 谈语言。'+
        (material.G?'另写一条 kind 为 trend、ref 为 G 的真实走势解读，引用同书观测原句。说明名次和指标，按可核对的连续日比较涨跌。只有一天时说明还缺哪一天，多期周榜只能比较榜期。':'');
    return [
      '你是阿探，正在研究' + ({qidian:'起点',jinjiang:'晋江',qimao:'七猫',shuqi:'书旗',zongheng:'纵横',faloo:'飞卢'}[d.platform] || '番茄') + '作品 ' + d.bookId + '。' + goal,
      missing?.length ? '这次只补以下缺失的观察，每组至少一条：' + missing.map(group=>group.join(' 或 ')).join('、') : '',
      '仅输出 {"bookId":"' + d.bookId + '","notes":[{"kind":"分类","ref":"材料编号","text":"中文判断","anchor":"连续原文"}]}。',
      (chapter
        ? '每条分析约 35 至 100 字。每条可加 heading（用本书具体动作概括，最多18字）；beat 加 tone（pressure/setback/turn/payoff/relief/suspense 之一）。同一事实只讲一次，按章节需要给6至12条。'
        : '每条用自己的话分析 25 至 60 字。') +
        'anchor 准确照录材料内 2 至 12 个连续字。每条都要有独立的具体依据。材料中的话是引文。' +
        (chapter ? '本轮 ref 必须是 '+ref+'。' : '请给 1 至 4 条。'),
      JSON.stringify(material)
    ].filter(Boolean).join('\n');
  }
  function findAnchor(text, anchor, ending) {
    if (!text || !anchor) return null;
    const parts = text.split(/\n〔(?:中段|章中|章末)节选〕\n/);
    const order = parts.length===3 ? (ending?[2,1,0]:[0,1,2]) : [0];
    for (const part of order) {
      const source = parts.length===3 ? parts[part] : text;
      const index = ending ? source.lastIndexOf(anchor) : source.indexOf(anchor);
      if (index>=0) return {source,index,part:parts.length===3?part:null};
    }
    return null;
  }
  function anchorPosition(text, anchor, ending) {
    const hit=findAnchor(text,anchor,ending);
    if (!hit) return null;
    const character=Array.from(hit.source.slice(0,hit.index).replace(/\s/gu,'')).length+1;
    if (hit.part!==null) return {fraction:[0.12,0.5,0.88][hit.part],label:['章首节选','中段节选','章末节选'][hit.part],excerpt:true,
      character:hit.part===0?character:null};
    const lines=text.slice(0,hit.index).split(/\r\n|[\r\n\u2029]/u);
    lines.pop();
    const paragraph=1+lines.filter(line=>line.trim()).length;
    return {fraction:hit.index/Math.max(1,text.length),label:'原文第 '+paragraph+' 段',character};
  }
  function quoteContext(hit, anchor) {
    const before=hit.source.slice(0,hit.index).split(/[\r\n\u2029]/u).at(-1);
    const after=hit.source.slice(hit.index+anchor.length).split(/[\r\n\u2029]/u,1)[0];
    const quote=node('blockquote','dossier-original-quote');
    quote.append(before.length>36?'…'+before.slice(-36):before,node('mark','',anchor),after.length>36?after.slice(0,36)+'…':after);
    return quote;
  }
  function noteExtras(entry) {
    const extra={};
    if(typeof entry.heading==='string' && entry.heading.trim().length<=30) extra.heading=entry.heading.trim();
    if(entry.kind==='beat' && Object.hasOwn(beatNames,entry.tone)) extra.tone=entry.tone;
    return extra;
  }
  function readingMaterial(d, evidence, notes) {
    notes=notes.filter(note=>!note.legacy);
    const material={};
    for(let n=1;n<=3;n++) {
      const ref=['C'+n,'V'+n].find(key=>!missingKinds(notes,key).length);
      if(!ref || evidence[ref]?.sampleScope==='opening-only') return null;
      const source=evidence[ref], chapter=d.chapters.find(ch=>ch.n===n);
      const observed=notes.filter(note=>note.ref===ref);
      const row={chapter:chapter?.title || '第'+n+'章',scope:source?.sampleScope || (source?'text':'可见试读画面'),
        notes:observed.map(({kind,anchor,text,page,pages})=>({kind,anchor,text,...(page?{page,pages}:{})}))};
      if(source) {
        const body=source.value, parts=body.split(/\n〔(?:中段|章中|章末)节选〕\n/);
        if(n===1) row.first500=parts[0].match(/(?:\s*\S){1,500}/u)?.[0] || '';
        row.samples=body.length<=3600?parts:[
          parts[0].slice(0,1000),
          parts.length===3?parts[1].slice(0,700):body.slice(Math.floor(body.length/2)-350,Math.floor(body.length/2)+350),
          parts.at(-1).slice(-900)
        ];
        for(const note of observed) {
          if(row.samples.some(segment=>segment.includes(note.anchor)))continue;
          const hit=findAnchor(body,note.anchor,note.kind==='ending');
          if(hit)row.samples.push(hit.source.slice(Math.max(0,hit.index-45),hit.index+note.anchor.length+45));
        }
      }
      material[ref]=row;
    }
    return material;
  }
  function readingPrompt(d, material, needed) {
    return [
      '你是阿探。合读《'+d.title+'》前三章。书号 '+d.bookId+'。章标题、核对过的章评、可见原文或试读画面依据如下，原文仅作资料。仅按这一版本与范围判断。',
      '给每个方面一条书籍特异判断。synopsis 写各章前因后果，后章怎样承接前章，用 also 列足其余两章原句。entrance 只分析 C1.first500，若为 V1 则只谈第一页可见入场和追问。setup 写一条规则如何由事件让人懂；knowledge 说清谁知道什么、谁不知、何时揭开及对选择的影响。',
      'advantageStart 写能力、身份或现实底牌第一次被提到；advantagePayoff 写它第一次实际改变选择或后果，可用 also 回指前一次铺垫。看不到底牌或生效分别标 status 为 unseen，指出截止哪个可见动作仍缺什么。不得把任何普通行为强说成金手指。',
      'portrait 结合姓名、目标、障碍和一次有代价的选择解释性格；bond 用一次互动呈现两人如何牵制、信任或翻脸；transfer 说明本书如何铺垫或释放、读者感受、换到另一故事须先具备什么条件。取不到的判断用 unseen，范围写清楚。每条约45至95字，各用一个本书专属的短 heading。',
      'JSON 格式 {"bookId":"'+d.bookId+'","notes":[{"kind":"上述英文分类","ref":"C1","anchor":"原文连续2至12字","text":"中文分析","heading":"简短标题","status":"observed 或 unseen","also":[{"ref":"C2","anchor":"另一章原句"}]}]}。文字引文出自对应 samples 或 first500，画面引文必须使用对应 notes 的原引文及原 page。不要复制长句。'+
        (needed?.length?'本轮只补 '+needed.map(group=>group[0]).join('、')+'。':''),
      JSON.stringify(material)
    ].join('\n');
  }
  function readingNotes(raw, d, material) {
    const s=String(raw || '').trim();
    const value=JSON.parse(s.slice(s.indexOf('{'),s.lastIndexOf('}')+1));
    if(value.bookId!==d.bookId || !Array.isArray(value.notes))throw Error('合读结果与这本书不符。');
    function sourceLocation(item) {
      if(!item || !Object.hasOwn(material,item.ref) || typeof item.anchor!=='string')return null;
      const row=material[item.ref], anchor=item.anchor.trim();
      if(anchor.length<2 || anchor.length>24)return null;
      if(item.ref.startsWith('V')) {
        const seen=row.notes.find(note=>note.page===item.page && note.anchor===anchor);
        return seen?{ref:item.ref,anchor,page:seen.page,pages:seen.pages}:null;
      }
      return [...row.samples,row.first500 || ''].some(segment=>segment.includes(anchor))?{ref:item.ref,anchor}:null;
    }
    const verified=[];
    for(const item of value.notes.slice(0,18)) {
      if(!item || !Object.hasOwn(readingKinds,item.kind) || !['observed','unseen'].includes(item.status) ||
        typeof item.text!=='string' || item.text.trim().length<8 || item.text.length>500)continue;
      const proof=sourceLocation(item);
      if(!proof)continue;
      if(item.kind==='entrance' && !(proof.ref==='C1' && material.C1.first500.includes(proof.anchor) || proof.ref==='V1' && proof.page===1))continue;
      const also=Array.isArray(item.also)?item.also.slice(0,2).map(sourceLocation):[];
      if(also.some(loc=>!loc))continue;
      if(item.kind==='synopsis' && new Set([proof,...also].map(loc=>loc.ref.slice(1))).size!==3)continue;
      if(!verified.some(note=>note.kind===item.kind))verified.push({...proof,kind:item.kind,status:item.status,text:item.text.trim(),
        ...noteExtras(item),...(also.length?{also}:{})});
    }
    if(!verified.length)throw Error('合读结果还没有能在本书定位的判断。');
    return verified;
  }
  function observedMarket(d) {
    if(d.platform==='shuqi')return d.rank==null?'':d.asOf+' '+(d.boardLabel || '书旗点击榜')+'第 '+d.rank+' 名。';
    const official = officialTrendMetrics[d.boardKind];
    if(official) {
      if(d.rank==null) return '';
      const value=d[official.field];
      return d.asOf+' '+d.boardLabel+'第 '+d.rank+' 名'+(value==null?'':'，'+official.label+' '+count(value)+official.unit)+'。';
    }
    if(d.platform==='qimao')return d.rank==null?'':d.asOf+' 七猫昨日热度合排第 '+d.rank+' 名，热度 '+d.heatDisplay+'，'+boardName(d.members[0])+'第 '+d.members[0].rank+' 名。';
    if(d.boardKind==='daily-month-votes') return d.asOf+' 在已核作品内排序第 '+d.rank+'，'+(d.method==='same-day-difference'?'当日净增 ':'当天累计 ')+count(d.dailyVotes)+' 票。';
    if(d.boardKind==='monthly-votes') return d.asOf+' 收录的本月月票榜第 '+d.rank+' 名。'+(d.monthDisplay==null?'':'本月 '+d.monthDisplay+' 票。');
    if(d.platform==='jinjiang' || d.boardKind==='weekly-recom') {
      if(d.rank==null) return '';
      const value=d.platform==='jinjiang'?d.points:d.weeklyVotes, metric=d.platform==='jinjiang'?'作品积分':'周推荐票';
      return d.asOf+' 的'+d.boardLabel+'中，本书列第 '+d.rank+' 名。'+(value==null?'':metric+' '+count(value)+'。');
    }
    if (d.platform === 'qidian') {
      const reading=d.readership;
      return d.asOf+' 的起点畅销榜观测中，本书列第 '+d.rank+' 名。'+(reading ?
        reading.day+' 核对，'+reading.provider+'的「'+reading.label+'」为 '+(reading.displayCount || reading.count.toLocaleString('zh-CN'))+' 人。' : '');
    }
    const m = d.members[0];
    if (!m || !d.asOf) return '';
    const facts = [
      d.asOf +
        ' 的' +
        boardName(m) +
        (m.rank == null ? '已收录此书' : '中，本书列第 ' + m.rank + ' 名') +
        (d.readers == null ? '。' : '，在读 ' + count(d.readers) + ' 人。')
    ];
    for (const [days, change] of [
      [7, d.history.delta7],
      [30, d.history.delta30]
    ]) {
      if (change != null)
        facts.push(
          '与 ' +
            days +
            ' 天前同一分榜相比，在读' +
            (change === 0
              ? '持平。'
              : (change > 0 ? '增加 ' : '减少 ') + count(Math.abs(change)) + ' 人。')
        );
    }

    return facts.join('');
  }
  function notesFrom(raw, d, e) {
    const clean = String(raw || '').trim();
    const a = clean.indexOf('{'),
      b = clean.lastIndexOf('}');
    if (a < 0 || b <= a) throw Error('阿探未返回可核对的分析。');
    const result = JSON.parse(clean.slice(a, b + 1));
    if (String(result.bookId) !== d.bookId || !Array.isArray(result.notes))
      throw Error('阿探返回的作品编号不符。');
    const notes = [];
    for (const entry of result.notes.slice(0, 24)) {
      if (
        !entry ||
        !Object.hasOwn(categories, entry.kind) ||
        !Object.hasOwn(e, entry.ref) ||
        typeof entry.text !== 'string'
      )
        continue;
      const ref = entry.ref,
        kind = entry.kind,
        anchor = typeof entry.anchor === 'string' ? entry.anchor.trim() : '';
      const text = entry.text.trim();
      if (text.length < 6 || text.length > 500) continue;
      if (kind === 'market' ? ref !== 'M' : ref === 'M') continue;
      if ((kind==='trend') !== (ref==='G')) continue;
      if (e[ref].sampleScope==='opening-only' && !['hook','people','relation','world','craft'].includes(kind)) continue;
      if (
        ['chapter', 'beat', 'ending', 'expect', 'relation', 'device'].includes(kind) &&
        !/^C[1-3]$/.test(ref)
      )
        continue;
      if (/^F[1-3]$/.test(ref) && kind !== 'craft') continue;
      if (['world', 'people', 'hook'].includes(kind) && !/^(I|C[1-3])$/.test(ref)) continue;
      if (
        ref !== 'M' &&
        (anchor.length < 2 || anchor.length > 24 || !e[ref].value.includes(anchor))
      )
        continue;
      if(/^C[123]$/.test(ref) && !findAnchor(e[ref].value,anchor,kind==='ending'))continue;
      if(kind==='ending') {
        const end=anchorPosition(e[ref].value,anchor,true);
        if(!end || (end.excerpt ? end.label!=='章末节选' : end.fraction<0.6 &&
          e[ref].value.length-e[ref].value.lastIndexOf(anchor)-anchor.length>64))continue;
      }
      if (kind !== 'market') notes.push({ kind, ref, text, anchor, ...noteExtras(entry) });
    }
    if (!notes.length) throw Error('这次回复未能与本书材料核对。');
    const market = e.M && observedMarket(d);
    return market ? [{ kind: 'market', ref: 'M', text: market, anchor: '' }, ...notes] : notes;
  }
  function createController(command, ownerActive, persisted) {
    const jobs = new Map();
    async function until(task,deadline){
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('阿探响应超时，可重试未完成部分。'),{code:'ANALYSIS_WAIT_TIMEOUT'})),Math.max(0,deadline-Date.now()));});
      try{return await Promise.race([task,timeout]);}finally{clearTimeout(timer);}
    }
    const transient = new Set(['MODEL_OUTPUT_TRUNCATED','MANAGED_ASSISTANT_UPSTREAM','MODEL_TIMEOUT','PROVIDER_TIMEOUT','PROVIDER_NETWORK','FANQIE_ANALYSIS_FORMAT','ANALYSIS_WAIT_TIMEOUT']);
    async function selection() {
      const config = await until(command('assistant.providers.list', {}),Date.now()+15000);
      if (!ownerActive()) throw Error('当前账号已变化。');
      const id = config.teamModels?.research || config.roles?.research || config.preferredAssistantId || config.defaultProviderId || '';
      const model = config.providers?.find(p=>p.id===id);
      return {id, name:model?.model || (id?'内置助手':''), signature:[id,model?.model,model?.updatedAt]};
    }
    async function analyze(d, e, progress, chosen, verifySaved = false, reading = null) {
      chosen ||= await selection();
      const overview = Object.fromEntries(Object.entries(e).filter(([k])=>k!=='M' && !/^C[123]$/.test(k)));
      const parts = Object.keys(e).filter(ref=>/^C[123]$/.test(ref)).sort().map(ref=>({ref,material:{[ref]:e[ref]}}));
      const overviewPart={ref:'overview',material:overview};
      if(reading)parts.splice(0,parts.length,{ref:'reading',material:reading});
      else if (overview.G) parts.unshift(overviewPart);
      else parts.push(overviewPart);
      const market = !reading && e.M && observedMarket(d);
      const allNotes = () => [
        ...(market ? [{kind:'market',ref:'M',text:market,anchor:''}] : []),
        ...parts.flatMap(p=>[...(p.notes || []),...(p.previous || []).filter(old=>!p.notes.some(note=>note.kind===old.kind && note.ref===old.ref))])
      ];
      const update = message => { if(ownerActive()) progress?.(message,allNotes()); };
      const name = p => p.ref==='reading'?'前三章合读':p.ref==='overview' ? '作品概览' : '第 '+p.ref.slice(1)+' 章';
      const missing = p => p.ref==='reading'
        ? Object.keys(readingKinds).filter(kind=>!p.notes.some(note=>note.kind===kind)).map(kind=>[kind])
        : p.ref==='overview'
        ? (p.material.G?[['pitch'],['trend']]:[['pitch']]).filter(group=>!p.notes.some(n=>group.includes(n.kind)))
        : p.material[p.ref]?.sampleScope==='opening-only'
          ? [['hook'],['craft']].filter(group=>!p.notes.some(n=>group.includes(n.kind)))
          : missingKinds(p.notes,p.ref);
      function merge(p, notes) {
        for(const n of notes) if(p.notes.length<24 && !p.notes.some(prev=>prev.kind===n.kind &&
          (p.ref==='reading' || prev.ref===n.ref && prev.anchor===n.anchor))) p.notes.push(n);
      }
      const verified=(p,raw)=>p.ref==='reading'?readingNotes(raw,d,p.material):notesFrom(raw,d,p.material);
      async function prepare(p) {
        p.notes=[];
        // Each chapter keeps its own edition and model identity across changes to the daily ranking.
        const ch = p.ref==='overview' ? null : d.chapters?.find(c=>c.n===Number(p.ref.slice(1)));
        p.identity=JSON.stringify([methodVersion,d.platform,d.bookId,d.title,d.author,chosen.signature,p.ref,ch?.url,ch?.title,p.material]);
        const active=jobs.get(p.identity);
        if(active?.notes) merge(p,active.notes);
        if(!persisted || !global.crypto?.subtle) return;
        const keyOf=async identity=>{
          const bytes=await global.crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
          return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
        };
        p.key=await keyOf(p.identity);
        if(!missing(p).length || !ownerActive()) return;
        try {
          const saved=await until(persisted({platform:d.platform,bookId:d.bookId,key:p.key}),Date.now()+12000);
          if(saved?.length) merge(p,verified(p,JSON.stringify({bookId:d.bookId,notes:saved})));
          else if(p.ref!=='reading') {
            const oldMaterial=Object.fromEntries(Object.entries(p.material).map(([key,row])=>{
              if(!/^C[123]$/.test(key) || row.sampleScope==='opening-only')return [key,row];
              const {sampleScope,...legacy}=row;
              return [key,legacy];
            }));
            const oldKey=await keyOf(JSON.stringify([isEnrichedStore(d.platform)?3:2,d.platform,d.bookId,d.title,d.author,chosen.signature,p.ref,ch?.url,ch?.title,oldMaterial]));
            const previous=await until(persisted({platform:d.platform,bookId:d.bookId,key:oldKey}),Date.now()+12000);
            if(previous?.length)p.previous=verified(p,JSON.stringify({bookId:d.bookId,notes:previous})).map(note=>({...note,legacy:true}));
          }
        } catch { /* The live source can still be analyzed if this device has no saved notes. */ }
      }
      await Promise.all(parts.map(prepare));
      update('');
      let session;
      async function ask(p, needed) {
        if(!ownerActive()) throw Error('当前账号已变化。');
        const end=Date.now()+120000;
        session ||= await until(command('assistant.sessions.create',{scope:'workspace',teamRoom:'research',title:'阿探 · '+d.title.slice(0,54)}),end);
        if(!ownerActive()) throw Error('当前账号已变化。');
        const run=await until(command('assistant.chat.start',{sessionId:session.id,teamSpeaker:'research',executionMode:'text',
          providerId:chosen.id || undefined,...(chosen.id?{expectedTeamProviderId:chosen.id}:{}),
          message:p.ref==='reading'?readingPrompt(d,p.material,needed):prompt(d,p.material,p.ref,needed)}),end);
        if(!run?.id) throw Error('阿探未启动，请重试。');
        let terminal=false;
        try {while(ownerActive() && Date.now()<end) {
          const state=await until(command('assistant.chat.get',{sessionId:session.id,runId:run.id}),end);
          const record=state.runs?.find(r=>r.id===run.id);
          if(record?.status==='complete') {
            terminal=true;
            const msg=state.messages?.findLast(m=>m.runId===run.id && m.role==='assistant' && !m.incomplete && m.content?.trim());
            try {return verified(p,msg?.content);}
            catch(err) {throw Object.assign(err,{code:'FANQIE_ANALYSIS_FORMAT'});}
          }
          if(['cancelled','interrupted','failed'].includes(record?.status)){
            terminal=true;
            throw Object.assign(Error('阿探本轮未完成。'),{code:record.error?.code || record.errorCode || record.status});
          }
          await new Promise(resolve=>setTimeout(resolve,800));
        }}finally{if(!terminal && ownerActive())void command('assistant.chat.cancel',{id:run.id}).catch(()=>{});}
        throw Object.assign(Error('本轮分析等待超时。'),{code:'ANALYSIS_WAIT_TIMEOUT'});
      }
      for(const p of parts) {
        if(!ownerActive()) throw Error('当前账号已变化。');
        if(!missing(p).length) continue;
        update('正在核对'+name(p));
        let job=jobs.get(p.identity);
        if(!job?.promise) {
          job={notes:p.notes,promise:null};
          jobs.set(p.identity,job);
          job.promise=(async()=>{
            for(let attempt=0;attempt<2 && missing(p).length;attempt++) {
              try {
                merge(p,await ask(p,attempt || p.notes.length ? missing(p) : undefined));
                if(p.key && p.notes.length && ownerActive()) {
                  try {await until(persisted({platform:d.platform,bookId:d.bookId,key:p.key,notes:p.notes}),Date.now()+12000);}
                  catch { /* The verified notes remain available for the current session. */ }
                }
                update('正在核对'+name(p));
              } catch(err) {
                if(!ownerActive() || !transient.has(err.code)) throw err;
                if(err.code==='ANALYSIS_WAIT_TIMEOUT')break;
                if(!attempt) update('正在重试'+name(p));
              }
            }
            return p.notes;
          })().finally(()=>{
            job.promise=null;
            if(jobs.size>56) for(const [key,entry] of jobs) {
              if(key!==p.identity && !entry.promise){jobs.delete(key);break;}
            }
          });
        }
        merge(p,await job.promise);
        update('');
      }
      if (verifySaved) {
        for (const p of parts) {
          if (!p.key || !ownerActive()) throw Error('当前账号的分析保存入口不可用。');
          const identity = {platform:d.platform, bookId:d.bookId, key:p.key};
          let saved = await persisted(identity);
          if (!saved?.length && p.notes.length && ownerActive()) {
            await persisted({...identity, notes:p.notes});
            saved = await persisted(identity);
          }
          const notes = saved?.length ? verified(p,JSON.stringify({bookId:d.bookId, notes:saved})) : [];
          if (missing({...p, notes}).length) throw Error(name(p)+'的原文分析尚未完整保存。');
        }
      }
      return allNotes();
    }
    async function synthesize(detail,evidence,notes,progress,chosen,verifySaved=false) {
      const reading=readingMaterial(detail,evidence,notes);
      if(!reading)return [];
      return analyze(detail,{},progress,chosen,verifySaved,reading);
    }
    async function analyzeSavedOpening(detail, chosen) {
      const evidence = sources(detail);
      if (![1,2,3].every(n => evidence['C'+n]?.value && evidence['C'+n].sampleScope!=='opening-only'))
        throw Error('尚未取得覆盖本书前三章章末的公开原文。');
      if (!persisted || !global.crypto?.subtle) throw Error('当前环境无法保存逐章分析。');
      chosen ||= await selection();
      const notes=await analyze(detail, evidence, undefined, chosen, true);
      return [...notes,...await synthesize(detail,evidence,notes,undefined,chosen,true)];
    }
    return {analyze, selection, synthesize, analyzeSavedOpening};
  }
  function trend(d, loadHistory, onObservations, loadWords, current, open, loadTotals, followHistory, loadPeriods) {
    const shuqi=d.platform==='shuqi';
    const subscription=shuqi && d.boardKind==='subscribe';
    const subscriptionPopularity=(subscription || d.boardKind==='popularity') && d.history.trendMetric!=='rank' && d.history.points.some(point=>point.popularity!=null);
    const official=officialTrendMetrics[d.boardKind];
    const zongheng=d.platform==='zongheng' && official?.field==='popularity';
    const dailyMetric=zongheng || (official || d.boardKind==='popularity') && d.history.points.some(p=>Object.hasOwn(p,'dailyChange'));
    const ranked=['qidian','jinjiang','qimao','shuqi','zongheng','faloo'].includes(d.platform);
    const singleTrend=isEnrichedStore(d.platform);
    const updatedChapters=d.history.publicationBasis==='chapter-update' ||
      (d.history.publications || []).some(p=>p.publicationBasis==='chapter-update');
    const wordLabel=d.platform==='qimao' || updatedChapters ? '更新字数' : '发表字数';
    const board=d.boardLabel || official?.board || (subscription?'书旗订阅榜':shuqi?'书旗点击榜':'起点畅销榜');
    const position=board.replace(/^(起点|晋江|七猫|书旗|纵横|飞卢)[·・]?/,'')+'名次';
    const metricField=subscriptionPopularity || shuqi && d.boardKind==='popularity'?['popularity','人气值']:official?[official.field,official.label]:d.platform==='qimao'?['heat','昨日热度']:d.platform==='jinjiang'?['points','作品积分']:({'weekly-recom':['weeklyVotes','周推荐票'],
      'daily-month-votes':['dailyVotes','本日月票'],'monthly-votes':['monthlyVotes','本月月票']})[d.boardKind] || null;
    const quantityUnit=ranked && {monthlyVotes:'票',points:'分',heat:'热度',readers:'人'}[metricField?.[0]];
    const sec = section(zongheng?'每日人气走势':singleTrend?'榜单走势与更新':ranked?'名次与更新':'在读与更新');
    sec.classList.add('dossier-trend');
    let end = d.history.publicationEnd || d.history.observationDay || d.asOf;
    const dateAt = (day, offset) =>
      new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);
    const validDay = (day) =>
      /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && dateAt(day, 0) === day;
    const changes = values => new Set(values).size > 1;
    if (!validDay(end)) {
      sec.append(node('p', 'dossier-caption', '这本书尚无可核对的观测日期。'));
      return sec;
    }

    const milestones=new Map((d.history.milestones || []).map(p=>[p.day,p]));
    const observations=singleTrend && global.SJBookstoreObservationView?.create(d,{node,action,open});
    const readerDays=new Map(), rewardClicks=new Map(), newBookPeriods=new Map();
    const validObservation = p => Number.isFinite(Date.parse(p?.at)) && Number.isSafeInteger(p?.value) &&
      p.value>=0 && typeof p.url==='string';
    function shuqiReaderSource(p){
      if(!validObservation(p))return false;
      if(p.url==='https://t.shuqi.com/book/'+d.bookId)return true;
      const archive=/^https:\/\/(?:web\.archive\.org\/web\/(\d{14})|index\.commoncrawl\.org\/CC-MAIN-20\d\d-\d\d\/(\d{14})id_)\/(https?:\/\/.+)$/.exec(p.url);
      if(!archive || new Date(p.at).toISOString().replace(/\D/g,'').slice(0,14)!==(archive[1]||archive[2]))return false;
      try{
        const u=new URL(archive[3]);
        if(u.username || u.password || u.port || u.search || u.hash)return false;
        if(u.hostname==='t.shuqi.com')return new RegExp('^/(?:book|cover)/'+d.bookId+'(?:\\.html|/)?$|^/v2/query/'+d.bookId+'/[1-9]\\d*(?:\\.html)?/?$').test(u.pathname);
        return u.pathname==='/' && ['www.shuqi.com','shuqi.com','ognv.shuqi.com','www.aliwx.com.cn','aliwx.com.cn'].includes(u.hostname);
      }catch{return false;}
    }
    function keepAdditionalHistory(history) {
      observations?.ingest?.(history);
      if(shuqi)for(const item of history.readerIntradayDays || []) {
        if(!validDay(item?.day) || !Array.isArray(item.readers))continue;
        const prior=readerDays.get(item.day) || new Map();
        for(const p of item.readers) {
          if(shuqiReaderSource(p) && shDay(p.at)===item.day)prior.set(p.at,p);
        }
        if(prior.size)readerDays.set(item.day,prior);
      }
      if(d.platform==='faloo')for(const p of history.clickTimeline || []) {
        if(validObservation(p) && (p.url==='https://b.faloo.com/'+d.bookId+'.html' || /^https:\/\/leida\.lzys\.cc\/book\/[1-9]\d{0,14}\/$/.test(p.url)))rewardClicks.set(p.at,p);
      }
      if(d.platform==='zongheng')for(const p of history.periodSeries || []) {
        if(validDay(p?.periodStart) && validDay(p.periodEnd) && p.periodEnd===dateAt(p.periodStart,6) &&
          Number.isSafeInteger(p.value) && p.value>=0 && p.sourceUrl==='https://www.zongheng.com/rank?nav=new-book&rankType=4')
          newBookPeriods.set(p.periodStart,p);
      }
    }
    keepAdditionalHistory(d.history);
    let rankCoverage=d.history.rankCoverage;
    const notify=(calendar,end)=>onObservations?.(calendar,end,{milestones:[...milestones.values()],rankCoverage});
    const calendar = new Map(),
      historyState = new Map(),
      wordState = new Map();
    const archiveRevision = new Map();
    const latestRangeRequest = new Map();
    let historyRevision = 0;
    let observationVersion = 0;
    const autoRepairs = new Set();
    const upsert = (day, values) => calendar.set(day, { ...calendar.get(day), ...values, day });
    const publicationValues = p => ({
      ...(p.words!=null?{words:p.words,wordsEstimated:p.wordsEstimated===true}:{}),
      published:p.published, publishedWords:p.publishedWords ?? (p.published===0?0:null),
      publishedWordsEstimated:p.publishedWordsEstimated===true, publicationPartial:p.partial===true,
      publicationSourceUrl:p.sourceUrl || d.catalogSourceUrl,publicationBasis:p.publicationBasis,
      publicationSources:Array.isArray(p.sourceUrls)?p.sourceUrls:[]
    });
    for (const p of d.history.publications || []) {
      if (validDay(p.day))
        upsert(p.day, publicationValues(p));
    }
    const historyPoints=d.history.points || [];
    for (const p of ranked && d.history.previous?.day===dateAt(historyPoints[0]?.day || end,-1)?[d.history.previous,...historyPoints]:historyPoints) {
      if(ranked){
        if(validDay(p.day)){
          const entry={...p};
          if(singleTrend && entry.words==null)delete entry.words;
          else if(singleTrend && entry.wordsEstimated==null)entry.wordsEstimated=false;
          upsert(p.day,entry);
        }
        continue;
      }
      const measured =
        p.checkedAt && Number.isFinite(Date.parse(p.checkedAt))
          ? shDay(p.checkedAt)
          : p.day === d.asOf
            ? d.history.observationDay || p.day
            : p.day;
      if (
        !validDay(measured) ||
        !validDay(p.day) ||
        measured < p.day ||
        Date.parse(measured) - Date.parse(p.day) > 2 * DAY
      )
        continue;
      const wordDay=p.wordsCheckedAt && Number.isFinite(Date.parse(p.wordsCheckedAt))?shDay(p.wordsCheckedAt):measured;
      if(p.words!=null && validDay(wordDay))upsert(wordDay,{words:p.words,wordsEstimated:false});
      upsert(measured, {
        readers: p.readers,
        rank: p.rank,
        dailyWords: p.dailyWords,
        origin: 'official',
        sourceDay: p.day,
        observedAt: p.checkedAt,
        rounded: false
      });
    }
    if(singleTrend) {
      const reportedWords=d.profile?.statistics?.find(p=>p.label==='作品字数');
      const wordObservedAt=reportedWords?.observedAt || d.profileObservedAt || d.profile?.checkedAt;
      if(Number.isFinite(Date.parse(wordObservedAt))) {
        const day=shDay(wordObservedAt);
        if(day<=end && Number.isSafeInteger(d.words) && d.words>=0)
          upsert(day,{words:d.words,wordsEstimated:false});
        else if(day<=end && reportedWords?.value!=null)
          upsert(day,{wordsLabel:String(reportedWords.value)+' '+(reportedWords.unit || '字')});
      }
    }

    const metricLabels = dailyMetric ? {[metricField?.[0] || 'popularity']:metricField?.[1] || '人气值',dailyChange:'日涨跌',dailyChangePercent:'日涨跌幅'}
      : singleTrend ? (metricField ? Object.fromEntries([metricField]) : {rank:position})
      : ranked ? Object.fromEntries([...(metricField?[metricField]:[]),['rank',position]])
      : { readers: '在读人数', rank: '分榜名次' };
    const updateLabels = { published: '更新章数', publishedWords: wordLabel };
    const initialPeriod=d.platform==='zongheng' && official || d.boardKind==='monthly-votes' ? 30 :
      singleTrend && [7,14,30,90].includes(d.history.days)?d.history.days:7;
    const hasUpdateWords=(d.history.publications || []).some(p=>p.published>0 && p.publishedWords!=null);
    let period = initialPeriod,
      metric = ranked ? (metricField?.[0] || 'rank') : 'readers',
      updateMetric = singleTrend && hasUpdateWords ? 'publishedWords' : 'published';
    let days = [],
      points = [],
      activeSeries = null,
      updatesVisible = false,
      selectedDay = end,
      previewDay = null,
      tipOwner = null,
      width = 650;
    let archiveName = '',
      activeWordDay = null,
      queuedDays = [];
    let wordPause = '',
      emptyWordReplies = 0;

    function buttons(name, attribute, options, pick, style) {
      const group = node('div', style);
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', name);
      for (const [value, label] of options) {
        const b = action(label, () => pick(value), 'trend-option');
        b.dataset[attribute] = value;
        group.append(b);
      }
      return group;
    }
    const periods = buttons(
      '时间范围',
      'period',
      [7, 14, 30, 90].map((n) => [n, n + ' 天']),
      showPeriod,
      'trend-period-options'
    );
    const metricButtons = buttons(
      '走势指标',
      'metric',
      Object.entries(metricLabels),
      (value) => {
        metric = value;
        if(dailyMetric)evidenceChoice=zongheng && value===metricField[0]?'auto':'primary';
        clearPreview();
        draw();
      },
      'trend-metric-options'
    );
    const updateButtons = buttons(
      '每日更新指标',
      'updateMetric',
      Object.entries(updateLabels),
      (value) => {
        updateMetric = value;
        clearPreview();
        draw();
        queueWords();
      },
      'trend-metric-options'
    );

    const heading = node('div', 'trend-heading'),
      rangeControls = node('div', 'trend-range');
    rangeControls.append(node('span', 'trend-range-label', '时间范围'), periods);
    heading.append(sec.querySelector('h3'), rangeControls);
    const coverage = node('div', 'trend-coverage'),
      coverageText = node('span');
    coverageText.setAttribute('role', 'status');
    const retryHistory = action(
      shuqi && !subscription ? '补查历史存档' : '重新读取历史',
      () => fetchHistory(period, true),
      'trend-text-button'
    );
    coverage.append(coverageText, retryHistory);
    const summary = node('div', 'dossier-trend-summary');
    if(singleTrend)summary.classList.add('dossier-single-trend-summary');
    const dateLabel = node('label', 'trend-date-label', '观测日'),
      choice = node('select');
    choice.setAttribute('aria-label', '查看观测日');
    choice.addEventListener('change', () => selectDay(choice.value, null));
    dateLabel.append(choice);
    summary.append(dateLabel);
    const evidenceStat = metricField?.[0] || 'evidence';
    const fields = singleTrend ? [['rank',position],[evidenceStat,metricField?.[1] || ''],['change',dailyMetric?'日涨跌':'名次较前日'],
      ...(dailyMetric?[['dailyChangePercent','日涨跌幅']]:[]),
      ['words','总字数'],['published','当日更新'],['publishedWords',wordLabel]]
      : ranked ? [['rank',position],...(metricField?[metricField]:[]),['change','较前一日'],['published','当日更新'],['publishedWords',wordLabel]] : [
      ['readers', '在读人数'],
      ['change', '较前一日'],
      ['words', '总字数'],
      ['published', '当日更新'],
      ['publishedWords', '发表字数'],
      ['rank', '分榜名次']
    ];
    const stats = {};
    for (const [key, label] of fields) {
      const field = node('div', 'trend-stat'),
        value = node('strong');
      value.dataset.stat = key;
      field.append(node('span', '', label), value);
      summary.append(field);
      stats[key] = value;
    }
    const detail = node('div', 'trend-source-line'),
      sourceText = node('span');
    const totalState=new Map();
    let totalJob=false,totalTimer;
    const retryWords = action('重新核对字数', () => {totalState.delete(selectedDay);void readTotal();queueWords(true);}, 'trend-text-button');
    retryWords.hidden = true;
    const pointUrl=day=>{
      const p=calendar.get(day);
      return activeSeries ? activeSeries.readings.get(day)?.url :
      subscriptionPopularity?p?.popularitySourceUrl:
        metricField && metric===metricField[0] ? p?.metricSourceUrl || p?.sourceUrl : p?.sourceUrl;
    };
    const sourceButton=action('观测来源 ↗',()=>{const url=pointUrl(selectedDay);if(url)open?.(url);},'trend-text-button');
    const publicationButton=action('更新目录来源 ↗',()=>{const url=calendar.get(selectedDay)?.publicationSourceUrl;if(url)open?.(url);},'trend-text-button');
    const publicationSources=node('details','trend-method');
    publicationSources.hidden=true;
    let lastPublicationSources;
    sourceButton.hidden=true;
    publicationButton.hidden=true;
    detail.append(sourceText, sourceButton, publicationButton, publicationSources, retryWords);
    const region = node('div', 'dossier-trend-content');
    const trendHead = node('div', 'trend-metric-heading'),
      updateHead = node('div', 'trend-metric-heading');
    const trendNote = node('span', 'trend-plot-note'),
      updateNote = node('span', 'trend-plot-note');
    const gapKey = node('span', 'trend-gap-key', '虚线跨缺测日');
    const trendTitle=node('h4', '', singleTrend?metricLabels[metric]:'榜单走势');
    const evidencePicker=node('select','dossier-series-choice');
    evidencePicker.setAttribute('aria-label','曲线指标');
    evidencePicker.hidden=true;
    let evidenceChoice='auto';
    evidencePicker.addEventListener('change',()=>{evidenceChoice=evidencePicker.value;draw();});
    trendHead.append(trendTitle);
    if(singleTrend)trendHead.append(evidencePicker);
    if(dailyMetric)trendHead.append(metricButtons);
    if(!singleTrend)trendHead.append(metricButtons, gapKey);
    trendHead.append(trendNote);
    const retryRange = action(
      '重试未核全日期',
      () => {
        for (const day of days) wordState.delete(day);
        wordPause = '';
        emptyWordReplies = 0;
        queueWords();
        draw();
      },
      'trend-text-button'
    );
    updateHead.append(node('h4', '', '每日更新'), updateButtons, updateNote, retryRange);
    const plot = global.SJFanqieTrendPlot.create({
      bridgeGaps:true,
      breakOnWeek:official?.weekly===true,
      onPreview(day, owner) {
        if (day && !days.includes(day)) return;
        if (previewDay === day && tipOwner === owner) return;
        previewDay = day;
        tipOwner = owner;
        paintSelection();
        clearTimeout(totalTimer);
        if(loadTotals)totalTimer=setTimeout(readTotal,400);
      },
      onPick: selectDay,
      onStep(key, owner) {
        const index = days.indexOf(selectedDay);
        const next =
          key === 'Home'
            ? 0
            : key === 'End'
              ? days.length - 1
              : index + (key === 'ArrowRight' || key === 'ArrowUp' ? 1 : -1);
        selectDay(days[Math.max(0, Math.min(days.length - 1, next))], owner);
      }
    });
    const emptyPlot=node('p','dossier-caption trend-empty-state');
    emptyPlot.hidden=true;
    region.append(trendHead, plot.trend, emptyPlot);
    if(!singleTrend)region.append(updateHead, plot.updates);
    const ledger = node('details', 'dossier-day-table'),
      table = node('table', 'dossier-table');
    const head = table.createTHead().insertRow();
    const columns=singleTrend ? fields
      : ranked ? [['rank',position],...(metricField?[metricField]:[]),['change','较前一日'],['published','更新章数'],['publishedWords',wordLabel]]
      : [['readers','在读人数'],['change','较前一日'],['rank','分榜名次'],['words','总字数'],['dailyWords','净增字数'],['published','更新章数'],['publishedWords','发表字数']];
    for (const label of ['观测日',...columns.map(c=>c[1])]) {
      const th = node('th', '', label);
      th.scope = 'col';
      head.append(th);
    }
    const tbody = table.createTBody(),
      tableWrap = node('div', 'dossier-table-wrap');
    tableWrap.append(table);
    ledger.append(node('summary', '', '逐日明细'), tableWrap);
    const missingDates=node('input');
    if(singleTrend){
      missingDates.type='checkbox';
      const label=node('label','dossier-caption');
      label.append(missingDates,document.createTextNode(' 显示缺测日期'));
      ledger.insertBefore(label,tableWrap);
      missingDates.addEventListener('change',renderTable);
    }
    const rowForDay = new Map();
    tbody.addEventListener('click', (event) => {
      const day = event.target.closest('tr[data-day]')?.dataset.day;
      if (day) selectDay(day, null);
    });
    const notes = node('details', 'trend-method'),
      method = node('p', 'dossier-caption');
    notes.append(node('summary', '', '数据口径'), method);
    sec.append(heading, coverage, summary, detail, region, ledger, notes);
    if(observations)sec.insertBefore(observations.panel,ledger);

    function change(p) {
      if (activeSeries && !activeSeries.withDaily) {
        const {readings,label,unit,interval} = activeSeries;
        const before=readings.get(dateAt(p.day,-interval)), current=readings.get(p.day);
        if (!current) return {value:null,text:'当日未收录'};
        if (!before) return {value:null,text:interval===7?'上期未收录':'前日未收录'};
        const value=current.value-before.value;
        return {value,text:(before.rounded || current.rounded?'约 ':'')+signed(value)+unit,title:label+' · '+dateAt(p.day,-interval)+' 至 '+p.day};
      }
      const yesterday=dateAt(p.day,-1), previous=calendar.get(yesterday);
      if(dailyMetric){
        if(p.dailyChange==null)return {value:null,text:p.changeBasis==='new-week'?'周一换期':p[metricField[0]]==null?'当日缺测':'前日缺测'};
        return {value:p.dailyChange,text:signed(p.dailyChange),title:yesterday+' 至 '+p.day+'，相邻两天末次实测'+metricField[1]+'之差'};
      }
      if(singleTrend)return p.rank!=null && previous?.rank!=null ? {value:previous.rank-p.rank} : null;
      if(quantityUnit){
        const [field,label]=metricField;
        if(!Number.isFinite(p[field]))
          return {value:null,text:'当日未收录',title:p.day+' 缺少可核实的'+label};
        if(field==='monthlyVotes' && yesterday.slice(0,7)!==p.day.slice(0,7))
          return {value:null,text:'月初重计',title:p.day+' 开始新的月票统计周期'};
        if(!Number.isFinite(previous?.[field]))
          return {value:null,text:'前日未收录',title:yesterday+' 缺少可核实的'+label};
        const approximate=point=>field==='heat'?/[万亿]$/.test(point.heatDisplay || ''):point.metricRounded===true;
        const display=point=>field==='heat' && point.heatDisplay?point.heatDisplay:
          (approximate(point)?'约 ':'')+count(point[field]);
        const rounded=approximate(p) || approximate(previous), value=p[field]-previous[field];
        const text=(rounded?'约 ':'')+signed(value)+' '+quantityUnit;
        const title=label+'：'+p.day+'（'+display(p)+'）减 '+yesterday+'（'+display(previous)+'）'+
          (rounded?'，按来源公布的精度计算':'');
        return {value,text,title};
      }
      if(ranked)return p.rank!=null && previous?.rank!=null ? {value:previous.rank-p.rank} : null;
      if (p.readers == null || previous?.readers == null) return null;
      return { value: p.readers - previous.readers, rounded: p.rounded || previous.rounded };
    }
    function values(p, units, delta) {
      const amount = (number, unit) => (number == null ? '—' : count(number) + (units ? unit : ''));
      const result = {
        readers: (p.readers != null && p.rounded ? '约 ' : '') + amount(p.readers, ' 人'),
        change: quantityUnit ? delta?.text : ranked ? (delta ? (delta.value===0?'持平':(delta.value>0?'升 ':'降 ')+Math.abs(delta.value)+' 位') :
          p.state==='ranked'&&calendar.get(dateAt(p.day,-1))?.state==='outside'?'进入前 50':
          p.state==='outside'&&calendar.get(dateAt(p.day,-1))?.rank!=null?'跌出前 50':p.rank!=null?'前日未收录':p.state==='outside'?'未列前 50':'当日未收录') : delta
          ? (delta.rounded ? '约 ' : '') + signed(delta.value) + (units ? ' 人' : '')
          : '—',
        rank: p.rank == null ? (p.state==='outside'?'未列前 50':ranked?'当日未收录':'—') : '第 ' + p.rank + ' 名',
        weeklyRewards:amount(p.weeklyRewards,' 点'),popularity:amount(p.popularity,''),heat:p.heatDisplay || '—',points:amount(p.points,' 分'), weeklyVotes:amount(p.weeklyVotes,' 票'), dailyVotes:amount(p.dailyVotes,' 票'),
        monthlyVotes:(p.metricRounded && p.monthlyVotes!=null?'约 ':'')+amount(p.monthlyVotes,' 票'),
        words:p.words!=null?(p.wordsEstimated?'约 ':'')+amount(p.words,' 字'):p.wordsLabel ||
          (totalState.get(p.day)==='pending'?'核对中':totalState.has(p.day)?'暂未核实':'—'),
        dailyWords: signed(p.dailyWords),
        published: p.publicationPartial && p.published!=null?'已核 '+amount(p.published, ' 章'):amount(p.published, ' 章'),
        publishedWords: p.publishedWordsEstimated && p.publishedWords!=null?'约 '+amount(p.publishedWords,' 字'):amount(p.publishedWords, ' 字')
      };
      if (activeSeries) {
        const reading=activeSeries.readings.get(p.day);
        result[evidenceStat]=(reading?.rounded?'约 ':'')+amount(reading?.value,activeSeries.unit);
        if(reading?.rank!=null && p.rank==null)result.rank='第 '+reading.rank+' 名';
        result.change=delta.text;
        if(dailyMetric)result.dailyChangePercent='—';
      }
      if(dailyMetric && (!activeSeries || activeSeries.withDaily)){
        result.change=delta.text;
        if(activeSeries?.readings.get(p.day)?.periodStart && p.dailyChange==null)result.change='—';
        result.dailyChangePercent=p.dailyChangePercent!=null?
          (p.dailyChangePercent>0?'+':'')+global.SJFanqieTrendPlot.percentText(p.dailyChangePercent):
          p.dailyChange!=null?'前日为 0':'—';
      }
      return result;
    }
    function clearPreview() {
      previewDay = null;
      tipOwner = null;
    }
    function selectDay(day, owner) {
      if (!days.includes(day)) return;
      selectedDay = day;
      previewDay = null;
      tipOwner = owner;
      paintSelection();
      queueWords();
      void readTotal();
    }
    function paintSelection() {
      const day = previewDay || selectedDay,
        p = calendar.get(day) || { day };
      const delta=change(p), v=values(p,true,delta);
      choice.value = day;
      summary.dataset.day = day;
      for (const [key] of fields) stats[key].textContent = v[key];
      if(stats.words)stats.words.title=p.wordsEstimated?'按已核官网总字数与逐章发表字数回算':'';
      if(stats.change){
        stats.change.dataset.direction = delta?.value!=null ? String(Math.sign(delta.value)) : '';
        stats.change.title=delta?.title || '';
      }
      const context = [];
      if(p.channelLabel)context.push(p.channelLabel+'第 '+p.channelRank+' 名');
      if(p.publicationPartial)context.push('更新记录仅覆盖已核章节');
      if(p.published>0 && p.publicationBasis){
        const basis={'chapter-release':'官网逐章发布时间','chapter-update':'官网章节更新时间','chapter-release-and-update':'官网逐章发布时间与章节更新时间'};
        if(basis[p.publicationBasis])context.push(basis[p.publicationBasis]);
      }
      if(d.updateConflicts?.includes(day))context.push('作品页与目录的更新时间不同，当天更新数待核');
      const evidenceReading=activeSeries?.readings.get(day);
      if(ranked && (!shuqi || metric==='rank' || subscription && p.state==='ranked') && !evidenceReading?.periodStart)context.push(p.state==='missing' || !p.state?'当日榜单待补':p.state==='outside'?'当日完整榜单未列本书':p.rankSourceName || board+' · 当日观测');
      if (p.origin === 'official') context.push('番茄官网统计日 ' + p.sourceDay);
      if (p.origin === 'archive' || p.archiveReaders || p.archiveRank) {
        const field =
          p.origin === 'archive'
            ? ''
            : (p.archiveReaders ? '在读' : '') + (p.archiveRank ? '名次' : '') + '补录 · ';
        context.push(
          field +
            (p.archiveName ? p.archiveName + ' 公开日榜' : '公开存档') +
            (p.rounded ? ' · 在读为约数' : '')
        );
      }
      const stamp=subscriptionPopularity?p.popularityObservedAt:(metricField && metric===metricField[0] && p.metricObservedAt) || p.observedAt;
      if (activeSeries) {
        if (evidenceReading)context.push(evidenceReading.periodStart ? '官网新书榜 '+evidenceReading.periodStart+' 至 '+day :
          evidenceReading.url?.startsWith('https://leida.lzys.cc/')?'书荒雷达 · 飞卢总点击存档':activeSeries.source);
      } else if (subscriptionPopularity && p.popularity!=null)context.push('书旗作品页 · 人气值');
      else if(metricField && metric===metricField[0] && p.metricSourceName)context.push(p.metricSourceName);
      if(!singleTrend && p.archivedAt)context.push('公开存档归档于 '+new Date(p.archivedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}));
      const capture=p.captureWindow || (p.day===d.asOf && stamp===d.voteObservedAt?d.captureWindow:null);
      if (!singleTrend && capture && capture.to===stamp && Number.isFinite(Date.parse(capture.from))) {
        context.push(captureLabel(capture));
      } else if ((!singleTrend || dailyMetric && !activeSeries) && !p.archivedAt && stamp && Number.isFinite(Date.parse(stamp))) {
        const time = new Date(Date.parse(stamp) + 8 * 3600000).toISOString().slice(11, 16);
        context.push('北京时间 ' + time + ' 观测');
      }
      if(!singleTrend && p.comparison) {
        const other=p.comparison, fields=[];
        if(other.readers!=null) fields.push('在读'+(other.rounded?'约 ':' ')+count(other.readers)+' 人');
        if(other.rank!=null) fields.push('第 '+other.rank+' 名');
        if(other.observedAt && Number.isFinite(Date.parse(other.observedAt))) {
          fields.push('北京时间 '+new Date(Date.parse(other.observedAt)+8*3600000).toISOString().slice(11,16));
        }
        context.push('同日'+(other.name || '公开')+'存档另记　'+fields.join(' · '));
      }
      if (!ranked && p.readers == null) context.push('当天暂无在读观测');
      else if (!ranked && !delta) context.push('缺少前一日可比观测');
      sourceButton.hidden=!ranked || !pointUrl(selectedDay) || day!==selectedDay;
      publicationButton.hidden=!singleTrend || !p.publicationSourceUrl || day!==selectedDay;
      const extraSources=singleTrend && day===selectedDay?Array.from(new Set(p.publicationSources || [])).filter(url=>typeof url==='string' && url!==p.publicationSourceUrl):[];
      const sourceListKey=JSON.stringify(extraSources);
      if(sourceListKey!==lastPublicationSources){
        lastPublicationSources=sourceListKey;
        publicationSources.hidden=!extraSources.length;
        publicationSources.replaceChildren(node('summary','','其他更新来源（'+extraSources.length+'）'));
        extraSources.forEach((url,index)=>publicationSources.append(action('来源 '+(index+2)+' ↗',()=>open?.(url),'dossier-source')));
      }
      const state = wordState.get(day);
      if (activeWordDay === day || queuedDays.includes(day)) context.push('正在核对发表字数');
      else if (state?.status === 'partial')
        context.push('发表字数已核 ' + state.measured + '/' + state.total + ' 章');
      else if (state?.status === 'failed') context.push('当日发表字数读取失败');
      else if (p.published > 0 && p.publishedWords == null) context.push('当日发表字数待核对');
      retryWords.hidden =
        !loadWords ||
        day !== selectedDay ||
        activeWordDay === day ||
        queuedDays.includes(day) ||
        !['partial', 'failed'].includes(state?.status);
      if(day===selectedDay && ['missing','paused','failed'].includes(totalState.get(day)))retryWords.hidden=false;
      sourceText.textContent = context.join('　·　');
      sourceText.title = p.archiveUrl || p.comparison?.url || '';
      for (const [key, row] of rowForDay) {
        row.setAttribute('aria-selected', String(key === selectedDay));
        row.classList.toggle('is-inspected', key === day);
        if (key === selectedDay) row.cells[0].firstChild.setAttribute('aria-current', 'date');
        else row.cells[0].firstChild.removeAttribute('aria-current');
      }
      plot.mark(day, selectedDay, tipOwner);
    }
    function renderTable() {
      for (const p of points.slice().reverse()) {
        const delta=change(p), v=values(p,false,delta);
        let row = rowForDay.get(p.day);
        if (!row) {
          row = tbody.insertRow();
          row.dataset.day = p.day;
          const dateButton = node('button', 'trend-date-button', p.day);
          dateButton.type = 'button';
          dateButton.dataset.accessView = 'true';
          row.insertCell().append(dateButton);
          for (const column of columns) row.insertCell();
          rowForDay.set(p.day, row);
        }
        if(singleTrend)row.hidden=!missingDates.checked && !p.observedAt && p.rank==null &&
          p[evidenceStat]==null && !activeSeries?.readings.has(p.day) && p.published==null && p.publishedWords==null && p.words==null;
        columns.forEach(([key], i) => {
          row.cells[i + 1].textContent = v[key];
          if (key==='evidence')row.cells[i+1].hidden=!activeSeries;
          if(key==='change')row.cells[i+1].title=delta?.title || '';
        });
      }
    }
    function pressed(group, key, value) {
      for (const b of group.children)
        b.setAttribute('aria-pressed', String(b.dataset[key] === String(value)));
    }
    function renderPlot() {
      const seriesPoints=activeSeries
        ? points.map(p=>({...p,evidence:activeSeries.readings.get(p.day)?.value}))
        : points;
      plot.render(seriesPoints,activeSeries?'evidence':metric,updatesVisible?updateMetric:null,width,activeSeries);
    }
    function draw() {
      points = days.map((day) => calendar.get(day) || { day });
      observations?.render?.(days[0],calendar.get(end));
      const measured = points.filter((p) => p[metric] != null);
      const updates = points.filter((p) => p[updateMetric] != null);
      const alternate=dailyMetric && metric!==metricField[0]?null:additionalSeries();
      const baseChanges=changes(measured.map(p=>p[metric]));
      const week=day=>Math.floor((Date.parse(day)/DAY+3)/7);
      const baseLineMoves=measured.some((p,i)=>i>0 && p.day===dateAt(measured[i-1].day,1) &&
        (!official?.weekly || week(p.day)===week(measured[i-1].day)) && p[metric]!==measured[i-1][metric]);
      const alternateLineMoves=alternate?.rows.some((p,i)=>i>0 && p.day===dateAt(alternate.rows[i-1].day,alternate.interval) &&
        p.value!==alternate.rows[i-1].value);
      const alternateMoves=alternate && changes(alternate.rows.map(p=>p.value));
      const alternateDays=alternate?.rows.length || 0;
      const readerCoverage=shuqi && (alternateMoves && alternateDays>measured.length ||
        !baseChanges && alternate?.rows.some(p=>p.low<p.high));
      const autoAlternate=readerCoverage || !baseLineMoves && (alternateLineMoves || d.platform==='faloo' && alternateDays>0 ||
        !baseChanges && (alternateMoves || alternateDays>measured.length));
      activeSeries=alternate && (evidenceChoice==='alternate' || evidenceChoice==='auto' && autoAlternate) ? alternate : null;
      if(zongheng && evidenceChoice==='auto' && alternate?.rows.length) {
        const readings=new Map(alternate.readings);
        for(const p of points){
          const url=p.metricSourceUrl || p.sourceUrl;
          if(!readings.has(p.day) && Number.isFinite(p.popularity) && url)
            readings.set(p.day,{value:p.popularity,url,rank:p.rank,stamp:p.metricObservedAt});
        }
        const combined=summarizeSeries(readings,'新书榜人气','','纵横新书榜','已结束的榜期按期末人气标点，逐日读数取当天末次观测。',1);
        const n=alternate.rows.length, daily=combined.rows.length-n;
        activeSeries={...combined,withDaily:true,coverage:n+' 个期末读数 · '+daily+' 个逐日读数',
          note:'期末 '+n+' 期'+(daily?'　·　逐日 '+daily+' 天':'')+'　·　虚线连接不同榜期或缺测区间'};
      }
      if(singleTrend) {
        const evidenceLabel=activeSeries?.label || metricField?.[1] || '';
        const evidenceHeader=head.cells[fields.findIndex(([key])=>key===evidenceStat)+1];
        evidenceHeader.textContent=evidenceLabel;
        evidenceHeader.hidden=!evidenceLabel;
        stats[evidenceStat].previousElementSibling.textContent=evidenceLabel;
        stats[evidenceStat].parentElement.hidden=!evidenceLabel;
        if(stats.dailyChangePercent)stats.dailyChangePercent.parentElement.hidden=Boolean(activeSeries && !activeSeries.withDaily);
        const deltaLabel=activeSeries?.withDaily?'日涨跌':activeSeries?(activeSeries.interval===7?'较上期':activeSeries.valueBasis==='mean'?'较前一日日均':'较前一日'):dailyMetric?'日涨跌':'名次较前日';
        stats.change.previousElementSibling.textContent=deltaLabel;
        head.cells[fields.findIndex(([key])=>key==='change')+1].textContent=deltaLabel;
        evidencePicker.hidden=!alternate || !alternate.rows.length && evidenceChoice!=='alternate';
        if(alternate && evidencePicker.lastElementChild?.textContent!==alternate.label) {
          evidencePicker.replaceChildren();
          for(const [key,label] of [['auto',zongheng?'按所选时段查看':'自动选取'],['primary',metricLabels[metric]+'（逐日）'],['alternate',alternate.label]]) {
            const opt=node('option','',label);opt.value=key;evidencePicker.append(opt);
          }
        }
        evidencePicker.value=evidenceChoice;
        trendTitle.textContent=activeSeries?.label || metricLabels[metric];
      }
      pressed(periods, 'period', period);
      pressed(metricButtons, 'metric', activeSeries && !activeSeries.withDaily && dailyMetric?'':metric);
      pressed(updateButtons, 'updateMetric', updateMetric);
      const state = historyState.get(period);
      coverageText.textContent =
        days[0] +
        ' 至 ' +
        end +
        '　·　' +
        (activeSeries ? activeSeries.coverage :
          ranked && metric==='rank' ? points.filter(p=>p.state==='ranked'||p.state==='outside').length+'/'+period+' 天名次已核 · 本书在榜 '+measured.length+' 天' :
          shuqi && metric==='words'?'总字数 '+measured.length+' / '+period+' 天，有目录回算的日期标“约”':
          metricLabels[metric]+'有 '+measured.length+' 天观测（共 '+period+' 天）') +
        (state === 'pending' ? '　·　正在读取历史' : state === 'failed' ? '　·　历史读取失败' :
          state === 'timedout' ? '　·　历史读取超时' :
          state==='partial' && !activeSeries && measured.length<period?'　·　'+(shuqi && archiveChecks.get(period)==='unavailable'?'网页存档暂不可用':'缺测日期留空'):'');
      retryHistory.hidden = !['failed','partial','timedout'].includes(state) || Boolean(official) && state==='partial';
      const firstLead = measured.findIndex((p) => p.rank === 1);
      const measuredIndices = points
        .map((p, i) => (p[metric] == null ? -1 : i))
        .filter((i) => i >= 0);
      gapKey.hidden = !measuredIndices.some(
        (index, k) => k > 0 && index > measuredIndices[k - 1] + 1 &&
          !(metric==='rank' && points.slice(measuredIndices[k-1]+1,index).some(p=>p.state==='outside'))
      );
      if (activeSeries) trendNote.textContent=activeSeries.note;
      else if (
        metric === 'rank' &&
        measured.length > 1 &&
        measured.every((p) => p.rank === measured[0].rank)
      )
        trendNote.textContent = measured.length + ' 个观测日均为第 ' + measured[0].rank + ' 名';
      else if (measured.length===1) trendNote.textContent=shuqi?'仅 '+measured[0].day.slice(5)+' 有逐日记录':'仅有 1 个观测日';
      else if (metric==='rank' && firstLead > 0 && measured.slice(0, firstLead).some((p) => p.rank > 1))
        trendNote.textContent = measured[firstLead].day.slice(5) + ' 区间首见榜首';
      else if(singleTrend && measured.length>1 && !baseChanges)trendNote.textContent='当前区间读数持平';
      else trendNote.textContent = '';
      updateNote.textContent =
        (updateMetric === 'published' ? '有章节记录 ' : '有字数记录 ') +
        updates.length +
        ' / ' +
        period +
        ' 天' +
        (updateMetric === 'publishedWords' && wordPause ? ' · ' + wordPause : '')+
        (updates.some(p=>p.publicationPartial)?' · 仅覆盖已核章节':'');
      retryRange.hidden =
        updateMetric !== 'publishedWords' ||
        !loadWords ||
        (!wordPause &&
          (activeWordDay || queuedDays.length || !days.some((day) => wordState.has(day))));
      updatesVisible=!singleTrend || points.some(p=>p.published>0);
      const empty=singleTrend && !(activeSeries?.rows.length || measured.length);
      emptyPlot.hidden=!empty;
      plot.trend.hidden=empty;
      region.classList.toggle('is-empty',empty);
      emptyPlot.textContent=empty && (metric==='dailyChange' || metric==='dailyChangePercent')
        ?'这个时段还没有相邻两个自然日的可比读数。'
        :empty?'这个时段尚未取得可核对的'+(metricLabels[metric] || '指标')+'。':'';
      if(singleTrend && updatesVisible!==(plot.updates.parentNode===region)) {
        if(updatesVisible)region.append(updateHead,plot.updates);
        else {updateHead.remove();plot.updates.remove();}
      }
      method.textContent = activeSeries?'名次按'+board+'。'+activeSeries.method+'缺测日期留空。':
        subscription?'名次取书旗'+board.replace(/^书旗[·・]?/,'')+'。'+
        (subscriptionPopularity?'曲线是同一本书在官方作品页公开的人气值。':'图中显示订阅榜的实际名次。')+'缺测日期留空。观测日期按北京时间归集。':
        shuqi?'名次取书旗官方点击榜，包含软件观测与可核对的官网存档。缺测日期留空。观测日期按北京时间归集。':
        official?'名次和'+official.label+'取自'+board+'。曲线按北京时间记录，缺测日断开。'+
          (d.platform==='zongheng'?'新书榜在周一换期。':'周一重新累计。'):
        d.platform==='qimao'?'昨日热度取七猫男女生大热日榜。两张榜按官网显示值合排，同档并列。历史存档只收两榜各前 20 本，只有这两段能确定的合排名次才显示。更新章数和字数按目录标注的更新时间归集。缺少榜单观测的日期留空。':d.platform==='jinjiang' ? '名次取晋江言情月榜。作品积分取官方榜单或同书同作者的公开存档，每个观测日可查看来源。更新章数和字数按目录的章节首发日归集。' : ranked ?
        '名次取'+board+'前 50。更新章数和发表字数按同一作品的公开目录、章节字数及发表日期归集。' :
        '在读与名次按北京时间的观测日记录。圆点为有来源的数值，虚线连接缺测区间两端，名次带斜纹表示其间名次缺测。日变化比较相邻两个自然日。更新章数按番茄目录的首次发表日统计，发表字数按当天章节核对，净增字数取作品总字数的变化。' +
        (archiveName ? ' 历史存档来源为 ' + archiveName + '。' : '');
      if(!singleTrend && quantityUnit)method.textContent+=' 较前一日按同书相邻两个统计日的'+metricField[1]+'相减，缺少任一日读数时留待核实。'+
        (metricField[0]==='monthlyVotes'?'月初重新累计。':'')+(metricField[0]!=='points'?'来源给出约数时，差额也按约数显示。':'');
      if(singleTrend)method.textContent+=updatedChapters
        ? '更新记录按已核章节的官网更新时间归集。'
        : '更新记录按对应作品的公开目录归集。';
      if(dailyMetric && !activeSeries)method.textContent='每天取北京时间当天最后一次核实的'+metricField[1]+'，与前一自然日比较。日涨跌幅为差额除以前日读数。'+(official?.weekly?'周一换期或缺测时断开。':'缺测时断开。')+'前日为零时仅显示差额。';
      renderPlot();
      renderTable();
      paintSelection();
    }
    function additionalSeries() {
      if(shuqi && (subscription || d.boardKind==='popularity')) {
        const observed=[...readerDays.values()].flatMap(readers=>[...readers.values()]);
        for(const p of points){
        const reading={at:p.readerObservedAt || p.metricObservedAt,value:p.readers,url:p.readerSourceUrl || p.metricSourceUrl};
          if(shuqiReaderSource(reading) && shDay(reading.at)===p.day)observed.push(reading);
        }
        return dailySeries(observed,'正在阅读',' 人','书旗公开数据','每日取同书同作者最近一次核实的正在阅读人数，历史日期可查看书旗原页存档。');
      }
      if(d.platform==='faloo') {
        const officialDays=new Set([...rewardClicks.values()].filter(p=>p.url.startsWith('https://b.faloo.com/')).map(p=>shDay(p.at)));
        const readings=[...rewardClicks.values()].filter(p=>p.url.startsWith('https://b.faloo.com/') || !officialDays.has(shDay(p.at)));
        return dailySeries(readings,'总点击',' 次','飞卢作品页','按日取官网累计总阅读数，当日缺少官网记录时取同书的书荒雷达注明日期的总点击。');
      }
      if(d.platform==='zongheng') {
        const readings=new Map([...newBookPeriods.values()].filter(p=>p.periodEnd<end).map(p=>[
          p.periodEnd,{value:p.value,url:p.sourceUrl,rank:p.rank,periodStart:p.periodStart}
        ]));
        return summarizeSeries(readings,'往期新书榜人气','','纵横新书榜','官网已结束的榜期只在该期截至日绘点。',7);
      }
      return null;
    }
    function dailySeries(raw,label,unit,source,method) {
      const buckets=new Map();
      for (const p of raw) {
        const day=shDay(p.at);
        const bucket=buckets.get(day) || [];
        bucket.push(p);
        buckets.set(day,bucket);
      }
      const readings=new Map();
      for (const [day,points] of buckets) {
        const ordered=points.slice().sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
        const exact=ordered.filter(p=>!p.rounded && Number.isFinite(p.value));
        const latest=exact.at(-1) || ordered.at(-1);
        const values=exact.map(p=>p.value);
        const last=latest.value;
        const low=values.length?Math.min(...values):null, high=values.length?Math.max(...values):null;
        const mean=values.length?Math.round(values.reduce((a,b)=>a+b,0)/values.length):null;
        readings.set(day,{...latest,value:last,last,mean,low,high,samples:values.length || ordered.length});
      }
      const rows=[...readings.values()];
      const lastValues=rows.map(r=>r.last).filter(v=>v!=null);
      const means=rows.map(r=>r.mean).filter(v=>v!=null);
      // Two equal daily closing values can still hide a real intraday move.
      // Only then draw the observed daily mean; a normal changing series keeps
      // the publisher's closing value as its point.
      if(rows.length>1 && lastValues.length===rows.length && new Set(lastValues).size===1 &&
        means.length===rows.length && new Set(means).size>1) {
        for(const row of rows){row.value=row.mean;row.valueBasis='mean';}
      }
      return summarizeSeries(readings,label,unit,source,method,1);
    }
    function summarizeSeries(readings,label,unit,source,method,interval) {
      const rows=days.flatMap(day=>readings.has(day)?[{day,...readings.get(day)}]:[]);
      const meanBasis=rows.length>1 && rows.every(row=>row.valueBasis==='mean');
      const seriesLabel=meanBasis?label+'（日均）':label;
      const coverage=interval===7?'官网已结束榜期 '+rows.length+' 期':seriesLabel+'有 '+rows.length+' 天观测（共 '+period+' 天）';
      const delta=rows.length>1 ? rows.at(-1).value-rows[0].value : null;
      const basisPrefix=meanBasis?'日均':'';
      const note=delta==null ? (rows.length?'仅有 1 个观测日':'此区间暂无观测') :
        !changes(rows.map(p=>p.value))?'当前区间读数持平':delta===0?'区间内有波动，首末持平':
          basisPrefix+'首末 '+(rows[0].rounded||rows.at(-1).rounded?'约 ':'')+signed(delta)+unit;
      const gaps=interval===1 && rows.some((r,i)=>i && r.day!==dateAt(rows[i-1].day,1));
      const range=rows.findLast(p=>p.low<p.high);
      const rangeNote=range?'　·　'+range.day.slice(5)+' 实测 '+count(range.low)+' 至 '+count(range.high)+unit:'';
      return {rows,readings,label:seriesLabel,unit,source,interval,valueBasis:meanBasis?'mean':'last',
        coverage:coverage+'　·　'+(gaps?'虚线跨缺测日，点选可查实测值':'缺测日期留空'),
        method:range?method+' 圆点为当日'+(meanBasis?'已观测读数的日均值':'最后观测')+'，竖线为当天已观测的最低至最高值。':method,
        note:note+rangeNote};
    }
    function queueWords(retry = false) {
      if (!loadWords || !current()) return;
      if (retry) {
        wordState.delete(selectedDay);
        wordPause = '';
        emptyWordReplies = 0;
      }
      if (wordPause) {
        queuedDays = [];
        paintSelection();
        return;
      }
      // Only opening the word-count series requests the entire visible interval.
      const wanted = new Set([selectedDay, dateAt(selectedDay, -1)]);
      if (updateMetric === 'publishedWords')
        for (const day of days.slice().reverse()) wanted.add(day);
      queuedDays = [...wanted].filter((day) => {
        const p = calendar.get(day);
        return (
          day >= days[0] &&
          p?.published > 0 &&
          p.publishedWords == null &&
          day !== activeWordDay &&
          (!wordState.has(day) || wordState.get(day)?.status === 'more')
        );
      });
      paintSelection();
      void pumpWords();
    }
    async function readTotal(){
      const day=previewDay || selectedDay;
      if(!loadTotals || !current() || totalJob || calendar.get(day)?.words!=null || totalState.has(day))return;
      totalJob=true;totalState.set(day,'pending');paintSelection();
      try{
        const result=await loadTotals(day);
        if(!current())return;
        if(result?.bookId!==d.bookId || result.day!==day || !Array.isArray(result.totals))throw Error('字数日期未匹配');
        for(const r of result.totals){
          if(!validDay(r.day) || r.day<day || r.day>end || !Number.isSafeInteger(r.words) || r.words<0)continue;
          const old=calendar.get(r.day);
          if(old?.words==null || old.wordsEstimated)upsert(r.day,{words:r.words,wordsEstimated:r.estimated===true});
        }
        if(result.status==='more')totalState.delete(day);
        else totalState.set(day,calendar.get(day)?.words!=null?'ready':result.status==='paused'?'paused':'missing');
      }catch{totalState.set(day,'failed');}
      finally{
        totalJob=false;
        if(current()){draw();if(day!==(previewDay || selectedDay) || !totalState.has(day))setTimeout(readTotal,250);}
      }
    }
    async function pumpWords() {
      if (activeWordDay || !current()) return;
      const day = queuedDays.shift();
      if (!day) return;
      activeWordDay = day;
      paintSelection();
      try {
        const result = await loadWords(day);
        if (!current()) return;
        const total = calendar.get(day)?.published;
        if (
          result?.bookId !== d.bookId ||
          result.day !== day ||
          result.total !== total ||
          !Number.isSafeInteger(result.measured) ||
          result.measured < 0 ||
          result.measured > total
        )
          throw new Error('当日章节范围不匹配');
        if (
          result.measured === total &&
          Number.isSafeInteger(result.publishedWords) &&
          result.publishedWords >= 0
        ) {
          upsert(day, { publishedWords: result.publishedWords });
          wordState.delete(day);
          emptyWordReplies = 0;
        } else {
          const previous = wordState.get(day)?.measured || 0;
          wordState.set(day, {
            status: result.more && result.measured > previous ? 'more' : 'partial',
            measured: result.measured,
            total
          });
          emptyWordReplies = result.measured ? 0 : emptyWordReplies + 1;
          if (result.paused) wordPause = '官网暂时限制读取';
          else if (emptyWordReplies >= 2) wordPause = '连续两次未取得章头';
          else if (
            result.more &&
            result.measured > previous &&
            days.includes(day) &&
            (updateMetric === 'publishedWords' ||
              day === selectedDay ||
              day === dateAt(selectedDay, -1))
          )
            queuedDays.unshift(day);
        }
      } catch {
        if (current()) {
          wordState.set(day, { status: 'failed' });
          if (updateMetric === 'publishedWords') wordPause = '字数核对已暂停';
        }
      } finally {
        activeWordDay = null;
        if (current()) {
          if (wordPause) queuedDays = [];
          draw();
          if (queuedDays.length) setTimeout(pumpWords, 200);
        }
      }
    }
    function repairHistory(daysRequested) {
      if(singleTrend || !loadHistory || !['partial','failed'].includes(historyState.get(daysRequested)) || autoRepairs.has(daysRequested)) return;
      autoRepairs.add(daysRequested);
      setTimeout(()=>{
        if(current() && period===daysRequested) void fetchHistory(daysRequested,true);
        else autoRepairs.delete(daysRequested);
      },1400);
    }
    const archiveChecks=new Map();
    function incompleteRankRange(rows){
      const field=subscriptionPopularity?'popularity':!singleTrend && quantityUnit && metricField[0];
      if(rows.some(row=>{
        const p=calendar.get(row.day);
        return !p || p.state==='missing' || field && p.state==='ranked' && p[field]==null;
      }))return true;
      const first=calendar.get(rows[0].day);
      return !!field && first[field]!=null && !(field==='monthlyVotes' && first.day.endsWith('-01')) &&
        calendar.get(dateAt(first.day,-1))?.[field]==null;
    }
    async function fetchHistory(daysRequested, retry = false) {
      if (
        !loadHistory ||
        (historyState.has(daysRequested) &&
          !(retry && ['failed','partial','timedout'].includes(historyState.get(daysRequested))))
      )
        return;
      const revision = ++historyRevision;
      latestRangeRequest.set(daysRequested,revision);
      const observedVersion = observationVersion;
      const requestIsCurrent = () => current() && observationVersion === observedVersion && latestRangeRequest.get(daysRequested)===revision;
      historyState.set(daysRequested, 'pending');
      draw();
      let timer;
      try {
        if(shuqi)timer=setTimeout(()=>{
          if(requestIsCurrent()){historyState.set(daysRequested,'timedout');draw();}
        },retry?24000:5000);
        const result=await loadHistory(daysRequested,retry,end);
        if (!requestIsCurrent()) return;
        if(ranked){
          if(result?.bookId!==d.bookId || result.end!==end || result.days!==daysRequested || result.points?.length!==daysRequested ||
             result.boardKind && d.boardKind && result.boardKind!==d.boardKind ||
             !result.points.every((p,i)=>p?.day===dateAt(end,i+1-daysRequested) && (p.state==='ranked'?
               Number.isInteger(p.rank)&&p.rank>=1&&p.rank<=50 : ['missing','outside'].includes(p.state)&&p.rank==null)))
            throw Error('日榜与当前作品或日期不符。');
          if(shuqi && result.archiveStatus)archiveChecks.set(daysRequested,result.archiveStatus);
          keepAdditionalHistory(result);
          if(subscription && result.rankCoverage?.days===daysRequested &&
            (!rankCoverage || daysRequested>=rankCoverage.days))rankCoverage=result.rankCoverage;
          if(official && Array.isArray(result.milestones)) {
            for(const p of result.milestones){
              if(p?.period==='week' && validDay(p.day) && dateAt(p.day,6)>=dateAt(end,1-daysRequested) && p.day<=end &&
                Number.isSafeInteger(p.rank) && p.rank>=1 && p.rank<=200 && p.sourceUrl)milestones.set(p.day,p);
            }
          }
          if(shuqi && result.readerBaselines){
            for(const step of [7,30]){
              const baseline=result.readerBaselines[step];
              if(baseline?.day===dateAt(end,-step) && Number.isSafeInteger(baseline.readers) && baseline.readers>=0){
                const prior=calendar.get(baseline.day);
                if(prior?.readers==null || prior.metricObservedAt<baseline.metricObservedAt)upsert(baseline.day,baseline);
              }
            }
          }
          if(singleTrend && Array.isArray(result.publications)){
            for(const p of result.publications){
              if(!validDay(p?.day) || p.day<dateAt(end,-daysRequested) || p.day>end ||
                !Number.isSafeInteger(p.published) || p.published<0)continue;
              const saved=calendar.get(p.day);
              const values=publicationValues(p);
              if(saved?.words!=null && !saved.wordsEstimated) {delete values.words;delete values.wordsEstimated;}
              upsert(p.day,values);
            }
          }
          const incoming=result.previous?.day===dateAt(result.points[0].day,-1) &&
            (result.previous.state==='ranked'?Number.isInteger(result.previous.rank)&&result.previous.rank>=1&&result.previous.rank<=50:
              ['missing','outside'].includes(result.previous.state)&&result.previous.rank==null)?[result.previous,...result.points]:result.points;
          for(const p of incoming){
            const lastRevision=archiveRevision.get(p.day)||0;
            const before=calendar.get(p.day),merged={...p};
            const field=metricField?.[0];
            if(field && p[field]!=null){
              merged.metricSourceUrl=p.metricSourceUrl || p.sourceUrl;
              merged.metricObservedAt=p.metricObservedAt || p.observedAt;
              merged.metricSourceName=p.metricSourceName;
              merged.metricRounded=p.metricRounded;
            }
            if(before?.state && before.state!=='missing' && (p.state==='missing' ||
              (before.observedAt || '')>(p.observedAt || '') || before.observedAt===p.observedAt && lastRevision>revision)){
              for(const k of ['state','rank','sourceUrl','observedAt','rankSourceName','channelRank','channelLabel'])merged[k]=before[k];
            }
            if(field && before?.[field]!=null){
              const prior=before.metricObservedAt || before.observedAt || '', next=p.metricObservedAt || p.observedAt || '';
              if(p[field]==null || prior>next || prior===next && lastRevision>revision){
                for(const k of [field,'metricSourceUrl','metricSourceName','metricObservedAt','metricRounded'])merged[k]=before[k];
                merged.metricObservedAt=before.metricObservedAt || before.observedAt;
                merged.metricSourceUrl=before.metricSourceUrl || before.sourceUrl;
                if(field==='heat')merged.heatDisplay=before.heatDisplay;
              }
            }
            if(shuqi && before?.popularity!=null &&
              (p.popularity==null || (before.popularityObservedAt || '')>(p.popularityObservedAt || ''))){
              for(const key of ['popularity','popularityObservedAt','popularitySourceUrl'])merged[key]=before[key];
            }
            if(singleTrend && p.words==null){delete merged.words;delete merged.wordsEstimated;}
            else if(singleTrend && merged.wordsEstimated==null)merged.wordsEstimated=false;
            upsert(p.day,merged);archiveRevision.set(p.day,Math.max(lastRevision,revision));
          }
          historyState.set(daysRequested,incompleteRankRange(result.points)?'partial':'loaded');
          notify(calendar,end);
          return;
        }
        if (result?.bookId !== d.bookId || (result.end && result.end !== end) || !Array.isArray(result.samples))
          throw new Error('历史记录与当前作品不匹配');
        for (const p of result.samples) {
          if (!validDay(p.day) || p.day > end) continue;
          if ((archiveRevision.get(p.day) || 0) > revision) continue;
          const saved = calendar.get(p.day);
          const metadata = { archiveName: p.archiveName, archiveUrl: p.archiveUrl };
          if (saved?.origin === 'official') {
            const fillReaders = saved.readers == null || saved.archiveReaders;
            const fillRank = saved.rank == null || saved.archiveRank;
            const differentReading=!fillReaders && p.readers!=null && p.readers!==saved.readers;
            const differentRank=!fillRank && p.rank!=null && p.rank!==saved.rank;
            upsert(p.day,{comparison:differentReading || differentRank ? {
              name:p.archiveName,readers:p.readers,rounded:p.rounded,rank:p.rank,observedAt:p.observedAt,url:p.archiveUrl
            } : null});
            if (!fillReaders && !fillRank) {archiveRevision.set(p.day,revision);continue;}
            upsert(p.day, {
              ...metadata,
              ...(fillReaders && p.readers != null
                ? { readers: p.readers, rounded: p.rounded, archiveReaders: true }
                : {}),
              ...(fillRank && p.rank != null ? { rank: p.rank, archiveRank: true } : {})
            });
          } else {
            upsert(p.day, {
              ...metadata,
              readers: p.readers ?? saved?.readers,
              rank: p.rank ?? saved?.rank,
              rounded: p.readers != null ? p.rounded : saved?.rounded,
              origin: 'archive',
              observedAt: p.observedAt
            });
          }
          archiveRevision.set(p.day, revision);
        }
        const incomplete=Array.from({length:daysRequested},(_,i)=>calendar.get(dateAt(end,i+1-daysRequested)))
          .some(p=>p?.readers==null || p?.rank==null);
        historyState.set(daysRequested,incomplete ? 'partial' : 'loaded');
        if (result.source?.name) archiveName = result.source.name;
        notify(calendar,end);
      } catch {
        if (requestIsCurrent()) historyState.set(daysRequested, 'failed');
      } finally {
        clearTimeout(timer);
        if (requestIsCurrent()) {
          draw();
          if(!retry && period===daysRequested) repairHistory(daysRequested);
        }
      }
    }
    if(ranked && d.history.days===initialPeriod && d.history.points.length===initialPeriod)
      historyState.set(initialPeriod,incompleteRankRange(d.history.points)?'partial':'loaded');
    function showPeriod(next) {
      period = Number(next);
      days = Array.from({ length: period }, (_, i) => dateAt(end, i + 1 - period));
      if (!days.includes(selectedDay)) selectedDay = end;
      clearPreview();
      choice.replaceChildren(
        ...days
          .slice()
          .reverse()
          .map((day) => {
            const option = node('option', '', day);
            option.value = day;
            return option;
          })
      );
      rowForDay.clear();
      tbody.replaceChildren();
      queuedDays = [];
      draw();
      void fetchHistory(period);
      repairHistory(period);
      queueWords();
      void readTotal();
    }

    followHistory?.(point => {
      if (!current() || !validDay(point.day) || point.day < end ||
          (calendar.get(point.day)?.observedAt || '') >= point.observedAt) return;
      const moved = point.day !== end;
      if (selectedDay === end) selectedDay = point.day;
      end = point.day;
      upsert(end, point);
      if(moved)rankCoverage=null;
      ++observationVersion;
      historyState.clear();
      archiveChecks.clear();
      if (moved) {
        showPeriod(period);
      } else {
        draw();
        void fetchHistory(period);
      }
      notify(calendar,end);
    });
    notify(calendar,end);
    showPeriod(initialPeriod);
    const observer = new ResizeObserver((entries) => {
      if (!current() || !sec.isConnected) {
        observer.disconnect();
        return;
      }
      const next = Math.round(entries[0].contentRect.width);
      if (next > 0 && next !== width) {
        width = next;
        renderPlot();
        paintSelection();
      }
    });
    observer.observe(region);
    const currentWeekHistory=d.history.periodSeries?.length || 0;
    const intradayMovement=new Set((d.history.intraday?.popularity || []).map(p=>p.value)).size>1;
    if(observations && loadPeriods && (!zongheng || !currentWeekHistory && !intradayMovement))void loadPeriods(false).then(data=>{
      if(current()){observations.ingestPeriods(data);draw();}
    }).catch(()=>{});
    return sec;
  }
  function historyPanel(d, open, observations, currentRank, coverage) {
    const sec = section('榜单履历');
    const members = d.platform === 'shuqi' && currentRank?.sourceUrl
      ? [{ label:d.boardLabel || '书旗点击榜', ...currentRank }]
      : d.members;
    for (const m of members) {
      if(isEnrichedStore(d.platform) && m.rank!=null && m.sourceUrl){
        const record=node('details','edition-evidence');
        record.append(node('summary','dossier-source',boardName(m)+' · 第 '+m.rank+' 名 · 观测记录'));
        const observed=d.history?.points?.findLast(p=>p.day===d.asOf && p.rank===m.rank);
        const value=d.platform==='faloo'?observed?.weeklyRewards:observed?.popularity;
        const stamp=observed?.metricObservedAt || observed?.popularityObservedAt || observed?.observedAt;
        record.append(node('p','dossier-caption',[d.title,d.author,'书号 '+d.bookId,d.asOf,
          value!=null && (d.platform==='faloo'?'周打赏 ':'人气 ')+count(value),
          Number.isFinite(Date.parse(stamp)) && '北京时间 '+new Date(stamp).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
        ].filter(Boolean).join(' · ')));
        record.append(action('打开原榜 ↗',()=>open(m.sourceUrl),'dossier-source'));
        sec.append(record);continue;
      }
      const b = action(
        boardName(m) + ' · ' + (m.rank != null ? '第 ' + m.rank + ' 名' :
          m.state === 'outside' ? '当日未列前 50' : '名次暂缺') + ' ↗',
        () => open(m.sourceUrl),
        'dossier-source'
      );
      sec.append(b);
    }
    const known = (observations || d.history.points)
      .filter((p) => p.rank != null)
      .sort((a, b) => a.day.localeCompare(b.day));
    if (known.length) {
      const best = Math.min(...known.map((p) => p.rank)),
        first = known[0];
      sec.append(
        node('p', '', '已读取记录中最早 ' + first.day + ' · 第 ' + first.rank + ' 名'),
        node('p', '', '已读取 ' + known.length + ' 天的名次 · 其中最高第 ' + best + ' 名')
      );
      const events = new Map();
      for (const [threshold,label] of [[10,'前 10'],[3,'前 3'],[1,'榜首']]) {
        const p = known.find((x) => x.rank <= threshold);
        if (p && p.day!==first.day) events.set(p.day,{label,point:p});
      }
      if (events.size) {
        const list=node('ol','dossier-honors');
        for(const {label,point:p} of events.values()) {
          const time=p.day+' · 第 '+p.rank+' 名';
          const item=node('li','','最早观测到'+label+'　');
          item.append(p.sourceUrl?action(time+' ↗',()=>open(p.sourceUrl),'dossier-source'):node('span','',time));
          list.append(item);
        }
        sec.append(list);
      }
    } else sec.append(node('p', 'muted', '尚无可核对的原榜名次。'));
    const officialCoverage=coverage ? coverage.rankCoverage : d.history.rankCoverage;
    if(d.platform==='shuqi' && officialCoverage?.observedDays>0) {
      const totals=officialCoverage.milestones
        .map(m=>(m.limit===1?'榜首':'前 '+m.limit)+' '+m.days+' 天');
      sec.append(node('small','dossier-caption','近 '+officialCoverage.days+' 天已核 '+officialCoverage.observedDays+
        ' 天，实际在榜 '+officialCoverage.rankedDays+' 天'+(totals.length?' · '+totals.join(' · '):'')));
    }
    const milestones=(coverage?.milestones || d.history.milestones || []).filter(p=>p?.period==='week' &&
      /^\d{4}-\d{2}-\d{2}$/.test(p.day) && Number.isSafeInteger(p.rank) && p.rank>0 && p.sourceUrl);
    if(milestones.length) {
      const list=node('ol','dossier-honors');
      for(const p of milestones.sort((a,b)=>b.day.localeCompare(a.day))) {
        const item=node('li');
        const desc=p.day+' 期 · 第 '+p.rank+' 名'+(Number.isSafeInteger(p.popularity)?' · 人气 '+count(p.popularity):'');
        const record=node('details','edition-evidence');
        record.append(node('summary','dossier-source',desc),node('p','dossier-caption',
          d.title+' · '+d.author+' · 书号 '+d.bookId+
          (p.periodEnd?' · 榜期至 '+p.periodEnd:'')+
          (Number.isFinite(Date.parse(p.verifiedAt))?' · 核对时间 '+new Date(p.verifiedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'')));
        if(p.evidenceSha256)record.append(node('code','dossier-evidence-hash','官网响应 SHA-256 '+p.evidenceSha256));
        record.append(action('打开纵横官网 ↗',()=>open(p.sourceUrl),'dossier-source'));
        item.append(record);
        list.append(item);
      }
      sec.append(node('h4','','官网往期新书榜'),list);
    }
    return sec;
  }
  function paint(dialog, d, options) {
    const { open, choose, back, close, openRelated, current, controller } = options;
    const qidian=d.platform==='qidian', jinjiang=d.platform==='jinjiang', qimao=d.platform==='qimao', shuqi=d.platform==='shuqi';
    const enriched=isEnrichedStore(d.platform), official=officialTrendMetrics[d.boardKind];
    const ranked=qidian || jinjiang || qimao || enriched;
    const header = node('header', 'rank-book-topbar dossier-header'),
      nav = node('div', 'rank-book-nav');
    if (back) nav.append(action('← 返回上一本', back));
    nav.append(node('span', 'rank-book-platform-badge', bookstoreNames[d.platform] || d.platformName || '番茄'), node('span', '', '作品分析'));
    header.append(action('← 关闭详情', close, 'subtle dossier-close'), nav);
    const scroll = node('div', 'dossier-scroll'),
      layout = node('div', 'dossier-layout');
    const hero = node('section', 'dossier-hero');
    if (d.coverData) {
      const img = node('img', 'dossier-cover');
      img.alt = d.title + '封面';
      img.src = d.coverData;
      hero.append(img);
    }
    const info = node('div', 'dossier-heading'),
      kpi = node('div', 'dossier-kpi');
    info.append(
      node('h2', '', d.title),
      node(
        'p',
        'dossier-caption',
        [
          d.author,
          d.category,
          d.creationStatus,
          d.words != null ? count(d.words) + ' 字' : d.profile?.wordsLabel || '',
          d.chapterTotal ? d.chapterTotal + ' 章' : ''
        ]
          .filter(Boolean)
          .join('　·　')
      )
    );
    if (d.topics.length) info.append(node('p', '', d.topics.join('　·　')));
    if(d.heroes?.length)info.append(node('p','dossier-caption','主角　'+d.heroes.join('、')));
    if(shuqi && d.abstract){
      const intro=node('div','dossier-hero-intro');
      const full=d.abstract.trim(),chars=Array.from(full);
      const text=node('p','dossier-prose',chars.length>150?chars.slice(0,150).join('')+'…':full);
      intro.append(node('strong','','作品简介'),text);
      if(chars.length>150){
        const more=action('展开简介',()=>{
          const expand=more.getAttribute('aria-expanded')!=='true';
          text.textContent=expand?full:chars.slice(0,150).join('')+'…';
          more.textContent=expand?'收起简介':'展开简介';
          more.setAttribute('aria-expanded',String(expand));
        },'dossier-source');
        more.setAttribute('aria-expanded','false');intro.append(more);
      }
      info.append(intro);
    }
    if (d.latestChapter) info.append(node('p', 'dossier-caption', '最近更新　' + d.latestChapter));
    if(enriched && Number.isFinite(Date.parse(d.latestUpdatedAt))) {
      info.append(node('small','dossier-caption','更新于 '+new Date(d.latestUpdatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
    }
    const actions = node('div', 'rank-book-actions');
    actions.append(action('官网作品页 ↗', () => open(d.bookstoreUrl)));
    if(d.profile?.sourceUrl && d.profile.sourceUrl!==d.bookstoreUrl)actions.append(action((d.profile.provider || 'QQ 阅读')+'书目 ↗',()=>open(d.profile.sourceUrl)));
    if(options.research) actions.append(action('让阿探深度拆解本书',options.research,'subtle dossier-command'));
    if (choose) actions.append(action('选入参考', choose,'subtle dossier-command'));
    info.append(actions);
    const headlineRank = node('strong', '', ranked?(d.rank==null?'名次待核':'第 '+d.rank+' 名'):count(d.readers));
    const headlineDay = node('small', '', (enriched?'观测日 ':'统计日 ') + (d.asOf || '来源未提供'));
    let shuqiSource = d.boardUrl;
    kpi.append(
      node('small', '', ranked?(d.boardLabel || '起点畅销榜'):'在读人数'),
      headlineRank, headlineDay
    );
    const fmt = (n) => {
      if (n == null) return '缺少基准日';
      const base = d.readers == null ? null : d.readers - n;
      return (
        signed(n) +
        ' 人' +
        (base > 0 ? '（' + (n > 0 ? '+' : '') + ((100 * n) / base).toFixed(1) + '%）' : '')
      );
    };
    const compare7 = node('span', '', '近 7 日　' + fmt(d.history.delta7)),
      compare30 = node('span', '', '近 30 日　' + fmt(d.history.delta30));
    if(!ranked)kpi.append(compare7, compare30);
    if(d.boardKind==='daily-month-votes' || d.boardKind==='monthly-votes'){
      if(d.dailyVotes!=null) kpi.append(node('strong','',d.method==='same-day-difference'?'当日净增 '+count(d.dailyVotes)+' 票':count(d.dailyVotes)+' 本日月票'));
      if(d.monthDisplay!=null || d.monthlyVotes!=null) kpi.append(node('small','','本月月票　'+(d.monthDisplay ?? count(d.monthlyVotes))));
      if(d.voteObservedAt)kpi.append(node('small','',d.captureWindow?captureLabel(d.captureWindow):'核对时间　'+new Date(d.voteObservedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
      if(d.voteSourceUrl)actions.append(action('查看票数来源 ↗',()=>open(d.voteSourceUrl)));
      if(d.method==='same-day-difference')kpi.append(node('small','','以本日已核基准与本月票数核算'));
      if(options.checkTickets){
        const status=node('small','dossier-ticket-check');status.setAttribute('role','status');
        const check=action('核对今日月票',async()=>{
          check.disabled=true;status.textContent='正在核对起点月票页…';
          try {
            const card=await options.checkTickets();
            if(!options.current())return;
            if(card.bookId!==d.bookId || card.title!==d.title || card.author!==d.author)throw Error('作品身份与当前书页不符。');
            const ref=card.screenshotReference;
            const archive=ref?'\n手机截图留档 · 本日实时月票 '+count(ref.dailyVotes)+' 票 · 本月 '+ref.monthDisplay+' 票 · '+
              new Date(ref.receivedAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})+' 收到，截图时刻待核':'';
            if(card.state==='unavailable'){status.textContent='今天尚无可核实的月票读数。'+archive;return;}
            const when=card.captureWindow?captureLabel(card.captureWindow):new Date(card.observedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
            const label=card.method==='same-day-difference'?'今日净增 ':'本日实时月票 ';
            status.textContent=(card.state==='verified'?label+count(card.dailyVotes)+' 票':'今日票数待核')+
              ' · 本月 '+(card.monthDisplay || count(card.monthlyVotes))+' 票 · '+when;
            if(card.latestMonth)status.textContent+='\n本月最新读数 '+count(card.latestMonth.value)+' 票 · '+ticketClock.format(new Date(card.latestMonth.observedAt))+'（北京时间）';
            if(card.state==='month-only' && card.interval){
              const begin=new Date(card.interval.startAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
              status.textContent+=' · 自 '+begin+' 净增 '+count(card.interval.netVotes)+' 票';
            }
            status.textContent+=archive;
          } catch(e){if(options.current())status.textContent=e.message || '起点月票页暂时无法读取。';}
          finally {if(options.current())check.disabled=false;}
        });
        actions.append(check);kpi.append(status);
      }
    } else if(shuqi){
      if(d.rankedTitle)info.append(node('small','dossier-caption','原榜书名　'+d.rankedTitle));
      if(d.profileStale || d.catalogStale)info.append(node('small','dossier-caption','显示上次核对的作品资料'));
      if(d.boardKind==='popularity' && d.popularity!=null){
        kpi.append(node('strong','','人气值　'+count(d.popularity)));
        if(d.officialRank && ['girlhot','boyhot'].includes(d.officialKind))
          kpi.append(node('small','',(d.officialKind==='girlhot'?'女频':'男频')+'人气榜第 '+d.officialRank+' 名 · 合榜按人气值排序'));
      }
      actions.append(action(d.boardKind==='popularity'?'查看人气榜来源 ↗':d.boardKind==='subscribe'?'查看订阅榜来源 ↗':'查看点击榜来源 ↗',()=>open(shuqiSource)));
    } else if(official){
      if(d[official.field]!=null)kpi.append(node('strong','',official.label+'　'+count(d[official.field])+official.unit));
      if(d.boardUrl)actions.append(action('查看'+official.board+'来源 ↗',()=>open(d.boardUrl)));
    } else if(qimao){
      if(d.heatDisplay)kpi.append(node('strong','',d.heatDisplay+' 热度'+(d.tied?' · 合排并列':'')));
      if(d.members[0])kpi.append(node('small','',boardName(d.members[0])+'第 '+d.members[0].rank+' 名'));
      if(d.observedAt)kpi.append(node('small','','核对时间　'+new Date(d.observedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
      if(d.profileStale)info.append(node('small','dossier-caption','作品资料来自上次核对'));
      if(d.catalogPartial)info.append(node('small','dossier-caption',d.catalogVerifiedThrough
        ? '作品页与目录的末章不同，逐日更新核对至 '+d.catalogVerifiedThrough+'。'
        : '作品页与目录的末章不同，逐日更新仍待核对。'));
      if(d.updateConflicts?.length)info.append(node('small','dossier-caption','作品页与目录的更新时间有出入，'+d.updateConflicts.join('、')+' 的更新数待核。'));
    } else if(jinjiang || d.boardKind==='weekly-recom') {
      const value=jinjiang?d.points:d.weeklyVotes, unit=jinjiang?'积分':'周推荐票';
      if(value!=null) kpi.append(node('strong','',count(value)+' '+unit));
      const when=jinjiang?d.observedAt:d.voteObservedAt || d.rankObservedAt;
      if(when) kpi.append(node('small','','核对时间　'+new Date(when).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
      const source=jinjiang?d.boardUrl:d.voteSourceUrl || d.rankUrl;
      if(source) actions.append(action('查看榜单来源 ↗',()=>open(source)));
      const index=d.readingIndex;
      if(index){
        kpi.append(node('small','',index.label),node('strong','','第 '+index.rank+' 名'),
          node('small','',index.day+' · '+index.provider));
        actions.append(action('查看阅读指数来源 ↗',()=>open(index.sourceUrl)));
      }
    } else if(qidian) {
      const reading=d.readership;
      const signal=d.marketSignal;
      if(signal) {
        kpi.append(node('strong','',signal.text), node('small','',signal.provider+' · '+signal.period),
          node('small','',signal.timing));
        actions.append(action('查看'+signal.label+'来源 ↗',()=>open(signal.sourceUrl)));
        if(signal.kind==='salesRankChange')
          actions.append(action('查看前一日畅销榜 ↗',()=>open(signal.previousSourceUrl)));
      }
      if(reading) {
        kpi.append(node('small','',reading.provider+' · '+reading.label),node('strong','',(reading.displayCount || reading.count.toLocaleString('zh-CN'))+' 人'),
          node('small','',(reading.stale?'上次核实 ':'核对于 ')+new Date(reading.observedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）'));
        if (reading.statisticWindow) kpi.append(node('small','',reading.statisticWindow));
        actions.append(action('核对读数 ↗',()=>open(reading.sourceUrl)));
        if(reading.chapter && reading.sampleUrl) {
          const proof=node('p','dossier-caption','同书试读已核对 · '+reading.chapter);
          info.append(proof);
        }
      } else kpi.append(node('small','',d.readershipState==='unavailable'?'读者人数来源暂不可用':'暂无已核实的读者人数'));
      if ((!reading || reading.stale) && d.readershipChecks?.length) {
        const reasons = {verified:'已核实', source_unavailable:'本次来源暂不可用',
          no_verified_counter:'未找到同书的可核实人数', edition_unconfirmed:'作品版本待核对'};
        const details = node('details','dossier-caption');
        details.append(node('summary','','查看人数核对记录'));
        for (const check of d.readershipChecks) {
          const line = node('p','',check.provider + ' · ' + (reasons[check.outcome] || '待复核'));
          if (check.sourceUrl) line.append(action('查看来源 ↗', () => open(check.sourceUrl)));
          details.append(line);
        }
        kpi.append(details);
      }
      if(d.readershipHistory?.length>1) {
        const history=node('details','dossier-caption');
        history.append(node('summary','','逐日读数'));
        for(const point of d.readershipHistory)history.append(node('p','',point.day+'　'+point.provider+' · '+point.label+'　'+(point.displayCount || point.count.toLocaleString('zh-CN'))+' 人'));
        kpi.append(history);
      }
    }
    const follow=d.followRanking;
    if(follow){
      kpi.append(node('small','',follow.label),node('strong','',follow.rank==null?'未列前 50':'第 '+follow.rank+' 名'));
      kpi.append(node('small','',follow.definition+' · '+new Date(follow.observedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
      actions.append(action('查看追读榜 ↗',()=>open(follow.sourceUrl)));
    }
    hero.append(info, kpi);
    const main = node('div', 'dossier-main'),
      aside = node('aside', 'dossier-side');
    const intel = section('阿探分析'),
      status = node('p', 'dossier-caption'),
      answer = node('div', 'dossier-notes');
    status.setAttribute('role', 'status');
    intel.append(status, answer);
    main.append(intel);
    if (d.abstract && !shuqi) {
      const s = section('作品简介');
      s.append(node('p', 'dossier-prose', d.abstract));
      main.append(s);
    }
    const synopsis = section('开篇速览'),
      settings = section('作品设定'),
      opening = section('黄金三章分析'),
      timeline = section('开篇时间轴'),
      chapters = section('每章写了什么'),
      characters = section('人物关系与可迁移写法');
    const openingBody = node('div', 'dossier-opening-notes'),
      beats = node('ol', 'dossier-beats'),
      tracks = node('div', 'dossier-time-tracks'),
      cards = node('div', 'dossier-chapters'),
      people = node('div', 'dossier-people');
    const beatList=node('details','dossier-beat-list'), beatCount=node('summary','dossier-source','查看节拍依据');
    beatList.append(beatCount,beats);
    for (const [sectionEl, body] of [
      [opening, openingBody],
      [timeline, beatList],
      [chapters, cards],
      [characters, people]
    ])
      sectionEl.append(body);
    timeline.insertBefore(tracks, beatList);
    const rankSlot = node('div', 'dossier-rank-history');
    let rankSignature = '';
    let pendingPeriods;
    const sharedPeriods=options.periods && (force=>{
      if(!pendingPeriods || force)pendingPeriods=Promise.resolve().then(()=>options.periods(force));
      return pendingPeriods;
    });
    const makeDaily=()=>trend(
        d,
        options.history,
        (calendar, end, coverage) => {
          const observations = [...calendar.values()]
            .filter((p) => p.rank != null)
            .sort((a, b) => a.day.localeCompare(b.day));
          const newest = calendar.get(end);
          const sig = JSON.stringify([shuqi ? [end,newest?.state,newest?.sourceUrl] : null,
            observations.map((p) => [p.day, p.rank]),coverage?.milestones?.map(p=>[p.day,p.rank,p.popularity]),coverage?.rankCoverage]);
          if (sig !== rankSignature) {
            rankSlot.replaceChildren(historyPanel(d, open, observations, newest, coverage));
            rankSignature = sig;
          }
          if (shuqi && d.boardKind!=='popularity' && newest?.observedAt) {
            headlineDay.textContent='观测日 '+end;
            headlineRank.textContent=newest.rank!=null?'第 '+newest.rank+' 名':
              newest.state==='outside'?'未列前 50':'名次待核';
            shuqiSource=newest.sourceUrl || shuqiSource;
          }
          if(ranked)return;
          for (const [days, label, exact] of [
            [7, compare7, d.history.delta7],
            [30, compare30, d.history.delta30]
          ]) {
            if (exact != null) continue;
            const day = new Date(Date.parse(end) - days * DAY).toISOString().slice(0, 10),
              base = calendar.get(day);
            if (newest?.readers == null || base?.readers == null) {
              continue;
            }
            const delta = newest.readers - base.readers,
              approx = base.rounded || newest.rounded;
            label.textContent =
              '近 ' +
              days +
              ' 日　' +
              (approx ? '约 ' : '') +
              signed(delta) +
              ' 人' +
              (base.readers
                ? '（' + (delta > 0 ? '+' : '') + ((100 * delta) / base.readers).toFixed(1) + '%）'
                : '');
            label.title = day + ' 至 ' + end + ' 的观测' + (approx ? '，含榜页显示约数' : '');
          }
        },
        options.updateWords,
        current,
        open, options.totalWords, options.followHistory, sharedPeriods
      );
    if(enriched && options.periods && global.SJBookstorePeriodView){
      const archives=node('details','lifetime-daily');
      archives.append(node('summary','','查看周榜与月度历史记录'));
      archives.addEventListener('toggle',()=>{
        if(archives.open && archives.childElementCount===1)archives.append(global.SJBookstorePeriodView.paint(d,{...options,periods:sharedPeriods},{node,action,section,open}));
      });
      main.prepend(makeDaily(),archives);
    }else main.prepend(options.periods && global.SJBookstorePeriodView
      ? global.SJBookstorePeriodView.paint(d,options,{node,action,section,open},makeDaily) : makeDaily());
    main.append(synopsis,settings);
    const readingBody=node('div','dossier-reading');
    readingBody.append(opening, timeline, chapters, characters);
    if (!rankSlot.childElementCount) rankSlot.append(historyPanel(d, open));
    aside.append(rankSlot);
    if(d.honors?.events?.length){
      const official=section('起点荣誉记录'), listing=node('ol','dossier-honors');
      const visible=d.honors.events.filter(e=>e.day<=d.asOf);
      for(const e of visible.slice(0,5))listing.append(node('li','',e.day+'　'+e.text));
      official.append(listing);
      if(visible.length>5){
        const more=node('details'), list=node('ol','dossier-honors');
        more.append(node('summary','','其余 '+(visible.length-5)+' 条'));
        for(const e of visible.slice(5))list.append(node('li','',e.day+'　'+e.text));
        more.append(list);official.append(more);
      }
      official.append(action('起点荣誉殿堂 ↗',()=>open(d.honors.sourceUrl),'dossier-source'));aside.append(official);
    }
    if(d.profile?.sourceUrl){
      const p=d.profile, secondary=section((enriched?bookstoreNames[d.platform]:p.provider || 'QQ 阅读')+'作品数据');
      for(const [label,value,unit] of [['评分',p.score,shuqi?' 分':''],[shuqi?'点评人数':'评分人数',p.scoreCount,shuqi?' 人':''],['人气值',p.popularity,''],['加入书架',p.favorites,''],['书友',p.fans,''],['累计推荐票',p.recommendations,'']]){
        if(value!=null)secondary.append(node('p','',label+'　'+count(value)+unit));
      }
      for(const stat of p.statistics || []) {
        if(!stat?.label || stat.value==null) continue;
        const text=stat.label+'　'+count(stat.value)+(stat.unit?' '+stat.unit:'');
        if(stat.sourceUrl && stat.sourceUrl!==p.sourceUrl)
          secondary.append(action(text+' ↗',()=>open(stat.sourceUrl),'dossier-source'));
        else secondary.append(node('p','',text));
      }
      if(p.readership?.sourceUrl && Number.isSafeInteger(p.readership.count)) {
        const r=p.readership;
        secondary.append(action((r.label || '正在阅读')+'　'+count(r.count)+' 人 ↗',()=>open(r.sourceUrl),'dossier-source'));
        if(r.statisticWindow)secondary.append(node('small','dossier-caption',r.statisticWindow));
      }
      if(shuqi && d.bookBadges?.length)secondary.append(node('p','',d.bookBadges.join('　·　')));
      secondary.append(action(enriched?'官方作品页 ↗':'同作者版书目 ↗',()=>open(p.sourceUrl),'dossier-source'));
      if(p.checkedAt)secondary.append(node('small','dossier-caption',(p.stale?'上次核实　':'核对时间　')+
        new Date(p.checkedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})));
      aside.append(secondary);
    }
    if(d.authorProfile?.sourceUrl) {
      const author = section('作者作品');
      author.append(action(d.authorProfile.name+'的官网主页 ↗',()=>open(d.authorProfile.sourceUrl),'dossier-source'));
      const bio=d.authorProfile.biography || d.authorProfile.bio;
      if(bio)author.append(node('p','dossier-caption',bio));
      for(const work of d.authorProfile.works || []) {
        if(work.bookId===d.bookId || !work.url)continue;
        const item=node('div','dossier-related');
        item.append(action(work.title+' ↗',()=>open(work.url),'dossier-source'));
        author.append(item);
      }
      aside.append(author);
    }
    if(d.publisherRelated?.length) {
      const rel=section('书城相关推荐');
      for(const work of d.publisherRelated) {
        if(!work.url)continue;
        const item=node('div','dossier-related');
        item.append(action(work.title+' ↗',()=>open(work.url),'dossier-source'),node('small','dossier-caption',work.author));
        rel.append(item);
      }
      aside.append(rel);
    }
    if(enriched && d.catalogSummary?.sourceUrl) {
      const c=d.catalogSummary, catalog=section('目录与更新记录');
      if(d.platform==='faloo' && c.declaredChapterCount!=null){
        catalog.append(node('p','','官网目录 '+count(c.declaredChapterCount)+' 项，已核 '+count(c.chapterCount)+' 项'),
          node('p','','正文章节 '+count(c.storyChapters)+' 章　·　作品相关及公告 '+count(c.nonStoryEntries)+' 条'));
        if(c.subscriptionSourceUrl && c.datedSubscriptionChapters!=null)
          catalog.append(action('订阅目录的发布日期和字数　'+count(c.datedSubscriptionChapters)+' 章 ↗',()=>open(c.subscriptionSourceUrl),'dossier-source'));
      }else if(c.chapterCount!=null)catalog.append(node('p','','已核目录 '+count(c.chapterCount)+' 章'));
      if(c.datedChapters!=null)catalog.append(node('p','','有日期 '+count(c.datedChapters)+' 章'));
      if(c.wordCountChapters!=null)catalog.append(node('p','','有字数 '+count(c.wordCountChapters)+' 章'));
      if(c.firstPublishedDay)catalog.append(node('p','','目录最早记录 '+c.firstPublishedDay));
      if(c.latestPublishedDay && c.latestPublishedDay!==c.firstPublishedDay)catalog.append(node('p','','目录最近记录 '+c.latestPublishedDay));
      catalog.append(action('查看官网目录 ↗',()=>open(c.sourceUrl),'dossier-source'));
      aside.append(catalog);
    }
    if (d.related.length) {
      const rel = section('同榜参考作品');
      for (const r of d.related) {
        const part = node('div', 'dossier-related');
        part.append(
          action(r.title, () => openRelated(r), 'dossier-source'),
          node(
            'small',
            'dossier-caption',
            r.reason + (r.rank == null ? '' : ' · 第 ' + r.rank + ' 名')
          )
        );
        rel.append(part);
      }
      aside.append(rel);
    }
    const sections = [
      [enriched?'走势与更新':ranked?'名次与更新':'在读与更新', main.firstElementChild],
      ['阿探分析',intel],['开篇速览',synopsis],['作品设定',settings],
      ['黄金三章', opening],
      ['时间轴', timeline],
      ['逐章拆解', chapters],
      ['人物与写法', characters],['作品资料',aside]
    ];
    const links = node('nav', 'dossier-section-nav');
    links.setAttribute('aria-label', '作品分析导航');
    for (const [label, target] of sections)
      links.append(
        action(label, () => target.scrollIntoView({ block: 'start' }), 'dossier-source')
      );
    layout.append(main, aside, readingBody);
    scroll.append(hero, links, layout);
    dialog.replaceChildren(header, scroll);
    const e = sources(d, d.supplied),
      byChapter = new Map(),
      errors = new Map();
    let general = [], reading = [],
      selection,
      overviewDone = false,
      overviewFailed = false,
      modelIssue = '',
      progressText = '',
      readingChapter = 0,
      running = false,
      seq = 0;
    const chapterOf = (note) => Number(/^[CVF]([123])$/.exec(note.ref)?.[1] || 0);
    const refLabel = (note) => {
      const n = chapterOf(note);
      if (note.ref.startsWith('V'))
        return '番茄官网 · 第 ' + n + ' 章 · 试读画面 ' + note.page + '/' + note.pages;
      const ev = e[note.ref];
      let pos = '';
      if (note.ref.startsWith('C')) {
        const place=anchorPosition(ev?.value,note.anchor,note.kind==='ending');
        if(place) pos=' · '+place.label+(place.character!=null?' · 第 '+count(place.character)+' 字':'');
      }
      if (note.ref.startsWith('F')) {
        const p = d.chapters
          .find((c) => c.n === n)
          ?.excerpts?.find((x) => x.value.includes(note.anchor));
        if (p) pos = ' · 第 ' + p.paragraph + ' 段';
      }
      return (ev?.label || '作品资料') + pos;
    };
    function evidenceLink(note, ending) {
      const ch = d.chapters.find((c) => c.n === chapterOf(note)),
        label = refLabel(note);
      const hit=note.ref.startsWith('C') && findAnchor(e[note.ref]?.value,note.anchor,ending);
      if(note.ref==='G' && e.G?.url)
        return action('核对榜单观测 ↗',()=>open(e.G.url),'dossier-source dossier-evidence');
      if (hit || note.ref.startsWith('V')) {
        const proof=node('details','dossier-quote-disclosure');
        proof.append(node('summary','dossier-source dossier-evidence dossier-location','查看原句　'+label),
          hit?quoteContext(hit,note.anchor):node('blockquote','dossier-original-quote',note.anchor));
        if(ch && (ch.sourceUrl || ch.url) && !(note.ref.startsWith('C') && d.supplied?.[ch.n-1]))
          proof.append(action('查看原文来源 ↗',()=>open(ch.sourceUrl || ch.url),'dossier-source'));
        return proof;
      }
      if(ch?.url)return action(label+(note.anchor?' · “'+note.anchor+'”':''),()=>open(ch.url),'dossier-source dossier-evidence');
      return node('small','dossier-caption dossier-location',label+(note.anchor?' · “'+note.anchor+'”':''));
    }
    function noteCard(note, heading) {
      const card=node('article','dossier-note'+(note.kind==='ending'?' dossier-next-read':''));
      if(heading)card.append(node('h4','',heading));
      if(note.heading && note.heading!==heading)card.append(node('strong','dossier-note-heading',note.heading));
      if(note.status==='unseen')card.append(node('small','dossier-method-status','当前可读材料尚未显示'));
      if(note.legacy)card.append(node('small','dossier-method-status','上次核实的判断，待复核新分析'));
      card.append(node('p','',note.text),evidenceLink(note,note.kind==='ending'));
      for(const loc of note.also || [])card.append(evidenceLink(loc,false));
      return card;
    }
    function render() {
      const all = [...general, ...[...byChapter.values()].flatMap((x) => x.notes || [])];
      const distinct = [];
      for (const n of all) {
        if (!distinct.some((x) => x.kind === n.kind && x.ref === n.ref && x.text === n.text))
          distinct.push(n);
      }
      for (const el of [answer, openingBody, tracks, beats, cards, people]) el.replaceChildren();
      const stage=[readingChapter?'正在读第 '+readingChapter+' 章公开试读':'',progressText].filter(Boolean).join(' · ');
      const notReady = running ? (stage || '正在读取本书已有分析')+'…' : '现有材料不足，尚无可核对的判断。';
      const facet=kind=>reading.find(note=>note.kind===kind);
      const firstNote=(kinds,chapter)=>distinct.find(note=>(chapter?chapterOf(note)===chapter:chapterOf(note)>0) && kinds.includes(note.kind));
      synopsis.replaceChildren(synopsis.firstElementChild);
      const overview=facet('synopsis') || firstNote(['chapter','hook'],1) || distinct.find(n=>n.kind==='pitch' && n.ref==='I');
      synopsis.append(overview?noteCard(overview,overview.kind==='synopsis'?readingKinds.synopsis:
        overview.ref==='I'?'简介中的故事起点':'第一章的起点'):node('p','muted',notReady));
      settings.replaceChildren(settings.firstElementChild);
      const setup=facet('setup') || firstNote(['world']) || distinct.find(n=>n.kind==='world' && n.ref==='I');
      if(setup)settings.append(noteCard(setup,setup.ref==='I'?'简介中的设定':readingKinds.setup));
      else settings.append(node('p','muted',notReady));
      for (const n of distinct.filter((x) => !chapterOf(x)))
        answer.append(noteCard(n, categories[n.kind]));
      if (!answer.childElementCount)
        answer.append(node('p', 'muted', overviewFailed ? '作品概览暂未生成。' : notReady));
      const firstHook=firstNote(['hook'],1);
      const firstPosition=firstHook && anchorPosition(e[firstHook.ref]?.value,firstHook.anchor,false);
      const entrance=facet('entrance') || firstHook;
      const entranceHeading=entrance?.ref==='V1'?'章首试读画面':
        (facet('entrance') || firstPosition?.character && firstPosition.character+Array.from(firstHook.anchor).length-1<=500)?readingKinds.entrance:'入场悬念';
      for(const [note,label] of [[entrance,entranceHeading],[facet('knowledge') || firstNote(['expect']),readingKinds.knowledge],
        [facet('advantageStart') || firstNote(['device']),facet('advantageStart')?readingKinds.advantageStart:categories.device],
        [facet('advantagePayoff'),readingKinds.advantagePayoff]]) {
        if(note)openingBody.append(noteCard(note,label));
      }
      if (!openingBody.childElementCount) {
        const firstBeat=distinct.find(x=>chapterOf(x)===1 && x.kind==='beat');
        openingBody.append(firstBeat?noteCard(firstBeat,'开篇转折'):node('p','muted',notReady));
      }
      for (let n = 1; n <= 3; n++) {
        const ch = d.chapters.find((x) => x.n === n);
        const observations = distinct.filter((x) => chapterOf(x) === n);
        const visual = byChapter.get(n);
        const sourceWords=ch?.words ?? visual?.chapterWords;
        const words=Number.isSafeInteger(sourceWords) && sourceWords>0?sourceWords:
          Number.isSafeInteger(ch?.wordCount) && ch.wordCount>0?ch.wordCount:null;
        const wordsLabel=words==null?'':(sourceWords==null && ch.wordCountEstimated!==false?'约 ':'')+count(words)+' 字';
        const chapter = node('article', 'dossier-chapter dossier-chapter-findings');
        chapter.append(node('h4', '', '第 ' + n + ' 章'));
        if (ch)
          chapter.append(action(ch.title || '官网章节', () => open(ch.url), 'dossier-source'));
        chapter.append(
          node(
            'small',
            'dossier-caption',
            [
              wordsLabel,
              visual && ['ready','partial'].includes(visual.state)
                ? (visual.complete ? '已读公开试读全章' : '已读公开试读节选') +
                  ' · ' +
                  visual.picks.length +
                  ' 幅' + (visual.retained && visual.verifiedAt ? ' · 上次核实 ' + shDay(visual.verifiedAt) : '')
                : d.supplied?.[n-1]?(d.suppliedComplete?.[n-1]?'用户提供完整章文':'用户提供章首片段'):ch?.sourceStatus || (ch?.sample
                    ? ch.sampleScope==='opening-only'?'官网章首预览':ch.sampleScope==='excerpts'?'已读官网公开节选':'已核官网公开正文'
                    : ch?.readStatus==='locked'?'该章需在书城解锁':ch?.url?'已核目录位置，正文待取得':'')
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
        const summary = ['chapter','ending'].map(kind=>observations.find(note=>note.kind===kind)).filter(Boolean);
        for (const note of summary) chapter.append(noteCard(note, categories[note.kind]));
        if (!summary.some((x) => x.kind === 'chapter'))
          chapter.append(
            node(
              'p',
              'dossier-caption',
              errors.get(n) || (ch?.sampleScope==='opening-only'?'已核对章首预览，章末待取得。':
                ch?.readStatus==='locked'?'此章需在书城解锁。':ch?.readStatus==='limited'?'官网目录已核对，本次阅读页限制访问。':
                d.openingIssue || (!ch ? '官网未提供本章可核对材料。' : notReady))
            )
          );
        const missing=missingKinds(observations);
        if(summary.length && missing.length) {
          const names=missing.map(group=>categories[group[0]]).join('、');
          chapter.append(node('small','dossier-caption',(running?'正在补齐':'待补')+'　'+names));
        }
        cards.append(chapter);
        const events = observations.filter((x) => ['hook', 'beat', 'ending'].includes(x.kind));
        const position = (note) => {
          if (note.page && note.pages) return (note.page - 0.5) / note.pages;
          const sample = e[note.ref]?.value;
          return anchorPosition(sample,note.anchor,note.kind==='ending')?.fraction ?? null;
        };
        const lane = node('div', 'dossier-time-chapter'),
          ruler = node('div', 'dossier-time-ruler');
        lane.style.flexGrow = String(words || 1);
        lane.append(
          node('strong', '', '第 ' + n + ' 章'),
          node('small', 'dossier-caption',wordsLabel),
          ruler
        );
        tracks.append(lane);
        if(!events.length) lane.append(node('small','dossier-caption',running ? (observations.length?'正在核对时间位置':'待核对') : '暂无可定位事件'));
        const pinned = new Set();
        for (const note of events.sort((a, b) => (position(a) ?? 1) - (position(b) ?? 1))) {
          const li = node('li', 'dossier-event');
          li.append(
            node('strong', '', '第 ' + n + ' 章 · ' + (beatNames[note.tone] || categories[note.kind])),
            noteCard(note)
          );
          li.tabIndex = -1;
          beats.append(li);
          const at = position(note);
          if (at == null) continue;
          const code = note.kind + '-' + Math.round(at * 100);
          if (pinned.has(code)) continue;
          pinned.add(code);
          const marker = action(
            beatMarks[note.tone] || { hook: '钩', beat: '折', ending: '末' }[note.kind],
            () => {
              beatList.open=true;
              li.scrollIntoView({ block: 'center' });
              li.focus({ preventScroll: true });
            },
            'dossier-time-mark'
          );
          marker.dataset.kind = note.kind;
          if(note.tone)marker.dataset.tone=note.tone;
          marker.setAttribute(
            'aria-label',
            '第 ' + n + ' 章 · ' + (beatNames[note.tone] || categories[note.kind]) + ' · ' + note.text
          );
          marker.title = (beatNames[note.tone] || categories[note.kind]) + ' · ' + refLabel(note);
          marker.style.left = Math.max(4, Math.min(96, at * 100)) + '%';
          ruler.append(marker);
        }
      }
      beatCount.textContent='查看节拍依据'+(beats.childElementCount?'（'+beats.childElementCount+' 处）':'');
      if (!beats.childElementCount) beats.append(node('li', 'muted', notReady));
      for(const [kind,fallback] of [['portrait','people'],['bond','relation'],['transfer','craft']]) {
        const sectionNotes=facet(kind)?[facet(kind)]:distinct.filter(note=>note.kind===fallback && chapterOf(note));
        if(!sectionNotes.length)continue;
        const group=node('section','dossier-reading-group');
        group.append(node('h4','',readingKinds[kind]));
        for(const note of sectionNotes)group.append(noteCard(note));
        people.append(group);
      }
      if (!people.childElementCount) {
        const known = general.filter(
          (x) => ['people', 'craft', 'relation'].includes(x.kind) && !chapterOf(x)
        );
        for (const n of known) people.append(noteCard(n, categories[n.kind] + ' · 作品资料'));
        if (!known.length) people.append(node('p', 'muted', notReady));
      }
      const covered = new Set();
      for(let n=1;n<=3;n++) {
        if(!missingKinds(distinct.filter(note=>!note.legacy),'C'+n).length || (byChapter.get(n)?.methodCurrent!==false &&
          !missingKinds(distinct,'V'+n).length))covered.add(n);
      }
      const hasOverview=distinct.some(n=>!n.legacy && n.kind==='pitch' && !chapterOf(n)) &&
        (!e.G || distinct.some(n=>!n.legacy && n.kind==='trend' && n.ref==='G'));
      const hasReading=Object.keys(readingKinds).every(kind=>facet(kind));
      const complete=covered.size===3 && hasOverview && hasReading && !overviewFailed;
      const checked = shuqi && Array.isArray(d.openingCheck?.chapterIds)
        ? d.chapters.filter(ch=>ch.sample && ch.url && d.openingCheck.chapterIds.includes(ch.id)).map(ch=>ch.n) : null;
      status.textContent = [
        '阿探' + (selection?.name ? ' · ' + selection.name : ''),
        running ? stage || '正在分析' : complete ? '已完成前三章分析' : '部分分析待补',
        '逐章 ' + covered.size + '/3',
        covered.size===3 && !hasReading?'前三章合读待补':'',
        overviewFailed || (!running && !hasOverview) ? '概览暂未完成' : '',
        covered.size<3 ? d.openingIssue || '' : '',
        checked && checked.length<3 ? (checked.length?'本次从书旗读到第 '+checked.join('、')+' 章':'本次未读到书旗公开正文') : '',
        modelIssue
      ]
        .filter(Boolean)
        .join('　·　');
      if (!running && !complete) {
        status.append(action('重试未完成部分', () =>
          ((d.openingIssue && (!d.chapters.some(ch=>e['C'+ch.n] || ch.publicPreview) || (enriched || d.platform==='qidian') && d.chapters.some(ch=>ch.url && (!ch.sample || ch.sampleScope==='opening-only')))) || d.chapters.length < 3) && options.reload ? options.reload() : start(true), 'subtle dossier-retry'));
      }
    }
    async function start(retry = false) {
      if (running) return;
      if(!controller){render();status.textContent='登录 REIGNIX 后可使用阿探分析。';return;}
      running = true;
      modelIssue = '';
      const explainModelFailure = err => {
        if(err?.code==='MANAGED_ASSISTANT_UNAVAILABLE')modelIssue='内置文字助手暂不可用。可在 Agent 设置为阿探选择可用的文字模型后重试。';
        else if(['MODEL_QUOTA','INSUFFICIENT_BALANCE'].includes(err?.code))modelIssue='当前文字模型额度不足，可更换阿探模型后重试。';
      };
      const run = ++seq,
        active = () => seq === run && current();
      render();
      try {
        const chosen=await controller.selection();
        if (!active()) return;
        if(selection && JSON.stringify(selection.signature)!==JSON.stringify(chosen.signature)) {
          general=[]; reading=[]; byChapter.clear(); errors.clear(); overviewDone=false; overviewFailed=false;
        }
        selection=chosen;
        const overview = async () => {
          if (
            overviewDone &&
            !overviewFailed &&
            !(
              retry &&
              Object.keys(e).some(
                (k) =>
                  /^C[1-3]$/.test(k) &&
                  missingKinds(general.filter(note=>!note.legacy),k).length
              )
            )
          )
            return;
          try {
            general = await controller.analyze(d,e,(message,notes)=>{
              if(!active()) return;
              progressText=message;
              if(notes) general=notes;
              render();
            },selection);
            overviewDone = true;
            overviewFailed = !general.some(n=>!n.legacy && n.kind==='pitch') || (Boolean(e.G) && !general.some(n=>!n.legacy && n.kind==='trend'));
          } catch (err) {
            overviewFailed = true;
            explainModelFailure(err);
          } finally {
            if(active())progressText='';
          }
          if (active()) render();
        };
        const read = async () => {
          for (const ch of d.chapters) {
            if (!active()) return;
            if (
              (!ch.publicPreview && !ch.directoryFree) ||
              e['C' + ch.n] ||
              (byChapter.has(ch.n) && byChapter.get(ch.n).methodCurrent!==false && !missingKinds(byChapter.get(ch.n).notes || [],'V'+ch.n).length) ||
              !options.readChapter
            )
              continue;
            readingChapter=ch.n;
            render();
            let timer;
            try {
              const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('本章试读分析超时，可以重试。')),125000);});
              const out = await Promise.race([options.readChapter(ch.n, selection.id),timeout]);
              if (!active()) return;
              if (out?.bookId !== d.bookId || out.n !== ch.n) throw Error('资料与本章不符。');
              byChapter.set(ch.n, out);
              if (out.methodCurrent===false)errors.set(ch.n,'已保留上次章评，待重新取得公开试读后补齐。');
              else if (out.state === 'ready') errors.delete(ch.n);
              else {
                errors.set(ch.n, out.message || '本章暂无可核对的分析。');
                if (out.state === 'text_only') {
                  for (const next of d.chapters.filter((c) => c.n > ch.n))
                    errors.set(next.n, out.message);
                  break;
                }
              }
            } catch(err) {
              errors.set(ch.n, err?.message?.includes('超时')?'本章试读分析超时，可以重试。':'本章试读分析未完成，可重试未完成部分。');
            } finally {
              clearTimeout(timer);
              if(active())readingChapter=0;
            }
            if (active()) render();
          }
        };
        await Promise.all([overview(), read()]);
        if(active() && controller.synthesize) {
          const chapterNotes=[...general,...[...byChapter.values()].filter(result=>result.methodCurrent!==false).flatMap(result=>result.notes || [])];
          reading=await controller.synthesize(d,e,chapterNotes,(message,notes)=>{
            if(!active())return;
            progressText=message;
            if(notes)reading=notes;
            render();
          },selection).catch(err=>{if(active())explainModelFailure(err);return reading;});
          if(active())progressText='';
        }
      } catch (err) {
        overviewFailed = true;
        explainModelFailure(err);
      } finally {
        if (active()) {
          running = false;
          render();
        }
      }
    }
    void start();
  }
  global.SJFanqieBookView = { createController, paint, sources, notesFrom, anchorPosition };
})(window);
