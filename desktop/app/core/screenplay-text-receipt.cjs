'use strict';
const S = require('./screenplay-schema.cjs');

const UNCERTAIN = 'screenplay_auto_text_uncertain';
const EXPLICIT_REJECTION =
  /^(?:PROVIDER_HTTP_(?:400|401|403|404|405|413|422|429)|PROVIDER_CONTEXT_LIMIT|MODEL_OUTPUT_TRUNCATED)$/;

function uncertain() {
  S.fail(
    UNCERTAIN,
    '文字请求已发起但未取得完整回执。请核对全局服务用量，再在剧本工作台处理此阶段。'
  );
}

async function generate(service, run, args) {
  if (!run.requiresTextReceipt) return service.assistant.generateCanvasText(args);
  if (run.textReceiptPending) uncertain();
  run.textReceiptPending = true;
  service._write(run);
  // Saving the actual reply alongside the cleared flag makes a subsequent
  // restart eligible to reuse that reply instead of submitting again.
  const capture = (answer) => {
    run.textReceiptPending = false;
    try {
      args.captureCompleteResponse(answer);
    } catch (error) {
      run.textReceiptPending = true;
      throw error;
    }
  };
  try {
    const answer = await service.assistant.generateCanvasText({
      ...args,
      captureCompleteResponse: capture
    });
    if (run.textReceiptPending) capture(answer.text);
    return answer;
  } catch (error) {
    if (run.textReceiptPending && EXPLICIT_REJECTION.test(error.code || '')) {
      run.textReceiptPending = false;
      service._write(run);
    }
    if (run.textReceiptPending) uncertain();
    throw error;
  }
}

module.exports = { generate, uncertain, UNCERTAIN };
