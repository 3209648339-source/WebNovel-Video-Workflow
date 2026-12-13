// An Electron IPC rejection can log after the terminal or launcher has closed its pipe.
// Handle that transport error before Electron installs its error-dialog handler.
if (!process.argv.includes('--agent-mcp')) {
  for (const stream of [process.stdout, process.stderr]) {
    stream?.on('error', error => {
      if (error.code !== 'EPIPE') throw error;
    });
  }
}
const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  clipboard,
  safeStorage,
  session,
  screen,
  Tray,
  Menu,
  nativeTheme,
  systemPreferences
} = require('electron');
const desktopSecurity = require('./desktop-security.cjs');
desktopSecurity.stripPackagedDebugSwitches(app);
const path = require('node:path');
const fs = require('node:fs');
const { StudioHost } = require('./core/host.cjs');
const { startServer } = require('./core/http.cjs');
const { publicOperationError } = require('./core/public-operation-error.cjs');
const isMac = process.platform === 'darwin';
// Keep source builds separate from any installed application's profile.
process.env.SJ_DATA_DIR ||= path.join(app.getPath('appData'), 'Moli-Source-Profile');
app.setName('墨鲤');
// Complete any one-time copy before Electron initializes the real Local State.
// The selected profile is shared by Explorer launches and the Agent connector.
const { prepareProfileStartup } = require('./core/profile-location.cjs');
let profileLocation, profileLocationError, profileStartup;
if (!process.argv.includes('--agent-mcp')) {
  try {
    profileStartup = prepareProfileStartup({
      home: require('node:os').homedir(),
      appData: app.getPath('appData'),
      localAppData: process.env.LOCALAPPDATA,
      installedExecutable: app.isPackaged ? process.execPath : undefined
    });
    profileLocation = profileStartup.location;
    if (profileLocation) {
      fs.mkdirSync(profileLocation.dataDir, { recursive: true, ...(isMac ? { mode: 0o700 } : {}) });
      app.setPath('userData', profileLocation.dataDir);
      app.setPath('sessionData', profileLocation.dataDir);
    } else {
      app.setPath(
        'userData',
        fs.mkdtempSync(path.join(app.getPath('temp'), 'reignix-profile-startup-'))
      );
    }
  } catch (e) {
    profileLocationError = e;
  }
}
const resolvedDataDir = profileLocation?.dataDir;
let host,
  workspace,
  connection,
  win,
  harnessFloatWin,
  harnessFloatPinned = false,
  harnessFloatBounds = null,
  harnessFloatSuppressClose = false,
  closeHarnessFloat = () => {},
  companion,
  desktopRuntime,
  researchBrowser,
  profileLockPromise,
  connectionPromise,
  preparationPromise,
  heartbeatTimer,
  isQuitting = false,
  shutdownPromise,
  shutdownComplete = false;
function writeStartupDiagnostics() {
  try {
    const directory = path.join(app.getPath('temp'), 'shengjiang-startup-diagnostics');
    fs.mkdirSync(directory, { recursive: true });
    const files = ['assistant/providers.json', 'generation/providers.json'].map((name) => {
      const file = path.join(resolvedDataDir, name);
      let count = null,
        sha256 = null,
        error = null;
      try {
        const bytes = fs.readFileSync(file),
          data = JSON.parse(bytes);
        count = Array.isArray(data.items) ? data.items.length : null;
        sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
      } catch (e) {
        error = e.code || 'INVALID_JSON';
      }
      return { name, exists: fs.existsSync(file), count, sha256, error };
    });
    const report = {
      version: app.getVersion(),
      pid: process.pid,
      at: new Date().toISOString(),
      profileMode: profileLocation.profileMode,
      migration: profileLocation.migration,
      dataDir: resolvedDataDir,
      canonicalDataDir: fs.realpathSync(resolvedDataDir),
      settingsScope: 'local-user',
      baseUrl: connection.baseUrl,
      discoveryPath: connection.discoveryPath,
      files
    };
    fs.writeFileSync(
      path.join(directory, 'startup-' + process.pid + '.json'),
      JSON.stringify(report, null, 2)
    );
    try {
      const stale = fs
        .readdirSync(directory)
        .filter((name) => /^startup-\d+\.json$/.test(name))
        .map((name) => {
          const full = path.join(directory, name);
          return { full, mtime: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime)
        .slice(10);
      for (const item of stale) {
        try {
          fs.unlinkSync(item.full);
        } catch {}
      }
    } catch {}
  } catch (e) {
    console.error('启动诊断未保存：' + (e.code || 'unknown'));
  }
}
function closeDesktopServices() {
  if (!shutdownPromise) {
    shutdownPromise = Promise.resolve()
      .then(async () => {
        await preparationPromise?.catch(() => {});
        clearInterval(heartbeatTimer);
        const errors = [];
        for (const close of [
          () => researchBrowser?.close(),
          () => workspace?.close(),
          async () => (await connectionPromise?.catch(() => {}))?.close(),
          async () => (await profileLockPromise?.catch(() => {}))?.release()
        ]) {
          try {
            await close();
          } catch (error) {
            errors.push(error);
          }
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, '部分后台服务收尾失败。');
      })
      .finally(() => {
        shutdownComplete = true;
      });
  }
  return shutdownPromise;
}
if (profileLocationError) {
  app.whenReady().then(() => {
    dialog.showErrorBox('资料迁移未完成', publicOperationError(profileLocationError).message);
    app.quit();
  });
} else if (process.argv.includes('--agent-mcp')) {
  process.argv.push('--mcp');
  require('./agent-cli.cjs');
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('before-quit', (event) => {
    // Ask the real main window to close first. A renderer with unsaved work may
    // cancel beforeunload; in that case its Host must remain fully available.
    if (!isQuitting && desktopRuntime?.interceptQuit(event)) return;
    isQuitting = true;
    closeHarnessFloat();
    companion?.dispose();
    desktopRuntime?.dispose();
    if (shutdownComplete || (!host && !profileLockPromise && !preparationPromise)) return;
    event.preventDefault();
    if (!shutdownPromise) {
      void closeDesktopServices()
        .catch((e) => {
          console.error('关闭服务失败：' + e.message);
        })
        .finally(() => app.quit());
    }
  });
  const showMainWindow = () => {
    if (!isQuitting && win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  };
  app.on('second-instance', showMainWindow);
  if (isMac) app.on('activate', showMainWindow);
  app
    .whenReady()
    .then(async () => {
      if (isQuitting) return;
      if (profileStartup.pending) {
        const preparing = new BrowserWindow({
          width: 520,
          height: 240,
          resizable: false,
          title: '正在准备墨鲤资料',
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            partition: 'reignix-profile-preparation'
          }
        });
        preparing.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        preparing.webContents.session.setPermissionRequestHandler(
          (contents, permission, callback) => callback(false)
        );
        void preparing
          .loadURL(
            'data:text/html;charset=utf-8,' +
              encodeURIComponent(
                '<!doctype html><meta charset="utf-8"><style>body{font:16px "Microsoft YaHei UI",sans-serif;padding:28px;line-height:1.7;background:#070d1d;color:#eef6ff;margin:0}h2{margin:0 0 10px;color:#a5f3fc}p{color:#9ec0e6;margin:0}</style><h2>正在准备已有资料</h2><p>正在完整核对并迁移作品、历史和设置。完成后软件会自动重新打开一次。可以关闭此窗口，软件会完成当前核对后退出。</p>'
              )
          )
          .catch(() => {});
        preparationPromise = require('./core/profile-preparation-worker.cjs').prepareInWorker(
          profileStartup.options,
          (progress) => {
            if (!preparing.isDestroyed())
              preparing.setTitle(
                progress.phase === 'copying'
                  ? `正在准备资料 ${progress.completed} / ${progress.total}`
                  : progress.phase === 'verifying'
                    ? '正在核验资料完整性'
                    : '正在核对已有资料'
              );
          }
        );
        try {
          const prepared = await preparationPromise;
          if (!isQuitting) {
            fs.mkdirSync(prepared.dataDir, { recursive: true });
            app.relaunch();
          }
        } catch (e) {
          if (!isQuitting) dialog.showErrorBox('资料迁移未完成', publicOperationError(e).message);
        } finally {
          preparationPromise = null;
          app.quit();
        }
        return;
      }
      const dataDir = resolvedDataDir;
      const profileMode = profileLocation.profileMode;
      const developerEdition =
        app.isPackaged && require('./core/releases.cjs').RELEASES[0]?.status === 'local-preview';
      // 管理员用户管理已全部迁至独立管理员网页端，桌面客户端不再开放本地用户管理入口。
      const ownerConsole = false;
      const vendor = app.isPackaged
        ? path.join(process.resourcesPath, 'vendor')
        : path.join(__dirname, '../vendor');
      profileLockPromise = require('./core/profile-process-lock.cjs').acquireProfileProcessLock(
        dataDir
      );
      await profileLockPromise;
      if (isQuitting) return;
      const encryptSecret = (value) => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法安全保存 API 密钥');
        return safeStorage.encryptString(value).toString('base64');
      };
      const decryptSecret = (value) => safeStorage.decryptString(Buffer.from(value, 'base64'));
      const makePlatformBrowser = (workspaceScope) =>
        require('./core/platform-browser.cjs').createPlatformBrowser({
          BrowserWindow,
          session,
          disableDevTools: app.isPackaged,
          withCreationPermission: (operation, options) =>
            membership.withCreationPermission(async () => {
              workspaceScope.assertCurrent();
              const result = await operation();
              workspaceScope.assertCurrent();
              return result;
            }, options),
          authorize: async () => {
            if (!workspaceScope.accountId())
              throw Object.assign(new Error('请先登录并开通软件权限'), {
                code: 'MEMBERSHIP_REQUIRED'
              });
            await membership.assertCreationAllowed();
            workspaceScope.assertCurrent();
          },
          authorizeOwner: async () => {
            const user =
              ownerConsole &&
              workspaceScope.accountId() &&
              (await membership.assertCreationAllowed());
            workspaceScope.assertCurrent();
            if (user?.role !== 'developer' || user.permissions?.admin !== true)
              throw Object.assign(new Error('此操作需要本机开发者管理权限。'), {
                code: 'ADMIN_REQUIRED'
              });
          },
          getAccountId: () =>
            membership.state.user?.permissions?.create === true ? workspaceScope.accountId() : null
        });
      researchBrowser = require('./core/research-browser.cjs').createResearchBrowser({
        BrowserWindow,
        session,
        Menu,
        openExternal: (target) => shell.openExternal(target),
        getAccountId: () => workspace?.capture().accountId
      });
      const desktopHealth = require('./desktop-health.cjs').createDesktopHealth({
        app,
        getService: () => host?.membership
      });
      const { MembershipService } = require('./core/membership.cjs');
      const workspaceError = (error) => console.error('工作区切换：' + (error.code || 'unknown'));
      const membership = new MembershipService({
        dataDir,
        encryptSecret,
        decryptSecret,
        onStateSaved: () => {
          void workspace?.syncSession()?.catch(workspaceError);
        }
      });
      const { createManagedPublicOperations } = require('./core/managed-public-operations.cjs');
      const publicOperations = createManagedPublicOperations({
        bundledTutorialUrl: require('../package.json').tutorialDocumentUrl
      });
      const hostOptions = {
        enforceMembership: true,
        membershipService: membership,
        publicOperations,
        settingsDataDir: dataDir,
        desktopHealth,
        researchTranslatorDir:
          developerEdition && process.platform === 'win32' && profileMode === 'default'
            ? path.join(
                path.dirname(path.dirname(process.execPath)) + '-artifacts',
                'tools',
                'media-translator'
              )
            : undefined,
        updateOptions: {
          checkOnly: developerEdition,
          resolvePackageDirectory: ({ create = true } = {}) => {
            const system = path.parse(process.env.SystemRoot || 'C:\\Windows').root;
            if (
              !app.isPackaged ||
              process.platform !== 'win32' ||
              path.parse(dataDir).root.toLowerCase() !== system.toLowerCase()
            )
              return null;
            const {
              prepareStorageParent,
              readStorageParent
            } = require('./core/profile-default-path.cjs');
            const home = require('node:os').homedir();
            const scope = require('node:crypto')
              .createHash('sha256')
              .update(path.resolve(dataDir).toLowerCase())
              .digest('hex')
              .slice(0, 24);
            const cachePath = (parent) => parent && path.join(parent, 'update-packages-' + scope);
            return create
              ? cachePath(prepareStorageParent(home, process.execPath))
              : readStorageParent(home, process.execPath).then(cachePath);
          }
        },
        ownerConsole,
        researchOpenInApp: (target) =>
          researchBrowser.supports(target) && researchBrowser.open(target),
        researchBrowserSearch: (request) => researchBrowser.search(request),
        researchOpenExternal: (target) => shell.openExternal(target),
        modelCliOpenExternal: (target) => shell.openExternal(target),
        computerOptions: {
          openPath: (target) => shell.openPath(target),
          openExternal: (target) => shell.openExternal(target)
        },
        ffmpegPath: path.join(vendor, isMac ? 'ffmpeg' : 'ffmpeg.exe'),
        ffprobePath: path.join(vendor, isMac ? 'ffprobe' : 'ffprobe.exe'),
        encryptSecret,
        decryptSecret,
        onProvidersChanged: () => {
          if (win && !win.isDestroyed()) win.webContents.send('agent-update');
          if (harnessFloatWin && !harnessFloatWin.isDestroyed())
            harnessFloatWin.webContents.send('agent-update');
        },
        clearBrowserCache: async () => {
          if (!win || win.isDestroyed())
            throw Object.assign(new Error('当前窗口尚未就绪，缓存已保留。'), {
              code: 'CACHE_BROWSER_UNAVAILABLE'
            });
          await win.webContents.session.clearCache();
          return { cleared: true };
        }
      };
      let remountWindow = () => {};
      let revokeWindow = () => {};
      const updateDiscovery = () => {
        try {
          connection?.writeDiscovery();
        } catch (error) {
          workspaceError(error);
        }
      };
      workspace = new (require('./core/account-workspace.cjs').AccountWorkspace)({
        profileDir: dataDir,
        membership,
        openHost: (directory, workspaceScope) => {
          const browser = makePlatformBrowser(workspaceScope);
          let qidianReader;
          const readQidianWeb=url=>{
            qidianReader ??= require('./core/qidian-web.cjs').desktopReader(BrowserWindow,session,workspaceScope.signal);
            return qidianReader(url);
          };
          readQidianWeb.limited=()=>qidianReader?.limited() || false;
          try {
            const instance = new StudioHost(directory, {
              ...hostOptions,
              workspace: workspaceScope,
              readQidianWeb,
              readFreeChapterView: (chapter, bookId, signal) =>
                require('./core/fanqie-reader-preview.cjs').viewFreeChapter(BrowserWindow, session, chapter, bookId, signal),
              platformBrowser: browser
            });
            workspaceScope.signal.addEventListener('abort', () => browser.close(), { once: true });
            return instance;
          } catch (error) {
            browser.close();
            throw error;
          }
        },
        onChange: (scope) => {
          host = scope.host;
          updateDiscovery();
          researchBrowser.syncAccount();
          remountWindow();
        },
        onAccessChange: updateDiscovery,
        onRevoke: (scope) => {
          researchBrowser.syncAccount();
          revokeWindow(scope);
        },
        onError: workspaceError
      });
      host = workspace.host;
      connectionPromise = startServer(host, { workspace, discoveryDir: dataDir, publicOperations });
      connection = await connectionPromise;
      if (isQuitting) return;
      writeStartupDiagnostics();
      let foregroundActivities = 0;
      const { createHeartbeat, createActivityReporter, isActivityCommand } = require('./core/membership-heartbeat.cjs');
      const publishHeartbeat = createHeartbeat({
        membership,
        dispatchHeartbeat: (state) => workspace.execute('membership.heartbeat', { state }),
        getRuntime: () => {
          if (host.closing) return { closing: true };
          const state = host.cacheRuntimeState();
          return { ...state, mediaBusy: foregroundActivities > 0 || state.mediaBusy };
        }
      });
      const activityReporter = createActivityReporter({
        membership,
        dispatchActivity: (events, state) => workspace.execute('membership.activity', { events, state }),
        getRuntime: () => {
          if (host.closing) return { closing: true };
          const state = host.cacheRuntimeState();
          return { ...state, mediaBusy: foregroundActivities > 0 || state.mediaBusy };
        }
      });
      const heartbeat = () => {
        void workspace.syncSession()?.catch(workspaceError);
        void activityReporter.flush();
        return publishHeartbeat();
      };
      void heartbeat();
      heartbeatTimer = setInterval(heartbeat, 5000);
      heartbeatTimer.unref();
      let windowIdentity;
      closeHarnessFloat = () => {
        const fw = harnessFloatWin;
        harnessFloatWin = null;
        if (fw && !fw.isDestroyed()) {
          harnessFloatSuppressClose = true;
          try {
            fw.destroy();
          } catch {}
          harnessFloatSuppressClose = false;
        }
      };
      const valid = (event) => {
        const trusted =
          desktopSecurity.validSender(event, win, connection.baseUrl) ||
          desktopSecurity.validSender(event, harnessFloatWin, connection.baseUrl);
        if (!trusted)
          throw Object.assign(new Error('不受信任的窗口'), { code: 'UNTRUSTED_WINDOW' });
        const scope = workspace.capture();
        if (scope.identity !== windowIdentity)
          throw Object.assign(new Error('账号工作区已切换，请在当前窗口重新打开。'), {
            code: 'WORKSPACE_CHANGED'
          });
        return scope;
      };
      const savedFiles = new Set();
      let uiPreferences;
      const recoveryPreferences = new WeakMap();
      let petPreferences;
      const getPetPreferences = () =>
        (petPreferences ||= new (require('./core/pet-preferences.cjs').PetPreferences)(dataDir));
      ipcMain.on('ui-preference', (event, action, key, value) => {
        try {
          const scope = valid(event);
          const { UIPreferences, editorRecoveryScope } = require('./core/ui-preferences.cjs');
          if (!['get', 'set'].includes(action)) throw new Error('界面设置操作无效。');
          const recovery = editorRecoveryScope(key, scope.accountId);
          if (recovery && action === 'set' && scope.offlineRead)
            throw Object.assign(new Error('联网核验后可保存恢复稿。'), {
              code: 'WORKSPACE_OFFLINE_READ_ONLY'
            });
          const globalPreferences = () => (uiPreferences ||= new UIPreferences(dataDir));
          let preferences;
          if (recovery) {
            preferences = recoveryPreferences.get(scope);
            if (!preferences) {
              preferences = new UIPreferences(scope.directory);
              recoveryPreferences.set(scope, preferences);
            }
          } else preferences = globalPreferences();
          let result = action === 'get' ? preferences.get(key) : preferences.set(key, value);
          if (
            action === 'get' && recovery === 'previous' && scope.kind === 'current' && !result.found
          )
            result = globalPreferences().get(key);
          event.returnValue = { ok: true, result };
        } catch (error) {
          event.returnValue = {
            ok: false,
            error: publicOperationError(error).message,
            ...(error.code === 'UI_PREFERENCES_UNAVAILABLE' ? { code: error.code } : {})
          };
        }
      });
      const publicHandle = (channel, handler) => {
        const reject = (error) => {
          const value = publicOperationError(error);
          throw Object.assign(new Error(value.message), { code: value.code, stack: undefined });
        };
        ipcMain.handle(channel, (...args) => {
          try {
            const result = handler(...args);
            return result?.then ? result.catch(reject) : result;
          } catch (error) {
            return reject(error);
          }
        });
      };
      const protectedHandle = (channel, handler) =>
        publicHandle(channel, async (event, ...args) => {
          const scope = valid(event);
          if (!scope.accountId)
            throw Object.assign(new Error('请登录或在线刷新后操作当前账号的资料。'), {
              code: 'WORKSPACE_LOCKED'
            });
          if (scope.offlineRead)
            throw Object.assign(new Error('联网核验后可编辑或导出当前工作区的资料。'), {
              code: 'WORKSPACE_OFFLINE_READ_ONLY'
            });
          try {
            return await membership.withCreationPermission(
              async () => {
                valid(event);
                const result = await handler(event, ...args);
                valid(event);
                return result;
              },
              { verifyAfter: true }
            );
          } finally {
            void workspace.syncSession()?.catch(workspaceError);
          }
        });
      async function prepareWorkspaceSwitch(event) {
        const { CLOSE_GUARD } = require('./desktop-runtime.cjs');
        let timeout;
        try {
          const prepared = await Promise.race([
            win.webContents.executeJavaScript(CLOSE_GUARD),
            new Promise((resolve) => {
              timeout = setTimeout(() => resolve(false), 25000);
            })
          ]);
          valid(event);
          if (prepared !== true)
            throw Object.assign(new Error('当前编辑尚未保存。请保存后再切换。'), {
              code: 'WORKSPACE_SAVE_REQUIRED'
            });
        } finally {
          clearTimeout(timeout);
        }
      }
      publicHandle('legacy-workspace-status', (event) => workspace.legacyStatus(valid(event)));
      publicHandle('legacy-workspace-claim', async (event) => {
        const captured = valid(event);
        if (workspace.legacyStatus(captured).state !== 'available')
          throw Object.assign(new Error('当前没有可认领的旧版资料。'), {
            code: 'LEGACY_WORKSPACE_UNAVAILABLE'
          });
        const { response } = await dialog.showMessageBox(win, {
          type: 'question',
          title: '认领旧版资料',
          message: '将此本机资料目录的旧版作品、素材和历史绑定到当前墨鲤账号？',
          detail: '请只认领属于你的资料。软件会保留原目录，并创建单独的旧版工作区。',
          buttons: ['取消', '认领到当前账号'],
          defaultId: 0,
          cancelId: 0,
          noLink: true
        });
        valid(event);
        if (response !== 1) return { cancelled: true };
        return workspace.claimLegacy({ confirm: true }, captured);
      });
      publicHandle('legacy-workspace-select', async (event, kind) => {
        const captured = valid(event);
        if (!['current', 'legacy'].includes(kind))
          throw Object.assign(new Error('请选择可用的本机工作区。'), {
            code: 'LEGACY_WORKSPACE_SELECTION'
          });
        if (captured.kind !== kind) await prepareWorkspaceSwitch(event);
        return workspace.selectWorkspace(kind, captured);
      });
      publicHandle('public-notices', async (event) => {
        valid(event);
        const notices = await publicOperations.refreshNotices();
        valid(event);
        return notices;
      });
      publicHandle('public-release', async (event) => {
        valid(event);
        const release = await publicOperations.publicRelease();
        valid(event);
        return release;
      });
      publicHandle('open-tutorial', async (event) => {
        valid(event);
        const { openTutorialDocument } = require('./core/tutorial-document.cjs');
        const tutorialUrl = await publicOperations.tutorialUrl();
        valid(event);
        return openTutorialDocument(tutorialUrl, (url) => shell.openExternal(url));
      });
      publicHandle('bootstrap', (event) => {
        const scope = valid(event);
        return {
          baseUrl: connection.baseUrl,
          token: connection.token,
          mediaToken: connection.mediaToken,
          dataDir,
          profileMode,
          discoveryPath: connection.discoveryPath,
          version: app.getVersion(),
          releaseChannel: require('../package.json').releaseChannel || 'stable',
          desktop: true,
          developerEdition,
          ownerConsoleAvailable: ownerConsole,
          ownerConsole:
            ownerConsole &&
            host.membership.state.user?.role === 'developer' &&
            host.membership.state.user?.permissions?.admin === true &&
            !!host.membership.state.token,
          settingsScope: 'local-user',
          globalSettingsDir: dataDir,
          workspaceStatus: scope.accountId ? 'account' : 'locked',
          offlineWorkspaceRead: scope.offlineRead === true,
          workspaceKind: scope.kind || 'current',
          workspaceDataDir: scope.accountId ? scope.directory : null,
          migration: profileLocation.migration,
          mcpLaunch: {
            command: process.execPath,
            args: [
              ...(app.isPackaged ? [] : [app.getAppPath()]),
              '--agent-mcp',
              '--connection',
              connection.discoveryPath
            ]
          }
        };
      });
      publicHandle('copy-text', async (event, value) => {
        valid(event);
        if (typeof value !== 'string' || value.length > 500000) throw new Error('复制内容无效');
        clipboard.writeText(value);
        return true;
      });
      publicHandle('runtime-preferences', (event) => {
        valid(event);
        return (
          desktopRuntime?.snapshot() || {
            supported: false,
            closeToTray: false,
            launchAtLogin: false,
            launchAtLoginSupported: false,
            backgroundRunning: false,
            notice: '后台运行设置目前仅提供给 Windows 桌面版。'
          }
        );
      });
      publicHandle('save-runtime-preferences', (event, value) => {
        valid(event);
        if (!desktopRuntime || isQuitting) throw new Error('当前无法修改后台运行设置。');
        return desktopRuntime.save(value);
      });
      publicHandle('command', async (event, command, args) => {
        const captured = valid(event);
        if (command === 'pet.preferences.get') {
          return { ok: true, result: getPetPreferences().toRenderer() };
        }
        if (command === 'pet.preferences.update') {
          if (!args || typeof args !== 'object' || Array.isArray(args))
            throw Object.assign(new Error('桌宠设置格式无效'), { code: 'INVALID_PET_SETTINGS' });
          getPetPreferences().update(args);
          companion?.syncPetSettings();
          return { ok: true, result: getPetPreferences().toRenderer() };
        }
        if (developerEdition && command === 'update.install')
          return {
            ok: false,
            error: {
              code: 'DEVELOPER_INSTALL_REQUIRED',
              message: '本机开发者版请使用开发者安装包更新。'
            }
          };
        let preparedUpdate = false,
          updateClosingStarted = false,
          updateServicesClosed = false;
        try {
          if (command === 'update.install') {
            const expected = require('./core/update-install.cjs').installChoice(args);
            if (isMac) {
              if (expected.automatic)
                throw Object.assign(new Error('请点击「打开安装包」，在访达中完成更新。'), {
                  code: 'UPDATE_CHOICE_REQUIRED'
                });
              const image = await host.updates.prepareInstall(expected);
              const error = await shell.openPath(image);
              if (error)
                throw Object.assign(new Error('安装包未能在访达中打开，请重试。'), {
                  code: 'UPDATE_OPEN_PACKAGE'
                });
              return { ok: true, result: { opened: true } };
            }
            const updateProfile = { profileMode, dataDir };
            // Reject an unrepresentable custom profile before taking the install lock.
            // The maximum-length valid version makes this longer than a real filename.
            require('./core/update-install.cjs').installerLaunch(
              host.updates.file ||
                path.join(
                  dataDir,
                  'updates',
                  'Shengjiang-Studio-9999999999999999.9999999999999999.9999999999999999-Setup.exe'
                ),
              process.execPath,
              updateProfile
            );
            const installer = await host.prepareUpdateInstall(expected);
            preparedUpdate = true;
            const launch = require('./core/update-install.cjs').installerLaunch(
              installer,
              process.execPath,
              updateProfile
            );
            host.updates.recordInstallAttempt(expected);
            updateClosingStarted = true;
            isQuitting = true;
            companion?.dispose();
            await closeDesktopServices();
            updateServicesClosed = true;
            // Verify the exact package again after saving and closing services,
            // immediately before passing its path to the operating system.
            await host.updates.verifyInstallFile(installer, expected.sha256);
            await require('./core/update-install.cjs').launchInstaller(
              launch,
              require('node:child_process').spawn
            );
            app.quit();
            return { ok: true, result: { installing: true } };
          }
          const activity = isActivityCommand(command);
          if (activity) {
            foregroundActivities++;
            void heartbeat();
          }
          try {
            if (
              captured.accountId &&
              ['membership.login', 'membership.logout', 'membership.auth.changePassword'].includes(
                command
              )
            ) {
              await prepareWorkspaceSwitch(event);
            }
            const commandResult = await workspace.execute(
              command,
              args,
              undefined,
              false,
              true,
              command === 'cli.setup.open' && (args?.page === 'guide' || args?.page === undefined)
                ? { assertDesktopCurrent: () => valid(event) }
                : undefined,
              captured
            );
            activityReporter.record(command, args, 'ok');
            return {
              ok: true,
              result: commandResult
            };
          } catch (execError) {
            activityReporter.record(command, args, 'error');
            throw execError;
          } finally {
            if (activity) foregroundActivities--;
            if (typeof command === 'string' && command.startsWith('membership.'))
              researchBrowser.syncAccount();
            void heartbeat();
          }
        } catch (e) {
          if (command === 'update.install') {
            if (preparedUpdate && !updateClosingStarted && !shutdownComplete && !host.closing)
              host.installingUpdate = false;
            host.updates?.installFailed(e);
            if (updateClosingStarted) {
              dialog.showErrorBox(
                '更新安装未能启动',
                publicOperationError(e).message +
                  (updateServicesClosed
                    ? '\n资料已保存。请重新打开墨鲤后重试。'
                    : '\n请重新打开墨鲤，核对最近的保存记录后重试。')
              );
              app.quit();
            }
          }
          return { ok: false, error: publicOperationError(e) };
        }
      });
      function teamFileScope(input) {
        if (
          !host.membership.state.token ||
          String(host.membership.state.user?.id) !== String(input?.accountId)
        )
          throw new Error('当前账号已变化，请重新打开会话。');
        return { accountId: host.assistant.currentAccountId(), sessionId: input.sessionId };
      }
      protectedHandle('team-files-pick', (_event, scope) =>
        host.teamMaterials.pick(teamFileScope(scope), () =>
          dialog.showOpenDialog(win, {
            title: '选择本次对话的参考文件（最多4个）',
            properties: ['openFile', 'multiSelections']
          })
        )
      );
      protectedHandle('team-files-discard', (_event, scope, ids) =>
        host.teamMaterials.discard(teamFileScope(scope), ids)
      );
      protectedHandle('team-file-preview', (_event, scope, id) =>
        host.teamMaterials.preview(teamFileScope(scope), id)
      );
      protectedHandle('pick-directory', async (event) => {
        valid(event);
        const r = await dialog.showOpenDialog(win, {
          title: '选择文件夹',
          properties: ['openDirectory']
        });
        valid(event);
        return r.canceled ? null : r.filePaths[0];
      });
      protectedHandle('save-png', async (event, dataUrl, suggestedName) => {
        valid(event);
        const prefix = 'data:image/png;base64,';
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix))
          return { ok: false, error: { message: 'PNG 数据无效。' } };
        const buffer = Buffer.from(dataUrl.slice(prefix.length), 'base64');
        if (!buffer.length || buffer.length > 30 * 1024 * 1024)
          return { ok: false, error: { message: 'PNG 数据为空或超过 30MB。' } };
        if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
          return { ok: false, error: { message: 'PNG 文件头无效。' } };
        const r = await dialog.showSaveDialog(win, {
          title: '导出大字报 PNG',
          defaultPath: path.join(app.getPath('pictures'), suggestedName || '墨鲤-大字报.png'),
          filters: [{ name: 'PNG 图片', extensions: ['png'] }]
        });
        valid(event);
        if (r.canceled || !r.filePath) return { cancelled: true };
        await fs.promises.writeFile(r.filePath, buffer);
        return { ok: true, path: r.filePath };
      });
      protectedHandle('save-srt', async (event, value) => {
        valid(event);
        const epoch = host.membership.sessionEpoch;
        if (
          typeof value !== 'string' ||
          value.length > 5_000_000 ||
          !/\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/.test(value)
        )
          return { ok: false, error: { message: '没有可导出的 SRT 字幕。' } };
        const result = await dialog.showSaveDialog(win, {
          title: '导出 SRT 字幕',
          defaultPath: '墨鲤-字幕.srt',
          filters: [{ name: 'SRT 字幕', extensions: ['srt'] }]
        });
        valid(event);
        if (result.canceled || !result.filePath) return { cancelled: true };
        host.membership.assertCurrentAuthorization();
        if (epoch !== host.membership.sessionEpoch) throw new Error('账号已切换，请重新导出字幕。');
        await fs.promises.writeFile(result.filePath, value, 'utf8');
        valid(event);
        savedFiles.add(path.resolve(result.filePath));
        return { ok: true, path: result.filePath };
      });
      protectedHandle('save-text-file', async (event, value) => {
        valid(event);
        const extension = String(value?.extension || 'txt').toLowerCase();
        if (
          !['txt', 'md', 'json', 'csv', 'srt'].includes(extension) ||
          typeof value?.text !== 'string' ||
          !value.text.trim() ||
          Buffer.byteLength(value.text) > 32 * 1024 * 1024
        )
          throw new Error('导出内容为空、过大或文件格式不支持。');
        const epoch = host.membership.sessionEpoch;
        const suggested = path.basename(String(value.suggestedName || '墨鲤-文稿.' + extension));
        const result = await dialog.showSaveDialog(win, {
          title: '保存到电脑',
          defaultPath: suggested,
          filters: [{ name: extension.toUpperCase() + ' 文件', extensions: [extension] }]
        });
        valid(event);
        if (result.canceled || !result.filePath) return { cancelled: true };
        host.membership.assertCurrentAuthorization();
        if (epoch !== host.membership.sessionEpoch) throw new Error('账号已切换，请重新导出。');
        await fs.promises.writeFile(result.filePath, value.text, 'utf8');
        valid(event);
        savedFiles.add(path.resolve(result.filePath));
        return { ok: true, path: result.filePath };
      });
      publicHandle('reveal-saved-file', (event, value) => {
        valid(event);
        if (typeof value !== 'string' || !savedFiles.has(path.resolve(value)))
          throw new Error('请先保存文件，再打开所在位置。');
        shell.showItemInFolder(path.resolve(value));
        return { ok: true };
      });
      protectedHandle('export-interactive-drama', async (event, projectId, version, revision) => {
        const epoch = host.membership.sessionEpoch;
        const assertActive = () => {
          valid(event);
          host.membership.assertCurrentAuthorization();
          if (epoch !== host.membership.sessionEpoch)
            throw new Error('账号已变化，请重新打开作品。');
        };
        foregroundActivities++;
        try {
          assertActive();
          const selected = await dialog.showOpenDialog(win, {
            title: '选择保存互动剧观众包的位置',
            properties: ['openDirectory', 'createDirectory']
          });
          if (selected.canceled) return { cancelled: true };
          const output = await require('./core/interactive-export.cjs').exportInteractiveDrama({
            directory: selected.filePaths[0],
            projectId,
            version,
            revision,
            getProject: () => host.execute('project.get', { id: projectId }),
            resolveAsset: (id) => host.store.resolveAsset(projectId, id),
            assertActive,
            protectedDirectories: [
              dataDir,
              app.getAppPath(),
              path.dirname(process.execPath),
              process.env.SystemRoot,
              process.env.ProgramFiles,
              process.env['ProgramFiles(x86)']
            ]
          });
          assertActive();
          savedFiles.add(path.resolve(output));
          return { ok: true, path: output };
        } catch (error) {
          return { ok: false, error: publicOperationError(error) };
        } finally {
          foregroundActivities--;
        }
      });
      protectedHandle('save-completed-video', async (event, projectId, resultId) => {
        const token = host.membership.state.token;
        const epoch = host.membership.sessionEpoch;
        const { createCompletedVideoSaver } = require('./core/completed-video-export.cjs');
        const assertActive = () => {
          valid(event);
          host.membership.assertCurrentAuthorization();
          if (token !== host.membership.state.token || epoch !== host.membership.sessionEpoch)
            throw Object.assign(new Error('登录账号已变化，请重新选择成片后保存。'), {
              code: 'SESSION_CHANGED'
            });
        };
        try {
          foregroundActivities++;
          const outputDrive =
            process.platform === 'win32'
              ? [path.parse(dataDir).root, path.parse(process.execPath).root].find(
                  (root) => root && !/^c:/i.test(root)
                )
              : '';
          let exportDirectory = app.getPath('videos');
          if (outputDrive) {
            try {
              const preferredDirectory = path.join(outputDrive, '墨鲤-视频成片');
              fs.mkdirSync(preferredDirectory, { recursive: true });
              fs.accessSync(preferredDirectory, fs.constants.W_OK);
              exportDirectory = preferredDirectory;
            } catch {
              // A suggested location must not prevent choosing another writable folder.
            }
          }
          const saved = await createCompletedVideoSaver({
            results: host.jianyingDraft.results,
            store: host.store,
            assertActive,
            choosePath: (options) => dialog.showSaveDialog(win, options),
            defaultDirectory: exportDirectory,
            protectedDirectories: [
              dataDir,
              app.getAppPath(),
              path.dirname(process.execPath),
              process.env.SystemRoot,
              process.env.ProgramFiles,
              process.env['ProgramFiles(x86)'],
              process.env.ProgramData,
              process.env.APPDATA,
              process.env.LOCALAPPDATA
            ]
          })(projectId, resultId);
          if (saved.ok && saved.path) {
            valid(event);
            savedFiles.add(path.resolve(saved.path));
          }
          return saved;
        } catch (error) {
          return { ok: false, error: publicOperationError(error) };
        } finally {
          foregroundActivities--;
        }
      });
      protectedHandle('save-poster', async (event, dataUrl, projectId, name, expectedRevision) => {
        valid(event);
        const prefix = 'data:image/png;base64,';
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix))
          return { ok: false, error: { message: 'PNG 数据无效。' } };
        const buffer = Buffer.from(dataUrl.slice(prefix.length), 'base64');
        if (!buffer.length || buffer.length > 30 * 1024 * 1024)
          return { ok: false, error: { message: 'PNG 数据为空或超过 30MB。' } };
        if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
          return { ok: false, error: { message: 'PNG 文件头无效。' } };
        const tempDir = path.join(
          app.getPath('temp'),
          `reignix-poster-${require('node:crypto').randomUUID()}`
        );
        const safeName =
          String(name || 'REIGNIX-大字报')
            .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
            .replace(/[. ]+$/g, '')
            .trim()
            .slice(0, 80) || 'REIGNIX-大字报';
        const temp = path.join(tempDir, `${safeName}.png`);
        try {
          await fs.promises.mkdir(tempDir, { recursive: true });
          await fs.promises.writeFile(temp, buffer);
          valid(event);
          const project = await host.execute('asset.import', {
            projectId,
            sourcePath: temp,
            expectedRevision
          });
          const asset = project.assets[project.assets.length - 1];
          return { ok: true, result: { asset, project } };
        } catch (error) {
          return { ok: false, error: publicOperationError(error) };
        } finally {
          await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
      });
      protectedHandle('import-project', async (event) => {
        valid(event);
        const r = await dialog.showOpenDialog(win, {
          title: '导入墨鲤项目包（保留同目录 assets 文件夹）',
          properties: ['openFile'],
          filters: [{ name: '墨鲤项目 JSON', extensions: ['json'] }]
        });
        valid(event);
        if (r.canceled) return { cancelled: true };
        try {
          return {
            ok: true,
            result: await host.execute('project.import', { sourcePath: r.filePaths[0] })
          };
        } catch (e) {
          return { ok: false, error: publicOperationError(e) };
        }
      });
      const videoExtensions = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'];
      const imageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];
      const audioExtensions = ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'];
      const mediaExtensions = [...videoExtensions, ...imageExtensions, ...audioExtensions];
      const projectMediaExtensions = [...mediaExtensions, 'srt'];
      const toolExtensions = new Map([
        ['ai-smart-mix', [...videoExtensions, ...audioExtensions, 'txt', 'md']],
        ['video-mix', [...videoExtensions, ...audioExtensions]],
        ['subtitle', [...videoExtensions, ...audioExtensions]],
        ['image-to-video', imageExtensions],
        ['poster', [...imageExtensions, ...videoExtensions]],
        ['live-clip', [...videoExtensions, ...audioExtensions]],
        ['drama-mix', [...videoExtensions, ...audioExtensions]],
        ['jianying-draft', [...mediaExtensions, 'srt']],
        ['video-effects', mediaExtensions]
      ]);
      async function filesInMediaFolder(directory, extensions) {
        const files = [];
        files.skipped = [];
        const walk = async (directory, depth) => {
          if (files.length >= 200 || depth > 4) return;
          let entries;
          try {
            entries = await fs.promises.readdir(directory, { withFileTypes: true });
          } catch {
            return;
          }
          for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
            if (files.length >= 200) return;
            const full = path.join(directory, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
              await walk(full, depth + 1);
            } else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase())) {
              files.push(full);
            } else if (entry.isFile()) {
              if (files.skipped.length < 200) files.skipped.push(entry.name);
            }
          }
        };
        await walk(directory, 0);
        return files;
      }
      async function pickMedia(event, folder, extensions, title) {
        const selection = await dialog.showOpenDialog(win, {
          title: folder ? title + '（含子文件夹，最多 200 个）' : title,
          properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
          ...(folder ? {} : { filters: [{ name: '支持的媒体文件', extensions }] })
        });
        valid(event);
        if (selection.canceled) return null;
        const allowed = new Set(extensions.map((extension) => '.' + extension));
        if (folder) return filesInMediaFolder(selection.filePaths[0], allowed);
        const files = selection.filePaths.filter((file) =>
          allowed.has(path.extname(file).toLowerCase())
        );
        files.skipped = selection.filePaths
          .filter((file) => !allowed.has(path.extname(file).toLowerCase()))
          .map((file) => path.basename(file));
        return files;
      }
      async function importMedia(event, files, projectId, expectedRevision) {
        let result;
        const imported = [];
        const skipped = files.skipped || [];
        const notice = skipped.length
          ? `已跳过 ${skipped.length} 个当前工具不支持的文件：${skipped.slice(0, 5).join('、')}${skipped.length > 5 ? '等' : ''}。可选择对应的图片或音频工具导入。`
          : '';
        for (const sourcePath of files) {
          try {
            valid(event);
            result = await host.execute('asset.import', {
              projectId,
              sourcePath,
              expectedRevision: result?.revision ?? expectedRevision
            });
            imported.push(path.basename(sourcePath));
          } catch (error) {
            return {
              ok: false,
              error: publicOperationError(error),
              project: result,
              imported,
              skipped,
              notice
            };
          }
        }
        return { ok: true, result, imported, skipped, notice };
      }
      const noMedia = () => ({
        ok: false,
        error: { message: '没有找到此工作台支持的媒体文件。' }
      });
      for (const folder of [false, true]) {
        protectedHandle(
          folder ? 'import-folder' : 'import-files',
          async (event, projectId, revision) => {
            const files = await pickMedia(event, folder, projectMediaExtensions, '导入项目素材');
            if (!files) return { cancelled: true };
            if (!files.length) return noMedia();
            return importMedia(event, files, projectId, revision);
          }
        );
      }
      protectedHandle('import-video-draft', async (event, capabilityId, folder) => {
        const extensions = toolExtensions.get(capabilityId);
        if (!extensions || typeof folder !== 'boolean') return noMedia();
        const files = await pickMedia(event, folder, extensions, '导入外部素材');
        valid(event);
        if (!files) return { cancelled: true };
        if (!files.length) return noMedia();

        const time = new Date();
        const date =
          String(time.getMonth() + 1).padStart(2, '0') +
          '-' +
          String(time.getDate()).padStart(2, '0');
        const clock =
          String(time.getHours()).padStart(2, '0') +
          ':' +
          String(time.getMinutes()).padStart(2, '0');
        const created = await host.execute('project.create', {
          type: 'bundle',
          name: '外部素材 · ' + date + ' ' + clock,
          creation: { kind: 'video' }
        });
        const imported = await importMedia(event, files, created.id, created.revision);
        if (imported.ok) return imported;
        if (imported.project) return { ...imported, ok: true, result: imported.project };
        valid(event);
        await host
          .execute('project.delete', { id: created.id, expectedRevision: created.revision })
          .catch(() => {});
        return imported;
      });
      protectedHandle('install-jianying-draft', async (event, projectId, jobId, chooseFolder) => {
        valid(event);
        if (typeof chooseFolder !== 'boolean')
          return { ok: false, error: { message: '请选择有效的草稿导入方式。' } };
        try {
          await host.execute('video.jianying.get', { projectId, jobId }, undefined, false, true);
          const { detectJianyingEnvironment } = require('./core/jianying-environment.cjs');
          let environment = detectJianyingEnvironment();
          if (environment.platform !== 'win32')
            throw new Error('本机导入目前支持 Windows 剪映电脑版，其他系统可使用生成的草稿包。');
          if (environment.running || !environment.runningKnown)
            throw new Error(environment.message);
          let destinationRoot = environment.draftRoot;
          if (chooseFolder || !destinationRoot) {
            const selection = await dialog.showOpenDialog(win, {
              title: '选择剪映设置中的草稿保存目录',
              ...(destinationRoot ? { defaultPath: destinationRoot } : {}),
              properties: ['openDirectory']
            });
            valid(event);
            host.membership.assertCurrentAuthorization();
            if (selection.canceled || !selection.filePaths[0]) return { cancelled: true };
            destinationRoot = selection.filePaths[0];
          }
          environment = detectJianyingEnvironment();
          if (environment.running || !environment.runningKnown)
            throw new Error(environment.message);
          valid(event);
          host.membership.assertCurrentAuthorization();
          const result = await host.execute(
            'video.jianying.install',
            { projectId, jobId },
            undefined,
            false,
            true,
            {
              jianyingInstallRoot: destinationRoot,
              jianyingMetadataPath: environment.metadataPath
            }
          );
          return { ok: true, result };
        } catch (error) {
          return { ok: false, error: publicOperationError(error) };
        }
      });
      publicHandle('open-jianying-draft-folder', async (event, projectId, jobId) => {
        valid(event);
        const token = host.membership.state.token,
          epoch = host.membership.sessionEpoch;
        await host.execute('video.jianying.get', { projectId, jobId }, undefined, false, true);
        valid(event);
        const target = await host.jianyingDraft.folder({ projectId, jobId });
        valid(event);
        if (token !== host.membership.state.token || epoch !== host.membership.sessionEpoch)
          throw new Error('登录账号已变化，请重新打开草稿。');
        return shell.openPath(target);
      });
      protectedHandle(
        'import-character-voice',
        async (event, projectId, expectedRevision, characterId) => {
          valid(event);
          const r = await dialog.showOpenDialog(win, {
            title: '为角色导入音色参考',
            properties: ['openFile'],
            filters: [{ name: '音频 WAV / MP3 / M4A', extensions: ['wav', 'mp3', 'm4a'] }]
          });
          valid(event);
          if (r.canceled || !r.filePaths.length) return { cancelled: true };
          try {
            return {
              ok: true,
              result: await host.execute('character.voice.import', {
                projectId,
                characterId,
                expectedRevision,
                sourcePath: r.filePaths[0]
              })
            };
          } catch (e) {
            return { ok: false, error: publicOperationError(e) };
          }
        }
      );
      protectedHandle('import-skill', async (event) => {
        valid(event);
        return {
          ok: false,
          error: { code: 'SKILLS_MANAGED', message: '技能由软件更新统一维护。' }
        };
      });
      publicHandle('open-folder', async (event, kind, id) => {
        valid(event);
        let target;
        if (kind === 'data') target = host.dataDir;
        else if (kind === 'exports') target = path.join(host.dataDir, 'exports');
        else if (kind === 'job') {
          const j = host.jobs.find((x) => x.id === id);
          if (j) target = path.dirname(j.outputPath);
        }
        if (!target || !fs.statSync(target, { throwIfNoEntry: false })?.isDirectory())
          throw new Error('位置不存在');
        return shell.openPath(target);
      });
      let currentWindowTheme = 'light';
      const windowControls = () => ({
        color: nativeTheme?.shouldUseHighContrastColors
          ? systemPreferences.getColor('window')
          : '#00000000',
        symbolColor: nativeTheme?.shouldUseHighContrastColors
          ? systemPreferences.getColor('window-text')
          : currentWindowTheme === 'dark'
            ? '#cbd5e1'
            : '#334155',
        height: 50
      });
      publicHandle('set-window-theme', async (event, mode) => {
        valid(event);
        const next = mode === 'dark' ? 'dark' : 'light';
        currentWindowTheme = next;
        if (win && !win.isDestroyed()) {
          win.setBackgroundColor(next === 'dark' ? '#0b1120' : '#f3f6fc');
          if (process.platform === 'win32') {
            try {
              win.setTitleBarOverlay(windowControls());
            } catch {}
          }
          if (event.sender !== win.webContents) {
            win.webContents.send('harness-float-event', { type: 'theme', mode: next });
          }
        }
        if (harnessFloatWin && !harnessFloatWin.isDestroyed()) {
          harnessFloatWin.setBackgroundColor(next === 'dark' ? '#101829' : '#ffffff');
          if (event.sender !== harnessFloatWin.webContents) {
            harnessFloatWin.webContents.send('harness-float-event', { type: 'theme', mode: next });
          }
        }
        return { mode: next };
      });
      function sanitizeHarnessPayload(payload) {
        if (!payload || typeof payload !== 'object') return {};
        return {
          sessionId: typeof payload.sessionId === 'string' ? payload.sessionId.slice(0, 128) : '',
          projectId: typeof payload.projectId === 'string' ? payload.projectId.slice(0, 128) : '',
          draft: typeof payload.draft === 'string' ? payload.draft.slice(0, 100000) : '',
          prompt: typeof payload.prompt === 'string' ? payload.prompt.slice(0, 100000) : ''
        };
      }
      function computeHarnessFloatBounds() {
        const width = 460;
        const height = 780;
        const displays = screen.getAllDisplays();
        if (harnessFloatBounds) {
          const b = harnessFloatBounds;
          const visible = displays.some((d) => {
            const w = d.workArea;
            const ix1 = Math.max(b.x + 24, w.x);
            const ix2 = Math.min(b.x + b.width - 24, w.x + w.width);
            const iy1 = Math.max(b.y + 8, w.y);
            const iy2 = Math.min(b.y + 52, w.y + w.height);
            return ix2 - ix1 >= 48 && iy2 - iy1 >= 18;
          });
          if (visible) return { ...b };
        }
        const mainBounds = win && !win.isDestroyed() ? win.getBounds() : null;
        const mainDisplay = mainBounds
          ? screen.getDisplayMatching(mainBounds)
          : screen.getPrimaryDisplay();
        if (mainBounds) {
          const candidateRight = mainBounds.x + mainBounds.width + 12;
          const candidateY = Math.max(mainDisplay.workArea.y + 12, mainBounds.y + 24);
          const fitsBeside = displays.some((d) => {
            const w = d.workArea;
            return (
              candidateRight >= w.x &&
              candidateRight + width <= w.x + w.width &&
              candidateY >= w.y &&
              candidateY + Math.min(height, w.height - 24) <= w.y + w.height
            );
          });
          if (fitsBeside) {
            return {
              x: candidateRight,
              y: candidateY,
              width,
              height: Math.min(height, mainBounds.height - 32)
            };
          }
          const secondary = displays.find((d) => d.id !== mainDisplay.id);
          if (secondary) {
            const sw = secondary.workArea;
            const h = Math.min(height, Math.max(520, sw.height - 64));
            return {
              x: sw.x + 28,
              y: sw.y + Math.max(20, Math.round((sw.height - h) / 2)),
              width: Math.min(width, sw.width - 56),
              height: h
            };
          }
        }
        const wa = mainDisplay.workArea;
        const h = Math.min(height, Math.max(520, wa.height - 64));
        return {
          x: wa.x + Math.max(16, wa.width - width - 24),
          y: wa.y + Math.max(20, Math.round((wa.height - h) / 2)),
          width,
          height: h
        };
      }
      function openHarnessFloat(rawPayload) {
        if (isQuitting || !win || win.isDestroyed()) return { open: false, pinned: false };
        const payload = sanitizeHarnessPayload(rawPayload);
        if (harnessFloatWin && !harnessFloatWin.isDestroyed()) {
          if (harnessFloatWin.isMinimized()) harnessFloatWin.restore();
          harnessFloatWin.show();
          harnessFloatWin.focus();
          harnessFloatWin.webContents.send('harness-float-event', {
            type: 'sync',
            ...payload,
            pinned: harnessFloatPinned,
            theme: currentWindowTheme
          });
          return { open: true, pinned: harnessFloatPinned };
        }
        const bounds = computeHarnessFloatBounds();
        const fw = new BrowserWindow({
          ...bounds,
          minWidth: 420,
          minHeight: 480,
          resizable: true,
          movable: true,
          frame: false,
          title: '墨鲤 · 小鱼助手',
          icon: path.join(__dirname, 'ui/assets/icon.png'),
          backgroundColor: currentWindowTheme === 'dark' ? '#101829' : '#ffffff',
          alwaysOnTop: harnessFloatPinned,
          skipTaskbar: false,
          autoHideMenuBar: true,
          webPreferences: {
            partition: workspace.scope.accountId
              ? 'persist:reignix-workspace-' + path.basename(workspace.scope.directory)
              : 'reignix-workspace-locked',
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
            devTools: !app.isPackaged
          }
        });
        harnessFloatWin = fw;
        fw.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        desktopSecurity.protectNavigation(fw.webContents, connection.baseUrl);
        const saveBounds = () => {
          if (!fw.isDestroyed() && !fw.isMinimized()) harnessFloatBounds = fw.getBounds();
        };
        fw.on('move', saveBounds);
        fw.on('resize', saveBounds);
        fw.on('closed', () => {
          if (harnessFloatWin === fw) harnessFloatWin = null;
          if (!harnessFloatSuppressClose && !isQuitting && win && !win.isDestroyed()) {
            win.webContents.send('harness-float-event', { type: 'closed' });
          }
        });
        const floatUrl = new URL(connection.baseUrl);
        floatUrl.searchParams.set('moliWindow', 'harness-float');
        fw.webContents.once('did-finish-load', () => {
          if (fw.isDestroyed()) return;
          fw.webContents.send('harness-float-event', {
            type: 'sync',
            ...payload,
            pinned: harnessFloatPinned,
            theme: currentWindowTheme
          });
        });
        void fw.loadURL(floatUrl.href).catch(() => {});
        return { open: true, pinned: harnessFloatPinned };
      }
      publicHandle('harness-float-open', async (event, payload) => {
        valid(event);
        return openHarnessFloat(payload);
      });
      publicHandle('harness-float-close', async (event) => {
        valid(event);
        closeHarnessFloat();
        if (win && !win.isDestroyed()) {
          win.webContents.send('harness-float-event', { type: 'closed' });
        }
        return { open: false };
      });
      publicHandle('harness-float-pin', async (event, pinned) => {
        valid(event);
        const fw = harnessFloatWin;
        const actual = await require('./desktop-runtime.cjs').setWindowPinned(fw, Boolean(pinned));
        if (fw === harnessFloatWin) harnessFloatPinned = actual;
        return { pinned: actual };
      });
      publicHandle('harness-float-action', async (event, action) => {
        valid(event);
        const type = action && typeof action.type === 'string' ? action.type : '';
        if (type === 'state') {
          return {
            open: Boolean(harnessFloatWin && !harnessFloatWin.isDestroyed()),
            pinned: harnessFloatPinned
          };
        }
        if (type === 'dock') {
          const mode = action.mode === 'left' ? 'left' : 'right';
          const payload = sanitizeHarnessPayload(action);
          closeHarnessFloat();
          if (win && !win.isDestroyed()) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
            win.webContents.send('harness-float-event', { type: 'dock', mode, ...payload });
          }
          return { ok: true, mode };
        }
        if (type === 'pet') {
          closeHarnessFloat();
          if (win && !win.isDestroyed()) {
            win.webContents.send('harness-float-event', { type: 'closed' });
          }
          if (companion) await companion.show();
          return { ok: true };
        }
        if (type === 'ext-agent' || type === 'model-roles') {
          if (win && !win.isDestroyed()) {
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
            win.webContents.send('harness-float-event', { type });
          }
          return { ok: true };
        }
        return { ok: false };
      });
      function buildMainWindow(previous) {
        if (isMac || process.platform === 'win32') {
          desktopRuntime = require('./desktop-runtime.cjs').createDesktopRuntime({
            app,
            Tray,
            Menu,
            dialog,
            dataDir,
            profileMode,
            baseUrl: connection.baseUrl,
            getMainWindow: () => win,
            isQuitting: () => isQuitting,
            iconPath: path.join(__dirname, isMac ? 'ui/assets/icon.png' : 'ui/assets/icon.ico'),
            platform: process.platform,
            executable: process.execPath,
            argv: process.argv
          });
        }
        windowIdentity = workspace.capture().identity;
        savedFiles.clear();
        win = new BrowserWindow({
          show: previous ? previous.visible : !desktopRuntime?.initiallyHidden(),
          width: 1500,
          height: 980,
          minWidth: 1000,
          minHeight: 680,
          backgroundColor: currentWindowTheme === 'dark' ? '#090e1a' : '#eef4fc',
          ...(process.platform === 'win32'
            ? {
                titleBarStyle: 'hidden',
                titleBarOverlay: windowControls()
              }
            : {}),
          title: '墨鲤',
          icon: path.join(__dirname, 'ui/assets/icon.png'),
          autoHideMenuBar: true,
          webPreferences: {
            partition: workspace.scope.accountId
              ? 'persist:reignix-workspace-' + path.basename(workspace.scope.directory)
              : 'reignix-workspace-locked',
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
            devTools: !app.isPackaged
          },
          ...previous?.bounds
        });
        const mainWindow = win;
        desktopRuntime?.attach(win);
        desktopHealth.observeWindow(win);
        if (process.platform === 'win32' && nativeTheme) {
          const updateWindowControls = () => {
            if (!mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(windowControls());
          };
          nativeTheme.on('updated', updateWindowControls);
          mainWindow.once('closed', () =>
            nativeTheme.removeListener('updated', updateWindowControls)
          );
        }
        // A cached renderer check cannot grant capture: every audio request crosses the live membership gate.
        win.webContents.session.setPermissionCheckHandler(() => false);
        win.webContents.session.setPermissionRequestHandler(
          (contents, permission, callback, details) => {
            const ownerWin =
              contents === win?.webContents
                ? win
                : contents === harnessFloatWin?.webContents
                  ? harnessFloatWin
                  : null;
            const trusted = () =>
              !isQuitting &&
              !!ownerWin &&
              !ownerWin.isDestroyed() &&
              workspace.scope.identity === windowIdentity &&
              workspace.scope.accountId &&
              !workspace.scope.signal.aborted &&
              desktopSecurity.trustedEntry(contents.getURL(), connection.baseUrl) &&
              details?.isMainFrame === true &&
              desktopSecurity.trustedEntry(details.requestingUrl, connection.baseUrl);
            const allowed =
              permission === 'media' &&
              trusted() &&
              Array.isArray(details?.mediaTypes) &&
              details.mediaTypes.length === 1 &&
              details.mediaTypes[0] === 'audio';
            if (!allowed) return callback(false);
            const identity = {
              token: host.membership.state.token,
              id: host.membership.state.user?.id,
              epoch: host.membership.sessionEpoch
            };
            const stillAuthorized = () =>
              trusted() &&
              identity.token === host.membership.state.token &&
              identity.id === host.membership.state.user?.id &&
              identity.epoch === host.membership.sessionEpoch;
            host.membership
              .assertCreationAllowed()
              .then(async () => {
                if (!stillAuthorized()) return false;
                const granted = !isMac || (await systemPreferences.askForMediaAccess('microphone'));
                return granted && stillAuthorized();
              })
              .then(callback, () => callback(false));
          }
        );
        if (profileMode === 'custom') {
          win.setTitle('墨鲤 · 独立资料目录');
          win.on('page-title-updated', (event) => {
            event.preventDefault();
            mainWindow.setTitle('墨鲤 · 独立资料目录');
          });
        }
        // Closing during the initial navigation rejects loadURL too; it is not a startup failure.
        win.on('closed', () => {
          if (win !== mainWindow) return;
          const quitFromMainWindow = !isQuitting;
          isQuitting = true;
          closeHarnessFloat();
          companion?.dispose();
          win = null;
          if (quitFromMainWindow) app.quit();
        });
        companion = require('./desktop-companion.cjs').createDesktopCompanion({
          BrowserWindow,
          ipcMain,
          session,
          screen,
          Tray,
          Menu,
          app,
          getMainWindow: () => win,
          ensureApplicationTray: !isMac ? desktopRuntime?.ensureCompanionTray : undefined,
          iconPath: isMac ? path.join(__dirname, 'ui/assets/icon.png') : undefined,
          baseUrl: connection.baseUrl,
          petPreferences: (() => {
            try {
              return getPetPreferences();
            } catch (error) {
              console.error('桌宠设置读取失败：' + (error.code || error.message));
              return null;
            }
          })(),
          onOpenPetSettings: () => {
            if (!win || win.isDestroyed()) return;
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
            if (desktopSecurity.trustedEntry(win.webContents.getURL(), connection.baseUrl))
              win.webContents.send('companion-open-pet-settings');
          },
          onError: (e) => {
            if (!isQuitting) console.error('桌面伙伴未显示：' + (e.code || e.message));
          }
        });
        desktopRuntime?.setCompanion(companion);
      }
      const docsHosts = new Set([
        'developers.openai.com',
        'platform.openai.com',
        'platform.claude.com',
        'docs.anthropic.com',
        'api-docs.deepseek.com',
        'platform.deepseek.com',
        'platform.moonshot.cn',
        'platform.moonshot.ai',
        'www.kimi.com',
        'www.kimi.ai',
        'help.aliyun.com',
        'bailian.console.aliyun.com',
        'ai.google.dev',
        'aistudio.google.com',
        'docs.ollama.com',
        'ollama.com',
        'docs.bigmodel.cn',
        'bigmodel.cn',
        'open.bigmodel.cn',
        'docs.siliconflow.cn',
        'cloud.siliconflow.cn',
        'openrouter.ai',
        'ark.volcengine.com',
        'www.volcengine.com',
        'docs.volcengine.com',
        'console.volcengine.com',
        'autodl.art',
        'www.autodl.art',
        'bf.dszyym.com',
        'y5dprsil1i.apifox.cn',
        'www.codewithgpu.com',
        'platform.minimaxi.com',
        'www.minimaxi.com',
        'docs.klingai.com',
        'klingai.com',
        'platform.vidu.com',
        'platform.vidu.cn',
        'app.pixverse.ai',
        'pixverse.ai',
        'www.pixverse.ai',
        'higgsfield.ai',
        'www.higgsfield.company',
        'help.aliyun.com',
        'bailian.aliyun.com',
        'ark.volcengine.com',
        'docs.vidu.com',
        'www.vidu.cn',
        'grsai.com',
        'www.grsai.com',
        'xiaoluo.site',
        'yilai-ai.com'
      ]);
      for (const hostname of [
        'breezeblue.ai',
        'breeze.blue',
        'www.jjwxc.net',
        'jjwxc.net',
        'www.zongheng.com',
        'zongheng.com',
        'www.hongxiu.com',
        'www.xxsy.net',
        'relay.invalid',
        'docs.newapi.pro',
        'platform.minimax.cn',
        'kling.ai',
        'www.runninghub.cn',
        'www.liblib.tv',
        'liblibai-web-static.liblib.cloud',
        'klingai.com',
        'app.klingai.com',
        'www.xiaoyunque.com',
        'chatgpt.com',
        'chat.openai.com',
        'auth.openai.com',
        'jimeng.jianying.com',
        'www.kimi.com',
        'code.kimi.com',
        'antigravity.google',
        'docs.x.ai',
        'docs.dev.runwayml.com',
        'dev.runwayml.com',
        'docs.lumalabs.ai',
        'platform.lumalabs.ai',
        'fal.ai',
        'replicate.com',
        'github.com',
        'qmy27nhsd9.apifox.cn'
      ])
        docsHosts.add(hostname);
      // Explicitly linked public research sources open in the user's browser.
      for (const hostname of [
        'top.baidu.com',
        'www.baidu.com',
        'm.baidu.com',
        'www.bilibili.com',
        'space.bilibili.com',
        'search.bilibili.com',
        'm.bilibili.com',
        'b23.tv',
        'fanqienovel.com',
        'www.fanqienovel.com',
        'www.qidian.com',
        'qidian.com',
        'm.qidian.com',
        'www.qimao.com',
        'qimao.com',
        'weibo.com',
        'www.weibo.com',
        's.weibo.com',
        'm.weibo.cn',
        'www.zhihu.com',
        'zhihu.com',
        'www.toutiao.com',
        'toutiao.com',
        'www.douyin.com',
        'douyin.com',
        'www.xiaohongshu.com',
        'xiaohongshu.com',
        'sspai.com',
        'www.ithome.com',
        'ithome.com',
        'api.bilibili.com',
        'uapis.cn',
        'mp.weixin.qq.com',
        'gitee.com',
        'x.com',
        'www.x.com'
      ])
        docsHosts.add(hostname);
      for (const hostname of [
        'search.zongheng.com',
        'book.zongheng.com',
        'read.zongheng.com',
        'b.faloo.com',
        'wap.faloo.com',
        'wap.jjwxc.net',
        'weixin.sogou.com',
        'www.kuaishou.com',
        'kuaishou.com',
        'www.tiktok.com',
        'tiktok.com',
        'www.reddit.com',
        'reddit.com',
        'www.youtube.com',
        'youtube.com',
        'youtu.be',
        'news.qq.com',
        'new.qq.com',
        'www.thepaper.cn',
        'www.changdupingtai.com',
        'admin.wqxsw.com',
        'cp.zhihu.com',
        'new-media-fx.qimao.com',
        'manage.zhangwenpindu.cn',
        'novelcatch.com'
      ])
        docsHosts.add(hostname);
      function openMainWindow(previous) {
        buildMainWindow(previous);
        const mainWindow = win;
        mainWindow.webContents.setWindowOpenHandler(({ url }) => {
          try {
            const target = new URL(url);
            if (
              target.protocol === 'https:' &&
              !target.username &&
              !target.password &&
              !target.port &&
              (docsHosts.has(target.hostname) || desktopSecurity.publicUpdateHelpUrl(target.href))
            ) {
              void (async () => {
                const open = async () => {
                  if (
                    mainWindow !== win ||
                    mainWindow.isDestroyed() ||
                    workspace.capture().identity !== windowIdentity ||
                    !desktopSecurity.trustedEntry(
                      mainWindow.webContents.getURL(),
                      connection.baseUrl
                    )
                  )
                    throw new Error('原窗口已离开软件页面');
                  await shell.openExternal(
                    desktopSecurity.publicUpdateHelpUrl(target.href) || target.href
                  );
                };
                if (desktopSecurity.freeExternalHelp(target.href)) await open();
                else await host.membership.withCreationPermission(open, { verifyAfter: true });
              })().catch((e) =>
                dialog.showErrorBox(
                  '链接未打开',
                  e.code === 'MEMBERSHIP_REQUIRED'
                    ? publicOperationError(e).message
                    : '当前权限或系统浏览器未能打开此链接，请刷新权限后重试。'
                )
              );
              return { action: 'deny' };
            }
          } catch {}
          dialog.showErrorBox(
            '链接未打开',
            '软件暂未支持直接打开这个地址。可以使用条目旁的复制链接按钮，再到浏览器查看。'
          );
          return { action: 'deny' };
        });
        desktopSecurity.protectNavigation(mainWindow.webContents, connection.baseUrl);
        const mountedScope = workspace.capture();
        const stillCurrent = () => !isQuitting && mainWindow === win && !mainWindow.isDestroyed() &&
          workspace.scope === mountedScope && !mountedScope.signal?.aborted;
        return desktopHealth.loadFirstView(mainWindow, connection.baseUrl, {
          isCurrent: stillCurrent,
          signal: mountedScope.signal,
          onFailure: async (signal) => {
            const { response } = await dialog.showMessageBox(mainWindow, {
              type: 'warning',
              signal,
              title: '首页未能显示',
              message: '本机窗口已重新加载一次，首页仍未显示。',
              buttons: ['重新加载首页', '退出软件'],
              defaultId: 0,
              cancelId: 1
            });
            return response === 0;
          }
        }).then(action => {
          if (action === 'exit' && stillCurrent()) app.quit();
        });
      }
      const hiddenLayouts = new WeakMap();
      revokeWindow = (scope) => {
        if (!win || win.isDestroyed() || windowIdentity !== scope.identity) return;
        closeHarnessFloat();
        hiddenLayouts.set(win, { visible: win.isVisible(), bounds: win.getBounds() });
        win.hide();
      };
      remountWindow = () => {
        const previous = win;
        if (!previous || previous.isDestroyed() || isQuitting) return;
        const layout = hiddenLayouts.get(previous) || {
          visible: previous.isVisible(),
          bounds: previous.getBounds()
        };
        closeHarnessFloat();
        previous.hide();
        setImmediate(() => {
          if (isQuitting || previous !== win || windowIdentity === workspace.scope.identity) return;
          try {
            closeHarnessFloat();
            companion?.dispose();
            desktopRuntime?.dispose();
            const load = openMainWindow(layout);
            if (!previous.isDestroyed()) previous.destroy();
            void load.catch((error) => {
              if (win && !win.isDestroyed() && !isQuitting) {
                dialog.showErrorBox('工作区未能打开', publicOperationError(error).message);
                app.quit();
              }
            });
          } catch (error) {
            dialog.showErrorBox('工作区未能打开', publicOperationError(error).message);
            app.quit();
          }
        });
      };
      await openMainWindow();
    })
    .catch((e) => {
      if (isQuitting) return;
      dialog.showErrorBox('启动失败', publicOperationError(e).message);
      app.quit();
    });
  app.on('window-all-closed', () => {
    if (!isQuitting) app.quit();
  });
}
