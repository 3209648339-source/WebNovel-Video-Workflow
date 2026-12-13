/* 墨鲤 HARNESS · 小鱼助手多态独立窗体（贴左/贴右/自由浮窗/收起大肥鱼 + 内置 Agent 团队 + 思考·高·团队协作浮层 + 上下文圆环 + 官定跃鲤发送键） */
(function () {
  'use strict';

  const rail = document.getElementById('assistant-rail');
  if (!rail) return;

  const DOCK_KEY = 'reignix.moli.harness.dock';
  const TEAM_KEY = 'reignix.moli.harness.subagentTeam';
  const IS_DETACHED_FLOAT =
    new URLSearchParams(window.location.search).get('moliWindow') === 'harness-float';
  const HAS_NATIVE_FLOAT =
    !IS_DETACHED_FLOAT && typeof window.studio?.harnessFloatOpen === 'function';
  let dockMode = IS_DETACHED_FLOAT ? 'float' : 'right';
  let subagentTeam = true;
  let detachedOpen = false;
  let pinned = false;
  if (!IS_DETACHED_FLOAT) {
    try {
      const savedDock = (window.SJLocalStorage || localStorage).getItem(DOCK_KEY);
      if (['left', 'right', 'float'].includes(savedDock)) dockMode = savedDock;
      const savedTeam = (window.SJLocalStorage || localStorage).getItem(TEAM_KEY);
      if (savedTeam === 'false') subagentTeam = false;
    } catch {}
  } else {
    try {
      const savedTeam = (window.SJLocalStorage || localStorage).getItem(TEAM_KEY);
      if (savedTeam === 'false') subagentTeam = false;
    } catch {}
    document.title = '墨鲤 · 小鱼助手';
    document.body.classList.add('moli-harness-detached-window', 'assistant-mobile-open');
    document.body.classList.remove('assistant-collapsed');
  }

  function collectSyncPayload(extraPrompt) {
    const input = document.getElementById('assistant-input');
    return {
      sessionId: typeof assistantSessionId === 'string' ? assistantSessionId : '',
      projectId: typeof assistantProject === 'string' ? assistantProject : '',
      draft: input ? input.value : '',
      prompt: typeof extraPrompt === 'string' ? extraPrompt : ''
    };
  }

  function openSettings(tab) {
    if (IS_DETACHED_FLOAT) {
      void window.studio?.harnessFloatAction?.({ type: tab === 'mcp' ? 'ext-agent' : 'model-roles' });
    } else {
      window.openMoliSettingsTab?.('agent', tab);
    }
  }

  function syncTopAgentPill(active) {
    const topAgent = document.getElementById('moli-topbar-agent');
    if (topAgent) topAgent.classList.toggle('active', Boolean(active));
  }

  function syncPinButton() {
    const pinBtn = rail.querySelector('#moli-harness-pin');
    if (!pinBtn) return;
    pinBtn.classList.toggle('active', pinned);
    pinBtn.setAttribute('aria-pressed', String(pinned));
    pinBtn.title = pinned ? '取消窗口置顶' : '窗口置顶（方便边创作边对话）';
  }

  function applyIncomingSync(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.theme === 'dark' || payload.theme === 'light') {
      window.MoliTheme?.setMode?.(payload.theme, { persist: false, syncWindow: false });
    }
    if (typeof payload.pinned === 'boolean') {
      pinned = payload.pinned;
      syncPinButton();
    }
    const input = document.getElementById('assistant-input');
    if (input) {
      if (typeof payload.prompt === 'string' && payload.prompt.trim()) {
        if (!input.value.trim()) input.value = payload.prompt;
        input.focus();
      } else if (typeof payload.draft === 'string' && payload.draft && !input.value.trim()) {
        input.value = payload.draft;
      }
    }
    if (typeof payload.projectId === 'string' && payload.projectId && typeof assistantProject !== 'undefined') {
      try {
        assistantProject = payload.projectId;
      } catch {}
    }
    if (typeof payload.sessionId === 'string' && payload.sessionId && typeof assistantSessionId !== 'undefined') {
      try {
        assistantSessionId = payload.sessionId;
      } catch {}
    }
    if (typeof refreshAssistant === 'function') {
      try {
        void refreshAssistant();
      } catch {}
    }
  }

  const EFFORT_LABELS = {
    chat: '低',
    low: '中',
    high: '高',
    max: '最高'
  };

  function getEffort() {
    const raw = window.SJAssistantSession?.reasoningLevel?.();
    if (raw && EFFORT_LABELS[raw]) return raw;
    return 'high';
  }

  function setEffort(level) {
    if (!EFFORT_LABELS[level]) return;
    try {
      window.SJAssistantSession?.setReasoningLevel?.(level);
    } catch {}
    syncBrainChip();
  }

  function openDetachedNativeWindow(extraPrompt) {
    if (!HAS_NATIVE_FLOAT) return false;
    const payload = collectSyncPayload(extraPrompt);
    detachedOpen = true;
    document.body.classList.add('moli-harness-detached-open');
    document.body.classList.remove('moli-harness-float', 'moli-harness-dock-left');
    if (typeof setAssistantExpanded === 'function') setAssistantExpanded(false);
    else document.body.classList.add('assistant-collapsed');
    syncTopAgentPill(true);
    try {
      void window.studio.harnessFloatOpen(payload).then((res) => {
        if (res && res.open === false) {
          detachedOpen = false;
          document.body.classList.remove('moli-harness-detached-open');
          syncTopAgentPill(false);
        }
      });
    } catch {}
    return true;
  }

  function applyDockMode(next, persist = true) {
    const target = ['left', 'right', 'float'].includes(next) ? next : 'right';
    if (IS_DETACHED_FLOAT) {
      if (target === 'left' || target === 'right') {
        try {
          void window.studio?.harnessFloatAction?.({
            type: 'dock',
            mode: target,
            ...collectSyncPayload()
          });
        } catch {}
      }
      return;
    }

    dockMode = target;
    if (persist) {
      try {
        (window.SJLocalStorage || localStorage).setItem(DOCK_KEY, dockMode);
      } catch {}
    }

    if (dockMode === 'float' && HAS_NATIVE_FLOAT) {
      document.body.classList.remove('moli-harness-dock-left', 'moli-harness-float');
      rail.style.left = '';
      rail.style.top = '';
      rail.style.right = '';
      for (const btn of rail.querySelectorAll('[data-harness-dock]')) {
        btn.classList.toggle('active', btn.dataset.harnessDock === dockMode);
      }
      if (persist || !document.body.classList.contains('assistant-collapsed')) {
        openDetachedNativeWindow();
      }
      return;
    }

    if (detachedOpen && HAS_NATIVE_FLOAT) {
      detachedOpen = false;
      document.body.classList.remove('moli-harness-detached-open');
      try {
        void window.studio?.harnessFloatClose?.();
      } catch {}
    }

    document.body.classList.toggle('moli-harness-dock-left', dockMode === 'left');
    document.body.classList.toggle('moli-harness-float', dockMode === 'float');
    if (dockMode !== 'float') {
      rail.style.left = '';
      rail.style.top = '';
      rail.style.right = '';
    }
    for (const btn of rail.querySelectorAll('[data-harness-dock]')) {
      btn.classList.toggle('active', btn.dataset.harnessDock === dockMode);
    }
  }

  /* 1. 顶部多态独立窗体控制条（含 ● 内置 Agent 团队 + 真独立跨屏浮窗控制） */
  function mountHarnessBar() {
    if (rail.querySelector('.moli-harness-bar')) return;
    const bar = document.createElement('div');
    bar.className = 'moli-harness-bar';
    if (IS_DETACHED_FLOAT) {
      bar.innerHTML = `
        <div class="moli-harness-brand" title="按住此处自由拖出软件或拖到副屏">
          <span class="moli-mascot-badge" style="width:22px;height:22px"><img src="assets/icon.png" alt="墨鲤" /></span>
          <span>小鱼助手</span>
          
        </div>
        <div class="moli-harness-controls">
          <button type="button" class="moli-h-btn" data-harness-dock="left" title="贴回软件最左侧" data-access-view>贴左</button>
          <button type="button" class="moli-h-btn" data-harness-dock="right" title="贴回软件最右侧" data-access-view>贴右</button>
          <button type="button" class="moli-h-btn" id="moli-harness-pin" aria-pressed="false" title="窗口置顶（方便边创作边对话）" data-access-view>置顶</button>
          <button type="button" class="moli-h-btn" id="moli-harness-to-pet" title="收起为原版大肥鱼桌宠" data-access-view>大肥鱼</button>
          <button type="button" class="moli-ext-agent-btn" id="moli-harness-team" title="查看内置 Agent 团队与模型用途" data-access-view>
            <span class="moli-ext-dot" aria-hidden="true"></span><span>内置 Agent</span>
          </button>
          <button type="button" class="moli-h-btn moli-h-close" id="moli-harness-close" aria-label="关闭独立浮窗" title="关闭独立浮窗" data-access-view>×</button>
        </div>
      `;
    } else {
      bar.innerHTML = `
        <div class="moli-harness-brand">
          <span class="moli-mascot-badge" style="width:22px;height:22px"><img src="assets/icon.png" alt="墨鲤" /></span>
          <span>小鱼助手</span>
          
        </div>
        <div class="moli-harness-controls">
          <button type="button" class="moli-h-btn" data-harness-dock="left" title="贴靠软件最外左侧" data-access-view>贴左</button>
          <button type="button" class="moli-h-btn" data-harness-dock="right" title="贴靠软件最外右侧" data-access-view>贴右</button>
          <button type="button" class="moli-h-btn" data-harness-dock="float" title="弹出独立跨屏浮窗（可拖出软件与移至副屏）" data-access-view>浮窗</button>
          <button type="button" class="moli-h-btn" id="moli-harness-to-pet" title="收起为原版大肥鱼桌宠" data-access-view>大肥鱼</button>
          <button type="button" class="moli-ext-agent-btn" id="moli-harness-team" title="查看内置 Agent 团队与模型用途" data-access-view>
            <span class="moli-ext-dot" aria-hidden="true"></span><span>内置 Agent</span>
          </button>
        </div>
      `;
    }
    rail.prepend(bar);

    for (const btn of bar.querySelectorAll('[data-harness-dock]')) {
      btn.addEventListener('click', () => applyDockMode(btn.dataset.harnessDock, true));
    }
    const pinBtn = bar.querySelector('#moli-harness-pin');
    if (pinBtn) {
      pinBtn.addEventListener('click', async () => {
        const requested = !pinned;
        pinBtn.disabled = true;
        try {
          const result = await window.studio.harnessFloatPin(requested);
          pinned = result.pinned;
          if (pinned !== requested) toast('系统尚未切换窗口置顶状态，请重试。');
        } catch {
          toast('无法更改窗口置顶状态，请重试。');
        } finally {
          syncPinButton();
          pinBtn.disabled = false;
        }
      });
    }
    const closeBtn = bar.querySelector('#moli-harness-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        try {
          void window.studio?.harnessFloatClose?.();
        } catch {}
      });
    }
    const petBtn = bar.querySelector('#moli-harness-to-pet');
    if (petBtn) {
      petBtn.addEventListener('click', () => {
        if (IS_DETACHED_FLOAT) {
          try {
            void window.studio?.harnessFloatAction?.({ type: 'pet' });
          } catch {}
          return;
        }
        if (typeof setAssistantExpanded === 'function') setAssistantExpanded(false);
        else document.body.classList.add('assistant-collapsed');
        syncTopAgentPill(false);
        try {
          void window.studio?.companionShow?.();
        } catch {}
      });
    }
    bar.querySelector('#moli-harness-team')?.addEventListener('click', () => {
      void window.SJAssistantKnowledge?.open?.('members');
    });

    /* 浏览器/测试环境回退的窗内浮窗拖拽支持（真桌面端走原生系统级跨屏拖拽） */
    if (!IS_DETACHED_FLOAT && !HAS_NATIVE_FLOAT) {
      let dragging = null;
      bar.addEventListener('pointerdown', (e) => {
        if (dockMode !== 'float' || e.target.closest('button')) return;
        const rect = rail.getBoundingClientRect();
        dragging = { ox: e.clientX - rect.left, oy: e.clientY - rect.top };
        bar.setPointerCapture?.(e.pointerId);
      });
      bar.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const left = Math.max(12, Math.min(window.innerWidth - rail.offsetWidth - 12, e.clientX - dragging.ox));
        const top = Math.max(54, Math.min(window.innerHeight - 160, e.clientY - dragging.oy));
        rail.style.setProperty('left', `${left}px`, 'important');
        rail.style.setProperty('top', `${top}px`, 'important');
        rail.style.setProperty('right', 'auto', 'important');
      });
      const endDrag = (e) => {
        if (!dragging) return;
        dragging = null;
        if (dockMode === 'float' && e && typeof e.clientX === 'number') {
          if (e.clientX <= 42) applyDockMode('left', true);
          else if (e.clientX >= window.innerWidth - 42) applyDockMode('right', true);
        }
      };
      bar.addEventListener('pointerup', endDrag);
      bar.addEventListener('pointercancel', endDrag);
    }
  }

  /* 2. 底部思考·高·团队协作浮层 + 上下文进度圆环 + 官方跃鲤发送/停止键 */
  let brainPop = null;
  let ctxPop = null;
  let brainChip = null;

  function syncBrainChip() {
    if (!brainChip) return;
    const eff = getEffort();
    const effTxt = EFFORT_LABELS[eff] || '高';
    brainChip.textContent = `思考 · ${effTxt} ⌄`;
    brainChip.setAttribute('aria-label', `思考强度${effTxt}，团队协作${subagentTeam ? '已开启' : '已关闭'}`);
    if (brainPop) {
      for (const b of brainPop.querySelectorAll('[data-moli-effort]')) {
        b.classList.toggle('active', b.dataset.moliEffort === eff);
      }
      const sw = brainPop.querySelector('#moli-subagent-team-sw');
      if (sw) {
        sw.setAttribute('aria-pressed', String(subagentTeam));
        sw.textContent = subagentTeam ? '已开启' : '已关闭';
      }
    }
  }

  function mountComposerEnhancements() {
    const composer = rail.querySelector('.assistant-composer');
    if (!composer || composer.querySelector('.moli-harness-dock-tools')) return;

    const tools = document.createElement('div');
    tools.className = 'moli-harness-dock-tools';
    tools.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px">
        <button type="button" class="moli-brain-chip" id="moli-brain-chip" title="调节思考深度与多子智能体协作" data-access-view>思考 · 高 · 团队协作 ⌄</button>
        <button type="button" class="moli-ctx-ring-btn" id="moli-ctx-ring-btn" title="查看模型上下文窗口明细（上下文用量）" aria-label="查看模型上下文窗口明细" data-access-view>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="var(--border-strong)" stroke-width="2.6"/>
            <circle id="moli-ctx-arc" cx="12" cy="12" r="8.5" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="53.4" stroke-dashoffset="53.4" transform="rotate(-90 12 12)"/>
          </svg>
        </button>
      </div>
      <div class="moli-up-popover" id="moli-brain-popover" role="dialog" aria-label="思考与协作配置">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:800">
          <span>思考推理强度</span>
          <span style="color:var(--accent);font-size:11px">默认高</span>
        </div>
        <div class="moli-effort-grid">
          <button type="button" data-moli-effort="chat" data-access-view>低</button>
          <button type="button" data-moli-effort="low" data-access-view>中</button>
          <button type="button" data-moli-effort="high" data-access-view>高</button>
          <button type="button" data-moli-effort="max" data-access-view>最高</button>
        </div>
        <div class="moli-set-card" style="padding:8px 10px">
          <div><strong style="font-size:12px">多子智能体团队协作</strong><small style="font-size:11px">默认开启，并行协同阿探/墨生/望舒/阿准</small></div>
          <button type="button" class="subtle" id="moli-subagent-team-sw" style="padding:3px 9px;font-size:11px" data-access-view>已开启</button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--text-muted)">
          <span>本轮设置</span>
          <button type="button" id="moli-goto-roles" style="border:none;background:none;color:var(--accent);font-weight:700;cursor:pointer;font-size:11px" data-access-view>模型用途 →</button>
        </div>
      </div>
      <div class="moli-up-popover" id="moli-ctx-popover" role="dialog" aria-label="模型上下文窗口信息">
        <div style="display:flex;justify-content:space-between;align-items:baseline">
          <strong style="font-size:12.5px">模型上下文窗口信息</strong>
          <span id="moli-ctx-pct" style="font-family:var(--font-mono);font-size:14px;font-weight:800;color:var(--accent)">—</span>
        </div>
        <div id="moli-ctx-detail" style="font-size:11.5px;color:var(--text-secondary);line-height:1.55"></div>
        <div style="padding:8px 10px;border-radius:10px;background:var(--accent-soft);font-size:11px;color:var(--text-secondary);line-height:1.5">
          <strong style="color:var(--accent);display:block;margin-bottom:2px">上下文整理</strong>
          按模型窗口估算，历史用量以本轮执行记录为准。
        </div>
      </div>
    `;
    const actionsRow = composer.querySelector(':scope > .actions');
    if (actionsRow) {
      const more = document.createElement('details');
      more.className = 'fish-composer-more';
      more.innerHTML = '<summary title="更多输入工具" aria-label="更多输入工具">⋯</summary><div class="fish-extra-actions"></div>';
      actionsRow.prepend(more);
      actionsRow.insertBefore(tools, document.getElementById('assistant-cancel'));
      const overflow = more.querySelector('.fish-extra-actions');
      const collect = () => {
        for (const node of composer.querySelectorAll('#rx-ast-craft-bar, [data-assistant-enter-send]')) {
          if (!more.contains(node)) overflow.append(node);
        }
        const voice = composer.querySelector('.companion-voice-toolbar');
        if (voice && voice.parentElement !== actionsRow) actionsRow.insertBefore(voice, tools);
        const motion = document.getElementById('companion-motion');
        if (motion && !more.contains(motion)) overflow.append(motion);
      };
      collect();
      const observer = new MutationObserver(collect);
      observer.observe(composer, { childList: true });
      observer.observe(actionsRow, { childList: true });
      more.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { more.open = false; more.querySelector('summary').focus(); }
      });
      document.addEventListener('click', (event) => {
        if (more.open && !more.contains(event.target)) more.open = false;
      });
    } else composer.appendChild(tools);

    brainChip = tools.querySelector('#moli-brain-chip');
    brainPop = tools.querySelector('#moli-brain-popover');
    ctxPop = tools.querySelector('#moli-ctx-popover');
    const ctxBtn = tools.querySelector('#moli-ctx-ring-btn');

    brainChip.addEventListener('click', (e) => {
      e.stopPropagation();
      ctxPop.classList.remove('open');
      brainPop.classList.toggle('open');
      syncBrainChip();
    });
    ctxBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      brainPop.classList.remove('open');
      const usage = typeof assistantRun === 'object' ? assistantRun?.contextUsage : null;
      const known = Number.isFinite(usage?.estimatedInputAfter) && usage?.windowTokens > 0;
      const pct = known ? Math.round(100 * usage.estimatedInputAfter / usage.windowTokens) : null;
      ctxPop.querySelector('#moli-ctx-pct').textContent = known ? pct + '%' : '—';
      tools.querySelector('#moli-ctx-arc').setAttribute('stroke-dashoffset',
        String(known ? 53.4 * (1 - Math.min(pct, 100) / 100) : 53.4));
      ctxPop.querySelector('#moli-ctx-detail').textContent = known
        ? '本轮预计输入 ' + usage.estimatedInputAfter.toLocaleString() + ' / ' + usage.windowTokens.toLocaleString() + ' token'
        : '本轮暂无模型上下文用量记录。';
      ctxPop.classList.toggle('open');
    });
    for (const b of brainPop.querySelectorAll('[data-moli-effort]')) {
      b.addEventListener('click', () => setEffort(b.dataset.moliEffort));
    }
    brainPop.querySelector('#moli-subagent-team-sw').addEventListener('click', () => {
      subagentTeam = !subagentTeam;
      window.SJTeam?.render?.();
      try {
        (window.SJLocalStorage || localStorage).setItem(TEAM_KEY, String(subagentTeam));
      } catch {}
      syncBrainChip();
    });
    brainPop.querySelector('#moli-goto-roles').addEventListener('click', () => {
      brainPop.classList.remove('open');
      openSettings('roles');
    });

    document.addEventListener('click', (e) => {
      if (!tools.contains(e.target)) {
        brainPop.classList.remove('open');
        ctxPop.classList.remove('open');
      }
    });

    const sendBtn = document.getElementById('assistant-send');
    const sendIcons = window.MoliIcons?.SEND_ICONS;
    if (sendBtn && sendIcons) {
      sendBtn.classList.add('moli-koi-send-btn');
      sendBtn.innerHTML = sendIcons.idle;
      sendBtn.setAttribute('aria-label', '发送给小鱼助手');
      sendBtn.title = '发送给小鱼助手';
    }
    syncBrainChip();
  }

  mountHarnessBar();
  mountComposerEnhancements();
  if (!IS_DETACHED_FLOAT) {
    applyDockMode(dockMode, false);
  } else {
    document.body.classList.remove('assistant-collapsed');
    document.body.classList.add('assistant-mobile-open');
    window.addEventListener('load', () => {
      if (typeof setAssistantExpanded === 'function') setAssistantExpanded(true);
      if (typeof refreshAssistant === 'function') {
        try {
          void refreshAssistant();
        } catch {}
      }
    });
  }

  if (typeof window.studio?.onHarnessFloatEvent === 'function') {
    window.studio.onHarnessFloatEvent((evt) => {
      if (!evt || typeof evt !== 'object') return;
      if (evt.type === 'theme' && (evt.mode === 'dark' || evt.mode === 'light')) {
        window.MoliTheme?.setMode?.(evt.mode, { persist: false, syncWindow: false });
        return;
      }
      if (IS_DETACHED_FLOAT) {
        if (evt.type === 'sync') applyIncomingSync(evt);
        return;
      }
      if (evt.type === 'closed') {
        detachedOpen = false;
        document.body.classList.remove('moli-harness-detached-open');
        syncTopAgentPill(!document.body.classList.contains('assistant-collapsed'));
      } else if (evt.type === 'dock') {
        detachedOpen = false;
        document.body.classList.remove('moli-harness-detached-open');
        applyDockMode(evt.mode === 'left' ? 'left' : 'right', true);
        if (typeof setAssistantExpanded === 'function') setAssistantExpanded(true);
        else document.body.classList.remove('assistant-collapsed');
        syncTopAgentPill(true);
        applyIncomingSync(evt);
      } else if (evt.type === 'model-roles' || evt.type === 'ext-agent') {
        if (typeof window.openMoliSettingsTab === 'function') {
          window.openMoliSettingsTab('agent', evt.type === 'model-roles' ? 'roles' : 'mcp');
        } else if (typeof navigate === 'function') {
          void navigate('integrations');
        }
      }
    });
  }

  window.MoliHarness = {
    setMode: (mode, persist = true) => applyDockMode(mode, persist),
    getMode: () => dockMode,
    isDetachedWindow: () => IS_DETACHED_FLOAT,
    isDetachedOpen: () => detachedOpen,
    focusDetached: (prompt) => openDetachedNativeWindow(prompt),
    toggleFromTopbar: () => {
      if (!HAS_NATIVE_FLOAT) return false;
      if (detachedOpen) {
        detachedOpen = false;
        document.body.classList.remove('moli-harness-detached-open');
        syncTopAgentPill(false);
        try {
          void window.studio.harnessFloatClose();
        } catch {}
        return true;
      }
      if (dockMode === 'float' && document.body.classList.contains('assistant-collapsed')) {
        return openDetachedNativeWindow();
      }
      return false;
    },
    openSettings,
    teamEnabled: () => subagentTeam,
    sync: syncBrainChip
  };

  /* 默认思考深度对齐契约「高」（仅在尚未由用户显式改过时生效） */
  try {
    const cur = window.SJAssistantSession?.reasoningLevel?.();
    const saved = (window.SJLocalStorage || localStorage).getItem('reignix.assistant.reasoning');
    if (!saved && (!cur || cur === 'chat')) {
      window.SJAssistantSession?.setReasoningLevel?.('high');
      syncBrainChip();
    }
  } catch {}
})();
