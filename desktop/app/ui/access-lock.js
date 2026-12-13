(function (global) {
  'use strict';
  // This is presentation and early feedback only. Host and server authorize
  // every operation independently; the renderer never grants a permission.
  // Installation is a desktop-only recovery action. The trusted main-frame IPC
  // still performs busy, signature and package checks; Host HTTP stays closed.
  const BOOT_READS = [
    'app.state',
    'membership.status',
    'membership.register',
    'membership.login',
    'membership.auth.options',
    'membership.auth.code',
    'membership.auth.resetPassword',
    'membership.auth.applyAdminReset',
    'membership.auth.changePassword',
    'membership.auth.verifyEmail',
    'membership.logout',
    'membership.heartbeat',
    'update.status',
    'update.check',
    'update.startup',
    'update.defer',
    'update.download',
    'update.install'
  ];
  let allowed = new Set(BOOT_READS),
    protectedArguments = [],
    status = null,
    command = null,
    configured = false,
    refreshing = null,
    revision = 0,
    promptOpen = false;
  const marked = new Map(),
    fields = new Map();
  const message =
    '小说公开榜单可直接浏览；共享自媒体榜单与搜索需先登录。创作、编辑、导入导出及保存资料需要有效使用权限。';
  const safeRegions =
    '#agent-access-settings,.membership-page,.activation-dialog,.update-dialog,#membership-lock-dialog,#membership-lock-banner,#membership-account-dialog';
  const safeControls =
    '[data-access-view],[data-route],[data-project],[data-assistant-tab],[data-knowledge-skill],[data-close-modal],[data-request-cancel],[data-job-cancel],[data-wr-action="cancel"],#project-select,#assistant-project,#agent-project-select,#history-btn,#assistant-toggle,#assistant-fold,#assistant-restore,#assistant-cancel,#check-updates,#overview-writing-link';
  const viewActions = new Set([
    'continue',
    'projects',
    'agent',
    'project-context',
    'refresh-writing-results',
    'refresh-media-results',
    'open-data',
    'open-exports'
  ]);
  function verifiedAccount() {
    return status?.loggedIn && status.user && !status.user.disabled &&
      !status.offlineWorkspaceRead && status.permissionsVerified !== false;
  }
  function canConfigureModels() {
    return Boolean(verifiedAccount() && (!status.offline || status.grace === true) &&
      status.user.permissions?.create === true && (!status.user.expiresAt ||
        Date.parse(status.user.expiresAt) > Date.now() || ['admin', 'developer'].includes(status.user.role)));
  }
  function canUse() {
    const card = status?.user?.creditModels;
    return canConfigureModels() || Boolean(verifiedAccount() && !status.offline &&
      card?.until > Date.now() && card.ids?.length > 0);
  }
  function permittedControl(node) {
    if (!node || node.closest(safeRegions) || node.matches(safeControls)) return true;
    if (node.matches('summary,a[href^="#"]')) return true;
    if (node.dataset.action && viewActions.has(node.dataset.action)) return true;
    return false;
  }
  function banner() {
    let bar = document.getElementById('membership-lock-banner');
    if (!bar) {
      const shell = document.querySelector('.shell'),
        top = shell?.querySelector('.topbar');
      if (!shell || !top) return;
      bar = document.createElement('section');
      bar.id = 'membership-lock-banner';
      bar.className = 'membership-lock-banner';
      bar.setAttribute('aria-live', 'polite');
      const label = document.createElement('span'),
        action = document.createElement('button');
      label.className = 'membership-lock-label';
      action.type = 'button';
      action.onclick = () => void (status?.offline ? refresh() : openAccount());
      bar.append(label, action);
      top.after(bar);
    }
    bar.hidden = canUse();
    const text = !configured
      ? '正在核验账号权限，可先浏览小说公开榜单与使用手册。'
      : status?.loginExpired
        ? '登录已过期，权限未变 · 请重新登录后继续'
        : status?.offlineWorkspaceRead === true
          ? '断网期间可阅读本账号已保存的作品。联网后可继续编辑。'
          : status?.offline
          ? status?.grace
            ? '账号服务器暂时不可用 · 本地功能继续使用最近一次已验证权限'
            : '暂时无法验证账号权限，可先浏览小说公开榜单与使用手册。'
          : status?.loggedIn
            ? '当前账号未开通或已到期 · 小说公开榜单与手册可浏览'
            : '访客模式 · 小说公开榜单与手册可浏览，登录后使用共享搜索';
    const label = bar.querySelector('.membership-lock-label');
    if (label.textContent !== text) label.textContent = text;
    const action = bar.querySelector('button');
    const actionText = status?.loginExpired
      ? '重新登录'
      : status?.offline
        ? status?.grace
          ? '查看账号'
          : '重试验证'
        : status?.loggedIn
          ? '查看使用权限'
          : '登录';
    if (action.textContent !== actionText) action.textContent = actionText;
    action.hidden = !configured;
  }
  function paint(roots = null) {
    const locked = !canUse();
    document.body?.classList.toggle('membership-readonly', locked);
    banner();
    for (const [node, previous] of marked) {
      if (!node.isConnected || !locked || permittedControl(node)) {
        node.classList.remove('membership-action-locked');
        if (node.getAttribute('aria-disabled') === 'true') {
          if (previous.aria === null) node.removeAttribute('aria-disabled');
          else node.setAttribute('aria-disabled', previous.aria);
        }
        if (node.title === message) node.title = previous.title;
        marked.delete(node);
      }
    }
    for (const [node, previous] of fields) {
      if (!node.isConnected || !locked || permittedControl(node)) {
        if (node.readOnly === true) node.readOnly = previous;
        fields.delete(node);
      }
    }
    if (!locked) return;
    const controls = 'button,a[href],input,textarea,select,[contenteditable="true"]';
    const candidates = roots
      ? [
          ...new Set(
            roots.flatMap((root) => [
              ...(root.matches?.(controls) ? [root] : []),
              ...root.querySelectorAll(controls)
            ])
          )
        ]
      : document.querySelectorAll(controls);
    for (const node of candidates) {
      if (permittedControl(node)) continue;
      if (!marked.has(node))
        marked.set(node, { aria: node.getAttribute('aria-disabled'), title: node.title });
      node.classList.add('membership-action-locked');
      if (node.getAttribute('aria-disabled') !== 'true') node.setAttribute('aria-disabled', 'true');
      if (node.title !== message) node.title = message;
      if (
        node.matches(
          'textarea,input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([type="button"]):not([type="submit"])'
        )
      ) {
        if (!fields.has(node)) fields.set(node, node.readOnly);
        if (!node.readOnly) node.readOnly = true;
      }
    }
  }
  function setStatus(next) {
    status = next;
    configured = true;
    revision++;
    paint();
    global.dispatchEvent(
      new CustomEvent('sj-access-changed', {
        detail: {
          canUse: canUse(),
          loggedIn: !!status?.loggedIn,
          accountId: status?.loggedIn ? status.user?.id || null : null
        }
      })
    );
  }
  function observe(name, result) {
    if (name === 'app.state' && Array.isArray(result?.membershipPolicy?.allowedWithoutMembership)) {
      allowed = new Set([...BOOT_READS, ...result.membershipPolicy.allowedWithoutMembership]);
      protectedArguments = result.membershipPolicy.protectedArguments || [];
    }
    if (['membership.status', 'membership.login'].includes(name))
      setStatus(result);
    if (['membership.logout', 'membership.auth.changePassword'].includes(name))
      setStatus({ loggedIn: false });
  }
  function rejected(error) {
    if (
      [
        'MEMBERSHIP_REQUIRED',
        'LOGIN_REQUIRED',
        'SESSION_EXPIRED',
        'SESSION_CHANGED',
        'SESSION_DECRYPT',
        'MEMBERSHIP_NETWORK'
      ].includes(error?.code)
    ) {
      setStatus({
        ...status,
        ...(['LOGIN_REQUIRED', 'SESSION_EXPIRED'].includes(error.code)
          ? { loggedIn: false, user: null }
          : {}),
        offline: error.code === 'MEMBERSHIP_NETWORK',
        permissionsVerified: false
      });
      if (error.code === 'MEMBERSHIP_REQUIRED') void refresh();
    }
  }
  function assertCommand(name, args = {}) {
    if (name === 'assistant.approvals.respond' && args.decision === 'deny') return;
    const parameterAction = protectedArguments.some(
      (rule) =>
        rule.command === name &&
        (rule.condition === 'truthy' ? Boolean(args?.[rule.argument]) :
          rule.condition === 'equals' ? args?.[rule.argument] === rule.value : true)
    );
    if (configured && !canUse() && (!allowed.has(name) || parameterAction)) {
      const e = new Error(message);
      e.code = 'MEMBERSHIP_REQUIRED';
      throw e;
    }
  }
  async function refresh() {
    if (!command) return;
    if (refreshing) return refreshing;
    const own = revision;
    refreshing = (async () => {
      try {
        const next = await command('membership.status', {});
        if (revision === own) setStatus(next);
        return next;
      } catch (e) {
        if (revision === own) setStatus({ ...status, offline: true, permissionsVerified: false });
        return null;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }
  async function openAccount() {
    // Keep an unsaved manuscript in place when entitlement expires during editing.
    // Authentication must never require an unauthorized save or discarding a draft.
    if (!global.hasUnsavedState?.()) {
      document.querySelector('[data-route="membership"]')?.click();
      return;
    }
    let dialog = document.getElementById('membership-account-dialog');
    if (dialog) {
      if (!dialog.open) dialog.showModal();
      return;
    }
    dialog = document.createElement('dialog');
    dialog.id = 'membership-account-dialog';
    dialog.setAttribute('aria-label', '账号与权限');
    const close = document.createElement('button'),
      content = document.createElement('div');
    close.textContent = '关闭，保留当前编辑';
    close.type = 'button';
    close.onclick = () => {
      dialog.close();
      dialog.remove();
    };
    dialog.append(close, content);
    document.body.append(dialog);
    dialog.showModal();
    await global.SJMembershipUI.render(content, {
      command,
      onError: (e) => {
        rejected(e);
      }
    });
  }
  async function showLocked() {
    if (promptOpen) return;
    promptOpen = true;
    try {
      let dialog = document.getElementById('membership-lock-dialog');
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'membership-lock-dialog';
        dialog.setAttribute('aria-label', '功能已锁定');
        const heading = document.createElement('h2'),
          info = document.createElement('p'),
          qr = document.createElement('img'),
          feedback = document.createElement('p'),
          actions = document.createElement('div'),
          account = document.createElement('button'),
          retry = document.createElement('button'),
          close = document.createElement('button');
        heading.textContent = '🔒 功能已锁定';
        info.textContent = message;
        qr.src = 'assets/admin-contact.png';
        qr.alt = '联系管理员开通权限的二维码';
        feedback.className = 'membership-lock-feedback';
        feedback.setAttribute('role', 'status');
        actions.className = 'membership-actions';
        account.textContent = '打开用户与会员';
        account.type = retry.type = close.type = 'button';
        account.onclick = () => {
          dialog.close();
          void openAccount();
        };
        retry.textContent = '已开通，刷新权限';
        retry.onclick = async () => {
          retry.disabled = true;
          try {
            await refresh();
            if (canUse()) dialog.close();
            else
              feedback.textContent = status?.offline
                ? '无法连接服务器，请恢复网络后重试。'
                : '尚未取得使用权限，请登录或联系管理员开通。';
          } finally {
            retry.disabled = false;
          }
        };
        close.textContent = '继续只读浏览';
        close.onclick = () => dialog.close();
        actions.append(account, retry, close);
        dialog.append(heading, info, qr, feedback, actions);
        document.body.append(dialog);
      }
      const needsLogin = !status?.loggedIn || status?.loginExpired;
      dialog.querySelector('h2').textContent = needsLogin ? '请先登录' : '此操作需要使用权限';
      dialog.querySelector('p').textContent = needsLogin
        ? '登录后即可核对原有权限。已开通账号重新登录不会要求重复开通，当前作品和草稿保持不变。'
        : message;
      dialog.querySelector('img').hidden = needsLogin;
      dialog.querySelector('.membership-actions button').textContent = needsLogin
        ? '去登录'
        : '查看使用权限';
      if (!dialog.open) dialog.showModal();
    } finally {
      promptOpen = false;
    }
  }
  function block(event, node) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click' || event.type === 'submit' || event.type === 'keydown')
      void showLocked();
  }
  document.addEventListener(
    'click',
    (event) => {
      if (canUse()) return;
      const node = event.target.closest?.(
        'button,a[href],input[type="checkbox"],input[type="radio"]'
      );
      if (node && !permittedControl(node)) block(event, node);
    },
    true
  );
  document.addEventListener(
    'submit',
    (event) => {
      if (!canUse() && !event.target.closest(safeRegions)) block(event, event.target);
    },
    true
  );
  document.addEventListener(
    'beforeinput',
    (event) => {
      if (!canUse() && !permittedControl(event.target)) block(event, event.target);
    },
    true
  );
  document.addEventListener(
    'pointerdown',
    (event) => {
      if (canUse() || event.target.closest?.(safeRegions)) return;
      const node = event.target.closest?.(
        'button[disabled].membership-action-locked,input[readonly].membership-action-locked,textarea[readonly].membership-action-locked,select,input[type="range"],input[type="file"],#canvas-container'
      );
      if (node && !permittedControl(node)) {
        block(event, node);
        // Native disabled buttons do not emit click. Explain the account lock
        // on pointerdown while leaving the underlying operation disabled.
        if (node.matches('button[disabled],input[readonly],textarea[readonly],#canvas-container'))
          void showLocked();
      }
    },
    true
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (canUse()) return;
      const node = event.target;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        block(event, node);
        return;
      }
      if (permittedControl(node)) return;
      if (
        node.matches?.('select,[contenteditable="true"]') ||
        (event.key === 'Enter' && node.matches?.('input,textarea'))
      )
        block(event, node);
    },
    true
  );
  document.addEventListener(
    'drop',
    (event) => {
      if (!canUse() && !event.target.closest?.(safeRegions)) block(event, event.target);
    },
    true
  );
  let scheduled = false;
  const addedRoots = new Set();
  new MutationObserver((records) => {
    for (const record of records || [])
      for (const node of record.addedNodes || []) if (node.nodeType === 1) addedRoots.add(node);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const roots = [...addedRoots].filter((node) => node.isConnected);
      addedRoots.clear();
      paint(roots);
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
  global.addEventListener('focus', () => {
    if (configured) void refresh();
  });
  global.SJAccess = {
    accountId: () => (status?.loggedIn ? status.user?.id || null : null),
    user: () => (status?.loggedIn ? status.user || null : null),
    offlineWorkspaceRead: () => (status ? status.offlineWorkspaceRead === true : null),
    canManageUsers: () =>
      Boolean(
        canUse() &&
          !status.offline &&
          status.user?.role === 'developer' &&
          status.user.permissions?.admin
      ),
    canUse,
    canConfigureModels,
    observe,
    rejected,
    assertCommand,
    showLocked,
    refresh,
    paint,
    configure(value) {
      command = value.command;
      return refresh();
    }
  };
  setInterval(() => {
    if (configured) void refresh();
  }, 15000);
})(window);
