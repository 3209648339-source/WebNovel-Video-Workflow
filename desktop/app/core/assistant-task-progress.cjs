'use strict';

// A local, read-only projection of actual managed tasks. No model calls, no
// manuscript in chat history, and no approval/continuation from a status read.
const crypto = require('node:crypto');
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const validId = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200 &&
  !/[\x00-\x1f]/.test(value);
const short = (value, max = 400) => (typeof value === 'string' ? value.slice(0, max) : '');
const error = (code, message) => Object.assign(new Error(message), { code });
const ACTIVE = new Set(['queued', 'running']);
const LABELS = {
  waiting_start: '等待开始',
  queued: '准备开始',
  running: '正在创作',
  waiting_approval: '等你看看',
  ready_for_user: '候选稿已完成',
  failed: '需要处理',
  needs_review: '还有问题待处理',
  interrupted: '执行已中断',
  cancelled: '已停止'
};
const STEP_LABELS = {
  reference: '整理要求与参考',
  reader: '核对目标读者',
  author: '整理创作方向',
  proposal: '准备核心方案',
  outline: '梳理章节与情节',
  draft: '撰写正文',
  review: '检查正文',
  discussion: '讨论并修正问题',
  final_review: '复核修改结果',
  packaging: '整理标题与导语',
  delivery: '整理候选稿',
  revision: '按你的意见修改',
  first_half: '整理前半正文'
};

function linkedTasks(runs, conversationId) {
  const refs = new Map();
  for (const run of [...(Array.isArray(runs) ? runs : [])].reverse()) {
    if (!run || !validId(run.id)) continue;
    if (conversationId && run.conversationId && run.conversationId !== conversationId) continue;
    const candidates = [
      { id: run.writingRunId, projectId: run.projectId },
      { id: run.writingFeedback?.writingRunId, projectId: run.writingFeedback?.projectId },
      ...(run.writingHandoff?.mode === 'existing'
        ? [{ id: run.writingHandoff.writingRunId, projectId: run.writingHandoff.projectId }]
        : []),
      { id: run.observedWritingState?.id, projectId: run.observedWritingState?.projectId }
    ];
    for (const item of candidates) {
      if (!validId(item.id) || !validId(item.projectId) || item.projectId !== run.projectId) continue;
      const key = JSON.stringify([item.projectId, item.id]);
      if (!refs.has(key))
        refs.set(key, {
          projectId: item.projectId,
          writingRunId: item.id,
          originRunId: run.id,
          conversationId: conversationId || run.conversationId || null
        });
    }
    // A card can start a new work before its recommendation chat is bound to a project.
    for (const item of run.selectedWritingTasks || []) {
      if (!validId(item.id) || !validId(item.projectId)) continue;
      const key = JSON.stringify([item.projectId, item.id]);
      if (!refs.has(key)) refs.set(key, {
        projectId: item.projectId, writingRunId: item.id, originRunId: run.id,
        conversationId: conversationId || run.conversationId || null
      });
    }
  }
  return [...refs.values()];
}
function artifactIndex(artifact, task) {
  if (
    !artifact ||
    !validId(artifact.id) ||
    artifact.projectId !== task.projectId ||
    artifact.runId !== task.id
  )
    return null;
  return {
    id: artifact.id,
    title: short(artifact.title, 160) || '创作材料',
    stepId: short(artifact.stepId, 100),
    kind: short(artifact.kind, 100),
    sha256: short(artifact.sha256, 64),
    characters:
      Number.isSafeInteger(artifact.characters) && artifact.characters >= 0
        ? artifact.characters
        : null
  };
}
function projectTaskProgress(task, reference) {
  if (!task || task.id !== reference.writingRunId || task.projectId !== reference.projectId)
    throw error('TASK_SCOPE', '创作任务与当前会话不一致，未读取其他作品。');
  const status = Object.hasOwn(LABELS, task.status) ? task.status : 'unknown';
  const current = (task.steps || []).find((s) => s.id === task.currentStep);
  const step = {
    id: short(task.currentStep, 100),
    title: short(current?.title, 160) || STEP_LABELS[task.currentStep] || '当前创作步骤',
    status: short(current?.effectiveStatus || current?.status, 50)
  };
  const allArtifacts = (task.artifacts || []).map((a) => artifactIndex(a, task)).filter(Boolean);
  let awaitingApproval = null;
  if (
    status === 'waiting_approval' &&
    task.awaitingApproval &&
    typeof task.awaitingApproval === 'object'
  ) {
    const source = task.awaitingApproval,
      a = allArtifacts.find((x) => x.id === source.artifactId && x.sha256 === source.sha256);
    if (a)
      awaitingApproval = {
        type: short(source.type, 100),
        title: short(source.title, 160) || a.title,
        artifactId: a.id,
        sha256: a.sha256
      };
  }
  const preferredIds = [awaitingApproval?.artifactId, task.deliveryArtifactId].filter(Boolean);
  const preferred = preferredIds.map((id) => allArtifacts.find((a) => a.id === id)).filter(Boolean);
  const artifacts = [
    ...preferred,
    ...allArtifacts
      .slice()
      .reverse()
      .filter((a) => !preferredIds.includes(a.id))
  ].slice(0, 8);
  const artifactCount =
    Number.isSafeInteger(task.artifactCount) && task.artifactCount >= allArtifacts.length
      ? task.artifactCount
      : allArtifacts.length;
  const chapterCount =
    Number.isSafeInteger(task.chapterCount) && task.chapterCount >= 0 ? task.chapterCount : null;
  let message;
  if (status === 'waiting_start') message = '立项设置已保存。发送「开始写作」可以启动第一步。';
  else if (status === 'queued')
    message = '已经接好这次创作，正在准备下一步。进度会继续显示在这里。';
  else if (status === 'running')
    message =
      '正在' +
      (step.title === '当前创作步骤' ? '处理当前步骤' : step.title) +
      '。你可以继续补充想法，也可以稍后回来查看。';
  else if (status === 'waiting_approval')
    message =
      awaitingApproval?.type === 'first_half'
        ? '前半正文准备好了。先在这里读一读，确认这一版后再继续写后半。'
        : '这一阶段的材料准备好了。先读一读，再决定继续还是提出修改意见。';
  else if (status === 'ready_for_user')
    message = task.shortRevisionResult?.status && !task.adoptedSha && short(task.message)
      ? short(task.message)
      : task.adoptedSha
      ? '本轮候选稿已经完成，任务里也有采用记录。请核对作品里的当前正文，已有手改会保留。'
      : '本轮候选稿已经完成，可以在这里阅读。是否采用，由你决定。';
  else if (status === 'failed' || status === 'needs_review')
    message = '这次创作还没有完成，已保存的内容都在。下面是当前停点；处理后可以让我继续。';
  else if (status === 'interrupted')
    message = '上次执行中断了，已保存的材料还在。可以让我继续处理未完成的步骤。';
  else if (status === 'cancelled')
    message = '这次执行已经停止，已完成的材料保留。需要继续时，再告诉我。';
  else message = '暂时无法确认任务进度，请查看当前任务记录。';
  const issue = task.error && typeof task.error === 'object' ? task.error : null;
  const failure = issue
    ? { code: short(issue.code, 100), message: short(issue.message, 800) }
    : typeof task.error === 'string'
      ? { code: short(task.errorCode, 100), message: short(task.error, 800) }
      : null;
  const card = {
    schema: 'reignix.assistant-task-progress.v1',
    id: task.id,
    ...reference,
    status,
    label: LABELS[status] || '状态待核对',
    title: short(task.name || task.input?.name, 160) || '当前创作',
    kind: short(task.kind || task.input?.kind, 40),
    message,
    step,
    chapterCount,
    updatedAt: short(task.updatedAt, 80) || null,
    awaitingApproval,
    artifacts,
    artifactCount,
    artifactListComplete: artifactCount === artifacts.length,
    failure,
    active: ACTIVE.has(status),
    candidateOnly: true,
    fullTextIncluded: false,
    canRequestRetry:
      ['failed', 'needs_review', 'interrupted', 'cancelled'].includes(status) &&
      !task.awaitingApproval,
    readAction: { command: 'writing.get', arguments: { projectId: task.projectId, id: task.id } }
  };
  const delivered = allArtifacts.find((a) => a.id === task.deliveryArtifactId);
  if (status === 'ready_for_user' && delivered && /^[0-9a-f]{64}$/.test(delivered.sha256) &&
      ['short', 'long'].includes(card.kind)) {
    const revision = task.shortRevisionResult;
    let content = '《' + card.title + '》' +
      (card.kind === 'long' ? '本轮章稿已保存' : '的候选稿已写完并保存') +
      (chapterCount ? '，共 ' + chapterCount + (card.kind === 'long' ? ' 章' : ' 节') : '') + '。';
    if (revision?.status && task.message) content = '《' + card.title + '》' + short(task.message);
    const review = task.quality?.shortReview;
    if (revision?.status === 'retained_original' && revision.issues?.length) {
      content += '本次复核有 ' + revision.issues.length + ' 条意见待核对。';
    } else if (!revision && review?.status === 'issues') {
      const count = task.shortReviewIssueCount ?? review.issues?.length;
      content += count ? '模型终审还有 ' + count + ' 条意见待核对。' : '模型终审仍有意见待核对。';
    } else if (!revision && review?.status === 'unavailable') {
      content += '本轮模型终审未完成，候选稿可先阅读。';
    }
    content += task.adoptedSha === delivered.sha256 ? '此版本已有采用记录。' : '请审阅这一版，再决定是否采用。';
    card.delivery = {
      key: sha(JSON.stringify([task.projectId, task.id, delivered.id, revision?.reviewArtifactId || ''])),
      content, artifact: delivered
    };
  }
  // Keys exclude timestamps and transport/token activity so polling is quiet.
  const milestone = {
    task: task.id,
    project: task.projectId,
    status,
    approval: awaitingApproval,
    delivery: artifacts.find((a) => a.id === task.deliveryArtifactId)?.sha256 || null,
    revision: status === 'ready_for_user' ? task.shortRevisionResult?.reviewArtifactId || null : null,
    error: failure?.code || null
  };
  card.notification = [
    'waiting_approval',
    'ready_for_user',
    'failed',
    'needs_review',
    'interrupted',
    'cancelled'
  ].includes(status)
    ? { key: sha(JSON.stringify(milestone)), message }
    : null;
  card.fingerprint = sha(JSON.stringify({ ...card, originRunId: undefined, updatedAt: undefined }));
  return card;
}
async function collectTaskProgress({ runs, execute, assertCurrent = () => {}, conversationId }) {
  const result = [];
  for (const ref of linkedTasks(runs, conversationId).slice(0, 8)) {
    assertCurrent();
    try {
      const task = await execute('writing.get', {
        projectId: ref.projectId,
        id: ref.writingRunId,
        view: 'progress'
      });
      assertCurrent();
      result.push(projectTaskProgress(task, ref));
    } catch (e) {
      assertCurrent();
      if (['SESSION_CHANGED', 'CANCELLED'].includes(e?.code)) throw e;
      const unavailable = {
        schema: 'reignix.assistant-task-progress.v1',
        id: ref.writingRunId,
        ...ref,
        status: 'unavailable',
        label: '暂时无法读取',
        title: '当前创作',
        message:
          e?.code === 'WRITING_NOT_FOUND'
            ? '这项任务当前不可读取，原对话仍保留。'
            : '暂时没有读到这项任务的最新状态，请稍后重试。',
        artifacts: [],
        artifactCount: 0,
        artifactListComplete: false,
        awaitingApproval: null,
        notification: null,
        active: false,
        fullTextIncluded: false,
        readAction: null
      };
      unavailable.fingerprint = sha(JSON.stringify(unavailable));
      result.push(unavailable);
    }
  }
  return result;
}
async function readTaskArtifact({
  runs,
  execute,
  assertCurrent = () => {},
  conversationId,
  projectId,
  writingRunId,
  artifactId
}) {
  if (!validId(projectId) || !validId(writingRunId) || !validId(artifactId))
    throw error('TASK_ARTIFACT_ARGUMENT', '请选择当前会话中的实际创作材料。');
  const ref = linkedTasks(runs, conversationId).find(
    (x) => x.projectId === projectId && x.writingRunId === writingRunId
  );
  if (!ref) throw error('TASK_SCOPE', '这份材料不属于当前会话关联的创作任务。');
  assertCurrent();
  const task = await execute('writing.get', { projectId, id: writingRunId });
  assertCurrent();
  if (!task || task.projectId !== projectId || task.id !== writingRunId)
    throw error('TASK_SCOPE', '创作任务与当前会话不一致。');
  const index = (task.artifacts || []).find(
    (a) => a.id === artifactId && a.runId === writingRunId && a.projectId === projectId
  );
  if (!index) throw error('TASK_ARTIFACT_SCOPE', '当前任务没有这份材料，请重新读取进度。');
  const artifact = await execute('writing.artifact', { projectId, id: writingRunId, artifactId });
  assertCurrent();
  if (
    !artifact ||
    artifact.id !== artifactId ||
    artifact.runId !== writingRunId ||
    artifact.projectId !== projectId
  )
    throw error('TASK_ARTIFACT_SCOPE', '材料来源与当前任务不一致，未显示原文。');
  if (
    typeof artifact.content !== 'string' ||
    !/^\w{64}$/.test(artifact.sha256 || '') ||
    sha(artifact.content) !== artifact.sha256 ||
    artifact.sha256 !== index.sha256
  )
    throw error('TASK_ARTIFACT_CHANGED', '材料版本或内容校验不一致，请重新打开当前版本。');
  return {
    id: artifactId,
    runId: writingRunId,
    projectId,
    conversationId: conversationId || null,
    title: short(artifact.title, 160),
    stepId: short(artifact.stepId, 100),
    kind: short(artifact.kind, 100),
    content: artifact.content,
    sha256: artifact.sha256,
    characters: artifact.content.length,
    source: 'writing_artifact',
    fullTextIncluded: true,
    authorApproved: artifact.authorApproved === true
  };
}
function writingStartedReply(task) {
  if (!task || !ACTIVE.has(task.status))
    return '已经收到创作任务的回执，当前状态会显示在这里。我们按实际进度继续。';
  if (task.input?.shortWorkbench)
    return '好，我开始了。短篇会从取材、方案一路做到成稿、终审和导语标题，过程可以查看，候选稿由你决定是否采用。';
  return '好，我开始了。先整理你的要求和创作方案，接着按这次选择的方式写作、检查。进度和需要你看的材料都会显示在这里。';
}
module.exports = {
  linkedTasks,
  projectTaskProgress,
  collectTaskProgress,
  readTaskArtifact,
  writingStartedReply
};
