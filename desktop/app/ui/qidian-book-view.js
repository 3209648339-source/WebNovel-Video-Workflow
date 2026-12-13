(function (global) {
  'use strict';
  function paint(dialog,detail,controls) {
    const profile=detail.profile;
    let viewEpoch=0;
    const refs=new Map((profile?.catalogOpening||[]).map(ch=>[ch.number,ch]));
    for(const ch of detail.chapters)refs.set(ch.number,ch);
    const boardLabel=({'daily-month-votes':'起点本日月票（已核作品）','monthly-votes':'起点本月月票榜','weekly-recom':'起点周推荐榜'})[detail.boardKind] || '起点畅销榜';
    const dossier={...detail,creationStatus:detail.status,words:profile?.words,chapterTotal:profile?.totalChapters,
      latestChapter:[profile?.latest,profile?.updatedAt].filter(Boolean).join('　'),topics:detail.tags || [],bookstoreUrl:detail.url,
      boardLabel,
      members:[{label:boardLabel,rank:detail.rank,sourceUrl:detail.rankUrl || detail.sourceUrl}],
      related:detail.related.map(row=>({...row,bookId:row.id,reason:row.category})),
      chapters:[...refs.values()].sort((a,b)=>a.number-b.number).map(ch=>({n:ch.number,title:ch.title,words:ch.words,sample:ch.text,url:ch.url,
        provider:ch.provider,sourceStatus:ch.provider,sampleScope:ch.sampleScope,sourceUrl:ch.sourceUrl || ch.url})),
      openingIssue:detail.chapters.length===3?'':'当前可核对的公开试读 '+detail.chapters.length+'/3 章'};
    function display(supplied,suppliedComplete=[]){
      const epoch=++viewEpoch;
      const covered=[1,2,3].filter(n=>suppliedComplete[n-1] || dossier.chapters.find(ch=>ch.n===n)?.sample).length;
      global.SJFanqieBookView.paint(dialog,{...dossier,supplied,suppliedComplete,openingIssue:covered===3?'':dossier.openingIssue},
        {...controls,current:()=>epoch===viewEpoch && controls.current(),open:controls.openSource,openRelated:controls.related});
      const section=dialog.querySelector('.dossier-opening-notes')?.parentNode;
      if(!section || covered===3)return;
      const form=document.createElement('details');
      form.className='qd-opening';
      const header=document.createElement('summary');
      header.textContent='补充有权使用的开篇原文';
      form.append(header);
      const missing=[1,2,3].filter(n=>!suppliedComplete[n-1] && !dossier.chapters.find(ch=>ch.n===n)?.sample);
      const full=[];
      const inputs=missing.map(n=>{
        const label=document.createElement('label'),input=document.createElement('textarea');
        label.textContent='第 '+n+' 章';input.maxLength=12000;input.rows=3;input.value=supplied?.[n-1]||'';
        const checkLabel=document.createElement('label'),check=document.createElement('input');
        check.type='checkbox';check.checked=Boolean(suppliedComplete[n-1]);
        checkLabel.append(check,document.createTextNode('含本章完整正文及章末'));
        full.push(check);label.append(input);form.append(label,checkLabel);return input;
      });
      const submit=document.createElement('button'),message=document.createElement('p');
      submit.className='subtle';submit.type='button';submit.dataset.accessView='true';submit.textContent='分析所填章节';
      message.setAttribute('role','status');
      submit.addEventListener('click',()=>{
        const text=Array.from(supplied || ['','','']);
        const filled=inputs.map(i=>i.value.trim());
        missing.forEach((n,i)=>{text[n-1]=filled[i];});
        if(!filled.some(Boolean)||filled.some(s=>s.length>0&&s.length<100)){message.textContent='每个填写的章节需要至少 100 字。';return;}
        const complete=Array.from(suppliedComplete);
        missing.forEach((n,i)=>{complete[n-1]=Boolean(filled[i] && full[i].checked);});
        if(controls.current())display(text,complete);
      });
      form.append(submit,message);section.append(form);
    }
    display();
  }
  global.SJQidianBookView={paint};
})(window);
