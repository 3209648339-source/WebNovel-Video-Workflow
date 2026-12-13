'use strict';
const { resolveMarketContext } = require('./writing-market-profiles.cjs');
const isIndonesian = (input) => input?.targetMarket === 'ID' || input?.market === '印尼';
// Application kata counter: whitespace-separated lexical units, with punctuation-only
// units excluded. This is disclosed, not represented as any platform's own counter.
const countKata = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .split(/\s+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
function resolveWritingMarket(input = {}) {
  const targetMarket =
    input.targetMarket !== undefined
      ? input.targetMarket
      : input.market === '印尼'
        ? 'ID'
        : input.market && input.market !== '中国'
          ? null
          : 'CN';
  if (!['CN', 'ID', 'US', 'JP'].includes(targetMarket))
    throw Object.assign(
      new Error('当前已接入中国与印尼写作方法；其他市场尚未启用，不能自动套用。'),
      { code: 'WRITING_MARKET_NOT_READY' }
    );
  // Legacy callers with no market remain CN. Explicit market, language and unit
  // conflicts pass through the strict registry; nationality/setting never route.
  const { market, textLanguage, countUnit } = resolveMarketContext({ ...input, targetMarket });
  return {
    targetMarket,
    market,
    textLanguage,
    countUnit,
    marketProfileVersion: targetMarket === 'ID' ? 'id-20261031.1' : 'cn-20261031.1'
  };
}
function marketInstruction(input) {
  if (!isIndonesian(input)) return '';
  const form =
    input?.kind === 'long'
      ? '本任务使用印尼独立长篇方法。长篇正文、章名以及规划与事实状态的叙述值写自然印尼语；每次仅一章候选，作者阅读采用后才推进下一章，最多三章只用于规划。视角按本书合同确定，不强制统一人称。'
      : '本任务使用印尼独立写作方法。小说正文、标题、导语写自然印尼语；';
  return (
    form +
    '中文只是软件控制界面。篇幅所有数值采用kata（空白分隔且含字母或数字的词组），不是中文字符、token或平台官方计数。目标市场、正文语言、故事地点、人物国籍分别确定。地区、年份、宗教实践和语域按本书人物确定，不能写成全国一律。不要套中文70字段面、中文句号配额、中文分号禁用或统一正向清算结尾。内部JSON字段与协议ID可保持软件协议；实际核验的来源引文保持原文，不能作为其他叙述混入中文的理由。'
  );
}
module.exports = { isIndonesian, countKata, resolveWritingMarket, marketInstruction };
