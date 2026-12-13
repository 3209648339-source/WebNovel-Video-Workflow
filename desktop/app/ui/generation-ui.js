/* Media model settings and image generation are owned by the local runtime. */
(function (global) {
  'use strict';
  const MODE_NAMES = {
    'text-to-image': '文字生图',
    'image-to-image': '参考图生图',
    'text-to-video': '文生视频',
    'image-to-video': '图生视频',
    'first-last-frame': '首尾帧生成',
    'multimodal-to-video': '全能参考',
    external: '外接 Agent 自带模型'
  };
  const STATUS_NAMES = {
    queued: '排队中',
    submitting: '提交中',
    processing: '生成中',
    downloading: '下载产物',
    complete: '已完成',
    failed: '失败',
    submission_unknown: '提交结果待核实',
    waiting_external: '等待外接 Agent 产物',
    awaiting_credit_approval: '待确认即梦积分',
    cancelled: '已取消',
    interrupted: '已中断'
  };
  const ROLE_NAMES = {
    first_frame: '首帧',
    last_frame: '尾帧',
    character: '人物参考',
    scene: '场景参考',
    object: '物品参考',
    reference_image: '参考图片'
  };
  const ACTIVE = new Set(['queued', 'submitting', 'processing', 'downloading']);
  let hooks = {};
  const providerSettingsRequests = new WeakMap();
  const providerFeedback = new Map();
  global.addEventListener?.('sj-access-changed', () => providerFeedback.clear());
  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const arr = (value, key) => (Array.isArray(value) ? value : value?.[key] || []);
  const providerHelpUrl = (value) => {
    try {
      const u = new URL(value);
      return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u.href : '';
    } catch {
      return '';
    }
  };
  function providerWebsite(p) {
    const url = providerHelpUrl(p?.websiteUrl),
      name = p?.name || '自定义服务';
    return url
      ? `<a class="mg-provider-website" data-provider-website href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(name)} · 官网 / 控制台 ↗</a>`
      : `<span>${esc(name)} · 请使用提供商给出的官网</span>`;
  }
  const command = (name, args = {}) => {
    if (typeof hooks.command !== 'function')
      throw new Error('媒体生成接口尚未连接，请重新打开软件。');
    return hooks.command(name, args);
  };
  function showError(target, e) {
    target.textContent = e?.message || String(e);
    target.classList.add('mg-error');
  }
  function dialog(title) {
    const el = document.createElement('dialog');
    el.className = 'mg-dialog';
    el.innerHTML = `<form><header><h2>${esc(title)}</h2><button type="button" class="mg-close" data-access-view aria-label="关闭">×</button></header><div class="mg-body"></div><p class="mg-feedback" role="status" aria-live="polite"></p><footer></footer></form>`;
    document.body.append(el);
    el.showModal();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      el.close();
      el.remove();
    };
    el.querySelector('.mg-close').onclick = close;
    el.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
    return {
      el,
      form: el.querySelector('form'),
      body: el.querySelector('.mg-body'),
      feedback: el.querySelector('.mg-feedback'),
      footer: el.querySelector('footer'),
      close,
      get closed() {
        return closed;
      }
    };
  }
  function btn(text, fn, primary = false) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    if (['关闭', '取消', '停止本地等待', '刷新任务状态'].includes(text)) b.dataset.accessView = '';
    if (primary) b.className = 'mg-primary';
    b.onclick = fn;
    return b;
  }
  function lock(d, value) {
    d.el.querySelectorAll('input,select,textarea,button').forEach((el) => {
      if (!el.classList.contains('mg-close'))
        el.disabled = value || el.dataset.accountLocked === 'true';
    });
  }
  function taskLabel(task) {
    if (!task) return '尚未生成';
    const progress =
      Number.isFinite(task.progress) && task.progress > 0 && task.progress < 100
        ? ` · ${Math.round(task.progress)}%`
        : '';
    return (STATUS_NAMES[task.status] || task.status) + progress;
  }
  async function renderSettings(element, kind) {
    if (!element) return;
    const kinds = kind === 'image' || kind === 'video' ? [kind] : ['image', 'video'];
    const epoch = (providerSettingsRequests.get(element) || 0) + 1;
    providerSettingsRequests.set(element, epoch);
    element.classList.add('mg-settings');
    element.classList.remove('mg-error');
    element.textContent = '正在读取本机模型配置…';
    try {
      const studio = !!(kind && element.closest('.studio-settings') && global.SJModelSettings);
      const [catalog, listing, history] = await Promise.all([
        command('generation.providers.catalog', { presentation: true }),
        command('generation.providers.list'),
        studio ? command('generation.list').catch(() => ({ tasks: [] })) : null
      ]);
      if (!element.isConnected || providerSettingsRequests.get(element) !== epoch) return;
      if (!Array.isArray(listing?.providers) || !Array.isArray(catalog?.providers))
        throw Error('图片与视频模型配置返回不完整，请刷新重试；现有配置未清空。');
      if (studio) {
        global.SJModelSettings.renderConnections(element, {
          kind, accounts: listing.accounts || [], defaultId: listing.defaults?.[kind],
          creditProviders: listing.providers.filter((p) => p.creditModel && p.kind === kind),
          liveTasks: history?.tasks || [],
          onEdit: (id) => global.openStudioModelEditor(kind, id).catch((error) => showError(element, error)),
          onDefault: async (id) => {
            const provider = listing.providers.find((item) => item.id === id && item.kind === kind);
            if (!provider) throw Error('请选择可用型号。');
            await command('generation.providers.save', { ...provider, isDefault: true });
            await renderSettings(element, kind);
          }
        });
        return;
      }
      const providers = (
        listing.accounts ||
        listing.providers.map((p) => ({
          id: p.id,
          primary: p,
          profiles: [p],
          profileIds: [p.id],
          models: [{ id: p.model, name: p.model }]
        }))
      ).map((a) => ({
        ...a.primary,
        name:
          a.name ||
          arr(catalog, 'providers').find((v) => v.id === a.primary.vendorId)?.name ||
          a.primary.name,
        account: a
      }));
      element.innerHTML = kind
        ? `<div class="mg-settings-head"><div><p>${kind === 'video' ? '视频' : '图片'}服务商 · 本机全局设置，所有作品共用。同一 API Key 只需配置一次，每套连接可挂多个型号；命令行通道不需要 API Key，使用本机已登录的会员账号。</p></div></div><div class="mg-setting-grid"></div>`
        : `<div class="mg-settings-head"><div><h3>图片与视频服务商</h3><p>本机全局设置，所有作品共用。同一服务商、同一 API Key 只需配置一次；每套连接可以使用多个型号，旧任务仍保持原型号。不同 Key 的账号分别保存。</p></div></div><div class="mg-setting-grid"></div>`;
      element
        .querySelector('.mg-settings-head')
        .append(
          btn('刷新本机模型配置', () =>
            typeof global.refreshGlobalProviderSettings === 'function'
              ? global.refreshGlobalProviderSettings()
              : renderSettings(element, kind)
          )
        );
      for (const itemKind of kinds) {
        const pane = document.createElement('section');
        pane.className = 'mg-provider-section';
        pane.id = `settings-${itemKind}-model`;
        pane.innerHTML = kind
          ? '<div class="mg-settings-head"></div><div class="mg-provider-list"></div>'
          : `<div class="mg-settings-head"><h4>${itemKind === 'video' ? '视频模型' : '图片模型'}</h4></div><div class="mg-provider-list"></div>`;
        const add = btn(
          '+ 添加',
          () => providerDialog(itemKind, null, catalog, () => renderSettings(element, kind)),
          true
        );
        add.dataset.mediaAddProvider = itemKind;
        pane.querySelector('.mg-settings-head').append(add);
        const list = pane.querySelector('.mg-provider-list'),
          items = providers.filter((p) => p.kind === itemKind);
        if (!items.length)
          list.innerHTML =
            '<p class="mg-empty">还没有配置。点「+ 添加」选择 API 服务商或本机命令行通道。</p>';
        for (const p of items) {
          const preset = arr(catalog, 'providers').find((v) => v.id === p.vendorId);
          const isCliChannel =
            !!preset?.cliChannelId || ['cli-image', 'cli-video'].includes(p.protocol);
          const card = document.createElement('article');
          card.className = 'mg-provider-card';
          card.innerHTML = `<h4>${esc(p.name || preset?.name || p.vendorId)} ${p.isDefault ? '<span class="mg-badge">默认</span>' : ''}</h4><p>默认型号：${esc(p.model || '工作流默认模型')}</p><details class="mg-account-models"><summary>${p.account.models.length} 个已保存型号 · 可继续读取或填写其他型号</summary><ul>${p.account.models.map((m) => `<li>${esc(m.id)}</li>`).join('')}</ul></details><p class="mg-address">${esc(isCliChannel ? '本机命令行通道 · 使用你自己的会员账号与积分' : p.baseUrl)}</p><p>${isCliChannel ? '无需 API Key；登录与积分由本机命令行工具管理' : p.apiKeyConfigured ? '密钥已在本机加密保存' : preset?.keyOptional ? '本机服务可不填密钥' : '尚未设置密钥'}${p.workflowId ? ' · 工作流 ' + esc(p.workflowId) : ''}</p><div class="mg-actions"></div><p class="mg-feedback" role="status"></p>`;
          const actions = card.querySelector('.mg-actions'),
            feedback = card.querySelector('.mg-feedback');
          const feedbackKey = JSON.stringify([
            global.SJAccess?.accountId?.() || '',
            p.id,
            p.baseUrl,
            p.model,
            p.updatedAt
          ]);
          feedback.dataset.providerFeedback = feedbackKey;
          const previousFeedback = providerFeedback.get(feedbackKey);
          if (previousFeedback) {
            feedback.textContent = previousFeedback.text;
            feedback.classList.toggle('mg-error', previousFeedback.error);
          }
          const setFeedback = (text, error = false) => {
            if (providerFeedback.size > 200) providerFeedback.clear();
            providerFeedback.set(feedbackKey, { text, error });
            const targets = [...document.querySelectorAll('[data-provider-feedback]')].filter(
              (node) => node.dataset.providerFeedback === feedbackKey
            );
            for (const node of targets) {
              node.textContent = text;
              node.classList.toggle('mg-error', error);
            }
          };
          actions.append(
            btn('编辑', () =>
              providerDialog(itemKind, p, catalog, () => renderSettings(element, kind))
            ),
            btn(
              preset?.modelsManual &&
                !preset?.credentialProbe &&
                !preset?.hasCredentialProbe &&
                !preset?.authProbe
                ? '查看接入要求'
                : '检查连接',
              async (e) => {
                const b = e.currentTarget;
                b.disabled = true;
                setFeedback('正在检查…');
                try {
                  const r = await command('generation.providers.test', { id: p.id });
                  setFeedback(r.message || '连接检查完成；生成能力需实际任务验证。');
                } catch (err) {
                  setFeedback(err.message || '连接检查未完成，请重试。', true);
                } finally {
                  b.disabled = false;
                }
              }
            )
          );
          if (isCliChannel)
            actions.append(
              btn('检查命令行状态', async (e) => {
                const b = e.currentTarget;
                b.disabled = true;
                setFeedback('正在检查本机命令行工具…');
                try {
                  const r = await command('cli.channels.probe', { id: p.id });
                  setFeedback(r.message || '命令行通道状态已读取。');
                } catch (err) {
                  setFeedback(err.message || '命令行状态检查失败，请重试。', true);
                } finally {
                  b.disabled = false;
                }
              })
            );
          if (!p.isDefault)
            actions.append(
              btn('设为默认', async () => {
                try {
                  await command('generation.providers.save', { ...p, isDefault: true });
                  await renderSettings(element, kind);
                } catch (e) {
                  showError(feedback, e);
                }
              })
            );
          actions.append(
            btn('删除连接', async () => {
              if (
                !confirm(`删除「${p.name}」这套服务商连接及其型号配置？已有素材和任务记录会保留。`)
              )
                return;
              try {
                await command('generation.accounts.remove', { id: p.id });
                await renderSettings(element);
              } catch (e) {
                showError(feedback, e);
              }
            })
          );
          list.append(card);
        }
        element.querySelector('.mg-setting-grid').append(pane);
        for (const [index, card] of [...pane.querySelectorAll('.mg-provider-card')].entries()) {
          const preset = arr(catalog, 'providers').find((v) => v.id === items[index].vendorId),
            docs = providerHelpUrl(preset?.docsUrl);
          card
            .querySelector('h4')
            .insertAdjacentHTML(
              'afterend',
              `<p class="mg-provider-links">${providerWebsite(preset)}${docs ? ` · <a href="${esc(docs)}" target="_blank" rel="noopener noreferrer">官方接入文档 ↗</a>` : ''}</p>`
            );
        }
      }
    } catch (e) {
      if (!element.isConnected || providerSettingsRequests.get(element) !== epoch) return;
      showError(element, e);
      element.append(btn('重新读取本机媒体配置', () => renderSettings(element, kind)));
    }
  }
  async function providerDialog(kind, original, catalog, onSaved) {
    const label = kind === 'video' ? '视频' : '图片';
    const presets = arr(catalog, 'providers').filter((p) => p.kind === kind),
      d = dialog(`${original ? '编辑' : '添加'}${label}服务商连接`);
    let busy = false,
      epoch = 0,
      availableModels = original?.account?.models || [];
    if (!presets.length) {
      d.body.textContent = '暂无可用提供商，请检查运行时版本。';
      return d;
    }
    d.body.innerHTML = `<label>模型提供商<select name="vendorId">${presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><p class="mg-provider-hint"></p><label>连接名称<input name="name" maxlength="120" required></label><label>API Key<div class="mg-key"><input name="apiKey" type="password" autocomplete="off" spellcheck="false"><button type="button" class="mg-reveal">显示</button></div></label><p class="mg-key-hint"></p><label>默认模型 ID（此连接可使用多个型号）<input name="model" list="mg-model-options" autocomplete="off" placeholder="按提供商文档填写准确的模型 ID"><datalist id="mg-model-options"></datalist></label><button type="button" class="mg-models">读取可用模型</button><details><summary>接口地址与工作流</summary><label>API 基础地址<input name="baseUrl" type="url" required spellcheck="false"></label><div class="mg-workflow"><label>工作流 ID<input name="workflowId" maxlength="200"></label><label>工作流请求模板（JSON）<textarea name="workflowTemplate" rows="5" spellcheck="false"></textarea></label><p>模板支持 {{prompt}}、{{image}}、{{aspectRatio}}。仅填写服务商实际要求的参数。</p></div></details><label class="mg-check"><input name="isDefault" type="checkbox">设为${label}默认模型</label>`;
    d.body
      .querySelector('.mg-key')
      .closest('label')
      .insertAdjacentHTML(
        'afterend',
        '<div class="mg-aksk" hidden><label>Access Key<input name="accessKey" type="password" autocomplete="off" spellcheck="false"></label><label>Secret Key<input name="secretKey" type="password" autocomplete="off" spellcheck="false"></label></div>'
      );
    const field = (name) => d.form.elements.namedItem(name),
      hint = d.body.querySelector('.mg-key-hint');
    field('vendorId').value = original?.vendorId || presets[0].id;
    const advanced = d.body.querySelector('details');
    d.body.insertBefore(field('baseUrl').closest('label'), advanced);
    field('baseUrl')
      .closest('label')
      .insertAdjacentHTML(
        'beforebegin',
        '<label class="mg-vidu-region" hidden>Vidu 账号站点<select name="viduRegion"><option value="https://api.vidu.cn">国内站（vidu.cn）</option><option value="https://api.vidu.com">国际站（vidu.com）</option><option value="custom">自定义地址</option></select><small>请选择签发本次 API Key 的站点；两站账户与额度分开。</small></label>'
      );
    field('viduRegion').addEventListener('change', () => {
      if (field('viduRegion').value !== 'custom')
        field('baseUrl').value = field('viduRegion').value;
      field('baseUrl').dispatchEvent(new Event('input', { bubbles: true }));
      d.feedback.textContent = '站点已调整，请填写该站点的 API Key 后保存。';
    });
    field('baseUrl').addEventListener('input', () => {
      field('viduRegion').value = ['https://api.vidu.cn', 'https://api.vidu.com'].includes(
        field('baseUrl').value
      )
        ? field('baseUrl').value
        : 'custom';
    });
    advanced.querySelector('summary').textContent = '工作流配置';
    function preset() {
      return presets.find((x) => x.id === field('vendorId').value);
    }
    function fill(keep) {
      epoch++;
      const p = preset();
      const cliPreset = p.credentialType === 'cli';
      const tokenPreset = p.credentialType === 'token';
      const cliLike = cliPreset || tokenPreset;
      d.body.querySelector('.mg-aksk').hidden = p.credentialType !== 'aksk';
      field('apiKey').closest('label').hidden = p.credentialType === 'aksk' || cliPreset;
      field('apiKey').closest('label').firstChild.textContent = tokenPreset
        ? 'Vidu Token（网页头像菜单复制）'
        : p.keyOptional
          ? '本机鉴权（用户名:密码，可留空）'
          : 'API Key';
      field('accessKey').value = '';
      field('secretKey').value = '';
      d.body.querySelector('.mg-vendor-note')?.remove();
      const vendorNote = document.createElement('p');
      vendorNote.className = 'mg-vendor-note';
      vendorNote.textContent = p.note || '';
      d.body.querySelector('.mg-provider-hint').after(vendorNote);
      field('name').value = keep ? original.name : `${p.name} · ${label}`;
      field('baseUrl').value = cliPreset ? '' : keep ? original.baseUrl : p.baseUrl || '';
      field('baseUrl').closest('label').hidden = cliLike;
      field('baseUrl').required = !cliLike;
      const officialVidu = ['vidu-video', 'vidu-image'].includes(p.id);
      d.body.querySelector('.mg-vidu-region').hidden = !officialVidu;
      if (officialVidu && !keep) field('baseUrl').value = 'https://api.vidu.cn';
      field('viduRegion').value = ['https://api.vidu.cn', 'https://api.vidu.com'].includes(
        field('baseUrl').value
      )
        ? field('baseUrl').value
        : 'custom';
      field('model').value = keep ? original.model || '' : p.models?.[0]?.id || '';
      field('apiKey').value = '';
      field('workflowId').value = keep ? original.workflowId || '' : '';
      field('workflowTemplate').value = keep
        ? typeof original.workflowTemplate === 'string'
          ? original.workflowTemplate
          : original.workflowTemplate
            ? JSON.stringify(original.workflowTemplate, null, 2)
            : ''
        : p.workflowTemplate || '';
      field('isDefault').checked = keep ? !!original.isDefault : !original;
      d.body.querySelector('datalist').innerHTML = (p.models || [])
        .map((m) => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`)
        .join('');
      d.body.querySelector('.mg-workflow').hidden = !p.needsWorkflow;
      advanced.hidden = !p.needsWorkflow;
      const docs = providerHelpUrl(p.docsUrl);
      const modes = (p.modes || []).map((m) => MODE_NAMES[m] || m).join(' · ');
      const description = p.helpDescription || p.note;
      d.body.querySelector('.mg-provider-hint').innerHTML =
        `${esc(modes)} ${providerWebsite(p)}${docs ? ` · <a href="${esc(docs)}" target="_blank" rel="noopener noreferrer">官方接入文档 ↗</a>` : ''}${description ? `<br>${esc(description)}` : ''}`;
      hint.textContent = cliPreset
        ? '该通道使用本机已登录的会员账号和积分，不需要 API Key。保存后在卡片上点「检查命令行状态」查看安装、登录与剩余积分。'
        : tokenPreset
          ? '把 Vidu 网页头像菜单里的 Token 填在这里；它在本机加密保存，只传给本机 vidu-cli，不写日志。'
          : p.keyOptional
            ? '无鉴权时可留空；启用 --api-auth 时填写用户名:密码。'
            : keep && original.apiKeyConfigured
              ? '留空保留原密钥；切换提供商或地址时需要重新填写。'
              : '填写此提供商的密钥。密钥只由本机后端加密保存。';
      d.feedback.textContent = '';
    }
    let workflowPresets = [];
    d.body
      .querySelector('.mg-workflow')
      .insertAdjacentHTML(
        'afterbegin',
        `<label>工作流预设<select name="workflowPreset"><option value="">自定义工作流</option>${workflowPresets.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select></label><p class="mg-workflow-note"></p>`
      );
    function workflowPreset(keep) {
      const p = preset();
      workflowPresets = p.workflows || [];
      field('workflowPreset').innerHTML =
        '<option value="">自定义工作流</option>' +
        workflowPresets
          .map((w) => '<option value="' + esc(w.id) + '">' + esc(w.name) + '</option>')
          .join('');
      const w =
        workflowPresets.find(
          (w) => w.id === (keep ? original?.workflowId : field('workflowId').value)
        ) || (!keep && p.needsWorkflow ? workflowPresets[0] : null);
      field('workflowPreset').value = w?.id || '';
      if (w && !keep) {
        field('workflowId').value = w.id;
        field('workflowTemplate').value = JSON.stringify(w.template, null, 2);
      }
      d.body.querySelector('.mg-workflow-note').textContent = w?.note || '';
      if (p.needsWorkflow) d.body.querySelector('details').open = true;
    }
    function showProviderWebsite() {
      d.body
        .querySelector('.mg-provider-hint')
        .insertAdjacentHTML('afterbegin', providerWebsite(preset()) + '<br>');
    }
    fill(!!original);
    workflowPreset(!!original);
    showProviderWebsite();
    if (original?.account) {
      field('vendorId').disabled = true;
      field('vendorId').dataset.accountLocked = 'true';
    }
    field('vendorId').onchange = () => {
      availableModels = [];
      fill(false);
      workflowPreset(false);
      showProviderWebsite();
    };
    field('workflowPreset').onchange = () => {
      const w = workflowPresets.find((w) => w.id === field('workflowPreset').value);
      field('workflowId').value = w?.id || '';
      field('workflowTemplate').value = w ? JSON.stringify(w.template, null, 2) : '';
      d.body.querySelector('.mg-workflow-note').textContent = w?.note || '';
    };
    const sameOriginal = () =>
      original &&
      original.vendorId === field('vendorId').value &&
      original.baseUrl === field('baseUrl').value.trim();
    field('baseUrl').addEventListener('input', () => {
      epoch++;
      hint.textContent = sameOriginal()
        ? '留空保留原密钥。'
        : '地址已变化，请重新填写这个服务商的密钥。';
    });
    d.body.querySelector('.mg-reveal').onclick = (e) => {
      const key = field('apiKey');
      key.type = key.type === 'password' ? 'text' : 'password';
      e.currentTarget.textContent = key.type === 'password' ? '显示' : '隐藏';
    };
    function payload() {
      let key = field('apiKey').value.trim();
      const presetValue = preset();
      if (presetValue.credentialType === 'aksk') {
        const accessKey = field('accessKey').value.trim(),
          secretKey = field('secretKey').value.trim();
        if (accessKey || secretKey) {
          if (!accessKey || !secretKey) throw new Error('请同时填写 Access Key 和 Secret Key。');
          key = JSON.stringify({ accessKey, secretKey });
        }
      }
      if (
        presetValue.credentialType === 'token' &&
        !key &&
        !(sameOriginal() && original?.apiKeyConfigured)
      )
        throw new Error('请填写 Vidu Token 后再保存。');
      if (!key && !presetValue.keyOptional && (!sameOriginal() || !original.apiKeyConfigured))
        throw new Error(
          presetValue.credentialType === 'aksk'
            ? '请填写当前平台的 Access Key 和 Secret Key。'
            : '请填写当前提供商的 API Key。'
        );
      return {
        id: original?.id,
        kind,
        vendorId: field('vendorId').value,
        name: field('name').value.trim(),
        baseUrl: field('baseUrl').value.trim(),
        model: field('model').value.trim(),
        ...(key ? { apiKey: key } : {}),
        isDefault: field('isDefault').checked,
        ...(presetValue.needsWorkflow
          ? {
              workflowId: field('workflowId').value.trim(),
              workflowTemplate: field('workflowTemplate').value.trim()
            }
          : {})
      };
    }
    d.body.querySelector('.mg-models').onclick = async () => {
      if (busy) return;
      let p;
      try {
        p = payload();
      } catch (e) {
        showError(d.feedback, e);
        return;
      }
      const version = epoch;
      busy = true;
      lock(d, true);
      d.feedback.classList.remove('mg-error');
      d.feedback.textContent = '正在读取模型列表…';
      try {
        const r = await command('generation.providers.models', p);
        if (d.closed || version !== epoch) return;
        const models = arr(r, 'models');
        availableModels = models.map((m) => (typeof m === 'string' ? { id: m, name: m } : m));
        d.body.querySelector('datalist').innerHTML = models
          .map(
            (m) =>
              `<option value="${esc(typeof m === 'string' ? m : m.id)}">${esc(m.name || m.id || m)}</option>`
          )
          .join('');
        d.feedback.classList.remove('mg-error');
        d.feedback.textContent =
          r.message || `读取到 ${models.length} 个模型，可在模型 ID 中选择或手动填写。`;
      } catch (e) {
        if (!d.closed) showError(d.feedback, e);
      } finally {
        busy = false;
        if (!d.closed) lock(d, false);
      }
    };
    d.footer.append(btn('取消', d.close));
    const save = btn('保存配置', () => d.form.requestSubmit(), true);
    d.footer.append(save);
    d.form.onsubmit = async (e) => {
      e.preventDefault();
      if (busy) return;
      try {
        const p = payload();
        if (!p.name) throw new Error('请填写配置名称。');
        if (p.workflowTemplate) {
          try {
            JSON.parse(p.workflowTemplate);
          } catch {
            throw new Error('工作流请求模板必须是有效 JSON。');
          }
        }
        busy = true;
        lock(d, true);
        d.feedback.textContent = '正在保存…';
        await command('generation.accounts.save', {
          ...p,
          accountName: p.name,
          availableModels: [
            ...availableModels,
            ...(p.model ? [{ id: p.model, name: p.model }] : [])
          ]
        });
        field('apiKey').value = '';
        field('accessKey').value = '';
        field('secretKey').value = '';
        d.close();
        await onSaved?.();
      } catch (err) {
        showError(d.feedback, err);
      } finally {
        busy = false;
        if (!d.closed) lock(d, false);
      }
    };
    return d;
  }
  function connectedReferences(node, canvas, assets) {
    const nodes = new Map((canvas.nodes || []).map((n) => [n.id, n])),
      seen = new Set();
    let imageCount = 0;
    return (canvas.edges || [])
      .filter((e) => e.target === node.id)
      .flatMap((e) => {
        const source = nodes.get(e.source),
          a = assets.find((a) => a.id === source?.refId);
        if (!a || a.type !== 'image') return [];
        const role = source.assetRole || (imageCount++ === 0 ? 'first_frame' : 'reference_image'),
          key = a.id + '|' + role;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ assetId: a.id, role, autoRole: !source.assetRole }];
      });
  }
  async function openGeneration(ctx) {
    if (ctx.node?.type !== 'image') throw new Error('请选择图片节点。');
    const d = dialog('生成图片');
    d.body.textContent = '正在读取生成模型…';
    let busy = false,
      requestSignature = '',
      requestId = '';
    try {
      const [catalog, listing] = await Promise.all([
        command('generation.providers.catalog'),
        command('generation.providers.list')
      ]);
      if (d.closed) return d;
      const kind = 'image',
        old = ctx.node.generation || {},
        legacyProviders = arr(listing, 'providers').filter((p) => p.kind === kind),
        accounts = listing.accounts,
        providers = accounts
          ? accounts
              .filter((a) => a.kind === kind)
              .map((a) => ({
                ...a.primary,
                name:
                  a.name ||
                  arr(catalog, 'providers').find((v) => v.id === a.vendorId)?.name ||
                  a.primary.name,
                account: a
              }))
          : legacyProviders,
        presets = arr(catalog, 'providers'),
        assets = ctx.assets || [],
        references = [...(old.references || [])];
      for (const ref of connectedReferences(ctx.node, ctx.canvas, assets)) {
        if (!references.some((r) => r.assetId === ref.assetId)) references.push(ref);
      }
      d.body.innerHTML = `<label>生成来源<select name="source"><option value="provider">软件内配置的模型</option><option value="external">外接 Agent 自带模型</option></select></label><div class="mg-provider-fields"><label>服务商连接<select name="providerId"><option value="">使用${'图片'}默认配置</option>${providers.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.model || '工作流')}</option>`).join('')}</select></label><label>本次模型 ID（留空跟随默认）<input name="model" maxlength="300" spellcheck="false"></label><datalist class="mg-task-models"></datalist><button type="button" class="mg-load-task-models">读取此服务商的模型</button><small>共用当前连接的 API。切换型号只影响新任务，已提交任务保持原型号。</small><label>生成方式<select name="mode"></select></label></div><p class="mg-external-note" hidden>创建任务后会显示“等待外接 Agent 产物”。外接 Agent 使用自带模型完成生成后，将产物登记回当前作品与节点。等待期间不会被标记为已完成。</p><label>生成提示词<textarea name="prompt" rows="5" maxlength="20000" required></textarea></label><div class="mg-options">${'<label>图片尺寸<select name="size"></select></label><label class="mg-custom-size" hidden>自定义像素（宽×高）<input name="customSize" placeholder="例如 1440x2560" pattern="[0-9]{3,4}x[0-9]{3,4}" spellcheck="false"></label>'}<label class="mg-ratio-field">画面比例<select name="aspectRatio"><option>9:16</option><option>16:9</option><option>1:1</option><option>4:3</option><option>3:4</option>${'<option>21:9</option>'}<option value="adaptive">自适应</option></select></label></div>${'<p class="mg-size-hint" role="status"></p>'}<h3>参考素材与用途</h3><p>已连入的素材会自动带入；同一张图可明确指定为首帧、人物或场景。</p><div class="mg-refs"></div><button type="button" class="mg-add-ref">+ 添加参考素材</button><p class="mg-cost-note">开始生成会使用所选服务商的额度。${''}最终支持范围和费用由服务商决定。失败和待核实的提交不会自动再次付费。</p>`;
      const field = (name) => d.form.elements.namedItem(name);
      field('source').value =
        old.source === 'external' || old.mode === 'external' ? 'external' : 'provider';
      const previousProfile = legacyProviders.find((p) => p.id === old.providerId),
        selectedAccount = accounts?.find((a) => a.profileIds.includes(old.providerId));
      field('providerId').value = selectedAccount?.id || old.providerId || '';
      field('model').value =
        old.model || (selectedAccount && previousProfile ? previousProfile.model : '') || '';
      const taskModels = d.body.querySelector('.mg-task-models');
      taskModels.id = 'mg-task-models-' + global.crypto.randomUUID();
      field('model').setAttribute('list', taskModels.id);
      const linkedPrompt = (ctx.canvas.nodes || [])
        .filter(
          (n) =>
            (ctx.canvas.edges || []).some((e) => e.target === ctx.node.id && e.source === n.id) &&
            ['prompt', 'text', 'script'].includes(n.type)
        )
        .map((n) => ctx.documentContent?.(n) || n.content || '')
        .join('\n\n');
      field('prompt').value = old.prompt || linkedPrompt || ctx.node.content || '';
      field('aspectRatio').value = old.aspectRatio || '9:16';
      function currentConnection() {
        return (
          providers.find((p) => p.id === field('providerId').value) ||
          providers.find((p) => p.isDefault)
        );
      }
      function currentProvider() {
        const p = currentConnection();
        return p ? { ...p, model: field('model').value.trim() || p.model } : null;
      }
      function refreshTaskModels(reset = false) {
        const p = currentConnection();
        field('model').readOnly = !!p?.creditModel;
        if (reset) field('model').value = '';
        field('model').placeholder = p?.model || '填写当前服务商已开通型号';
        taskModels.innerHTML = [
          ...new Map(
            [
              ...(p?.account?.models || []),
              ...(presets.find((v) => v.id === p?.vendorId)?.models || [])
            ].map((m) => [m.id, m])
          ).values()
        ]
          .map((m) => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`)
          .join('');
      }
      refreshTaskModels();
      d.body.querySelector('.mg-load-task-models').onclick = async () => {
        if (busy) return;
        const p = currentConnection();
        if (!p) return showError(d.feedback, new Error('请先配置服务商连接。'));
        const selection = field('providerId').value;
        busy = true;
        lock(d, true);
        try {
          const result = await command('generation.providers.models', { providerId: p.id });
          if (d.closed || field('providerId').value !== selection) return;
          taskModels.innerHTML = arr(result, 'models')
            .map((m) => `<option value="${esc(m.id || m)}">${esc(m.name || m.id || m)}</option>`)
            .join('');
          d.feedback.textContent = result.message || '已读取型号，无需重复填写 API。';
        } catch (e) {
          if (!d.closed) showError(d.feedback, e);
        } finally {
          busy = false;
          if (!d.closed) lock(d, false);
        }
      };
      function currentPreset() {
        const p = currentProvider(),
          preset = p?.creditModel ? p : presets.find((v) => v.id === p?.vendorId),
          row = preset?.models?.find((m) => m.id === p?.model),
          workflow = preset?.workflows?.find((w) => w.id === p?.workflowId);
        return preset
          ? {
              ...preset,
              ...(row || {}),
              id: preset.id,
              protocol: preset.protocol,
              modes: workflow?.modes || row?.modes || preset.modes,
              defaultOptions: { ...preset.defaultOptions, ...row?.defaultOptions }
            }
          : null;
      }
      let imageSize = old.size || '2K',
        imageSizeNotice = '',
        previousSizing = '';
      function imageSizing() {
        const preset = currentPreset();
        return {
          preset,
          external: field('source').value === 'external',
          exact: field('source').value !== 'external' && preset?.protocol === 'openai-image'
        };
      }
      function readImageSize() {
        return field('size').value === 'custom'
          ? field('customSize').value.trim()
          : field('size').value;
      }
      function describeImageSize() {
        const { preset, external, exact } = imageSizing(),
          size = readImageSize(),
          ratio = field('aspectRatio').value;
        const baseSizing = preset?.imageSizing || {},
          sizing = {
            ...baseSizing,
            ...baseSizing.modelDefaults?.find((r) =>
              new RegExp(r.match, 'i').test(currentProvider()?.model || '')
            )
          },
          ratioOnly = !external && !!sizing.ratioOnly,
          referenceOnly = !external && !!sizing.referenceSizingOnly;
        field('size').closest('label').hidden = ratioOnly || referenceOnly;
        d.body.querySelector('.mg-ratio-field').hidden = exact || referenceOnly;
        if (ratioOnly || referenceOnly) {
          d.body.querySelector('.mg-custom-size').hidden = true;
          field('customSize').disabled = true;
          d.body.querySelector('.mg-size-hint').textContent = referenceOnly
            ? '输出尺寸和比例以输入图为准，此型号不提供独立像素或比例控制。'
            : '所选模型只按画面比例生成，不保证指定像素尺寸；将提交所选比例。';
          return;
        }
        d.body.querySelector('.mg-custom-size').hidden = field('size').value !== 'custom';
        field('customSize').disabled = field('size').value !== 'custom';
        d.body.querySelector('.mg-ratio-field').hidden = exact;
        if (sizing.resolutionOnly) {
          d.body.querySelector('.mg-size-hint').textContent =
            sizing.note || '所选档位按平台分辨率提交，不保证指定宽高像素。';
          return;
        }
        const pixels = preset?.imageSizing?.dimensions?.[size]?.[ratio];
        const text = external
          ? '这是交给外接 Agent 的尺寸要求；回传真实产物后再核对尺寸。'
          : exact
            ? `实际尺寸：${size === 'auto' ? '由模型选择' : size.replace('x', ' × ') + ' 像素'}。1024 × 1536 为 2:3，1536 × 1024 为 3:2；自定义尺寸需所选模型支持，此接口以尺寸决定比例。`
            : /^\d+x\d+$/.test(size)
              ? `将提交 ${size.replace('x', ' × ')} 像素；明确选择比例时，尺寸必须匹配。`
              : pixels
                ? `将提交 ${pixels.replace('x', ' × ')} 像素（${size} · ${ratio}）。`
                : ratio === 'adaptive'
                  ? `使用 ${size} 档位，由模型决定比例；需要固定横竖画幅时请选择明确比例。`
                  : `将按 ${size} 与 ${ratio} 比例换算明确像素提交；实际可用尺寸以模型支持为准。`;
        d.body.querySelector('.mg-size-hint').textContent = [imageSizeNotice, text]
          .filter(Boolean)
          .join(' ');
      }
      function refreshImageSizing() {
        const { preset, external, exact } = imageSizing(),
          model = currentProvider()?.model || '',
          baseSizing = preset?.imageSizing || {},
          sizing = {
            ...baseSizing,
            ...baseSizing.modelDefaults?.find((r) => new RegExp(r.match, 'i').test(model))
          },
          sizingKey = `${external ? 'external' : preset?.protocol || 'unconfigured'}:${model}`;
        if (!previousSizing && !old.size) imageSize = sizing.defaultSize || imageSize;
        if (previousSizing !== sizingKey && (!old.aspectRatio || previousSizing))
          field('aspectRatio').value = sizing.defaultAspectRatio || (exact ? 'adaptive' : '9:16');
        if (previousSizing) imageSize = readImageSize() || imageSize;
        if (sizing.ratioOnly || sizing.referenceSizingOnly) {
          imageSize = 'auto';
          if (sizing.referenceSizingOnly) field('aspectRatio').value = 'adaptive';
        }
        let tiers = sizing.tiers || ['1K', '2K', '4K'],
          knownModel = false;
        for (const rule of sizing.modelTiers || []) {
          try {
            if (new RegExp(rule.match, 'i').test(model)) {
              tiers = rule.tiers;
              knownModel = true;
              break;
            }
          } catch {}
        }
        const unknownArk = !external && preset?.protocol === 'ark-image' && !knownModel;
        const preciseChoices = [
          ...new Set(
            Object.values(
              sizing.dimensions?.['2K'] || {
                '9:16': '1440x2560',
                '16:9': '2560x1440',
                '1:1': '2048x2048'
              }
            )
          )
        ];
        const choices = exact
          ? sizing.nativeSizes || ['1024x1024', '1024x1536', '1536x1024', 'auto']
          : external
            ? ['1K', '2K', '4K']
            : unknownArk
              ? preciseChoices
              : sizing.nativeSizes?.length
                ? sizing.nativeSizes
                : tiers;
        const desired = imageSize;
        imageSizeNotice = '';
        if (exact && !choices.includes(imageSize) && !/^\d{3,4}x\d{3,4}$/.test(imageSize)) {
          imageSize =
            field('aspectRatio').value === '16:9' || field('aspectRatio').value === '4:3'
              ? '1536x1024'
              : field('aspectRatio').value === '1:1'
                ? '1024x1024'
                : '1024x1536';
          imageSizeNotice = `原尺寸“${desired}”不适用于此接口，已改为 ${imageSize}，请确认。`;
        }
        if (unknownArk) {
          if (!/^\d{3,4}x\d{3,4}$/.test(imageSize))
            imageSize = sizing.dimensions?.['2K']?.[field('aspectRatio').value] || '1440x2560';
          imageSizeNotice =
            '无法从此模型 ID 确认档位，改用明确像素；请核对接入点实际模型的尺寸限制。';
        }
        if (!exact && !choices.includes(imageSize) && !/^\d{3,4}x\d{3,4}$/.test(imageSize)) {
          imageSize = choices.includes('2K') ? '2K' : choices[0];
          imageSizeNotice = `当前模型不提供“${desired}”档位，已改为 ${imageSize}，请确认。`;
        }
        field('size').innerHTML =
          choices
            .map(
              (s) =>
                `<option value="${esc(s)}">${esc(s === '1024x1536' ? '1024 × 1536 · 竖图 2:3' : s === '1536x1024' ? '1536 × 1024 · 横图 3:2' : s === '1024x1024' ? '1024 × 1024 · 方图' : s === 'auto' ? '自动尺寸' : s.replace('x', ' × '))}</option>`
            )
            .join('') + '<option value="custom">自定义像素（以模型支持为准）</option>';
        if (choices.includes(imageSize)) field('size').value = imageSize;
        else {
          field('size').value = 'custom';
          field('customSize').value = imageSize;
        }
        if (exact) field('aspectRatio').value = 'adaptive';
        previousSizing = sizingKey;
        describeImageSize();
      }
      function refreshModes() {
        const inferred = references.length ? 'image-to-image' : null,
          current = field('mode').value || old.mode || inferred,
          preset = currentPreset(),
          modes = preset?.modes?.length ? preset.modes : ['text-to-image'];
        field('mode').innerHTML = modes
          .map((mode) => `<option value="${esc(mode)}">${esc(MODE_NAMES[mode] || mode)}</option>`)
          .join('');
        if (modes.includes(current)) field('mode').value = current;
        const external = field('source').value === 'external';
        d.body.querySelector('.mg-provider-fields').hidden = external;
        d.body.querySelector('.mg-external-note').hidden = !external;
      }
      field('source').onchange = () => {
        refreshModes();
        refreshImageSizing();
      };
      field('providerId').onchange = () => {
        refreshTaskModels(true);
        refreshModes();
        refreshImageSizing();
      };
      field('model').onchange = () => {
        refreshModes();
        refreshImageSizing();
      };
      refreshModes();
      refreshImageSizing();
      {
        field('size').onchange = () => {
          imageSizeNotice = '';
          if (field('size').value === 'custom' && !field('customSize').value)
            field('customSize').value =
              currentPreset()?.imageSizing?.dimensions?.['2K']?.[field('aspectRatio').value] ||
              '1440x2560';
          describeImageSize();
        };
        field('customSize').oninput = () => {
          imageSizeNotice = '';
          describeImageSize();
        };
        field('aspectRatio').onchange = describeImageSize;
      }
      function addRef(ref = {}) {
        const row = document.createElement('div');
        row.className = 'mg-ref';
        row.dataset.autoRole = ref.autoRole || !ref.role ? 'true' : 'false';
        row.innerHTML = `<select class="mg-ref-asset" aria-label="参考素材"><option value="">选择已导入素材</option>${assets
          .filter((a) => a.type === 'image')
          .map(
            (a) =>
              `<option value="${esc(a.id)}" data-kind="${a.type}">图片 · ${esc(a.name || a.id)}</option>`
          )
          .join('')}</select><select class="mg-ref-role" aria-label="素材用途"></select>`;
        const asset = row.querySelector('.mg-ref-asset'),
          role = row.querySelector('.mg-ref-role');
        asset.value = ref.assetId || '';
        function setRoles() {
          const roles = [
            'first_frame',
            'last_frame',
            'character',
            'scene',
            'object',
            'reference_image'
          ];
          role.innerHTML = roles
            .map((r) => `<option value="${r}">${ROLE_NAMES[r]}</option>`)
            .join('');
          if (roles.includes(ref.role)) role.value = ref.role;
        }
        asset.onchange = () => {
          setRoles();
          row.querySelector('.mg-ref-url').value = '';
        };
        role.onchange = () => {
          row.dataset.autoRole = 'false';
        };
        setRoles();
        row.append(
          btn('移除', () => {
            row.remove();
          })
        );
        row.insertAdjacentHTML(
          'beforeend',
          '<label class="mg-ref-link">公网 HTTPS 地址（所选渠道要求公开参考时填写）<input class="mg-ref-url" type="url" placeholder="https://…" spellcheck="false"><small>填入此素材已托管的地址；软件不会自行上传公开。地址仅存本机，不随项目包导出。</small></label>'
        );
        row.querySelector('.mg-ref-url').value = ref.url || '';
        d.body.querySelector('.mg-refs').append(row);
      }
      references.forEach(addRef);
      d.body.querySelector('.mg-add-ref').onclick = () => {
        if (d.body.querySelectorAll('.mg-ref').length >= 12) {
          showError(d.feedback, new Error('最多添加 12 个参考素材。'));
          return;
        }
        addRef();
      };
      function payload(validate = true) {
        const refs = [...d.body.querySelectorAll('.mg-ref')].map((row) => ({
          assetId: row.querySelector('.mg-ref-asset').value,
          role: row.querySelector('.mg-ref-role').value,
          ...(row.querySelector('.mg-ref-url').value.trim()
            ? { url: row.querySelector('.mg-ref-url').value.trim() }
            : {})
        }));
        if (refs.some((r) => !r.assetId)) throw new Error('请选择参考素材，或移除空白参考行。');
        const source = field('source').value,
          mode = source === 'external' ? 'external' : field('mode').value;
        if (
          validate &&
          mode === 'image-to-image' &&
          !refs.some((r) => assets.find((a) => a.id === r.assetId)?.type === 'image')
        )
          throw new Error('参考图生成需要至少一张参考图。');
        if (
          kind === 'image' &&
          field('size').value === 'custom' &&
          !/^\d{3,4}x\d{3,4}$/.test(readImageSize())
        )
          throw new Error('自定义尺寸请填写宽x高，例如 1440x2560。');
        return {
          kind,
          source,
          mode,
          providerId: field('providerId').value || undefined,
          ...(source === 'provider' && field('model').value.trim()
            ? { model: field('model').value.trim() }
            : {}),
          prompt: field('prompt').value.trim(),
          references: refs,
          aspectRatio:
            kind === 'image' && imageSizing().exact ? 'adaptive' : field('aspectRatio').value,
          ...{ size: readImageSize() }
        };
      }
      async function execute(start) {
        if (busy) return;
        try {
          const config = payload(start);
          if (start && !config.prompt) throw new Error('请填写提示词，或者连接已有的提示词节点。');
          if (start && config.source === 'provider' && !providers.length)
            throw new Error('尚未配置此类模型，请先到“设置 / 模型 API”添加。');
          if (
            start &&
            config.source === 'provider' &&
            !config.providerId &&
            !providers.some((p) => p.isDefault)
          )
            throw new Error('请选择生成配置，或先设置默认模型。');
          if (
            start &&
            config.source === 'provider' &&
            config.mode === 'text-to-image' &&
            config.references.length
          )
            throw new Error('已连接参考素材，请选择参考图生图；文生模式不会使用这些参考。');
          if (
            start &&
            config.source === 'provider' &&
            currentPreset()?.protocol === 'autodl' &&
            config.references.some((r) => !/^https:\/\//.test(r.url || ''))
          )
            throw new Error(
              'AutoDL 参考文件需要公网 HTTPS 地址，请给每个参考素材填写对应的托管地址。'
            );
          busy = true;
          lock(d, true);
          d.feedback.textContent = '正在保存节点参数…';
          await ctx.onSave?.(config);
          if (start) {
            d.feedback.textContent = '正在建立生成任务…';
            const nextSignature = JSON.stringify(config);
            if (nextSignature !== requestSignature) {
              requestSignature = nextSignature;
              requestId = global.crypto.randomUUID();
            }
            const result = await command('generation.start', {
              ...config,
              projectId: ctx.projectId,
              nodeId: ctx.node.id,
              requestId
            });
            ctx.onTask?.(result.task || result);
          }
          d.close();
        } catch (e) {
          showError(d.feedback, e);
        } finally {
          busy = false;
          if (!d.closed) lock(d, false);
        }
      }
      d.footer.append(
        btn('取消', d.close),
        btn('仅保存参数', () => execute(false)),
        btn(
          '开始生成',
          () => {
            if (d.form.reportValidity()) execute(true);
          },
          true
        )
      );
      d.form.onsubmit = (e) => {
        e.preventDefault();
        void execute(true);
      };
      return d;
    } catch (e) {
      showError(d.feedback, e);
      return d;
    }
  }
  async function openTask(task) {
    const d = dialog('生成任务');
    let timer,
      reading = false,
      lastPaint = '';
    const originalClose = d.close;
    d.close = () => {
      clearTimeout(timer);
      for (const media of d.body.querySelectorAll('video,audio')) media.pause();
      originalClose();
    };
    d.el.addEventListener('close', () => clearTimeout(timer));
    async function refresh() {
      if (d.closed || reading) return;
      reading = true;
      try {
        const result = await command('generation.get', { id: task.id, projectId: task.projectId });
        if (!d.closed) {
          paint(result.task || result);
          d.feedback.textContent = '状态已同步；读取状态不会重新生成。';
          d.feedback.classList.remove('mg-error');
        }
      } catch (e) {
        if (!d.closed)
          showError(
            d.feedback,
            new Error('任务状态暂未刷新：' + e.message + '。可直接重试读取，无需退出软件。')
          );
      } finally {
        reading = false;
      }
    }
    async function tick() {
      if (d.closed) return;
      await refresh();
      if (
        !d.closed &&
        (ACTIVE.has(task.status) || task.canResume || task.status === 'waiting_external')
      )
        timer = setTimeout(tick, 2000);
    }
    function paint(current) {
      const signature = JSON.stringify(current);
      if (signature === lastPaint) return;
      lastPaint = signature;
      const previousMedia = new Map(
        [...d.body.querySelectorAll('[data-task-asset]')].map((media) => [
          media.dataset.taskAsset,
          media
        ])
      );
      task = current;
      d.body.innerHTML = `<p><strong>${esc(taskLabel(task))}</strong></p><p>${esc(task.message || '')}</p><p class="mg-error">${esc(task.error?.message || task.error || '')}</p><dl><dt>任务 ID</dt><dd>${esc(task.id)}</dd><dt>来源</dt><dd>${esc(task.providerId || '外接 Agent')}</dd><dt>本次型号</dt><dd>${esc(task.model || '外接 Agent')}</dd><dt>最后更新</dt><dd>${esc(task.updatedAt || '')}</dd></dl>`;
      if (task.status === 'waiting_external')
        d.body.insertAdjacentHTML(
          'beforeend',
          '<p>外接 Agent 使用自己的模型生成后，将本地产物登记回这项任务。也可以让外接 Agent 选用软件里已配置的图片模型。</p>'
        );
      if (task.status === 'submission_unknown')
        d.body.insertAdjacentHTML(
          'beforeend',
          '<p>服务商可能已受理这次请求。请核实原任务后再决定是否重新生成，以免重复扣费。</p>'
        );
      for (const id of task.assetIds || []) {
        const url = hooks.assetUrl?.(id, task.projectId);
        if (!url) continue;
        const old = previousMedia.get(id),
          media = old || document.createElement(task.kind === 'video' ? 'video' : 'img');
        media.dataset.taskAsset = id;
        media.className = 'mg-result';
        if (!old) {
          media.src = url;
          if (task.kind === 'video') {
            media.controls = true;
            media.preload = 'metadata';
            media.setAttribute('aria-label', '已生成视频');
          } else media.alt = '已生成图片';
        }
        d.body.append(media);
      }
      d.footer.innerHTML = '';
      d.footer.append(btn('刷新任务状态', () => void refresh()));
      if (task.standaloneVideo && task.status === 'awaiting_credit_approval' && task.canvasQuote && !task.canRetryPersistence) {
        const quote = task.canvasQuote;
        d.footer.append(
          btn(`确认 ${quote.value} 积分并生成`, async (event) => {
            const control = event.currentTarget;
            control.disabled = true;
            try {
              const result = await command('generation.video.confirmCanvas', {
                id: task.id,
                projectId: task.projectId,
                canvasQuote: quote
              });
              if (!d.closed) {
                paint(result.task || result);
                d.feedback.textContent = '积分已确认，正在提交视频。';
                clearTimeout(timer);
                void tick();
              }
            } catch (error) {
              if (!d.closed) {
                showError(d.feedback, error);
                control.disabled = false;
              }
            }
          }, true)
        );
      }
      if (task.canRetryPersistence) {
        const save = btn('重试保存任务记录', async (e) => {
          const control = e.currentTarget;
          control.disabled = true;
          d.feedback.textContent = '正在重试本机保存，不会查询或重新生成…';
          try {
            const result = await command('generation.get', {
              id: task.id,
              projectId: task.projectId,
              retryPersistence: true
            });
            if (!d.closed) {
              paint(result.task || result);
              d.feedback.textContent = '任务记录已保存；未查询或重新提交生成。';
            }
          } catch (err) {
            if (!d.closed) {
              showError(d.feedback, err);
              control.disabled = false;
            }
          }
        });
        save.setAttribute('data-access-view', '');
        d.footer.append(save);
      }
      if (task.canResume) {
        const firstSubmission =
          task.kind === 'video' && task.submissionAttempts === 0 && !task.remoteId;
        d.footer.append(
          btn(
            firstSubmission ? '提交这项尚未发送的视频任务' : '继续查询 / 下载原任务',
            async (e) => {
              const control = e.currentTarget;
              control.disabled = true;
              d.feedback.textContent = firstSubmission
                ? '正在提交已保存的视频任务…'
                : '正在查询原任务…';
              try {
                const result = await command('generation.get', {
                  id: task.id,
                  projectId: task.projectId,
                  refresh: true
                });
                if (!d.closed) {
                  paint(result.task || result);
                  d.feedback.textContent = '原任务状态已刷新。';
                }
              } catch (err) {
                if (!d.closed) {
                  showError(d.feedback, err);
                  control.disabled = false;
                }
              }
            }
          )
        );
      }
      if (
        ACTIVE.has(task.status) ||
        task.status === 'waiting_external' ||
        (task.standaloneVideo && task.status === 'awaiting_credit_approval')
      )
        d.footer.append(
          btn('停止本地等待', async () => {
            try {
              await command('generation.cancel', { id: task.id, projectId: task.projectId });
              d.close();
            } catch (e) {
              showError(d.feedback, e);
            }
          })
        );
      d.footer.append(btn('关闭', d.close));
    }
    paint(task);
    timer = setTimeout(tick, 500);
    return d;
  }
  function watch(projectId, callback) {
    let stopped = false,
      timer,
      running = false,
      signature = '',
      lastError = '';
    async function poll() {
      if (stopped || running) return;
      running = true;
      try {
        const r = await command('generation.list', { projectId }),
          tasks = arr(r, 'tasks'),
          next = JSON.stringify(tasks);
        lastError = '';
        if (!stopped && next !== signature) {
          await callback(tasks);
          if (!stopped) signature = next;
        }
      } catch (e) {
        if (!stopped && lastError !== e.message) {
          lastError = e.message;
          hooks.onError?.(e);
        }
      } finally {
        running = false;
        if (!stopped) timer = setTimeout(poll, lastError ? 3000 : 2500);
      }
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
  global.SJMediaUI = {
    configure(options) {
      hooks = { ...hooks, ...options };
    },
    renderSettings,
    providerDialog,
    openGeneration,
    openTask,
    watch,
    taskLabel,
    isActive: (task) => ACTIVE.has(task?.status),
    modeNames: MODE_NAMES
  };
})(window);
