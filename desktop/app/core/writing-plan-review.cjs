'use strict';
const { pureNoResponse, scoreFailure } = require('./writing-score-outage.cjs');
const feedbackHistory = require('./writing-feedback-history.cjs');
const reviewRecovery = require('./writing-review-recovery.cjs');
const planPatch = require('./writing-plan-patch-runtime.cjs');
const repairBudget = require('./writing-repair-budget.cjs');
// Current v2 real-model scoring. Numeric votes and substantive feedback are
// separate gates; plan/index review never substitutes for manuscript review.
const { sha256, parseEditorReport, runtimeMetrics } = require('./writing-validation.cjs');
const { shortChapterCount } = require('./writing-short-contract.cjs');
const { CAUSAL_REPLAY_INSTRUCTION } = require('./writing-prompts.cjs');
function fail(message, details = {}) {
  throw Object.assign(new Error(message), { code: 'WRITING_REVIEW', ...details });
}
function check(signal) {
  if (signal?.aborted)
    throw Object.assign(new Error('方案审读已停止，已完成材料保留。'), {
      code: 'WRITING_CANCELLED'
    });
}
function json(raw, label) {
  if (typeof raw !== 'string' || raw.length > 250000) fail(label + '未返回完整有效文本。');
  try {
    const v = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
    if (!v || typeof v !== 'object' || Array.isArray(v)) fail(label + '必须为JSON对象。');
    return v;
  } catch (e) {
    if (e.code === 'WRITING_REVIEW') throw e;
    fail(label + '未返回有效JSON，原响应已保存。');
  }
}
function nonempty(v, max) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max && !v.includes('\0');
}
function recoverCurrentIssues(candidate, { body, artifactSha256, contextSha256 }) {
  if (
    candidate?.artifactSha256 !== artifactSha256 ||
    candidate?.contextSha256 !== contextSha256 ||
    !Array.isArray(candidate?.issues)
  )
    return [];
  const bounds = {
    id: 80,
    quote: 3000,
    location: 300,
    reason: 6000,
    suggestion: 6000,
    acceptance: 3000
  };
  return candidate.issues
    .filter(
      (i) =>
        i &&
        ['P0', 'P1', 'P2', 'P3'].includes(i.severity) &&
        Object.entries(bounds).every(([key, max]) => nonempty(i[key], max)) &&
        body.includes(i.quote)
    )
    .map((i) =>
      Object.fromEntries(
        ['id', 'severity', 'quote', 'location', 'reason', 'suggestion', 'acceptance'].map((key) => [
          key,
          i[key]
        ])
      )
    );
}
function mergeRecoveredIssues(report, recovered) {
  const issues = [...report.issues],
    ids = new Set(issues.map((i) => i.id)),
    added = [];
  for (const issue of recovered) {
    if (issues.some((i) => i.quote === issue.quote && i.reason === issue.reason)) continue;
    let id = issue.id;
    if (ids.has(id)) {
      const stem = 'recovered-' + sha256(JSON.stringify(issue)).slice(0, 12);
      id = stem;
      let n = 1;
      while (ids.has(id)) id = stem + '-' + n++;
    }
    const restored = { ...issue, id };
    issues.push(restored);
    added.push(restored);
    ids.add(id);
  }
  return {
    report: added.length ? { ...report, verdict: 'revise', validVote: false, issues } : report,
    added
  };
}
function applyExactPlanEdits(body, edits, { type, allowOccurrences = false } = {}) {
  if (!nonempty(body, 200000) || !Array.isArray(edits) || !edits.length || edits.length > 200)
    fail('精确方案修改缺少冻结全文或有界补丁。');
  const positions = [];
  for (const p of edits) {
    if (
      !p ||
      !nonempty(p.quote, 200000) ||
      typeof p.replacement !== 'string' ||
      p.replacement.length > 200000 ||
      p.replacement.includes('\0') ||
      p.quote === p.replacement
    )
      fail('精确修改必须给真实原句及实际变化。');
    const found = [];
    for (let at = body.indexOf(p.quote); at >= 0; at = body.indexOf(p.quote, at + 1))
      found.push(at);
    if (
      !found.length ||
      (p.expectedOccurrences !== undefined && p.expectedOccurrences !== found.length)
    )
      fail('当前材料原句不存在或出现次数与用户明确范围不同；请保持原字词、标点与换行。');
    let selected;
    if (allowOccurrences && p.allOccurrences === true) {
      if (p.occurrence !== undefined) fail('不能同时指定单个出现位置和所有出现位置。');
      selected = found.map((at, i) => ({ at, occurrence: i + 1 }));
    } else if (allowOccurrences && p.occurrence !== undefined) {
      if (!Number.isSafeInteger(p.occurrence) || p.occurrence < 1 || p.occurrence > found.length)
        fail('用户指定的原句出现位置不存在。');
      selected = [{ at: found[p.occurrence - 1], occurrence: p.occurrence }];
    } else {
      if (found.length !== 1)
        fail('精确补丁的原句须唯一；重复时必须由用户明确次数或出现位置，不能默改全部。');
      selected = [{ at: found[0], occurrence: 1 }];
    }
    for (const hit of selected) positions.push({ ...p, ...hit, end: hit.at + p.quote.length });
  }
  positions.sort((a, b) => a.at - b.at);
  if (positions.some((p, i) => i && p.at < positions[i - 1].end))
    fail('精确方案补丁相互重叠或重复，未部分应用。');
  let content = body;
  for (const p of positions.toReversed())
    content = content.slice(0, p.at) + p.replacement + content.slice(p.end);
  if (!nonempty(content, 200000) || sha256(content) === sha256(body))
    fail('精确修改没有形成有效的新方案。');
  if (type === 'outline') {
    const before = json(body, '原细纲'),
      after = json(content, '修后细纲');
    if (
      !Array.isArray(before.chapters) ||
      !Array.isArray(after.chapters) ||
      before.chapters.length !== after.chapters.length
    )
      fail('精确修后细纲必须仍为完整章节JSON。');
  }
  const preserved = [];
  let at = 0;
  for (const p of positions) {
    if (p.at > at) preserved.push({ start: at, end: p.at, sha256: sha256(body.slice(at, p.at)) });
    at = p.end;
  }
  if (at < body.length)
    preserved.push({ start: at, end: body.length, sha256: sha256(body.slice(at)) });
  return {
    content,
    sourceSha256: sha256(body),
    sha256: sha256(content),
    coordinate: 'utf16',
    changes: positions,
    preserved
  };
}
function repairedContent(patch, issues, body, type) {
  const fixes = new Set(patch.decisions.filter((d) => d.action === 'fix').map((d) => d.id));
  let content;
  if (Object.hasOwn(patch, 'replacements')) {
    if (
      Object.hasOwn(patch, 'content') ||
      !Array.isArray(patch.replacements) ||
      patch.replacements.length > 200
    )
      fail('精确补丁和完整方案只能选择一种，补丁须为有界数组。');
    const applied = new Set();
    for (const p of patch.replacements) {
      if (!p || !fixes.has(p.id) || !issues.some((i) => i.id === p.id))
        fail('补丁必须属于已裁决fix的问题。');
      applied.add(p.id);
    }
    if ([...fixes].some((id) => !applied.has(id)))
      fail('每项fix裁决都须有对应实际补丁，不能只声称修改。');
    content = patch.replacements.length
      ? applyExactPlanEdits(body, patch.replacements, { type }).content
      : body;
  } else content = patch.content;
  if (!nonempty(content, 200000)) fail('方案修正缺少完整有效的新方案。');
  if (fixes.size && sha256(content) === sha256(body))
    fail('主编声称已修，但方案正文没有实际变化。');
  if (type === 'outline') {
    const before = json(body, '原细纲'),
      after = json(content, '修后细纲');
    if (
      !Array.isArray(before.chapters) ||
      !Array.isArray(after.chapters) ||
      before.chapters.length !== after.chapters.length
    )
      fail('精确修后细纲必须仍为完整章节JSON。');
  }
  return content;
}
const shortPreparation = require('./writing-short-preparation.cjs');
async function reviewWritingPlanCore({
  run,
  artifact,
  type,
  model,
  add,
  signal,
  context = {},
  persist,
  artifacts,
  artifactById,
  eligibleSeatIds = null,
  budgetService
} = {}) {
  const {
    POLICY,
    scoredQuality,
    requestScore,
    adjudicateScoreFeedback,
    check
  } = require('./writing-scored-review.cjs');
  if (!run?.editors?.length || typeof model !== 'function' || typeof add !== 'function')
    fail('缺少实际配置编辑或评分接口。');
  if (
    !artifact?.id ||
    !nonempty(artifact.content, 200000) ||
    artifact.sha256 !== sha256(artifact.content)
  )
    fail('当前方案工件缺失或实际字节与SHA不符。');
  const chief = run.editors.find((s) => s.role === 'chief') || run.editors[0],
    isNewLong =
      run.input?.kind === 'long' && run.input.longformVersion === 'shengjiang.longform.v5.1',
    isShort = run.input?.kind === 'short',
    shortStaged = isShort && run.input.executionMode === 'staged',
    count = isShort ? shortChapterCount(run.input) : null;
  const runtimeBoundary = {
    schema: 'shengjiang.runtime-boundary.v2',
    authority: 'software_runtime',
    executionMode: isNewLong ? 'stepwise' : run.input?.executionMode || 'legacy',
    ...(isNewLong ? { oneChapterAtATime: true, perChapterAuthorAdoption: true } : {}),
    ...(isShort ? { plannedChapterCount: count } : {}),
    ...(shortStaged
      ? {
          firstHalfChapterCount: Math.ceil(count / 2),
          firstHalfGate: {
            qa: true,
            discussion: true,
            repair: true,
            explicitUserConfirmation: true,
            matchingArtifactSha256: true
          }
        }
      : {}),
    instruction:
      (isNewLong
        ? '独立长篇按当前阶段的完整材料审读；最多三章仅为规划，每次正文只生成一章，须作者采用后再准备下一章。'
        : isShort
          ? '完整短篇细纲规划全篇，不等于一次写全。本轮总章数为' +
            count +
            '，采用当前章数合同，不以篇幅估算覆盖用户明确章数。' +
            (shortStaged
              ? 'staged运行器只先生成ceil(总章数/2)章，本段评分及必要实改复评后等待明确匹配SHA的人工确认才生成后半。'
              : '本轮不把未选择的分段暂停门列为剧情要求。') +
            '实际逐章动态软预算由shortBudget和执行卡提供，段末及整篇另核实际长度；'
          : '按本轮实际作品类型与执行范围审读；未选择的短篇前后半门不适用。') +
      'outline schema不要求逐章budget字段、按钮、重试或执行记录，不把软件流程写成剧情。用户明确篇幅要求仍须落实，但规划材料的程序字符数不是未写正文的篇幅，不能要求方案凑够正文长度。'
  };
  let scope =
    type === 'state'
      ? '本次仅评分候选事实索引，按源文准确性、知情与状态来源评价；context.chapter.text为已写正文的首要事实来源。索引不得把计划、猜测写成既成事实。只改body中的索引，绝不修改源正文，也不按索引有无小说开场冲突、情绪或完整故事篇幅打分。'
      : type === 'outline'
        ? '本次评分完整当前章纲JSON，按规划的因果、人物目的、对手回应、代价、承接和承诺可执行性评价，不把提纲当已生成小说，不要求现场文笔或小说正文字数。不写正文，不要求复制运行器的分段门或budget字段。'
        : ['author', 'reader'].includes(type)
          ? '本次评分' +
            (type === 'author' ? '作者工作画像' : '目标读者画像') +
            '，按本轮要求是否具体、有依据、内部一致和可指导创作评价；画像不是主角人设或小说正文，不因缺少小说开场冲突、悬念、情绪场景或正文篇幅扣分。'
          : '本次评分完整当前方案及实际本轮要求，按主线、人设、因果与可执行性评价；方案不是小说正文，不要求现场开场文笔或正文篇幅，不把未生成正文当已发生事实。';
  if (
    ['short', 'long'].includes(run.input?.kind) &&
    ['proposal', 'volume', 'outline'].includes(type)
  )
    scope += '\n' + CAUSAL_REPLAY_INSTRUCTION;
  scope += shortPreparation.shortPreparationReviewInstruction(run, type);
  const assertOutline = (content) => {
    if (type !== 'outline') return;
    const outline = json(content, '当前细纲');
    if (!Array.isArray(outline.chapters)) fail('当前细纲缺少完整章节数组。');
    if (isShort && outline.chapters.length !== count)
      throw Object.assign(
        new Error('短篇细纲章数与当前明确章数合同不符，不能由评分或反馈裁决覆盖。'),
        { code: 'WRITING_CHAPTER_CONTRACT' }
      );
  };
  assertOutline(artifact.content);
  const targetKey =
    'plan:' +
    type +
    (type === 'state' && Number.isSafeInteger(context.chapter?.number)
      ? ':chapter-' + context.chapter.number
      : '');
  const suppliedAdd = add,
    localArtifacts = new Map([[artifact.id, artifact]]);
  add = async (...args) => {
    const a = await suppliedAdd(...args);
    localArtifacts.set(a.id, a);
    return a;
  };
  const lookup = (id) => (artifactById ? artifactById(id) : localArtifacts.get(id));
  const recoveryDependencies = { context, sourceArtifactId: artifact.id },
    budgetContext = repairBudget.planDependencies(context, type),
    budgetDependencies = { context: budgetContext, sourceArtifactId: artifact.id },
    budgetHost = budgetService || {
      maxRepairRounds: 2,
      store: { _get: () => ({ documentHashes: {} }) },
      artifact: (_, id) => lookup(id),
      artifacts: () => (artifacts ? artifacts() : [...localArtifacts.values()])
    };
  let recovered = null,
    base = 0,
    current = artifact;
  repairBudget.ensure(run, targetKey, budgetContext, budgetHost.maxRepairRounds);
  const recordApplied = (response, sourceSha256) =>
    repairBudget.recordApplied(run, {
      targetKey,
      editorialContext: budgetContext,
      maxRepairRounds: budgetHost.maxRepairRounds,
      artifactId: response.id,
      sourceBodySha256: sourceSha256
    });
  const checkpoint = async (value) => {
    run.scorePolicyVersion = POLICY;
    run.scoreCheckpoint = { schema: 'shengjiang.score-checkpoint.v1', targetKey, ...value };
    await persist?.(run.scoreCheckpoint);
  };
  // A frozen repair is completed before any scoring. In particular, a valid raw
  // response or an already saved derived plan is local work, not another vote.
  const durableRepair = async () => {
    const result = await planPatch.obtain({
      run,
      lookup,
      artifacts: () => (artifacts ? artifacts() : [...localArtifacts.values()]),
      add,
      persist: () => persist?.(run.scoreCheckpoint),
      model,
      signal,
      artifact: current,
      context,
      type
    });
    const { bundle: b, response, patch, applied, content } = result,
      source = b.request.source,
      round = b.request.value.round,
      artifactSha256 = source.sha256,
      contextSha256 = b.request.value.contextSha256;
    assertOutline(content);
    const extra = {
      planPatchProtocolVersion: planPatch.PLAN_PATCH_PROTOCOL,
      planPatchRequestSha256: b.state.requestSha256,
      requestArtifactId: b.request.artifact.id,
      requestArtifactSha256: b.request.artifact.sha256
    };
    const once = async (step, title, text, metadata) => {
      const list = (artifacts ? artifacts() : [...localArtifacts.values()]).filter(
        (a) => a.stepId === step && a.planPatchRequestSha256 === b.state.requestSha256
      );
      if (list.length > 1)
        fail('方案修补的派生证据重复，未选择性采用。', { code: 'WRITING_PLAN_PATCH_SOURCE' });
      if (list.length) {
        const a = list[0];
        if (
          a.projectId !== run.projectId ||
          a.runId !== run.id ||
          a.content !== text ||
          a.sha256 !== sha256(text) ||
          Object.entries({ ...metadata, ...extra }).some(
            ([k, v]) => JSON.stringify(a[k]) !== JSON.stringify(v)
          )
        )
          fail('已保存方案派生证据与真实原答重建不符。', { code: 'WRITING_PLAN_PATCH_SOURCE' });
        return a;
      }
      return add(step, title, text, { ...metadata, ...extra });
    };
    recordApplied(response, artifactSha256);
    current =
      result.derived ||
      (await add(
        type,
        (source.title || '方案').replace(/(?: · 评分修订版)+$/, '') + ' · 评分修订版',
        content,
        {
          ...extra,
          ...(planPatch.requiresExactPatch(source) ? { internalPlanningRepair: true } : {}),
          reviewTarget: 'plan',
          sourceArtifactId: source.id,
          sourceSha256: source.sha256,
          rawResponseArtifactId: response.id,
          rawResponseSha256: response.sha256,
          repairMode: patch.replacements ? 'exact-replacements' : 'full-content',
          scoreRound: round,
          planReviewPending: true,
          authorApproved: false
        }
      ));
    // Rebuild from the immutable raw even when the derived artifact was already
    // saved immediately before a crash. No blanket trust in a completed boolean.
    const rebound = planPatch.bundle({
      run,
      lookup,
      artifacts: () => (artifacts ? artifacts() : [...localArtifacts.values()])
    });
    planPatch.findDerived({ run, lookup }, rebound, result);
    if (applied) {
      let delta = 0;
      const changes = applied.changes.map((p, patchIndex) => {
          const c = {
            patchIndex,
            sourceStart: p.at,
            sourceEnd: p.end,
            resultStart: p.at + delta,
            resultEnd: p.at + delta + p.replacement.length,
            quoteSha256: sha256(p.quote),
            replacementSha256: sha256(p.replacement)
          };
          delta += p.replacement.length - p.quote.length;
          return c;
        }),
        patchResult = {
          normalized: { revisions: [{ chapter: 0, text: content }] },
          metadata: {
            schema: 'shengjiang.manuscript-patch.v1',
            mode: 'exact-replacements',
            chapters: [
              { chapter: 0, sourceSha256: artifactSha256, sha256: current.sha256, changes }
            ]
          }
        },
        evidence = await once(
          'plan_manuscript_patch',
          '方案精确修稿的当前来源与实际区间',
          JSON.stringify({ ...patchResult.metadata, sourceResponseArtifactId: response.id }),
          {
            reviewTarget: 'plan',
            planType: type,
            sourceSha256: artifactSha256,
            authorApproved: false
          }
        );
      const state = run.feedbackBacklogs?.[targetKey];
      if (!state)
        fail('方案修补缺少原轮实质反馈账，未补造来源。', { code: 'WRITING_PLAN_PATCH_SOURCE' });
      const feedbackSource = state.issues.length
        ? await once(
            'feedback_patch_source',
            '方案实质返修前冻结来源',
            JSON.stringify({
              schema: 'shengjiang.feedback-source.v1',
              kind: 'plan',
              planType: type,
              body: source.content,
              sources: [{ chapter: 0, text: source.content, sha256: artifactSha256 }],
              allowedChapters: [0]
            }),
            {
              reviewTarget: 'plan',
              planType: type,
              reviewedSha256: artifactSha256,
              contextSha256,
              machineOnly: true,
              adoptable: false
            }
          )
        : null;
      const candidates = feedbackHistory.linkedCandidates(state.issues, {
        sources: [{ chapter: 0, text: source.content, sha256: artifactSha256 }],
        result: patchResult,
        responseArtifactId: response.id,
        responseArtifactSha256: response.sha256,
        responseIdentity: {
          seat: response.reviewer.seat,
          providerId: response.reviewer.providerId,
          model: response.reviewer.model
        },
        evidenceArtifactId: evidence.id,
        evidenceArtifactSha256: evidence.sha256,
        sourceArtifactId: feedbackSource?.id,
        sourceArtifactSha256: feedbackSource?.sha256,
        revisionArtifactId: current.id,
        sourceBodySha256: artifactSha256,
        resultBodySha256: current.sha256
      });
      const links = [...(state.repairLinks || [])];
      for (const c of candidates)
        if (!links.some((x) => JSON.stringify(x) === JSON.stringify(c))) links.push(c);
      state.repairLinks = links;
      if (state.issues.length) run.pendingScoreFeedback = structuredClone(state);
    }
    await checkpoint({
      round,
      artifactId: current.id,
      artifactSha256: current.sha256,
      previousArtifactSha256: artifactSha256,
      contextSha256: null,
      nextAction: 'score',
      scores: [],
      allScoresPassed: false
    });
    await planPatch.complete({ run, persist: () => persist?.(run.scoreCheckpoint) });
    return round;
  };
  if (planPatch.selected(run) && run.planPatchPending) base = await durableRepair();
  else {
    const recoveryRun =
      planPatch.selected(run) &&
      run.scoreCheckpoint?.targetKey === targetKey &&
      run.scoreCheckpoint.nextAction === 'repair' &&
      run.shortReviewRecovery
        ? { ...run, shortReviewRecovery: { ...run.shortReviewRecovery, resumeAllowed: true } }
        : run;
    recovered =
      repairBudget.restore(budgetHost, run, {
        targetKey,
        body: artifact.content,
        dependencies: budgetDependencies
      }) ||
      reviewRecovery.restore({
        run: recoveryRun,
        targetKey,
        body: artifact.content,
        dependencies: recoveryDependencies,
        lookup
      });
    base = recovered
      ? recovered.round - 1
      : run.scoreCheckpoint?.targetKey === targetKey && run.scoreCheckpoint.nextAction !== 'passed'
        ? run.scoreCheckpoint.round || 0
        : 0;
  }
  for (let round = base + 1; ; round++) {
    check(signal);
    let body = current.content,
      metrics = runtimeMetrics(body),
      artifactSha256 = sha256(body),
      chiefStandard = {
        chiefSeat: chief.seat,
        workInstructions: chief.workInstructions || '',
        userRequirements: run.input?.requirements || '',
        ...(isNewLong ? {} : { author: context.author, reader: context.reader }),
        proposal: context.proposal,
        instruction: isNewLong
          ? '本书已确认的长期阅读承诺、创作契约、当前阶段实际依赖和作者要求优先；人物动机、跨章因果、长期线程及当前章边界分别核验。副编按同一材料独立评分，不另换题材或添加个人审美硬门，不照抄主编结论。'
          : '本轮用户要求与当前只读来源优先，以主编本稿既有方案、作者工作画像和读者期待统一写法。副编按同一标准独立真实评分，不另换题材或个人审美作额外门，不照抄或被强改成主编分数。'
      },
      materials = {
        ...context,
        ...(shortPreparation.sceneEnabled(run)
          ? {
              shortScenePreparationVersion: run.shortScenePreparationVersion,
              ...(type === 'outline'
                ? {
                    shortPreparationDiagnostics: shortPreparation.shortPreparationDiagnostics(
                      run,
                      json(body, '当前细纲')
                    )
                  }
                : {})
            }
          : {}),
        runtimeBoundary,
        runtimeMetrics: metrics,
        chiefStandard,
        input: run.input || {},
        guideSha256: run.guides?.sha256,
        planType: type,
        editorCount: run.editors.length,
        scoringPolicy: POLICY,
        plan: body
      },
      backlog = feedbackHistory.loadBacklog(run, targetKey, () =>
        artifacts ? artifacts() : [...localArtifacts.values()]
      ),
      priorFeedback = feedbackHistory.previousFeedback(backlog),
      historicalFeedback = structuredClone(priorFeedback?.issues || []),
      contextSha256 = sha256(
        JSON.stringify({ ...materials, previousRoundFeedback: priorFeedback })
      ),
      ctx = {
        ...materials,
        previousRoundFeedback: structuredClone(priorFeedback),
        body,
        artifactSha256,
        contextSha256,
        reviewScope: 'current_body',
        reviewTarget: 'plan'
      },
      reports = [],
      unavailableEditors = [],
      failureErrors = [];
    const resuming = recovered && round === recovered.round;
    if (resuming) {
      ctx = structuredClone(recovered.context);
      contextSha256 = ctx.contextSha256;
      priorFeedback = ctx.previousRoundFeedback;
      historicalFeedback = structuredClone(priorFeedback?.issues || []);
      reports.push(...structuredClone(recovered.reports));
      unavailableEditors.push(...structuredClone(recovered.unavailableEditors));
    }
    if (!feedbackHistory.verifyThreads(historicalFeedback, lookup))
      throw Object.assign(new Error('历史方案实质意见的原报告或来源绑定缺失，未清空问题或改稿。'), {
        code: 'WRITING_FEEDBACK_HISTORY'
      });
    const qualityArgs = {
      editors: run.editors,
      artifactSha256,
      contextSha256,
      round,
      reviewScope: 'current_body',
      body,
      metrics,
      unavailableEditors,
      historicalFeedback,
      feedbackTargetKey: targetKey,
      feedbackHistoryContext: ctx.previousRoundFeedback,
      reviewComplete: false
    };
    let roundComplete = false;
    const linked = () =>
      feedbackHistory.verifiedLinkedResolutions(historicalFeedback, backlog.repairLinks, {
        body,
        reports,
        artifact: lookup,
        artifactSha256,
        contextSha256,
        historyContext: ctx.previousRoundFeedback,
        eligible:
          roundComplete &&
          scoredQuality({ editors: run.editors, reports, artifactSha256, contextSha256 })
            .scoreGatePassed
      });
    const retainFeedback = (quality) => {
      const state = feedbackHistory.stateFromQuality(
        run.feedbackBacklogs?.[targetKey],
        quality,
        reports,
        lookup,
        { targetKey, artifactSha256, contextSha256 }
      );
      run.feedbackBacklogs ||= {};
      run.feedbackBacklogs[targetKey] = state;
      if (state.issues.length) run.pendingScoreFeedback = structuredClone(state);
      else if (run.pendingScoreFeedback?.targetKey === targetKey) delete run.pendingScoreFeedback;
    };
    run.quality = {
      ...scoredQuality({ ...qualityArgs, reports: [] }),
      scope: 'plan',
      planType: type
    };
    await checkpoint({
      round,
      artifactId: current.id,
      artifactSha256,
      contextSha256,
      nextAction: 'score',
      scores: []
    });
    for (const seat of run.editors) {
      if (
        resuming &&
        (reports.some((report) => report.seat === seat.seat) ||
          unavailableEditors.some((entry) => entry.seat === seat.seat))
      )
        continue;
      if (eligibleSeatIds && !eligibleSeatIds.includes(seat.seat)) {
        const error = Object.assign(new Error('该席未完成同版原文覆盖，不能凭综合报告补票。'), {
          code: 'LONGFORM_REVIEW_INCOMPLETE'
        });
        unavailableEditors.push({
          seat: seat.seat,
          providerId: seat.providerId,
          model: seat.model,
          sourceCoverageIncomplete: true,
          validVote: false
        });
        failureErrors.push(error);
        continue;
      }
      try {
        const report = await requestScore({
          seat,
          signal,
          context: ctx,
          prompt: scope + '\n' + runtimeBoundary.instruction,
          model,
          onInvalidReport: async ({ artifact }) => {
            const observed = feedbackHistory.invalidReportThreads(artifact);
            if (observed.length) {
              historicalFeedback.push(...observed);
              run.quality = {
                ...scoredQuality({ ...qualityArgs, reports }),
                scope: 'plan',
                planType: type,
                reviewInProgress: true,
                modelReviewPassed: false
              };
              retainFeedback(run.quality);
              await persist?.(run.scoreCheckpoint);
            }
          },
          save: (raw, identity, attempt) =>
            add(
              'plan_editor_report',
              '方案真实评分 · 第' + round + '轮 · 第' + identity.seat + '席',
              typeof raw === 'string' ? raw : JSON.stringify(raw),
              {
                reviewTarget: 'plan',
                planType: type,
                reviewedSha256: artifactSha256,
                contextSha256,
                reviewer: {
                  seat: identity.seat,
                  role: identity.role,
                  providerId: identity.providerId,
                  model: identity.model
                },
                scoreProtocol: 'shengjiang.editor-report.v2',
                protocolAttempt: attempt,
                scoreRound: round,
                feedbackHistorySha256: sha256(JSON.stringify(ctx.previousRoundFeedback)),
                validVote: false,
                modelOnly: true,
                authorApproved: false
              }
            ),
          onCheckpoint: async (progress) => {
            const scores = run.scoreCheckpoint.scores.filter((s) => s.seat !== seat.seat);
            scores.push({ ...progress, providerId: seat.providerId, model: seat.model });
            await checkpoint({ ...run.scoreCheckpoint, scores });
          }
        });
        reports.push(report);
        run.quality = {
          ...scoredQuality({ ...qualityArgs, reports, linkedFeedbackResolutions: linked() }),
          scope: 'plan',
          planType: type,
          reviewInProgress: true,
          modelReviewPassed: false
        };
        retainFeedback(run.quality);
        await persist?.(run.scoreCheckpoint);
      } catch (e) {
        const proof = scoreFailure(e),
          a = await add(
            'plan_editor_error',
            '该席未取得有效当前方案评分',
            JSON.stringify({ message: String(e.message), scoreFailure: proof }),
            {
              reviewTarget: 'plan',
              planType: type,
              reviewedSha256: artifactSha256,
              contextSha256,
              reviewer: { seat: seat.seat, providerId: seat.providerId, model: seat.model },
              scoreRound: round,
              validVote: false,
              errorCode: e.code
            }
          );
        if (run.editors.length === 3 && pureNoResponse(proof) && !signal?.aborted) {
          unavailableEditors.push({
            seat: seat.seat,
            providerId: seat.providerId,
            model: seat.model,
            errorArtifactId: a.id,
            errorArtifactSha256: a.sha256
          });
          failureErrors.push(e);
          continue;
        }
        throw e;
      }
    }
    roundComplete = true;
    let quality = scoredQuality({
      ...qualityArgs,
      reports,
      reviewComplete: true,
      linkedFeedbackResolutions: linked()
    });
    run.quality = { ...quality, scope: 'plan', planType: type };
    retainFeedback(quality);
    await persist?.(run.scoreCheckpoint);
    if (unavailableEditors.length && !quality.scoreGatePassed) {
      await checkpoint({
        round,
        artifactId: current.id,
        artifactSha256,
        contextSha256,
        nextAction: 'technical_error',
        scores: quality.scores
      });
      throw failureErrors[0];
    }
    let completedAdjudication = resuming ? recovered.adjudication : null;
    const saveRecovery = (adjudication) =>
      reviewRecovery.save({
        run,
        targetKey,
        body,
        dependencies: { context, sourceArtifactId: current.id },
        context: ctx,
        reports,
        unavailableEditors,
        round,
        adjudication,
        lookup,
        add,
        persist: () => persist?.(run.scoreCheckpoint)
      });
    await saveRecovery(resuming ? recovered.adjudication : null);
    if (quality.scoreGatePassed && quality.pendingSubstantiveFeedback.length) {
      await checkpoint({
        round,
        artifactId: current.id,
        artifactSha256,
        contextSha256,
        nextAction: 'feedback',
        scores: quality.scores
      });
      const adjudication =
        (resuming && recovered.adjudication) ||
        (await adjudicateScoreFeedback({
          quality,
          body,
          metrics,
          ask: async (prompt, discussionContext) => {
            check(signal);
            const raw = await model(
              chief,
              scope + '\n' + prompt,
              { ...ctx, ...discussionContext, reports, quality, feedbackDiscussion: true },
              signal
            );
            const saved = await add(
              'plan_discussion',
              '方案实质反馈的主编有据讨论',
              typeof raw === 'string' ? raw : JSON.stringify(raw),
              {
                reviewTarget: 'plan',
                planType: type,
                sourceArtifactId: current.id,
                sourceSha256: artifactSha256,
                contextSha256,
                reviewer: { seat: chief.seat, providerId: chief.providerId, model: chief.model },
                scoreRound: round,
                feedbackDiscussion: true,
                authorApproved: false
              }
            );
            check(signal);
            return saved;
          }
        }));
      check(signal);
      quality = scoredQuality({
        ...qualityArgs,
        reports,
        reviewComplete: true,
        linkedFeedbackResolutions: linked(),
        feedbackDecisions: adjudication.decisions
      });
      quality.feedbackDecisionArtifactId = adjudication.artifactId;
      run.quality = { ...quality, scope: 'plan', planType: type };
      retainFeedback(quality);
      await persist?.(run.scoreCheckpoint);
      await saveRecovery(adjudication);
      completedAdjudication = adjudication;
    }
    const summary = await add(
      'plan_score_summary',
      '方案当前同版评分与保留意见',
      JSON.stringify({ quality, reports }, null, 2),
      {
        reviewTarget: 'plan',
        reviewedSha256: artifactSha256,
        contextSha256,
        validVote: false,
        authorApproved: false
      }
    );
    if (quality.modelReviewPassed) {
      if (run.repairBudgetResume?.targetKey === targetKey) delete run.repairBudgetResume;
      if (type === 'outline')
        shortPreparation.validateShortPreparationOutline(run, json(current.content, '当前细纲'));
      await checkpoint({
        round,
        artifactId: current.id,
        artifactSha256,
        contextSha256,
        nextAction: 'passed',
        scores: quality.scores
      });
      const result = await add(
        'plan_review_result',
        '方案质量门达标，原意见与裁决保留',
        JSON.stringify(
          {
            reviewTarget: 'plan',
            artifactId: current.id,
            artifactSha256,
            contextSha256,
            quality,
            feedback: reports.map((r) => ({
              seat: r.seat,
              reportArtifactId: r.artifactId,
              issues: r.issues,
              advisories: r.advisories,
              proofreading: r.proofreading
            })),
            allFeedbackResolved: false,
            authorApproved: false,
            bodyVote: false
          },
          null,
          2
        ),
        {
          reviewTarget: 'plan',
          reviewedSha256: artifactSha256,
          contextSha256,
          modelReviewed: true,
          scoreReviewPassed: true,
          validVote: false,
          authorApproved: false
        }
      );
      return {
        ...current,
        planReview: {
          reviewTarget: 'plan',
          artifactSha256,
          contextSha256,
          reviewMode: 'scored',
          quality,
          policy: quality,
          scores: quality.scores,
          allScoresPassed: quality.allScoresPassed,
          modelReviewPassed: quality.modelReviewPassed,
          reportArtifactId: reports[0].artifactId,
          reportArtifactIds: reports.map((r) => r.artifactId),
          resultArtifactId: result.id,
          round,
          modelOnly: true,
          automated: true,
          humanReviewed: false,
          authorApproved: false,
          bodyVote: false,
          unappliedFeedbackPreserved: true
        }
      };
    }
    await checkpoint({
      round,
      artifactId: current.id,
      artifactSha256,
      contextSha256,
      nextAction: 'repair',
      scores: quality.scores
    });
    if (context.preserveUnmentionedPlanBytes === true)
      throw Object.assign(
        new Error(
          '方案尚未通过质量门，但本次明确锁定其他字节；已保留真实评分及反馈，需明确允许修改范围后继续。'
        ),
        { code: 'WRITING_REVISION_SCOPE' }
      );
    const gateKey = Object.entries(run.longform?.gates || {}).find(
        ([, gate]) => gate.type === type && gate.artifactId === current.id
      )?.[0],
      planSource = {
        type,
        artifactId: current.id,
        artifactSha256: current.sha256,
        ...(gateKey ? { gateKey } : {}),
        ...(type === 'state' && context.chapter?.number
          ? { chapterNumber: context.chapter.number }
          : {})
      };
    if (
      await repairBudget.pausePlan(
        budgetHost,
        run,
        {
          targetKey,
          body,
          context: ctx,
          round,
          reports,
          unavailableEditors,
          adjudication: completedAdjudication,
          summary,
          dependencies: { context: budgetContext, sourceArtifactId: current.id },
          editorialContext: budgetContext,
          planSource
        },
        { add, persist: () => persist?.(run.scoreCheckpoint) }
      )
    )
      throw Object.assign(
        new Error(
          '本方案自动返修额度已用完，当前材料和实际意见保留；仍未通过。可以明确再返修最多两轮，普通继续不会增加额度。'
        ),
        { code: 'WRITING_REPAIR_BUDGET' }
      );
    const issues = quality.pendingSubstantiveFeedback,
      lowScoreSeats = quality.scores.filter((s) => !s.meetsThreshold).map((s) => s.seat);
    const prompt =
      scope +
      '\n' +
      runtimeBoundary.instruction +
      '\n当前数值门未过，或仍有未获有效证据解决的实质反馈。作为主编真实重读完整body及全部报告，实际改善低分原因及pendingSubstantiveFeedback。意见引文可能未核实，不能照抄旧句猜位置；重新找当前原文。同步所有直接关联小节的数额、时序、知情、前因和兑现，不只改一处而留关联旧口径。纯可选P2/P3保留，不强求为了修改而修改；这里是实际修稿，不用新增决策代替文字变化。输出严格JSON {"replacements":[{"quote":"当前body唯一真实原句","replacement":"实际修后句段"}],"changes":[]}；同一问题可多处不重叠补丁，未涉及字节保留。' +
      (planPatch.requiresExactPatch(current)
        ? '此方案由内部任务组装，只能输出有界replacements：本轮最多24处，每处原句和替换各不超过2000字符，答复最多12000字符；禁止content或复制整份方案。'
        : '确需结构调整可用{"content":"完整修后方案"}，两种格式只选一种。') +
      'outline修后须仍保持完整章节JSON及原章数。不能只声称已修、输出空补丁或原样正文。';
    if (planPatch.selected(run)) {
      await planPatch.prepare({
        run,
        lookup,
        artifacts: () => (artifacts ? artifacts() : [...localArtifacts.values()]),
        add,
        persist: () => persist?.(run.scoreCheckpoint),
        source: current,
        type,
        round,
        scopeContext: context,
        scoreContext: ctx,
        context: {
          ...ctx,
          reports,
          scores: quality.scores,
          threshold: quality.threshold,
          lowScoreSeats,
          issues,
          pendingSubstantiveFeedback: issues,
          feedbackDecisions: quality.feedbackDecisions,
          feedback: reports
        },
        prompt,
        reviewer: { seat: chief.seat, providerId: chief.providerId, model: chief.model }
      });
      await durableRepair();
      continue;
    }
    const raw = await model(
      chief,
      prompt,
      {
        ...ctx,
        reports,
        scores: quality.scores,
        threshold: quality.threshold,
        lowScoreSeats,
        issues,
        pendingSubstantiveFeedback: issues,
        feedbackDecisions: quality.feedbackDecisions,
        feedback: reports
      },
      signal
    );
    check(signal);
    const response = await add(
      'plan_discussion',
      '质量门未过后的主编实际方案修稿',
      typeof raw === 'string' ? raw : JSON.stringify(raw),
      {
        reviewTarget: 'plan',
        sourceArtifactId: current.id,
        sourceSha256: artifactSha256,
        reviewer: { seat: chief.seat, providerId: chief.providerId, model: chief.model },
        scoreRound: round,
        authorApproved: false
      }
    );
    const patch = json(response.content, '方案实质修稿');
    if (planPatch.requiresExactPatch(current))
      planPatch.assertBoundedPatch(response.content, patch);
    let content, applied;
    if (Object.hasOwn(patch, 'replacements')) {
      if (Object.hasOwn(patch, 'content')) fail('精确补丁和完整方案不能混用。');
      applied = applyExactPlanEdits(body, patch.replacements, { type });
      content = applied.content;
    } else content = patch.content;
    if (!nonempty(content, 200000) || sha256(content) === artifactSha256)
      throw Object.assign(
        new Error('主编未产生实际有效的新方案，原稿与评分保留，不能伪造返修或新分数。'),
        { code: 'WRITING_NO_EFFECT' }
      );
    if (type === 'outline') {
      const before = json(body, '原细纲'),
        after = json(content, '修后细纲');
      if (!Array.isArray(after.chapters) || after.chapters.length !== before.chapters?.length)
        fail('低分修后细纲须保持完整原章数。');
    }
    assertOutline(content);
    recordApplied(response, artifactSha256);
    current = await add(
      type,
      (artifact.title || '方案').replace(/(?: · 评分修订版)+$/, '') + ' · 评分修订版',
      content,
      {
        reviewTarget: 'plan',
        sourceArtifactId: current.id,
        sourceSha256: artifactSha256,
        ...(planPatch.requiresExactPatch(current) ? { internalPlanningRepair: true } : {}),
        repairMode: patch.replacements ? 'exact-replacements' : 'full-content',
        scoreRound: round,
        planReviewPending: true,
        authorApproved: false
      }
    );
    if (applied) {
      let delta = 0;
      const changes = applied.changes.map((p, patchIndex) => {
          const c = {
            patchIndex,
            sourceStart: p.at,
            sourceEnd: p.end,
            resultStart: p.at + delta,
            resultEnd: p.at + delta + p.replacement.length,
            quoteSha256: sha256(p.quote),
            replacementSha256: sha256(p.replacement)
          };
          delta += p.replacement.length - p.quote.length;
          return c;
        }),
        result = {
          normalized: { revisions: [{ chapter: 0, text: content }] },
          metadata: {
            schema: 'shengjiang.manuscript-patch.v1',
            mode: 'exact-replacements',
            chapters: [
              { chapter: 0, sourceSha256: artifactSha256, sha256: current.sha256, changes }
            ]
          }
        },
        evidence = await add(
          'plan_manuscript_patch',
          '方案精确修稿的当前来源与实际区间',
          JSON.stringify({ ...result.metadata, sourceResponseArtifactId: response.id }),
          {
            reviewTarget: 'plan',
            planType: type,
            sourceSha256: artifactSha256,
            authorApproved: false
          }
        );
      const state = run.feedbackBacklogs[targetKey],
        feedbackSource = state.issues.length
          ? await add(
              'feedback_patch_source',
              '方案实质返修前冻结来源',
              JSON.stringify({
                schema: 'shengjiang.feedback-source.v1',
                kind: 'plan',
                planType: type,
                body,
                sources: [{ chapter: 0, text: body, sha256: artifactSha256 }],
                allowedChapters: [0]
              }),
              {
                reviewTarget: 'plan',
                planType: type,
                reviewedSha256: artifactSha256,
                contextSha256,
                machineOnly: true,
                adoptable: false
              }
            )
          : null;
      state.repairLinks = [
        ...(state.repairLinks || []),
        ...feedbackHistory.linkedCandidates(state.issues, {
          sources: [{ chapter: 0, text: body, sha256: artifactSha256 }],
          result,
          responseArtifactId: response.id,
          responseArtifactSha256: response.sha256,
          responseIdentity: {
            seat: response.reviewer.seat,
            providerId: response.reviewer.providerId,
            model: response.reviewer.model
          },
          evidenceArtifactId: evidence.id,
          evidenceArtifactSha256: evidence.sha256,
          sourceArtifactId: feedbackSource?.id,
          sourceArtifactSha256: feedbackSource?.sha256,
          revisionArtifactId: current.id,
          sourceBodySha256: artifactSha256,
          resultBodySha256: current.sha256
        })
      ];
      if (state.issues.length) run.pendingScoreFeedback = structuredClone(state);
    }
    if (current.sha256 !== sha256(current.content)) fail('保存后的修稿字节身份不符，未继续评分。');
    await checkpoint({
      round,
      artifactId: current.id,
      artifactSha256: current.sha256,
      previousArtifactSha256: artifactSha256,
      contextSha256: null,
      nextAction: 'score',
      scores: [],
      allScoresPassed: false
    });
  }
}
async function reviewWritingPlan(options) {
  try {
    return await reviewWritingPlanCore(options);
  } catch (error) {
    reviewRecovery.arm(options.run, error);
    await options.persist?.(options.run.scoreCheckpoint);
    throw error;
  }
}
module.exports = { reviewWritingPlan, applyExactPlanEdits };
