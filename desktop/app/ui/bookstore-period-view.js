(function(global){
  'use strict';
  const format=n=>n.toLocaleString('zh-CN');
  function graphic(tag,attrs,text){
    const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));
    if(text!=null)el.textContent=text;
    return el;
  }
  function paint(d,options,tools,makeDaily){
    const {node,action,section,open}=tools;
    const panel=section('自发书以来的走势');
    panel.classList.add('dossier-lifetime');
    const content=node('div','lifetime-content'),status=node('p','dossier-caption','正在按作品核对往期记录…');
    status.setAttribute('role','status');content.append(status);panel.append(content);
    if(makeDaily){
      const daily=node('details','lifetime-daily');
      daily.append(node('summary','','逐日观测与更新'));
      daily.addEventListener('toggle',()=>{if(daily.open && daily.childElementCount===1)daily.append(makeDaily());});
      panel.append(daily);
    }
    let data,grain,chosen=null,pending=false;
    function chart(rows,focus,inspect,pin){
      const width=760,height=190,left=66,right=width-48,top=16,bottom=151;
      const svg=graphic('svg',{viewBox:'0 0 '+width+' '+height,'aria-label':data.label+'，按'+(grain==='weeks'?'周':'月')+'显示'});
      svg.append(graphic('title',{},d.title+' · '+data.label));
      const known=rows.map(r=>r.value).filter(Number.isFinite);
      const ranks=data.metric==='rank',outside=ranks && rows.some(r=>r.outside);
      const min=ranks?1:Math.min(...known),max=ranks?Math.max(2,...known):Math.max(...known);
      const y=v=>ranks?top+(v-min)/(max-min)*(bottom-top-(outside?32:0)):max===min?(top+bottom)/2:bottom-(v-min)*(bottom-top)/(max-min);
      const position=r=>r.outside?bottom:y(r.value);
      const x=i=>rows.length===1?(left+right)/2:left+(right-left)*i/(rows.length-1);
      const tick=v=>v>=100000000?(v/100000000).toLocaleString('zh-CN',{maximumFractionDigits:2})+'亿':v>=10000?(v/10000).toLocaleString('zh-CN',{maximumFractionDigits:2})+'万':format(v);
      for(const v of new Set([min,Math.round((min+max)/2),max])){
        svg.append(graphic('line',{x1:left,x2:right,y1:y(v),y2:y(v),class:'lifetime-grid'}),graphic('text',{x:left-6,y:y(v)+4,'text-anchor':'end'},tick(v)));
      }
      if(outside)svg.append(graphic('line',{x1:left,x2:right,y1:bottom,y2:bottom,class:'lifetime-grid'}),graphic('text',{x:left-6,y:bottom+4,'text-anchor':'end'},'前50外'));
      let path='',last=-1;
      rows.forEach((r,i)=>{
        if(r.value==null && !r.outside)return;
        if(last>=0 && i>last+1 && !r.outside && !rows[last].outside)
          svg.append(graphic('line',{x1:x(last),x2:x(i),y1:position(rows[last]),y2:position(r),class:'lifetime-line','stroke-dasharray':'4 4'}));
        path+=(last===i-1 && last>=0?'L':'M')+x(i).toFixed(2)+' '+position(r).toFixed(2)+' ';
        last=i;
      });
      svg.append(graphic('path',{d:path,class:'lifetime-line'}));
      rows.forEach((r,i)=>{
        if(r.value==null && !r.outside)return;
        const point=graphic('circle',{cx:x(i),cy:position(r),r:rows.length>100?2.2:3.7,class:'lifetime-point','data-cursor-index':i});
        point.append(graphic('title',{},r.start+' 至 '+r.end+'　'+(r.outside?'前 50 外':format(r.value)+data.unit)));
        svg.append(point);
      });
      for(const i of new Set([0,Math.floor((rows.length-1)/2),rows.length-1])){
        const label=grain==='months'?rows[i].start.slice(0,7):rows[i].start;
        svg.append(graphic('text',{x:x(i),y:bottom+24,'text-anchor':'middle'},label));
      }
      const cursor=global.SJBookstoreChartCursor.attach(svg,{length:rows.length,x,top,bottom,initial:focus,inspect,pin,
        y:i=>rows[i].outside || rows[i].value!=null?position(rows[i]):null,
        describe:i=>rows[i].start+' 至 '+rows[i].end+'，'+(rows[i].outside?'前50外':rows[i].value==null?'缺少观测':format(rows[i].value)+' '+data.unit)});
      return {svg,cursor};
    }
    function draw(){
      const rows=data[grain],isWeek=grain==='weeks';
      const known=rows.filter(p=>p.value!=null || p.outside);
      if(chosen==null || !rows[chosen])chosen=rows.findLastIndex(p=>p.value!=null || p.outside);
      const header=node('div','lifetime-heading'),switches=node('div','lifetime-switch');
      for(const [key,label] of [['weeks','按周'],['months','按月']]){
        const b=action(label,()=>{if(grain!==key){grain=key;chosen=null;draw();}},'subtle');
        b.setAttribute('aria-pressed',String(key===grain));switches.append(b);
      }
      header.append(node('h4','',data.label),switches);
      const range=node('p','dossier-caption',data.startLabel+' '+data.start+' 至 '+data.end+'　·　'+known.length+' / '+rows.length+' '+(isWeek?'周':'个月')+'有记录');
      range.append(action('日期来源 ↗',()=>open(data.startUrl),'dossier-source'));
      const note=node('p','dossier-caption',data.method+(!isWeek?' '+data.monthMethod:''));
      content.replaceChildren(header,range);
      if(data.fallback)content.append(node('p','dossier-caption','原榜往期读数不足，本图展示'+data.label+'。'));
      const controls=node('div','lifetime-observation'),plot=node('div','lifetime-plot'),evidence=node('p','dossier-caption');
      evidence.hidden=true;
      const select=node('select',''),label=node('label','','观测'+(isWeek?'周':'月')+'　');
      select.setAttribute('aria-label',isWeek?'观测周':'观测月');
      for(let i=rows.length-1;i>=0;i--){
        const r=rows[i],option=node('option','',r.start+(isWeek?' 至 '+r.end:'')+(r.open?'（本期至今）':'')+(r.outside?' · 前50外':r.value==null?' · 缺记录':''));
        option.value=String(i);select.append(option);
      }
      let displayed=chosen;
      label.append(select);const measure=node('strong',''),link=action('观测来源 ↗',()=>open(rows[displayed]?.url),'dossier-source');
      function update(i){
        displayed=i;select.value=String(i);
        const row=rows[i],events=data.metric==='reviews' || data.metric==='tips';
        const prefix=events && data.coverage && !data.coverage.complete?'至少 ':row?.rounded?'约 ':'';
        const stamp=!events && row?.observedDay?'　·　'+row.observedDay+' 观测':'';
        measure.textContent=row?.outside?'已核实未列前 50'+stamp:row?.value==null?'这期缺少公开记录':
          prefix+format(row.value)+' '+data.unit+stamp+(row.open?'　·　本期至今':'');
        evidence.textContent=row?.evidence || '';evidence.hidden=!row?.evidence;
        link.hidden=!row?.url;
      }
      controls.append(label,measure,link);content.append(controls,plot,evidence,note);
      if(!known.length)plot.append(node('p','dossier-caption','尚未取得可核实的历史记录。'));
      else {
        const {svg,cursor}=chart(rows,chosen,update,i=>{chosen=i;});
        plot.append(svg);
        select.addEventListener('change',()=>cursor.select(Number(select.value)));
        if(known.length<rows.length)note.append(' 虚线仅连接已有记录，间隔内的数值未知。');
      }
      if(known.length===1)content.append(node('p','dossier-caption','目前核到一个周期的数值，图中标出该点。'));
      const c=data.coverage;
      if(c && (data.fallback || !c.complete)){
        const line=node('p','dossier-caption','公开记录已核 '+c.seen+(c.total!=null?' / '+c.total:'')+' 页'+(c.complete?'。':'，已读部分计数，缺记录的周期留空。'));
        if(c.undated)line.append(node('span','','　'+c.undated+' 条只显示相对时间，待核实发表日期。'));
        if(!c.allPages)line.append(action(c.issue?'重新核对':'继续读取',()=>void load(true),'dossier-source'));
        content.append(line);
      }
    }
    async function load(retry){
      if(pending)return;pending=true;
      try{
        status.textContent='正在核对公开往期记录…';
        if(retry)content.prepend(status);
        const result=await options.periods(retry);
        if(!options.current())return;
        if(result?.schema!=='reignix.bookstore.periods.v1' || result.bookId!==d.bookId || result.snapshotId!==d.snapshotId ||
            result.rank!==d.rank || !Array.isArray(result.weeks) || !result.weeks.length || !Array.isArray(result.months) || !result.months.length)throw Error('走势记录与打开的榜单作品不符。');
        data=result;grain ||= data.weeks.length>20?'months':'weeks';
        const weekly=data.weeks.filter(v=>v.value!=null || v.outside).length, monthly=data.months.filter(v=>v.value!=null || v.outside).length;
        if(grain==='months' && monthly<2 && weekly>1)grain='weeks';
        if(grain==='weeks' && weekly<2 && monthly>1)grain='months';
        draw();
      }catch(error){
        if(options.current()){status.textContent=error.message || '往期来源暂不可用。';status.append(action('重试',()=>void load(true),'dossier-source'));if(!status.parentNode)content.prepend(status);}
      }finally{pending=false;}
    }
    void load(false);return panel;
  }
  global.SJBookstorePeriodView={paint};
})(globalThis);
