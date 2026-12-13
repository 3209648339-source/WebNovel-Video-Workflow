'use strict';
const {day,validDay}=require('./qimao-ranking.cjs');
const plain=text=>String(text || '').replace(/<[^>]+>/g,'').replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&nbsp;/g,' ').trim();
const num=value=>Number.isSafeInteger(value) && value>=0;
const digits=value=>/^[1-9]\d{0,14}$/.test(String(value));
const field=(html,key)=>html.match(new RegExp('\\b'+key+'="([^"]*)"','i'))?.[1];
async function read(url,request=fetch) {
  const response=await request(url,{signal:AbortSignal.timeout(12000)});
  if(!response.ok)throw Error('公开页面 HTTP '+response.status);
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes.length>15_000_000)throw Error('公开页面过大。');
  const header=response.headers.get('content-type') || '';
  const prefix=new TextDecoder().decode(bytes.slice(0,5000));
  const charset=(header+' '+prefix).match(/charset\s*=\s*["']?(gb(?:k|2312|18030)|utf-?8)/i)?.[1];
  const encoding=/^gb/i.test(charset || '')?'gb18030':'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}
function catalogStart(html,book) {
  const body=html.match(/<i\b[^>]*class="page-data js-dataChapters"[^>]*>([\s\S]*?)<\/i>/i)?.[1];
  if(!body)return null;
  const data=JSON.parse(plain(body)), first=data.chapterList?.[0]?.volumeList?.[0];
  if(String(data.bookId)!==book.id || data.bookName!==book.title || data.authorName!==book.author || !digits(first?.chapterId))return null;
  const start=first.dateOpen?.slice(0,10);
  return validDay(start)?start:null;
}
function shuqiPage(html,book,page,url,checkedAt=Date.now()) {
  const info=html.match(/<i\b[^>]*class="page-data js-pageData"[^>]*>([\s\S]*?)<\/i>/i)?.[1];
  const identity=info && JSON.parse(plain(info));
  if(String(identity?.bookId)!==book.id || String(identity?.authorId)!==book.authorId || book.title && (identity.bookName!==book.title || identity.authorName!==book.author))throw Error('书旗书评目录的作品或作者不符。');
  const list=html.match(/<ul\b[^>]*class="[^"]*\bjs-commentList\b[^"]*"[^>]*>([\s\S]*?)<\/ul>/i)?.[1];
  if(list==null)throw Error('书旗未返回本书书评列表。');
  const active=plain(html.match(/<span\b[^>]*class="cp-wp-page active"[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
  const last=active==='尾页' && !html.includes('>下一页</a>');
  if(active && !last && (active==='首页'?1:Number(active))!==page)throw Error('书旗书评页码不符。');
  const pages=[...html.matchAll(/href="\/comment\?bookid=(\d+)&amp;authorid=(\d+)&amp;page=(\d+)"/gi)];
  if(pages.some(p=>p[1]!==book.id || p[2]!==book.authorId))throw Error('书旗书评页属于其他作品。');
  const all=[...list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
  if(!active && page>1 && (pages.length || all.length>20))throw Error('书旗书评末页范围不符。');
  let undated=0;
  const records=all.flatMap(([,entry])=>{
    const tag=entry.match(/<span\b[^>]*\bjs-goodComment\b[^>]*>/i)?.[0] || '';
    const id=field(tag,'data-mid'), bid=field(tag,'data-clog')?.match(/\bbid=(\d+)(?:$|[&])/i)?.[1];
    const stamp=plain(entry.match(/class="time"[^>]*>([\s\S]*?)<\/span>/i)?.[1]);
    let date=stamp.match(/^(\d{4}-\d\d-\d\d)(?:\s|$)/)?.[1];
    if(!date && /^(今天|昨天|前天)/.test(stamp))date=require('./qimao-ranking.cjs').offset(day(checkedAt),stamp.startsWith('今天')?0:stamp.startsWith('昨天')?-1:-2);
    const age=stamp.match(/^(\d+)\s*(小时|分钟)前$/);
    if(!date && age){const unit=age[2]==='小时'?3600000:60000;const recent=checkedAt-Number(age[1])*unit;
      if(day(recent)===day(recent-unit+1))date=day(recent);}
    if(!id || !/^[a-z0-9_-]{4,80}$/i.test(id) || bid!==book.id)throw Error('书旗书评身份无法核对。');
    if(!validDay(date)){undated++;return [];}
    return [{id,day:date,value:1,kind:'reviews',url}];
  });
  return {total:Math.max(page,...pages.map(p=>Number(p[3]))),records,undated};
}
function falooPage(html,book,page,url) {
  const pageTitle=plain(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]);
  if(page===1 && pageTitle==='书评_飞卢小说网' && new RegExp('\\bObjectSN\\s*=\\s*'+book.id+'\\b').test(html) && /共\s*0\s*页\s*0\s*条/.test(html))
    return {total:1,records:[],listed:0,visibleIds:[],undated:0};
  const forumTitle=pageTitle.match(/^(.+)书评_飞卢小说网$/)?.[1];
  const reciprocal=html.includes('//b.faloo.com/'+book.id+'.html');
  const alias=book.linkedForum && reciprocal && new RegExp('\\bObjectSN\\s*=\\s*'+book.id+'\\b').test(html);
  if(!forumTitle || forumTitle!==book.title && !alias ||
    !new RegExp('\\bObjectSN\\s*=\\s*'+book.id+'\\b','i').test(html) && !html.includes('/3_'+book.id+'_'))throw Error('飞卢讨论区与所选作品不符。');
  const countLabel=plain(html.match(/class=["']pagecount["'][^>]*>([\s\S]*?)<\//i)?.[1]);
  const total=Number(countLabel.match(/共\s*(\d+)\s*页/)?.[1] || 1);
  const listed=countLabel.match(/共\s*\d+\s*页\s*(\d+)\s*条/u)?.[1];
  const marker=plain(html.match(/class=["']pagelist_curr["'][^>]*>([\s\S]*?)<\//i)?.[1]);
  const active=marker.includes('首页')?1:Number(marker.match(/\[(\d+)\]/)?.[1] || 1);
  if(active!==page || total<page)throw Error('飞卢讨论区页码不符。');
  const records=[],visibleIds=[];
  let undated=0;
  for(const block of html.split(/<div\s+class=["']item_body["'][^>]*>/i).slice(1)){
    const entry=block.match(/class=["'](?:item_title|item_txt)["'][^>]*>[\s\S]*?<a\b[^>]*href=["'](?:https?:)?\/\/p\.faloo\.com\/3_(\d+)_(\d+)_0_1\.html["'][^>]*>([\s\S]*?)<\/a>/i);
    if(!entry || entry[1]!==book.id)throw Error('飞卢帖子不属于所选作品。');
    visibleIds.push(entry[2]);
    const title=plain(entry[3]), gift=title.match(/赏《([\s\S]+)》\s*([0-9,]+)\s*点\s*$/);
    const data=block.match(/"t"\s*:\s*2\s*,[\s\S]{0,350}?"money"\s*:\s*(\d+)/);
    const footer=plain(block.match(/class=["']item_footer2["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]);
    const noReplies=/class=["']item_reply["'][^>]*><\/span>\s*0条/u.test(block);
    const stamp=noReplies && validDay(footer)?footer:null;
    const source='https://p.faloo.com/3_'+book.id+'_'+entry[2]+'_0_1.html';
    if(data || gift){
      const value=Number(gift?.[2].replace(/,/g,''));
      if(!gift || gift[1]!==book.title && gift[1]!==forumTitle || !data || !num(value) || value!==Number(data[1])){undated++;continue;}
      records.push({id:entry[2],day:stamp,kind:'tips',value,url:source});
    }else if(!/自助广告及书荒互助区/.test(title)){
      records.push({id:entry[2],day:stamp,kind:'reviews',value:1,url:source});
    }
  }
  return {total,records,visibleIds,listed:listed==null?null:Number(listed),undated};
}
function falooPosted(html,book,id) {
  if(!new RegExp('\\bObjectSN\\s*=\\s*'+book.id+'\\b').test(html) || !new RegExp('\\bCommentID\\s*=\\s*'+id+'\\b').test(html))return null;
  const footer=html.match(/class=["']item_footer["'][^>]*>[\s\S]*?class=["']item_footer2["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const match=plain(footer).match(/^(\d{2}|\d{4})-(\d\d)-(\d\d)\s+\d\d:\d\d/);
  const date=match && (match[1].length===2?'20':'')+match[1]+'-'+match[2]+'-'+match[3];
  return validDay(date)?date:null;
}
function forumPage(text,book) {
  const result=JSON.parse(text);
  if(result.status===0 && /暂无|无.*帖/.test(result.msg || ''))return {records:[],next:''};
  if(result.status===1 && result.data?.ThreadList===null && !result.data.mark)return {records:[],next:''};
  if(result.status!==1 || !Array.isArray(result.data?.ThreadList))throw Error('纵横书圈列表暂未核实。');
  const records=[];
  for(const post of result.data.ThreadList){
    if(String(post.forumsId)!==book.forumId || !digits(post.threadId) || !Number.isSafeInteger(post.createTime) || post.createTime<946684800000)throw Error('纵横书评的作品或发帖日无法核实。');
    if(post.type!==0 || post.donateUnit>0)continue;
    records.push({id:String(post.threadId),day:day(post.createTime),kind:'reviews',value:1,url:'https://forum.zongheng.com/'+book.forumId+'/'+post.threadId+'.html'});
  }
  const next=result.data.mark;
  return {records,next:result.data.ThreadList.length && typeof next==='string' && next.length<300?next:''};
}
function pageUrl(book,page,cursor='') {
  if(book.platform==='shuqi')return 'https://www.shuqi.com/comment?bookid='+book.id+'&authorid='+book.authorId+'&page='+page;
  if(book.platform==='faloo')return 'https://p.faloo.com/m/3/'+book.id+(page===1?'':'/0/'+page)+'.html';
  const params=new URLSearchParams({bookId:book.id,forumId:book.forumId,forumType:'0'});
  if(cursor)params.set('mark',cursor);
  return 'https://forum.zongheng.com/api/forums/postlist?'+params;
}
module.exports={read,plain,digits,catalogStart,shuqiPage,falooPage,falooPosted,forumPage,pageUrl};
