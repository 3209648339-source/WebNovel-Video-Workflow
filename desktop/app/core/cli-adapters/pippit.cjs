'use strict';
// 小云雀 Pippit CLI adapter (official @pippit-dev/cli).
// Commands verified against the installed CLI 1.0.57 help on Windows:
//   pippit-tool-cli status | get-credit-balance | model list --type image|video
//   pippit-tool-cli generate-image --prompt --model --ratio --resolution --image
//   pippit-tool-cli generate-video --prompt --model --duration --ratio --image ...
//   pippit-tool-cli query-result --thread-id --run-id --download-dir
// The account is the user's own 小云雀 account; REIGNIX stores no credential.
const fs = require('node:fs');
const path = require('node:path');

const MAX_OUTPUTS = 4;
const IMAGE_RATIO = { '1:1': '6', '16:9': '2', '9:16': '3', adaptive: '0' };

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function pick(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
}

function jsonOf(result) {
  const text = String(result?.stdout || '').trim();
  if (!text) return null;
  const candidates = [text];
  const last = text.split(/\r?\n/).filter(Boolean).pop();
  if (last) candidates.push(last);
  const start = text.search(/[[{]/);
  if (start >= 0) candidates.push(text.slice(start));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {}
  }
  return null;
}

function messageOf(result) {
  const text = String(result?.stderr || '').trim() || String(result?.stdout || '').trim();
  return text
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-3)
    .join(' ')
    .slice(0, 400);
}

function parseStatus(value) {
  const text = String(value ?? '').toLowerCase();
  if (/(success|succeed|completed|complete|done)/.test(text)) return 'complete';
  if (/(fail|error|cancel|reject)/.test(text)) return 'failed';
  return 'processing';
}

function mediaFiles(dir, kind) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const exts = kind === 'video' ? ['.mp4', '.mov', '.webm'] : ['.png', '.jpg', '.jpeg', '.webp'];
  return names
    .filter((name) => exts.includes(path.extname(name).toLowerCase()))
    .map((name) => path.join(dir, name))
    .filter((file) => {
      try {
        return fs.statSync(file).size > 0;
      } catch {
        return false;
      }
    })
    .slice(0, MAX_OUTPUTS);
}

function splitRemoteId(remoteId) {
  const value = String(remoteId || '');
  const [threadId, runId] = value.includes(':') ? value.split(':') : ['', value];
  if (!/^[A-Za-z0-9_.-]{1,200}$/.test(threadId || '') && threadId)
    fail('CLI_RECEIPT_INVALID', '小云雀任务编号无效');
  if (!/^[A-Za-z0-9_.-]{1,200}$/.test(runId || ''))
    fail('CLI_RECEIPT_INVALID', '小云雀任务编号无效');
  return { threadId, runId };
}

module.exports = {
  id: 'pippit',
  name: '小云雀 CLI',

  async detect({ invoke }) {
    const result = await invoke(['--version'], { timeoutMs: 30000 });
    const text = `${result.stdout}${result.stderr}`.trim();
    const version = (text.match(/\d+\.\d+\.\d+/) || [])[0] || '';
    return { installed: result.code === 0 && !!version, version, message: messageOf(result) };
  },

  async auth({ invoke }) {
    const result = await invoke(['status'], { timeoutMs: 30000 });
    const value = jsonOf(result);
    if (value && typeof value === 'object')
      return { loggedIn: !!value.logged_in, account: value.account || value.email || '' };
    if (result.code !== 0) return { loggedIn: false, message: messageOf(result) };
    return { loggedIn: /已登录|logged in/i.test(`${result.stdout}${result.stderr}`) };
  },

  async credits({ invoke }) {
    const result = await invoke(['get-credit-balance'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (!value) {
      if (result.code !== 0) fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录小云雀 CLI');
      fail('CLI_INVALID_RESPONSE', '小云雀没有返回可识别的积分信息');
    }
    const total = pick(value, ['total_remain_amount', 'total_remain', 'remain_amount', 'credits']);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ kind, invoke }) {
    const result = await invoke(['model', 'list', '--type', kind === 'video' ? 'video' : 'image'], {
      timeoutMs: 60000
    });
    const value = jsonOf(result);
    if (!value) {
      if (result.code !== 0) fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录小云雀 CLI');
      return { models: [], message: '小云雀没有返回可识别的模型列表' };
    }
    const list = Array.isArray(value) ? value : value.models || value.items || value.data || [];
    const models = (Array.isArray(list) ? list : [])
      .map((item) => {
        if (typeof item === 'string') return { id: item, name: item };
        const name = pick(item, ['name', 'model_name', 'display_name', 'title']);
        const id = pick(item, ['key', 'model', 'value', 'id']);
        if (!name && !id) return null;
        return { id: String(id || name), name: String(name || id) };
      })
      .filter(Boolean)
      .slice(0, 200);
    return { models, message: '' };
  },

  async submit({ provider, task, refs = [], workDir, invoke }) {
    fs.mkdirSync(workDir, { recursive: true });
    const args = [];
    const images = (refs || []).filter((r) => r.path).map((r) => r.path);
    if (task.kind === 'image') {
      args.push('generate-image', '--prompt', task.prompt);
      if (provider.model) args.push('--model', provider.model);
      const options = task.options || {};
      const ratio = IMAGE_RATIO[String(options.aspectRatio || '')];
      if (ratio) args.push('--ratio', ratio);
      if (options.resolution) args.push('--resolution', String(options.resolution));
      const count = Number(options.count || options.n || 1);
      if (Number.isFinite(count) && count > 0)
        args.push('--generate-image-count', String(Math.min(4, Math.floor(count))));
      for (const image of images.slice(0, 10)) args.push('--image', image);
      args.push('--source', 'reignix');
    } else if (task.kind === 'video') {
      args.push('generate-video', '--prompt', task.prompt);
      if (provider.model) args.push('--model', provider.model);
      const options = task.options || {};
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.aspectRatio) args.push('--ratio', String(options.aspectRatio));
      if (options.resolution) args.push('--resolution', String(options.resolution));
      if (task.mode === 'first-last-frame') args.push('--generate-type', '1');
      if (options.seed !== undefined) args.push('--seed', String(Math.floor(Number(options.seed))));
      for (const image of images.slice(0, 4)) args.push('--image', image);
      args.push('--source', 'reignix');
    } else {
      fail('CLI_CHANNEL_KIND', '小云雀 CLI 只支持图片和视频生成');
    }
    args.push('--team-id', '0');
    const result = await invoke(args, { timeoutMs: 10 * 60 * 1000, cwd: workDir });
    const value = jsonOf(result);
    if (!value) {
      if (result.code !== 0)
        fail(
          'CLI_SUBMIT_FAILED',
          messageOf(result) || '小云雀提交失败；未返回任务编号，不会自动重新提交'
        );
      fail('CLI_RECEIPT_MISSING', '小云雀没有返回任务编号，请到小云雀网页核对后再重试');
    }
    const threadId = pick(value, ['thread_id', 'threadId', 'thread']);
    const runId = pick(value, ['run_id', 'runId', 'run']);
    const direct = pick(value, ['task_id', 'taskId', 'submit_id']);
    if (!runId && !direct)
      fail('CLI_RECEIPT_MISSING', '小云雀没有返回任务编号，请到小云雀网页核对后再重试');
    const remoteId = runId ? `${threadId || ''}:${runId}` : String(direct);
    return {
      status: 'processing',
      remoteId,
      progress: 10,
      link: pick(value, ['web_thread_link', 'thread_link', 'url']) || ''
    };
  },

  async status({ task, remoteId, workDir, invoke }) {
    fs.mkdirSync(workDir, { recursive: true });
    const { threadId, runId } = splitRemoteId(remoteId);
    const args = ['query-result', '--run-id', runId, '--download-dir', workDir];
    if (threadId) args.push('--thread-id', threadId);
    args.push('--team-id', '0');
    const result = await invoke(args, { timeoutMs: 3 * 60 * 1000, cwd: workDir });
    const value = jsonOf(result);
    const files = mediaFiles(workDir, task?.kind || 'video');
    const stateText = String(
      (value && (pick(value, ['status', 'state', 'run_status', 'gen_status']) || '')) ||
        `${result.stdout} ${result.stderr}`
    );
    const status = parseStatus(stateText);
    if (status === 'complete') {
      if (!files.length)
        return {
          status: 'processing',
          remoteId,
          progress: 90,
          message: '小云雀任务已完成，正在等待本地下载结果'
        };
      return { status: 'complete', remoteId, outputs: files.map((file) => ({ file })) };
    }
    if (status === 'failed')
      return {
        status: 'failed',
        remoteId,
        error: messageOf(result) || '小云雀任务失败'
      };
    return { status: 'processing', remoteId, progress: 40, message: '小云雀正在生成' };
  },

  async cancel() {
    return { ok: false, message: '小云雀 CLI 未提供撤销命令；已停止本机等待，远端任务仍会保留' };
  }
};
