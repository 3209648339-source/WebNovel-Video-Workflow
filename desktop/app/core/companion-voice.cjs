'use strict';

// Companion audio only. No microphone capture, implicit provider/key discovery,
// conversation writes, voice cloning, or downloaded samples. Personal paid fallback
// requires explicit opt-in and an authenticated, definitively unsubmitted daily denial.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { MediaTranscriptionService, runProcess } = require('./media-transcription.cjs');

const APPROVED_VOICE_ID = 'voc_u3nxkd5578wc';
const PUBLIC_VOICE_ID = 'reignix-companion';
const managedVoiceIdentity = (provider, selectedVoice) =>
  (provider === 'breeze' && selectedVoice === APPROVED_VOICE_ID) ||
  (provider === 'reignix' && selectedVoice === PUBLIC_VOICE_ID);
const BREEZE_BASE = 'https://api.breeze.blue/v1';
// Fixed speech direction is separate from the spoken text and daily character quota.
// Keep this aligned with the independently deployed membership voice service.
const VOICE_INSTRUCTIONS =
  'Speak in natural conversational Mandarin, warmly and attentively, as if replying to someone beside you. Let gentle changes in emphasis and intonation follow the meaning: lightly brighten for good news, soften for concern, and stay calm for serious matters. Keep pauses brief and natural. Preserve the selected voice and speak only the supplied text. Avoid a formal announcer tone, exaggerated acting, added laughter, sighs, or extra words.';
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const MAX_RECORD_SECONDS = 30;
const MAX_TEXT_CHARACTERS = 300;
const CONVERSATION_NOTICE = '详细内容已经放在对话框里啦，你可以慢慢看，需要调整的地方再告诉我。';
const VOICE_PURPOSE = 'assistant-dialogue';
const COMMANDS = Object.freeze([
  'companion.voice.get',
  'companion.voice.status',
  'companion.voice.save',
  'companion.voice.transcribe',
  'companion.voice.synthesize',
  'companion.voice.cancel'
]);
const FORMATS = Object.freeze({
  'audio/webm': ['webm', 'matroska'],
  'audio/ogg': ['ogg', 'ogg'],
  'audio/wav': ['wav', 'wav'],
  'audio/x-wav': ['wav', 'wav'],
  'audio/mp4': ['m4a', 'mov']
});
const defaults = () => ({
  schema: 1,
  mode: 'managed',
  voiceId: APPROVED_VOICE_ID,
  personalFallbackVoiceId: '',
  secret: '',
  personalFallback: false
});
function failure(code, message) {
  return Object.assign(new Error(message), { code });
}
function fail(code, message) {
  throw failure(code, message);
}
function check(signal) {
  if (signal?.aborted)
    throw ['VOICE_TIMEOUT', 'VOICE_ACCOUNT_CHANGED'].includes(signal.reason?.code)
      ? signal.reason
      : failure('VOICE_CANCELLED', '语音处理已停止。');
}
function object(value, allowed) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    fail('VOICE_ARGUMENT', '语音参数格式无效。');
  return value;
}
function voiceId(value) {
  if (typeof value !== 'string' || !/^voc_[A-Za-z0-9]{6,64}$/.test(value))
    fail('VOICE_ID_INVALID', '请填写 Breeze 的正式音色 ID。');
  return value;
}
function requestId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value))
    fail('VOICE_REQUEST_ID', '每次语音操作需要独立的请求编号。');
  return value;
}
function abortable(promise, signal) {
  check(signal);
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      try {
        check(signal);
      } catch (e) {
        reject(e);
      }
    };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        try {
          check(signal);
          resolve(value);
        } catch (e) {
          reject(e);
        }
      },
      (e) => {
        cleanup();
        reject(e);
      }
    );
    if (signal?.aborted) abort();
  });
}
function decodeUpload(value, mimeType) {
  const mime = typeof mimeType === 'string' ? mimeType.split(';')[0].trim().toLowerCase() : '';
  if (!FORMATS[mime]) fail('VOICE_AUDIO_FORMAT', '录音仅支持 WebM、Ogg、WAV 或 M4A 音频。');
  if (
    typeof value !== 'string' ||
    !value.length ||
    value.length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4 ||
    value.length % 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    fail('VOICE_AUDIO_LIMIT', '录音为空、格式无效或超过 8 MiB。');
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > MAX_AUDIO_BYTES || bytes.toString('base64') !== value)
    fail('VOICE_AUDIO_LIMIT', '录音为空、格式无效或超过 8 MiB。');
  const valid = mime.includes('wav')
    ? bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WAVE'
    : mime === 'audio/webm'
      ? bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
      : mime === 'audio/ogg'
        ? bytes.subarray(0, 4).toString() === 'OggS'
        : bytes.subarray(4, 8).toString() === 'ftyp';
  if (!valid) fail('VOICE_AUDIO_FORMAT', '录音内容与声明的音频格式不一致。');
  return { bytes, extension: FORMATS[mime][0], demuxer: FORMATS[mime][1] };
}
function pcmWave(bytes, maxSeconds) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 44 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE'
  )
    fail('VOICE_AUDIO_INVALID', '没有取得完整可播放的 WAV 音频。');
  let format, data;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const kind = bytes.toString('ascii', at, at + 4),
      size = bytes.readUInt32LE(at + 4),
      start = at + 8;
    if (start + size > bytes.length) fail('VOICE_AUDIO_INVALID', '语音音频不完整。');
    if (kind === 'fmt ' && size >= 16)
      format = {
        encoding: bytes.readUInt16LE(start),
        channels: bytes.readUInt16LE(start + 2),
        rate: bytes.readUInt32LE(start + 4),
        bits: bytes.readUInt16LE(start + 14)
      };
    if (kind === 'data') {
      if (data) fail('VOICE_AUDIO_INVALID', '语音音频结构无效。');
      data = bytes.subarray(start, start + size);
    }
    at = start + size + (size & 1);
  }
  if (
    !format ||
    !data?.length ||
    format.encoding !== 1 ||
    format.channels !== 1 ||
    format.bits !== 16 ||
    ![16000, 22050, 24000, 44100, 48000].includes(format.rate) ||
    data.length % 2
  )
    fail('VOICE_AUDIO_INVALID', '语音音频编码无效。');
  const duration = data.length / (format.rate * 2);
  if (duration <= 0 || duration > maxSeconds + 1 / format.rate)
    fail('VOICE_DURATION_LIMIT', `音频超过 ${maxSeconds} 秒，未提交截断内容。`);
  const step = Math.max(1, Math.round(format.rate * 0.04)),
    values = [];
  let square = 0,
    peak = 0;
  for (let start = 0; start < data.length / 2; start += step) {
    let sum = 0,
      count = 0;
    for (let i = start; i < Math.min(start + step, data.length / 2); i++) {
      const v = data.readInt16LE(i * 2) / 32768;
      sum += v * v;
      square += v * v;
      peak = Math.max(peak, Math.abs(v));
      count++;
    }
    values.push(Math.round(Math.min(1, Math.sqrt(sum / count) * 6) * 1000) / 1000);
  }
  return {
    duration,
    rms: Math.sqrt(square / (data.length / 2)),
    peak,
    envelope: { stepMs: 40, values }
  };
}

class CompanionVoiceService {
  constructor({
    dataDir,
    vendorDir,
    ffmpegPath,
    ffprobePath,
    encryptSecret,
    decryptSecret,
    getAccountId = () => null,
    fetchImpl = globalThis.fetch,
    beforeAction = async () => {},
    managedVoiceSession,
    resolveAssistantMessage,
    requestTimeoutMs = 120000,
    asrTimeoutMs = 180000,
    runProcessImpl = runProcess,
    transcriptionFactory = (options) => new MediaTranscriptionService(options)
  } = {}) {
    if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir))
      fail('VOICE_DATA_REQUIRED', '语音服务需要当前软件的本地资料目录。');
    this.dir = path.join(path.resolve(dataDir), 'companion-voice');
    this.getAccountId = getAccountId;
    this.vendorDir = path.resolve(
      vendorDir ||
        (ffmpegPath && path.isAbsolute(ffmpegPath)
          ? path.dirname(ffmpegPath)
          : path.join(__dirname, '../../vendor'))
    );
    this.ffmpeg = ffmpegPath || path.join(this.vendorDir, 'ffmpeg.exe');
    this.ffprobe = ffprobePath || path.join(this.vendorDir, 'ffprobe.exe');
    this.encrypt = encryptSecret;
    this.decrypt = decryptSecret;
    this.fetch = fetchImpl;
    this.beforeAction = beforeAction;
    this.managedVoiceSession = managedVoiceSession;
    this.resolveAssistantMessage = resolveAssistantMessage;
    this.runProcess = runProcessImpl;
    this.transcriptionFactory = transcriptionFactory;
    this.requestTimeoutMs = requestTimeoutMs;
    this.asrTimeoutMs = asrTimeoutMs;
    this.controllers = new Map();
    this.usedIds = new Set();
    this.closed = false;
  }
  scope(required = false) {
    let account;
    try {
      account = this.getAccountId();
    } catch {
      account = null;
    }
    const id =
      typeof account === 'string' && account.length > 0 && account.length <= 512
        ? crypto.createHash('sha256').update(account).digest('hex')
        : null;
    for (const task of this.controllers.values())
      if (task.accountId !== id)
        task.controller.abort(
          failure('VOICE_ACCOUNT_CHANGED', '账号已切换或退出，旧账号的语音操作已停止。')
        );
    if (!id && required) fail('VOICE_ACCOUNT_REQUIRED', '请先登录当前软件账号，再配置或使用语音。');
    const dir = id ? path.join(this.dir, 'accounts', id) : null;
    return {
      id,
      accountKey: id ? 'user:' + account.trim() : null,
      dir,
      tempRoot: dir ? path.join(dir, 'tmp') : null
    };
  }
  assertScope(scope, signal) {
    if (this.scope().id !== scope.id)
      fail('VOICE_ACCOUNT_CHANGED', '账号已切换或退出，旧账号的语音结果未返回。');
    scope.assertSession?.();
    check(signal);
  }
  readConfig(scope = this.scope()) {
    if (!scope.id) return defaults();
    const file = path.join(scope.dir, 'config.json');
    try {
      if (
        fs.existsSync(scope.dir) &&
        path.resolve(fs.realpathSync(scope.dir)).toLowerCase() !==
          path.resolve(scope.dir).toLowerCase()
      )
        throw new Error();
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 20000) throw new Error();
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        value.schema !== 1 ||
        !['managed', 'breeze', 'windows'].includes(value.mode) ||
        typeof value.secret !== 'string' ||
        value.secret.length > 16000
      )
        throw new Error();
      if (
        (value.personalFallback !== undefined && typeof value.personalFallback !== 'boolean') ||
        (value.personalFallback === true && !value.secret)
      )
        throw new Error();
      voiceId(value.voiceId);
      const fallbackVoice = value.personalFallbackVoiceId ?? '';
      if (fallbackVoice !== '') voiceId(fallbackVoice);
      return {
        schema: 1,
        mode: value.mode,
        voiceId: value.voiceId,
        personalFallbackVoiceId: fallbackVoice,
        secret: value.secret,
        personalFallback: value.personalFallback === true
      };
    } catch (e) {
      if (e.code === 'ENOENT') return defaults();
      fail('VOICE_CONFIG_INVALID', '语音配置无法读取，原文件已保留，请检查当前资料目录。');
    }
  }
  get() {
    const scope = this.scope(),
      c = this.readConfig(scope);
    const managed = c.mode === 'managed';
    return {
      mode: c.mode,
      voiceId: managed ? PUBLIC_VOICE_ID : c.voiceId === APPROVED_VOICE_ID ? null : c.voiceId,
      personalVoiceId: c.voiceId === APPROVED_VOICE_ID ? null : c.voiceId,
      personalFallbackVoiceId: c.personalFallbackVoiceId || null,
      hasApiKey: Boolean(c.secret),
      personalFallback: c.personalFallback,
      managed,
      requiresUserKey: c.mode === 'breeze',
      serviceAvailability: managed ? 'checked_on_request' : null,
      voiceName:
        c.mode === 'windows'
          ? 'Windows 离线中文（备用，非大肥鱼机灵版）'
          : managed || c.voiceId === APPROVED_VOICE_ID
            ? '大肥鱼 · 机灵版'
            : 'Breeze 自定义音色',
      approvedVoice: managed || (c.mode === 'breeze' && c.voiceId === APPROVED_VOICE_ID),
      configured:
        Boolean(scope.id) &&
        (managed
          ? typeof this.managedVoiceSession === 'function'
          : c.mode === 'windows'
            ? process.platform === 'win32'
            : Boolean(c.secret)),
      limits: {
        maxAudioBytes: MAX_AUDIO_BYTES,
        maxRecordingSeconds: MAX_RECORD_SECONDS,
        maxTextCharacters: MAX_TEXT_CHARACTERS
      },
      active: [...this.controllers]
        .filter(([, value]) => value.accountId === scope.id)
        .map(([id, value]) => ({ requestId: id, kind: value.kind })),
      commercialLicense: 'not_verified',
      notice: managed
        ? '已开通账号可为内置助手与桌宠的对话回复使用每日免费的大肥鱼机灵版；不用于文章、章节或任意文字朗读。未主动开启个人连接自动补充时，不会转为个人付费。'
        : c.mode === 'windows'
          ? '这是本机备用声线，与选定的大肥鱼音色不同。'
          : c.secret
            ? '当前使用自己的 Breeze Key，费用与音色授权以该 Breeze 账号实际权限为准。'
            : '自备 Key 模式尚未配置 Breeze API Key；可主动切换为软件提供的大肥鱼语音。'
    };
  }
  async status({ signal } = {}) {
    const scope = this.scope(),
      local = this.get();
    if (!scope.id)
      return {
        ...local,
        managedStatus: { configured: false, available: false, requiresLogin: true, quota: null }
      };
    const session = this.managedVoiceSession?.();
    if (
      !session ||
      typeof session.status !== 'function' ||
      typeof session.assertCurrent !== 'function'
    )
      fail('VOICE_MANAGED_UNAVAILABLE', '软件托管语音连接尚未就绪。');
    scope.assertSession = () => session.assertCurrent();
    this.assertScope(scope, signal);
    const remote = await abortable(session.status({ signal }), signal);
    this.assertScope(scope, signal);
    const quota = remote?.quota;
    if (
      !managedVoiceIdentity(remote?.provider, remote?.voiceId) ||
      remote.mode !== 'managed' ||
      remote.payer !== 'developer' ||
      typeof remote.configured !== 'boolean' ||
      typeof remote.available !== 'boolean' ||
      !quota ||
      !['dailyLimit', 'usedCharacters', 'remainingCharacters'].every(
        (k) => Number.isSafeInteger(quota[k]) && quota[k] >= 0
      ) ||
      quota.remainingCharacters !== Math.max(0, quota.dailyLimit - quota.usedCharacters) ||
      quota.timezone !== 'Asia/Shanghai' ||
      typeof quota.resetsAt !== 'string' ||
      quota.resetsAt.length > 40 ||
      !Number.isFinite(Date.parse(quota.resetsAt))
    )
      fail('VOICE_MANAGED_RESPONSE', '免费语音额度返回格式无效，未显示旧额度。');
    return {
      ...local,
      managedStatus: {
        configured: remote.configured,
        available: remote.available,
        requiresLogin: false,
        voiceId: PUBLIC_VOICE_ID,
        payer: 'developer',
        quota: {
          dailyLimit: quota.dailyLimit,
          usedCharacters: quota.usedCharacters,
          remainingCharacters: quota.remainingCharacters,
          resetsAt: quota.resetsAt,
          timezone: 'Asia/Shanghai'
        }
      }
    };
  }
  ensureDirectory(directory) {
    const relative = path.relative(this.dir, directory);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      fail('VOICE_PATH_DENIED', '语音目录超出当前资料范围。');
    const entries = [this.dir];
    for (const part of relative.split(path.sep).filter(Boolean))
      entries.push(path.join(entries.at(-1), part));
    // Check each existing component before creating its children: a planted
    // junction must not redirect mkdir/write/cleanup outside this profile.
    for (const item of entries) {
      if (!fs.existsSync(item)) fs.mkdirSync(item, { mode: 0o700 });
      const stat = fs.lstatSync(item);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        path.resolve(fs.realpathSync(item)).toLowerCase() !== path.resolve(item).toLowerCase()
      )
        fail('VOICE_PATH_DENIED', '语音临时目录不能是符号链接或重定向目录。');
    }
  }
  save(args) {
    object(args, [
      'mode', 'voiceId', 'apiKey', 'clearApiKey', 'personalFallback', 'personalFallbackVoiceId'
    ]);
    if (this.closed) fail('VOICE_CLOSED', '语音服务已关闭。');
    if (this.controllers.size) fail('VOICE_BUSY', '语音正在处理，请先停止再修改配置。');
    if (args.mode !== undefined && !['managed', 'breeze', 'windows'].includes(args.mode))
      fail(
        'VOICE_MODE_INVALID',
        '请选择软件提供的语音、自备 Breeze Key 或明确标识的 Windows 备用声线。'
      );
    if (args.personalFallback !== undefined && typeof args.personalFallback !== 'boolean')
      fail('VOICE_ARGUMENT', '个人 Key 自动补充参数无效。');
    if (args.clearApiKey !== undefined && typeof args.clearApiKey !== 'boolean')
      fail('VOICE_ARGUMENT', '清除密钥参数无效。');
    if (
      args.apiKey !== undefined &&
      (typeof args.apiKey !== 'string' ||
        args.apiKey.length > 4096 ||
        /[\s\x00-\x1f\x7f]/.test(args.apiKey))
    )
      fail('VOICE_KEY_INVALID', 'Breeze API Key 格式无效。');
    if (args.apiKey && args.clearApiKey) fail('VOICE_ARGUMENT', '不能同时设置和清除密钥。');
    const scope = this.scope(true),
      fallbackVoiceId = args.personalFallbackVoiceId,
      next = {
        ...this.readConfig(scope),
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.voiceId !== undefined &&
        !(args.mode === 'managed' && args.voiceId === PUBLIC_VOICE_ID)
          ? { voiceId: voiceId(args.voiceId) }
          : {}),
        ...(args.personalFallback !== undefined ? { personalFallback: args.personalFallback } : {}),
        ...(fallbackVoiceId !== undefined
          ? { personalFallbackVoiceId: fallbackVoiceId === '' ? '' : voiceId(fallbackVoiceId) }
          : {})
      };
    if (args.clearApiKey) {
      next.secret = '';
      if (args.personalFallback !== true) next.personalFallback = false;
    }
    if (args.apiKey) {
      if (!/^brz_[A-Za-z0-9_-]{8,}$/.test(args.apiKey))
        fail('VOICE_KEY_INVALID', '请填写 Breeze 的独立 API Key。');
      if (typeof this.encrypt !== 'function' || typeof this.decrypt !== 'function')
        fail('VOICE_SECRET_UNAVAILABLE', '系统安全凭据存储不可用，未保存明文密钥。');
      try {
        next.secret = this.encrypt(args.apiKey);
        if (typeof next.secret !== 'string' || !next.secret || next.secret === args.apiKey)
          throw new Error();
      } catch {
        fail('VOICE_SECRET_UNAVAILABLE', '系统无法安全保存 Breeze 密钥，未更改配置。');
      }
    }
    if (next.personalFallback && !next.secret)
      fail(
        'VOICE_PERSONAL_KEY_REQUIRED',
        '请先保存个人 Breeze API Key，再开启自动补充；未更改配置。'
      );
    this.assertScope(scope);
    this.ensureDirectory(scope.dir);
    const temp = path.join(scope.dir, `.config-${crypto.randomUUID()}.tmp`),
      file = path.join(scope.dir, 'config.json');
    try {
      fs.writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, file);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    return this.get();
  }
  cancel(args = {}) {
    object(args, ['requestId']);
    if (args.requestId !== undefined) requestId(args.requestId);
    let cancelled = 0;
    for (const [id, task] of this.controllers)
      if (args.requestId === undefined || id === args.requestId) {
        if (!task.controller.signal.aborted) task.remoteCancel?.();
        task.controller.abort();
        cancelled++;
      }
    return { cancelled, notice: '语音已停止，不会自动重新生成。' };
  }
  close() {
    this.closed = true;
    this.cancel();
  }
  async perform(kind, id, signal, fn, scope = this.scope(true)) {
    requestId(id);
    check(signal);
    this.assertScope(scope, signal);
    if (this.closed) fail('VOICE_CLOSED', '语音服务已关闭。');
    const scopedId = scope.id + ':' + id;
    if (this.controllers.has(id) || this.usedIds.has(scopedId))
      fail(
        'VOICE_REQUEST_ALREADY_USED',
        '该语音请求已受理过，未重复生成。请为新的明确操作使用新编号。'
      );
    if ([...this.controllers.values()].some((task) => task.kind === kind))
      fail(
        'VOICE_BUSY',
        kind === 'asr'
          ? '已有一条录音正在识别，请先完成或取消。'
          : '已有一条语音正在生成，请先完成或取消。'
      );
    const controller = new AbortController(),
      onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    this.usedIds.add(scopedId);
    if (this.usedIds.size > 512) this.usedIds.delete(this.usedIds.values().next().value);
    this.controllers.set(id, { kind, controller, accountId: scope.id });
    const timer = setTimeout(
      () =>
        controller.abort(
          failure('VOICE_TIMEOUT', '语音处理超时，未返回不完整的音频；云端请求不会自动重试。')
        ),
      kind === 'asr' ? this.asrTimeoutMs : this.requestTimeoutMs
    );
    timer.unref?.();
    let job;
    try {
      await abortable(this.beforeAction(), controller.signal);
      this.assertScope(scope, controller.signal);
      this.ensureDirectory(scope.tempRoot);
      job = await fsp.mkdtemp(path.join(scope.tempRoot, 'job-'));
      this.ensureDirectory(job);
      const result = await fn(job, controller.signal, scope);
      this.assertScope(scope, controller.signal);
      await abortable(this.beforeAction(), controller.signal);
      this.assertScope(scope, controller.signal);
      return { requestId: id, ...result };
    } catch (e) {
      check(controller.signal);
      if (/^(VOICE_|TRANSCRIPTION_|MEMBERSHIP_|SESSION_|ACCOUNT_)/.test(e?.code || '')) throw e;
      fail('VOICE_PROCESS_FAILED', '语音处理失败，未返回部分结果，也没有自动切换其他声线。');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      try {
        if (job) await this.cleanJob(job, scope.tempRoot);
      } finally {
        this.controllers.delete(id);
      }
    }
  }
  async cleanJob(job, tempRoot) {
    if (path.dirname(job) !== tempRoot || !/^job-[A-Za-z0-9]+$/.test(path.basename(job)))
      fail('VOICE_PATH_DENIED', '语音临时目录校验失败。');
    this.ensureDirectory(job);
    await fsp.rm(job, { recursive: true, force: true });
  }
  async normalize(job, bytes, demuxer, name, seconds, signal) {
    const input = path.join(job, `${name}.input`),
      output = path.join(job, `${name}.wav`);
    await fsp.writeFile(input, bytes, { flag: 'wx', mode: 0o600 });
    check(signal);
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-n',
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      demuxer
    ];
    if (demuxer === 'mov') args.push('-enable_drefs', '0', '-use_absolute_path', '0');
    args.push(
      '-i',
      input,
      '-map',
      '0:a:0',
      '-vn',
      '-sn',
      '-dn',
      '-t',
      String(seconds + 0.1),
      '-ac',
      '1',
      '-ar',
      name === 'speech' ? '24000' : '16000',
      '-c:a',
      'pcm_s16le',
      output
    );
    await this.runProcess(this.ffmpeg, args, {
      signal,
      timeoutMs: 30000,
      cwd: job,
      maxOutput: 65536
    });
    check(signal);
    const normalized = await fsp.readFile(output),
      info = pcmWave(normalized, seconds);
    return { bytes: normalized, info, path: output };
  }
  transcribe(args, { signal } = {}) {
    object(args, ['requestId', 'audioBase64', 'mimeType']);
    const upload = decodeUpload(args.audioBase64, args.mimeType);
    return this.perform('asr', args.requestId, signal, async (job, workSignal) => {
      const started = Date.now();
      const audio = await this.normalize(
        job,
        upload.bytes,
        upload.demuxer,
        'recording',
        MAX_RECORD_SECONDS,
        workSignal
      );
      const normalizeMs = Date.now() - started;
      if (audio.info.peak < 0.002 || audio.info.rms < 0.0002)
        fail('VOICE_NO_SPEECH', '录音中没有可辨认的声音，请点击麦克风后重新说一句。');
      const transcriber = this.transcriptionFactory({
        dataDir: job,
        vendorDir: this.vendorDir,
        ffmpegPath: this.ffmpeg,
        ffprobePath: this.ffprobe,
        maxDuration: MAX_RECORD_SECONDS,
        maxFileBytes: MAX_AUDIO_BYTES,
        timeoutMs: this.asrTimeoutMs,
        allowedRoots: [job],
        threads: 4
      });
      try {
        const result = await transcriber.transcribe({
          filePath: audio.path,
          signal: workSignal,
          language: 'zh',
          normalizedPcm: true
        });
        check(workSignal);
        if (typeof result?.text !== 'string' || result.text.length > 8000 || !result.text.trim())
          fail('VOICE_NO_SPEECH', '没有识别到完整话语，请检查录音后重试。');
        return {
          text: result.text.trim(),
          durationMs: Math.round(audio.info.duration * 1000),
          engine: 'whisper.cpp-local',
          translated: false,
          timings: {
            normalizeMs,
            recognitionMs: Date.now() - started - normalizeMs,
            totalMs: Date.now() - started,
            ...(result.timings ? { stages: result.timings } : {})
          },
          notice: '本机离线识别，可能存在听写错误；录音处理后已清理。'
        };
      } finally {
        transcriber.close();
      }
    });
  }
  dialogueReference(args) {
    object(args, ['requestId', 'messageId', 'projectId', 'scope', 'sessionId']);
    requestId(args.requestId);
    if (typeof args.messageId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(args.messageId))
      fail('VOICE_DIALOGUE_REQUIRED', '请从当前助手对话选择一条已完成的回复。');
    if (args.sessionId !== undefined) {
      if (typeof args.sessionId !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(args.sessionId))
        fail('VOICE_DIALOGUE_REQUIRED', '语音需要明确的当前会话。');
      if (
        (args.scope !== undefined && args.scope !== 'workspace') ||
        (args.projectId !== undefined &&
          (typeof args.projectId !== 'string' ||
            !args.projectId ||
            args.projectId.length > 200 ||
            args.projectId !== args.projectId.trim())) ||
        (args.scope === 'workspace' && args.projectId !== undefined)
      )
        fail('VOICE_DIALOGUE_REQUIRED', '语音会话范围不正确。');
      return Object.freeze({
        sessionId: args.sessionId,
        messageId: args.messageId,
        ...(args.scope !== undefined ? { scope: args.scope } : {}),
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {})
      });
    }
    const workspace = args.scope === 'workspace';
    if (
      workspace
        ? args.projectId !== undefined
        : args.scope !== undefined ||
          typeof args.projectId !== 'string' ||
          !args.projectId ||
          args.projectId.length > 200 ||
          args.projectId !== args.projectId.trim()
    )
      fail('VOICE_DIALOGUE_REQUIRED', '语音需要明确的当前作品或工作区对话，不能混用范围。');
    return Object.freeze(
      workspace
        ? { scope: 'workspace', messageId: args.messageId }
        : { projectId: args.projectId, messageId: args.messageId }
    );
  }
  async resolveDialogue(reference, scope, signal) {
    if (typeof this.resolveAssistantMessage !== 'function')
      fail('VOICE_DIALOGUE_REQUIRED', '对话语音尚未连接到当前助手消息，未发起朗读。');
    const result = await abortable(this.resolveAssistantMessage(reference), signal);
    this.assertScope(scope, signal);
    const message = result?.message,
      run = result?.run,
      workspace = reference.sessionId
        ? run?.scope === 'workspace'
        : reference.scope === 'workspace';
    const wrongConversation = reference.sessionId
      ? run?.sessionId !== reference.sessionId ||
        (reference.scope !== undefined && run?.scope !== reference.scope) ||
        (reference.projectId !== undefined && run?.projectId !== reference.projectId)
      : run?.scope !== (workspace ? 'workspace' : 'project') ||
        (!workspace && run?.projectId !== reference.projectId);
    if (
      !message ||
      !run ||
      wrongConversation ||
      message.id !== reference.messageId ||
      message.role !== 'assistant' ||
      message.accountId !== scope.accountKey ||
      run.accountId !== scope.accountKey ||
      message.runId !== run.id ||
      run.status !== 'complete' ||
      message.incomplete === true ||
      message.adoptable === false
    )
      fail('VOICE_DIALOGUE_REQUIRED', '只能播放当前账号、当前对话里已完成的助手回复。');
    if (
      typeof message.content !== 'string' ||
      !message.content.trim() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message.content)
    )
      fail('VOICE_DIALOGUE_REQUIRED', '这条助手回复没有可用的对话内容。');
    const content = message.content.trim();
    // Never slice a chapter/report into billable chunks or speak embedded code.
    // Structured deliveries get an honest fixed notification, not a summary.
    const structured =
      /```|(?:^|\n)\s*(?:#{1,6}\s|第[零〇一二两三四五六七八九十百千万0-9]+章|\|[^\n]+\|)|<\/?(?:article|section|table|pre|code)\b/i.test(
        content
      );
    const deliveryMode =
      Array.from(content).length > MAX_TEXT_CHARACTERS || structured ? 'notification' : 'dialogue';
    const messageRef = {
      chatId: crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            accountId: scope.accountKey,
            ...(reference.sessionId
              ? { sessionId: reference.sessionId }
              : {
                  scope: workspace ? 'workspace' : 'project',
                  projectId: workspace ? null : reference.projectId
                })
          })
        )
        .digest('hex'),
      messageId: message.id
    };
    return {
      text: deliveryMode === 'notification' ? CONVERSATION_NOTICE : content,
      deliveryMode,
      messageRef
    };
  }
  personalInputHash(text, selectedVoiceId, messageRef) {
    return crypto
      .createHash('sha256')
      .update(
        JSON.stringify({ text, voiceId: selectedVoiceId, purpose: VOICE_PURPOSE, messageRef })
      )
      .digest('hex');
  }
  personalRequestLocation(scope, id) {
    requestId(id);
    const directory = path.join(scope.dir, 'personal-requests');
    return {
      directory,
      file: path.join(directory, crypto.createHash('sha256').update(id).digest('hex') + '.json')
    };
  }
  readPersonalRequest(scope, id) {
    const { directory, file } = this.personalRequestLocation(scope, id);
    if (!fs.existsSync(directory)) return null;
    this.ensureDirectory(directory);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error();
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        record.schema !== 1 ||
        record.requestId !== id ||
        record.accountId !== scope.id ||
        !/^[a-f0-9]{64}$/.test(record.inputHash) ||
        record.state !== 'submission_reserved'
      )
        throw new Error();
      return record;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      fail('VOICE_PERSONAL_LEDGER', '个人语音提交记录无法核对，已停止请求以避免重复付费。');
    }
  }
  assertPersonalRequestAvailable(scope, id, inputHash) {
    const record = this.readPersonalRequest(scope, id);
    if (!record) return;
    if (record.inputHash !== inputHash)
      fail(
        'VOICE_REQUEST_CONFLICT',
        '此操作编号已有其他文字或音色的个人语音提交记录，未再次生成。'
      );
    fail(
      'VOICE_PERSONAL_REQUEST_ALREADY_USED',
      '此操作已有个人语音提交记录，结果可能已受理；未重复付费生成。新的朗读需由你重新明确发起。'
    );
  }
  claimPersonalRequest(scope, id, text, selectedVoiceId, signal) {
    this.assertScope(scope, signal);
    const inputHash = this.personalInputHash(text, selectedVoiceId, scope.messageRef),
      { directory, file } = this.personalRequestLocation(scope, id);
    this.assertPersonalRequestAvailable(scope, id, inputHash);
    this.ensureDirectory(directory);
    // The exclusive persistent claim precedes the only paid POST. A crash after
    // reservation is deliberately conservative: this original ID never spends twice.
    const record = {
      schema: 1,
      requestId: id,
      accountId: scope.id,
      inputHash,
      purpose: VOICE_PURPOSE,
      messageRef: scope.messageRef,
      state: 'submission_reserved',
      reservedAt: new Date().toISOString()
    };
    try {
      fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      if (error.code === 'EEXIST') this.assertPersonalRequestAvailable(scope, id, inputHash);
      fail('VOICE_PERSONAL_LEDGER', '无法安全记录个人语音提交，未发送付费请求。');
    }
  }
  async personalSpeech(config, text, selectedVoiceId, scope, workSignal, id) {
    let key;
    try {
      key = this.decrypt?.(config.secret);
      if (typeof key !== 'string' || !/^brz_[A-Za-z0-9_-]{8,}$/.test(key)) throw new Error();
    } catch {
      fail('VOICE_SECRET_UNAVAILABLE', 'Breeze 凭据无法在本机解密，请在设置中重新填写。');
    }
    await abortable(this.beforeAction(), workSignal);
    this.assertScope(scope, workSignal);
    this.claimPersonalRequest(scope, id, text, selectedVoiceId, workSignal);
    let response;
    try {
      response = await abortable(
        this.fetch(
          `${BREEZE_BASE}/text-to-speech/${voiceId(selectedVoiceId)}?output_format=wav_24000&delivery=sync`,
          {
            method: 'POST',
            redirect: 'error',
            signal: workSignal,
            headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/wav' },
            body: JSON.stringify({
              text,
              model_id: 'breeze-tts-2',
              language_code: 'zh',
              instructions: VOICE_INSTRUCTIONS
            })
          }
        ),
        workSignal
      );
    } catch {
      check(workSignal);
      fail('VOICE_BREEZE_NETWORK', 'Breeze 请求未返回完整结果，可能已受理；没有自动重复生成。');
    }
    if (response.status !== 200) {
      void response.body?.cancel?.().catch(() => {});
      const message =
        {
          401: 'Breeze 密钥无效，请重新配置。',
          402: 'Breeze 额度不足。',
          403: '当前 Breeze 账号无权使用该音色。',
          429: 'Breeze 请求受限，请稍后明确重试。',
          202: 'Breeze 已受理但未即时返回音频，结果仍未知；没有重新提交。'
        }[response.status] || `Breeze 返回 HTTP ${response.status}，没有自动重试。`;
      throw failure('VOICE_BREEZE_HTTP', message);
    }
    if (
      !/^audio\/(?:wav|wave|x-wav)(?:;|$)/i.test(response.headers.get('content-type') || '') ||
      Number(response.headers.get('content-length')) > MAX_AUDIO_BYTES
    ) {
      void response.body?.cancel?.().catch(() => {});
      fail('VOICE_BREEZE_AUDIO', 'Breeze 返回的音频格式或大小无效。');
    }
    const reader = response.body?.getReader();
    if (!reader) fail('VOICE_BREEZE_AUDIO', 'Breeze 没有返回音频流。');
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const part = await abortable(reader.read(), workSignal);
        if (part.done) break;
        total += part.value.byteLength;
        if (total > MAX_AUDIO_BYTES) fail('VOICE_AUDIO_LIMIT', '生成语音超过 8 MiB，已停止读取。');
        chunks.push(Buffer.from(part.value));
      }
    } finally {
      void reader.cancel().catch(() => {});
      try {
        reader.releaseLock();
      } catch {}
    }
    return Buffer.concat(chunks);
  }
  synthesize(args, { signal } = {}) {
    const reference = this.dialogueReference(args);
    const scope = this.scope(true),
      config = this.readConfig(scope);
    if (config.mode === 'breeze' && !config.secret)
      fail(
        'VOICE_BREEZE_KEY_REQUIRED',
        '尚未配置 Breeze API Key，不能生成大肥鱼声线的新台词；没有自动换用其他声音。'
      );
    const managedSession =
      typeof this.managedVoiceSession === 'function' ? this.managedVoiceSession() : null;
    if (
      config.mode === 'managed' &&
      (!managedSession ||
        typeof managedSession.synthesize !== 'function' ||
        typeof managedSession.cancel !== 'function' ||
        typeof managedSession.assertCurrent !== 'function')
    )
      fail('VOICE_MANAGED_UNAVAILABLE', '软件托管语音连接尚未就绪，没有调用其他付费渠道。');
    if (managedSession) scope.assertSession = () => managedSession.assertCurrent();
    return this.perform(
      'tts',
      args.requestId,
      signal,
      async (job, workSignal) => {
        const dialogue = await this.resolveDialogue(reference, scope, workSignal),
          text = dialogue.text,
          fallbackVoice = config.personalFallbackVoiceId || APPROVED_VOICE_ID;
        scope.messageRef = dialogue.messageRef;
        this.assertPersonalRequestAvailable(
          scope,
          args.requestId,
          this.personalInputHash(
            text,
            config.mode === 'breeze'
              ? config.voiceId
              : config.mode === 'managed'
                ? fallbackVoice
                : APPROVED_VOICE_ID,
            scope.messageRef
          )
        );
        let bytes,
          engine,
          label,
          approvedVoice = false,
          personalFallbackUsed = false;
        if (config.mode === 'managed') {
          let sent = false,
            cancellationSent = false;
          const remoteCancel = () => {
            if (!sent || cancellationSent) return;
            cancellationSent = true;
            try {
              Promise.resolve(managedSession.cancel({ requestId: args.requestId })).catch(() => {});
            } catch {}
          };
          const task = this.controllers.get(args.requestId);
          if (task) task.remoteCancel = remoteCancel;
          workSignal.addEventListener('abort', remoteCancel, { once: true });
          let result;
          try {
            await abortable(this.beforeAction(), workSignal);
            this.assertScope(scope, workSignal);
            sent = true;
            result = await abortable(
              managedSession.synthesize(
                {
                  requestId: args.requestId,
                  text,
                  purpose: VOICE_PURPOSE,
                  messageRef: scope.messageRef
                },
                { signal: workSignal }
              ),
              workSignal
            );
          } catch (error) {
            this.assertScope(scope, workSignal);
            if (
              error.code !== 'VOICE_DAILY_LIMIT' ||
              error.managedNotSubmitted !== true ||
              !config.personalFallback ||
              !config.secret
            )
              throw error;
            personalFallbackUsed = true;
          } finally {
            workSignal.removeEventListener('abort', remoteCancel);
            if (task) delete task.remoteCancel;
          }
          this.assertScope(scope, workSignal);
          if (personalFallbackUsed) {
            bytes = await this.personalSpeech(
              config,
              text,
              fallbackVoice,
              scope,
              workSignal,
              args.requestId
            );
            engine = 'breeze-personal-fallback';
            approvedVoice = fallbackVoice === APPROVED_VOICE_ID;
            label = approvedVoice ? '大肥鱼 · 机灵版' : 'Breeze 自定义音色';
          } else {
            object(result, [
              'requestId',
              'audioBase64',
              'mimeType',
              'engine',
              'voiceId',
              'voiceName',
              'approvedVoice',
              'fallback',
              'replayed',
              'payer'
            ]);
            if (
              result.requestId !== args.requestId ||
              result.mimeType !== 'audio/wav' ||
              !managedVoiceIdentity(
                result.engine === 'breeze-managed'
                  ? 'breeze'
                  : result.engine === 'reignix-managed'
                    ? 'reignix'
                    : '',
                result.voiceId
              ) ||
              result.approvedVoice !== true ||
              result.fallback !== false ||
              result.payer !== 'developer' ||
              typeof result.replayed !== 'boolean'
            )
              fail('VOICE_MANAGED_RESPONSE', '托管语音返回的音色或请求信息不匹配，未播放。');
            bytes = decodeUpload(result.audioBase64, 'audio/wav').bytes;
            engine = 'reignix-managed';
            label = '大肥鱼 · 机灵版';
            approvedVoice = true;
          }
        } else if (config.mode === 'windows') {
          if (process.platform !== 'win32')
            fail('VOICE_OFFLINE_UNAVAILABLE', '此设备不支持 Windows 离线中文备用朗读。');
          await fsp.writeFile(path.join(job, 'request.json'), JSON.stringify({ schema: 1, text }), {
            flag: 'wx',
            mode: 0o600
          });
          await fsp.writeFile(
            path.join(job, 'tts.ps1'),
            await fsp.readFile(path.join(__dirname, 'companion-tts.ps1')),
            { flag: 'wx', mode: 0o600 }
          );
          const powershell = path.join(
            process.env.SystemRoot || 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe'
          );
          await this.runProcess(
            powershell,
            [
              '-NoLogo',
              '-NoProfile',
              '-NonInteractive',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              path.join(job, 'tts.ps1')
            ],
            { signal: workSignal, timeoutMs: 45000, cwd: job, maxOutput: 65536 }
          );
          check(workSignal);
          bytes = await fsp.readFile(path.join(job, 'output.wav'));
          const metadata = JSON.parse(await fsp.readFile(path.join(job, 'voice.json'), 'utf8'));
          if (
            typeof metadata.voice !== 'string' ||
            metadata.voice.length > 200 ||
            !/^zh(?:-|$)/i.test(metadata.culture)
          )
            fail('VOICE_OFFLINE_UNAVAILABLE', '没有取得本机中文声线。');
          engine = 'windows-sapi-local';
          label = `${metadata.voice}（离线备用，非大肥鱼机灵版）`;
        } else {
          bytes = await this.personalSpeech(
            config,
            text,
            config.voiceId,
            scope,
            workSignal,
            args.requestId
          );
          engine = 'breeze';
          approvedVoice = config.voiceId === APPROVED_VOICE_ID;
          label = approvedVoice ? '大肥鱼 · 机灵版' : 'Breeze 自定义音色';
        }
        check(workSignal);
        if (!bytes.length || bytes.length > MAX_AUDIO_BYTES)
          fail('VOICE_AUDIO_LIMIT', '生成语音为空或超过大小限制。');
        const audio = await this.normalize(job, bytes, 'wav', 'speech', 120, workSignal);
        if (audio.info.peak < 0.002) fail('VOICE_AUDIO_INVALID', '生成语音没有可辨认的声音。');
        return {
          audioBase64: audio.bytes.toString('base64'),
          mimeType: 'audio/wav',
          durationMs: Math.round(audio.info.duration * 1000),
          envelope: audio.info.envelope,
          deliveryMode: dialogue.deliveryMode,
          sourceMessageId: reference.messageId,
          purpose: VOICE_PURPOSE,
          payer:
            config.mode === 'windows'
              ? 'local'
              : config.mode === 'breeze' || personalFallbackUsed
                ? 'user'
                : 'developer',
          personalFallbackUsed,
          engine,
          voiceId:
            config.mode === 'managed' && !personalFallbackUsed
              ? PUBLIC_VOICE_ID
              : config.mode === 'breeze' || personalFallbackUsed
                ? personalFallbackUsed
                  ? fallbackVoice
                  : config.voiceId
                : null,
          voiceName: label,
          approvedVoice,
          managed: engine === 'reignix-managed',
          fallback: config.mode === 'windows',
          commercialLicense: 'not_verified'
        };
      },
      scope
    );
  }
  dispatch(command, args = {}, options = {}) {
    if (command === 'companion.voice.get') {
      object(args, []);
      return this.get();
    }
    if (command === 'companion.voice.status') {
      object(args, []);
      return this.status(options);
    }
    if (command === 'companion.voice.save') return this.save(args);
    if (command === 'companion.voice.cancel') return this.cancel(args);
    if (command === 'companion.voice.transcribe') return this.transcribe(args, options);
    if (command === 'companion.voice.synthesize') return this.synthesize(args, options);
    fail('VOICE_COMMAND_UNKNOWN', '不支持的语音操作。');
  }
}
module.exports = {
  CompanionVoiceService,
  COMMANDS,
  VOICE_COMMANDS: COMMANDS,
  APPROVED_VOICE_ID,
  BREEZE_BASE,
  VOICE_INSTRUCTIONS,
  MAX_AUDIO_BYTES,
  MAX_RECORD_SECONDS,
  MAX_TEXT_CHARACTERS,
  CONVERSATION_NOTICE,
  VOICE_PURPOSE,
  decodeUpload,
  pcmWave
};
