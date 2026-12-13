'use strict';
const crypto = require('node:crypto');
const S = require('./screenplay-schema.cjs');
const { assertNoManualImageCandidate } = require('./screenplay-image-conflicts.cjs');
const COMMANDS = ['screenplay.guide.get', 'screenplay.guide.start', 'screenplay.guide.resume'];
const READ_ONLY = ['screenplay.guide.get'];
const ACTIVE = new Set(['queued', 'running']);
const hash = (value) => S.hash(JSON.stringify(value));
const now = () => new Date().toISOString();

class ScreenplayGuide {
  constructor(service, generation) {
    this.service = service;
    this.store = service.store;
    this.generation = generation;
    this.workers = new Map();
    this.closed = false;
    this.store.db.exec(
      'CREATE TABLE IF NOT EXISTS screenplay_guide_jobs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id TEXT NOT NULL,status TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id))'
    );
    for (const row of this.store.db
      .prepare("SELECT json FROM screenplay_guide_jobs WHERE status IN ('queued','running')")
      .all()) {
      const job = JSON.parse(row.json);
      job.status = 'interrupted';
      job.error = {
        code: 'process_interrupted',
        message: '上次引导随软件关闭中断。继续时复用已保存任务，不会重新提交已存在的请求。'
      };
      this.save(job);
    }
  }
  save(job) {
    job.updatedAt = now();
    this.store.db
      .prepare(
        'INSERT INTO screenplay_guide_jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,json=excluded.json'
      )
      .run(job.id, job.projectId, job.requestId, job.status, JSON.stringify(job));
  }
  jobs(projectId) {
    return this.store.db
      .prepare('SELECT json FROM screenplay_guide_jobs WHERE project_id=? ORDER BY rowid DESC')
      .all(projectId)
      .map((row) => JSON.parse(row.json));
  }
  load(projectId, jobId) {
    this.store._get(S.id(projectId));
    const job = this.jobs(projectId).find((item) => item.id === S.id(jobId));
    if (!job) S.fail('screenplay_guide_not_found', '当前作品没有这个引导任务');
    return job;
  }
  public(job, current = this.store._get(job.projectId)) {
    const {
      id,
      projectId,
      episodeId,
      stage,
      status,
      progress,
      error,
      result,
      createdAt,
      updatedAt
    } = job;
    return {
      id,
      projectId,
      episodeId,
      stage,
      status,
      progress,
      error,
      result,
      createdAt,
      updatedAt,
      canResume:
        ['failed', 'interrupted'].includes(status) && job.expectedHash === this.fingerprint(current)
    };
  }
  fingerprint(p) {
    const data = this.service._data(p);
    const ids = new Set(
      [
        ...data.assets.map((a) => a.imageAssetId),
        ...p.shots.flatMap((s) => [s.imageAssetId, s.videoAssetId])
      ].filter(Boolean)
    );
    return hash({
      data,
      shots: p.shots,
      script: p.documents.script,
      source: p.sourceInput,
      novel: p.documents.novel,
      article: p.documents.article,
      bound: p.assets.filter((a) => ids.has(a.id)).map((a) => ({ id: a.id, sha256: a.sha256 }))
    });
  }
  hasActive(projectId, exceptId) {
    return this.jobs(projectId).some((job) => job.id !== exceptId && ACTIVE.has(job.status));
  }
  view(args) {
    const p = this.store._get(args.projectId),
      data = this.service._data(p);
    const episode = args.episodeId
      ? data.episodes.find((e) => e.id === args.episodeId)
      : data.episodes[0];
    if (args.episodeId && !episode) S.fail('episode_not_found', '当前分集不存在');
    const images = new Set(p.assets.filter((a) => a.type === 'image').map((a) => a.id));
    const videos = new Set(p.assets.filter((a) => a.type === 'video').map((a) => a.id));
    const shots = p.shots.filter((s) => data.shotMeta[s.id]?.episodeId === episode?.id);
    const jobs = this.jobs(p.id).filter(
      (j) => !episode || !j.episodeId || j.episodeId === episode.id
    );
    const assetJob = jobs.find((j) => j.stage === 'assets' && j.episodeId === episode?.id);
    const scopedAssetIds = new Set(
      assetJob?.steps.text?.assetIds || shots.flatMap((s) => data.shotMeta[s.id]?.assetIds || [])
    );
    const episodeAssets = data.assets.filter((a) => scopedAssetIds.has(a.id));
    const counts = {
      assets: episodeAssets.length,
      assetImages: episodeAssets.filter((a) => images.has(a.imageAssetId)).length,
      shots: shots.length,
      shotImages: shots.filter((s) => images.has(s.imageAssetId)).length,
      videos: shots.filter((s) => videos.has(s.videoAssetId)).length
    };
    const currentStage = (stage) => {
      const latest = jobs.find((j) => j.stage === stage);
      return (
        !latest ||
        (latest.status === 'complete' &&
          (!latest.episodeHash || latest.episodeHash === S.hash(episode?.content || '')))
      );
    };
    const videoJob = jobs.find(
      (j) =>
        j.stage === 'video' && j.status === 'complete' && j.expectedHash === this.fingerprint(p)
    );
    return {
      projectId: p.id,
      revision: p.revision,
      episodeId: episode?.id || null,
      episodeTitle: episode?.title || '',
      sourceAvailable: !!(
        p.sourceInput?.content ||
        p.documents.novel ||
        p.documents.article
      )?.trim(),
      counts,
      assetIds: episodeAssets.map((a) => a.id),
      stages: {
        script: { ready: !!episode?.content.trim() },
        assets: {
          ready:
            counts.assets > 0 &&
            counts.assetImages === counts.assets &&
            !!assetJob &&
            currentStage('assets')
        },
        shots: {
          ready: counts.shots > 0 && counts.shotImages === counts.shots && currentStage('shots')
        },
        video: { ready: !!videoJob, result: videoJob?.result || null }
      },
      jobs: jobs.map((j) => this.public(j, p)),
      activeJobId: jobs.find((j) => ACTIVE.has(j.status))?.id || null
    };
  }
  start(args, { autoId } = {}) {
    if (!['script', 'assets', 'shots', 'video'].includes(args.stage))
      S.fail('screenplay_guide_stage', '请选择剧本、资产、分镜或视频阶段');
    S.id(args.requestId);
    const p = this.store._get(args.projectId),
      data = this.service._data(p);
    const requestHash = hash(args);
    const old = this.jobs(p.id).find((j) => j.requestId === args.requestId);
    if (old) {
      if (old.requestHash !== requestHash || (autoId && old.ownerAutoId !== autoId))
        S.fail('idempotency_conflict', '这个引导编号已经绑定不同参数');
      return this.public(old);
    }
    this.store._expected(p, args.expectedRevision);
    if (this.service.hasActive(p.id, undefined, autoId))
      S.fail('screenplay_busy', '当前作品已有任务在运行，请等待或继续原任务');
    const episode = args.episodeId
      ? data.episodes.find((e) => e.id === S.id(args.episodeId))
      : data.episodes[0];
    if (args.episodeId && !episode) S.fail('episode_not_found', '当前分集不存在');
    if (args.stage !== 'script' && !episode?.content.trim())
      S.fail('screenplay_guide_script_missing', '请先完成当前集剧本');
    const prior = this.jobs(p.id).find(
      (j) =>
        j.stage === args.stage &&
        j.episodeId === (episode?.id || null) &&
        j.expectedHash === this.fingerprint(p)
    );
    if (prior && prior.status !== 'complete')
      S.fail(
        'screenplay_guide_resume_required',
        autoId
          ? '此阶段已有保存的引导任务。请在分集剧本工作台继续原任务，再继续全自动制作。'
          : '这个阶段已有保存的未完成任务，请继续原任务，未重新提交'
      );
    if (prior?.status === 'complete') return this.public(prior);
    const job = {
      id: crypto.randomUUID(),
      projectId: p.id,
      episodeId: episode?.id || null,
      requestId: args.requestId,
      requestHash,
      ...(autoId ? { ownerAutoId: autoId } : {}),
      stage: args.stage,
      episodeHash: S.hash(episode?.content || ''),
      status: 'queued',
      providers: {
        text: args.textProviderId || undefined,
        image: args.imageProviderId || undefined,
        video: args.videoProviderId || undefined
      },
      options: args.options || {},
      steps: {},
      expectedHash: this.fingerprint(p),
      resumeCount: 0,
      progress: { completed: 0, total: 1, message: '已保存引导任务' },
      error: null,
      result: null,
      createdAt: now()
    };
    // Validate the selected model before making any changes or starting paid work.
    if (
      job.stage === 'assets' ||
      (job.stage === 'script' && !episode?.content.trim()) ||
      (job.stage === 'shots' &&
        !p.shots.some((s) => data.shotMeta[s.id]?.episodeId === episode?.id))
    )
      job.providers.text = this.service.resolveTextProvider(
        job.providers.text,
        job.stage === 'script' ? 'adapt' : job.stage
      ).id;
    if (['assets', 'shots', 'video'].includes(job.stage) && !this.generation)
      S.fail('screenplay_guide_media_unavailable', '图片与视频服务尚未初始化');
    if (['assets', 'shots'].includes(job.stage))
      job.providers.image = this.generation.taskProvider(job.providers.image, 'image').id;
    if (
      job.stage === 'video' &&
      p.shots.some((shot) => data.shotMeta[shot.id]?.episodeId === episode?.id && !shot.videoAssetId)
    )
      job.providers.video = this.generation.taskProvider(job.providers.video, 'video').id;
    this.save(job);
    this.launch(job, autoId);
    return this.public(job);
  }
  resume(args, { autoId } = {}) {
    const job = this.load(args.projectId, args.jobId),
      p = this.store._get(args.projectId);
    this.store._expected(p, args.expectedRevision);
    if (!['failed', 'interrupted'].includes(job.status))
      S.fail('screenplay_guide_resume_state', '只有未完成的引导任务可以继续');
    if (this.workers.has(job.id) || this.service.hasActive(p.id, job.id, autoId))
      S.fail('screenplay_busy', '当前作品仍有任务运行');
    if (job.expectedHash !== this.fingerprint(p))
      S.fail(
        'screenplay_guide_source_changed',
        '剧本、资产绑定或镜头已手动修改，旧任务保留，不能覆盖当前作品'
      );
    if (args.refreshTextProvider !== undefined && typeof args.refreshTextProvider !== 'boolean')
      S.fail('screenplay_guide_provider', '重新核对文字模型选项必须为布尔值');
    if (args.textProviderId !== undefined) S.id(args.textProviderId);
    const previousText = job.steps.text;
    const previousRun = previousText?.runId
      ? this.service._run(job.projectId, previousText.runId)
      : null;
    const migrateAssets =
      previousRun?.kind === 'assets' &&
      !previousRun.assetTaskVersion &&
      previousRun.error?.code === 'MODEL_OUTPUT_TRUNCATED';
    const refreshProvider = args.textProviderId !== undefined || args.refreshTextProvider === true;
    if (migrateAssets || refreshProvider) {
      if (
        !previousRun ||
        previousText.adopted ||
        !['failed', 'interrupted', 'cancelled'].includes(previousRun.status)
      )
        S.fail(
          'screenplay_guide_provider',
          '仅未采用且未完成的文字步骤可以重新核对连接，已完成步骤不会重复生成'
        );
      if (previousRun.savedResponseSha && !previousRun.responseInvalid)
        S.fail(
          'screenplay_guide_response_saved',
          '已有完整文字回执，请直接继续以复用结果，无需切换模型重新生成'
        );
      const provider = this.service.assistant.resolveCanvasProvider(
        args.textProviderId || job.providers.text || previousRun.providerId
      );
      job.providers.text = provider.id;
      job.steps.previousText ||= [];
      job.steps.previousText.push({
        ...S.copy(previousText),
        replacedAt: now(),
        reason: migrateAssets ? 'assets_scene_tasks_upgrade' : 'explicit_provider_refresh'
      });
      delete job.steps.text;
      job.textAttempt = (job.textAttempt || 0) + 1;
    }
    job.resumeCount++;
    job.status = 'queued';
    job.error = null;
    this.save(job);
    this.launch(job, autoId);
    return this.public(job);
  }
  launch(job, autoId) {
    const controller = new AbortController();
    const worker = { controller, promise: null, autoId };
    this.workers.set(job.id, worker);
    worker.promise = Promise.resolve()
      .then(() => this.perform(job, controller.signal))
      .finally(() => this.workers.delete(job.id));
  }
  context(job, signal) {
    const check = () => {
      if (signal.aborted || this.closed)
        S.fail('screenplay_guide_interrupted', '引导已中断，已保存的子任务可继续');
      const p = this.store._get(job.projectId);
      if (this.fingerprint(p) !== job.expectedHash)
        S.fail(
          'screenplay_guide_source_changed',
          '剧本、资产或镜头已变化，已停止自动采用，保留全部候选'
        );
      return p;
    };
    const save = () => this.save(job);
    return {
      job,
      service: this.service,
      generation: this.generation,
      signal,
      save,
      check,
      wait: async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        check();
      },
      mutate: (fn) => {
        const before = S.copy(job);
        try {
          return this.store._transaction(() => {
            const p = check();
            const result = fn(p);
            if (result?.then) S.fail('screenplay_guide_transaction', '引导提交必须在本地同步完成');
            job.expectedHash = this.fingerprint(this.store._get(job.projectId));
            save();
            return result;
          });
        } catch (error) {
          for (const key of Object.keys(job)) delete job[key];
          Object.assign(job, before);
          throw error;
        }
      }
    };
  }
  async text(ctx, kind) {
    const { job, check, save } = ctx;
    let step = job.steps.text;
    if (!step) {
      const p = check();
      step = job.steps.text = {
        request: {
          projectId: p.id,
          expectedRevision: p.revision,
          requestId: job.id + '-text' + (job.textAttempt ? '-' + job.textAttempt : ''),
          kind,
          ...(kind === 'adapt' && job.options?.scriptInstruction
            ? { instruction: job.options.scriptInstruction }
            : {}),
          ...(kind === 'adapt' && job.options?.replaceEpisodeId
            ? { replaceEpisodeId: job.options.replaceEpisodeId }
            : {}),
          ...(kind === 'adapt' ? {} : { episodeId: job.episodeId }),
          providerId: job.providers.text,
          planning: kind === 'storyboard' ? 'new' : 'none'
        },
        resumeCount: 0
      };
      save();
    }
    let run = step.runId
      ? this.service._public(this.service._run(job.projectId, step.runId))
      : this.service._start(step.request, { guideId: job.id });
    step.runId = run.id;
    save();
    if (
      ['failed', 'interrupted', 'cancelled'].includes(run.status) &&
      step.resumeCount < job.resumeCount
    ) {
      step.resumeCount = job.resumeCount;
      save();
      run = this.service._resume(
        { projectId: job.projectId, runId: run.id, expectedRevision: check().revision },
        { guideId: job.id }
      );
    }
    while (ACTIVE.has(run.status)) {
      job.progress = {
        completed: run.progress?.completed || 0,
        total: run.progress?.total || 1,
        message:
          run.progress?.message ||
          '正在生成' + { adapt: '剧本', assets: '资产需求', storyboard: '分镜' }[kind]
      };
      save();
      await ctx.wait();
      run = this.service._public(this.service._run(job.projectId, run.id));
    }
    if (!['ready', 'adopted'].includes(run.status))
      S.fail(
        run.error?.code || 'screenplay_guide_text_failed',
        run.error?.message || '文字任务未完成，请继续原引导'
      );
    if (!step.adopted) {
      ctx.mutate((p) => {
        const oldEpisodes = new Set(this.service._data(p).episodes.map((e) => e.id));
        const result = this.service._adopt(
          { projectId: p.id, expectedRevision: p.revision, runId: run.id },
          { inTransaction: true }
        );
        if (kind === 'adapt')
          job.episodeId =
            this.service._data(result).episodes.find((e) => !oldEpisodes.has(e.id))?.id ||
            job.episodeId;
        job.episodeHash = S.hash(
          this.service._data(result).episodes.find((e) => e.id === job.episodeId)?.content || ''
        );
        if (kind === 'assets') {
          const assets = this.service._data(result).assets;
          step.assetIds = run.candidate.assets
            .map((a) => assets.find((known) => known.kind === a.kind && known.name === a.name)?.id)
            .filter(Boolean);
        }
        step.adopted = true;
        return result;
      });
    }
  }
  async images(ctx, isShot) {
    const { job, check, save } = ctx;
    if (!job.steps.images) {
      const p = check(),
        data = this.service._data(p);
      const items = isShot
        ? p.shots.filter((s) => data.shotMeta[s.id]?.episodeId === job.episodeId)
        : data.assets.filter((a) => job.steps.text?.assetIds?.includes(a.id));
      job.steps.images = items.map((item) => {
        if (item.imageAssetId) {
          this.store._asset(p, item.imageAssetId, 'image');
          this.store.resolveAsset(p.id, item.imageAssetId);
        }
        return { id: item.id, done: !!item.imageAssetId };
      });
      save();
    }
    const entries = job.steps.images;
    for (const [i, entry] of entries.entries()) {
      if (entry.done) continue;
      let p = check(),
        data = this.service._data(p);
      const item = isShot
        ? p.shots.find((s) => s.id === entry.id)
        : data.assets.find((a) => a.id === entry.id);
      if (!item) S.fail('screenplay_guide_source_changed', '资产或镜头已移除');
      // If a crash happened after registration but before linking its ID,
      // reuse the exact owned receipt instead of preflighting a new charge.
      if (job.ownerAutoId && !entry.taskId) {
        const registered = entry.request && this.generation.tasks.items.some(
          (task) => task.projectId === p.id && task.requestId === entry.request.requestId
        );
        if (!registered) assertNoManualImageCandidate(this.generation, p.id, item.id, isShot);
      }
      if (!entry.request) {
        const references = isShot
          ? (data.shotMeta[item.id]?.assetIds || []).map((id) => {
              const asset = data.assets.find((a) => a.id === id);
              if (!asset?.imageAssetId)
                S.fail(
                  'screenplay_guide_reference_missing',
                  '镜头引用的角色、场景或道具缺少图片，请先完成资产阶段'
                );
              this.store._asset(p, asset.imageAssetId, 'image');
              this.store.resolveAsset(p.id, asset.imageAssetId);
              return { assetId: asset.imageAssetId, role: 'reference_image' };
            })
          : [];
        if (isShot && !references.length)
          S.fail(
            'screenplay_guide_reference_missing',
            '当前镜头没有明确的资产引用，未降级为无参考生图，请补充角色或场景引用'
          );
        if (references.length > 12)
          S.fail(
            'screenplay_guide_reference_limit',
            `镜头“${item.title || item.id}”引用${references.length}张图片，当前本地生成接口最多12张；未裁掉参考或提交生成，请缩小此镜头的可见资产范围`
          );
        const request = {
          projectId: p.id,
          requestId: job.id + ':image:' + item.id,
          providerId: job.providers.image,
          kind: 'image',
          mode: references.length ? 'image-to-image' : 'text-to-image',
          references,
          prompt: [item.prompt, data.settings.style].filter(Boolean).join('\n\n'),
          options: { aspectRatio: data.settings.ratio }
        };
        const normalized = this.generation.normalizeStart(request);
        // Build the provider payload locally before registering a paid task. This
        // also enforces narrower provider/model caps without dropping references.
        try {
          await this.generation.buildRequest(
            normalized,
            this.generation.taskProvider(normalized.providerId, 'image', normalized.model)
          );
        } catch (error) {
          if (isShot)
            error.message = `镜头“${item.title || item.id}”的${references.length}张参考图未通过提交前检查：${error.message}；未提交生成`;
          throw error;
        }
        entry.request = { ...request, providerId: normalized.providerId, model: normalized.model };
        save();
      }
      let task = entry.taskId
        ? this.generation.publicTask(this.generation.task(entry.taskId, job.projectId))
        : this.generation.start(entry.request);
      entry.taskId = task.id;
      save();
      if (
        ['failed', 'interrupted'].includes(task.status) &&
        (entry.resumeCount || 0) < job.resumeCount
      ) {
        entry.resumeCount = job.resumeCount;
        save();
        task = await this.generation.dispatch('generation.get', {
          projectId: job.projectId,
          id: task.id,
          refresh: true
        });
      }
      while (['queued', 'submitting', 'processing', 'downloading'].includes(task.status)) {
        job.progress = {
          completed: entries.filter((e) => e.done).length,
          total: entries.length,
          message: `正在生成并绑定${isShot ? '分镜参考图' : '资产图片'} ${i + 1}/${entries.length}`
        };
        save();
        await ctx.wait();
        task = this.generation.publicTask(this.generation.task(task.id, job.projectId));
        if (task.status === 'processing' && !this.generation.workers.has(task.id))
          task = await this.generation.dispatch('generation.get', {
            projectId: job.projectId,
            id: task.id,
            refresh: true
          });
      }
      if (task.status !== 'complete' || !task.assetIds?.length)
        S.fail(
          task.error?.code || 'screenplay_guide_image_failed',
          task.error?.message || '图片任务未完成，已保留原任务；不会重复下单'
        );
      ctx.mutate((current) => {
        const next = this.service._data(current),
          imageId = task.assetIds[0];
        this.store._asset(current, imageId, 'image');
        this.store.resolveAsset(current.id, imageId);
        const target = isShot
          ? current.shots.find((s) => s.id === entry.id)
          : next.assets.find((a) => a.id === entry.id);
        if (target.imageAssetId)
          S.fail('screenplay_guide_source_changed', '当前图片绑定已存在，未覆盖');
        target.imageAssetId = imageId;
        S.save(current, next);
        this.store._invalidate(current, 'storyboard');
        const result = this.store._commit(current, '引导自动采用已核验图片');
        entry.done = true;
        entry.assetId = imageId;
        return result;
      });
    }
  }
  async perform(job, signal) {
    const ctx = this.context(job, signal);
    try {
      job.status = 'running';
      this.save(job);
      const p = ctx.check(),
        data = this.service._data(p);
      const ep = data.episodes.find((e) => e.id === job.episodeId);
      if (job.stage === 'script') {
        if (!ep?.content.trim() || job.options?.replaceEpisodeId) await this.text(ctx, 'adapt');
      } else if (job.stage === 'assets') {
        await this.text(ctx, 'assets');
        await this.images(ctx, false);
      } else if (job.stage === 'shots') {
        if (!p.shots.some((s) => data.shotMeta[s.id]?.episodeId === job.episodeId))
          await this.text(ctx, 'storyboard');
        await this.images(ctx, true);
      } else {
        job.result = await require('./screenplay-guide-video.cjs').generateVideo(ctx);
      }
      ctx.check();
      job.status = 'complete';
      job.progress = { completed: 1, total: 1, message: '当前阶段已完成并保存' };
      job.result ||= { episodeId: job.episodeId };
      this.save(job);
    } catch (error) {
      if (job.stage === 'video' && error.code === 'screenplay_guide_source_changed') {
        try {
          await require('./screenplay-guide-video.cjs').cancelVideo(ctx);
        } catch {}
      }
      job.status = signal.aborted || this.closed ? 'interrupted' : 'failed';
      job.error = {
        code: error.code || 'screenplay_guide_failed',
        message: this.service.assistant?.redact
          ? this.service.assistant.redact(error.message || String(error))
          : error.message || String(error)
      };
      this.save(job);
    }
  }
  async dispatch(command, args) {
    if (command === 'screenplay.guide.get') return this.view(args);
    if (this.closed) S.fail('screenplay_closed', '引导服务正在关闭');
    if (command === 'screenplay.guide.start') return this.start(args);
    if (command === 'screenplay.guide.resume') return this.resume(args);
    S.fail('unknown_command', '未知引导命令');
  }
  async idle() {
    while (this.workers.size) await Promise.all([...this.workers.values()].map((w) => w.promise));
  }
  async close() {
    this.closed = true;
    for (const w of this.workers.values()) w.controller.abort();
    await this.idle();
  }
}
module.exports = { ScreenplayGuide, COMMANDS, READ_ONLY };
