(function (global) {
  'use strict';
  const format = value => value.toLocaleString('zh-CN');
  const clock = new Intl.DateTimeFormat('zh-CN', {timeZone:'Asia/Shanghai', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
  const localDay = at => new Date(at + 8 * 3600000).toISOString().slice(0,10);
  function svgNode(tag, attributes, label) {
    const result = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key,value] of Object.entries(attributes)) result.setAttribute(key,value);
    if (label != null) result.textContent = label;
    return result;
  }

  function create(d, tools) {
    const {node, action, open} = tools;
    const panel = node('section','dossier-lifetime bookstore-observations');
    panel.hidden = true;
    const rewards = d.platform === 'faloo';
    const measure = rewards ? '周打赏点数' : '人气值';
    const field = rewards ? 'weeklyRewards' : 'popularity';
    const officialHost = {shuqi:'shuqi.com',zongheng:'zongheng.com',faloo:'faloo.com'}[d.platform];
    function officialUrl(value) {
      try {
        const u=new URL(value);
        return u.protocol==='https:' && !u.username && !u.password && !u.port &&
          (u.hostname===officialHost || u.hostname.endsWith('.'+officialHost));
      } catch { return false; }
    }
    const series = {sessions:new Map(), editions:new Map(), tips:new Map()};
    let tab, selected, lastRender, otherPeriods;
    function tipUrl(value) {
      if (!officialUrl(value)) return false;
      const u=new URL(value);
      const match=/^\/3_(\d+)_(\d+)_0_1\.html$/.exec(u.pathname);
      return u.hostname==='p.faloo.com' && !u.search && !u.hash && match?.[1]===d.bookId;
    }
    function ingestTips(points) {
      if (!rewards || !Array.isArray(points)) return;
      for (const point of points) {
        const at=Date.parse(point.day);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(point.day) || !Number.isFinite(at) || point.day>d.asOf ||
          !Number.isSafeInteger(point.value) || point.value<0 || !Number.isSafeInteger(point.events) || point.events<0 ||
          !Array.isArray(point.receipts)) continue;
        if(point.events===0){
          const c=point.coverage,source='https://p.faloo.com/m/3/'+d.bookId+'.html';
          if(point.value===0 && point.partial===false && point.receipts.length===0 && point.url===source &&
              c?.complete===true && Number.isSafeInteger(c.pages) && c.pages>0 && c.sourceUrl===source &&
              /^\d{4}-\d{2}-\d{2}$/.test(c.start) && /^\d{4}-\d{2}-\d{2}$/.test(c.asOf) &&
              c.start<=point.day && point.day<=c.asOf && c.asOf<=d.asOf)
            series.tips.set(at,{at,value:0,url:source,label:point.day,receipts:[],complete:true});
          continue;
        }
        if(!tipUrl(point.url))continue;
        const receipts=point.receipts.filter(r=>tipUrl(r.url) && Number.isSafeInteger(r.value) && r.value>=0);
        if (receipts.length!==point.events || new Set(receipts.map(r=>r.url)).size!==point.events ||
            !receipts.some(r=>r.url===point.url) || receipts.reduce((sum,r)=>sum+r.value,0)!==point.value) continue;
        series.tips.set(at,{at,value:point.value,url:point.url,label:point.day,tick:point.day.slice(5),receipts,partial:point.partial===true});
      }
    }
    function ingest(history) {
      if (!history || history.bookId && history.bookId !== d.bookId) return;
      ingestTips(history.tipTimeline);
      const intraday = history.intraday;
      if (intraday?.bookId === d.bookId && intraday.day === d.asOf) {
        for (const p of intraday[field] || []) {
          const at = Date.parse(p.at);
          if (!Number.isFinite(at) || localDay(at) !== d.asOf || !Number.isSafeInteger(p.value) || p.value<0 || !officialUrl(p.url)) continue;
          series.sessions.set(at, {at, value:p.value, url:p.url, label:clock.format(at), stamp:p.at});
        }
      }
      if (d.platform !== 'zongheng') return;
      for (const p of history.periodSeries || []) {
        const at = Date.parse(p.periodEnd);
        if (!Number.isFinite(at) || p.periodEnd>=d.asOf || Date.parse(p.periodStart)!==at-6*86400000 ||
          !Number.isSafeInteger(p.value) || p.value<0 || !officialUrl(p.sourceUrl)) continue;
        series.editions.set(at,{at, value:p.value, url:p.sourceUrl, label:p.periodStart+' 至 '+p.periodEnd, rank:p.rank, tick:p.periodStart.slice(5)});
      }
    }
    function ingestPeriods(data) {
      if(data?.schema!=='reignix.bookstore.periods.v1' || data.bookId!==d.bookId || data.snapshotId!==d.snapshotId ||
        data.title!==d.title || data.author!==d.author)return;
      ingestTips(data.tipTimeline);
      if(Array.isArray(data.weeks) && Array.isArray(data.months) && data.metric!=='rank')otherPeriods=data;
    }
    function render(firstDay, today) {
      const from = Date.parse(firstDay), to = Date.parse(d.asOf);
      const inRange = p => p.at >= from && p.at <= to;
      const byTime = (a,b) => a.at-b.at;
      const sessions = [...series.sessions.values()].sort(byTime);
      const editions = [...series.editions.values()].filter(inRange).sort(byTime);
      if (editions.length && today && Number.isSafeInteger(today.popularity) && officialUrl(today.metricSourceUrl)) {
        editions.push({at:to,value:today.popularity,url:today.metricSourceUrl,label:d.asOf+' 本期观测',rank:today.rank,partial:true});
      }
      const choices = [];
      if (editions.length>1) choices.push({key:'editions',label:'各期新书榜人气',rows:editions});
      if (sessions.length>1) choices.push({key:'sessions',label:'当日'+measure,rows:sessions});
      if (otherPeriods && !(editions.length>1 && otherPeriods.metric==='popularity')) {
        const observed = rows => rows.filter(p=>Number.isSafeInteger(p.value) && p.url && p.start>=firstDay &&
          p.start<=d.asOf && (p.end<=d.asOf || p.open));
        let grain='weeks', known=observed(otherPeriods.weeks);
        const months=observed(otherPeriods.months);
        if (known.length<2 && months.length>=2) {grain='months';known=months;}
        const archived=known.map(p=>({at:Math.min(to,Date.parse(p.end)),value:p.value,url:p.url,
          label:p.start+' 至 '+(p.end>d.asOf?d.asOf:p.end),partial:p.open,rounded:p.rounded,start:p.start})).filter(inRange).sort(byTime);
        if (archived.length>1) choices.push({key:'historical',label:otherPeriods.label+' · 按'+(grain==='weeks'?'周':'月'),rows:archived});
      }
      const tips=[...series.tips.values()].filter(inRange).sort(byTime);
      if(tips.length){
        const daily={key:'tips',label:'公开打赏帖合计 · 按日',rows:tips};
        if(new Set(sessions.map(p=>p.value)).size<2)choices.unshift(daily);
        else choices.push(daily);
      }
      panel.hidden = !choices.length;
      if(!choices.length){panel.replaceChildren();lastRender=null;return;}
      const choice=choices.find(c=>c.key===tab) || choices[0];
      const rows=choice.rows, hourly=choice.key==='sessions', historical=choice.key==='historical', dailyTips=choice.key==='tips';
      const signature=JSON.stringify([firstDay,d.asOf,choices.map(c=>[c.key,c.rows.length]),choice.key,rows]);
      if(signature===lastRender)return;
      lastRender=signature;
      panel.replaceChildren();
      const head=node('div','lifetime-heading');
      head.append(node('h4','',choice.label));
      if(choices.length>1){
        const group=node('div','lifetime-switch');
        for(const c of choices){
          const b=action(c.label,()=>{tab=c.key;selected=undefined;render(firstDay,today);},'trend-option');
          b.setAttribute('aria-pressed',String(c.key===choice.key));group.append(b);
        }
        head.append(group);
      }
      const minAt=hourly?rows[0].at:from, maxAt=hourly?rows.at(-1).at:to;
      const low=Math.min(...rows.map(p=>p.value)), high=Math.max(...rows.map(p=>p.value));
      const left=68,right=565,top=13,bottom=109;
      const x=at=>maxAt===minAt?(left+right)/2:left+(at-minAt)/(maxAt-minAt)*(right-left);
      const y=value=>high===low?(top+bottom)/2:bottom-(value-low)/(high-low)*(bottom-top);
      const graph=svgNode('svg',{viewBox:'0 0 630 135','aria-label':choice.label+'，'+rows.length+' 个观测点'});
      for(const v of new Set([low,high])){
        const py=y(v);
        graph.append(svgNode('line',{x1:left,x2:right,y1:py,y2:py,class:'lifetime-grid'}),
          svgNode('text',{x:left-5,y:py+3,'text-anchor':'end'},format(v)));
      }
      let hasGap=false;
      rows.forEach((p,i)=>{
        const prev=rows[i-1];
        if(prev){
          const adjacent=hourly || (historical ? Date.parse(p.start)-prev.at===86400000 :
            p.at-prev.at===(dailyTips?1:7)*86400000 || p.partial && p.at-prev.at<7*86400000);
          hasGap ||= !adjacent;
          graph.append(svgNode('line',{x1:x(prev.at),x2:x(p.at),y1:y(prev.value),y2:y(p.value),class:'lifetime-line',
            ...((!adjacent || p.partial) && {'stroke-dasharray':'4 4'})}));
        }
        const dot=svgNode('circle',{cx:x(p.at),cy:y(p.value),r:3,class:'lifetime-point','data-cursor-index':i});
        dot.append(svgNode('title',{},p.label+'　'+format(p.value)));
        graph.append(dot);
      });
      for(const at of new Set([minAt,maxAt]))graph.append(svgNode('text',{x:x(at),y:131,'text-anchor':'middle'},
        hourly?clock.format(at):new Date(at).toISOString().slice(5,10)));
      const holder=node('div','lifetime-plot');holder.append(graph);
      const selection=node('select');
      selection.setAttribute('aria-label',hourly?'选择观测时刻':dailyTips?'选择打赏日期':historical?'选择统计时段':'选择人气榜期');
      for(const p of rows){const opt=node('option','',p.label);opt.value=String(p.at);selection.append(opt);}
      const detail=node('div','lifetime-observation'), amount=node('strong','');
      let displayed=rows.at(-1);
      detail.append(selection,amount,action('查看来源 ↗',()=>open(displayed.url),'dossier-source'));
      const note=hourly?d.asOf+' 北京时间 · '+rows.length+' 次实测，'+format(low)+' 至 '+format(high):
        dailyTips?'按北京时间归集本书公开打赏原帖。':historical?otherPeriods.method:'已结束的榜期按期末绘点。'+(rows.at(-1).partial?'末点为本期截至观测时的人气。':'');
      panel.append(head,node('p','dossier-caption',note+(hasGap?' 虚线连接已知读数，间隔内缺少观测。':'')),holder,detail);
      const ledger=dailyTips?node('details','trend-method'):null;
      if(ledger)panel.append(ledger);
      const valueLabel=p=>(dailyTips && p.partial?'至少 ':p.rounded?'约 ':'')+format(p.value)+(historical?' '+(otherPeriods.unit || ''):rewards?' 点':' 人气')+(p.rank?' · 第 '+p.rank+' 名':'');
      const initial=rows.findIndex(p=>p.at===selected);
      const cursor=global.SJBookstoreChartCursor.attach(graph,{length:rows.length,top,bottom,initial:initial<0?rows.length-1:initial,
        x:i=>x(rows[i].at),y:i=>y(rows[i].value),describe:i=>rows[i].label+'，'+valueLabel(rows[i]),pin:i=>{selected=rows[i].at;},
        inspect(i){
          const p=rows[i];displayed=p;selection.value=String(p.at);amount.textContent=valueLabel(p);
          if(ledger){
            ledger.replaceChildren(node('summary','','当日打赏原帖（'+p.receipts.length+' 条）'));
            for(const receipt of p.receipts)ledger.append(action(format(receipt.value)+' 点 · 查看打赏原帖 ↗',()=>open(receipt.url),'dossier-source'));
            if(p.complete)ledger.append(node('p','dossier-caption','已核对本书公开目录的全部书评页，当日未列打赏帖。'));
          }
        }});
      selection.addEventListener('change',()=>cursor.select(selection.selectedIndex));
    }
    return {panel,ingest,ingestPeriods,render};
  }
  global.SJBookstoreObservationView={create};
})(globalThis);
