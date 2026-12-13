'use strict';
const { sha256, parseScoredEditorReport } = require('./writing-validation.cjs');
const {
  POLICY,
  scoringPolicy,
  evaluateScores,
  scoreContractInstruction
} = require('./writing-score-policy.cjs');
const {
  collectBlockingFeedback,
  validateFeedbackDecisions,
  mergeBlockingFeedback,
  scoreReportDispositions
} = require('./writing-feedback-decisions.cjs');
const { recordScoreFailure } = require('./writing-score-outage.cjs');
const {
  SCHEMA: READER_SCHEMA,
  validateReaderReview,
  readerReviewInstruction,
  readerHistoryResponseContract,
  readerHistoryDecisionGuidance
} = require('./writing-reader-review.cjs');
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function check(signal) {
  if (signal?.aborted) fail('WRITING_CANCELLED', '已停止评分，完成工件保留。');
}
const READER_PROTOCOL_RECOVERY_SCHEMA = 'shengjiang.reader-protocol-recovery.v1';
const protocolCode = (code) =>
  /^(?:INVALID_REVIEW|SCORING_REQUIRED|REVIEW_|PROOFREADING_|WRITING_READER_REVIEW|WRITING_CRAFT_)/.test(
    code || ''
  );
function exhaustedReaderProtocol(context, seat, invalid) {
  if (
    invalid.length !== 2 ||
    invalid.some(
      ({ artifact: a, code }) =>
        !a ||
        a.incomplete === true ||
        typeof a.content !== 'string' ||
        sha256(a.content) !== a.sha256 ||
        !protocolCode(code) ||
        a.stepId !== 'editor_report_raw' ||
        a.seat !== seat.seat ||
        a.providerId !== seat.providerId ||
        a.model !== seat.model ||
        a.reviewedSha256 !== context.artifactSha256 ||
        a.contextSha256 !== context.contextSha256 ||
        a.readerCatalogArtifactId !== context.readerCatalogArtifactId ||
        a.readerCatalogArtifactSha256 !== context.readerCatalogArtifactSha256
    )
  )
    return null;
  const [first, second] = invalid.map((x) => x.artifact);
  if (
    !first.projectId ||
    !first.runId ||
    first.projectId !== second.projectId ||
    first.runId !== second.runId ||
    first.id === second.id
  )
    return null;
  return {
    schema: READER_PROTOCOL_RECOVERY_SCHEMA,
    authority: 'software_runtime',
    status: 'exhausted_invalid_responses',
    maximumCompleteRawResponses: 2,
    completeRawResponseCount: 2,
    ordinaryResumeAllowed: false,
    projectId: first.projectId,
    runId: first.runId,
    seat: seat.seat,
    providerId: seat.providerId,
    model: seat.model,
    readerCatalogArtifactId: context.readerCatalogArtifactId,
    readerCatalogArtifactSha256: context.readerCatalogArtifactSha256,
    artifactSha256: context.artifactSha256,
    contextSha256: context.contextSha256,
    responses: invalid.map(({ artifact: a, code }) => ({
      id: a.id,
      sha256: a.sha256,
      validationCode: code
    }))
  };
}
// This projection verifies both bytes and current protocol invalidity. A saved
// valid second response is recoverable even if its derived local save failed.
function readerProtocolRecoveryInfo({ run, lookup, parse = parseScoredEditorReport }) {
  try {
    const p = run.error?.readerProtocolRecovery,
      pointer = run.readerSelectionPending;
    if (
      !p ||
      p.schema !== READER_PROTOCOL_RECOVERY_SCHEMA ||
      p.authority !== 'software_runtime' ||
      p.status !== 'exhausted_invalid_responses' ||
      p.maximumCompleteRawResponses !== 2 ||
      p.completeRawResponseCount !== 2 ||
      p.ordinaryResumeAllowed !== false ||
      run.input?.kind !== 'short' ||
      p.projectId !== run.projectId ||
      p.runId !== run.id ||
      !pointer ||
      pointer.status === 'responses_complete' ||
      pointer.artifactId !== p.readerCatalogArtifactId ||
      pointer.sha256 !== p.readerCatalogArtifactSha256 ||
      !Array.isArray(p.responses) ||
      p.responses.length !== 2 ||
      new Set(p.responses.map((x) => x.id)).size !== 2
    )
      return null;
    const seat = run.editors.find(
      (s) => s.seat === p.seat && s.providerId === p.providerId && s.model === p.model
    );
    if (!seat) return null;
    const actual = (id) => {
        const a = lookup(id);
        if (
          !a ||
          a.projectId !== run.projectId ||
          a.runId !== run.id ||
          typeof a.content !== 'string' ||
          sha256(a.content) !== a.sha256
        )
          throw Error('Source mismatch');
        return a;
      },
      catalog = actual(p.readerCatalogArtifactId);
    if (
      catalog.stepId !== 'reader_source_catalog' ||
      catalog.sha256 !== p.readerCatalogArtifactSha256
    )
      return null;
    const v = JSON.parse(catalog.content),
      c = v.context;
    if (
      v.projectId !== run.projectId ||
      v.runId !== run.id ||
      v.binding !== pointer.binding ||
      v.targetKey !== pointer.targetKey ||
      v.round !== pointer.round ||
      typeof c?.body !== 'string' ||
      sha256(c.body) !== p.artifactSha256 ||
      c.artifactSha256 !== p.artifactSha256 ||
      c.contextSha256 !== p.contextSha256
    )
      return null;
    const runtime = require('./writing-reader-selection-runtime.cjs');
    if (
      !runtime.selected(run) ||
      c.readerReviewRequired !== true ||
      c.reviewTarget === 'plan' ||
      !v.readerSelectionContract
    )
      return null;
    runtime.prepareContext(
      { artifact: (_run, id) => actual(id) },
      run,
      {
        ...c,
        readerSourceCatalog: v.modelView,
        readerSelectionContract: v.readerSelectionContract,
        readerCatalogArtifactId: catalog.id,
        readerCatalogArtifactSha256: catalog.sha256
      },
      {}
    );
    const normalizer = require('./writing-reader-source-catalog.cjs');
    for (const ref of p.responses) {
      const a = actual(ref.id);
      if (
        a.sha256 !== ref.sha256 ||
        a.incomplete === true ||
        a.stepId !== 'editor_report_raw' ||
        a.seat !== seat.seat ||
        a.providerId !== seat.providerId ||
        a.model !== seat.model ||
        a.readerCatalogArtifactId !== catalog.id ||
        a.readerCatalogArtifactSha256 !== catalog.sha256 ||
        a.reviewedSha256 !== p.artifactSha256 ||
        a.contextSha256 !== p.contextSha256 ||
        !protocolCode(ref.validationCode)
      )
        return null;
      try {
        const raw = JSON.parse(
            a.content
              .trim()
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/, '')
          ),
          candidate = normalizer.normalizeReaderSourceSelections(raw, v.catalog, {
            projectId: run.projectId,
            runId: run.id,
            bodySha256: p.artifactSha256,
            contextSha256: p.contextSha256,
            history: c.previousReaderObservations ?? null,
            sourceSelectionTemplateVersion: v.templateVersion ?? 1
          }).report,
          report = parse(candidate, {
            artifactSha256: p.artifactSha256,
            contextSha256: p.contextSha256,
            body: c.body,
            reviewScope: c.reviewScope || 'full'
          });
        if (report?.then) return null;
        if (c.reviewTarget !== 'plan' && candidate.reviewTarget === 'plan')
          fail('INVALID_REVIEW', '当前送审的是正文，不能用自报方案审读作为正文评分。');
        validateReaderReview(candidate, {
          body: c.body,
          artifactSha256: p.artifactSha256,
          required: c.readerReviewRequired === true,
          history: c.previousReaderObservations,
          sourceSelection: true,
          sourceSelectionTemplateVersion: v.templateVersion ?? 1
        });
        return null;
      } catch (e) {
        if (
          !(e instanceof SyntaxError || protocolCode(e.code)) ||
          e.code === 'REVIEW_TRUNCATED' ||
          (e.code || 'INVALID_REVIEW') !== ref.validationCode
        )
          return null;
      }
    }
    return structuredClone(p);
  } catch {
    return null;
  }
}
function scoredQuality({
  editors,
  reports,
  artifactSha256,
  contextSha256,
  round = 1,
  reviewScope = 'full',
  feedbackDecisions = [],
  body = '',
  metrics = {},
  unavailableEditors = [],
  historicalFeedback = [],
  linkedFeedbackResolutions = [],
  feedbackTargetKey,
  feedbackHistoryContext = null,
  reviewComplete = true,
  readerReviewRequired = false,
  previousReaderObservations = null
}) {
  if (
    !Array.isArray(editors) ||
    editors.length < 1 ||
    editors.length > 3 ||
    new Set(editors.map((s) => s.seat)).size !== editors.length
  )
    fail('WRITING_EDITORS', '评分需要一位主编及零至两位副编，席位不可重复。');
  const policy = scoringPolicy(editors.length),
    scores = editors.map((seat) => {
      const matches = reports.filter((r) => r.seat === seat.seat),
        report = matches.length === 1 ? matches[0] : null,
        valid =
          report?.schema === 'shengjiang.editor-report.v2' &&
          report.scoreValid === true &&
          typeof report.score === 'number' &&
          Number.isFinite(report.score) &&
          report.score >= 0 &&
          report.score <= 100 &&
          report.scopeComplete === true &&
          report.artifactSha256 === artifactSha256 &&
          report.contextSha256 === contextSha256 &&
          report.providerId === seat.providerId &&
          report.model === seat.model &&
          report.proofreading?.completed === true &&
          ['reader', 'logic', 'style', 'proofreading', 'requirements'].every(
            (axis) => report.coverage?.[axis] === true
          );
      return {
        seat: seat.seat,
        role: seat.role,
        providerId: seat.providerId,
        model: seat.model,
        score: valid ? report.score : null,
        valid,
        meetsThreshold: valid && report.score >= policy.threshold,
        reportArtifactId: report?.artifactId || null,
        reportedScope: report?.reportedScope || null
      };
    });
  const decision = evaluateScores(editors.length, scores),
    allScoresPassed = decision.scoreGatePassed,
    feedback = reports.flatMap((r) => [...(r.issues || []), ...(r.advisories || [])]),
    threads = mergeBlockingFeedback(historicalFeedback, collectBlockingFeedback(reports)),
    fromReports = reviewComplete
      ? scoreReportDispositions({ threads, reports, body, metrics })
      : { decisions: [], records: [], errors: [] },
    combined = [
      ...new Map(
        [...fromReports.decisions, ...feedbackDecisions].map((d) => [d.threadId, d])
      ).values()
    ];
  if (feedbackDecisions.length && sha256(body) !== artifactSha256)
    fail('WRITING_FEEDBACK_DECISION', '裁决必须核对当前实际正文，不能向旧版本移签。');
  const resolved = validateFeedbackDecisions({ threads, decisions: combined, body, metrics }),
    substantiveFeedbackResolved = resolved.unresolved.length === 0;
  const readerEvidence = readerReviewRequired
      ? scores
          .filter((s) => s.valid)
          .map((s) => {
            const report = reports.find((r) => r.seat === s.seat);
            try {
              const review = validateReaderReview(report, {
                body,
                artifactSha256,
                required: true,
                history: previousReaderObservations,
                sourceSelectionTemplateVersion:
                  report.readerReview?.sourceSelectionTemplateVersion ?? 1
              });
              return {
                seat: s.seat,
                reportArtifactId: report.artifactId,
                evidenceVerified: review.evidenceVerified,
                modelOnly: true,
                humanReviewed: false
              };
            } catch (e) {
              return {
                seat: s.seat,
                reportArtifactId: report?.artifactId || null,
                evidenceVerified: false,
                errorCode: e.code || 'WRITING_READER_REVIEW',
                reason: String(e.message)
              };
            }
          })
      : [],
    readerEvidenceComplete =
      !readerReviewRequired ||
      (readerEvidence.length >= decision.requiredPasses &&
        readerEvidence.every((e) => e.evidenceVerified));
  return {
    schema: POLICY,
    reviewMode: 'scored',
    scale: 100,
    readerReviewRequired,
    readerReviewProtocol: readerReviewRequired ? READER_SCHEMA : null,
    readerEvidenceComplete,
    readerEvidence,
    previousReaderObservations: previousReaderObservations
      ? structuredClone(previousReaderObservations)
      : null,
    ...policy,
    requiredEditors: editors.length,
    requiredPasses: decision.requiredPasses,
    passedEditors: decision.passedEditors,
    scores,
    allScoresPassed,
    scoreGatePassed: allScoresPassed,
    round,
    reviewScope,
    reviewedSha256: artifactSha256,
    artifactSha256,
    contextSha256,
    ...(unavailableEditors.length
      ? { unavailableEditors: structuredClone(unavailableEditors) }
      : {}),
    unappliedFeedbackPreserved: true,
    unappliedFeedbackCount: feedback.length,
    feedbackCountScope: 'current_scored_reports',
    historicalFeedbackPreserved: true,
    historicalFeedback: structuredClone(historicalFeedback),
    linkedFeedbackResolutions: structuredClone(
      linkedFeedbackResolutions.filter((l) =>
        fromReports.decisions.some((d) => d.threadId === l.threadId)
      )
    ),
    feedbackTargetKey,
    feedbackHistoryContext: structuredClone(feedbackHistoryContext),
    allFeedbackResolved: false,
    feedbackResolutionClaimed: false,
    feedbackDecisions: resolved.dispositions
      .filter((d) => feedbackDecisions.some((v) => v.threadId === d.threadId))
      .map(({ threadId, decision, reason, evidence }) => ({
        threadId,
        decision,
        reason,
        evidence
      })),
    reportFeedbackDecisionRecords: fromReports.records,
    reportFeedbackDecisionErrors: fromReports.errors,
    feedbackDecisionRecords: resolved.dispositions,
    pendingSubstantiveFeedback: resolved.unresolved,
    substantiveFeedbackResolved,
    unresolvedSubstantiveCount: resolved.unresolved.length,
    modelOnly: true,
    automated: true,
    humanReviewed: false,
    authorApproved: false,
    modelReviewPassed: allScoresPassed && substantiveFeedbackResolved && readerEvidenceComplete
  };
}
function scorePrompt({
  artifactSha256,
  contextSha256,
  reviewScope = 'full',
  plan = false,
  editorCount
}) {
  const scope = ['first_half', 'second_half'].includes(reviewScope) ? reviewScope : 'current_body';
  return `完整读完本轮context.body和冻结要求，给0到100的真实评分score，可有小数，不四舍五入越线。${scoreContractInstruction(editorCount)}评分依据是本轮实际读者体验、因果与人物/观点、语气段面、要求和文字准确性，不照抄旧pass或旧分数。评分对象若是方案或事实索引，按本轮reviewTarget/planType审完整规划或源文准确性，不把它当已经生成的小说。小说正文90分以上须有当前具体文本支持：核心人物与主线清楚，开场冲突确实生效，情绪和看点持续变化，声音自然，实际要求得到兑现；逻辑无错、字数足或字段齐不能单独取得高分。文章依本轮明确文体判断，不硬套小说冲突。先留下第一处想跳读/困惑/期待落空及原句，再决定分数，不能为了达线抬分。issues只放必须修正或有据裁决的实质问题，标P0/P1；可选表达取舍放advisories，标P2/P3。不要把同一事实、逻辑问题改叫可选建议来放过。proofreading.unresolved>0仍未完成文字准确性处理。模型估算字数不优先于context.runtimeMetrics的同版程序统计；有意保留的伏笔不要求立即揭谜底。未达线或尚有实质问题，由主编实际修稿或有据裁决后再审。返修次数由程序按当前额度控制；额度耗尽须保留未通过和当前意见，不因轮数抬分、删问题或冒称完成。必须如实完成本轮全文审读与慢校。只输出JSON {"schema":"shengjiang.editor-report.v2",${plan ? '"reviewTarget":"plan",' : ''}"artifactSha256":"${artifactSha256}","contextSha256":"${contextSha256}","reviewedScope":"${scope}","score":75,"verdict":"保留真实原始结论","summary":"具体评分依据、首处阅读阻力及不足","coverage":{"reader":true,"logic":true,"style":true,"proofreading":true,"requirements":true},"issues":[{"id":"I1","severity":"P1","quote":"当前实际连续引文","reason":"实质问题及后果","suggestion":"可行改善"}],"advisories":[],"proofreading":{"completed":true,"scope":"${scope}","standardTerms":[],"unresolved":0}}。此处75只是格式示例，必须自主真实评分；没有问题不凑issues。full/current_body均指完整本轮body，不冒称通读未送审的整书；first_half/second_half仅当实际范围对应时可用。previousRoundFeedback如存在，须按当前body逐项复验；可在本轮完整评分JSON附feedbackDecisions数组，按其中实际threadId逐项给decision=rejected-with-evidence或resolved-in-current-body、具体reason及evidence:[{source:"body",quote:"本轮实际连续原句"}]。未实改的同SHA旧项只可用具体反证rejected-with-evidence；真实当前报告仍提出的P1须留给独立讨论。省略issues、新SHA或高分都不是旧问题的解决证据。没有足够当前证据就不提交处置，未解决的继续列为实质问题，不因新SHA而省略；旧引文只定位历史，不冒充当前证据。未核引文不能作为改稿授权，须从当前正文重新找位置并裁决；不能凭旧引文猜位置。SHA照抄给定值。`;
}
function scoreRepairContract(context) {
  const scope = ['first_half', 'second_half'].includes(context.reviewScope)
    ? context.reviewScope
    : 'current_body';
  return `只返回一个完整JSON对象，schema固定为"shengjiang.editor-report.v2"，artifactSha256="${context.artifactSha256}"，contextSha256="${context.contextSha256}"，reviewedScope="${scope}"。本范围指本次完整body，不冒称未送审整书。score必须是0到100的有限JSON数字：已有有效真实分数保持原值；只有缺失、类型错误或越界等确实无效时，才依据本次实际阅读补给真实分数，不能由旧pass、模板或门槛推成100。保留真实verdict、summary、issues和advisories；issues/advisories均为数组，无对应项才为空，不删除或降级已有实质问题。coverage包含reader、logic、style、proofreading、requirements五个布尔字段，如实表示实际完成的审读；proofreading包含completed布尔值、scope="${scope}"、standardTerms数组、非负整数unresolved。未经实际完成的审读或校对，不能为了模板填写true、清零unresolved或声称完成；无法真实补齐则保留未完成。仅修无效/缺失字段及确受影响的关联字段。原回复无法解析时根据冻结来源恢复完整结构，不凭片段臆造原分数或阅读完成情况。`;
}
async function requestScore({
  seat,
  model,
  save,
  context,
  prompt = '',
  parse = parseScoredEditorReport,
  signal,
  onCheckpoint,
  onInvalidReport,
  loadSavedResponses,
  normalizeReaderSelection,
  saveReaderSelection
}) {
  context = structuredClone(context);
  const selectionMode = !!context.readerSelectionContract && context.reviewTarget !== 'plan',
    historyResponseContract =
      context.readerReviewRequired && context.reviewTarget !== 'plan' && !selectionMode
        ? readerHistoryResponseContract({
            artifactSha256: context.artifactSha256,
            history: context.previousReaderObservations
          })
        : null;
  if (
    selectionMode &&
    (typeof normalizeReaderSelection !== 'function' ||
      typeof saveReaderSelection !== 'function' ||
      typeof loadSavedResponses !== 'function')
  )
    fail(
      'WRITING_READER_SOURCE_BINDING',
      '新读者选择缺少实际raw回执、软件解析和保存接口，未调用模型。'
    );
  const cached = selectionMode ? await loadSavedResponses(seat) : [];
  if (!Array.isArray(cached) || cached.length > 2)
    fail('WRITING_READER_SOURCE_BINDING', '同版原始评分回执超出有界协议次数。');
  let repair,
    responsesReceived = 0;
  const savedReportArtifactIds = [],
    invalidResponses = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    check(signal);
    let raw,
      validationError,
      artifact = cached[attempt];
    if (artifact) raw = artifact.content;
    else {
      const historyGuidance = context.previousReaderObservations?.observations?.length
        ? '\n' + readerHistoryDecisionGuidance
        : '';
      const readerInstruction =
        context.readerReviewRequired && context.reviewTarget !== 'plan'
          ? '\n' +
            (selectionMode
              ? require('./writing-reader-selection-runtime.cjs').instruction(
                  context.readerSelectionContract
                )
              : readerReviewInstruction({
                  artifactSha256: context.artifactSha256,
                  history: context.previousReaderObservations
                })) +
            historyGuidance
          : '';
      // A correction is not a fresh score request. Keep the frozen source contract,
      // but do not repeat the initial instruction to reassess all scores/judgments.
      const modelPrompt =
        selectionMode && repair
          ? '本次是已保存报告的唯一一次同源协议补正，不是新一轮全文重审。以 context.protocolRepair.previousResponse 的原始JSON为基础，核对同一 context.body、冻结要求及来源目录；只处理下列实际诊断，不改正文。完整返回JSON是交付格式，不代表整份重新评分。\n' +
            scoreRepairContract(context) +
            readerInstruction +
            '\n' +
            repair.instruction +
            '\n实际诊断：' +
            JSON.stringify(repair.diagnostic || { reason: repair.reason }) +
            '\n诊断可定位的无效或缺失字段：' +
            JSON.stringify(repair.repairFieldPaths) +
            '；外层JSON解析错误可能无法给出字段路径，仍须核对上方完整结构，不把空路径当成已有效。'
          : prompt +
            scorePrompt({
              artifactSha256: context.artifactSha256,
              contextSha256: context.contextSha256,
              reviewScope: context.reviewScope || 'full',
              plan: context.reviewTarget === 'plan',
              editorCount: context.editorCount
            }) +
            readerInstruction;
      try {
        raw = await model(
          seat,
          modelPrompt,
          {
            ...structuredClone(context),
            scoreReportRequested: true,
            ...(historyResponseContract
              ? { readerHistoryResponseContract: structuredClone(historyResponseContract) }
              : {}),
            ...(repair ? { protocolRepair: repair, scoringProtocolRepair: repair } : {})
          },
          signal
        );
      } catch (e) {
        if (
          (e.code === 'LONGFORM_REVIEW_READER_SOURCE' ||
            (selectionMode && e.code === 'WRITING_READER_REVIEW')) &&
          e.localReaderSynthesisValidation === true &&
          typeof e.actualScoreResponse === 'string'
        ) {
          raw = e.actualScoreResponse;
          validationError = e;
        } else {
          recordScoreFailure(e, {
            seat,
            context,
            attempt,
            responsesReceived,
            savedReportArtifactIds,
            signal
          });
          throw e;
        }
      }
      check(signal);
      artifact = await save(raw, seat, attempt);
    }
    responsesReceived++;
    savedReportArtifactIds.push(artifact.id);
    await onCheckpoint?.({
      seat: seat.seat,
      reportArtifactId: artifact.id,
      status: 'response_saved'
    });
    let protocolValidated = false;
    try {
      check(signal);
      if (validationError) throw validationError;
      let candidate, resolution;
      try {
        candidate =
          typeof raw === 'string'
            ? JSON.parse(
                raw
                  .trim()
                  .replace(/^```(?:json)?\s*/i, '')
                  .replace(/\s*```$/, '')
              )
            : structuredClone(raw);
      } catch {
        fail('INVALID_REVIEW', '评分报告不是完整JSON，原响应保留。');
      }
      if (selectionMode) {
        const normalized = await normalizeReaderSelection(candidate);
        candidate = normalized.report;
        resolution = normalized.resolution;
      }
      const report = await parse(selectionMode ? candidate : raw, {
        artifactSha256: context.artifactSha256,
        contextSha256: context.contextSha256,
        body: context.body,
        reviewScope: context.reviewScope || 'full'
      });
      if (context.reviewTarget === 'plan' && candidate.reviewTarget !== 'plan')
        fail('INVALID_REVIEW', '方案评分缺少reviewTarget plan。');
      if (context.reviewTarget !== 'plan' && candidate.reviewTarget === 'plan')
        fail('INVALID_REVIEW', '当前送审的是正文，不能用自报方案审读作为正文评分。');
      const readerReview = validateReaderReview(candidate, {
        body: context.body,
        artifactSha256: context.artifactSha256,
        required: context.readerReviewRequired === true && context.reviewTarget !== 'plan',
        history: context.previousReaderObservations,
        sourceSelection: selectionMode,
        sourceSelectionTemplateVersion: selectionMode
          ? (context.readerSelectionContract.templateVersion ?? 1)
          : 1
      });
      protocolValidated = true;
      const parsedArtifact = selectionMode
        ? await saveReaderSelection({
            rawArtifact: artifact,
            report: candidate,
            resolution,
            context,
            seat
          })
        : artifact;
      const bound = {
        ...report,
        ...(readerReview.reported ? { readerReview } : {}),
        seat: seat.seat,
        role: seat.role,
        providerId: seat.providerId,
        model: seat.model,
        artifactId: parsedArtifact.id,
        ...(selectionMode
          ? {
              rawResponseArtifactId: artifact.id,
              readerResolutionArtifactId: parsedArtifact.readerResolutionArtifactId
            }
          : {}),
        ...(Array.isArray(candidate?.feedbackDecisions)
          ? { feedbackDecisions: structuredClone(candidate.feedbackDecisions) }
          : {})
      };
      await onCheckpoint?.({
        seat: seat.seat,
        reportArtifactId: parsedArtifact.id,
        score: report.score,
        reportedScope: report.reportedScope,
        status: 'scored'
      });
      return bound;
    } catch (e) {
      if (
        selectionMode &&
        (protocolValidated ||
          e.code === 'WRITING_READER_SOURCE_BINDING' ||
          e.code === 'REVIEW_TRUNCATED' ||
          !(
            e instanceof SyntaxError ||
            /^(?:INVALID_REVIEW|SCORING_REQUIRED|REVIEW_|PROOFREADING_|WRITING_READER_REVIEW|WRITING_CRAFT_)/.test(
              e.code || ''
            )
          ))
      )
        throw e;
      if (selectionMode && e.code === 'WRITING_READER_REVIEW')
        require('./writing-reader-source-catalog.cjs').appendReaderSourceStructureDiagnostics(
          e,
          raw,
          context.readerSourceCatalog,
          { sourceSelectionTemplateVersion: context.readerSelectionContract.templateVersion ?? 1 }
        );
      await onInvalidReport?.({ artifact, error: e, seat, attempt });
      if (signal?.aborted) throw e;
      if (selectionMode) invalidResponses.push({ artifact, code: e.code || 'INVALID_REVIEW' });
      if (attempt) {
        if (selectionMode) {
          const exhausted = exhaustedReaderProtocol(context, seat, invalidResponses);
          if (exhausted) e.readerProtocolRecovery = exhausted;
        }
        throw e;
      }
      repair = {
        attempt: 1,
        ...(historyResponseContract
          ? { historyResponseContract: structuredClone(historyResponseContract) }
          : {}),
        ...(historyResponseContract || selectionMode
          ? {
              sourceBinding: {
                artifactSha256: context.artifactSha256,
                contextSha256: context.contextSha256,
                ...(selectionMode
                  ? {
                      readerCatalogArtifactId: context.readerCatalogArtifactId,
                      readerCatalogArtifactSha256: context.readerCatalogArtifactSha256,
                      templateVersion: context.readerSelectionContract.templateVersion ?? 1
                    }
                  : {})
              }
            }
          : {}),
        reason: String(e.message).slice(0, 1800),
        previousResponse: raw,
        ...((e.code === 'WRITING_READER_REVIEW' &&
          e.details?.schema === 'shengjiang.reader-review-diagnostic.v1') ||
        (e.code === 'LONGFORM_REVIEW_READER_SOURCE' &&
          e.localReaderSynthesisValidation === true &&
          e.details)
          ? { diagnostic: structuredClone(e.details) }
          : {}),
        instruction: selectionMode
          ? '上份实际raw已保存，仅允许本次同源协议纠正。diagnostic须原样核对，path指本轮实际raw字段，normalizedPath仅供软件内部定位；allowedReferences是本报告当前有效id/kind/severity/quote范围，不是推荐匹配。ISSUE_ID_MISSING/INVALID/UNKNOWN/DUPLICATE/FORBIDDEN先核对同一证据和问题，只有确有对应项时才纠正issueId，不得硬选。若确仅为编号错误，保留原decision/reason/impact与已有实质问题。ISSUE_REFERENCE_CATEGORY_MISMATCH不能只改ID或按严重度机械搬动问题：先核实该引用确是同一问题，再由你依据当前证据独立核对decision、issues/advisories归属和severity是否自洽；若无真正对应项，不编造关联。实质问题必须保留在issues/P0或P1；纯审美取舍才可列advisories/P2或P3。不得为了通过把实质问题降级、删掉或改成none/keep；不能由软件替你改变判断，不改正文。按当前readerSourceCatalog选择有效quoteId/relatedQuoteIds/observationRef，完整覆盖同一旧观察。判断、issueId及旧实质问题仍须有当前证据，不为凑通过改成keep；ISSUE_QUOTE_MISMATCH须核实同一问题，再选择覆盖实际anchor的目录片段，不拼接或回抄引文，不改正文。'
          : '上份评分协议无效。真实重读同一完整body，只修报告协议并给自己的真实score，不给旧pass补100，不改变正文、不伪造分数或阅读范围。historyResponseContract如存在，必须在readerReview.historyResponses内对完整expectedObservationIds逐项给真实回应，恰好expectedCount条；已有回应不得省略、替换编号或默认改为已解决。diagnostic如存在，按其中路径逐项纠正；ISSUE_QUOTE_MISMATCH须核实是否同一跨章问题，若是则保留该检查当前主quote，在其relatedQuotes内加入diagnostic.issueQuote对应的当前真实anchor并保留已有问题；若无关则纠正问题引用，不硬塞引句或改成keep。不改正文、不凭语义自动宣称关联成立。引文只可复制当前正文中的连续原串，不得自行补开头或结尾引号、改标点或拼接。'
      };
      const repairDiagnostics = [
        repair.diagnostic,
        ...(repair.diagnostic?.diagnostics || []),
        ...(repair.diagnostic?.violations || [])
      ].filter(Boolean);
      if (repairDiagnostics.some((d) => d.reason === 'ISSUE_REFERENCE_CATEGORY_MISMATCH'))
        repair.instruction =
          '逐条复核 diagnostics 中分类冲突的 decision 和 issueId，以及所引用问题的实际分类和严重度。只纠正确实错误的字段。判断仍是建议还是已经构成实质问题，须由你核对当前正文后决定。保留有据的分数和问题，不可仅为满足编号而升降严重度。' +
          repair.instruction;
      if (selectionMode || repairDiagnostics.length)
        repair.repairFieldPaths = [
          ...new Set(
            repairDiagnostics
              .flatMap((d) => d.repairFieldPaths || [d.path])
              .filter((p) => typeof p === 'string')
          )
        ];
      if (repairDiagnostics.some((d) => d.reason === 'ISSUE_QUOTE_NOT_IN_CURRENT_BODY'))
        repair.instruction =
          'ISSUE_QUOTE_NOT_IN_CURRENT_BODY 表示 diagnostic.path/issueQuotePath 指定的问题引句本身无效，只改来源编号不能修复。先由你重核同一当前body，仅纠正该 issues/advisories.quote 的连续引文：逐字保留实际标点与换行，或选择确能证明同一原问题的当前连续短引文；不得自动补换行、去空白放过、拼接原句或编造证据。保留已有问题编号、实质判断、severity、reason、suggestion及有效score，只修无效引文与确受影响的来源关联，不删问题、不降级、不改正文。ISSUE_QUOTE_MISMATCH 则表示问题引句有效而检查来源未覆盖，只核对对应问题及原文选择，不能把有效anchor当成无效字段重写。按每条 diagnostic.violations 的 reason/path/repairFieldPaths 区分处理；selection 输入只输出 quoteId/relatedQuoteIds，normalizedPath 是内部路径，不回抄 quote/relatedQuotes。\n' +
          repair.instruction;
      if (selectionMode)
        repair.instruction =
          (context.readerSelectionContract.templateVersion === 3
            ? '先完整检查 diagnostic.diagnostics 数组的全部项目，不只修首个 reason/path 或 issueId；列表有 diagnosticsLimit 上限，diagnosticsTruncated=true 时按本轮冻结模板复核整个 readerReview.selection。firstResistance、三轴checks及每条historyResponses的reason必填，须由你依据同一完整正文真实说明判断、依据和阅读影响。impact可省略或为空，不列为待补文字，不从reason复制；只有已提供但类型错误、超长或含空字符的impact才须纠正。逐项按精确path修真正无效的reason、可选impact、数组、层级和来源ID。保留已有有效score、decision、reason、impact、issueId、issues/advisories与来源选择，不抬分、不改成none/keep、不删问题或降级；必要语义判断仍由你作出。重核暴露的实质问题必须保留并报告，不能伪称已修复。输出同一完整评分JSON，historyResponses只能在readerReview.selection内，不改正文。\n'
            : '先完整检查 diagnostic.diagnostics 数组的全部项目，不只修首个 reason/path 或 issueId；该列表有 diagnosticsLimit 上限，diagnosticsTruncated=true 时还须按本轮冻结模板复核整个 readerReview.selection。逐项按精确path补齐或重写缺失、空白、类型错误、超长的真实 reason/impact（包括firstResistance、voice/momentum/payoff三轴、每条historyResponses），并纠正数组、层级和来源ID。缺失阅读判断文字必须由你重新阅读同一完整正文后独立产生，软件不会从reason复制impact、自动填空或改变原文。保留已有有效score、decision、reason、impact、issueId、issues/advisories与来源选择，不为过门抬分、改成none/keep、删除问题或降级；只修真正无效/缺失的字段及确受该诊断影响的关联字段，必要语义判断仍由你作出。如果重核暴露真实实质问题，必须明确保留并报告，不能为保持格式掩盖，也不能声称问题已修复。输出同一完整评分JSON，historyResponses只能在readerReview.selection内，不改正文。\n') +
          repair.instruction;
    }
  }
}

function frozenCopy(value) {
  const result = structuredClone(value);
  const freeze = (v) => {
    if (v && typeof v === 'object') {
      for (const child of Object.values(v)) freeze(child);
      Object.freeze(v);
    }
    return v;
  };
  return freeze(result);
}
async function adjudicateScoreFeedback({ quality, body, metrics, ask }) {
  if (!quality.scoreGatePassed || !quality.pendingSubstantiveFeedback?.length)
    return { decisions: [], artifactId: null };
  if (sha256(body) !== quality.artifactSha256)
    fail('WRITING_FEEDBACK_DECISION', '讨论材料不是本轮实际版本。');
  const threads = frozenCopy(quality.pendingSubstantiveFeedback),
    currentMetrics = frozenCopy(metrics === undefined ? {} : metrics);
  validateFeedbackDecisions({ threads, decisions: [], body, metrics: currentMetrics });
  const allowedThreadIds = frozenCopy(threads.map((t) => t.threadId)),
    scope = frozenCopy({
      schema: 'shengjiang.feedback-decision-scope.v1',
      authority: 'software_runtime',
      allowedThreadIds,
      artifactSha256: quality.artifactSha256,
      contextSha256: quality.contextSha256 || null,
      subsetAllowed: true,
      instruction:
        '本轮仅pendingFeedback及allowedThreadIds可作裁决目标；逐字复制ID。previousRoundFeedback和报告中已inline处理的意见仅作只读历史，不授权重新裁决。无证据项可留空交实际修稿。'
    });
  const history = quality.feedbackHistoryContext
    ? frozenCopy({ ...quality.feedbackHistoryContext, historyOnly: true, decisionTarget: false })
    : null;
  const prompt =
    '当前数值票门已过，但仍有必须处理的实质意见。逐项真实核读pendingFeedback与本轮body、runtimeMetrics。feedbackDecisionScope.allowedThreadIds是软件给定的唯一可裁集合，只可逐字复制其中ID并提交其子集。previousRoundFeedback及报告中已经inline处置的项只是只读历史，不得重复回决，也不得自造或扩大目标；{"decisions":[]}合法，表示这些问题需后续实际修改。仅当当前文本已经解决，或该意见有具体当前证据证明不成立时，才裁决；真实存在、证据不足或必须修改的项不要伪称解决。可选意见不用为清零而改。只输出JSON {"decisions":[{"threadId":"从allowedThreadIds逐字复制","decision":"rejected-with-evidence 或 resolved-in-current-body 二选一","reason":"具体理由及所举证据如何支持","evidence":[{"source":"body","quote":"本轮连续真实句段"}]}]}。程序统计证据也可用 {"source":"metrics","key":"runtimeMetrics已有平坦键","value":"必须使用与程序指标完全同类型同值的实际值"}，数值用JSON数值，不加引号。不准自造统计、不用分数代替证据、不宣称作者批准。此步只讨论，不输出改稿；需改的下一步会实际改稿并复审。';
  let repair;
  for (let attempt = 0; attempt < 2; attempt++) {
    const artifact = await ask(prompt, {
      body,
      runtimeMetrics: currentMetrics,
      pendingFeedback: threads,
      feedbackDecisionScope: scope,
      previousRoundFeedback: history,
      ...(repair ? { protocolRepair: repair } : {})
    });
    try {
      let value = artifact.content;
      if (typeof value === 'string')
        value = JSON.parse(
          value
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, '')
        );
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).some((k) => k !== 'decisions') ||
        !Array.isArray(value.decisions)
      )
        fail('WRITING_FEEDBACK_DECISION', '讨论必须只含decisions数组。');
      const checked = validateFeedbackDecisions({
        threads,
        decisions: value.decisions,
        body,
        metrics: currentMetrics
      });
      return {
        decisions: checked.dispositions.map(({ threadId, decision, reason, evidence }) => ({
          threadId,
          decision,
          reason,
          evidence
        })),
        artifactId: artifact.id
      };
    } catch (e) {
      if (attempt) throw e;
      const p = e.feedbackDecisionProtocol,
        diagnostic =
          p?.schema === 'shengjiang.feedback-decision-protocol.v1' &&
          p.reason === 'THREAD_SCOPE_MISMATCH'
            ? { ...p, allowedThreadIds: [...allowedThreadIds] }
            : null;
      repair = frozenCopy({
        reason: String(e.message).slice(0, 1200),
        previousResponse: artifact.content,
        allowedThreadIds,
        ...(diagnostic ? { diagnostic } : {}),
        instruction:
          '仅允许这一次真实讨论协议纠正。按当前allowedThreadIds逐字复制ID，整批纠正diagnostic中的全部unknown/duplicate/invalid；不对只读历史或已inline处置项重新裁决，不自动丢弃实质问题。无证据项留空，不编造引文或修复。'
      });
    }
  }
}
module.exports = {
  POLICY,
  scoredQuality,
  scorePrompt,
  requestScore,
  adjudicateScoreFeedback,
  check,
  readerProtocolRecoveryInfo
};
