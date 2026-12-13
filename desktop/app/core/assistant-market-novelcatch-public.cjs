'use strict';

const { clean, date } = require('./research-adapters.cjs');

const shortPageUrl = 'https://novelcatch.com/short';
function textMetric(html, unit) {
  const display = clean(html, 70)
    .replace(/[,，\s]/gu, '')
    .replace(/−/gu, '-');
  const value = /^[+-]?\d+(?:\.\d+)?$/u.test(display) ? Number(display) : null;
  return { value, unit };
}

function parsePublicNovelCatchShortPage(response, now) {
  const fail = () => {
    throw Object.assign(new Error('NovelCatch 公开短篇页没有返回可核对的免费榜单条目。'), {
      code: 'NOVELCATCH_PUBLIC_PARSE'
    });
  };
  const resultUrl = new URL(response.url || shortPageUrl);
  if (resultUrl.href !== shortPageUrl) fail();
  const body = response.text ?? response.buffer?.toString('utf8');
  if (typeof body !== 'string') fail();
  const html = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const sourceDataDay = clean(html, html.length).match(/数据更新日\s*(\d{4}-\d{2}-\d{2})/u)?.[1];
  const sourceUpdatedAt = date(sourceDataDay);
  if (!sourceUpdatedAt || sourceUpdatedAt.slice(0, 10) !== sourceDataDay) fail();
  const tables = Array.from(html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi), (m) => m[1]);
  const table = tables.find((value) => /短篇|作品名/u.test(value) && /在读/u.test(value));
  if (!table) fail();
  const headings = Array.from(table.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi), (m) =>
    clean(m[1], 80).replace(/[\s()（）]/gu, '')
  );
  const column = (label) => headings.findIndex((heading) => heading.startsWith(label));
  const work = column('作品名');
  const reading = column('在读万');
  const words = column('字数万');
  const delta = column('7天增量');
  if (work < 0 || reading < 0 || words < 0 || delta < 0) fail();

  const items = [];
  const ids = new Set();
  for (const [, row] of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = Array.from(row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (m) => m[1]);
    const a = cells[work]?.match(
      /<a\b[^>]*\bhref=["']((?:https:\/\/novelcatch\.com)?\/short\/(\d{10,24}))["'][^>]*>([\s\S]*?)<\/a>/i
    );
    const title = clean(a?.[3], 300);
    if (!title || ids.has(a[2])) continue;
    ids.add(a[2]);
    const readingMetric = textMetric(cells[reading], '万');
    const wordsMetric = textMetric(cells[words], '万字');
    const deltaMetric = textMetric(cells[delta], '万');
    if (readingMetric.value == null && wordsMetric.value == null && deltaMetric.value == null)
      continue;
    items.push({
      id: `novelcatch:${a[2]}`,
      title,
      url: new URL(a[1], shortPageUrl).href,
      rank: null,
      category: clean(cells[column('分类')], 100),
      author: clean(cells[column('作者')], 160).replace(/\s*↗$/u, ''),
      sourceDataAt: sourceUpdatedAt,
      metrics: {
        displayOrder: items.length + 1,
        currentReading: readingMetric,
        readingChange7: deltaMetric,
        wordCount: wordsMetric,
        unitNote: '界面以万为计量单位'
      }
    });
    if (items.length === 5) break;
  }
  if (!items.length) fail();
  return {
    status: 'ok',
    sourceId: 'novelcatch',
    sourceName: 'NovelCatch · 公开短篇样本',
    sourcePageUrl: shortPageUrl,
    sourceUpdatedAt,
    fetchedAt: new Date(now()).toISOString(),
    origin: 'public_novelcatch',
    coverage: 'limit_reached',
    partial: true,
    warnings: [
      '软件托管来源暂时不可用，本轮使用官网免登录页面显示的前五条样本。',
      '仅记录公开列表显示的指标、单位和顺序，未读取付费区、任何个人数据或作品正文。'
    ],
    items
  };
}

module.exports = { parsePublicNovelCatchShortPage, shortPageUrl };
