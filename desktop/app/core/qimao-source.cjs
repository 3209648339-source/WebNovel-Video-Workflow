'use strict';
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const run=promisify(execFile);
const publicPath=/^https:\/\/www\.qimao\.com\/(?:paihang\/(?:boy|girl)\/hot\/date\/|qimaoapi\/api\/rank\/book-list\?is_girl=[01]&rank_type=1&date_type=1&page=[1-9]\d?|shuku\/[1-9]\d{0,16}(?:-[1-9]\d{0,16})?\/|qimaoapi\/api\/book\/chapter-list\?book_id=[1-9]\d{0,16})$/;
async function read(url){
  if(!publicPath.test(url))throw Error('七猫公开来源地址无效。');
  // The CDN serves folded response headers that some Node HTTP clients reject.
  const exe=process.platform==='win32'?require('node:path').join(process.env.SystemRoot || 'C:\\Windows','System32','curl.exe'):'curl';
  const {stdout}=await run(exe,['-q','--silent','--show-error','--proto','=https','--max-time','12','--retry','1','--retry-max-time','12','--max-filesize','4194304',
    '--write-out','\n%{http_code}\t%header{date}',url],{encoding:'utf8',timeout:24000,maxBuffer:4259840,windowsHide:true});
  const split=stdout.lastIndexOf('\n'),[status,date]=stdout.slice(split+1).split('\t');
  if(status!=='200')throw Error('七猫公开页面返回 HTTP '+status+'。');
  return {url,text:stdout.slice(0,split),sourceDate:date?.trim() || null};
}
module.exports={read};
