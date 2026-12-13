'use strict';

const faloo = require('./faloo-ranking.cjs');
const shuqi = require('./shuqi-popularity.cjs');
const zongheng = require('./zongheng-ranking.cjs');
const SCHEMA = 'reignix.bookstore.position.v1';
const STORES = new Set(['shuqi','faloo','zongheng']);

function valid(args) {
  return STORES.has(args?.platform) && typeof args.scan === 'string' &&
    /^[a-zA-Z0-9-]{12,64}$/.test(args.scan) && Number.isInteger(args.position) &&
    args.position >= 1 && args.position <= 50 &&
    (args.platform !== 'zongheng' || ['api','html'].includes(args.format)) &&
    (args.platform !== 'shuqi' || ['boyhot','girlhot'].includes(args.channel) &&
      Number.isInteger(args.channelRank) && args.channelRank >= 1 && args.channelRank <= 50 &&
      /^shuqi-popularity-\d{4}-\d{2}-\d{2}-[a-f0-9]{20}$/.test(args.edition) &&
      typeof args.fetchedAt==='string' && args.fetchedAt.length<=32 && Number.isFinite(Date.parse(args.fetchedAt)));
}

// The publisher serves a whole page at a time. A new scan gets fresh pages,
// even if the previous scan happened to contain exactly the same titles.
function createReader({readFaloo, readShuqi, zonghengFetch=fetch, now=Date.now}) {
  const scans = new Map();
  const shuqiEditions = new Map();
  function pageFor(args, owner, key, read) {
    const time = now();
    for (const [key, scan] of scans) if (scan.expires <= time) scans.delete(key);
    const identity = JSON.stringify([owner,args.platform,args.scan]);
    let scan = scans.get(identity);
    if (!scan) {
      if(scans.size >= 256) scans.delete(scans.keys().next().value);
      scan = {pages:new Map(), expires:time+180000};
      scans.set(identity,scan);
    }
    if (!scan.pages.has(key)) scan.pages.set(key,read());
    return scan.pages.get(key);
  }
  const read = async (args, owner='desktop') => {
    if (!valid(args)) throw Error('逐本核对的书城或名次无效。');
    const {position,platform} = args;
    if (platform === 'shuqi') {
      const edition=shuqiEditions.get(args.edition+'@'+args.fetchedAt);
      if(!edition || now()-Date.parse(edition.fetchedAt)>600000) throw Error('书旗本轮官网人气观测已过期，请重新刷新。');
      // The combined rank and its exact popularity must come from the same completed
      // candidate scan. A second cover request can already belong to a different order.
      const measured=edition.items[position-1];
      const page = Math.ceil(args.channelRank / 10);
      const rankSourceUrl = shuqi.pageUrl(args.channel,page);
      const rows = await pageFor(args,owner,rankSourceUrl,async () => shuqi.boardRows(await readShuqi(rankSourceUrl),args.channel,page));
      const book = rows[(args.channelRank-1)%10];
      if(!measured || measured.id!==book.id || measured.title!==book.title || measured.author!==book.author ||
          measured.officialKind!==book.kind || measured.officialRank!==book.officialRank)
        throw Error('书旗官网分榜在核对期间变化，请重新刷新。');
      return {schema:SCHEMA,platform,id:book.id,title:book.title,author:book.author,rank:position,
        channel:book.kind,channelRank:book.officialRank,rankSourceUrl,value:measured.popularity,
        sourceUrl:measured.popularitySourceUrl,observedAt:measured.popularityObservedAt,total:edition.items.length};
    }
    if (platform === 'faloo') {
      function readPage(page, precedingCount) {
        const url = faloo.pageUrl(page);
        return pageFor(args, owner, url, async () => {
          const html = await readFaloo(url);
          return faloo.rows(html, page, new Date(now()).toISOString(), precedingCount);
        });
      }
      const first = await readPage(1, 0);
      const book = position <= first.length ? first[position - 1] :
        (await readPage(2, first.length))[position - first.length - 1];
      if (!book || book.rank !== position) throw Error('飞卢官网本轮缺少该名次的作品，请重新核对。');
      return {schema:SCHEMA,platform,id:book.id,title:book.title,author:book.author,rank:book.rank,value:book.weeklyRewards,
        sourcePage:book.sourcePage,sourceIndex:book.sourceIndex,
        sourceUrl:book.metricSourceUrl,observedAt:book.metricObservedAt,total:faloo.LIMIT};
    }
    const page = Math.ceil(position / 30);
    const offset = (position-1)%30;
    const rows = await pageFor(args,owner,args.format+page,() => zongheng.readPositionPage(page,30,args.format,zonghengFetch,now));
    const book = rows[offset];
    if (!book) throw Error('纵横新书榜的名次已变化，请重新核对。');
    return {...book,schema:SCHEMA,platform,value:book.popularity};
  };
  read.rememberShuqi=edition=>{
    if(!shuqi.valid(edition) || edition.stale || edition.error)return;
    const time=now();
    for(const [key,saved] of shuqiEditions)if(time-Date.parse(saved.fetchedAt)>600000)shuqiEditions.delete(key);
    if(shuqiEditions.size>=12)shuqiEditions.delete(shuqiEditions.keys().next().value);
    shuqiEditions.set(edition.id+'@'+edition.fetchedAt,edition);
  };
  return read;
}

module.exports = {SCHEMA,valid,createReader};
