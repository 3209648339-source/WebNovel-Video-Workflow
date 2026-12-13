'use strict';
const {isPackagedObservation,isPackagedSnapshot}=require('./bookstore-legacy-batches.cjs');

const { createHash } = require('node:crypto');
const { day, offset, validDay, plain } = require('./qimao-ranking.cjs');

const ORIGIN = 'https://www.zongheng.com';
const SOURCE = ORIGIN + '/rank?nav=new-book&rankType=4';
const legacyPage = (page) => 'https://book.zongheng.com/rank/details.html?rt=4&i=0&d=0&p=' + page;
const LEGACY = legacyPage(1);
const LEGACY_SIZE = 30;
const API = ORIGIN + '/api/rank/details';
const ID = 'zongheng-new-book';
const NAME = '纵横·新书榜';
const SCHEMA = 'reignix.zongheng.new-book.v1';
const BOARD = 'zongheng-new-book-popularity';
const METRIC = '人气';
const TREND_UNIT = '';
const LIMIT = 50;
const ARCHIVE_LIMIT = 200;
const RANK_TYPE = 4;
const SITE_TITLE = '新书榜';
const ARCHIVE_WINDOW = 90;
const digits = (id) => typeof id === 'string' && /^[1-9]\d{1,15}$/.test(id);
const count = (number) => Number.isSafeInteger(number) && number >= 0;
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const trendPoint = (observedAt, value, sourceUrl) => ({ observedAt, value, sourceUrl });
const weekStart = (date) => offset(date, -((new Date(date).getUTCDay() + 6) % 7));
const comparisonSources = (source) => source === LEGACY ? [LEGACY, legacyPage(2)] : [SOURCE, SOURCE];

function bookUrl(id) {
  if (!digits(id)) throw Error('纵横作品编号无效。');
  return ORIGIN + '/detail/' + id;
}

const coverUrl = (url) => typeof url === 'string' && /^https:\/\/static\.zongheng\.com\/upload\/[\w/.-]+$/.test(url) ? url : '';
const chapterUrl = (id, chapterId) => 'https://read.zongheng.com/chapter/' + id + '/' + chapterId + '.html';
const rankRequest = (rankNo = '', pageNum = 1, pageSize = rankNo ? ARCHIVE_LIMIT : LIMIT) => ({ method: 'POST',
  headers: { Accept: 'application/json', 'Content-Type': 'application/json', Referer: SOURCE },
  body: JSON.stringify({ cateFineId: 0, cateType: 0, pageNum, pageSize, period: 0, rankNo, rankType: RANK_TYPE,
    ...(rankNo && { isNewBook: 1 }) }) });

function officialWeeks(result) {
  if (!validDay(result?.currentDate) || !Array.isArray(result.rankNoList) || result.rankNoList[0] !== result.currentDate) return [];
  return result.rankNoList.filter((d, i, dates) => validDay(d) && weekStart(d) === d && (i === 0 || dates[i - 1] === offset(d, 7)));
}

async function request(url, init, fetchImpl, limit) {
  const response = await fetchImpl(url, { redirect: 'error', ...init, signal: AbortSignal.timeout(12000) });
  if ([301, 302, 307, 308].includes(response.status) && /^\/captcha(?:\?|$)/.test(response.headers.get('location') || '')) {
    throw Error('纵横公开阅读页需要访问验证（HTTP ' + response.status + '）。');
  }
  if (!response.ok) throw Object.assign(Error('纵横公开来源返回 HTTP ' + response.status + '。'), { status: response.status });
  if (response.url && response.url !== url) throw Error('纵横公开来源返回其他页面。');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('纵横公开来源超过响应大小限制。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function readPage(url, fetchImpl = fetch) {
  if (!/^https:\/\/(?:www\.zongheng\.com\/detail\/[1-9]\d{1,15}|book\.zongheng\.com\/showchapter\/[1-9]\d{1,15}\.html|read\.zongheng\.com\/chapter\/[1-9]\d{1,15}\/[1-9]\d{1,15}\.html|home\.zongheng\.com\/people\/[1-9]\d{1,15})$/.test(url)) {
    throw Error('纵横公开作品来源地址无效。');
  }
  return request(url, { headers: { Accept: 'text/html' }, redirect: 'manual' }, fetchImpl, 4_000_000);
}

async function readAuthorWorks(authorId, fetchImpl = fetch) {
  if (!digits(authorId)) throw Error('纵横作者编号无效。');
  const home = 'https://home.zongheng.com';
  const raw = await request('https://homeapi.zongheng.com/api/author/book', { method: 'POST',
    headers: { Accept: 'application/json', Origin: home, Referer: home + '/people/' + authorId },
    body: new URLSearchParams({ authorId }) }, fetchImpl, 1_000_000);
  const { code, data } = JSON.parse(raw);
  if (code !== 0 || !Array.isArray(data) || data.length > 300) throw Error('纵横官方作者作品信息未能核实。');
  return data;
}

function makeSnapshot(resultList, rankCount, raw, asOf, fetchedAt, sourceUrl, warnings, rankWeeks = []) {
  const items = resultList.map((book) => {
    if (typeof book?.bookId === 'number' && !Number.isSafeInteger(book.bookId)) throw Error('纵横官方作品编号无效。');
    const id = String(book?.bookId);
    const popularity = book?.number;
    const rankSource = sourceUrl === LEGACY ? legacyPage(Math.ceil(book?.orderNo / LEGACY_SIZE)) : SOURCE;
    const latestChapterId = String(book?.latestChapterId ?? '');
    return {
      id, bookId: id, rank: book?.orderNo, title: text(book?.bookName, 160), author: text(book?.pseudonym, 100),
      category: text(book?.cateFineName, 100), abstract: text(book?.description, 2400), url: bookUrl(id), sourceUrl: rankSource,
      boardKind: BOARD, boardTag: SITE_TITLE + '第 ' + book?.orderNo + ' 名',
      coverUrl: coverUrl(book?.bookCover), creationStatus: text(book?.creationStatus, 20),
      wordCountLabel: text(book?.wordCountLabel, 30), latestChapter: text(book?.latestChapterName, 160),
      latestChapterUrl: digits(latestChapterId) ? chapterUrl(id, latestChapterId) : '', latestChapterTime: text(book?.latestChapterTime, 30),
      popularity, rankUrl: rankSource, popularitySourceUrl: rankSource, popularityObservedAt: fetchedAt, rankObservedAt: fetchedAt,
      metrics: { [METRIC]: popularity }, trendLabel: METRIC, trendUnit: TREND_UNIT, trendPreview: [trendPoint(fetchedAt, popularity, rankSource)]
    };
  });
  const evidenceSha256 = createHash('sha256').update(raw).digest('hex');
  return {
    schema: SCHEMA, id: 'zongheng-new-book-' + asOf + '-' + evidenceSha256.slice(0, 20),
    kind: 'novel', mode: 'ranking', platform: 'zongheng', sourceId: ID, sourceName: NAME, boardKind: BOARD,
    sourceUrl, sourcePageUrl: sourceUrl, sourceUpdatedAt: null, origin: 'official', status: 'ok',
    asOf, period: 'new-book', fetchedAt, collectedAt: fetchedAt, stale: false, evidenceSha256,
    sourcePositions: rankCount, items, warnings, rankWeeks
  };
}

function parseApi(raw, archiveWeek = '', pageNum = 1, pageSize = archiveWeek ? ARCHIVE_LIMIT : LIMIT) {
  const payload = JSON.parse(raw);
  const result = payload?.result;
  if (payload?.code !== 0 || result?.rankType !== RANK_TYPE || result.title !== SITE_TITLE || result.period !== 0 ||
    (archiveWeek ? result.isNewBook !== 1 || !['zonghengServiceNull', '', archiveWeek].includes(result.rankNo) : result.rankNo !== '') ||
    result.pageNum !== pageNum || result.pageSize !== pageSize ||
    !count(result.rankCount) || !Array.isArray(result.resultList) ||
    result.resultList.length !== Math.min(Math.max(0, result.rankCount - (pageNum - 1) * pageSize), pageSize)) {
    throw Error('纵横官方新书榜的榜种、周期或收录范围未能核实。');
  }
  return result;
}

function parseLegacy(raw, page) {
  const attr = (tag, key) => tag.match(new RegExp('\\b' + key + '\\s*=\\s*"([^"]*)"', 'i'))?.[1];
  const body = raw.match(/<body\b[^>]*>/)?.[0] || '';
  const pager = raw.match(/<div\b[^>]*class="rank_d_pagesize pagebar"[^>]*>/)?.[0] || '';
  const total = Number(attr(pager, 'total'));
  if (attr(body, 'rankType') !== String(RANK_TYPE) || attr(body, 'period') !== '0' || attr(body, 'catePid') !== '0' ||
    attr(body, 'pageNum') !== String(page) || attr(pager, 'page') !== String(page) || !count(total) || total < 1 ||
    !/class="rank_head6"[^>]*>\s*人气\s*<\/span>/.test(raw)) throw Error('纵横官网备用新书榜的周期、指标或页码无法核实。');
  const rows = [...raw.matchAll(/<li\b([^>]*\bclass="rankpage_list_box"[^>]*)>([\s\S]*?)<\/li>/g)].map(([, tag, card], i) => {
    const span = (n) => card.match(new RegExp('<span\\b[^>]*class="rankpage_list' + n + '"[^>]*>([\\s\\S]*?)<\\/span>'))?.[1] || '';
    const id = attr(tag, 'bookId');
    const title = span(3).match(/<a\b[^>]*href="https:\/\/book\.zongheng\.com\/book\/(\d+)\.html"[^>]*>([\s\S]*?)<\/a>/);
    const author = plain(span(7));
    const orderNo = Number(plain(span(1)));
    const number = plain(span(6));
    if (!digits(id) || title?.[1] !== id || !author || plain(attr(tag, 'bookName')) !== plain(title[2]) ||
      orderNo !== (page - 1) * LEGACY_SIZE + i + 1 || !/^\d+$/.test(number)) throw Error('纵横官网备用新书榜作品、名次或人气未能核实。');
    const wordCountLabel = plain(span(5));
    return { bookId: id, orderNo, bookName: plain(title[2]), pseudonym: author, number: Number(number),
      cateFineName: plain(span(2)).replace(/^\[|\]$/g, ''), creationStatus: plain(span(4)),
      wordCountLabel: /^\d+(?:\.\d+)?万?$/.test(wordCountLabel) ? wordCountLabel + '字' : '', latestChapterTime: plain(span(8)) };
  });
  if (rows.length !== Math.min(LEGACY_SIZE, total - (page - 1) * LEGACY_SIZE)) throw Error('纵横官网备用新书榜的分页不完整。');
  return { total, rows };
}

async function readPositionPage(page, size, format, fetchImpl = fetch, now = Date.now) {
  if (!Number.isInteger(page) || page < 1 || ![1, LEGACY_SIZE].includes(size) ||
      (page - 1) * size >= LIMIT || !['api','html'].includes(format) || (format === 'html' && size !== LEGACY_SIZE))
    throw Error('纵横新书榜核对页无效。');
  let rows, total, sourceUrl = SOURCE;
  if (format === 'html') {
    sourceUrl = legacyPage(page);
    const result = parseLegacy(await request(sourceUrl, {}, fetchImpl, 2_000_000), page);
    rows = result.rows;
    total = result.total;
  } else {
    const raw = await request(API, rankRequest('', page, size), fetchImpl, 1_000_000);
    const result = parseApi(raw, '', page, size);
    rows = result.resultList;
    total = result.rankCount;
  }
  const observedAt = new Date(now()).toISOString();
  return rows.slice(0, LIMIT - (page - 1) * size).map((row,index) => {
    const position = (page - 1) * size + index + 1;
    const id = String(row?.bookId), title = text(row?.bookName, 160), author = text(row?.pseudonym, 100);
    if (!digits(id) || !title || !author || row.orderNo !== position || !count(row.number))
      throw Error('本次未能核实纵横新书榜第 ' + position + ' 名。');
    return {schema:'reignix.zongheng.position.v1', id, title, author, rank:position, popularity:row.number,
      total:Math.min(LIMIT,total), sourceUrl, observedAt};
  });
}

async function readPosition(position, format, fetchImpl = fetch, now = Date.now) {
  if (!Number.isSafeInteger(position) || position < 1 || position > LIMIT)
    throw Error('请指定纵横新书榜前 50 名中的一个名次。');
  const size = format === 'html' ? LEGACY_SIZE : 1;
  const rows = await readPositionPage(Math.ceil(position / size), size, format, fetchImpl, now);
  const row = rows[(position - 1) % size];
  if (!row) throw Error('本次未能核实纵横新书榜第 ' + position + ' 名。');
  return row;
}

function valid(snapshot) {
  const s = snapshot;
  if (isPackagedSnapshot(s) || s?.schema !== SCHEMA || s.sourceId !== ID || s.platform !== 'zongheng' || s.boardKind !== BOARD ||
    !validDay(s.asOf) || s.period !== 'new-book' || ![SOURCE, LEGACY].includes(s.sourceUrl) ||
    !Number.isFinite(Date.parse(s.fetchedAt)) || day(s.fetchedAt) !== s.asOf || !/^[a-f0-9]{64}$/.test(s.evidenceSha256 || '') ||
    s.id !== 'zongheng-new-book-' + s.asOf + '-' + s.evidenceSha256.slice(0, 20) || !count(s.sourcePositions)) return false;
  if (s.rankWeeks != null && (!Array.isArray(s.rankWeeks) || s.rankWeeks.length > 14 ||
    s.sourceUrl === LEGACY && s.rankWeeks.length > 0 || s.rankWeeks.some((date, i, list) => !validDay(date) ||
      weekStart(date) !== date || date > s.asOf || i > 0 && date >= list[i - 1]))) return false;
  return validRows(s, LIMIT);
}

function validRows(s, limit, requireDescending = true) {
  if (!Array.isArray(s.items) || s.items.length !== Math.min(s.sourcePositions, limit)) return false;
  const seen = new Set();
  return s.items.every((b, index) => {
    const src = s.sourceUrl === LEGACY ? legacyPage(Math.ceil((index + 1) / LEGACY_SIZE)) : SOURCE;
    if (!b || !digits(b.id) || b.id !== b.bookId || seen.has(b.id) || !b.title || !b.author ||
      b.rank !== index + 1 || b.url !== bookUrl(b.id) || b.boardKind !== BOARD ||
      !count(b.popularity) || b.popularitySourceUrl !== src || b.popularityObservedAt !== s.fetchedAt || b.rankObservedAt !== s.fetchedAt ||
      b.sourceUrl !== src || requireDescending && index > 0 && b.popularity > s.items[index - 1].popularity) return false;
    seen.add(b.id);
    return true;
  });
}

async function collect(fetchImpl = fetch, now = Date.now) {
  const asOf = day(now());
  let sourceUrl = SOURCE;
  let warnings = [];
  let raw, resultList, rankCount, rankWeeks = [];
  try {
    raw = await request(API, rankRequest(), fetchImpl, 1_000_000);
    const result = parseApi(raw);
    ({ resultList, rankCount } = result);
    rankWeeks = officialWeeks(result).filter((date) => date <= asOf).slice(0, 14);
  } catch (error) {
    if (![404, 405].includes(error.status)) throw error;
    sourceUrl = LEGACY;
    const first = await request(LEGACY, {}, fetchImpl, 2_000_000);
    const a = parseLegacy(first, 1);
    const more = a.total > LEGACY_SIZE;
    const second = more ? await request(legacyPage(2), {}, fetchImpl, 2_000_000) : '';
    const b = more ? parseLegacy(second, 2) : a;
    if (a.total !== b.total) throw Error('纵横官网备用新书榜两页收录数不同。');
    raw = first + '\0' + second;
    resultList = (more ? [...a.rows, ...b.rows] : a.rows).slice(0, LIMIT);
    rankCount = a.total;
    warnings = ['新版新书榜暂时不可用，已从纵横官网新书榜的公开表格核对名次和人气。'];
  }
  const fetchedAt = new Date(now()).toISOString();
  if (day(fetchedAt) !== asOf) throw Error('纵横榜单核对跨过北京时间零点，请刷新。');
  const snapshot = makeSnapshot(resultList, rankCount, raw, asOf, fetchedAt, sourceUrl, warnings, rankWeeks);
  if (!valid(snapshot)) throw Error('纵横官方榜的作品身份、人气或名次未能核实。');
  return snapshot;
}

const initialized = new WeakSet();
const archiveRequests = new WeakMap();
function init(db) {
  if (initialized.has(db)) return;
  db.exec(`CREATE TABLE IF NOT EXISTS zongheng_new_book_boards (
    id TEXT PRIMARY KEY, day TEXT NOT NULL, observed TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS zongheng_new_book_boards_day ON zongheng_new_book_boards(day,observed);
    CREATE TABLE IF NOT EXISTS zongheng_new_book_observations (
      book TEXT NOT NULL, day TEXT NOT NULL, minute TEXT NOT NULL, at TEXT NOT NULL, rank INTEGER NOT NULL,
      popularity INTEGER NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(book,day,minute));
    CREATE INDEX IF NOT EXISTS zongheng_new_book_day ON zongheng_new_book_observations(day);
    CREATE TABLE IF NOT EXISTS zongheng_new_book_archives (
      week TEXT PRIMARY KEY, verified TEXT NOT NULL, evidence TEXT NOT NULL, items TEXT NOT NULL,
      checked_limit INTEGER NOT NULL DEFAULT 50);`);
  if (!db.prepare('PRAGMA table_info(zongheng_new_book_archives)').all().some(({ name }) => name === 'checked_limit'))
    db.exec('ALTER TABLE zongheng_new_book_archives ADD COLUMN checked_limit INTEGER NOT NULL DEFAULT 50');
  initialized.add(db);
}

function archiveSnapshots(db, from, end) {
  return db.prepare(`SELECT week,verified,evidence,items,checked_limit FROM zongheng_new_book_archives
    WHERE week BETWEEN ? AND ? ORDER BY week DESC`).all(weekStart(from), weekStart(end));
}

async function primeArchives(db, { days = 7, asOf, since } = {}, fetchImpl = fetch, now = Date.now) {
  const today = day(now());
  const end = asOf || today;
  if (!validDay(end) || end > today || (since ? !validDay(since) || since>end : ![7, 14, 30, ARCHIVE_WINDOW].includes(days))) return;
  init(db);
  const official = db.prepare(`SELECT payload FROM zongheng_new_book_boards WHERE json_extract(payload,'$.sourceUrl')=?
    ORDER BY day DESC, observed DESC LIMIT 1`).get(SOURCE);
  if (!official) return;
  const advertised = JSON.parse(official.payload);
  if (!valid(advertised) || !advertised.rankWeeks?.length) return;
  const [active, ...closed] = advertised.rankWeeks;
  const earliest = weekStart(since || offset(end, 1 - days));
  const latest = offset(weekStart(end), -7);
  const stored = new Map(archiveSnapshots(db, earliest, latest).map((item) => [item.week, item]));
  const needed = closed.filter((date) => date >= earliest && date <= latest && (stored.get(date)?.checked_limit || 0) < ARCHIVE_LIMIT);
  if (!needed.length) return;
  let requests = archiveRequests.get(db);
  if (!requests) {
    requests = { pending: new Map(), queue: Promise.resolve(), retryAfter: 0 };
    archiveRequests.set(db, requests);
  }
  const verifyWeek = async (date) => {
    if (now() < requests.retryAfter) return;
    try {
      const raw = await request(API, rankRequest(date), fetchImpl, 1_000_000);
      const result = parseApi(raw, date);
      const weeks = officialWeeks(result);
      if (!weeks.includes(date) || !weeks.includes(active) || weeks[0] === date) throw Error('纵横官网历史新书榜期号无法核实。');
      const verifiedAt = new Date(now()).toISOString();
      const snapshot = makeSnapshot(result.resultList, result.rankCount, raw, day(verifiedAt), verifiedAt, SOURCE, []);
      if (!validRows(snapshot, ARCHIVE_LIMIT, false)) throw Error('纵横官网历史新书榜作品或名次无法核实。');
      let precedingPopularity = Infinity;
      const items = snapshot.items.map(({ id, rank, title, author, popularity }) => {
        const measured = popularity <= precedingPopularity;
        if (measured) precedingPopularity = popularity;
        return { id, rank, title, author, popularity: measured ? popularity : null };
      });
      const previous = stored.get(date);
      if (previous && JSON.parse(previous.items).some((b, i) => b.id !== items[i]?.id || b.rank !== items[i].rank ||
          b.title !== items[i].title || b.author !== items[i].author || b.popularity !== items[i].popularity))
        throw Error('纵横官网往期榜的前缀与此前核实记录不一致。');
      db.prepare(`INSERT INTO zongheng_new_book_archives VALUES(?,?,?,?,?) ON CONFLICT(week) DO UPDATE SET
        verified=excluded.verified,evidence=excluded.evidence,items=excluded.items,checked_limit=excluded.checked_limit
        WHERE excluded.checked_limit>zongheng_new_book_archives.checked_limit`)
        .run(date, verifiedAt, snapshot.evidenceSha256, JSON.stringify(items), ARCHIVE_LIMIT);
    } catch {
      requests.retryAfter = now() + 15 * 60_000;
    }
  };
  const pending = needed.map((date) => {
    if (!requests.pending.has(date)) {
      const task = requests.queue.then(() => verifyWeek(date)).finally(() => requests.pending.delete(date));
      requests.queue = task;
      requests.pending.set(date, task);
    }
    return requests.pending.get(date);
  });
  await Promise.all(pending);
}

function writeSnapshot(db, s) {
  if(s.sourceUrl===SOURCE)require('./bookstore-board-days.cjs').remember(db,s);
  db.prepare(`INSERT INTO zongheng_new_book_boards VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    observed=excluded.observed,payload=excluded.payload WHERE excluded.observed>=zongheng_new_book_boards.observed`)
    .run(s.id, s.asOf, s.fetchedAt, JSON.stringify(s));
  const write = db.prepare(`INSERT INTO zongheng_new_book_observations VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(book,day,minute) DO UPDATE SET at=excluded.at,rank=excluded.rank,popularity=excluded.popularity,title=excluded.title,author=excluded.author,source=excluded.source
    WHERE excluded.at>=zongheng_new_book_observations.at`);
  const minute = s.fetchedAt.slice(0, 16) + (s.sourceUrl === LEGACY ? ':html' : '');
  for (const b of s.items) write.run(b.id, s.asOf, minute, s.fetchedAt, b.rank, b.popularity, b.title, b.author, b.popularitySourceUrl);
}

function remember(db, s) {
  if (!valid(s) || s.stale || s.error) return;
  init(db);
  require('./bookstore-board-days.cjs').init(db);
  db.exec('SAVEPOINT zongheng_observation');
  try {
    writeSnapshot(db, s);
    const earliest = offset(s.asOf, -91);
    db.prepare('DELETE FROM zongheng_new_book_boards WHERE day<?').run(earliest);
    db.prepare('DELETE FROM zongheng_new_book_observations WHERE day<?').run(earliest);
    db.exec('RELEASE zongheng_observation');
  } catch (error) {
    db.exec('ROLLBACK TO zongheng_observation; RELEASE zongheng_observation');
    throw error;
  }
}

function selected(db, snapshotId, asOf) {
  init(db);
  const rows = snapshotId ? db.prepare('SELECT payload FROM zongheng_new_book_boards WHERE id=?').iterate(snapshotId) :
    asOf ? db.prepare('SELECT payload FROM zongheng_new_book_boards WHERE day=? ORDER BY observed DESC').iterate(asOf) :
      db.prepare('SELECT payload FROM zongheng_new_book_boards ORDER BY day DESC,observed DESC').iterate();
  for (const row of rows) {
    let s;
    try { s=JSON.parse(row.payload); } catch { continue; }
    if (valid(s) && (!asOf || asOf===s.asOf)) return withTrend(db,s);
  }
  return null;
}

function withTrend(db, s) {
  if (!valid(s)) return s;
  init(db);
  const last = db.prepare(`SELECT at,popularity,source FROM zongheng_new_book_observations
    WHERE book=? AND title=? AND author=? AND source IN (?,?) AND day BETWEEN ? AND ? AND at<? ORDER BY day DESC,minute DESC`);
  return {...s,items:s.items.map(b=>{
    const earlier=[];
    for(const p of last.iterate(b.id,b.title,b.author,...comparisonSources(s.sourceUrl),weekStart(s.asOf),s.asOf,s.fetchedAt)){
      if(isPackagedObservation('zongheng',b.id,p.at,p.popularity))continue;
      earlier.push(trendPoint(p.at,p.popularity,p.source));
      if(earlier.length===15)break;
    }
    const trendPreview=[...earlier.reverse(),trendPoint(s.fetchedAt,b.popularity,b.popularitySourceUrl)];
    return {...b,trendLabel:METRIC,trendUnit:TREND_UNIT,trendPreview};
  })};
}

function dailyChanges(points, previous) {
  return require('./bookstore-board-days.cjs').dailyChanges(points, previous, 'popularity', weekStart);
}

function mergeDailyHistory(local, remote) {
  if(!local?.identity || !remote?.identity || remote.boardKind!==BOARD || remote.bookId!==local.bookId ||
    remote.identity.title!==local.identity.title || remote.identity.author!==local.identity.author ||
    remote.end!==local.end || remote.days!==local.days ||
    !Array.isArray(remote.points) || remote.points.length!==local.points.length)return local;
  const sources=comparisonSources(local.trendSourceUrl);
  const choose=(saved,other)=>{
    // The last day belongs to the edition opened in the desktop. Only settled prior days can be supplemented.
    if(!other || other.day!==saved.day || saved.day===local.end)return saved;
    const metricOK=count(other.popularity) && Number.isFinite(Date.parse(other.metricObservedAt)) &&
      day(other.metricObservedAt)===saved.day && sources.includes(other.metricSourceUrl) &&
      !isPackagedObservation('zongheng',local.bookId,other.metricObservedAt,other.popularity);
    const boardOK=Number.isFinite(Date.parse(other.observedAt)) && day(other.observedAt)===saved.day && sources.includes(other.sourceUrl);
    const onBoard=other.state==='ranked' && Number.isInteger(other.rank) && other.rank>=1 && other.rank<=LIMIT &&
      metricOK && other.metricObservedAt===other.observedAt && other.metricSourceUrl===other.sourceUrl;
    const outside=other.state==='outside' && other.rank===null &&
      (other.popularity===null || metricOK && other.metricObservedAt<=other.observedAt);
    if(!(boardOK && (onBoard || outside)))return saved;
    const merged={...saved};
    if(!saved.observedAt || saved.observedAt<other.observedAt)
      Object.assign(merged,{state:other.state,rank:other.rank,sourceUrl:other.sourceUrl,observedAt:other.observedAt});
    if(metricOK && (saved.popularity==null || !saved.metricObservedAt || saved.metricObservedAt<other.metricObservedAt))
      Object.assign(merged,{popularity:other.popularity,metricObservedAt:other.metricObservedAt,metricSourceUrl:other.metricSourceUrl,metricSourceName:NAME});
    return merged;
  };
  const sameBoardSource=remote.trendSourceUrl===local.trendSourceUrl;
  const previous=sameBoardSource?choose(local.previous,remote.previous):local.previous;
  const points=sameBoardSource?dailyChanges(local.points.map((p,i)=>choose(p,remote.points[i])),previous):local.points;
  // A settled weekly edition has its own original source, independent of today's live mirror.
  const weeks=new Map(local.periodSeries.map(p=>[p.periodStart,p]));
  for(const p of Array.isArray(remote.periodSeries)?remote.periodSeries:[]){
    if(!validDay(p?.periodStart) || p.periodStart!==weekStart(p.periodStart) || p.periodEnd!==offset(p.periodStart,6) ||
       p.periodEnd<offset(local.end,1-local.days) || p.periodEnd>=weekStart(local.end) || !count(p.value) ||
       !Number.isSafeInteger(p.rank) || p.rank<1 || p.rank>ARCHIVE_LIMIT || p.sourceUrl!==SOURCE ||
       !Number.isFinite(Date.parse(p.verifiedAt)) || !/^[a-f0-9]{64}$/.test(p.evidenceSha256))continue;
    if(!weeks.has(p.periodStart))weeks.set(p.periodStart,p);
  }
  const periodSeries=[...weeks.values()].sort((a,b)=>a.periodStart.localeCompare(b.periodStart));
  const milestones=periodSeries.map(p=>({day:p.periodStart,periodEnd:p.periodEnd,period:'week',popularity:p.value,
    rank:p.rank,verifiedAt:p.verifiedAt,sourceUrl:p.sourceUrl,evidenceSha256:p.evidenceSha256})).reverse();
  const readings=new Map(local.intraday.popularity.map(p=>[p.at,p]));
  const lastAt=local.points.at(-1)?.metricObservedAt;
  if(sameBoardSource && remote.intraday?.bookId===local.bookId && remote.intraday.day===local.end && Array.isArray(remote.intraday.popularity)){
    for(const p of remote.intraday.popularity){
      if(!p || !count(p.value) || !Number.isFinite(Date.parse(p.at)) || day(p.at)!==local.end || !lastAt ||
        isPackagedObservation('zongheng',local.bookId,p.at,p.value) || Date.parse(p.at)>=Date.parse(lastAt) || !sources.includes(p.url) || readings.has(p.at))continue;
      readings.set(p.at,{at:p.at,value:p.value,url:p.url});
    }
  }
  const intraday={...local.intraday,popularity:[...readings.values()].sort((a,b)=>a.at.localeCompare(b.at))};
  return {...local,previous,points,periodSeries,milestones,intraday,observed:points.filter(p=>p.observedAt).length,ranked:points.filter(p=>p.rank!=null).length};
}

function history(db, id, { days = 7, asOf, snapshotId } = {}, now = Date.now) {
  bookUrl(id);
  const today = day(now());
  const end = asOf || today;
  if (!validDay(end) || end > today || ![7, 14, 30, 90].includes(days)) throw Error('纵横新书榜观测日期范围无效。');
  init(db);
  const from = offset(end, -days);
  const latest = db.prepare(`SELECT id,day,observed AS at,json_extract(payload,'$.sourceUrl') AS source
    FROM zongheng_new_book_boards WHERE day BETWEEN ? AND ? ORDER BY observed DESC`).all(from, end)
    .filter(row=>!isPackagedSnapshot({id:row.id,fetchedAt:row.at}));
  const snapshot = snapshotId ? selected(db, snapshotId, end) : null;
  if (snapshotId && !snapshot) throw Error('所选纵横榜单数据已过期或尚未同步。');
  const snapshotBook = snapshot?.items.find((b) => b.id === id);
  const current = snapshot || selected(db, undefined, end);
  const reference = current?.items.find((b) => b.id === id);
  const trendSourceUrl = current?.sourceUrl || latest[0]?.source || SOURCE;
  const boardTimes = new Map();
  for(const b of latest)if(b.source===trendSourceUrl && !boardTimes.has(b.day))boardTimes.set(b.day,b);
  if (snapshot) boardTimes.set(end, { at: snapshot.fetchedAt, source: snapshot.sourceUrl });
  const sources = comparisonSources(trendSourceUrl);
  const candidates = db.prepare(`SELECT day,at,rank,popularity,title,author,source FROM zongheng_new_book_observations WHERE book=? AND day BETWEEN ? AND ?
    AND source IN (?,?) ORDER BY at`).all(id, from, end, ...sources).filter(r=>(!snapshot || r.day!==end || r.at<=snapshot.fetchedAt) && !isPackagedObservation('zongheng',id,r.at,r.popularity));
  const known=reference || candidates.at(-1);
  const rows=candidates.filter(r=>r.title===known.title && r.author===known.author);
  const daily = new Map(rows.map((p) => [p.day, p]));
  if (snapshotBook) daily.set(end, { at: snapshot.fetchedAt, rank: snapshotBook.rank, popularity: snapshotBook.popularity, source: snapshotBook.popularitySourceUrl });
  const point = (date) => {
    const board = boardTimes.get(date);
    const checkedAt = board?.at;
    const observation = daily.get(date);
    const doesRank = Boolean(checkedAt && (snapshot && date === end ? snapshotBook : observation?.at === checkedAt));
    return {
      day: date, state: doesRank ? 'ranked' : checkedAt ? 'outside' : 'missing',
      rank: doesRank ? observation.rank : null, popularity: observation?.popularity ?? null,
      observedAt: checkedAt || null, sourceUrl: (doesRank ? observation.source : board?.source) || null,
      metricObservedAt: observation?.at || null, metricSourceUrl: observation?.source || null,
      metricSourceName: observation ? NAME : null
    };
  };
  const previous = point(from);
  const points = dailyChanges(Array.from({length:days},(_,i)=>point(offset(from,i+1))),previous);
  const intraday = rows.filter((p) => p.day === end).map((p) => ({ at: p.at, value: p.popularity, url: p.source }));
  if (snapshotBook && !intraday.some((p) => p.at === snapshot.fetchedAt)) {
    intraday.push({ at: snapshot.fetchedAt, value: snapshotBook.popularity, url: snapshotBook.popularitySourceUrl });
  }
  const milestones = known ? archiveSnapshots(db, offset(from, 1), offset(weekStart(end), -7)).flatMap((archive) => {
    const book = JSON.parse(archive.items).find((entry) => entry.id === id && entry.title === known.title && entry.author === known.author);
    return book ? [{ day: archive.week, periodEnd: offset(archive.week, 6), period: 'week', popularity: book.popularity, rank: book.rank,
      verifiedAt: archive.verified, sourceUrl: SOURCE, evidenceSha256: archive.evidence }] : [];
  }) : [];
  const periodSeries = milestones.filter(({ popularity }) => count(popularity)).map(({ day, periodEnd, popularity, rank, verifiedAt, sourceUrl, evidenceSha256 }) =>
    ({ periodStart: day, periodEnd, value: popularity, rank, verifiedAt, sourceUrl, evidenceSha256 })).reverse();
  return {
    bookId: id, end, days, boardKind: BOARD, identity:known?{title:known.title,author:known.author}:null,
    trendSourceUrl, points, previous, publications: [],
    milestones, periodSeries,
    observed: points.filter((p) => p.observedAt).length, ranked: points.filter((p) => p.rank != null).length,
    intraday: { bookId: id, day: end, popularity: intraday }
  };
}

module.exports = { API, ID, NAME, SCHEMA, BOARD, METRIC, TREND_UNIT, SOURCE, LEGACY, LIMIT, bookUrl, chapterUrl, coverUrl,
  readPage, readAuthorWorks, readPositionPage, readPosition, collect, valid, remember, selected, primeArchives, withTrend, history, mergeDailyHistory, day, offset, validDay, weekStart };
