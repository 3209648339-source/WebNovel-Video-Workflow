<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { CREDIT_MODELS } from '../data/catalog';
import {
  runCreditImageModel,
  runCreditTextModel,
  runCreditVideoModel,
  saveCloudCover,
  sendAssistantMessage,
  type MoliUser,
  type VideoPlanItem
} from '../services/api';
import {
  LS_KEYS,
  cloudSyncTick,
  cloudSyncMessage,
  getAgentModelForRole,
  scheduleCloudSync
} from '../services/cloudSync';
import { exportTextFile } from '../utils/craftEngine';
import MoliIcons from './MoliIcons.vue';

const props = defineProps<{
  user: MoliUser | null;
  intent?: {
    script?: string;
    mode?: 'ai-short' | 'sinking' | 'interactive';
    planId?: string;
    createNew?: boolean;
    nonce: number;
  };
}>();

const emit = defineEmits<{
  (e: 'refresh-account'): void;
}>();

const sub = ref<'ai-short' | 'sinking' | 'interactive'>('sinking');
const scriptInput = ref('');
const planOutput = ref('');
const planBusy = ref(false);
const planSyncNote = ref('');
const activePlanId = ref('');

const textModels = CREDIT_MODELS.filter((m) => m.kind === 'text');
const imageModels = CREDIT_MODELS.filter((m) => m.kind === 'image');
const videoModels = CREDIT_MODELS.filter((m) => m.kind === 'video');

const selectedPlanModel = ref(getAgentModelForRole('videoPlan', 'deepseek-v4.1-flash-1017-3'));
const selectedImgModel = ref('gpt-image-2.6');
const selectedVidModel = ref('agnes-video-2.5-flash');

const currentVideoModelSpec = computed(
  () => videoModels.find((m) => m.id === selectedVidModel.value) || videoModels[0]
);
const videoResolution = ref('720p');
const videoSeconds = ref(5);
const videoRatio = ref<'9:16' | '16:9' | '1:1' | '4:3' | '3:4'>('9:16');
const useKeyframeAsRef = ref(false);
const videoPrompt = ref('');
const videoUrl = ref('');
const videoBusy = ref(false);
const videoMsg = ref('');

const keyframePrompt = ref('');
const keyframeImg = ref('');
const mediaBusy = ref(false);
const mediaMsg = ref('');

watch(selectedVidModel, () => {
  const spec = currentVideoModelSpec.value;
  if (!spec) return;
  if (spec.resolutions?.length && !spec.resolutions.includes(videoResolution.value)) {
    videoResolution.value = spec.resolutions[0];
  }
  if (spec.clipSeconds) {
    videoSeconds.value = spec.clipSeconds;
  } else {
    const min = spec.minSeconds || 4;
    const max = spec.maxSeconds || 12;
    if (videoSeconds.value < min || videoSeconds.value > max) {
      videoSeconds.value = Math.min(max, Math.max(min, 5));
    }
  }
  if (!spec.supportsRefImage) {
    useKeyframeAsRef.value = false;
  }
});

function loadSavedPlans(): VideoPlanItem[] {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEYS.videoPlans) || '[]');
    return Array.isArray(arr) ? (arr as VideoPlanItem[]) : [];
  } catch {
    return [];
  }
}

const savedPlans = ref<VideoPlanItem[]>(loadSavedPlans());

// 页面销毁、账号切换或输入变更后，旧请求不能更新当前方案。
const owner = LS_KEYS;
const uid = props.user?.id;
let mounted = true;
let revision = 0;
onBeforeUnmount(() => { mounted = false; });
function current() {
  return mounted && !!uid && uid === props.user?.id && owner === LS_KEYS;
}
let frameVersion = 0;
let videoVersion = 0;
watch([sub, activePlanId, scriptInput], () => {
  revision++;
  if (mediaBusy.value) mediaMsg.value = '';
  if (videoBusy.value) videoMsg.value = '';
}, { flush: 'sync' });
watch([keyframePrompt, selectedImgModel], () => {
  frameVersion++;
  if (mediaBusy.value) mediaMsg.value = '';
}, { flush: 'sync' });
watch([videoPrompt, keyframePrompt, selectedVidModel, videoSeconds, videoResolution, videoRatio, useKeyframeAsRef, keyframeImg], () => {
  videoVersion++;
  if (videoBusy.value) videoMsg.value = '';
}, { flush: 'sync' });

function persistPlans(next: VideoPlanItem[], tag: string) {
  if (!current()) return false;
  try {
    const stored = JSON.parse(localStorage.getItem(owner.videoPlans) || '[]');
    if (!Array.isArray(stored) || JSON.stringify(stored) !== JSON.stringify(savedPlans.value)) {
      throw new Error('本机方案有变更，请先导出当前内容，再重新打开。');
    }
    localStorage.setItem(owner.videoPlans, JSON.stringify(next));
  } catch (err) {
    planSyncNote.value = '未写入本机，已暂停同步。请先导出当前方案。' + (err as Error).message;
    return false;
  }
  savedPlans.value = next;
  planSyncNote.value = '';
  scheduleCloudSync(tag, 600);
  return true;
}

function openSavedPlan(item: VideoPlanItem) {
  revision++;
  activePlanId.value = item.id;
  sub.value = item.mode;
  scriptInput.value = item.scriptInput;
  planOutput.value = item.planOutput;
  videoUrl.value = item.videoUrl || '';
  videoPrompt.value = '';
  keyframePrompt.value = '';
  keyframeImg.value = item.keyframeUrl || '';
  useKeyframeAsRef.value = false;
  planSyncNote.value = mediaMsg.value = videoMsg.value = '';
}

function resetNewPlan() {
  revision++;
  activePlanId.value = '';
  scriptInput.value = '';
  planOutput.value = '';
  videoPrompt.value = '';
  videoUrl.value = '';
  keyframePrompt.value = keyframeImg.value = '';
  mediaMsg.value = videoMsg.value = '';
  useKeyframeAsRef.value = false;
  planSyncNote.value = '已新建空白视频分镜草稿。';
}

watch(
  () => props.intent?.nonce,
  () => {
    const it = props.intent;
    if (!it || !it.nonce) return;
    if (it.mode) sub.value = it.mode;
    if (it.createNew) {
      resetNewPlan();
      if (it.script?.trim()) {
        scriptInput.value = it.script;
        planSyncNote.value = '已带入本集剧本。核对后再生成分镜。';
      }
      return;
    }
    if (it.planId) {
      const hit = savedPlans.value.find((x) => x.id === it.planId);
      if (hit) openSavedPlan(hit);
    }
  },
  { immediate: true }
);

watch(cloudSyncTick, () => {
  if (!current()) return;
  const latest = loadSavedPlans();
  if (JSON.stringify(latest) !== JSON.stringify(savedPlans.value)) {
    revision++;
    if (mediaBusy.value) mediaMsg.value = '';
    if (videoBusy.value) videoMsg.value = '';
  }
  savedPlans.value = latest;
  const configured = getAgentModelForRole('videoPlan', 'deepseek-v4.1-flash-1017-3');
  if (configured) selectedPlanModel.value = configured;
});

function saveVideoPlanRecord(mode: VideoPlanItem['mode'], input: string, output: string, extra?: { videoUrl?: string; keyframeUrl?: string }) {
  const existingIdx = activePlanId.value ? savedPlans.value.findIndex((p) => p.id === activePlanId.value) : -1;
  const item: VideoPlanItem = {
    id: existingIdx >= 0 ? savedPlans.value[existingIdx].id : `vp-${Date.now()}`,
    mode,
    title: input.trim().split(/\r?\n/)[0]?.slice(0, 26) || '望舒分镜规划',
    scriptInput: input.trim(),
    planOutput: output,
    videoUrl: extra?.videoUrl ?? (existingIdx >= 0 ? savedPlans.value[existingIdx].videoUrl : undefined),
    keyframeUrl: extra?.keyframeUrl ?? (existingIdx >= 0 ? savedPlans.value[existingIdx].keyframeUrl : undefined),
    updatedAt: new Date().toISOString().slice(0, 10)
  };
  const next = [...savedPlans.value];
  if (existingIdx >= 0) next[existingIdx] = item;
  else next.unshift(item);
  if (persistPlans(next, '分镜方案')) activePlanId.value = item.id;
}

function deleteSavedPlan(id: string) {
  const next = savedPlans.value.filter((item) => item.id !== id);
  if (persistPlans(next, '删除分镜方案') && activePlanId.value === id) {
    resetNewPlan();
    planSyncNote.value = '';
  }
}

async function generateShotPlan() {
  if (!scriptInput.value.trim() || planBusy.value) return;
  if (!current()) return;
  const start = revision;
  planBusy.value = true;
  planSyncNote.value = '正在生成分镜方案…';
  const sys =
    '你是墨鲤内置制片专员「望舒」，擅长把剧本拆成极简低抽卡电影化分镜（单节≤15秒、景别+运镜+接镜清晰、声线与人物外貌锚点锁死）。请直接输出可直接投入生图/生视频的完整分镜表。';
  const prompt = `项目类型：${sub.value === 'sinking' ? '下沉剧创作' : sub.value === 'ai-short' ? 'AI 短片创作' : '互动剧创作'}\n输入剧本：\n${scriptInput.value}`;
  try {
    const messages = [{ role: 'system' as const, content: sys }, { role: 'user' as const, content: prompt }];
    const free = selectedPlanModel.value === 'builtin-free';
    const res = free ? await sendAssistantMessage(messages)
      : await runCreditTextModel({ model: selectedPlanModel.value, messages, maxTokens: 3500 });
    if (!current()) return;
    if (!free) emit('refresh-account');
    if (start !== revision) {
      planSyncNote.value = '方案或输入已更改，未用旧回复覆盖当前内容。';
      return;
    }
    const out = res.content || '';
    if (!out.trim() || (res.finishReason && res.finishReason !== 'stop' && res.finishReason !== 'end_turn')) {
      planSyncNote.value = '模型没有返回完整方案，原方案已保留。';
      return;
    }
    planOutput.value = out;
    saveVideoPlanRecord(sub.value, scriptInput.value, out);
    if (!videoPrompt.value.trim()) videoPrompt.value = out.slice(0, 320);
  } catch (err) {
    if (current() && start === revision) planSyncNote.value = '规划失败，已保留原方案。' + (err as Error).message;
    else if (current()) planSyncNote.value = '方案已变更，原请求已结束。';
  } finally {
    planBusy.value = false;
  }
}

async function generateKeyframe() {
  if (!current() || !keyframePrompt.value.trim() || mediaBusy.value) return;
  const start = revision;
  const frame = frameVersion;
  const valid = () => current() && start === revision && frame === frameVersion;
  mediaBusy.value = true;
  mediaMsg.value = `正在调用 ${selectedImgModel.value} 绘制角色/场景关键帧…`;
  try {
    const res = await runCreditImageModel({
      model: selectedImgModel.value,
      prompt: keyframePrompt.value.trim(),
      size: selectedImgModel.value.startsWith('gpt-image-') ? '1024x1536' : '2K',
      ratio: '9:16'
    });
    if (!valid()) return;
    if (!res.imageSrc?.trim()) throw new Error('模型未返回关键帧，已保留旧图。');
    keyframeImg.value = res.imageSrc;
    emit('refresh-account');
    mediaMsg.value = `关键帧已生成（模型 ${res.model} · 实扣 ${res.chargedPoints ?? 0} 积分）`;
    if (res.imageSrc.startsWith('data:image/')) {
      try {
        const saved = await saveCloudCover(res.imageSrc, `keyframe-${sub.value}`);
        if (!valid()) return;
        if (!saved.ok) throw new Error('云端未确认写入。');
        mediaMsg.value = `关键帧已生成并自动存入雨云 ${saved.bucket}（${(saved.bytes / 1024).toFixed(1)} KB · 实扣 ${res.chargedPoints ?? 0} 积分）`;
      } catch (err) {
        if (valid()) mediaMsg.value = '关键帧已生成，云端保存失败，请先保存图片。' + (err as Error).message;
      }
    }
  } catch (err) {
    if (valid()) mediaMsg.value = `生图失败：${(err as Error).message}`;
  } finally {
    mediaBusy.value = false;
  }
}

async function generatePreviewVideo() {
  const prompt = (videoPrompt.value.trim() || keyframePrompt.value.trim());
  if (!current() || !prompt || videoBusy.value) return;
  const start = revision;
  const video = videoVersion;
  const valid = () => current() && start === revision && video === videoVersion;
  videoBusy.value = true;
  videoMsg.value = `正在调用 ${selectedVidModel.value}（${videoResolution.value} · ${videoSeconds.value}s · ${videoRatio.value}）生成视频，请耐心等待约 30–120 秒…`;
  try {
    const refs =
      useKeyframeAsRef.value &&
      currentVideoModelSpec.value?.supportsRefImage &&
      keyframeImg.value.startsWith('data:image/')
        ? [keyframeImg.value]
        : undefined;
    const res = await runCreditVideoModel({
      model: selectedVidModel.value,
      prompt,
      seconds: videoSeconds.value,
      resolution: videoResolution.value,
      ratio: videoRatio.value,
      images: refs
    });
    if (!valid()) return;
    if (!res.videoUrl?.trim()) throw new Error('模型未返回视频地址，已保留原预览。');
    videoUrl.value = res.videoUrl;
    const costTxt =
      res.funding === 'developer_test'
        ? `开发者测试通道（应扣 ${res.quotedPoints ?? 0} 分，实扣 0 分）`
        : `实扣 ${res.chargedPoints ?? 0} 积分`;
    saveVideoPlanRecord(sub.value, scriptInput.value || prompt, planOutput.value || prompt, { videoUrl: res.videoUrl });
    videoMsg.value = `视频已生成 · ${res.model} · ${costTxt}`;
    emit('refresh-account');
  } catch (err) {
    if (valid()) videoMsg.value = `视频生成失败：${(err as Error).message}`;
  } finally {
    videoBusy.value = false;
  }
}
</script>

<template>
  <div class="video-page">
    <div class="v-bar moli-card">
      <div class="v-tabs">
        <button type="button" :class="{ active: sub === 'ai-short' }" @click="sub = 'ai-short'">AI 短片创作</button>
        <button type="button" :class="{ active: sub === 'sinking' }" @click="sub = 'sinking'">下沉剧创作</button>
        <button type="button" :class="{ active: sub === 'interactive' }" @click="sub = 'interactive'">互动剧创作</button>
      </div>
      <div class="v-models">
        <span>分镜模型：</span>
        <select v-model="selectedPlanModel" class="moli-input v-sel">
          <option value="builtin-free">内置助手（免费 300 轮/天）</option>
          <option v-for="tm in textModels" :key="tm.id" :value="tm.id">{{ tm.name }} · {{ tm.rateLabel }}</option>
        </select>
        <button class="moli-btn" type="button" @click="resetNewPlan">+ 新方案</button>
      </div>
    </div>

    <div class="v-grid">
      <section class="v-card moli-card">
        <div class="v-card-head">
          <h3>望舒制片 · 剧本转四阶段分镜规划</h3>
          <button
            v-if="planOutput"
            class="mini-btn"
            type="button"
            @click="exportTextFile(`望舒分镜-${sub}`, planOutput, 'txt')"
          >
            导出 TXT
          </button>
        </div>
        <textarea
          v-model="scriptInput"
          class="moli-input"
          rows="7"
          placeholder="粘贴你在「剧本创作台」定稿的分集剧本，望舒自动拆出角色定妆、场景锚点与 15 秒镜头分镜表…"
        />
        <button class="moli-btn primary" type="button" :disabled="planBusy || !scriptInput.trim()" @click="generateShotPlan">
          <MoliIcons name="spark" :size="15" />
          {{ planBusy ? '望舒规划中…' : '一键拆解电影化分镜表' }}
        </button>
        <p role="status" class="v-msg">{{ planSyncNote || cloudSyncMessage }}</p>
        <pre v-if="planOutput" class="v-out">{{ planOutput }}</pre>

        <div v-if="savedPlans.length" class="hist-box">
          <h4>本机分镜方案（{{ savedPlans.length }}）</h4>
          <div class="hist-list">
            <div
              v-for="p in savedPlans"
              :key="p.id"
              class="hist-item"
              :class="{ active: p.id === activePlanId }"
              @click="openSavedPlan(p)"
            >
              <div>
                <strong>{{ p.title }}</strong>
                <span>{{ p.mode === 'sinking' ? '下沉剧' : p.mode === 'ai-short' ? 'AI 短片' : '互动剧' }} · {{ p.updatedAt }}</span>
              </div>
              <button type="button" class="del-x" title="删除方案" @click.stop="deleteSavedPlan(p.id)">×</button>
            </div>
          </div>
        </div>
      </section>

      <div class="v-right-col">
        <section class="v-card moli-card">
          <h3>角色定妆 / 场景关键帧工坊</h3>
          <select v-model="selectedImgModel" class="moli-input">
            <option v-for="im in imageModels" :key="im.id" :value="im.id">{{ im.name }} · {{ im.rateLabel }}</option>
          </select>
          <textarea v-model="keyframePrompt" class="moli-input" rows="3" placeholder="描述这一镜的人物、动作、场景和构图" />
          <button class="moli-btn soft" type="button" :disabled="mediaBusy || !keyframePrompt.trim()" @click="generateKeyframe">
            <MoliIcons name="spark" :size="15" />
            {{ mediaBusy ? '绘制关键帧中…' : '生成 9:16 关键帧参考图' }}
          </button>
          <p v-if="mediaMsg" class="v-msg">{{ mediaMsg }}</p>
          <div v-if="keyframeImg" class="kf-preview">
            <img :src="keyframeImg" alt="关键帧预览" />
          </div>
        </section>

        <section class="v-card moli-card">
          <h3>云端 AI 视频生成（直连 9 款月卡视频模型）</h3>
          <select v-model="selectedVidModel" class="moli-input">
            <option v-for="vm in videoModels" :key="vm.id" :value="vm.id">{{ vm.name }} · {{ vm.rateLabel }}</option>
          </select>

          <div class="vid-specs">
            <label>
              <span>分辨率</span>
              <select v-model="videoResolution" class="moli-input">
                <option v-for="r in currentVideoModelSpec?.resolutions || ['720p']" :key="r" :value="r">{{ r }}</option>
              </select>
            </label>
            <label>
              <span>时长（秒）</span>
              <input
                v-model.number="videoSeconds"
                type="number"
                class="moli-input"
                :disabled="Boolean(currentVideoModelSpec?.clipSeconds)"
                :min="currentVideoModelSpec?.clipSeconds || currentVideoModelSpec?.minSeconds || 4"
                :max="currentVideoModelSpec?.clipSeconds || currentVideoModelSpec?.maxSeconds || 12"
              />
            </label>
            <label>
              <span>画幅</span>
              <select v-model="videoRatio" class="moli-input">
                <option value="9:16">9:16 竖屏</option>
                <option value="16:9">16:9 横屏</option>
                <option value="1:1">1:1 方形</option>
                <option value="3:4">3:4</option>
                <option value="4:3">4:3</option>
              </select>
            </label>
          </div>

          <label v-if="currentVideoModelSpec?.supportsRefImage && keyframeImg.startsWith('data:image/')" class="ref-check">
            <input v-model="useKeyframeAsRef" type="checkbox" />
            <span>以当前生成的关键帧作为首帧参考（图生视频）</span>
          </label>

          <textarea
            v-model="videoPrompt"
            class="moli-input"
            rows="3"
            placeholder="输入单镜动态运镜与人物动作描述（留空则沿用上方关键帧描述）…"
          />

          <button class="moli-btn primary" type="button" :disabled="videoBusy" @click="generatePreviewVideo">
            <MoliIcons name="spark" :size="15" />
            {{ videoBusy ? '云端视频渲染中…' : '立即生成云端预览视频' }}
          </button>
          <p v-if="videoMsg" class="v-msg">{{ videoMsg }}</p>

          <div v-if="videoUrl" class="vid-preview">
            <video :src="videoUrl" controls playsinline />
            <a class="moli-btn soft" :href="videoUrl" target="_blank" rel="noopener noreferrer">
              <MoliIcons name="download" :size="14" />
              新窗口打开 / 下载成片
            </a>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.video-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.v-bar {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.v-tabs {
  display: inline-flex;
  gap: 5px;
  padding: 4px;
  border-radius: 12px;
  background: var(--bg-subtle);
}

.v-tabs button {
  border: 0;
  padding: 7px 14px;
  border-radius: 9px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.v-tabs button.active {
  background: var(--bg-card-solid);
  color: var(--accent);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
}

.v-models {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-muted);
  flex-wrap: wrap;
}

.v-sel {
  width: 240px;
}

.v-grid {
  display: grid;
  grid-template-columns: 1.15fr 1fr;
  gap: 16px;
  align-items: start;
}

.v-right-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.v-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.v-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.v-card h3 {
  margin: 0;
  font-size: 16px;
}

.mini-btn {
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border-radius: 7px;
  padding: 4px 9px;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
}

.v-out {
  margin: 0;
  padding: 12px;
  border-radius: 11px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  white-space: pre-wrap;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.65;
  max-height: 320px;
  overflow-y: auto;
}

.v-msg {
  margin: 0;
  font-size: 12.5px;
  color: var(--accent);
}

.kf-preview img {
  width: 100%;
  max-width: 260px;
  border-radius: 12px;
  display: block;
}

.vid-specs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.vid-specs label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.ref-check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-secondary);
  cursor: pointer;
}

.vid-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.vid-preview video {
  width: 100%;
  max-height: 360px;
  border-radius: 12px;
  background: #000;
}

.hist-box {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hist-box h4 {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.hist-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hist-item {
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid transparent;
  display: flex;
  justify-content: space-between;
  align-items: center;
  cursor: pointer;
}

.hist-item.active {
  background: var(--bg-active);
  border-color: rgba(56, 189, 248, 0.4);
}

.hist-item strong {
  display: block;
  font-size: 13px;
}

.hist-item span {
  font-size: 11.5px;
  color: var(--text-muted);
}

.del-x {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 14px;
  cursor: pointer;
}

.del-x:hover {
  color: var(--danger);
}

@media (max-width: 1020px) {
  .v-grid {
    grid-template-columns: 1fr;
  }
}
</style>
