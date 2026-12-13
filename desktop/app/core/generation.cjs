'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isLocalPersistenceSaveRequest } = require('./membership-policy.cjs');
const net = require('node:net');
const imageChannels = require('./image-channel-adapters.cjs');
const videoChannels = require('./video-channel-adapters.cjs');
const videoApi = require('./video-api-adapters.cjs');
const creditCatalog = require('./credit-model-client.cjs');
const cliChannels = require('./cli-channels.cjs');
const mediaCliProfiles = require('./media-cli-profiles.cjs');
const canvasCli = require('./cli-adapters/dreamina-canvas.cjs');
const SCREENPLAY_VIDEO = Symbol('screenplay-video-internal');
const STANDALONE_VIDEO = Symbol('standalone-video-internal');
const CLI_SETTINGS_TRIAL = Symbol('cli-settings-trial');
const managedTask = (task) =>
  task.kind === 'image' || (task.kind === 'video' && task.videoWorkflow === 'screenplay-v1');
const managedProvider = (provider) =>
  provider.kind === 'image' ||
  (provider.kind === 'video' && provider.videoWorkflow === 'screenplay-v1');
const channelFor = (p) =>
  cliChannels.isCliProtocol(p.protocol)
    ? cliChannels.channelFor(p)
    : p.kind === 'video' && videoChannels.supportsVideoProtocol(p.protocol)
      ? 'video'
      : p.kind === 'image' && imageChannels.supportsImageProtocol(p.protocol)
        ? 'image'
        : null;
const dns = require('node:dns').promises;
const { downloadPinnedMedia, abortable, isPublicAddress } = require('./pinned-media-download.cjs');
const { catalog } = require('./media-provider-catalog.cjs');
const { providers: PRESETS, roles: ROLES } = catalog();
const { ProviderProfileStorage } = require('./provider-profile-storage.cjs');
const { groupProviderAccounts, normalizeAccountModels } = require('./provider-accounts.cjs');
const TERMINAL = new Set(['complete', 'failed', 'cancelled', 'submission_unknown', 'interrupted']);
const BUSY = new Set(['queued', 'submitting', 'processing', 'downloading']);
const now = () => new Date().toISOString();
const copy = (x) => structuredClone(x);
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
function str(x, label, max = 2000, required = true) {
  if (typeof x !== 'string' || x.length > max || (required && !x.trim()))
    fail('INVALID_ARGUMENT', `${label}不能为空或超出长度限制`);
  return x.trim();
}
function object(x, label = '参数') {
  if (!x || typeof x !== 'object' || Array.isArray(x)) fail('INVALID_ARGUMENT', `${label}应为对象`);
  return x;
}
function canonical(x) {
  return JSON.stringify(x, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v
  );
}
function hash(x) {
  return crypto
    .createHash('sha256')
    .update(typeof x === 'string' ? x : canonical(x))
    .digest('hex');
}
function imageSizingFor(provider) {
  const sizing = PRESETS.find((v) => v.id === provider?.vendorId)?.imageSizing || {};
  const rule = sizing.modelDefaults?.find((r) =>
    new RegExp(r.match, 'i').test(provider?.model || '')
  );
  return { ...sizing, ...rule };
}
function resolveImageSize(provider, options) {
  const preset = PRESETS.find((x) => x.id === provider.vendorId),
    sizing = preset?.imageSizing;
  const ratio = options.aspectRatio || 'adaptive';
  let size = options.size;
  const tier = /^(1K|1\.5K|2K|3K|4K)$/.test(size);
  const profile = sizing?.modelTiers?.find((x) => new RegExp(x.match, 'i').test(provider.model));
  if (provider.protocol === 'ark-image') {
    if (size === 'auto')
      fail('IMAGE_SIZE_UNSUPPORTED', '当前火山普通生图不支持 auto，请选择尺寸档位或明确像素');
    if (tier) {
      if (!profile)
        fail(
          'IMAGE_MODEL_SIZE_UNKNOWN',
          '无法从当前模型 ID 确认尺寸档位，请填写明确像素（例如 1440x2560），并核对该接入点实际模型限制'
        );
      if (!profile.tiers.includes(size))
        fail(
          'IMAGE_SIZE_UNSUPPORTED',
          `当前模型支持 ${profile.tiers.join('、')}，不支持 ${size}；未提交生成`
        );
      if (ratio === 'adaptive') return size;
      size = sizing.dimensions[size]?.[ratio];
      if (!size) fail('IMAGE_SIZE_UNSUPPORTED', '该档位没有所选比例的尺寸预设，请填写明确像素');
    }
  } else if (provider.protocol === 'openai-image') {
    if (tier)
      fail(
        'IMAGE_SIZE_UNSUPPORTED',
        '该图片接口需要明确像素或 auto（例如 1024x1536），不能用 2K 等档位代替；请按所选模型支持的尺寸填写'
      );
    if (size === 'auto') {
      if (ratio !== 'adaptive')
        fail(
          'IMAGE_SIZE_ASPECT_MISMATCH',
          'auto 无法保证固定比例，请填写相应像素尺寸，或将比例改为自适应'
        );
      return size;
    }
  } else return size;
  const match = typeof size === 'string' && size.match(/^([1-9]\d{2,4})x([1-9]\d{2,4})$/);
  if (!match) fail('INVALID_SIZE', '图片尺寸应为模型支持的档位、auto 或宽x高（例如 1440x2560）');
  const width = Number(match[1]),
    height = Number(match[2]),
    pixels = width * height;
  if (ratio !== 'adaptive') {
    const parts = ratio.split(':').map(Number);
    if (parts.length !== 2 || !parts.every((x) => x > 0) || width * parts[1] !== height * parts[0])
      fail(
        'IMAGE_SIZE_ASPECT_MISMATCH',
        `像素尺寸 ${size} 与要求的 ${ratio} 比例不一致，请修正尺寸或改为自适应；未提交生成`
      );
  }
  if (provider.protocol === 'ark-image') {
    if (width / height < 1 / 16 || width / height > 16)
      fail('IMAGE_SIZE_UNSUPPORTED', '火山图片宽高比须在 1:16 至 16:1 之间');
    if (profile && (pixels < profile.minPixels || pixels > profile.maxPixels))
      fail(
        'IMAGE_SIZE_UNSUPPORTED',
        `当前模型的总像素须为 ${profile.minPixels}～${profile.maxPixels}，${size} 不在范围内；未提交生成`
      );
  }
  // Custom relays may implement a different size contract; only the official
  // provider is constrained by known OpenAI model families.
  if (provider.vendorId === 'openai-image') {
    if (/^gpt-image-1(?:\.5)?(?:-|$)/i.test(provider.model) && !sizing.nativeSizes.includes(size))
      fail(
        'IMAGE_SIZE_UNSUPPORTED',
        '当前 GPT Image 型号支持 1024x1024、1024x1536、1536x1024 或 auto，请选择其原生尺寸'
      );
    if (
      /^gpt-image-2(?:\.5)?(?:-|$)/i.test(provider.model) &&
      (width % 16 ||
        height % 16 ||
        width / height < 1 / 3 ||
        width / height > 3 ||
        pixels > 3840 * 2160 ||
        width > 3840 ||
        height > 3840)
    )
      fail(
        'IMAGE_SIZE_UNSUPPORTED',
        '当前 GPT Image 型号要求边长为 16 的倍数、比例在 1:3 至 3:1，且尺寸不超过模型的 4K 像素与边长范围'
      );
  }
  return size;
}
function normalizeBase(value) {
  let u;
  try {
    u = new URL(str(value, 'API 地址'));
  } catch {
    fail('INVALID_BASE_URL', 'API 地址格式无效');
  }
  if (
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !['https:', 'http:'].includes(u.protocol) ||
    (u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
  )
    fail(
      'INVALID_BASE_URL',
      'API 地址须为 HTTPS，且不能含账号、密钥或查询参数；本机服务可以用 HTTP'
    );
  u.pathname = u.pathname
    .replace(/\/(images\/generations|contents\/generations\/tasks|models|videos)\/?$/, '')
    .replace(/\/$/, '');
  return u.toString().replace(/\/$/, '');
}
function publicUrl(value, allowLocal = false) {
  let u;
  try {
    u = new URL(value);
  } catch {
    fail('INVALID_MEDIA_URL', '媒体下载地址无效');
  }
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    u.username ||
    u.password ||
    u.hash ||
    (!allowLocal &&
      (u.protocol !== 'https:' ||
        (net.isIP(h) && !isPublicAddress(h)) ||
        h === 'localhost' ||
        h.endsWith('.localhost') ||
        h.endsWith('.local') ||
        h.endsWith('.internal'))) ||
    (allowLocal && !['https:', 'http:'].includes(u.protocol))
  )
    fail('INVALID_MEDIA_URL', '媒体地址必须是公开 HTTPS 地址，不能指向本机或内网');
  return u.toString();
}
function mediaExt(bytes, kind) {
  if (kind === 'image') {
    if (
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      return '.png';
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return '.jpg';
    if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP')
      return '.webp';
  } else if (bytes.length > 12 && bytes.subarray(4, 8).toString() === 'ftyp') return '.mp4';
  fail(
    'INVALID_MEDIA_CONTENT',
    kind === 'image'
      ? '返回内容不是支持的 PNG、JPEG 或 WebP 图片'
      : '返回内容不是 MP4 视频，未将错误页作为成片保存'
  );
}

class GenerationService {
  constructor({
    dataDir,
    creditModels,
    providerDataDir = dataDir,
    store,
    encryptSecret,
    decryptSecret,
    fetchImpl = globalThis.fetch,
    lookupImpl = dns.lookup,
    downloadRequestImpl,
    requestTimeoutMs = 120000,
    pollIntervalMs = 3000,
    maxPolls = 1200,
    allowLocalDownloads = false,
    autoResume = true,
    onTaskUpdate,
    getCliActor,
    getCurrentCliActor,
    providerAccess,
    legacyProviderOwner = () => '',
    ffprobePath = 'ffprobe',
    probeImpl,
    videoConcurrency = 3,
    downloadIdleTimeoutMs = requestTimeoutMs,
    downloadTotalTimeoutMs = 30 * 60 * 1000
  } = {}) {
    this.dir = path.join(dataDir, 'generation');
    this.providerDir = path.join(providerDataDir, 'generation');
    fs.mkdirSync(this.dir, { recursive: true });
    this.filesDir = path.join(this.dir, 'outputs');
    fs.mkdirSync(this.filesDir, { recursive: true });
    this.store = store;
    this.creditModels = creditModels;
    this.encrypt = encryptSecret;
    this.decrypt = decryptSecret;
    this.fetch = fetchImpl;
    this.lookup = lookupImpl;
    // Explicit fetch injection remains a test seam. Production uses the native
    // transport with pinned DNS rather than fetch's independent second lookup.
    this.pinnedDownloads = !!downloadRequestImpl || fetchImpl === globalThis.fetch;
    this.downloadRequest = downloadRequestImpl;
    this.ffprobePath = ffprobePath;
    this.probeMedia = probeImpl || ((file, options) => require('./media.cjs').probe(file, options));
    this.videoConcurrency = Math.max(
      1,
      Math.min(5, Number.isInteger(videoConcurrency) ? videoConcurrency : 3)
    );
    this.activeVideo = new Set();
    this.downloadIdleTimeout = Math.max(1, downloadIdleTimeoutMs);
    this.downloadTotalTimeout = Math.max(this.downloadIdleTimeout, downloadTotalTimeoutMs);
    this.timeout = requestTimeoutMs;
    this.pollInterval = pollIntervalMs;
    this.maxPolls = maxPolls;
    this.allowLocalDownloads = allowLocalDownloads;
    this.onTaskUpdate = onTaskUpdate;
    this.getCliActor = getCliActor;
    this.getCurrentCliActor = getCurrentCliActor;
    this.cliRequests = new Set();
    this.cliProbes = new Map();
    this.legacyProviderOwner = legacyProviderOwner;
    this.providerProfile = new ProviderProfileStorage({
      dir: this.providerDir,
      empty: () => ({ defaults: { image: '', video: '' }, items: [] }),
      access: providerAccess,
      legacy: (read, key) => this.readLegacyProviders(read, key),
      dataError: 'GENERATION_DATA_ERROR'
    });
    this.tasks = this.read('tasks.json', { items: [] });
    this.delegatedVideoGrants = new WeakMap();
    this.workers = new Map();
    this.commitQueues = new Map();
    this.externalCompletions = new Map();
    this.controllers = new Map();
    this.stopped = false;
    let changed = false;
    for (const t of this.tasks.items) {
      if (!managedTask(t)) continue;
      if (t.status === 'submitting' && !t.remoteId) {
        t.status = 'submission_unknown';
        t.error = '上次提交后未取得可靠回执，可能已计费；请先在渠道核对，软件不会重复下单。';
        changed = true;
      }
      if (t.status === 'submitting' && t.canvasQuote && t.remoteId) {
        t.status = 'interrupted';
        t.message = '即梦提交中断。可查询原任务编号，软件不会重复提交。';
        changed = true;
      }
      if (t.status === 'queued') {
        t.status = 'interrupted';
        t.error =
          t.kind === 'video'
            ? '程序关闭时尚未提交，可继续原视频任务；不会重建已经提交的任务。'
            : '程序关闭时尚未提交。确认后可用新的请求编号重新开始。';
        changed = true;
      }
      if (
        t.status === 'downloading' &&
        !t.remoteId &&
        !t.outputUrls?.length &&
        !(t.outputFiles?.length && t.outputFiles.length === t.outputCount)
      ) {
        t.status = 'interrupted';
        t.error =
          '上次生成已提交，但本地只保存了部分或尚未保存产物，渠道也未提供可恢复的地址；请核对渠道记录，软件不会重新下单。';
        changed = true;
      }
    }
    if (changed) this.persistTasks();
    if (autoResume && !providerAccess)
      queueMicrotask(() => {
        if (!this.stopped)
          for (const t of this.tasks.items)
            if (
              managedTask(t) &&
              (!this.getCliActor || !this.isPrivateCliTask(t)) &&
              ['processing', 'downloading'].includes(t.status) &&
              (t.remoteId || t.outputFiles?.length || t.outputUrls?.length)
            )
              this.launch(t, true);
      });
  }
  read(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      fail('GENERATION_DATA_ERROR', '媒体任务或模型配置文件损坏；已保留原文件，拒绝静默清空');
    }
  }
  write(name, value) {
    if (name === 'providers.json') return this.providerProfile.write(value);
    const file = path.join(this.dir, name),
      tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  }
  get providers() { return this.providerProfile.state().value; }
  set providers(value) { this.providerProfile.state().value = value; }
  get providerSync() { return this.providerProfile.state().sync; }
  readLegacyProviders(read, key) {
    const shared = read();
    if (shared === undefined) return undefined;
    const items = shared.items.filter((provider) => cliChannels.isCliProtocol(provider.protocol)
      ? provider.cliOwner === key
      : key === this.legacyProviderOwner());
    if (!items.length) return undefined;
    const defaults = Object.fromEntries(['image', 'video'].map((kind) => [
      kind,
      items.some((provider) => provider.id === shared.defaults[kind]) ? shared.defaults[kind] : ''
    ]));
    return { items, defaults, cliDefaults: { [key]: shared.cliDefaults?.[key] || {} } };
  }
  reloadProviders({ forMutation = false } = {}) {
    const scope = this.providerProfile.state();
    if (forMutation) this.providerProfile.assertActive();
    const next = this.providerProfile.read();
    if (next === undefined) {
      if (!scope.seen && !this.providers.items.length) {
        scope.sync = {
          source: 'current_profile_file',
          filePresent: false,
          providerCount: 0,
          activeProviderChanges: 0
        };
        return;
      }
      fail(
        'GENERATION_DATA_ERROR',
        '无法重新读取本资料目录的媒体模型配置，已保留当前记录；不会当作空配置或覆盖文件。'
      );
    }
    if (
      !next ||
      typeof next !== 'object' ||
      Array.isArray(next) ||
      !Array.isArray(next.items) ||
      !next.defaults ||
      typeof next.defaults !== 'object' ||
      Array.isArray(next.defaults) ||
      ['image', 'video'].some((kind) => typeof next.defaults[kind] !== 'string') ||
      next.items.some(
        (p) =>
          !p ||
          typeof p !== 'object' ||
          Array.isArray(p) ||
          typeof p.id !== 'string' ||
          !p.id ||
          !['image', 'video'].includes(p.kind)
      ) ||
      new Set(next.items.map((p) => p.id)).size !== next.items.length ||
      ['image', 'video'].some(
        (kind) =>
          next.defaults[kind] &&
          !creditCatalog.creditModel(next.defaults[kind], kind) &&
          !next.items.some((p) => p.id === next.defaults[kind] && p.kind === kind)
      )
    )
      fail('GENERATION_DATA_ERROR', '本资料目录的媒体模型配置结构无效，未清空或覆盖。');
    const before = new Map((this.providers.items || []).map((p) => [p.id, p])),
      pending = new Set(),
      diskProviderCount = next.items.length;
    for (const p of this.providers.items || [])
      if (
        this.tasks.items.some(
          (t) => managedTask(t) && t.providerId === p.id && BUSY.has(t.status)
        ) &&
        !next.items.some((n) => n.id === p.id && JSON.stringify(n) === JSON.stringify(p))
      )
        pending.add(p.id);
    if (forMutation && pending.size)
      fail(
        'PROVIDER_BUSY',
        '磁盘上的媒体模型配置在任务期间发生变化，原任务保持原配置；请等任务完成再修改，未用旧缓存覆盖配置。'
      );
    next.items = next.items.map((p) => {
      const old = before.get(p.id);
      return old && (pending.has(p.id) || JSON.stringify(old) === JSON.stringify(p)) ? old : p;
    });
    for (const id of pending)
      if (!next.items.some((p) => p.id === id)) next.items.push(before.get(id));
    this.providers = next;
    scope.seen = true;
    scope.sync = {
      source: 'current_profile_file',
      filePresent: true,
      providerCount: next.items.length,
      diskProviderCount,
      activeProviderChanges: pending.size,
      activeRequestsPreserved: true
    };
  }
  persistTasks() {
    this.write('tasks.json', this.tasks);
    this.lastTasksPersist = Date.now();
    this.pendingProgress = false;
  }
  update(t, patch) {
    const progressKeys = new Set([
        'progress',
        'message',
        'providerStatus',
        'lastPolledAt',
        'lastPollError'
      ]),
      durable = Object.entries(patch).some(
        ([key, value]) => !progressKeys.has(key) && JSON.stringify(t[key]) !== JSON.stringify(value)
      );
    Object.assign(t, patch, { updatedAt: now() });
    this.pendingProgress = true;
    if (durable || !this.lastTasksPersist || Date.now() - this.lastTasksPersist >= 1000)
      this.persistTasks();
    try {
      this.onTaskUpdate?.(this.publicTask(t));
    } catch {}
    return this.publicTask(t);
  }
  publicTask(t) {
    const {
      outputFiles,
      outputUrls,
      requestHash,
      providerSnapshot,
      providerAccount,
      cliOwner,
      canvasQuote,
      canvasApprovedCredits,
      delegatedVideoPrincipal,
      canvasApprovedOnDesktop,
      initialNodeRefId,
      initialNodeInstanceId,
      ...safe
    } = t;
    return copy({
      ...safe,
      ...(t.status === 'awaiting_credit_approval' && canvasQuote
        ? { canvasQuote: { value: canvasQuote.value, draftVersion: canvasQuote.draftVersion } }
        : {}),
      canRetryPersistence: !!t.persistenceError,
      canResume: !!(
        !t.persistenceError &&
        ((creditCatalog.creditModel(t.providerId) && t.status === 'submission_unknown') ||
          ((t.remoteId || outputUrls?.length || outputFiles?.length) &&
          ['processing', 'failed', 'interrupted'].includes(t.status)) ||
          (t.kind === 'video' &&
            t.source === 'provider' &&
            ['interrupted', 'failed'].includes(t.status) &&
            t.submissionAttempts === 0 &&
            !t.remoteId))
      )
    });
  }
  task(id, projectId) {
    const t = this.tasks.items.find((t) => t.id === id);
    if (!t || !managedTask(t) || !this.ownsCliTask(t) || (projectId && t.projectId !== projectId))
      fail('GENERATION_NOT_FOUND', '当前作品没有这个生成任务');
    return t;
  }
  publicProvider(p) {
    const { secret, cliOwner, cliTokenFingerprint, ...safe } = p;
    const videoCapabilities = this.videoCapabilities(p);
    return {
      ...copy(safe),
      apiKeyConfigured: !!secret,
      ...(videoCapabilities ? { videoCapabilities: copy(videoCapabilities) } : {}),
      isDefault: this.mediaDefaults()[p.kind] === p.id
    };
  }
  videoCapabilities(provider) {
    const card = creditCatalog.creditModel(provider.id, 'video');
    if (card) return creditCatalog.videoCapabilities(card);
    return videoApi.capabilities(provider) || mediaCliProfiles.videoCapabilities(provider);
  }
  cliOwner() {
    const actor = this.getCliActor?.();
    const current = this.getCurrentCliActor?.();
    if (!actor?.id || actor.id !== current?.id || actor.epoch !== current.epoch) return '';
    return crypto.createHash('sha256').update(actor.id).digest('hex');
  }
  requireCliOwner(preset) {
    if (!this.getCliActor) return '';
    if (!mediaCliProfiles.profileFor(preset.cliChannelId, preset.kind))
      fail(
        'CLI_ACCOUNT_SCOPE_UNAVAILABLE',
        '该渠道暂未支持独立账号验证，请使用服务商的 API 接入。'
      );
    const owner = this.cliOwner();
    if (!owner) fail('LOGIN_REQUIRED', '请先登录当前 REIGNIX 账号，再配置本机 CLI。');
    return owner;
  }
  cliEnvironment(provider, secret = '', owner = this.cliOwner()) {
    if (!this.getCliActor) return {};
    return mediaCliProfiles.environmentFor(
      this.providerDir,
      owner,
      provider.cliChannelId,
      secret,
      provider.cliApiBase
    );
  }
  cliBase(preset, args, old, optional = false) {
    if (preset.cliChannelId !== 'bailian' || preset.kind !== 'video' || !this.getCliActor)
      return '';
    if (optional && !args.cliApiBase && !old?.cliApiBase) return '';
    const base = normalizeBase(args.cliApiBase || old?.cliApiBase || '');
    videoApi.validateBase(
      PRESETS.find((item) => item.id === 'bailian-video'),
      base
    );
    return base;
  }
  visibleProvider(p) {
    return (
      managedProvider(p) &&
      (!this.getCliActor ||
        !cliChannels.isCliProtocol(p.protocol) ||
        (mediaCliProfiles.profileFor(p.cliChannelId, p.kind) &&
          !!p.cliOwner &&
          p.cliOwner === this.cliOwner()))
    );
  }
  isPrivateCliTask(t) {
    return !!t.cliOwner || cliChannels.isCliProtocol(t.providerSnapshot?.protocol);
  }
  ownsCliTask(t) {
    if (this.providerProfile.access && t.source === 'provider' && !this.isPrivateCliTask(t)) {
      const key = this.providerProfile.identity().key;
      if (!key || key !== (t.providerAccount || this.legacyProviderOwner())) return false;
    }
    return (
      !this.getCliActor ||
      !this.isPrivateCliTask(t) ||
      (!!t.cliOwner && this.cliOwner() === t.cliOwner)
    );
  }
  assertProviderTaskAccount(t) {
    if (!this.providerProfile.access || t.source !== 'provider') return;
    this.providerProfile.assertActive();
    if (!this.ownsCliTask(t)) fail('SESSION_CHANGED', '原任务属于另一个模型账号，请切回后继续。');
  }
  mediaDefaults() {
    const globalDefaults = this.providers.defaults;
    if (!this.getCliActor) return globalDefaults;
    const ownerDefaults = this.providers.cliDefaults?.[this.cliOwner()];
    return Object.fromEntries(
      ['image', 'video'].map((kind) => {
        const candidates = this.providers.items.filter(
          (p) => p.kind === kind && this.visibleProvider(p)
        );
        const preferred = [ownerDefaults?.[kind], globalDefaults[kind]].find((id) =>
          candidates.some((p) => p.id === id) || creditCatalog.creditModel(id, kind)
        );
        return [kind, preferred || ''];
      })
    );
  }
  accounts() {
    return groupProviderAccounts(
      this.providers.items.filter((p) => this.visibleProvider(p)),
      {
        readSecret: (p) => this.secret(p),
        publicProvider: (p) => this.publicProvider(p)
      }
    );
  }
  listProviders() {
    this.reloadProviders();
    const canConfigure = this.creditModels?.canUsePersonal() !== false;
    const personal = canConfigure ? this.providers.items : [];
    const providers = [...personal, ...(this.creditModels?.choices('image') || []),
      ...(this.creditModels?.choices('video') || [])].filter((p) => this.visibleProvider(p));
    return {
      providers: providers.map((p) => this.publicProvider(p)),
      reusableVideo: personal
        .filter((p) => this.canEnableLegacyVideo(p))
        .sort((a, b) => Number(b.model === 'viduq2-turbo') - Number(a.model === 'viduq2-turbo'))
        .map(({ id, name, model }) => ({ id, name, model })),
      accounts: canConfigure ? this.accounts() : [],
      defaults: Object.fromEntries(
        Object.entries(this.mediaDefaults()).map(([kind, id]) => [
          kind,
          providers.some((p) => p.kind === kind && p.id === id) ? id : ''
        ])
      ),
      secureStorageAvailable: !!(this.encrypt && this.decrypt),
      configurationSync: copy(this.providerSync)
    };
  }
  canEnableLegacyVideo(provider) {
    return (
      provider?.kind === 'video' &&
      !managedProvider(provider) &&
      provider.vendorId === 'vidu-video' &&
      ['viduq2-turbo', 'viduq2-pro'].includes(provider.model) &&
      /^https:\/\/api\.vidu\.(?:cn|com)\/?$/.test(provider.baseUrl || '') &&
      typeof provider.secret === 'string' &&
      !!provider.secret
    );
  }
  enableLegacyVideo({ id }) {
    this.reloadProviders({ forMutation: true });
    const old = this.providers.items.find((p) => p.id === id);
    if (old?.kind === 'video' && managedProvider(old)) return this.publicProvider(old);
    if (!this.canEnableLegacyVideo(old))
      fail('MEDIA_PROVIDER_REQUIRED', '未找到可启用的已保存 Vidu 图生视频连接。');
    this.secret(old);
    const provider = {
      ...old,
      protocol: 'vidu-video',
      videoWorkflow: 'screenplay-v1',
      updatedAt: now()
    };
    const config = {
      ...this.providers,
      items: this.providers.items.map((p) => (p.id === id ? provider : p)),
      defaults: { ...this.providers.defaults, video: provider.id }
    };
    this.write('providers.json', config);
    this.providers = config;
    return this.publicProvider(provider);
  }
  saveAccount(args) {
    this.reloadProviders({ forMutation: true });
    if (args.reuseProviderId && !args.apiKey?.trim()) {
      const preset = PRESETS.find((item) => item.id === args.vendorId);
      args = { ...args, apiKey: this.viduCliReuse(preset, args.reuseProviderId) };
    }
    let account = args.id ? this.accounts().find((a) => a.profileIds.includes(args.id)) : null;
    if (args.id && !account) fail('MEDIA_PROVIDER_REQUIRED', '服务商连接不存在，请刷新设置。');
    const requestedPreset = PRESETS.find((p) => p.id === args.vendorId);
    if (!account && requestedPreset?.credentialType === 'cli')
      account = this.accounts().find((a) => a.vendorId === requestedPreset.id);
    if (!args.id && args.apiKey?.trim()) {
      const preset = PRESETS.find((p) => p.id === args.vendorId),
        baseUrl = preset?.cliChannelId
          ? 'cli://' + preset.cliChannelId
          : normalizeBase(args.baseUrl || preset?.baseUrl || '');
      let template = args.workflowTemplate;
      if (typeof template === 'string' && template.trim()) {
        try {
          template = JSON.parse(template);
        } catch {
          fail('INVALID_WORKFLOW', '工作流请求模板不是有效 JSON');
        }
      }
      account = this.accounts().find(
        (a) =>
          a.vendorId === args.vendorId &&
          a.baseUrl === baseUrl &&
          a.primary.workflowId === (args.workflowId || '') &&
          (template === undefined ||
            JSON.stringify(a.primary.workflowTemplate || null) ===
              JSON.stringify(template || null)) &&
          (() => {
            try {
              return this.secret(this.provider(a.id)) === args.apiKey.trim();
            } catch {
              return false;
            }
          })()
      );
    }
    if (account && args.vendorId && args.vendorId !== account.vendorId)
      fail('ACCOUNT_VENDOR_CHANGED', '更换服务商请添加独立连接，旧型号绑定仍保留。');
    const ids = account?.profileIds || [];
    if (this.tasks.items.some((t) => ids.includes(t.providerId) && BUSY.has(t.status)))
      fail('PROVIDER_BUSY', '这套连接仍有生成任务运行，请等待完成后修改。');
    const availableModels =
      args.availableModels === undefined
        ? account?.models || []
        : normalizeAccountModels(args.availableModels);
    const snapshot = copy(this.providers),
      write = this.write;
    // Reuse the established validator without a partial series of disk writes.
    this.write = (name, value) => {
      if (name !== 'providers.json') write.call(this, name, value);
    };
    try {
      const selectedModel = args.model ?? account?.primary.model;
      const selectedOld = account?.profiles.find((p) => p.model === selectedModel);
      let saveArgs = {
        ...args,
        id: selectedOld?.id,
        model: selectedModel,
        isDefault: args.isDefault || !!(account && ids.includes(this.mediaDefaults()[account.kind]))
      };
      if (account && !selectedOld) {
        if (args.baseUrl && normalizeBase(args.baseUrl) !== account.baseUrl && !args.apiKey?.trim())
          fail(
            'PROVIDER_KEY_REQUIRED_FOR_URL_CHANGE',
            '更换接口地址后，请重新填写该服务商的 API Key。'
          );
        saveArgs = {
          ...account.primary,
          ...saveArgs,
          id: undefined,
          vendorId: account.vendorId,
          baseUrl: args.baseUrl || account.baseUrl,
          apiKey: args.apiKey?.trim() || this.secret(this.provider(account.id)),
          isDefault: args.isDefault || ids.includes(this.mediaDefaults()[account.kind])
        };
      }
      const saved = this.saveProvider(saveArgs);
      const primary = this.providers.items.find((p) => p.id === saved.id);
      const accountName = str(
        args.accountName ||
          args.name ||
          account?.name ||
          PRESETS.find((p) => p.id === primary.vendorId)?.name,
        '连接名称',
        200
      );
      for (const p of this.providers.items.filter(
        (p) => p.id === primary.id || ids.includes(p.id)
      )) {
        // Keep each old model/profile ID so saved nodes and remote task polling
        // continue using the exact model they originally selected.
        if (p.id !== primary.id)
          Object.assign(p, {
            vendorId: primary.vendorId,
            protocol: primary.protocol,
            baseUrl: primary.baseUrl,
            secret: primary.secret,
            ...(primary.cliOwner ? { cliTokenFingerprint: primary.cliTokenFingerprint } : {}),
            updatedAt: primary.updatedAt
          });
        p.accountName = accountName;
        p.availableModels = availableModels;
        p.accountPrimaryId = primary.id;
      }
      this.write = write;
      write.call(this, 'providers.json', this.providers);
      return this.accounts().find((a) => a.profileIds.includes(primary.id));
    } catch (error) {
      this.write = write;
      this.providers = snapshot;
      throw error;
    }
  }
  removeAccount(args) {
    this.reloadProviders({ forMutation: true });
    const account = this.accounts().find((a) => a.profileIds.includes(args.id));
    if (!account) fail('MEDIA_PROVIDER_REQUIRED', '服务商连接不存在。');
    if (
      this.tasks.items.some((t) => account.profileIds.includes(t.providerId) && BUSY.has(t.status))
    )
      fail('PROVIDER_BUSY', '这套连接仍有任务运行，请等待完成后删除。');
    const snapshot = copy(this.providers);
    this.providers.items = this.providers.items.filter((p) => !account.profileIds.includes(p.id));
    for (const kind of ['image', 'video'])
      if (account.profileIds.includes(this.providers.defaults[kind]))
        this.providers.defaults[kind] = this.providers.items.find((p) => p.kind === kind)?.id || '';
    try {
      this.write('providers.json', this.providers);
    } catch (e) {
      this.providers = snapshot;
      throw e;
    }
    return { removed: account.profileIds };
  }
  provider(id, kind) {
    const selected = id || this.mediaDefaults()[kind];
    const card = creditCatalog.creditModel(selected, kind);
    if (card && this.creditModels && card.kind !== 'text') return this.creditModels.requireChoice(selected, card.kind);
    const p = this.providers.items.find((p) => p.id === selected);
    if (!p || !this.visibleProvider(p))
      fail('MEDIA_PROVIDER_REQUIRED', '请先在设置中配置该类别的模型 API');
    if (this.creditModels?.canUsePersonal() === false)
      fail('MEMBERSHIP_REQUIRED', '使用自配图片或视频模型需要有效软件权益。');
    if (kind && p.kind !== kind) fail('PROVIDER_KIND_MISMATCH', '所选模型类别与生成任务不兼容');
    return p;
  }
  taskProvider(providerId, kind, model) {
    const base = this.provider(providerId, kind);
    if (model === undefined || model === '') return base;
    if (base.creditModel && model !== base.model)
      fail('INVALID_MEDIA_MODEL', '请直接选择对应的月卡型号和规格。');
    if (
      typeof model !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_./:-]{0,299}$/.test(model) ||
      model.includes('..') ||
      /:\/\//.test(model)
    )
      fail(
        'INVALID_MEDIA_MODEL',
        '模型 ID 只能填写当前服务商支持的型号，不能包含地址、空白或控制字符。'
      );
    if (base.vendorId === 'openai-image' && /^(?:dall-e-[23]|gpt-image-1(?:-mini)?)$/i.test(model))
      fail('MODEL_RETIRED', '该官方图片型号已停用，请选择当前账户开放的图片模型。');
    if (videoApi.supportsProtocol(base.protocol)) videoApi.findModel({ ...base, model });
    return { ...base, model };
  }
  secret(p) {
    this.providerProfile.assertActive();
    if (this.getCliActor && cliChannels.isCliProtocol(p.protocol) && !this.visibleProvider(p))
      fail('CLI_ACCOUNT_SCOPE', '此命令行连接属于其他账号或尚未独立验证。');
    if (!p.secret && PRESETS.find((v) => v.id === p.vendorId)?.keyOptional) return '';
    if (!this.decrypt || !p.secret)
      fail('SECRET_STORAGE_UNAVAILABLE', '模型凭据未配置或当前系统无法解密，请在设置中重新填写');
    try {
      return this.decrypt(p.secret);
    } catch {
      fail('SECRET_DECRYPT_FAILED', '模型凭据无法解密，请在本机重新填写 API Key');
    }
  }
  safeError(e, extra = '') {
    let message = String(e?.message || '生成失败');
    for (const p of this.providers.items) {
      if (!['image', 'video'].includes(p.kind)) continue;
      try {
        const s = this.secret(p);
        if (s) {
          const secrets = [s];
          if (p.protocol === 'kling-video') {
            try {
              const c = JSON.parse(s);
              secrets.push(c.accessKey, c.secretKey);
            } catch {
              secrets.push(...s.split('|'));
            }
          }
          for (const value of secrets)
            if (value) message = message.split(value).join('[密钥已隐藏]');
        }
      } catch {}
    }
    if (extra) message = message.split(extra).join('[密钥已隐藏]');
    return message
      .replace(/\b(sk-|ark-)[A-Za-z0-9_-]{10,}/gi, '[密钥已隐藏]')
      .replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
      .replace(/https?:\/\/\S+/gi, '[接口地址已隐藏]')
      .slice(0, 1500);
  }
  saveProvider(args) {
    const card = creditCatalog.creditModel(args.id, args.kind);
    if (card && card.kind !== 'text') {
      if (!this.creditModels || !args.isDefault) fail('INVALID_MEDIA_MODEL', '月卡型号由积分目录提供。');
      this.reloadProviders({ forMutation: true });
      const profile = this.creditModels.requireChoice(args.id, card.kind);
      const owner = this.cliOwner();
      const config = { ...this.providers, defaults: { ...this.providers.defaults, [card.kind]: profile.id },
        cliDefaults: { ...this.providers.cliDefaults, [owner]: { ...this.providers.cliDefaults?.[owner], [card.kind]: '' } } };
      this.write('providers.json', config);
      this.providers = config;
      return this.publicProvider(profile);
    }
    this.reloadProviders({ forMutation: true });
    const old = args.id ? this.provider(args.id) : null;
    if (old && this.tasks.items.some((t) => t.providerId === old.id && BUSY.has(t.status)))
      fail('PROVIDER_BUSY', '该模型仍有任务运行，完成后再修改配置');
    const vendorId = args.vendorId || old?.vendorId,
      preset = PRESETS.find((p) => p.id === vendorId);
    if (!preset) fail('UNKNOWN_MEDIA_PROVIDER', '请选择已支持的图片或视频提供商');
    if (preset.authOnly)
      fail('CLI_CANVAS_ONLY', '此渠道已接入画布账号授权。视频任务请在官方画布操作。');
    const kind = args.kind || old?.kind || preset.kind;
    if (kind !== preset.kind) fail('PROVIDER_KIND_MISMATCH', '提供商与模型类别不一致');
    const baseUrl = preset.cliChannelId
      ? 'cli://' + preset.cliChannelId
      : normalizeBase(args.baseUrl || old?.baseUrl || preset.baseUrl);
    if (preset.documentedVideoApi) videoApi.validateBase(preset, baseUrl);
    const key = args.apiKey?.trim();
    const cliOwner = preset.cliChannelId ? this.requireCliOwner(preset) : '';
    const cliProfile = cliOwner && mediaCliProfiles.profileFor(preset.cliChannelId, kind);
    const cliApiBase = this.cliBase(preset, args, old);
    if (old?.cliApiBase && old.cliApiBase !== cliApiBase && !key)
      fail('API_KEY_REQUIRED', '更换百炼工作空间后，请填写该工作空间的 API Key。');
    if (key && cliProfile && !cliProfile.key)
      fail('INVALID_API_KEY', '此 CLI 请使用官方页面登录。');
    const cliTokenFingerprint =
      cliOwner && key ? crypto.createHash('sha256').update(key).digest('hex') : '';
    if (
      cliTokenFingerprint &&
      this.providers.items.some(
        (p) =>
          p.cliOwner && p.cliOwner !== cliOwner && p.cliTokenFingerprint === cliTokenFingerprint
      )
    )
      fail('CLI_ACCOUNT_ALREADY_BOUND', '该凭据已绑定另一位本机用户，请使用自己的凭据。');
    if (cliProfile?.key && !key && !old?.secret)
      fail('CLI_AUTH_REQUIRED', '请填写当前账号自己的 CLI 凭据。');
    const changed = old && (baseUrl !== old.baseUrl || vendorId !== old.vendorId);
    if (
      preset.localOnly &&
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname)
    )
      fail('LOCAL_PROVIDER_REQUIRED', '该预设只连接本机服务，远程部署请使用明确的自定义渠道');
    if (changed && !key && !preset.keyOptional)
      fail(
        'PROVIDER_KEY_REQUIRED_FOR_URL_CHANGE',
        '更换提供商或地址后，请重新填写该提供商的 API Key；旧密钥不会转发'
      );
    if (!key && !old?.secret && !preset.keyOptional) fail('API_KEY_REQUIRED', '请填写 API Key');
    if (key && (!this.encrypt || !this.decrypt))
      fail('SECRET_STORAGE_UNAVAILABLE', '系统安全凭据存储不可用，未保存明文密钥');
    if (key && key.length > 5000) fail('INVALID_API_KEY', 'API Key 长度无效');
    const model = str(
      args.model ?? old?.model ?? '',
      '模型 ID',
      300,
      !preset.needsWorkflow && !preset.cliChannelId
    );
    if (preset.requiresTaskQuote && !preset.models.some((item) => item.id === model))
      fail('INVALID_MEDIA_MODEL', '请选择设置中已接入的即梦画布型号。');
    if (preset.documentedVideoApi) videoApi.findModel({ protocol: preset.protocol, model });
    if (cliOwner && kind === 'video')
      mediaCliProfiles.videoCapabilities({
        kind,
        cliOwner,
        cliChannelId: preset.cliChannelId,
        model
      });
    if (vendorId === 'openai-image' && /^(?:dall-e-[23]|gpt-image-1(?:-mini)?)$/i.test(model))
      fail(
        'MODEL_RETIRED',
        '该官方图片型号已停用，请选择当前账户开放的图片模型；旧渠道别名请使用其独立预设'
      );
    let workflowId = str(args.workflowId ?? old?.workflowId ?? '', '工作流 ID', 200, false),
      workflowTemplate = args.workflowTemplate ?? old?.workflowTemplate ?? null;
    if (workflowId && !/^[A-Za-z0-9_.-]+$/.test(workflowId))
      fail('INVALID_WORKFLOW', '工作流 ID 只能含字母、数字、点、下划线或短横线');
    if (preset.protocol === 'autodl' && !workflowId) workflowId = preset.workflows[0].id;
    if (
      preset.protocol === 'autodl' &&
      (!workflowTemplate ||
        (old && workflowId !== old.workflowId && args.workflowTemplate === undefined))
    )
      workflowTemplate = copy(preset.workflows.find((w) => w.id === workflowId)?.template || null);
    if (typeof workflowTemplate === 'string' && workflowTemplate.trim()) {
      try {
        workflowTemplate = JSON.parse(workflowTemplate);
      } catch {
        fail('INVALID_WORKFLOW', '工作流请求模板不是有效 JSON');
      }
    }
    if (workflowTemplate) {
      object(workflowTemplate, '工作流请求模板');
      if (JSON.stringify(workflowTemplate).length > 64000)
        fail('INVALID_WORKFLOW', '工作流请求模板过大');
      if (/authorization|api.?key|token|secret/i.test(JSON.stringify(workflowTemplate)))
        fail('INVALID_WORKFLOW', '令牌请填入 API Key，不能写进工作流模板');
    }
    const rotatingAccount =
      old &&
      key &&
      !changed &&
      workflowId === old.workflowId &&
      JSON.stringify(workflowTemplate) === JSON.stringify(old.workflowTemplate)
        ? this.accounts().find((a) => a.profileIds.includes(old.id))
        : null;
    if (
      rotatingAccount &&
      this.tasks.items.some(
        (t) => rotatingAccount.profileIds.includes(t.providerId) && BUSY.has(t.status)
      )
    )
      fail('PROVIDER_BUSY', '这套连接仍有生成任务运行，请等待完成后修改密钥。');
    const p = {
      id: old?.id || crypto.randomUUID(),
      kind,
      ...(kind === 'video' ? { videoWorkflow: 'screenplay-v1' } : {}),
      vendorId,
      name: str(args.name || old?.name || preset.name, '配置名称', 200),
      protocol: preset.protocol,
      baseUrl,
      model,
      ...(preset.cliChannelId ? { cliChannelId: preset.cliChannelId } : {}),
      ...(cliApiBase ? { cliApiBase } : {}),
      ...(cliOwner
        ? { cliOwner, cliTokenFingerprint: cliTokenFingerprint || old?.cliTokenFingerprint }
        : {}),
      secret: key ? this.encrypt(key) : changed ? '' : old?.secret || '',
      workflowId,
      workflowTemplate,
      createdAt: old?.createdAt || now(),
      updatedAt: now(),
      ...(old?.accountName ? { accountName: old.accountName } : {}),
      ...(old?.availableModels ? { availableModels: copy(old.availableModels) } : {}),
      ...(old?.accountPrimaryId ? { accountPrimaryId: old.accountPrimaryId } : {})
    };
    const items = this.providers.items.map((x) =>
      x.id === p.id
        ? p
        : rotatingAccount?.profileIds.includes(x.id)
          ? {
              ...x,
              secret: p.secret,
              ...(p.cliOwner ? { cliTokenFingerprint: p.cliTokenFingerprint } : {}),
              updatedAt: p.updatedAt
            }
          : x
    );
    if (!old) items.push(p);
    const defaults = { ...this.providers.defaults };
    const config = { ...this.providers, items, defaults };
    if (cliOwner) {
      if (args.isDefault || !this.mediaDefaults()[kind]) {
        const cliDefaults = this.providers.cliDefaults || {};
        config.cliDefaults = {
          ...cliDefaults,
          [cliOwner]: { ...cliDefaults[cliOwner], [kind]: p.id }
        };
      }
    } else if (
      args.isDefault ||
      (!creditCatalog.creditModel(defaults[kind], kind) && !items.some((item) => item.id === defaults[kind] && managedProvider(item)))
    ) {
      defaults[kind] = p.id;
      const owner = this.cliOwner();
      const cliDefaults = this.providers.cliDefaults;
      if (args.isDefault && cliDefaults?.[owner])
        config.cliDefaults = { ...cliDefaults, [owner]: { ...cliDefaults[owner], [kind]: '' } };
    }
    this.write('providers.json', config);
    this.providers = config;
    return this.publicProvider(p);
  }
  async jsonRequest(p, method, endpoint, body, options = {}) {
    if (videoApi.supportsProtocol(p.protocol))
      videoApi.validateBase(
        PRESETS.find((preset) => preset.protocol === p.protocol),
        p.baseUrl
      );
    const key = this.secret(p),
      controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), this.timeout);
    const request = { actor: this.getCliActor?.(), controller };
    if (this.providerProfile.access) this.cliRequests.add(request);
    const abortRequest = () => controller.abort();
    if (options.signal?.aborted) abortRequest();
    else options.signal?.addEventListener('abort', abortRequest, { once: true });
    timer.unref?.();
    if (options.task) this.controllers.set(options.task.id, controller);
    let sent = false;
    try {
      const authentication =
        p.protocol === 'vidu-video'
          ? { Authorization: `Token ${key}` }
          : channelFor(p) === 'image' && imageChannels.imageHeaders
            ? imageChannels.imageHeaders(p, key)
            : key
              ? { Authorization: p.protocol === 'autodl' ? key : `Bearer ${key}` }
              : {};
      const headers = { ...authentication, Accept: 'application/json', ...(options.headers || {}) };
      if (body !== undefined && !(body instanceof FormData))
        headers['Content-Type'] = 'application/json';
      sent = true;
      if (
        typeof endpoint !== 'string' ||
        !endpoint.startsWith('/') ||
        endpoint.startsWith('//') ||
        /[\r\n#]/.test(endpoint)
      )
        fail('MEDIA_ENDPOINT_INVALID', '渠道接口路径无效');
      const r = await this.fetch(p.baseUrl + endpoint, {
        method,
        headers,
        body:
          body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal
      });
      if (!r.ok) {
        const rejected = [400, 401, 402, 403, 404, 405, 409, 415, 422, 429].includes(r.status);
        const message =
          p.protocol === 'vidu-video' &&
          r.status === 401 &&
          new URL(p.baseUrl).hostname === 'api.vidu.com'
            ? '当前Vidu配置使用国际站（api.vidu.com），国内站Key请改用api.vidu.cn并重新填写凭据。'
            : {
                401: '凭据验证失败，请检查 API Key',
                402: '渠道余额或额度不足',
                403: '没有该模型或工作流的权限',
                404: '模型或接口不存在，请检查地址和模型 ID',
                429: '请求过于频繁或额度已耗尽'
              }[r.status] || `渠道返回 HTTP ${r.status}`;
        throw Object.assign(new Error(message), {
          code: 'MEDIA_HTTP_ERROR',
          status: r.status,
          retryAfterMs: (() => {
            const raw = r.headers?.get?.('retry-after');
            if (!raw) return 0;
            const n = /^\d+(?:\.\d+)?$/.test(raw)
              ? Number(raw) * 1000
              : Date.parse(raw) - Date.now();
            return Number.isFinite(n) ? Math.max(0, Math.min(300000, n)) : 0;
          })(),
          submissionRejected: rejected
        });
      }
      const raw = await r.text();
      this.providerProfile.assertActive();
      if (raw.length > 48 * 1024 * 1024)
        fail('MEDIA_RESPONSE_TOO_LARGE', '渠道响应过大，已停止读取结果');
      let obj;
      try {
        obj = JSON.parse(raw);
      } catch {
        fail('MEDIA_INVALID_RESPONSE', '渠道没有返回有效 JSON');
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj))
        fail('MEDIA_INVALID_RESPONSE', '渠道响应格式无效');
      if (obj.error || (p.protocol === 'autodl' && obj.code && obj.code !== 'Success'))
        throw Object.assign(new Error('渠道拒绝了请求，请检查模型参数、额度或内容限制'), {
          code: 'MEDIA_PROVIDER_ERROR',
          submissionRejected: true
        });
      return obj;
    } catch (e) {
      if (
        e.code?.startsWith('MEDIA_') ||
        e.code?.startsWith('SECRET_') ||
        e.code === 'SESSION_CHANGED' ||
        e.submissionRejected === true
      )
        throw e;
      throw Object.assign(
        new Error(controller.signal.aborted ? '渠道请求超时或已停止' : '渠道网络连接失败'),
        { code: 'MEDIA_NETWORK_ERROR', submissionRejected: !sent }
      );
    } finally {
      this.cliRequests.delete(request);
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abortRequest);
      if (options.task && this.controllers.get(options.task.id) === controller)
        this.controllers.delete(options.task.id);
    }
  }
  async models(args) {
    const id = args.id || args.providerId;
    if (creditCatalog.creditModel(id)) {
      const p = this.provider(id);
      return { models: [{ id: p.model, name: p.name }], modelsSource: 'monthly-card',
        manualRequired: false, validationOnly: true, modelPermissionsVerified: false,
        message: '此型号已列入本账号的月卡。' };
    }
    let p;
    if (!args.vendorId && !args.apiKey && !args.baseUrl)
      p = this.provider(args.id || args.providerId);
    else {
      const old = args.id ? this.provider(args.id) : null,
        preset = PRESETS.find((p) => p.id === (args.vendorId || old?.vendorId));
      if (!preset) fail('UNKNOWN_MEDIA_PROVIDER', '请选择已支持的提供商');
      if (preset.cliChannelId) {
        p = {
          kind: preset.kind,
          vendorId: preset.id,
          protocol: preset.protocol,
          cliChannelId: preset.cliChannelId,
          baseUrl: 'cli://' + preset.cliChannelId,
          model: old?.model || ''
        };
      } else {
        const baseUrl = normalizeBase(args.baseUrl || old?.baseUrl || preset.baseUrl),
          apiKey = args.apiKey?.trim();
        if (
          !apiKey &&
          !preset.keyOptional &&
          (!old || old.baseUrl !== baseUrl || old.vendorId !== preset.id)
        )
          fail('API_KEY_REQUIRED', '请填写该提供商的 API Key 后再读取模型');
        if (apiKey && (!this.encrypt || !this.decrypt))
          fail('SECRET_STORAGE_UNAVAILABLE', '系统安全凭据存储不可用');
        p = {
          kind: preset.kind,
          vendorId: preset.id,
          protocol: preset.protocol,
          baseUrl,
          secret: apiKey
            ? this.encrypt(apiKey)
            : old && old.baseUrl === baseUrl && old.vendorId === preset.id
              ? old.secret || ''
              : ''
        };
      }
    }
    const preset = PRESETS.find((v) => v.id === p.vendorId);
    if (preset?.cliChannelId || cliChannels.isCliProtocol(p.protocol)) {
      const result = await this.probeCliConnection(args);
      const models = result.models || [];
      return {
        models,
        manualRequired: !models.length,
        validationOnly: !result.loggedIn,
        authenticated: result.loggedIn,
        modelsSource: 'local-cli',
        modelPermissionsVerified: false,
        message: models.length
          ? '已通过本机命令行工具读取可用型号；实际生成权限以任务结果为准。'
          : result.message || '未读取到型号，可手动填写命令行工具支持的型号。'
      };
    }
    if (
      p.protocol === 'vidu-image' ||
      (p.protocol === 'vidu-video' &&
        p.vendorId === 'vidu-video' &&
        /^https:\/\/api\.vidu\.(?:cn|com)$/.test(p.baseUrl))
    ) {
      const credits = await this.jsonRequest(p, 'GET', '/ent/v2/credits');
      if (!Array.isArray(credits.remains) && !Array.isArray(credits.remaining_credits))
        fail('VIDU_PROBE_INVALID_RESPONSE', 'Vidu连接检查未返回有效账户结构，不能标为连接成功。');
      return {
        models: copy(preset.models || []),
        manualRequired: false,
        validationOnly: false,
        authenticated: true,
        modelsSource: 'official-docs',
        modelPermissionsVerified: false,
        message:
          'Vidu凭据与账户接口已验证；以下型号来自官方文档，各型号生成权限仍以实际任务为准。本次检查未提交生成。'
      };
    }
    if (preset?.documentedVideoApi) {
      videoApi.validateBase(preset, p.baseUrl);
      return {
        models: copy(preset.models),
        manualRequired: !!preset.modelsManual,
        validationOnly: true,
        modelsSource: 'official-docs',
        modelPermissionsVerified: false,
        message: '已列出官方文档型号。密钥和生成权限以实际任务为准。'
      };
    }
    if (preset?.modelsManual)
      return {
        models: copy(preset.models || []),
        manualRequired: true,
        validationOnly: true,
        message:
          '此渠道没有通用模型列表接口，以下是文档型号建议；请填写当前账户已开通型号，尚未验证凭据或真实生成。'
      };
    if (p.protocol === 'autodl')
      return {
        models: [],
        manualRequired: true,
        message: 'AutoDL 使用工作流 ID，请从对应工作流的官方 API 抽屉复制 ID 与请求模板。'
      };
    const key = this.secret(p),
      obj = await this.jsonRequest(p, 'GET', preset?.modelListEndpoint || '/models');
    const rows = obj.data || obj.models;
    if (!Array.isArray(rows))
      fail('MODEL_LIST_UNAVAILABLE', '渠道未提供可读取的模型列表，请手动填写已开通模型 ID');
    const unique = new Map();
    for (const row of rows.slice(0, 5000)) {
      const id = typeof row === 'string' ? row : row?.id;
      if (
        typeof id !== 'string' ||
        !/^[A-Za-z0-9_./:-]{1,300}$/.test(id) ||
        this.safeError({ message: id }, key) !== id
      )
        continue;
      const name =
        typeof row?.display_name === 'string'
          ? row.display_name
          : typeof row?.name === 'string'
            ? row.name
            : id;
      unique.set(id, { id, name: this.safeError({ message: name }, key).slice(0, 300) });
    }
    const models = [...unique.values()];
    if (rows.length && !models.length)
      fail('MODEL_LIST_UNAVAILABLE', '渠道返回的模型条目无效，请手动填写已开通模型 ID');
    return { models, message: '列表由渠道返回；可见模型不代表当前账号具备全部生成权限。' };
  }
  normalizeScreenplayVideo(args) {
    return this.normalizeStart(args, SCREENPLAY_VIDEO);
  }
  startScreenplayVideo(args, grant) {
    return this.start(args, SCREENPLAY_VIDEO, grant);
  }
  validateDelegatedVideoArgs(spec, shotIds) {
    const allowed = ['requestId', 'providerId', 'model', 'mode', 'prompt', 'options'];
    allowed.push(...(shotIds === undefined ? ['references'] : ['expectedRevision', 'referencesByShot']));
    if (Object.keys(spec).some((key) => !allowed.includes(key)) || spec.mode === 'external')
      fail('INVALID_VIDEO_REQUEST', '请使用明确的视频模型、生成方式和当前作品参考素材。');
    if (spec.options !== undefined) object(spec.options, '生成选项');
    if (spec.references !== undefined) {
      if (!Array.isArray(spec.references))
        fail('INVALID_REFERENCES', '视频参考素材须为当前作品素材列表。');
      for (const reference of spec.references) {
        object(reference, '视频参考素材');
        if (Object.keys(reference).some((k) => !['assetId', 'role'].includes(k)))
          fail('INVALID_REFERENCES', '参考素材须使用当前作品的素材标识和用途。');
      }
    }
  }
  startDelegatedVideo(args, grant) {
    const mode = args.mode || (args.references?.length ? 'image-to-video' : 'text-to-video');
    return this.start({ ...args, mode, kind: 'video', source: 'provider' }, STANDALONE_VIDEO, grant);
  }
  bindDelegatedVideo(t, grant) {
    if (!grant) return;
    if (t.delegatedVideoPrincipal !== grant.principal)
      fail('IDEMPOTENCY_CONFLICT', '这个视频请求已经属于另一个执行来源。');
    grant.assertCurrent();
    if (
      this.workers.has(t.id) ||
      t.remoteId ||
      t.submissionAttempts ||
      ['awaiting_credit_approval', 'complete', 'cancelled', 'submission_unknown'].includes(t.status)
    )
      return;
    this.delegatedVideoGrants.set(t, grant);
    if (
      (t.status === 'interrupted' || t.errorCode === 'VIDEO_DELEGATION_EXPIRED') &&
      !t.persistenceError
    ) {
      this.update(t, {
        status: 'queued',
        error: null,
        errorCode: null,
        message: '继续已授权且尚未提交的视频任务'
      });
      this.launch(t);
    }
  }
  assertDelegatedVideo(t, submitting = false) {
    if (!t.delegatedVideoPrincipal || t.canvasApprovedOnDesktop) return;
    const grant = this.delegatedVideoGrants.get(t);
    if (!grant)
      fail('VIDEO_DELEGATION_EXPIRED', '请由原助手恢复尚未提交的视频任务。');
    const project = this.store.dispatch('project.get', { id: t.projectId });
    if (project.deletedAt) fail('PROJECT_DELETED', '作品已在回收站，未提交视频。');
    const canvasQuote = submitting ? t.canvasQuote : undefined;
    grant.assertCurrent({ canvasQuote });
    if (canvasQuote && !(canvasQuote.value <= grant.maxCanvasCredits))
      fail('CLI_CANVAS_CREDIT_LIMIT', '即梦积分报价超出当前视频授权。');
    return grant;
  }
  normalizeStart(args, authorization) {
    const projectId = str(args.projectId, '作品 ID', 200),
      project = this.store.dispatch('project.get', { id: projectId });
    if (project.deletedAt) fail('PROJECT_DELETED', '作品已在回收站中，不能生成');
    const kind = args.kind;
    if (
      kind !== 'image' &&
      !(
        kind === 'video' &&
        [SCREENPLAY_VIDEO, STANDALONE_VIDEO, CLI_SETTINGS_TRIAL].includes(authorization)
      )
    )
      fail('INVALID_KIND', '视频请从剧-资-镜-频的具体镜头开始，通用生成入口只接受图片');
    const source = args.source === 'external' || args.mode === 'external' ? 'external' : 'provider';
    const mode =
      args.mode === 'external'
        ? kind === 'video'
          ? 'text-to-video'
          : 'text-to-image'
        : args.mode || (kind === 'video' ? 'text-to-video' : 'text-to-image');
    const requestId = str(
      args.requestId || args.requestKey || '',
      '请求编号（用于防止重复计费）',
      250
    );
    if (
      !(
        kind === 'image'
          ? ['text-to-image', 'image-to-image']
          : ['text-to-video', 'image-to-video', 'first-last-frame', canvasCli.MULTIMODAL_MODE]
      ).includes(mode)
    )
      fail('UNSUPPORTED_GENERATION_MODE', '生成方式无效');
    const prompt = str(args.prompt || '', '生成提示词', 20000, source === 'provider');
    const p = source === 'provider' ? this.taskProvider(args.providerId, kind, args.model) : null;
    const multimodal = mode === canvasCli.MULTIMODAL_MODE;
    const videoCapabilities = p && kind === 'video' ? this.videoCapabilities(p) : null;
    if (p && !p.creditModel && !PRESETS.find((x) => x.id === p.vendorId).modes.includes(mode))
      fail('UNSUPPORTED_GENERATION_MODE', '所选提供商不支持此生成方式，请切换模型或工作流');
    if (multimodal && !videoCapabilities?.multimodal)
      fail('UNSUPPORTED_GENERATION_MODE', '请选择支持全能参考的视频型号。');
    if (args.nodeId && !project.canvas.nodes.some((n) => n.id === args.nodeId))
      fail('NODE_NOT_FOUND', '画布节点不属于当前作品');
    if (args.nodeId && project.canvas.nodes.find((n) => n.id === args.nodeId).type !== kind)
      fail('NODE_KIND_MISMATCH', '画布节点类型与生成类别不一致');
    const raw = args.references ?? args.inputs ?? [];
    if (!Array.isArray(raw) || raw.length > (multimodal ? videoCapabilities.multimodal.max : 12))
      fail('INVALID_REFERENCES', '参考素材超过所选接口的数量限制');
    const multimodalAssets = [];
    const references = raw.map((r) => {
      object(r, '参考素材');
      const asset = project.assets.find((a) => a.id === r.assetId);
      if (!asset) fail('REFERENCE_NOT_FOUND', '参考素材不属于当前作品');
      if (!multimodal && asset.type !== 'image')
        fail('INVALID_REFERENCE_TYPE', '此生成任务仅接受图片参考');
      if (
        kind === 'video' && !multimodal &&
        (!['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime) ||
          asset.size >= 10 * 1024 * 1024)
      )
        fail('VIDEO_REFERENCE_SIZE', '本地参考图片须为 PNG、JPEG 或 WebP，且小于 10 MB。');
      const role = r.role || (multimodal ? 'reference' : 'reference_image');
      if (multimodal) {
        if (r.url || !['reference', 'reference_image', 'character', 'scene', 'object'].includes(role))
          fail('REFERENCE_ROLE_MISMATCH', '全能参考须使用作品内素材，首帧和尾帧请用对应的生成方式。');
        multimodalAssets.push(asset);
      } else if (!ROLES.includes(role)) {
        fail('REFERENCE_ROLE_MISMATCH', '参考用途与素材类型不兼容');
      }
      this.store.resolveAsset(projectId, asset.id);
      return {
        assetId: asset.id,
        role,
        type: asset.type,
        sha256: asset.sha256,
        ...(r.url ? { url: publicUrl(r.url, this.allowLocalDownloads) } : {})
      };
    });
    if (multimodal) {
      if (new Set(references.map((ref) => ref.assetId)).size !== references.length)
        fail('INVALID_REFERENCES', '全能参考中同一素材只能选一次。');
      videoChannels.validateMultimodalInputs(videoCapabilities.multimodal, multimodalAssets);
      if (p.cliChannelId === 'jimeng-canvas')
        canvasCli.validateMultimodalReferences(p.model, multimodalAssets, prompt);
    }
    if (mode === 'image-to-image' && !references.length)
      fail('IMAGE_REFERENCE_REQUIRED', '该方式需要至少一张参考图片');
    if (
      source === 'provider' &&
      ['text-to-image', 'text-to-video'].includes(mode) &&
      references.length
    )
      fail('INVALID_REFERENCES', '文生模式不能忽略已接入的参考，请选择对应图生方式');
    const opt = object(args.options || {}),
      size =
        args.size ??
        opt.size ??
        (kind === 'image'
          ? imageSizingFor(p).defaultSize || (p?.protocol === 'openai-image' ? 'auto' : '2K')
          : '2K');
    const preset = PRESETS.find((v) => v.id === p?.vendorId),
      row = preset?.models?.find((m) => m.id === p?.model);
    const defaults = {
      ...preset?.defaultOptions,
      ...row?.defaultOptions,
      ...videoCapabilities?.defaults
    };
    const defaultAspect =
      p?.protocol === 'openai-image' || /^[1-9]\d{2,4}x[1-9]\d{2,4}$/.test(size)
        ? 'adaptive'
        : videoCapabilities?.ratios.length === 1
          ? videoCapabilities.ratios[0]
          : imageSizingFor(p).defaultAspectRatio || '9:16';
    const options = {
      resolution: String(
        args.resolution || opt.resolution || defaults.resolution || '480p'
      ).toLowerCase(),
      duration: args.duration ?? opt.duration ?? defaults.duration ?? 5,
      aspectRatio: args.aspectRatio ?? opt.aspectRatio ?? opt.ratio ?? defaultAspect,
      size
    };
    for (const key of ['audio', 'bgm', 'isRec', 'offPeak', 'watermark'])
      if (args[key] !== undefined || opt[key] !== undefined) {
        const value = args[key] ?? opt[key];
        if (typeof value !== 'boolean') fail('INVALID_MEDIA_PARAMETER', `${key}必须是布尔值`);
        options[key] = value;
      }
    for (const key of ['operation', 'style', 'movementAmplitude'])
      if (args[key] !== undefined || opt[key] !== undefined)
        options[key] = str(args[key] ?? opt[key], key, 100);
    if (args.seed !== undefined || opt.seed !== undefined) {
      const value = args.seed ?? opt.seed;
      if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)
        fail('INVALID_MEDIA_PARAMETER', '随机种子无效');
      options.seed = value;
    }
    if (
      !['360p', '480p', '512p', '540p', '720p', '768p', '1080p', '2k', '4k'].includes(
        options.resolution
      )
    )
      fail('INVALID_RESOLUTION', '视频分辨率无效');
    if (!Number.isInteger(options.duration) || options.duration < 1 || options.duration > (p?.creditModel ? videoCapabilities?.maxDuration || 30 : 30))
      fail('INVALID_DURATION', '视频时长须为 1～30 秒的整数，并以所选模型上限为准');
    if (
      !['9:16', '16:9', '1:1', '4:3', '3:4', '21:9', '2:3', '3:2', 'adaptive'].includes(
        options.aspectRatio
      )
    )
      fail('INVALID_ASPECT', '画面比例无效');
    if (
      typeof options.size !== 'string' ||
      !/^(1K|1\.5K|2K|3K|4K|auto|[1-9]\d{2,4}x[1-9]\d{2,4})$/.test(options.size)
    )
      fail('INVALID_SIZE', '图片尺寸应为模型支持的 1K、1.5K、2K、3K、4K、auto 或宽x高');
    if (kind === 'image' && p) resolveImageSize(p, options);
    if (p?.creditModel && (references.length > 2 || references.some((ref) => ref.type !== 'image')))
      fail('INVALID_REFERENCES', '该月卡型号最多接受两张参考图。');
    if (kind === 'video' && p?.creditModel) {
      videoChannels.validateVideoInputs({ mode, references });
      videoApi.validateOptions(videoCapabilities, { mode, options });
    } else if (kind === 'video' && p && !cliChannels.isCliProtocol(p.protocol))
      videoChannels.validateVideoTask(p, { mode, prompt, references, options });
    if (kind === 'video' && p && cliChannels.isCliProtocol(p.protocol) && videoCapabilities) {
      if (!multimodal) videoChannels.validateVideoInputs({ mode, references });
      videoApi.validateOptions(videoCapabilities, { mode, options });
    }
    return {
      projectId,
      nodeId: args.nodeId || '',
      kind,
      source,
      mode,
      requestId,
      providerId: p?.id || '',
      model: p?.model || '',
      prompt,
      references,
      options
    };
  }
  start(args, authorization, grant) {
    if (this.stopped) fail('SERVICE_CLOSED', '媒体服务已关闭');
    const request = this.normalizeStart(args, authorization),
      requestHash = hash(request),
      old = this.tasks.items.find(
        (t) => t.projectId === request.projectId && t.requestId === request.requestId
      );
    if (old) {
      if (!this.ownsCliTask(old)) fail('GENERATION_NOT_FOUND', '当前账号没有这个生成任务。');
      if (old.requestHash !== requestHash)
        fail('IDEMPOTENCY_CONFLICT', '该请求编号已经用于不同参数，请使用新的请求编号');
      this.bindDelegatedVideo(old, grant);
      return this.publicTask(old);
    }
    if (
      request.nodeId &&
      this.tasks.items.some(
        (t) =>
          t.projectId === request.projectId &&
          t.nodeId === request.nodeId &&
          (t.persistenceError ||
            BUSY.has(t.status) ||
            ['waiting_external', 'awaiting_credit_approval', 'submission_unknown'].includes(
              t.status
            ))
      )
    )
      fail(
        'GENERATION_NODE_BUSY',
        '这个节点已有未结束或提交结果不确定的任务，请先查看原任务；未重复提交生成。'
      );
    if (this.tasks.items.length >= 50000) fail('TASK_LIMIT', '任务记录达到上限，请先归档历史任务');
    const initialNode = request.nodeId
      ? this.store
          .dispatch('project.get', { id: request.projectId })
          .canvas.nodes.find((n) => n.id === request.nodeId)
      : null;
    const initialNodeRefId = initialNode?.refId || '',
      initialNodeInstanceId = initialNode?.instanceId || null;
    const p = request.source === 'provider' ? this.provider(request.providerId) : null;
    const t = {
      ...request,
      ...(request.kind === 'video' ? { videoWorkflow: 'screenplay-v1' } : {}),
      ...(authorization === STANDALONE_VIDEO ? { standaloneVideo: true } : {}),
      ...(grant ? { delegatedVideoPrincipal: grant.principal } : {}),
      ...(authorization === CLI_SETTINGS_TRIAL ? { settingsTrial: true } : {}),
      ...(p?.cliOwner ? { cliOwner: p.cliOwner } : {}),
      ...(p && this.providerProfile.access ? { providerAccount: this.providerProfile.assertActive().key } : {}),
      id: crypto.randomUUID(),
      requestHash,
      initialNodeRefId,
      initialNodeInstanceId,
      providerSnapshot: p
        ? {
            baseUrl: p.baseUrl,
            protocol: p.protocol,
            model: p.model,
            workflowId: p.workflowId,
            ...(p.cliApiBase ? { cliApiBase: p.cliApiBase } : {})
          }
        : null,
      status: request.source === 'external' ? 'waiting_external' : 'queued',
      progress: 0,
      message:
        request.source === 'external'
          ? '等待外部 Agent 生成并交回本地文件'
          : '任务已登记，准备提交',
      assetIds: [],
      createdAt: now(),
      updatedAt: now(),
      submissionAttempts: 0
    };
    if (grant) {
      grant.assertCurrent();
      this.delegatedVideoGrants.set(t, grant);
    }
    this.tasks.items.push(t);
    try {
      this.persistTasks();
    } catch (error) {
      this.tasks.items = this.tasks.items.filter((item) => item !== t);
      throw error;
    }
    if (request.source === 'provider') this.launch(t);
    return this.publicTask(t);
  }
  recordWorkerFailure(t, error) {
    if (this.stopped || t.status === 'cancelled') return;
    const remoteId =
      typeof error?.remoteId === 'string' &&
      /^[A-Za-z0-9_:/.-]{1,500}$/.test(error.remoteId) &&
      !error.remoteId.includes('..') &&
      (!t.remoteId || error.remoteId === t.remoteId)
        ? error.remoteId
        : t.remoteId;
    const uncertain = t.status === 'submitting' && !error?.submissionRejected && !remoteId;
    const accountChanged = error?.code === 'SESSION_CHANGED' ||
      (t.source === 'provider' && this.providerProfile.identity().stale);
    const patch = {
      ...(remoteId ? { remoteId } : {}),
      ...(error?.submissionRejected && !remoteId ? { submissionRejected: true } : {}),
      status: uncertain ? 'submission_unknown' : accountChanged ? 'interrupted' : 'failed',
      ...(error?.code === 'VIDEO_DELEGATION_EXPIRED' ? { errorCode: error.code } : {}),
      error: this.safeError(error),
      message: uncertain ? '提交结果不确定，请到渠道核对；不会自动重复付费'
        : accountChanged ? '账号已切换，原任务保留供原账号恢复' : '生成失败，可查看原因'
    };
    try {
      this.update(t, patch);
    } catch (persistenceError) {
      // Reporting a failed disk write must not itself reject an unobserved worker.
      // Keep the last durable file intact; this receipt is explicitly memory-only.
      Object.assign(t, patch, {
        updatedAt: now(),
        errorCode: 'GENERATION_PERSISTENCE_ERROR',
        localStateSaved: false,
        persistenceError: {
          code: String(persistenceError?.code || 'LOCAL_WRITE_FAILED'),
          message: this.safeError(persistenceError)
        },
        message:
          '本机任务记录保存失败，当前错误仅保留在本次窗口；请先恢复资料目录写入并核对原渠道任务，不要重新生成。'
      });
      this.pendingProgress = false;
      try {
        this.onTaskUpdate?.(this.publicTask(t));
      } catch {}
    }
  }
  hasPendingLocalSave() {
    return this.tasks.items.some((t) => managedTask(t) && !!t.persistenceError);
  }
  retryTaskPersistence(t) {
    if (!t.persistenceError) return;
    const previous = {
      persistenceError: t.persistenceError,
      errorCode: t.errorCode,
      localStateSaved: t.localStateSaved,
      message: t.message
    };
    delete t.persistenceError;
    delete t.errorCode;
    t.localStateSaved = true;
    t.message = '本机任务记录已重新保存；未重新提交生成。';
    try {
      this.persistTasks();
    } catch (error) {
      Object.assign(t, previous);
      this.pendingProgress = false;
      fail(
        'GENERATION_PERSISTENCE_ERROR',
        '本机任务记录仍未可靠保存，请先恢复资料目录写入并核对原渠道任务；未发出查询或重新生成请求。'
      );
    }
  }
  stopTasks(tasks) {
    const changed = [];
    // Stop the entire in-memory queue before any fallible disk write. A failed
    // cancellation journal must never allow the later batch entries to submit.
    for (const t of tasks) {
      if (TERMINAL.has(t.status) && t.status !== 'cancelled') continue;
      Object.assign(t, {
        status: 'cancelled',
        cancelledAt: now(),
        updatedAt: now(),
        message:
          t.remoteId || t.submissionAttempts
            ? '已停止本地等待；渠道可能仍在生成或计费，可恢复查询原任务'
            : '已取消，未提交生成'
      });
      changed.push(t);
      this.controllers.get(t.id)?.abort();
    }
    return changed;
  }
  saveStoppedTasks(tasks) {
    if (!tasks.length) return;
    try {
      this.persistTasks();
    } catch (e) {
      for (const t of tasks)
        Object.assign(t, {
          localStateSaved: false,
          persistenceError: {
            code: String(e.code || 'LOCAL_WRITE_FAILED'),
            message: this.safeError(e)
          },
          message: '已停止本地任务，但取消记录未能写入磁盘；请重试保存，勿重新下单'
        });
      this.pendingProgress = false;
    }
  }
  launch(t, resume = false) {
    if (!managedTask(t) || this.workers.has(t.id) || this.stopped || t.persistenceError) return;
    const worker = Promise.resolve()
      .then(() => (t.kind === 'video' ? this.runVideo(t, resume) : this.run(t, resume)))
      .catch((e) => this.recordWorkerFailure(t, e))
      .finally(() => {
        this.workers.delete(t.id);
        this.controllers.delete(t.id);
        if (
          t.remoteId ||
          t.submissionAttempts ||
          ['awaiting_credit_approval', 'complete', 'cancelled', 'submission_unknown'].includes(t.status)
        )
          this.delegatedVideoGrants.delete(t);
      });
    this.workers.set(t.id, worker);
  }
  resumeVisibleProviderTasks() {
    if (!this.autoResume || !this.providerProfile.access) return;
    for (const task of this.tasks.items)
      if (managedTask(task) && this.ownsCliTask(task) && !this.isPrivateCliTask(task) &&
          ['processing', 'downloading'].includes(task.status) &&
          (task.remoteId || task.outputFiles?.length || task.outputUrls?.length))
        this.launch(task, true);
  }
  async runVideo(t, resume) {
    // Bound video work independently from images. Waiting tasks are already
    // journaled, so closing the app leaves an explicitly resumable local queue.
    while (this.activeVideo.size >= this.videoConcurrency) {
      await Promise.race([...this.activeVideo].map((p) => p.catch(() => {})));
      if (this.stopped || t.status === 'cancelled') return;
    }
    if (this.stopped || t.status === 'cancelled') return;
    const pending = this.run(t, resume);
    this.activeVideo.add(pending);
    try {
      await pending;
    } finally {
      this.activeVideo.delete(pending);
    }
  }
  async referenceData(t, ref, p) {
    if (
      ref.url &&
      !['google-image', 'sd-webui-image', 'aliyun-image', 'siliconflow-image'].includes(p.protocol)
    ) {
      await this.checkMediaUrl(ref.url);
      return ref.url;
    }
    const file = this.store.resolveAsset(t.projectId, ref.assetId),
      bytes = fs.readFileSync(file);
    const actual = crypto.createHash('sha256').update(bytes).digest('hex');
    if (actual !== ref.sha256) fail('REFERENCE_CHANGED', '参考素材在提交前发生变化，请重新选择');
    if (bytes.length > 32 * 1024 * 1024)
      fail('REFERENCE_TOO_LARGE', '单个内嵌参考素材不能超过 32 MiB，请提供渠道支持的 HTTPS 地址');
    const asset = this.store
      .dispatch('project.get', { id: t.projectId })
      .assets.find((a) => a.id === ref.assetId);
    return `data:${asset.mime};base64,${bytes.toString('base64')}`;
  }
  // Local reference files for command-line channels: the vendor CLI uploads the
  // file itself, so no base64 payload is embedded here.
  referenceFiles(t) {
    const current = this.store.dispatch('project.get', { id: t.projectId });
    return (t.references || []).map((ref) => {
      const asset = current.assets.find((a) => a.id === ref.assetId);
      if (!asset) fail('REFERENCE_MISSING', '参考素材已不存在，请重新选择');
      const file = path.join(this.store.assetsDir, asset.id + asset.ext);
      if (!fs.existsSync(file)) fail('REFERENCE_MISSING', '参考素材文件缺失，请重新导入');
      return { role: ref.role, assetId: asset.id, path: file, mime: asset.mime, type: asset.type };
    });
  }
  cliWorkDir(taskId) {
    const dir = path.join(this.dir, 'cli', String(taskId).replace(/[^A-Za-z0-9_-]/g, '_'));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  cliSecret(p) {
    if (this.getCliActor && !this.visibleProvider(p))
      fail('CLI_ACCOUNT_SCOPE', '请使用当前 REIGNIX 账号自己的本机命令行连接。');
    try {
      if (!p.secret) return '';
      const value = this.secret(p);
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  }
  viduCliReuse(preset, id) {
    const source = this.provider(id);
    if (
      preset?.cliChannelId !== 'vidu' ||
      source.cliChannelId !== 'vidu' ||
      !cliChannels.isCliProtocol(source.protocol)
    )
      fail('CLI_REUSE_INVALID', '只能复用已保存的 Vidu CLI 网页账号连接。');
    const secret = this.cliSecret(source);
    if (!secret) fail('CLI_AUTH_REQUIRED', '所选 Vidu CLI 连接未保存网页 Token。');
    return secret;
  }
  probeCliConnection(args) {
    this.reloadProviders();
    const id = args.id || args.providerId;
    const old = id ? this.provider(id) : null;
    const preset = PRESETS.find((item) => item.id === (args.vendorId || old?.vendorId));
    if (!preset?.cliChannelId) fail('CLI_CHANNEL_UNKNOWN', '请选择已支持的命令行工具。');
    const owner = this.requireCliOwner(preset);
    if (old && old.vendorId !== preset.id)
      fail('CLI_REUSE_INVALID', '请为所选命令行渠道添加独立连接。');
    if (args.apiKey !== undefined && typeof args.apiKey !== 'string')
      fail('INVALID_API_KEY', 'Token 必须是文本。');
    const key = args.apiKey?.trim();
    if (key && (key.length > 5000 || !['token', 'api-key'].includes(preset.credentialType)))
      fail('INVALID_API_KEY', '请填写所选 CLI 支持的凭据。');
    const secret =
      key ||
      (args.reuseProviderId
        ? this.viduCliReuse(preset, args.reuseProviderId)
        : old && this.cliSecret(old)) ||
      '';
    const provider = { ...preset, ...old, cliApiBase: this.cliBase(preset, args, old, true) };
    if (secret && preset.cliChannelId === 'bailian' && !provider.cliApiBase)
      fail('MEDIA_ENDPOINT_INVALID', '请填写百炼工作空间的 API 地址。');
    const keyHash = crypto.createHash('sha256').update(secret).digest('hex');
    const probeKey = JSON.stringify([
      owner,
      this.getCliActor?.()?.epoch,
      preset.id,
      provider.cliApiBase,
      keyHash
    ]);
    const pending = this.cliProbes.get(probeKey);
    if (pending && args.refreshAuth !== true) return pending;
    const probe = this.checkCliConnection(provider, secret, cliChannels.probe);
    this.cliProbes.set(probeKey, probe);
    const remove = () => {
      if (this.cliProbes.get(probeKey) === probe) this.cliProbes.delete(probeKey);
    };
    void probe.then(remove, remove);
    return probe;
  }
  async checkCliConnection(provider, secret, check) {
    if (this.stopped) fail('HOST_CLOSED', '软件正在关闭，请重新打开后检测。');
    const owner = this.requireCliOwner(provider);
    const controller = new AbortController();
    const request = { actor: this.getCliActor?.(), controller };
    this.cliRequests.add(request);
    try {
      const result = await check(provider, {
        secret,
        environment: owner ? this.cliEnvironment(provider, secret, owner) : {},
        signal: controller.signal,
        scoped: !!owner
      });
      if (controller.signal.aborted) fail('CLI_CANCELLED', '本次渠道检测已取消，请重新检测。');
      return result;
    } finally {
      this.cliRequests.delete(request);
    }
  }
  cliTrialSpec(args) {
    this.reloadProviders();
    const saved = this.provider(args.providerId);
    const provider = this.taskProvider(saved.id, saved.kind, args.model);
    if (!cliChannels.isCliProtocol(provider.protocol))
      fail('CLI_CHANNEL_UNKNOWN', '试生成请先保存一项 CLI 模型服务。');
    const kind = provider.kind;
    const mode = kind === 'image' ? 'text-to-image' : 'text-to-video';
    const preset = PRESETS.find((item) => item.id === provider.vendorId);
    if (preset?.requiresTaskQuote)
      fail('CLI_TRIAL_UNAVAILABLE', '请在作品镜头中查看即梦报价并确认生成。');
    if (!preset?.modes.includes(mode))
      fail('CLI_TRIAL_UNAVAILABLE', '此渠道的型号需要参考素材，请在作品里生成。');
    if (
      provider.cliChannelId === 'vidu' &&
      kind === 'video' &&
      ['3.4', 'viduq2-drama-std'].includes(provider.model)
    )
      fail('CLI_TRIAL_UNAVAILABLE', '这个 Vidu 型号请在作品中配合参考素材试用。');
    const highResolution =
      kind === 'image' || (provider.cliChannelId === 'vidu' && /^3\.[012]$/.test(provider.model));
    const capabilities = kind === 'video' ? this.videoCapabilities(provider) : null;
    return {
      provider,
      kind,
      mode,
      options: {
        aspectRatio:
          capabilities && !capabilities.ratios.includes('16:9') ? capabilities.ratios[0] : '16:9',
        resolution: highResolution ? '1080p' : '720p',
        duration: 5,
        ...capabilities?.defaults,
        size: '2K'
      }
    };
  }
  async quoteCliTrial(args) {
    const { provider, ...task } = this.cliTrialSpec(args);
    const secret = this.cliSecret(provider);
    const cost = await cliChannels.quote(provider, task, {
      secret,
      environment: this.cliEnvironment(provider, secret)
    });
    return { ...cost, kind: task.kind, options: task.options };
  }
  trialProjectId() {
    const { id } = this.read('settings-trial.json', {});
    if (id) {
      try {
        if (!this.store.dispatch('project.get', { id }).deletedAt) return id;
      } catch (error) {
        if (!/not_found/i.test(error.code || '')) throw error;
      }
    }
    const project = this.store.dispatch('project.create', { type: 'script', name: '模型试用' });
    this.write('settings-trial.json', { id: project.id });
    return project.id;
  }
  startCliTrial(args) {
    if (args.confirm !== true) fail('CLI_TRIAL_CONFIRM', '请确认本次试生成会使用当前账号额度。');
    const { provider, kind, mode, options } = this.cliTrialSpec(args);
    const requestId = str(args.requestId, '试用请求编号', 200);
    const existing = this.tasks.items.find(
      (task) =>
        task.settingsTrial && task.providerId === provider.id && task.requestId === requestId
    );
    if (existing) {
      if (existing.model !== provider.model)
        fail('IDEMPOTENCY_CONFLICT', '型号已改变，请重新确认试用。');
      return this.publicTask(existing);
    }
    if (
      this.tasks.items.some(
        (task) =>
          task.settingsTrial &&
          task.providerId === provider.id &&
          (BUSY.has(task.status) || task.status === 'submission_unknown')
      )
    )
      fail('CLI_TRIAL_BUSY', '这套连接已有试用任务，请先核对原任务状态。');
    return this.start(
      {
        projectId: this.trialProjectId(),
        providerId: provider.id,
        model: provider.model,
        kind,
        mode,
        options,
        requestId,
        prompt:
          kind === 'image'
            ? '简洁的产品测试图，浅色桌面上一盏小台灯，干净背景，无文字。'
            : '浅色桌面上一盏小台灯，镜头缓慢推进，画面平稳，无文字。'
      },
      CLI_SETTINGS_TRIAL
    );
  }
  async submitCli(t, p) {
    const canvas = p.cliChannelId === 'jimeng-canvas';
    try {
      return await this.withCliRequest(t, p, (options) =>
        cliChannels.submit(
          p,
          canvas
            ? t
            : { id: t.id, kind: t.kind, mode: t.mode, prompt: t.prompt, options: t.options || {} },
          {
            ...options,
            refs: canvas ? [] : this.referenceFiles(t),
            ...(canvas
              ? {
                  beforeSend: (remoteId) => {
                    if (
                      options.signal.aborted ||
                      this.stopped ||
                      t.status !== 'submitting' ||
                      !this.ownsCliTask(t)
                    )
                      fail('CLI_CANCELLED', '即梦任务已停止，未发出生成请求。');
                    if (remoteId !== t.canvasQuote?.submitId || t.remoteId)
                      fail('CLI_RECEIPT_MISSING', '即梦任务编号与所批准的报价不一致。');
                    this.assertDelegatedVideo(t, true);
                    try {
                      this.update(t, { remoteId });
                    } catch (error) {
                      delete t.remoteId;
                      throw error;
                    }
                  }
                }
              : {})
          }
        )
      );
    } catch (error) {
      if (canvas && !t.remoteId) error.submissionRejected = true;
      throw error;
    }
  }
  async confirmCanvas(t, quote) {
    if (!this.tasks.items.includes(t) || !this.ownsCliTask(t))
      fail('GENERATION_NOT_FOUND', '当前账号没有这个即梦任务。');
    const pending = this.workers.get(t.id);
    if (t.status === 'awaiting_credit_approval' && pending) await pending;
    if (this.stopped || !this.ownsCliTask(t)) fail('CLI_CANCELLED', '即梦任务已停止。');
    if (
      t.status !== 'awaiting_credit_approval' ||
      t.persistenceError ||
      !t.canvasQuote ||
      !quote ||
      quote.value !== t.canvasQuote.value ||
      quote.draftVersion !== t.canvasQuote.draftVersion
    )
      fail('CLI_CANVAS_QUOTE_CHANGED', '即梦报价状态已变化，请读取当前镜头的报价。');
    const previous = {
      status: t.status,
      message: t.message,
      updatedAt: t.updatedAt,
      canvasApprovedOnDesktop: t.canvasApprovedOnDesktop
    };
    try {
      this.update(t, {
        status: 'queued',
        canvasApprovedCredits: t.canvasQuote.value,
        canvasApprovedOnDesktop: true,
        message: '积分报价已确认，准备生成并取回视频'
      });
    } catch (error) {
      delete t.canvasApprovedCredits;
      Object.assign(t, previous);
      throw error;
    }
    this.launch(t);
    return this.publicTask(t);
  }
  async withCliRequest(t, p, action) {
    const secret = this.cliSecret(p);
    const controller = new AbortController();
    const request = { actor: this.getCliActor?.(), controller };
    this.cliRequests.add(request);
    this.controllers.set(t.id, controller);
    try {
      return await action({
        workDir: this.cliWorkDir(t.id),
        secret,
        environment: this.cliEnvironment(p, secret),
        signal: controller.signal
      });
    } finally {
      this.cliRequests.delete(request);
      if (this.controllers.get(t.id) === controller) this.controllers.delete(t.id);
    }
  }
  invalidateCliSession() {
    const current = this.getCurrentCliActor?.();
    for (const { actor, controller } of this.cliRequests)
      if (actor && (actor.id !== current?.id || actor.epoch !== current.epoch)) controller.abort();
  }
  async buildRequest(t, p) {
    if (p.creditModel) {
      const images = [];
      for (const ref of t.references) images.push(await this.referenceData(t, { ...ref, url: '' }, p));
      return { credit: true, body: { prompt: t.prompt, images, size: t.kind === 'image' ? resolveImageSize(p, t.options) : t.options.size,
        seconds: t.options.duration, resolution: t.options.resolution, ratio: t.options.aspectRatio } };
    }
    if (cliChannels.isCliProtocol(p.protocol)) return { cli: true };
    const imageSize = t.kind === 'image' ? resolveImageSize(p, t.options) : null;
    const refs = [];
    let referenceBytes = 0;
    for (const ref of t.references) {
      let value = await this.referenceData(t, ref, p);
      if (t.mode === canvasCli.MULTIMODAL_MODE && p.protocol === 'ark-video') {
        referenceBytes += Buffer.byteLength(value);
        if (referenceBytes > 63 * 1024 * 1024)
          fail('REFERENCE_TOO_LARGE', '本次全能参考图片过大，请减少数量或压缩素材。');
      }
      const upload = videoApi.uploadRequest(p, value);
      if (upload) {
        try {
          value = videoApi.uploadedUrl(
            await this.jsonRequest(p, 'POST', upload.endpoint, upload.body, { task: t })
          );
        } catch (error) {
          throw Object.assign(error, { submissionRejected: true });
        }
      }
      refs.push({ ...ref, value });
    }
    if (channelFor(p) === 'video') return videoChannels.buildVideoRequest(p, t, refs);
    if (channelFor(p) === 'image') {
      try {
        return imageChannels.buildImageRequest(p, t, refs);
      } catch (error) {
        if (
          p.protocol !== 'vidu-image' ||
          refs.length > 7 ||
          !['VIDU_IMAGE_REQUEST_LIMIT', 'VIDU_IMAGE_REFERENCE_LIMIT'].includes(error.code)
        )
          throw error;
        const controller = new AbortController();
        this.controllers.set(t.id, controller);
        try {
          if (this.stopped || t.status === 'cancelled') controller.abort();
          return await require('./vidu-reference-preparation.cjs').prepare({
            provider: p,
            task: t,
            refs,
            build: imageChannels.buildImageRequest,
            ffmpegPath: this.ffprobePath
              ? path.join(
                  path.dirname(this.ffprobePath),
                  'ffmpeg' + (process.platform === 'win32' ? '.exe' : '')
                )
              : 'ffmpeg',
            signal: controller.signal
          });
        } finally {
          if (this.controllers.get(t.id) === controller) this.controllers.delete(t.id);
        }
      }
    }
    if (p.protocol === 'ark-image')
      return {
        endpoint: '/images/generations',
        body: {
          model: p.model,
          prompt: t.prompt,
          size: imageSize,
          response_format: 'b64_json',
          watermark: false,
          ...(refs.length ? { image: refs.map((x) => x.value) } : {})
        }
      };
    if (p.protocol === 'openai-image')
      return {
        endpoint: '/images/generations',
        body: { model: p.model, prompt: t.prompt, n: 1, size: imageSize }
      };
    fail('UNSUPPORTED_PROTOCOL', '该生成协议尚未接入');
  }
  prepareCanvasQuote(t, p) {
    return this.withCliRequest(t, p, async (options) => {
      const refs = this.referenceFiles(t);
      for (const [index, ref] of refs.entries())
        await require('./media-file-io.cjs').scan(ref.path, {
          expectedSha256: t.references[index].sha256,
          maxBytes: t.mode === canvasCli.MULTIMODAL_MODE
            ? canvasCli.MAX_REFERENCE_BYTES
            : 10 * 1024 * 1024 - 1,
          signal: options.signal
        });
      return cliChannels.prepareCanvas(p, t, { ...options, refs });
    });
  }
  async run(t, resume) {
    if (this.stopped || t.status === 'cancelled') return;
    this.assertProviderTaskAccount(t);
    if (resume && t.outputFiles?.length && t.outputFiles.length === t.outputCount) {
      await this.commitFiles(t);
      return;
    }
    if (resume && t.outputUrls?.length && !t.remoteId) {
      await this.receiveOutputs(t, t.outputUrls);
      return;
    }
    const base = this.provider(t.providerId, t.kind),
      p = this.taskProvider(t.providerId, t.kind, t.model);
    if (
      t.providerSnapshot &&
      Object.keys(t.providerSnapshot).some((k) => t.providerSnapshot[k] !== base[k])
    )
      fail(
        'PROVIDER_CHANGED',
        '原任务对应的渠道地址或模型已改变，请恢复原配置后继续查询；不会重新下单'
      );
    if (!resume) {
      this.assertDelegatedVideo(t);
      if (p.cliChannelId === 'jimeng-canvas' && t.canvasApprovedCredits === undefined) {
        const canvasQuote = await this.prepareCanvasQuote(t, p);
        if (this.stopped || t.status === 'cancelled' || !this.ownsCliTask(t)) return;
        const grant = this.assertDelegatedVideo(t);
        if (grant && canvasQuote.value <= grant.maxCanvasCredits) {
          grant.assertCurrent({ canvasQuote });
          this.update(t, {
            canvasQuote,
            canvasApprovedCredits: canvasQuote.value,
            message: '即梦积分报价符合本次授权，准备生成并取回视频'
          });
        } else {
          this.update(t, {
            canvasQuote,
            status: 'awaiting_credit_approval',
            message: grant
              ? '已取得即梦报价，当前授权不足，等待确认积分'
              : '已取得即梦报价，确认积分后开始生成'
          });
          return;
        }
      }
      const req = await this.buildRequest(t, p);
      if (this.stopped || t.status === 'cancelled') return;
      await this.beforeSubmit?.(t, p);
      if (this.stopped || t.status === 'cancelled') return;
      this.assertProviderTaskAccount(t);
      this.assertDelegatedVideo(t, true);
      try {
        this.update(t, {
          status: 'submitting',
          submissionAttempts: 1,
          submittedAt: now(),
          message: '正在向渠道提交，提交超时不会重复下单'
        });
      } catch (error) {
        error.submissionRejected = true;
        throw error;
      }
      if (req.credit) {
        const controller = new AbortController();
        this.controllers.set(t.id, controller);
        try {
          const result = await this.creditModels.run(p, req.body, controller.signal, t.id);
          this.assertProviderTaskAccount(t);
          await this.receiveOutputs(t, result.data);
        } finally {
          if (this.controllers.get(t.id) === controller) this.controllers.delete(t.id);
        }
        return;
      }
      const result = req.cli
        ? await this.submitCli(t, p)
        : await this.jsonRequest(p, req.method || 'POST', req.endpoint, req.body, {
            task: t,
            headers: req.headers
          });
      if (channelFor(p)) {
        const parsed = req.cli
          ? result
          : channelFor(p) === 'video'
            ? videoChannels.parseVideoResponse(p, result)
            : imageChannels.parseImageResponse(p, result, { poll: false });
        if (await this.applyChannelResult(t, p, parsed)) return;
      } else if (t.kind === 'image') {
        await this.receiveOutputs(t, result.data || []);
        return;
      }
      const remoteId = t.remoteId || result.id || result.task_id || result.data?.task_id;
      if (
        typeof remoteId !== 'string' ||
        !/^[A-Za-z0-9_:/.-]{1,500}$/.test(remoteId) ||
        remoteId.includes('..')
      )
        fail('MEDIA_RECEIPT_MISSING', '渠道未返回可靠任务编号，不能自动再次提交');
      this.update(t, {
        remoteId,
        status: t.status === 'cancelled' ? 'cancelled' : 'processing',
        message: '渠道已接单，等待生成',
        progress: 5
      });
    }
    if (t.status === 'cancelled' || this.stopped) return;
    if (t.outputFiles?.length && t.outputFiles.length === t.outputCount) {
      await this.commitFiles(t);
      return;
    }
    if (!t.remoteId) fail('REMOTE_RECEIPT_REQUIRED', '缺少渠道任务编号，不能重新提交');
    let consecutivePollFailures = 0;
    for (let i = 0; i < this.maxPolls && !this.stopped && t.status !== 'cancelled'; i++) {
      let waitMs = this.pollInterval;
      try {
        if (await this.poll(t, p)) return;
        consecutivePollFailures = 0;
      } catch (e) {
        if (
          e.code === 'MEDIA_NETWORK_ERROR' ||
          (e.code === 'MEDIA_HTTP_ERROR' && (e.status >= 500 || e.status === 429))
        ) {
          consecutivePollFailures++;
          waitMs = Math.max(
            e.retryAfterMs || 0,
            Math.min(60000, this.pollInterval * 2 ** Math.min(8, consecutivePollFailures))
          );
          this.update(t, {
            message: '查询暂时失败，保留原任务编号继续查询',
            lastPollError: this.safeError(e)
          });
        } else throw e;
      }
      if (!this.stopped && t.status !== 'cancelled') await this.waitPoll(t, waitMs);
    }
    if (!this.stopped && t.status !== 'cancelled')
      this.update(t, {
        status: 'processing',
        message: '查询时间较长，任务已保留；打开任务详情可继续查询',
        pollingPaused: true
      });
  }
  async waitPoll(t, delay) {
    let timer, control;
    try {
      await new Promise((resolve) => {
        control = {
          abort: () => {
            clearTimeout(timer);
            resolve();
          }
        };
        timer = setTimeout(resolve, delay);
        this.controllers.set(t.id, control);
      });
    } finally {
      clearTimeout(timer);
      if (this.controllers.get(t.id) === control) this.controllers.delete(t.id);
    }
  }
  async applyChannelResult(t, p, result) {
    if (!result || !['processing', 'complete', 'failed'].includes(result.status))
      fail('MEDIA_INVALID_RESPONSE', '渠道返回了不能识别的任务结果，已保留请求记录');
    if (result.remoteId) {
      const id = String(result.remoteId);
      if (!/^[A-Za-z0-9_:/.-]{1,500}$/.test(id) || id.includes('..'))
        fail('MEDIA_RECEIPT_MISSING', '渠道任务编号无效');
      if (t.remoteId && id !== t.remoteId) {
        if (
          p.protocol === 'google-omni-video' &&
          /^interaction:[A-Za-z0-9_:-]+$/.test(t.remoteId) &&
          /^file:[A-Za-z0-9_-]+$/.test(id)
        )
          this.update(t, { remoteHistory: [...(t.remoteHistory || []), t.remoteId] });
        else fail('REMOTE_TASK_MISMATCH', '渠道查询返回其他任务编号');
      }
      this.update(t, { remoteId: id });
    }
    if (this.stopped || t.status === 'cancelled') return true;
    if (result.status === 'failed') {
      this.update(t, {
        status: 'failed',
        error: this.safeError({ message: result.error || '渠道明确返回失败' }),
        providerStatus: 'failed',
        message: '渠道未生成可交付结果'
      });
      return true;
    }
    if (result.status === 'complete') {
      await this.receiveOutputs(t, result.outputs || []);
      return true;
    }
    if (!t.remoteId)
      fail(
        'MEDIA_RECEIPT_MISSING',
        '渠道未返回可靠任务编号，提交结果需先在渠道核对，不能自动重复下单'
      );
    this.update(t, {
      status: 'processing',
      progress: Number.isFinite(result.progress)
        ? Math.max(5, Math.min(95, result.progress))
        : t.progress,
      message: '渠道正在处理，保留原任务编号',
      lastPolledAt: now()
    });
    return false;
  }
  async poll(t, p) {
    if (cliChannels.isCliProtocol(p.protocol)) {
      const result = await this.withCliRequest(t, p, (options) =>
        cliChannels.status(p, t.remoteId, {
          ...options,
          task: t,
          queryRunningHub: async (id) => {
            const preset = PRESETS.find((item) => item.id === 'runninghub-video');
            const apiProvider = { ...p, protocol: preset.protocol, baseUrl: preset.baseUrl };
            const request = videoChannels.buildVideoPoll(apiProvider, id);
            const value = await this.jsonRequest(
              apiProvider,
              request.method,
              request.endpoint,
              request.body,
              { task: t, signal: options.signal }
            );
            return videoChannels.parseVideoResponse(apiProvider, value, id);
          }
        })
      );
      if (this.stopped || t.status === 'cancelled') return true;
      return this.applyChannelResult(t, p, result);
    }
    if (!channelFor(p)) fail('UNSUPPORTED_PROTOCOL', '当前图片接口不支持轮询。');
    const req =
      channelFor(p) === 'video'
        ? videoChannels.buildVideoPoll(p, t.remoteId)
        : imageChannels.buildImagePoll(p, t.remoteId);
    const data = await this.jsonRequest(p, req.method || 'GET', req.endpoint, req.body, {
      task: t,
      headers: req.headers
    });
    if (this.stopped || t.status === 'cancelled') return true;
    return this.applyChannelResult(
      t,
      p,
      channelFor(p) === 'video'
        ? videoChannels.parseVideoResponse(p, data, t.remoteId)
        : imageChannels.parseImageResponse(p, data, { poll: true })
    );
  }
  async checkMediaUrl(url, signal) {
    publicUrl(url, this.allowLocalDownloads);
    if (this.allowLocalDownloads) return null;
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const records = net.isIP(host)
      ? [{ address: host, family: net.isIP(host) }]
      : await abortable(this.lookup(host, { all: true, verbatim: true }), signal);
    if (
      !Array.isArray(records) ||
      !records.length ||
      records.some((r) => !isPublicAddress(r.address) || net.isIP(r.address) !== Number(r.family))
    )
      fail('INVALID_MEDIA_URL', '媒体下载主机无法解析或包含内网、保留地址');
    return records.map((r) => ({ address: r.address, family: Number(r.family) }));
  }
  async download(url, t) {
    if (this.stopped || t.status === 'cancelled') fail('GENERATION_CANCELLED', '已停止本地下载');
    const controller = new AbortController();
    let idleTimer;
    const timeout = (message) =>
        controller.abort(Object.assign(new Error(message), { code: 'MEDIA_TIMEOUT' })),
      heartbeat = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(
          () => timeout('媒体下载长时间没有收到数据；原任务编号已保留'),
          this.downloadIdleTimeout
        );
      };
    heartbeat();
    const timer = setTimeout(
      () => timeout('媒体下载超过总时限；原任务编号已保留'),
      this.downloadTotalTimeout
    );
    this.controllers.set(t.id, controller);
    try {
      const addresses = await this.checkMediaUrl(url, controller.signal);
      if (this.stopped || t.status === 'cancelled' || controller.signal.aborted)
        fail('GENERATION_CANCELLED', '已停止本地下载');
      const limit = t.kind === 'image' ? 32 * 1024 * 1024 : 512 * 1024 * 1024;
      if (this.pinnedDownloads)
        return await downloadPinnedMedia(url, {
          addresses,
          headers: { Accept: t.kind === 'image' ? 'image/*' : 'video/*' },
          signal: controller.signal,
          maxBytes: limit,
          onProgress: heartbeat,
          requestImpl: this.downloadRequest,
          allowLocal: this.allowLocalDownloads
        });
      const r = await this.fetch(url, {
        redirect: 'error',
        signal: controller.signal,
        headers: { Accept: t.kind === 'image' ? 'image/*' : 'video/*' }
      });
      if (!r.ok) fail('DOWNLOAD_FAILED', '生成完成，但下载失败；保留任务编号可继续恢复');
      const length = Number(r.headers?.get?.('content-length'));
      if (Number.isFinite(length) && length > limit)
        fail('MEDIA_TOO_LARGE', '生成文件超过本地下载上限');
      let bytes;
      if (r.body?.getReader) {
        const reader = r.body.getReader(),
          chunks = [];
        let total = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            heartbeat();
            total += value.length;
            if (total > limit) {
              await reader.cancel();
              fail('MEDIA_TOO_LARGE', '生成文件超过本地下载上限');
            }
            chunks.push(Buffer.from(value));
          }
        } finally {
          reader.releaseLock();
        }
        bytes = Buffer.concat(chunks);
      } else {
        bytes = Buffer.from(await r.arrayBuffer());
        if (bytes.length > limit) fail('MEDIA_TOO_LARGE', '生成文件超过本地下载上限');
      }
      return bytes;
    } finally {
      clearTimeout(timer);
      clearTimeout(idleTimer);
      controller.abort();
      if (this.controllers.get(t.id) === controller) this.controllers.delete(t.id);
    }
  }
  async receiveOutputs(t, outputs) {
    if (!Array.isArray(outputs) || !outputs.length || outputs.length > 16)
      fail('MEDIA_OUTPUT_MISSING', '渠道没有返回可用媒体产物');
    if (t.status === 'cancelled' || this.stopped) return;
    const urlOutputs = outputs.every(
      (x) => typeof x === 'string' || (!x.b64_json && (x.url || x.video_url || x.image_url))
    )
      ? outputs.map((x) => ({
          url: publicUrl(
            typeof x === 'string' ? x : x.url || x.video_url || x.image_url,
            this.allowLocalDownloads
          )
        }))
      : undefined;
    this.update(t, {
      status: 'downloading',
      progress: 97,
      ...(urlOutputs ? { outputUrls: urlOutputs } : {}),
      message: '生成完成，正在保存到作品素材库'
    });
    const files = [];
    for (let i = 0; i < outputs.length; i++) {
      const out = typeof outputs[i] === 'string' ? { url: outputs[i] } : outputs[i];
      object(out, '生成结果');
      let bytes;
      if (out.file) {
        // Local command-line channels already wrote the media file themselves.
        // Only files inside this task's CLI working directory are accepted.
        const root = path.resolve(this.dir, 'cli');
        const resolved = path.resolve(String(out.file));
        if (resolved !== root && !resolved.startsWith(root + path.sep))
          fail('UNSAFE_OUTPUT_PATH', '命令行通道产物路径无效');
        const stat = fs.statSync(resolved);
        const limit = t.kind === 'image' ? 32 * 1024 * 1024 : 512 * 1024 * 1024;
        if (!stat.isFile() || stat.size <= 0 || stat.size > limit)
          fail('INVALID_MEDIA_CONTENT', '命令行通道产物文件无效或超出大小限制');
        bytes = fs.readFileSync(resolved);
      } else if (out.b64_json) {
        if (
          typeof out.b64_json !== 'string' ||
          out.b64_json.length > 48 * 1024 * 1024 ||
          !/^[A-Za-z0-9+/\s]+=*$/.test(out.b64_json)
        )
          fail('INVALID_MEDIA_CONTENT', '渠道图片 Base64 数据无效');
        bytes = Buffer.from(out.b64_json, 'base64');
      } else bytes = await this.download(out.url || out.video_url || out.image_url, t);
      if (t.status === 'cancelled' || this.stopped) return;
      const ext = mediaExt(bytes, t.kind),
        name = `${t.id}-${i}${ext}`,
        file = path.join(this.filesDir, name),
        tmp = file + '.tmp';
      fs.writeFileSync(tmp, bytes, { mode: 0o600 });
      fs.renameSync(tmp, file);
      files.push({ name, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
      // Journal each finished download so a crash before asset commit can recover it.
      this.update(t, { outputFiles: files, outputCount: outputs.length });
    }
    await this.commitFiles(t);
  }
  commitFiles(t) {
    const previous = this.commitQueues.get(t.projectId) || Promise.resolve();
    const pending = previous.catch(() => {}).then(() => this._commitFiles(t));
    this.commitQueues.set(t.projectId, pending);
    return pending.finally(() => {
      if (this.commitQueues.get(t.projectId) === pending) this.commitQueues.delete(t.projectId);
    });
  }
  async _commitFiles(t) {
    if (t.status === 'cancelled' || this.stopped) return;
    this.assertProviderTaskAccount(t);
    const ids = [...t.assetIds];
    for (const f of t.outputFiles || []) {
      const file = path.join(this.filesDir, f.name);
      if (
        path.dirname(file) !== this.filesDir ||
        !/^[a-f0-9-]+-\d+\.(png|jpg|webp|mp4)$/.test(f.name)
      )
        fail('UNSAFE_OUTPUT_PATH', '生成文件路径无效');
      const actual = await require('./media-file-io.cjs').hashFile(file);
      if (actual !== f.sha256) fail('OUTPUT_INTEGRITY', '生成文件校验失败，请从原渠道任务恢复');
      if (t.kind === 'video') {
        const probe = await this.probeMedia(file, { ffprobePath: this.ffprobePath });
        if (
          !probe.hasVideo ||
          !(probe.width > 0 && probe.height > 0) ||
          !Number.isFinite(probe.duration) ||
          probe.duration <= 0
        )
          fail('INVALID_MEDIA_CONTENT', '渠道返回的视频不可解码或没有有效时长，未标记生成完成');
      }
      if (t.status === 'cancelled' || this.stopped) return;
      this.assertProviderTaskAccount(t);
      const current = this.store.dispatch('project.get', { id: t.projectId });
      if (current.deletedAt) fail('PROJECT_DELETED', '作品已经删除，生成文件仍保留在本地任务目录');
      let asset = current.assets.find((a) => a.sha256 === f.sha256 && a.name === f.name);
      if (!asset) {
        const updated = await this.store.importAssetAsync(t.projectId, file, current.revision, {
          expectedSha256: f.sha256,
          beforeCommit: () => {
            if (this.stopped || t.status === 'cancelled')
              fail('GENERATION_CANCELLED', '素材登记已停止。');
            this.assertProviderTaskAccount(t);
          }
        });
        asset = updated.assets.find((a) => a.name === f.name && a.sha256 === f.sha256);
      }
      if (!asset) fail('ASSET_COMMIT_FAILED', '产物已下载，但素材登记失败');
      if (!ids.includes(asset.id)) ids.push(asset.id);
      this.update(t, { assetIds: ids });
    }
    if (!ids.length || (t.outputCount && (t.outputFiles?.length || 0) < t.outputCount))
      fail('INCOMPLETE_MEDIA_OUTPUT', '仅恢复部分生成产物，请在原渠道任务核对完整结果');
    this.assertProviderTaskAccount(t);
    let message = '产物已保存到当前作品，可用于画布、镜头和剪辑';
    if (t.nodeId) {
      // Read and commit synchronously: do not overwrite edits made while a remote job ran.
      const current = this.store.dispatch('project.get', { id: t.projectId }),
        canvas = copy(current.canvas),
        node = canvas.nodes.find((n) => n.id === t.nodeId);
      if (!node || node.type !== t.kind) message += '；原节点已删除或类型改变，产物保留在素材库';
      else if (!t.initialNodeInstanceId || node.instanceId !== t.initialNodeInstanceId)
        message += '；原节点实例已改变或旧任务缺少实例记录，产物保留在素材库，请手动选择使用';
      else {
        const newer = this.tasks.items
          .slice(this.tasks.items.indexOf(t) + 1)
          .some(
            (x) => x.projectId === t.projectId && x.nodeId === t.nodeId && x.status === 'complete'
          );
        if (newer) message += '；节点已有更新任务产物，本次未覆盖';
        else if ((node.refId || '') !== (t.initialNodeRefId || '') && !ids.includes(node.refId))
          message += '；节点素材已手动更改，本次产物保留在素材库';
        else {
          node.refId = ids[0];
          this.store.dispatch('canvas.save', {
            projectId: t.projectId,
            expectedRevision: current.revision,
            canvas
          });
          message += '，已回写画布节点';
        }
      }
    }
    this.update(t, { status: 'complete', progress: 100, message, completedAt: now(), error: null });
  }
  completeExternal(args) {
    const t = this.task(args.id, args.projectId),
      pending = this.externalCompletions.get(t.id);
    if (pending) {
      if (pending.sourcePath !== args.sourcePath)
        fail('EXTERNAL_COMMIT_BUSY', '此任务正在核验另一份外部文件，请等待结果。');
      return pending.promise;
    }
    const controller = new AbortController(),
      record = { sourcePath: args.sourcePath, promise: null };
    record.promise = Promise.resolve()
      .then(() => this._completeExternal(args, controller.signal))
      .catch((error) => {
        if (!this.stopped && t.status !== 'cancelled' && t.outputFiles?.length)
          this.update(t, {
            status: 'failed',
            error: this.safeError(error),
            message: '外部文件已保存，登记未完成；可恢复本地登记，不会重新生成。'
          });
        throw error;
      })
      .finally(() => {
        if (this.externalCompletions.get(t.id) === record) this.externalCompletions.delete(t.id);
        if (this.controllers.get(t.id) === controller) this.controllers.delete(t.id);
      });
    this.externalCompletions.set(t.id, record);
    this.controllers.set(t.id, controller);
    return record.promise;
  }
  async _completeExternal(args, signal) {
    const t = this.task(args.id, args.projectId);
    if (t.source !== 'external') fail('NOT_EXTERNAL_TASK', '只有外部 Agent 任务能交回本地文件');
    if (t.status === 'complete') return this.publicTask(t);
    if (t.status !== 'waiting_external') fail('TASK_STATE', '该任务当前不能接收文件');
    const file = fs.realpathSync(str(args.sourcePath, '外部产物文件', 32768));
    if (!path.isAbsolute(file) || !fs.statSync(file).isFile())
      fail('INVALID_ASSET_PATH', '外部产物必须为本地文件');
    const stat = fs.statSync(file);
    if (stat.size > (t.kind === 'image' ? 32 : 512) * 1024 * 1024)
      fail('MEDIA_TOO_LARGE', '外部产物超过大小上限');
    const handle = await fs.promises.open(file, 'r');
    let header;
    try {
      header = Buffer.alloc(16);
      const r = await handle.read(header, 0, 16, 0);
      header = header.subarray(0, r.bytesRead);
    } finally {
      await handle.close();
    }
    const ext = mediaExt(header, t.kind),
      name = `${t.id}-0${ext}`,
      dest = path.join(this.filesDir, name),
      temporary = dest + '.' + crypto.randomUUID() + '.tmp';
    try {
      const info = await require('./media-file-io.cjs').scan(file, {
        destination: temporary,
        signal,
        maxBytes: (t.kind === 'image' ? 32 : 512) * 1024 * 1024
      });
      const probe = await this.probeMedia(temporary, { ffprobePath: this.ffprobePath, signal });
      if (
        !probe.hasVideo ||
        !(probe.width > 0 && probe.height > 0) ||
        (t.kind === 'video' && !(Number.isFinite(probe.duration) && probe.duration > 0))
      )
        fail('INVALID_MEDIA_CONTENT', '外部产物无法读取有效画面或时长，未登记为完成。');
      if (t.status !== 'waiting_external' || this.stopped)
        fail('TASK_STATE', '任务状态已改变，未采用迟到外部文件');
      await fs.promises.rename(temporary, dest);
      this.update(t, {
        status: 'downloading',
        outputFiles: [{ name, sha256: info.sha256 }],
        outputCount: 1,
        message: '正在登记外部 Agent 产物'
      });
      await this.commitFiles(t);
      return this.publicTask(t);
    } finally {
      await fs.promises.unlink(temporary).catch(() => {});
    }
  }
  async dispatch(command, args = {}) {
    object(args);
    switch (command) {
      case 'generation.providers.catalog':
        if (!this.getCliActor) return catalog();
        return {
          ...catalog(),
          providers: catalog().providers.filter(
            (p) =>
              !p.cliChannelId ||
              (p.cliChannelId === 'jimeng' && p.kind === 'image') ||
              mediaCliProfiles.profileFor(p.cliChannelId, p.kind)
          )
        };
      case 'generation.providers.list':
        return this.listProviders();
      case 'generation.video.models': {
        const projectId = str(args.projectId, '作品编号', 96, true);
        this.store._get(projectId);
        this.reloadProviders();
        const defaultProviderId = this.mediaDefaults().video;
        const providers = [...(this.creditModels?.canUsePersonal() === false ? [] : this.providers.items), ...(this.creditModels?.choices('video') || [])]
          .filter((provider) => provider.kind === 'video' && this.visibleProvider(provider))
          .map((provider) => {
            const preset = PRESETS.find((item) => item.id === provider.vendorId);
            return {
              id: provider.id,
              model: provider.model,
              channel: provider.cliChannelId || provider.vendorId,
              label: provider.creditModel ? '月卡积分 · ' + provider.name : preset?.name || provider.vendorId,
              capabilities: copy(this.videoCapabilities(provider) || { modes: preset?.modes || [] })
            };
          });
        return { projectId, defaultProviderId: providers.some((p) => p.id === defaultProviderId) ? defaultProviderId : '', providers };
      }
      case 'generation.providers.enableLegacyVideo':
        return this.enableLegacyVideo(args);
      case 'generation.accounts.save':
        return this.saveAccount(args);
      case 'generation.accounts.remove':
        return this.removeAccount(args);
      case 'generation.providers.save':
        return this.saveProvider(args);
      case 'generation.providers.remove': {
        if (creditCatalog.creditModel(args.id)) fail('INVALID_MEDIA_MODEL', '月卡型号由套餐管理。');
        this.reloadProviders({ forMutation: true });
        const p = this.provider(args.id);
        if (this.tasks.items.some((t) => t.providerId === p.id && BUSY.has(t.status)))
          fail('PROVIDER_BUSY', '该模型还有未完成任务，不能删除');
        const items = this.providers.items.filter((x) => x.id !== p.id),
          defaults = { ...this.providers.defaults };
        if (defaults[p.kind] === p.id)
          defaults[p.kind] = items.find((x) => x.kind === p.kind)?.id || '';
        const config = { ...this.providers, items, defaults };
        this.write('providers.json', config);
        this.providers = config;
        return { removed: true };
      }
      case 'generation.providers.models':
        return this.models(args);
      case 'cli.channels.catalog':
        return { channels: require('./cli-channel-catalog.cjs').CHANNELS.map((c) => ({ ...c })) };
      case 'cli.channels.probe': {
        return this.probeCliConnection(args);
      }
      case 'cli.channels.credits':
      case 'cli.channels.auth': {
        const provider = this.provider(args.id || args.providerId);
        const check = command === 'cli.channels.credits' ? cliChannels.credits : cliChannels.auth;
        return this.checkCliConnection(provider, this.cliSecret(provider), check);
      }
      case 'generation.providers.test': {
        const p = this.provider(args.id || args.providerId);
        if (p.protocol === 'autodl') {
          this.secret(p);
          return {
            ok: false,
            validationOnly: true,
            message:
              '配置可读取；AutoDL 无通用无费模型探测接口，未提交生成，尚未验证令牌或工作流权限。'
          };
        }
        const m = await this.models({ id: p.id });
        if (m.validationOnly)
          return {
            ok: false,
            status: 'information',
            validationOnly: true,
            authenticated: false,
            message: m.message
          };
        return {
          ok: true,
          authenticated: !!m.authenticated,
          modelPermissionsVerified: false,
          modelVisible: m.models.some((m) => m.id === p.model),
          message: m.authenticated
            ? m.message
            : '模型列表接口已连通；实际生成权限需以生成任务结果为准。'
        };
      }
      case 'generation.start':
        return this.start(args);
      case 'generation.video.confirmCanvas': {
        if (
          typeof args.projectId !== 'string' ||
          !args.projectId ||
          Object.keys(args).some((key) => !['projectId', 'id', 'canvasQuote'].includes(key))
        )
          fail('INVALID_VIDEO_REQUEST', '请确认当前作品的视频任务和积分报价。');
        const task = this.task(args.id, args.projectId);
        if (!task.standaloneVideo) fail('GENERATION_NOT_FOUND', '请在镜头任务中处理这项视频。');
        if (this.store.dispatch('project.get', { id: task.projectId }).deletedAt)
          fail('PROJECT_DELETED', '作品已在回收站，未提交视频。');
        return this.confirmCanvas(task, args.canvasQuote);
      }
      case 'generation.trial.quote':
        return this.quoteCliTrial(args);
      case 'generation.trial.start':
        return this.startCliTrial(args);
      case 'generation.get': {
        if ('retryPersistence' in args && !isLocalPersistenceSaveRequest('generation.get', args))
          fail(
            'GENERATION_PERSISTENCE_REQUEST',
            '仅保存任务记录须明确当前作品与任务，不能混入查询或其他操作。'
          );
        const t = this.task(args.id, args.projectId);
        if (args.refresh && this.creditModels?.canUsePersonal() === false &&
            !creditCatalog.creditModel(t.providerId, t.kind))
          fail('MEMBERSHIP_REQUIRED', '查询自配渠道的远端任务需要软件权益。');
        if (args.retryPersistence === true) {
          this.retryTaskPersistence(t);
          return this.publicTask(t);
        }
        if (args.refresh && t.persistenceError)
          fail(
            'GENERATION_PERSISTENCE_ERROR',
            '本机任务记录尚未可靠保存，请先重试保存，再选择查询原任务。'
          );
        if (args.refresh && t.status === 'submission_unknown' && creditCatalog.creditModel(t.providerId) && this.creditModels) {
          this.assertProviderTaskAccount(t);
          const original = await this.creditModels.receipt(t.id);
          this.assertProviderTaskAccount(t);
          if (original.requestId !== t.id || original.model !== t.model)
            fail('CREDIT_MODEL_RECEIPT', '回执与这项任务不符。');
          if (original.result?.data) await this.receiveOutputs(t, original.result.data);
          else if (original.state === 'rejected') this.update(t, { status: 'failed', message: '供应商未受理，预留积分已退回。' });
          return this.publicTask(t);
        }
        if (
          args.refresh &&
          (t.remoteId || t.outputUrls?.length || t.outputFiles?.length) &&
          (['processing', 'failed', 'interrupted'].includes(t.status) ||
            (args.resumeCancelled === true && t.status === 'cancelled'))
        ) {
          this.update(t, { status: 'processing', error: null });
          this.launch(t, true);
        }
        if (
          args.refresh &&
          t.kind === 'video' &&
          t.source === 'provider' &&
          ['interrupted', 'failed'].includes(t.status) &&
          t.submissionAttempts === 0 &&
          !t.remoteId
        ) {
          this.update(t, {
            status: 'queued',
            error: null,
            message: '继续已保存且尚未提交的视频任务'
          });
          this.launch(t, false);
        }
        return this.publicTask(t);
      }
      case 'generation.list':
        return {
          tasks: this.tasks.items
            .filter(
              (t) =>
                managedTask(t) &&
                this.ownsCliTask(t) &&
                (!args.projectId || t.projectId === args.projectId)
            )
            .slice(-500)
            .reverse()
            .map((t) => this.publicTask(t))
        };
      case 'generation.cancel': {
        const t = this.task(args.id, args.projectId);
        this.saveStoppedTasks(this.stopTasks([t]));
        return this.publicTask(t);
      }
      case 'generation.completeExternal':
        return this.completeExternal(args);
      default:
        fail('UNKNOWN_GENERATION_COMMAND', '未知媒体生成命令');
    }
  }
  async idle() {
    while (this.workers.size || this.externalCompletions.size)
      await Promise.allSettled([
        ...this.workers.values(),
        ...[...this.externalCompletions.values()].map((r) => r.promise)
      ]);
  }
  close() {
    if (this.stopped) return;
    this.stopped = true;
    for (const { controller } of this.cliRequests) controller.abort();
    for (const c of this.controllers.values()) c.abort();
    if (this.pendingProgress) this.persistTasks();
  }
}
module.exports = {
  GenerationService,
  normalizeBase,
  publicUrl,
  mediaExt,
  resolveImageSize,
  BUSY,
  TERMINAL
};
