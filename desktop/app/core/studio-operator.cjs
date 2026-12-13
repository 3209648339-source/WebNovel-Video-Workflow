'use strict';

// Architecture follows the open-source DeepSeek Harness agent loop (visible
// plan, bounded tool receipts, explicit step state, cancellation, one final
// reply) inside the desktop's existing CommonJS service boundary. The operator
// turns a plain-language request into a short, observable task: read the public
// boards, keep bounded evidence, then hand that evidence to the existing topic
// service. It deliberately reuses the project's research and topic services
// instead of opening a second data path.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeEvidence } = require('./novel-topic.cjs');
const { serviceLabel } = require('./public-service-metadata.cjs');
const MARKET_NAME = '内置市场资料';

const OPERATOR_COMMANDS = [
  'studio.operator.status',
  'studio.operator.prepare',
  'studio.operator.scan',
  'studio.operator.topics'
];
const MAX_SCANS = 12;
const SCAN_TTL_MS = 2 * 60 * 60 * 1000;
const REUSE_MS = 10 * 60 * 1000;
const DEFAULT_BOARDS = {
  short: ['fanqie-public', 'qimao-public'],
  long: ['fanqie-public', 'qidian-public', 'qimao-public'],
  media: ['baidu-hot', 'toutiao-hot', 'weibo-hot']
};
const MAX_ITEMS_PER_BOARD = 15;
const MAX_EVIDENCE_ITEMS = 60;
const MAX_ITEMS_PER_MEDIA = 10;
const stamp = () => new Date().toISOString();
const clone = (value) => JSON.parse(JSON.stringify(value));
const clean = (value, limit) =>
  typeof value === 'string'
    ? value
        .replace(/\u0000/g, '')
        .trim()
        .slice(0, limit)
    : '';
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// Only service-owned labels and generated analysis pass through this projection.
// Source titles, excerpts, publisher URLs, user requests and protocol IDs stay intact.
function marketLabel(value) {
  return serviceLabel(
    String(value ?? '').replace(/NovelCatch(?:\s*网文情报站)?|网文情报站/gi, MARKET_NAME)
  );
}

function evidenceSummary(items) {
  const selected = [
    ...items.filter((item) => String(item.id).startsWith('novelcatch:')).slice(0, 6),
    ...items.filter((item) => String(item.id).startsWith('novel:')).slice(0, 6),
    ...items.filter((item) => String(item.id).startsWith('media:')).slice(0, 6),
    ...items.filter((item) => String(item.id).startsWith('watch:')).slice(0, 4)
  ].slice(0, 22);
  return selected
    .map((item, index) => {
      const rank = Number.isInteger(item.rank) ? ` · 第${item.rank}名` : '';
      return `${index + 1}. ${item.title}（${marketLabel(item.sourceName)}${rank}）`;
    })
    .join('\n');
}

function publicScan(scan) {
  if (!scan) return null;
  return {
    id: scan.id,
    kind: scan.kind,
    request: scan.request,
    boards: clone(scan.boards || []),
    media: clone(scan.media || []),
    novelcatch: scan.novelcatch
      ? {
          ...clone(scan.novelcatch),
          name: MARKET_NAME,
          ...(scan.novelcatch.coverage ? { coverage: marketLabel(scan.novelcatch.coverage) } : {})
        }
      : null,
    brief: marketLabel(scan.brief),
    warnings: (scan.warnings || []).map(marketLabel),
    coverage: marketLabel(scan.coverage),
    summary: Array.isArray(scan.evidence?.items)
      ? evidenceSummary(scan.evidence.items) || '本轮没有可引用的榜单标题。'
      : scan.summary,
    itemCount: scan.itemCount,
    createdAt: scan.createdAt,
    expiresAt: scan.expiresAt,
    reused: scan.reused === true
  };
}

function scanRequest(request) {
  return clean(request, 2000);
}

function countOf(value, fallback = 7) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 8 ? n : fallback;
}

function boardCatalog(hub, kind) {
  const catalog = hub.catalog ? hub.catalog() : {};
  const key = kind === 'media' ? 'media' : 'novel';
  return Array.isArray(catalog.rankings?.[key]) ? catalog.rankings[key] : [];
}

function chosenBoards(hub, kind, requested, preferred) {
  const catalog = boardCatalog(hub, 'novel');
  const byId = new Map(catalog.map((board) => [board.id, board]));
  const picks = Array.isArray(requested)
    ? requested
        .map((id) => byId.get(id))
        .filter(Boolean)
        .slice(0, 3)
    : [];
  if (!picks.length) {
    for (const id of DEFAULT_BOARDS[kind] || []) {
      const board = byId.get(id);
      if (board) picks.push(board);
    }
  }
  if (preferred) {
    const board = byId.get(preferred);
    if (board && !picks.some((item) => item.id === board.id)) picks.unshift(board);
  }
  return picks.slice(0, 4);
}

class StudioOperator {
  constructor({
    dataDir,
    hub,
    topics,
    assistant,
    novelcatch,
    getAccountId,
    authorize,
    now = Date.now
  } = {}) {
    if (!dataDir) fail('OPERATOR_DIRECTORY', '执行服务需要本机资料目录。');
    if (!hub) fail('OPERATOR_RESEARCH', '执行服务缺少情报服务。');
    if (!topics) fail('OPERATOR_TOPICS', '执行服务缺少选题服务。');
    this.dataDir = path.resolve(dataDir);
    this.hub = hub;
    this.topics = topics;
    this.assistant = assistant;
    this.novelcatch = novelcatch;
    this.getAccountId = typeof getAccountId === 'function' ? getAccountId : () => 'local';
    this.authorize = authorize;
    this.now = now;
    this.file = path.join(this.dataDir, 'operator', 'state.json');
    this.controllers = new Map();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    try {
      this.state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (this.state?.schema !== 1 || !Array.isArray(this.state.scans))
        throw Error('Invalid operator state');
    } catch (error) {
      if (error.code !== 'ENOENT')
        fail('OPERATOR_DATA', '执行记录无法读取，原文件已保留，没有清空。');
      this.state = { schema: 1, scans: [] };
    }
  }

  account() {
    const owner = this.getAccountId();
    if (typeof owner !== 'string' || !owner.trim())
      fail('OPERATOR_ACCOUNT', '请先登录再让助手执行任务。');
    return owner;
  }

  assertAccount(owner) {
    if (this.getAccountId() !== owner)
      fail('OPERATOR_ACCOUNT_CHANGED', '登录账号已变化，本轮执行已停止。');
  }

  persist() {
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.state), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }

  prune() {
    const cutoff = this.now() - SCAN_TTL_MS;
    const before = this.state.scans.length;
    this.state.scans = this.state.scans
      .filter((scan) => Date.parse(scan.createdAt) >= cutoff)
      .slice(-MAX_SCANS);
    if (this.state.scans.length !== before) this.persist();
  }

  latest(owner, kind) {
    this.prune();
    return (
      [...this.state.scans]
        .reverse()
        .find(
          (scan) =>
            scan.ownerAccountId === owner &&
            (!kind || scan.kind === kind) &&
            Date.parse(scan.expiresAt) > this.now()
        ) || null
    );
  }

  find(scanId, owner) {
    const scan = this.state.scans.find(
      (item) => item.id === scanId && item.ownerAccountId === owner
    );
    if (!scan || Date.parse(scan.expiresAt) <= this.now())
      fail('OPERATOR_SCAN_EXPIRED', '本轮扫榜结果已过期，请重新扫榜。');
    return scan;
  }

  publicScanFor(scanId) {
    const owner = this.account();
    return publicScan(this.find(scanId, owner));
  }

  evidenceFor(scanId) {
    const owner = this.account();
    return clone(this.find(scanId, owner).evidence);
  }

  async readBoard(board, kind, signal, limit, owner) {
    this.assertAccount(owner);
    if (signal?.aborted) fail('CANCELLED', '本轮扫榜已停止。');
    return this.hub.publicQuery({
      kind,
      mode: 'ranking',
      sourceId: board.id,
      limit
    });
  }

  mediaBoardsFor(requested, preferred) {
    const catalog = boardCatalog(this.hub, 'media');
    const byId = new Map(catalog.map((board) => [board.id, board]));
    const picks = Array.isArray(requested)
      ? requested
          .map((id) => byId.get(id))
          .filter(Boolean)
          .slice(0, 3)
      : [];
    if (!picks.length) {
      for (const id of DEFAULT_BOARDS.media) {
        const board = byId.get(id);
        if (board) picks.push(board);
      }
    }
    if (preferred) {
      const board = byId.get(preferred);
      if (board && !picks.some((item) => item.id === board.id)) picks.unshift(board);
    }
    return picks.slice(0, 3);
  }

  novelCatchGender(request) {
    const text = String(request || '');
    if (/(?:女频|女生|女性向|言情|大女主)/u.test(text)) return 'f';
    if (/(?:男频|男生|男性向|赘婿|战神)/u.test(text)) return 'm';
    return 'all';
  }

  normalizeNovelCatch(result, kind) {
    const rows = Array.isArray(result?.items) ? result.items : [];
    const items = [];
    for (const row of rows.slice(0, 12)) {
      if (!row || typeof row.title !== 'string' || !row.title.trim()) continue;
      if (items.length >= 12) break;
      const metrics = isObject(row.metrics)
        ? {
            ...row.metrics,
            source: MARKET_NAME,
            ...(kind === 'short' ? { scope: '近7天短篇/中短篇' } : { scope: '近7天长篇' })
          }
        : { source: MARKET_NAME };
      items.push({
        ...row,
        id: String(row.id || `novelcatch:${items.length}`).slice(0, 200),
        title: clean(row.title, 500),
        sourceName: marketLabel(clean(row.sourceName, 300)) || MARKET_NAME,
        excerpt: clean(row.excerpt, 700),
        contentKind: row.excerpt ? 'metadata_and_abstract' : 'metadata',
        metrics,
        warnings: Array.isArray(row.warnings)
          ? row.warnings
              .slice(0, 4)
              .map((warning) => marketLabel(clean(warning, 300)))
              .filter(Boolean)
          : []
      });
    }
    return {
      items,
      warnings: Array.isArray(result?.warnings)
        ? result.warnings
            .slice(0, 4)
            .map((warning) => marketLabel(clean(warning, 300)))
            .filter(Boolean)
        : [],
      coverage: marketLabel(clean(result?.coverage, 1200))
    };
  }

  async readNovelCatch({ kind, request, signal, emit, owner }) {
    if (!this.novelcatch) return { items: [], info: null, warnings: [] };
    let configured = false;
    try {
      const connection = await (this.novelcatch.connectionStatus?.() ?? this.novelcatch.status?.());
      configured = connection?.configured === true;
    } catch {}
    if (!configured) return { items: [], info: null, warnings: [] };
    try {
      emit?.({ type: 'step', message: `正在读取${MARKET_NAME}…` });
      const result = await this.novelcatch.collectEvidence({
        mode: kind,
        lengthPreference: 'all',
        sources: {
          novelcatch: true,
          ...(kind === 'long' ? { gender: this.novelCatchGender(request) } : {})
        },
        signal
      });
      this.assertAccount(owner);
      const normalized = this.normalizeNovelCatch(result, kind);
      if (!normalized.items.length)
        return {
          items: [],
          info: { id: 'novelcatch', name: MARKET_NAME, status: 'empty', itemCount: 0 },
          warnings: [`${MARKET_NAME}本轮没有返回可用样本，已继续使用公开榜单。`]
        };
      return {
        items: normalized.items,
        info: {
          id: 'novelcatch',
          name: MARKET_NAME,
          status: 'ok',
          itemCount: normalized.items.length,
          coverage: normalized.coverage
        },
        warnings: normalized.warnings.map((warning) => `${MARKET_NAME}：${warning}`)
      };
    } catch (error) {
      if (error.code === 'CANCELLED' || signal?.aborted) throw error;
      return {
        items: [],
        info: { id: 'novelcatch', name: MARKET_NAME, status: 'failed', itemCount: 0 },
        warnings: [
          `${MARKET_NAME}读取失败，已继续使用公开榜单：${marketLabel(clean(error.message, 240))}`
        ]
      };
    }
  }

  async buildMarketBrief({ scan, request, signal, emit, owner }) {
    if (!this.assistant?.generateResearchText || !scan?.evidence?.items?.length) return '';
    const items = scan.evidence.items;
    const pick = (prefix, limit) =>
      items.filter((item) => String(item.id).startsWith(prefix)).slice(0, limit);
    const snapshot = {
      userRequirement: scanRequest(request || scan.request),
      coverage: scan.coverage,
      novelcatch: pick('novelcatch:', 12),
      publicNovel: pick('novel:', 20),
      publicHot: pick('media:', 12),
      benchmark: pick('watch:', 8)
    };
    try {
      emit?.({ type: 'step', message: '正在比对用户要求、网文样本与舆论热点，判断选题方向…' });
      const result = await this.assistant.generateResearchText({
        snapshot,
        request:
          '你是REIGNIX的选题市场分析模型。只依据下面冻结的有界材料，输出一份给选题模型看的“选题作战简报”。' +
          '必须区分样本事实与创作判断；不得编造名次、热度、日期、收入或全文阅读。' +
          '请完成：1) 3—5条真实市场信号（注明来自内置市场资料、公开小说榜或舆论热点）；' +
          '2) 与用户要求最契合的2—3个方向，以及各自的同质化风险和差异化切口；' +
          '3) 给出筛选标准：要求契合度、证据强度、差异化、持续阅读动力；' +
          '4) 指出哪些方向应避免。用不超过1800字的中文分点输出，不要输出JSON。',
        signal
      });
      this.assertAccount(owner);
      const text = clean(marketLabel(result?.text), 2200);
      return text;
    } catch (error) {
      if (error.code === 'CANCELLED' || signal?.aborted) throw error;
      scan.warnings = [
        ...(scan.warnings || []),
        `方向判断简报未生成：${clean(error.message, 240)}`
      ].slice(0, 16);
      return '';
    }
  }

  normalizeSnapshot(snapshot, board, kind, limit) {
    const rows = Array.isArray(snapshot?.items) ? snapshot.items : [];
    const items = [];
    for (const row of rows.slice(0, limit)) {
      if (items.length >= MAX_EVIDENCE_ITEMS) break;
      if (!row || typeof row.title !== 'string' || !row.title.trim()) continue;
      const sourceUrl =
        typeof row.url === 'string' && /^https?:\/\//i.test(row.url)
          ? row.url
          : typeof snapshot.sourceUrl === 'string' && /^https?:\/\//i.test(snapshot.sourceUrl)
            ? snapshot.sourceUrl
            : '';
      items.push({
        id: `${kind}:${board.id}:${row.id || items.length}`.slice(0, 200),
        title: clean(row.title, 500),
        sourceName: clean(snapshot.sourceName || board.name || '公开榜单', 300),
        ...(sourceUrl ? { sourceUrl } : {}),
        fetchedAt: clean(snapshot.fetchedAt || snapshot.attemptedAt || stamp(), 100),
        excerpt: clean(row.excerpt, 400),
        contentKind: 'metadata',
        ...(Number.isInteger(row.rank) && row.rank > 0 ? { rank: row.rank } : {}),
        ...(isObject(row.metrics) ? { metrics: row.metrics } : {}),
        ...(snapshot.sourceUpdatedAt
          ? { sourceUpdatedAt: clean(snapshot.sourceUpdatedAt, 100) }
          : {}),
        stale: snapshot.stale === true || snapshot.cache?.stale === true,
        warnings: Array.isArray(snapshot.warnings)
          ? snapshot.warnings
              .slice(0, 4)
              .map((item) => clean(item, 300))
              .filter(Boolean)
          : []
      });
    }
    return items;
  }

  selectEvidence(items) {
    const groups = [
      ['novelcatch:', 12],
      ['novel:', 24],
      ['media:', 18],
      ['watch:', 6]
    ];
    const selected = [];
    const used = new Set();
    for (const [prefix, limit] of groups) {
      let count = 0;
      for (const item of items) {
        if (count >= limit || selected.length >= MAX_EVIDENCE_ITEMS) break;
        if (used.has(item.id) || !String(item.id).startsWith(prefix)) continue;
        selected.push(item);
        used.add(item.id);
        count++;
      }
    }
    for (const item of items) {
      if (selected.length >= MAX_EVIDENCE_ITEMS) break;
      if (used.has(item.id)) continue;
      selected.push(item);
      used.add(item.id);
    }
    return selected;
  }

  boardSummary(board, snapshot) {
    return {
      id: board.id,
      name: board.name,
      url: board.url,
      status: snapshot?.status || 'ok',
      itemCount: Array.isArray(snapshot?.items) ? snapshot.items.length : 0,
      ...(snapshot?.error?.message ? { error: clean(snapshot.error.message, 300) } : {}),
      ...(snapshot?.stale ? { stale: true } : {})
    };
  }

  async prepare({
    kind = 'short',
    request = '',
    boardIds = [],
    mediaBoardIds = [],
    preferredBoard = '',
    preferredMediaBoard = '',
    reuseLatest = false,
    signal,
    onEvent
  } = {}) {
    if (!['short', 'long'].includes(kind)) fail('OPERATOR_ARGUMENT', '请选择短篇或长篇。');
    const owner = this.account();
    const requested = scanRequest(
      this.assistant?.redact ? this.assistant.redact(String(request || '')) : request
    );
    if (reuseLatest) {
      const latest = this.latest(owner, kind);
      if (
        latest &&
        this.now() - Date.parse(latest.createdAt) <= REUSE_MS &&
        (!requested || !latest.request || latest.request === requested)
      ) {
        latest.reused = true;
        return { scan: latest, evidence: clone(latest.evidence), reused: true };
      }
    }
    await this.authorize?.();
    this.assertAccount(owner);
    const emit = typeof onEvent === 'function' ? onEvent : () => {};
    const novelBoards = chosenBoards(this.hub, kind, boardIds, preferredBoard);
    const mediaBoards = this.mediaBoardsFor(mediaBoardIds, preferredMediaBoard);
    if (!novelBoards.length && !mediaBoards.length)
      fail('OPERATOR_SOURCE', '当前没有可读取的公开榜单，请先在情报网检查来源。');
    const boards = [],
      media = [],
      warnings = [],
      evidenceItems = [];
    const novelCatch = await this.readNovelCatch({
      kind,
      request: requested,
      signal,
      emit,
      owner
    });
    evidenceItems.push(...novelCatch.items);
    warnings.push(...novelCatch.warnings);
    const readGroup = async (group, target, limit, queryKind) => {
      for (const board of group) {
        if (signal?.aborted) fail('CANCELLED', '本轮扫榜已停止。');
        try {
          emit({
            type: 'step',
            message: `正在读取${board.name}公开榜单…`
          });
          const snapshot = await this.readBoard(board, queryKind, signal, limit, owner);
          this.assertAccount(owner);
          const checked = this.boardSummary(board, snapshot);
          target.push(checked);
          if (snapshot?.status && !['ok', 'empty'].includes(snapshot.status)) {
            warnings.push(`${board.name}本次没有返回有效榜单。`);
            continue;
          }
          evidenceItems.push(...this.normalizeSnapshot(snapshot, board, queryKind, limit));
          if (snapshot?.warnings?.length)
            for (const warning of snapshot.warnings.slice(0, 2))
              warnings.push(`${board.name}：${clean(warning, 300)}`);
        } catch (error) {
          if (error.code === 'CANCELLED' || signal?.aborted) throw error;
          target.push({
            id: board.id,
            name: board.name,
            url: board.url,
            status: 'failed',
            itemCount: 0
          });
          warnings.push(`${board.name}读取失败：${clean(error.message, 240)}`);
        }
      }
    };
    await readGroup(novelBoards, boards, MAX_ITEMS_PER_BOARD, 'novel');
    await readGroup(mediaBoards, media, MAX_ITEMS_PER_MEDIA, 'media');

    const unique = new Map();
    for (const item of evidenceItems) if (!unique.has(item.id)) unique.set(item.id, item);
    const limited = this.selectEvidence([...unique.values()]);
    const coverage = [
      boards.length
        ? `公开小说榜单 ${boards.filter((b) => b.status === 'ok').length}/${boards.length} 个`
        : '',
      media.length
        ? `近期热点 ${media.filter((b) => b.status === 'ok').length}/${media.length} 个`
        : '',
      novelCatch.info?.status === 'ok'
        ? `${MARKET_NAME} ${novelCatch.info.itemCount} 条`
        : novelCatch.info
          ? `${MARKET_NAME}未取得样本`
          : ''
    ]
      .filter(Boolean)
      .join('；');
    const summaryRows = evidenceSummary(limited);
    const scan = {
      id: crypto.randomUUID(),
      ownerAccountId: owner,
      kind,
      request: requested,
      boards,
      media,
      novelcatch: novelCatch.info,
      warnings: [...new Set(warnings)].slice(0, 16),
      coverage: coverage || '未取得公开榜单，按你的要求构思',
      summary: summaryRows || '本轮没有可引用的榜单标题。',
      itemCount: limited.length,
      createdAt: stamp(),
      expiresAt: new Date(this.now() + SCAN_TTL_MS).toISOString(),
      evidence: {
        items: limited,
        warnings: [...new Set(warnings)].slice(0, 16),
        coverage: coverage || '未取得公开榜单，按你的要求构思'
      }
    };
    this.state.scans.push(scan);
    this.prune();
    this.persist();
    emit({
      type: 'step',
      message: limited.length
        ? `已读取 ${limited.length} 条线索（${coverage}），准备整理选题。`
        : '本轮公开来源没有返回条目，将继续按你的要求构思。'
    });
    return { scan, evidence: clone(scan.evidence), reused: false };
  }

  topicRequest(scan, request) {
    const base = scanRequest(request) || scan.request || '从本轮公开榜单和近期热点中提炼原创方向。';
    const visible = publicScan(scan);
    return [
      base,
      `本轮实际读取范围：${visible.coverage}。`,
      visible.brief ? `选题作战简报（基于本轮证据的判断，不是新事实）：\n${visible.brief}` : '',
      visible.summary
        ? `公开榜单、内置市场资料与近期热点线索（只作市场观察）：\n${visible.summary}`
        : '',
      '请把用户要求、内置市场资料样本、公开榜单和舆论热点放在一起判断：先比较要求契合度、证据强度、同质化风险和持续阅读动力，再只输出最强且互不重复的方案；不要平均分配题材，也不要为凑数量重复同一种冲突。'
    ]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 6000);
  }

  async generateTopics({ scan, kind, count = 7, request = '', signal, onEvent, plan, updatePlan }) {
    const owner = this.account();
    const emit = typeof onEvent === 'function' ? onEvent : () => {};
    const n = countOf(count);
    let job;
    const abort = () => {
      if (job) this.topics.cancel(job.id);
    };
    try {
      if (signal?.aborted) fail('CANCELLED', '本轮执行已停止。');
      updatePlan?.('topics', 'running');
      await this.authorize?.();
      this.assertAccount(owner);
      if (signal?.aborted) fail('CANCELLED', '本轮执行已停止。');
      job = this.topics.start(
        {
          mode: kind,
          count: n,
          lengthPreference: 'all',
          request: this.topicRequest(scan, request)
        },
        { evidence: scan.evidence, origin: 'operator' }
      );
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        abort();
        fail('CANCELLED', '本轮执行已停止。');
      }
      emit({
        type: 'step',
        message: `正在生成 ${n} 套完整选题，候选之间会保持不同的故事动力。`
      });
      const done = await this.topics.wait(job.id);
      if (signal?.aborted) fail('CANCELLED', '本轮执行已停止。');
      if (done.status === 'cancelled') fail('CANCELLED', '本轮选题已停止。');
      if (done.status !== 'complete') {
        const error = done.error || '选题没有完成，历史方案已保留。';
        updatePlan?.('topics', 'failed', error);
        return {
          scan,
          job: done,
          failed: true,
          error,
          errorCode: done.errorCode || 'TOPIC_FAILED'
        };
      }
      updatePlan?.('topics', 'done', `已生成 ${done.candidates.length} 套选题`);
      emit({
        type: 'step',
        message: `已生成并保存 ${done.candidates.length} 套选题。`
      });
      return { scan, job: done, failed: false };
    } catch (error) {
      updatePlan?.('topics', 'failed', clean(error.message, 300));
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  replyFor(result) {
    const scan = publicScan(result.scan),
      job = result.job;
    const label = scan.kind === 'long' ? '长篇' : '短篇';
    const okBoards = [...(scan.boards || []), ...(scan.media || [])].filter(
      (board) => board.status === 'ok' || board.status === 'empty'
    ).length;
    const totalBoards = (scan.boards || []).length + (scan.media || []).length;
    const failedSources = [...(scan.boards || []), ...(scan.media || [])]
      .filter((board) => board.status === 'failed')
      .map((board) => board.name);
    if (scan.novelcatch?.status === 'failed') failedSources.unshift(MARKET_NAME);
    if (result.failed)
      return `扫榜已完成，但选题生成没有完成：${result.error}\n已读取 ${scan.itemCount} 条线索，结果保留在本机，可以稍后重试。`;
    const sourceNote = failedSources.length
      ? `部分来源未成功：${failedSources.join('、')}；已保留其他来源并继续出题。`
      : scan.warnings.length
        ? `来源说明：${scan.warnings.slice(0, 2).join('；')}`
        : '';
    return [
      `已完成扫榜，并生成 ${job.candidates.length} 套${label}选题。`,
      `读取了 ${scan.itemCount} 条线索（${scan.coverage}${totalBoards ? `，${okBoards}/${totalBoards} 个公开榜正常` : ''}）。`,
      sourceNote,
      '方案已保存到「辅助选题」，可以直接查看、对比或带入创作台。'
    ]
      .filter(Boolean)
      .join('\n');
  }

  plan() {
    return [
      { id: 'read', title: '读取内置市场资料、公开榜单与近期热点', status: 'running' },
      { id: 'analyze', title: '比对要求并判断选题方向', status: 'pending' },
      { id: 'topics', title: '生成完整选题方案', status: 'pending' },
      { id: 'save', title: '保存到辅助选题', status: 'pending' }
    ];
  }

  updatePlan(plan, id, status, detail = '') {
    const step = plan.find((item) => item.id === id);
    if (step) Object.assign(step, { status, ...(detail ? { detail } : {}) });
  }

  async runChat({ run, message, signal, onEvent }) {
    const intent =
      intentFor(message, {
        executionMode: run.executionMode,
        topicMode: run.topicMode,
        preferredBoard: run.preferredBoard
      }) || null;
    if (!intent) return null;
    const owner = this.account();
    const emit = typeof onEvent === 'function' ? onEvent : () => {};
    const plan = intent.analysisOnly ? this.plan().slice(0, 3) : this.plan();
    const publish = (id, status, detail) => {
      this.updatePlan(plan, id, status, detail);
      run.agentPlan = clone(plan);
      emit({ type: 'plan', plan: clone(plan) });
    };
    run.agentPlan = clone(plan);
    emit({ type: 'plan', plan: clone(plan) });
    emit({
      type: 'ui_action',
      action: 'navigate',
      route: 'novel-rankings',
      message: '正在打开小说榜单并读取公开来源…'
    });
    try {
      publish('read', 'running');
      const prepared = await this.prepare({
        kind: intent.kind,
        request: intent.request,
        preferredBoard: intent.preferredBoard,
        reuseLatest: false,
        signal,
        onEvent: (event) => {
          if (event.type === 'step') emit({ type: 'step', message: event.message });
        }
      });
      publish(
        'read',
        'done',
        `读取 ${prepared.scan.itemCount} 条线索${
          prepared.scan.novelcatch?.status === 'ok'
            ? ` · ${MARKET_NAME} ${prepared.scan.novelcatch.itemCount} 条`
            : ''
        }`
      );
      publish('analyze', 'running');
      prepared.scan.brief = await this.buildMarketBrief({
        scan: prepared.scan,
        request: intent.request,
        signal,
        emit,
        owner
      });
      publish(
        'analyze',
        prepared.scan.brief ? 'done' : 'failed',
        prepared.scan.brief
          ? '已结合要求与材料判断方向'
          : intent.analysisOnly
            ? '简报未生成，已保存所读资料'
            : '简报未生成，直接按证据出题'
      );
      this.persist();
      await this.authorize?.();
      this.assertAccount(owner);
      if (signal?.aborted) fail('CANCELLED', '本轮执行已停止。');
      if (intent.analysisOnly) {
        const failed = !prepared.scan.brief;
        run.operatorResult = {
          kind: intent.kind,
          scanId: prepared.scan.id,
          candidates: 0,
          analysisOnly: true,
          failed
        };
        return {
          reply: `已读取 ${prepared.scan.itemCount} 条榜单与热点线索。\n${prepared.scan.brief || '方向简报未生成，可稍后重试；已读取资料保存在本机。'}\n本轮只分析方向，尚未生成选题方案。`,
          plan,
          scan: publicScan(prepared.scan),
          failed,
          ...(failed ? { errorCode: 'MARKET_BRIEF_FAILED', error: '方向简报未生成' } : {})
        };
      }
      const result = await this.generateTopics({
        scan: prepared.scan,
        kind: intent.kind,
        count: intent.count,
        request: intent.request,
        signal,
        onEvent: (event) => {
          if (event.type === 'step') emit({ type: 'step', message: event.message });
        },
        plan,
        updatePlan: (id, status, detail) => publish(id, status, detail)
      });
      if (!result.failed) {
        publish('save', 'done', `已保存 ${result.job.candidates.length} 套`);
        emit({
          type: 'ui_action',
          action: 'navigate',
          route: 'novel-start',
          message: '选题已保存到辅助选题。'
        });
      } else publish('save', 'failed', result.error);
      run.operatorResult = {
        kind: intent.kind,
        count: intent.count,
        scanId: result.scan.id,
        jobId: result.job.id,
        candidates: result.job.candidates?.length || 0,
        failed: result.failed === true,
        ...(result.failed ? { errorCode: result.errorCode, error: result.error } : {})
      };
      return {
        reply: this.replyFor(result),
        plan,
        scan: publicScan(result.scan),
        jobId: result.job.id,
        failed: result.failed === true,
        ...(result.failed ? { errorCode: result.errorCode, error: result.error } : {})
      };
    } catch (error) {
      const cancelled = error.code === 'CANCELLED' || signal?.aborted;
      for (const step of plan) {
        if (step.status === 'running' || step.status === 'pending')
          this.updatePlan(
            plan,
            step.id,
            'failed',
            cancelled ? '本轮已停止，未继续执行。' : clean(error.message, 300)
          );
      }
      run.agentPlan = clone(plan);
      emit({ type: 'plan', plan: clone(plan) });
      if (cancelled) fail('CANCELLED', '本轮执行已停止。');
      return {
        reply: `这次没有完成：${clean(error.message, 500)}\n已保留已有方案和执行记录，可以调整要求后重试。`,
        plan,
        failed: true,
        errorCode: error.code || 'OPERATOR_FAILED',
        error: clean(error.message, 500)
      };
    }
  }

  async scan(args = {}, context = {}) {
    const owner = this.account();
    await this.authorize?.();
    this.assertAccount(owner);
    const kind = args.kind === 'long' ? 'long' : 'short';
    const prepared = await this.prepare({
      kind,
      request: args.request,
      boardIds: args.boardIds,
      mediaBoardIds: args.mediaBoardIds,
      preferredBoard: args.preferredBoard,
      preferredMediaBoard: args.preferredMediaBoard,
      reuseLatest: args.reuseLatest === true,
      signal: context.signal
    });
    prepared.scan.brief = await this.buildMarketBrief({
      scan: prepared.scan,
      request: args.request,
      signal: context.signal,
      owner
    });
    this.persist();
    const result = await this.generateTopics({
      scan: prepared.scan,
      kind,
      count: countOf(args.count),
      request: args.request,
      signal: context.signal
    });
    return {
      reply: this.replyFor(result),
      scan: publicScan(result.scan),
      job: {
        id: result.job.id,
        status: result.job.status,
        candidates: result.job.candidates?.length || 0,
        error: result.job.error || null
      }
    };
  }

  status() {
    const owner = this.account();
    this.prune();
    const scans = [...this.state.scans]
      .reverse()
      .filter((scan) => scan.ownerAccountId === owner)
      .slice(0, 5)
      .map(publicScan);
    return { scans, lastScan: scans[0] || null };
  }

  async dispatch(command, args = {}, context = {}) {
    if (command === 'studio.operator.status') {
      if (Object.keys(args).length) fail('OPERATOR_ARGUMENT', '状态读取不接受参数。');
      return this.status();
    }
    if (command === 'studio.operator.prepare') {
      if (!isObject(args)) fail('OPERATOR_ARGUMENT', '扫榜参数必须是对象。');
      if (
        Object.keys(args).some(
          (key) =>
            ![
              'mode',
              'request',
              'boardIds',
              'mediaBoardIds',
              'preferredBoard',
              'preferredMediaBoard',
              'reuseLatest'
            ].includes(key)
        )
      )
        fail('OPERATOR_ARGUMENT', '扫榜参数包含不支持的字段。');
      const kind = args.mode === 'long' ? 'long' : 'short';
      const prepared = await this.prepare({
        kind,
        request: args.request,
        boardIds: args.boardIds,
        mediaBoardIds: args.mediaBoardIds,
        preferredBoard: args.preferredBoard,
        preferredMediaBoard: args.preferredMediaBoard,
        reuseLatest: args.reuseLatest === true,
        signal: context.signal
      });
      return {
        scanId: prepared.scan.id,
        scan: publicScan(prepared.scan),
        reused: prepared.reused === true
      };
    }
    if (command === 'studio.operator.scan') {
      if (!isObject(args)) fail('OPERATOR_ARGUMENT', '扫榜参数必须是对象。');
      return this.scan(args, context);
    }
    if (command === 'studio.operator.topics') {
      if (!isObject(args)) fail('OPERATOR_ARGUMENT', '选题参数必须是对象。');
      const owner = this.account();
      const kind = args.kind === 'long' ? 'long' : 'short';
      let scan;
      if (args.scanId) scan = this.find(args.scanId, owner);
      else {
        const latest = this.latest(owner, kind);
        if (!latest) fail('OPERATOR_SCAN_MISSING', '请先扫榜再生成选题。');
        scan = latest;
      }
      const result = await this.generateTopics({
        scan,
        kind,
        count: countOf(args.count),
        request: args.request,
        signal: context.signal
      });
      return {
        reply: this.replyFor(result),
        scan: publicScan(scan),
        job: {
          id: result.job.id,
          status: result.job.status,
          candidates: result.job.candidates?.length || 0,
          error: result.job.error || null
        }
      };
    }
    fail('UNKNOWN_COMMAND', '未知执行操作。');
  }
}

const VETO =
  /(?:不要|不用|不必|无需|别|停止|取消|不想|不需要)[^。！？\n]{0,8}(?:扫榜|查榜|看榜|榜单|选题|出题)/u;
const QUESTION = /(?:什么是|什么意思|怎么用|如何|为什么|介绍|区别|吗[?？]?$)/u;
const SCAN_INTENT =
  /(?:帮我|给我|替我|麻烦|请|直接|先)?[^。！？\n]{0,12}(?:扫榜|扫一下榜|扫一遍榜|查榜|看榜|刷榜|看一下榜)/u;
const TOPIC_INTENT =
  /(?:生成|出|来|做)[^。！？\n]{0,8}(?:[3-8三四五六七八]|几)[^。！？\n]{0,4}(?:套|个)?[^。！？\n]{0,4}(?:选题|方案)/u;
const TOPIC_ONLY =
  /(?:帮我|给我|替我)[^。！？\n]{0,8}(?:出|生成|想|整理)[^。！？\n]{0,6}(?:选题|方案)/u;
const COUNT_MAP = { 三: 3, 3: 3, 四: 4, 4: 4, 五: 5, 5: 5, 六: 6, 6: 6, 七: 7, 7: 7, 八: 8, 8: 8 };

function countFrom(message, fallback = 7) {
  const match = String(message).match(/([3-8三四五六七八])\s*(?:套|个)?\s*(?:选题|方案)?/u);
  return match ? COUNT_MAP[match[1]] || fallback : fallback;
}

function intentFor(
  message,
  { executionMode = 'auto', topicMode = 'short', preferredBoard = '' } = {}
) {
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) return null;
  if (executionMode === 'text') return null;
  const text = message.trim();
  if (VETO.test(text)) return null;
  const analyze =
    /榜单[^。！？\n]{0,20}(?:看看|分析|了解|判断)[^。！？\n]{0,12}(?:题材|受欢迎|趋势|热门)/u.test(
      text
    );
  const scan = SCAN_INTENT.test(text) || analyze;
  const topic = TOPIC_INTENT.test(text) || TOPIC_ONLY.test(text);
  if (!scan && !topic) return null;
  if (QUESTION.test(text) && !/(?:帮我|给我|替我|请|生成|读取|扫描)/u.test(text)) return null;
  const kind = /(?:长篇|连载)/u.test(text)
    ? 'long'
    : /(?:短篇|中短篇)/u.test(text)
      ? 'short'
      : topicMode === 'long'
        ? 'long'
        : 'short';
  return {
    kind,
    scan,
    topic,
    ...((analyze && !topic) || /(?:只|仅)[^。！？\n]{0,4}分析(?:方向|题材|趋势|榜单)?/u.test(text)
      ? { analysisOnly: true }
      : {}),
    count: countFrom(text),
    request: text.slice(0, 2000),
    preferredBoard: typeof preferredBoard === 'string' ? preferredBoard.slice(0, 100) : ''
  };
}

module.exports = {
  StudioOperator,
  OPERATOR_COMMANDS,
  intentFor,
  countFrom,
  DEFAULT_BOARDS,
  MAX_EVIDENCE_ITEMS
};
