'use strict';
// Local synthetic chapter selection. Never load an author request.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { StudioHost } = require('../app/core/host.cjs');
const sha = (value) =>
  crypto
    .createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const sampleRequest = {
  revisionChapters: [4, 5, 8, 9],
  instruction: '请实际返修第4、5、8、9章，补足每章开头与前文的衔接。其余章节逐字保留，不改标题，不改导语。'
};
async function fixture(t, { reviewOnly = false, status = 'needs_review' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sj-enumeration-scope-')),
    host = new StudioHost(path.join(root, 'profile'), {
      fetchImpl: async () => {
        throw Error('External network forbidden in scope test');
      }
    });
  let scheduled = 0;
  host.writing.schedule = () => scheduled++;
  t.after(async () => {
    await host.close();
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('sj-enumeration-scope-'));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const provider = await host.execute('assistant.providers.save', {
    name: 'local synthetic',
    model: 'scope-fixture',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1'
  });
  const started = await host.execute('writing.start', {
      kind: 'short',
      idea: '仅合成协议正文',
      minWords: 22000,
      maxWords: 24000,
      chapterCount: 10,
      editors: [{ providerId: provider.id }],
      requestId: crypto.randomUUID()
    }),
    key = { projectId: started.projectId, id: started.id },
    r = host.writing.get(key);
  r.status = status;
  r.currentStep = 'final_review';
  r.callCount = 91;
  r.packaging = { title: '合成原标题', guide: '合成原导语' };
  r.chapters = Array.from({ length: 10 }, (_, i) => {
    const text = `这是第${i + 1}组合成正文。\n\n这个来源不得被范围解析改动。`,
      a = host.writing.add(r, 'draft', '合成当前章', text);
    return { number: i + 1, title: '合成章' + (i + 1), text, sha256: sha(text), artifactId: a.id };
  });
  r.revisionScope = {
    chapters: r.chapters.map((c) => c.number),
    protectedChapters: [],
    lockedPackaging: ['title', 'guide'],
    sourceChapters: r.chapters.map((c) => ({ number: c.number, sha256: c.sha256 })),
    instructionSha256: sha('old synthetic scope')
  };
  r.approvedFirstHalf = {
    chapters: r.chapters.slice(0, 5).map((c) => ({ number: c.number, sha256: c.sha256 }))
  };
  if (reviewOnly)
    r.reviewOnlyFeedback = {
      instructionSha256: sha('previous synthetic report-only route'),
      documentHash: r.baseline.documentHash,
      chapters: r.chapters.map((c) => ({ number: c.number, sha256: c.sha256 })),
      packagingSha256: sha(r.packaging),
      allowPackaging: false
    };
  host.writing.write(r);
  const original = structuredClone(r),
    project = await host.execute('project.get', { id: r.projectId });
  return {
    host,
    key,
    original,
    project,
    get scheduled() {
      return scheduled;
    },
    get: () => host.writing.get(key),
    resume: (instruction, revisionChapters) =>
      host.execute('writing.resume', {
        ...key,
        requestId: crypto.randomUUID(),
        instruction,
        ...(revisionChapters ? { revisionChapters } : {})
      })
  };
}
function unchanged(f) {
  const r = f.get();
  assert.deepEqual(r.chapters, f.original.chapters);
  assert.deepEqual(r.packaging, f.original.packaging);
  assert.deepEqual(r.approvedFirstHalf, f.original.approvedFirstHalf);
  assert.equal(r.callCount, 91);
  assert.equal(f.host.store._get(f.key.projectId).contentHash, f.project.contentHash);
}
for (const structured of [true, false])
  test(
    'the synthetic feedback replaces stale read-only scope with exactly 4,5,8,9 ' +
      (structured ? 'with structured scope' : 'from text alone'),
    async (t) => {
      const f = await fixture(t, { reviewOnly: true });
      await f.resume(
        sampleRequest.instruction,
        structured ? sampleRequest.revisionChapters : undefined
      );
      const r = f.get();
      assert.equal(r.revisionInstruction, sampleRequest.instruction);
      assert(!r.reviewOnlyFeedback);
      assert.deepEqual(r.revisionScope.chapters, [4, 5, 8, 9]);
      assert.deepEqual(
        r.revisionScope.sourceChapters.map((c) => c.number),
        [4, 5, 8, 9]
      );
      assert.deepEqual(r.revisionScope.lockedPackaging.sort(), ['guide', 'title']);
      assert.equal(r.revisionScope.instructionSha256, sha(sampleRequest.instruction));
      assert.equal(r.input.chapterCount, 10);
      assert.deepEqual([r.input.minWords, r.input.maxWords], [22000, 24000]);
      assert.equal(f.scheduled, 2);
      unchanged(f);
      const sources = f.host.writing.manuscriptSources(r),
        valid = {
          replacements: [
            {
              chapter: 4,
              quote: '这个来源不得被范围解析改动。',
              replacement: '只有第四组获得这一条合成修改。'
            }
          ]
        };
      const patch = f.host.writing.normalizedManuscriptPatch(r, valid, sources);
      assert.deepEqual(
        patch.normalized.revisions.map((x) => x.chapter),
        [4]
      );
      assert.throws(() =>
        f.host.writing.normalizedManuscriptPatch(
          r,
          { replacements: [{ ...valid.replacements[0], chapter: 10 }] },
          sources
        )
      );
      assert.throws(
        () =>
          f.host.writing.assertRevisionPatch(
            r,
            [{ chapter: 0, text: '# 偷换标题\n\n合成原导语\n.....' }],
            true
          ),
        { code: 'WRITING_REVISION_SCOPE' }
      );
      unchanged(f);
    }
  );
for (const target of [
  '第4、5、8、9章',
  '第四、五、八、九章',
  '第4,5,8,9章',
  '第4，5，8，9章',
  '第4章、第5章、第8章和第9章',
  '第四章、第五章、第八章及第九章',
  '第４、５、８、９章'
])
  test('explicit enumeration target keeps every chapter: ' + target, async (t) => {
    const f = await fixture(t);
    await f.resume(`请实际返修${target}，其余章节逐字保留，不改标题，不改导语。`);
    assert.deepEqual(f.get().revisionScope.chapters, [4, 5, 8, 9]);
    assert(f.get().revisionInstruction);
    assert(!f.get().reviewOnlyFeedback);
    unchanged(f);
  });
for (const instruction of [
  '是否需要返修第4、5章？',
  '修改第4、5章好不好？',
  '第4、5章要不要修改？',
  '编辑建议返修第4、5章。',
  '上次编辑要求返修第4、5章。',
  '“返修第4、5章”。'
])
  test(
    'question, retelling or quotation cannot become a ready-draft edit: ' + instruction,
    async (t) => {
      const f = await fixture(t, { status: 'ready_for_user' });
      await assert.rejects(f.resume(instruction, [4, 5]), { code: 'WRITING_FEEDBACK_INTENT' });
      assert(!f.get().revisionInstruction);
      assert.equal(f.scheduled, 1);
      unchanged(f);
    }
  );
for (const instruction of [
  '不需要返修第4、5章。',
  '不要实际返修第4、5章。',
  '不要对第4、5章进行修改。',
  '报告原话是“返修第4、5章”。请只核验其依据。'
])
  test('negative or report-only feedback preserves a ready draft: ' + instruction, async (t) => {
    const f = await fixture(t, { status: 'ready_for_user' });
    await f.resume(instruction);
    assert(!f.get().revisionInstruction);
    assert(f.get().reviewOnlyFeedback);
    unchanged(f);
  });
for (const [instruction, expected] of [
  ['只返修第4、5章，第5章不要返修。', [4]],
  ['只返修第4章，第5、8、9章逐字保留。', [4]],
  ['参照第10章修正第4、5章，其余逐字保留。', [4, 5]],
  ['只返修第4章。第10章已经修改过了。', [4]],
  ['请只修改第4、5章，其余章节逐字保留。修后全文检查漏改。', [4, 5]],
  ['只返修第4章，参照第10章已保存的事实。修后重新审读全文。', [4]]
])
  test(
    'protection, evidence and full reading never widen chapter edits: ' + instruction,
    async (t) => {
      const f = await fixture(t);
      await f.resume(instruction);
      assert.deepEqual(f.get().revisionScope.chapters, expected);
      unchanged(f);
    }
  );
test('structured chapters cannot add a factual-reference chapter or override an explicit lock', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.resume(sampleRequest.instruction, [4, 5, 8, 9, 10]), {
    code: 'WRITING_REVISION_SCOPE'
  });
  await assert.rejects(f.resume('只返修第4、5章，第5章不要返修。', [4, 5]), {
    code: 'WRITING_REVISION_SCOPE'
  });
  assert.equal(f.scheduled, 1);
  unchanged(f);
});
