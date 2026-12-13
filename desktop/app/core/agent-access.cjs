'use strict';

const crypto = require('node:crypto');
const { LOCAL_READ_COMMANDS, requiresIdempotencyKey } = require('./http-command-policy.cjs');

const AGENT_ACCESS_COMMANDS = Object.freeze([
  'agent.access.status',
  'agent.access.create',
  'agent.access.update',
  'agent.access.rotate',
  'agent.access.revoke',
  'agent.access.settings'
]);
const DEFAULT_LIMITS = Object.freeze({ minute: 60, day: 3000, ai: 200, image: 120, video: 30 });
const DELEGATED_VIDEO_COMMANDS = new Set([
  'generation.video.models',
  'generation.video.execute',
  'screenplay.video.start',
  'screenplay.video.resume'
]);
const reads = new Set(LOCAL_READ_COMMANDS);
const projectCommands = new Set([
  'project.get',
  'project.context',
  'project.workflow',
  'project.history',
  'project.save',
  'project.setup',
  'document.save',
  'shot.save',
  'shot.remove',
  'shots.merge',
  'canvas.save',
  'canvas.get',
  'character.save',
  'review.save',
  'stage.complete',
  'project.timeline.save',
  'request.create',
  'request.list',
  'request.get',
  'request.claim',
  'request.complete',
  'request.cancel',
  'request.adopt',
  'project.source.bind',
  'project.source.import',
  'asset.import',
  'project.export',
  'generation.start',
  'generation.video.models',
  'generation.video.execute',
  'generation.get',
  'generation.list',
  'generation.cancel',
  'generation.completeExternal',
  'screenplay.get',
  'screenplay.video.get',
  'screenplay.video.list',
  'writing.start',
  'writing.get',
  'writing.list',
  'writing.artifact',
  'writing.manuscript',
  'writing.approve',
  'writing.resume',
  'writing.continue',
  'writing.cancel',
  'writing.adopt',
  'writing.export',
  'longform.prepare',
  'longform.start',
  'longform.begin',
  'longform.get',
  'longform.list',
  'longform.artifact',
  'longform.manuscript',
  'longform.approve',
  'longform.resume',
  'longform.continue',
  'longform.cancel',
  'longform.adopt',
  'longform.export',
  'longform.plot.save',
  'longform.plot.propose',
  'longform.plot.discard',
  // 链路只读与对账/交付；起跑另需桌面签发的 authorizationId（见 §5.5 双闸）。
  'chain.catalog',
  'chain.state',
  'chain.run.get',
  'chain.run.list',
  'chain.run.pause',
  'chain.run.cancel',
  'chain.reconcile',
  'chain.deliver',
  'chain.budget.list',
  'chain.run.start',
  'chain.run.resume',
  'narration.get'
]);
const agentCommands = new Set([
  ...projectCommands,
  'agent.catalog',
  'app.state',
  'project.create',
  'project.trash.list',
  'canvas.node.create',
  'canvas.node.update',
  'canvas.node.remove',
  'canvas.node.saveAsset',
  'canvas.edge.connect',
  'canvas.edge.remove',
  'canvas.node.run',
  'canvas.run.get',
  'canvas.run.list',
  'skills.list',
  'skills.get',
  'writing.catalog',
  'longform.catalog',
  'library.summary',
  'library.assets.list',
  'library.assets.get',
  'library.dissections.list',
  'library.dissections.get',
  'library.dissections.chapter',
  'library.dissections.elements',
  'library.dissections.report',
  'library.dissections.progress',
  'screenplay.team.handoff',
  'screenplay.team.adopt',
  'screenplay.team.list',
  'screenplay.run.start',
  'screenplay.run.get',
  'screenplay.run.list',
  'screenplay.run.resume',
  'screenplay.run.cancel',
  'screenplay.run.adopt',
  'screenplay.guide.get',
  'screenplay.guide.start',
  'screenplay.guide.resume',
  'screenplay.video.start',
  'screenplay.video.resume',
  'screenplay.video.cancel',
  'screenplay.video.retryPersistence',
  'screenplay.video.adopt',
  'screenplay.video.export',
  'screenplay.video.assemble',
  'screenplay.video.assembly.get',
  'screenplay.video.assembly.list',
  'screenplay.video.assembly.cancel',
  'screenplay.video.assembly.resume',
  'screenplay.settings.save',
  'screenplay.episode.save',
  'screenplay.episode.remove',
  'screenplay.episode.move',
  'screenplay.episodes.import',
  'screenplay.reconcile',
  'screenplay.shot.save',
  'screenplay.shot.remove',
  'screenplay.shot.move',
  'screenplay.shots.merge',
  'screenplay.asset.save',
  'screenplay.asset.remove',
  'screenplay.assets.update',
  'screenplay.assets.check',
  'screenplay.search',
  'screenplay.replace',
  'screenplay.cast.replace',
  'chain.plan.prepare',
  'chain.plan.revise',
  'narration.draft.start',
  'narration.draft.adopt',
  'narration.tts.start',
  'narration.assemble',
  'novel.topic.get',
  'novel.topic.list',
  'novel.topic.start',
  'novel.topic.cancel',
  'novel.topic.save',
  'novel.topic.writeShort',
  'research.catalog',
  'research.get',
  'research.list',
  'research.query',
  'research.digest.get',
  'research.digest.start',
  'research.digest.cancel'
]);
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function dayKey(now) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}
const aiStarts = new Set([
  'writing.start',
  'writing.approve',
  'writing.resume',
  'writing.continue',
  'longform.start',
  'longform.begin',
  'longform.approve',
  'longform.resume',
  'longform.continue',
  'novel.topic.start',
  'novel.topic.writeShort',
  'canvas.node.run',
  'research.digest.start',
  'research.public.translate',
  'library.dissections.analyze',
  'library.dissections.resume',
  'library.dissections.distill',
  'screenplay.run.start',
  'screenplay.run.resume',
  'chain.run.start',
  'chain.run.resume',
  'narration.draft.start',
  'narration.tts.start'
]);
function categories(command, args, service) {
  if (command === 'generation.start') return [args.kind === 'video' ? 'video' : 'image'];
  if (command === 'generation.video.execute') return ['video'];
  // 链路起跑一次计入 ai，并按计划内媒体类别预占图片/视频额度；任务内部调用不逐次计。
  if (command === 'chain.run.start' || command === 'chain.run.resume')
    return ['ai', 'image', 'video'];
  if (command === 'narration.draft.start' || command === 'narration.tts.start') return ['ai'];
  if (command === 'generation.get' && args.refresh && !args.retryPersistence) {
    const task = service.getGenerationTask?.(args);
    if (
      task?.kind === 'video' &&
      task.source === 'provider' &&
      ['interrupted', 'failed'].includes(task.status) &&
      task.submissionAttempts === 0 &&
      !task.remoteId
    )
      return ['video'];
  }
  if (['screenplay.video.start', 'screenplay.video.resume'].includes(command)) return ['video'];
  if (['screenplay.guide.start', 'screenplay.guide.resume'].includes(command)) {
    const stage = command.endsWith('.resume')
      ? JSON.parse(
          service.db
            .prepare('SELECT json FROM screenplay_guide_jobs WHERE id=? AND project_id=?')
            .get(args.jobId || '', args.projectId || '')?.json || '{}'
        ).stage
      : args.stage;
    if (stage === 'video') return ['video'];
    if (stage === 'assets' || stage === 'shots') return ['ai', 'image'];
    return ['ai'];
  }
  if (
    aiStarts.has(command) &&
    !(['writing.resume', 'longform.resume'].includes(command) && args.retryLocalSave === true)
  )
    return ['ai'];
  return [];
}

class AgentAccess {
  constructor({ db, getAccountId = () => null, projectExists, getGenerationTask, now = Date.now }) {
    this.db = db;
    this.getAccountId = getAccountId;
    this.projectExists = projectExists;
    this.getGenerationTask = getGenerationTask;
    this.now = now;
    db.exec(`CREATE TABLE IF NOT EXISTS agent_access_tokens(id TEXT PRIMARY KEY, owner TEXT NOT NULL, hash TEXT UNIQUE NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_access_settings(owner TEXT PRIMARY KEY, legacy_enabled INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_access_usage(token_id TEXT NOT NULL, day TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, ai INTEGER NOT NULL DEFAULT 0, image INTEGER NOT NULL DEFAULT 0, video INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(token_id,day));
      CREATE TABLE IF NOT EXISTS agent_access_minutes(token_id TEXT PRIMARY KEY, minute INTEGER NOT NULL, count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_access_receipts(token_id TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(token_id,request_key));
      CREATE TABLE IF NOT EXISTS agent_access_audit(token_id TEXT NOT NULL, at TEXT NOT NULL, command TEXT NOT NULL, outcome TEXT NOT NULL, duration_ms INTEGER NOT NULL);`);
  }
  owner() {
    return String(this.getAccountId() || 'local');
  }
  legacyEnabled() {
    return (
      this.db
        .prepare('SELECT legacy_enabled FROM agent_access_settings WHERE owner=?')
        .get(this.owner())?.legacy_enabled === 1
    );
  }
  status() {
    const day = dayKey(this.now());
    const tokens = this.db
      .prepare('SELECT json FROM agent_access_tokens WHERE owner=? ORDER BY rowid DESC')
      .all(this.owner())
      .map((row) => {
        const token = JSON.parse(row.json);
        return {
          ...token,
          expired: Boolean(token.expiresAt && Date.parse(token.expiresAt) <= this.now()),
          usage: this.db
            .prepare(
              'SELECT total,ai,image,video FROM agent_access_usage WHERE token_id=? AND day=?'
            )
            .get(token.id, day) || { total: 0, ai: 0, image: 0, video: 0 }
        };
      });
    return {
      tokens,
      legacyEnabled: this.legacyEnabled(),
      defaults: DEFAULT_LIMITS,
      day,
      service: 'running',
      recentCalls: this.db
        .prepare(
          'SELECT a.at,a.command,a.outcome,a.duration_ms AS durationMs,t.json FROM agent_access_audit a JOIN agent_access_tokens t ON t.id=a.token_id WHERE t.owner=? ORDER BY a.rowid DESC LIMIT 30'
        )
        .all(this.owner())
        .map(({ json, ...call }) => ({ ...call, name: JSON.parse(json).name })),
      counting: '外部请求数和任务启动次数；任务内部的模型调用按模型服务商实际计费。'
    };
  }
  get(id) {
    const row = this.db
      .prepare('SELECT * FROM agent_access_tokens WHERE id=? AND owner=?')
      .get(String(id || ''), this.owner());
    if (!row) fail('AGENT_TOKEN_UNKNOWN', '这个连接不存在或属于其他登录账号。');
    return { row, token: JSON.parse(row.json) };
  }
  normalize(args, old = {}) {
    const name = String(args.name ?? old.name ?? '').trim();
    if (!name || name.length > 60) fail('INVALID_ARGUMENT', '请填写 1–60 字的连接名称。');
    const mode = args.mode ?? old.mode ?? 'read';
    if (!['read', 'write'].includes(mode)) fail('INVALID_ARGUMENT', '请选择只读或读写。');
    const projectId = String(args.projectId ?? old.projectId ?? '');
    if (projectId && !this.projectExists?.(projectId))
      fail('PROJECT_NOT_FOUND', '指定作品不存在。');
    const expiresAt = args.expiresAt === '' ? null : (args.expiresAt ?? old.expiresAt ?? null);
    if (
      expiresAt &&
      (!Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= this.now())
    )
      fail('INVALID_ARGUMENT', '有效期需要晚于当前时间。');
    const limits = { ...DEFAULT_LIMITS, ...old.limits, ...args.limits };
    for (const key of Object.keys(DEFAULT_LIMITS)) {
      if (!Number.isSafeInteger(limits[key]) || limits[key] < 0 || limits[key] > 1000000)
        fail('INVALID_ARGUMENT', '额度须为 0–1000000 的整数，0 表示禁用该类调用。');
    }
    const videoGeneration = args.videoGeneration ?? old.videoGeneration ?? false;
    const canvasCreditsPerTask = args.canvasCreditsPerTask ?? old.canvasCreditsPerTask ?? 0;
    if (typeof videoGeneration !== 'boolean')
      fail('INVALID_ARGUMENT', '请明确是否授权此连接生成视频。');
    if (
      !Number.isSafeInteger(canvasCreditsPerTask) ||
      canvasCreditsPerTask < 0 ||
      canvasCreditsPerTask > 1000000
    )
      fail('INVALID_ARGUMENT', '每条即梦视频的积分上限须为 0–1000000 的整数。');
    return {
      ...old,
      name,
      mode,
      projectId,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
      limits,
      videoGeneration: mode === 'write' && videoGeneration,
      canvasCreditsPerTask: mode === 'write' && videoGeneration ? canvasCreditsPerTask : 0
    };
  }
  dispatch(command, args = {}) {
    if (command === 'agent.access.status') return this.status();
    if (command === 'agent.access.settings') {
      if (typeof args.legacyEnabled !== 'boolean')
        fail('INVALID_ARGUMENT', '请指定旧连接是否启用。');
      this.db
        .prepare(
          'INSERT INTO agent_access_settings(owner,legacy_enabled) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET legacy_enabled=excluded.legacy_enabled'
        )
        .run(this.owner(), Number(args.legacyEnabled));
      return this.status();
    }
    if (command === 'agent.access.create') {
      const active = this.status().tokens.filter((t) => !t.revokedAt).length;
      if (active >= 100) fail('AGENT_TOKEN_LIMIT', '已有 100 个有效连接，请先吊销闲置连接。');
      const token = this.normalize(args);
      token.id = crypto.randomUUID();
      token.createdAt = new Date(this.now()).toISOString();
      token.lastUsedAt = null;
      const secret = 'reignix_' + crypto.randomBytes(32).toString('hex');
      token.masked = secret.slice(0, 12) + '…' + secret.slice(-4);
      this.db
        .prepare('INSERT INTO agent_access_tokens(id,owner,hash,json) VALUES(?,?,?,?)')
        .run(token.id, this.owner(), digest(secret), JSON.stringify(token));
      return { token, secret };
    }
    const { row, token } = this.get(args.id);
    if (token.revokedAt) fail('AGENT_TOKEN_REVOKED', '连接已吊销，请创建新连接。');
    if (command === 'agent.access.revoke') {
      token.revokedAt = new Date(this.now()).toISOString();
      this.db
        .prepare('UPDATE agent_access_tokens SET json=? WHERE id=?')
        .run(JSON.stringify(token), token.id);
      return { token };
    }
    if (command === 'agent.access.update') {
      const next = this.normalize(args, token);
      this.db
        .prepare('UPDATE agent_access_tokens SET json=? WHERE id=?')
        .run(JSON.stringify(next), token.id);
      return { token: next };
    }
    if (command === 'agent.access.rotate') {
      const secret = 'reignix_' + crypto.randomBytes(32).toString('hex');
      token.masked = secret.slice(0, 12) + '…' + secret.slice(-4);
      this.db
        .prepare('UPDATE agent_access_tokens SET hash=?,json=? WHERE id=?')
        .run(digest(secret), JSON.stringify(token), row.id);
      return { token, secret };
    }
    fail('UNKNOWN_COMMAND', '未知连接设置。');
  }
  authenticate(secret) {
    const row = this.db
      .prepare('SELECT owner,json FROM agent_access_tokens WHERE hash=?')
      .get(digest(secret));
    if (!row || row.owner !== this.owner()) fail('UNAUTHORIZED', '连接令牌无效或登录账号已变化。');
    const token = JSON.parse(row.json);
    if (token.revokedAt || (token.expiresAt && Date.parse(token.expiresAt) <= this.now()))
      fail('UNAUTHORIZED', '连接已到期或吊销。');
    return token;
  }
  audit(tokenId, command, startedAt, outcome) {
    this.db
      .prepare('INSERT INTO agent_access_audit VALUES(?,?,?,?,?)')
      .run(
        tokenId,
        new Date(this.now()).toISOString(),
        command,
        String(outcome).slice(0, 80),
        Math.max(0, this.now() - startedAt)
      );
    this.db
      .prepare(
        'DELETE FROM agent_access_audit WHERE rowid NOT IN (SELECT rowid FROM agent_access_audit ORDER BY rowid DESC LIMIT 1000)'
      )
      .run();
  }
  authorize(secret, command, args, key, consume = true) {
    const token = this.authenticate(secret);
    if (!agentCommands.has(command))
      fail('AGENT_PERMISSION', '此操作未开放给外部连接，请在软件界面处理。');
    if (token.mode === 'read' && requiresIdempotencyKey(command, args))
      fail('AGENT_READ_ONLY', '这个连接只有读取权限。');
    if (DELEGATED_VIDEO_COMMANDS.has(command) && token.videoGeneration !== true)
      fail(
        'AGENT_VIDEO_PERMISSION',
        '此连接尚未获得视频生成权限。请在 Agent 设置为该连接启用视频生成。'
      );
    if (token.projectId && !['agent.catalog', 'chain.catalog'].includes(command)) {
      if (!projectCommands.has(command))
        fail('AGENT_PROJECT_SCOPE', '这个连接只开放指定作品的文稿、分镜和协作操作。');
      let target = command === 'project.get' ? args.id : args.projectId;
      if (
        command.startsWith('request.') &&
        command !== 'request.create' &&
        command !== 'request.list'
      ) {
        target = this.db
          .prepare('SELECT project_id FROM requests WHERE id=?')
          .get(args.id || args.requestId || '')?.project_id;
      }
      if (target !== token.projectId)
        fail('AGENT_PROJECT_SCOPE', '请求必须属于这个连接指定的作品。');
      if (args.projectId && args.projectId !== token.projectId)
        fail('AGENT_PROJECT_SCOPE', '作品范围不匹配。');
      if (args.sourceProjectId && args.sourceProjectId !== token.projectId)
        fail('AGENT_PROJECT_SCOPE', '来源作品超出这个连接的范围。');
    }
    const buckets = categories(command, args, this);
    if (
      token.videoGeneration !== true &&
      ((command === 'screenplay.video.get' && args.refresh) ||
        (buckets.includes('video') &&
          ['screenplay.guide.start', 'screenplay.guide.resume', 'generation.get'].includes(
            command
          )))
    )
      fail(
        'AGENT_VIDEO_PERMISSION',
        '此连接尚未获得视频生成权限。请在 Agent 设置为该连接启用视频生成。'
      );
    if (!consume) return token;
    const stamp = this.now(),
      day = dayKey(stamp),
      minute = Math.floor(stamp / 60000);
    const videoCount =
      ['generation.video.execute', 'screenplay.video.start'].includes(command) &&
      Array.isArray(args.shotIds)
        ? Math.max(1, args.shotIds.length)
        : 1;
    const cost = (bucket) => (bucket === 'video' ? videoCount : 1);
    const fingerprint = digest(JSON.stringify({ command, args }));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const usage = this.db
        .prepare('SELECT * FROM agent_access_usage WHERE token_id=? AND day=?')
        .get(token.id, day) || { total: 0, ai: 0, image: 0, video: 0 };
      const recent = this.db
        .prepare('SELECT minute,count FROM agent_access_minutes WHERE token_id=?')
        .get(token.id);
      const count = recent?.minute === minute ? recent.count : 0;
      const receipt =
        key &&
        this.db
          .prepare(
            'SELECT fingerprint FROM agent_access_receipts WHERE token_id=? AND request_key=?'
          )
          .get(token.id, String(key));
      if (receipt && receipt.fingerprint !== fingerprint)
        fail('IDEMPOTENCY_CONFLICT', '请求标识已被其他操作使用。');
      if (
        count >= token.limits.minute ||
        usage.total >= token.limits.day ||
        (!receipt && buckets.some((bucket) => usage[bucket] + cost(bucket) > token.limits[bucket]))
      )
        fail('AGENT_RATE_LIMIT', '这个连接已达到设置的调用上限。');
      usage.total += 1;
      if (!receipt) for (const bucket of buckets) usage[bucket] += cost(bucket);
      this.db
        .prepare(
          'INSERT INTO agent_access_usage(token_id,day,total,ai,image,video) VALUES(?,?,?,?,?,?) ON CONFLICT(token_id,day) DO UPDATE SET total=excluded.total,ai=excluded.ai,image=excluded.image,video=excluded.video'
        )
        .run(token.id, day, usage.total, usage.ai, usage.image, usage.video);
      this.db
        .prepare(
          'INSERT INTO agent_access_minutes VALUES(?,?,?) ON CONFLICT(token_id) DO UPDATE SET minute=excluded.minute,count=excluded.count'
        )
        .run(token.id, minute, count + 1);
      if (key && !receipt)
        this.db
          .prepare('INSERT INTO agent_access_receipts VALUES(?,?,?)')
          .run(token.id, String(key), fingerprint);
      token.lastUsedAt = new Date(stamp).toISOString();
      this.db
        .prepare('UPDATE agent_access_tokens SET json=? WHERE id=?')
        .run(JSON.stringify(token), token.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return token;
  }
  catalog(token, result) {
    if (!Array.isArray(result?.commands)) return result;
    return {
      ...result,
      commands: result.commands.filter(
        (command) =>
          agentCommands.has(command) &&
          (!DELEGATED_VIDEO_COMMANDS.has(command) || token.videoGeneration === true) &&
          (token.mode !== 'read' || reads.has(command) || command === 'generation.get') &&
          (!token.projectId || command === 'agent.catalog' || projectCommands.has(command))
      ),
      connection: {
        name: token.name,
        mode: token.mode,
        projectId: token.projectId,
        expiresAt: token.expiresAt,
        limits: token.limits,
        videoGeneration: token.videoGeneration === true,
        canvasCreditsPerTask: token.canvasCreditsPerTask || 0
      }
    };
  }
}
module.exports = { AgentAccess, AGENT_ACCESS_COMMANDS, DEFAULT_LIMITS };
