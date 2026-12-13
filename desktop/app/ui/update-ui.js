(function () {
  'use strict';
  let current;
  const updateStates = new Set(['available', 'downloading', 'ready']);
  function mount({
    command,
    beforeInstall = async () => {},
    desktop = true,
    checkOnly = false,
    notify = () => {},
    intervalMs = 800,
    refreshIntervalMs = 60_000
  } = {}) {
    current?.dispose();
    const button = document.querySelector('#check-updates'),
      dialog = document.createElement('dialog');
    dialog.className = 'update-dialog';
    dialog.setAttribute('aria-labelledby', 'update-heading');
    dialog.setAttribute('aria-describedby', 'update-message update-schedule');
    dialog.innerHTML =
      '<div class="update-mark" aria-hidden="true">↗</div><h2 id="update-heading">检查更新</h2><div class="update-content"><p class="update-version"></p><p id="update-message" class="update-message" role="status" aria-live="polite"></p><pre class="update-notes"></pre><progress class="update-progress" aria-label="更新下载进度" hidden></progress><p id="update-schedule" class="update-schedule" hidden></p><p class="update-help">更新会保留本机作品和设置。安装前会保存当前编辑，并检查是否有任务正在运行。</p></div><div class="update-actions"><button type="button" data-update-later>稍后更新</button><button type="button" class="primary" data-update-now>立即更新</button></div>';
    document.body.append(dialog);
    const get = (s) => dialog.querySelector(s),
      primary = get('[data-update-now]'),
      later = get('[data-update-later]');
    if (checkOnly) get('.update-help').textContent = '本机开发者版请使用开发者安装包更新。';
    let state = { status: 'idle' },
      checking = null,
      action = null,
      polling = null,
      installing = null,
      deferring = null;
    let autoInstall = false,
      automaticStartup = false,
      disposed = false,
      reminder = null,
      dismissed = false,
      localError = '';
    let releaseStartup;
    const startupReleased = new Promise((resolve) => {
      releaseStartup = resolve;
    });
    const sleep = () => new Promise((resolve) => setTimeout(resolve, intervalMs));
    const otherDialog = () =>
      [...document.querySelectorAll('dialog[open]')].some((d) => d !== dialog);
    const diskImage = () => state.installMode === 'disk_image';
    function draw() {
      const status = state.status,
        hasUpdate = updateStates.has(status),
        scheduled = !!state.deferred,
        productVersion = state.productVersion || state.version;
      if (button) {
        button.classList.toggle('has-update', hasUpdate || scheduled);
        button.title = scheduled
          ? '已安排下次打开时更新，点击查看'
          : hasUpdate
            ? '发现新版本 ' + productVersion + '，点击查看'
            : status === 'failed' || state.installError
              ? '更新检查暂未完成，点击重试'
              : '检查更新';
        button.setAttribute('aria-label', button.title);
      }
      const titles = {
        checking: '正在检查更新',
        available: checkOnly ? '发现新的公开版本' : '发现新版本',
        downloading: '正在下载更新',
        ready: '更新已准备好',
        installing: '正在安装更新',
        unavailable: '暂无适用的 Mac 更新',
        up_to_date: checkOnly ? '公开版本检查完成' : '已经是最新版本',
        failed: '更新暂未完成'
      };
      get('h2').textContent =
        localError || state.installError
          ? '更新暂未完成'
          : automaticStartup && autoInstall && ['downloading', 'ready'].includes(status)
            ? '正在自动更新'
            : titles[status] || '检查更新';
      get('.update-version').textContent = state.currentVersion
        ? '当前版本 ' +
          state.currentVersion +
          (productVersion && productVersion !== state.currentVersion
            ? '  →  ' + productVersion
            : '')
        : '';
      const messages = {
        available:
          '新版已发布' +
          (state.bytes ? '，安装包约 ' + Math.ceil(state.bytes / 1024 / 1024) + ' MB' : '') +
          '。',
        downloading:
          '已下载 ' +
          Math.floor((state.downloadedBytes || 0) / 1024 / 1024) +
          ' / ' +
          Math.ceil((state.bytes || 0) / 1024 / 1024) +
          ' MB，完成后校验更新包。',
        ready: diskImage()
          ? '安装包已校验。打开后请退出 REIGNIX，再把新版拖入「应用程序」。'
          : state.checkError
            ? '已校验上次下载的更新包，可以重启安装；在线检查暂时不可用。'
            : '更新包已校验，可以重启安装。',
        installing: '软件即将关闭并安装新版，请稍候。',
        unavailable: '此芯片架构的 Mac 安装包暂未发布。',
        up_to_date: state.aheadOfPublic
          ? '服务器暂未提供适用于当前安装的更新。'
          : '当前已安装最新公开版本，可以继续创作。',
        checking: '正在连接更新服务器…'
      };
      get('.update-message').textContent =
        localError || state.installError || state.error || messages[status] || '';
      get('.update-notes').textContent = state.notes || '';
      get('.update-notes').hidden = !state.notes;
      const progress = get('progress');
      progress.hidden = status !== 'downloading';
      progress.max = state.bytes || 1;
      progress.value = state.downloadedBytes || 0;
      const schedule = get('.update-schedule');
      schedule.hidden = checkOnly || diskImage() || !(hasUpdate || scheduled || status === 'installing');
      if (diskImage() && !checkOnly)
        get('.update-help').textContent = '安装新版会保留本机作品和设置。退出时会自动保存当前编辑。';
      schedule.textContent =
        automaticStartup && autoInstall
          ? '你上次选择了稍后更新，这次打开将自动下载并安装。'
          : scheduled && !state.deferred.due
            ? '已安排：下次打开软件时自动下载并安装。'
            : scheduled && (status === 'failed' || localError)
              ? '本次未能完成更新。你可以重试，也可以继续使用；更新计划仍会保留。'
              : '选择「稍后更新」后，下次打开软件时会自动下载并安装。';
      primary.textContent = checkOnly
        ? '重新检查'
        : status === 'ready'
          ? (diskImage() ? '打开安装包' : '重启并安装')
          : status === 'failed'
            ? '重试更新'
            : status === 'up_to_date' || status === 'unavailable'
              ? '重新检查'
              : diskImage() ? '下载安装包' : '立即更新';
      primary.disabled =
        ['checking', 'downloading', 'installing'].includes(status) || !!deferring || !desktop;
      later.textContent = checkOnly
        ? '关闭'
        : deferring
          ? '正在保存…'
          : hasUpdate
            ? '稍后更新'
            : status === 'failed' && scheduled
              ? '继续使用'
              : '关闭';
      later.disabled = status === 'installing' || !!deferring;
    }
    function show() {
      if (disposed || dismissed) return;
      if (!dialog.open) dialog.showModal();
      draw();
      if (state.status === 'ready' && autoInstall) void install();
    }
    function hide() {
      autoInstall = false;
      dismissed = true;
      clearInterval(reminder);
      reminder = null;
      dialog.close();
      releaseStartup();
    }
    function announce() {
      if (disposed || dismissed) return;
      if (otherDialog()) {
        if (!reminder)
          reminder = setInterval(() => {
            if (!disposed && !dismissed && !otherDialog()) {
              clearInterval(reminder);
              reminder = null;
              show();
            }
          }, intervalMs);
        return;
      }
      show();
    }
    async function readFailure(error, { visible = false } = {}) {
      let latest;
      try {
        latest = await command('update.status', {});
      } catch {}
      if (disposed) return;
      autoInstall = false;
      localError = error?.message || '更新暂未完成，请稍后重试。';
      state =
        latest && ['ready', 'available', 'downloading', 'failed'].includes(latest.status)
          ? latest
          : { ...state, status: 'failed' };
      draw();
      if (visible) {
        dismissed = false;
        announce();
      }
    }
    async function check({ manual = false, startup = false } = {}) {
      if (disposed || !desktop) return;
      if (manual) {
        dismissed = false;
        localError = '';
        show();
      }
      if (checking) return checking;
      // Do not reset an active transfer or discard a verified cached package.
      if (!startup && ['downloading', 'ready', 'installing'].includes(state.status)) {
        draw();
        return state;
      }
      const previousVersion = state.version;
      state = { ...state, status: 'checking', error: null };
      draw();
      checking = (async () => {
        try {
          const result = await command(startup ? 'update.startup' : 'update.check', {});
          if (disposed) return;
          state = result;
          localError = '';
          if (startup) {
            automaticStartup = !diskImage() && state.startupAction === 'auto_install' && state.autoInstall === true;
            autoInstall = automaticStartup;
          }
          draw();
          if (checkOnly) return state;
          if (updateStates.has(state.status)) {
            if (state.version !== previousVersion) dismissed = false;
            if (manual || automaticStartup || state.startupAction !== 'deferred') announce();
            if (state.status === 'downloading') void watch();
          } else if (
            (state.status === 'failed' && (manual || (startup && state.deferred?.due))) ||
            (startup && state.installError)
          ) {
            autoInstall = false;
            announce();
          }
        } catch (error) {
          await readFailure(error);
          if (disposed) return;
          // A passive connection failure belongs in the update control, not over the workspace.
          if (manual || (startup && (state.deferred?.due || state.installError))) announce();
        } finally {
          checking = null;
          if (startup && !dialog.open && !reminder && !autoInstall) releaseStartup();
        }
        return state;
      })();
      return checking;
    }
    async function install() {
      if (installing) return installing;
      if (!autoInstall || disposed || deferring) return;
      if (otherDialog()) {
        announce();
        return;
      }
      installing = (async () => {
        try {
          if (diskImage()) {
            primary.disabled = true;
            await command('update.install', {
              version: state.version,
              sha256: state.packageSha256,
              automatic: false
            });
            if (!disposed) hide();
            return;
          }
          try {
            await beforeInstall();
          } catch (error) {
            // Preserve the user's prior next-start decision, but do not repeat a
            // failed save automatically when this renderer is reloaded.
            if (automaticStartup && state.deferred && state.version) {
              try {
                state = await command('update.defer', { version: state.version });
              } catch (scheduleError) {
                error = new Error(error.message + '；更新安排未能保存：' + scheduleError.message);
              }
            }
            throw error;
          }
          if (!autoInstall || disposed || deferring) return;
          state = { ...state, status: 'installing', installError: null, error: null };
          localError = '';
          draw();
          await command('update.install', {
            version: state.version,
            sha256: state.packageSha256,
            automatic: automaticStartup === true
          });
        } catch (error) {
          await readFailure(error, { visible: true });
        } finally {
          installing = null;
          if (!disposed && diskImage()) draw();
        }
      })();
      return installing;
    }
    async function watch() {
      if (polling) return polling;
      polling = (async () => {
        try {
          while (!disposed && state.status === 'downloading') {
            await sleep();
            if (disposed) return;
            const latest = await command('update.status', {});
            if (disposed) return;
            state = latest;
            if (automaticStartup && state.autoInstall !== true) autoInstall = false;
            draw();
          }
          if (disposed) return;
          if (state.status === 'ready') {
            if (autoInstall) announce();
            else
              notify(
                state.deferred
                  ? '更新已下载并校验，将在下次打开软件时安装。'
                  : diskImage()
                    ? '安装包已下载并校验，点击「检查更新」即可打开。'
                    : '更新已下载并校验，点击左下角“检查更新”即可安装。'
              );
          } else if (state.status === 'failed') {
            const wasAutomatic = autoInstall;
            autoInstall = false;
            draw();
            if (wasAutomatic) {
              dismissed = false;
              announce();
            }
          }
        } catch (error) {
          await readFailure(error, { visible: autoInstall });
        } finally {
          polling = null;
        }
      })();
      return polling;
    }
    async function act() {
      if (action || deferring || disposed || !desktop) return;
      if (checkOnly) return check({ manual: true });
      action = (async () => {
        try {
          localError = '';
          automaticStartup = false;
          if (!['available', 'ready'].includes(state.status)) {
            await check({ manual: true });
            if (disposed || !['available', 'ready'].includes(state.status)) return;
          }
          if (state.status === 'ready') {
            autoInstall = true;
            await install();
            return;
          }
          autoInstall = !diskImage();
          state = await command('update.download', {});
          if (disposed) return;
          draw();
          if (state.status === 'downloading') void watch();
          else if (state.status === 'ready') await install();
        } catch (error) {
          await readFailure(error, { visible: true });
        } finally {
          action = null;
        }
      })();
      return action;
    }
    async function defer() {
      if (deferring || disposed || state.status === 'installing') return;
      if (checkOnly || diskImage() || (!updateStates.has(state.status) && !state.deferred) || !state.version) {
        hide();
        return;
      }
      autoInstall = false;
      deferring = (async () => {
        try {
          const result = await command('update.defer', { version: state.version });
          if (disposed) return;
          state = result;
          localError = '';
          hide();
          notify('已安排：下次打开软件时自动下载并安装更新。');
        } catch (error) {
          if (!disposed) {
            localError = '未能保存稍后更新的安排：' + (error?.message || '请重试。');
            draw();
          }
        } finally {
          deferring = null;
          if (!disposed) draw();
        }
      })();
      draw();
      return deferring;
    }
    primary.onclick = () => void act();
    later.onclick = () => void defer();
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      void defer();
    });
    if (button) button.onclick = () => void check({ manual: true });
    draw();
    const refresh = desktop && !checkOnly && refreshIntervalMs > 0
      ? setInterval(() => {
          if (document.hidden || checking || action || deferring || installing || dialog.open || reminder)
            return;
          void check();
        }, refreshIntervalMs)
      : null;
    current = {
      check,
      open: () => check({ manual: true }),
      dispose() {
        disposed = true;
        autoInstall = false;
        clearInterval(reminder);
        clearInterval(refresh);
        dialog.remove();
        releaseStartup();
        if (button) button.onclick = null;
      },
      getState: () => ({ ...state }),
      dialog,
      startupReleased
    };
    current.startup = desktop ? check({ startup: true }) : Promise.resolve(state);
    if (!desktop) releaseStartup();
    return current;
  }
  window.SJUpdates = { mount, open: () => current?.open(), dispose: () => current?.dispose() };
})();
