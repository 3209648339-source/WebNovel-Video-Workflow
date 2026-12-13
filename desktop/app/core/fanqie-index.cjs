'use strict';

const {
  stateOf,
  dataDay,
  digest,
  metrics,
  officialPage,
  officialBook,
  publicText
} = require('./fanqie-ranking.cjs');
const ROOT = 'https://fanqienovel.com/rank';
const PAGE_SIZE = 20;
const HOUR = 3600000;
const instances = new WeakMap();

async function eachLimit(values, limit, work) {
  let next = 0;
  async function worker() {
    while (next < values.length) {
      const i = next++;
      await work(values[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
}

function pageSource(group) {
  return (
    ROOT +
    '/' +
    (group.gender === 'm' ? '1' : '0') +
    '_' +
    (group.list === 'read' ? '2' : '1') +
    '_' +
    group.categoryId
  );
}
function scopeKey(scope) {
  return [scope.gender, scope.list, scope.categoryId].join('/');
}
function sourcePaused(error) {
  return error?.code === 'FANQIE_READER_PAUSED' || [401, 403, 429].includes(error?.status);
}
function indexRows(index) {
  const books = new Map();
  for (const group of index.groups) {
    for (const row of group.items) {
      const member = {
        gender: group.gender,
        list: group.list,
        categoryId: group.categoryId,
        category: group.category,
        rank: row.rank,
        move: row.move,
        readers: row.readers,
        sourceUrl: pageSource(group),
        page: row.nativePage,
        checkedAt: row.checkedAt || group.checkedAt
      };
      if (books.has(row.id)) {
        books.get(row.id).memberships.push(member);
        continue;
      }
      books.set(row.id, {
        ...row,
        bookId: row.id,
        url: 'https://fanqienovel.com/page/' + row.id,
        category: group.category,
        rank: null,
        rankKind: 'index',
        delta7: row.delta7 ?? null,
        memberships: [member]
      });
    }
  }
  const rows = [...books.values()].sort(
    (a, b) => (b.readers ?? -1) - (a.readers ?? -1) || a.id.localeCompare(b.id, 'en')
  );
  return rows.map((row, i) => ({ ...row, displayPosition: i + 1 }));
}

class FanqieIndex {
  constructor({ db, read = publicText, now = Date.now } = {}) {
    this.db = db;
    this.read = read;
    this.now = now;
    this.names = new Map();
    this.failedNames = new Map();
    this.pendingNames = new Map();
    this.nameQueue = [];
    this.nameWorkers = 0;
    this.partialRequests = new Map();
    if (db) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS fanqie_index_state (id INTEGER PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS fanqie_index_names (id TEXT PRIMARY KEY,title TEXT,author TEXT,checked INTEGER)'
      );
      db.exec(
        'CREATE TABLE IF NOT EXISTS fanqie_public_readers (scope TEXT, book_id TEXT, day TEXT, readers INTEGER, checked_at TEXT, PRIMARY KEY(scope,book_id,day))'
      );
      require('./fanqie-book-dossier.cjs').initHistory(db);
      try {
        this.current = JSON.parse(
          db.prepare('SELECT value FROM fanqie_index_state WHERE id=1').get()?.value || 'null'
        );
      } catch {}
      for (const entry of db.prepare('SELECT * FROM fanqie_index_names').all())
        this.names.set(entry.id, entry);
    }
  }

  save(index) {
    index.id =
      'fqi-' +
      digest([
        index.asOf,
        index.groups.map((g) => [
          scopeKey(g),
          g.version,
          g.items.map((r) => [r.id, r.rank, r.readers, r.move])
        ])
      ]);
    if (this.db) {
      const put = this.db.prepare(
        'INSERT INTO fanqie_public_readers VALUES(?,?,?,?,?) ON CONFLICT(scope,book_id,day) DO UPDATE SET readers=excluded.readers,checked_at=excluded.checked_at WHERE excluded.checked_at>=checked_at'
      );
      const find = this.db.prepare(
        'SELECT readers FROM fanqie_public_readers WHERE scope=? AND book_id=? AND day=?'
      );
      const writeHistory = require('./fanqie-book-dossier.cjs').historyWriter(this.db);
      const prior = new Date(Date.parse(index.asOf) - 7 * 86400000).toISOString().slice(0, 10);
      this.db.exec('BEGIN');
      try {
        for (const group of index.groups)
          for (const row of group.items) {
            const key = scopeKey(group);
            writeHistory(key, row, index.asOf, row.checkedAt || group.checkedAt);
            if (row.readers == null) continue;
            const base = find.get(key, row.id, prior);
            if (base) {
              row.delta7 = row.readers - base.readers;
              row.delta7Anchor = prior;
            }
            put.run(key, row.id, index.asOf, row.readers, row.checkedAt || group.checkedAt);
          }
        this.db
          .prepare('INSERT OR REPLACE INTO fanqie_index_state VALUES(1,?)')
          .run(JSON.stringify(index));
        this.db
          .prepare('DELETE FROM fanqie_public_readers WHERE day < ?')
          .run(new Date(Date.parse(index.asOf) - 93 * 86400000).toISOString().slice(0, 10));
        this.db.prepare('DELETE FROM fanqie_book_daily WHERE day < ?')
          .run(new Date(Date.parse(index.asOf) - 93 * 86400000).toISOString().slice(0,10));
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
    this.current = index;
    return index;
  }

  async catalog() {
    const html = await this.read(ROOT);
    const rank = stateOf(html);
    const asOf = dataDay(html, String(rank.rankVersion || ''), this.now());
    if (!asOf) throw Error('番茄官网尚未提供可核对的统计日。');
    const groups = [];
    for (const list of ['read', 'new'])
      for (const gender of ['m', 'f']) {
        const categories = rank.rankCategoryTypeList[gender === 'm' ? 'male' : 'female'];
        if (!Array.isArray(categories) || !categories.length) throw Error('番茄官网分类目录不全。');
        const seen = new Set();
        for (const v of categories) {
          const id = String(v.id);
          if (!/^\d{1,8}$/.test(id) || !v.name || seen.has(id))
            throw Error('番茄官网分类目录无法核实。');
          seen.add(id);
          groups.push({ gender, list, categoryId: id, category: v.name });
        }
      }
    return { asOf, groups };
  }

  async readGroup(group, day, pages) {
    const sourceUrl = pageSource(group);
    const html = await this.read(sourceUrl);
    const read = (url) => (url === sourceUrl ? Promise.resolve(html) : this.read(url));
    const items = [];
    let first, paused = false,
      partial = false;
    for (const page of pages || [1, 2, 3]) {
      let snap;
      try {
        snap = await officialPage(
          { ...group, provider: 'official', asOf: day, page },
          read,
          this.now(),
          false,
          { pagedFirst: true, fullGroup: !pages }
        );
      } catch (error) {
        if (!first || pages) throw error;
        paused = sourcePaused(error);
        partial = true;
        break;
      }
      first ||= snap;
      if (snap.version !== first.version) throw Error('分榜数据不属于同一版本。');
      if (snap.warnings.length) partial = true;
      for (const r of snap.items)
        items.push({
          id: r.id,
          title: r.title,
          author: r.author,
          rank: r.rank,
          nativePage: snap.pageSize === 30 ? Math.ceil(r.rank / 10) : page,
          readers: r.readers,
          words: r.words,
          move: r.move,
          excerpt: r.excerpt, firstChapterId: r.firstChapterId,
          latestChapter: r.latestChapter, creationStatus: r.creationStatus, coverUrl: r.coverUrl
        });
      if (!snap.hasMore) break;
    }
    if (new Set(items.map((r) => r.id)).size !== items.length)
      throw Error('分榜重复返回了同一页。');
    return {
      ...group,
      partial,
      ...(paused ? { sourcePaused: true } : {}),
      version: first.version,
      items,
      checkedAt: new Date(this.now()).toISOString()
    };
  }

  async rebuild() {
    if (this.building) return this.building;
    this.building = (async () => {
      const { asOf, groups } = await this.catalog();
      const previous = this.current;
      if (previous && asOf < previous.asOf)
        throw Error('官网返回了较旧的统计日，保留已核对的索引。');
      const output = new Array(groups.length);
      const retry = new Set();
      const collect = async (i) => {
        retry.delete(i);
        try {
          const latest = await this.readGroup(groups[i], asOf);
          const prior = output[i];
          if (!prior || !latest.partial || latest.version !== prior.version || latest.items.length >= prior.items.length)
            output[i] = latest;
          if (latest.partial && !latest.sourcePaused) retry.add(i);
        } catch (error) {
          if (!sourcePaused(error)) retry.add(i);
        }
      };
      await eachLimit(groups, 3, (_, i) => collect(i));
      if (output.some(group => group?.items.length)) {
        // A category page can announce an edition before its public pagination has caught up.
        for (const delay of [650, 2200]) {
          if (!retry.size) break;
          await new Promise(resolve => setTimeout(resolve, delay));
          await eachLimit([...retry], 2, collect);
        }
      }
      if (!output.some(group => group?.items.length)) throw Error('本次未取得可核对的番茄分榜。');
      const unavailable = [];
      for (const [i, group] of groups.entries()) {
        const latest = output[i];
        if (latest && !latest.partial) continue;
        const key = scopeKey(group);
        unavailable.push(key);
        const last = previous?.asOf === asOf && previous.groups.find(item => scopeKey(item) === key);
        if (!last) continue;
        if (!latest) {
          output[i] = last;
        } else if (latest.version === last.version) {
          const seen = new Set(latest.items.map(row => row.id));
          const observedPages = new Set(latest.items.map(row => row.nativePage));
          for (const row of last.items)
            if (!seen.has(row.id) && !observedPages.has(row.nativePage))
              latest.items.push({ ...row, checkedAt: row.checkedAt || last.checkedAt });
        }
      }
      return this.save({
        asOf,
        expected: groups.length,
        groups: output.filter(Boolean),
        unavailable: unavailable.sort(),
        collectedAt: new Date(this.now()).toISOString()
      });
    })().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  name(row) {
    if (row.title && row.author) return Promise.resolve(row);
    const cached = this.names.get(row.id);
    if (cached && this.now() - cached.checked < 7 * 24 * HOUR) return Promise.resolve(cached);
    if (this.now() < (this.failedNames.get(row.id) || 0) || this.now() < (this.backoff || 0))
      return Promise.resolve(cached || row);
    if (this.pendingNames.has(row.id)) return this.pendingNames.get(row.id);
    const job = new Promise((resolve) => {
      this.nameQueue.push(async () => {
        try {
          const book = await officialBook(row.id, this.read);
          const value = { id: row.id, title: book.title, author: book.author, checked: this.now() };
          this.db
            ?.prepare('INSERT OR REPLACE INTO fanqie_index_names VALUES(?,?,?,?)')
            .run(value.id, value.title, value.author, value.checked);
          this.names.set(row.id, value);
          resolve(value);
        } catch (error) {
          this.failedNames.set(row.id, this.now() + 600000);
          if (/HTTP (?:429|401|403)|访问受限/.test(error.message))
            this.backoff = this.now() + 600000;
          resolve(cached || row);
        } finally {
          this.pendingNames.delete(row.id);
        }
      });
    });
    this.pendingNames.set(row.id, job);
    this.drain();
    return job;
  }

  async searchNames(rows) {
    if (!this.warming && this.now() >= (this.nextWarm || 0)) {
      const pending = rows.filter(
        (r) =>
          (!r.title || !r.author) &&
          (!this.names.has(r.id) || this.now() - this.names.get(r.id).checked >= 7 * 24 * HOUR) &&
          this.now() >= (this.failedNames.get(r.id) || 0)
      );
      if (pending.length) {
        this.warming = eachLimit(pending, 2, async (row) => {
          if (this.now() < (this.backoff || 0)) return;
          await this.name(row);
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, 250);
            timer.unref?.();
          });
        }).finally(() => {
          this.warming = null;
          this.nextWarm = this.now() + 60000;
        });
      }
    }
    if (this.warming) {
      let timer;
      try {
        await Promise.race([
          this.warming,
          new Promise((resolve) => {
            timer = setTimeout(resolve, 1200);
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  drain() {
    while (this.nameWorkers < 3 && this.nameQueue.length) {
      this.nameWorkers++;
      this.nameQueue
        .shift()()
        .finally(() => {
          this.nameWorkers--;
          this.drain();
        });
    }
  }

  async refreshVisible(index, visible) {
    if (!visible.length) return index;
    const scopes = new Map();
    for (const row of visible)
      for (const m of row.memberships) {
        const key = scopeKey(m);
        if (!scopes.has(key)) scopes.set(key, new Set());
        scopes.get(key).add(m.page);
      }
    const updated = new Map();
    await eachLimit([...scopes], 3, async ([key, pages]) => {
      const original = index.groups.find((g) => scopeKey(g) === key);
      const fresh = await this.readGroup(
        original,
        index.asOf,
        [...pages].sort((a, b) => a - b)
      );
      if (fresh.version !== original.version)
        throw Object.assign(Error('官网已换榜，请点「全部刷新」读取新一期。'), { code: 'FANQIE_INDEX_EDITION_CHANGED' });
      if (fresh.partial) throw Error('本页来源没有完整返回，保留上次核对结果。');
      const rows = [
        ...original.items.filter((r) => !pages.has(r.nativePage)),
        ...fresh.items.map((r) => ({ ...r, checkedAt: fresh.checkedAt }))
      ].sort((a, b) => a.nativePage - b.nativePage || a.rank - b.rank);
      if (new Set(rows.map((v) => v.id)).size !== rows.length)
        throw Object.assign(Error('官网榜位已调整，请点「全部刷新」。'), { code: 'FANQIE_INDEX_EDITION_CHANGED' });
      // Only these source pages were checked. Preserve the full group's previous check time.
      updated.set(key, { ...original, items: rows });
    });
    if (this.current !== index) return this.current;
    return this.save({ ...index, groups: index.groups.map((g) => updated.get(scopeKey(g)) || g) });
  }

  async query({ action = 'view', page = 1, query = '', indexId = '', limit } = {}) {
    if (
      !['view', 'refreshPage', 'refreshAll', 'overview', 'search'].includes(action) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000 || (limit !== undefined && (limit !== 50 || page !== 1)) ||
      typeof query !== 'string' ||
      query.length > 100 ||
      typeof indexId !== 'string' ||
      indexId.length > 72
    )
      throw Error('榜单索引参数无效。');
    let index = this.current;
    const coldStart = !index;
    let warning = '';
    const expired =
      index &&
      this.now() - Date.parse(index.collectedAt) > (index.unavailable.length ? 600000 : HOUR);
    if (
      !index ||
      action === 'refreshAll' ||
      (expired && ['view', 'overview', 'search'].includes(action) && !indexId)
    ) {
      try {
        index = await this.rebuild();
      } catch (e) {
        if (!index) throw e;
        warning = e.message;
      }
    }
    if (indexId && index.id !== indexId && page > 1) throw Error('榜单已更新，请重新打开第一页。');
    const select = async (data) => {
      let all = indexRows(data);
      if (limit) all = all.slice(0, limit);
      let missing = 0;
      const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      if (words.length) {
        await this.searchNames(all);
        for (const row of all) {
          const name = this.names.get(row.id);
          if (name) Object.assign(row, { title: name.title, author: name.author });
          if (!row.title || !row.author) missing++;
        }
        all = all.filter((r) => {
          const fields = [r.title, r.author, ...r.memberships.map((m) => m.category)]
            .join(' ')
            .toLocaleLowerCase();
          return words.every((w) => fields.includes(w));
        });
      }
      const size = limit || PAGE_SIZE;
      const last = Math.max(1, Math.ceil(all.length / size));
      const actualPage = Math.min(page, last);
      return {
        all,
        missing,
        actualPage,
        visible: all.slice((actualPage - 1) * size, actualPage * size)
      };
    };
    let result = await select(index);
    if (action === 'refreshPage' && !coldStart && !warning) {
      const key = [index.id, page, query, limit || PAGE_SIZE].join('/');
      if (!this.partialRequests.has(key))
        this.partialRequests.set(
          key,
          this.refreshVisible(index, result.visible).finally(() => this.partialRequests.delete(key))
        );
      try {
        index = await this.partialRequests.get(key);
      } catch (error) {
        if (limit !== 50 || error.code !== 'FANQIE_INDEX_EDITION_CHANGED') throw error;
        index = await this.rebuild();
      }
      result = await select(index);
    }
    const allRows = query.trim() ? indexRows(index).slice(0, limit ?? Infinity) : result.all;
    const selected = action === 'overview' ? representatives(allRows) : result.visible;
    const items = await Promise.all(
      selected.map(async (row) => {
        const named = await this.name(row);
        const item = {
          ...row,
          title: named.title || '书名待核对',
          titleMissing: !named.title,
          author: named.author,
          metrics: metrics(row)
        };
        return item;
      })
    );
    const checkedAt = new Date(this.now()).toISOString();
    const today = new Date(this.now() + 8 * 3600000).toISOString().slice(0, 10);
    const daysOld = (Date.parse(today) - Date.parse(index.asOf)) / 86400000;
    const warnings = [
      ...(warning ? [warning] : []),
      ...(index.unavailable.length
        ? ['有 ' + index.unavailable.length + ' 个分榜本次未成功核对。']
        : []),
      ...(result.missing
        ? [
            '已可检索 ' +
              (allRows.length - result.missing) +
              ' / ' +
              allRows.length +
              ' 本书名和作者。'
          ]
        : [])
    ];
    return {
      id: 'fq-' + digest([index.id, action === 'overview', result.actualPage, query, items]),
      indexId: index.id,
      scopedFanqie: true,
      indexedFanqie: true,
      sourceId: 'fanqie-public',
      sourceName: '番茄官网 · 跨分类在读索引',
      platform: 'fanqie',
      kind: 'novel',
      mode: 'ranking',
      sourceUrl: ROOT,
      sourcePageUrl: ROOT,
      scope: { provider: 'official', page: result.actualPage, query },
      asOf: index.asOf,
      sourceUpdatedAt: index.asOf,
      fetchedAt: action === 'refreshPage' ? checkedAt : index.collectedAt,
      collectedAt: index.collectedAt,
      indexCheckedAt: index.collectedAt,
      pageCheckedAt: action === 'refreshPage' ? checkedAt : null,
      daysOld,
      stale: Boolean(warning) || daysOld < 0 || daysOld > 1,
      status: items.length ? 'ok' : 'empty',
      items,
      pageSize: limit || PAGE_SIZE,
      total: result.all.length,
      hasMore: result.actualPage * (limit || PAGE_SIZE) < result.all.length,
      warnings,
      coverage: {
        books: allRows.length,
        groups: index.groups.length,
        expected: index.expected,
        unavailable: index.unavailable,
        entries: index.groups.reduce((n, g) => n + g.items.length, 0),
        namedMissing: result.missing,
        updatingNames: Boolean(this.warming)
      },
      ...(action === 'overview' ? { summary: overview(index, allRows) } : {})
    };
  }
}

function representatives(rows) {
  const selected = new Map(
    rows
      .filter((r) => r.readers != null)
      .slice(0, 4)
      .map((r) => [r.id, r])
  );
  for (const [gender, list] of [
    ['m', 'read'],
    ['f', 'read'],
    ['m', 'new'],
    ['f', 'new']
  ]) {
    const candidates = rows.filter((r) =>
      r.memberships.some((m) => m.gender === gender && m.list === list)
    );
    for (const r of candidates.slice(0, 2)) selected.set(r.id, r);
    const jump = candidates
      .flatMap((r) =>
        r.memberships
          .filter((m) => m.gender === gender && m.list === list && m.move > 0)
          .map((m) => ({ r, move: m.move }))
      )
      .sort((a, b) => b.move - a.move)[0];
    if (jump) selected.set(jump.r.id, jump.r);
  }
  return [...selected.values()];
}
function overview(index, rows) {
  return {
    observedReaders: rows.filter((r) => r.readers != null).length,
    groups: index.groups.map((g) => ({
      gender: g.gender,
      list: g.list,
      category: g.category,
      entries: g.items.length,
      rising: g.items.filter((r) => r.move > 0).length,
      falling: g.items.filter((r) => r.move < 0).length,
      highestReaders: g.items.reduce(
        (max, r) => (r.readers == null ? max : Math.max(max ?? 0, r.readers)),
        null
      )
    }))
  };
}
function getIndex(db, options) {
  if (!instances.has(db)) instances.set(db, new FanqieIndex({ db, ...options }));
  return instances.get(db);
}
module.exports = { FanqieIndex, getIndex };
