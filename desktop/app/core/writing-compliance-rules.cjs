'use strict';

// Silent compliance, anti-homogenization style-fingerprint, spiritual-kernel anchoring,
// and NovelCatch Tomato short-fiction official 27 categories + 101 tags catalog.
// Directives run silently in backend prompt assembly; never exposed as preachy UI banners.

const SPIRITUAL_KERNELS = Object.freeze([
  '正能量结局',
  '公道与底线',
  '手艺与真本事',
  '血亲守护与清醒',
  '逆境翻盘成长',
  '拆穿骗局求真',
  '代际和解与担当'
]);

const TOMATO_CATEGORIES = Object.freeze([
  '男生生活',
  '婚姻家庭',
  '女生生活',
  '现实情感',
  '男生情感',
  '现言甜宠',
  '豪门总裁',
  '古风世情',
  '青春虐恋',
  '玄幻仙侠',
  '悬疑惊悚',
  '脑洞',
  '虐心婚恋',
  '宫斗宅斗',
  '男频衍生',
  '养崽文',
  '年代',
  '历史古代',
  '女频衍生',
  '都市日常',
  '科幻末世',
  '历史武侠',
  '悬疑灵异',
  '现实生活',
  '成功励志',
  '自然探险',
  '其他'
]);

const TOMATO_TAG_GROUPS = Object.freeze({
  热门强爽: Object.freeze([
    '反转',
    '打脸',
    '打脸逆袭',
    '逆袭',
    '爽文',
    '大女主',
    '女性成长',
    '励志',
    '救赎',
    '搞笑',
    '真假千金',
    '复仇',
    '现言复仇',
    '团宠',
    '万人迷',
    '热血',
    '升级流',
    '金手指',
    '系统'
  ]),
  家庭婚恋: Object.freeze([
    '家庭',
    '婚恋',
    '婆媳',
    '社会伦理',
    '先婚后爱',
    '先虐后甜',
    '破镜重圆',
    '甜宠',
    '暗恋',
    '青梅竹马',
    '姐弟恋',
    '白月光',
    '替身',
    '追妻',
    '追妻火葬场',
    '追夫',
    '追夫火葬场',
    '虐恋',
    '虐文',
    '纯爱',
    '豪门',
    '霸总',
    '病娇',
    '女配',
    '萌宝',
    '奶爸',
    '赘婿'
  ]),
  悬疑脑洞: Object.freeze([
    '民间奇闻',
    '规则怪谈',
    '悬疑',
    '推理',
    '惊悚',
    '奇妙物语',
    '重生',
    '穿越',
    '无限流',
    '求生',
    '犯罪',
    '科幻',
    '星际',
    '末日',
    '末世',
    '丧尸',
    '狼人',
    '都市异能',
    '玄学'
  ]),
  古风年代: Object.freeze([
    '古代',
    '古代言情',
    '架空',
    '历史',
    '民国',
    '武侠',
    '仙侠',
    '玄幻',
    '幻想言情',
    '基建'
  ]),
  职业身份: Object.freeze([
    '现代',
    '现代言情',
    '都市江湖',
    '黑道',
    '神医',
    '鉴宝',
    '外卖员',
    '医生',
    '职场',
    '仕途',
    '娱乐圈',
    '明星',
    '直播',
    '校园',
    '校霸',
    '特种兵'
  ]),
  衍生同人: Object.freeze([
    '同人',
    '游戏动漫',
    '影视',
    '红楼衍生',
    '三国衍生',
    '水浒衍生',
    '西游',
    '甄嬛衍生',
    '如懿衍生',
    '十日衍生',
    '斩神'
  ])
});

const TOMATO_TAGS = Object.freeze([...new Set(Object.values(TOMATO_TAG_GROUPS).flat())]);

const TOMATO_PREFS = Object.freeze([
  '第一人称',
  '第三人称',
  '不原谅恶有恶报',
  '去系统靠真本事',
  '快节奏强钩子',
  '全篇纯大白话'
]);

const UNIVERSAL_CLEAN_BASELINE =
  '【内部硬门与活人感】不用分号和破折号，非古言非修仙不用「玄关」，人物不擅自缩成单姓。按视角、说话人和意思分段。允许两三句话把一件事讲清，避免每个动作都独立成行。检查谁做了什么、谁看得见，少用套话翻译已经写明的情绪。';

const TOMATO_FOUR_REDLINES_RULE =
  '【人物塑造四大红线】①严防人设崩塌（守住角色底层行为逻辑，凡反常转变必有前文伏笔、强触发事件与内心权衡）；②严防反派降智（反派逻辑自洽、有智商与 Plan B 后手，主角靠信息差、提前布局或更高明一手赢博弈，禁反派嘲讽送人头或自曝计划）；③严防主角被动（关键节点自己拍板、靠自身本事或提前经营人脉脱困，重要选择带真实推进代价）；④严防配角工具人（独立目标、利益顾虑、专属语言口癖与离场交代）。';

const TOMATO_SAFETY_2026_RULE =
  '【2026 平台内容安全硬红线】严守五大正向倡导与八大禁止：禁美化主角主观作恶；禁反人类反社会、煽动性别对立/地域人群歧视及刻意夸大父母子女矛盾煽动代际仇恨；禁色情低俗、标题简介色情暗示引流、低俗收服主线、偷窥猥亵金手指及血缘/收养/继亲拟制亲属背德禁忌卖点；禁宣扬以暴制暴/私刑复仇为正义、教授可模仿犯罪手法、无意义血腥杀戮与恶俗猎奇；禁畸形婚恋与美化出轨偷情；严护未成年人（禁涉性/成人化/未成年同性亲密/校园霸凌美化/犯罪免责）；禁破坏民族团结、丑化合法宗教及教授宣扬封建迷信活动灵验；禁危害国家安全、丑化公职群体及利用金手指/系统/异能凌驾于法律纪检司法之上；禁历史虚无与侮辱英烈。';

const ADAPTATION_COMPLIANCE_RULE =
  '【改编向去雷留爽合规】主动避开拜金炫富、不良/畸形婚恋（小三上位/强制爱/PUA）、私刑暴力复仇、封建迷信改命、煽动男女/婆媳/代际/贫富/地域极端对立、拟制亲属背德禁忌、金手指凌驾法律司法及违背家庭伦理；具体写出选择和代价，按题材兑现期待，避免生硬说教。涉及现实争议时尊重事实边界与合法处置途径。';

const CRAFT_HARD_GATE_DIRECTIVE =
  '【落笔与回读】\n' +
  '沿用作者指定的视角、语气和人物称呼。不要用分号或破折号，非古言非修仙不用「玄关」，问句用问号。\n' +
  '按意思分段，段间空一行。同一人物的念头、动作和后果可以写成连贯的两三句。换人说话或时空转变另起一段。避免整屏长段和连续碎句。\n' +
  '从人物眼前最在意的事写起。写出他怎样理解刚发生的事，接着会怎么做。给对方独立的意图和应对。对话与行动已经说明的情绪不再解释。\n' +
  '核清发力者、受力对象、称谓、知情来源和物件去向。时间差、数量和专业细节只在有依据且影响情节时使用。保留题材自身的表达，不套别的故事。遵守本作平台内容安全要求。';

const STYLE_FINGERPRINT_RULE =
  '【参考风格反同质化原则】用户提供的参考样文仅用于提取题材类型、叙述视角、行文语感、句段节奏与冲突密度（Style Fingerprint）。严禁复刻原样文的人物姓名、家庭或职场关系结构、核心桥段序列、专属物件与剧情骨架；必须结合选定选题、精神内核与当下热点完成彻底原创。';

function normalizeStringList(values, limit, maxLen = 60) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (!cleaned || cleaned.length > maxLen || cleaned.includes('\0') || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= limit) break;
  }
  return out;
}

function buildComplianceDirectives({
  kind = 'short',
  track = '',
  spiritualKernel = '',
  styleReference = false,
  categories = [],
  tags = [],
  prefs = [],
  sceneScale = '',
  visualStyle = ''
} = {}) {
  const parts = [UNIVERSAL_CLEAN_BASELINE, TOMATO_FOUR_REDLINES_RULE, TOMATO_SAFETY_2026_RULE];
  const isAdaptRoute = kind === 'short' || (kind === 'long' && track === 'adapt');
  if (isAdaptRoute) {
    parts.push(ADAPTATION_COMPLIANCE_RULE);
  }
  const kernel = typeof spiritualKernel === 'string' ? spiritualKernel.trim() : '';
  if (kernel) {
    parts.push(
      `【精神内核锚定】本作正向立意锚定为「${kernel}」，贯穿主角关键选择与结局落点，让爽感有根、结局正能量且绝不说教。`
    );
  } else if (isAdaptRoute) {
    parts.push('【精神内核锚定】默认落实「正能量结局」，恶有恶报、主角凭清醒与真本事立身。');
  }
  if (styleReference) {
    parts.push(STYLE_FINGERPRINT_RULE);
  }
  const cats = normalizeStringList(categories, 2, 40);
  const tgs = normalizeStringList(tags, 12, 40);
  const pfs = normalizeStringList(prefs, 6, 40);
  if (cats.length || tgs.length || pfs.length) {
    parts.push(
      '【分类与创作标签】' +
        [
          cats.length ? `分类：${cats.join('、')}` : '',
          tgs.length ? `题材标签：${tgs.join('、')}` : '',
          pfs.length ? `表达偏好：${pfs.join('、')}` : ''
        ]
          .filter(Boolean)
          .join('；') +
        '。'
    );
  }
  if (kind === 'long' && track === 'adapt') {
    const visuals = [
      sceneScale ? `场景制作规模倾向：${sceneScale}` : '',
      visualStyle ? `画面气质倾向：${visualStyle}` : ''
    ].filter(Boolean);
    if (visuals.length) {
      parts.push(
        `【改编友好画面约束】${visuals.join('，')}。把冗长内心独白转化为可见动作、道具交接与有戏对白，不提前限定或预估改编分集数。`
      );
    }
  }
  return parts.join('\n');
}

const ANCIENT_OR_XIANXIA_RE = /古言|古代|古风|宫斗|宅斗|玄幻|仙侠|修仙|武侠|历史古代|历史武侠/;
const AI_SCAFFOLD_RE =
  /声音很轻|声音很脆|顿了顿|眼底闪过一丝|眸底闪过|指尖发白|空气仿佛凝固|不容置疑|破碎的气音|不是[^，。！？\n]{1,14}而是|这意味着|这说明|显而易见|我终于明白/g;

function isAncientOrXianxiaInput(input = {}) {
  const joined = [
    ...(Array.isArray(input.categories) ? input.categories : []),
    ...(Array.isArray(input.tags) ? input.tags : []),
    input.lane || '',
    input.idea || '',
    input.topic || ''
  ].join(' ');
  return ANCIENT_OR_XIANXIA_RE.test(joined);
}

function scanFictionHardGates(chapters = [], input = {}) {
  const allowXuanguan = isAncientOrXianxiaInput(input);
  const hardIssues = [];
  const localizedIssues = [];
  const stats = {
    semicolons: 0,
    dashes: 0,
    xuanguan: 0,
    narrativeMultiPeriodParas: 0,
    overlongParas: 0,
    overCommaParas: 0,
    aiPhraseHits: 0
  };
  const perSection = [];

  for (const ch of chapters) {
    const number = Number(ch?.number) || perSection.length + 1;
    const text = String(ch?.text || '');
    const semiMatches = text.match(/[；;]/g) || [];
    const dashMatches = text.match(/——|--/g) || [];
    const xgMatches = allowXuanguan ? [] : text.match(/玄关|玄關/g) || [];
    const aiMatches = text.match(AI_SCAFFOLD_RE) || [];

    const paras = text
      .split(/\r?\n+/)
      .map((p) => p.trim())
      .filter((p) => p && !/^[.…·—-]{3,}$/.test(p) && p !== '全文完');

    let multiPeriod = 0;
    let overlong = 0;
    let overComma = 0;
    for (const p of paras) {
      const hasQuote = /[“”"「」]/.test(p);
      const periods = (p.match(/。/g) || []).length;
      if (!hasQuote && periods >= 2) multiPeriod++;
      if (Array.from(p.replace(/\s+/g, '')).length > 120) overlong++;
      if ((p.match(/，/g) || []).length >= 4) overComma++;
    }

    stats.semicolons += semiMatches.length;
    stats.dashes += dashMatches.length;
    stats.xuanguan += xgMatches.length;
    stats.narrativeMultiPeriodParas += multiPeriod;
    stats.overlongParas += overlong;
    stats.overCommaParas += overComma;
    stats.aiPhraseHits += aiMatches.length;

    perSection.push({
      number,
      semicolons: semiMatches.length,
      dashes: dashMatches.length,
      xuanguan: xgMatches.length,
      narrativeMultiPeriodParas: multiPeriod,
      overlongParas: overlong,
      aiPhraseHits: aiMatches.length
    });

    if (semiMatches.length) {
      const msg = `第${number}节正文出现 ${semiMatches.length} 处禁止使用的分号（；/;），须全部改为逗号或拆句。`;
      hardIssues.push(msg);
      localizedIssues.push({ index: hardIssues.length, issue: msg, sections: [number] });
    }
    if (dashMatches.length) {
      const msg = `第${number}节正文出现 ${dashMatches.length} 处禁止使用的破折号（——/--），须改用动作或停顿重组句法。`;
      hardIssues.push(msg);
      localizedIssues.push({ index: hardIssues.length, issue: msg, sections: [number] });
    }
    if (xgMatches.length) {
      const msg = `第${number}节非古言/非修仙正文出现 ${xgMatches.length} 处禁用词「玄关」，须改为「门口/门厅/进门处」。`;
      hardIssues.push(msg);
      localizedIssues.push({ index: hardIssues.length, issue: msg, sections: [number] });
    }
    // Sentence counts are reading cues. Only an actual continuity or readability
    // issue with textual evidence should trigger a paragraph rewrite.
  }

  return {
    ok: hardIssues.length === 0,
    hardIssues,
    localizedIssues,
    stats,
    perSection
  };
}

module.exports = {
  SPIRITUAL_KERNELS,
  TOMATO_CATEGORIES,
  TOMATO_TAG_GROUPS,
  TOMATO_TAGS,
  TOMATO_PREFS,
  UNIVERSAL_CLEAN_BASELINE,
  TOMATO_FOUR_REDLINES_RULE,
  TOMATO_SAFETY_2026_RULE,
  ADAPTATION_COMPLIANCE_RULE,
  CRAFT_HARD_GATE_DIRECTIVE,
  STYLE_FINGERPRINT_RULE,
  normalizeStringList,
  buildComplianceDirectives,
  scanFictionHardGates
};
