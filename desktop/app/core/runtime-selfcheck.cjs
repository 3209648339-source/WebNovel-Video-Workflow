'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { MediaTranscriptionService, runProcess } = require('./media-transcription.cjs');

const RUNTIME_SELFCHECK_COMMANDS = [
  'runtime.selfcheck.status',
  'runtime.selfcheck.run',
  'runtime.selfcheck.repair'
];
const VC_RUNTIME_HELP = 'https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/';
const failure = (code, message) => Object.assign(new Error(message), { code });
const PUBLIC_CHECKS = {
  ffmpeg: {
    id: 'media-processing',
    name: '音视频处理',
    purpose: '剪辑、合成、字幕与视频导出',
    ready: '音视频处理所需功能检查通过。'
  },
  ffprobe: {
    id: 'media-inspection',
    name: '媒体信息读取',
    purpose: '素材分析与导出结果检查',
    ready: '视频尺寸、时长、帧率和音轨读取检查通过。'
  },
  transcription: {
    id: 'speech-recognition',
    name: '本地语音识别',
    purpose: '口播提取和字幕识别',
    ready: '本地语音识别所需组件检查通过。'
  },
  browser: {
    id: 'browser',
    name: '网页访问',
    purpose: '平台登录、网页阅读与公开资料采集',
    ready: '网页访问功能已就绪。网站连通和登录请在相应平台检查。'
  },
  data: {
    id: 'storage',
    name: '资料保存与磁盘',
    purpose: '作品、素材与配置保存',
    ready: '资料读写检查通过。'
  },
  database: {
    id: 'works',
    name: '作品读取',
    purpose: '作品内容与历史版本读取',
    ready: '作品读取和完整性检查通过。'
  },
  desktop: {
    id: 'desktop-responsiveness',
    name: '本机窗口与资源',
    purpose: '约一秒内的本机响应和资源占用，以及自本次打开后记录的窗口异常。',
    ready: '本机响应采样完成。'
  },
  service: {
    id: 'service-reachability',
    name: '账号服务连通',
    purpose: '只检查账号服务能否响应，模型和榜单服务各有独立的运行状态。',
    ready: '账号服务已响应。'
  }
};

// Probe output remains internal. Both progressive and completed responses use this
// allowlist so native banners, paths, manifests and raw errors never reach the UI.
function publicResult(result) {
  if (!result) return null;
  return {
    startedAt: result.startedAt,
    checkedAt: result.checkedAt,
    items: result.items.flatMap((item) => {
      const info = PUBLIC_CHECKS[item.id];
      if (!info) return [];
      const status = ['checking', 'ready', 'warning', 'missing', 'error', 'unavailable'].includes(
        item.status
      )
        ? item.status
        : 'error';
      const row = { id: info.id, name: info.name, purpose: info.purpose, status };
      if (status === 'checking') row.detail = '正在检查此项功能。';
      else if (status === 'ready') row.detail = info.ready;
      else {
        row.detail =
          status === 'missing'
            ? `${info.name}所需组件缺失。`
            : status === 'unavailable'
              ? `${info.name}在当前环境暂不可用。`
              : status === 'warning'
                ? `${info.name}需要留意。`
                : `${info.name}检查未通过。`;
        row.guidance =
          item.id === 'data'
            ? '请确认资料保存位置可以读写，并检查磁盘剩余空间，然后重新检查。'
            : item.id === 'database'
              ? '请先保留并备份作品资料，重新打开软件后检查；仍有异常请联系维护。'
              : item.id === 'browser'
                ? '请重新打开桌面软件后检查；仍不可用请使用完整安装包修复软件。'
                : '请使用完整的 REIGNIX 安装包修复软件，然后重新检查。';
      }
      if (item.id === 'data' && ['ready', 'warning'].includes(status)) {
        if (Number.isFinite(item.freeBytes) && item.freeBytes >= 0) {
          row.detail = `资料读写检查通过，所在磁盘可用 ${(item.freeBytes / 1024 ** 3).toFixed(1)} GB。`;
          if (item.freeBytes < 1024 ** 3)
            row.guidance = '可用空间低于 1 GB，生成和导出前请整理磁盘空间。';
        } else if (status === 'warning') {
          row.detail = '资料读写检查通过，暂时无法确认磁盘剩余空间。';
          row.guidance = '请在文件管理器中检查磁盘剩余空间。';
        }
      }
      if (item.id === 'desktop' && ['ready', 'warning'].includes(status)) {
        row.detail = [
          `主程序采样最长延迟 ${item.worstDelayMs} 毫秒`,
          `界面无响应 ${item.unresponsiveCount} 次`,
          `界面进程异常退出 ${item.abnormalExits} 次`,
          `${item.processCount} 个程序进程`,
          Number.isFinite(item.cpuPercent) ? `占整机 CPU ${item.cpuPercent}%` : '',
          Number.isFinite(item.memoryMib) ? `工作集合计 ${item.memoryMib} MB（含共享内存）` : ''
        ]
          .filter(Boolean)
          .join(' · ');
        if (item.currentUnresponsive) row.detail += '。主窗口当前未响应。';
        row.guidance =
          status === 'warning'
            ? '记录发生时正在使用的功能。下面的账号服务检查可以提供另一项线索。'
            : '这是当前时段的样本。间歇卡顿发生后可再检查一次，查看窗口是否留下记录。';
      }
      if (item.id === 'service' && ['ready', 'warning'].includes(status)) {
        row.detail =
          status === 'ready'
            ? `已收到健康检查响应，耗时 ${item.latencyMs} 毫秒。`
            : item.timedOut
              ? '健康检查等待 4 秒仍未响应。'
              : Number.isInteger(item.httpStatus)
                ? `健康检查返回 HTTP ${item.httpStatus}。`
                : '暂时无法连接账号服务。';
        if (status === 'warning')
          row.guidance = '可查看网络连接后重试。单次结果不足以判断服务器负载。';
      }
      if (item.id === 'transcription' && item.repairId === 'whisper-vc' && status === 'error') {
        row.repairId = 'speech-runtime';
        row.guidance = '请从 Microsoft 官方页面下载安装 x64 运行库，完成后重新检查。';
      }
      return [row];
    })
  };
}

class RuntimeSelfcheck {
  constructor({
    dataDir,
    ffmpegPath,
    ffprobePath,
    platformBrowser,
    desktopHealth,
    store,
    openExternal
  } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.ffmpegPath = ffmpegPath || 'ffmpeg';
    this.ffprobePath = ffprobePath || 'ffprobe';
    this.vendorDir = path.isAbsolute(this.ffmpegPath)
      ? path.dirname(this.ffmpegPath)
      : path.resolve(__dirname, '../../vendor');
    this.platformBrowser = platformBrowser;
    this.desktopHealth = desktopHealth;
    this.store = store;
    this.openExternal = openExternal;
    this.result = null;
    this.running = null;
    this.repairing = null;
    this.closed = false;
    this.controller = null;
  }

  status() {
    return { running: !!this.running, result: publicResult(this.result) };
  }

  async binary(binary, args, signal) {
    return runProcess(binary, args, {
      signal,
      timeoutMs: 12000,
      maxOutput: 512 * 1024,
      cwd: path.isAbsolute(binary) ? path.dirname(binary) : this.dataDir
    });
  }

  async checkFFmpeg(signal) {
    const version = await this.binary(this.ffmpegPath, ['-version'], signal);
    const line = version.stdout.split(/\r?\n/)[0];
    if (!/^ffmpeg version /i.test(line))
      throw failure('WRONG_EXECUTABLE', '当前音视频程序未返回有效的 FFmpeg 版本。');
    const [encoders, filters] = await Promise.all([
      this.binary(this.ffmpegPath, ['-hide_banner', '-encoders'], signal),
      this.binary(this.ffmpegPath, ['-hide_banner', '-filters'], signal)
    ]);
    const missing = [
      ...['libx264', 'aac'].filter((name) => !new RegExp(`\\b${name}\\b`).test(encoders.stdout)),
      ...['drawtext', 'scale', 'overlay', 'concat'].filter(
        (name) => !new RegExp(`\\b${name}\\b`).test(filters.stdout)
      )
    ];
    if (missing.length)
      throw failure('MEDIA_CAPABILITY_MISSING', `当前 FFmpeg 缺少 ${missing.join('、')}。`);
    return {
      status: 'ready',
      detail: 'H.264、AAC 编码和字幕、缩放、叠加、拼接组件可用。',
      version: line.slice(0, 180),
      location: this.ffmpegPath
    };
  }

  async checkFFprobe(signal) {
    const value = await this.binary(this.ffprobePath, ['-version'], signal);
    const line = value.stdout.split(/\r?\n/)[0];
    if (!/^ffprobe version /i.test(line))
      throw failure('WRONG_EXECUTABLE', '当前媒体信息程序未返回有效的 FFprobe 版本。');
    return {
      status: 'ready',
      detail: '视频尺寸、时长、帧率和音轨读取组件可启动。',
      version: line.slice(0, 180),
      location: this.ffprobePath
    };
  }

  async checkTranscription(signal) {
    // The same verifier is used by real transcription; existence alone is insufficient.
    const service = new MediaTranscriptionService({
      dataDir: this.dataDir,
      ffmpegPath: this.ffmpegPath,
      ffprobePath: this.ffprobePath,
      vendorDir: this.vendorDir
    });
    const runtime = await service.verifyRuntime(signal);
    const target = runtime.manifest.engine.platform;
    const current = `${process.platform}-${process.arch}`;
    if (target !== current)
      return {
        status: 'unavailable',
        detail: `当前识别组件适用于 ${target}，本机为 ${current}。`,
        location: runtime.binary,
        guidance: '此平台需要提供与识别组件校验清单配套的本地引擎。'
      };
    await this.binary(runtime.binary, ['--help'], signal);
    return {
      status: 'ready',
      detail: `识别引擎已启动；多语言模型及 ${runtime.verifiedFiles} 个组件文件校验通过。`,
      version: `${runtime.manifest.engine.name} ${runtime.manifest.engine.version}`,
      location: runtime.modelPath
    };
  }

  async checkBrowser() {
    if (!process.versions.electron || !process.versions.chrome || !this.platformBrowser?.list)
      return {
        status: 'unavailable',
        detail: '当前运行环境未连接桌面内置浏览器。',
        guidance: '请从正式桌面软件打开设置，再运行检查。'
      };
    const value = await this.platformBrowser.list();
    if (!Array.isArray(value?.platforms))
      throw failure('BROWSER_UNAVAILABLE', '内置浏览器未返回可用的平台列表。');
    return {
      status: 'ready',
      detail: `内置浏览器接口可用，已注册 ${value.platforms.length} 个平台。网站连通和登录需在相应平台检查。`,
      version: `Chromium ${process.versions.chrome} · Electron ${process.versions.electron}`
    };
  }

  async checkData() {
    const filename = path.join(this.dataDir, `.runtime-selfcheck-${crypto.randomUUID()}`);
    const marker = crypto.randomBytes(24);
    let created = false;
    try {
      await fs.writeFile(filename, marker, { flag: 'wx', mode: 0o600 });
      created = true;
      if (!(await fs.readFile(filename)).equals(marker))
        throw failure('DATA_READBACK_FAILED', '资料目录写入后的读取结果不一致。');
    } finally {
      if (created) await fs.unlink(filename);
    }
    let space;
    try {
      const volume = await fs.statfs(this.dataDir);
      space = Number(volume.bavail) * Number(volume.bsize);
    } catch {
      return {
        status: 'warning',
        detail: '资料目录读写通过，系统未返回所在磁盘的剩余空间。',
        location: this.dataDir,
        guidance: '请在文件管理器中查看此磁盘的剩余空间。'
      };
    }
    const lowSpace = space < 1024 ** 3;
    return {
      status: lowSpace ? 'warning' : 'ready',
      detail: `资料目录读写通过，所在磁盘可用 ${(space / 1024 ** 3).toFixed(1)} GB。`,
      freeBytes: space,
      location: this.dataDir,
      ...(lowSpace ? { guidance: '可用空间低于 1 GB，生成和导出前请整理磁盘空间。' } : {})
    };
  }

  async checkDatabase() {
    if (!this.store?.db) return { status: 'unavailable', detail: '当前运行环境未连接作品数据库。' };
    const rows = this.store.db.prepare('PRAGMA quick_check(1)').all();
    if (!rows.length || rows.some((row) => Object.values(row)[0] !== 'ok'))
      throw failure(
        'DATABASE_CHECK_FAILED',
        '作品数据库快速完整性检查发现异常。请保留资料目录并联系维护。'
      );
    const version = this.store.db.prepare('SELECT sqlite_version() AS version').get().version;
    return {
      status: 'ready',
      detail: '作品数据库可读，快速完整性检查通过。',
      version: `SQLite ${version}`
    };
  }

  run() {
    if (this.closed) return Promise.reject(failure('RUNTIME_CHECK_CLOSED', '软件正在退出。'));
    if (this.running) return this.running;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    const checks = [
      ['ffmpeg', '音视频处理', '剪辑、合成、字幕与视频导出', () => this.checkFFmpeg(signal)],
      ['ffprobe', '媒体信息读取', '素材分析与导出结果检查', () => this.checkFFprobe(signal)],
      [
        'transcription',
        '本地语音识别',
        '口播提取和字幕识别',
        () => this.checkTranscription(signal)
      ],
      ['browser', '内置浏览器', '平台登录、网页阅读与公开资料采集', () => this.checkBrowser()],
      ['data', '资料目录与磁盘', '作品、素材与配置保存', () => this.checkData()],
      ['database', '作品数据库', '作品内容与历史版本读取', () => this.checkDatabase()]
    ];
    const desktopSample = this.desktopHealth?.local(signal);
    if (desktopSample) {
      checks.unshift(
        ['desktop', '本机窗口与资源', PUBLIC_CHECKS.desktop.purpose, () => desktopSample],
        [
          'service',
          '账号服务连通',
          PUBLIC_CHECKS.service.purpose,
          () => this.desktopHealth.service(signal)
        ]
      );
    }
    this.result = {
      startedAt: new Date().toISOString(),
      checkedAt: null,
      platform: `${process.platform}-${process.arch}`,
      items: checks.map(([id, name, purpose]) => ({ id, name, purpose, status: 'checking' }))
    };
    this.running = Promise.all(
      checks.map(async ([id, name, purpose, check], index) => {
        let result;
        try {
          // Sample regular app activity before launching the other self-checks' native tools.
          if (desktopSample && id !== 'desktop' && id !== 'service')
            await desktopSample.catch(() => {});
          result = await check();
        } catch (error) {
          const runtimeMissing = [
            'TRANSCRIPTION_RUNTIME_MISSING',
            'TRANSCRIPTION_TOOL_UNAVAILABLE'
          ].includes(error.code);
          const code = String(error.code || 'CHECK_FAILED');
          result = {
            status: code === 'TRANSCRIPTION_NOT_INSTALLED' ? 'missing' : 'error',
            code,
            detail: error.code ? error.message : '检查遇到系统错误，请重试。',
            guidance:
              id === 'data'
                ? '确认当前资料目录可访问且允许写入，然后重新检查。'
                : id === 'database'
                  ? '请先备份资料目录，再联系维护处理数据库异常。'
                  : runtimeMissing && id === 'transcription'
                    ? '请从 Microsoft 官方页面安装 Visual C++ x64 运行库，完成后重新检查。'
                    : '请使用完整的 REIGNIX 安装包修复安装，然后重新检查。',
            ...(runtimeMissing &&
            id === 'transcription' &&
            this.openExternal &&
            process.platform === 'win32'
              ? { repairId: 'whisper-vc' }
              : {})
          };
        }
        this.result.items[index] = { id, name, purpose, ...result };
      })
    )
      .then(() => {
        this.result.checkedAt = new Date().toISOString();
        return publicResult(this.result);
      })
      .finally(() => {
        this.running = null;
        this.controller = null;
      });
    return this.running;
  }

  async repair(id) {
    if (this.closed) throw failure('RUNTIME_CHECK_CLOSED', '软件正在退出。');
    if (
      !['speech-runtime', 'whisper-vc'].includes(id) ||
      process.platform !== 'win32' ||
      !this.openExternal
    )
      throw failure('RUNTIME_REPAIR_UNAVAILABLE', '当前环境无法打开 Microsoft 官方下载页。');
    if (this.repairing) return this.repairing;
    this.repairing = (async () => {
      await this.openExternal(VC_RUNTIME_HELP);
      return {
        opened: true,
        message: 'Microsoft 官方下载页已打开。安装 x64 运行库后，请重新检查。'
      };
    })()
      .catch(() => {
        throw failure(
          'RUNTIME_REPAIR_FAILED',
          '未能打开 Microsoft 官方下载页，请检查默认浏览器后重试。'
        );
      })
      .finally(() => {
        this.repairing = null;
      });
    return this.repairing;
  }

  dispatch(command, args = {}) {
    if (command === 'runtime.selfcheck.status') return this.status();
    if (command === 'runtime.selfcheck.run') return this.run();
    if (command === 'runtime.selfcheck.repair') return this.repair(args?.id);
    throw failure('UNKNOWN_COMMAND', '未知的运行环境检查操作。');
  }

  close() {
    this.closed = true;
    this.controller?.abort();
    return this.running?.catch(() => {});
  }
}

module.exports = { RuntimeSelfcheck, RUNTIME_SELFCHECK_COMMANDS };
