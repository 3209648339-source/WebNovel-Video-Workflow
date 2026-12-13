'use strict';
const crypto = require('node:crypto'),
  fs = require('node:fs'),
  path = require('node:path');
const S = require('./screenplay-schema.cjs');
const io = require('./media-file-io.cjs');
const assembly = require('./screenplay-video-assembly.cjs');
const COMMANDS = [
  ...assembly.COMMANDS,
  'screenplay.video.start',
  'screenplay.video.confirmCanvas',
  'screenplay.video.get',
  'screenplay.video.list',
  'screenplay.video.resume',
  'screenplay.video.cancel',
  'screenplay.video.retryPersistence',
  'screenplay.video.adopt',
  'screenplay.video.export'
];
const READ_ONLY = ['screenplay.video.get', 'screenplay.video.list', ...assembly.READ_ONLY];
const hash = (v) => S.hash(JSON.stringify(v));
const now = () => new Date().toISOString();
class ScreenplayVideo {
  constructor({ store, generation, ffmpegPath, ffprobePath, assemblyOptions }) {
    this.store = store;
    this.generation = generation;
    this.assembly = new assembly.ScreenplayVideoAssembly({
      store,
      dataDir: path.dirname(generation.dir),
      ffmpegPath,
      ffprobePath,
      ...assemblyOptions
    });
    store.db.exec(
      'CREATE TABLE IF NOT EXISTS screenplay_video_batches(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,request_id TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(project_id,request_id))'
    );
  }
  save(b) {
    b.updatedAt = now();
    this.store.db
      .prepare(
        'INSERT INTO screenplay_video_batches VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json'
      )
      .run(b.id, b.projectId, b.requestId, JSON.stringify(b));
  }
  load(args) {
    this.store._get(S.id(args.projectId));
    const row = this.store.db
      .prepare('SELECT json FROM screenplay_video_batches WHERE id=? AND project_id=?')
      .get(S.id(args.batchId), args.projectId);
    const batch = row && JSON.parse(row.json);
    if (!batch || !this.owns(batch))
      S.fail('screenplay_video_not_found', '当前作品没有这个视频批次');
    return batch;
  }
  source(p, shotId) {
    const data = S.view(p);
    S.assertSynced(p, data);
    const shot = p.shots.find((s) => s.id === shotId);
    if (!shot) S.fail('shot_not_found', '视频镜头已不存在');
    const { videoAssetId, ...content } = shot;
    const meta = data.shotMeta[shotId] || { episodeId: '', assetIds: [] };
    const assets = data.assets.filter((a) => meta.assetIds.includes(a.id));
    return { shot: content, meta, assets, settings: data.settings, scriptHash: data.scriptHash };
  }
  task(entry, b) {
    // Recover the payment-safe generation identity even if the process stopped
    // after its task journal committed but before this batch pointer committed.
    return this.generation.tasks.items.find(
      (t) => t.projectId === b.projectId && t.requestId === entry.request.requestId
    );
  }
  owns(batch) {
    if (batch.cliOwner && batch.cliOwner !== this.generation.cliOwner()) return false;
    const profile = this.generation.providerProfile;
    if (profile?.access) {
      const { key } = profile.identity();
      if (!key || (batch.providerAccount && batch.providerAccount !== key)) return false;
    }
    const tasks = batch.entries.map((entry) => this.task(entry, batch)).filter(Boolean);
    // A pre-isolation paid batch can use an attributed task as evidence of
    // ownership. A preparation with no task provides no such evidence.
    if (
      profile?.access &&
      !batch.providerAccount &&
      !batch.cliOwner &&
      !tasks.some((task) => task.source === 'provider')
    )
      return false;
    return tasks.every((task) => this.generation.ownsCliTask(task));
  }
  public(b) {
    const tasks = b.entries.map((entry) => {
      const t = this.task(entry, b),
        p = t ? this.generation.publicTask(t) : null;
      return {
        shotId: entry.shotId,
        taskId: p?.id || null,
        status: p?.status || 'prepared',
        assetIds: p?.assetIds || [],
        message: p?.message || '已准备，尚未提交',
        error: p?.error || entry.error || null,
        canResume: Boolean(
          p?.canResume ||
            (p?.status === 'cancelled' && p.remoteId && !p.canRetryPersistence) ||
            (!p && !entry.cancelled)
        ),
        canRetryPersistence: p?.canRetryPersistence || false,
        localStateSaved: p?.localStateSaved !== false,
        ...(p?.status === 'awaiting_credit_approval' && p.canvasQuote
          ? {
              canvasQuote: { value: p.canvasQuote.value, draftVersion: p.canvasQuote.draftVersion }
            }
          : {}),
        adoptedAssetId: entry.adoptedAssetId || null
      };
    });
    return {
      id: b.id,
      batchId: b.id,
      projectId: b.projectId,
      brand: 'REIGNIX',
      workspace: '剧-资-镜-频',
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      status: b.cancelled
        ? 'cancelled'
        : tasks.every((t) => t.status === 'complete')
          ? 'complete'
          : tasks.some((t) => ['failed', 'interrupted', 'submission_unknown'].includes(t.status))
            ? 'needs_attention'
            : tasks.some((t) => t.status === 'awaiting_credit_approval')
              ? 'awaiting_credit_approval'
              : 'processing',
      tasks,
      providerId: b.providerId,
      model: b.model,
      mode: b.mode,
      sourceRevision: b.sourceRevision
    };
  }
  start(args, grant) {
    S.id(args.requestId);
    S.list(args.shotIds, '视频镜头', 100);
    if (!args.shotIds.length || new Set(args.shotIds).size !== args.shotIds.length)
      S.fail('invalid_selection', '请选择1至100个不重复镜头');
    args.shotIds.forEach(S.id);
    const requestHash = hash(args),
      existing = this.store.db
        .prepare('SELECT json FROM screenplay_video_batches WHERE project_id=? AND request_id=?')
        .get(args.projectId, args.requestId);
    if (existing) {
      const b = JSON.parse(existing.json);
      if (!this.owns(b)) S.fail('screenplay_video_not_found', '当前作品没有这个视频批次');
      if (b.requestHash !== requestHash)
        S.fail('IDEMPOTENCY_CONFLICT', '这个批次请求编号已用于不同参数');
      if (grant) return this.submit(b, grant);
      return this.public(b);
    }
    const p = this.store._get(args.projectId);
    if (p.deletedAt) S.fail('PROJECT_DELETED', '作品已在回收站');
    if (p.revision !== args.expectedRevision)
      S.fail('revision_conflict', '作品已变化，请刷新后提交视频任务');
    const referenceOverrides = args.referencesByShot || {};
    S.object(referenceOverrides);
    if (Object.keys(referenceOverrides).some((id) => !args.shotIds.includes(id)))
      S.fail('invalid_selection', '参考素材包含未选中的镜头');
    if (args.prompt !== undefined && args.shotIds.length !== 1)
      S.fail('invalid_selection', '单条补充提示词只能指定给一个镜头');
    const promptOverride = args.prompt === undefined
      ? ''
      : S.text(args.prompt, '镜头视频提示词', 20000, false).trim();
    for (const row of this.store.db
      .prepare('SELECT json FROM screenplay_video_batches WHERE project_id=?')
      .all(p.id)) {
      const old = JSON.parse(row.json);
      if (!this.owns(old)) continue;
      for (const entry of old.entries) {
        const task = this.task(entry, old);
        const resolved =
          task &&
          !task.persistenceError &&
          (task.status === 'complete' ||
            task.providerStatus === 'failed' ||
            task.submissionRejected === true ||
            (['failed', 'cancelled', 'interrupted'].includes(task.status) &&
              task.submissionAttempts === 0 &&
              !task.remoteId));
        if (args.shotIds.includes(entry.shotId) && !resolved && !(old.cancelled && !task))
          S.fail(
            'screenplay_video_busy',
            '选中镜头已有未结束或提交不确定的视频任务，请先查看原任务，未重复下单'
          );
      }
    }
    const batchId = crypto.randomUUID(),
      mode = args.mode || 'image-to-video',
      data = S.view(p);
    const profile = this.generation.providerProfile;
    const providerAccount = profile?.access ? profile.assertActive().key : '';
    const provider = this.generation.taskProvider(args.providerId, 'video', args.model);
    const capability = this.generation.videoCapabilities?.(provider);
    const ratios = capability?.ratios;
    const multimodal = mode === 'multimodal-to-video';
    if (multimodal && !capability?.multimodal)
      S.fail('UNSUPPORTED_GENERATION_MODE', '所选型号不支持全能参考');
    const aspectRatio =
      ratios && !ratios.includes(data.settings.ratio) ? ratios[0] : data.settings.ratio;
    const entries = args.shotIds.map((shotId) => {
      const source = this.source(p, shotId),
        shot = source.shot;
      let references = [];
      if (mode === 'image-to-video')
        references = shot.imageAssetId ? [{ assetId: shot.imageAssetId, role: 'first_frame' }] : [];
      if (mode === 'first-last-frame')
        references = (shot.references || [])
          .filter((r) => ['first_frame', 'last_frame'].includes(r.role))
          .sort((a, b) => (a.role === b.role ? 0 : a.role === 'first_frame' ? -1 : 1));
      if (multimodal && !Object.hasOwn(referenceOverrides, shotId)) {
        const ids = [
          shot.imageAssetId,
          ...(shot.references || []).map((ref) => ref.assetId),
          ...source.assets.map((asset) => asset.imageAssetId)
        ].filter(Boolean);
        references = [...new Set(ids)].map((assetId) => ({ assetId, role: 'reference' }));
      }
      if (Object.hasOwn(referenceOverrides, shotId)) {
        references = S.list(
          referenceOverrides[shotId],
          '视频参考素材',
          multimodal ? capability.multimodal.max : 2
        ).map((ref) => {
          S.object(ref);
          if (Object.keys(ref).some((key) => !['assetId', 'role'].includes(key)))
            S.fail('invalid_selection', '视频参考只接受本作品素材标识与明确用途');
          return { assetId: S.id(ref.assetId), role: ref.role };
        });
      }
      const prompt =
        promptOverride || source.meta.videoPrompt?.trim() ||
        [
          shot.prompt || shot.script,
          shot.scale ? '景别：' + shot.scale : '',
          shot.movement ? '运镜：' + shot.movement : '',
          data.settings.style ? '画面风格：' + data.settings.style : ''
        ]
          .filter(Boolean)
          .join('\n');
      const request = {
        projectId: p.id,
        kind: 'video',
        source: 'provider',
        providerId: args.providerId,
        model: args.model,
        mode,
        prompt,
        references,
        options: {
          aspectRatio,
          duration: Math.round(shot.duration),
          ...args.options
        },
        requestId: batchId + ':' + shotId
      };
      // Validate the whole batch before any paid task can be enqueued.
      const normalized = this.generation.normalizeScreenplayVideo(request);
      request.providerId = normalized.providerId;
      request.model = normalized.model;
      return {
        shotId,
        sourceHash: hash(source),
        initialVideoAssetId: p.shots.find((s) => s.id === shotId).videoAssetId || '',
        request
      };
    });
    const b = {
      id: batchId,
      projectId: p.id,
      requestId: args.requestId,
      requestHash,
      sourceRevision: p.revision,
      providerId: provider.id,
      model: provider.model,
      ...(grant ? { delegatedVideoPrincipal: grant.principal } : {}),
      ...(provider.cliOwner ? { cliOwner: provider.cliOwner } : {}),
      ...(providerAccount ? { providerAccount } : {}),
      mode,
      entries,
      createdAt: now()
    };
    this.save(b);
    return this.submit(b, grant);
  }
  submit(b, grant) {
    if (!this.owns(b)) S.fail('screenplay_video_not_found', '当前作品没有这个视频批次');
    if (b.cancelled) S.fail('screenplay_video_cancelled', '已取消批次不会再次提交');
    if (grant && b.delegatedVideoPrincipal !== grant.principal)
      S.fail('IDEMPOTENCY_CONFLICT', '这个批次请求已经属于另一个执行来源。');
    for (const entry of b.entries) {
      if (entry.cancelled) continue;
      const existing = this.task(entry, b);
      const entryGrant = grant && {
        ...grant,
        assertCurrent: (state) => {
          grant.assertCurrent(state);
          const current = this.store._get(b.projectId);
          if (current.deletedAt) S.fail('PROJECT_DELETED', '作品已在回收站，未提交镜头视频');
          if (hash(this.source(current, entry.shotId)) !== entry.sourceHash)
            S.fail('screenplay_video_source_changed', '镜头或剧本来源已改变，未提交旧来源视频');
        }
      };
      if (existing) {
        if (entryGrant && existing.status === 'interrupted' && !existing.remoteId)
          this.generation.bindDelegatedVideo(existing, entryGrant);
        continue;
      }
      if (b.delegatedVideoPrincipal && !grant)
        S.fail('VIDEO_DELEGATION_EXPIRED', '请由原助手继续尚未提交的镜头。');
      if (hash(this.source(this.store._get(b.projectId), entry.shotId)) !== entry.sourceHash)
        S.fail('screenplay_video_source_changed', '镜头或剧本来源已改变，未提交旧来源视频');
      try {
        const t = this.generation.startScreenplayVideo(entry.request, entryGrant);
        entry.taskId = t.id;
        delete entry.error;
        this.save(b);
      } catch (e) {
        entry.error = this.generation.safeError(e);
        this.save(b);
        throw e;
      }
    }
    return this.public(b);
  }
  adopt(args, { inTransaction = false } = {}) {
    const b = this.load(args);
    const entry = b.entries.find((e) => e.shotId === args.shotId),
      t = entry && this.task(entry, b);
    if (!t || t.status !== 'complete' || !t.assetIds.includes(args.assetId))
      S.fail('screenplay_video_not_ready', '只能采用本镜头已完成并保存的真实视频');
    const apply = (p) => {
      if (hash(this.source(p, args.shotId)) !== entry.sourceHash)
        S.fail(
          'screenplay_video_source_changed',
          '镜头或剧本来源已变化，视频已保留在素材库，未覆盖当前镜头'
        );
      const shot = p.shots.find((s) => s.id === args.shotId);
      if (
        (shot.videoAssetId || '') !== entry.initialVideoAssetId &&
        shot.videoAssetId !== args.assetId
      )
        S.fail('screenplay_video_source_changed', '镜头视频已手动更换，未覆盖');
      this.store._asset(p, args.assetId, 'video');
      this.store.resolveAsset(p.id, args.assetId);
      shot.videoAssetId = args.assetId;
    };
    let project;
    if (inTransaction) {
      project = this.store._get(args.projectId);
      this.store._expected(project, args.expectedRevision);
      apply(project);
      this.store._invalidate(project, 'storyboard');
      project = this.store._commit(project, '采用REIGNIX剧-资-镜-频视频');
    } else project = this.store._mutate(args, '采用REIGNIX剧-资-镜-频视频', apply, 'storyboard');
    entry.adoptedAssetId = args.assetId;
    this.save(b);
    return { project, batch: this.public(b) };
  }
  async dispatch(command, args, grant) {
    if (assembly.COMMANDS.includes(command)) return this.assembly.dispatch(command, args);
    S.id(args.projectId);
    if (command === 'screenplay.video.start') return this.start(args, grant);
    if (command === 'screenplay.video.list') {
      this.store._get(args.projectId);
      const profile = this.generation.providerProfile;
      const providerAccount = profile?.access ? profile.identity().key : '';
      const batches = [];
      if (profile?.access && !providerAccount) return { batches };
      const rows = this.store.db
        .prepare(
          `SELECT json FROM screenplay_video_batches WHERE project_id=?
          AND COALESCE(json_extract(json, '$.cliOwner'), '') IN ('', ?)
          AND (? = 0 OR COALESCE(json_extract(json, '$.providerAccount'), '') IN ('', ?))
          ORDER BY rowid DESC`
        )
        .iterate(
          args.projectId,
          this.generation.cliOwner(),
          Number(Boolean(profile?.access)),
          providerAccount
        );
      for (const row of rows) {
        const batch = JSON.parse(row.json);
        if (this.owns(batch)) batches.push(this.public(batch));
        if (batches.length === 200) break;
      }
      return { batches };
    }
    const b = this.load(args);
    if (command === 'screenplay.video.confirmCanvas') {
      const entry = b.entries.find((item) => item.shotId === S.id(args.shotId));
      const task = entry && this.task(entry, b);
      if (!task || !this.generation.ownsCliTask(task))
        S.fail('screenplay_video_not_found', '当前作品没有这个镜头视频任务');
      if (b.cancelled || entry.cancelled)
        S.fail('screenplay_video_cancelled', '已取消批次不会再次提交');
      const project = this.store._get(b.projectId);
      if (project.deletedAt) S.fail('PROJECT_DELETED', '作品已在回收站');
      if (hash(this.source(project, entry.shotId)) !== entry.sourceHash)
        S.fail('screenplay_video_source_changed', '镜头或剧本来源已改变，请按最新内容重新查询报价');
      await this.generation.confirmCanvas(task, args.canvasQuote);
      return this.public(b);
    }
    if (command === 'screenplay.video.retryPersistence') {
      if (Object.keys(args).some((key) => !['projectId', 'batchId'].includes(key)))
        S.fail('GENERATION_PERSISTENCE_REQUEST', '仅保存视频任务记录不能混入查询或其他操作');
      for (const entry of b.entries) {
        const t = this.task(entry, b);
        if (t?.persistenceError) this.generation.retryTaskPersistence(t);
      }
      return this.public(b);
    }
    if (command === 'screenplay.video.get' || command === 'screenplay.video.resume') {
      const recoverCancelled = b.cancelled && command === 'screenplay.video.resume';
      if (recoverCancelled) {
        if (
          !b.entries.some((entry) => {
            const task = this.task(entry, b);
            return (
              task?.remoteId &&
              ['cancelled', 'processing', 'failed', 'interrupted'].includes(task.status)
            );
          })
        )
          S.fail('screenplay_video_cancelled', '没有可查询的原渠道任务，已取消批次不会重新下单');
        // Unsubmitted cancelled entries stay cancelled; only receipt-bearing
        // tasks may resume with GET after a user explicitly chooses recovery.
        b.cancelled = false;
        this.save(b);
      }
      if (command === 'screenplay.video.resume' && !recoverCancelled) this.submit(b);
      if (args.refresh || command === 'screenplay.video.resume')
        for (const entry of b.entries) {
          const t = this.task(entry, b);
          if (t)
            await this.generation.dispatch('generation.get', {
              id: t.id,
              projectId: b.projectId,
              refresh: true,
              ...(recoverCancelled ? { resumeCancelled: true } : {})
            });
        }
      return this.public(b);
    }
    if (command === 'screenplay.video.cancel') {
      b.cancelled = true;
      for (const entry of b.entries) entry.cancelled = true;
      const stopped = this.generation.stopTasks(
        b.entries.map((e) => this.task(e, b)).filter(Boolean)
      );
      try {
        this.save(b);
      } finally {
        this.generation.saveStoppedTasks(stopped);
      }
      return this.public(b);
    }
    if (command === 'screenplay.video.adopt') return this.adopt(args);
    if (command === 'screenplay.video.export') {
      const ids = args.shotIds || b.entries.map((e) => e.shotId);
      S.list(ids, '导出镜头', 100);
      ids.forEach(S.id);
      if (!ids.length || new Set(ids).size !== ids.length)
        S.fail('invalid_selection', '请选择不重复的镜头');
      const p = this.store._get(b.projectId),
        files = ids.map((shotId) => {
          const e = b.entries.find((e) => e.shotId === shotId),
            t = e && this.task(e, b),
            assetId = e?.adoptedAssetId || t?.assetIds?.[0],
            asset = p.assets.find((a) => a.id === assetId);
          if (
            !t ||
            t.status !== 'complete' ||
            !asset ||
            asset.type !== 'video' ||
            !t.assetIds.includes(asset.id)
          )
            S.fail('screenplay_video_not_ready', '选中镜头仍无可导出的完整视频');
          return { shotId, asset, source: this.store.resolveAsset(p.id, asset.id) };
        });
      const root = path.resolve(this.generation.dir, '..', 'exports', 'screenplay-video'),
        dir = path.join(root, crypto.randomUUID());
      await fs.promises.mkdir(dir, { recursive: true });
      try {
        const output = [];
        for (const [i, f] of files.entries()) {
          const name = `REIGNIX-${String(i + 1).padStart(3, '0')}-${f.shotId}.mp4`,
            destination = path.join(dir, name);
          const info = await io.scan(f.source, { destination, maxBytes: 512 * 1024 * 1024 });
          if (info.sha256 !== f.asset.sha256) S.fail('asset_integrity', '视频与已登记内容不一致');
          output.push({ shotId: f.shotId, assetId: f.asset.id, file: name, sha256: info.sha256 });
        }
        const manifest = {
          schema: 'reignix.screenplay-video-export.v1',
          brand: 'REIGNIX',
          workspace: '剧-资-镜-频',
          batchId: b.id,
          projectId: b.projectId,
          exportedAt: now(),
          files: output
        };
        await fs.promises.writeFile(
          path.join(dir, 'REIGNIX-manifest.json'),
          JSON.stringify(manifest, null, 2),
          'utf8'
        );
        return {
          directory: dir,
          manifestPath: path.join(dir, 'REIGNIX-manifest.json'),
          files: output.map((f) => ({ ...f, path: path.join(dir, f.file) }))
        };
      } catch (e) {
        if (path.dirname(dir) === root) await fs.promises.rm(dir, { recursive: true, force: true });
        throw e;
      }
    }
    S.fail('unknown_command', '未知视频命令');
  }
}
module.exports = { ScreenplayVideo, COMMANDS, READ_ONLY };
