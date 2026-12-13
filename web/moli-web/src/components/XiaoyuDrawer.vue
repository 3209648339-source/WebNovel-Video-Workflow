<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { CREDIT_MODELS } from '../data/catalog';
import {
  fetchAssistantQuota,
  runCreditTextModel,
  sendAssistantMessage,
  synthesizeAssistantVoice,
  type MoliUser
} from '../services/api';
import { LS_KEYS, cloudSyncTick, getAgentModelForRole } from '../services/cloudSync';
import { asset } from '../utils/asset';
import MoliIcons from './MoliIcons.vue';

const props = defineProps<{
  open: boolean;
  dockSide: 'left' | 'right';
  user: MoliUser | null;
  liveConnected: boolean;
  initialPrompt?: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'set-dock', side: 'left' | 'right'): void;
  (e: 'open-agents'): void;
  (e: 'clear-prompt'): void;
  (e: 'open-login'): void;
}>();

interface ChatMsg {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  time: string;
}

const WELCOME_MSG: ChatMsg = {
  id: 1,
  role: 'assistant',
  content:
    '嗨，我是小鱼助手！随时帮你：\n• 拆解今日番茄 / 起点 / 抖音热榜爆点\n• 打磨黄金三章、去 AI 味、查人设崩塌与反派降智\n• 内置文字助手每日免费 300 轮，还可切换 19 款云端文字模型，每条回复都支持大肥鱼真实语音朗读。',
  time: '在线'
};

function loadHistory(): ChatMsg[] {
  try {
    const raw = localStorage.getItem(LS_KEYS.xiaoyuChat);
    const parsed = raw ? (JSON.parse(raw) as ChatMsg[]) : [];
    if (Array.isArray(parsed) && parsed.length) return parsed.slice(-40);
  } catch {
    // ignore
  }
  return [{ ...WELCOME_MSG }];
}

const selectedModel = ref(getAgentModelForRole('assistant', 'builtin-free'));
const textModels = CREDIT_MODELS.filter((m) => m.kind === 'text');
const input = ref('');
const sending = ref(false);
const quotaInfo = ref('');
const speakingId = ref<number | null>(null);
const voiceErr = ref('');
const scrollEl = ref<HTMLElement | null>(null);

const messages = ref<ChatMsg[]>(loadHistory());
let seq = messages.value.reduce((m, x) => Math.max(m, x.id || 0), 1);
let activeAudio: HTMLAudioElement | null = null;

const quickChips = [
  '结合番茄热榜出 3 个高留存新书脑洞',
  '帮我做一版 250 字高压短篇导语',
  '用番茄四大红线帮我自查大纲漏洞'
];

watch(
  messages,
  () => {
    try {
      localStorage.setItem(LS_KEYS.xiaoyuChat, JSON.stringify(messages.value.slice(-40)));
    } catch {
      // ignore
    }
  },
  { deep: true }
);

watch(cloudSyncTick, () => {
  const configured = getAgentModelForRole('assistant', 'builtin-free');
  if (configured) selectedModel.value = configured;
});

watch(
  () => props.initialPrompt,
  (val) => {
    if (val && props.open) {
      input.value = val;
      emit('clear-prompt');
    }
  },
  { immediate: true }
);

async function refreshQuota() {
  if (!props.user) return;
  try {
    const q = await fetchAssistantQuota();
    if (typeof q.remaining === 'number' && typeof q.limit === 'number') {
      quotaInfo.value = `免费内置助手今日剩余 ${q.remaining}/${q.limit} 轮`;
    }
  } catch {
    // non-blocking
  }
}

async function scrollToBottom() {
  await nextTick();
  if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
}

function clearChat() {
  messages.value = [{ ...WELCOME_MSG, id: ++seq }];
  voiceErr.value = '';
}

async function speakMessage(msg: ChatMsg) {
  if (speakingId.value === msg.id) {
    activeAudio?.pause();
    activeAudio = null;
    speakingId.value = null;
    return;
  }
  if (!props.user) {
    emit('open-login');
    return;
  }
  voiceErr.value = '';
  speakingId.value = msg.id;
  try {
    const res = await synthesizeAssistantVoice({
      text: msg.content,
      chatKey: `moli-web-${props.user.id}`,
      messageId: `xiaoyu-msg-${msg.id}`
    });
    if (activeAudio) {
      activeAudio.pause();
      activeAudio = null;
    }
    const audio = new Audio(`data:${res.mimeType || 'audio/wav'};base64,${res.audioBase64}`);
    activeAudio = audio;
    audio.onended = () => {
      if (speakingId.value === msg.id) speakingId.value = null;
    };
    audio.onerror = () => {
      if (speakingId.value === msg.id) speakingId.value = null;
      voiceErr.value = '浏览器音频播放失败，请检查音量或重试。';
    };
    await audio.play();
  } catch (err) {
    speakingId.value = null;
    voiceErr.value = `大肥鱼语音朗读失败：${(err as Error).message}`;
  }
}

async function handleSend(preset?: string) {
  const text = (preset ?? input.value).trim();
  if (!text || sending.value) return;
  if (!props.user) {
    emit('open-login');
    return;
  }
  input.value = '';
  voiceErr.value = '';
  const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  messages.value.push({ id: ++seq, role: 'user', content: text, time: nowStr });
  await scrollToBottom();

  sending.value = true;
  try {
    const history = messages.value
      .slice(-10)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
    const reqMessages = [
      {
        role: 'system' as const,
        content:
          '你是墨鲤创作软件的内置创作助手小鱼，熟悉网文创作、番茄四大红线与 2026 内容安全指南。回答简洁有活人感、直接给可执行方案，不废话。'
      },
      ...history
    ];
    let reply = '';
    if (selectedModel.value === 'builtin-free') {
      const res = await sendAssistantMessage(reqMessages);
      reply = res.content || '已收到你的请求，请重试获取完整回复。';
      if (res.quota && typeof res.quota.remaining === 'number' && typeof res.quota.limit === 'number') {
        quotaInfo.value = `免费内置助手今日剩余 ${res.quota.remaining}/${res.quota.limit} 轮`;
      }
    } else {
      const res = await runCreditTextModel({
        model: selectedModel.value,
        messages: reqMessages,
        maxTokens: 2048
      });
      reply = res.content || '模型返回为空，请重试。';
    }
    messages.value.push({ id: ++seq, role: 'assistant', content: reply, time: nowStr });
  } catch (err) {
    messages.value.push({
      id: ++seq,
      role: 'assistant',
      content: `请求未完成：${(err as Error).message || '请确认已登录并开通创作权限。'}`,
      time: nowStr
    });
  } finally {
    sending.value = false;
    await scrollToBottom();
  }
}

onMounted(() => {
  void refreshQuota();
  void scrollToBottom();
});
</script>

<template>
  <aside v-if="open" class="xiaoyu-panel moli-card">
    <div class="xy-head">
      <div class="xy-brand">
        <div class="pet-avatar" :style="{ backgroundImage: `url(${asset('dafeiyu-pet.webp')})` }" title="大肥鱼 · 小鱼助手" />
        <div>
          <h3>小鱼助手</h3>
        </div>
      </div>
      <div class="xy-controls">
        <button type="button" class="h-btn" :class="{ active: dockSide === 'left' }" @click="$emit('set-dock', 'left')">贴左</button>
        <button type="button" class="h-btn" :class="{ active: dockSide === 'right' }" @click="$emit('set-dock', 'right')">贴右</button>
        <button type="button" class="h-btn" title="清空当前对话" @click="clearChat">清空</button>
        <button type="button" class="ext-btn" @click="$emit('open-agents')">
          <i class="g-dot" />Agent
        </button>
        <button class="icon-close" type="button" aria-label="收起小鱼助手" @click="$emit('close')">
          <MoliIcons name="close" :size="15" />
        </button>
      </div>
    </div>

    <div class="xy-model-bar">
      <select v-model="selectedModel" class="model-select" aria-label="选择对话模型">
        <option value="builtin-free">内置助手（每日免费 300 轮 · DeepSeek V4.1）</option>
        <option v-for="m in textModels" :key="m.id" :value="m.id">
          {{ m.name }} · {{ m.rateLabel }}
        </option>
      </select>
      <span v-if="quotaInfo" class="quota-sub">{{ quotaInfo }}</span>
    </div>

    <p v-if="voiceErr" class="voice-err">{{ voiceErr }}</p>

    <div ref="scrollEl" class="xy-messages">
      <div v-for="msg in messages" :key="msg.id" class="msg-item" :class="msg.role">
        <div class="msg-bubble">
          <div class="msg-text">{{ msg.content }}</div>
          <div class="msg-foot">
            <button
              v-if="msg.role === 'assistant'"
              type="button"
              class="speak-btn"
              @click="speakMessage(msg)"
            >
              {{ speakingId === msg.id ? '■ 停止朗读' : '♪ 大肥鱼朗读' }}
            </button>
            <span class="msg-time">{{ msg.time }}</span>
          </div>
        </div>
      </div>
      <div v-if="sending" class="msg-item assistant">
        <div class="msg-bubble typing">小鱼正在翻阅资料与构思中…</div>
      </div>
    </div>

    <div class="xy-chips">
      <button v-for="chip in quickChips" :key="chip" type="button" @click="handleSend(chip)">
        {{ chip }}
      </button>
    </div>

    <form class="xy-composer" @submit.prevent="handleSend()">
      <textarea
        v-model="input"
        rows="2"
        placeholder="给小鱼发指令：拆榜、改导语、查人设漏洞…"
        @keydown.enter.exact.prevent="handleSend()"
      />
      <button
        class="koi-send-btn"
        :class="{ running: sending }"
        type="submit"
        :disabled="sending || !input.trim()"
        title="发送给小鱼"
      >
        <MoliIcons name="send-koi" :size="19" />
      </button>
    </form>
  </aside>
</template>

<style scoped>
.xiaoyu-panel {
  width: 368px;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 0;
  border-top: 0;
  border-bottom: 0;
  background: var(--bg-card-solid);
  flex-shrink: 0;
}

.xy-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}

.h-btn {
  border: 1px solid var(--border);
  background: var(--bg-card-solid);
  color: var(--text-secondary);
  border-radius: 7px;
  padding: 4px 7px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.h-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: transparent;
}

.ext-btn {
  border: 1px solid var(--border);
  background: var(--bg-card-solid);
  color: var(--text-primary);
  border-radius: 999px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.g-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
  display: inline-block;
}

.xy-head {
  padding: 12px 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--notice-bg);
}

.xy-brand {
  display: flex;
  align-items: center;
  gap: 9px;
}

.pet-avatar {
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background-color: var(--bg-card-solid);
  background-size: 300% 100%;
  background-position: 0% 50%;
  border: 1px solid var(--border);
}

.xy-brand h3 {
  margin: 0;
  font-size: 14.5px;
  font-weight: 850;
}

.icon-close {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-card);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.xy-model-bar {
  padding: 9px 12px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.model-select {
  width: 100%;
  padding: 7px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-subtle);
  font-size: 12px;
  font-weight: 600;
  outline: none;
}

.quota-sub {
  font-size: 11px;
  color: var(--text-muted);
}

.voice-err {
  margin: 6px 12px 0;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 11.5px;
}

.xy-messages {
  flex: 1;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.msg-item {
  display: flex;
}

.msg-item.user {
  justify-content: flex-end;
}

.msg-bubble {
  max-width: 88%;
  padding: 10px 13px;
  border-radius: 14px;
  font-size: 13px;
  line-height: 1.62;
  white-space: pre-wrap;
}

.msg-item.assistant .msg-bubble {
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  border-top-left-radius: 4px;
}

.msg-item.user .msg-bubble {
  background: var(--btn-bg);
  color: #fff;
  border-top-right-radius: 4px;
}

.msg-foot {
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.speak-btn {
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  padding: 0;
  cursor: pointer;
}

.speak-btn:hover {
  text-decoration: underline;
}

.msg-time {
  margin-left: auto;
  font-size: 10.5px;
  opacity: 0.65;
}

.typing {
  color: var(--accent);
  font-weight: 600;
}

.xy-chips {
  padding: 8px 12px 4px;
  display: flex;
  gap: 6px;
  overflow-x: auto;
}

.xy-chips button {
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border-radius: 999px;
  padding: 5px 10px;
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
}

.xy-chips button:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.xy-composer {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: flex-end;
  gap: 9px;
}

.xy-composer textarea {
  flex: 1;
  border: 1px solid var(--border-strong);
  border-radius: 13px;
  background: var(--bg-subtle);
  padding: 9px 11px;
  font-size: 13px;
  resize: none;
  outline: none;
}

.xy-composer textarea:focus {
  border-color: var(--accent);
  background: var(--bg-card-solid);
}

.koi-send-btn {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 0;
  background: var(--accent-grad);
  color: #fff;
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  box-shadow: 0 8px 20px rgba(79, 70, 229, 0.34);
  transition: transform 0.18s var(--ease-spring), filter 0.18s ease;
}

.koi-send-btn:hover:not(:disabled) {
  transform: translateY(-2px) scale(1.04);
  filter: brightness(1.08);
}

.koi-send-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

@media (max-width: 1180px) {
  .xiaoyu-panel {
    position: fixed;
    top: auto;
    right: 12px;
    bottom: 76px;
    z-index: 105;
    width: min(420px, calc(100vw - 24px));
    height: min(76vh, 620px);
    box-shadow: 0 28px 80px rgba(15, 23, 42, 0.34);
  }
}
</style>
