'use strict';

const { setTimeout: delay } = require('node:timers/promises');
const { clean, date } = require('./research-adapters.cjs');
const { normalizeUrl } = require('./research.cjs');
const { ageDays, genreKeyword, recentDays, verifyWorks } = require('./assistant-market-brief.cjs');

const BOARD_LIMIT = 100;
const SHARED_BOARD_LIMIT = 50;
const WEB_LIMIT = 20;
const RECENT_DAYS = 7;
const MAX_CONCURRENT_READS = 3;
const PUBLIC_READ_COALESCE_MS = 10000;
const RETRYABLE_READ_ERRORS = new Set(['RESEARCH_TIMEOUT', 'RESEARCH_NETWORK']);
const BEIJING_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
const STAGES = {
  novel: '小说榜单',
  media: '自媒体榜单',
  web: '近期热点和热梗'
};
const WEB_TOPICS = new Set(['网络热梗', '热门话题', '短剧热梗', '热门小说', '最近热点']);
const TOPIC_QUERIES = [
  [/追妻火葬场|追妻葬场/u, '追妻火葬场'],
  [/先婚后爱/u, '先婚后爱'],
  [/破镜重圆/u, '破镜重圆'],
  [/真假千金/u, '真假千金'],
  [/重生复仇|重生打脸/u, '重生复仇'],
  [/悬疑推理|悬疑反转/u, '悬疑反转'],
  [/甜宠/u, '短篇甜宠'],
  [/无限流/u, '无限流小说'],
  [/年代文/u, '年代文小说'],
  [/末世囤货|末世求生/u, '末世小说'],
  [/女频现实向|现实向短篇|现实题材短篇/u, '职场生活']
];

function checkRun(signal, assertCurrent) {
  if (signal?.aborted) throw Object.assign(new Error('情报任务已停止。'), { code: 'CANCELLED' });
  assertCurrent?.();
}

function waitForRead(read, signal) {
  if (!signal) return read;
  // Shared requests in the hub can still serve a ranking page or another chat.
  // Aborting this subscriber must not cancel work another subscriber is using.
  return new Promise((resolve, reject) => {
    const abort = () => reject(Object.assign(new Error('情报任务已停止。'), { code: 'CANCELLED' }));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(read)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

function sourceUrl(value) {
  try {
    return normalizeUrl(value).href;
  } catch {
    return null;
  }
}

function validTime(value, now) {
  const timestamp = date(value);
  return timestamp && Date.parse(timestamp) <= now ? timestamp : null;
}

function freshness(snapshot, job, runTime, days) {
  if (!snapshot?.items?.length) return 'none';
  const checkedAt = validTime(snapshot.fetchedAt || snapshot.collectedAt, runTime);
  if (snapshot.stale || snapshot.cache?.stale || snapshot.error) return 'stale';
  if (job.sourceKind === 'novelcatch')
    return itemFreshness({ publishedAt: snapshot.sourceUpdatedAt }, 'undated', runTime, days);
  if (job.stage === 'web') return 'undated';
  const today = BEIJING_DAY.format(runTime);
  if (snapshot.sourceUpdatedAt) {
    const sourceAt = validTime(snapshot.sourceUpdatedAt, runTime);
    if (sourceAt && days) return itemFreshness({ publishedAt: sourceAt }, 'undated', runTime, days);
    return sourceAt && BEIJING_DAY.format(Date.parse(sourceAt)) === today ? 'today' : 'stale';
  }
  return checkedAt && BEIJING_DAY.format(Date.parse(checkedAt)) === today ? 'observed' : 'stale';
}

function itemFreshness(item, boardFreshness, now, days) {
  if (boardFreshness !== 'undated') return boardFreshness;
  const publishedAt = validTime(item.publishedAt, now);
  if (!publishedAt) return 'undated';
  if (ageDays(publishedAt, BEIJING_DAY.format(now)) >= (days || RECENT_DAYS)) return 'stale';
  return BEIJING_DAY.format(Date.parse(publishedAt)) === BEIJING_DAY.format(now)
    ? 'today'
    : 'recent';
}

function usableItem(item, stage) {
  return (
    item.freshness === 'today' ||
    item.freshness === 'recent' ||
    (stage !== 'web' && item.freshness === 'observed')
  );
}

function readBoardJob(board, stage, sourceIds) {
  const read = (sourceId, shared) => ({
    shared,
    args: {
      kind: stage,
      mode: 'ranking',
      sourceId,
      limit: shared ? SHARED_BOARD_LIMIT : BOARD_LIMIT,
      force: true
    }
  });
  return {
    stage,
    id: board.id,
    name: board.name,
    url: sourceUrl(board.url),
    limitation: board.limitation,
    reads: [
      board.sourceId && read(board.sourceId, Boolean(board.sharedPlatform)),
      board.fallbackSourceId && read(board.fallbackSourceId, false),
      board.id === 'bilibili-ranking' &&
        sourceIds.has('bilibili-hot') &&
        read('bilibili-hot', false)
    ].filter(Boolean)
  };
}

function searchJob(id, name, query, platform, shared = false, directSourceId) {
  return {
    stage: 'web',
    id,
    name,
    query,
    reads: [
      ...(shared ? [{ shared: true, sourceId: 'shared-media-search' }] : []),
      ...(directSourceId ? [{ direct: true, sourceId: directSourceId }] : []),
      { shared: false }
    ].map((read) => ({
      ...read,
      args: {
        kind: 'media',
        mode: 'keyword',
        platform,
        query,
        limit: WEB_LIMIT,
        force: true,
        ...(read.sourceId ? { sourceId: read.sourceId } : {})
      }
    }))
  };
}

function searchJobs(intent, platforms, sourceIds) {
  // Use only app-provided search phrases. The user's full chat, manuscript and
  // links fetched from sources must never be passed to a public search engine.
  const topic = WEB_TOPICS.has(intent?.query) ? intent.query : '网络热梗';
  const requested = typeof intent?.request === 'string' ? intent.request.normalize('NFKC') : '';
  const context = typeof intent?.subject === 'string' ? intent.subject.normalize('NFKC') : '';
  const excluded = new Set();
  const requestedTopic = genreKeyword(intent?.researchBrief?.criteria?.genre) || [requested, context]
    .map((value) => {
      for (const [pattern, phrase] of TOPIC_QUERIES) {
        const at = value.search(pattern);
        if (at === -1 || excluded.has(phrase)) continue;
        if (
          /(?:不要|不写|别写|排除|避开|不做)(?:这种|任何)?\s*$/u.test(
            value.slice(Math.max(0, at - 8), at)
          )
        ) {
          excluded.add(phrase);
          continue;
        }
        return phrase;
      }
      return null;
    })
    .find(Boolean);
  const bilibili = platforms.includes('bilibili');
  const bilibiliSearch = sourceIds.has('bilibili-search') ? 'bilibili-search' : null;
  const generalSearches = [
    searchJob('web-topics', '公开网页 · 近期热点', '热门话题', 'web'),
    searchJob('web-memes', '公开网页 · 热梗', topic === '热门话题' ? '网络热梗' : topic, 'web'),
    searchJob('web-douyin', '抖音 · 近期热梗', '热梗', 'douyin', platforms.includes('douyin')),
    searchJob('web-bilibili', '哔哩哔哩 · 近期热梗', '热梗', 'bilibili', bilibili, bilibiliSearch)
  ];
  if (!requestedTopic) return generalSearches;
  return [
    searchJob('web-topic-public', '公开网页 · 创作题材', requestedTopic, 'web'),
    searchJob(
      'web-topic-bilibili',
      '哔哩哔哩 · 创作题材',
      requestedTopic,
      'bilibili',
      bilibili,
      bilibiliSearch
    ),
    ...generalSearches
  ];
}

function summarizeSource(job, snapshot, read, attempts, now, days) {
  let current = freshness(snapshot, job, now, days);
  const sources = (snapshot?.items || []).map((item) => ({
    ...item,
    url: sourceUrl(item.url),
    ...(job.sourceKind ? { sourceKind: job.sourceKind } : { snapshotId: snapshot.id }),
    sourceId: snapshot.resolvedSourceId || snapshot.sourceId || read?.args.sourceId || job.id,
    boardId: job.id,
    sourceName: snapshot.sourceName || job.name,
    freshness:
      job.sourceKind === 'novelcatch' && item.sourceDataAt && current !== 'stale'
        ? itemFreshness({ publishedAt: item.sourceDataAt }, 'undated', now, days)
        : itemFreshness(item, current, now, days)
  }));
  if (job.stage === 'web' && current === 'undated') {
    const available = new Set(sources.map((item) => item.freshness));
    if (available.has('today')) current = 'today';
    else if (available.has('recent')) current = 'recent';
    else if (!available.has('undated')) current = 'stale';
  }
  const limit = snapshot?.limit || read?.args.limit || null;
  return {
    summary: {
      id: job.id,
      name: job.name,
      ...(job.sourceKind ? { sourceKind: job.sourceKind } : {}),
      sourceName: snapshot?.sourceName || job.name,
      sourceId: snapshot?.resolvedSourceId || snapshot?.sourceId || read?.args.sourceId || null,
      snapshotId: snapshot?.id || null,
      status: !job.reads.length
        ? 'skipped'
        : snapshot?.status === 'ok' && sources.length && !snapshot.error
          ? 'ok'
          : snapshot?.status === 'empty' && !snapshot.error
            ? 'empty'
            : 'failed',
      freshness: current,
      url: sourceUrl(snapshot?.sourcePageUrl || snapshot?.sourceUrl) || job.url,
      sourceUpdatedAt: validTime(snapshot?.sourceUpdatedAt, now),
      fetchedAt: validTime(
        snapshot?.fetchedAt || (snapshot?.status === 'ok' && snapshot.collectedAt),
        now
      ),
      attemptedAt: validTime(snapshot?.attemptedAt, now),
      count: sources.length,
      usableCount: sources.filter((item) => usableItem(item, job.stage)).length,
      limit,
      ...(Number.isInteger(snapshot?.pagesRead) ? { pagesRead: snapshot.pagesRead } : {}),
      ...(Number.isInteger(snapshot?.pagesRequested)
        ? { pagesRequested: snapshot.pagesRequested }
        : {}),
      ...(typeof snapshot?.hasMore === 'boolean' ? { hasMore: snapshot.hasMore } : {}),
      ...(Number.isInteger(snapshot?.sourceReportedCount) && snapshot.sourceReportedCount > 0
        ? { sourceReportedCount: snapshot.sourceReportedCount }
        : {}),
      ...(snapshot?.partial ? { partial: true } : {}),
      coverage:
        !job.reads.length || (!sources.length && snapshot?.status !== 'empty')
          ? 'unavailable'
          : ['source_response', 'limit_reached'].includes(snapshot?.coverage)
            ? snapshot.coverage
            : limit && sources.length >= limit
              ? 'limit_reached'
              : 'source_response',
      origin: snapshot?.origin || null,
      cacheHit: Boolean(snapshot?.cache?.hit),
      query: job.query || null,
      error:
        clean(
          snapshot?.error?.message || (!sources.length && attempts.at(-1)?.error) || job.limitation,
          240
        ) || null,
      errorCode: snapshot?.error
        ? safeErrorCode(snapshot.error.code)
        : !sources.length
          ? attempts.at(-1)?.errorCode || null
          : null,
      warnings: [
        ...(snapshot?.warnings || []),
        ...(read?.args.sourceId === 'bilibili-hot' && sources.length
          ? ['全站排行榜暂无可用结果，本次读取的是同平台的官方综合热门视频列表。']
          : [])
      ]
        .map((warning) => clean(warning, 400))
        .filter(Boolean),
      attempts
    },
    items: sources
  };
}

function safeErrorCode(code) {
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/u.test(code) ? code : null;
}

function quality(record, job) {
  if (!record?.items?.length) return record?.summary.status === 'empty' ? 1 : 0;
  if (record.summary.freshness === 'stale') return 2;
  if (job.stage === 'web')
    return record.items.some((item) => ['today', 'recent'].includes(item.freshness)) ? 4 : 3;
  return record.summary.freshness === 'today' ? 4 : 3;
}

function preferRead(best, current, job) {
  const currentQuality = quality(current, job);
  const bestQuality = quality(best, job);
  return currentQuality > bestQuality || bestQuality === 0;
}

function stageResult(stage, records, skipped) {
  const sources = records.map((record) => record.summary);
  const items = records.flatMap((record) => record.items);
  const countBy = (...names) => items.filter((item) => names.includes(item.freshness)).length;
  const usable = items.filter((item) => usableItem(item, stage));
  const result = {
    stage,
    count: items.length,
    freshCount: countBy('today', 'recent'),
    observedCount: countBy('observed'),
    undatedCount: countBy('undated'),
    staleCount: countBy('stale'),
    usableCount: usable.length,
    usableSourceCount: new Set(usable.map((item) => item.sourceId)).size,
    checkedSourceCount: sources.filter((source) => source.attempts.length > 0).length,
    readSourceCount: sources.filter((source) => source.status === 'ok').length,
    sources,
    items
  };
  const sourceGaps = {
    source_failed: sources.filter((source) => source.status === 'failed').length,
    source_skipped: sources.filter((source) => source.status === 'skipped').length,
    source_empty: sources.filter((source) => source.status === 'empty').length,
    source_limited: sources.filter(
      (source) => source.partial || source.coverage === 'limit_reached'
    ).length,
    source_no_usable_items: sources.filter(
      (source) => source.status === 'ok' && !source.usableCount
    ).length,
    no_sources: !skipped && !sources.length ? 1 : 0
  };
  const coverageGaps = Object.entries({
    ...sourceGaps,
    source_date_unconfirmed: sources.filter((source) => source.freshness === 'observed').length,
    item_date_unknown: result.undatedCount,
    stale_items: result.staleCount
  }).flatMap(([code, count]) => (count ? [{ code, count }] : []));
  return {
    ...result,
    coverageGaps,
    // A capped sample, an unsupported board or a dated-out search hit does not
    // make the collection itself incomplete. Keep those facts in coverageGaps.
    status: skipped
      ? 'skipped'
      : !items.length
        ? 'failed'
        : sourceGaps.source_failed || !usable.length
          ? 'partial'
          : 'done'
  };
}

function createMarketIntelligenceCollector({
  hub,
  readNovelCatch,
  now = Date.now,
  waitForRetry = (ms, signal) => delay(ms, undefined, { signal })
}) {
  return async function collectMarketIntelligence({
    intent,
    signal,
    onProgress,
    assertCurrent
  } = {}) {
    checkRun(signal, assertCurrent);
    const startedAt = now();
    const days = intent?.researchBrief?.criteria?.days || recentDays(intent?.request || '');
    const catalog = await hub.catalog();
    checkRun(signal, assertCurrent);
    const sourceIds = new Set(
      (catalog.sources || [])
        .filter((source) => source.access === 'public')
        .map((source) => source.id)
    );
    const excluded = Array.isArray(intent?.exclude) ? intent.exclude : [];
    const lists = Object.entries(STAGES).map(([stage, label]) => {
      const jobs = excluded.includes(stage)
        ? []
        : stage === 'web'
          ? searchJobs(intent, catalog.platformSearchPlatforms || [], sourceIds)
          : (catalog.rankings?.[stage] || []).map((board) => readBoardJob(board, stage, sourceIds));
      return { stage, label, jobs, records: new Array(jobs.length), complete: 0, retries: [] };
    });
    if (readNovelCatch && intent?.scope !== 'media' && !excluded.includes('novel')) {
      const novel = lists.find((list) => list.stage === 'novel');
      novel.jobs.unshift({
        stage: 'novel',
        id: 'novelcatch',
        name: 'NovelCatch · 网文市场',
        sourceKind: 'novelcatch',
        url: 'https://novelcatch.com/mcp',
        reads: [{ novelcatch: true, args: { sourceId: 'novelcatch', limit: 30 } }]
      });
      novel.records.length = novel.jobs.length;
    }
    const queue = [];
    const longest = Math.max(...lists.map((list) => list.jobs.length));
    for (let index = 0; index < longest; index++) {
      for (const list of lists) if (list.jobs[index]) queue.push({ list, index });
    }
    const publish = (list, status, detail, additions) => {
      checkRun(signal, assertCurrent);
      onProgress?.({
        stage: list.stage,
        status,
        detail,
        completed: list.complete,
        total: list.jobs.length,
        ...additions
      });
    };

    async function readChannel(job, read, attempts, recovery = false) {
      checkRun(signal, assertCurrent);
      const requestedAt = now();
      let snapshot;
      let failure;
      try {
        const request = read.novelcatch
          ? readNovelCatch(intent, signal)
          : read.shared || read.direct
            ? hub.dispatch('research.query', read.args)
            : hub.publicQuery(read.args);
        snapshot = await waitForRead(request, signal);
      } catch (error) {
        checkRun(signal, assertCurrent);
        failure = error;
      }
      checkRun(signal, assertCurrent);
      const errorCode = safeErrorCode(snapshot?.error?.code || failure?.code);
      attempts.push({
        sourceId: snapshot?.resolvedSourceId || snapshot?.sourceId || read.args.sourceId || job.id,
        channel: read.novelcatch
          ? snapshot?.origin === 'public_novelcatch'
            ? 'public'
            : 'managed'
          : read.shared
            ? 'shared'
            : read.direct
              ? 'official'
              : 'public',
        status:
          snapshot?.error && snapshot.status === 'ok' ? 'failed' : snapshot?.status || 'failed',
        count: snapshot?.items?.length || 0,
        error: clean(snapshot?.error?.message || failure?.message, 240) || null,
        errorCode,
        ...(recovery ? { retry: true } : {})
      });
      const current = summarizeSource(job, snapshot, read, attempts, now(), days);
      const canRetry =
        !read.novelcatch && !read.shared && RETRYABLE_READ_ERRORS.has(errorCode) && !recovery;
      // The hub coalesces anonymous reads for 10s even when force is set.
      const attemptedAt = validTime(snapshot?.attemptedAt, now());
      const retryAt = read.direct
        ? now()
        : (attemptedAt ? Date.parse(attemptedAt) : requestedAt) + PUBLIC_READ_COALESCE_MS;
      return { current, retry: canRetry ? { read, retryAt } : null };
    }

    async function readSource(job) {
      const attempts = [];
      let best;
      let retry;
      for (const read of job.reads) {
        const result = await readChannel(job, read, attempts);
        const { current } = result;
        retry ||= result.retry;
        if (preferRead(best, current, job)) best = current;
        if (quality(best, job) >= (job.stage === 'web' ? 4 : 3)) break;
      }
      return {
        record: best || summarizeSource(job, null, null, attempts, now(), days),
        retry: best?.summary.usableCount ? null : retry
      };
    }

    function publishStageResult(list) {
      const {
        status,
        count,
        sources,
        usableCount,
        usableSourceCount,
        checkedSourceCount,
        readSourceCount,
        coverageGaps
      } = stageResult(list.stage, list.records, false);
      const detail = list.jobs.length
        ? `${list.label}已查询 ${checkedSourceCount} 个来源，其中 ${readSourceCount} 个返回条目，取得 ${count} 条，可用 ${usableCount} 条`
        : `${list.label}当前没有可查询的来源`;
      publish(list, status, detail, {
        count,
        sources,
        usableCount,
        usableSourceCount,
        checkedSourceCount,
        readSourceCount,
        coverageGaps
      });
    }

    async function recoverStage(list) {
      const pending = list.retries.find(Boolean);
      if (!pending) return;
      const { index, retry } = pending;
      const job = list.jobs[index];
      const best = list.records[index];
      publish(list, 'running', `正在补查${job.name}`, { sourceId: job.id, source: job.name });
      const remaining = retry.retryAt - now();
      if (remaining > 0) {
        try {
          await waitForRetry(remaining, signal);
        } catch (failure) {
          checkRun(signal, assertCurrent);
          throw failure;
        }
      }
      const { current } = await readChannel(job, retry.read, best.summary.attempts, true);
      if (preferRead(best, current, job)) list.records[index] = current;
      publishStageResult(list);
    }

    async function worker() {
      while (queue.length) {
        checkRun(signal, assertCurrent);
        const { list, index } = queue.shift();
        const job = list.jobs[index];
        if (job.reads.length)
          publish(list, 'running', `正在读取${job.name}`, { sourceId: job.id, source: job.name });
        const { record, retry } = await readSource(job);
        list.records[index] = record;
        if (retry) list.retries[index] = { index, retry };
        list.complete++;
        if (list.complete === list.jobs.length && !list.retries.some(Boolean)) {
          publishStageResult(list);
        } else {
          const { summary } = record;
          const result = summary.count
            ? `取得 ${summary.count} 条`
            : summary.status === 'skipped'
              ? '暂无可读接口'
              : '未取得条目';
          publish(list, 'running', `${job.name}${result}`, {
            sourceId: job.id,
            source: job.name,
            count: summary.count
          });
        }
      }
    }

    for (const list of lists)
      if (!list.jobs.length && !excluded.includes(list.stage)) publishStageResult(list);
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_READS, queue.length) }, worker));
    checkRun(signal, assertCurrent);
    await Promise.all(lists.map(recoverStage));
    checkRun(signal, assertCurrent);
    const stages = lists.map((list) =>
      stageResult(list.stage, list.records, excluded.includes(list.stage))
    );
    const requested = stages.filter((stage) => stage.status !== 'skipped');
    const report = {
      date: BEIJING_DAY.format(startedAt),
      collectedAt: new Date(now()).toISOString(),
      recentDays: days || RECENT_DAYS,
      status:
        requested.every((stage) => stage.status === 'done') && requested.length
          ? 'done'
          : requested.some((stage) => stage.count)
            ? 'partial'
            : 'failed',
      stages
    };
    if (intent?.researchBrief && typeof hub.publicFetcher === 'function') {
      await verifyWorks(report, intent.researchBrief.criteria,
        (url) => waitForRead(hub.publicFetcher(url), signal), () => checkRun(signal, assertCurrent));
    }
    return report;
  };
}

module.exports = { createMarketIntelligenceCollector };
