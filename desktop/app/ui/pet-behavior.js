/** REIGNIX 桌宠 2.1 — 鲜活行为状态机与碎碎念调度器（渲染层 ES module，无依赖）。
 *
 * 重点修复与升级：
 * 1. 零瞬移抓取拖拽：按下只记抓取偏移，超过 clickSlop 才进入拖拽并 1:1 跟手，点选绝不跳窗；
 * 2. 真实物理抛掷 + 弹壁/落地缓冲回调（带音效与挤压烟尘）；
 * 3. 有生命的碎碎念：开机轻问候 + 36 条温暖网文搭档日常台词 + 点击/拖拽/动作/AI 阶段情境碎碎念；
 * 4. 严格尊重设置页的「碎碎念间隔（intervalMinutes）」与「桌宠活跃度（quiet/standard/active）」；
 * 5. 主窗口最小化时停自动行走、放缓随机动作，但保留自然生命力与即时互动回应。
 */

const RANDOM_ACTIONS = Object.freeze([
  'turn',
  'random/lion',
  'random/rice',
  'random/typing',
  'random/balloon',
  'random/firework'
]);
const CLICK_ACTIONS = Object.freeze(['click/shy', 'click/wave', 'click/jump']);
const WALK_ACTIONS = Object.freeze(['move/run', 'move/crab', 'move/float']);

const CHATTER_LINES = Object.freeze([
  '这一章打算写到哪儿？',
  '卡文了？不如先把冲突往前推一拍。',
  '大肥鱼在旁边守着你呢，安心写！',
  '喝口温水，肩膀放松一下呀。',
  '我是大肥鱼，不是胖，是灵气饱满！',
  '这一段情绪铺得不错，要不要再加个小钩子？',
  '写完这节记得伸个懒腰，看看远处。',
  '咕噜咕噜……灵感正在冒泡中。',
  '配角也该出来捣点乱啦，场面会更热闹。',
  '刚刚那句台词挺带感，有活人味儿！',
  '别光顾着赶字数，记得随时保存呀。',
  '今天也是陪你码字的一天，加油！',
  '写顺手了就一鼓作气把高潮写出来吧！',
  '要不要让我表演个放烟花给你提提神？',
  '先写出一份不完美的初稿，再慢慢打磨也很好。',
  '主角这波憋屈够了，下一场该反打了吧！',
  '我偷偷在桌面溜达一圈，不打扰你构思。',
  '手腕酸不酸？转两圈手腕再继续写。',
  '如果节奏慢了，试试直接从矛盾爆发前一秒切入。',
  '灵感跑丢的话，点我一下我给你鼓鼓劲！',
  '读者最爱看主角爽快破局，别让他们等太久哦。',
  '外面风大不大？屋里安心码字最舒服。',
  '写完这一章，奖励自己休息五分钟吧～',
  '细节不用一口气全塞进去，留点钩子吊胃口！',
  '呼……干饭之前再多码三百字！',
  '今天状态真不错，大肥鱼给你竖大拇指！',
  '右键点我可以让我做动作或者换个大小哦。',
  '人物名字别写串啦，大肥鱼帮你盯着呢。',
  '每一万字都是一块砖，慢慢就盖起高楼啦。',
  '哪怕今天只写五百字，也比空着强呀！',
  '嘘……我在认真听你敲键盘的节奏。',
  '双击我就能秒回主窗口继续创作哦。',
  '要不要把伏笔埋在刚才那件小东西上？',
  '别熬太晚啦，好故事明天接着写。',
  '大肥鱼能量满格，随时听你召唤！',
  '嘿嘿，摸摸鱼也是创作蓄力的一部分。'
]);

const REACTIVE_CHATTER = Object.freeze({
  'click/shy': Object.freeze(['哎呀，别突然戳人家啦！', '唔，脸都有点热了。']),
  'click/wave': Object.freeze(['嗨，我在呢，随时听你召唤！', '大肥鱼报道，陪你一起码字！']),
  'click/jump': Object.freeze(['嘿咻，给你加个爆更祝福！', '活力满格，今天一定顺顺利利！']),
  drag: Object.freeze(['哇呀，拎太高啦，轻点轻点！']),
  land: Object.freeze(['安全着陆，稳稳落回桌面啦！']),
  'random/typing': Object.freeze(['哒哒哒，我也在帮你一起赶稿！']),
  'random/rice': Object.freeze(['干饭时间到，你也别忘按时吃饭呀。']),
  'random/balloon': Object.freeze(['吹个大大的灵感气球，小心要破啦！']),
  'random/firework': Object.freeze(['放个小烟花，给你打打气！']),
  'random/lion': Object.freeze(['咚咚锵，卡文退散，爆款上门！']),
  turn: Object.freeze(['这一章打算写到哪儿？', '大肥鱼在旁边守着你呢，安心写！']),
  'phase/working': Object.freeze(['哒哒哒，我也在帮你一起赶稿！']),
  'phase/waiting': Object.freeze(['有新进展等你确认一下哦。']),
  'phase/success': Object.freeze(['搞定啦，快打开看看合不合心意！']),
  'phase/error': Object.freeze(['哎呀好像卡了一下，打开看看原因吧。'])
});

const TIMING = Object.freeze({
  randomMin: 12,
  randomMax: 22,
  quietRandomMin: 28,
  quietRandomMax: 45,
  activeRandomMin: 7,
  activeRandomMax: 14,
  walkMin: 240,
  walkMax: 540,
  activeWalkMin: 120,
  activeWalkMax: 300,
  walkDurationMin: 3,
  walkDurationMax: 7,
  walkSpeedMin: 42,
  walkSpeedMax: 80,
  greetingDelay: 1.8,
  reactiveChatterCooldown: 3.5,
  defaultActionSeconds: 4
});

const PHYSICS = Object.freeze({
  throwScale: 1.6,
  gravity: 3400,
  horizontalDamping: 0.5,
  wallBounce: 0.6,
  groundBounce: 0.52,
  restSpeed: 120,
  groundInset: 8,
  velocityWindowMs: 80,
  clickSlop: 4,
  maxVx: 1300,
  maxVy: 1400
});

const ACTION_SOUND = Object.freeze({
  'click/shy': 'shy',
  'click/wave': 'wave',
  'click/jump': 'jump',
  'random/lion': 'lion'
});

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function finiteNumber(value, fallback = null) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function defaultNow() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function clampSize(value) {
  const number = finiteNumber(value, null);
  if (number === null) return 1;
  return clamp(number, 0.5, 2);
}

function normalizeBehaviorLevel(value) {
  return value === 'quiet' || value === 'active' ? value : 'standard';
}

function normalizeSettings(source) {
  const value = source && typeof source === 'object' ? source : {};
  const chatter = value.chatter && typeof value.chatter === 'object' ? value.chatter : {};
  return {
    motionEnabled: value.motionEnabled !== false,
    autoWalk: value.autoWalk !== false,
    typingAnimation: value.typingAnimation !== false,
    size: clampSize(value.size),
    behaviorLevel: normalizeBehaviorLevel(value.behaviorLevel),
    chatter: {
      enabled: chatter.enabled !== false,
      lines: Array.isArray(chatter.lines)
        ? chatter.lines
            .filter((line) => typeof line === 'string' && line.trim())
            .map((line) => line.trim().slice(0, 80))
        : [],
      intervalMinutes: clamp(finiteNumber(chatter.intervalMinutes, 5), 1, 60)
    }
  };
}

function mergeSettings(current, patch) {
  const next = {
    ...current,
    chatter: { ...current.chatter, lines: current.chatter.lines.slice() }
  };
  if (patch.size !== undefined) next.size = clampSize(patch.size);
  if (typeof patch.motionEnabled === 'boolean') next.motionEnabled = patch.motionEnabled;
  if (typeof patch.autoWalk === 'boolean') next.autoWalk = patch.autoWalk;
  if (typeof patch.typingAnimation === 'boolean') next.typingAnimation = patch.typingAnimation;
  if (patch.behaviorLevel !== undefined) {
    next.behaviorLevel = normalizeBehaviorLevel(patch.behaviorLevel);
  }
  const chatter = patch.chatter;
  if (chatter && typeof chatter === 'object') {
    if (typeof chatter.enabled === 'boolean') next.chatter.enabled = chatter.enabled;
    if (Array.isArray(chatter.lines)) {
      next.chatter.lines = chatter.lines
        .filter((line) => typeof line === 'string' && line.trim())
        .map((line) => line.trim().slice(0, 80));
    }
    if (chatter.intervalMinutes !== undefined) {
      next.chatter.intervalMinutes = clamp(
        finiteNumber(chatter.intervalMinutes, next.chatter.intervalMinutes),
        1,
        60
      );
    }
  }
  return next;
}

function normalizeGeometry(value) {
  if (!value || typeof value !== 'object') return null;
  const bounds = value.bounds || value.window || value;
  const workArea =
    value.workArea ||
    (value.screen && value.screen.workArea) ||
    (value.display && value.display.workArea) ||
    bounds.workArea ||
    null;
  const x = finiteNumber(bounds.x, null);
  const y = finiteNumber(bounds.y, null);
  const width = finiteNumber(bounds.width, null);
  const height = finiteNumber(bounds.height, null);
  if (x === null || y === null || !(width > 0) || !(height > 0)) return null;
  const result = { window: { x, y, width, height }, workArea: null };
  if (workArea && typeof workArea === 'object') {
    const areaX = finiteNumber(workArea.x, null);
    const areaY = finiteNumber(workArea.y, null);
    const areaWidth = finiteNumber(workArea.width, null);
    const areaHeight = finiteNumber(workArea.height, null);
    if (areaX !== null && areaY !== null && areaWidth > 0 && areaHeight > 0) {
      result.workArea = {
        x: areaX,
        y: areaY,
        width: areaWidth,
        height: areaHeight
      };
    }
  }
  return result;
}

function greetingForHour(hour) {
  if (hour >= 5 && hour < 12) return '大肥鱼报道，陪你一起码字！';
  if (hour >= 12 && hour < 18) return '这一章打算写到哪儿？';
  return '大肥鱼在旁边守着你呢，安心写！';
}

export function createPetBehavior({
  engine,
  host = {},
  settings = {},
  now = defaultNow,
  random = Math.random,
  callbacks = {}
} = {}) {
  if (!engine || typeof engine.play !== 'function') throw new Error('需要桌宠动画引擎');
  const currentHost = host && typeof host === 'object' ? host : {};
  const currentCallbacks = callbacks && typeof callbacks === 'object' ? callbacks : {};
  const clock = typeof now === 'function' ? now : defaultNow;
  const rng = typeof random === 'function' ? random : Math.random;

  let mergedSettings = normalizeSettings(settings);
  let disposed = false;
  let quiet = false;
  let mode = 'idle';
  let action = 'idle';
  let facing = 'right';
  let windowPos = { x: 0, y: 0, width: 362, height: 262 };
  let workArea = { x: 0, y: 0, width: 1920, height: 1080 };
  let geometryLoaded = false;
  let randomIn = 0;
  let chatterIn = 0;
  let walkIn = 0;
  let greetingIn = TIMING.greetingDelay;
  let greetingSent = false;
  let actingRemaining = null;
  let drag = null;
  let walk = null;
  let flight = null;
  let actionToken = 0;
  let lastNotified = '';
  let lastChatterText = '';
  let lastReactiveAt = -999999;
  let lastBounceSoundAt = -999999;
  let lastAgentPhase = 'idle';

  function log(line) {
    try {
      if (typeof currentHost.log === 'function') currentHost.log(String(line));
    } catch {
      /* 日志失败不能影响行为。 */
    }
  }

  function hostCall(name, ...args) {
    const fn = currentHost[name];
    if (typeof fn !== 'function') return undefined;
    try {
      const result = fn(...args);
      if (result && typeof result.catch === 'function') result.catch(() => {});
      return result;
    } catch (error) {
      log(`host.${name} 失败: ${error?.message || error}`);
      return undefined;
    }
  }

  function engineCall(name, ...args) {
    try {
      const fn = engine[name];
      if (typeof fn !== 'function') return undefined;
      return fn(...args);
    } catch (error) {
      log(`engine.${name} 失败: ${error?.message || error}`);
      return undefined;
    }
  }

  function engineState() {
    try {
      return engine.getState ? engine.getState() || {} : {};
    } catch {
      return {};
    }
  }

  function emit(name, ...args) {
    const callback = currentCallbacks[name];
    if (typeof callback === 'function') {
      try {
        callback(...args);
      } catch (error) {
        log(`callbacks.${name} 失败: ${error?.message || error}`);
      }
      return;
    }
    hostCall(name, ...args);
  }

  function sample() {
    let value;
    try {
      value = Number(rng());
    } catch {
      value = 0.5;
    }
    if (!Number.isFinite(value)) value = 0;
    return clamp(value, 0, 1);
  }

  function between(minimum, maximum) {
    return minimum + (maximum - minimum) * sample();
  }

  function pick(list) {
    return list[Math.min(list.length - 1, Math.floor(sample() * list.length))];
  }

  function pickFresh(list) {
    if (!list.length) return '';
    if (list.length === 1) return list[0];
    let picked = pick(list);
    if (picked === lastChatterText) {
      const idx = list.indexOf(picked);
      picked = list[(idx + 1) % list.length];
    }
    return picked;
  }

  function safeNow() {
    const value = finiteNumber(clock(), null);
    return value === null ? defaultNow() : value;
  }

  function actionSeconds() {
    const value = engineState();
    const count = finiteNumber(value.frameCount, 0);
    const fps = finiteNumber(value.fps, 0);
    const frames = count > 0 ? count : 48;
    const rate = fps > 0 ? fps : 12;
    const seconds = frames / rate;
    return seconds > 0 ? seconds : TIMING.defaultActionSeconds;
  }

  function animationEnabled() {
    return mergedSettings.motionEnabled !== false;
  }

  function levelAllowsRandom() {
    return mergedSettings.behaviorLevel !== 'quiet';
  }

  function autoWalkEnabled() {
    return mergedSettings.autoWalk !== false && mergedSettings.behaviorLevel !== 'quiet';
  }

  function chatterEnabled() {
    return mergedSettings.chatter.enabled !== false;
  }

  function randomBounds() {
    if (mergedSettings.behaviorLevel === 'active') {
      return [TIMING.activeRandomMin, TIMING.activeRandomMax];
    }
    if (quiet) {
      return [TIMING.quietRandomMin, TIMING.quietRandomMax];
    }
    return [TIMING.randomMin, TIMING.randomMax];
  }

  function walkBounds() {
    if (mergedSettings.behaviorLevel === 'active') {
      return [TIMING.activeWalkMin, TIMING.activeWalkMax];
    }
    return [TIMING.walkMin, TIMING.walkMax];
  }

  function nextChatterSeconds() {
    const base = clamp(mergedSettings.chatter.intervalMinutes, 1, 60) * 60;
    return between(base * 0.75, base * 1.25);
  }

  function sayChatter(text, { reactive = false } = {}) {
    if (!chatterEnabled() || !text) return false;
    const nowMs = safeNow();
    if (reactive && nowMs - lastReactiveAt < TIMING.reactiveChatterCooldown * 1000) return false;
    if (reactive) lastReactiveAt = nowMs;
    lastChatterText = text;
    emit('onChatter', text);
    return true;
  }

  function sayFromPool(key, { probability = 1, reactive = true } = {}) {
    if (!chatterEnabled()) return false;
    if (mergedSettings.chatter.lines.length > 0 && key !== 'phase/error') {
      // 用户设置了专属自定义台词时，点击与空闲优先说自定义台词
      if (probability < 1 && sample() > probability) return false;
      return sayChatter(pickFresh(mergedSettings.chatter.lines), { reactive });
    }
    const pool = REACTIVE_CHATTER[key];
    if (!pool || !pool.length) return false;
    if (probability < 1 && sample() > probability) return false;
    return sayChatter(pickFresh(pool), { reactive });
  }

  function speakAmbientChatter() {
    const pool = mergedSettings.chatter.lines.length ? mergedSettings.chatter.lines : CHATTER_LINES;
    const text = pickFresh(pool);
    lastChatterText = text;
    emit('onChatter', text);
  }

  function applyGeometry(value) {
    const geometry = normalizeGeometry(value);
    if (!geometry) return;
    windowPos = geometry.window;
    if (geometry.workArea) workArea = geometry.workArea;
    geometryLoaded = true;
    notifyState();
  }

  function readGeometry() {
    if (typeof currentHost.getGeometry !== 'function') return;
    let value;
    try {
      value = currentHost.getGeometry();
    } catch (error) {
      log(`host.getGeometry 失败: ${error?.message || error}`);
      return;
    }
    if (value && typeof value.then === 'function') {
      value
        .then((resolved) => {
          if (disposed) return;
          if (!geometryLoaded || (mode !== 'dragging' && mode !== 'flying'))
            applyGeometry(resolved);
        })
        .catch(() => {});
      return;
    }
    applyGeometry(value);
  }

  function notifyState() {
    const key = [mode, action, quiet, facing, geometryLoaded ? 1 : 0].join('|');
    if (key === lastNotified) return;
    lastNotified = key;
    emit('onState', getState());
  }

  function moveWindow(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (dx === 0 && dy === 0) return;
    windowPos = { ...windowPos, x: windowPos.x + dx, y: windowPos.y + dy };
    hostCall('moveBy', dx, dy);
  }

  function enterIdle() {
    actionToken++;
    mode = 'idle';
    action = 'idle';
    actingRemaining = null;
    drag = null;
    walk = null;
    flight = null;
    engineCall('setDragVelocity', 0);
    engineCall('play', 'idle');
    const [rMin, rMax] = randomBounds();
    randomIn = between(rMin, rMax);
    notifyState();
  }

  function playOnce(id, nextMode) {
    actionToken++;
    mode = nextMode;
    action = id;
    actingRemaining = actionSeconds();
    const token = actionToken;
    engineCall('play', id, {
      once: true,
      onDone: () => {
        if (token !== actionToken) return;
        if (mode === nextMode && action === id) enterIdle();
      }
    });
    if (ACTION_SOUND[id]) emit('onSound', ACTION_SOUND[id]);
    notifyState();
  }

  function startRandomAction({ speak = false } = {}) {
    const id = pick(RANDOM_ACTIONS);
    playOnce(id, 'acting');
    if (speak || sample() < 0.45) {
      sayFromPool(id, { reactive: !speak });
    }
  }

  function startWalk() {
    actionToken++;
    const direction = sample() < 0.5 ? -1 : 1;
    const speed = between(TIMING.walkSpeedMin, TIMING.walkSpeedMax);
    const duration = between(TIMING.walkDurationMin, TIMING.walkDurationMax);
    const animation = pick(WALK_ACTIONS);
    walk = { direction, speed, remaining: duration };
    facing = direction < 0 ? 'left' : 'right';
    engineCall('setFacing', facing);
    engineCall('play', animation, { once: false });
    mode = 'walking';
    action = animation;
    const [wMin, wMax] = walkBounds();
    walkIn = between(wMin, wMax);
    notifyState();
  }

  function updateWalk(dt) {
    if (
      !animationEnabled() ||
      !autoWalkEnabled() ||
      (quiet && mergedSettings.behaviorLevel !== 'active')
    ) {
      enterIdle();
      return;
    }
    walk.remaining -= dt;
    const travel = walk.direction * walk.speed * dt;
    const minimumX = workArea.x;
    const maximumX = workArea.x + Math.max(0, workArea.width - windowPos.width);
    const currentX = windowPos.x;
    let targetX = currentX + travel;
    let reversed = false;
    if (targetX < minimumX) {
      targetX = minimumX;
      reversed = true;
    } else if (targetX > maximumX) {
      targetX = maximumX;
      reversed = true;
    }
    if (reversed) {
      walk.direction = -walk.direction;
      facing = walk.direction < 0 ? 'left' : 'right';
      engineCall('setFacing', facing);
    }
    moveWindow(targetX - currentX, 0);
    if (walk.remaining <= 0) enterIdle();
  }

  function emitBounceSound() {
    const nowMs = safeNow();
    if (nowMs - lastBounceSoundAt < 120) return;
    lastBounceSoundAt = nowMs;
    emit('onSound', 'bounce');
  }

  function updateFlight(dt) {
    if (!flight) {
      enterIdle();
      return;
    }
    const groundY = workArea.y + workArea.height - PHYSICS.groundInset - windowPos.height;
    const minimumX = workArea.x;
    const maximumX = workArea.x + Math.max(0, workArea.width - windowPos.width);
    flight.vx *= Math.exp(-PHYSICS.horizontalDamping * dt);
    flight.vy += PHYSICS.gravity * dt;
    const currentX = windowPos.x;
    const currentY = windowPos.y;
    let nextX = currentX + flight.vx * dt;
    let nextY = currentY + flight.vy * dt;
    if (nextX < minimumX) {
      nextX = minimumX;
      flight.vx = -flight.vx * PHYSICS.wallBounce;
      emitBounceSound();
    } else if (nextX > maximumX) {
      nextX = maximumX;
      flight.vx = -flight.vx * PHYSICS.wallBounce;
      emitBounceSound();
    }
    if (nextY < workArea.y) {
      nextY = workArea.y;
      if (flight.vy < 0) flight.vy = 0;
    } else if (nextY > groundY) nextY = groundY;
    if (nextY >= groundY && flight.vy > 0) {
      const bounce = -flight.vy * PHYSICS.groundBounce;
      if (Math.abs(bounce) < PHYSICS.restSpeed) {
        moveWindow(nextX - currentX, nextY - currentY);
        flight = null;
        emit('onSound', 'land');
        emit('onLand', { hard: true });
        sayFromPool('land', { probability: 0.75, reactive: true });
        enterIdle();
        return;
      }
      flight.vy = bounce;
      emitBounceSound();
      emit('onLand', { hard: false });
    }
    moveWindow(nextX - currentX, nextY - currentY);
  }

  function update(dt) {
    if (disposed) return;
    const step = finiteNumber(dt, 0);
    if (step <= 0) return;

    if (chatterEnabled()) {
      if (!greetingSent) {
        greetingIn -= step;
        if (greetingIn <= 0) {
          greetingSent = true;
          const greeting = mergedSettings.chatter.lines.length
            ? pickFresh(mergedSettings.chatter.lines)
            : greetingForHour(new Date().getHours());
          lastChatterText = greeting;
          emit('onChatter', greeting);
        }
      }
      chatterIn -= step;
      if (chatterIn <= 0) {
        speakAmbientChatter();
        chatterIn = nextChatterSeconds();
      }
    }

    const canWalkNow =
      autoWalkEnabled() &&
      animationEnabled() &&
      (!quiet || mergedSettings.behaviorLevel === 'active');
    if (canWalkNow) {
      walkIn -= step;
      if (walkIn < 0) walkIn = 0;
    }

    if (mode === 'dragging') return;
    if (mode === 'flying') {
      updateFlight(step);
      return;
    }
    if (mode === 'walking') {
      updateWalk(step);
      return;
    }
    if (mode === 'acting') {
      if (actingRemaining !== null) {
        actingRemaining -= step;
        if (actingRemaining <= 0) enterIdle();
      }
      return;
    }
    if (mode === 'typing') return;
    if (!animationEnabled()) return;
    if (canWalkNow && walkIn <= 0) {
      startWalk();
      return;
    }
    if (!levelAllowsRandom()) return;
    randomIn -= step;
    if (randomIn <= 0) startRandomAction();
  }

  function setSettings(patch) {
    if (disposed || !patch || typeof patch !== 'object') return;
    const previous = mergedSettings;
    mergedSettings = mergeSettings(previous, patch);
    if (mergedSettings.size !== previous.size) {
      engineCall('setSize', mergedSettings.size);
    }
    if (mergedSettings.motionEnabled !== previous.motionEnabled) {
      engineCall('setMotionEnabled', mergedSettings.motionEnabled);
    }
    if (mergedSettings.chatter.intervalMinutes !== previous.chatter.intervalMinutes) {
      const maxSec = mergedSettings.chatter.intervalMinutes * 60 * 1.25;
      if (chatterIn > maxSec) chatterIn = nextChatterSeconds();
    }
    if (mergedSettings.behaviorLevel !== previous.behaviorLevel) {
      const [rMin, rMax] = randomBounds();
      if (randomIn > rMax) randomIn = between(rMin, rMax);
      const [wMin, wMax] = walkBounds();
      if (walkIn > wMax) walkIn = between(wMin, wMax);
    }
    if (!animationEnabled() && mode === 'walking') enterIdle();
    if (!autoWalkEnabled() && mode === 'walking') enterIdle();
    if (!mergedSettings.typingAnimation && mode === 'typing') enterIdle();
    notifyState();
  }

  function setQuiet(value) {
    if (disposed) return;
    const next = !!value;
    if (next === quiet) return;
    quiet = next;
    if (quiet && mode === 'walking' && mergedSettings.behaviorLevel !== 'active') enterIdle();
    const [rMin, rMax] = randomBounds();
    if (!quiet && randomIn > rMax) randomIn = between(rMin, rMax);
    notifyState();
  }

  function typingLoopRange() {
    const state = engineState();
    const total = finiteNumber(state.frameCount, 48) || 48;
    if (total >= 100) return { startFrame: 26, endFrame: 87 };
    return {
      startFrame: Math.max(0, Math.round(total * 0.12)),
      endFrame: Math.max(1, Math.round(total * 0.88))
    };
  }

  function setAgentPhase(phase) {
    if (disposed) return;
    const prevPhase = lastAgentPhase;
    lastAgentPhase = String(phase || 'idle');
    const active = phase === 'thinking' || phase === 'working';
    if (active) {
      if (mode === 'dragging' || mode === 'flying') return;
      if (!mergedSettings.typingAnimation || !animationEnabled()) {
        if (mode === 'typing') enterIdle();
        return;
      }
      if (mode === 'typing') return;
      actionToken++;
      mode = 'typing';
      action = 'random/typing';
      actingRemaining = null;
      engineCall('play', 'random/typing', {
        once: false,
        loopRange: typingLoopRange()
      });
      if (prevPhase !== 'thinking' && prevPhase !== 'working') {
        sayFromPool('phase/working', { probability: 0.7, reactive: true });
      }
      notifyState();
      return;
    }
    if (mode === 'typing') enterIdle();
    if (phase !== prevPhase) {
      if (phase === 'success') {
        emit('onSound', 'success');
        emit('onCelebrate');
        sayFromPool('phase/success', { reactive: true });
      } else if (phase === 'waiting') {
        sayFromPool('phase/waiting', { reactive: true });
      } else if (phase === 'error') {
        emit('onSound', 'error');
        sayFromPool('phase/error', { reactive: true });
      }
    }
  }

  function pointerDown(event = {}) {
    if (disposed) return;
    readGeometry();
    const x = finiteNumber(event.screenX, null);
    const y = finiteNumber(event.screenY, null);
    if (x === null || y === null || event.hit === false) return;
    const time = safeNow();
    // 按下时仅记录相对窗口的抓取点，绝不立刻瞬移窗口！
    drag = {
      start: { x, y },
      last: { x, y },
      grabX: x - windowPos.x,
      grabY: y - windowPos.y,
      active: false,
      samples: [{ t: time, x, y }]
    };
  }

  function trimSamples(samples, time) {
    while (samples.length > 1 && time - samples[0].t > PHYSICS.velocityWindowMs) samples.shift();
  }

  function pointerVelocity(samples) {
    if (!samples || samples.length < 2) return { x: 0, y: 0 };
    const first = samples[0];
    const last = samples[samples.length - 1];
    const seconds = (last.t - first.t) / 1000;
    if (!(seconds > 0.001)) return { x: 0, y: 0 };
    return { x: (last.x - first.x) / seconds, y: (last.y - first.y) / seconds };
  }

  function pointerMove(event = {}) {
    if (disposed || !drag) return;
    const x = finiteNumber(event.screenX, null);
    const y = finiteNumber(event.screenY, null);
    if (x === null || y === null) return;
    const time = safeNow();
    if (!drag.active) {
      const dist = Math.hypot(x - drag.start.x, y - drag.start.y);
      if (dist <= PHYSICS.clickSlop) return;
      drag.active = true;
      actionToken++;
      mode = 'dragging';
      action = 'drag';
      actingRemaining = null;
      walk = null;
      flight = null;
      engineCall('play', 'drag', { once: false });
      emit('onSound', 'drag');
      sayFromPool('drag', { probability: 0.7, reactive: true });
      notifyState();
    }
    drag.samples.push({ t: time, x, y });
    trimSamples(drag.samples, time);
    drag.last = { x, y };
    const vel = pointerVelocity(drag.samples);
    engineCall('setDragVelocity', vel.x);
    if (typeof currentHost.dragWindow === 'function') hostCall('dragWindow');
    else moveWindow(x - drag.grabX - windowPos.x, y - drag.grabY - windowPos.y);
  }

  function startFlight(velocity) {
    actionToken++;
    flight = {
      vx: clamp(velocity.x * PHYSICS.throwScale, -PHYSICS.maxVx, PHYSICS.maxVx),
      vy: clamp(velocity.y * PHYSICS.throwScale, -PHYSICS.maxVy, PHYSICS.maxVy)
    };
    mode = 'flying';
    action = 'drag';
    engineCall('play', 'drag', { once: false });
    notifyState();
  }

  function pointerUp() {
    if (disposed || !drag) return;
    const current = drag;
    drag = null;
    engineCall('setDragVelocity', 0);
    if (!current.active) {
      onClick();
      return;
    }
    const { samples, start } = current;
    const time = safeNow();
    const last = samples[samples.length - 1] || { x: start.x, y: start.y };
    samples.push({ t: time, x: last.x, y: last.y });
    trimSamples(samples, time);
    const velocity = pointerVelocity(samples);
    startFlight(velocity);
  }

  function cancelDrag() {
    if (disposed || (!drag && mode !== 'dragging')) return;
    const wasDragging = mode === 'dragging';
    drag = null;
    engineCall('setDragVelocity', 0);
    if (wasDragging) enterIdle();
  }

  function onClick() {
    if (disposed) return;
    const id = pick(CLICK_ACTIONS);
    playOnce(id, 'acting');
    sayFromPool(id, { probability: 0.85, reactive: true });
  }

  function emitCommand(command) {
    if (typeof currentCallbacks.onCommand === 'function') {
      try {
        currentCallbacks.onCommand(command);
      } catch (error) {
        log(`callbacks.onCommand 失败: ${error?.message || error}`);
      }
      return;
    }
    hostCall('onCommand', command);
  }

  function command(value) {
    if (disposed || !value || typeof value !== 'object') return false;
    const type = value.type;
    if (type === 'play') {
      const id = value.id;
      if (typeof id !== 'string' || !id) return false;
      if (id === 'idle') {
        enterIdle();
        return true;
      }
      playOnce(id, 'acting');
      sayFromPool(id, { probability: 0.85, reactive: false });
      return true;
    }
    if (type === 'random-act') {
      startRandomAction({ speak: true });
      return true;
    }
    if (type === 'chatter') {
      greetingSent = true;
      speakAmbientChatter();
      chatterIn = nextChatterSeconds();
      return true;
    }
    if (type === 'open-settings' || type === 'plan') {
      emitCommand({ type, id: value.id });
      return true;
    }
    log(`未知的桌宠命令: ${String(type)}`);
    return false;
  }

  function getState() {
    const canWalkNow =
      autoWalkEnabled() &&
      animationEnabled() &&
      (!quiet || mergedSettings.behaviorLevel === 'active');
    return {
      mode,
      action,
      quiet,
      facing,
      window: { x: windowPos.x, y: windowPos.y },
      nextRandomIn:
        !animationEnabled() || !levelAllowsRandom()
          ? Infinity
          : Math.max(0, Math.round(randomIn * 1000) / 1000),
      nextChatterIn: chatterEnabled() ? Math.max(0, Math.round(chatterIn * 1000) / 1000) : Infinity,
      nextWalkIn: !canWalkNow ? Infinity : Math.max(0, Math.round(walkIn * 1000) / 1000)
    };
  }

  function setGeometry(value) {
    if (!disposed) applyGeometry(value);
  }

  function dispose() {
    disposed = true;
  }

  // 初始化顺序固定：随机动作 → 碎碎念 → 自动行走。
  const [initRMin, initRMax] = randomBounds();
  randomIn = between(initRMin, initRMax);
  chatterIn = nextChatterSeconds();
  const [initWMin, initWMax] = walkBounds();
  walkIn = between(initWMin, initWMax);
  readGeometry();
  if (mergedSettings.size !== 1) engineCall('setSize', mergedSettings.size);
  if (!animationEnabled()) engineCall('setMotionEnabled', false);
  engineCall('play', 'idle');
  notifyState();

  return {
    update,
    setSettings,
    setQuiet,
    setAgentPhase,
    pointerDown,
    pointerMove,
    pointerUp,
    cancelDrag,
    onClick,
    command,
    getState,
    setGeometry,
    dispose
  };
}
