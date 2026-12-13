'use strict';
const { estimateMessages } = require('./context-budget.cjs');

// Retry only a rejected input, within this already-authorized live turn. Never
// replay tools, complete a partial response, resume a cancelled job or grant a vote.
async function recoverContextCall({ run, messages, call, compact, onRecovery, signal }) {
  try {
    return { answer: await call(messages), messages };
  } catch (error) {
    if (
      error.code !== 'PROVIDER_CONTEXT_LIMIT' ||
      error.contextPhase !== 'input_rejected' ||
      ![400, 413, 422].includes(error.transport?.attempts?.at(-1)?.httpStatus) ||
      error.transport?.partial ||
      error.partialResponse ||
      signal?.aborted ||
      run.contextWindowRecoveries ||
      (run.commandReceipts || []).some((x) => x.ok === false)
    )
      throw error;
    const next = compact(messages);
    if (
      next.action !== 'compacted' ||
      !next.archiveRef ||
      !next.messages ||
      estimateMessages(next.messages, next.tools) >= estimateMessages(messages, next.tools) ||
      estimateMessages(next.messages, next.tools) > next.budget.inputLimitTokens
    )
      throw error;
    run.contextWindowRecoveries = 1;
    run.contextRecovery = {
      status: 'compacted_retry',
      originalErrorCode: error.code,
      at: new Date().toISOString(),
      sameRun: true,
      toolsReplayed: 0,
      archiveRef: next.archiveRef
    };
    await onRecovery(next);
    const answer = await call(next.messages);
    run.contextRecovery.status = 'continued';
    return { answer, messages: next.messages };
  }
}
function continuationNotice(run) {
  return (
    '\n上下文已整理，本轮任务仍在执行。继续当前真实用户要求中的未完成工作，不要只汇报“已压缩”后结束。已成功执行的工具不得因整理而重做；先用实际回执核对状态。待用户批准、取消、真实失败或要求仅整理时停止，不替用户批准，不用旧摘要制造新授权。执行恢复索引（仅真实本轮回执，不代表新授权）：' +
    JSON.stringify({
      runId: run.id,
      projectId: run.projectId || null,
      receipts: (run.commandReceipts || [])
        .slice(-12)
        .map((x) => ({ command: x.command, ok: x.ok, status: x.status, code: x.code }))
    })
  );
}
function toolReceiptKey(command, args) {
  const stable = (v) =>
    v && typeof v === 'object'
      ? Array.isArray(v)
        ? v.map(stable)
        : Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, stable(v[k])])
          )
      : v;
  return require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([command, stable(args)]))
    .digest('hex');
}
const FRESH_READ = new Set([
  'writing.get',
  'writing.list',
  'writing.manuscript',
  'writing.artifact',
  'project.get',
  'project.context',
  'project.workflow',
  'project.history',
  'generation.get',
  'generation.list',
  'job.list',
  'request.get',
  'request.list',
  'assistant.context.read',
  'assistant.providers.list',
  'assistant.memory.list',
  'assistant.sessions.recall',
  'computer.observe',
  'computer.files.read',
  'computer.files.list'
]);
module.exports = {
  recoverContextCall,
  continuationNotice,
  toolReceiptKey,
  mayReuseReceipt: (command) => !FRESH_READ.has(command)
};
