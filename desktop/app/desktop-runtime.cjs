'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { trustedEntry } = require('./desktop-security.cjs');

const BACKGROUND_ARGUMENT = '--background';
const DEFAULTS = Object.freeze({ closeToTray: false, launchAtLogin: false });
const CLOSE_GUARD =
  'typeof prepareDesktopWindowClose === "function" ? prepareDesktopWindowClose() : ' +
  'typeof canCloseDesktopWindow !== "function" || canCloseDesktopWindow() === true';

async function setWindowPinned(win, requested) {
  if (!win || win.isDestroyed()) throw new Error('小鱼助手浮窗已关闭。');
  win.setAlwaysOnTop(requested);
  // Native stacking can settle after a move to a different monitor.
  for (let attempt = 0; attempt < 15; attempt++) {
    if (win.isDestroyed()) throw new Error('小鱼助手浮窗已关闭。');
    if (win.isAlwaysOnTop() === requested) return requested;
    if (attempt === 4) {
      // Some Windows desktops ignore Electron's default floating level after a display change.
      if (requested && process.platform === 'win32') win.setAlwaysOnTop(true, 'normal');
      else win.setAlwaysOnTop(requested);
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  if (win.isDestroyed()) throw new Error('小鱼助手浮窗已关闭。');
  return win.isAlwaysOnTop();
}

function createDesktopRuntime({
  app,
  Tray,
  Menu,
  dialog,
  dataDir,
  profileMode,
  getMainWindow,
  isQuitting,
  baseUrl,
  iconPath,
  platform = process.platform,
  executable = process.execPath,
  argv = process.argv,
  io = fs,
  guardTimeoutMs = 30000
}) {
  const supported = platform === 'win32' && typeof Tray === 'function' && !!Menu;
  const usesDock = platform === 'darwin';
  const guardsClose = supported || usesDock;
  const loginSupported =
    supported &&
    app.isPackaged === true &&
    profileMode === 'default' &&
    typeof app.getLoginItemSettings === 'function' &&
    typeof app.setLoginItemSettings === 'function';
  const file = path.join(dataDir, 'desktop-runtime.json');
  const loginOptions = { path: executable, args: [BACKGROUND_ARGUMENT] };
  let preferences = { ...DEFAULTS },
    loadNotice = '',
    tray = null,
    attached = null,
    attachedContents = null,
    disposed = false,
    closeRequested = false,
    pendingClose = null,
    epoch = 0,
    companion = null,
    companionTray = false;

  try {
    const saved = JSON.parse(io.readFileSync(file, 'utf8'));
    if (
      saved?.schemaVersion !== 1 ||
      typeof saved.closeToTray !== 'boolean' ||
      typeof saved.launchAtLogin !== 'boolean'
    )
      throw new Error('invalid settings');
    preferences = { closeToTray: saved.closeToTray, launchAtLogin: saved.launchAtLogin };
  } catch (error) {
    if (error.code !== 'ENOENT')
      loadNotice = '后台设置未能读取，当前按默认关闭处理。重新保存可修复。';
  }

  function loginState() {
    if (!loginSupported) return { openAtLogin: false, effective: false };
    const result = app.getLoginItemSettings(loginOptions);
    return {
      openAtLogin: result.openAtLogin === true,
      effective: result.openAtLogin === true && result.executableWillLaunchAtLogin !== false
    };
  }
  function snapshot() {
    let launchAtLogin = false,
      loginNotice = '';
    try {
      const login = loginState();
      launchAtLogin = login.effective;
      if (login.openAtLogin && !login.effective)
        loginNotice = 'Windows 已禁用此启动项，请在任务管理器的启动应用中启用。';
    } catch {
      loginNotice = '暂时无法读取 Windows 启动项，请稍后重试。';
    }
    const window = getMainWindow();
    return {
      supported,
      closeToTray: supported && preferences.closeToTray,
      launchAtLogin,
      launchAtLoginSupported: loginSupported,
      backgroundRunning: !!window && !window.isDestroyed() && !window.isVisible(),
      notice: usesDock
        ? '关闭窗口后可从程序坞重新打开。使用 ⌘Q 可以退出墨鲤。'
        : !supported
          ? '后台运行设置目前仅提供给 Windows 桌面版。'
          : [
              loadNotice,
              loginNotice,
              !loginSupported ? '登录时启动仅在正式安装版的默认资料目录中可用。' : ''
            ]
              .filter(Boolean)
              .join(' ')
    };
  }
  function showMain() {
    const window = getMainWindow();
    if (!window || window.isDestroyed()) return false;
    // A save started by an earlier close must not hide a window the user just reopened.
    if (pendingClose && !pendingClose.quit) epoch++;
    if (window.isMinimized()) window.restore();
    window.show();
    // A launcher using SW_HIDE can override the first native ShowWindow call.
    if (supported && !window.isVisible()) window.show();
    window.focus();
    return true;
  }
  function toggleMainFromTray() {
    const window = getMainWindow();
    if (
      disposed ||
      isQuitting() ||
      closeRequested ||
      pendingClose?.quit ||
      !window ||
      window.isDestroyed()
    )
      return;
    // A hide that is waiting for drafts already counts as the previous click.
    if (!window.isVisible() || window.isMinimized() || pendingClose?.epoch === epoch) {
      showMain();
    } else {
      startClose(window, false);
    }
  }
  function showNotice(message) {
    if (disposed || isQuitting()) return;
    showMain();
    const window = getMainWindow();
    if (dialog.showMessageBox && window && !window.isDestroyed())
      void Promise.resolve(
        dialog.showMessageBox(window, {
          type: 'info',
          title: '墨鲤',
          message,
          buttons: ['返回软件'],
          noLink: true
        })
      ).catch(() => {});
    else dialog.showErrorBox('墨鲤', message);
  }
  function updateMenu() {
    if (!tray || tray.isDestroyed?.()) return;
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开墨鲤', click: showMain },
        ...(companion
          ? [
              {
                label: '显示桌面伙伴',
                click: () => void companion.show().catch((error) => showNotice(error.message))
              },
              { label: '隐藏桌面伙伴', click: () => companion.hide() }
            ]
          : []),
        { type: 'separator' },
        { label: '退出墨鲤', click: requestQuit }
      ])
    );
  }
  function ensureTray() {
    if (disposed || !supported) throw new Error('当前环境不支持托盘运行。');
    if (tray && !tray.isDestroyed?.()) return;
    try {
      tray = new Tray(iconPath);
      tray.setToolTip('墨鲤 · 后台运行');
      tray.on('click', toggleMainFromTray);
      tray.on('double-click', showMain);
      updateMenu();
    } catch (error) {
      tray?.destroy();
      tray = null;
      throw Object.assign(new Error('系统托盘未能创建，窗口将保持打开。'), { cause: error });
    }
  }
  function trimTray() {
    if (
      !preferences.closeToTray &&
      !snapshot().launchAtLogin &&
      !companionTray &&
      !snapshot().backgroundRunning
    ) {
      tray?.destroy();
      tray = null;
    }
  }
  function writePreferences(value) {
    const temporary = file + '.' + crypto.randomUUID() + '.tmp';
    try {
      io.writeFileSync(temporary, JSON.stringify({ schemaVersion: 1, ...value }, null, 2), {
        flag: 'wx',
        mode: 0o600
      });
      io.renameSync(temporary, file);
    } finally {
      try {
        io.unlinkSync(temporary);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  function save(value) {
    if (disposed) throw new Error('软件正在退出，无法修改后台设置。');
    if (!supported) throw new Error('当前环境不支持 Windows 后台设置。');
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => !['closeToTray', 'launchAtLogin'].includes(key)) ||
      typeof value.closeToTray !== 'boolean' ||
      typeof value.launchAtLogin !== 'boolean'
    )
      throw new Error('后台设置无效。');
    if (value.launchAtLogin && !loginSupported)
      throw new Error('请在正式安装版的默认资料目录中设置登录时启动。');
    const before = loginState(),
      changedLogin =
        loginSupported && (value.launchAtLogin ? !before.effective : before.openAtLogin);
    const oldPreferences = preferences;
    try {
      if (value.closeToTray || value.launchAtLogin) ensureTray();
      if (changedLogin) {
        app.setLoginItemSettings({
          ...loginOptions,
          name: '墨鲤',
          openAtLogin: value.launchAtLogin
        });
        const after = loginState();
        if (after.effective !== value.launchAtLogin || (!value.launchAtLogin && after.openAtLogin))
          throw new Error('Windows 未能应用启动设置，请检查系统的启动应用权限。');
      }
      writePreferences(value);
      preferences = { ...value };
      loadNotice = '';
      epoch++;
      trimTray();
      return snapshot();
    } catch (error) {
      preferences = oldPreferences;
      if (changedLogin) {
        try {
          app.setLoginItemSettings({
            ...loginOptions,
            name: '墨鲤',
            openAtLogin: before.openAtLogin
          });
        } catch {
          loadNotice = '保存未完成，Windows 启动项未能还原，请核对当前启动设置。';
        }
      }
      trimTray();
      throw error;
    }
  }
  async function finishClose(window, request) {
    const stillCurrent = () =>
      !disposed &&
      !isQuitting() &&
      !window.isDestroyed() &&
      getMainWindow() === window &&
      (request.quit || request.epoch === epoch);
    let timer;
    try {
      if (!stillCurrent()) return;
      const url = window.webContents.getURL();
      const unopened = !url || url === 'about:blank';
      if (!unopened) {
        if (!trustedEntry(url, baseUrl)) {
          if (stillCurrent()) showNotice('当前页面暂时无法确认保存状态，窗口已保持打开。');
          return;
        }
        const timeout = Symbol();
        const allowed = await Promise.race([
          window.webContents.executeJavaScript(CLOSE_GUARD),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(timeout), guardTimeoutMs);
          })
        ]);
        if (!stillCurrent() || !trustedEntry(window.webContents.getURL(), baseUrl)) return;
        if (allowed === timeout) {
          showNotice('保存尚未完成或页面暂时未响应，窗口已保持打开。请稍后再关闭。');
          return;
        }
        if (allowed !== true) {
          // The renderer reports the specific save failure near the active page.
          showMain();
          return;
        }
      }
      if (!stillCurrent()) return;
      if (request.quit) {
        closeRequested = true;
        window.close();
      } else {
        if (!usesDock) ensureTray();
        window.hide();
      }
    } catch {
      closeRequested = false;
      if (stillCurrent()) showNotice('未能完成关闭前的保存或关窗操作，窗口已保持打开。');
    } finally {
      clearTimeout(timer);
      pendingClose = null;
    }
  }
  function startClose(window, quit) {
    if (pendingClose) {
      pendingClose.quit ||= quit;
      pendingClose.epoch = epoch;
      return;
    }
    const request = { quit, epoch };
    pendingClose = request;
    // Leave the native close callback before issuing a second close request.
    void Promise.resolve().then(() => finishClose(window, request));
  }
  function onClose(event) {
    if (disposed || isQuitting() || closeRequested) return;
    event.preventDefault();
    startClose(attached, !usesDock && !preferences.closeToTray);
  }
  function onPreventUnload() {
    // Do not prevent this event: Electron must retain the unsaved renderer.
    closeRequested = false;
    showNotice('仍有编辑尚未保存，窗口已保持打开。请检查当前页面后再退出。');
  }
  function attach(window) {
    if (attached || !guardsClose || disposed) return;
    attached = window;
    attachedContents = window.webContents;
    window.on('close', onClose);
    attachedContents.on('will-prevent-unload', onPreventUnload);
    if (supported && (preferences.closeToTray || snapshot().launchAtLogin)) {
      try {
        ensureTray();
      } catch (error) {
        loadNotice = error.message;
      }
    }
  }
  function requestQuit() {
    if (disposed || isQuitting()) return;
    if (!guardsClose) {
      app.quit();
      return;
    }
    const window = getMainWindow();
    if (!window || window.isDestroyed()) {
      app.quit();
      return;
    }
    if (closeRequested) return;
    startClose(window, true);
  }
  function interceptQuit(event) {
    const window = getMainWindow();
    if (!guardsClose || disposed || isQuitting() || !window || window.isDestroyed()) return false;
    event.preventDefault();
    requestQuit();
    return true;
  }
  function initiallyHidden() {
    if (
      !supported ||
      !argv.includes(BACKGROUND_ARGUMENT) ||
      (!preferences.closeToTray && !snapshot().launchAtLogin)
    )
      return false;
    try {
      ensureTray();
      return true;
    } catch (error) {
      loadNotice = error.message;
      return false;
    }
  }
  function setCompanion(value) {
    companion = value;
    updateMenu();
  }
  function ensureCompanionTray() {
    companionTray = true;
    ensureTray();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    epoch++;
    attached?.removeListener('close', onClose);
    attachedContents?.removeListener('will-prevent-unload', onPreventUnload);
    tray?.destroy();
    tray = null;
    companion = null;
  }
  return {
    snapshot,
    save,
    attach,
    initiallyHidden,
    showMain,
    requestQuit,
    interceptQuit,
    setCompanion,
    ensureCompanionTray,
    dispose
  };
}

module.exports = { createDesktopRuntime, setWindowPinned, BACKGROUND_ARGUMENT, CLOSE_GUARD };
