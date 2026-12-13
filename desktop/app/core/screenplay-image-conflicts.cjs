'use strict';
const S = require('./screenplay-schema.cjs');

const MANUAL_IMAGE = /^screenplay-(shot-)?image:([A-Za-z0-9][A-Za-z0-9_.-]{0,95}):/;

function isManualScreenplayImage(requestId) {
  return typeof requestId === 'string' && MANUAL_IMAGE.test(requestId);
}

function assertNoManualImageCandidate(generation, projectId, itemId, isShot) {
  const prefix = isShot ? 'screenplay-shot-image:' : 'screenplay-image:';
  const conflict = generation.tasks.items.some((task) => {
    if (
      task.projectId !== projectId ||
      task.kind !== 'image' ||
      !task.requestId?.startsWith(prefix + itemId + ':')
    )
      return false;
    if (task.persistenceError) return true;
    if (task.status === 'complete' || task.status === 'submission_unknown') return true;
    if (!['failed', 'cancelled', 'interrupted'].includes(task.status)) return true;
    const hasReceipt = task.remoteId || task.outputUrls?.length || task.outputFiles?.length;
    return Boolean(
      (hasReceipt || task.submissionAttempts > 0) &&
        !task.submissionRejected &&
        task.providerStatus !== 'failed'
    );
  });
  if (conflict)
    S.fail(
      'screenplay_auto_manual_image_pending',
      '此资产或镜头已有手动图片任务。请在分集剧本工作台取回或采用原任务，再按已保存版本发起制作。'
    );
}

module.exports = { isManualScreenplayImage, assertNoManualImageCandidate };
