'use strict';
const { setTimeout: delay } = require('node:timers/promises');
const S = require('./screenplay-schema.cjs');
function fail(code, message) {
  S.fail(code, message);
}
async function generateVideo(ctx) {
  const { job, service, generation, signal, save, check, mutate, wait } = ctx;
  const video = service.video;
  if (!video) fail('screenplay_video_unavailable', '视频服务未接通');
  check();
  let state = job.steps.video;
  if (!state) {
    const project = service.store._get(job.projectId),
      data = S.view(project);
    const shots = project.shots.filter(
      (shot) => data.shotMeta[shot.id]?.episodeId === job.episodeId
    );
    if (!shots.length) fail('screenplay_assembly_empty', '当前集没有已保存分镜，不能自动视频');
    const pending = shots.filter((shot) => !shot.videoAssetId);
    for (const shot of shots)
      if (shot.videoAssetId) {
        service.store._asset(project, shot.videoAssetId, 'video');
        service.store.resolveAsset(project.id, shot.videoAssetId);
      }
    const batches = [];
    for (let i = 0; i < pending.length; i += 100)
      batches.push({
        shotIds: pending.slice(i, i + 100).map((shot) => shot.id),
        requestId: job.id + '.video.' + batches.length
      });
    state = job.steps.video = {
      shotIds: shots.map((shot) => shot.id),
      batches,
      adopted: [],
      assemblyRequest: null
    };
    save();
  }
  const stop = (message) => fail('screenplay_guide_video_pending', message);
  for (const batch of state.batches) {
    check();
    if (!batch.request) {
      const selected = job.options?.video || {};
      batch.request = {
        projectId: job.projectId,
        expectedRevision: service.store._get(job.projectId).revision,
        shotIds: batch.shotIds,
        requestId: batch.requestId,
        providerId: job.providers.video,
        mode: selected.mode || 'image-to-video',
        ...(selected.model ? { model: selected.model } : {}),
        options: selected.options || {}
      };
      save();
    }
    if (!batch.batchId) {
      // start is idempotent against the saved request even if its return receipt
      // was lost between the independent generation and guide journals.
      const result = video.start(batch.request);
      batch.batchId = result.id;
      save();
    } else {
      const previous = await video.dispatch('screenplay.video.get', {
        projectId: job.projectId,
        batchId: batch.batchId
      });
      if (previous.tasks.some((task) => task.canRetryPersistence))
        stop('镜头任务记录尚未可靠保存，请先在任务区重试保存，再继续引导');
      if (previous.tasks.some((task) => task.status === 'submission_unknown'))
        stop('镜头提交结果不确定，请核对原渠道任务；自动流程不会重复下单');
      if (previous.tasks.some((task) => task.canResume))
        await video.dispatch('screenplay.video.resume', {
          projectId: job.projectId,
          batchId: batch.batchId
        });
    }
    let result;
    for (;;) {
      check();
      result = await video.dispatch('screenplay.video.get', {
        projectId: job.projectId,
        batchId: batch.batchId
      });
      if (result.tasks.every((task) => task.status === 'complete')) break;
      if (
        result.status === 'cancelled' ||
        result.tasks.some(
          (task) =>
            task.canRetryPersistence ||
            ['failed', 'submission_unknown', 'interrupted', 'cancelled'].includes(task.status)
        )
      ) {
        const error = result.tasks.find((task) => task.error)?.error;
        stop(
          typeof error === 'string'
            ? error
            : error?.message || '镜头视频尚未完成，原任务已保留，请处理后继续'
        );
      }
      if (result.tasks.some((task) => task.status === 'awaiting_credit_approval')) {
        const message = '请确认待生成镜头的即梦积分。确认后继续生成并合成。';
        const completed = result.tasks.filter((task) => task.status === 'complete').length;
        if (
          job.progress?.message !== message ||
          job.progress.completed !== completed ||
          job.progress.batchId !== batch.batchId
        ) {
          job.progress = {
            stage: 'video',
            batchId: batch.batchId,
            message,
            completed,
            total: state.shotIds.length
          };
          save();
        }
        await delay(1000, undefined, { signal });
        continue;
      }
      if (!result.tasks.some((task) => generation.workers.has(task.taskId)))
        stop('原视频任务仍在渠道处理中，本次等待已暂停；继续时只查询原任务');
      job.progress = {
        stage: 'video',
        message: '正在生成镜头视频',
        completed: result.tasks.filter((task) => task.status === 'complete').length,
        total: state.shotIds.length
      };
      save();
      await wait();
    }
    for (const shotId of batch.shotIds) {
      check();
      if (state.adopted.includes(shotId)) continue;
      const task = result.tasks.find((task) => task.shotId === shotId),
        assetId = task?.assetIds?.[0];
      if (!assetId) fail('screenplay_video_not_ready', '当前镜头没有已校验的视频文件');
      mutate((project) => {
        const adopted = video.adopt(
          {
            projectId: job.projectId,
            batchId: batch.batchId,
            shotId,
            assetId,
            expectedRevision: project.revision
          },
          { inTransaction: true }
        );
        state.adopted.push(shotId);
        return adopted;
      });
    }
  }
  check();
  if (!state.assemblyRequest) {
    state.assemblyRequest = {
      projectId: job.projectId,
      episodeId: job.episodeId,
      expectedRevision: service.store._get(job.projectId).revision,
      requestId: job.id + '.assembly'
    };
    save();
  }
  if (!state.assemblyId) {
    const result = video.assembly.start(state.assemblyRequest);
    state.assemblyId = result.id;
    save();
  } else {
    const previous = await video.assembly.dispatch('screenplay.video.assembly.get', {
      projectId: job.projectId,
      jobId: state.assemblyId
    });
    if (previous.canResume)
      await video.assembly.dispatch('screenplay.video.assembly.resume', {
        projectId: job.projectId,
        jobId: state.assemblyId
      });
  }
  for (;;) {
    check();
    const result = await video.assembly.dispatch('screenplay.video.assembly.get', {
      projectId: job.projectId,
      jobId: state.assemblyId
    });
    if (result.status === 'complete')
      return {
        assetId: result.assetId,
        outputPath: result.outputPath,
        manifestPath: result.manifestPath,
        assemblyId: result.id,
        batchId: state.batches[0]?.batchId || null,
        batchIds: state.batches.map((batch) => batch.batchId)
      };
    if (['failed', 'interrupted', 'cancelled'].includes(result.status))
      stop(result.error?.message || '整集合成尚未完成，请处理后继续');
    job.progress = {
      stage: 'video',
      message: result.message,
      completed: result.progress,
      total: 100
    };
    save();
    await wait();
  }
}
async function cancelVideo(ctx) {
  const state = ctx.job.steps.video;
  if (!state) return;
  const errors = [];
  for (const batch of state.batches || []) {
    if (!batch.batchId && batch.request?.requestId) {
      const row = ctx.service.store.db
        .prepare('SELECT id FROM screenplay_video_batches WHERE project_id=? AND request_id=?')
        .get(ctx.job.projectId, batch.request.requestId);
      batch.batchId = row?.id;
    }
    if (batch.batchId)
      try {
        await ctx.service.video.dispatch('screenplay.video.cancel', {
          projectId: ctx.job.projectId,
          batchId: batch.batchId
        });
      } catch (error) {
        errors.push(error);
      }
  }
  if (!state.assemblyId && state.assemblyRequest?.requestId) {
    const row = ctx.service.store.db
      .prepare('SELECT id FROM screenplay_video_assemblies WHERE project_id=? AND request_id=?')
      .get(ctx.job.projectId, state.assemblyRequest.requestId);
    state.assemblyId = row?.id;
  }
  if (state.assemblyId)
    try {
      await ctx.service.video.assembly.dispatch('screenplay.video.assembly.cancel', {
        projectId: ctx.job.projectId,
        jobId: state.assemblyId
      });
    } catch (error) {
      errors.push(error);
    }
  if (errors.length)
    throw new AggregateError(errors, '已尽力停止所有视频步骤；部分取消记录未能保存');
}
module.exports = { generateVideo, cancelVideo };
