'use strict';

const BOOK_SCHEMA = 'reignix.jinjiang.book.v1';

function bookUrl(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{2,19}$/.test(id))
    throw Object.assign(new Error('晋江作品编号无效。'), { code: 'CLOUD_BOOK_ID', status: 400 });
  return 'https://wap.jjwxc.net/book2/' + id;
}

function text(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[\t \u3000]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim();
}

function meta(html, key) {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = Object.fromEntries(
      Array.from(match[0].matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g), (a) => [
        a[1].toLowerCase(),
        a[3]
      ])
    );
    if (attrs.name?.toLowerCase() === key) return text(attrs.content);
  }
  return '';
}

function synopsis(value) {
  const lines=String(value || '').split(/\r?\n/);
  const ad=lines.findIndex(s=>/^\s*(?:【\s*(?:新文预收|预收(?:文|新文)?|接档文|下本开|作者其他作品|完结文推荐)\s*[】：《:]|(?:下本开|求预收|新文预收|预收文|接档文)\s*[：《【]|推荐(?:我的|基友的)新文)/u.test(s));
  if(ad<0) return lines.join('\n').trim();
  const kept=lines.slice(0,ad);
  while(kept.length && /^(?:\s*|\s*[-—=＊*]{2,}\s*|\s*\d{4}[.年-]\d{1,2}月?初版\s*|\s*【排雷[：:].*|\s*以防有人看不懂[：:].*)$/u.test(kept.at(-1))) kept.pop();
  return kept.join('\n').trim();
}

function parseBook(html, id, fetchedAt) {
  const sourceUrl = bookUrl(id);
  const author = meta(html, 'author')
    .replace(/[,，]\s*晋江文学城\s*$/u, '')
    .trim();
  const heading = text(html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const suffix = '》' + author + '_晋江文学城';
  const end = heading.lastIndexOf(suffix);
  const title = heading.startsWith('《') && end > 1 ? heading.slice(1, end) : '';
  const reviewId = html.match(
    /\bhref=["'](?:https:\/\/wap\.jjwxc\.net)?\/review\/(\d+)\/?["']/i
  )?.[1];
  if (!title || !author || reviewId !== id)
    throw Object.assign(new Error('晋江作品页缺少可核对的书名、作者或作品编号。'), {
      code: 'RESEARCH_PARSE'
    });
  const fields = {};
  for (const item of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const label = text(item[1]).match(/^(类型|标签|主角|一句话简介|状态|立意)[：:]\s*([\s\S]*)$/);
    if (label && !Object.hasOwn(fields, label[1])) fields[label[1]] = label[2].trim();
  }
  const full = html.match(/<span\b[^>]*\bid=["']novelintro_whole["'][^>]*>([\s\S]*?)<\/span>/i);
  const brief = html.match(/<li\b[^>]*\bid=["']novelintro["'][^>]*>([\s\S]*?)<\/li>/i);
  const abstract = synopsis(text(full?.[1] || brief?.[1]))
    .replace(/^简介[：:]\s*/, '')
    .slice(0, 2200);
  const keywords = meta(html, 'keywords');
  const words = (fields.状态 || '').match(/(\d+)\s*字\s*$/);
  const points = keywords.match(/作品积分[：:]\s*([\d,]+)/)?.[1] || '';
  const settings = ['主角', '立意']
    .filter((label) => fields[label])
    .map((label) => ({ label, tags: [], phrases: [fields[label]] }));
  return {
    schema: BOOK_SCHEMA,
    platform: 'jinjiang',
    platformName: '晋江文学城',
    bookId: id,
    title,
    author,
    category: fields.类型 || '',
    creationStatus: (fields.状态 || '').replace(/\/\d+\s*字\s*$/, ''),
    bookstoreUrl: 'https://www.jjwxc.net/onebook.php?novelid=' + id,
    sourceUrl,
    fetchedAt,
    sourceName: '晋江文学城 · 官方作品详情页',
    analysisUrl: '',
    analysisAvailable: false,
    logline: fields.一句话简介 || '',
    abstract,
    topics: (fields.标签 || '').split(/\s+/).filter(Boolean).slice(0, 10),
    stats: {
      wordCount: words ? Number(words[1]) : null,
      wordCountLabel: words ? words[1] + '字' : '',
      pointsLabel: points ? points + '积分' : '',
      updatedAt: keywords.match(/最新更新[：:]\s*([\d-]+\s[\d:]+)/)?.[1] || ''
    },
    settings,
    opening: null,
    hitHooks: null,
    goldenThree: null,
    similarBooks: { sameStage: [], breakout: [] }
  };
}

async function officialBook(id, fetchPage, now = Date.now) {
  const url = bookUrl(id);
  const page = await fetchPage(url);
  if (typeof page !== 'string' && page?.url && page.url !== url)
    throw Object.assign(new Error('晋江返回的书页与所选作品地址不同。'), {
      code: 'RESEARCH_PARSE'
    });
  return parseBook(
    typeof page === 'string' ? page : page?.text || '',
    id,
    new Date(now()).toISOString()
  );
}

function isVerifiedBook(value, id) {
  return (
    value?.schema === BOOK_SCHEMA &&
    value.platform === 'jinjiang' &&
    value.bookId === id &&
    value.sourceUrl === bookUrl(id) &&
    value.bookstoreUrl === 'https://www.jjwxc.net/onebook.php?novelid=' + id &&
    typeof value.title === 'string' &&
    !!value.title.trim() &&
    typeof value.author === 'string' &&
    !!value.author.trim() &&
    Number.isFinite(Date.parse(value.fetchedAt))
  );
}

module.exports = { BOOK_SCHEMA, bookUrl, officialBook, parseBook, isVerifiedBook, synopsis };
