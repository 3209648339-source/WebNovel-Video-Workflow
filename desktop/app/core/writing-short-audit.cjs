'use strict';

const LENGTH_CODES = new Set(['MODEL_OUTPUT_TRUNCATED', 'PROVIDER_OUTPUT_LIMIT']);
const BODY_SCOPE =
  '本步的审读或修订对象仅为 body 中第1节至末节的正文。writingBrief 描述整份交付物；书名、独立导语、简介、分隔线和“全文完”由后续包装交付，本步未提供，缺少它们不能列为正文问题，也不能补进第1节或末节。方案 premise 不是待审导语。正文自身的开场是否讲清行动、前后事实是否矛盾、结尾是否兑现仍须据正文核实。如果一条意见同时说到包装和正文，只保留能从具体节内文字独立证明的问题。';
const COMPACT =
  '本次只做一次完整稿核对，结论直接、简短。不要复述故事，不要逐句展示推演。仍须阅读全文、核实各节因果与人物状态，不能降低判断标准。仅输出JSON对象：passed布尔值、issues字符串数组。最多20个实质问题，每条写清位置与原因，尽量不超过160字；没有实质问题时issues为空数组。';

async function requestShortAudit({ request, step = 'review', prompt, context, reduced = false }) {
  prompt = prompt + '\n' + BODY_SCOPE;
  if (reduced)
    return request(step, prompt + '\n' + COMPACT, context, 16000, {
      workflowReasoningLevel: 'low'
    });
  try {
    return await request(step, prompt, context, 16000);
  } catch (error) {
    if (!LENGTH_CODES.has(error.code)) throw error;
    // Exactly one bounded retry, with the identical complete manuscript. The
    // bridge applies low thinking only to providers with a verified contract.
    return request(step, prompt + '\n' + COMPACT, context, 16000, {
      workflowReasoningLevel: 'low'
    });
  }
}

function reviewFailureMessage(error) {
  if (LENGTH_CODES.has(error.code))
    return '模型在终审时用尽输出额度，未给出可用结论。完整正文已保留，可仅重新终审。';
  if (error.code === 'WRITING_SHORT_RESPONSE')
    return '终审回复缺少可读取的结论，完整正文已保留，可仅重新终审。';
  if (error.category === 'context')
    return '完整正文超出本次终审的模型上下文；原文已保留，请检查模型容量后仅重新终审。';
  return '模型连接中断或返回错误，未完成终审；完整正文已保留，可仅重新终审。';
}

module.exports = { requestShortAudit, reviewFailureMessage, LENGTH_CODES, BODY_SCOPE };
