'use strict';
// PixVerse / 爱诗 CLI adapter (pixverse 1.4.22, official).
//   pixverse --json auth status
//   pixverse --json account info
//   pixverse --json create image --prompt P [--image PATH] [--model M] [--quality Q]
//   pixverse --json create video --prompt P [--image PATH] ... --no-wait
//   pixverse --json task status ID --type video|image
// The account is the user's own PixVerse account; REIGNIX stores no credential.
const { pick, jsonOf, messageOf, parseStatus, collectModelIds } = require('./common.cjs');

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function urlsOf(value) {
  const found = [];
  const walk = (node, depth) => {
    if (depth > 5 || node === null || typeof node !== 'object' || found.length >= 4) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    for (const key of ['url', 'download_url', 'video_url', 'image_url', 'preview_url']) {
      const value = node[key];
      if (typeof value === 'string' && /^https:\/\//.test(value)) found.push(value);
    }
    for (const child of Object.values(node)) walk(child, depth + 1);
  };
  walk(value, 0);
  return [...new Set(found)].slice(0, 4).map((url) => ({ url }));
}

function taskIdOf(value) {
  const direct = pick(value || {}, ['task_id', 'taskId', 'id', 'video_id', 'image_id']);
  if (direct !== undefined && direct !== null && direct !== '') return String(direct);
  const ids = [];
  const walk = (node, depth) => {
    if (depth > 4 || node === null || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      if (/^(task_?id|id)$/i.test(key) && (typeof child === 'string' || typeof child === 'number'))
        ids.push(String(child));
      else walk(child, depth + 1);
    }
  };
  walk(value, 0);
  return ids[0] || '';
}

module.exports = {
  id: 'pixverse',
  name: 'PixVerse CLI',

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
    const result = await invoke(['--json', 'auth', 'status'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    const text = `${result.stdout} ${result.stderr}`;
    if (/not logged in|未登录|auth login/i.test(text)) return { loggedIn: false };
    if (result.code !== 0 && !value) return { loggedIn: false, message: messageOf(result) };
    if (value && (value.loggedIn === false || value.authenticated === false))
      return { loggedIn: false };
    return { loggedIn: true };
  },

  async credits({ invoke }) {
    const result = await invoke(['--json', 'account', 'info'], { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0)
      fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录 PixVerse CLI');
    const total = pick(value, ['credit', 'credits', 'balance', 'remaining', 'total_credits']);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ invoke }) {
    const result = await invoke(['--json', 'capabilities'], { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value) return { models: [] };
    const models = [...collectModelIds(value).values()].slice(0, 100);
    return { models };
  },

  async submit({ provider, task, refs = [], invoke }) {
    const options = task.options || {};
    const images = (refs || []).filter((ref) => ref.path).map((ref) => ref.path);
    const idempotency = task.id ? ['--idempotency-key', String(task.id)] : [];
    if (task.kind === 'image') {
      const args = ['--json', 'create', 'image', '--prompt', task.prompt];
      if (provider.model) args.push('--model', provider.model);
      if (options.resolution) args.push('--quality', String(options.resolution));
      if (images[0]) args.push('--image', images[0]);
      const result = await invoke(args, { timeoutMs: 15 * 60 * 1000 });
      const value = jsonOf(result);
      const outputs = urlsOf(value);
      if (outputs.length) return { status: 'complete', outputs };
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || 'PixVerse 生图失败；未返回结果');
      const remoteId = taskIdOf(value);
      if (remoteId) return { status: 'processing', remoteId, progress: 20 };
      fail('CLI_RECEIPT_MISSING', 'PixVerse 没有返回任务或结果，请到 PixVerse 页面核对');
    }
    if (task.kind === 'video') {
      const args = ['--json', 'create', 'video', '--prompt', task.prompt, '--no-wait'];
      if (provider.model) args.push('--model', provider.model);
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.resolution) args.push('--quality', String(options.resolution));
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--aspect-ratio', String(options.aspectRatio));
      if (images[0]) args.push('--image', images[0]);
      args.push(...idempotency);
      const result = await invoke(args, { timeoutMs: 5 * 60 * 1000 });
      const value = jsonOf(result);
      const remoteId = taskIdOf(value);
      if (!remoteId) {
        if (result.code !== 0)
          fail('CLI_SUBMIT_FAILED', messageOf(result) || 'PixVerse 提交失败；未返回任务编号');
        fail('CLI_RECEIPT_MISSING', 'PixVerse 没有返回任务编号，请到 PixVerse 页面核对');
      }
      return { status: 'processing', remoteId, progress: 10 };
    }
    fail('CLI_CHANNEL_KIND', 'PixVerse CLI 只支持图片和视频生成');
  },

  async status({ task, remoteId, invoke }) {
    const type = task?.kind === 'image' ? 'image' : 'video';
    const result = await invoke(['--json', 'task', 'status', String(remoteId), '--type', type], {
      timeoutMs: 3 * 60 * 1000
    });
    const value = jsonOf(result);
    if (!value) {
      if (result.code !== 0)
        return {
          status: 'processing',
          remoteId,
          message: messageOf(result) || 'PixVerse 仍在生成'
        };
      return { status: 'processing', remoteId };
    }
    const statusText = JSON.stringify(value);
    const state =
      pick(value, ['status', 'state', 'task_status']) ||
      (Array.isArray(value) ? pick(value[0] || {}, ['status', 'state']) : '');
    const status = parseStatus(state || statusText);
    if (status === 'complete') {
      const outputs = urlsOf(value);
      if (outputs.length) return { status: 'complete', remoteId, outputs };
      return {
        status: 'processing',
        remoteId,
        progress: 90,
        message: 'PixVerse 已完成，等待结果地址'
      };
    }
    if (status === 'failed')
      return { status: 'failed', remoteId, error: messageOf(result) || 'PixVerse 任务失败' };
    return { status: 'processing', remoteId, progress: 40, message: 'PixVerse 正在生成' };
  },

  async cancel() {
    return { ok: false, message: 'PixVerse CLI 未提供撤销命令；已停止本机等待，远端任务仍会保留' };
  }
};
