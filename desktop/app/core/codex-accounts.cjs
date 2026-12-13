'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { CodexRpc, codexError } = require('./codex-rpc.cjs');
const { detect, MODELS, conversationPrompt } = require('./cli-text-channel.cjs');

const COMMANDS = [
  'cli.codex.enable',
  'cli.codex.begin',
  'cli.codex.open',
  'cli.codex.confirm',
  'cli.codex.cancel',
  'cli.codex.logout'
];
const LOGIN_TIMEOUT = 10 * 60 * 1000;
const PROFILE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function fail(code, message) {
  throw codexError(code, message);
}

function sameActor(first, second) {
  return Boolean(first?.id && first.id === second?.id && first.epoch === second.epoch);
}

function officialUrl(value, device) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('CLI_VERIFICATION_URL', '没有收到可打开的 Codex 官方验证页。');
  }
  if (
    url.origin !== 'https://auth.openai.com' ||
    url.username ||
    url.password ||
    url.pathname !== (device ? '/codex/device' : '/oauth/authorize')
  )
    fail('CLI_VERIFICATION_URL', '没有收到可打开的 Codex 官方验证页。');
  return url.href;
}

function publicIdentity(account, salt) {
  if (account?.type !== 'chatgpt' || typeof account.email !== 'string') return null;
  const email = account.email.trim().toLowerCase();
  const parts = email.match(/^([^@\s]{1,128})@([a-z0-9.-]{1,253})$/);
  if (!parts) return null;
  return {
    fingerprint: createHmac('sha256', salt).update(email).digest('hex'),
    masked: parts[1].slice(0, 2) + '***@' + parts[2]
  };
}

class CodexAccounts {
  constructor({
    dataDir,
    version,
    getActor,
    getOrigin,
    openExternal,
    createRpc,
    detectCli = detect
  }) {
    this.root = path.join(dataDir, 'codex-channel');
    this.file = path.join(this.root, 'bindings.json');
    this.version = version;
    this.getActor = getActor;
    this.getOrigin = getOrigin || getActor;
    this.openExternal = openExternal;
    this.createRpc = createRpc || ((options) => new CodexRpc(options));
    this.detectCli = detectCli;
    this.attempts = new Map();
    this.running = new Set();
    this.records = this.read();
  }

  read() {
    const empty = () => ({ schema: 1, salt: randomBytes(32).toString('hex'), owners: {} });
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (
        parsed.schema === 1 &&
        /^[a-f0-9]{64}$/.test(parsed.salt) &&
        parsed.owners &&
        typeof parsed.owners === 'object' &&
        !Array.isArray(parsed.owners) &&
        Object.entries(parsed.owners).every(
          ([id, entry]) =>
            /^[a-f0-9]{64}$/.test(id) &&
            typeof entry?.enabled === 'boolean' &&
            (!entry.profile ||
              (PROFILE_ID.test(entry.profile) &&
                /^[a-f0-9]{64}$/.test(entry.fingerprint) &&
                typeof entry.masked === 'string'))
        )
      )
        return parsed;
    } catch (error) {
      if (error.code === 'ENOENT') return empty();
    }
    this.recordProblem = true;
    return empty();
  }

  update(actor, record) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const next = {
      ...this.records,
      owners: { ...this.records.owners, [this.ownerKey(actor)]: record }
    };
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
    this.records = next;
  }

  actor() {
    if (this.recordProblem)
      fail('CLI_BINDINGS_INVALID', 'Codex 本机授权记录无法读取，请联系软件支持。');
    const actor = this.getOrigin();
    if (!actor?.id) fail('LOGIN_REQUIRED', '请先登录当前 REIGNIX 账号。');
    this.assertCurrent(actor);
    return actor;
  }

  assertCurrent(actor) {
    if (this.closed || !sameActor(actor, this.getActor()))
      fail('SESSION_CHANGED', 'REIGNIX 登录已变化，已停止旧账号的 Codex 操作。');
  }

  ownerKey(actor) {
    return createHash('sha256').update(actor.id).digest('hex');
  }

  record(actor) {
    return this.records.owners[this.ownerKey(actor)] || {};
  }

  directory(actor, profile) {
    if (!PROFILE_ID.test(profile || ''))
      fail('CLI_AUTH_REQUIRED', '请在模型设置中验证自己的 ChatGPT 账号。');
    return path.join(this.root, 'profiles', this.ownerKey(actor), profile);
  }

  client(actor, profile, signal) {
    const directory = this.directory(actor, profile);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (path.relative(directory, fs.realpathSync.native(directory)))
      fail('CLI_PROFILE_INVALID', '本机授权目录不是原始位置，请检查设置。');
    return this.createRpc({ directory, version: this.version, signal });
  }

  async triggerLogout(actor, profile, client) {
    if (!profile) return;
    let scoped = client;
    try {
      scoped ||= this.client(actor, profile, AbortSignal.timeout(15000));
      await scoped.ready;
      await scoped.request('account/logout', undefined, 10000);
    } finally {
      scoped?.close();
    }
  }

  stopUse(actor) {
    for (const lease of this.running) if (lease.actor.id === actor.id) lease.controller.abort();
  }

  discard(attempt, revoke = false) {
    if (!attempt) return;
    clearTimeout(attempt.timer);
    const owner = this.ownerKey(attempt.actor);
    if (this.attempts.get(owner) === attempt) this.attempts.delete(owner);
    if (revoke && attempt.rpc) {
      void (async () => {
        if (attempt.loginId && ['starting', 'waiting'].includes(attempt.phase)) {
          await attempt.rpc
            .request('account/login/cancel', { loginId: attempt.loginId }, 5000)
            .catch(() => {});
        }
        await this.triggerLogout(attempt.actor, attempt.profile, attempt.rpc);
      })().catch(() => {});
    } else {
      attempt.controller.abort();
    }
  }

  invalidateSession() {
    for (const attempt of this.attempts.values())
      if (!sameActor(attempt.actor, this.getActor())) this.discard(attempt, true);
    for (const lease of this.running)
      if (!sameActor(lease.actor, this.getActor())) lease.controller.abort();
  }

  async status() {
    const actor = this.getOrigin();
    if (!actor?.id || !sameActor(actor, this.getActor()))
      return {
        enabled: false,
        phase: 'off',
        installed: false,
        loggedIn: false,
        creditLabel: 'ChatGPT 套餐额度',
        models: []
      };
    const info = await this.detectCli();
    this.assertCurrent(actor);
    if (this.recordProblem)
      return {
        ...info,
        enabled: false,
        loggedIn: false,
        phase: 'unavailable',
        models: [],
        message: 'Codex 本机授权记录无法读取，原记录已保留。'
      };
    const record = this.record(actor);
    const attempt = this.attempts.get(this.ownerKey(actor));
    let phase = record.enabled ? (record.profile ? 'verified' : 'unverified') : 'off';
    let message = '';
    if (record.enabled && attempt) {
      phase = attempt.phase;
      message = attempt.message || '';
    } else if (record.enabled && record.profile && info.installed) {
      try {
        await this.withBinding(actor, async () => {});
      } catch (error) {
        this.assertCurrent(actor);
        if (this.record(actor) !== record) return this.status();
        phase = ['CLI_AUTH_REQUIRED', 'CLI_BINDING_CHANGED'].includes(error.code)
          ? 'expired'
          : 'unavailable';
        message =
          phase === 'expired'
            ? '当前账号的授权已失效，请重新验证。'
            : '暂时无法读取本机 Codex 授权，请检查 CLI 后重试。';
      }
    } else if (record.enabled && record.profile) {
      phase = 'unavailable';
    }
    return {
      ...info,
      message,
      phase,
      enabled: !!record.enabled,
      hasBinding: !!record.profile,
      maskedAccount: record.masked || '',
      pendingAccount: phase === 'confirm' ? attempt.identity.masked : '',
      deviceCode: phase === 'waiting' ? attempt.deviceCode || '' : '',
      canOpen: phase === 'waiting' && !!attempt.url,
      loggedIn: phase === 'verified',
      creditLabel: 'ChatGPT 套餐额度',
      models: phase === 'verified' ? MODELS : []
    };
  }

  async begin(actor, device) {
    if (!this.record(actor).enabled) fail('CLI_CHANNEL_OFF', '请先开启当前账号的 Codex 渠道。');
    const owner = this.ownerKey(actor);
    this.discard(this.attempts.get(owner), true);
    this.stopUse(actor);
    const attempt = {
      actor,
      profile: randomUUID(),
      controller: new AbortController(),
      phase: 'starting'
    };
    this.attempts.set(owner, attempt);
    attempt.timer = setTimeout(() => {
      this.discard(attempt, true);
    }, LOGIN_TIMEOUT);
    attempt.timer.unref?.();
    try {
      const rpc = this.client(actor, attempt.profile, attempt.controller.signal);
      attempt.rpc = rpc;
      await rpc.ready;
      const completed = new Map();
      rpc.on('notification', (method, event) => {
        if (method !== 'account/login/completed' || typeof event.loginId !== 'string') return;
        completed.set(event.loginId, !!event.success);
        if (event.loginId === attempt.loginId) void this.finish(attempt, !!event.success);
      });
      const result = await rpc.request('account/login/start', {
        type: device ? 'chatgptDeviceCode' : 'chatgpt'
      });
      this.assertCurrent(actor);
      if (this.attempts.get(owner) !== attempt) fail('CLI_CANCELLED', '本次验证已经取消。');
      if (!result?.loginId || result.type !== (device ? 'chatgptDeviceCode' : 'chatgpt'))
        fail('CLI_AUTH_FAILED', '未能启动 Codex 账号验证。');
      attempt.loginId = result.loginId;
      attempt.phase = 'waiting';
      attempt.url = officialUrl(device ? result.verificationUrl : result.authUrl, device);
      if (device && /^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/.test(result.userCode))
        attempt.deviceCode = result.userCode;
      if (completed.has(result.loginId)) void this.finish(attempt, completed.get(result.loginId));
      return { phase: attempt.phase };
    } catch (error) {
      this.discard(attempt, true);
      throw error;
    }
  }

  async finish(attempt, success) {
    if (attempt.phase !== 'waiting' || this.attempts.get(this.ownerKey(attempt.actor)) !== attempt)
      return;
    attempt.phase = 'checking';
    delete attempt.deviceCode;
    delete attempt.url;
    const reject = (message) => {
      attempt.phase = 'rejected';
      attempt.message = message;
      void this.triggerLogout(attempt.actor, attempt.profile, attempt.rpc).catch(() => {});
      attempt.rpc = null;
    };
    try {
      this.assertCurrent(attempt.actor);
      if (!success) {
        reject('官方验证未完成，可以重新开始。');
        return;
      }
      const result = await attempt.rpc.request('account/read', { refreshToken: false });
      this.assertCurrent(attempt.actor);
      if (this.attempts.get(this.ownerKey(attempt.actor)) !== attempt) return;
      const identity = publicIdentity(result?.account, this.records.salt);
      if (!identity) {
        reject('未能确认已登录的 ChatGPT 账号，请重新验证。');
        return;
      }
      if (this.boundElsewhere(attempt.actor, identity.fingerprint)) {
        reject('该 ChatGPT 账号已绑定另一位 REIGNIX 用户，请换用自己的账号。');
        return;
      }
      attempt.phase = 'confirm';
      attempt.identity = identity;
    } catch {
      if (this.attempts.get(this.ownerKey(attempt.actor)) === attempt)
        reject('无法读取官方账号，请重新验证。');
    }
  }

  boundElsewhere(actor, fingerprint) {
    const owner = this.ownerKey(actor);
    return Object.entries(this.records.owners).some(
      ([id, record]) => id !== owner && record.profile && record.fingerprint === fingerprint
    );
  }

  async dispatch(command, args = {}) {
    const actor = this.actor();
    const record = this.record(actor);
    const attempt = this.attempts.get(this.ownerKey(actor));
    if (command === 'cli.codex.enable') {
      if (typeof args.enabled !== 'boolean')
        fail('INVALID_ARGUMENT', '请选择开启或关闭 Codex 渠道。');
      this.update(actor, { ...record, enabled: args.enabled });
      if (!args.enabled) {
        this.stopUse(actor);
        this.discard(attempt, true);
      }
      return { enabled: args.enabled };
    }
    if (command === 'cli.codex.begin') return this.begin(actor, args.device === true);
    if (command === 'cli.codex.open') {
      if (!record.enabled || attempt?.phase !== 'waiting' || !attempt.url || !this.openExternal)
        fail('CLI_VERIFICATION_REQUIRED', '请先在模型设置中开始验证。');
      await this.openExternal(attempt.url);
      this.assertCurrent(actor);
      return { opened: true };
    }
    if (command === 'cli.codex.confirm') {
      if (!record.enabled || attempt?.phase !== 'confirm')
        fail('CLI_VERIFICATION_REQUIRED', '请完成官方登录并核对返回的账号。');
      if (this.boundElsewhere(actor, attempt.identity.fingerprint))
        fail('CLI_ACCOUNT_ALREADY_BOUND', '该 ChatGPT 账号已绑定另一位 REIGNIX 用户。');
      this.update(actor, { enabled: true, profile: attempt.profile, ...attempt.identity });
      clearTimeout(attempt.timer);
      this.attempts.delete(this.ownerKey(actor));
      attempt.rpc.close();
      if (record.profile) void this.triggerLogout(actor, record.profile).catch(() => {});
      return { verified: true };
    }
    if (command === 'cli.codex.cancel') {
      this.discard(attempt, true);
      return { cancelled: true };
    }
    if (command === 'cli.codex.logout') {
      this.update(actor, { enabled: !!record.enabled });
      this.stopUse(actor);
      this.discard(attempt, true);
      try {
        await this.triggerLogout(actor, record.profile);
      } catch {
        return { disconnected: true, loginCacheCleared: false };
      }
      return { disconnected: true, loginCacheCleared: true };
    }
    fail('UNKNOWN_COMMAND', '未知的 Codex 账号操作。');
  }

  async withBinding(actor, operation, signal) {
    this.assertCurrent(actor);
    const record = this.record(actor);
    if (!record.enabled) fail('CLI_CHANNEL_OFF', '当前账号的 Codex 渠道已关闭。');
    if (!record.profile || this.attempts.has(this.ownerKey(actor)))
      fail('CLI_AUTH_REQUIRED', '请在模型设置中验证自己的 ChatGPT 账号。');
    const lease = { actor, controller: new AbortController() };
    const sessionSignal = signal
      ? AbortSignal.any([signal, lease.controller.signal])
      : lease.controller.signal;
    this.running.add(lease);
    let rpc;
    try {
      rpc = this.client(actor, record.profile, sessionSignal);
      await rpc.ready;
      const assertBinding = () => {
        this.assertCurrent(actor);
        if (sessionSignal.aborted || this.record(actor) !== record)
          fail('CLI_CANCELLED', '账号授权已变化，本次 Codex 操作已经停止。');
      };
      const result = await rpc.request('account/read', { refreshToken: false });
      assertBinding();
      const identity = publicIdentity(result?.account, this.records.salt);
      if (!identity || identity.fingerprint !== record.fingerprint)
        fail('CLI_BINDING_CHANGED', '本机 Codex 登录身份已变化，请重新验证。');
      const answer = await operation(rpc, sessionSignal, assertBinding);
      assertBinding();
      return answer;
    } finally {
      this.running.delete(lease);
      rpc?.close();
    }
  }

  async call({ messages, signal, model }) {
    const actor = this.actor();
    return this.withBinding(
      actor,
      async (rpc, sessionSignal, assertBinding) => {
        const info = await rpc.request('thread/start', {
          ephemeral: true,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          ...(model && model !== 'codex-default' ? { model } : {})
        });
        assertBinding();
        const threadId = info?.thread?.id;
        if (!threadId) fail('CLI_RESPONSE_INVALID', 'Codex 未能建立本次试用会话。');
        const response = await this.textTurn(rpc, threadId, messages, sessionSignal);
        return { text: response, model: model || 'codex-default' };
      },
      signal
    );
  }

  textTurn(rpc, threadId, messages, signal) {
    return new Promise((resolve, reject) => {
      const parts = new Map();
      const cleanup = () => {
        clearTimeout(timer);
        rpc.off('notification', onNotification);
        rpc.off('closed', disconnected);
        signal.removeEventListener('abort', abort);
      };
      const failure = (error) => {
        cleanup();
        reject(error);
      };
      const abort = () => failure(codexError('CLI_CANCELLED', '本次 Codex 对话已停止。'));
      const disconnected = (code) => failure(codexError(code, '本机 Codex 连接已中断。'));
      const onNotification = (method, value) => {
        if (value.threadId !== threadId) return;
        if (method === 'item/completed' && value.item?.type === 'agentMessage')
          parts.set(value.item.id, value.item.text);
        if (method !== 'turn/completed') return;
        const answer = [...parts.values()]
          .filter((part) => typeof part === 'string' && part.trim())
          .at(-1);
        cleanup();
        if (value.turn?.status === 'completed' && answer) resolve(answer.trim());
        else reject(codexError('CLI_NO_TEXT', 'Codex 未能完成对话，请检查账号套餐和所选型号。'));
      };
      const timer = setTimeout(
        () => failure(codexError('CLI_TIMEOUT', '等待 Codex 对话超时。')),
        15 * 60 * 1000
      );
      timer.unref?.();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      rpc.on('notification', onNotification);
      rpc.on('closed', disconnected);
      rpc
        .request('turn/start', {
          threadId,
          input: [{ type: 'text', text: conversationPrompt(messages), text_elements: [] }]
        })
        .catch(failure);
    });
  }

  close() {
    this.closed = true;
    this.invalidateSession();
    for (const attempt of this.attempts.values()) this.discard(attempt);
    for (const lease of this.running) lease.controller.abort();
  }
}

module.exports = { CodexAccounts, CODEX_ACCOUNT_COMMANDS: COMMANDS };
