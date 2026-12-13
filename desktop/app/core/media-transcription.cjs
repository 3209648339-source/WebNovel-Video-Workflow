'use strict';
// Offline speech recognition. Callers must resolve a registered project asset;
// this module never downloads URLs, translates, writes a manuscript, or infers visuals.
const fs = require('node:fs'),
  fsp = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const mediaFileIO = require('./media-file-io.cjs');
const MODEL_SHA = 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb';
const ENGINE_ARCHIVE_SHA = '6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb';
const ENGINE_SOURCE_REVISION = 'd1be6fde11ac6e0407606b4e42fe72d34add8037';
const EXTENSIONS = new Set([
  '.wav',
  '.mp3',
  '.mp4',
  '.m4a',
  '.mov',
  '.mkv',
  '.webm',
  '.ogg',
  '.oga',
  '.opus',
  '.flac',
  '.aac',
  '.wma',
  '.avi',
  '.m4v'
]);
const LANGUAGES = new Set(
  'auto en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su yue'.split(
    ' '
  )
);
// Runtime bytes are hashed on first use and whenever any filesystem identity or
// timestamp changes. This is process-local only; a new installation or process
// always performs the complete hash. Never cache the user's input or transcript here.
const verifiedRuntimeFiles = new Map();
function isTrustedOfflineEngine(engine, platform, arch) {
  if (platform !== 'darwin') return engine?.archiveSha256 === ENGINE_ARCHIVE_SHA;
  return (
    ['arm64', 'x64'].includes(arch) &&
    engine?.platform === `darwin-${arch}` &&
    engine.release === 'b5454' &&
    engine.commit === ENGINE_SOURCE_REVISION &&
    engine.executable === 'whisper-cli'
  );
}
function runtimeFingerprint(stat) {
  return [
    'dev',
    'ino',
    'mode',
    'nlink',
    'uid',
    'gid',
    'rdev',
    'size',
    'mtimeNs',
    'ctimeNs',
    'birthtimeNs'
  ]
    .map((key) => String(stat[key]))
    .join(':');
}
async function verifyRuntimeFile(file, record, signal) {
  check(signal);
  const stat = await fsp.lstat(file, { bigint: true }).catch(() => null),
    invalid = () => {
      verifiedRuntimeFiles.delete(file);
      throw error('TRANSCRIPTION_INTEGRITY', '离线转写模型或工具损坏，请重新安装软件。');
    };
  if (
    !stat?.isFile() ||
    stat.isSymbolicLink() ||
    stat.size !== BigInt(record.size) ||
    path.resolve(await fsp.realpath(file)).toLowerCase() !== path.resolve(file).toLowerCase()
  )
    invalid();
  const fingerprint = runtimeFingerprint(stat),
    previous = verifiedRuntimeFiles.get(file);
  if (previous?.fingerprint === fingerprint && previous.sha256 === record.sha256) return true;
  verifiedRuntimeFiles.delete(file);
  if ((await sha256(file, signal)) !== record.sha256) invalid();
  check(signal);
  const after = await fsp.lstat(file, { bigint: true }).catch(() => null);
  if (!after?.isFile() || after.isSymbolicLink() || runtimeFingerprint(after) !== fingerprint)
    invalid();
  if (verifiedRuntimeFiles.size >= 128)
    verifiedRuntimeFiles.delete(verifiedRuntimeFiles.keys().next().value);
  verifiedRuntimeFiles.set(file, { fingerprint, sha256: record.sha256 });
  return false;
}
function error(code, message) {
  return Object.assign(new Error(message), { code });
}
function abortReason(signal) {
  return typeof signal?.reason?.code === 'string' && signal.reason.code.startsWith('TRANSCRIPTION_')
    ? signal.reason
    : error('TRANSCRIPTION_CANCELLED', '已取消本地口播转写。');
}
function check(signal) {
  if (signal?.aborted) throw abortReason(signal);
}
function isInside(file, root) {
  const rel = path.relative(root, file);
  return !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}
function localFile(value) {
  if (
    typeof value !== 'string' ||
    !path.isAbsolute(value) ||
    /[\x00-\x1f]/.test(value) ||
    /^[/\\]{2}/.test(value) ||
    value.slice(2).includes(':')
  )
    throw error('INVALID_TRANSCRIPTION_PATH', '口播转写只接受本机已登记的音视频文件。');
  return path.resolve(value);
}
async function sha256(file, signal) {
  check(signal);
  const hash = crypto.createHash('sha256'),
    stream = fs.createReadStream(file);
  const abort = () => stream.destroy(error('TRANSCRIPTION_CANCELLED', '已取消本地口播转写。'));
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for await (const chunk of stream) {
      check(signal);
      hash.update(chunk);
    }
    check(signal);
    return hash.digest('hex');
  } finally {
    signal?.removeEventListener('abort', abort);
    stream.destroy();
  }
}
function runProcess(
  binary,
  args,
  { signal, timeoutMs = 60000, maxOutput = 4 * 1024 * 1024, cwd = path.dirname(binary) } = {}
) {
  check(signal);
  return new Promise((resolve, reject) => {
    let child,
      stdout = '',
      outputBytes = 0,
      settled = false,
      reason = null;
    const finish = (e, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      e ? reject(e) : resolve(result);
    };
    const stop = (e) => {
      if (reason) return;
      reason = e;
      child?.kill();
    };
    const abort = () => stop(abortReason(signal));
    const timer = setTimeout(
      () =>
        stop(error('TRANSCRIPTION_TIMEOUT', '本地口播转写超时，已停止；没有提交不完整的转写。')),
      timeoutMs
    );
    try {
      child = spawn(binary, args, {
        windowsHide: true,
        shell: false,
        cwd,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch {
      finish(error('TRANSCRIPTION_TOOL_UNAVAILABLE', '无法启动本地转写工具，请修复软件安装。'));
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.on('error', () =>
      finish(
        error(
          'TRANSCRIPTION_TOOL_UNAVAILABLE',
          '无法启动本地转写工具，请修复软件安装；运行库可从 Windows 开始菜单“REIGNIX - 修复口播转写组件”修复。'
        )
      )
    );
    child.stdout.on('data', (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutput)
        stop(error('TRANSCRIPTION_OUTPUT_LIMIT', '转写工具返回内容过大，已停止。'));
      else stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutput)
        stop(error('TRANSCRIPTION_OUTPUT_LIMIT', '转写工具返回内容过大，已停止。'));
    });
    child.on('close', (code) => {
      if (reason) return finish(reason);
      if (code !== 0) {
        const missing = [-1073741515, 3221225781, -1073741701, 3221225595].includes(code);
        return finish(
          error(
            missing ? 'TRANSCRIPTION_RUNTIME_MISSING' : 'TRANSCRIPTION_PROCESS_FAILED',
            missing
              ? '本地转写运行库缺失，请从软件的运行与环境依赖自检打开 Microsoft 官方下载页，安装 Visual C++ x64 运行库后重新打开软件。'
              : `本地音轨处理或转写失败（退出码 ${code}），未返回部分内容。`
          )
        );
      }
      finish(null, { stdout });
    });
  });
}
function parseTranscript(raw, duration) {
  if (
    !raw ||
    !Array.isArray(raw.transcription) ||
    raw.transcription.length > 20000 ||
    raw.params?.translate === true
  )
    throw error('TRANSCRIPTION_INVALID_RESULT', '转写结果结构无效或意外启用了翻译。');
  let previous = 0,
    totalChars = 0;
  const segments = raw.transcription.map((row) => {
    const start = Number(row.offsets?.from) / 1000,
      end = Number(row.offsets?.to) / 1000,
      text = row.text;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start ||
      start < previous - 0.25 ||
      end > duration + 1 ||
      typeof text !== 'string' ||
      text.length > 100000 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)
    )
      throw error('TRANSCRIPTION_INVALID_RESULT', '转写片段时间或内容无效，未返回部分内容。');
    previous = start;
    totalChars += text.length;
    if (totalChars > 1000000) throw error('TRANSCRIPTION_OUTPUT_LIMIT', '转写文本超过安全上限。');
    return { start, end: Math.min(duration, end), text: text.trim() };
  });
  return {
    segments,
    text: segments
      .map((s) => s.text)
      .filter(Boolean)
      .join('\n'),
    language:
      typeof raw.result?.language === 'string' && LANGUAGES.has(raw.result.language)
        ? raw.result.language
        : 'unknown'
  };
}
// Only the voice recorder path opts into this fast path. The flag is not proof:
// validate every byte of the complete 16 kHz mono PCM container before skipping
// the general media decoder. No duration or metadata supplied by a caller is used.
function normalizedPcmInfo(bytes, maxDuration) {
  const invalid = () => {
    throw error('TRANSCRIPTION_NORMALIZED_PCM', '预处理录音不是完整的 16 kHz 单声道 PCM 音频。');
  };
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 44 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length
  )
    invalid();
  let format = false,
    dataBytes = null,
    at = 12;
  while (at < bytes.length) {
    if (at + 8 > bytes.length) invalid();
    const kind = bytes.toString('ascii', at, at + 4),
      size = bytes.readUInt32LE(at + 4),
      start = at + 8,
      end = start + size;
    if (end > bytes.length || end + (size & 1) > bytes.length) invalid();
    if (kind === 'fmt ') {
      if (
        format ||
        size < 16 ||
        bytes.readUInt16LE(start) !== 1 ||
        bytes.readUInt16LE(start + 2) !== 1 ||
        bytes.readUInt32LE(start + 4) !== 16000 ||
        bytes.readUInt32LE(start + 8) !== 32000 ||
        bytes.readUInt16LE(start + 12) !== 2 ||
        bytes.readUInt16LE(start + 14) !== 16
      )
        invalid();
      format = true;
    }
    if (kind === 'data') {
      if (dataBytes !== null || size === 0 || size % 2) invalid();
      dataBytes = size;
    }
    at = end + (size & 1);
  }
  if (!format || dataBytes === null) invalid();
  const duration = dataBytes / 32000;
  if (duration > maxDuration)
    throw error('TRANSCRIPTION_DURATION_LIMIT', '解码音轨时长超限，未提交部分转写。');
  return { duration };
}
function waitForTurn(promise, signal) {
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
    promise.then(
      () => {
        cleanup();
        try {
          check(signal);
          resolve();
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
class MediaTranscriptionService {
  constructor({
    dataDir,
    ffmpegPath,
    ffprobePath,
    vendorDir,
    maxDuration = 1800,
    maxFileBytes = 1024 * 1024 * 1024,
    timeoutMs = 30 * 60 * 1000,
    allowedRoots,
    threads
  } = {}) {
    if (!dataDir || !path.isAbsolute(dataDir))
      throw error('TRANSCRIPTION_DATA_REQUIRED', '本地转写需要私有数据目录。');
    this.vendorDir = path.resolve(
      vendorDir ||
        (ffmpegPath && path.isAbsolute(ffmpegPath)
          ? path.dirname(ffmpegPath)
          : path.join(__dirname, '../../vendor'))
    );
    const extension = process.platform === 'darwin' ? '' : '.exe';
    this.ffmpegPath = path.resolve(ffmpegPath || path.join(this.vendorDir, 'ffmpeg' + extension));
    this.ffprobePath = path.resolve(
      ffprobePath || path.join(this.vendorDir, 'ffprobe' + extension)
    );
    this.root = path.join(this.vendorDir, 'whisper');
    this.cacheDir = path.join(path.resolve(dataDir), 'media-transcription');
    this.maxDuration =
      Number.isFinite(maxDuration) && maxDuration > 0 ? Math.min(maxDuration, 1800) : 1800;
    this.maxFileBytes = maxFileBytes;
    this.timeoutMs = timeoutMs;
    this.allowedRoots = (allowedRoots || []).map((p) => path.resolve(p));
    this.threads = Math.min(
      8,
      Math.max(
        1,
        Math.floor(threads || Math.min(4, os.availableParallelism?.() || os.cpus().length))
      )
    );
    this.controllers = new Set();
    this.tail = Promise.resolve();
    this.closed = false;
  }
  close() {
    this.closed = true;
    for (const c of this.controllers)
      c.abort(error('TRANSCRIPTION_CANCELLED', '软件关闭，已停止本地转写。'));
  }
  async verifyRuntime(signal) {
    check(signal);
    let manifest;
    try {
      manifest = JSON.parse(
        (await fsp.readFile(path.join(this.root, 'manifest.json'), 'utf8')).replace(/^\uFEFF/, '')
      );
    } catch {
      throw error('TRANSCRIPTION_NOT_INSTALLED', '离线转写组件未安装完整，请重新安装软件。');
    }
    if (
      manifest.schema !== 'mobi.offline-asr.v1' ||
      manifest.model?.sha256 !== MODEL_SHA ||
      !isTrustedOfflineEngine(manifest.engine, process.platform, process.arch) ||
      !Array.isArray(manifest.engine.files) ||
      !manifest.engine.files.length
    )
      throw error('TRANSCRIPTION_INTEGRITY', '离线转写组件校验清单不匹配。');
    const records = [
      ...manifest.engine.files,
      { path: manifest.model.file, size: manifest.model.size, sha256: MODEL_SHA }
    ];
    let cacheHits = 0;
    for (const record of records) {
      if (
        typeof record.path !== 'string' ||
        !/^[a-zA-Z0-9_./-]+$/.test(record.path) ||
        record.path.includes('..') ||
        !Number.isSafeInteger(record.size) ||
        record.size < 0 ||
        !/^[a-f0-9]{64}$/.test(record.sha256)
      )
        throw error('TRANSCRIPTION_INTEGRITY', '离线转写组件清单格式无效。');
      const file = path.resolve(this.root, record.path);
      if (!isInside(file, this.root))
        throw error('TRANSCRIPTION_INTEGRITY', '离线转写组件路径无效。');
      if (await verifyRuntimeFile(file, record, signal)) cacheHits++;
    }
    const binary = path.resolve(this.root, manifest.engine.executable);
    if (!manifest.engine.files.some((f) => path.resolve(this.root, f.path) === binary))
      throw error('TRANSCRIPTION_INTEGRITY', '离线转写工具不在已验证清单中。');
    return {
      manifest,
      binary,
      modelPath: path.resolve(this.root, manifest.model.file),
      engineSha: crypto
        .createHash('sha256')
        .update(JSON.stringify(manifest.engine.files))
        .digest('hex'),
      cacheHits,
      verifiedFiles: records.length
    };
  }
  async transcribe({ filePath, signal, language = 'auto', normalizedPcm = false } = {}) {
    if (this.closed) throw error('TRANSCRIPTION_CLOSED', '本地转写服务已关闭。');
    if (!LANGUAGES.has(language)) throw error('TRANSCRIPTION_LANGUAGE', '转写语言代码无效。');
    check(signal);
    const controller = new AbortController(),
      abort = () => controller.abort(error('TRANSCRIPTION_CANCELLED', '已取消本地口播转写。'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    this.controllers.add(controller);
    const before = this.tail;
    let release;
    const current = new Promise((r) => (release = r));
    this.tail = before.then(() => current);
    let jobDir, timer;
    try {
      await waitForTurn(before, controller.signal);
      check(controller.signal);
      timer = setTimeout(
        () =>
          controller.abort(
            error('TRANSCRIPTION_TIMEOUT', '本地口播转写超时，未提交不完整的转写。')
          ),
        this.timeoutMs
      );
      const started = Date.now();
      const file = localFile(filePath),
        stat = await fsp.lstat(file).catch(() => null);
      if (!stat?.isFile() || stat.isSymbolicLink())
        throw error('TRANSCRIPTION_FILE_NOT_FOUND', '登记的音视频文件不存在或不是普通文件。');
      if (stat.size <= 0 || stat.size > this.maxFileBytes)
        throw error('TRANSCRIPTION_FILE_LIMIT', '音视频文件为空或超过本地转写大小上限。');
      if (!EXTENSIONS.has(path.extname(file).toLowerCase()))
        throw error('TRANSCRIPTION_FORMAT', '此文件格式不支持口播转写。');
      const real = await fsp.realpath(file);
      if (this.allowedRoots.length && !this.allowedRoots.some((r) => isInside(real, r)))
        throw error('TRANSCRIPTION_PATH_DENIED', '音视频文件不在允许的素材目录中。');
      const runtime = await this.verifyRuntime(controller.signal),
        runtimeMs = Date.now() - started,
        assetSha256 = await sha256(real, controller.signal),
        cacheKey = crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              v: 1,
              assetSha256,
              model: MODEL_SHA,
              engine: runtime.engineSha,
              language
            })
          )
          .digest('hex');
      await fsp.mkdir(this.cacheDir, { recursive: true });
      let normalizedBytes, normalizedInfo;
      if (normalizedPcm === true) {
        if (stat.size > Math.ceil(this.maxDuration * 32000) + 65536)
          throw error('TRANSCRIPTION_DURATION_LIMIT', '解码音轨时长超限，未提交部分转写。');
        normalizedBytes = await fsp.readFile(real);
        check(controller.signal);
        if (crypto.createHash('sha256').update(normalizedBytes).digest('hex') !== assetSha256)
          throw error('TRANSCRIPTION_SOURCE_CHANGED', '转写期间源文件发生变化，请重新读取素材。');
        normalizedInfo = normalizedPcmInfo(normalizedBytes, this.maxDuration);
      }
      const cacheFile = path.join(this.cacheDir, cacheKey + '.json');
      try {
        const s = await fsp.lstat(cacheFile);
        if (s.isFile() && !s.isSymbolicLink() && s.size < 10 * 1024 * 1024) {
          const cached = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
          if (
            cached.cacheKey === cacheKey &&
            cached.complete === true &&
            cached.provenance?.assetSha256 === assetSha256 &&
            cached.model?.sha256 === MODEL_SHA &&
            cached.duration > 0 &&
            cached.duration <= this.maxDuration
          ) {
            const normalized = parseTranscript(
              {
                transcription: cached.segments.map((s) => ({
                  offsets: { from: s.start * 1000, to: s.end * 1000 },
                  text: s.text
                })),
                result: { language: cached.language }
              },
              cached.duration
            );
            if (normalized.text === cached.text) {
              check(controller.signal);
              return { ...cached, cached: true };
            }
          }
        }
      } catch (e) {
        if (e.code === 'TRANSCRIPTION_CANCELLED' || e.code === 'TRANSCRIPTION_TIMEOUT') throw e;
      }
      jobDir = await fsp.mkdtemp(path.join(this.cacheDir, '.job-'));
      const run = (bin, args, limit = 60000) =>
        runProcess(bin, args, {
          signal: controller.signal,
          timeoutMs: Math.max(1, Math.min(limit, this.timeoutMs - (Date.now() - started)))
        });
      const preparationStarted = Date.now(),
        wav = path.join(jobDir, 'audio.wav'),
        maxPcmBytes = Math.ceil(this.maxDuration * 32000) + 65536;
      let sourceDuration, duration, audio;
      if (normalizedPcm === true) {
        duration = sourceDuration = normalizedInfo.duration;
        audio = { index: 0 };
        await fsp.writeFile(wav, normalizedBytes, { flag: 'wx', mode: 0o600 });
      } else {
        const probe = JSON.parse(
          (
            await run(this.ffprobePath, [
              '-v',
              'error',
              '-protocol_whitelist',
              'file,pipe',
              '-show_format',
              '-show_streams',
              '-of',
              'json',
              real
            ])
          ).stdout
        );
        audio = probe.streams?.find((s) => s.codec_type === 'audio');
        if (!audio) throw error('TRANSCRIPTION_NO_AUDIO', '这个素材没有音轨，不能进行口播转写。');
        sourceDuration = Number(probe.format?.duration || audio.duration);
        if (!Number.isFinite(sourceDuration) || sourceDuration <= 0)
          throw error('TRANSCRIPTION_DURATION_UNKNOWN', '无法确认音轨完整时长，未进行部分转写。');
        if (sourceDuration > this.maxDuration)
          throw error(
            'TRANSCRIPTION_DURATION_LIMIT',
            `口播转写最多处理 ${this.maxDuration / 60} 分钟，请先明确分段；没有自动截断。`
          );
        await run(
          this.ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostdin',
            '-n',
            '-protocol_whitelist',
            'file,pipe',
            '-i',
            real,
            '-map',
            '0:a:0',
            '-vn',
            '-sn',
            '-dn',
            '-ac',
            '1',
            '-ar',
            '16000',
            '-c:a',
            'pcm_s16le',
            '-fs',
            String(maxPcmBytes),
            wav
          ],
          10 * 60 * 1000
        );
        const waveStat = await fsp.stat(wav);
        if (waveStat.size >= maxPcmBytes)
          throw error('TRANSCRIPTION_DURATION_LIMIT', '解码音轨超过时长上限，未提交截断的转写。');
        const wave = JSON.parse(
          (await run(this.ffprobePath, ['-v', 'error', '-show_format', '-of', 'json', wav])).stdout
        );
        duration = Number(wave.format?.duration);
        if (!Number.isFinite(duration) || duration <= 0 || duration > this.maxDuration)
          throw error('TRANSCRIPTION_DURATION_LIMIT', '解码音轨时长无效或超限，未提交部分转写。');
      }
      // Whisper uses an ASCII relative filename inside this private job directory.
      // Keep its copy independent: hard-linking changes the verified source's
      // link count and ctime while another process may be checking its integrity.
      const localModel = path.join(jobDir, 'model.bin');
      try {
        const copied = await mediaFileIO.scan(runtime.modelPath, {
          destination: localModel,
          maxBytes: runtime.manifest.model.size,
          expectedSha256: MODEL_SHA,
          signal: controller.signal
        });
        if (copied.size !== runtime.manifest.model.size)
          throw error('TRANSCRIPTION_INTEGRITY', '离线转写模型副本与校验清单不一致。');
      } catch (e) {
        if (['MEDIA_FILE_LIMIT', 'MEDIA_FILE_CHANGED', 'OUTPUT_INTEGRITY'].includes(e.code))
          throw error('TRANSCRIPTION_INTEGRITY', '离线转写模型副本与校验清单不一致。');
        throw e;
      }
      check(controller.signal);
      const preparationMs = Date.now() - preparationStarted,
        inferenceStarted = Date.now(),
        prefix = path.join(jobDir, 'transcript');
      await runProcess(
        runtime.binary,
        [
          '-m',
          'model.bin',
          '-f',
          'audio.wav',
          '-l',
          language,
          '-ng',
          '-oj',
          '-of',
          'transcript',
          '-t',
          String(this.threads),
          '-np'
        ],
        {
          signal: controller.signal,
          timeoutMs: Math.max(1, this.timeoutMs - (Date.now() - started)),
          cwd: jobDir
        }
      );
      const inferenceMs = Date.now() - inferenceStarted;
      const outFile = prefix + '.json',
        outStat = await fsp.stat(outFile).catch(() => null);
      if (!outStat?.isFile() || outStat.size > 10 * 1024 * 1024)
        throw error('TRANSCRIPTION_INVALID_RESULT', '本地转写没有返回完整结果。');
      const raw = JSON.parse(await fsp.readFile(outFile, 'utf8')),
        normalized = parseTranscript(raw, duration);
      check(controller.signal);
      // Source integrity is checked again: a changed source can never inherit an old transcript.
      if ((await sha256(real, controller.signal)) !== assetSha256)
        throw error('TRANSCRIPTION_SOURCE_CHANGED', '转写期间源文件发生变化，请重新读取素材。');
      const result = {
        kind: 'speech_transcript',
        text: normalized.text,
        segments: normalized.segments,
        duration,
        sourceDuration,
        language: normalized.language,
        requestedLanguage: language,
        model: { name: runtime.manifest.model.name, sha256: MODEL_SHA },
        provenance: {
          engine: 'whisper.cpp',
          version: runtime.manifest.engine.version,
          engineSha256: runtime.engineSha,
          modelRevision: runtime.manifest.model.revision,
          assetSha256,
          source: 'local_asset_audio',
          mode: 'transcribe',
          translated: false,
          inferred: false,
          audioStreamIndex: audio.index,
          processedAudioDuration: duration,
          notice: '本地自动语音识别原文，未翻译、未推断画面；可能有识别错误，请对照音轨核对。'
        },
        complete: true,
        cached: false,
        cacheKey,
        createdAt: new Date().toISOString()
      };
      result.timings = {
        runtimeMs,
        runtimeCacheHits: runtime.cacheHits,
        runtimeFiles: runtime.verifiedFiles,
        preparationMs,
        inferenceMs,
        totalMs: Date.now() - started,
        normalizedPcm: normalizedPcm === true
      };
      const temp = path.join(jobDir, 'cache.json');
      await fsp.writeFile(temp, JSON.stringify(result), { flag: 'wx', mode: 0o600 });
      check(controller.signal);
      await fsp.rename(temp, cacheFile);
      return result;
    } catch (e) {
      if (controller.signal.aborted) check(controller.signal);
      if (e.code?.startsWith('TRANSCRIPTION_') || e.code === 'INVALID_TRANSCRIPTION_PATH') throw e;
      throw error('TRANSCRIPTION_FAILED', '本地口播转写失败，未返回部分内容；源素材保持不变。');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      this.controllers.delete(controller);
      if (jobDir && isInside(jobDir, this.cacheDir) && path.basename(jobDir).startsWith('.job-'))
        await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      release();
    }
  }
}
module.exports = {
  MediaTranscriptionService,
  parseTranscript,
  normalizedPcmInfo,
  runProcess,
  isTrustedOfflineEngine,
  MODEL_SHA
};
