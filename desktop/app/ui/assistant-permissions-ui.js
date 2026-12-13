(function (global) {
  'use strict';
  const choices = [
    { id: 'ask', label: '请求批准', description: '关键操作需批准，视频确认后生成' },
    {
      id: 'assisted',
      label: '帮我批准',
      description: '常规操作按规则放行，视频确认后生成'
    },
    {
      id: 'full',
      label: '完全访问权限',
      description: '按明确指令自动生成视频，可操作本机'
    }
  ];
  let settings = null,
    pending = null,
    busy = false,
    serial = 0,
    identity = '',
    popover = null,
    fullDialog = null,
    approvalRows = [];
  const $ = (s) => document.querySelector(s),
    account = () => global.SJAccess?.accountId?.() || '',
    binding = () => global.SJAssistantSession?.binding?.() || {},
    session = () => binding().sessionId || '';
  const same = (owner, epoch, sid) =>
    owner === account() && epoch === serial && (sid === undefined || sid === session());
  const command = (name, args = {}) => api(name, args);
  function dismiss() {
    popover?.remove();
    popover = null;
    $('#assistant-permissions')?.setAttribute('aria-expanded', 'false');
  }
  function ensure() {
    const attach = $('#assistant-attach');
    if (!attach || $('#assistant-permissions')) return;
    const button = document.createElement('button');
    button.id = 'assistant-permissions';
    button.type = 'button';
    button.className = 'assistant-permission-pill';
    button.dataset.accessView = '';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'assistant-permission-popover');
    button.title = '选择 Agent 的操作权限';
    button.onclick = () => {
      if (popover) {
        dismiss();
        return;
      }
      if (!settings) {
        void load(true).then(() => {
          if (settings) open(button);
        });
        return;
      }
      open(button);
    };
    attach.before(button);
    render();
  }
  function render() {
    const button = $('#assistant-permissions');
    if (button) {
      button.textContent =
        (choices.find((c) => c.id === settings?.mode)?.label || '权限设置') + '⌄';
      button.disabled = busy;
      button.dataset.mode = settings?.mode || 'ask';
    }
    const old = $('#assistant-permission-intro');
    if (!settings?.onboardingRequired) {
      old?.remove();
      return;
    }
    if (old) return;
    const note = document.createElement('div');
    note.id = 'assistant-permission-intro';
    note.className = 'assistant-permission-intro';
    const detail = document.createElement('details'),
      caption = document.createElement('summary');
    caption.textContent = '初次使用：建议先请求批准或帮我批准';
    detail.append(caption);
    const text = document.createElement('p');
    text.textContent =
      '刚开始认识彼此，建议先用「请求批准」或「帮我批准」，熟悉 Agent 的理解和操作后再决定是否开放更多权限。你也可以现在选择完全访问。';
    const dismissButton = document.createElement('button');
    dismissButton.type = 'button';
    dismissButton.className = 'small subtle';
    dismissButton.dataset.accessView = '';
    dismissButton.textContent = '知道了';
    dismissButton.onclick = () =>
      save(settings.mode, { acknowledgeOnboarding: true }).catch(showError);
    detail.append(text);
    note.append(detail, dismissButton);
    $('.assistant-composer')?.prepend(note);
  }
  function showError(error) {
    const message = String(error?.message || '权限设置暂未保存，请重试。');
    if (typeof assistantError === 'function') assistantError(error);
    else if ($('#assistant-status')) $('#assistant-status').textContent = message;
  }
  async function load(force = false) {
    ensure();
    if (settings && !force) return settings;
    if (pending) return pending;
    const owner = account(),
      epoch = serial;
    if (!owner) return null;
    const promise = (async () => {
      try {
        const value = await command('assistant.permissions.get');
        if (!same(owner, epoch)) return null;
        if (!choices.some((c) => c.id === value?.mode)) throw Error('权限状态返回不完整，请重试。');
        settings = value;
        render();
        return value;
      } catch (error) {
        if (same(owner, epoch)) showError(error);
        return null;
      }
    })();
    pending = promise;
    try {
      return await promise;
    } finally {
      if (pending === promise) pending = null;
    }
  }
  async function save(mode, extra = {}) {
    if (busy) return;
    const owner = account(),
      epoch = serial;
    let restoreFocus = false;
    busy = true;
    render();
    try {
      const value = await command('assistant.permissions.set', { mode, ...extra });
      if (!same(owner, epoch)) return;
      if (!choices.some((c) => c.id === value?.mode))
        throw Error('权限状态返回不完整，请重新读取。');
      settings = value;
      restoreFocus = Boolean(
        popover?.contains(document.activeElement) || fullDialog?.contains(document.activeElement)
      );
      dismiss();
      fullDialog?.close();
      render();
    } finally {
      if (same(owner, epoch)) {
        busy = false;
        render();
        if (restoreFocus) $('#assistant-permissions')?.focus();
      }
    }
  }
  function confirmFull(trigger) {
    dismiss();
    trigger.focus();
    fullDialog?.close();
    const dialog = document.createElement('dialog');
    fullDialog = dialog;
    dialog.className = 'assistant-full-access-dialog';
    const heading = document.createElement('h2');
    heading.textContent = '开启完全访问权限';
    const note = document.createElement('p');
    note.textContent =
      '助手会按明确指令自动生成视频，并使用已连接账号的额度。助手也可在当前 Windows 账号权限内读取或修改本机文件、启动程序。执行 PowerShell 脚本需要逐次批准。你可以随时切回其他权限档位。';
    const limit = document.createElement('p');
    limit.className = 'muted';
    limit.textContent = '权限作用于软件提供的工具；不会自动获取管理员权限。';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '先保持当前权限';
    cancel.dataset.accessView = '';
    cancel.onclick = () => dialog.close();
    const enable = document.createElement('button');
    enable.type = 'button';
    enable.dataset.accessView = '';
    enable.className = 'primary';
    enable.textContent = '我了解，开启完全访问';
    enable.onclick = async () => {
      if (enable.disabled) return;
      enable.disabled = true;
      try {
        await save('full', { acknowledgeFull: true, acknowledgeOnboarding: true });
      } catch (e) {
        status.textContent = e.message;
      } finally {
        enable.disabled = false;
      }
    };
    actions.append(cancel, enable);
    dialog.append(heading, note, limit, status, actions);
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        if (fullDialog === dialog) fullDialog = null;
      },
      { once: true }
    );
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  }
  function open(trigger) {
    if (!settings || busy || !trigger.checkVisibility()) return;
    dismiss();
    const box = document.createElement('div');
    box.id = 'assistant-permission-popover';
    box.setAttribute('popover', 'manual');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Agent 操作权限');
    popover = box;
    const heading = document.createElement('strong');
    heading.textContent = 'Agent 操作权限';
    box.append(heading);
    const buttons = [];
    for (const choice of choices) {
      const selected = choice.id === settings.mode;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.permissionMode = choice.id;
      button.dataset.accessView = '';
      button.className = 'assistant-permission-choice';
      button.setAttribute('aria-pressed', String(selected));
      const title = document.createElement('strong'),
        description = document.createElement('small');
      title.textContent = choice.label;
      description.textContent = choice.description;
      button.append(title, description);
      if (selected) {
        const check = document.createElement('span');
        check.className = 'assistant-permission-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = '✓';
        button.append(check);
      }
      button.onclick = () => {
        if (choice.id === 'full' && settings.mode !== 'full' && !settings.fullAccessAcknowledged) {
          confirmFull(trigger);
          return;
        }
        void save(choice.id, { acknowledgeOnboarding: true }).catch(showError);
      };
      buttons.push(button);
      box.append(button);
    }
    box.addEventListener('keydown', (event) => {
      const index = buttons.indexOf(document.activeElement);
      if (index < 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length].focus();
    });
    const detail = document.createElement('details'),
      summary = document.createElement('summary'),
      info = document.createElement('p');
    summary.textContent = '查看能力范围';
    info.textContent =
      (settings.capabilities || [])
        .map(
          (c) => c.label + (c.available === false ? '（' + (c.reason || '当前不可用') + '）' : '')
        )
        .join('、') || '权限作用于当前版本提供的工具，具体操作以回执为准。';
    detail.append(summary, info);
    box.append(detail);
    $('.assistant-composer').append(box);
    box.showPopover();
    trigger.setAttribute('aria-expanded', 'true');
    box.querySelector('[aria-pressed="true"]')?.focus();
  }
  function clearApprovals() {
    for (const card of document.querySelectorAll('.assistant-approval-card')) card.remove();
    approvalRows = [];
  }
  function renderApprovals(items) {
    clearApprovals();
    const sid = session();
    if (!sid) return;
    approvalRows = (Array.isArray(items) ? items : []).filter(
      (item) => item.status === 'pending' && item.sessionId === sid
    );
    for (const item of approvalRows) {
      const owner = account(),
        epoch = serial,
        action = item.action || {},
        card = document.createElement('section');
      card.className = 'assistant-approval-card';
      card.dataset.approvalId = item.id;
      const title = document.createElement('strong');
      title.textContent = action.label || '这一步需要你确认';
      const summary = document.createElement('p');
      summary.textContent = action.summary || '请核对下面的具体操作。';
      const target = document.createElement('p');
      target.className = 'assistant-approval-target';
      target.textContent = '目标：' + (action.target || '当前作品');
      card.append(title, summary, target);
      if (action.contentPreview) {
        const details = document.createElement('details'),
          caption = document.createElement('summary'),
          preview = document.createElement('pre');
        caption.textContent = action.previewTruncated
          ? '查看内容摘要（非完整内容）'
          : '查看操作内容';
        preview.textContent = String(action.contentPreview).slice(0, 6000);
        details.append(caption, preview);
        if (action.previewTruncated || String(action.contentPreview).length > 6000) {
          const note = document.createElement('p');
          note.textContent =
            '这里显示部分内容' +
            (Number.isFinite(action.contentLength)
              ? '，全文共 ' + action.contentLength + ' 字'
              : '') +
            '，请按目标与内容摘要决定是否允许。';
          details.append(note);
        }
        card.append(details);
      }
      const feedback = document.createElement('p');
      feedback.setAttribute('role', 'status');
      const actions = document.createElement('div');
      actions.className = 'actions';
      for (const decision of ['deny', 'approve']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = decision === 'approve' ? '批准这一次' : '拒绝';
        button.className = decision === 'approve' ? 'primary' : 'subtle';
        button.dataset.approvalDecision = decision;
        if (decision === 'deny') button.dataset.accessView = '';
        button.onclick = async () => {
          if (button.disabled) return;
          for (const b of actions.querySelectorAll('button')) b.disabled = true;
          try {
            if (!same(owner, epoch, sid)) return;
            await command('assistant.approvals.respond', { sessionId: sid, id: item.id, decision });
            if (!same(owner, epoch, sid)) return;
            card.remove();
            if (typeof refreshAssistant === 'function') {
              assistantSignature = '';
              await refreshAssistant();
            }
          } catch (e) {
            if (same(owner, epoch, sid)) feedback.textContent = e.message;
          } finally {
            if (same(owner, epoch, sid))
              for (const b of actions.querySelectorAll('button')) b.disabled = false;
          }
        };
        actions.append(button);
      }
      card.append(feedback, actions);
      $('#assistant-events')?.append(card);
    }
  }
  document.addEventListener('click', (event) => {
    if (
      popover &&
      !popover.contains(event.target) &&
      !$('#assistant-permissions')?.contains(event.target)
    )
      dismiss();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && popover) {
      event.preventDefault();
      dismiss();
      $('#assistant-permissions')?.focus();
    }
  });
  global.addEventListener('sj-assistant-visibility', (event) => {
    if (!event.detail?.expanded) dismiss();
  });
  global.addEventListener('sj-access-changed', () => {
    const next = account();
    if (next === identity) return;
    identity = next;
    serial++;
    settings = null;
    pending = null;
    busy = false;
    dismiss();
    fullDialog?.close();
    clearApprovals();
    $('#assistant-permission-intro')?.remove();
    render();
    void load();
  });
  global.addEventListener('sj-assistant-session-changed', () => {
    dismiss();
    clearApprovals();
  });
  global.SJAssistantPermissions = { load, renderApprovals };
  ensure();
})(window);
