'use strict';

// 链路预算授权与双闸验收（spec/13 §5.5）：桌面专属、planHash 绑定、期限/撤销、
// 次数硬门暂停与续跑、外接无票据拒绝、助手铸票路径。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StudioHost } = require('../app/core/host.cjs');
const { classifyAction } = require('../app/core/assistant-permissions.cjs');

const COMIC_SCRIPT = '第一场：林舟推开门。\n第二场：灯忽然灭了。\n第三场：门外传来脚步声。';

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reignix-chain-budget-'));
  const dataDir = path.join(root, 'data');
  let host = new StudioHost(dataDir);
  await host.skillsReady;
  const f = {
    root,
    dataDir,
    get host() {
      return host;
    },
    desktop: (command, args, key) => host.execute(command, args, key, false, true),
    assistant: (command, args, key) => host.execute(command, args, key, true, false),
    external: (command, args, key) => host.execute(command, args, key, false, false),
    async reopen() {
      await host.close();
      host = new StudioHost(dataDir);
      await host.skillsReady;
    }
  };
  t.after(async () => {
    await host.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return f;
}

const project = (f) =>
  f.host.store.dispatch('project.create', {
    name: '预算测试作品',
    type: 'script',
    creation: { kind: 'script', videoFormat: 'comic' },
    scriptContent: COMIC_SCRIPT
  });

const key = (prefix) => prefix + '-' + Math.random().toString(36).slice(2);

async function plan(f, p, profileId = 'manju') {
  return f.desktop(
    'chain.plan.prepare',
    { projectId: p.id, profileId, expectedRevision: p.revision },
    key('plan')
  );
}

async function grant(f, p, prepared, overrides = {}) {
  return f.desktop(
    'chain.budget.grant',
    {
      projectId: p.id,
      planId: prepared.planId,
      planRevision: prepared.planRevision,
      maxRequests: 40,
      maxOutputs: 400,
      minutes: 10,
      confirm: true,
      ...overrides
    },
    key('grant')
  );
}

function startArgs(p, prepared, authorizationId, extra = {}) {
  return {
    projectId: p.id,
    planId: prepared.planId,
    planRevision: prepared.planRevision,
    requestId: key('start'),
    authorizationId,
    confirmPaidExecution: true,
    expectedRevision: p.revision,
    ...extra
  };
}

test('预算授权只能由桌面签发：助手与外接一律 DESKTOP_REQUIRED', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  const args = {
    projectId: p.id,
    planId: prepared.planId,
    planRevision: prepared.planRevision,
    maxRequests: 40,
    maxOutputs: 400,
    minutes: 10,
    confirm: true
  };
  await assert.rejects(f.external('chain.budget.grant', args, key('x')), {
    code: 'DESKTOP_REQUIRED'
  });
  await assert.rejects(f.assistant('chain.budget.grant', args, key('a')), {
    code: 'DESKTOP_REQUIRED'
  });
  const granted = await f.desktop('chain.budget.grant', args, key('d'));
  assert.match(granted.authorizationId, /^auth-/);
  assert.equal(granted.planHash, prepared.planHash);
  await assert.rejects(
    f.external('chain.budget.revoke', { authorizationId: granted.authorizationId }, key('xr')),
    {
      code: 'DESKTOP_REQUIRED'
    }
  );
  const revoked = await f.desktop(
    'chain.budget.revoke',
    { authorizationId: granted.authorizationId },
    key('dr')
  );
  assert.equal(revoked.state, 'revoked');
});

test('签发授权必须 confirm:true 且上限在硬门范围内', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  const base = {
    projectId: p.id,
    planId: prepared.planId,
    planRevision: prepared.planRevision,
    maxRequests: 5,
    maxOutputs: 10,
    minutes: 5
  };
  await assert.rejects(f.desktop('chain.budget.grant', { ...base }, key('no-confirm')), {
    code: 'CHAIN_PAID_CONFIRMATION_REQUIRED'
  });
  await assert.rejects(
    f.desktop(
      'chain.budget.grant',
      { ...base, confirm: true, maxRequests: 0 },
      key('bad-requests')
    ),
    { code: 'CHAIN_INVALID_ARGUMENTS' }
  );
  await assert.rejects(
    f.desktop('chain.budget.grant', { ...base, confirm: true, minutes: 9999 }, key('bad-minutes')),
    { code: 'CHAIN_INVALID_ARGUMENTS' }
  );
  const ok = await f.desktop('chain.budget.grant', { ...base, confirm: true }, key('ok'));
  assert.equal(ok.limits.maxRequests, 5);
  assert.equal(ok.limits.minutes, 5);
  assert.ok(Date.parse(ok.expiresAt) > Date.now());
});

test('外接 Agent 无 authorizationId 不能启动或续跑付费链路', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  await assert.rejects(
    f.external('chain.run.start', startArgs(p, prepared, undefined), key('ext-start')),
    { code: 'CHAIN_AUTHORIZATION_REQUIRED' }
  );
  const granted = await grant(f, p, prepared);
  const started = await f.desktop(
    'chain.run.start',
    startArgs(p, prepared, granted.authorizationId),
    key('d-start')
  );
  assert.equal(started.status, 'complete');
});

test('外接 Agent 带桌面票据可以启动，但票据 planHash 必须一致', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  const granted = await grant(f, p, prepared);
  const started = await f.external(
    'chain.run.start',
    startArgs(p, prepared, granted.authorizationId),
    key('ext-ok')
  );
  assert.equal(started.status, 'complete');
  // 同一作品的新计划不能复用旧计划的授权（计划变更后 planHash 不一致）。
  const prepared2 = await plan(f, p);
  const revised = await f.desktop(
    'chain.plan.revise',
    {
      projectId: p.id,
      planId: prepared2.planId,
      planRevision: prepared2.planRevision,
      changes: { options: { videoMode: 'text-to-video' } }
    },
    key('revise-plan2')
  );
  await assert.rejects(
    f.external(
      'chain.run.start',
      startArgs(p, revised, granted.authorizationId),
      key('ext-wrong-plan')
    ),
    { code: 'CHAIN_AUTHORIZATION_PLAN_MISMATCH' }
  );
});

test('授权过期、撤销与计划变更都在启动前拒绝', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  const granted = await grant(f, p, prepared);
  // 过期：直接改库模拟时间流逝（不改生产逻辑）
  f.host.store.db
    .prepare(
      "UPDATE chain_budget_grants SET expires_at='2020-01-01T00:00:00.000Z' WHERE authorization_id=?"
    )
    .run(granted.authorizationId);
  await assert.rejects(
    f.desktop(
      'chain.run.start',
      startArgs(p, prepared, granted.authorizationId),
      key('expired-start')
    ),
    { code: 'CHAIN_AUTHORIZATION_EXPIRED' }
  );
  const fresh = await grant(f, p, prepared);
  await f.desktop(
    'chain.budget.revoke',
    { authorizationId: fresh.authorizationId },
    key('revoke-fresh')
  );
  await assert.rejects(
    f.desktop(
      'chain.run.start',
      startArgs(p, prepared, fresh.authorizationId),
      key('revoked-start')
    ),
    { code: 'CHAIN_AUTHORIZATION_REVOKED' }
  );
  const p2 = project(f);
  const prepared2 = await plan(f, p2);
  const granted2 = await grant(f, p2, prepared2, { maxOutputs: 900 });
  const revised = await f.desktop(
    'chain.plan.revise',
    {
      projectId: p2.id,
      planId: prepared2.planId,
      planRevision: prepared2.planRevision,
      changes: { options: { videoMode: 'text-to-video' } }
    },
    key('revise')
  );
  await assert.rejects(
    f.desktop(
      'chain.run.start',
      startArgs(p2, revised, granted2.authorizationId),
      key('stale-grant-start')
    ),
    { code: 'CHAIN_AUTHORIZATION_PLAN_MISMATCH' }
  );
});

test('次数硬门：第 2 次计费前暂停，不提交超限项；新授权后 resume 完成', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  assert.ok(prepared.estimate.requests >= 2);
  const granted = await grant(f, p, prepared, { maxRequests: 1 });
  const started = await f.desktop(
    'chain.run.start',
    startArgs(p, prepared, granted.authorizationId),
    key('budget-start')
  );
  assert.equal(started.status, 'paused');
  assert.equal(started.pauseReason, 'budget');
  const run = f.host.chainService.ledger.getRun(prepared.planId);
  assert.equal(run.pauseCode, 'CHAIN_BUDGET_EXCEEDED');
  const usage = f.host.chainService.ledger.usage(run.id);
  assert.equal(usage.requests, 1, '超限项不能落账');
  const state = await f.host.execute('chain.state', { projectId: p.id });
  assert.ok(state.blockers.some((blocker) => blocker.code === 'budget_paused'));
  // 旧授权耗尽，必须新授权
  await assert.rejects(
    f.desktop(
      'chain.run.resume',
      {
        projectId: p.id,
        runId: run.id,
        authorizationId: granted.authorizationId,
        confirmPaidExecution: true,
        expectedRevision: p.revision
      },
      key('resume-old-grant')
    ),
    { code: 'CHAIN_AUTHORIZATION_EXHAUSTED' }
  );
  const next = await grant(f, p, prepared, { maxRequests: 40, maxOutputs: 400 });
  const resumed = await f.desktop(
    'chain.run.resume',
    {
      projectId: p.id,
      runId: run.id,
      authorizationId: next.authorizationId,
      confirmPaidExecution: true,
      expectedRevision: p.revision
    },
    key('resume-new-grant')
  );
  assert.equal(resumed.status, 'complete');
});

test('未确认付费执行时启动和续跑都被拒绝', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  const granted = await grant(f, p, prepared);
  const args = startArgs(p, prepared, granted.authorizationId, { confirmPaidExecution: false });
  await assert.rejects(f.desktop('chain.run.start', args, key('no-confirm-start')), {
    code: 'CHAIN_PAID_CONFIRMATION_REQUIRED'
  });
  await assert.rejects(
    f.desktop(
      'chain.run.start',
      { ...startArgs(p, prepared, granted.authorizationId), confirmPaidExecution: undefined },
      key('missing-confirm')
    ),
    {
      code: 'CHAIN_PAID_CONFIRMATION_REQUIRED'
    }
  );
});

test('chain.budget.list 展示 state/limits/used；过期授权不再可用', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await plan(f, p);
  const granted = await grant(f, p, prepared);
  const listed = await f.host.execute('chain.budget.list', { projectId: p.id });
  assert.equal(listed.grants.length, 1);
  assert.equal(listed.grants[0].state, 'active');
  assert.deepEqual(listed.grants[0].limits.maxRequests, 40);
  assert.deepEqual(listed.grants[0].used, { requests: 0, outputs: 0 });
  assert.equal(listed.grants[0].amountEnforced, false);
  f.host.store.db
    .prepare(
      "UPDATE chain_budget_grants SET expires_at='2020-01-01T00:00:00.000Z' WHERE authorization_id=?"
    )
    .run(granted.authorizationId);
  const expired = await f.host.execute('chain.budget.list', { projectId: p.id });
  assert.equal(expired.grants[0].state, 'expired');
});

test('助手付费链路工具被分类为 paid_generation，预算签发工具不向助手开放', async (t) => {
  const f = await fixture(t);
  for (const command of [
    'chain.run.start',
    'chain.run.resume',
    'narration.draft.start',
    'narration.tts.start'
  ]) {
    const action = classifyAction(command, { projectId: 'p1' });
    assert.equal(action.required, true, command);
    assert.equal(action.category, 'paid_generation', command);
    assert.equal(action.risk, 'high', command);
    assert.equal(action.target, 'p1', command);
    assert.equal(f.host.assistant.toolCommands.has(command), true, command);
  }
  assert.equal(f.host.assistant.toolCommands.has('chain.budget.grant'), false);
  assert.equal(f.host.assistant.toolCommands.has('chain.budget.revoke'), false);
  const allow = classifyAction('chain.state', { projectId: 'p1' });
  assert.equal(allow.required, false);
});

test('助手通过审批路径启动 dry-run 时由链路服务铸票并记账', async (t) => {
  const f = await fixture(t);
  const p = project(f);
  const prepared = await f.assistant(
    'chain.plan.prepare',
    { projectId: p.id, profileId: 'script', expectedRevision: p.revision },
    key('a-plan')
  );
  const started = await f.assistant(
    'chain.run.start',
    {
      projectId: p.id,
      planId: prepared.planId,
      planRevision: prepared.planRevision,
      requestId: key('a-start'),
      confirmPaidExecution: true,
      expectedRevision: p.revision
    },
    key('a-start-key')
  );
  assert.equal(started.status, 'complete');
  assert.match(started.budget.authorizationId, /^auth-/);
  const grants = await f.host.execute('chain.budget.list', { projectId: p.id });
  assert.equal(grants.grants.length, 1);
  assert.ok(grants.grants[0].used.requests >= 1);
});
