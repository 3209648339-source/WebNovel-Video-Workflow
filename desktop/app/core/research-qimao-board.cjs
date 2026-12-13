'use strict';
const { indexDistributionRankings } = require('./research-distribution-index.cjs');

const QIMAO_DISTRIBUTION_ORIGIN = 'https://new-media-fx.qimao.com';
const QIMAO_BOARD_PATH = '/backend/book-manage/book-top-running';
const QIMAO_BOARD_URL = QIMAO_DISTRIBUTION_ORIGIN + QIMAO_BOARD_PATH;

function readVisibleQimaoBoard() {
  const visible = (node) => node && node.getClientRects().length > 0;
  const text = (node) => node?.innerText?.trim() || '';
  const selection = (id) =>
    text(
      document
        .getElementById(id)
        ?.closest('.ant-select')
        ?.querySelector('.ant-select-selection-item')
    );
  const tables = [...document.querySelectorAll('.ant-table-wrapper')];
  const table = tables.find((item) =>
    [...item.querySelectorAll('thead th')].some((cell) => text(cell) === '书籍ID')
  );
  const nav = document.querySelector('.g-tag-nav');
  const pagination = document.querySelector('.ant-pagination-item-active');
  return {
    path: location.pathname,
    channel: selection('form_item_projectId'),
    appName: selection('form_item_appId'),
    appId: new URLSearchParams(location.search).get('appId'),
    board: text(nav?.querySelector('.g-tag.active')),
    busy: [...document.querySelectorAll('.ant-spin-spinning')].some(visible),
    empty: /暂无数据|暂无记录/.test(text(document.querySelector('.ant-table-placeholder'))),
    headers: table ? [...table.querySelectorAll('thead th')].map(text) : [],
    rows: table
      ? [...table.querySelectorAll('tbody tr')]
          .filter(visible)
          .slice(0, 201)
          .map((row) => [...row.querySelectorAll('td')].map(text))
      : [],
    page: text(pagination),
    total: text(document.querySelector('.ant-pagination-total-text'))
  };
}

function boardError(code, message) {
  throw Object.assign(new Error(message), { code });
}

function normalizeQimaoBoard(snapshot) {
  if (snapshot?.path === '/backend/login')
    boardError('DISTRIBUTION_LOGIN_REQUIRED', '请在七猫窗口登录后打开跑量榜单。');
  if (snapshot?.busy)
    boardError('DISTRIBUTION_BOARD_LOADING', '原站榜单正在加载，请等表格刷新后重读。');
  if (
    snapshot?.path !== QIMAO_BOARD_PATH ||
    !['短篇日榜', '长篇日榜'].includes(snapshot.board) ||
    !snapshot.channel ||
    !snapshot.appName ||
    !Array.isArray(snapshot.headers) ||
    !Array.isArray(snapshot.rows) ||
    snapshot.rows.length > 200
  )
    boardError('DISTRIBUTION_BOARD_UNAVAILABLE', '未读到已选渠道与应用的七猫跑量榜。');

  const { channel, appName, board } = snapshot;
  const page = /^[1-9]\d{0,5}$/.test(snapshot.page) ? Number(snapshot.page) : null;
  const totalMatch = snapshot.total?.match(/(?:总共|共)\s*([\d,]+)\s*条/);
  const total = totalMatch ? Number(totalMatch[1].replaceAll(',', '')) : null;
  if (snapshot.empty && !snapshot.rows.some((row) => row.length >= 6 && row.some(Boolean)))
    return { channel, appName, board, page, total: 0, workCount: 0, rows: [] };

  const columns = ['序号', '书籍ID', '书名', '作者', '篇幅类型', '数据日期'].map((label) =>
    snapshot.headers.indexOf(label)
  );
  if (columns.includes(-1))
    boardError('DISTRIBUTION_BOARD_UNAVAILABLE', '七猫跑量榜字段已变化，无法确认当前页。');
  const details = new Map();
  const observations = [];
  for (const row of snapshot.rows) {
    if (!row.some(Boolean)) continue;
    const [sequence, workId, title, author, length, rawDate] = columns.map((index) => row[index]);
    const match = /^(\d{4})年(\d{2})月(\d{2})日$/.exec(rawDate || '');
    if (!match || !/^[1-9]\d{0,5}$/.test(sequence) || !/^\d{1,32}$/.test(workId) || !title)
      boardError('DISTRIBUTION_BOARD_UNAVAILABLE', '七猫当前页有无法核对的榜单记录。');
    const date = match.slice(1).join('-');
    const rank = Number(sequence);
    observations.push({
      platform: 'qimao',
      channel,
      appName,
      appId: snapshot.appId,
      board,
      workId,
      title,
      date,
      rank
    });
    const item = { rank, workId, title, author, length, date };
    details.set(JSON.stringify(item), item);
  }
  if (!observations.length)
    boardError('DISTRIBUTION_BOARD_UNAVAILABLE', '榜单数据尚未显示，请在原站查询后重读。');
  const { works } = indexDistributionRankings(observations);
  return {
    channel,
    appName,
    board,
    page,
    total,
    workCount: works.length,
    rows: [...details.values()]
  };
}

module.exports = {
  QIMAO_DISTRIBUTION_ORIGIN,
  QIMAO_BOARD_URL,
  readVisibleQimaoBoard,
  normalizeQimaoBoard
};
