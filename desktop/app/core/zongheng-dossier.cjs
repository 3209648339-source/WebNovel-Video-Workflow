'use strict';

const { createHash } = require('node:crypto');
const { plain } = require('./qimao-ranking.cjs');
const { editionCover } = require('./book-cover-image.cjs');
const rank = require('./zongheng-ranking.cjs');

const SCHEMA = 'reignix.zongheng.dossier.v3';
const SAMPLE_LIMIT = 2200;
const SAMPLE_FRESH_MS = 15 * 60_000;
const SAMPLE_MAX_AGE_MS = 7 * 86_400_000;
const SAMPLE_CACHE_LIMIT = 900;
const DIRECTORY = 'https://book.zongheng.com/showchapter/';
const READER = 'https://read.zongheng.com/chapter/';
const sameTitle = (a, b) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
const catalogUrl = (id) => DIRECTORY + id + '.html';
const chapterUrl = (id, chapter) => READER + id + '/' + chapter + '.html';
const authorHost = 'https://home.zongheng.com';
const nonStoryVolume = /^(?:作品相关(?:(?:及|和|与)后记)?|作者公告|作品公告|公告|作者的话|请假说明|上架感言|完本感言|后记)$/u;
const authorNotice = /^(?:请假条|请假通知|请假说明|上架感言|完本感言|新书感言|作者的话|作者公告|上架公告|新书公告|停更公告|更新公告|公告)(?:$|[\s，。！!：:？?、；;—-])/u;
const prologue = /^(?:楔子|序章|引子)(?:$|[\s，。！!：:、·—-])/u;

function attributes(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    .map(([, key, a, b]) => [key.toLowerCase(), plain(a ?? b)]));
}

function literal(book, key, bindings = new Map()) {
  const value = book.match(new RegExp('(?:^|[,{}])' + key + ':("(?:[^"\\\\]|\\\\.)*"|[\\w$]+)(?=[,}]|$)'))?.[1];
  if (!value) return '';
  try { return JSON.parse(value); } catch { return bindings.get(value) ?? ''; }
}

function nuxtBindings(html) {
  const script = html.match(/<script[^>]*>window\.__NUXT__=\(function\(([a-z\w$]+(?:,[a-z\w$]+)*)\)\{[\s\S]*?\}\}\(([^]*?)\)\);?<\/script>/i);
  if (!script) return new Map();
  try {
    const keys = script[1].split(',');
    const values = JSON.parse('[' + script[2] + ']');
    if (keys.length === values.length) return new Map(keys.map((key, index) => [key, values[index]]));
  } catch { /* Public SSR values may also be inline. */ }
  return new Map();
}

function localTimestamp(value) {
  const match = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!match || !rank.validDay(match[1])) return '';
  const iso = match[1] + 'T' + match[2] + ':' + (match[3] || '00') + '+08:00';
  return Number.isFinite(Date.parse(iso)) ? iso : '';
}

function paragraphs(html) {
  return [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map(([, value]) => plain(value)).filter(Boolean).join('\n');
}

function extractSample(body) {
  if (body.length <= SAMPLE_LIMIT) return { sample: body, sampleScope: 'full' };
  const middle = Math.floor(body.length / 2);
  return { sample: body.slice(0, 800) + '\n〔中段节选〕\n' + body.slice(middle - 250, middle + 250) +
    '\n〔章末节选〕\n' + body.slice(-850), sampleScope: 'excerpts' };
}

function metadata(html) {
  return new Map([...html.matchAll(/<meta\s[^>]*>/g)].map(([tag]) => attributes(tag))
    .map((tag) => [tag.name || tag.property, tag.content || '']));
}

function profile(html, id, observedAt) {
  const url = rank.bookUrl(id);
  const meta = metadata(html);
  const title = meta.get('og:novel:book_name');
  const author = meta.get('og:novel:author');
  if (!title || !author || ![url, url.replace('https:', '')].includes(meta.get('og:novel:read_url'))) {
    throw Error('纵横官方作品页未能核实书号、书名和作者。');
  }
  const book = html.match(/\bdetailBook:\{book:\{([\s\S]*?)\},(?:cateFineName|author|isFollow|bookFans|source|vote)/)?.[1] ||
    html.match(/\bdetailBook:\{book:\{([\s\S]*?)\},/)?.[1] || '';
  const bindings = nuxtBindings(html);
  const verifiedBookData = String(literal(book, 'bookId', bindings)) === id;
  const officialCount = (key) => {
    const value = literal(book, key, bindings);
    return verifiedBookData && Number.isSafeInteger(value) && value >= 0 ? value : null;
  };
  const words = officialCount('totalWords');
  const wordLabel = html.match(/<span\b[^>]*>\s*(\d+(?:\.\d+)?)\s*<\/span>\s*<i\b[^>]*>(万?)字数\s*<\/i>/);
  const cover = meta.get('og:image') || '';
  const latestChapter = meta.get('og:novel:latest_chapter_name') || '';
  const tags = book.match(/,keyWordList:(\[(?:"(?:[^"\\]|\\.)*"\s*,?\s*)*\])/u)?.[1];
  let topics = [];
  try { if (tags) topics = JSON.parse(tags).filter((tag) => tag && tag.length < 40).slice(0, 16); } catch { /* The profile remains usable without keywords. */ }
  const stringLiteral = (key) => String(literal(book, key, bindings) || '');
  const abstract = plain(stringLiteral('description').replace(/<br\s*\/?>/gi, '\n'));
  const firstLink = [...html.matchAll(/<a\s([^>]+)>\s*立即阅读\s*<\/a>/g)].map(([, tag]) => attributes(tag).href)
    .find((href) => href && new RegExp('^(?:https:)?//read\\.zongheng\\.com/chapter/' + id + '/[1-9]\\d{1,15}\\.html$').test(href));
  const firstId = firstLink?.match(/\/(\d+)\.html$/)?.[1];
  const updatedAt = meta.get('og:novel:update_time') || '';
  const latestHref = (meta.get('og:novel:latest_chapter_url') || '').replace(/^\/\//, 'https://');
  const latestChapterUrl = new RegExp('^https://read\\.zongheng\\.com/chapter/' + id + '/[1-9]\\d{1,15}\\.html$').test(latestHref) ? latestHref : '';
  const wordsLabel = wordLabel ? wordLabel[1] + wordLabel[2] + '字' : '';
  const statistics = [['总点击', 'totalClick', '次'], ['总推荐', 'totalRecCount', '票'], ['周推荐', 'weekRecCount', '票']].flatMap(([label, key, unit]) => {
    const value = officialCount(key);
    const printed = new RegExp('>(?:万)?' + label + '\\s*</i>').test(html);
    return printed && value != null ? [{ label, value, unit }] : [];
  });
  const authorLink = [...html.matchAll(/<a\s([^>]+)>([^<]*?)<\/a>/g)].map(([, tag, name]) => [attributes(tag).href, plain(name)])
    .find(([href, name]) => name === author && /^(?:https:)?\/\/home\.zongheng\.com\/show\/userInfo\/[1-9]\d{1,15}\.html$/.test(href || ''));
  const authorId = authorLink?.[0].match(/\/(\d+)\.html$/)?.[1];
  return {
    platform: 'zongheng', platformName: '纵横中文网', bookId: id, title, author, abstract,
    category: meta.get('og:novel:category') || '', creationStatus: meta.get('og:novel:status') || '', topics, latestChapter, latestChapterUrl,
    url, bookstoreUrl: url, profileObservedAt: observedAt, words,
    coverUrl: rank.coverUrl(cover),
    stats: { wordCount: words, wordCountLabel: wordsLabel, updatedAt, latestChapter, latestChapterUrl },
    profile: { provider: '纵横中文网', sourceUrl: url, checkedAt: observedAt, wordsLabel, statistics },
    createdDay: verifiedBookData && rank.validDay(stringLiteral('createTime').slice(0,10)) ? stringLiteral('createTime').slice(0,10) : null,
    forumId: verifiedBookData ? html.match(/\bdetailForumsInfoBookId:([1-9]\d*)[,}]/)?.[1] : null,
    authorId, firstId, firstTitle: verifiedBookData ? stringLiteral('firstChapterName') : '',
    firstPreview: verifiedBookData ? paragraphs(stringLiteral('firstChapterContent')).slice(0, SAMPLE_LIMIT) : ''
  };
}

function directory(html, book) {
  const identity = html.match(/<div\b[^>]*class="book-meta"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '';
  const title = plain(identity.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]);
  const author = plain(identity.match(/作者：<\/i>\s*<a\b[^>]*>([\s\S]*?)<\/a>/)?.[1]);
  const bookPath = 'https://book.zongheng.com/book/' + book.bookId + '.html';
  if (title !== book.title || author !== book.author || !html.includes('href="' + bookPath + '"')) {
    throw Error('纵横目录与作品页的身份不一致。');
  }
  const seen = new Set();
  const entries = [];
  let sectionStart = 0;
  for (const listMatch of html.matchAll(/<ul\b[^>]*class="chapter-list\b[^\"]*"[^>]*>([\s\S]*?)<\/ul>/g)) {
    const [listMarkup, list] = listMatch;
    const heading = html.slice(sectionStart, listMatch.index).match(/<em\b[^>]*class="v-line"[^>]*>\s*<\/em>([\s\S]*?)<em\b[^>]*class="count"/i)?.[1];
    const auxiliaryVolume = nonStoryVolume.test(plain(heading).replace(/\s+/g, ''));
    sectionStart = listMatch.index + listMarkup.length;
    for (const [, rawAttrs, body] of list.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/g)) {
      const link = body.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/);
      const attrs = attributes(link?.[1] || '');
      const id = attrs.href?.match(new RegExp('^https://(?:book|read)\\.zongheng\\.com/chapter/' + book.bookId + '/([1-9]\\d{1,15})\\.html$'))?.[1];
      const name = plain(link?.[2]);
      if (!id || !name || seen.has(id)) throw Error('纵横目录存在无效或重复章节。');
      seen.add(id);
      const chapterWords = Number(attrs.title?.match(/字数[：:]\s*(\d+)/)?.[1]);
      const updatedAt = localTimestamp(attrs.title?.match(/更新时间[：:]\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)/)?.[1]);
      entries.push({ id, title: name, url: chapterUrl(book.bookId, id),
        auxiliary: auxiliaryVolume || authorNotice.test(name),
        words: Number.isSafeInteger(chapterWords) && chapterWords > 0 ? chapterWords : null,
        ...(updatedAt && { updatedAt }),
        free: !attributes(rawAttrs).class?.split(/\s+/).includes('vip') && !/<i\b[^>]*\b(?:icon-lock|chapter-lock)\b/i.test(body) });
    }
  }
  let start = book.firstId ? entries.findIndex((entry) => entry.id === book.firstId) :
    entries.findIndex(entry=>!entry.auxiliary);
  if (start < 0 || entries.length > 30_000) {
    throw Error('纵横目录未能确认开篇顺序。');
  }
  for (let i = start - 1; i >= 0; i--) {
    if (entries[i].auxiliary) continue;
    if (!prologue.test(entries[i].title)) break;
    start = i;
  }
  return entries.slice(start).filter((entry) => !entry.auxiliary).map(({ auxiliary, ...entry }, index) => ({ ...entry, n: index + 1 }));
}

function chapterSample(html, book, chapter) {
  const meta = metadata(html);
  const reader = html.match(/<div\b[^>]*id="Jcontent"[^>]*>/i)?.[0] || '';
  const title = plain(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  if (meta.get('og:novel:book_name') !== book.title || ![chapter.url, chapter.url.replace('https:', '')].includes(meta.get('og:novel:read_url')) ||
    attributes(reader)['data-chapterid'] !== chapter.id || !title.replace(/\s+/g, '').includes(chapter.title.replace(/\s+/g, ''))) return '';
  const body = html.match(/<div\b[^>]*class="content"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const sample = paragraphs(body);
  return sample.length >= 80 ? sample : '';
}

const sampleTables = new WeakSet();
function initSampleCache(db) {
  if (sampleTables.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS zongheng_chapter_samples (
    book TEXT NOT NULL, chapter TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, chapter_title TEXT NOT NULL,
    at TEXT NOT NULL, sample TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(book,chapter));
    CREATE INDEX IF NOT EXISTS zongheng_sample_age ON zongheng_chapter_samples(at);
    CREATE TABLE IF NOT EXISTS zongheng_opening_directory (
      book TEXT PRIMARY KEY,title TEXT NOT NULL,author TEXT NOT NULL,at TEXT NOT NULL,entries TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS zongheng_publication_directory (
      book TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL);`);
  sampleTables.add(db);
}

function publishDirectory(db, book, entries, observedAt) {
  if (!entries.length) return;
  const days = new Map();
  for (const chapter of entries) {
    if (!chapter.updatedAt || Date.parse(chapter.updatedAt) > Date.parse(observedAt)) continue;
    const date = chapter.updatedAt.slice(0, 10);
    if (date < rank.offset(rank.day(observedAt), -97)) continue;
    const total = days.get(date) || { day: date, published: 0, publishedWords: 0 };
    total.published++;
    total.publishedWords = chapter.words != null && total.publishedWords != null ? total.publishedWords + chapter.words : null;
    days.set(date, total);
  }
  db.prepare(`INSERT INTO zongheng_publication_directory VALUES(?,?,?,?,?) ON CONFLICT(book) DO UPDATE SET
    title=excluded.title,author=excluded.author,observed=excluded.observed,payload=excluded.payload
    WHERE excluded.observed>=zongheng_publication_directory.observed`).run(book.bookId, book.title, book.author, observedAt, JSON.stringify([...days.values()]));
  db.prepare('DELETE FROM zongheng_publication_directory WHERE observed<?').run(new Date(Date.parse(observedAt) - 97 * 86_400_000).toISOString());
}

function publications(db, id, history, book, now) {
  initSampleCache(db);
  const row = db.prepare('SELECT title,author,observed,payload FROM zongheng_publication_directory WHERE book=?').get(id);
  if (!row || book && (row.title !== book.title || row.author !== book.author) || Date.parse(row.observed) > now()) return [];
  const from = rank.offset(history.end, 1 - history.days);
  return JSON.parse(row.payload).filter((p) => p.day >= from && p.day <= history.end).sort((a, b) => a.day.localeCompare(b.day))
    .map((p) => ({ ...p, sourceUrl: catalogUrl(id), observedAt: row.observed, publicationBasis: 'chapter-update' }));
}

function cachedSample(db, book, chapter, time) {
  const prior = db.prepare(`SELECT at,sample,scope FROM zongheng_chapter_samples
    WHERE book=? AND chapter=? AND title=? AND author=? AND chapter_title=?`)
    .get(book.bookId, chapter.id, book.title, book.author, chapter.title);
  if (!prior || !['full', 'excerpts'].includes(prior.scope) || prior.sample.length < 80 || prior.sample.length > SAMPLE_LIMIT) return null;
  const age = time - Date.parse(prior.at);
  return age >= 0 && age <= SAMPLE_MAX_AGE_MS ? { sample: prior.sample, sampleScope: prior.scope, sampleObservedAt: prior.at, age } : null;
}

function savedOpening(db, bookId, identity, now) {
  if (!identity) return [];
  initSampleCache(db);
  return db.prepare(`SELECT chapter AS id,chapter_title AS title,scope AS sampleScope,at AS sampleObservedAt,sample
    FROM zongheng_chapter_samples WHERE book=? AND title=? AND author=? AND at BETWEEN ? AND ? ORDER BY at DESC LIMIT 3`)
    .all(bookId,identity.title,identity.author,new Date(now-SAMPLE_MAX_AGE_MS).toISOString(),new Date(now).toISOString())
    .map(c=>({...c,sourceUrl:chapterUrl(bookId,c.id)}));
}

function supplementOpening(db, detail, remote, now) {
  if (!detail.catalogObservedAt || !Array.isArray(remote?.savedOpening) || remote.bookId!==detail.bookId ||
      remote.identity?.title!==detail.title || remote.identity?.author!==detail.author) return detail;
  const imported=[];
  const chapters=detail.chapters.map(ch=>{
    if (ch.sample || ch.readStatus==='locked') return ch;
    const s=remote.savedOpening.find(row=>row?.id===ch.id && row.title===ch.title && row.sourceUrl===ch.url);
    if (!s || !['excerpts','full'].includes(s.sampleScope) || typeof s.sample!=='string' || s.sample.length<80 ||
        s.sample.length>SAMPLE_LIMIT || !(Date.parse(s.sampleObservedAt)<=now && Date.parse(s.sampleObservedAt)>=now-SAMPLE_MAX_AGE_MS)) return ch;
    imported.push(ch.n);
    db.prepare(`INSERT INTO zongheng_chapter_samples VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(book,chapter) DO UPDATE SET
      title=excluded.title,author=excluded.author,chapter_title=excluded.chapter_title,at=excluded.at,sample=excluded.sample,scope=excluded.scope
      WHERE excluded.at>=zongheng_chapter_samples.at`).run(detail.bookId,ch.id,detail.title,detail.author,ch.title,s.sampleObservedAt,s.sample,s.sampleScope);
    return {...ch,sample:s.sample,sampleScope:s.sampleScope,sampleObservedAt:s.sampleObservedAt,sourceUrl:ch.url,publicPreview:true,readStatus:'verified',sampleCached:true};
  });
  if (!imported.length) return detail;
  const ids=chapters.filter(c=>c.sample).map(c=>c.id);
  return {...detail,chapters,openingCheck:{checkedAt:new Date(now).toISOString(),chapterIds:ids},
    openingIssue:'已取得公开开篇 '+ids.length+'/3 章，其中第 '+imported.join('、')+' 章沿用服务端核实的原文。'};
}

async function readOpening(db, base, chapter, read, now, force) {
  const previous = cachedSample(db, base, chapter, now());
  function reuse() {
    const { age, ...evidence } = previous;
    return { ...chapter, ...evidence, sourceUrl: chapter.url, publicPreview: true, readStatus: 'verified', sampleCached: true };
  }
  if (!force && previous && previous.age < SAMPLE_FRESH_MS) return reuse();
  let limited = false;
  let body = '';
  try {
    body = chapterSample(await read(chapter.url), base, chapter);
  } catch (error) {
    limited = /(?:HTTP\s+)?(?:403|405|429)\b|需要访问验证/.test(error.message);
  }
  if (body) {
    const evidence = extractSample(body);
    const sampleObservedAt = new Date(now()).toISOString();
    db.prepare(`INSERT INTO zongheng_chapter_samples VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(book,chapter) DO UPDATE SET
      title=excluded.title,author=excluded.author,chapter_title=excluded.chapter_title,at=excluded.at,sample=excluded.sample,scope=excluded.scope
      WHERE excluded.at>=zongheng_chapter_samples.at`)
      .run(base.bookId, chapter.id, base.title, base.author, chapter.title, sampleObservedAt, evidence.sample, evidence.sampleScope);
    return { ...chapter, ...evidence, sampleObservedAt, sourceUrl: chapter.url, publicPreview: true, readStatus: 'verified' };
  }
  if (previous) return reuse();
  if (chapter.n === 1 && chapter.id === base.firstId && sameTitle(base.firstTitle, chapter.title) && base.firstPreview.length >= 80) {
    return { ...chapter, sample: base.firstPreview, sampleScope: 'opening-only', sampleObservedAt: base.profileObservedAt,
      sourceUrl: base.bookstoreUrl, publicPreview: true, readStatus: 'verified' };
  }
  return { ...chapter, sample: '', readStatus: limited ? 'limited' : 'unavailable' };
}

async function authorProfile(book, read, fetchImpl, now) {
  if (!book.authorId) return null;
  const sourceUrl = authorHost + '/people/' + book.authorId;
  const profile = { name: book.author, sourceUrl, observedAt: book.profileObservedAt, works: [] };
  if (!fetchImpl) return profile;
  const [page, listed] = await Promise.allSettled([read(sourceUrl), rank.readAuthorWorks(book.authorId, fetchImpl)]);
  if (page.status === 'fulfilled') {
    const title = plain(page.value.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1]);
    if (title !== book.author + '的主页 - 纵横中文网') return null;
    profile.observedAt = new Date(now()).toISOString();
    const bio = plain(page.value.match(/<div\b[^>]*class="uintro"[^>]*>[\s\S]*?简介：<\/span>([\s\S]*?)<\/div>/)?.[1]);
    if (bio) profile.biography = bio.slice(0, 600);
  }
  if (listed.status === 'fulfilled' && listed.value.some((entry) => String(entry?.bookId) === book.bookId && entry?.bookName === book.title)) {
    const seen = new Set([book.bookId]);
    profile.works = listed.value.flatMap((entry) => {
      const id = String(entry?.bookId ?? '');
      const name = typeof entry?.bookName === 'string' ? entry.bookName.trim() : '';
      if (!/^[1-9]\d{1,15}$/.test(id) || !name || seen.has(id)) return [];
      seen.add(id);
      return [{ bookId: id, title: name.slice(0, 160), author: book.author, url: rank.bookUrl(id) }];
    }).slice(0, 15);
    profile.worksObservedAt = new Date(now()).toISOString();
  }
  return profile;
}

function rankedBook(row) {
  return {
    platform:'zongheng', platformName:'纵横中文网', bookId:row.bookId, title:row.title, author:row.author,
    abstract:row.abstract || '', category:row.category || '', bookstoreUrl:row.url, url:row.url,
    coverUrl:row.coverUrl || '', creationStatus:row.creationStatus || '', latestChapter:row.latestChapter || '',
    latestChapterUrl:row.latestChapterUrl || '', topics:[], stats:{}, firstPreview:'', profileObservedAt:null,
    profile:{provider:rank.NAME, sourceUrl:row.sourceUrl, checkedAt:row.rankObservedAt, wordsLabel:row.wordCountLabel || '', statistics:[]}
  };
}

async function materials(db, id, read, now, force, fetchImpl, row) {
  const sourceUrl = catalogUrl(id);
  const [p, c] = await Promise.allSettled([read(rank.bookUrl(id)), read(sourceUrl)]);
  let base;
  if (p.status === 'fulfilled') {
    try { base=profile(p.value,id,new Date(now()).toISOString()); }
    catch (error) { if (!row) throw error; }
  }
  if (!base) {
    if (!row) throw p.reason;
    base=rankedBook(row);
  }
  if (row && (row.title!==base.title || row.author!==base.author)) throw Error('纵横榜单与作品页身份不一致。');
  let entries = [];
  let catalogIssue = c.status === 'rejected' ? c.reason.message : '';
  if (!catalogIssue) {
    try { entries = directory(c.value, base); }
    catch (error) { catalogIssue = error.message; }
  }
  initSampleCache(db);
  const catalogObservedAt = entries.length ? new Date(now()).toISOString() : null;
  if (catalogObservedAt) {
    publishDirectory(db, base, entries, catalogObservedAt);
    db.prepare('INSERT OR REPLACE INTO zongheng_opening_directory VALUES(?,?,?,?,?)')
      .run(id,base.title,base.author,catalogObservedAt,JSON.stringify(entries.slice(0,3)));
  }
  let previousDirectoryAt;
  if (!entries.length && c.status==='rejected') {
    const saved=db.prepare('SELECT at,entries FROM zongheng_opening_directory WHERE book=? AND title=? AND author=?')
      .get(id,base.title,base.author);
    if (saved && Date.parse(saved.at)<=now() && Date.parse(saved.at)>=now()-SAMPLE_MAX_AGE_MS) {
      entries=JSON.parse(saved.entries);
      previousDirectoryAt=saved.at;
    }
  }
  db.prepare('DELETE FROM zongheng_chapter_samples WHERE at<?').run(new Date(now() - SAMPLE_MAX_AGE_MS).toISOString());
  const authorWork = authorProfile(base, read, fetchImpl, now);
  const coverWork = fetchImpl && base.coverUrl ? editionCover('zongheng', id, [base.coverUrl], null, fetchImpl) : null;
  const chapters = await Promise.all(entries.slice(0, 3).map((entry) => {
    const { free, ...chapter } = entry;
    if (!free) return { ...chapter, sample: '', readStatus: 'locked' };
    return readOpening(db, base, chapter, read, now, force);
  }));
  if (!chapters.length && c.status==='rejected' && base.firstId && base.firstPreview.length>=80 &&
      (/^第\s*(?:0*1|一|壹)\s*[章节回]/u.test(base.firstTitle) || prologue.test(base.firstTitle))) {
    chapters.push({id:base.firstId,n:1,title:base.firstTitle,url:chapterUrl(id,base.firstId),
      sample:base.firstPreview,sampleScope:'opening-only',sampleObservedAt:base.profileObservedAt,
      sourceUrl:base.bookstoreUrl,publicPreview:true,readStatus:'verified'});
  }
  db.prepare(`DELETE FROM zongheng_chapter_samples WHERE rowid IN (
    SELECT rowid FROM zongheng_chapter_samples ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?
  )`).run(SAMPLE_CACHE_LIMIT);
  const { firstId, firstTitle, firstPreview, authorId, ...stable } = base;
  const [writer, cover] = await Promise.all([authorWork, coverWork]);
  const verified = chapters.filter((c) => c.sample);
  const reused = verified.filter((c) => c.sampleCached);
  const dateLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false });
  const openingIssue = [
    previousDirectoryAt ? '目录沿用此前核实的开篇顺序。' : '',
    catalogIssue || (verified.length !== 3 ? '已核对公开开篇 ' + verified.length + '/3 章。' : ''),
    chapters.some((ch) => ch.readStatus === 'limited') ? '纵横阅读页暂时限制访问。' : '',
    chapters.some((ch) => ch.sampleScope === 'opening-only') ? '第1章为官方作品页的章首预览。' : '',
    reused.length ? '沿用此前公开阅读页核验的内容（北京时间 ' +
      reused.map((c) => '第' + c.n + '章 ' + dateLabel.format(new Date(c.sampleObservedAt))).join('、') + '）。' : ''
  ].filter(Boolean).join(' ');
  return { ...stable, sourceName: base.profileObservedAt?'纵横中文网 · 官方作品详情页':rank.NAME, analysisAvailable: false,
    ...(cover?.coverData && cover),
    ...(writer && { authorProfile: writer }),
    catalogSourceUrl: sourceUrl, catalogObservedAt:catalogObservedAt || previousDirectoryAt || null, catalogIssue,
    chapterTotal: catalogObservedAt ? entries.length : null, chapters, openingIssue,
    ...(entries[0]?.updatedAt && { firstChapterUpdatedAt: entries[0].updatedAt }),
    openingCheck: { checkedAt: new Date(now()).toISOString(), chapterIds: verified.map((c) => c.id) },
    evidenceId: createHash('sha256').update(JSON.stringify([id, stable.title, stable.author, stable.abstract,
      chapters.map(({ sampleObservedAt, sampleCached, ...chapter }) => chapter)])).digest('hex') };
}

async function get(db, input, read = rank.readPage, now = Date.now, fetchImpl = read === rank.readPage ? fetch : undefined) {
  const id = input.bookId;
  rank.bookUrl(id);
  const today = rank.day(now());
  if (input.asOf && (!rank.validDay(input.asOf) || input.asOf > today)) throw Error('纵横榜单观测日期无效。');
  const snapshot = rank.selected(db, input.snapshotId, input.asOf || (input.snapshotId ? undefined : today));
  if (input.snapshotId && !snapshot) throw Error('所选纵横榜单数据已过期或尚未同步。');
  const asOf = input.asOf || snapshot?.asOf || today;
  const row = snapshot?.items.find((b) => b.id === id);
  const settings = { asOf, days: input.days || 7, snapshotId: input.snapshotId };
  if (![7, 14, 30, 90].includes(settings.days)) throw Error('纵横新书榜观测日期范围无效。');
  const archiveWork = fetchImpl && input.view !== 'opening' ? rank.primeArchives(db, settings, fetchImpl, now) : null;
  async function readHistory(book) {
    await archiveWork;
    const history = rank.history(db, id, settings, now);
    history.publications = publications(db, id, history, book || row, now);
    return history;
  }
  if (input.view === 'history') return readHistory(row);
  let base;
  try {
    base = await materials(db, id, read, now, input.force === true, input.view === 'opening' ? undefined : fetchImpl,row);
  } catch (error) {
    if (!row) throw error;
    base = {
      platform: 'zongheng', platformName: '纵横中文网', bookId: id, title: row.title, author: row.author,
      abstract: row.abstract || '', category: row.category || '', bookstoreUrl: row.url, url: row.url,
      coverUrl: row.coverUrl || '', creationStatus: row.creationStatus || '', latestChapter: row.latestChapter || '', latestChapterUrl: row.latestChapterUrl || '',
      profile: { provider: rank.NAME, sourceUrl: row.sourceUrl, checkedAt: row.rankObservedAt, wordsLabel: row.wordCountLabel || '', statistics: [] },
      sourceName: rank.NAME, analysisAvailable: false, topics: [], stats: {}, chapters: [], profileObservedAt: null,
      openingIssue: '官网作品页暂未提供可核实资料。榜单及人气来自已核对的官方新书榜。',
      evidenceId: createHash('sha256').update(JSON.stringify([id, row.title, row.author, row.abstract || ''])).digest('hex')
    };
  }
  if (row && (row.title !== base.title || row.author !== base.author)) {
    throw Error('纵横榜单与作品页的书名或作者不一致。');
  }
  const category = row?.category || base.category;
  const related = category && snapshot ? snapshot.items.filter((entry) => entry.id !== id && entry.category === category)
    .slice(0, 8).map(({ bookId, title, author, url, rank }) => ({ bookId, title, author, url, rank, reason: '同榜同题材' })) : [];
  return { ...base, schema: SCHEMA, asOf, boardKind: rank.BOARD, boardLabel: rank.NAME,
    boardUrl: row?.sourceUrl || snapshot?.sourceUrl || rank.SOURCE, snapshotId: snapshot?.id || null, observedAt: snapshot?.fetchedAt || null,
    rank: row?.rank ?? null, popularity: row?.popularity ?? null,
    popularitySourceUrl: row?.popularitySourceUrl || null, popularityObservedAt: row?.popularityObservedAt || null,
    trendLabel: rank.METRIC, trendUnit: rank.TREND_UNIT, trendPreview: row?.trendPreview || [],
    history: await readHistory(base), members: row ? [{ label: rank.NAME, rank: row.rank, sourceUrl: row.sourceUrl }] : [], related };
}

function isDossier(d, id) {
  return d?.schema === SCHEMA && d.bookId === id && d.platform === 'zongheng' && d.bookstoreUrl === rank.bookUrl(id) &&
    d.title && d.author && d.boardKind === rank.BOARD && d.history?.bookId === id && d.history.end === d.asOf &&
    Array.isArray(d.members) && Array.isArray(d.chapters) && d.chapters.length <= 3 && d.chapters.every((c, i) =>
      c.n === i + 1 && /^[1-9]\d{1,15}$/.test(c.id) && c.url === chapterUrl(id, c.id) &&
      typeof c.sample === 'string' && c.sample.length <= SAMPLE_LIMIT && (!c.sample || [d.bookstoreUrl, c.url].includes(c.sourceUrl)));
}

module.exports = { SCHEMA, get, isDossier, profile, directory, chapterSample, catalogUrl, savedOpening, supplementOpening };
