/** REIGNIX 桌宠 2.1 — 60fps 活体大肥鱼动画、表情叠加与动作道具特效渲染器。
 *
 * 使用 REIGNIX 原创高精立绘 `companion-assets/dafeiyu-expressions.png`（三格 724×724 表情图），
 * 以 60fps 实时分层骨骼微动 + 呼吸眨眼 + 视线跟随 + 说话口型 + 物理挤压回弹 + 14 套动作专属
 * 表情/道具/粒子特效渲染，替代僵硬的 12 帧静态占位图。
 */

const MOUTH_REGION = Object.freeze({ x: 383 / 724, y: 286 / 724, rx: 25 / 724, ry: 19 / 724 });
const EYE_REGIONS = Object.freeze([
  Object.freeze({ x: 331 / 724, y: 235 / 724, rx: 46 / 724, ry: 45 / 724 }),
  Object.freeze({ x: 424 / 724, y: 231 / 724, rx: 47 / 724, ry: 47 / 724 })
]);

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

function drawStar(ctx, x, y, r, color, alpha = 1) {
  if (alpha <= 0.01 || r <= 0.4) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rad = i % 2 === 0 ? r : r * 0.4;
    const angle = (i * Math.PI) / 4 - Math.PI / 2;
    const px = x + Math.cos(angle) * rad;
    const py = y + Math.sin(angle) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHeart(ctx, x, y, size, color, alpha = 1) {
  if (alpha <= 0.01 || size <= 0.5) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  const s = size;
  ctx.moveTo(0, s * 0.35);
  ctx.bezierCurveTo(-s, -s * 0.3, -s * 0.55, -s * 1.15, 0, -s * 0.42);
  ctx.bezierCurveTo(s * 0.55, -s * 1.15, s, -s * 0.3, 0, s * 0.35);
  ctx.fill();
  ctx.restore();
}

function drawNote(ctx, x, y, size, color, alpha = 1) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, size * 0.18);
  ctx.beginPath();
  ctx.ellipse(x, y, size * 0.36, size * 0.25, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + size * 0.3, y);
  ctx.lineTo(x + size * 0.3, y - size * 1.1);
  ctx.quadraticCurveTo(x + size * 0.9, y - size * 0.95, x + size * 0.72, y - size * 0.45);
  ctx.stroke();
  ctx.restore();
}

export function createPetStageFx({
  atlasUrl = '/companion-assets/dafeiyu-expressions.png',
  onSoundCue = () => {}
} = {}) {
  let atlas = null;
  let cell = 724;
  let loaded = false;
  let disposed = false;

  // 实时物理与微表情状态
  let pointerGazeX = 0;
  let pointerGazeY = 0;
  let smoothGazeX = 0;
  let dragTiltTarget = 0;
  let dragTilt = 0;
  let squashX = 1;
  let squashY = 1;
  let squashVx = 0;
  let squashVy = 0;
  let talkUntil = 0;
  let audioLevel = 0;
  let agentPhase = 'idle';
  let blinkStart = -9999;
  let nextBlinkAt = 2400;
  let doubleBlinkPending = false;
  let clockSec = 0;
  let lastActionId = 'idle';
  let actionAge = 0;
  let balloonPopped = false;
  let fireworkBurstMask = 0;
  let lastTypingTick = 0;
  let lastRiceTick = 0;
  let lastCx = 180;
  let lastGroundY = 250;
  let lastSide = 178;

  const particles = [];

  const ready = (async () => {
    if (typeof Image !== 'function') throw new Error('Image 不可用');
    const img = new Image();
    img.decoding = 'async';
    img.src = atlasUrl;
    if (typeof img.decode === 'function') await img.decode();
    else {
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('角色立绘加载失败'));
      });
    }
    atlas = img;
    cell = Math.floor(img.width / 3) || 724;
    loaded = true;
    return true;
  })();

  function spawnParticle(p) {
    if (particles.length >= 64) particles.shift();
    particles.push({
      x: p.x,
      y: p.y,
      vx: p.vx || 0,
      vy: p.vy || 0,
      gravity: p.gravity || 0,
      size: p.size || 5,
      color: p.color || '#67e8f9',
      kind: p.kind || 'dot',
      life: p.life || 0.9,
      maxLife: p.life || 0.9,
      text: p.text || ''
    });
  }

  function spawnBurst(cx, cy, count, palette, speedMin, speedMax, kind = 'star', gravity = 90) {
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
      const spd = speedMin + Math.random() * (speedMax - speedMin);
      spawnParticle({
        x: cx,
        y: cy,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 20,
        gravity,
        size: 3.2 + Math.random() * 3.6,
        color: palette[i % palette.length],
        kind,
        life: 0.55 + Math.random() * 0.45
      });
    }
  }

  function triggerSquash(sx, sy) {
    squashX = sx;
    squashY = sy;
    squashVx = 0;
    squashVy = 0;
  }

  function triggerLand(cx = lastCx, groundY = lastGroundY) {
    const px = Number.isFinite(cx) ? cx : lastCx;
    const py = Number.isFinite(groundY) ? groundY : lastGroundY;
    triggerSquash(1.24, 0.78);
    for (let i = 0; i < 6; i++) {
      const dir = i < 3 ? -1 : 1;
      spawnParticle({
        x: px + dir * (12 + Math.random() * 14),
        y: py - 4,
        vx: dir * (25 + Math.random() * 35),
        vy: -14 - Math.random() * 18,
        gravity: 25,
        size: 4 + Math.random() * 4,
        color: 'rgba(204, 240, 255, 0.85)',
        kind: 'puff',
        life: 0.45 + Math.random() * 0.2
      });
    }
  }

  function triggerTalk(durationMs = 1100) {
    talkUntil = Math.max(talkUntil, clockSec * 1000 + Math.max(350, durationMs));
  }

  function triggerCelebrate(cx = lastCx, cy = lastGroundY - lastSide * 0.82) {
    const px = Number.isFinite(cx) ? cx : lastCx;
    const py = Number.isFinite(cy) ? cy : lastGroundY - lastSide * 0.82;
    triggerSquash(0.92, 1.12);
    spawnBurst(px, py - 12, 14, ['#22d3ee', '#fde047', '#f472b6', '#a78bfa'], 45, 115, 'star', 110);
  }

  function setPointer(normX, normY) {
    pointerGazeX = clamp(Number(normX) || 0, -1, 1);
    pointerGazeY = clamp(Number(normY) || 0, -1, 1);
  }

  function setDragVelocity(vx) {
    dragTiltTarget = clamp(-(Number(vx) || 0) * 0.00055, -0.34, 0.34);
  }

  function setAudioLevel(level) {
    audioLevel = clamp(Number(level) || 0, 0, 1);
  }

  function setAgentPhase(phase) {
    agentPhase = String(phase || 'idle');
  }

  function drawBandChar(
    ctx,
    frameIdx,
    opacity,
    side,
    x,
    y,
    swayAmp,
    breathAmp,
    top = 0,
    bottom = 1
  ) {
    if (!atlas || opacity <= 0.01) return;
    const unit = side / cell;
    const bandSize = 10;
    const first = Math.max(0, Math.floor((top * cell - 2) / bandSize) * bandSize);
    const end = Math.min(cell, bottom * cell + 2);
    ctx.save();
    ctx.globalAlpha = clamp(opacity, 0, 1);
    for (let sy = first; sy < end; sy += bandSize) {
      const band = Math.min(bandSize, cell - sy);
      const frac = sy / cell;
      const sway = swayAmp * Math.pow(1 - frac, 2) * unit * 3.2;
      const dw = side * (1 + breathAmp * Math.sin(Math.PI * frac));
      const dx = x + (side - dw) / 2 + sway;
      const dy = y + side * frac;
      ctx.drawImage(atlas, frameIdx * cell, sy, cell, band, dx, dy, dw, band * unit + 0.45);
    }
    ctx.restore();
  }

  function patchRegion(ctx, frameIdx, opacity, regions, side, x, y, swayAmp, breathAmp) {
    if (!atlas || opacity <= 0.01) return;
    const unit = side / cell;
    ctx.save();
    ctx.beginPath();
    let top = 1;
    let bottom = 0;
    for (const r of regions) {
      const frac = r.y;
      const sway = swayAmp * Math.pow(1 - frac, 2) * unit * 3.2;
      const dw = side * (1 + breathAmp * Math.sin(Math.PI * frac));
      const gx = x + (side - dw) / 2 + sway + dw * r.x;
      const gy = y + side * frac;
      const rx = dw * r.rx;
      const ry = side * r.ry;
      ctx.moveTo(gx + rx, gy);
      ctx.ellipse(gx, gy, rx, ry, 0, 0, Math.PI * 2);
      ctx.closePath();
      top = Math.min(top, r.y - r.ry);
      bottom = Math.max(bottom, r.y + r.ry);
    }
    ctx.clip();
    drawBandChar(ctx, frameIdx, opacity, side, x, y, swayAmp, breathAmp, top, bottom);
    ctx.restore();
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  function renderParticles(ctx) {
    for (const p of particles) {
      const ratio = clamp(p.life / p.maxLife, 0, 1);
      const alpha = ratio < 0.25 ? ratio * 4 : Math.min(1, (1 - ratio) * 5 + 0.35) * ratio;
      if (p.kind === 'star') {
        drawStar(ctx, p.x, p.y, p.size * (0.6 + 0.4 * ratio), p.color, alpha);
      } else if (p.kind === 'heart') {
        drawHeart(ctx, p.x, p.y, p.size * (0.7 + 0.3 * ratio), p.color, alpha);
      } else if (p.kind === 'note') {
        drawNote(ctx, p.x, p.y, p.size * 1.4, p.color, alpha);
      } else if (p.kind === 'puff') {
        ctx.save();
        ctx.globalAlpha = alpha * 0.72;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1.25 - 0.35 * ratio), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.kind === 'bubble') {
        ctx.save();
        ctx.globalAlpha = alpha * 0.85;
        ctx.strokeStyle = p.color;
        ctx.fillStyle = 'rgba(165, 243, 252, 0.22)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.beginPath();
        ctx.arc(p.x - p.size * 0.3, p.y - p.size * 0.3, Math.max(1, p.size * 0.24), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (p.kind === 'text') {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = `700 ${Math.round(p.size)}px "Segoe UI", "KaiTi", sans-serif`;
        ctx.fillStyle = p.color;
        ctx.textAlign = 'center';
        ctx.fillText(p.text, p.x, p.y);
        ctx.restore();
      } else {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * ratio, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  function drawLaptopProp(ctx, cx, groundY, side, t) {
    const w = side * 0.34;
    const h = side * 0.2;
    const bx = cx - w * 0.5;
    const by = groundY - side * 0.34;
    const bob = Math.sin(t * 28) * 1.4;
    ctx.save();
    // 屏幕柔和蓝青反光光晕
    const glow = ctx.createRadialGradient(cx, by + h * 0.25, 2, cx, by + h * 0.25, w * 0.95);
    glow.addColorStop(0, 'rgba(34, 211, 238, 0.32)');
    glow.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, by + h * 0.25, w * 0.95, 0, Math.PI * 2);
    ctx.fill();

    // 笔记本背盖（圆润深蓝玻璃感）
    ctx.translate(0, bob);
    ctx.fillStyle = '#0f2347';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(bx, by, w, h * 0.8, 6);
    ctx.fill();
    ctx.stroke();

    // 背盖小鲸鱼/星芒徽章
    drawStar(ctx, cx, by + h * 0.4, Math.max(3.5, side * 0.032), '#67e8f9', 0.95);

    // 底座键盘边
    ctx.fillStyle = '#1e3a6d';
    ctx.beginPath();
    ctx.roundRect(bx - w * 0.1, by + h * 0.76, w * 1.2, h * 0.22, 4);
    ctx.fill();
    ctx.stroke();

    // 屏幕上方飘起的全息文字光条
    for (let i = 0; i < 3; i++) {
      const phase = (t * 1.8 + i * 0.33) % 1;
      const ly = by - 8 - phase * (side * 0.22);
      const lw = w * (0.38 + (i % 2) * 0.22);
      ctx.globalAlpha = Math.sin(phase * Math.PI) * 0.85;
      ctx.fillStyle = i % 2 === 0 ? '#67e8f9' : '#a5b4fc';
      ctx.beginPath();
      ctx.roundRect(cx - lw / 2 + Math.sin(t * 4 + i) * 6, ly, lw, 3.2, 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawRiceBowlProp(ctx, cx, groundY, side, t) {
    const bw = side * 0.25;
    const bh = side * 0.145;
    const bx = cx + side * 0.02;
    const by = groundY - side * 0.29 + Math.sin(t * 9) * 2.2;
    ctx.save();
    // 蓬松白米饭堆
    ctx.fillStyle = '#fffdf7';
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(bx, by, bw * 0.42, Math.PI, 0);
    ctx.fill();
    ctx.stroke();
    // 蓝边瓷碗
    ctx.fillStyle = '#f8fafc';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(bx, by, bw * 0.48, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // 碗身青纹
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bx - bw * 0.34, by + bh * 0.32);
    ctx.lineTo(bx + bw * 0.34, by + bh * 0.32);
    ctx.stroke();
    // 动感小筷子
    const chopAngle = -0.35 + Math.sin(t * 12) * 0.16;
    ctx.save();
    ctx.translate(bx + bw * 0.15, by - bh * 0.25);
    ctx.rotate(chopAngle);
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(-bw * 0.25, 0);
    ctx.lineTo(bw * 0.52, -bh * 0.72);
    ctx.moveTo(-bw * 0.2, 4);
    ctx.lineTo(bw * 0.56, -bh * 0.46);
    ctx.stroke();
    ctx.restore();
    // 袅袅热气
    for (let i = 0; i < 3; i++) {
      const p = (t * 0.95 + i * 0.33) % 1;
      const sx = bx - bw * 0.22 + i * bw * 0.22 + Math.sin(t * 4 + i * 2) * 3;
      const sy = by - bh * 0.55 - p * side * 0.16;
      ctx.globalAlpha = Math.sin(p * Math.PI) * 0.75;
      ctx.strokeStyle = '#e0f2fe';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(sx + 4, sy - 6, sx - 2, sy - 12);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawBalloonProp(ctx, cx, groundY, side, age, duration) {
    const progress = clamp(age / Math.max(1.5, duration), 0, 1);
    const bx = cx + side * 0.26;
    const baseY = groundY - side * 0.52;
    if (progress < 0.72) {
      const grow = clamp(progress / 0.65, 0.1, 1);
      const radius = side * (0.04 + 0.135 * grow);
      const wobble = Math.sin(age * 14) * (1.2 + grow * 1.5);
      const by = baseY - grow * side * 0.16 + wobble;
      ctx.save();
      // 细线
      ctx.strokeStyle = 'rgba(224, 242, 254, 0.78)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx + side * 0.08, groundY - side * 0.42);
      ctx.quadraticCurveTo(bx - 6, by + radius + 10, bx, by + radius);
      ctx.stroke();
      // 粉青渐变透明气球
      const grad = ctx.createRadialGradient(
        bx - radius * 0.3,
        by - radius * 0.3,
        2,
        bx,
        by,
        radius
      );
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.92)');
      grad.addColorStop(0.35, 'rgba(103, 232, 249, 0.84)');
      grad.addColorStop(1, 'rgba(244, 114, 182, 0.78)');
      ctx.fillStyle = grad;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.ellipse(bx, by, radius * 0.92, radius * 1.05, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // 高光
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.beginPath();
      ctx.ellipse(
        bx - radius * 0.32,
        by - radius * 0.36,
        radius * 0.22,
        radius * 0.12,
        -0.5,
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.restore();
    } else if (!balloonPopped) {
      balloonPopped = true;
      onSoundCue('balloon');
      spawnBurst(
        bx,
        baseY - side * 0.16,
        14,
        ['#67e8f9', '#f472b6', '#fde047', '#ffffff'],
        48,
        128,
        'star',
        120
      );
      spawnParticle({
        x: bx,
        y: baseY - side * 0.22,
        vy: -26,
        size: 14,
        color: '#fde047',
        kind: 'text',
        text: 'POP!',
        life: 0.65
      });
    }
  }

  function drawCheekBlush(ctx, cx, headY, side, intensity) {
    if (intensity <= 0.01) return;
    const offsetX = side * 0.095;
    const cy = headY + side * 0.025;
    ctx.save();
    for (const dir of [-1, 1]) {
      const bx = cx + dir * offsetX;
      const g = ctx.createRadialGradient(bx, cy, 1, bx, cy, side * 0.065);
      g.addColorStop(0, `rgba(251, 113, 133, ${0.65 * intensity})`);
      g.addColorStop(1, 'rgba(251, 113, 133, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(bx, cy, side * 0.065, side * 0.042, 0, 0, Math.PI * 2);
      ctx.fill();
      // 害羞斜线 ///
      ctx.strokeStyle = `rgba(244, 63, 94, ${0.75 * intensity})`;
      ctx.lineWidth = 1.4;
      for (let k = -1; k <= 1; k++) {
        ctx.beginPath();
        ctx.moveTo(bx + k * 4.2 - 2, cy + 3);
        ctx.lineTo(bx + k * 4.2 + 2, cy - 3);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawSweatDrop(ctx, x, y, scale, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.translate(x, y);
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -scale);
    ctx.quadraticCurveTo(scale * 0.85, scale * 0.25, 0, scale * 0.85);
    ctx.quadraticCurveTo(-scale * 0.85, scale * 0.25, 0, -scale);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawContextEmote(ctx, cx, topY, side, actionId, t) {
    if (actionId === 'drag') {
      drawSweatDrop(ctx, cx + side * 0.24, topY + side * 0.2 + Math.sin(t * 10) * 3, 7, 0.95);
      ctx.save();
      ctx.font = '800 16px "Segoe UI", sans-serif';
      ctx.fillStyle = '#fde047';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 3;
      const ty = topY + side * 0.06 + Math.sin(t * 14) * 3;
      ctx.strokeText('!?', cx - side * 0.25, ty);
      ctx.fillText('!?', cx - side * 0.25, ty);
      ctx.restore();
      return;
    }
    if (actionId === 'turn') {
      ctx.save();
      ctx.font = '800 18px "Segoe UI", sans-serif';
      ctx.fillStyle = '#67e8f9';
      ctx.strokeStyle = '#0c1c38';
      ctx.lineWidth = 3;
      const qy = topY + side * 0.05 + Math.sin(t * 7) * 4;
      ctx.strokeText('?', cx + side * 0.22, qy);
      ctx.fillText('?', cx + side * 0.22, qy);
      ctx.restore();
      return;
    }
    if (actionId === 'move/crab') {
      ctx.save();
      const pinch = Math.sin(t * 14) * 0.35;
      for (const dir of [-1, 1]) {
        const px = cx + dir * side * 0.34;
        const py = topY + side * 0.44 + Math.cos(t * 10) * 4;
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(dir, 1);
        ctx.fillStyle = '#fb7185';
        ctx.strokeStyle = '#fff1f2';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, 7.5, 0.4 + pinch, Math.PI * 2 - 0.4 - pinch);
        ctx.lineTo(0, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      return;
    }
    if (actionId === 'random/lion') {
      // 喜庆红金小灯笼/彩带光环
      ctx.save();
      for (const dir of [-1, 1]) {
        const lx = cx + dir * side * 0.32;
        const ly = topY + side * 0.16 + Math.sin(t * 10 + dir) * 4;
        ctx.fillStyle = '#ef4444';
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.ellipse(lx, ly, 8.5, 10.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fde047';
        ctx.fillRect(lx - 4, ly - 12, 8, 2.5);
        ctx.fillRect(lx - 4, ly + 9.5, 8, 2.5);
      }
      ctx.restore();
      return;
    }
    if (agentPhase === 'thinking' && actionId !== 'random/typing') {
      ctx.save();
      for (let i = 0; i < 3; i++) {
        const bounce = Math.max(0, Math.sin(t * 5 - i * 0.8)) * 4;
        ctx.fillStyle = '#67e8f9';
        ctx.beginPath();
        ctx.arc(cx + side * 0.18 + i * 8, topY + side * 0.08 - bounce, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    } else if (agentPhase === 'waiting') {
      ctx.save();
      const vy = Math.abs(Math.sin(t * 5)) * 5;
      ctx.fillStyle = '#22d3ee';
      ctx.strokeStyle = '#07132a';
      ctx.lineWidth = 2.5;
      ctx.font = '800 18px "Segoe UI", sans-serif';
      ctx.strokeText('!', cx + side * 0.24, topY + side * 0.08 - vy);
      ctx.fillText('!', cx + side * 0.24, topY + side * 0.08 - vy);
      ctx.restore();
    } else if (agentPhase === 'error') {
      drawSweatDrop(ctx, cx + side * 0.24, topY + side * 0.18 + Math.sin(t * 6) * 2.5, 6.5, 0.92);
    }
  }

  function render(
    ctx,
    {
      cssWidth,
      cssHeight,
      frameWidth,
      frameHeight,
      size,
      margin,
      facing,
      actionId,
      motionEnabled,
      dt
    }
  ) {
    if (!loaded || disposed || !ctx) return;
    const step = clamp(Number(dt) || 0, 0, 0.05);
    if (motionEnabled) clockSec += step;

    if (actionId !== lastActionId) {
      lastActionId = actionId;
      actionAge = 0;
      balloonPopped = false;
      fireworkBurstMask = 0;
      if (actionId === 'click/jump') triggerSquash(1.14, 0.88);
      if (actionId === 'click/shy') triggerSquash(1.06, 0.95);
      if (actionId === 'click/wave') triggerSquash(0.95, 1.06);
    } else if (motionEnabled) {
      actionAge += step;
    }

    // 弹簧恢复挤压拉伸 & 拖拽摆动
    smoothGazeX = lerp(smoothGazeX, pointerGazeX, step * 8);
    dragTilt = lerp(dragTilt, actionId === 'drag' ? dragTiltTarget : 0, step * 10);
    if (actionId !== 'drag') dragTiltTarget *= Math.exp(-8 * step);

    const k = 160;
    const damp = 14;
    squashVx += ((1 - squashX) * k - squashVx * damp) * step;
    squashVy += ((1 - squashY) * k - squashVy * damp) * step;
    squashX += squashVx * step;
    squashY += squashVy * step;

    // 自然随机眨眼（含偶尔双眨眼）
    const nowMs = clockSec * 1000;
    if (motionEnabled && nowMs >= nextBlinkAt) {
      blinkStart = nowMs;
      if (doubleBlinkPending) {
        doubleBlinkPending = false;
        nextBlinkAt = nowMs + 2800 + Math.random() * 2400;
      } else if (Math.random() < 0.22) {
        doubleBlinkPending = true;
        nextBlinkAt = nowMs + 240;
      } else {
        nextBlinkAt = nowMs + 2800 + Math.random() * 2400;
      }
    }
    const blinkElapsed = nowMs - blinkStart;
    const naturalBlink =
      motionEnabled && blinkElapsed >= 0 && blinkElapsed < 175
        ? Math.sin((Math.PI * blinkElapsed) / 175)
        : 0;

    // 说话嘴型（语音通话 OR 碎碎念弹出时自然张合）
    const chatterTalk = nowMs < talkUntil ? 0.35 + 0.55 * Math.abs(Math.sin(clockSec * 14)) : 0;
    const mouthOpen = clamp(Math.max(audioLevel * 2.2, chatterTalk), 0, 1);

    // 计算角色尺寸：让大肥鱼自然舒展地充满底部区域，视觉饱满清晰
    const baseSide = Math.min(frameWidth, frameHeight) * 0.94;
    const side = baseSide;
    const cx = cssWidth / 2;
    const groundY = cssHeight - margin - 6 * size;
    lastCx = cx;
    lastGroundY = groundY;
    lastSide = side;

    // 各动作位移、旋转、缩放与表情编排
    let offsetX = 0;
    let offsetY = 0;
    let rotate = 0;
    let extraScaleX = 1;
    let extraScaleY = 1;
    let flipX = facing === 'left' ? -1 : 1;
    let baseFrame = 0; // 0=大眼, 1=眯眼笑, 2=张嘴开心
    let blush = 0;
    let swayAmp = motionEnabled ? Math.sin(clockSec * 1.1) * 1.6 + smoothGazeX * 0.9 : 0;
    let breathAmp = motionEnabled ? Math.sin(clockSec * 2.1) * 0.006 : 0;

    if (motionEnabled) {
      switch (actionId) {
        case 'drag': {
          offsetY = -12 * size + Math.sin(clockSec * 7.5) * 3 * size;
          rotate = dragTilt + Math.sin(clockSec * 6.5) * 0.09;
          extraScaleX = 0.94;
          extraScaleY = 1.07;
          baseFrame = 2;
          swayAmp = Math.sin(clockSec * 9) * 3.2;
          break;
        }
        case 'click/shy': {
          const p = Math.min(1, actionAge / 3.6);
          const wave = Math.sin(actionAge * 9);
          offsetY = Math.abs(wave) * 3 * size;
          rotate = wave * 0.065;
          extraScaleX = 1.03 - Math.abs(wave) * 0.03;
          extraScaleY = 0.96 + Math.abs(wave) * 0.02;
          baseFrame = 1;
          blush = Math.sin(Math.min(1, p * 1.15) * Math.PI);
          if (Math.random() < step * 4.5) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.55,
              y: groundY - side * 0.65,
              vx: (Math.random() - 0.5) * 20,
              vy: -32 - Math.random() * 24,
              size: 6 + Math.random() * 4,
              color: '#fb7185',
              kind: 'heart',
              life: 0.9
            });
          }
          break;
        }
        case 'click/wave': {
          const hop = Math.abs(Math.sin(actionAge * 7.2));
          offsetY = -hop * 14 * size;
          rotate = Math.sin(actionAge * 7.2) * 0.11;
          baseFrame = 2;
          if (Math.random() < step * 5.5) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.72,
              y: groundY - side * (0.45 + Math.random() * 0.45),
              vx: (Math.random() - 0.5) * 24,
              vy: -28 - Math.random() * 22,
              size: 4 + Math.random() * 4,
              color: Math.random() < 0.5 ? '#fde047' : '#67e8f9',
              kind: 'star',
              life: 0.85
            });
          }
          break;
        }
        case 'click/jump': {
          const cycle = (actionAge * 0.95) % 1;
          if (cycle < 0.14) {
            const c = cycle / 0.14;
            extraScaleX = 1 + 0.14 * c;
            extraScaleY = 1 - 0.13 * c;
          } else if (cycle < 0.76) {
            const air = (cycle - 0.14) / 0.62;
            const arc = Math.sin(air * Math.PI);
            offsetY = -arc * 48 * size;
            extraScaleX = 1 - 0.08 * arc;
            extraScaleY = 1 + 0.1 * arc;
            rotate = Math.sin(air * Math.PI * 2) * 0.06;
          } else {
            const land = (cycle - 0.76) / 0.24;
            const sq = Math.sin(land * Math.PI);
            extraScaleX = 1 + 0.15 * sq;
            extraScaleY = 1 - 0.12 * sq;
          }
          baseFrame = 2;
          if (Math.random() < step * 4.5) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.65,
              y: groundY - side * 0.6 + offsetY * 0.5,
              vx: (Math.random() - 0.5) * 22,
              vy: -38 - Math.random() * 20,
              size: 8,
              color: Math.random() < 0.5 ? '#67e8f9' : '#f472b6',
              kind: 'note',
              life: 0.95
            });
          }
          break;
        }
        case 'move/run': {
          const stride = Math.abs(Math.sin(clockSec * 12));
          offsetY = -stride * 13 * size;
          rotate = flipX * 0.11 + Math.sin(clockSec * 12) * 0.04;
          extraScaleX = 1 + (1 - stride) * 0.05;
          extraScaleY = 1 - (1 - stride) * 0.04;
          baseFrame = 2;
          if (Math.random() < step * 8) {
            spawnParticle({
              x: cx - flipX * side * 0.18,
              y: groundY - 4,
              vx: -flipX * (26 + Math.random() * 28),
              vy: -10 - Math.random() * 14,
              size: 4 + Math.random() * 4,
              color: 'rgba(186, 230, 253, 0.8)',
              kind: 'puff',
              life: 0.45
            });
          }
          break;
        }
        case 'move/crab': {
          const waddle = Math.sin(clockSec * 11);
          offsetY = -Math.abs(waddle) * 10 * size;
          rotate = waddle * 0.18;
          extraScaleX = 1.04;
          extraScaleY = 0.96;
          baseFrame = 1;
          break;
        }
        case 'move/float': {
          offsetY = -(24 + Math.sin(clockSec * 3.4) * 8) * size;
          rotate = Math.sin(clockSec * 2.2) * 0.06;
          baseFrame = 1;
          if (Math.random() < step * 4.5) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.55,
              y: groundY - 8,
              vx: (Math.random() - 0.5) * 14,
              vy: -28 - Math.random() * 22,
              size: 3.5 + Math.random() * 4,
              color: '#67e8f9',
              kind: 'bubble',
              life: 1.15
            });
          }
          break;
        }
        case 'turn': {
          const phase = (actionAge % 3.2) / 3.2;
          const look = phase < 0.35 ? -1 : phase < 0.72 ? 1 : 0;
          if (look !== 0) flipX = look;
          rotate = Math.sin(actionAge * 4) * 0.07;
          offsetY = -Math.abs(Math.sin(actionAge * 4)) * 4 * size;
          baseFrame = 0;
          break;
        }
        case 'random/typing': {
          offsetY = -Math.abs(Math.sin(clockSec * 15)) * 3.5 * size;
          rotate = Math.sin(clockSec * 15) * 0.032;
          baseFrame = 0;
          if (clockSec - lastTypingTick > 0.75) {
            lastTypingTick = clockSec;
            onSoundCue('typing');
          }
          if (Math.random() < step * 4) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.4,
              y: groundY - side * 0.3,
              vx: (Math.random() - 0.5) * 18,
              vy: -36 - Math.random() * 22,
              size: 3 + Math.random() * 2.5,
              color: '#67e8f9',
              kind: 'star',
              life: 0.75
            });
          }
          break;
        }
        case 'random/rice': {
          const munch = Math.abs(Math.sin(clockSec * 10));
          offsetY = -munch * 4 * size;
          extraScaleX = 1 + munch * 0.04;
          extraScaleY = 1 - munch * 0.03;
          baseFrame = 1;
          blush = 0.45;
          if (clockSec - lastRiceTick > 1.1) {
            lastRiceTick = clockSec;
            onSoundCue('rice');
          }
          if (Math.random() < step * 2.8) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.45,
              y: groundY - side * 0.72,
              vx: (Math.random() - 0.5) * 14,
              vy: -26 - Math.random() * 14,
              size: 5.5,
              color: '#fda4af',
              kind: 'heart',
              life: 0.9
            });
          }
          break;
        }
        case 'random/balloon': {
          const puff = Math.min(1, actionAge / 2.6);
          extraScaleX = 1 + 0.05 * Math.sin(actionAge * 6) * (1 - puff * 0.4);
          offsetY = -Math.abs(Math.sin(actionAge * 4)) * 5 * size;
          baseFrame = balloonPopped ? 2 : 0;
          blush = 0.35;
          break;
        }
        case 'random/firework': {
          offsetY = -Math.abs(Math.sin(actionAge * 8)) * 14 * size;
          rotate = Math.sin(actionAge * 8) * 0.08;
          baseFrame = 2;
          const burstTimes = [0.35, 1.35, 2.35];
          burstTimes.forEach((bt, idx) => {
            const bit = 1 << idx;
            if (actionAge >= bt && !(fireworkBurstMask & bit)) {
              fireworkBurstMask |= bit;
              onSoundCue('firework');
              const fx = cx + (idx === 1 ? 0 : idx === 0 ? -side * 0.36 : side * 0.36);
              const fy = Math.max(24, groundY - side * (0.88 + (idx % 2) * 0.1));
              spawnBurst(
                fx,
                fy,
                16,
                ['#22d3ee', '#fde047', '#f472b6', '#c084fc', '#ffffff'],
                45,
                130,
                'star',
                145
              );
            }
          });
          break;
        }
        case 'random/lion': {
          const beat = Math.abs(Math.sin(actionAge * 10.5));
          offsetY = -beat * 20 * size;
          rotate = Math.sin(actionAge * 10.5) * 0.13;
          baseFrame = 2;
          if (Math.random() < step * 5.5) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.7,
              y: groundY - side * 0.7,
              vx: (Math.random() - 0.5) * 35,
              vy: -35 - Math.random() * 25,
              gravity: 95,
              size: 4 + Math.random() * 3.5,
              color: Math.random() < 0.55 ? '#fde047' : '#fb7185',
              kind: 'star',
              life: 0.85
            });
          }
          break;
        }
        default: {
          // idle 待机：柔和呼吸 + 偶尔浮起小小水光气泡 + 深夜瞌睡 Zzz
          offsetY = Math.sin(clockSec * 1.9) * 2.2 * size;
          if (agentPhase === 'success') baseFrame = 2;
          else if (agentPhase === 'waiting') {
            offsetY = -Math.abs(Math.sin(clockSec * 4.5)) * 7 * size;
            baseFrame = 0;
          }
          const hour = new Date().getHours();
          if ((hour >= 23 || hour < 5) && agentPhase === 'idle' && Math.random() < step * 0.45) {
            spawnParticle({
              x: cx + side * 0.18,
              y: groundY - side * 0.78,
              vx: 10,
              vy: -20,
              size: 13,
              color: '#93c5fd',
              kind: 'text',
              text: 'Z',
              life: 1.5
            });
          } else if (Math.random() < step * 0.85) {
            spawnParticle({
              x: cx + (Math.random() - 0.5) * side * 0.5,
              y: groundY - side * (0.2 + Math.random() * 0.5),
              vx: (Math.random() - 0.5) * 10,
              vy: -18 - Math.random() * 14,
              size: 2.8 + Math.random() * 2.2,
              color: '#67e8f9',
              kind: 'bubble',
              life: 1.15
            });
          }
          break;
        }
      }
    }

    updateParticles(step);

    ctx.clearRect(0, 0, cssWidth, cssHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // 1. 地面接触软阴影（随跳跃/漂浮/拖拽高度动态缩淡）
    const heightLift = Math.max(0, -offsetY);
    const shadowScale = clamp(1 - heightLift / (side * 0.85), 0.35, 1);
    ctx.save();
    ctx.fillStyle = 'rgba(4, 14, 34, 0.34)';
    ctx.beginPath();
    ctx.ellipse(
      cx,
      groundY,
      side * 0.25 * shadowScale,
      side * 0.048 * shadowScale,
      0,
      0,
      Math.PI * 2
    );
    ctx.fill();
    // 漂浮时的青色水波光环
    if (actionId === 'move/float') {
      const pulse = 0.85 + Math.sin(clockSec * 5) * 0.15;
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.65)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(cx, groundY, side * 0.3 * pulse, side * 0.068 * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // 2. 角色主体绘制（围绕脚底中心变换，自然 Q 弹不浮空）
    const finalScaleX = squashX * extraScaleX;
    const finalScaleY = squashY * extraScaleY;
    const drawX = -side / 2;
    const drawY = -side;

    ctx.save();
    ctx.translate(cx + offsetX, groundY + offsetY);
    ctx.rotate(rotate);
    ctx.scale(flipX * finalScaleX, finalScaleY);

    drawBandChar(ctx, baseFrame, 1, side, drawX, drawY, swayAmp, breathAmp);

    // 仅在睁眼帧上做自然眨眼补丁
    if (baseFrame !== 1 && naturalBlink > 0.02) {
      patchRegion(ctx, 1, naturalBlink, EYE_REGIONS, side, drawX, drawY, swayAmp, breathAmp);
    }
    // 说话 / 碎碎念动态张合口型
    if (baseFrame !== 2 && mouthOpen > 0.06) {
      patchRegion(ctx, 2, mouthOpen, [MOUTH_REGION], side, drawX, drawY, swayAmp, breathAmp);
    }
    // 害羞 / 幸福腮红叠加
    if (blush > 0.02) {
      drawCheekBlush(ctx, side * 0.02, -side * 0.62, side, blush);
    }
    ctx.restore();

    // 3. 前景专属动作道具 & 情绪徽章
    if (actionId === 'random/typing') {
      drawLaptopProp(ctx, cx, groundY, side, clockSec);
    } else if (actionId === 'random/rice') {
      drawRiceBowlProp(ctx, cx, groundY, side, clockSec);
    } else if (actionId === 'random/balloon') {
      drawBalloonProp(ctx, cx, groundY, side, actionAge, 3.8);
    }
    drawContextEmote(ctx, cx + offsetX, groundY + offsetY - side, side, actionId, clockSec);

    // 4. 前景粒子特效
    renderParticles(ctx);
  }

  function dispose() {
    disposed = true;
    particles.length = 0;
    atlas = null;
    loaded = false;
  }

  return {
    ready,
    render,
    setPointer,
    setDragVelocity,
    setAudioLevel,
    setAgentPhase,
    triggerLand,
    triggerTalk,
    triggerCelebrate,
    triggerSquash,
    dispose
  };
}
