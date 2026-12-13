'use strict';
// FFmpeg filter construction for the ECutAuto-aligned processing panel.
// The module is deliberately pure: it turns validated settings into filter
// strings and never touches the file system. VideoToolkit owns execution.
const fs = require('node:fs');

const CANVAS_MODES = Object.freeze({
  original: null,
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 }
});
const TRAJECTORIES = new Set(['none', 'horizontal', 'vertical', 'diagonal', 'random']);
const FILL_MODES = new Set(['blur', 'black']);
const ZOOM_MODES = new Set(['pushIn', 'pullOut', 'random']);

const DEFAULT_PROCESSING = Object.freeze({
  crop: { enabled: false, x: 0, y: 0, width: 1, height: 1 },
  hsl: { enabled: false, hue: 0, saturation: 1, brightness: 1 },
  mirror: false,
  canvas: { mode: 'original' },
  fill: { mode: 'blur' },
  zoom: { enabled: false, mode: 'pushIn', minZoom: 1.02, maxZoom: 1.08, duration: 8 },
  removeWatermark: { enabled: false, regions: [] },
  imageWatermark: {
    enabled: false,
    assetId: '',
    x: 0.72,
    y: 0.82,
    width: 0.2,
    opacity: 0.5,
    trajectory: 'none'
  },
  textWatermark: {
    enabled: false,
    text: 'REIGNIX',
    fontSize: 0,
    color: '#FFFFFF',
    opacity: 0.45,
    position: 'bottom-right',
    trajectory: 'none'
  },
  subtitles: {
    enabled: false,
    srt: '',
    fontSize: 0,
    color: '#FFFFFF',
    outlineColor: '#000000',
    outlineWidth: 2,
    position: 'bottom'
  },
  volume: 1,
  fade: { enabled: false, in: 0.4, out: 0.4 }
});

const EFFECT_CARDS = Object.freeze([
  {
    id: 'framerate',
    title: '视频帧操作',
    description: '按目标帧率重采样，也可以间隔抽帧。',
    group: 'basic',
    defaults: { fps: 30, dropEvery: 1 }
  },
  {
    id: 'video_speed',
    title: '视频变速',
    description: '整体加速或放慢，声音同步变调补偿。',
    group: 'basic',
    defaults: { speed: 1 }
  },
  {
    id: 'audio_settings',
    title: '音频设置',
    description: '调整原声音量并加淡入淡出。',
    group: 'audio',
    defaults: { volume: 1, fadeIn: 0, fadeOut: 0 }
  },
  {
    id: 'cover',
    title: '视频封面',
    description: '在指定时间点抽一帧，存成封面图片素材。',
    group: 'composite',
    defaults: { time: 1 }
  },
  {
    id: 'pip',
    title: '画中画',
    description: '把图片或视频叠到主画面，背景可虚化。',
    group: 'composite',
    defaults: {
      materialAssetId: '',
      width: 0.32,
      x: 0.62,
      y: 0.62,
      blurBackground: true,
      opacity: 1
    }
  },
  {
    id: 'fade_effect',
    title: '入场效果',
    description: '片头淡入、片尾淡出。',
    group: 'transition',
    defaults: { in: 0.6, out: 0.6 }
  },
  {
    id: 'picture_adjust',
    title: '画面调整',
    description: '亮度、对比、饱和、锐化、降噪、色温与风格。',
    group: 'enhance',
    defaults: {
      brightness: 0,
      contrast: 1,
      saturation: 1,
      sharpen: 0,
      denoise: 0,
      temperature: 6500,
      vignette: false,
      grain: false,
      glow: false
    }
  },
  {
    id: 'pixel_blend',
    title: '像素融合',
    description: '按帧做时间域混合，或与素材做叠加融合。',
    group: 'temporal',
    defaults: { materialAssetId: '', mode: 'average', strength: 0.35 }
  },
  {
    id: 'rotate_flip',
    title: '旋转镜像',
    description: '镜像、翻转、旋转，并可裁掉边缘黑边。',
    group: 'transform',
    defaults: { mirror: false, flip: false, rotate: 0, cropBlackBars: true }
  },
  {
    id: 'zoom_pan',
    title: '动态缩放',
    description: '推近、拉远或随机运镜。',
    group: 'transform',
    defaults: { mode: 'pushIn', minZoom: 1.02, maxZoom: 1.08, duration: 8 }
  }
]);
const EFFECT_IDS = new Set(EFFECT_CARDS.map((card) => card.id));

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function bool(value, fallback = false) {
  return typeof value === 'boolean' ? value : fallback;
}
function num(value, fallback, min, max, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max)
    fail('INVALID_ARGUMENT', `${label}需要在 ${min} 到 ${max} 之间。`);
  return parsed;
}
function str(value, fallback, max, label) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || value.length > max)
    fail('INVALID_ARGUMENT', `${label}格式不正确。`);
  return value;
}
function enumValue(value, allowed, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!allowed.has(value)) fail('INVALID_ARGUMENT', `${label}不是可用选项。`);
  return value;
}

function normalizeProcessing(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    fail('INVALID_ARGUMENT', '画面处理参数格式不正确。');
  const crop = raw.crop || {};
  const hsl = raw.hsl || {};
  const zoom = raw.zoom || {};
  const remove = raw.removeWatermark || {};
  const image = raw.imageWatermark || {};
  const text = raw.textWatermark || {};
  const subtitles = raw.subtitles || {};
  const fade = raw.fade || {};
  const canvasMode = enumValue(
    raw.canvas?.mode,
    new Set(Object.keys(CANVAS_MODES)),
    'original',
    '画布'
  );
  const regions = Array.isArray(remove.regions) ? remove.regions.slice(0, 4) : [];
  return {
    crop: {
      enabled: bool(crop.enabled),
      x: num(crop.x, 0, 0, 0.95, '裁剪左边距'),
      y: num(crop.y, 0, 0, 0.95, '裁剪上边距'),
      width: num(crop.width, 1, 0.05, 1, '裁剪宽度'),
      height: num(crop.height, 1, 0.05, 1, '裁剪高度')
    },
    hsl: {
      enabled: bool(hsl.enabled),
      hue: num(hsl.hue, 0, -180, 180, '色相'),
      saturation: num(hsl.saturation, 1, 0, 3, '饱和度'),
      brightness: num(hsl.brightness, 1, 0.3, 2, '亮度')
    },
    mirror: bool(raw.mirror),
    canvas: { mode: canvasMode },
    fill: {
      mode: enumValue(raw.fill?.mode, FILL_MODES, 'blur', '填充方式')
    },
    zoom: { enabled: bool(zoom.enabled), ...normalizeZoom(zoom) },
    removeWatermark: {
      enabled: bool(remove.enabled),
      regions: regions.map((region, index) => ({
        x: num(region?.x, 0.7, 0, 0.95, `去水印区域 ${index + 1} 横坐标`),
        y: num(region?.y, 0.05, 0, 0.95, `去水印区域 ${index + 1} 纵坐标`),
        width: num(region?.width, 0.25, 0.01, 1, `去水印区域 ${index + 1} 宽度`),
        height: num(region?.height, 0.15, 0.01, 1, `去水印区域 ${index + 1} 高度`)
      }))
    },
    imageWatermark: {
      enabled: bool(image.enabled),
      assetId: str(image.assetId, '', 80, '图片水印素材'),
      x: num(image.x, 0.72, 0, 0.98, '水印横坐标'),
      y: num(image.y, 0.82, 0, 0.98, '水印纵坐标'),
      width: num(image.width, 0.2, 0.02, 0.9, '水印宽度'),
      opacity: num(image.opacity, 0.5, 0.05, 1, '水印透明度'),
      trajectory: enumValue(image.trajectory, TRAJECTORIES, 'none', '水印轨迹')
    },
    textWatermark: {
      enabled: bool(text.enabled),
      text: str(text.text, 'REIGNIX', 40, '文字水印').trim() || 'REIGNIX',
      fontSize: num(text.fontSize, 0, 0, 240, '水印字号'),
      color: /^#[0-9a-f]{6}$/i.test(String(text.color || '')) ? String(text.color) : '#FFFFFF',
      opacity: num(text.opacity, 0.45, 0.05, 1, '文字水印透明度'),
      position: enumValue(
        text.position,
        new Set(['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center']),
        'bottom-right',
        '文字水印位置'
      ),
      trajectory: enumValue(text.trajectory, TRAJECTORIES, 'none', '文字水印轨迹')
    },
    subtitles: {
      enabled: bool(subtitles.enabled),
      srt: str(subtitles.srt, '', 50000, '字幕'),
      fontSize: num(subtitles.fontSize, 0, 0, 240, '字幕字号'),
      color: /^#[0-9a-f]{6}$/i.test(String(subtitles.color || ''))
        ? String(subtitles.color)
        : '#FFFFFF',
      outlineColor: /^#[0-9a-f]{6}$/i.test(String(subtitles.outlineColor || ''))
        ? String(subtitles.outlineColor)
        : '#000000',
      outlineWidth: num(subtitles.outlineWidth, 2, 0, 8, '字幕描边'),
      position: enumValue(
        subtitles.position,
        new Set(['bottom', 'top', 'center']),
        'bottom',
        '字幕位置'
      )
    },
    volume: num(raw.volume, 1, 0, 4, '原声音量'),
    fade: {
      enabled: bool(fade.enabled),
      in: num(fade.in, 0.4, 0, 10, '淡入时长'),
      out: num(fade.out, 0.4, 0, 10, '淡出时长')
    }
  };
}

function normalizeEffect(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    fail('INVALID_ARGUMENT', '效果参数格式不正确。');
  const type = String(raw.type || raw.effect_type || raw.id || '');
  if (!EFFECT_IDS.has(type)) fail('INVALID_EFFECT', `不支持的效果：${type || '空'}`);
  const p = raw.params && typeof raw.params === 'object' ? raw.params : raw;
  switch (type) {
    case 'framerate':
      return {
        type,
        params: {
          fps: Math.round(num(p.fps, 30, 1, 120, '输出帧率')),
          dropEvery: Math.round(num(p.dropEvery, 1, 1, 10, '抽帧间隔'))
        }
      };
    case 'video_speed':
      return { type, params: { speed: num(p.speed, 1, 0.25, 4, '变速倍率') } };
    case 'audio_settings':
      return {
        type,
        params: {
          volume: num(p.volume, 1, 0, 4, '音量'),
          fadeIn: num(p.fadeIn, 0, 0, 30, '音频淡入'),
          fadeOut: num(p.fadeOut, 0, 0, 30, '音频淡出')
        }
      };
    case 'cover':
      return { type, params: { time: num(p.time, 1, 0, 21600, '封面时间点') } };
    case 'pip':
      return {
        type,
        params: {
          materialAssetId: str(p.materialAssetId, '', 80, '画中画素材'),
          width: num(p.width, 0.32, 0.05, 0.95, '画中画宽度'),
          x: num(p.x, 0.62, 0, 1, '画中画横坐标'),
          y: num(p.y, 0.62, 0, 1, '画中画纵坐标'),
          blurBackground: bool(p.blurBackground, true),
          opacity: num(p.opacity, 1, 0.05, 1, '画中画透明度')
        }
      };
    case 'fade_effect':
      return {
        type,
        params: {
          in: num(p.in, 0.6, 0, 10, '淡入时长'),
          out: num(p.out, 0.6, 0, 10, '淡出时长')
        }
      };
    case 'picture_adjust':
      return {
        type,
        params: {
          brightness: num(p.brightness, 0, -0.5, 0.5, '亮度'),
          contrast: num(p.contrast, 1, 0.5, 2, '对比度'),
          saturation: num(p.saturation, 1, 0, 3, '饱和度'),
          sharpen: num(p.sharpen, 0, 0, 3, '锐化'),
          denoise: num(p.denoise, 0, 0, 20, '降噪'),
          temperature: num(p.temperature, 6500, 3000, 10000, '色温'),
          vignette: bool(p.vignette),
          grain: bool(p.grain),
          glow: bool(p.glow)
        }
      };
    case 'pixel_blend':
      return {
        type,
        params: {
          materialAssetId: str(p.materialAssetId, '', 80, '融合素材'),
          mode: enumValue(
            p.mode,
            new Set(['average', 'overlay', 'screen', 'multiply', 'softlight']),
            'average',
            '融合模式'
          ),
          strength: num(p.strength, 0.35, 0.05, 1, '融合强度')
        }
      };
    case 'rotate_flip':
      return {
        type,
        params: {
          mirror: bool(p.mirror),
          flip: bool(p.flip),
          rotate: enumValue(p.rotate, new Set([0, 90, 180, 270]), 0, '旋转角度'),
          cropBlackBars: bool(p.cropBlackBars, true)
        }
      };
    case 'zoom_pan':
      return {
        type,
        params: normalizeZoom(p)
      };
    default:
      fail('INVALID_EFFECT', '不支持的效果。');
  }
}

function normalizeEffects(raw) {
  if (!Array.isArray(raw)) return [];
  if (raw.length > 12) fail('INVALID_ARGUMENT', '一次最多叠加 12 个效果。');
  return raw.map(normalizeEffect);
}

function normalizeZoom(p) {
  const value = {
    mode: enumValue(p.mode, ZOOM_MODES, 'pushIn', '运镜方式'),
    minZoom: num(p.minZoom, 1.02, 1, 1.5, '最小缩放'),
    maxZoom: num(p.maxZoom, 1.08, 1, 1.5, '最大缩放'),
    duration: num(p.duration, 8, 1, 60, '运镜时长')
  };
  if (value.minZoom > value.maxZoom) fail('INVALID_ARGUMENT', '最小缩放不能大于最大缩放。');
  return value;
}

// Every frame depends on output time, never on zoom/pzoom state from another frame.
// Resample before zoompan: d=1 must not stretch 30fps input into a 60fps output.
function zoomFilter(raw, context) {
  const z = normalizeZoom(raw),
    fps = num(context.fps, 30, 1, 120, '输出帧率');
  const u = `min(1,on/${(fps * z.duration).toFixed(6)})`;
  const ease = (t) => `(0.5-0.5*cos(PI*(${t})))`;
  let progress = ease(u);
  if (z.mode === 'pullOut') progress = `(1-${progress})`;
  if (z.mode === 'random') {
    // A repeatable varied path, with continuous easing at each direction change.
    progress = `if(lt(${u},1/3),0.72*${ease(`3*${u}`)},if(lt(${u},2/3),0.72-0.42*${ease(`3*${u}-1`)},0.3+0.7*${ease(`3*${u}-2`)}))`;
  }
  const zoom = `${z.minZoom.toFixed(6)}+${(z.maxZoom - z.minZoom).toFixed(6)}*(${progress})`;
  return `fps=${fps},zoompan=z='${zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${context.outWidth}x${context.outHeight}:fps=${fps}`;
}

function atempoChain(speed) {
  let remaining = Number(speed) || 1;
  const parts = [];
  while (remaining > 2) {
    parts.push('atempo=2');
    remaining /= 2;
  }
  while (remaining < 0.5) {
    parts.push('atempo=0.5');
    remaining /= 0.5;
  }
  parts.push(`atempo=${remaining.toFixed(3)}`);
  return parts.join(',');
}

function drawTextSource(context, text) {
  const name = 'overlay-' + context.textFiles.length + '.txt';
  context.textFiles.push({ name, text });
  return 'drawtext=fontfile=overlay-font:textfile=' + name + ':expansion=none';
}

function parseSrt(raw) {
  const source = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  if (!source.trim()) return [];
  const lines = source.split('\n');
  const clock =
    /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;
  const seconds = (h, m, s, ms) =>
    Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(String(ms).padEnd(3, '0')) / 1000;
  const cues = [];
  for (let index = 0; index < lines.length; index++) {
    const match = lines[index].match(clock);
    if (!match) continue;
    const start = seconds(match[1], match[2], match[3], match[4]);
    const end = seconds(match[5], match[6], match[7], match[8]);
    const text = [];
    index += 1;
    while (index < lines.length && lines[index].trim()) {
      text.push(lines[index].trim());
      index += 1;
    }
    if (end > start && text.length) cues.push({ start, end, text: text.join(' ').slice(0, 180) });
  }
  if (cues.length) return cues.slice(0, 120);
  // Plain text fallback: two and a half seconds per non-empty line.
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 120)
    .map((text, index) => ({
      start: index * 2.5,
      end: index * 2.5 + 2.5,
      text: text.slice(0, 180)
    }));
}

function canvasTarget(processing, fallbackWidth, fallbackHeight) {
  const preset = CANVAS_MODES[processing?.canvas?.mode || 'original'];
  if (preset) return { width: preset.width, height: preset.height };
  return {
    width: Math.max(2, Math.round(fallbackWidth / 2) * 2),
    height: Math.max(2, Math.round(fallbackHeight / 2) * 2)
  };
}

function positionExpression(position, width, height, fontSize) {
  const margin = Math.max(16, Math.round(Math.min(width, height) * 0.03));
  const size = fontSize || Math.max(18, Math.round(height * 0.028));
  switch (position) {
    case 'bottom-left':
      return { x: `${margin}`, y: `h-th-${margin}`, fontSize: size };
    case 'top-right':
      return { x: `w-tw-${margin}`, y: `${margin}`, fontSize: size };
    case 'top-left':
      return { x: `${margin}`, y: `${margin}`, fontSize: size };
    case 'center':
      return { x: `(w-tw)/2`, y: `(h-th)/2`, fontSize: size };
    default:
      return { x: `w-tw-${margin}`, y: `h-th-${margin}`, fontSize: size };
  }
}

function trajectoryExpression(trajectory, axis, width, height, boxWidth, boxHeight) {
  if (trajectory === 'horizontal')
    return axis === 'x' ? `mod(t*80\\,max(1\\,W-w))` : `${Math.round(height * 0.8)}`;
  if (trajectory === 'vertical')
    return axis === 'y' ? `mod(t*80\\,max(1\\,H-h))` : `${Math.round(width * 0.7)}`;
  if (trajectory === 'diagonal')
    return axis === 'x' ? `mod(t*60\\,max(1\\,W-w))` : `mod(t*60\\,max(1\\,H-h))`;
  if (trajectory === 'random')
    return axis === 'x' ? `(W-w)*(0.5+0.5*sin(t*1.7))` : `(H-h)*(0.5+0.5*cos(t*2.1))`;
  return null;
}

function appendProcessing(filters, input, processing, context) {
  let current = input;
  const push = (filter) => {
    const out = `[p${context.counter++}]`;
    filters.push(`${current}${filter}${out}`);
    current = out;
    return current;
  };
  if (processing.crop.enabled) {
    const c = processing.crop;
    push(
      `crop=iw*${c.width.toFixed(4)}:ih*${c.height.toFixed(4)}:iw*${c.x.toFixed(4)}:ih*${c.y.toFixed(4)},setsar=1`
    );
  }
  if (processing.hsl.enabled) {
    const h = processing.hsl;
    push(
      `hue=h=${h.hue.toFixed(2)}:s=${h.saturation.toFixed(2)},eq=brightness=${(h.brightness - 1).toFixed(3)}`
    );
  }
  if (processing.mirror) push('hflip');

  const target = canvasTarget(processing, context.width, context.height);
  context.outWidth = target.width;
  context.outHeight = target.height;
  if (context.skipCanvas) {
    // Timeline clips are already scaled to the output canvas.
  } else if (processing.fill.mode === 'blur') {
    const out = `[p${context.counter++}]`;
    const fg = `[p${context.counter++}]`;
    const bg = `[p${context.counter++}]`;
    const bgScaled = `[p${context.counter++}]`;
    const fgScaled = `[p${context.counter++}]`;
    filters.push(`${current}split=2${bg}${fg}`);
    filters.push(
      `${bg}scale=${target.width}:${target.height}:force_original_aspect_ratio=increase,crop=${target.width}:${target.height},boxblur=24:3,setsar=1${bgScaled}`
    );
    filters.push(
      `${fg}scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,setsar=1${fgScaled}`
    );
    filters.push(`${bgScaled}${fgScaled}overlay=(W-w)/2:(H-h)/2:shortest=1${out}`);
    current = out;
  } else {
    push(
      `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`
    );
  }

  const regions = processing.removeWatermark.enabled ? processing.removeWatermark.regions : [];
  for (const region of regions) {
    const x = Math.max(0, Math.round(region.x * target.width));
    const y = Math.max(0, Math.round(region.y * target.height));
    const w = Math.max(4, Math.round(region.width * target.width));
    const h = Math.max(4, Math.round(region.height * target.height));
    push(
      `delogo=x=${x}:y=${y}:w=${Math.min(w, target.width - x - 2)}:h=${Math.min(h, target.height - y - 2)}:show=0`
    );
  }

  if (processing.zoom.enabled) {
    push(zoomFilter(processing.zoom, context));
  }

  if (!context.skipSubtitles)
    current = appendSubtitles(filters, current, processing, context, target);
  if (!context.skipWatermark)
    current = appendWatermarks(filters, current, processing, context, target);
  return current;
}

function appendSubtitles(filters, input, processing, context, target) {
  if (!processing.subtitles.enabled || !processing.subtitles.srt.trim()) return input;
  const size = target || {
    width: context.outWidth || context.width,
    height: context.outHeight || context.height
  };
  const cues = parseSrt(processing.subtitles.srt);
  if (!cues.length) return input;
  let current = input;
  const sub = processing.subtitles;
  const fontSize = sub.fontSize || Math.max(18, Math.round(size.height * 0.035));
  const margin = Math.max(18, Math.round(size.height * 0.04));
  const y =
    sub.position === 'top'
      ? `${margin}`
      : sub.position === 'center'
        ? '(h-th)/2'
        : `h-th-${margin}`;
  for (const cue of cues) {
    const out = `[sub${context.counter++}]`;
    filters.push(
      `${current}${drawTextSource(context, cue.text)}:fontcolor=${sub.color}:fontsize=${fontSize}:borderw=${Math.round(sub.outlineWidth)}:bordercolor=${sub.outlineColor}:x=(w-tw)/2:y='${y}':enable='between(t,${cue.start.toFixed(3)},${cue.end.toFixed(3)})'${out}`
    );
    current = out;
  }
  return current;
}

// Watermarks are always the final visual stage so mirror/rotate/zoom effects
// cannot flip or distort the brand mark.
function appendWatermarks(filters, input, processing, context, target) {
  let current = input;
  const size = target || {
    width: context.outWidth || context.width,
    height: context.outHeight || context.height
  };
  if (processing.imageWatermark.enabled && context.watermarkIndex >= 0) {
    const wm = processing.imageWatermark;
    const wmWidth = Math.max(16, Math.round(size.width * wm.width));
    const wmLabel = `[wm${context.counter++}]`;
    filters.push(
      `[${context.watermarkIndex}:v]scale=${wmWidth}:-2,format=rgba,colorchannelmixer=aa=${wm.opacity.toFixed(2)}${wmLabel}`
    );
    const xExpr =
      trajectoryExpression(wm.trajectory, 'x', size.width, size.height, wmWidth, 0) ||
      `${Math.round(wm.x * size.width)}`;
    const yExpr =
      trajectoryExpression(wm.trajectory, 'y', size.width, size.height, wmWidth, 0) ||
      `${Math.round(wm.y * size.height)}`;
    const out = `[p${context.counter++}]`;
    filters.push(`${current}${wmLabel}overlay=x='${xExpr}':y='${yExpr}':eof_action=repeat${out}`);
    current = out;
  }

  if (processing.textWatermark.enabled) {
    const tw = processing.textWatermark;
    const pos = positionExpression(tw.position, size.width, size.height, tw.fontSize);
    const alpha = tw.opacity.toFixed(2);
    let x = pos.x;
    let y = pos.y;
    if (tw.trajectory === 'horizontal') x = `mod(t*60\\,max(1\\,w-tw))`;
    if (tw.trajectory === 'vertical') y = `mod(t*60\\,max(1\\,h-th))`;
    if (tw.trajectory === 'diagonal') {
      x = `mod(t*50\\,max(1\\,w-tw))`;
      y = `mod(t*50\\,max(1\\,h-th))`;
    }
    if (tw.trajectory === 'random') {
      x = `(w-tw)*(0.5+0.5*sin(t*1.3))`;
      y = `(h-th)*(0.5+0.5*cos(t*1.9))`;
    }
    const out = `[p${context.counter++}]`;
    filters.push(
      `${current}${drawTextSource(context, tw.text)}:fontcolor=${tw.color}@${alpha}:fontsize=${pos.fontSize}:box=1:boxcolor=black@0.18:boxborderw=10:x='${x}':y='${y}'${out}`
    );
    current = out;
  }
  return current;
}

function appendEffect(filters, input, effect, context) {
  let current = input;
  const push = (filter) => {
    const out = `[e${context.counter++}]`;
    filters.push(`${current}${filter}${out}`);
    current = out;
    return current;
  };
  const p = effect.params;
  switch (effect.type) {
    case 'framerate': {
      const chain = [`fps=${p.fps}`];
      if (p.dropEvery > 1)
        chain.push(`select='not(mod(n\\,${p.dropEvery}))'`, 'setpts=N/FRAME_RATE/TB');
      current = push(chain.join(','));
      break;
    }
    case 'video_speed': {
      current = push(`setpts=PTS/${p.speed.toFixed(3)}`);
      context.audioFilters.push(atempoChain(p.speed));
      context.duration = context.duration ? context.duration / p.speed : context.duration;
      break;
    }
    case 'audio_settings': {
      const chain = [`volume=${p.volume.toFixed(2)}`];
      if (p.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${p.fadeIn.toFixed(2)}`);
      if (p.fadeOut > 0 && context.duration)
        chain.push(
          `afade=t=out:st=${Math.max(0, context.duration - p.fadeOut).toFixed(2)}:d=${p.fadeOut.toFixed(2)}`
        );
      context.audioFilters.push(...chain);
      break;
    }
    case 'cover':
      context.covers.push(p.time);
      break;
    case 'fade_effect': {
      const chain = [];
      if (p.in > 0) chain.push(`fade=t=in:st=0:d=${p.in.toFixed(2)}`);
      if (p.out > 0 && context.duration)
        chain.push(
          `fade=t=out:st=${Math.max(0, context.duration - p.out).toFixed(2)}:d=${p.out.toFixed(2)}`
        );
      if (chain.length) current = push(chain.join(','));
      break;
    }
    case 'picture_adjust': {
      const chain = [];
      if (p.brightness || p.contrast !== 1 || p.saturation !== 1)
        chain.push(
          `eq=brightness=${p.brightness.toFixed(3)}:contrast=${p.contrast.toFixed(3)}:saturation=${p.saturation.toFixed(3)}`
        );
      if (p.sharpen > 0) chain.push(`unsharp=5:5:${p.sharpen.toFixed(2)}:3:3:0`);
      if (p.denoise > 0) chain.push(`hqdn3d=${p.denoise.toFixed(1)}:${p.denoise.toFixed(1)}:6:6`);
      if (p.temperature < 6000) chain.push('colorbalance=rs=-.06:bs=.06');
      if (p.temperature > 7000) chain.push('colorbalance=rs=.06:bs=-.06');
      if (p.vignette) chain.push('vignette=PI/5');
      if (p.grain) chain.push('noise=alls=8:allf=t+u');
      if (p.glow) chain.push('gblur=sigma=8,eq=brightness=0.04:saturation=1.1');
      if (chain.length) current = push(chain.join(','));
      break;
    }
    case 'pixel_blend': {
      if (p.materialAssetId && context.materialIndex(p.materialAssetId) >= 0) {
        const index = context.materialIndex(p.materialAssetId);
        const material = `[m${context.counter++}]`;
        filters.push(
          `[${index}:v]scale=${context.outWidth}:${context.outHeight}:force_original_aspect_ratio=decrease,pad=${context.outWidth}:${context.outHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1${material}`
        );
        const out = `[e${context.counter++}]`;
        filters.push(
          `${current}${material}blend=all_mode=${p.mode}:all_opacity=${p.strength.toFixed(2)}${out}`
        );
        current = out;
      } else {
        current = push(`tblend=all_mode=${p.mode}:all_opacity=${p.strength.toFixed(2)}`);
      }
      break;
    }
    case 'pip': {
      const index = context.materialIndex(p.materialAssetId);
      if (index >= 0) {
        const material = `[m${context.counter++}]`;
        const width = Math.max(32, Math.round(context.outWidth * p.width));
        filters.push(
          `[${index}:v]scale=${width}:-2,format=rgba,colorchannelmixer=aa=${p.opacity.toFixed(2)}${material}`
        );
        if (p.blurBackground) {
          const blurred = `[e${context.counter++}]`;
          filters.push(`${current}boxblur=18:2${blurred}`);
          current = blurred;
        }
        const out = `[e${context.counter++}]`;
        const x = Math.round(p.x * context.outWidth);
        const y = Math.round(p.y * context.outHeight);
        filters.push(`${current}${material}overlay=${x}:${y}:eof_action=repeat${out}`);
        current = out;
      }
      break;
    }
    case 'rotate_flip': {
      const chain = [];
      if (p.mirror) chain.push('hflip');
      if (p.flip) chain.push('vflip');
      if (p.rotate === 90) chain.push('transpose=1');
      if (p.rotate === 180) chain.push('hflip', 'vflip');
      if (p.rotate === 270) chain.push('transpose=2');
      if (p.cropBlackBars)
        chain.push(
          `crop=iw*0.98:ih*0.98:iw*0.01:ih*0.01,scale=${context.outWidth}:${context.outHeight}:force_original_aspect_ratio=decrease,pad=${context.outWidth}:${context.outHeight}:(ow-iw)/2:(oh-ih)/2`
        );
      if (chain.length) current = push(chain.join(','));
      break;
    }
    case 'zoom_pan': {
      current = push(zoomFilter(p, context));
      break;
    }
    default:
      break;
  }
  return current;
}

function buildProcessGraph({
  width,
  height,
  fps = 30,
  duration = 0,
  hasAudio = false,
  processing,
  effects = [],
  watermarkIndex = -1,
  materials = new Map(),
  bgmIndex = -1,
  bgmVolume = 0.35
}) {
  const normalized = normalizeProcessing(processing);
  const normalizedEffects = normalizeEffects(effects);
  const target = canvasTarget(normalized, width, height);
  const context = {
    width,
    height,
    fps,
    duration,
    counter: 0,
    outWidth: target.width,
    outHeight: target.height,
    watermarkIndex,
    audioFilters: [],
    covers: [],
    textFiles: [],
    materialIndex: (assetId) => (materials.has(assetId) ? materials.get(assetId) : -1)
  };
  const filters = [];
  context.skipWatermark = true;
  context.skipSubtitles = true;
  let current = appendProcessing(filters, '[0:v]', normalized, context);
  context.skipWatermark = false;
  context.skipSubtitles = false;
  for (const effect of normalizedEffects) current = appendEffect(filters, current, effect, context);
  current = appendSubtitles(filters, current, normalized, context);
  current = appendWatermarks(filters, current, normalized, context);
  const videoOut = `[vout${context.counter++}]`;
  filters.push(`${current}null${videoOut}`);
  let audioOut = null;
  if (hasAudio) {
    const chain = [`volume=${normalized.volume.toFixed(2)}`, ...context.audioFilters];
    if (normalized.fade.enabled) {
      if (normalized.fade.in > 0) chain.push(`afade=t=in:st=0:d=${normalized.fade.in.toFixed(2)}`);
      if (normalized.fade.out > 0 && duration)
        chain.push(
          `afade=t=out:st=${Math.max(0, duration - normalized.fade.out).toFixed(2)}:d=${normalized.fade.out.toFixed(2)}`
        );
    }
    const base = `[a${context.counter++}]`;
    filters.push(`[0:a]${chain.join(',')}${base}`);
    if (bgmIndex >= 0) {
      const bgm = `[a${context.counter++}]`;
      const mixed = `[aout${context.counter++}]`;
      filters.push(`[${bgmIndex}:a]volume=${bgmVolume.toFixed(2)}${bgm}`);
      filters.push(`${base}${bgm}amix=inputs=2:duration=first:dropout_transition=2${mixed}`);
      audioOut = mixed;
    } else {
      audioOut = base;
    }
  } else if (bgmIndex >= 0) {
    const only = `[aout${context.counter++}]`;
    filters.push(`[${bgmIndex}:a]volume=${bgmVolume.toFixed(2)}${only}`);
    audioOut = only;
  }
  return {
    filters,
    videoOut,
    audioOut,
    width: target.width,
    height: target.height,
    covers: context.covers,
    textFiles: context.textFiles,
    effects: normalizedEffects,
    processing: normalized
  };
}

function varyEffects(effects, variant = 0) {
  const seed = (variant + 1) * 2654435761;
  const random = (() => {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  })();
  const jitter = (value, amount, min, max) =>
    Math.min(max, Math.max(min, value + (random() * 2 - 1) * amount));
  return effects.map((effect) => {
    const next = { type: effect.type, params: { ...effect.params } };
    if (effect.type === 'picture_adjust') {
      next.params.brightness = Number(jitter(effect.params.brightness, 0.05, -0.4, 0.4).toFixed(3));
      next.params.saturation = Number(jitter(effect.params.saturation, 0.12, 0.7, 1.5).toFixed(3));
      next.params.contrast = Number(jitter(effect.params.contrast, 0.08, 0.8, 1.3).toFixed(3));
    }
    if (effect.type === 'rotate_flip' && variant > 0) next.params.mirror = random() > 0.5;
    if (effect.type === 'video_speed')
      next.params.speed = Number(jitter(effect.params.speed, 0.04, 0.75, 1.35).toFixed(3));
    if (effect.type === 'zoom_pan') {
      next.params.mode = ['pushIn', 'pullOut', 'random'][Math.floor(random() * 3)];
      next.params.maxZoom = Math.max(
        effect.params.minZoom,
        Number(
          jitter(effect.params.maxZoom, 0.03, Math.max(1.02, effect.params.minZoom), 1.5).toFixed(3)
        )
      );
    }
    if (effect.type === 'fade_effect') {
      next.params.in = Number(jitter(effect.params.in, 0.25, 0, 3).toFixed(2));
      next.params.out = Number(jitter(effect.params.out, 0.25, 0, 3).toFixed(2));
    }
    return next;
  });
}

function prepareWatermarkAsset(processing, resolveAsset) {
  const wm = processing?.imageWatermark;
  if (!wm?.enabled || !wm.assetId) return null;
  const file = resolveAsset(wm.assetId, 'image');
  if (!file || !fs.existsSync(file)) fail('WATERMARK_MISSING', '图片水印素材不存在。');
  return file;
}

module.exports = {
  DEFAULT_PROCESSING,
  EFFECT_CARDS,
  EFFECT_IDS,
  CANVAS_MODES,
  normalizeProcessing,
  normalizeEffect,
  normalizeEffects,
  canvasTarget,
  appendProcessing,
  buildProcessGraph,
  varyEffects,
  prepareWatermarkAsset,
  atempoChain,
  parseSrt
};
