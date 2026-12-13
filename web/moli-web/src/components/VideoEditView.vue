<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from 'vue';
import { CREDIT_MODELS } from '../data/catalog';
import {
  runCreditTextModel,
  sendAssistantMessage,
  type EditPlanItem,
  type MoliUser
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
    mode?: 'normal' | 'interactive';
    planId?: string;
    createNew?: boolean;
    nonce: number;
  };
}>();

const emit = defineEmits<{
  (e: 'refresh-account'): void;
}>();

const textModels = CREDIT_MODELS.filter((m) => m.kind === 'text');
const selectedModel = ref(getAgentModelForRole('editing', 'deepseek-v4.1-flash-1017-3'));

const sub = ref<'normal' | 'interactive'>('normal');
const editBrief = ref('');
const planResult = ref('');
const activeEditId = ref('');
const busy = ref(false);
const syncNote = ref('');

function loadSavedEdits(): EditPlanItem[] {
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEYS.editPlans) || '[]');
    return Array.isArray(arr) ? (arr as EditPlanItem[]) : [];
  } catch {
    return [];
  }
}

const savedEdits = ref<EditPlanItem[]>(loadSavedEdits());

// 页面销毁、账号切换或输入变更后，旧请求不能更新当前方案。
const owner = LS_KEYS;
const uid = props.user?.id;
let mounted = true;
let revision = 0;
onBeforeUnmount(() => { mounted = false; });
function current() {
  return mounted && !!uid && uid === props.user?.id && owner === LS_KEYS;
}
watch([sub, activeEditId, editBrief], () => { revision++; }, { flush: 'sync' });

function persistPlans(next: EditPlanItem[], tag: string) {
  if (!current()) return false;
  try {
    const stored = JSON.parse(localStorage.getItem(owner.editPlans) || '[]');
    if (!Array.isArray(stored) || JSON.stringify(stored) !== JSON.stringify(savedEdits.value)) {
      throw new Error('本机方案有变更，请先导出当前内容，再重新打开。');
    }
    localStorage.setItem(owner.editPlans, JSON.stringify(next));
  } catch (err) {
    syncNote.value = '未写入本机，已暂停同步。请先导出当前方案。' + (err as Error).message;
    return false;
  }
  savedEdits.value = next;
  syncNote.value = '';
  scheduleCloudSync(tag, 600);
  return true;
}

function openEditItem(item: EditPlanItem) {
  revision++;
  activeEditId.value = item.id;
  sub.value = item.mode;
  editBrief.value = item.brief;
  planResult.value = item.planOutput;
  syncNote.value = '';
}

function resetNewEdit() {
  revision++;
  activeEditId.value = '';
  editBrief.value = '';
  planResult.value = '';
  syncNote.value = '已新建空白剪辑方案。';
}

watch(
  () => props.intent?.nonce,
  () => {
    const it = props.intent;
    if (!it || !it.nonce) return;
    if (it.mode) sub.value = it.mode;
    if (it.createNew) {
      resetNewEdit();
      return;
    }
    if (it.planId) {
      const hit = savedEdits.value.find((e) => e.id === it.planId);
      if (hit) openEditItem(hit);
    }
  },
  { immediate: true }
);

watch(cloudSyncTick, () => {
  if (!current()) return;
  const latest = loadSavedEdits();
  if (JSON.stringify(latest) !== JSON.stringify(savedEdits.value)) revision++;
  savedEdits.value = latest;
  const configured = getAgentModelForRole('editing', 'deepseek-v4.1-flash-1017-3');
  if (configured) selectedModel.value = configured;
});

function saveEditRecord(mode: EditPlanItem['mode'], brief: string, output: string) {
  const existingIdx = activeEditId.value ? savedEdits.value.findIndex((x) => x.id === activeEditId.value) : -1;
  const item: EditPlanItem = {
    id: existingIdx >= 0 ? savedEdits.value[existingIdx].id : `ep-${Date.now()}`,
    mode,
    title: brief.trim().split(/\r?\n/)[0]?.slice(0, 26) || '阿准剪辑轨道方案',
    brief: brief.trim(),
    planOutput: output,
    updatedAt: new Date().toISOString().slice(0, 10)
  };
  const next = [...savedEdits.value];
  if (existingIdx >= 0) next[existingIdx] = item;
  else next.unshift(item);
  if (persistPlans(next, '剪辑方案')) activeEditId.value = item.id;
}

function deleteSavedEdit(id: string) {
  const next = savedEdits.value.filter((item) => item.id !== id);
  if (persistPlans(next, '删除剪辑方案') && activeEditId.value === id) {
    resetNewEdit();
    syncNote.value = '';
  }
}

async function makeEditPlan() {
  if (!editBrief.value.trim() || busy.value) return;
  if (!current()) return;
  const start = revision;
  busy.value = true;
  syncNote.value = '正在生成剪辑方案…';
  const sys =
    '你是墨鲤内置剪辑指导「阿准」，擅长输出精准的竖屏成片时间轴剪辑表（毫秒级切点、保对白防截断、BGM情绪起伏与剪映轨道布局）。';
  const prompt = `剪辑模式：${sub.value === 'normal' ? '正常保对白混剪' : '互动剧分支剪辑'}\n素材与成片目标：\n${editBrief.value}`;
  try {
    const messages = [{ role: 'system' as const, content: sys }, { role: 'user' as const, content: prompt }];
    const free = selectedModel.value === 'builtin-free';
    const res = free ? await sendAssistantMessage(messages)
      : await runCreditTextModel({ model: selectedModel.value, messages, maxTokens: 3000 });
    if (!current()) return;
    if (!free) emit('refresh-account');
    if (start !== revision) {
      syncNote.value = '方案或输入已更改，未用旧回复覆盖当前内容。';
      return;
    }
    const out = res.content || '';
    if (!out.trim() || (res.finishReason && res.finishReason !== 'stop' && res.finishReason !== 'end_turn')) {
      syncNote.value = '模型没有返回完整方案，原方案已保留。';
      return;
    }
    planResult.value = out;
    saveEditRecord(sub.value, editBrief.value, out);
  } catch (err) {
    if (current() && start === revision) syncNote.value = '规划失败，已保留原方案。' + (err as Error).message;
    else if (current()) syncNote.value = '方案已变更，原请求已结束。';
  } finally {
    busy.value = false;
  }
}

function exportPlan() {
  if (!planResult.value) return;
  exportTextFile(`墨鲤剪辑方案-${new Date().toISOString().slice(0, 10)}`, planResult.value, 'txt');
}
</script>

<template>
  <div class="edit-page">
    <div class="e-bar moli-card">
      <div class="e-tabs">
        <button type="button" :class="{ active: sub === 'normal' }" @click="sub = 'normal'">正常剪辑</button>
        <button type="button" :class="{ active: sub === 'interactive' }" @click="sub = 'interactive'">互动剧剪辑</button>
      </div>
      <div class="e-tools">
        <select v-model="selectedModel" class="moli-input e-sel">
          <option value="builtin-free">内置助手（免费 300 轮/天）</option>
          <option v-for="m in textModels" :key="m.id" :value="m.id">{{ m.name }} · {{ m.rateLabel }}</option>
        </select>
        <button class="moli-btn" type="button" @click="resetNewEdit">+ 新方案</button>
        <button v-if="planResult" class="moli-btn soft" type="button" @click="exportPlan">
          <MoliIcons name="download" :size="14" />
          导出剪辑轨道表
        </button>
      </div>
    </div>

    <div class="e-grid">
      <section class="e-card moli-card">
        <h3>阿准智能剪辑 · 时间轴与保对白混剪规划</h3>
        <p class="e-sub">输入你的分镜时长、对白台词与情绪节奏要求，阿准为你生成清晰轨道切点与剪映微调清单。</p>
        <textarea
          v-model="editBrief"
          class="moli-input"
          rows="6"
          placeholder="例如：第 1 集 60 秒竖屏短剧，前 3 秒抛出关键冲突，第 18 秒镜头切换亮证反杀，最后 5 秒留悬念钩子…"
        />
        <button class="moli-btn primary" type="button" :disabled="busy || !editBrief.trim()" @click="makeEditPlan">
          <MoliIcons name="spark" :size="15" />
          {{ busy ? '阿准排轨中…' : '生成智能剪辑方案' }}
        </button>
        <p role="status" class="e-sub">{{ syncNote || cloudSyncMessage }}</p>
        <pre v-if="planResult" class="e-out">{{ planResult }}</pre>
      </section>

      <aside class="e-card moli-card">
        <h3>本机剪辑方案（{{ savedEdits.length }}）</h3>
        <p v-if="!savedEdits.length" class="e-sub">生成的剪辑轨道表会自动保存并同步至云存储。</p>
        <div v-else class="hist-list">
          <div
            v-for="item in savedEdits"
            :key="item.id"
            class="hist-item"
            :class="{ active: item.id === activeEditId }"
            @click="openEditItem(item)"
          >
            <div>
              <strong>{{ item.title }}</strong>
              <span>{{ item.mode === 'normal' ? '正常剪辑' : '互动剧剪辑' }} · {{ item.updatedAt }}</span>
            </div>
            <button type="button" class="del-x" title="删除方案" @click.stop="deleteSavedEdit(item.id)">×</button>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.edit-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.e-bar {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.e-tabs {
  display: inline-flex;
  gap: 5px;
  padding: 4px;
  border-radius: 12px;
  background: var(--bg-subtle);
}

.e-tabs button {
  border: 0;
  padding: 7px 14px;
  border-radius: 9px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.e-tabs button.active {
  background: var(--bg-card-solid);
  color: var(--accent);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
}

.e-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.e-sel {
  width: 240px;
}

.e-grid {
  display: grid;
  grid-template-columns: 1.5fr 0.75fr;
  gap: 16px;
  align-items: start;
}

.e-card {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.e-card h3 {
  margin: 0;
  font-size: 16.5px;
}

.e-sub {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.e-out {
  margin: 0;
  padding: 14px;
  border-radius: 12px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  white-space: pre-wrap;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.7;
  max-height: 420px;
  overflow-y: auto;
}

.hist-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.hist-item {
  padding: 10px 12px;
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

@media (max-width: 960px) {
  .e-grid {
    grid-template-columns: 1fr;
  }
}
</style>
