'use strict';

// These are API adapters, not promises that a particular account has enabled a model.
// AutoDL bodies are deliberately supplied per workflow; there is no universal H3 body.
// Explicit application presets within the documented pixel bounds. A tier alone
// lets Seedream infer the shape from the prompt, so fixed ratios use these pixels.
const arkDimensions = {
  '1K': {
    '9:16': '720x1280',
    '16:9': '1280x720',
    '1:1': '1024x1024',
    '4:3': '1152x864',
    '3:4': '864x1152',
    '21:9': '1512x648'
  },
  '1.5K': {
    '9:16': '1080x1920',
    '16:9': '1920x1080',
    '1:1': '1536x1536',
    '4:3': '1728x1296',
    '3:4': '1296x1728',
    '21:9': '2268x972'
  },
  '2K': {
    '9:16': '1440x2560',
    '16:9': '2560x1440',
    '1:1': '2048x2048',
    '4:3': '2304x1728',
    '3:4': '1728x2304',
    '21:9': '3024x1296'
  },
  '3K': {
    '9:16': '2160x3840',
    '16:9': '3840x2160',
    '1:1': '3072x3072',
    '4:3': '3456x2592',
    '3:4': '2592x3456',
    '21:9': '4536x1944'
  },
  '4K': {
    '9:16': '2880x5120',
    '16:9': '5120x2880',
    '1:1': '4096x4096',
    '4:3': '4608x3456',
    '3:4': '3456x4608',
    '21:9': '6048x2592'
  }
};
const arkImageSizing = {
  defaultSize: '2K',
  defaultAspectRatio: '9:16',
  tiers: ['1K', '1.5K', '2K', '3K', '4K'],
  dimensions: arkDimensions,
  modelTiers: [
    {
      match: '^doubao-seedream-5-0-(pro|flash)(?:-|$)',
      tiers: ['1K', '1.5K', '2K'],
      minPixels: 921600,
      maxPixels: 4624220,
      minRatio: 1 / 16,
      maxRatio: 16
    },
    {
      match: '^doubao-seedream-5-0-lite(?:-|$)',
      tiers: ['2K', '3K', '4K'],
      minPixels: 3686400,
      maxPixels: 16777216,
      minRatio: 1 / 16,
      maxRatio: 16
    },
    {
      match: '^doubao-seedream-4-5(?:-|$)',
      tiers: ['2K', '4K'],
      minPixels: 3686400,
      maxPixels: 16777216,
      minRatio: 1 / 16,
      maxRatio: 16
    },
    {
      match: '^doubao-seedream-4-0(?:-|$)',
      tiers: ['1K', '2K', '4K'],
      minPixels: 921600,
      maxPixels: 16777216,
      minRatio: 1 / 16,
      maxRatio: 16
    }
  ],
  note: '固定比例会换算为明确像素；自适应由模型决定比例。未知型号或 ep 接入点请填写明确像素，并核对实际模型限制。'
};
const openaiImageSizing = {
  defaultSize: 'auto',
  defaultAspectRatio: 'adaptive',
  tiers: [],
  dimensions: {},
  nativeSizes: ['auto', '1024x1024', '1024x1536', '1536x1024'],
  note: '填写模型支持的明确像素或 auto，不接受 2K 等档位。兼容渠道的尺寸能力以该渠道所选模型为准。'
};
const providers = [
  {
    id: 'volcengine-image',
    name: '火山方舟 · Seedream',
    kind: 'image',
    protocol: 'ark-image',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    modes: ['text-to-image', 'image-to-image'],
    imageSizing: arkImageSizing,
    models: [
      { id: 'doubao-seedream-5-0-pro-260628', name: 'Seedream 5.0 Pro' },
      { id: 'doubao-seedream-4-0-250828', name: 'Seedream 4.0' }
    ],
    docsUrl: 'https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh',
    keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    note: '请拉取模型或填写已开通的准确模型 ID；图片生成按实际调用计费。'
  },
  {
    id: 'openai-image',
    name: 'OpenAI · 图片',
    kind: 'image',
    protocol: 'openai-image',
    baseUrl: 'https://api.openai.com/v1',
    modes: ['text-to-image'],
    imageSizing: openaiImageSizing,
    models: [],
    docsUrl: 'https://developers.openai.com/api/reference/resources/images/methods/generate',
    keyUrl: 'https://platform.openai.com/api-keys',
    note: '使用 Images API；模型可拉取或手动填写。'
  },
  {
    id: 'compatible-image',
    name: '自定义 / OpenAI 兼容图片服务',
    kind: 'image',
    protocol: 'openai-image',
    baseUrl: '',
    modes: ['text-to-image'],
    imageSizing: openaiImageSizing,
    models: [],
    docsUrl: '',
    note: '要求服务提供 /images/generations，返回 data[].url 或 b64_json；不能仅凭兼容聊天接口推断支持生图。'
  }
];
for (const preset of require('./image-channel-adapters.cjs').IMAGE_PROVIDERS)
  providers.push({
    ...preset,
    ...(preset.id === 'jimeng-image' ? { imageSizing: arkImageSizing } : {})
  });
providers.push(...require('./video-channel-adapters.cjs').VIDEO_PROVIDERS);
// Local command-line channels consume the user's own vendor membership and keep
// their credentials inside the vendor CLI; they never carry an API key here.
providers.push(...require('./cli-channel-catalog.cjs').providerPresets());
// A console/website is separate from API documentation and never inferred from
// a user-supplied endpoint. Custom services have no authoritative site preset.
for (const provider of providers)
  provider.websiteUrl =
    provider.keyUrl ||
    (provider.id === 'sd-webui-image'
      ? 'https://github.com/AUTOMATIC1111/stable-diffusion-webui'
      : '');
const roles = ['first_frame', 'last_frame', 'reference_image', 'character', 'scene', 'object'];
module.exports = { providers, roles, catalog: () => structuredClone({ providers, roles }) };
