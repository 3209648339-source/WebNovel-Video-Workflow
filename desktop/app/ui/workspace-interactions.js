/* Visual feedback driven exclusively by the original controls' rendered state.
   Navigation, selection, history and all commands belong to the native app. */
(() => {
  'use strict';
  const desktop = document.body;
  const workspace = document.getElementById('main');
  const nav = document.getElementById('nav');
  if (!desktop || !workspace || !nav) return;

  const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const activeAnimations = new Set();
  const departmentForGroup = {
    intel: 'research', long: 'writing', text: 'writing', scripts: 'script',
    production: 'production', editing: 'editing'
  };
  const departmentForPage = {
    assets: 'library', dissections: 'library', projects: 'collection', exports: 'collection',
    'interactive-story': 'script'
  };
  function syncInk() {
    const entry = desktop.querySelector('.top-actions [data-route][aria-current="page"], .sidebar [data-route][aria-current="page"]');
    const department = departmentForPage[entry?.dataset.route] ||
      departmentForGroup[entry?.closest('[data-nav-group]')?.dataset.navGroup] || 'studio';
    if (desktop.dataset.rxDepartment !== department) desktop.dataset.rxDepartment = department;
  }

  function respond(node, frames, duration = 190) {
    if (!node?.getClientRects().length || reduce.matches || desktop.classList.contains('garden-focus')) return;
    const animation = node.animate(frames, { duration, easing: 'cubic-bezier(.2,.8,.3,1)' });
    activeAnimations.add(animation);
    const release = () => activeAnimations.delete(animation);
    animation.addEventListener('finish', release, { once: true });
    animation.addEventListener('cancel', release, { once: true });
  }
  function stop() {
    for (const animation of activeAnimations) animation.cancel();
    activeAnimations.clear();
  }
  reduce.addEventListener('change', stop);
  const navState = new MutationObserver(syncInk);
  navState.observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] });
  for (const container of desktop.querySelectorAll('.sidebar-account, .top-actions')) {
    navState.observe(container, { attributes: true, subtree: true, attributeFilter: ['aria-current'] });
  }
  syncInk();

  // A book/scene selection can replace both columns with new DOM nodes.
  // Compare a rendered identifier, so a refresh of the same row stays quiet.
  const selectors = [
    '.lib-work.is-active',
    '.lib-bucket.is-active',
    '.id-scene[aria-pressed="true"]',
    '.video-timeline [data-edit-action="select"][aria-pressed="true"]',
    '.video-timeline [data-edit-action="shot"][aria-pressed="true"]'
  ];
  const tracked = new Map();
  let previousStages = new Map();
  let previousContext = '';
  let frame = 0;
  function inspect() {
    frame = 0;
    const currentPage = nav.querySelector('[aria-current="page"]')?.dataset.route || '';
    const context = currentPage + '/' + (document.getElementById('project-select')?.value || '');
    if (context !== previousContext) { tracked.clear(); previousStages.clear(); }
    previousContext = context;
    const highlight = getComputedStyle(desktop).getPropertyValue('--rx-rim').trim();
    for (const selector of selectors) {
      const selected = workspace.querySelector(selector);
      if (!selected) { tracked.delete(selector); continue; }
      const position = Array.prototype.indexOf.call(selected.parentElement.children, selected);
      const identity = selected.dataset.value || (position + '/' + (
        selected.querySelector('strong')?.textContent || selected.firstChild?.textContent || ''
      ));
      if (tracked.has(selector) && tracked.get(selector) !== identity && highlight) {
        respond(selected, [
          { outline: '2px solid var(--rx-rim)', outlineOffset: '2px' },
          { outline: '2px solid transparent', outlineOffset: '0px' }
        ], 260);
      }
      tracked.set(selector, identity);
    }
    const nextStages = new Map();
    for (const stage of workspace.querySelectorAll('.lfw-stage[data-stage]')) {
      const id = stage.dataset.stage;
      const done = stage.classList.contains('is-done');
      if (done && previousStages.get(id) === false) {
        respond(stage.querySelector('.lfw-stage-no'), [
          { scale: '.88', opacity: .7 }, { scale: '1.1', offset: .55 }, { scale: '1', opacity: 1 }
        ], 250);
      }
      nextStages.set(id, done);
    }
    previousStages = nextStages;
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(inspect); }

  // Skip text-entry and playback updates. Only a changed list or workbench
  // can have published a new selection or stage result.
  const region = '.lib-works, .lib-buckets, .id-side, .video-timeline, .lfw-stages, .lfw-stage';
  const structural = new MutationObserver(records => {
    for (const change of records) {
      const target = change.target;
      if (target === workspace || target.closest?.(region)) { schedule(); break; }
      if (change.type === 'childList' && [...change.addedNodes].some(node =>
        node.nodeType === 1 && (node.matches(region) || node.querySelector(region)))) {
        schedule(); break;
      }
    }
  });
  structural.observe(workspace, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'class']
  });
  inspect();

  desktop.addEventListener('click', event => {
    const summary = event.target.closest?.('summary');
    if (!summary || !summary.closest('#nav, #main, #modal') || summary.parentElement.open) return;
    const details = summary.parentElement;
    requestAnimationFrame(() => {
      const content = summary.nextElementSibling;
      if (details.open && content && content.tagName !== 'DIALOG') {
        respond(content, [{ opacity: .76, translate: '0 -3px' }, { opacity: 1, translate: '0 0' }], 150);
      }
    });
  }, { capture: true, passive: true });
})();
