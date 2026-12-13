'use strict';

const { createHash } = require('node:crypto');
const click = require('./shuqi-ranking.cjs');
const { plain, day, offset, validDay } = require('./qimao-ranking.cjs');
const { pageState, shuqiMetric } = require('./qidian-readership.cjs');

const LANDING = 'https://www.shuqi.com/rank';
const SCHEMA = 'reignix.shuqi.subscribe.v1';
const BOARD = 'subscribe';
const METRIC = '人气值';
const PAGE_SIZE = 10;
const SOURCE_POSITIONS = 50;
const BOARDS = Object.freeze({
  all: Object.freeze({ id: 'shuqi-subscribe', name: '订阅榜', url: 'https://www.shuqi.com/ranklist?rank=allOrder' }),
  male: Object.freeze({ id: 'shuqi-male-subscribe', name: '男频订阅榜', url: 'https://www.shuqi.com/ranklist?rank=boyOrder' }),
  female: Object.freeze({ id: 'shuqi-female-subscribe', name: '女频订阅榜', url: 'https://www.shuqi.com/ranklist?rank=girlOrder' })
});
const channels = Object.keys(BOARDS);
const channelOf = (id) => channels.find((channel) => BOARDS[channel].id === id) || null;
const snapshotChannel = id => typeof id==='string' ? /^shuqi-subscribe-(all|male|female)-/.exec(id)?.[1] || null : null;
const count = (n) => Number.isSafeInteger(n) && n >= 0;

function spec(channel) {
  if (!Object.hasOwn(BOARDS, channel)) throw Error('书旗订阅榜频道无效。');
  return BOARDS[channel];
}

const sourceUrl = (channel) => spec(channel).url;

function pageUrl(channel, page) {
  if (!Number.isInteger(page) || page < 1 || page > SOURCE_POSITIONS / PAGE_SIZE) throw Error('书旗订阅榜页码无效。');
  return sourceUrl(channel) + '&page=' + page;
}

function validRankSource(channel, url, rank) {
  return Object.hasOwn(BOARDS, channel) && Number.isInteger(rank) && rank >= 1 && rank <= SOURCE_POSITIONS &&
    url === pageUrl(channel, Math.ceil(rank / PAGE_SIZE));
}

function verifiedPopularity(row, date, end) {
  const timestamp = Date.parse(row.popularityObservedAt);
  return count(row.popularity) && row.popularitySourceUrl === click.coverUrl(row.id) && Number.isFinite(timestamp) &&
    day(timestamp) === date && timestamp <= end;
}

function bookEvidence(html, row, observed) {
  const state = pageState(html);
  const book = (state?.cover || state?.h5book)?.bookInfo;
  const info = book?.data;
  if (!click.digits(String(info?.bookId)) || typeof info.authorName !== 'string' || typeof info.bookName !== 'string') return null;
  const title = info.bookName.trim();
  const delisted = book.unShelf === true && String(info.shelfStatus) === '0';
  const url = click.coverUrl(row.id);
  const at = new Date(observed).toISOString();
  if (String(info.bookId) !== row.id || info.authorName.trim() !== row.author ||
      title !== row.title && !(delisted && title.replace(/(?:_\d{10})+$/, '') === row.title))
    return { metricState:'identity-mismatch', metricSourceUrl:url, metricObservedAt:at };
  if (delisted) return { metricState: 'delisted', metricSourceUrl: url, metricObservedAt: at };
  const value = book.unShelf === false && String(info.shelfStatus) === '1' && />\s*人气值\s*</.test(html)
    ? click.popularityFromCover(info, row, observed) : null;
  const readership = book.unShelf === false && String(info.shelfStatus) === '1'
    ? shuqiMetric(html,row,row.id,click.bookUrl(row.id),observed) : null;
  return {
    metricState: value == null ? 'unavailable' : 'measured', metricSourceUrl: url, metricObservedAt: at,
    ...(readership ? {readers:readership.count,readerObservedAt:at,readerSourceUrl:url} : {}),
    ...(value == null ? {} : { popularity: value, popularitySourceUrl: url, popularityObservedAt: at, metrics: { [METRIC]: value } })
  };
}

function landingRows(html, channel) {
  const { name, url } = spec(channel);
  const start = html.indexOf('data-clog="' + name + '"');
  const end = html.indexOf('<div class="cp-ranks-more">', start);
  const link = url.replace('https://www.shuqi.com', '');
  if (start < 0 || end < 0 || !html.slice(end, end + 180).includes('href="' + link + '"')) {
    throw Error('未找到书旗官网' + name + '及其详情链接。');
  }
  const top = [...html.slice(start, end).matchAll(/href="\/book\/(\d+)\.html"[^>]*>[\s\S]*?<i class="no">(\d+)<\/i>\s*<span class="bn">([\s\S]*?)<\/span>\s*<span class="au">([\s\S]*?)<\/span>/g)]
    .map(([, id, rank, title, author]) => ({ id, rank: Number(rank), title: plain(title), author: plain(author) }));
  if (top.length !== PAGE_SIZE) throw Error('书旗官网' + name + '的首页前十名不完整。');
  return top;
}

function rows(html, channel, page) {
  const { name } = spec(channel);
  const url = pageUrl(channel, page);
  const active = [...html.matchAll(/<(?:div|a)\b[^>]*class="nav active"[^>]*>([\s\S]*?)<\/(?:div|a)>/g)]
    .some((m) => plain(m[1]) === name);
  const currentPage = [...html.matchAll(/class="cp-wp-page active"[^>]*>([\s\S]*?)<\//g)]
    .some((m) => plain(m[1]) === String(page));
  const list = html.match(/<ul\b[^>]*class="ranklist-ul"[^>]*>([\s\S]*?)<\/ul>/i)?.[1] || '';
  if (!active || !currentPage || !list) throw Error('书旗' + name + '或页码与官方请求不符。');
  const cards = [...list.matchAll(/<li\b[^>]*class="clearfix"[^>]*>([\s\S]*?)<\/li>/gi)];
  if (cards.length !== PAGE_SIZE) throw Error('书旗' + name + '第' + page + '页未完整返回。');
  return cards.map(([, card], index) => {
    const match = card.match(/<a\b[^>]*href="\/book\/(\d+)\.html"[^>]*>\s*<h3>([\s\S]*?)<\/h3>/i);
    const id = match?.[1];
    const title = plain(match?.[2]);
    const authorLink = card.match(/class="bkuser-icon"[^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    const author = plain(authorLink?.[2]);
    const authorSourceUrl = click.authorUrl(authorLink?.[1].match(/\bhref="([^"]*)"/i)?.[1],author);
    const rank = (page - 1) * PAGE_SIZE + index + 1;
    const markedRank = card.match(/\brktop-icon(\d+)\b/)?.[1];
    if (!click.digits(id) || !title || !author || !card.includes('data-bid="' + id + '"') ||
      markedRank && Number(markedRank) !== rank) throw Error('书旗' + name + '分页缺少可核实的书号、作者或位置。');
    return {
      id, bookId: id, title, author, rank, channel, channelLabel: name, boardKind: BOARD, url: click.bookUrl(id), sourceUrl: url,
      boardTag: name + '第 ' + rank + ' 名',
      ...(authorSourceUrl ? {authorSourceUrl} : {}),
      category: plain(card.match(/class="bkcate-icon"[^>]*>([\s\S]*?)<\/span>/i)?.[1]),
      abstract: plain(card.match(/class="ranklist-des"[^>]*>([\s\S]*?)<\/p>/i)?.[1])
    };
  });
}

async function read(url, signal) {
  if (url === LANDING || /^https:\/\/t\.shuqi\.com\/book\/[1-9]\d{3,14}$/.test(url)) return click.read(url, signal);
  if (!/^https:\/\/www\.shuqi\.com\/ranklist\?rank=(?:allOrder|boyOrder|girlOrder)&page=[1-5]$/.test(url)) {
    throw Error('书旗订阅榜公开来源地址无效。');
  }
  const timeout = AbortSignal.timeout(12000);
  const response = await fetch(url, { redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
  if (!response.ok) throw Error('书旗订阅榜返回 HTTP ' + response.status + '。');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2_000_000) throw Error('书旗订阅榜页面超过大小限制。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function collect(channel, get = read, now = Date.now) {
  const board = spec(channel);
  const start = now();
  async function collectPage(page) {
    const html = await get(pageUrl(channel, page));
    const rankObservedAt = new Date(now()).toISOString();
    return rows(html, channel, page).map((b) => ({ ...b, rankObservedAt }));
  }
  const [home, first] = await Promise.all([get(LANDING), collectPage(1)]);
  const officialTop = landingRows(home, channel);
  if (officialTop.some((row, i) => ['id', 'title', 'author', 'rank'].some((key) => row[key] !== first[i][key]))) {
    throw Error('书旗官网' + board.name + '首页和详情页的前十名尚未一致。');
  }
  const ranked = [...first];
  for (let page = 2; page <= SOURCE_POSITIONS / PAGE_SIZE; page += 2) {
    ranked.push(...(await Promise.all([collectPage(page), collectPage(page + 1)])).flat());
  }
  const seen = new Map();
  const items = [];
  const duplicates = [];
  for (const row of ranked) {
    const previous = seen.get(row.id);
    if (previous) duplicates.push({ id: row.id, title: row.title, author: row.author, rank: row.rank, firstRank: previous.rank });
    else {
      seen.set(row.id, row);
      items.push(row);
    }
  }
  const deadline = AbortSignal.timeout(8500);
  let next = 0;
  let limited = false;
  async function readCovers() {
    while (next < items.length && !deadline.aborted && !limited) {
      const row = items[next++];
      try {
        const url = click.coverUrl(row.id);
        const html = await get(url, deadline);
        Object.assign(row, bookEvidence(html, row, now()));
      } catch (error) {
        if (/HTTP (403|429)\b/.test(error.message)) limited = true;
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, readCovers));
  const fetchedAt = new Date(now()).toISOString();
  const asOf = day(fetchedAt);
  if (day(start) !== asOf) throw Error('书旗订阅榜核对跨过北京时间零点，请刷新。');
  const evidence = createHash('sha256').update(JSON.stringify(ranked.map(({ rankObservedAt, metricObservedAt, popularityObservedAt, readerObservedAt, ...b }) => b))).digest('hex');
  const snapshot = {
    schema: SCHEMA, id: 'shuqi-subscribe-' + channel + '-' + asOf + '-' + evidence.slice(0, 20),
    sourceId: board.id, sourceName: board.name, sourceUrl: board.url, sourcePageUrl: board.url, sourceUpdatedAt: null,
    platform: 'shuqi', kind: 'novel', mode: 'ranking', channel, boardKind: BOARD,
    asOf, fetchedAt, collectedAt: fetchedAt, status: 'ok', origin: 'official', stale: false,
    items, duplicates, sourcePositions: SOURCE_POSITIONS,
    warnings: duplicates.length ? ['书旗官网前 50 个位置存在重复作品，保留第一次出现的原名次。'] : []
  };
  if (!valid(snapshot)) throw Error('书旗' + board.name + '的作品或观测时间未能核实。');
  return snapshot;
}

function valid(s) {
  if (s?.schema !== SCHEMA || s.platform !== 'shuqi' || s.boardKind !== BOARD || channelOf(s.sourceId) !== s.channel || !s.channel ||
    s.sourceUrl !== sourceUrl(s.channel) || !validDay(s.asOf) || !Number.isFinite(Date.parse(s.fetchedAt)) || day(s.fetchedAt) !== s.asOf ||
    !new RegExp('^shuqi-subscribe-' + s.channel + '-' + s.asOf + '-[a-f0-9]{20}$').test(s.id) ||
    s.sourcePositions !== SOURCE_POSITIONS || !Array.isArray(s.items) || !s.items.length || !Array.isArray(s.duplicates) ||
    s.items.length + s.duplicates.length !== SOURCE_POSITIONS) return false;
  const ids = new Map();
  const ranks = new Set();
  const snapshotTime = Date.parse(s.fetchedAt);
  for (const [i, row] of s.items.entries()) {
    const rankTime = Date.parse(row?.rankObservedAt);
    const metricTime = Date.parse(row?.metricObservedAt);
    if (!click.digits(row?.id) || row.bookId !== row.id || row.channel !== s.channel || row.boardKind !== BOARD ||
      row.url !== click.bookUrl(row.id) || !row.title || !row.author || ids.has(row.id) || ranks.has(row.rank) ||
      row.authorSourceUrl != null && row.authorSourceUrl !== click.authorUrl(row.authorSourceUrl,row.author) ||
      i > 0 && row.rank <= s.items[i - 1].rank || !validRankSource(s.channel, row.sourceUrl, row.rank) ||
      !Number.isFinite(rankTime) || rankTime > snapshotTime || day(rankTime) !== s.asOf ||
      row.metricState != null && (!['measured', 'unavailable', 'delisted', 'identity-mismatch'].includes(row.metricState) ||
        row.metricSourceUrl !== click.coverUrl(row.id) || !Number.isFinite(metricTime) || metricTime > snapshotTime || day(metricTime) !== s.asOf ||
        (row.metricState === 'measured') !== (row.popularity != null)) ||
      row.popularity != null && !verifiedPopularity(row, s.asOf, snapshotTime) ||
      row.readers != null && (!count(row.readers) || row.readerSourceUrl!==click.coverUrl(row.id) ||
        !['measured','unavailable'].includes(row.metricState) || row.readerObservedAt!==row.metricObservedAt)) return false;
    ids.set(row.id, row.rank);
    ranks.add(row.rank);
  }
  for (const row of s.duplicates) {
    if (!row || !row.title || !row.author || !ids.has(row.id) || row.firstRank !== ids.get(row.id) ||
      !Number.isInteger(row.rank) || row.rank <= row.firstRank || row.rank > SOURCE_POSITIONS || ranks.has(row.rank)) return false;
    ranks.add(row.rank);
  }
  return ranks.size === SOURCE_POSITIONS;
}

const initialized = new WeakSet();
function init(db) {
  if (initialized.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS shuqi_subscribe_boards (
    id TEXT PRIMARY KEY, channel TEXT NOT NULL, day TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS shuqi_subscribe_dates ON shuqi_subscribe_boards(channel,day,observed);
    CREATE TABLE IF NOT EXISTS shuqi_subscribe_rank_intraday (
      book TEXT NOT NULL, channel TEXT NOT NULL, day TEXT NOT NULL, minute TEXT NOT NULL, at TEXT NOT NULL, rank INTEGER NOT NULL,
      PRIMARY KEY(book,channel,day,minute));
    CREATE INDEX IF NOT EXISTS shuqi_subscribe_rank_day ON shuqi_subscribe_rank_intraday(day);`);
  initialized.add(db);
}

function rankWriter(db) {
  return db.prepare(`INSERT INTO shuqi_subscribe_rank_intraday VALUES(?,?,?,?,?,?)
    ON CONFLICT(book,channel,day,minute) DO UPDATE SET at=excluded.at,rank=excluded.rank
    WHERE excluded.at>=shuqi_subscribe_rank_intraday.at`);
}

function remember(db, s) {
  if (!valid(s) || s.stale || s.error) return;
  init(db);
  db.exec('SAVEPOINT shuqi_subscribe_observation');
  try {
    db.prepare(`INSERT INTO shuqi_subscribe_boards VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=shuqi_subscribe_boards.observed`)
      .run(s.id, s.channel, s.asOf, s.fetchedAt, JSON.stringify(s));
    const write = rankWriter(db);
    for (const row of s.items) {
      const at = new Date(row.rankObservedAt).toISOString();
      write.run(row.id, s.channel, s.asOf, at.slice(0, 16), at, row.rank);
      if (row.metricState) require('./shuqi-history.cjs').recordSubscriptionIdentity(db,row.id,s.channel,
        row.metricState==='identity-mismatch',Date.parse(row.metricObservedAt));
      if (row.popularity != null) click.recordPopularity(db, row.id, s.asOf, row);
      if (row.readers != null) require('./shuqi-history.cjs').rememberReadership(db,row,
        {at:row.readerObservedAt,value:row.readers,url:row.readerSourceUrl});
    }
    const earliest = offset(s.asOf, -91);
    db.prepare('DELETE FROM shuqi_subscribe_boards WHERE day<?').run(earliest);
    db.prepare('DELETE FROM shuqi_subscribe_rank_intraday WHERE day<?').run(earliest);
    db.exec('RELEASE shuqi_subscribe_observation');
  } catch (error) {
    db.exec('ROLLBACK TO shuqi_subscribe_observation; RELEASE shuqi_subscribe_observation');
    throw error;
  }
}

function selected(db, { channel, snapshotId, asOf } = {}) {
  const scope = channel || snapshotChannel(snapshotId);
  if (!Object.hasOwn(BOARDS, scope) || asOf && !validDay(asOf)) return null;
  init(db);
  const row = snapshotId ? db.prepare('SELECT payload FROM shuqi_subscribe_boards WHERE channel=? AND id=?').get(scope, snapshotId) :
    asOf ? db.prepare('SELECT payload FROM shuqi_subscribe_boards WHERE channel=? AND day=? ORDER BY observed DESC,id DESC LIMIT 1').get(scope, asOf) :
      db.prepare('SELECT payload FROM shuqi_subscribe_boards WHERE channel=? ORDER BY day DESC,observed DESC,id DESC LIMIT 1').get(scope);
  if (!row) return null;
  try {
    const s = JSON.parse(row.payload);
    return valid(s) && s.channel === scope && (!asOf || asOf === s.asOf) ? s : null;
  } catch { return null; }
}

function rankIntraday(db, id, channel, date) {
  if (!click.digits(id) || !Object.hasOwn(BOARDS, channel) || !validDay(date)) return [];
  init(db);
  return db.prepare(`SELECT at, rank FROM shuqi_subscribe_rank_intraday WHERE book=? AND channel=? AND day=? ORDER BY at`)
    .all(id, channel, date).map((row) => ({ at: row.at, value: row.rank, url: pageUrl(channel, Math.ceil(row.rank / PAGE_SIZE)) }));
}

function dailyRanks(db,id,channel,from,end) {
  init(db);
  return new Map(db.prepare(`SELECT day, MAX(at) AS observedAt,rank FROM shuqi_subscribe_rank_intraday
    WHERE book=? AND channel=? AND day BETWEEN ? AND ? GROUP BY day`).all(id,channel,from,end)
    .map(row=>[row.day,{...row,sourceUrl:pageUrl(channel,Math.ceil(row.rank/PAGE_SIZE))}]));
}

function importRankIntraday(db, id, channel, date, points) {
  if (!click.digits(id) || !Object.hasOwn(BOARDS, channel) || !validDay(date) || !Array.isArray(points) || points.length > 1440 ||
    !points.every((p) => p && validRankSource(channel, p.url, p.value) &&
      Number.isFinite(Date.parse(p.at)) && day(p.at) === date)) return false;
  init(db);
  db.exec('SAVEPOINT shuqi_subscribe_import');
  try {
    const write = rankWriter(db);
    for (const p of points) {
      const at = new Date(p.at).toISOString();
      write.run(id, channel, date, at.slice(0, 16), at, p.value);
    }
    db.exec('RELEASE shuqi_subscribe_import');
    return true;
  } catch (error) {
    db.exec('ROLLBACK TO shuqi_subscribe_import; RELEASE shuqi_subscribe_import');
    throw error;
  }
}

function withTrendPreviews(db, snapshot) {
  if (!valid(snapshot)) return snapshot;
  const { read: readHistory } = require('./shuqi-history.cjs');
  return { ...snapshot, items: snapshot.items.map(row => {
    const history = readHistory(db,row.id,snapshot.asOf,7,snapshot,snapshot.channel);
    const trendMetric = history.trendMetric;
    const popularity = trendMetric === 'popularity';
    const daily = history.points.flatMap(point => {
      const observedAt = popularity ? point.popularityObservedAt : point.observedAt;
      const sourceUrl = popularity ? point.popularitySourceUrl : point.sourceUrl;
      return point[trendMetric] == null || !observedAt || !sourceUrl ? [] :
        [{day:point.day,observedAt,value:point[trendMetric],sourceUrl}];
    });
    return { ...row, trendMetric, trendLabel:popularity ? METRIC : '订阅榜名次', trendUnit:popularity ? '' : '名',
      trendGranularity:'daily',trendPreview:daily };
  }) };
}

module.exports = { LANDING, SCHEMA, BOARD, METRIC, BOARDS, channelOf, snapshotChannel, sourceUrl, pageUrl, validRankSource, read, rows, landingRows,
  collect, valid, remember, selected, init, bookEvidence, rankIntraday, importRankIntraday, dailyRanks, withTrendPreviews };
