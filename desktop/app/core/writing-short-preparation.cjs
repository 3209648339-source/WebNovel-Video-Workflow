'use strict';
const { runtimeMetrics } = require('./writing-validation.cjs');
const { createHash } = require('node:crypto');
const SHORT_SCENE_PREPARATION_VERSION = 'shengjiang.short-scene-preparation.v1';
const digest = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const isChineseShortInput = (input) =>
  input?.kind === 'short' &&
  (input.targetMarket !== undefined
    ? input.targetMarket === 'CN'
    : !input.market || input.market === '中国');
const sceneEnabled = (run) =>
  isChineseShortInput(run?.input) &&
  run.shortScenePreparationVersion === SHORT_SCENE_PREPARATION_VERSION;
function preparationError(message, details) {
  throw Object.assign(new Error(message), {
    code: 'WRITING_SHORT_PREPARATION_SOURCE',
    ...(details ? { details } : {})
  });
}
// These are readable planning materials inside the existing outline response,
// not a second model stage or a machine assessment of literary quality.
function shortOutlinePreparationInstruction(run) {
  if (!sceneEnabled(run)) return '';
  return ' 本轮短篇准备在同一个细纲JSON中保存：顶层creativeQuestions为可读文字数组，每项写本稿真正需要决定的问题、选了什么、为什么及会带来什么后果，承接proposal已有具体决策；不问固定题数、不回抄长输入、不把尚未决定写成用户已批准。每章增加keyCollisions文字数组，只选决定关系、损失、反转或回报的关键现场，每项用一段可消费的具体场景准备写清：谁向谁索取什么；对手为自己的利益怎样独立回应；主角因此改用什么办法或作何选择；代价（可为已有牵制/风险，也允许确实得胜不新增损失）及局面怎样变化；依赖何种时点、物件去向、知情或约定。对手不能只是等主角走完程序的道具，选择要经得起“对方真会这样回应吗、换一种实际可行办法会怎样”的检验。平静过渡章可以keyCollisions:[]，不为每章凑冲突或强加损失。两类数组元素均为普通文字，不另套精确引句、固定子字段或审批表。原有完整细纲字段继续保留，材料均是待正文兑现的计划，不是已发生事实。';
}
function shortPreparationDirection(run, step) {
  if (!sceneEnabled(run)) return '';
  if (step === 'proposal')
    return '本次在既有核心方案中完成针对这一本稿的创作问答：挑真正会改变人物行动或读者回报的未决选择，写清问题、选取办法、理由和后果；具体检验关键现场中双方各自所求、独立回应、主角被迫改法及局面变化。已有丰富主线继续使用，不另造一套题材配方，不固定提问数。实际input中的题材与情绪承诺优先；不能把虐、追悔或强烈反击自动改成职业疗愈、人人成熟讲理，也不预定恶毒反派、离婚或复合。';
  if (step === 'draft')
    return '本轮executionCard.reviewedPreparation保存当前经方案审读的creativeQuestions与本章keyCollisions。先消费这些具体选择与回应，再根据完整previous和shortContinuity的实际新事实落成现场；它们是计划而非已发生事实或文学合格证明，不能照单逐条复印。前文新定的日期、尚未履行的承诺、人物和物件实际位置优先于旧计划；相对日期须落回已写时点，物件移动与约定兑现须有实际行动，未知不补成已经完成。必要过渡可以平静，不套逐章攻防配额。';
  return '';
}
function shortPreparationReviewInstruction(run, type) {
  if (!sceneEnabled(run) || !['proposal', 'outline'].includes(type)) return '';
  return ' 本轮新增短篇具体准备只由本次既有方案审读评价：按实际input核题材和情绪承诺有没有被方案兑现，创作问题的choice/rationale/consequence是否针对本稿而能改变后续行动；关键现场的索取是否会遇到对手基于自身利益的独立回应，主角的改法、代价和结果能否真正发生。读当前完整方案里的具体内容，不能因字段齐全、分数或抽象“已检查”判文学好，不把强情绪自动改为人人成熟讲理，也不钉死恶毒反派、离婚、复合等具体剧情。outline中的creativeQuestions与每章keyCollisions须是可读文字数组，过渡章可为空，不因平静过渡无交锋、每章不反转或胜利没有新增损失扣分，不要求固定题数、每章冲突或代价配额；context.shortPreparationDiagnostics给出同版材料的格式缺口（不是文学评分）；若有缺口须在本轮指出并用原方案修补流程补齐。缺少实际可写的关键准备应在本轮意见中具体指出，沿既有修补流程处理，不再另起准备调用。';
}
function shortPreparationDiagnostics(run, outline) {
  if (!sceneEnabled(run)) return [];
  const readable = (value) =>
    Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim());
  const errors = [],
    add = (fieldPath) =>
      errors.push({
        code: 'SHORT_PREPARATION_MATERIAL_TYPE',
        fieldPath,
        expected: 'array of readable strings; empty array allowed'
      });
  if (!readable(outline?.creativeQuestions)) add('creativeQuestions');
  if (!Array.isArray(outline?.chapters)) add('chapters');
  else
    outline.chapters.forEach((c, i) => {
      if (!readable(c?.keyCollisions)) add(`chapters[${i}].keyCollisions`);
    });
  return errors;
}
function validateShortPreparationOutline(run, outline) {
  const diagnostics = shortPreparationDiagnostics(run, outline);
  if (diagnostics.length)
    preparationError(
      '当前细纲中的创作决定或场景准备格式不完整，已有方案和回复已保留；请在原方案调整入口补齐后继续。程序未代写准备，也未把格式校验当文学通过。',
      { diagnostics }
    );
}
function reviewedOutline(run, artifact) {
  if (
    !artifact ||
    typeof artifact.id !== 'string' ||
    !artifact.id ||
    typeof artifact.content !== 'string' ||
    artifact.projectId !== run.projectId ||
    artifact.runId !== run.id ||
    artifact.sha256 !== digest(artifact.content)
  )
    preparationError('当前短篇准备的实际细纲来源缺失或字节变化。');
  // Match the existing writing/plan-review JSON boundary. The original fenced
  // artifact bytes and SHA remain the source of truth; never rewrite them.
  let outline;
  try {
    outline = JSON.parse(
      artifact.content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  } catch {
    preparationError('当前短篇准备来源不是完整细纲JSON。');
  }
  validateShortPreparationOutline(run, outline);
  if (!Array.isArray(run.outline))
    preparationError('当前细纲来源缺失或格式变化，未发送或采用旧来源正文。', {
      fieldPath: 'outline',
      expected: 'array'
    });
  const review = run.planReviews?.outline;
  if (
    !review ||
    review.artifactId !== artifact.id ||
    review.artifactSha256 !== artifact.sha256 ||
    review.modelReviewPassed !== true ||
    digest(run.outline) !== digest(outline.chapters)
  )
    preparationError('短篇准备必须来自当前同版经审细纲；旧计划、未审材料或不同章纲不移签。');
  return { outline, review };
}
function reviewedShortPreparation(run, artifact, number) {
  if (!sceneEnabled(run)) return null;
  const { outline, review } = reviewedOutline(run, artifact),
    chapter = outline.chapters.find((c) => c.number === number);
  if (!chapter) preparationError('当前经审细纲中没有本章具体准备。');
  return {
    schema: SHORT_SCENE_PREPARATION_VERSION,
    sourceArtifactId: artifact.id,
    sourceSha256: artifact.sha256,
    reviewContextSha256: review.contextSha256,
    reviewBindingSha256: digest(review),
    creativeQuestions: structuredClone(outline.creativeQuestions),
    keyCollisions: structuredClone(chapter.keyCollisions),
    number,
    authority: 'model_planning_candidate',
    modelGenerated: true,
    authorApproved: false,
    literaryQualityVerified: false,
    notice:
      '内容由模型随细纲生成并经同版方案审读；不代表作者批准或已写事实。实际前文及有源索引优先，不能借计划补造物件移动、知情或约定已经兑现。'
  };
}
function shortPreparationBinding(run, artifact) {
  if (!sceneEnabled(run)) return null;
  reviewedOutline(run, artifact);
  if (typeof run.executionCard !== 'string' || !run.executionCard.trim())
    preparationError('当前章写作准备缺失或格式变化，未发送或采用旧来源正文。', {
      fieldPath: 'executionCard',
      expected: 'nonempty string'
    });
  return {
    version: run.shortScenePreparationVersion,
    outlineArtifactId: artifact.id,
    outlineSha256: artifact.sha256,
    outlineRootSha256: digest(run.outline),
    planReviewSha256: digest(run.planReviews.outline),
    executionCardSha256: digest(run.executionCard)
  };
}
function shortContinuityFocus(run) {
  if (!sceneEnabled(run)) return null;
  return {
    schema: SHORT_SCENE_PREPARATION_VERSION,
    instruction:
      '仅从当前章实际原文提取会约束后续行动的新增事实：明确日期和相对时点的基准，人物所在处，物件由谁持有/放在哪里/是否真的移动，以及已说出的约定、期限和未完成义务。使用现有claims的fact/knowledge/relationship/open_thread分类并给当前章连续原句；约定发生只证明约定已经说出，不证明未来行动已经完成。与priorStateIndex冲突或前因缺失时在readerResistance引用当前原句说明具体疑点，不静默改日期、补取物或兑现承诺，不把计划和推测写成事实；没有相关新事实不凑条数。'
  };
}
function budgetError(message) {
  throw Object.assign(new Error(message), { code: 'WRITING_LENGTH_BUDGET' });
}
function shortBudget(input, chapters, count, index, targetCount) {
  if (
    !Number.isSafeInteger(input.minWords) ||
    !Number.isSafeInteger(input.maxWords) ||
    input.minWords < 0 ||
    input.maxWords < input.minWords ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= count ||
    !Number.isSafeInteger(targetCount) ||
    targetCount <= index ||
    targetCount > count
  )
    budgetError('短篇整篇预算或当前章节范围无效，未请求新的正文。');
  const used = chapters.reduce((sum, c) => sum + runtimeMetrics(c.text, input).bodyCharacters, 0),
    remaining = count - index;
  // Per-chapter allocation is a soft target. Only the requested whole length and
  // a useful first-half handoff impose a hard boundary; dialogue need not pad.
  // The estimated intro is not a hard quota. Until the actual intro exists, only
  // its nonempty structural minimum is reserved; final packaging checks its real size.
  const plannedIntroReserve = Math.min(
      400,
      Math.max(0, Math.floor((input.maxWords - input.minWords) / 2))
    ),
    minimumIntroCharacters = 1,
    bodyMaximum = input.maxWords - minimumIntroCharacters;
  const targetTotalWords = Number.isSafeInteger(input.targetTotalWords)
    ? input.targetTotalWords
    : null;
  if (
    targetTotalWords !== null &&
    (targetTotalWords < input.minWords || targetTotalWords > input.maxWords)
  )
    budgetError('目标总字数不在本次冻结篇幅范围内，未请求正文。');
  // A requested approximate length is the planning center, not a lower bound
  // to inflate by 20%. Real intro length is still checked after packaging.
  const plannedBodyTarget =
    targetTotalWords === null
      ? null
      : Math.max(input.minWords, Math.min(bodyMaximum, targetTotalWords - plannedIntroReserve));
  const softBodyMaximum = plannedBodyTarget ?? input.maxWords - plannedIntroReserve;
  const boundary = index + 1 === targetCount,
    segmentMinimum =
      targetCount < count ? Math.ceil((input.minWords * targetCount) / count) : input.minWords;
  const hardLow = boundary ? Math.max(1, segmentMinimum - used) : 1,
    hardHigh = Math.max(0, bodyMaximum - used - (remaining - 1));
  if (input.minWords > bodyMaximum || hardHigh < hardLow)
    budgetError(
      `已存纯正文${used}有效字；整篇上限${input.maxWords}字且正式导语必须非空，当前章没有可行的正整数长度区间。请仅在获准正文范围重新分配篇幅，已确认正文不得自动改动。`
    );
  const low = Math.max(
      hardLow,
      Math.min(hardHigh, Math.max(1, Math.ceil(Math.max(0, input.minWords - used) / remaining)))
    ),
    high = Math.max(
      low,
      Math.min(hardHigh, Math.floor(Math.max(0, softBodyMaximum - used) / remaining))
    );
  return {
    low,
    high,
    used,
    bodyMaximum,
    hardBodyMaximum: bodyMaximum,
    softBodyMaximum,
    plannedIntroReserve,
    reserve: plannedIntroReserve,
    minimumIntroCharacters,
    hardLow,
    hardHigh,
    boundary,
    segmentMinimum,
    source: 'whole-manuscript-budget',
    perChapterHardLimit: false,
    ...(targetTotalWords === null
      ? {}
      : { targetTotalWords, plannedBodyTarget, remainingToBodyTarget: plannedBodyTarget - used })
  };
}
function shortExecutionCard({
  chapter,
  chapters,
  count,
  budget,
  proposalSha256,
  firstHalfCount,
  approvedFirstHalf,
  reviewedPreparation = null
}) {
  const card = {
    schema: 'shengjiang.short-execution-card.v1',
    source: 'current-outline-and-saved-prose',
    modelGenerated: false,
    number: chapter.number,
    chapterPlan: structuredClone(chapter),
    proposalSha256,
    ...(reviewedPreparation ? { reviewedPreparation: structuredClone(reviewedPreparation) } : {}),
    actualPreviousSources: chapters.map((c) => ({ number: c.number, sha256: c.sha256 })),
    plannedChapterCount: count,
    segment: approvedFirstHalf ? 'second_half' : firstHalfCount ? 'first_half' : 'continuous',
    budget,
    scenePreparation: {
      goal: chapter.goal,
      opponentResponse:
        chapter.opponentResponse || chapter.opponent || chapter.response || chapter.conflict,
      cost: chapter.cost || null,
      netChange: chapter.netChange || chapter.causalChange || chapter.turn || null,
      knowledgeBoundary: chapter.knowledge || chapter.knowledgeBoundary || null,
      nextEntry: chapter.nextEntry || chapter.handoff || chapter.hook || null
    },
    instruction:
      '本卡是当前细纲及已存正文的工作投影，未填写项代表需写前具体化，不能声称已核准。先结合完整方案、实际前文，在内部明确本章人物要什么、对手如何独立回应、选择代价、局面净变化、必要知情来源和下一场入口，再落连续小说；信息不足不得把未来计划写成已发生。前半末留下可推进的选择，后半须承接前半并兑现高潮和结局。预算low/high及softBodyMaximum是软目标；plannedIntroReserve（兼容字段reserve）只是导语估计，不是硬扣字数。bodyMaximum/hardBodyMaximum仅按整篇上限扣除导语非空最低结构空间，hardLow/hardHigh按实际已存纯正文及后续非空章推导；这不是固定每章配额。导语生成后须以真实正文加导语再次核整篇合同，不能因本卡通过就声称成稿合格。卡不逐条翻译成正文，不增加用户审批，也不为均分字数填水。'
  };
  if (reviewedPreparation)
    card.instruction =
      '本卡外层是程序投影；reviewedPreparation是当前同版经审细纲内真实保存的模型创作材料，具体问题、选择与关键现场由其中可读文字提供。scenePreparation兼容投影中的空值不证明原方案没有代价，也不能代替这些具体材料。实际完整前文与有原句的shortContinuity优先于计划；消费已写时点、物件去向及尚未履行的约定，不静默补做未发生的行动。和平过渡可不设交锋，代价可为既有风险或牵制，也允许此次确实得胜而不新增损失；不强行填写冲突配额，不照表朗读正文。' +
      card.instruction.slice(card.instruction.indexOf('预算low/high'));
  return card;
}
module.exports = {
  shortBudget,
  shortExecutionCard,
  SHORT_SCENE_PREPARATION_VERSION,
  isChineseShortInput,
  sceneEnabled,
  shortOutlinePreparationInstruction,
  shortPreparationDirection,
  shortPreparationReviewInstruction,
  shortPreparationDiagnostics,
  validateShortPreparationOutline,
  reviewedShortPreparation,
  shortPreparationBinding,
  shortContinuityFocus
};
