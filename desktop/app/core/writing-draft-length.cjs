'use strict';
const { createHash } = require('node:crypto');
const bodyHash = (body) => createHash('sha256').update(body).digest('hex');
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

// Orchestrates caller-owned saved candidates. It never calls a model, writes a
// run, or grants access to other chapters; source/commit authority stays outside.
async function fitDraftLength({
  initial,
  hardLow,
  hardHigh,
  count,
  ask,
  onCandidate,
  assertSource,
  previousHashes = [],
  signal,
  maxRepairRounds = 2,
  onBudgetExhausted
} = {}) {
  if (
    !Number.isSafeInteger(hardLow) ||
    !Number.isSafeInteger(hardHigh) ||
    hardLow < 1 ||
    hardHigh < hardLow
  )
    fail(
      'WRITING_LENGTH_BUDGET',
      '当前章没有有效的正整数篇幅区间，未请求模型；请先核对整篇预算与可返修范围。'
    );
  if (
    typeof count !== 'function' ||
    typeof onCandidate !== 'function' ||
    typeof assertSource !== 'function'
  )
    throw new TypeError('篇幅修稿需要程序计数、候选保存和来源校验回调。');
  if (
    !Array.isArray(previousHashes) ||
    previousHashes.some((h) => typeof h !== 'string' || !/^[a-f\d]{64}$/i.test(h))
  )
    throw new TypeError('历史正文SHA列表无效。');
  if (!Number.isSafeInteger(maxRepairRounds) || maxRepairRounds < 0)
    throw new TypeError('篇幅修稿额度必须为非负整数。');
  const history = [...new Set(previousHashes.map((h) => h.toLowerCase()))],
    seen = new Set(history);
  const assertActive = () => {
    if (signal?.aborted) fail('WRITING_CANCELLED', '已停止本次篇幅修稿，候选保留。');
  };
  const ready = async () => {
    assertActive();
    await assertSource();
    assertActive();
  };
  const guarded = async (callback) => {
    await ready();
    assertActive();
    let result,
      error,
      failed = false,
      afterError,
      afterFailed = false;
    try {
      result = await callback();
    } catch (e) {
      error = e;
      failed = true;
    }
    try {
      await ready();
      assertActive();
    } catch (e) {
      afterError = e;
      afterFailed = true;
    }
    if (failed) {
      if (signal?.aborted && error?.code !== 'WRITING_CANCELLED') assertActive();
      throw error;
    }
    if (afterFailed) throw afterError;
    return result;
  };
  const candidate = (artifact) => {
    if (
      !artifact ||
      typeof artifact.id !== 'string' ||
      !artifact.id ||
      typeof artifact.content !== 'string'
    )
      fail('WRITING_DRAFT_PROTOCOL', '篇幅修稿未取得已保存的完整正文工件。');
    const body = artifact.content.trim(),
      characters = count(body);
    if (!Number.isSafeInteger(characters) || characters < 0)
      fail('WRITING_DRAFT_PROTOCOL', '正文的程序有效字计数无效，未继续请求模型。');
    return { artifact, body, characters, bodySha256: bodyHash(body) };
  };
  let current = candidate(initial),
    attempts = 0;
  if (!seen.has(current.bodySha256)) history.push(current.bodySha256);
  seen.add(current.bodySha256);
  const publish = () =>
    guarded(() => onCandidate({ ...current, history: history.slice(), attempt: attempts }));
  await publish();
  for (;;) {
    assertActive();
    if (current.characters >= hardLow && current.characters <= hardHigh)
      return { ...current, history: history.slice(), attempts };
    if (attempts >= maxRepairRounds) {
      await guarded(() =>
        onBudgetExhausted?.({ ...current, history: history.slice(), attempts, hardLow, hardHigh })
      );
      fail(
        'WRITING_REPAIR_BUDGET',
        '本章篇幅调整额度已用完，最新候选和实际范围保留，尚未存为合规章节；需明确增加额度后继续。'
      );
    }
    if (typeof ask !== 'function') throw new TypeError('不合规正文需要实际修稿回调。');
    attempts++;
    const artifact = await guarded(() =>
      ask({
        body: current.body,
        characters: current.characters,
        hardLow,
        hardHigh,
        attempt: attempts
      })
    );
    assertActive();
    current = candidate(artifact);
    const repeated = seen.has(current.bodySha256);
    history.push(current.bodySha256);
    seen.add(current.bodySha256);
    await publish();
    assertActive();
    if (repeated)
      fail(
        'WRITING_NO_EFFECT',
        '篇幅修稿返回相同正文或回到已见旧稿；实际响应已保留，未伪造新进展。'
      );
  }
}
module.exports = { fitDraftLength };
