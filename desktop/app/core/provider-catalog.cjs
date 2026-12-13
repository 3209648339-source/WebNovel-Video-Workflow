'use strict';

// Addresses identify API products, never accounts or subscription credentials.
// Model IDs deliberately come from the chosen account's live response or user input.
const VENDORS = [
  {
    id: 'customrelay',
    name: '自定义中转站',
    protocol: 'openai',
    baseUrl: 'https://relay.invalid/v1',
    websiteUrl: 'https://relay.invalid/keys',
    docsUrl: 'https://docs.newapi.pro/zh/docs/api',
    description:
      '使用自定义中转平台自己的 API Key，额度与上游厂商账户分别管理。通过实际 GET /v1/models 读取当前令牌可用模型；聊天和工具能力需按所选型号测试，不预置或保证任何模型。'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    websiteUrl: 'https://platform.openai.com/api-keys',
    docsUrl: 'https://platform.openai.com/docs/api-reference/models/list',
    description: '使用 OpenAI 开放平台 API Key；ChatGPT 订阅与 API 额度分别管理。',
    completionTokenField: 'max_completion_tokens'
  },
  {
    id: 'anthropic',
    name: 'Anthropic / Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    websiteUrl: 'https://platform.claude.com',
    docsUrl: 'https://platform.claude.com/docs/en/api/models/list',
    description: '使用 Anthropic API Key 与 Messages 协议。'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    websiteUrl: 'https://platform.deepseek.com',
    docsUrl: 'https://api-docs.deepseek.com/updates/',
    description:
      '使用 DeepSeek 开放平台 API Key。官方2026-10-17已将 deepseek-flash 升级为 V4.1-Flash-1017，API模型ID保持 deepseek-flash；这是随官方更新的别名，不是固定版本ID。'
  },
  {
    id: 'moonshot',
    name: 'Moonshot / Kimi 开放平台',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    websiteUrl: 'https://platform.moonshot.cn',
    docsUrl: 'https://platform.moonshot.cn/docs/api/chat',
    description: '适合应用产品接入的 Kimi 开放平台；与 Kimi Code 订阅的密钥和额度分别管理。'
  },
  {
    id: 'kimi-code',
    name: 'Kimi Code（编程订阅）',
    protocol: 'openai',
    baseUrl: 'https://api.kimi.com/coding/v1',
    websiteUrl: 'https://www.kimi.com/code/',
    docsUrl: 'https://www.kimi.com/code/docs/',
    description:
      '会员权益面向编程工具，具体用途和权限以官方规定为准。自媒体产品接入请优先使用 Moonshot 开放平台；软件不伪装客户端。'
  },
  {
    id: 'qwen',
    name: '阿里云百炼 / 通义千问',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    websiteUrl: 'https://bailian.console.aliyun.com',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope',
    description: '默认北京地域；API Key、地域与工作空间地址必须匹配，可在高级设置修改。'
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    websiteUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    docsUrl: 'https://docs.bigmodel.cn/cn/guide/develop/openai/introduction',
    description: '使用智谱开放平台 API Key；填写账号实际可用的模型 ID。'
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    websiteUrl: 'https://cloud.siliconflow.cn/account/ak',
    docsUrl: 'https://docs.siliconflow.cn/docs/userguide/quickstart',
    description:
      '使用硅基流动 API Key；列表可能包含图像、音频等模型，请选择支持对话及工具调用的模型。'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    websiteUrl: 'https://openrouter.ai/keys',
    docsUrl: 'https://openrouter.ai/docs/quickstart',
    description: '聚合模型服务；各模型的价格、上下文与工具能力不同，请在连接后测试。'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    websiteUrl: 'https://aistudio.google.com/api-keys',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/openai',
    description: '使用 Gemini API Key，通过官方 OpenAI 兼容接口连接。'
  },
  {
    id: 'ollama',
    name: 'Ollama（本机模型）',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    requiresKey: false,
    localOnly: true,
    websiteUrl: 'https://ollama.com',
    docsUrl: 'https://docs.ollama.com/api/openai-compatibility',
    description:
      '先在本机运行 Ollama 并下载支持工具调用的模型。无需厂商 API Key；运行依赖本机硬件。'
  },
  {
    id: 'codex-cli',
    name: 'Codex CLI（本机）',
    protocol: 'cli-text',
    baseUrl: 'https://codex-cli.invalid',
    websiteUrl: 'https://github.com/openai/codex',
    docsUrl: 'https://github.com/openai/codex',
    requiresKey: false,
    modelsSupported: true,
    description:
      '在 REIGNIX 里验证自己的 ChatGPT 账号后使用 Codex CLI。无需 API Key。型号取决于本人套餐，常用型号为 gpt-5.6-sol。'
  },
  {
    id: 'codex-cloud',
    name: '旧版 Codex 连接',
    protocol: 'codex-cloud',
    baseUrl: 'https://codex-cli.invalid',
    websiteUrl: 'https://chatgpt.com',
    docsUrl: 'https://github.com/openai/codex',
    requiresKey: false,
    modelsSupported: false,
    enabled: false,
    description:
      '请在模型设置里用当前 REIGNIX 账号验证 Codex CLI。'
  },
  {
    id: 'custom',
    name: '自定义 / OpenAI 兼容服务',
    protocol: 'openai',
    baseUrl: '',
    docsUrl: '',
    description: '按服务商文档填写基础地址、协议和模型 ID；远程地址需使用 HTTPS。'
  }
].map((v) => Object.freeze({ requiresKey: true, modelsSupported: true, enabled: true, ...v }));

function vendorById(id) {
  return VENDORS.find((v) => v.id === id);
}
function describeModel(provider, id, serverName = id) {
  const plain = { id, name: serverName };
  let u;
  try {
    u = new URL(provider.baseUrl);
  } catch {
    return plain;
  }
  const official =
    provider.vendorId === 'deepseek' &&
    provider.protocol === 'openai' &&
    u.origin === 'https://api.deepseek.com' &&
    !u.username &&
    !u.password &&
    !u.search &&
    !u.hash &&
    ['', '/', '/v1', '/v1/'].includes(u.pathname);
  // Annotate the live entry only; never invent availability, change its API ID,
  // or relabel a later server-announced model with this dated release.
  if (
    !official ||
    id !== 'deepseek-flash' ||
    (serverName !== id && !/^DeepSeek[- ]V4\.1[- ]Flash(?:[- ]1017)?$/i.test(serverName))
  )
    return plain;
  return {
    id,
    name: 'DeepSeek-V4.1-Flash-1017',
    serverName,
    versionNote: '官方2026-10-17更新；仍使用 deepseek-flash，别名随官方更新，不锁定版本。',
    docsUrl: 'https://api-docs.deepseek.com/updates/'
  };
}
function providerCatalog() {
  return {
    vendors: VENDORS.map((v) => ({ ...v })),
    protocols: [
      { id: 'openai', name: 'OpenAI 兼容' },
      { id: 'anthropic', name: 'Anthropic Messages' }
    ],
    manualModelAllowed: true
  };
}
function configuredModelDisplay(provider) {
  const id = provider.model;
  const saved = provider.availableModels?.find((entry) => entry.id === id);
  const description = describeModel(provider, id, saved?.name || id);
  if (description.versionNote)
    return {
      modelDisplayName: description.name,
      modelDisplayLabel: `${description.name}（官方 2026-10-17 公告，调用 ID：${id}）`,
      modelVersionNote: description.versionNote
    };
  if (
    provider.vendorId === 'customrelay' &&
    /^https:\/\/relay\.invalid(?:\/v1)?\/?$/i.test(provider.baseUrl)
  ) {
    const suffix = description.name === id ? '自定义中转调用 ID' : `自定义中转调用 ID：${id}`;
    return {
      modelDisplayName: description.name,
      modelDisplayLabel: `${description.name}（${suffix}）`
    };
  }
  if (description.name && description.name !== id)
    return {
      modelDisplayName: description.name,
      modelDisplayLabel: `${description.name}（调用 ID：${id}）`
    };
  return {};
}
module.exports = { VENDORS, vendorById, providerCatalog, describeModel, configuredModelDisplay };
