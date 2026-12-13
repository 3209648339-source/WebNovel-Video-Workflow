'use strict';
// This registry describes provenance and routing. It does not validate prose,
// infer a market from story characters, or activate research candidates.
const profiles = Object.freeze(
  Object.fromEntries(
    ['CN', 'ID', 'US', 'JP'].map((id) => [id, require('./writing-market-profiles/' + id + '.json')])
  )
);
const copy = (value) => JSON.parse(JSON.stringify(value));
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
function codeFor(value) {
  if (typeof value !== 'string' || !value.trim())
    fail('WRITING_MARKET_REQUIRED', '请明确目标市场；不从正文、人物国籍或故事地点推断。');
  const exact = value.trim();
  const id = Object.keys(profiles).find((id) => id === exact || profiles[id].label === exact);
  if (!id) fail('WRITING_MARKET_NOT_READY', '没有这个市场的独立配置，不能回退到中国或印尼。');
  return id;
}
function getMarketProfile(value, { purpose = 'production' } = {}) {
  if (!['production', 'research'].includes(purpose))
    fail('WRITING_MARKET_PURPOSE', '市场配置用途无效。');
  const profile = profiles[codeFor(value)];
  if (purpose === 'production' && !profile.productionAllowed)
    fail('WRITING_MARKET_NOT_READY', profile.label + '目前只有候选研究资料，未启用生产写作。');
  return copy(profile);
}
function listMarketProfiles() {
  return Object.keys(profiles).map((id) => getMarketProfile(id, { purpose: 'research' }));
}
function resolveMarketContext(input = {}, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    fail('WRITING_MARKET_INPUT', '市场设置必须是对象。');
  const requested = input.targetMarket !== undefined ? input.targetMarket : input.market;
  const profile = getMarketProfile(requested, options);
  if (input.market !== undefined && codeFor(input.market) !== profile.id)
    fail('WRITING_MARKET_CONFLICT', '目标市场字段冲突。');
  for (const key of ['bodyLanguage', 'textLanguage'])
    if (input[key] !== undefined && input[key] !== profile.bodyLanguage)
      fail('WRITING_MARKET_CONFLICT', '目标市场与正文语言配置冲突。');
  if (input.countUnit !== undefined && input.countUnit !== profile.countUnit)
    fail('WRITING_MARKET_CONFLICT', '计量单位与本市场配置冲突。');
  const context = {
    targetMarket: profile.id,
    market: profile.label,
    bodyLanguage: profile.bodyLanguage,
    textLanguage: profile.bodyLanguage,
    countUnit: profile.countUnit,
    marketProfileVersion: profile.version,
    productionAllowed: profile.productionAllowed
  };
  // These dimensions remain project facts. They never choose another profile.
  for (const key of [
    'storySetting',
    'characterNationalities',
    'originalLanguage',
    'translationStatus',
    'platform',
    'genre'
  ])
    if (input[key] !== undefined) {
      const v = input[key];
      if (key === 'characterNationalities') {
        if (
          !Array.isArray(v) ||
          v.length > 100 ||
          v.some((x) => typeof x !== 'string' || x.length > 200)
        )
          fail('WRITING_MARKET_INPUT', '人物国籍须为独立字符串列表。');
      } else if (typeof v !== 'string' || v.length > 2000)
        fail('WRITING_MARKET_INPUT', '故事背景与来源字段须为有界文本。');
      context[key] = copy(v);
    }
  return context;
}
module.exports = { getMarketProfile, listMarketProfiles, resolveMarketContext };
