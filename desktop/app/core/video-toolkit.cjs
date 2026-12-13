'use strict';
// Local video tools adapted from the ECutAuto media pipelines.
// Everything runs on registered project assets and imports the result back
// through StudioStore, so the normal asset integrity and revision checks apply.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const media = require('./media.cjs');
const {
  normalizeOutputProfile,
  videoEncodingArgs,
  inputRangeFilter,
  audioEncodingArgs,
  verifyOutputProfile
} = require('./video-output-profile.cjs');
const { VideoEditResults } = require('./video-edit-results.cjs');
const { MediaTranscriptionService } = require('./media-transcription.cjs');
const {
  EFFECT_CARDS,
  normalizeProcessing,
  normalizeEffects,
  appendProcessing,
  buildProcessGraph,
  varyEffects,
  canvasTarget
} = require('./video-processing.cjs');

function overlayFont(textFiles) {
  const windowsFonts = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts');
  const fonts = {
    win32: ['msyh.ttc', 'simhei.ttf', 'simsun.ttc'].map((name) => path.join(windowsFonts, name)),
    darwin: [
      '/System/Library/Fonts/PingFang.ttc',
      '/System/Library/Fonts/Supplemental/Songti.ttc',
      '/System/Library/Fonts/Songti.ttc',
      '/Library/Fonts/Arial Unicode.ttf'
    ],
    linux: [
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'
    ]
  }[process.platform] || [];
  const needsEastAsianFont = textFiles.some(({ text }) =>
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)
  );
  if (!needsEastAsianFont) {
    fonts.push(
      ...({
        win32: [path.join(windowsFonts, 'arial.ttf')],
        darwin: ['/System/Library/Fonts/Helvetica.ttc'],
        linux: ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']
      }[process.platform] || [])
    );
  }
  const installed = fonts.find((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!installed)
    fail('VIDEO_OVERLAY_FONT_MISSING', '找不到字幕或文字水印所需字体，请安装系统字体后重试。');
  return installed;
}

const COMMANDS = [
  'video.tools.effects',
  'video.tools.imagesToVideo',
  'video.tools.mix',
  'video.tools.autoMix',
  'video.tools.transcribe',
  'video.tools.rename',
  'video.tools.textProviders',
  'video.tools.rewrite',
  'video.tools.planMix',
  'video.tools.categoryMix',
  'video.tools.highlights',
  'video.tools.process',
  'video.tools.analyzeClips',
  'video.tools.renderPlans',
  'video.tools.semanticPlan',
  'video.tools.sceneShots',
  'video.tools.splitScenes',
  'video.tools.effectCards'
];
const EFFECTS = Object.freeze({
  blackwhite: { label: '黑白', filter: () => 'hue=s=0' },
  mirror: { label: '水平镜像', filter: () => 'hflip' },
  rotate90: { label: '顺时针旋转 90°', filter: () => 'transpose=1' },
  warm: { label: '暖色', filter: () => 'colorbalance=rs=.08:gs=.02:bs=-.08' },
  cool: { label: '冷色', filter: () => 'colorbalance=rs=-.06:bs=.08' },
  sharpen: { label: '锐化', filter: () => 'unsharp=5:5:0.8:3:3:0.4' },
  vignette: { label: '暗角', filter: () => 'vignette=PI/5' },
  speed15: {
    label: '1.5 倍速',
    filter: () => 'setpts=PTS/1.5',
    audio: () => 'atempo=1.5'
  },
  speed08: {
    label: '0.8 倍速',
    filter: () => 'setpts=PTS/0.8',
    audio: () => 'atempo=0.8'
  },
  fade: {
    label: '淡入淡出',
    filter: (info) => {
      const out = Math.max(0.5, Number(info.duration) - 1);
      return `fade=t=in:st=0:d=1,fade=t=out:st=${out.toFixed(2)}:d=1`;
    }
  }
});
const RESOLUTIONS = Object.freeze({
  portrait: { width: 1080, height: 1920 },
  landscape: { width: 1920, height: 1080 },
  square: { width: 1080, height: 1080 }
});
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
function text(value, label, max = 500) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    fail('INVALID_ARGUMENT', `${label}不能为空。`);
  return value.trim();
}
function number(value, label, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max)
    fail('INVALID_ARGUMENT', `${label}需要在 ${min} 到 ${max} 之间。`);
  return parsed;
}
function assetIds(value, label = '素材') {
  if (!Array.isArray(value) || !value.length || value.length > 60)
    fail('INVALID_ARGUMENT', `${label}需要选择 1 到 60 个。`);
  return value.map((item) => text(item, label, 80));
}
function quoteConcat(file) {
  return `'${String(file).replace(/'/g, "'\\''")}'`;
}
function srtTime(seconds) {
  const ms = Math.round(Math.max(0, Number(seconds) || 0) * 1000);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    pad(Math.floor(ms / 3600000)) +
    ':' +
    pad(Math.floor(ms / 60000) % 60) +
    ':' +
    pad(Math.floor(ms / 1000) % 60) +
    ',' +
    String(ms % 1000).padStart(3, '0')
  );
}
function srtText(segments) {
  return (Array.isArray(segments) ? segments : [])
    .map((segment, index) => {
      const start = Number(segment.start) || 0;
      const end = Number(segment.end) || start;
      return `${index + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${String(segment.text || '').trim()}`;
    })
    .join('\n\n');
}
function sanitizeName(value) {
  return (
    String(value ?? '')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/g, '')
      .trim()
      .slice(0, 180) || '文件'
  );
}
function dateStamp(format = 'YYYY-MM-DD') {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return String(format)
    .replace(/YYYY/g, String(now.getFullYear()))
    .replace(/MM/g, pad(now.getMonth() + 1))
    .replace(/DD/g, pad(now.getDate()))
    .replace(/HH/g, pad(now.getHours()))
    .replace(/mm/g, pad(now.getMinutes()))
    .replace(/ss/g, pad(now.getSeconds()));
}
function parseModelJson(text) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) fail('INVALID_MODEL_JSON', '模型没有返回 JSON 对象。');
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    fail('INVALID_MODEL_JSON', '模型返回的 JSON 无法解析。');
  }
}

class VideoToolkit {
  constructor({
    store,
    dataDir,
    ffmpegPath = 'ffmpeg',
    ffprobePath = 'ffprobe',
    runImpl = media.run,
    probeImpl = media.probe,
    transcriptionFactory = (options) => new MediaTranscriptionService(options),
    textComplete = null,
    textProviders = null,
    getAccountId = () => 'local'
  } = {}) {
    if (!store) throw new Error('VideoToolkit 需要作品存储。');
    if (!dataDir || !path.isAbsolute(dataDir)) throw new Error('VideoToolkit 需要私有数据目录。');
    this.store = store;
    this.dataDir = path.resolve(dataDir);
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath;
    this.run = runImpl;
    this.probe = probeImpl;
    this.transcriptionFactory = transcriptionFactory;
    this.textComplete = textComplete;
    this.textProviders = textProviders;
    this.getAccountId = getAccountId;
    // The database is mandatory in the application; small legacy unit stubs do not own one.
    this.results = store.db
      ? new VideoEditResults({ store, getAccountId: () => this.getAccountId() })
      : null;
    this.transcription = null;
    this.closed = false;
    this.outputDir = path.join(this.dataDir, 'exports', 'video-tools');
  }

  close() {
    this.closed = true;
    this.transcription?.close?.();
    this.transcription = null;
  }

  async dispatch(command, args = {}) {
    if (!COMMANDS.includes(command)) fail('UNKNOWN_COMMAND', '未开放这个视频工具。');
    if (command === 'video.tools.effects') return this.effects(args);
    if (command === 'video.tools.imagesToVideo') return this.imagesToVideo(args);
    if (command === 'video.tools.mix') return this.mix(args);
    if (command === 'video.tools.autoMix')
      return require('./video-auto-mix.cjs').autoMix(this, args);
    if (command === 'video.tools.transcribe') return this.transcribe(args);
    if (command === 'video.tools.rename') return this.rename(args);
    if (command === 'video.tools.textProviders')
      return this.textProviders?.() || { items: [], defaultProviderId: '' };
    if (command === 'video.tools.rewrite') return this.rewrite(args);
    if (command === 'video.tools.planMix') return this.planMix(args);
    if (command === 'video.tools.categoryMix') return this.categoryMix(args);
    if (command === 'video.tools.highlights') return this.highlights(args);
    if (command === 'video.tools.process') return this.process(args);
    if (command === 'video.tools.analyzeClips') return this.analyzeClips(args);
    if (command === 'video.tools.renderPlans') return this.renderPlans(args);
    if (command === 'video.tools.semanticPlan') return this.semanticPlan(args);
    if (command === 'video.tools.sceneShots') return this.sceneShots(args);
    if (command === 'video.tools.splitScenes') return this.splitScenes(args);
    if (command === 'video.tools.effectCards') return { cards: EFFECT_CARDS };
    fail('UNKNOWN_COMMAND', '未开放这个视频工具。');
  }

  project(projectId) {
    const id = text(projectId, '作品', 80);
    const project = this.store._get(id);
    if (project.deletedAt) fail('PROJECT_DELETED', '作品已在回收站。');
    return project;
  }

  assetPath(projectId, assetId, type) {
    const project = this.project(projectId);
    const asset = this.store._asset(project, text(assetId, '素材', 80), type);
    return this.store.resolveAsset(project.id, asset.id);
  }

  async output(extension) {
    await fsp.mkdir(this.outputDir, { recursive: true });
    return path.join(this.outputDir, `${crypto.randomUUID()}${extension}`);
  }

  async runWithTextOverlays(args, textFiles, timeoutMs) {
    if (!textFiles.length) return this.run(this.ffmpegPath, args, { timeoutMs });
    const font = overlayFont(textFiles);
    const cwd = await fsp.mkdtemp(path.join(this.outputDir, '.text-overlay-'));
    const fontFile = path.join(cwd, 'overlay-font');
    const inputs = textFiles.map(({ name, text }) => ({ file: path.join(cwd, name), text }));
    const graphFile = path.join(cwd, 'filter-graph.txt');
    try {
      await fsp
        .link(font, fontFile)
        .catch(() => fsp.copyFile(font, fontFile, fs.constants.COPYFILE_EXCL));
      for (const { file, text } of inputs)
        await fsp.writeFile(file, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const graphIndex = args.indexOf('-filter_complex');
      const launchArgs = args.slice();
      // The Windows command-line length cannot carry much more than a long
      // sequence of cues on top of the rest of a timeline's filter graph.
      if (process.platform === 'win32' && args.join(' ').length > 24_000 && graphIndex >= 0) {
        await fsp.writeFile(graphFile, args[graphIndex + 1], { flag: 'wx', mode: 0o600 });
        launchArgs.splice(graphIndex, 2, '-filter_complex_script', graphFile);
      }
      return await this.run(this.ffmpegPath, launchArgs, { timeoutMs, cwd });
    } finally {
      for (const file of [...inputs.map(({ file }) => file), fontFile, graphFile])
        await fsp.rm(file, { force: true }).catch(() => {});
      await fsp.rmdir(cwd).catch(() => {});
    }
  }

  async importOutput(projectId, file, fallbackName, ownerAccountId = this.getAccountId()) {
    const stem =
      sanitizeName(
        path.basename(String(fallbackName || '视频'), path.extname(String(fallbackName || '')))
      ) || '视频';
    const ext = path.extname(file) || '.mp4';
    let destination = path.join(this.outputDir, `${stem}${ext}`);
    let suffix = 2;
    while (fs.existsSync(destination)) {
      destination = path.join(this.outputDir, `${stem} (${suffix})${ext}`);
      suffix += 1;
    }
    await fsp.rename(file, destination);
    const project = this.project(projectId);
    const next = await this.store.importAssetAsync(projectId, destination, project.revision, {
      beforeCommit: () => this.assertResultOwner(ownerAccountId)
    });
    await fsp.rm(destination, { force: true }).catch(() => {});
    const asset = next.assets[next.assets.length - 1];
    if (!asset) fail('IMPORT_FAILED', '生成的视频未能登记为素材。');
    return asset;
  }

  assertResultOwner(owner) {
    if (this.closed) fail('HOST_CLOSED', '软件正在关闭，制作已停止。');
    if (owner !== this.getAccountId()) fail('SESSION_CHANGED', '账号已切换，制作已停止。');
  }

  async registerResult(record) {
    if (!this.results) return undefined;
    this.assertResultOwner(record.ownerAccountId);
    const info = await this.probeFile(this.store.resolveAsset(record.projectId, record.asset.id));
    const video = info.streams?.find((s) => s.codec_type === 'video');
    const [n, d] = String(video?.avg_frame_rate || video?.r_frame_rate || '')
      .split('/')
      .map(Number);
    if (!info.hasVideo || !(info.duration > 0))
      fail('EDIT_RESULT_MEDIA', '成片没有可读取的视频或时长。');
    const metadata = {
      duration: Number(video?.duration) > 0 ? Number(video.duration) : info.duration,
      width: info.width,
      height: info.height,
      fps: Number.isFinite(n / d) && n / d > 0 ? n / d : record.timeline?.fps || record.fps || 30
    };
    if (record.outputQuality) {
      metadata.outputQuality = verifyOutputProfile(info, record.outputQuality.requested, {
        requireAudio: record.outputQuality.actual.audioCodec !== null,
        duration: record.outputQuality.actual.duration
      });
    }
    if (record.editability === 'tracks' && record.subtitleSrt) {
      try {
        require('./jianying-drafts.cjs').parseSubtitles(record.subtitleSrt, metadata.duration);
      } catch {
        record = {
          ...record,
          editability: 'finished-video',
          subtitleSrt: '',
          subtitleStyle: null,
          message:
            '保留已完成成片。原字幕时间超出成片或格式无法独立交接，已保留烧录在画面中的字幕。'
        };
      }
    }
    return (await this.results.record({ ...record, metadata })).id;
  }

  async probeFile(file) {
    return this.probe(file, { ffprobePath: this.ffprobePath });
  }

  async effects({ projectId, assetIds: ids, effect } = {}) {
    const spec = EFFECTS[effect];
    if (!spec) fail('INVALID_EFFECT', '请选择支持的效果。');
    const list = assetIds(ids, '视频素材');
    const project = this.project(projectId);
    const ownerAccountId = this.getAccountId();
    const results = [];
    const completedResults = [];
    for (const assetId of list) {
      const record = this.store._asset(project, assetId, 'video');
      const input = this.store.resolveAsset(project.id, record.id);
      const info = await this.probeFile(input);
      if (!info.hasVideo) fail('INVALID_MEDIA', '所选素材没有视频画面。');
      const output = await this.output('.mp4');
      const args = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-i',
        input,
        '-vf',
        spec.filter(info)
      ];
      if (spec.audio && info.hasAudio) args.push('-af', spec.audio());
      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart'
      );
      if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k');
      else args.push('-an');
      args.push(output);
      await this.run(this.ffmpegPath, args, { timeoutMs: 30 * 60 * 1000 });
      this.assertResultOwner(ownerAccountId);
      const asset = await this.importOutput(
        projectId,
        output,
        `${path.basename(record.name, path.extname(record.name))}-${effect}`,
        ownerAccountId
      );
      const resultId = await this.registerResult({
        projectId,
        asset,
        ownerAccountId,
        tool: '视频效果处理',
        sourceAssetIds: [assetId],
        effects: [{ type: effect }],
        editability: 'finished-video'
      });
      results.push(asset);
      completedResults.push({ asset, resultId });
    }
    return { effect, label: spec.label, assets: results, results: completedResults };
  }

  async imagesToVideo(
    { projectId, assetIds: ids, duration = 3, resolution = 'portrait', fps = 30 } = {},
    { timelineDuration } = {}
  ) {
    const ownerAccountId = this.getAccountId();
    const list = assetIds(ids, '图片素材');
    if (list.length > 50) fail('INVALID_ARGUMENT', '一次最多使用 50 张图片。');
    const seconds = timelineDuration === undefined
      ? number(duration, '每张图片时长', 0.5, 10)
      : number(timelineDuration, '画面总时长', 0.5 * list.length, 21600) / list.length;
    const frameRate = number(fps, '帧率', 24, 60);
    const target = RESOLUTIONS[resolution] || RESOLUTIONS.portrait;
    const files = [];
    for (const assetId of list) {
      const file = this.assetPath(projectId, assetId, 'image');
      if (!IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase()))
        fail('INVALID_MEDIA', '图片转视频只接受常见图片格式。');
      files.push(file);
    }
    const output = await this.output('.mp4');
    const filters = [];
    const segments = [];
    for (const [index] of files.entries()) {
      const firstFrame = Math.round(index * seconds * frameRate);
      const endFrame = Math.round((index + 1) * seconds * frameRate);
      const label = `[still${index}]`;
      filters.push(
        `[${index}:v]trim=end_frame=1,scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
          `pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,` +
          `tpad=stop_mode=clone:stop=-1,fps=${frameRate},` +
          `trim=end_frame=${endFrame - firstFrame},setpts=PTS-STARTPTS${label}`
      );
      segments.push(label);
    }
    filters.push(`${segments.join('')}concat=n=${files.length}:v=1:a=0[v]`);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'];
    for (const file of files) args.push('-i', file);
    args.push(
      '-filter_complex_threads',
      '1',
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[v]',
      '-r',
      String(frameRate),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-movflags',
      '+faststart',
      '-an',
      output
    );
    await this.run(this.ffmpegPath, args, { timeoutMs: 30 * 60 * 1000 });
    this.assertResultOwner(ownerAccountId);
    const asset = await this.importOutput(
      projectId,
      output,
      `图片转视频-${files.length}张`,
      ownerAccountId
    );
    const resultId = await this.registerResult({
      projectId,
      asset,
      ownerAccountId,
      tool: '图片转视频',
      sourceAssetIds: list,
      fps: frameRate,
      editability: 'finished-video',
      processing: { duration: seconds, resolution }
    });
    return {
      asset,
      resultId,
      count: files.length,
      duration: seconds,
      width: target.width,
      height: target.height
    };
  }

  async mix(
    {
      projectId,
      clips,
      audioClips = [],
      width = 1080,
      height = 1920,
      fps = 30,
      outputProfile = 'standard',
      bgmAssetId = '',
      bgmVolume = 0.35,
      watermark = false,
      watermarkText = 'REIGNIX',
      processing = {},
      title = '',
      resultTool = '视频混剪'
    } = {},
    { recordResult = true } = {}
  ) {
    if (!Array.isArray(clips) || !clips.length || clips.length > 60)
      fail('INVALID_ARGUMENT', '时间线需要 1 到 60 个片段。');
    if (!Array.isArray(audioClips) || audioClips.length > 60)
      fail('INVALID_ARGUMENT', '额外音轨最多 60 个片段。');
    const project = this.project(projectId);
    const ownerAccountId = this.getAccountId();
    const proc = normalizeProcessing(processing);
    if (watermark === true) {
      proc.textWatermark = {
        ...proc.textWatermark,
        enabled: true,
        text: String(watermarkText || 'REIGNIX').slice(0, 40) || 'REIGNIX'
      };
    }
    if (proc.imageWatermark.enabled && !proc.imageWatermark.assetId)
      fail('WATERMARK_MISSING', '开启图片水印后需要选择一张水印图片。');
    const canvas = canvasTarget(proc, width, height);
    const outputSpec = normalizeOutputProfile({
      outputProfile,
      width: Math.round(number(canvas.width, '画面宽度', 240, 3840)),
      height: Math.round(number(canvas.height, '画面高度', 240, 3840)),
      fps: number(fps, '帧率', 1, 120)
    });
    const { width: targetWidth, height: targetHeight, fps: frameRate } = outputSpec;
    const bgmGain = number(bgmVolume, '背景音乐音量', 0, 2);
    const entries = [];
    const segments = [];
    const ordered = clips.some((clip) => clip?.start !== undefined)
      ? clips.slice().sort((a, b) => Number(a?.start ?? 0) - Number(b?.start ?? 0))
      : clips;
    let cursor = 0;
    for (const clip of ordered) {
      const assetId = text(clip?.assetId, '片段素材', 80);
      const input = this.assetPath(project.id, assetId, 'video');
      const info = await this.probeFile(input);
      if (!info.hasVideo) fail('INVALID_MEDIA', '时间线里有素材没有视频画面。');
      const start = number(clip.in ?? 0, '素材入点', 0, 21600);
      const length = number(clip.duration, '片段时长', 0.05, 21600);
      if (info.duration && start >= info.duration) fail('INVALID_MEDIA', '片段入点超出素材时长。');
      const position =
        clip.start === undefined ? cursor : number(clip.start, '时间线起点', 0, 21600);
      if (position < cursor - 0.001)
        fail('TIMELINE_OVERLAP', '主画面的片段有重叠，请调整起点或时长。');
      if (position - cursor > 0.001) segments.push({ gap: true, length: position - cursor });
      const entry = {
        assetId,
        position: segments.reduce((sum, segment) => sum + segment.length, 0),
        input,
        start,
        length: Math.min(length, Math.max(0.05, info.duration - start)),
        volume: number(clip.volume ?? 1, '片段音量', 0, 4),
        info,
        inputIndex: entries.length
      };
      entries.push(entry);
      segments.push(entry);
      cursor = position + entry.length;
    }
    if (cursor > 21600) fail('INVALID_MEDIA', '时间线总时长不能超过六小时。');
    const audioEntries = [];
    for (const clip of audioClips) {
      const assetId = text(clip?.assetId, '音轨素材', 80);
      const registered = this.store._asset(project, assetId);
      if (!['video', 'audio'].includes(registered.type))
        fail('INVALID_MEDIA', '音轨需要音频或有声音的视频。');
      const input = this.assetPath(project.id, assetId, registered.type);
      const info = await this.probeFile(input);
      if (!info.hasAudio) fail('INVALID_MEDIA', '音轨素材没有声音。');
      const start = number(clip.in ?? 0, '音轨素材入点', 0, 21600);
      const position = number(clip.start ?? 0, '音轨起点', 0, 21600);
      const length = number(clip.duration, '音轨时长', 0.05, 21600);
      if (info.duration && start >= info.duration) fail('INVALID_MEDIA', '音轨入点超出素材时长。');
      if (position < cursor)
        audioEntries.push({
          assetId,
          input,
          start,
          position,
          length: Math.min(length, cursor - position),
          sourceLength: Math.max(0, info.duration - start),
          volume: number(clip.volume ?? 1, '音轨音量', 0, 4)
        });
    }
    const originalAudio = entries.some((entry) => entry.info.hasAudio);
    const filters = [];
    const concatInputs = [];
    const audioConcatInputs = [];
    let segmentEnd = 0;
    let frameEnd = 0;
    segments.forEach((entry, index) => {
      const duration = entry.length.toFixed(3);
      segmentEnd += entry.length;
      // Round cumulative boundaries, not every clip duration: repeated sub-frame
      // remainders must not lengthen the movie and push the last shots past -t.
      const nextFrameEnd = Math.max(
        index === segments.length - 1 ? 1 : 0,
        Math.round(segmentEnd * frameRate)
      );
      const frameCount = nextFrameEnd - frameEnd;
      frameEnd = nextFrameEnd;
      if (frameCount > 0) {
        const frameTrim = `trim=end_frame=${frameCount},setpts=N/(${frameRate}*TB)`;
        filters.push(
          entry.gap
            ? `color=c=black:s=${targetWidth}x${targetHeight}:r=${frameRate}:d=${(frameCount / frameRate).toFixed(6)},${frameTrim},setsar=1,format=yuv420p[v${index}]`
            : `[${entry.inputIndex}:v]trim=start=${entry.start.toFixed(3)}:duration=${duration},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${(2 / frameRate).toFixed(6)},${inputRangeFilter(outputSpec)}scale=${targetWidth}:${targetHeight}:force_original_aspect_ratio=decrease,pad=${targetWidth}:${targetHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${frameRate},${frameTrim},format=yuv420p[v${index}]`
        );
        concatInputs.push(`[v${index}]`);
      }
      if (originalAudio) {
        filters.push(
          entry.info?.hasAudio
            ? `[${entry.inputIndex}:a]atrim=start=${entry.start.toFixed(3)}:duration=${duration},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume=${entry.volume},apad,atrim=duration=${duration}[a${index}]`
            : `anullsrc=r=48000:cl=stereo:d=${duration}[a${index}]`
        );
        audioConcatInputs.push(`[a${index}]`);
      }
    });
    // Separate finite streams keep the original audio timing. A joint A/V
    // concat pads every short clip to its video duration and can deadlock when
    // the output duration closes one branch while another segment is pending.
    filters.push(
      `${concatInputs.join('')}concat=n=${concatInputs.length}:v=1:a=0,setpts=N/(${frameRate}*TB)[vout]`
    );
    if (originalAudio)
      filters.push(`${audioConcatInputs.join('')}concat=n=${segments.length}:v=0:a=1[aout]`);
    const extraInputStart = entries.length;
    const bgmIndex = bgmAssetId ? extraInputStart + audioEntries.length : -1;
    const watermarkIndex = proc.imageWatermark.enabled
      ? extraInputStart + audioEntries.length + (bgmAssetId ? 1 : 0)
      : -1;
    const totalDuration = segments.reduce((sum, entry) => sum + entry.length, 0);
    const visualWork =
      proc.crop.enabled ||
      proc.hsl.enabled ||
      proc.mirror ||
      proc.zoom.enabled ||
      proc.removeWatermark.enabled ||
      proc.imageWatermark.enabled ||
      proc.subtitles.enabled ||
      proc.textWatermark.enabled;
    let videoMap = '[vout]';
    const textFiles = [];
    if (visualWork) {
      const context = {
        width: targetWidth,
        height: targetHeight,
        fps: frameRate,
        duration: totalDuration,
        counter: 0,
        outWidth: targetWidth,
        outHeight: targetHeight,
        watermarkIndex,
        audioFilters: [],
        covers: [],
        textFiles,
        skipCanvas: true,
        materialIndex: () => -1
      };
      videoMap = appendProcessing(filters, videoMap, proc, context);
    }
    if (watermark === true) {
      filters.push(`${videoMap}null[vwm]`);
      videoMap = '[vwm]';
    }
    if (outputSpec.id === '1080p60-high' && visualWork) {
      filters.push(`${videoMap}${inputRangeFilter(outputSpec)}null[vdelivery]`);
      videoMap = '[vdelivery]';
    }
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'];
    for (const entry of [...entries, ...audioEntries]) args.push('-i', entry.input);
    let bgmInfo;
    if (bgmIndex >= 0) {
      const bgm = this.assetPath(project.id, bgmAssetId, 'audio');
      bgmInfo = await this.probeFile(bgm);
      args.push('-i', bgm);
    }
    if (watermarkIndex >= 0) {
      const wm = this.assetPath(project.id, proc.imageWatermark.assetId, 'image');
      args.push('-i', wm);
    }
    const duration = totalDuration.toFixed(3);
    const tracks = [];
    if (originalAudio) {
      if (proc.volume === 1) tracks.push('[aout]');
      else {
        filters.push(`[aout]volume=${proc.volume.toFixed(2)}[aoutvol]`);
        tracks.push('[aoutvol]');
      }
    }
    audioEntries.forEach((entry, index) => {
      const output = `[extraa${index}]`;
      filters.push(
        `[${extraInputStart + index}:a]atrim=start=${entry.start.toFixed(3)}:duration=${entry.length.toFixed(3)},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume=${entry.volume},adelay=${Math.round(entry.position * 1000)}:all=1,apad,atrim=duration=${duration}${output}`
      );
      tracks.push(output);
    });
    if (bgmIndex >= 0) {
      filters.push(
        `[${bgmIndex}:a]volume=${bgmGain.toFixed(2)},apad,atrim=duration=${duration}[bgm]`
      );
      tracks.push('[bgm]');
    }
    let audioMap = tracks[0] || '';
    if (tracks.length > 1) {
      filters.push(
        `${tracks.join('')}amix=inputs=${tracks.length}:duration=longest:normalize=0[aoutmix]`
      );
      audioMap = '[aoutmix]';
    }
    if (audioMap && proc.fade.enabled) {
      const chain = [];
      if (proc.fade.in > 0) chain.push(`afade=t=in:st=0:d=${proc.fade.in.toFixed(2)}`);
      if (proc.fade.out > 0 && totalDuration)
        chain.push(
          `afade=t=out:st=${Math.max(0, totalDuration - proc.fade.out).toFixed(2)}:d=${proc.fade.out.toFixed(2)}`
        );
      if (chain.length) {
        filters.push(`${audioMap}${chain.join(',')}[aoutfade]`);
        audioMap = '[aoutfade]';
      }
    }
    const output = await this.output('.mp4');
    args.push('-filter_complex', filters.join(';'), '-map', videoMap);
    if (audioMap) args.push('-map', audioMap);
    args.push(...videoEncodingArgs(outputSpec), '-movflags', '+faststart');
    if (audioMap) args.push(...audioEncodingArgs(outputSpec));
    else args.push('-an');
    if (audioMap) args.push('-t', duration);
    args.push(output);
    try {
      await this.runWithTextOverlays(args, textFiles, 30 * 60 * 1000);
    } catch (error) {
      await fsp.rm(output, { force: true }).catch(() => {});
      throw error;
    }
    this.assertResultOwner(ownerAccountId);
    let outputQuality;
    if (outputSpec.id === '1080p60-high') {
      try {
        outputQuality = verifyOutputProfile(await this.probeFile(output), outputSpec, {
          requireAudio: Boolean(audioMap),
          duration: totalDuration
        });
      } catch (error) {
        await fsp.rm(output, { force: true }).catch(() => {});
        throw error;
      }
    }
    const asset = await this.importOutput(
      projectId,
      output,
      title || `时间线成片-${entries.length}段`,
      ownerAccountId
    );
    const complex =
      proc.crop.enabled ||
      proc.hsl.enabled ||
      proc.mirror ||
      proc.zoom.enabled ||
      proc.removeWatermark.enabled ||
      proc.imageWatermark.enabled ||
      proc.textWatermark.enabled ||
      (proc.fade.enabled && (proc.fade.in > 0 || proc.fade.out > 0)) ||
      entries.some((entry) => entry.volume * proc.volume > 10);
    const timeline = {
      width: targetWidth,
      height: targetHeight,
      fps: frameRate,
      clips: entries.map((entry, index) => ({
        id: `clip-${index}`,
        assetId: entry.assetId,
        start: entry.position,
        in: entry.start,
        duration: entry.length,
        volume: entry.volume * proc.volume
      })),
      audio: audioEntries
        .filter((entry) => entry.sourceLength > 0)
        .map((entry, index) => ({
          id: `audio-${index}`,
          assetId: entry.assetId,
          start: entry.position,
          in: entry.start,
          duration: Math.min(entry.length, entry.sourceLength),
          volume: entry.volume,
          track: index
        }))
    };
    if (bgmInfo?.hasAudio && bgmInfo.duration > 0)
      timeline.audio.push({
        id: 'bgm',
        assetId: bgmAssetId,
        start: 0,
        in: 0,
        duration: Math.min(totalDuration, bgmInfo.duration),
        volume: bgmGain,
        track: timeline.audio.length
      });
    const resultId = !recordResult
      ? undefined
      : await this.registerResult({
          projectId,
          asset,
          ownerAccountId,
          tool: resultTool,
          title: title || asset.name,
          timeline,
          processing: proc,
          outputQuality,
          editability: complex ? 'finished-video' : 'tracks',
          subtitleSrt: !complex && proc.subtitles.enabled ? proc.subtitles.srt : '',
          subtitleStyle: !complex && proc.subtitles.enabled ? proc.subtitles : null
        });
    return {
      asset,
      resultId,
      clips: entries.length,
      width: targetWidth,
      height: targetHeight,
      fps: frameRate,
      ...(outputQuality ? { outputQuality } : {}),
      audio: Boolean(audioMap),
      watermark: watermark === true
    };
  }

  async process({
    projectId,
    assetIds: ids,
    effects = [],
    processing = {},
    output = {},
    watermark = false,
    watermarkText = 'REIGNIX',
    bgmAssetId = ''
  } = {}) {
    const project = this.project(projectId);
    const ownerAccountId = this.getAccountId();
    const list = assetIds(ids, '视频素材');
    if (list.length > 20) fail('INVALID_ARGUMENT', '一次最多批量处理 20 个视频。');
    const proc = normalizeProcessing(processing);
    if (watermark === true) {
      proc.textWatermark = {
        ...proc.textWatermark,
        enabled: true,
        text: String(watermarkText || 'REIGNIX').slice(0, 40) || 'REIGNIX'
      };
    }
    const normalizedEffects = normalizeEffects(effects);
    if (normalizedEffects.some((effect) => effect.type === 'pip' && !effect.params.materialAssetId))
      fail('PIP_MEDIA_REQUIRED', '画中画需要选择一个图片或视频素材。');
    if (proc.imageWatermark.enabled && !proc.imageWatermark.assetId)
      fail('WATERMARK_MISSING', '开启图片水印后需要选择一张水印图片。');
    const options = output && typeof output === 'object' ? output : {};
    const requestedWidth = options.width ? number(options.width, '输出宽度', 240, 3840) : 0;
    const requestedHeight = options.height ? number(options.height, '输出高度', 240, 3840) : 0;
    const frameRate = options.fps ? Math.round(number(options.fps, '输出帧率', 1, 120)) : 0;
    const fission = Math.round(number(options.fission ?? 1, '裂变数量', 1, 50));
    const materialIds = [
      ...new Set(
        normalizedEffects.map((effect) => effect.params.materialAssetId).filter((value) => value)
      )
    ];
    if (materialIds.length > 4) fail('INVALID_ARGUMENT', '一次最多使用 4 个叠加素材。');
    const materialFiles = materialIds.map((assetId) => {
      const record = this.store._asset(project, assetId);
      if (!['image', 'video'].includes(record.type))
        fail('INVALID_MEDIA', '画中画和像素融合只接受图片或视频素材。');
      return { assetId, file: this.store.resolveAsset(project.id, record.id), type: record.type };
    });
    const watermarkFile = proc.imageWatermark.enabled
      ? this.assetPath(project.id, proc.imageWatermark.assetId, 'image')
      : '';
    const bgmFile = bgmAssetId ? this.assetPath(project.id, bgmAssetId, 'audio') : '';
    const results = [];
    const completedResults = [];
    const covers = [];
    for (const assetId of list) {
      const record = this.store._asset(project, assetId, 'video');
      const input = this.store.resolveAsset(project.id, record.id);
      const info = await this.probeFile(input);
      if (!info.hasVideo) fail('INVALID_MEDIA', '所选素材没有视频画面。');
      const sourceWidth = Math.max(2, Math.round((info.width || requestedWidth || 1080) / 2) * 2);
      const sourceHeight = Math.max(
        2,
        Math.round((info.height || requestedHeight || 1920) / 2) * 2
      );
      const baseWidth = requestedWidth || sourceWidth;
      const baseHeight = requestedHeight || sourceHeight;
      const canvas = canvasTarget(proc, baseWidth, baseHeight);
      const variants = fission > 1 ? fission : 1;
      for (let variant = 0; variant < variants; variant++) {
        const variantEffects =
          variants > 1 ? varyEffects(normalizedEffects, variant) : normalizedEffects;
        const inputs = [input];
        const materials = new Map();
        for (const material of materialFiles) {
          materials.set(material.assetId, inputs.length);
          inputs.push(material.file);
        }
        const watermarkIndex = watermarkFile ? inputs.length : -1;
        if (watermarkFile) inputs.push(watermarkFile);
        const bgmIndex = bgmFile ? inputs.length : -1;
        if (bgmFile) inputs.push(bgmFile);
        const graph = buildProcessGraph({
          width: canvas.width,
          height: canvas.height,
          fps: frameRate || 30,
          duration: info.duration,
          hasAudio: info.hasAudio,
          processing: proc,
          effects: variantEffects,
          watermarkIndex,
          materials,
          bgmIndex,
          bgmVolume: 0.35
        });
        const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'];
        for (const file of inputs) args.push('-i', file);
        args.push('-filter_complex', graph.filters.join(';'), '-map', graph.videoOut);
        if (graph.audioOut) args.push('-map', graph.audioOut);
        args.push(
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '20',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart'
        );
        if (frameRate) args.push('-r', String(frameRate));
        if (graph.audioOut) args.push('-c:a', 'aac', '-b:a', '192k');
        else args.push('-an');
        if (bgmIndex >= 0) args.push('-shortest');
        const file = await this.output('.mp4');
        args.push(file);
        try {
          await this.runWithTextOverlays(args, graph.textFiles, 45 * 60 * 1000);
        } catch (error) {
          await fsp.rm(file, { force: true }).catch(() => {});
          throw error;
        }
        this.assertResultOwner(ownerAccountId);
        const asset = await this.importOutput(
          projectId,
          file,
          `${path.basename(record.name, path.extname(record.name))}-处理${variants > 1 ? `-${variant + 1}` : ''}`,
          ownerAccountId
        );
        const resultId = await this.registerResult({
          projectId,
          asset,
          ownerAccountId,
          tool: '视频效果处理',
          fps: frameRate || 30,
          processing: proc,
          effects: variantEffects,
          editability: 'finished-video',
          sourceAssetIds: [
            assetId,
            ...materialIds,
            ...(bgmAssetId ? [bgmAssetId] : []),
            ...(proc.imageWatermark.enabled ? [proc.imageWatermark.assetId] : [])
          ]
        });
        results.push(asset);
        completedResults.push({ asset, resultId });
        if (graph.covers.length) {
          for (const seconds of graph.covers.slice(0, 4)) {
            const coverFile = await this.output('.png');
            await this.run(
              this.ffmpegPath,
              [
                '-y',
                '-hide_banner',
                '-loglevel',
                'error',
                '-nostdin',
                '-ss',
                String(Math.min(Math.max(0, seconds), Math.max(0, info.duration - 0.05))),
                '-i',
                input,
                '-frames:v',
                '1',
                '-vf',
                'scale=1080:-2',
                coverFile
              ],
              { timeoutMs: 5 * 60 * 1000 }
            );
            covers.push(
              await this.importOutput(
                projectId,
                coverFile,
                `${path.basename(record.name, path.extname(record.name))}-封面`,
                ownerAccountId
              )
            );
          }
        }
      }
    }
    return {
      assets: results,
      results: completedResults,
      covers,
      count: results.length,
      effects: normalizedEffects.map((effect) => effect.type),
      width: canvasTarget(proc, requestedWidth || 1080, requestedHeight || 1920).width,
      height: canvasTarget(proc, requestedWidth || 1080, requestedHeight || 1920).height,
      fission
    };
  }

  async transcriptFor(projectId, assetId) {
    const transcript = await this.transcribe({ projectId, assetId });
    return {
      ...transcript,
      segments: (Array.isArray(transcript.segments) ? transcript.segments : [])
        .map((segment) => ({
          start: Number(segment.start) || 0,
          end: Number(segment.end) || 0,
          text: String(segment.text || '').trim()
        }))
        .filter((segment) => segment.end > segment.start && segment.text)
    };
  }

  async analyzeClips({
    projectId,
    assetIds: ids,
    mode = 'live',
    style = 'general',
    expectedDuration = 60,
    groupCount = 1,
    minClip = 2,
    maxClip = 15,
    customPrompt = ''
  } = {}) {
    this.project(projectId);
    const list = assetIds(ids, '视频素材');
    if (list.length > 8) fail('INVALID_ARGUMENT', '一次最多分析 8 个视频。');
    const kind = mode === 'drama' ? 'drama' : 'live';
    const styleValue =
      kind === 'drama'
        ? ['finecut', 'reconstruct'].includes(style)
          ? style
          : 'finecut'
        : ['general', 'sales', 'vlog', 'reorder', 'custom'].includes(style)
          ? style
          : 'general';
    const expected = number(expectedDuration, '期望时长', 10, kind === 'drama' ? 3600 : 1800);
    const groups = Math.round(number(groupCount, '期望组数', 1, 20));
    const minimum = number(minClip, '最短片段', 0.5, 60);
    const maximum = Math.max(minimum, number(maxClip, '最长片段', 1, 180));
    const episodes = [];
    for (const assetId of list) {
      const record = this.store._asset(this.project(projectId), assetId, 'video');
      const transcript = await this.transcriptFor(projectId, assetId);
      const segments = transcript.segments.slice(0, 220).map((segment, index) => ({
        index: index + 1,
        start: Number(segment.start.toFixed(2)),
        end: Number(segment.end.toFixed(2)),
        text: segment.text.slice(0, 120)
      }));
      episodes.push({
        assetId,
        name: record.name,
        duration: Number(transcript.duration) || 0,
        segments
      });
    }
    const usable = episodes.filter((episode) => episode.segments.length);
    if (!usable.length) fail('EMPTY_TRANSCRIPT', '所选视频没有可用字幕分段，无法生成方案。');
    const styleLabel =
      kind === 'drama'
        ? styleValue === 'reconstruct'
          ? '高光提取：抓冲突、反转、爆点，忽略铺垫'
          : '剧情精剪：保留剧情主线，顺手删掉拖沓段落'
        : {
            general: '通用提示词：信息密度高、开头有钩子',
            sales: '带货类：突出卖点、价格、使用场景和行动号召',
            vlog: 'Vlog 剧情：保留人物情绪和自然叙事',
            reorder: '成片裂变：同素材换顺序，做出多条差异化成片',
            custom: `自定义：${String(customPrompt || '按内容节奏挑最有传播力的片段').slice(0, 300)}`
          }[styleValue];
    const result = await this.textCall({
      operation: 'clip-analysis',
      projectId,
      system:
        '你是短视频剪辑策划。只返回 JSON，不要解释、不要 Markdown 代码围栏。JSON 结构：{"plans":[{"name":"方案名","summary":"一句话思路","score":85,"clips":[{"assetId":"素材id","start":0,"end":3,"reason":"为什么选这段"}]}]}。',
      prompt: `请从下面的素材字幕里生成 ${groups} 组剪辑方案。\n模式：${kind === 'drama' ? '短剧混剪' : '视频内容提炼'}\n风格：${styleLabel}\n每组目标时长：约 ${Math.round(expected)} 秒（允许 ±25%）\n每个片段 ${minimum}-${maximum} 秒，必须落在素材时长内，不要越过结尾。\n每组内部片段不要重叠；按播放顺序给出。\n每组给出 0-100 的传播评分和一句话思路。\n只能使用下面出现的 assetId。\n\n素材：\n${JSON.stringify(usable)}`
    });
    const data = parseModelJson(result.text);
    const byAsset = new Map(usable.map((episode) => [episode.assetId, episode]));
    const plans = [];
    for (const [index, rawPlan] of (Array.isArray(data.plans) ? data.plans : []).entries()) {
      const clips = [];
      for (const rawClip of Array.isArray(rawPlan?.clips) ? rawPlan.clips : []) {
        const episode = byAsset.get(String(rawClip?.assetId || ''));
        if (!episode) continue;
        let start = Number(rawClip.start);
        let end = Number(rawClip.end);
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
        start = Math.max(0, start);
        if (start >= (episode.duration || end)) continue;
        end = Math.min(episode.duration || end, end);
        if (!(end > start)) continue;
        if (end - start > maximum * 1.4) end = start + maximum;
        if (end - start < Math.min(0.5, minimum / 3)) continue;
        clips.push({
          assetId: episode.assetId,
          start: Number(start.toFixed(2)),
          end: Number(end.toFixed(2)),
          duration: Number((end - start).toFixed(2)),
          reason: String(rawClip.reason || '').slice(0, 200)
        });
      }
      if (!clips.length) continue;
      const total = clips.reduce((sum, clip) => sum + clip.duration, 0);
      plans.push({
        id: `plan-${index + 1}`,
        name: String(rawPlan?.name || `方案 ${index + 1}`).slice(0, 60),
        summary: String(rawPlan?.summary || '').slice(0, 300),
        score: Math.max(0, Math.min(100, Number(rawPlan?.score) || 60)),
        duration: Number(total.toFixed(2)),
        clips
      });
    }
    if (!plans.length)
      fail('EMPTY_PLAN', '模型没有返回可用的剪辑方案，请换一个视频或调整时长后重试。');
    return {
      plans,
      episodes: episodes.map((episode) => ({
        assetId: episode.assetId,
        name: episode.name,
        duration: episode.duration,
        segments: episode.segments.length
      })),
      mode: kind,
      style: styleValue,
      expectedDuration: expected,
      provider: result.provider || null,
      agent: result.agent || null
    };
  }

  async renderPlans({
    projectId,
    plans,
    planIds,
    width = 1080,
    height = 1920,
    fps = 30,
    processing = {},
    watermark = true,
    watermarkText = 'REIGNIX',
    bgmAssetId = '',
    mode = 'live'
  } = {}) {
    this.project(projectId);
    const ownerAccountId = this.getAccountId();
    if (!Array.isArray(plans) || !plans.length || plans.length > 20)
      fail('INVALID_ARGUMENT', '需要选择 1 到 20 个方案。');
    const wanted = Array.isArray(planIds) && planIds.length ? new Set(planIds.map(String)) : null;
    const selected = wanted ? plans.filter((plan) => wanted.has(String(plan.id))) : plans;
    if (!selected.length) fail('INVALID_ARGUMENT', '没有选中任何方案。');
    const assets = [];
    const failed = [];
    for (const plan of selected) {
      this.assertResultOwner(ownerAccountId);
      const clips = (Array.isArray(plan.clips) ? plan.clips : []).map((clip) => ({
        assetId: clip.assetId,
        in: Number(clip.start) || 0,
        duration: Math.max(0.05, (Number(clip.end) || 0) - (Number(clip.start) || 0))
      }));
      if (!clips.length) {
        failed.push({ id: plan.id, name: plan.name, message: '方案没有片段。' });
        continue;
      }
      try {
        const result = await this.mix({
          projectId,
          clips,
          width,
          height,
          fps,
          bgmAssetId,
          processing,
          watermark,
          watermarkText,
          title: plan.name,
          resultTool: mode === 'drama' ? '短剧混剪' : '视频内容提炼'
        });
        assets.push({
          planId: plan.id,
          planName: plan.name,
          asset: result.asset,
          resultId: result.resultId
        });
      } catch (error) {
        failed.push({ id: plan.id, name: plan.name, message: error.message || String(error) });
      }
    }
    if (!assets.length) fail('RENDER_FAILED', failed[0]?.message || '所有方案都渲染失败。');
    return { assets, failed, count: assets.length };
  }

  async sceneShots({ projectId, assetId, threshold = 0.28 } = {}) {
    this.project(projectId);
    const input = this.assetPath(projectId, assetId, 'video');
    const info = await this.probeFile(input);
    if (!info.hasVideo || !(info.duration > 0)) fail('INVALID_MEDIA', '素材没有可用的视频画面。');
    const limit = Math.min(info.duration, 1800);
    const cuts = [];
    try {
      const result = await this.run(
        this.ffmpegPath,
        [
          '-hide_banner',
          '-nostdin',
          '-nostats',
          '-i',
          input,
          '-t',
          String(limit),
          '-an',
          '-vf',
          `select='gt(scene,${number(threshold, '场景阈值', 0.05, 0.9).toFixed(2)})',showinfo`,
          '-f',
          'null',
          '-'
        ],
        { timeoutMs: 20 * 60 * 1000 }
      );
      for (const match of String(result.stderr || '').matchAll(/pts_time:([0-9.]+)/g)) {
        const time = Number(match[1]);
        if (Number.isFinite(time) && time > 0.4 && time < info.duration - 0.4) cuts.push(time);
      }
    } catch {
      // Some FFmpeg builds omit showinfo fields. Keep the uncut source interval.
    }
    const boundaries = [0];
    for (const time of cuts.sort((a, b) => a - b)) {
      if (time - boundaries[boundaries.length - 1] >= 1) boundaries.push(time);
    }
    if (info.duration - boundaries[boundaries.length - 1] > 0.5) boundaries.push(info.duration);
    else boundaries[boundaries.length - 1] = info.duration;
    const shots = [];
    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index];
      const end = boundaries[index + 1];
      if (end - start < 0.4) continue;
      shots.push({
        id: `s${shots.length + 1}`,
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        duration: Number((end - start).toFixed(2))
      });
    }
    const sampled =
      shots.length > 80
        ? shots.filter((_, index) => index % Math.ceil(shots.length / 80) === 0).slice(0, 80)
        : shots;
    return {
      assetId,
      duration: info.duration,
      sceneDetected: cuts.length > 0,
      shots: sampled
    };
  }

  async splitScenes({
    projectId,
    assetIds: ids,
    mode = 'scene',
    interval = 5,
    skipStart = 0,
    skipEnd = 0,
    minimum = 0.5,
    processing = {},
    fps = 0
  } = {}) {
    const project = this.project(projectId);
    const list = assetIds(ids, '视频素材');
    if (list.length > 20 || !['scene', 'interval'].includes(mode))
      fail('INVALID_ARGUMENT', '分割支持场景检测或固定间隔，一次最多 20 个视频。');
    const head = number(skipStart, '跳过片头', 0, 60);
    const tail = number(skipEnd, '跳过片尾', 0, 60);
    const min = number(minimum, '最短片段', 0.1, 30);
    const step = number(interval, '分割间隔', 0.1, 600);
    const plans = [];
    for (const assetId of list) {
      const asset = this.store._asset(project, assetId, 'video');
      const info = await this.probeFile(this.assetPath(project.id, assetId, 'video'));
      const end = info.duration - tail;
      if (end - head < min) continue;
      let ranges;
      if (mode === 'scene') {
        const detected = await this.sceneShots({ projectId, assetId });
        if (!detected.sceneDetected || detected.shots.length < 2) continue;
        ranges = detected.shots.map(({ start, end: finish }) => [
          Math.max(head, start),
          Math.min(end, finish)
        ]);
      } else {
        const count = Math.ceil((end - head) / step);
        if (count > 60) fail('TOO_MANY_CLIPS', '一次最多输出 60 段，请加大间隔。');
        ranges = Array.from({ length: count }, (_, index) => {
          const start = head + index * step;
          return [start, Math.min(end, start + step)];
        });
      }
      const video = info.streams?.find((stream) => stream.codec_type === 'video');
      const [numerator, denominator] = String(video?.avg_frame_rate || '')
        .split('/')
        .map(Number);
      const sourceRate = numerator / denominator;
      const frameRate = fps || (sourceRate >= 1 && sourceRate <= 120 ? sourceRate : 30);
      const width = Math.min(3840, Math.max(240, Math.round(info.width / 2) * 2 || 1080));
      const height = Math.min(3840, Math.max(240, Math.round(info.height / 2) * 2 || 1920));
      const keep = ranges.filter(([start, finish]) => finish - start + 0.001 >= min);
      for (const [index, [start, finish]] of keep.entries()) {
        plans.push({
          assetId,
          start,
          duration: finish - start,
          width,
          height,
          fps: frameRate,
          title: `${path.parse(asset.name).name}-分段-${String(index + 1).padStart(2, '0')}`
        });
      }
      if (plans.length > 60) fail('TOO_MANY_CLIPS', '一次最多输出 60 段，请减少素材。');
    }
    if (!plans.length) fail('NO_SCENES', '没有符合条件的片段，可调整跳过时长或改用固定间隔。');
    const assets = [];
    const failures = [];
    for (const plan of plans) {
      try {
        const { asset } = await this.mix(
          {
            projectId,
            clips: [{ assetId: plan.assetId, in: plan.start, duration: plan.duration }],
            width: plan.width,
            height: plan.height,
            fps: plan.fps,
            processing,
            title: plan.title
          },
          { recordResult: false }
        );
        assets.push(asset);
      } catch (error) {
        failures.push({ title: plan.title, error: error.message });
      }
    }
    if (!assets.length) fail('SPLIT_FAILED', failures[0]?.error || '视频分割失败。');
    return { assets, count: assets.length, failures };
  }

  async semanticFrames(projectId, assetId, shots, maxFrames, signal) {
    const input = this.assetPath(projectId, assetId, 'video');
    const count = Math.min(shots.length, maxFrames, 8);
    const images = [];
    for (let index = 0; index < count; index++) {
      const shot = shots[count === 1 ? 0 : Math.round((index * (shots.length - 1)) / (count - 1))];
      const time = ((shot.start + shot.end) / 2).toFixed(3);
      const file = await this.output('.jpg');
      try {
        await this.run(
          this.ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostdin',
            '-n',
            '-ss',
            time,
            '-i',
            input,
            '-an',
            '-frames:v',
            '1',
            '-vf',
            "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease",
            '-q:v',
            '5',
            file
          ],
          { signal, timeoutMs: 15000 }
        );
        const stat = await fsp.stat(file);
        if (!stat.isFile() || stat.size < 4 || stat.size > 512 * 1024) continue;
        const bytes = await fsp.readFile(file);
        if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) continue;
        images.push({
          shotId: shot.id,
          mimeType: 'image/jpeg',
          data: bytes.toString('base64'),
          label: `镜头 ${shot.id}，${time} 秒处的真实抽帧`
        });
      } catch (error) {
        if (signal?.aborted) throw error;
      } finally {
        await fsp.rm(file, { force: true });
      }
    }
    return images;
  }

  async semanticPlan({ projectId, assetId, script, expectedDuration = 30 } = {}) {
    this.project(projectId);
    const content = text(script, '文案或口播稿', 8000);
    const wanted = number(expectedDuration, '目标时长', 3, 600);
    const scenes = await this.sceneShots({ projectId, assetId });
    if (scenes.shots.length < 2)
      fail('NOT_ENOUGH_SHOTS', '没有识别出足够镜头，请先选择更长的视频。');
    let segments = [];
    try {
      const transcript = await this.transcriptFor(projectId, assetId);
      segments = transcript.segments;
    } catch {
      // The Agent may still match verified frame evidence without speech.
    }
    const shots = scenes.shots.map((shot) => {
      const spoken = segments
        .filter((segment) => segment.end > shot.start && segment.start < shot.end)
        .map((segment) => segment.text)
        .join('')
        .slice(0, 160);
      return { ...shot, text: spoken };
    });
    const transcriptShots = shots.filter((shot) => shot.text.trim());
    const makePrompt = (candidates, hasFrames) =>
      `请按下面的文案挑选并排序有依据的镜头。${hasFrames ? '逐张读取带镜头 ID 的实际抽帧，并区分看见的画面和台词。抽帧只代表该时点，不能推断整段动作。' : '本轮只提供台词，不能判断实际画面内容。'}\n目标时长：约 ${Math.round(wanted)} 秒\n只能使用给定镜头 id；每个 id 最多出现一次；总时长尽量接近目标。依据不明的镜头不要选入。\n\n文案：\n${content}\n\n镜头候选：\n${JSON.stringify(candidates)}`;
    const prepareMatchEvidence = async ({ visual, maxFrames, signal }) => {
      const images = visual
        ? await this.semanticFrames(projectId, assetId, shots, maxFrames, signal)
        : [];
      const sampledIds = new Set(images.map((image) => image.shotId));
      const candidates = shots.filter((shot) => sampledIds.has(shot.id) || shot.text.trim());
      if (!candidates.length)
        fail(
          'SEMANTIC_EVIDENCE_REQUIRED',
          '素材没有可用台词或可读取的画面。请提供有台词的视频，或在内置 Agent 设置中使用支持看图的模型。'
        );
      let mode = 'transcript-only';
      if (images.length)
        mode = transcriptShots.length ? 'sampled-frames-and-transcript' : 'sampled-frames';
      return {
        prompt: makePrompt(candidates, images.length > 0),
        images,
        evidence: {
          mode,
          frameCount: images.length,
          frameShotIds: [...sampledIds],
          shotIds: candidates.map((shot) => shot.id),
          warning: images.length
            ? `画面依据为 ${images.length} 张抽帧；只用于有证据的候选镜头。`
            : visual
              ? '未取到可用抽帧，候选仅按台词匹配，未判断画面。'
              : '当前内置 Agent 使用文字输入，候选仅按台词匹配，未判断画面。'
        }
      };
    };
    const result = await this.textCall({
      operation: 'semantic-match',
      projectId,
      system:
        '你是短视频剪辑师。只返回 JSON，不要解释、不要 Markdown 代码围栏。JSON 结构：{"order":["s1","s2"],"reason":"一句话说明"}。',
      prompt: makePrompt(transcriptShots, false),
      prepareMatchEvidence
    });
    const data = parseModelJson(result.text);
    const evidence = result.evidence || {
      mode: 'transcript-only',
      frameCount: 0,
      frameShotIds: [],
      shotIds: transcriptShots.map((shot) => shot.id),
      warning: '本轮候选仅按台词匹配，未判断画面。'
    };
    const eligible = new Set(evidence.shotIds);
    const byId = new Map(
      shots.filter((shot) => eligible.has(shot.id)).map((shot) => [shot.id, shot])
    );
    const seen = new Set();
    const order = (Array.isArray(data.order) ? data.order : []).filter((id) => {
      const key = String(id);
      if (!byId.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!order.length) fail('INVALID_MODEL_RESPONSE', '模型没有返回有效的镜头顺序。');
    return {
      order,
      reason: String(data.reason || '').slice(0, 500),
      shots: order.map((id) => byId.get(id)),
      sceneDetected: scenes.sceneDetected,
      evidence,
      provider: result.provider || null,
      agent: result.agent || null
    };
  }

  async textCall({ operation, projectId, system, prompt, prepareMatchEvidence }) {
    if (typeof this.textComplete !== 'function')
      fail('MODEL_UNAVAILABLE', '内置 Agent 当前没有可用的模型，请先在设置中配置。');
    const result = await this.textComplete({
      operation,
      projectId,
      system,
      prompt,
      prepareMatchEvidence
    });
    if (!result?.text) fail('INVALID_MODEL_RESPONSE', '内置 Agent 没有返回剪辑候选。');
    return result;
  }

  async rewrite({
    projectId,
    text: source,
    count = 3,
    style = 'conservative',
    customPrompt = ''
  } = {}) {
    if (projectId != null) this.project(projectId);
    const content = text(source, '文案', 20000);
    const versions = Math.round(number(count, '版本数', 1, 10));
    const styleLabel =
      style === 'divergent'
        ? '创作型：可以重构句式和开头，但要保留核心信息'
        : style === 'custom'
          ? `自定义策略：${String(customPrompt || '自然、口语化').slice(0, 500)}`
          : '保守型：保留原意和事实，只优化表达';
    const result = await this.textCall({
      operation: 'copy-rewrite',
      projectId,
      system:
        '你是短视频文案编辑。只返回 JSON，不要解释、不要 Markdown 代码围栏。JSON 结构：{"variants":[{"text":"改写后的文案","angle":"这个版本的角度"}]}。',
      prompt: `请把下面的文案改写成 ${versions} 个版本。\n风格：${styleLabel}\n要求：每个版本都能直接用于短视频口播或字幕；不要编造原文没有的事实；每个版本给出一个短角度标签。\n\n原文：\n${content}`
    });
    const data = parseModelJson(result.text);
    const variants = (Array.isArray(data.variants) ? data.variants : [])
      .slice(0, versions)
      .map((item, index) => ({
        text: String(item?.text || '').trim(),
        angle: String(item?.angle || `版本 ${index + 1}`).trim()
      }))
      .filter((item) => item.text);
    if (!variants.length) fail('INVALID_MODEL_RESPONSE', '模型没有返回可用的改写版本。');
    return { variants, provider: result.provider || null, agent: result.agent || null };
  }

  async planMix({ projectId, shots, targetDuration = 60, style = 'general' } = {}) {
    this.project(projectId);
    if (!Array.isArray(shots) || !shots.length || shots.length > 60)
      fail('INVALID_ARGUMENT', 'AI 选段需要 1 到 60 个镜头。');
    const clean = shots.map((shot) => ({
      id: text(shot?.id, '镜头', 80),
      title: String(shot?.title || '').slice(0, 200),
      script: String(shot?.script || shot?.prompt || '').slice(0, 2000),
      duration: Number(shot?.duration) || 0
    }));
    const ids = new Set(clean.map((shot) => shot.id));
    const result = await this.textCall({
      operation: 'shot-order',
      projectId,
      system:
        '你是短视频剪辑师。只返回 JSON，不要解释、不要 Markdown 代码围栏。JSON 结构：{"order":["镜头id"],"reason":"一句话说明"}.',
      prompt: `请根据镜头标题和台词安排成片顺序。\n目标时长：约 ${Math.round(number(targetDuration, '目标时长', 5, 3600))} 秒\n风格：${String(style || 'general').slice(0, 50)}\n要求：只能使用给定 id；每个 id 最多出现一次；优先形成完整的叙事或卖点递进。\n\n镜头列表：\n${JSON.stringify(clean)}`
    });
    const data = parseModelJson(result.text);
    const seen = new Set();
    const order = (Array.isArray(data.order) ? data.order : []).filter((id) => {
      const key = String(id);
      if (!ids.has(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!order.length) fail('INVALID_MODEL_RESPONSE', '模型没有返回有效的镜头顺序。');
    return {
      order,
      reason: String(data.reason || '').slice(0, 500),
      provider: result.provider || null,
      agent: result.agent || null
    };
  }

  async highlights({ projectId, assetId, count = 5, minDuration = 1, maxDuration = 6 } = {}) {
    this.project(projectId);
    const transcript = await this.transcribe({ projectId, assetId });
    const segments = (Array.isArray(transcript.segments) ? transcript.segments : [])
      .map((segment, index) => ({
        index,
        start: Number(segment.start) || 0,
        end: Number(segment.end) || 0,
        text: String(segment.text || '')
          .trim()
          .slice(0, 300)
      }))
      .filter((segment) => segment.end > segment.start && segment.text);
    if (!segments.length) fail('EMPTY_TRANSCRIPT', '转写没有可用分段，无法挑高光。');
    const wanted = Math.round(number(count, '高光条数', 1, 12));
    const minimum = number(minDuration, '最短时长', 0.5, 30);
    const maximum = Math.max(minimum, number(maxDuration, '最长时长', 0.5, 60));
    const result = await this.textCall({
      operation: 'highlights',
      projectId,
      system:
        '你是短视频剪辑师。只返回 JSON，不要解释、不要 Markdown 代码围栏。JSON 结构：{"highlights":[{"start":0,"end":3,"reason":"一句话理由"}]}.',
      prompt: `请从下面的转写分段里挑 ${wanted} 个高光片段。\n每条时长 ${minimum}-${maximum} 秒；start/end 必须落在原文时间范围内；可以跨相邻分段；不要重叠。\n\n分段：\n${JSON.stringify(segments)}`
    });
    const data = parseModelJson(result.text);
    const highlights = (Array.isArray(data.highlights) ? data.highlights : [])
      .map((item) => ({
        start: Number(item?.start),
        end: Number(item?.end),
        reason: String(item?.reason || '').slice(0, 300)
      }))
      .filter(
        (item) =>
          Number.isFinite(item.start) &&
          Number.isFinite(item.end) &&
          item.start >= 0 &&
          item.end > item.start &&
          item.end <= (Number(transcript.duration) || item.end)
      )
      .sort((a, b) => a.start - b.start)
      .slice(0, wanted);
    if (!highlights.length) fail('INVALID_MODEL_RESPONSE', '模型没有返回可用的高光片段。');
    return {
      highlights,
      text: transcript.text,
      provider: result.provider || null,
      agent: result.agent || null
    };
  }

  async categoryMix({
    projectId,
    directory,
    clipDuration = 3,
    width = 1080,
    height = 1920,
    fps = 30
  } = {}) {
    const project = this.project(projectId);
    const ownerAccountId = this.getAccountId();
    const dir = path.resolve(text(directory, '分类文件夹', 32768));
    const stat = await fsp.stat(dir).catch(() => null);
    if (!stat?.isDirectory()) fail('INVALID_DIRECTORY', '请选择包含分类子文件夹的目录。');
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const folders = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    if (!folders.length) fail('EMPTY_DIRECTORY', '目录下没有分类子文件夹。');
    if (folders.length > 20) fail('TOO_MANY_CATEGORIES', '一次最多处理 20 个分类文件夹。');
    const seconds = number(clipDuration, '每段时长', 0.5, 10);
    const videoExt = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);
    const plan = [];
    for (const folder of folders) {
      const files = (await fsp.readdir(path.join(dir, folder), { withFileTypes: true }))
        .filter((entry) => entry.isFile() && videoExt.has(path.extname(entry.name).toLowerCase()))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b, 'zh-CN'));
      if (files.length) plan.push({ name: folder, files });
    }
    const total = plan.reduce((sum, category) => sum + category.files.length, 0);
    if (!total) fail('EMPTY_DIRECTORY', '分类文件夹里没有视频文件。');
    if (total > 40) fail('TOO_MANY_FILES', '一次最多处理 40 个视频片段。');
    let current = project;
    const clips = [];
    const categories = [];
    for (const category of plan) {
      categories.push({ name: category.name, count: category.files.length });
      for (const file of category.files) {
        this.assertResultOwner(ownerAccountId);
        current = await this.store.importAssetAsync(
          projectId,
          path.join(dir, category.name, file),
          current.revision,
          { beforeCommit: () => this.assertResultOwner(ownerAccountId) }
        );
        const asset = current.assets[current.assets.length - 1];
        if (!asset) fail('IMPORT_FAILED', '分类素材未能登记为项目素材。');
        clips.push({
          assetId: asset.id,
          in: 0,
          duration: Math.min(seconds, Number(asset.duration) || seconds)
        });
      }
    }
    this.assertResultOwner(ownerAccountId);
    const mixed = await this.mix({ projectId, clips, width, height, fps, resultTool: '分类混剪' });
    return { asset: mixed.asset, resultId: mixed.resultId, categories, count: clips.length };
  }

  async rename({
    directory,
    projectId,
    expectedRevision,
    mode = 'affix',
    prefix = '',
    suffix = '',
    find = '',
    replace = '',
    baseName = '',
    startIndex = 1,
    digitCount = 3,
    numberPosition = 'suffix',
    dateFormat = 'YYYY-MM-DD',
    datePosition = 'prefix',
    apply = false
  } = {}) {
    const project = projectId ? this.project(projectId) : null;
    const dir = project ? null : path.resolve(text(directory, '文件夹', 32768));
    let entries;
    if (project) {
      entries = project.assets
        .filter((asset) => ['video', 'image', 'audio'].includes(asset.type))
        .map(({ name, id }) => ({ name, id }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    } else {
      const stat = await fsp.stat(dir).catch(() => null);
      if (!stat?.isDirectory()) fail('INVALID_DIRECTORY', '请选择本机存在的文件夹。');
      if (path.dirname(dir) === dir) fail('INVALID_DIRECTORY', '不能直接重命名磁盘根目录。');
      entries = (await fsp.readdir(dir, { withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map(({ name }) => ({ name }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    }
    if (!entries.length) fail('EMPTY_DIRECTORY', '文件夹里没有可改名的文件。');
    if (entries.length > 1000) fail('TOO_MANY_FILES', '一次最多处理 1000 个文件。');
    const digits = Math.round(number(digitCount, '补零位数', 1, 6));
    const start = Math.round(number(startIndex, '起始序号', 0, 999999));
    const oldSet = new Set(entries.map(({ name }) => name.toLowerCase()));
    const targets = [];
    for (let index = 0; index < entries.length; index++) {
      const { name: oldName, id } = entries[index];
      const ext = path.extname(oldName);
      const stem = path.basename(oldName, ext);
      let next = stem;
      if (mode === 'unified') {
        const sequence = String(start + index).padStart(digits, '0');
        next = `${baseName || '文件'}_${sequence}`;
        if (numberPosition === 'prefix') next = `${sequence}_${baseName || '文件'}`;
      } else if (mode === 'replace') {
        if (!find) fail('INVALID_ARGUMENT', '查找替换模式需要填写查找文字。');
        next = stem.split(find).join(replace);
      } else if (mode === 'affix') {
        next = `${prefix}${stem}${suffix}`;
      } else if (mode === 'date') {
        next =
          datePosition === 'suffix'
            ? `${stem}_${dateStamp(dateFormat)}`
            : `${dateStamp(dateFormat)}_${stem}`;
      } else {
        fail('INVALID_ARGUMENT', '不支持的改名模式。');
      }
      const newName = `${sanitizeName(next)}${ext}`;
      targets.push({
        ...(id ? { id } : {}),
        oldName,
        newName,
        status: newName === oldName ? 'unchanged' : 'rename'
      });
    }
    const finalNames = targets.map((item) => item.newName.toLowerCase());
    const counts = new Map();
    for (const name of finalNames) counts.set(name, (counts.get(name) || 0) + 1);
    for (const item of targets) {
      if (item.status === 'unchanged') continue;
      if (counts.get(item.newName.toLowerCase()) > 1) {
        item.status = 'conflict';
        item.reason = '改名后与其他文件重名';
        continue;
      }
      if (
        dir &&
        !oldSet.has(item.newName.toLowerCase()) &&
        fs.existsSync(path.join(dir, item.newName))
      ) {
        item.status = 'conflict';
        item.reason = '目标文件已存在';
      }
    }
    const conflicts = targets.filter((item) => item.status === 'conflict');
    if (apply && conflicts.length)
      fail('RENAME_CONFLICT', `有 ${conflicts.length} 个文件名冲突，未执行任何改名。`);
    if (!apply)
      return {
        directory: dir,
        items: targets,
        changed: targets.filter((item) => item.status === 'rename').length,
        conflicts: conflicts.length,
        apply: false
      };
    const changes = targets.filter((item) => item.status === 'rename');
    if (project && changes.length) {
      this.store._mutate({ projectId, expectedRevision }, '批量修改剪辑素材名称', (current) => {
        for (const item of changes) this.store._asset(current, item.id).name = item.newName;
      });
    } else if (!project && changes.length) {
      const staging = await fsp.mkdtemp(path.join(dir, '.reignix-rename-'));
      const staged = [];
      const published = [];
      const publish = async (temporary, output) => {
        try {
          await fsp.link(temporary, output);
        } catch (error) {
          if (!['ENOSYS', 'ENOTSUP', 'EPERM', 'EXDEV'].includes(error.code)) throw error;
          await fsp.copyFile(temporary, output, fs.constants.COPYFILE_EXCL);
        }
      };
      try {
        for (const [index, item] of changes.entries()) {
          const temporary = path.join(staging, String(index));
          await fsp.rename(path.join(dir, item.oldName), temporary);
          staged.push({ item, temporary });
        }
        for (const { item, temporary } of staged) {
          const output = path.join(dir, item.newName);
          await publish(temporary, output);
          published.push(output);
        }
      } catch (error) {
        for (const output of published) await fsp.unlink(output).catch(() => {});
        for (const { item, temporary } of staged) {
          const original = path.join(dir, item.oldName);
          try {
            await publish(temporary, original);
            await fsp.unlink(temporary);
          } catch {
            fail('RENAME_RECOVERY', `改名未能完成；尚未恢复的文件保存在 ${staging}。`);
          }
        }
        await fsp.rmdir(staging).catch(() => {});
        throw error;
      }
      for (const { temporary } of staged) await fsp.unlink(temporary);
      await fsp.rmdir(staging);
    }
    for (const item of changes) item.status = 'renamed';
    return {
      directory: dir,
      items: targets,
      renamed: changes.length,
      changed: changes.length,
      conflicts: 0,
      apply: true
    };
  }

  async transcribe({ projectId, assetId, language = 'auto' } = {}) {
    const project = this.project(projectId);
    const asset = this.store._asset(project, text(assetId, '素材', 80));
    if (!['video', 'audio'].includes(asset.type))
      fail('INVALID_MEDIA', '字幕识别只接受视频或音频素材。');
    const file = this.store.resolveAsset(project.id, asset.id);
    this.transcription ??= this.transcriptionFactory({
      dataDir: this.dataDir,
      ffmpegPath: this.ffmpegPath,
      ffprobePath: this.ffprobePath,
      allowedRoots: [path.join(this.dataDir, 'assets')]
    });
    const result = await this.transcription.transcribe({ filePath: file, language });
    // Sound-event labels are not spoken dialogue. Preserve mixed speech and
    // remove only complete recognizer annotation segments, never real words.
    const rawSegments = Array.isArray(result.segments) ? result.segments : [];
    const speech = rawSegments.filter((segment) => {
      const value = String(segment.text || '').trim();
      return (
        value &&
        !/^(?:(?:\[|【|\(|（)\s*(?:music|bell|applause|silence|noise|laughter|laughing|inaudible|no speech|音乐|铃声|掌声|笑声|静音|无语音|音效|噪声)\s*(?:\]|】|\)|）)|[♪♫\s])+$/iu.test(
          value
        )
      );
    });
    // Compressed audio may decode to padded PCM beyond the original presentation time.
    const duration =
      Number.isFinite(result.sourceDuration) && result.sourceDuration > 0
        ? Math.min(result.duration, result.sourceDuration)
        : result.duration;
    const lastMillisecond = Math.floor(duration * 1000 + 1e-7) / 1000;
    const segments = speech.flatMap((segment) => {
      const end = Math.min(segment.end, lastMillisecond);
      if (Math.round(end * 1000) <= Math.round(segment.start * 1000)) return [];
      return [end < segment.end ? { ...segment, end } : segment];
    });
    return {
      assetId: asset.id,
      duration,
      text: segments.map((segment) => segment.text).join(' '),
      segments,
      srt: srtText(segments),
      warning: !segments.length
        ? '没有识别到可用人声；纯音乐、音效或安静片段不能作为对白切片依据。请换一段有清晰说话声的素材重试。'
        : speech.length < rawSegments.length
          ? '已排除纯音效标记，请试听核对字幕。'
          : ''
    };
  }
}

module.exports = {
  VideoToolkit,
  VIDEO_TOOLKIT_COMMANDS: COMMANDS,
  EFFECTS,
  RESOLUTIONS,
  srtText,
  quoteConcat,
  sanitizeName,
  dateStamp
};
