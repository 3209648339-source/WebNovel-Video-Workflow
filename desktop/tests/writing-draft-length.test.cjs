'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { fitDraftLength } = require('../app/core/writing-draft-length.cjs');
const { countEffective } = require('../app/core/writing-validation.cjs');
const hash = (s) => createHash('sha256').update(s).digest('hex');
const saved = (id, content) => ({ id, content, sha256: hash(content) });
function fixture({
  initial = '甲'.repeat(12),
  texts = [],
  hardLow = 3,
  hardHigh = 5,
  ...overrides
} = {}) {
  const requests = [],
    checkpoints = [],
    sourceChecks = [],
    artifact = saved('initial', initial);
  const options = {
    initial: artifact,
    hardLow,
    hardHigh,
    count: countEffective,
    signal: new AbortController().signal,
    assertSource: () => sourceChecks.push('checked'),
    onCandidate: (c) => checkpoints.push(c),
    ask: (q) => {
      requests.push(q);
      assert(requests.length <= texts.length, 'Unexpected extra model request');
      return saved('attempt-' + requests.length, texts[requests.length - 1]);
    },
    ...overrides
  };
  return {
    options,
    artifact,
    requests,
    checkpoints,
    sourceChecks,
    run: () => fitDraftLength(options)
  };
}

for (const text of ['甲乙丙', '甲乙丙丁戊'])
  test(
    'already compliant inclusive boundary ' + countEffective(text) + ' needs no rewrite',
    async () => {
      const f = fixture({ initial: ' \n' + text + '\n ' });
      const r = await f.run();
      assert.equal(r.artifact, f.artifact);
      assert.equal(r.body, text);
      assert.equal(r.characters, countEffective(text));
      assert.equal(r.attempts, 0);
      assert.equal(f.requests.length, 0);
      assert.equal(f.checkpoints.length, 1);
      assert.equal(f.checkpoints[0].attempt, 0);
      assert.equal(r.bodySha256, hash(text));
      assert.deepEqual(r.history, [hash(text)]);
      assert.equal(f.artifact.content, ' \n' + text + '\n ');
    }
  );
test('the default allowance stops after two distinct out-of-range revisions and retains the latest complete candidate', async () => {
  let paused;
  const f = fixture({
    texts: ['乙'.repeat(11), '丙'.repeat(10), '丁'.repeat(4)],
    onBudgetExhausted: (value) => {
      paused = value;
    }
  });
  await assert.rejects(f.run(), { code: 'WRITING_REPAIR_BUDGET' });
  assert.equal(f.requests.length, 2);
  assert.equal(f.checkpoints.length, 3);
  assert.equal(paused.body, '丙'.repeat(10));
  assert.equal(paused.characters, 10);
  assert.equal(paused.attempts, 2);
  assert.equal(paused.hardLow, 3);
  assert.equal(paused.hardHigh, 5);
  assert.equal(paused.bodySha256, hash(paused.body));
});
test('an explicit four-repair allowance checkpoints each candidate within that allowance', async () => {
  const f = fixture({
    initial: '甲'.repeat(30),
    maxRepairRounds: 4,
    texts: ['乙'.repeat(28), '丙'.repeat(25), '丁'.repeat(19), '戊'.repeat(4)]
  });
  const r = await f.run();
  assert.equal(r.attempts, 4);
  assert.equal(r.artifact.id, 'attempt-4');
  assert.equal(r.characters, 4);
  assert.deepEqual(
    f.requests.map((x) => x.attempt),
    [1, 2, 3, 4]
  );
  assert.deepEqual(
    f.checkpoints.map((x) => x.characters),
    [30, 28, 25, 19, 4]
  );
  assert.deepEqual(
    f.checkpoints.map((x) => x.attempt),
    [0, 1, 2, 3, 4]
  );
  assert.equal(r.history.length, 5);
  assert.equal(f.requests[3].body, '丁'.repeat(19));
  assert(f.requests.every((x) => x.hardLow === 3 && x.hardHigh === 5));
});
test('temporary length growth remains a real revision inside an explicit three-repair allowance', async () => {
  const f = fixture({
    initial: '甲'.repeat(8),
    maxRepairRounds: 3,
    texts: ['乙'.repeat(12), '丙'.repeat(10), '丁'.repeat(4)]
  });
  const r = await f.run();
  assert.equal(r.characters, 4);
  assert.equal(r.attempts, 3);
  assert.deepEqual(
    f.checkpoints.map((x) => x.characters),
    [8, 12, 10, 4]
  );
});
test('different prose at unchanged length may continue', async () => {
  const f = fixture({ initial: '甲'.repeat(9), texts: ['乙'.repeat(9), '丙'.repeat(4)] });
  const r = await f.run();
  assert.equal(r.attempts, 2);
  assert.equal(f.checkpoints[1].characters, 9);
  assert.notEqual(f.checkpoints[0].bodySha256, f.checkpoints[1].bodySha256);
});
test('underlength drafts obey the explicit allowance while seeking the lower boundary', async () => {
  const f = fixture({
    initial: '甲',
    hardLow: 4,
    hardHigh: 6,
    maxRepairRounds: 3,
    texts: ['甲乙', '甲乙丙', '甲乙丙丁']
  });
  const r = await f.run();
  assert.equal(r.characters, 4);
  assert.equal(r.attempts, 3);
});
test('same trimmed body is saved before NO_EFFECT even when raw whitespace differs', async () => {
  const f = fixture({ initial: '甲'.repeat(9), texts: [' \n' + '甲'.repeat(9) + '\n '] });
  await assert.rejects(f.run(), { code: 'WRITING_NO_EFFECT' });
  assert.equal(f.requests.length, 1);
  assert.equal(f.checkpoints.length, 2);
  assert.equal(f.checkpoints[1].artifact.id, 'attempt-1');
  assert.equal(f.checkpoints[1].artifact.content, ' \n' + '甲'.repeat(9) + '\n ');
  assert.deepEqual(f.checkpoints[1].history, [hash('甲'.repeat(9)), hash('甲'.repeat(9))]);
});
test('A to B to A cycle keeps the real last response and stops', async () => {
  const a = '甲'.repeat(9),
    b = '乙'.repeat(8),
    f = fixture({ initial: a, texts: [b, a] });
  await assert.rejects(f.run(), { code: 'WRITING_NO_EFFECT' });
  assert.equal(f.requests.length, 2);
  assert.equal(f.checkpoints.at(-1).artifact.id, 'attempt-2');
  assert.deepEqual(f.checkpoints.at(-1).history, [hash(a), hash(b), hash(a)]);
});
test('historical initial SHA does not count as a newly repeated response', async () => {
  const initial = '甲'.repeat(9),
    previousHashes = [hash(initial)],
    f = fixture({ initial, previousHashes, texts: ['乙'.repeat(4)] });
  const r = await f.run();
  assert.equal(r.attempts, 1);
  assert.deepEqual(r.history, [hash(initial), hash('乙'.repeat(4))]);
  assert.deepEqual(previousHashes, [hash(initial)]);
});
test('new response returning to an old historical SHA is saved then rejected even if length fits', async () => {
  const old = '乙'.repeat(4),
    f = fixture({ previousHashes: [hash(old)], texts: [old] });
  await assert.rejects(f.run(), { code: 'WRITING_NO_EFFECT' });
  assert.equal(f.checkpoints.at(-1).characters, 4);
  assert.equal(f.checkpoints.at(-1).artifact.id, 'attempt-1');
});
test('checkpoint history copies cannot corrupt cycle detection or the returned history', async () => {
  const f = fixture({ texts: ['乙'.repeat(4)] });
  f.options.onCandidate = (c) => {
    f.checkpoints.push({ ...c, history: c.history.slice() });
    c.history.length = 0;
    c.history.push(hash('unrelated'));
  };
  const r = await f.run();
  assert.deepEqual(r.history, [hash('甲'.repeat(12)), hash('乙'.repeat(4))]);
});
test('initial cancellation makes no model or checkpoint request', async () => {
  const controller = new AbortController();
  controller.abort();
  const f = fixture({ signal: controller.signal });
  await assert.rejects(f.run(), { code: 'WRITING_CANCELLED' });
  assert.equal(f.requests.length, 0);
  assert.equal(f.checkpoints.length, 0);
});
test('cancellation while asking does not publish a late candidate', async () => {
  const controller = new AbortController(),
    f = fixture({ signal: controller.signal });
  let asked = 0;
  f.options.ask = async () => {
    asked++;
    controller.abort();
    return saved('late', '乙'.repeat(4));
  };
  await assert.rejects(f.run(), { code: 'WRITING_CANCELLED' });
  assert.equal(asked, 1);
  assert.equal(f.checkpoints.length, 1);
});
test('cancellation while checkpointing prevents any subsequent request', async () => {
  const controller = new AbortController(),
    f = fixture({ signal: controller.signal });
  f.options.onCandidate = (c) => {
    f.checkpoints.push(c);
    controller.abort();
  };
  await assert.rejects(f.run(), { code: 'WRITING_CANCELLED' });
  assert.equal(f.checkpoints.length, 1);
  assert.equal(f.requests.length, 0);
});
test('cancellation queued between async source validation and asking prevents the request', async () => {
  const controller = new AbortController(),
    f = fixture({ signal: controller.signal });
  let checks = 0,
    asked = 0;
  f.options.assertSource = () => {
    if (++checks === 3) queueMicrotask(() => queueMicrotask(() => controller.abort()));
  };
  f.options.ask = () => {
    asked++;
    return saved('late', '乙'.repeat(4));
  };
  await assert.rejects(f.run(), { code: 'WRITING_CANCELLED' });
  assert.equal(asked, 0);
  assert.equal(f.checkpoints.length, 1);
});
for (const depth of [2, 3])
  test(
    'queued cancellation after a compliant checkpoint cannot resolve as success (microtasks ' +
      depth +
      ')',
    async () => {
      const controller = new AbortController(),
        f = fixture({ initial: '甲乙丙', signal: controller.signal });
      let checks = 0;
      const later = (n) => queueMicrotask(() => (n === 1 ? controller.abort() : later(n - 1)));
      f.options.assertSource = () => {
        if (++checks === 2) later(depth);
      };
      await assert.rejects(f.run(), { code: 'WRITING_CANCELLED' });
      assert.equal(f.checkpoints.length, 1);
      assert.equal(f.requests.length, 0);
    }
  );
test('actual API error object propagates unchanged and the initial checkpoint is retained', async () => {
  const error = Object.assign(new Error('fixture unavailable'), {
      code: 'PROVIDER_UNAVAILABLE',
      category: 'provider'
    }),
    f = fixture();
  f.options.ask = async () => {
    throw error;
  };
  await assert.rejects(f.run(), (e) => e === error);
  assert.equal(f.checkpoints.length, 1);
  assert.equal(f.sourceChecks.length, 4);
});
test('a caller cancellation error propagates unchanged', async () => {
  const error = Object.assign(new Error('caller stopped'), { code: 'WRITING_CANCELLED' }),
    f = fixture();
  f.options.ask = async () => {
    throw error;
  };
  await assert.rejects(f.run(), (e) => e === error);
});
test('source mismatch before initial checkpoint prevents all callbacks that could save or ask', async () => {
  const error = Object.assign(new Error('source changed'), { code: 'WRITING_DOCUMENT_CHANGED' }),
    f = fixture({
      assertSource: () => {
        throw error;
      }
    });
  await assert.rejects(f.run(), (e) => e === error);
  assert.equal(f.checkpoints.length, 0);
  assert.equal(f.requests.length, 0);
});
test('source change during model wait prevents the new candidate checkpoint', async () => {
  let current = true;
  const error = Object.assign(new Error('source changed'), { code: 'WRITING_DOCUMENT_CHANGED' }),
    f = fixture({
      assertSource: () => {
        if (!current) throw error;
      }
    });
  f.options.ask = async () => {
    current = false;
    return saved('changed-source', '乙'.repeat(4));
  };
  await assert.rejects(f.run(), (e) => e === error);
  assert.equal(f.checkpoints.length, 1);
});
test('source change during checkpoint is checked after the await and prevents further work', async () => {
  let current = true;
  const error = Object.assign(new Error('source changed'), { code: 'WRITING_DOCUMENT_CHANGED' }),
    f = fixture({
      assertSource: () => {
        if (!current) throw error;
      }
    });
  f.options.onCandidate = async (c) => {
    f.checkpoints.push(c);
    current = false;
  };
  await assert.rejects(f.run(), (e) => e === error);
  assert.equal(f.requests.length, 0);
});
test('async source checks surround each checkpoint and actual request', async () => {
  const events = [],
    f = fixture({ texts: ['乙'.repeat(4)] });
  f.options.assertSource = async () => {
    await Promise.resolve();
    events.push('source');
  };
  f.options.onCandidate = async (c) => {
    await Promise.resolve();
    events.push('save:' + c.attempt);
  };
  f.options.ask = async () => {
    events.push('ask');
    return saved('new', '乙'.repeat(4));
  };
  await f.run();
  assert.deepEqual(events, [
    'source',
    'save:0',
    'source',
    'source',
    'ask',
    'source',
    'source',
    'save:1',
    'source'
  ]);
});
test('checkpoint failure propagates unchanged without another model request', async () => {
  const error = new Error('fixture disk write failed'),
    f = fixture({
      onCandidate: async () => {
        throw error;
      }
    });
  await assert.rejects(f.run(), (e) => e === error);
  assert.equal(f.requests.length, 0);
  assert.equal(f.sourceChecks.length, 2);
});
test('invalid or infeasible budgets never call the model or checkpoint callback', async () => {
  for (const [hardLow, hardHigh] of [
    [0, 0],
    [-1, 2],
    [5, 4],
    [1, 0],
    [1.1, 4],
    [1, Infinity],
    [NaN, 4],
    [1, Number.MAX_SAFE_INTEGER + 1]
  ]) {
    const f = fixture({ hardLow, hardHigh });
    await assert.rejects(f.run(), { code: 'WRITING_LENGTH_BUDGET' });
    assert.equal(f.requests.length, 0);
    assert.equal(f.checkpoints.length, 0);
  }
});
test('one-character exact interval is valid', async () => {
  const f = fixture({ initial: '甲', hardLow: 1, hardHigh: 1 });
  const r = await f.run();
  assert.equal(r.characters, 1);
  assert.equal(r.attempts, 0);
});
test('caller Unicode effective counting is used instead of UTF16 string length', async () => {
  const text = '😀甲\u200b乙',
    f = fixture({ initial: ' \n' + text + '\n ', hardLow: 3, hardHigh: 3 });
  const r = await f.run();
  assert.equal(r.characters, 3);
  assert.equal(r.body, text);
  assert.equal(r.bodySha256, hash(text));
  assert.equal(r.attempts, 0);
});
test('invalid counter result cannot silently pass or cause an infinite repair loop', async () => {
  const f = fixture({ count: () => NaN });
  await assert.rejects(f.run(), { code: 'WRITING_DRAFT_PROTOCOL' });
  assert.equal(f.requests.length, 0);
  assert.equal(f.checkpoints.length, 0);
});
test('missing saved-artifact identity is a protocol stop', async () => {
  const f = fixture();
  f.options.initial = { content: '甲乙丙' };
  await assert.rejects(f.run(), { code: 'WRITING_DRAFT_PROTOCOL' });
  assert.equal(f.checkpoints.length, 0);
  assert.equal(f.requests.length, 0);
});
