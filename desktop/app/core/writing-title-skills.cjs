'use strict';

// Built-in 爆款短篇起名 Skills (5 complementary爆款 dimensions, 14–26 chars,
// 遮壳可读, zero redlines, anti-homogenization).

const TITLE_DIMENSIONS = Object.freeze([
  {
    id: 'number_evidence',
    label: '数字铁证反差型',
    rule: '量化核心利益、金额、年份或硬核物证，瞬间制造悬殊反差（如具体金额/年限/公证物证）。'
  },
  {
    id: 'pressure_scene',
    label: '高压单场打脸型',
    rule: '锁定强围观高压单场（除夕家宴、婚宴现场、股东会、公证处、老宅门前等）与当众反转。'
  },
  {
    id: 'identity_reveal',
    label: '身份亮牌反转型',
    rule: '先压后扬，一眼亮出主角压箱底真本事、隐藏资格或关键信息差。'
  },
  {
    id: 'plain_emotion',
    label: '下沉大白话直给型',
    rule: '全篇通俗大白话、零生僻词，手机端一秒看懂痛点、委屈与爽感反击。'
  },
  {
    id: 'positive_theme',
    label: '清醒立意正能量型',
    rule: '立意清醒、价值鲜明、契合平台推荐与广电合规导向，不低俗不戾气。'
  }
]);

function buildTitleSkillsInstruction({ spiritualKernel = '', categories = [], tags = [] } = {}) {
  const dimLines = TITLE_DIMENSIONS.map((d, idx) => `${idx + 1}. ${d.label}：${d.rule}`).join('\n');
  const contextParts = [
    spiritualKernel ? `精神内核「${spiritualKernel}」` : '正能量结局',
    Array.isArray(categories) && categories.length ? `分类「${categories.join('、')}」` : '',
    Array.isArray(tags) && tags.length ? `标签「${tags.slice(0, 6).join('、')}」` : ''
  ].filter(Boolean);
  return [
    '【爆款短篇起名 Skills（必须输出 5 套差异化书名）】',
    `请结合本稿${contextParts.join('、')}与实际正文，在 titleCandidates 数组里提供 5 套互补维度的正式候选书名，并把最推荐的一套填在顶层 title：`,
    dimLines,
    '起名硬门：',
    '- 长度控制在 14—26 个汉字为宜，单行无换行，严禁分号（；;）和破折号（——/--）；',
    '- 生命度与母语自然度：严禁无生命物配人类意图动词（如「逃出去的车」），读出声像活人说话；',
    '- 遮壳可读：只看书名即可一眼明白核心冲突与人物立场，不堆空洞文艺词；',
    '- 严格合规（2026 平台内容安全红线）：严禁色情暗示引流、血腥暴力、血缘/拟制亲属背德噱头、夸大父母子女代际仇恨或煽动性别/地域群体对立词，严禁与参考样文标题雷同；',
    '- 绝不虚构正文没有出现的人物、金额或事件。'
  ].join('\n');
}

function cleanSingleLine(value, limit = 80) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function normalizeTitleCandidates(rawCandidates, primaryTitle = '') {
  const seen = new Set();
  const list = [];
  const items = Array.isArray(rawCandidates) ? rawCandidates : [];
  for (let i = 0; i < items.length && list.length < 5; i++) {
    const raw = items[i];
    const text =
      typeof raw === 'string'
        ? cleanSingleLine(raw, 80)
        : cleanSingleLine(raw?.title || raw?.name || '', 80);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const dim = TITLE_DIMENSIONS[list.length] || TITLE_DIMENSIONS[0];
    const dimension =
      typeof raw === 'object' && raw && cleanSingleLine(raw.dimension || raw.type || '', 32)
        ? cleanSingleLine(raw.dimension || raw.type, 32)
        : dim.label;
    const angle =
      typeof raw === 'object' && raw && cleanSingleLine(raw.angle || raw.reason || '', 120)
        ? cleanSingleLine(raw.angle || raw.reason, 120)
        : dim.rule;
    list.push({ id: `title-${list.length + 1}`, dimension, title: text, angle });
  }
  const primary = cleanSingleLine(primaryTitle, 80);
  if (primary && !seen.has(primary)) {
    list.unshift({
      id: 'title-0',
      dimension: TITLE_DIMENSIONS[0].label,
      title: primary,
      angle: '主推标题'
    });
    if (list.length > 5) list.length = 5;
  }
  return list;
}

module.exports = {
  TITLE_DIMENSIONS,
  buildTitleSkillsInstruction,
  normalizeTitleCandidates
};
