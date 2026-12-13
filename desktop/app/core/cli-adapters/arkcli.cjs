'use strict';
// 火山方舟 arkcli adapter (arkcli 1.0.50, official).
//   arkcli --version / arkcli auth status
//   arkcli resources list --modality image|video --format json
//   arkcli +gen --model M --modality image|video [--input ROLE:@path] --save-to DIR --format json
//   arkcli gen get <task_id> --save-to DIR --format json   (video async)
// Images return synchronously with local_path/output_url; videos return task_id +
// status.phase and are polled through gen get. The account is the user's own ARK
// profile; REIGNIX stores no credential.
const fs = require('node:fs');
const path = require('node:path');
const { pick, jsonOf, messageOf, mediaFiles } = require('./common.cjs');

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function localFiles(value, workDir) {
  const found = [];
  const walk = (node, depth) => {
    if (depth > 6 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'local_path' && typeof child === 'string' && child) found.push(child);
      else walk(child, depth + 1);
    }
  };
  walk(value, 0);
  const inside = found.filter((file) => {
    try {
      const resolved = path.resolve(file);
      return (
        resolved.startsWith(path.resolve(workDir) + path.sep) && fs.statSync(resolved).size > 0
      );
    } catch {
      return false;
    }
  });
  return inside.slice(0, 4).map((file) => ({ file }));
}

function taskIdOf(value) {
  const direct = pick(value || {}, ['task_id', 'taskId', 'id']);
  return direct === undefined || direct === null ? '' : String(direct);
}

module.exports = {
  id: 'arkcli',
  name: '火山方舟 arkcli',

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
    const result = await invoke(['auth', 'status'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (value && value.logged_in === true) return { loggedIn: true };
    if (value && value.logged_in === false)
      return {
        loggedIn: false,
        message: '尚未登录，请运行 arkcli auth login 或 arkcli auth login volc-sso'
      };
    return { loggedIn: result.code === 0 };
  },

  async credits({ invoke }) {
    const result = await invoke(['usage', 'plan', '--format', 'json'], { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0) return { value: null, raw: value || {} };
    const total = pick(value, ['remaining', 'balance', 'total']);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ kind, invoke }) {
    const result = await invoke(
      ['resources', 'list', '--modality', kind === 'video' ? 'video' : 'image', '--format', 'json'],
      { timeoutMs: 60000 }
    );
    const value = jsonOf(result);
    const items = value?.items || value?.data?.items || [];
    const models = (Array.isArray(items) ? items : [])
      .map((item) => {
        const id = pick(item, ['id', 'model', 'model_name', 'name']);
        if (!id) return null;
        return { id: String(id), name: String(pick(item, ['display_name', 'name']) || id) };
      })
      .filter(Boolean)
      .slice(0, 200);
    return { models };
  },

  async submit({ provider, task, refs = [], workDir, invoke }) {
    fs.mkdirSync(workDir, { recursive: true });
    const options = task.options || {};
    const args = ['+gen'];
    if (provider.model) args.push('--model', provider.model);
    args.push('--modality', task.kind === 'video' ? 'video' : 'image');
    args.push('--save-to', workDir, '--no-gallery', '--no-open', '--format', 'json');
    const images = (refs || []).filter((ref) => ref.path);
    if (task.kind === 'video') {
      const omni = task.mode === 'multimodal-to-video';
      for (const ref of omni ? images : images.slice(0, 4)) {
        const role =
          omni
            ? 'ref'
            : ref.role === 'last_frame'
            ? 'last_frame'
            : ref.role === 'first_frame'
              ? 'first_frame'
              : 'reference_image';
        args.push('--input', `${role}:@${ref.path}`);
      }
      if (omni && provider.model.startsWith('doubao-seedance-2-5-'))
        args.push('--extra-body', JSON.stringify({ omni_reference_task_type: 'reference' }));
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.resolution) args.push('--resolution', String(options.resolution));
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--ratio', String(options.aspectRatio));
    } else {
      for (const ref of images.slice(0, 4)) args.push('--input', `@${ref.path}`);
      if (options.resolution) args.push('--size', String(options.resolution));
    }
    args.push(task.prompt);
    const result = await invoke(args, { timeoutMs: 15 * 60 * 1000 });
    const value = jsonOf(result);
    const text = `${result.stdout} ${result.stderr}`;
    if (/未登录|not logged|auth login|401|403/i.test(text) && result.code !== 0)
      fail('CLI_AUTH_REQUIRED', '请先运行 arkcli auth login 完成火山方舟登录');
    const files = localFiles(value, workDir);
    if (task.kind === 'image') {
      if (files.length) return { status: 'complete', outputs: files };
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || 'arkcli 生图失败，未产生本地文件');
      const remoteId = taskIdOf(value);
      if (remoteId) return { status: 'processing', remoteId, progress: 30 };
      fail('CLI_OUTPUT_MISSING', 'arkcli 未返回可登记的图片文件');
    }
    const remoteId = taskIdOf(value);
    if (!remoteId) {
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || 'arkcli 提交失败；未返回 task_id');
      fail('CLI_RECEIPT_MISSING', 'arkcli 没有返回 task_id，请到方舟控制台核对');
    }
    return { status: 'processing', remoteId, progress: 10 };
  },

  async status({ task, remoteId, workDir, invoke }) {
    fs.mkdirSync(workDir, { recursive: true });
    const result = await invoke(
      ['gen', 'get', String(remoteId), '--save-to', workDir, '--format', 'json'],
      { timeoutMs: 10 * 60 * 1000 }
    );
    const value = jsonOf(result);
    const files = localFiles(value, workDir);
    const phase = String(pick(value || {}, ['status.phase', 'phase', 'state']) || '');
    if (phase === 'succeeded' || phase === 'success') {
      if (files.length) return { status: 'complete', remoteId, outputs: files };
      const fallback = mediaFiles(workDir, task?.kind || 'video');
      if (fallback.length)
        return { status: 'complete', remoteId, outputs: fallback.map((file) => ({ file })) };
      return {
        status: 'processing',
        remoteId,
        progress: 90,
        message: 'arkcli 已完成，正在等待本地文件'
      };
    }
    if (phase === 'failed' || phase === 'cancelled')
      return { status: 'failed', remoteId, error: messageOf(result) || 'arkcli 任务失败' };
    return { status: 'processing', remoteId, progress: 40, message: '火山方舟正在生成' };
  },

  async cancel() {
    return { ok: false, message: 'arkcli 未提供撤销命令；已停止本机等待，远端任务仍会保留' };
  }
};
