'use strict';

const MONTHLY_URL = 'https://www.jjwxc.net/topten.php?orderstr=5';
const MONTHLY_NAME = '晋江文学城 · 月度言情榜';
const MONTHLY_SCHEMA = 'reignix.jinjiang.monthly.v1';
const BOARD_TAG = '月度言情';
const COLUMNS = ['序号', '作者', '作品', '类型', '进度', '字数', '作品积分', '发表时间'];
const LIMIT = 50;

function invalid(reason) {
  throw Object.assign(new Error('晋江月度言情榜' + reason + '。'), { code: 'RESEARCH_PARSE' });
}

function plain(value) {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[\da-f]+|\d+);/gi, (entity) => {
      const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
      const key = entity.slice(1, -1).toLowerCase();
      if (key in names) return names[key];
      const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function number(value) {
  const text = plain(value);
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return null;
  const result = Number(text.replace(/,/g, ''));
  return Number.isSafeInteger(result) ? result : null;
}

// Official title links include a synopsis with literal HTML tags inside a quoted
// attribute. Discard those attributes before looking for table rows or text.
function simplifyLinks(html) {
  return html.replace(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi, (_tag, attrs) => {
    const pairs = attrs.matchAll(/([^\s="'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g);
    for (const attr of pairs) {
      if (attr[1].toLowerCase() !== 'href') continue;
      const url = attr[2] ?? attr[3] ?? attr[4];
      if (
        /^(?:https:\/\/www\.jjwxc\.net\/|\/)?(?:onebook\.php\?novelid|oneauthor\.php\?authorid)=\d+$/.test(
          url
        )
      )
        return '<a href="' + url + '">';
      break;
    }
    return '<a>';
  });
}

function readCells(row) {
  return Array.from(row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi), (match) => match[1]);
}

function parseMonthlyRanking(html) {
  const text = String(html || '');
  const title = plain(text.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  if (!title.includes('晋江文学城[月度排行榜]')) invalid('的官方榜名无法确认');
  // The default URL links to the active monthly tab with channel t=0.
  const activeMonthly =
    /<a\b[^>]*href=["'](?:\/)?topten\.php\?orderstr=5(?:&amp;|&)t=0["'][^>]*>\s*<span\b[^>]*class=["']current["'][^>]*>\s*月榜\s*<\/span>/i;
  if (!activeMonthly.test(text)) invalid('的频道或选中榜种无法确认');
  const tables = simplifyLinks(text).match(/<tbody\b[^>]*>[\s\S]*?<\/tbody\s*>/gi) || [];
  const boards = tables
    .map((table) => table.match(/<tr\b[^>]*>[\s\S]*?<\/tr\s*>/gi) || [])
    .filter(
      (rows) =>
        readCells(rows[0] || '')
          .map(plain)
          .join('|') === COLUMNS.join('|')
    );
  if (boards.length !== 1) invalid('的数据表无法唯一确定');
  const rows = boards[0].slice(1, LIMIT + 1);
  if (rows.length !== LIMIT) invalid('未取得前 50 个位置');
  const ids = new Set();
  return rows.map((row, index) => {
    const cells = readCells(row);
    if (cells.length !== COLUMNS.length || number(cells[0]) !== index + 1) invalid('原名次不连续');
    const book = cells[2].match(
      /<a href="(?:https:\/\/www\.jjwxc\.net\/|\/)?onebook\.php\?novelid=(\d+)">([\s\S]*?)<\/a>/i
    );
    const writer = cells[1].match(
      /<a href="(?:https:\/\/www\.jjwxc\.net\/|\/)?oneauthor\.php\?authorid=(\d+)">([\s\S]*?)<\/a>/i
    );
    const id = book?.[1],
      title = plain(book?.[2] || ''),
      author = plain(writer?.[2] || '');
    const category = plain(cells[3]),
      creationStatus = plain(cells[4]);
    const wordCount = number(cells[5]),
      points = number(cells[6]);
    if (!id || ids.has(id) || !title || !author || category.split('-')[1] !== '言情')
      invalid('的书目或频道无法核实');
    if (wordCount === null || points === null) invalid('的字数或作品积分无法核实');
    ids.add(id);
    const date = plain(cells[7]);
    return {
      id,
      bookId: id,
      rank: index + 1,
      title,
      author,
      authorId: writer[1],
      url: 'https://www.jjwxc.net/onebook.php?novelid=' + id,
      category,
      creationStatus,
      wordCount,
      boardTag: BOARD_TAG,
      publishedAt: /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(date)
        ? date.replace(' ', 'T') + '+08:00'
        : null,
      metrics: { 分榜: BOARD_TAG, 作品积分: points, 字数: wordCount, 进度: creationStatus }
    };
  });
}

function isMonthlySnapshot(snapshot) {
  if (
    snapshot?.sourceUrl !== MONTHLY_URL ||
    snapshot.sourceName !== MONTHLY_NAME ||
    !Array.isArray(snapshot.items) ||
    snapshot.items.length !== LIMIT
  )
    return false;
  const ids = new Set();
  return snapshot.items.every((row, index) => {
    const id = row?.id;
    if (
      !/^\d+$/.test(id) ||
      ids.has(id) ||
      row.rank !== index + 1 ||
      !row.author ||
      !row.title ||
      row.url !== 'https://www.jjwxc.net/onebook.php?novelid=' + id ||
      row.metrics?.分榜 !== BOARD_TAG ||
      !Number.isSafeInteger(row.metrics.作品积分) ||
      row.metrics.作品积分 < 0
    )
      return false;
    ids.add(id);
    return true;
  });
}

module.exports = {
  MONTHLY_URL,
  MONTHLY_NAME,
  MONTHLY_SCHEMA,
  parseMonthlyRanking,
  isMonthlySnapshot
};
