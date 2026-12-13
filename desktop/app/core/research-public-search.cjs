'use strict';
const { clean, normalize, parse } = require('./research-adapters.cjs');

const DOMAINS = {
  fanqie: 'fanqienovel.com',
  qimao: 'qimao.com',
  shuqi: 'shuqi.com',
  qidian: 'qidian.com',
  jinjiang: 'jjwxc.net',
  zongheng: 'zongheng.com',
  faloo: 'faloo.com',
  weibo: 'weibo.com',
  zhihu: 'zhihu.com',
  bilibili: 'bilibili.com',
  baidu: 'baidu.com',
  toutiao: 'toutiao.com',
  douyin: 'douyin.com',
  xiaohongshu: 'xiaohongshu.com',
  wechat: 'mp.weixin.qq.com',
  kuaishou: 'kuaishou.com',
  'qq-news': 'news.qq.com',
  thepaper: 'thepaper.cn',
  tiktok: 'tiktok.com',
  reddit: 'reddit.com',
  youtube: 'youtube.com',
  x: 'x.com'
};
const NOVEL_DOMAINS = [
  DOMAINS.fanqie,
  DOMAINS.qimao,
  DOMAINS.shuqi,
  DOMAINS.qidian,
  DOMAINS.jinjiang,
  DOMAINS.zongheng,
  'chuangshi.qq.com',
  'book.qq.com',
  'weread.qq.com',
  'book.douban.com',
  'baike.baidu.com',
  'baike.so.com',
  '17k.com',
  'faloo.com'
];
const isOnDomain = (host, domain) => host === domain || host.endsWith('.' + domain);
const PLATFORM_LINK_ALIASES = { x: 'twitter.com', youtube: 'youtu.be' };
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function isYouTubeVideoUrl(link) {
  if (link.hostname === 'youtu.be') return /^\/[A-Za-z0-9_-]{11}\/?$/.test(link.pathname);
  if (!isOnDomain(link.hostname, 'youtube.com')) return false;
  return link.pathname === '/watch'
    ? YOUTUBE_VIDEO_ID.test(link.searchParams.get('v') || '')
    : /^\/(?:shorts|live)\/[A-Za-z0-9_-]{11}\/?$/.test(link.pathname);
}

function matchesPlatformResult(platform, link) {
  if (platform === 'youtube') return isYouTubeVideoUrl(link);
  if (platform === 'x') return /^\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{1,20}\/?$/.test(link.pathname);
  if (platform === 'qidian') return /^\/(?:book|info)\/\d{1,30}\/?$/.test(link.pathname);
  return true;
}

function parse360(response) {
  const rows = [];
  for (const match of response.text.matchAll(
    /<h3\b[^>]*class=["'][^"']*\bres-title\b[^"']*["'][^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  )) {
    const attrs = match[1];
    const link = attrs.match(/\sdata-mdurl=["']([^"']+)["']/i)?.[1];
    const href = attrs.match(/\shref=["']([^"']+)["']/i)?.[1];
    const url = link || href;
    if (!url || !/^https?:\/\//i.test(url) || /^https?:\/\/(?:www\.)?so\.com\/link\?/i.test(url))
      continue;
    rows.push({ title: match[2].replace(/<!--[\s\S]*?-->/g, ''), url });
  }
  // 360 uses an ID on its current empty page, and a class on some variants.
  const empty =
    /<(?:div|p|section)\b[^>]*\s(?:id=["']no-result["']|class=["'][^"']*\b(?:no-result|res-noresult)\b[^"']*["'])/i.test(
      response.text
    );
  if (!rows.length && !empty)
    throw Object.assign(new Error('360 搜索未返回可读结果页。'), { code: 'RESEARCH_PARSE' });
  return normalize(rows, response.url);
}

const ENGINES = [
  {
    name: '360 搜索',
    url: (q) => 'https://www.so.com/s?q=' + encodeURIComponent(q),
    parse: parse360
  },
  {
    name: '必应',
    url: (q) => 'https://www.bing.com/search?format=rss&q=' + encodeURIComponent(q),
    parse: (response) => parse({ parser: 'rss' }, response).items
  }
];

function searchUrl(query, platform, kind) {
  const domain = DOMAINS[platform];
  const phrase = query + (domain ? ' site:' + domain : kind === 'novel' ? ' 小说' : '');
  return ENGINES[0].url(phrase);
}

function browserSearchUrl(request) {
  const invalid = () => {
    throw Object.assign(new Error('请选择搜索范围，并输入 1 至 160 个字符的关键词。'), {
      code: 'RESEARCH_ARGUMENT'
    });
  };
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    Object.keys(request).some((key) => !['query', 'platform', 'kind'].includes(key))
  )
    invalid();
  const { query, platform, kind } = request;
  if (
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > 160 ||
    query.includes('\0') ||
    !['media', 'novel'].includes(kind) ||
    typeof platform !== 'string' ||
    (platform !== 'web' && !Object.hasOwn(DOMAINS, platform))
  )
    invalid();
  const keyword = query.trim();
  const native = {
    x: ['https://x.com/search', 'q'],
    youtube: ['https://www.youtube.com/results', 'search_query']
  };
  if (Object.hasOwn(native, platform)) {
    const [base, param] = native[platform];
    const url = new URL(base);
    url.searchParams.set(param, keyword);
    return url.href;
  }
  const domain = Object.hasOwn(DOMAINS, platform) ? DOMAINS[platform] : null;
  const url = new URL('https://cn.bing.com/search');
  url.searchParams.set(
    'q',
    keyword + (domain ? ' site:' + domain : kind === 'novel' ? ' 小说' : '')
  );
  return url.href;
}

async function searchPublic(q, fetcher) {
  const domain = DOMAINS[q.platform];
  const alias = PLATFORM_LINK_ALIASES[q.platform];
  const scope = q.platform === 'youtube'
    ? ' video site:youtube.com/watch'
    : domain
      ? ' site:' + domain
      : q.kind === 'novel' ? ' 小说' : '';
  const phrase = q.query + scope;
  const words = clean(q.query).normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length)
    throw Object.assign(new Error('请输入可搜索的关键词。'), { code: 'RESEARCH_ARGUMENT' });
  const feeds = await Promise.allSettled(
    ENGINES.map(async (engine) => {
      const response = await fetcher(engine.url(phrase));
      return { name: engine.name, items: engine.parse(response) };
    })
  );
  const ready = feeds.filter((feed) => feed.status === 'fulfilled').map((feed) => feed.value);
  if (!ready.length)
    throw Object.assign(new Error('公开网页搜索暂不可用，可打开搜索网页或换个来源再试。'), {
      code: 'RESEARCH_SEARCH_UNAVAILABLE'
    });
  const items = new Map();
  for (const feed of ready) {
    for (const item of feed.items) {
      const link = new URL(item.url);
      if (
        domain &&
        !isOnDomain(link.hostname, domain) &&
        !(alias && isOnDomain(link.hostname, alias))
      )
        continue;
      if (q.kind === 'novel' && !domain && !NOVEL_DOMAINS.some((d) => isOnDomain(link.hostname, d)))
        continue;
      if (!matchesPlatformResult(q.platform, link)) continue;
      const text = (item.title + ' ' + item.excerpt).normalize('NFKC').toLowerCase();
      if (!words.every((word) => text.includes(word))) continue;
      if (
        /^(?:登录\s*[-–]|sina visitor system|安全验证|请稍候|just a moment|access denied)/i.test(
          item.title
        )
      )
        continue;
      link.hash = '';
      const key = link.href;
      const current = items.get(key);
      if (!current) {
        items.set(key, { ...item, rank: null, metrics: { 搜索来源: feed.name } });
      } else if (!current.publishedAt && item.publishedAt) {
        // Retain an explicit date from a second result for the exact same public URL.
        current.publishedAt = item.publishedAt;
        current.metrics.日期来源 = feed.name;
      }
    }
  }
  const warnings = [
    '网页搜索结果按来源相关性展示，不是平台榜单。摘要未核全文。',
    '关键词会发送给公开搜索引擎。'
  ];
  if (ready.length < ENGINES.length) warnings.push('部分搜索引擎暂不可用，已显示可用来源。');
  if (domain && !items.size && ready.some((feed) => feed.items.length))
    warnings.push('搜索引擎返回了其他网页，本次没有匹配所选平台的公开结果。');
  return { items: [...items.values()], warnings };
}

const publicSearchHosts = ENGINES.map((engine) => new URL(engine.url('')).hostname);
module.exports = { browserSearchUrl, searchPublic, searchUrl, publicSearchHosts, isYouTubeVideoUrl };
