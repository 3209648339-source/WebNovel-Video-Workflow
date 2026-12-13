'use strict';
const { createHash } = require('node:crypto');
const { chapterBody } = require('./writing-manuscript-view.cjs');
const { isIndonesian } = require('./writing-market.cjs');
const persistence = require('./writing-persistence.cjs');
const sha = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
function fail(message, code = 'LONGFORM_AUTHOR_EDIT_SCOPE') {
  throw Object.assign(new Error(message), { code });
}
function parseSavedChapters(content, chapters, input) {
  const pattern = isIndonesian(input) ? /^Bab (\d+) — ([^\n]*)\n\n/gm : /^第(\d+)章 ([^\n]*)\n\n/gm;
  const headings = [...content.matchAll(pattern)];
  if (headings.length !== chapters.length || headings[0]?.index !== 0)
    fail('手改同步须保留现有章号、章节数量及软件生成的章标题格式；不会猜测拆章或自动改写。');
  const parsed = headings.map((heading, index) => {
    if (Number(heading[1]) !== chapters[index].number)
      fail('手改同步不能重排、增加或删除章节，请保留原章号。');
    const end = index + 1 < headings.length ? headings[index + 1].index - 2 : content.length;
    const text = content.slice(heading.index + heading[0].length, end);
    if (!text.trim()) fail('手改后的章节正文不能为空。');
    return { ...chapters[index], title: heading[2], text, sha256: sha(text) };
  });
  if (chapterBody(parsed, 'long', input) !== content)
    fail('手改正文的章节边界无法逐字还原，请保留软件生成的章标题与章节分隔，原文未改变。');
  return parsed;
}
function currentVolumePlanning(lf, key) {
  return (
    key === 'volume_review:' + lf.currentVolume ||
    ['outline', 'execution_batch', 'execution_card'].some((type) =>
      key.startsWith(type + ':' + lf.currentVolume + ':')
    )
  );
}
function waitingForFuturePlan(run) {
  const lf = run.longform,
    key = lf.pendingGateKey,
    gate = lf.gates[key],
    approval = run.awaitingApproval;
  return (
    run.status === 'waiting_approval' &&
    !!approval &&
    gate?.status === 'reviewed' &&
    gate.key === key &&
    currentVolumePlanning(lf, key) &&
    approval.longformGateKey === key &&
    approval.type === gate.type &&
    approval.artifactId === gate.artifactId &&
    approval.sha256 === gate.sha256
  );
}
function savedChapterScope(run) {
  const lf = run.longform,
    commit = lf.commits.at(-1),
    count = commit?.chapters.length;
  if (!count) return null;
  if (count === run.chapters.length) return run.chapters;
  // An in-flight continuation can already have written one chapter to the task.
  // Only the exact adopted prefix belongs to the saved project document.
  const draft = run.chapters.at(-1);
  if (
    run.chapters.length !== count + 1 ||
    draft.number !== count + 1 ||
    lf.committedChapterCount !== count ||
    run.adoptedChapterCount !== count ||
    run.adoptedSha ||
    run.baseline.documentHash !== commit.artifactSha256 ||
    !lf.volume ||
    count < lf.volume.startChapter ||
    draft.number > lf.volume.endChapter ||
    !draft.artifactId ||
    typeof draft.text !== 'string' ||
    sha(draft.text) !== draft.sha256
  )
    return null;
  const prefix = run.chapters.slice(0, count);
  return sha(chapterBody(prefix, 'long', run.input)) === commit.artifactSha256 ? prefix : null;
}
function status(service, run) {
  const project = service.store._get(run.projectId);
  const documentSha256 = project.documentHashes.novel;
  const changed = documentSha256 !== (run.adoptedSha || run.baseline.documentHash);
  return {
    documentChanged: changed,
    documentSha256,
    expectedRevision: project.revision,
    available:
      changed &&
      !service.workers.has(run.id) &&
      (waitingForFuturePlan(run) ||
        (!run.awaitingApproval &&
          ['ready_for_user', 'failed', 'needs_review', 'interrupted', 'cancelled'].includes(
            run.status
          ))) &&
      !run.revisionInstruction &&
      !run.pendingPlanValidation &&
      !run.pendingReplan &&
      !!savedChapterScope(run),
    reviewing: run.longform.authorEditReview?.status === 'pending',
    scope: 'existing_chapters_in_current_volume'
  };
}
function sync(service, run, args) {
  persistence.assertExecution(service, run);
  if (typeof args.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(args.requestId))
    fail('手改同步请求编号无效。');
  const fingerprint = sha({
    expectedRevision: args.expectedRevision,
    documentSha256: args.documentSha256
  });
  const receipts = run.longform.authorEditReceipts || {};
  if (Object.hasOwn(receipts, args.requestId)) {
    if (receipts[args.requestId] !== fingerprint)
      fail('手改同步请求编号已用于其他版本。', 'WRITING_REQUEST_CONFLICT');
    return service.public(run);
  }
  const info = status(service, run);
  if (!info.available) fail('请先结束当前任务。仅可同步已采用长篇当前卷的既有章节，不能混入新章。');
  if (
    args.expectedRevision !== info.expectedRevision ||
    args.documentSha256 !== info.documentSha256 ||
    !/^[a-f0-9]{64}$/.test(args.documentSha256 || '')
  )
    fail('已保存正文或作品版本已变化，请刷新并重新核对后同步。', 'WRITING_DOCUMENT_CHANGED');
  const project = service.store._get(run.projectId),
    lf = run.longform;
  for (const [key, value] of Object.entries(run.materialHashes || {}))
    if (
      ['foundation', 'topic', 'outline', 'volumeOutline', 'chapterOutline'].includes(key) &&
      project.documentHashes[key] !== value
    )
      fail(
        '已确认规划也有手改，当前入口只同步正文；请保留原材料并分别处理规划变更。',
        'WRITING_MATERIAL_CHANGED'
      );
  const chapters = savedChapterScope(run);
  if (chapters.length !== run.chapters.length) {
    const draft = run.chapters.at(-1),
      artifact = service.artifact(run, draft.artifactId);
    if (
      artifact.id !== draft.artifactId ||
      artifact.runId !== run.id ||
      artifact.projectId !== run.projectId ||
      (artifact.stepId !== 'draft' &&
        !(artifact.stepId === 'chapter_version' && artifact.chapter === draft.number)) ||
      artifact.sha256 !== draft.sha256 ||
      artifact.content !== draft.text
    )
      fail('未采用章节与历史工件不符，已保留当前任务和手改原文，未执行同步。');
  }
  assertPlanning(service, { ...run, chapters });
  const next = parseSavedChapters(project.documents.novel, chapters, run.input);
  const changed = next.filter(
    (c, i) =>
      chapterBody([c], 'long', run.input) !== chapterBody([run.chapters[i]], 'long', run.input)
  );
  if (!changed.length) fail('未发现可同步的章节变化。');
  if (
    !lf.volume ||
    changed.some((c) => c.number < lf.volume.startChapter || c.number > lf.volume.endChapter)
  )
    fail('本入口仅同步当前卷既有章节；已复盘旧卷的修改需要跨卷重建，原文已保留。');
  const first = changed[0].number,
    at = new Date().toISOString();
  const history = {
    requestId: args.requestId,
    at,
    documentSha256: info.documentSha256,
    previousDocumentSha256: run.adoptedSha || run.baseline.documentHash,
    firstChangedChapter: first,
    changedChapters: changed.map((c) => c.number),
    previousChapters: run.chapters.map((c) => ({
      number: c.number,
      title: c.title,
      sha256: c.sha256,
      artifactId: c.artifactId,
      stateArtifactId: c.stateArtifactId
    })),
    previousDeliveryArtifactId: run.deliveryArtifactId || null,
    previousCommittedState: structuredClone(lf.committedState),
    previousCommitSha256: lf.commits.at(-1)?.sha256 || null,
    previousRecovery: {
      revisionAuthorizationPending: structuredClone(run.revisionAuthorizationPending || null),
      repairBudgetPending: structuredClone(run.repairBudgetPending || null),
      repairBudgetResume: structuredClone(run.repairBudgetResume || null)
    },
    source: 'explicit_author_saved_text',
    bodyRewritingAuthorized: false
  };
  for (const chapter of next.filter((c) => c.number >= first))
    for (const key of [
      'review',
      'stateArtifactId',
      'stateReview',
      'stateSourceSha',
      'previousStateSha',
      'pendingStateValidation'
    ])
      delete chapter[key];
  run.chapters = next;
  lf.nextChapter = next.length + 1;
  lf.authorEditHistory ||= [];
  lf.authorEditHistory.push(history);
  // Resume routes unapproved gates before manuscript review. Retire only the stale
  // pending work now so that a failed read-only review retries the saved text.
  archivePlanning(lf, history, true);
  if (lf.revision?.key && currentVolumePlanning(lf, lf.revision.key)) {
    history.previousPlanningRevision = lf.revision;
    delete lf.revision;
  }
  delete lf.activeWritingContext;
  delete run.executionCard;
  delete run.awaitingApproval;
  lf.authorEditReceipts = { ...receipts, [args.requestId]: fingerprint };
  lf.authorEditReview = {
    status: 'pending',
    requestId: args.requestId,
    documentSha256: info.documentSha256,
    firstChangedChapter: first
  };
  lf.committedChapterCount = Math.min(lf.committedChapterCount, first - 1);
  lf.committedState = null;
  lf.candidateState = null;
  lf.complete = false;
  lf.stage = 'author_edit_review';
  run.baseline.documentHash = info.documentSha256;
  run.ledger = '';
  run.ledgerStatus = 'pending_verification';
  run.quality = {
    type: 'author_saved_candidate',
    modelReviewPassed: false,
    authorApproved: false,
    requiresCurrentReview: true
  };
  for (const key of [
    'adoptedSha',
    'deliveryArtifactId',
    'bookReviewCompleted',
    'error',
    'reviewedBody',
    'scoreCheckpoint',
    'stateVerificationRequest',
    'reviewOnlyFeedback',
    'editorRebindReview',
    'craftRecheck',
    'revisionAuthorizationPending',
    'repairBudgetPending',
    'repairBudgetResume'
  ])
    delete run[key];
  run.status = 'queued';
  run.message =
    (history.previousChapters.length > next.length ? '未采用的新章已保留在历史工件中。' : '') +
    '已绑定你保存的手改正文，正在逐字保护正文重新审读并核对事实；不会续写或自动改正文。';
  service.write(run);
  service.schedule(run);
  return service.public(run);
}
function assertPlanning(service, run) {
  const { approvedKey } = require('./longform-workflow.cjs');
  if (
    !approvedKey(service, run, 'proposal') ||
    !approvedKey(service, run, 'volume:' + run.longform.currentVolume) ||
    run.longform.commits.at(-1)?.chapters.length !== run.chapters.length
  )
    fail(
      '手改复核须基于已采用章节及仍有效的全书和当前卷规划，不能替代新章节的规划确认。',
      'WRITING_APPROVAL'
    );
}
function archivePlanning(lf, history, pendingOnly) {
  for (const [key, value] of Object.entries(lf.gates))
    if (currentVolumePlanning(lf, key) && (!pendingOnly || value.status !== 'approved')) {
      history.invalidatedPlanning ||= {};
      history.invalidatedPlanning[key] = value;
      delete lf.gates[key];
      if (key === lf.pendingGateKey) delete lf.pendingGateKey;
    }
}
function invalidateFuturePlanning(run) {
  const lf = run.longform;
  if (lf.authorEditReview?.status !== 'reviewed') return;
  archivePlanning(lf, lf.authorEditHistory.at(-1), false);
  lf.authorEditHistory.at(-1).reAdoptedAt = new Date().toISOString();
  lf.volumeReviews = lf.volumeReviews.filter((v) => v.volume !== lf.currentVolume);
  lf.window = null;
  lf.batch = null;
  delete lf.activeWritingContext;
  delete lf.authorEditReview;
  delete run.approvedOutline;
  run.outline = run.outline?.slice(0, run.chapters.length) || [];
}
module.exports = { parseSavedChapters, status, sync, assertPlanning, invalidateFuturePlanning };
