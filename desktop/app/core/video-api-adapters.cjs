'use strict';

const FRAME_MODES = ['text-to-video', 'image-to-video', 'first-last-frame'];
const ARK_OMNI = 'multimodal-to-video';
const ARK_SEEDANCE_25 = { multimodal: { max: 30, image: 30, video: 10, audio: 10 } };
const ARK_SEEDANCE_20 = { multimodal: { max: 12, image: 9, video: 3, audio: 3, visualRequired: true } };
const ARK_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'];
const STANDARD_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'];
const SESSION = '/openapi/session';
const ARK_TASKS = '/contents/generations/tasks';
const WAN_TASKS = '/api/v1/tasks';
const MINIMAX_TASKS = '/v2/video_generation';

function model(id, name, resolutions, minDuration, maxDuration, extra = {}) {
  return { id, name, resolutions, minDuration, maxDuration, ...extra };
}

const definitions = [
  {
    id: 'ark-video',
    name: '火山方舟 · Seedance',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    docsUrl: 'https://docs.volcengine.com/docs/ark/create-video-generation-task-api?lang=zh',
    keyUrl: 'https://console.volcengine.com/ark/region:cn-beijing/apikey',
    modelsManual: true,
    modes: [...FRAME_MODES, ARK_OMNI],
    ratios: ARK_RATIOS,
    models: [
      model('doubao-seedance-2-5-260628', 'Seedance 2.5', ['480p', '720p', '1080p', '4k'], 4, 30, ARK_SEEDANCE_25),
      model('doubao-seedance-2-5-flash-261115', 'Seedance 2.5 Flash', ['480p', '720p'], 4, 30, ARK_SEEDANCE_25),
      model('doubao-seedance-2-0-260128', 'Seedance 2.0', ['480p', '720p', '1080p', '4k'], 4, 15, ARK_SEEDANCE_20),
      model('doubao-seedance-2-0-fast-260128', 'Seedance 2.0 Fast', ['480p', '720p'], 4, 15, ARK_SEEDANCE_20)
    ]
  },
  {
    id: 'kling-video',
    name: '快手可灵 · 官方视频 API',
    baseUrl: 'https://api-singapore.klingai.com',
    docsUrl: 'https://kling.ai/document-api/api/usage-guide/kling-4-0',
    keyUrl: 'https://kling.ai/dev/api-key',
    modes: FRAME_MODES,
    ratios: STANDARD_RATIOS,
    models: [
      model('kling-4.0', '可灵 4.0', ['720p', '1080p', '4k'], 3, 30),
      model('kling-4.0-flash', '可灵 4.0 Flash', ['720p'], 3, 20)
    ]
  },
  {
    id: 'bailian-video',
    name: '阿里云百炼 · 通义万相',
    baseUrl: '',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/wan3-video-generation-api-reference',
    keyUrl: 'https://bailian.console.aliyun.com/',
    endpointLabel: '工作空间 API 地址',
    endpointPlaceholder: 'https://工作空间ID.cn-beijing.maas.aliyuncs.com',
    modes: FRAME_MODES,
    ratios: ARK_RATIOS,
    models: [
      model('wan3.0-video', '通义万相 3.0', ['480p', '720p', '1080p'], 3, 30),
      model('wan3.0-video-prime', '通义万相 3.0 高速版', ['480p', '720p', '1080p'], 3, 30)
    ]
  },
  {
    id: 'minimax-video',
    name: 'MiniMax · 海螺 H3',
    baseUrl: 'https://api.minimax.cn',
    sites: [
      { url: 'https://api.minimax.cn', name: '中国大陆' },
      { url: 'https://api.minimax.io', name: '国际站' }
    ],
    docsUrl: 'https://platform.minimax.cn/docs/api-reference/video-generation-v2-create',
    keyUrl: 'https://platform.minimax.cn/',
    modes: FRAME_MODES,
    ratios: ['adaptive'],
    models: [
      model('MiniMax-H3', '海螺 H3', ['768p', '2k'], 4, 15),
      model('MiniMax-H3-Highspeed', '海螺 H3 Highspeed', ['480p', '768p'], 4, 15),
      model('MiniMax-H3-Lite', '海螺 H3 Lite', ['480p', '768p'], 4, 15),
      model('MiniMax-H3-Max', '海螺 H3 Max', ['480p', '768p'], 5, 15)
    ]
  },
  {
    id: 'runninghub-video',
    name: 'RunningHub · 模型 API',
    baseUrl: 'https://www.runninghub.cn/openapi/v2',
    docsUrl: 'https://www.runninghub.cn/runninghub-api-doc-cn/',
    keyUrl: 'https://www.runninghub.cn/',
    keyLabel: '企业级共享 API Key',
    modes: ['text-to-video', 'image-to-video'],
    ratios: ['16:9', '9:16', '1:1'],
    models: [model('kling-v4', 'RunningHub · 可灵 4.0', ['720p', '1080p'], 3, 30)]
  },
  {
    id: 'libtv-video',
    name: 'LibTV · 视频创作助手',
    baseUrl: 'https://im.liblib.tv',
    docsUrl: 'https://github.com/libtv-labs/libtv-skills/tree/main/skills/libtv-skill',
    keyUrl: 'https://www.liblib.tv/zh',
    keyLabel: 'LibTV Access Key',
    modes: ['text-to-video'],
    ratios: ['16:9', '9:16', '1:1'],
    models: [model('libtv-agent', 'LibTV 创作助手 · 自动选模型', ['720p', '1080p'], 3, 15)]
  }
];

const PROVIDERS = definitions.map((definition) => ({
  ...definition,
  kind: 'video',
  protocol: definition.id,
  documentedVideoApi: true,
  ...(!definition.modelsManual ? { modelsManual: false } : {})
}));
const byProtocol = new Map(PROVIDERS.map((provider) => [provider.protocol, provider]));

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, ...details });
}

function supportsProtocol(protocol) {
  return byProtocol.has(protocol);
}

function validateBase(provider, value) {
  if (provider.id === 'bailian-video') {
    if (
      /^https:\/\/[a-z0-9][a-z0-9-]*\.(?:cn-beijing|ap-southeast-1|ap-northeast-1|eu-central-1|us-east-1|cn-hongkong)\.maas\.aliyuncs\.com$/i.test(
        value
      )
    )
      return;
    fail('MEDIA_ENDPOINT_INVALID', '请填写百炼控制台中该工作空间的完整 API 地址。');
  }
  if (value === provider.baseUrl || provider.sites?.some((site) => site.url === value)) return;
  fail('MEDIA_ENDPOINT_INVALID', '请选择该服务商的官方 API 地址。');
}

function findModel(provider) {
  const preset = byProtocol.get(provider.protocol);
  const selected = preset.models.find((item) => item.id === provider.model);
  if (selected) return selected;
  if (preset.id === 'ark-video' && /^ep-[a-zA-Z0-9-]{4,100}$/.test(provider.model))
    return model(provider.model, provider.model, ['480p', '720p'], 4, 15);
  fail('INVALID_MEDIA_MODEL', '此接口不支持该型号，请在软件设置里选择已列出的型号。');
}

function capabilities(provider) {
  const preset = byProtocol.get(provider.protocol);
  if (!preset) return null;
  const selected = findModel(provider);
  return {
    modes: selected.multimodal ? preset.modes : preset.modes.filter((mode) => mode !== ARK_OMNI),
    ...(selected.multimodal ? { multimodal: { ...selected.multimodal } } : {}),
    resolutions: selected.resolutions,
    minDuration: selected.minDuration,
    maxDuration: selected.maxDuration,
    ratios: preset.ratios,
    defaults: { resolution: selected.resolutions[0], duration: 5 }
  };
}

function validateTask(provider, task) {
  validateOptions(capabilities(provider), task);
}

function validateOptions(info, task) {
  const options = task.options;
  if (!info.modes.includes(task.mode))
    fail('UNSUPPORTED_GENERATION_MODE', '所选型号在此渠道不支持该生成方式。');
  if (!info.resolutions.includes(options.resolution))
    fail('VIDEO_RESOLUTION', '所选型号支持的分辨率为 ' + info.resolutions.join('、') + '。');
  if (
    !Number.isInteger(options.duration) ||
    options.duration < info.minDuration ||
    options.duration > info.maxDuration
  )
    fail('VIDEO_DURATION', '所选型号支持 ' + info.minDuration + '～' + info.maxDuration + ' 秒。');
  if (['text-to-video', ARK_OMNI].includes(task.mode) && !info.ratios.includes(options.aspectRatio))
    fail('VIDEO_ASPECT', '所选型号不支持这个画面比例。');
}

function frameRole(index) {
  return index === 0 ? 'first_frame' : 'last_frame';
}

function imageValue(value) {
  return value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value;
}

const submissions = {
  'ark-video'(provider, task, refs) {
    const options = task.options;
    const omni = task.mode === ARK_OMNI;
    const inputs = refs.map((ref, index) => {
      const media = omni ? ref.type || 'image' : 'image';
      if (media !== 'image' && !ref.value.startsWith('https://'))
        fail('ARK_REFERENCE_URL', '方舟 API 的视频与音频参考需要可访问的 HTTPS 地址。本地文件可用方舟 CLI。');
      const type = `${media}_url`;
      return { type, [type]: { url: ref.value }, role: omni ? `reference_${media}` : frameRole(index) };
    });
    return {
      endpoint: ARK_TASKS,
      body: {
        model: provider.model,
        content: [{ type: 'text', text: task.prompt }, ...inputs],
        resolution: options.resolution,
        duration: options.duration,
        ratio: refs.length && !omni ? 'adaptive' : options.aspectRatio,
        ...(omni && provider.model.startsWith('doubao-seedance-2-5-')
          ? { omni_reference_task_type: 'reference' }
          : {}),
        generate_audio: options.audio ?? false,
        watermark: options.watermark ?? false,
        ...(options.seed === undefined ? {} : { seed: options.seed })
      }
    };
  },
  'kling-video'(provider, task, refs) {
    const options = task.options;
    return {
      endpoint: (refs.length ? '/image-to-video/' : '/text-to-video/') + provider.model,
      body: {
        prompt: task.prompt,
        ...(refs[0] ? { first_frame: imageValue(refs[0].value) } : {}),
        ...(refs[1] ? { last_frame: imageValue(refs[1].value) } : {}),
        settings: {
          duration: options.duration,
          resolution: options.resolution,
          ...(refs.length ? {} : { aspect_ratio: options.aspectRatio })
        }
      }
    };
  },
  'bailian-video'(provider, task, refs) {
    const options = task.options;
    return {
      endpoint: '/api/v1/services/aigc/video-generation/video-synthesis',
      headers: { 'X-DashScope-Async': 'enable' },
      body: {
        model: provider.model,
        input: {
          prompt: task.prompt,
          ...(refs.length
            ? { media: refs.map((ref, index) => ({ type: frameRole(index), url: ref.value })) }
            : {})
        },
        parameters: {
          resolution: options.resolution.toUpperCase(),
          ratio: refs.length ? 'adaptive' : options.aspectRatio,
          duration: options.duration,
          ...(options.seed === undefined ? {} : { seed: options.seed })
        }
      }
    };
  },
  'minimax-video'(provider, task, refs) {
    const options = task.options;
    return {
      endpoint: MINIMAX_TASKS,
      body: {
        model: provider.model,
        content: [
          { type: 'text', text: task.prompt },
          ...refs.map((ref, index) => ({
            type: 'image_url',
            image_url: { url: ref.value },
            role: frameRole(index)
          }))
        ],
        resolution: options.resolution.toUpperCase(),
        duration: options.duration
      }
    };
  },
  'runninghub-video'(provider, task, refs) {
    const options = task.options;
    return {
      endpoint: '/' + provider.model + '/' + task.mode,
      body: {
        prompt: task.prompt,
        resolution: options.resolution,
        duration: String(options.duration),
        ...(refs[0] ? { firstImageUrl: refs[0].value } : { aspectRatio: options.aspectRatio })
      }
    };
  },
  'libtv-video'(provider, task) {
    const options = task.options;
    return {
      endpoint: SESSION,
      body: {
        message: [
          '请直接生成一条视频并返回生成结果。',
          '画幅 ' +
            options.aspectRatio +
            '，目标清晰度 ' +
            options.resolution +
            '，时长约 ' +
            options.duration +
            ' 秒。',
          task.prompt
        ].join('\n')
      }
    };
  }
};

function uploadRequest(provider, value) {
  if (provider.protocol !== 'runninghub-video' || !value.startsWith('data:')) return null;
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-zA-Z0-9+/=]+)$/.exec(value);
  if (!match) fail('VIDEO_REFERENCE_SIZE', 'RunningHub 参考素材须为 PNG、JPEG 或 WebP 图片。');
  const form = new FormData();
  form.append(
    'file',
    new Blob([Buffer.from(match[2], 'base64')], { type: match[1] }),
    'frame.' + match[1].split('/')[1].replace('jpeg', 'jpg')
  );
  return { endpoint: '/media/upload/binary', body: form };
}

function uploadedUrl(value) {
  const url = value.data?.download_url;
  if (typeof url !== 'string' || !url.startsWith('https://'))
    fail('MEDIA_INVALID_RESPONSE', 'RunningHub 未返回可用于生成的素材地址。');
  return url;
}

function buildRequest(provider, task, refs) {
  return submissions[provider.protocol](provider, task, refs);
}

function pollRequest(provider, id) {
  const safe = encodeURIComponent(id);
  switch (provider.protocol) {
    case 'ark-video':
      return { endpoint: ARK_TASKS + '/' + safe };
    case 'kling-video':
      return { endpoint: '/tasks/' + safe };
    case 'bailian-video':
      return { endpoint: WAN_TASKS + '/' + safe };
    case 'minimax-video':
      return { endpoint: '/v2/query/video_generation/' + safe };
    case 'runninghub-video':
      return { endpoint: '/query', method: 'POST', body: { taskId: id } };
    case 'libtv-video':
      return { endpoint: SESSION + '/' + safe };
    default:
      fail('UNSUPPORTED_PROTOCOL', '此视频协议尚未接入。');
  }
}

function channelError(message) {
  fail('MEDIA_PROVIDER_ERROR', message, { submissionRejected: true });
}

function result(remoteId, status, urls = [], error) {
  if (remoteId !== undefined && !/^[A-Za-z0-9_-]{1,200}$/.test(remoteId))
    fail('MEDIA_INVALID_RESPONSE', '视频渠道返回了无效任务编号。');
  if (status === 'complete') {
    const outputs = urls
      .filter((url) => typeof url === 'string' && /^https:\/\//.test(url))
      .slice(0, 1)
      .map((url) => ({ url }));
    if (!outputs.length)
      fail('MEDIA_INVALID_RESPONSE', '视频生成已结束，但渠道没有返回可下载的视频。');
    return { status, remoteId, outputs };
  }
  if (status === 'failed') return { status, remoteId, error };
  if (remoteId && status === 'processing') return { status, remoteId };
  fail('MEDIA_INVALID_RESPONSE', '视频渠道未返回可确认的任务或任务状态。');
}

function normalize(remoteId, state, urls, success, busy, failure, message) {
  const status = String(state || '').toLowerCase();
  if (success.includes(status)) return result(remoteId, 'complete', urls);
  if (failure.includes(status)) return result(remoteId, 'failed', [], message);
  if (busy.includes(status)) return result(remoteId, 'processing');
  fail('MEDIA_INVALID_RESPONSE', '视频渠道返回了未知任务状态。');
}

const readers = {
  'ark-video'(value) {
    return normalize(
      value.id,
      value.status || 'queued',
      [value.content?.video_url],
      ['succeeded'],
      ['queued', 'running'],
      ['failed', 'cancelled', 'expired'],
      '方舟视频生成失败或已过期。'
    );
  },
  'kling-video'(value) {
    if (value.code !== 0) channelError('可灵拒绝视频请求，请检查密钥、额度和模型权限。');
    const data = value.data || {};
    const videos =
      data.task_result?.videos ||
      data.result?.videos ||
      (Array.isArray(data.result) ? data.result : []);
    return normalize(
      data.id || data.task_id,
      data.status || data.task_status || 'submitted',
      videos.map((video) => video.url),
      ['succeed', 'succeeded', 'success'],
      ['submitted', 'pending', 'processing', 'running', 'queued'],
      ['failed', 'cancelled', 'canceled'],
      '可灵视频生成失败。'
    );
  },
  'bailian-video'(value) {
    if (value.code) channelError('百炼拒绝视频请求，请检查工作空间、密钥、额度和模型权限。');
    const output = value.output || {};
    return normalize(
      output.task_id,
      output.task_status || 'pending',
      [output.video_url],
      ['succeeded'],
      ['pending', 'running'],
      ['failed', 'canceled', 'cancelled', 'unknown'],
      '百炼视频生成失败或已过期。'
    );
  },
  'minimax-video'(value) {
    const task = value.task || {};
    return normalize(
      task.id || value.task_id,
      task.status || 'queued',
      [task.content?.url],
      ['succeeded'],
      ['queued', 'pending', 'running', 'processing', 'in_progress', 'preparing'],
      ['failed', 'canceled', 'cancelled'],
      '海螺视频生成失败。'
    );
  },
  'runninghub-video'(value) {
    const data = value.data || value;
    const id = data.taskId || data.task_id;
    if ((value.code && value.code !== '0') || (!id && value.errorCode))
      channelError('RunningHub 拒绝视频请求，请检查企业级共享 API Key、额度和型号。');
    const outputs = data.results || [];
    return normalize(
      id,
      data.taskStatus || data.status || 'queued',
      outputs.map((file) => file.url),
      ['success'],
      ['queued', 'running', 'pending'],
      ['failed', 'canceled', 'cancelled'],
      'RunningHub 视频生成失败。'
    );
  },
  'libtv-video'(value, remoteId) {
    if (value.code && !['0', '200'].includes(String(value.code)))
      channelError('LibTV 拒绝了会话请求。');
    const data = value.data || {};
    if (!remoteId) return result(data.sessionId, 'processing');
    if (!Array.isArray(data.messages)) fail('MEDIA_INVALID_RESPONSE', 'LibTV 未返回会话消息。');
    for (const message of data.messages) {
      if (message.role !== 'tool') continue;
      let content = message.content;
      if (typeof content === 'string') {
        try {
          content = JSON.parse(content);
        } catch {
          continue;
        }
      }
      if (!Array.isArray(content?.task_result?.videos)) continue;
      const urls = content.task_result.videos
        .map((video) => video.previewPath || video.url)
        .filter(Boolean);
      if (urls.length) return result(remoteId, 'complete', urls);
    }
    return result(remoteId, 'processing');
  }
};

function parse(provider, value, remoteId) {
  return readers[provider.protocol](value, remoteId);
}

module.exports = {
  PROVIDERS,
  supportsProtocol,
  validateBase,
  findModel,
  capabilities,
  validateTask,
  validateOptions,
  buildRequest,
  uploadRequest,
  uploadedUrl,
  pollRequest,
  parse
};
