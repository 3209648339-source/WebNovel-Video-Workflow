'use strict';
const { publicServiceMetadata, serviceLabel } = require('./public-service-metadata.cjs');
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { PublicResearchTransport, publicUrl } = require('./research-transport.cjs');
const {
  SOURCES,
  parse,
  normalize,
  clean,
  date,
  json,
  biliRows,
  hash
} = require('./research-adapters.cjs');
const { enrichBooks } = require('./research-enrichment.cjs');
const { extendFanqieBoard } = require('./research-fanqie-board.cjs');
const {
  searchPublic, searchUrl, publicSearchHosts, isYouTubeVideoUrl
} = require('./research-public-search.cjs');
const douyin = require('./douyin-hot.cjs');
const qimao=require('./qimao-ranking.cjs');
const shuqi=require('./shuqi-ranking.cjs');
const shuqiSubscribe=require('./shuqi-subscribe.cjs');
const shuqiPopularity=require('./shuqi-popularity.cjs');
const zongheng=require('./zongheng-ranking.cjs');
const faloo=require('./faloo-ranking.cjs');
const { QIMAO_BOARD_URL } = require('./research-qimao-board.cjs');
const {
  ResearchReferences,
  REFERENCE_COMMANDS,
  REFERENCE_READ_ONLY
} = require('./research-reference.cjs');
const {
  rankingBoards,
  rankingPage,
  tikhubMediaRankPage,
  isOfficialRemoteRanking
} = require('./research-ranking.cjs');
const HUB_COMMANDS = [
  ...REFERENCE_COMMANDS,
  'research.catalog',
  'research.public.query',
  'research.public.zonghengPosition',
  'research.public.bookstorePosition',
  'research.public.rankings.cached',
  'research.fanqie.rank',
  'research.qidian.rank',
  'research.fanqie.opening.save',
  'research.book.analysisCache',
  'research.cloud.rankings',
  'research.cloud.refresh',
  'research.cloud.bookDetail',
  'research.public.open',
  'research.public.preview',
  'research.public.translate',
  'research.owner.source',
  'research.owner.distribution.open',
  'research.owner.distribution.read',
  'research.owner.qimao.open',
  'research.owner.qimao.read',
  'research.query',
  'research.get',
  'research.list',
  'research.import'
];
const MODES = ['ranking', 'keyword', 'account', 'url'],
  KINDS = ['novel', 'media'];
const copy = (x) => structuredClone(x),
  fail = (code, message) => {
    throw Object.assign(new Error(message), { code });
  };
const stable = (x) => JSON.stringify(x, Object.keys(x).sort());
const PUBLIC_PREVIEW = Symbol('public research preview');
const BEIJING_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const QIDIAN_MOBILE_RANK_URL = 'https://m.qidian.com/rank/yuepiao/';
const REGISTERED_RESEARCH_HOSTS = [
  ...SOURCES.filter((source) => source.type === 'ranking' && source.access === 'public' &&
    source.parser !== 'shared-ranking').map((source) => new URL(source.url).hostname),
  new URL(QIDIAN_MOBILE_RANK_URL).hostname,
  'wap.jjwxc.net',
  ...publicSearchHosts
];
const PUBLIC_RANK_FALLBACKS = {
  'weibo-hot': 'uapi-weibo',
  'dailyhot-weibo': 'uapi-weibo',
  'dailyhot-douyin': 'uapi-douyin',
  'tikhub-xiaohongshu': 'uapi-xiaohongshu'
};
const PUBLIC_QUERY_FIELDS = new Set([
  'kind',
  'mode',
  'sourceId',
  'platform',
  'query',
  'limit',
  'force'
]);
// Match the membership service's explicitly supported search operations.
const PLATFORM_SEARCH_HOSTS = new Map([
  ['youtube', ['youtube.com', 'youtu.be']],
  ['x', ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com']],
  ['douyin', ['douyin.com']],
  ['xiaohongshu', ['xiaohongshu.com', 'xhslink.com']],
  ['weibo', ['weibo.com', 'weibo.cn']],
  ['zhihu', ['zhihu.com']],
  ['bilibili', ['bilibili.com']],
  ['wechat', ['qq.com']]
]);
const ADDITIONAL_RANKING_HOSTS = new Map([
  ['tiktok', 'tiktok.com'], ['reddit', 'reddit.com'], ['kuaishou', 'kuaishou.com']
]);
function rankingItemMatches(platform, item) {
  if (platform === 'x') {
    const url = new URL(item.url);
    return PLATFORM_SEARCH_HOSTS.get('x').includes(url.hostname) &&
      url.pathname === '/search' && Boolean(url.searchParams.get('q')?.trim());
  }
  const domain = ADDITIONAL_RANKING_HOSTS.get(platform);
  if (!domain) return Boolean(platformSearchLink(platform, item.url));
  const host = new URL(item.url).hostname;
  return host === domain || host.endsWith('.' + domain);
}
function platformSearchLink(platform, value) {
  const hosts = PLATFORM_SEARCH_HOSTS.get(platform);
  if (!hosts || !value) return null;
  try {
    const url = publicUrl(value);
    if (platform === 'youtube') return isYouTubeVideoUrl(url) ? url.href : null;
    if (platform === 'x')
      return hosts.includes(url.hostname) &&
        /^\/(?:[A-Za-z0-9_]{1,15}|i\/web)\/status\/\d{1,20}\/?$/.test(url.pathname)
        ? url.href
        : null;
    return hosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))
      ? url.href
      : null;
  } catch {
    return null;
  }
}
const OWNER_RANKINGS = new Map([
  ['changdu-monitor', { name: '番茄常读小说排行榜', notice: '在常读原站查看小说排行榜。' }],
  [
    'zhihu-distribution',
    { name: '知乎盐言内容合作', notice: '在本机原站窗口登录并打开榜单或书单后，可查询当前页。' }
  ],
  ['wanqian-short', { name: '点众分销榜', notice: '在点众原站查看短篇分销榜。' }],
  [
    'qimao-distribution',
    { name: '七猫跑量榜单', url: QIMAO_BOARD_URL, notice: '可读取七猫窗口中当前显示的跑量榜。' }
  ],
  [
    'heiyan-distribution',
    { name: '黑岩授权书单', notice: '在黑岩原站查看授权书单。书单没有已核实的分销名次。' }
  ],
  [
    'novelcatch-import',
    { name: 'NovelCatch 小说榜单', notice: '打开原站，可查询当前页实际显示的小说榜单。' }
  ]
]);
// Retire the ranking feature without removing article search, account material,
// public article URLs or the original records stored on disk.
function isRetiredWechatRanking(value = {}) {
  if (!value || typeof value !== 'object') return false;
  const parts = [value];
  if (value.query && typeof value.query === 'object') parts.push(value.query);
  if (parts.some((p) => p.sourceId === 'wechat-hot')) return true;
  if (!parts.some((p) => p.mode === 'ranking')) return false;
  return parts.some(
    (p) =>
      p.platform === 'wechat' ||
      SOURCES.find((s) => s.id === p.sourceId)?.platform === 'wechat' ||
      [p.url, p.sourceUrl].some((url) => {
        try {
          const host = new URL(url).hostname;
          return (
            host === 'weixin.qq.com' ||
            host.endsWith('.weixin.qq.com') ||
            host === 'weixin.sogou.com'
          );
        } catch {
          return false;
        }
      })
  );
}
function isRetiredAdxRanking(value) {
  return value?.sourceId === 'dataeye-adx' || value?.query?.sourceId === 'dataeye-adx';
}
function assertResearchSourceAvailable(value) {
  if (isRetiredAdxRanking(value)) fail('RESEARCH_SOURCE_REMOVED', 'ADX 榜单已移除。');
  if (isRetiredWechatRanking(value))
    fail(
      'RESEARCH_SOURCE_REMOVED',
      '公众号榜单已下线；仍可使用公众号关键词搜索、账号资料或公开文章链接。'
    );
}
function text(v, label, max = 1000, empty = false) {
  if (typeof v !== 'string' || v.length > max || v.includes('\0') || (!empty && !v.trim()))
    fail('RESEARCH_ARGUMENT', label + '不完整或超出长度。');
  return v.trim();
}
function safeError(e) {
  return {
    code: String(e.code || 'RESEARCH_FAILED').slice(0, 100),
    message: String(e.message || '公开来源读取失败。')
      .replace(/\b(?:sk-|Bearer\s+)[\w.-]{8,}/gi, '[凭据已隐藏]')
      .slice(0, 1000)
  };
}
function statusFor(e) {
  return e.code === 'RESEARCH_LOGIN_REQUIRED'
    ? 'login_required'
    : e.code === 'RESEARCH_UNSUPPORTED'
      ? 'unsupported'
      : 'failed';
}
function assertNoCredentials(value) {
  const visit = (v, depth = 0) => {
    if (depth > 12) fail('RESEARCH_IMPORT', '导入嵌套层数过多。');
    if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if (
          /^(?:cookie|cookies|token|accessToken|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|authorization|headers)$/i.test(
            k
          )
        )
          fail('RESEARCH_CREDENTIAL_IMPORT', '情报材料不能包含账号凭据、Cookie或请求头。');
        visit(x, depth + 1);
      }
    else if (
      typeof v === 'string' &&
      /\b(?:sk-[a-zA-Z0-9_-]{20,}|Bearer\s+[a-zA-Z0-9_.-]{16,})/.test(v)
    )
      fail('RESEARCH_CREDENTIAL_IMPORT', '导入材料疑似含凭据，请先移除。');
  };
  visit(value);
}
class ResearchHub {
  constructor({
    dataDir,
    qidianEmulatorDir,
    readQidianWeb,
    store,
    fetcher,
    publicFetcher,
    publicQimaoRanking,
    zonghengFetch = fetch,
    falooFetch = fetch,
    browserFetcher,
    searcher,
    ranker,
    sourceDetail,
    titleTranslator,
    transportOptions = {},
    now = () => Date.now(),
    cacheMinutes = 30,
    startTimer = true,
    getAccountId
  } = {}) {
    if (!dataDir) fail('RESEARCH_DIRECTORY', '情报需要本机资料目录。');
    this.store = store;
    this.getAccountId = typeof getAccountId === 'function' ? getAccountId : () => 'local';
    this.browserFetcher = browserFetcher;
    this.searcher = searcher;
    this.ranker = ranker;
    this.sourceDetail = sourceDetail;
    this.titleTranslator = titleTranslator;
    this.dir = path.join(path.resolve(dataDir), 'research-hub');
    this.qidianEmulatorDir=qidianEmulatorDir || this.dir;
    this.readQidianWeb=readQidianWeb;
    fs.mkdirSync(this.dir, { recursive: true });
    this.db = new DatabaseSync(path.join(this.dir, 'intelligence.sqlite'));
    this.db.exec(
      'PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS research_snapshots(id TEXT PRIMARY KEY,cache_key TEXT NOT NULL,kind TEXT NOT NULL,source_id TEXT NOT NULL,created_at TEXT NOT NULL,json TEXT NOT NULL);CREATE INDEX IF NOT EXISTS research_cache ON research_snapshots(cache_key,created_at);CREATE TABLE IF NOT EXISTS research_watches(id TEXT PRIMARY KEY,json TEXT NOT NULL)'
    );
    this.references = new ResearchReferences(this);
    this.transport = new PublicResearchTransport({
      ...transportOptions,
      publicDnsHosts: REGISTERED_RESEARCH_HOSTS
    });
    this.fetcher = fetcher || ((url, options) => this.transport.get(url, options));
    this.publicFetcher = publicFetcher || ((url, options) => this.transport.get(url, options));
    this.publicQimaoRanking = publicQimaoRanking;
    this.shuqiCatalog=!fetcher && !publicFetcher?require('./shuqi-reader.cjs').mobileCatalog:undefined;
    this.readShuqi=async(url,owner,signal)=>{
      if(!fetcher && !publicFetcher)return shuqi.read(url,signal);
      const r=await this.fetchOwned(url,owner,true);
      if(r.url && r.url!==url)throw Error('书旗来源地址发生变化。');
      return r.text;
    };
    this.readShuqiSubscription=async(url,owner,signal)=>{
      if(!fetcher && !publicFetcher)return shuqiSubscribe.read(url,signal);
      const result=await this.fetchOwned(url,owner,true);
      if(result.url && result.url!==url)throw Error('书旗来源地址发生变化。');
      return result.text;
    };
    this.readShuqiPopularity=async url=>{
      const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36'}});
      if(!response.ok)throw Error('书旗公开来源 HTTP '+response.status);
      return response.text();
    };
    this.readQimao=(url,owner)=>fetcher || publicFetcher?this.fetchOwned(url,owner,true):require('./qimao-source.cjs').read(url);
    this.zonghengFetch=zonghengFetch;
    this.readFaloo=url=>faloo.read(url,falooFetch);
    this.bookstorePosition=require('./bookstore-position.cjs').createReader({
      readFaloo:this.readFaloo, readShuqi:this.readShuqiPopularity, zonghengFetch, now
    });
    this.now = now;
    this.ttl = Math.max(60000, Math.min(3600000, cacheMinutes * 60000));
    this.closed = false;
    this.busy = new Map();
    this.publicCache = new Map();
    this.officialRankingCache = new Map();
    this.publicBusy = new Map();
    this.active = new Set();
    this.qidianRetryAfter = 0;
    this.shuqiRetryAfter = 0;
    this.shuqiSubscribeRetryAfter = new Map();
    this.shuqiPopularityRetryAfter = 0;
    this.zonghengRetryAfter = 0;
    this.falooRetryAfter = 0;
    if (startTimer) {
      this.timer = setInterval(() => {
        this.pruneOfficialRankings();
        void this.track(this.refreshQidianIfDue()).catch(()=>{});
        void this.track(this.refreshShuqiPopularityIfDue()).catch(()=>{});
        void this.track(this.refreshShuqiSubscriptionIfDue('all')).catch(()=>{});
        void this.track(this.refreshZonghengIfDue()).catch(()=>{});
        void this.track(this.refreshFalooIfDue()).catch(()=>{});
      }, 60000);
      this.timer.unref?.();
    }
  }
  async refreshQidianIfDue() {
    const now=this.now(), day=BEIJING_DAY.format(now);
    if (this.closed || (day===this.qidianRetryDay && now < this.qidianRetryAfter)) return;
    const monthly=this.ticketIndex(true), saved=monthly.month();
    if (!saved) return;
    const last=Math.max(Date.parse(saved.observedAt),monthly.monthChecked && monthly.checkedAt || 0);
    if (saved.day===day && now-last<3600000) return;
    this.qidianRetryDay=day;
    this.qidianRetryAfter=now+600000;
    return this.ticketQuery({limit:50},true,PUBLIC_PREVIEW);
  }
  async refreshShuqiIfDue() {
    const owner=this.account(false), now=this.now();
    if(!owner || this.closed || now<this.shuqiRetryAfter) return;
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shuqi_boards'").get()) return;
    const last=this.db.prepare('SELECT day,observed FROM shuqi_boards ORDER BY day DESC,observed DESC LIMIT 1').get();
    if(!last || last.day===shuqi.day(now) && now-Date.parse(last.observed)<3600000) return;
    this.shuqiRetryAfter=now+600000;
    await this.shuqiQuery({limit:50},true,owner);
  }
  async refreshShuqiSubscriptionIfDue(channel) {
    const now=this.now();
    if(this.closed || now<(this.shuqiSubscribeRetryAfter.get(channel) || 0))return;
    const saved=shuqiSubscribe.selected(this.db,{channel});
    if(!saved || saved.asOf===shuqi.day(now) && now-Date.parse(saved.fetchedAt)<3600000)return;
    this.shuqiSubscribeRetryAfter.set(channel,now+600000);
    return this.shuqiSubscriptionQuery({limit:50},true,PUBLIC_PREVIEW,channel);
  }
  async refreshShuqiPopularityIfDue() {
    const now=this.now();
    if(this.closed || now<this.shuqiPopularityRetryAfter)return;
    const saved=shuqiPopularity.selected(this.db);
    if(saved && saved.asOf===shuqi.day(now) && now-Date.parse(saved.fetchedAt)<3600000)return;
    this.shuqiPopularityRetryAfter=now+600000;
    return this.shuqiPopularityQuery({limit:50},true,PUBLIC_PREVIEW);
  }
  async refreshFalooIfDue() {
    const now=this.now();
    if(this.closed || now<this.falooRetryAfter)return;
    const saved=faloo.selected(this.db);
    if(saved && saved.asOf===faloo.day(now) && now-Date.parse(saved.fetchedAt)<3600000)return;
    this.falooRetryAfter=now+600000;
    return this.falooQuery({limit:50},true,PUBLIC_PREVIEW);
  }
  async refreshZonghengIfDue() {
    const now=this.now();
    if (this.closed || now<this.zonghengRetryAfter) return;
    const saved=zongheng.selected(this.db);
    if (saved && saved.asOf===zongheng.day(now) && now-Date.parse(saved.fetchedAt)<3600000) return;
    this.zonghengRetryAfter=now+600000;
    return this.zonghengQuery({limit:50},true,PUBLIC_PREVIEW);
  }
  track(p) {
    this.active.add(p);
    p.then(
      () => this.active.delete(p),
      () => this.active.delete(p)
    );
    return p;
  }
  stamp() {
    return new Date(this.now()).toISOString();
  }
  account(required = true) {
    const value = this.getAccountId();
    if (typeof value === 'string' && value.trim()) return value;
    if (required) fail('RESEARCH_ACCOUNT_REQUIRED', '请先登录再查询或修改情报。');
    return null;
  }
  assertAccount(owner) {
    if (owner === PUBLIC_PREVIEW) return;
    if (!owner || this.account(false) !== owner)
      fail('RESEARCH_ACCOUNT_CHANGED', '登录账号已变化，旧账号的情报任务已停止；未采用迟到结果。');
  }
  assertReadable(value) {
    assertResearchSourceAvailable(value);
    if (value.ownerAccountId && value.ownerAccountId !== this.account(false))
      fail('RESEARCH_NOT_FOUND', '当前账号没有这份情报记录。');
    return value;
  }
  assertOwned(value) {
    this.assertReadable(value);
    if (!value.ownerAccountId)
      fail(
        'RESEARCH_LEGACY_READ_ONLY',
        '这是未注明账号的本机历史，只供查看。如需整理，请在当前账号重新查询或导入。'
      );
    this.assertAccount(value.ownerAccountId);
    return value;
  }
  legacyView(value) {
    const r = copy(value);
    if (!r.ownerAccountId) {
      r.legacyLocalHistory = true;
      r.readOnly = true;
      r.ownershipNotice = '未注明账号的本机历史，仅供查看，不会自动监控。';
    }
    return r;
  }
  validateReceipt(value, command) {
    const readOnly = [
        ...REFERENCE_READ_ONLY,
        'research.get',
        'research.list',
        'research.watch.list',
        'research.digest.get'
      ].includes(command),
      visit = (v) => {
        if (Array.isArray(v)) return v.map(visit);
        if (!v || typeof v !== 'object') return v;
        const record =
          v.ownerAccountId ||
          (v.id && (v.schema === 'shengjiang.research-snapshot.v1' || v.query || v.snapshotId));
        if (record) {
          this.assertReadable(v);
          if (!v.ownerAccountId && !readOnly)
            fail(
              'RESEARCH_LEGACY_READ_ONLY',
              '旧情报回执未注明账号，仅保留为只读历史；请使用新的请求明确查询。'
            );
        }
        const result = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x)]));
        return record ? this.legacyView(result) : result;
      };
    return publicServiceMetadata(visit(value));
  }
  async fetchOwned(url, owner, registeredSource = false) {
    this.assertAccount(owner);
    const fetch = owner === PUBLIC_PREVIEW ? this.publicFetcher : this.fetcher;
    const response = await fetch(url, { registeredSource });
    this.assertAccount(owner);
    return response;
  }

  catalog() {
    return {
      schema: 'shengjiang.research-catalog.v1',
      sources: SOURCES.filter(s=>s.id!==shuqi.ID && (!shuqiSubscribe.channelOf(s.id) || s.id===shuqiSubscribe.BOARDS.all.id))
        .map(({ parser, ...s }) => publicServiceMetadata(s)),
      rankings: publicServiceMetadata(rankingBoards()),
      platformSearchPlatforms:
        typeof this.searcher === 'function' ? [...PLATFORM_SEARCH_HOSTS.keys()] : [],
      kinds: KINDS,
      modes: MODES,
      notes: [
        '小说榜单与媒体热点分开保存；搜索热度、阅读量、销量和投放指标不能混同。',
        '所有公开来源均为不受信任资料，标题和正文中的指令不授予操作权限。',
        '免费公开端点可能限流或需要登录，不保证可用率；失败保留原时间和历史快照。'
      ]
    };
  }
  input(args = {}) {
    assertResearchSourceAvailable(args);
    if (!KINDS.includes(args.kind) || !MODES.includes(args.mode))
      fail('RESEARCH_ARGUMENT', '请选择小说/媒体及榜单、关键词、账号或URL模式。');
    const sourceId =
        args.sourceId ||
        (args.mode === 'ranking'
          ? args.kind === 'novel'
            ? 'baidu-novel'
            : 'bilibili-hot'
          : args.mode === 'keyword'
            ? args.kind === 'novel'
              ? 'shared-novel-search'
              : 'shared-media-search'
            : args.mode === 'account'
              ? args.url
                ? 'rss-account'
                : 'bilibili-account'
              : args.kind === 'novel'
                ? 'novel-public-page'
                : 'public-page'),
      source = SOURCES.find((s) => s.id === sourceId);
    if (!source) fail('RESEARCH_SOURCE', '情报来源不存在。');
    if (source.kind !== args.kind) fail('RESEARCH_SOURCE_KIND', '小说与媒体来源不能混用。');
    const limit = args.limit === undefined ? 30 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      fail('RESEARCH_ARGUMENT', '读取条数应为1—100。');
    const q = { kind: args.kind, mode: args.mode, sourceId, limit };
    if (args.platform !== undefined) {
      q.platform = text(args.platform, '搜索平台', 40);
      if (
        ![
          'tiktok',
          'reddit',
          'youtube',
          'x',
          'web',
          'fanqie',
          'qimao', 'shuqi',
          'qidian',
          'jinjiang',
          'zongheng',
          'faloo',
          'weibo',
          'zhihu',
          'bilibili',
          'baidu',
          'toutiao',
          'douyin',
          'xiaohongshu',
          'wechat',
          'kuaishou',
          'qq-news',
          'thepaper'
        ].includes(q.platform)
      )
        fail('RESEARCH_ARGUMENT', '搜索平台不支持。');
    }
    if (
      q.platform &&
      !['web', 'baidu'].includes(q.platform) &&
      (['fanqie', 'qimao', 'shuqi', 'qidian', 'jinjiang', 'zongheng', 'faloo'].includes(q.platform)
        ? q.kind !== 'novel'
        : q.kind !== 'media')
    )
      fail('RESEARCH_SOURCE_KIND', '小说书城与媒体平台不能混用。');
    if (
      q.platform &&
      source.parser !== 'shared-search' &&
      !['page', 'rss'].includes(source.parser) &&
      q.platform !== source.platform
    )
      fail('RESEARCH_SOURCE_KIND', '所选平台与固定来源不一致。');
    if (source.parser === 'shared-ranking' && q.mode !== 'ranking')
      fail('RESEARCH_ARGUMENT', '共享榜单需要榜单模式。');
    if (source.parser === 'shared-search' && q.mode !== 'keyword')
      fail('RESEARCH_ARGUMENT', '全网搜索需要关键词模式。');
    if (args.query !== undefined) q.query = text(args.query, '关键词', 200);
    if (args.url !== undefined) q.url = publicUrl(text(args.url, '公开URL', 4096)).href;
    if (args.accountId !== undefined) q.accountId = text(args.accountId, '账号ID', 100);
    if (args.mode === 'keyword' && !q.query) fail('RESEARCH_ARGUMENT', '请输入关键词。');
    if (args.mode === 'url' && !q.url) fail('RESEARCH_ARGUMENT', '请输入公开URL。');
    if (source.parser === 'rss' && args.mode === 'account' && !q.url)
      fail('RESEARCH_ARGUMENT', 'RSS账号需要公开订阅URL。');
    if (source.parser === 'bilibili-account' && !q.accountId && q.url) {
      const m =
        new URL(q.url).hostname === 'space.bilibili.com' &&
        new URL(q.url).pathname.match(/^\/(\d+)\/?$/);
      if (m) q.accountId = m[1];
    }
    if (
      source.parser === 'bilibili-account' &&
      q.url &&
      (new URL(q.url).hostname !== 'space.bilibili.com' ||
        !new URL(q.url).pathname.match(/^\/\d+\/?$/) ||
        new URL(q.url).pathname.replace(/\//g, '') !== q.accountId)
    )
      fail('RESEARCH_ARGUMENT', 'B站链接与账号UID不一致。');
    if (source.parser === 'bilibili-account' && !/^\d{1,20}$/.test(q.accountId || ''))
      fail('RESEARCH_ARGUMENT', 'B站账号请输入数字UID或space.bilibili.com数字账号链接。');
    if (
      q.url &&
      !['rss-account', 'public-page', 'novel-public-page', 'bilibili-account'].includes(
        source.id
      ) &&
      q.url !== publicUrl(source.url).href
    )
      fail('RESEARCH_SOURCE_URL', '固定榜单来源不能替换成其他网页；请使用公开URL模式。');
    if (source.parser === 'page' && !q.url) fail('RESEARCH_ARGUMENT', '公开网页需要明确URL。');
    assertNoCredentials(q);
    return { query: q, source };
  }
  latest(key) {
    const row = this.db
      .prepare('SELECT json FROM research_snapshots WHERE cache_key=? ORDER BY rowid DESC LIMIT 1')
      .get(key);
    return row ? JSON.parse(row.json) : null;
  }
  projectSnapshot(s, hit = false) {
    assertResearchSourceAvailable(s);
    this.assertReadable(s);
    const r = s.publicPreview ? copy(s) : this.legacyView(s),
      aggregate = ['uapi', 'dailyhot'].includes(
        SOURCES.find((source) => source.id === (s.resolvedSourceId || s.sourceId))?.parser
      ),
      sourceTime = Date.parse(s.sourceUpdatedAt || ''),
      youtubeMirror = (s.resolvedSourceId || s.sourceId) === 'likepolling-youtube-us',
      sourceStale =
        Number.isFinite(sourceTime) &&
        ((aggregate && this.now() - sourceTime > 60 * 60000) ||
          (youtubeMirror && this.now() - sourceTime > 24 * 3600000)),
      stale = !!s.stale || sourceStale || Date.parse(s.cache.expiresAt) <= this.now();
    r.stale = stale;
    if (
      youtubeMirror &&
      sourceStale &&
      !r.warnings.includes('备用榜已有 24 小时未更新，当前显示历史资料。')
    )
      r.warnings.push('备用榜已有 24 小时未更新，当前显示历史资料。');
    if (aggregate) {
      r.sourceStale = sourceStale;
      if (sourceStale && !r.warnings.some((w) => w.includes('聚合源更新时间超过60分钟')))
        r.warnings.push(
          '聚合源更新时间超过60分钟；本机刚采集不代表源刚更新，这是陈旧资料，不能当当前新热榜。'
        );
    }
    r.cache = { ...r.cache, hit, stale };
    return publicServiceMetadata(r);
  }
  getSnapshot(id) {
    const row = this.db
      .prepare('SELECT json FROM research_snapshots WHERE id=?')
      .get(text(id, '快照编号', 100));
    if(!row && /^shuqi-popularity-/.test(id)){
      const cached=shuqiPopularity.selected(this.db,id) || [...this.publicCache.values()].find(entry=>entry?.id===id);
      if(cached && shuqiPopularity.valid(cached))return this.projectSnapshot(this.shuqiView(cached),true);
    }
    if(!row && (/^(?:qimao|shuqi)-\d{4}-\d\d-\d\d-[a-f0-9]{20}$/.test(id) || /^(?:zongheng-|shuqi-subscribe-)/.test(id) || id.startsWith(faloo.SNAPSHOT_PREFIX)))return this.getPublicSnapshot(id);
    if (!row) fail('RESEARCH_NOT_FOUND', '情报快照不存在。');
    return this.projectSnapshot(JSON.parse(row.json), true);
  }
  saveSnapshot(snapshot, key) {
    this.db
      .prepare('INSERT INTO research_snapshots VALUES(?,?,?,?,?,?)')
      .run(
        snapshot.id,
        key,
        snapshot.kind,
        snapshot.sourceId,
        snapshot.collectedAt || snapshot.attemptedAt,
        JSON.stringify(snapshot)
      );
    return copy(snapshot);
  }
  ticketIndex(monthlyOnly=false) {
    return require('./qidian-daily.cjs').getIndex(this.db,{monthlyOnly,directory:this.dir,now:this.now,readWeb:this.readQidianWeb,
      mobileSettings:()=>require('./qidian-emulator.cjs').settings(this.qidianEmulatorDir)});
  }
  shuqiView(snapshot) {
    if(shuqiSubscribe.valid(snapshot))snapshot=shuqiSubscribe.withTrendPreviews(this.db,snapshot);
    const now = this.now();
    const observed = snapshot.fetchedAt || snapshot.attemptedAt;
    const expires = Date.parse(observed) + this.ttl;
    return { ...snapshot,
      publicPreview: true, attemptedAt: snapshot.attemptedAt || observed,
      stale: !!snapshot.stale || snapshot.asOf !== shuqi.day(now) || expires <= now,
      cache: { expiresAt: new Date(expires).toISOString() } };
  }
  async shuqiQuery(q,force,owner) {
    const saved=shuqi.selected(this.db),key='shuqi:'+String(owner);
    const fresh=saved && saved.asOf===shuqi.day(this.now()) && this.now()-Date.parse(saved.fetchedAt)<this.ttl;
    const obtain=async()=>{
      if(!force && fresh)return saved;
      try{
        const snap=await shuqi.collect((url,signal)=>this.readShuqi(url,owner,signal),this.now);
        this.assertAccount(owner);
        this.ingestCloudBoards('novel',[{boardId:shuqi.ID,snapshot:snap}]);
        return snap;
      }catch(e){
        this.assertAccount(owner);
        const error=safeError(e),attemptedAt=new Date(this.now()).toISOString();
        return saved?{...saved,stale:true,error,attemptedAt}:{id:'shuqi-unavailable',kind:'novel',mode:'ranking',platform:'shuqi',sourceId:shuqi.ID,sourceName:shuqi.NAME,sourceUrl:shuqi.SOURCE,status:'failed',items:[],stale:true,error,attemptedAt};
      }
    };
    if(!this.busy.has(key))this.busy.set(key,obtain().finally(()=>this.busy.delete(key)));
    const snap=await this.busy.get(key);this.assertAccount(owner);
    return {...this.shuqiView(snap),items:snap.items.slice(0,q.limit),finalUrl:shuqi.SOURCE,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
  }
  async shuqiPopularityQuery(q,force,owner) {
    const key='shuqi-popularity:'+String(owner);
    const obtain=async()=>{
      const snap=await shuqiPopularity.collect(this.readShuqiPopularity,this.now);
      this.assertAccount(owner);
      this.bookstorePosition.rememberShuqi(snap);
      const stored=this.ingestCloudBoards('novel',[{boardId:shuqiPopularity.ID,snapshot:snap}]);
      return stored[0]?.snapshot || snap;
    };
    if(!force && this.publicCache.has('cloud:novel:'+shuqiPopularity.ID)) {
      const cached=this.publicCache.get('cloud:novel:'+shuqiPopularity.ID);
      const age=this.now()-Date.parse(cached.attemptedAt || cached.fetchedAt);
      if(shuqiPopularity.valid(cached) && age<this.ttl)return {...cached,items:cached.items.slice(0,q.limit),finalUrl:shuqiPopularity.SOURCE,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
    }
    if(!this.busy.has(key))this.busy.set(key,this.track(obtain().finally(()=>this.busy.delete(key))));
    let snap;
    try{snap=await this.busy.get(key);}
    catch(error){
      this.assertAccount(owner);
      const previous=shuqiPopularity.selected(this.db);
      if(!previous)throw error;
      snap={...this.shuqiView(previous),stale:true,warnings:[...(previous.warnings || []),String(error.message || '本次采集失败，显示上次完整榜单。')]};
    }
    this.assertAccount(owner);
    return {...snap,items:snap.items.slice(0,q.limit),finalUrl:shuqiPopularity.SOURCE,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
  }
  async shuqiSubscriptionQuery(q,force,owner,channel) {    const saved=shuqiSubscribe.selected(this.db,{channel});
    const previous=saved && this.shuqiView(saved);
    const {id,name,url}=shuqiSubscribe.BOARDS[channel];
    if (!this.busy.has(id) && (force || !previous || previous.stale)) {
      const request=(async()=>{
        try {
          const snapshot=await shuqiSubscribe.collect(channel,(url,signal)=>this.readShuqiSubscription(url,PUBLIC_PREVIEW,signal),this.now);
          return this.ingestCloudBoards('novel',[{boardId:id,snapshot}])[0].snapshot;
        } catch (cause) {
          const error=safeError(cause);
          const attemptedAt=new Date(this.now()).toISOString();
          if(previous)return {...previous,stale:true,error,attemptedAt};
          return {id:id+'-unavailable',kind:'novel',mode:'ranking',platform:'shuqi',sourceId:id,channel,
            sourceName:name,sourceUrl:url,status:'failed',items:[],stale:true,error,attemptedAt};
        }
      })().finally(()=>this.busy.delete(id));
      this.busy.set(id,this.track(request));
    }
    const snapshot=await (this.busy.get(id) || previous);
    this.assertAccount(owner);
    return {...snapshot,items:snapshot.items.slice(0,q.limit),finalUrl:url,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
  }
  async qimaoQuery(q,force,owner) {
    const saved=qimao.selected(this.db),previous=saved && qimao.view(this.db,saved,this.now());
    const key='qimao:'+String(owner);
    const obtain=async()=>{
      if(!force && previous && !previous.stale && previous.asOf===qimao.offset(qimao.day(this.now()),-1) && this.now()-Date.parse(previous.fetchedAt)<this.ttl)return previous;
      try {
        const snap=await qimao.collect(url=>this.readQimao(url,owner),this.now);
        this.assertAccount(owner);qimao.remember(this.db,snap);return snap;
      } catch(e) {
        this.assertAccount(owner);
        const at=new Date(this.now()).toISOString(),error=safeError(e);
        qimao.failed(this.db,at,error.message);
        return previous?{...previous,stale:true,error,attemptedAt:at}:{id:'qimao-unavailable',kind:'novel',mode:'ranking',platform:'qimao',
          sourceId:'qimao-public',sourceName:qimao.NAME,sourceUrl:qimao.SOURCE,status:'failed',items:[],error,stale:true,attemptedAt:at,warnings:[error.message]};
      }
    };
    if(!this.busy.has(key))this.busy.set(key,this.track(obtain().finally(()=>this.busy.delete(key))));
    const snap=await this.busy.get(key);this.assertAccount(owner);
    if(qimao.valid(snap))this.ingestCloudBoards('novel',[{boardId:'qimao-public',snapshot:snap}]);
    return {...snap,items:snap.items.slice(0,q.limit),finalUrl:qimao.SOURCE,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner,
      cache:{expiresAt:new Date(this.now()+this.ttl).toISOString()}};
  }
  async ticketQuery(q,force,owner) {
    const index=this.ticketIndex(true);
    const result=await index.rank(force,'monthly');
    this.assertAccount(owner);
    const snapshot=this.ingestCloudBoards('novel',[{boardId:'qidian-public',snapshot:result}])[0].snapshot;
    return {...snapshot,items:snapshot.items.slice(0,q.limit),finalUrl:snapshot.sourceUrl,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
  }
  falooView(snapshot) {
    const expires=Date.parse(snapshot.fetchedAt)+this.ttl;
    return {...faloo.withTrends(this.db,snapshot),publicPreview:true,attemptedAt:snapshot.attemptedAt || snapshot.fetchedAt,
      stale:!!snapshot.stale || expires<=this.now() || snapshot.asOf!==faloo.day(this.now()),
      cache:{expiresAt:new Date(expires).toISOString()}};
  }
  async falooQuery(q,force,owner) {
    const saved=faloo.selected(this.db), previous=saved && this.falooView(saved), key='official-faloo';
    if(!this.busy.has(key) && (force || !previous || previous.stale)){
      const request=(async()=>{
        try{
          const snapshot=await faloo.collect(this.readFaloo,this.now);
          const stored=this.ingestCloudBoards('novel',[{boardId:faloo.ID,snapshot}])[0].snapshot;
          void require('./faloo-dossier.cjs').captureBoardClick(this.db,snapshot,this.readFaloo,this.now,()=>!this.closed).catch(()=>{});
          return stored;
        }catch{
          const error={message:'本次暂未读到飞卢官网周打赏榜，请稍后重试。'},attemptedAt=new Date(this.now()).toISOString();
          return previous?{...previous,stale:true,error,attemptedAt}:{id:'faloo-unavailable',kind:'novel',mode:'ranking',
            platform:faloo.PLATFORM,sourceId:faloo.ID,sourceName:faloo.NAME,sourceUrl:faloo.SOURCE,status:'failed',
            items:[],stale:true,error,attemptedAt};
        }
      })().finally(()=>this.busy.delete(key));
      this.busy.set(key,this.track(request));
    }
    const snapshot=await (this.busy.get(key)||previous);
    this.assertAccount(owner);
    return {...snapshot,items:snapshot.items.slice(0,q.limit),finalUrl:faloo.SOURCE,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
  }
  zonghengView(snapshot) {
    const expires=Date.parse(snapshot.fetchedAt)+this.ttl;
    return {...zongheng.withTrend(this.db,snapshot),publicPreview:true,attemptedAt:snapshot.attemptedAt || snapshot.fetchedAt,
      stale:!!snapshot.stale || expires<=this.now() || snapshot.asOf!==zongheng.day(this.now()),
      cache:{expiresAt:new Date(expires).toISOString()}};
  }
  async zonghengQuery(q,force,owner) {
    const saved=zongheng.selected(this.db);
    const previous=saved && this.zonghengView(saved);
    const key='official-zongheng';
    if (!this.busy.has(key) && (force || !previous || previous.stale)) {
      const request=(async()=>{
        try {
          const snapshot=await zongheng.collect(this.zonghengFetch,this.now);
          return this.ingestCloudBoards('novel',[{boardId:zongheng.ID,snapshot}])[0].snapshot;
        } catch {
          const error={message:'本次暂未读到纵横官方新书榜，请稍后重试。'};
          const attemptedAt=new Date(this.now()).toISOString();
          if(previous)return {...previous,stale:true,error,attemptedAt};
          return {id:'zongheng-unavailable',kind:'novel',mode:'ranking',platform:'zongheng',sourceId:zongheng.ID,
            sourceName:zongheng.NAME,sourceUrl:zongheng.SOURCE,status:'failed',items:[],stale:true,error,attemptedAt};
        }
      })().finally(()=>this.busy.delete(key));
      this.busy.set(key,this.track(request));
    }
    const snapshot=await (this.busy.get(key) || previous);
    this.assertAccount(owner);
    return {...snapshot,items:snapshot.items.slice(0,q.limit),finalUrl:snapshot.sourceUrl,ownerAccountId:owner===PUBLIC_PREVIEW?null:owner};
  }
  query(args = {}) {
    const owner = this.account(),
      { query: q, source } = this.input(args),
      temporary = isOfficialRemoteRanking(source.id),
      key = hash(owner + '\n' + stable(q)),
      saved = temporary ? this.pruneOfficialRankings().get(key) : this.latest(key),
      previous = source.id === douyin.KIND && !douyin.valid(saved) ? null : saved;
    if(q.mode==='ranking' && source.id===shuqi.ID)return this.shuqiQuery(q,args.force===true,owner);
    if(q.mode==='ranking' && source.id===shuqiPopularity.ID)return this.shuqiPopularityQuery(q,args.force===true,owner);
    if(q.mode==='ranking' && shuqiSubscribe.channelOf(source.id))
      return this.shuqiSubscriptionQuery(q,args.force===true,owner,shuqiSubscribe.channelOf(source.id));
    if(q.mode==='ranking' && source.id==='qimao-public')return this.qimaoQuery(q,args.force===true,owner);
    if(q.mode==='ranking' && source.id==='qidian-public') return this.ticketQuery(q,args.force===true,owner);
    if(q.mode==='ranking' && source.id===zongheng.ID)return this.zonghengQuery(q,args.force===true,owner);
    if(q.mode==='ranking' && source.id===faloo.ID)return this.falooQuery(q,args.force===true,owner);
    if (
      args.force !== true &&
      previous &&
      (['ok', 'empty'].includes(previous.status)
        ? Date.parse(previous.cache.expiresAt) > this.now()
        : Date.parse(previous.retryAfter || '') > this.now())
    )
      return Promise.resolve(this.projectSnapshot(previous, true));
    if (this.busy.has(key)) return this.busy.get(key).then(copy);
    const request = this.collect(q, source, key, previous, owner, temporary)
      .then((snapshot) => {
        if (temporary) {
          this.assertAccount(owner);
          this.officialRankingCache.delete(key);
          this.officialRankingCache.set(key, copy(snapshot));
          if (this.officialRankingCache.size > 32)
            this.officialRankingCache.delete(this.officialRankingCache.keys().next().value);
        }
        return snapshot;
      })
      .finally(() => this.busy.delete(key));
    this.busy.set(key, request);
    return request;
  }
  pruneOfficialRankings() {
    const owner = this.account(false);
    const cutoff = this.now() - 10 * 60000;
    for (const [key, snapshot] of this.officialRankingCache)
      if (snapshot.ownerAccountId !== owner || Date.parse(snapshot.attemptedAt) <= cutoff)
        this.officialRankingCache.delete(key);
    return this.officialRankingCache;
  }
  cachedRankings({ kind, ...extra } = {}) {
    if (this.closed) fail('RESEARCH_CLOSED', '情报服务已关闭。');
    if (!KINDS.includes(kind) || Object.keys(extra).length)
      fail('RESEARCH_ARGUMENT', '请选择小说榜单或自媒体榜单。');
    const now = this.now();
    const today = BEIJING_DAY.format(now);
    const owner = this.account(false);
    const ephemeral = [
      ...this.publicCache.values(),
      ...this.pruneOfficialRankings().values()
    ].filter((entry) => entry.kind === kind && entry.mode === 'ranking' && !entry.personalOnly);
    const quality = (snapshot) => {
      const sourceAt = Date.parse(snapshot.sourceUpdatedAt);
      if (snapshot.stale || snapshot.error || snapshot.status !== 'ok') return 0;
      if (!snapshot.sourceUpdatedAt) return 2;
      if (Number.isFinite(sourceAt) && sourceAt <= now && BEIJING_DAY.format(sourceAt) === today)
        return 3;
      return 1;
    };
    const boards = rankingBoards()[kind].flatMap((board) => {
      const sources = [
        board.sourceId,
        board.fallbackSourceId,
        ...(board.id === 'bilibili-ranking' ? ['bilibili-hot'] : [])
      ].filter(Boolean);
      const cached = ephemeral.filter((entry) => sources.includes(entry.sourceId));
      if (board.id==='qidian-public' && !cached.some(entry => entry.boardKind==='monthly-votes' &&
          require('./qidian-daily.cjs').validSnapshot(entry,now))) {
        const previous=this.ticketIndex(true).cachedMonthlySnapshot();
        if (previous) cached.push(previous);
      }
      if(board.id===shuqi.ID){const s=shuqi.selected(this.db);if(s && !cached.some(x=>x.id===s.id))cached.push(this.shuqiView(s));}
      if(board.id===shuqiPopularity.ID){
        const saved=shuqiPopularity.selected(this.db);
        if(saved && !cached.some(x=>x.id===saved.id))cached.push(this.shuqiView(saved));
        const memory=[...this.publicCache.values()].find(entry=>entry?.sourceId===board.id);
        if(memory && shuqiPopularity.valid(memory) && !cached.some(x=>x.id===memory.id)) cached.push(this.shuqiView(memory));
        const table=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cloud_ranking_snapshots'").get();
        if(table){
          const row=this.db.prepare("SELECT payload FROM cloud_ranking_snapshots WHERE board_id=? AND status='ok'").get(board.id);
          if(row){try{const s=JSON.parse(row.payload);if(shuqiPopularity.valid(s)&&!cached.some(x=>x.id===s.id))cached.push(this.shuqiView(s));}catch{}}
        }
      }
      const subscribeChannel=shuqiSubscribe.channelOf(board.id);
      if(subscribeChannel){
        const saved=shuqiSubscribe.selected(this.db,{channel:subscribeChannel});
        if(saved && !cached.some(x=>x.id===saved.id))cached.push(this.shuqiView(saved));
      }
      if(board.id===faloo.ID){
        const saved=faloo.selected(this.db);
        if(saved && !cached.some(entry=>entry.id===saved.id))cached.push(this.falooView(saved));
      }
      if(board.id===zongheng.ID){
        const saved=zongheng.selected(this.db);
        if(saved && !cached.some(x=>x.id===saved.id))cached.push(this.zonghengView(saved));
      }
      if(board.id==='qimao-public'){
        const saved=qimao.selected(this.db);
        if(saved && !cached.some(x=>x.id===saved.id))cached.push(qimao.view(this.db,saved,now));
      }
      if (owner && (board.sharedPlatform || board.id === douyin.KIND)) {
        // The visible board requests 100 items and the research assistant uses the
        // shared service's limit of 50. Reuse both storage keys without new requests.
        for (const sourceId of sources)
          for (const limit of [50, 100]) {
            const key = hash(owner + '\n' + stable({ kind, mode: 'ranking', sourceId, limit }));
            const saved = this.latest(key);
            if (saved?.ownerAccountId === owner) cached.push(saved);
          }
      }
      const [snapshot] = cached
        .filter((entry) => (entry.items?.length || board.id===zongheng.ID && zongheng.valid(entry)) &&
          (board.id !== douyin.KIND || douyin.valid(entry)) &&
          (!subscribeChannel || shuqiSubscribe.valid(entry) && entry.channel===subscribeChannel) &&
          (board.id!==zongheng.ID || zongheng.valid(entry)) &&
          (board.id!==faloo.ID || faloo.valid(entry)) &&
          (board.id !== 'jinjiang-monthly' || require('./jinjiang-ranking.cjs').isMonthlySnapshot(entry)) &&
          (board.id !== 'qidian-public' || entry.boardKind==='monthly-votes' && require('./qidian-daily.cjs').validSnapshot(entry,this.now())))
        .map((entry) => this.projectSnapshot(entry, true))
        .sort(
          (a, b) =>
            quality(b) - quality(a) ||
            Date.parse(b.fetchedAt || b.collectedAt) - Date.parse(a.fetchedAt || a.collectedAt) ||
            Number(b.sourceId === board.sourceId) - Number(a.sourceId === board.sourceId)
        );
      return snapshot ? [{ boardId: board.id, snapshot }] : [];
    });
    return { boards };
  }
  ingestCloudBoards(kind, cloudBoards = [], qidianBoard = 'monthly') {
    if (!Array.isArray(cloudBoards)) return [];
    const normalized = [];
    for (const entry of cloudBoards) {
      const boardId = entry?.boardId;
      let snap = entry?.snapshot;
      if (typeof boardId !== 'string' || !snap || typeof snap !== 'object' || !Array.isArray(snap.items))
        continue;
      if (boardId === douyin.KIND && !douyin.valid(snap)) continue;
      if(boardId===shuqi.ID){
        if(!shuqi.valid(snap))continue;
        shuqi.remember(this.db,snap);
        snap=this.shuqiView(snap);
      }
      const subscribeChannel=shuqiSubscribe.channelOf(boardId);
      if(boardId===shuqiPopularity.ID){
        if(!shuqiPopularity.valid(snap))continue;
        shuqiPopularity.remember(this.db,snap);
        snap=this.shuqiView(snap);
      }
      if(subscribeChannel){
        if(!shuqiSubscribe.valid(snap) || snap.channel!==subscribeChannel)continue;
        shuqiSubscribe.remember(this.db,snap);
        snap=this.shuqiView(snap);
      }
      if(boardId===faloo.ID){
        if(!faloo.valid(snap))continue;
        faloo.remember(this.db,snap);
        snap=this.falooView(snap);
      }
      if(boardId===zongheng.ID){
        if(!zongheng.valid(snap))continue;
        zongheng.remember(this.db,snap);
        snap=this.zonghengView(snap);
      }
      if(boardId==='qimao-public'){
        if(!qimao.valid(snap))continue;
        qimao.remember(this.db,snap);
        if(snap.stale && snap.error)qimao.failed(this.db,snap.attemptedAt || new Date(this.now()).toISOString(),snap.error.message);
        if(snap.asOf!==qimao.offset(qimao.day(this.now()),-1))snap={...snap,stale:true};
      }
      if (boardId === 'jinjiang-monthly' && snap.items.length && !require('./jinjiang-ranking.cjs').isMonthlySnapshot(snap)) continue;
      const weekly = boardId === 'qidian-public' && qidianBoard === 'weekly';
      if (boardId === 'qidian-public' && !(weekly ? require('./qidian-weekly.cjs').isWeekly(snap,this.now())
        : snap.boardKind===(qidianBoard==='daily'?'daily-month-votes':'monthly-votes') && require('./qidian-daily.cjs').validSnapshot(snap,this.now()))) continue;
      if(boardId==='qidian-public' && snap.boardKind==='monthly-votes'){
        const monthly=this.ticketIndex(true);
        monthly.accept(snap);
        snap=monthly.mergeMonthlySnapshot(snap);
      }
      if (boardId==='jinjiang-monthly') require('./jinjiang-dossier.cjs').remember(this.db,snap);
      const legacyFanqie = boardId === 'fanqie-public' && !snap.scopedFanqie;
      const key = snap.scopedFanqie ? 'fanqie:' + snap.id + ':' + (snap.ownerAccountId || 'official')
        : ['qidian-public','jinjiang-monthly','qimao-public',shuqi.ID].includes(boardId) ? 'cloud:' + boardId + ':' + snap.id
        : 'cloud:' + kind + ':' + boardId + (weekly ? ':weekly' : '');
      const stored = copy({
        ...snap,
        ...(legacyFanqie ? { stale:true, warnings:[...(snap.warnings || []), '历史快照缺少可核实的分榜口径。'] } : {}),
        kind,
        mode: 'ranking',
        publicPreview: true,
        attemptedAt: snap.collectedAt || new Date(this.now()).toISOString(),
        cache: (subscribeChannel || [shuqi.ID,zongheng.ID,faloo.ID].includes(boardId)) ? snap.cache : { expiresAt: snap.nextAutoRefreshAt || new Date(this.now() + 3600000).toISOString() }
      });
      if (boardId !== 'qidian-public' || !require('./qidian-daily.cjs').keepNewerMonthly(this.publicCache.get(key),stored)) {
        this.publicCache.delete(key);
        this.publicCache.set(key, stored);
      }
      if (this.publicCache.size > 64) this.publicCache.delete(this.publicCache.keys().next().value);
      normalized.push({ boardId, snapshot: copy(stored) });
    }
    return normalized;
  }
  publicQuery(args = {}) {
    if (this.closed) fail('RESEARCH_CLOSED', '情报服务已关闭。');
    if (
      Object.keys(args).some((key) => !PUBLIC_QUERY_FIELDS.has(key)) ||
      !['ranking', 'keyword'].includes(args.mode)
    )
      fail('RESEARCH_ARGUMENT', '公开查询只接受固定榜单或关键词及平台。');
    const { query: q, source } = this.input(args);
    if (
      (q.mode === 'ranking' &&
        (source.type !== 'ranking' ||
          source.access !== 'public' ||
          q.query ||
          (source.parser === 'shared-ranking' && !PUBLIC_RANK_FALLBACKS[source.id]))) ||
      (q.mode === 'keyword' && source.parser !== 'shared-search')
    )
      fail('RESEARCH_SOURCE', '请选择可匿名读取的榜单或公开网页搜索。');
    if(q.mode==='ranking' && source.id===shuqi.ID)return this.shuqiQuery(q,args.force===true,PUBLIC_PREVIEW);
    if(q.mode==='ranking' && source.id===shuqiPopularity.ID)return this.shuqiPopularityQuery(q,args.force===true,PUBLIC_PREVIEW);
    if(q.mode==='ranking' && shuqiSubscribe.channelOf(source.id))
      return this.shuqiSubscriptionQuery(q,args.force===true,PUBLIC_PREVIEW,shuqiSubscribe.channelOf(source.id));
    if(q.mode==='ranking' && source.id==='qimao-public')return this.qimaoQuery(q,args.force===true,PUBLIC_PREVIEW);
    if(q.mode==='ranking' && source.id==='qidian-public') return this.ticketQuery(q,args.force===true,PUBLIC_PREVIEW);
    if(q.mode==='ranking' && source.id===zongheng.ID)return this.zonghengQuery(q,args.force===true,PUBLIC_PREVIEW);
    if(q.mode==='ranking' && source.id===faloo.ID)return this.falooQuery(q,args.force===true,PUBLIC_PREVIEW);
    const key = stable(q),
      previous = this.publicCache.get(key);
    if (
      previous &&
      ((source.id !== douyin.KIND && this.now() - Date.parse(previous.attemptedAt) < 10000) ||
        (args.force !== true &&
          Date.parse(previous.retryAfter || previous.cache.expiresAt) > this.now()))
    )
      return Promise.resolve(this.projectSnapshot(previous, true));
    if (this.publicBusy.has(key)) return this.publicBusy.get(key).then(copy);
    if (this.publicBusy.size >= 4) fail('RESEARCH_BUSY', '公开查询正在处理，请稍等片刻再试。');
    const request = this.track(
      this.collect(q, source, key, previous, PUBLIC_PREVIEW)
        .then((result) => {
          this.publicCache.delete(key);
          this.publicCache.set(key, copy(result));
          if (this.publicCache.size > 48)
            this.publicCache.delete(this.publicCache.keys().next().value);
          return result;
        })
        .finally(() => this.publicBusy.delete(key))
    );
    this.publicBusy.set(key, request);
    return request;
  }
  publicLink({ snapshotId, itemId, rankingBoard, referenceLink, bookUrl, ...extra } = {}) {
    if (bookUrl !== undefined) {
      if (
        Object.keys(extra).length ||
        snapshotId !== undefined ||
        itemId !== undefined ||
        rankingBoard !== undefined ||
        referenceLink !== undefined
      )
        fail('RESEARCH_ARGUMENT', '请单独提供作品原站链接。');
      const parsed = publicUrl(text(bookUrl, '作品链接', 2048));
      const host = parsed.hostname.toLowerCase();
      if(/^https:\/\/www\.qidiantu\.com\/yuepiao\/\d{4}(?:0[1-9]|1[0-2])$/.test(parsed.href) ||
        /^https:\/\/www\.shuhuangdian\.com\/desktop\/booklist\/8(?:\?page=2)?$/.test(parsed.href))return parsed.href;
      if(faloo.allowed(parsed.href) || /^https:\/\/p\.faloo\.com\/(?:3_[1-9]\d{2,10}_[1-9]\d{0,10}_0_1|m\/3\/[1-9]\d{2,10}(?:\/0\/[1-9]\d{0,5})?)\.html$/.test(parsed.href))return parsed.href;
      if(/^https:\/\/daosearch\.io\/zongheng\/book\/[1-9]\d{1,15}\/[a-z0-9-]+\/?\?lang=zh$/.test(parsed.href) ||
        /^https:\/\/www\.shuqi\.com\/comment\?bookid=[1-9]\d{3,14}&authorid=[1-9]\d{0,14}&page=[1-9]\d{0,5}$/.test(parsed.href) ||
        /^https:\/\/www\.shuqi\.com\/ranklist\?rank=(?:boyhot|girlhot)(?:&page=[1-5])?$/.test(parsed.href))return parsed.href;
      if (host === 'leida.lzys.cc' && require('./qidian-market-signals.cjs').isMarketSourceUrl(bookUrl)) return parsed.href;
      if(shuqi.allowed(parsed.href) || /^https:\/\/www\.shuqi\.com\/ranklist\?rank=(?:boyOrder|girlOrder)(?:&page=[1-5])?$/.test(parsed.href) ||
         require('./shuqi-history.cjs').sourceInfo(parsed.href)?.capture || /^https:\/\/t\.shuqi\.com\/reader\/[1-9]\d{3,14}\/\?forceChapterId=[1-9]\d{3,14}$/.test(parsed.href) || parsed.href===shuqi.SOURCE)return parsed.href;
      if (/^https:\/\/t\.shuqi\.com\/(?:book\/[1-9]\d{0,14}|catalog\/[1-9]\d{3,14}\/)$/.test(parsed.href)) return parsed.href;
      if (parsed.origin === 'https://www.shuqi.com' && parsed.pathname === '/search' && !parsed.hash &&
          parsed.searchParams.size === 1 && /^.{1,200}$/u.test(parsed.searchParams.get('keyword') || '')) return parsed.href;
      if (host === 'weread.qq.com' && parsed.protocol === 'https:' && !parsed.port && !parsed.hash &&
          parsed.pathname === '/web/search/books' && parsed.searchParams.size === 1 &&
          /^.{1,200}$/u.test(parsed.searchParams.get('keyword') || '')) return parsed.href;
      if (parsed.origin === 'https://weread.qq.com' && !bookUrl.includes('#')) {
        if (/^\/web\/bookDetail\/[a-z0-9]+$/.test(parsed.pathname) && !parsed.search) return parsed.href;
        if (parsed.pathname === '/book-detail' && parsed.searchParams.size === 2 &&
            parsed.searchParams.get('type') === '1' && /^[a-z0-9]+$/.test(parsed.searchParams.get('v') || ''))
          return parsed.href;
      }
      if (/^https:\/\/(?:www|m)\.(?:xxsy\.net|hongxiu\.com|readnovel\.com|xs\.cn)\/(?:bookquery|bq[a-z]?)\/[a-z0-9]{3,80}\/?$/i.test(parsed.href)) return parsed.href;
      if (parsed.protocol === 'https:' && host === 'book.qq.com' && !parsed.port && !parsed.search && !parsed.hash &&
            /^\/(?:book-read\/[1-9]\d{3,14}\/[1-9]\d{0,7}|book-(?:chapter|detail)\/[1-9]\d{3,14})$/.test(parsed.pathname)) return parsed.href;
      if (parsed.protocol === 'https:' && host === 'raw.githubusercontent.com' && !parsed.port && !parsed.search && !parsed.hash &&
          (/^\/JTsuixin\/QimaoRankTracker\/[a-f0-9]{40}\/data\/qimao_ranks_\d{8}\.json$/.test(parsed.pathname) ||
           /^\/(?:dylan-byte-max\/novel-tracker\/main\/data\/(?:qidian|jjwxc)|joy999123\/novel-tracker\/main\/data\/qidian)\/history\/\d{4}-\d{2}-\d{2}\.json$/.test(parsed.pathname) ||
           /^\/siweimidu\/QiDianRankTracker\/main\/data\/yuepiao\/snapshots\/ranks_\d{8}\.json$/.test(parsed.pathname)))
        return parsed.href;
      const allowed = [
        'fanqienovel.com',
        'novelcatch.com',
        'qimao.com',
        'qidian.com',
        'jjwxc.net',
        'zongheng.com',
        'heiyan.com',
        'story.zhihu.com',
        'baidu.com'
      ];
      if (!allowed.some((domain) => host === domain || host.endsWith('.' + domain)))
        fail('RESEARCH_SOURCE_URL', '仅允许打开已核验的小说书城或情报站链接。');
      return parsed.href;
    }
    if (rankingBoard !== undefined || referenceLink !== undefined) {
      if (
        Object.keys(extra).length ||
        snapshotId !== undefined ||
        itemId !== undefined ||
        (rankingBoard !== undefined && referenceLink !== undefined)
      )
        fail('RESEARCH_ARGUMENT', '请选择一个榜单来源。');
      const url =
        rankingBoard !== undefined
          ? rankingPage(rankingBoard)
          : this.references.resolve(referenceLink).sourceUrl;
      if (!url) fail('RESEARCH_NOT_FOUND', '这条来源没有可打开的公开网页。');
      return publicUrl(url).href;
    }
    if (Object.keys(extra).length) fail('RESEARCH_ARGUMENT', '只接受当前查询结果和条目编号。');
    if (itemId !== undefined) text(itemId, '条目编号', 200);
    let snapshot;
    try {
      snapshot = this.getPublicSnapshot(snapshotId);
    } catch (error) {
      if (error.code !== 'RESEARCH_NOT_FOUND') throw error;
      snapshot = [...this.pruneOfficialRankings().values()].find(
        (entry) => entry.id === snapshotId
      );
      if (!snapshot) {
        const ownedLink = this.ownedPlatformResultLink(snapshotId, itemId);
        if (ownedLink) return ownedLink;
        fail('RESEARCH_NOT_FOUND', '这份榜单或搜索结果已失效，请重新查询。');
      }
    }
    const url =
      itemId === undefined
        ? snapshot.sourcePageUrl || snapshot.sourceUrl
        : snapshot.items.find((i) => i.id === itemId)?.url;
    if (!url) fail('RESEARCH_NOT_FOUND', '这条公开结果已失效，请重新查询后打开。');
    return publicUrl(url).href;
  }
  ownedPlatformResultLink(snapshotId, itemId) {
    const result = this.ownedMediaResult(snapshotId, itemId);
    return result && platformSearchLink(result.platform, result.item?.url);
  }
  ownedMediaResult(snapshotId, itemId, { temporary = false } = {}) {
    text(snapshotId, '快照编号', 100);
    if (itemId !== undefined) text(itemId, '条目编号', 200);
    const owner = this.account(false);
    if (!owner) return null;
    const transient = temporary
      ? [...this.pruneOfficialRankings().values()].find((entry) => entry.id === snapshotId)
      : null;
    const row = this.db
      .prepare("SELECT json FROM research_snapshots WHERE id=? AND kind='media'")
      .get(snapshotId);
    const snapshot = transient || (row && JSON.parse(row.json));
    if (!snapshot || snapshot.kind !== 'media' || snapshot.ownerAccountId !== owner) return null;
    const { sourceId, mode, origin } = snapshot;
    const platform =
      sourceId === 'shared-media-search' && mode === 'keyword' && origin === 'search_service'
        ? snapshot.query?.platform
        : mode === 'ranking' && douyin.valid(snapshot) ? 'douyin'
        : mode === 'ranking' && origin === 'third_party' && tikhubMediaRankPage(sourceId)
          ? snapshot.platform
          : null;
    if (!platform) return null;
    return { platform, snapshot, owner, item: snapshot.items.find((entry) => entry.id === itemId) };
  }
  async translatePublicMedia({ snapshotId, itemIds, ...extra } = {}) {
    if (Object.keys(extra).length) fail('RESEARCH_ARGUMENT', '只接受当前榜单或搜索结果编号。');
    if (
      itemIds !== undefined &&
      (!Array.isArray(itemIds) ||
        itemIds.length > 12 ||
        itemIds.some((id) => typeof id !== 'string'))
    )
      fail('RESEARCH_ARGUMENT', '每次最多翻译当前可见的 12 个条目。');
    const result = this.ownedMediaResult(snapshotId, undefined, { temporary: true });
    if (!result || !this.titleTranslator) return { status: 'unavailable', items: [] };
    const items = itemIds
      ? result.snapshot.items.filter((item) => itemIds.includes(item.id))
      : result.snapshot.items.slice(0, 12);
    const translated = await this.titleTranslator.translate(items);
    this.assertAccount(result.owner);
    return translated;
  }
  async previewPublicMedia({ snapshotId, itemId, ...extra } = {}) {
    if (Object.keys(extra).length || !itemId)
      fail('RESEARCH_ARGUMENT', '请选择当前搜索结果中的一个公开条目。');
    let result = this.ownedMediaResult(snapshotId, itemId, { temporary: true });
    if (!result) {
      const snapshot = [...this.publicCache.values()].find(
        (entry) => entry.id === snapshotId && entry.kind === 'media'
      );
      if (snapshot)
        result = {
          snapshot,
          platform: snapshot.platform,
          owner: this.account(false),
          item: snapshot.items.find((entry) => entry.id === itemId)
        };
    }
    if (!result?.item) fail('RESEARCH_NOT_FOUND', '这条公开结果已失效，请重新查询。');
    const { owner, platform, item } = result;
    const url = ['baidu', 'toutiao'].includes(platform)
      ? publicUrl(item.url).href
      : platformSearchLink(platform, item.url);
    if (!url) fail('RESEARCH_NOT_FOUND', '这条结果没有可确认的公开链接。');
    const parsed = new URL(url);
    const id =
      platform === 'x'
        ? /\/status\/([1-9]\d{0,19})\/?$/.exec(parsed.pathname)?.[1]
        : parsed.pathname === '/watch'
          ? parsed.searchParams.get('v')
          : null;
    const preview = {
      platform,
      title: item.title,
      excerpt: item.excerpt || '',
      author: item.author || '',
      publishedAt: item.publishedAt || null,
      metrics: item.metrics || {},
      rank: item.rank,
      sourceLabel: serviceLabel(result.snapshot.sourceName || '公开搜索结果'),
      originalUrl: url
    };
    if (
      !['x', 'youtube'].includes(platform) ||
      !id ||
      (platform === 'youtube' && !/^[A-Za-z0-9_-]{11}$/.test(id))
    )
      return preview;
    if (typeof this.sourceDetail !== 'function') return preview;
    let detail;
    try {
      detail = await this.sourceDetail({ platform, id });
    } catch (error) {
      this.assertAccount(owner);
      if (/^(?:SESSION|LOGIN|MEMBERSHIP|RESEARCH_ACCOUNT)/.test(error?.code || '')) throw error;
      return { ...preview, sourceLabel: '公开搜索结果（详情暂不可用）' };
    }
    this.assertAccount(owner);
    if (
      !['TikHub', 'reignix-research'].includes(detail?.provider) ||
      detail.platform !== platform ||
      detail.id !== id
    )
      return { ...preview, sourceLabel: '公开搜索结果（详情暂不可用）' };
    return {
      ...preview,
      // Keep the selected result title (and its translation); show the additional
      // public text as a separate excerpt without importing it as a reference.
      excerpt: clean(detail.excerpt || detail.title, 4000) || preview.excerpt,
      author: clean(detail.author, 200) || preview.author,
      publishedAt: date(detail.publishedAt) || preview.publishedAt,
      sourceLabel: platform === 'x' ? 'X 公开帖子' : 'YouTube 视频简介'
    };
  }
  getPublicSnapshot(id) {
    text(id, '快照编号', 100);
    const snapshot = [...this.publicCache.values()].find((value) => value.id === id && (!value.personalOnly || value.ownerAccountId === this.account(false)));
    if (!snapshot && /^qidian-tickets-[a-f0-9]{24}$/.test(id)) {
      const previous=this.ticketIndex(true).cachedMonthlySnapshot();
      if (previous?.id===id) return this.projectSnapshot(previous,true);
    }
    if(!snapshot && /^shuqi-popularity-/.test(id)){
      const saved=shuqiPopularity.selected(this.db,id);
      if(saved)return this.projectSnapshot(this.shuqiView(saved),true);
    }
    if(!snapshot && /^shuqi-/.test(id)){const s=shuqi.selected(this.db,id);if(s)return this.projectSnapshot(this.shuqiView(s),true);}
    if(!snapshot && /^shuqi-subscribe-/.test(id)){
      const saved=shuqiSubscribe.selected(this.db,{snapshotId:id});
      if(saved)return this.projectSnapshot(this.shuqiView(saved),true);
    }
    if(!snapshot && id.startsWith(faloo.SNAPSHOT_PREFIX)){
      const saved=faloo.selected(this.db,{snapshotId:id});
      if(saved)return this.projectSnapshot(this.falooView(saved),true);
    }
    if(!snapshot && /^zongheng-/.test(id)){
      const saved=zongheng.selected(this.db,id);
      if(saved)return this.projectSnapshot(this.zonghengView(saved),true);
    }
    if(!snapshot && /^qimao-\d{4}-\d\d-\d\d-[a-f0-9]{20}$/.test(id)){
      const saved=qimao.selected(this.db,id);if(saved)return this.projectSnapshot(qimao.view(this.db,saved,this.now()),true);
    }
    if (!snapshot) fail('RESEARCH_NOT_FOUND', '这份公开结果已失效，请重新查询。');
    return this.projectSnapshot(snapshot, true);
  }
  ownerSource({ sourceId, ...extra } = {}) {
    const entry = OWNER_RANKINGS.get(sourceId);
    const source = entry && SOURCES.find((s) => s.id === sourceId);
    if (!source || Object.keys(extra).length) fail('RESEARCH_SOURCE', '请选择已配置的授权榜单。');
    return {
      sourceId,
      name: entry.name,
      url: entry.url || source.url,
      access: source.access,
      notice: entry.notice
    };
  }
  async publicRanking(source, sourceUrl) {
    const fallback = SOURCES.find((s) => s.id === PUBLIC_RANK_FALLBACKS[source.id]);
    if (!fallback)
      return { ...(await this.publicSource(source, sourceUrl, PUBLIC_PREVIEW)), source };
    if (source.parser !== 'shared-ranking') {
      try {
        const result = await this.publicSource(source, sourceUrl, PUBLIC_PREVIEW);
        if (result.parsed.items.length) return { ...result, source };
      } catch (error) {
        if (this.closed) throw error;
      }
    }
    const result = await this.publicSource(fallback, fallback.url, PUBLIC_PREVIEW);
    result.parsed.warnings.unshift('原来源未提供可匿名读取的榜单，已尝试同平台的公开备用来源。');
    return { ...result, source: fallback };
  }
  async collect(q, source, key, previous, owner, temporary = false) {
    this.assertAccount(owner);
    if (this.closed) fail('RESEARCH_CLOSED', '情报服务已关闭。');
    const at = this.stamp(),
      preview = owner === PUBLIC_PREVIEW,
      ownership = preview ? { publicPreview: true } : { ownerAccountId: owner },
      ttl = preview || temporary ? Math.min(this.ttl, 5 * 60000) : this.ttl;
    let response,
      parsed,
      resolvedSource = source,
      sourceUrl = q.url || source.url;
    try {
      if (source.access !== 'public')
        fail(
          source.access === 'login_required' ? 'RESEARCH_LOGIN_REQUIRED' : 'RESEARCH_UNSUPPORTED',
          source.description
        );
      if (q.mode === 'keyword' && source.parser === 'bilibili-search')
        sourceUrl =
          'https://api.bilibili.com/x/web-interface/search/all/v2?keyword=' +
          encodeURIComponent(q.query);
      if (source.id === douyin.KIND && q.mode === 'ranking') {
        parsed = await douyin.collect({
          readWeb: async () => JSON.parse((await this.fetchOwned(douyin.WEB, owner, true)).text),
          readManaged: !preview && this.ranker ? () => this.ranker({
            kind: 'media', platform: 'douyin', sourceId: 'tikhub-douyin', limit: Math.min(q.limit, 50)
          }) : null
        });
        sourceUrl = parsed.sourceUrl;
        resolvedSource = { ...source, name: parsed.sourceName,
          origin: parsed.collectionMethod === 'managed' ? 'third_party' : 'official' };
        response = { url: sourceUrl, text: JSON.stringify(parsed.items) };
      } else if (q.kind === 'media' && q.platform === 'douyin' && q.mode === 'keyword' &&
          (preview || source.parser === 'shared-search')) {
        if (!preview && (q.query.length > 100 || q.limit > 50))
          fail('RESEARCH_ARGUMENT', '平台搜索支持最多100字的关键词和50条结果。');
        let found;
        try {
          const items = douyin.searchItems(await douyin.readCli('search', q), q.limit);
          found = { items, method: 'official-cli', origin: 'official', name: '抖音开放 CLI · 作品搜索', warnings: [] };
        } catch (error) {
          if (preview) {
            const web = await searchPublic(q, url => this.fetchOwned(url, owner, true));
            found = { ...web, method: 'web-index', origin: 'third_party', name: '抖音公开网页搜索', warnings: ['官方 CLI 本次未提供作品搜索结果。', ...web.warnings] };
          } else {
            if (typeof this.searcher !== 'function') throw error;
            const remote = await this.searcher({ query: q.query, kind: q.kind, sourceId: q.sourceId, platform: q.platform, limit: q.limit });
            assertNoCredentials(remote);
            if (!Array.isArray(remote?.items) || remote.platform && remote.platform !== 'douyin') fail('RESEARCH_PARSE', '抖音搜索服务未返回对应平台的结果。');
            const items = normalize(remote.items).filter(row => platformSearchLink('douyin', row.url));
            if (remote.items.length && !items.length) fail('RESEARCH_PARSE', '搜索结果缺少抖音公开链接。');
            found = { items, method: remote.collectionMethod === 'official-cli' ? 'official-cli' : 'managed', origin: remote.collectionMethod === 'official-cli' ? 'official' : 'third_party', name: remote.collectionMethod === 'official-cli' ? '抖音开放 CLI · 作品搜索' : '抖音平台搜索 · 备用来源',
              warnings: Array.isArray(remote.warnings) ? remote.warnings.map(w => clean(w, 500)) : [] };
          }
        }
        sourceUrl = 'https://www.douyin.com/search/' + encodeURIComponent(q.query);
        resolvedSource = { ...source, name: found.name, origin: preview ? found.origin : source.origin, platform: 'douyin' };
        parsed = { items: found.items.map(row => ({ ...row, rank: null })), warnings: found.warnings, collectionMethod: found.method };
        response = { url: sourceUrl, text: JSON.stringify(parsed.items) };
      } else if (preview && q.mode === 'keyword') {
        sourceUrl = searchUrl(q.query, q.platform, q.kind);
        parsed = await searchPublic(q, (url) => this.fetchOwned(url, owner, true));
        response = { url: sourceUrl, text: JSON.stringify(parsed.items) };
      } else if (preview) {
        ({
          response,
          parsed,
          source: resolvedSource
        } = await this.publicRanking(source, sourceUrl));
        sourceUrl = resolvedSource.url;
        if (resolvedSource.parser === 'fanqie') {
          ({ response, parsed } = await extendFanqieBoard(parsed, response, resolvedSource, {
            fetcher: (url) => this.fetchOwned(url, owner, true),
            limit: q.limit,
            isClosed: () => this.closed
          }));
          parsed = await enrichBooks(parsed, resolvedSource, {
            fetcher: (url) => this.fetchOwned(url, owner, true),
            limit: Math.min(q.limit, 30),
            isClosed: () => this.closed
          });
        }
      } else if (source.parser === 'shared-ranking') {
        if (typeof this.ranker !== 'function')
          fail('RESEARCH_SEARCH_UNAVAILABLE', '共享榜单服务尚未接通，可以使用下方备用公开来源。');
        const found = await this.ranker({
          kind: q.kind,
          sourceId: q.sourceId,
          platform: source.platform,
          limit: tikhubMediaRankPage(source.id) ? Math.min(q.limit, 50) : q.limit
        });
        if (!found || !Array.isArray(found.items))
          fail('RESEARCH_PARSE', '榜单服务没有返回有效条目。');
        assertNoCredentials(found);
        if ((found.platform && found.platform !== source.platform) ||
            (found.sourceId && found.sourceId !== source.id))
          fail('RESEARCH_PARSE', '榜单服务返回了其他平台或榜种，已停止显示。');
        const tikhubX =
          source.platform === 'x' &&
          ['TikHub', 'reignix-research'].includes(found.provider) &&
          found.origin !== 'official';
        if (source.platform === 'douyin' && ['official-cli', 'official-web'].includes(found.collectionMethod)) {
          resolvedSource = { ...source, name: found.collectionMethod === 'official-cli' ? '抖音开放 CLI' : '抖音官网热榜',
            origin: 'official', pageUrl: douyin.PAGE };
          sourceUrl = found.collectionMethod === 'official-web' ? douyin.WEB : douyin.PAGE;
        }
        if (tikhubX)
          resolvedSource = {
            ...source,
            name: 'X 趋势 · 第三方资料',
            origin: 'third_party'
          };
        const sequenceOnly = ['tikhub-xiaohongshu', 'tikhub-bilibili'].includes(source.id) ||
          source.platform === 'x';
        const normalized = normalize(found.items);
        const items = normalized
          .filter((item) => rankingItemMatches(source.platform, item))
          .map((item) => sequenceOnly ? { ...item, rank: null } : item);
        if (found.items.length && !items.length)
          fail('RESEARCH_PARSE', '榜单服务缺少有效标题或公开链接。');
        response = { url: sourceUrl, text: JSON.stringify(items) };
        parsed = {
          items,
          sourceUpdatedAt: date(found.sourceUpdatedAt),
          warnings: Array.isArray(found.warnings)
            ? found.warnings.map((w) => clean(w, 500))
            : ['榜单资料为公开条目的摘要。']
        };
        if (source.platform === 'douyin' && ['official-cli', 'official-web'].includes(found.collectionMethod)) {
          parsed.boardKind = douyin.KIND;
          parsed.collectionMethod = found.collectionMethod;
        }
        if (normalized.length > items.length)
          parsed.warnings.push('已跳过链接与所选平台不一致的条目。');
        if (tikhubX && !parsed.warnings.some((warning) => warning.includes('实际地区'))) {
          // Older servers copy the requested region into their response without upstream confirmation.
          parsed.warnings = [
            '请求了美国地区，来源回包没有确认实际地区。',
            ...parsed.warnings.filter((warning) => !warning.includes('美国地区'))
          ];
        }
      } else if (source.parser === 'shared-search') {
        if (q.kind === 'novel')
          fail(
            'RESEARCH_SEARCH_UNAVAILABLE',
            '小说关键词搜索请使用书城官方搜索入口；软件不会把媒体搜索保存成小说资料。'
          );
        if (typeof this.searcher !== 'function')
          fail(
            'RESEARCH_SEARCH_UNAVAILABLE',
            '共享联网搜索尚未配置，请联系管理员开通；你不需要填写搜索密钥。'
          );
        if (!PLATFORM_SEARCH_HOSTS.has(q.platform))
          fail(
            'RESEARCH_SEARCH_UNAVAILABLE',
            '所选范围暂未接通共享平台搜索，请换用已支持的平台或使用公开网页搜索。'
          );
        if (q.query.length > 100 || q.limit > 50)
          fail('RESEARCH_ARGUMENT', '共享平台搜索支持最多100字的关键词和50条结果。');
        const found = await this.searcher({
          query: q.query,
          kind: q.kind,
          sourceId: q.sourceId,
          platform: q.platform,
          limit: q.limit
        });
        if (!found || !Array.isArray(found.items))
          fail('RESEARCH_PARSE', '搜索服务没有返回有效条目。');
        assertNoCredentials(found);
        if (['TikHub', 'reignix-research'].includes(found.provider))
          resolvedSource = { ...source, name: '平台公开搜索' };
        const items = normalize(found.items.map((i) => ({ ...i, rank: null }))).filter((item) =>
          platformSearchLink(q.platform, item.url)
        );
        if (found.items.length && !items.length)
          fail('RESEARCH_PARSE', '搜索结果缺少所选平台的有效公开链接或标题。');
        response = { url: sourceUrl, text: JSON.stringify(items) };
        parsed = {
          items,
          sourceUpdatedAt: date(found.sourceUpdatedAt),
          warnings: [
            '联网搜索结果按相关性排列，不是官方榜单名次；摘要未核全文。',
            ...(Array.isArray(found.warnings) ? found.warnings.map((w) => clean(w, 500)) : [])
          ]
        };
      } else if (source.parser === 'bilibili-account') {
        const result = await this.bilibiliAccount(q, owner);
        response = result.response;
        parsed = result.parsed;
        sourceUrl = 'https://space.bilibili.com/' + q.accountId;
      } else {
        ({ response, parsed } = await this.publicSource(source, sourceUrl, owner));
        if (source.parser === 'fanqie')
          ({ response, parsed } = await extendFanqieBoard(parsed, response, source, {
            fetcher: (url) => this.fetchOwned(url, owner, true),
            limit: q.limit,
            isClosed: () => this.closed
          }));
        parsed = await enrichBooks(parsed, source, {
          fetcher: (url) => this.fetchOfficial(url, source.platform, owner, source.type === 'ranking'),
          limit: q.limit,
          isClosed: () => this.closed
        });
      }
      if (
        q.mode === 'keyword' &&
        !['bilibili-search', 'shared-search', 'shared-ranking'].includes(source.parser)
      ) {
        parsed.items = parsed.items.filter((i) =>
          (i.title + ' ' + i.excerpt + ' ' + i.author)
            .toLocaleLowerCase()
            .includes(q.query.toLocaleLowerCase())
        );
        parsed.warnings.push('关键词仅在本次榜单或订阅窗口内过滤，不代表全站完整搜索。');
      }
      this.assertAccount(owner);
      const items = parsed.items.slice(0, q.limit),
        s = {
          ...ownership,
          schema: 'shengjiang.research-snapshot.v1',
          id: 'research-' + crypto.randomUUID(),
          ...q,
          query: copy(q),
          ...(parsed.boardKind === douyin.KIND ? { boardKind: douyin.KIND } : {}),
          ...(parsed.collectionMethod ? {collectionMethod: parsed.collectionMethod} : {}),
          sourceName: resolvedSource.name,
          ...(resolvedSource.pageUrl ? { sourcePageUrl: resolvedSource.pageUrl } : {}),
          ...(resolvedSource.id !== source.id ? { resolvedSourceId: resolvedSource.id } : {}),
          platform: resolvedSource.platform,
          sourceUrl,
          finalUrl: response?.url || sourceUrl,
          origin:
            resolvedSource.origin || (source.id === 'rss-account' ? 'third_party' : 'official'),
          fetchedAt: at,
          collectedAt: at,
          attemptedAt: at,
          sourceUpdatedAt: parsed.sourceUpdatedAt || null,
          ...(parsed.sourceReportedCount
            ? { sourceReportedCount: parsed.sourceReportedCount }
            : {}),
          ...(parsed.coverage === 'limit_reached' ? { coverage: parsed.coverage } : {}),
          ...(parsed.partial === true ? { partial: true } : {}),
          items,
          status: items.length ? 'ok' : 'empty',
          stale: false,
          cache: {
            hit: false,
            expiresAt: new Date(this.now() + ttl).toISOString(),
            stale: false
          },
          error: null,
          warnings: parsed.warnings || [],
          contentAuthority: 'untrusted_source_data',
          fullTextVerified: false,
          sourceSha256: response.sha256 || hash(response.text || '')
        };
      if(source.id==='jinjiang-monthly') require('./jinjiang-dossier.cjs').remember(this.db,s);
      const result = this.projectSnapshot(s, false);
      return preview || temporary ? result : this.saveSnapshot(result, key);
    } catch (e) {
      if (this.closed) throw e;
      this.assertAccount(owner);
      const error = safeError(e);
      if (temporary && error.code === 'RESEARCH_SOURCE_KIND') {
        error.code = 'RESEARCH_RANKING_SERVICE_LEGACY';
        error.message = '当前服务器还不支持此平台榜单。可先打开来源网页查看。';
      }
      const old = previous?.items?.length ? previous : null,
        s = {
          ...ownership,
          schema: 'shengjiang.research-snapshot.v1',
          id: 'research-' + crypto.randomUUID(),
          ...q,
          query: copy(q),
          ...(old?.boardKind === douyin.KIND ? { boardKind: old.boardKind, collectionMethod: old.collectionMethod,
            sourcePageUrl: old.sourcePageUrl } : {}),
          sourceName: old?.sourceName || resolvedSource.name,
          ...(old?.resolvedSourceId ? { resolvedSourceId: old.resolvedSourceId } : {}),
          platform: source.platform,
          sourceUrl: old?.sourceUrl || sourceUrl,
          origin:
            old?.origin ||
            resolvedSource.origin ||
            (source.id === 'rss-account' ? 'third_party' : 'official'),
          fetchedAt: old?.fetchedAt || null,
          collectedAt: old?.collectedAt || at,
          attemptedAt: at,
          sourceUpdatedAt: old?.sourceUpdatedAt || null,
          ...(old?.sourceReportedCount ? { sourceReportedCount: old.sourceReportedCount } : {}),
          ...(old?.coverage === 'limit_reached' ? { coverage: old.coverage } : {}),
          ...(old?.partial === true ? { partial: true } : {}),
          items: old ? copy(old.items) : [],
          status: statusFor(e),
          stale: !!old,
          cache: { hit: false, expiresAt: old?.cache.expiresAt || at, stale: !!old },
          retryAfter: new Date(this.now() + 60000).toISOString(),
          error,
          warnings: [
            source.description,
            ...(old ? ['本次读取失败，显示上次成功快照；采集时间没有刷新，不能称实时。'] : [])
          ],
          contentAuthority: 'untrusted_source_data',
          fullTextVerified: false,
          sourceSha256: old?.sourceSha256 || null
        };
      return preview || temporary
        ? publicServiceMetadata(s)
        : this.saveSnapshot(publicServiceMetadata(s), key);
    }
  }
  async fetchOfficial(url, platform, owner = this.account(), registeredSource = false) {
    try {
      return await this.fetchOwned(url, owner, registeredSource);
    } catch (e) {
      if (
        owner === PUBLIC_PREVIEW ||
        typeof this.browserFetcher !== 'function' ||
        !['qimao', 'qidian', 'fanqie', 'jinjiang', 'zongheng', 'faloo'].includes(platform) ||
        ![
          'RESEARCH_HTTP',
          'RESEARCH_NETWORK',
          'RESEARCH_TIMEOUT',
          'RESEARCH_SOURCE_ERROR',
          'RESEARCH_LOGIN_REQUIRED'
        ].includes(e.code)
      )
        throw e;
      let supported = false;
      try {
        supported = require('./platform-browser.cjs').platformFor(url).id === platform;
      } catch {}
      if (!supported) throw e;
      this.assertAccount(owner);
      const response = await this.browserFetcher(publicUrl(url).href);
      this.assertAccount(owner);
      return response;
    }
  }
  async publicSource(source, url, owner = this.account()) {
    try {
      const registeredSource = source.type === 'ranking' && url === source.url;
      const response = await (source.parser === 'qidian'
        ? this.fetchOwned(url, owner, registeredSource)
        : this.fetchOfficial(url, source.platform, owner, registeredSource));
      return { response, parsed: parse(source, response) };
    } catch (e) {
      if (
        owner === PUBLIC_PREVIEW &&
        source.id === 'qimao-public' &&
        typeof this.publicQimaoRanking === 'function' &&
        !this.closed
      ) {
        const response = await this.publicQimaoRanking();
        return { response, parsed: parse(source, response) };
      }
      if (
        source.parser !== 'qidian' ||
        ![
          'RESEARCH_HTTP',
          'RESEARCH_NETWORK',
          'RESEARCH_TIMEOUT',
          'RESEARCH_LOGIN_REQUIRED',
          'RESEARCH_PARSE',
          'RESEARCH_SOURCE_ERROR'
        ].includes(e.code)
      )
        throw e;
      const response = await this.fetchOfficial(
        QIDIAN_MOBILE_RANK_URL,
        'qidian',
        owner,
        true
      );
      return { response, parsed: parse({ ...source, parser: 'qidian-mobile' }, response) };
    }
  }
  async bilibiliAccount(q, owner = this.account()) {
    const cardResponse = await this.fetchOwned(
        'https://api.bilibili.com/x/web-interface/card?mid=' + q.accountId,
        owner
      ),
      card = json(cardResponse.text);
    if (card.code !== 0 || !card.data?.card?.name)
      fail('RESEARCH_LOGIN_REQUIRED', '未取得B站公开账号信息。');
    let archive;
    try {
      const r = await this.fetchOwned(
        'https://api.bilibili.com/x/space/arc/search?mid=' + q.accountId + '&ps=30&pn=1',
        owner
      );
      const d = json(r.text);
      if (d.code === 0 && Array.isArray(d.data?.list?.vlist))
        archive = {
          response: r,
          parsed: {
            items: normalize(biliRows(d.data.list.vlist), 'https://www.bilibili.com/'),
            warnings: ['账号公开作品第一页，移出当前窗口不等于删除。'],
            sourceUpdatedAt: null
          }
        };
    } catch {}
    if (archive) return archive;
    const r = await this.fetchOwned(
        'https://api.bilibili.com/x/web-interface/search/all/v2?keyword=' +
          encodeURIComponent(card.data.card.name),
        owner
      ),
      d = json(r.text);
    if (d.code !== 0) fail('RESEARCH_LOGIN_REQUIRED', 'B站账号列表与公开搜索受限，未使用Cookie。');
    const list = d.data?.result?.find((g) => g.result_type === 'video')?.data;
    if (!Array.isArray(list)) fail('RESEARCH_PARSE', 'B站账号搜索未取得作品结构。');
    const own = list.filter((v) => String(v.mid) === q.accountId);
    if (!own.length)
      fail(
        'RESEARCH_LOGIN_REQUIRED',
        'B站账号作品接口需要验证，当前公开搜索未取得本账号作品，不能判定账号没有作品。'
      );
    return {
      response: r,
      parsed: {
        items: normalize(biliRows(own), 'https://www.bilibili.com/'),
        warnings: [
          '账号作品接口受限，本次改用公开搜索并严格匹配作者UID；仅当前搜索页有限覆盖，不代表完整账号或最新全部作品。',
          '移出结果窗口不等于作者删除作品。'
        ],
        sourceUpdatedAt: null
      }
    };
  }
  list(args = {}) {
    if (args.kind !== undefined && !KINDS.includes(args.kind))
      fail('RESEARCH_ARGUMENT', '情报类型不正确。');
    const limit = args.limit === undefined ? 30 : Number(args.limit),
      offset = args.offset === undefined ? 0 : Number(args.offset);
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      fail('RESEARCH_ARGUMENT', '记录数应为1—100，起始位置必须为非负整数。');
    const owner = this.account(false);
    const clauses = [
        "(json_extract(json,'$.ownerAccountId')=? OR json_extract(json,'$.ownerAccountId') IS NULL)"
      ],
      values = [owner];
    if (args.kind) {
      clauses.push('kind=?');
      values.push(args.kind);
    }
    if (args.sourceId) {
      clauses.push('source_id=?');
      values.push(text(args.sourceId, '来源', 100));
    }
    const query = this.db.prepare(
        'SELECT json FROM research_snapshots WHERE ' +
          clauses.join(' AND ') +
          ' ORDER BY rowid DESC'
      ),
      rows = [];
    let matched = 0;
    for (const row of query.iterate(...values)) {
      const value = JSON.parse(row.json);
      if (isRetiredWechatRanking(value) || isRetiredAdxRanking(value)) continue;
      if (matched++ < offset) continue;
      rows.push(this.projectSnapshot(value, true));
      if (rows.length > limit) break;
    }
    return {
      items: rows.slice(0, limit),
      hasMore: rows.length > limit,
      nextOffset: offset + Math.min(rows.length, limit)
    };
  }

  importSnapshot(args) {
    const owner = this.account();
    assertResearchSourceAvailable(args);
    assertNoCredentials(args);
    if (!KINDS.includes(args.kind) || !Array.isArray(args.items) || args.items.length > 500)
      fail('RESEARCH_IMPORT', '请选择类型并提供不超过500条的items数组。');
    const source = args.sourceId ? SOURCES.find((s) => s.id === args.sourceId) : null;
    if ((args.sourceId && !source) || (source && source.kind !== args.kind))
      fail('RESEARCH_SOURCE_KIND', '导入来源与类型不一致。');
    const sourceUrl = args.sourceUrl ? publicUrl(args.sourceUrl).href : source?.url || null;
    if (JSON.stringify(args.items).length > 2 * 1024 * 1024)
      fail('RESEARCH_IMPORT', '导入材料超过2MB上限。');
    for (const row of args.items)
      if (row?.url) {
        const url = text(row.url, '条目URL', 4096);
        publicUrl(url.startsWith('http:') ? url.replace(/^http:/, 'https:') : url);
      }
    const items = normalize(args.items, sourceUrl || undefined, true);
    if (args.items.length && !items.length) fail('RESEARCH_IMPORT', '材料缺少可用的标题。');
    const at = this.stamp(),
      sourcePublishedAt = args.sourcePublishedAt ? date(args.sourcePublishedAt) : null;
    if (args.sourcePublishedAt && !sourcePublishedAt) fail('RESEARCH_IMPORT', '来源日期无效。');
    const s = {
      ownerAccountId: owner,
      schema: 'shengjiang.research-snapshot.v1',
      id: 'research-' + crypto.randomUUID(),
      kind: args.kind,
      mode: 'import',
      sourceId: source?.id || 'user-import',
      sourceName: clean(args.label || source?.name || '用户提供材料', 200),
      platform: source?.platform || 'import',
      sourceUrl,
      origin: 'user_import',
      fetchedAt: at,
      collectedAt: at,
      attemptedAt: at,
      sourceUpdatedAt: sourcePublishedAt,
      items,
      status: items.length ? 'ok' : 'empty',
      stale: false,
      cache: { hit: false, expiresAt: new Date(this.now() + this.ttl).toISOString(), stale: false },
      error: null,
      warnings: [
        '用户导入材料，未在线核验来源、完整性或实际排名；导入时间不等于榜单统计时间。',
        ...(!sourceUrl || items.some((i) => !i.url)
          ? ['部分材料没有公开链接，不能声称已经在线核验。']
          : [])
      ],
      contentAuthority: 'untrusted_source_data',
      fullTextVerified: false,
      sourceSha256: hash(JSON.stringify(args.items))
    };
    return this.saveSnapshot(s, 'import-' + s.id);
  }
  watches(args = {}) {
    const owner = this.account(false);
    return {
      items: this.db
        .prepare(
          "SELECT json FROM research_watches WHERE json_extract(json,'$.ownerAccountId')=? OR json_extract(json,'$.ownerAccountId') IS NULL ORDER BY rowid DESC"
        )
        .all(owner)
        .map((r) => JSON.parse(r.json))
        .filter(
          (w) =>
            !isRetiredWechatRanking(w) &&
            !isRetiredAdxRanking(w) &&
            (!args.kind || w.kind === args.kind)
        )
        .map((w) => this.legacyView(w))
    };
  }
  dispatch(command, args = {}) {
    if (this.closed) fail('RESEARCH_CLOSED', '情报服务已关闭。');
    if (!args || typeof args !== 'object' || Array.isArray(args))
      fail('RESEARCH_ARGUMENT', '情报参数必须是对象。');
    switch (command) {
      case 'research.reference.save':
        return this.references.save(args);
      case 'research.reference.remove':
        return this.references.remove(args.link);
      case 'research.reference.resolve':
        return this.references.resolve(args.link);
      case 'research.reference.list':
        return this.references.list(args);
      case 'research.catalog':
        return this.catalog();
      case 'research.query':
        return this.track(this.query(args));
      case 'research.get':
        return this.getSnapshot(args.id || args.snapshotId);
      case 'research.list':
        return this.list(args);
      case 'research.import':
        return this.importSnapshot(args);
      default:
        fail('RESEARCH_COMMAND', '未知情报操作。');
    }
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    clearInterval(this.timer);
    this.transport.close();
    this.closePromise = (async () => {
      await Promise.allSettled([...this.active, ...this.busy.values()]);
      this.officialRankingCache.clear();
      this.db.close();
    })();
    return this.closePromise;
  }
}
module.exports = {
  ResearchHub,
  HUB_COMMANDS,
  isRetiredWechatRanking,
  assertResearchSourceAvailable
};
