(function (global) {
  'use strict';
  let hooks = {};
  const bytes = (value) => {
    const n = Number(value) || 0;
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024,
      i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return v.toFixed(v < 10 ? 1 : 0) + ' ' + units[i];
  };
  const el = (tag, className, text) => {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  function validate(value) {
    if (
      !value ||
      !Array.isArray(value.categories) ||
      value.categories.some(
        (c) =>
          !c ||
          typeof c.key !== 'string' ||
          typeof c.label !== 'string' ||
          !['bytes', 'files', 'eligibleBytes', 'eligibleFiles'].every(
            (k) => Number.isFinite(c[k]) && c[k] >= 0
          ) ||
          typeof c.eligible !== 'boolean' ||
          !Array.isArray(c.blocked)
      )
    )
      throw Error('缓存统计返回不完整，已有结果保留，请重试。');
    return value;
  }
  function mount(container, ctx = {}) {
    const command = ctx.command || hooks.command;
    if (!container || typeof command !== 'function') throw Error('缓存维护入口尚未连接。');
    let disposed = false,
      epoch = 0,
      busy = false,
      snapshot = null,
      lastResult = null;
    const selected = new Set();
    container.replaceChildren();
    container.classList.add('maintenance-panel');
    const header = el('div', 'section-heading'),
      heading = el('div'),
      actions = el('div', 'actions'),
      refresh = el('button', '', '刷新统计'),
      clear = el('button', 'primary', '清理所选缓存'),
      status = el('p', 'maintenance-status'),
      summary = el('p', 'maintenance-summary'),
      list = el('div', 'maintenance-categories'),
      report = el('section', 'maintenance-report');
    heading.append(
      el('h3', '', '缓存与空间'),
      el(
        'p',
        'muted',
        '查看可再生缓存的文件大小估算，清理前会重新核对正在运行的任务。浏览器可能保留空缓存容器，清理后磁盘大小不一定归零。'
      )
    );
    refresh.type = clear.type = 'button';
    refresh.dataset.maintenanceRefresh = 'true';
    clear.dataset.maintenanceClear = 'true';
    actions.append(refresh, clear);
    header.append(heading, actions);
    status.setAttribute('role', 'status');
    container.append(
      header,
      el(
        'p',
        'maintenance-preserved',
        '清理会保留模型密钥与安全存储、全部作品与版本、素材和成片、创作任务工件、聊天历史及压缩记录、榜单快照与监控。不会清除 Cookie、站点存储或当前诊断日志。'
      ),
      summary,
      status,
      list,
      report
    );
    const tell = (text, error = false) => {
      status.textContent = text;
      status.classList.toggle('status-error', error);
    };
    const actionsState = () => {
      refresh.disabled = busy;
      clear.disabled =
        busy || !snapshot || !snapshot.categories.some((c) => c.eligible && selected.has(c.key));
      clear.textContent = busy ? '正在处理…' : '清理所选缓存';
    };
    function render() {
      if (disposed) return;
      list.replaceChildren();
      if (!snapshot) {
        summary.textContent = '尚未取得缓存统计。';
        actionsState();
        return;
      }
      const total = snapshot.categories
          .filter((c) => !c.informational)
          .reduce((n, c) => n + c.bytes, 0),
        eligible = snapshot.categories
          .filter((c) => !c.informational)
          .reduce((n, c) => n + c.eligibleBytes, 0);
      summary.textContent =
        '白名单内约 ' +
        bytes(total) +
        ' · 当前可清理约 ' +
        bytes(eligible) +
        '；系统实际释放空间可能不同。';
      for (const c of snapshot.categories) {
        const card = el('article', 'maintenance-category'),
          label = el('label', 'maintenance-choice'),
          input = el('input'),
          body = el('div'),
          title = el('strong', '', c.label);
        input.type = 'checkbox';
        input.dataset.maintenanceKey = c.key;
        input.disabled = busy || !c.eligible;
        input.checked = c.eligible && selected.has(c.key);
        input.onchange = () => {
          if (input.checked) selected.add(c.key);
          else selected.delete(c.key);
          actionsState();
        };
        label.append(input, title);
        body.append(
          label,
          el('p', 'muted', c.description || ''),
          el(
            'p',
            'maintenance-size',
            bytes(c.bytes) +
              ' · ' +
              c.files +
              ' 个文件' +
              (c.eligible ? ' · 可清理约 ' + bytes(c.eligibleBytes) : ' · 本次不可清理')
          )
        );
        for (const blocked of c.blocked)
          body.append(el('p', 'maintenance-blocked', blocked.reason || '部分位置已保留。'));
        card.append(body);
        list.append(card);
      }
      if (!snapshot.categories.some((c) => c.eligible))
        list.append(el('p', 'muted', '当前没有可清理的缓存；占用中或无法核对的文件会保留。'));
      actionsState();
    }
    function renderReport() {
      report.replaceChildren();
      if (!lastResult) return;
      report.append(
        el('h4', '', '本次清理结果'),
        el('p', '', lastResult.partial ? '部分缓存已处理，其余文件已保留。' : '所选缓存已处理。'),
        el(
          'p',
          'maintenance-size',
          '释放' +
            (lastResult.estimated ? '约 ' : ' ') +
            bytes(lastResult.removedBytes) +
            ' · ' +
            lastResult.removedFiles +
            ' 个文件'
        )
      );
      for (const c of lastResult.categories || []) {
        report.append(
          el('p', '', snapshot.categories.find((x) => x.key === c.key)?.label || '所选缓存')
        );
        for (const issue of [...(c.blocked || []), ...(c.failures || [])])
          report.append(
            el('p', 'maintenance-blocked', issue.reason || '部分文件未删除，可稍后刷新重试。')
          );
      }
      report.append(
        el(
          'p',
          'muted',
          '清理前统计包含缓存容器及当时可见文件；清理时会重新核对占用情况。已保留的文件和清理后剩余大小见当前分类统计，未将其计入释放量。'
        )
      );
    }
    async function load() {
      if (busy || disposed) return;
      if (global.SJAccess && !global.SJAccess.canUse()) {
        tell('🔒 缓存统计和清理需要开通使用权限；已有内容保持不变。');
        render();
        return;
      }
      const request = ++epoch;
      busy = true;
      tell('正在统计白名单内可再生缓存…');
      render();
      try {
        const value = validate(await command('maintenance.cache.inspect', {}));
        if (disposed || request !== epoch) return;
        const first = !snapshot;
        snapshot = value;
        for (const c of value.categories) {
          if (first && c.eligible) selected.add(c.key);
          if (!c.eligible) selected.delete(c.key);
        }
        tell('统计已更新。占用中与不在白名单内的资料不会删除。');
      } catch (e) {
        if (!disposed && request === epoch) {
          tell(e.message || String(e), true);
          try {
            ctx.onError?.(e);
          } catch {}
        }
      } finally {
        if (!disposed && request === epoch) {
          busy = false;
          render();
        }
      }
    }
    async function clean() {
      if (busy || disposed || !snapshot) return;
      const keys = snapshot.categories
        .filter((c) => c.eligible && selected.has(c.key))
        .map((c) => c.key);
      if (!keys.length) return;
      const request = ++epoch;
      busy = true;
      tell('正在清理所选缓存，运行任务涉及的文件会保留…');
      render();
      try {
        const value = await command('maintenance.cache.clear', { keys });
        if (disposed || request !== epoch) return;
        if (
          !value ||
          !Number.isFinite(value.removedBytes) ||
          value.removedBytes < 0 ||
          !Number.isFinite(value.removedFiles) ||
          value.removedFiles < 0 ||
          !Array.isArray(value.categories)
        )
          throw Error('清理回执不完整，未确认释放空间；请刷新统计。');
        snapshot = validate(value.remaining);
        lastResult = value;
        tell(value.partial ? '清理已结束，部分文件未删除；请查看结果。' : '清理已结束。');
        renderReport();
      } catch (e) {
        if (!disposed && request === epoch) {
          tell(e.message || String(e), true);
          try {
            ctx.onError?.(e);
          } catch {}
        }
      } finally {
        if (!disposed && request === epoch) {
          busy = false;
          render();
        }
      }
    }
    refresh.onclick = () => void load();
    clear.onclick = () => void clean();
    render();
    void load();
    return {
      refresh: load,
      dispose() {
        disposed = true;
        ++epoch;
        container.replaceChildren();
      }
    };
  }
  global.SJMaintenanceUI = {
    configure(value) {
      hooks = { ...hooks, ...value };
    },
    mount
  };
})(window);
