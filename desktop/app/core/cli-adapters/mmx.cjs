'use strict';
// MiniMax / 海螺 CLI adapter (mmx 1.0.29, official).
//   mmx auth status --output json
//   mmx quota show --output json
//   mmx image generate --prompt P --model M --out-dir DIR --output json
//   mmx video generate --prompt P --model M --download FILE --output json
// Both generate commands block until the result is written locally, so this
// adapter reports completion only after the media file exists on disk.
const fs = require('node:fs');
const path = require('node:path');
const { pick, jsonOf, messageOf, mediaFiles } = require('./common.cjs');

const IMAGE_MODELS = [
  { id: 'MiniMax-H3-Image', name: 'MiniMax H3 Image' },
  { id: 'image-01', name: 'image-01' },
  { id: 'image-01-live', name: 'image-01-live' }
];
const VIDEO_MODELS = [
  { id: 'MiniMax-H3', name: 'MiniMax H3（文/图/视频/音频）' },
  { id: 'MiniMax-Hailuo-2.3', name: 'Hailuo 2.3' },
  { id: 'MiniMax-Hailuo-2.3-Fast', name: 'Hailuo 2.3 Fast' },
  { id: 'Hailuo-02', name: 'Hailuo 02（首尾帧）' },
  { id: 'S2V-01', name: 'S2V-01（主体参考）' }
];

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

module.exports = {
  id: 'minimax',
  name: '海螺 MiniMax CLI（mmx）',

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
    const result = await invoke(['auth', 'status', '--output', 'json'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (result.code !== 0 || JSON.stringify(value || {}).includes('No credentials'))
      return { loggedIn: false, message: messageOf(result) };
    return { loggedIn: true };
  },

  async credits({ invoke }) {
    const result = await invoke(['quota', 'show', '--output', 'json'], { timeoutMs: 45000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0)
      fail('CLI_AUTH_REQUIRED', messageOf(result) || '请先登录 MiniMax CLI');
    const total = pick(value, ['remaining', 'remain', 'total', 'quota', 'balance']);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ kind }) {
    return { models: [...(kind === 'video' ? VIDEO_MODELS : IMAGE_MODELS)] };
  },

  async submit({ provider, task, refs = [], workDir, invoke }) {
    const options = task.options || {};
    const images = (refs || []).filter((ref) => ref.path).map((ref) => ref.path);
    if (task.kind === 'image') {
      const args = [
        'image',
        'generate',
        '--prompt',
        task.prompt,
        '--model',
        provider.model || 'MiniMax-H3-Image',
        '--out-dir',
        workDir,
        '--output',
        'json'
      ];
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--aspect-ratio', String(options.aspectRatio));
      const count = Number(options.count || options.n || 1);
      if (Number.isFinite(count) && count > 1)
        args.push('--n', String(Math.min(4, Math.floor(count))));
      for (const image of images.slice(0, 4)) args.push('--image', image);
      const result = await invoke(args, { timeoutMs: 15 * 60 * 1000, cwd: workDir });
      const files = mediaFiles(workDir, 'image');
      if (files.length) return { status: 'complete', outputs: files.map((file) => ({ file })) };
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || 'MiniMax 生图失败，未产生本地文件');
      const value = jsonOf(result);
      fail(
        'CLI_OUTPUT_MISSING',
        messageOf(result) || value?.error?.message || 'MiniMax 未返回可登记的图片文件'
      );
    }
    if (task.kind === 'video') {
      const target = path.join(workDir, 'mmx-video.mp4');
      fs.mkdirSync(workDir, { recursive: true });
      const args = [
        'video',
        'generate',
        '--prompt',
        task.prompt,
        '--model',
        provider.model || 'MiniMax-H3',
        '--download',
        target,
        '--output',
        'json'
      ];
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.resolution) args.push('--resolution', String(options.resolution).toUpperCase());
      if (images[0]) args.push('--image', images[0]);
      if (images[1]) args.push('--last-frame', images[1]);
      const result = await invoke(args, { timeoutMs: 30 * 60 * 1000, cwd: workDir });
      if (fs.existsSync(target) && fs.statSync(target).size > 0)
        return { status: 'complete', outputs: [{ file: target }] };
      const files = mediaFiles(workDir, 'video');
      if (files.length) return { status: 'complete', outputs: files.map((file) => ({ file })) };
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || 'MiniMax 视频生成失败，未产生本地文件');
      fail('CLI_OUTPUT_MISSING', messageOf(result) || 'MiniMax 未返回可登记的视频文件');
    }
    fail('CLI_CHANNEL_KIND', 'MiniMax CLI 只支持图片和视频生成');
  },

  async status() {
    return { status: 'failed', error: 'MiniMax 视频为同步任务，不应进入轮询' };
  },

  async cancel() {
    return { ok: false, message: 'MiniMax CLI 为同步任务，无法撤销；已停止本机等待' };
  }
};
