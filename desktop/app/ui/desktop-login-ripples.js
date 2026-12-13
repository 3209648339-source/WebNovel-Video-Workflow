(function () {
  'use strict';
  const surface = document.getElementById('desktop-auth');
  if (!surface) return;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)');
  const waves = [];
  const lifetime = 1665;
  let canvas, context, frame;

  function clear() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    waves.length = 0;
    canvas?.remove();
    canvas = context = null;
  }

  function ring(x, y, radius, color, alpha, width) {
    context.strokeStyle = `rgba(${color},${alpha})`;
    context.lineWidth = width;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.stroke();
  }

  function draw(now) {
    frame = 0;
    while (waves.length && now - waves[0].start >= lifetime) waves.shift();
    if (!waves.length || !canvas?.isConnected || document.hidden ||
        document.documentElement.dataset.desktopSession !== 'login' || reducedMotion.matches) {
      clear();
      return;
    }
    const dark = document.documentElement.dataset.moliTheme === 'dark';
    const edge = dark ? '56,189,248' : '79,105,172';
    const light = dark ? '174,201,255' : '76,181,234';
    context.clearRect(0, 0, canvas.width, canvas.height);
    for (const { x, y, radius, start } of waves) {
      const progress = Math.max(0, (now - start) / lifetime);
      const fade = 1.05 * (1 - progress) ** 1.55;
      const front = 8 + radius * (1 - (1 - progress) ** 2.8);
      const wash = context.createRadialGradient(x, y, Math.max(0, front - 36), x, y, front + 8);
      wash.addColorStop(0, `rgba(${light},0)`);
      wash.addColorStop(.62, `rgba(${light},${.16 * fade})`);
      wash.addColorStop(.84, `rgba(255,255,255,${.28 * fade})`);
      wash.addColorStop(1, `rgba(${edge},0)`);
      context.fillStyle = wash;
      context.beginPath();
      context.arc(x, y, front + 8, 0, Math.PI * 2);
      context.fill();
      ring(x, y, front, edge, .4 * fade, 2.3 * (1 - progress * .65));
      ring(x, y, Math.max(1, front - 3.5), '255,255,255', .62 * fade, 1.3 * (1 - progress * .5));
      if (progress > .12) {
        const p = (progress - .12) / .88;
        ring(x, y, 4 + radius * .72 * (1 - (1 - p) ** 2.5), edge, .273 * (1 - p) ** 1.7, 1.5 * (1 - p * .6));
      }
      if (progress > .26) {
        const p = (progress - .26) / .74;
        ring(x, y, 2 + radius * .44 * (1 - (1 - p) ** 2.2), light, .231 * (1 - p) ** 1.8, 1);
      }
    }
    frame = requestAnimationFrame(draw);
  }

  surface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || document.hidden || reducedMotion.matches ||
        document.documentElement.dataset.desktopSession !== 'login' ||
        event.target.closest('.login-sheet,button,input,textarea,a,select,label')) return;
    // The native caption is transparent. Waves may travel behind it, but its controls never start one.
    const captionHeight = parseFloat(getComputedStyle(surface, '::before').height) || 0;
    if (event.clientY < surface.getBoundingClientRect().top + captionHeight) return;
    if (!canvas?.isConnected) {
      clear();
      canvas = document.createElement('canvas');
      canvas.className = 'login-water';
      canvas.setAttribute('aria-hidden', 'true');
      surface.append(canvas);
      context = canvas.getContext('2d');
      if (!context) { clear(); return; }
      const bounds = canvas.getBoundingClientRect();
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(bounds.width * scale);
      canvas.height = Math.round(bounds.height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
    }
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) {
      if (!waves.length) clear();
      return;
    }
    const radius = 1.05 * Math.max(150, Math.min(340, Math.min(surface.clientWidth, surface.clientHeight) * .44));
    waves.push({ x, y, radius, start: performance.now() });
    if (waves.length > 18) waves.shift();
    if (!frame) frame = requestAnimationFrame(draw);
  }, { passive: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
  reducedMotion.addEventListener('change', () => { if (reducedMotion.matches) clear(); });
  window.addEventListener('resize', clear);
  window.addEventListener('pagehide', clear);
})();
