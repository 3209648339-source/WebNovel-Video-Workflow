'use strict';
// Main-process only. Platform cookies stay inside isolated Chromium partitions.
const crypto = require('node:crypto');
const { ResearchService, normalizeUrl } = require('./research.cjs');
const {
  QIMAO_DISTRIBUTION_ORIGIN,
  QIMAO_BOARD_URL,
  readVisibleQimaoBoard,
  normalizeQimaoBoard
} = require('./research-qimao-board.cjs');
const {
  DISTRIBUTION_SOURCES,
  readVisibleDistributionBoard,
  normalizeDistributionBoard
} = require('./research-distribution-board.cjs');
const ownerSource = (id) =>
  id.startsWith('owner-distribution-')
    ? DISTRIBUTION_SOURCES[id.slice('owner-distribution-'.length)]
    : null;
const QIMAO_PUBLIC_RANKING = 'https://www.qimao.com/paihang/';
const { shortPageUrl: NOVELCATCH_PUBLIC_SHORT } = require('./assistant-market-novelcatch-public.cjs');
const PUBLIC_NOVELCATCH = 'novelcatch-public';
const OWNER_QIMAO = 'owner-qimao';
const OWNER_QIMAO_PLATFORM = {
  name: '七猫跑量榜单',
  domains: ['new-media-fx.qimao.com', 'cdn-front.qimao.com', 'qmstatic.com']
};
const PLATFORMS = {
  douyin: {
    name: '抖音',
    url: 'https://www.douyin.com/',
    domains: [
      'douyin.com',
      'douyinvod.com',
      'zjcdn.com',
      'douyinpic.com',
      'byteimg.com',
      'bytedance.com',
      'bytedance.net',
      'pstatp.com',
      'bytecdn.cn',
      'ibytedtos.com',
      'snssdk.com'
    ]
  },
  xiaohongshu: {
    name: '小红书',
    url: 'https://www.xiaohongshu.com/explore',
    domains: ['xiaohongshu.com', 'xhscdn.com', 'xhslink.com', 'xhsimg.com']
  },
  weibo: {
    name: '微博',
    url: 'https://weibo.com/',
    domains: ['weibo.com', 'weibo.cn', 'sina.com.cn', 'sinaimg.cn', 'sinajs.cn']
  },
  zhihu: { name: '知乎', url: 'https://www.zhihu.com/', domains: ['zhihu.com', 'zhimg.com'] },
  bilibili: {
    name: 'B站',
    url: 'https://www.bilibili.com/',
    domains: [
      'bilibili.com',
      'bilibili.tv',
      'bilivideo.com',
      'hdslb.com',
      'biliapi.net',
      'biliapi.com'
    ]
  },
  toutiao: {
    name: '今日头条',
    url: 'https://www.toutiao.com/',
    domains: ['toutiao.com', 'snssdk.com', 'pstatp.com', 'byteimg.com', 'bytedance.com']
  },
  kuaishou: {
    name: '快手',
    url: 'https://www.kuaishou.com/',
    domains: ['kuaishou.com', 'gifshow.com', 'ksapisrv.com', 'kwimgs.com', 'kwaicdn.com']
  },
  qimao: {
    name: '七猫',
    url: 'https://www.qimao.com/shuku/',
    domains: ['qimao.com', 'qmstatic.com']
  },
  qidian: {
    name: '起点',
    url: 'https://www.qidian.com/rank/recom/',
    domains: ['qidian.com', 'qdmm.com', 'qidianimg.com', 'qpic.cn']
  }
};
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const PAGE_DOMAINS = {
  douyin: ['douyin.com'],
  xiaohongshu: ['xiaohongshu.com', 'xhslink.com'],
  weibo: ['weibo.com', 'weibo.cn', 'sina.com.cn'],
  zhihu: ['zhihu.com'],
  bilibili: ['bilibili.com'],
  toutiao: ['toutiao.com'],
  kuaishou: ['kuaishou.com'],
  qimao: ['qimao.com'],
  qidian: ['qidian.com', 'qdmm.com']
};
function matches(host, domains) {
  return domains.some((d) => host === d || host.endsWith('.' + d));
}
function platformFor(value, { loginNavigation = false } = {}) {
  let u;
  try {
    u = loginNavigation ? new URL(value) : normalizeUrl(value);
  } catch {
    fail('PLATFORM_URL', '平台地址无效或携带登录凭据。');
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port)
    fail('PLATFORM_URL', '只支持官方HTTPS平台页面。');
  for (const [id, p] of Object.entries(PLATFORMS))
    if (matches(u.hostname, PAGE_DOMAINS[id])) return { id, p, u };
  fail('PLATFORM_URL', '此网站未接入安全登录阅读。');
}
const READ_VISIBLE_PAGE = `(()=>{
 const visible=e=>!!e&&(e.getClientRects().length>0)&&getComputedStyle(e).visibility!=='hidden';
 const selectors=['article','[itemprop="articleBody"]','.RichContent-inner','.NoteContent','.note-content','.detail-desc','#detail-desc','.WB_text','.weibo-text','[class*="detail_wbtext"]'];
 const nodes=[...document.querySelectorAll(selectors.join(','))].filter(visible).map(e=>({e,text:e.innerText||''})).filter(x=>x.text.trim().length>=60);
 nodes.sort((a,b)=>b.text.length-a.text.length);const article=nodes[0];
 // A navigation/sidebar shell must not become article text merely by length.
 const text=article?article.text:'';
 return {title:document.title,text:text.slice(0,150000),truncated:text.length>150000,url:location.href,hasArticle:!!article,loginForm:[...document.querySelectorAll('input[type="password"]')].some(visible),pagePrompt:(document.body?.innerText||'').slice(0,3000)};
})()`;
function readablePage(result) {
  return (
    !!result.hasArticle &&
    !result.loginForm &&
    String(result.text || '').trim().length >= 60 &&
    !/^(?:登录|扫码登录|请登录|安全验证|访问验证|人机验证|sign in|log in|access denied|just a moment)/i.test(
      result.title || ''
    ) &&
    !/(?:登录后(?:查看|阅读)|登录即可查看|请先登录|注册或登录知乎|当前笔记暂时无法浏览)/.test(
      result.text || ''
    )
  );
}
function createPlatformBrowser({
  BrowserWindow,
  session,
  getAccountId = () => null,
  lookupImpl,
  disableDevTools = false,
  authorize,
  authorizeOwner,
  withCreationPermission
}) {
  const sessions = new Map(),
    windows = new Map(),
    windowLoads = new WeakMap(),
    opened = new Set(),
    pending = new Map(),
    dnsPending = new Map(),
    resolver = new ResearchService({ lookupImpl });
  let closed = false,
    lastScope;
  // Chromium owns the socket resolution. Coalesce only simultaneous validations;
  // never reuse a completed DNS result for a later browser request.
  function publicAddresses(u) {
    const key = u.hostname,
      active = dnsPending.get(key);
    if (active) return active;
    const promise = resolver.addresses(u, Date.now() + 8000);
    if (dnsPending.size >= 256) return promise;
    const tracked = promise.finally(() => {
      if (dnsPending.get(key) === tracked) dnsPending.delete(key);
    });
    dnsPending.set(key, tracked);
    return tracked;
  }
  function scope() {
    let id;
    try {
      id = getAccountId();
    } catch {}
    const next =
      typeof id === 'string' && id.length > 0 && id.length <= 200
        ? crypto.createHash('sha256').update(id).digest('hex').slice(0, 24)
        : null;
    if (lastScope !== undefined && lastScope !== next) {
      for (const w of windows.values()) if (!w.isDestroyed()) w.destroy();
      windows.clear();
      for (const [x, old] of pending)
        if (old !== next) {
          if (x.abort) x.abort();
          else if (!x.isDestroyed()) x.destroy();
        }
    }
    lastScope = next;
    return next;
  }
  function checkScope(expected) {
    if (closed) fail('PLATFORM_CLOSED', '软件正在关闭。');
    if (scope() !== expected)
      fail('PLATFORM_ACCOUNT_CHANGED', '软件账号已变化，已忽略上一个账号的平台读取结果。');
  }
  async function permit(account, check = authorize) {
    try {
      if (typeof check !== 'function') fail('MEMBERSHIP_REQUIRED', '请先登录并开通软件权限。');
      await check();
      checkScope(account);
    } catch (error) {
      const prefix = String(account || 'public') + ':';
      for (const [key, w] of windows)
        if (key.startsWith(prefix)) {
          if (!w.isDestroyed()) w.destroy();
          windows.delete(key);
        }
      for (const key of opened) if (key.startsWith(prefix)) opened.delete(key);
      for (const [x, owner] of pending)
        if (owner === account) {
          if (x.abort) x.abort();
          else if (!x.isDestroyed()) x.destroy();
        }
      throw error;
    }
  }
  const keyFor = (id, account) => String(account || 'public') + ':' + id;
  const browserPlatform = (id) =>
    id === PUBLIC_NOVELCATCH
      ? { domains: ['novelcatch.com'] }
      : id === OWNER_QIMAO
        ? OWNER_QIMAO_PLATFORM
        : ownerSource(id) || PLATFORMS[id];
  const acceptsNavigation = (id, url) =>
    id === OWNER_QIMAO
      ? new URL(url).origin === QIMAO_DISTRIBUTION_ORIGIN
      : ownerSource(id)
        ? (() => {
            const u = new URL(url);
            return (
              u.protocol === 'https:' &&
              !u.username &&
              !u.password &&
              !u.port &&
              matches(u.hostname, ownerSource(id).pageDomains)
            );
          })()
        : platformFor(url, { loginNavigation: true }).id === id;
  function getSession(id, account = null) {
    const key = keyFor(id, account);
    if (sessions.has(key)) return sessions.get(key);
    const p = browserPlatform(id);
    if (!p) fail('PLATFORM_ID', '未接入此平台。');
    const s = session.fromPartition(
      account ? 'persist:mobi-research-' + account + '-' + id : 'mobi-research-public-' + id
    );
    s.setPermissionRequestHandler((wc, permission, cb) => cb(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (event, item) => {
      event.preventDefault();
      item.cancel();
    });
    s.webRequest.onBeforeRequest((details, cb) => {
      let u;
      try {
        u = new URL(details.url);
        if (
          !['https:', 'wss:'].includes(u.protocol) ||
          u.username ||
          u.password ||
          u.port ||
          !matches(u.hostname, p.domains)
        )
          return cb({ cancel: true });
        if (id === PUBLIC_NOVELCATCH && u.href !== NOVELCATCH_PUBLIC_SHORT)
          return cb({ cancel: true });
        if (id !== PUBLIC_NOVELCATCH && details.resourceType === 'mainFrame' && !acceptsNavigation(id, u.href))
          return cb({ cancel: true });
      } catch {
        return cb({ cancel: true });
      }
      publicAddresses(u).then(
        () => cb({ cancel: closed || (!!account && scope() !== account) }),
        () => cb({ cancel: true })
      );
    });
    sessions.set(key, s);
    return s;
  }
  function makeWindow(id, visible, account) {
    const w = new BrowserWindow({
      show: visible,
      width: 1150,
      height: 820,
      title: browserPlatform(id).name + ' · 平台登录与阅读',
      autoHideMenuBar: true,
      webPreferences: {
        session: getSession(id, account),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        devTools: !disableDevTools
      }
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const navigation = (event, url) => {
      try {
        if (!acceptsNavigation(id, url) || scope() !== account) event.preventDefault();
      } catch {
        event.preventDefault();
      }
    };
    w.webContents.on('will-navigate', navigation);
    w.webContents.on('will-redirect', navigation);
    w.webContents.on('will-attach-webview', (event) => event.preventDefault());
    return w;
  }
  async function openLoginWindow(id, account, url, { check, code, message }) {
    const key = keyFor(id, account);
    let win = windows.get(key);
    if (!win || win.isDestroyed()) {
      const created = makeWindow(id, true, account);
      win = created;
      windows.set(key, created);
      created.on('closed', () => {
        if (windows.get(key) === created) windows.delete(key);
      });
      const loading = Promise.resolve()
        .then(() => created.loadURL(url))
        .catch(() => {
          if (!created.isDestroyed()) created.destroy();
          checkScope(account);
          fail(code, message);
        })
        .finally(() => windowLoads.delete(created));
      windowLoads.set(created, loading);
    }
    await windowLoads.get(win);
    await permit(account, check);
    if (win.isDestroyed()) fail(code, message);
    win.show();
    win.focus();
  }
  async function ownerQimao(openWindow) {
    if (closed) fail('PLATFORM_CLOSED', '软件正在关闭。');
    if (typeof authorizeOwner !== 'function') fail('ADMIN_REQUIRED', '请使用本机开发者管理端。');
    const account = scope();
    await permit(account, authorizeOwner);
    if (!account) fail('PLATFORM_ACCOUNT_REQUIRED', '请先登录本机开发者账号。');
    const key = keyFor(OWNER_QIMAO, account);
    if (openWindow) {
      await openLoginWindow(OWNER_QIMAO, account, QIMAO_BOARD_URL, {
        check: authorizeOwner,
        code: 'DISTRIBUTION_BOARD_UNAVAILABLE',
        message: '七猫跑量榜页面暂时无法打开，请重试。'
      });
      return { opened: true };
    }
    const w = windows.get(key);
    if (!w || w.isDestroyed())
      fail('DISTRIBUTION_WINDOW_REQUIRED', '先打开七猫读取窗口，再读取当前榜单页。');
    const contents = w.webContents;
    const url = contents.getURL();
    if (
      windowLoads.has(w) ||
      !url ||
      !acceptsNavigation(OWNER_QIMAO, url) ||
      contents.isLoadingMainFrame()
    )
      fail('DISTRIBUTION_BOARD_LOADING', '七猫窗口正在加载，请稍后重读。');
    const snapshot = await contents.executeJavaScript(
      '(' + readVisibleQimaoBoard.toString() + ')()'
    );
    await permit(account, authorizeOwner);
    if (w.isDestroyed() || contents.getURL() !== url)
      fail('DISTRIBUTION_BOARD_LOADING', '七猫榜单页面已变化，请读取当前页。');
    return normalizeQimaoBoard(snapshot);
  }
  async function ownerDistribution({ sourceId } = {}, openWindow) {
    const source = Object.hasOwn(DISTRIBUTION_SOURCES, sourceId)
      ? DISTRIBUTION_SOURCES[sourceId]
      : null;
    if (!source) fail('RESEARCH_SOURCE', '请选择已配置的授权榜单。');
    if (closed) fail('PLATFORM_CLOSED', '软件正在关闭。');
    if (typeof authorizeOwner !== 'function') fail('ADMIN_REQUIRED', '请使用本机开发者管理端。');
    const account = scope();
    await permit(account, authorizeOwner);
    if (!account) fail('PLATFORM_ACCOUNT_REQUIRED', '请先登录本机开发者账号。');
    const id = 'owner-distribution-' + sourceId,
      key = keyFor(id, account);
    if (openWindow) {
      await openLoginWindow(id, account, source.url, {
        check: authorizeOwner,
        code: 'DISTRIBUTION_BOARD_UNAVAILABLE',
        message: source.name + '页面暂时无法打开，请重试。'
      });
      return { sourceId, opened: true };
    }
    const w = windows.get(key);
    if (!w || w.isDestroyed())
      fail('DISTRIBUTION_WINDOW_REQUIRED', '先打开原站窗口，完成登录和榜单筛选后查询。');
    const contents = w.webContents,
      url = contents.getURL();
    if (windowLoads.has(w) || !url || !acceptsNavigation(id, url) || contents.isLoadingMainFrame())
      fail('DISTRIBUTION_BOARD_LOADING', '原站窗口正在加载，请稍后查询。');
    const snapshot = await contents.executeJavaScript(
      '(' + readVisibleDistributionBoard.toString() + ')(' + JSON.stringify(sourceId) + ')'
    );
    await permit(account, authorizeOwner);
    if (w.isDestroyed() || contents.getURL() !== url)
      fail('DISTRIBUTION_BOARD_LOADING', '原站页面已变化，请查询当前页。');
    return normalizeDistributionBoard(snapshot, sourceId, url);
  }
  async function open({ platform }) {
    if (closed) fail('PLATFORM_CLOSED', '软件正在关闭。');
    if (!Object.hasOwn(PLATFORMS, platform)) fail('PLATFORM_ID', '未接入此平台。');
    const account = scope();
    await permit(account);
    if (!account)
      fail('PLATFORM_ACCOUNT_REQUIRED', '请先登录并开通软件账号，再打开独立的平台登录窗口。');
    const key = keyFor(platform, account);
    await openLoginWindow(platform, account, PLATFORMS[platform].url, {
      code: 'PLATFORM_OPEN_FAILED',
      message: PLATFORMS[platform].name + '页面暂时无法打开，请重试。'
    });
    checkScope(account);
    opened.add(key);
    return {
      platform,
      opened: true,
      message:
        '请在平台窗口自行登录。登录仅保存在当前软件账号的本机独立空间，不导出或上传Cookie。完成后回到软件重新读取链接。'
    };
  }
  async function fetcher(value, { anonymousRanking = false, signal } = {}) {
    if (closed) fail('PLATFORM_CLOSED', '软件正在关闭。');
    signal?.throwIfAborted();
    const novelcatch = anonymousRanking && value === NOVELCATCH_PUBLIC_SHORT;
    const lookup = novelcatch
      ? (target) => {
          if (target !== NOVELCATCH_PUBLIC_SHORT) fail('PLATFORM_URL', '公开短篇页地址无效。');
          return { id: PUBLIC_NOVELCATCH, u: new URL(target) };
        }
      : platformFor;
    const label = novelcatch ? 'NovelCatch 公开短篇页' : '七猫公开榜页';
    const account = scope(),
      { id, u } = lookup(value);
    const checkAccess = anonymousRanking ? () => checkScope(account) : () => permit(account);
    await checkAccess();
    const useSession = !anonymousRanking && account && opened.has(keyFor(id, account));
    const s = getSession(id, useSession ? account : null),
      controller = new AbortController();
    pending.set(controller, account);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, anonymousRanking ? 8000 : 25000);
    try {
      let target = u.href;
      for (let i = 0; i < 4; i++) {
        checkScope(account);
        const current = lookup(target);
        await resolver.addresses(current.u, Date.now() + 8000);
        await checkAccess();
        const r = await s.fetch(target, {
          method: 'GET',
          redirect: 'manual',
          ...(anonymousRanking ? { credentials: 'omit', cache: 'no-store' } : {}),
          signal: controller.signal
        });
        if ([301, 302, 303, 307, 308].includes(r.status)) {
          if (anonymousRanking) {
            await r.body?.cancel();
            fail('PLATFORM_REDIRECT', label + '发生跳转，未继续读取。');
          }
          const location = r.headers.get('location');
          if (!location || location.length > 4096) fail('PLATFORM_REDIRECT', '平台跳转地址无效。');
          const next = new URL(location, target);
          if (platformFor(next.href).id !== id) fail('PLATFORM_REDIRECT', '跨平台跳转已阻止。');
          await r.body?.cancel();
          target = next.href;
          continue;
        }
        if (!r.ok)
          fail(
            'PLATFORM_HTTP',
            anonymousRanking
              ? label + '返回 HTTP ' + r.status + '。'
              : '平台读取失败（HTTP ' + r.status + '），请在平台窗口检查登录或验证。'
          );
        const ct = r.headers.get('content-type') || '';
        const contentType = novelcatch
          ? /^(?:text\/html|application\/xhtml\+xml)(?:;|\s|$)/i
          : /^(?:text\/(?:html|plain)|application\/(?:json|xhtml\+xml))(?:;|\s|$)/i;
        if (!contentType.test(ct))
          fail('PLATFORM_CONTENT_TYPE', '此链接不是可阅读页面。');
        const reader = r.body.getReader(),
          chunks = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 4 * 1024 * 1024) {
            await reader.cancel();
            fail('PLATFORM_SIZE', '页面超过4MiB，未作完整读取。');
          }
          chunks.push(Buffer.from(value));
        }
        await checkAccess();
        const buffer = Buffer.concat(chunks),
          sample = buffer.subarray(0, 8192).toString('latin1'),
          charset =
            ct.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1] ||
            sample.match(/<meta[^>]+charset\s*=\s*["']?([^\s"'/>;]+)/i)?.[1] ||
            'utf-8';
        return {
          text: new TextDecoder(charset, { fatal: true }).decode(buffer),
          contentType: ct,
          bytes: size,
          url: target,
          status: r.status,
          sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
          access: useSession ? 'local_browser_session' : 'public_chromium',
          fullTextVerified: false
        };
      }
      fail('PLATFORM_REDIRECT', '平台跳转次数过多。');
    } catch (e) {
      checkScope(account);
      if (
        e.code?.startsWith('PLATFORM_') ||
        e.code?.startsWith('RESEARCH_') ||
        e.code?.startsWith('MEMBERSHIP_') ||
        e.code?.startsWith('SESSION_')
      )
        throw e;
      fail(
        controller.signal.aborted ? 'PLATFORM_TIMEOUT' : 'PLATFORM_FETCH',
        anonymousRanking
          ? label + '读取中断，请稍后重试。'
          : '平台页面读取中断，请稍后重试或在平台窗口检查。'
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      pending.delete(controller);
    }
  }
  async function read({ url }) {
    if (closed) fail('PLATFORM_CLOSED', '软件正在关闭。');
    const account = scope(),
      { id, u } = platformFor(url);
    await permit(account);
    if (!account || !opened.has(keyFor(id, account)))
      fail('PLATFORM_LOGIN_REQUIRED', '请先打开当前账号的平台登录窗口，再读取需要登录的链接。');
    const w = makeWindow(id, false, account);
    pending.set(w, account);
    const timer = setTimeout(() => {
      if (!w.isDestroyed()) w.destroy();
    }, 30000);
    try {
      await resolver.addresses(u, Date.now() + 8000);
      await permit(account);
      await w.loadURL(u.href);
      let result;
      for (let attempt = 0; attempt < 8; attempt++) {
        checkScope(account);
        result = await w.webContents.executeJavaScript(READ_VISIBLE_PAGE, false);
        if (platformFor(result.url, { loginNavigation: true }).id !== id)
          fail('PLATFORM_REDIRECT', '读取页面离开原平台。');
        if (
          readablePage(result) ||
          result.loginForm ||
          /^(?:登录|扫码登录|请登录|安全验证|访问验证|人机验证)/.test(result.title || '')
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      await permit(account);
      const readable = readablePage(result);
      return {
        title: result.title,
        text: readable ? result.text : '',
        url: result.url,
        truncated: result.truncated,
        articleContent: readable,
        hasArticle: result.hasArticle,
        requiresInteraction: !!result.loginForm || !readable,
        access: 'local_browser_session',
        readable,
        fullTextVerified: false,
        warning: readable
          ? '仅提取当前页面可见正文；动态加载、展开内容和视频声音可能未包含。'
          : '当前页面需要登录、验证或尚未显示可读正文，请在平台窗口完成后重试。'
      };
    } catch (e) {
      checkScope(account);
      if (
        e.code?.startsWith('PLATFORM_') ||
        e.code?.startsWith('RESEARCH_') ||
        e.code?.startsWith('MEMBERSHIP_') ||
        e.code?.startsWith('SESSION_')
      )
        throw e;
      fail(
        w.isDestroyed() ? 'PLATFORM_TIMEOUT' : 'PLATFORM_READ',
        '平台尚未显示可读正文，请在平台窗口完成登录或验证后重试。'
      );
    } finally {
      clearTimeout(timer);
      pending.delete(w);
      if (!w.isDestroyed()) w.destroy();
    }
  }
  const guarded = (operation) => {
    if (typeof withCreationPermission !== 'function')
      fail('MEMBERSHIP_REQUIRED', '平台操作必须绑定当前软件授权会话。');
    return withCreationPermission(operation, { verifyAfter: true });
  };
  return {
    ownerDistributionOpen: (args) => ownerDistribution(args, true),
    ownerDistributionRead: (args) => ownerDistribution(args, false),
    ownerQimaoOpen: () => ownerQimao(true),
    ownerQimaoRead: () => ownerQimao(false),
    open: (args) => guarded(() => open(args)),
    fetcher: (value) => guarded(() => fetcher(value)),
    // The official board can send malformed HTTP/1.1 headers. Allow only this
    // fixed URL through Chromium's anonymous GET when the strict client fails.
    publicQimaoRanking: () => fetcher(QIMAO_PUBLIC_RANKING, { anonymousRanking: true }),
    publicNovelCatchShortPage: (signal) =>
      fetcher(NOVELCATCH_PUBLIC_SHORT, { anonymousRanking: true, signal }),
    read: (args) => guarded(() => read(args)),
    list: () => {
      const account = scope();
      return {
        platforms: Object.entries(PLATFORMS).map(([id, p]) => ({
          id,
          name: p.name,
          windowOpen: !!windows.get(keyFor(id, account)),
          sessionOpened: !!account && opened.has(keyFor(id, account))
        })),
        privacy:
          '平台登录按软件账号保存在本机独立浏览器空间，不导出Cookie。登录不保证能访问所有内容。'
      };
    },
    close() {
      closed = true;
      for (const x of pending.keys()) {
        if (x.abort) x.abort();
        else if (!x.isDestroyed()) x.destroy();
      }
      for (const w of windows.values()) if (!w.isDestroyed()) w.destroy();
    }
  };
}
module.exports = { createPlatformBrowser, PLATFORMS, platformFor, readablePage };
