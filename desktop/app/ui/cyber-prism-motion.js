/* 墨鲤（REIGNIX）· 星海流霞全站壳层控制器（裸线性 23 图标 + 昼夜极光同步 + 原生标题栏联动 + Ctrl+K 面板） */
(function () {
  'use strict';

  const desktop = document.querySelector('.reignix-desktop');
  if (!desktop) return;

  const iconRegistry = window.MoliIcons || window.__reignixCyberIcons;
  if (!iconRegistry) return;

  /* 23 项 100% 不重样裸线性图标与语义色板映射 */
  const ROUTE_META = Object.freeze({
    home: ['home', 'var(--accent)', 19],
    'novel-rankings': ['novelRank', 'var(--dom-intel)', 15],
    'hot-rankings': ['hot', 'var(--dom-intel)', 15],
    'novel-start': ['topic', 'var(--dom-text)', 15],
    'long-start': ['bookOpen', 'var(--dom-text)', 13.5],
    dissections: ['searchBook', 'var(--dom-text)', 13.5],
    assets: ['archive', 'var(--dom-text)', 13.5],
    'short-start': ['feather', 'var(--dom-text)', 15],
    'interactive-story': ['storyBranch', 'var(--dom-interactive)', 15],
    'script-start': ['dialoguePage', 'var(--dom-settings)', 13.5],
    'interactive-script': ['choiceScript', 'var(--dom-interactive)', 13.5],
    'video-start': ['aiFilm', 'var(--dom-video)', 15],
    'comic-start': ['dramaPhone', 'var(--dom-video)', 15],
    'interactive-production': ['interactivePlay', 'var(--dom-interactive)', 15],
    'video-edit-start': ['timelineEdit', 'var(--dom-edit)', 15],
    'interactive-edit': ['branchTimeline', 'var(--dom-interactive)', 15],
    projects: ['folder', 'var(--accent)', 19],
    settings: ['settings', 'var(--dom-settings)', 16],
    integrations: ['bot', 'var(--accent)', 16],
    membership: ['user', 'var(--dom-intel)', 16]
  });

  const GROUP_META = Object.freeze({
    intel: ['intelRadar', 'var(--dom-intel)', 19],
    text: ['penNib', 'var(--dom-text)', 19],
    long: ['bookStack', 'var(--dom-text)', 15],
    scripts: ['scriptScroll', 'var(--dom-settings)', 15],
    production: ['clapper', 'var(--dom-video)', 19],
    editing: ['scissors', 'var(--dom-edit)', 19]
  });

  /* ---------- 1. 左侧 23 枚 100% 不重样无框裸线性矢量图标 ---------- */
  function upgradeSidebarIcons() {
    const nav = document.getElementById('nav');
    if (nav) {
      for (const btn of nav.querySelectorAll('button[data-route]')) {
        const iconEl = btn.querySelector('.nav-icon');
        const meta = ROUTE_META[btn.dataset.route];
        if (!iconEl || !meta) continue;
        if (iconEl.dataset.moliIcon === meta[0]) continue;
        iconEl.dataset.moliIcon = meta[0];
        iconEl.className = 'nav-icon moli-bare-ico';
        iconEl.style.color = meta[1];
        iconEl.replaceChildren(iconRegistry.createIconSvg(meta[0], meta[2]));
      }
      for (const grp of nav.querySelectorAll('[data-nav-group]')) {
        const iconEl = grp.firstElementChild?.querySelector('.nav-icon');
        const meta = GROUP_META[grp.dataset.navGroup];
        if (!iconEl || !meta) continue;
        if (iconEl.dataset.moliIcon === meta[0]) continue;
        iconEl.dataset.moliIcon = meta[0];
        iconEl.className = 'nav-icon moli-bare-ico';
        iconEl.style.color = meta[1];
        iconEl.replaceChildren(iconRegistry.createIconSvg(meta[0], meta[2]));
      }
    }

    const gearBtn = document.getElementById('sidebar-settings-btn');
    if (gearBtn && !gearBtn.dataset.moliIcon) {
      gearBtn.dataset.moliIcon = 'settings';
      gearBtn.replaceChildren(iconRegistry.createIconSvg('settings', 17));
    }
  }

  let navObserver = null;
  const navRoot = document.getElementById('nav');
  if (navRoot) {
    navObserver = new MutationObserver(() => queueMicrotask(upgradeSidebarIcons));
    navObserver.observe(navRoot, { childList: true, subtree: true });
  }
  upgradeSidebarIcons();

  /* ---------- 2. 墨鲤星海流霞 白昼 / 暗夜双模一键切换（联动原生标题栏） ---------- */
  const THEME_KEY = 'reignix.moli.theme';
  let currentTheme = 'light';
  try {
    const saved = (window.SJLocalStorage || localStorage).getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') currentTheme = saved;
  } catch {}

  function syncThemeButton() {
    const btn = document.getElementById('moli-theme-toggle');
    if (!btn) return;
    const isLight = currentTheme === 'light';
    btn.innerHTML = isLight ? iconRegistry.THEME_ICONS.moon : iconRegistry.THEME_ICONS.sun;
    const label = isLight ? '切换到暗夜星海模式' : '切换到晴空浅色模式';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(!isLight));
  }

  function applyMoliTheme(mode, persist = false, syncWindow = true) {
    currentTheme = mode === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.moliTheme = currentTheme;
    document.body.dataset.palette = 'aurora';
    document.body.dataset.mode = currentTheme;
    if (persist) {
      try {
        (window.SJLocalStorage || localStorage).setItem(THEME_KEY, currentTheme);
      } catch {}
    }
    syncThemeButton();
    if (syncWindow) {
      try {
        window.studio?.setWindowTheme?.(currentTheme);
      } catch {}
    }
    window.dispatchEvent(new CustomEvent('moli-theme-change', { detail: { mode: currentTheme } }));
  }

  applyMoliTheme(currentTheme, false);

  const themeBtn = document.getElementById('moli-theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      applyMoliTheme(currentTheme === 'light' ? 'dark' : 'light', true);
    });
  }

  /* 暴露统一主题 API 供设置页与助手面板调用 */
  window.MoliTheme = Object.freeze({
    getMode: () => currentTheme,
    setMode: (mode, opts) =>
      applyMoliTheme(mode, opts?.persist !== false, opts?.syncWindow !== false),
    toggle: () => applyMoliTheme(currentTheme === 'light' ? 'dark' : 'light', true)
  });

  /* ---------- 3. 顶栏「小鱼助手」胶囊按钮与助手窗体实时联动 ---------- */
  const topAgentBtn = document.getElementById('moli-topbar-agent');
  if (topAgentBtn) {
    topAgentBtn.addEventListener('click', () => {
      if (window.MoliHarness?.toggleFromTopbar?.()) return;
      const legacyToggle = document.getElementById('assistant-toggle');
      if (legacyToggle) {
        legacyToggle.click();
      } else {
        document.body.classList.toggle('assistant-collapsed');
      }
      topAgentBtn.classList.toggle('active', !document.body.classList.contains('assistant-collapsed'));
    });
  }

  /* ---------- 4. Ctrl+K 全站快捷直达面板 ---------- */
  let cmdDialog = null;

  function ensureCmdPalette() {
    if (cmdDialog) return cmdDialog;
    cmdDialog = document.createElement('dialog');
    cmdDialog.id = 'cyber-cmd-dialog';
    cmdDialog.setAttribute('aria-label', '墨鲤快捷跳转面板');

    const head = document.createElement('div');
    head.className = 'cyber-cmd-head';
    head.appendChild(iconRegistry.createIconSvg('search', 16));

    const input = document.createElement('input');
    input.id = 'cyber-cmd-input';
    input.type = 'search';
    input.placeholder = '输入模块名快速直达（如：辅助选题、小说榜单、中短篇、下沉剧、设置）…';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('data-access-view', '');
    head.appendChild(input);

    const closeBtn = document.createElement('button');
    closeBtn.id = 'cyber-cmd-close';
    closeBtn.type = 'button';
    closeBtn.className = 'subtle';
    closeBtn.setAttribute('data-access-view', '');
    closeBtn.textContent = 'Esc';
    head.appendChild(closeBtn);

    const list = document.createElement('div');
    list.id = 'cyber-cmd-list';
    list.className = 'cyber-cmd-list';

    cmdDialog.append(head, list);
    document.body.appendChild(cmdDialog);

    const collectItems = () => {
      const seen = new Set();
      const items = [];
      for (const btn of document.querySelectorAll('.sidebar button[data-route]')) {
        const route = btn.dataset.route;
        if (!route || seen.has(route) || btn.hidden) continue;
        seen.add(route);
        const title = (btn.textContent || btn.title || '').replace(/\s+/g, ' ').trim();
        const meta = ROUTE_META[route] || ['sparkles', 'var(--accent)', 16];
        items.push({ route, title, icon: meta[0], color: meta[1], btn });
      }
      return items;
    };

    const renderList = (query) => {
      const q = (query || '').trim().toLowerCase();
      const matched = collectItems().filter(
        (item) => !q || item.title.toLowerCase().includes(q) || item.route.includes(q)
      );
      list.replaceChildren();
      for (const item of matched) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cyber-cmd-item';
        button.dataset.cmdRoute = item.route;
        button.setAttribute('data-access-view', '');

        const ico = document.createElement('span');
        ico.className = 'moli-bare-ico';
        ico.style.color = item.color;
        ico.setAttribute('aria-hidden', 'true');
        ico.replaceChildren(iconRegistry.createIconSvg(item.icon, 16));

        const titleSpan = document.createElement('span');
        titleSpan.textContent = item.title;

        const routeSpan = document.createElement('span');
        routeSpan.className = 'cyber-cmd-route';
        routeSpan.textContent = item.route;

        button.append(ico, titleSpan, routeSpan);
        button.addEventListener('click', () => {
          cmdDialog.close();
          item.btn.click();
        });
        list.appendChild(button);
      }
    };

    input.addEventListener('input', () => renderList(input.value));
    closeBtn.addEventListener('click', () => cmdDialog.close());
    cmdDialog.addEventListener('click', (e) => {
      if (e.target === cmdDialog) cmdDialog.close();
    });
    cmdDialog._renderList = renderList;
    cmdDialog._input = input;
    return cmdDialog;
  }

  function onKeyDown(e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      const otherOpen = document.querySelector('dialog[open]:not(#cyber-cmd-dialog)');
      if (otherOpen) return;
      e.preventDefault();
      const dlg = ensureCmdPalette();
      if (dlg.open) {
        dlg.close();
      } else {
        dlg._input.value = '';
        dlg._renderList('');
        dlg.showModal();
        dlg._input.focus();
      }
    }
  }
  document.addEventListener('keydown', onKeyDown);

  window.addEventListener(
    'pagehide',
    () => {
      navObserver?.disconnect();
      document.removeEventListener('keydown', onKeyDown);
    },
    { once: true }
  );
})();
