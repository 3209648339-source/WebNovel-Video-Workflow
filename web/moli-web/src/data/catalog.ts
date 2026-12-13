export interface CreditModelItem {
  id: string;
  name: string;
  kind: 'text' | 'image' | 'video';
  unit: 'call' | 'tokens' | 'seconds';
  rateLabel: string;
  tag?: string;
  resolutions?: string[];
  minSeconds?: number;
  maxSeconds?: number;
  clipSeconds?: number;
  supportsRefImage?: boolean;
}

export const CREDIT_MODELS: CreditModelItem[] = [
  // 文字（19 项，与 desktop/app\ui\credit-catalog.js 1:1 对齐）
  { id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准', tag: '主力推荐' },
  { id: 'deepseek-v4.1-flash-1017-2', name: 'DeepSeek V4.1 Flash 1017 · ②', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'deepseek-v4.1-flash-1017-3', name: 'DeepSeek V4.1 Flash 1017 · ③', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准', tag: '畅通线' },
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash（通用别名）', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'agnes-3.0-flash', name: 'Agnes 3.0 Flash', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准', tag: '快速预览' },
  { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准', tag: '长文强' },
  { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'glm-5.3', name: 'GLM 5.3', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'glm-5.3-2', name: 'GLM 5.3 · ②', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'glm-5.4', name: 'GLM 5.4', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'qwen4-max', name: 'Qwen4 Max', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'kimi-k3.1-pro-2', name: 'Kimi K3.1 Pro · ②', kind: 'text', unit: 'call', rateLabel: '以服务端报价为准', tag: '深度审稿' },
  {
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
    tag: '高速旗舰'
  },
  {
    id: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
  },
  {
    id: 'claude-opus-5-5',
    name: 'Claude Opus 5.5',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
    tag: '文笔顶级'
  },
  {
    id: 'gpt-6.2-astra',
    name: 'GPT-6.2 Astra',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
  },
  {
    id: 'gpt-6-astra',
    name: 'GPT-6 Astra',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
  },
  {
    id: 'claude-fable-5-2',
    name: 'Claude Fable 5.2',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
    tag: '大师故事'
  },
  {
    id: 'claude-fable-5-1',
    name: 'Claude Fable 5.1',
    kind: 'text',
    unit: 'tokens',
    rateLabel: '以服务端报价为准',
  },
  // 图片（5 项）
  { id: 'agnes-image-2.5-flash', name: 'Agnes Image 2.5 Flash', kind: 'image', unit: 'call', rateLabel: '以服务端报价为准', tag: '超低价' },
  { id: 'gpt-image-2', name: 'GPT Image 2', kind: 'image', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', kind: 'image', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'gpt-image-2.5', name: 'GPT Image 2.5', kind: 'image', unit: 'call', rateLabel: '以服务端报价为准' },
  { id: 'gpt-image-2.6', name: 'GPT Image 2.6', kind: 'image', unit: 'call', rateLabel: '以服务端报价为准', tag: '封面天花板' },
  // 视频（9 项，含 Muse 10–60 秒六档）
  {
    id: 'agnes-video-2.5-flash',
    name: 'Agnes Video 2.5 Flash',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    tag: '快速预览',
    resolutions: ['720p'],
    minSeconds: 4,
    maxSeconds: 12,
    supportsRefImage: true
  },
  {
    id: 'grok-imagine-video',
    name: 'Grok Imagine Video',
    kind: 'video',
    unit: 'seconds',
    rateLabel: '以服务端报价为准',
    resolutions: ['480p', '720p'],
    minSeconds: 3,
    maxSeconds: 15,
    supportsRefImage: true
  },
  {
    id: 'minimax-h3',
    name: 'MiniMax H3',
    kind: 'video',
    unit: 'seconds',
    rateLabel: '以服务端报价为准',
    resolutions: ['768p', '2K'],
    minSeconds: 4,
    maxSeconds: 15,
    supportsRefImage: true
  },
  {
    id: 'muse-video',
    name: 'Muse Video · 10 秒',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    tag: '长镜头电影感',
    resolutions: ['720p'],
    clipSeconds: 10,
    supportsRefImage: false
  },
  {
    id: 'muse-video-20s',
    name: 'Muse Video · 20 秒',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    resolutions: ['720p'],
    clipSeconds: 20,
    supportsRefImage: false
  },
  {
    id: 'muse-video-30s',
    name: 'Muse Video · 30 秒',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    resolutions: ['720p'],
    clipSeconds: 30,
    supportsRefImage: false
  },
  {
    id: 'muse-video-40s',
    name: 'Muse Video · 40 秒',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    resolutions: ['720p'],
    clipSeconds: 40,
    supportsRefImage: false
  },
  {
    id: 'muse-video-50s',
    name: 'Muse Video · 50 秒',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    resolutions: ['720p'],
    clipSeconds: 50,
    supportsRefImage: false
  },
  {
    id: 'muse-video-60s',
    name: 'Muse Video · 60 秒',
    kind: 'video',
    unit: 'call',
    rateLabel: '以服务端报价为准',
    resolutions: ['720p'],
    clipSeconds: 60,
    supportsRefImage: false
  }
];
