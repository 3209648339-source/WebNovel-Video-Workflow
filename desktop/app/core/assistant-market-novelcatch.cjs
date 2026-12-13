'use strict';

const { clean, date } = require('./research-adapters.cjs');
const {
  parsePublicNovelCatchShortPage,
  shortPageUrl
} = require('./assistant-market-novelcatch-public.cjs');
const { novelCatchEvidenceRequest, novelCatchEvidenceItems } = require('./novelcatch.cjs');
const { genreKeyword } = require('./assistant-market-brief.cjs');

const SOURCE = 'novelcatch';
const SOURCE_NAME = 'NovelCatch · 网文情报站';
const ITEMS_PER_PAGE = 30;
const PUBLIC_FALLBACK = new Set([
  'NOVELCATCH_PENDING',
  'NOVELCATCH_NOT_CONFIGURED',
  'NOVELCATCH_UNAVAILABLE',
  'NOVELCATCH_SERVICE_AUTH',
  'MEMBERSHIP_NETWORK',
  'MEMBERSHIP_RESPONSE',
  'NOVELCATCH_NETWORK',
  'LOGIN_REQUIRED'
]);
const safeText = (value, max) => (typeof value === 'string' ? clean(value, max) : '');

function metric(source) {
  const raw = typeof source === 'number' ? source : source?.value;
  return {
    value: Number.isFinite(raw) ? raw : null,
    asOf: date(source?.as_of),
    anchorDate: date(source?.anchor_date),
    unit: safeText(source?.unit, 30) || null,
    status: safeText(source?.status, 50) || null
  };
}

function marketItems(data, fetchedAt) {
  return novelCatchEvidenceItems(data, date(fetchedAt), ITEMS_PER_PAGE)
    .map(({ id, title, sourceUrl: url, rank, metrics, excerpt }) => ({
      id,
      title: safeText(title, 300),
      url,
      rank: Number.isInteger(rank) && rank > 0 ? rank : null,
      sourceDataAt: date(metrics.asOf),
      ...(typeof metrics.category === 'string'
        ? { category: safeText(metrics.category, 100) }
        : {}),
      excerpt: safeText(excerpt, 1500),
      metrics: {
        currentReading: metric(metrics.currentReading),
        readingChange7: metric(metrics.readingChange7),
        wordCount: metric(metrics.wordCount),
        officialRank: metric(metrics.officialRank),
        dataStatus: safeText(metrics.dataStatus, 50) || null,
        topics: (Array.isArray(metrics.topics) ? metrics.topics : [])
          .map((topic) => safeText(topic, 60))
          .filter(Boolean)
          .slice(0, 12)
      }
    }))
    .filter((item) => item.title);
}

function sharedPage(result) {
  if (result?.personalOnly !== false || !Array.isArray(result.data?.books))
    throw Object.assign(new Error('NovelCatch 没有返回可核对的共享市场条目。'), {
      code: 'NOVELCATCH_RESPONSE'
    });
  return result.data;
}

function createNovelCatchMarketReader(service, { readPublic, now = Date.now } = {}) {
  return async (intent = {}, signal) => {
    signal?.throwIfAborted();
    const short = intent.kind === 'short' || intent.kind === 'medium';
    const genre = genreKeyword(intent.researchBrief?.criteria?.genre);
    const request = novelCatchEvidenceRequest({
      mode: short ? 'short' : 'long',
      lengthPreference: intent.kind === 'medium' ? 'medium' : intent.lengthPreference || 'all',
      sources: { gender: intent.gender, ...(genre ? { keywords: [genre] } : {}) }
    });
    // Use the software's existing authorized service. This path never falls
    // back to the personal connection or sends original conversation prose.
    let result;
    try {
      result = await service.runManaged({ operation: 'query', ...request }, signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (!short || !readPublic || !PUBLIC_FALLBACK.has(error.code)) throw error;
      const response = await readPublic(shortPageUrl, signal);
      signal?.throwIfAborted();
      return parsePublicNovelCatchShortPage(response, now);
    }
    signal?.throwIfAborted();
    const data = sharedPage(result);
    const sourceUpdatedAt = date(data.as_of);
    const items = marketItems(data, result.fetchedAt);
    let fetchedAt = date(result.fetchedAt);
    let pagesRead = 1;
    let pagesRequested = 1;
    let hasMore = data.paging?.has_more;
    let truncated = data.books.length > ITEMS_PER_PAGE;
    let partial = data.partial === true;
    const quotaExhausted = data.quota_remaining === 0 || data.metadata?.quota_remaining === 0;
    let pageNotice = '';
    if (
      short &&
      hasMore === true &&
      !partial &&
      sourceUpdatedAt &&
      items.length &&
      !quotaExhausted
    ) {
      pagesRequested++;
      try {
        const reply = await service.runManaged(
          { operation: 'query', ...request, arguments: { ...request.arguments, page: 2 } },
          signal
        );
        signal?.throwIfAborted();
        const next = sharedPage(reply);
        if (date(next.as_of) !== sourceUpdatedAt) {
          pageNotice = '第 2 页与第 1 页的数据日不一致，已保留第 1 页。';
          partial = true;
        } else {
          const seen = new Set(items.map((item) => item.id));
          const newItems = marketItems(next, reply.fetchedAt).filter((item) => {
            if (seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
          });
          if (newItems.length) {
            items.push(...newItems);
            pagesRead++;
            fetchedAt = date(reply.fetchedAt) || fetchedAt;
            hasMore = next.paging?.has_more;
            truncated ||= next.books.length > ITEMS_PER_PAGE;
            partial ||= next.partial === true;
          } else {
            pageNotice = '第 2 页未新增可核对条目，已保留第 1 页。';
            partial = true;
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (/^(?:SESSION|RESEARCH_ACCOUNT)/u.test(error?.code || '')) throw error;
        pageNotice =
          error?.code === 'NOVELCATCH_LIMIT'
            ? '第 2 页达到来源查询额度或频率限制，已保留第 1 页。'
            : '第 2 页暂未取得，已保留第 1 页。';
        partial = true;
      }
    }
    const beyondPage = hasMore === true || truncated;
    const scope = safeText(data.answer_header || data.scope_label, 300);
    const pages = pagesRead === 2 ? '第 1—2 页' : '第 1 页';
    const limit = short ? request.arguments.word_range : null;
    const warnings = [
      short
        ? `短篇${pages} · 近 7 天窗口 · ${limit.min_wan}—${limit.max_wan} 万字 · 按在读排序。`
        : '长篇扫榜第 1 页 · 近 7 天窗口 · 按七日在读增量排序。',
      '数据日、指标日期与实际采集时间各自记录；仅使用来源元数据和简介。',
      ...(scope ? [scope] : []),
      ...(beyondPage ? ['来源仍有更多条目，本轮只使用已取得的样本。'] : []),
      ...(pageNotice ? [pageNotice] : []),
      ...(quotaExhausted && hasMore === true ? ['来源剩余额度为零，本轮保留已取得的页。'] : []),
      ...(partial && !pageNotice ? ['来源明确标记本次结果为部分数据。'] : [])
    ];
    return {
      status: items.length ? 'ok' : 'empty',
      sourceId: SOURCE,
      sourceName: SOURCE_NAME,
      sourceUpdatedAt,
      fetchedAt,
      origin: 'managed_novelcatch',
      pagesRead,
      pagesRequested,
      ...(typeof hasMore === 'boolean' ? { hasMore } : {}),
      limit: pagesRead * ITEMS_PER_PAGE,
      coverage: beyondPage ? 'limit_reached' : 'source_response',
      partial,
      warnings,
      items
    };
  };
}

module.exports = { createNovelCatchMarketReader };
