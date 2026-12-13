'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const SCHEMA = 'reignix.topic-candidates.v1';
const TOPIC_READ_ONLY = ['novel.topic.get', 'novel.topic.list'];
const TOPIC_COMMANDS = [
  ...TOPIC_READ_ONLY,
  'novel.topic.start',
  'novel.topic.cancel',
  'novel.topic.save',
  'novel.topic.writeShort'
];
const ACTIVE = ['queued', 'collecting', 'generating'];
const clone = (value) => JSON.parse(JSON.stringify(value));
const stamp = () => new Date().toISOString();
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function text(value, limit, name, optional = false) {
  if (optional && (value === undefined || value === '')) return '';
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > limit ||
    value.includes('\0')
  )
    fail('TOPIC_ARGUMENT', `${name}为空或超过允许长度。`);
  return value.trim();
}
function modeOf(value) {
  if (!['short', 'long'].includes(value)) fail('TOPIC_ARGUMENT', '请选择短篇或长篇选题。');
  return value;
}
function normalizeEvidence(value) {
  if (!object(value) || !Array.isArray(value.items) || value.items.length > 60)
    fail('TOPIC_EVIDENCE', '市场材料格式不正确或超过60条，请缩小调查范围。');
  const ids = new Set();
  const items = value.items.map((entry) => {
    if (!object(entry)) fail('TOPIC_EVIDENCE', '市场材料缺少有效条目。');
    const id = text(entry.id, 200, '来源编号');
    if (ids.has(id)) fail('TOPIC_EVIDENCE', '市场材料含重复来源编号，请重新读取。');
    ids.add(id);
    const item = {
      id,
      title: text(entry.title, 500, '来源标题'),
      sourceName: text(entry.sourceName, 300, '来源名称'),
      // Public service projections deliberately omit intermediary URLs with null.
      // The evidence identity and source text remain usable without a public link.
      sourceUrl: text(entry.sourceUrl ?? '', 4096, '来源地址', true),
      fetchedAt: text(entry.fetchedAt, 100, '采集时间', true),
      excerpt: text(entry.excerpt, 4000, '来源摘录', true),
      contentKind: text(entry.contentKind, 100, '材料范围', true) || 'metadata',
      ...(entry.rank !== undefined && entry.rank !== null ? { rank: entry.rank } : {}),
      ...(object(entry.metrics) ? { metrics: clone(entry.metrics) } : {}),
      ...(entry.sourceUpdatedAt
        ? { sourceUpdatedAt: text(entry.sourceUpdatedAt, 100, '来源更新时间') }
        : {}),
      stale: entry.stale === true,
      warnings: Array.isArray(entry.warnings)
        ? entry.warnings.slice(0, 8).map((s) => text(s, 500, '来源提示'))
        : []
    };
    if (item.sourceUrl) {
      let url;
      try {
        url = new URL(item.sourceUrl);
      } catch {
        fail('TOPIC_EVIDENCE', '市场材料包含无效来源地址。');
      }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
        fail('TOPIC_EVIDENCE', '市场材料包含不可用的来源地址。');
    }
    if (item.rank !== undefined && (!Number.isInteger(item.rank) || item.rank < 1))
      fail('TOPIC_EVIDENCE', '来源名次无效，不能用于选题依据。');
    return item;
  });
  const result = {
    items,
    warnings: Array.isArray(value.warnings)
      ? value.warnings.slice(0, 16).map((s) => text(s, 1000, '调查提示'))
      : [],
    ...(typeof value.coverage === 'string'
      ? { coverage: text(value.coverage, 2000, '调查范围', true) }
      : object(value.coverage)
        ? { coverage: clone(value.coverage) }
        : {})
  };
  if (JSON.stringify(result).length > 120000)
    fail('TOPIC_EVIDENCE', '市场材料过大，请减少来源后重试。');
  return result;
}
function cleanOptionalText(value, limit) {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\0/g, '').trim();
  return trimmed ? trimmed.slice(0, limit) : '';
}
function normalizeExecutionCard(raw) {
  if (!object(raw)) return null;
  const positioning = cleanOptionalText(raw.positioning, 800);
  const tags = Array.isArray(raw.tags)
    ? raw.tags.slice(0, 12).map((t) => cleanOptionalText(t, 40)).filter(Boolean)
    : [];
  const characters = Array.isArray(raw.characters)
    ? raw.characters
        .slice(0, 10)
        .filter((c) => object(c))
        .map((c) => ({
          name: cleanOptionalText(c.name, 60),
          role: cleanOptionalText(c.role, 80),
          note: cleanOptionalText(c.note, 360)
        }))
        .filter((c) => c.name || c.note)
    : [];
  const gears = Array.isArray(raw.gears)
    ? raw.gears.slice(0, 8).map((g) => cleanOptionalText(g, 360)).filter(Boolean)
    : [];
  const chapters = Array.isArray(raw.chapters)
    ? raw.chapters
        .slice(0, 20)
        .filter((c) => object(c))
        .map((c) => ({
          ch: cleanOptionalText(c.ch || c.title || '', 80),
          text: cleanOptionalText(c.text || c.summary || '', 360)
        }))
        .filter((c) => c.ch || c.text)
    : [];
  const ledger = Array.isArray(raw.ledger)
    ? raw.ledger.slice(0, 12).map((l) => cleanOptionalText(l, 360)).filter(Boolean)
    : [];
  if (!positioning && !characters.length && !gears.length && !chapters.length && !ledger.length)
    return null;
  return { positioning, tags, characters, gears, chapters, ledger };
}
function normalizeCandidates(
  values,
  mode,
  evidence = [],
  { generated = false, count, lengthPreference = 'all' } = {}
) {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > 8 ||
    (count && values.length !== count)
  )
    fail('TOPIC_OUTPUT', '模型没有返回约定数量的完整选题；本轮未采用，请重试。');
  const validIds = new Set(evidence.map((e) => e.id));
  return values.map((value) => {
    if (!object(value)) fail('TOPIC_OUTPUT', '选题内容不完整，本轮未采用。');
    const title = text(value.title, 120, '选题书名');
    const seed = text(value.seed, mode === 'long' ? 20000 : 40002, '完整故事种子');
    if (
      mode === 'short' &&
      (!['short', 'medium'].includes(value.length) ||
        (generated && lengthPreference !== 'all' && value.length !== lengthPreference))
    )
      fail('TOPIC_OUTPUT', '选题篇幅与本轮要求不一致，本轮未采用。');
    const evidenceIds =
      generated && Array.isArray(value.evidenceIds) ? [...new Set(value.evidenceIds)] : [];
    if (
      evidenceIds.length > 8 ||
      evidenceIds.some((id) => typeof id !== 'string' || !validIds.has(id)) ||
      (generated && evidence.length && !evidenceIds.length)
    )
      fail('TOPIC_OUTPUT_EVIDENCE', '选题引用了未读取的来源或缺少市场依据，本轮未采用。');
    const plan = mode === 'long' ? (object(value.plan) ? value.plan : value) : null;
    if (
      plan &&
      ((plan.targetWords !== undefined &&
        (!Number.isInteger(plan.targetWords) ||
          plan.targetWords < 20000 ||
          plan.targetWords > 20000000 ||
          plan.targetWords % 10000)) ||
        (plan.targetVolumes !== undefined &&
          (!Number.isInteger(plan.targetVolumes) ||
            plan.targetVolumes < 1 ||
            plan.targetVolumes > 1000)))
    )
      fail('TOPIC_OUTPUT', '长篇目标字数或卷数无效，本轮未采用。');
    const executionCard = normalizeExecutionCard(value.executionCard || value.card);
    const spiritualKernel = cleanOptionalText(value.spiritualKernel || plan?.spiritualKernel, 80);
    const categories = Array.isArray(value.categories)
      ? value.categories.slice(0, 2).map((c) => cleanOptionalText(c, 40)).filter(Boolean)
      : [];
    const tags = Array.isArray(value.tags)
      ? value.tags.slice(0, 12).map((t) => cleanOptionalText(t, 40)).filter(Boolean)
      : [];
    const track = plan && ['classic', 'adapt'].includes(plan.track) ? plan.track : '';
    return {
      id: crypto.randomUUID(),
      title,
      seed,
      ...(mode === 'short'
        ? { length: value.length }
        : {
            plan: {
              lane: text(plan.lane, 100, '题材', true),
              stance: text(plan.stance, 300, '主题', true),
              editingArchetype: text(plan.editingArchetype, 100, '叙事原型', true),
              targetWords: plan.targetWords || 5000000,
              targetVolumes: plan.targetVolumes || 8,
              ...(track ? { track } : {}),
              ...(spiritualKernel ? { spiritualKernel } : {})
            }
          }),
      ...(spiritualKernel ? { spiritualKernel } : {}),
      ...(categories.length ? { categories } : {}),
      ...(tags.length ? { tags } : {}),
      ...(executionCard ? { executionCard } : {}),
      rationale: text(value.rationale, 1200, '选题说明', true),
      evidenceIds,
      evidence: generated
        ? evidence.filter((entry) => evidenceIds.includes(entry.id))
        : Array.isArray(value.evidence)
          ? value.evidence
              .slice(0, 8)
              .filter((entry) => typeof entry === 'string')
              .map((entry) => text(entry, 500, '待核验来源'))
          : [],
      evidenceVerified: generated && evidenceIds.length > 0
    };
  });
}
function parseResult(content, input, evidence) {
  const raw = typeof content === 'string' ? content.trim() : '';
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(raw);
  let result;
  try {
    result = JSON.parse(fence ? fence[1] : raw);
  } catch {
    fail('TOPIC_OUTPUT', '模型未返回完整可读取的选题，本轮未采用。请重试。');
  }
  if (result?.schema !== SCHEMA || result.mode !== input.mode)
    fail('TOPIC_OUTPUT', '模型返回的选题类型不匹配，本轮未采用。');
  return normalizeCandidates(result.candidates, input.mode, evidence, {
    generated: true,
    count: input.count,
    lengthPreference: input.lengthPreference
  });
}

class NovelTopicService {
  constructor({ dataDir, assistant, getAccountId, collectEvidence, authorize }) {
    this.assistant = assistant;
    this.getAccountId = getAccountId || (() => 'local');
    this.collectEvidence = collectEvidence;
    this.authorize = authorize;
    this.file = path.join(dataDir, 'novel-topics', 'state.json');
    this.controllers = new Map();
    this.tasks = new Map();
    this.writingStarts = new Map();
    this.closed = false;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    try {
      this.state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (
        this.state?.schema !== 1 ||
        !Array.isArray(this.state.jobs) ||
        !Array.isArray(this.state.drafts) ||
        this.state.jobs.some(
          (job) =>
            !object(job) || typeof job.id !== 'string' || typeof job.ownerAccountId !== 'string'
        )
      )
        throw Error('Invalid topic state');
    } catch (error) {
      if (error.code === 'ENOENT') this.state = { schema: 1, jobs: [], drafts: [] };
      else fail('TOPIC_DATA', '选题记录无法读取，原文件已保留，没有清空。');
    }
    let recovered = false;
    for (const job of this.state.jobs)
      if (ACTIVE.includes(job.status)) {
        Object.assign(job, {
          status: 'interrupted',
          finishedAt: stamp(),
          error: '软件曾退出，本轮选题已中断。历史候选保留，可重新生成。'
        });
        recovered = true;
      }
    if (recovered) this.persist();
  }
  account() {
    const account = this.getAccountId();
    if (typeof account !== 'string' || !account.trim())
      fail('TOPIC_ACCOUNT', '请先登录再使用辅助选题。');
    return account;
  }
  assertAccount(owner) {
    if (this.getAccountId() !== owner)
      fail('TOPIC_ACCOUNT_CHANGED', '登录账号已变化，本轮选题已停止，未采用迟到结果。');
  }
  persist() {
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.state), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
  public(job) {
    const { ownerAccountId, providerFingerprint, ...result } = job;
    return clone(result);
  }
  get(id) {
    const owner = this.account();
    const job = this.state.jobs.find((entry) => entry.id === id && entry.ownerAccountId === owner);
    if (!job) fail('TOPIC_NOT_FOUND', '当前账号没有这次选题记录。');
    return this.public(job);
  }
  async writeShort(args) {
    if (!object(args) || Object.keys(args).some((key) =>
      !['jobId', 'candidateId', 'requirements', 'bodyTargetWords', 'conversation'].includes(key)))
      fail('TOPIC_ARGUMENT', '请选择已保存的市场选题。');
    const owner = this.account();
    const job = this.get(args.jobId);
    const candidate = job.candidates.find((item) => item.id === args.candidateId);
    if (job.input.mode !== 'short' || job.status !== 'complete' ||
        !['assistant_market', 'operator', 'generated'].includes(job.origin) || !candidate)
      fail('TOPIC_SELECTION', '当前批次没有这套已完成的短篇市场选题。');
    if (!candidate.evidenceVerified || !candidate.evidenceIds?.length ||
        !candidate.evidenceIds.every((id) => candidate.evidence.some((row) => row.id === id)))
      fail('TOPIC_EVIDENCE', '这套方案没有可核对的市场依据，请先完成扫榜选题。');
    const requirements = text(args.requirements, 14000, '写作补充要求', true);
    const requestId = 'market-short-' + crypto.createHash('sha256')
      .update(JSON.stringify([owner, job.id, candidate.id])).digest('hex');
    const bodyTargetWords = args.bodyTargetWords ?? job.input.bodyTargetWords ??
      (candidate.length === 'medium' ? 15001 : 8000);
    let originRun;
    if (job.marketRunId && args.conversation) {
      if (!object(args.conversation) || !Object.keys(args.conversation).length ||
          Object.keys(args.conversation).some((key) => !['sessionId', 'projectId', 'scope'].includes(key)))
        fail('TOPIC_ARGUMENT', '当前会话标识无效。');
      const origin = this.assistant.chats.runs.find((row) =>
        row.id === job.marketRunId && this.assistant.ownsRun(row));
      if (origin) {
        const scope = this.assistant.conversations.resolve(args.conversation);
        if (!scope.record?.archivedAt && scope.sessionKey === this.assistant.chatSessionKey(origin))
          originRun = origin;
      }
    }
    await this.authorize?.();
    this.assertAccount(owner);
    let start = this.writingStarts.get(requestId);
    if (!start) {
      start = this.startWriting({ job, candidate, requestId, requirements, bodyTargetWords });
      this.writingStarts.set(requestId, start);
    }
    try {
      const result = await start;
      this.assertAccount(owner);
      if (originRun && this.assistant.chats.runs.includes(originRun)) {
        const stored = this.state.jobs.find((row) => row.ownerAccountId === owner && row.id === job.id);
        if (!stored) fail('TOPIC_NOT_FOUND', '原选题批次已不可用。');
        const previous = stored.lastWritingSelection;
        stored.lastWritingSelection = {
          candidateId: candidate.id, projectId: result.projectId, writingRunId: result.id,
          marketRunId: job.marketRunId, sessionKey: this.assistant.chatSessionKey(originRun), selectedAt: stamp()
        };
        try {
          this.persist();
        } catch (error) {
          if (previous) stored.lastWritingSelection = previous;
          else delete stored.lastWritingSelection;
          throw error;
        }
        this.assistant.linkWritingTask(originRun, result);
      }
      return result;
    } finally {
      if (this.writingStarts.get(requestId) === start) this.writingStarts.delete(requestId);
    }
  }
  list(args = {}) {
    const owner = this.account();
    if (args.mode !== undefined) modeOf(args.mode);
    return {
      items: this.state.jobs
        .filter(
          (job) => job.ownerAccountId === owner && (!args.mode || job.input.mode === args.mode)
        )
        .slice(-50)
        .reverse()
        .map((job) => this.public(job)),
      drafts: Object.fromEntries(
        this.state.drafts
          .filter((d) => d.ownerAccountId === owner)
          .map((d) => [d.mode, clone(d.value)])
      )
    };
  }
  async fromAssistantMarket({ runId, intent, report, signal }) {
    signal.throwIfAborted();
    this.assistant.reloadProviders?.();
    const provider = this.assistant.providerForRole('research');
    const { topicEvidence, topicInput } = require('./assistant-topic-evidence.cjs');
    const { bodyTargetWords, ...input } = topicInput(intent);
    const evidence = topicEvidence(report, intent, provider);
    const job = this.start(
      { ...input, providerId: provider.id },
      { origin: 'assistant_market', marketRunId: runId, bodyTargetWords, evidence, signal }
    );
    const done = await this.wait(job.id);
    signal.throwIfAborted();
    if (done.status !== 'complete')
      fail(done.errorCode || 'TOPIC_FAILED', done.error || '本轮完整选题没有生成。');
    return done;
  }
  start(args = {}, options = {}) {
    if (this.closed) fail('TOPIC_CLOSED', '软件正在关闭，暂不能生成选题。');
    if (
      !object(args) ||
      Object.keys(args).some(
        (k) =>
          ![
            'mode',
            'lengthPreference',
            'count',
            'request',
            'providerId',
            'sources',
            'scanId'
          ].includes(k)
      )
    )
      fail('TOPIC_ARGUMENT', '选题请求包含不支持的字段。');
    const owner = this.account(),
      mode = modeOf(args.mode);
    const count = args.count ?? 3,
      lengthPreference = args.lengthPreference || 'all';
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 8 ||
      !['all', 'short', 'medium'].includes(lengthPreference)
    )
      fail('TOPIC_ARGUMENT', '每次生成1至8套选题，请核对篇幅选择。');
    let scan = null;
    if (args.scanId !== undefined) {
      if (typeof args.scanId !== 'string' || !args.scanId || args.scanId.length > 100)
        fail('TOPIC_ARGUMENT', '扫榜结果编号无效，请重新扫榜。');
      scan = this.resolveScan?.(args.scanId, owner) || null;
      if (!scan) fail('TOPIC_SCAN_MISSING', '本轮扫榜结果已失效，请重新扫榜后再生成选题。');
    }
    const preparedEvidence = options.evidence || scan?.evidence || null;
    if (
      args.sources !== undefined &&
      (!object(args.sources) ||
        JSON.stringify(args.sources).length > 6000 ||
        Object.keys(args.sources).some(
          (field) => !['novelcatch', 'gender', 'keywords', 'categoryIds'].includes(field)
        ))
    )
      fail('TOPIC_ARGUMENT', '来源选择无效或过大。');
    if (args.sources?.novelcatch !== undefined && typeof args.sources.novelcatch !== 'boolean')
      fail('TOPIC_ARGUMENT', '请选择是否结合市场资料。');
    if (args.sources?.gender !== undefined && !['m', 'f'].includes(args.sources.gender))
      fail('TOPIC_ARGUMENT', '请选择男频或女频市场范围。');
    if (
      args.sources?.keywords !== undefined &&
      (!Array.isArray(args.sources.keywords) ||
        args.sources.keywords.length > 5 ||
        args.sources.keywords.some(
          (word) => typeof word !== 'string' || !word.trim() || word.length > 100
        ))
    )
      fail('TOPIC_ARGUMENT', '查询关键词应为1至5个短语。');
    if (
      args.sources?.categoryIds !== undefined &&
      (!Array.isArray(args.sources.categoryIds) ||
        args.sources.categoryIds.length > 5 ||
        args.sources.categoryIds.some((id) => !Number.isSafeInteger(id) || id < 0))
    )
      fail('TOPIC_ARGUMENT', '来源分类选择无效。');
    if (args.sources?.novelcatch && !this.collectEvidence && !preparedEvidence)
      fail('TOPIC_EVIDENCE', '市场资料尚未接通，请配置连接或关闭市场资料后构思。');
    this.assistant.reloadProviders?.();
    const provider = args.providerId
      ? this.assistant.provider(args.providerId)
      : this.assistant.providerForRole('research');
    const resolved = this.assistant.resolveCanvasProvider(provider.id);
    const baseRequest = this.assistant.redact(text(args.request, 6000, '选题要求', true));
    const input = {
      mode,
      lengthPreference,
      count,
      ...(options.bodyTargetWords ? { bodyTargetWords: options.bodyTargetWords } : {}),
      request: scan?.brief
        ? `${baseRequest}\n\n选题作战简报（基于本轮证据的判断，不是新事实）：\n${scan.brief}`.slice(
            0,
            6000
          )
        : baseRequest,
      sources: args.sources === undefined ? {} : clone(args.sources),
      ...(scan ? { scanId: scan.id } : {})
    };
    const duplicate = this.state.jobs.find(
      (job) =>
        job.ownerAccountId === owner &&
        ACTIVE.includes(job.status) &&
        (job.marketRunId || null) === (options.marketRunId || null) &&
        job.providerId === provider.id &&
        JSON.stringify(job.input) === JSON.stringify(input)
    );
    if (duplicate) return this.public(duplicate);
    if (this.controllers.size >= 2)
      fail('TOPIC_BUSY', '已有两次选题任务在运行，请等完成或先停止。');
    const job = {
      id: crypto.randomUUID(),
      ownerAccountId: owner,
      input,
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      providerFingerprint: resolved.configFingerprint,
      origin: options.origin || 'generated',
      ...(options.marketRunId ? { marketRunId: options.marketRunId } : {}),
      status: 'queued',
      createdAt: stamp(),
      evidence: { items: [], warnings: [] },
      candidates: []
    };
    this.state.jobs.push(job);
    try {
      this.persist();
    } catch (error) {
      this.state.jobs.pop();
      throw error;
    }
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const check = () => {
      if (signal.aborted || this.closed) fail('CANCELLED', '本轮选题已停止。');
      this.assertAccount(owner);
    };
    const task = Promise.resolve()
      .then(async () => {
        check();
        await this.authorize?.();
        check();
        job.status = preparedEvidence ? 'generating' : 'collecting';
        this.persist();
        const collected = preparedEvidence
          ? preparedEvidence
          : this.collectEvidence
            ? await this.collectEvidence({
                ...clone(input),
                ownerAccountId: owner,
                signal
              })
            : { items: [], warnings: ['本次未接入市场材料，候选仅按你的要求构思。'] };
        check();
        const evidence = JSON.parse(
          this.assistant.redact(JSON.stringify(normalizeEvidence(collected)))
        );
        job.evidence = {
          items: [],
          warnings: evidence.warnings,
          ...(evidence.coverage ? { coverage: evidence.coverage } : {})
        };
        job.evidenceCount = evidence.items.length;
        job.evidenceSha256 = crypto
          .createHash('sha256')
          .update(JSON.stringify(evidence))
          .digest('hex');
        job.status = 'generating';
        this.persist();
        // Long or multi-candidate batches are split so a normal model output
        // window can still return complete seeds instead of a truncated plan.
        const batches = require('./novel-topic-budget.cjs').planTopicBatches(
          provider,
          input,
          evidence
        );
        if (
          job.origin === 'assistant_market' &&
          batches.some((batch) => !batch.evidence.items.length)
        )
          fail(
            'CONTEXT_NEEDS_SPLIT',
            '所选模型无法为每套选题提供本轮依据。请检查模型的上下文设置。'
          );
        const candidates = [],
          usage = {};
        const addUsage = (result) => {
          for (const [key, value] of Object.entries(result.usage || {}))
            if (typeof value === 'number' && Number.isFinite(value))
              usage[key] = (usage[key] || 0) + value;
        };
        for (const batch of batches) {
          const size = batch.count;
          await this.authorize?.();
          check();
          const generationRequest = {
            providerId: job.providerId,
            expectedProviderFingerprint: job.providerFingerprint,
            input: {
              ...clone(input),
              count: size,
              allowedEvidenceIds: batch.evidence.items.map((item) => item.id),
              ...(candidates.length
                ? { previousCandidateTitles: candidates.map((item) => item.title) }
                : {})
            },
            evidence: batch.evidence,
            signal
          };
          let result = await this.assistant.generateTopicText(generationRequest);
          addUsage(result);
          check();
          await this.authorize?.();
          check();
          let parsed;
          try {
            parsed = parseResult(
              this.assistant.redact(result.text),
              { ...input, count: size },
              batch.evidence.items
            );
          } catch (error) {
            if (error.code !== 'TOPIC_OUTPUT_EVIDENCE') throw error;
            await this.authorize?.();
            check();
            result = await this.assistant.generateTopicText({
              ...generationRequest,
              input: {
                ...generationRequest.input,
                correction:
                  '上次来源引用未通过校验。请重新返回完整候选，evidenceIds只能逐字复制 allowedEvidenceIds 中的值，不能使用序号、标题或新编号；每个引用必须实际支持方案。来源列表为空才返回空数组。不得编造来源。',
                previousRejectedCandidates: this.assistant.redact(result.text)
              }
            });
            addUsage(result);
            check();
            parsed = parseResult(
              this.assistant.redact(result.text),
              { ...input, count: size },
              batch.evidence.items
            );
          }
          candidates.push(...parsed);
        }
        if (candidates.length !== input.count)
          fail('TOPIC_OUTPUT', '模型没有返回约定数量的完整选题；本轮未采用，请重试。');
        if (
          job.origin === 'assistant_market' &&
          (candidates.some(({ seed, rationale }) => seed.length < 240 || rationale.length < 40) ||
            new Set(candidates.map(({ title }) => title.normalize('NFKC'))).size !== input.count ||
            new Set(candidates.map(({ seed }) => seed)).size !== input.count)
        )
          fail('TOPIC_OUTPUT', '候选缺少详细故事或有重复；本轮未采用，可沿用调研资料重试。');
        const citedIds = new Set(candidates.flatMap((candidate) => candidate.evidenceIds));
        job.evidence.items = evidence.items
          .filter((entry) => citedIds.has(entry.id))
          .map((entry) => ({ ...entry, excerpt: entry.excerpt.slice(0, 500) }));
        for (const candidate of candidates)
          candidate.evidence = job.evidence.items.filter((entry) =>
            candidate.evidenceIds.includes(entry.id)
          );
        Object.assign(job, {
          candidates,
          usage,
          batchCount: batches.length,
          status: 'complete',
          finishedAt: stamp()
        });
        this.persist();
      })
      .catch((error) => {
        if (controller.signal.aborted || this.closed) return;
        if (options.signal?.aborted) {
          Object.assign(job, {
            status: 'cancelled',
            candidates: [],
            error: '本轮选题已停止，历史候选保留。',
            finishedAt: stamp()
          });
          this.persist();
          return;
        }
        Object.assign(job, {
          status: 'failed',
          candidates: [],
          errorCode: error.code || 'TOPIC_FAILED',
          error: this.assistant
            .redact(String(error.message || '生成选题失败，请重试。'))
            .slice(0, 1200),
          finishedAt: stamp()
        });
        this.persist();
      })
      .finally(() => {
        this.controllers.delete(job.id);
        this.tasks.delete(job.id);
      });
    // Observe a failed local save while retaining it for idle() and the UI.
    task.catch(() => {
      job.status = 'failed';
      job.errorCode = 'TOPIC_SAVE_FAILED';
      job.error = '本轮选题记录保存失败，请检查资料目录空间后重试。';
      job.candidates = [];
    });
    this.tasks.set(job.id, task);
    return this.public(job);
  }
  save(args = {}) {
    if (this.closed) fail('TOPIC_CLOSED', '软件正在关闭，请稍后再保存选题。');
    const owner = this.account(),
      mode = modeOf(args.mode);
    if (args.draft !== undefined) {
      if (!object(args.draft) || args.candidates !== undefined)
        fail('TOPIC_ARGUMENT', '请单独保存选题输入。');
      const value = {};
      for (const [field, limit] of Object.entries({
        title: 120,
        seed: mode === 'long' ? 20000 : 40002,
        request: 6000,
        providerId: 200
      }))
        value[field] = this.assistant.redact(text(args.draft[field], limit, '选题输入', true));
      value.length = args.draft.length === 'medium' ? 'medium' : 'short';
      if (object(args.draft.sources)) {
        value.sources = {
          novelcatch: args.draft.sources.novelcatch === true,
          gender: args.draft.sources.gender === 'm' ? 'm' : 'f',
          keywords: Array.isArray(args.draft.sources.keywords)
            ? args.draft.sources.keywords.slice(0, 5).map((word) => text(word, 100, '查询关键词'))
            : []
        };
      }
      const previous = this.state.drafts;
      this.state.drafts = [
        ...previous.filter((d) => d.ownerAccountId !== owner || d.mode !== mode),
        { ownerAccountId: owner, mode, value }
      ];
      try {
        this.persist();
      } catch (error) {
        this.state.drafts = previous;
        throw error;
      }
      return { saved: true, mode, draft: clone(value) };
    }
    const candidates = normalizeCandidates(args.candidates, mode);
    const job = {
      id: crypto.randomUUID(),
      ownerAccountId: owner,
      input: { mode },
      origin: args.origin === 'assistant' ? 'assistant' : 'manual',
      status: 'complete',
      createdAt: stamp(),
      finishedAt: stamp(),
      evidence: { items: [], warnings: [] },
      candidates: JSON.parse(this.assistant.redact(JSON.stringify(candidates)))
    };
    this.state.jobs.push(job);
    try {
      this.persist();
    } catch (error) {
      this.state.jobs.pop();
      throw error;
    }
    return this.public(job);
  }
  cancel(id) {
    this.get(id);
    const job = this.state.jobs.find((entry) => entry.id === id);
    if (ACTIVE.includes(job.status)) {
      this.controllers.get(id)?.abort();
      Object.assign(job, {
        status: 'cancelled',
        finishedAt: stamp(),
        error: '本轮已停止，历史候选保留。'
      });
      this.persist();
    }
    return this.public(job);
  }
  async wait(id) {
    const task = this.tasks.get(id);
    if (task) await task;
    return this.get(id);
  }
  dispatch(command, args = {}) {
    if (command === 'novel.topic.start') return this.start(args);
    if (command === 'novel.topic.writeShort') return this.writeShort(args);
    if (command === 'novel.topic.get') return this.get(args.id);
    if (command === 'novel.topic.list') return this.list(args);
    if (command === 'novel.topic.save') return this.save(args);
    if (command === 'novel.topic.cancel') return this.cancel(args.id);
    fail('UNKNOWN_COMMAND', '未知选题操作。');
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [id, controller] of this.controllers) {
      controller.abort();
      const job = this.state.jobs.find((entry) => entry.id === id);
      if (job && ACTIVE.includes(job.status))
        Object.assign(job, {
          status: 'interrupted',
          finishedAt: stamp(),
          error: '软件退出，本轮选题中断，历史候选保留。'
        });
    }
    this.persist();
  }
  idle() {
    return Promise.allSettled([...this.tasks.values()]);
  }
}
module.exports = {
  NovelTopicService,
  TOPIC_COMMANDS,
  TOPIC_READ_ONLY,
  SCHEMA,
  normalizeEvidence,
  parseResult
};
