'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const S = require('./screenplay-schema.cjs');
const io = require('./media-file-io.cjs');
const media = require('./media.cjs');
const {
  normalizeOutputProfile,
  videoEncodingArgs,
  inputRangeFilter,
  audioEncodingArgs,
  verifyOutputProfile
} = require('./video-output-profile.cjs');
const COMMANDS = [
  'screenplay.video.assemble',
  ...['get', 'list', 'cancel', 'resume'].map((verb) => 'screenplay.video.assembly.' + verb)
];
const READ_ONLY = ['screenplay.video.assembly.get', 'screenplay.video.assembly.list'];
const ACTIVE = new Set(['queued', 'running']);
const now = () => new Date().toISOString();
const hash = (value) => S.hash(JSON.stringify(value));
function outputSpec(ratio, args = {}) {
  const dimensions = { '9:16': [720, 1280], '16:9': [1280, 720], '1:1': [720, 720] }[ratio];
  if (!dimensions) S.fail('screenplay_assembly_ratio', '当前集画面比例不受支持');
  if (![24, 30, 60].includes(args.fps ?? 30))
    S.fail('VIDEO_OUTPUT_PROFILE', '帧率请选择 24、30 或 60 帧。');
  return normalizeOutputProfile({
    outputProfile: args.outputProfile,
    width: dimensions[0],
    height: dimensions[1],
    fps: args.fps ?? 30
  });
}

class ScreenplayVideoAssembly {
  constructor({
    store,
    dataDir,
    ffmpegPath = 'ffmpeg',
    ffprobePath = 'ffprobe',
    runImpl = media.run,
    probeImpl = media.probe
  }) {
    this.store = store;
    this.root = path.resolve(dataDir, 'exports', 'screenplay-assemblies');
    this.ffmpegPath = ffmpegPath;
    this.ffprobePath = ffprobePath;
    this.run = runImpl;
    this.probe = probeImpl;
    this.workers = new Map();
    this.closed = false;
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS screenplay_video_assemblies(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id TEXT NOT NULL,status TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id))'
    );
    for (const row of store.db
      .prepare("SELECT json FROM screenplay_video_assemblies WHERE status IN ('queued','running')")
      .all()) {
      const job = JSON.parse(row.json);
      job.status = 'interrupted';
      job.message = '软件关闭中断了本地合成，可继续原任务；不会调用视频供应商';
      this.save(job);
    }
  }
  save(job) {
    job.updatedAt = now();
    this.store.db
      .prepare(
        'INSERT INTO screenplay_video_assemblies VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,json=excluded.json'
      )
      .run(job.id, job.projectId, job.requestId, job.status, JSON.stringify(job));
  }
  get(args) {
    this.store._get(S.id(args.projectId));
    const row = this.store.db
      .prepare('SELECT json FROM screenplay_video_assemblies WHERE id=? AND project_id=?')
      .get(S.id(args.jobId), args.projectId);
    if (!row) S.fail('screenplay_assembly_not_found', '当前作品没有这个整集合成任务');
    return this.workers.get(args.jobId)?.job || JSON.parse(row.json);
  }
  public(job) {
    return {
      id: job.id,
      jobId: job.id,
      projectId: job.projectId,
      episodeId: job.episodeId,
      brand: 'REIGNIX',
      workspace: '剧-资-镜-频',
      status: job.status,
      progress: job.progress,
      message: job.message,
      error: job.error || null,
      sourceRevision: job.sourceRevision,
      shotIds: job.source.shots.map((shot) => shot.shotId),
      assetId: job.status === 'complete' ? job.assetId : null,
      outputPath: job.status === 'complete' ? job.outputPath : null,
      manifestPath: job.status === 'complete' ? job.manifestPath : null,
      outputProfile: job.outputProfile?.id || 'standard',
      fps: job.outputProfile?.fps || 30,
      outputQuality: job.status === 'complete' ? job.outputQuality || null : null,
      canResume: ['failed', 'interrupted'].includes(job.status),
      createdAt: job.createdAt,
      updatedAt: job.updatedAt
    };
  }
  source(project, episodeId) {
    if (project.deletedAt) S.fail('PROJECT_DELETED', '作品已在回收站');
    const data = S.view(project);
    S.assertSynced(project, data);
    const episode = data.episodes.find((item) => item.id === S.id(episodeId));
    if (!episode) S.fail('episode_not_found', '当前分集不存在');
    const shots = project.shots.filter((shot) => data.shotMeta[shot.id]?.episodeId === episodeId);
    if (!shots.length) S.fail('screenplay_assembly_empty', '当前集没有分镜，不能合成空视频');
    return {
      episodeId,
      episodeContentHash: S.hash(episode.content),
      ratio: data.settings.ratio,
      shots: shots.map((shot) => {
        if (!shot.videoAssetId)
          S.fail(
            'screenplay_assembly_incomplete',
            `镜头“${shot.title || shot.id}”尚未采用视频，未跳过缺失镜头`
          );
        const asset = this.store._asset(project, shot.videoAssetId, 'video');
        this.store.resolveAsset(project.id, asset.id);
        return {
          shotId: shot.id,
          shotContentHash: hash({ shot, meta: data.shotMeta[shot.id] }),
          assetId: asset.id,
          sha256: asset.sha256
        };
      })
    };
  }
  check(job, signal) {
    if (signal?.aborted || this.closed || job.status === 'cancelled')
      S.fail('screenplay_assembly_cancelled', '本地整集合成已停止');
    if (hash(this.source(this.store._get(job.projectId), job.episodeId)) !== job.sourceHash)
      S.fail(
        'screenplay_assembly_source_changed',
        '当前集的剧本、镜头顺序或已采用视频已变化，未交付旧版本成片'
      );
  }
  start(args) {
    const requestId = S.id(args.requestId),
      requestHash = hash(args);
    const row = this.store.db
      .prepare('SELECT json FROM screenplay_video_assemblies WHERE project_id=? AND request_id=?')
      .get(args.projectId, requestId);
    if (row) {
      const job = JSON.parse(row.json);
      if (job.requestHash !== requestHash)
        S.fail('IDEMPOTENCY_CONFLICT', '该合成请求编号已用于不同参数');
      return this.public(job);
    }
    const project = this.store._get(args.projectId);
    this.store._expected(project, args.expectedRevision);
    const source = this.source(project, args.episodeId);
    const profile = outputSpec(source.ratio, args);
    if (this.hasActive(project.id))
      S.fail('screenplay_assembly_busy', '当前作品已有整集合成，请等待或取消后再开始');
    const job = {
      id: crypto.randomUUID(),
      projectId: project.id,
      episodeId: args.episodeId,
      requestId,
      requestHash,
      source,
      outputProfile: profile,
      sourceHash: hash(source),
      sourceRevision: project.revision,
      status: 'queued',
      progress: 0,
      message: '已保存整集镜头顺序，等待本地合成',
      createdAt: now()
    };
    this.save(job);
    this.launch(job);
    return this.public(job);
  }
  hasActive(projectId) {
    return (
      [...this.workers.values()].some((worker) => worker.job.projectId === projectId) ||
      !!this.store.db
        .prepare(
          "SELECT 1 FROM screenplay_video_assemblies WHERE project_id=? AND status IN ('queued','running') LIMIT 1"
        )
        .get(projectId)
    );
  }
  launch(job) {
    if (this.closed || this.workers.has(job.id)) return;
    const controller = new AbortController();
    const promise = Promise.resolve()
      .then(() => this.perform(job, controller.signal))
      .catch((error) => {
        if (job.status !== 'cancelled') {
          job.status = this.closed ? 'interrupted' : 'failed';
          job.message = this.closed
            ? '软件关闭中断本地合成，可继续原任务'
            : '本地合成未完成，原镜头保留';
          job.error = {
            code: String(error.code || 'ASSEMBLY_FAILED'),
            message: String(error.message || '本地合成失败').slice(0, 2400)
          };
        }
        try {
          this.save(job);
        } catch (saveError) {
          job.error = {
            code: 'ASSEMBLY_PERSISTENCE_ERROR',
            message: '本地合成记录未能保存，请检查资料目录写入；未声明完成'
          };
        }
      })
      .finally(() => this.workers.delete(job.id));
    this.workers.set(job.id, { job, controller, promise });
  }
  async perform(job, signal) {
    this.check(job, signal);
    job.status = 'running';
    job.progress = 1;
    job.error = null;
    job.message = '正在校验所有已采用镜头';
    this.save(job);
    const directory = path.join(this.root, job.id);
    if (path.dirname(directory) !== this.root) S.fail('unsafe_path', '整集导出目录无效');
    await fs.mkdir(directory, { recursive: true });
    if ((await fs.realpath(directory)) !== directory) S.fail('unsafe_path', '整集导出目录被重定向');
    const resetFile = async (file) => {
      if (path.dirname(file) !== directory) S.fail('unsafe_path', '合成临时文件不属于当前任务');
      const stat = await fs.lstat(file).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (stat && (!stat.isFile() || stat.isSymbolicLink()))
        S.fail('unsafe_path', '合成目标被替换，未写入其它位置');
      if (stat) await fs.unlink(file);
    };
    // Jobs created before profiles existed retain their original 720p / 30fps contract.
    const profile = job.outputProfile || outputSpec(job.source.ratio);
    const { width, height, fps } = profile,
      manifestShots = [];
    for (const [index, shot] of job.source.shots.entries()) {
      this.check(job, signal);
      const sourceFile = this.store.resolveAsset(job.projectId, shot.assetId);
      const input = path.join(directory, `source-${index}.mp4`),
        output = path.join(directory, `clip-${index}.mp4`);
      await resetFile(input);
      await resetFile(output);
      // Always transcode an owned, hash-pinned copy instead of a mutable source.
      await io.scan(sourceFile, {
        destination: input,
        expectedSha256: shot.sha256,
        maxBytes: 512 * 1024 * 1024,
        signal
      });
      const info = await this.probe(input, { ffprobePath: this.ffprobePath, signal });
      const videoDuration = Number(
        info.streams?.find((stream) => stream.codec_type === 'video')?.duration
      );
      const duration =
        Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : info.duration;
      if (
        !info.hasVideo ||
        !(info.width > 0 && info.height > 0) ||
        !Number.isFinite(duration) ||
        duration <= 0 ||
        duration > 3600
      )
        S.fail('screenplay_assembly_invalid_video', '已采用素材没有可解码的视频或有效时长');
      job.message = `正在规范化镜头 ${index + 1}/${job.source.shots.length}`;
      this.save(job);
      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', input];
      if (!info.hasAudio)
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      args.push(
        '-map',
        '0:v:0',
        '-map',
        info.hasAudio ? '0:a:0' : '1:a:0',
        '-vf',
        `${inputRangeFilter(profile)}scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`,
        '-af',
        'aresample=48000,apad',
        '-t',
        String(duration),
        ...videoEncodingArgs(profile),
        ...audioEncodingArgs(profile),
        '-video_track_timescale',
        '90000',
        '-movflags',
        '+faststart',
        output
      );
      await this.run(this.ffmpegPath, args, { signal, timeoutMs: 30 * 60 * 1000 });
      const normalized = await this.probe(output, { ffprobePath: this.ffprobePath, signal });
      verifyOutputProfile(normalized, profile, { requireAudio: true, duration });
      if (
        !normalized.hasVideo ||
        !normalized.hasAudio ||
        normalized.width !== width ||
        normalized.height !== height ||
        Math.abs(normalized.duration - duration) > 0.25
      )
        S.fail('screenplay_assembly_clip_invalid', '镜头规范化后规格或时长不符，未漏镜交付');
      manifestShots.push({
        ...shot,
        duration: normalized.duration,
        originalAudio: info.hasAudio,
        file: `clip-${index}.mp4`
      });
      job.progress = Math.round(5 + (80 * (index + 1)) / job.source.shots.length);
      this.save(job);
    }
    this.check(job, signal);
    const concatFile = path.join(directory, 'concat.txt');
    await resetFile(concatFile);
    await fs.writeFile(
      concatFile,
      manifestShots.map((shot) => `file '${shot.file}'`).join('\n'),
      'utf8'
    );
    const outputPath = path.join(directory, `REIGNIX-episode-${job.id}.mp4`);
    await resetFile(outputPath);
    job.message = '正在按当前集镜头顺序合成整集MP4';
    job.progress = 90;
    this.save(job);
    await this.run(
      this.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-y',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        concatFile,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        outputPath
      ],
      { signal, timeoutMs: 30 * 60 * 1000 }
    );
    const info = await this.probe(outputPath, { ffprobePath: this.ffprobePath, signal }),
      expectedDuration = manifestShots.reduce((total, shot) => total + shot.duration, 0);
    if (
      !info.hasVideo ||
      !info.hasAudio ||
      info.width !== width ||
      info.height !== height ||
      Math.abs(info.duration - expectedDuration) > Math.max(0.25, manifestShots.length * 0.05)
    )
      S.fail('screenplay_assembly_output_invalid', '整集视频规格或总时长不完整，未标记完成');
    const outputQuality = verifyOutputProfile(info, profile, {
      requireAudio: true,
      duration: expectedDuration,
      durationTolerance: Math.max(0.25, manifestShots.length * 0.05)
    });
    const sha256 = await io.hashFile(outputPath, { signal });
    this.check(job, signal);
    let asset;
    for (let attempt = 0; attempt < 3; attempt++) {
      const project = this.store._get(job.projectId);
      asset = project.assets.find(
        (item) =>
          item.name === path.basename(outputPath) && item.sha256 === sha256 && item.type === 'video'
      );
      if (asset) break;
      try {
        const saved = await this.store.importAssetAsync(project.id, outputPath, project.revision, {
          expectedSha256: sha256,
          signal,
          beforeCommit: () => this.check(job, signal)
        });
        asset = saved.assets.find(
          (item) => item.name === path.basename(outputPath) && item.sha256 === sha256
        );
        break;
      } catch (error) {
        if (error.code !== 'revision_conflict' || attempt === 2) throw error;
      }
    }
    if (!asset) S.fail('screenplay_assembly_asset_failed', '整集视频已转码但未能登记素材');
    this.check(job, signal);
    const manifestPath = path.join(directory, 'REIGNIX-manifest.json');
    await resetFile(manifestPath);
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          schema: 'reignix.screenplay-assembly.v1',
          brand: 'REIGNIX',
          workspace: '剧-资-镜-频',
          jobId: job.id,
          projectId: job.projectId,
          episodeId: job.episodeId,
          sourceRevision: job.sourceRevision,
          width,
          height,
          fps,
          outputQuality,
          audio: 'AAC stereo 48000 Hz; source audio preserved, silent clips padded',
          duration: info.duration,
          sha256,
          shots: manifestShots
        },
        null,
        2
      ),
      'utf8'
    );
    this.check(job, signal);
    Object.assign(job, {
      status: 'complete',
      progress: 100,
      message: '整集MP4已合成并保存，原镜头音轨保留',
      assetId: asset.id,
      outputPath,
      manifestPath,
      outputQuality,
      error: null
    });
    this.save(job);
    // Only reproducible intermediate copies inside this exact job are removed.
    for (const [index] of manifestShots.entries())
      for (const name of [`source-${index}.mp4`, `clip-${index}.mp4`])
        await fs.unlink(path.join(directory, name)).catch(() => {});
  }
  async dispatch(command, args) {
    S.id(args.projectId);
    if (this.closed) S.fail('screenplay_closed', '本地合成服务正在关闭');
    if (command === 'screenplay.video.assemble') return this.start(args);
    if (command === 'screenplay.video.assembly.list') {
      this.store._get(args.projectId);
      if (args.episodeId) S.id(args.episodeId);
      return {
        jobs: this.store.db
          .prepare(
            'SELECT json FROM screenplay_video_assemblies WHERE project_id=? ORDER BY rowid DESC LIMIT 200'
          )
          .all(args.projectId)
          .map((row) => JSON.parse(row.json))
          .filter((job) => !args.episodeId || job.episodeId === args.episodeId)
          .map((job) => this.public(this.workers.get(job.id)?.job || job))
      };
    }
    const job = this.get(args);
    if (command === 'screenplay.video.assembly.get') return this.public(job);
    if (command === 'screenplay.video.assembly.cancel') {
      if (!ACTIVE.has(job.status)) return this.public(job);
      job.status = 'cancelled';
      job.message = '已停止本地整集合成，原镜头保留';
      this.workers.get(job.id)?.controller.abort();
      this.save(job);
      return this.public(job);
    }
    if (command === 'screenplay.video.assembly.resume') {
      if (!['failed', 'interrupted'].includes(job.status))
        S.fail('screenplay_assembly_not_resumable', '当前合成任务无需恢复');
      if (this.hasActive(job.projectId)) S.fail('screenplay_assembly_busy', '当前作品已有本地合成');
      this.check(job);
      job.status = 'queued';
      job.progress = 0;
      job.error = null;
      job.message = '继续本地整集合成';
      this.save(job);
      this.launch(job);
      return this.public(job);
    }
    S.fail('unknown_command', '未知整集合成命令');
  }
  async idle() {
    while (this.workers.size)
      await Promise.allSettled([...this.workers.values()].map((worker) => worker.promise));
  }
  async close() {
    this.closed = true;
    for (const worker of this.workers.values()) worker.controller.abort();
    await this.idle();
  }
}
module.exports = { ScreenplayVideoAssembly, COMMANDS, READ_ONLY };
