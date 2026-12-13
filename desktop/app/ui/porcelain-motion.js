(function () {
  'use strict';

  const desktop = document.querySelector('.reignix-desktop');
  const workspace = document.getElementById('main');
  const rail = document.getElementById('assistant-rail');
  const toast = document.getElementById('toast');
  if (!desktop || !workspace || !rail) return;

  const preference = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const active = new Map();
  const eased = 'cubic-bezier(.18, .86, .28, 1)';
  const movement = {
    page: { duration: 210, opacity: 0.72, offset: '0 7px' },
    panel: { duration: 210, opacity: 0.78, offset: '10px 0' },
    selection: { duration: 120, opacity: 0.65 },
    status: { duration: 164, opacity: 0.65, offset: '0 4px' }
  };

  function animate(node, kind) {
    if (!node?.getClientRects().length) return;
    active.get(node)?.cancel();
    const effect = movement[kind];
    const from = preference.matches ? { opacity: 0.91 } : { opacity: effect.opacity };
    const to = { opacity: 1 };
    if (effect.offset && !preference.matches) {
      from.translate = effect.offset;
      to.translate = '0 0';
    }
    const animation = node.animate([from, to], {
      duration: preference.matches ? 75 : effect.duration,
      easing: eased
    });
    active.set(node, animation);
    const clear = () => {
      if (active.get(node) === animation) active.delete(node);
    };
    animation.addEventListener('finish', clear, { once: true });
    animation.addEventListener('cancel', clear, { once: true });
  }

  function readWorkspace() {
    return {
      route,
      projectId: project?.id,
      localTab: workspace.querySelector('.lfw-tabs [aria-current="page"]')?.textContent,
      material: workspace.querySelector('.lfw-material-title')?.textContent,
      status: workspace.querySelector('[data-plan-status], [data-batch-status]')?.textContent,
      railOpen: !desktop.classList.contains('garden-focus') && assistantIsExpanded()
    };
  }

  let previous = readWorkspace();
  let scheduled = false;

  function inspect() {
    scheduled = false;
    const next = readWorkspace();
    if (next.route !== previous.route || next.projectId !== previous.projectId) {
      animate(workspace, 'page');
      animate(document.querySelector('#nav button.active'), 'selection');
    } else if (next.localTab !== previous.localTab || next.material !== previous.material) {
      animate(workspace.querySelector('.lfw-body'), 'page');
    } else if (next.status && next.status !== previous.status) {
      animate(workspace.querySelector('[data-plan-status], [data-batch-status]'), 'status');
    }
    if (!previous.railOpen && next.railOpen) animate(rail, 'panel');
    previous = next;
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(inspect);
  }

  function syncPreference() {
    for (const animation of active.values()) animation.cancel();
    active.clear();
    desktop.dataset.porcelainMotion = preference.matches ? 'reduced' : 'full';
  }

  syncPreference();
  preference.addEventListener('change', syncPreference);
  new MutationObserver(schedule).observe(workspace, {
    childList: true,
    subtree: true,
    characterData: true
  });
  new MutationObserver(schedule).observe(desktop, { attributes: true, attributeFilter: ['class'] });
  new MutationObserver((records) => {
    for (const { target, attributeName, oldValue } of records) {
      if (
        oldValue !== 'true' &&
        target.matches('button') &&
        target.getAttribute(attributeName) === 'true'
      )
        animate(target, 'selection');
    }
  }).observe(desktop, {
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: ['aria-selected', 'aria-pressed']
  });
  if (toast) {
    new MutationObserver(() => {
      if (!toast.hidden && toast.textContent) animate(toast, 'status');
    }).observe(toast, { attributes: true, attributeFilter: ['hidden'], childList: true });
  }
})();
