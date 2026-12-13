(function () {
  'use strict';

  const key = 'reignix.assistant.layout';
  const storage = window.SJLocalStorage || window.localStorage;
  const root = document.documentElement;
  const sizes = {
    width: { property: '--assistant-resized-width', min: 300, max: 720 },
    sideInput: { property: '--assistant-resized-side-input', min: 40, max: 420 },
    record: { property: '--assistant-resized-record', min: 40, max: 360 },
    homeInput: { property: '--assistant-resized-home-input', min: 48, max: 360 }
  };
  const preferred = {};
  const selector = '[data-assistant-resize]';
  const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)));
  let drag;

  try {
    const saved = JSON.parse(storage.getItem(key) || '{}');
    for (const [name, { property, min, max }] of Object.entries(sizes)) {
      if (!Number.isFinite(saved?.[name])) continue;
      preferred[name] = clamp(saved[name], min, max);
      root.style.setProperty(property, `${preferred[name]}px`);
    }
  } catch {
    // Older or invalid settings use the layout defaults.
  }

  function limits(handle) {
    const name = handle.dataset.assistantResize;
    const size = sizes[name];
    const horizontal = name === 'width';
    let available = horizontal
      ? innerWidth * (innerWidth <= 1250 ? 0.9 : 0.55)
      : (window.visualViewport?.height ?? innerHeight) * (name === 'sideInput' ? 0.32 : 0.27);
    if (name === 'record' || name === 'sideInput') {
      // Keep the conversation readable even with settings and a tall composer open.
      const transcript = document.getElementById('assistant-transcript');
      if (transcript?.clientHeight) {
        const pane = document.getElementById(handle.getAttribute('aria-controls'));
        available = Math.min(available, pane.getBoundingClientRect().height + transcript.clientHeight - 64);
      }
    }
    const viewportLimit = horizontal ? available : Math.max(size.min, available);
    const max = Math.floor(Math.min(size.max, viewportLimit));
    const min = Math.min(size.min, max);
    return { ...size, horizontal, min, max };
  }

  function updateAccessibleValue(handle, { min, max }, value) {
    handle.setAttribute('aria-valuemin', min);
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', value);
    handle.setAttribute('aria-valuetext', `${value} 像素`);
  }

  function current(handle, { horizontal, min, max }) {
    const rect = document
      .getElementById(handle.getAttribute('aria-controls'))
      .getBoundingClientRect();
    return clamp(horizontal ? rect.width : rect.height, min, max);
  }

  function apply(handle, size, value) {
    root.style.setProperty(size.property, `${value}px`);
    updateAccessibleValue(handle, size, value);
  }

  function save(handle, value) {
    preferred[handle.dataset.assistantResize] = value;
    try {
      storage.setItem(key, JSON.stringify(preferred));
    } catch {
      // The current window still uses the selected dimensions.
    }
  }

  function sync(handle) {
    const size = limits(handle);
    updateAccessibleValue(handle, size, current(handle, size));
  }

  document.addEventListener('focusin', (event) => {
    if (event.target.matches(selector)) sync(event.target);
  });
  window.addEventListener('resize', () => {
    const handle = document.activeElement;
    if (handle?.matches(selector)) sync(handle);
  });

  document.addEventListener('keydown', (event) => {
    const handle = event.target.closest(selector);
    if (!handle || event.altKey || event.ctrlKey || event.metaKey) return;
    const size = limits(handle);
    const dockLeft = size.horizontal && document.body.classList.contains('moli-harness-dock-left');
    const grow = size.horizontal ? (dockLeft ? 'ArrowRight' : 'ArrowLeft') : 'ArrowUp';
    const shrink = size.horizontal ? (dockLeft ? 'ArrowLeft' : 'ArrowRight') : 'ArrowDown';
    const start = current(handle, size);
    let next;
    if (event.key === grow) next = start + 16;
    else if (event.key === shrink) next = start - 16;
    else if (event.key === 'Home') next = size.min;
    else if (event.key === 'End') next = size.max;
    else return;
    event.preventDefault();
    next = clamp(next, size.min, size.max);
    if (next === start) return;
    apply(handle, size, next);
    save(handle, next);
  });

  document.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest(selector);
    if (!handle || drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const size = limits(handle);
    const start = current(handle, size);
    drag = {
      handle,
      size,
      start,
      value: start,
      pointerId: event.pointerId,
      origin: size.horizontal ? event.clientX : event.clientY
    };
    handle.setPointerCapture(event.pointerId);
    handle.setAttribute('data-dragging', '');
  });

  function resizeToPointer(event) {
    if (event.pointerId !== drag?.pointerId) return;
    const { size, start, origin, handle } = drag;
    const position = size.horizontal ? event.clientX : event.clientY;
    const dockLeft = size.horizontal && document.body.classList.contains('moli-harness-dock-left');
    const delta = dockLeft ? position - origin : origin - position;
    const next = clamp(start + delta, size.min, size.max);
    if (next === drag.value) return;
    drag.value = next;
    apply(handle, size, next);
  }

  document.addEventListener('pointermove', resizeToPointer);

  function finishDrag(event) {
    if (event.pointerId !== drag?.pointerId) return;
    // The release can carry the final position even if no move was delivered.
    if (event.type === 'pointerup') resizeToPointer(event);
    const { handle, size, start, value } = drag;
    drag = null;
    handle.removeAttribute('data-dragging');
    if (event.type === 'pointerup' && value !== start) {
      save(handle, value);
    } else {
      const previous = preferred[handle.dataset.assistantResize];
      if (previous === undefined) root.style.removeProperty(size.property);
      else root.style.setProperty(size.property, `${previous}px`);
      if (handle.isConnected) sync(handle);
    }
  }

  document.addEventListener('pointerup', finishDrag);
  document.addEventListener('pointercancel', finishDrag);
  document.addEventListener('lostpointercapture', finishDrag);
})();
