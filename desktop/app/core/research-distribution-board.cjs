'use strict';

// These are local, user-operated website windows. No cookies or private API
// responses leave Chromium; only the currently rendered book list is read.
const DISTRIBUTION_SOURCES = {
  'changdu-monitor': {
    name: '番茄常读小说排行榜',
    url: 'https://www.changdupingtai.com/sale/novel/ranking-list',
    domains: [
      'changdupingtai.com',
      'byteimg.com',
      'bytedance.com',
      'pstatp.com',
      'bytecdn.cn',
      'bytetos.com',
      'bytegoofy.com',
      'novelquickappstatic.com',
      'yhgfb-cn-static.com',
      'bytescm.com',
      'bytetcc.com',
      'security.zijieapi.com'
    ],
    pageDomains: ['changdupingtai.com']
  },
  'zhihu-distribution': {
    name: '知乎盐言内容合作',
    url: 'https://cp.zhihu.com/content-partner-platform',
    domains: ['zhihu.com', 'zhimg.com'],
    pageDomains: ['zhihu.com']
  },
  'wanqian-short': {
    name: '点众分销榜',
    url: 'https://admin.wqxsw.com/admin/bookshort/rank/index?ref=addtabs',
    domains: ['wqxsw.com'],
    pageDomains: ['wqxsw.com']
  },
  'heiyan-distribution': {
    name: '黑岩授权书单',
    url: 'https://manage.zhangwenpindu.cn/login',
    domains: ['zhangwenpindu.cn'],
    pageDomains: ['zhangwenpindu.cn']
  },
  'novelcatch-import': {
    name: 'NovelCatch 小说榜单',
    url: 'https://novelcatch.com/rank',
    domains: ['novelcatch.com', 'byteimg.com'],
    pageDomains: ['novelcatch.com']
  }
};

function readVisibleDistributionBoard(sourceId) {
  const visible = (node) =>
    !!node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  const text = (node) => node?.innerText?.trim() || '';
  const bookColumn = /书名|小说名称|作品名|内容名称|书籍名称|作品信息|书籍信息|小说信息/;
  const candidates = [...document.querySelectorAll('table,[role="table"],[role="grid"],.el-table')]
    .filter(visible)
    .map((table) => ({
      table,
      headers: [...table.querySelectorAll('thead th,[role="columnheader"]')]
        .filter(visible)
        .map(text)
    }))
    .filter(({ headers }) => headers.some((label) => bookColumn.test(label)));
  const selected = candidates.find(({ table }) =>
    [...table.querySelectorAll('tbody tr,[role="row"]')].some(
      (row) => visible(row) && row.querySelector('td,[role="cell"],[role="gridcell"]')
    )
  );
  const heading = text(document.querySelector('h1')) || document.title;
  const snapshot = {
    title: heading,
    path: location.pathname,
    loginForm: [...document.querySelectorAll('input[type="password"]')].some(visible),
    busy: [...document.querySelectorAll('.ant-spin-spinning,.el-loading-mask')].some(visible),
    headers: selected?.headers || [],
    rows: selected
      ? [...selected.table.querySelectorAll('tbody tr,[role="row"]')]
          .filter(visible)
          .map((row) =>
            [...row.querySelectorAll('td,[role="cell"],[role="gridcell"]')]
              .filter(visible)
              .map(text)
          )
          .filter((row) => row.some(Boolean))
          .slice(0, 201)
      : [],
    page: text(
      document.querySelector(
        '.ant-pagination-item-active,.el-pager .is-active,.el-pager .active,[aria-current="page"]'
      )
    )
  };
  // NovelCatch renders real book cards rather than an HTML table. Find the
  // smallest book-link ancestor carrying that card's explicit rank, never
  // manufacture a rank from DOM order or read locked detail APIs.
  if (!selected && sourceId === 'novelcatch-import' && /榜/.test(heading)) {
    const cards = [];
    const seen = new Set();
    for (const link of [...document.querySelectorAll('a[href*="/book/"]')].filter(visible)) {
      const title = text(link);
      if (!title || seen.has(link.href)) continue;
      let node = link.parentElement;
      for (let depth = 0; node && depth < 7; depth++, node = node.parentElement) {
        const content = text(node);
        const ranks = content.match(/第\s*\d+\s*位/g) || [];
        if (ranks.length > 1) break;
        if (ranks.length === 1 && node.querySelectorAll('a[href*="/book/"]').length <= 3) {
          cards.push([
            ranks[0].replace(/\s+/g, ''),
            title,
            content.match(/在读\s+([\d,.]+\s*万?)/)?.[1]?.trim() || '未显示',
            content.match(/(?:^|\n)([\d,.]+\s*万?字)(?:\n|$)/)?.[1]?.trim() || '未显示'
          ]);
          seen.add(link.href);
          break;
        }
      }
    }
    snapshot.headers = ['原站名次', '书名', '在读人数', '字数'];
    snapshot.rows = cards.slice(0, 201);
  }
  if (!snapshot.rows.length && !snapshot.loginForm)
    snapshot.loginForm =
      /立即登录|请先登录/.test(text(document.body)) ||
      (sourceId === 'changdu-monitor' && location.pathname === '/page/home');
  return snapshot;
}

function normalizeDistributionBoard(snapshot, sourceId, url) {
  const source = Object.hasOwn(DISTRIBUTION_SOURCES, sourceId)
    ? DISTRIBUTION_SOURCES[sourceId]
    : null;
  const fail = (code, message) => {
    throw Object.assign(new Error(message), { code });
  };
  if (!source) fail('RESEARCH_SOURCE', '请选择已配置的授权榜单。');
  if (snapshot?.loginForm || /\/(?:login|signin)(?:\/|$)/i.test(snapshot?.path || ''))
    fail('DISTRIBUTION_LOGIN_REQUIRED', '请在原站窗口完成登录，再进入榜单或授权书单查询。');
  if (snapshot?.busy) fail('DISTRIBUTION_BOARD_LOADING', '原站正在加载，请等榜单刷新后查询。');
  const headers = snapshot?.headers;
  const rows = snapshot?.rows;
  if (
    !Array.isArray(headers) ||
    headers.length < 2 ||
    headers.length > 40 ||
    headers.some((x) => typeof x !== 'string' || x.length > 200) ||
    !headers.some((label) =>
      /书名|小说名称|作品名|内容名称|书籍名称|作品信息|书籍信息|小说信息/.test(label)
    ) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 200 ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== headers.length ||
        row.some((cell) => typeof cell !== 'string' || cell.length > 10000)
    )
  )
    fail(
      'DISTRIBUTION_BOARD_UNAVAILABLE',
      '当前页面没有可核对的小说榜单或授权书单，请先在原站完成筛选查询；未生成榜单数据。'
    );
  // Do not return account IDs, tokens, phone numbers or management actions from
  // unrelated table columns. Keep visible book facts and metrics only.
  const allowed =
    /序号|排名|名次|书名|小说名称|作品名|内容名称|书籍名称|作品信息|书籍信息|小说信息|作者|分类|题材|类型|字数|篇幅|日期|时间|在读|阅读|热度|收入|充值|转化|销量|订单|消耗|跑量|原站当前可见数据/;
  const indices = headers
    .map((label, index) => (allowed.test(label) ? index : -1))
    .filter((i) => i >= 0);
  const title = typeof snapshot.title === 'string' ? snapshot.title.slice(0, 300) : source.name;
  const parsed = new URL(url);
  if (
    parsed.protocol !== 'https:' ||
    !source.pageDomains.some((d) => parsed.hostname === d || parsed.hostname.endsWith('.' + d))
  )
    fail('DISTRIBUTION_BOARD_UNAVAILABLE', '榜单页面来源已变化，请重新打开原站。');
  return {
    sourceId,
    sourceName: source.name,
    url: parsed.origin + parsed.pathname,
    title,
    columns: indices.map((i) => headers[i]),
    rows: rows.map((row) => indices.map((i) => row[i])),
    page: typeof snapshot.page === 'string' ? snapshot.page.slice(0, 80) : '',
    scope: 'current_visible_page',
    readAt: new Date().toISOString(),
    notice: '仅为原站当前页的可见数据；榜单口径、筛选和日期以原站为准，授权书单不另编名次。'
  };
}

module.exports = { DISTRIBUTION_SOURCES, readVisibleDistributionBoard, normalizeDistributionBoard };
