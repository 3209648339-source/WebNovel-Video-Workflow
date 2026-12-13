'use strict';

const { createHash } = require('node:crypto');
const { ResearchService, normalizeUrl } = require('./research.cjs');
const { PLATFORMS } = require('./platform-browser.cjs');

// Exact hosts for documents. CDN suffixes are only allowed for subresources.
const SITES = {
  x: [
    ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'],
    ['twimg.com', 'api.x.com', 'api.twitter.com']
  ],
  youtube: [
    ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'charts.youtube.com'],
    ['ytimg.com', 'googlevideo.com', 'gstatic.com', 'yt3.ggpht.com', 'youtubei.googleapis.com']
  ],
  tiktok: [
    ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
    ['tiktokcdn.com', 'tiktokv.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'byteoversea.com']
  ],
  reddit: [
    ['reddit.com', 'www.reddit.com', 'old.reddit.com'],
    ['redditstatic.com', 'redditmedia.com', 'redd.it']
  ],
  douyin: [
    ['douyin.com', 'www.douyin.com', 'm.douyin.com', 'v.douyin.com'],
    PLATFORMS.douyin.domains
  ],
  bilibili: [
    ['bilibili.com', 'www.bilibili.com', 'm.bilibili.com', 'space.bilibili.com', 'b23.tv'],
    PLATFORMS.bilibili.domains
  ],
  weibo: [
    ['weibo.com', 'www.weibo.com', 's.weibo.com', 'm.weibo.cn', 'passport.weibo.com'],
    PLATFORMS.weibo.domains
  ],
  zhihu: [
    ['zhihu.com', 'www.zhihu.com', 'zhuanlan.zhihu.com', 'story.zhihu.com'],
    PLATFORMS.zhihu.domains
  ],
  toutiao: [
    ['toutiao.com', 'www.toutiao.com', 'm.toutiao.com'],
    [
      ...PLATFORMS.toutiao.domains,
      'lf-dw.toutiaostatic.com',
      'unpkg.byted-static.com',
      'toutiaoimg.com',
      'bytednsdoc.com',
      'douyinstatic.com',
      'bytescm.com',
      'bytetos.com',
      'lf-security.bytegoofy.com',
      'lf-tt-sourcecdn-tos.bytegecko.com'
    ]
  ],
  xiaohongshu: [
    ['xiaohongshu.com', 'www.xiaohongshu.com', 'xhslink.com'],
    PLATFORMS.xiaohongshu.domains
  ],
  kuaishou: [['kuaishou.com', 'www.kuaishou.com', 'v.kuaishou.com'], PLATFORMS.kuaishou.domains],
  fanqie: [
    ['fanqienovel.com', 'www.fanqienovel.com'],
    ['fanqienovel.com', 'pstatp.com', 'byteimg.com', 'zjcdn.com']
  ],
  shuqi: [['www.shuqi.com','t.shuqi.com'], ['shuqi.com','shuqireader.com','11222.cn','g.alicdn.com']],
  qimao: [['qimao.com', 'www.qimao.com'], PLATFORMS.qimao.domains],
  qidian: [['qidian.com', 'www.qidian.com', 'm.qidian.com'], PLATFORMS.qidian.domains],
  jinjiang: [['jjwxc.net', 'www.jjwxc.net', 'wap.jjwxc.net'], ['jjwxc.net']],
  faloo: [['b.faloo.com', 'wap.faloo.com', 'www.faloo.com'], ['faloo.com']],
  zongheng: [
    ['zongheng.com', 'www.zongheng.com', 'm.zongheng.com', 'search.zongheng.com'],
    ['zongheng.com']
  ],
  heiyan: [['heiyan.com', 'www.heiyan.com', 'm.heiyan.com'], ['heiyan.com']],
  wechat: [['mp.weixin.qq.com'], ['res.wx.qq.com', 'qpic.cn', 'qlogo.cn']],
  baidu: [
    ['baidu.com', 'www.baidu.com', 'm.baidu.com', 'top.baidu.com', 'baike.baidu.com'],
    ['bdstatic.com', 'bdimg.com', 'baidu.com']
  ],
  bing: [
    ['bing.com', 'www.bing.com', 'cn.bing.com'],
    ['bing.com', 'microsoft.com', 'msn.com']
  ],
  so360: [
    ['so.com', 'www.so.com', 'm.so.com'],
    ['so.com', '360.cn', 'qhimg.com']
  ]
};
const SITE_BY_HOST = new Map(
  Object.entries(SITES).flatMap(([site, [pages]]) => pages.map((host) => [host, site]))
);
const ENGINES = {
  bing: ['https://cn.bing.com/search', 'q'],
  so360: ['https://www.so.com/s', 'q'],
  baidu: ['https://www.baidu.com/s', 'wd'],
  youtube: ['https://www.youtube.com/results', 'search_query']
};
const X_PAGE_CHECK_MS = 6000;

// Electron resolves loadURL after the document loads. X can render its own
// error screen later, so watch the initial DOM without collecting its contents.
function watchXPage(timeoutMs) {
  return new Promise((resolve) => {
    let timer;
    const observer = new MutationObserver(check);
    function finish(failed) {
      observer.disconnect();
      clearTimeout(timer);
      resolve(failed);
    }
    function check() {
      if (document.querySelector('input[autocomplete="username"], article[data-testid="tweet"]')) {
        finish(false);
        return;
      }
      const text = document.body?.innerText.trim().replace(/\s+/g, ' ') || '';
      if (
        /^(?:Something went wrong\.?|Something went wrong\. Try reloading\.?) (?:Home|Retry|Try again)$/i.test(
          text
        )
      )
        finish(true);
    }
    timer = setTimeout(() => finish(false), timeoutMs);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true
    });
    check();
  });
}

async function hasXPageError(contents) {
  let timer;
  try {
    return (
      (await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(1001, [
          { code: '(' + watchXPage.toString() + ')(' + X_PAGE_CHECK_MS + ')' }
        ]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, X_PAGE_CHECK_MS + 500, false);
        })
      ])) === true
    );
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function page(value) {
  const url = normalizeUrl(value);
  const site = SITE_BY_HOST.get(url.hostname);
  if (!site) fail('RESEARCH_BROWSER_SITE', '此来源请在系统浏览器打开。');
  return { site, url };
}

function supports(value) {
  try {
    page(value);
    return true;
  } catch {
    return false;
  }
}

function requestTarget(site, value, resourceType = 'mainFrame') {
  try {
    const target = new URL(value);
    const document = resourceType === 'mainFrame' || resourceType === 'subFrame';
    if (
      (target.protocol !== 'https:' && (document || target.protocol !== 'wss:')) ||
      target.username ||
      target.password ||
      target.port
    )
      return null;
    const [pages, assets] = SITES[site];
    if (pages.includes(target.hostname)) return target;
    // X's login form depends on these first-party onboarding requests.
    if (
      site === 'x' &&
      resourceType === 'xhr' &&
      target.protocol === 'https:' &&
      target.hostname === 'jf.x.com' &&
      (target.pathname === '/onboarding/web' || target.pathname.startsWith('/onboarding/web/'))
    )
      return target;
    if (
      !document &&
      assets.some((host) => target.hostname === host || target.hostname.endsWith('.' + host))
    )
      return target;
  } catch {}
  return null;
}

function createResearchBrowser({
  BrowserWindow,
  session,
  Menu,
  openExternal,
  getAccountId = () => null,
  lookupImpl,
  loadTimeoutMs = 20000
}) {
  const resolver = new ResearchService({ lookupImpl });
  const sessions = new Map();
  const windows = new Map();
  const requests = new Map();
  const lookups = new Map();
  let lastAccount;
  let guestGeneration = 0;
  let closed = false;

  function clearWindows() {
    requests.clear();
    for (const window of windows.values()) if (!window.isDestroyed()) window.destroy();
    windows.clear();
  }

  function syncAccount() {
    let id;
    try {
      id = getAccountId();
    } catch {}
    const account =
      typeof id === 'string' && id.length > 0 && id.length <= 200
        ? createHash('sha256').update(id).digest('hex').slice(0, 24)
        : null;
    if (lastAccount !== undefined && account !== lastAccount) {
      guestGeneration++;
      clearWindows();
    }
    lastAccount = account;
    return account;
  }

  function publicAddress(url) {
    const host = url.hostname;
    const current = lookups.get(host);
    if (current) return current;
    if (lookups.size >= 128)
      return Promise.reject(
        Object.assign(new Error('网页正在加载，请稍后重试。'), {
          code: 'RESEARCH_BROWSER_BUSY'
        })
      );
    const pending = resolver
      .addresses(url, Date.now() + 8000)
      .catch((error) => {
        if (error.code === 'RESEARCH_PRIVATE_ADDRESS')
          fail(
            error.code,
            '当前网络的域名解析返回了保留或私有地址，原站网页未能连接。可先查看软件内的公开内容预览，或使用系统浏览器检查原站。'
          );
        throw error;
      })
      .finally(() => lookups.delete(host));
    lookups.set(host, pending);
    return pending;
  }

  function partition(site, account) {
    const guest = guestGeneration;
    const name = account
      ? 'persist:reignix-public-browser-' + account + '-' + site
      : 'reignix-public-browser-guest-' + guest + '-' + site;
    const existing = sessions.get(name);
    if (existing) return existing;

    const isolated = session.fromPartition(name);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on('will-download', (event, item) => {
      event.preventDefault();
      item.cancel();
    });
    const inactive = () =>
      closed || syncAccount() !== account || (!account && guest !== guestGeneration);
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const target = requestTarget(site, details.url, details.resourceType);
      if (!target || inactive()) return callback({ cancel: true });
      publicAddress(target).then(
        () => callback({ cancel: inactive() }),
        () => callback({ cancel: true })
      );
    });
    sessions.set(name, isolated);
    return isolated;
  }

  function windowFor(site, account, url) {
    const existing = windows.get(site);
    if (existing && !existing.isDestroyed()) return existing;
    const title = (hostname) => hostname + ' · REIGNIX 资料浏览';
    const window = new BrowserWindow({
      show: false,
      width: 1170,
      height: 825,
      title: title(url.hostname),
      autoHideMenuBar: !Menu,
      webPreferences: {
        session: partition(site, account),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        devTools: false
      }
    });
    windows.set(site, window);
    window.on('closed', () => {
      if (windows.get(site) === window) windows.delete(site);
    });
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const navigation = (event, fallbackUrl) => {
      if (closed || syncAccount() !== account || !requestTarget(site, event.url || fallbackUrl))
        event.preventDefault();
    };
    contents.on('will-navigate', navigation);
    contents.on('will-frame-navigate', navigation);
    contents.on('will-redirect', navigation);
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-prevent-unload', (event) => event.preventDefault());
    contents.on('content-bounds-updated', (event) => event.preventDefault());
    contents.on('page-title-updated', (event) => event.preventDefault());
    contents.on('did-navigate', (_event, value) => {
      const target = requestTarget(site, value);
      if (target) window.setTitle(title(target.hostname));
    });
    if (Menu && typeof window.setMenu === 'function') {
      window.setMenu(
        Menu.buildFromTemplate([
          {
            label: '浏览',
            submenu: [
              {
                label: '后退',
                accelerator: 'Alt+Left',
                click: () => {
                  if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
                }
              },
              { label: '刷新', role: 'reload' },
              {
                label: '在系统浏览器打开当前网页',
                enabled: typeof openExternal === 'function',
                click: () => {
                  if (closed || syncAccount() !== account || contents.isDestroyed()) return;
                  try {
                    const target = page(contents.getURL());
                    if (target.site === site)
                      void Promise.resolve(openExternal(target.url.href)).catch(() => {});
                  } catch {}
                }
              }
            ]
          }
        ])
      );
    }
    return window;
  }

  async function open(value) {
    if (closed) fail('RESEARCH_BROWSER_CLOSED', '软件正在关闭。');
    const { site, url } = page(value);
    const account = syncAccount();
    const request = {};
    requests.set(site, request);
    let timer;
    let window;
    let status;
    let shown = false;
    const onNavigate = (_event, _url, httpStatus) => (status = httpStatus);
    const showLoadedPage = () => {
      if (
        !closed &&
        syncAccount() === account &&
        requests.get(site) === request &&
        !window.isDestroyed() &&
        !(status >= 400) &&
        !shown
      ) {
        shown = true;
        window.show();
        window.focus();
      }
    };
    function assertCurrent() {
      if (closed) fail('RESEARCH_BROWSER_CLOSED', '软件正在关闭。');
      if (syncAccount() !== account)
        fail('RESEARCH_BROWSER_ACCOUNT_CHANGED', '账号已切换，请重新打开来源。');
      if (requests.get(site) !== request)
        fail('RESEARCH_BROWSER_REPLACED', '已打开更新的网页请求。');
    }
    try {
      await publicAddress(url);
      assertCurrent();
      window = windowFor(site, account, url);
      window.webContents.on('did-navigate', onNavigate);
      // A usable document may appear long before video/analytics resources finish.
      // Keep that loading visible instead of holding the entire window offscreen.
      window.webContents.once('dom-ready', showLoadedPage);
      try {
        await Promise.race([
          window.loadURL(url.href),
          new Promise((_, reject) => {
            timer = setTimeout(reject, loadTimeoutMs);
          })
        ]);
      } catch {
        assertCurrent();
        if (!window.isDestroyed()) window.destroy();
        fail('RESEARCH_BROWSER_LOAD', '当前网络未能打开此网页，可以重试或使用系统浏览器。');
      }
      assertCurrent();
      if (window.isDestroyed()) fail('RESEARCH_BROWSER_LOAD', '浏览窗口已关闭。');
      if (status >= 400) {
        window.destroy();
        fail(
          'RESEARCH_BROWSER_PAGE_ERROR',
          `原站暂时无法显示此页面（HTTP ${status}）。可查看软件内的公开内容预览，或在系统浏览器打开。`
        );
      }
      if (site === 'x') {
        const pageError = await hasXPageError(window.webContents);
        assertCurrent();
        if (window.isDestroyed()) fail('RESEARCH_BROWSER_LOAD', '浏览窗口已关闭。');
        if (pageError) {
          window.destroy();
          fail('RESEARCH_BROWSER_PAGE_ERROR', 'X 原站未能显示此页面，可以重试或使用系统浏览器。');
        }
      }
      showLoadedPage();
      return { opened: true };
    } finally {
      clearTimeout(timer);
      if (window && !window.isDestroyed()) {
        window.webContents.removeListener('did-navigate', onNavigate);
        window.webContents.removeListener('dom-ready', showLoadedPage);
      }
      if (requests.get(site) === request) requests.delete(site);
    }
  }

  function search(request = {}) {
    if (
      !request ||
      typeof request !== 'object' ||
      Array.isArray(request) ||
      Object.keys(request).some((key) => key !== 'engine' && key !== 'query')
    )
      fail('RESEARCH_BROWSER_QUERY', '只接受搜索引擎和关键词。');
    const { engine = 'bing', query } = request;
    if (!Object.hasOwn(ENGINES, engine))
      fail('RESEARCH_BROWSER_ENGINE', '请选择已接入的搜索引擎。');
    if (typeof query !== 'string' || !query.trim() || query.length > 160)
      fail('RESEARCH_BROWSER_QUERY', '请输入 1 至 160 个字符的搜索词。');
    const [base, key] = ENGINES[engine];
    const url = new URL(base);
    url.searchParams.set(key, query.trim());
    return open(url.href);
  }

  return {
    supports,
    open,
    search,
    syncAccount,
    close() {
      closed = true;
      clearWindows();
    }
  };
}

module.exports = { createResearchBrowser, supports };
