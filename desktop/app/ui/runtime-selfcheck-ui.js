(function (global) {
  'use strict';

  const statusNames = {
    checking: '检查中',
    ready: '就绪',
    warning: '需留意',
    missing: '缺少组件',
    error: '需要处理',
    unavailable: '当前环境不可用'
  };
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function mount(root, { command } = {}) {
    if (!root || typeof command !== 'function') return { dispose() {} };
    let disposed = false;
    let running = false;
    let result = null;
    let timer = null;
    let runId = 0;
    let polling = false;
    let feedback = '';

    function render() {
      if (disposed) return;
      const section = element('section', 'runtime-selfcheck');
      const heading = element('div', 'section-heading');
      const title = element('div');
      title.append(element('h3', '', '运行与环境依赖自检'));
      title.append(
        element(
          'p',
          'muted',
          '检查窗口响应、账号服务连通，以及剪辑、语音识别和资料保存所需的组件。'
        )
      );
      const start = element(
        'button',
        'primary',
        running ? '正在检查…' : result ? '重新检查' : '开始检查'
      );
      start.type = 'button';
      start.setAttribute('data-access-view', '');
      start.disabled = running;
      start.addEventListener('click', run);
      heading.append(title, start);
      section.append(heading);
      const status = element('p', 'runtime-selfcheck-status');
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      if (feedback) status.textContent = feedback;
      else if (running) status.textContent = '正在检查本机功能，结果会逐项显示。';
      else if (result?.checkedAt) {
        const count = result.items.filter((item) => item.status === 'ready').length;
        status.textContent = `${result.items.length} 项检查中 ${count} 项就绪 · ${new Date(result.checkedAt).toLocaleString('zh-CN')}`;
      } else status.textContent = '点击开始检查，查看这台电脑的实际运行状态。';
      section.append(status);
      const list = element('div', 'runtime-selfcheck-list');
      for (const item of result?.items || []) {
        const row = element('article', 'runtime-check-row');
        row.dataset.checkId = item.id;
        row.dataset.checkStatus = item.status;
        const rowHeading = element('div', 'runtime-check-heading');
        const copy = element('div');
        copy.append(element('h4', '', item.name), element('p', 'muted', item.purpose));
        const badge = element(
          'span',
          'runtime-check-badge',
          statusNames[item.status] || item.status
        );
        badge.dataset.status = item.status;
        rowHeading.append(copy, badge);
        row.append(rowHeading);
        if (item.detail) row.append(element('p', '', item.detail));
        if (item.guidance) row.append(element('p', 'runtime-check-guidance', item.guidance));
        if (item.repairId) {
          const repair = element('button', '', '打开 Microsoft 官方下载页');
          repair.type = 'button';
          repair.setAttribute('data-access-view', '');
          repair.disabled = running;
          repair.addEventListener('click', async () => {
            repair.disabled = true;
            try {
              const response = await command('runtime.selfcheck.repair', { id: item.repairId });
              if (!disposed) {
                feedback = response?.opened
                  ? 'Microsoft 官方下载页已打开。安装 x64 运行库后，请重新检查。'
                  : '未能打开 Microsoft 官方下载页，请检查默认浏览器后重试。';
                render();
              }
            } catch (error) {
              if (!disposed) {
                feedback = '未能打开 Microsoft 官方下载页，请检查默认浏览器后重试。';
                render();
              }
            }
          });
          row.append(repair);
        }
        list.append(row);
      }
      section.append(list);
      root.replaceChildren(section);
    }

    async function poll(epoch) {
      if (disposed || !running || polling || epoch !== runId) return;
      polling = true;
      try {
        const state = await command('runtime.selfcheck.status', {});
        if (!disposed && epoch === runId && running && state.result) {
          result = state.result;
          render();
        }
      } catch {
        // The run request owns any failure message. Polling can recover next tick.
      } finally {
        polling = false;
      }
    }

    async function run() {
      if (running || disposed) return;
      const epoch = ++runId;
      running = true;
      feedback = '';
      result = null;
      render();
      timer = setInterval(() => void poll(epoch), 600);
      try {
        const next = await command('runtime.selfcheck.run', {});
        if (!disposed && epoch === runId) result = next;
      } catch (error) {
        if (!disposed && epoch === runId) feedback = '检查未完成，请重试；仍有异常请重新打开软件。';
      } finally {
        clearInterval(timer);
        timer = null;
        if (!disposed && epoch === runId) {
          running = false;
          render();
        }
      }
    }

    render();
    command('runtime.selfcheck.status', {})
      .then((state) => {
        if (disposed || runId) return;
        result = state.result;
        if (state.running) void run();
        else render();
      })
      .catch((error) => {
        if (disposed || runId) return;
        feedback = '无法读取上次检查结果，请点击开始检查。';
        render();
      });
    return {
      dispose() {
        disposed = true;
        runId++;
        clearInterval(timer);
      }
    };
  }

  global.SJRuntimeSelfcheck = { mount };
})(typeof window === 'undefined' ? globalThis : window);
