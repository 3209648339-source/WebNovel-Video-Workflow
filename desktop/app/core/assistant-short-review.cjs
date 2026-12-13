'use strict';

function shortReviewIntent(prose) {
  const request = prose.replace(/`[^`\n]+`/g, '').trim();
  const target =
    /终审(?:意见|问题|结果|报告|记录)|(?:最新|本[次轮]|返修后|最终)复核(?:意见|问题|结果|报告|记录)|(?:终审|复核).{0,8}(?:哪些|哪几|列了|发现了?|指出了?|说了什么)(?:.{0,4}(?:问题|意见))?/u;
  const actions = request.replace(
    /(?:无需|不用|不必|别|不要|不想|不需要)(?:再|去)?(?:重审|再审|重新(?:做|跑|执行)?(?:审查|终审|复核)|采纳|采用|批准)/gu,
    ''
  );
  const changes =
    /(?:重审|再审|重新(?:做|跑|执行)?(?:审查|终审|复核)|重新(?:检查|审核)(?:全文|正文|候选)|采纳|采用|批准|认定(?:终审)?通过|确认(?:终审)?通过|(?:并|再|然后|顺便|同时).{0,5}(?:修正|修复|返修|改稿|改写|修改|改正文)|(?:不要|不必|不用|无需|先别|先不|不想|暂不|别)(?:再)?(?:查看|确认|看|读|展示|列))/u;
  return (
    target.test(request) &&
    !changes.test(actions) &&
    (/(?:看|读|查|确认|核对|列出|列给|给我|说一下|告诉我|展示|是什么|哪[些几]|有几条)/u.test(
      request
    ) ||
      /^(?:(?:最终|当前|本次|最新)\s*)?(?:终审|复核)(?:意见|问题|结果|报告|记录)[。！!？?\s]*$/u.test(
        request
      ))
  );
}

function issueLines(heading, issues) {
  return [heading, ...issues.map((issue, index) => `${index + 1}. ${issue}`)].join('\n');
}

const storedIssues = (value) =>
  Array.isArray(value) ? value.filter((issue) => typeof issue === 'string' && issue.trim()) : [];

function shortReviewReply(task) {
  const { quality, deliveryArtifactId, shortRevisionResult } = task;
  if (!deliveryArtifactId || !quality?.shortReview) return '当前短篇还没有已保存的候选终审意见。';

  const delivery = task.artifacts?.find((artifact) => artifact.id === deliveryArtifactId);
  const review = quality.shortReview;
  if (
    delivery?.projectId !== task.projectId ||
    delivery?.runId !== task.id ||
    delivery?.sha256 !== quality.artifactSha256 ||
    (review.status !== 'unavailable' && review.artifactSha256 !== quality.reviewedSha256)
  )
    return '当前候选和终审记录暂时无法对应到同一版本，请查阅短篇工作台的实际记录。';

  const issues = storedIssues(review.issues);
  let candidateReview;
  if (review.status === 'unavailable') {
    candidateReview = '当前候选的终审尚未完成。';
    if (issues.length) candidateReview += '\n' + issues.join('\n');
  } else if (review.status === 'passed' && !issues.length) {
    candidateReview = '当前候选的模型终审已完成，记录里没有待处理问题。';
  } else if (issues.length) {
    candidateReview = issueLines(`当前候选的终审意见（${issues.length} 条）`, issues);
  } else {
    candidateReview = '当前候选的终审记录没有提供可核对的具体问题。';
  }

  if (Array.isArray(review.deputyNotes) && review.deputyNotes.length)
    candidateReview += '\n' + review.deputyNotes.join('\n');
  const latest = shortRevisionResult;
  if (
    latest?.status !== 'retained_original' ||
    latest.sourceDeliveryArtifactId !== deliveryArtifactId
  )
    return candidateReview;

  const recheck = task.artifacts?.find((artifact) => artifact.id === latest.reviewArtifactId);
  if (recheck?.runId !== task.id || recheck?.projectId !== task.projectId) return candidateReview;
  const findings = storedIssues(latest.issues);
  const recheckSummary = findings.length
    ? issueLines(`最近一次返修的检查记录（原候选已保留，${findings.length} 条）`, findings)
    : '最近一次返修保留了当前候选，检查记录没有提供可核对的具体问题。';
  return candidateReview + '\n\n' + recheckSummary;
}

module.exports = { shortReviewIntent, shortReviewReply };
