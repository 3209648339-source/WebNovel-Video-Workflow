'use strict';
const { randomUUID } = require('node:crypto');
const S = require('./screenplay-schema.cjs');
const textReceipt = require('./screenplay-text-receipt.cjs');
const { VIDEO_PROVIDERS, validateVideoTask } = require('./video-channel-adapters.cjs');
const cliChannels = require('./cli-channels.cjs');
const { channelById } = require('./cli-channel-catalog.cjs');

const COMMANDS = [
  'screenplay.auto.list',
  'screenplay.auto.start',
  'screenplay.auto.pause',
  'screenplay.auto.resume',
  'screenplay.auto.cancel'
];
const READ_ONLY = ['screenplay.auto.list'];
const ACTIVE = new Set(['queued', 'running', 'pausing']);
const RESUMABLE = new Set(['failed', 'interrupted', 'paused']);
const STAGES = ['script', 'assets', 'shots', 'video'];
const EPISODE_TARGETS = new Map([
  ['1-2', '按情节分集，每集预计约 1 至 2 分钟。'],
  ['2-3', '按情节分集，每集预计约 2 至 3 分钟。']
]);
const interrupted = {
  code: 'process_interrupted',
  message: '制作已随软件关闭暂停，继续时检查原任务和已保存的成果。'
};
const cancelled = {
  code: 'cancelled',
  message: '制作已取消；已完成的阶段和已提交的任务保留原状态，不会重复提交。'
};
const now = () => new Date().toISOString();
const fingerprint = (value) => S.hash(JSON.stringify(value));
const isComic = (project) => project.type === 'script' && project.creation?.videoFormat === 'comic';

class ScreenplayAuto {
  constructor(service) {
    this.service = service;
    this.store = service.store;
    this.guide = service.guide;
    this.workers = new Map();
    this.closed = false;
    this.store.db.exec(
      'CREATE TABLE IF NOT EXISTS screenplay_auto_jobs(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id TEXT NOT NULL,status TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id))'
    );
    for (const { json } of this.store.db
      .prepare(
        "SELECT json FROM screenplay_auto_jobs WHERE status IN ('queued','running','pausing')"
      )
      .all()) {
      const job = JSON.parse(json);
      job.status = 'interrupted';
      job.error = interrupted;
      // A crashed run may have left its current step as running/queued. Normalize
      // it together with the job so the task card does not show both 制作中 and 待继续.
      const step = job.steps?.[job.index];
      if (step && ['queued', 'running'].includes(step.status)) step.status = 'interrupted';
      this.save(job);
    }
  }

  save(job) {
    job.updatedAt = now();
    this.store.db
      .prepare(
        'INSERT INTO screenplay_auto_jobs(id,project_id,request_id,status,json) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,json=excluded.json'
      )
      .run(job.id, job.projectId, job.requestId, job.status, JSON.stringify(job));
  }

  // Keep the authoritative cancelled job in the database even when the local
  // worker still holds an older copy of the current step.
  markCancelled(job, source) {
    job.status = 'cancelled';
    job.error = source?.error || { ...cancelled };
    const step = job.steps?.[job.index];
    if (step && ['queued', 'running', 'pausing'].includes(step.status)) step.status = 'cancelled';
    this.save(job);
  }

  hasActive(projectId, exceptId) {
    return Boolean(
      this.store.db
        .prepare(
          "SELECT id FROM screenplay_auto_jobs WHERE project_id=? AND id<>? AND status IN ('queued','running','pausing') LIMIT 1"
        )
        .get(projectId, exceptId || '')
    );
  }

  get(projectId, jobId) {
    const row = this.store.db
      .prepare('SELECT json FROM screenplay_auto_jobs WHERE project_id=? AND id=?')
      .get(S.id(projectId), S.id(jobId));
    if (!row) S.fail('screenplay_auto_missing', '当前作品没有这项下沉剧任务');
    return JSON.parse(row.json);
  }

  comic(projectId) {
    const p = this.store._get(projectId);
    if (!isComic(p)) S.fail('screenplay_auto_type', '请从下沉剧作品开始全自动制作');
    return p;
  }

  child(job, step) {
    if (!step?.request) return null;
    const row = this.store.db
      .prepare('SELECT json FROM screenplay_guide_jobs WHERE project_id=? AND request_id=?')
      .get(job.projectId, step.request.requestId);
    if (!row) return null;
    const guideJob = JSON.parse(row.json);
    return guideJob.ownerAutoId === job.id &&
      guideJob.requestHash === fingerprint(step.request) &&
      (!step.guideJobId || guideJob.id === step.guideJobId)
      ? guideJob
      : null;
  }

  hasUncertainText(child) {
    const text = child?.steps.text;
    if (!text?.runId || text.adopted) return false;
    if (['PROVIDER_NETWORK', 'PROVIDER_TIMEOUT'].includes(child.error?.code)) return true;
    const row = this.store.db
      .prepare(
        "SELECT json_extract(json, '$.textReceiptPending') AS pending FROM screenplay_runs WHERE project_id=? AND id=?"
      )
      .get(child.projectId, text.runId);
    return Boolean(row?.pending);
  }

  public(job, projectName, live = true) {
    const currentChild = live ? this.child(job, job.steps[job.index]) : null;
    const steps = job.steps.map((s, index) => {
      const child = index === job.index ? currentChild : null;
      return {
        stage: s.stage,
        episodeId: s.episodeId,
        episodeTitle: s.episodeTitle || '',
        status: s.status,
        guideJobId: s.guideJobId || child?.id || null,
        progress: child?.progress || s.progress || null,
        result: s.result || null
      };
    });
    return {
      id: job.id,
      projectId: job.projectId,
      projectName,
      status: job.status,
      scriptOnly: job.scriptOnly === true,
      episodeIds: job.episodeIds,
      current: steps[job.index] || null,
      canvasApprovals: this.canvasApprovals(job, currentChild),
      steps,
      // Skipped steps reused already saved results; the UI shows them separately
      // from steps this run actually generated.
      reusedSteps: steps.filter((step) => step.status === 'skipped').length,
      canPause: ['queued', 'running'].includes(job.status),
      canCancel: ACTIVE.has(job.status),
      canResume:
        RESUMABLE.has(job.status) &&
        job.error?.code !== 'screenplay_auto_source_changed' &&
        !this.hasUncertainText(this.child(job, job.steps[job.index])),
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt
    };
  }

  canvasApprovals(job, child) {
    const batchId = child?.progress?.batchId;
    const video = this.service.video;
    if (!ACTIVE.has(job.status) || child?.status !== 'running' || child.stage !== 'video' ||
        !batchId || !video || !child.steps.video?.batches.some((batch) => batch.batchId === batchId))
      return [];
    let batch;
    try {
      batch = video.public(video.load({ projectId: job.projectId, batchId }));
    } catch (error) {
      if (error.code === 'screenplay_video_not_found') return [];
      throw error;
    }
    if (batch.status === 'cancelled') return [];
    const shots = new Map(this.store._get(job.projectId).shots.map((shot) => [shot.id, shot.title]));
    return batch.tasks.flatMap((task) => {
      const quote = task.canvasQuote;
      if (task.status !== 'awaiting_credit_approval' || task.canRetryPersistence ||
          !Number.isSafeInteger(quote?.value) || quote.draftVersion == null)
        return [];
      return [{
        batchId,
        shotId: task.shotId,
        shotTitle: shots.get(task.shotId) || '镜头',
        canvasQuote: { value: quote.value, draftVersion: quote.draftVersion }
      }];
    });
  }

  list(projectId) {
    if (projectId !== undefined) S.id(projectId);
    const records = this.store.db
      .prepare(
        "SELECT a.json AS job, json_extract(p.json, '$.name') AS name FROM screenplay_auto_jobs a JOIN projects p ON p.id=a.project_id WHERE json_extract(p.json, '$.deletedAt') IS NULL AND (? IS NULL OR p.id=?) ORDER BY a.rowid DESC"
      )
      .all(projectId || null, projectId || null);
    return { jobs: records.map(({ job, name }) => this.public(JSON.parse(job), name)) };
  }

  step(stage, episode) {
    return {
      stage,
      episodeId: episode?.id || null,
      episodeTitle: episode?.title || '',
      status: 'queued'
    };
  }

  start(args) {
    const p = this.comic(S.id(args.projectId));
    const requestId = S.id(args.requestId);
    const requestHash = fingerprint(args);
    const old = this.store.db
      .prepare('SELECT json FROM screenplay_auto_jobs WHERE project_id=? AND request_id=?')
      .get(p.id, requestId);
    if (old) {
      const job = JSON.parse(old.json);
      if (job.requestHash !== requestHash)
        S.fail('idempotency_conflict', '该制作编号已用于其他参数');
      return this.public(job, p.name);
    }
    this.store._expected(p, args.expectedRevision);
    if (this.service.hasActive(p.id)) S.fail('screenplay_busy', '当前作品已有运行中的制作任务');
    const data = this.service._data(p);
    S.assertSynced(p, data);
    if (args.scriptOnly !== undefined && typeof args.scriptOnly !== 'boolean')
      S.fail('invalid_script_only', '仅整理分集剧本必须明确选择。');
    const scriptOnly = args.scriptOnly === true;
    // A pasted full script without episode headings becomes one derived "剧本全文".
    // It can still be reorganized, but only while it is exactly that untouched single
    // legacy episode; the adoption step verifies the episode again before replacing it.
    const legacyFullText =
      data.episodes.length === 1 &&
      data.episodes[0].id === 'legacy-script' &&
      data.episodes[0].title === '剧本全文' &&
      data.episodes[0].content === (p.documents.script || '') &&
      !data.episodes[0].summary.trim() &&
      !data.episodes[0].plan.trim();
    const reorganizeLegacy = scriptOnly && legacyFullText;
    if (scriptOnly && data.episodes.length && !reorganizeLegacy)
      S.fail('invalid_selection', '这个作品已有分集，请到分集剧本查看或选择要制作的集。');
    // An empty select value means "not chosen"; only a non-empty value is validated.
    const target =
      args.episodeTarget === undefined || args.episodeTarget === ''
        ? undefined
        : args.episodeTarget;
    const episodeTarget = target === undefined ? undefined : EPISODE_TARGETS.get(target);
    if (target !== undefined && !episodeTarget)
      S.fail('invalid_episode_target', '分集时长只能选择约 1 至 2 分钟或约 2 至 3 分钟。');
    if (target !== undefined && data.episodes.length && !reorganizeLegacy)
      S.fail('episode_target_not_applicable', '分集时长只适用于尚未分集的原文。');
    if (reorganizeLegacy && args.episodeIds !== undefined)
      S.fail('invalid_selection', '整理整本剧本不需要选择分集。');
    const ids = scriptOnly
      ? []
      : args.episodeIds === undefined
        ? data.episodes.slice(0, 1).map((ep) => ep.id)
        : S.list(args.episodeIds, '所选分集', 2000).map(S.id);
    if (
      new Set(ids).size !== ids.length ||
      ids.some((id) => !data.episodes.some((ep) => ep.id === id))
    )
      S.fail('invalid_selection', '请重新选择有效且不重复的分集');
    const episodes = data.episodes.filter((ep) => ids.includes(ep.id));
    if (!episodes.length && data.episodes.length && !reorganizeLegacy)
      S.fail('invalid_selection', '请选择至少一集');
    if (episodes.some((ep) => !ep.content.trim()))
      S.fail('screenplay_auto_script_missing', '所选分集还有空白剧本，请先补齐正文');
    if (
      !episodes.length &&
      !reorganizeLegacy &&
      !(p.sourceInput?.content || p.documents.novel || p.documents.article)?.trim()
    )
      S.fail('screenplay_auto_script_missing', '请先保存故事来源或分集剧本');
    const videoSettings = args.options?.video;
    const options =
      videoSettings?.options === undefined ? {} : S.copy(S.object(videoSettings.options));
    const steps = episodes.length
      ? episodes.flatMap((ep) => STAGES.map((stage) => this.step(stage, ep)))
      : [this.step('script', null)];
    const job = {
      id: randomUUID(),
      projectId: p.id,
      requestId,
      requestHash,
      scriptOnly,
      ...(reorganizeLegacy ? { replaceLegacyEpisodeId: 'legacy-script' } : {}),
      ...(episodeTarget ? { episodeTarget } : {}),
      episodeIds: episodes.map((ep) => ep.id),
      status: 'queued',
      steps,
      index: 0,
      expectedHash: this.guide.fingerprint(p),
      error: null,
      video: {
        mode: videoSettings?.mode || 'image-to-video',
        options: { audio: true, ...options, aspectRatio: data.settings.ratio }
      },
      createdAt: now()
    };
    if (!['image-to-video', 'text-to-video'].includes(job.video.mode))
      S.fail('invalid_screenplay', '自动制作支持图生视频或文生视频。');
    job.providers = scriptOnly
      ? { script: this.service.resolveTextProvider(undefined, 'adapt').id }
      : this.preflight(p, data, episodes, job.video);
    this.save(job);
    this.launch(job, false);
    return this.public(job, p.name);
  }

  preflight(p, data, episodes, video) {
    const generation = this.guide.generation;
    if (!generation || !this.service.video)
      S.fail('screenplay_guide_media_unavailable', '图片与视频服务尚未初始化');
    const ready = episodes.map(
      (ep) => this.guide.view({ projectId: p.id, episodeId: ep.id }).stages
    );
    const willPrepareScript = episodes.length === 0;
    const willUseImages =
      willPrepareScript || ready.some((stage) => !stage.assets.ready || !stage.shots.ready);
    const episodeShots = episodes.map((ep) =>
      p.shots.filter((shot) => data.shotMeta[shot.id]?.episodeId === ep.id)
    );
    const willUseText =
      willPrepareScript ||
      ready.some((stage) => !stage.assets.ready) ||
      episodeShots.some((shots) => !shots.length);
    const willUseVideo =
      willUseImages || episodeShots.some((shots) => shots.some((shot) => !shot.videoAssetId));
    let videoProvider;
    if (willUseVideo) {
      videoProvider = generation.taskProvider(undefined, 'video');
      const capabilities = generation.videoCapabilities?.(videoProvider);
      if (capabilities && !capabilities.ratios.includes(video.options.aspectRatio))
        video.options.aspectRatio = capabilities.ratios[0];
      // Check the mode and options before any paid text or image stage. Real
      // reference files are checked by the existing generation engine later.
      if (cliChannels.isCliProtocol(videoProvider.protocol)) {
        const cliId = String(videoProvider.cliChannelId || videoProvider.vendorId || '')
          .replace(/^cli-/, '')
          .replace(/-(image|video)$/, '');
        const channel = channelById(cliId);
        const supportedModes =
          Array.isArray(videoProvider.modes) && videoProvider.modes.length
            ? videoProvider.modes
            : channel?.modes?.video || [];
        if (supportedModes.length && !supportedModes.includes(video.mode)) {
          S.fail(
            'screenplay_auto_video_mode',
            '「软件设置」中的默认视频连接与本次生成方式不匹配，请先从全局设置选择支持该方式的连接。'
          );
        }
      } else {
        try {
          validateVideoTask(videoProvider, {
            mode: video.mode,
            prompt: '',
            references: video.mode === 'image-to-video' ? [{ role: 'first_frame' }] : [],
            options: {
              ...VIDEO_PROVIDERS.find((item) => item.id === videoProvider.vendorId)?.defaultOptions,
              ...capabilities?.defaults,
              ...video.options
            }
          });
        } catch (error) {
          if (error.code === 'VIDEO_MODEL_MODE')
            S.fail(
              'screenplay_auto_video_mode',
              '「软件设置」中的默认视频连接与本次生成方式不匹配，请先从全局设置选择支持该方式的连接。'
            );
          throw error;
        }
      }
    }
    return {
      ...(willPrepareScript
        ? { script: this.service.resolveTextProvider(undefined, 'adapt').id }
        : {}),
      ...(willUseText ? { text: this.service.resolveTextProvider(undefined, 'assets').id } : {}),
      ...(willUseImages ? { image: generation.taskProvider(undefined, 'image').id } : {}),
      ...(videoProvider ? { video: videoProvider.id } : {})
    };
  }

  pause(args) {
    const p = this.comic(S.id(args.projectId));
    const job = this.get(p.id, args.jobId);
    if (['queued', 'running'].includes(job.status)) {
      job.status = 'pausing';
      this.save(job);
    }
    return this.public(job, p.name);
  }

  // Stop the whole automatic job and abort only its current child stage. Completed
  // steps and already submitted child requests keep their own state and are never
  // resubmitted: a cancelled job is not resumable and a repeated requestId replays
  // the cancelled receipt instead of launching a new run.
  cancel(args) {
    const p = this.comic(S.id(args.projectId));
    const job = this.get(p.id, args.jobId);
    if (ACTIVE.has(job.status)) {
      const step = job.steps?.[job.index];
      const child = this.child(job, step);
      this.markCancelled(job);
      if (child && this.guide.workers.has(child.id))
        this.guide.workers.get(child.id).controller.abort();
    }
    return this.public(job, p.name);
  }

  resume(args) {
    const p = this.comic(S.id(args.projectId));
    const job = this.get(p.id, args.jobId);
    if (
      !RESUMABLE.has(job.status) ||
      job.error?.code === 'screenplay_auto_source_changed' ||
      this.workers.has(job.id)
    )
      S.fail('screenplay_auto_resume_state', '此制作任务当前无需继续');
    const child = this.child(job, job.steps[job.index]);
    if (this.hasUncertainText(child)) textReceipt.uncertain();
    const guideJobId = child?.id;
    if (this.service.hasActive(p.id, guideJobId))
      S.fail('screenplay_busy', '当前作品已有运行中的制作任务');
    job.status = 'queued';
    job.error = null;
    this.save(job);
    this.launch(job, true);
    return this.public(job, p.name);
  }

  launch(job, resume) {
    const worker = Promise.resolve()
      .then(() => this.perform(job, resume))
      .finally(() => this.workers.delete(job.id));
    this.workers.set(job.id, worker);
  }

  async perform(job, resume) {
    try {
      while (job.index < job.steps.length) {
        const state = this.get(job.projectId, job.id);
        if (state.status === 'cancelled') {
          this.markCancelled(job, state);
          return;
        }
        if (this.closed || state.status === 'pausing') {
          job.status = this.closed ? 'interrupted' : 'paused';
          job.error = this.closed ? interrupted : null;
          this.save(job);
          return;
        }
        job.status = 'running';
        this.save(job);
        const step = job.steps[job.index];
        await this.runStage(job, step, resume);
        job.index++;
        resume = false;
        const latest = this.get(job.projectId, job.id);
        // A cancel may arrive while the child owned the active stage. Child abort
        // usually rejects runStage, but a stage that completed at the same moment
        // must still leave the job cancelled instead of completed.
        if (latest.status === 'cancelled') {
          this.markCancelled(job, latest);
          return;
        }
        // Preserve a pause request received while the child owned the active stage.
        if (latest.status === 'pausing') job.status = 'pausing';
        this.save(job);
      }
      if (this.get(job.projectId, job.id).status === 'cancelled') {
        this.markCancelled(job);
        return;
      }
      job.status = 'complete';
      job.error = null;
      this.save(job);
    } catch (error) {
      let state = null;
      try {
        state = this.get(job.projectId, job.id);
      } catch {}
      if (state?.status === 'cancelled') {
        this.markCancelled(job, state);
        return;
      }
      if (job.steps[job.index]) job.steps[job.index].status = 'failed';
      job.status = this.closed ? 'interrupted' : 'failed';
      job.error = this.closed
        ? interrupted
        : {
            code: error.code || 'screenplay_auto_failed',
            message:
              this.service.assistant?.redact?.(error.message) || error.message || '本阶段未完成'
          };
      this.save(job);
    }
  }

  async runStage(job, step, resume) {
    const p = this.comic(job.projectId);
    const data = this.service._data(p);
    let child = this.child(job, step);
    if (step.guideJobId && !child)
      S.fail(
        'screenplay_auto_guide_receipt_mismatch',
        '此阶段的引导回执与原制作请求不一致。请在分集剧本工作台核对原任务。'
      );
    const hash = this.guide.fingerprint(p);
    if ((child?.expectedHash || job.expectedHash) !== hash)
      S.fail(
        'screenplay_auto_source_changed',
        '剧本、已采用引用或镜头已变化。请查看已保留的产物，再发起新制作。'
      );
    const ep = data.episodes.find((entry) => entry.id === step.episodeId);
    if (step.episodeId && !ep)
      S.fail('screenplay_auto_source_changed', '所选分集已变更，请重新选择。');
    if (!child && this.useExisting(p, data, step, ep)) {
      // Reused results are not regenerated and must stay distinguishable from
      // stages that this run actually completed.
      step.status = 'skipped';
      job.expectedHash = hash;
      return;
    }
    // Record the exact arguments before the child can submit any request.
    if (!step.request) {
      const providers = job.providers || {};
      const textProviderId = step.stage === 'script' ? providers.script : providers.text;
      step.request = {
        projectId: p.id,
        expectedRevision: p.revision,
        stage: step.stage,
        requestId: job.id + '.' + job.index,
        ...(step.episodeId ? { episodeId: step.episodeId } : {}),
        ...(textProviderId ? { textProviderId } : {}),
        ...(providers.image ? { imageProviderId: providers.image } : {}),
        ...(providers.video ? { videoProviderId: providers.video } : {}),
        ...(step.stage === 'script' && (job.episodeTarget || job.replaceLegacyEpisodeId)
          ? {
              options: {
                ...(job.episodeTarget
                  ? {
                      scriptInstruction: `${job.episodeTarget}保留完整对白、动作和自然的集末落点。`
                    }
                  : {}),
                ...(job.replaceLegacyEpisodeId
                  ? { replaceEpisodeId: job.replaceLegacyEpisodeId }
                  : {})
              }
            }
          : {}),
        ...(step.stage === 'video' ? { options: { video: job.video } } : {})
      };
    }
    step.status = 'running';
    this.save(job);
    if (!child) child = this.guide.start(step.request, { autoId: job.id });
    // An already completed guide may be reused as a result. Its request was
    // never created by this run and must not be linked as a resumable child.
    if (this.child(job, step)?.id === child.id) step.guideJobId = child.id;
    this.save(job);
    if (resume && ['failed', 'interrupted'].includes(child.status)) {
      this.guide.resume(
        { projectId: p.id, jobId: child.id, expectedRevision: p.revision },
        { autoId: job.id }
      );
    }
    await this.guide.workers.get(child.id)?.promise;
    const result = this.guide.load(p.id, child.id);
    step.progress = result.progress;
    if (result.status !== 'complete' && this.hasUncertainText(result)) textReceipt.uncertain();
    if (result.status !== 'complete')
      S.fail(
        result.error?.code || 'screenplay_auto_stage_incomplete',
        result.error?.message || '本阶段仍有任务待处理。'
      );
    const current = this.comic(p.id);
    if (this.guide.fingerprint(current) !== result.expectedHash)
      S.fail(
        'screenplay_auto_source_changed',
        '完成的阶段已保存，当前作品另有修改。请核对后再制作。'
      );
    if (!step.episodeId) {
      const episodes = this.service._data(current).episodes.filter((entry) => entry.content.trim());
      const created = episodes.find((entry) => entry.id === result.episodeId);
      if (!created?.content.trim())
        S.fail('screenplay_auto_script_missing', '未找到改编后可制作的分集。');
      if (job.scriptOnly) {
        job.episodeIds = episodes.map(({ id }) => id);
      } else {
        step.episodeId = created.id;
        step.episodeTitle = created.title;
        job.episodeIds = [created.id];
        job.steps.push(...STAGES.slice(1).map((stage) => this.step(stage, created)));
      }
    }
    step.status = 'complete';
    step.result = result.result || null;
    job.expectedHash = result.expectedHash;
  }

  useExisting(p, data, step, ep) {
    if (step.stage === 'script') return Boolean(ep?.content.trim());
    const previous = this.guide
      .jobs(p.id)
      .find((job) => job.episodeId === ep.id && job.stage === 'shots' && job.status === 'complete');
    const shots = p.shots.filter((shot) => data.shotMeta[shot.id]?.episodeId === ep.id);
    const priorShotIds = new Set(previous?.steps.images?.map((entry) => entry.id) || []);
    if (
      shots.some((shot) => priorShotIds.has(shot.id)) &&
      previous?.episodeHash &&
      previous.episodeHash !== S.hash(ep.content)
    )
      S.fail(
        'screenplay_auto_source_changed',
        '本集剧本已变更。请在分镜工作台处理旧镜头，再发起新制作。'
      );
    if (step.stage === 'video') {
      if (!shots.length || shots.some((shot) => !shot.videoAssetId)) return false;
      const assembly = this.service.video.assembly;
      const sourceHash = fingerprint(assembly.source(p, ep.id));
      const row = this.store.db
        .prepare(
          "SELECT json FROM screenplay_video_assemblies WHERE project_id=? AND status='complete' AND json_extract(json,'$.sourceHash')=? ORDER BY rowid DESC LIMIT 1"
        )
        .get(p.id, sourceHash);
      if (!row) return false;
      const saved = assembly.public(JSON.parse(row.json));
      if (!p.assets.some((asset) => asset.id === saved.assetId && asset.type === 'video'))
        return false;
      this.store.resolveAsset(p.id, saved.assetId);
      step.result = {
        assetId: saved.assetId,
        assemblyId: saved.id,
        outputPath: saved.outputPath,
        manifestPath: saved.manifestPath
      };
      return true;
    }
    return this.guide.view({ projectId: p.id, episodeId: ep.id }).stages[step.stage].ready;
  }

  dispatch(command, args) {
    if (command === 'screenplay.auto.list') return this.list(args.projectId);
    if (this.closed) S.fail('screenplay_closed', '制作服务正在关闭');
    if (command === 'screenplay.auto.start') return this.start(args);
    if (command === 'screenplay.auto.pause') return this.pause(args);
    if (command === 'screenplay.auto.resume') return this.resume(args);
    if (command === 'screenplay.auto.cancel') return this.cancel(args);
    S.fail('unknown_command', '未知下沉剧制作命令');
  }

  async idle() {
    while (this.workers.size) await Promise.all(this.workers.values());
  }
}

module.exports = { ScreenplayAuto, COMMANDS, READ_ONLY };
