'use strict';

// Agent 原生漫剧链路服务（spec/13 §3.2 的 22 条命令）。
//
// 设计原则（与 spec/13 §3.1 一致）：
// - 不造第二套引擎：执行阶段复用既有 screenplay.auto / screenplay.guide / screenplay.video.assembly；
// - 三层风险：L0 读免费 / L1 本地写 / L2 付费；
// - 双闸：planHash + authorizationId；unknown 只允许 reconcile，永不自动重提；
// - 回执即事实：只报告账本里真实存在的 runId/stage/itemId。
//
// P0 执行模式：默认 mode='dry-run'（真实计划/账本/预算，不调用付费引擎）。
// mode='live' 仅 manju profile 接既有 screenplay.auto；必须带 confirmPaidExecution:true，
// 外接 Agent 还必须带桌面签发的 authorizationId。

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const P = require('./chain-profiles.cjs');
const S = require('./screenplay-schema.cjs');
const {
  ChainLedger,
  createRunData,
  hashJson,
  now,
  fail,
  pushEvent,
  RESUMABLE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES
} = require('./chain-ledger.cjs');
const { ChainBudget } = require('./chain-budget.cjs');
const { installChainSchema } = require('./chain-schema.cjs');

// 22 条命令（spec/13 §3.2）
const COMMANDS = Object.freeze([
  'chain.catalog',
  'chain.state',
  'chain.run.get',
  'chain.run.list',
  'chain.plan.prepare',
  'chain.plan.revise',
  'chain.skill.bind',
  'chain.run.start',
  'chain.run.pause',
  'chain.run.resume',
  'chain.run.cancel',
  'chain.budget.grant',
  'chain.budget.list',
  'chain.budget.revoke',
  'chain.reconcile',
  'chain.deliver',
  'narration.draft.start',
  'narration.draft.adopt',
  'narration.tts.start',
  'narration.assemble',
  'narration.get',
  'canvas.control'
]);

// L0 读：四入口全部可用（含只读外接连接）
const READ_ONLY = Object.freeze([
  'chain.catalog',
  'chain.state',
  'chain.run.get',
  'chain.run.list',
  'chain.budget.list',
  'narration.get'
]);
// L2 付费：内置助手需审批、外接需桌面签发的 authorizationId
const PAID = Object.freeze([
  'chain.run.start',
  'chain.run.resume',
  'narration.draft.start',
  'narration.tts.start'
]);
// 必须显式确认付费执行（spec/13 §3.2 B 组）
const CONFIRM_REQUIRED = Object.freeze(['chain.run.start', 'chain.run.resume']);
// 桌面专属（Agent 不得自签）
const DESKTOP_ONLY = Object.freeze(['chain.budget.grant', 'chain.budget.revoke']);

// 内置助手工具面 14 条（spec/13 §3.3）
const ASSISTANT_COMMANDS = Object.freeze([
  'chain.catalog',
  'chain.state',
  'chain.run.get',
  'chain.run.list',
  'chain.plan.prepare',
  'chain.plan.revise',
  'chain.skill.bind',
  'chain.run.start',
  'chain.run.pause',
  'chain.run.resume',
  'chain.run.cancel',
  'chain.reconcile',
  'chain.deliver',
  'chain.budget.list'
]);

const MODES = Object.freeze(['dry-run', 'live']);
const DELIVERABLE_KINDS = Object.freeze(['audio', 'script', 'video']);
const MAX_ITEMS_PAGE = 200;
const NARRATION_SEGMENT_TARGET = 260;
const NARRATION_SEGMENT_MAX = 300;
const CHARS_PER_SECOND = 4.2;

const copy = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function text(value, label, { max = 2000000, empty = false } = {}) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    value.includes('\0') ||
    (!empty && !value.trim())
  )
    fail('CHAIN_INVALID_ARGUMENTS', `${label}不能为空或超过 ${max} 字符`);
  return value;
}
function identifier(value, label = '作品标识') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(value))
    fail('CHAIN_INVALID_ARGUMENTS', `${label}格式不正确`);
  return value;
}
function requestId(value) {
  if (typeof value !== 'string' || !/^[\w.-]{1,128}$/.test(value))
    fail('CHAIN_INVALID_ARGUMENTS', '请求标识格式不正确');
  return value;
}

// 说书稿字幕：按每段估算秒数生成 SRT（本地、无外部依赖）。
function srtTime(seconds) {
  const total = Math.round(Math.max(0, Number(seconds) || 0) * 1000);
  const h = Math.floor(total / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const ms = total % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}
function buildSrt(segments, audioClips = []) {
  let cursor = 0;
  const blocks = [];
  (segments || []).forEach((segment, index) => {
    const shown = audioClips.length === segments.length
      ? audioClips[index].duration
      : Math.max(1.2, Number(segment.estSec) || 0);
    const start = cursor;
    cursor += shown;
    blocks.push(
      `${index + 1}\n${srtTime(start)} --> ${srtTime(cursor)}\n${String(segment.text || '').trim()}\n`
    );
  });
  return blocks.join('\n');
}

function publicItem(item) {
  return {
    itemId: item.id,
    stage: item.stage,
    targetId: item.targetId,
    kind: item.kind,
    status: item.status,
    provider: item.provider,
    taskId: item.taskId,
    engineRef: item.taskId,
    estimated: item.media?.estimate || null,
    outputs: Array.isArray(item.media?.outputs) ? item.media.outputs : [],
    reason: item.media?.reason || null,
    updatedAt: item.updatedAt
  };
}

function publicStage(stage) {
  return {
    key: stage.key,
    label: stage.label,
    index: stage.index,
    engine: stage.engine,
    engineStage: stage.engineStage || null,
    kind: stage.kind,
    unit: stage.unit,
    paid: stage.paid === true,
    stub: stage.stub || null,
    itemCount: stage.itemCount,
    requests: stage.requests,
    outputs: stage.outputs,
    skillSlug: stage.skillSlug || null,
    skillVersion: stage.skillVersion || null,
    skillBindingMode: stage.skillBindingMode || 'on-demand',
    status: stage.status,
    progress: copy(stage.progress),
    engineRef: stage.engineRef || null,
    reason: stage.reason || null,
    updatedAt: stage.updatedAt || null
  };
}

class ChainService {
  constructor({
    store,
    screenplay = null,
    generation = null,
    assistant = null,
    canvas = null,
    video = null,
    dataDir,
    clock = null
  } = {}) {
    if (!store) fail('CHAIN_INTERNAL', '链路服务需要 StudioStore');
    this.store = store;
    this.db = store.db;
    this.screenplay = screenplay;
    this.generation = generation;
    this.assistant = assistant;
    this.canvas = canvas;
    this.video = video;
    this.dataDir = dataDir || store.dataDir;
    this.clock = clock;
    installChainSchema(this.db);
    this.ledger = new ChainLedger({ store, clock });
    this.budget = new ChainBudget({ db: this.db, ledger: this.ledger, clock });
  }

  /* ---------------- 入口 ---------------- */
  async dispatch(command, args = {}, context = {}) {
    if (!COMMANDS.includes(command)) fail('CHAIN_UNKNOWN_COMMAND', '未知链路命令');
    if (!isObject(args)) fail('CHAIN_INVALID_ARGUMENTS', '链路参数必须是对象');
    const origin = context.origin || 'external';
    if (DESKTOP_ONLY.includes(command) && origin !== 'desktop')
      fail('CHAIN_DESKTOP_REQUIRED', '预算授权只能由桌面用户签发或撤销。');
    if (CONFIRM_REQUIRED.includes(command) && args.confirmPaidExecution !== true)
      fail(
        'CHAIN_PAID_CONFIRMATION_REQUIRED',
        '启动或继续付费链路必须明确 confirmPaidExecution:true。'
      );
    switch (command) {
      case 'chain.catalog':
        return this._catalog();
      case 'chain.state':
        return this._state(args);
      case 'chain.run.get':
        return this._runGet(args);
      case 'chain.run.list':
        return this._runList(args);
      case 'chain.plan.prepare':
        return this._planPrepare(args);
      case 'chain.plan.revise':
        return this._planRevise(args);
      case 'chain.skill.bind':
        return this._skillBind(args);
      case 'chain.run.start':
        return this._runStart(args, origin);
      case 'chain.run.pause':
        return this._runPause(args, origin);
      case 'chain.run.resume':
        return this._runResume(args, origin);
      case 'chain.run.cancel':
        return this._runCancel(args);
      case 'chain.budget.grant':
        return this._budgetGrant(args, origin);
      case 'chain.budget.list':
        return this._budgetList(args);
      case 'chain.budget.revoke':
        return this._budgetRevoke(args, origin);
      case 'chain.reconcile':
        return this._reconcile(args);
      case 'chain.deliver':
        return this._deliver(args);
      case 'narration.draft.start':
        return this._narrationDraftStart(args, origin);
      case 'narration.draft.adopt':
        return this._narrationDraftAdopt(args);
      case 'narration.tts.start':
        return this._narrationTtsStart(args, origin);
      case 'narration.assemble':
        return this._narrationAssemble(args);
      case 'narration.get':
        return this._narrationGet(args);
      case 'canvas.control':
        return this._canvasControl(args);
      default:
        return fail('CHAIN_UNKNOWN_COMMAND', '未知链路命令');
    }
  }

  /* ---------------- 通用 ---------------- */
  _project(args) {
    const project = this.store._get(identifier(args.projectId));
    return project;
  }

  _expected(project, expectedRevision) {
    this.store._expected(project, expectedRevision);
  }

  _data(project) {
    return S.view(project);
  }

  _findRun(projectId, runId) {
    const run = this.ledger.findRun(projectId, identifier(runId, '链路标识'));
    if (!run) fail('CHAIN_RUN_NOT_FOUND', '当前作品没有这个链路 run');
    return run;
  }

  _profile(run) {
    const profile = P.getProfile(run.profileId);
    if (!profile) fail('CHAIN_PROFILE_NOT_FOUND', '链路 profile 已不存在，请重新生成计划');
    return profile;
  }

  _sourceText(project) {
    return [
      project.documents?.novel,
      project.documents?.article,
      project.documents?.script,
      project.sourceInput?.content
    ]
      .filter((value) => typeof value === 'string' && value.trim())
      .join('\n\n');
  }

  _sourceSnapshot(project, data, scope) {
    const episodes = data.episodes.filter(
      (episode) => !scope.episodeIds || scope.episodeIds.includes(episode.id)
    );
    return hashJson({
      schema: 'reignix.chain.source.v1',
      projectId: project.id,
      sourceInput: project.sourceInput
        ? {
            document: project.sourceInput.document || '',
            mode: project.sourceInput.mode || '',
            contentHash: project.sourceInput.hash || '',
            dependencyHash: project.sourceInput.dependencyHash || ''
          }
        : null,
      documents: {
        novel: project.documents?.novel || '',
        article: project.documents?.article || '',
        script: project.documents?.script || ''
      },
      episodes: episodes.map((episode) => ({
        id: episode.id,
        content: episode.content,
        summary: episode.summary,
        plan: episode.plan
      })),
      shotMeta: Object.fromEntries(
        project.shots
          .filter((shot) => {
            const meta = data.shotMeta[shot.id];
            return (
              !scope.episodeIds || !meta?.episodeId || scope.episodeIds.includes(meta.episodeId)
            );
          })
          .map((shot) => [
            shot.id,
            {
              title: shot.title,
              script: shot.script,
              prompt: shot.prompt,
              duration: shot.duration,
              episodeId: data.shotMeta[shot.id]?.episodeId || null
            }
          ])
      )
    });
  }

  _normalizeScope(project, data, raw, profile) {
    const known = new Set(data.episodes.map((episode) => episode.id));
    let scope;
    if (raw === undefined || raw === null) scope = { all: true };
    else if (isObject(raw) && raw.all === true) scope = { all: true };
    else if (isObject(raw) && Array.isArray(raw.episodeIds)) {
      const ids = raw.episodeIds;
      if (ids.length > 2000) fail('CHAIN_INVALID_ARGUMENTS', '所选分集超过上限');
      for (const id of ids) {
        identifier(id, '分集标识');
        if (!known.has(id)) fail('CHAIN_SCOPE_INVALID', '所选分集不存在或已删除');
      }
      if (new Set(ids).size !== ids.length) fail('CHAIN_SCOPE_INVALID', '所选分集不能重复');
      scope = { all: false, episodeIds: [...ids] };
    } else fail('CHAIN_INVALID_ARGUMENTS', 'scope 只接受 {all:true} 或 {episodeIds:[...]}');
    scope.resolvedEpisodeIds =
      scope.all || !scope.episodeIds.length
        ? data.episodes.map((episode) => episode.id)
        : scope.episodeIds.slice();
    if (
      profile.id === 'manju' &&
      (project.type !== 'script' || project.creation?.videoFormat !== 'comic')
    )
      fail('CHAIN_PROFILE_SCOPE', '漫剧链路只能用于下沉剧作品；请从下沉剧工作台选择作品');
    if (profile.id === 'manju' && data.episodes.length && !scope.resolvedEpisodeIds.length)
      fail('CHAIN_SCOPE_INVALID', '请选择至少一集');
    if (profile.id === 'narrate') {
      const source = this._sourceText(project);
      if (!source.trim()) fail('CHAIN_SOURCE_MISSING', '还没有可用于说书稿的正文或来源');
    }
    if (profile.id === 'script') {
      const source = this._sourceText(project);
      if (!source.trim() && !data.episodes.some((episode) => episode.content.trim()))
        fail('CHAIN_SOURCE_MISSING', '还没有可用于分集剧本的正文或来源');
    }
    return scope;
  }

  _normalizeOptions(profile, raw) {
    if (raw === undefined || raw === null) return { ...profile.defaultOptions };
    if (!isObject(raw)) fail('CHAIN_INVALID_ARGUMENTS', 'options 必须是对象');
    const options = { ...profile.defaultOptions };
    if (raw.style !== undefined) {
      if (!profile.options.style || !profile.options.style.includes(raw.style))
        fail('CHAIN_INVALID_ARGUMENTS', '说书风格只支持 suspense 或 chatty');
      options.style = raw.style;
    }
    if (raw.visual !== undefined) {
      if (!profile.options.visual || !profile.options.visual.includes(raw.visual))
        fail('CHAIN_INVALID_ARGUMENTS', '说书视觉只支持 none 或 stills');
      options.visual = raw.visual;
    }
    if (raw.videoMode !== undefined) {
      if (!profile.options.videoMode || !profile.options.videoMode.includes(raw.videoMode))
        fail('CHAIN_INVALID_ARGUMENTS', '视频模式不受支持');
      options.videoMode = raw.videoMode;
    }
    if (raw.episodeTarget !== undefined) {
      if (!['1-2', '2-3'].includes(raw.episodeTarget))
        fail('CHAIN_INVALID_ARGUMENTS', '分集时长只支持 1-2 或 2-3 分钟');
      options.episodeTarget = raw.episodeTarget;
    }
    if (raw.targetDuration !== undefined) {
      if (!Number.isFinite(raw.targetDuration) || raw.targetDuration <= 0)
        fail('CHAIN_INVALID_ARGUMENTS', '目标时长必须是正数');
      options.targetDuration = raw.targetDuration;
    }
    return options;
  }

  _bindings(project, profile) {
    const source = isObject(project.chain?.bindings) ? project.chain.bindings : {};
    const result = {};
    for (const stage of profile.stages) {
      const binding = source[stage.key];
      if (!isObject(binding) || !binding.skillId) continue;
      result[stage.key] = {
        skillId: binding.skillId,
        skillVersion: binding.skillVersion || null,
        mode: binding.mode === 'references' ? 'references' : 'on-demand'
      };
    }
    return result;
  }

  _counts(project, data, scope) {
    const selected = scope.resolvedEpisodeIds;
    const inScope = (episodeId) => scope.all || !episodeId || selected.includes(episodeId);
    const shots = project.shots.filter((shot) => inScope(data.shotMeta[shot.id]?.episodeId));
    const chars = profileTextLength(project, data, selected) || this._sourceText(project).length;
    return {
      episodes: selected.length || (data.episodes.length ? 0 : 1),
      shots: shots.length,
      episodeIds: selected,
      shotIds: shots.map((shot) => shot.id),
      chars
    };
  }

  _planCore(project, data, profile, scope, options, bindings) {
    const counts = this._counts(project, data, scope);
    const sourceSnapshot = this._sourceSnapshot(project, data, scope);
    const stages = P.buildPlanStages(profile, counts, bindings);
    const estimate = P.estimatePlan(profile, counts);
    const core = {
      schema: P.PLAN_SCHEMA,
      projectId: project.id,
      profileId: profile.id,
      profileVersion: profile.version,
      scope: { all: scope.all === true, episodeIds: [...scope.resolvedEpisodeIds] },
      options,
      sourceSnapshot,
      bindings,
      stages,
      estimate
    };
    return { core, planHash: hashJson(core), counts, sourceSnapshot, stages, estimate };
  }

  _approval(profile, estimate) {
    return {
      required: estimate.requests > 0,
      category: 'paid_generation',
      profileId: profile.id,
      summary: `${profile.label}链路预计 ${estimate.requests} 次模型/媒体请求、${estimate.outputs} 个产物；需用户批准后才能启动。`,
      limits: { ...profile.budget.defaults }
    };
  }

  _planPayload(run) {
    const profile = this._profile(run);
    return {
      planId: run.id,
      runId: run.id,
      projectId: run.projectId,
      planRevision: run.planRevision,
      planHash: run.planHash,
      profile: { id: profile.id, version: profile.version, label: profile.label },
      mode: run.mode,
      status: run.status,
      scope: copy(run.scope),
      options: copy(run.options),
      counts: copy(run.counts),
      stages: run.stages.map(publicStage),
      estimate: copy(run.estimate),
      approval: copy(run.approval),
      blockers: [],
      nextAction: {
        command: 'chain.budget.grant',
        args: {
          projectId: run.projectId,
          planId: run.id,
          planRevision: run.planRevision,
          maxRequests: profile.budget.defaults.maxRequests,
          maxOutputs: profile.budget.defaults.maxOutputs,
          minutes: profile.budget.defaults.minutes,
          confirm: true
        },
        why: '由桌面用户签发预算授权后再 chain.run.start'
      },
      createdAt: run.createdAt,
      updatedAt: run.updatedAt
    };
  }

  _publicRun(run, { items = null, offset = 0, limit = 100 } = {}) {
    const profile = P.getProfile(run.profileId);
    const usage = this.ledger.usage(run.id);
    const counts = this.ledger.itemCounts(run.id);
    return {
      runId: run.id,
      planId: run.id,
      projectId: run.projectId,
      profileId: run.profileId,
      profileVersion: run.profileVersion,
      profileLabel: profile ? profile.label : run.profileId,
      status: run.status,
      stage: run.stage,
      pauseReason: run.pauseReason || null,
      pauseCode: run.pauseCode || null,
      mode: run.mode || 'dry-run',
      engineKind: run.engineKind,
      engineRef: run.engineRef || null,
      planRevision: run.planRevision,
      planHash: run.planHash,
      scope: copy(run.scope),
      options: copy(run.options),
      counts: copy(run.counts),
      estimate: copy(run.estimate),
      stages: (Array.isArray(run.stages) ? run.stages : []).map(publicStage),
      items: items ? items.map(publicItem) : undefined,
      itemCounts: counts,
      budget: {
        authorizationId: run.authorizationId || null,
        usage,
        limits: run.budget?.limits || null
      },
      deliveries: copy(run.deliveries || []),
      error: run.error || null,
      events: (run.events || []).slice(-50).map((event) => ({ ...event })),
      startedAt: run.startedAt || null,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      completedAt: run.completedAt || null,
      ...(items ? { page: { offset, limit, total: counts.total } } : {})
    };
  }

  _receipt(run) {
    const publicRun = this._publicRun(run);
    return {
      ok: true,
      runId: publicRun.runId,
      planId: publicRun.planId,
      profileId: publicRun.profileId,
      mode: publicRun.mode,
      status: publicRun.status,
      stage: publicRun.stage,
      pauseReason: publicRun.pauseReason,
      engineKind: publicRun.engineKind,
      engineRef: publicRun.engineRef,
      progress: {
        stagesDone: publicRun.stages.filter((stage) =>
          ['complete', 'skipped'].includes(stage.status)
        ).length,
        stagesTotal: publicRun.stages.length,
        itemCounts: publicRun.itemCounts
      },
      estimate: publicRun.estimate,
      budget: publicRun.budget,
      nextAction: this._nextAction(run)
    };
  }

  _nextAction(run) {
    const counts = this.ledger.itemCounts(run.id);
    if (counts.unknown || counts.submitting || counts.running || counts.restorable)
      return {
        command: 'chain.reconcile',
        args: { projectId: run.projectId, runId: run.id },
        why: '有结果不明的账本项，先对账，禁止重提'
      };
    if (run.status === 'complete')
      return {
        command: 'chain.deliver',
        args: { projectId: run.projectId, runId: run.id, kinds: ['script', 'video'] },
        why: '链路已完成，可登记交付物'
      };
    if (['paused', 'interrupted', 'failed'].includes(run.status))
      return {
        command: 'chain.run.resume',
        args: { projectId: run.projectId, runId: run.id, confirmPaidExecution: true },
        why: '续跑前会先校验授权与未知项'
      };
    if (['planned', 'awaiting_approval'].includes(run.status))
      return {
        command: 'chain.run.start',
        args: {
          projectId: run.projectId,
          planId: run.id,
          planRevision: run.planRevision,
          requestId: 'start-' + run.id,
          confirmPaidExecution: true
        },
        why: '校验计划哈希与授权后启动'
      };
    return {
      command: 'chain.state',
      args: { projectId: run.projectId, runId: run.id },
      why: '读取当前真实状态'
    };
  }

  _activeRun(projectId) {
    return this.ledger.activeRun(projectId);
  }

  _grantForStart(run, project, origin, authorizationId) {
    if (authorizationId) {
      const row = this.budget.validate({
        authorizationId,
        projectId: project.id,
        planHash: run.planHash,
        runId: run.id
      });
      return row;
    }
    if (origin === 'external')
      fail(
        'CHAIN_AUTHORIZATION_REQUIRED',
        '外部 Agent 启动付费链路必须由桌面签发 authorizationId',
        {
          required: 'authorizationId'
        }
      );
    const profile = this._profile(run);
    const issued = this.budget.issue({
      projectId: project.id,
      runId: run.id,
      planHash: run.planHash,
      maxRequests: profile.budget.defaults.maxRequests,
      maxOutputs: profile.budget.defaults.maxOutputs,
      minutes: profile.budget.defaults.minutes,
      issuedBy: origin === 'assistant' ? 'assistant-approval' : 'desktop',
      confirm: true
    });
    return this.budget.get(issued.authorizationId);
  }

  _attachGrant(run, grant) {
    run.authorizationId = grant.authorization_id;
    run.budget = {
      authorizationId: grant.authorization_id,
      planHash: grant.plan_hash,
      limits: this.budget.limitsOf(grant),
      expiresAt: grant.expires_at
    };
  }

  _pauseRun(run, reason, code) {
    this.ledger.transitionRun(run, 'paused', { reason, code });
    const stage = run.stages.find((entry) => entry.key === run.stage);
    if (stage) {
      stage.status = 'pending';
      stage.reason = code;
      stage.updatedAt = now();
    }
    this.ledger.saveRun(run);
  }

  _targets(stage, run, project, data) {
    if (stage.unit === 'episode')
      return run.scope.resolvedEpisodeIds.length
        ? run.scope.resolvedEpisodeIds.slice()
        : ['episode-1'];
    if (stage.unit === 'shot') {
      const selected = run.scope.resolvedEpisodeIds;
      return project.shots
        .filter(
          (shot) =>
            run.scope.all ||
            !data.shotMeta[shot.id]?.episodeId ||
            selected.includes(data.shotMeta[shot.id].episodeId)
        )
        .map((shot) => shot.id);
    }
    return [null];
  }

  // dry-run 泵：真实写 run/stage/item/预算，不调用任何付费引擎。
  // 返回 true=全部完成，false=在预算处暂停。
  _pumpDryRun(run, project) {
    const data = S.view(project);
    for (const stage of run.stages) {
      if (stage.status === 'complete' || stage.status === 'skipped') continue;
      if (stage.stub) {
        stage.status = 'skipped';
        stage.reason = 'stub_not_wired';
        stage.updatedAt = now();
        run.updatedAt = now();
        this.ledger.saveRun(run);
        continue;
      }
      const targets = this._targets(stage, run, project, data);
      stage.status = 'running';
      stage.engineRef = run.engineRef || 'dry-run';
      stage.updatedAt = now();
      stage.progress = { done: 0, total: targets.length };
      run.stage = stage.key;
      run.updatedAt = now();
      this.ledger.saveRun(run);
      for (const targetId of targets) {
        const requests = stage.paid ? 1 : 0;
        const outputs = stage.outputsPerItem ?? (stage.paid ? 1 : 0);
        const itemKey = `${run.id}.${stage.key}.${targetId || 'run'}`;
        if (requests > 0) {
          const grant = run.authorizationId ? this.budget.get(run.authorizationId) : null;
          if (!grant) {
            this._pauseRun(run, 'budget', 'CHAIN_AUTHORIZATION_REQUIRED');
            return false;
          }
          if (!this.budget.admit(grant, { runId: run.id, requests, outputs })) {
            this._pauseRun(run, 'budget', 'CHAIN_BUDGET_EXCEEDED');
            return false;
          }
        }
        let item = this.ledger.findItemByIdempotencyKey(itemKey);
        if (!item) {
          item = this.ledger.reserveItem(run, stage.key, {
            kind: stage.kind,
            targetId,
            idempotencyKey: itemKey,
            provider: 'dry-run',
            estimate: { requests, outputs },
            params: { mode: run.mode, engine: stage.engine }
          });
        } else if (item.status === 'complete') {
          stage.progress.done += 1;
          continue;
        } else if (['unknown', 'restorable', 'submitting', 'running'].includes(item.status)) {
          stage.reason = 'unknown_item_blocked';
          this._pauseRun(run, 'error', 'CHAIN_UNKNOWN_ITEMS');
          return false;
        }
        const outputsList = Array.from({ length: outputs }, (_, index) => ({
          ref: `dry-run:${run.id}:${stage.key}:${targetId || 'run'}:${index}`,
          kind: stage.kind
        }));
        this.ledger.markComplete(item, {
          provider: 'dry-run',
          media: {
            dryRun: true,
            engine: stage.engine,
            targetId,
            requests,
            outputs: outputsList.length,
            artifactRefs: outputsList
          }
        });
        stage.progress.done += 1;
        run.updatedAt = now();
        this.ledger.saveRun(run);
        if (stage.kind === 'text' && stage.key === 'script') {
          const episode = data.episodes.find((entry) => entry.id === targetId);
          if (episode && !episode.content.trim()) {
            // dry-run 不改作品正文；只记录“本阶段会产出的分集”供回执核对。
            stage.reason = stage.reason || 'dry_run_no_content_written';
          }
        }
      }
      stage.status = 'complete';
      stage.updatedAt = now();
      run.updatedAt = now();
      this.ledger.saveRun(run);
    }
    this.ledger.transitionRun(run, 'complete');
    run.stage = null;
    run.updatedAt = now();
    this.ledger.saveRun(run);
    return true;
  }

  _startLive(run, project, grant) {
    const profile = this._profile(run);
    if (!profile.liveSupported || !this.screenplay?.auto)
      fail(
        'CHAIN_ENGINE_NOT_WIRED',
        'P0 只有漫剧 profile 接入真实引擎；请使用 dry-run 或等待后续版本'
      );
    if (!grant) fail('CHAIN_AUTHORIZATION_REQUIRED', '真实执行需要有效预算授权');
    if (run.estimate.requests > grant.max_requests || run.estimate.outputs > grant.max_outputs)
      fail('CHAIN_BUDGET_EXCEEDED', '预算上限小于本计划估算，未启动真实执行', {
        estimate: run.estimate,
        limits: this.budget.limitsOf(grant)
      });
    const data = S.view(project);
    const episodeIds = run.scope.resolvedEpisodeIds.length
      ? run.scope.resolvedEpisodeIds
      : undefined;
    let job;
    try {
      job = this.screenplay.auto.start({
        projectId: project.id,
        requestId: `${run.id}.live`,
        expectedRevision: project.revision,
        ...(episodeIds ? { episodeIds } : {}),
        ...(run.options.episodeTarget ? { episodeTarget: run.options.episodeTarget } : {}),
        ...(run.options.videoMode ? { options: { video: { mode: run.options.videoMode } } } : {})
      });
    } catch (error) {
      this.ledger.transitionRun(run, 'failed', {
        reason: 'error',
        code: error.code || 'CHAIN_ENGINE_FAILED'
      });
      run.error = { code: error.code || 'CHAIN_ENGINE_FAILED', message: error.message };
      run.updatedAt = now();
      this.ledger.saveRun(run);
      throw error;
    }
    run.engineRef = job.id;
    for (const stage of run.stages) {
      stage.status = stage.key === run.stages[0].key ? 'running' : 'pending';
      stage.engineRef = job.id;
      stage.updatedAt = now();
      const itemKey = `${run.id}.${stage.key}.live`;
      const item = this.ledger.reserveItem(run, stage.key, {
        kind: stage.kind,
        targetId: null,
        idempotencyKey: itemKey,
        provider: 'screenplay.auto',
        estimate: { requests: stage.requests, outputs: stage.outputs },
        params: { mode: 'live', autoJobId: job.id }
      });
      if (item.status !== 'running')
        this.ledger.transitionItem(item, 'running', { taskId: job.id });
    }
    run.stage = run.stages[0].key;
    run.updatedAt = now();
    this.ledger.saveRun(run);
    return job;
  }

  _confirmGrantForResume(run, project, origin, authorizationId) {
    const supplied = authorizationId || run.authorizationId;
    if (supplied) {
      try {
        return this.budget.validate({
          authorizationId: supplied,
          projectId: project.id,
          planHash: run.planHash,
          runId: run.id
        });
      } catch (error) {
        if (run.pauseReason === 'budget' || origin === 'external') throw error;
      }
    }
    if (run.pauseReason === 'budget' || origin === 'external')
      fail('CHAIN_AUTHORIZATION_REQUIRED', '续跑需要新的有效预算授权（旧授权已失效或额度耗尽）');
    const profile = this._profile(run);
    const issued = this.budget.issue({
      projectId: project.id,
      runId: run.id,
      planHash: run.planHash,
      maxRequests: profile.budget.defaults.maxRequests,
      maxOutputs: profile.budget.defaults.maxOutputs,
      minutes: profile.budget.defaults.minutes,
      issuedBy: origin === 'assistant' ? 'assistant-approval' : 'desktop',
      confirm: true
    });
    return this.budget.get(issued.authorizationId);
  }

  _unknownItems(run) {
    return this.ledger
      .itemsForRun(run.id)
      .filter((item) => ['unknown', 'restorable', 'submitting', 'running'].includes(item.status));
  }

  /* ---------------- L0 读 ---------------- */
  _catalog() {
    const providers = this._providers();
    return {
      schema: 'reignix.chain.catalog.v1',
      version: P.PROFILE_VERSION,
      profiles: P.catalogProfiles(),
      skills: P.catalogSkills(),
      providers,
      limits: {
        defaults: { ...P.DEFAULT_LIMITS },
        grantRanges: { maxRequests: [1, 100], maxOutputs: [1, 1000], minutes: [1, 1440] },
        amountEnforced: false
      },
      modes: [...MODES],
      liveProfiles: P.listProfiles()
        .filter((profile) => profile.liveSupported)
        .map((profile) => profile.id),
      commands: COMMANDS.map((command) => ({
        command,
        level: READ_ONLY.includes(command)
          ? 'L0'
          : PAID.includes(command)
            ? 'L2'
            : DESKTOP_ONLY.includes(command)
              ? 'desktop'
              : 'L1',
        paid: PAID.includes(command),
        desktopOnly: DESKTOP_ONLY.includes(command),
        assistant:
          ASSISTANT_COMMANDS.includes(command) ||
          command.startsWith('narration.') ||
          command === 'canvas.control'
      })),
      notes: [
        'L2 命令必须 planHash 与 authorizationId 双闸；外接 Agent 无桌面票据一律拒绝。',
        '说书稿与口播合成在 P0 只做本地降级/接口占位，不接付费 TTS 通道。',
        'dry-run 写真实 run/stage/item/预算账本，但不调用付费引擎。'
      ]
    };
  }

  _providers() {
    const count = (items, kind) =>
      Array.isArray(items) ? items.filter((item) => !kind || item.kind === kind).length : 0;
    let text = 0;
    let image = 0;
    let video = 0;
    try {
      text = count(this.assistant?.providers?.items);
    } catch {
      text = 0;
    }
    try {
      image = count(this.generation?.providers?.items, 'image');
    } catch {
      image = 0;
    }
    try {
      video = count(this.generation?.providers?.items, 'video');
    } catch {
      video = 0;
    }
    return {
      text: { available: text > 0, count: text },
      image: { available: image > 0, count: image },
      video: { available: video > 0, count: video },
      note: '按既有模型/生成设置报告是否已配置；链路不写死供应商。'
    };
  }

  _state(args) {
    const project = this._project(args);
    const run = args.runId
      ? this._findRun(project.id, args.runId)
      : this._activeRun(project.id) ||
        this.ledger.runsForProject(project.id, { limit: 1 })[0] ||
        null;
    const runs = this.ledger.runsForProject(project.id, { limit: 10 });
    const items = run ? this.ledger.itemsForRun(run.id) : [];
    const counts = run
      ? this.ledger.itemCounts(run.id)
      : {
          reserved: 0,
          submitting: 0,
          running: 0,
          unknown: 0,
          restorable: 0,
          complete: 0,
          failed: 0,
          cancelled: 0,
          total: 0
        };
    const grants = this.budget.list({ projectId: project.id });
    const usage = run ? this.ledger.usage(run.id) : { requests: 0, outputs: 0 };
    const blockers = [];
    const nextActions = [];
    if (run) {
      if (counts.unknown || counts.submitting || counts.running || counts.restorable) {
        blockers.push({
          code: 'unknown_items',
          message: '有结果不明的账本项；只能先对账，禁止重提。',
          fix: 'chain.reconcile'
        });
        nextActions.push({
          command: 'chain.reconcile',
          args: { projectId: project.id, runId: run.id },
          why: '只读原任务并写回账本'
        });
      }
      if (run.status === 'paused' && run.pauseReason === 'budget') {
        blockers.push({
          code: 'budget_paused',
          message: '预算超限，本次未提交；需要新授权后再续跑。',
          fix: 'chain.budget.grant → chain.run.resume'
        });
        nextActions.push({
          command: 'chain.budget.grant',
          args: {
            projectId: project.id,
            planId: run.id,
            planRevision: run.planRevision,
            maxRequests: Math.max(
              P.DEFAULT_LIMITS.maxRequests,
              usage.requests + 1,
              run.estimate?.requests || 0
            ),
            maxOutputs: Math.max(
              P.DEFAULT_LIMITS.maxOutputs,
              usage.outputs + 1,
              run.estimate?.outputs || 0
            ),
            minutes: P.DEFAULT_LIMITS.minutes,
            confirm: true
          },
          why: '由桌面用户签发新的预算授权'
        });
        nextActions.push({
          command: 'chain.run.resume',
          args: { projectId: project.id, runId: run.id, confirmPaidExecution: true },
          why: '新授权后继续未完成阶段'
        });
      }
      if (
        ['paused', 'interrupted', 'failed'].includes(run.status) &&
        run.pauseReason !== 'budget'
      ) {
        nextActions.push({
          command: 'chain.run.resume',
          args: { projectId: project.id, runId: run.id, confirmPaidExecution: true },
          why: '续跑会先核对来源与授权'
        });
      }
      if (['planned', 'awaiting_approval'].includes(run.status)) {
        nextActions.push({
          command: 'chain.budget.grant',
          args: {
            projectId: project.id,
            planId: run.id,
            planRevision: run.planRevision,
            maxRequests: P.DEFAULT_LIMITS.maxRequests,
            maxOutputs: P.DEFAULT_LIMITS.maxOutputs,
            minutes: P.DEFAULT_LIMITS.minutes,
            confirm: true
          },
          why: '桌面签发预算授权（助手审批后由服务铸票）'
        });
        nextActions.push({
          command: 'chain.run.start',
          args: {
            projectId: project.id,
            planId: run.id,
            planRevision: run.planRevision,
            requestId: 'start-' + run.id,
            confirmPaidExecution: true
          },
          why: '校验计划哈希与授权后启动'
        });
      }
      if (run.status === 'complete') {
        nextActions.push({
          command: 'chain.deliver',
          args: { projectId: project.id, runId: run.id, kinds: ['script', 'video'] },
          why: '登记交付物'
        });
      }
    } else {
      nextActions.push({
        command: 'chain.plan.prepare',
        args: {
          projectId: project.id,
          profileId: project.chain?.profileId || 'manju',
          expectedRevision: project.revision
        },
        why: '先生成计划；不会调用模型'
      });
    }
    return {
      projectId: project.id,
      revision: project.revision,
      profile: run?.profileId || project.chain?.profileId || null,
      profileVersion: run?.profileVersion || project.chain?.profileVersion || null,
      contentHash: project.contentHash,
      run: run
        ? {
            runId: run.id,
            status: run.status,
            pauseReason: run.pauseReason || null,
            pauseCode: run.pauseCode || null,
            mode: run.mode || 'dry-run',
            stage: run.stage,
            planRevision: run.planRevision,
            planHash: run.planHash,
            updatedAt: run.updatedAt
          }
        : null,
      stages: run && Array.isArray(run.stages) ? run.stages.map(publicStage) : [],
      runs: runs.map((entry) => ({
        runId: entry.id,
        profileId: entry.profileId,
        status: entry.status,
        pauseReason: entry.pauseReason || null,
        mode: entry.mode || 'dry-run',
        updatedAt: entry.updatedAt
      })),
      items: counts,
      budget: {
        grants: grants.slice(0, 20),
        usage: run ? this.ledger.usage(run.id) : { requests: 0, outputs: 0 }
      },
      bindings: isObject(project.chain?.bindings) ? copy(project.chain.bindings) : {},
      narration: project.narration
        ? {
            episodeId: project.narration.episodeId || null,
            style: project.narration.style || null,
            segments: Array.isArray(project.narration.segments)
              ? project.narration.segments.length
              : 0,
            audioAssetId: project.narration.audioAssetId || null,
            updatedAt: project.narration.updatedAt || null
          }
        : null,
      blockers,
      nextActions
    };
  }

  _runGet(args) {
    const project = this._project(args);
    const run = this._findRun(project.id, args.runId);
    const total = this.ledger.itemCounts(run.id).total;
    const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
    const limit =
      Number.isSafeInteger(args.limit) && args.limit > 0
        ? Math.min(args.limit, MAX_ITEMS_PAGE)
        : 100;
    const items = this.ledger.itemsForRun(run.id);
    return this._publicRun(run, { items: items.slice(offset, offset + limit), offset, limit });
  }

  _runList(args) {
    const projectId = args.projectId !== undefined ? identifier(args.projectId) : null;
    if (projectId) this.store._get(projectId);
    const limit =
      Number.isSafeInteger(args.limit) && args.limit > 0 ? Math.min(args.limit, 100) : 20;
    const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
    const runs = this.ledger.listRuns({ projectId, limit, offset });
    return {
      runs: runs.map((run) => {
        const counts = this.ledger.itemCounts(run.id);
        return {
          runId: run.id,
          projectId: run.projectId,
          profileId: run.profileId,
          status: run.status,
          stage: run.stage,
          pauseReason: run.pauseReason || null,
          mode: run.mode || 'dry-run',
          itemCounts: counts,
          createdAt: run.createdAt,
          updatedAt: run.updatedAt,
          completedAt: run.completedAt || null
        };
      }),
      page: { offset, limit }
    };
  }

  /* ---------------- 计划 ---------------- */
  _planPrepare(args) {
    const project = this._project(args);
    this._expected(project, args.expectedRevision);
    const profileId = String(args.profileId || '');
    const profile = P.getProfile(profileId);
    if (!profile) fail('CHAIN_PROFILE_NOT_FOUND', '未知链路 profile；请先 chain.catalog');
    const active = this._activeRun(project.id);
    if (active)
      fail('CHAIN_ACTIVE_RUN_EXISTS', '当前作品已有未完成的链路 run，请先继续或取消', {
        runId: active.id
      });
    const data = this._data(project);
    const scope = this._normalizeScope(project, data, args.scope, profile);
    const options = this._normalizeOptions(profile, args.options);
    const bindings = this._bindings(project, profile);
    const built = this._planCore(project, data, profile, scope, options, bindings);
    const id = crypto.randomUUID();
    const run = createRunData({
      id,
      projectId: project.id,
      requestId: null,
      profile,
      planRevision: 1,
      planHash: built.planHash,
      plan: {
        scope,
        options,
        counts: built.counts,
        sourceSnapshot: built.sourceSnapshot,
        bindings,
        stages: built.stages,
        estimate: built.estimate,
        approval: this._approval(profile, built.estimate)
      },
      mode: 'dry-run'
    });
    this.ledger.insertRun(run);
    return this._planPayload(run);
  }

  _planRevise(args) {
    const project = this._project(args);
    const plan = this._findRun(project.id, args.planId);
    if (!['planned', 'awaiting_approval'].includes(plan.status))
      fail('CHAIN_PLAN_LOCKED', '已有执行记录的 run 不允许修改计划；请取消后重新生成');
    if (Number(args.planRevision) !== plan.planRevision)
      fail('CHAIN_PLAN_CHANGED', `计划已更新到第 ${plan.planRevision} 版，请刷新后重试`);
    if (this.ledger.itemsForRun(plan.id).length)
      fail('CHAIN_PLAN_LOCKED', '计划已有执行项，不能修改');
    const profile = this._profile(plan);
    const data = this._data(project);
    const changes = isObject(args.changes)
      ? args.changes
      : fail('CHAIN_INVALID_ARGUMENTS', 'changes 必须是对象');
    const scope = this._normalizeScope(
      project,
      data,
      changes.scope === undefined ? plan.scope : changes.scope,
      profile
    );
    const options = this._normalizeOptions(
      profile,
      changes.options === undefined ? plan.options : changes.options
    );
    const bindings = this._bindings(project, profile);
    const built = this._planCore(project, data, profile, scope, options, bindings);
    const previousPlanHash = plan.planHash;
    plan.planRevision += 1;
    plan.planHash = built.planHash;
    plan.scope = { all: scope.all === true, episodeIds: [...scope.resolvedEpisodeIds] };
    plan.options = options;
    plan.counts = built.counts;
    plan.sourceSnapshot = built.sourceSnapshot;
    plan.bindings = bindings;
    plan.stages = built.stages.map((stage) => ({
      ...stage,
      status: 'pending',
      progress: { done: 0, total: stage.itemCount },
      engineRef: null,
      reason: null,
      updatedAt: now()
    }));
    plan.estimate = built.estimate;
    plan.approval = this._approval(profile, built.estimate);
    plan.status = 'planned';
    plan.pauseReason = null;
    plan.updatedAt = now();
    pushEvent(plan, {
      at: plan.updatedAt,
      kind: 'plan_revised',
      planRevision: plan.planRevision,
      previousPlanHash
    });
    this.ledger.saveRun(plan);
    return { ...this._planPayload(plan), previousPlanHash };
  }

  _skillBind(args) {
    const project = this._project(args);
    this._expected(project, args.expectedRevision);
    const stageKey = identifier(args.stage, '阶段');
    const profile = P.profileForStage(stageKey);
    if (!profile) fail('CHAIN_STAGE_NOT_FOUND', '未知链路阶段');
    const stageDef = profile.stages.find((stage) => stage.key === stageKey);
    if (!stageDef?.skillSlug) fail('CHAIN_STAGE_NOT_FOUND', '这个阶段没有可绑定的技能');
    const skill = P.SKILLS[stageDef.skillSlug];
    if (!skill || args.skillId !== skill.id)
      fail('CHAIN_SKILL_NOT_FOUND', '技能不存在；请先 chain.catalog');
    if (args.skillVersion !== undefined && args.skillVersion !== skill.version)
      fail('CHAIN_SKILL_VERSION_MISMATCH', '技能版本已变化，请重新读取链路目录', {
        expected: skill.version,
        received: args.skillVersion
      });
    const mode = args.mode === 'references' ? 'references' : 'on-demand';
    const committed = this.store._mutate(args, '绑定链路技能', (p) => {
      const current = isObject(p.chain) ? p.chain : {};
      p.chain = {
        ...current,
        profileId: current.profileId || profile.id,
        profileVersion: current.profileVersion || profile.version,
        bindings: {
          ...(isObject(current.bindings) ? current.bindings : {}),
          [stageKey]: { skillId: skill.id, skillVersion: skill.version, mode }
        },
        updatedAt: now()
      };
    });
    return {
      projectId: project.id,
      revision: committed.revision,
      bindings: copy(committed.chain.bindings),
      params: {
        profileId: committed.chain.profileId,
        stage: stageKey,
        skillId: skill.id,
        skillVersion: skill.version,
        mode
      }
    };
  }

  /* ---------------- 执行 ---------------- */
  _runStart(args, origin) {
    const project = this._project(args);
    this._expected(project, args.expectedRevision);
    const plan = this._findRun(project.id, args.planId);
    const req = requestId(args.requestId);
    const mode = args.mode === undefined ? 'dry-run' : args.mode;
    if (!MODES.includes(mode)) fail('CHAIN_INVALID_ARGUMENTS', 'mode 只支持 dry-run 或 live');
    const startHash = hashJson({
      planId: plan.id,
      planRevision: plan.planRevision,
      planHash: plan.planHash,
      mode
    });
    const existing = this.ledger.findRunByRequestId(project.id, req);
    if (existing) {
      if (existing.start?.argsHash !== startHash)
        fail('CHAIN_IDEMPOTENCY_CONFLICT', '这个请求标识已用于不同参数', { runId: existing.id });
      return this._receipt(existing);
    }
    if (!['planned', 'awaiting_approval'].includes(plan.status))
      fail('CHAIN_RUN_NOT_STARTABLE', '这个计划已经开始执行；请用 chain.run.get 查看');
    if (Number(args.planRevision) !== plan.planRevision)
      fail('CHAIN_PLAN_CHANGED', `计划已更新到第 ${plan.planRevision} 版，请刷新后重试`);
    const data = this._data(project);
    const sourceSnapshot = this._sourceSnapshot(project, data, plan.scope);
    if (sourceSnapshot !== plan.sourceSnapshot)
      fail(
        'CHAIN_SOURCE_CHANGED_REPLAN',
        '来源或分集在计划后已变化；请 chain.plan.revise 后重新授权'
      );
    const grant = this._grantForStart(plan, project, origin, args.authorizationId);
    if (
      mode === 'dry-run' &&
      grant &&
      (plan.estimate.requests > grant.max_requests || plan.estimate.outputs > grant.max_outputs) &&
      origin === 'external'
    )
      fail('CHAIN_BUDGET_EXCEEDED', '预算上限小于本计划估算', {
        estimate: plan.estimate,
        limits: this.budget.limitsOf(grant)
      });
    const profile = this._profile(plan);
    if (mode === 'live' && !profile.liveSupported)
      fail(
        'CHAIN_ENGINE_NOT_WIRED',
        'P0 只有漫剧 profile 接入真实引擎；请使用 dry-run 或等待后续版本'
      );
    const run = plan;
    run.requestId = req;
    run.mode = mode;
    run.start = { requestId: req, argsHash: startHash, mode, at: now() };
    run.engineKind = profile.engineKind;
    this._attachGrant(run, grant);
    this.ledger.transitionRun(run, 'running', { note: 'chain.run.start' });
    run.stage = run.stages[0]?.key || null;
    run.stages.forEach((stage) => {
      stage.status = 'pending';
      stage.progress = { done: 0, total: stage.itemCount };
      stage.reason = null;
    });
    this.ledger.saveRun(run);
    if (mode === 'dry-run') {
      this._pumpDryRun(run, project);
      return this._receipt(run);
    }
    const job = this._startLive(run, project, grant);
    const receipt = this._receipt(run);
    receipt.engineRef = job.id;
    receipt.nextAction = {
      command: 'chain.run.get',
      args: { projectId: run.projectId, runId: run.id },
      why: '真实引擎执行中，读取账本状态'
    };
    return receipt;
  }

  _runPause(args) {
    const project = this._project(args);
    const run = this._findRun(project.id, args.runId);
    if (!['running', 'pausing', 'planned', 'awaiting_approval'].includes(run.status))
      fail('CHAIN_RUN_NOT_ACTIVE', '这个 run 当前没有可暂停的执行');
    if (['planned', 'awaiting_approval'].includes(run.status)) {
      this.ledger.transitionRun(run, 'paused', { reason: 'user', code: 'CHAIN_PAUSED_BY_USER' });
    } else {
      if ((run.mode || 'dry-run') === 'live' && run.engineRef && this.screenplay?.auto?.pause) {
        try {
          this.screenplay.auto.pause({
            projectId: project.id,
            jobId: run.engineRef,
            expectedRevision: project.revision
          });
        } catch (error) {
          fail('CHAIN_ENGINE_PAUSE_FAILED', `未能暂停底层全自动任务：${error.message}`, {
            cause: error.code || null
          });
        }
      }
      this.ledger.transitionRun(run, 'pausing');
      this.ledger.transitionRun(run, 'paused', { reason: 'user', code: 'CHAIN_PAUSED_BY_USER' });
    }
    run.stage = run.stage || run.stages[0]?.key || null;
    this.ledger.saveRun(run);
    return this._receipt(run);
  }

  _runResume(args, origin) {
    const project = this._project(args);
    this._expected(project, args.expectedRevision);
    const run = this._findRun(project.id, args.runId);
    if (!RESUMABLE_RUN_STATUSES.includes(run.status))
      fail('CHAIN_RUN_NOT_RESUMABLE', '这个 run 当前无需继续');
    const unknown = this._unknownItems(run);
    if (unknown.length)
      fail('CHAIN_UNKNOWN_ITEMS', '有结果不明的账本项，必须先 chain.reconcile；不得重复提交', {
        items: unknown.map((item) => item.id)
      });
    const profile = this._profile(run);
    if (run.profileVersion !== P.PROFILE_VERSION)
      fail('CHAIN_PROFILE_CHANGED', 'profile 版本已变化；旧产物保留，请重新生成计划');
    const data = this._data(project);
    const sourceSnapshot = this._sourceSnapshot(project, data, run.scope);
    if (sourceSnapshot !== run.sourceSnapshot)
      fail('CHAIN_SOURCE_CHANGED_REPLAN', '来源已变化；请重新生成计划，已产出保留');
    const grant = this._confirmGrantForResume(run, project, origin, args.authorizationId);
    if ((run.mode || 'dry-run') !== 'dry-run' && (!this.screenplay?.auto || !run.engineRef))
      fail('CHAIN_ENGINE_NOT_WIRED', '真实执行缺少可续跑的引擎记录');
    this._attachGrant(run, grant);
    this.ledger.transitionRun(run, 'running', { note: 'chain.run.resume' });
    run.stage =
      run.stages.find((stage) => stage.status !== 'complete' && stage.status !== 'skipped')?.key ||
      null;
    this.ledger.saveRun(run);
    if ((run.mode || 'dry-run') === 'dry-run') {
      this._pumpDryRun(run, project);
      return this._receipt(run);
    }
    try {
      this.screenplay.auto.resume({
        projectId: project.id,
        jobId: run.engineRef,
        expectedRevision: project.revision
      });
    } catch (error) {
      this.ledger.transitionRun(run, 'failed', {
        reason: 'error',
        code: error.code || 'CHAIN_ENGINE_FAILED'
      });
      run.error = { code: error.code || 'CHAIN_ENGINE_FAILED', message: error.message };
      run.updatedAt = now();
      this.ledger.saveRun(run);
      throw error;
    }
    run.updatedAt = now();
    this.ledger.saveRun(run);
    return this._receipt(run);
  }

  _runCancel(args) {
    const project = this._project(args);
    const run = this._findRun(project.id, args.runId);
    if (TERMINAL_RUN_STATUSES.includes(run.status)) return this._receipt(run);
    if ((run.mode || 'dry-run') === 'live' && run.engineRef && this.screenplay?.auto?.cancel) {
      try {
        this.screenplay.auto.cancel({
          projectId: project.id,
          jobId: run.engineRef,
          expectedRevision: project.revision
        });
      } catch (error) {
        fail('CHAIN_ENGINE_CANCEL_FAILED', `未能取消底层全自动任务：${error.message}`, {
          cause: error.code || null
        });
      }
    }
    this.ledger.transitionRun(run, 'cancelled', { reason: 'user', code: 'CHAIN_CANCELLED' });
    for (const item of this.ledger.itemsForRun(run.id)) {
      if (item.status === 'reserved')
        this.ledger.markCancelled(item, { media: { reason: 'run_cancelled' } });
    }
    run.updatedAt = now();
    this.ledger.saveRun(run);
    return this._receipt(run);
  }

  /* ---------------- 预算 ---------------- */
  _budgetGrant(args, origin) {
    if (origin !== 'desktop') fail('CHAIN_DESKTOP_REQUIRED', '预算授权只能由桌面用户签发。');
    const project = this._project(args);
    const plan = this._findRun(project.id, args.planId);
    // 暂停/中断/失败的 run 允许桌面重新签发授权后续跑（planHash 不变）。
    if (!['planned', 'awaiting_approval', 'paused', 'interrupted', 'failed'].includes(plan.status))
      fail('CHAIN_PLAN_LOCKED', '这个计划已经开始执行，不能再签发新的启动授权');
    if (Number(args.planRevision) !== plan.planRevision)
      fail('CHAIN_PLAN_CHANGED', `计划已更新到第 ${plan.planRevision} 版，请刷新后重试`);
    const profile = this._profile(plan);
    const issued = this.budget.issue({
      projectId: project.id,
      runId: plan.id,
      planHash: plan.planHash,
      maxRequests: args.maxRequests ?? profile.budget.defaults.maxRequests,
      maxOutputs: args.maxOutputs ?? profile.budget.defaults.maxOutputs,
      minutes: args.minutes ?? profile.budget.defaults.minutes,
      budgetCny: args.budgetCny ?? null,
      issuedBy: 'desktop',
      confirm: args.confirm === true
    });
    if (plan.status === 'planned')
      this.ledger.transitionRun(plan, 'awaiting_approval', { code: 'CHAIN_BUDGET_GRANTED' });
    plan.updatedAt = now();
    this.ledger.saveRun(plan);
    return {
      ok: true,
      authorizationId: issued.authorizationId,
      projectId: project.id,
      planId: plan.id,
      planRevision: plan.planRevision,
      planHash: plan.planHash,
      expiresAt: issued.expiresAt,
      limits: {
        maxRequests: issued.maxRequests,
        maxOutputs: issued.maxOutputs,
        minutes: issued.minutes,
        budgetCny: issued.budgetCny
      },
      runId: plan.id
    };
  }

  _budgetList(args) {
    let projectId = null;
    if (args.projectId !== undefined) {
      const project = this._project(args);
      projectId = project.id;
    }
    return { grants: this.budget.list({ projectId, runId: args.runId || null }) };
  }

  _budgetRevoke(args) {
    const authorizationId = String(args.authorizationId || '');
    if (!authorizationId) fail('CHAIN_INVALID_ARGUMENTS', '缺少 authorizationId');
    const revoked = this.budget.revoke(authorizationId);
    return { ok: true, authorizationId, state: revoked.state, revokedAt: revoked.revokedAt };
  }

  /* ---------------- 对账 / 交付 ---------------- */
  _reconcile(args) {
    const project = this._project(args);
    const run = this._findRun(project.id, args.runId);
    const items = this.ledger.reconcile(run, { itemId: args.itemId || null });
    run.updatedAt = now();
    this.ledger.saveRun(run);
    return {
      projectId: project.id,
      runId: run.id,
      items,
      run: { status: run.status, pauseReason: run.pauseReason || null },
      note: '对账只读原任务并写回账本，不发起新提交。'
    };
  }

  _deliverablePath(run, kind) {
    const dir = path.join(this.dataDir, 'chain-deliverables', run.projectId);
    return { dir, file: path.join(dir, `${run.id}-${kind}.txt`) };
  }

  _deliver(args) {
    const project = this._project(args);
    const run = this._findRun(project.id, args.runId);
    const kinds =
      args.kinds === undefined
        ? [...new Set((run.deliverables || []).filter((kind) => DELIVERABLE_KINDS.includes(kind)))]
        : args.kinds;
    if (
      !Array.isArray(kinds) ||
      !kinds.length ||
      kinds.some((kind) => !DELIVERABLE_KINDS.includes(kind))
    )
      fail('CHAIN_INVALID_ARGUMENTS', 'kinds 只支持 audio/script/video 的非空数组');
    const data = this._data(project);
    const items = this.ledger.itemsForRun(run.id);
    const isNarration = ['narration_draft', 'narration_tts'].includes(run.kind);
    const narration = isNarration ? this._narrationForRun(project, run) : null;
    const deliverables = [];
    for (const kind of kinds) {
      if (kind === 'script') {
        const content = isNarration
          ? narration?.segments?.map((segment) => segment.text).join('\n\n')
          : project.documents?.script || S.compose(data.episodes);
        if (!content || !content.trim()) {
          deliverables.push({ kind, available: false, reason: 'run 未产出剧本正文' });
          continue;
        }
        const target = this._deliverablePath(run, 'script');
        fs.mkdirSync(target.dir, { recursive: true });
        const buffer = Buffer.from(content, 'utf8');
        fs.writeFileSync(target.file, buffer);
        deliverables.push({
          kind,
          available: true,
          filePath: target.file,
          bytes: buffer.length,
          sha256: crypto.createHash('sha256').update(buffer).digest('hex')
        });
        continue;
      }
      if (kind === 'audio' && isNarration) {
        const audio = this._narrationAudio(project, narration, run.audioAssetIds);
        deliverables.push(audio.length
          ? { kind, available: true, assetIds: audio.map((asset) => asset.id),
              ...(audio.length === 1 ? { assetId: audio[0].id, sha256: audio[0].sha256 || null } : {}) }
          : { kind, available: false, reason: '当前任务没有完整的已登记配音。' });
        continue;
      }
      const matched = items.filter(
        (item) => item.kind === kind || (kind === 'video' && item.kind === 'assembly')
      );
      const output = matched
        .filter((item) => item.status === 'complete')
        .flatMap((item) => (Array.isArray(item.media?.outputs) ? item.media.outputs : []))
        .find((entry) => entry && (entry.assetId || entry.filePath));
      const assetId = output?.assetId || null;
      if (assetId) {
        const asset = project.assets?.find((entry) => entry.id === assetId);
        deliverables.push({
          kind,
          available: true,
          assetId,
          sha256: asset?.sha256 || output?.sha256 || null,
          durationSec: asset?.duration || output?.durationSec || null
        });
      } else {
        deliverables.push({
          kind,
          available: false,
          reason:
            run.mode === 'dry-run'
              ? 'dry-run 未生成真实媒体；接真实引擎后可用'
              : '账本中还没有这个交付物的完成记录'
        });
      }
    }
    run.deliveries = Array.isArray(run.deliveries) ? run.deliveries : [];
    run.deliveries.push({
      at: now(),
      kinds,
      deliverables: deliverables.map(
        ({ kind, available, assetId, assetIds, filePath, bytes, sha256, reason }) => ({
          kind,
          available,
          assetId: assetId || null,
          ...(assetIds ? { assetIds } : {}),
          filePath: filePath || null,
          bytes: bytes || null,
          sha256: sha256 || null,
          reason: reason || null
        })
      )
    });
    run.updatedAt = now();
    this.ledger.saveRun(run);
    return {
      ok: true,
      projectId: project.id,
      runId: run.id,
      mode: run.mode || 'dry-run',
      deliverables
    };
  }

  /* ---------------- 「说」 ---------------- */
  _narrationForRun(project, run) {
    if (run.kind === 'narration_tts') return run.narrationSnapshot || null;
    if (run.kind !== 'narration_draft') return null;
    const candidate =
      run.candidates?.find((entry) => entry.candidateId === run.selectedCandidateId) ||
      run.candidates?.[0];
    if (!candidate) return null;
    const current = project.narration;
    if (
      project.chain?.narrationRunId === run.id &&
      current?.scriptHash === hashJson(candidate.segments.map((segment) => segment.text))
    ) return current;
    return run.narrationSnapshot || candidate;
  }

  _narrationAudio(project, narration, recordedIds) {
    const ids = recordedIds || narration?.segments?.map((segment) => segment.audioAssetId) || [];
    const selected = ids.some(Boolean) ? ids : narration?.audioAssetId ? [narration.audioAssetId] : [];
    const audio = selected.map((id) => project.assets?.find(
      (asset) => asset.id === id && asset.type === 'audio'
    ));
    return audio.every(Boolean) ? audio : [];
  }

  _rememberNarrationAudio(project, assetIds) {
    project.narration.segments.forEach((segment, index) => {
      segment.audioAssetId = assetIds[index];
      segment.status = 'ready';
    });
    project.narration.audioAssetId = assetIds[0];
    project.narration.updatedAt = now();
    const chain = isObject(project.chain) ? project.chain : {};
    project.chain = { ...chain, updatedAt: now() };
    const draft = chain.narrationRunId && this.ledger.findRun(project.id, chain.narrationRunId);
    if (draft?.kind === 'narration_draft') {
      draft.narrationSnapshot = copy(project.narration);
      this.ledger.saveRun(draft);
    }
  }

  _narrationSource(project, source) {
    if (!isObject(source)) fail('CHAIN_INVALID_ARGUMENTS', 'source 必须是对象');
    const document = source.document;
    if (!['novel', 'article', 'inline'].includes(document))
      fail('CHAIN_INVALID_ARGUMENTS', 'source.document 只支持 novel/article/inline');
    if (document === 'inline') {
      return { document, text: text(source.inlineText, '说书源文', { max: 200000, empty: false }) };
    }
    const content =
      project.documents?.[document] ||
      (project.sourceInput?.document === document ? project.sourceInput?.content : '') ||
      '';
    if (!content.trim())
      fail(
        'CHAIN_SOURCE_MISSING',
        `当前作品还没有可用的${document === 'novel' ? '小说' : '文章'}正文`
      );
    return { document, text: content };
  }

  _segmentNarration(content) {
    const normalized = String(content)
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .trim();
    const sentences = normalized
      .split(/(?<=[。！？!?；;])|\n+/u)
      .map((part) => part.trim())
      .filter(Boolean);
    const segments = [];
    let buffer = '';
    const push = () => {
      const value = buffer.trim();
      if (!value) return;
      const chars = value.length;
      const estSec = Math.max(1, Math.round((chars / CHARS_PER_SECOND) * 10) / 10);
      segments.push({ index: segments.length, text: value, chars, estSec, hook: false });
      buffer = '';
    };
    for (const sentence of sentences.length ? sentences : [normalized]) {
      if ((buffer + sentence).length > NARRATION_SEGMENT_MAX) {
        push();
      }
      buffer += (buffer ? '' : '') + sentence;
      if (buffer.length >= NARRATION_SEGMENT_TARGET) push();
    }
    push();
    for (const segment of segments) {
      segment.hook =
        segment.index === 0 ||
        /突然|竟然|没想到|秘密|死|血|失踪|背叛|真相|最后一次/.test(segment.text.slice(0, 60));
    }
    return segments;
  }

  _narrationDraftStart(args, origin) {
    const project = this._project(args);
    const req = requestId(args.requestId);
    const existing = this.ledger.findRunByRequestId(project.id, req);
    if (existing && existing.kind === 'narration_draft')
      return existing.receipt || this._narrationReceipt(existing);
    if (origin === 'external') {
      if (!args.authorizationId)
        fail(
          'CHAIN_AUTHORIZATION_REQUIRED',
          '外接 Agent 起跑说书稿必须带桌面签发的 authorizationId'
        );
      this.budget.validate({ authorizationId: args.authorizationId, projectId: project.id });
    }
    const style = args.style === undefined ? 'suspense' : args.style;
    if (!['suspense', 'chatty'].includes(style))
      fail('CHAIN_INVALID_ARGUMENTS', 'style 只支持 suspense 或 chatty');
    const source = this._narrationSource(project, args.source);
    if (args.episodeId !== undefined) identifier(args.episodeId, '分集标识');
    const segments = this._segmentNarration(source.text);
    if (!segments.length) fail('CHAIN_SOURCE_MISSING', '来源正文为空，无法生成说书稿');
    const chars = segments.reduce((sum, segment) => sum + segment.chars, 0);
    const candidate = {
      candidateId: crypto.randomUUID(),
      createdAt: now(),
      style,
      sourceDocument: source.document,
      segments,
      chars,
      hookCount: segments.filter((segment) => segment.hook).length,
      estSec: Math.round((chars / CHARS_PER_SECOND) * 10) / 10
    };
    const runId = crypto.randomUUID();
    const record = {
      id: runId,
      projectId: project.id,
      kind: 'narration_draft',
      profileId: 'narrate',
      profileVersion: P.PROFILE_VERSION,
      engineKind: 'narration',
      deliverables: ['script'],
      requestId: req,
      planRevision: 1,
      planHash: null,
      scope: { episodeId: args.episodeId || null },
      options: { style },
      sourceSnapshot: hashJson({ document: source.document, text: source.text }),
      status: 'draft_ready',
      stage: 'draft',
      pauseReason: null,
      mode: 'dry-run',
      candidates: [candidate],
      selectedCandidateId: null,
      events: [{ at: now(), kind: 'narration_draft_ready', candidateId: candidate.candidateId }],
      createdAt: now(),
      updatedAt: now(),
      startedAt: null,
      completedAt: now()
    };
    record.receipt = this._narrationReceipt(record);
    this.ledger.insertRun(record);
    return record.receipt;
  }

  _narrationReceipt(record) {
    const candidate = record.candidates?.[0] || null;
    return {
      ok: true,
      runId: record.id,
      projectId: record.projectId,
      status: record.status,
      mode: record.mode || 'dry-run',
      style: record.options?.style || null,
      chars: candidate?.chars || 0,
      candidates: (record.candidates || []).map((entry) => ({
        candidateId: entry.candidateId,
        chars: entry.chars,
        estSec: entry.estSec,
        hookCount: entry.hookCount,
        segments: copy(entry.segments)
      })),
      nextAction: candidate
        ? {
            command: 'narration.draft.adopt',
            args: {
              projectId: record.projectId,
              runId: record.id,
              candidateId: candidate.candidateId
            },
            why: '采用后才能写回作品说书稿'
          }
        : null
    };
  }

  _narrationDraftAdopt(args) {
    const project = this._project(args);
    const record = this._findRun(project.id, args.runId);
    if (record.kind !== 'narration_draft' || record.status !== 'draft_ready')
      fail('CHAIN_RUN_NOT_ACTIVE', '这个任务不是待采用的说书稿');
    const candidate = (record.candidates || []).find(
      (entry) => entry.candidateId === args.candidateId
    );
    if (!candidate) fail('CHAIN_INVALID_ARGUMENTS', '说书稿候选不存在');
    this._expected(project, args.expectedRevision);
    const committed = this.store._mutate(args, '采用说书稿', (p) => {
      p.narration = {
        episodeId: record.scope?.episodeId || null,
        style: candidate.style,
        sourceDocument: candidate.sourceDocument,
        scriptHash: hashJson(candidate.segments.map((segment) => segment.text)),
        segments: candidate.segments.map((segment) => ({
          index: segment.index,
          text: segment.text,
          estSec: segment.estSec,
          hook: segment.hook,
          audioAssetId: null,
          status: 'ready'
        })),
        updatedAt: now()
      };
      const current = isObject(p.chain) ? p.chain : {};
      p.chain = {
        ...current,
        profileId: 'narrate',
        profileVersion: P.PROFILE_VERSION,
        narrationRunId: record.id,
        updatedAt: now()
      };
    });
    record.status = 'adopted';
    record.selectedCandidateId = candidate.candidateId;
    record.updatedAt = now();
    pushEvent(record, {
      at: record.updatedAt,
      kind: 'narration_adopted',
      candidateId: candidate.candidateId
    });
    this.ledger.saveRun(record);
    return {
      ok: true,
      projectId: project.id,
      revision: committed.revision,
      narration: copy(committed.narration),
      runId: record.id
    };
  }

  async _narrationTtsStart(args, origin) {
    const project = this._project(args);
    if (origin === 'external') {
      if (!args.authorizationId)
        fail('CHAIN_AUTHORIZATION_REQUIRED', '外接 Agent 起跑口播必须带桌面签发的 authorizationId');
      this.budget.validate({ authorizationId: args.authorizationId, projectId: project.id });
    }
    if (
      !project.narration ||
      !Array.isArray(project.narration.segments) ||
      !project.narration.segments.length
    )
      fail('CHAIN_DELIVERABLE_NOT_FOUND', '还没有已采用的说书稿，不能写入口播音频');
    // 1) 外部已生成音频：按段写回（不调用任何 TTS 服务）。
    if (Array.isArray(args.audioAssetIds) && args.audioAssetIds.length) {
      const ids = args.audioAssetIds.map((id) => identifier(id, '音频素材'));
      if (ids.length !== project.narration.segments.length)
        fail('CHAIN_INVALID_ARGUMENTS', 'audioAssetIds 数量必须与说书稿分段数一致');
      const missing = ids.filter(
        (id) => !(project.assets || []).some((asset) => asset.id === id && asset.type === 'audio')
      );
      if (missing.length)
        fail('CHAIN_ASSET_NOT_FOUND', `音频素材不存在或不是音频：${missing.join(',')}`);
      this._expected(project, args.expectedRevision);
      const committed = this.store._mutate(args, '写入口播音频', (p) => {
        this._rememberNarrationAudio(p, ids);
      });
      return {
        ok: true,
        projectId: project.id,
        revision: committed.revision,
        audioAssetIds: ids,
        narration: copy(committed.narration),
        message: '口播音频已按段写回；TTS 由外部通道生成，REIGNIX 只登记素材。'
      };
    }
    // 2) 本地系统 TTS（Windows SAPI）：不需要付费通道/密钥，生成每段 WAV 并登记素材。
    const channelId = args.channelId === undefined ? 'system' : String(args.channelId);
    if (channelId !== 'system')
      return {
        ok: false,
        code: 'CHAIN_TTS_NOT_WIRED',
        unavailable: true,
        projectId: project.id,
        items: [],
        message:
          'P0 内置通道只支持 system（Windows 本机语音）；其他 TTS 通道请先在外部生成音频，再用 audioAssetIds 写回。'
      };
    if (process.platform !== 'win32')
      return {
        ok: false,
        code: 'CHAIN_TTS_UNAVAILABLE',
        unavailable: true,
        projectId: project.id,
        items: [],
        message: 'system TTS 仅支持 Windows 本机语音。'
      };
    const req = requestId(args.requestId);
    if (args.expectedRevision !== undefined) this.store._expected(project, args.expectedRevision);
    const existing = this.ledger.findRunByRequestId(project.id, req);
    if (existing && existing.kind === 'narration_tts')
      return existing.receipt || this._narrationTtsReceipt(existing);
    const targetDir = path.join(this.dataDir, 'narration-audio', project.id);
    fs.mkdirSync(targetDir, { recursive: true });
    const runId = crypto.randomUUID();
    const voice =
      typeof args.voiceId === 'string' && args.voiceId.trim()
        ? args.voiceId.trim().slice(0, 120)
        : '';
    const jobs = project.narration.segments.map((segment, index) => ({
      text: String(segment.text || '').slice(0, 1000),
      file: path.join(targetDir, `${runId}-${index}.wav`)
    }));
    const payload = Buffer.from(JSON.stringify({ voice, jobs }), 'utf8').toString('base64');
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      'if ($p.voice) { try { $s.SelectVoice($p.voice) } catch {} }',
      'foreach ($j in $p.jobs) { $s.SetOutputToWaveFile($j.file); $s.Speak($j.text) }',
      '$s.Dispose()'
    ].join('\r\n');
    const encodedWrapped = Buffer.from(
      [`$payload = $env:REIGNIX_TTS_PAYLOAD`, ...script.split('\r\n')].join('\r\n'),
      'utf16le'
    ).toString('base64');
    const runEnv = { ...process.env, REIGNIX_TTS_PAYLOAD: payload };
    const timeoutMs = Math.max(120000, jobs.length * 60000);
    const cleanupJobs = () => {
      for (const job of jobs) {
        try {
          if (fs.existsSync(job.file)) fs.unlinkSync(job.file);
        } catch {}
      }
    };
    const result = await new Promise((resolve) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedWrapped],
        { env: runEnv, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }
      );
      let stderr = '';
      let settled = false;
      const done = (out) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(out);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        done({ error: new Error('本机语音合成超时'), status: -1, stderr });
      }, timeoutMs);
      child.stderr?.on('data', (chunk) => {
        if (stderr.length < 4096) stderr += chunk.toString('utf8');
      });
      child.once('error', (error) => done({ error, status: -1, stderr }));
      child.once('close', (status) => done({ error: null, status, stderr }));
    });
    if (result.error || result.status !== 0 || jobs.some((job) => !fs.existsSync(job.file))) {
      cleanupJobs();
      return {
        ok: false,
        code: 'CHAIN_TTS_UNAVAILABLE',
        unavailable: true,
        projectId: project.id,
        items: [],
        message: `本机语音合成失败：${result.error?.message || result.stderr.slice(0, 200) || '未生成音频'}`
      };
    }
    let current = this._project({ projectId: project.id });
    const assetIds = [];
    try {
      if (current.narration?.scriptHash !== project.narration.scriptHash ||
          current.chain?.narrationRunId !== project.chain?.narrationRunId)
        fail('CHAIN_NARRATION_CHANGED', '说书稿已切换，旧配音不会写到新的说书稿。');
      for (const job of jobs) {
        current = await this.store.importAssetAsync(project.id, job.file, current.revision);
        const asset = current.assets.at(-1);
        if (!asset) fail('CHAIN_TTS_UNAVAILABLE', '口播音频登记失败');
        assetIds.push(asset.id);
      }
    } finally {
      cleanupJobs();
    }
    const record = {
      id: runId,
      projectId: project.id,
      kind: 'narration_tts',
      profileId: 'narrate',
      profileVersion: P.PROFILE_VERSION,
      engineKind: 'system-tts',
      deliverables: ['audio', 'script'],
      requestId: req,
      planRevision: 1,
      planHash: null,
      scope: { voice },
      options: { channelId: 'system', voices: jobs.length },
      status: 'complete',
      stage: 'tts',
      pauseReason: null,
      mode: 'local',
      audioAssetIds: assetIds,
      createdAt: now(),
      updatedAt: now(),
      completedAt: now()
    };
    record.receipt = this._narrationTtsReceipt(record);
    const committed = this.store._mutate(
      { projectId: project.id, expectedRevision: current.revision },
      '写入口播音频',
      (p) => {
        this._rememberNarrationAudio(p, assetIds);
        record.narrationSnapshot = copy(p.narration);
        this.ledger.insertRun(record);
      }
    );
    return {
      ok: true,
      projectId: project.id,
      revision: committed.revision,
      audioAssetIds: assetIds,
      narration: copy(committed.narration),
      runId,
      mode: 'local',
      message: '已用 Windows 本机语音生成口播音频并登记；可直接 narration.assemble 合成。'
    };
  }

  _narrationTtsReceipt(record) {
    return {
      ok: true,
      runId: record.id,
      projectId: record.projectId,
      status: record.status,
      mode: record.mode,
      audioAssetIds: record.audioAssetIds || [],
      message: '本机口播音频已登记'
    };
  }

  async _narrationAssemble(args) {
    const project = this._project(args);
    const runId = args.narrationRunId
      ? identifier(args.narrationRunId, '说书稿任务')
      : project.chain?.narrationRunId || `narration-${Date.now()}`;
    const run = args.narrationRunId || project.chain?.narrationRunId
      ? this.ledger.findRun(project.id, runId)
      : null;
    if (args.narrationRunId && !run) fail('CHAIN_RUN_NOT_FOUND', '当前作品没有这个说书任务。');
    const narration = run ? this._narrationForRun(project, run) : project.narration;
    if (!narration?.segments?.length)
      fail('CHAIN_DELIVERABLE_NOT_FOUND', '这个任务缺少可核对的说书稿快照。');
    const audio = this._narrationAudio(project, narration, run?.audioAssetIds);
    const estimated = narration.segments.reduce(
      (sum, segment) => sum + Math.max(1.2, Number(segment.estSec) || 0),
      0
    );
    let audioCursor = 0;
    const audioClips = [];
    for (const [index, asset] of audio.entries()) {
      const estimate = audio.length === narration.segments.length
        ? Math.max(1.2, Number(narration.segments[index].estSec) || 0)
        : estimated;
      let actual = asset.duration;
      if ((!Number.isFinite(actual) || actual <= 0) && this.video?.probeFile) {
        try {
          actual = (await this.video.probeFile(this.store.resolveAsset(project.id, asset.id))).duration;
        } catch {
          // The video mixer reports inaccessible files without blocking text delivery.
        }
      }
      const duration = Number.isFinite(actual) && actual > 0
        ? Math.max(0.05, actual)
        : estimate;
      audioClips.push({ assetId: asset.id, start: audioCursor, duration });
      audioCursor += duration;
    }
    const target = this._deliverablePath({ projectId: project.id, id: runId }, 'narration');
    fs.mkdirSync(target.dir, { recursive: true });
    const srt = buildSrt(narration.segments, audioClips);
    const script = narration.segments.map((segment) => segment.text).join('\n\n');
    const srtHash = crypto.createHash('sha256').update(srt).digest('hex');
    const srtFile = target.file.replace(/\.txt$/, `-${srtHash.slice(0, 16)}.srt`);
    const txtFile = target.file;
    const srtBuffer = Buffer.from(srt, 'utf8');
    const txtBuffer = Buffer.from(script, 'utf8');
    fs.writeFileSync(srtFile, srtBuffer);
    fs.writeFileSync(txtFile, txtBuffer);
    const result = {
      ok: true,
      projectId: project.id,
      runId,
      files: [
        {
          kind: 'srt',
          filePath: srtFile,
          bytes: srtBuffer.length,
          sha256: srtHash
        },
        {
          kind: 'script',
          filePath: txtFile,
          bytes: txtBuffer.length,
          sha256: crypto.createHash('sha256').update(txtBuffer).digest('hex')
        }
      ],
      audio: audio.length
        ? { available: true, assetIds: audio.map((asset) => asset.id),
            ...(audio.length === 1 ? { assetId: audio[0].id, filePath: audio[0].filePath || null } : {}) }
        : { available: false, reason: '未生成/未传入口播音频；字幕与脚本已交付' },
      note: '脚本和 SRT 已保存。配音可使用已登记的音频素材，选取静帧后可合成视频。'
    };
    // 可选：有音频 + 静帧图时，用现有 VideoToolkit 合成本集说书视频。
    if (args.visual?.kind === 'stills' && audioClips.length && this.video) {
      try {
        const imageIds = (Array.isArray(args.visual.assetIds) ? args.visual.assetIds : []).map(
          (id) => identifier(id, '画面素材')
        );
        if (!imageIds.length) fail('CHAIN_INVALID_ARGUMENTS', 'visual.kind=stills 需要 assetIds');
        const images = imageIds.map((id) =>
          (project.assets || []).find((asset) => asset.id === id && asset.type === 'image')
        );
        if (images.some((asset) => !asset))
          fail('CHAIN_ASSET_NOT_FOUND', '画面素材不存在或不是图片');
        if (audioClips.length > 60) fail('CHAIN_AUDIO_LIMIT', '每次最多合成 60 段配音，请分集制作。');
        const totalSec = Math.ceil(Math.max(0.5, audioCursor) * 30) / 30;
        const perImage = Math.min(10, Math.max(0.5, totalSec / imageIds.length));
        const still = await this.video.imagesToVideo(
          {
            projectId: project.id,
            assetIds: imageIds,
            duration: perImage,
            resolution: args.visual.ratio === '16:9' ? 'landscape' : 'portrait'
          },
          { timelineDuration: Math.max(totalSec, 0.5 * imageIds.length) }
        );
        const mixed = await this.video.mix({
          projectId: project.id,
          clips: [{ assetId: still.asset.id, duration: totalSec }],
          audioClips,
          width: still.width,
          height: still.height,
          title: '说书稿合成'
        });
        result.media = {
          available: true,
          assetId: mixed.asset.id,
          filePath: mixed.asset.filePath || null,
          durationSec: totalSec,
          stillAssetId: still.asset.id
        };
        result.note = '脚本+SRT 已落盘；已用静帧图+口播合成说书视频。';
      } catch (error) {
        result.media = {
          available: false,
          code: error.code || 'CHAIN_MEDIA_FAILED',
          message: error.message
        };
        result.note = '脚本+SRT 已落盘；音视频合成失败，可稍后重试。';
      }
    }
    return result;
  }

  _narrationGet(args) {
    const project = this._project(args);
    const narration = project.narration || null;
    const segments = Array.isArray(narration?.segments)
      ? narration.segments.map((segment) => ({
          index: segment.index,
          text: segment.text,
          estSec: segment.estSec,
          hook: segment.hook === true,
          audioAssetId: segment.audioAssetId || null,
          status: segment.status || 'ready'
        }))
      : [];
    const drafts = this.ledger.narrationDrafts(project.id).map((record) => {
      const candidate = record.candidates?.[0] || null;
      return {
        runId: record.id,
        status: record.status,
        style: record.options?.style || null,
        chars: candidate?.chars || 0,
        candidateId: candidate?.candidateId || null,
        segments: candidate?.segments?.length || 0,
        createdAt: record.createdAt
      };
    });
    return {
      projectId: project.id,
      revision: project.revision,
      narration: narration
        ? {
            episodeId: narration.episodeId || null,
            style: narration.style || null,
            scriptHash: narration.scriptHash || null,
            updatedAt: narration.updatedAt || null
          }
        : null,
      segments,
      drafts,
      deliverable: narration?.audioAssetId
        ? { kind: 'audio', assetId: narration.audioAssetId, available: true }
        : {
            kind: 'audio',
            available: false,
            reason: '尚未生成口播音频（可 narration.tts.start 本机生成或外部 audioAssetIds 写回）'
          },
      nextAction: narration
        ? {
            command: 'narration.assemble',
            args: { projectId: project.id, visual: { kind: 'none' } },
            why: '交付说书稿脚本与字幕；有音频/静帧可再合成说书视频'
          }
        : {
            command: 'narration.draft.start',
            args: { projectId: project.id },
            why: '先生成说书稿候选'
          }
    };
  }

  /* ---------------- 画布（P0 只读 + 资产投影） ---------------- */
  async _canvasControl(args) {
    const project = this._project(args);
    const action = args.action === undefined ? 'read' : args.action;
    if (!['read', 'edit', 'undo', 'run', 'assets'].includes(action))
      fail('CHAIN_INVALID_ARGUMENTS', 'action 只支持 read/edit/undo/run/assets');
    if (action === 'read') {
      if (this.canvas?.execute) {
        const result = await this.canvas.execute('canvas.get', { projectId: project.id });
        return {
          revision: result.revision,
          operationId: null,
          canvas: result.canvas,
          created: [],
          removed: [],
          edges: [],
          warnings: []
        };
      }
      return {
        revision: project.revision,
        operationId: null,
        canvas: copy(project.canvas),
        created: [],
        removed: [],
        edges: [],
        warnings: []
      };
    }
    if (action === 'assets') {
      return {
        revision: project.revision,
        operationId: null,
        assets: (project.assets || []).map((asset) => ({
          id: asset.id,
          type: asset.type,
          name: asset.name || '',
          category: asset.category || null
        })),
        warnings: []
      };
    }
    if (action === 'edit') return this._canvasBatchEdit(args, project);
    if (action === 'undo') return this._canvasUndo(args, project);
    if (action === 'run') return this._canvasRunPlan(args, project);
    fail('CHAIN_INVALID_ARGUMENTS', '不支持的画布 action');
  }

  _canvasRunPlan(args, project) {
    const mode = args.mode === undefined ? 'dry-run' : String(args.mode);
    if (!['dry-run', 'live'].includes(mode))
      fail('CHAIN_INVALID_ARGUMENTS', 'run 的 mode 只支持 dry-run 或 live');
    if (mode === 'live')
      fail(
        'CHAIN_CANVAS_RUN_NOT_WIRED',
        '画布批量付费生成（live）属 P3；P0 只出批量计划，不调用供应商'
      );
    const nodes = Array.isArray(project.canvas?.nodes) ? project.canvas.nodes : [];
    const ids =
      args.nodeIds === undefined
        ? nodes.map((node) => node.id)
        : Array.isArray(args.nodeIds)
          ? args.nodeIds.map((id) => identifier(id, '画布节点'))
          : fail('CHAIN_INVALID_ARGUMENTS', 'nodeIds 需要数组');
    if (!ids.length) fail('CHAIN_INVALID_ARGUMENTS', '画布没有可批量生成的节点');
    if (ids.length > 100) fail('CHAIN_INVALID_ARGUMENTS', '一次最多计划 100 个节点');
    if (new Set(ids).size !== ids.length) fail('CHAIN_INVALID_ARGUMENTS', 'nodeIds 不能重复');
    const nodeTypes = require('./catalog.cjs').nodeTypes;
    const allowed = new Set(nodeTypes.map((type) => type.key));
    const items = ids.map((nodeId) => {
      const node = nodes.find((entry) => entry.id === nodeId);
      if (!node) fail('CHAIN_NOT_FOUND', `画布节点不存在：${nodeId}`);
      if (!allowed.has(node.type))
        fail('CHAIN_INVALID_ARGUMENTS', `未知画布节点类型：${node.type}`);
      const hasPrompt = Boolean(
        (node.generation && node.generation.prompt) ||
          node.textGeneration?.prompt ||
          String(node.content || '').trim()
      );
      return {
        nodeId,
        type: node.type,
        title: node.title || '',
        hasPrompt,
        mode: node.type === 'text' ? 'text' : node.type === 'image' ? 'image' : 'media',
        assetId: node.refId || null
      };
    });
    const estimate = {
      nodes: items.length,
      text: items.filter((item) => item.mode === 'text').length,
      image: items.filter((item) => item.mode === 'image').length,
      media: items.filter((item) => item.mode === 'media').length
    };
    return {
      ok: true,
      mode,
      planId: crypto.randomUUID(),
      projectId: project.id,
      revision: project.revision,
      items,
      estimate,
      requiresApproval: true,
      note: '这是批量生成计划，不调用供应商；确认后走链路预算/审批再执行（live 属 P3）。',
      nextAction: {
        command: 'chain.plan.prepare',
        args: { projectId: project.id, profileId: 'manju' },
        why: '把画布批量生成并入链路计划与预算'
      },
      warnings: []
    };
  }

  _canvasBatchEdit(args, project) {
    const operations = args.operations;
    if (!Array.isArray(operations) || !operations.length || operations.length > 100)
      fail('CHAIN_INVALID_ARGUMENTS', 'operations 需要 1–100 个批量操作');
    const nodeTypes = require('./catalog.cjs').nodeTypes;
    const allowedNodeTypes = new Set(nodeTypes.map((type) => type.key));
    const allowedPatch = new Set([
      'title',
      'x',
      'y',
      'width',
      'height',
      'content',
      'refId',
      'parentId',
      'memberIds',
      'generation',
      'textGeneration',
      'assetRole',
      'finalOptions'
    ]);
    const created = [];
    const removed = [];
    const edges = [];
    let operationId = null;
    const committed = this.store._mutate(
      { projectId: project.id, expectedRevision: args.expectedRevision },
      '链路画布批量编辑',
      (p) => {
        if (!isObject(p.canvas))
          p.canvas = { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };
        const canvas = copy(p.canvas);
        if (!Array.isArray(canvas.nodes)) canvas.nodes = [];
        if (!Array.isArray(canvas.edges)) canvas.edges = [];
        const before = copy(canvas);
        for (const operation of operations) {
          const op = String(operation?.op || '');
          if (op === 'create') {
            const node = copy(operation.node);
            if (!isObject(node)) fail('CHAIN_INVALID_ARGUMENTS', 'create 需要 node 对象');
            if (node.id === undefined) node.id = crypto.randomUUID();
            if (typeof node.id !== 'string' || !node.id)
              fail('CHAIN_INVALID_ARGUMENTS', 'create 节点标识不能为空');
            identifier(node.id, '画布节点');
            if (canvas.nodes.some((entry) => entry.id === node.id))
              fail('CHAIN_INVALID_ARGUMENTS', 'create 节点标识重复或无效');
            if (!allowedNodeTypes.has(node.type))
              fail('CHAIN_INVALID_ARGUMENTS', `未知画布节点类型：${String(node.type)}`);
            node.x ??= 0;
            node.y ??= 0;
            node.content ??= '';
            node.title ??= nodeTypes.find((type) => type.key === node.type)?.title || '';
            canvas.nodes.push(node);
            created.push({ ref: operation.ref || node.id, id: node.id });
          } else if (op === 'update') {
            const node = canvas.nodes.find((entry) => entry.id === operation.nodeId);
            if (!node) fail('CHAIN_NOT_FOUND', `画布节点不存在：${String(operation.nodeId)}`);
            const patch = copy(operation.patch);
            if (!isObject(patch) || Object.keys(patch).some((key) => !allowedPatch.has(key)))
              fail('CHAIN_INVALID_ARGUMENTS', 'update 只能修改节点内容/位置/来源/生成参数');
            for (const [key, value] of Object.entries(patch)) {
              if (value === null && !['title', 'x', 'y', 'content'].includes(key)) delete node[key];
              else node[key] = value;
            }
          } else if (op === 'remove') {
            const ids = operation.nodeIds ?? [operation.nodeId];
            if (!Array.isArray(ids) || !ids.length || ids.length > 2000)
              fail('CHAIN_INVALID_ARGUMENTS', 'remove 需要 1–2000 个节点');
            const set = new Set(ids.map((id) => identifier(id, '画布节点')));
            for (const id of set) {
              if (!canvas.nodes.some((entry) => entry.id === id))
                fail('CHAIN_NOT_FOUND', `画布节点不存在：${id}`);
            }
            canvas.nodes = canvas.nodes.filter((entry) => !set.has(entry.id));
            canvas.edges = canvas.edges.filter(
              (edge) => !set.has(edge.source) && !set.has(edge.target)
            );
            for (const node of canvas.nodes) {
              if (set.has(node.parentId)) delete node.parentId;
              if (Array.isArray(node.memberIds))
                node.memberIds = node.memberIds.filter((id) => !set.has(id));
            }
            removed.push(...set);
          } else if (op === 'connect') {
            const source = identifier(operation.source, '源节点');
            const target = identifier(operation.target, '目标节点');
            if (source === target) fail('CHAIN_INVALID_ARGUMENTS', '画布连线不能自连');
            if (
              !canvas.nodes.some((entry) => entry.id === source) ||
              !canvas.nodes.some((entry) => entry.id === target)
            )
              fail('CHAIN_NOT_FOUND', '画布连线引用了不存在的节点');
            if (canvas.edges.some((edge) => edge.source === source && edge.target === target))
              fail('CHAIN_INVALID_ARGUMENTS', '画布连线重复');
            const edge = { id: crypto.randomUUID(), source, target };
            canvas.edges.push(edge);
            edges.push(edge);
          } else if (op === 'disconnect') {
            const edgeId = identifier(operation.edgeId, '画布连线');
            if (!canvas.edges.some((edge) => edge.id === edgeId))
              fail('CHAIN_NOT_FOUND', `画布连线不存在：${edgeId}`);
            canvas.edges = canvas.edges.filter((edge) => edge.id !== edgeId);
            removed.push(edgeId);
          } else {
            fail('CHAIN_INVALID_ARGUMENTS', `不支持的画布操作：${op}`);
          }
        }
        if (canvas.nodes.length > 2000 || canvas.edges.length > 8000)
          fail('CHAIN_INVALID_ARGUMENTS', '画布节点/连线超过上限（2000/8000）');
        // 复用 StudioStore 的画布规范化/校验（节点字段、类型兼容、环、分组等），非法整批回滚。
        p.canvas = this.store._canvas(p, canvas);
        operationId = crypto.randomUUID();
        const chain = isObject(p.chain) ? p.chain : {};
        p.chain = { ...chain, canvasUndo: { canvas: before, at: now() } };
      }
    );
    return {
      revision: committed.revision,
      operationId,
      created,
      removed,
      edges,
      warnings: []
    };
  }

  _canvasUndo(args, project) {
    const undo = isObject(project.chain) ? project.chain.canvasUndo : null;
    if (!isObject(undo) || !isObject(undo.canvas))
      fail('CHAIN_NOT_FOUND', '没有可撤销的画布批量编辑');
    const committed = this.store._mutate(
      { projectId: project.id, expectedRevision: args.expectedRevision },
      '撤销画布批量编辑',
      (p) => {
        p.canvas = copy(undo.canvas);
        const chain = isObject(p.chain) ? p.chain : {};
        delete chain.canvasUndo;
        p.chain = chain;
      }
    );
    return {
      revision: committed.revision,
      operationId: crypto.randomUUID(),
      canvas: copy(committed.canvas),
      undoneAt: undo.at || null,
      warnings: []
    };
  }
}

function profileTextLength(project, data, selected) {
  const episodes = selected?.length
    ? data.episodes.filter((episode) => selected.includes(episode.id))
    : data.episodes;
  const content = episodes.map((episode) => episode.content).join('\n');
  return content.length;
}

module.exports = {
  ChainService,
  COMMANDS,
  READ_ONLY,
  PAID,
  CONFIRM_REQUIRED,
  DESKTOP_ONLY,
  ASSISTANT_COMMANDS,
  MODES,
  DELIVERABLE_KINDS
};
