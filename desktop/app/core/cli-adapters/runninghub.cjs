'use strict';

const path = require('node:path');
const { jsonOf, messageOf, mediaFiles, pick } = require('./common.cjs');
const MODEL = 'kling-v3.0-pro';

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

module.exports = {
  id: 'runninghub',
  async detect({ invoke }) {
    const output = await invoke(['--version'], { timeoutMs: 12000 });
    return {
      installed: output.code === 0,
      version: messageOf(output).match(/\d+\.\d+\.\d+/)?.[0] || ''
    };
  },
  async auth({ invoke }) {
    const output = await invoke(['--json', 'check'], { timeoutMs: 30000 });
    const payload = jsonOf(output);
    return {
      loggedIn: output.code === 0 && payload?.status === 'ready',
      message: messageOf(output)
    };
  },
  async credits() {
    return { value: null };
  },
  async models() {
    return { models: [{ id: MODEL, name: 'RunningHub · 可灵 3.0 Pro' }] };
  },
  async submit({ provider, task, refs, workDir, invoke }) {
    if (provider.model !== MODEL || !['text-to-video', 'image-to-video'].includes(task.mode))
      fail('CLI_MODE_UNSUPPORTED', 'RunningHub CLI 当前支持可灵 3.0 Pro 的文生和图生视频。');
    const output = await invoke(
      [
        '--json',
        'model',
        'run',
        '-e',
        provider.model + '/' + task.mode,
        '-p',
        task.prompt,
        '--param',
        'duration=' + task.options.duration,
        '--param',
        'sound=' + (task.options.audio ?? true),
        ...(refs.length
          ? ['-i', refs[0].path]
          : ['--param', 'aspectRatio=' + task.options.aspectRatio]),
        '-o',
        path.join(workDir, 'runninghub-video.mp4')
      ],
      { timeoutMs: 25 * 60 * 1000, cwd: workDir }
    );
    const files = mediaFiles(workDir, 'video');
    if (files.length && output.code === 0)
      return { status: 'complete', outputs: [{ file: files[0] }] };
    const data = jsonOf(output);
    const id =
      pick(data, ['taskId', 'task_id']) ??
      pick(data?.data, ['taskId', 'task_id']) ??
      pick(data?.detail, ['taskId', 'task_id']);
    if (id) return { status: 'processing', remoteId: String(id) };
    fail(
      'CLI_RECEIPT_MISSING',
      'RunningHub CLI 未返回视频或任务编号，请在 RunningHub 核对原任务。'
    );
  },
  async status({ remoteId, queryRunningHub }) {
    if (!queryRunningHub)
      fail('CLI_STATUS_UNAVAILABLE', '暂时无法查询 RunningHub 原任务，已保留任务编号。');
    return queryRunningHub(remoteId);
  }
};
