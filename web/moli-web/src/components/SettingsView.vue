<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { CREDIT_MODELS } from '../data/catalog';
import {
  fetchAssistantQuota,
  fetchCloudStorageStatus,
  fetchGatewayHealth,
  fetchNovelCatchStatus,
  fetchShopStatus,
  fetchVoiceStatus,
  synthesizeAssistantVoice,
  type AssistantQuotaData,
  type CloudStorageStatus,
  type MoliUser,
  type PublicSettings,
  type ShopStatusData,
  type VoiceStatusData
} from '../services/api';
import {
  DEFAULT_AGENT_ROLES,
  LS_KEYS,
  applyWorkspaceToLocal,
  cloudSyncMessage,
  cloudSyncTick,
  localBackup,
  formatBytes,
  hasPendingEdits,
  hydrateWorkspaceFromCloud,
  pushWorkspaceToCloudNow,
  scheduleCloudSync
} from '../services/cloudSync';
import { exportTextFile } from '../utils/craftEngine';
import MoliIcons from './MoliIcons.vue';
import ShopView from './ShopView.vue';

const props = defineProps<{
  user: MoliUser | null;
  shopStatus: ShopStatusData | null;
  settings: PublicSettings;
  liveConnected: boolean;
  darkMode: boolean;
  initialTab?: string;
}>();

const emit = defineEmits<{
  (e: 'toggle-theme', dark: boolean): void;
  (e: 'refresh-account'): void;
}>();

type SetTab = 'appearance' | 'api' | 'agent' | 'pet' | 'rules' | 'storage' | 'env' | 'backup' | 'rights';

const activeTab = ref<SetTab>((props.initialTab as SetTab) || 'api');
const apiSub = ref<'text' | 'image' | 'video' | 'voice'>('text');

watch(
  () => props.initialTab,
  (next) => {
    if (next) activeTab.value = next as SetTab;
  }
);

const menuItems: Array<{ id: SetTab; label: string }> = [
  { id: 'appearance', label: '外观设置' },
  { id: 'api', label: 'API / CLI 设置' },
  { id: 'agent', label: 'Agent 设置' },
  { id: 'pet', label: '大肥鱼桌宠' },
  { id: 'rules', label: '文字创作规则' },
  { id: 'storage', label: '基础与存储' },
  { id: 'env', label: '环境检测' },
  { id: 'backup', label: '数据备份' },
  { id: 'rights', label: '权益 / Token 包' }
];

const assistantQuota = ref<AssistantQuotaData | null>(null);
const voiceStat = ref<VoiceStatusData | null>(null);
const cloudStat = ref<CloudStorageStatus | null>(null);
const cloudMsg = ref('');

// 实时环境检测结果（全部真实探针，零写死）
interface EnvProbe {
  name: string;
  ok: boolean;
  detail: string;
}
const envProbes = ref<EnvProbe[]>([]);
const envBusy = ref(false);
const envCheckedAt = ref('');

const textModels = CREDIT_MODELS.filter((m) => m.kind === 'text');
const imageModels = CREDIT_MODELS.filter((m) => m.kind === 'image');
const videoModels = CREDIT_MODELS.filter((m) => m.kind === 'video');

const visibleApiModels = computed(() => {
  if (apiSub.value === 'text') return textModels;
  if (apiSub.value === 'image') return imageModels;
  if (apiSub.value === 'video') return videoModels;
  return [];
});

const enabledCreditModelIds = computed(() => new Set(props.user?.creditModels?.ids || []));

const voiceRemainChars = computed(() => {
  const q = voiceStat.value?.quota;
  if (!q) return null;
  if (typeof q.remaining === 'number') return q.remaining;
  if (typeof q.remainingCharacters === 'number') return q.remainingCharacters;
  const lim = q.limit ?? q.dailyLimit ?? 3000;
  const used = q.used ?? q.usedCharacters ?? 0;
  return Math.max(0, lim - used);
});

const voiceLimitChars = computed(() => voiceStat.value?.quota?.limit ?? voiceStat.value?.quota?.dailyLimit ?? 3000);

// 大肥鱼真实试听
const voiceTestBusy = ref(false);
const voiceTestMsg = ref('');
async function testVoiceSpeak() {
  if (voiceTestBusy.value) return;
  voiceTestBusy.value = true;
  voiceTestMsg.value = '正在向托管语音网关合成大肥鱼试听音频…';
  try {
    const res = await synthesizeAssistantVoice({
      text: '嗨，我是大肥鱼！今天的灵感已经就位，随时陪你一起把好故事写完。',
      chatKey: `moli-web-pet-preview-${props.user?.id || 'user'}`,
      messageId: `pet-preview-${Date.now()}`
    });
    const audio = new Audio(`data:${res.mimeType || 'audio/wav'};base64,${res.audioBase64}`);
    await audio.play();
    voiceTestMsg.value = `试听成功（音色：${res.voiceName || '大肥鱼 · 机灵版'}）`;
    await refreshDiagnostics();
  } catch (err) {
    voiceTestMsg.value = `试听未完成：${(err as Error).message}`;
  } finally {
    voiceTestBusy.value = false;
  }
}

// 5 席内置 Agent 模型偏好（全站生效）
function loadAgentRoles(): Record<string, string> {
  try {
    return { ...DEFAULT_AGENT_ROLES, ...JSON.parse(localStorage.getItem(LS_KEYS.agentRoles) || '{}') };
  } catch {
    return { ...DEFAULT_AGENT_ROLES };
  }
}

const agentRoles = ref<Record<string, string>>(loadAgentRoles());
const agentSaved = ref('');

function saveAgentRoles() {
  localStorage.setItem(LS_KEYS.agentRoles, JSON.stringify(agentRoles.value));
  cloudSyncTick.value += 1;
  scheduleCloudSync('Agent 设置', 500);
  agentSaved.value = '本机设置已更新，云端进度请看同步状态。';
  setTimeout(() => (agentSaved.value = ''), 2800);
}

// 自定义文字创作规则（全站写作与剧本提示词实时生效）
const customRules = ref(localStorage.getItem(LS_KEYS.customRules) || '');
const rulesMsg = ref('');
let savedRules = customRules.value;
let savedRoles = JSON.stringify(agentRoles.value);

watch(cloudSyncTick, () => {
  // 正在编辑的规则或模型选择，不能被另一个模块的保存回执重置。
  const nextRoles = loadAgentRoles();
  if (JSON.stringify(agentRoles.value) === savedRoles) agentRoles.value = nextRoles;
  savedRoles = JSON.stringify(nextRoles);
  const nextRules = localStorage.getItem(LS_KEYS.customRules) || '';
  if (customRules.value === savedRules) customRules.value = nextRules;
  savedRules = nextRules;
});

function saveCustomRules() {
  localStorage.setItem(LS_KEYS.customRules, customRules.value);
  cloudSyncTick.value += 1;
  scheduleCloudSync('文字创作规则', 500);
  rulesMsg.value = '个人文字创作规则已保存，写作与剧本生成将自动装载并同步至云存储。';
  setTimeout(() => (rulesMsg.value = ''), 2600);
}

function importRulesFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const reader = new FileReader();
  const owner = LS_KEYS;
  reader.onload = () => {
    if (owner !== LS_KEYS) return;
    customRules.value = String(reader.result || '');
    saveCustomRules();
  };
  reader.readAsText(file, 'utf-8');
}

// 完整备份导入 / 导出
const backupMsg = ref('');
function exportBackup() {
  try {
    const backup = localBackup();
    const exportedAt = new Date().toISOString();
    const recovery = backup.kind === 'recovery';
    const title = recovery ? '墨鲤原文抢救副本' : '墨鲤完整备份';
    exportTextFile(`${title}-${exportedAt.slice(0, 10)}`,
      JSON.stringify({ exportedAt, ...backup.data }, null, 2), 'txt');
    if (backup.kind === 'recovery') {
      backupMsg.value = '存档异常，已请求下载原文抢救副本。请确认文件已保存。副本供找回原文，不能直接导入。' + backup.message;
      return;
    }
    const snap = backup.data;
    backupMsg.value = `已请求下载备份。含小说 ${snap.novelProjects.length} 部、剧本 ${snap.scriptEpisodes.length} 集、视频和剪辑方案 ${(snap.videoPlans?.length || 0) + (snap.editPlans?.length || 0)} 份。`;
  } catch (err) {
    backupMsg.value = '无法导出，请保留页面并检查浏览器存储权限。' + (err as Error).message;
  }
}

function importBackup(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  const owner = LS_KEYS;
  reader.onload = async () => {
    try {
      if (owner !== LS_KEYS) return;
      const data = JSON.parse(String(reader.result || '{}'));
      if (!Array.isArray(data.novelProjects) || !Array.isArray(data.scriptEpisodes) ||
          ![undefined, 1, 2, 3].includes(data.schemaVersion)) {
        throw new Error('备份格式或版本不支持，未修改本地作品。');
      }
      if (!window.confirm('导入将替换当前账号的本地作品和设置，并尝试同步到云端。请先导出当前备份。确定导入吗？')) return;
      applyWorkspaceToLocal({
        ...data,
        settings: data.settings ?? {
          customRules: data.customRules,
          agentRoles: data.agentRoles,
          checkedDays: data.checkedDays
        }
      });
      backupMsg.value = '备份导入成功，正在同步至云存储…';
      const saved = await pushWorkspaceToCloudNow('备份恢复');
      if (saved) {
        backupMsg.value = `备份恢复并上云成功：小说 ${saved.novelCount} 部 · 剧本 ${saved.episodeCount} 集（${formatBytes(saved.bytes)}）。`;
      } else backupMsg.value = `已导入本地，云端尚未确认。${cloudSyncMessage.value}`;
    } catch (err) {
      backupMsg.value = err instanceof SyntaxError ? '请选择墨鲤导出的备份文件。' : (err as Error).message;
    }
  };
  reader.readAsText(file, 'utf-8');
}

async function refreshDiagnostics() {
  envBusy.value = true;
  const results: EnvProbe[] = [];
  const [gw, st, aq, vs, nc, sh] = await Promise.allSettled([
    fetchGatewayHealth(),
    fetchCloudStorageStatus(),
    fetchAssistantQuota(),
    fetchVoiceStatus(),
    fetchNovelCatchStatus(),
    fetchShopStatus()
  ]);

  if (gw.status === 'fulfilled' && gw.value.ok) {
    results.push({ name: '墨鲤统一业务网关', ok: true, detail: `已连通（HTTP 200 · 延迟 ${gw.value.latencyMs} ms）` });
  } else {
    results.push({ name: '墨鲤统一业务网关', ok: false, detail: gw.status === 'rejected' ? (gw.reason as Error).message : '健康检查未通过' });
  }

  if (st.status === 'fulfilled') {
    cloudStat.value = st.value;
    results.push({
      name: `雨云私有对象存储（${st.value.bucket}）`,
      ok: Boolean(st.value.enabled),
      detail: st.value.enabled
        ? `已连通（${st.value.region} · 已存 ${formatBytes(st.value.totalBytes ?? st.value.workspaceBytes)}）`
        : '云存储未启用'
    });
  } else {
    results.push({ name: '云端对象存储', ok: false, detail: (st.reason as Error).message });
  }

  if (aq.status === 'fulfilled') {
    assistantQuota.value = aq.value;
    results.push({
      name: '内置免费文字助手（DeepSeek V4.1）',
      ok: Boolean(aq.value.available),
      detail: aq.value.available
        ? `正常（今日剩余 ${aq.value.remaining ?? 0} / ${aq.value.limit ?? 300} 轮）`
        : aq.value.notice || '暂未开通或未就绪'
    });
  } else {
    results.push({ name: '内置免费文字助手', ok: false, detail: (aq.reason as Error).message });
  }

  if (vs.status === 'fulfilled') {
    voiceStat.value = vs.value;
    const rem = vs.value.quota?.remaining ?? vs.value.quota?.remainingCharacters;
    const lim = vs.value.quota?.limit ?? vs.value.quota?.dailyLimit ?? 3000;
    results.push({
      name: `大肥鱼托管语音（${vs.value.voiceName || '机灵版'}）`,
      ok: Boolean(vs.value.available),
      detail: vs.value.available
        ? `正常（今日剩余 ${rem ?? lim} / ${lim} 字）`
        : vs.value.notice || '托管语音暂不可用'
    });
  } else {
    results.push({ name: '大肥鱼托管语音', ok: false, detail: (vs.reason as Error).message });
  }

  if (sh.status === 'fulfilled') {
    const pts = sh.value.balancePoints ?? sh.value.points ?? 0;
    const dev = sh.value.developerTest?.ready ? ' · 开发者测试免扣已开启' : '';
    results.push({
      name: '33 款月卡模型算力通道',
      ok: true,
      detail: `在线（可用积分 ${pts.toLocaleString('zh-CN')}${dev}）`
    });
  } else {
    results.push({ name: '33 款月卡模型算力通道', ok: false, detail: (sh.reason as Error).message });
  }

  if (nc.status === 'fulfilled') {
    results.push({
      name: '云端书库搜索（NovelCatch）',
      ok: Boolean(nc.value.available !== false && nc.value.configured !== false),
      detail: nc.value.available !== false ? '已连通（情报网全网云搜可用）' : nc.value.notice || '暂不可用'
    });
  } else {
    results.push({ name: '云端书库搜索（NovelCatch）', ok: false, detail: (nc.reason as Error).message });
  }

  envProbes.value = results;
  envCheckedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  envBusy.value = false;
}

async function syncNow() {
  cloudMsg.value = '正在同步全量作品、方案与设置至云存储…';
  try {
    const res = await pushWorkspaceToCloudNow('全量云存档');
    if (res) {
      cloudMsg.value = `同步成功：私有桶 ${res.bucket} · ${formatBytes(res.bytes)}（小说 ${res.novelCount} 部 / 剧本 ${res.episodeCount} 集）`;
    } else cloudMsg.value = cloudSyncMessage.value;
    await refreshDiagnostics();
  } catch (err) {
    cloudMsg.value = (err as Error).message;
  }
}

async function pullNow() {
  try {
    const damaged = localBackup().kind === 'recovery';
    const pending = damaged || hasPendingEdits();
    if (pending) {
      const warning = damaged ? '本机存档异常，请先导出原文抢救副本。' : '本机有未同步的修改，请先导出备份。';
      if (!window.confirm(warning + '拉取成功会替换本机内容。已保留副本并确认继续吗？')) return;
    }
    cloudMsg.value = '正在拉取云存档…';
    const ok = await hydrateWorkspaceFromCloud(pending);
    if (!ok) {
      cloudMsg.value = cloudSyncMessage.value;
      return;
    }
    cloudMsg.value = '已成功拉取云端最新作品、剧本、方案与个人设置！';
    await refreshDiagnostics();
  } catch (err) {
    cloudMsg.value = (err as Error).message;
  }
}

onMounted(() => {
  void refreshDiagnostics();
});
</script>

<template>
  <div class="settings-layout">
    <aside class="settings-nav moli-card">
      <button
        v-for="item in menuItems"
        :key="item.id"
        type="button"
        class="snav-item"
        :class="{ active: activeTab === item.id }"
        @click="activeTab = item.id"
      >
        {{ item.label }}
      </button>
    </aside>

    <section class="settings-pane moli-card">
      <!-- 1. 外观设置 -->
      <div v-if="activeTab === 'appearance'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>外观设置</h2>
            <p>墨鲤官定「星海流霞」双态视觉，网页端与桌面端保持完全一致。</p>
          </div>
        </div>
        <div class="theme-cards">
          <button type="button" class="theme-opt" :class="{ active: !darkMode }" @click="$emit('toggle-theme', false)">
            <div class="swatch light" />
            <strong>晴空星海（白昼）</strong>
            <span>清透白底 + 星海流霞渐变，长时写作不累眼</span>
          </button>
          <button type="button" class="theme-opt" :class="{ active: darkMode }" @click="$emit('toggle-theme', true)">
            <div class="swatch dark" />
            <strong>深邃星海（暗夜）</strong>
            <span>夜间低蓝光深邃星海，专注码字护眼</span>
          </button>
        </div>
      </div>

      <!-- 2. API / CLI 设置（四类子签真实筛选 33 款云端模型 + 真实配额） -->
      <div v-else-if="activeTab === 'api'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>API / CLI 设置</h2>
            <p>按类别查看大语言、图片、视频与语音四类真实云端服务状态，月卡模型自动鉴权直连。</p>
          </div>
          <button class="moli-btn primary" type="button" @click="activeTab = 'rights'">
            管理月卡与模型额度
          </button>
        </div>

        <div class="sub-pills">
          <button type="button" :class="{ active: apiSub === 'text' }" @click="apiSub = 'text'">
            大语言模型（{{ textModels.length }}）
          </button>
          <button type="button" :class="{ active: apiSub === 'image' }" @click="apiSub = 'image'">
            图片模型（{{ imageModels.length }}）
          </button>
          <button type="button" :class="{ active: apiSub === 'video' }" @click="apiSub = 'video'">
            视频模型（{{ videoModels.length }}）
          </button>
          <button type="button" :class="{ active: apiSub === 'voice' }" @click="apiSub = 'voice'">
            语音模型（托管）
          </button>
        </div>

        <div v-if="apiSub === 'text'" class="quota-card">
          <div class="qc-left">
            <span class="qc-kicker">文字对话用量（实时查询）</span>
            <div class="qc-title">
              <strong>墨鲤内置助手</strong>
              <span class="free-badge">免费</span>
            </div>
            <p>已开通账号每日免费 {{ assistantQuota?.limit ?? 300 }} 次文字对话，北京时间零点恢复。</p>
          </div>
          <div class="qc-mid">
            <strong>今日剩余 {{ assistantQuota?.remaining ?? '--' }} 次对话</strong>
            <span>已用 {{ assistantQuota?.used ?? '--' }} / {{ assistantQuota?.limit ?? 300 }} 次</span>
          </div>
          <button class="moli-btn" type="button" :disabled="envBusy" @click="refreshDiagnostics">刷新实时额度</button>
        </div>

        <div v-if="apiSub === 'voice'" class="quota-card">
          <div class="qc-left">
            <span class="qc-kicker">托管语音服务（Breeze Blue 代理）</span>
            <div class="qc-title">
              <strong>{{ voiceStat?.voiceName || '大肥鱼 · 机灵版' }}</strong>
              <span class="free-badge">{{ voiceStat?.available ? '在线' : '待检' }}</span>
            </div>
            <p>{{ voiceStat?.notice || '已开通会员账号每日免费 3,000 字对话语音朗读，独立不扣积分包。' }}</p>
          </div>
          <div class="qc-mid">
            <strong>今日剩余 {{ voiceRemainChars ?? '--' }} 字</strong>
            <span>上限 {{ voiceLimitChars }} 字 / 天</span>
          </div>
          <button class="moli-btn soft" type="button" :disabled="voiceTestBusy" @click="testVoiceSpeak">
            {{ voiceTestBusy ? '合成中…' : '试听语音' }}
          </button>
        </div>

        <div v-else class="conn-section">
          <div class="cs-head">
            <strong>云端月卡算力清单（{{ apiSub === 'text' ? '大语言' : apiSub === 'image' ? '图片生成' : '视频生成' }} · {{ visibleApiModels.length }} 项）</strong>
            <span>{{ shopStatus?.developerTest?.ready ? '开发者测试通道已就绪（实扣 0 分）' : '实时按套餐积分结算' }}</span>
          </div>
          <table class="conn-table">
            <thead>
              <tr>
                <th>模型名称</th>
                <th>模型 ID</th>
                <th>积分单价</th>
                <th>当前账号状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in visibleApiModels" :key="m.id">
                <td><strong>{{ m.name }}</strong></td>
                <td><code>{{ m.id }}</code></td>
                <td>{{ m.rateLabel }}</td>
                <td :class="enabledCreditModelIds.has(m.id) || shopStatus?.developerTest?.ready ? 'ok-txt' : 'muted-txt'">
                  {{
                    enabledCreditModelIds.has(m.id) || shopStatus?.developerTest?.ready
                      ? '● 已授权可用'
                      : '○ 需月卡积分余额'
                  }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="voiceTestMsg && apiSub === 'voice'" class="ok-banner">{{ voiceTestMsg }}</p>
      </div>

      <!-- 3. Agent 设置（5 席内置 Agent 模型分配，真实驱动各工作台） -->
      <div v-else-if="activeTab === 'agent'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>Agent 设置 · 五席内置团队</h2>
            <p>为 5 位墨鲤内置创作专员分别指定主力模型，保存后立即同步到情报网、写作台、剧本台、视频与剪辑工坊。</p>
          </div>
          <button class="moli-btn primary" type="button" @click="saveAgentRoles">保存并应用</button>
        </div>
        <div class="role-list">
          <div
            v-for="r in [
              { id: 'assistant', name: '小鱼 · 创作总助', desc: '右侧/左侧小鱼助手对话与多任务协调', allowFree: true },
              { id: 'writer', name: '墨生 · 文案与小说写作', desc: '中短篇/中长篇正文起稿、去 AI 味精修与四大红线审稿', allowFree: true },
              { id: 'research', name: '阿探 · 榜单与对标分析', desc: '情报网单书与自媒体热点 AI 深度拆解', allowFree: true },
              { id: 'videoPlan', name: '望舒 · 视频与剧本规划', desc: '分集剧本改编与 15 秒电影化分镜表拆解', allowFree: true },
              { id: 'editing', name: '阿准 · 视频剪辑规划', desc: '节奏卡点、保对白混剪与剪映轨道规划', allowFree: true }
            ]"
            :key="r.id"
            class="role-row"
          >
            <div>
              <strong>{{ r.name }}</strong>
              <p>{{ r.desc }}</p>
            </div>
            <select v-model="agentRoles[r.id]" class="moli-input role-sel">
              <option v-if="r.allowFree" value="builtin-free">内置助手（免费 300 轮/天 · DeepSeek V4.1）</option>
              <option v-for="m in textModels" :key="m.id" :value="m.id">{{ m.name }} · {{ m.rateLabel }}</option>
            </select>
          </div>
        </div>
        <p v-if="agentSaved" class="ok-banner">{{ agentSaved }}</p>
        <p role="status">{{ cloudSyncMessage }}</p>
      </div>

      <!-- 4. 大肥鱼桌宠与真实托管语音 -->
      <div v-else-if="activeTab === 'pet'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>大肥鱼桌宠与托管语音</h2>
            <p>已开通会员权益账号每日免费享 3,000 字大肥鱼真实语音朗读，在小鱼助手每条回复下方可直接点击朗读。</p>
          </div>
          <button class="moli-btn primary" type="button" :disabled="voiceTestBusy" @click="testVoiceSpeak">
            {{ voiceTestBusy ? '正在合成试听…' : '♪ 立即试听大肥鱼语音' }}
          </button>
        </div>
        <div class="storage-grid">
          <div class="st-tile">
            <span>托管音色</span>
            <strong>{{ voiceStat?.voiceName || '大肥鱼 · 机灵版（Breeze Blue）' }}</strong>
          </div>
          <div class="st-tile">
            <span>当前连接状态</span>
            <strong :class="voiceStat?.available ? 'ok-txt' : 'err-txt'">
              {{ voiceStat?.available ? '● 在线可用' : '● 未就绪或无权限' }}
            </strong>
          </div>
          <div class="st-tile">
            <span>今日剩余免费字数</span>
            <strong>{{ voiceRemainChars ?? '--' }} / {{ voiceLimitChars }} 字</strong>
          </div>
          <div class="st-tile">
            <span>单次朗读上限</span>
            <strong>{{ voiceStat?.limits?.maxTextCharacters ?? 300 }} 字 / 次</strong>
          </div>
        </div>
        <p v-if="voiceTestMsg" class="ok-banner">{{ voiceTestMsg }}</p>
      </div>

      <!-- 5. 文字创作规则（全站真实装载进 AI 写作/剧本提示词） -->
      <div v-else-if="activeTab === 'rules'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>文字创作规则</h2>
            <p>在此填写你个人的风格偏好、禁用词或导入自定义 `.md` 规则文件，保存后将在写作台与剧本台实时生效。</p>
          </div>
          <div class="head-btns">
            <label class="moli-btn">
              导入 .md 规则
              <input type="file" accept=".md,.txt" hidden @change="importRulesFile" />
            </label>
            <button class="moli-btn primary" type="button" @click="saveCustomRules">保存规则</button>
          </div>
        </div>
        <textarea
          v-model="customRules"
          class="moli-input rules-area"
          rows="11"
          placeholder="留空则采用墨鲤默认创作工艺；你可以在这里添加自己的专属写作规矩…"
        />
        <p v-if="rulesMsg" class="ok-banner">{{ rulesMsg }}</p>
        <p role="status">{{ cloudSyncMessage }}</p>
      </div>

      <!-- 6. 基础与存储 -->
      <div v-else-if="activeTab === 'storage'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>基础与存储</h2>
            <p>网页端作品、剧本和方案通过账号同步到私有云存档，封面单独保存。桌面端作品留在本机。</p>
          </div>
          <div class="head-btns">
            <button class="moli-btn" type="button" @click="pullNow">从云端拉取</button>
            <button class="moli-btn primary" type="button" @click="syncNow">
              <MoliIcons name="cloud" :size="15" />
              立即同步至雨云
            </button>
          </div>
        </div>
        <div class="storage-grid">
          <div class="st-tile">
            <span>云存储节点</span>
            <strong>对象存储 · {{ cloudStat?.region || '未配置区域' }}</strong>
          </div>
          <div class="st-tile">
            <span>私有存储桶</span>
            <strong>{{ cloudStat?.bucket || '未配置' }}</strong>
          </div>
          <div class="st-tile">
            <span>当前账号总云端占用</span>
            <strong>{{ cloudStat ? formatBytes(cloudStat.totalBytes ?? cloudStat.workspaceBytes) : '检测中…' }}</strong>
          </div>
          <div class="st-tile">
            <span>云端资料与封面数</span>
            <strong>
              {{
                cloudStat
                  ? `资料 ${cloudStat.materialCount ?? 0} 份 · 封面/关键帧 ${cloudStat.coverCount} 张`
                  : '--'
              }}
            </strong>
          </div>
          <div v-if="cloudStat?.userPrefix" class="st-tile" style="grid-column: 1 / -1">
            <span>当前账号的云端隔离目录</span>
            <strong style="font-family: monospace; font-size: 13px">{{ cloudStat.userPrefix }}</strong>
          </div>
        </div>
        <p role="status">{{ cloudMsg || cloudSyncMessage }}</p>
      </div>

      <!-- 7. 环境检测（6 项真实并发网络探针，零写死） -->
      <div v-else-if="activeTab === 'env'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>环境检测</h2>
            <p>
              实时并发探测统一业务网关、对象存储、免费助手、托管语音、33 款月卡模型与云端书库。
              <span v-if="envCheckedAt">（最近实测：{{ envCheckedAt }}）</span>
            </p>
          </div>
          <button class="moli-btn soft" type="button" :disabled="envBusy" @click="refreshDiagnostics">
            {{ envBusy ? '实时探测中…' : '重新实测' }}
          </button>
        </div>
        <div class="env-list">
          <div v-for="p in envProbes" :key="p.name" class="env-row">
            <span>{{ p.name }}</span>
            <strong :class="p.ok ? 'ok-txt' : 'err-txt'">{{ p.ok ? '● ' : '✕ ' }}{{ p.detail }}</strong>
          </div>
        </div>
      </div>

      <!-- 8. 数据备份 -->
      <div v-else-if="activeTab === 'backup'" class="pane-body">
        <div class="pane-head">
          <div>
            <h2>数据备份</h2>
            <p>完整打包导出全部小说、剧本、视频分镜、剪辑方案与个人设置，或一键导入恢复并同步雨云。</p>
          </div>
        </div>
        <div class="backup-grid">
          <div class="bk-card">
            <h3>导出完整数据备份</h3>
            <p>将当前账号下的所有小说章节、分集剧本、视频/剪辑方案与个人配置打包下载。</p>
            <button class="moli-btn primary" type="button" @click="exportBackup">一键导出备份包</button>
          </div>
          <div class="bk-card">
            <h3>导入恢复备份</h3>
            <p>选择此前导出的墨鲤备份文件，立即恢复全部内容并自动同步至云存储。</p>
            <label class="moli-btn soft">
              选择备份文件导入
              <input type="file" accept=".json,.txt" hidden @change="importBackup" />
            </label>
          </div>
        </div>
        <p v-if="backupMsg" class="ok-banner">{{ backupMsg }}</p>
      </div>

      <!-- 9. 权益 / Token 包 -->
      <div v-else class="pane-body">
        <ShopView
          :user="user"
          :shop-status="shopStatus"
          :settings="settings"
          :live-connected="liveConnected"
          @open-login="$emit('refresh-account')"
          @refresh-account="$emit('refresh-account')"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-layout {
  display: grid;
  grid-template-columns: 192px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}

.settings-nav {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  position: sticky;
  top: 0;
}

.snav-item {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  padding: 10px 13px;
  border-radius: 10px;
  font-size: 13.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.16s ease;
}

.snav-item:hover {
  background: var(--bg-subtle);
  color: var(--text-primary);
}

.snav-item.active {
  background: var(--bg-active);
  color: var(--accent);
  font-weight: 750;
}

.settings-pane {
  padding: 24px 26px;
  min-height: 540px;
}

.pane-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.pane-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.pane-head h2 {
  margin: 0 0 5px;
  font-size: 20px;
  font-weight: 850;
}

.pane-head p {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.head-btns {
  display: flex;
  gap: 8px;
}

.sub-pills {
  display: inline-flex;
  gap: 6px;
  border-bottom: 1px solid var(--border);
  padding-bottom: 12px;
  flex-wrap: wrap;
}

.sub-pills button {
  border: 1px solid transparent;
  background: transparent;
  padding: 6px 14px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text-secondary);
  cursor: pointer;
}

.sub-pills button.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.quota-card {
  padding: 16px 18px;
  border-radius: 14px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.qc-kicker {
  font-size: 11.5px;
  color: var(--text-muted);
}

.qc-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 0;
}

.free-badge {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  background: var(--bg-card-solid);
  border: 1px solid var(--border);
  color: var(--text-secondary);
}

.qc-left p {
  margin: 0;
  font-size: 12.2px;
  color: var(--text-secondary);
}

.qc-mid {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.qc-mid strong {
  font-size: 15px;
}

.qc-mid span {
  font-size: 12px;
  color: var(--text-muted);
}

.cs-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 10px;
  font-size: 13.5px;
  flex-wrap: wrap;
  gap: 8px;
}

.cs-head span {
  font-size: 12px;
  color: var(--text-muted);
}

.conn-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.conn-table th,
.conn-table td {
  text-align: left;
  padding: 10px 8px;
  border-bottom: 1px solid var(--border);
}

.conn-table th {
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 600;
}

.conn-table code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-secondary);
}

.ok-txt {
  color: var(--ok);
  font-weight: 700;
}

.err-txt {
  color: var(--danger);
  font-weight: 700;
}

.muted-txt {
  color: var(--text-muted);
  font-weight: 600;
}

.theme-cards,
.backup-grid,
.storage-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px;
}

.theme-opt {
  padding: 16px;
  border-radius: 14px;
  border: 2px solid var(--border);
  background: var(--bg-subtle);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 7px;
  cursor: pointer;
}

.theme-opt.active {
  border-color: var(--accent);
  background: var(--bg-card-solid);
  box-shadow: var(--glow-ring);
}

.theme-opt span {
  font-size: 12.2px;
  color: var(--text-secondary);
}

.swatch {
  height: 64px;
  border-radius: 10px;
  margin-bottom: 4px;
}

.swatch.light {
  background: linear-gradient(125deg, #e0f2fe 0%, #eef2ff 54%, #f5f3ff 100%);
  border: 1px solid #d5e2f2;
}

.swatch.dark {
  background: linear-gradient(125deg, #0b1222 0%, #172554 55%, #2e1065 100%);
}

.role-list,
.env-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.role-row,
.env-row {
  padding: 13px 15px;
  border-radius: 12px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.role-row p {
  margin: 4px 0 0;
  font-size: 12.2px;
  color: var(--text-secondary);
}

.role-sel {
  max-width: 310px;
}

.st-tile,
.bk-card {
  padding: 16px;
  border-radius: 13px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.st-tile {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.st-tile span {
  font-size: 12px;
  color: var(--text-muted);
}

.bk-card h3 {
  margin: 0 0 6px;
  font-size: 15.5px;
}

.bk-card p {
  margin: 0 0 12px;
  font-size: 12.8px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.rules-area {
  resize: vertical;
  line-height: 1.75;
}

.ok-banner {
  margin: 0;
  padding: 9px 12px;
  border-radius: 9px;
  background: var(--ok-soft);
  color: var(--ok);
  font-size: 12.8px;
  font-weight: 600;
}
</style>
