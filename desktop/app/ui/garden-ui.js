(function () {
  'use strict';
  const key = 'mobi.garden.comfort.v1',
    read = () => {
      try {
        return JSON.parse((window.SJLocalStorage || localStorage).getItem(key)) || {};
      } catch {
        return {};
      }
    };
  const stored = read(),
    prefs = {
      warm: stored.warm ?? 0,
      dim: stored.dim ?? 0,
      breaks: stored.breaks === true
    };
  let dialog = null,
    reminderAt = Date.now(),
    disposed = false;
  let inputHold = false,
    inputTimer = 0,
    activeEditor = null,
    composingEditor = null;

  function apply() {
    document.documentElement.style.setProperty(
      '--garden-warm',
      Math.max(0, Math.min(0.17, Number(prefs.warm) || 0))
    );
    document.documentElement.style.setProperty(
      '--garden-bright',
      1 - Math.max(0, Math.min(0.25, Number(prefs.dim) || 0))
    );
  }
  // Freeze the companion's idle animation during text input, including IME.
  function publishInputHold() {
    window.dispatchEvent(
      new CustomEvent('sj-text-input-activity', { detail: { active: inputHold } })
    );
  }
  function releaseInputHold() {
    clearTimeout(inputTimer);
    inputTimer = 0;
    activeEditor = null;
    composingEditor = null;
    if (!inputHold) return;
    inputHold = false;
    publishInputHold();
  }
  function textEditor(target) {
    const editor = target?.closest?.(
      'textarea,input,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'
    );
    if (!editor || editor.disabled || editor.readOnly || !editor.isConnected) return null;
    if (
      editor.tagName === 'INPUT' &&
      !['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(editor.type)
    )
      return null;
    return editor;
  }
  function holdInput(editor) {
    if (disposed) return;
    activeEditor = editor;
    clearTimeout(inputTimer);
    inputTimer = 0;
    if (!inputHold) {
      inputHold = true;
      publishInputHold();
    }
    if (!composingEditor) inputTimer = setTimeout(() => releaseInputHold(), 500);
  }
  function onTextInput(event) {
    if (!event.isTrusted) return;
    const editor = textEditor(event.target);
    if (!editor) return;
    if (event.isComposing) composingEditor = editor;
    holdInput(editor);
  }
  function onTextKey(event) {
    if (
      event.isTrusted &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.isComposing ||
        event.key?.length === 1 ||
        [
          'Backspace',
          'Delete',
          'Enter',
          'Home',
          'End',
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown'
        ].includes(event.key))
    )
      onTextInput(event);
  }
  function onCompositionStart(event) {
    if (!event.isTrusted) return;
    const editor = textEditor(event.target);
    if (!editor) return;
    composingEditor = editor;
    holdInput(editor);
  }
  function onCompositionEnd(event) {
    if (event.target !== composingEditor) return;
    composingEditor = null;
    if (activeEditor?.isConnected) holdInput(activeEditor);
    else releaseInputHold();
  }
  function onEditorFocusOut(event) {
    if (event.target === activeEditor) releaseInputHold();
  }
  const releaseForWindow = () => releaseInputHold();
  document.addEventListener('beforeinput', onTextInput, true);
  document.addEventListener('input', onTextInput, true);
  document.addEventListener('keydown', onTextKey, true);
  document.addEventListener('compositionstart', onCompositionStart, true);
  document.addEventListener('compositionend', onCompositionEnd, true);
  document.addEventListener('focusout', onEditorFocusOut, true);
  window.addEventListener('blur', releaseForWindow);
  const inputObserver = new MutationObserver(() => {
    if (inputHold && !activeEditor?.isConnected) releaseInputHold();
  });
  inputObserver.observe(document.body, { childList: true, subtree: true });
  function close() {
    dialog?.close();
    dialog?.remove();
    dialog = null;
  }
  function open() {
    if (dialog) {
      dialog.showModal();
      return;
    }
    dialog = document.createElement('dialog');
    dialog.className = 'garden-comfort';
    dialog.setAttribute('aria-label', '阅读与护眼');
    dialog.innerHTML = `
      <h2>阅读与护眼</h2>
      <p>调整页面色温和亮度，长时间创作更舒适。</p>
      <label>暖色强度<input data-access-view id="garden-warm" type="range" min="0" max="0.17" step="0.01"></label>
      <label>柔和亮度<input data-access-view id="garden-dim" type="range" min="0" max="0.25" step="0.01"></label>
      <label class="inline-check"><input data-access-view id="garden-breaks" type="checkbox">每 45 分钟提醒稍作休息</label>
      <div class="actions"><button data-access-view id="garden-focus">专注阅读</button><button data-access-view id="garden-close" class="primary">完成</button></div>`;
    document.body.append(dialog);
    dialog.showModal();
    for (const name of ['warm', 'dim', 'breaks']) {
      const input = dialog.querySelector('#garden-' + name);
      if (input.type === 'checkbox') input.checked = prefs[name];
      else input.value = prefs[name];
      input.oninput = () => {
        prefs[name] = input.type === 'checkbox' ? input.checked : Number(input.value);
        apply();
        try {
          (window.SJLocalStorage || localStorage).setItem(key, JSON.stringify(prefs));
        } catch {}
      };
    }
    dialog.querySelector('#garden-close').onclick = close;
    dialog.addEventListener('cancel', close);
    dialog.querySelector('#garden-focus').onclick = () => {
      close();
      document.body.classList.add('garden-focus');
      window.SJVoice?.stop?.();
    };
    window.SJAccess?.paint?.();
  }
  document.getElementById('garden-comfort-toggle')?.addEventListener('click', open);
  let voiceReturnRoute = '';
  async function openVoiceSettings() {
    try {
      if (typeof navigate !== 'function') throw Error('请从设置 / 模型 API打开语音设置。');
      if (typeof route !== 'string' || route !== 'settings') {
        voiceReturnRoute = typeof route === 'string' ? route : 'home';
        await navigate('settings');
      }
      const panel = document.getElementById('dialogue-settings');
      if (!panel) throw Error('语音设置尚未加载，请重试。');
      const editor = document.getElementById('studio-model-editor');
      if (editor && !editor.hidden)
        editor.querySelector('[data-connection-action="back"]')?.click();
      (document.getElementById('settings-tab-api') || document.getElementById('settings-tab-models'))?.click();
      document.getElementById('studio-model-tab-voice')?.click();
      if (!panel.querySelector('[data-return-to-conversation]')) {
        const back = document.createElement('button');
        back.type = 'button';
        back.dataset.returnToConversation = '';
        back.dataset.accessView = '';
        back.textContent = '返回刚才对话';
        back.onclick = async () => {
          try {
            await navigate(voiceReturnRoute || 'home');
            if (typeof setAssistantExpanded === 'function') setAssistantExpanded(true);
            document.getElementById('assistant-input')?.focus();
          } catch (error) {
            if (typeof toast === 'function') toast(error.message, true);
          }
        };
        panel.prepend(back);
      }
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      panel.tabIndex = -1;
      panel.focus({ preventScroll: true });
    } catch (error) {
      if (typeof toast === 'function') toast(error.message || '语音设置未能打开。', true);
    }
  }
  function sync(next) {
    document.body.classList.toggle('garden-home', next === 'home');
    document.body.classList.add('garden-scene');
  }
  document.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-garden-comfort')) open();
    else if (button.hasAttribute('data-garden-chat')) {
      if (typeof setAssistantExpanded === 'function') {
        setAssistantExpanded(true);
        document.getElementById('assistant-input')?.focus();
      }
    } else if (button.hasAttribute('data-garden-writing')) {
      if (typeof navigate === 'function')
        void navigate(typeof project !== 'undefined' && project ? 'overview' : 'novel-start').catch(
          fail
        );
    } else if (button.hasAttribute('data-garden-voice')) void openVoiceSettings();
    else if (button.hasAttribute('data-garden-release')) {
      const panel = document.createElement('dialog');
      panel.className = 'garden-release-dialog';
      panel.setAttribute('aria-label', '更新与完善记录');
      panel.innerHTML =
        '<button data-access-view class="garden-release-close">关闭</button>' + releaseMarkup();
      panel.querySelector('button').onclick = () => panel.close();
      panel.addEventListener('close', () => panel.remove());
      document.body.append(panel);
      panel.showModal();
      void refreshPublicRelease(panel);
    }
  });
  const exit = document.createElement('button');
  exit.id = 'garden-focus-exit';
  exit.dataset.accessView = '';
  exit.textContent = '退出专注 · Esc';
  document.body.append(exit);
  function focusExit() {
    document.body.classList.remove('garden-focus');
  }
  exit.onclick = focusExit;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') focusExit();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      reminderAt = Date.now();
      releaseInputHold();
    }
  });
  const timer = setInterval(() => {
    if (prefs.breaks && !document.hidden && Date.now() - reminderAt > 45 * 60000) {
      reminderAt = Date.now();
      if (typeof toast === 'function') toast('已经专注了一阵子，看看远处、活动一下吧。');
    }
  }, 30000);
  window.addEventListener(
    'pagehide',
    () => {
      disposed = true;
      releaseInputHold();
      inputObserver.disconnect();
      for (const [name, handler] of [
        ['beforeinput', onTextInput],
        ['input', onTextInput],
        ['keydown', onTextKey],
        ['compositionstart', onCompositionStart],
        ['compositionend', onCompositionEnd],
        ['focusout', onEditorFocusOut]
      ])
        document.removeEventListener(name, handler, true);
      window.removeEventListener('blur', releaseForWindow);
      clearInterval(timer);
    },
    { once: true }
  );
  apply();
  window.SJGarden = { open, sync, getPreferences: () => ({ ...prefs }) };
  sync(typeof route === 'string' ? route : 'home');
})();
