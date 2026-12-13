'use strict';
let assistantProviders = [],
  assistantLoaded = false,
  assistantLoading = false,
  assistantProject = '',
  assistantRun = null,
  assistantPollBusy = false,
  assistantSubmitting = false,
  assistantSendPreparing = false,
  assistantSignature = '';
let assistantProviderEpoch = 0,
  providerSettingsEpoch = 0,
  assistantProviderError = '',
  providerUpdateTimer,
  assistantProviderPromise = null,
  assistantProviderSnapshot = null;
let assistantAccounts = [],
  assistantManaged = null,
  assistantProviderRoles = {},
  assistantMaxProviders = 8,
  assistantCanAddProvider = true,
  assistantChatLoadedScope = '',
  assistantScopeEpoch = 0;
const assistantHandledUiActions = new Set();
const assistantVideoResultsSeen = new Set();
const assistantOpenDisclosures = new Set();
const providerRoleDraft = {};
let providerRoleDraftOwner;
const textRoleLabels = {
  assistant: '小鱼 · 创作助手', writer: '墨生 · 文案 / 写作', research: '阿探 · 榜单 / 对标整理',
  videoPlan: '望舒 · 视频创作', editing: '阿准 · 视频剪辑'
};
const roleMembers = { assistant: 'fish', writer: 'writing', research: 'research', videoPlan: 'video', editing: 'editing' };
const HOSTED_ASSISTANT_ID = 'reignix-built-in';
let assistantModelChoice = { account: null, id: '' };
function assistantRoleRevision(snapshot) {
  return Object.keys(textRoleLabels).filter((role) => snapshot?.globalMemberRoles?.includes(role))
    .map((role) => role + '=' + (snapshot.roleRevisions?.[role] || snapshot.roles?.[role] || '')).join('|');
}
function assistantTeamModelOverrideId() {
  const account = assistantAccount();
  if (assistantModelChoice.account !== account) {
    let id = '', revision = '';
    try {
      const storage = window.SJLocalStorage || localStorage;
      const saved = storage.getItem('reignix.assistant.model.' + account) || '';
      if (saved.startsWith('{')) {
        const entry = JSON.parse(saved);
        if (typeof entry.id === 'string' && typeof entry.revision === 'string') {
          id = entry.id;
          revision = entry.revision;
        }
      } else id = saved;
    } catch {}
    assistantModelChoice = { account, id, revision };
  }
  if (assistantModelChoice.id && assistantProviderSnapshot?.account === account &&
      assistantModelChoice.revision !== assistantRoleRevision(assistantProviderSnapshot)) setAssistantTeamModelOverride('');
  return assistantModelChoice.id;
}
function setAssistantTeamModelOverride(id) {
  const account = assistantAccount();
  const revision = assistantRoleRevision(assistantProviderSnapshot);
  assistantModelChoice = { account, id, revision };
  try {
    const storage = window.SJLocalStorage || localStorage;
    storage.setItem('reignix.assistant.model.' + account, id ? JSON.stringify({ id, revision }) : '');
  } catch {}
}
function changeAssistantTeamModelOverride(id) {
  setAssistantTeamModelOverride(id);
  window.SJTeam?.render();
  syncAssistantContextSummary();
}
function assistantIsManaged(provider) {
  return Boolean(
    provider &&
      (provider.managed === true ||
        [HOSTED_ASSISTANT_ID, 'managed-reignix-deepseek-1017'].includes(
          provider.providerId || provider.id
        ))
  );
}
function assistantProviderChoiceId(id) {
  return assistantIsManaged({ id }) ? HOSTED_ASSISTANT_ID : id;
}
function assistantChoices(role = 'assistant') {
  return role === 'assistant' && assistantManaged
    ? [assistantManaged, ...assistantProviders]
    : assistantProviders;
}
function assistantModelLabel(provider) {
  const name = String(provider.name || ''),
    model = String(provider.model || '');
  return assistantIsManaged(provider)
    ? `REIGNIX 内置助手${provider.available === false ? '（暂不可用）' : ''}`
    : provider.modelDisplayLabel
      ? `${provider.accountName || name || provider.vendorId} · ${provider.modelDisplayLabel}`
      : name.endsWith(model)
        ? name
        : `${name} · ${model}`;
}
function assistantNonTextModel(model) {
  return /(?:^|[-_/.])(?:gpt-image\d*|dall-e|imagen|flux|stable-diffusion|sdxl|midjourney|whisper|tts|sora|veo|kling|vidu|embedding|rerank)(?:[-_/.\d]|$)/i.test(
    String(model || '')
  );
}
function assistantPublicNotice(value, fallback = '本次操作未完成，请稍后重试。') {
  const text = typeof value === 'string' ? value : value?.message;
  if (!text || !/[\u3400-\u9fff]/.test(text)) return fallback;
  // Only product-facing messages belong in ordinary conversation and task status.
  if (
    /https?:\/\/|[a-z]:[\\/]|localhost|127\.0\.0\.1|api[_ -]?key|bearer\s|stack\s*trace|\b(?:endpoint|provider|token|baseUrl|sqlite|mcpServers)\b|DeepSeek|NovelCatch|TikHub|Breeze|OpenAI|Anthropic|voc_[a-z\d]+|\b[a-z]+(?:\.[a-z_]+){2,}\b/i.test(
      text
    )
  )
    return fallback;
  return text;
}
function assistantPublicError(error) {
  const code = typeof error === 'object' ? String(error?.code || '') : '';
  if (/MEMBERSHIP|ACCOUNT_REQUIRED|AUTH_REQUIRED/.test(code))
    return '请在用户页确认登录状态和使用权限后重试。';
  if (/DAILY_LIMIT|QUOTA_EXHAUSTED|QUOTA_EXCEEDED/.test(code))
    return '今日免费额度已用完，请在额度恢复后继续。';
  if (/HTTP_50\d|UNAVAILABLE|TIMEOUT|NETWORK/.test(code)) return '服务暂时不可用，请稍后继续。';
  return assistantPublicNotice(error);
}
function assistantRunModelLabel(run) {
  if (assistantIsManaged(run)) return 'REIGNIX 内置助手';
  const own = assistantProviders.find((provider) => provider.id === run?.providerId);
  return own ? assistantModelLabel(own) : '创作助手';
}
function assistantEventPresentation(event) {
  const market = window.SJAssistantMarket?.presentation(event);
  if (market) return { ...market, message: assistantPublicNotice(market.message, market.label) };
  if (event.type === 'team_model_fallback')
    return {
      label: '切换成员模型',
      message: assistantPublicNotice(event.message, '成员模型验证失败，改用本轮所选模型重试。')
    };
  const action = String(event.command || '');
  const actionLabel = /^(novelcatch|research|intelligence)\./.test(action)
    ? '查询参考资料'
    : /^(writing|longform)\./.test(action)
      ? '创作作品'
      : /^(generation|media|video)\./.test(action)
        ? '处理素材'
        : /^(project|document|doc|canvas|asset)\./.test(action)
          ? '整理作品'
          : '处理任务';
  if (['error', 'tool_error'].includes(event.type))
    return { label: '暂未完成', message: assistantPublicError(event) };
  if (action) {
    const complete = ['tool_complete', 'tool_result', 'tool_receipt_reused'].includes(event.type);
    return { label: actionLabel, message: complete ? '本项处理已完成。' : '正在处理，请稍候。' };
  }
  const states = {
    started: ['开始处理', '正在准备本次对话。'],
    thinking: ['正在思考', '正在整理你的要求。'],
    reply: ['回复已准备好', '内容见上方对话。'],
    cancelled: ['已停止', '本轮处理已停止。'],
    context_compacted: ['整理对话', '已整理对话，原聊天保留。'],
    context_recovery: ['查看前文', '正在读取相关对话。'],
    attachment_reading: ['读取附件', '正在查看你提供的素材。'],
    video_reading: ['读取视频', '正在查看视频内容。'],
    project_created: ['作品已建立', '可从当前对话或我的作品中打开。'],
    writing_started: ['开始创作', '已开始处理本次创作。'],
    writing_handoff: ['创作进度', '请查看本次创作的进度与结果。'],
    writing_feedback: ['修改意见已收到', '将按你的意见继续处理。'],
    memory_candidate: ['偏好待确认', '请在记忆中查看并确认。'],
    ui_action: ['打开相关页面', '已处理本次页面操作。']
  };
  const [label, message] = states[event.type] || ['进度更新', '正在处理本次任务。'];
  return { label, message };
}
function assistantDisclosureSummary(title, subject) {
  return `<summary class="assistant-disclosure-summary">
    <span class="assistant-disclosure-title" title="${esc(title)}">${esc(title)}</span>
    <span class="assistant-disclosure-action"><span>展开${subject}</span><span>收起${subject}</span></span>
  </summary>`;
}
function refreshAssistantDisclosures(container, render) {
  const selector = 'details[data-assistant-disclosure]',
    keyFor = (details) => `${container.id}:${details.dataset.assistantDisclosure}`;
  const remember = (details, key) => {
    if (details.open) assistantOpenDisclosures.add(key);
    else assistantOpenDisclosures.delete(key);
  };
  let focusedKey;
  for (const details of container.querySelectorAll(selector)) {
    const key = keyFor(details);
    remember(details, key);
    if (details.firstElementChild === document.activeElement) focusedKey = key;
  }
  render();
  for (const details of container.querySelectorAll(selector)) {
    const key = keyFor(details);
    details.open = assistantOpenDisclosures.has(key);
    details.ontoggle = () => {
      if (details.isConnected) remember(details, key);
    };
    if (key === focusedKey) details.firstElementChild.focus({ preventScroll: true });
  }
}
function assistantExecutionMarkup(run, recent = false) {
  if (!Array.isArray(run?.events) || !run.events.length) return '';
  const events = recent ? run.events.slice(-10) : run.events;
  const summary = assistantDisclosureSummary(
    `本次执行记录 · ${assistantRunModelLabel(run)}`,
    '记录'
  );
  const bodyAttrs = recent
    ? ''
    : ' id="assistant-record-lines" tabindex="0" role="region" aria-label="执行记录明细"';
  return `<details class="assistant-run-history" data-assistant-disclosure="run:${esc(run.id || '')}">${summary}<div${bodyAttrs}>${events
    .map((event) => {
      const shown = assistantEventPresentation(event);
      const clock = new Date(event.at);
      const time = Number.isFinite(clock.getTime())
        ? `<time>${clock.toLocaleTimeString('zh-CN', { hour12: false })}</time> `
        : '';
      return `<p>${time}<span class="badge">${esc(shown.label)}</span> ${esc(shown.message)}</p>`;
    })
    .join('')}</div></details>`;
}
function renderAssistantRailRecord(run) {
  const view = $('#assistant-record-view');
  if (!view) return;
  const markup = assistantExecutionMarkup(run);
  if (view._recordMarkup === markup) return;
  const oldLines = $('#assistant-record-lines');
  const scrollTop = oldLines?.scrollTop || 0;
  const wasReading = oldLines && oldLines.scrollHeight - oldLines.clientHeight - scrollTop > 24;
  const sameRun = run?.id && view.dataset.runId === run.id;
  const refocus = sameRun && document.activeElement === oldLines;
  view.dataset.runId = run?.id || '';
  view._recordMarkup = markup;
  $('#assistant-record-dock').hidden = !markup;
  refreshAssistantDisclosures(view, () => {
    view.innerHTML = markup;
  });
  const lines = $('#assistant-record-lines');
  if (lines && view.firstElementChild.open) {
    lines.scrollTop = sameRun && wasReading ? scrollTop : lines.scrollHeight;
    if (refocus) lines.focus({ preventScroll: true });
  }
}
function assistantModelPrompt() {
  if (window.SJAccess?.canUse?.() === false) return '请先登录并确认使用权限，再开始对话。';
  const selected = $('#assistant-provider')?.value;
  return selected ? '' : '在设置中连接助手模型';
}
let assistantSessionId = '',
  assistantSessions = [],
  assistantSessionsLoaded = false,
  assistantSessionsPromise = null,
  assistantSessionBusy = false,
  assistantSessionSerial = 0,
  assistantProjectSelectionSerial = 0;
const assistantDrafts = new Map();
const pendingAssistantDraftWrites = new Map();
let assistantTaskProgress = [];
let assistantQueuedMessages = [];
let assistantStoppingRunId = '';
let assistantPauseRequest = null;
let assistantMarketRetry = null;
let assistantArtifactDialog = null;
let assistantSessionDialog = null;
let assistantLongProject = '';
let assistantVideoProject = '';
const assistantWorkbenchProject = () => assistantLongProject || assistantVideoProject;
const assistantSessionsEnabled = () => !!$('#assistant-session');
function assistantBinding() {
  return assistantSessionId
    ? { sessionId: assistantSessionId }
    : assistantProject
      ? { projectId: assistantProject }
      : { scope: 'workspace' };
}
const assistantDraftStorageKey = (account = assistantAccount(), scope = assistantScope()) =>
  'reignix.assistant.draft.' + JSON.stringify([account, scope]);
const hasAssistantDraft = (draft) => Boolean(draft?.text || draft?.attachments?.length);
function saveAssistantDraft() {
  const input = $('#assistant-input');
  const account = assistantAccount();
  if (!input || account !== assistantAccountIdentity) return;
  const scope = assistantScope();
  const key = assistantDraftStorageKey(account, scope);
  const previous = assistantDrafts.get(scope);
  const draft = {
    text: input.value,
    attachments: assistantAttachments.map((a) => ({ ...a }))
  };
  assistantDrafts.set(scope, draft);
  if (hasAssistantDraft(draft)) {
    const attachments = draft.attachments.map(({ id, name }) => ({ id, name }));
    pendingAssistantDraftWrites.set(key, JSON.stringify({ text: draft.text, attachments }));
  } else if (hasAssistantDraft(previous) || pendingAssistantDraftWrites.has(key)) {
    pendingAssistantDraftWrites.set(key, null);
  }
}
function readAssistantDraft(scope = assistantScope()) {
  if (assistantDrafts.has(scope)) return assistantDrafts.get(scope);
  const key = assistantDraftStorageKey(assistantAccount(), scope);
  try {
    const storage = window.SJLocalStorage || localStorage;
    const raw = pendingAssistantDraftWrites.has(key)
      ? pendingAssistantDraftWrites.get(key)
      : storage.getItem(key);
    const saved = JSON.parse(raw);
    if (typeof saved?.text === 'string' && Array.isArray(saved.attachments)) {
      const draft = {
        text: saved.text,
        attachments: saved.attachments
          .filter((a) => typeof a?.id === 'string' && typeof a?.name === 'string')
          .slice(0, 4)
      };
      assistantDrafts.set(scope, draft);
      return draft;
    }
  } catch {}
  return null;
}
function restoreAssistantDraft() {
  const draft = readAssistantDraft();
  const input = $('#assistant-input');
  if (input) input.value = draft?.text || '';
  assistantAttachments = (draft?.attachments || []).map((a) => ({ ...a }));
  renderAssistantAttachments();
}
function removeAssistantDraft(account, scope) {
  const key = assistantDraftStorageKey(account, scope);
  assistantDrafts.delete(scope);
  pendingAssistantDraftWrites.set(key, null);
  try {
    if ((window.SJLocalStorage || localStorage).removeItem(key) !== false)
      pendingAssistantDraftWrites.delete(key);
  } catch {}
}
function flushAssistantDraftsForClose() {
  saveAssistantDraft();
  const storage = window.SJLocalStorage || localStorage;
  for (const [key, value] of pendingAssistantDraftWrites) {
    if (storage.saveDraft) storage.saveDraft(key, value);
    else if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
    pendingAssistantDraftWrites.delete(key);
  }
}
function renderAssistantSessions() {
  const select = $('#assistant-session');
  if (!select) return;
  const titles = new Map();
  const labels = assistantSessions.map((item) => {
    const title = item.title || '未命名会话';
    titles.set(title, (titles.get(title) || 0) + 1);
    const created = new Date(item.createdAt);
    return {
      item,
      title,
      time: Number.isFinite(created.getTime())
        ? created.toLocaleString('zh-CN', { hour12: false })
        : '创建时间未记录'
    };
  });
  const sessionLabel = (row) => {
    if (titles.get(row.title) === 1) return row.title;
    const peers = labels.filter((other) => other.title === row.title && other.time === row.time);
    if (peers.length === 1) return row.title + ' · ' + row.time;
    const id = String(row.item.id);
    let length = Math.min(6, id.length);
    while (
      length < id.length &&
      peers.some(
        (other) =>
          other.item.id !== row.item.id &&
          String(other.item.id).slice(0, length) === id.slice(0, length)
      )
    )
      length++;
    return row.title + ' · ' + row.time + ' · ' + id.slice(0, length);
  };
  const works = (state?.projects || []).filter((work) =>
    !assistantWorkbenchProject() || work.id === assistantWorkbenchProject());
  const projectNames = new Map(works.map((work) => [work.id, work.name]));
  const markup =
    '<option value="">' +
    (assistantWorkbenchProject() && assistantProject === assistantWorkbenchProject()
      ? assistantVideoProject
        ? '本片新对话'
        : '本书新对话'
      : '＋ 开始新对话') +
    '</option>' +
    (works.length ? '<optgroup label="作品对话">' + works.map((work) =>
      '<option value="work:' + esc(work.id) + '">' + esc(work.name) + '</option>').join('') + '</optgroup>' : '') +
    (labels.length ? '<optgroup label="会话历史">' : '') +
    labels
      .map((row) => {
        const projectName = projectNames.get(row.item.projectId);
        const label = (projectName && projectName !== row.title ? projectName + ' · ' : '') + sessionLabel(row);
        return `<option value="${esc(row.item.id)}">${esc(label)}${['queued', 'running'].includes(row.item.lastRunStatus) ? ' · 进行中' : ''}</option>`;
      }).join('') + (labels.length ? '</optgroup>' : '');
  if (select._sjSessionMarkup !== markup) {
    select.innerHTML = markup;
    select._sjSessionMarkup = markup;
  }
  select.value = assistantSessionId || (projectNames.has(assistantProject) ? 'work:' + assistantProject : '');
  const create = $('#assistant-new-session'),
    rename = $('#assistant-rename-session');
  if (create) create.disabled = assistantSessionBusy || assistantSubmitting;
  if (rename) rename.disabled = !assistantSessionId || assistantSessionBusy;
  const tools = $('#assistant-session-tools');
  if (tools) tools.disabled = assistantSessionBusy || assistantSubmitting;
  select.disabled = assistantSessionBusy || assistantSubmitting;
}
function rememberAssistantSession() {
  try {
    (window.SJLocalStorage || localStorage).setItem(
      'reignix.assistant.session.' + assistantAccount(),
      assistantSessionId
    );
  } catch {}
}
async function loadAssistantSessions() {
  if (!assistantSessionsEnabled() || assistantSessionsLoaded) return;
  if (assistantSessionsPromise) return assistantSessionsPromise;
  const identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch,
    serial = assistantSessionSerial;
  const pending = (async () => {
    const items = [];
    let offset = 0;
    for (let page = 0; page < 100; page++) {
      const result = await api('assistant.sessions.list', { offset, limit: 100 });
      if (
        identity !== assistantAccount() ||
        accountEpoch !== assistantAccountEpoch ||
        serial !== assistantSessionSerial
      )
        return;
      if (!Array.isArray(result?.items)) throw Error('会话列表读取失败，请重新打开对话。');
      items.push(...result.items);
      if (!result.hasMore) break;
      offset += result.items.length;
      if (!result.items.length) throw Error('会话列表没有继续返回记录。');
    }
    assistantSessions = items;
    assistantSessionsLoaded = true;
    let saved = '';
    try {
      saved =
        (window.SJLocalStorage || localStorage).getItem('reignix.assistant.session.' + identity) ||
        '';
    } catch {}
    const selected = items.find((item) => item.id === saved);
    if (
      selected &&
      !assistantSessionId &&
      !$('#assistant-input')?.value &&
      !$('#home-creation-prompt')?.value
    )
      applyAssistantSession(selected);
    else {
      if (!assistantSessionId && !$('#assistant-input')?.value && !assistantAttachments.length)
        restoreAssistantDraft();
      renderAssistantSessions();
    }
  })();
  assistantSessionsPromise = pending;
  try {
    await pending;
  } finally {
    if (assistantSessionsPromise === pending) assistantSessionsPromise = null;
  }
}
async function changeAssistantSession(action, item, current) {
  const { id } = item;
  const identity = assistantAccount();
  const result = await api(
    'assistant.sessions.' + action,
    {
      sessionId: id,
      ...(action === 'delete' ? { confirm: true } : {})
    },
    current
  );
  if (!current()) return;
  assistantSessionSerial++;
  if (action === 'restore')
    assistantSessions = [result, ...assistantSessions.filter((session) => session.id !== id)];
  else {
    assistantSessions = assistantSessions.filter((session) => session.id !== id);
    if (id === assistantSessionId) {
      applyAssistantSession(null, assistantWorkbenchProject());
      if ($('#home-team-history')) window.SJTeam?.currentMessages?.([]);
    }
    if (action === 'delete') {
      removeAssistantDraft(identity, id);
      try {
        window.SJTeam?.removeSessionDraft?.(identity, id);
      } catch {}
    }
  }
  renderAssistantSessions();
  window.SJTeam?.bindHome();
  window.SJTeam?.render();
  void window.SJTeam?.loadHome?.().catch(assistantError);
  return result;
}
async function openAssistantSessionDialog() {
  const identity = assistantAccount(),
    epoch = assistantAccountEpoch;
  await loadAssistantSessions();
  if (assistantSessionDialog || identity !== assistantAccount() || epoch !== assistantAccountEpoch)
    return;
  const dialog = document.createElement('dialog');
  dialog.className = 'assistant-session-dialog';
  dialog.setAttribute('aria-labelledby', 'assistant-session-dialog-title');
  dialog.innerHTML = `<div class="modal-head"><h2 id="assistant-session-dialog-title">管理会话</h2><button type="button" data-session-close class="subtle" aria-label="关闭会话管理">×</button></div>
    <div class="modal-body">
      <div class="actions" role="group" aria-label="会话状态"><button type="button" data-session-tab="active" aria-pressed="true">使用中</button><button type="button" data-session-tab="archived" aria-pressed="false">已归档</button></div>
      <div data-session-list></div><p class="muted" data-session-status role="status"></p>
    </div>`;
  assistantSessionDialog = dialog;
  document.body.append(dialog);
  let archived = false,
    rows = assistantSessions,
    confirming = '',
    busy = false,
    nextOffset = null;
  const current = () =>
    identity === assistantAccount() &&
    epoch === assistantAccountEpoch &&
    dialog === assistantSessionDialog;
  const status = dialog.querySelector('[data-session-status]');
  const list = dialog.querySelector('[data-session-list]');
  const render = () => {
    for (const tab of dialog.querySelectorAll('[data-session-tab]')) {
      tab.setAttribute(
        'aria-pressed',
        String((tab.dataset.sessionTab === 'archived') === archived)
      );
      tab.disabled = busy;
    }
    list.innerHTML =
      (rows.length
        ? rows
            .map((row) => {
              const title = row.title || '未命名会话';
              const id = esc(row.id);
              const created = new Date(row.createdAt);
              const time = Number.isFinite(created.getTime())
                ? created.toLocaleString('zh-CN', { hour12: false })
                : '';
              const working =
                ['queued', 'running'].includes(row.lastRunStatus) ||
                (row.id === assistantSessionId &&
                  (assistantHasActiveTurn() || assistantQueuedMessages.length));
              const actions =
                confirming === row.id
                  ? `<span>永久删除此会话及其附件缓存？</span><button type="button" class="small" data-session-operation="cancel" data-session-id="${id}">取消</button><button type="button" class="small danger" data-session-operation="confirm" data-session-id="${id}">永久删除</button>`
                  : `<button type="button" class="small" data-session-operation="${archived ? 'restore' : 'archive'}" data-session-id="${id}" ${working ? 'disabled' : ''}>${archived ? '恢复' : '归档'}</button><button type="button" class="small danger" data-session-operation="delete" data-session-id="${id}" ${working ? 'disabled' : ''}>删除</button>`;
              return `<article class="assistant-session-entry"><div><strong>${esc(title)}${working ? ' · 进行中' : ''}</strong><small>${esc(time)}${row.id === assistantSessionId ? ' · 当前会话' : ''}</small></div><div class="actions">${actions}</div></article>`;
            })
            .join('')
        : `<p class="muted">${archived ? '还没有归档的会话。' : '当前没有会话。'}</p>`) +
      (nextOffset === null ? '' : '<button type="button" data-session-more>加载更多</button>');
    if (busy) for (const button of list.querySelectorAll('button')) button.disabled = true;
  };
  const readArchived = async (offset = 0) => {
    const page = await api(
      'assistant.sessions.list',
      { archived: true, limit: 50, offset },
      current
    );
    if (!current()) return;
    if (!Array.isArray(page?.items)) throw Error('归档列表读取失败。');
    rows = offset ? [...rows, ...page.items] : page.items;
    nextOffset = page.hasMore ? offset + page.items.length : null;
  };
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (assistantSessionDialog === dialog) assistantSessionDialog = null;
    dialog.remove();
    if (identity === assistantAccount() && epoch === assistantAccountEpoch)
      $('#assistant-session-tools')?.focus?.();
  });
  dialog.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled || busy) return;
    if (button.hasAttribute('data-session-close')) return dialog.close();
    const operation = button.dataset.sessionOperation;
    const item = rows.find((row) => row.id === button.dataset.sessionId);
    if (operation === 'delete' || operation === 'cancel') {
      confirming = operation === 'delete' ? item?.id || '' : '';
      render();
      const focus = operation === 'delete' ? 'cancel' : 'delete';
      [...list.querySelectorAll('[data-session-operation]')]
        .find(
          (action) =>
            action.dataset.sessionId === item?.id && action.dataset.sessionOperation === focus
        )
        ?.focus();
      return;
    }
    busy = true;
    status.textContent = '';
    render();
    try {
      if (button.dataset.sessionTab) {
        archived = button.dataset.sessionTab === 'archived';
        confirming = '';
        nextOffset = null;
        rows = archived ? [] : assistantSessions;
        if (archived) await readArchived();
      } else if (button.hasAttribute('data-session-more') && nextOffset !== null) {
        await readArchived(nextOffset);
      } else if (item && operation) {
        const action = operation === 'confirm' ? 'delete' : operation;
        const result = await changeAssistantSession(action, item, current);
        if (!current() || !result) return;
        confirming = '';
        rows = rows.filter((row) => row.id !== item.id);
        if (archived && nextOffset !== null) nextOffset--;
        status.textContent =
          action === 'archive'
            ? '已归档，可以在「已归档」恢复。'
            : action === 'restore'
              ? '已恢复到会话列表。'
              : result.cleanupPending
                ? '已删除会话，下次启动时会重试清理剩余缓存。'
                : '已永久删除会话。';
      }
    } catch (error) {
      if (current()) status.textContent = assistantPublicError(error);
    } finally {
      busy = false;
      if (current()) {
        render();
        if (!dialog.contains(document.activeElement) || document.activeElement === dialog)
          [...dialog.querySelectorAll('[data-session-tab]')]
            .find((tab) => tab.getAttribute('aria-pressed') === 'true')
            ?.focus();
      }
    }
  });
  render();
  dialog.showModal();
}
function applyAssistantSession(session, projectId = '') {
  saveAssistantDraft();
  assistantNotice = null;
  assistantMessageCount = 0;
  assistantScopeEpoch++;
  assistantPollSerial++;
  assistantPollBusy = false;
  assistantArtifactDialog?.close?.();
  assistantArtifactDialog?.remove?.();
  assistantArtifactDialog = null;
  assistantTaskProgress = [];
  assistantQueuedMessages = [];
  assistantStoppingRunId = '';
  assistantSessionId = session?.id || '';
  assistantProject = session?.projectId || projectId;
  assistantRun = null;
  assistantSignature = '';
  assistantChatLoadedScope = '';
  if (session) {
    const at = assistantSessions.findIndex((item) => item.id === session.id);
    if (at < 0) assistantSessions.unshift(session);
    else assistantSessions[at] = session;
  }
  restoreAssistantDraft();
  $('#assistant-project').value = assistantProject;
  $('#assistant-messages').innerHTML = '';
  $('#assistant-events').innerHTML = '';
  renderAssistantRailRecord(null);
  window.SJAssistantKnowledge?.projectChanged?.();
  window.dispatchEvent(
    new CustomEvent('sj-assistant-session-changed', {
      detail: { sessionId: assistantSessionId, projectId: assistantProject }
    })
  );
  rememberAssistantSession();
  renderAssistantSessions();
  renderAssistantEmpty();
  syncAssistantActions();
}
async function newAssistantSession(projectId = '', teamRoom = '', beforeOpen) {
  if (assistantSessionBusy || assistantSubmitting) return null;
  const identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch,
    workbenchProject = assistantWorkbenchProject();
  assistantSessionBusy = true;
  renderAssistantSessions();
  try {
    const session = await api('assistant.sessions.create', {
      ...(projectId ? { projectId } : { scope: 'workspace' }),
      ...(teamRoom
        ? {
            teamRoom,
            title: {
              general: '团队总规划',
              private: '小鱼私聊',
              research: '阿探 · 情报规划',
              writing: '墨生 · 内容规划',
              video: '望舒 · 镜头规划',
              editing: '阿准 · 剪辑规划'
            }[teamRoom]
          }
        : {})
    });
    if (
      identity !== assistantAccount() ||
      accountEpoch !== assistantAccountEpoch ||
      workbenchProject !== assistantWorkbenchProject()
    )
      return null;
    if (!session?.id) throw Error('新会话未建立，请重试。');
    if (beforeOpen?.(session) === false) return null;
    assistantSessionSerial++;
    assistantSessionsLoaded = true;
    applyAssistantSession(session);
    if (!teamRoom) void window.SJAssistantKnowledge?.open?.('chat');
    await refreshAssistant();
    if (!teamRoom || !$('#home-team-controls')) $('#assistant-input').focus?.();
    return session;
  } finally {
    if (identity === assistantAccount() && accountEpoch === assistantAccountEpoch) {
      assistantSessionBusy = false;
      renderAssistantSessions();
    }
  }
}
async function startAssistantSession({ keepRoom = false } = {}) {
  if (typeof route !== 'undefined' && route === 'home' && window.SJTeam?.newHome)
    return window.SJTeam.newHome();
  const room = keepRoom && window.SJTeam?.room();
  return room
    ? window.SJTeam.select(room, assistantWorkbenchProject(), true)
    : newAssistantSession(assistantWorkbenchProject());
}
async function selectAssistantSession(id, { fromHome = false } = {}) {
  const identity = assistantAccount(),
    epoch = assistantAccountEpoch;
  const navigation = fromHome ? navigationEpoch : null;
  await loadAssistantSessions();
  if (
    identity !== assistantAccount() ||
    epoch !== assistantAccountEpoch ||
    (fromHome && (route !== 'home' || navigation !== navigationEpoch))
  )
    return;
  const session = assistantSessions.find((item) => item.id === id);
  if (!session) {
    if (!id) return newAssistantSession(assistantWorkbenchProject());
    throw Error('该会话未在当前账号中找到，请刷新后重试。');
  }
  if (fromHome) window.SJTeam?.rememberHomeSession(id);
  if (id === assistantSessionId) {
    if (fromHome) window.SJTeam?.adoptTranscript();
    return;
  }
  applyAssistantSession(session);
  await refreshAssistant();
}
async function ensureAssistantSession() {
  if (!assistantSessionsEnabled()) return assistantBinding();
  await loadAssistantSessions();
  if (!assistantSessionId) {
    const identity = assistantAccount(),
      epoch = assistantAccountEpoch,
      originalScope = assistantScope(),
      draft = {
        text: $('#assistant-input')?.value || '',
        attachments: assistantAttachments.map((a) => ({ ...a }))
      };
    const session = await newAssistantSession(assistantProject);
    if (!session) throw Error('请等待会话建立后再发送。');
    if (
      identity !== assistantAccount() ||
      epoch !== assistantAccountEpoch ||
      assistantSessionId !== session.id
    )
      throw Error('会话已切换，请在当前会话重新发送。');
    $('#assistant-input').value = draft.text;
    assistantAttachments = draft.attachments;
    removeAssistantDraft(identity, originalScope);
    saveAssistantDraft();
    renderAssistantAttachments();
  }
  return assistantBinding();
}
const REASONING_LEVELS = ['chat', 'low', 'high', 'max'];
let assistantReasoningLevel = (() => {
  try {
    const saved = (window.SJLocalStorage || localStorage).getItem('reignix.assistant.reasoning');
    return REASONING_LEVELS.includes(saved) ? saved : 'chat';
  } catch {
    return 'chat';
  }
})();
function reasoningLevel() {
  return assistantReasoningLevel;
}
function setReasoningLevel(level) {
  if (!REASONING_LEVELS.includes(level)) return reasoningLevel();
  assistantReasoningLevel = level;
  try {
    (window.SJLocalStorage || localStorage).setItem('reignix.assistant.reasoning', level);
  } catch {}
  if (typeof syncAssistantReasoning === 'function') syncAssistantReasoning();
  try {
    window.dispatchEvent(new CustomEvent('sj-assistant-reasoning', { detail: { level } }));
  } catch {}
  return level;
}
window.SJAssistantSession = {
  binding: assistantBinding,
  ensure: ensureAssistantSession,
  bindProject: selectAssistantProject,
  reasoningLevel,
  setReasoningLevel
};

function syncAssistantReasoning() {
  const homeLevel = $('.director-home-level select');
  if (homeLevel) homeLevel.value = assistantReasoningLevel;
  const nodes =
    typeof document !== 'undefined' && typeof document.querySelectorAll === 'function'
      ? document.querySelectorAll('[data-reasoning-level]')
      : [];
  for (const button of nodes) {
    const active = button.dataset.reasoningLevel === assistantReasoningLevel;
    const labels = { chat: '快捷', low: '轻度', high: '深入', max: '最强' };
    button.textContent = labels[button.dataset.reasoningLevel] || button.dataset.reasoningLevel;
    button.title =
      {
        chat: '快捷对话，尽快答复',
        low: '轻度推理，平衡速度',
        high: '深入推理，适合复杂要求',
        max: '最强推理，通常等待更久'
      }[button.dataset.reasoningLevel] || '';
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('is-active', active);
  }
}
const assistantScope = () => assistantSessionId || assistantProject || 'workspace';
const assistantAccount = () => String(window.SJAccess?.accountId?.() ?? 'guest');
let assistantAccountIdentity = assistantAccount(),
  assistantAccountEpoch = 0,
  assistantPollSerial = 0;
let assistantAttachments = [];
let assistantNotice = null;
let assistantMessageCount = 0;
function renderAssistantStatus(message, error = false) {
  const notice =
    assistantNotice?.scope === assistantScope() && assistantNotice?.account === assistantAccount()
      ? assistantNotice
      : null;
  const target = $('#assistant-status');
  if (!target) return;
  const value = notice?.message || message;
  if (target.textContent !== value) target.textContent = value;
  target.classList.toggle('status-error', !!notice || error);
  const home = $('#home-team-status');
  if (home) {
    const current = !window.SJTeam || window.SJTeam.homeIsCurrent();
    const homeValue = current ? value : '';
    if (home.textContent !== homeValue) home.textContent = homeValue;
    home.classList.toggle('status-error', current && (!!notice || error));
  }
}
const assistantHasActiveTurn = () =>
  !!assistantStoppingRunId || ['queued', 'running'].includes(assistantRun?.status);
const assistantActiveWritingTask = () =>
  assistantTaskProgress.find((task) => ['queued', 'running'].includes(task.status));
function creditAlternativeForRun(run) {
  if (run?.status !== 'failed' || run.errorCode !== 'PROVIDER_HTTP_402' ||
      typeof MoliCreditCatalog === 'undefined' || MoliCreditCatalog.creditModel(assistantTeamModelOverrideId()))
    return null;
  return MoliCreditCatalog.defaultTextProfile(assistantProviders, run.model);
}
async function controlAssistantRun(kind, id) {
  if (kind === 'choose-credit') {
    if (assistantRun?.id !== id || assistantHasActiveTurn()) return;
    const card = creditAlternativeForRun(assistantRun);
    const select = $('#assistant-provider');
    if (!card || !Array.from(select.options).some((option) => option.value === card.id)) return;
    select.value = card.id;
    select.dispatchEvent(new Event('change'));
    syncHomeAssistantModel();
    toast('已切换到月卡积分，发送下一条消息时使用。');
    return;
  }
  if (kind === 'market-review') {
    if (assistantRun?.id === id && assistantRun.marketReview)
      await showAssistantMarketReview(assistantRun);
    return;
  }
  if (kind === 'market-retry') {
    if (
      assistantRun?.id !== id ||
      !assistantRun.marketRetryAvailable ||
      assistantMarketRetry ||
      assistantSubmitting
    )
      return;
    const key = assistantScope(),
      epoch = assistantScopeEpoch,
      identity = assistantAccount();
    const context = window.captureAssistantNavigationContext?.();
    const isCurrent = () =>
      assistantScope() === key && assistantScopeEpoch === epoch && assistantAccount() === identity;
    assistantMarketRetry = { id };
    const pending = assistantMarketRetry;
    renderAssistantRunControls();
    try {
      const run = await api(
        'assistant.market.retry',
        { ...assistantBinding(), runId: id },
        isCurrent
      );
      if (!isCurrent()) return;
      if (context) assistantMarketOrigins.set(run.id, { context, epoch, key });
      assistantRun = run;
      assistantSignature = '';
      renderAssistantStatus(assistantStatusLabel(run));
      await refreshAssistant();
    } catch (error) {
      if (isCurrent()) throw error;
    } finally {
      if (assistantMarketRetry === pending) assistantMarketRetry = null;
      renderAssistantRunControls();
    }
    return;
  }
  if (kind === 'short-plan') {
    const handoff = assistantRun?.writingHandoff;
    if (handoff?.shortPlan && handoff.id === id) await openAssistantWritingHandoff(handoff);
    return;
  }
  if (kind === 'remove' && !assistantQueuedMessages.some((item) => item.id === id)) return;
  const scope = assistantScope(),
    epoch = assistantScopeEpoch,
    account = assistantAccount();
  if (kind === 'resume') await api('assistant.chat.queue.resume', assistantBinding());
  else if (kind === 'writing') {
    const task = assistantActiveWritingTask();
    if (task?.writingRunId !== id) return;
    await api('writing.cancel', { projectId: task.projectId, id, activeOnly: true });
  } else await api('assistant.chat.cancel', { id });
  if (assistantScope() !== scope || assistantScopeEpoch !== epoch || assistantAccount() !== account)
    return;
  assistantSignature = '';
  await refreshAssistant();
}
function assistantIsPausing() {
  return (
    !!assistantStoppingRunId ||
    (assistantPauseRequest?.account === assistantAccount() &&
      assistantPauseRequest.epoch === assistantScopeEpoch)
  );
}
async function pauseAssistantRun() {
  if (assistantIsPausing() || window.SJTeam?.isSwitching()) return;
  const active = assistantHasActiveTurn();
  const writing = !active && assistantActiveWritingTask();
  const id = active ? assistantRun?.id : writing?.writingRunId;
  if (!id) return;
  const request = { account: assistantAccount(), epoch: assistantScopeEpoch };
  assistantPauseRequest = request;
  renderAssistantRunControls();
  try {
    await controlAssistantRun(writing ? 'writing' : 'stop', id);
  } catch (error) {
    if (request.account === assistantAccount() && request.epoch === assistantScopeEpoch)
      assistantError(error);
  } finally {
    if (assistantPauseRequest === request) assistantPauseRequest = null;
    renderAssistantRunControls();
  }
}
function syncAssistantPauseButton(button, running) {
  if (!button) return;
  const pausing = assistantIsPausing();
  button.hidden = !running;
  button.disabled = pausing || !!window.SJTeam?.isSwitching();
  const icon = button.id === 'assistant-cancel' && window.MoliIcons?.SEND_ICONS?.running;
  if (icon) {
    if (!button.firstElementChild) {
      button.classList.add('moli-koi-send-btn', 'running');
      button.innerHTML = icon;
    }
    button.setAttribute('aria-label', pausing ? '正在暂停' : '暂停当前执行');
    button.title = pausing ? '正在暂停' : '暂停当前执行，保留已保存的结果';
    return;
  }
  const label = pausing ? '正在暂停' : '运行中 · 暂停';
  if (button.textContent !== label) button.textContent = label;
}
function syncHomeAssistantSend() {
  const send = $('#home-assistant-send');
  if (!send) return;
  const current = !window.SJTeam || window.SJTeam.homeIsCurrent();
  const running = current && (assistantHasActiveTurn() || !!assistantActiveWritingTask());
  const canSend =
    !assistantSubmitting &&
    !window.SJTeam?.isSwitching() &&
    (!!$('#home-creation-prompt')?.value.trim() || !!window.SJTeam?.homeDraft().files.length);
  const queue = $('#home-assistant-queue');
  send.hidden = running;
  send.disabled = !canSend;
  if (queue) {
    queue.hidden = !running;
    queue.disabled = !canSend;
  }
  syncAssistantPauseButton($('#home-assistant-pause'), running);
}
function renderAssistantRunControls() {
  const busy = assistantHasActiveTurn() || !!assistantActiveWritingTask();
  const queue = assistantQueuedMessages;
  syncHomeAssistantSend();
  const send = $('#assistant-send');
  const addToQueue = $('#assistant-queue');
  if (send) send.hidden = busy;
  if (addToQueue) {
    addToQueue.hidden = !busy;
    addToQueue.disabled = !!send?.disabled;
  }
  syncAssistantPauseButton($('#assistant-cancel'), busy);
  for (const status of [$('#assistant-status'), $('#home-team-status')].filter(Boolean)) {
    if (typeof status.after !== 'function') continue;
    const isHome = status.id === 'home-team-status';
    const id = isHome ? 'home-assistant-run-controls' : 'assistant-run-controls';
    let container = $('#' + id);
    if (!container) {
      container = document.createElement('div');
      container.id = id;
      container.className = 'assistant-run-controls';
      (status.closest?.('.assistant-status-line') || status).after(container);
      container.onclick = async (event) => {
        const button = event.target.closest?.('[data-assistant-run-action]');
        if (!button || button.disabled) return;
        button.disabled = true;
        try {
          await controlAssistantRun(button.dataset.assistantRunAction, button.dataset.runId);
        } catch (error) {
          assistantError(error);
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      };
    }
    if (isHome && window.SJTeam && !window.SJTeam.homeIsCurrent()) {
      container.hidden = true;
      container._assistantControlMarkup = '';
      container.replaceChildren();
      continue;
    }
    const history = isHome ? assistantExecutionMarkup(assistantRun, true) : '';
    const handoff =
      isHome && assistantRun?.writingHandoff?.shortPlan ? assistantRun.writingHandoff : null;
    const handoffMarkup = handoff
      ? `<button type="button" class="small" data-assistant-run-action="short-plan" data-run-id="${esc(handoff.id)}">带入短篇创作台</button>`
      : '';
    const reviewMarkup =
      assistantRun?.status === 'complete' && assistantRun.marketReview
        ? `<button type="button" class="small" data-assistant-run-action="market-review" data-run-id="${esc(assistantRun.id)}">查看本轮选题</button>`
        : '';
    const retryMarkup = assistantRun?.marketRetryAvailable
      ? `<button type="button" class="small" data-assistant-run-action="market-retry" data-run-id="${esc(assistantRun.id)}" ${assistantMarketRetry ? 'disabled' : ''}>沿用资料重试推荐</button>`
      : '';
    const card = !busy && creditAlternativeForRun(assistantRun);
    const creditMarkup = card
      ? `<button type="button" class="small" data-assistant-run-action="choose-credit" data-run-id="${esc(assistantRun.id)}">改用月卡积分 · ${esc(card.name)}</button>`
      : '';
    container.hidden = !queue.length && !history && !handoff && !reviewMarkup && !retryMarkup && !creditMarkup;
    const markup =
      (queue.length
        ? `<details ${busy ? '' : 'open'}><summary>消息队列 · ${queue.length} 条${busy ? '' : '待启动'}</summary><ol>${queue.map((item) => `<li><span>${esc(item.preview || '附件或空消息')}</span><button type="button" class="small subtle" data-assistant-run-action="remove" data-run-id="${esc(item.id)}" aria-label="移出这条待发消息">移出</button></li>`).join('')}</ol>${busy ? '' : '<button type="button" class="small" data-assistant-run-action="resume">继续发送队列</button>'}</details>`
        : '') +
      history +
      handoffMarkup +
      reviewMarkup +
      retryMarkup +
      creditMarkup;
    if (container._assistantControlMarkup !== markup) {
      container._assistantControlMarkup = markup;
      refreshAssistantDisclosures(container, () => {
        container.innerHTML = markup;
      });
    }
  }
  const runId = assistantRun?.id;
  const epoch = assistantScopeEpoch;
  const isCurrent = () => assistantRun?.id === runId && assistantScopeEpoch === epoch;
  const binding = assistantBinding();
  window.SJAssistantMarket?.render(assistantRun, {
    anchors: [
      !window.SJTeam || window.SJTeam.homeIsCurrent() ? $('#home-assistant-run-controls') : null,
      $('#assistant-events')
    ],
    read: (stage, offset) =>
      api('assistant.market.evidence', { ...binding, runId, stage, offset }, isCurrent),
    open: (args) => api('research.public.open', { ...args, inApp: true }, isCurrent),
    navigate: (route) => window.SJAgentNavigate(route),
    notice: assistantPublicNotice,
    isCurrent
  });
}
function renderAssistantAttachments() {
  const home = $('#home-legacy-attachments');
  const rail = $('#assistant-attachments');
  for (const box of [rail, home]) {
    if (!box) continue;
    box.replaceChildren();
    if (box === home && (!window.SJTeam?.isPlainHome() || !window.SJTeam.homeIsCurrent())) continue;
    for (const a of assistantAttachments) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'small';
      b.textContent = a.name + ' ×';
      b.title = '移除本轮附件';
      b.onclick = () => {
        assistantAttachments = assistantAttachments.filter((x) => x.id !== a.id);
        saveAssistantDraft();
        renderAssistantAttachments();
      };
      box.append(b);
    }
  }
}
async function attachAssistantFiles() {
  const identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch,
    owner = $('#assistant-project').value,
    scopeKey = assistantScope(),
    scopeEpoch = assistantScopeEpoch;
  if (assistantIsManaged({ id: $('#assistant-provider')?.value })) {
    const settings = $('#assistant-settings');
    if (settings) settings.open = true;
    $('#assistant-provider')?.focus();
    throw Error(
      '内置助手暂不支持附件。请先在“作品与模型设置”选择自配模型，再添加素材；分析图片还需该型号支持图片输入。'
    );
  }
  if (!owner) throw Error('先选择一部作品，再导入这次对话要读取的媒体。');
  if (!window.studio?.importFiles) throw Error('请在桌面软件中导入媒体。');
  await flushPending();
  if (identity !== assistantAccount() || accountEpoch !== assistantAccountEpoch) return;
  const before = await api('project.get', { id: owner });
  if (identity !== assistantAccount() || accountEpoch !== assistantAccountEpoch) return;
  const r = await window.studio.importFiles(owner, before.revision);
  if (identity !== assistantAccount() || accountEpoch !== assistantAccountEpoch) return;
  if (r.cancelled) {
    toast('已取消添加附件，原对话保持不变。');
    return;
  }
  if (!r.ok) throw Error(r.error?.message || '附件导入失败');
  if (
    owner !== $('#assistant-project').value ||
    scopeKey !== assistantScope() ||
    scopeEpoch !== assistantScopeEpoch
  ) {
    toast('素材已保存到原作品，当前对话未引用。');
    return;
  }
  const old = new Set(before.assets.map((x) => x.id)),
    added = r.result.assets.filter((a) => !old.has(a.id));
  assistantAttachments = [...assistantAttachments, ...added].slice(0, 4);
  saveAssistantDraft();
  renderAssistantAttachments();
  if (project?.id === owner) project = r.result;
  await updateState();
  toast(
    added.length > 4
      ? '素材已全部保存到作品，本轮引用前四个；发送后可再添加其余素材。'
      : '素材已保存并加入本轮引用。发送时会核对所选模型能力；分析图片需要支持图片输入，视频音轨在本机转写。'
  );
}
const assistantCreatedNotices = new Set(),
  assistantNavigationContexts = new Map();
// Layout moves existing controls without replacing their identity or handlers.
function ensureAssistantLayout() {
  const rail = $('#assistant-rail');
  if (!rail || typeof rail.insertBefore !== 'function') return;
  const disclosure = $('#director-rail-settings');
  function revealSettings(open) {
    rail.dataset.directorCompact = String(!open);
    if (disclosure) {
      disclosure.textContent = '对话选项';
      disclosure.setAttribute('aria-expanded', String(open));
    }
    const options = $('#fish-conversation-options');
    if (options) options.hidden = !open;
  }
  if (disclosure)
    disclosure.onclick = () => {
      const open = rail.dataset.directorCompact === 'true';
      revealSettings(open);
    };
  let settings = $('#assistant-settings');
  const selectors = rail.querySelector('.assistant-selectors');
  if (!settings && selectors) {
    settings = document.createElement('details');
    settings.id = 'assistant-settings';
    settings.className = 'assistant-settings';
    const summary = document.createElement('summary');
    summary.dataset.accessView = '';
    summary.setAttribute('aria-label', '选择工作作品与执行模型');
    const label = document.createElement('span');
    label.id = 'assistant-context-summary';
    summary.append(label);
    settings.append(summary);
    selectors.before(settings);
    settings.append(selectors);
    document.addEventListener('click', (e) => {
      if (settings.open && !settings.contains(e.target)) settings.open = false;
    });
  }
  const head = rail.querySelector('.assistant-head');
  const sessionBar = rail.querySelector('.assistant-session-bar');
  const teamControls = $('#rail-team-controls');
  if (head && sessionBar && disclosure && teamControls && settings && !$('#fish-conversation-options')) {
    head.insertBefore(sessionBar, disclosure);
    const options = document.createElement('section');
    options.id = 'fish-conversation-options';
    options.setAttribute('aria-label', '对话选项');
    disclosure.setAttribute('aria-controls', options.id);
    head.after(options);
    options.append(teamControls, settings);
    revealSettings(false);
    document.addEventListener('click', (event) => {
      if (!options.hidden && !options.contains(event.target) && !disclosure.contains(event.target)) revealSettings(false);
    });
    options.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { revealSettings(false); disclosure.focus(); }
    });
  }
  let transcript = $('#assistant-transcript');
  const messages = $('#assistant-messages'),
    events = $('#assistant-events');
  if (!transcript && messages && events) {
    transcript = document.createElement('div');
    transcript.id = 'assistant-transcript';
    transcript.className = 'assistant-transcript';
    transcript.setAttribute('aria-label', '对话历史与任务进度');
    transcript.tabIndex = 0;
    messages.before(transcript);
    transcript.append(messages, events);
    const latest = document.createElement('button');
    latest.id = 'assistant-latest';
    latest.type = 'button';
    latest.dataset.accessView = '';
    latest.className = 'small subtle';
    latest.textContent = '↓ 最新消息';
    latest.hidden = true;
    latest.onclick = () => {
      void window.SJAssistantKnowledge?.open?.('chat');
      transcript.scrollTop = transcript.scrollHeight;
      latest.hidden = true;
    };
    rail.querySelector('.assistant-head')?.append(latest);
    transcript.addEventListener(
      'scroll',
      () => {
        if (transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 48)
          latest.hidden = true;
      },
      { passive: true }
    );
  }
  const tabs = $('#assistant-tabs');
  if (tabs && !tabs.dataset.layoutObserved) {
    tabs.dataset.layoutObserved = 'true';
    const sync = () => {
      const chat = tabs.querySelector('[aria-selected="true"]')?.dataset.assistantTab === 'chat';
      if (!chat && disclosure) revealSettings(false);
      if (transcript) transcript.hidden = !chat;
      if (settings) {
        settings.hidden = !chat;
        if (!chat) settings.open = false;
      }
      if (!chat && $('#assistant-latest')) $('#assistant-latest').hidden = true;
      window.SJLongformAssistant?.render?.();
    };
    new MutationObserver(sync).observe(tabs, {
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-selected']
    });
    sync();
  }
  syncAssistantContextSummary();
}
function syncAssistantContextSummary() {
  const label = $('#assistant-context-summary');
  if (!label) return;
  const work = $('#assistant-project'),
    provider = $('#assistant-provider');
  const teamRoom = window.SJTeam?.room();
  const dedicated = window.SJTeam?.modelNote?.($('#assistant-input')?.value);
  const name = work?.selectedOptions?.[0]?.textContent || '新想法 / 自由对话',
    model = dedicated || provider?.selectedOptions?.[0]?.textContent || '选择模型';
  label.textContent = '作品与模型设置 · ' + name + ' · ' + model;
  label.title = label.textContent + '（点击配置）';
  const control = $('#assistant-team-model-choice');
  if (control) {
    control.hidden = !teamRoom || !provider?.value;
    control.textContent = assistantTeamModelOverrideId() ? '恢复成员默认模型' : '指定上方模型';
  }
}
function syncAssistantActions() {
  syncAssistantContextSummary();
  syncAssistantReasoning();
  const reasoningHelp = document.querySelector('.assistant-reasoning small');
  if (reasoningHelp)
    reasoningHelp.textContent = assistantIsManaged({ id: $('#assistant-provider')?.value })
      ? '档位越高，等待通常越久。'
      : '生效档位取决于模型。';
  renderAssistantSessions();
  const running = assistantHasActiveTurn();
  let compact = $('#assistant-compact');
  if (!compact && $('#assistant-send')?.parentElement) {
    compact = document.createElement('button');
    compact.id = 'assistant-compact';
    compact.type = 'button';
    compact.className = 'small subtle';
    compact.textContent = '整理上下文';
    compact.title = '保留完整聊天记录，重新读取当前任务；不调用模型';
    $('#assistant-send').parentElement.append(compact);
  }
  if (compact) {
    compact.disabled = assistantSubmitting || running || assistantMessageCount === 0;
    compact.title = assistantMessageCount
      ? '按模型容量与材料总量整理，不按聊天条数；原聊天和作品保留，此按钮不调用模型'
      : '当前还没有聊天记录，无需整理';
  }
  const selected = $('#assistant-provider').value;
  const send = $('#assistant-send');
  send.disabled =
    (assistantLongProject ? assistantProject !== assistantLongProject : !selected) ||
    (assistantVideoProject && assistantProject !== assistantVideoProject) ||
    window.SJTeam?.isSwitching() ||
    assistantSubmitting;
  renderAssistantRunControls();
  window.SJLongformAssistant?.render?.();
}
async function compactAssistant() {
  if (assistantSubmitting || ['queued', 'running'].includes(assistantRun?.status)) return;
  if (!assistantMessageCount) throw Error('当前还没有聊天记录，无需整理上下文。');
  const projectId = $('#assistant-project').value,
    key = assistantScope(),
    binding = assistantBinding(),
    identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch,
    epoch = assistantScopeEpoch;
  assistantSubmitting = true;
  syncAssistantActions();
  try {
    const r = await api('assistant.chat.compact', binding);
    if (
      assistantScope() === key &&
      assistantScopeEpoch === epoch &&
      identity === assistantAccount() &&
      accountEpoch === assistantAccountEpoch
    ) {
      assistantRun = r;
      assistantSignature = '';
      await refreshAssistant();
    }
  } finally {
    if (identity === assistantAccount() && accountEpoch === assistantAccountEpoch) {
      assistantSubmitting = false;
      syncAssistantActions();
    }
  }
}
function renderAssistantEmpty() {
  if (assistantChatLoadedScope === assistantScope()) {
    if (assistantProviderError) assistantError(new Error(assistantProviderError));
    else if (!assistantRun && !assistantSubmitting) {
      renderAssistantStatus(
        assistantLoading ? '正在读取本机全局模型配置…' : assistantModelPrompt()
      );
    }
    syncAssistantActions();
    return;
  }
  assistantSignature = '';
  assistantRun = null;
  assistantQueuedMessages = [];
  assistantStoppingRunId = '';
  $('#assistant-messages').innerHTML =
    assistantLongProject && assistantProject === assistantLongProject
      ? longAssistantWelcome()
      : assistantVideoProject && assistantProject === assistantVideoProject
        ? '<div class="assistant-welcome"><img class="brand-character" src="assets/icon.png" alt="星蓝" width="64" height="64"><h3>一起完成这部视频</h3><p>当前对话已绑定正在编辑的视频项目。可以说明混剪要求、目标时长和希望保留的内容。</p></div>'
        : '<div class="assistant-welcome"><img class="brand-character" src="assets/icon.png" alt="星蓝" width="64" height="64"><h3>今天想做什么？</h3><p>可以从一个点子开始，也可以继续当前作品。</p><button data-assistant-suggestion="我想创作一篇短篇小说，先帮我梳理需要补充哪些要求。">从一篇短篇开始</button></div>';
  $('#assistant-events').innerHTML = '';
  renderAssistantRailRecord(null);
  $('#assistant-context').textContent = assistantProject
    ? `工作对象：${state.projects.find((p) => p.id === assistantProject)?.name || '已选作品'} · 任务始终绑定这部作品`
    : '新想法对话 · 不用预先新建作品，需要时由助手建立并开始创作。';
  renderAssistantStatus(
    assistantProviderError ||
      (assistantLoading ? '正在读取本机全局模型配置…' : assistantModelPrompt()),
    !!assistantProviderError
  );
  syncAssistantActions();
}
function longAssistantWelcome() {
  return '<div class="assistant-welcome"><img class="brand-character" src="assets/icon.png" alt="星蓝" width="64" height="64"><h3>一起推进这部作品</h3><p>可以先讨论设定、检查当前阶段，或发「开始立项」。</p><button data-assistant-suggestion="请查看这部作品当前进度和下一步。">查看进度</button></div>';
}
async function bindAssistantLongProject(id = assistantLongProject) {
  const identity = assistantAccount();
  const epoch = assistantAccountEpoch;
  await loadAssistantSessions();
  if (
    id !== assistantLongProject ||
    identity !== assistantAccount() ||
    epoch !== assistantAccountEpoch
  )
    return false;
  if (assistantProject !== id) {
    const previous = assistantSessions.find((item) => item.projectId === id);
    applyAssistantSession(previous, id);
    await refreshAssistant();
  }
  return id === assistantLongProject && assistantProject === id && identity === assistantAccount();
}
async function focusLongAssistant(prompt) {
  if (assistantLongProject && !(await bindAssistantLongProject())) return;
  focusAssistant(prompt);
}
async function bindAssistantVideoProject(id = assistantVideoProject) {
  const identity = assistantAccount(),
    epoch = assistantAccountEpoch;
  await loadAssistantSessions();
  if (
    id !== assistantVideoProject ||
    identity !== assistantAccount() ||
    epoch !== assistantAccountEpoch
  )
    return false;
  if (assistantProject !== id) {
    // Select this work's conversation without moving any already submitted run.
    const previous = assistantSessions.find((item) => item.projectId === id);
    applyAssistantSession(previous, id);
    await refreshAssistant();
  }
  return id === assistantVideoProject && assistantProject === id && identity === assistantAccount();
}
async function selectAssistantProject(id) {
  const selection = ++assistantProjectSelectionSerial;
  if (typeof assistantSessionsEnabled === 'function' && assistantSessionsEnabled()) {
    if (id === assistantProject) return;
    const account = assistantAccount(),
      accountEpoch = assistantAccountEpoch;
    $('#assistant-project').value = assistantProject;
    try {
      await loadAssistantSessions();
      if (
        account !== assistantAccount() ||
        accountEpoch !== assistantAccountEpoch ||
        selection !== assistantProjectSelectionSerial
      )
        return;
      const previous = assistantSessions.find((item) => (item.projectId || '') === id);
      applyAssistantSession(previous, id);
      await refreshAssistant();
    } catch (error) {
      assistantError(error);
    }
    return;
  }
  assistantScopeEpoch++;
  assistantProject = id;
  assistantSignature = '';
  assistantRun = null;
  assistantQueuedMessages = [];
  assistantStoppingRunId = '';
  assistantAttachments = [];
  renderAssistantAttachments();
  window.SJAssistantKnowledge?.projectChanged?.();
  assistantChatLoadedScope = '';
  $('#assistant-messages').innerHTML =
    '<p class="muted">正在读取' + (id ? '这部作品' : '新想法') + '的对话…</p>';
  $('#assistant-events').innerHTML = '';
  renderAssistantRailRecord(null);
  $('#assistant-context').textContent = id
    ? `工作对象：${state.projects.find((p) => p.id === id)?.name || '已选作品'} · 任务始终绑定这部作品`
    : '新想法对话 · 需要创作时由助手建立作品。';
  $('#assistant-status').textContent = '正在读取对话';
  $('#assistant-status').classList.remove('status-error');
  syncAssistantActions();
  refreshAssistant().catch(assistantError);
}
function syncAssistantChrome(workspaceRoute) {
  if (!document.querySelector('#assistant-rail')) return;
  ensureAssistantLayout();
  if (workspaceRoute) syncAssistantVideoLayout(workspaceRoute);
  syncAssistantVisibility();
  ensureProviderRefreshAction();
  const sel = document.querySelector('#assistant-project');
  const old = sel.value;
  sel.innerHTML =
    '<option value="">暂未绑定 · 由助手创建</option>' +
    state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  const owner = workspaceRoute === 'long-workbench' ? project?.id || '' : '';
  if (owner !== assistantLongProject) {
    assistantLongProject = owner;
    if (owner && assistantSessionsEnabled())
      void bindAssistantLongProject(owner).catch(assistantError);
    else if (!owner) window.SJLongformAssistant?.update(null);
  }
  const videoOwner =
    workspaceRoute === undefined
      ? assistantVideoProject
      : [
            'video-external',
            'video-plan',
            'video-batch',
            'video-edit',
            'video-canvas',
            'video-workspace'
          ].includes(workspaceRoute)
        ? project?.id || ''
        : '';
  if (videoOwner !== assistantVideoProject) {
    assistantVideoProject = videoOwner;
    if (videoOwner && assistantSessionsEnabled())
      void bindAssistantVideoProject(videoOwner).catch(assistantError);
  }
  if (assistantSessionsEnabled()) {
    if (assistantProject && !state.projects.some((p) => p.id === assistantProject))
      sel.innerHTML += `<option value="${esc(assistantProject)}">当前会话的作品</option>`;
    sel.value = assistantProject;
    if (!assistantProject) renderAssistantEmpty();
  } else {
    const candidate = project?.id || old || '';
    sel.value = state.projects.some((p) => p.id === candidate) ? candidate : '';
    if (sel.value !== assistantProject) selectAssistantProject(sel.value);
    else if (!assistantProject) renderAssistantEmpty();
  }
  $('#assistant-context').textContent = assistantProject
    ? `工作对象：${state.projects.find((p) => p.id === assistantProject)?.name || '已选作品'} · 任务始终绑定这部作品`
    : '新想法对话 · 不用预先新建作品，需要时由助手建立并开始创作。';
  if (!assistantLoaded && !assistantLoading) loadAssistantProviders().catch(assistantError);
  void window.SJAssistantPermissions?.load?.();
  if (assistantSessionsEnabled())
    void loadAssistantSessions()
      .then(() => refreshAssistant())
      .catch(assistantError);
  else if (!assistantProject && assistantChatLoadedScope !== 'workspace' && !assistantPollBusy)
    refreshAssistant().catch(assistantError);
  syncAssistantActions();
}
function assistantError(e) {
  if (e?.code === 'MEMBERSHIP_REQUIRED') void window.SJActivation?.show?.();
  assistantNotice = {
    scope: assistantScope(),
    account: assistantAccount(),
    message: assistantPublicError(e)
  };
  renderAssistantStatus('');
}
function ensureProviderRefreshAction() {
  const parent = $('#assistant-provider')?.parentElement?.parentElement;
  if (!parent || document.querySelector('#assistant-providers-refresh')) return;
  const note = document.createElement('small');
  note.className = 'muted';
  note.textContent = '本机全局设置，所有作品共用；切换或删除作品不需重配。';
  const refresh = document.createElement('button');
  refresh.id = 'assistant-providers-refresh';
  refresh.type = 'button';
  refresh.className = 'small subtle';
  refresh.textContent = '刷新本机模型配置';
  parent.append(note, refresh);
}
function loadAssistantProviders() {
  const epoch = ++assistantProviderEpoch;
  const account = assistantAccount();
  assistantLoading = true;
  const pending = (async () => {
    try {
      const r = await api('assistant.providers.list');
      if (epoch !== assistantProviderEpoch || account !== assistantAccount()) return null;
      if (!Array.isArray(r?.providers))
        throw Error('本机模型配置返回不完整，请刷新重试；现有配置未清空。');
      assistantProviders = r.providers;
      const memberConfig = JSON.stringify([r.providers.map(p => [p.id, assistantModelLabel(p)]), r.teamModels, r.teamDefaults]);
      if (memberConfig !== assistantProviderSnapshot?.memberConfig) window.SJAssistantKnowledge?.modelsChanged?.();
      r.memberConfig = memberConfig;
      if (r.teamModels) window.SJTeam?.setModelSettings({ ...r.teamDefaults, ...r.teamModels });
      assistantManaged = assistantIsManaged(r.managedAssistant)
        ? {
            ...r.managedAssistant,
            id: HOSTED_ASSISTANT_ID,
            managed: true,
            name: 'REIGNIX 内置助手',
            model: '内置助手'
          }
        : null;
      assistantAccounts = Array.isArray(r.accounts)
        ? r.accounts
        : r.providers.map((p) => ({
            id: p.id,
            name: p.accountName || p.name,
            primary: p,
            profiles: [p],
            profileIds: [p.id],
            models: [{ id: p.model, name: p.model }]
          }));
      assistantLoaded = true;
      assistantProviderError = '';
      const sameOwner = assistantProviderSnapshot?.account === account;
      const roleChanged = assistantRoleRevision(r) !== assistantRoleRevision(assistantProviderSnapshot);
      const previousPreferred = assistantProviderChoiceId(assistantProviderSnapshot?.preferredAssistantId);
      r.account = account;
      assistantProviderSnapshot = r;
      assistantProviderRoles = r.roles && typeof r.roles === 'object' ? r.roles : {};
      assistantMaxProviders =
        Number.isSafeInteger(r.maxProviders) && r.maxProviders > 0 ? r.maxProviders : 8;
      assistantCanAddProvider =
        r.canAddProvider !== false && assistantAccounts.length < assistantMaxProviders;
      const sel = $('#assistant-provider'),
        old = assistantProviderChoiceId(sel.value),
        choices = assistantChoices();
      sel.innerHTML = choices.length
        ? choices
            .map(
              (p) =>
                `<option value="${esc(p.id)}" data-model-name="${esc(p.modelDisplayLabel || p.model || '')}"${p.creditModel ? ' data-credit-model="true"' : ''}>${esc(assistantModelLabel(p))}</option>`
            )
            .join('')
        : '<option value="">先配置模型 API</option>';
      const preferred = assistantProviderChoiceId(
        r.preferredAssistantId || assistantProviderRoles.assistant || r.defaultProviderId
      );
      const overrideId = assistantTeamModelOverrideId();
      if (overrideId && !choices.some((p) => p.id === overrideId))
        setAssistantTeamModelOverride('');
      const followDefault = !sameOwner || roleChanged || old === previousPreferred;
      const candidates = [overrideId, ...(followDefault ? [preferred, old] : [old, preferred])];
      sel.value =
        candidates.find((id) => choices.some((p) => p.id === id)) ||
        choices[0]?.id ||
        '';
      if (!assistantProject) renderAssistantEmpty();
      else if (!assistantRun) {
        $('#assistant-status').textContent = assistantModelPrompt();
        $('#assistant-status').classList.remove('status-error');
      }
      syncAssistantActions();
      if (typeof syncHomeAssistantModel === 'function') syncHomeAssistantModel();
      return r;
    } catch (e) {
      if (epoch !== assistantProviderEpoch || account !== assistantAccount()) return null;
      assistantProviderError = '本机模型配置未能加载：' + assistantPublicError(e);
      if (!assistantLoaded) {
        $('#assistant-provider').innerHTML = '<option value="">模型配置未能加载，请刷新</option>';
        $('#assistant-provider').value = '';
        if (typeof syncHomeAssistantModel === 'function') syncHomeAssistantModel();
      }
      assistantError(new Error(assistantProviderError));
      throw e;
    } finally {
      if (epoch === assistantProviderEpoch) {
        assistantLoading = false;
        if (!assistantProject) renderAssistantEmpty();
      }
    }
  })();
  assistantProviderPromise = pending;
  return pending;
}
async function latestAssistantProviderSnapshot() {
  while (assistantLoading && assistantProviderPromise) await assistantProviderPromise;
  if (assistantProviderError) throw Error(assistantProviderError);
  if (!assistantProviderSnapshot) throw Error('尚未取得本机模型配置，请重新加载。');
  return assistantProviderSnapshot;
}
async function refreshGlobalProviderSettings() {
  const text = $('#provider-settings'),
    image = document.getElementById('image-provider-settings'),
    video = document.getElementById('video-provider-settings'),
    media = document.getElementById('media-provider-settings'),
    work = [text ? renderProviderSettings() : loadAssistantProviders().catch(assistantError)];
  if (image && typeof window.SJMediaUI?.renderSettings === 'function')
    work.push(window.SJMediaUI.renderSettings(image, 'image'));
  if (video && typeof window.SJMediaUI?.renderSettings === 'function')
    work.push(window.SJMediaUI.renderSettings(video, 'video'));
  if (media && typeof window.SJMediaUI?.renderSettings === 'function')
    work.push(window.SJMediaUI.renderSettings(media));
  await Promise.all(work);
}
function assistantIsExpanded() {
  return window.matchMedia?.('(max-width:1250px)')?.matches
    ? document.body.classList.contains('assistant-mobile-open')
    : !document.body.classList.contains('assistant-collapsed');
}
let assistantLayoutBeforeVideo = null;
function syncAssistantVideoLayout(workspaceRoute) {
  const compact = workspaceRoute === 'video-canvas' || workspaceRoute === 'video-edit';
  const classes = document.body.classList;
  if (compact && !assistantLayoutBeforeVideo) {
    assistantLayoutBeforeVideo = {
      collapsed: classes.contains('assistant-collapsed'),
      mobileOpen: classes.contains('assistant-mobile-open')
    };
    setAssistantExpanded(false);
  } else if (!compact && assistantLayoutBeforeVideo) {
    classes.toggle('assistant-collapsed', assistantLayoutBeforeVideo.collapsed);
    classes.toggle('assistant-mobile-open', assistantLayoutBeforeVideo.mobileOpen);
    assistantLayoutBeforeVideo = null;
  }
}
function syncAssistantVisibility() {
  const open = assistantIsExpanded();
  for (const id of ['#assistant-toggle', '#assistant-restore']) {
    $(id)?.setAttribute('aria-expanded', String(open));
  }
  $('#assistant-toggle')?.setAttribute('title', open ? '收起创作助手' : '展开创作助手');
}
function setAssistantExpanded(open) {
  if (document.body.classList.contains('moli-harness-detached-window')) open = true;
  document.body.classList.toggle('assistant-collapsed', !open);
  document.body.classList.toggle('assistant-mobile-open', open);
  syncAssistantVisibility();
  window.dispatchEvent(
    new CustomEvent('sj-assistant-visibility', { detail: { expanded: !!open } })
  );
}
function focusAssistant(prompt) {
  if (window.MoliHarness?.isDetachedOpen?.()) {
    window.MoliHarness.focusDetached(prompt);
    return;
  }
  setAssistantExpanded(true);
  void window.SJAssistantKnowledge?.open?.('chat');
  const input = $('#assistant-input');
  if (prompt && !input.value.trim()) {
    input.value = prompt;
    saveAssistantDraft();
  } else if (prompt && input.value !== prompt) {
    toast('输入框里还有未发送的内容。处理当前草稿后，再带入新的建议。');
  }
  input.focus();
}
window.addEventListener?.('resize', syncAssistantVisibility);
window.addEventListener?.('sj-access-changed', () => {
  if (!assistantRun && $('#assistant-status'))
    $('#assistant-status').textContent = assistantModelPrompt();
  const identity = assistantAccount();
  if (identity === assistantAccountIdentity) return;
  assistantAccountIdentity = identity;
  assistantAccountEpoch++;
  assistantScopeEpoch++;
  assistantSessionSerial++;
  assistantSessionId = '';
  assistantNotice = null;
  assistantMessageCount = 0;
  assistantSessions = [];
  assistantSessionsLoaded = false;
  assistantSessionsPromise = null;
  assistantSessionBusy = false;
  assistantDrafts.clear();
  assistantSessionDialog?.close();
  if ($('#assistant-session-name')) {
    $('#modal')?.close?.();
    $('#modal-form').innerHTML = '';
  }
  assistantTaskProgress = [];
  assistantQueuedMessages = [];
  assistantStoppingRunId = '';
  assistantLongProject = '';
  assistantVideoProject = '';
  window.SJLongformAssistant?.update(null);
  assistantArtifactDialog?.close?.();
  assistantArtifactDialog?.remove?.();
  assistantArtifactDialog = null;
  assistantRun = null;
  assistantSignature = '';
  assistantChatLoadedScope = '';
  assistantAttachments = [];
  assistantSubmitting = false;
  assistantPollBusy = false;
  assistantCreatedNotices.clear();
  assistantNavigationContexts.clear();
  assistantMarketOrigins.clear();
  rankingEvidenceSeen = '';
  assistantHandledUiActions.clear();
  assistantVideoResultsSeen.clear();
  const plan = $('#assistant-plan');
  if (plan) {
    plan.hidden = true;
    plan.replaceChildren();
  }
  const input = $('#assistant-input');
  if (input) input.value = '';
  renderAssistantAttachments();
  const messages = $('#assistant-messages'),
    events = $('#assistant-events');
  if (messages) messages.innerHTML = '';
  if (events) events.innerHTML = '';
  renderAssistantRailRecord(null);
  assistantOpenDisclosures.clear();
  window.SJAssistantMarket?.render(null, {
    anchors: [$('#home-assistant-run-controls'), events]
  });
  if (assistantSessionsEnabled()) {
    assistantProject = '';
    $('#assistant-project').value = '';
    renderAssistantSessions();
    void loadAssistantSessions()
      .then(() => refreshAssistant())
      .catch(assistantError);
  } else if ($('#assistant-project')) selectAssistantProject($('#assistant-project').value || '');
});
async function sendAssistant(expected) {
  const account = assistantAccount(),
    epoch = assistantAccountEpoch;
  if (
    assistantSendPreparing &&
    assistantSendPreparing.account === account &&
    assistantSendPreparing.epoch === epoch
  )
    return;
  const preparing = { account, epoch };
  assistantSendPreparing = preparing;
  try {
    return await sendAssistantOnce(expected);
  } finally {
    if (assistantSendPreparing === preparing) assistantSendPreparing = false;
    syncAssistantActions();
  }
}
async function sendAssistantOnce({
  expectedProviderId,
  expectedMessage,
  expectedHomeDraft,
  expectedSessionId = assistantSessionId || undefined,
  homeTeam = false
} = {}) {
  const team = window.SJTeam;
  const inputText = () =>
    homeTeam ? $('#home-creation-prompt')?.value || '' : $('#assistant-input').value;
  const submittedText = () =>
    inputText().trim() ||
    ((homeTeam ? team?.homeDraft().files.length : team?.room() && team.draft().files.length)
      ? '请收下这份参考资料。'
      : '');
  const matchesExpected = () =>
    (expectedProviderId === undefined || $('#assistant-provider').value === expectedProviderId) &&
    (expectedMessage === undefined || submittedText() === expectedMessage) &&
    (expectedHomeDraft === undefined || inputText() === expectedHomeDraft) &&
    (expectedSessionId === undefined || assistantSessionId === expectedSessionId) &&
    (!homeTeam || window.SJTeam?.homeIsCurrent());
  if (!matchesExpected()) return false;
  if (assistantSubmitting || assistantSessionBusy) return;
  if (!submittedText())
    throw Error(
      assistantAttachments.length
        ? '请写一句希望怎样处理附件，再发送。'
        : '请先输入想说的话或创作要求。'
    );
  assistantNotice = null;
  if (assistantLongProject && assistantProject !== assistantLongProject)
    throw Error('请先切到当前长篇的会话，再发送指令。');
  if (assistantVideoProject && assistantProject !== assistantVideoProject)
    throw Error('请先切到当前视频项目的会话，再发送剪辑要求。');
  const initialAccount = assistantAccount(),
    initialEpoch = assistantAccountEpoch,
    initialLongProject = assistantLongProject,
    initialVideoProject = assistantVideoProject;
  if (assistantSessionsEnabled()) await ensureAssistantSession();
  if (
    initialAccount !== assistantAccount() ||
    initialEpoch !== assistantAccountEpoch ||
    initialLongProject !== assistantLongProject ||
    initialVideoProject !== assistantVideoProject ||
    !matchesExpected()
  )
    return false;
  const text = submittedText(),
    projectId = $('#assistant-project').value,
    providerId = $('#assistant-provider').value,
    key = assistantScope(),
    binding = assistantBinding();
  if (!text) return;
  if (!providerId && !initialLongProject) throw Error('请先在设置中添加模型 API。');
  const epoch = assistantScopeEpoch,
    identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch,
    sharedLegacyDraft = homeTeam && team?.isPlainHome(),
    attachmentIds = !homeTeam || sharedLegacyDraft ? assistantAttachments.map((a) => a.id) : [],
    overrideId = assistantTeamModelOverrideId();
  const teamRoom = team?.room();
  const teamOwner = (homeTeam || teamRoom) && team?.scope();
  const teamFiles = teamOwner ? [...team.draft().files] : [];
  const fileReceipt = teamFiles.length && text === '请收下这份参考资料。';
  const address = team?.addressedSpeaker(text);
  const chosenSpeaker = team?.chosenSpeaker(homeTeam);
  const teamSpeaker = address || chosenSpeaker || (teamOwner ? 'fish' : '');
  const roundMembers = () =>
    homeTeam || address || chosenSpeaker ? [] : team?.roundMembers() || [];
  const teamRoundMembers = roundMembers();
  const selectedMode = () =>
    team && assistantSessionId ? team.draft().mode : window.SJAssistantExecutionMode || 'auto';
  const executionMode = selectedMode();
  const sameSubmission = () =>
    identity === assistantAccount() &&
    accountEpoch === assistantAccountEpoch &&
    initialLongProject === assistantLongProject &&
    initialVideoProject === assistantVideoProject &&
    assistantScope() === key &&
    assistantScopeEpoch === epoch &&
    $('#assistant-provider').value === providerId &&
    assistantTeamModelOverrideId() === overrideId &&
    roundMembers().join(',') === teamRoundMembers.join(',') &&
    selectedMode() === executionMode &&
    team?.chosenSpeaker(homeTeam) === chosenSpeaker &&
    submittedText() === text &&
    matchesExpected();
  const resolvesTeamModel = Boolean(teamOwner || address || teamSpeaker);
  const teamModelOverride = Boolean(resolvesTeamModel && overrideId && overrideId === providerId);
  let effectiveProviderId = providerId;
  if (resolvesTeamModel && !teamModelOverride) {
    const { models, defaults } = await api('assistant.team.models.get');
    if (!sameSubmission()) return false;
    window.SJTeam.setModelSettings({ ...defaults, ...models });
    effectiveProviderId = team.modelForMessage(text, homeTeam) || providerId;
  }
  if (teamFiles.length && attachmentIds.length) throw Error('请在本轮选择一组附件。');
  if (teamRoundMembers.length && assistantIsManaged({ id: effectiveProviderId }))
    throw Error('团队协作需要自配文字模型。请先在创作模型里选择，再发送。');
  if (!fileReceipt && assistantIsManaged({ id: effectiveProviderId }) && teamFiles.length)
    throw Error('已保留文件。请在创作模型选择可以读取文件的自配模型，再发送。');
  let turnRoute = homeTeam ? 'home' : typeof route !== 'undefined' ? route : '';
  const rankingTask = !teamRoundMembers.length && executionMode !== 'text' &&
    ['fish','research'].includes(teamSpeaker || 'fish') && !teamFiles.length && !attachmentIds.length &&
    window.SJAssistantTaskIntent?.rankingRequest(text, { uiRoute:turnRoute });
  if (rankingTask && document.body.classList.contains('moli-harness-detached-window')) {
    const mainState = await api('app.state');
    if (!sameSubmission()) return false;
    turnRoute = mainState?.view?.route || turnRoute;
  }
  if (!fileReceipt && !rankingTask && assistantIsManaged({ id: effectiveProviderId }) && !initialLongProject) {
    if (attachmentIds.length) throw Error('内置助手用于文字对话。发送附件请手动选择自配模型。');
    let quota;
    try {
      quota = await api('assistant.hosted.quota');
    } catch (error) {
      if (!sameSubmission()) return false;
      throw error;
    }
    if (!sameSubmission()) return false;
    if (quota?.available !== true || !Number.isSafeInteger(quota.remaining) || quota.remaining <= 0)
      throw Error(
        quota?.notice ||
          (quota?.remaining === 0
            ? '今日免费对话额度已用完。'
            : '内置助手暂不可用，可在设置中刷新额度。')
      );
  }
  const marketOrigin =
    typeof route !== 'undefined' &&
    route === 'home' &&
    typeof window.captureAssistantNavigationContext === 'function'
      ? window.captureAssistantNavigationContext()
      : null;
  const navigationContext =
    !assistantSessionId &&
    key === 'workspace' &&
    typeof window.captureAssistantNavigationContext === 'function'
      ? { ...window.captureAssistantNavigationContext() }
      : null;
  assistantSubmitting = true;
  syncAssistantActions();
  try {
    await flushPending();
    if (!sameSubmission()) return false;
    const stored = (key) => {
      try {
        return (window.SJLocalStorage || localStorage).getItem(key) || '';
      } catch {
        return '';
      }
    };
    if (teamFiles.length) {
      await window.teamMaterials.prepare(teamOwner, teamFiles, { projectId });
      if (!sameSubmission()) return false;
    }
    const r = await api('assistant.chat.start', {
      ...binding,
      enqueueIfBusy: true,
      providerId,
      message: text,
      executionMode: teamRoundMembers.length ? 'text' : executionMode,
      ...(teamRoundMembers.length ? { teamRound: teamRoundMembers } : {}),
      ...(homeTeam ? { homeTeam: true } : {}),
      ...(teamSpeaker ? { teamSpeaker } : {}),
      ...(resolvesTeamModel ? { expectedTeamProviderId: effectiveProviderId } : {}),
      ...(teamModelOverride ? { teamModelOverride } : {}),
      ...(teamFiles.length ? { teamFiles, teamMaterialSession: teamOwner.sessionId } : {}),
      reasoningLevel: reasoningLevel(),
      uiRoute: turnRoute,
      topicMode: stored('reignix.topic.mode') === 'long' ? 'long' : 'short',
      preferredBoard: stored('reignix.ranking.novel'),
      preferredMediaBoard: stored('reignix.ranking.media'),
      ...(attachmentIds.length ? { attachmentIds } : {})
    });
    if (identity !== assistantAccount() || accountEpoch !== assistantAccountEpoch) return;
    if (navigationContext && r.id) assistantNavigationContexts.set(r.id, navigationContext);
    if (marketOrigin && r.id && assistantScopeEpoch === epoch && assistantScope() === key) {
      assistantMarketOrigins.set(r.id, { context: marketOrigin, epoch, key });
      if (assistantMarketOrigins.size > 32)
        assistantMarketOrigins.delete(assistantMarketOrigins.keys().next().value);
    }
    if (assistantScope() === key && assistantScopeEpoch === epoch) {
      if (teamOwner) window.SJTeam.clearSent(teamOwner, teamFiles);
      team?.acceptedSpeaker(homeTeam);
      const submitted = new Set(attachmentIds);
      assistantAttachments = assistantAttachments.filter((a) => !submitted.has(a.id));
      renderAssistantAttachments();
      if ((!homeTeam || sharedLegacyDraft) && $('#assistant-input').value.trim() === text)
        $('#assistant-input').value = '';
      saveAssistantDraft();
      if (r.status === 'waiting') {
        assistantQueuedMessages = [
          ...assistantQueuedMessages.filter((item) => item.id !== r.id),
          r
        ];
      } else {
        assistantRun = r;
      }
      assistantSignature = '';
      renderAssistantStatus(r.status === 'waiting' ? '消息已加入队列' : '正在启动');
      renderAssistantRunControls();
      await refreshAssistant().catch(assistantError);
    }
    return true;
  } catch (e) {
    if (identity !== assistantAccount() || accountEpoch !== assistantAccountEpoch) return;
    if (assistantScope() !== key || assistantScopeEpoch !== epoch) {
      toast('原对话发送未完成：' + assistantPublicError(e), true);
      return;
    }
    throw e;
  } finally {
    if (identity === assistantAccount() && accountEpoch === assistantAccountEpoch) {
      assistantSubmitting = false;
      syncAssistantActions();
    }
  }
}
function renderAssistantWritingHandoff(run) {
  const handoff = run?.writingHandoff;
  const workspace =
    handoff?.projectId === null &&
    ['short', 'long'].includes(handoff.kind) &&
    handoff.mode === 'new';
  if (
    !handoff ||
    handoff.schema !== 'shengjiang.writing-handoff.v1' ||
    (workspace ? !!assistantProject : handoff.projectId !== assistantProject) ||
    !['short', 'long', 'article'].includes(handoff.kind)
  )
    return;
  const card = document.createElement('section');
  card.className = 'panel';
  card.style.padding = '12px';
  card.style.margin = '0 0 12px';
  card.dataset.assistantWritingHandoff = handoff.id;
  const title = document.createElement('strong'),
    note = document.createElement('p'),
    action = document.createElement('button');
  title.textContent = handoff.mode === 'existing' ? '创作任务已找到' : '创作要求已准备';
  note.className = 'muted';
  note.style.margin = '7px 0 10px';
  note.hidden = handoff.shortPlan === true;
  note.textContent =
    handoff.mode === 'existing'
      ? '打开后仅带入你本轮的原始意见，核对范围后由你提交；不会自动返修、确认或采用。'
      : handoff.kind === 'short'
        ? '打开短篇对标创作台，核对参考文、补充要求和编辑，再点开始准备。'
        : handoff.kind === 'long'
          ? '打开新建长篇页核对本轮要求，填写书名和写作设置后，点击「保存长篇项目」建书。'
          : '带入本轮要求并核对文章任务。';
  action.type = 'button';
  action.className = 'primary';
  action.textContent =
    handoff.mode === 'existing'
      ? '打开当前创作任务'
      : handoff.shortPlan
        ? '带入短篇创作台'
        : '带入创作要求';
  action.onclick = async () => {
    if (action.disabled) return;
    action.disabled = true;
    try {
      if (
        workspace
          ? !!assistantProject
          : assistantProject !== handoff.projectId || project?.id !== handoff.projectId
      )
        throw Error('会话已经切换，请重新读取创作入口。');
      if (typeof openAssistantWritingHandoff !== 'function')
        throw Error('创作交接入口尚未连接，请重新打开软件。');
      await openAssistantWritingHandoff(handoff);
    } catch (e) {
      assistantError(e);
    } finally {
      action.disabled = false;
    }
  };
  card.append(title, note, action);
  $('#assistant-events').prepend(card);
}
function renderAssistantWritingFeedback(run) {
  const feedback = run?.writingFeedback;
  if (
    !feedback ||
    feedback.schema !== 'shengjiang.writing-feedback.v1' ||
    feedback.projectId !== assistantProject
  )
    return;
  const card = document.createElement('section');
  card.className = 'panel';
  card.style.padding = '12px';
  card.style.margin = '0 0 12px';
  card.dataset.assistantWritingFeedback = feedback.id;
  const title = document.createElement('strong'),
    note = document.createElement('p');
  title.textContent =
    feedback.status === 'accepted'
      ? feedback.action === 'retry'
        ? '已请求恢复当前步骤'
        : '写作意见已提交'
      : '写作反馈尚未提交成功';
  note.className = 'muted';
  note.style.margin = '7px 0 10px';
  note.textContent =
    feedback.status === 'accepted'
      ? '创作流程正在按本轮意见处理。此回执仅代表已提交；实际改稿、审读结果和需你确认的地方请查看任务。'
      : feedback.error?.message || '请查看本次执行记录中的具体停点。';
  card.append(title, note);
  if (feedback.status === 'accepted') {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'primary';
    action.textContent = '查看当前创作任务';
    action.onclick = async () => {
      if (action.disabled) return;
      action.disabled = true;
      try {
        if (typeof openAssistantWritingFeedback !== 'function')
          throw Error('反馈任务入口尚未加载，请重新打开软件。');
        await openAssistantWritingFeedback(feedback);
      } catch (e) {
        assistantError(e);
      } finally {
        action.disabled = false;
      }
    };
    card.append(action);
  }
  $('#assistant-events').prepend(card);
}
function renderAssistantCreatedWork(run) {
  if (!run?.createdProjectId) return;
  const card = document.createElement('section');
  card.className = 'panel';
  card.style.padding = '12px';
  card.dataset.assistantCreatedProject = run.createdProjectId;
  const title = document.createElement('strong'),
    note = document.createElement('p');
  title.textContent = run.writingRunId ? '作品已建立，创作流程已启动' : '作品已建立';
  note.className = 'muted';
  note.textContent = run.writingRunId
    ? '内置流程会按已说明的要求继续写作和检查，当前进度与需要你处理的地方会保存在作品中。'
    : '可以继续补充要求，助手会在资料足够时启动相应流程。';
  card.append(title, note);
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'primary';
  action.textContent = run.writingRunId ? '查看创作进度' : '查看作品';
  action.onclick = async () => {
    if (action.disabled) return;
    action.disabled = true;
    try {
      if (typeof openAssistantCreatedWork !== 'function')
        throw Error('作品入口尚未连接，请从“我的作品”打开已建立的作品。');
      await openAssistantCreatedWork({
        projectId: run.createdProjectId,
        writingRunId: run.writingRunId || null
      });
    } catch (e) {
      assistantError(e);
    } finally {
      action.disabled = false;
    }
  };
  card.append(action);
  $('#assistant-events').prepend(card);
}

function renderAssistantTasks(tasks) {
  for (const task of tasks) {
    const card = document.createElement('details');
    card.className = 'assistant-task-card';
    card.dataset.assistantTask = task.writingRunId;
    card.dataset.assistantDisclosure = `task:${task.writingRunId}`;
    const title = (task.title ? task.title + ' · ' : '') + (task.label || '创作进度');
    card.innerHTML = assistantDisclosureSummary(title, '任务');
    const content = document.createElement('div'),
      message = document.createElement('p');
    card.append(content);
    message.textContent = task.message || task.step?.title || '正在读取任务状态';
    content.append(message);
    if (task.failure?.message) {
      const failure = document.createElement('p');
      failure.className = 'assistant-task-failure';
      failure.textContent = assistantPublicError(task.failure);
      content.append(failure);
    }
    const artifacts = Array.isArray(task.artifacts) ? task.artifacts : [];
    const selected = task.awaitingApproval
      ? artifacts.find((a) => a.id === task.awaitingApproval.artifactId)
      : artifacts[0];
    const read = (artifact, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'small';
      b.textContent = label;
      b.dataset.accessView = '';
      b.onclick = async () => {
        b.disabled = true;
        try {
          await openAssistantTaskArtifact(task, artifact);
        } catch (e) {
          assistantError(e);
        } finally {
          b.disabled = false;
        }
      };
      return b;
    };
    if (selected)
      content.append(read(selected, task.awaitingApproval ? '阅读待确认稿件' : '阅读最新成果'));
    else if (task.awaitingApproval?.artifactId)
      content.append(
        read(
          {
            id: task.awaitingApproval.artifactId,
            sha256: task.awaitingApproval.sha256,
            title: task.awaitingApproval.title
          },
          '阅读待确认稿件'
        )
      );
    if (artifacts.length > 1) {
      const more = document.createElement('details'),
        summary = document.createElement('summary');
      more.dataset.assistantDisclosure = `materials:${task.writingRunId}`;
      summary.textContent = '本轮材料';
      more.append(summary);
      for (const artifact of artifacts)
        more.append(read(artifact, artifact.title || artifact.stepId || '阅读材料'));
      content.append(more);
    }
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'small subtle';
    open.textContent = '查看完整任务';
    open.dataset.accessView = '';
    open.onclick = () =>
      openAssistantCreatedWork({
        projectId: task.projectId,
        writingRunId: task.writingRunId
      }).catch(assistantError);
    content.append(open);
    $('#assistant-events').append(card);
  }
}
async function openAssistantTaskArtifact(task, artifact, conversation) {
  const binding = conversation?.binding || assistantBinding(),
    key = assistantScope(),
    epoch = assistantScopeEpoch,
    identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch;
  const current = () =>
    identity === assistantAccount() &&
    accountEpoch === assistantAccountEpoch &&
    (conversation
      ? conversation.current()
      : key === assistantScope() && epoch === assistantScopeEpoch);
  const result = await api('assistant.tasks.artifact', {
    ...binding,
    projectId: task.projectId,
    writingRunId: task.writingRunId,
    artifactId: artifact.id
  });
  if (!current()) return;
  if (typeof result?.content !== 'string' || !result.sha256 || result.sha256 !== artifact.sha256)
    throw Error('稿件版本已变化，请刷新本轮任务后重新阅读。');
  assistantArtifactDialog?.close?.();
  assistantArtifactDialog?.remove?.();
  const dialog = document.createElement('dialog');
  assistantArtifactDialog = dialog;
  dialog.className = 'assistant-artifact-dialog';
  const heading = document.createElement('h2');
  heading.textContent = artifact.title || '创作成果';
  const text = document.createElement('pre');
  text.className = 'assistant-artifact-content';
  text.textContent = result.content;
  const actions = document.createElement('div');
  actions.className = 'actions';
  const close = document.createElement('button');
  close.type = 'button';
  close.dataset.accessView = '';
  close.textContent = '关闭';
  close.onclick = () => dialog.close();
  actions.append(close);
  const feedback = document.createElement('p');
  feedback.setAttribute('role', 'status');
  const approval = task.awaitingApproval;
  if (approval?.artifactId === artifact.id && approval.sha256 === result.sha256) {
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'primary';
    approve.textContent =
      approval.type === 'first_half' ? '确认这版前半，继续写作' : '确认这版，继续创作';
    approve.onclick = async () => {
      if (approve.disabled) return;
      approve.disabled = true;
      try {
        if (!current()) throw Error('会话或账号已切换，请在当前会话重新阅读。');
        const fresh = await api('assistant.chat.get', binding);
        if (!current()) return;
        const live = (fresh.taskProgress || []).find((t) => t.writingRunId === task.writingRunId),
          gate = live?.awaitingApproval;
        if (!gate || gate.artifactId !== artifact.id || gate.sha256 !== result.sha256)
          throw Error('待确认版本已变化，请关闭后阅读新的稿件。');
        const work = await api('project.get', { id: task.projectId });
        if (!current()) return;
        await api('writing.approve', {
          projectId: task.projectId,
          id: task.writingRunId,
          artifactId: artifact.id,
          sha256: result.sha256,
          expectedRevision: work.revision
        });
        if (!current()) return;
        dialog.close();
        assistantSignature = '';
        await refreshAssistant();
      } catch (e) {
        if (current()) feedback.textContent = assistantPublicError(e);
      } finally {
        if (current()) approve.disabled = false;
      }
    };
    actions.append(approve);
  }
  dialog.append(heading, text, feedback, actions);
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      if (assistantArtifactDialog === dialog) assistantArtifactDialog = null;
    },
    { once: true }
  );
  document.body.append(dialog);
  dialog.showModal();
}
function assistantStatusLabel(run) {
  const names = {
    queued: '正在启动',
    running: '正在运行',
    complete: '本轮对话结束',
    failed: '执行失败',
    cancelled: '已停止',
    interrupted: '已中断'
  };
  if (!run) return assistantModelPrompt();
  if (run.id === assistantStoppingRunId) return '正在停止 · 等待当前步骤收尾';
  if (run.status === 'failed' && run.marketFailure?.message)
    return (
      '推荐未完成 · ' +
      assistantPublicNotice(run.marketFailure.message, '情报已保留，可以查看本轮来源。')
    );
  let label = names[run.status] || run.status;
  const writing = assistantActiveWritingTask();
  if (!assistantHasActiveTurn() && writing)
    label = '创作正在进行 · ' + (writing.step?.title || '正在准备下一步');
  else if (run.status === 'complete' && assistantTaskProgress.some((t) => t.awaitingApproval))
    label = '稿件已准备好 · 等你阅读确认';
  const p = run.transportProgress;
  if (run.status === 'running' && p && !p.complete) {
    const seconds = Math.max(
      0,
      Math.floor((Date.now() - (Date.parse(p.startedAt) || Date.now())) / 1000)
    );
    label +=
      ' · ' +
      (p.outputCharacters > 0
        ? '模型正在输出，已接收 ' + p.outputCharacters + ' 字'
        : p.reasoningCharacters > 0 || p.bytesReceived > 0
          ? '连接有响应，模型处理中'
          : '等待服务响应') +
      ' · ' +
      Math.floor(seconds / 60) +
      '分' +
      (seconds % 60) +
      '秒';
  }
  if (run.status === 'running' && (!p || p.complete)) {
    const last = run.events?.at(-1);
    if (last) label += ' · ' + assistantEventPresentation(last).label;
    const started = Date.parse(run.startedAt);
    if (Number.isFinite(started)) {
      const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
      label += ` · ${Math.floor(seconds / 60)}分${seconds % 60}秒`;
    }
  }
  if (run.contextCompactions) label += ' · 已自动整理上下文 ' + run.contextCompactions + ' 次';
  if (
    run.uiRoute === 'home' &&
    run.teamRound?.length &&
    /^PROVIDER_HTTP_(401|403)$/.test(run.errorCode)
  )
    return label + ' · 团队文字模型未通过鉴权，请检查本轮所选模型及成员连接后重试。';
  if (run.error)
    label +=
      ' · ' +
      assistantPublicError(
        typeof run.error === 'string' ? { message: run.error, code: run.errorCode } : run.error
      );
  return label;
}
const planStatusLabels = {
  pending: '等待',
  running: '进行中',
  done: '完成',
  failed: '未完成'
};
function renderAssistantPlan(run) {
  const box = $('#assistant-plan');
  if (!box) return;
  const plan = Array.isArray(run?.agentPlan) ? run.agentPlan : [];
  if (!plan.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const done = plan.filter((step) => step.status === 'done').length;
  box.hidden = false;
  box.innerHTML = `<div class="assistant-plan-head"><strong>任务进度</strong><small>${done}/${plan.length} 步完成</small></div><ol>${plan
    .map(
      (step) =>
        `<li data-plan-status="${esc(step.status || 'pending')}"><span class="assistant-plan-dot" aria-hidden="true"></span><span><strong>${esc(step.title || '')}</strong>${
          step.detail ? `<small>${esc(step.detail)}</small>` : ''
        }</span><em>${esc(planStatusLabels[step.status] || '等待')}</em></li>`
    )
    .join('')}</ol>`;
}
const assistantMarketOrigins = new Map();
let rankingEvidenceSeen = '';
function showAssistantMarketReview(run, expected) {
  const key = assistantScope(),
    epoch = assistantScopeEpoch,
    account = assistantAccount();
  return window.openAssistantMarketReview?.(
    run.marketReview,
    () =>
      assistantScope() === key && assistantScopeEpoch === epoch && assistantAccount() === account,
    expected
  );
}
function applyAssistantMarketResults(run) {
  if (!run?.id) return;
  if (run.completionReason === 'rankings_checked' && rankingEvidenceSeen !== run.id) {
    rankingEvidenceSeen = run.id;
    const detail = { kind:run.rankingRequest.kind, runId:run.id, accountId:assistantAccount() };
    window.dispatchEvent(new CustomEvent('sj-assistant-rankings-updated', { detail }));
    if (typeof BroadcastChannel === 'function') {
      const channel = new BroadcastChannel('sj-assistant-rankings-updated');
      channel.postMessage(detail);
      channel.close();
    }
  }
  const boardProgress = run.events?.findLast(
    (event) =>
      event.type === 'market_activity' &&
      ['novel', 'media'].includes(event.stage) &&
      event.completed > 0
  );
  const rankingKey = run.marketEvidence
    ? `${run.id}:complete`
    : boardProgress
      ? `${run.id}:${boardProgress.stage}:${boardProgress.completed}`
      : '';
  if (rankingKey && rankingEvidenceSeen !== rankingKey) {
    rankingEvidenceSeen = rankingKey;
    window.dispatchEvent(new Event('sj-assistant-rankings-updated'));
  }
  if (!['complete', 'failed', 'cancelled', 'interrupted'].includes(run.status)) return;
  const origin = assistantMarketOrigins.get(run.id);
  assistantMarketOrigins.delete(run.id);
  if (
    origin &&
    run.status === 'complete' &&
    run.marketReview &&
    origin.key === assistantScope() &&
    origin.epoch === assistantScopeEpoch
  ) {
    Promise.resolve(showAssistantMarketReview(run, origin.context)).catch(assistantError);
  }
}
function applyAssistantUiActions(run) {
  if (!run?.id || typeof window.SJAgentNavigate !== 'function') return;
  const events = Array.isArray(run.events) ? run.events : [];
  for (const [index, event] of events.entries()) {
    if (event?.type !== 'ui_action' || event.action !== 'navigate' || !event.route) continue;
    const key = `${run.id}:${index}`;
    if (assistantHandledUiActions.has(key)) continue;
    assistantHandledUiActions.add(key);
    try {
      if (sessionStorage.getItem('reignix.ui-action.' + key)) continue;
      sessionStorage.setItem('reignix.ui-action.' + key, '1');
    } catch {}
    if (event.at && Date.now() - Date.parse(event.at) > 10 * 60 * 1000) continue;
    Promise.resolve(window.SJAgentNavigate(event.route)).catch(() => {
      if (typeof toast === 'function')
        toast('助手完成了这一步，但当前页面有未保存内容，暂时没有切换。');
    });
  }
}
function renderAssistantVideoResult(run) {
  const result = run?.videoResultAction;
  $('#assistant-video-result')?.remove?.();
  if (!result?.resultId || !result.assetId || result.projectId !== assistantProject) return;
  const card = document.createElement('section');
  card.id = 'assistant-video-result';
  card.className = 'panel assistant-video-result';
  const preview =
    typeof assetUrl === 'function'
      ? `<details><summary>查看成片</summary><video controls preload="metadata" style="width:100%;max-height:280px" src="${esc(assetUrl(result.assetId, result.projectId))}"></video></details>`
      : '';
  card.innerHTML = `<h3>混剪成片已完成</h3><p>${esc(result.name || '智能混剪成片')}</p>${result.warning ? `<p class="muted">${esc(assistantPublicNotice(result.warning))}</p>` : ''}${preview}<button type="button" data-jianying-open data-jianying-project="${esc(result.projectId)}" data-jianying-result="${esc(result.resultId)}">剪映成稿 · 继续优化</button>`;
  $('#assistant-events')?.append(card);
  const key = `${assistantAccount()}:${run.id}:${result.resultId}`;
  if (!assistantVideoResultsSeen.has(key)) {
    assistantVideoResultsSeen.add(key);
    window.dispatchEvent(
      new CustomEvent('sj-assistant-video-result', {
        detail: {
          projectId: result.projectId,
          resultId: result.resultId,
          accountId: assistantAccount()
        }
      })
    );
  }
}
async function refreshAssistant() {
  if (assistantPollBusy) return;
  if (typeof boot === 'undefined' || !boot) return;
  if (assistantSessionsEnabled()) {
    await loadAssistantSessions();
    if (!assistantSessionId) {
      renderAssistantEmpty();
      return;
    }
    if (assistantPollBusy) return;
  }
  assistantPollBusy = true;
  const id = assistantProject,
    key = assistantScope(),
    epoch = assistantScopeEpoch,
    identity = assistantAccount(),
    accountEpoch = assistantAccountEpoch,
    pollSerial = ++assistantPollSerial;
  try {
    const chat = await api('assistant.chat.get', assistantBinding());
    if (
      assistantScope() !== key ||
      assistantScopeEpoch !== epoch ||
      identity !== assistantAccount() ||
      accountEpoch !== assistantAccountEpoch
    )
      return;
    if (chat.session && assistantSessionId === chat.session.id) {
      const index = assistantSessions.findIndex((s) => s.id === chat.session.id);
      if (index >= 0) assistantSessions[index] = chat.session;
      else assistantSessions.unshift(chat.session);
      if (assistantProject !== (chat.session.projectId || '')) {
        assistantProject = chat.session.projectId || '';
        if (assistantProject && !state.projects.some((p) => p.id === assistantProject))
          $('#assistant-project').innerHTML +=
            `<option value="${esc(assistantProject)}">${esc(chat.session.summary?.projectName || '当前会话的作品')}</option>`;
        $('#assistant-project').value = assistantProject;
        window.SJAssistantKnowledge?.projectChanged?.();
      }
      renderAssistantSessions();
    }
    assistantQueuedMessages = Array.isArray(chat.queue) ? chat.queue : [];
    assistantStoppingRunId = chat.stoppingRunId || '';
    const signature = JSON.stringify(chat);
    if (signature === assistantSignature) {
      window.SJTeam?.render();
      renderAssistantStatus(assistantStatusLabel(assistantRun), assistantRun?.status === 'failed');
      renderAssistantRunControls();
      return;
    }
    const transcript = $('#assistant-transcript') || $('#assistant-messages'),
      firstRead = assistantChatLoadedScope !== key,
      previousScroll = transcript.scrollTop,
      followLatest =
        firstRead || transcript.scrollHeight - transcript.clientHeight - previousScroll < 64;
    assistantSignature = signature;
    assistantChatLoadedScope = key;
    const runs = chat.runs || [],
      run = runs.findLast
        ? runs.findLast(
            (r) => r.id === assistantStoppingRunId || ['queued', 'running'].includes(r.status)
          ) || runs.at(-1)
        : runs.at(-1);
    assistantRun = run;
    renderAssistantPlan(run);
    window.SJAssistantKnowledge?.updateTrace?.(runs);
    applyAssistantUiActions(run);
    applyAssistantMarketResults(run);
    assistantTaskProgress = Array.isArray(chat.taskProgress) ? chat.taskProgress : [];
    const messages = chat.messages || [],
      messageBox = $('#assistant-messages'),
      messageSignature = JSON.stringify([key, messages.map((m) => [m.id, m.role, m.content])]);
    if (window.SJTeam) window.SJTeam.currentMessages(messages);
    assistantMessageCount = messages.length;
    if (
      messageBox._sjMessageSignature !== messageSignature ||
      !messageBox.childElementCount ||
      (messages.length &&
        (messageBox.childElementCount !== messages.length ||
          !messageBox.firstElementChild?.dataset.messageKey))
    ) {
      if (messages.length) {
        const previous = new Map(
          [...messageBox.children]
            .filter((n) => n.dataset.messageKey)
            .map((n) => [n.dataset.messageKey, n])
        );
        for (const [index, m] of messages.entries()) {
          const nodeKey = key + ':' + (m.id || index),
            role = m.role === 'user' ? 'user' : 'assistant';
          let node = previous.get(nodeKey);
          if (!node) {
            node = document.createElement('article');
            node.dataset.messageKey = nodeKey;
            node.append(document.createElement('small'), document.createElement('div'));
          }
          const className = 'assistant-message ' + (role === 'user' ? 'from-user' : 'from-agent');
          if (node.className !== className) node.className = className;
          const label = role === 'user' ? '你' : window.SJTeam?.names[m.teamSpeaker] || '创作助手';
          if (node.firstElementChild.textContent !== label)
            node.firstElementChild.textContent = label;
          const content = String(m.content ?? '');
          const body = node.children[1];
          if (body.textContent !== content) body.textContent = content;
          if (m.teamFiles?.length && window.SJTeam && !node.querySelector('.team-message-files')) {
            const list = document.createElement('div');
            list.className = 'team-message-files';
            list.innerHTML = window.SJTeam.fileButtons(m.teamFiles, false);
            node.append(list);
          }
          if (
            (m.nextRoute || m.writingDelivery) &&
            window.SJTeam &&
            !node.querySelector('[data-route],[data-writing-delivery]')
          )
            node.insertAdjacentHTML('beforeend', window.SJTeam.nextButton(m));
          if (messageBox.children[index] !== node)
            messageBox.insertBefore(node, messageBox.children[index] || null);
          previous.delete(nodeKey);
        }
        for (const node of previous.values()) node.remove();
        while (messageBox.children.length > messages.length) messageBox.lastElementChild.remove();
      } else
        messageBox.innerHTML =
          assistantLongProject && assistantProject === assistantLongProject
            ? longAssistantWelcome()
            : '<div class="assistant-welcome"><img class="brand-character" src="assets/icon.png" alt="星蓝" width="64" height="64"><h3>我们从哪里开始？</h3><p>可以让我查看作品进度、整理主题、写入文稿或建立镜头。</p><button data-assistant-suggestion="请读取这部作品，告诉我当前进度和下一步应该做什么。">查看进度与下一步</button></div>';
      messageBox._sjMessageSignature = messageSignature;
    }
    const events = $('#assistant-events');
    renderAssistantRailRecord(run);
    refreshAssistantDisclosures(events, () => {
      events.innerHTML = '';
      renderAssistantVideoResult(run);
      renderAssistantWritingHandoff(run);
      renderAssistantWritingFeedback(run);
      if (!assistantTaskProgress.some((t) => t.writingRunId === run?.writingRunId))
        renderAssistantCreatedWork(run);
      renderAssistantTasks(
        assistantTaskProgress.filter((task) => task.projectId !== assistantLongProject)
      );
    });
    if (
      run?.longformAction?.projectId === assistantLongProject &&
      typeof longWorkbenchView !== 'undefined' &&
      longWorkbenchView &&
      !longWorkbenchView.hasUnsaved?.()
    )
      void longWorkbenchView.refresh?.();
    window.SJAssistantPermissions?.renderApprovals?.(chat.pendingApprovals || []);
    renderAssistantStatus(assistantStatusLabel(run), run?.status === 'failed');
    syncAssistantActions();
    if (followLatest) {
      transcript.scrollTop = transcript.scrollHeight;
      if ($('#assistant-latest')) $('#assistant-latest').hidden = true;
    } else {
      transcript.scrollTop = previousScroll;
      if ($('#assistant-latest')) $('#assistant-latest').hidden = false;
    }
    if (
      !assistantSessionId &&
      key === 'workspace' &&
      run?.createdProjectId &&
      run.writingRunId &&
      !assistantCreatedNotices.has(run.id || run.writingRunId)
    ) {
      assistantCreatedNotices.add(run.id || run.writingRunId);
      window.dispatchEvent(
        new CustomEvent('sj-assistant-work-created', {
          detail: {
            projectId: run.createdProjectId,
            writingRunId: run.writingRunId,
            sourceScope: 'workspace',
            ...(assistantNavigationContexts.has(run.id)
              ? { navigationContext: assistantNavigationContexts.get(run.id) }
              : {})
          }
        })
      );
      assistantNavigationContexts.delete(run.id);
    }
  } catch (e) {
    if (
      assistantScope() === key &&
      assistantScopeEpoch === epoch &&
      identity === assistantAccount() &&
      accountEpoch === assistantAccountEpoch
    )
      throw e;
  } finally {
    if (pollSerial === assistantPollSerial) assistantPollBusy = false;
  }
}
let providerVendors = [];
async function loadProviderCatalog() {
  if (providerVendors.length) return providerVendors;
  const r = await api('assistant.providers.catalog');
  providerVendors = (r.vendors || []).filter((v) => v.id && v.name);
  return providerVendors;
}
function providerCapabilityLabel(result) {
  return result.capabilities?.tools === 'supported'
    ? '文字连接与软件工具调用均已通过'
    : result.capabilities?.tools === 'unsupported'
      ? '文字连接成功，但该模型暂不支持软件工具调用'
      : '文字连接成功，软件工具调用尚未确认';
}
function providerRoleSettings() {
  const owner = assistantAccount();
  if (providerRoleDraftOwner !== owner) {
    for (const role of Object.keys(providerRoleDraft)) delete providerRoleDraft[role];
    providerRoleDraftOwner = owner;
  }
  const credit = assistantProviders.some((p) => p.creditModel);
  return `<section class="provider-role-settings"><h4>文字模型用途</h4><p class="muted">${credit
    ? '选择「月卡积分」型号后，该用途按积分价格表计费。'
    : '积分月卡到账后，可在这里选择套餐文字模型。'} 望舒和阿准在这里选择规划用的文字模型。</p><div class="grid three">${Object.entries(textRoleLabels)
    .map(([role, label]) => {
      const choices = assistantChoices(role);
      if (providerRoleDraft[role] && !choices.some((p) => p.id === providerRoleDraft[role]))
        delete providerRoleDraft[role];
      const preferred = assistantProviderChoiceId(providerRoleDraft[role] ??
        (assistantProviderSnapshot?.teamModels?.[roleMembers[role]] ||
          (role === 'assistant' && assistantProviderSnapshot?.preferredAssistantId) || assistantProviderRoles[role] || ''));
      const missing = preferred.startsWith('moli-credit-') && !choices.some((p) => p.id === preferred);
      const emptyLabel = ['videoPlan', 'editing'].includes(role) ? '跟随创作助手' : '请选择文字模型';
      const options = (items, disabled = false) => items.map((p) => `<option value="${esc(p.id)}"${disabled ? ' disabled' : ''}${p.id === preferred && !disabled ? ' selected' : ''}>${esc(assistantModelLabel(p) + (p.creditRate ? ' · ' + p.creditRate : ''))}</option>`).join('');
      const paid = choices.filter((p) => p.creditModel);
      const locked = !credit && typeof MoliCreditCatalog !== 'undefined' ?
        MoliCreditCatalog.models.filter((m) => m.kind === 'text').map(MoliCreditCatalog.modelProfile) : [];
      const entries = [
        `<option value="" ${!preferred ? 'selected' : ''}>${emptyLabel}</option>`,
        missing ? `<option value="${esc(preferred)}" disabled selected>已选月卡型号当前不可用</option>` : '',
        options(choices.filter((p) => !p.creditModel)),
        paid.length ? '<optgroup label="月卡积分">'+options(paid)+'</optgroup>' : '',
        locked.length ? '<optgroup label="套餐目录 · 本账号暂不可选" disabled>'+options(locked, true)+'</optgroup>' : ''
      ].join('');
      return `<div><label>${label}<select id="provider-role-${role}" ${choices.length || locked.length ? '' : 'disabled'}>${entries}</select></label></div>`;
    })
    .join(
      ''
    )}</div><div class="actions"><button type="button" data-provider-roles-save>保存模型用途</button><small id="provider-role-feedback" role="status"></small></div></section>`;
}

async function renderProviderSettings() {
  const container = $('#provider-settings');
  if (!container) return;
  const rolesContainer = $('#provider-role-settings');
  const epoch = ++providerSettingsEpoch;
  container.textContent = '正在读取本机全局模型配置…';
  try {
    await Promise.all([loadAssistantProviders(), loadProviderCatalog()]);
    await latestAssistantProviderSnapshot();
    if (epoch !== providerSettingsEpoch || $('#provider-settings') !== container) return;
    if (rolesContainer && $('#provider-role-settings') === rolesContainer)
      rolesContainer.innerHTML = providerRoleSettings() || '<p class="muted">暂无可分配的文字模型。</p>';
    window.SJModelSettings.renderConnections(container, {
      kind: 'text',
      accounts: assistantAccounts,
      defaultId: assistantProviderSnapshot?.defaultProviderId,
      onEdit: (id) => openStudioModelEditor('text', id).catch(fail)
    });
  } catch (e) {
    if (epoch === providerSettingsEpoch && $('#provider-settings') === container)
      container.innerHTML = '<h4>模型服务设置暂未加载</h4><p class="status-error">' + esc(e.message) + '</p><button data-provider-reload>重新读取配置</button>';
  }
}

document.addEventListener('change', (e) => {
  const role = e.target?.id?.replace(/^provider-role-/, '');
  if (Object.hasOwn(textRoleLabels, role) && (!e.target.value || assistantChoices(role).some((p) => p.id === e.target.value)))
    providerRoleDraft[role] = e.target.value;
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.reasoningLevel) {
      setReasoningLevel(b.dataset.reasoningLevel);
      return;
    }
    if (b.id === 'assistant-new-session') {
      await startAssistantSession({ keepRoom: true });
      return;
    }
    if (b.id === 'assistant-session-tools') {
      await openAssistantSessionDialog();
      return;
    }
    if (b.id === 'assistant-rename-session') {
      const id = assistantSessionId;
      if (!id) return;
      const item = assistantSessions.find((s) => s.id === id);
      modal(
        '重命名会话',
        `<label>会话名称<input id="assistant-session-name" maxlength="80" value="${esc(item?.title || '')}" required></label>`,
        async () => {
          const identity = assistantAccount(),
            accountEpoch = assistantAccountEpoch;
          const session = await api('assistant.sessions.rename', {
            sessionId: id,
            title: $('#assistant-session-name').value
          });
          if (identity !== assistantAccount() || accountEpoch !== assistantAccountEpoch) return;
          const at = assistantSessions.findIndex((s) => s.id === id);
          if (at >= 0) assistantSessions[at] = session;
          renderAssistantSessions();
        },
        '保存'
      );
      return;
    }
    if (b.id === 'assistant-toggle') {
      setAssistantExpanded(!assistantIsExpanded());
      return;
    }
    if (b.id === 'assistant-restore') {
      focusAssistant();
      return;
    }
    if (b.id === 'assistant-fold') {
      setAssistantExpanded(false);
      $(
        document.body.classList.contains('director-home')
          ? '#assistant-toggle'
          : '#assistant-restore'
      )?.focus();
      return;
    }
    if (b.id === 'assistant-attach') {
      await attachAssistantFiles();
      return;
    }
    if (b.id === 'assistant-compact') {
      await compactAssistant();
      return;
    }
    if (b.id === 'assistant-send' || b.id === 'assistant-queue') {
      await sendAssistant();
      return;
    }
    if (b.id === 'assistant-cancel' || b.id === 'home-assistant-pause') {
      if (b.disabled || b.hidden) return;
      await pauseAssistantRun();
      return;
    }
    if (b.dataset.assistantSuggestion) {
      focusAssistant(b.dataset.assistantSuggestion);
      return;
    }
    if (uiBusy) return;
    if (b.hasAttribute('data-provider-reload') || b.id === 'assistant-providers-refresh')
      return await refreshGlobalProviderSettings();
    if (b.hasAttribute('data-provider-roles-save')) {
      const roles = {};
      const changed = Object.keys(providerRoleDraft);
      for (const role of Object.keys(textRoleLabels)) {
        if (changed.length && !changed.includes(role)) continue;
        const choices = assistantChoices(role);
        if (!choices.length) continue;
        const picker = $('#provider-role-' + role);
        if (!picker || picker.selectedOptions?.[0]?.disabled) continue;
        const value = picker.value;
        if (!value && !Object.hasOwn(providerRoleDraft, role)) continue;
        if (value && !choices.some((p) => p.id === value)) throw Error('请为此用途选择可用的文字模型。');
        roles[role] = value;
      }
      b.disabled = true;
      try {
        if (Object.keys(roles).length) await api('assistant.roles.save', { roles });
        for (const role of Object.keys(roles))
          if (providerRoleDraft[role] === roles[role]) delete providerRoleDraft[role];
        if (roles.assistant) $('#assistant-provider').value = roles.assistant;
        await refreshGlobalProviderSettings();
        toast('模型用途已保存，同一模型可以兼任多个用途。');
      } finally {
        b.disabled = false;
      }
      return;
    }
    if (b.dataset.providerTest) {
      b.disabled = true;
      const node = $('#provider-result-' + b.dataset.providerTest);
      node.textContent = '正在连接模型…';
      node.classList.remove('is-error');
      try {
        const r = await api('assistant.providers.test', {
          id: b.dataset.providerTest,
          testTools: true
        });
        node.textContent = r.ok ? providerCapabilityLabel(r) + ' · ' + (r.model || '') : '连接失败';
        node.classList.toggle('is-error', r.capabilities?.tools === 'unsupported');
      } catch (e) {
        node.textContent = e.message;
        node.classList.add('is-error');
      } finally {
        b.disabled = false;
      }
      return;
    }
    if (b.dataset.providerDefault) {
      const p = assistantProviders.find((p) => p.id === b.dataset.providerDefault);
      await api('assistant.providers.save', { ...p, isDefault: true });
      $('#assistant-provider').value = p.id;
      await refreshGlobalProviderSettings();
      return;
    }
    if (b.dataset.providerRemove) {
      const id = b.dataset.providerRemove;
      modal(
        '删除模型配置',
        '<p>移除这个型号的配置。此连接下其他型号、已有作品和对话仍保留；正在运行的任务会阻止移除。</p>',
        async () => {
          await api('assistant.providers.remove', { id });
          await refreshGlobalProviderSettings();
        },
        '删除配置'
      );
    }
  } catch (e) {
    if (b.id?.startsWith('assistant-')) assistantError(e);
    else fail(e);
  }
});
if ($('#assistant-session'))
  $('#assistant-session').onchange = (e) => {
    const id = e.target.value;
    if (id.startsWith('work:')) {
      void selectAssistantProject(id.slice(5)).finally(renderAssistantSessions).catch(assistantError);
    } else {
      (id ? selectAssistantSession(id, { fromHome: route === 'home' }) : startAssistantSession()).catch(assistantError);
    }
  };
$('#assistant-project').onchange = (e) =>
  window.SJTeam?.room()
    ? window.SJTeam.select(window.SJTeam.room(), e.target.value).catch(assistantError)
    : selectAssistantProject(e.target.value);
$('#assistant-provider').onchange = () => {
  changeAssistantTeamModelOverride($('#assistant-provider').value);
  assistantNotice = null;
  syncAssistantActions();
  renderAssistantStatus(assistantStatusLabel(assistantRun));
};
if ($('#assistant-team-model-choice'))
  $('#assistant-team-model-choice').onclick = () => {
    changeAssistantTeamModelOverride(
      assistantTeamModelOverrideId() ? '' : $('#assistant-provider').value
    );
  };
$('#assistant-input').addEventListener('input', () => {
  saveAssistantDraft();
  if (window.SJTeam?.isPlainHome() && window.SJTeam.homeIsCurrent()) window.SJTeam.bindHome();
  assistantNotice = null;
  syncAssistantContextSummary();
  renderAssistantStatus(assistantStatusLabel(assistantRun));
});
window.SJAssistantKeyboard?.bind(
  $('#assistant-input'),
  $('#assistant-send'),
  $('#assistant-queue')
);
let assistantIdlePollAt = 0;
const assistantRefreshTimer = setInterval(() => {
  if (document.hidden) return;
  const active =
    assistantSubmitting ||
    assistantSendPreparing ||
    assistantHasActiveTurn() ||
    assistantTaskProgress.some((t) => ['queued', 'running'].includes(t.status));
  if (!assistantIsExpanded() && !active) {
    if (Date.now() - assistantIdlePollAt < 15000) return;
    assistantIdlePollAt = Date.now();
  }
  void refreshAssistant().catch(assistantError);
}, 1800);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshAssistant().catch(assistantError);
});
window.addEventListener('sj-assistant-suggest', (event) => {
  const detail = event.detail || {};
  if (typeof detail.projectId === 'string' && detail.projectId)
    selectAssistantProject(detail.projectId);
  if (typeof detail.prompt === 'string') focusAssistant(detail.prompt);
});
window.addEventListener('pagehide', () => clearInterval(assistantRefreshTimer), { once: true });
syncAssistantReasoning();

if (typeof window.studio?.onAgentUpdate === 'function')
  window.studio.onAgentUpdate(() => {
    clearTimeout(providerUpdateTimer);
    providerUpdateTimer = setTimeout(() => {
      void refreshGlobalProviderSettings().catch(assistantError);
    }, 80);
  });
