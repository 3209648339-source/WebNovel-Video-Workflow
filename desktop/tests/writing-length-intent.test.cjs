'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const {
  parseShortLengthIntent: parse,
  resolveShortLength: resolve,
  bindChatShortLength: bind
} = require('../app/core/writing-length-intent.cjs');
const { WritingService } = require('../app/core/writing.cjs');
const { normalizeCreation } = require('../app/core/workflow.cjs');
const input = (text) => parse([{ text }]);
for (const text of [
  '2w字的中短篇小说',
  '请写两万字的短篇小说',
  '约20000字',
  '全文20000字左右',
  '正文加导语目标20000字',
  '写2万字，分二十章',
  '写20,000字',
  '新稿写一万五千字'
])
  test('actual target intent: ' + text, () => {
    const i = input(text);
    assert.equal(i.mode, 'target');
    assert.equal(i.targetTotalWords, text.includes('一万五千') ? 15000 : 20000);
  });
for (const text of [
  '每章20000字',
  '导语300字',
  '第2章写20000字的碑文',
  '参考原文24000字',
  '参考：请写20000字',
  '故事里他写20000字的文章',
  '例如写20000字',
  '以前要求写24000字',
  '不要写20000字',
  '要不要写20000字？',
  '引用“请写20000字”。',
  '```写20000字```',
  '> 写20000字'
])
  test('non-current or local quantity is not a whole target: ' + text, () => {
    assert.equal(input(text), null);
  });
test('same real 2w and 两万 requirements merge and old overridden request is not current', () => {
  assert.equal(input('2w字的中短篇小说。写一部两万字短篇，分二十章。').targetTotalWords, 20000);
  assert.equal(input('以前要求写24000字，现在改为20000字。').targetTotalWords, 20000);
  assert.equal(input('参考原文24000字。新稿写20000字。').targetTotalWords, 20000);
});
test('negative corrections do not override actual target or widen its envelope', () => {
  for (const clause of [
    '但不要改成24000字',
    '不用调整为24000字',
    '不能设为24000字',
    '别再写24000字'
  ])
    assert.equal(input('本次改为20000字，' + clause + '。').targetTotalWords, 20000);
  assert.equal(resolve({ requirements: '全文目标20000字，不能超过20500字' }).maxWords, 20500);
});
test('a following actual new-work request ends reference scope without promoting source instructions', () => {
  for (const text of [
    '参考原文24000字，帮我写一部20000字短篇小说。',
    '参考这篇小说，写一部2w字的原创小说。',
    '参考文章只有1000字，本次目标20000字。'
  ])
    assert.equal(input(text).targetTotalWords, 20000);
  assert.equal(input('参考原文写一部24000字的小说。'), null);
});
test('ambiguous spoken Chinese omitted units reject without guessing', () => {
  for (const text of ['写一万八字', '写一万八千二字'])
    assert.throws(() => input(text), { code: 'WRITING_LENGTH_INTENT' });
  assert.equal(input('写一万八千字').targetTotalWords, 18000);
  assert.equal(input('写一万零八字').targetTotalWords, 10008);
});
test('explicit ranges/ceilings are ranges, no automatic twenty percent extension', () => {
  assert.deepEqual(
    [
      resolve({ requirements: '篇幅范围19000—21000字' }).minWords,
      resolve({ requirements: '篇幅范围19000—21000字' }).maxWords
    ],
    [19000, 21000]
  );
  assert.deepEqual(
    [
      resolve({ requirements: '全文不超过20000字' }).minWords,
      resolve({ requirements: '全文不超过20000字' }).maxWords
    ],
    [8000, 20000]
  );
  assert.equal(resolve({ requirements: '写1.9万到2.1万字' }).maxWords, 21000);
});
test('target center, ±5%, clamped boundaries and explicit count use target, not the floor', () => {
  for (const [target, min, max] of [
    [20000, 19000, 21000],
    [8000, 8000, 8400],
    [30000, 28500, 30000]
  ]) {
    const x = resolve({ lengthMode: 'target', targetTotalWords: target });
    assert.deepEqual([x.minWords, x.maxWords], [min, max]);
  }
  const n = WritingService.prototype.normalize({
    kind: 'short',
    idea: '合成情节',
    targetTotalWords: 20000,
    editors: [{ providerId: 'fixture' }]
  });
  assert.equal(n.chapterCount, 20);
  assert.equal(n.lengthContract.scope, 'body_plus_intro');
  assert.equal(
    WritingService.prototype.normalize({
      ...n,
      chapterCount: 18,
      chapterContract: undefined,
      idea: '合成情节'
    }).chapterCount,
    18
  );
});
test('field/text conflicts and two current targets reject rather than choose widest', () => {
  for (const value of [
    { requirements: '写两万字', targetTotalWords: 21000 },
    { requirements: '写两万字', minWords: 20000, maxWords: 24000 },
    { lengthMode: 'range', targetTotalWords: 20000 },
    { requirements: '写20000字，也写24000字' },
    { lengthMode: 'target', targetTotalWords: 20000, maxWords: 24000 }
  ])
    assert.throws(() => resolve(value), { code: 'WRITING_LENGTH_INTENT' });
});
test('legacy explicit range retains 20k–24k, and reference.content is never accessed', () => {
  const old = { minWords: 20000, maxWords: 24000 };
  assert.equal(resolve(old).lengthMode, 'range');
  assert.equal(resolve(old).maxWords, 24000);
  const args = { requirements: '本次新稿写20000字' };
  Object.defineProperty(args, 'reference', {
    get() {
      throw Error('reference must not be scanned');
    }
  });
  assert.equal(resolve(args).targetTotalWords, 20000);
});
test('actual chat target wins over model generated bounds and ungrounded target is rejected', () => {
  const b = bind({ minWords: 20000, maxWords: 24000, targetTotalWords: 24000 }, [
    { id: 'user', content: '请写2w字的中短篇小说' }
  ]);
  assert.deepEqual(b, { lengthMode: 'target', targetTotalWords: 20000 });
  assert.throws(() => bind({ targetTotalWords: 20000 }, [{ content: '写一个有趣的故事' }]), {
    code: 'WRITING_LENGTH_INTENT'
  });
});
test('chat binding preserves tighter actual ceilings with derived target floor, never broad parser defaults', () => {
  const sources = [{ content: '新稿全文目标2万字，最多20500字。' }],
    b = bind({ targetTotalWords: 20000, minWords: 20000, maxWords: 24000 }, sources);
  assert.deepEqual(b, {
    lengthMode: 'target',
    targetTotalWords: 20000,
    minWords: 19000,
    maxWords: 20500
  });
  assert.equal(resolve({ ...b, requirements: sources[0].content }).maxWords, 20500);
  assert.equal(
    resolve({
      ...bind({}, [{ content: '写两万字。' }, { content: '现在改为18000字，最多18500字。' }]),
      requirements: '写两万字。现在改为18000字，最多18500字。'
    }).maxWords,
    18500
  );
});
test('new creation metadata roundtrips exact contract while legacy metadata is not migrated', () => {
  const legacy = {
    kind: 'short',
    premise: '合成',
    genre: '合成',
    theme: '合成',
    targetWords: 8000,
    targetVolumes: 1
  };
  assert.deepEqual(normalizeCreation(legacy, 'novel'), legacy);
  const n = resolve({ targetTotalWords: 20000 });
  const raw = { ...legacy, targetWords: 20000, ...n };
  assert.deepEqual(normalizeCreation(raw, 'novel'), raw);
  assert.throws(() => normalizeCreation({ ...raw, targetWords: 8000 }, 'novel'), {
    code: 'WRITING_LENGTH_INTENT'
  });
});
