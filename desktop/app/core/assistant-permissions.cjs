'use strict';

// Application-level approval, not an OS sandbox. This module never performs an
// operation. The caller retains all account, membership, manuscript and tool
// scope checks, then executes the returned immutable arguments once.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const PERMISSION_COMMANDS = [
  'assistant.permissions.get',
  'assistant.permissions.set',
  'assistant.approvals.list',
  'assistant.approvals.respond'
];
const MODES = new Set(['ask', 'assisted', 'full']);
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clone = (value) => JSON.parse(JSON.stringify(value));
const now = () => new Date().toISOString();
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const id = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  !/[\u0000-\u001f]/.test(value);
function canonical(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (!value || typeof value !== 'object' || seen.has(value))
    fail('PERMISSION_ARGUMENT', '操作参数必须是完整、可核对的 JSON 数据。');
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    fail('PERMISSION_ARGUMENT', '操作参数不能包含自定义执行对象。');
  seen.add(value);
  let result;
  if (Array.isArray(value))
    result = '[' + value.map((item) => canonical(item, seen)).join(',') + ']';
  else
    result =
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key], seen))
        .join(',') +
      '}';
  seen.delete(value);
  return result;
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
function publicText(value) {
  return String(value ?? '')
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      '[私钥已隐藏]'
    )
    .replace(/\bBearer\s+[^\s'"`]+/gi, 'Bearer [已隐藏]')
    .replace(/\b(?:sk|pk)[-_][A-Za-z0-9_-]{16,}/g, '[密钥已隐藏]')
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|cookie|authorization)\s*['"]?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s;,]+)/gi,
      '$1[已隐藏]'
    )
    .replace(/https?:\/\/[^\s<>"'`]+/gi, (raw) => {
      try {
        const u = new URL(raw);
        if (u.username || u.password) {
          u.username = '';
          u.password = '';
        }
        for (const key of [...u.searchParams.keys()]) u.searchParams.set(key, '已隐藏');
        return u.href;
      } catch {
        return '[地址已隐藏]';
      }
    });
}
const LOCAL = {
  'computer.files.list': {
    label: '查看文件列表',
    risk: 'low',
    category: 'local_read',
    summary: '读取指定文件夹中的名称和基本信息。'
  },
  'computer.files.read': {
    label: '读取本机文件',
    risk: 'medium',
    category: 'local_read',
    summary: '读取指定文件的文字；后续对话可能把读取内容提供给当前模型。'
  },
  'computer.files.write': {
    label: '写入本机文件',
    risk: 'high',
    category: 'local_write',
    summary: '将下方内容写入指定文件；已有文件须与读取时的版本一致。'
  },
  'computer.files.mkdir': {
    label: '创建文件夹',
    risk: 'medium',
    category: 'local_write',
    summary: '在指定位置创建文件夹。'
  },
  'computer.open': {
    label: '打开文件、程序或网页',
    risk: 'high',
    category: 'computer_control',
    summary: '通过 Windows 打开指定目标；程序或网页可能继续执行其自身操作。'
  },
  'computer.run': {
    label: '运行 PowerShell 脚本',
    risk: 'high',
    category: 'computer_control',
    summary: '按当前 Windows 用户权限执行下方完整脚本，可能修改文件、程序或系统设置。'
  },
  'computer.observe': {
    label: '观察当前窗口',
    risk: 'low',
    category: 'computer_read',
    summary: '读取窗口与可操作控件信息。'
  },
  'computer.input': {
    label: '操作窗口控件',
    risk: 'high',
    category: 'computer_control',
    summary: '在已观察的指定窗口中操作一个控件。'
  },
  'generation.video.execute': {
    label: '生成视频',
    risk: 'high',
    category: 'paid_generation',
    summary: '使用当前账号已配置的视频模型提交生成任务。服务商按所选模式核验闲时额度或计费。'
  },
  // 链路付费入口（spec/13 §5.5）：启动/续跑/说书稿/口播，复用 paid_generation 审批。
  'chain.run.start': {
    label: '启动漫剧链路',
    risk: 'high',
    category: 'paid_generation',
    summary:
      '按已生成的计划和预算授权启动链路，可能调用文本、图片、视频模型并产生服务商费用；批准只对本轮参数生效。'
  },
  'chain.run.resume': {
    label: '续跑漫剧链路',
    risk: 'high',
    category: 'paid_generation',
    summary:
      '续跑会先核对未知账本项与预算授权，再继续未完成阶段，可能产生服务商费用；批准只对本轮参数生效。'
  },
  'narration.draft.start': {
    label: '生成说书稿',
    risk: 'high',
    category: 'paid_generation',
    summary: '按来源正文整理说书稿候选，可能调用文本模型；批准只对本轮参数生效。'
  },
  'narration.tts.start': {
    label: '生成口播音频',
    risk: 'high',
    category: 'paid_generation',
    summary: '按已采用说书稿提交口播合成，可能调用语音服务；批准只对本轮参数生效。'
  }
};
const NETWORK = new Set([
  'research.fanqie.rank',
  'research.qidian.rank',
  'research.query',
  'research.read',
  'research.video.read'
]);
function classifyAction(command, args = {}) {
  if (typeof command !== 'string' || !/^[a-z][a-zA-Z0-9_.]{1,120}$/.test(command))
    fail('PERMISSION_COMMAND', '操作命令无效。');
  let rule = LOCAL[command];
  if (!rule && (NETWORK.has(command) || (command === 'research.cloud.bookDetail' && ['fanqie','qidian','jinjiang','qimao','shuqi','zongheng','faloo'].includes(args.platform))))
    rule = {
      label: '读取外部公开资料',
      risk: 'medium',
      category: 'network',
      summary: '按本次指定的地址或查询向外部来源发送请求；当前的来源和操作范围限制继续生效。'
    };
  if (!rule && new Set(['generation.start', 'canvas.node.run']).has(command))
    rule = {
      label: '调用已配置模型',
      risk: 'high',
      category: 'paid_generation',
      summary:
        '按本次作品和参数请求外部生成或模型审读，可能产生服务商费用；批准不改变作品与账号边界。'
    };
  if (!rule && command.startsWith('computer.'))
    rule = {
      label: '电脑操作',
      risk: 'high',
      category: 'computer_control',
      summary: '此电脑操作尚未分类，需要明确批准；批准不会新增未实现的能力。'
    };
  if (!rule)
    return {
      required: false,
      command,
      risk: 'internal',
      category: 'application',
      label: '软件内置操作'
    };
  const target =
    command.startsWith('chain.') || command.startsWith('narration.') || command === 'generation.video.execute'
      ? args.projectId || args.runId || '本次指定作品'
      : command === 'computer.run'
        ? args.cwd
        : command === 'computer.input'
          ? [args.windowId, args.controlId, args.action].filter(Boolean).join(' / ')
          : command === 'computer.observe'
            ? args.windowId || '当前桌面窗口'
            : args.path ||
              args.url ||
              args.query ||
              args.accountId ||
              args.id ||
              args.sourceId ||
              '本次指定来源';
  const preview =
    command === 'computer.run'
      ? args.script
      : command === 'computer.files.write'
        ? args.content
        : command === 'computer.input' && args.action === 'setValue'
          ? args.text
        : command === 'generation.video.execute'
          ? args.prompt
          : undefined;
  return {
    required: true,
    command,
    ...rule,
    target: String(target ?? ''),
    ...(typeof preview === 'string'
      ? { contentPreview: preview, contentLength: preview.length }
      : {})
  };
}
class AssistantPermissions {
  constructor({
    dataDir,
    getAccountId = () => 'local',
    redact = (value) => value,
    getCapabilities = () => []
  } = {}) {
    if (typeof dataDir !== 'string' || !dataDir) fail('PERMISSION_STORAGE', '权限存储目录未设置。');
    this.file = path.join(dataDir, 'assistant', 'permissions.json');
    this.getAccountId = getAccountId;
    this.redact = redact;
    this.getCapabilities = getCapabilities;
    this.requests = new Map();
    this.closed = false;
    this.lastOwner = this.owner();
    this.state = { schema: 'reignix.assistant-permissions.v1', accounts: {}, approvals: [] };
    if (fs.existsSync(this.file)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (
          data.schema !== this.state.schema ||
          !data.accounts ||
          typeof data.accounts !== 'object' ||
          Array.isArray(data.accounts) ||
          !Array.isArray(data.approvals)
        )
          throw Error('Invalid permissions data');
        this.state = data;
      } catch {
        fail('PERMISSION_STORAGE', '本机权限记录无法读取，未自动提升权限。');
      }
      let changed = false;
      for (const item of this.state.approvals)
        if (item.status === 'pending') {
          item.status = 'expired';
          item.reason = 'application_restarted';
          item.resolvedAt = now();
          changed = true;
        }
      if (changed) this.persist();
    }
  }
  owner() {
    const value = this.getAccountId();
    if (!id(value)) fail('PERMISSION_OWNER', '请重新核对当前登录账号。');
    return value;
  }
  persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (e) {
      try {
        fs.unlinkSync(tmp);
      } catch {}
      throw e;
    }
  }
  safe(value, max = 6000) {
    return String(this.redact(publicText(value))).slice(0, max);
  }
  account(owner = this.owner()) {
    const entry = this.state.accounts[hash(owner)];
    if (!entry)
      return { mode: 'ask', fullAccessAcknowledged: false, onboardingAcknowledged: false };
    if (!MODES.has(entry.mode) || (entry.mode === 'full' && entry.fullAccessAcknowledged !== true))
      return { ...entry, mode: 'ask', fullAccessAcknowledged: false };
    return entry;
  }
  checkOwner(owner) {
    this.invalidateOwner();
    if (this.closed) fail('PERMISSION_CLOSED', '电脑操作权限服务已关闭。');
    if (this.owner() !== owner) fail('SESSION_CHANGED', '登录账号已变化，原操作未执行。');
  }
  invalidateOwner() {
    const current = this.owner();
    if (current !== this.lastOwner) {
      this.lastOwner = current;
      for (const [key, request] of this.requests)
        if (request.record.owner !== current)
          this.finish(
            key,
            'expired',
            'account_changed',
            'SESSION_CHANGED',
            '登录账号已变化，原操作未执行。'
          );
    }
  }
  get() {
    this.invalidateOwner();
    const current = this.account(),
      capabilities = this.getCapabilities();
    return {
      mode: current.mode,
      fullAccessAcknowledged: current.fullAccessAcknowledged === true,
      onboardingRequired: current.onboardingAcknowledged !== true,
      capabilities: Array.isArray(capabilities)
        ? capabilities.map((item) => ({
            id: this.safe(item.id, 100),
            label: this.safe(item.label, 200),
            available: item.available === true,
            ...(item.reason ? { reason: this.safe(item.reason, 400) } : {})
          }))
        : [],
      boundary:
        '权限控制只约束应用已接入的工具，不是 Windows 沙箱；本机操作按当前 Windows 用户权限运行。执行 PowerShell 脚本仍需逐次批准，作品确认、账号归属与会员限制继续生效。'
    };
  }
  set(args = {}) {
    this.invalidateOwner();
    if (
      Object.keys(args).some(
        (key) => !['mode', 'acknowledgeFull', 'acknowledgeOnboarding'].includes(key)
      ) ||
      !MODES.has(args.mode) ||
      (args.acknowledgeFull !== undefined && typeof args.acknowledgeFull !== 'boolean') ||
      (args.acknowledgeOnboarding !== undefined && typeof args.acknowledgeOnboarding !== 'boolean')
    )
      fail('PERMISSION_MODE', '请选择请求批准、帮我批准或完全访问权限。');
    const owner = this.owner(),
      key = hash(owner),
      previous = this.state.accounts[key];
    if (
      args.mode === 'full' &&
      args.acknowledgeFull !== true &&
      previous?.fullAccessAcknowledged !== true
    )
      fail('FULL_ACCESS_ACK_REQUIRED', '请先阅读完全访问权限的说明并明确确认。');
    const entry = {
      mode: args.mode,
      fullAccessAcknowledged:
        args.acknowledgeFull === true || previous?.fullAccessAcknowledged === true,
      onboardingAcknowledged:
        args.acknowledgeOnboarding === true || previous?.onboardingAcknowledged === true,
      updatedAt: now()
    };
    this.state.accounts[key] = entry;
    try {
      this.persist();
    } catch (e) {
      if (previous) this.state.accounts[key] = previous;
      else delete this.state.accounts[key];
      throw e;
    }
    // A mode change is not consent to any already displayed request.
    if (entry.mode !== (previous?.mode || 'ask'))
      for (const [requestId, request] of this.requests)
        if (request.record.owner === owner)
          this.finish(
            requestId,
            'expired',
            'mode_changed',
            'PERMISSION_EXPIRED',
            '权限模式已变更，请按当前模式重新提出操作。'
          );
    return this.get();
  }
  public(record) {
    const { owner, argsHash, ...visible } = record;
    return clone(visible);
  }
  pending({ sessionId, runId } = {}) {
    this.invalidateOwner();
    if (!id(sessionId)) fail('PERMISSION_SESSION', '请在具体会话中查看待批准操作。');
    return this.state.approvals
      .filter(
        (item) =>
          item.owner === this.owner() &&
          item.sessionId === sessionId &&
          (!runId || item.runId === runId) &&
          item.status === 'pending' &&
          this.requests.has(item.id)
      )
      .map((item) => this.public(item));
  }
  async authorize({ owner, sessionId, runId, command, args = {}, signal } = {}) {
    this.checkOwner(owner);
    if (signal?.aborted) fail('PERMISSION_CANCELLED', '本轮操作已经取消。');
    const encoded = canonical(args);
    if (encoded.length > 8 * 1024 * 1024)
      fail('PERMISSION_ARGUMENT', '单次操作内容过大，请缩小范围后重新提交。');
    const frozen = freeze(JSON.parse(encoded)),
      argsHash = hash(encoded),
      action = classifyAction(command, frozen),
      mode = this.account(owner).mode;
    if (!action.required)
      return { approved: true, required: false, mode, argsHash, arguments: frozen };
    if (!id(sessionId) || !id(runId))
      fail('PERMISSION_SESSION', '电脑与外部操作必须绑定当前会话和执行轮次。');
    if ((mode === 'full' && command !== 'computer.run') || (mode === 'assisted' && action.risk === 'low'))
      return { approved: true, required: true, automatic: true, mode, argsHash, arguments: frozen };
    if (this.requests.size >= 32) fail('PERMISSION_LIMIT', '待批准操作过多，请先处理现有请求。');
    const requestId = crypto.randomUUID(),
      safeAction = {
        label: this.safe(action.label, 100),
        command,
        target: this.safe(action.target, 2000),
        summary: this.safe(action.summary, 1000),
        risk: action.risk,
        category: action.category,
        argsHash
      };
    if (action.contentPreview !== undefined) {
      const preview = this.safe(action.contentPreview, 8 * 1024 * 1024);
      safeAction.contentPreview = preview.slice(0, 6000);
      safeAction.contentLength = action.contentLength;
      safeAction.previewTruncated = preview.length > 6000 || action.contentPreview.length > 6000;
    }
    const record = {
      id: requestId,
      owner,
      sessionId,
      runId,
      status: 'pending',
      command,
      argsHash,
      action: safeAction,
      createdAt: now()
    };
    const old = this.state.approvals;
    this.state.approvals = [
      ...old.filter((x) => x.status === 'pending'),
      ...old.filter((x) => x.status !== 'pending').slice(-199),
      record
    ];
    try {
      this.persist();
    } catch (e) {
      this.state.approvals = old;
      throw e;
    }
    return new Promise((resolve, reject) => {
      const abort = () =>
        this.finish(
          requestId,
          'cancelled',
          'run_cancelled',
          'PERMISSION_CANCELLED',
          '本轮操作已经取消。'
        );
      this.requests.set(requestId, {
        record,
        resolve,
        reject,
        frozen,
        cleanup: () => signal?.removeEventListener('abort', abort)
      });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
  finish(requestId, status, reason, code, message) {
    const request = this.requests.get(requestId);
    if (!request) return false;
    Object.assign(request.record, { status, reason, resolvedAt: now() });
    request.cleanup();
    this.requests.delete(requestId);
    // Cancellation still wins if the disk is unavailable; no operation can run.
    try {
      this.persist();
    } catch {}
    request.reject(Object.assign(new Error(message), { code }));
    return true;
  }
  respond(args = {}) {
    this.invalidateOwner();
    if (
      Object.keys(args).some((key) => !['sessionId', 'id', 'decision'].includes(key)) ||
      !id(args.sessionId) ||
      !id(args.id) ||
      !['approve', 'deny'].includes(args.decision)
    )
      fail('PERMISSION_RESPONSE', '请选择批准或拒绝当前会话的具体操作。');
    const record = this.state.approvals.find(
        (item) =>
          item.id === args.id && item.owner === this.owner() && item.sessionId === args.sessionId
      ),
      request = this.requests.get(args.id);
    if (!record || record.status !== 'pending' || !request)
      fail('PERMISSION_EXPIRED', '这项批准请求已失效或不属于当前会话，未执行操作。');
    this.checkOwner(record.owner);
    if (hash(canonical(request.frozen)) !== record.argsHash || request.record !== record)
      fail('PERMISSION_CHANGED', '操作参数已变化，原批准请求不能继续使用。');
    if (args.decision === 'deny') {
      this.finish(
        args.id,
        'denied',
        'user_denied',
        'PERMISSION_DENIED',
        '你拒绝了这次操作，未执行。'
      );
      return { id: args.id, status: 'denied', executed: false };
    }
    const previous = { status: record.status, resolvedAt: record.resolvedAt };
    Object.assign(record, { status: 'approved', resolvedAt: now() });
    try {
      this.persist();
    } catch (e) {
      record.status = previous.status;
      if (previous.resolvedAt) record.resolvedAt = previous.resolvedAt;
      else delete record.resolvedAt;
      throw e;
    }
    this.requests.delete(args.id);
    request.cleanup();
    request.resolve({
      approved: true,
      required: true,
      automatic: false,
      mode: this.account(record.owner).mode,
      requestId: args.id,
      argsHash: record.argsHash,
      arguments: request.frozen
    });
    return {
      id: args.id,
      status: 'approved',
      executed: false,
      notice: '已批准这一项具体操作，实际结果将在原会话返回。'
    };
  }
  cancelRun(runId, reason = 'run_cancelled') {
    for (const [key, request] of this.requests)
      if (request.record.runId === runId)
        this.finish(key, 'cancelled', reason, 'PERMISSION_CANCELLED', '本轮操作已经取消。');
  }
  close() {
    this.closed = true;
    for (const key of [...this.requests.keys()])
      this.finish(
        key,
        'expired',
        'application_closed',
        'PERMISSION_CLOSED',
        '软件已关闭，原批准请求失效。'
      );
  }
  dispatch(command, args = {}) {
    if (command === 'assistant.permissions.get') return this.get();
    if (command === 'assistant.permissions.set') return this.set(args);
    if (command === 'assistant.approvals.list') return { items: this.pending(args) };
    if (command === 'assistant.approvals.respond') return this.respond(args);
    fail('PERMISSION_COMMAND', '没有这个权限操作。');
  }
}
module.exports = { AssistantPermissions, PERMISSION_COMMANDS, classifyAction };
