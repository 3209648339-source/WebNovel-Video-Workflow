/** Illustrated companion. Three registered facial poses, subtle anchored deformation.
 * No remote assets, fabricated speech, or whole-body bobbing. Display refresh is rAF (60Hz target).
 */
export async function createAvatar({
  canvas,
  view = 'full',
  onReady = () => {},
  onError = () => {}
} = {}) {
  if (!canvas) throw Error('需要角色画布');
  const ctx = canvas.getContext('2d', { alpha: true, willReadFrequently: true });
  const atlas = new Image();
  atlas.src = new URL('./companion-assets/dafeiyu-expressions.png', import.meta.url).href;
  try {
    await atlas.decode();
  } catch (e) {
    onError(e);
    throw e;
  }
  let mode = view,
    state = 'idle',
    motion = true,
    visible = true,
    paused = false,
    disposed = false,
    raf = 0,
    t = 0,
    last = 0,
    nextFrame = 0,
    audio = 0,
    mouth = 0,
    pointer = 0,
    blink = 0,
    nextBlink = performance.now() + 2100,
    blinkStart = -Infinity,
    frames = 0,
    layout;
  const cell = atlas.width / 3;
  // Measured in the registered 724 px expression cell: the open mouth occupies
  // x370..396/y278..293. Keep the patch away from the eyes and follow the exact
  // same deformation as the source band rather than sticking it to the canvas.
  const mouthRegion = { x: 383 / 724, y: 286 / 724, rx: 24 / 724, ry: 18 / 724 };
  const eyeRegions = [
    { x: 331 / 724, y: 235 / 724, rx: 45 / 724, ry: 44 / 724 },
    { x: 424 / 724, y: 231 / 724, rx: 46 / 724, ry: 46 / 724 }
  ];
  const size = () => {
    const r = canvas.getBoundingClientRect(),
      d = Math.min(devicePixelRatio || 1, 2);
    if (!r.width || !r.height) return;
    const w = Math.round(r.width * d),
      h = Math.round(r.height * d);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const side = mode === 'portrait' ? Math.min(w * 1.18, h * 1.48) : Math.min(w, h);
    layout = { w, h, side, x: (w - side) / 2, y: mode === 'portrait' ? h * 0.02 : (h - side) / 2 };
  };
  const geometry = (fraction, seconds) => {
    const { side, x, y } = layout,
      unit = side / cell;
    const head = motion ? Math.sin(seconds * 0.85) * 1.7 + pointer * 0.65 : 0,
      breath = motion ? Math.sin(seconds * 1.65) * 0.003 : 0;
    const tilt = motion
      ? state === 'thinking'
        ? 1.7
        : state === 'success'
          ? Math.sin(seconds * 3) * 1.1
          : 0
      : 0;
    const sway = (head + tilt) * Math.pow(1 - fraction, 2) * unit * 3,
      dw = side * (1 + breath * Math.sin(Math.PI * fraction));
    return { x: x + (side - dw) / 2 + sway, y: y + side * fraction, width: dw, unit };
  };
  const draw = (frame, opacity, seconds, top = 0, bottom = 1) => {
    if (!opacity || !layout) return;
    const { side, x, y } = layout;
    ctx.globalAlpha = opacity;
    if (motion) {
      // Skip rows that cannot intersect the eye or mouth clip. Wider bands
      // retain the anchored deformation with half the idle draw calls.
      const bandSize = 8;
      const first = Math.max(0, Math.floor((top * cell - 2) / bandSize) * bandSize);
      const end = Math.min(cell, bottom * cell + 2);
      for (let sy = first; sy < end; sy += bandSize) {
        const band = Math.min(bandSize, cell - sy);
        const g = geometry(sy / cell, seconds);
        ctx.drawImage(atlas, frame * cell, sy, cell, band, g.x, g.y, g.width, band * g.unit + 0.4);
      }
    } else {
      ctx.drawImage(atlas, frame * cell, 0, cell, cell, x, y, side, side);
    }
    ctx.globalAlpha = 1;
  };
  const patch = (frame, opacity, regions) => {
    ctx.save();
    ctx.beginPath();
    let top = 1;
    let bottom = 0;
    for (const region of regions) {
      const g = geometry(region.y, t),
        x = g.x + g.width * region.x,
        y = g.y,
        rx = g.width * region.rx,
        ry = layout.side * region.ry;
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.closePath();
      top = Math.min(top, region.y - region.ry);
      bottom = Math.max(bottom, region.y + region.ry);
    }
    ctx.clip();
    draw(frame, opacity, t, top, bottom);
    ctx.restore();
  };
  const paint = (now) => {
    raf = 0;
    if (disposed || !visible || paused) return;
    // rAF follows the monitor (this workstation is 240 Hz), not a fixed 60 Hz.
    // Accumulate a 60 Hz deadline so 120/144/240 Hz displays do not waste CPU or
    // accidentally fall to 48 Hz when intervals are not evenly divisible.
    if (nextFrame && now + 0.25 < nextFrame) {
      raf = requestAnimationFrame(paint);
      return;
    }
    nextFrame = (nextFrame || now) + 1000 / 60;
    if (nextFrame < now) nextFrame = now + 1000 / 60;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
    last = now;
    t += dt;
    if (!layout) size();
    if (!layout) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (motion && now >= nextBlink) {
      blinkStart = now;
      nextBlink = now + 3200 + Math.random() * 2400;
    }
    const elapsed = now - blinkStart;
    blink = motion && elapsed >= 0 && elapsed < 180 ? Math.sin((Math.PI * elapsed) / 180) : 0;
    const target = Math.max(0, Math.min(1, audio));
    mouth += (target - mouth) * Math.min(1, dt * 22);
    draw(0, 1, t);
    if (blink > 0.01) patch(1, blink, eyeRegions);
    if (mouth > 0.035) {
      // Replace only the registered lower-face region, never the body or eyes.
      patch(2, Math.min(1, mouth * 2.5), [mouthRegion]);
    }
    frames++;
    if (motion || audio > 0.01 || mouth > 0.01) raf = requestAnimationFrame(paint);
  };
  const wake = () => {
    if (!disposed && visible && !paused && !raf) {
      last = 0;
      nextFrame = 0;
      raf = requestAnimationFrame(paint);
    }
  };
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    last = 0;
    nextFrame = 0;
  };
  const ro = new ResizeObserver(() => {
    size();
    wake();
  });
  ro.observe(canvas);
  const gaze = (e) => {
    const r = canvas.getBoundingClientRect();
    pointer = Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / Math.max(r.width, 1)));
  };
  canvas.addEventListener('pointermove', gaze);
  const instance = {
    ready: true,
    setState(value) {
      state = typeof value === 'string' ? value : value?.phase || state;
      if (typeof value?.audioLevel === 'number')
        audio = Number.isFinite(value.audioLevel) ? Math.max(0, Math.min(1, value.audioLevel)) : 0;
      wake();
    },
    setAudioLevel(value) {
      audio = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
      wake();
    },
    resize() {
      size();
      wake();
    },
    hitTest(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      const x = Math.floor(((clientX - r.left) * canvas.width) / r.width),
        y = Math.floor(((clientY - r.top) * canvas.height) / r.height);
      if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false;
      try {
        return ctx.getImageData(x, y, 1, 1).data[3] > 40;
      } catch {
        return false;
      }
    },
    setView(value) {
      mode = value;
      size();
      wake();
    },
    setPaused(value) {
      paused = !!value;
      paused ? stop() : wake();
    },
    setVisible(value) {
      visible = !!value;
      visible ? wake() : stop();
    },
    setMotionEnabled(value) {
      const next = !!value;
      if (next === motion) return;
      motion = next;
      stop();
      wake();
    },
    getState() {
      return {
        phase: state,
        view: mode,
        motionEnabled: motion,
        visible,
        frames,
        audioLevel: audio,
        mouthLevel: mouth,
        mouthRegion,
        renderer: 'illustrated-canvas',
        targetFps: 60
      };
    },
    dispose() {
      disposed = true;
      stop();
      ro.disconnect();
      canvas.removeEventListener('pointermove', gaze);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
  };
  size();
  wake();
  onReady(instance);
  return instance;
}
