'use strict';
// Vidu official CLI adapter (vidu-cli 0.2.39, Rust binary distributed via npm).
// Vidu authenticates with a personal Vidu Token (web avatar menu), not an OAuth
// login, so the token is stored encrypted as the provider secret and passed only
// as the VIDU_TOKEN environment variable of the child process.
//   vidu-cli quota credit
//   vidu-cli task submit --type TYPE --model-version M --prompt P [...]
//   vidu-cli task get ID --format json
//   vidu-cli task cancel ID
const { pick, jsonOf, messageOf, parseStatus } = require('./common.cjs');

const IMAGE_MODELS = [
  '3.2_image_2_5_pro',
  '3.2_image_2_5_fast',
  '3.2_image_2',
  '3.2_pro_m',
  '3.2_fast_m',
  '3.1'
].map((id) => ({ id, name: `Vidu 图片 ${id}` }));
const VIDEO_MODELS = [
  '3.2',
  '3.4',
  '3.2_a',
  '3.1',
  '3.1_pro',
  '3.0',
  'viduq2-drama-std',
  'viduq3.1-drama-std'
].map((id) => ({ id, name: `Vidu 视频 ${id}` }));

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function videoFlags({ mode, options }, model) {
  const type = {
    'image-to-video': 'img2video',
    'first-last-frame': 'headtailimg2video',
    'multimodal-to-video': 'character2video'
  }[mode] || 'text2video';
  const flags = ['--type', type];
  if (options.offPeak === true && ['3.2_a', 'viduq2-drama-std', 'viduq3.1-drama-std'].includes(model))
    fail('VIDEO_SCHEDULE_UNSUPPORTED', '当前 Vidu 型号仅支持积分模式。闲时任务未提交。');
  if (options.offPeak !== undefined)
    flags.push('--schedule-mode', options.offPeak ? 'nopeak' : 'normal');
  if (options.audio !== undefined) flags.push(`--with-audio=${options.audio}`);
  if (type === 'img2video' && ['3.0', '3.1', '3.2'].includes(model))
    flags.push('--transition', model === '3.0' ? 'stable' : 'pro');
  if (type === 'character2video' && model === '3.2') flags.push('--transition', 'pro');
  return flags;
}

function needsToken(result, value) {
  if (value?.ok === true) return false;
  const error = value?.error;
  if ([401, 403].includes(Number(error?.http_status))) return true;
  const text = error?.message || result?.stderr || result?.stdout || '';
  return /VIDU_TOKEN not set|token not set|unauthor|invalid token|认证失败|鉴权失败/i.test(text);
}

async function readCredit(invoke) {
  const result = await invoke(['quota', 'credit'], { timeoutMs: 45000 });
  const body = jsonOf(result);
  const data = body?.data || body;
  const balance = pick(data, ['remaining_credits', 'credit', 'credits', 'total', 'remain', 'balance']);
  const amount = typeof balance === 'string' && /^\d+$/.test(balance) ? Number(balance) : balance;
  return {
    ok: result.code === 0 && body?.ok === true,
    denied: needsToken(result, body),
    balance: Number.isFinite(amount) && amount >= 0 ? amount : null
  };
}

function resultUrls(value, kind) {
  const creations = Array.isArray(value?.creations) ? value.creations : [];
  const tasks = Array.isArray(value?.tasks) ? value.tasks : [];
  return [...creations, ...tasks]
    .map((item) =>
      pick(item, kind === 'image' ? ['download_url', 'url', 'cover_url'] : ['download_url', 'url'])
    )
    .filter((url) => typeof url === 'string' && /^https:\/\//.test(url))
    .slice(0, 4)
    .map((url) => ({ url }));
}

module.exports = {
  id: 'vidu',
  name: 'Vidu CLI',

  envFor(secret) {
    // This preset uses the mainland creator site and its quota endpoint.
    return { VIDU_TOKEN: secret || '', VIDU_BASE_URL: 'https://service.vidu.cn', VIDU_DEBUG: null };
  },

  async detect({ invoke }) {
    const result = await invoke(['--version'], { timeoutMs: 30000 });
    const text = `${result.stdout}${result.stderr}`;
    return {
      installed: result.code === 0,
      version: (text.match(/\d+\.\d+\.\d+/) || [])[0] || '',
      message: messageOf(result)
    };
  },

  async auth({ invoke }) {
    const { ok, denied, balance } = await readCredit(invoke);
    if (ok) return { loggedIn: true, credit: balance };
    return {
      loggedIn: false,
      message: denied
        ? 'Vidu 未接受此 Token。请登录中国大陆创作站，从左下角头像的「Vidu Token」重新复制。'
        : '暂时无法读取 Vidu 积分。请检查网络后重新验证。'
    };
  },

  async credits({ invoke }) {
    const { ok, denied, balance } = await readCredit(invoke);
    if (!ok)
      fail(
        denied ? 'CLI_AUTH_REQUIRED' : 'CLI_QUOTA_UNAVAILABLE',
        denied ? '请重新填写 Vidu 网页 Token。' : '暂时无法读取 Vidu 积分。'
      );
    return { value: balance };
  },

  async models({ kind }) {
    return { models: [...(kind === 'video' ? VIDEO_MODELS : IMAGE_MODELS)] };
  },

  async quote({ provider, task, invoke }) {
    const options = task.options;
    const args = [
      'task', 'cost', ...(task.kind === 'image' ? ['--type', 'text2image'] : videoFlags(task, provider.model)),
      '--model-version', provider.model, '--resolution', options.resolution,
      '--aspect-ratio', options.aspectRatio, '--format', 'json'
    ];
    if (task.kind === 'video') args.push('--duration', String(options.duration));
    const result = await invoke(args, { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (result.code !== 0 || value?.ok !== true)
      fail('CLI_QUOTE_FAILED', 'Vidu 未能为所选型号和规格报价，请检查账号权限或切换型号。');
    const amount = pick(value.data || value, ['cost', 'credit_cost', 'credits', 'amount', 'total_cost']);
    return {
      value: typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 ? amount : null,
      label: '积分'
    };
  },

  async submit({ provider, task, refs = [], invoke }) {
    const options = task.options || {};
    const images = (refs || []).filter((ref) => ref.path).map((ref) => ref.path);
    const args = ['task', 'submit'];
    if (task.kind === 'image') {
      args.push('--type', images.length ? 'reference2image' : 'text2image');
      args.push('--model-version', provider.model || '3.2_image_2_5_fast');
      args.push('--prompt', task.prompt);
      if (options.resolution) args.push('--resolution', String(options.resolution));
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--aspect-ratio', String(options.aspectRatio));
      for (const image of images.slice(0, 7)) args.push('--image', image);
    } else if (task.kind === 'video') {
      const model = provider.model || '3.2';
      const mode = task.mode || (images.length ? 'image-to-video' : 'text-to-video');
      args.push(...videoFlags({ mode, options }, model));
      args.push('--model-version', model);
      args.push('--prompt', task.prompt);
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.resolution) args.push('--resolution', String(options.resolution));
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--aspect-ratio', String(options.aspectRatio));
      if (mode === 'multimodal-to-video') {
        for (const ref of refs) if (ref.path) args.push(`--${ref.type}`, ref.path);
      } else {
        for (const image of images.slice(0, 2)) args.push('--image', image);
      }
    } else {
      fail('CLI_CHANNEL_KIND', 'Vidu CLI 只支持图片和视频生成');
    }
    args.push('--format', 'json');
    const result = await invoke(args, { timeoutMs: 10 * 60 * 1000 });
    const value = jsonOf(result);
    if (needsToken(result, value)) fail('CLI_AUTH_REQUIRED', '请先在设置里填写 Vidu Token');
    if (result.code !== 0 && !value)
      fail(
        'CLI_SUBMIT_FAILED',
        messageOf(result) || 'Vidu 提交失败；未返回任务编号，不会自动重新提交'
      );
    const remoteId = pick(value?.data, ['task_id', 'taskId', 'id']) || pick(value, ['task_id', 'taskId', 'id']);
    if (!remoteId) fail('CLI_RECEIPT_MISSING', 'Vidu 没有返回任务编号，请到 Vidu 页面核对后再重试');
    return { status: 'processing', remoteId: String(remoteId), progress: 10 };
  },

  async status({ task, remoteId, invoke }) {
    const result = await invoke(['task', 'get', String(remoteId), '--format', 'json'], {
      timeoutMs: 3 * 60 * 1000
    });
    const value = jsonOf(result);
    if (!value) {
      if (result.code !== 0)
        return { status: 'processing', remoteId, message: messageOf(result) || 'Vidu 仍在生成' };
      return { status: 'processing', remoteId };
    }
    const state = pick(value.data || value, ['state', 'status']);
    const status = parseStatus(state);
    if (status === 'complete') {
      const outputs = resultUrls(value.data || value, task?.kind);
      if (outputs.length) return { status: 'complete', remoteId, outputs };
      return { status: 'processing', remoteId, progress: 90, message: 'Vidu 已完成，等待结果地址' };
    }
    if (status === 'failed')
      return { status: 'failed', remoteId, error: messageOf(result) || 'Vidu 任务失败' };
    return { status: 'processing', remoteId, progress: 40, message: 'Vidu 正在生成' };
  },

  async cancel({ remoteId, invoke }) {
    const result = await invoke(['task', 'cancel', String(remoteId)], { timeoutMs: 60000 });
    return result.code === 0
      ? { ok: true, message: '已在 Vidu 侧取消任务' }
      : { ok: false, message: messageOf(result) || 'Vidu 取消失败' };
  }
};
