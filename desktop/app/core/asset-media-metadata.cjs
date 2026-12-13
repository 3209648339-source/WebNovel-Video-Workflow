'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const media = require('./media.cjs');

function problem(code, message) {
  return Object.assign(new Error(message), { code });
}
function frameRate(value) {
  const [n, d = '1'] = String(value || '').split('/');
  const rate = Number(n) / Number(d);
  return Number.isFinite(rate) && rate > 0 && rate <= 1000 ? rate : 0;
}

// Only the exclusively copied, local asset is probed. Restrict protocols so a
// file masquerading as media cannot make FFprobe fetch remote references.
async function inspectImportedMedia(
  file,
  { ffprobePath = 'ffprobe', signal, runImpl = media.run } = {}
) {
  if (typeof file !== 'string' || !path.isAbsolute(file))
    throw problem('invalid_asset_path', '素材必须来自本地文件。');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || !stat.size)
    throw problem('invalid_media_asset', '素材文件为空或不是可读取的普通文件。');
  let result;
  try {
    result = await runImpl(
      ffprobePath,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-show_format',
        '-show_streams',
        '-of',
        'json',
        file
      ],
      { signal, timeoutMs: 20000, maxOutput: 1024 * 1024 }
    );
  } catch (error) {
    if (signal?.aborted) throw problem('asset_import_cancelled', '素材导入已停止。');
    if (error.code === 'MEDIA_TIMEOUT')
      throw problem('asset_probe_timeout', '读取素材信息超时，请检查文件后重新导入。');
    if (error.code === 'MEDIA_TOOL_UNAVAILABLE')
      throw problem(
        'asset_probe_unavailable',
        '媒体组件暂不可用，请在软件设置中检查运行环境后重试。'
      );
    throw problem(
      'invalid_media_asset',
      '无法读取这份音视频素材，请检查文件是否完整、能否正常播放。'
    );
  }
  let info;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    throw problem('invalid_media_asset', '无法读取素材信息，请检查文件后重试。');
  }
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const hasAudio = streams.some((s) => s.codec_type === 'audio');
  const durations = [info.format?.duration, ...streams.map((s) => s.duration)]
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  const duration = durations[0] || 0;
  if ((!video && !hasAudio) || !duration || duration > 7 * 24 * 3600)
    throw problem('invalid_media_asset', '素材没有有效的音视频内容或时长，无法加入剪辑。');
  if (
    video &&
    (!Number.isFinite(Number(video.width)) ||
      Number(video.width) <= 0 ||
      !Number.isFinite(Number(video.height)) ||
      Number(video.height) <= 0)
  )
    throw problem('invalid_media_asset', '视频画面尺寸无效，请重新导出该素材。');
  return {
    duration,
    width: video ? Number(video.width) : 0,
    height: video ? Number(video.height) : 0,
    fps: video ? frameRate(video.avg_frame_rate) || frameRate(video.r_frame_rate) : 0,
    hasVideo: Boolean(video),
    hasAudio
  };
}

module.exports = { inspectImportedMedia };
