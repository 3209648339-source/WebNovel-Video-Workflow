'use strict';
// Independent update-safety integration checks. No real installer, account,
// model request, production profile or external network is used.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { StudioHost } = require('../app/core/host.cjs');
const turn = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-update-policy-')),
    host = new StudioHost(dir, {
      fetchImpl: async () => {
        throw Error('External requests forbidden in update safety test');
      }
    });
  await host.skillsReady;
  t.after(async () => {
    await host.close();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert(path.basename(dir).startsWith('sj-update-policy-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return host;
}

test('model-origin commands cannot create deferred installation intent or trigger startup automation', async (t) => {
  const host = await fixture(t);
  let calls = 0;
  host.updates.dispatch = async () => {
    calls++;
    return {};
  };
  for (const command of ['update.startup', 'update.defer'])
    await assert.rejects(host.execute(command, { version: '9.0.0' }, undefined, true), {
      code: 'DESKTOP_UPDATE_REQUIRED'
    });
  assert.equal(calls, 0);
});

test('manual or automatic install path rejects every registered active creation worker without cancelling it', async (t) => {
  const host = await fixture(t);
  let verified = 0;
  host.updates.prepareInstall = async () => {
    verified++;
    return 'verified-installer.exe';
  };
  const maps = [
    ['writing/longform', host.writing.workers],
    ['generation', host.generation.workers],
    ['canvas', host.canvas.workers],
    ['assistant', host.assistant.controllers],
    ['canvas-model', host.assistant.canvasCalls],
    ['vision-model', host.assistant.visionCalls],
    ['companion-voice', host.companionVoice.controllers]
  ];
  for (const [name, map] of maps) {
    let cancelled = 0;
    const work = {
      controller: {
        abort() {
          cancelled++;
        }
      },
      abort() {
        cancelled++;
      }
    };
    map.set('active-update-safety', work);
    try {
      assert.equal(host.cacheRuntimeState().mediaBusy, true, name);
      await assert.rejects(host.prepareUpdateInstall(), { code: 'UPDATE_TASK_BUSY' });
      assert.equal(map.get('active-update-safety'), work, name);
      assert.equal(cancelled, 0, name);
      assert.equal(host.closing, undefined, name);
      assert.notEqual(host.installingUpdate, true, name);
    } finally {
      map.delete('active-update-safety');
    }
  }
  assert.equal(verified, 0);
  assert.equal(host.cacheRuntimeState().mediaBusy, false);
});

test('actual writing scheduler blocks update until its current work settles and leaves author documents unchanged', async (t) => {
  const host = await fixture(t),
    gate = deferred(),
    entered = deferred(),
    project = await host.execute('project.create', {
      name: '更新保护中的作者稿件',
      type: 'script'
    }),
    before = host.store.dispatch('project.get', { id: project.id });
  let verified = 0;
  host.updates.prepareInstall = async () => {
    verified++;
    return 'verified-installer.exe';
  };
  host.writing.run = async (_run, signal) => {
    entered.resolve();
    await gate.promise;
    assert.equal(signal.aborted, false);
  };
  host.writing.schedule({ id: 'synthetic-scheduled-run', projectId: project.id, editors: [] });
  await entered.promise;
  await assert.rejects(host.prepareUpdateInstall(), { code: 'UPDATE_TASK_BUSY' });
  assert.equal(verified, 0);
  assert(host.writing.workers.has('synthetic-scheduled-run'));
  gate.resolve();
  await host.writing.idle();
  assert.equal(await host.prepareUpdateInstall(), 'verified-installer.exe');
  assert.equal(verified, 1);
  assert.deepEqual(host.store.dispatch('project.get', { id: project.id }), before);
});

test('queued command preceding install finishes before verification and trailing writes cannot slip into the install gap', async (t) => {
  const host = await fixture(t),
    dispatchGate = deferred(),
    hashGate = deferred(),
    entered = deferred(),
    order = [],
    original = host.dispatch.bind(host);
  host.dispatch = async (command, args) => {
    if (command === 'project.create' && args.name === 'before') {
      order.push('command-start');
      entered.resolve();
      await dispatchGate.promise;
      const result = await original(command, args);
      order.push('command-complete');
      return result;
    }
    return original(command, args);
  };
  host.updates.prepareInstall = async () => {
    order.push('hash-start');
    await hashGate.promise;
    order.push('hash-complete');
    return 'verified-installer.exe';
  };
  const first = host.execute('project.create', { name: 'before', type: 'script' });
  await entered.promise;
  const installing = host.prepareUpdateInstall();
  const trailing = assert.rejects(
    host.execute('project.create', { name: 'after', type: 'script' }),
    { code: 'UPDATE_INSTALLING' }
  );
  await turn();
  assert.deepEqual(order, ['command-start']);
  dispatchGate.resolve();
  await first;
  await turn();
  assert.deepEqual(order, ['command-start', 'command-complete', 'hash-start']);
  hashGate.resolve();
  assert.equal(await installing, 'verified-installer.exe');
  await trailing;
  assert.deepEqual(
    host.store.dispatch('app.state').projects.map((x) => x.name),
    ['before']
  );
});

test('a task appearing during hash validation blocks install and unlocks UI commands without cancelling the task', async (t) => {
  const host = await fixture(t),
    gate = deferred(),
    entered = deferred();
  host.updates.prepareInstall = async () => {
    entered.resolve();
    await gate.promise;
    return 'verified-installer.exe';
  };
  const installing = host.prepareUpdateInstall();
  await entered.promise;
  const active = {};
  host.writing.workers.set('late-worker', active);
  try {
    gate.resolve();
    await assert.rejects(installing, { code: 'UPDATE_TASK_BUSY' });
    assert.equal(host.writing.workers.get('late-worker'), active);
    assert.equal(host.installingUpdate, false);
    assert.equal(host.closing, undefined);
    assert.equal((await host.execute('app.state')).projects.length, 0);
  } finally {
    host.writing.workers.delete('late-worker');
  }
});

test('unknown runtime or close-in-progress never verifies an installer', async (t) => {
  const host = await fixture(t);
  let verified = 0;
  host.updates.prepareInstall = async () => {
    verified++;
    return 'verified-installer.exe';
  };
  const workers = host.canvas.workers;
  host.canvas.workers = null;
  try {
    await assert.rejects(host.prepareUpdateInstall(), { code: 'UPDATE_TASK_BUSY' });
  } finally {
    host.canvas.workers = workers;
  }
  await host.close();
  await assert.rejects(host.prepareUpdateInstall(), { code: 'HOST_CLOSED' });
  assert.equal(verified, 0);
});

test('active unqueued ASR/TTS blocks update without cancelling speech and releases busy state after settlement', async (t) => {
  for (const command of ['companion.voice.transcribe', 'companion.voice.synthesize']) {
    const host = await fixture(t),
      entered = deferred(),
      work = deferred();
    let cancelled = 0,
      verified = 0;
    host.companionVoice.dispatch = async (name) => {
      if (name === 'companion.voice.cancel') {
        cancelled++;
        return { cancelled: true };
      }
      entered.resolve();
      await work.promise;
      return { fixture: true };
    };
    host.updates.prepareInstall = async () => {
      verified++;
      return 'fixture-installer.exe';
    };
    const task = host.execute(command, {});
    await entered.promise;
    assert.equal(host.voiceTasks.size, 1);
    assert.equal(
      host.companionVoice.controllers.size,
      0,
      'Host tracks even before the speech adapter opens a controller'
    );
    assert.equal(host.cacheRuntimeState().mediaBusy, true);
    await assert.rejects(host.prepareUpdateInstall(), { code: 'UPDATE_TASK_BUSY' });
    assert.equal(verified, 0);
    assert.equal(cancelled, 0);
    // The main queue remains responsive while speech owns its independent task.
    assert.equal((await host.execute('app.state')).projects.length, 0);
    work.resolve();
    await task;
    await turn();
    assert.equal(host.voiceTasks.size, 0);
    assert.equal(host.cacheRuntimeState().mediaBusy, false);
    assert.equal(await host.prepareUpdateInstall(), 'fixture-installer.exe');
    assert.equal(verified, 1);
    await assert.rejects(host.execute(command, {}), { code: 'UPDATE_INSTALLING' });
    assert.equal(host.voiceTasks.size, 0);
  }
});

test('Host close cancels speech but waits for asynchronous audio cleanup before closing SQLite', async (t) => {
  const host = await fixture(t),
    entered = deferred(),
    cancelled = deferred(),
    cleanup = deferred(),
    events = [];
  const tempAudio = path.join(host.dataDir, 'temporary-private-speech.wav');
  fs.writeFileSync(tempAudio, 'isolated non-audio fixture');
  host.companionVoice.dispatch = async (command) => {
    if (command === 'companion.voice.cancel') {
      events.push('cancel');
      cancelled.resolve();
      return { cancelled: true };
    }
    entered.resolve();
    await cancelled.promise;
    await cleanup.promise;
    fs.unlinkSync(tempAudio);
    events.push('audio-cleaned');
    throw Object.assign(Error('isolated cancellation'), { code: 'VOICE_CANCELLED' });
  };
  host.companionVoice.close = () => {
    events.push('service-close');
    cancelled.resolve();
  };
  const closeStore = host.store.close.bind(host.store);
  host.store.close = () => {
    assert(!fs.existsSync(tempAudio), 'SQLite closes only after speech cleanup');
    events.push('sqlite-close');
    return closeStore();
  };
  const task = host.execute('companion.voice.transcribe', {}),
    rejected = assert.rejects(task, { code: 'VOICE_CANCELLED' });
  await entered.promise;
  let finished = false;
  const closing = host.close();
  closing.then(() => (finished = true));
  await cancelled.promise;
  await turn();
  assert.equal(finished, false);
  assert(fs.existsSync(tempAudio));
  assert(!events.includes('sqlite-close'));
  assert.equal(host.store.dispatch('app.state').projects.length, 0);
  await assert.rejects(host.execute('companion.voice.synthesize', {}), { code: 'HOST_CLOSED' });
  cleanup.resolve();
  await rejected;
  await closing;
  assert.equal(finished, true);
  assert.equal(host.voiceTasks.size, 0);
  assert.equal(events.at(-1), 'sqlite-close');
  assert(events.indexOf('service-close') < events.indexOf('audio-cleaned'));
  assert.equal(events.filter((x) => x === 'sqlite-close').length, 1);
  assert.equal(host.close(), closing);
});
