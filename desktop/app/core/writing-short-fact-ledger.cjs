'use strict';

const FACT_BOUNDARIES =
  ' 只记正文已明确写出的状态。优先记下一节仍要使用的时间、地点、伤情或限制、人物知情、物件归属、关键数量和伏笔。用短句写明发生在哪一节。只在提纲里出现的事件不能记成已经发生。';
const CORRECTION =
  ' 上次事实账未通过格式校验。根据本次提供的同一批正文与旧事实账重新整理，只返回要求的 JSON 对象。每个字段都要有字符串数组，没有适用事实可给空数组。每组最多 12 条，每条不超过 100 字。';

async function requestShortFactLedger({ request, context, parse, prompt }) {
  const instruction = prompt + FACT_BOUNDARIES;
  let first;
  try {
    // 36 Chinese entries plus JSON can exceed 4,000 tokens. The stage reserve
    // includes formatting and reasoning; provider capability still caps the wire.
    first = await request('short_state', instruction, context, 8000);
  } catch (error) {
    if (!['MODEL_OUTPUT_TRUNCATED', 'PROVIDER_OUTPUT_LIMIT'].includes(error.code)) throw error;
    // A known length stop is safe to decompose, unlike an uncertain network
    // outcome. Every subcall receives the identical complete frozen source.
    const ledger = { facts: [], characters: [], foreshadows: [] };
    for (const field of Object.keys(ledger)) {
      const raw = await request(
        'short_state',
        instruction +
          ` 本轮只提取 ${field} 字段，另外两个字段输出空数组。最多 12 条简短记录，不复述正文，不返回解释。`,
        context,
        4000
      );
      const value = parse(raw);
      ledger[field] = value[field];
    }
    return parse(JSON.stringify(ledger));
  }
  let invalidMessage = '';
  try {
    return parse(first);
  } catch (error) {
    if (error.code !== 'WRITING_SHORT_RESPONSE') throw error;
    invalidMessage = error.message;
  }

  const corrected = await request(
    'short_state',
    instruction +
      CORRECTION +
      '\n必须修正：' +
      invalidMessage +
      '\n返回三个顶层数组 facts、characters、foreshadows，每个最多12个字符串、每个字符串最多100字。',
    context,
    8000
  );
  try {
    return parse(corrected);
  } catch (error) {
    if (error.code !== 'WRITING_SHORT_RESPONSE') throw error;
    throw Object.assign(new Error('事实账按原正文纠正一次后仍未通过格式校验。', { cause: error }), {
      code: error.code
    });
  }
}

module.exports = { requestShortFactLedger };
