'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const media = require('./media.cjs');
const io = require('./media-file-io.cjs');
const { buildDraft } = require('./jianying-format.cjs');
const { VideoEditResults, digest: resultDigest } = require('./video-edit-results.cjs');
const COMMANDS = ['start', 'get', 'list', 'cancel', 'environment', 'install', 'results'].map(
  (v) => `video.jianying.${v}`
);
const READ_ONLY = [
  'video.jianying.get',
  'video.jianying.list',
  'video.jianying.environment',
  'video.jianying.results'
];
const ACTIVE = new Set(['queued', 'running']);
const hash = (v) =>
  crypto
    .createHash('sha256')
    .update(typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v))
    .digest('hex');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const identifier = (v) => {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(v))
    fail('INVALID_ARGUMENT', '作品或任务编号无效。');
  return v;
};
const safeName = (v) =>
  String(v || '剪映成稿')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 60) || '剪映成稿';
const inside = (root, target) => {
  const rel = path.relative(root, target);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// SRT is timed source data. Never silently invent timings, truncate cues, or drop malformed blocks.
function parseSubtitles(raw, duration) {
  if (typeof raw !== 'string' || raw.length > 2000000 || raw.includes('\0'))
    fail('INVALID_SUBTITLE', '字幕格式无效或超过 200 万字。');
  if (!raw.trim()) return [];
  const clock = '(\\d{1,2}):([0-5]\\d):([0-5]\\d)[,.](\\d{3})';
  const timing = new RegExp(`^${clock}\\s*-->\\s*${clock}\\s*$`);
  const seconds = (a) => +a[0] * 3600 + +a[1] * 60 + +a[2] + +a[3] / 1000;
  const blocks = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n/);
  if (blocks.length > 10000) fail('INVALID_SUBTITLE', '字幕超过 10000 条。');
  return blocks.map((block, i) => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0].trim())) lines.shift();
    const m = lines.shift()?.trim().match(timing);
    const text = lines.join('\n').trim();
    if (!m || !text || text.length > 10000)
      fail('INVALID_SUBTITLE', `第 ${i + 1} 条字幕的时间或文字无效，请检查 SRT。`);
    const start = seconds(m.slice(1, 5)),
      end = seconds(m.slice(5, 9));
    if (end <= start || start >= duration || end > duration + 0.000001)
      fail('SUBTITLE_RANGE', `第 ${i + 1} 条字幕超出时间线，或结束时间不大于开始时间。`);
    return { start, end, text };
  });
}

class JianyingDraftService {
  constructor({
    store,
    dataDir,
    ffmpegPath = 'ffmpeg',
    ffprobePath = 'ffprobe',
    runImpl = media.run,
    probeImpl = media.probe,
    getAccountId = () => 'local',
    environmentImpl
  } = {}) {
    this.store = store;
    this.root = path.resolve(dataDir, 'exports', 'jianying-drafts');
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath;
    this.run = runImpl;
    this.probe = probeImpl;
    this.getAccountId = getAccountId;
    this.results = new VideoEditResults({ store, getAccountId });
    this.environmentImpl =
      environmentImpl || (() => require('./jianying-environment.cjs').detectJianyingEnvironment());
    this.workers = new Map();
    this.installing = new Set();
    this.closed = false;
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS jianying_draft_jobs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id TEXT NOT NULL,status TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id))'
    );
    for (const row of store.db
      .prepare("SELECT json FROM jianying_draft_jobs WHERE status IN ('queued','running')")
      .all()) {
      const job = JSON.parse(row.json);
      job.status = 'interrupted';
      job.message = '上次导出被中断，原素材已保留，可重新导出。';
      this.save(job);
    }
  }
  save(job) {
    job.updatedAt = new Date().toISOString();
    this.store.db
      .prepare(
        'INSERT INTO jianying_draft_jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,json=excluded.json'
      )
      .run(job.id, job.projectId, job.requestId, job.status, JSON.stringify(job));
  }
  project(projectId) {
    const p = this.store._get(identifier(projectId));
    if (p.deletedAt) fail('PROJECT_DELETED', '作品已移入回收站。');
    return p;
  }
  public(job) {
    const {
      id,
      projectId,
      status,
      progress,
      message,
      error,
      sourceRevision,
      summary,
      warnings,
      createdAt,
      updatedAt,
      installedPath
    } = job;
    return {
      id,
      jobId: id,
      projectId,
      resultId: job.resultId || null,
      editability: job.editability || null,
      status,
      progress,
      message,
      error: error || null,
      sourceRevision,
      summary,
      warnings,
      createdAt,
      updatedAt,
      installedPath: installedPath || null,
      outputPath: status === 'complete' ? job.outputPath : null
    };
  }
  get(args) {
    this.project(args.projectId);
    const row = this.store.db
      .prepare('SELECT json FROM jianying_draft_jobs WHERE id=? AND project_id=?')
      .get(identifier(args.jobId), args.projectId);
    if (!row) fail('DRAFT_NOT_FOUND', '当前作品没有这个剪映草稿任务。');
    const job = this.workers.get(args.jobId)?.job || JSON.parse(row.json);
    if (job.ownerAccountId !== this.getAccountId())
      fail('DRAFT_ACCOUNT_CHANGED', '请使用创建草稿时的账号查看。');
    return job;
  }
  snapshot(p) {
    const timeline = this.store._timeline(p, p.timeline);
    if (!timeline.clips.length) fail('DRAFT_EMPTY', '请先把视频或图片加入主画面并保存时间线。');
    if (timeline.clips.length + timeline.audio.length > 10000)
      fail('DRAFT_LIMIT', '草稿最多支持 10000 个片段。');
    const ids = [...new Set([...timeline.clips, ...timeline.audio].map((c) => c.assetId))];
    return {
      name: p.name,
      timeline,
      assets: ids.map((id) => {
        const a = this.store._asset(p, id);
        return { id: a.id, name: a.name, type: a.type, sha256: a.sha256 };
      })
    };
  }
  check(job, signal, assertCurrent) {
    if (signal?.aborted || this.closed || job.status === 'cancelled')
      fail('DRAFT_CANCELLED', '已停止导出，原素材保持不变。');
    assertCurrent?.();
    if (job.ownerAccountId !== this.getAccountId())
      fail('DRAFT_ACCOUNT_CHANGED', '账号已切换，导出已停止。');
    if (job.resultId) {
      const result = this.results.get({ projectId: job.projectId, resultId: job.resultId });
      if (
        resultDigest(result) !== job.resultHash ||
        hash(this.results.snapshot(result)) !== job.sourceHash
      )
        fail('DRAFT_SOURCE_CHANGED', '已选择的制作完成记录已经变化，请重新选择。');
    } else if (hash(this.snapshot(this.project(job.projectId))) !== job.sourceHash)
      fail('DRAFT_SOURCE_CHANGED', '时间线或素材已变化，请按当前版本重新导出。');
  }
  async dispatch(command, args = {}, context = {}) {
    if (!COMMANDS.includes(command)) fail('UNKNOWN_COMMAND', '未开放这个剪映操作。');
    if (command.endsWith('.results')) return this.results.list(args);
    if (command.endsWith('.environment')) {
      const { available, version, draftRoot, platform, message, running } =
        await this.environmentImpl();
      return { available, version, draftRoot, platform, message, running };
    }
    if (command.endsWith('.start')) return this.start(args, context);
    if (command.endsWith('.get')) return this.public(this.get(args));
    if (command.endsWith('.list')) {
      this.project(args.projectId);
      return {
        items: this.store.db
          .prepare(
            'SELECT json FROM jianying_draft_jobs WHERE project_id=? ORDER BY rowid DESC LIMIT 100'
          )
          .all(args.projectId)
          .map((r) => JSON.parse(r.json))
          .filter((j) => j.ownerAccountId === this.getAccountId())
          .map((j) => this.public(j))
      };
    }
    if (command.endsWith('.cancel')) {
      const job = this.get(args);
      if (ACTIVE.has(job.status)) {
        job.status = 'cancelled';
        job.message = '已停止导出，原素材保持不变。';
        this.save(job);
        this.workers.get(job.id)?.controller.abort();
      }
      return this.public(job);
    }
    return this.install(args, context);
  }
  start(args, { assertCurrent } = {}) {
    if (this.closed) fail('HOST_CLOSED', '软件正在关闭。');
    const requestId = identifier(args.requestId),
      p = this.project(args.projectId);
    const requestHash = hash(args);
    const old = this.store.db
      .prepare('SELECT json FROM jianying_draft_jobs WHERE project_id=? AND request_id=?')
      .get(p.id, requestId);
    if (old) {
      const job = this.get({ projectId: p.id, jobId: JSON.parse(old.json).id });
      if (job.requestHash !== requestHash)
        fail('IDEMPOTENCY_CONFLICT', '该请求编号已经用于不同导出设置。');
      return this.public(job);
    }
    if (!args.resultId) this.store._expected(p, args.expectedRevision);
    assertCurrent?.();
    if (this.workers.size >= 2) fail('DRAFT_BUSY', '已有两个草稿正在导出，请等待完成。');
    const completedResult = args.resultId
      ? this.results.get({ projectId: p.id, resultId: args.resultId })
      : null;
    if (completedResult && (args.subtitleSrt || args.subtitleAssetId))
      fail('DRAFT_RESULT_ARGUMENT', '已制作结果自动使用制作时保存的字幕，无需重新选择素材。');
    const source = completedResult ? this.results.snapshot(completedResult) : this.snapshot(p);
    let subtitleSrt =
      completedResult?.editability === 'tracks'
        ? completedResult.subtitleSrt
        : completedResult
          ? ''
          : args.subtitleSrt || '';
    if (args.subtitleAssetId) {
      if (subtitleSrt) fail('INVALID_SUBTITLE', '请选择一种字幕来源。');
      const a = this.store._asset(p, identifier(args.subtitleAssetId), 'text');
      if (!/\.srt$/i.test(a.name || '')) fail('INVALID_SUBTITLE', '请选择 SRT 字幕文件。');
      const file = this.store.resolveAsset(p.id, a.id);
      if (fs.statSync(file).size > 4 * 1024 * 1024) fail('INVALID_SUBTITLE', '字幕文件过大。');
      const bytes = fs.readFileSync(file);
      if (a.sha256 && hash(bytes) !== a.sha256)
        fail('OUTPUT_INTEGRITY', '字幕文件完整性校验失败。');
      subtitleSrt = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    const duration = Math.max(
      ...[...source.timeline.clips, ...source.timeline.audio].map((c) => c.start + c.duration)
    );
    const subtitles = parseSubtitles(subtitleSrt, duration),
      id = crypto.randomUUID();
    const job = {
      id,
      projectId: p.id,
      resultId: completedResult?.id || null,
      resultHash: completedResult ? resultDigest(completedResult) : null,
      editability: completedResult?.editability || null,
      ownerAccountId: this.getAccountId(),
      requestId,
      requestHash,
      status: 'queued',
      progress: 0,
      message: '正在准备剪映草稿',
      sourceRevision: p.revision,
      source,
      sourceHash: hash(source),
      subtitleSrt,
      subtitles,
      subtitleStyle: completedResult?.subtitleStyle || null,
      duration,
      warnings: completedResult
        ? [
            completedResult.message,
            ...(completedResult.editability === 'tracks' && subtitleSrt
              ? ['字幕保留时间、文字与基础样式，字形排版可在剪映中继续调整。']
              : [])
          ]
        : ['已压入视频画面的字幕和特效仍随视频保留，不能还原为独立轨道。'],
      summary: {
        videoClips: source.timeline.clips.length,
        audioClips: source.timeline.audio.length,
        subtitles: subtitles.length,
        duration
      },
      createdAt: new Date().toISOString(),
      outputPath: path.join(this.root, `${safeName(source.name)}-${id}`)
    };
    if (!subtitles.length && !completedResult)
      job.warnings.push('本次没有独立字幕。可导入 SRT 后重新导出，或进入剪映识别字幕。');
    this.save(job);
    const controller = new AbortController(),
      worker = { job, controller };
    this.workers.set(id, worker);
    worker.promise = this.execute(job, controller.signal, assertCurrent).finally(() =>
      this.workers.delete(id)
    );
    return this.public(job);
  }
  async execute(job, signal, assertCurrent) {
    let stage,
      published = false;
    try {
      this.check(job, signal, assertCurrent);
      if (job.resultId)
        await this.results.verify(
          this.results.get({ projectId: job.projectId, resultId: job.resultId })
        );
      this.check(job, signal, assertCurrent);
      await fsp.mkdir(this.root, { recursive: true });
      stage = path.join(this.root, `.partial-${job.id}`);
      await fsp.mkdir(stage);
      await fsp.mkdir(path.join(stage, 'Resources'));
      job.status = 'running';
      job.message = '正在校验并复制素材';
      this.save(job);
      const copied = new Map(),
        infos = new Map();
      for (const a of job.source.assets) {
        this.check(job, signal, assertCurrent);
        const input = this.store.resolveAsset(job.projectId, a.id);
        const extension = path.extname(input).toLowerCase();
        if (!/^\.[a-z0-9]{1,8}$/.test(extension))
          fail('DRAFT_MEDIA_TYPE', '素材文件类型无法用于剪映。');
        const relative = path.join('Resources', a.id + extension);
        await io.scan(input, {
          destination: path.join(stage, relative),
          expectedSha256: a.sha256,
          signal,
          maxBytes: 20 * 1024 ** 3
        });
        const info = await this.probe(path.join(stage, relative), {
          ffprobePath: this.ffprobePath,
          signal
        });
        if (
          a.type === 'image'
            ? !info.hasVideo
            : !(info.duration > 0) || (a.type === 'video' ? !info.hasVideo : !info.hasAudio)
        )
          fail('DRAFT_MEDIA_INVALID', `素材“${a.name}”无法读取。`);
        copied.set(a.id, relative);
        infos.set(a.id, info);
        job.progress = Math.round((70 * copied.size) / job.source.assets.length);
        this.save(job);
      }
      const normalized = (c, audio) => {
        const a = job.source.assets.find((x) => x.id === c.assetId),
          info = infos.get(c.assetId);
        if (a.type !== 'image' && c.in + c.duration > info.duration + 0.000001)
          fail('DRAFT_MEDIA_RANGE', `“${a.name}”的剪辑区间超出素材长度，请调整片段时长。`);
        if (audio && !info.hasAudio) fail('DRAFT_AUDIO_MISSING', `“${a.name}”没有可读取的声音。`);
        return {
          ...c,
          path: path.join(job.outputPath, copied.get(c.assetId)),
          type: a.type,
          name: a.name,
          width: info.width,
          height: info.height,
          mediaDuration: info.duration
        };
      };
      const clips = job.source.timeline.clips.map((c) => normalized(c, false));
      const audio = [];
      for (const c of job.source.timeline.audio) {
        const entry = normalized(c, true);
        // A video selected as an audio source must become a real audio material.
        if (entry.type === 'video') {
          this.check(job, signal, assertCurrent);
          const relative = path.join('Resources', `${c.assetId}-audio.wav`);
          if (!fs.existsSync(path.join(stage, relative)))
            await this.run(
              this.ffmpegPath,
              [
                '-hide_banner',
                '-loglevel',
                'error',
                '-nostdin',
                '-n',
                '-i',
                path.join(stage, copied.get(c.assetId)),
                '-vn',
                '-c:a',
                'pcm_s16le',
                path.join(stage, relative)
              ],
              { signal, timeoutMs: 3600000 }
            );
          entry.path = path.join(job.outputPath, relative);
        }
        audio.push(entry);
      }
      this.check(job, signal, assertCurrent);
      const input = {
        id: job.id,
        name: job.source.name,
        ...job.source.timeline,
        clips,
        audio,
        subtitles: job.subtitles,
        ...(job.subtitleStyle ? { subtitleStyle: job.subtitleStyle } : {}),
        duration: job.duration,
        folder: job.outputPath
      };
      await this.writeDraft(stage, input);
      if (job.subtitleSrt)
        await fsp.writeFile(path.join(stage, 'subtitles.srt'), job.subtitleSrt, { flag: 'wx' });
      await fsp.writeFile(
        path.join(stage, '使用说明.txt'),
        job.resultId
          ? `这是在 REIGNIX 制作完成结果的剪映草稿。\n${job.warnings.join('\n')}\n请在 REIGNIX 点击“安装到剪映草稿”，随后打开剪映查找同名草稿。移动文件夹后请重新安装，以更新素材路径。\n`
          : '这是可继续编辑的剪映草稿。视频、独立音频和 SRT 字幕按原时间线保留。\n请在 REIGNIX 点击“安装到剪映草稿”，随后打开剪映查找同名草稿。移动文件夹后请重新安装，以更新素材路径。\n已烧录进视频的文字和特效不能还原为单独轨道。画面处理面板中尚未渲染的调色、裁剪、特效不在此基础时间线中，请先生成处理后的素材再放进时间线。\n',
        { flag: 'wx' }
      );
      if (!job.resultId)
        job.warnings.push(
          '导出保留基础时间线；尚未应用到素材的调色、裁剪和效果设置不包含在草稿中。'
        );
      const manifest = {};
      for (const name of [
        ...(await fsp.readdir(stage)),
        ...[...(await fsp.readdir(path.join(stage, 'Resources')))].map((s) =>
          path.join('Resources', s)
        )
      ]) {
        const file = path.join(stage, name);
        if ((await fsp.stat(file)).isFile())
          manifest[name] = await io.hashFile(file, { signal, maxBytes: 20 * 1024 ** 3 });
      }
      this.check(job, signal, assertCurrent);
      await fsp.rename(stage, job.outputPath);
      stage = null;
      published = true;
      this.check(job, signal, assertCurrent);
      job.input = input;
      job.manifest = manifest;
      job.status = 'complete';
      job.progress = 100;
      job.message = '剪映草稿已导出，素材已一并保存。';
      this.save(job);
    } catch (error) {
      job.status = signal.aborted || job.status === 'cancelled' ? 'cancelled' : 'failed';
      job.error = {
        code: error.code || 'DRAFT_EXPORT_FAILED',
        message:
          /^(DRAFT_|EDIT_RESULT_|INVALID_SUBTITLE|SUBTITLE_RANGE|OUTPUT_INTEGRITY|MEDIA_FILE|SESSION_)/.test(
            error.code || ''
          )
            ? error.message
            : '草稿导出失败，请检查素材是否完整和磁盘剩余空间后重试。'
      };
      job.message = job.error.message;
      this.save(job);
    } finally {
      if (stage && inside(this.root, stage))
        await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
      if (published && job.status !== 'complete' && inside(this.root, job.outputPath))
        await fsp.rm(job.outputPath, { recursive: true, force: true }).catch(() => {});
    }
  }
  async writeDraft(folder, input) {
    const { content, meta } = buildDraft(input);
    await Promise.all([
      fsp.writeFile(path.join(folder, 'draft_info.json'), JSON.stringify(content), { flag: 'wx' }),
      fsp.writeFile(path.join(folder, 'draft_content.json'), JSON.stringify(content), {
        flag: 'wx'
      }),
      fsp.writeFile(path.join(folder, 'draft_meta_info.json'), JSON.stringify(meta), { flag: 'wx' })
    ]);
    return meta;
  }
  async verify(job) {
    if (job.status !== 'complete' || !inside(this.root, job.outputPath))
      fail('DRAFT_NOT_COMPLETE', '草稿尚未完成。');
    const resolved = await fsp.realpath(job.outputPath);
    if (!inside(await fsp.realpath(this.root), resolved))
      fail('DRAFT_PATH_INVALID', '草稿目录不在预期位置。');
    for (const [name, digest] of Object.entries(job.manifest || {})) {
      const file = path.resolve(job.outputPath, name);
      if (
        !inside(job.outputPath, file) ||
        (await fsp.lstat(file)).isSymbolicLink() ||
        (await io.hashFile(file, { maxBytes: 20 * 1024 ** 3 })) !== digest
      )
        fail('DRAFT_INTEGRITY', '草稿或素材已发生变化，请重新导出后安装。');
    }
    return job.outputPath;
  }
  async folder(args) {
    return this.verify(this.get(args));
  }
  hasActive(projectId) {
    return (
      [...this.workers.values()].some((w) => w.job.projectId === projectId) ||
      this.installing.has(projectId)
    );
  }
  async install(args, { assertCurrent } = {}) {
    const job = this.get(args);
    const guard = () => {
      assertCurrent?.();
      this.project(job.projectId);
      if (this.closed || job.ownerAccountId !== this.getAccountId())
        fail('DRAFT_ACCOUNT_CHANGED', '账号已切换或软件正在关闭，安装已停止。');
    };
    guard();
    if (this.installing.size) fail('DRAFT_BUSY', '另一个草稿正在安装，请稍候。');
    this.installing.add(job.projectId);
    let destination,
      installRoot,
      created = false;
    try {
      const environment = await this.environmentImpl();
      guard();
      if (environment.platform !== 'win32')
        fail('DRAFT_PLATFORM', '当前环境可导出草稿，请在 Windows 剪映中安装。');
      if (environment.running)
        fail('DRAFT_EDITOR_RUNNING', '请先保存作品并退出剪映，再安装草稿，避免草稿列表被覆盖。');
      const root = args.destinationRoot;
      if (
        typeof root !== 'string' ||
        !path.isAbsolute(root) ||
        !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()
      )
        fail('DRAFT_DIRECTORY', '请选择剪映设置里显示的草稿保存文件夹。');
      await this.verify(job);
      guard();
      const realRoot = await fsp.realpath(root);
      installRoot = realRoot;
      destination = path.join(realRoot, `${safeName(job.source.name)}-${crypto.randomUUID()}`);
      await fsp.mkdir(destination);
      created = true;
      await fsp.mkdir(path.join(destination, 'Resources'));
      for (const name of Object.keys(job.manifest)) {
        if (name.startsWith('draft_')) continue;
        await io.scan(path.join(job.outputPath, name), {
          destination: path.join(destination, name),
          expectedSha256: job.manifest[name],
          maxBytes: 20 * 1024 ** 3
        });
        guard();
      }
      const input = structuredClone(job.input);
      input.id = crypto.randomUUID();
      input.folder = destination;
      for (const clip of [...input.clips, ...input.audio]) {
        const relative = path.relative(job.outputPath, clip.path);
        if (!inside(job.outputPath, clip.path)) fail('DRAFT_INTEGRITY', '草稿素材路径无效。');
        clip.path = path.join(destination, relative);
      }
      const meta = await this.writeDraft(destination, input);
      guard();
      const latestEnvironment = await this.environmentImpl();
      guard();
      if (latestEnvironment.running) fail('DRAFT_EDITOR_RUNNING', '剪映正在运行，请退出后再安装。');
      await this.registerDraft(meta, latestEnvironment.metadataPath, guard);
      // Registration committed: preserve its target even if saving our receipt fails.
      created = false;
      job.installedPath = destination;
      job.message = '已加入剪映草稿库，打开剪映即可继续编辑。';
      try {
        this.save(job);
      } catch {
        fail(
          'DRAFT_INSTALLED_RECORD_FAILED',
          '草稿已加入剪映，但软件结果记录保存失败。请先在剪映核对，无需重复安装。'
        );
      }
      return this.public(job);
    } finally {
      if (
        created &&
        destination &&
        installRoot &&
        inside(installRoot, destination) &&
        path.dirname(destination) === installRoot
      )
        await fsp.rm(destination, { recursive: true, force: true }).catch(() => {});
      this.installing.delete(job.projectId);
    }
  }
  async registerDraft(meta, file, assertCurrent) {
    if (!file || !path.isAbsolute(file))
      fail('DRAFT_REGISTRY_MISSING', '没有检测到剪映草稿库，请先启动一次剪映后重试。');
    const old = await fsp.readFile(file).catch((e) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    let doc;
    try {
      doc = old ? JSON.parse(old.toString('utf8')) : { all_draft_store: [], draft_ids: [] };
    } catch {
      fail('DRAFT_REGISTRY_INVALID', '剪映草稿列表无法读取，未修改原列表。');
    }
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.all_draft_store))
      fail('DRAFT_REGISTRY_INVALID', '剪映草稿列表格式不受支持，未修改原列表。');
    doc.all_draft_store.unshift({ ...meta, streaming_edit_draft_ready: true, tm_draft_removed: 0 });
    if (Array.isArray(doc.draft_ids)) doc.draft_ids.push(meta.draft_id);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.reignix-${crypto.randomUUID()}.tmp`;
    try {
      if (old)
        await fsp.writeFile(`${file}.reignix-${Date.now()}-${crypto.randomUUID()}.bak`, old, {
          flag: 'wx'
        });
      await fsp.writeFile(temp, JSON.stringify(doc), { flag: 'wx' });
      assertCurrent?.();
      const current = await fsp.readFile(file).catch((e) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if ((old === null) !== (current === null) || (old && !old.equals(current)))
        fail('DRAFT_REGISTRY_CHANGED', '剪映草稿列表正在更新，请关闭剪映后重试。');
      assertCurrent?.();
      await fsp.rename(temp, file);
    } finally {
      await fsp.unlink(temp).catch(() => {});
    }
  }
  async idle() {
    await Promise.allSettled([...this.workers.values()].map((w) => w.promise));
  }
  async close() {
    this.closed = true;
    for (const w of this.workers.values()) w.controller.abort();
    await this.idle();
  }
}
module.exports = { JianyingDraftService, COMMANDS, READ_ONLY, parseSubtitles };
