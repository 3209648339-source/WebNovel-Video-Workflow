'use strict';

// Only a confirmed length boundary permits automatic subdivision. Network
// uncertainty and author cancellation must retain their existing recovery path.
async function requestShortDraft({
  request,
  prompt,
  context,
  parse,
  splitRequired,
  markSplit,
  part
}) {
  if (!splitRequired) {
    try {
      return parse(await request('draft', prompt, context, 16000));
    } catch (error) {
      if (!['MODEL_OUTPUT_TRUNCATED', 'PROVIDER_OUTPUT_LIMIT'].includes(error.code)) throw error;
      await markSplit();
    }
  }
  const halfTarget = context.sectionBudget
    ? `约${Math.round(context.sectionBudget.aim / 2)}字`
    : '约550—700字';
  const first = await part(1, { ...context, segment: 1, segmentCount: 2 }, async () =>
    parse(
      await request(
        'draft',
        prompt +
          ` 本节分两次完成，本次只写前半节，${halfTarget}，推进本节前半段行动，停在完整自然段；后半节会接续，不提前写完本节结局，也不要预告。`,
        { ...context, segment: 1, segmentCount: 2 },
        8000
      )
    )
  );
  const secondContext = { ...context, segment: 2, segmentCount: 2, currentSectionFirstHalf: first };
  const second = await part(2, secondContext, async () =>
    parse(
      await request(
        'draft',
        prompt +
          ` 本次只续写本节后半节，${halfTarget}。完整前半节已在currentSectionFirstHalf给出，从末尾接着写，不复述前半节。完成本节剩余行动、后果与提纲要求，停在完整自然段。`,
        secondContext,
        8000
      )
    )
  );
  return parse(first + '\n\n' + second);
}

module.exports = { requestShortDraft };
