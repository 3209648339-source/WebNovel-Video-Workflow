'use strict';
// Read only official book metadata. Never infer glyphs, execute page JavaScript,
// convert a chapter-update time into a publication time, or fetch novel bodies.
const { assignedObject, clean, date } = require('./research-adapters.cjs');
const hasPUA = (s) => /[\uE000-\uF8FF]/.test(String(s || ''));
const localDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s)
    ? date(s.replace(' ', 'T') + '+08:00')
    : null;
function meta(html, name) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};
    for (const a of m[0].matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g))
      attrs[a[1].toLowerCase()] = a[3];
    if ((attrs.name || attrs.property) === name) return clean(attrs.content || '', 10000);
  }
  return '';
}
function intro(html, id) {
  const re = new RegExp(
    '<(?:span|li|div)\\b[^>]*id=["\\\']' + id + '["\\\'][^>]*>([\\s\\S]*?)<\\/(?:span|li|div)>',
    'i'
  );
  return clean((html.match(re)?.[1] || '').replace(/<br\s*\/?\s*>/gi, '\n'), 2000);
}
function officialMetadata(source, item, response) {
  const html = response.text || '',
    u = new URL(response.url || item.url),
    expected = new URL(item.url);
  if (
    u.hostname !== expected.hostname ||
    u.pathname.replace(/\/$/, '') !== expected.pathname.replace(/\/$/, '')
  )
    return null;
  if (source.parser === 'fanqie') {
    const d = assignedObject(html, 'window.__INITIAL_STATE__=').page;
    if (!d || String(d.bookId) !== String(item.id)) return null;
    const title = clean(d.bookName, 500),
      author = clean(d.author || d.authorName, 200),
      excerpt = clean(d.abstract, 2000);
    if (!title || hasPUA(title + author + excerpt)) return null;
    return {
      title,
      author,
      excerpt,
      encodingWarning: false,
      updatedAt: date(
        /^\d{10,13}$/.test(String(d.lastPublishTime))
          ? Number(d.lastPublishTime)
          : d.lastPublishTime
      ),
      metadataSourceUrl: u.href,
      metadataScope: 'official_book_description'
    };
  }
  if (source.parser === 'jinjiang') {
    const excerpt = require('./jinjiang-book.cjs').synopsis(intro(html, 'novelintro_whole') || intro(html, 'novelintro')),
      author = meta(html, 'author').replace(/,晋江文学城$/, '');
    const updated = meta(html, 'description').match(
      /最新更新[:：](\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/
    )?.[1];
    return excerpt
      ? {
          excerpt,
          author,
          updatedAt: localDate(updated),
          metadataSourceUrl: u.href,
          metadataScope: 'official_book_description'
        }
      : null;
  }
  if (source.parser === 'zongheng') {
    // NUxt is a JS expression, so do not eval it. Read only this string literal
    // inside its book metadata segment and require a matching official title.
    if (meta(html, 'og:title') !== item.title) return null;
    const section =
      html.match(/detailBook:\{book:\{([\s\S]*?)(?:firstChapterContent|totalWords):/)?.[1] || '';
    const literal = section.match(/(?:^|,)description:("(?:\\.|[^"\\])*")/)?.[1];
    let excerpt = '';
    try {
      if (literal) excerpt = clean(JSON.parse(literal).replace(/<br\s*\/?\s*>/gi, '\n'), 2000);
    } catch {}
    const created = section.match(/(?:^|,)createTime:"(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)"/)?.[1];
    const author = meta(html, 'og:novel:author');
    const category = meta(html, 'og:novel:category');
    return excerpt || author || category
      ? {
          ...(excerpt ? { excerpt } : {}),
          ...(author ? { author } : {}),
          ...(category ? { category } : {}),
          updatedAt: localDate(meta(html, 'og:novel:update_time')),
          publishedAt: localDate(created),
          timestampLabel: '作品创建时间',
          metadataSourceUrl: u.href,
          metadataScope: 'official_book_description'
        }
      : null;
  }
  return null;
}
async function enrichBooks(parsed, source, { fetcher, limit = 30, isClosed = () => false } = {}) {
  // Jinjiang's monthly table already has its author, category, status and word
  // count. Fetch the individual work when the user opens it.
  if (!['fanqie', 'zongheng'].includes(source.parser) || !parsed.items.length)
    return parsed;
  const items = parsed.items.slice(0, limit).map((i) => ({ ...i })),
    deadline = Date.now() + 25000;
  let cursor = 0,
    resolved = 0,
    failed = 0;
  async function worker() {
    while (cursor < items.length && !isClosed() && Date.now() < deadline) {
      const i = cursor++;
      try {
        const r = await fetcher(items[i].url),
          patch = officialMetadata(source, items[i], r);
        if (patch) {
          Object.assign(items[i], patch);
          resolved++;
        } else failed++;
      } catch {
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
  const warnings = [...parsed.warnings];
  if (resolved)
    warnings.push(
      '已按作品ID补读 ' +
        resolved +
        ' 本书的官方详情简介；简介不是小说全文，最近章节更新时间也不是首次发布时间。'
    );
  if (failed || cursor < items.length)
    warnings.push('部分官方作品详情未能读取，缺失字段保持未提供；未猜测书名、简介或发布时间。');
  return { ...parsed, items, warnings };
}
module.exports = { officialMetadata, enrichBooks, meta, localDate, hasPUA };
