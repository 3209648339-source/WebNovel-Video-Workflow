'use strict';

// Only the connected membership service can validate or issue entitlements.
(() => {
  function mount(root, command) {
    root.innerHTML = '<header class="credit-heading"><h2>账号权益</h2>' +
      '<p>已配置会员服务的用户可在此兑换权益。请向服务提供方了解额度和使用规则。</p></header>' +
      '<form class="credit-redeem-bar"><label class="credit-redeem-label" for="moli-rights-code-input">权益激活码</label>' +
      '<input id="moli-rights-code-input" class="credit-redeem-input" data-access-view maxlength="64" autocomplete="off" required>' +
      '<button class="credit-redeem-btn" data-access-view type="submit">兑换权益</button></form>' +
      '<p role="status" aria-live="polite"></p>';
    const form = root.querySelector('form');
    const input = form.querySelector('input');
    const button = form.querySelector('button');
    const status = root.querySelector('[role="status"]');
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      const account = window.SJAccess?.accountId?.();
      if (!account) { status.textContent = '请先登录账号。'; return; }
      const code = input.value.trim();
      if (!code) { status.textContent = '请输入权益激活码。'; return; }
      const current = () => form.isConnected && window.SJAccess?.accountId?.() === account;
      button.disabled = input.disabled = true;
      status.textContent = '正在核验…';
      try {
        await command('membership.shop.redeem', { code });
        if (!current()) return;
        input.value = '';
        status.textContent = '兑换成功，请在账号页面查看权益。';
        window.SJAccess?.refresh?.();
      } catch {
        if (current()) status.textContent = '兑换未完成，请检查服务连接和激活码。';
      } finally {
        button.disabled = input.disabled = false;
        if (!current()) { input.value = ''; status.textContent = ''; }
      }
    };
  }
  window.MoliCredits = { mount };
})();
