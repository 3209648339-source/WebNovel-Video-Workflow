'use strict';
// Higgsfield CLI adapter (higgsfield 1.2.2, official).
//   higgsfield --version
//   higgsfield account status --json
//   higgsfield model list --json
//   higgsfield generate create <model> --prompt P [--image PATH] --wait --json
// Generation blocks with --wait and prints result URLs; this adapter reports
// completion only when the CLI output contains a real result URL.
const { pick, jsonOf, messageOf, collectModelIds } = require('./common.cjs');

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function urlsOf(value) {
  const found = [];
  const walk = (node, depth) => {
    if (depth > 6 || node === null || typeof node !== 'object' || found.length >= 4) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (
        typeof child === 'string' &&
        /^(url|download_url|video_url|image_url|result_url)$/i.test(key) &&
        /^https:\/\//.test(child)
      )
        found.push(child);
      else walk(child, depth + 1);
    }
  };
  walk(value, 0);
  return [...new Set(found)].slice(0, 4).map((url) => ({ url }));
}

module.exports = {
  id: 'higgsfield',
  name: 'Higgsfield CLI',

  async detect({ invoke }) {
    const result = await invoke(['--version'], { timeoutMs: 30000 });
    const text = `${result.stdout}${result.stderr}`;
    const version = (text.match(/\d+\.\d+\.\d+/) || [])[0] || '';
    return { installed: result.code === 0 && !!version, version, message: messageOf(result) };
  },

  async auth({ invoke }) {
    const result = await invoke(['account', 'status', '--json'], { timeoutMs: 45000 });
    const text = `${result.stdout} ${result.stderr}`;
    if (
      /no workspace selected|not authenticated|not logged in|login/i.test(text) &&
      result.code !== 0
    )
      return { loggedIn: false, message: '尚未登录或未选择工作区，请先运行 higgsfield auth login' };
    if (result.code !== 0) return { loggedIn: false, message: messageOf(result) };
    return { loggedIn: true };
  },

  async credits({ invoke }) {
    const result = await invoke(['account', 'status', '--json'], { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0)
      fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录 Higgsfield CLI');
    const total = pick(value, ['credits', 'available_credits', 'balance', 'availableCredits']);
    const credit = typeof total === 'object' ? pick(total, ['available', 'total']) : total;
    return { value: credit === undefined ? null : credit, raw: value };
  },

  async models({ kind, invoke }) {
    const args = ['model', 'list', '--json'];
    if (kind === 'video') args.push('--video');
    const result = await invoke(args, { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value) return { models: [] };
    return { models: [...collectModelIds(value).values()].slice(0, 200) };
  },

  async submit({ provider, task, refs = [], invoke }) {
    const model = String(provider.model || '').trim();
    if (!model) fail('CLI_MODEL_REQUIRED', '请先在设置里填写 Higgsfield 模型/工作流名称');
    const args = ['--json', 'generate', 'create', model, '--prompt', task.prompt, '--wait'];
    const options = task.options || {};
    const images = (refs || []).filter((ref) => ref.path).map((ref) => ref.path);
    if (task.kind === 'video') {
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--aspect-ratio', String(options.aspectRatio));
      if (images[0]) args.push('--start-image', images[0]);
      if (images[1]) args.push('--end-image', images[1]);
      else if (images[0]) args.push('--image-references', images[0]);
    } else {
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--aspect-ratio', String(options.aspectRatio));
      for (const image of images.slice(0, 4)) args.push('--image', image);
    }
    args.push('--wait-timeout', '20m');
    const result = await invoke(args, { timeoutMs: 25 * 60 * 1000 });
    const value = jsonOf(result);
    const outputs = urlsOf(value);
    if (outputs.length) return { status: 'complete', outputs };
    const text = `${result.stdout} ${result.stderr}`;
    if (/not logged in|unauthorized|401/i.test(text))
      fail('CLI_AUTH_REQUIRED', '请先运行 higgsfield auth login');
    if (result.code !== 0)
      fail('CLI_SUBMIT_FAILED', messageOf(result) || 'Higgsfield 生成失败，未返回结果地址');
    fail('CLI_OUTPUT_MISSING', 'Higgsfield 未返回可识别的结果地址，请到 Higgsfield 页面核对');
  },

  async status() {
    return { status: 'failed', error: 'Higgsfield 任务为同步等待，不应进入轮询' };
  },

  async cancel() {
    return { ok: false, message: 'Higgsfield CLI 为同步等待，无法撤销；已停止本机等待' };
  }
};
