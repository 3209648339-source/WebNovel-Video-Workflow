(function () {
  'use strict';
  if (document.currentScript?.hasAttribute('data-desktop-entry')) {
    document.documentElement.dataset.desktopSession = 'pending';
    // Workspace shortcuts must never open a command palette or save a draft over login.
    document.addEventListener('keydown', (event) => {
      if (document.documentElement.dataset.desktopSession === 'ready' || !(event.ctrlKey || event.metaKey)) return;
      if (['k', 's'].includes(event.key.toLowerCase())) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }
  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const date = (s) => esc(new Date(s).toLocaleString());
  const managed = (u) => u && ['admin', 'developer'].includes(u.role);
  const planNames = {
    free: '免费账号',
    trial: '七天免费试用',
    monthly: '一个月使用期',
    annual: '一年使用期',
    lifetime: '永久会员'
  };
  const defaultDays = { trial: 7, monthly: 30, annual: 365 };
  const planIds = ['trial', 'monthly', 'annual', 'lifetime', 'free'];
  const defaultOption = { monthly: '一个月使用期', annual: '一年使用期', lifetime: '永久使用期' };

  function planCopy(catalog, id) {
    if (!Object.hasOwn(planNames, id)) id = 'free';
    const value = catalog?.schemaVersion === 1 && Array.isArray(catalog.plans)
      ? catalog.plans.find((plan) => plan?.id === id)
      : null;
    return {
      label: typeof value?.label === 'string' && value.label.trim() && value.label.length <= 32
        ? value.label : planNames[id],
      description: typeof value?.description === 'string' && value.description.length <= 120
        ? value.description : '',
      days: Object.hasOwn(defaultDays, id)
        ? Number.isInteger(value?.durationDays) && value.durationDays > 0 && value.durationDays <= 3650
          ? value.durationDays : defaultDays[id]
        : null
    };
  }

  const emailField = (value = '', fixed = false) =>
    `<label>邮箱<input name="email" type="email" autocomplete="email" maxlength="254" value="${esc(value)}" required${fixed ? ' readonly' : ''}></label>`;
  const glyph = (name, fallback = '') => window.MoliIcons?.svg(name, 16) || fallback;
  const passwordField = (label, name, kind) =>
    `<div class="membership-password"><label>${label}<input name="${name}" type="password" autocomplete="${kind}" ${kind === 'new-password' ? 'minlength="12"' : ''} maxlength="128" required></label><button type="button" data-password-toggle aria-label="显示${label}" aria-pressed="false">${glyph('eye', '显示')}</button></div>`;
  const codeField = (label, name, purpose) =>
    `<div class="membership-code"><label>${label}<input name="${name}" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required></label><button type="button" data-member-code="${purpose}">发送${label}</button></div>`;
  const submit = (label) => `<button type="submit" class="primary">${label}</button>`;
  const back = '<button type="button" data-member-mode="password">返回登录</button>';

  function signInForms() {
    return `<form id="member-login" data-auth-form="password">
        <h2>欢迎归来</h2><p class="login-sub">回到你的案头，续写未完的故事</p>
        <label>账号 / 邮箱<span class="login-input-icon" aria-hidden="true">${glyph('mail')}</span><input name="username" autocomplete="username" maxlength="254" required></label>
        <div class="login-password-field">
          <button type="button" class="login-forgot" data-member-mode="reset">忘记密码？</button>
          ${passwordField('密码', 'password', 'current-password')}
          <span class="login-input-icon" aria-hidden="true">${glyph('lock')}</span>
        </div>
        <label class="login-remember"><input name="rememberDevice" type="checkbox" checked>自动记住此设备登录</label>
        ${submit('进入创作空间')}
        <p class="login-register">还没有账号？ <button type="button" data-member-mode="register">立即注册</button></p>
      </form>
      <form data-auth-form="register" hidden>
        <h2>创建账号</h2>
        <p data-registration-status role="status">正在确认注册服务状态…</p>
        <fieldset data-registration-fields disabled>
          ${emailField()}${codeField('邮箱验证码', 'emailCode', 'register-email')}
          ${passwordField('新密码', 'password', 'new-password')}
          <small>新密码需要 12–128 个字符。</small>
          <div class="membership-actions">${submit('注册账号')}</div>
        </fieldset>
        <div class="membership-actions">${back}</div>
      </form>
      <form data-auth-form="reset" hidden>
        <h2>找回密码</h2>
        <p data-email-status role="status">正在确认邮件服务状态…</p>
        <fieldset data-email-fields disabled>
          ${emailField()}${codeField('邮箱验证码', 'code', 'reset')}
          ${passwordField('新密码', 'newPassword', 'new-password')}
          <small>新密码需要 12–128 个字符。</small>
          <div class="membership-actions">${submit('重设密码')}</div>
        </fieldset>
        <div class="membership-actions"><button type="button" data-member-mode="admin-reset">使用管理员重置码</button>${back}</div>
      </form>
      <form data-auth-form="admin-reset" hidden>
        <h2>使用管理员重置码</h2>
        <label>账号<input name="username" autocomplete="username" required maxlength="254"></label>
        <label>管理员一次性重置码<input name="code" autocomplete="off" maxlength="24" required></label>
        ${passwordField('新密码', 'newPassword', 'new-password')}
        <small>新密码需要 12–128 个字符。</small>
        <div class="membership-actions">${submit('重设密码')}${back}</div>
      </form>`;
  }

  function accountSecurity(user) {
    const defaultEmail = user.email || (user.username?.includes('@') ? user.username : '');
    return `<details class="console-utility membership-account-security"><summary>账号安全</summary>
      <form data-auth-form="change">
        ${passwordField('当前密码', 'currentPassword', 'current-password')}
        ${passwordField('新密码', 'newPassword', 'new-password')}
        <small>新密码需要 12–128 个字符。修改成功后需要重新登录。</small>
        <div class="membership-actions">${submit('修改密码')}</div>
      </form>
      ${
        user.email
          ? `<p>已验证邮箱 ${esc(user.email)}</p>`
          : defaultEmail
            ? `<form data-auth-form="verify" data-email-auth hidden>
        <p>验证邮箱后，可使用邮箱验证码登录和找回密码。</p>
        ${emailField(defaultEmail, true)}${codeField('邮箱验证码', 'code', 'verify-email')}
        <div class="membership-actions">${submit('验证邮箱')}</div>
      </form>`
            : '<p>旧用户名账号请使用原账号密码登录，忘记密码可请管理员重置。</p>'
      }
    </details>`;
  }

  function mountAuth(page, { command, invoke, inform, alive, rerender, loggedIn }) {
    const forms = [...page.querySelectorAll('[data-auth-form]')];
    const modes = [...page.querySelectorAll('[data-member-mode]')];
    const byMode = (mode) => forms.find((form) => form.dataset.authForm === mode);
    let busy = false;
    const revealPassword = (button, visible) => {
      const input = button.parentElement.querySelector('input');
      const start = input.selectionStart, end = input.selectionEnd, direction = input.selectionDirection;
      input.type = visible ? 'text' : 'password';
      if (start !== null && end !== null) input.setSelectionRange(start, end, direction || 'none');
      button.setAttribute('aria-pressed', String(visible));
      const action = visible ? '隐藏' : '显示';
      button.innerHTML = glyph(visible ? 'eyeOff' : 'eye', action);
      button.setAttribute('aria-label', action + input.labels[0].firstChild.textContent);
    };
    function openMode(nextMode, address) {
      const visible = forms.find((form) => !form.hidden);
      const previous =
        address || visible?.elements.email?.value || visible?.elements.username?.value || '';
      const target = byMode(nextMode);
      if (!target) return;
      if (visible && visible !== target) {
        visible.reset();
        for (const button of visible.querySelectorAll(
          '[data-password-toggle][aria-pressed="true"]'
        ))
          revealPassword(button, false);
      }
      for (const form of forms) form.hidden = form !== target;
      for (const button of modes)
        if (button.hasAttribute('aria-pressed'))
          button.setAttribute('aria-pressed', String(button.dataset.memberMode === nextMode));
      const input = target.elements.email || target.elements.username;
      if (input && previous) input.value = previous;
      input?.focus();
    }
    async function run(action) {
      if (busy || !alive()) return;
      busy = true;
      const controls = [
        ...page.querySelectorAll('[data-auth-form] button, [data-member-mode]')
      ].map((node) => [node, node.disabled]);
      controls.forEach(([node]) => {
        node.disabled = true;
      });
      try {
        await invoke(action);
      } finally {
        busy = false;
        controls.forEach(([node, disabled]) => {
          node.disabled = disabled;
        });
      }
    }
    for (const button of modes) button.onclick = () => openMode(button.dataset.memberMode);
    for (const button of page.querySelectorAll('[data-password-toggle]')) {
      button.onpointerdown = (event) => {
        if (document.activeElement === button.parentElement.querySelector('input')) event.preventDefault();
      };
      button.onclick = () => revealPassword(button, button.getAttribute('aria-pressed') !== 'true');
    }
    for (const button of page.querySelectorAll('[data-member-code]'))
      button.onclick = () =>
        run(async () => {
          const { purpose, form } = { purpose: button.dataset.memberCode, form: button.form };
          const email = form.elements.email;
          if (!email.reportValidity()) return;
          await command('membership.auth.code', { purpose, email: email.value });
          inform(
            purpose === 'reset'
              ? '如果该邮箱已验证，验证码将发到邮箱。也可以检查垃圾邮箱。'
              : '已提交邮箱验证码请求，请查看邮箱和垃圾邮箱。'
          );
          const input = button.parentElement.querySelector('input');
          if (alive()) input.focus();
        });
    for (const form of forms)
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        return run(async () => {
          const mode = form.dataset.authForm;
          const data = new FormData(form);
          const email = data.get('email');
          if (mode === 'password') {
            const username = data.get('username').trim();
            const login = await command('membership.login', {
              username,
              password: data.get('password'),
              rememberDevice: data.has('rememberDevice')
            });
            if (!alive()) return;
            form.reset();
            await rerender();
            await window.SJActivation?.show(login);
            return;
          }
          if (mode === 'register') {
            if (form.querySelector('fieldset').disabled) return;
            const password = data.get('password');
            const result = await command('membership.register', {
              email,
              password,
              emailCode: data.get('emailCode')
            });
            if (!alive()) return;
            openMode('password', email);
            inform(result.message || '注册成功，请登录。');
            return;
          }
          if (mode === 'verify') {
            await command('membership.auth.verifyEmail', { email, code: data.get('code') });
            if (alive()) await rerender('邮箱已验证。');
            return;
          }
          const newPassword = data.get('newPassword');
          if (mode === 'change') {
            await command('membership.auth.changePassword', {
              currentPassword: data.get('currentPassword'),
              newPassword
            });
            if (alive()) await rerender('密码已修改，请用新密码重新登录。');
            return;
          }
          const username = data.get('username');
          const code = data.get('code');
          if (mode === 'reset')
            await command('membership.auth.resetPassword', { email, code, newPassword });
          if (mode === 'admin-reset')
            await command('membership.auth.applyAdminReset', { username, code, newPassword });
          if (!alive()) return;
          openMode('password', email || username);
          inform('密码已重设，请用新密码登录。');
        });
      });
    if (loggedIn && !page.querySelector('[data-email-auth]')) return;
    Promise.resolve()
      .then(() => command('membership.auth.options', {}))
      .then((options) => {
        if (!alive()) return;
        const canEmail = options?.emailCode === true;
        for (const node of page.querySelectorAll('[data-email-auth]')) node.hidden = !canEmail;
        const registration = page.querySelector('[data-registration-fields]');
        if (registration) {
          const ready = options?.verifiedRegistration === true && canEmail;
          registration.disabled = !ready;
          registration.hidden = !ready;
          const status = page.querySelector('[data-registration-status]');
          status.textContent = ready ? '' : '暂时无法注册，请稍后再试。';
        }
        const emailFields = page.querySelector('[data-email-fields]');
        if (emailFields) {
          emailFields.disabled = !canEmail;
          emailFields.hidden = !canEmail;
          page.querySelector('[data-email-status]').textContent = canEmail
            ? ''
            : '邮箱验证暂不可用。';
        }
      })
      .catch(() => {
        if (!alive()) return;
        for (const node of page.querySelectorAll('[data-registration-status], [data-email-status]'))
          node.textContent = '暂时无法确认服务器状态，请稍后重试。';
      });
  }

  function userMarkup(status) {
    const user = status.loggedIn ? status.user : null;
    if (!user) return `<div class="membership-page login-stage">
      <div class="login-sheet">
        <aside class="login-art" aria-label="墨鲤">
          <img class="login-illustration" src="assets/moli-login-art.webp" alt="">
          <div class="login-art-top"><strong><img src="assets/icon.png" alt="">墨鲤</strong><span>拾光著境</span></div>
          <div class="login-art-verse"><strong>执笔成篇</strong><strong>光影自生</strong>
          <b>落字成境，推镜入画</b><small>你的灵感，在此长成完整的故事</small></div>
        </aside>
        <section class="login-form-pane" aria-label="墨鲤账号">${signInForms()}
          <p class="membership-feedback" role="status">${esc(status.error || '')}</p>
        </section>
      </div></div>`;
    const role = { developer: '软件开发者', admin: '管理员' }[user?.role] || '普通用户';
    const plan = planCopy(status.planCatalog, user?.plan);
    const label = typeof MoliCreditCatalog !== 'undefined' && MoliCreditCatalog.memberLabel(user);
    const membership = label || (user?.active ? '会员有效' : '尚未开通或已到期');
    const tier = user.creditModels?.tier;
    const connection = status.offlineWorkspaceRead === true
      ? '离线凭据有效 · 本机作品只读'
      : status.offline || status.permissionsVerified === false
        ? '暂时无法验证权限'
        : '已登录';
    return `<div class="membership-page personal-account">
      <header class="personal-account-heading">
        <h1>用户</h1>
        <p>查看当前账号的积分月卡、软件权益和有效期。</p>
      </header>
      <div class="personal-account-grid">
        ${
          user
            ? `<section class="membership-card">
          <h2>账号资料</h2>
          <dl class="personal-account-facts">
            <div><dt>账号</dt><dd>${esc(user.username)}</dd></div>
            <div><dt>登录状态</dt><dd>${connection}</dd></div>
            ${status.offlineWorkspaceRead && status.offlineWorkspaceExpiresAt ? `<div><dt>离线凭据到期</dt><dd>${date(status.offlineWorkspaceExpiresAt)}</dd></div>` : ''}
            <div><dt>身份</dt><dd>${role}</dd></div>
            ${user.createdAt ? `<div><dt>注册时间</dt><dd>${date(user.createdAt)}</dd></div>` : ''}
          </dl>
          <div class="membership-actions"><button type="button" data-member-action="refresh">刷新权限</button><button type="button" data-member-action="logout">退出登录</button></div>
          <p class="membership-feedback" role="status">${esc(status.error || '')}</p>
        </section>`
            : ''
        }
        <section class="membership-card personal-account-member">
          <div class="personal-account-member-heading"><h2>会员状态</h2><span class="badge">${user ? membership : '未登录'}</span></div>
          ${
            user
              ? `<dl class="personal-account-facts">
            <div><dt>软件与自配 API / CLI</dt><dd>${user.plan === 'lifetime' ? '永久有效' : esc(plan.label)}</dd></div>
            ${tier?.expires > Date.now() && typeof MoliCreditCatalog !== 'undefined' && MoliCreditCatalog.monthlyTiers.includes(tier.sku) ? `<div><dt>积分月卡</dt><dd>${esc(MoliCreditCatalog.products[tier.sku].title)}${tier.legacy ? '（原套餐）' : ''} · 积分有效至 ${date(tier.expires)}</dd></div>` : ''}
            ${plan.description ? `<div><dt>套餐说明</dt><dd>${esc(plan.description)}</dd></div>` : ''}
            ${user.expiresAt ? `<div><dt>软件权益到期</dt><dd>${date(user.expiresAt)}</dd></div>` : ''}
          </dl>`
              : ''
          }
          ${
            managed(user)
              ? '<p>用户管理、会员权限调整、设备撤销、密码重置与实时操作监控已统一迁至独立管理员网页端。</p>'
              : '<p>如需开通或延长使用期，请联系管理员。模型 API 与软件权限分别管理。</p>'
          }
        </section>
        ${
          managed(user)
            ? ''
            : `<section class="membership-card personal-account-contact">
          <div><h2>联系管理员</h2><p>扫码发送注册账号，由管理员开通七天试用、一个月、一年或永久使用期。</p><p>未开通或到期后，可阅读已有本地作品。公开榜单和搜索以当前服务可用状态为准。</p></div>
          <img src="assets/admin-contact.png" alt="管理员微信二维码" width="150" height="150">
        </section>`
        }
        ${user ? accountSecurity(user) : ''}
      </div>
    </div>`;
  }

  async function render(container, { command, onError, initialStatus, onSignedIn } = {}) {
    container.__membershipEpoch = (container.__membershipEpoch || 0) + 1;
    const epoch = container.__membershipEpoch;
    const marker = document.createElement('p');
    marker.className = 'membership-loading';
    marker.textContent = '正在读取账号状态…';
    container.replaceChildren(marker);
    const ownsLoading = () =>
      container.__membershipEpoch === epoch && marker.parentNode === container;
    let status;
    try {
      status = initialStatus ?? await command('membership.status', {});
    } catch (e) {
      if (!ownsLoading()) return;
      container.innerHTML = '<p>会员服务暂时无法连接。</p>';
      onError?.(e);
      return;
    }
    if (!ownsLoading()) return;
    // 桌面端已彻底移除管理员主控台，所有账号均统一渲染纯净个人账号视图。
    container.innerHTML = userMarkup(status);
    const page = container.firstElementChild,
      alive = () => container.__membershipEpoch === epoch && page?.parentNode === container;
    if (!alive()) return;
    const feedback = container.querySelector('.membership-feedback');
    const inform = (s) => {
      if (alive()) feedback.textContent = s;
    };
    const buttons = container.querySelectorAll('[data-member-action]');
    async function invoke(f) {
      if (!alive()) return;
      const previous = [...buttons].map((b) => [b, b.disabled]);
      for (const b of buttons) b.disabled = true;
      try {
        await f();
      } catch (e) {
        if (alive()) {
          inform(e.message || '操作失败，请重试。');
          onError?.(e);
        }
      } finally {
        for (const [b, disabled] of previous) b.disabled = disabled;
      }
    }
    mountAuth(page, {
      command,
      invoke,
      inform,
      alive,
      loggedIn: status.loggedIn,
      rerender: async (message) => {
        if (onSignedIn && !status.loggedIn) return onSignedIn();
        const nextEpoch = container.__membershipEpoch + 1;
        await render(container, { command, onError });
        const currentFeedback = container.querySelector('.membership-feedback');
        if (message && currentFeedback && container.__membershipEpoch === nextEpoch)
          currentFeedback.textContent = message;
      }
    });
    for (const b of buttons)
      b.onclick = () =>
        invoke(async () => {
          const action = b.dataset.memberAction;
          if (action === 'refresh') {
            inform('正在刷新权限…');
            await render(container, { command, onError });
            const currentFeedback = container.querySelector('.membership-feedback');
            if (currentFeedback && !currentFeedback.textContent.trim())
              currentFeedback.textContent = '权限状态已刷新。';
            return;
          }
          if (action === 'logout') {
            if (!confirm('确定退出当前账号？本机作品会保留，继续使用需要重新登录。')) return;
            window.SJActivation?.close?.();
            await command('membership.logout', {});
            if (!alive()) return;
            return render(container, { command, onError });
          }
        });
  }
  window.SJMembershipUI = { render };
})();
