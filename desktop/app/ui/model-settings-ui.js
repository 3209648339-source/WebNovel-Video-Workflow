(function (global) {
  'use strict';

  const labels = { text: '文字模型', image: '图片模型', video: '视频模型' };
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        })[c]
    );
  const cli = (p) =>
    p?.protocol === 'cli-text' ||
    !!p?.cliChannelId ||
    ['cli-image', 'cli-video'].includes(p?.protocol);
  const legacy = (p) => p?.protocol === 'codex-cloud';
  const button = (action, label, primary = false) =>
    `<button type="button" data-connection-action="${action}"${primary ? ' class="primary"' : ''}
      ${['codex-logout', 'codex-cancel', 'codex-auth-back', 'check', 'open-device', 'cancel-cli', 'logout-cli'].includes(action) ? 'data-access-view' : ''}>${label}</button>`;
  const option = (value, label, active) =>
    `<option value="${esc(value)}"${active === value ? ' selected' : ''}>${esc(label)}</option>`;
  const testStatus = (p) =>
    p.lastTest?.ok
      ? p.lastTest.capabilities?.tools === 'supported'
        ? '对话与工具已验证'
        : '对话已验证'
      : p.lastTest?.ok === false
        ? '上次验证失败'
        : '待验证';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const mediaTrials = new Set(['queued', 'submitting', 'processing', 'downloading']);
  const uniqueModels = (rows) => [
    ...new Map(
      (rows || [])
        .map((r) => (typeof r === 'string' ? { id: r, name: r } : r))
        .filter((r) => r?.id)
        .map((r) => [r.id, { id: r.id, name: r.name || r.id }])
    ).values()
  ];

  function safeProviderHelp(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port
        ? url.href
        : '';
    } catch {
      return '';
    }
  }

  function providerWebsiteLink(p) {
    const href = safeProviderHelp(p?.websiteUrl);
    return href
      ? `<a data-provider-website href="${esc(href)}" target="_blank" rel="noopener noreferrer">官网 / 控制台 ↗</a>`
      : '';
  }

  function providerHelpMarkup(p) {
    const description = p.helpDescription || p.description || p.note;
    const docsUrl = safeProviderHelp(p.docsUrl);
    return (description ? '<p class="muted">' + esc(description) + '</p>' : '') +
      (docsUrl ? '<p class="muted"><a href="' + esc(docsUrl) +
        '" target="_blank" rel="noopener noreferrer">官方接入说明 ↗</a></p>' : '');
  }

  function renderConnections(
    element,
    { accounts, kind, defaultId, creditProviders = [], liveTasks = [], onEdit, onDefault }
  ) {
    const restricted = global.SJAccess?.canConfigureModels?.() === false;
    const rows = restricted ? [] : accounts.filter((a) => kind === 'text' || a.primary.kind === kind);
    const mediaVerified = new Set(
      liveTasks
        .filter((task) => task.kind === kind && task.status === 'complete' && task.assetIds?.length)
        .map((task) => `${task.providerId}|${task.model}`)
    );
    element.innerHTML = `<div class="studio-connection-heading">
      <h4>服务连接</h4><span class="muted">${rows.length} 套连接 · ${rows.reduce((sum, a) => sum + a.models.length, 0)} 个型号</span>
    </div>
    ${
      rows.length
        ? `<div class="studio-connection-list" aria-label="${labels[kind]}服务连接">
       <div class="studio-connection-columns" aria-hidden="true"><span>连接名称</span><span>方式</span><span>型号</span><span>${kind === 'text' ? '验证状态' : '连接与试用'}</span><span></span></div>
       ${rows
         .map((a) => {
           const p = a.primary;
           const verified = (kind === 'text' ? a.profiles : a.models).filter((model) =>
             kind === 'text'
               ? model.lastTest?.ok
               : a.profiles.some((profile) => mediaVerified.has(`${profile.id}|${model.id}`))
           ).length;
           const status = legacy(p)
             ? '旧连接'
             : kind === 'text' && a.profiles.length === 1
               ? testStatus(a.profiles[0])
               : verified
                 ? `${verified} 个型号${kind === 'text' ? '已验证' : '已生成'}`
                 : kind === 'text'
                   ? '待验证'
                   : '未试生成';
           const names = a.models.slice(0, 3);
           return `<article class="studio-connection-item" data-model-connection="${esc(a.id)}">
           <div class="studio-connection-columns">
             <div><strong>${esc(a.name || p.name)}</strong>
             ${p.id === defaultId ? '<small class="muted">默认连接</small>' : ''}</div>
             <span class="studio-connection-method">${legacy(p) ? '旧版' : cli(p) ? 'CLI' : 'API'}</span>
             <div>${names.map((m) => `<code>${esc(m.id)}</code>`).join('')}${a.models.length > names.length ? `<small class="muted">另有 ${a.models.length - names.length} 个型号</small>` : ''}</div>
             <div>${kind === 'text' ? '' : '<span class="studio-connection-status">连接已保存</span>'}<span class="studio-connection-status${verified ? ' is-verified' : ''}">${esc(status)}</span></div>
             <button type="button" data-edit-model-connection="${esc(a.id)}" aria-label="管理 ${esc(a.name || p.name)}">管理</button>
           </div>
           ${
             kind === 'text'
               ? `<details class="studio-connection-details"><summary>型号操作</summary>
             ${a.profiles
               .map(
                 (m) => `<div class="studio-model-line">
               <span class="studio-model-line-name"><code>${esc(m.model)}</code><small id="provider-result-${esc(m.id)}" role="status">${esc(testStatus(m))}</small></span>
               ${legacy(m) || cli(m) ? '' : `<button type="button" data-provider-test="${esc(m.id)}">测试</button>`}
               <button type="button" data-provider-default="${esc(m.id)}"${m.id === defaultId ? ' disabled' : ''}>设为助手默认</button>
               <button type="button" class="danger" data-provider-remove="${esc(m.id)}">移除</button>
             </div>`
               )
               .join('')}
           </details>`
               : ''
           }
         </article>`;
         })
         .join('')}
    </div>`
        : restricted ? '' : '<p class="muted">还没有连接。点击「添加模型服务」开始配置。</p>'
    }
    ${
      kind !== 'text' && (rows.length || creditProviders.length)
        ? `<div class="studio-connection-default">
      <label>默认${labels[kind]}<select data-model-default>
        <option value="" disabled ${defaultId ? '' : 'selected'}>请选择默认型号</option>
        ${rows.flatMap((a) => a.profiles.map((p) => option(p.id, `${a.name || p.name} · ${p.model}`, defaultId))).join('')}
        ${creditProviders.length ? '<optgroup label="月卡积分">' + creditProviders.map((p) => option(p.id, p.name + ' · ' + p.creditRate, defaultId)).join('') + '</optgroup>' : ''}
      </select></label><p role="status" data-model-default-feedback></p>
    </div>`
        : ''
    }`;
    element.querySelectorAll('[data-edit-model-connection]').forEach((node) => {
      node.onclick = () => onEdit(node.dataset.editModelConnection);
    });
    const choice = element.querySelector('[data-model-default]');
    if (choice) {
      const feedback = element.querySelector('[data-model-default-feedback]');
      choice.onchange = async () => {
        choice.disabled = true;
        try {
          await onDefault(choice.value);
        } catch (error) {
          choice.value = defaultId;
          feedback.textContent = error.message;
        } finally {
          choice.disabled = false;
        }
      };
    }
  }

  function openEditor({
    root,
    overview,
    kind,
    presets,
    listing,
    original,
    initialMode,
    command,
    onSaved,
    onRemove,
    onClose
  }) {
    if (global.SJAccess?.canConfigureModels?.() === false) return;
    const isText = kind === 'text';
    const previous = original?.primary;
    const apiPresets = presets.filter((p) => !cli(p) && !legacy(p));
    const cliPresets = presets.filter(cli);
    const modeOf = (p) => (cli(p) ? 'cli' : 'api');
    let mode = previous
      ? modeOf(previous)
      : initialMode === 'cli' && cliPresets.length
        ? 'cli'
        : 'api';
    const currentAccount = () => global.SJAccess?.accountId?.() || null;
    const owner = currentAccount();
    let state;
    let closed = false;
    let generation = 0;
    let busy = false;
    const backToOverview = () => {
      closed = true;
      generation++;
      root.removeEventListener?.('sj-model-access-revoked', backToOverview);
      root.onclick = root.oninput = root.onchange = root.onkeydown = null;
      root.hidden = true;
      root.replaceChildren();
      overview.hidden = false;
      onClose?.();
    };
    root.addEventListener?.('sj-model-access-revoked', backToOverview, { once: true });
    const list = () => (mode === 'cli' ? cliPresets : apiPresets);
    const active = (ticket) =>
      !closed && root.isConnected && ticket === generation && owner === currentAccount() &&
      global.SJAccess?.canConfigureModels?.() !== false;
    const errorText = (error) => {
      let message = String(error?.message || '操作未完成，请重试。');
      for (const value of [state.key, state.accessKey, state.secretKey]) {
        if (value.trim()) message = message.replaceAll(value.trim(), '[凭据已隐藏]');
      }
      if (
        mode === 'cli' &&
        !isText &&
        /(?:\.credentials|ACCESS_TOKEN|MMX_CONFIG_DIR|Looked for credentials)/i.test(message)
      )
        return '请完成此服务的官方账号授权后重试。';
      return message.replace(/\b(?:sk-|vda_)[\w.-]{8,}/g, '[凭据已隐藏]');
    };
    const find = (selector) => root.querySelector(selector);
    const wrongKind = (model) => isText && assistantNonTextModel(model);
    const trialPending = () =>
      mediaTrials.has(state.trial?.status) || state.trial?.status === 'submission_unknown';

    function clearTrialChoice() {
      state.textVerified = false;
      state.sample = null;
      state.quote = null;
      state.trial = null;
      state.trialRequestId = null;
      state.feedback = '';
      state.problem = false;
    }

    function clearAccountVerification() {
      state.checking = false;
      state.readTicket = null;
      clearTrialChoice();
      state.probe = null;
      state.trialProvider = null;
      state.models = [];
      state.model = '';
    }

    function draft(preset, saved = null) {
      const existing = saved ? saved.primary : null;
      const models = uniqueModels(
        saved?.models ||
          (mode === 'api' || preset?.modelsManual === false ? preset?.models?.slice(0, 30) : [])
      );
      return {
        preset,
        original: existing,
        name: saved?.name || preset?.name || '',
        model: existing?.model || models[0]?.id || '',
        chosen: new Set(
          (saved ? models : models.slice(0, 1)).map((row) => row.id).filter((id) => !wrongKind(id))
        ),
        models,
        key: '',
        accessKey: '',
        secretKey: '',
        reuseProviderId: '',
        cliApiBase: existing?.cliApiBase || '',
        baseUrl:
          existing?.baseUrl ||
          (['vidu-video', 'vidu-image'].includes(preset?.id)
            ? 'https://api.vidu.cn'
            : preset?.baseUrl || ''),
        protocol: existing?.protocol || preset?.protocol || 'openai',
        context: existing?.contextWindowTokens || '',
        vision: !!existing?.visionEnabled,
        workflowId: existing?.workflowId || preset?.workflows?.[0]?.id || '',
        workflowTemplate: existing?.workflowTemplate
          ? JSON.stringify(existing.workflowTemplate, null, 2)
          : preset?.workflows?.[0]
            ? JSON.stringify(preset.workflows[0].template, null, 2)
            : '',
        feedback: '',
        problem: false,
        advanced: !!preset?.needsWorkflow || (!preset?.baseUrl && !preset?.endpointLabel),
        manual: false,
        setup: null,
        probe: null,
        checking: false,
        readTicket: null,
        watchingCli: null,
        verificationPage: false,
        watchingCodex: false,
        sample: null,
        trial: null,
        trialProvider: null,
        quote: null,
        textVerified: existing?.lastTest?.ok === true
      };
    }

    const drafts = {};
    state = draft(list().find((p) => p.id === previous?.vendorId) || list()[0], original);
    drafts[mode] = state;

    function secretField(label, key, placeholder) {
      return `<label>${label}<input type="password" autocomplete="off" spellcheck="false" data-field="${key}" placeholder="${esc(placeholder || '')}"></label>`;
    }

    function vendorPicker() {
      return `<label>${mode === 'cli' ? '本机渠道' : '服务商'}
        <select data-field="vendor"${state.original ? ' disabled' : ''}>
          ${list()
            .map((p) => option(p.id, p.name, state.preset.id))
            .join('')}
        </select>
      </label>`;
    }

    function modelList() {
      const chosen = state.chosen;
      const ordered = [
        ...state.models.filter((m) => chosen.has(m.id)),
        ...state.models.filter((m) => !chosen.has(m.id))
      ];
      const visible = state.showAll ? ordered : ordered.slice(0, Math.max(8, chosen.size));
      return `<div class="studio-model-form-plane">
        <div class="studio-model-editor-bar"><strong>型号</strong><div class="actions">
          ${button('models', state.preset.documentedVideoApi ? '查看官方型号' : '获取可用型号')}${state.manual || state.preset.modelsManual === false ? '' : button('manual', '手动添加')}
        </div></div>
        ${
          visible.length
            ? `<div class="studio-model-checks">
          ${visible.map((m) => `<label><input type="checkbox" data-model-check value="${esc(m.id)}"${chosen.has(m.id) ? ' checked' : ''}${wrongKind(m.id) ? ' disabled' : ''}><span>${esc(m.name)}${wrongKind(m.id) ? '（非文字模型）' : ''}</span>${m.name === m.id ? '' : `<code>${esc(m.id)}</code>`}</label>`).join('')}
        </div>`
            : '<p class="muted">获取渠道型号，或手动填写型号 ID。</p>'
        }
        ${visible.length < ordered.length ? button('more-models', `查看其余 ${ordered.length - visible.length} 个型号`) : ''}
        ${state.manual ? `<label>型号 ID<input data-field="manualModel" spellcheck="false" maxlength="300"></label>${button('add-model', '加入已选型号')}` : ''}
      </div>`;
    }

    function apiMarkup() {
      const p = state.preset;
      const saved = state.original?.apiKeyConfigured ? '留空保留已保存的凭据' : '';
      const isVidu = ['vidu-image', 'vidu-video'].includes(p.id);
      return `<div class="studio-model-form-plane studio-model-form-two">
        ${vendorPicker()}
        ${
          p.credentialType === 'aksk'
            ? secretField('Access Key', 'accessKey', saved) +
              secretField('Secret Key', 'secretKey', saved)
            : secretField(
                esc(p.keyLabel || 'API Key'),
                'key',
                saved ||
                  (p.keyOptional || p.requiresKey === false ? '可留空' : '填写所选服务商的密钥')
              )
        }
        ${
          p.endpointLabel
            ? `<label>${esc(p.endpointLabel)}<input data-field="baseUrl" type="url" spellcheck="false" value="${esc(state.baseUrl)}" placeholder="${esc(p.endpointPlaceholder || '')}"></label>`
            : p.sites
              ? `<label>API 账号站点<select data-field="region">${p.sites.map((site) => option(site.url, site.name, state.baseUrl)).join('')}</select></label>`
              : isVidu
                ? `<label>Vidu API 账号站点<select data-field="region">
          ${option('https://api.vidu.cn', '中国大陆', state.baseUrl)}
          ${option('https://api.vidu.com', '国际站', state.baseUrl)}
          ${option('custom', '自定义地址', state.baseUrl.startsWith('https://api.vidu.') && ['https://api.vidu.cn', 'https://api.vidu.com'].includes(state.baseUrl) ? '' : 'custom')}
        </select></label>`
                : ''
        }
        ${providerWebsiteLink(p)}
      </div>
      ${providerHelpMarkup(p)}
      ${modelList()}
      <details data-model-advanced${state.advanced ? ' open' : ''}><summary>高级设置</summary>
        <div class="studio-model-form-two">
          <label>连接名称<input data-field="name" maxlength="100" value="${esc(state.name)}"></label>
          ${p.documentedVideoApi ? '' : `<label>API 基础地址<input data-field="baseUrl" type="url" spellcheck="false" value="${esc(state.baseUrl)}"></label>`}
          ${
            isText
              ? `<label>接口协议<select data-field="protocol">
            ${option('openai', 'OpenAI 兼容', state.protocol)}
            ${option('anthropic', 'Anthropic Messages', state.protocol)}
          </select></label><label>上下文窗口（可选）<input data-field="context" type="number" min="8192" max="2097152" value="${esc(state.context)}"></label>
          <label class="studio-inline-check"><input data-field="vision" type="checkbox"${state.vision ? ' checked' : ''}>此型号支持图片输入</label>`
              : ''
          }
        </div>
        ${
          p.needsWorkflow
            ? `<label>工作流 ID<input data-field="workflowId" value="${esc(state.workflowId)}"></label>
          <label>工作流请求模板（JSON）<textarea data-field="workflowTemplate" rows="4" spellcheck="false">${esc(state.workflowTemplate)}</textarea></label>`
            : ''
        }
      </details>`;
    }

    function cliTokenMarkup() {
      if (state.preset.credentialType === 'api-key') {
        const saved = state.original?.apiKeyConfigured ? '留空保留已保存的密钥' : '';
        return `${state.preset.cliChannelId === 'runninghub' ? '<p class="studio-cli-note">使用 RunningHub 工作台里的企业级共享 API Key。</p>' : ''}<div class="studio-model-form-two">
          ${secretField(esc(state.preset.keyLabel || 'API Key'), 'key', saved)}
          ${state.preset.endpointLabel ? `<label>${esc(state.preset.endpointLabel)}<input data-field="cliApiBase" type="url" spellcheck="false" value="${esc(state.cliApiBase)}" placeholder="https://工作空间ID.cn-beijing.maas.aliyuncs.com"></label>` : ''}
        </div><div class="actions">${button('guide', '打开官方说明')}${button('check', '检查配置')}</div>`;
      }
      const alternatives = (listing.accounts || []).filter(
        (a) =>
          a.primary?.cliChannelId === 'vidu' &&
          a.primary.apiKeyConfigured &&
          a.primary.id !== state.original?.id
      );
      return `<p class="studio-cli-note">登录 Vidu 后，点左下角头像，选择「Vidu Token」并复制。</p>
      <div class="studio-model-form-two">
        ${secretField('Vidu 网页 Token', 'key', state.original?.apiKeyConfigured ? '留空保留已保存的 Token' : '粘贴 Vidu Token')}
        ${
          alternatives.length
            ? `<label>或复用已有 Vidu 账号<select data-field="reuseProviderId">
          ${option('', '请选择已有连接', state.reuseProviderId)}
          ${alternatives.map((a) => option(a.primary.id, a.name || a.primary.name, state.reuseProviderId)).join('')}
        </select></label>`
            : ''
        }
      </div><div class="actions">${button('open-vidu', '打开 Vidu 登录')}${button('check', '验证并连接', true)}${button('guide', '查看取 Token 说明')}</div>`;
    }

    function codexMarkup() {
      const { probe, setup } = state;
      const { enabled, phase, installed, maskedAccount, hasBinding } = probe || {};
      const label =
        {
          off: '已关闭',
          unverified: '待验证',
          starting: '正在开始验证',
          waiting: '等待官方登录',
          checking: '正在核对账号',
          confirm: '待确认绑定',
          verified: '已验证',
          rejected: '验证未通过',
          expired: '授权已失效',
          unavailable: '暂时无法验证'
        }[phase] || '正在检查';
      if (state.verificationPage) {
        const pending = ['starting', 'waiting', 'checking', 'confirm'].includes(phase);
        return `<div class="studio-model-form-plane studio-cli-form">
          <div class="studio-model-editor-bar"><h4>验证 Codex 账号</h4>${button('codex-auth-back', '返回 Codex 设置')}</div>
          <p class="muted">请在官方页面确认自己的 ChatGPT 账号。本次授权只绑定当前 REIGNIX 账号。</p>
          <p class="studio-connection-status" role="status">${label}</p>
          ${probe?.deviceCode ? `<p>设备码 <code>${esc(probe.deviceCode)}</code></p>` : ''}
          ${phase === 'confirm' ? `<p>确认使用 <strong>${esc(probe.pendingAccount)}</strong></p>` : ''}
          ${phase === 'waiting' ? '<p class="muted">在浏览器完成登录后，返回这里确认账号。</p>' : ''}
          <div class="actions">
            ${installed && enabled && !pending ? button('codex-browser', '开始网页登录', true) + button('codex-device', '使用设备码') : ''}
            ${probe?.canOpen ? button('codex-open', '打开官方验证页', true) : ''}
            ${phase === 'confirm' ? button('codex-confirm', '确认绑定此账号', true) : ''}
            ${pending || phase === 'rejected' ? button('codex-cancel', '取消验证') : ''}
          </div>
        </div>`;
      }
      return `<div class="studio-model-form-plane studio-cli-form">
        <div class="studio-model-editor-bar"><strong>Codex 渠道</strong>
          <label class="studio-codex-switch"><input type="checkbox" role="switch" aria-label="启用 Codex 渠道" data-codex-switch data-access-view
          ${enabled ? ' checked' : ''}${!probe ? ' disabled' : ''}>启用渠道</label>
        </div>
        <p class="muted">用自己的 ChatGPT 套餐对话。授权只对当前 REIGNIX 账号生效。</p>
        <div class="studio-model-editor-bar">
          <span class="studio-connection-status${probe?.loggedIn ? ' is-verified' : ''}" role="status">${label}</span>
          ${maskedAccount ? `<span>${esc(maskedAccount)}</span>` : ''}
        </div>
        ${hasBinding && !enabled ? '<p class="muted">本机授权已保留，通道暂停使用。</p>' : ''}
        ${setup?.state === 'running' ? '<p role="status">正在安装官方 CLI…</p>' : ''}
        <div class="actions">
          ${enabled && installed ? button('codex-verify', hasBinding ? '重新验证' : '验证', !probe.loggedIn) + button('codex-page', '验证页') : ''}
          ${hasBinding ? button('codex-logout', '退出授权') : ''}
          ${installed === false && setup?.state !== 'running' ? (setup?.canInstall ? button('install', '安装 CLI', true) : button('guide', '查看官方安装说明')) + button('check', '重新检测') : ''}
        </div>
        ${
          probe?.loggedIn
            ? `<label>渠道模型<select data-field="model">
          ${uniqueModels([...state.models, ...(state.model ? [state.model] : [])])
            .map((m) =>
              option(m.id, m.id === 'codex-default' ? '跟随 Codex 默认' : m.name, state.model)
            )
            .join('')}
        </select></label>
        ${state.sample ? `<p class="studio-cli-note" role="status">${esc(state.sample)}</p>` : ''}
        <p class="muted">试用和正式对话计入此账号套餐。型号权限以官方账号为准。</p>`
            : ''
        }
      </div>`;
    }

    function cliMarkup() {
      if (isText) return codexMarkup();
      const { setup, probe } = state;
      if (setup?.unavailableReason)
        return `<div class="studio-model-form-plane studio-cli-form">
          <div class="studio-model-editor-bar">${vendorPicker()}<span class="studio-connection-status" role="status">仅提供官方入口</span></div>
          <p class="studio-cli-note">${esc(setup.unavailableReason)}</p>
          <div class="actions">${button('guide', '打开即梦官方说明', true)}</div>
        </div>`;
      const token = ['token', 'api-key'].includes(state.preset.credentialType);
      const canvas = state.preset.cliChannelId === 'jimeng-canvas';
      const currentJob = setup?.state === 'running';
      const connected =
        (probe?.loggedIn || probe?.credentialConfigured) &&
        !(currentJob && setup.activity === 'logout');
      const installed = setup?.installed ?? probe?.installed;
      const readiness =
        connected && probe.loggedIn
          ? '账号已授权'
          : connected && probe.credentialConfigured
            ? '凭据已配置'
            : state.checking
              ? installed
                ? '正在检查账号…'
                : '正在检测本机 CLI…'
              : currentJob && setup.activity === 'login'
                ? '等待账号授权'
                : installed === false
                  ? 'CLI 未安装'
                  : installed
                    ? 'CLI 已安装 · 待连接账号'
                    : '未能检测 CLI';
      const amount = probe?.credit?.value;
      const creditStatus = canvas
        ? state.checking
          ? '正在刷新…'
          : Number.isFinite(amount)
            ? `剩余 ${amount}`
            : '暂未读取到积分'
        : amount != null
          ? `剩余 ${amount}`
          : '用量以官方账号为准';
      const jobText =
        setup?.activity === 'install'
          ? '正在安装官方 CLI…'
          : setup?.activity === 'logout'
            ? '正在退出此渠道账号…'
            : setup?.terminalLogin && !connected
              ? setup.message || '请按海螺授权终端的提示完成验证。'
              : connected
                ? '已读取此账号授权，可以保存连接。'
                : setup?.verificationOpened
                  ? '请在浏览器同意 CLI 授权，再回这里。'
                  : setup?.hasVerificationPage
                    ? '请打开验证页并同意 CLI 授权。'
                    : '正在准备官方授权页…';
      return `<div class="studio-model-form-plane studio-cli-form">
        <div class="studio-model-editor-bar">
          ${vendorPicker()}<span class="studio-connection-status${connected && probe.loggedIn ? ' is-verified' : ''}" role="status">${esc(readiness)}</span>
        </div>
        ${
          currentJob
            ? `<div class="studio-cli-note studio-cli-authorization"><p>${esc(jobText)}</p>
          ${setup.deviceCode ? `<p>设备码 <code>${esc(setup.deviceCode)}</code></p>` : ''}
          <div class="actions">
            ${setup.hasVerificationPage ? button('open-device', '打开验证页', true) : ''}
            ${setup.activity === 'login' && !connected ? button('check', '已授权，重新检测') : ''}
            ${button('cancel-cli', '取消本次操作')}
          </div></div>`
            : ''
        }
        ${
          !currentJob && installed === false
            ? `<div class="actions">
          ${setup?.canInstall ? button('install', '安装 CLI', true) : button('guide', '打开官方安装说明', true)}
          ${setup?.canInstall ? button('guide', '打开官方安装说明') : ''}
          ${button('check', '重新检测')}</div>
          ${setup?.installationNote ? `<p class="muted">${esc(setup.installationNote)}</p>` : ''}`
            : ''
        }
        ${
          !currentJob && installed && !connected
            ? token
              ? cliTokenMarkup()
              : `<div class="actions">
              ${setup?.canLogin ? button('login', '打开官方登录页', true) : button('guide', '打开官方登录说明', true)}
              ${setup?.canLogin ? button('guide', '官方登录说明') : ''}
              ${button('check', '重新检测')}
            </div>`
            : ''
        }
        ${!state.checking && !setup && !probe ? `<div class="actions">${button('check', '重新检测')}</div>` : ''}
        ${
          connected
            ? `<div class="studio-cli-note" role="status"><strong>${canvas ? '即梦账号积分' : esc(probe.creditLabel || '渠道账号额度')}</strong>
          <span>${esc(creditStatus)}</span></div>
          <div class="studio-model-form-two">
          ${
            state.preset.authOnly
              ? ''
              : `<label>渠道模型${
                  state.preset.modelsManual === false
                    ? `<select data-field="model">${state.models.map((m) => option(m.id, m.name, state.model)).join('')}</select>`
                    : `<input data-field="model" list="studio-cli-models" spellcheck="false" value="${esc(state.model)}" maxlength="300"${trialPending() ? ' disabled' : ''}><datalist id="studio-cli-models">${state.models.map((m) => option(m.id, m.name, state.model)).join('')}</datalist>`
                }</label>`
          }
          ${
            !isText && state.quote
              ? `<p class="muted">${
                  state.quote.value === null
                    ? '渠道未返回数值报价，按账号实际用量扣减。'
                    : `本次预计 ${esc(state.quote.value)} ${esc(state.quote.label)}`
                } · ${esc(state.quote.options.resolution)}${kind === 'video' ? ` · ${state.quote.options.duration} 秒` : ''}</p>`
              : ''
          }
          </div>
          ${
            state.sample
              ? `<div class="studio-cli-note"><strong>${isText ? '试用对话已返回' : '试生成已完成'}</strong>
            <span>${esc(state.sample)}</span></div>`
              : ''
          }
          ${token && !trialPending() ? `<details><summary>${state.preset.credentialType === 'token' ? '更换 Vidu 网页账号' : '更换 API Key'}</summary>${cliTokenMarkup()}</details>` : ''}
          ${
            canvas
              ? `<p class="muted">生成前显示即梦报价，确认后自动取回成片。</p>
          <div class="actions">${button('open-canvas', '打开即梦全能画布')}${!currentJob ? button('check', '刷新积分') : ''}${setup?.canLogout && !currentJob ? button('logout-cli', '退出此渠道') : ''}</div>`
              : !token && setup?.canLogout && !currentJob && !trialPending()
                ? button('logout-cli', '退出此渠道')
                : ''
          }
          `
            : ''
        }
      </div>`;
    }

    function render(focus = '') {
      if (closed || !root.isConnected) return;
      const connected =
        mode === 'cli' &&
        (state.probe?.loggedIn || state.probe?.credentialConfigured) &&
        (isText || !state.checking) &&
        !(state.setup?.state === 'running' && state.setup.activity === 'logout') &&
        !state.verificationPage;
      root.innerHTML = `<div class="studio-model-editor">
        <button type="button" class="studio-editor-back" data-access-view data-connection-action="back">← 返回模型设置</button>
        <div class="studio-model-editor-bar"><h3>${original ? '管理模型连接' : '添加模型服务'}</h3><span class="badge">${labels[kind]}</span></div>
        ${
          original
            ? ''
            : `<div class="studio-model-mode" role="group" aria-label="接入方式">
          <button type="button" data-model-mode="api" aria-pressed="${mode === 'api'}">API 接入</button>
          ${cliPresets.length ? `<button type="button" data-model-mode="cli" aria-pressed="${mode === 'cli'}">CLI 接入</button>` : ''}
        </div>`
        }
        ${
          !state.preset || legacy(previous)
            ? '<p class="muted">此连接沿用已有配置。可返回模型设置，通过官方 Codex CLI 新增并分配型号。</p>'
            : `<fieldset class="studio-model-editor-fields"${busy ? ' disabled' : ''}>${mode === 'api'
              ? apiMarkup()
              : providerWebsiteLink(state.preset) + providerHelpMarkup(state.preset) + cliMarkup()}</fieldset>`
        }
        <footer class="studio-model-editor-bar studio-model-editor-footer">
          <p data-connection-feedback class="${state.problem ? 'status-error' : 'muted'}" role="${state.problem ? 'alert' : 'status'}">${esc(state.feedback)}</p>
          <div class="actions">
            ${original && onRemove ? button('remove', '删除连接') : ''}
            ${state.preset && !legacy(previous) && mode === 'api' ? button('save-api', isText ? '测试并保存' : state.preset.documentedVideoApi ? '保存连接' : '检查并保存', true) : ''}
            ${connected && isText ? (state.textVerified ? button('save-cli', '保存连接', true) : button('sample-text', '试一句对话', true)) : ''}
            ${
              connected && !isText && !state.preset?.authOnly
                ? button('save-cli', state.sample ? '完成' : '保存连接', !state.sample) +
                  (state.sample || state.preset.requiresTaskQuote
                    ? ''
                    : state.trial
                      ? button('trial-status', '查看试生成进度', true)
                      : state.quote
                        ? button(
                            'run-trial',
                            kind === 'video' ? '确认试生视频' : '确认试生图片',
                            true
                          )
                        : button('quote', '保存并查试生成报价'))
                : ''
            }
          </div>
        </footer>
      </div>`;
      root.querySelectorAll('[data-field]').forEach((input) => {
        if (['key', 'accessKey', 'secretKey'].includes(input.dataset.field))
          input.value = state[input.dataset.field];
      });
      const advanced = find('[data-model-advanced]');
      if (advanced)
        advanced.ontoggle = () => {
          state.advanced = advanced.open;
        };
      if (busy) {
        for (const item of root.querySelectorAll(
          '.studio-model-editor-footer button, [data-model-mode]'
        ))
          item.disabled = true;
      }
      if (state.checking) {
        const check = find('[data-connection-action="check"]');
        if (check) check.disabled = true;
      }
      if (focus) find(focus)?.focus();
    }

    function renderStatus() {
      const focused = root.ownerDocument?.activeElement;
      const attribute = root.contains?.(focused)
        ? ['data-field', 'data-connection-action', 'data-model-mode'].find((name) =>
            focused.hasAttribute(name)
          )
        : null;
      const selector = attribute ? `[${attribute}="${focused.getAttribute(attribute)}"]` : '';
      const selection = focused?.selectionStart;
      const end = focused?.selectionEnd;
      render();
      const replacement = selector && find(selector);
      if (replacement && !replacement.disabled) {
        replacement.focus({ preventScroll: true });
        if (typeof selection === 'number') replacement.setSelectionRange?.(selection, end);
      }
    }

    function payload() {
      const p = state.preset;
      const key =
        p.credentialType === 'aksk' && (state.accessKey || state.secretKey)
          ? (() => {
              if (!state.accessKey || !state.secretKey)
                throw Error('请同时填写 Access Key 和 Secret Key。');
              return JSON.stringify({ accessKey: state.accessKey, secretKey: state.secretKey });
            })()
          : state.key.trim();
      const draft = {
        id: state.original?.id,
        name: state.name.trim() || p.name,
        vendorId: p.id,
        model: state.model.trim(),
        ...(key ? { apiKey: key } : {})
      };
      if (mode === 'cli')
        return {
          ...draft,
          ...(p.endpointLabel && state.cliApiBase.trim()
            ? { cliApiBase: state.cliApiBase.trim() }
            : {}),
          ...(state.reuseProviderId && !key ? { reuseProviderId: state.reuseProviderId } : {})
        };
      draft.baseUrl = state.baseUrl.trim();
      if (!draft.baseUrl) throw Error('请填写 API 基础地址。');
      const sameAddress =
        draft.baseUrl.replace(/\/$/, '') === (state.original?.baseUrl || '').replace(/\/$/, '');
      const retainedKey =
        state.original?.apiKeyConfigured &&
        state.original.vendorId === p.id &&
        sameAddress &&
        (!isText || state.original.protocol === state.protocol);
      if (!key && !retainedKey && !p.keyOptional && p.requiresKey !== false)
        throw Error('请填写所选服务商的 API Key。');
      if (isText)
        return {
          ...draft,
          protocol: state.protocol,
          ...(String(state.context).trim()
            ? { contextWindowTokens: Number(state.context) }
            : state.original?.contextWindowTokens
              ? { contextWindowTokens: null }
              : {}),
          visionEnabled: state.vision
        };
      return {
        ...draft,
        ...(p.needsWorkflow
          ? { workflowId: state.workflowId, workflowTemplate: state.workflowTemplate }
          : {})
      };
    }

    async function savedCli(ticket) {
      if (!state.model.trim()) throw Error('请选择或填写渠道模型。');
      const model =
        state.preset.modelsManual === false &&
        state.models.find((m) => m.id === state.model.trim());
      if (state.preset.modelsManual === false && !model) throw Error('请选择当前渠道提供的型号。');
      if (state.trialProvider?.model === state.model.trim() && !state.key && !state.reuseProviderId)
        return state.trialProvider;
      const p = payload();
      let result;
      if (isText) {
        result = await command('assistant.accounts.save', {
          ...p,
          vendorId: 'codex-cli',
          models: [p.model],
          defaultModel: p.model
        });
      } else {
        result = await command('generation.accounts.save', {
          ...p,
          kind,
          accountName: p.name,
          availableModels: uniqueModels([
            ...(original?.models || []),
            model || { id: p.model, name: p.model }
          ])
        });
      }
      const provider =
        result?.profiles?.find((entry) => entry.model === p.model) || result?.primary;
      if (!provider?.id) throw Error('未能读取已保存的连接，请刷新后确认。');
      if (!active(ticket)) return provider;
      state.original = provider;
      state.key = '';
      state.reuseProviderId = '';
      state.trialProvider = provider;
      return provider;
    }

    async function saveApi(ticket) {
      const args = payload();
      const defaults = [...state.chosen];
      if (!defaults.length) throw Error('请至少勾选一个型号。');
      if (defaults.some(wrongKind)) throw Error('请选择文字对话模型。');
      const chosen = defaults.includes(args.model) ? args.model : defaults[0];
      if (isText) {
        for (const model of defaults) {
          const test = await command('assistant.providers.test', {
            ...args,
            model,
            testTools: true
          });
          if (!active(ticket)) return;
          if (!test.ok) throw Error('型号 ' + model + ' 未通过连接测试。');
        }
        await command('assistant.accounts.save', {
          ...args,
          model: chosen,
          models: defaults,
          defaultModel: chosen
        });
      } else {
        await command('generation.providers.models', { ...args, model: chosen });
        if (!active(ticket)) return;
        await command('generation.accounts.save', {
          ...args,
          kind,
          model: chosen,
          accountName: args.name,
          availableModels: uniqueModels([...(original?.models || []), ...defaults])
        });
      }
    }

    function channelId() {
      return isText ? 'codex' : state.preset.cliChannelId;
    }

    async function checkCli(ticket) {
      if (!isText) return checkMediaCli(ticket);
      if (!state.preset || !active(ticket)) return;
      const [setup, probe] = await Promise.all([
        command('cli.setup.get', { channelId: channelId() }),
        command('cli.text.probe')
      ]);
      if (!active(ticket)) return;
      state.setup = setup;
      state.probe = probe;
      state.problem = ['expired', 'rejected', 'unavailable'].includes(probe.phase);
      if (probe.loggedIn || probe.credentialConfigured) {
        state.models = uniqueModels(probe.models);
        if (!state.model) state.model = 'codex-default';
        state.models.unshift({ id: 'codex-default', name: '跟随 Codex 默认' });
      }
      state.feedback = probe.message || '';
    }

    async function checkMediaCli(ticket, { inspectLogin = false, knownSetup } = {}) {
      if (!active(ticket) || !state.preset) return;
      const channel = channelId();
      const draft = state;
      const request = Symbol('media CLI check');
      const current = () => active(ticket) && draft.readTicket === request;
      draft.readTicket = request;
      draft.checking = true;
      draft.feedback = '';
      draft.problem = false;
      renderStatus();
      try {
        const setup = knownSetup || (await command('cli.setup.get', { channelId: channel }));
        if (!current()) return;
        draft.setup = setup;
        if (setup.unavailableReason) {
          draft.probe = null;
          return;
        }
        if (setup.state === 'running') {
          void watchCli(ticket);
          if (!inspectLogin || setup.activity !== 'login') return;
        }
        if (setup.installed === false) {
          draft.probe = null;
          if (setup.state === 'failed') {
            draft.problem = true;
            draft.feedback = setup.message || '安装未完成，请查看官方安装说明。';
          }
          return;
        }
        renderStatus();
        const args = {
          ...payload(),
          ...(inspectLogin || knownSetup ? { refreshAuth: true } : {})
        };
        const probe = await command('cli.channels.probe', args);
        if (!current()) return;
        draft.probe = probe;
        if (probe.loggedIn || probe.credentialConfigured) {
          const knownModels = draft.preset.modelsManual === false ? draft.preset.models : [];
          draft.models = uniqueModels(probe.models?.length ? probe.models : knownModels);
          if (
            !draft.model ||
            (draft.preset.modelsManual === false && !draft.models.some((m) => m.id === draft.model))
          )
            draft.model = draft.models[0]?.id || '';
        } else if (setup.state === 'failed') {
          draft.problem = true;
          draft.feedback = setup.message || '授权未完成，请重新打开官方登录页。';
        } else if (inspectLogin || (setup.state === 'complete' && setup.activity === 'login')) {
          draft.feedback = '还未读取到授权。请在验证页同意 CLI 授权，再重新检测。';
        } else if (args.apiKey || args.reuseProviderId || draft.original?.apiKeyConfigured) {
          draft.problem = true;
          draft.feedback =
            channel === 'vidu' && probe.message
              ? probe.message
              : '未能确认此渠道的凭据，请核对账号和凭据后重试。';
        } else if (!probe.installed) {
          draft.feedback = 'CLI 已安装，暂时无法读取授权状态。请重新检测。';
        }
        if (setup.state === 'cancelled') draft.feedback = setup.message || '操作已取消。';
      } catch (error) {
        if (!current()) return;
        draft.problem = true;
        draft.feedback = errorText(error);
      } finally {
        if (draft.readTicket === request) {
          draft.checking = false;
          draft.readTicket = null;
          if (active(ticket)) renderStatus();
        }
      }
    }

    async function watchCli(ticket) {
      const draft = state;
      if (draft.watchingCli === ticket) return;
      draft.watchingCli = ticket;
      try {
        for (let n = 0; n < 370 && active(ticket); n++) {
          await sleep(1600);
          if (!active(ticket)) return;
          const previousSetup = draft.setup;
          const setup = await command('cli.setup.get', { channelId: channelId() });
          if (!active(ticket)) return;
          if (draft.setup !== previousSetup) continue;
          if (setup.state !== 'running') {
            await checkMediaCli(ticket, { knownSetup: setup });
            return;
          }
          if (
            setup.deviceCode !== previousSetup?.deviceCode ||
            setup.hasVerificationPage !== previousSetup?.hasVerificationPage ||
            setup.verificationOpened !== previousSetup?.verificationOpened ||
            setup.message !== previousSetup?.message
          ) {
            draft.setup = setup;
            renderStatus();
          }
        }
      } catch (error) {
        report(error, ticket);
      } finally {
        if (draft.watchingCli === ticket) draft.watchingCli = null;
      }
    }

    async function watchCodex(ticket) {
      if (state.watchingCodex) return;
      const draft = state;
      draft.watchingCodex = true;
      try {
        for (let n = 0; n < 600 && active(ticket); n++) {
          if (!['starting', 'waiting', 'checking'].includes(draft.probe?.phase)) return;
          await sleep(1200);
          if (!active(ticket)) return;
          const before = draft.probe;
          await checkCli(ticket);
          if (
            active(ticket) &&
            (before.phase !== draft.probe?.phase || before.deviceCode !== draft.probe?.deviceCode)
          )
            render();
        }
      } finally {
        draft.watchingCodex = false;
      }
    }

    function showTrial(task) {
      state.trial = task;
      if (task.status === 'complete' && task.assetIds?.length) {
        state.sample = '产物已存入作品「模型试用」素材库。';
        state.feedback = task.message;
      } else {
        state.feedback = task.error || task.message || '任务已登记，可查询原任务。';
        state.problem = ['failed', 'submission_unknown'].includes(task.status);
      }
    }

    async function watchTrial(ticket) {
      for (let n = 0; n < 300 && active(ticket) && mediaTrials.has(state.trial?.status); n++) {
        await sleep(1500);
        if (!active(ticket)) return;
        const task = await command('generation.get', {
          id: state.trial.id,
          projectId: state.trial.projectId
        });
        if (!active(ticket)) return;
        const changed = state.trial.status !== task.status || state.trial.message !== task.message;
        showTrial(task);
        if (changed) render();
        if (state.sample) {
          const message = state.feedback;
          await checkCli(ticket);
          if (active(ticket)) {
            state.feedback = message;
            render();
          }
        }
      }
    }

    async function operation(action, ticket) {
      if (action.startsWith('codex-')) {
        const type = action.slice(6);
        if (type === 'auth-back') {
          state.verificationPage = false;
          return;
        }
        if (type === 'verify' || type === 'page') {
          state.verificationPage = true;
        } else if (type === 'browser' || type === 'device') {
          clearTrialChoice();
          await command('cli.codex.begin', { device: type === 'device' });
        } else if (type === 'toggle-on' || type === 'toggle-off') {
          clearTrialChoice();
          await command('cli.codex.enable', { enabled: type === 'toggle-on' });
        } else {
          if (type === 'logout' && !global.confirm('退出当前 REIGNIX 账号的 Codex 授权？')) return;
          if (type === 'logout') clearTrialChoice();
          const result = await command('cli.codex.' + type);
          if (!active(ticket)) return;
          if (type === 'logout' && result.loginCacheCleared === false) {
            state.feedback = '连接已断开，本机 CLI 未能清掉这次授权的缓存。';
            state.problem = true;
          }
          if (type === 'confirm') state.verificationPage = false;
        }
        if (!active(ticket)) return;
        const notice = state.feedback;
        await checkCli(ticket);
        if (!active(ticket)) return;
        if (notice && type === 'logout') state.feedback = notice;
        watchCodex(ticket).catch((error) => report(error, ticket));
        return;
      }
      if (action === 'check') {
        await checkCli(ticket);
        if (active(ticket) && isText) watchCodex(ticket).catch((error) => report(error, ticket));
        return;
      }
      if (['guide', 'open-device', 'open-vidu', 'open-canvas'].includes(action))
        return command('cli.setup.open', {
          channelId: channelId(),
          page: action === 'open-device' ? 'device' : action === 'guide' ? 'guide' : 'account',
          ...(action === 'guide' && { providerId: state.preset.id })
        });
      if (['install', 'login', 'logout-cli', 'cancel-cli'].includes(action)) {
        const operation =
          action === 'install'
            ? 'install'
            : action === 'cancel-cli'
              ? 'cancel'
              : action === 'logout-cli'
                ? 'logout'
                : 'login';
        const result = await command('cli.setup.' + operation, {
          channelId: channelId()
        });
        if (!active(ticket)) return;
        state.setup = result;
        if (!isText && (action === 'logout-cli' || action === 'login')) {
          clearTrialChoice();
          state.probe = null;
          state.trialProvider = null;
        }
        if (result.state === 'running') void watchCli(ticket);
        else if (!isText) void checkMediaCli(ticket, { knownSetup: result });
        else await checkCli(ticket);
      } else if (action === 'models') {
        const result = await command(
          isText ? 'assistant.providers.models' : 'generation.providers.models',
          payload()
        );
        if (!active(ticket)) return;
        state.models = uniqueModels([
          ...(result.models || []),
          ...state.models.filter((m) => state.chosen.has(m.id))
        ]);
        state.feedback = result.message || '型号已读取。请选择要保存的型号。';
      } else if (action === 'save-api') {
        await saveApi(ticket);
        if (active(ticket)) await finish('已保存模型连接。');
      } else if (action === 'sample-text') {
        const result = await command('cli.text.sample', { model: state.model.trim() });
        if (!active(ticket)) return;
        state.textVerified = result.ok === true;
        state.sample = result.text;
        state.feedback = '试用使用当前 ChatGPT 账号的套餐额度。';
      } else if (action === 'save-cli') {
        await savedCli(ticket);
        if (active(ticket)) await finish('已保存 CLI 模型连接。');
      } else if (action === 'quote') {
        const p = await savedCli(ticket);
        if (!active(ticket)) return;
        const quote = await command('generation.trial.quote', { providerId: p.id, model: p.model });
        if (!active(ticket)) return;
        state.quote = quote;
        state.feedback = '连接已保存。确认后才会提交试生成，产物保存到「模型试用」。';
      } else if (action === 'run-trial') {
        const p = state.trialProvider;
        if (
          !p ||
          !state.quote ||
          !(state.probe?.loggedIn || state.probe?.credentialConfigured) ||
          p.model !== state.model.trim()
        )
          throw Error('请确认当前连接与型号后重新查询试用规格。');
        state.trialRequestId ||= global.crypto.randomUUID();
        const task = await command('generation.trial.start', {
          providerId: p.id,
          model: p.model,
          requestId: state.trialRequestId,
          confirm: true
        });
        if (!active(ticket)) return;
        showTrial(task);
        watchTrial(ticket).catch((error) => report(error, ticket));
      } else if (action === 'trial-status') {
        const task = await command('generation.get', {
          id: state.trial.id,
          projectId: state.trial.projectId,
          ...(state.trial.canResume && !mediaTrials.has(state.trial.status)
            ? { refresh: true }
            : {})
        });
        if (active(ticket)) showTrial(task);
      } else if (
        action === 'remove' &&
        global.confirm('移除这套连接？已有作品、素材和任务记录会保留。')
      ) {
        await onRemove(original.id);
        if (active(ticket)) await finish('已移除模型连接。');
      }
    }

    async function finish(message) {
      backToOverview();
      await onSaved(message);
    }

    function report(error, ticket) {
      if (!active(ticket)) return;
      state.feedback = errorText(error);
      state.problem = true;
      render();
    }

    async function act(action) {
      if (busy || closed) return;
      if (owner !== currentAccount() || global.SJAccess?.canConfigureModels?.() === false) return backToOverview();
      if (!isText && mode === 'cli' && action === 'check') {
        if (!state.checking)
          await checkMediaCli(generation, {
            inspectLogin: state.setup?.state === 'running' && state.setup.activity === 'login'
          });
        return;
      }
      if (action === 'manual') {
        state.manual = true;
        render('[data-field="manualModel"]');
        return;
      }
      if (action === 'more-models') {
        state.showAll = true;
        render();
        return;
      }
      if (action === 'add-model') {
        const id = find('[data-field="manualModel"]').value.trim();
        if (!id || /[\r\n\0]/.test(id)) {
          report(Error('请输入有效的型号 ID。'), generation);
          return;
        }
        if (wrongKind(id)) {
          report(Error('请选择文字对话模型。图片、视频和语音模型可在对应分区配置。'), generation);
          return;
        }
        state.models = uniqueModels([...state.models, id]);
        state.chosen.add(id);
        state.model ||= id;
        state.manual = false;
        state.feedback = '';
        state.problem = false;
        render();
        return;
      }
      const ticket = generation;
      busy = true;
      if (
        !isText &&
        mode === 'cli' &&
        !['guide', 'open-device', 'open-vidu', 'open-canvas'].includes(action)
      ) {
        state.readTicket = null;
        state.checking = false;
      }
      state.problem = false;
      render();
      try {
        await operation(action, ticket);
      } catch (error) {
        report(error, ticket);
      } finally {
        if (active(ticket)) {
          busy = false;
          render();
        }
      }
    }

    root.onclick = (event) => {
      if (owner !== currentAccount()) return backToOverview();
      const control = event.target.closest('button');
      if (!control || control.disabled) return;
      if (control.dataset.connectionAction === 'back') {
        backToOverview();
        return;
      }
      const nextMode = control.dataset.modelMode;
      if (nextMode && !busy && mode !== nextMode) {
        generation++;
        mode = nextMode;
        drafts[mode] ||= draft(list()[0]);
        state = drafts[mode];
        if (!isText && mode === 'cli') {
          state.readTicket = null;
          state.checking = false;
        }
        render(`[data-model-mode="${mode}"]`);
        if (mode === 'cli') void act('check');
      } else if (control.dataset.connectionAction) {
        void act(control.dataset.connectionAction);
      }
    };
    root.oninput = (event) => {
      const { field } = event.target.dataset;
      if (field && !['vendor', 'region', 'manualModel', 'reuseProviderId'].includes(field)) {
        state[field] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
        if (field === 'model') clearTrialChoice();
        if (mode === 'cli' && ['key', 'cliApiBase'].includes(field)) {
          const refreshForm =
            state.probe?.loggedIn || state.probe?.credentialConfigured || state.checking;
          if (field === 'key' && state.key.trim()) state.reuseProviderId = '';
          clearAccountVerification();
          if (refreshForm) {
            renderStatus();
          } else {
            const reusePicker = find('[data-field="reuseProviderId"]');
            if (reusePicker) reusePicker.value = state.reuseProviderId;
          }
        }
      }
    };
    root.onchange = (event) => {
      if (owner !== currentAccount()) return backToOverview();
      if (busy) return;
      if (event.target.hasAttribute('data-codex-switch')) {
        void act(event.target.checked ? 'codex-toggle-on' : 'codex-toggle-off');
        return;
      }
      const { field } = event.target.dataset;
      if (field === 'vendor') {
        const p = list().find((item) => item.id === event.target.value);
        if (!p || p === state.preset) return;
        generation++;
        drafts[mode] = state = draft(p);
        render('[data-field="vendor"]');
        if (mode === 'cli') void act('check');
      } else if (field === 'region') {
        state.baseUrl = event.target.value === 'custom' ? '' : event.target.value;
        state.advanced = event.target.value === 'custom';
        render('[data-field="region"]');
      } else if (field === 'reuseProviderId') {
        state.reuseProviderId = event.target.value;
        if (state.reuseProviderId) state.key = '';
        clearAccountVerification();
        render('[data-field="reuseProviderId"]');
      } else if (field === 'model') {
        render('[data-field="model"]');
      } else if (event.target.hasAttribute('data-model-check')) {
        if (event.target.checked) state.chosen.add(event.target.value);
        else state.chosen.delete(event.target.value);
      }
    };
    root.onkeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        backToOverview();
      }
    };
    overview.hidden = true;
    root.hidden = false;
    render('[data-connection-action="back"]');
    if (mode === 'cli' && !legacy(previous)) void act('check');
  }

  global.SJModelSettings = { openEditor, renderConnections, providerWebsiteLink };
})(window);
