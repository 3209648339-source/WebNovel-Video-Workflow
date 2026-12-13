'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  crypto = require('node:crypto');
const {
  LAYOUT_BOUNDARY_SCHEMA,
  createLayoutBoundaryCatalog,
  applyLayoutBoundaryDecisions
} = require('../app/core/writing-layout-boundaries.cjs');
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex'),
  source = (text, chapter = 1) => ({ chapter, text, sha256: hash(text) });
const reply = (s, decisions) => ({
  chapter: s.chapter,
  sourceSha256: s.sha256,
  boundaryDecisions: decisions
});
const choose = (c) => ({
  id: c.id,
  action: c.action,
  reason:
    c.action === 'split'
      ? '左侧核实眼前观察，右侧转入下一项实际打算，阅读任务已变。'
      : '前后是同一秒的连续动作，合并可保留直接承接。'
});
const content = (result) => result.patch.replacements[0].replacement;
const rejects = (r, s) =>
  assert.throws(
    () => applyLayoutBoundaryDecisions(r, s),
    (e) => e.code === 'WRITING_LAYOUT_BOUNDARY'
  );

test('a catalog is a deterministic source-bound menu and never changes or selects source text', () => {
  const s = source('她看了一眼。账还没有算完！\n\n“稍等。”她把纸放下。'),
    original = structuredClone(s),
    catalog = createLayoutBoundaryCatalog(s);
  assert.equal(catalog.schema, LAYOUT_BOUNDARY_SCHEMA);
  assert.equal(catalog.sourceSha256, s.sha256);
  assert.equal(catalog.chapter, 1);
  assert.deepEqual(createLayoutBoundaryCatalog(s), catalog);
  assert.deepEqual(s, original);
  assert(catalog.candidates.some((c) => c.action === 'split'));
  assert(catalog.candidates.some((c) => c.action === 'merge'));
  assert(
    catalog.candidates.every(
      (c) =>
        !Object.hasOwn(c, 'start') &&
        !Object.hasOwn(c, 'end') &&
        !Object.hasOwn(c, 'offset') &&
        !Object.hasOwn(c, 'replacement')
    )
  );
});

test('split candidates follow complete terminal punctuation and necessary closing quotes', () => {
  const s = source('他问：“现在走吗？！”林知夏点头。她拿起包。'),
    catalog = createLayoutBoundaryCatalog(s);
  assert.equal(catalog.candidates.length, 2);
  assert.equal(catalog.candidates[0].before, '他问：“现在走吗？！”');
  const result = applyLayoutBoundaryDecisions(reply(s, [choose(catalog.candidates[0])]), s);
  assert.equal(content(result), '他问：“现在走吗？！”\n\n林知夏点头。她拿起包。');
  assert.equal(result.evidence.selectedCount, 1);
  assert.equal(result.evidence.candidateCount, 2);
});

test('an unselected candidate inside continuous dialogue remains byte-identical', () => {
  const s = source('“我知道。可是今天不能走。”她把账本摊开。她还要核对金额。'),
    catalog = createLayoutBoundaryCatalog(s),
    selected = catalog.candidates.find((c) => c.before.endsWith('她把账本摊开。'));
  assert(selected);
  const result = applyLayoutBoundaryDecisions(reply(s, [choose(selected)]), s);
  assert(content(result).startsWith('“我知道。可是今天不能走。”她把账本摊开。\n\n'));
  assert(!content(result).includes('我知道。\n\n'));
});

test('a complete quotation has no internal split candidates even when it contains several sentence stops', () => {
  const s = source(
      '“我知道。我不是来送衣服的。我给你重做一件，不收钱。”罗红把料子展开。她再量袖长。'
    ),
    catalog = createLayoutBoundaryCatalog(s);
  assert(catalog.candidates.length > 0);
  assert(
    catalog.candidates.every(
      (c) => !c.before.endsWith('“我知道。') && !c.before.endsWith('我不是来送衣服的。')
    )
  );
  assert(catalog.candidates.some((c) => c.before.endsWith('不收钱。”')));
  assert.equal(
    s.text,
    '“我知道。我不是来送衣服的。我给你重做一件，不收钱。”罗红把料子展开。她再量袖长。'
  );
});

test('broken existing quotation paragraphs remain merge options without creating further internal splits', () => {
  const s = source(
      '“我知道。\n\n我不是来送衣服的。\n\n我给你重做一件，不收钱。”\n\n她把料子展开。'
    ),
    catalog = createLayoutBoundaryCatalog(s),
    merges = catalog.candidates.filter((c) => c.action === 'merge');
  assert.equal(catalog.candidates.filter((c) => c.action === 'split').length, 0);
  assert.equal(merges.length, 3);
  const result = applyLayoutBoundaryDecisions(reply(s, merges.slice(0, 2).map(choose)), s);
  assert.equal(
    content(result),
    '“我知道。我不是来送衣服的。我给你重做一件，不收钱。”\n\n她把料子展开。'
  );
});

for (const text of [
  '“她说：‘等等。别急。’我还在想。”她把本子合上。',
  '「先等等。『不要急。』我还在看。」她把本子合上。',
  '"先等等。不要急。"她把本子合上。'
])
  test(`nested and ASCII paired quotations remain intact: ${text}`, () => {
    const catalog = createLayoutBoundaryCatalog(source(text));
    assert.equal(catalog.candidates.filter((c) => c.action === 'split').length, 1);
    assert(
      catalog.candidates[0].before.endsWith('”') ||
        catalog.candidates[0].before.endsWith('」') ||
        catalog.candidates[0].before.endsWith('"')
    );
  });

test('long or originally unclosed speech is not silently split to meet a numeric paragraph target', () => {
  const long = '“' + '这一句话仍是同一个人的解释。'.repeat(8) + '”',
    unclosed = '“我知道。可我仍然没有想好。';
  assert.equal(createLayoutBoundaryCatalog(source(long)).candidates.length, 0);
  assert.equal(createLayoutBoundaryCatalog(source(unclosed)).candidates.length, 0);
});

test('selected split and merge decisions alone move whitespace and preserve every other original byte', () => {
  const s = source(
      '\ufeff  她😀说：“等等！”  随后低头算账。\r\n\r\n  她把纸收好。最后看了一眼门口。\r\n'
    ),
    catalog = createLayoutBoundaryCatalog(s),
    split = catalog.candidates.find((c) => c.action === 'split'),
    merge = catalog.candidates.find((c) => c.action === 'merge'),
    result = applyLayoutBoundaryDecisions(reply(s, [choose(merge), choose(split)]), s),
    next = content(result);
  assert(next.startsWith('\ufeff  她😀说：“等等！”\r\n\r\n'));
  assert(next.endsWith('最后看了一眼门口。\r\n'));
  assert.equal(next.replace(/\s/gu, ''), s.text.replace(/\s/gu, ''));
  assert.equal(result.evidence.sourceSha256, s.sha256);
  assert.equal(result.evidence.sha256, hash(next));
  for (const keep of result.evidence.preserved) {
    const original = s.text.slice(keep.sourceStart, keep.sourceEnd),
      current = next.slice(keep.resultStart, keep.resultEnd);
    assert.equal(current, original);
    assert.equal(hash(current), keep.sha256);
  }
  assert.equal(
    s.text,
    '\ufeff  她😀说：“等等！”  随后低头算账。\r\n\r\n  她把纸收好。最后看了一眼门口。\r\n'
  );
});

test('a single CRLF is a soft line rather than an existing blank paragraph boundary', () => {
  const s = source('她看了一眼。\r\n又把纸放下。\r\n\r\n下一件事还没开始。'),
    catalog = createLayoutBoundaryCatalog(s);
  assert.equal(catalog.candidates.filter((c) => c.action === 'merge').length, 1);
  const split = catalog.candidates.find((c) => c.action === 'split');
  assert(split);
  assert.equal(
    content(applyLayoutBoundaryDecisions(reply(s, [choose(split)]), s)),
    '她看了一眼。\r\n\r\n又把纸放下。\r\n\r\n下一件事还没开始。'
  );
});

test('leading or trailing blank space is not exposed as an automatic merge and a final full stop is not a fake split', () => {
  const s = source('\n\n她放下纸。\n\n'),
    catalog = createLayoutBoundaryCatalog(s);
  assert.deepEqual(catalog.candidates, []);
  rejects(reply(s, []), s);
});

for (const mode of [
  'unknown-id',
  'duplicate-id',
  'opposite-action',
  'empty',
  'blank-reason',
  'missing-action',
  'wrong-chapter',
  'stale-sha',
  'offset',
  'new-text',
  'mixed-revisions',
  'decision-offset',
  'decision-new-text'
])
  test(`reject invalid or conflicting boundary authority: ${mode}`, () => {
    const s = source('她看了一眼。账还没有算完。\n\n她把纸放下。'),
      catalog = createLayoutBoundaryCatalog(s),
      decision = choose(catalog.candidates[0]),
      r = reply(s, [decision]);
    if (mode === 'unknown-id') decision.id = 'S9999';
    if (mode === 'duplicate-id')
      r.boundaryDecisions.push({ ...decision, reason: '另一条重复理由' });
    if (mode === 'opposite-action')
      decision.action = decision.action === 'split' ? 'merge' : 'split';
    if (mode === 'empty') r.boundaryDecisions = [];
    if (mode === 'blank-reason') decision.reason = ' \n ';
    if (mode === 'missing-action') delete decision.action;
    if (mode === 'wrong-chapter') r.chapter = 2;
    if (mode === 'stale-sha') r.sourceSha256 = '0'.repeat(64);
    if (mode === 'offset') r.offset = 4;
    if (mode === 'new-text') r.text = '新写的句子';
    if (mode === 'mixed-revisions') r.revisions = [];
    if (mode === 'decision-offset') decision.offset = 3;
    if (mode === 'decision-new-text') decision.replacement = '新写的句子';
    rejects(r, s);
  });

test('changed source text or chapter identity invalidates an otherwise valid selected ID', () => {
  const s = source('她看了一眼。账还没有算完。'),
    catalog = createLayoutBoundaryCatalog(s),
    r = reply(s, [choose(catalog.candidates[0])]);
  rejects(r, { ...s, text: s.text.replace('。', '！') });
  rejects(r, source(s.text, 2));
  assert.throws(
    () => createLayoutBoundaryCatalog(null),
    (e) => e.code === 'WRITING_LAYOUT_BOUNDARY'
  );
});
