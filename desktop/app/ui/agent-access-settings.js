(function (root) {
  'use strict';
  const escape = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
    );
  const limitLabels = {
    minute: '每分钟请求',
    day: '每天请求',
    ai: '每天 AI 任务',
    image: '每天图片任务',
    video: '每天视频任务'
  };

  function mount(container, options) {
    const command = options.command;
    const runtimeBridge = options.runtimeBridge || root.studio;
    let state = null;
    let runtime = null;
    let runtimeError = '';
    let disposed = false;
    let issued = null;
    let editing = null;
    let busy = false;
    const onboarding =
      '在外接 Agent 导入当前连接的 MCP 配置后，先调用 agent.catalog，再按作品范围读取 project.context。获授权的视频任务先用 generation.video.models 选择型号，再调用 generation.video.execute。提供稳定的 requestId，重试时沿用原标识。用 generation.get 或 screenplay.video.get 查看任务状态和已入库素材。写入作品时传入当前 expectedRevision。';
    function config(secret) {
      const launch = options.boot?.mcpLaunch || options.connection?.mcpLaunch;
      if (!launch?.command)
        throw new Error('当前页面没有桌面连接信息，请在安装后的软件中复制配置。');
      return JSON.stringify(
        {
          mcpServers: {
            reignix: {
              type: 'stdio',
              command: launch.command,
              args: launch.args,
              env: { REIGNIX_AGENT_TOKEN: secret }
            }
          }
        },
        null,
        2
      );
    }
    function showStatus(message, error = false) {
      if (disposed) return;
      const target = container.querySelector('[data-agent-status]');
      if (target) {
        target.textContent = message;
        target.classList.toggle('status-error', error);
      }
    }
    function date(value) {
      return value ? new Date(value).toLocaleString('zh-CN') : '长期有效';
    }
    function render() {
      if (disposed || !container.isConnected) return;
      const tokens = state.tokens || [];
      const active = tokens.filter((token) => !token.revokedAt && !token.expired);
      const total = tokens.reduce((sum, token) => sum + (token.usage?.total || 0), 0);
      container.innerHTML = `<section class="panel agent-connect-intro"><div><h3>外接 Agent 连接</h3><p>为 Codex、Claude Code 等 MCP 客户端各建一个连接，单独管理权限和额度。</p></div><div class="actions"><button data-agent-refresh>检查连接</button><button data-agent-guide>复制接入说明</button><button class="primary" data-agent-new>＋ 新建连接</button></div><p data-agent-status role="status">服务已连接 · ${escape(options.boot?.version || '')} · ${active.length} 个有效连接 · 今日 ${total} 次请求</p></section>
        <section class="panel"><div class="section-heading"><div><h3>连接与权限</h3><small>按北京时间统计。${escape(state.counting || '')}</small></div></div>
        <div class="agent-access-list">${tokens.length ? tokens.map((token) => `<article class="agent-access-card" data-token-card="${escape(token.id)}"><header><strong>${escape(token.name)}</strong><span class="badge">${token.revokedAt ? '已吊销' : token.expired ? '已到期' : token.mode === 'read' ? '只读' : '读写'}</span></header><p>${token.projectId ? '指定作品 · ' + escape((options.projects || []).find((p) => p.id === token.projectId)?.name || token.projectId) : '全部作品'} · <code>${escape(token.masked || '••••••')}</code></p><dl><div><dt>今日请求</dt><dd>${token.usage?.total || 0} / ${token.limits.day}</dd></div><div><dt>AI / 图片 / 视频</dt><dd>${token.usage?.ai || 0} / ${token.usage?.image || 0} / ${token.usage?.video || 0}</dd></div><div><dt>有效期</dt><dd>${escape(date(token.expiresAt))}</dd></div><div><dt>最近使用</dt><dd>${token.lastUsedAt ? escape(date(token.lastUsedAt)) : '尚未调用'}</dd></div></dl>${token.revokedAt ? '' : `<div class="actions"><button data-agent-edit="${escape(token.id)}">权限与额度</button><button data-agent-rotate="${escape(token.id)}">轮换令牌</button><button data-agent-revoke="${escape(token.id)}">吊销连接</button></div>`}</article>`).join('') : '<p class="muted">还没有独立连接。新建后复制配置到外接 Agent 即可。</p>'}</div></section>
        <section class="panel agent-runtime"><h3>后台运行</h3>${runtime?.supported ? `<p>后台运行时，外接 Agent 可以继续连接本机软件。通过系统托盘退出会停止服务。</p><label><input type="checkbox" data-agent-runtime="closeToTray" ${runtime.closeToTray ? 'checked' : ''}> 关闭窗口后继续在后台运行</label><label><input type="checkbox" data-agent-runtime="launchAtLogin" ${runtime.launchAtLogin ? 'checked' : ''} ${runtime.launchAtLoginSupported ? '' : 'disabled'}> 登录电脑后自动启动</label>${runtime.launchAtLoginSupported ? '' : '<p class="muted">当前运行方式暂不支持开机自启。</p>'}` : `<p class="muted">${escape(runtimeError || '后台与开机启动选项在安装后的桌面软件中提供。')}</p>`}${runtime?.notice ? `<p class="muted" data-agent-runtime-notice>${escape(runtime.notice)}</p>` : ''}</section>
        <section class="panel" data-agent-form-host hidden></section>
        <section class="panel" data-agent-secret-host ${issued ? '' : 'hidden'}></section>
        <section class="panel"><h3>最近调用</h3>${state.recentCalls?.length ? `<div class="agent-audit"><table><thead><tr><th>时间</th><th>连接</th><th>操作</th><th>结果</th></tr></thead><tbody>${state.recentCalls.map((call) => `<tr><td>${escape(date(call.at))}</td><td>${escape(call.name)}</td><td>${escape(call.command)}</td><td>${call.outcome === 'ok' ? '完成' : escape(call.outcome)} · ${call.durationMs} ms</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">外接 Agent 调用后显示记录。</p>'}</section>`;
      bind();
      if (editing) renderForm();
      if (issued) renderSecret();
    }
    async function perform(action) {
      if (busy || disposed) return;
      busy = true;
      const controls = [...container.querySelectorAll('button,input,select')].map((control) => [
        control,
        control.disabled
      ]);
      controls.forEach(([control]) => {
        control.disabled = true;
      });
      try {
        await action();
      } catch (error) {
        showStatus(error?.message || '操作失败，请重试。', true);
      } finally {
        busy = false;
        if (!disposed)
          controls.forEach(([control, disabled]) => {
            if (control.isConnected) control.disabled = disabled;
          });
      }
    }
    async function refresh(message) {
      const [next, preferences] = await Promise.all([
        command('agent.access.status', {}),
        runtimeBridge?.runtimePreferences
          ? runtimeBridge.runtimePreferences().then(
              (value) => ({ value }),
              (error) => ({ error })
            )
          : null
      ]);
      if (disposed) return;
      state = next;
      runtime = preferences?.value || null;
      runtimeError = preferences?.error?.message || '';
      render();
      if (message) showStatus(message);
    }
    async function copy(value) {
      if (options.copyText) await options.copyText(value);
      else await navigator.clipboard.writeText(value);
      showStatus('已复制。');
    }
    function bind() {
      container.querySelector('[data-agent-refresh]').onclick = () =>
        perform(() => refresh('本机连接正常，权限与额度已刷新。'));
      container.querySelector('[data-agent-guide]').onclick = () => perform(() => copy(onboarding));
      container.querySelector('[data-agent-new]').onclick = () => {
        editing = {
          name: '',
          mode: 'read',
          projectId: (options.projects || []).find((p) => p.id === options.project?.id)?.id || '',
          limits: { ...state.defaults },
          videoGeneration: false,
          canvasCreditsPerTask: 0,
          expiresAt: new Date(Date.now() + 90 * 86400000).toISOString()
        };
        renderForm();
      };
      container.querySelectorAll('[data-agent-runtime]').forEach((input) => {
        input.onchange = (event) =>
          perform(async () => {
            const field = input.dataset.agentRuntime;
            const value = event.target.checked;
            let saved;
            try {
              saved = await runtimeBridge.saveRuntimePreferences({
                closeToTray: Boolean(runtime.closeToTray),
                launchAtLogin: Boolean(runtime.launchAtLogin),
                [field]: value
              });
            } catch (error) {
              input.checked = Boolean(runtime?.[field]);
              throw error;
            }
            await refresh(saved?.notice || '后台运行设置已保存。');
          });
      });
      container.querySelectorAll('[data-agent-edit]').forEach((button) => {
        button.onclick = () => {
          editing = { ...tokensFind(button.dataset.agentEdit) };
          renderForm();
        };
      });
      container.querySelectorAll('[data-agent-rotate]').forEach((button) => {
        button.onclick = () =>
          perform(async () => {
            if (!root.confirm('轮换后旧令牌立即失效，正在使用它的外接 Agent 需要重新配置。确定轮换？'))
              return;
            issued = await command('agent.access.rotate', { id: button.dataset.agentRotate });
            await refresh('令牌已轮换，旧令牌立即失效。请复制新配置。');
          });
      });
      container.querySelectorAll('[data-agent-revoke]').forEach((button) => {
        button.onclick = () =>
          perform(async () => {
            if (!root.confirm('吊销后，此连接的外接 Agent 将无法继续访问。确定吊销该连接？')) return;
            await command('agent.access.revoke', { id: button.dataset.agentRevoke });
            if (issued?.token?.id === button.dataset.agentRevoke) issued = null;
            await refresh('连接已吊销。');
          });
      });
    }
    function tokensFind(id) {
      return state.tokens.find((token) => token.id === id);
    }
    function renderForm() {
      if (disposed) return;
      const host = container.querySelector('[data-agent-form-host]');
      host.hidden = false;
      const expiry = editing.expiresAt
        ? new Date(Date.parse(editing.expiresAt) - new Date().getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16)
        : '';
      host.innerHTML = `<h3>${editing.id ? '修改连接' : '新建连接'}</h3><form data-agent-form><div class="agent-form-grid"><label>连接名称<input name="name" maxlength="60" required value="${escape(editing.name)}" placeholder="例如 Codex 写作助手"></label><label>操作权限<select name="mode"><option value="read" ${editing.mode === 'read' ? 'selected' : ''}>只读</option><option value="write" ${editing.mode === 'write' ? 'selected' : ''}>读写</option></select></label><label>作品范围<select name="projectId"><option value="">全部作品</option>${(options.projects || []).map((p) => `<option value="${escape(p.id)}" ${editing.projectId === p.id ? 'selected' : ''}>${escape(p.name)}</option>`).join('')}</select></label><label>有效期<input type="datetime-local" name="expiresAt" value="${escape(expiry)}"></label>${Object.entries(
        limitLabels
      )
        .map(
          ([key, label]) =>
            `<label>${label}<input type="number" name="limit-${key}" min="0" max="1000000" step="1" required value="${editing.limits[key]}"></label>`
        )
        .join(
          ''
        )}</div><fieldset class="agent-video-access"><legend>视频生成授权</legend><label><input type="checkbox" name="videoGeneration" ${editing.videoGeneration ? 'checked' : ''}> 允许这个外接 Agent 按我的指令提交视频生成</label><label>每条即梦视频积分上限 <input type="number" name="canvasCreditsPerTask" min="0" max="1000000" step="1" required value="${editing.canvasCreditsPerTask || 0}"></label><p class="muted">读写连接可启用。任务使用软件中已连接的模型账号，受作品范围与每日视频额度限制。即梦报价超过上限时，在任务记录中确认。</p></fieldset><p class="muted">额度为 0 时禁用该类任务启动。有效期留空为长期有效。</p><div class="actions"><button class="primary" type="submit">${editing.id ? '保存设置' : '创建连接'}</button><button type="button" data-agent-cancel>取消</button></div></form>`;
      host.querySelector('[data-agent-cancel]').onclick = () => {
        editing = null;
        host.hidden = true;
      };
      const form = host.querySelector('form');
      const { mode, videoGeneration, canvasCreditsPerTask } = form.elements;
      function updateVideoControls() {
        videoGeneration.disabled = mode.value !== 'write';
        canvasCreditsPerTask.disabled = videoGeneration.disabled || !videoGeneration.checked;
      }
      mode.onchange = videoGeneration.onchange = updateVideoControls;
      updateVideoControls();
      form.onsubmit = (event) => {
        event.preventDefault();
        const data = new FormData(event.target);
        const args = {
          name: data.get('name'),
          mode: data.get('mode'),
          projectId: data.get('projectId'),
          videoGeneration: data.has('videoGeneration'),
          canvasCreditsPerTask: Number(data.get('canvasCreditsPerTask') || 0),
          expiresAt: data.get('expiresAt') ? new Date(data.get('expiresAt')).toISOString() : '',
          limits: Object.fromEntries(
            Object.keys(limitLabels).map((key) => [key, Number(data.get('limit-' + key))])
          )
        };
        perform(async () => {
          if (editing.id) await command('agent.access.update', { ...args, id: editing.id });
          else issued = await command('agent.access.create', args);
          editing = null;
          await refresh('连接设置已保存。');
        });
      };
      host.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
      });
      host.querySelector('input').focus();
    }
    function renderSecret() {
      if (disposed) return;
      const host = container.querySelector('[data-agent-secret-host]');
      host.hidden = false;
      host.innerHTML =
        '<h3>保存客户端配置</h3><p>复制到 WorkBuddy、Codex 或其他 MCP 客户端，替换其中旧的 REIGNIX 条目。配置含访问令牌，收起后可通过轮换生成新配置。</p><textarea class="agent-config" rows="10" readonly aria-label="MCP 客户端配置"></textarea><div class="actions"><button class="primary" data-agent-copy-config>复制 MCP 配置</button><button data-agent-hide-secret>收起配置</button></div>';
      try {
        host.querySelector('textarea').value = config(issued.secret);
      } catch (error) {
        host.querySelector('textarea').value = error.message;
        host.querySelector('[data-agent-copy-config]').disabled = true;
      }
      host.querySelector('[data-agent-copy-config]').onclick = () =>
        perform(() => copy(config(issued.secret)));
      host.querySelector('[data-agent-hide-secret]').onclick = () => {
        issued = null;
        host.hidden = true;
        host.querySelector('textarea').value = '';
      };
    }
    async function load() {
      if (disposed) return;
      container.innerHTML = '<p role="status">正在读取连接设置…</p>';
      try {
        await refresh();
      } catch (error) {
        if (disposed) return;
        container.innerHTML = `<p role="alert">${escape(error.message)}</p><button data-agent-retry>重试</button>`;
        container.querySelector('button').onclick = load;
      }
    }
    void load();
    return {
      dispose() {
        disposed = true;
        issued = null;
        editing = null;
        state = null;
      }
    };
  }
  root.SJAgentAccessSettings = { mount };
})(globalThis);
