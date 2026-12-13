'use strict';

// 链路 profile / 技能 / 预算权重 / 交付物（spec/13 §4.1 §4.2）。
// 版本化数据：改阶段序列、契约或预算权重必须升 PROFILE_VERSION。
// 技能只描述创作方法（规则/检查清单），不写模型、provider 或预算参数。
// 引擎全部复用既有 screenplay.auto / screenplay.guide / screenplay.video.assembly，
// 本文件不包含任何执行代码。

const crypto = require('node:crypto');
const PROFILE_VERSION = '2026-11-24.1';
const PLAN_SCHEMA = 'reignix.chain.plan.v1';
const PLAN_MAX_VERSION = '1';

const DEFAULT_LIMITS = Object.freeze({
  maxRequests: 40,
  maxOutputs: 400,
  minutes: 120
});

const hashText = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

const SKILLS = Object.freeze({
  'narration-script': Object.freeze({
    id: 'narration-script',
    kind: 'chain-official',
    label: '说书稿',
    stageSlugs: ['draft'],
    version: 'sha256:' + hashText('narration-script:2026-11-24.1'),
    hardChecks: ['segment-duration-60-120s', 'first-hook-within-15s', 'segment-chars-lte-300'],
    softChecks: ['colloquial', 'cliffhanger-per-segment', 'no-fact-rewrite']
  }),
  'manju-script': Object.freeze({
    id: 'manju-script',
    kind: 'chain-official',
    label: '漫剧剧本',
    stageSlugs: ['script'],
    version: 'sha256:' + hashText('manju-script:2026-11-24.1'),
    hardChecks: [
      'episode-duration-60-180s',
      'hook-within-3s',
      'twist-per-episode',
      'scenes-lte-6',
      'dialogue-lte-60pct',
      'end-cliffhanger'
    ],
    softChecks: ['dialogue-action-separated', 'drawable-actions', 'consistent-names']
  }),
  'manju-storyboard': Object.freeze({
    id: 'manju-storyboard',
    kind: 'chain-official',
    label: '漫剧分镜',
    stageSlugs: ['assets', 'shots', 'video'],
    version: 'sha256:' + hashText('manju-storyboard:2026-11-24.1'),
    hardChecks: [
      'panel-duration-3-8s',
      'script-prompt-videoprompt-required',
      'asset-ref-exists',
      'no-readable-text-watermark',
      'shot-count-matches-duration'
    ],
    softChecks: ['one-action-per-panel', 'repeat-identity-anchors', 'hard-cut-default']
  })
});

// unit: episode | shot | run —— dry-run 用分集/镜头数决定 item 数。
// paid: 是否属于 L2 计费阶段；stub: 'tts' 表示 P0 只保留接口（不做真实 TTS）。
const stage = (value) => Object.freeze({ requestsPerItem: 1, outputsPerItem: 1, ...value });

const NARRATE_STAGES = Object.freeze([
  stage({
    key: 'draft',
    label: '说书稿',
    engine: 'narration.draft',
    kind: 'text',
    unit: 'run',
    paid: true,
    skillSlug: 'narration-script',
    outputCountPerItem: { text: 1 }
  }),
  stage({
    key: 'tts',
    label: '口播合成',
    engine: 'narration.tts',
    kind: 'tts',
    unit: 'run',
    paid: true,
    stub: 'tts',
    skillSlug: 'narration-script',
    requestsPerItem: 1,
    outputsPerItem: 0,
    outputCountPerItem: { tts: 1 }
  }),
  stage({
    key: 'assemble',
    label: '字幕与合成',
    engine: 'narration.assemble',
    kind: 'assembly',
    unit: 'run',
    paid: false,
    requestsPerItem: 0,
    outputsPerItem: 1,
    outputCountPerItem: { audio: 1, srt: 1 }
  })
]);

const SCRIPT_STAGES = Object.freeze([
  stage({
    key: 'script',
    label: '分集剧本',
    engine: 'screenplay.run',
    engineMode: 'adapt',
    kind: 'text',
    unit: 'episode',
    paid: true,
    skillSlug: 'manju-script',
    outputCountPerItem: { text: 1 }
  })
]);

const MANJU_STAGES = Object.freeze([
  stage({
    key: 'script',
    label: '剧本改编',
    engine: 'screenplay.run',
    engineMode: 'adapt',
    kind: 'text',
    unit: 'episode',
    paid: true,
    skipIf: 'episodesHaveContent',
    skillSlug: 'manju-script',
    outputCountPerItem: { text: 1 }
  }),
  stage({
    key: 'assets',
    label: '资产图',
    engine: 'screenplay.guide',
    engineStage: 'assets',
    kind: 'image',
    unit: 'episode',
    paid: true,
    skillSlug: 'manju-storyboard',
    outputCountPerItem: { image: 1 }
  }),
  stage({
    key: 'shots',
    label: '分镜图',
    engine: 'screenplay.guide',
    engineStage: 'shots',
    kind: 'image',
    unit: 'shot',
    paid: true,
    skillSlug: 'manju-storyboard',
    outputCountPerItem: { image: 1 }
  }),
  stage({
    key: 'video',
    label: '镜头视频',
    engine: 'screenplay.guide',
    engineStage: 'video',
    kind: 'video',
    unit: 'shot',
    paid: true,
    skillSlug: 'manju-storyboard',
    outputCountPerItem: { video: 1 }
  }),
  stage({
    key: 'assembly',
    label: '整集合成',
    engine: 'screenplay.video.assembly',
    kind: 'assembly',
    unit: 'run',
    paid: false,
    requestsPerItem: 0,
    outputsPerItem: 1,
    outputCountPerItem: { video: 1 }
  })
]);

const budget = Object.freeze({
  perRequestWeight: 1,
  weightByKind: Object.freeze({ text: 1, image: 1, video: 1, tts: 1, assembly: 0 }),
  defaults: DEFAULT_LIMITS
});

const PROFILES = Object.freeze({
  narrate: Object.freeze({
    id: 'narrate',
    version: PROFILE_VERSION,
    label: '说书',
    engineKind: 'narration',
    stages: NARRATE_STAGES,
    video: Object.freeze({ mode: 'none' }),
    deliverables: Object.freeze(['script', 'audio', 'srt', 'video']),
    budget,
    options: Object.freeze({ style: ['suspense', 'chatty'], visual: ['none', 'stills'] }),
    defaultOptions: Object.freeze({ style: 'suspense', visual: 'none' }),
    liveSupported: false
  }),
  script: Object.freeze({
    id: 'script',
    version: PROFILE_VERSION,
    label: '剧本',
    engineKind: 'auto',
    stages: SCRIPT_STAGES,
    video: Object.freeze({ mode: 'none' }),
    deliverables: Object.freeze(['script']),
    budget,
    options: Object.freeze({}),
    defaultOptions: Object.freeze({}),
    liveSupported: false
  }),
  manju: Object.freeze({
    id: 'manju',
    version: PROFILE_VERSION,
    label: '漫剧',
    engineKind: 'auto',
    stages: MANJU_STAGES,
    video: Object.freeze({ mode: 'image-to-video' }),
    deliverables: Object.freeze(['script', 'video']),
    budget,
    options: Object.freeze({ videoMode: ['image-to-video', 'text-to-video'] }),
    defaultOptions: Object.freeze({ videoMode: 'image-to-video' }),
    // P0 只有漫剧 profile 接既有 screenplay.auto 引擎；说/剧本的 live 在后续版本接入。
    liveSupported: true
  })
});

function getProfile(profileId) {
  return PROFILES[profileId] || null;
}

function listProfiles() {
  return Object.values(PROFILES);
}

function catalogProfiles() {
  return listProfiles().map((profile) => ({
    id: profile.id,
    version: profile.version,
    label: profile.label,
    stages: profile.stages.map((item) => ({
      key: item.key,
      label: item.label,
      engine: item.engine,
      engineStage: item.engineStage || null,
      engineMode: item.engineMode || null,
      kind: item.kind,
      unit: item.unit,
      paid: item.paid === true,
      skillSlug: item.skillSlug || null,
      stub: item.stub || null
    })),
    deliverables: [...profile.deliverables],
    budget: {
      perRequestWeight: profile.budget.perRequestWeight,
      defaults: { ...profile.budget.defaults }
    },
    video: { ...profile.video },
    options: { ...profile.options },
    liveSupported: profile.liveSupported === true
  }));
}

function catalogSkills() {
  return Object.values(SKILLS).map((skill) => ({
    id: skill.id,
    version: skill.version,
    kind: skill.kind,
    label: skill.label,
    stageSlugs: [...skill.stageSlugs],
    hardChecks: [...skill.hardChecks],
    softChecks: [...skill.softChecks]
  }));
}

function skillForStage(profile, stageKey) {
  const found = profile.stages.find((item) => item.key === stageKey);
  return found && found.skillSlug ? SKILLS[found.skillSlug] : null;
}

function profileForStage(stageKey) {
  return (
    listProfiles().find((profile) => profile.stages.some((item) => item.key === stageKey)) || null
  );
}

// 计划阶段：把 profile 数据实例化为本次计划的具体阶段与估算。
function buildPlanStages(profile, counts, bindings = {}) {
  return profile.stages.map((item, index) => {
    const itemCount =
      item.unit === 'episode'
        ? Math.max(0, counts.episodes || 0)
        : item.unit === 'shot'
          ? Math.max(0, counts.shots || 0)
          : 1;
    const paid = item.paid === true;
    const stub = item.stub || null;
    const requests = paid && !stub ? itemCount * (item.requestsPerItem ?? 1) : 0;
    const outputs = itemCount * (item.outputsPerItem ?? 0);
    const skill = item.skillSlug ? SKILLS[item.skillSlug] : null;
    const binding = bindings[item.key] || null;
    return {
      key: item.key,
      label: item.label,
      index,
      engine: item.engine,
      engineStage: item.engineStage || null,
      engineMode: item.engineMode || null,
      kind: item.kind,
      unit: item.unit,
      paid,
      stub,
      itemCount,
      requests,
      outputs,
      skillSlug: item.skillSlug || null,
      skillVersion: skill ? skill.version : null,
      skillBindingMode: binding ? binding.mode : 'on-demand',
      skipIf: item.skipIf || null
    };
  });
}

function estimatePlan(profile, counts) {
  const stages = buildPlanStages(profile, counts, {});
  const requests = stages.reduce((sum, item) => sum + item.requests, 0);
  const outputs = stages.reduce((sum, item) => sum + item.outputs, 0);
  const episodes = Math.max(0, counts.episodes || 0);
  const shots = Math.max(0, counts.shots || 0);
  return {
    requests,
    outputs,
    images: profile.id === 'narrate' ? 0 : episodes + shots,
    videos: profile.id === 'narrate' ? 0 : shots,
    ttsChars: profile.id === 'narrate' ? Math.max(0, counts.chars || 0) : 0,
    chars: Math.max(0, counts.chars || 0),
    budgetCnyBestEffort: null,
    amountEnforced: false,
    note: '金额仅展示：没有可靠价目表时不承诺硬金额上限（spec/13 E5）'
  };
}

module.exports = {
  PROFILE_VERSION,
  PLAN_SCHEMA,
  PLAN_MAX_VERSION,
  DEFAULT_LIMITS,
  PROFILES,
  SKILLS,
  getProfile,
  listProfiles,
  catalogProfiles,
  catalogSkills,
  skillForStage,
  profileForStage,
  buildPlanStages,
  estimatePlan,
  budget,
  hashText
};
