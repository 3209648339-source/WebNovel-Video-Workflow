'use strict';
// Only actual state-changing work can substantiate a completion claim. Read,
// preview, export, cancellation and planning receipts are not a repair result.
const COMPLETION_ACTIONS = new Set([
  'project.save',
  'project.update',
  'project.restore',
  'project.setup',
  'project.source.import',
  'document.save',
  'shot.save',
  'shot.remove',
  'shots.merge',
  'canvas.save',
  'timeline.save',
  'character.save',
  'asset.import',
  'job.render',
  'video.tools.autoMix',
  'request.create',
  'review.save',
  'generation.start',
  'generation.completeExternal',
  'qc_canvas_film',
  'qc.canvas.start',
  'canvas.final.start',
  'canvas.node.create',
  'canvas.node.update',
  'canvas.node.remove',
  'canvas.node.saveAsset',
  'canvas.edge.connect',
  'canvas.edge.remove',
  'canvas.node.run',
  'character.voice.bind',
  'shot.video.adopt',
  'video.merge.apply',
  'video.retake.start',
  'video.retake.adopt',
  'video.long.start',
  'video.long.retry',
  'video.long.compose',
  'writing.start',
  'writing.feedback',
  'longform.start',
  'research.digest.start'
]);
const MANUSCRIPT_ACTIONS = new Set([
  'writing.start',
  'writing.feedback',
  'longform.start',
  'document.save',
  'project.restore'
]);
const FINISHED_STATUSES = new Set([
  'complete',
  'completed',
  'succeeded',
  'ready_for_user',
  'adopted'
]);
function completionClauses(text) {
  return String(text || '')
    .split(/[。！？\n，,；;]/)
    .filter(
      (clause) =>
        !/(?:尚未|还未|还没|没有|并未|未能|不能|不代表|并不|未完成|未修复)/.test(clause) &&
        /(?:已经|已)(?:为你|帮你|全部)?(?:修复|修好|改好|完成修改|完成修正|完成修复|生成完|写完)|(?:修复|修正|修改|生成|写作|处理|全部)(?:已经|已)?完成|(?:修复|改|写)好了/.test(
          clause
        )
    );
}
function successReceipt(command, result) {
  const receipt = { command, ok: true, status: result?.status || result?.run?.status || null };
  if (command === 'video.tools.autoMix') {
    receipt.ok = Boolean(result?.asset?.id && result?.resultId);
    receipt.status = receipt.ok ? 'complete' : 'incomplete';
  }
  if (
    ['writing.start', 'writing.feedback', 'longform.start', 'writing.get', 'longform.get'].includes(
      command
    )
  ) {
    const run = result?.run || result;
    if (typeof run?.id === 'string' && typeof run?.projectId === 'string') {
      receipt.writingRunId = run.id;
      receipt.projectId = run.projectId;
    }
  }
  return receipt;
}
function finalReply(text, receipts = [], { observedWritingState } = {}) {
  const clauses = completionClauses(text),
    completed = clauses.length > 0,
    manuscript = clauses.some((clause) => /(?:正文|全稿|稿件|章节|前半|后半)/.test(clause));
  const failed = receipts.filter((r) => !r.ok);
  if (failed.length) {
    const notice =
      '本轮有 ' +
      failed.length +
      ' 项操作未执行成功，请以执行记录中的失败原因为准；不能视为相关功能已经修复或完成。';
    return notice + (completed ? '' : '\n\n' + text);
  }
  const mutations = receipts.filter(
    (r) =>
      r.ok &&
      COMPLETION_ACTIONS.has(r.command) &&
      (!manuscript || MANUSCRIPT_ACTIONS.has(r.command))
  );
  const observedCompletion = (r) =>
    observedWritingState?.status === 'ready_for_user' &&
    r.writingRunId &&
    r.writingRunId === observedWritingState.id &&
    r.projectId === observedWritingState.projectId;
  const incomplete = mutations.filter(
    (r) => r.status && !FINISHED_STATUSES.has(r.status) && !observedCompletion(r)
  );
  if (incomplete.length && completed)
    return '本轮只取得任务提交或进行中的回执，尚未取得修复、审读或生成完成的结果。请以任务中的实际状态为准。';
  if (!mutations.length && completed) {
    const read = receipts
      .filter((r) => r.ok && ['writing.get', 'longform.get'].includes(r.command))
      .at(-1);
    // writingNavigation observes both get and list in execution order. A later
    // list (including an empty list) must supersede an earlier task snapshot.
    const current = observedWritingState !== undefined ? observedWritingState : read;
    if (current?.status === 'ready_for_user')
      return (
        (current.adoptedSha
          ? '当前任务这一轮的模型创作与审读已完成。任务中已有候选稿采用记录，请阅读并核对作品中的当前正文；历史采用记录不等于作者已经审读通过。'
          : '当前任务这一轮的模型创作与审读已完成，正在等待你阅读与采用。') +
        '本轮只读取了状态，没有修改正文或代你批准。'
      );
    if (manuscript && receipts.some((r) => r.ok && COMPLETION_ACTIONS.has(r.command)))
      return '本轮没有取得正文修复或生成完成的回执。请以当前任务的实际状态为准。';
    return '本轮没有执行修改或生成，尚无完成回执。请以执行记录和任务中的实际状态为准。';
  }
  return text;
}
// The store returns a complete project after a write. The model only needs
// the committed fields and new revision to continue a sequence of edits.
function projectWriteReceipt(command, args, project) {
  if (!project?.id || !Number.isInteger(project.revision) ||
      !['project.create', 'project.save', 'character.save'].includes(command)) return project;
  const receipt = {
    id: project.id, name: project.name, type: project.type, market: project.market,
    revision: project.revision, fullTextIncluded: false
  };
  if (command === 'project.create' && project.creation) receipt.creation = {kind: project.creation.kind};
  if (command === 'project.save') {
    for (const key of Object.keys(args.patch || {}))
      if (Object.hasOwn(project, key)) receipt[key] = project[key];
  }
  if (command === 'character.save') {
    const cards = project.characters || [];
    const saved = args.character?.id ? cards.find((c) => c.id === args.character.id) : cards.at(-1);
    if (saved) receipt.character = saved;
  }
  return receipt;
}
module.exports = { finalReply, successReceipt, projectWriteReceipt };
