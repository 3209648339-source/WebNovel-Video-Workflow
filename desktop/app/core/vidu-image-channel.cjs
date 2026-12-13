'use strict';
// Official domestic Vidu image API. Network, durable receipts, encrypted keys,
// downloads and project ownership are handled by GenerationService.
const DOCS = 'https://platform.vidu.cn/docs/api-reference/image-generation';
const RATIOS = ['16:9', '9:16', '1:1', '3:4', '4:3'];
const SIZE_MAP = { '1K': '1080p', '2K': '2K', '4K': '4K' };
const IMAGE_PROVIDER = {
  id: 'vidu-image',
  name: 'Vidu 官方图片（API Key）',
  kind: 'image',
  protocol: 'vidu-image',
  baseUrl: 'https://api.vidu.cn',
  modelsManual: true,
  authProbe: true,
  modes: ['text-to-image', 'image-to-image'],
  models: [
    {
      id: 'viduq2',
      name: 'Vidu Q2 · 文生图/图片编辑/参考图',
      modes: ['text-to-image', 'image-to-image'],
      defaultOptions: { size: '1K', aspectRatio: '1:1' }
    },
    {
      id: 'viduq1',
      name: 'Vidu Q1 · 参考生图',
      modes: ['image-to-image'],
      defaultOptions: { size: '1K', aspectRatio: '1:1' }
    }
  ],
  imageSizing: {
    defaultSize: '1K',
    defaultAspectRatio: '1:1',
    nativeSizes: ['1K', '2K', '4K'],
    tiers: ['1K', '2K', '4K'],
    dimensions: {},
    resolutionOnly: true,
    sizeMap: SIZE_MAP,
    note: '这里1K代表Vidu接口的1080p原生档位，不保证指定宽高像素；Q2可选2K/4K，Q1只支持1080p。',
    modelDefaults: [
      {
        match: '^viduq1$',
        defaultSize: '1K',
        defaultAspectRatio: '1:1',
        nativeSizes: ['1K'],
        tiers: ['1K']
      }
    ]
  },
  docsUrl: DOCS,
  keyUrl: 'https://platform.vidu.cn/api-keys',
  note: '国内站Token鉴权，使用国内站API Key。Q2支持无图文生或1–7张参考/编辑；Q1只支持1–7张参考图。异步任务查询与视频共用，不存在通用/models列表。'
};
function fail(code, message, remoteId) {
  throw Object.assign(new Error(message), {
    code,
    submissionRejected: !remoteId,
    ...(remoteId ? { remoteId } : {})
  });
}
function safeId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(value))
    fail('MEDIA_RECEIPT_MISSING', 'Vidu图片没有返回可靠任务编号，不能重复提交');
  return value;
}
function imageValue(ref) {
  if (!ref || ref.type !== 'image' || typeof ref.value !== 'string')
    fail('VIDU_IMAGE_REFERENCE', 'Vidu图片接口只接受图片参考');
  const value = ref.value,
    match = value.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/\s]+={0,2})$/i);
  if (match) {
    const b = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!b.length || b.length > 10 * 1024 * 1024)
      fail('VIDU_IMAGE_REFERENCE_LIMIT', 'Vidu图片参考Base64解码后应大于0且不超过10MiB');
    return value;
  }
  let u;
  try {
    u = new URL(value);
  } catch {
    fail('VIDU_IMAGE_REFERENCE', '参考图片必须是完整Base64图片或公开HTTPS地址');
  }
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.hash ||
    ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  )
    fail('VIDU_IMAGE_REFERENCE', '参考图片需要公开HTTPS地址，不能包含账号、密码或片段');
  return u.href;
}
function buildRequest(p, t, refs = []) {
  if (p?.protocol !== 'vidu-image') fail('UNSUPPORTED_PROTOCOL', '不是Vidu图片协议');
  if (!['viduq1', 'viduq2'].includes(p.model))
    fail('VIDU_IMAGE_MODEL', 'Vidu图片型号请选择viduq2或viduq1');
  if (!Array.isArray(refs) || refs.length > 7)
    fail('VIDU_IMAGE_REFERENCE_LIMIT', 'Vidu图片最多使用7张参考图');
  const images = refs.map(imageValue),
    prompt = typeof t?.prompt === 'string' ? t.prompt.trim() : '';
  if (!prompt || prompt.length > 2000)
    fail('VIDU_IMAGE_PROMPT', 'Vidu图片提示词不能为空或超过2000字符');
  if (p.model === 'viduq1' && !images.length)
    fail('VIDU_IMAGE_REFERENCE_REQUIRED', 'Vidu Q1图片需要1至7张参考图；文生图请选择Q2');
  if (t.mode === 'image-to-image' && !images.length)
    fail('VIDU_IMAGE_REFERENCE_REQUIRED', '图片编辑或参考生图需要参考图片');
  if (t.mode === 'text-to-image' && images.length)
    fail('VIDU_IMAGE_MODE', '文生图不能静默使用参考图，请选择图生图');
  if (t.mode && !['text-to-image', 'image-to-image'].includes(t.mode))
    fail('VIDU_IMAGE_MODE', 'Vidu图片只支持文生图或图生图');
  const options = t.options || {},
    size = options.size || '1K',
    resolution = SIZE_MAP[size];
  if (!resolution || (p.model === 'viduq1' && size !== '1K'))
    fail('VIDU_IMAGE_SIZE', 'Q1图片只支持1K(1080p)，Q2支持1K(1080p)/2K/4K，不接受自定义像素');
  const ratio = options.aspectRatio || '1:1',
    allowed = p.model === 'viduq1' ? RATIOS : [...RATIOS, '21:9', '2:3', '3:2', 'adaptive', 'auto'];
  if (!allowed.includes(ratio)) fail('VIDU_IMAGE_ASPECT', '当前Vidu图片型号不支持该画面比例');
  if (['adaptive', 'auto'].includes(ratio) && !images.length)
    fail('VIDU_IMAGE_REFERENCE_REQUIRED', 'Vidu图片auto比例要跟随首张参考图；无图请明确选择比例');
  const body = {
    model: p.model,
    images,
    prompt,
    aspect_ratio: ratio === 'adaptive' ? 'auto' : ratio,
    resolution
  };
  if (options.seed !== undefined) {
    if (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 2147483647)
      fail('VIDU_IMAGE_SEED', '随机种子应为0至2147483647整数');
    body.seed = options.seed;
  }
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > 20 * 1024 * 1024)
    fail('VIDU_IMAGE_REQUEST_LIMIT', 'Vidu图片请求整体不能超过20MiB，请减少或压缩参考图');
  return { method: 'POST', endpoint: '/ent/v2/reference2image', body };
}
function parseBody(p, data, { poll = false } = {}) {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    fail('MEDIA_INVALID_RESPONSE', 'Vidu图片返回无效JSON对象');
  const rawId = poll ? data.id || data.task_id : data.task_id || data.id,
    id = rawId ? safeId(String(rawId)) : undefined;
  const state = String(data.state || data.status || '').toLowerCase();
  if (['failed', 'failure', 'cancelled', 'canceled', 'error'].includes(state))
    return {
      remoteId: id,
      status: 'failed',
      outputs: [],
      error: 'Vidu图片任务失败或取消，请检查官方任务记录'
    };
  if (data.err_code || (data.code && data.code !== 0 && data.code !== 'Success'))
    fail('MEDIA_PROVIDER_ERROR', 'Vidu图片接口拒绝请求，请检查参数、权限和积分', id);
  if (['success', 'succeeded', 'complete', 'completed'].includes(state)) {
    const outputs = Array.isArray(data.creations)
      ? data.creations
          .filter((x) => x && typeof x.url === 'string' && x.url)
          .map((x) => ({ url: x.url }))
      : [];
    if (!outputs.length)
      fail('MEDIA_OUTPUT_MISSING', 'Vidu图片标记成功，但没有返回图片文件地址', id);
    return { remoteId: id, status: 'complete', outputs, progress: 100 };
  }
  if (!id) fail('MEDIA_RECEIPT_MISSING', 'Vidu图片提交没有返回可靠任务编号，不能重复下单');
  if (!['created', 'queueing', 'queued', 'processing', 'running', 'pending'].includes(state))
    fail('UNKNOWN_REMOTE_STATUS', 'Vidu图片返回未知状态，已保留任务编号供查询', id);
  return {
    remoteId: id,
    status: 'processing',
    outputs: [],
    progress: state === 'processing' ? 50 : 5
  };
}
function parseResponse(p, data, options) {
  try {
    return parseBody(p, data, options);
  } catch (error) {
    if (error.code !== 'MEDIA_PROVIDER_ERROR') error.submissionRejected = false;
    throw error;
  }
}
function pollRequest(p, remoteId) {
  return {
    method: 'GET',
    endpoint: '/ent/v2/tasks/' + encodeURIComponent(safeId(remoteId)) + '/creations'
  };
}
function headers(p, key) {
  if (typeof key !== 'string' || !key.trim()) fail('API_KEY_REQUIRED', '请填写Vidu国内站API Key');
  return { Authorization: 'Token ' + key.trim().replace(/^Token\s+/i, '') };
}
module.exports = { IMAGE_PROVIDER, buildRequest, parseResponse, pollRequest, headers };
