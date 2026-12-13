'use strict';

// 链路账本与状态机（spec/13 §5.1 §5.3 §5.4）。
// run/stage/item 三级；run 与计划共用 chain_runs（status='planned' 的行就是计划）。
// 本模块只读写 chain_* 三表，不碰作品正文；执行编排在 chain-service.cjs。
//
// 纪律：
// - unknown/restorable 只允许 reconcile 恢复，绝不自动重提；
// - 同一 attempt 换参数抛 CHAIN_ATTEMPT_CONFLICT；
// - 重启恢复由 chain-schema.recoverChainRuns 完成（host 启动时调用）。

const crypto = require('node:crypto');
const { installChainSchema } = require('./chain-schema.cjs');

function fail(code, message, details) {
  const error = Object.assign(new Error(message), { code });
  if (details !== undefined) error.details = details;
  throw error;
}

const now = () => new Date().toISOString();

function canonicalJson(value) {
  function stringify(item) {
    if (item === null) return 'null';
    if (typeof item === 'boolean') return item ? 'true' : 'false';
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) fail('CHAIN_INTERNAL', '哈希输入必须是有限数字');
      return JSON.stringify(item);
    }
    if (typeof item === 'string') return JSON.stringify(item);
    if (Array.isArray(item)) return '[' + item.map(stringify).join(',') + ']';
    if (item && typeof item === 'object') {
      return (
        '{' +
        Object.keys(item)
          .sort()
          .map((key) => JSON.stringify(key) + ':' + stringify(item[key]))
          .join(',') +
        '}'
      );
    }
    fail('CHAIN_INTERNAL', '哈希输入包含不支持的类型');
  }
  return stringify(value);
}
const hashJson = (value) => crypto.createHash('sha256').update(canonicalJson(value)).digest('hex');

const RUN_STATUSES = Object.freeze([
  'planned',
  'awaiting_approval',
  'running',
  'pausing',
  'paused',
  'interrupted',
  'complete',
  'failed',
  'cancelled',
  'expired',
  'draft_ready'
]);
const ACTIVE_RUN_STATUSES = Object.freeze([
  'planned',
  'awaiting_approval',
  'running',
  'pausing',
  'paused',
  'interrupted'
]);
const TERMINAL_RUN_STATUSES = Object.freeze(['complete', 'failed', 'cancelled', 'expired']);
const RESUMABLE_RUN_STATUSES = Object.freeze(['paused', 'interrupted', 'failed']);
const STAGE_STATUSES = Object.freeze([
  'pending',
  'ready',
  'running',
  'complete',
  'failed',
  'skipped',
  'stale'
]);
const ITEM_STATUSES = Object.freeze([
  'reserved',
  'submitting',
  'running',
  'unknown',
  'restorable',
  'complete',
  'failed',
  'cancelled'
]);
const PAUSE_REASONS = Object.freeze([
  'budget',
  'approval',
  'source_changed',
  'profile_changed',
  'restart',
  'user',
  'error'
]);
const RUN_TRANSITIONS = Object.freeze({
  planned: ['awaiting_approval', 'running', 'paused', 'cancelled', 'expired'],
  awaiting_approval: ['running', 'paused', 'cancelled', 'expired'],
  running: ['pausing', 'paused', 'complete', 'failed', 'interrupted', 'cancelled'],
  pausing: ['paused', 'failed', 'interrupted', 'cancelled'],
  paused: ['running', 'cancelled', 'expired'],
  interrupted: ['running', 'cancelled'],
  failed: ['running', 'cancelled'],
  complete: [],
  cancelled: [],
  expired: [],
  draft_ready: ['cancelled']
});
const ITEM_TRANSITIONS = Object.freeze({
  reserved: ['submitting', 'running', 'complete', 'unknown', 'failed', 'cancelled'],
  submitting: ['running', 'complete', 'unknown', 'failed'],
  running: ['complete', 'failed', 'unknown'],
  unknown: ['restorable', 'complete', 'failed', 'cancelled'],
  restorable: ['complete', 'failed', 'cancelled'],
  complete: [],
  failed: ['reserved'],
  cancelled: []
});

function canTransition(table, from, to) {
  return Array.isArray(table[from]) && table[from].includes(to);
}
function assertTransition(table, from, to, label) {
  if (!canTransition(table, from, to))
    fail('CHAIN_STATE_INVALID', `${label} 状态迁移非法：${from} -> ${to}`, { from, to });
}

const EVENT_CAP = 200;
function pushEvent(owner, event) {
  if (!Array.isArray(owner.events)) owner.events = [];
  owner.events.push(event);
  if (owner.events.length > EVENT_CAP) owner.events.splice(0, owner.events.length - EVENT_CAP);
}

function createRunData({
  id,
  projectId,
  requestId = null,
  profile,
  planRevision,
  planHash,
  plan,
  mode = 'dry-run',
  at = null
}) {
  const stamp = at || now();
  const stages = plan.stages.map((item) => ({
    ...item,
    status: 'pending',
    progress: { done: 0, total: item.itemCount },
    engineRef: null,
    reason: null,
    updatedAt: stamp
  }));
  return {
    id,
    projectId,
    requestId,
    profileId: profile.id,
    profileVersion: profile.version,
    engineKind: profile.engineKind,
    planRevision,
    planHash,
    status: 'planned',
    stage: stages[0] ? stages[0].key : null,
    pauseReason: null,
    pauseCode: null,
    mode,
    scope: plan.scope,
    options: plan.options,
    counts: plan.counts,
    sourceSnapshot: plan.sourceSnapshot,
    bindings: plan.bindings,
    estimate: plan.estimate,
    approval: plan.approval,
    stages,
    engineRef: null,
    authorizationId: null,
    budget: null,
    start: null,
    deliverables: [...profile.deliverables],
    deliveries: [],
    error: null,
    events: [{ at: stamp, kind: 'plan_prepared', status: 'planned', planRevision }],
    createdAt: stamp,
    updatedAt: stamp,
    startedAt: null,
    completedAt: null
  };
}

function runRow(run) {
  return {
    id: run.id,
    projectId: run.projectId,
    profile: run.profileId,
    status: run.status,
    stage: run.stage || null,
    pauseReason: run.pauseReason || null,
    planHash: run.planHash || null,
    revision: Number.isSafeInteger(run.planRevision) ? run.planRevision : 1,
    json: run,
    startedAt: run.startedAt || null,
    updatedAt: run.updatedAt || now()
  };
}

function parseRow(row) {
  if (!row) return null;
  let data = {};
  try {
    data = JSON.parse(row.json);
  } catch {
    data = {};
  }
  return {
    ...data,
    id: row.id,
    projectId: row.project_id,
    profileId: row.profile,
    status: row.status,
    stage: row.stage,
    pauseReason: row.pause_reason,
    planHash: row.plan_hash,
    planRevision: row.revision,
    startedAt: row.started_at,
    updatedAt: row.updated_at
  };
}

function parseItem(row) {
  if (!row) return null;
  let media = {};
  try {
    media = JSON.parse(row.media_json || '{}');
  } catch {
    media = {};
  }
  return {
    id: row.id,
    runId: row.run_id,
    stage: row.stage,
    targetId: row.target_id,
    kind: row.kind,
    status: row.status,
    provider: row.provider,
    taskId: row.task_id,
    idempotencyKey: row.idempotency_key,
    snapshotHash: row.snapshot_hash,
    media,
    updatedAt: row.updated_at
  };
}

class ChainLedger {
  constructor({ store, clock = null }) {
    if (!store || !store.db) fail('CHAIN_INTERNAL', '链路账本需要 StudioStore');
    this.store = store;
    this.db = store.db;
    this.clock = clock;
    installChainSchema(this.db);
  }

  nowIso() {
    return this.clock?.nowIso?.() || now();
  }

  /* ---------------- run ---------------- */
  insertRun(run) {
    run.updatedAt = run.updatedAt || this.nowIso();
    const row = runRow(run);
    this.db
      .prepare(
        `INSERT INTO chain_runs(id,project_id,profile,status,stage,pause_reason,plan_hash,revision,json,started_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id,profile=excluded.profile,status=excluded.status,
           stage=excluded.stage,pause_reason=excluded.pause_reason,plan_hash=excluded.plan_hash,revision=excluded.revision,
           json=excluded.json,started_at=excluded.started_at,updated_at=excluded.updated_at`
      )
      .run(
        row.id,
        row.projectId,
        row.profile,
        row.status,
        row.stage,
        row.pauseReason,
        row.planHash,
        row.revision,
        JSON.stringify(row.json),
        row.startedAt,
        row.updatedAt
      );
    return run;
  }

  saveRun(run) {
    return this.insertRun(run);
  }

  getRun(runId) {
    return parseRow(
      this.db.prepare('SELECT * FROM chain_runs WHERE id=?').get(String(runId || ''))
    );
  }

  findRun(projectId, runId) {
    return parseRow(
      this.db
        .prepare('SELECT * FROM chain_runs WHERE id=? AND project_id=?')
        .get(String(runId || ''), String(projectId || ''))
    );
  }

  findRunByRequestId(projectId, requestId) {
    return parseRow(
      this.db
        .prepare(
          "SELECT * FROM chain_runs WHERE project_id=? AND json_extract(json,'$.requestId')=? ORDER BY rowid DESC LIMIT 1"
        )
        .get(String(projectId || ''), String(requestId || ''))
    );
  }

  runsForProject(projectId, { limit = 50, offset = 0, includeDrafts = false } = {}) {
    const rows = this.db
      .prepare(
        `SELECT * FROM chain_runs WHERE project_id=? ${
          includeDrafts ? '' : "AND json_extract(json,'$.kind') IS NOT 'narration_draft'"
        } ORDER BY rowid DESC LIMIT ? OFFSET ?`
      )
      .all(String(projectId || ''), Math.min(Math.max(limit, 1), 200), Math.max(offset, 0));
    return rows.map(parseRow);
  }

  listRuns({ projectId = null, limit = 50, offset = 0 } = {}) {
    const rows = this.db
      .prepare(
        `SELECT * FROM chain_runs WHERE (${
          projectId ? 'project_id=?' : '1=1'
        }) AND json_extract(json,'$.kind') IS NOT 'narration_draft' ORDER BY rowid DESC LIMIT ? OFFSET ?`
      )
      .all(
        ...(projectId ? [String(projectId)] : []),
        Math.min(Math.max(limit, 1), 200),
        Math.max(offset, 0)
      );
    return rows.map(parseRow);
  }

  activeRun(projectId) {
    const row = this.db
      .prepare(
        `SELECT * FROM chain_runs WHERE project_id=? AND status IN (${ACTIVE_RUN_STATUSES.map(
          () => '?'
        ).join(',')}) ORDER BY rowid DESC LIMIT 1`
      )
      .get(String(projectId || ''), ...ACTIVE_RUN_STATUSES);
    return parseRow(row);
  }

  narrationDrafts(projectId, { limit = 20 } = {}) {
    const rows = this.db
      .prepare(
        `SELECT * FROM chain_runs WHERE project_id=? AND json_extract(json,'$.kind')='narration_draft'
         ORDER BY rowid DESC LIMIT ?`
      )
      .all(String(projectId || ''), Math.min(Math.max(limit, 1), 100));
    return rows.map(parseRow);
  }

  transitionRun(run, to, { reason = null, code = null } = {}) {
    const from = run.status;
    if (from === to) return run;
    assertTransition(RUN_TRANSITIONS, from, to, `run ${run.id}`);
    const at = this.nowIso();
    run.status = to;
    run.updatedAt = at;
    if (to === 'pausing' || to === 'paused') {
      run.pauseReason = reason;
      run.pauseCode = code;
    }
    if (to === 'running') {
      run.pauseReason = null;
      run.pauseCode = null;
      run.startedAt ||= at;
    }
    if (TERMINAL_RUN_STATUSES.includes(to)) run.completedAt = at;
    pushEvent(run, { at, kind: 'run_status', from, to, reason, code });
    return run;
  }

  /* ---------------- item ---------------- */
  getItem(itemId) {
    return parseItem(
      this.db.prepare('SELECT * FROM chain_items WHERE id=?').get(String(itemId || ''))
    );
  }

  findItemByIdempotencyKey(key) {
    if (!key) return null;
    return parseItem(
      this.db
        .prepare('SELECT * FROM chain_items WHERE idempotency_key=? ORDER BY rowid DESC LIMIT 1')
        .get(String(key))
    );
  }

  itemsForRun(runId) {
    return this.db
      .prepare('SELECT * FROM chain_items WHERE run_id=? ORDER BY rowid ASC')
      .all(String(runId || ''))
      .map(parseItem);
  }

  saveItem(item) {
    this.db
      .prepare(
        `INSERT INTO chain_items(id,run_id,stage,target_id,kind,status,provider,task_id,idempotency_key,snapshot_hash,media_json,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET run_id=excluded.run_id,stage=excluded.stage,target_id=excluded.target_id,kind=excluded.kind,
           status=excluded.status,provider=excluded.provider,task_id=excluded.task_id,idempotency_key=excluded.idempotency_key,
           snapshot_hash=excluded.snapshot_hash,media_json=excluded.media_json,updated_at=excluded.updated_at`
      )
      .run(
        item.id,
        item.runId,
        item.stage,
        item.targetId || null,
        item.kind,
        item.status,
        item.provider || null,
        item.taskId || null,
        item.idempotencyKey || null,
        item.snapshotHash || null,
        JSON.stringify(item.media || {}),
        item.updatedAt || this.nowIso()
      );
    return item;
  }

  reserveItem(run, stageKey, spec) {
    const at = this.nowIso();
    const snapshotHash = hashJson({
      schema: 'reignix.chain.item.v1',
      kind: spec.kind,
      stage: stageKey,
      targetId: spec.targetId || null,
      params: spec.params || {},
      sourceSnapshot: run.sourceSnapshot || null
    });
    const existing = this.findItemByIdempotencyKey(spec.idempotencyKey);
    if (existing) {
      if (existing.snapshotHash !== snapshotHash)
        fail(
          'CHAIN_ATTEMPT_CONFLICT',
          `同一 attempt 参数已变，拒绝重提交：${spec.idempotencyKey || ''}`,
          {
            itemId: existing.id
          }
        );
      return existing;
    }
    const item = {
      id: crypto.randomUUID(),
      runId: run.id,
      stage: stageKey,
      targetId: spec.targetId || null,
      kind: spec.kind,
      status: 'reserved',
      provider: spec.provider || null,
      taskId: null,
      idempotencyKey: spec.idempotencyKey || null,
      snapshotHash,
      media: { estimate: spec.estimate || { requests: 0, outputs: 0 } },
      updatedAt: at
    };
    this.saveItem(item);
    return item;
  }

  transitionItem(item, to, { media = null, taskId = null, provider = null } = {}) {
    const from = item.status;
    if (from !== to) assertTransition(ITEM_TRANSITIONS, from, to, `item ${item.id}`);
    item.status = to;
    item.updatedAt = this.nowIso();
    if (taskId !== null) item.taskId = taskId;
    if (provider !== null) item.provider = provider;
    if (media) item.media = { ...(item.media || {}), ...media };
    this.saveItem(item);
    return item;
  }

  markComplete(item, { media = null, provider = null } = {}) {
    return this.transitionItem(item, 'complete', { media, provider });
  }

  markCancelled(item, { media = null } = {}) {
    return this.transitionItem(item, 'cancelled', { media });
  }

  itemCounts(runId) {
    const counts = {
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
    for (const item of this.itemsForRun(runId)) {
      if (counts[item.status] === undefined) counts[item.status] = 0;
      counts[item.status] += 1;
      counts.total += 1;
    }
    return counts;
  }

  // E3/E4 用量：只有 failed/cancelled 不消耗预算；unknown 视为可能已扣费（不重复计）。
  usage(runId) {
    let requests = 0;
    let outputs = 0;
    for (const item of this.itemsForRun(runId)) {
      if (item.status === 'failed' || item.status === 'cancelled') continue;
      requests += Math.max(0, item.media?.estimate?.requests ?? 0);
      outputs += Math.max(0, item.media?.estimate?.outputs ?? 0);
    }
    return { requests, outputs };
  }

  // 对账（spec/13 §5.4 规则 5）：只读既有 item 的远端记录，写回 chain_items，绝不发起新提交。
  reconcile(run, { itemId = null } = {}) {
    const target = itemId ? this.getItem(itemId) : null;
    if (itemId && (!target || target.runId !== run.id))
      fail('CHAIN_ITEM_NOT_FOUND', '当前链路没有这个账本项');
    const candidates = target
      ? [target]
      : this.itemsForRun(run.id).filter((item) =>
          ['submitting', 'running', 'unknown', 'restorable'].includes(item.status)
        );
    const results = [];
    for (const item of candidates) {
      const before = item.status;
      const remote = item.media?.remote || null;
      let action = 'no_remote_record';
      let remoteMayContinue = true;
      if (remote && remote.status === 'complete') {
        if (!['unknown', 'restorable', 'complete'].includes(item.status))
          this.transitionItem(item, 'unknown', { media: { reason: 'reconcile_unknown_first' } });
        if (item.status === 'unknown') this.transitionItem(item, 'restorable');
        if (item.status === 'restorable') {
          const outputs = Array.isArray(remote.outputs) ? remote.outputs : [];
          this.markComplete(item, {
            media: {
              outputs,
              reconciled: true,
              remoteMayContinue: false,
              assetId: outputs[0]?.assetId || null
            }
          });
          action = 'restored';
          remoteMayContinue = false;
        }
      } else if (remote && remote.status === 'failed') {
        if (['submitting', 'running'].includes(item.status)) this.transitionItem(item, 'unknown');
        if (['unknown', 'restorable'].includes(item.status)) {
          this.transitionItem(item, 'failed', {
            media: {
              failure: {
                code: remote.code || 'CHAIN_REMOTE_FAILED',
                message: remote.message || null
              }
            }
          });
          action = 'failed_from_remote';
          remoteMayContinue = false;
        }
      } else if (remote && ['running', 'submitting'].includes(remote.status)) {
        action = 'remote_may_continue';
      }
      results.push({
        itemId: item.id,
        stage: item.stage,
        before,
        after: item.status,
        action,
        remoteMayContinue,
        engineRef: item.taskId
      });
    }
    return results;
  }
}

module.exports = {
  ChainLedger,
  fail,
  canonicalJson,
  hashJson,
  now,
  RUN_STATUSES,
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  RESUMABLE_RUN_STATUSES,
  STAGE_STATUSES,
  ITEM_STATUSES,
  PAUSE_REASONS,
  RUN_TRANSITIONS,
  ITEM_TRANSITIONS,
  createRunData,
  pushEvent
};
