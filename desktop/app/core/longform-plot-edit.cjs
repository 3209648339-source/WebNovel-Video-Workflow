'use strict';
// 作者亲手改写「故事块与因果原子」：只允许在长篇流程内、基于当前版本摘要写入，
// 写入后把该阶段确认退回待确认，避免下游继续引用旧剧情。
const { isLongform, validateStage } = require('./longform-workflow.cjs');

const MAX_BLOCKS = 40;
const MAX_ATOMS = 400;
const MAX_ID = 40;
const MAX_TEXT = 4000;
const MAX_THREADS = 40;
const STAGE = 'story_blocks';

function fail(code, message) {
  throw Object.assign(Error(message), { code });
}

function identifier(value, label) {
  if (typeof value !== 'string') fail('LONGFORM_PLOT', `${label}必须是文字。`);
  const trimmed = value.trim();
  if (!trimmed) fail('LONGFORM_PLOT', `${label}不能为空。`);
  if (trimmed.length > MAX_ID) fail('LONGFORM_PLOT', `${label}超过 ${MAX_ID} 个字符。`);
  return trimmed;
}

function text(value, label) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') fail('LONGFORM_PLOT', `${label}必须是文字。`);
  const trimmed = value.trim();
  if (trimmed.length > MAX_TEXT) fail('LONGFORM_PLOT', `${label}超过 ${MAX_TEXT} 个字符。`);
  return trimmed;
}

function threadList(value, label) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail('LONGFORM_PLOT', `${label}必须是数组。`);
  if (value.length > MAX_THREADS) fail('LONGFORM_PLOT', `${label}最多 ${MAX_THREADS} 项。`);
  return value.map((entry, index) => text(entry, `${label}第 ${index + 1} 项`));
}

function normalizePayload(input) {
  if (!input || typeof input !== 'object') fail('LONGFORM_PLOT', '缺少剧情排布内容。');
  if (!Array.isArray(input.blocks)) fail('LONGFORM_PLOT', '剧情线必须是数组。');
  if (!input.blocks.length) fail('LONGFORM_PLOT', '至少保留一条剧情线。');
  if (input.blocks.length > MAX_BLOCKS) fail('LONGFORM_PLOT', `剧情线最多 ${MAX_BLOCKS} 条。`);
  if (input.atoms !== undefined && !Array.isArray(input.atoms))
    fail('LONGFORM_PLOT', '原子节点必须是数组。');
  const atoms = input.atoms || [];
  if (atoms.length > MAX_ATOMS) fail('LONGFORM_PLOT', `原子节点最多 ${MAX_ATOMS} 个。`);

  const atomIds = new Set();
  const normalizedAtoms = atoms.map((atom, index) => {
    if (!atom || typeof atom !== 'object')
      fail('LONGFORM_PLOT', `第 ${index + 1} 个原子格式不正确。`);
    const id = identifier(atom.id, `第 ${index + 1} 个原子编号`);
    if (atomIds.has(id)) fail('LONGFORM_PLOT', `原子编号重复：${id}。`);
    atomIds.add(id);
    return {
      id,
      cause: text(atom.cause, `原子 ${id} 的「因」`),
      action: text(atom.action, `原子 ${id} 的「动作」`),
      consequence: text(atom.consequence, `原子 ${id} 的「果」`)
    };
  });

  const blockIds = new Set();
  const normalizedBlocks = input.blocks.map((block, index) => {
    if (!block || typeof block !== 'object')
      fail('LONGFORM_PLOT', `第 ${index + 1} 条剧情线格式不正确。`);
    const id = identifier(block.id, `第 ${index + 1} 条剧情线编号`);
    if (blockIds.has(id)) fail('LONGFORM_PLOT', `剧情线编号重复：${id}。`);
    blockIds.add(id);
    const refs = block.atomIds === undefined ? [] : block.atomIds;
    if (!Array.isArray(refs)) fail('LONGFORM_PLOT', `剧情线 ${id} 的原子列表必须是数组。`);
    for (const ref of refs)
      if (typeof ref !== 'string' || !atomIds.has(ref))
        fail('LONGFORM_PLOT', `剧情线 ${id} 引用了不存在的原子：${String(ref)}。`);
    return {
      id,
      goal: text(block.goal, `剧情线 ${id} 的目标`),
      counteraction: text(block.counteraction, `剧情线 ${id} 的对抗`),
      cost: text(block.cost, `剧情线 ${id} 的代价`),
      consequence: text(block.consequence, `剧情线 ${id} 的后果`),
      atomIds: [...new Set(refs)]
    };
  });

  const payload = { blocks: normalizedBlocks, atoms: normalizedAtoms };
  if (input.threadDispositions !== undefined) {
    if (!input.threadDispositions || typeof input.threadDispositions !== 'object')
      fail('LONGFORM_PLOT', '线索处置必须是对象。');
    const dispositions = {};
    for (const key of ['imports', 'exports', 'reentry', 'settles', 'defers']) {
      const list = threadList(input.threadDispositions[key], `线索处置 ${key}`);
      if (list && list.length) dispositions[key] = list;
    }
    payload.threadDispositions = dispositions;
  }
  return payload;
}

function latestPlot(writing, run) {
  const artifacts = typeof writing.artifacts === 'function' ? writing.artifacts(run) : [];
  const volume = run.longform.currentVolume;
  if (Number.isInteger(volume)) {
    const gate = run.longform.gates?.[`${STAGE}:${volume}`];
    return artifacts.find((item) => item?.id === gate?.artifactId && item?.stepId === STAGE);
  }
  return [...(artifacts || [])]
    .reverse()
    .find((item) => item && item.stepId === STAGE && typeof item.content === 'string');
}

function plotPayload(args, latest) {
  if (args.threadDispositions !== undefined) return normalizePayload(args);
  let inherited;
  try {
    const previous = JSON.parse(latest.content);
    if (previous && typeof previous.threadDispositions === 'object')
      inherited = previous.threadDispositions;
  } catch {}
  return normalizePayload({ ...args, threadDispositions: inherited });
}

// 助手只能提交候选：写入 run.longform.plotProposal，不产生产物、不改阶段确认。
function propose(writing, run, args = {}) {
  if (!isLongform(run)) fail('LONGFORM_SCOPE', '剧情提案只适用于新版独立长篇流程。');
  if (['queued', 'running'].includes(run.status))
    fail('LONGFORM_BUSY', '本轮任务仍在执行，暂不能提交剧情提案。');
  const latest = latestPlot(writing, run);
  if (!latest) fail('LONGFORM_PLOT', '还没有剧情排布产物，无法提交针对它的提案。');
  if (args.expectedSha256 !== undefined && args.expectedSha256 !== latest.sha256)
    fail('LONGFORM_CONFLICT', '剧情排布版本已变化，请重新阅读当前材料再提交提案。');
  const payload = plotPayload(args, latest);
  validateStage(STAGE, payload, {});
  const proposal = {
    id: require('node:crypto').randomUUID(),
    sourceArtifactId: latest.id,
    sourceSha256: latest.sha256,
    payload,
    note: typeof args.note === 'string' ? args.note.trim().slice(0, 500) : '',
    createdAt: new Date().toISOString()
  };
  run.longform = run.longform || {};
  run.longform.plotProposal = proposal;
  if (typeof writing.write === 'function') writing.write(run);
  return {
    proposed: true,
    proposalId: proposal.id,
    sourceSha256: proposal.sourceSha256,
    blocks: payload.blocks.length,
    atoms: payload.atoms.length
  };
}

function assertProposalVersion(run, expected) {
  if (
    expected !== undefined &&
    (typeof expected !== 'string' || run.longform?.plotProposal?.id !== expected)
  )
    fail('LONGFORM_CONFLICT', '待处理的剧情提案已变化，请重新查看。');
}

function discard(writing, run, args = {}) {
  if (!isLongform(run)) fail('LONGFORM_SCOPE', '剧情提案只适用于新版独立长篇流程。');
  assertProposalVersion(run, args.expectedProposalId);
  if (!run.longform || !run.longform.plotProposal)
    return { discarded: false, reason: '当前没有待处理的剧情提案。' };
  const removed = run.longform.plotProposal.id;
  delete run.longform.plotProposal;
  if (typeof writing.write === 'function') writing.write(run);
  return { discarded: true, proposalId: removed };
}

function save(writing, run, args = {}) {
  if (!isLongform(run)) fail('LONGFORM_SCOPE', '该作者改写只适用于新版独立长篇流程。');
  assertProposalVersion(run, args.expectedProposalId);
  if (['queued', 'running'].includes(run.status))
    fail('LONGFORM_BUSY', '本轮任务仍在执行，请等待结束后再修改剧情排布。');
  const latest = latestPlot(writing, run);
  if (!latest) fail('LONGFORM_PLOT', '还没有剧情排布产物；请先完成「故事块与因果原子」阶段。');

  const expected = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : '';
  if (!/^[a-f0-9]{64}$/.test(expected))
    fail('LONGFORM_PLOT', '缺少当前版本摘要，未保存；请刷新后重试。');
  if (expected !== latest.sha256)
    fail('LONGFORM_CONFLICT', '剧情排布已被更新，请刷新后再改，避免覆盖较新的版本。');

  // 作者只改剧情线时，沿用当前产物里的线索处置，避免无意丢掉已确认的线索。
  const payload = plotPayload(args, latest);
  validateStage(STAGE, payload, {});
  const content = JSON.stringify(payload);
  if (content === latest.content) {
    if (args.expectedProposalId !== undefined) discard(writing, run, args);
    return { changed: false, artifactId: latest.id, sha256: latest.sha256, gateReset: false };
  }

  const gates = run.longform.gates || {};
  const volume = run.longform.currentVolume;
  const currentKey = Number.isInteger(volume) ? `${STAGE}:${volume}` : STAGE;
  const gate = gates[currentKey];
  if (
    gate &&
    Object.values(gates).some((other) =>
      other.binding?.parents?.some((parent) => parent.key === currentKey)
    )
  )
    fail(
      'LONGFORM_DEPENDENCY',
      '本版剧情已用于后续章纲。可在创作助手讨论调整，再按当前章的流程处理。'
    );

  const artifact = writing.add(
    run,
    STAGE,
    `${latest.title || '故事块与因果原子'}（作者改写）`,
    content,
    { authorEdited: true, basedOnArtifactId: latest.id }
  );

  if (gate) {
    gate.artifactId = artifact.id;
    gate.sha256 = artifact.sha256;
    gate.status = 'candidate';
    delete gate.approvedAt;
    delete gate.approvedSha256;
    delete gate.approvalSource;
    delete gate.review;
  }
  if (run.longform.pendingGateKey === currentKey) {
    delete run.longform.pendingGateKey;
    delete run.awaitingApproval;
    delete run.error;
    run.status = 'interrupted';
    run.canResume = true;
    run.message = '新剧情版本已保存。请在创作助手继续当前步骤，复核后再确认。';
  }
  // 提案一旦被作者采用就失效，避免下次误用旧候选覆盖新版本。
  if (run.longform) delete run.longform.plotProposal;
  if (typeof writing.write === 'function') writing.write(run);

  return {
    changed: true,
    artifactId: artifact.id,
    sha256: artifact.sha256,
    previousArtifactId: latest.id,
    gateReset: !!gate
  };
}

module.exports = { save, propose, discard, normalizePayload };
