(function (global) {
  'use strict';
  function mount(parent, command) {
    const box = document.createElement('details');
    box.className = 'panel platform-logins';
    const heading = document.createElement('summary');
    heading.textContent = '平台登录与原文阅读';
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent =
      '需要登录才能看的原文，请先在对应平台窗口登录，再回到软件读取。登录状态只保存在这台电脑；公开榜单可直接查看。';
    const row = document.createElement('div');
    row.className = 'actions';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    box.append(heading, note, row, status);
    parent.append(box);
    let disposed = false;
    command('research.browser.list', {})
      .then((r) => {
        if (disposed) return;
        for (const p of r.platforms || []) {
          if (['qimao', 'qidian'].includes(p.id)) continue;
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = p.name + ' · 登录 / 查看';
          b.onclick = async () => {
            b.disabled = true;
            try {
              const result = await command('research.browser.open', { platform: p.id });
              if (!disposed) status.textContent = result.message;
            } catch (e) {
              if (!disposed) status.textContent = e.message;
            } finally {
              b.disabled = false;
            }
          };
          row.append(b);
        }
      })
      .catch((e) => {
        if (!disposed) status.textContent = e.message;
      });
    return {
      dispose() {
        disposed = true;
        box.remove();
      }
    };
  }
  global.SJPlatformLogin = { mount };
})(window);
