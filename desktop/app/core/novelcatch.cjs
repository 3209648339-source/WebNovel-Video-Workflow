'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { publicServiceMetadata, researchServiceError } = require('./public-service-metadata.cjs');
const {
  NovelCatchClient,
  READ_TOOLS,
  ENDPOINT,
  validateArguments
} = require('./novelcatch-client.cjs');
const NOVELCATCH_COMMANDS = [
  'novelcatch.status',
  'novelcatch.configure',
  'novelcatch.catalog',
  'novelcatch.scan',
  'novelcatch.query'
];
const copy = (value) => structuredClone(value);
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
const bookAbstract = (book) =>
  typeof book.abstract === 'string' && book.abstract.trim() !== book.name.trim()
    ? book.abstract.trim()
    : '';
const safeUrl = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' &&
      ['novelcatch.com', 'fanqienovel.com'].includes(u.hostname) &&
      !u.username &&
      !u.password
      ? u.href
      : null;
  } catch {
    return null;
  }
};
function novelCatchEvidenceRequest({ mode, lengthPreference, sources = {} }) {
  const args = { page: 1, scope: 'all', include_abstract: true };
  if (sources.keywords?.length) args.keywords = sources.keywords;
  if (mode === 'long') {
    args.window_days = 7;
    args.gender = ['m', 'f'].includes(sources.gender) ? sources.gender : 'all';
    args.sort = 'delta7';
    if (sources.categoryIds?.length) args.category_ids = sources.categoryIds;
  } else {
    args.sort = 'ssr';
    args.word_range = {
      min_wan: lengthPreference === 'medium' ? 1.5 : 0.8,
      max_wan: lengthPreference === 'short' ? 1.5 : 3
    };
    if (sources.category) args.category = sources.category;
  }
  return { tool: mode === 'long' ? 'scan_books' : 'get_short_books', arguments: args };
}
function novelCatchEvidenceItems(data, fetchedAt, limit = 12) {
  return (Array.isArray(data.books) ? data.books : [])
    .filter(
      (book) => book && !book.error && typeof book.book_id === 'string' && typeof book.name === 'string'
    )
    .slice(0, limit)
    .map((book) => ({
      id: `novelcatch:${book.book_id}`,
      title: book.name.slice(0, 300),
      sourceName: '市场资料',
      sourceUrl: safeUrl(book.site_url),
      fetchedAt,
      rank: book.official_rank?.value ?? null,
      metrics: {
        asOf: book.as_of || data.as_of || null,
        currentReading: book.current_ssr ?? null,
        readingChange7: book.delta7 ?? null,
        wordCount: book.word_count ?? null,
        dataStatus: book.data_status || data.metadata?.data_status || null,
        category: book.category || null,
        topics: book.topics || [],
        officialRank: book.official_rank || null
      },
      excerpt: bookAbstract(book).slice(0, 1800),
      contentKind: bookAbstract(book) ? 'metadata_and_abstract' : 'metadata',
      warnings: bookAbstract(book)
        ? []
        : ['来源未提供简介，仅有标题、分类和指标；不能据此声称已读剧情。']
    }));
}
function compactForAgent(result) {
  let trimmed = false;
  const visit = (value, depth = 0) => {
    if (depth > 8) {
      trimmed = true;
      return null;
    }
    if (typeof value === 'string') {
      if (value.length > 500) trimmed = true;
      return value.slice(0, 500);
    }
    if (Array.isArray(value)) {
      if (value.length > 5) trimmed = true;
      return value.slice(0, 5).map((item) => visit(item, depth + 1));
    }
    if (plain(value))
      return Object.fromEntries(
        Object.entries(value)
          .slice(0, 60)
          .filter(([key]) => !['chapters', 'content_text'].includes(key))
          .map(([key, item]) => [key, visit(item, depth + 1)])
      );
    return value;
  };
  return {
    ...visit(result),
    excerpted: true,
    truncated: trimmed,
    materialScope:
      '仅保留每组最多5条元数据及500字以内摘录，不能当作完整榜单或全文；实际日期、缺测与来源说明以字段为准。'
  };
}
class NovelCatchService {
  constructor({
    dataDir,
    encryptSecret,
    decryptSecret,
    getAccountId = () => null,
    managed,
    fetcher = fetch,
    timeoutMs = 60000
  }) {
    this.directory = path.join(dataDir, 'novelcatch');
    this.encrypt = encryptSecret;
    this.decrypt = decryptSecret;
    this.account = getAccountId;
    this.managed = managed;
    this.managedStatus = null;
    this.fetcher = fetcher;
    this.timeoutMs = timeoutMs;
    this.tasks = new Set();
    this.controllers = new Map();
    this.closed = false;
  }
  owner() {
    return this.account() || 'guest';
  }
  file(owner = this.owner()) {
    return path.join(
      this.directory,
      crypto.createHash('sha256').update(String(owner)).digest('hex') + '.json'
    );
  }
  read(owner) {
    try {
      const record = JSON.parse(fs.readFileSync(this.file(owner), 'utf8'));
      if (
        record.schema !== 'reignix.novelcatch-connection.v1' ||
        typeof record.encryptedToken !== 'string'
      )
        throw Error('schema');
      return record;
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      fail('NOVELCATCH_CONFIG', '个人扫榜配置无法读取，未覆盖原配置。');
    }
  }
  status({ managedOnly = false } = {}) {
    const record = managedOnly ? null : this.read(this.owner());
    const local = Boolean(record?.encryptedToken);
    const managed = this.managedStatus?.owner === this.owner() ? this.managedStatus.value : null;
    return {
      configured: local || managed?.availability === 'ready',
      personalOnly: local,
      updatedAt: record?.updatedAt || null,
      mode: local ? 'local' : this.managed ? 'managed' : 'unavailable',
      free: true,
      availability: local ? 'ready' : managed?.availability || 'pending',
      verification: local ? 'saved_not_queried' : managed?.verification || 'not_checked',
      notice: local
        ? '已保存本机免费市场连接，查询时验证来源权限；无需重新填写个人密钥。'
        : managed?.notice || '免费市场服务状态待检查，无需填写个人密钥。'
    };
  }
  async connectionStatus({ managedOnly = false } = {}) {
    if ((!managedOnly && this.read(this.owner())?.encryptedToken) || !this.managed)
      return this.status({ managedOnly });
    const owner = this.owner();
    try {
      const value = await this.managed.status();
      if (owner !== this.owner())
        fail('SESSION_CHANGED', '登录账号已变化，请重新检查免费市场服务。');
      this.managedStatus = { owner, value };
    } catch (error) {
      if (owner !== this.owner() || error.code === 'SESSION_CHANGED') throw error;
      this.managedStatus = {
        owner,
        value: {
          availability: 'unavailable',
          notice: '免费市场服务暂时无法连接，请稍后刷新；无需填写个人密钥。'
        }
      };
    }
    return this.status({ managedOnly });
  }
  async runManaged(input, externalSignal) {
    if (!this.managed)
      fail('NOVELCATCH_NOT_CONFIGURED', '免费市场服务尚未接通，请等待软件服务更新。');
    if (this.closed) fail('HOST_CLOSED', '软件正在关闭。');
    const owner = this.owner();
    if (this.controllers.has(owner))
      fail('NOVELCATCH_BUSY', '当前账号已有一项扫榜查询，请等待完成。');
    const controller = new AbortController(),
      abort = () => controller.abort();
    externalSignal?.addEventListener('abort', abort, { once: true });
    if (externalSignal?.aborted) controller.abort();
    const timer = setTimeout(abort, this.timeoutMs);
    this.controllers.set(owner, controller);
    const task = (async () => {
      try {
        if (controller.signal.aborted) fail('NOVELCATCH_CANCELLED', '扫榜查询已停止。');
        const result = await this.managed.request(input, controller.signal);
        if (owner !== this.owner()) fail('SESSION_CHANGED', '登录账号已变化，已忽略旧查询。');
        if (controller.signal.aborted) fail('NOVELCATCH_CANCELLED', '扫榜查询已停止。');
        this.managedStatus = {
          owner,
          value: { availability: 'ready', notice: '软件提供的免费市场服务已连接。' }
        };
        return publicServiceMetadata(result);
      } catch (error) {
        if (controller.signal.aborted)
          fail('NOVELCATCH_CANCELLED', '查询已停止或超时；未自动重试，以免重复计次。');
        throw researchServiceError(error);
      } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener('abort', abort);
        this.controllers.delete(owner);
      }
    })();
    this.tasks.add(task);
    task.finally(() => this.tasks.delete(task)).catch(() => {});
    return task;
  }
  configure(args) {
    if (!plain(args) || Object.keys(args).some((key) => !['token', 'enabled'].includes(key)))
      fail('NOVELCATCH_ARGUMENT', '仅接受个人连接密钥或停用设置。');
    if (args.enabled === false) {
      const file = this.file();
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return this.status();
    }
    if (!/^compass_mcp_[A-Za-z0-9]{32,200}$/.test(args.token || ''))
      fail('NOVELCATCH_ARGUMENT', '请填写完整的 NovelCatch 个人连接密钥。');
    if (typeof this.encrypt !== 'function' || typeof this.decrypt !== 'function')
      fail('NOVELCATCH_ENCRYPTION', '当前环境不支持加密保存，请在桌面软件中配置。');
    const owner = this.owner(),
      encryptedToken = this.encrypt(args.token);
    if (typeof encryptedToken !== 'string' || !encryptedToken || encryptedToken === args.token)
      fail('NOVELCATCH_ENCRYPTION', '密钥加密失败，未保存明文。');
    fs.mkdirSync(this.directory, { recursive: true });
    const file = this.file(owner),
      temporary = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(
      temporary,
      JSON.stringify({
        schema: 'reignix.novelcatch-connection.v1',
        encryptedToken,
        updatedAt: new Date().toISOString()
      }),
      { mode: 0o600 }
    );
    try {
      fs.renameSync(temporary, file);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
    return this.status();
  }
  run(operation, externalSignal) {
    if (this.closed) fail('HOST_CLOSED', '软件正在关闭。');
    const owner = this.owner();
    if (this.controllers.has(owner))
      fail('NOVELCATCH_BUSY', '当前账号已有一项扫榜查询，请等待完成。');
    const record = this.read(owner);
    if (!record?.encryptedToken)
      fail('NOVELCATCH_NOT_CONFIGURED', '请先连接本人的 NovelCatch 账号。');
    let token;
    try {
      token = this.decrypt(record.encryptedToken);
    } catch {
      fail('NOVELCATCH_ENCRYPTION', '无法解密个人连接，请在当前系统重新配置。');
    }
    const controller = new AbortController(),
      abort = () => controller.abort();
    externalSignal?.addEventListener('abort', abort, { once: true });
    if (externalSignal?.aborted) controller.abort();
    const timer = setTimeout(abort, this.timeoutMs);
    this.controllers.set(owner, controller);
    const task = (async () => {
      try {
        const client = new NovelCatchClient({
          token,
          fetcher: this.fetcher,
          signal: controller.signal
        });
        const assertCurrent = () => {
          if (controller.signal.aborted)
            fail('NOVELCATCH_CANCELLED', '查询已停止或超时；未自动重试，以免重复计次。');
          if (owner !== this.owner() || this.read(owner)?.encryptedToken !== record.encryptedToken)
            fail('SESSION_CHANGED', '账号或连接已变化，已忽略旧查询。');
        };
        assertCurrent();
        await client.initialize();
        assertCurrent();
        const catalog = await client.catalog();
        assertCurrent();
        const result = await operation(client, catalog, assertCurrent);
        assertCurrent();
        return publicServiceMetadata(result);
      } catch (e) {
        if (controller.signal.aborted)
          fail('NOVELCATCH_CANCELLED', '查询已停止或超时；未自动重试，以免重复计次。');
        if (/^(NOVELCATCH_|SESSION_CHANGED)/.test(e.code || '')) throw researchServiceError(e);
        fail('NOVELCATCH_NETWORK', '市场资料暂时无法连接，请稍后重试。');
      } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener('abort', abort);
        this.controllers.delete(owner);
      }
    })();
    this.tasks.add(task);
    task.finally(() => this.tasks.delete(task)).catch(() => {});
    return task;
  }
  query({ tool, arguments: args = {} } = {}, signal) {
    if (!READ_TOOLS.has(tool) || !plain(args) || JSON.stringify(args).length > 12000)
      fail('NOVELCATCH_ARGUMENT', '查询工具或参数无效。');
    if (!this.read(this.owner())?.encryptedToken && this.managed)
      return this.runManaged({ operation: 'query', tool, arguments: args }, signal).then(
        (result) => ({ ...result, personalOnly: false })
      );
    return this.run(async (client, catalog, assertCurrent) => {
      const data = await client.call(tool, args);
      assertCurrent();
      return {
        tool,
        fetchedAt: new Date().toISOString(),
        source: '市场资料',
        data: copy(data),
        personalOnly: true,
        fullTextVerified: false
      };
    }, signal);
  }
  collectEvidence({ mode, lengthPreference, sources = {}, signal }) {
    if (!sources.novelcatch)
      return Promise.resolve({ items: [], warnings: [], coverage: '未查询外部市场资料' });
    const request = novelCatchEvidenceRequest({ mode, lengthPreference, sources });
    return this.query(request, signal).then(({ data, fetchedAt, personalOnly = true }) => {
      const warnings = [
        '仅查询当前条件的第一页，不能代表全部作品；指标日期与缺测状态以来源为准。',
        '资料为公开元数据与简介，未通读作品正文。'
      ];
      if (data.partial) warnings.push('来源返回部分数据。');
      if (data.paging?.has_more) warnings.push('来源还有后续页，本轮未继续读取。');
      for (const diagnostic of data.diagnostics || [])
        warnings.push(String(diagnostic.message || diagnostic.code || '').slice(0, 500));
      const items = novelCatchEvidenceItems(data, fetchedAt);
      if (!items.length)
        fail('NOVELCATCH_EMPTY', '当前条件没有可用市场样本，请调整关键词或选择仅按想法构思。');
      return {
        items,
        warnings,
        personalOnly,
        coverage: String(
          data.answer_header ||
            data.scope_label ||
            (personalOnly ? '本机已保存连接的当前查询' : '软件免费市场服务的当前查询')
        ).slice(0, 1500)
      };
    });
  }
  async scan(args = {}, signal) {
    if (
      !plain(args) ||
      Object.keys(args).some(
        (key) => !['mode', 'lengthPreference', 'gender', 'keywords'].includes(key)
      ) ||
      !['short', 'long'].includes(args.mode)
    )
      fail('NOVELCATCH_ARGUMENT', '请指定短篇或长篇方向，不接受未核对的筛选字段。');
    if (
      (args.mode === 'short' && !['short', 'medium', 'all'].includes(args.lengthPreference)) ||
      (args.mode === 'long' && args.lengthPreference !== undefined)
    )
      fail('NOVELCATCH_ARGUMENT', '短篇须指定 short、medium 或 all 篇幅；长篇不使用短篇篇幅字段。');
    if (
      args.gender !== undefined &&
      (args.mode !== 'long' || !['m', 'f', 'all'].includes(args.gender))
    )
      fail('NOVELCATCH_ARGUMENT', '男女频仅适用于长篇查询，短篇接口不提供此筛选。');
    if (
      args.keywords !== undefined &&
      (!Array.isArray(args.keywords) ||
        args.keywords.length > 5 ||
        args.keywords.some((word) => typeof word !== 'string' || !word.trim() || word.length > 100))
    )
      fail('NOVELCATCH_ARGUMENT', '关键词仅接受最多5个短语。');
    const evidence = await this.collectEvidence({
      mode: args.mode,
      lengthPreference: args.lengthPreference,
      sources: { novelcatch: true, gender: args.gender, keywords: args.keywords },
      signal
    });
    return {
      ...evidence,
      filters: { ...copy(args), windowDays: 7, page: 1 },
      fullTextVerified: false
    };
  }
  catalog(args = {}, signal) {
    if (
      !plain(args) ||
      Object.keys(args).some((key) => key !== 'tool') ||
      (args.tool !== undefined && !READ_TOOLS.has(args.tool))
    )
      fail('NOVELCATCH_ARGUMENT', '工具目录仅接受一个已开放的工具名。');
    if (!this.read(this.owner())?.encryptedToken && this.managed)
      return this.runManaged(
        { operation: 'catalog', ...(args.tool ? { tool: args.tool } : {}) },
        signal
      );
    return this.run(
      (client, catalog) => ({
        ...catalog,
        tools: catalog.tools
          .filter((tool) => !args.tool || tool.name === args.tool)
          .map((tool) =>
            args.tool
              ? tool
              : {
                  name: tool.name,
                  description: String(tool.description || '').slice(0, 600),
                  requiredArguments: tool.inputSchema.required || [],
                  schemaAvailable: true
                }
          ),
        schemaHint: '指定 tool 可读取该工具的完整实时 inputSchema；调用 query 前先核对参数。'
      }),
      signal
    );
  }
  dispatch(command, args = {}, signal) {
    if (command === 'novelcatch.status') {
      if (
        !plain(args) ||
        Object.keys(args).some((key) => key !== 'managedOnly') ||
        (args.managedOnly !== undefined && typeof args.managedOnly !== 'boolean')
      )
        fail('NOVELCATCH_ARGUMENT', '状态查询仅接受是否检查软件提供的市场服务。');
      return this.connectionStatus(args);
    }
    if (command === 'novelcatch.configure') return this.configure(args);
    if (command === 'novelcatch.catalog') return this.catalog(args, signal);
    if (command === 'novelcatch.scan') return this.scan(args, signal);
    if (command === 'novelcatch.query') return this.query(args, signal);
    fail('UNKNOWN_COMMAND', '未知扫榜命令。');
  }
  close() {
    this.closed = true;
    for (const controller of this.controllers.values()) controller.abort();
    return this.idle();
  }
  idle() {
    return Promise.allSettled([...this.tasks]);
  }
}
module.exports = {
  NovelCatchService,
  novelCatchEvidenceRequest,
  novelCatchEvidenceItems,
  NovelCatchClient,
  NOVELCATCH_COMMANDS,
  READ_TOOLS,
  ENDPOINT,
  validateArguments,
  compactForAgent
};
