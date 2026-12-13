'use strict';

const MoliCreditCatalog = (function creditCatalog() {
  'use strict';

  const products = Object.freeze({
    standard: { title: '标准月卡' },
    plus: { title: '中级月卡' },
    pro: { title: '高级月卡' }
  });
  const monthlyTiers = Object.freeze(Object.keys(products));
  const kinds = { text: '文字', image: '图片', video: '视频' };
  const roles = {
    assistant: ['创作助手', 'text'],
    writer: ['文案与写作', 'text'],
    research: ['榜单与对标', 'text'],
    videoPlan: ['视频创作', 'text'],
    editing: ['视频剪辑', 'text'],
    image: ['图片生成', 'image'],
    video: ['视频生成', 'video']
  };
  // Public quote units are points. Token rates are per million in four disjoint usage buckets.
  const models = [
    {"kind": "text", "id": "deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash", "displayName": "DeepSeek V4.1 Flash 1017"},
    {"kind": "text", "id": "deepseek-v4.1-flash-1017", "name": "DeepSeek V4.1 Flash 1017", "displayName": "DeepSeek V4.1 Flash 1017"},
    {"kind": "text", "id": "deepseek-v4.1-flash-1017-2", "name": "DeepSeek V4.1 Flash 1017 · ②", "displayName": "DeepSeek V4.1 Flash 1017"},
    {"kind": "text", "id": "deepseek-v4.1-flash-1017-3", "name": "DeepSeek V4.1 Flash 1017 · ③", "displayName": "DeepSeek V4.1 Flash 1017"},
    {"kind": "text", "id": "agnes-3.0-flash", "name": "Agnes 3.0 Flash"},
    {"kind": "text", "id": "kimi-k3.1-pro", "name": "Kimi K3.1 Pro"},
    {"kind": "text", "id": "glm-5.3-flash", "name": "GLM 5.3 Flash"},
    {"kind": "text", "id": "glm-5.3", "name": "GLM 5.3"},
    {"kind": "text", "id": "glm-5.3-2", "name": "GLM 5.3 · ②", "displayName": "GLM 5.3"},
    {"kind": "text", "id": "glm-5.4", "name": "GLM 5.4"},
    {"kind": "text", "id": "qwen4-max", "name": "Qwen4 Max"},
    {"kind": "text", "id": "kimi-k3.1-pro-2", "name": "Kimi K3.1 Pro · ②", "displayName": "Kimi K3.1 Pro"},
    {"kind": "text", "id": "gpt-6.2-sol", "name": "GPT-6.2 Sol"},
    {"kind": "text", "id": "gpt-6.1-sol", "name": "GPT-6.1 Sol"},
    {"kind": "text", "id": "claude-opus-5-5", "name": "Claude Opus 5.5"},
    {"kind": "text", "id": "gpt-6.2-astra", "name": "GPT-6.2 Astra"},
    {"kind": "text", "id": "gpt-6-astra", "name": "GPT-6 Astra"},
    {"kind": "text", "id": "claude-fable-5-2", "name": "Claude Fable 5.2"},
    {"kind": "text", "id": "claude-fable-5-1", "name": "Claude Fable 5.1"},
    {"kind": "image", "id": "agnes-image-2.5-flash", "name": "Agnes Image 2.5 Flash"},
    {"kind": "image", "id": "gpt-image-2", "name": "GPT Image 2"},
    {"kind": "image", "id": "gpt-image-2.5-flare", "name": "GPT Image 2.5 Flare"},
    {"kind": "image", "id": "gpt-image-2.5", "name": "GPT Image 2.5"},
    {"kind": "image", "id": "gpt-image-2.6", "name": "GPT Image 2.6"},
    {"kind": "video", "id": "agnes-video-2.5-flash", "name": "Agnes Video 2.5 Flash"},
    {"kind": "video", "id": "grok-imagine-video", "name": "Grok Imagine Video", "minSeconds": 1, "maxSeconds": 0, "resolutions": ["480p", "720p"]},
    {"kind": "video", "id": "minimax-h3", "name": "MiniMax H3", "minSeconds": 4, "maxSeconds": 15, "resolutions": ["768p", "2K"]},
    {"kind": "video", "id": "muse-video", "name": "Muse Video · 10 秒", "displayName": "Muse Video", "clipSeconds": 10},
    {"kind": "video", "id": "muse-video-20s", "name": "Muse Video · 20 秒", "displayName": "Muse Video", "clipSeconds": 20},
    {"kind": "video", "id": "muse-video-30s", "name": "Muse Video · 30 秒", "displayName": "Muse Video", "clipSeconds": 30},
    {"kind": "video", "id": "muse-video-40s", "name": "Muse Video · 40 秒", "displayName": "Muse Video", "clipSeconds": 40},
    {"kind": "video", "id": "muse-video-50s", "name": "Muse Video · 50 秒", "displayName": "Muse Video", "clipSeconds": 50},
    {"kind": "video", "id": "muse-video-60s", "name": "Muse Video · 60 秒", "displayName": "Muse Video", "clipSeconds": 60}
  ];
  const prefix = 'moli-credit-';
  function creditModel(id, kind) {
    if (typeof id !== 'string' || !id.startsWith(prefix)) return undefined;
    return models.find((m) => m.id === id.slice(prefix.length) && (!kind || m.kind === kind));
  }
  function defaultTextProfile(profiles, requestedModel) {
    const available = profiles.filter((p) => p.creditModel && p.kind === 'text');
    return available.find((p) => p.model === requestedModel) ||
      available.find((p) => p.model === 'deepseek-v4.1-flash-1017') || available[0];
  }
  function choiceName(model) {
    return model.id === 'deepseek-v4.1-flash' ? 'DeepSeek V4.1 Flash 1017（通用别名）' : model.name;
  }
  function memberLabel(user, now = Date.now()) {
    if (!user || user.disabled) return '';
    const tier = user.creditModels?.tier;
    if (tier?.expires > now && monthlyTiers.includes(tier.sku)) return products[tier.sku].title + '会员';
    if (!user.active) return '';
    if (user.plan === 'lifetime') return '永久会员';
    if (!(Date.parse(user.expiresAt) > now)) return '';
    return ({ monthly: '月度会员', annual: '年度会员' })[user.plan] || '';
  }
  function modelProfile(model) {
    const imageProtocol = model.id.startsWith('gpt-image-') ? 'openai-image' : 'moli-credit';
    return {
      id: prefix + model.id, model: model.id, kind: model.kind, name: choiceName(model),
      accountName: '月卡积分', modelDisplayLabel: choiceName(model), creditModel: true, creditRate: '以所连接服务的报价为准',
      vendorId: 'moli-credit', protocol: model.kind === 'text' ? 'openai' : model.kind === 'image' ? imageProtocol : 'moli-credit',
      ...(model.kind === 'image' ? { modes: ['text-to-image', 'image-to-image'] } : {}),
      ...(model.kind === 'video' ? { videoWorkflow: 'screenplay-v1' } : {})
    };
  }
  return { products, monthlyTiers, memberLabel, kinds, roles, models, creditModel, modelProfile, defaultTextProfile };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MoliCreditCatalog;
