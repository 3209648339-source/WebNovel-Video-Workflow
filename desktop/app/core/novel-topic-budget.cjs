'use strict';

const { estimateTokens, resolveBudget } = require('./context-budget.cjs');

function planTopicBatches(provider, input, evidence) {
  const limit = input.mode === 'short' ? 4 : 3;
  const fits = (count, items) => {
    const budget = resolveBudget(provider, {
      maxOutputTokens: count * (input.mode === 'short' ? 4096 : 5462)
    });
    // Covers the bridge instructions and JSON/message framing, with room for
    // prior candidate titles. Source fields themselves are never sliced here.
    return (
      estimateTokens({ input: { ...input, count }, evidence: { ...evidence, items } }) + 6000 <=
      budget.inputLimitTokens
    );
  };
  const batches = [];
  for (let remaining = input.count; remaining > 0; remaining -= limit)
    batches.push({ count: Math.min(limit, remaining), evidence });
  if (batches.every((batch) => fits(batch.count, evidence.items))) return batches;
  // Distribute complete evidence records across candidate calls. The complete
  // corpus remains in the run, and each candidate can cite only its own slice.
  const groups = Array.from({ length: input.count }, () => []);
  const weights = groups.map(() => 0);
  for (const item of [...evidence.items].sort((a, b) => estimateTokens(b) - estimateTokens(a))) {
    const at = weights.indexOf(Math.min(...weights));
    groups[at].push(item);
    weights[at] += estimateTokens(item);
  }
  if (groups.some((items) => !fits(1, items)))
    throw Object.assign(
      new Error(
        '本轮榜单材料仍超过所选模型能处理的范围，尚未调用生成。请减少来源，或在模型设置中核对服务商提供的上下文容量后重试。'
      ),
      { code: 'CONTEXT_NEEDS_SPLIT' }
    );
  return groups.map((items, i) => ({
    count: 1,
    evidence: {
      ...evidence,
      items,
      warnings: [
        ...(evidence.warnings || []),
        `材料按完整条目分组：第 ${i + 1}/${groups.length} 组，当前候选仅依据本组 ${items.length} 条来源；全轮共 ${evidence.items.length} 条。`
      ]
    }
  }));
}

module.exports = { planTopicBatches };
