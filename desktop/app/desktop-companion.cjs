'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const desktopSecurity = require('./desktop-security.cjs');

const PHASES = new Set(['idle', 'thinking', 'working', 'waiting', 'success', 'error', 'locked']);
const EMPTY_STATE = Object.freeze({
  phase: 'idle',
  unread: false,
  progress: null,
  motionEnabled: true,
  audioLevel: 0,
  voicePhase: 'idle'
});
// 桌宠显示框基准：size=1 为 337.8×190 dip，顶部紧凑区留白 72px，面板模式增高 168px 贴合头顶。
const PET_FRAME = Object.freeze({ width: 337.8, height: 190 });
const PET_MODES = new Set(['pet', 'panel']);
const PET_COMPACT_EXTRA = Object.freeze({ width: 24, height: 72 });
const PET_PANEL_EXTRA = Object.freeze({ height: 168 });
const PET_DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  motionEnabled: true,
  autoWalk: true,
  typingAnimation: true,
  clickSound: Object.freeze({ enabled: true, volume: 0.6, customFile: null }),
  chatter: Object.freeze({ enabled: true, lines: [], intervalMinutes: 5 }),
  size: 1,
  behaviorLevel: 'standard'
});
function petSettingsOf(petPreferences) {
  try {
    const value = petPreferences && petPreferences.toRenderer();
    if (value && typeof value === 'object') return value;
  } catch {}
  return { ...PET_DEFAULT_SETTINGS };
}
function petContentSize(settings, mode) {
  const factor = Math.min(2, Math.max(0.5, Number(settings && settings.size) || 1));
  return {
    width: Math.ceil(PET_FRAME.width * factor) + PET_COMPACT_EXTRA.width,
    height:
      Math.ceil(PET_FRAME.height * factor) +
      PET_COMPACT_EXTRA.height +
      (mode === 'panel' ? PET_PANEL_EXTRA.height : 0)
  };
}
function sanitizeState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Object.assign(new Error('桌面伙伴状态无效'), { code: 'INVALID_COMPANION_STATE' });
  const q = value.voiceQuota;
  const voiceQuota =
    q &&
    Number.isInteger(q.dailyLimit) &&
    q.dailyLimit > 0 &&
    q.dailyLimit <= 100000 &&
    Number.isInteger(q.remainingCharacters) &&
    q.remainingCharacters >= 0 &&
    q.remainingCharacters <= q.dailyLimit &&
    typeof q.resetsAt === 'string' &&
    Number.isFinite(Date.parse(q.resetsAt))
      ? {
          dailyLimit: q.dailyLimit,
          remainingCharacters: q.remainingCharacters,
          resetsAt: new Date(q.resetsAt).toISOString()
        }
      : null;
  return {
    ...(voiceQuota ? { voiceQuota } : {}),
    phase: PHASES.has(value.phase) ? value.phase : 'idle',
    unread: value.unread === true,
    progress:
      typeof value.progress === 'number' && Number.isFinite(value.progress)
        ? Math.max(0, Math.min(100, value.progress))
        : null,
    motionEnabled: value.motionEnabled !== false,
    audioLevel:
      typeof value.audioLevel === 'number' && Number.isFinite(value.audioLevel)
        ? Math.min(1, Math.max(0, value.audioLevel))
        : 0,
    voicePhase: ['recording', 'speaking'].includes(value.voicePhase) ? value.voicePhase : 'idle'
  };
}
function trustedCompanionEntry(value, baseUrl) {
  try {
    const base = new URL(baseUrl),
      url = new URL(value);
    return (
      base.protocol === 'http:' &&
      base.hostname === '127.0.0.1' &&
      !!base.port &&
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      url.pathname === '/companion.html' &&
      !url.search
    );
  } catch {
    return false;
  }
}
function validCompanionSender(event, win, baseUrl) {
  try {
    return (
      !!win &&
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.origin === new URL(baseUrl).origin &&
      trustedCompanionEntry(event.senderFrame.url, baseUrl) &&
      trustedCompanionEntry(win.webContents.getURL(), baseUrl)
    );
  } catch {
    return false;
  }
}
function allowedResource(details, baseUrl) {
  try {
    const url = new URL(details.url),
      origin = new URL(baseUrl).origin;
    if (details.method !== 'GET' || url.origin !== origin) return false;
    if (url.protocol === 'blob:') return url.href.startsWith('blob:' + origin + '/');
    if (url.pathname.startsWith('/pet-assets/') && /\.(webp|png|json|mp3)$/.test(url.pathname)) {
      let decoded = url.pathname;
      try {
        decoded = decodeURIComponent(url.pathname);
      } catch {
        return false;
      }
      return !decoded.includes('..') && !decoded.includes('\\') && !url.search;
    }
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      [
        '/companion.html',
        '/companion-ui.js',
        '/companion-ui.css',
        '/pet-engine.js',
        '/pet-behavior.js',
        '/pet-audio.js',
        '/pet-stage-fx.js',
        '/kaiti-typography.css',
        '/reignix-brand.css',
        '/companion-avatar.js',
        '/companion-assets/dafeiyu-expressions.png'
      ].includes(url.pathname)
    );
  } catch {
    return false;
  }
}
function clampBounds(bounds, workArea) {
  return {
    ...bounds,
    x: Math.round(
      Math.max(
        workArea.x,
        Math.min(bounds.x, workArea.x + Math.max(0, workArea.width - bounds.width))
      )
    ),
    y: Math.round(
      Math.max(
        workArea.y,
        Math.min(bounds.y, workArea.y + Math.max(0, workArea.height - bounds.height))
      )
    )
  };
}

// This window has no Host, authentication token, business API or shared browser
// storage. Its only inputs are a small status projection and window controls.
function createDesktopCompanion({
  BrowserWindow,
  ipcMain,
  session,
  screen,
  Tray,
  Menu,
  app,
  getMainWindow,
  ensureApplicationTray,
  baseUrl,
  preloadPath = path.join(__dirname, 'companion-preload.cjs'),
  iconPath = path.join(__dirname, 'ui/assets/icon.ico'),
  petPreferences = null,
  onOpenPetSettings = null,
  onError = () => {}
}) {
  let win = null,
    tray = null,
    loading = null,
    isolatedSession = null,
    disposed = false,
    desiredVisible = false,
    enabled = false,
    lastPosition = petPreferences?.get?.()?.position || null;
  let petMode = 'pet';
  let petSettings = petSettingsOf(petPreferences);
  let contentSize = petContentSize(petSettings, petMode);
  let quiet = false;
  let status = { ...EMPTY_STATE },
    updatedAt = 0;
  const channels = [],
    listeners = [];
  const listen = (target, event, fn) => {
    target.on(event, fn);
    listeners.push(() => target.removeListener(event, fn));
  };
  const snapshot = () => {
    const main = getMainWindow();
    return {
      visible: !!win && !win.isDestroyed() && win.isVisible(),
      mainVisible: !!main && !main.isDestroyed() && main.isVisible() && !main.isMinimized(),
      ...status,
      pet: petSettings,
      petMode,
      quiet,
      updatedAt
    };
  };
  function sendState() {
    if (win && !win.isDestroyed() && trustedCompanionEntry(win.webContents.getURL(), baseUrl))
      win.webContents.send('companion-state', snapshot());
  }
  function assertPet(event) {
    if (disposed || !validCompanionSender(event, win, baseUrl))
      throw Object.assign(new Error('不受信任的窗口'), { code: 'UNTRUSTED_WINDOW' });
  }
  function mainHandle(name, handler) {
    ipcMain.handle(name, (event, ...args) => {
      if (disposed) throw Object.assign(new Error('桌面伙伴已关闭'), { code: 'COMPANION_CLOSED' });
      desktopSecurity.assertSender(event, getMainWindow(), baseUrl);
      return handler(...args);
    });
    channels.push(name);
  }
  function petHandle(name, handler) {
    ipcMain.handle(name, (event, ...args) => {
      assertPet(event);
      return handler(...args);
    });
    channels.push(name);
  }
  function fit(bounds) {
    return clampBounds(bounds, screen.getDisplayMatching(bounds).workArea);
  }
  function positionWindow(target, { x, y }) {
    // Electron's Windows SetPosition internally feeds GetSize into SetBounds.
    // At fractional DPI that read/write cycle grows even a non-resizable window
    // (electron/electron#55429). Always supply the intended content size instead.
    target.setContentBounds(fit({ x, y, ...contentSize }));
  }
  function geometry(target) {
    const bounds = target.getBounds();
    return { bounds, workArea: screen.getDisplayMatching(bounds).workArea };
  }
  function sendGeometry() {
    if (win && !win.isDestroyed() && trustedCompanionEntry(win.webContents.getURL(), baseUrl))
      win.webContents.send('companion-geometry', geometry(win));
  }
  function applyPetSettings() {
    petSettings = petSettingsOf(petPreferences);
    if (petSettings.enabled === false) {
      if (desiredVisible) hide();
      return snapshot();
    }
    const next = petContentSize(petSettings, petMode);
    if (next.width !== contentSize.width || next.height !== contentSize.height) {
      contentSize = next;
      if (win && !win.isDestroyed()) positionWindow(win, win.getBounds());
    }
    sendState();
    sendGeometry();
    return snapshot();
  }
  function setPetMode(value) {
    const mode = PET_MODES.has(value) ? value : 'pet';
    petMode = mode;
    contentSize = petContentSize(petSettings, petMode);
    if (win && !win.isDestroyed()) positionWindow(win, win.getBounds());
    sendState();
    sendGeometry();
    return petMode;
  }
  const PET_COMMAND_TYPES = new Set([
    'play',
    'random-act',
    'chatter',
    'actions',
    'open-settings',
    'plan'
  ]);
  function petCommand(command) {
    if (!command || typeof command !== 'object' || Array.isArray(command)) return false;
    const type = String(command.type || '');
    if (type === 'open-settings') {
      if (typeof onOpenPetSettings === 'function') onOpenPetSettings();
      return true;
    }
    if (type === 'panel') return setPetMode('panel');
    if (type === 'compact') return setPetMode('pet');
    if (!PET_COMMAND_TYPES.has(type)) return false;
    const payload = { type };
    if (type === 'play') {
      if (typeof command.id !== 'string' || !/^[a-z][a-z0-9/_-]{0,40}$/.test(command.id))
        return false;
      payload.id = command.id;
    }
    if (win && !win.isDestroyed()) win.webContents.send('companion-pet-command', payload);
    return true;
  }
  function buildPetMenu() {
    const s = petSettings;
    const clickSound = s.clickSound || {};
    const chatter = s.chatter || {};
    const sizeLabel = (value) => `${Math.round(value * 100)}%`;
    const sizes = [0.5, 0.75, 1, 1.25, 1.5, 2];
    return Menu.buildFromTemplate([
      {
        label: '打开大肥鱼',
        click: () => restore({ mode: 'chat' })
      },
      {
        label: '语音通话',
        click: () => restore({ mode: 'voice' })
      },
      { type: 'separator' },
      {
        label: '表演一个',
        click: () => petCommand({ type: 'random-act' })
      },
      {
        label: '说一句碎碎念',
        click: () => petCommand({ type: 'chatter' })
      },
      {
        label: '做个动作…',
        click: () => petCommand({ type: 'actions' })
      },
      { type: 'separator' },
      {
        label: `点击音效：${clickSound.enabled === false ? '关' : '开'}`,
        click: () => updatePetSettings({ clickSound: { enabled: clickSound.enabled === false } })
      },
      {
        label: `碎碎念：${chatter.enabled === false ? '关' : '开'}`,
        click: () => updatePetSettings({ chatter: { enabled: chatter.enabled === false } })
      },
      {
        label: `自动行走：${s.autoWalk === false ? '关' : '开'}`,
        click: () => updatePetSettings({ autoWalk: s.autoWalk === false })
      },
      {
        label: '桌宠大小',
        submenu: sizes.map((value) => ({
          label: sizeLabel(value),
          type: 'radio',
          checked: Math.abs((Number(s.size) || 1) - value) < 0.001,
          click: () => updatePetSettings({ size: value })
        }))
      },
      {
        label: petMode === 'panel' ? '收起对话框' : '打开对话框',
        click: () => setPetMode(petMode === 'panel' ? 'pet' : 'panel')
      },
      { type: 'separator' },
      {
        label: '桌宠设置',
        click: () => {
          if (typeof onOpenPetSettings === 'function') onOpenPetSettings();
        }
      },
      { label: '收起桌宠', click: () => hide() }
    ]);
  }
  function updatePetSettings(patch) {
    if (!petPreferences) return petSettings;
    try {
      petPreferences.update(patch);
    } catch (error) {
      onError(error);
      return petSettings;
    }
    return applyPetSettings();
  }
  function showPetMenu() {
    if (!win || win.isDestroyed()) return false;
    win.setIgnoreMouseEvents(false);
    buildPetMenu().popup({ window: win });
    return true;
  }
  function resetPointer() {
    if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(false);
  }
  function hide() {
    desiredVisible = false;
    resetPointer();
    if (win && !win.isDestroyed()) win.hide();
    sendState();
    return snapshot();
  }
  function restore(options) {
    if (
      options !== undefined &&
      (!options ||
        typeof options !== 'object' ||
        Array.isArray(options) ||
        Object.keys(options).some((k) => k !== 'mode') ||
        !['chat', 'voice'].includes(options.mode))
    )
      options = { mode: 'chat' };
    const main = getMainWindow();
    if (disposed || !main || main.isDestroyed()) return false;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    hide();
    if (desktopSecurity.trustedEntry(main.webContents.getURL(), baseUrl))
      main.webContents.send('companion-restore', {
        mode: options?.mode === 'voice' ? 'voice' : 'chat'
      });
    return true;
  }
  function ensureTray() {
    if (tray || !Tray || !Menu) return;
    try {
      if (ensureApplicationTray) {
        ensureApplicationTray();
        return;
      }
      tray = new Tray(iconPath);
      tray.setToolTip('REIGNIX · 桌面伙伴');
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '返回对话', click: restore },
          {
            label: '显示桌面伙伴',
            click: () => {
              void show().catch(onError);
            }
          },
          { label: '隐藏桌面伙伴', click: hide },
          { type: 'separator' },
          { label: '退出REIGNIX', click: () => app.quit() }
        ])
      );
      tray.on('double-click', restore);
    } catch (e) {
      tray?.destroy();
      tray = null;
      onError(e);
    }
  }
  function ensureWindow() {
    if (loading) return loading;
    if (win && !win.isDestroyed()) return Promise.resolve(win);
    if (disposed)
      return Promise.reject(
        Object.assign(new Error('桌面伙伴已关闭'), { code: 'COMPANION_CLOSED' })
      );
    if (!isolatedSession) {
      isolatedSession = session.fromPartition('mobi-companion-' + crypto.randomUUID(), {
        cache: false
      });
      isolatedSession.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false)
      );
      isolatedSession.setPermissionCheckHandler(() => false);
      isolatedSession.webRequest.onBeforeRequest((details, callback) =>
        callback({ cancel: !allowedResource(details, baseUrl) })
      );
      isolatedSession.on('will-download', (event) => event.preventDefault());
    }
    const area = screen.getPrimaryDisplay().workArea;
    const bounds = fit({
      ...(lastPosition || {
        x: area.x + area.width - contentSize.width - 20,
        y: area.y + area.height - contentSize.height - 20
      }),
      ...contentSize
    });
    const created = new BrowserWindow({
      ...bounds,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'REIGNIX · 桌面伙伴',
      icon: iconPath,
      webPreferences: {
        preload: preloadPath,
        session: isolatedSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        devTools: false,
        backgroundThrottling: true
      }
    });
    win = created;
    created.setMenu(null);
    positionWindow(created, bounds);
    const contents = created.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const guard = (event, url) => {
      if (!trustedCompanionEntry(url || event.url, baseUrl)) event.preventDefault();
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame || !trustedCompanionEntry(event.url, baseUrl)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('render-process-gone', () => {
      if (!created.isDestroyed()) created.destroy();
    });
    created.on('close', (event) => {
      if (!disposed) {
        event.preventDefault();
        hide();
      }
    });
    let pending;
    created.on('closed', () => {
      if (win === created) win = null;
      if (loading === pending) loading = null;
    });
    created.on('move', () => {
      if (!created.isDestroyed()) {
        const { x, y } = created.getBounds();
        lastPosition = { x, y };
      }
      sendGeometry();
    });
    created.on('resize', () => sendGeometry());
    created.webContents.once('did-finish-load', () => {
      sendGeometry();
      sendState();
    });
    pending = created
      .loadURL(new URL('/companion.html', baseUrl).href)
      .then(() => created)
      .catch((e) => {
        if (!created.isDestroyed()) created.destroy();
        throw e;
      });
    loading = pending;
    pending
      .finally(() => {
        if (loading === pending) loading = null;
      })
      .catch(() => {});
    return pending;
  }
  async function show() {
    if (disposed) throw Object.assign(new Error('桌面伙伴已关闭'), { code: 'COMPANION_CLOSED' });
    enabled = true;
    desiredVisible = true;
    ensureTray();
    const current = await ensureWindow();
    if (disposed || !desiredVisible || win !== current || current.isDestroyed()) return snapshot();
    positionWindow(current, current.getBounds());
    resetPointer();
    current.showInactive();
    sendState();
    return snapshot();
  }
  mainHandle('companion-show', show);
  mainHandle('companion-hide', (options) => {
    if (
      options !== undefined &&
      (!options ||
        typeof options !== 'object' ||
        Array.isArray(options) ||
        Object.keys(options).some((key) => key !== 'disable') ||
        typeof options.disable !== 'boolean')
    )
      throw Object.assign(new Error('桌面伙伴收起设置无效'), {
        code: 'INVALID_COMPANION_ARGUMENT'
      });
    if (options?.disable === true) enabled = false;
    return hide();
  });
  mainHandle('companion-publish-state', (value) => {
    status = sanitizeState(value);
    updatedAt = Date.now();
    sendState();
    return snapshot();
  });
  petHandle('companion-get-state', snapshot);
  petHandle('companion-restore-main', restore);
  petHandle('companion-hide-self', hide);
  petHandle('companion-pointer-passthrough', (value) => {
    if (typeof value !== 'boolean')
      throw Object.assign(new Error('指针设置无效'), { code: 'INVALID_COMPANION_ARGUMENT' });
    win.setIgnoreMouseEvents(value, { forward: true });
    return value;
  });
  petHandle('companion-move-by', (dx, dy) => {
    if (
      typeof dx !== 'number' ||
      typeof dy !== 'number' ||
      !Number.isFinite(dx) ||
      !Number.isFinite(dy) ||
      Math.abs(dx) > 512 ||
      Math.abs(dy) > 512
    )
      throw Object.assign(new Error('拖动距离无效'), { code: 'INVALID_COMPANION_ARGUMENT' });
    const bounds = win.getBounds();
    positionWindow(win, { x: bounds.x + Math.round(dx), y: bounds.y + Math.round(dy) });
    return true;
  });
  petHandle('companion-drag-to-cursor', (grabX, grabY, drop) => {
    if (
      !Number.isFinite(grabX) ||
      !Number.isFinite(grabY) ||
      grabX < 0 ||
      grabX > contentSize.width ||
      grabY < 0 ||
      grabY > contentSize.height ||
      typeof drop !== 'boolean'
    )
      throw Object.assign(new Error('拖动位置无效'), { code: 'INVALID_COMPANION_ARGUMENT' });

    // Choose the work area by the native cursor. A window that straddles two
    // Windows displays with different scaling can change size during the move.
    const cursor = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    const bounds = {
      x: Math.round(cursor.x - grabX),
      y: Math.round(cursor.y - grabY),
      ...contentSize
    };
    win.setContentBounds(clampBounds(bounds, area));
    if (!drop) return true;
    const landed = geometry(win);
    const { x, y } = landed.bounds;
    lastPosition = { x, y };
    if (petPreferences) {
      try {
        const saved = petPreferences.get().position;
        if (saved?.x !== x || saved?.y !== y) petPreferences.update({ position: lastPosition });
      } catch (error) {
        onError(error);
      }
    }
    return landed;
  });
  petHandle('companion-pet-settings', () => petSettings);
  petHandle('companion-pet-command', (command) => petCommand(command));
  petHandle('companion-pet-mode', (mode) => setPetMode(mode));
  petHandle('companion-pet-menu', () => showPetMenu());
  petHandle('companion-geometry-get', () =>
    win && !win.isDestroyed() ? geometry(win) : null
  );
  petHandle('companion-pet-log', (line) => {
    if (typeof line !== 'string' || line.length > 500) return false;
    try {
      const dir = path.join(app.getPath('userData'), 'logs');
      if (!disposed) {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(path.join(dir, 'pet.log'), `${new Date().toISOString()} ${line}\n`);
      }
    } catch {}
    return true;
  });
  const main = getMainWindow();
  listen(main, 'minimize', () => {
    quiet = true;
    sendState();
    if (enabled && !disposed) void show().catch(onError);
  });
  listen(main, 'hide', () => {
    quiet = true;
    sendState();
  });
  for (const event of ['show', 'restore'])
    listen(main, event, () => {
      quiet = false;
      sendState();
    });
  function reset() {
    status = { ...EMPTY_STATE };
    updatedAt = Date.now();
    sendState();
  }
  listen(main.webContents, 'did-start-loading', reset);
  listen(main.webContents, 'render-process-gone', reset);
  const reposition = () => {
    if (win && !win.isDestroyed()) positionWindow(win, win.getBounds());
  };
  for (const event of ['display-removed', 'display-metrics-changed'])
    listen(screen, event, reposition);
  function dispose() {
    if (disposed) return;
    disposed = true;
    desiredVisible = false;
    for (const remove of listeners) remove();
    for (const channel of channels) ipcMain.removeHandler(channel);
    tray?.destroy();
    tray = null;
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    status = { ...EMPTY_STATE };
  }
  return {
    show,
    hide,
    restore,
    dispose,
    getState: snapshot,
    syncPetSettings: applyPetSettings,
    getPetSettings: () => petSettings,
    setPetMode
  };
}
module.exports = {
  createDesktopCompanion,
  sanitizeState,
  trustedCompanionEntry,
  validCompanionSender,
  allowedResource,
  clampBounds,
  petContentSize,
  PET_FRAME
};
