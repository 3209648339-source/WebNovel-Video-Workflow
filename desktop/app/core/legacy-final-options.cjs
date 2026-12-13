'use strict';
// Retain the stored format when reading historical projects and imported packages.
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function object(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x))
    fail('INVALID_FINAL_OPTIONS', '成片参数必须为对象。');
  return x;
}
function id(x, label = '标识') {
  if (typeof x !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x))
    fail('INVALID_FINAL_ID', label + '格式无效。');
  return x;
}
function number(x, label, min, max, fallback) {
  x ??= fallback;
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max)
    fail('INVALID_FINAL_OPTIONS', `${label}必须为 ${min} 至 ${max} 的数字。`);
  return x;
}
function normalizeFinalOptions(raw = {}) {
  object(raw);
  const keys = [
    'name',
    'imageDuration',
    'width',
    'height',
    'fps',
    'preserveSourceAudio',
    'bgmAssetId',
    'bgmVolume',
    'voiceVolume',
    'clipNodeIds'
  ];
  if (Object.keys(raw).some((k) => !keys.includes(k)))
    fail('INVALID_FINAL_OPTIONS', '成片参数包含尚未支持的字段。');
  const name = raw.name ?? '';
  if (typeof name !== 'string' || name.length > 120 || name.includes('\0'))
    fail('INVALID_FINAL_OPTIONS', '草稿名最多 120 个字符。');
  const v = {
    name: name.trim(),
    imageDuration: number(raw.imageDuration, '图片停留时长', 0.1, 60, 3.5),
    width: number(raw.width, '宽度', 64, 4096, 720),
    height: number(raw.height, '高度', 64, 4096, 1280),
    fps: number(raw.fps, '帧率', 1, 60, 24),
    preserveSourceAudio: raw.preserveSourceAudio ?? true,
    bgmVolume: number(raw.bgmVolume, '背景音乐音量', 0, 2, 0.2),
    voiceVolume: number(raw.voiceVolume, '配音音量', 0, 2, 1)
  };
  if (typeof v.preserveSourceAudio !== 'boolean')
    fail('INVALID_FINAL_OPTIONS', '是否保留原声必须为布尔值。');
  if (
    !Number.isInteger(v.width) ||
    !Number.isInteger(v.height) ||
    v.width % 2 ||
    v.height % 2 ||
    !Number.isInteger(v.fps) ||
    v.width * v.height > 4096 * 2160
  )
    fail('INVALID_FINAL_OPTIONS', '画面宽高须为偶数整数，帧率须为整数，最大支持 4K 画面像素数。');
  if (raw.bgmAssetId) v.bgmAssetId = id(raw.bgmAssetId, '背景音乐素材');
  if (raw.clipNodeIds !== undefined) {
    if (!Array.isArray(raw.clipNodeIds) || raw.clipNodeIds.length > 200)
      fail('INVALID_FINAL_OPTIONS', '片段顺序最多 200 项。');
    v.clipNodeIds = raw.clipNodeIds.map((x) => id(x, '片段节点'));
    if (new Set(v.clipNodeIds).size !== v.clipNodeIds.length)
      fail('INVALID_FINAL_OPTIONS', '片段节点不能重复。');
  }
  return v;
}
module.exports = { normalizeFinalOptions };
