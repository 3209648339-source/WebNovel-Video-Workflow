'use strict';

const { createHash } = require('node:crypto');
const publication = require('./qidian-publication.cjs');
const previews = require('./qidian-opening.cjs');
const { Readership } = require('./qidian-readership.cjs');
const { collect:collectMarketSignals, isMarketSourceUrl } = require('./qidian-market-signals.cjs');

const DAY = 86400000;
const READERSHIP_VERSION = 3;
const MARKET_SIGNAL_VERSION = 1;
const MARKET_POLL_MS = 30 * 60000;
const MARKET_BUDGET_MS = 8000;
const SALES = 'https://www.qidian.com/rank/hotsales/';
const ARCHIVES = ['dylan-byte-max', 'joy999123'];
const instances = new WeakMap();
const isoDay = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
const offsetDay = (day, offset) => new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);
const isDay = (day) => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(day)) && offsetDay(day, 0) === day;
const source = (repo, date) => 'https://raw.githubusercontent.com/' + repo + '/novel-tracker/main/data/qidian/' +
  (date ? 'history/' + date + '.json' : 'latest.json');
const officialBook = (id) => 'https://www.qidian.com/book/' + id + '/';
const trim = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

function sameBook(first, second) {
  return !!first?.author && !!second && first.id === (second.id ?? second.bookId) &&
    (!second.bookId || second.bookId === first.id) && first.title === second.title && first.author === second.author;
}

function validMarketSignal(signal, book, day, now) {
  if (!sameBook(book, signal) || signal.bookId !== book.id || signal.provider !== '书荒雷达' ||
      (signal.asOf && signal.asOf !== day) || !Number.isSafeInteger(signal.value) || signal.value < 0 ||
      typeof signal.displayValue !== 'string' || !/^\d+(?:\.\d+)?[万亿]?$/.test(signal.displayValue)) return false;
  const updated = Date.parse(signal.sourceUpdatedAt), observed = Date.parse(signal.observedAt);
  if (!Number.isFinite(updated) || !Number.isFinite(observed) || isoDay(updated) !== day ||
      observed < updated || observed > now || !isMarketSourceUrl(signal.sourceUrl)) return false;
  const url = new URL(signal.sourceUrl);
  const ranking = url.pathname === '/qidian/rankings/';
  if (signal.kind === 'readingIndexRank')
    return ranking && url.searchParams.get('rank_type') === 'readindex' &&
      signal.period === day && signal.label === '阅读指数榜' && signal.unit === '名' && signal.precision === 'rank' &&
      signal.value > 0 && signal.displayValue === String(signal.value);
  return signal.kind === 'monthlyVotes' && signal.period === day.slice(0, 7) && signal.label === '本月月票' &&
    signal.unit === '张' && (signal.precision === 'integer' ? signal.displayValue === String(signal.value) :
      signal.precision === 'rounded' && Math.round(parseFloat(signal.displayValue) *
      ({'万':10000,'亿':100000000}[signal.displayValue.at(-1)] || 0)) === signal.value && /[万亿]$/.test(signal.displayValue));
}

function preferMarket(current, candidate) {
  if (!current) return true;
  if (candidate.kind !== current.kind) return candidate.kind === 'readingIndexRank';
  const delta = Date.parse(candidate.sourceUpdatedAt) - Date.parse(current.sourceUpdatedAt);
  return delta > 0 || (delta === 0 && Date.parse(candidate.observedAt) > Date.parse(current.observedAt));
}

function salesMovement(book, record, previous) {
  if (!book.author || !previous || previous.day !== offsetDay(record.day, -1) || previous.books.length !== 50) return null;
  const before = previous.books.find(other => other.id === book.id);
  if (before && !sameBook(book, before)) return null;
  const value = before ? before.rank - book.rank : null;
  const displayValue = value === null ? '新入前50' : value === 0 ? '持平' : (value > 0 ? '上升' : '下降') + Math.abs(value) + '位';
  return {asOf:record.day, bookId:book.id, title:book.title, author:book.author, kind:'salesRankChange',
    label:'畅销榜较前一日', unit:'位', value, displayValue, precision:'rank', period:record.day,
    provider:'起点畅销榜公开日榜存档', sourceUrl:record.sourceUrl, sourceUpdatedAt:record.observedAt,
    observedAt:record.observedAt, rank:book.rank, previousDay:previous.day, previousRank:before?.rank ?? null,
    previousSourceUrl:previous.sourceUrl, previousObservedAt:previous.observedAt};
}

async function readJson(url, signal) {
  const timeout = AbortSignal.timeout(11000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout, redirect: 'error' });
  if (!response.ok) throw Object.assign(Error('存档暂不可用'), { status: response.status });
  const data = await response.text();
  if (data.length > 512000) throw Error('此份榜单超出预期大小。');
  return JSON.parse(data);
}

function readSales(raw, repo, expectedDay, now) {
  const day = raw?.update_date;
  const stamp = String(raw?.update_time || '');
  if (!isDay(day) || (expectedDay && day !== expectedDay) || raw.platform !== 'qidian' ||
      raw.source_url !== SALES || raw.source !== '起点中文网·每日畅销榜' || raw.total_count !== 50 ||
      !Array.isArray(raw.books) || raw.books.length !== 50 ||
      !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(stamp) || stamp.slice(0, 10) !== day) return null;
  const observation = Date.parse(stamp.replace(' ', 'T') + '+08:00');
  if (!Number.isFinite(observation) || observation > now + 60000) return null;
  const ids = new Set(), ranks = new Set(), books = [];
  for (const row of raw.books) {
    if (!row || typeof row.book_url !== 'string') return null;
    const id = String(row.book_id || ''), rank = row.rank, title = trim(row.book_name, 200);
    if (!/^[1-9]\d{4,14}$/.test(id) || !title || !Number.isInteger(rank) || rank < 1 || rank > 50 ||
        ids.has(id) || ranks.has(rank) || row.book_url.replace(/\/?$/, '/') !== officialBook(id)) return null;
    ids.add(id);
    ranks.add(rank);
    books.push({ id, bookId: id, rank, title, author: trim(row.author, 120),
      category: trim(row.primary_tag, 64), tags: (Array.isArray(row.all_tags) ? row.all_tags : []).slice(0, 10).map(t => trim(t, 45)).filter(Boolean),
      status: trim(row.status, 32), abstract: trim(row.abstract, 520), url: officialBook(id) });
  }
  return { day, observedAt: new Date(observation).toISOString(), repo, sourceUrl: source(repo, day),
    books: books.sort((a, b) => a.rank - b.rank) };
}

class QidianIndex {
  constructor(db, { read = readJson, now = Date.now, readOpening = previews.readOpening, readPage = publication.page,
    cover = require('./fanqie-book-dossier.cjs').fetchCover, marketSeed = require('./qidian-market-seed.json'),
    collectMarket = collectMarketSignals } = {}) {
    this.db = db;
    this.read = read;
    this.now = now;
    this.readOpening = readOpening;
    this.readPage = readPage;
    this.cover = cover;
    this.marketSeed = marketSeed;
    this.collectMarket = collectMarket;
    this.seededMarketRecord = null;
    this.marketPreviousMiss = null;
    this.readership = new Readership(db, readPage, now);
    this.editions = new Map();
    this.openings = new Map();
    this.pending = new Map();
    this.missing = new Map();
    this.lastCheck = null;
    this.lastCheckFailed = false;
    db.exec('CREATE TABLE IF NOT EXISTS qidian_sales_days (day TEXT PRIMARY KEY, observed_at TEXT NOT NULL, payload TEXT NOT NULL)');
    db.exec(`CREATE TABLE IF NOT EXISTS qidian_market_signals (
      day TEXT NOT NULL, book_id TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL, kind TEXT NOT NULL,
      source_time INTEGER NOT NULL, observed INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(day,book_id,title,author,kind));
      CREATE TABLE IF NOT EXISTS qidian_market_poll (provider TEXT PRIMARY KEY, retry_at INTEGER NOT NULL)`);
  }

  once(key, fn) {
    if (!this.pending.has(key)) {
      const task = Promise.resolve().then(fn).finally(() => this.pending.delete(key));
      this.pending.set(key, task);
    }
    return this.pending.get(key);
  }

  stored(day) {
    const row = day
      ? this.db.prepare('SELECT payload FROM qidian_sales_days WHERE day=?').get(day)
      : this.db.prepare('SELECT payload FROM qidian_sales_days ORDER BY day DESC LIMIT 1').get();
    return row ? JSON.parse(row.payload) : null;
  }

  save(record) {
    this.db.prepare('INSERT INTO qidian_sales_days(day,observed_at,payload) VALUES (?,?,?) ON CONFLICT(day) DO UPDATE SET observed_at=excluded.observed_at,payload=excluded.payload WHERE excluded.observed_at>qidian_sales_days.observed_at')
      .run(record.day, record.observedAt, JSON.stringify(record));
  }

  async from(repo, day, signal) {
    try {
      return readSales(await this.read(source(repo, day), signal), repo, day, this.now());
    } catch { return null; }
  }

  async latest(force = false) {
    const lifetime = this.lastCheckFailed ? 120000 : 10 * 60000;
    if (!force && this.lastCheck !== null && this.now() - this.lastCheck < lifetime) {
      const cached = this.stored();
      if (cached) return { record: cached, failed: this.lastCheckFailed, checkedAt: this.lastCheck };
    }
    return this.once('latest', async () => {
      const candidates = (await Promise.all(ARCHIVES.map(repo => this.from(repo)))).filter(Boolean);
      for (const record of candidates) this.save(record);
      this.lastCheck = this.now();
      this.lastCheckFailed = !candidates.length;
      const record = this.stored();
      if (!record) throw Error('两份起点畅销榜存档都未返回完整的 50 本书，请稍后重试。');
      return { record, failed: this.lastCheckFailed, checkedAt: this.lastCheck };
    });
  }

  async dated(day, retry = false) {
    const saved = this.stored(day);
    if (saved) return saved;
    if (!retry && this.missing.has(day) && this.now() - this.missing.get(day) < 120000) return null;
    return this.once('day:' + day, async () => {
      for (const repo of ARCHIVES) {
        const record = await this.from(repo, day);
        if (record) { this.save(record); return this.stored(day); }
      }
      this.missing.set(day, this.now());
      if (this.missing.size > 120) this.missing.delete(this.missing.keys().next().value);
      return null;
    });
  }

  marketEntries(record) {
    const books = new Map(record.books.map(book => [book.id, book])), best = new Map();
    const add = signal => {
      const book = books.get(signal?.bookId);
      if (validMarketSignal(signal, book, record.day, this.now()) && preferMarket(best.get(book.id), signal))
        best.set(book.id, {...signal, asOf:record.day});
    };
    for (const row of this.db.prepare('SELECT payload FROM qidian_market_signals WHERE day=?').all(record.day)) {
      try { add(JSON.parse(row.payload)); } catch { /* An invalid optional observation cannot hide the sales board. */ }
    }
    if (this.marketSeed?.asOf === record.day) for (const signal of this.marketSeed.signals) add(signal);
    return best;
  }

  saveMarket(record, signals) {
    const books = new Map(record.books.map(book => [book.id, book]));
    const put = this.db.prepare(`INSERT INTO qidian_market_signals(day,book_id,title,author,kind,source_time,observed,payload)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(day,book_id,title,author,kind) DO UPDATE SET
      source_time=excluded.source_time,observed=excluded.observed,payload=excluded.payload
      WHERE excluded.source_time>qidian_market_signals.source_time OR
      (excluded.source_time=qidian_market_signals.source_time AND excluded.observed>qidian_market_signals.observed)`);
    this.db.exec('SAVEPOINT qidian_market_save');
    try {
      for (const signal of signals) {
        if (!validMarketSignal(signal, books.get(signal?.bookId), record.day, this.now())) continue;
        put.run(record.day, signal.bookId, signal.title, signal.author, signal.kind, Date.parse(signal.sourceUpdatedAt),
          Date.parse(signal.observedAt), JSON.stringify(signal));
      }
      this.db.exec('RELEASE qidian_market_save');
    } catch (error) {
      this.db.exec('ROLLBACK TO qidian_market_save; RELEASE qidian_market_save');
      throw error;
    }
  }

  async refreshMarket(record) {
    if (this.marketSeed?.asOf === record.day && this.seededMarketRecord !== record.observedAt) {
      this.saveMarket(record, this.marketSeed.signals);
      this.seededMarketRecord = record.observedAt;
    }
    const now = this.now();
    if (record.day < isoDay(now - DAY) || (record.day < isoDay(now) &&
        (this.marketSeed?.asOf === record.day || this.stored()?.day !== record.day)) ||
        !this.collectMarket || !record.books.some(b => b.author) ||
        now < Number(this.marketSeed?.retryAt || 0)) return;
    return this.once('market:'+record.day, async () => {
      const provider = '书荒雷达';
      const claimed = this.db.prepare(`INSERT INTO qidian_market_poll(provider,retry_at) VALUES (?,?)
        ON CONFLICT(provider) DO UPDATE SET retry_at=excluded.retry_at WHERE qidian_market_poll.retry_at<=?`)
        .run(provider, now + MARKET_POLL_MS, now);
      if (!claimed.changes) return;
      const detailUrls = {...this.marketSeed?.detailUrls};
      for (const signal of this.marketSeed?.signals || [])
        if (signal.sourceUrl?.startsWith('https://leida.lzys.cc/book/')) detailUrls[signal.bookId] = signal.sourceUrl;
      const result = await this.boundedMarket(signal =>
        this.collectMarket(record.books,{asOf:record.day,now:this.now,signal,detailUrls}), MARKET_BUDGET_MS);
      if (!result) return;
      const retryAt = typeof result.retryAt === 'string' ? Date.parse(result.retryAt) : result.retryAt;
      if (Number.isSafeInteger(retryAt) && retryAt > now)
        this.db.prepare('UPDATE qidian_market_poll SET retry_at=max(retry_at,?) WHERE provider=?').run(retryAt, provider);
      if (result.asOf === record.day && Array.isArray(result.signals)) this.saveMarket(record, result.signals);
    });
  }

  async boundedMarket(load, duration) {
    const controller = new AbortController();
    const interrupt = setTimeout(() => controller.abort(), duration);
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(() => load(controller.signal)).catch(() => null),
        new Promise(resolve => {timer = setTimeout(() => resolve(null), duration + 200);})]);
    } finally { clearTimeout(interrupt); clearTimeout(timer); }
  }

  marketPrevious(day) {
    const previousDay = offsetDay(day, -1);
    if (this.stored(previousDay) || (this.marketPreviousMiss?.day === previousDay &&
        this.now() - this.marketPreviousMiss.at < 120000)) return;
    return this.once('market-prev:'+previousDay, async () => {
      const record = await this.boundedMarket(async signal => {
        for (const repo of ARCHIVES) {
          if (signal.aborted) break;
          const previous = await this.from(repo, previousDay, signal);
          if (previous && !signal.aborted) return previous;
        }
        return null;
      }, 3500);
      if (record) this.save(record);
      else this.marketPreviousMiss = {day:previousDay,at:this.now()};
    });
  }

  marketMatches(snapshot, record) {
    if (!record || record.day !== snapshot.asOf || (snapshot.platform && snapshot.platform !== 'qidian')) return false;
    if (snapshot.indexedQidian === true && Array.isArray(snapshot.items))
      return snapshot.items.length === record.books.length && record.books.every((book,i) =>
        snapshot.items[i]?.rank === book.rank && (snapshot.items[i]?.id ?? snapshot.items[i]?.bookId) === book.id);
    return snapshot.schema === 'reignix.qidian.book.v1' && record.books.some(book => sameBook(book, snapshot) &&
      (snapshot.rank == null || snapshot.rank === book.rank));
  }

  withCachedMarketSignals(snapshot) {
    if (!snapshot || !isDay(snapshot.asOf)) return snapshot;
    const record = this.stored(snapshot.asOf), matches = this.marketMatches(snapshot, record);
    const signals = matches ? this.marketEntries(record) : null;
    const previous = matches ? this.stored(offsetDay(record.day, -1)) : null;
    const apply = (item, book) => ({...item, marketSignal:matches && sameBook(book, item)
      ? signals.get(book.id) || salesMovement(book,record,previous) : null});
    const result = snapshot.indexedQidian === true && Array.isArray(snapshot.items)
      ? {...snapshot, items:snapshot.items.map((row,i) => apply(row,record?.books[i]))}
      : apply(snapshot, record?.books.find(book => book.id === (snapshot.id ?? snapshot.bookId)));
    return {...result, marketSignalVersion:MARKET_SIGNAL_VERSION};
  }

  async withMarketSignals(snapshot, {cachedOnly=false}={}) {
    if (cachedOnly || !snapshot || !isDay(snapshot.asOf) || snapshot.asOf > isoDay(this.now()) ||
        snapshot.asOf < offsetDay(isoDay(this.now()), -365)) return this.withCachedMarketSignals(snapshot);
    const record = this.stored(snapshot.asOf) || await this.dated(snapshot.asOf);
    if (this.marketMatches(snapshot, record)) {
      const existing = this.marketEntries(record);
      const lacksSignal = record.books.some(book => book.author && !existing.has(book.id));
      await Promise.allSettled([this.refreshMarket(record), lacksSignal ? this.marketPrevious(record.day) : null]);
    }
    return this.withCachedMarketSignals(snapshot);
  }

  async rank(force = false) {
    const { record, failed, checkedAt } = await this.latest(force);
    const checked = new Date(checkedAt).toISOString(), stale = failed || record.day !== isoDay(this.now());
    const items = record.books.map(row => {
      const reading = this.readerEntry(row);
      return {...row, boardTag:'畅销榜', metrics:{榜种:'畅销榜'}, readership:reading.readership, readershipState:reading.state};
    });
    return this.withMarketSignals({ schema: 'shengjiang.research-snapshot.v1', id: 'qidian-sales-' + fingerprint([record.observedAt, record.books]),
      kind: 'novel', mode: 'ranking', platform: 'qidian', sourceId: 'qidian-public', indexedQidian: true,
      sourceName: '起点畅销榜 · 公开日榜存档', sourceUrl: record.sourceUrl, sourcePageUrl: SALES, origin: 'public_archive',
      status: 'ok', asOf: record.day, sourceUpdatedAt: record.observedAt, fetchedAt: record.observedAt,
      collectedAt: checked, stale, warnings: failed ? ['本次核对失败，保留上次观测。'] : [],
      items, readershipVersion:READERSHIP_VERSION, coverage:{count:items.length, limit:50, verifiedReaders:items.filter(row=>row.readershipState==='observed').length},
      contentAuthority:'untrusted_source_data' });
  }

  readerEntry(book) {
    const cached = this.readership.cached(book);
    const readership = cached?.result || null;
    const reason = !book.author ? 'missing_author' : cached?.reason || 'pending';
    const state = readership ? (readership.stale ? 'unavailable' : 'observed')
      : reason === 'source_unavailable' ? 'unavailable' : reason === 'pending' ? 'pending' : 'missing';
    return {id:book.id, readership, state, reason, sourceChecks:cached?.proof?.checks || [],
      checkedAt:cached ? new Date(cached.checked).toISOString() : null};
  }

  async observe(book, force = false, canStore) {
    try {
      await this.readership.measure(book, force, canStore);
      if (canStore && !canStore()) return {id:book.id, readership:null, state:'unavailable', reason:'superseded', checkedAt:null};
      return this.readerEntry(book);
    } catch {
      if (canStore && !canStore()) return {id:book.id, readership:null, state:'unavailable', reason:'superseded', checkedAt:null};
      const check = this.readership.cached(book);
      return {id:book.id, readership:check?.result ? {...check.result, stale:true} : null,
        state:'unavailable', reason:'source_unavailable', checkedAt:check ? new Date(check.checked).toISOString() : null};
    }
  }

  async readerCoverage() {
    const { record, failed } = await this.latest();
    const gaps = [], providers = {};
    for (const book of record.books) {
      const row = this.readerEntry(book);
      if (row.state === 'observed') {
        const source = row.readership.provider;
        providers[source] = (providers[source] || 0) + 1;
      } else gaps.push({id:book.id, rank:book.rank, title:book.title, state:row.state,
        reason:row.readership?.stale && row.reason === 'verified' ? 'expired_observation' : row.reason,
        checkedAt:row.checkedAt, sourceChecks:row.sourceChecks});
    }
    return {schema:'reignix.qidian.reader-coverage.v1', readershipVersion:READERSHIP_VERSION, platform:'qidian', asOf:record.day,
      sourceUpdatedAt:record.observedAt, sourceUrl:record.sourceUrl, sourceCheckFailed:failed,
      checkedAt:new Date(this.now()).toISOString(), total:record.books.length,
      verified:record.books.length-gaps.length, providers, gaps};
  }

  async readerBatch(day, ids, force = false) {
    if (!isDay(day) || day > isoDay(this.now()) || day < offsetDay(isoDay(this.now()), -365) ||
        !Array.isArray(ids) || !ids.length || ids.length > 6 || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== 'string' || !/^[1-9]\d{4,14}$/.test(id))) throw Error('请选择本期起点榜中的一至六部作品。');
    const record = await this.dated(day);
    const books = ids.map(id => record?.books.find(row => row.id === id));
    if (books.some(row => !row)) throw Error('作品不在这期起点畅销榜。');
    const items = await Promise.all(books.map(book => this.observe(book, force)));
    return { schema:'reignix.qidian.readership.v1', readershipVersion:READERSHIP_VERSION, asOf:day, items };
  }

  async history(id, end, days, retry = false) {
    if (!/^[1-9]\d{4,14}$/.test(id) || ![7,14,30,90].includes(days) || !isDay(end) || end > isoDay(this.now()) || end < offsetDay(isoDay(this.now()),-365))
      throw Error('请选择有效的日期范围。');
    const dates = Array.from({ length: days }, (_, i) => offsetDay(end, i - days + 1));
    const points = new Array(days);
    let cursor = 0;
    const worker = async () => {
      while (cursor < days) {
        const i = cursor++, date = dates[i], snap = await this.dated(date, retry);
        const row = snap?.books.find(b => b.id === id);
        points[i] = { day: date, state: row ? 'ranked' : snap ? 'outside' : 'missing', rank: row?.rank ?? null,
          observedAt: snap?.observedAt ?? null, sourceUrl: snap?.sourceUrl ?? null };
      }
    };
    await Promise.all(Array.from({ length: Math.min(days, 4) }, worker));
    return { bookId: id, days, end, points, observed: points.filter(p => p.state !== 'missing').length,
      ranked: points.filter(p => p.state === 'ranked').length };
  }

  async book(id, days = 7, selectedDay, retry=false) {
    if (typeof id !== 'string' || !/^[1-9]\d{4,14}$/.test(id)) throw Error('起点作品编号无效。');
    if (selectedDay && (!isDay(selectedDay) || selectedDay > isoDay(this.now()) ||
       selectedDay < offsetDay(isoDay(this.now()), -365))) throw Error('超出可查询的日榜范围。');
    const record = selectedDay ? await this.dated(selectedDay) : (await this.latest()).record;
    const book = record?.books.find(b => b.id === id);
    if (!book) throw Error('所选起点榜单没有该书的记录。');
    const [hist,edition,coverData,opening,honors,reader]=await Promise.all([this.history(id,record.day,days,retry),this.edition(book,retry),
      book.author ? this.cover('https://bookcover.yuewen.com/qdbimg/349573/'+id+'/150.webp',id) : '',
      this.opening(id,record.day,retry),
      book.author ? this.once('honors:'+id,()=>publication.honors(book,this.readPage).catch(()=>null)):null,
      this.readerBatch(record.day,[id],retry)]);
    const related = record.books.filter(b => b.id !== id && b.category === book.category).slice(0, 4);
    let profile=null;
    if(edition?.sourceUrl){
      const {chapters,opening:refs,...metadata}=edition;
      profile=metadata;
      profile.catalogOpening=(refs||[]).map(({number,title,words,url})=>({number,title,words,url}));
      const coveredEnd=isoDay(Date.parse(edition.checkedAt));
      hist.publications=publication.publications(edition,record.day).filter(p=>p.day<=coveredEnd);
    }
    return this.withMarketSignals({ schema: 'reignix.qidian.book.v1', platform: 'qidian', ...book, asOf: record.day, observedAt: record.observedAt,
      editionVersion:2,readershipVersion:READERSHIP_VERSION,profile,coverData,honors,readership:reader.items[0].readership,readershipState:reader.items[0].state,
      readershipChecks:reader.items[0].sourceChecks,
      readershipHistory:this.readership.history(book),
      chapters:opening.chapters,history: hist, sourceUrl: record.sourceUrl, officialUrl: record.officialUrl || SALES, related,
      evidenceId: fingerprint([id, record.observedAt,book,hist.points,profile?.updatedAt,opening.chapters]) });
  }

  async bookRow(id, day) {
    if (typeof id !== 'string' || !/^[1-9]\d{4,14}$/.test(id) || !isDay(day) ||
        day > isoDay(this.now()) || day < offsetDay(isoDay(this.now()),-365)) throw Error('作品或统计日无效。');
    const book=(await this.dated(day))?.books.find(row=>row.id===id);
    if(!book)throw Error('该作品未出现在所选日榜。');
    return book;
  }

  async edition(book, retry=false) {
    if(!book.author)return null;
    const key=JSON.stringify([book.id,book.title,book.author]);
    const cached=this.editions.get(key);
    if(cached && cached.expires>this.now() && (!retry || cached.value?.complete))return cached.value;
    return this.once('edition:'+key,async()=>{
      let value=null;
      try {value=await previews.readEdition(book,this.readPage);} catch {}
      if(value)value.checkedAt=new Date(this.now()).toISOString();
      const useStale=cached?.value?.sourceUrl && (!value || (!value.complete && cached.value.complete));
      if(useStale)value={...cached.value,stale:true};
      this.editions.set(key,{value,expires:this.now()+(value?.complete&&!useStale?15*60000:60000)});
      if(this.editions.size>50)this.editions.delete(this.editions.keys().next().value);
      return value;
    });
  }

  async updateWords(id,asOf,day) {
    if(!isDay(day) || !isDay(asOf) || day>asOf || day<offsetDay(asOf,-89))throw Error('超出可查询的更新日期。');
    const book=await this.bookRow(id,asOf);
    return this.once('words:'+id+':'+day,async()=>({bookId:id,...await publication.dayWords(this.db,book,await this.edition(book),day,this.readPage)}));
  }

  async opening(id, day, retry=false) {
    const book=await this.bookRow(id,day);
    const key = JSON.stringify([id,book.title,book.author]);
    const cached=this.openings.get(key);
    if(cached && cached.expires>this.now() && (!retry || cached.value.chapters.length===3))return cached.value;
    return this.once('opening:'+key,async()=>{
      const edition=await this.edition(book,retry);
      const value=await this.readOpening(book,this.readPage,edition);
      for(const previous of cached?.value.chapters || []) {
        const same=edition?.opening?.some(ch=>ch.number===previous.number && ch.title===previous.title && (ch.url===previous.url || ch.sampleUrl===previous.url));
        if(same && !value.chapters.some(ch=>ch.number===previous.number))value.chapters.push(previous);
      }
      value.chapters.sort((a,b)=>a.number-b.number);
      this.openings.set(key,{value,expires:this.now()+(value.chapters.length===3?3600000:120000)});
      if(this.openings.size>12)this.openings.delete(this.openings.keys().next().value);
      return value;
    });
  }
}

function getIndex(db, options) {
  if (!instances.has(db)) instances.set(db, new QidianIndex(db, options));
  return instances.get(db);
}
module.exports = { QidianIndex, getIndex, readSales, SALES, isoDay, offsetDay, source, READERSHIP_VERSION, MARKET_SIGNAL_VERSION };
