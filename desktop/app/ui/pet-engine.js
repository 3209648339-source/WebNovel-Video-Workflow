/** REIGNIX 桌宠 2.1 — 双模渲染动画引擎（60fps 活体舞台 + 逐帧精灵回退，无外部依赖）。
 *
 * - 当 manifest.renderer === 'live-puppet' 且宿主提供 livePuppet 时，启用 60fps 活体立绘 + 表情道具粒子舞台；
 * - 否则按标准逐帧精灵模式（fps=12、显示框 337.8×190 dip、素材 384×216）加载与绘制 WebP 序列；
 * - canvas backing store 按 devicePixelRatio 放大，绘制坐标全部是 CSS px；
 * - hitTest 读取真实 canvas alpha（>32），保证透明区鼠标穿透、角色实体精准命中。
 */

const SPRITE_WIDTH = 384;
const SPRITE_HEIGHT = 216;
const DEFAULT_FRAME = Object.freeze({ width: 337.8, height: 190 });
const DEFAULT_FPS = 12;
const DEFAULT_FRAME_COUNT = 121;
const MIN_SIZE = 0.5;
const MAX_SIZE = 2;
const ALPHA_THRESHOLD = 32;
const PRELOAD_CONCURRENCY = 8;
const FRAME_EPSILON = 1e-6;

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function finiteNumber(value, fallback = null) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function positiveNumber(value, fallback) {
  const number = finiteNumber(value, fallback);
  return number > 0 ? number : fallback;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function normalizeFrame(source, fallback) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_FRAME;
  const result = {
    width: positiveNumber(base.width, DEFAULT_FRAME.width),
    height: positiveNumber(base.height, DEFAULT_FRAME.height)
  };
  if (Array.isArray(source) && source.length >= 2) {
    result.width = positiveNumber(source[0], result.width);
    result.height = positiveNumber(source[1], result.height);
  } else if (source && typeof source === 'object') {
    result.width = positiveNumber(source.width, result.width);
    result.height = positiveNumber(source.height, result.height);
  }
  return result;
}

/** manifest 里的 loopStart/loopEnd 是秒（2.14 / 7.23），播放层统一换算成帧号（26 / 87）。 */
function loopFrame(value, fps, fallback, frameCount) {
  const seconds = finiteNumber(value, null);
  if (seconds === null || seconds < 0) return fallback;
  return clamp(Math.round(seconds * fps), 0, frameCount - 1);
}

function parseManifest(raw, { character, fps, frame }) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const parsedFps = positiveNumber(source.fps, fps);
  const frameCount = Math.max(
    1,
    Math.round(positiveNumber(source.frameCount, DEFAULT_FRAME_COUNT))
  );
  const parsed = {
    character:
      typeof source.character === 'string' && source.character ? source.character : character,
    renderer: typeof source.renderer === 'string' && source.renderer ? source.renderer : 'frames',
    fps: parsedFps,
    frame: normalizeFrame(source.frame, frame),
    frameCount,
    actions: []
  };
  const list = Array.isArray(source.actions) ? source.actions : [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) continue;
    const category =
      typeof entry.category === 'string' && entry.category ? entry.category : 'other';
    const actionFrameCount = Math.max(
      1,
      Math.round(positiveNumber(entry.frameCount, parsed.frameCount))
    );
    const loopStart = loopFrame(entry.loopStart, parsedFps, 0, actionFrameCount);
    const loopEnd = loopFrame(entry.loopEnd, parsedFps, actionFrameCount - 1, actionFrameCount);
    parsed.actions.push({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
      category,
      loop: typeof entry.loop === 'boolean' ? entry.loop : category === 'idle',
      loopStart: Math.min(loopStart, loopEnd),
      loopEnd: Math.max(loopStart, loopEnd),
      scale: positiveNumber(entry.scale, 1),
      offsetX: finiteNumber(entry.offsetX, 0),
      offsetY: finiteNumber(entry.offsetY, 0),
      frameCount: actionFrameCount
    });
  }
  return parsed;
}

function normalizeLoopRange(value, frameCount) {
  if (!value || typeof value !== 'object') return null;
  const start = finiteNumber(value.startFrame, finiteNumber(value.start, 0));
  const end = finiteNumber(value.endFrame, finiteNumber(value.end, frameCount - 1));
  if (start === null || end === null) return null;
  return {
    start: clamp(Math.floor(start), 0, frameCount - 1),
    end: clamp(Math.floor(end), 0, frameCount - 1)
  };
}

function defaultNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/** 默认图片工厂：new Image() + decode()；任何失败都 reject，由调用方统一处理。 */
function defaultImageSource(url) {
  if (typeof Image !== 'function') {
    return Promise.reject(createError('PET_IMAGE_UNAVAILABLE', '当前环境没有 Image'));
  }
  const image = new Image();
  image.decoding = 'async';
  image.src = url;
  if (typeof image.decode === 'function') {
    return image.decode().then(() => image);
  }
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(createError('PET_IMAGE_DECODE_FAILED', `图片加载失败: ${url}`));
  });
}

export function createPetEngine({
  canvas,
  assetsBase = '/pet-assets',
  character = 'dafeiyu',
  manifestUrl,
  frame,
  fps = DEFAULT_FPS,
  fetchImpl = globalThis.fetch,
  imageFactory,
  livePuppet = null,
  bottomMargin = 0,
  onError = () => {}
} = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') throw new Error('需要角色画布');
  const baseFrame = normalizeFrame(frame, DEFAULT_FRAME);
  const baseFps = positiveNumber(fps, DEFAULT_FPS);
  const assetRoot =
    typeof assetsBase === 'string' && assetsBase ? assetsBase.replace(/\/+$/, '') : '/pet-assets';
  const resolvedManifestUrl =
    typeof manifestUrl === 'string' && manifestUrl
      ? manifestUrl
      : `${assetRoot}/${character}/manifest.json`;
  const margin = Math.max(0, finiteNumber(bottomMargin, 0));
  const loadImage = typeof imageFactory === 'function' ? imageFactory : defaultImageSource;
  const puppet = livePuppet && typeof livePuppet.render === 'function' ? livePuppet : null;
  const report = typeof onError === 'function' ? onError : () => {};
  const ctx = canvas.getContext('2d', {
    alpha: true,
    willReadFrequently: true
  });

  const cache = new Map();
  let actions = new Map();
  let manifest = null;
  let readyState = false;
  let readyFailed = false;
  let fallback = false;
  let disposed = false;
  let visible = true;
  let motionEnabled = true;
  let facing = 'right';
  let size = 1;
  let currentId = null;
  let currentAction = null;
  let currentFrames = null;
  let frameIndex = 0;
  let elapsed = 0;
  let lastTick = null;
  let oncePlayback = false;
  let finished = false;
  let playbackRange = null;
  let onDoneCallback = null;
  let playToken = 0;
  let readyPromise = null;

  const engine = {};

  function isLivePuppet() {
    return !!(puppet && manifest && manifest.renderer === 'live-puppet');
  }

  function reportError(error) {
    try {
      report(error);
    } catch {
      /* onError 自己抛错也不能影响引擎。 */
    }
  }

  function frameUrl(actionId, index) {
    const file = `f_${String(index).padStart(3, '0')}.webp`;
    return `${assetRoot}/${manifest ? manifest.character : character}/${actionId}/${file}`;
  }

  function closeFrames(frames) {
    if (!frames) return;
    for (const image of frames) {
      if (image && typeof image.close === 'function') {
        try {
          image.close();
        } catch (error) {
          reportError(error);
        }
      }
    }
  }

  function requireAction(id) {
    if (!manifest) throw createError('PET_NOT_READY', '桌宠引擎尚未就绪');
    const action = actions.get(id);
    if (!action) throw createError('PET_UNKNOWN_ACTION', `未知的桌宠动作: ${String(id)}`);
    return action;
  }

  function elementCount(entry) {
    return entry && Number.isFinite(entry.count) ? entry.count : 0;
  }

  async function preload(id) {
    if (disposed) throw createError('PET_DISPOSED', '桌宠引擎已释放');
    await readyPromise;
    const action = requireAction(id);
    if (isLivePuppet()) return [];
    const cached = cache.get(action.id);
    if (cached && cached.frames) return cached.frames;
    if (cached && cached.loading) return cached.loading;

    const entry = {
      frames: new Array(action.frameCount),
      count: action.frameCount,
      loading: null
    };
    cache.set(action.id, entry);
    entry.loading = (async () => {
      let cursor = 0;
      const worker = async () => {
        while (cursor < elementCount(entry)) {
          const index = cursor++;
          const url = frameUrl(action.id, index);
          try {
            entry.frames[index] = await loadImage(url);
          } catch (error) {
            throw createError(
              'PET_FRAME_LOAD_FAILED',
              `加载桌宠帧失败: ${url} (${error?.message || error})`
            );
          }
        }
      };
      const workers = [];
      const count = Math.min(PRELOAD_CONCURRENCY, elementCount(entry));
      for (let index = 0; index < count; index++) workers.push(worker());
      await Promise.all(workers);
      return entry.frames;
    })();
    try {
      const frames = await entry.loading;
      entry.loading = null;
      if (cache.get(action.id) !== entry) {
        closeFrames(frames);
        throw createError('PET_ACTION_RELEASED', `动作已被释放: ${action.id}`);
      }
      return frames;
    } catch (error) {
      entry.loading = null;
      if (cache.get(action.id) === entry) cache.delete(action.id);
      closeFrames(entry.frames);
      if (error.code !== 'PET_ACTION_RELEASED') reportError(error);
      throw error;
    }
  }

  /** 内存纪律：只保留 idle + 当前动作，其余帧立即释放。 */
  function pruneCache() {
    if (isLivePuppet()) return;
    const keep = new Set(['idle', currentId]);
    for (const [id, entry] of [...cache.entries()]) {
      if (keep.has(id)) continue;
      cache.delete(id);
      if (entry && entry.frames && !entry.loading) closeFrames(entry.frames);
    }
  }

  function ensureCurrentFrames(action) {
    if (isLivePuppet()) {
      currentFrames = null;
      return;
    }
    const cached = cache.get(action.id);
    if (cached && cached.frames) {
      currentFrames = cached.frames;
      return;
    }
    currentFrames = null;
    preload(action.id)
      .then((frames) => {
        if (!disposed && currentId === action.id) currentFrames = frames;
      })
      .catch(() => {
        /* preload 内部已经报告过错误。 */
      });
  }

  function startAction(id, options = {}) {
    const action = requireAction(id);
    const range =
      normalizeLoopRange(options.loopRange, action.frameCount) ||
      (action.loop
        ? { start: action.loopStart, end: action.loopEnd }
        : { start: 0, end: action.frameCount - 1 });
    currentId = action.id;
    currentAction = action;
    frameIndex = 0;
    elapsed = 0;
    lastTick = null;
    finished = false;
    oncePlayback = typeof options.once === 'boolean' ? options.once : !action.loop;
    playbackRange = range;
    onDoneCallback = typeof options.onDone === 'function' ? options.onDone : null;
    ensureCurrentFrames(action);
    pruneCache();
  }

  function play(id, options = {}) {
    if (disposed) throw createError('PET_DISPOSED', '桌宠引擎已释放');
    if (!readyState) {
      if (readyFailed) throw createError('PET_NOT_READY', '桌宠引擎加载失败，无法播放动作');
      const token = ++playToken;
      readyPromise
        .then(() => {
          if (!disposed && token === playToken) startAction(id, options);
        })
        .catch(() => {
          /* manifest 失败已由 ready reject + onError 上报。 */
        });
      return;
    }
    startAction(id, options);
  }

  function finishOnce() {
    if (finished) return;
    finished = true;
    const fpsValue = manifest ? manifest.fps : baseFps;
    if (Number.isFinite(fpsValue) && fpsValue > 0 && playbackRange) {
      elapsed = (playbackRange.end + 1) / fpsValue;
    }
    const callback = onDoneCallback;
    onDoneCallback = null;
    if (typeof callback === 'function') {
      try {
        callback();
      } catch (error) {
        reportError(error);
      }
    }
  }

  function devicePixelRatio() {
    const value = finiteNumber(globalThis.devicePixelRatio, 1);
    return value > 0 ? value : 1;
  }

  function readCssSize(dpr) {
    const width = finiteNumber(canvas.clientWidth, null);
    const height = finiteNumber(canvas.clientHeight, null);
    if (width && height) return { width, height };
    try {
      const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0)
        return { width: rect.width, height: rect.height };
    } catch {
      /* 某些宿主在隐藏时会 throw，继续走 canvas.width / dpr 兜底。 */
    }
    const backingWidth = finiteNumber(canvas.width, 0);
    const backingHeight = finiteNumber(canvas.height, 0);
    if (backingWidth > 0 && backingHeight > 0) {
      return { width: backingWidth / dpr, height: backingHeight / dpr };
    }
    return null;
  }

  function ensureSurface() {
    const dpr = devicePixelRatio();
    const css = readCssSize(dpr);
    if (!css) return null;
    const width = Math.max(1, Math.round(css.width * dpr));
    const height = Math.max(1, Math.round(css.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return css;
  }

  function drawFrame(frame, dtSec = 0) {
    if (!visible || disposed || !currentAction) return;
    if (isLivePuppet()) {
      const css = ensureSurface();
      if (!css) return;
      const displayFrame = manifest ? manifest.frame : baseFrame;
      puppet.render(ctx, {
        cssWidth: css.width,
        cssHeight: css.height,
        frameWidth: displayFrame.width * size,
        frameHeight: displayFrame.height * size,
        size,
        margin,
        facing,
        actionId: currentAction.id,
        motionEnabled,
        dt: dtSec
      });
      return;
    }
    if (!currentFrames) return;
    const image = currentFrames[frame];
    if (!image) return;
    const css = ensureSurface();
    if (!css) return;
    const displayFrame = manifest ? manifest.frame : baseFrame;
    const action = currentAction;
    const frameWidth = displayFrame.width * size;
    const frameHeight = displayFrame.height * size;
    const x = (css.width - frameWidth) / 2;
    const y = css.height - margin - frameHeight;
    const scale = (displayFrame.width / SPRITE_WIDTH) * size * action.scale;
    const drawX = x + action.offsetX * size;
    const drawY = y + action.offsetY * size;
    const drawWidth = SPRITE_WIDTH * scale;
    const drawHeight = SPRITE_HEIGHT * scale;
    ctx.clearRect(0, 0, css.width, css.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (facing === 'left') {
      const centerX = drawX + drawWidth / 2;
      const centerY = drawY + drawHeight / 2;
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.scale(-1, 1);
      ctx.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
      ctx.restore();
    } else {
      ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight);
    }
  }

  function tick(nowValue) {
    if (disposed) return;
    const stamp = finiteNumber(nowValue, null);
    const time = stamp === null ? defaultNow() : stamp;
    if (!readyState || !manifest || !currentAction) {
      ensureSurface();
      return;
    }
    let dtSec = 0;
    if (lastTick === null) lastTick = time;
    else {
      const delta = Math.max(0, time - lastTick);
      lastTick = time;
      dtSec = Math.min(0.05, delta / 1000);
      if (motionEnabled && !finished) elapsed += delta / 1000;
    }
    if (!finished) {
      const fpsValue = positiveNumber(manifest.fps, baseFps);
      let raw = Math.floor(elapsed * fpsValue + FRAME_EPSILON);
      const range = playbackRange;
      if (oncePlayback) {
        if (raw > range.end) {
          frameIndex = range.end;
          finishOnce();
        } else {
          frameIndex = raw;
        }
      } else {
        const span = range.end - range.start + 1;
        if (raw > range.end) raw = range.start + ((raw - range.end - 1) % span);
        frameIndex = raw;
      }
    }
    try {
      drawFrame(frameIndex, dtSec);
    } catch (error) {
      reportError(error);
    }
  }

  function setSize(value) {
    const next = finiteNumber(value, null);
    if (next === null) return;
    size = clamp(next, MIN_SIZE, MAX_SIZE);
  }

  function setFacing(value) {
    if (value === 'left' || value === 'right') facing = value;
  }

  function setVisible(value) {
    visible = !!value;
  }

  function setMotionEnabled(value) {
    motionEnabled = !!value;
  }

  function setPointer(normX, normY) {
    puppet?.setPointer?.(normX, normY);
  }

  function setDragVelocity(vx) {
    puppet?.setDragVelocity?.(vx);
  }

  function setAudioLevel(level) {
    puppet?.setAudioLevel?.(level);
  }

  function setAgentPhase(phase) {
    puppet?.setAgentPhase?.(phase);
  }

  function triggerLand() {
    puppet?.triggerLand?.();
  }

  function triggerTalk(durationMs) {
    puppet?.triggerTalk?.(durationMs);
  }

  function triggerCelebrate() {
    puppet?.triggerCelebrate?.();
  }

  function hitTest(clientX, clientY) {
    if (disposed || !visible) return false;
    try {
      const x = finiteNumber(clientX, null);
      const y = finiteNumber(clientY, null);
      if (x === null || y === null) return false;
      const backingWidth = finiteNumber(canvas.width, 0);
      const backingHeight = finiteNumber(canvas.height, 0);
      if (!(backingWidth > 0 && backingHeight > 0)) return false;
      let rect = null;
      try {
        rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      } catch {
        rect = null;
      }
      const cssWidth =
        rect && rect.width > 0 ? rect.width : positiveNumber(canvas.clientWidth, backingWidth);
      const cssHeight =
        rect && rect.height > 0 ? rect.height : positiveNumber(canvas.clientHeight, backingHeight);
      if (!(cssWidth > 0 && cssHeight > 0)) return false;
      const left = rect ? finiteNumber(rect.left, 0) : 0;
      const top = rect ? finiteNumber(rect.top, 0) : 0;
      const px = Math.floor(((x - left) * backingWidth) / cssWidth);
      const py = Math.floor(((y - top) * backingHeight) / cssHeight);
      if (px < 0 || py < 0 || px >= backingWidth || py >= backingHeight) return false;
      const pixel = ctx.getImageData(px, py, 1, 1);
      return (pixel && pixel.data ? pixel.data[3] : 0) > ALPHA_THRESHOLD;
    } catch (error) {
      reportError(error);
      return false;
    }
  }

  function getState() {
    return {
      ready: readyState && !readyFailed,
      action: currentId,
      frame: frameIndex,
      frameCount: currentAction ? currentAction.frameCount : 0,
      fps: manifest ? manifest.fps : baseFps,
      facing,
      size,
      motionEnabled,
      visible,
      fallback
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    playToken++;
    for (const entry of cache.values()) {
      if (entry && entry.frames) closeFrames(entry.frames);
    }
    cache.clear();
    currentFrames = null;
    currentId = null;
    currentAction = null;
    onDoneCallback = null;
    try {
      puppet?.dispose?.();
    } catch (error) {
      reportError(error);
    }
    try {
      const dpr = devicePixelRatio();
      const width = finiteNumber(canvas.width, 0);
      const height = finiteNumber(canvas.height, 0);
      if (width > 0 && height > 0) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width / dpr, height / dpr);
      }
    } catch (error) {
      reportError(error);
    }
  }

  async function loadManifest() {
    try {
      if (typeof fetchImpl !== 'function') {
        throw createError('PET_MANIFEST_UNAVAILABLE', '当前环境没有可用的 fetch');
      }
      const response = await fetchImpl(resolvedManifestUrl);
      if (!response || response.ok === false) {
        const status = response && response.status !== undefined ? ` (${response.status})` : '';
        throw createError(
          'PET_MANIFEST_UNAVAILABLE',
          `桌宠 manifest 加载失败${status}: ${resolvedManifestUrl}`
        );
      }
      let raw;
      if (typeof response.json === 'function') raw = await response.json();
      else if (typeof response.text === 'function') raw = JSON.parse(await response.text());
      else throw createError('PET_MANIFEST_UNAVAILABLE', 'manifest 响应不可解析');
      const parsed = parseManifest(raw, {
        character,
        fps: baseFps,
        frame: baseFrame
      });
      if (parsed.renderer === 'live-puppet' && puppet && puppet.ready) {
        await puppet.ready;
      }
      actions = new Map(parsed.actions.map((action) => [action.id, action]));
      manifest = parsed;
      readyState = true;
      engine.manifest = parsed;
      return parsed;
    } catch (error) {
      readyFailed = true;
      fallback = true;
      const failure =
        error && error.code
          ? error
          : createError(
              'PET_MANIFEST_UNAVAILABLE',
              `桌宠 manifest 加载失败: ${error?.message || error}`
            );
      reportError(failure);
      throw failure;
    }
  }

  Object.assign(engine, {
    manifest: null,
    preload,
    play,
    tick,
    setSize,
    setFacing,
    setVisible,
    setMotionEnabled,
    setPointer,
    setDragVelocity,
    setAudioLevel,
    setAgentPhase,
    triggerLand,
    triggerTalk,
    triggerCelebrate,
    hitTest,
    getState,
    dispose
  });
  engine.ready = readyPromise = loadManifest();
  return engine;
}
