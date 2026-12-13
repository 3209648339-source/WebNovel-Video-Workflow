'use strict';

const {readArchiveJson} = require('./bookstore-archive.cjs');
const DAY = 86400000;
const SOURCES = {
  'm/read': ['fairyland-town/Fanqie', 'fanqie_male_read_ranks_'],
  'f/new': ['wen1701/FanqieRankTracker', 'fanqie_female_new_ranks_'],
  'm/new': ['Ethan-Tangtang/fanqie-male-tracker', 'snapshots/male_']
};
function archivesFor(member) {
  if (!['m', 'f'].includes(member?.gender) || !['read', 'new'].includes(member.list)) return [];
  const board = member.gender + '/' + member.list;
  const primary = SOURCES[board];
  const sources = [];
  if (primary)
    sources.push({
      repo: primary[0],
      prefix: primary[1],
      cache: board,
      layout: board === 'm/new' ? 'new_books' : 'categories'
    });
  if (board === 'm/read')
    sources.push({
      repo: SOURCES['m/new'][0],
      prefix: SOURCES['m/new'][1],
      cache: board + '/high_reading',
      layout: 'high_reading'
    });
  const listKey = (member.gender === 'm' ? 'male_' : 'female_') + member.list;
  sources.push({
    repo: 'sta5901/FanqieAllRankTracker',
    prefix: 'fanqie_' + listKey + '_ranks_',
    layout: 'categories',
    listKey,
    cache: board + '/all-ranks'
  });
  return sources;
}
const inflight = new Map();
const dayAt = (day, distance) =>
  new Date(Date.parse(day) + distance * DAY).toISOString().slice(0, 10);
const shanghaiDay = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
function publicationDays(directory, end) {
  if (!end || !Array.isArray(directory?.chapterListWithVolume)) return [];
  const entries = directory.chapterListWithVolume.flat();
  if (!entries.length || entries.length !== directory.allItemIds?.length) return [];
  const seen = new Set(),
    days = new Map(),
    chapterIds = new Map(),
    start = dayAt(end, -89);
  for (const item of entries) {
    const time = Number(item.firstPassTime);
    if (
      !/^[1-9]\d{4,22}$/.test(String(item.itemId)) ||
      seen.has(item.itemId) ||
      !Number.isSafeInteger(time) ||
      time < 1000000000 ||
      time > 4102444800
    )
      return [];
    seen.add(item.itemId);
    const day = shanghaiDay(time * 1000);
    if (day <= end) {
      days.set(day, (days.get(day) || 0) + 1);
      if (day >= start) {
        if (!chapterIds.has(day)) chapterIds.set(day, []);
        chapterIds.get(day).push(String(item.itemId));
      }
    }
  }
  if (!directory.allItemIds.every((id) => seen.has(String(id))) || !days.size) return [];
  const first = [...days.keys()].sort()[0];
  const points = [];
  for (let day = start; day <= end; day = dayAt(day, 1))
    if (day >= first)
      points.push({ day, published: days.get(day) || 0, chapterIds: chapterIds.get(day) || [] });
  return points;
}
function normalizeArchive(data, member, day, source = archivesFor(member)[0]) {
  if (!source || !data || (source.listKey && data.list_key !== source.listKey)) return null;
  const tracker = source.layout !== 'categories';
  if (tracker) {
    const stamp = Date.parse(data.generated_at);
    if (
      member.gender !== 'm' ||
      data.channel !== 'male' ||
      !Number.isFinite(stamp) ||
      shanghaiDay(stamp) !== day
    )
      return null;
  } else if (data.date !== day) return null;
  const groups = data[source.layout];
  if (!Array.isArray(groups) || !groups.length) return null;
  const rows = [];
  for (const g of groups) {
    const category = tracker ? g.category : g.name;
    if (typeof category !== 'string' || !Array.isArray(g.books)) continue;
    for (const [i, b] of g.books.entries()) {
      const id = /^https:\/\/fanqienovel\.com\/page\/([1-9]\d{4,22})\/?$/.exec(b.url || '')?.[1];
      const value = /^(\d+(?:\.\d+)?)(万|亿)?$/.exec(String(b.reads ?? b.reading ?? ''));
      if (!id || (b.book_id && String(b.book_id) !== id) || !value) continue;
      const rank = tracker ? Number(b.rank) : i + 1;
      if (!Number.isSafeInteger(rank) || rank < 1) continue;
      const readers = Math.round(Number(value[1]) * ({ 万: 10000, 亿: 100000000 }[value[2]] || 1));
      if (!Number.isSafeInteger(readers) || readers < 0) continue;
      const row = [id, category, rank, readers, Boolean(value[2])];
      if (tracker) row.push(data.generated_at);
      rows.push(row);
    }
  }
  return rows.length ? rows : null;
}
async function loadArchive(url) {
  return readArchiveJson(url);
}
async function archiveHistory(db, member, id, end, days, read = loadArchive, retry = false) {
  const sources = archivesFor(member);
  if (!sources.length || !db || ![7, 14, 30, 90].includes(days)) return { samples: [], source: null };
  db.exec(
    'CREATE TABLE IF NOT EXISTS fanqie_archive_snapshots(board TEXT,day TEXT,checked INTEGER NOT NULL,rows TEXT NOT NULL,PRIMARY KEY(board,day))'
  );
  const cached = db.prepare(
    'SELECT checked,rows FROM fanqie_archive_snapshots WHERE board=? AND day=?'
  );
  const put = db.prepare('INSERT OR REPLACE INTO fanqie_archive_snapshots VALUES(?,?,?,?)');
  const now = Date.now();
  db.prepare('DELETE FROM fanqie_archive_snapshots WHERE day < ?').run(dayAt(end, -100));
  const daysToRead = new Set(Array.from({ length: days }, (_, n) => dayAt(end, -n)));
  daysToRead.add(dayAt(end, -7));
  daysToRead.add(dayAt(end, -30));
  const queue = [...daysToRead],
    samples = [], missingDays=[];
  const recent = dayAt(end, -1);
  async function rowsFor(source, day, url) {
    const prev = cached.get(source.cache, day);
    if (prev) {
      const rows=JSON.parse(prev.rows);
      const hasBook=rows.some(row=>row[0]===id && row[1]===member.category);
      const current=now-prev.checked<1800000 || (rows.length && day<recent);
      if (current && !(retry && (!hasBook || day>=recent))) return rows;
    }
    // One raw file may contain both the new-book and reading lists. Parse each scope separately.
    let pending = inflight.get(url);
    if (!pending) {
      pending = Promise.resolve().then(() => read(url));
      inflight.set(url, pending);
      pending.then(
        () => inflight.delete(url),
        () => inflight.delete(url)
      );
    }
    let data;
    try {
      data = await pending;
    } catch (error) {
      if(prev && prev.rows!=='[]')return JSON.parse(prev.rows);
      if (error.status === 404) put.run(source.cache, day, now, '[]');
      throw error;
    }
    const rows = normalizeArchive(data, member, day, source);
    if (rows) put.run(source.cache, day, now, JSON.stringify(rows));
    return rows || (prev?.rows !== '[]' && prev ? JSON.parse(prev.rows) : null);
  }
  async function worker() {
    while (queue.length) {
      const day = queue.shift();
      let observed=false;
      for (const src of sources) {
        const file = 'data/' + src.prefix + day.replaceAll('-', '') + '.json';
        const url = 'https://raw.githubusercontent.com/' + src.repo + '/main/' + file;
        try {
          const rows = await rowsFor(src, day, url);
          const book = rows?.find((r) => r[0] === id && r[1] === member.category);
          if (!book) continue;
          observed=true;
          samples.push({
            day,
            rank: book[2],
            readers: book[3],
            rounded: book[4],
            origin: 'archive',
            archiveName: src.repo.split('/')[0],
            archiveUrl: 'https://github.com/' + src.repo + '/blob/main/' + file,
            ...(book[5] ? { observedAt: book[5] } : {})
          });
          break;
        } catch {
          // A missing or unreadable file cannot establish anything about the book on this date.
        }
      }
      if(!observed)missingDays.push(day);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
  const used = [...new Set(samples.map((p) => p.archiveName))];
  return {
    samples: samples.sort((a, b) => a.day.localeCompare(b.day)),
    missingDays:missingDays.sort(),
    source: {
      name: (used.join('、') || sources[0].repo.split('/')[0]) + ' 公开榜单存档',
      url: 'https://github.com/' + sources[0].repo
    }
  };
}
function ensureWordTable(db) {
  db.exec('CREATE TABLE IF NOT EXISTS fanqie_chapter_words(book TEXT,item TEXT,day TEXT,words INTEGER,at INTEGER,PRIMARY KEY(book,item))');
}
function cachedWordTotals(db, bookId, points) {
  if (!db || !points.length) return points;
  ensureWordTable(db);
  const rows = db.prepare('SELECT item,day,words FROM fanqie_chapter_words WHERE book=? AND day>=?').all(bookId, points[0].day);
  const byId = new Map(rows.map((r) => [r.item, r]));
  return points.map((p) => {
    const known = p.chapterIds.map((id) => byId.get(id)).filter((r) => r?.day === p.day);
    return known.length === p.published ? { ...p, publishedWords: known.reduce((n, r) => n + r.words, 0) } : p;
  });
}
const chapterJobs=new WeakMap();
async function publishedWords(db,bookId,point,read){
  if(!db || !point?.chapterIds)return null;
  if(!chapterJobs.has(db))chapterJobs.set(db,new Map());
  const jobs=chapterJobs.get(db),key=JSON.stringify([bookId,point.day,point.chapterIds]);
  if(jobs.has(key))return jobs.get(key);
  const job=measureChapterWords(db,bookId,point,read);
  jobs.set(key,job);
  try{return await job;}finally{jobs.delete(key);}
}
async function measureChapterWords(db, bookId, point, read) {
  if (!point || !Array.isArray(point.chapterIds) || !/^[1-9]\d{4,22}$/.test(bookId)) return null;
  const { siteState, publicText } = require('./fanqie-ranking.cjs');
  let words = 0,
    measured = 0;
  ensureWordTable(db);
  const cached = db.prepare(
    'SELECT words,at,day FROM fanqie_chapter_words WHERE book=? AND item=?'
  );
  const put = db.prepare('INSERT OR REPLACE INTO fanqie_chapter_words VALUES(?,?,?,?,?)');
  const now = Date.now();
  let requests = 0,
    deferred = 0,
    paused = false;
  for (const id of new Set(point.chapterIds)) {
    if (!/^[1-9]\d{4,22}$/.test(id)) continue;
    const old = cached.get(bookId, id);
    if (old && old.day === point.day && now - old.at < 7 * DAY) {
      measured++;
      words += old.words;
      continue;
    }
    if (paused || requests >= 12) {
      deferred++;
      continue;
    }
    requests++;
    try {
      const html = await (read || publicText)('https://fanqienovel.com/reader/' + id);
      const c = siteState(html, '章节资料').reader?.chapterData;
      // The publisher displays bibliographic word counts in the public reader header,
      // including on listings whose body is unavailable. Read the visible header only.
      const head = html
        .split('muye-reader-box-header')[1]
        ?.split('muye-reader-content')[0]
        ?.slice(0, 2500);
      const label = head
        ?.replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<[^>]+>/g, '')
        .match(/本章字数[：:]\s*(\d{1,6})\s*字/);
      if (
        !label ||
        String(c?.bookId) !== bookId ||
        String(c.itemId) !== id ||
        !Number.isFinite(Number(c.firstPassTime)) ||
        shanghaiDay(Number(c.firstPassTime) * 1000) !== point.day
      )
        continue;
      const n = Number(label[1]);
      put.run(bookId, id, point.day, n, now);
      words += n;
      measured++;
    } catch (error) {
      if (error.code === 'FANQIE_READER_PAUSED' || /HTTP (?:403|429)/.test(error.message))
        paused = true;
    }
  }
  return {
    day: point.day,
    publishedWords: measured === point.published ? words : null,
    measured,
    total: point.published,
    ...(paused ? { paused: true } : {}),
    ...(!paused && deferred > 0 && measured + deferred === point.published ? { more: true } : {})
  };
}
function editions(db){
  db.exec('CREATE TABLE IF NOT EXISTS fanqie_word_editions(book TEXT,day TEXT,observed_at TEXT,entry TEXT NOT NULL,PRIMARY KEY(book,day))');
}
function wordEdition(db,profile,directory,day,points,now){
  const words=profile?.stats?.wordCount, latest=profile?.latestChapterId;
  if(!Number.isSafeInteger(words) || words<0 || !latest || !points?.length ||
    day!==shanghaiDay(now) || points.at(-1).day!==day || directory?.allItemIds?.at(-1)!==latest ||
    directory.chapterListWithVolume.flat().some((ch,i)=>String(ch.itemId)!==directory.allItemIds[i] || Number(ch.firstPassTime)*1000>now))return null;
  const anchor={bookId:profile.bookId,day,words,latestChapterId:latest,observedAt:new Date(now).toISOString(),sourceUrl:profile.sourceUrl};
  if(db){
    editions(db);
    db.prepare('INSERT INTO fanqie_word_editions VALUES(?,?,?,?) ON CONFLICT(book,day) DO UPDATE SET observed_at=excluded.observed_at,entry=excluded.entry WHERE excluded.observed_at>=observed_at')
      .run(profile.bookId,day,anchor.observedAt,JSON.stringify({anchor,points:points.map(({day,published,chapterIds})=>({day,published,chapterIds}))}));
  }
  return anchor;
}
async function cumulativeWords(db,book,day,read,now=Date.now){
  const id=book.bookId, history=book.history, end=history.publicationEnd;
  if(!/^[1-9]\d{4,22}$/.test(id) || !/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toJSON()?.slice(0,10)!==day ||
    !end || !(day<=end && day>=dayAt(end,-89)))throw Error('日期超出作品目录范围。');
  editions(db);
  const stored=db.prepare('SELECT entry FROM fanqie_word_editions WHERE book=? AND day>=? ORDER BY day LIMIT 1').get(id,day);
  const remote=history.wordAnchor;
  let entry=stored?JSON.parse(stored.entry):null;
  if(remote?.bookId===id && remote.day===end && Number.isSafeInteger(remote.words) && remote.words>=0 &&
     history.publications?.at(-1)?.day===end && (!entry || remote.day<entry.anchor.day || remote.day===entry.anchor.day && remote.observedAt>entry.anchor.observedAt))
    entry={anchor:remote,points:history.publications};
  if(!entry || entry.points[0].day>day){
    const {officialBook,publicText}=require('./fanqie-ranking.cjs');
    read ||= publicText;
    const [profile,reply]=await Promise.all([officialBook(id,read),read('https://fanqienovel.com/api/reader/directory/detail?bookId='+id).then(JSON.parse)]);
    const stamp=now(),date=shanghaiDay(stamp),directory=reply?.code===0?reply.data:null;
    if(book.title && profile.title!==book.title || book.author && profile.author!==book.author || directory?.bookId && String(directory.bookId)!==id)
      throw Error('累计字数的书目待核对。');
    const points=publicationDays(directory,date),anchor=wordEdition(db,profile,directory,date,points,stamp);
    if(!anchor)throw Error('作品总字数与最新章节尚未对齐。');
    entry={anchor,points};
  }
  const {anchor,points}=entry;
  const records=new Map(cachedWordTotals(db,id,points).map(p=>[p.day,p]));
  if(!records.has(day))return {bookId:id,day,totals:[],status:'missing'};
  let value=anchor.words,requests=0;
  const start=now(),totals=[];
  for(let date=anchor.day;date>=day;date=dayAt(date,-1)){
    const point=records.get(date);
    if(!point || value<0)return {bookId:id,day,totals,status:'missing'};
    totals.push({day:date,words:value,estimated:date!==anchor.day});
    if(date===day)break;
    let diff=point.publishedWords;
    if(diff==null){
      if(requests>=24 || now()-start>8000)return {bookId:id,day,totals,status:'more',anchor};
      const result=await publishedWords(db,id,point,read);
      if(result?.publishedWords==null)return {bookId:id,day,totals,status:result?.more?'more':result?.paused?'paused':'missing',anchor};
      diff=result.publishedWords;requests+=point.published;
    }
    value-=diff;
  }
  return {bookId:id,day,totals,status:'ready',anchor};
}
module.exports = {
  archiveHistory,
  normalizeArchive,
  publicationDays,
  publishedWords,
  cachedWordTotals,
  cumulativeWords,wordEdition,
  shanghaiDay,
  dayAt
};
