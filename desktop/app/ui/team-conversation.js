'use strict';
window.SJTeam = (() => {
  const rooms = {
    general: '团队总规划',
    private: '与小鱼私聊',
    research: '阿探 · 情报规划',
    writing: '墨生 · 内容规划',
    video: '望舒 · 镜头规划',
    editing: '阿准 · 剪辑规划'
  };
  const names = { fish: '小鱼', research: '阿探', writing: '墨生', video: '望舒', editing: '阿准' };
  const drafts = new Map();
  const unsavedDrafts = new Map();
  const homeSelections = new Map();
  let homeRecipient = '', homeRecipientAccount = '', railRecipient = '', railRound = [];
  let transcript = [],
    switching = false,
    followHome = null;
  let transcriptScope = null;
  let homeTranscript = null;
  let homeLoad = null;
  let historyPosition = { top: 0, follow: true };
  const session = () => assistantSessions.find((item) => item.id === assistantSessionId);
  const room = () => session()?.teamRoom || '';
  const scope = () => ({ accountId: assistantAccount(), sessionId: assistantSessionId });
  const isHomeSession = (item) => item?.teamRoom === 'general' && !item.projectId;
  const homeSelectionKey = (account) => 'reignix.assistant.home-session.' + account;
  function preferredHomeSession() {
    const account = assistantAccount();
    if (!homeSelections.has(account)) {
      let saved = '';
      try {
        saved = window.SJLocalStorage.getItem(homeSelectionKey(account)) || '';
      } catch {}
      homeSelections.set(account, saved);
    }
    return homeSelections.get(account);
  }
  const homeSession = () => {
    const preferred = preferredHomeSession();
    return preferred
      ? assistantSessions.find((item) => item.id === preferred)
      : assistantSessions.find(isHomeSession);
  };
  function rememberHomeSession(sessionId, { keepRecipient = false } = {}) {
    const account = assistantAccount(), key = homeSelectionKey(account);
    if (typeof homeDraftForAccount === 'function') delete homeDraftForAccount().pendingFirstText;
    homeSelections.set(account, sessionId);
    unsavedDrafts.set(key, sessionId);
    try {
      if (window.SJLocalStorage.setItem(key, sessionId) !== false) unsavedDrafts.delete(key);
    } catch {}
    historyPosition = { top: 0, follow: true };
    if (!keepRecipient) homeRecipient = '';
    followHome = null;
    const referenceStatus = $('#home-reference-status');
    if (referenceStatus) referenceStatus.textContent = '';
  }
  const homeScope = () => ({ accountId: assistantAccount(), sessionId: homeSession()?.id || '' });
  const homeIsCurrent = () => !!session() && same(homeScope(), scope());
  const isPlainHome = () => !!homeSession() && !homeSession().teamRoom;
  const draftKey = (accountId = assistantAccount(), sessionId = assistantSessionId) =>
    'reignix.team.draft.' + accountId + '.' + (sessionId || 'first');
  function removeSessionDraft(accountId, sessionId) {
    const key = draftKey(accountId, sessionId);
    drafts.delete(key);
    unsavedDrafts.set(key, null);
    if (window.SJLocalStorage.removeItem(key) !== false) unsavedDrafts.delete(key);
  }
  function draft(sessionId = assistantSessionId) {
    const key = draftKey(assistantAccount(), sessionId);
    if (!drafts.has(key)) {
      let saved;
      try {
        saved = JSON.parse(
          (unsavedDrafts.has(key) ? unsavedDrafts.get(key) : window.SJLocalStorage.getItem(key)) || '{}'
        );
      } catch {}
      drafts.set(key, { text: '', files: [], mode: 'agent', speaker: 'fish', ...saved });
    }
    return drafts.get(key);
  }
  function homeDraftKey() {
    const sessionId = homeScope().sessionId;
    const preferred = preferredHomeSession();
    return sessionId || (preferred ? 'home-pending.' + preferred : '');
  }
  function homeDraft() {
    const key = homeDraftKey(), saved = draft(key);
    if (isPlainHome()) saved.text = readAssistantDraft(key)?.text || '';
    return saved;
  }
  const roundMembers = () => room() === 'general' && window.MoliHarness?.teamEnabled?.() !== false ? railRound : [];
  function save(sessionId = assistantSessionId) {
    const key = draftKey(assistantAccount(), sessionId);
    const value = JSON.stringify(draft(sessionId));
    unsavedDrafts.set(key, value);
    if (window.SJLocalStorage.setItem(key, value) !== false) unsavedDrafts.delete(key);
  }
  function flushDraftsForClose() {
    const storage = window.SJLocalStorage;
    for (const [key, value] of unsavedDrafts) {
      if (storage.saveDraft) storage.saveDraft(key, value);
      else if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      unsavedDrafts.delete(key);
    }
  }
  function bindHome() {
    const prompt = $('#home-creation-prompt');
    if (!prompt) return;
    const d = homeDraft();
    const record = homeDraftForAccount();
    if (record.pendingFirstText !== undefined && assistantAccount() !== assistantAccountIdentity) return;
    if (record.pendingFirstText !== undefined && !homeScope().sessionId) {
      d.text = record.pendingFirstText;
      save(homeDraftKey());
      delete record.pendingFirstText;
    }
    const changed = prompt.value !== d.text;
    if (changed) prompt.value = d.text;
    record.text = d.text;
    record.executionMode = d.mode;
    if (typeof renderAssistantAttachments === 'function') renderAssistantAttachments();
    syncHomeAssistantSend();
    if (switching) syncSwitch();
    if (changed) render();
  }
  async function loadHome() {
    const prompt = $('#home-creation-prompt');
    if (!prompt || assistantAccount() === 'guest') return;
    const initial = homeScope(), preference = preferredHomeSession(), navigation = navigationEpoch;
    const epoch = assistantAccountEpoch, original = homeDraft();
    await loadAssistantSessions();
    if (!prompt.isConnected || route !== 'home' || navigation !== navigationEpoch ||
        epoch !== assistantAccountEpoch || initial.accountId !== assistantAccount()) return;
    const owner = homeScope();
    if (owner.sessionId && !initial.sessionId && !isPlainHome() && preference === preferredHomeSession() &&
        !homeDraft().text && original.text) {
      homeDraft().text = original.text;
      save(owner.sessionId);
    }
    bindHome();
    render();
    if (!owner.sessionId) return;
    if (!homeIsCurrent() && preferredHomeSession() && !switching && !assistantSubmitting) {
      await selectAssistantSession(owner.sessionId);
      return;
    }
    if (homeIsCurrent() || (homeTranscript && same(homeTranscript.owner, owner))) return;
    if (homeLoad && same(homeLoad.owner, owner)) return;
    const pending = { owner };
    homeLoad = pending;
    try {
      const result = await api('assistant.chat.get', { sessionId: owner.sessionId });
      if (homeLoad === pending && epoch === assistantAccountEpoch && same(owner, homeScope()) && !homeIsCurrent()) {
        homeTranscript = { owner, messages: Array.isArray(result.messages) ? result.messages : [] };
        render();
      }
    } finally {
      if (homeLoad === pending) homeLoad = null;
    }
  }
  const lockedFields = new Map();
  let transitionLabel = '';
  function syncSwitch() {
    for (const field of document.querySelectorAll(
      '#home-creation-prompt, #assistant-input, .home-composer-send, #home-assistant-queue, #assistant-send, #assistant-queue, #assistant-cancel, #assistant-session, #assistant-new-session, [data-team-controls] select, [data-team-round], [data-home-recipient], #assistant-team-add, [data-action="open-home-reference"]'
    )) {
      const property = field.tagName === 'TEXTAREA' ? 'readOnly' : 'disabled';
      if (switching) {
        if (!lockedFields.has(field)) lockedFields.set(field, { property, value: field[property] });
        field[property] = true;
      }
    }
    for (const node of document.querySelectorAll('[data-team-switch-status]')) {
      node.textContent = switching ? '正在切换到' + transitionLabel + '…' : '';
      node.hidden = !switching;
    }
  }
  function endSwitch() {
    switching = false;
    for (const [field, { property, value }] of lockedFields)
      if (field.isConnected) field[property] = value;
    lockedFields.clear();
    bindHome();
    syncAssistantActions();
    render();
  }
  async function select(id, projectId = assistantProject, forceNew = false, { home = false, remember = false } = {}) {
    if (switching || assistantSessionBusy || assistantSubmitting)
      throw Error('正在切换或提交，请稍后再试。');
    const navigation = home || remember ? navigationEpoch : null;
    const stillHome = () => navigation === null || (route === 'home' && navigationEpoch === navigation);
    if (!stillHome()) throw Error('请返回首页再建立团队会话。');
    switching = true;
    transitionLabel = rooms[id] || '新的会话';
    syncSwitch();
    const account = assistantAccount(),
      epoch = assistantAccountEpoch;
    try {
      await loadAssistantSessions();
      if (account !== assistantAccount() || epoch !== assistantAccountEpoch)
        throw Error('账号已切换。');
      if (!stillHome()) throw Error('首页已切换，请返回后重试。');
      const existing = home ? homeSession() : assistantSessions.find(
        (s) => s.teamRoom === id && (s.projectId || '') === (projectId || '')
      );
      if (existing && !forceNew) {
        if (remember && route === 'home') rememberHomeSession(existing.id);
        if (existing.id !== assistantSessionId) await selectAssistantSession(existing.id);
        else adoptTranscript();
      } else {
        const created = await newAssistantSession(projectId, id, home || remember ? (session) => {
          if (!stillHome()) return false;
          if (home && !isHomeSession(session)) throw Error('首页团队会话未建立，请重试。');
          if (route === 'home') rememberHomeSession(session.id, { keepRecipient: home && !forceNew });
          return true;
        } : undefined);
        if (!created) throw Error('会话尚未建立。');
      }
      if (account !== assistantAccount() || epoch !== assistantAccountEpoch || (!home && room() !== id) || !stillHome())
        throw Error('会话已切换，请重试。');
      render();
      return scope();
    } finally {
      endSwitch();
    }
  }
  async function sendResearch(prompt, stillCurrent = () => true) {
    if (!stillCurrent()) return false;
    if (assistantSubmitting || assistantSessionBusy) throw Error('当前会话正在提交，请稍后再试。');
    await select('research');
    if (!stillCurrent()) return false;
    if ($('#assistant-input')?.value.trim() || draft().files.length || assistantAttachments.length)
      await select('research', assistantProject, true);
    if (!stillCurrent() || room() !== 'research') return false;
    const input = $('#assistant-input'), rail = $('#assistant-rail');
    if (!input || input.value.trim() || draft().files.length || assistantAttachments.length)
      throw Error('阿探会话还有草稿，请先处理草稿，再分析榜单。');
    if (rail && (rail.hidden || rail.classList.contains('folded') || getComputedStyle(rail).display === 'none'))
      $('#assistant-restore')?.click();
    const directed = '@阿探 ' + prompt;
    input.value = directed;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return sendAssistant({ expectedMessage:directed, expectedSessionId:assistantSessionId });
  }
  const newHome = () => select('general', '', true, { home: true });
  async function ensure({ teamOnly = false } = {}) {
    const origin = scope(), accountEpoch = assistantAccountEpoch, original = draft();
    await loadAssistantSessions();
    if (origin.accountId !== assistantAccount() || accountEpoch !== assistantAccountEpoch)
      throw Error('登录账号已变化，请重新操作。');
    if (origin.sessionId && !same(origin, scope()))
      throw Error('会话已切换，请在当前会话重新操作。');
    if (assistantSessionId && (!teamOnly || room())) return scope();
    const dest = await select('general', assistantProject, !assistantSessionId);
    if (!origin.sessionId && !draft().text && original.text) {
      draft().text = original.text;
      draft().mode = original.mode;
      draft().speaker = original.speaker;
      save();
      bindHome();
    }
    return dest;
  }
  async function ensureHome() {
    const prompt = $('#home-creation-prompt');
    const account = assistantAccount(), epoch = assistantAccountEpoch;
    const preference = preferredHomeSession();
    const originalScope = homeScope();
    const original = homeDraft();
    await loadAssistantSessions();
    if (!prompt?.isConnected || account !== assistantAccount() || epoch !== assistantAccountEpoch ||
        preference !== preferredHomeSession() ||
        (originalScope.sessionId && !same(originalScope, homeScope())))
      throw Error('首页会话已变化，请返回后重试。');
    const owner = homeIsCurrent() ? scope() : await select('general', '', false, { home: true });
    if (!prompt.isConnected || epoch !== assistantAccountEpoch || !same(owner, scope()) || !homeIsCurrent())
      throw Error('首页会话已切换，请返回后重试。');
    if (!isPlainHome() && !draft().text && original.text) {
      draft().text = original.text;
      save();
    }
    bindHome();
    return owner;
  }
  const same = (a, b) => a.accountId === b.accountId && a.sessionId === b.sessionId;
  function options(items, value) {
    return Object.entries(items)
      .map(
        ([id, name]) =>
          '<option value="' +
          id +
          '" ' +
          (id === value ? 'selected' : '') +
          '>' +
          esc(name) +
          '</option>'
      )
      .join('');
  }
  function nextButton(message) {
    if (message.writingDelivery?.artifact && message.id)
      return '<button type="button" class="small" data-access-view data-writing-delivery="' +
        esc(message.id) + '">阅读这版稿件</button>';
    const next = message.nextRoute;
    return next &&
      [
        'hot-rankings',
        'novel-rankings',
        'projects',
        'manual',
        'novel-start',
        'short-start',
        'long-start',
        'script-start',
        'video-start',
        'video-edit-start',
        'comic-start',
        'interactive-story',
        'interactive-script',
        'interactive-production',
        'interactive-edit'
      ].includes(next.route)
      ? '<button type="button" class="small" data-route="' +
          next.route +
          '">' +
          esc(next.label) +
          '</button>'
      : '';
  }
  function fileButtons(files, remove) {
    return files
      .map(
        (f, i) =>
          '<span class="team-file"><button type="button" data-team-preview="' +
          esc(f.id) +
          '">' +
          esc(f.name) +
          '</button>' +
          (remove
            ? '<button type="button" aria-label="移除 ' +
              esc(f.name) +
              '" data-team-remove="' +
              i +
              '">×</button>'
            : '') +
          '</span>'
      )
      .join('');
  }
  let settingsOwner = '',
    dedicated = {};
  function setModelSettings(models) {
    settingsOwner = assistantAccount();
    dedicated = { ...models };
    render();
  }
  function addressedSpeaker(text) {
    const addressed =
      /^\s*[@＠](小鱼|阿探|墨生|望舒|阿准)(?![A-Za-z0-9_])/u.exec(text) ||
      /^\s*(小鱼|阿探|墨生|望舒|阿准)[，,、：:！!\s]+/u.exec(text) ||
      /^\s*(?:请(?:让|叫)?|让|叫|找)\s*(小鱼|阿探|墨生|望舒|阿准)\s*(?=帮我|给我|替我|来|负责|回答|回复|看看|分析|写|改|检查|核对|做|整理|讲|说|出|点评|评估|查询|扫榜|深度拆解|拆解|刷新|读取|生成|导出)/u.exec(text);
    return Object.keys(names).find((id) => names[id] === addressed?.[1]);
  }
  const chosenSpeaker = (home = false) => home
    ? (homeRecipientAccount === assistantAccount() ? homeRecipient : '')
    : railRecipient;
  const speakerForMessage = (text, home = false) => addressedSpeaker(text) || chosenSpeaker(home) || 'fish';
  function modelForMessage(text, home = false) {
    if (settingsOwner !== assistantAccount()) return '';
    return dedicated[speakerForMessage(text, home)] || '';
  }
  function modelNote(text = '', { showDefault = false, home = false } = {}) {
    if (!showDefault && assistantTeamModelOverrideId()) return '';
    if (!home && !room() && !addressedSpeaker(text) && !railRecipient) return '';
    const providerId = modelForMessage(text, home);
    if (!providerId) return '';
    const provider = assistantProviders.find((p) => p.id === providerId);
    return (
      names[speakerForMessage(text, home)] +
      '的专用模型 · ' +
      (provider ? assistantModelLabel(provider) : '请在成员页核对模型配置')
    );
  }
  function render() {
    const plain = Boolean(assistantSessionId && !room()),
      r = plain ? '' : room() || 'general',
      roomOptions = plain ? { '': session()?.title || '新想法', ...rooms } : rooms,
      d = draft(),
      round = roundMembers(),
      allowed =
        r === 'general'
          ? names
          : r === 'private'
            ? { fish: names.fish }
            : r ? { fish: names.fish, [r]: names[r] } : names;
    const speaker = $('#fish-speaker');
    if (speaker) {
      const choices = options(allowed, railRecipient || 'fish');
      if (speaker._availableSpeakers !== choices) {
        speaker.innerHTML = choices;
        speaker._availableSpeakers = choices;
      }
      speaker.value = railRecipient || 'fish';
      speaker.hidden = round.length > 0;
    }
    for (const box of document.querySelectorAll('[data-team-controls]')) {
      const rail = box.id === 'rail-team-controls';
      const panel = box.querySelector('details.team-round');
      const collaboration = r === 'general' && window.MoliHarness?.teamEnabled?.() !== false
        ? '<details class="team-round"' + (panel?.open ? ' open' : '') + '>' +
          '<summary>仅本轮团队讨论' + (round.length ? ' · ' + round.length + ' 位' : '') + '</summary>' +
          '<div><p>勾选的成员先提建议，小鱼最后汇总。</p>' +
          Object.keys(names).filter((id) => id !== 'fish').map((id) =>
            '<label><input type="checkbox" data-team-round="' + id + '"' +
            (round.includes(id) ? ' checked' : '') + '> ' + esc(names[id]) + '</label>'
          ).join('') + '</div></details>'
        : '';
      const html =
        '<label>' + (rail ? '讨论范围' : '会话') + '<select data-team-room>' +
        options(roomOptions, r) +
        '</select></label>' +
        (round.length || (rail && speaker) ? '' : '<label>本轮回复<select data-team-speaker>' +
          options(allowed, railRecipient || 'fish') + '</select></label>') +
        (rail
          ? round.length ? '' : '<label>方式<select data-team-mode>' +
            options({ agent: '可执行任务', text: '仅讨论' }, d.mode) +
            '</select></label>'
          : '<label>关联作品<select data-team-project><option value="">自由讨论</option>' +
            Array.from($('#assistant-project')?.options || [])
              .filter((o) => o.value)
              .map(
                (o) =>
                  '<option value="' +
                  esc(o.value) +
                  '" ' +
                  (o.value === assistantProject ? 'selected' : '') +
                  '>' +
                  esc(o.textContent) +
                  '</option>'
              )
              .join('') +
            '</select></label>') + collaboration;
      if (box._options !== html) {
        const focusedMember = box.contains(document.activeElement) && document.activeElement.dataset.teamRound;
        box.innerHTML = html;
        box._options = html;
        if (focusedMember) box.querySelector('[data-team-round="' + focusedMember + '"]')?.focus();
      }
    }
    if (typeof syncHomeAssistantModel === 'function') syncHomeAssistantModel();
    if (typeof syncAssistantContextSummary === 'function') syncAssistantContextSummary();
    for (const node of document.querySelectorAll('[data-team-model-note]')) {
      const text = node.closest('.home-team-options')
        ? $('#home-creation-prompt')?.value
        : $('#assistant-input')?.value;
      const note = modelNote(text);
      if (node.textContent !== note) node.textContent = note;
      node.hidden = !note;
    }
    for (const list of document.querySelectorAll('[data-team-files]')) {
      const files = list.closest('.director-conversation') ? homeDraft().files : d.files;
      const html = fileButtons(files, true);
      if (list.innerHTML !== html) list.innerHTML = html;
    }
    const homeSpeaker = speakerForMessage($('#home-creation-prompt')?.value || '', true);
    const homeMode = $('#home-agent-mode');
    if (homeMode) homeMode.textContent = names[homeSpeaker] + '回复';
    const homeRoom = homeSession()?.teamRoom || 'general';
    for (const button of document.querySelectorAll('[data-home-recipient]')) {
      const recipient = button.dataset.homeRecipient;
      button.setAttribute('aria-pressed', String(homeSpeaker === recipient));
      button.disabled = homeRoom !== 'general' && homeRoom !== recipient;
    }
    const history = $('#home-team-history');
    const homeowner = homeScope();
    const homeMessages = homeTranscript && same(homeTranscript.owner, homeowner) ? homeTranscript.messages : [];
    if (history) renderHistory(history, homeMessages, homeowner);
    const homeStatus = $('#home-team-status');
    if (homeStatus) homeStatus.textContent = homeIsCurrent() && assistantRun ? assistantStatusLabel(assistantRun) : '';
    const add = $('#assistant-team-add');
    if (add) add.hidden = !room();
    const existing = $('#assistant-attach');
    if (existing && room()) existing.hidden = true;
    else if (existing && existing.dataset.teamHidden === 'true') existing.hidden = false;
    if (existing) existing.dataset.teamHidden = room() ? 'true' : 'false';
    syncSwitch();
  }
  const noMessages = [];
  function renderHistory(history, messages, currentScope) {
    const firstRead = !history._teamScope || !same(history._teamScope, currentScope);
    if (!firstRead && history._teamMessages === messages) return;
    const follow = firstRead ? historyPosition.follow :
      history.scrollHeight - history.clientHeight - history.scrollTop < 60;
    const previousTop = firstRead ? historyPosition.top : history.scrollTop;
    if (firstRead) {
      history.replaceChildren();
      history._teamScope = currentScope;
    }
    // Preserve the reader's selection and the position of older messages as
    // poll responses append new turns or update the most recent turn.
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i];
      const signature = JSON.stringify(message);
      let article = history.children[i];
      if (!article) {
        article = document.createElement('article');
        history.append(article);
      }
      if (article._teamSignature === signature) continue;
      const user = message.role === 'user';
      article.className = 'assistant-message ' + (user ? 'from-user' : 'from-agent');
      article.innerHTML = '<small>' + esc(user ? '你' : names[message.teamSpeaker] || '小鱼') +
        '</small><div>' + esc(message.content || '') + '</div>' +
        fileButtons(message.teamFiles || [], false) + nextButton(message);
      article._teamSignature = signature;
    }
    while (history.children.length > messages.length) history.lastElementChild.remove();
    history._teamMessages = messages;
    history.hidden = !messages.length;
    if (history.hidden) return;
    history.scrollTop = follow ? history.scrollHeight : previousTop;
    history.onscroll = () => {
      if (!history.isConnected || !same(currentScope, homeScope())) return;
      historyPosition = {
        top: history.scrollTop,
        follow: history.scrollHeight - history.clientHeight - history.scrollTop < 60
      };
    };
    if (followHome === currentScope.sessionId && messages.at(-1)?.role === 'assistant') {
      followHome = null;
      if (follow) history.scrollIntoView({ block: 'nearest' });
    }
  }
  function currentMessages(messages) {
    transcriptScope = scope();
    transcript = messages;
    if (homeIsCurrent()) homeTranscript = { owner: transcriptScope, messages };
    render();
  }
  function adoptTranscript() {
    if (homeIsCurrent() && transcriptScope && same(transcriptScope, scope())) {
      homeTranscript = { owner: transcriptScope, messages: transcript };
    }
    bindHome();
    render();
  }
  function sessionChanged() {
    const current = scope();
    if (transcriptScope && same(transcriptScope, current)) return;
    if (homeRecipientAccount !== current.accountId) homeRecipient = '';
    transcriptScope = current;
    transcript = [];
    railRecipient = '';
    railRound = [];
    render();
    bindHome();
  }
  function info(error) {
    toast(error?.message || '操作未完成，请重试。', true);
  }
  async function pick({ home = false } = {}) {
    const owner = await (home ? ensureHome() : ensure());
    if (!home && !room()) throw Error('当前会话支持从首页添加文字参考。请再次点击「添加文件」。');
    const files = await window.teamMaterials.pick(owner);
    if (!same(owner, scope()) || !files?.length) return;
    const d = draft(),
      merged = [...new Map([...d.files, ...files].map((f) => [f.id, f])).values()];
    if (merged.length > 4) {
      await window.teamMaterials.discard?.(owner, files);
      throw Error('每条消息最多四个文件，请先移除部分文件。');
    }
    d.files = merged;
    save();
    render();
    bindHome();
  }
  function clearSent(owner, files) {
    if (!same(owner, scope())) return;
    const ids = new Set(files.map((f) => f.id));
    draft().files = draft().files.filter((f) => !ids.has(f.id));
    save();
    render();
    bindHome();
  }
  function mode(value) {
    draft().mode = value;
    save();
    render();
    bindHome();
  }
  function text(value) {
    if (assistantAccount() !== assistantAccountIdentity) return;
    draft().text = value;
    save();
    render();
  }
  function homeText(value) {
    if (assistantAccount() !== assistantAccountIdentity) return false;
    const key = homeDraftKey();
    if (isPlainHome() && homeIsCurrent()) {
      $('#assistant-input').value = value;
      saveAssistantDraft();
      render();
      return true;
    }
    draft(key).text = value;
    save(key);
    render();
    return true;
  }
  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.matches('[data-team-room]') && t.value)
      void select(t.value, assistantProject, false, { remember: route === 'home' }).catch(info);
    if (t.matches('[data-team-project]')) void select(room() || 'general', t.value).catch(info);
    if (t.matches('[data-team-mode]')) mode(t.value);
    if (t.matches('[data-team-round]')) {
      const { teamRound: member } = t.dataset;
      const checked = t.checked;
      if (!room()) {
        try {
          await ensure({ teamOnly: true });
        } catch (error) {
          info(error);
          render();
          return;
        }
      }
      const selected = new Set(roundMembers());
      if (checked) selected.add(member);
      else selected.delete(member);
      railRound = [...selected];
      railRecipient = '';
      render();
      bindHome();
    }
    if (t.matches('[data-team-speaker]')) {
      railRecipient = t.value === 'fish' ? '' : t.value;
      render();
    }
  });
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.writingDelivery) {
        const home = !!b.closest('.director-conversation');
        const owner = home ? homeScope() : scope();
        const source = home ? homeTranscript : { owner: transcriptScope, messages: transcript };
        if (!owner.sessionId || !source?.owner || !same(source.owner, owner)) return;
        const delivery = source.messages.find((m) => m.id === b.dataset.writingDelivery)?.writingDelivery;
        if (delivery) await openAssistantTaskArtifact(delivery, delivery.artifact, {
          binding: { sessionId: owner.sessionId },
          current: () => b.isConnected && same(owner, home ? homeScope() : scope())
        });
        return;
      }
      if (b.dataset.homeRecipient && !b.disabled) {
        homeRecipient = chosenSpeaker(true) === b.dataset.homeRecipient ? '' : b.dataset.homeRecipient;
        homeRecipientAccount = assistantAccount();
        render();
        return;
      }
      if (b.id === 'assistant-team-add') await pick();
      if (b.hasAttribute('data-team-remove')) {
        const home = b.closest('.director-conversation'),
          owner = home ? homeScope() : scope(),
          isCurrent = () => same(owner, home ? homeScope() : scope()),
          d = draft(owner.sessionId),
          item = d.files[Number(b.dataset.teamRemove)];
        if (item && !assistantSubmitting) {
          await window.teamMaterials.discard?.(owner, [item]);
          if (isCurrent()) {
            d.files = d.files.filter((f) => f.id !== item.id);
            save(owner.sessionId);
            render();
            bindHome();
          }
        }
      }
      if (b.dataset.teamPreview) {
        const home = b.closest('.director-conversation');
        const owner = home ? homeScope() : scope();
        const messages = home
          ? homeTranscript && same(homeTranscript.owner, owner) ? homeTranscript.messages : noMessages
          : transcript;
        const file = [...draft(owner.sessionId).files, ...messages.flatMap((m) => m.teamFiles || [])].find(
          (f) => f.id === b.dataset.teamPreview
        );
        if (file) await window.teamMaterials.view(owner, file);
      }
    } catch (error) {
      info(error);
    }
  });
  window.addEventListener('sj-assistant-session-changed', sessionChanged);
  window.addEventListener('sj-access-changed', () => {
    queueMicrotask(sessionChanged);
  });
  return {
    isSwitching: () => switching,
    setModelSettings,
    modelNote,
    homeModelNote: (text, options) => modelNote(text, { ...options, home: true }),
    modelForMessage,
    addressedSpeaker,
    chosenSpeaker,
    speakerForMessage,
    acceptedSpeaker: (home) => {
      if (home) homeRecipient = '';
      else {
        railRecipient = '';
        railRound = [];
      }
      render();
    },
    followHome: () => {
      followHome = assistantSessionId;
    },
    select,
    sendResearch,
    ensure,
    ensureHome,
    newHome,
    loadHome,
    homeDraft,
    homeIsCurrent,
    isPlainHome,
    rememberHomeSession,
    adoptTranscript,
    homeText,
    room,
    draft,
    flushDraftsForClose,
    removeSessionDraft,
    roundMembers,
    pick,
    text,
    mode,
    render,
    bindHome,
    currentMessages,
    clearSent,
    scope,
    names,
    sessionChanged,
    fileButtons,
    nextButton
  };
})();
