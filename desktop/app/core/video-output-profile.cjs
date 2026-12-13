'use strict';

const fail = (message) => {
  throw Object.assign(new Error(message), { code: 'VIDEO_OUTPUT_PROFILE' });
};
const HIGH = '1080p60-high';
function normalizeOutputProfile({
  outputProfile = 'standard',
  width = 1920,
  height = 1080,
  fps = 30
} = {}) {
  if (!['standard', HIGH].includes(outputProfile)) fail('请选择有效的视频输出画质。');
  if (![width, height, fps].every((v) => typeof v === 'number' && Number.isFinite(v)))
    fail('视频输出规格必须是有效数字。');
  if (
    ![width, height].every((v) => Number.isInteger(v) && v >= 64 && v <= 3840 && v % 2 === 0) ||
    fps < 1 ||
    fps > 120
  )
    fail('视频输出尺寸需要为有效偶数，帧率需要在 1 到 120 之间。');
  if (outputProfile === HIGH) {
    const scale = 1080 / Math.min(width, height);
    width = Math.round((width * scale) / 2) * 2;
    height = Math.round((height * scale) / 2) * 2;
    if (Math.max(width, height) > 3840)
      fail('当前超宽画幅无法使用 1080p 高码率档，请使用标准输出或调整画幅。');
    fps = 60;
  }
  return {
    id: outputProfile,
    width,
    height,
    fps,
    codec: 'h264',
    pixelFormat: 'yuv420p',
    videoBitrate: outputProfile === HIGH ? 20000000 : null,
    minimumVideoBitrate: outputProfile === HIGH ? 18000000 : null,
    audioBitrate: outputProfile === HIGH ? 320000 : 192000
  };
}
function videoEncodingArgs(profile) {
  return [
    '-c:v',
    'libx264',
    '-preset',
    profile.id === HIGH ? 'medium' : 'veryfast',
    ...(profile.id === HIGH
      ? [
          '-b:v',
          '20M',
          '-minrate',
          '20M',
          '-maxrate',
          '20M',
          '-bufsize',
          '40M',
          '-x264-params',
          'nal-hrd=cbr:filler=1:force-cfr=1:vbv-init=1'
        ]
      : ['-crf', '20']),
    '-pix_fmt',
    'yuv420p',
    ...(profile.id === HIGH ? ['-color_range', 'tv'] : [])
  ];
}
function inputRangeFilter(profile) {
  // Convert samples before padding/concatenation; changing the encoder tag alone
  // would crush full-range shadows and highlights and mishandle mixed ranges.
  return profile.id === HIGH
    ? 'scale=in_range=auto:out_range=tv,format=yuv420p,setparams=range=limited,'
    : '';
}
function audioEncodingArgs(profile) {
  return ['-c:a', 'aac', '-b:a', String(profile.audioBitrate), '-ar', '48000', '-ac', '2'];
}
function rate(value) {
  const [n, d = 1] = String(value || '')
    .split('/')
    .map(Number);
  return Number.isFinite(n / d) && n / d > 0 ? n / d : null;
}
function verifyOutputProfile(
  info,
  profile,
  { requireAudio = false, duration, durationTolerance = 0.25 } = {}
) {
  const video = info.streams?.find((s) => s.codec_type === 'video');
  const audio = info.streams?.find((s) => s.codec_type === 'audio');
  const actual = {
    width: info.width,
    height: info.height,
    fps: rate(video?.avg_frame_rate) || rate(video?.r_frame_rate),
    duration: Number(video?.duration) > 0 ? Number(video.duration) : info.duration,
    codec: video?.codec_name || null,
    pixelFormat: video?.pix_fmt || null,
    colorRange: video?.color_range || null,
    videoBitrate: Number(video?.bit_rate) > 0 ? Number(video.bit_rate) : null,
    audioCodec: audio?.codec_name || null,
    audioBitrate: Number(audio?.bit_rate) > 0 ? Number(audio.bit_rate) : null
  };
  if (
    !info.hasVideo ||
    !(actual.duration > 0) ||
    actual.width !== profile.width ||
    actual.height !== profile.height ||
    !actual.fps ||
    Math.abs(actual.fps - profile.fps) > 0.02 ||
    (requireAudio && !info.hasAudio) ||
    (duration !== undefined && Math.abs(actual.duration - duration) > durationTolerance)
  )
    fail('成片实际尺寸、帧率、音轨或时长与请求不符，未登记为完成结果。');
  if (profile.id === HIGH) {
    const problems = [];
    if (actual.codec !== 'h264') problems.push('视频编码需要 H.264');
    if (actual.pixelFormat !== 'yuv420p') problems.push('画面颜色格式需要兼容的 YUV 4:2:0');
    if (!(actual.videoBitrate >= profile.minimumVideoBitrate))
      problems.push('实际视频码率需要至少 18Mbps');
    if (requireAudio && actual.audioCodec !== 'aac') problems.push('音频编码需要 AAC');
    if (problems.length)
      fail(`高画质成片未达到实际规格：${problems.join('；')}，未登记为完成结果。`);
  }
  return {
    requested: { ...profile },
    actual,
    verified: true,
    note:
      profile.id === HIGH
        ? '20Mbps 恒定码率输出；帧率转换及码率填充不会补回原素材细节。'
        : '按所选画幅与帧率输出。'
  };
}
module.exports = {
  normalizeOutputProfile,
  videoEncodingArgs,
  inputRangeFilter,
  audioEncodingArgs,
  verifyOutputProfile
};
