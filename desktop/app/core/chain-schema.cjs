'use strict';

// Agent 原生漫剧链路（spec/13）的数据层。
// 只新增三张表，幂等建表；不改动既有作品表结构。
// - chain_runs：一次链路的聚合事实 + 计划快照（status='planned' 时同一行就是计划）
// - chain_items：最小计费/对账单位（text/image/video/tts/assembly）
// - chain_budget_grants：桌面签发的预算授权票据（计划哈希 + 次数/产物/分钟/期限）
//
// 启动恢复（spec/13 §5.4 规则 1）：
// - run running/pausing -> interrupted（pause_reason='restart'），不自动续跑
// - item submitting/running -> unknown（结果未知，只能 chain.reconcile，永不自动重提）
// - item reserved -> cancelled（尚未提交，不能在新进程中补提交）

const TABLE_STATEMENTS = `
  CREATE TABLE IF NOT EXISTS chain_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    profile TEXT NOT NULL,
    status TEXT NOT NULL,
    stage TEXT,
    pause_reason TEXT,
    plan_hash TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    json TEXT NOT NULL,
    started_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chain_items (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    stage TEXT NOT NULL,
    target_id TEXT,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    provider TEXT,
    task_id TEXT,
    idempotency_key TEXT,
    snapshot_hash TEXT,
    media_json TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chain_budget_grants (
    authorization_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    run_id TEXT,
    plan_hash TEXT NOT NULL,
    max_requests INTEGER NOT NULL,
    max_outputs INTEGER NOT NULL,
    minutes INTEGER NOT NULL,
    budget_cny REAL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chain_runs_project
    ON chain_runs(project_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_chain_runs_status
    ON chain_runs(project_id, status);
  CREATE INDEX IF NOT EXISTS idx_chain_items_run
    ON chain_items(run_id, stage, status);
  CREATE INDEX IF NOT EXISTS idx_chain_items_idem
    ON chain_items(idempotency_key);
  CREATE INDEX IF NOT EXISTS idx_chain_budget_project
    ON chain_budget_grants(project_id, created_at DESC);
`;

function installChainSchema(db) {
  if (!db || typeof db.exec !== 'function')
    throw Object.assign(new Error('链路数据层需要 SQLite 连接'), { code: 'CHAIN_INTERNAL' });
  db.exec(TABLE_STATEMENTS);
  return true;
}

function nowIso(at) {
  return at || new Date().toISOString();
}

// 进程重启后把“不确定是否已提交”的记录降级为需要人工/对账状态。
// 必须幂等：重复启动不会重复改写已完成的行。
function recoverChainRuns(db, { at = null } = {}) {
  installChainSchema(db);
  const stamp = nowIso(at);
  const counts = {
    runsInterrupted: 0,
    runsUnchanged: 0,
    itemsUnknown: 0,
    itemsReservedCancelled: 0
  };
  const runs = db
    .prepare("SELECT id,status,json FROM chain_runs WHERE status IN ('running','pausing')")
    .all();
  for (const row of runs) {
    let run;
    try {
      run = JSON.parse(row.json);
    } catch {
      continue;
    }
    run.status = 'interrupted';
    run.pauseReason = 'restart';
    run.pauseCode = 'CHAIN_RESTART';
    run.updatedAt = stamp;
    run.engineError = null;
    run.events = Array.isArray(run.events) ? run.events : [];
    run.events.push({
      at: stamp,
      kind: 'run_status',
      from: row.status,
      to: 'interrupted',
      reason: 'restart'
    });
    for (const stage of Array.isArray(run.stages) ? run.stages : []) {
      if (stage.status === 'running') {
        stage.status = 'pending';
        stage.updatedAt = stamp;
      }
    }
    db.prepare(
      "UPDATE chain_runs SET status='interrupted', pause_reason='restart', stage=?, json=?, updated_at=? WHERE id=?"
    ).run(run.stage || null, JSON.stringify(run), stamp, row.id);
    counts.runsInterrupted += 1;
  }
  const items = db
    .prepare(
      "SELECT id,status,media_json FROM chain_items WHERE status IN ('submitting','running','reserved')"
    )
    .all();
  for (const row of items) {
    let media = {};
    try {
      media = JSON.parse(row.media_json || '{}');
    } catch {
      media = {};
    }
    if (row.status === 'reserved') {
      media.reason = 'restart_unsubmitted';
      db.prepare(
        "UPDATE chain_items SET status='cancelled', media_json=?, updated_at=? WHERE id=?"
      ).run(JSON.stringify(media), stamp, row.id);
      counts.itemsReservedCancelled += 1;
      continue;
    }
    media.reason = 'restart_unknown';
    media.remoteMayContinue = true;
    db.prepare(
      "UPDATE chain_items SET status='unknown', media_json=?, updated_at=? WHERE id=?"
    ).run(JSON.stringify(media), stamp, row.id);
    counts.itemsUnknown += 1;
  }
  return {
    ...counts,
    changed: counts.runsInterrupted + counts.itemsUnknown + counts.itemsReservedCancelled > 0
  };
}

module.exports = {
  installChainSchema,
  recoverChainRuns,
  CHAIN_TABLES: Object.freeze(['chain_runs', 'chain_items', 'chain_budget_grants'])
};
