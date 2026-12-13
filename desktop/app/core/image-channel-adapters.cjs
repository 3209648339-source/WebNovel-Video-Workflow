'use strict';
const viduImage = require('./vidu-image-channel.cjs');

// Pure request/receipt contracts. Network, encrypted credentials, bounded media
// downloads and project ownership remain in GenerationService.
const PIXEL_SIZES = [
  '1024x1024',
  '1024x1536',
  '1536x1024',
  '1280x720',
  '720x1280',
  '1328x1328',
  '1664x928',
  '928x1664'
];
const sizing = (
  defaultSize = '1024x1024',
  note = '填写当前模型支持的像素尺寸；固定比例必须与尺寸一致。'
) => ({
  defaultSize,
  defaultAspectRatio: 'adaptive',
  tiers: [],
  dimensions: {},
  nativeSizes: [...new Set([defaultSize, ...PIXEL_SIZES])],
  note
});
const IMAGE_PROVIDERS = [
  {
    id: 'autodl-image',
    name: 'AutoDL 大模型生图 · Z-Image / Qwen-Image',
    kind: 'image',
    protocol: 'autodl-image',
    baseUrl: 'https://www.autodl.art',
    modelsManual: true,
    modes: ['text-to-image'],
    imageSizing: sizing(
      '1024x1024',
      'Z-Image-Turbo默认1024×1024；Qwen-Image默认1328×1328，其他尺寸需当前部署支持。'
    ),
    models: [
      { id: 'Z-Image-Turbo', name: 'Z-Image-Turbo' },
      { id: 'Qwen-Image', name: 'Qwen-Image' }
    ],
    docsUrl: 'https://autodl.art/docs/Z-Image-Turbo/',
    keyUrl: 'https://autodl.art/large-model/tokens',
    note: '大模型令牌原样放Authorization，不加Bearer；不同于ComfyUI分组。当前只接文生图。'
  },
  {
    id: 'grsai-image',
    name: 'GrsAI · GPT Image',
    kind: 'image',
    protocol: 'grsai-image',
    baseUrl: 'https://grsai.dakka.com.cn/v1',
    modelsManual: true,
    modes: ['text-to-image', 'image-to-image'],
    imageSizing: sizing('1024x1024', 'GPT Image按像素填写；模型标识为本渠道别名。'),
    models: [{ id: 'gpt-image-2', name: 'gpt-image-2（渠道标识）' }],
    docsUrl: 'https://qmy27nhsd9.apifox.cn/452409160e0',
    keyUrl: 'https://grsai.com',
    note: '原生/api/generate与异步结果查询；也可用官方全球节点https://grsaiapi.com/v1。参考图须公网HTTPS。'
  },
  {
    id: 'jimeng-image',
    name: '即梦同源 · Seedream 官方API',
    kind: 'image',
    protocol: 'ark-image',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    modes: ['text-to-image', 'image-to-image'],
    models: [],
    docsUrl: 'https://docs.volcengine.com/docs/ark/image-generation-api?lang=zh',
    keyUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    imageSizing: sizing('1440x2560'),
    note: '使用火山方舟Seedream已开通模型；不调用即梦网页登录接口，也不承诺网页会员可抵API费用。'
  },
  {
    id: 'aliyun-image',
    name: '阿里云百炼 · 通义万相 / Qwen-Image',
    kind: 'image',
    protocol: 'aliyun-image',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    modelsManual: true,
    modes: ['text-to-image', 'image-to-image'],
    imageSizing: sizing('1280x1280', '按wan2.6/Qwen各自像素上限填写；地域API Key与地址必须匹配。'),
    models: [
      { id: 'wan2.6-t2i', name: '万相2.6 文生图' },
      { id: 'wan2.6-image', name: '万相2.6 图片编辑' },
      { id: 'qwen-image-2.0-pro', name: 'Qwen-Image 2.0 Pro' }
    ],
    docsUrl: 'https://help.aliyun.com/zh/model-studio/wan-image-generation-api-reference',
    keyUrl: 'https://bailian.console.aliyun.com',
    note: '新版同步multimodal-generation协议；wan2.5及以下仅支持异步文生图。自动关闭可选水印，仍需检查实际产物。'
  },
  {
    id: 'siliconflow-image',
    name: '硅基流动 · 图片',
    kind: 'image',
    protocol: 'siliconflow-image',
    baseUrl: 'https://api.siliconflow.cn/v1',
    modes: ['text-to-image', 'image-to-image'],
    imageSizing: sizing(
      '1024x1024',
      'Qwen-Image推荐1328方图；Edit型号按输入图决定输出尺寸，不发送image_size。'
    ),
    models: [],
    docsUrl: 'https://docs.siliconflow.cn/docs/api/images-generations-post',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    note: '模型须在渠道启用；默认添加AI生成标识，不承诺无水印。Qwen Edit支持一图或2509型号三图编辑。'
  },
  {
    id: 'bigmodel-image',
    name: '智谱 · GLM-Image / CogView',
    kind: 'image',
    protocol: 'bigmodel-image',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelsManual: true,
    modes: ['text-to-image'],
    imageSizing: sizing('1280x1280'),
    models: [{ id: 'glm-image', name: 'GLM-Image' }],
    docsUrl: 'https://docs.bigmodel.cn/api-reference/模型-api/图像生成',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
    note: '使用当前官方图像API；旧CogView型号是否仍开放以账户为准。'
  },
  {
    id: 'google-image',
    name: 'Google Gemini · Nano Banana',
    kind: 'image',
    protocol: 'google-image',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    modelsManual: true,
    modes: ['text-to-image', 'image-to-image'],
    imageSizing: {
      defaultSize: '1K',
      defaultAspectRatio: '1:1',
      tiers: ['1K', '2K', '4K'],
      dimensions: {},
      note: '图片模型使用分辨率档位；Imagen已从Gemini API关闭，不列为可用选项。'
    },
    models: [
      { id: 'gemini-nano-banana-2.1', name: 'Nano Banana 2.1' },
      { id: 'gemini-3.1-flash-image', name: 'Nano Banana 2' },
      { id: 'gemini-3-pro-image', name: 'Nano Banana Pro' }
    ],
    docsUrl: 'https://ai.google.dev/gemini-api/docs/image-generation',
    keyUrl: 'https://aistudio.google.com/api-keys',
    note: '使用x-goog-api-key和官方Interactions图片接口，参考图提交实际字节；不把文本回复或思考图当成生成结果。'
  },
  {
    id: 'sd-webui-image',
    name: 'Stable Diffusion · 本机 WebUI API',
    kind: 'image',
    protocol: 'sd-webui-image',
    baseUrl: 'http://127.0.0.1:7860',
    keyOptional: true,
    localOnly: true,
    modelsManual: true,
    modes: ['text-to-image', 'image-to-image'],
    imageSizing: sizing('1024x1024'),
    models: [{ id: 'current', name: 'WebUI当前加载模型' }],
    docsUrl: 'https://github.com/AUTOMATIC1111/stable-diffusion-webui/wiki/API',
    note: '须自行启动可信本机WebUI并启用--api；API Key可留空，启用--api-auth时填“用户名:密码”。不安装模型或下载权重。'
  },
  {
    id: 'fal-image',
    name: 'fal.ai · FLUX 图片',
    kind: 'image',
    protocol: 'fal-image',
    baseUrl: 'https://fal.run',
    modelsManual: true,
    modes: ['text-to-image'],
    imageSizing: sizing('1024x1024'),
    models: [{ id: 'fal-ai/flux/schnell', name: 'FLUX.1 schnell' }],
    docsUrl: 'https://fal.ai/models/fal-ai/flux/schnell/api',
    keyUrl: 'https://fal.ai/dashboard/keys',
    note: '当前接官方FLUX.1 schnell同步接口；其他模型具有不同Schema，不能只换名字就当作全部支持。'
  },
  {
    id: 'replicate-image',
    name: 'Replicate · FLUX 图片',
    kind: 'image',
    protocol: 'replicate-image',
    baseUrl: 'https://api.replicate.com/v1',
    modelsManual: true,
    modes: ['text-to-image'],
    imageSizing: {
      ratioOnly: true,
      defaultSize: 'auto',
      defaultAspectRatio: '1:1',
      tiers: [],
      nativeSizes: ['auto'],
      dimensions: {},
      note: '此模型只指定原生宽高比，由模型决定像素，不保证指定分辨率。'
    },
    models: [{ id: 'black-forest-labs/flux-schnell', name: 'FLUX.1 schnell' }],
    docsUrl: 'https://replicate.com/black-forest-labs/flux-schnell/api',
    keyUrl: 'https://replicate.com/account/api-tokens',
    note: '官方模型predictions提交/查询；当前仅验证FLUX schnell请求Schema，按宽高比生成，未执行付费生成。'
  }
];
IMAGE_PROVIDERS.push(viduImage.IMAGE_PROVIDER);
// These are conservative choices for the preset's first model. A manually
// selected model is validated again below before any request can be sent.
IMAGE_PROVIDERS.find((p) => p.id === 'autodl-image').imageSizing.nativeSizes = [
  '1024x1024',
  '1328x1328',
  '1664x928',
  '928x1664'
];
IMAGE_PROVIDERS.find((p) => p.id === 'autodl-image').imageSizing.modelDefaults = [
  { match: '^Qwen-Image$', defaultSize: '1328x1328', defaultAspectRatio: 'adaptive' }
];
IMAGE_PROVIDERS.find((p) => p.id === 'siliconflow-image').imageSizing.modelDefaults = [
  {
    match: '(?:^|/)Qwen-Image-Edit(?:-|$)',
    defaultSize: 'auto',
    defaultAspectRatio: 'adaptive',
    nativeSizes: ['auto'],
    referenceSizingOnly: true,
    note: '该编辑型号不支持指定输出像素或比例，输出由输入图决定。'
  },
  { match: '(?:^|/)Qwen-Image$', defaultSize: '1328x1328', defaultAspectRatio: 'adaptive' }
];
IMAGE_PROVIDERS.find((p) => p.id === 'bigmodel-image').imageSizing.nativeSizes = [
  '1280x1280',
  '1024x1024',
  '1024x1536',
  '1536x1024',
  '1568x1056',
  '1056x1568',
  '1472x1088',
  '1088x1472',
  '1728x960',
  '960x1728'
];
const PROTOCOLS = new Set(IMAGE_PROVIDERS.map((p) => p.protocol).filter((p) => p !== 'ark-image'));
const BAD = new Set(['failed', 'failure', 'error', 'canceled', 'cancelled', 'rejected', 'expired']);
const WAIT = new Set([
  'queued',
  'pending',
  'created',
  'starting',
  'running',
  'processing',
  'in_progress',
  'in_queue',
  'submitted'
]);
const DONE = new Set(['succeeded', 'success', 'completed', 'complete', 'done']);
function fail(code, message, extra = {}) {
  throw Object.assign(new Error(message), { code, ...extra });
}
function supportsImageProtocol(protocol) {
  return PROTOCOLS.has(protocol);
}
function imageHeaders(p, key = '') {
  if (p.protocol === 'vidu-image') return viduImage.headers(p, key);
  if (p.protocol === 'google-image') return { 'x-goog-api-key': key };
  if (p.protocol === 'autodl-image') return { Authorization: key };
  if (p.protocol === 'fal-image') return { Authorization: `Key ${key}` };
  if (p.protocol === 'sd-webui-image') {
    if (!key) return {};
    if (!/^[^:\r\n]+:[^\r\n]+$/.test(key))
      fail('SD_BASIC_AUTH_REQUIRED', '本机WebUI启用鉴权时请在API Key栏填写用户名:密码', {
        submissionRejected: true
      });
    return { Authorization: 'Basic ' + Buffer.from(key, 'utf8').toString('base64') };
  }
  return { Authorization: `Bearer ${key}` };
}
function dimensions(value, label = '图片尺寸') {
  const m = typeof value === 'string' && value.match(/^([1-9]\d{1,4})[x*]([1-9]\d{1,4})$/i);
  if (!m) fail('INVALID_SIZE', `${label}请填写明确像素，如1024x1024`, { submissionRejected: true });
  const width = Number(m[1]),
    height = Number(m[2]);
  if (width < 64 || height < 64 || width > 8192 || height > 8192 || width * height > 33554432)
    fail('INVALID_SIZE', '图片尺寸超出本适配器上限', { submissionRejected: true });
  return { width, height };
}
function urls(refs, max = 10) {
  if (refs.length > max)
    fail('IMAGE_REFERENCE_LIMIT', `本接口最多使用${max}张参考图`, { submissionRejected: true });
  return refs.map((r) => {
    if (r.type !== 'image')
      fail('IMAGE_REFERENCE_UNSUPPORTED', '图片生成只能使用图片参考', { submissionRejected: true });
    let u;
    try {
      u = new URL(r.value);
    } catch {}
    if (!u || u.protocol !== 'https:' || u.username || u.password)
      fail(
        'PUBLIC_IMAGE_REQUIRED',
        '此图片渠道要求公开HTTPS参考图，不能直接提交本地路径或data URI',
        { submissionRejected: true }
      );
    return u.href;
  });
}
function inline(ref) {
  const m =
    typeof ref.value === 'string' &&
    ref.value.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (ref.type !== 'image' || !m)
    fail('INLINE_IMAGE_REQUIRED', '此渠道需要实际图片字节，请使用本作品已导入图片', {
      submissionRejected: true
    });
  return { mimeType: m[1], data: m[2] };
}
function images(refs, max = 4) {
  if (refs.length > max)
    fail('IMAGE_REFERENCE_LIMIT', `当前模型最多使用${max}张参考图`, { submissionRejected: true });
  return refs.map((r) => {
    if (typeof r.value === 'string' && r.value.startsWith('data:')) {
      inline(r);
      return r.value;
    }
    return urls([r], 1)[0];
  });
}
function checkModel(model) {
  if (typeof model !== 'string' || !model.trim() || model.length > 300)
    fail('IMAGE_MODEL_REQUIRED', '请填写已开通的准确图片模型ID', { submissionRejected: true });
}
function buildImageRequest(p, t, refs = []) {
  if (p.protocol === 'vidu-image') return viduImage.buildRequest(p, t, refs);
  checkModel(p.model);
  const opt = t.options || {},
    profile =
      p.imageSizing || IMAGE_PROVIDERS.find((v) => v.id === (p.vendorId || p.id))?.imageSizing,
    modelDefault = profile?.modelDefaults?.find((v) => new RegExp(v.match, 'i').test(p.model)),
    size = opt.size || modelDefault?.defaultSize || profile?.defaultSize || '1024x1024',
    prompt = t.prompt || '',
    mode = t.mode || 'text-to-image';
  if (
    opt.aspectRatio &&
    opt.aspectRatio !== 'adaptive' &&
    /^[1-9]\d+x[1-9]\d+$/.test(size) &&
    p.protocol !== 'replicate-image'
  ) {
    const d = dimensions(size),
      ratio = opt.aspectRatio.match(/^(\d+):(\d+)$/);
    if (!ratio || d.width * Number(ratio[2]) !== d.height * Number(ratio[1]))
      fail('IMAGE_SIZE_ASPECT_MISMATCH', '图片像素与指定比例不一致，请调整尺寸或选择自适应', {
        submissionRejected: true
      });
  }
  if (
    refs.length &&
    ![
      'grsai-image',
      'aliyun-image',
      'siliconflow-image',
      'google-image',
      'sd-webui-image'
    ].includes(p.protocol)
  )
    fail('IMAGE_REFERENCE_UNSUPPORTED', '当前所选适配器尚未接图生图，请改用支持参考图的渠道', {
      submissionRejected: true
    });
  if (mode === 'image-to-image' && !refs.length)
    fail('IMAGE_REFERENCE_REQUIRED', '图生图需要至少一张实际参考图片', {
      submissionRejected: true
    });
  const post = (endpoint, body, headers) => ({
    method: 'POST',
    endpoint,
    body,
    ...(headers ? { headers } : {})
  });
  if (['autodl-image', 'siliconflow-image', 'bigmodel-image'].includes(p.protocol)) {
    if (p.protocol === 'autodl-image') {
      const allowed = /qwen/i.test(p.model) ? ['1328x1328', '1664x928', '928x1664'] : ['1024x1024'];
      if (!allowed.includes(size))
        fail(
          'IMAGE_SIZE_UNSUPPORTED',
          `当前AutoDL模型部署支持${allowed.join('、')}，不会悄悄改成方图`,
          { submissionRejected: true }
        );
    } else if (size !== 'auto') dimensions(size);
    const body = { model: p.model, prompt, n: 1, size };
    if (p.protocol === 'siliconflow-image') {
      delete body.n;
      body.image_size = size;
      delete body.size;
      const edit = /Qwen-Image-Edit/i.test(p.model);
      if (edit && !refs.length)
        fail('IMAGE_REFERENCE_REQUIRED', 'Qwen图片编辑模型需要参考图片', {
          submissionRejected: true
        });
      if (edit && (size !== 'auto' || (opt.aspectRatio && opt.aspectRatio !== 'adaptive')))
        fail(
          'IMAGE_SIZE_UNSUPPORTED',
          '此Qwen编辑接口由输入图决定尺寸，不支持指定像素或固定比例；请用auto和自适应',
          { submissionRejected: true }
        );
      if (!edit && size === 'auto')
        fail('IMAGE_SIZE_UNSUPPORTED', '此文生图接口要求明确像素尺寸，不支持auto', {
          submissionRejected: true
        });
      if (refs.length) {
        const source = images(refs, /Qwen-Image-Edit-2509/i.test(p.model) ? 3 : 1);
        source.forEach((image, i) => {
          body[i ? 'image' + (i + 1) : 'image'] = image;
        });
      }
      if (edit) delete body.image_size;
    }
    if (p.protocol === 'bigmodel-image') {
      delete body.n;
      const d = dimensions(size),
        glm = p.model === 'glm-image',
        recommended = [
          '1280x1280',
          '1568x1056',
          '1056x1568',
          '1472x1088',
          '1088x1472',
          '1728x960',
          '960x1728'
        ];
      if (!['glm-image', 'cogview-4-250304', 'cogview-4', 'cogview-3-flash'].includes(p.model))
        fail('IMAGE_MODEL_UNSUPPORTED', '智谱当前适配GLM-Image与官方列出的CogView型号', {
          submissionRejected: true
        });
      if (
        d.width % (glm ? 32 : 16) ||
        d.height % (glm ? 32 : 16) ||
        (Math.min(d.width, d.height) < (glm ? 1024 : 512) &&
          !(glm && recommended.includes(size))) ||
        Math.max(d.width, d.height) > 2048 ||
        d.width * d.height > (glm ? 4194304 : 2097152)
      )
        fail('IMAGE_SIZE_UNSUPPORTED', '智谱尺寸未满足所选模型的倍数、边长或总像素限制', {
          submissionRejected: true
        });
    }
    return post(
      p.protocol === 'autodl-image' ? '/api/v1/images/generations' : '/images/generations',
      body
    );
  }
  if (p.protocol === 'grsai-image') {
    const images = urls(refs);
    if (size !== 'auto') {
      const d = dimensions(size);
      if (
        d.width % 16 ||
        d.height % 16 ||
        Math.max(d.width, d.height) > 3840 ||
        d.width * d.height > 8294400 ||
        Math.max(d.width / d.height, d.height / d.width) > 3
      )
        fail(
          'IMAGE_SIZE_UNSUPPORTED',
          'GrsAI GPT图片像素应为16倍数，边长≤3840、总像素≤8294400、比例≤3:1',
          { submissionRejected: true }
        );
    }
    return post('/api/generate', {
      model: p.model,
      prompt,
      images,
      quality: 'auto',
      replyType: 'json',
      ...(size === 'auto' ? {} : { aspectRatio: size })
    });
  }
  if (p.protocol === 'aliyun-image') {
    const d = dimensions(size),
      isQwen = /^qwen-image/i.test(p.model),
      isOldWan = /^(?:wanx|wan2\.[0-5])/i.test(p.model),
      isEditWan = p.model === 'wan2.6-image';
    if (isOldWan) {
      if (refs.length)
        fail('IMAGE_REFERENCE_UNSUPPORTED', '旧万相异步文生图接口不接受参考图', {
          submissionRejected: true
        });
      if (
        /wan2\.5/i.test(p.model)
          ? d.width * d.height < 1280 * 1280 ||
            d.width * d.height > 1440 * 1440 ||
            Math.max(d.width / d.height, d.height / d.width) > 4
          : Math.min(d.width, d.height) < 512 || Math.max(d.width, d.height) > 1440
      )
        fail('IMAGE_SIZE_UNSUPPORTED', '旧万相所选型号不支持该尺寸', { submissionRejected: true });
      return post(
        '/services/aigc/text2image/image-synthesis',
        {
          model: p.model,
          input: { prompt },
          parameters: { n: 1, size: `${d.width}*${d.height}`, watermark: false }
        },
        { 'X-DashScope-Async': 'enable' }
      );
    }
    if (
      !isEditWan &&
      p.model !== 'wan2.6-t2i' &&
      !/^qwen-image-2\.0(?:-pro)?(?:-|$)/i.test(p.model)
    )
      fail('IMAGE_MODEL_UNSUPPORTED', '百炼当前适配万相2.x与Qwen-Image2.0合同，请选择已适配型号', {
        submissionRejected: true
      });
    if (isEditWan && !refs.length)
      fail(
        'IMAGE_REFERENCE_REQUIRED',
        'wan2.6-image当前接图片编辑，请提供参考图；纯文生图请选择wan2.6-t2i',
        { submissionRejected: true }
      );
    if (
      (isQwen && (d.width * d.height < 512 * 512 || d.width * d.height > 2048 * 2048)) ||
      (isEditWan && (d.width * d.height < 768 * 768 || d.width * d.height > 2048 * 2048)) ||
      (!isQwen &&
        !isEditWan &&
        (d.width * d.height < 1280 * 1280 || d.width * d.height > 1440 * 1440)) ||
      Math.max(d.width / d.height, d.height / d.width) > 4
    )
      fail('IMAGE_SIZE_UNSUPPORTED', '所选万相/Qwen型号的总像素或宽高比不支持该尺寸', {
        submissionRejected: true
      });
    if (refs.length && /-t2i(?:-|$)/i.test(p.model))
      fail('IMAGE_REFERENCE_UNSUPPORTED', '文生图专用模型不接受参考图，请选择图片编辑模型', {
        submissionRejected: true
      });
    return post('/services/aigc/multimodal-generation/generation', {
      model: p.model,
      input: {
        messages: [
          {
            role: 'user',
            content: [...images(refs, isQwen ? 3 : 4).map((image) => ({ image })), { text: prompt }]
          }
        ]
      },
      parameters: {
        size: `${d.width}*${d.height}`,
        n: 1,
        watermark: false,
        ...(isEditWan ? { enable_interleave: false } : {})
      }
    });
  }
  if (p.protocol === 'google-image') {
    if (
      !['gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3-pro-image'].includes(p.model)
    )
      fail(
        'IMAGE_MODEL_UNSUPPORTED',
        '请选择已适配的Gemini图片输出模型；Imagen已停用，纯文本模型不能生图',
        { submissionRejected: true }
      );
    if (!['1K', '2K', '4K'].includes(size))
      fail('IMAGE_SIZE_UNSUPPORTED', 'Gemini图片接口使用1K/2K/4K档位，具体能力依模型', {
        submissionRejected: true
      });
    if (refs.length > 10)
      fail('IMAGE_REFERENCE_LIMIT', '当前适配器最多接10张参考图片', { submissionRejected: true });
    const format = { type: 'image', mime_type: 'image/png', image_size: size };
    if (opt.aspectRatio && opt.aspectRatio !== 'adaptive') {
      const ratios = [
        '1:1',
        '2:3',
        '3:2',
        '3:4',
        '4:3',
        '4:5',
        '5:4',
        '9:16',
        '16:9',
        '21:9',
        ...(p.model === 'gemini-3-pro-image' ? [] : ['1:4', '4:1', '1:8', '8:1'])
      ];
      if (!ratios.includes(opt.aspectRatio))
        fail('IMAGE_SIZE_UNSUPPORTED', '所选Gemini图片型号不支持该比例', {
          submissionRejected: true
        });
      format.aspect_ratio = opt.aspectRatio;
    }
    return post('/interactions', {
      model: p.model,
      input: refs.length
        ? [
            { type: 'text', text: prompt },
            ...refs.map((r) => {
              const x = inline(r);
              return { type: 'image', mime_type: x.mimeType, data: x.data };
            })
          ]
        : prompt,
      response_format: format
    });
  }
  if (p.protocol === 'sd-webui-image') {
    const host = new URL(p.baseUrl).hostname;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host))
      fail('LOCAL_SD_REQUIRED', 'Stable Diffusion WebUI仅连接用户明确启动的本机服务', {
        submissionRejected: true
      });
    const d = dimensions(size);
    if (d.width % 8 || d.height % 8)
      fail('IMAGE_SIZE_UNSUPPORTED', '本机SD尺寸应为8的倍数', { submissionRejected: true });
    if (refs.length > 1)
      fail('IMAGE_REFERENCE_LIMIT', '本机SD图生图当前接一张初始化图片', {
        submissionRejected: true
      });
    const body = {
      prompt,
      width: d.width,
      height: d.height,
      steps: 20,
      batch_size: 1,
      n_iter: 1,
      ...(p.model === 'current'
        ? {}
        : {
            override_settings: { sd_model_checkpoint: p.model },
            override_settings_restore_afterwards: true
          })
    };
    if (refs.length) {
      body.init_images = [inline(refs[0]).data];
      body.denoising_strength = 0.5;
    }
    return post(refs.length ? '/sdapi/v1/img2img' : '/sdapi/v1/txt2img', body);
  }
  if (p.protocol === 'fal-image') {
    if (p.model !== 'fal-ai/flux/schnell')
      fail('IMAGE_MODEL_UNSUPPORTED', 'fal当前适配FLUX.1 schnell，请使用已适配模型', {
        submissionRejected: true
      });
    const d = dimensions(size);
    return post('/' + p.model, {
      prompt,
      image_size: d,
      num_images: 1,
      output_format: 'png',
      enable_safety_checker: true
    });
  }
  if (p.protocol === 'replicate-image') {
    if (p.model !== 'black-forest-labs/flux-schnell')
      fail(
        'IMAGE_MODEL_UNSUPPORTED',
        'Replicate当前接官方FLUX.1 schnell，其他模型需独立Schema适配',
        { submissionRejected: true }
      );
    if (size !== 'auto')
      fail(
        'IMAGE_SIZE_UNSUPPORTED',
        '此Replicate模型只指定宽高比，像素由模型决定；请使用auto，不会忽略指定像素',
        { submissionRejected: true }
      );
    const supported = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9', '9:21'],
      ratio = opt.aspectRatio && opt.aspectRatio !== 'adaptive' ? opt.aspectRatio : '1:1';
    if (!supported.includes(ratio))
      fail('IMAGE_SIZE_UNSUPPORTED', '所选FLUX模型不支持此比例', { submissionRejected: true });
    return post('/models/black-forest-labs/flux-schnell/predictions', {
      input: { prompt, aspect_ratio: ratio, num_outputs: 1, output_format: 'png' }
    });
  }
  fail('UNSUPPORTED_IMAGE_PROTOCOL', '该图片协议尚未接入', { submissionRejected: true });
}
function normalizeOutputs(raw) {
  const arr = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  return arr.flatMap((item) => {
    if (typeof item === 'string') {
      if (/^data:image\/[^;]+;base64,/.test(item))
        return [{ b64_json: item.split(',').slice(1).join(',') }];
      return item.trim() ? [{ url: item }] : [];
    }
    if (item && typeof item === 'object') {
      if (typeof item.url === 'string' && item.url.trim()) return [{ url: item.url }];
      if (typeof item.image === 'string') return normalizeOutputs(item.image);
      if (typeof item.b64_json === 'string' && item.b64_json.trim())
        return [{ b64_json: item.b64_json }];
    }
    return [];
  });
}
function complete(raw, remoteId) {
  const outputs = normalizeOutputs(raw);
  if (!outputs.length)
    fail(
      'MEDIA_OUTPUT_MISSING',
      '渠道报告完成但未返回实际图片，已保留记录；不要自动重复下单',
      remoteId ? { remoteId } : {}
    );
  return { status: 'complete', outputs, ...(remoteId ? { remoteId } : {}) };
}
function parseImageResponse(p, data, { poll = false } = {}) {
  if (p.protocol === 'vidu-image') return viduImage.parseResponse(p, data, { poll });
  if (!data || typeof data !== 'object' || Array.isArray(data))
    fail('MEDIA_INVALID_RESPONSE', '图片渠道回执不是有效对象');
  if (data.error || (data.code && data.code !== 0 && data.code !== 200 && data.code !== 'Success'))
    fail('IMAGE_PROVIDER_REJECTED', '图片渠道明确拒绝请求，请检查参数、权限或额度', {
      submissionRejected: true
    });
  if (p.protocol === 'google-image') {
    if (data.steps) {
      const status = String(data.status || '').toLowerCase();
      if (BAD.has(status))
        return { status: 'failed', remoteId: data.id, error: 'Google图片任务失败或已取消' };
      if (WAIT.has(status) && data.id) return { status: 'processing', remoteId: data.id };
      if (!DONE.has(status))
        fail(
          'MEDIA_RECEIPT_MISSING',
          'Google图片交互尚未完整完成，原任务记录已保留，请核对状态',
          data.id ? { remoteId: data.id } : {}
        );
      const outputs = data.steps
        .filter((s) => s.type === 'model_output')
        .flatMap((s) =>
          (s.content || [])
            .filter((c) => c.type === 'image' && /^image\//.test(c.mime_type || ''))
            .map((c) => (c.data ? { b64_json: c.data } : { url: c.uri }))
        );
      return complete(outputs, data.id);
    }
    const inlineParts = (data.candidates || []).flatMap((c) =>
      (c.content?.parts || [])
        .map((x) => x.inlineData || x.inline_data)
        .filter((x) => /^image\//.test(x?.mimeType || x?.mime_type || ''))
    );
    if (!inlineParts.length) {
      if (
        data.promptFeedback?.blockReason ||
        (data.candidates || []).some((c) =>
          ['SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY'].includes(c.finishReason)
        )
      )
        return { status: 'failed', error: 'Google模型拒绝生成当前图片；未返回可用图像' };
      fail(
        'MEDIA_OUTPUT_MISSING',
        'Google未返回图片，可能当前模型不支持图片输出；不能把文字回复当作出图'
      );
    }
    return complete(inlineParts.map((x) => ({ b64_json: x.data })));
  }
  if (p.protocol === 'sd-webui-image')
    return complete((data.images || []).map((b64_json) => ({ b64_json })));
  if (p.protocol === 'fal-image') return complete(data.images);
  if (p.protocol === 'aliyun-image') {
    const out = data.output || {},
      id = out.task_id;
    const status = String(out.task_status || '').toLowerCase();
    if (BAD.has(status)) return { status: 'failed', remoteId: id, error: '万相任务失败或已取消' };
    if (WAIT.has(status)) return { status: 'processing', remoteId: id };
    if (DONE.has(status))
      return complete(out.results || out.choices?.flatMap((c) => c.message?.content || []), id);
    if (out.choices) return complete(out.choices.flatMap((c) => c.message?.content || []));
    if (id && !poll) return { status: 'processing', remoteId: id };
    return complete(data.data || out.results);
  }
  if (p.protocol === 'replicate-image') {
    const status = String(data.status || '').toLowerCase(),
      id = data.id;
    if (BAD.has(status))
      return { status: 'failed', remoteId: id, error: 'Replicate预测失败或已取消' };
    if (DONE.has(status)) return complete(data.output, id);
    if (WAIT.has(status) && id) return { status: 'processing', remoteId: id };
    fail('MEDIA_RECEIPT_MISSING', 'Replicate未返回可识别任务状态和编号');
  }
  if (p.protocol === 'grsai-image') {
    const body =
        data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data,
      id = body.id || body.task_id || data.id,
      status = String(body.status || data.status || '').toLowerCase();
    if (BAD.has(status)) return { status: 'failed', remoteId: id, error: 'GrsAI任务失败或已取消' };
    if (body.results?.length || body.images?.length)
      return complete(body.results || body.images, id);
    if (DONE.has(status)) return complete(body.results || body.images, id);
    if (id && (!status || WAIT.has(status)))
      return { status: 'processing', remoteId: id, progress: Number(body.progress) || 0 };
    fail('MEDIA_RECEIPT_MISSING', 'GrsAI没有返回实际图片或可靠任务编号');
  }
  return complete(data.data || data.images);
}
function buildImagePoll(p, remoteId) {
  if (p.protocol === 'vidu-image') return viduImage.pollRequest(p, remoteId);
  if (
    typeof remoteId !== 'string' ||
    !/^[A-Za-z0-9_.:-]{1,500}$/.test(remoteId) ||
    remoteId.includes('..')
  )
    fail('INVALID_REMOTE_ID', '图片任务编号无效');
  if (p.protocol === 'aliyun-image')
    return { method: 'GET', endpoint: '/tasks/' + encodeURIComponent(remoteId) };
  if (p.protocol === 'grsai-image')
    return { method: 'GET', endpoint: '/api/result?id=' + encodeURIComponent(remoteId) };
  if (p.protocol === 'replicate-image')
    return { method: 'GET', endpoint: '/predictions/' + encodeURIComponent(remoteId) };
  if (p.protocol === 'google-image')
    return { method: 'GET', endpoint: '/interactions/' + encodeURIComponent(remoteId) };
  fail('IMAGE_POLL_UNSUPPORTED', '此图片协议为同步接口，无可恢复的异步查询');
}
module.exports = {
  IMAGE_PROVIDERS,
  supportsImageProtocol,
  imageHeaders,
  buildImageRequest,
  parseImageResponse,
  buildImagePoll,
  normalizeOutputs
};
