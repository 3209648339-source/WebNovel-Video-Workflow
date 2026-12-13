'use strict';
// Independently authored public response adapters. No sessions, signing tricks,
// private social APIs or source-page instructions are executed.
const crypto = require('node:crypto');
const { MONTHLY_URL, MONTHLY_NAME, parseMonthlyRanking } = require('./jinjiang-ranking.cjs');
const { MEMBERSHIP_ROOT } = require('./membership-origin.cjs');
const { publicUrl } = require('./research-transport.cjs');
const { extractPage } = require('./research.cjs');
const { tikhubMediaRankPage } = require('./research-ranking.cjs');
const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const error = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const decode = (s) =>
  String(s ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#(?:x[\da-f]+|\d+);/gi, (m) => {
      const named = {
        '&amp;': '&',
        '&lt;': '<',
        '&gt;': '>',
        '&quot;': '"',
        '&apos;': "'",
        '&nbsp;': ' '
      };
      if (named[m.toLowerCase()]) return named[m.toLowerCase()];
      const n = m[2]?.toLowerCase() === 'x' ? parseInt(m.slice(3, -1), 16) : Number(m.slice(2, -1));
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
    });
const clean = (s, max = 2000) =>
  decode(decode(String(s ?? '')).replace(/<[^>]*>/g, ''))
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, max);
const date = (value) => {
  if (!value) return null;
  const numeric =
      typeof value === 'number' || (typeof value === 'string' && /^\d{10,13}$/.test(value)),
    number = Number(value);
  const n = numeric ? (number < 1e12 ? number * 1000 : number) : Date.parse(value);
  return Number.isFinite(n) && Math.abs(n) <= 8.64e15 ? new Date(n).toISOString() : null;
};
function safeLink(value, base) {
  try {
    const u = new URL(decode(String(value)), base);
    if (u.protocol === 'http:') u.protocol = 'https:';
    return publicUrl(u.href).href;
  } catch {
    return null;
  }
}
function item(v, index, base, allowMissingUrl = false) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const title = clean(v.title, 500),
    url = v.url ? safeLink(v.url, base) : null;
  if (!title || (!url && !allowMissingUrl)) return null;
  const metrics = {};
  for (const [key, value] of Object.entries(v.metrics || {}).slice(0, 30))
    if (
      ['string', 'number', 'boolean'].includes(typeof value) &&
      (typeof value !== 'number' || Number.isFinite(value)) &&
      (typeof value !== 'string' || value.trim())
    )
      metrics[clean(key, 80)] = typeof value === 'string' ? clean(value, 300) : value;
  return {
    id: String(v.id || hash((url || '') + '|' + title)).slice(0, 200),
    title,
    url,
    rank: Number.isInteger(v.rank) && v.rank > 0 ? v.rank : null,
    metrics,
    ...(v.category ? { category: clean(v.category, 100) } : {}),
    publishedAt: date(v.publishedAt),
    author: clean(v.author, 200),
    authorId: v.authorId ? String(v.authorId).slice(0, 100) : null,
    excerpt: clean(v.excerpt, 2000),
    ...(v.updatedAt ? { updatedAt: date(v.updatedAt) } : {}),
    ...(v.timestampLabel ? { timestampLabel: clean(v.timestampLabel, 40) } : {}),
    ...(v.urlKind ? { urlKind: clean(v.urlKind, 40) } : {}),
    ...(v.encodingWarning ? { encodingWarning: true } : {})
  };
}
const normalize = (rows, base, allowMissingUrl = false) =>
  rows
    .slice(0, 500)
    .map((v, i) => item(v, i, base, allowMissingUrl))
    .filter(Boolean);
const SOURCES = [
  {
    id: 'toutiao-hot',
    name: '今日头条 · 官方热榜',
    kind: 'media',
    platform: 'toutiao',
    type: 'ranking',
    access: 'public',
    origin: 'official',
    url: 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',
    description: '读取今日头条官方公开榜单。',
    parser: 'toutiao-hot'
  },
  ...[
    ['tiktok', 'TikTok趋势词'],
    ['reddit', 'Reddit热门搜索'],
    ['douyin', '抖音热点'],
    ['weibo', '微博热搜'],
    ['zhihu', '知乎热榜'],
    ['bilibili', '哔哩哔哩综合热门视频'],
    ['xiaohongshu', '小红书创作灵感'],
    ['x', 'X 趋势'],
    ['kuaishou', '快手热点']
  ].map(([platform, label]) => ({
    id: 'tikhub-' + platform,
    name: label + ' · 第三方资料',
    kind: 'media',
    platform,
    type: 'ranking',
    access: 'public',
    origin: 'third_party',
    url: tikhubMediaRankPage('tikhub-' + platform) || MEMBERSHIP_ROOT,
    description:
      platform === 'xiaohongshu'
        ? '小红书创作者热点灵感流。'
        : platform === 'bilibili'
          ? '平台综合热门视频，按来源顺序显示。'
          : '通过软件提供的资料服务读取。',
    parser: 'shared-ranking'
  })),
  {
    id: 'x-trends',
    name: 'X 美国地区趋势 · 官方 API',
    kind: 'media',
    platform: 'x',
    type: 'ranking',
    access: 'public',
    origin: 'official',
    url: 'https://x.com/explore/tabs/trending',
    description: '美国地区的公开趋势，实际数据来源以本次榜单标注为准。',
    parser: 'shared-ranking'
  },
  {
    id: 'likepolling-youtube-us',
    name: 'YouTube 美国热门视频 · Like Polling',
    kind: 'media',
    platform: 'youtube',
    type: 'ranking',
    access: 'public',
    origin: 'third_party',
    url: 'https://www.likepolling.com/api/v1/trending?country=US',
    pageUrl: 'https://www.likepolling.com/data',
    description:
      'Like Polling（likepolling.com）公开引用的 YouTube Data API 美国 mostPopular 榜，涵盖热门音乐、影视和游戏视频，来源按小时更新。',
    parser: 'likepolling-youtube'
  },
  {
    id: 'youtube-charts',
    name: 'YouTube 美国地区热门视频 · 官方 API',
    kind: 'media',
    platform: 'youtube',
    type: 'ranking',
    access: 'public',
    origin: 'official',
    url: 'https://charts.youtube.com/',
    description: '美国地区的热门视频，覆盖平台提供的音乐、影视和游戏等热门内容。',
    parser: 'shared-ranking'
  },
  {
    id: 'shared-novel-search',
    name: '全网小说搜索',
    kind: 'novel',
    platform: 'web',
    type: 'search',
    access: 'public',
    origin: 'search_service',
    url: MEMBERSHIP_ROOT,
    description: '由软件服务提供联网搜索，无需另填搜索密钥；搜索结果不是官方榜位。',
    parser: 'shared-search'
  },
  {
    id: 'shared-media-search',
    name: '平台关键词搜索',
    kind: 'media',
    platform: 'web',
    type: 'search',
    access: 'public',
    origin: 'search_service',
    url: MEMBERSHIP_ROOT,
    description: '由软件服务提供联网搜索，无需另填搜索密钥；网页摘要不等于已核全文。',
    parser: 'shared-search'
  },
  {
    id: 'shuqi-public', name:'书旗·点击榜', kind:'novel', platform:'shuqi', type:'ranking', access:'public',
    url:require('./shuqi-ranking.cjs').SOURCE, description:'书旗官方点击榜', parser:'shuqi'
  },
  ...Object.values(require('./shuqi-subscribe.cjs').BOARDS).map(({id,name,url})=>({
    id,name,url,kind:'novel',platform:'shuqi',type:'ranking',access:'public',description:'书旗官方订阅榜',parser:'shuqi-subscribe'
  })),
  {
    id:require('./shuqi-popularity.cjs').ID,name:'书旗人气榜',kind:'novel',platform:'shuqi',type:'ranking',access:'public',
    url:require('./shuqi-popularity.cjs').SOURCE,description:'书旗男女人气榜合并，按官方人气值排序',parser:'shuqi-popularity'
  },
  {
    id: 'qimao-public',
    name: '七猫·大热榜',
    kind: 'novel',
    platform: 'qimao',
    type: 'ranking',
    access: 'public',
    url: 'https://www.qimao.com/paihang/',
    description: '七猫官方大热榜，按原站昨日热度；连接受限时可打开官方榜页。',
    parser: 'qimao'
  },
  {
    id: 'qidian-public',
    name: '起点·本月月票',
    kind: 'novel',
    platform: 'qidian',
    type: 'ranking',
    access: 'public',
    url: 'https://www.qidian.com/rank/yuepiao/',
    description: '读取起点本月月票榜，核对作品、票数、名次及来源时间。',
    parser: 'qidian-tickets'
  },
  {
    id: 'heiyan-public',
    name: '黑岩·热门榜',
    kind: 'novel',
    platform: 'heiyan',
    type: 'ranking',
    access: 'public',
    url: 'https://www.heiyan.com/',
    description: '黑岩首页的热门榜分区，只保留该榜公开的名次。',
    parser: 'heiyan'
  },
  {
    id: 'jinjiang-monthly',
    name: MONTHLY_NAME,
    kind: 'novel',
    platform: 'jinjiang',
    type: 'ranking',
    access: 'public',
    url: MONTHLY_URL,
    description: '晋江官方月度榜的言情分榜，保留分榜范围，不合并其他频道名次。',
    parser: 'jinjiang'
  },
  {
    id: require('./faloo-ranking.cjs').ID,
    name: require('./faloo-ranking.cjs').NAME,
    kind: 'novel', platform: 'faloo', type: 'ranking', access: 'public',
    url: require('./faloo-ranking.cjs').SOURCE,
    description: '飞卢官网周打赏榜前五十位，展示原名次和打赏点数。',
    parser: 'faloo'
  },
  {
    id: require('./zongheng-ranking.cjs').ID,
    name: require('./zongheng-ranking.cjs').NAME,
    kind: 'novel',
    platform: 'zongheng',
    type: 'ranking',
    access: 'public',
    url: require('./zongheng-ranking.cjs').SOURCE,
    description: '纵横官网新书榜，收录前五十名和官网人气值。',
    parser: 'zongheng'
  },

  {
    id: 'baidu-novel',
    name: '百度·小说热搜',
    kind: 'novel',
    platform: 'baidu',
    type: 'ranking',
    access: 'public',
    url: 'https://top.baidu.com/board?tab=novel',
    description: '小说搜索热度，不等同于平台阅读量、销量或投稿成绩。',
    parser: 'baidu'
  },
  {
    id: 'fanqie-public',
    name: '番茄·公开小说排行榜',
    kind: 'novel',
    platform: 'fanqie',
    type: 'ranking',
    access: 'public',
    url: 'https://fanqienovel.com/rank',
    description:
      '官方当前公开分榜的一页；不是全站总榜。按作品ID读取官方明文详情，未能核对的字形单独提示。',
    parser: 'fanqie'
  },
  {
    id: 'baidu-hot',
    name: '百度·实时热搜',
    kind: 'media',
    platform: 'baidu',
    type: 'ranking',
    access: 'public',
    url: 'https://top.baidu.com/board?tab=realtime',
    description: '百度公开热搜，保留来源原热度值。',
    parser: 'baidu'
  },
  {
    id: 'bilibili-hot',
    name: 'B站·热门视频',
    kind: 'media',
    platform: 'bilibili',
    type: 'ranking',
    access: 'public',
    url: 'https://api.bilibili.com/x/web-interface/popular?ps=30&pn=1',
    description: '官方公开热门列表，播放/评论/收藏分别显示，不跨平台换算热度。',
    parser: 'bilibili-hot'
  },
  {
    id: 'bilibili-ranking',
    name: '哔哩哔哩·全站排行榜',
    kind: 'media',
    platform: 'bilibili',
    type: 'ranking',
    access: 'public',
    url: 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all',
    description: '读取哔哩哔哩公开的全站榜，保留原榜顺序及播放量。',
    parser: 'bilibili-hot'
  },
  {
    id: 'weibo-hot',
    name: '微博·热搜',
    kind: 'media',
    platform: 'weibo',
    type: 'ranking',
    access: 'public',
    url: 'https://weibo.com/ajax/side/hotSearch',
    description: '匿名公开端点；需要验证时记录限制，不读取登录Cookie。',
    parser: 'weibo'
  },
  {
    id: 'douyin-hot',
    name: '抖音官网热榜',
    kind: 'media',
    platform: 'douyin',
    type: 'ranking',
    access: 'public',
    url: require('./douyin-hot.cjs').WEB,
    pageUrl: require('./douyin-hot.cjs').PAGE,
    description: '优先检查抖音开放 CLI 的热榜能力，官网提供话题名次和热度。',
    parser: 'douyin'
  },
  {
    id: 'bilibili-search',
    name: 'B站·公开关键词搜索',
    kind: 'media',
    platform: 'bilibili',
    type: 'search',
    access: 'public',
    url: 'https://api.bilibili.com/x/web-interface/search/all/v2',
    description: '实际公开搜索结果，覆盖单页；限流或登录验证单独显示。',
    parser: 'bilibili-search'
  },
  {
    id: 'bilibili-account',
    name: 'B站·对标账号公开作品',
    kind: 'media',
    platform: 'bilibili',
    type: 'account',
    access: 'public',
    url: 'https://space.bilibili.com/',
    description:
      '先读取公开账号卡片和作品列表；列表受限时用公开搜索中UID严格一致的作品，明确有限覆盖。',
    parser: 'bilibili-account'
  },
  {
    id: 'rss-account',
    name: '公开RSS／Atom账号订阅',
    kind: 'media',
    platform: 'rss',
    type: 'rss',
    access: 'public',
    url: 'https://sspai.com/feed',
    description: '输入账号或媒体公开RSS/Atom URL，实际抓取订阅条目并比较新增作品。',
    parser: 'rss'
  },
  {
    id: 'ithome-feed',
    name: 'IT之家·科技资讯',
    kind: 'media',
    platform: 'ithome',
    type: 'rss',
    access: 'public',
    url: 'https://www.ithome.com/rss/',
    description: '官方公开RSS资讯，可关键词过滤和持续对比。',
    parser: 'rss'
  },
  {
    id: 'public-page',
    name: '用户提供的公开网页',
    kind: 'media',
    platform: 'web',
    type: 'search',
    access: 'public',
    origin: 'third_party',
    url: 'https://www.baidu.com/',
    description: '仅读取明确提供的公开HTTPS网页；不以网页摘要冒充完整文章或榜单。',
    parser: 'page'
  },
  {
    id: 'novel-public-page',
    name: '用户提供的小说公开网页',
    kind: 'novel',
    platform: 'web',
    type: 'search',
    access: 'public',
    origin: 'third_party',
    url: 'https://fanqienovel.com/',
    description: '仅读取明确提供的公开HTTPS网页；网页摘要不等于已读完整小说或已核排名。',
    parser: 'page'
  },
  {
    id: 'dailyhot-douyin',
    name: '抖音热点·DailyHot公共镜像',
    kind: 'media',
    platform: 'douyin',
    type: 'ranking',
    access: 'public',
    origin: 'third_party',
    url: 'https://api-hot.imsyy.top/douyin',
    description: '第三方免费公共镜像，非官方服务，可能不可用；其源日期和采集时间分开记录。',
    parser: 'dailyhot'
  },
  {
    id: 'dailyhot-weibo',
    name: '微博热搜·DailyHot公共镜像',
    kind: 'media',
    platform: 'weibo',
    type: 'ranking',
    access: 'public',
    origin: 'third_party',
    url: 'https://api-hot.imsyy.top/weibo',
    description: '第三方免费公共镜像，非官方服务，不保证时效与可用率。',
    parser: 'dailyhot'
  },
  ...[
    ['kuaishou', '快手热点'],
    ['qq-news', '腾讯新闻热点'],
    ['thepaper', '澎湃热榜'],
    ['weibo', '微博热搜'],
    ['douyin', '抖音热点'],
    ['zhihu', '知乎热榜'],
    ['toutiao', '今日头条热榜'],
    ['xiaohongshu', '小红书聚合历史／备用榜']
  ].map(([platform, label]) => ({
    id: 'uapi-' + platform,
    name: label + '·UApi第三方备用',
    kind: 'media',
    platform,
    type: 'ranking',
    access: 'public',
    origin: 'third_party',
    url: 'https://uapis.cn/api/v1/misc/hotboard?type=' + platform,
    description:
      '第三方聚合备用，仅基础匿名GET；保留聚合源更新时间，不保证长期免费、平台官方实时或服务可用率。',
    parser: 'uapi'
  })),
  {
    id: 'douyin-account',
    name: '抖音·对标账号',
    kind: 'media',
    platform: 'douyin',
    type: 'account',
    access: 'login_required',
    url: 'https://www.douyin.com/',
    description: '无可靠匿名完整作品接口；可导入用户提供的公开URL/JSON，不搬Cookie。'
  },
  {
    id: 'wechat-account',
    name: '公众号·对标账号',
    kind: 'media',
    platform: 'wechat',
    type: 'account',
    access: 'unsupported',
    url: 'https://mp.weixin.qq.com/',
    description: '普通公众号历史作品列表不能匿名完整读取；支持公开文章URL和本人取得的JSON材料导入。'
  },
  ...[
    [
      'fanqie-inspiration',
      '番茄作家·开书灵感',
      'fanqie',
      'https://fanqienovel.com/main/writer/inspiration?type=0',
      'login_required'
    ],
    [
      'changdu-monitor',
      '常读·内容分销榜',
      'changdu',
      'https://www.changdupingtai.com/sale/novel/ranking-list',
      'login_required'
    ],
    [
      'zhihu-distribution',
      '知乎盐言·内容合作平台',
      'zhihu',
      'https://cp.zhihu.com/content-partner-platform',
      'unsupported'
    ],
    [
      'wanqian-short',
      '万千·短篇榜',
      'wanqian',
      'https://admin.wqxsw.com/admin/bookshort/rank/index?ref=addtabs',
      'login_required'
    ],
    [
      'qimao-distribution',
      '七猫·内容分销',
      'qimao',
      'https://new-media-fx.qimao.com/backend/book-manage/book-content/index',
      'login_required'
    ],
    [
      'heiyan-distribution',
      '黑岩·授权书单',
      'heiyan',
      'https://manage.zhangwenpindu.cn/login',
      'login_required'
    ],
    [
      'novelcatch-import',
      'NovelCatch·授权材料导入',
      'novelcatch',
      'https://novelcatch.com/rank',
      'manual_required'
    ],
    [
      'qidian-sanjiang',
      '起点·三江推荐',
      'qidian',
      'https://www.qidian.com/sanjiang/',
      'manual_required'
    ]
  ].map(([id, name, platform, url, access]) => ({
    id,
    name,
    kind: 'novel',
    platform,
    type: 'ranking',
    access,
    url,
    description:
      '保留原榜种、日期及原指标；登录材料只导入本人提供的公开或授权快照，不继承其他软件账户。'
  }))
];
function assignedObject(text, marker) {
  const start = text.indexOf(marker);
  if (start < 0) error('RESEARCH_PARSE', '未取得官方页面榜单数据；可能需要脚本或验证。');
  const begin = text.indexOf('{', start + marker.length);
  let depth = 0,
    inString = false,
    escape = false,
    end;
  for (let i = begin; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (c === '\\') escape = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      end = i + 1;
      break;
    }
  }
  if (!end) error('RESEARCH_PARSE', '官方页面数据不完整。');
  const raw = text.slice(begin, end);
  let out = '',
    quoted = false,
    esc = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quoted) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
      out += c;
    } else if (
      raw.slice(i, i + 9) === 'undefined' &&
      !/[\w$]/.test(raw[i - 1] || '') &&
      !/[\w$]/.test(raw[i + 9] || '')
    ) {
      out += 'null';
      i += 8;
    } else out += c;
  }
  try {
    return JSON.parse(out);
  } catch {
    error('RESEARCH_PARSE', '官方页面状态不符合可安全解析的JSON结构，未执行页面脚本。');
  }
}
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    error('RESEARCH_PARSE', '公开接口未返回有效JSON，可能受到验证或拦截。');
  }
}
const positiveId = (value) =>
  typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0
      ? String(value)
      : null
    : typeof value === 'string' && /^[1-9]\d{0,29}$/.test(value)
      ? value
      : null;
function biliRows(rows, { ranked = false } = {}) {
  const out = rows.flatMap((r, i) => {
    if (!r || typeof r !== 'object' || !clean(r.title, 500)) return [];
    let bvid = typeof r.bvid === 'string' && /^BV[a-zA-Z0-9]{10}$/.test(r.bvid) ? r.bvid : null,
      aid = positiveId(r.aid),
      url = null;
    if (r.arcurl) {
      try {
        const u = publicUrl(String(r.arcurl).replace(/^http:/, 'https:')),
          m = /^\/video\/(BV[a-zA-Z0-9]{10}|av[1-9]\d{0,29})\/?$/.exec(u.pathname);
        if (/^(?:www\.|m\.)?bilibili\.com$/.test(u.hostname) && m) {
          url = u.href;
          if (!bvid && !aid) {
            if (m[1].startsWith('BV')) bvid = m[1];
            else aid = m[1].slice(2);
          }
        }
      } catch {}
    }
    if (!bvid && !aid && !url) return [];
    return [
      {
        id: bvid || aid,
        title: r.title,
        url: url || 'https://www.bilibili.com/video/' + (bvid || 'av' + aid),
        rank: ranked ? i + 1 : null,
        publishedAt: r.pubdate,
        author: r.owner?.name || r.author,
        authorId: r.owner?.mid || r.mid,
        excerpt: r.desc || r.description,
        metrics: r.stat || {
          play: r.play,
          danmaku: r.video_review,
          favorites: r.favorites,
          comments: r.review
        }
      }
    ];
  });
  if (rows.length && !out.length)
    error('RESEARCH_PARSE', 'B站来源非空但缺少有效作品ID或公开作品链接，未生成占位链接。');
  return out;
}
function parse(source, response) {
  const text = response.text,
    warnings = [];
  let rows = [],
    sourceUpdatedAt = null,
    sourceRowCount = 0;
  switch (source.parser) {
    case 'likepolling-youtube': {
      const board = json(text);
      sourceUpdatedAt = date(board?.updated_at);
      if (board?.country !== 'US' || !sourceUpdatedAt || !Array.isArray(board.items))
        error('RESEARCH_PARSE', '备用榜的美国地区、更新时间或条目列表无法核实。');
      const responseTime = Date.parse(response.responseDate || '') || Date.now();
      if (Date.parse(sourceUpdatedAt) > responseTime + 5 * 60000)
        error('RESEARCH_PARSE', '备用榜的更新时间超出本次响应时间。');
      sourceRowCount = board.items.length;
      const ids = new Set(),
        ranks = new Set();
      for (const row of board.items) {
        if (
          !row ||
          typeof row.video_id !== 'string' ||
          !/^[\w-]{11}$/.test(row.video_id) ||
          !Number.isSafeInteger(row.rank) ||
          row.rank < 1 ||
          typeof row.title !== 'string' ||
          !clean(row.title) ||
          ids.has(row.video_id) ||
          ranks.has(row.rank)
        )
          continue;
        ids.add(row.video_id);
        ranks.add(row.rank);
        rows.push({
          id: row.video_id,
          title: row.title,
          rank: row.rank,
          author: row.channel_title,
          publishedAt: row.published_at,
          url: 'https://www.youtube.com/watch?v=' + row.video_id,
          metrics: Number.isSafeInteger(row.views) && row.views >= 0 ? { view: row.views } : {}
        });
      }
      rows.sort((a, b) => a.rank - b.rank);
      warnings.push(source.description);
      break;
    }
    case 'heiyan': {
      const section = text.match(
        /<h3\b[^>]*boxid=["']hotrank_home["'][^>]*>\s*热门榜\s*<\/h3>\s*<ol\b[^>]*>([\s\S]*?)<\/ol>/i
      )?.[1];
      if (!section) error('RESEARCH_PARSE', '黑岩首页没有可确认的热门榜分区。');
      for (const [, row] of section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const rank = row.match(/<em\b[^>]*class=["']num["'][^>]*>\s*(\d+)/i)?.[1];
        const book = row.match(
          /<a\b[^>]*href=["'](?:https:\/\/www\.heiyan\.com)?(\/book\/(\d+))["'][^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/i
        );
        if (!rank || !book) continue;
        const author = row.match(
          /<a\b[^>]*href=["'](?:https:\/\/www\.heiyan\.com)?\/people\/\d+["'][^>]*>\s*<em\b[^>]*>([\s\S]*?)<\/em>/i
        )?.[1];
        const category = row.match(
          /<a\b[^>]*href=["'](?:https:\/\/www\.heiyan\.com)?\/all\/[^"']+["'][^>]*>\s*<em\b[^>]*>([\s\S]*?)<\/em>/i
        )?.[1];
        rows.push({
          id: book[2],
          title: book[3],
          url: 'https://www.heiyan.com' + book[1],
          rank: Number(rank),
          author,
          category
        });
      }
      if (!rows.length) error('RESEARCH_PARSE', '黑岩热门榜没有可确认的书目。');
      warnings.push('原页仅展示该分区的部分名次，未公开热度数值。');
      break;
    }
    case 'jinjiang': {
      rows = parseMonthlyRanking(text);
      break;
    }
    case 'zongheng':
      error('RESEARCH_PARSE', '纵横新书榜使用官方分页接口核验，综合榜页未提供该口径的完整排行。');
      break;
    case 'qimao': {
      const blocks = [...text.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
      for (const b of blocks) {
        const block = b[1],
          m = block.match(
            /<a\b[^>]*href=["'](?:https:\/\/www\.qimao\.com)?(\/shuku\/(\d+)\/)["'][^>]*>([^<]+)<\/a>/i
          );
        if (!m || /^\d+$/.test(clean(m[3]))) continue;
        const rank = block.match(
          /class=["'][^"']*(?:rank-number|rank-num|num)[^"']*["'][^>]*>\s*(\d+)/i
        );
        if (!rank) continue;
        const heat = block.match(/class=["']rank-num["'][^>]*>([^<]+)</)?.[1],
          unit = block.match(/class=["']rank-unit["'][^>]*>([^<]+)</)?.[1] || '',
          updated = block.match(
            /class=["']s-book-update[^"']*["'][\s\S]*?<em[^>]*>(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/
          )?.[1];
        rows.push({
          id: m[2],
          title: clean(m[3]),
          url: 'https://www.qimao.com' + m[1],
          rank: Number(rank[1]),
          metrics: { 榜种: '大热榜', ...(heat ? { 热度: clean(heat + unit) } : {}) },
          author: clean(
            block.match(/href=["'][^"']*\/zuozhe\/[^"']*["'][^>]*>([\s\S]*?)<\/a>/)?.[1]
          ),
          excerpt: clean(
            block.match(/class=["']s-book-intro[^"']*["'][^>]*>([\s\S]*?)<\/span>/)?.[1]
          ),
          updatedAt: updated ? updated.replace(' ', 'T') + '+08:00' : null
        });
      }
      if (!rows.length) error('RESEARCH_PARSE', '七猫榜页未取得带明确名次的书目，请打开原站查看。');
      break;
    }
    case 'qidian-mobile': {
      if (!/月票/.test(text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''))
        error('RESEARCH_PARSE', '起点移动页不是月票榜，未混入其他榜单。');
      const seen = new Set();
      for (const m of text.matchAll(
        /<a\b[^>]*href=["'](?:https?:)?\/\/m\.qidian\.com\/book\/(\d+)\/?["'][^>]*>([\s\S]*?)<\/a>/gi
      )) {
        const block = m[2],
          title = block.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1],
          rank = block.match(/title=["']月票榜第(\d+)位["']/)?.[1],
          votes = block.match(/>\s*([\d,]+(?:\.\d+)?\s*[万亿]?)\s*月票\s*</)?.[1];
        if (!title || !rank || seen.has(m[1])) continue;
        seen.add(m[1]);
        rows.push({
          id: m[1],
          title: clean(title),
          url: 'https://m.qidian.com/book/' + m[1] + '/',
          rank: Number(rank),
          metrics: { 榜种: '月票榜', ...(votes ? { 月票: clean(votes) } : {}) },
          excerpt: clean(
            block.match(/<p[^>]*class=["'][^"']*bookDesc[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1]
          ),
          author: clean(
            (
              block.match(/<p[^>]*class=["'][^"']*subTitle[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] ||
              ''
            ).split('<em')[0]
          )
        });
      }
      if (!rows.length)
        error(
          'RESEARCH_LOGIN_REQUIRED',
          '起点移动月票榜未返回可确认的书目，请在平台窗口完成验证。'
        );
      warnings.push('电脑榜页受限，使用起点官方移动端同一月票榜；没有混用其他榜种。');
      break;
    }
    case 'qidian-weekly': {
      const weekly=require('./qidian-weekly.cjs');
      if(response.url!==weekly.OFFICIAL) error('RESEARCH_PARSE','起点周推荐榜来源不同。');
      rows.push(...weekly.officialRows(text,1,new Date().toISOString()));
      if(!rows.length) error('RESEARCH_PARSE','本次未取得起点周推荐表格。');
      break;
    }
    case 'qidian': {
      const blocks = [...text.matchAll(/<li\b[^>]*data-rid=["'](\d+)["'][^>]*>([\s\S]*?)<\/li>/gi)];
      for (const b of blocks) {
        const m = b[2].match(
          /<h2[^>]*>[\s\S]*?<a\b[^>]*href=["'](?:https?:)?\/\/book\.qidian\.com\/info\/(\d+)\/?["'][^>]*>([\s\S]*?)<\/a>/i
        );
        if (m)
          rows.push({
            id: m[1],
            title: clean(m[2]),
            url: 'https://book.qidian.com/info/' + m[1] + '/',
            rank: Number(b[1]),
            metrics: { 榜种: '月票榜' }
          });
      }
      if (!rows.length)
        error(
          'RESEARCH_LOGIN_REQUIRED',
          '起点榜单需要浏览器验证或页面结构已变化，请打开官方榜页。'
        );
      break;
    }
    case 'uapi': {
      const d = json(text);
      if (d.type !== source.platform || !Array.isArray(d.list))
        error(
          'RESEARCH_PARSE',
          '第三方聚合源返回的平台或列表结构与所选来源不一致，未把错误结果当榜单。'
        );
      sourceRowCount = d.list.length;
      if (
        d.update_time !== undefined &&
        (typeof d.update_time !== 'string' || !date(d.update_time))
      )
        error('RESEARCH_PARSE', '第三方聚合源的更新时间格式无效。');
      sourceUpdatedAt = date(d.update_time);
      rows = d.list.flatMap((r) => {
        if (!r || typeof r !== 'object') return [];
        const metrics = {};
        if (typeof r.hot_value === 'string') metrics.hot_value = r.hot_value;
        else if (typeof r.hot_value === 'number' && Number.isFinite(r.hot_value))
          metrics.hot_value = String(r.hot_value);
        for (const k of ['label', 'sentence_id', 'video_count', 'view_count'])
          if (['string', 'number', 'boolean'].includes(typeof r.extra?.[k]))
            metrics[k] = r.extra[k];
        if (['string', 'number'].includes(typeof r.extra?.hot_value))
          metrics.source_hot_value = r.extra.hot_value;
        return [
          {
            title: r.title,
            url: r.url,
            rank: Number.isInteger(r.index) && r.index > 0 ? r.index : null,
            metrics,
            excerpt: typeof r.extra?.desc === 'string' ? r.extra.desc : ''
          }
        ];
      });
      warnings.push(
        '这是UApi第三方聚合榜单，sourceUpdatedAt为聚合源更新时间；本机采集时间不等于原平台更新时间，未核全文或热点真实性。',
        '仅使用免Key基础榜单，不调用历史检索或其他Pro参数；公共服务可能限流、变更或停止。'
      );
      if (!sourceUpdatedAt) warnings.push('聚合源没有提供可用更新时间，不能声称是当前实时热榜。');
      else {
        const now = Date.parse(response.responseDate || '') || Date.now();
        if (now - Date.parse(sourceUpdatedAt) > 24 * 3600000)
          warnings.push('聚合源更新时间已超过24小时；这是旧榜资料，不能当当前新热点。');
        if (Date.parse(sourceUpdatedAt) - now > 5 * 60000)
          warnings.push('聚合源更新时间晚于本次响应时间，源时钟可能异常，时效待核。');
      }
      break;
    }
    case 'page': {
      const p = extractPage(
        Buffer.from(text, 'utf-8'),
        /^text\/plain/i.test(response.contentType || '')
          ? 'text/plain;charset=utf-8'
          : 'text/html;charset=utf-8'
      );
      if (p.requiresInteraction || p.text.length < 80)
        error('RESEARCH_LOGIN_REQUIRED', '公开网页未取得足够正文，可能需要登录、验证或脚本渲染。');
      rows = [
        {
          title: p.title || new URL(response.url || source.url).hostname,
          url: response.url || source.url,
          excerpt: p.text,
          metrics: {}
        }
      ];
      warnings.push('仅取得这次HTTP网页正文的摘要，未核文章真实性、完整性或账号历史作品。');
      break;
    }
    case 'dailyhot': {
      const d = json(text);
      if (!Array.isArray(d.data))
        error('RESEARCH_PARSE', '第三方聚合接口结构不符，未把失败当空榜。');
      sourceRowCount = d.data.length;
      rows = d.data.map((r, i) => ({
        id: String(r.id || hash(r.url || r.title)),
        title: r.title,
        url: r.url || r.mobileUrl,
        rank: i + 1,
        metrics: { hot: r.hot },
        publishedAt: r.timestamp,
        author: r.author,
        excerpt: r.desc
      }));
      sourceUpdatedAt = date(d.updateTime);
      warnings.push('这是第三方公共镜像，榜单源数据可能已缓存；它不是平台官方保证的实时结果。');
      break;
    }
    case 'toutiao-hot': {
      const data = json(text).data;
      if (!Array.isArray(data)) error('RESEARCH_PARSE', '头条公开榜单结构改变。');
      sourceRowCount = data.length;
      rows = data.map((row, index) => {
        const id = /\/trending\/(\d+)/.exec(row.Url || '')?.[1];
        return {
          id,
          title: row.Title,
          url: id ? `https://www.toutiao.com/trending/${id}/` : null,
          rank: index + 1,
          metrics: { hot: row.HotValue },
          excerpt: row.Abstract || ''
        };
      });
      warnings.push('当前读取今日头条官方公开榜页。');
      break;
    }
    case 'baidu': {
      const m = text.match(/<!--s-data:([\s\S]*?)-->/);
      if (!m) error('RESEARCH_PARSE', '百度榜单正文缺少来源数据，未把空白或拦截页当榜单。');
      const d = json(m[1]);
      let a = (d.data?.cards || d.cards)?.[0]?.content;
      if (Array.isArray(a?.[0]?.content)) a = a[0].content;
      if (!Array.isArray(a)) error('RESEARCH_PARSE', '百度榜单结构改变。');
      sourceRowCount = a.length;
      rows = a
        .filter((r) => !r.isTop)
        .map((r, i) => ({
          id:
            r.index !== undefined
              ? hash((r.word || r.title) + '|' + (r.rawUrl || r.url || ''))
              : null,
          title: r.word || r.title,
          url:
            r.rawUrl ||
            r.url ||
            'https://www.baidu.com/s?wd=' + encodeURIComponent(r.query || r.word || r.title),
          rank:
            source.kind === 'media' && Number.isInteger(r.index) && r.index >= 0
              ? r.index + 1
              : i + 1,
          metrics: { hotScore: r.hotScore, hotTag: r.hotTag },
          author: r.show,
          excerpt: r.desc
        }));
      warnings.push(
        source.kind === 'novel'
          ? '这是百度小说搜索热度，不能视作平台阅读量、销量或收入排名。'
          : '原站热度按原值保留，不能与其他平台直接相加。'
      );
      break;
    }
    case 'fanqie': {
      const d = assignedObject(text, 'window.__INITIAL_STATE__=');
      if (!Array.isArray(d.rank?.book_list)) error('RESEARCH_PARSE', '番茄公开榜未返回书目。');
      const categories = Object.values(d.rank.rankCategoryTypeList || {})
        .filter(Array.isArray)
        .flat();
      const categoryName = (r) => {
        const matches = categories.filter(
          (entry) => entry && String(entry.id) === String(r.curent_category_id)
        );
        const names = [...new Set(matches.map((entry) => clean(entry.name, 100)).filter(Boolean))];
        return names.length === 1 ? names[0] : '';
      };
      sourceRowCount = d.rank.book_list.length;
      rows = d.rank.book_list
        .map((r, i) =>
          r && positiveId(r.bookId)
            ? {
                id: positiveId(r.bookId),
                title: r.bookName,
                url: 'https://fanqienovel.com/page/' + r.bookId,
                rank: Number(r.currentPos) || i + 1,
                metrics: {
                  read_count: r.read_count,
                  // The public rank page uses read_count; readCount can be a zero placeholder.
                  readCount:
                    r.read_count !== undefined &&
                    r.read_count !== null &&
                    String(r.read_count).trim() !== ''
                      ? r.read_count
                      : r.readCount,
                  wordNumber: r.wordNumber,
                  rankPosDiff: r.rankPosDiff
                },
                author: r.author,
                category: categoryName(r),
                excerpt: r.abstract,
                publishedAt: null,
                encodingWarning: /[\uE000-\uF8FF]/.test(
                  (r.bookName || '') + (r.author || '') + (r.abstract || '')
                )
              }
            : null
        )
        .filter(Boolean);
      const names = [...new Set(rows.map((row) => row.category).filter(Boolean))];
      const label = names.length === 1 ? names[0] + '分榜' : '当前公开分榜';
      const page = Number(d.rank.defaultPage);
      const total = Number(d.rank.total_num);
      warnings.push(
        '番茄' +
          label +
          '：本次仅取得' +
          (Number.isInteger(page) && page > 0 ? '第' + page + '页的' : '') +
          sourceRowCount +
          '条' +
          (Number.isInteger(total) && total >= sourceRowCount && total > 0
            ? '（来源标示该分榜共' + total + '条）'
            : '') +
          '；不是全站总榜，也未覆盖全部分类和后续页。'
      );
      warnings.push(
        '榜单只含作品卡片，未阅读小说全文。原站有字形混淆时保留原文并标记，不推测解码结果。'
      );
      break;
    }
    case 'bilibili-hot':
    case 'bilibili-search': {
      const d = json(text);
      if (d.code !== 0)
        error(
          [-101, -352, -412, -799].includes(d.code)
            ? 'RESEARCH_LOGIN_REQUIRED'
            : 'RESEARCH_SOURCE_ERROR',
          'B站返回 ' + d.code + '：' + clean(d.message, 180)
        );
      const list =
        source.parser === 'bilibili-hot'
          ? d.data?.list
          : d.data?.result?.find((g) => g.result_type === 'video')?.data;
      if (!Array.isArray(list)) error('RESEARCH_PARSE', 'B站公开结果缺少作品列表。');
      sourceRowCount = list.length;
      rows = biliRows(list, { ranked: source.parser === 'bilibili-hot' });
      if (source.parser === 'bilibili-search')
        warnings.push('关键词搜索仅覆盖本次公开结果页，不代表全站完整检索或账号完整作品。');
      break;
    }
    case 'weibo': {
      const d = json(text);
      if (!Array.isArray(d.data?.realtime))
        error('RESEARCH_LOGIN_REQUIRED', '微博匿名热搜不可读，未读取Cookie。');
      sourceRowCount = d.data.realtime.length;
      rows = d.data.realtime.map((r, i) => ({
        id: String(r.mid || hash(r.word || r.word_scheme)),
        title: r.word || r.word_scheme,
        url: 'https://s.weibo.com/weibo?q=' + encodeURIComponent(r.word || r.word_scheme),
        rank: i + 1,
        publishedAt: r.onboard_time,
        timestampLabel: '上榜时间',
        metrics: { num: r.num, raw_hot: r.raw_hot }
      }));
      break;
    }
    case 'douyin': {
      const d = json(text);
      if (!Array.isArray(d.data?.word_list))
        error('RESEARCH_LOGIN_REQUIRED', '抖音匿名热点不可读或需要验证，未读取Cookie。');
      const board = require('./douyin-hot.cjs').parseBoard(d);
      rows = board.items;
      sourceUpdatedAt = board.sourceUpdatedAt;
      sourceRowCount = board.sourceRowCount;
      break;
    }
    case 'rss': {
      const blocks = [
        ...text.matchAll(/<(?:item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/(?:item|entry)>/gi)
      ].slice(0, 200);
      if (!/<(?:rss|feed|rdf:RDF)\b/i.test(text))
        error('RESEARCH_PARSE', '该URL不是可读RSS/Atom订阅。');
      const field = (s, n) =>
        s.match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + n + '>', 'i'))?.[1] || '';
      sourceRowCount = blocks.length;
      rows = blocks.map((m, i) => {
        const s = m[1],
          url =
            field(s, 'link') ||
            s.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1] ||
            field(s, 'guid');
        return {
          id: clean(field(s, 'guid') || field(s, 'id')) || null,
          title: field(s, 'title'),
          url,
          rank: null,
          publishedAt: field(s, 'pubDate') || field(s, 'published') || field(s, 'updated'),
          author: field(s, 'dc:creator') || field(s, 'author'),
          excerpt: field(s, 'description') || field(s, 'summary'),
          metrics: {}
        };
      });
      const header = text.split(/<(?:item|entry)(?:\s|>)/i)[0];
      sourceUpdatedAt = date(field(header, 'lastBuildDate') || field(header, 'updated'));
      warnings.push('RSS/Atom覆盖当前订阅窗口，旧作品可能已移出源；移出不等于作者删除。');
      break;
    }
    default:
      error('RESEARCH_UNSUPPORTED', '该来源不支持匿名自动采集，请导入可公开读取或已获授权的材料。');
  }
  const items = normalize(rows, response.url || source.url);
  if (sourceRowCount && !items.length)
    error('RESEARCH_PARSE', '来源列表非空但没有可用标题、有效ID或公开链接，未把结构错误当空榜。');
  if (sourceRowCount > items.length)
    warnings.push(
      '来源有' +
        (sourceRowCount - items.length) +
        '条缺少有效字段的记录，已跳过，未补造作品链接或排名。'
    );
  return { items, warnings, sourceUpdatedAt };
}
module.exports = {
  SOURCES,
  parse,
  normalize,
  item,
  clean,
  date,
  json,
  biliRows,
  assignedObject,
  hash
};
