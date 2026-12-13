'use strict';
const {
  estimateTokens,
  estimateMessages,
  resolveBudget,
  compactWritingContext
} = require('./context-budget.cjs');

// A local estimate of materials that are already known, before any project or
// provider request is created. Future plans/reviews are deliberately not claimed
// to have been measured. Provider account limits remain unverified.
function minimumWindow(inputTokens, outputTokens) {
  let window = Math.max(8192, Math.ceil((inputTokens + outputTokens) / 0.92));
  while (window - Math.max(512, Math.ceil(window * 0.08)) - outputTokens < inputTokens) window++;
  return window;
}
function writingContextPreflight({ input, skills, guide, providers } = {}) {
  if (input?.kind !== 'short') return null;
  const references = [
    { path: guide.name + '.md', content: guide.content, sha256: guide.sha256 },
    ...(skills?.references || [])
  ];
  // freezeWritingSkills stores the full immutable references separately from its
  // public file manifest. Include each actual reference once, never its hash only.
  if (!skills?.references && skills?.files?.some((f) => typeof f.content === 'string'))
    references.push(...skills.files);
  const context = { input },
    projection = compactWritingContext(context),
    messages = [
      {
        role: 'system',
        content: JSON.stringify({ context: projection.context, skill: { references } })
      },
      { role: 'user', content: '完整阅读本轮要求与参考，随后建立并审读方案。' }
    ];
  const mandatoryInputTokens = estimateMessages(messages),
    rows = (providers || []).map((p) => {
      const budget = resolveBudget(p),
        minimumContextWindowTokens = minimumWindow(
          mandatoryInputTokens,
          budget.requestedOutputTokens
        ),
        bodyEstimate = estimateTokens(
          '文'.repeat(Math.min(30000, Math.max(0, input.minWords || 0)))
        ),
        plannedBodyFloorTokens = mandatoryInputTokens + bodyEstimate;
      return {
        providerId: p.id,
        model: p.model,
        contextWindowTokens: budget.contextWindowTokens,
        capabilitySource: budget.capabilitySource,
        accountCapacityVerified: false,
        inputLimitTokens: budget.inputLimitTokens,
        requestedOutputTokens: budget.requestedOutputTokens,
        mandatoryInputTokens,
        minimumContextWindowTokens,
        mandatoryFits: mandatoryInputTokens <= budget.inputLimitTokens,
        plannedBodyFloorTokens,
        plannedBodyLikelyFits: plannedBodyFloorTokens <= budget.inputLimitTokens,
        notice:
          budget.capabilitySource === 'unknown_model_conservative_fallback'
            ? '此自定义模型窗口尚未确认，当前按65536 tokens保守预估；请按服务商实际配置上下文窗口。'
            : budget.capabilitySource === 'explicit_configuration'
              ? '采用用户配置的窗口，尚未验证此账号的实际容量。'
              : '采用已知型号保守窗口，尚未验证此账号的实际容量。'
      };
    });
  return {
    schema: 'shengjiang.writing-context-preflight.v1',
    estimateMethod: 'conservative_mixed_script_estimate_not_exact_tokenizer',
    measured: 'current_input_and_frozen_guides_only',
    futureMaterialsMeasured: false,
    finalWireBudgetRequired: true,
    providers: rows,
    warning: rows.some((r) => !r.plannedBodyLikelyFits)
      ? '预计整篇正文加现有材料已可能超出此窗口，方案、评分报告及后续材料尚未计入；请在开始前选择更大窗口或按实际能力调整模型配置。'
      : null
  };
}
function assertWritingContextPreflight(options) {
  const result = writingContextPreflight(options),
    blocked = result?.providers.filter((p) => !p.mandatoryFits) || [];
  if (blocked.length)
    throw Object.assign(
      new Error(
        '尚未调用模型：当前要求、参考和冻结写作指南已超过所选模型输入预算。' +
          blocked
            .map(
              (p) =>
                `${p.model}：当前估计窗口${p.contextWindowTokens}，现有材料至少需要约${p.minimumContextWindowTokens} tokens；${p.notice}`
            )
            .join(' ')
      ),
      { code: 'CONTEXT_PREFLIGHT_FAILED', category: 'context', contextAudit: result }
    );
  return result;
}
module.exports = { writingContextPreflight, assertWritingContextPreflight, minimumWindow };
