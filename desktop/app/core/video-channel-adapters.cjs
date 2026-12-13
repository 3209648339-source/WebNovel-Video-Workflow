'use strict';
const api = require('./video-api-adapters.cjs');
// Vidu's documented asynchronous API. No browser credentials or private workflow
// configurations are used. Compatible connections must implement this protocol.
const VIDEO_PROVIDERS = [
  {
    id: 'vidu-video',
    name: 'Vidu 官方视频（API Key）',
    kind: 'video',
    protocol: 'vidu-video',
    baseUrl: 'https://api.vidu.com',
    modes: ['text-to-video', 'image-to-video', 'first-last-frame'],
    modelsManual: true,
    authProbe: true,
    models: [
      { id: 'viduq2', name: 'Vidu Q2 · 文生视频' },
      { id: 'viduq2-pro', name: 'Vidu Q2 Pro · 图生视频' },
      { id: 'viduq2-turbo', name: 'Vidu Q2 Turbo · 图生视频' }
    ],
    defaultOptions: { resolution: '720p', duration: 5 },
    docsUrl: 'https://platform.vidu.com/docs/api-reference/video-models/vidu-q2/text-to-video',
    keyUrl: 'https://platform.vidu.com/api-keys',
    note: '国内站 Key 请将地址改为 https://api.vidu.cn。文本型号与图生型号分开选择；模型和账户权限以实际渠道结果为准。'
  },
  {
    id: 'vidu-compatible-video',
    name: '自定义 Vidu 协议视频',
    kind: 'video',
    protocol: 'vidu-video',
    baseUrl: '',
    modes: ['text-to-video', 'image-to-video', 'first-last-frame'],
    modelsManual: true,
    models: [],
    defaultOptions: { resolution: '720p', duration: 5 },
    docsUrl: 'https://platform.vidu.com/docs/api-reference/video-models/vidu-q2/image-to-video',
    note: '仅支持明确提供 Vidu /ent/v2 异步接口与 Token 鉴权的渠道，不能根据聊天兼容性推断支持视频。'
  },
  ...api.PROVIDERS
];
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function validateVideoInputs(task) {
  const refs = task.references || [],
    mode = task.mode;
  if (!['text-to-video', 'image-to-video', 'first-last-frame'].includes(mode))
    fail('UNSUPPORTED_GENERATION_MODE', '视频生成方式无效');
  if (refs.length !== (mode === 'text-to-video' ? 0 : mode === 'image-to-video' ? 1 : 2))
    fail(
      'VIDEO_REFERENCE_REQUIRED',
      '文生视频不接图片，图生视频需要一张首帧，首尾帧需要两张明确图片'
    );
  if (
    mode === 'first-last-frame' &&
    (refs[0].role !== 'first_frame' || refs[1].role !== 'last_frame')
  )
    fail('VIDEO_REFERENCE_ROLE', '首尾帧必须明确指定先后顺序');
}
function validateVideoTask(provider, task) {
  if (!supportsVideoProtocol(provider.protocol)) fail('UNSUPPORTED_PROTOCOL', '此视频协议尚未接入');
  const multimodal = task.mode === 'multimodal-to-video' && api.capabilities(provider)?.multimodal;
  if (multimodal) validateMultimodalInputs(multimodal, task.references);
  else validateVideoInputs(task);
  if (api.supportsProtocol(provider.protocol)) return api.validateTask(provider, task);
  const mode = task.mode;
  if (task.prompt.length > 5000) fail('VIDEO_PROMPT_LIMIT', 'Vidu 视频提示词最多5000字符');
  if (!['540p', '720p', '1080p'].includes(task.options.resolution))
    fail('VIDEO_RESOLUTION', '当前Vidu视频接口支持540p、720p或1080p');
  if (task.options.duration < 1 || task.options.duration > 10)
    fail('VIDEO_DURATION', '当前Vidu Q2视频为1至10秒');
  if (!['9:16', '16:9', '1:1', '3:4', '4:3'].includes(task.options.aspectRatio))
    fail('VIDEO_ASPECT', 'Vidu视频比例不受支持');
  if (provider.vendorId === 'vidu-video') {
    if (mode === 'text-to-video' && provider.model !== 'viduq2')
      fail('VIDEO_MODEL_MODE', '当前文生视频请选择viduq2；图生型号不能作为文生视频提交');
    if (
      mode !== 'text-to-video' &&
      !['viduq2-pro', 'viduq2-turbo', 'viduq2-pro-fast'].includes(provider.model)
    )
      fail('VIDEO_MODEL_MODE', '图生/首尾帧请选择viduq2-pro、viduq2-turbo或viduq2-pro-fast');
  }
}
function validateMultimodalInputs(limits, refs = []) {
  if (!refs.length || refs.length > limits.max)
    fail('VIDEO_REFERENCE_REQUIRED', '请选择当前型号允许数量的全能参考素材。');
  const counts = { image: 0, video: 0, audio: 0 };
  for (const ref of refs) {
    const type = ref.type;
    if (!Object.hasOwn(counts, type) || ++counts[type] > (limits[type] || 0))
      fail('INVALID_REFERENCE_TYPE', '全能参考的媒体类型或数量超出所选型号支持范围。');
    if (ref.mime && limits.formats?.[type] && !limits.formats[type].includes(ref.mime))
      fail('INVALID_REFERENCE_TYPE', '请使用该型号支持的参考素材格式。');
  }
  if (limits.visualRequired && !counts.image && !counts.video)
    fail('VIDEO_REFERENCE_REQUIRED', '此型号的全能参考至少需要一张图片或一段视频。');
}
function buildVideoRequest(provider, task, refs) {
  validateVideoTask(provider, task);
  if (api.supportsProtocol(provider.protocol)) return api.buildRequest(provider, task, refs);
  for (const r of refs)
    if (
      r.value.startsWith('data:') &&
      (!/^data:image\/(png|jpeg|webp);base64,/.test(r.value) ||
        Buffer.from(r.value.split(',')[1], 'base64').length >= 10 * 1024 * 1024)
    )
      fail('VIDEO_REFERENCE_SIZE', 'Vidu本地参考图片须为PNG/JPEG/WebP且小于10MB');
  const options = task.options;
  return {
    endpoint:
      '/ent/v2/' +
      {
        'text-to-video': 'text2video',
        'image-to-video': 'img2video',
        'first-last-frame': 'start-end2video'
      }[task.mode],
    body: {
      model: provider.model,
      prompt: task.prompt,
      duration: options.duration,
      resolution: options.resolution,
      ...(task.mode === 'text-to-video'
        ? { aspect_ratio: options.aspectRatio }
        : { images: refs.map((r) => r.value) }),
      ...(task.mode === 'first-last-frame' ? {} : { audio: options.audio ?? false }),
      watermark: false,
      off_peak: options.offPeak ?? false,
      ...(options.seed === undefined ? {} : { seed: options.seed }),
      payload: task.id
    }
  };
}
function buildVideoPoll(provider, id) {
  if (!supportsVideoProtocol(provider.protocol) || !/^[A-Za-z0-9_-]{1,200}$/.test(id))
    fail('REMOTE_RECEIPT_REQUIRED', '视频任务编号无效');
  if (api.supportsProtocol(provider.protocol)) return api.pollRequest(provider, id);
  return { endpoint: '/ent/v2/tasks/' + encodeURIComponent(id) + '/creations' };
}
function parseVideoResponse(provider, value, remoteId) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('MEDIA_INVALID_RESPONSE', '视频渠道没有返回有效任务对象');
  if (api.supportsProtocol(provider.protocol)) return api.parse(provider, value, remoteId);
  const state = value.state,
    taskId = value.task_id;
  if (state === 'success')
    return {
      status: 'complete',
      remoteId: taskId,
      outputs: (value.creations || []).map((x) => ({ url: x.url }))
    };
  if (state === 'failed')
    return { status: 'failed', remoteId: taskId, error: value.err_code || 'Vidu任务失败' };
  if (['created', 'queueing', 'processing'].includes(state))
    return { status: 'processing', remoteId: taskId };
  fail('MEDIA_INVALID_RESPONSE', 'Vidu返回未知任务状态，未标记完成');
}
function supportsVideoProtocol(protocol) {
  return protocol === 'vidu-video' || api.supportsProtocol(protocol);
}
module.exports = {
  VIDEO_PROVIDERS,
  supportsVideoProtocol,
  validateVideoInputs,
  validateMultimodalInputs,
  validateVideoTask,
  buildVideoRequest,
  buildVideoPoll,
  parseVideoResponse
};
