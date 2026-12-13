'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const {
  requiresCreationPermission,
  installMembershipGuards
} = require('../app/core/membership-policy.cjs');

test('unactivated account may only browse local records or cancel, never query, export, configure or execute', () => {
  for (const command of [
    'assistant.chat.start',
    'research.digest.start',
    'writing.start',
    'writing.approve',
    'writing.resume',
    'writing.continue',
    'writing.adopt',
    'longform.start',
    'longform.approve',
    'longform.resume',
    'longform.continue',
    'longform.adopt',
    'generation.start',
    'canvas.node.run',
    'qc.canvas.start',
    'qc_canvas_film',
    'canvas.final.start',
    'video.long.start',
    'video.long.retry',
    'video.retake.start',
    'job.render',
    'project.create',
    'document.save',
    'request.adopt',
    'assistant.providers.save',
    'assistant.providers.test',
    'generation.providers.save',
    'generation.providers.test',
    'project.export',
    'project.import',
    'writing.export',
    'longform.export',
    'research.query',
    'research.read',
    'research.watch.check',
    'assistant.providers.models',
    'generation.providers.models',
    'canvas.final.inspect',
    'settings.save',
    'project.delete',
    'assistant.chat.compact',
    'maintenance.cache.inspect',
    'maintenance.cache.clear'
  ])
    assert.equal(requiresCreationPermission(command), true, command);
  for (const command of [
    'project.get',
    'project.context',
    'project.history',
    'writing.manuscript',
    'skills.get',
    'skills.read',
    'generation.get',
    'generation.cancel',
    'assistant.chat.cancel',
    'research.get',
    'research.list',
    'membership.login',
    'membership.status',
    'membership.admin.update',
    'update.check',
    'update.download'
  ])
    assert.equal(requiresCreationPermission(command), false, command);
  for (const command of ['future.generator.start', 'new.free.get', 'assistant.attachments.analyze'])
    assert.equal(requiresCreationPermission(command), true, 'new command fails closed ' + command);
});

test('each model call and new media request recheck permission, while polling is left intact', async () => {
  let allowed = true,
    checks = 0,
    calls = 0,
    submissions = 0,
    polls = 0;
  const host = {
    membership: {
      async assertCreationAllowed() {
        checks++;
        if (!allowed)
          throw Object.assign(Error('membership needed'), { code: 'MEMBERSHIP_REQUIRED' });
      }
    },
    assistant: {
      async call(...args) {
        assert.equal(this, host.assistant);
        calls++;
        return args;
      }
    },
    generation: {
      async buildRequest(...args) {
        assert.equal(this, host.generation);
        submissions++;
        return args;
      },
      async poll() {
        polls++;
        return 'already-paid-result';
      }
    }
  };
  const originalPoll = host.generation.poll;
  installMembershipGuards(host);
  assert.deepEqual(await host.assistant.call('fixture-provider', 'first-request'), [
    'fixture-provider',
    'first-request'
  ]);
  assert.deepEqual(await host.generation.buildRequest('fixture-task'), ['fixture-task']);
  allowed = false;
  await assert.rejects(host.assistant.call('fixture-provider', 'next-tool-round'), {
    code: 'MEMBERSHIP_REQUIRED'
  });
  await assert.rejects(host.generation.buildRequest('next-image'), { code: 'MEMBERSHIP_REQUIRED' });
  assert.equal(calls, 1);
  assert.equal(submissions, 1);
  assert.equal(checks, 4);
  assert.equal(host.generation.poll, originalPoll);
  assert.equal(await host.generation.poll(), 'already-paid-result');
  assert.equal(polls, 1);
});

test('Host enforces membership before dispatch, including assistant-origin and replayed operations', async (t) => {
  const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    { StudioHost } = require('../app/core/host.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-membership-command-'));
  const host = new StudioHost(dir, {
    enforceMembership: true,
    researchHubOptions: { startTimer: false }
  });
  t.after(async () => {
    await host.close();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let allowed = false,
    checks = 0,
    dispatches = 0;
  host.membership.assertCreationAllowed = async () => {
    checks++;
    if (!allowed) throw Object.assign(Error('not activated'), { code: 'MEMBERSHIP_REQUIRED' });
    return { id: 'fixture-member' };
  };
  const dispatch = host.dispatch.bind(host);
  host.dispatch = async (command, args) => {
    if (
      [
        'assistant.chat.start',
        'research.digest.start',
        'generation.start',
        'document.save'
      ].includes(command)
    ) {
      dispatches++;
      return { ok: true };
    }
    return dispatch(command, args);
  };
  for (const command of [
    'assistant.chat.start',
    'research.digest.start',
    'generation.start',
    'document.save'
  ])
    await assert.rejects(host.execute(command, {}), { code: 'MEMBERSHIP_REQUIRED' });
  await assert.rejects(host.execute('document.save', {}, undefined, true), {
    code: 'MEMBERSHIP_REQUIRED'
  });
  assert.equal(dispatches, 0);
  allowed = true;
  assert.deepEqual(await host.execute('assistant.chat.start', {}, 'membership-replay'), {
    ok: true
  });
  assert.equal(dispatches, 1);
  allowed = false;
  await assert.rejects(host.execute('assistant.chat.start', {}, 'membership-replay'), {
    code: 'MEMBERSHIP_REQUIRED'
  });
  assert.equal(dispatches, 1);
  assert.equal(checks, 7);
  const state = await host.execute('app.state');
  assert(state);
  assert.equal(checks, 7);
});

test('Host advertises membership support without claiming connectivity or granting offline permissions', async (t) => {
  const fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    { StudioHost } = require('../app/core/host.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-membership-capability-'));
  let networkCalls = 0;
  const host = new StudioHost(dir, {
    enforceMembership: true,
    researchHubOptions: { startTimer: false },
    encryptSecret: (value) => value,
    decryptSecret: (value) => value,
    membershipOptions: {
      fetchImpl: async () => {
        networkCalls++;
        throw Error('isolated offline fixture');
      }
    }
  });
  t.after(async () => {
    await host.close();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = await host.store.dispatch('app.state');
  assert.equal(base.catalog.capabilities.membership, false);
  const state = await host.execute('app.state');
  assert.equal(state.catalog.capabilities.membership, true);
  assert(state.catalog.commands.includes('membership.status'));
  assert.equal(Object.hasOwn(state.catalog.capabilities, 'serverConnected'), false);
  assert.equal(networkCalls, 0);
  host.membership.state.token = 'isolated-expired-token';
  host.membership.state.user = { id: 'isolated-user', permissions: { create: true } };
  const status = await host.execute('membership.status');
  assert.equal(status.offline, true);
  assert.equal(status.permissionsVerified, false);
  assert.equal(networkCalls, 1);
  assert.equal((await host.execute('app.state')).catalog.capabilities.membership, true);
  assert.equal(networkCalls, 1);
  await assert.rejects(
    host.execute('project.create', { name: 'Must remain absent', type: 'article' }),
    { code: 'MEMBERSHIP_NETWORK' }
  );
  assert.equal((await host.execute('app.state')).projects.length, 0);
});
