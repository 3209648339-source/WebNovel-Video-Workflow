'use strict';
const { createHash } = require('node:crypto');
const { normalizeManuscriptPatch } = require('./writing-manuscript-patch.cjs');
const sha = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
// Recovery from an output-length failure. All chapters remain available as read-only
// context; only one chapter may be returned per request. No partial commit is made.
async function requestChapterRepairBatch({
  sources,
  allowedChapters,
  context,
  prompt,
  ask,
  assertSource,
  checkpoint,
  saveCheckpoint,
  signal,
  prepareContext,
  readArtifact
} = {}) {
  const active = async () => {
    if (signal?.aborted) fail('WRITING_CANCELLED', '已停止分章返修，完整候选已保留。');
    await assertSource();
    if (signal?.aborted) fail('WRITING_CANCELLED', '已停止分章返修。');
  };
  const targets = sources.filter((s) => allowedChapters.includes(s.chapter)),
    binding = sha({ sources, allowedChapters, context, prompt });
  if (!targets.length) fail('WRITING_REVISION_SCOPE', '没有获准的分章返修范围。');
  let state =
    checkpoint?.binding === binding
      ? structuredClone(checkpoint)
      : { schema: 'shengjiang.chapter-repair-batch.v1', binding, responses: [] };
  if (
    state.schema !== 'shengjiang.chapter-repair-batch.v1' ||
    !Array.isArray(state.responses) ||
    new Set(state.responses.map((x) => x.chapter)).size !== state.responses.length ||
    state.responses.some((x) => !targets.some((s) => s.chapter === x.chapter))
  )
    fail('WRITING_REPAIR_CHECKPOINT', '分章返修检查点无效。');
  const results = [];
  for (const source of targets) {
    await active();
    let saved = state.responses.find((x) => x.chapter === source.chapter),
      raw,
      result;
    if (saved) {
      if (
        typeof saved.content !== 'string' ||
        sha(saved.content) !== saved.sha256 ||
        !saved.artifactId
      )
        fail('WRITING_REPAIR_CHECKPOINT', '已存分章响应发生变化。');
      raw = JSON.parse(saved.content);
      if (readArtifact) {
        const a = await readArtifact(saved.artifactId);
        if (!a || a.sha256 !== saved.responseArtifactSha256 || sha(a.content) !== a.sha256)
          fail('WRITING_REPAIR_CHECKPOINT', '分章检查点缺少匹配的实际响应工件。');
        let actual;
        try {
          actual = JSON.parse(
            a.content
              .trim()
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/, '')
          );
        } catch {
          fail('WRITING_REPAIR_CHECKPOINT', '原始分章响应不完整。');
        }
        if (JSON.stringify(actual) !== saved.content)
          fail('WRITING_REPAIR_CHECKPOINT', '分章缓存与原始模型响应不符。');
      }
      result = normalizeManuscriptPatch(raw, {
        sources,
        allowedChapters: [source.chapter],
        allowEmpty: true
      });
    } else {
      const localContext = {
        ...(prepareContext ? await prepareContext(source) : context),
        repairBatch: {
          schema: state.schema,
          binding,
          chapter: source.chapter,
          allowedChapters: [source.chapter],
          sourceSha256: source.sha256,
          readOnlyChapters: sources
            .filter((s) => s.chapter !== source.chapter)
            .map((s) => s.chapter)
        }
      };
      const artifact = await ask(
        prompt +
          '\n本次按章恢复完整请求。此次只提交chapter=' +
          source.chapter +
          '的局部精确补丁，其他章只读依赖按本次材料边界提供，禁止输出或修改。确需结构调整也最多输出本章完整正文。若本章无须改动，输出{"replacements":[],"changes":[]}。不要重复全稿、审读报告或大段理由；不恢复截断JSON片段。',
        localContext
      );
      await active();
      if (
        !artifact?.id ||
        typeof artifact.content !== 'string' ||
        sha(artifact.content) !== artifact.sha256
      )
        fail('WRITING_PATCH_ARTIFACT', '未取得实际保存的完整分章响应。');
      try {
        raw = JSON.parse(
          artifact.content
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, '')
        );
      } catch {
        fail('WRITING_PATCH_JSON', '分章返修JSON不完整，未提交任何章节。');
      }
      result = normalizeManuscriptPatch(raw, {
        sources,
        allowedChapters: [source.chapter],
        allowEmpty: true
      });
      saved = {
        chapter: source.chapter,
        artifactId: artifact.id,
        content: JSON.stringify(raw),
        sha256: sha(JSON.stringify(raw)),
        responseArtifactSha256: artifact.sha256
      };
      state.responses.push(saved);
      await saveCheckpoint(structuredClone(state));
      await active();
    }
    results.push(result);
  }
  const revisions = results.flatMap((x) => x.normalized.revisions);
  if (!revisions.length)
    fail('WRITING_NO_EFFECT', '分章返修没有产生实际修改，原稿及全部响应保留。');
  await active();
  return {
    raw: {
      revisions,
      changes: results.flatMap((x) =>
        Array.isArray(x.normalized.changes) ? x.normalized.changes : []
      )
    },
    evidence: state
  };
}
module.exports = { requestChapterRepairBatch };
