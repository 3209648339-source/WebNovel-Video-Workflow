'use strict';
// 即梦 Dreamina CLI adapter (official `dreamina` 1.4.22, installed to %USERPROFILE%\bin).
//   dreamina version / user_credit / login
//   dreamina text2image --prompt P --resolution_type 2k [--model_version M] [--ratio r]
//   dreamina text2video --prompt P --video_resolution 720p [--duration d]
//   dreamina image2video --image PATH --prompt P --video_resolution 720p
//   dreamina frames2video --first A --last B --prompt P --video_resolution 720p
//   dreamina query_result --submit_id ID --download_dir DIR
// The account is the user's own 即梦 account; REIGNIX stores no credential.
const fs = require('node:fs');
const path = require('node:path');
const { pick, jsonOf, messageOf, parseStatus, mediaFiles } = require('./common.cjs');

const IMAGE_MODELS = ['5.0Pro', '5.0', '4.7', '4.6', '4.5', '4.1', '4.0', '3.1', '3.0'].map(
  (id) => ({ id, name: `即梦图片 ${id}` })
);
const VIDEO_MODELS = [
  'seedance2.5',
  'seedance2.0_vip',
  'seedance2.0fast_vip',
  'seedance2.0',
  'seedance2.0fast',
  'seedance2.0mini'
].map((id) => ({ id, name: id }));

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function imageTier(value) {
  const text = String(value || '').toLowerCase();
  if (text.includes('4k')) return '4k';
  if (text.includes('1.5k')) return '1.5k';
  if (text.includes('1k')) return '1k';
  return '2k';
}

function videoResolution(value) {
  const text = String(value || '').toLowerCase();
  if (text.includes('4k')) return '4k';
  if (text.includes('1080')) return '1080p';
  if (text.includes('480')) return '480p';
  return '720p';
}

module.exports = {
  id: 'jimeng',
  name: '即梦 CLI',

  async detect({ invoke }) {
    const result = await invoke(['version'], { timeoutMs: 30000 });
    const value = jsonOf(result);
    const version = value?.version || (messageOf(result).match(/\d+\.\d+\.\d+/) || [])[0] || '';
    return { installed: result.code === 0 && !!version, version, message: messageOf(result) };
  },

  async auth({ invoke }) {
    const result = await invoke(['user_credit'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    const text = `${result.stdout} ${result.stderr} ${JSON.stringify(value || {})}`;
    if (result.code !== 0 || /未检测到有效登录态|请先执行 dreamina login|login/i.test(text))
      return { loggedIn: false, message: messageOf(result) };
    return { loggedIn: true };
  },

  async credits({ invoke }) {
    const result = await invoke(['user_credit'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0)
      fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录即梦 CLI');
    const total = pick(value, ['total_credit', 'credit', 'remain_credit', 'balance', 'remaining']);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ kind }) {
    return { models: [...(kind === 'video' ? VIDEO_MODELS : IMAGE_MODELS)] };
  },

  async submit({ provider, task, refs = [], workDir, invoke }) {
    fs.mkdirSync(workDir, { recursive: true });
    const options = task.options || {};
    const images = (refs || []).filter((ref) => ref.path);
    const args = [];
    if (task.kind === 'image') {
      args.push(images.length ? 'image2image' : 'text2image', '--prompt', task.prompt);
      args.push('--resolution_type', imageTier(options.resolution));
      if (provider.model) args.push('--model_version', provider.model);
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--ratio', String(options.aspectRatio));
      const count = Number(options.count || options.n || 1);
      if (Number.isFinite(count) && count > 1)
        args.push('--generate_num', String(Math.min(10, Math.floor(count))));
      for (const image of images.slice(0, 4)) args.push('--image', image.path);
    } else if (task.kind === 'video') {
      if (task.mode === 'first-last-frame') {
        args.push('frames2video');
        if (images[0]) args.push('--first', images[0].path);
        if (images[1]) args.push('--last', images[1].path);
      } else if (images.length) {
        args.push('image2video', '--image', images[0].path);
      } else {
        args.push('text2video');
      }
      args.push('--prompt', task.prompt);
      args.push('--video_resolution', videoResolution(options.resolution));
      if (provider.model) args.push('--model_version', provider.model);
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--ratio', String(options.aspectRatio));
    } else {
      fail('CLI_CHANNEL_KIND', '即梦 CLI 只支持图片和视频生成');
    }
    const result = await invoke(args, { timeoutMs: 10 * 60 * 1000, cwd: workDir });
    const value = jsonOf(result);
    const text = `${result.stdout} ${result.stderr}`;
    if (/AigcComplianceConfirmationRequired/.test(text))
      fail(
        'CLI_COMPLIANCE_REQUIRED',
        '该模型首次使用需要先在即梦网页版用它生成一次，完成后再回到软件重试'
      );
    if (/未检测到有效登录态|dreamina login/.test(text))
      fail('CLI_AUTH_REQUIRED', '即梦 CLI 需要先运行 dreamina login');
    const remoteId = pick(value || {}, ['submit_id', 'submitId', 'task_id', 'taskId', 'id']);
    if (!remoteId) {
      if (result.code !== 0)
        fail(
          'CLI_SUBMIT_FAILED',
          messageOf(result) || '即梦提交失败；未返回任务编号，不会自动重新提交'
        );
      fail('CLI_RECEIPT_MISSING', '即梦没有返回 submit_id，请到即梦页面核对后再重试');
    }
    return { status: 'processing', remoteId: String(remoteId), progress: 10 };
  },

  async status({ task, remoteId, workDir, invoke }) {
    fs.mkdirSync(workDir, { recursive: true });
    const result = await invoke(
      ['query_result', '--submit_id', String(remoteId), '--download_dir', workDir],
      { timeoutMs: 5 * 60 * 1000, cwd: workDir }
    );
    const value = jsonOf(result);
    const files = mediaFiles(workDir, task?.kind || 'video');
    const stateText =
      (value && pick(value, ['status', 'gen_status', 'state', 'task_status'])) ||
      `${result.stdout} ${result.stderr}`;
    const status = parseStatus(stateText);
    if (status === 'complete') {
      if (files.length)
        return { status: 'complete', remoteId, outputs: files.map((file) => ({ file })) };
      const urls = (value?.urls || value?.results || value?.media || [])
        .map((item) => (typeof item === 'string' ? item : pick(item, ['url', 'download_url'])))
        .filter((url) => typeof url === 'string' && /^https:\/\//.test(url))
        .slice(0, 4)
        .map((url) => ({ url }));
      if (urls.length) return { status: 'complete', remoteId, outputs: urls };
      return { status: 'processing', remoteId, progress: 90, message: '即梦已完成，等待本地下载' };
    }
    if (status === 'failed')
      return { status: 'failed', remoteId, error: messageOf(result) || '即梦任务失败' };
    return { status: 'processing', remoteId, progress: 40, message: '即梦正在生成' };
  },

  async cancel() {
    return { ok: false, message: '即梦 CLI 未提供撤销命令；已停止本机等待，远端任务仍会保留' };
  }
};
