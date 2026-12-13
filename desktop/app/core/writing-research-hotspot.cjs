'use strict';

const HOUR = 3600000;
const FIRST_WINDOW_HOURS = 24;
const EXTENDED_WINDOW_HOURS = 72;
const MIN_FIRST_WINDOW_CANDIDATES = 2;
const HOTSPOT_RESULTS_PER_QUERY = 12;
const HOTSPOT_SEARCH_PLATFORMS = Object.freeze(['wechat', 'weibo', 'bilibili']);
const BOARDS = [
  { sourceId: 'uapi-thepaper', platform: 'thepaper', purpose: '发现近期新闻热点' },
  { sourceId: 'tikhub-weibo', platform: 'weibo', purpose: '发现近期娱乐与公共讨论热点' }
];
const METRIC_KEYS = new Set([
  'hot',
  'hot_value',
  'heat',
  'num',
  'raw_hot',
  'hotScore',
  'source_hot_value',
  'read_count',
  'view_count',
  'search_count',
  'like_count',
  'comment_count',
  'collect_count',
  'share_count',
  'answer_count'
]);

function isShortHotspotResearch(input) {
  return (
    input?.shortWorkbench === true && input?.kind === 'short' && input?.research?.mode === 'auto'
  );
}

function hotspotJobs(plan) {
  const searches = plan.queries.map((query) => ({
    ...query,
    sourceId: 'shared-media-search',
    mode: 'keyword'
  }));
  return [...BOARDS.map((board) => ({ ...board, mode: 'ranking' })), ...searches];
}

function sourceTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value))
    return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function hotspotSignal(raw, record) {
  const ranked = record.mode === 'ranking';
  const rank = ranked && Number.isSafeInteger(raw.rank) && raw.rank > 0 ? raw.rank : null;
  const metrics = Object.fromEntries(
    Object.entries(raw.metrics || {}).filter(([key, value]) => {
      if (!METRIC_KEYS.has(key)) return false;
      return typeof value === 'number'
        ? Number.isFinite(value) && value >= 0
        : typeof value === 'string' && /^[\d,.]+(?:万|亿|[KkMmBb])?$/.test(value.trim());
    })
  );
  const publicationIsOnboard = raw.timestampLabel === '上榜时间';
  return {
    sourceId: record.sourceId,
    sourceName: record.sourceName,
    platform: record.platform,
    mode: record.mode,
    rank,
    metrics,
    publishedAt: publicationIsOnboard ? null : sourceTime(raw.publishedAt),
    onboardAt: publicationIsOnboard ? sourceTime(raw.publishedAt) : null,
    itemUpdatedAt: ranked ? sourceTime(raw.updatedAt) : null,
    rankingUpdatedAt: ranked ? sourceTime(record.sourceUpdatedAt) : null,
    collectedAt: record.fetchedAt,
    stale: record.stale,
    cacheHit: record.cacheHit,
    detailAvailable: raw.urlKind !== 'search_link' && raw.urlKind !== 'trend-search'
  };
}

function within(value, now, hours) {
  const date = Date.parse(value || '');
  return Number.isFinite(date) && date <= now && date >= now - hours * HOUR;
}

function signalBasis(signal, now, hours) {
  if (signal.stale || !signal.detailAvailable) return null;
  if (!signal.rank && !Object.values(signal.metrics).some((value) => Number.parseFloat(value) > 0))
    return null;
  const basis = [
    ['publication', signal.publishedAt],
    ['onboard', signal.onboardAt],
    ['rank_item_update', signal.itemUpdatedAt],
    ['ranking_update', signal.rankingUpdatedAt]
  ].find(([, value]) => within(value, now, hours));
  return basis ? { basis: basis[0], at: basis[1], signal } : null;
}

function shortlist(candidates, now) {
  const fresh = [],
    extended = [];
  for (const candidate of candidates) {
    const signals = candidate.hotspotSignals || [];
    const first = signals
      .map((signal) => signalBasis(signal, now, FIRST_WINDOW_HOURS))
      .find(Boolean);
    if (first) {
      fresh.push({
        ...candidate,
        publishedAt: first.signal.publishedAt,
        hotspot: { ...first, windowHours: FIRST_WINDOW_HOURS }
      });
      continue;
    }
    const fallback = signals
      .map((signal) => signalBasis(signal, now, EXTENDED_WINDOW_HOURS))
      .find(Boolean);
    if (fallback)
      extended.push({
        ...candidate,
        publishedAt: fallback.signal.publishedAt,
        hotspot: { ...fallback, windowHours: EXTENDED_WINDOW_HOURS }
      });
  }
  const expand = fresh.length < MIN_FIRST_WINDOW_CANDIDATES;
  return {
    windowHours: expand ? EXTENDED_WINDOW_HOURS : FIRST_WINDOW_HOURS,
    candidates: expand ? [...fresh, ...extended] : fresh
  };
}

function readHotspotEvidence(candidate, reportedPublication, checkedAt) {
  const recorded = candidate.hotspot;
  if (!recorded || recorded.basis !== 'publication') return recorded;
  const publication = sourceTime(reportedPublication);
  if (!publication) return recorded;
  const now = Date.parse(checkedAt);
  if (!within(publication, now, recorded.windowHours)) return null;
  return {
    ...recorded,
    at: publication,
    signal: { ...recorded.signal, publishedAt: publication }
  };
}

module.exports = {
  HOTSPOT_RESULTS_PER_QUERY,
  HOTSPOT_SEARCH_PLATFORMS,
  isShortHotspotResearch,
  hotspotJobs,
  hotspotSignal,
  shortlist,
  readHotspotEvidence
};
