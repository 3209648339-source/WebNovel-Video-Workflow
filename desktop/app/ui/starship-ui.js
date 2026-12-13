(function () {
  'use strict';
  const motionKey = 'mobi.local.companionMotion';
  const read = (key, fallback) => {
    try {
      return (window.SJLocalStorage || localStorage).getItem(key) || fallback;
    } catch {
      return fallback;
    }
  };
  const write = (key, value) => {
    try {
      (window.SJLocalStorage || localStorage).setItem(key, value);
    } catch {}
  };
  let motion =
      read(
        motionKey,
        window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'off' : 'on'
      ) !== 'off',
    avatar = null,
    loadPromise = null,
    disposed = false,
    lastSignature = '',
    lastRunKey = '',
    wasRunning = false,
    successUntil = 0,
    unread = false;
  let voiceLevel = 0,
    voicePhase = 'idle',
    lastVoicePublish = 0,
    voiceQuota = null,
    quotaOwner = null,
    inputHold = false,
    voiceSettleTimer = 0;
  function syncInputPause() {
    clearTimeout(voiceSettleTimer);
    voiceSettleTimer = 0;
    if (disposed || !avatar) return;
    const settling =
      inputHold && voicePhase === 'idle' && (avatar.getState?.().mouthLevel || 0) > 0.01;
    avatar.setPaused?.(inputHold && voicePhase === 'idle' && !settling);
    if (settling) voiceSettleTimer = setTimeout(syncInputPause, 50);
  }
  function onInputActivity(event) {
    if (disposed) return;
    inputHold = event.detail?.active === true;
    syncInputPause();
  }
  window.addEventListener('sj-text-input-activity', onInputActivity);
  const phaseLabels = {
    idle: '随时准备，一起创作',
    thinking: '正在思考你的要求',
    working: '正在处理这轮对话',
    waiting: '有内容等你确认',
    success: '本轮对话已结束',
    error: '执行遇到问题，查看详情',
    locked: '当前只读 · 开通后开始创作'
  };
  const byId = (id) => document.getElementById(id);
  const stage = document.createElement('section');
  stage.className = 'companion-stage';
  stage.setAttribute('aria-label', '大肥鱼 · 创作伙伴');
  stage.innerHTML =
    '<div class="companion-stage-orbit" aria-hidden="true"></div><canvas id="companion-portrait" aria-label="大肥鱼 · 创作伙伴预览"></canvas><div class="companion-stage-copy"><span class="companion-eyebrow">花庭 · 大肥鱼</span><strong>今天也陪你，把故事写好</strong><span id="companion-main-status" role="status">正在载入大肥鱼…</span><div class="companion-stage-actions"><button type="button" id="companion-detach" data-access-view>收起为桌宠 ↗</button><button type="button" id="companion-motion" data-access-view aria-pressed="true" title="切换角色动态">动态</button></div></div>';
  byId('assistant-rail')?.querySelector('.assistant-head')?.after(stage);
  stage.title = '大肥鱼 · 插画动态伙伴';
  const feedback = document.createElement('span');
  feedback.id = 'companion-feedback';
  feedback.className = 'companion-feedback';
  feedback.setAttribute('role', 'status');
  stage.append(feedback);
  function enabled() {
    return true;
  }
  function expanded() {
    return typeof assistantIsExpanded === 'function' ? assistantIsExpanded() : true;
  }
  function syncPortraitVisibility(open = expanded()) {
    avatar?.setVisible?.(
      enabled() &&
        open &&
        !document.hidden &&
        !document.body.classList.contains('assistant-unavailable')
    );
  }
  function note(message) {
    feedback.textContent = message;
  }
  async function ensureAvatar() {
    if (avatar || loadPromise || disposed || !enabled()) return loadPromise;
    loadPromise = (async () => {
      try {
        const { createAvatar } = await import('./companion-avatar.js');
        const instance = await createAvatar({
          canvas: byId('companion-portrait'),
          view: 'portrait',
          onError: () => note('角色暂未载入；对话功能仍可正常使用。')
        });
        if (disposed) {
          instance?.dispose?.();
          return;
        }
        avatar = instance;
        syncInputPause();
        avatar?.setMotionEnabled?.(motion);
        syncPortraitVisibility();
        syncState(true);
      } catch {
        note('角色暂未载入，可继续使用助手或重新打开软件。');
      } finally {
        loadPromise = null;
      }
    })();
    return loadPromise;
  }
  function applyTheme() {
    document.documentElement.dataset.uiTheme = 'garden';
    stage.hidden = false;
    void ensureAvatar();
    syncState(true);
  }
  function stateSnapshot() {
    const allowed = window.SJAccess?.canUse?.() === true;
    const run = typeof assistantRun === 'undefined' ? null : assistantRun;
    const submitting = typeof assistantSubmitting !== 'undefined' && assistantSubmitting;
    const key = run?.id || '',
      running = ['queued', 'running'].includes(run?.status);
    if (key !== lastRunKey) {
      lastRunKey = key;
      wasRunning = running;
      successUntil = 0;
      unread = false;
    }
    if (wasRunning && !running && run?.status === 'complete') {
      successUntil = Date.now() + 8000;
      if (!expanded()) unread = true;
    }
    wasRunning = running;
    let phase = 'idle';
    if (!allowed) phase = 'locked';
    else if (submitting) phase = 'thinking';
    else if (running) phase = 'working';
    else if (
      ['failed', 'interrupted'].includes(run?.status) ||
      byId('assistant-status')?.classList.contains('status-error')
    )
      phase = 'error';
    else if (['awaiting_confirmation', 'awaiting_approval'].includes(run?.status))
      phase = 'waiting';
    else if (successUntil > Date.now()) phase = 'success';
    return {
      phase,
      unread,
      progress: null,
      motionEnabled: motion,
      voiceQuota,
      audioLevel: voicePhase === 'speaking' ? voiceLevel : 0,
      voicePhase
    };
  }
  function syncState(force = false) {
    if (disposed) return;
    const next = stateSnapshot(),
      signature = JSON.stringify(next);
    if (!force && signature === lastSignature) return;
    lastSignature = signature;
    stage.dataset.phase = next.phase;
    byId('companion-main-status').textContent = phaseLabels[next.phase];
    avatar?.setState?.(next.phase);
    avatar?.setMotionEnabled?.(motion);
    avatar?.setAudioLevel?.(next.audioLevel);
    if (window.studio?.companionPublishState)
      void window.studio.companionPublishState(next).catch(() => {});
  }
  async function showPet() {
    if (!enabled()) return;
    if (!window.studio?.companionShow) {
      note('桌宠窗口在桌面客户端中可用。');
      return;
    }
    syncState(true);
    try {
      const result = await window.studio.companionShow();
      if (enabled() && !expanded() && result?.visible)
        note('已收起为桌宠；点击桌宠可返回同一对话。');
    } catch {
      note('桌宠窗口未打开，请展开助手后重试。');
    }
  }
  byId('companion-detach').onclick = () => {
    if (typeof setAssistantExpanded === 'function') setAssistantExpanded(false);
  };
  function updateMotion() {
    const button = byId('companion-motion');
    button.textContent = motion ? '暂停动画' : '开启动画';
    button.title = motion ? '当前动画开启，点击暂停' : '当前动画已暂停，点击开启';
    button.setAttribute('aria-pressed', String(motion));
    avatar?.setMotionEnabled?.(motion);
    syncState(true);
  }
  byId('companion-motion').onclick = () => {
    motion = !motion;
    write(motionKey, motion ? 'on' : 'off');
    updateMotion();
  };
  const onVisibility = (event) => {
    const open = event.detail?.expanded === true;
    syncPortraitVisibility(open);
    if (open) {
      note('');
      unread = false;
      void window.studio?.companionHide?.().catch(() => {});
      syncState(true);
    } else if (enabled()) void showPet();
  };
  window.addEventListener('sj-assistant-visibility', onVisibility);
  const unsubscribe = window.studio?.onCompanionRestore?.((intent) => {
    unread = false;
    if (typeof focusAssistant === 'function') focusAssistant();
    if (intent?.mode === 'voice') void window.SJVoice?.startCall?.();
    syncState(true);
  });
  window.addEventListener('sj-access-changed', () => {
    if (quotaOwner !== window.SJAccess?.accountId?.() || window.SJAccess?.canUse?.() !== true) {
      voiceQuota = null;
      quotaOwner = null;
    }
    syncState(true);
  });
  window.addEventListener('sj-companion-quota', (event) => {
    voiceQuota = event.detail || null;
    quotaOwner = voiceQuota ? window.SJAccess?.accountId?.() : null;
    syncState(true);
  });
  document.addEventListener('visibilitychange', () => syncPortraitVisibility());
  window.addEventListener('resize', () => {
    avatar?.resize?.();
    syncPortraitVisibility();
  });
  const timer = setInterval(syncState, 700);
  window.addEventListener(
    'pagehide',
    () => {
      disposed = true;
      clearTimeout(voiceSettleTimer);
      window.removeEventListener('sj-text-input-activity', onInputActivity);
      clearInterval(timer);
      unsubscribe?.();
      avatar?.dispose?.();
    },
    { once: true }
  );
  window.addEventListener('sj-companion-audio', (event) => {
    voicePhase = ['speaking', 'recording'].includes(event.detail?.phase)
      ? event.detail.phase
      : 'idle';
    voiceLevel =
      voicePhase === 'speaking' ? Math.max(0, Math.min(1, Number(event.detail?.level) || 0)) : 0;
    syncInputPause();
    avatar?.setAudioLevel?.(voiceLevel);
    const now = performance.now();
    if (now - lastVoicePublish >= 40 || voicePhase === 'idle') {
      lastVoicePublish = now;
      syncState(true);
    }
  });
  applyTheme();
  updateMotion();
  // Only rendering preferences live here; business commands and credentials stay in the existing Agent.
  window.SJCompanion = {
    show: showPet,
    setTheme: applyTheme,
    syncPortraitVisibility,
    getState: stateSnapshot
  };
})();
