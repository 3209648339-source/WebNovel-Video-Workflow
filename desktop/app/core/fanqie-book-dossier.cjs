'use strict';
const { fetchCover } = require('./book-cover-image.cjs');

const {
  siteState,
  textOf,
  officialBook,
  officialPage,
  publicText,
  digest
} = require('./fanqie-ranking.cjs');
const { publicationDays, cachedWordTotals, shanghaiDay, wordEdition } = require('./fanqie-history.cjs');
const ROOT = 'https://fanqienovel.com';
const DAY = 86400000;
const validId = (v) => typeof v === 'string' && /^[1-9]\d{4,22}$/.test(v);
const plain = (v) => (typeof v === 'string' && !/[\uE000-\uF8FF\uFFFD]/u.test(v) ? v.trim() : '');
const dateAt = (day, offset) => new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);
const keyOf = (m) => [m.gender, m.list, m.categoryId].join('/');
const rankUrl = (m) =>
  ROOT +
  '/rank/' +
  (m.gender === 'm' ? '1' : '0') +
  '_' +
  (m.list === 'read' ? '2' : '1') +
  '_' +
  m.categoryId;
const bookUrl = (id) => ROOT + '/page/' + id;
const chapterUrl = (id) => ROOT + '/reader/' + id;
function initHistory(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS fanqie_book_daily(scope TEXT,book_id TEXT,day TEXT,rank INTEGER,words INTEGER,readers INTEGER,checked_at TEXT,PRIMARY KEY(book_id,scope,day))'
  );
  if(!db.prepare('PRAGMA table_info(fanqie_book_daily)').all().some(c=>c.name==='words_at')){
    db.exec('ALTER TABLE fanqie_book_daily ADD COLUMN words_at TEXT');
    db.exec('UPDATE fanqie_book_daily SET words_at=checked_at WHERE words IS NOT NULL');
  }
}
function historyWriter(db) {
  const put = db.prepare(
    'INSERT INTO fanqie_book_daily(scope,book_id,day,rank,words,readers,checked_at,words_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(book_id,scope,day) DO UPDATE SET rank=COALESCE(excluded.rank,rank),words=COALESCE(excluded.words,words),words_at=COALESCE(excluded.words_at,words_at),readers=COALESCE(excluded.readers,readers),checked_at=excluded.checked_at WHERE excluded.checked_at>=fanqie_book_daily.checked_at'
  );
  return (scope, row, day, checked) =>
    put.run(
      scope,
      row.bookId || row.id,
      day,
      row.rank ?? null,
      row.words ?? null,
      row.readers ?? null,
      checked,row.words!=null?checked:null
    );
}
function timeline(db, member, row, day) {
  if (!member || !day) return { points: [], delta7: null, delta30: null, dailyWords: null };
  const scope = keyOf(member),
    from = dateAt(day, -90);
  const known = new Map();
  if (db) {
    for (const p of db
      .prepare(
        'SELECT day,readers,checked_at AS checkedAt FROM fanqie_public_readers WHERE scope=? AND book_id=? AND day BETWEEN ? AND ? ORDER BY day'
      )
      .all(scope, row.id, from, day))
      known.set(p.day, { ...p, words: null, rank: null });
    for (const p of db
      .prepare(
        'SELECT day,readers,words,rank,checked_at AS checkedAt,words_at AS wordsCheckedAt FROM fanqie_book_daily WHERE book_id=? AND scope=? AND day BETWEEN ? AND ? ORDER BY day'
      )
      .all(row.id, scope, from, day))
      known.set(p.day, { ...p, readers: p.readers ?? known.get(p.day)?.readers ?? null });
  }
  known.set(day, {
    ...known.get(day),
    day,
    rank: member.rank ?? null,
    words: row.words ?? known.get(day)?.words ?? null,
    wordsCheckedAt:row.words!=null?(row.checkedAt || known.get(day)?.wordsCheckedAt):known.get(day)?.wordsCheckedAt,
    readers: member.readers ?? row.readers ?? null
  });
  const points = [...known.values()].sort((a, b) => a.day.localeCompare(b.day));
  const diff = (p, field, days) => {
    const a = p[field],
      b = known.get(dateAt(p.day, -days))?.[field];
    return a == null || b == null ? null : a - b;
  };
  const current = known.get(day);
  return {
    points: points.map((p) => ({
      ...p,
      dailyWords: diff(p, 'words', 1),
      dailyReaders: diff(p, 'readers', 1)
    })),
    delta7: diff(current, 'readers', 7),
    delta30: diff(current, 'readers', 30),
    dailyWords: diff(current, 'words', 1)
  };
}
function selectBook(index, id, snapshot) {
  const groups = index.current?.groups || [];
  const hits = groups.map((g) => ({ g, r: g.items.find((r) => r.id === id) })).filter((x) => x.r);
  const mapMember = ({ g, r }) => ({
    gender: g.gender,
    list: g.list,
    categoryId: g.categoryId,
    category: g.category,
    rank: r.rank,
    readers: r.readers,
    page: r.nativePage,
    sourceUrl: rankUrl(g),
    checkedAt: r.checkedAt || g.checkedAt
  });
  const selected =
    snapshot?.scopedFanqie && !snapshot.personalOnly
      ? snapshot.items?.find((r) => (r.bookId || r.id) === id)
      : null;
  const sameDay = !selected || snapshot.asOf === index.current?.asOf;
  const hit = sameDay ? hits[0]?.r : null;
  const cached = index.names?.get(id);
  const row = {
    ...hit,
    ...selected,
    id,
    title: (!selected?.titleMissing && selected?.title) || hit?.title || cached?.title || '',
    author: selected?.author || hit?.author || cached?.author || ''
  };
  const members =
    selected?.memberships ||
    (selected && snapshot.scope.categoryId
      ? [
          {
            ...snapshot.scope,
            category: snapshot.category,
            rank: selected.rank,
            readers: selected.readers,
            sourceUrl: snapshot.sourceUrl,
            page: snapshot.scope.page
          }
        ]
      : sameDay
        ? hits.map(mapMember)
        : []);
  const asOf = selected ? snapshot.asOf : hits.length ? index.current.asOf : null;
  return { row, members, asOf, groups: sameDay ? groups : [] };
}
function readChapter(html, bookId, itemId, n) {
  const data = siteState(html, '章节页').reader?.chapterData;
  if (
    !data ||
    String(data.bookId) !== bookId ||
    String(data.itemId) !== itemId ||
    Number(data.realChapterOrder || data.order) !== n
  )
    throw Error('章节与作品或章序不符。');
  const entry = {
    n,
    id: itemId,
    url: chapterUrl(itemId),
    title: plain(data.title),
    words: Number(data.chapterWordNumber) || null
  };
  const locked =
    ![false, 0, '0'].includes(data.needPay) ||
    [true, 1, '1'].includes(data.isChapterLock) ||
    [true, 1, '1'].includes(data.isPaidStory) ||
    [true, 1, '1'].includes(data.isPaidPublication);
  let body = '',
    excerpts = [];
  if (!locked && typeof data.content === 'string') {
    const paragraphs = [...data.content.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => m[1]);
    if (paragraphs.length && paragraphs.every((p) => !/[\uE000-\uF8FF\uFFFD]/u.test(p))) {
      body = paragraphs
        .map((p) => textOf(p))
        .filter(Boolean)
        .join('\n');
    } else {
      // Preserve only independently legible phrases, each with its true paragraph.
      for (const [i, html] of paragraphs.entries()) {
        const fragments = html
          .split(/[\uE000-\uF8FF\uFFFD]+/u)
          .map(textOf)
          .filter((s) => (s.match(/\p{Script=Han}/gu) || []).length >= 4);
        for (const value of fragments)
          excerpts.push({ paragraph: i + 1, value: value.slice(0, 160) });
      }
      excerpts = excerpts.slice(0, 120);
    }
  }
  const complete =
    body.length >= 100 &&
    (entry.words == null || body.replace(/\s/g, '').length >= entry.words * 0.78) &&
    body.length <= 12000;
  return {
    ...entry,
    bookTitle: plain(data.bookName),
    author: plain(data.author),
    nextId: String(data.nextItemId || ''),
    body: complete ? body : '',
    excerpts,
    publicPreview: !locked && typeof data.content === 'string' && data.content.length > 100,
    sourceStatus: complete
      ? '正文可核对'
      : locked
        ? '仅有目录'
        : excerpts.length
          ? '官网公开试读片段'
          : '仅有章节资料'
  };
}
async function readOpening(first, bookId, read, directory) {
  const chapters = [],
    visited = new Set();
  const rows = directory?.chapterListWithVolume?.flat().slice(0, 3) || [];
  let id = first;
  let issue = '';
  while (chapters.length < 3 && validId(id) && !visited.has(id)) {
    visited.add(id);
    const n = chapters.length + 1;
    const listed = rows[n - 1];
    if (listed && id !== String(listed.itemId)) break;
    try {
      const c = readChapter(await read(chapterUrl(id)), bookId, id, n);
      chapters.push(c);
      id = c.nextId;
    } catch (error) {
      issue = error.code === 'FANQIE_READER_PAUSED' ? error.message : '本次未能核对番茄官网的章节页。';
      break;
    }
  }
  for (const [i, row] of rows.entries()) {
    const item = String(row.itemId || '');
    if (!validId(item) || rows.findIndex((v) => String(v.itemId) === item) !== i) break;
    const free = [0, false, '0'].includes(row.needPay) &&
      ![row.isChapterLock, row.isPaidStory, row.isPaidPublication].some((x) => [true, 1, '1'].includes(x));
    if (chapters[i] && chapters[i].id !== item) break;
    if (!chapters[i]) chapters.push({
      n: i + 1, id: item, title: plain(row.title), url: chapterUrl(item), words: null,
      body: '', excerpts: [], publicPreview: false, sourceStatus: '已核对官网目录'
    });
    chapters[i].directoryFree = free && (chapters[i].publicPreview || chapters[i].sourceStatus === '已核对官网目录');
    chapters[i].edition = String(row.lastModifyTime || row.firstPassTime || '');
  }
  return { chapters, issue };
}
function matches(groups, member, id, index) {
  if (!member) return [];
  const group = groups.find((g) => keyOf(g) === keyOf(member));
  return (group?.items || [])
    .filter((r) => r.id !== id && (plain(r.title) || plain(index.names?.get(r.id)?.title)))
    .sort(
      (a, b) =>
        Math.abs((member.rank ?? 1) - (a.rank ?? 999)) -
        Math.abs((member.rank ?? 1) - (b.rank ?? 999))
    )
    .slice(0, 5)
    .map((r) => ({
      bookId: r.id,
      title: plain(r.title) || plain(index.names.get(r.id).title),
      rank: r.rank,
      category: member.category,
      url: bookUrl(r.id),
      reason:
        (member.gender === 'm' ? '男频' : '女频') +
        ' · ' +
        member.category +
        (member.list === 'read' ? '阅读榜' : '新书榜')
    }));
}
function localOpening(db, id, values) {
  if (!validId(id)) throw Error('作品编号无效。');
  db.exec(
    'CREATE TABLE IF NOT EXISTS fanqie_local_opening(book_id TEXT PRIMARY KEY, chapters TEXT NOT NULL)'
  );
  if (values !== undefined) {
    if (
      !Array.isArray(values) ||
      values.length !== 3 ||
      values.some(
        (s) =>
          typeof s !== 'string' ||
          s.length > 12000 ||
          (s.trim() && (s.trim().length < 100 || !plain(s)))
      )
    )
      throw Error('每章可保存 100 至 12000 字可读正文。');
    const clean = values.map((s) => s.trim());
    if (clean.some(Boolean))
      db.prepare('INSERT OR REPLACE INTO fanqie_local_opening(book_id,chapters) VALUES(?,?)').run(
        id,
        JSON.stringify(clean)
      );
    else db.prepare('DELETE FROM fanqie_local_opening WHERE book_id=?').run(id);
    return clean;
  }
  const saved = db.prepare('SELECT chapters FROM fanqie_local_opening WHERE book_id=?').get(id);
  return saved ? JSON.parse(saved.chapters) : [];
}
function sampleOf(body) {
  if (body.length <= 3400) return body;
  const middle = Math.floor(body.length / 2);
  return (
    body.slice(0, 1200) +
    '\n〔中段节选〕\n' +
    body.slice(middle - 450, middle + 450) +
    '\n〔章末节选〕\n' +
    body.slice(-900)
  );
}
async function bookDossier(
  index,
  id,
  { snapshot, read = index.read || publicText, cover = fetchCover } = {}
) {
  if (!validId(id)) throw Error('番茄作品编号无效。');
  let { row, members, asOf, groups } = selectBook(index, id, snapshot);
  members = members.map((m) => ({ ...m }));
  const member = members[0];
  // Recheck the selected official board, including books reached from an older index.
  const recoverRank = async () => {
    if (!member?.categoryId) return null;
    try {
      const page = await officialPage(
        {
          gender: member.gender,
          list: member.list,
          categoryId: member.categoryId,
          page: member.page || Math.min(3, Math.max(1, Math.ceil((member.rank || 1) / 10)))
        },
        read,
        index.now(),
        false
      );
      const linked = page.items.find((r) => r.id === id);
      if (!linked || !page.asOf || (asOf && page.asOf < asOf)) return null;
      if (asOf !== page.asOf) {
        members = [member];
        groups = [];
      }
      asOf = page.asOf;
      Object.assign(member, {
        rank: linked.rank,
        readers: linked.readers,
        checkedAt: page.fetchedAt,
        sourceUrl: page.sourceUrl
      });
      Object.assign(row, {
        readers: linked.readers,
        words: linked.words,
        checkedAt: page.fetchedAt
      });
      if (index.db) historyWriter(index.db)(keyOf(member), linked, asOf, page.fetchedAt);
      return linked;
    } catch {
      return null;
    }
  };
  const [profile, linked] = await Promise.all([
    officialBook(id, read).catch(() => null),
    recoverRank()
  ]);
  let head = profile?.firstChapterId || linked?.firstChapterId || row.firstChapterId || '';
  let chapterTotal = profile?.chapterTotal ?? null;
  let directory;
  if (profile || head) {
    try {
      const reply = JSON.parse(await read(ROOT + '/api/reader/directory/detail?bookId=' + id));
      if (reply.code === 0 && Array.isArray(reply.data?.chapterListWithVolume)) {
        const items = reply.data.chapterListWithVolume.flat();
        if (reply.data.bookId != null && String(reply.data.bookId) !== id) throw Error('目录作品未匹配');
        if (Array.isArray(reply.data.allItemIds) && items.slice(0, 3).some((item, i) =>
          String(item.itemId) !== String(reply.data.allItemIds[i]))) throw Error('目录章序未匹配');
        if (head && String(items[0]?.itemId) !== head) throw Error('目录首章未匹配');
        directory = reply.data;
        head ||= String(items[0]?.itemId || '');
        chapterTotal = items.length || chapterTotal;
      }
    } catch {
      /* The verified book profile can be shown without a directory. */
    }
  }
  const [opening, coverData] = await Promise.all([
    readOpening(head, id, read, directory),
    cover(profile?.coverUrl || row.coverUrl || linked?.coverUrl)
  ]);
  const { chapters, issue: openingIssue } = opening;
  const title = profile?.title || chapters[0]?.bookTitle || row.title;
  if (!title) throw Error('本次未取得同一作品的书名，请刷新榜单后重试。');
  const history = timeline(index.db, member, row, asOf),
    related = matches(groups, member, id, index);
  const observedAt = member?.checkedAt || row.checkedAt || snapshot?.fetchedAt;
  const observationDay =
    observedAt && Number.isFinite(Date.parse(observedAt))
      ? shanghaiDay(Date.parse(observedAt))
      : asOf;
  history.observationDay = observationDay;
  history.publicationEnd = shanghaiDay(index.now());
  history.publications = cachedWordTotals(index.db, id, publicationDays(directory, history.publicationEnd));
  history.wordAnchor = wordEdition(index.db, profile, directory, history.publicationEnd, history.publications,index.now());
  history.directoryUrl = bookUrl(id);
  const detail = {
    schema: 'reignix.fanqie.book.v1',
    analysisRevision: 4,
    openingIssue,
    platform: 'fanqie',
    platformName: '番茄小说',
    bookId: id,
    title,
    author: profile?.author || chapters[0]?.author || row.author || '',
    bookstoreUrl: bookUrl(id),
    coverData,
    asOf,
    members,
    category: member?.category || profile?.category || '',
    topics: profile?.topics || [],
    creationStatus: profile?.creationStatus || linked?.creationStatus || row.creationStatus || '',
    abstract: profile?.abstract || linked?.excerpt || row.excerpt || '',
    latestChapter: profile?.latestChapter || linked?.latestChapter || row.latestChapter || '',
    chapterTotal,
    words: row.words ?? profile?.stats.wordCount ?? null,
    readers: member?.readers ?? row.readers ?? null,
    history,
    related,
    profileAvailable: Boolean(profile),
    checkedAt: new Date(index.now()).toISOString(),
    chapters: chapters.map(({ body, bookTitle, author, nextId, ...c }) => ({
      ...c,
      sample: sampleOf(body)
    }))
  };
  detail.evidenceId = digest([
    id,
    title,
    asOf,
    detail.readers,
    detail.words,
    detail.abstract,
    detail.topics,
    members.map((m) => [keyOf(m), m.rank]),
    detail.latestChapter,
    detail.history.points.map((p) => [p.day, p.rank, p.readers, p.words]),
    detail.history.publications,
    detail.related,
    detail.chapters
  ]);
  return detail;
}
module.exports = {
  fetchCover,
  initHistory,
  historyWriter,
  bookDossier,
  readChapter,
  selectBook,
  timeline,
  localOpening
};
