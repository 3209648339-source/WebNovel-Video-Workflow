(function () {
  'use strict';

  const desktop = document.querySelector('[data-desktop-theme="opal"]');
  const toolbar = desktop?.querySelector('.shell > .topbar');
  if (!toolbar) return;

  new ResizeObserver(([entry]) => {
    const height = entry.borderBoxSize[0].blockSize;
    toolbar.parentElement.style.setProperty('--opal-toolbar-height', `${height}px`);
  }).observe(toolbar);

  const preferences = matchMedia(
    '(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active)'
  );
  const surfaces = '.home-composer, .release-entry summary, .sidebar button[data-route]';
  let surface = null;
  let frame = 0;
  let x = 0;
  let y = 0;

  function clearLight() {
    surface?.removeAttribute('data-lit');
    surface = null;
    cancelAnimationFrame(frame);
    frame = 0;
  }

  function drawLight() {
    frame = 0;
    if (!surface?.isConnected) return;
    const rect = surface.getBoundingClientRect();
    surface.style.setProperty('--opal-light-x', `${x - rect.left}px`);
    surface.style.setProperty('--opal-light-y', `${y - rect.top}px`);
    surface.setAttribute('data-lit', '');
  }

  desktop.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType !== 'mouse' || preferences.matches) return;
      const next = event.target.closest(surfaces);
      if (surface !== next) {
        clearLight();
        surface = next;
        surface?.classList.add('opal-glint');
      }
      if (!surface) return;
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(drawLight);
    },
    { passive: true }
  );
  desktop.addEventListener('pointerleave', clearLight);
  desktop.addEventListener('scroll', clearLight, { capture: true, passive: true });
  window.addEventListener('blur', clearLight);
  preferences.addEventListener('change', clearLight);
})();
