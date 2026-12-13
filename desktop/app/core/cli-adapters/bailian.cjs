'use strict';
// 阿里云百炼 CLI adapter (bl, bailian-cli).
//   bl auth status
//   bl image generate --prompt P --model M [--size ratio] [--out-dir DIR] --output json
//   bl video generate --prompt P --model M [--image URL] [--download FILE] --output json
// Authentication is the user's own 百炼 API key / console session, managed by the
// CLI itself; REIGNIX stores no Bailian credential.
const fs = require('node:fs');
const path = require('node:path');
const { pick, jsonOf, messageOf, mediaFiles } = require('./common.cjs');

const IMAGE_MODELS = [
  { id: 'qwen-image-3.0', name: 'Qwen-Image 3.0' },
  { id: 'wan2.6-t2i', name: '万相 2.6 文生图' },
  { id: 'wan2.6-image', name: '万相 2.6 图片编辑' }
];
const VIDEO_MODELS = [
  { id: 'wan3.0-video', name: '万相 3.0 视频' },
  { id: 'wan2.6-t2v', name: '万相 2.6 文生视频' },
  { id: 'happyhorse-1.1-i2v', name: 'HappyHorse 图生视频' }
];

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

module.exports = {
  id: 'bailian',
  name: '百炼 CLI（bl）',

  async detect({ invoke }) {
    const result = await invoke(['--help'], { timeoutMs: 30000 });
    const text = `${result.stdout}${result.stderr}`;
    return {
      installed: /Usage: bl /.test(text) || result.code === 0,
      version: (text.match(/v?\d+\.\d+\.\d+/) || [])[0] || '',
      message: messageOf(result)
    };
  },

  async auth({ invoke }) {
    const result = await invoke(['auth', 'status'], { timeoutMs: 45000 });
    const text = `${result.stdout} ${result.stderr}`;
    if (/authenticated:\s*false|not authenticated/i.test(text)) return { loggedIn: false };
    if (/authenticated:\s*true/i.test(text)) return { loggedIn: true };
    return { loggedIn: result.code === 0 };
  },

  async credits({ invoke }) {
    const result = await invoke(['usage', 'summary', '--output', 'json'], { timeoutMs: 60000 });
    const value = jsonOf(result);
    if (!value || result.code !== 0) return { value: null, raw: value || {} };
    const total = pick(value, ['remaining', 'balance', 'credits', 'total']);
    return { value: total === undefined ? null : total, raw: value };
  },

  async models({ kind }) {
    return { models: [...(kind === 'video' ? VIDEO_MODELS : IMAGE_MODELS)] };
  },

  async submit({ provider, task, refs = [], workDir, invoke }) {
    const options = task.options || {};
    const images = (refs || []).filter((ref) => ref.path).map((ref) => ref.path);
    fs.mkdirSync(workDir, { recursive: true });
    if (task.kind === 'image') {
      if (images.length)
        fail(
          'CLI_MODE_UNSUPPORTED',
          '百炼 CLI 的图片参考图走「图片编辑」，当前适配先支持文生图；请去掉参考图或改选其他通道'
        );
      const args = [
        'image',
        'generate',
        '--prompt',
        task.prompt,
        '--model',
        provider.model || 'qwen-image-3.0',
        '--out-dir',
        workDir,
        '--output',
        'json'
      ];
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--size', String(options.aspectRatio));
      const count = Number(options.count || options.n || 1);
      if (Number.isFinite(count) && count > 1)
        args.push('--n', String(Math.min(6, Math.floor(count))));
      const result = await invoke(args, { timeoutMs: 15 * 60 * 1000 });
      const files = mediaFiles(workDir, 'image');
      if (files.length) return { status: 'complete', outputs: files.map((file) => ({ file })) };
      if (/not authenticated|authenticated:\s*false/i.test(`${result.stdout} ${result.stderr}`))
        fail('CLI_AUTH_REQUIRED', '请先在终端运行 bl auth login 完成百炼登录');
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || '百炼生图失败，未产生本地文件');
      fail('CLI_OUTPUT_MISSING', '百炼未返回可登记的图片文件');
    }
    if (task.kind === 'video') {
      const target = path.join(workDir, 'bailian-video.mp4');
      const args = [
        'video',
        'generate',
        '--prompt',
        task.prompt,
        '--model',
        provider.model || 'wan3.0-video',
        '--download',
        target,
        '--output',
        'json'
      ];
      if (options.duration) args.push('--duration', String(Math.round(Number(options.duration))));
      if (options.resolution) args.push('--resolution', String(options.resolution).toUpperCase());
      if (options.aspectRatio && options.aspectRatio !== 'adaptive')
        args.push('--ratio', String(options.aspectRatio));
      if (images[0]) args.push('--image', images[0]);
      if (images[1]) args.push('--last-frame', images[1]);
      const result = await invoke(args, { timeoutMs: 30 * 60 * 1000 });
      if (fs.existsSync(target) && fs.statSync(target).size > 0)
        return { status: 'complete', outputs: [{ file: target }] };
      const files = mediaFiles(workDir, 'video');
      if (files.length) return { status: 'complete', outputs: files.map((file) => ({ file })) };
      if (/not authenticated|authenticated:\s*false/i.test(`${result.stdout} ${result.stderr}`))
        fail('CLI_AUTH_REQUIRED', '请先在终端运行 bl auth login 完成百炼登录');
      if (result.code !== 0)
        fail('CLI_SUBMIT_FAILED', messageOf(result) || '百炼视频生成失败，未产生本地文件');
      fail('CLI_OUTPUT_MISSING', '百炼未返回可登记的视频文件');
    }
    fail('CLI_CHANNEL_KIND', '百炼 CLI 只支持图片和视频生成');
  },

  async status() {
    return { status: 'failed', error: '百炼任务为同步等待，不应进入轮询' };
  },

  async cancel() {
    return { ok: false, message: '百炼 CLI 为同步等待，无法撤销；已停止本机等待' };
  }
};
