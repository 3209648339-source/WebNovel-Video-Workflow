'use strict';

const { createHash } = require('node:crypto');
const { clean, normalized, page } = require('./qidian-publication.cjs');
const publisher = require('./qidian-publisher.cjs');

const cnDay = time => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const lookupUrl = title => 'https://weread.qq.com/web/search/books?keyword=' + encodeURIComponent(title);
const letters = value => normalized(value).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const sameTitle = (a, b) => normalized(a).replace(/\((?:同名(?:动画|电视剧|影视剧)原著)\)$/, '') === normalized(b);
const digest = value => createHash('sha256').update(value).digest('hex');
const whole = n => Number.isSafeInteger(n) && n >= 0;
const OBSERVATION_MAX_AGE = 75 * 60000;
function atTime(result, now) {
  if (!result || result.label === '追读人数') return null;
  const observed = Date.parse(result.observedAt);
  return result.day === cnDay(now) && observed <= now && now - observed <= OBSERVATION_MAX_AGE
    ? result : { ...result, stale:true };
}
const chapterName = value => letters(clean(value).replace(/^第\s*[\d零一二三四五六七八九十百千两]+\s*[章节回][\s：:、.]*/u, '').replace(/^\d{1,4}[、.：:\s]+/u, ''));
const bookIdPattern = /^[1-9]\d{3,14}$/;

function lookupQueries(book, knownQuery) {
  const title = book.title.trim();
  const prefix = title.split(/[：:]/u, 1)[0].trim();
  const plain = title.replace(/[\s！？!?，,。…《》]+/gu, '').trim();
  const queries = [...new Set([title, prefix.length >= 2 ? prefix : '', plain, book.author.trim()].filter(Boolean))];
  if (queries.includes(knownQuery)) return [knownQuery, ...queries.filter(q => q !== knownQuery)];
  return queries;
}

function pageState(html) {
  const state = html.match(/<script\b[^>]*>\s*window\.__INITIAL_STATE__\s*=\s*([\s\S]*?)\s*;?\s*<\/script>/i);
  if (!state) return null;
  try {
    const literal = state[1];
    if (literal[0] !== '{') return null;
    let depth = 0, quoted = false, end = 0;
    for (let i = 0; i < literal.length; i++) {
      const c = literal[i];
      if (quoted && c === '\\') i++;
      else if (c === '"') quoted = !quoted;
      else if (!quoted && c === '{') depth++;
      else if (!quoted && c === '}' && --depth === 0) { end = i + 1; break; }
    }
    return JSON.parse(literal.slice(0, end));
  } catch { return null; }
}

function searchCandidate(html, book, mobileDetail = false) {
  const source = pageState(html)?.searchBooksStoreModule?.bookInfos;
  if (!Array.isArray(source)) throw Error('微信读书搜索页未返回书目。');
  // The counter and its unit must both be visible in this specific edition's card.
  const matches = [];
  for (const item of html.matchAll(/<li\b[^>]*class="wr_bookList_item"[^>]*>([\s\S]*?)<\/li>/gi)) {
    const card = item[1];
    const field = key => clean(card.match(new RegExp('<p\\b[^>]*class="wr_bookList_item_' + key + '"[^>]*>([\\s\\S]*?)<\\/p>', 'i'))?.[1]);
    if (!sameTitle(field('title'), book.title) || normalized(field('author')) !== normalized(book.author)) continue;
    const anchor = card.match(/<a\b[^>]*class="wr_bookList_item_link"[^>]*>/i)?.[0];
    const target = anchor?.match(/\bhref="(\/web\/(reader|bookDetail)\/([a-z0-9]+))"/i);
    const label = card.match(/class="[^"]*\bwr_bookList_item_readingCountText\b[^"]*"[^>]*>\s*<span\b[^>]*class="wr_bookList_item_reading_number"[^>]*>([\d,，.万]+)<\/span>\s*人今日阅读\s*<\/span>/u)?.[1];
    if (!target || (!mobileDetail && (target[2] !== 'reader' || !label))) continue;
    const url = 'https://weread.qq.com/web/reader/' + target[3];
    const same = source.filter(r => r?.bookInfo?.readerLink === url && sameTitle(r.bookInfo.title, book.title) &&
      normalized(r.bookInfo.author) === normalized(book.author));
    if (same.length !== 1) continue;
    const { bookInfo: info, readingCount: count } = same[0];
    if (mobileDetail) {
      const sourceUrl = 'https://weread.qq.com/book-detail?type=1&v=' + target[3];
      if (info.deepLink === sourceUrl && bookIdPattern.test(String(info.bookId)) && info.format === 'txt' && info.type === 0)
        matches.push({editionId:String(info.bookId), url, sourceUrl, intro:field('desc')});
      continue;
    }
    if (!bookIdPattern.test(String(info.bookId)) || !whole(count)) continue;
    const number = label.replace(/[,，]/g, '');
    if (number.endsWith('万')) {
      const precision = number.includes('.') ? number.slice(number.indexOf('.') + 1,-1).length : 0;
      const shown = Number(number.slice(0,-1)) * 10 ** precision, scale = 10000 / 10 ** precision;
      if (![Math.round(count / scale), Math.floor(count / scale)].includes(Math.round(shown))) continue;
    } else if (!/^\d+$/.test(number) || Number(number) !== count) continue;
    matches.push({ editionId: String(info.bookId), url, count, intro: field('desc') });
  }
  return matches.length === 1 ? matches[0] : null;
}

function mobileReading(sharedPage, detailPage, book, candidate) {
  const reader = pageState(detailPage)?.reader;
  const info = reader?.bookInfo, count = reader?.readingStat?.readingCount;
  if (!info || info.readerLink !== candidate.url || info.deepLink !== candidate.sourceUrl ||
      String(info.bookId) !== candidate.editionId || !sameTitle(info.title,book.title) ||
      normalized(info.author) !== normalized(book.author) || info.type !== 0 || info.format !== 'txt' ||
      !synopsisAgrees(book.abstract,info.intro,true) || !whole(count)) return null;
  const title = sharedPage.match(/<div\b[^>]*class="new_bd_book_title"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const author = sharedPage.match(/<span\b[^>]*class="author_name_wrapper"[^>]*>(?:\s|<!--[\s\S]*?-->)*<span\b[^>]*>([^<>]+)<\/span>/i)?.[1];
  const intro = sharedPage.match(/<div\b[^>]*class="[^"]*\bnew_intro_raw\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1];
  if (!sameTitle(title,book.title) || normalized(author) !== normalized(book.author) || !synopsisAgrees(book.abstract,intro,true)) return null;
  for (const cell of sharedPage.split(/<div\b[^>]*class="horizontalReaderCoverPage_stats_item(?:\s[^"]*)?"[^>]*>/i).slice(1)) {
    const parts = cell.match(/^\s*<div\b[^>]*class="horizontalReaderCoverPage_stats_item_label"[^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class="horizontalReaderCoverPage_stats_item_data[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<div\b[^>]*class="horizontalReaderCoverPage_stats_item_desc"[^>]*>([\s\S]*?)<\/div>/i);
    if (!parts || clean(parts[1]) !== '阅读' || clean(parts[3]) !== '在读此书') continue;
    const value = normalized(parts[2]).match(/^([\d]+(?:\.\d+)?)(万?)人$/);
    if (!value) continue;
    const decimals = (value[1].split('.')[1] || '').length;
    if ((!value[2] && decimals) || decimals > 4) continue;
    const scale = (value[2] ? 10000 : 1) / 10 ** decimals, visible = Math.round(Number(value[1]) * 10 ** decimals);
    if (![Math.round(count / scale), Math.floor(count / scale)].includes(visible)) continue;
    return {provider:'微信读书',label:'在读此书',count,displayCount:value[1]+value[2],sourceUrl:candidate.sourceUrl,
      editionId:candidate.editionId,editionUrl:candidate.url.replace('/reader/', '/bookDetail/'),statisticWindow:'来源未注明统计周期'};
  }
  return null;
}

function synopsisAgrees(origin, text, allowTruncated = false) {
  const a = letters(origin), b = letters(text);
  if (a.length < 8 || b.length < 8) return false;
  const n = Math.min(allowTruncated && /(?:\.{3}|…)\s*$/.test(origin) ? 18 : 26, a.length);
  for (let i = 0; i <= a.length - n; i++) if (b.includes(a.slice(i, i + n))) return true;
  return false;
}

// A desktop result identifies the edition. The same edition's mobile book header labels the metric.
function shuqiEdition(html, book) {
  if (!/<title\b[^>]*>\s*搜索结果-书旗网\s*<\/title>/i.test(html)) throw Error('书旗未返回搜索结果页。');
  const ids = new Set();
  for (const hit of html.matchAll(/<a\b([^>]*\bclass="(?:bname|ellipsis)"[^>]*)>([\s\S]*?)<\/a>/gi)) {
    const id = hit[1].match(/\bhref="\/book\/([1-9]\d{3,14})\.html"/)?.[1];
    if (!id || normalized(hit[2]) !== normalized(book.title)) continue;
    const card = html.slice(hit.index + hit[0].length).split(/<\/li>|<a\b[^>]*class="(?:bname|ellipsis|book-cover)"/i,1)[0];
    const author = card.match(/<(?:div|p)\b[^>]*class="(?:bauthor|book-autor)"[^>]*>([\s\S]*?)<\/(?:div|p)>/i)?.[1];
    if (normalized(author).replace(/^作者[:：]/,'') === normalized(book.author)) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

function shuqiMetric(html, book, id, searchUrl, observedAt) {
  const state = pageState(html), alias = !state?.cover?.bookInfo?.data && Boolean(state?.h5book?.bookInfo?.data);
  const info = (alias ? state.h5book : state?.cover)?.bookInfo?.data;
  const cover = html.split(alias ? /class="query-page"/i : /class="cover-page"/i)[1]?.split(/<h2\b[^>]*>\s*内容简介/i)[0] || '';
  const title = normalized(cover.match(/<(p|h2)\b[^>]*class="bname"[^>]*>([\s\S]*?)<\/\1>/i)?.[2]);
  const author = cover.match(/<p\b[^>]*class="aname author"[^>]*>([\s\S]*?)<\/p>/i)?.[1];
  if (!info || String(info.bookId) !== id ||
      normalized(author) !== normalized(book.author) || normalized(info.bookName) !== normalized(book.title) ||
      normalized(info.authorName) !== normalized(book.author) || /有声|漫画|改编/.test(info.className || '') ||
      !synopsisAgrees(book.abstract, info.desc) || !whole(info.readingNum)) return null;
  // A cached page can cross midnight while its publisher timestamp still names the previous day.
  if (observedAt != null && info.serverTime != null) {
    const publisherTime = Number(info.serverTime);
    if (!Number.isSafeInteger(publisherTime) || publisherTime < 1 || publisherTime > 4102444800 ||
        !Number.isFinite(observedAt) || cnDay(publisherTime * 1000) !== cnDay(observedAt)) return null;
  }
  if (alias) {
    const reader = html.match(/<meta\b[^>]*property="og:novel:read_url"\s+content="([^"]+)"[^>]*>/i)?.[1];
    if (reader !== 'https://t.shuqi.com/reader/' + id) return null;
  }
  if (title !== normalized(book.title)) {
    if (!alias) return null;
    let heroes = info.heroName;
    if (typeof heroes === 'string') { try { heroes = JSON.parse(heroes); } catch { return null; } }
    if (!Array.isArray(heroes) || !heroes.length || !heroes.every(h=>typeof h?.name==='string' && h.name.trim()) ||
        title !== normalized(info.bookName+'('+heroes.map(h=>h.name).join('、')+')')) return null;
  }
  for (const cell of cover.matchAll(/<div\b[^>]*class="top-title"[^>]*>(\s*<span\b[^>]*>[\d.]+<\/span>\s*万?人)\s*<\/div>\s*<div\b[^>]*class="sub-title"[^>]*>([^<]*)<\/div>/gi)) {
    if (clean(cell[2]) !== '正在阅读') continue;
    const shown = normalized(cell[1]).match(/^([\d]+(?:\.\d+)?)(万?)人$/);
    if (!shown) continue;
    const decimals = (shown[1].split('.')[1] || '').length;
    if ((!shown[2] && decimals) || decimals > 4) continue;
    const scale = (shown[2] ? 10000 : 1) / 10 ** decimals;
    if (Math.round(info.readingNum / scale) !== Math.round(Number(shown[1]) * 10 ** decimals)) continue;
    const url = 'https://t.shuqi.com/book/' + id;
    return {provider:'书旗', label:'正在阅读', count:info.readingNum, displayCount:shown[1]+shown[2], editionId:id,
      sourceUrl:url, editionUrl:url, identityUrl:searchUrl, statisticWindow:'来源未注明统计周期'};
  }
  return null;
}

async function matchEdition(book, match, read, detailPage) {
  const sourceUrl = 'https://ubook.reader.qq.com/book-detail/' + match.editionId;
  if (!synopsisAgrees(book.abstract, match.intro, Boolean(match.sourceUrl))) return null;
  const [qq, wr] = await Promise.all([read(sourceUrl).catch(e => { if (e.status === 404) return ''; throw e; }),
    detailPage ?? read(match.url.replace('/reader/', '/bookDetail/'))]);
  const catalog = [...wr.matchAll(/<div\b[^>]*class="readerCatalog_list_item_title_text"[^>]*>([^<]+)<\/div>/gi)]
    .slice(0, 12).map(ch => chapterName(ch[1]));
  if (!qq) {
    const origin = await publisher.discover(book, read);
    const chapters = origin?.opening || [], opening = chapters[0];
    const start = catalog.indexOf(chapterName(opening?.title || ''));
    if (origin?.id !== book.id || chapters.length < 3 || !opening?.text || start < 0 ||
        !chapters.slice(0,3).every((ch,i) => catalog[start+i] === chapterName(ch.title))) return null;
    return {editionId:match.editionId,sourceUrl:origin.sourceUrl,sampleUrl:opening.sampleUrl,chapter:opening.title,
      openingHash:digest(letters(opening.text).slice(0,120))};
  }
  const json = qq.match(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
  const edition = json && JSON.parse(json[1])['@graph']?.find(item => item['@type'] === 'Book' && item.url === sourceUrl);
  if (!edition || String(edition.identifier?.value) !== match.editionId || !sameTitle(edition.name, book.title) ||
      normalized(edition.author?.name) !== normalized(book.author) ||
      !synopsisAgrees(book.abstract, edition.description, Boolean(match.sourceUrl))) return null;
  if (!/版权[：:]\s*起点中文网\s*<\/p>/.test(qq)) {
    const origin = await publisher.discover(book, read);
    if (origin?.id !== book.id || !origin.sourceUrl) return null;
  }
  const opening = qq.match(/<h1\b[^>]*class="detail-x__content-title"[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const preview = qq.match(/<div\b[^>]*class="detail-x__content-box"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const first = chapterName(opening || '');
  if (!first || letters(preview).length < 100 || !catalog.includes(first)) return null;
  // Compare the actual free opening with the publisher's linked public reader.
  const reader = [...qq.matchAll(/href="(?:https:)?\/\/ubook\.reader\.qq\.com\/book-read\/(\d+)\/([1-9]\d{0,7})"/g)]
    .find(link => link[1] === match.editionId);
  if (!reader) return null;
  const sampleUrl = 'https://book.qq.com/book-read/' + match.editionId + '/' + reader[2];
  const sample = await read(sampleUrl);
  const chapter = sample.match(/<h1\b[^>]*class="chapter-title"[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
  const body = sample.match(/<div\b[^>]*class="chapter-content isTxt"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const snippet = letters(preview).slice(0, 120);
  if (chapterName(chapter || '') !== first || !letters(body).includes(snippet)) return null;
  return { editionId: match.editionId, sourceUrl, sampleUrl, chapter: clean(opening), openingHash: digest(snippet) };
}

// Only admit explicitly named book-level reader statistics from the originating edition.
function nativeObservation(html, book) {
  const labels = ['在读人数','今日阅读人数','今日在读人数'];
  for (const script of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let value;
    try { value = JSON.parse(script[1]); } catch { continue; }
    const objects = Array.isArray(value) ? value : value['@graph'] || [value];
    for (const work of objects) {
      if (work?.['@type'] !== 'Book' || String(work.url || '').replace(/\/$/, '') !== book.url.replace(/\/$/, '') ||
          normalized(work.name) !== normalized(book.title) || normalized(work.author?.name || work.author) !== normalized(book.author)) continue;
      const entries = [work.interactionStatistic, work.additionalProperty].flat().filter(Boolean);
      for (const label of labels) {
        const p = entries.find(x => x.name === label && (x['@type'] === 'InteractionCounter' || x['@type'] === 'PropertyValue'));
        if(p?.startTime || p?.endTime || p?.temporalCoverage) continue;
        const count = p?.userInteractionCount ?? p?.value;
        if (whole(count)) return { provider:'起点', label, count, sourceUrl:book.url };
      }
    }
  }
  // Read only the book information header. Reader comments and recommendations mention other works.
  const canonical = [...html.matchAll(/<link\b[^>]*>/gi)].map(m=>m[0]).find(tag=>/\brel=["']canonical["']/i.test(tag));
  const canonicalUrl = canonical?.match(/\bhref=["']([^"']+)["']/i)?.[1];
  if (canonicalUrl?.replace(/\/$/,'') !== book.url.replace(/\/$/,'')) return null;
  const position = html.search(/\bclass=["']book-info(?:\s|["'])/);
  if (position < 0) return null;
  const header = html.slice(position, position+16000).split(/<div\b[^>]*class=["'](?:book-content|book-detail|book-intro|author-state|comment|like-more|rec-book)/i)[0];
  const heading = header.match(/<h1\b[^>]*>([\s\S]{1,2000}?)<\/h1>/i)?.[1] || '';
  const title = heading.match(/<em\b[^>]*>([^<]+)<\/em>/i)?.[1];
  const author = [...heading.matchAll(/<a\b[^>]*>([^<]+)<\/a>/gi)].map(m=>normalized(m[1]));
  if (normalized(title) !== normalized(book.title) || !author.includes(normalized(book.author))) return null;
  for (const block of header.matchAll(/<p\b[^>]*class=["']count(?:\s[^"']*)?["'][^>]*>([\s\S]*?)<\/p>/gi)) {
    for(const pair of block[1].matchAll(/<em\b[^>]*>([\d,]+)<\/em>\s*<cite\b[^>]*>\s*(人?在读|今日阅读人数|今日在读人数|在读人数)\s*<\/cite>/g)) {
      const count=Number(pair[1].replace(/,/g,''));
      if(whole(count)) return {provider:'起点',label:/^人?在读$/.test(pair[2])?'在读人数':pair[2],count,sourceUrl:book.url};
    }
  }
  return null;
}

class Readership {
  constructor(db, read = page, now = Date.now) {
    this.db = db;
    this.now = now;
    const paused = new Map();
    this.read = async url => {
      const host = new URL(url).hostname;
      if ((paused.get(host) || 0) > this.now()) throw Error('书城暂时限制读取。');
      try {
        const html = await read(url);
        if (/<title\b[^>]*>\s*(?:安全验证|访问验证|验证码中间页|人机验证|WAF拦截页面)\s*<\/title>/i.test(html)) {
          throw Object.assign(Error('书城暂时限制读取。'),{status:403});
        }
        return html;
      } catch (error) {
        if ([401,403,429].includes(error?.status)) paused.set(host,this.now()+5*60000);
        throw error;
      }
    };
    this.pending = new Map();
    this.nativeRetry = 0;
    this.nativeProbe = null;
    db.exec('CREATE TABLE IF NOT EXISTS qidian_readership (book_id TEXT PRIMARY KEY, identity TEXT NOT NULL, checked INTEGER NOT NULL, result TEXT, proof TEXT)');
    db.exec('CREATE TABLE IF NOT EXISTS qidian_reader_days (book_id TEXT NOT NULL, work TEXT NOT NULL, day TEXT NOT NULL, provider TEXT NOT NULL, metric TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(book_id,work,day,provider,metric))');
    db.exec('CREATE TABLE IF NOT EXISTS qidian_reader_checks (book_id TEXT PRIMARY KEY, identity TEXT NOT NULL, checked INTEGER NOT NULL, reason TEXT NOT NULL)');
  }
  identity(book) { return JSON.stringify([book.title, book.author, letters(book.abstract)]); }
  work(book) { return JSON.stringify([normalized(book.title), normalized(book.author)]); }
  history(book) {
    return this.db.prepare('SELECT payload FROM qidian_reader_days WHERE book_id=? AND work=? AND day>=? ORDER BY day DESC, provider, metric')
      .all(book.id,this.work(book),cnDay(this.now()-89*86400000)).map(row=>JSON.parse(row.payload)).filter(row=>row.label !== '追读人数');
  }
  cached(book) {
    const row = this.db.prepare('SELECT * FROM qidian_readership WHERE book_id=? AND identity=?').get(book.id, this.identity(book));
    if (!row) return null;
    const check = this.db.prepare('SELECT reason FROM qidian_reader_checks WHERE book_id=? AND identity=? AND checked=?')
      .get(book.id, row.identity, row.checked);
    let result = atTime(row.result && JSON.parse(row.result), this.now());
    if (!result) {
      // Older releases replaced an earlier verified counter with null after a search miss.
      const previous = this.db.prepare('SELECT payload FROM qidian_reader_days WHERE book_id=? AND work=? AND metric<>? ORDER BY observed DESC LIMIT 1')
        .get(book.id,this.work(book),'追读人数');
      if (previous) result = {...JSON.parse(previous.payload),stale:true};
    }
    return { checked:row.checked, result, reason:check?.reason || (result ? 'verified' : 'no_verified_counter'),
      proof:row.proof && JSON.parse(row.proof) };
  }
  async native(book) {
    if (this.nativeProbe) await this.nativeProbe;
    if (this.nativeRetry > this.now()) return null;
    const request = (async () => {
      try {
        const html = await this.read(book.url);
        const observation = nativeObservation(html, book);
        if (!observation && (!/<(?:title|h1)\b[^>]*>[^<]{1,250}<\/(?:title|h1)>/i.test(html) || /WAF拦截页面|访问被拒绝/.test(html)))
          this.nativeRetry = this.now() + 120000;
        return observation;
      } catch { this.nativeRetry = this.now() + 120000; return null; }
    })();
    this.nativeProbe = request;
    try { return await request; } finally { if (this.nativeProbe === request) this.nativeProbe = null; }
  }

  async syndicated(book, proof) {
    let reason = 'no_verified_counter';
    const checkedDetails = new Set();
    for (const query of lookupQueries(book, proof?.query)) {
      const url = lookupUrl(query);
      const search = await this.read(url);
      const candidate = searchCandidate(search,book) || searchCandidate(search,book,true);
      if (!candidate) continue;
      reason = 'edition_unconfirmed';
      if (!synopsisAgrees(book.abstract, candidate.intro, Boolean(candidate.sourceUrl))) continue;
      let result, detailPage;
      if (candidate.sourceUrl) {
        if (checkedDetails.has(candidate.url)) continue;
        checkedDetails.add(candidate.url);
        detailPage = await this.read(candidate.url.replace('/reader/', '/bookDetail/'));
        const info = pageState(detailPage)?.reader;
        // Unavailable titles can still have a public statistics card, with no text to identify its edition.
        if (!info?.chapterInfos?.length || info.bookInfo?.soldout === 1) continue;
        result = mobileReading(await this.read(candidate.sourceUrl), detailPage, book, candidate);
        if (!result) continue;
      } else {
        result = {provider:'微信读书', label:'今日阅读', count:candidate.count, editionId:candidate.editionId,
          sourceUrl:url, editionUrl:candidate.url};
      }
      const observed = this.now();
      if (proof?.editionId !== candidate.editionId || proof.url !== candidate.url || this.now() - proof.checked > 7 * 86400000) {
        proof = await matchEdition(book, candidate, this.read, detailPage);
        if (!proof) continue;
        Object.assign(proof, {url:candidate.url, checked:this.now()});
      }
      proof.query = query;
      return {proof, observed, reason:'verified', result:{...result,identityUrl:proof.sourceUrl,sampleUrl:proof.sampleUrl,chapter:proof.chapter}};
    }
    return {proof, observed:this.now(), reason, result:null};
  }

  async shuqi(book) {
    const searchUrl = 'https://www.shuqi.com/search?keyword=' + encodeURIComponent(book.title);
    const id = shuqiEdition(await this.read(searchUrl), book);
    if (!id) return null;
    const html = await this.read('https://t.shuqi.com/book/' + id);
    return shuqiMetric(html, book, id, searchUrl, this.now());
  }

  async measure(book, force = false, canStore = () => true) {
    if (!book.author) return null;
    const key = book.id + this.identity(book);
    if (this.pending.has(key)) return this.pending.get(key);
    const saved = this.cached(book);
    if (!force && saved && cnDay(saved.checked) === cnDay(this.now()) && this.now() - saved.checked < 300000) {
      if (!saved.result && saved.reason === 'source_unavailable') throw Error('读者人数来源暂时不可用。');
      return saved.result;
    }
    const job = (async () => {
      let proof = saved?.proof || null;
      const checks = [];
      let result = null;
      let observed = this.now();
      let reason = book.abstract ? 'no_verified_counter' : 'missing_synopsis';
      result = await this.native(book);
      observed = this.now();
      checks.push({provider:'起点', sourceUrl:book.url,
        outcome:result ? 'verified' : this.nativeRetry > observed ? 'source_unavailable' : 'no_verified_counter'});
      if (!result && book.abstract) {
        try {
          ({proof, observed, reason, result} = await this.syndicated(book, proof));
        } catch {
          reason = 'source_unavailable';
        }
        checks.push({provider:'微信读书', sourceUrl:result?.sourceUrl || lookupUrl(book.title), outcome:reason});
        if (!result) {
          let outcome;
          try {
            result = await this.shuqi(book);
            observed = this.now();
            outcome = result ? 'verified' : 'no_verified_counter';
          } catch {
            outcome = 'source_unavailable';
            reason = 'source_unavailable';
          }
          checks.push({provider:'书旗', sourceUrl:result?.sourceUrl || 'https://www.shuqi.com/search?keyword='+encodeURIComponent(book.title), outcome});
        }
      }
      proof = {...proof, checks};
      if (!result && saved?.result) result = {...saved.result, stale:true};
      const now = this.now();
      if (result && !result.stale) {
        reason = 'verified';
        Object.assign(result, { observedAt:new Date(observed).toISOString(), day:cnDay(observed) });
      }
      if (!canStore()) return null;
      this.db.exec('SAVEPOINT qidian_reader_measure');
      try {
        if (!canStore()) {
          this.db.exec('RELEASE qidian_reader_measure');
          return null;
        }
        this.db.prepare('INSERT INTO qidian_readership(book_id,identity,checked,result,proof) VALUES(?,?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET identity=excluded.identity,checked=excluded.checked,result=excluded.result,proof=excluded.proof WHERE excluded.checked>=qidian_readership.checked')
          .run(book.id, this.identity(book), now, result && JSON.stringify(result), proof && JSON.stringify(proof));
        this.db.prepare('INSERT INTO qidian_reader_checks VALUES(?,?,?,?) ON CONFLICT(book_id) DO UPDATE SET identity=excluded.identity,checked=excluded.checked,reason=excluded.reason WHERE excluded.checked>=qidian_reader_checks.checked')
          .run(book.id, this.identity(book), now, reason);
        if (result && !result.stale) this.db.prepare('INSERT INTO qidian_reader_days VALUES(?,?,?,?,?,?,?) ON CONFLICT(book_id,work,day,provider,metric) DO UPDATE SET observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=qidian_reader_days.observed')
          .run(book.id,this.work(book),result.day,result.provider,result.label,result.observedAt,JSON.stringify(result));
        this.db.exec('RELEASE qidian_reader_measure');
      } catch(e) { this.db.exec('ROLLBACK TO qidian_reader_measure; RELEASE qidian_reader_measure'); throw e; }
      if (!result && reason === 'source_unavailable') throw Error('读者人数来源暂时不可用。');
      return atTime(result, now);
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }
}
module.exports = { Readership, searchCandidate, matchEdition, nativeObservation, cnDay, shuqiMetric, pageState };
