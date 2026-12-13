'use strict';
const { createHash } = require('node:crypto');

const ROOT = 'https://fanqienovel.com';
const LISTS = {
  read: '阅读榜',
  new: '新书榜',
  top: '巅峰榜',
  dark_horse: '黑马榜',
  hot_search: '热搜榜',
  recommend: '推荐榜'
};
const validDate = (v) =>
  typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && new Date(v).toJSON()?.slice(0, 10) === v;
const number = (v) =>
  (typeof v === 'number' || (typeof v === 'string' && /^-?\d+$/.test(v))) &&
  Number.isSafeInteger(Number(v))
    ? Number(v)
    : null;
const txt = (v) => (typeof v === 'string' && !/[\uE000-\uF8FF]/u.test(v) ? v.trim() : '');
const label = (n) =>
  n == null ? '' : Math.abs(n) >= 10000 ? (n / 10000).toFixed(1) + '万' : String(n);
const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
function scopeOf(input = {}) {
  const {
    provider = 'official',
    gender = 'm',
    list = 'read',
    categoryId = '',
    page = 1,
    version = '',
    asOf = ''
  } = input;
  if (
    !['official', 'personal'].includes(provider) ||
    !['m', 'f'].includes(gender) ||
    !Object.hasOwn(LISTS, list) ||
    (provider === 'official' && !['read', 'new'].includes(list)) ||
    typeof categoryId !== 'string' ||
    (categoryId && !/^\d{1,8}$/.test(categoryId)) ||
    (provider === 'personal' && categoryId) ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 10000 ||
    typeof version !== 'string' ||
    (version && !/^\d{10}$/.test(version)) ||
    (asOf && !validDate(asOf))
  )
    throw new Error('榜源、频道、榜种、分类或页码无效。');
  return { provider, gender, list, categoryId, page, version, asOf };
}
function textOf(fragment = '') {
  return txt(
    fragment
      .replace(/<!--[\s\S]*?-->|<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
  );
}
const readerWait = '番茄官网当前要求验证或限制读取，已暂停章节请求。';
let readerPausedUntil = 0;
function readerAccessError() {
  return Object.assign(new Error(readerWait), { code: 'FANQIE_READER_PAUSED' });
}
function verificationPage(html) {
  return /<title\b[^>]*>\s*(?:验证码中间页|安全验证|访问验证|人机验证)\s*<\/title>/i.test(html);
}
function siteState(html, subject = '榜单') {
  if (verificationPage(html)) throw readerAccessError();
  const marker = 'window.__INITIAL_STATE__=';
  const pos = html.indexOf(marker);
  if (pos < 0) throw new Error('番茄官网未返回' + subject + '内容。');
  const script = html.slice(pos + marker.length, html.indexOf('</script>', pos));
  let depth = 0,
    end = 0;
  for (const token of script.matchAll(/"(?:\\.|[^"\\])*"|[{}]/g)) {
    if (token[0] === '{') depth++;
    if (token[0] === '}' && --depth === 0) {
      end = token.index + 1;
      break;
    }
  }
  if (!end) throw new Error('番茄官网' + subject + '数据不完整。');
  const source = script.slice(0, end);
  const state = JSON.parse(
    source.replace(/"(?:\\.|[^"\\])*"|\bundefined\b/g, (v) => (v === 'undefined' ? 'null' : v))
  );
  return state;
}
function stateOf(html) {
  const state = siteState(html);
  if (!state.rank?.rankCategoryTypeList) throw new Error('番茄官网未返回分类目录。');
  return state.rank;
}
function dataDay(html, version, now) {
  const match = /统计时间截止至(?:\s|<[^>]*>)*(\d\d)-(\d\d)\s+24:00/.exec(html);
  if (!match) return null;
  const anchor = new Date((/^\d{10}$/.test(version) ? Number(version) * 1000 : now) + 8 * 3600000)
    .toISOString()
    .slice(0, 10);
  const md = match[1] + '-' + match[2];
  const d = Number(anchor.slice(0, 4)) - (md > anchor.slice(5) ? 1 : 0) + '-' + md;
  return validDate(d) ? d : null;
}
function metrics(row) {
  return {
    ...(row.readers !== null ? { 在读: label(row.readers) } : {}),
    ...(row.delta7 != null ? { '7日增量': (row.delta7 >= 0 ? '+' : '') + label(row.delta7) } : {}),
    ...(row.words != null ? { 字数: label(row.words) + '字' } : {}),
    ...(row.move != null ? { 名次变化: String(row.move) } : {})
  };
}
function summarize(items) {
  const ordered = items.filter((r) => r.readers != null).sort((a, b) => b.readers - a.readers);
  const moves = items.filter((r) => r.move != null);
  const gains = items.filter((r) => r.delta7 != null).sort((a, b) => b.delta7 - a.delta7);
  const facts = [];
  if (ordered.length)
    facts.push(
      '本页有 ' +
        ordered.length +
        ' 本公开在读数，其中《' +
        ordered[0].title +
        '》最高，为 ' +
        ordered[0].readers.toLocaleString('zh-CN') +
        '。'
    );
  if (moves.length)
    facts.push(
      '本页取得 ' +
        moves.length +
        ' 本的名次变化，' +
        moves.filter((r) => r.move > 0).length +
        ' 本上升，' +
        moves.filter((r) => r.move < 0).length +
        ' 本下降，' +
        moves.filter((r) => r.move === 0).length +
        ' 本持平。'
    );
  if (gains.length)
    facts.push(
      '本页有 ' +
        gains.length +
        ' 本可比较七日在读变化，变化值最高的是《' +
        gains[0].title +
        '》' +
        (gains[0].delta7 > 0 ? '，增加 ' : gains[0].delta7 < 0 ? '，减少 ' : '，持平') +
        (gains[0].delta7 ? Math.abs(gains[0].delta7).toLocaleString('zh-CN') : '') +
        '。'
    );
  return facts;
}
function snapshot(scope, data, now) {
  const items = data.items.map((row) => ({ ...row, metrics: metrics(row) }));
  const collectedAt = new Date(now).toISOString();
  const sourceName =
    (scope.provider === 'official' ? '番茄官网' : '网文情报站 · 个人查询') +
    ' · ' +
    (scope.gender === 'm' ? '男频' : '女频') +
    LISTS[scope.list] +
    ' · ' +
    (data.category || '全部分类');
  const updated = data.asOf;
  const id =
    'fq-' +
    digest([
      scope.provider,
      scope.gender,
      scope.list,
      scope.categoryId,
      scope.page,
      data.version,
      updated,
      items
    ]);
  // The official site normally publishes the preceding day's numbers. Keep source age independent of fetch success.
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const daysOld = validDate(updated) ? (Date.parse(today) - Date.parse(updated)) / 86400000 : null;
  return {
    ...data,
    id,
    sourceId: 'fanqie-public',
    platform: 'fanqie',
    kind: 'novel',
    mode: 'ranking',
    scopedFanqie: true,
    scope: { ...scope, version: data.version || '', asOf: updated || '' },
    sourceName,
    sourcePageUrl: data.sourceUrl,
    sourceUpdatedAt: updated || null,
    fetchedAt: collectedAt,
    collectedAt,
    status: items.length ? 'ok' : 'empty',
    daysOld,
    stale: daysOld === null || daysOld > 1 || daysOld < 0,
    personalOnly: scope.provider === 'personal',
    items,
    facts: summarize(items)
  };
}
async function publicText(url) {
  const parsed = new URL(url);
  if (parsed.origin !== ROOT) throw new Error('仅支持番茄官网。');
  const isReader = parsed.pathname.startsWith('/reader/');
  if (isReader && readerPausedUntil > Date.now()) throw readerAccessError();
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
    cache: 'no-store'
  });
  if (isReader && [403, 429].includes(res.status)) {
    const retry = res.headers.get('retry-after');
    const when = !retry ? 0 : /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    readerPausedUntil = Math.max(Date.now() + 900000, Number.isFinite(when) ? when : 0);
    throw readerAccessError();
  }
  if (!res.ok) throw Object.assign(new Error('番茄官网暂不可用（HTTP ' + res.status + '）。'), {status:res.status});
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > 3000000) throw new Error('番茄官网单页过大。');
  const html = Buffer.from(bytes).toString('utf8');
  if (isReader && verificationPage(html)) {
    readerPausedUntil = Date.now() + 900000;
    throw readerAccessError();
  }
  return html;
}
async function officialPage(input, read = publicText, now = Date.now(), resolveTitles = true, { pagedFirst = false, fullGroup = false } = {}) {
  const scope = scopeOf(input);
  if (scope.provider !== 'official') throw new Error('公共工具仅提供番茄官网榜。');
  const gender = scope.gender === 'm' ? '1' : '0',
    mold = scope.list === 'read' ? '2' : '1';
  const route = (id) => ROOT + '/rank/' + gender + '_' + mold + '_' + id;
  const catalog = (rank) =>
    (rank.rankCategoryTypeList[scope.gender === 'm' ? 'male' : 'female'] || [])
      .filter((v) => /^\d+$/.test(v.id) && txt(v.name))
      .map((v) => ({ id: String(v.id), name: v.name }));
  if (!scope.categoryId) {
    const first = catalog(stateOf(await read(ROOT + '/rank')))[0];
    if (!first) throw new Error('本频道尚无可用分类。');
    scope.categoryId = first.id;
  }
  const sourceUrl = route(scope.categoryId),
    html = await read(sourceUrl),
    rank = stateOf(html);
  const categories = catalog(rank),
    category = categories.find((v) => v.id === scope.categoryId);
  const version = String(rank.rankVersion || ''),
    asOf = dataDay(html, version, now);
  if (!category || !/^\d{10}$/.test(version)) throw new Error('番茄分榜目录或版本暂不可核实。');
  if ((scope.version && scope.version !== version) || (scope.asOf && asOf !== scope.asOf))
    throw Object.assign(new Error('来源版本已变化，请刷新本榜，从第一页继续。'), {code:'FANQIE_INDEX_EDITION_CHANGED'});
  const total = number(rank.total_num),
    offset = (scope.page - 1) * 10;
  const visibleTotal = Math.min(total, 30);
  if (total == null || total < 0 || (offset > 0 && offset >= visibleTotal))
    throw new Error('该分榜没有这一页。');
  async function rowsFromVersionedPage(limit = 10) {
    const params = new URLSearchParams({
      app_id: '2503',
      rank_list_type: '3',
      offset: String(offset),
      limit: String(limit),
      category_id: scope.categoryId,
      rank_version: version,
      gender,
      rankMold: mold
    });
    const body = await read(ROOT + '/api/rank/category/list?' + params);
    if (verificationPage(body)) throw readerAccessError();
    const res = JSON.parse(body);
    if (
      res.code !== 0 ||
      String(res.data?.rankVersion) !== version ||
      number(res.data.total_num) == null ||
      Math.min(number(res.data.total_num), 30) !== visibleTotal
    )
      throw new Error('番茄官网分页暂不可用或版本已变化。');
    return res.data.book_list;
  }
  let records = rank.book_list, pageSize = 10;
  if (scope.page > 1) {
    records = await rowsFromVersionedPage();
  } else if (pagedFirst) {
    // The HTML and the paged feed may show different books for the same edition.
    // Use one feed across the index, including offset zero.
    const accessPaused = error => error?.code === 'FANQIE_READER_PAUSED' || [401, 403, 429].includes(error?.status);
    let rows;
    if (fullGroup && visibleTotal > 10) {
      try {
        rows = await rowsFromVersionedPage(30);
      } catch (error) {
        if (accessPaused(error)) throw error;
      }
      if (Array.isArray(rows) && rows.length === visibleTotal &&
          rows.every((row, i) => row && number(row.currentPos) === i + 1)) {
        pageSize = 30;
        records = rows;
      }
    }
    try {
      if (pageSize === 10) {
        // An endpoint capped at ten can supply page one directly. Recheck other partial replies.
        if (!Array.isArray(rows) || rows.length !== 10 ||
            !rows.every((row, i) => row && number(row.currentPos) === i + 1))
          rows = await rowsFromVersionedPage();
        if (Array.isArray(rows) && rows.length === Math.min(10, total)) records = rows;
      }
    } catch (error) {
      if (accessPaused(error)) throw error;
      // A separately verified HTML first page can still provide the visible entries.
    }
  }
  if (!Array.isArray(records) || records.length > pageSize || (!records.length && offset < total))
    throw new Error('来源返回不完整，本页可重试。');
  const ids = new Set(),
    ranks = new Set();
  const items = records.map((r) => {
    const id = String(r.bookId || ''),
      pos = number(r.currentPos);
    if (
      !/^\d+$/.test(id) ||
      ids.has(id) ||
      (pos != null && (ranks.has(pos) || pos <= offset || pos > offset + pageSize)) ||
      String(r.curent_category_id) !== scope.categoryId
    )
      throw new Error('来源返回了重复条目或其他分榜的书，已停止使用本页。');
    ids.add(id);
    if (pos != null) ranks.add(pos);
    return {
      id,
      bookId: id,
      title: txt(r.bookName),
      author: txt(r.author),
      url: ROOT + '/page/' + id,
      category: category.name,
      rank: pos,
      rankKind: pos == null ? 'missing' : 'official',
      boardTag: category.name,
      readers: number(r.read_count),
      words: number(r.wordNumber),
      move: number(r.rankPosDiff),
      delta7: null,
      excerpt: txt(r.abstract).slice(0, 1600),
      firstChapterId: /^\d{5,23}$/.test(r.firstChapterItemId || '') ? r.firstChapterItemId : '',
      latestChapter: txt(r.lastChapterTitle),
      coverUrl: typeof r.thumbUri === 'string' ? r.thumbUri : '',
      creationStatus: ({'0':'已完结','1':'连载中'})[r.creationStatus] || ''
    };
  });
  // The public detail page supplies a normal, readable display name and author.
  const queue = resolveTitles ? items.filter((v) => !v.title || !v.author) : [];
  async function resolveNames() {
    while (queue.length) {
      const row = queue.shift();
      try {
        const detail = await read(row.url);
        row.title ||= textOf(detail.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
        row.author ||= textOf(
          detail.match(/<span[^>]*class="author-name-text"[^>]*>([\s\S]*?)<\/span>/i)?.[1]
        );
      } catch {
        /* Keep the source ID and rank if separate metadata cannot be read. */
      }
      if (!row.title) {
        row.title = '书名暂缺（' + row.id + '）';
        row.titleMissing = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, resolveNames));
  const warnings = [];
  if (!asOf) warnings.push('来源未标明统计日。');
  if (items.some((r) => r.titleMissing)) warnings.push('部分书名尚待来源确认，可打开作品页核对。');
  if (items.length < Math.min(pageSize, total - offset))
    warnings.push('本页来源返回不全，缺失位置未补写。');
  return snapshot(
    scope,
    {
      sourceUrl,
      version,
      asOf,
      category: category.name,
      categories,
      items,
      total,
      pageSize,
      visibleTotal,
      hasMore: offset + pageSize < visibleTotal,
      warnings
    },
    now
  );
}
function personalPage(input, raw, now = Date.now()) {
  const scope = scopeOf(input);
  const obj = typeof raw?.text === 'string' ? JSON.parse(raw.text) : raw?.structuredContent || raw;
  if (
    scope.provider !== 'personal' ||
    !Array.isArray(obj?.books) ||
    number(obj.paging?.page) !== scope.page
  )
    throw new Error('情报站未返回所请求的榜页。');
  const echoed = obj.applied_filters || obj.metadata?.applied_filters || obj.scope?.applied_filters;
  if (
    echoed &&
    ['gender', 'list', 'page', 'sort'].some(
      (key) =>
        echoed[key] != null && String(echoed[key]) !== String(key === 'sort' ? 'rank' : scope[key])
    )
  )
    throw new Error('情报站回执与请求的频道、榜种或页码不一致。');
  const asOf = validDate(obj.as_of) ? obj.as_of : null;
  if (scope.asOf && scope.asOf !== asOf) throw new Error('统计日已变化，请从第一页刷新。');
  const size = number(obj.paging.page_size);
  if (!size || size < 1 || obj.books.length > size) throw new Error('情报站分页信息不完整。');
  const items = obj.books.map((b, i) => {
    const id = String(b.book_id || '');
    if (!/^\d+$/.test(id) || !txt(b.name)) throw new Error('情报站书目缺少可核实标识。');
    const pos = number(b.official_rank?.value);
    const rank = pos > 0 && b.official_rank?.inferred !== true ? pos : null,
      d7 = b.delta7 || {},
      readers = b.current_ssr || {};
    const aligned =
      d7.inferred !== true &&
      asOf &&
      d7.as_of === asOf &&
      validDate(d7.anchor_date) &&
      Date.parse(asOf) - Date.parse(d7.anchor_date) === 7 * 86400000;
    return {
      id,
      bookId: id,
      title: b.name,
      author: txt(b.author),
      url: ROOT + '/page/' + id,
      category: txt(b.category),
      rank,
      rankKind: rank == null ? 'display' : 'official',
      displayPosition: (scope.page - 1) * size + i + 1,
      readers:
        readers.inferred !== true && asOf && readers.as_of === asOf ? number(readers.value) : null,
      words: number(b.word_count?.value),
      move: null,
      delta7: aligned ? number(d7.value) : null,
      delta7Anchor: aligned ? d7.anchor_date : null
    };
  });
  if (new Set(items.map((r) => r.id)).size !== items.length)
    throw new Error('情报站本页含重复书目。');
  return snapshot(
    scope,
    {
      sourceUrl: 'https://novelcatch.com',
      version: '',
      asOf,
      categories: [],
      category: '',
      items,
      total: number(obj.paging.total ?? obj.total),
      hasMore: obj.paging.has_more === true,
      pageSize: size,
      warnings: ['全部分类按来源返回顺序展示；缺少官方名次时只显示列表序号。']
    },
    now
  );
}
async function officialBook(id, read = publicText) {
  if (typeof id !== 'string' || !/^[1-9]\d{4,22}$/.test(id)) throw Error('番茄作品编号无效。');
  const url = ROOT + '/page/' + id;
  const catalogUrl = ROOT + '/api/book/info?bookId=' + id;
  let info, html = '', sourceUrl = url;
  try {
    const result = JSON.parse(await read(catalogUrl));
    if (result.code === 0 && result.data?.bookId) {
      info = result.data;
      sourceUrl = catalogUrl;
    }
  } catch (error) {
    if (/HTTP (?:429|401|403)/.test(error.message)) throw error;
  }
  if (!info) {
    html = await read(url);
    info = siteState(html, '作品页').page;
  }
  if (String(info?.bookId || '') !== id) throw Error('官网书页编号与所选作品不符。');
  const title = textOf(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]) || txt(info.bookName);
  if (!title) throw Error('未取得可核实的官网书名。');
  const words = number(info.wordNumber);
  return {
    platform: 'fanqie',
    platformName: '番茄小说',
    bookId: id,
    title,
    author:
      txt(info.author) ||
      textOf(html.match(/<span[^>]*class="author-name-text"[^>]*>([\s\S]*?)<\/span>/i)?.[1]),
    category: txt(info.category),
    creationStatus: ({'0':'已完结','1':'连载中'})[info.creationStatus] || '',
    firstChapterId: String(info.chapterListWithVolume?.[0]?.[0]?.itemId || info.itemIds?.[0] || ''),
    latestChapter: txt(info.lastChapterTitle),
    latestChapterId: /^[1-9]\d{4,22}$/.test(info.lastChapterItemId || '') ? String(info.lastChapterItemId) : '',
    coverUrl: txt(info.thumbUrl || info.thumbUri),
    chapterTotal: number(info.chapterTotal),
    bookstoreUrl: url,
    abstract: txt(info.abstract).slice(0, 2500),
    sourceName: '番茄小说 · 官网作品页',
    sourceUrl,
    fetchedAt: new Date().toISOString(),
    stats: { wordCount: words, wordCountLabel: words == null ? '' : label(words) + '字' },
    topics: (() => {
      try {
        const tags = typeof info.categoryV2 === 'string' ? JSON.parse(info.categoryV2) : info.categoryV2;
        return [...new Set((Array.isArray(tags) ? tags : []).map(t => txt(t.Name)).filter(Boolean))].slice(0,16);
      } catch { return []; }
    })(),
    settings: [],
    analysisAvailable: false,
    goldenThree: null,
    opening: null,
    similarBooks: { sameStage: [], breakout: [] }
  };
}
function recordPublicObservations(db, snap) {
  if (
    !snap?.scopedFanqie ||
    snap.personalOnly ||
    snap.scope.provider !== 'official' ||
    snap.daysOld < 0 ||
    !validDate(snap.asOf)
  )
    return snap;
  db.exec(
    'CREATE TABLE IF NOT EXISTS fanqie_public_readers (scope TEXT, book_id TEXT, day TEXT, readers INTEGER, checked_at TEXT, PRIMARY KEY(scope,book_id,day))'
  );
  const dossier = require('./fanqie-book-dossier.cjs');
  dossier.initHistory(db);
  const writeHistory = dossier.historyWriter(db);
  const scope = [snap.scope.gender, snap.scope.list, snap.scope.categoryId].join('/');
  const dayBefore = (days) =>
    new Date(Date.parse(snap.asOf) - days * 86400000).toISOString().slice(0, 10);
  const anchor = dayBefore(7);
  const find = db.prepare(
    'SELECT readers FROM fanqie_public_readers WHERE scope=? AND book_id=? AND day=?'
  );
  const save = db.prepare(
    'INSERT INTO fanqie_public_readers VALUES(?,?,?,?,?) ON CONFLICT(scope,book_id,day) DO UPDATE SET readers=excluded.readers, checked_at=excluded.checked_at WHERE excluded.checked_at >= checked_at'
  );
  db.exec('BEGIN');
  try {
    const items = snap.items.map((row) => {
      writeHistory(scope, row, snap.asOf, snap.fetchedAt);
      if (row.readers == null) return row;
      const base = find.get(scope, row.bookId, anchor);
      save.run(scope, row.bookId, snap.asOf, row.readers, snap.fetchedAt);
      if (!base || row.delta7 != null) return row;
      const item = { ...row, delta7: row.readers - base.readers, delta7Anchor: anchor };
      return { ...item, metrics: metrics(item) };
    });
    db.prepare('DELETE FROM fanqie_public_readers WHERE day < ?').run(dayBefore(93));
    db.exec('COMMIT');
    const changed = items.some((r, i) => r !== snap.items[i]);
    return changed
      ? { ...snap, id: 'fq-' + digest([snap.id, items]), items, facts: summarize(items) }
      : snap;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
module.exports = {
  siteState, textOf,
  scopeOf,
  stateOf,
  dataDay,
  digest,
  metrics,
  publicText,
  officialPage,
  officialBook,
  personalPage,
  summarize,
  recordPublicObservations
};
