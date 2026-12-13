'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const { OfflineWorkspaceLeaseStore } = require('./offline-workspace-lease.cjs');
const { PLAN_DAYS, normalizePlanCatalog } = require('./membership-plan-catalog.cjs');
const MEMBERSHIP_COMMANDS = [
  'membership.shop.status',
  'membership.shop.redeem',
  'membership.status',
  'membership.register',
  'membership.login',
  'membership.auth.options',
  'membership.auth.code',
  'membership.auth.resetPassword',
  'membership.auth.applyAdminReset',
  'membership.auth.changePassword',
  'membership.auth.verifyEmail',
  'membership.logout',
  'membership.heartbeat',
  'membership.activity',
  'membership.admin.verify',
  'membership.admin.users',
  'membership.admin.update',
  'membership.admin.deviceAuthorization',
  'membership.admin.resetPassword',
  'membership.admin.audit'
];
const PRIVATE_WRITING_COMMANDS = [
  'writing.privateReview.status',
  'writing.privateReview.submit',
  'writing.privateReview.receipt'
];
const PRIVATE_CRAFTS = ['article', 'short-fiction', 'long-fiction', 'id-short-fiction', 'id-long-fiction'];
const REVIEW_CATEGORIES = ['missing-setup', 'unclear-stakes', 'abrupt-transition'];
const PRIVATE_REVIEW_ERRORS = {
  MANAGED_WRITING_PENDING: '服务器仍在审读，可继续查询同一回执。',
  MANAGED_WRITING_NOT_FOUND: '暂未找到这次审读的回执，可稍后再查。',
  MANAGED_WRITING_EXPIRED: '这次审读回执已过期。',
  MANAGED_WRITING_CONFLICT: '回执与本次审读请求不一致。',
  MANAGED_WRITING_UNKNOWN: '这次审读的结果未能确认。',
  MANAGED_WRITING_OUTPUT: '这次审读结果未通过校验。',
  MANAGED_WRITING_CONTEXT: '请缩短选段或审读目标，再发起审读。',
  MANAGED_WRITING_UNAVAILABLE: '私用片段审读暂不可用。',
  MANAGED_WRITING_FORBIDDEN: '当前账号未获准使用私用片段审读。',
  MEMBERSHIP_NETWORK: '暂时无法连接审读服务，可用原回执查询结果。',
  SESSION_CHANGED: '登录会话已变化，请重新打开片段审读。',
  LOGIN_REQUIRED: '请先登录有权限的账号。',
  SESSION_EXPIRED: '登录状态已失效，请重新登录。',
  PRIVATE_REVIEW_ACCESS: '当前在线会话未获准使用私用片段审读。',
  PRIVATE_REVIEW_INPUT: '请填写完整的片段和审读目标，并确认本次发送。',
  PRIVATE_REVIEW_RESULT: '审读结果未通过校验。',
  PRIVATE_REVIEW_FAILED: '未能确认这次审读的结果，可用原回执查询。'
};
const { MEMBERSHIP_ROOT } = require('./membership-origin.cjs');
const SERVICE_URL = MEMBERSHIP_ROOT + 'api/';
const OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000;
const LEASE_RENEW_BEFORE_MS = 60 * 60 * 1000;
const LEASE_RETRY_MS = 5 * 60 * 1000;
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
// Track login/logout intent in memory; never persist or transmit this marker.
const sessionOf = (service) => ({ token: service.state.token, epoch: service.sessionEpoch });
const sameSession = (service, session) =>
  session.token === service.state.token && session.epoch === service.sessionEpoch;
function assertSession(service, session) {
  if (!sameSession(service, session))
    fail('SESSION_CHANGED', '登录账号已变化，已忽略旧会话的回应。');
}
function privateReviewFailure(error) {
  const code = Object.hasOwn(PRIVATE_REVIEW_ERRORS, error?.code) ? error.code : 'PRIVATE_REVIEW_FAILED';
  return Object.assign(new Error(PRIVATE_REVIEW_ERRORS[code]), { code });
}
const boundedReviewText = (value, max) =>
  typeof value === 'string' &&
  value.length <= max &&
  value.trim() !== '' &&
  !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value);
const hasReviewKeys = (value, keys) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

function privateReviewResult(value, id, excerpt) {
  const reject = () => fail('PRIVATE_REVIEW_RESULT', PRIVATE_REVIEW_ERRORS.PRIVATE_REVIEW_RESULT);
  if (!hasReviewKeys(value, ['receipt', 'candidate', 'replayed']) ||
      typeof value.replayed !== 'boolean') reject();
  const { receipt, candidate } = value;
  if (
    !hasReviewKeys(receipt, [...Object.keys(id), 'inputSha256', 'state', 'expiresAt']) ||
    Object.entries(id).some(([key, expected]) => receipt[key] !== expected) ||
    receipt.state !== 'complete' ||
    typeof receipt.inputSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.inputSha256) ||
    typeof receipt.expiresAt !== 'string' || !Number.isFinite(Date.parse(receipt.expiresAt)) ||
    !hasReviewKeys(candidate, ['kind', 'authorApproved', 'status', 'findings']) ||
    candidate.kind !== 'writing_review_candidate' || candidate.authorApproved !== false ||
    !Array.isArray(candidate.findings) || candidate.findings.length > 5 ||
    candidate.status !== (candidate.findings.length ? 'findings' : 'no_findings')
  ) reject();
  const findings = [];
  for (const finding of candidate.findings) {
    if (
      !hasReviewKeys(finding, ['category', 'quote']) ||
      !REVIEW_CATEGORIES.includes(finding.category) ||
      !boundedReviewText(finding.quote, 160) || !excerpt.includes(finding.quote) ||
      findings.some(({ category, quote }) => category === finding.category && quote === finding.quote)
    ) reject();
    findings.push({ category: finding.category, quote: finding.quote });
  }
  return { status: candidate.status, findings };
}
const VOICE_RESPONSE_LIMIT = 12 * 1024 * 1024;
const voiceResponseErrors = new WeakSet();
const VOICE_ERRORS = {
  LOGIN_REQUIRED: '请先登录会员账号。',
  SESSION_EXPIRED: '登录状态已失效，请重新登录。',
  MEMBERSHIP_REQUIRED: '此账号未开通使用权限或权限已到期，仅可浏览已有内容。',
  VOICE_NOT_CONFIGURED: '软件提供的语音暂未配置好，请稍后再试。',
  VOICE_BUSY: '语音服务正在处理其他请求，请稍后再试。',
  VOICE_REQUEST_CONFLICT: '这个语音请求编号已用于其他文字，未重复生成。',
  VOICE_REQUEST_EXPIRED: '该请求的音频已过期，未重复计费生成。',
  VOICE_TIMEOUT: '托管语音等待超时，结果仍未知；没有自动重试。'
};
Object.assign(VOICE_ERRORS, {
  VOICE_PURPOSE_REQUIRED: '语音仅用于内置助手与桌宠的对话回复，未发起任意文本朗读。',
  VOICE_DAILY_LIMIT:
    '今日免费语音额度不足。可明天继续使用，或在语音设置中明确开启个人 Key 自动补充。',
  VOICE_IN_PROGRESS: '这条朗读已经受理，未重复生成。',
  VOICE_RESULT_EXPIRED: '原语音缓存已过期，未自动重新生成。',
  VOICE_RESULT_UNKNOWN: '这条语音的结果仍未知或已停止，未自动再次生成。',
  VOICE_PERMISSION_CHANGED: '账号权限已变化，语音已停止。',
  VOICE_SERVICE_CREDITS: '语音服务提供方余额不足，软件开发者补充余额后即可恢复；无需你另外付费。',
  VOICE_SERVICE_AUTH: '托管语音配置暂不可用，请联系管理员。',
  VOICE_SERVICE_VOICE: '托管服务暂不能使用所选音色，请联系管理员。',
  VOICE_SERVICE_LICENSE: '托管语音的有效商用订阅尚未核实，请联系管理员；没有发起生成。',
  VOICE_SERVICE_ENTITLEMENT: '托管语音授权暂未能核验，请稍后再试；没有发起生成。',
  VOICE_MANAGED_UNAVAILABLE: '软件托管语音暂未就绪，请联系管理员。',
  VOICE_CONFIG_INVALID: '软件托管语音配置暂不可用，请联系管理员。',
  VOICE_UPSTREAM_BUSY: '语音服务繁忙，请稍后再试。',
  VOICE_UPSTREAM_AUDIO: '语音服务未返回完整可播放音频，未播放或自动重试。',
  VOICE_CACHE_INVALID: '原语音缓存不可用，未自动重新生成。',
  VOICE_CACHE_FULL: '语音缓存暂满，未自动重新生成。',
  VOICE_LEDGER_FULL: '语音服务需要维护，未发起新的生成。',
  VOICE_SERVICE_CLOSED: '语音服务正在关闭，请稍后再试。',
  VOICE_CANCELLED: '语音已停止，不会自动重新生成。'
});
function voiceError(code, status) {
  const safe =
    typeof code === 'string' &&
    /^(?:VOICE_[A-Z0-9_]{1,60}|LOGIN_REQUIRED|SESSION_EXPIRED|MEMBERSHIP_REQUIRED)$/.test(code)
      ? code
      : status === 401
        ? 'SESSION_EXPIRED'
        : status === 403
          ? 'MEMBERSHIP_REQUIRED'
          : 'VOICE_MANAGED_FAILED';
  return Object.assign(
    new Error(VOICE_ERRORS[safe] || '托管语音未返回完整结果，请联系管理员；没有自动再次生成。'),
    { code: safe }
  );
}
function voiceCheck(signal) {
  if (signal?.aborted)
    throw signal.reason instanceof Error ? signal.reason : voiceError('VOICE_CANCELLED');
}
function voiceAwait(promise, signal) {
  voiceCheck(signal);
  return new Promise((resolve, reject) => {
    const done = () => signal?.removeEventListener('abort', abort);
    const abort = () => {
      done();
      try {
        voiceCheck(signal);
      } catch (e) {
        reject(e);
      }
    };
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        done();
        try {
          voiceCheck(signal);
          resolve(value);
        } catch (e) {
          reject(e);
        }
      },
      (e) => {
        done();
        reject(e);
      }
    );
    if (signal?.aborted) abort();
  });
}
class MembershipService {
  #persistLogin = true;
  #authority = null;
  #planCatalog;
  #adminProof = null;
  #leaseRequest = null;
  #privateWritingSession = null;
  authorization = new AsyncLocalStorage();
  assertCurrentAuthorization() {
    const context = this.authorization.getStore();
    if (context?.error) throw context.error;
    if (context) assertSession(this, context.session);
  }
  withCreationPermission(operation, { verifyAfter = false, allowCreditModels } = {}) {
    const outer = this.authorization.getStore();
    const allowCredit = allowCreditModels ?? outer?.allowCreditModels ?? false;
    const context = outer && outer.allowCreditModels === allowCredit ? outer : {
      session: outer?.session || sessionOf(this), allowCreditModels: allowCredit, parent: outer
    };
    return this.authorization.run(context, async () => {
      await this.assertCreationAllowed();
      this.assertCurrentAuthorization();
      const result = await operation();
      if (verifyAfter) await this.assertCreationAllowed();
      this.assertCurrentAuthorization();
      return result;
    });
  }
  constructor({
    dataDir,
    encryptSecret,
    decryptSecret,
    fetchImpl = fetch,
    baseUrl = SERVICE_URL,
    version = require('../../package.json').version,
    onStateSaved = () => {},
    offlineLeasePublicKey,
    offlineLeaseClock,
    offlineLeaseMonotonic
  } = {}) {
    this.dir = path.join(dataDir, 'membership');
    fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'session.json');
    this.encrypt = encryptSecret;
    this.decrypt = decryptSecret;
    this.fetch = fetchImpl;
    this.baseUrl = baseUrl;
    this.version = version;
    this.offlineWorkspace = new OfflineWorkspaceLeaseStore({
      publicKey: offlineLeasePublicKey, encrypt: encryptSecret, decrypt: decryptSecret,
      clock: offlineLeaseClock, monotonic: offlineLeaseMonotonic
    });
    this.onStateSaved = onStateSaved;
    this.state = {};
    this.sessionEpoch = 0;
    try {
      this.state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!this.state || typeof this.state !== 'object' || Array.isArray(this.state)) {
        this.state = {};
        this.loadError = '登录资料损坏，请重新登录。';
      }
    } catch (e) {
      if (e.code !== 'ENOENT') this.loadError = '登录资料损坏，请重新登录。';
    }
    if (typeof this.state.deviceId !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(this.state.deviceId)) {
      this.state.deviceId = crypto.randomUUID();
      this.save();
    }
  }
  save() {
    const persisted = this.#persistLogin ? this.state : { deviceId: this.state.deviceId };
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(persisted), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
    try { this.onStateSaved(); } catch {}
  }
  rememberVerifiedUser(user) {
    const now = Date.now();
    if (this.state.user?.id !== user?.id || user?.disabled === true) this.#clearOfflineLease();
    this.state.user = user;
    if (user?.permissions?.admin !== true) this.#adminProof = null;
    this.state.verifiedAt = new Date(now).toISOString();
    this.#authority = user && this.state.token
      ? { session: sessionOf(this), user: structuredClone(user), now, monotonic: performance.now() }
      : null;
    this.save();
  }
  offlineWorkspaceOwner() {
    return this.offlineWorkspace.read(this.state)?.accountId || null;
  }
  #clearOfflineLease() {
    delete this.state.offlineWorkspaceLease;
    this.#leaseRequest = null;
  }
  #clearSession(message) {
    this.#authority = null;
    this.#adminProof = null;
    this.#privateWritingSession = null;
    this.#clearOfflineLease();
    if (message) this.loadError = message;
    delete this.state.token;
    delete this.state.user;
    delete this.state.verifiedAt;
    this.save();
  }
  #renewOfflineLease(user) {
    if (!this.offlineWorkspace.enabled || !this.state.token ||
        !user?.id || user.disabled === true || user.id !== this.state.user?.id) return;
    const session = sessionOf(this);
    const now = this.offlineWorkspace.clock();
    const parsed = this.offlineWorkspace.read(this.state);
    if (parsed?.expiresAt - now >= LEASE_RENEW_BEFORE_MS) return;
    if (this.#leaseRequest && sameSession(this, this.#leaseRequest.session) &&
        now - this.#leaseRequest.at < LEASE_RETRY_MS)
      return this.#leaseRequest.result;
    const deviceId = this.state.deviceId;
    const result = this.request('offline-license', { deviceId })
      .then((value) => {
        if (!sameSession(this, session) || this.state.deviceId !== deviceId ||
            this.state.user?.id !== user.id) return;
        const sealed = this.offlineWorkspace.admit(this.state, value.offlineWorkspaceLease);
        if (sealed) {
          this.state.offlineWorkspaceLease = sealed;
          this.save();
        }
      })
      .catch(() => {});
    this.#leaseRequest = { session, at: now, result };
    return result;
  }
  async request(route, body, auth = true, { signal, privateReview = false } = {}) {
    const session = sessionOf(this);
    const proof = route.startsWith('admin/') && route !== 'admin/session'
      ? this.activeAdminProof()
      : null;
    const verifiesQidianVotes=route.startsWith('research/qidian-index?') && /[?&]board=(monthly|daily)(?:&|$)/.test(route) ||
      route.startsWith('research/bookstore-board?') && /[?&]platform=qidian(?:&|$)/.test(route);
    const timeout = AbortSignal.timeout(
      route === 'shop/models/run' ? 610000 : route === 'writing/review' ? 125000 :
        route === 'offline-license' ? 4000 :
        route === 'auth/options' ? 5000 : verifiesQidianVotes ? 90000 : route.startsWith('research/') ? 55000 : 25000
    );
    let token;
    if (auth) {
      if (!this.state.token || !this.decrypt) fail('LOGIN_REQUIRED', '请先登录会员账号。');
      try {
        token = this.decrypt(this.state.token);
      } catch {
        fail('SESSION_DECRYPT', '此登录资料不能在当前电脑读取，请重新登录。');
      }
    }
    let r;
    try {
      r = await this.fetch(this.baseUrl + route, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(proof ? { 'X-Reignix-Admin-Token': proof.token } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
    } catch {
      fail('MEMBERSHIP_NETWORK', '会员服务器暂时无法连接，请稍后再试。');
    }
    if (auth) assertSession(this, session);
    let x;
    try {
      x = await r.json();
    } catch {
      if (auth) {
        assertSession(this, session);
        if (r.status === 401)
          this.#clearSession('登录已失效，请重新登录。');
      }
      throw Object.assign(new Error('账号服务器返回格式无效，请稍后重试。'), {
        code: 'MEMBERSHIP_RESPONSE', httpStatus: r.status
      });
    }
    if (auth) assertSession(this, session);
    if (!r.ok) {
      if (
        route === 'auth/options' &&
        !auth &&
        ((r.status === 401 && x.error?.code === 'LOGIN_REQUIRED') ||
          (r.status === 404 && x.error?.code === 'NOT_FOUND'))
      )
        return { verifiedRegistration: false };
      if (auth && (r.status === 401 || (r.status === 403 && x.error?.code === 'DEVICE_REVOKED')))
        this.#clearSession(
          (!privateReview && x.error?.message) || '登录已失效，请重新登录。'
        );
      else if (auth && route === 'offline-license' && r.status === 403 &&
          x.error?.code === 'OFFLINE_LICENSE_DEVICE' && this.state.offlineWorkspaceLease) {
        this.#clearOfflineLease();
        this.save();
      }
      const error = {
        code: x.error?.code || 'MEMBERSHIP_ERROR',
        message: x.error?.message || '账号服务请求失败。'
      };
      if (route.startsWith('admin/') && proof === this.#adminProof &&
          ['ADMIN_REQUIRED', 'ADMIN_MFA_REQUIRED'].includes(error.code)) this.#adminProof = null;
      if (route.startsWith('research/')) {
        const safe = require('./public-service-metadata.cjs').researchServiceError(error);
        if (route.startsWith('research/cloud-rankings/book?') || route.startsWith('research/bookstore-board?') ||
            route.startsWith('research/zongheng-position?')) safe.httpStatus = r.status;
        throw safe;
      }
      throw Object.assign(new Error(error.message), { code: error.code, httpStatus: r.status });
    }
    return x;
  }
  async #livePrivateWritingOwner(session) {
    const accountId = this.state.user?.id;
    if (!accountId || !session.token) return false;
    const result = await this.request('me', undefined, true, { privateReview: true });
    assertSession(this, session);
    return result?.user?.id === accountId && this.state.user?.id === accountId &&
      result.user.disabled !== true && result.user.permissions?.privateWritingReview === true;
  }
  async privateWritingReview(command, args) {
    const session = sessionOf(this);
    const status = command === 'writing.privateReview.status';
    const receipt = command === 'writing.privateReview.receipt';
    try {
      if (status) {
        if (!(await this.#livePrivateWritingOwner(session))) return { available: false };
        assertSession(this, session);
        if (!this.#privateWritingSession || !sameSession(this, this.#privateWritingSession.session))
          this.#privateWritingSession = { session, binding: crypto.randomUUID() };
        return { available: true, binding: this.#privateWritingSession.binding };
      }
      const established = this.#privateWritingSession;
      if (!established || established.binding !== args?.binding || !sameSession(this, established.session))
        fail('SESSION_CHANGED', PRIVATE_REVIEW_ERRORS.SESSION_CHANGED);
      const { requestId, craft, excerpt, authorGoal, consent } = args;
      const keys = ['binding', 'requestId', 'craft', 'excerpt'];
      if (!receipt) keys.push('authorGoal', 'consent');
      if (
        !hasReviewKeys(args, keys) || !PRIVATE_CRAFTS.includes(craft) ||
        typeof requestId !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,95}$/u.test(requestId) ||
        !boundedReviewText(excerpt, 12000) ||
        (!receipt && (consent !== true || !boundedReviewText(authorGoal, 2000)))
      ) fail('PRIVATE_REVIEW_INPUT', PRIVATE_REVIEW_ERRORS.PRIVATE_REVIEW_INPUT);
      const id = { workflowVersion: 'private-review.v1', stage: 'reference-review', requestId, craft };
      const body = receipt ? id : { ...id, input: { excerpt, authorGoal } };
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 64 * 1024)
        fail('PRIVATE_REVIEW_INPUT', PRIVATE_REVIEW_ERRORS.PRIVATE_REVIEW_INPUT);
      if (!(await this.#livePrivateWritingOwner(session)))
        fail('PRIVATE_REVIEW_ACCESS', PRIVATE_REVIEW_ERRORS.PRIVATE_REVIEW_ACCESS);
      assertSession(this, session);
      const result = await this.request(
        receipt ? 'writing/review/receipt' : 'writing/review', body, true, { privateReview: true }
      );
      assertSession(this, session);
      return privateReviewResult(result, id, excerpt);
    } catch (error) {
      if (status) return { available: false };
      throw privateReviewFailure(error);
    }
  }
  activeAdminProof() {
    const proof = this.#adminProof;
    if (proof && (!sameSession(this, proof.session) || Date.now() >= Date.parse(proof.expiresAt)))
      this.#adminProof = null;
    return this.#adminProof;
  }
  async status() {
    const deviceReference = this.state.deviceId.slice(-8);
    const plans = [
      {
        id: 'trial',
        name: '七天免费试用',
        days: PLAN_DAYS.trial,
        freeTrialDays: PLAN_DAYS.trial,
        contactAdmin: true,
        activationMode: 'admin',
        automaticGrant: false
      }
    ];
    if (!this.state.token)
      return {
        loggedIn: false,
        deviceReference,
        plans,
        ...(this.#planCatalog && { planCatalog: this.#planCatalog }),
        error: this.loadError || null
      };
    const session = sessionOf(this);
    try {
      const x = await this.request('me');
      assertSession(this, session);
      this.rememberVerifiedUser(x.user);
      await this.#renewOfflineLease(x.user);
      assertSession(this, session);
      this.#planCatalog = normalizePlanCatalog(x.planCatalog) ?? this.#planCatalog;
      return {
        loggedIn: true,
        deviceReference,
        user: x.user,
        plans: x.plans,
        ...(this.#planCatalog && { planCatalog: this.#planCatalog }),
        ...(x.user?.permissions?.adminMfaRequired === true
          ? { adminVerifiedUntil: this.activeAdminProof()?.expiresAt || null }
          : {}),
        verifiedAt: this.state.verifiedAt,
        privacyNotice:
          '在线状态仅上报随机设备编号、软件版本、空闲/使用中和最近在线时间，不上传文稿、API密钥或平台登录信息。'
      };
    } catch (e) {
      if (
        session.epoch !== this.sessionEpoch ||
        (session.token !== this.state.token && this.state.token)
      )
        assertSession(this, session);
      const transient = this.transientFailure(e);
      if (!transient) this.#authority = null;
      const cached = transient ? this.cachedAuthority() : null;
      if (cached) {
        return {
          loggedIn: true,
          deviceReference,
          user: cached,
          plans,
          ...(this.#planCatalog && { planCatalog: this.#planCatalog }),
          offline: true,
          grace: true,
          permissionsVerified: true,
          verifiedAt: new Date(this.#authority.now).toISOString(),
          error: '账号服务器暂时无法连接，本地功能继续使用最近一次已验证的权限。'
        };
      }
      this.#authority = null;
      const trustedNetworkFailure = e.code === 'MEMBERSHIP_NETWORK' || e.httpStatus >= 500;
      const lease = trustedNetworkFailure ? this.offlineWorkspace.read(this.state) : null;
      if (lease) {
        const sealed = this.offlineWorkspace.checkpoint(this.state);
        if (sealed) {
          this.state.offlineWorkspaceLease = sealed;
          this.save();
        }
        return {
          loggedIn: true,
          deviceReference,
          user: {
            id: lease.accountId,
            username: typeof this.state.user?.username === 'string'
              ? this.state.user.username.slice(0, 200) : '',
            role: 'user',
            permissions: { create: false, search: false, admin: false } },
          plans,
          ...(this.#planCatalog && { planCatalog: this.#planCatalog }),
          offline: true,
          permissionsVerified: false,
          offlineWorkspaceRead: true,
          offlineWorkspaceExpiresAt: new Date(lease.expiresAt).toISOString(),
          error: '已读取此设备的短期离线许可。可查看已保存作品；创作和修改需联网核验。'
        };
      }
      const canRetrySession = Boolean(this.state.token && e.code !== 'SESSION_DECRYPT');
      return {
        loggedIn: canRetrySession,
        deviceReference,
        user: canRetrySession && this.state.user
          ? { ...this.state.user, role: 'user', permissions: { create: false, search: false, admin: false } }
          : null,
        offline: canRetrySession,
        permissionsVerified: false,
        loginExpired: ['SESSION_EXPIRED', 'LOGIN_REQUIRED'].includes(e.code),
        plans,
        ...(this.#planCatalog && { planCatalog: this.#planCatalog }),
        error: e.message
      };
    }
  }
  // Only a response verified in this running process can authorize offline work.
  // The saved account details support display and do not grant capabilities.
  async verifyModelListing() {
    if (this.state.token && (!this.#authority || !sameSession(this, this.#authority.session)))
      await this.status();
  }
  canConfigurePersonalModels(now = Date.now()) {
    const entry = this.#authority;
    if (!entry || !sameSession(this, entry.session)) return false;
    const { user } = entry;
    return user.permissions?.create === true && !user.disabled &&
      (!user.expiresAt || Date.parse(user.expiresAt) > now || ['admin', 'developer'].includes(user.role));
  }
  cachedAuthority(now = Date.now()) {
    const entry = this.#authority;
    if (!entry || !sameSession(this, entry.session)) return null;
    const { user } = entry;
    if (!user.id || user.role !== 'user' || user.disabled === true || user.permissions?.create !== true)
      return null;
    if (now < entry.now || now - entry.now > OFFLINE_GRACE_MS ||
        performance.now() - entry.monotonic > OFFLINE_GRACE_MS)
      return null;
    if (user.plan !== 'lifetime' && !(Date.parse(user.expiresAt) > now)) return null;
    return { ...structuredClone(user), permissions: { create: true, search: false, admin: false } };
  }
  transientFailure(error) {
    return ['MEMBERSHIP_NETWORK', 'MEMBERSHIP_RESPONSE', 'MEMBERSHIP_ERROR'].includes(error?.code);
  }
  async search(args) {
    return this.withCreationPermission(() => this.request('research/search', args), {
      verifyAfter: true
    });
  }
  async novelcatchStatus() {
    if (!this.state.token)
      return {
        configured: false,
        mode: 'managed',
        free: true,
        availability: 'pending',
        notice: '登录后可检查软件提供的免费市场服务，无需填写个人密钥。'
      };
    try {
      const value = await this.request('research/novelcatch/status');
      if (!value || !['ready', 'pending', 'unavailable'].includes(value.availability))
        fail('MEMBERSHIP_RESPONSE', '免费市场服务状态暂不可用。');
      return {
        configured: value.availability === 'ready',
        mode: 'managed',
        free: true,
        availability: value.availability,
        notice: String(value.notice || '').slice(0, 500)
      };
    } catch (error) {
      if (error.code === 'SESSION_CHANGED') throw error;
      return {
        configured: false,
        mode: 'managed',
        free: true,
        availability: error.code === 'NOT_FOUND' ? 'pending' : 'unavailable',
        notice:
          error.code === 'NOT_FOUND'
            ? '免费市场服务等待服务器版本更新；无需填写个人密钥。'
            : '免费市场服务暂时无法连接，请稍后刷新；无需填写个人密钥。'
      };
    }
  }
  async novelcatchRequest(input, signal) {
    try {
      return await this.withCreationPermission(
        () => this.request('research/novelcatch', input, true, { signal }),
        { verifyAfter: true }
      );
    } catch (error) {
      if (signal?.aborted) fail('NOVELCATCH_CANCELLED', '查询已停止或超时，未自动重试。');
      if (error.code === 'NOT_FOUND')
        fail('NOVELCATCH_PENDING', '免费市场服务等待服务器版本更新；无需填写个人密钥。');
      throw error;
    }
  }
  async ranking(args) {
    return this.withCreationPermission(() => this.request('research/ranking', args), {
      verifyAfter: true
    });
  }
  async videoDetail(args, options) {
    return this.withCreationPermission(
      () => this.request('research/video/detail', args, true, options),
      { verifyAfter: true }
    );
  }
  async publicSourceDetail(args, options) {
    return this.withCreationPermission(
      () => this.request('research/source/detail', args, true, options),
      { verifyAfter: true }
    );
  }
  async articleDetail(args, options) {
    return this.withCreationPermission(
      () => this.request('research/article/detail', args, true, options),
      { verifyAfter: true }
    );
  }
  async voiceRequest(route, body, session, { signal, cancelOnly = false } = {}) {
    if (!['voice/status', 'voice/synthesize', 'voice/cancel'].includes(route))
      fail('VOICE_ARGUMENT', '不支持此语音接口。');
    if (cancelOnly && route !== 'voice/cancel') fail('VOICE_ARGUMENT', '语音取消接口无效。');
    if (!cancelOnly) {
      this.assertCurrentAuthorization();
      assertSession(this, session);
    }
    voiceCheck(signal);
    if (!session.token || !this.decrypt) fail('LOGIN_REQUIRED', '请先登录会员账号。');
    let token;
    try {
      token = this.decrypt(session.token);
      if (typeof token !== 'string' || !token) throw new Error();
    } catch {
      fail('SESSION_DECRYPT', '此登录资料不能在当前电脑读取，请重新登录。');
    }
    const controller = new AbortController(),
      abort = () => controller.abort(signal.reason || voiceError('VOICE_CANCELLED'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(
      () => controller.abort(voiceError('VOICE_TIMEOUT')),
      cancelOnly ? 5000 : route === 'voice/synthesize' ? 110000 : 25000
    );
    timer.unref?.();
    let reader;
    try {
      voiceCheck(controller.signal);
      const response = await voiceAwait(
        this.fetch(this.baseUrl + route, {
          method: body ? 'POST' : 'GET',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          ...(body ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal
        }),
        controller.signal
      );
      const limit = response.ok && route === 'voice/synthesize' ? VOICE_RESPONSE_LIMIT : 65536;
      if (
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') || '') ||
        Number(response.headers.get('content-length')) > limit
      )
        throw voiceError('VOICE_MANAGED_RESPONSE');
      reader = response.body?.getReader();
      if (!reader) throw voiceError('VOICE_MANAGED_RESPONSE');
      const chunks = [];
      let length = 0;
      for (;;) {
        const part = await voiceAwait(reader.read(), controller.signal);
        if (part.done) break;
        length += part.value.byteLength;
        if (length > limit) throw voiceError('VOICE_MANAGED_RESPONSE');
        chunks.push(Buffer.from(part.value));
      }
      let value;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        throw voiceError('VOICE_MANAGED_RESPONSE');
      }
      if (!cancelOnly) {
        this.assertCurrentAuthorization();
        assertSession(this, session);
      }
      voiceCheck(controller.signal);
      if (!response.ok) {
        if (sameSession(this, session) && (response.status === 401 ||
            (response.status === 403 && value?.error?.code === 'DEVICE_REVOKED')))
          this.#clearSession();
        const error = voiceError(value?.error?.code, response.status);
        if (
          route === 'voice/synthesize' &&
          response.status === 429 &&
          error.code === 'VOICE_DAILY_LIMIT' &&
          value?.error?.submitted === false
        )
          error.managedNotSubmitted = true;
        voiceResponseErrors.add(error);
        throw error;
      }
      return value;
    } catch (e) {
      voiceCheck(controller.signal);
      if (e.code === 'SESSION_CHANGED')
        fail('SESSION_CHANGED', '登录账号已变化，已忽略旧会话的回应。');
      if (e.code === 'SESSION_DECRYPT')
        fail('SESSION_DECRYPT', '此登录资料不能在当前电脑读取，请重新登录。');
      const error = voiceError(
        e.code === 'LOGIN_REQUIRED' ||
          e.code === 'SESSION_EXPIRED' ||
          e.code === 'MEMBERSHIP_REQUIRED' ||
          e.code?.startsWith('VOICE_')
          ? e.code
          : 'VOICE_MANAGED_NETWORK'
      );
      if (voiceResponseErrors.has(e) && e.managedNotSubmitted === true)
        error.managedNotSubmitted = true;
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (reader) {
        Promise.resolve(reader.cancel()).catch(() => {});
        try {
          reader.releaseLock();
        } catch {}
      }
      controller.abort();
    }
  }
  voiceStatus({ signal } = {}) {
    return this.voiceRequest('voice/status', null, sessionOf(this), { signal });
  }
  voiceSynthesize(args, options = {}) {
    return this.createManagedVoiceRequest().synthesize(args, options);
  }
  voiceCancel(args, options = {}) {
    return this.createManagedVoiceRequest().cancel(args, options);
  }
  createManagedAssistantRequest() {
    const { createManagedAssistantRequest } = require('./managed-assistant-client.cjs');
    const session = sessionOf(this);
    const assertCurrent = () => {
      this.assertCurrentAuthorization();
      assertSession(this, session);
    };
    return createManagedAssistantRequest({
      baseUrl: this.baseUrl,
      fetchImpl: this.fetch,
      assertCurrent,
      token: () => {
        if (!session.token || !this.decrypt) fail('LOGIN_REQUIRED', '请先登录会员账号。');
        try {
          const value = this.decrypt(session.token);
          if (typeof value === 'string' && value) return value;
        } catch {}
        fail('SESSION_DECRYPT', '此登录资料不能在当前电脑读取，请重新登录。');
      },
      expireSession: () => {
        assertCurrent();
        this.sessionEpoch++;
        this.#clearSession();
      }
    });
  }
  createManagedVoiceRequest() {
    const session = sessionOf(this);
    const validate = (args, text = false) => {
      if (
        !args ||
        typeof args !== 'object' ||
        Array.isArray(args) ||
        Object.keys(args).some(
          (k) =>
            !(text ? ['requestId', 'text', 'purpose', 'messageRef'] : ['requestId']).includes(k)
        ) ||
        typeof args.requestId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,80}$/.test(args.requestId)
      )
        fail('VOICE_ARGUMENT', '语音请求参数无效。');
      if (
        text &&
        (args.purpose !== 'assistant-dialogue' ||
          !args.messageRef ||
          typeof args.messageRef !== 'object' ||
          Array.isArray(args.messageRef) ||
          Object.keys(args.messageRef).some((k) => !['chatId', 'messageId'].includes(k)) ||
          typeof args.messageRef.chatId !== 'string' ||
          !/^[a-f0-9]{64}$/.test(args.messageRef.chatId) ||
          typeof args.messageRef.messageId !== 'string' ||
          !/^[A-Za-z0-9_.:-]{1,160}$/.test(args.messageRef.messageId))
      )
        fail('VOICE_PURPOSE_REQUIRED', '需要当前助手对话的真实消息引用。');
      if (
        text &&
        (typeof args.text !== 'string' ||
          !args.text.trim() ||
          Array.from(args.text.trim()).length > 300 ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(args.text))
      )
        fail('VOICE_TEXT_LIMIT', '每次朗读需要1—300字的文字。');
    };
    return Object.freeze({
      assertCurrent: () => {
        this.assertCurrentAuthorization();
        assertSession(this, session);
      },
      status: ({ signal } = {}) => this.voiceRequest('voice/status', null, session, { signal }),
      synthesize: (args, { signal } = {}) => {
        validate(args, true);
        assertSession(this, session);
        return this.withCreationPermission(
          () =>
            this.voiceRequest(
              'voice/synthesize',
              {
                requestId: args.requestId,
                text: args.text.trim(),
                purpose: 'assistant-dialogue',
                messageRef: { chatId: args.messageRef.chatId, messageId: args.messageRef.messageId }
              },
              session,
              { signal }
            ),
          { verifyAfter: true }
        );
      },
      cancel: (args, { signal } = {}) => {
        validate(args);
        return this.voiceRequest('voice/cancel', { requestId: args.requestId }, session, {
          signal,
          cancelOnly: true
        });
      }
    });
  }
  async assertCreationAllowed() {
    const context = this.authorization.getStore(),
      session = context?.session || sessionOf(this);
    try {
      this.assertCurrentAuthorization();
      assertSession(this, session);
      const x = await this.request('me');
      assertSession(this, session);
      this.rememberVerifiedUser(x?.user);
      const creditAccess = context?.allowCreditModels && x?.user?.creditModels?.until > Date.now() &&
        x.user.creditModels.ids?.length > 0;
      if ((!creditAccess && x?.user?.permissions?.create !== true) || x.user.disabled === true)
        fail(
          'MEMBERSHIP_REQUIRED',
          '此账号未开通使用权限或权限已到期，仅可浏览已有本地内容；榜单、搜索及其他功能请联系管理员开通。'
        );
      return x.user;
    } catch (error) {
      const transient = this.transientFailure(error);
      if (!transient && sameSession(this, session)) this.#authority = null;
      const cached = transient ? this.cachedAuthority() : null;
      if (cached) return cached;
      for (let scope = context; scope; scope = scope.parent) scope.error = error;
      throw error;
    }
  }
  async fanqieDossier(id,wordDay) {
    const params=new URLSearchParams({bookId:id});
    if(wordDay){params.set('view','totalWords');params.set('day',wordDay);}
    return this.request('research/fanqie-dossier?' + params);
  }
  async officialFanqieBook(id) {
    return this.request('research/fanqie-book?bookId=' + encodeURIComponent(id));
  }
  async fanqieIndex(input) {
    return this.request('research/fanqie-index?' + new URLSearchParams(input));
  }
  async qidianIndex(input) {
    return this.request('research/qidian-index?' + new URLSearchParams(input));
  }
  async fanqiePage(scope) {
    const params = new URLSearchParams(Object.entries(scope).map(([key, value]) => [key, String(value)]));
    return this.request('research/fanqie-rank?' + params);
  }
  async cloudRankings(kind) {
    if (!this.state.token) return null;
    if (!['novel', 'media'].includes(kind)) fail('RESEARCH_ARGUMENT', '请选择小说榜单或自媒体榜单。');
    return this.request('research/cloud-rankings?kind=' + encodeURIComponent(kind));
  }
  async refreshCloudRankings(args = {}) {
    const {kind,boardId,scope,qidianBoard='monthly'}=args;
    if (!this.state.token) fail('LOGIN_REQUIRED', '请先登录账号。');
    if(scope==='bookstores' && kind==='novel' && !boardId){
      if(!['monthly','daily'].includes(qidianBoard))fail('RESEARCH_ARGUMENT','请选择起点本月月票或本日月票。');
      const subscriptions=require('./shuqi-subscribe.cjs');
      const shuqiPopularity=require('./shuqi-popularity.cjs');
      const platforms=require('./ranking-workflows.cjs').bookstorePlatforms(args);
      const results=await Promise.allSettled(platforms.map(platform=>{
        const channel=subscriptions.channelOf(platform);
        const board=channel || (platform==='qidian' && qidianBoard==='daily'?'daily':null);
        return this.request('research/bookstore-board?'+new URLSearchParams({platform:channel?'shuqi':platform,force:'true',...(board?{board}:{})}));
      }));
      const bookstoreBoards=[],unavailable=[];
      let legacyBoards=0;
      for(const [i,r] of results.entries()){
        if(r.status==='rejected' && [401,403].includes(r.reason.httpStatus))throw r.reason;
        const b=r.value;
        const channel=subscriptions.channelOf(platforms[i]);
        const daily=platforms[i]==='qidian' && qidianBoard==='daily';
        const zh=platforms[i]==='zongheng';
        const fl=platforms[i]==='faloo';
        const popularity=platforms[i]==='shuqi';
        if(r.status==='rejected' && r.reason.httpStatus===404 ||
          b?.schema==='reignix.bookstore-board.v1' && (zh && b.platform==='zongheng' && ['zongheng-weekly-click','zongheng-monthly'].includes(b.boardId) ||
            fl && b.platform==='faloo' && b.boardId==='faloo-weekly-clicks' ||
            channel==='all' && b.platform==='shuqi' && ['shuqi-public','shuqi-male-subscribe','shuqi-female-subscribe'].includes(b.boardId))) legacyBoards++;
        const expected=fl?b?.metric==='周打赏' && b.scope==='official-weekly-rewards' && !b.stale &&
          b.boardId===require('./faloo-ranking.cjs').ID:
          zh?b?.metric==='人气' && b.scope==='official-new-book' && !b.stale && b.boardId===require('./zongheng-ranking.cjs').ID:
          popularity?b?.metric==='人气值' && b.scope==='official-popularity' && !b.stale && b.boardId===shuqiPopularity.ID:
          channel?b?.scope==='official-subscription' && b.channel===channel && b.boardId===platforms[i] && !b.stale:
          platforms[i]==='qimao'?b?.metric==='昨日热度' && ['combined-daily-heat','verified-daily-heat-prefix'].includes(b.scope):!daily || b?.metric==='本日月票' && b.scope==='observed-books';
        const confirmedEmpty=expected && (daily && b?.status==='no-verified-daily' || zh && b?.status==='official-empty') && Number.isFinite(Date.parse(b.checkedAt));
        if(b?.schema!=='reignix.bookstore-board.v1' || b.platform!==(channel?'shuqi':platforms[i]) || !expected || !Array.isArray(b.rows) ||
          b.rows.length>50 || !b.rows.length && !confirmedEmpty){
          unavailable.push(platforms[i]);
          continue;
        }
        bookstoreBoards.push(b);
      }
      if(!bookstoreBoards.length && legacyBoards>0 && !results.some(r=>r.status==='rejected' && r.reason.httpStatus===429))
        fail('BOOKSTORE_LEGACY_SERVER','当前服务器使用早期榜单接口。');
      if(!bookstoreBoards.length)fail('RESEARCH_SOURCE','服务器本次未取得所选书城的榜单。');
      return {kind,scope,observedAt:new Date().toISOString(),bookstoreBoards,unavailable};
    }
    const body = { ...(kind ? { kind } : {}), ...(boardId ? { boardId } : {}) };
    // Each of these collectors reads one public page with a 15 second upstream timeout.
    const singlePage = kind === 'novel' && ['jinjiang-monthly', require('./zongheng-ranking.cjs').ID, require('./faloo-ranking.cjs').ID, 'heiyan-public', 'baidu-novel'].includes(boardId);
    return this.request('research/cloud-rankings/refresh', body, true,
      singlePage ? { signal: AbortSignal.timeout(30000) } : {});
  }
  async cloudBookDetail({ platform, bookId, url = '', title = '',view,days,asOf,snapshotId,force,channel,board } = {}) {
    if (!this.state.token) fail('LOGIN_REQUIRED', '请先登录账号。');
    const params = new URLSearchParams();
    if (platform) params.set('platform', String(platform));
    if (bookId) params.set('bookId', String(bookId));
    if (url) params.set('url', String(url));
    if (title) params.set('title', String(title));
    for (const [key,value] of Object.entries({view,days,asOf,snapshotId,force,channel,board})) if(value!==undefined && value!==null) params.set(key,String(value));
    const timeout = (view === 'history' || view==='dailyPopularity') && !force ? 3500 : 45000;
    return this.request('research/cloud-rankings/book?' + params.toString(),undefined,true,platform==='shuqi' || view==='dailyPopularity'?{signal:AbortSignal.timeout(timeout)}:{});
  }
  async dispatch(command, args = {}) {
    if (command === 'membership.shop.status') {
      if (args.orderId && !/^[a-f0-9-]{36}$/.test(args.orderId)) fail('SHOP_ORDER','订单编号无效。');
      const query=args.orderId ? '?id='+encodeURIComponent(args.orderId) : args.sku ? '?sku='+encodeURIComponent(args.sku) : '';
      const session = sessionOf(this);
      const result = await this.request('shop/status'+query);
      assertSession(this, session);
      if (args.orderId && result.state === 'paid') {
        const status = await this.request('me');
        assertSession(this, session);
        this.rememberVerifiedUser(status.user);
      }
      return result;
    }
    if (command === 'membership.shop.redeem') {
      if (!this.state.token) fail('LOGIN_REQUIRED', '请先登录墨鲤账号，再激活权益密钥。');
      const code = typeof args.code === 'string' ? args.code.trim() : '';
      if (!code || code.length > 64) fail('REDEEM_CODE_INVALID', '请输入有效的权益激活密钥。');
      const session = sessionOf(this);
      const result = await this.request('shop/redeem', { code });
      assertSession(this, session);
      if (result?.user) {
        this.rememberVerifiedUser(result.user);
      } else {
        const status = await this.request('me');
        assertSession(this, session);
        this.rememberVerifiedUser(status.user);
      }
      return {
        sku: result.sku,
        title: result.title,
        rights: result.rights,
        codeMask: result.codeMask,
        plan: result.plan,
        expires: result.expires,
        redeemedAt: result.redeemedAt
      };
    }
    if (command === 'membership.admin.verify') {
      const session = sessionOf(this);
      if (typeof args.code !== 'string' || !/^(?:\d{6}|[A-Za-z0-9_-]{32})$/.test(args.code))
        fail('ADMIN_MFA_INVALID', '请输入 6 位动态码或 32 位一次性恢复码。');
      const { adminToken, expiresAt } = await this.request('admin/session', { code: args.code });
      assertSession(this, session);
      if (typeof adminToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(adminToken) ||
          !(Date.parse(expiresAt) > Date.now()))
        fail('ADMIN_MFA_RESPONSE', '服务器未返回有效的管理会话，请重试。');
      this.#adminProof = { token: adminToken, expiresAt, session };
      return { expiresAt };
    }
    if (command === 'membership.admin.users') {
      const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
      const session = sessionOf(this);
      const { planCatalog, ...data } = await this.request('admin/users?offset=' + offset);
      assertSession(this, session);
      this.#planCatalog = normalizePlanCatalog(planCatalog) ?? this.#planCatalog;
      return { ...data, ...(this.#planCatalog && { planCatalog: this.#planCatalog }) };
    }
    if (command === 'membership.admin.update')
      return this.request('admin/membership', {
        userId: args.userId,
        plan: args.plan,
        operation: args.operation || 'set',
        disabled: args.disabled,
        reason: args.reason
      });
    if (command === 'membership.admin.deviceAuthorization')
      return this.request('admin/devices/authorization', {
        userId: args.userId,
        deviceId: args.deviceId,
        authorized: args.authorized,
        reason: args.reason
      });
    if (command === 'membership.admin.audit') return this.request('admin/audit');
    if (command === 'membership.admin.resetPassword') {
      const { userId, reason } = args;
      const { resetCode, expiresAt } = await this.request('admin/password/reset', {
        userId,
        reason
      });
      return { resetCode, expiresAt };
    }
    if (command === 'membership.status') return this.status();
    if (command === 'membership.auth.options') {
      try {
        const { emailCode, verifiedRegistration } = await this.request(
          'auth/options',
          undefined,
          false
        );
        return {
          emailCode: emailCode === true,
          verifiedRegistration: verifiedRegistration === true,
          legacyRegistration: verifiedRegistration === false
        };
      } catch {
        return { unavailable: true };
      }
    }
    if (command === 'membership.auth.code') {
      const { purpose, email } = args;
      if (!['register-email', 'reset', 'verify-email'].includes(purpose))
        fail('INVALID_AUTH_CODE_PURPOSE', '验证码用途无效。');
      const result = await this.request(
        'auth/code',
        { purpose, email },
        purpose === 'verify-email'
      );
      return { ok: result.ok };
    }
    if (command === 'membership.register') {
      const r = await this.request(
        'register',
        {
          ...(args.email === undefined ? { username: args.username } : { email: args.email }),
          password: args.password,
          emailCode: args.emailCode
        },
        false
      );
      return { ok: r.ok, message: r.message };
    }
    if (command === 'membership.login') {
      if (!this.encrypt || !this.decrypt)
        fail('SECURE_STORAGE_REQUIRED', '请在支持系统安全存储的桌面软件中登录。');
      this.#adminProof = null;
      this.#privateWritingSession = null;
      const epoch = ++this.sessionEpoch;
      const x = await this.request(
        'login',
        {
          username: args.email ?? args.username,
          password: args.password,
          deviceId: this.state.deviceId,
          version: this.version
        },
        false
      );
      if (epoch !== this.sessionEpoch)
        fail('SESSION_CHANGED', '登录账号已变化，已忽略旧会话的回应。');
      this.#clearOfflineLease();
      const token = this.encrypt(x.token);
      this.#persistLogin = args.rememberDevice !== false;
      this.state.token = token;
      this.loadError = null;
      this.rememberVerifiedUser(x.user);
      const session = sessionOf(this);
      await this.#renewOfflineLease(x.user);
      assertSession(this, session);
      return { loggedIn: true, user: x.user, expiresAt: x.expiresAt };
    }
    if (command === 'membership.auth.resetPassword') {
      const { email, code, newPassword } = args;
      await this.request('auth/password/reset', { email, code, newPassword }, false);
      return { ok: true };
    }
    if (command === 'membership.auth.applyAdminReset') {
      const { username, code, newPassword } = args;
      await this.request('auth/password/admin-reset', { username, code, newPassword }, false);
      return { ok: true };
    }
    if (command === 'membership.auth.changePassword') {
      const session = sessionOf(this);
      const { currentPassword, newPassword } = args;
      await this.request('auth/password/change', { currentPassword, newPassword });
      assertSession(this, session);
      ++this.sessionEpoch;
      this.#clearSession();
      return { loggedIn: false };
    }
    if (command === 'membership.auth.verifyEmail') {
      const { email, code } = args;
      await this.request('auth/email/verify', { email, code });
      return { ok: true };
    }
    if (command === 'membership.logout') {
      ++this.sessionEpoch;
      this.#adminProof = null;
      const session = sessionOf(this);
      try {
        if (session.token) await this.request('logout', {});
      } finally {
        if (sameSession(this, session)) this.#clearSession();
      }
      return { loggedIn: false };
    }
    if (command === 'membership.heartbeat') {
      if (!this.state.token) return { loggedIn: false };
      const session = sessionOf(this);
      const events = Array.isArray(args.events) && args.events.length ? args.events.slice(0, 25) : undefined;
      const x = await this.request('heartbeat', {
        deviceId: this.state.deviceId,
        version: this.version,
        state: args.state === 'working' ? 'working' : 'idle',
        ...(events ? { events } : {})
      });
      assertSession(this, session);
      this.rememberVerifiedUser(x.user);
      await this.#renewOfflineLease(x.user);
      assertSession(this, session);
      return { user: x.user, receivedAt: x.receivedAt };
    }
    if (command === 'membership.activity') {
      if (!this.state.token) return { loggedIn: false };
      const events = Array.isArray(args.events) ? args.events.slice(0, 25) : [];
      if (!events.length) return { ok: true, accepted: 0 };
      const session = sessionOf(this);
      try {
        const x = await this.request('activity', {
          deviceId: this.state.deviceId,
          version: this.version,
          events
        });
        assertSession(this, session);
        return { ok: true, accepted: x.accepted ?? events.length, receivedAt: x.receivedAt };
      } catch (error) {
        if (error?.httpStatus === 404 || error?.code === 'NOT_FOUND') {
          const x = await this.request('heartbeat', {
            deviceId: this.state.deviceId,
            version: this.version,
            state: args.state === 'working' ? 'working' : 'idle',
            events
          });
          assertSession(this, session);
          return { ok: true, accepted: events.length, receivedAt: x.receivedAt };
        }
        throw error;
      }
    }
    fail('UNKNOWN_COMMAND', '不支持此会员操作。');
  }
}
module.exports = { MembershipService, MEMBERSHIP_COMMANDS, PRIVATE_WRITING_COMMANDS, SERVICE_URL };
