import { createAvatar } from './companion-avatar.js';

const api = window.mobiCompanion,
  $ = (id) => document.getElementById(id);
const labels = {
  idle: '随时准备，一起创作',
  thinking: '正在思考你的要求',
  working: '正在处理这轮对话',
  waiting: '有内容等你确认',
  success: '本轮对话已结束',
  error: '执行遇到问题',
  locked: '当前只读浏览'
};
const descriptions = {
  idle: '你的作品和对话都在原处。',
  thinking: '保持窗口收起也可以继续处理。',
  working: '展开助手可查看实时执行记录。',
  waiting: '请打开助手，查看需要确认的内容。',
  success: '打开助手查看本轮回复与结果。',
  error: '打开助手查看原因与后续操作。',
  locked: '功能需开通，桌宠不会代你执行操作。'
};
// 显示框（size=1 时的 CSS px）由主进程与 pet-engine 共用同一组常量；
// 窗口高度 = 显示框高 + 顶部气泡/碎碎念留白。
const PET_FRAME = Object.freeze({ width: 337.8, height: 190 });
const PET_ACTION_GROUPS = Object.freeze(['drag', 'click', 'move', 'random']);
const PET_GROUP_TITLES = Object.freeze({
  drag: '拖拽',
  click: '点击回应',
  move: '移动',
  random: '随机动作'
});
const PHASES = new Set(['idle', 'thinking', 'working', 'waiting', 'success', 'error', 'locked']);
const VOICE_PHASES = new Set(['recording', 'speaking']);

let avatar = null,
  engine = null,
  behavior = null,
  petAudio = null,
  petSettings = null,
  snapshot = { phase: 'idle', motionEnabled: true },
  localMotion = null,
  disposed = false,
  drag = null,
  dragV2 = null,
  dragVersion = 0,
  moveX = 0,
  moveY = 0,
  moveTimer = null,
  passthrough = false,
  v2Active = false,
  raf = 0,
  nextFrame = 0,
  lastFrame = 0,
  clock = 0,
  paused = true,
  errorTimer = 0,
  chatterTimer = 0,
  chatterHideTimer = 0,
  actionsOpen = false,
  actionsBuilt = false,
  lastVoiceChatterAt = 0,
  lastAgentPhase = 'idle',
  lastQuiet = null,
  lastPetKey = '',
  unsubscribeState = null,
  unsubscribeCommand = null;

function logLine(line) {
  try {
    const result = api?.log?.(String(line).slice(0, 400));
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {}
}

function callApi(name, ...args) {
  try {
    const fn = api && api[name];
    if (typeof fn !== 'function') return Promise.resolve(undefined);
    return Promise.resolve(fn.apply(api, args));
  } catch (failure) {
    return Promise.reject(failure);
  }
}

function error(message, options = {}) {
  const target = $('pet-error');
  if (!target) return;
  target.hidden = false;
  target.textContent = String(message || '桌宠暂时不可用。');
  clearTimeout(errorTimer);
  errorTimer = 0;
  if (options.autoHide) {
    errorTimer = setTimeout(() => {
      if (!target.hidden) target.hidden = true;
    }, options.autoHide);
  }
}

function clearError() {
  const target = $('pet-error');
  if (!target) return;
  clearTimeout(errorTimer);
  errorTimer = 0;
  target.hidden = true;
  target.textContent = '';
}

function motion() {
  return localMotion ?? snapshot.motionEnabled !== false;
}

function isPetSettings(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function numberIn(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

// 主进程状态里的 pet 是 PetPreferences.toRenderer() 的子集；这里再收一次边界，
// 避免异常状态把引擎尺寸/音量写到非法值。
function pickPetSettings(source) {
  if (!isPetSettings(source)) return null;
  const clickSound = isPetSettings(source.clickSound) ? source.clickSound : {};
  const chatter = isPetSettings(source.chatter) ? source.chatter : {};
  return {
    enabled: source.enabled !== false,
    motionEnabled: source.motionEnabled !== false,
    autoWalk: source.autoWalk !== false,
    typingAnimation: source.typingAnimation !== false,
    clickSound: {
      enabled: clickSound.enabled !== false,
      volume: numberIn(clickSound.volume, 0.6, 0, 1)
    },
    chatter: {
      enabled: chatter.enabled !== false,
      lines: Array.isArray(chatter.lines)
        ? chatter.lines.filter((line) => typeof line === 'string').slice(0, 50)
        : [],
      intervalMinutes: numberIn(chatter.intervalMinutes, 5, 1, 60)
    },
    size: numberIn(source.size, 1, 0.5, 2),
    behaviorLevel: ['quiet', 'standard', 'active'].includes(source.behaviorLevel)
      ? source.behaviorLevel
      : 'standard'
  };
}

function applyMode(state) {
  // 只有主进程确认了 pet 设置才使用 v2 的紧凑/面板形态；旧版没有 pet 时保持
  // v1 的完整气泡，避免升级瞬间把按钮藏起来。
  const compact = isPetSettings(state.pet) && state.petMode !== 'panel';
  document.body.classList.toggle('pet-compact', compact);
  document.body.classList.toggle('pet-panel', !compact);
}

function applyPetSnapshot(source) {
  const next = pickPetSettings(source);
  if (!next) return;
  petSettings = next;
  const key = JSON.stringify(next);
  if (key === lastPetKey) return;
  lastPetKey = key;
  document.body.style.setProperty('--pet-frame-h', Math.round(PET_FRAME.height * next.size) + 'px');
  if (engine) {
    try {
      engine.setSize(next.size);
    } catch (failure) {
      logLine('engine setSize failed: ' + (failure?.message || failure));
    }
  }
  if (behavior) {
    try {
      behavior.setSettings(next);
    } catch (failure) {
      logLine('behavior setSettings failed: ' + (failure?.message || failure));
    }
  }
}

function render(next) {
  if (!next || typeof next !== 'object') return;
  const wasVisible = snapshot.visible;
  snapshot = { ...snapshot, ...next, voiceQuota: next.voiceQuota || null };
  if (snapshot.visible && !wasVisible) passthrough = false;
  const phase = PHASES.has(snapshot.phase) ? snapshot.phase : 'idle',
    voicePhase = VOICE_PHASES.has(snapshot.voicePhase) ? snapshot.voicePhase : 'idle';
  document.body.dataset.phase = phase;
  document.body.dataset.voicePhase = voicePhase;
  const statusEl = $('pet-status');
  if (statusEl)
    statusEl.textContent =
      voicePhase === 'speaking'
        ? '正在用语音回复你'
        : voicePhase === 'recording'
          ? '正在听你说话'
          : labels[phase];
  const descriptionEl = $('pet-description');
  if (descriptionEl) {
    descriptionEl.textContent =
      voicePhase === 'recording'
        ? '说完后自动发送，随时可以挂断。'
        : voicePhase === 'speaking'
          ? '打开对话可打断回复或挂断通话。'
          : descriptions[phase];
    if (voicePhase === 'idle' && phase !== 'locked' && snapshot.voiceQuota) {
      const quota = snapshot.voiceQuota;
      descriptionEl.textContent =
        Date.parse(quota.resetsAt) > Date.now()
          ? `今日免费对话语音剩余 ${quota.remainingCharacters.toLocaleString()} 字 · 零点重置`
          : '新一天额度待刷新，可在语音设置查看。';
    }
  }
  const motionBtn = $('pet-motion');
  if (motionBtn) {
    motionBtn.textContent = motion() ? '暂停动画' : '开启动画';
    motionBtn.title = motion() ? '当前动画开启，点击暂停' : '当前动画已暂停，点击开启';
    motionBtn.setAttribute('aria-pressed', String(motion()));
  }
  applyMode(snapshot);
  applyPetSnapshot(snapshot.pet);
  if (behavior) {
    if (phase !== lastAgentPhase) {
      lastAgentPhase = phase;
      try {
        behavior.setAgentPhase(phase);
      } catch (failure) {
        logLine('behavior setAgentPhase failed: ' + (failure?.message || failure));
      }
    }
    const quiet = snapshot.quiet === true;
    if (quiet !== lastQuiet) {
      lastQuiet = quiet;
      try {
        behavior.setQuiet(quiet);
      } catch (failure) {
        logLine('behavior setQuiet failed: ' + (failure?.message || failure));
      }
    }
  }
  avatar?.setState?.(phase);
  avatar?.setAudioLevel?.(voicePhase === 'speaking' ? snapshot.audioLevel || 0 : 0);
  avatar?.setMotionEnabled?.(motion());
  avatar?.setVisible?.(snapshot.visible !== false && !document.hidden);
  engine?.setAgentPhase?.(phase);
  if (VOICE_PHASES.has(voicePhase)) {
    petAudio?.stopVoice?.();
    engine?.setAudioLevel?.(voicePhase === 'speaking' ? snapshot.audioLevel || 0 : 0);
  }
  syncPause();
}

async function restore() {
  try {
    await callApi('restore');
  } catch {
    error('未能恢复主窗口，请从任务栏打开 REIGNIX。');
  }
}

function syncPause() {
  const next = document.hidden || snapshot.visible === false;
  if (next === paused) return;
  paused = next;
  if (v2Active) {
    try {
      engine.setVisible(!paused);
    } catch {}
    if (!paused) {
      lastFrame = 0;
      nextFrame = 0;
    }
  }
}

function hitTestPoint(clientX, clientY) {
  if (v2Active && engine) {
    try {
      return engine.hitTest(clientX, clientY) === true;
    } catch {
      return false;
    }
  }
  if (avatar) {
    try {
      return avatar.hitTest?.(clientX, clientY) === true;
    } catch {
      return false;
    }
  }
  return false;
}

function setPassthrough(next) {
  const value = !!next;
  if (value === passthrough) return;
  passthrough = value;
  void callApi('setPointerPassthrough', value).catch(() => {});
}

/* ---------- 主循环：单个 rAF，60Hz deadline 节流 ---------- */

function frame(now) {
  raf = requestAnimationFrame(frame);
  if (disposed || !v2Active || paused) return;
  // 与 v1 companion-avatar 一致：rAF 跟随显示器刷新率，这里累积 60Hz deadline。
  if (nextFrame && now + 0.25 < nextFrame) return;
  nextFrame = (nextFrame || now) + 1000 / 60;
  if (nextFrame < now) nextFrame = now + 1000 / 60;
  const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
  lastFrame = now;
  clock += dt * 1000;
  try {
    engine.tick(clock);
  } catch (failure) {
    void engineFailure(failure);
    return;
  }
  // 「做个动作」卡片打开期间冻结行为排程（与菜单打开暂停随机动作一致），
  // 但动画继续，角色仍在呼吸。
  if (!actionsOpen) {
    try {
      behavior.update(dt);
    } catch (failure) {
      logLine('behavior update failed: ' + (failure?.message || failure));
    }
  }
}

function startLoop() {
  if (raf || disposed) return;
  raf = requestAnimationFrame(frame);
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  nextFrame = 0;
  lastFrame = 0;
}

/* ---------- 行走与抛掷位移 ---------- */

function flushMove() {
  clearTimeout(moveTimer);
  moveTimer = null;
  const x = moveX,
    y = moveY;
  moveX = moveY = 0;
  if (!x && !y) return;
  const count = Math.ceil(Math.max(Math.abs(x), Math.abs(y)) / 512);
  const version = dragVersion;
  void (async () => {
    for (let i = 0; i < count && version === dragVersion; i++)
      await callApi('moveBy', x / count, y / count);
  })().catch(() => {});
}

function queueMove(dx, dy) {
  if (drag || dragV2 || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
  moveX += dx;
  moveY += dy;
  if (!moveTimer) moveTimer = setTimeout(flushMove, 24);
}

function beginPointerDrag(event) {
  clearTimeout(moveTimer);
  moveTimer = null;
  moveX = moveY = 0;
  return {
    id: event.pointerId,
    grabX: event.clientX,
    grabY: event.clientY,
    version: ++dragVersion,
    moved: false,
    timer: null
  };
}

function queuePointerDrag(gesture) {
  gesture.moved = true;
  if (gesture.timer) return;
  gesture.timer = setTimeout(() => {
    gesture.timer = null;
    void callApi('dragToCursor', gesture.grabX, gesture.grabY, false).catch(() => {});
  }, 24);
}

function dropPointerDrag(gesture) {
  clearTimeout(gesture.timer);
  return gesture.moved
    ? callApi('dragToCursor', gesture.grabX, gesture.grabY, true)
    : Promise.resolve(null);
}

/* ---------- 碎碎念气泡与大肥鱼原声语音/音效 ---------- */

function showChatter(text) {
  const target = $('pet-chatter');
  if (!target) return;
  if (VOICE_PHASES.has(snapshot.voicePhase)) return;
  const line = String(text == null ? '' : text)
    .trim()
    .slice(0, 120);
  if (!line) return;
  target.textContent = line;
  target.hidden = false;
  clearTimeout(chatterTimer);
  clearTimeout(chatterHideTimer);
  requestAnimationFrame(() => {
    if (target.textContent === line) target.classList.add('is-visible');
  });
  const spokeVoice = petAudio?.speakText?.(line) === true;
  if (spokeVoice) {
    lastVoiceChatterAt = Date.now();
  } else {
    engine?.triggerTalk?.(Math.min(2000, Math.max(700, line.length * 75)));
  }
  const ms = Math.min(4800, Math.max(2400, 1800 + line.length * 100));
  chatterTimer = setTimeout(() => {
    target.classList.remove('is-visible');
    chatterHideTimer = setTimeout(() => {
      if (!target.classList.contains('is-visible')) target.hidden = true;
    }, 260);
  }, ms);
}

function playPetSound(kind = 'wave') {
  if (!petAudio || VOICE_PHASES.has(snapshot.voicePhase)) return;
  const name = String(kind || 'wave');
  // 若刚刚因同一事件触发了原声碎碎念，跳过重叠点击提示音，保留柔和物理/道具音效
  if (
    ['shy', 'wave', 'jump', 'drag', 'land', 'lion', 'success'].includes(name) &&
    Date.now() - lastVoiceChatterAt < 120
  ) {
    return;
  }
  petAudio.play(name);
}

/* ---------- 做个动作 · 大肥鱼 ---------- */

function actionRows() {
  const actions = Array.isArray(engine?.manifest?.actions) ? engine.manifest.actions : [];
  return actions.filter(
    (action) => action && typeof action.id === 'string' && action.id !== 'idle'
  );
}

function buildActionsCard() {
  const host = $('pet-actions-groups');
  if (!host) return 0;
  const rows = actionRows();
  if (!rows.length) return 0;
  const groups = new Map();
  for (const action of rows) {
    const category = typeof action.category === 'string' ? action.category : 'random';
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(action);
  }
  const ordered = [
    ...PET_ACTION_GROUPS.filter((category) => groups.has(category)),
    ...[...groups.keys()].filter((category) => !PET_ACTION_GROUPS.includes(category))
  ];
  host.textContent = '';
  let count = 0;
  for (const category of ordered) {
    const section = document.createElement('section');
    section.className = 'pet-actions-group';
    section.dataset.category = category;
    const title = document.createElement('h3');
    title.textContent = PET_GROUP_TITLES[category] || category;
    section.appendChild(title);
    for (const action of groups.get(category)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'pet-actions-row';
      row.dataset.actionId = action.id;
      const name = document.createElement('span');
      name.className = 'pet-actions-name';
      name.textContent = String(action.name || action.id);
      row.appendChild(name);
      if (action.loop === true) {
        const badge = document.createElement('span');
        badge.className = 'pet-actions-loop';
        badge.textContent = '循环';
        row.appendChild(badge);
      }
      row.addEventListener('click', () => {
        closeActions();
        try {
          behavior?.command?.({ type: 'play', id: action.id });
        } catch {
          error('这个动作暂时播不了，请稍后再试。', { autoHide: 3600 });
        }
      });
      section.appendChild(row);
      count += 1;
    }
    host.appendChild(section);
  }
  return count;
}

function openActions() {
  const card = $('pet-actions-card');
  if (!card) return;
  if (!v2Active || !engine || !behavior) {
    error('动态形象暂不可用，动作卡片暂时打不开。', { autoHide: 4200 });
    return;
  }
  if (!actionsBuilt) {
    if (!buildActionsCard()) {
      error('动作清单未载入，请稍后再试。', { autoHide: 4200 });
      return;
    }
    actionsBuilt = true;
  }
  actionsOpen = true;
  card.hidden = false;
  document.body.classList.add('pet-actions-open');
  passthrough = false;
  clearError();
  void callApi('setPointerPassthrough', false).catch(() => {});
  const first = card.querySelector('.pet-actions-row');
  first?.focus?.();
}

function closeActions() {
  const card = $('pet-actions-card');
  if (!actionsOpen) {
    if (card) card.hidden = true;
    return;
  }
  actionsOpen = false;
  if (card) card.hidden = true;
  document.body.classList.remove('pet-actions-open');
}

function focusActionRow(index) {
  const card = $('pet-actions-card');
  if (!card) return;
  const rows = [...card.querySelectorAll('.pet-actions-row')];
  if (!rows.length) return;
  const target = index < 0 ? rows.length - 1 : Math.min(index, rows.length - 1);
  rows[target].focus();
}

function moveActionFocus(step) {
  const card = $('pet-actions-card');
  if (!card) return;
  const rows = [...card.querySelectorAll('.pet-actions-row')];
  if (!rows.length) return;
  const index = rows.indexOf(document.activeElement);
  const length = rows.length;
  const next = index < 0 ? 0 : (((index + step) % length) + length) % length;
  rows[next].focus();
}

function onKeydown(event) {
  if (event.key === 'Escape' && actionsOpen) {
    event.preventDefault();
    closeActions();
    $('pet-sprite')?.focus?.();
    return;
  }
  if (!actionsOpen) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveActionFocus(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveActionFocus(-1);
  } else if (event.key === 'Home') {
    event.preventDefault();
    focusActionRow(0);
  } else if (event.key === 'End') {
    event.preventDefault();
    focusActionRow(-1);
  }
}

/* ---------- 菜单命令 ---------- */

function onPetCommand(command) {
  if (!command || typeof command !== 'object') return;
  const type = String(command.type || '');
  if (type === 'actions') {
    openActions();
    return;
  }
  if (type === 'open-settings' || type === 'plan') {
    closeActions();
    return;
  }
  if (type === 'play' && typeof command.id === 'string') {
    closeActions();
    try {
      behavior?.command?.({ type: 'play', id: command.id });
    } catch {
      error('这个动作暂时播不了，请稍后再试。', { autoHide: 3600 });
    }
    return;
  }
  if (type === 'random-act') {
    closeActions();
    try {
      behavior?.command?.({ type: 'random-act' });
    } catch {
      error('这个动作暂时播不了，请稍后再试。', { autoHide: 3600 });
    }
    return;
  }
  if (type === 'chatter') {
    closeActions();
    try {
      behavior?.command?.({ type: 'chatter' });
    } catch {}
  }
}

/* ---------- 启动：v2 优先，失败回退 v1 ---------- */

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (failure) => {
        clearTimeout(timer);
        reject(failure);
      }
    );
  });
}

async function startV1() {
  const character = $('pet-character');
  const sprite = $('pet-sprite');
  if (sprite) sprite.hidden = true;
  if (character) character.hidden = false;
  const canvas = $('pet-canvas');
  if (!canvas) {
    error('角色画布缺失，请重启桌宠。');
    return false;
  }
  try {
    avatar = await createAvatar({
      canvas,
      view: 'full',
      onError: () => error('角色载入失败，仍可点击“打开对话”返回。')
    });
  } catch (failure) {
    error((failure && failure.message) || '角色载入失败，仍可返回主窗口。');
    return false;
  }
  if (disposed) {
    avatar?.dispose?.();
    avatar = null;
    return false;
  }
  render(snapshot);
  return true;
}

async function engineFailure(failure) {
  logLine('engine failure: ' + (failure?.message || failure));
  await fallbackToV1('动态形象暂不可用，已切回静态角色。');
}

async function fallbackToV1(message) {
  if (disposed) return;
  const wasV2 = v2Active;
  v2Active = false;
  stopLoop();
  closeActions();
  if (dragV2) void dropPointerDrag(dragV2).catch(() => {});
  dragV2 = null;
  document.body.classList.remove('dragging');
  if (behavior) {
    try {
      behavior.cancelDrag?.();
      behavior.dispose?.();
    } catch {}
    behavior = null;
  }
  if (engine) {
    try {
      engine.dispose?.();
    } catch {}
    engine = null;
  }
  if (petAudio) {
    try {
      petAudio.dispose?.();
    } catch {}
    petAudio = null;
  }
  lastPetKey = '';
  if (message) error(message, { autoHide: 5200 });
  logLine('v1 fallback' + (wasV2 ? '' : ' (v2 未启动)'));
  await startV1();
}

async function startPetV2(state) {
  const sprite = $('pet-sprite');
  const character = $('pet-character');
  if (!sprite) throw new Error('缺少逐帧精灵画布。');
  let createPetEngine;
  let createPetBehavior;
  let createPetAudio;
  let createPetStageFx;
  try {
    const [engineModule, behaviorModule, audioModule, stageFxModule] = await Promise.all([
      import('./pet-engine.js'),
      import('./pet-behavior.js'),
      import('./pet-audio.js'),
      import('./pet-stage-fx.js')
    ]);
    createPetEngine = engineModule?.createPetEngine;
    createPetBehavior = behaviorModule?.createPetBehavior;
    createPetAudio = audioModule?.createPetAudio;
    createPetStageFx = stageFxModule?.createPetStageFx;
  } catch (failure) {
    throw new Error('逐帧动画模块未就绪。');
  }
  if (typeof createPetEngine !== 'function' || typeof createPetBehavior !== 'function')
    throw new Error('逐帧动画模块接口不完整。');
  petSettings = pickPetSettings(state.pet) || petSettings;
  if (character) character.hidden = true;
  sprite.hidden = false;
  petAudio =
    typeof createPetAudio === 'function'
      ? createPetAudio({
          getSettings: () => petSettings,
          onAudioLevel: (level) => {
            if (!VOICE_PHASES.has(snapshot.voicePhase)) {
              engine?.setAudioLevel?.(level);
            }
          }
        })
      : null;
  const stageFx =
    typeof createPetStageFx === 'function'
      ? createPetStageFx({
          atlasUrl: '/companion-assets/dafeiyu-expressions.png',
          onSoundCue: (kind) => playPetSound(kind)
        })
      : null;
  const instance = createPetEngine({
    canvas: sprite,
    assetsBase: '/pet-assets',
    character: 'dafeiyu',
    frame: { width: PET_FRAME.width, height: PET_FRAME.height },
    fps: 12,
    livePuppet: stageFx,
    bottomMargin: 0,
    onError: (failure) => logLine('engine onError: ' + (failure?.message || failure))
  });
  if (!instance || !instance.ready) throw new Error('逐帧动画引擎创建失败。');
  engine = instance;
  await withTimeout(instance.ready, 5000, '动态形象载入超时。');
  try {
    engine.setSize(petSettings.size);
    engine.setMotionEnabled(petSettings.motionEnabled !== false);
  } catch {}
  engine.play('idle');
  behavior = createPetBehavior({
    engine,
    host: {
      moveBy: queueMove,
      dragWindow: () => {
        if (dragV2) queuePointerDrag(dragV2);
      },
      setPointerPassthrough: (value) => {
        passthrough = !!value;
        return callApi('setPointerPassthrough', !!value).catch(() => {});
      },
      showMenu: () => callApi('showMenu').catch(() => {}),
      log: (line) => logLine('behavior: ' + String(line)),
      getGeometry: () => callApi('getGeometry'),
      onChatter: (text) => showChatter(text),
      onSound: (kind) => playPetSound(kind),
      onLand: () => engine?.triggerLand?.(),
      onCelebrate: () => engine?.triggerCelebrate?.()
    },
    settings: petSettings,
    callbacks: {
      onChatter: (text) => showChatter(text),
      onSound: (kind) => playPetSound(kind),
      onLand: () => engine?.triggerLand?.(),
      onCelebrate: () => engine?.triggerCelebrate?.(),
      onState: () => {}
    }
  });
  if (!behavior) throw new Error('桌宠行为模块创建失败。');
  v2Active = true;
  paused = true;
  lastAgentPhase = PHASES.has(snapshot.phase) ? snapshot.phase : 'idle';
  lastQuiet = snapshot.quiet === true;
  try {
    behavior.setAgentPhase(lastAgentPhase);
    behavior.setQuiet(lastQuiet);
  } catch {}
  document.body.style.setProperty(
    '--pet-frame-h',
    Math.round(PET_FRAME.height * petSettings.size) + 'px'
  );
  startLoop();
  syncPause();
  engine.setVisible(!paused);
  logLine('v2 ready');
  return true;
}

/* ---------- v1 气泡/按钮交互（两条路径共用） ---------- */

const restoreBtn = $('pet-restore');
if (restoreBtn) restoreBtn.onclick = restore;
const voiceBtn = $('pet-voice');
if (voiceBtn)
  voiceBtn.onclick = () =>
    void callApi('restore', { mode: 'voice' }).catch(() =>
      error('未能开始语音通话，请返回主窗口。')
    );
const hideBtn = $('pet-hide');
if (hideBtn) hideBtn.onclick = () => void callApi('hide').catch(() => error('隐藏失败，请重试。'));
const motionBtn = $('pet-motion');
if (motionBtn)
  motionBtn.onclick = () => {
    localMotion = !motion();
    if (behavior && petSettings) {
      try {
        behavior.setSettings({ ...petSettings, motionEnabled: localMotion });
      } catch {}
    }
    render(snapshot);
  };

const COLLAPSE_KEY = 'reignix_pet_bubble_collapsed_v1';
let bubbleCollapsed = false;
try {
  bubbleCollapsed = localStorage.getItem(COLLAPSE_KEY) === '1';
} catch {}
function syncBubbleCollapse() {
  const body = $('pet-bubble-body');
  const btn = $('pet-collapse');
  document.body.classList.toggle('pet-bubble-collapsed', bubbleCollapsed);
  if (body) body.hidden = bubbleCollapsed;
  if (btn) {
    btn.textContent = bubbleCollapsed ? '+' : '—';
    btn.setAttribute('aria-expanded', String(!bubbleCollapsed));
    btn.title = bubbleCollapsed ? '展开对话框' : '收起对话框';
    btn.setAttribute('aria-label', btn.title);
  }
}
$('pet-collapse')?.addEventListener('click', (event) => {
  event.stopPropagation();
  bubbleCollapsed = !bubbleCollapsed;
  try {
    localStorage.setItem(COLLAPSE_KEY, bubbleCollapsed ? '1' : '0');
  } catch {}
  syncBubbleCollapse();
});
$('pet-bubble')?.addEventListener('click', (event) => {
  if (!bubbleCollapsed || event.target.closest?.('#pet-collapse')) return;
  bubbleCollapsed = false;
  try {
    localStorage.setItem(COLLAPSE_KEY, '0');
  } catch {}
  syncBubbleCollapse();
});
syncBubbleCollapse();

const character = $('pet-character');
if (character) {
  character.ondblclick = (event) => {
    if (hitTestPoint(event.clientX, event.clientY)) void restore();
  };
  character.onkeydown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void restore();
    }
  };
  character.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !avatar?.hitTest?.(event.clientX, event.clientY)) return;
    drag = beginPointerDrag(event);
    character.setPointerCapture(event.pointerId);
    document.body.classList.add('dragging');
  });
  character.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    queuePointerDrag(drag);
  });
  const stopDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    void dropPointerDrag(drag).catch(() => {});
    drag = null;
    document.body.classList.remove('dragging');
  };
  character.addEventListener('pointerup', stopDrag);
  character.addEventListener('pointercancel', stopDrag);
  character.addEventListener('lostpointercapture', stopDrag);
}

/* ---------- v2 指针：命中才拦事件，透明区回穿透 ---------- */

async function finishV2Drag(event) {
  if (!v2Active || !dragV2) return;
  if (event && event.pointerId !== undefined && event.pointerId !== dragV2.id) return;
  const gesture = dragV2;
  const activeBehavior = behavior;
  dragV2 = null;
  document.body.classList.remove('dragging');
  try {
    const landed = await dropPointerDrag(gesture);
    if (disposed || activeBehavior !== behavior || gesture.version !== dragVersion) return;
    if (landed) activeBehavior.setGeometry(landed);
    if (event.type === 'pointerup') activeBehavior.pointerUp();
    else activeBehavior.cancelDrag();
  } catch (failure) {
    if (activeBehavior === behavior && gesture.version === dragVersion) activeBehavior.cancelDrag();
    logLine('pointer up failed: ' + (failure?.message || failure));
  }
}

document.addEventListener(
  'pointerdown',
  (event) => {
    if (disposed) return;
    petAudio?.unlock?.();
    if (actionsOpen) {
      const card = $('pet-actions-card');
      if (card && !card.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        closeActions();
      }
      return;
    }
    if (!v2Active || event.button !== 0) return;
    if (event.target.closest?.('#pet-bubble,#pet-error,.pet-hint,#pet-actions-card')) return;
    if (!hitTestPoint(event.clientX, event.clientY)) return;
    dragV2 = beginPointerDrag(event);
    document.body.classList.add('dragging');
    try {
      $('pet-sprite')?.setPointerCapture?.(event.pointerId);
    } catch {}
    try {
      behavior.pointerDown({
        screenX: event.screenX,
        screenY: event.screenY,
        hit: true
      });
    } catch (failure) {
      logLine('pointer down failed: ' + (failure?.message || failure));
    }
  },
  true
);

document.addEventListener(
  'pointermove',
  (event) => {
    if (!v2Active || !dragV2 || event.pointerId !== dragV2.id) return;
    try {
      behavior.pointerMove({ screenX: event.screenX, screenY: event.screenY });
    } catch (failure) {
      logLine('pointer move failed: ' + (failure?.message || failure));
    }
  },
  true
);
document.addEventListener('pointerup', finishV2Drag, true);
document.addEventListener('pointercancel', finishV2Drag, true);
// 系统取消指针捕获（窗口失焦等）时也要结束拖拽，避免行为状态卡在 dragging。
document.addEventListener('lostpointercapture', finishV2Drag, true);

// The canvas alpha test reads one CPU-backed pixel. Do not drop the final move:
// a throttled move into the character otherwise leaves the first click passing
// through when the user stops moving immediately before clicking.
document.addEventListener('pointermove', (event) => {
  const control = !!event.target.closest?.('#pet-bubble,#pet-error,#pet-actions-card');
  const hit = control || hitTestPoint(event.clientX, event.clientY) === true;
  if (v2Active && engine && window.innerWidth > 0 && window.innerHeight > 0) {
    const nx = (event.clientX / window.innerWidth - 0.5) * 2;
    const ny = (event.clientY / window.innerHeight - 0.5) * 2;
    engine.setPointer?.(nx, ny);
  }
  const next = !hit && !drag && !dragV2;
  if (next !== passthrough) {
    passthrough = next;
    void callApi('setPointerPassthrough', next).catch(() => {});
  }
});
document.addEventListener('pointerleave', () => {
  engine?.setPointer?.(0, 0);
  if (!drag && !dragV2) {
    passthrough = true;
    void callApi('setPointerPassthrough', true).catch(() => {});
  }
});

document.addEventListener('contextmenu', (event) => {
  if (disposed) return;
  if (actionsOpen) {
    event.preventDefault();
    closeActions();
    return;
  }
  // 与 v1 一致：只有点中角色才弹原生菜单；空白区本来就在穿透。
  if (!hitTestPoint(event.clientX, event.clientY)) return;
  event.preventDefault();
  void callApi('showMenu').catch(() => {});
});

document.addEventListener('dblclick', (event) => {
  if (!v2Active) return;
  if (hitTestPoint(event.clientX, event.clientY)) void restore();
});

$('pet-actions-close')?.addEventListener('click', (event) => {
  event.stopPropagation();
  closeActions();
  $('pet-sprite')?.focus?.();
});
document.addEventListener('keydown', onKeydown);

const sprite = $('pet-sprite');
if (sprite) {
  sprite.onkeydown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      void restore();
    }
  };
}

/* ---------- 生命周期 ---------- */

try {
  unsubscribeState = api?.onState?.(render) || null;
} catch (failure) {
  logLine('onState subscribe failed: ' + (failure?.message || failure));
}

document.addEventListener('visibilitychange', () => {
  avatar?.setVisible?.(snapshot.visible !== false && !document.hidden);
  syncPause();
});
window.addEventListener('resize', () => avatar?.resize?.());

window.addEventListener(
  'pagehide',
  () => {
    disposed = true;
    try {
      unsubscribeState?.();
      unsubscribeCommand?.();
    } catch {}
    clearTimeout(moveTimer);
    clearTimeout(drag?.timer);
    clearTimeout(dragV2?.timer);
    clearTimeout(errorTimer);
    clearTimeout(chatterTimer);
    clearTimeout(chatterHideTimer);
    stopLoop();
    try {
      behavior?.cancelDrag?.();
      behavior?.dispose?.();
    } catch {}
    try {
      engine?.dispose?.();
    } catch {}
    try {
      petAudio?.dispose?.();
    } catch {}
    try {
      avatar?.dispose?.();
    } catch {}
  },
  { once: true }
);

try {
  if (!api) throw Error('请从 REIGNIX 桌面客户端打开桌宠。');
  const initial = await api.getState();
  render(initial);
  if (isPetSettings(initial.pet)) {
    try {
      unsubscribeCommand = api.onCommand?.(onPetCommand) || null;
    } catch (failure) {
      logLine('onCommand subscribe failed: ' + (failure?.message || failure));
    }
    try {
      await startPetV2(initial);
    } catch (failure) {
      logLine('v2 start failed: ' + (failure?.message || failure));
      await fallbackToV1('动态形象暂不可用，已切回静态角色。');
    }
  } else {
    await startV1();
  }
} catch (failure) {
  error((failure && failure.message) || '角色载入失败，仍可返回主窗口。');
  // 即使协作接口缺失，也尽量画出 v1 静态角色，绝不白屏。
  try {
    await startV1();
  } catch {}
}
