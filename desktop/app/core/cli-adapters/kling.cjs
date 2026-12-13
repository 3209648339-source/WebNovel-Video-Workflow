'use strict';
// 可灵 Kling CLI adapter (@klingai/cli-cn 0.2.4, official).
//   kling account --quiet            → JSON membership + credits
//   kling who_am_i --quiet           → JSON identity/models/params
//   kling text_to_image --model M --prompt P [params]
//   kling text_to_video --model M --prompt P [params]
//   kling image_to_video --model M --prompt P --image PATH
//   kling query_tasks ID --quiet     → JSON status + works[].url
// The account is the user's own Kling account; REIGNIX stores no credential.
const {
  pick,
  jsonOf,
  messageOf,
  isLoginFailure,
  parseStatus,
  collectModelIds
} = require('./common.cjs');

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function outputUrls(value) {
  const works = [
    ...(Array.isArray(value?.works) ? value.works : []),
    ...(Array.isArray(value?.data?.works) ? value.data.works : []),
    ...(Array.isArray(value?.result?.works) ? value.result.works : [])
  ];
  return works
    .map((work) => pick(work, ['url', 'urlWithoutWatermark', 'previewUrl']))
    .filter((url) => typeof url === 'string' && /^https:\/\//.test(url))
    .slice(0, 4)
    .map((url) => ({ url }));
}

module.exports = {
  id: 'kling',
  name: '可灵 CLI',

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
    const result = await invoke(['account', '--quiet'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (result.code !== 0 || isLoginFailure(result, value))
      return { loggedIn: false, message: messageOf(result) };
    return { loggedIn: true };
  },

  async credits({ invoke }) {
    const result = await invoke(['account', '--quiet'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0)
      fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录可灵 CLI');
    const total = pick(value, [
      'availableRemainCredits',
      'availableRemainCredit',
      'remainCredits',
      'credits',
      'inspiration'
    ]);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ invoke }) {
    const result = await invoke(['who_am_i', '--quiet'], { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0) {
      if (isLoginFailure(result, value))
        fail('CLI_AUTH_REQUIRED', '模型查询需要有效登录，请先运行 kling login');
      return { models: [], message: messageOf(result) };
    }
    const models = [...collectModelIds(value).values()].slice(0, 200);
    return {
      models,
      message: models.length ? '' : '可灵没有返回可识别的模型列表，可手动填写模型名'
    };
  },

  async submit({ provider, task, refs = [], workDir, invoke }) {
    const images = (refs || []).filter((ref) => ref.path).map((ref) => ref.path);
    const args = [];
    const options = task.options || {};
    if (task.kind === 'image') {
      const command = images.length ? 'image_to_image' : 'text_to_image';
      args.push(command, '--model', provider.model || '');
      if (!provider.model) fail('CLI_MODEL_REQUIRED', '请先在设置里填写可灵图片模型名称');
      args.push('--prompt', task.prompt);
      if (options.aspectRatio) args.push('--aspectRatio', String(options.aspectRatio));
      if (options.resolution) args.push('--resolution', String(options.resolution));
      for (const image of images.slice(0, 4)) args.push('--image', image);
    } else if (task.kind === 'video') {
      if (task.mode === 'first-last-frame')
        fail('CLI_MODE_UNSUPPORTED', '可灵 CLI 当前适配暂不支持首尾帧，请改选图生视频或文生视频');
      const command = images.length ? 'image_to_video' : 'text_to_video';
      args.push(command, '--model', provider.model || '');
      if (!provider.model) fail('CLI_MODEL_REQUIRED', '请先在设置里填写可灵视频模型名称');
      args.push('--prompt', task.prompt);
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.aspectRatio) args.push('--aspectRatio', String(options.aspectRatio));
      if (options.resolution) args.push('--resolution', String(options.resolution));
      for (const image of images.slice(0, 2)) args.push('--image', image);
    } else {
      fail('CLI_CHANNEL_KIND', '可灵 CLI 只支持图片和视频生成');
    }
    args.push('--quiet');
    const result = await invoke(args, { timeoutMs: 10 * 60 * 1000, cwd: workDir });
    const value = jsonOf(result);
    if (result.code !== 0 && !value) {
      if (isLoginFailure(result, value))
        fail('CLI_AUTH_REQUIRED', '可灵 CLI 需要先运行 kling login');
      fail(
        'CLI_SUBMIT_FAILED',
        messageOf(result) || '可灵提交失败；未返回任务编号，不会自动重新提交'
      );
    }
    const remoteId = pick(value || {}, [
      'generationId',
      'generation_id',
      'taskId',
      'task_id',
      'id'
    ]);
    if (!remoteId) fail('CLI_RECEIPT_MISSING', '可灵没有返回任务编号，请到可灵页面核对后再重试');
    return { status: 'processing', remoteId: String(remoteId), progress: 10 };
  },

  async status({ provider, task, remoteId, invoke }) {
    const result = await invoke(['query_tasks', String(remoteId), '--quiet'], {
      timeoutMs: 3 * 60 * 1000
    });
    const value = jsonOf(result);
    if (!value) {
      if (result.code !== 0)
        return { status: 'processing', remoteId, message: messageOf(result) || '可灵仍在生成' };
      return { status: 'processing', remoteId };
    }
    const state = pick(value, ['status', 'state', 'taskStatus']);
    const status = parseStatus(state);
    if (status === 'complete') {
      const outputs = outputUrls(value);
      if (outputs.length) return { status: 'complete', remoteId, outputs };
      return { status: 'processing', remoteId, progress: 90, message: '可灵已完成，等待结果地址' };
    }
    if (status === 'failed')
      return { status: 'failed', remoteId, error: messageOf(result) || '可灵任务失败' };
    return { status: 'processing', remoteId, progress: 40, message: '可灵正在生成' };
  },

  async cancel() {
    return { ok: false, message: '可灵 CLI 未提供撤销命令；已停止本机等待，远端任务仍会保留' };
  }
};
