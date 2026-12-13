'use strict';

// 链路预算授权票据（spec/13 §3.2 C 组 / §5.5）。
//
// 双闸：planHash（做什么、花多少）+ authorizationId（谁批准、上限多少）。
// 硬门：max_requests / max_outputs / minutes（有效期）/ expires_at；金额 budget_cny
// 仅在通道能报费用时用于展示与告警，不承诺硬金额上限（spec/13 E5）。
// 票据只能由桌面签发；内置助手审批后由 chain-service 铸票（issuedBy='assistant-approval'）。
// 用量不单独记数，从 chain_items 账本推导，避免三张表双写。

const crypto = require('node:crypto');
const { fail } = require('./chain-ledger.cjs');

const LIMIT_RANGES = Object.freeze({
  maxRequests: [1, 100],
  maxOutputs: [1, 1000],
  minutes: [1, 1440]
});
const GRANT_STATES = Object.freeze(['active', 'revoked', 'expired', 'exhausted']);

class ChainBudget {
  constructor({ db, ledger, clock = null }) {
    if (!db) fail('CHAIN_INTERNAL', '预算授权需要 SQLite 连接');
    this.db = db;
    this.ledger = ledger;
    this.clock = clock;
  }

  nowMs() {
    return this.clock?.nowMs?.() ?? Date.now();
  }
  nowIso() {
    return this.clock?.nowIso?.() || new Date(this.nowMs()).toISOString();
  }

  _checkLimit(name, value) {
    const [min, max] = LIMIT_RANGES[name];
    if (!Number.isInteger(value) || value < min || value > max)
      fail('CHAIN_INVALID_ARGUMENTS', `${name} 必须是 ${min}..${max} 的整数`, {
        field: name,
        value
      });
  }

  issue({
    projectId,
    runId,
    planHash,
    maxRequests,
    maxOutputs,
    minutes,
    budgetCny = null,
    issuedBy = 'desktop',
    approvalHash = null,
    confirm = false
  } = {}) {
    if (confirm !== true)
      fail('CHAIN_PAID_CONFIRMATION_REQUIRED', '签发预算授权必须明确 confirm:true', {
        required: 'confirm'
      });
    if (typeof projectId !== 'string' || !projectId)
      fail('CHAIN_INVALID_ARGUMENTS', '缺少 projectId');
    if (typeof planHash !== 'string' || !/^[a-f0-9]{64}$/.test(planHash))
      fail('CHAIN_INVALID_ARGUMENTS', '缺少有效 planHash');
    this._checkLimit('maxRequests', maxRequests);
    this._checkLimit('maxOutputs', maxOutputs);
    this._checkLimit('minutes', minutes);
    if (budgetCny !== null && budgetCny !== undefined) {
      if (typeof budgetCny !== 'number' || !Number.isFinite(budgetCny) || budgetCny < 0)
        fail('CHAIN_INVALID_ARGUMENTS', 'budgetCny 必须是非负数或省略（仅展示）');
    }
    const createdAt = this.nowIso();
    const authorizationId = 'auth-' + crypto.randomUUID();
    const expiresAt = new Date(this.nowMs() + minutes * 60_000).toISOString();
    this.db
      .prepare(
        `INSERT INTO chain_budget_grants(authorization_id,project_id,run_id,plan_hash,max_requests,max_outputs,minutes,budget_cny,expires_at,revoked_at,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,NULL,?)`
      )
      .run(
        authorizationId,
        projectId,
        runId || null,
        planHash,
        maxRequests,
        maxOutputs,
        minutes,
        budgetCny ?? null,
        expiresAt,
        createdAt
      );
    return {
      authorizationId,
      projectId,
      runId: runId || null,
      planHash,
      maxRequests,
      maxOutputs,
      minutes,
      budgetCny: budgetCny ?? null,
      issuedBy,
      approvalHash,
      expiresAt,
      createdAt
    };
  }

  get(authorizationId) {
    const row = this.db
      .prepare('SELECT * FROM chain_budget_grants WHERE authorization_id=?')
      .get(String(authorizationId || ''));
    return row || null;
  }

  state(row) {
    if (!row) return 'missing';
    if (row.revoked_at) return 'revoked';
    if (Date.parse(row.expires_at) <= this.nowMs()) return 'expired';
    const used = this.ledger.usage(row.run_id);
    if (used.requests >= row.max_requests || used.outputs >= row.max_outputs) return 'exhausted';
    return 'active';
  }

  usage(row) {
    return row ? this.ledger.usage(row.run_id) : { requests: 0, outputs: 0 };
  }

  limitsOf(row) {
    return {
      maxRequests: row.max_requests,
      maxOutputs: row.max_outputs,
      minutes: row.minutes,
      budgetCny: row.budget_cny,
      expiresAt: row.expires_at
    };
  }

  projection(row) {
    const usage = this.usage(row);
    return {
      authorizationId: row.authorization_id,
      projectId: row.project_id,
      runId: row.run_id,
      planHash: row.plan_hash,
      state: this.state(row),
      limits: this.limitsOf(row),
      used: usage,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      amountEnforced: false,
      amountDisplayOnly: true
    };
  }

  list({ projectId = null, runId = null } = {}) {
    const rows = this.db
      .prepare(
        `SELECT * FROM chain_budget_grants WHERE (${projectId ? 'project_id=?' : '1=1'}) ${
          runId ? 'AND run_id=?' : ''
        } ORDER BY created_at DESC, rowid DESC LIMIT 200`
      )
      .all(...(projectId ? [String(projectId)] : []), ...(runId ? [String(runId)] : []));
    return rows.map((row) => this.projection(row));
  }

  validate({ authorizationId, projectId = null, planHash = null, runId = null } = {}) {
    if (!authorizationId)
      fail(
        'CHAIN_AUTHORIZATION_REQUIRED',
        '缺少 authorizationId（付费链路须先由桌面签发预算授权）',
        {
          required: 'authorizationId'
        }
      );
    const row = this.get(authorizationId);
    if (!row)
      fail('CHAIN_AUTHORIZATION_INVALID', `授权不存在：${authorizationId}`, { authorizationId });
    if (projectId && row.project_id !== projectId)
      fail('CHAIN_AUTHORIZATION_PROJECT_MISMATCH', '授权与当前作品不匹配', { authorizationId });
    if (planHash && row.plan_hash !== planHash)
      fail(
        'CHAIN_AUTHORIZATION_PLAN_MISMATCH',
        '授权绑定的 planHash 与当前计划不一致；计划已变更，需要重新授权',
        {
          authorizationId,
          grantPlanHash: row.plan_hash,
          planHash
        }
      );
    if (runId && row.run_id && row.run_id !== runId)
      fail('CHAIN_AUTHORIZATION_INVALID', '授权与当前链路不匹配', { authorizationId });
    const state = this.state(row);
    if (state === 'revoked')
      fail('CHAIN_AUTHORIZATION_REVOKED', '授权已被撤销', { authorizationId });
    if (state === 'expired')
      fail('CHAIN_AUTHORIZATION_EXPIRED', '授权已过期，需要重新签发', {
        authorizationId,
        expiresAt: row.expires_at
      });
    if (state === 'exhausted')
      fail('CHAIN_AUTHORIZATION_EXHAUSTED', '授权额度已耗尽，需要新授权', {
        authorizationId,
        limits: this.limitsOf(row),
        used: this.usage(row)
      });
    return row;
  }

  // E2：每提交一个计费 item 前检查次数/产物上限。超限返回 false，由上层暂停 run。
  admit(row, { runId, requests = 0, outputs = 0 } = {}) {
    const used = this.ledger.usage(runId || row.run_id);
    return (
      used.requests + requests <= row.max_requests && used.outputs + outputs <= row.max_outputs
    );
  }

  revoke(authorizationId) {
    const row = this.get(authorizationId);
    if (!row) fail('CHAIN_AUTHORIZATION_INVALID', `授权不存在：${authorizationId}`);
    const revokedAt = this.nowIso();
    this.db
      .prepare('UPDATE chain_budget_grants SET revoked_at=? WHERE authorization_id=?')
      .run(revokedAt, row.authorization_id);
    return { ...this.projection(this.get(row.authorization_id)), state: 'revoked' };
  }
}

module.exports = { ChainBudget, LIMIT_RANGES, GRANT_STATES };
