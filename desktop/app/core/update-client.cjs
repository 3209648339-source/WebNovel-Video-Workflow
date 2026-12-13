'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const UPDATE_COMMANDS = [
  'update.status',
  'update.check',
  'update.download',
  'update.startup',
  'update.defer'
];
const { RELEASE_BASE, LEGACY_RELEASE_BASE } = require('./membership-origin.cjs');
function signedPackageUrlMatches(url, name) {
  return url === RELEASE_BASE + name || url === LEGACY_RELEASE_BASE + name;
}
function verifiedPackageName(payload) {
  // Call only after verifyManifest accepted the exact origin, filename and architecture.
  return payload.url.slice(payload.url.lastIndexOf('/') + 1);
}
function verifiedPackageDownloadUrl(payload) {
  // Historical signed manifests can still list the retired release origin.
  return RELEASE_BASE + verifiedPackageName(payload);
}
const CACHED_PACKAGE = /^(?:Shengjiang-Studio|REIGNIX)-(\d+\.\d+\.\d+)-Setup\.exe$/;
const PARTIAL_PACKAGE =
  /^(?:Shengjiang-Studio|REIGNIX)-\d+\.\d+\.\d+-Setup\.exe\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.part$/;
const CACHED_MAC_PACKAGE = /^REIGNIX-(\d+\.\d+\.\d+)-mac-(arm64|x64)\.dmg$/;
const PARTIAL_MAC_PACKAGE =
  /^REIGNIX-\d+\.\d+\.\d+-mac-(arm64|x64)\.dmg\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.part$/;
// A normal download has a 15-minute timeout. A day also protects a recent
// download from another process using the same storage directory.
const PARTIAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
function newer(a, b) {
  const aa = a.split('.').map(Number),
    bb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (aa[i] !== bb[i]) return aa[i] > bb[i];
  }
  return false;
}
function verifyManifest(
  raw,
  publicKey,
  currentVersion,
  { allowCurrent = false, allowOlder = false, allowExpired = false, platform = 'win32', arch } = {}
) {
  if (!raw?.payload || typeof raw.signature !== 'string')
    fail('UPDATE_SIGNATURE', '更新清单缺少签名。');
  const p = raw.payload;
  if (
    !crypto.verify(
      null,
      Buffer.from(JSON.stringify(p)),
      publicKey,
      Buffer.from(raw.signature, 'base64')
    )
  )
    fail('UPDATE_SIGNATURE', '更新签名校验失败，未下载或安装。');
  if (
    typeof p.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(p.version) ||
    !p.version.split('.').every((x) => Number.isSafeInteger(Number(x))) ||
    (!allowOlder &&
      !(allowCurrent && p.version === currentVersion) &&
      !newer(p.version, currentVersion))
  )
    fail('UPDATE_VERSION', '此更新版本不高于当前版本。');
  if (
    p.productVersion !== undefined &&
    (typeof p.productVersion !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(p.productVersion) ||
      !p.productVersion.split('.').every((part) => Number.isSafeInteger(Number(part))))
  )
    fail('UPDATE_MANIFEST', '更新清单的产品版本格式不正确。');
  const matchesTarget = platform === 'darwin'
    ? ['arm64', 'x64'].includes(arch) && p.platform === 'darwin' && p.arch === arch &&
      signedPackageUrlMatches(p.url, `REIGNIX-${p.version}-mac-${arch}.dmg`)
    : platform === 'win32' && p.platform === undefined && p.arch === undefined &&
      [`Shengjiang-Studio-${p.version}-Setup.exe`, `REIGNIX-${p.version}-Setup.exe`].some(
        (name) => signedPackageUrlMatches(p.url, name)
      );
  if (
    !matchesTarget ||
    !Number.isSafeInteger(p.size) ||
    p.size <= 0 ||
    p.size > 1024 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(p.sha256) ||
    !Number.isFinite(Date.parse(p.expiresAt)) ||
    (!allowExpired && Date.parse(p.expiresAt) <= Date.now())
  )
    fail('UPDATE_MANIFEST', '更新清单的地址、大小、校验或有效期不正确。');
  return p;
}
const samePackage = (a, b) =>
  !!a &&
  !!b &&
  ['version', 'url', 'size', 'sha256'].every((key) => a[key] === b[key]) &&
  (a.productVersion || a.version) === (b.productVersion || b.version);
async function readManifest(response, request) {
  const limit = 16384,
    tooLarge = () => {
      request.cancel();
      fail('UPDATE_MANIFEST_SIZE', '更新清单超过16KB安全上限，已停止接收。');
    };
  if (Number(response.headers?.get?.('content-length')) > limit) tooLarge();
  const chunks = [];
  let size = 0;
  const accept = (data) => {
    const chunk = Buffer.from(data);
    size += chunk.length;
    if (size > limit) tooLarge();
    chunks.push(chunk);
  };
  if (response.body?.[Symbol.asyncIterator]) {
    for await (const data of response.body) accept(data);
    return Buffer.concat(chunks).toString('utf8');
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        accept(next.value);
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      try {
        await reader.cancel();
      } catch {}
      reader.releaseLock?.();
    }
  }
  // Native fetch responses always provide Headers and a streaming body. Never
  // buffer an unsupported real network response. Headerless text adapters are
  // trusted in-process test/embedding objects, not an HTTP response path.
  if (response.headers)
    fail('UPDATE_MANIFEST_STREAM', '更新服务没有提供可限量读取的响应，未缓冲未知大小的清单。');
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > limit) tooLarge();
  return text;
}
class UpdateService {
  constructor({
    dataDir,
    resolvePackageDirectory,
    version,
    updateVersion,
    fetchImpl = fetch,
    publicKey,
    checkOnly = false,
    platform = process.platform === 'darwin' ? 'darwin' : 'win32',
    arch = process.arch
  } = {}) {
    this.diskImage = platform === 'darwin';
    if (this.diskImage && !['arm64', 'x64'].includes(arch))
      fail('UPDATE_PLATFORM', '当前 Mac 芯片不支持此更新通道。');
    this.updateTarget = { platform, arch };
    this.manifestName = this.diskImage ? `latest-mac-${arch}.json` : 'latest.json';
    this.dir = this.diskImage ? path.join(dataDir, 'updates', `mac-${arch}`) : path.join(dataDir, 'updates');
    this.cacheDirectories = new Map();
    this.checkCacheDirectory(this.dir, true);
    this.resolvePackageDirectory = resolvePackageDirectory;
    this.checkOnly = checkOnly;
    const metadata = require('../../package.json');
    this.version = version ?? metadata.version;
    // Explicit versions keep the legacy embedding/test contract. Packaged clients
    // use a monotonic update identity while the product's version starts anew.
    this.updateVersion =
      updateVersion ?? (version === undefined ? metadata.updateVersion : version) ?? this.version;
    this.fetch = fetchImpl;
    this.publicKey =
      publicKey || (fs.existsSync(path.join(__dirname, 'release-public-key.pem'))
        ? fs.readFileSync(path.join(__dirname, 'release-public-key.pem'), 'utf8') : null);
    this.state = { status: 'idle', currentVersion: this.version };
    this.signed = null;
    this.file = null;
    this.busy = false;
    this.checkTask = null;
    this.downloadFlight = null;
    this.closed = false;
    this.controllers = new Set();
    this.pending = new Set();
    this.receipt = path.join(this.dir, 'ready.json');
    this.decisionFile = path.join(this.dir, 'deferred.json');
    this.startupId = crypto.randomUUID();
    this.deferral = null;
    this.startupTask = null;
    this.startupDone = false;
    this.autoInstallRequested = false;
    this.autoAttemptStopped = false;
    this.restoreTask = this.tracked(async () => {
      if (this.checkOnly) return;
      if (!this.diskImage) {
        this.restoreDeferral();
        this.restoreInstallAttempt();
      }
      await this.restoreReady();
    });
    this.restoreTask.catch(() => {});
    this.cacheCleanupTask = this.restoreTask
      .then(() => {
        if (!this.checkOnly) return this.tracked(() => this.pruneInstalledPackages());
      })
      .catch(() => {});
  }
  verify(raw, options) {
    return verifyManifest(raw, this.publicKey, this.updateVersion, { ...options, ...this.updateTarget });
  }
  snapshot() {
    const payload = this.signed?.payload || this.deferral?.signed.payload;
    const due = !!this.deferral && this.deferral.deferredInStartup !== this.startupId;
    const autoInstall =
      due &&
      this.autoInstallRequested &&
      !this.autoAttemptStopped &&
      ['available', 'downloading', 'ready'].includes(this.state.status);
    return {
      ...this.state,
      ...(this.diskImage ? { installMode: 'disk_image' } : {}),
      ...(payload ? { productVersion: payload.productVersion || payload.version } : {}),
      ...(this.installError ? { installError: this.installError } : {}),
      packageSha256: this.signed?.payload?.sha256 || null,
      ...(!this.state.version && this.deferral
        ? { version: this.deferral.signed.payload.version }
        : {}),
      deferred: this.deferral
        ? {
            version: this.deferral.signed.payload.version,
            ...(this.deferral.signed.payload.productVersion
              ? { productVersion: this.deferral.signed.payload.productVersion }
              : {}),
            due,
            scheduledFor: 'next_start'
          }
        : null,
      autoInstall,
      startupAction: autoInstall
        ? 'auto_install'
        : this.installError
          ? 'retry'
          : this.deferral && !due
            ? 'deferred'
            : this.state.status === 'failed'
              ? 'retry'
              : ['available', 'ready'].includes(this.state.status)
                ? 'prompt'
                : 'none',
      ...(this.decisionError ? { decisionError: this.decisionError } : {})
    };
  }
  restoreInstallAttempt() {
    const file = path.join(this.dir, 'install-attempt.json');
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error('invalid');
      const attempt = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        attempt.schema !== 'reignix.update-install-attempt.v1' ||
        !/^\d+\.\d+\.\d+$/.test(attempt.version) ||
        !/^[a-f0-9]{64}$/.test(attempt.sha256) ||
        !Number.isFinite(Date.parse(attempt.startedAt))
      )
        throw Error('invalid');
      if (!newer(attempt.version, this.updateVersion)) {
        fs.unlinkSync(file);
        return;
      }
      this.installError = '上次更新安装尚未生效，资料仍保留。请重新下载安装或手动重试。';
      this.autoAttemptStopped = true;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.installError = '上次更新安装记录无法核对，已停止自动安装，请检查后重试。';
        this.autoAttemptStopped = true;
      }
    }
  }
  recordInstallAttempt(expected) {
    this.active();
    const choice = require('./update-install.cjs').installChoice(expected);
    if (
      choice.version !== this.signed?.payload?.version ||
      choice.sha256 !== this.signed?.payload?.sha256
    )
      fail('UPDATE_VERSION_CHANGED', '安装版本已变化，未记录其他包为已安装。');
    const file = path.join(this.dir, 'install-attempt.json'),
      temp = file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(
        temp,
        JSON.stringify({
          schema: 'reignix.update-install-attempt.v1',
          version: choice.version,
          sha256: choice.sha256,
          startedAt: new Date().toISOString()
        }),
        { mode: 0o600 }
      );
      fs.renameSync(temp, file);
      this.installError = null;
      delete this.state.installError;
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  async pruneInstalledPackages() {
    let count = 0,
      bytes = 0,
      failed = false;
    const dirs = new Set([this.dir]),
      staleBefore = Date.now() - PARTIAL_MAX_AGE_MS;
    try {
      const existingPackageDir =
        this.packageDir || (await this.resolvePackageDirectory?.({ create: false }));
      if (existingPackageDir) dirs.add(existingPackageDir);
    } catch {
      failed = true;
    }
    for (const dir of dirs) {
      let entries;
      try {
        this.active();
        this.checkCacheDirectory(dir);
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (error.code !== 'ENOENT') failed = true;
        continue;
      }
      for (const item of entries) {
        const installed = this.diskImage
          ? CACHED_MAC_PACKAGE.exec(item.name)
          : CACHED_PACKAGE.exec(item.name),
          partial = this.diskImage
            ? PARTIAL_MAC_PACKAGE.exec(item.name)?.[1] === this.updateTarget.arch
            : PARTIAL_PACKAGE.test(item.name);
        if (this.diskImage && installed && installed[2] !== this.updateTarget.arch) continue;
        if (!item.isFile() || item.isSymbolicLink()) continue;
        if (!partial && (!installed || newer(installed[1], this.updateVersion))) continue;
        const file = path.join(dir, item.name);
        if (file === this.file || signedPackageUrlMatches(this.deferral?.signed?.payload?.url, item.name))
          continue;
        try {
          const stat = await fs.promises.lstat(file);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          if (partial && (stat.mtimeMs > staleBefore || this.downloadFlight || this.busy)) continue;
          this.active();
          this.checkCacheDirectory(dir);
          await fs.promises.unlink(file);
          count++;
          bytes += stat.size;
        } catch (error) {
          if (error.code !== 'ENOENT') failed = true;
        }
      }
    }
    this.cacheCleanup = { removedFiles: count, removedBytes: bytes, ...(failed ? { failed } : {}) };
  }
  persistDeferral(record) {
    const temp = this.decisionFile + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(record), { mode: 0o600 });
      fs.renameSync(temp, this.decisionFile);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    this.deferral = record;
  }
  clearDeferral() {
    try {
      fs.unlinkSync(this.decisionFile);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    this.deferral = null;
    this.autoInstallRequested = false;
  }
  restoreDeferral() {
    try {
      const stat = fs.statSync(this.decisionFile);
      if (stat.size > 32768) throw Error('oversized');
      const record = JSON.parse(fs.readFileSync(this.decisionFile, 'utf8'));
      if (
        record.schema !== 1 ||
        record.choice !== 'next_start' ||
        typeof record.deferredInStartup !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(record.deferredInStartup)
      )
        throw Error('invalid decision');
      const p = this.verify(record.signed, {
        allowCurrent: true,
        allowOlder: true,
        allowExpired: true
      });
      if (!newer(p.version, this.updateVersion)) {
        this.clearDeferral();
        return;
      }
      this.deferral = record;
    } catch (e) {
      if (e.code !== 'ENOENT') {
        this.decisionError = '已保存的更新计划无法验证，已停止自动安装；请重新检查更新。';
        try {
          this.clearDeferral();
        } catch {}
      }
    }
  }
  async defer(args = {}) {
    await this.restoreTask;
    this.active();
    if (this.diskImage) return this.snapshot();
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).some((k) => k !== 'version')
    )
      fail('UPDATE_DEFER_ARGUMENT', '请为当前显示的版本选择稍后更新。');
    const signed = this.signed || this.deferral?.signed;
    if (!signed) fail('UPDATE_NOT_AVAILABLE', '当前没有可安排的已签名更新。');
    const p = this.verify(signed, { allowExpired: true });
    if (args.version !== p.version)
      fail('UPDATE_VERSION_CHANGED', '更新版本已变化，请查看新版本后重新选择。');
    this.persistDeferral({
      schema: 1,
      choice: 'next_start',
      deferredInStartup: this.startupId,
      chosenAt: new Date().toISOString(),
      signed: JSON.parse(JSON.stringify(signed))
    });
    this.autoInstallRequested = false;
    this.autoAttemptStopped = true;
    return this.snapshot();
  }
  startup() {
    if (this.startupDone) return this.tracked(() => this.snapshot());
    if (this.startupTask) return this.startupTask;
    const task = this.tracked(() => this.startupWork());
    this.startupTask = task;
    task.then(
      () => {
        this.startupDone = true;
        this.startupTask = null;
      },
      () => {
        this.startupDone = true;
        this.startupTask = null;
      }
    );
    return task;
  }
  async startupWork() {
    await this.restoreTask;
    this.active();
    if (this.installError) return this.snapshot();
    try {
      const decision = this.deferral,
        due = decision && decision.deferredInStartup !== this.startupId;
      if (!due) {
        if (!decision) await this.check();
        return this.snapshot();
      }
      // A prior explicit choice covers this exact signed package, never a silently
      // substituted version or installer. Cached valid bytes also work offline.
      let signed = decision.signed;
      try {
        this.verify(signed);
      } catch {
        await this.check();
        if (!this.deferral || !samePackage(this.signed?.payload, decision.signed.payload))
          return this.snapshot();
        signed = this.signed;
        this.persistDeferral({ ...decision, signed });
      }
      this.active();
      this.verify(signed);
      if (!(this.state.status === 'ready' && samePackage(this.signed?.payload, signed.payload))) {
        this.signed = signed;
        this.file = null;
        const p = signed.payload;
        this.state = {
          status: 'available',
          currentVersion: this.version,
          version: p.version,
          bytes: p.size,
          notes: String(p.notes || '').slice(0, 3000)
        };
      }
      this.autoInstallRequested = true;
      this.autoAttemptStopped = false;
      if (this.state.status !== 'ready') await this.dispatch('update.download');
      return this.snapshot();
    } catch (e) {
      if (this.closed) throw e;
      this.autoAttemptStopped = true;
      if (this.state.status !== 'failed')
        this.state = {
          ...this.state,
          status: 'failed',
          error: e.code ? e.message : '更新暂未完成，请稍后重试。'
        };
      return this.snapshot();
    }
  }
  installFailed(error) {
    this.autoAttemptStopped = true;
    this.autoInstallRequested = false;
    this.state = { ...this.state, installError: error?.message || '更新安装暂未完成，请重试。' };
    return this.snapshot();
  }
  // Persist only the signed public manifest, never an executable path supplied by
  // disk. A restart must verify both the signature and the complete package again.
  saveReady(raw) {
    const temp = this.receipt + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(raw), { mode: 0o600 });
      fs.renameSync(temp, this.receipt);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
  clearReady() {
    try {
      fs.unlinkSync(this.receipt);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  async restoreReady() {
    try {
      const meta = await fs.promises.stat(this.receipt);
      if (meta.size > 16384) fail('UPDATE_MANIFEST_SIZE', '已保存的更新清单过大。');
      const raw = JSON.parse(await fs.promises.readFile(this.receipt, 'utf8')),
        p = this.verify(raw),
        name = verifiedPackageName(p);
      // The previous version may already have verified a download in the profile.
      // Retain it through this change without moving bytes or rewriting its receipt.
      let file = path.join(this.dir, name);
      if (!fs.existsSync(file)) file = path.join(this.packageDirectory(), name);
      this.checkCacheDirectory(path.dirname(file));
      const stat = await fs.promises.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== p.size)
        fail('UPDATE_HASH', '已下载的更新包大小已变化。');
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(file)) {
        this.active();
        this.checkCacheDirectory(path.dirname(file));
        hash.update(chunk);
      }
      this.active();
      this.checkCacheDirectory(path.dirname(file));
      if (hash.digest('hex') !== p.sha256) fail('UPDATE_HASH', '已下载的更新包校验失败。');
      this.signed = raw;
      this.file = file;
      this.state = {
        status: 'ready',
        currentVersion: this.version,
        version: p.version,
        bytes: p.size,
        downloadedBytes: p.size,
        notes: String(p.notes || '').slice(0, 3000),
        restored: true
      };
    } catch (e) {
      if (this.closed) throw e;
      // Invalid, expired, already-installed, partial or missing cached downloads
      // never become installable. Leave installer bytes for a later safe retry.
      try {
        this.clearReady();
      } catch {}
    }
  }
  active() {
    if (this.closed) fail('UPDATE_CLOSED', '软件正在关闭，已停止更新下载。');
    this.checkCacheDirectory(this.dir);
  }
  packageDirectory() {
    this.packageDir ??= this.resolvePackageDirectory?.() || this.dir;
    return this.packageDir;
  }
  checkCacheDirectory(dir, create = false) {
    if (create && !this.cacheDirectories.has(dir)) fs.mkdirSync(dir, { recursive: true });
    const stat = fs.lstatSync(dir),
      identity = this.cacheDirectories.get(dir);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (identity && (stat.dev !== identity.dev || stat.ino !== identity.ino)) ||
      fs.realpathSync(dir).toLowerCase() !== path.resolve(dir).toLowerCase()
    )
      fail('UPDATE_CACHE_PATH', '更新缓存目录已变化，已停止读写和清理。');
    if (!identity) this.cacheDirectories.set(dir, { dev: stat.dev, ino: stat.ino });
  }
  tracked(fn) {
    const task = Promise.resolve().then(() => {
      this.active();
      return fn();
    });
    this.pending.add(task);
    task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task)
    );
    return task;
  }
  request(ms) {
    this.active();
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), ms);
    timer.unref?.();
    this.controllers.add(controller);
    return {
      signal: controller.signal,
      cancel: () => controller.abort(),
      finish: () => {
        clearTimeout(timer);
        controller.abort();
        this.controllers.delete(controller);
      }
    };
  }
  close() {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
    return Promise.allSettled([...this.pending]);
  }
  check() {
    if (this.checkTask) return this.checkTask;
    if (this.busy || (this.downloadFlight && this.signed))
      return this.tracked(() => this.snapshot());
    const task = this.tracked(() => this.checkWork());
    this.checkTask = task;
    const clear = () => {
      if (this.checkTask === task) this.checkTask = null;
    };
    task.then(clear, clear);
    return task;
  }
  async checkWork() {
    if (!this.publicKey) fail('UPDATE_NOT_CONFIGURED', '当前构建未配置更新验签公钥。');
    await this.restoreTask;
    this.active();
    const previous = { state: { ...this.state }, signed: this.signed, file: this.file };
    const wasReady = previous.state.status === 'ready' && !!previous.file && !!previous.signed;
    this.state = wasReady
      ? { ...this.state, checking: true }
      : { status: 'checking', currentVersion: this.version };
    const request = this.request(20000);
    try {
      const r = await this.fetch(RELEASE_BASE + this.manifestName, {
        redirect: 'error',
        signal: request.signal
      });
      this.active();
      if (!r.ok) throw 0;
      const content = await readManifest(r, request);
      this.active();
      const raw = JSON.parse(content);
      // An unsigned empty feed cannot establish that the installed version is
      // current. Withdraw cached readiness without treating a server error as news.
      if (raw.available === false) {
        this.clearReady();
        this.signed = null;
        this.file = null;
        this.autoAttemptStopped = true;
        this.state = {
          status: this.diskImage ? 'unavailable' : 'failed',
          currentVersion: this.version,
          ...(this.diskImage ? {} : { error: '更新服务器未提供可验证的版本信息，请稍后重试。' })
        };
        return this.snapshot();
      }
      const p = this.verify(raw, {
        allowCurrent: true,
        allowOlder: true
      });
      if (this.deferral) {
        if (samePackage(p, this.deferral.signed.payload))
          this.persistDeferral({ ...this.deferral, signed: raw });
        else this.clearDeferral();
      }
      if (!newer(p.version, this.updateVersion)) {
        this.clearReady();
        this.signed = null;
        this.file = null;
        this.state = {
          status: 'up_to_date',
          currentVersion: this.version,
          publicVersion: p.version,
          publicProductVersion: p.productVersion || p.version,
          aheadOfPublic: p.version !== this.updateVersion
        };
        return this.snapshot();
      }
      const keepReady = wasReady && samePackage(previous.signed?.payload, p);
      if (keepReady) this.saveReady(raw);
      else this.clearReady();
      this.signed = raw;
      this.file = keepReady ? previous.file : null;
      this.state = {
        status: keepReady ? 'ready' : 'available',
        currentVersion: this.version,
        version: p.version,
        bytes: p.size,
        notes: String(p.notes || '').slice(0, 3000),
        ...(keepReady ? { downloadedBytes: p.size } : {})
      };
      return this.snapshot();
    } catch (e) {
      if (this.closed) {
        this.signed = null;
        this.file = null;
        this.state = { status: 'cancelled', currentVersion: this.version };
        this.active();
      }
      const message = e?.code ? e.message : '更新服务器暂时无法连接，请稍后再试。';
      if (wasReady) {
        this.signed = previous.signed;
        this.file = previous.file;
        this.state = { ...previous.state, checking: false, checkError: message };
      } else {
        this.signed = null;
        this.file = null;
        this.state = { status: 'failed', currentVersion: this.version, error: message };
      }
      fail(e?.code || 'UPDATE_NETWORK', message);
    } finally {
      request.finish();
    }
  }
  download() {
    if (this.downloadFlight) return this.downloadFlight;
    const task = this.tracked(() => this.downloadWork());
    this.downloadFlight = task;
    const clear = () => {
      if (this.downloadFlight === task) this.downloadFlight = null;
    };
    task.then(clear, clear);
    return task;
  }
  async downloadWork() {
    let request, fd, temp, dir;
    try {
      await this.restoreTask;
      this.active();
      if (this.checkTask) await this.checkTask;
      else if (!this.signed) await this.check();
      this.active();
      if (!this.signed) return this.snapshot();
      const p = this.verify(this.signed);
      dir = this.packageDirectory();
      this.checkCacheDirectory(dir, true);
      const name = verifiedPackageName(p);
      const file = path.join(dir, name);
      temp = file + '.' + crypto.randomUUID() + '.part';
      this.busy = true;
      this.file = null;
      this.state = {
        status: 'downloading',
        currentVersion: this.version,
        version: p.version,
        bytes: p.size,
        notes: String(p.notes || '').slice(0, 3000),
        downloadedBytes: 0
      };
      request = this.request(15 * 60000);
      const r = await this.fetch(verifiedPackageDownloadUrl(p), {
        redirect: 'error',
        signal: request.signal
      });
      this.active();
      this.checkCacheDirectory(dir);
      if (!r.ok || !r.body) fail('UPDATE_DOWNLOAD', '无法下载更新包。');
      fd = fs.openSync(temp, 'wx', 0o600);
      const hash = crypto.createHash('sha256');
      let size = 0;
      for await (const raw of r.body) {
        this.active();
        const chunk = Buffer.from(raw);
        size += chunk.length;
        if (size > p.size) fail('UPDATE_SIZE', '下载大小超过签名清单，更新已拒绝。');
        hash.update(chunk);
        fs.writeSync(fd, chunk);
        this.state.downloadedBytes = size;
      }
      this.active();
      this.checkCacheDirectory(dir);
      fs.closeSync(fd);
      fd = null;
      if (size !== p.size || hash.digest('hex') !== p.sha256)
        fail('UPDATE_HASH', '更新包校验失败，未安装。');
      fs.renameSync(temp, file);
      this.saveReady(this.signed);
      this.file = file;
      this.state = { ...this.state, status: 'ready', downloadedBytes: size };
      return this.snapshot();
    } catch (e) {
      this.autoAttemptStopped = true;
      this.state = {
        ...this.state,
        status: this.closed ? 'cancelled' : 'failed',
        error: this.closed
          ? '软件关闭，已停止下载。'
          : e.code
            ? e.message
            : '网络连接中断，请重试。'
      };
      if (this.closed) this.active();
      throw e;
    } finally {
      request?.finish();
      if (fd !== undefined && fd !== null) fs.closeSync(fd);
      if (temp) {
        try {
          this.checkCacheDirectory(dir);
          if (fs.existsSync(temp)) fs.unlinkSync(temp);
        } catch {}
      }
      this.busy = false;
    }
  }
  async prepareInstall(expected) {
    await this.restoreTask;
    this.active();
    if (this.checkOnly) fail('DEVELOPER_INSTALL_REQUIRED', '本机开发者版请使用开发者安装包更新。');
    if (!this.file || this.state.status !== 'ready')
      fail('UPDATE_NOT_READY', '请先下载并校验更新包。');
    const file = this.file,
      signed = this.signed;
    // Native installation always supplies its displayed package and intent. This
    // runs inside the Host installation lock, before and after asynchronous hash.
    const assertChoice = () => {
      if (expected !== undefined) {
        const choice = require('./update-install.cjs').installChoice(expected);
        if (
          choice.version !== signed?.payload?.version ||
          choice.sha256 !== signed?.payload?.sha256
        )
          fail('UPDATE_VERSION_CHANGED', '更新包已经变化，请重新确认要安装的版本。');
        if (choice.automatic && !this.snapshot().autoInstall)
          fail('UPDATE_AUTO_STOPPED', '本次自动更新已停止，请重新确认安装或稍后更新。');
      }
    };
    assertChoice();
    try {
      const p = this.verify(signed);
      await this.verifyInstallFile(file, p.sha256, p.size);
      if (
        this.file !== file ||
        this.state.status !== 'ready' ||
        this.signed?.payload?.sha256 !== p.sha256
      )
        fail('UPDATE_NOT_READY', '更新清单已变化，请重新确认更新包。');
      assertChoice();
      return file;
    } catch (e) {
      if (this.file === file && this.signed === signed && this.state.status === 'ready') {
        try {
          this.clearReady();
        } catch {}
        this.file = null;
        this.state = {
          ...this.state,
          status: 'failed',
          error: e.code?.startsWith('UPDATE_') ? e.message : '本地更新包不可用，请重新下载。'
        };
      }
      throw e;
    }
  }
  async verifyInstallFile(file, sha256, size) {
    const dir = path.dirname(file);
    this.checkCacheDirectory(dir);
    const reject = () => fail('UPDATE_HASH', '安装前校验失败，更新包可能已变化。');
    const initial = fs.lstatSync(file);
    if (
      !initial.isFile() ||
      initial.isSymbolicLink() ||
      (size !== undefined && initial.size !== size)
    )
      reject();
    const sameFile = (stat) =>
      stat.isFile() &&
      !stat.isSymbolicLink() &&
      stat.dev === initial.dev &&
      stat.ino === initial.ino &&
      stat.size === initial.size &&
      stat.mtimeMs === initial.mtimeMs &&
      stat.ctimeMs === initial.ctimeMs;
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY);
    try {
      if (!sameFile(await handle.stat())) reject();
      const digest = crypto.createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
      this.checkCacheDirectory(dir);
      if (!sameFile(fs.lstatSync(file)) || digest.digest('hex') !== sha256) reject();
    } finally {
      await handle.close();
    }
  }
  async dispatch(command, args = {}) {
    await this.restoreTask;
    this.active();
    if (command === 'update.status') return this.snapshot();
    if (command === 'update.check') return this.check();
    if (this.checkOnly) {
      if (command === 'update.startup') return this.check();
      fail('DEVELOPER_INSTALL_REQUIRED', '本机开发者版请使用开发者安装包更新。');
    }
    if (command === 'update.startup') return this.startup();
    if (command === 'update.defer') return this.defer(args);
    if (command === 'update.download') {
      this.active();
      if (this.busy || this.downloadFlight) return this.snapshot();
      if (this.checkTask) await this.checkTask;
      else if (!this.signed) await this.check();
      this.active();
      if (this.busy || this.downloadFlight || !this.signed || this.state.status === 'ready')
        return this.snapshot();
      this.state = { ...this.state, status: 'downloading', downloadedBytes: 0 };
      // downloadWork owns failure state; a late UI catch must not overwrite a retry.
      this.downloadTask = this.download().catch(() => {});
      return this.snapshot();
    }
    fail('UNKNOWN_COMMAND', '不支持这个更新操作。');
  }
}
module.exports = { UpdateService, UPDATE_COMMANDS, verifyManifest, verifiedPackageDownloadUrl, RELEASE_BASE };
