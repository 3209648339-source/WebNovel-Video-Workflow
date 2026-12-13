(function () {
  'use strict';
  let command,
    dialog,
    epoch = 0;
  const hasAccess = (s) => {
    const card = s.user?.creditModels;
    return s.user?.permissions?.create || (!s.offline && !s.user?.disabled &&
      card?.until > Date.now() && card.ids?.length > 0);
  };
  const eligible = (s) =>
    s?.loggedIn &&
    !s.offline &&
    s.permissionsVerified !== false &&
    !hasAccess(s) &&
    !['admin', 'developer'].includes(s.user?.role);
  async function show(status, { force = false } = {}) {
    if (!command) return;
    const own = ++epoch;
    const s = status || (await command('membership.status', {}));
    if (own !== epoch || !eligible(s)) {
      if (own === epoch) dialog?.close();
      return;
    }
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'activation-dialog';
      dialog.setAttribute('aria-label', '联系管理员开通');
      document.body.append(dialog);
    }
    dialog.replaceChildren();
    const heading = document.createElement('h2');
    heading.textContent = '联系管理员开通';
    const account = document.createElement('p');
    account.textContent = '当前账号：' + s.user.username;
    const info = document.createElement('p');
    info.textContent =
      '扫描下方二维码，发送你的注册账号。管理员可为你开通七天试用、一个月、一年或永久使用期。';
    const qr = document.createElement('img');
    qr.src = 'assets/admin-contact.png';
    qr.alt = '管理员微信二维码';
    const tip = document.createElement('p');
    tip.textContent =
      '未开通时仅可浏览界面和阅读已有本地内容。榜单查询、搜索、创作、编辑、导入导出和模型配置等功能均已锁定，填写模型 API 不会开通使用权限。';
    const feedback = document.createElement('p');
    feedback.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'membership-actions';
    const refresh = document.createElement('button');
    refresh.textContent = '已联系管理员，刷新权限';
    const close = document.createElement('button');
    close.textContent = '先浏览软件';
    close.onclick = () => {
      ++epoch;
      dialog.close();
    };
    refresh.onclick = async () => {
      refresh.disabled = true;
      try {
        const next = await command('membership.status', {});
        if (own !== epoch) return;
        if (next.offline)
          feedback.textContent = next.error || '暂时无法核验权限，请恢复网络后重试。';
        else if (!next.loggedIn) {
          feedback.textContent = '登录已失效，请重新登录。';
        } else if (next.user?.id !== s.user.id) {
          dialog.close();
          ++epoch;
        } else if (hasAccess(next)) {
          dialog.close();
          ++epoch;
        } else feedback.textContent = '尚未开通，请联系管理员确认。';
      } catch (e) {
        if (own === epoch) feedback.textContent = e.message;
      } finally {
        refresh.disabled = false;
      }
    };
    actions.append(refresh, close);
    dialog.append(heading, account, info, qr, tip, feedback, actions);
    if (!dialog.open) dialog.showModal();
  }
  window.SJActivation = {
    configure(c) {
      command = c;
    },
    show,
    close() {
      ++epoch;
      dialog?.close();
    }
  };
})();
