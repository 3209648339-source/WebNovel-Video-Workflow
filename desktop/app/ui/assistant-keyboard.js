(function (global) {
  'use strict';
  const storage = global.SJLocalStorage || global.localStorage;
  const key = 'reignix.assistant.enter-send';
  const selector = '[data-assistant-enter-send]';
  let enabled = true;
  try {
    enabled = storage.getItem(key) !== 'false';
  } catch {}

  function syncButtons() {
    for (const button of document.querySelectorAll(selector)) {
      button.setAttribute('aria-pressed', String(enabled));
      button.title = enabled ? '回车发送，Shift + 回车换行' : '回车换行，点击发送按钮提交';
    }
  }

  document.addEventListener('click', (event) => {
    if (!event.target.closest?.(selector)) return;
    enabled = !enabled;
    try {
      storage.setItem(key, String(enabled));
    } catch {}
    syncButtons();
  });

  function bind(input, send, queue) {
    syncButtons();
    let composing = false;
    input.addEventListener('compositionstart', () => {
      composing = true;
    });
    input.addEventListener('compositionend', () => {
      composing = false;
    });
    input.addEventListener('keydown', (event) => {
      if (
        !enabled ||
        input.readOnly ||
        input.disabled ||
        event.defaultPrevented ||
        event.key !== 'Enter' ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        composing ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      const action = queue.hidden ? send : queue;
      if (!action.hidden && !action.disabled) action.click();
    });
  }

  global.SJAssistantKeyboard = { bind };
})(window);
