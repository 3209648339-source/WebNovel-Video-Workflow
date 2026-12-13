<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { loginAccount, registerAccount, saveSession, sendEmailCode, type MoliUser } from '../services/api';
import { asset } from '../utils/asset';
import { createWaterRippleEngine, type WaterRippleController } from '../utils/waterRippleEngine';

const emit = defineEmits<{
  (e: 'success', payload: { token: string; user: MoliUser }): void;
}>();

const mode = ref<'login' | 'register' | 'forgot'>('login');
const account = ref(localStorage.getItem('moli_remember_account') || '');
const password = ref('');
const emailCode = ref('');
const showPwd = ref(false);
const remember = ref(true);
const busy = ref(false);
const codeBusy = ref(false);
const codeCountdown = ref(0);
const feedback = ref('');
const feedbackErr = ref(false);

// 天光浅水 WebGL 流体引擎（60Hz 固定步长低速粘性浅水波 + 折射焦散 + 湿润水光）
const surfaceRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

let waterEngine: WaterRippleController | null = null;
let lastWakeTs = 0;
let lastPointerX = 0;
let lastPointerY = 0;
let hasLastPointer = false;
let welcomeTimer = 0;

function isOutsideCard(e: PointerEvent) {
  const target = e.target as HTMLElement | null;
  return !target?.closest('.login-sheet,button,input,textarea,a,select,label');
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 || !isOutsideCard(e)) return;
  waterEngine?.drop(e.clientX, e.clientY, 1.0, 3.8);
}

function onPointerMove(e: PointerEvent) {
  if (!isOutsideCard(e)) {
    hasLastPointer = false;
    return;
  }
  const now = performance.now();
  if (!hasLastPointer) {
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    hasLastPointer = true;
    return;
  }
  const dx = e.clientX - lastPointerX;
  const dy = e.clientY - lastPointerY;
  const dist = Math.hypot(dx, dy);
  if (dist < 6 || now - lastWakeTs < 28) return;
  lastPointerX = e.clientX;
  lastPointerY = e.clientY;
  lastWakeTs = now;
  // 按住拖动稍深一点，轻划而过如指尖轻触水面般细柔
  const pressBoost = e.buttons & 1 ? 1.55 : 0.85;
  waterEngine?.wake(e.clientX, e.clientY, dist * pressBoost);
}

function onPointerLeave() {
  hasLastPointer = false;
}

function onWindowResize() {
  waterEngine?.resize();
}

onMounted(() => {
  if (canvasRef.value && surfaceRef.value) {
    waterEngine = createWaterRippleEngine(canvasRef.value, surfaceRef.value);
    // 页面初开轻落一滴晶莹水珠，展示舒缓柔和的天光水波
    welcomeTimer = window.setTimeout(() => {
      const rect = surfaceRef.value?.getBoundingClientRect();
      if (!rect || !waterEngine) return;
      waterEngine.drop(rect.left + rect.width * 0.14, rect.top + rect.height * 0.34, 0.85, 3.6);
    }, 420);
  }
  window.addEventListener('resize', onWindowResize);
});

onBeforeUnmount(() => {
  if (welcomeTimer) window.clearTimeout(welcomeTimer);
  window.removeEventListener('resize', onWindowResize);
  waterEngine?.destroy();
  waterEngine = null;
});

async function handleSendCode() {
  if (!account.value.includes('@')) {
    feedbackErr.value = true;
    feedback.value = '请先输入有效的邮箱地址。';
    return;
  }
  codeBusy.value = true;
  feedback.value = '';
  try {
    await sendEmailCode(account.value, mode.value === 'forgot' ? 'reset' : 'register-email');
    feedbackErr.value = false;
    feedback.value = '验证码已发送至邮箱，10 分钟内有效。';
    codeCountdown.value = 60;
    const t = window.setInterval(() => {
      codeCountdown.value -= 1;
      if (codeCountdown.value <= 0) window.clearInterval(t);
    }, 1000);
  } catch (err) {
    feedbackErr.value = true;
    feedback.value = (err as Error).message || '验证码发送失败，请稍后重试。';
  } finally {
    codeBusy.value = false;
  }
}

async function handleSubmit() {
  if (!account.value.trim() || password.value.length < 8) {
    feedbackErr.value = true;
    feedback.value = '请输入有效账号与密码（新注册建议 12 位以上）。';
    return;
  }
  busy.value = true;
  feedback.value = '';
  try {
    if (mode.value === 'forgot') {
      const resp = await fetch('/reignix/api/auth/password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          email: account.value.trim(),
          code: emailCode.value.trim(),
          newPassword: password.value
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(data?.error?.message || '重置密码失败。');
      feedbackErr.value = false;
      feedback.value = '密码已重置成功，请使用新密码登录。';
      mode.value = 'login';
      password.value = '';
      return;
    }

    const res =
      mode.value === 'login'
        ? await loginAccount(account.value, password.value)
        : await registerAccount(account.value, password.value, emailCode.value);

    if (remember.value) {
      try {
        localStorage.setItem('moli_remember_account', account.value.trim());
      } catch {
        // ignore
      }
    }
    if (res.token && res.user) {
      saveSession(res.token, res.user);
      emit('success', { token: res.token, user: res.user });
    } else {
      feedbackErr.value = false;
      feedback.value = '账号注册已提交，请直接登录进入创作空间。';
      mode.value = 'login';
    }
  } catch (err) {
    feedbackErr.value = true;
    feedback.value = (err as Error).message || '登录失败，请核对账号或密码。';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div
    ref="surfaceRef"
    class="desktop-auth"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <canvas ref="canvasRef" class="login-water" aria-hidden="true" />
    <div class="login-stage">
      <div class="login-sheet">
        <!-- 左半：1:1 复刻桌面端 v2.5.10 拱门星海插画与诗意字标 -->
        <div class="login-art">
          <img class="login-illustration" :src="asset('moli-login-art.webp')" alt="" />
          <div class="login-art-top">
            <strong>
              <img :src="asset('moli-icon.png')" alt="墨鲤" />
              <span>墨鲤</span>
            </strong>
            <span>拾光著境</span>
          </div>
          <div class="login-art-verse">
            <strong>执笔成篇</strong>
            <strong>光影自生</strong>
            <b>落字成境，推镜入画</b>
            <small>你的灵感，在此长成完整的故事</small>
          </div>
        </div>

        <!-- 右半：1:1 复刻极简纯净表单 -->
        <div class="login-form-pane">
          <form @submit.prevent="handleSubmit">
            <h2>{{ mode === 'login' ? '欢迎归来' : mode === 'register' ? '创建墨鲤账号' : '找回登录密码' }}</h2>
            <p class="login-sub">
              {{
                mode === 'login'
                  ? '回到你的案头，续写未完的故事'
                  : mode === 'register'
                    ? '一处注册，桌面端与网页端权益同步'
                    : '验证你的注册邮箱后设置新密码'
              }}
            </p>

            <label class="icon-field">
              <span>{{ mode === 'login' ? '账号 / 邮箱' : '注册邮箱' }}</span>
              <span class="login-input-icon" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="5" width="18" height="14" rx="2.5" />
                  <path d="m3.5 7 8.5 6 8.5-6" />
                </svg>
              </span>
              <input
                v-model="account"
                type="text"
                autocomplete="username"
                placeholder="输入邮箱或账号"
                required
              />
            </label>

            <label v-if="mode !== 'login'">
              <span>邮箱验证码</span>
              <div class="code-row">
                <input v-model="emailCode" type="text" placeholder="6 位邮箱验证码" maxlength="12" required />
                <button
                  type="button"
                  class="code-btn"
                  :disabled="codeBusy || codeCountdown > 0"
                  @click="handleSendCode"
                >
                  {{ codeCountdown > 0 ? `${codeCountdown}s` : codeBusy ? '发送中…' : '获取验证码' }}
                </button>
              </div>
            </label>

            <div class="login-password-field">
              <button
                v-if="mode === 'login'"
                type="button"
                class="login-forgot"
                @click="mode = 'forgot'; feedback = ''"
              >
                忘记密码？
              </button>
              <label class="icon-field">
                <span>{{ mode === 'forgot' ? '设置新密码' : '密码' }}</span>
                <span class="login-input-icon" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="5" y="11" width="14" height="9" rx="2" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                  </svg>
                </span>
                <input
                  v-model="password"
                  :type="showPwd ? 'text' : 'password'"
                  autocomplete="current-password"
                  placeholder="请输入密码"
                  required
                />
                <button
                  type="button"
                  class="pwd-eye"
                  :aria-label="showPwd ? '隐藏密码' : '显示密码'"
                  @click="showPwd = !showPwd"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12Z" />
                    <circle cx="12" cy="12" r="2.8" />
                  </svg>
                </button>
              </label>
            </div>

            <label v-if="mode === 'login'" class="login-remember">
              <input v-model="remember" type="checkbox" />
              <span>自动记住此设备登录</span>
            </label>

            <p v-if="feedback" class="membership-feedback" :class="{ err: feedbackErr }">{{ feedback }}</p>

            <button type="submit" class="primary" :disabled="busy">
              {{
                busy
                  ? '正在进入创作空间…'
                  : mode === 'login'
                    ? '进入创作空间'
                    : mode === 'register'
                      ? '完成注册'
                      : '确认重置密码'
              }}
            </button>

            <p class="login-register">
              <template v-if="mode === 'login'">
                还没有账号？
                <button type="button" @click="mode = 'register'; feedback = ''">立即注册</button>
              </template>
              <template v-else>
                已有账号？
                <button type="button" @click="mode = 'login'; feedback = ''">返回登录</button>
              </template>
            </p>
          </form>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.desktop-auth {
  position: fixed;
  inset: 0;
  display: grid;
  overflow: auto;
  color: var(--text-primary, #162239);
  background: #eef4fc;
  isolation: isolate;
}

body[data-mode="dark"] .desktop-auth {
  background: #090e1a;
}

.login-water {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: -1;
}

.login-stage {
  width: min(100%, 932px);
  padding: 48px 32px;
  margin: auto;
}

.login-sheet {
  overflow: hidden;
  display: grid;
  grid-template-columns: 46% minmax(0, 1fr);
  min-height: 526px;
  border-radius: 24px;
  border: 1px solid #d8e3f0;
  background: var(--bg-card-solid, #ffffff);
  box-shadow: 0 24px 68px rgba(24, 54, 95, 0.14), inset 0 0 0 1px rgba(255, 255, 255, 0.75);
}

body[data-mode="dark"] .login-sheet {
  border-color: #33455c;
}

.login-art {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 32px;
  overflow: hidden;
  color: #182537;
}

.login-illustration,
.login-art::before {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: -1;
}

.login-illustration {
  object-fit: cover;
  object-position: center 32%;
}

.login-art::before {
  content: '';
  z-index: 0;
  background: linear-gradient(180deg, #eef4fa55, transparent 35%, #f4f8f88f 65%, #f1f6f5f2);
}

.login-art-top,
.login-art-verse {
  position: relative;
  z-index: 1;
}

.login-art-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.login-art-top strong {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 17px;
  letter-spacing: 0.16em;
}

.login-art-top strong img {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  box-shadow: 0 3px 10px #27415726;
}

.login-art-top > span {
  writing-mode: vertical-rl;
  font-size: 11px;
  letter-spacing: 0.2em;
  padding-right: 7px;
  border-right: 1px solid #9db6c9;
  color: #38506b;
}

.login-art-verse > * {
  display: block;
}

.login-art-verse strong {
  font: 700 clamp(30px, 3.2vw, 42px) / 1.25 var(--font-serif);
  letter-spacing: 0.12em;
}

.login-art-verse strong:nth-child(2) {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
  padding-left: 15px;
  color: #365ce0;
}

.login-art-verse strong:nth-child(2)::before {
  content: '';
  width: 32px;
  border-top: 2px solid #6591db;
}

.login-art-verse b {
  margin-top: 16px;
  font-size: 14px;
  letter-spacing: 0.12em;
}

.login-art-verse small {
  margin-top: 5px;
  font-size: 12px;
  color: #4b5d76;
}

.login-form-pane {
  min-width: 0;
  align-self: center;
  padding: 36px 42px;
}

.login-form-pane form {
  display: grid;
  gap: 14px;
}

.login-form-pane h2 {
  margin: 0;
  font-size: 26px;
  line-height: 1.22;
  font-weight: 800;
}

.login-sub {
  margin: -6px 0 8px;
  color: var(--text-muted, #556783);
  font-size: 13px;
}

.login-form-pane label {
  display: grid;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary, #41536e);
}

.icon-field {
  position: relative;
}

.login-input-icon {
  position: absolute;
  left: 12px;
  bottom: 13px;
  display: flex;
  color: var(--text-muted, #60738a);
  pointer-events: none;
}

.login-form-pane input:not([type="checkbox"]) {
  box-sizing: border-box;
  width: 100%;
  height: 42px;
  padding: 0 38px 0 38px;
  border: 1px solid var(--border-strong, #bfcede);
  border-radius: 10px;
  background: var(--bg-subtle, #f2f5fa);
  font-size: 14px;
  color: var(--text-primary, #182537);
  outline: none;
}

.login-form-pane input:not([type="checkbox"]):focus {
  border-color: var(--accent);
  background: var(--bg-card-solid);
  box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.18);
}

.code-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
}

.code-row input {
  padding-left: 12px !important;
  padding-right: 12px !important;
}

.code-btn {
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
  padding: 0 14px;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
}

.login-password-field {
  position: relative;
}

.login-forgot {
  position: absolute;
  right: 0;
  top: -2px;
  z-index: 1;
  border: 0;
  background: transparent;
  color: #236ca8;
  font-size: 12px;
  cursor: pointer;
}

.pwd-eye {
  position: absolute;
  right: 6px;
  bottom: 4px;
  width: 34px;
  height: 34px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.login-remember {
  display: flex !important;
  gap: 7px;
  align-items: center;
  cursor: pointer;
  font-weight: 400 !important;
}

.login-remember input {
  width: 15px !important;
  height: 15px !important;
  margin: 0;
  accent-color: #167dc3;
}

button.primary {
  width: 100%;
  min-height: 44px;
  border: 0;
  border-radius: 11px;
  color: #ffffff;
  font-size: 14.5px;
  font-weight: 700;
  cursor: pointer;
  background: linear-gradient(110deg, #087db6, #4753d2 65%, #7340d6);
  box-shadow: 0 8px 22px rgba(71, 83, 210, 0.28);
  transition: filter 0.18s ease, transform 0.18s ease;
}

button.primary:hover:not(:disabled) {
  filter: brightness(1.06);
  transform: translateY(-1px);
}

button.primary:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.login-register {
  text-align: center;
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--text-muted, #556783);
}

.login-register button {
  border: 0;
  background: transparent;
  color: #236ca8;
  font-weight: 600;
  cursor: pointer;
}

.membership-feedback {
  margin: 0;
  padding: 9px 12px;
  border-radius: 9px;
  font-size: 12.5px;
  background: var(--ok-soft);
  color: var(--ok);
}

.membership-feedback.err {
  background: var(--danger-soft);
  color: var(--danger);
}
</style>
