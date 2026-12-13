'use strict';

// The numeric gate is separate from report identity, substantive issue handling,
// API recovery, manuscript protection and the author's actual approval.
const POLICY = 'shengjiang.scored-review.v2';

function scoringPolicy(editorCount) {
  if (!Number.isInteger(editorCount) || editorCount < 1 || editorCount > 3) {
    throw Object.assign(new Error('评分编辑人数只能是1、2或3。'), { code: 'WRITING_EDITORS' });
  }
  const threshold = editorCount === 2 ? 70 : 90;
  const requiredPasses = editorCount === 1 ? 1 : 2;
  const description =
    editorCount === 1
      ? '1位编辑：主编评分至少90分。'
      : editorCount === 2
        ? '2位编辑：两位评分分别至少70分。'
        : '3位编辑：至少两位评分分别至少90分，不要求三位全部达线。';
  return {
    schema: POLICY,
    threshold,
    comparison: '>=',
    selectedEditors: editorCount,
    requiredPasses,
    description
  };
}

function evaluateScores(editorCount, scores) {
  const policy = scoringPolicy(editorCount);
  let passedEditors = 0;
  // Each position represents one already-bound configured editor. Extra entries
  // cannot create seats; missing entries never acquire an inferred score.
  if (Array.isArray(scores)) {
    for (let index = 0; index < policy.selectedEditors; index++) {
      const entry = scores[index];
      if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        !Object.hasOwn(entry, 'valid') ||
        entry.valid !== true ||
        !Object.hasOwn(entry, 'score') ||
        typeof entry.score !== 'number' ||
        !Number.isFinite(entry.score) ||
        entry.score < 0 ||
        entry.score > 100
      )
        continue;
      if (entry.score >= policy.threshold) passedEditors++;
    }
  }
  return { ...policy, passedEditors, scoreGatePassed: passedEditors >= policy.requiredPasses };
}

function scoreContractInstruction(editorCount) {
  const description =
    editorCount === undefined
      ? [1, 2, 3].map((count) => scoringPolicy(count).description).join(' ')
      : scoringPolicy(editorCount).description;
  return (
    '本轮软件评分合同（满分100）：' +
    description +
    ' 按真实原始分值作>=比较，等于门槛即达线；保留小数，不四舍五入越线。' +
    '评分须为0到100的有限数字，缺分、无效报告和旧pass不得补分或凑达标人数。' +
    '分数未达人数要求时实际修稿后再对新版本真实评分。' +
    '数字门达标不等于实质问题清零；事实、因果、文字准确性和用户硬性要求仍须修复或有据裁决。' +
    '评分不代表真人审读、作者已经阅读或批准。三席中某席有完整凭据证明本次连接纯零返回且没有早期报告时，可保存故障并继续另两席；仍需至少两份同版有效达线评分，且全部已提出的实质问题已处理。部分输出、坏报告、协议返答后再断网、取消或无据故障仍保存暂停；正文保护规则不变。'
  );
}

module.exports = { POLICY, scoringPolicy, evaluateScores, scoreContractInstruction };
