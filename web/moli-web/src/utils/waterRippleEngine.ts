/**
 * 墨鲤登录页「天光浅水」真实流体光学引擎（CPU 粘性浅水波动方程 + WebGL 实时折射/焦散/水光着色器）
 *
 * 设计要点：
 * 1. 60Hz 固定物理步长（与 60/120/144/240Hz 显示器刷新率解耦），低波速优雅扩散（~62-68 px/s）。
 * 2. 9 点各向同性拉普拉斯 + 真实运动粘性项 + 边缘海绵消波层，彻底消除锯齿与生硬反弹。
 * 3. WebGL 片元着色器实时计算：法线折射、波峰聚光焦散（Caustics）、湿润高光（Blinn-Phong + Fresnel）
 *    以及极轻的冰青/珠白棱镜色散，让水波呈现透明液态折射感而非“塑料浮雕圈”。
 * 4. 若浏览器不支持 WebGL，自动无缝回退到 Canvas 2D 流体焦散渲染器。
 */

export interface WaterRippleController {
  drop(clientX: number, clientY: number, strength?: number, radiusCells?: number): void;
  wake(clientX: number, clientY: number, speedPx: number): void;
  resize(): void;
  destroy(): void;
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;

varying vec2 vUv;
uniform sampler2D uField;   // R: nx, G: ny, B: height, A: caustic curvature
uniform vec2 uTexel;
uniform vec2 uResolution;
uniform float uTime;
uniform float uDark;

// 平滑有机 2D 噪点，用于模拟真实水底微光焦散与天空云影
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 柔和流动的水底日光焦散纹理（有机液态光丝，完全无几何硬边）
float softCaustics(vec2 uv, float t) {
  vec2 p = uv * 6.2;
  float n1 = noise(p + vec2(t * 0.14, -t * 0.11));
  float n2 = noise(p * 1.65 - vec2(t * 0.12, t * 0.16) + n1 * 0.85);
  float ridge = 1.0 - abs(n2 * 2.0 - 1.0);
  return pow(clamp(ridge, 0.0, 1.0), 2.4);
}

// 9 点平滑采样物理场，避免任何低分辨率网格块感
vec4 sampleSmoothField(vec2 uv) {
  vec2 t = uTexel;
  vec4 c  = texture2D(uField, uv) * 0.28;
  vec4 n  = (
    texture2D(uField, uv + vec2(t.x, 0.0)) +
    texture2D(uField, uv - vec2(t.x, 0.0)) +
    texture2D(uField, uv + vec2(0.0, t.y)) +
    texture2D(uField, uv - vec2(0.0, t.y))
  ) * 0.12;
  vec4 d  = (
    texture2D(uField, uv + vec2(t.x, t.y)) +
    texture2D(uField, uv + vec2(-t.x, t.y)) +
    texture2D(uField, uv + vec2(t.x, -t.y)) +
    texture2D(uField, uv + vec2(-t.x, -t.y))
  ) * 0.06;
  return c + n + d;
}

// 天光镜面底色（静止时保持墨鲤纯净淡雾蓝，有波纹时提供真实折射介质）
vec3 sampleSkyWater(vec2 uv, float t, float darkMode) {
  vec2 aspectUv = vec2(uv.x * (uResolution.x / max(uResolution.y, 1.0)), uv.y);
  float drift1 = noise(aspectUv * 1.35 + vec2(t * 0.025, t * 0.018));
  float drift2 = noise(aspectUv * 2.4 - vec2(t * 0.02, -t * 0.022) + drift1 * 0.6);
  float cloud = smoothstep(0.28, 0.82, drift1 * 0.62 + drift2 * 0.38);

  if (darkMode > 0.5) {
    vec3 deepTop = vec3(0.036, 0.056, 0.105);
    vec3 deepBot = vec3(0.052, 0.082, 0.148);
    vec3 moonTint = vec3(0.11, 0.21, 0.36);
    vec3 col = mix(deepTop, deepBot, uv.y * 0.78 + uv.x * 0.22);
    col = mix(col, moonTint, cloud * 0.18);
    return col;
  }

  // 浅色星海天光：#edf4fc ~ #f4f8ff 纯净清透浅水基底
  vec3 topLeft = vec3(0.929, 0.957, 0.989);
  vec3 botRight = vec3(0.908, 0.943, 0.985);
  vec3 sunPool = vec3(0.978, 0.990, 1.000);
  vec3 skyMist = vec3(0.868, 0.922, 0.986);

  vec3 col = mix(topLeft, botRight, uv.y * 0.65 + uv.x * 0.35);
  col = mix(col, sunPool, cloud * 0.36);

  // 极轻微的斜向天光光带，让水波掠过时产生真实液体折射弯折
  float lightBand = sin((aspectUv.x * 1.15 + aspectUv.y * 0.72) * 3.14159 + t * 0.08) * 0.5 + 0.5;
  col = mix(col, skyMist, (1.0 - lightBand) * 0.14);
  return col;
}

void main() {
  vec4 f = sampleSmoothField(vUv);

  // 解码法线梯度、波高与聚光曲率
  vec2 grad = (f.rg - 0.5) * 2.0;
  float h = (f.b - 0.5) * 2.0;
  float curv = (f.a - 0.5) * 2.0;

  // 加入极轻微的有机微澜调制，避免波环看起来像机械圆规圆
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 pOrg = vec2(vUv.x * aspect, vUv.y);
  float organic = 0.86 + 0.28 * noise(pOrg * 7.5 + vec2(uTime * 0.18, -uTime * 0.14));

  vec2 nxy = grad * organic;
  float slopeLen = length(nxy);
  float energy = clamp(slopeLen * 2.4 + abs(h) * 1.35 + abs(curv) * 1.1, 0.0, 1.0);

  // 构造三维水面单位法线（Z 分量越大水面越平缓柔和）
  vec3 N = normalize(vec3(nxy * 1.65, 0.42));
  vec3 V = vec3(0.0, 0.0, 1.0);

  // 1. 真实斯涅尔折射 + 极轻棱镜色散（呼应左侧彩虹玻璃拱门）
  vec2 refractBase = nxy * 0.052;
  vec2 disp = nxy * 0.0055;
  vec3 colR = sampleSkyWater(vUv + refractBase + disp, uTime, uDark);
  vec3 colG = sampleSkyWater(vUv + refractBase, uTime, uDark);
  vec3 colB = sampleSkyWater(vUv + refractBase - disp, uTime, uDark);
  vec3 waterCol = vec3(colR.r, colG.g, colB.b);

  // 2. 水波过境时显现的清透水底焦散光丝（Caustics）
  float causticPattern = softCaustics(pOrg + nxy * 0.11, uTime);
  float lensFocus = clamp(curv * 1.45, 0.0, 1.0);
  float lensSpread = clamp(-curv * 1.25, 0.0, 1.0);

  // 3. 双光源湿润水光（锐利细窄的日照水光 + 柔和天空漫反射 + Fresnel 掠射增亮）
  vec3 L1 = normalize(vec3(-0.56, -0.62, 0.55));
  vec3 H1 = normalize(L1 + V);
  float specSharp = pow(max(dot(N, H1), 0.0), 58.0);
  float specSilky = pow(max(dot(N, H1), 0.0), 14.0);

  vec3 L2 = normalize(vec3(0.48, -0.35, 0.80));
  vec3 H2 = normalize(L2 + V);
  float specFill = pow(max(dot(N, H2), 0.0), 22.0);

  // 只在水面存在波动时激发额外高光，防止静水整屏发白
  float waveMask = smoothstep(0.008, 0.18, energy);
  float fresnel = pow(1.0 - max(N.z, 0.0), 2.0) * waveMask;

  // 方向性迎光/背光柔和过渡
  float dirLight = dot(nxy, normalize(vec2(-0.62, -0.58)));

  if (uDark > 0.5) {
    vec3 aquaGlow = vec3(0.28, 0.64, 0.96);
    vec3 moonSpec = vec3(0.84, 0.94, 1.00);
    vec3 deepTrough = vec3(0.02, 0.04, 0.09);

    waterCol = mix(waterCol, deepTrough, clamp(-dirLight * 0.42 + lensSpread * 0.22, 0.0, 0.55) * waveMask);
    waterCol += aquaGlow * (causticPattern * 0.22 * waveMask + lensFocus * 0.16 + fresnel * 0.20);
    waterCol += moonSpec * (specSharp * 0.62 + specSilky * 0.18 + specFill * 0.12) * waveMask;
  } else {
    // 浅色晴空透明浅水：通透水光 + 淡冰青折射水色，绝不发灰发闷、绝无硬线条
    vec3 aquaTint = vec3(0.755, 0.868, 0.985);
    vec3 irisHint = vec3(0.865, 0.895, 0.995);
    vec3 sunGlint = vec3(1.000, 1.000, 1.000);

    // 极柔和透明的水波背光浅蓝折射（比旧版轻一半以上，通透像玻璃水）
    float troughAmt = clamp((-dirLight * 0.55 + lensSpread * 0.32), 0.0, 0.62) * waveMask;
    waterCol = mix(waterCol, aquaTint, troughAmt * 0.44);

    // 波峰聚光 + 有机水底焦散微光
    float causticGlow = (lensFocus * 0.42 + causticPattern * 0.26 * waveMask) * (0.45 + 0.55 * causticPattern);
    waterCol = mix(waterCol, sunGlint, clamp(causticGlow * 0.46, 0.0, 0.42));

    // 极微妙的星海青紫折射边缘
    waterCol = mix(waterCol, irisHint, fresnel * 0.28);

    // 湿润水光亮点：细腻清透、像真水波被日光擦亮的那一丝亮面
    float glint = (specSharp * 0.72 + specSilky * 0.24 + specFill * 0.14 + max(dirLight, 0.0) * 0.22) * waveMask;
    waterCol = mix(waterCol, sunGlint, clamp(glint * 0.72, 0.0, 0.74));
  }

  gl_FragColor = vec4(waterCol, 1.0);
}
`;

export function createWaterRippleEngine(
  canvas: HTMLCanvasElement,
  surface: HTMLElement
): WaterRippleController {
  let simW = 0;
  let simH = 0;
  let hField = new Float32Array(0);
  let vField = new Float32Array(0);
  let lapH = new Float32Array(0);
  let lapV = new Float32Array(0);
  let speedMap = new Float32Array(0);
  let texBytes = new Uint8Array(0);

  let rafId = 0;
  let destroyed = false;
  let lastFrameMs = 0;
  let simAccumMs = 0;
  let elapsedSec = 0;
  let idleFrames = 0;
  const timers = new Set<number>();

  // 尝试初始化 WebGL 渲染管线；失败则自动回退 Canvas 2D
  let gl: WebGLRenderingContext | null = null;
  let glProg: WebGLProgram | null = null;
  let glTex: WebGLTexture | null = null;
  let uTexelLoc: WebGLUniformLocation | null = null;
  let uResLoc: WebGLUniformLocation | null = null;
  let uTimeLoc: WebGLUniformLocation | null = null;
  let uDarkLoc: WebGLUniformLocation | null = null;

  let ctx2d: CanvasRenderingContext2D | null = null;
  let offCanvas: HTMLCanvasElement | null = null;
  let offCtx: CanvasRenderingContext2D | null = null;
  let offImg: ImageData | null = null;

  function initWebGL(): boolean {
    try {
      const ctx =
        (canvas.getContext('webgl', {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          powerPreference: 'default'
        }) as WebGLRenderingContext | null) ||
        (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
      if (!ctx) return false;

      const compile = (type: number, src: string) => {
        const sh = ctx.createShader(type);
        if (!sh) return null;
        ctx.shaderSource(sh, src);
        ctx.compileShader(sh);
        if (!ctx.getShaderParameter(sh, ctx.COMPILE_STATUS)) {
          ctx.deleteShader(sh);
          return null;
        }
        return sh;
      };

      const vs = compile(ctx.VERTEX_SHADER, VERT_SRC);
      const fs = compile(ctx.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) return false;

      const prog = ctx.createProgram();
      if (!prog) return false;
      ctx.attachShader(prog, vs);
      ctx.attachShader(prog, fs);
      ctx.linkProgram(prog);
      if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
        ctx.deleteProgram(prog);
        return false;
      }

      const buf = ctx.createBuffer();
      ctx.bindBuffer(ctx.ARRAY_BUFFER, buf);
      ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW);

      ctx.useProgram(prog);
      const posLoc = ctx.getAttribLocation(prog, 'aPos');
      ctx.enableVertexAttribArray(posLoc);
      ctx.vertexAttribPointer(posLoc, 2, ctx.FLOAT, false, 0, 0);

      const tex = ctx.createTexture();
      ctx.activeTexture(ctx.TEXTURE0);
      ctx.bindTexture(ctx.TEXTURE_2D, tex);
      ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_S, ctx.CLAMP_TO_EDGE);
      ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_WRAP_T, ctx.CLAMP_TO_EDGE);
      ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.LINEAR);
      ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.LINEAR);

      const uFieldLoc = ctx.getUniformLocation(prog, 'uField');
      if (uFieldLoc) ctx.uniform1i(uFieldLoc, 0);

      gl = ctx;
      glProg = prog;
      glTex = tex;
      uTexelLoc = ctx.getUniformLocation(prog, 'uTexel');
      uResLoc = ctx.getUniformLocation(prog, 'uResolution');
      uTimeLoc = ctx.getUniformLocation(prog, 'uTime');
      uDarkLoc = ctx.getUniformLocation(prog, 'uDark');
      return true;
    } catch {
      return false;
    }
  }

  const useGL = initWebGL();
  if (!useGL) {
    ctx2d = canvas.getContext('2d');
  }

  function resize() {
    if (destroyed) return;
    const rect = surface.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);

    // 适中流体网格：300px 宽保证细腻各向同性波阵面，同时 0.4ms 极速演算
    const targetW = 300;
    const targetH = Math.max(140, Math.round((rect.height / rect.width) * targetW));
    if (targetW !== simW || targetH !== simH) {
      simW = targetW;
      simH = targetH;
      const len = simW * simH;
      hField = new Float32Array(len);
      vField = new Float32Array(len);
      lapH = new Float32Array(len);
      lapV = new Float32Array(len);
      speedMap = new Float32Array(len);
      texBytes = new Uint8Array(len * 4);

      // 构造极轻微的有机水深波动图（±3.5%），让扩散的波纹自然柔和不死板
      for (let y = 0; y < simH; y++) {
        const ny = (y / simH) * Math.PI * 2;
        const row = y * simW;
        for (let x = 0; x < simW; x++) {
          const nx = (x / simW) * Math.PI * 2;
          const micro =
            Math.sin(nx * 2.3 + ny * 1.7) * 0.02 +
            Math.cos(nx * 3.7 - ny * 2.9) * 0.015;
          speedMap[row + x] = 1 + micro;
        }
      }

      // 初始化中性场纹理（128 = 0 梯度）
      texBytes.fill(128);

      if (gl && glTex) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.bindTexture(ctxTexSafe(glTex), glTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, simW, simH, 0, gl.RGBA, gl.UNSIGNED_BYTE, texBytes);
      } else {
        offCanvas = document.createElement('canvas');
        offCanvas.width = simW;
        offCanvas.height = simH;
        offCtx = offCanvas.getContext('2d');
        offImg = offCtx ? offCtx.createImageData(simW, simH) : null;
      }
    } else if (gl) {
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

    renderFrame();
  }

  function ctxTexSafe(_t: WebGLTexture) {
    return gl!.TEXTURE_2D;
  }

  function injectImpulse(clientX: number, clientY: number, radiusCells: number, strength: number, collarRatio = 0.24) {
    if (destroyed) return;
    if (!simW || !simH) resize();
    if (!simW || !simH) return;

    const rect = surface.getBoundingClientRect();
    const gx = ((clientX - rect.left) / rect.width) * simW;
    const gy = ((clientY - rect.top) / rect.height) * simH;

    // 真实水滴入水轮廓：中心平滑下凹 + 周围极轻微微隆起（Mexican-hat 小波核），天生带水波延展感
    const sigma = Math.max(1.2, radiusCells * 0.56);
    const inv2s2 = 1 / (2 * sigma * sigma);
    const rOuter = Math.ceil(radiusCells * 2.6);

    const x0 = Math.max(3, Math.floor(gx - rOuter));
    const x1 = Math.min(simW - 4, Math.ceil(gx + rOuter));
    const y0 = Math.max(3, Math.floor(gy - rOuter));
    const y1 = Math.min(simH - 4, Math.ceil(gy + rOuter));

    // 微小随机自然椭圆率，模拟液滴入水轻微不对称
    const angle = Math.random() * Math.PI;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const ecc = 0.94 + Math.random() * 0.12;

    for (let y = y0; y <= y1; y++) {
      const dy = y - gy;
      const row = y * simW;
      for (let x = x0; x <= x1; x++) {
        const dx = x - gx;
        const rx = dx * ca + dy * sa;
        const ry = (-dx * sa + dy * ca) * ecc;
        const r2 = rx * rx + ry * ry;
        const g = Math.exp(-r2 * inv2s2);
        if (g > 0.002) {
          const collar = 1 - collarRatio * (r2 / (sigma * sigma));
          vField[row + x] += strength * g * collar;
        }
      }
    }

    idleFrames = 0;
    ensureLoop();
  }

  function schedule(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      timers.delete(id);
      if (!destroyed) fn();
    }, ms);
    timers.add(id);
  }

  function drop(clientX: number, clientY: number, strength = 1.0, radiusCells = 3.8) {
    // 1. 主水滴温柔落入，速度与振幅优雅克制
    injectImpulse(clientX, clientY, radiusCells, -0.34 * strength, 0.22);
    // 2. 220ms 后表面张力回弹水柱（轻柔向上，自然带出柔和二环）
    schedule(() => {
      injectImpulse(clientX + (Math.random() - 0.5) * 3, clientY + (Math.random() - 0.5) * 3, radiusCells * 0.72, 0.16 * strength, 0.14);
    }, 220);
    // 3. 490ms 后极细微二次落珠（自然延长清澈细密尾波）
    schedule(() => {
      injectImpulse(clientX + (Math.random() - 0.5) * 4, clientY + (Math.random() - 0.5) * 4, radiusCells * 0.56, -0.075 * strength, 0.1);
    }, 490);
  }

  function wake(clientX: number, clientY: number, speedPx: number) {
    // 鼠标轻轻划过水面，像指尖轻触平静池水般漾起细腻柔波
    const norm = Math.min(1, Math.max(0.18, speedPx / 42));
    injectImpulse(clientX, clientY, 2.7 + norm * 1.1, -0.052 * norm, 0.14);
  }

  // 固定 60Hz 物理步进：慢速、粘滞顺滑、无硬反弹
  function stepPhysicsTick(): number {
    const w = simW;
    const h = simH;
    // 核心波速参数：c2 = 0.048 => ~62 px/s（比旧版慢 2.8~5.6 倍，极其舒缓灵动）
    const c2 = 0.048;
    // 真实水的运动粘性项：专门抹平高频硬锯齿，让波面永远丝滑柔软
    const viscosity = 0.015;
    // 柔缓阻尼：让波纹慢悠悠散开很远再悄无声息化入天光
    const damping = 0.9915;

    // 计算 9 点各向同性拉普拉斯（同时算高度曲率 + 速度粘性）
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        lapH[i] =
          (hField[i - 1] + hField[i + 1] + hField[i - w] + hField[i + w]) * 0.666667 +
          (hField[i - w - 1] + hField[i - w + 1] + hField[i + w - 1] + hField[i + w + 1]) * 0.166667 -
          hField[i] * 3.333333;
        lapV[i] =
          (vField[i - 1] + vField[i + 1] + vField[i - w] + vField[i + w]) * 0.666667 +
          (vField[i - w - 1] + vField[i - w + 1] + vField[i + w - 1] + vField[i + w + 1]) * 0.166667 -
          vField[i] * 3.333333;
      }
    }

    let maxEnergy = 0;
    const sponge = 10;

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      const dyEdge = Math.min(y, h - 1 - y);
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        let nv = (vField[i] + c2 * speedMap[i] * lapH[i] + viscosity * lapV[i]) * damping;
        let nh = hField[i] + nv;

        // 10 格渐进消波海绵层，波纹触屏边时自然融化消失，零生硬回弹
        const dEdge = Math.min(dyEdge, x, w - 1 - x);
        if (dEdge < sponge) {
          const t = dEdge / sponge;
          const edgeDamp = 0.86 + 0.14 * (t * t);
          nv *= edgeDamp;
          nh *= edgeDamp;
        }

        vField[i] = nv;
        hField[i] = nh;

        const e = Math.abs(nh) + Math.abs(nv) * 3.0;
        if (e > maxEnergy) maxEnergy = e;
      }
    }

    return maxEnergy;
  }

  function packFieldTexture() {
    const w = simW;
    const h = simH;
    const out = texBytes;

    // 把法线梯度 (nx, ny)、波高 (h) 与波峰聚光曲率 (-lapH) 编码为 0..255（128 为 0）
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        const nx = (hField[i - 1] - hField[i + 1]) * 2.15;
        const ny = (hField[i - w] - hField[i + w]) * 2.15;
        const hv = hField[i] * 1.45;
        const curv = -lapH[i] * 2.4;

        const p = i * 4;
        out[p] = clampByte(128 + nx * 127);
        out[p + 1] = clampByte(128 + ny * 127);
        out[p + 2] = clampByte(128 + hv * 127);
        out[p + 3] = clampByte(128 + curv * 127);
      }
    }
  }

  function clampByte(v: number): number {
    if (v <= 0) return 0;
    if (v >= 255) return 255;
    return v | 0;
  }

  function renderFrame() {
    if (!simW || !simH) return;
    const dark = document.body.getAttribute('data-mode') === 'dark' ? 1.0 : 0.0;

    if (gl && glProg && glTex) {
      packFieldTexture();
      gl.useProgram(glProg);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, glTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, simW, simH, gl.RGBA, gl.UNSIGNED_BYTE, texBytes);

      if (uTexelLoc) gl.uniform2f(uTexelLoc, 1 / simW, 1 / simH);
      if (uResLoc) gl.uniform2f(uResLoc, canvas.width, canvas.height);
      if (uTimeLoc) gl.uniform1f(uTimeLoc, elapsedSec);
      if (uDarkLoc) gl.uniform1f(uDarkLoc, dark);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    // 优雅降级：Canvas 2D 柔和液态高光 + 焦散渲染
    if (!ctx2d || !offCanvas || !offCtx || !offImg) return;
    const w = simW;
    const h = simH;
    const pixels = offImg.data;
    pixels.fill(0);

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        const nx = hField[i - 1] - hField[i + 1];
        const ny = hField[i - w] - hField[i + w];
        const slope = nx * 0.72 + ny * 0.69;
        const curv = -lapH[i];
        const mag = Math.abs(slope) + Math.abs(curv) * 0.35;
        if (mag < 0.004) continue;

        const p = i * 4;
        if (slope + curv * 0.35 > 0) {
          const t = Math.min(1, (slope + Math.max(0, curv) * 0.45) * 2.4);
          const spec = Math.pow(t, 1.8);
          pixels[p] = dark ? 186 : 255;
          pixels[p + 1] = dark ? 232 : 255;
          pixels[p + 2] = 255;
          pixels[p + 3] = Math.round(Math.min(175, spec * 175));
        } else {
          const t = Math.min(1, -slope * 2.1);
          const shade = Math.pow(t, 1.45);
          pixels[p] = dark ? 34 : 156;
          pixels[p + 1] = dark ? 112 : 194;
          pixels[p + 2] = dark ? 196 : 238;
          pixels[p + 3] = Math.round(Math.min(62, shade * 60));
        }
      }
    }

    offCtx.putImageData(offImg, 0, 0);
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = 'high';
    ctx2d.drawImage(offCanvas, 0, 0, canvas.width, canvas.height);
  }

  function loop(nowMs: number) {
    rafId = 0;
    if (destroyed) return;

    if (!lastFrameMs) lastFrameMs = nowMs;
    const rawDt = Math.min(48, Math.max(0, nowMs - lastFrameMs));
    lastFrameMs = nowMs;
    elapsedSec += rawDt * 0.001;
    simAccumMs += rawDt;

    const FIXED_STEP = 1000 / 60;
    let maxEnergy = 0;
    let stepped = false;
    let guard = 0;

    while (simAccumMs >= FIXED_STEP && guard < 3) {
      maxEnergy = stepPhysicsTick();
      simAccumMs -= FIXED_STEP;
      stepped = true;
      guard++;
    }

    if (stepped) {
      if (maxEnergy < 0.0012) {
        idleFrames++;
      } else {
        idleFrames = 0;
      }
    }

    renderFrame();

    // 连续 45 帧完全归于平静后自动停帧休眠，零 CPU/GPU 占用
    if (idleFrames > 45) {
      hField.fill(0);
      vField.fill(0);
      lapH.fill(0);
      lapV.fill(0);
      texBytes.fill(128);
      renderFrame();
      lastFrameMs = 0;
      simAccumMs = 0;
      return;
    }

    rafId = requestAnimationFrame(loop);
  }

  function ensureLoop() {
    if (!rafId && !destroyed) {
      lastFrameMs = 0;
      rafId = requestAnimationFrame(loop);
    }
  }

  resize();

  return {
    drop,
    wake,
    resize,
    destroy() {
      destroyed = true;
      if (rafId) cancelAnimationFrame(rafId);
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
      if (gl && glTex) gl.deleteTexture(glTex);
      if (gl && glProg) gl.deleteProgram(glProg);
    }
  };
}
