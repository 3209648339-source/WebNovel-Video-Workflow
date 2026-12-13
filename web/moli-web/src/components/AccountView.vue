<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  fetchAssistantQuota,
  fetchCloudStorageStatus,
  fetchVoiceStatus,
  type AssistantQuotaData,
  type CloudStorageStatus,
  type MoliUser,
  type ShopStatusData,
  type VoiceStatusData
} from '../services/api';
import { formatBytes } from '../services/cloudSync';
import { asset } from '../utils/asset';
import MoliIcons from './MoliIcons.vue';

const props = defineProps<{
  user: MoliUser | null;
  points: number;
  shopStatus: ShopStatusData | null;
  liveConnected: boolean;
}>();

const emit = defineEmits<{
  (e: 'open-login'): void;
  (e: 'logout'): void;
  (e: 'refresh-account'): void;
  (e: 'go-shop'): void;
}>();

const cloudStat = ref<CloudStorageStatus | null>(null);
const assistantQuota = ref<AssistantQuotaData | null>(null);
const voiceStat = ref<VoiceStatusData | null>(null);
const cloudErr = ref('');
const refreshing = ref(false);
const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://web.invalid';

const voiceRemain = computed(() => {
  const q = voiceStat.value?.quota;
  if (!q) return null;
  return q.remaining ?? q.remainingCharacters ?? null;
});
const voiceLimit = computed(() => voiceStat.value?.quota?.limit ?? voiceStat.value?.quota?.dailyLimit ?? 3000);

async function loadAllLive() {
  if (!props.user) return;
  refreshing.value = true;
  cloudErr.value = '';
  const [st, aq, vs] = await Promise.allSettled([
    fetchCloudStorageStatus(),
    fetchAssistantQuota(),
    fetchVoiceStatus()
  ]);
  if (st.status === 'fulfilled') cloudStat.value = st.value;
  else cloudErr.value = (st.reason as Error).message || '暂未连接云存储服务';
  if (aq.status === 'fulfilled') assistantQuota.value = aq.value;
  if (vs.status === 'fulfilled') voiceStat.value = vs.value;
  refreshing.value = false;
}

function handleRefreshAll() {
  emit('refresh-account');
  void loadAllLive();
}

onMounted(() => {
  void loadAllLive();
});

const planLabels: Record<string, string> = {
  free: '免费体验账号',
  trial: '七天免费试用',
  monthly: '月度会员',
  annual: '年度会员',
  lifetime: '永久会员'
};

function formatDate(iso?: string | null) {
  if (!iso) return '永久有效 / 不限期';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}
</script>

<template>
  <div class="account-page">
    <section v-if="!user" class="guest-card moli-card">
      <img :src="asset('moli-icon.png')" alt="墨鲤" class="guest-logo" />
      <h2>尚未登录墨鲤账号</h2>
      <p>使用你在墨鲤 Windows 桌面端注册的同一套邮箱账号登录，实时同步会员权益、月卡积分与云端榜单权限。</p>
      <button class="moli-btn primary" type="button" @click="$emit('open-login')">立即登录 / 注册</button>
    </section>

    <template v-else>
      <section class="profile-card moli-card">
        <div class="profile-top">
          <div class="avatar-wrap">
            <img :src="asset('moli-icon.png')" alt="头像" />
            <span v-if="user.permissions?.create" class="crown-dot" title="已开通墨鲤会员权益">
              <MoliIcons name="crown" :size="13" />
            </span>
          </div>
          <div class="profile-meta">
            <div class="name-row">
              <h2>{{ user.username }}</h2>
              <span class="moli-pill ok">服务端实时会话</span>
              <span v-if="shopStatus?.developerTest?.ready" class="moli-pill accent">开发者测试通道已就绪</span>
            </div>
            <p class="sub-line">
              会员身份：<strong>{{ planLabels[user.plan] || user.plan }}</strong>
              · 创作与自配权限：<strong>{{ user.permissions?.create ? '已开通' : '未开通' }}</strong>
            </p>
          </div>
          <div class="profile-actions">
            <button class="moli-btn" type="button" :disabled="refreshing" @click="handleRefreshAll">
              <MoliIcons name="refresh" :size="14" />
              {{ refreshing ? '刷新中…' : '刷新状态' }}
            </button>
            <button class="moli-btn soft" type="button" @click="$emit('go-shop')">套餐充值 / 兑换卡密</button>
            <button class="moli-btn" type="button" @click="$emit('logout')">退出登录</button>
          </div>
        </div>

        <div class="account-grid">
          <div class="stat-tile">
            <span>通用积分余额</span>
            <strong class="accent-num">{{ points.toLocaleString('zh-CN') }}</strong>
            <small>
              {{
                shopStatus?.developerTest?.ready
                  ? '开发者测试模式不限量（实扣 0 分）'
                  : '当前账号的可用额度以服务端返回为准'
              }}
            </small>
          </div>
          <div class="stat-tile">
            <span>软件权益到期时间</span>
            <strong>{{ user.plan === 'lifetime' ? '永久有效' : formatDate(user.expiresAt) }}</strong>
            <small>四端账号权益同一份底座实时校验</small>
          </div>
          <div class="stat-tile">
            <span>内置免费助手今日剩余</span>
            <strong>
              {{
                assistantQuota
                  ? `${assistantQuota.remaining ?? 0} / ${assistantQuota.limit ?? 300} 轮`
                  : '查询中…'
              }}
            </strong>
            <small>已用 {{ assistantQuota?.used ?? 0 }} 轮 · 零点自动重置</small>
          </div>
          <div class="stat-tile">
            <span>大肥鱼语音今日剩余</span>
            <strong>
              {{
                voiceRemain !== null
                  ? `${voiceRemain.toLocaleString('zh-CN')} / ${voiceLimit.toLocaleString('zh-CN')} 字`
                  : '查询中…'
              }}
            </strong>
            <small>{{ voiceStat?.available ? 'Breeze Blue 托管在线' : voiceStat?.notice || '独立不扣积分' }}</small>
          </div>
        </div>
      </section>

      <section class="infra-card moli-card">
        <div class="infra-head">
          <h3>一核双端架构 · 雨云私有对象存储实时状态</h3>
          <button class="moli-btn" type="button" :disabled="refreshing" @click="loadAllLive">
            <MoliIcons name="refresh" :size="14" />
            刷新云存储状态
          </button>
        </div>
        <div class="infra-rows">
          <div>
            <span>统一核心主体（桌面端 &amp; 网页端共用同一账号底座）</span>
            <code>{{ currentOrigin }} · 统一会员与算力网关</code>
          </div>
          <div>
            <span>桌面端作品存放边界</span>
            <code>100% 留在用户自己电脑本机硬盘（不占云端空间）</code>
          </div>
          <div>
            <span>网页端专属云存储（雨云 ROS 私有桶）</span>
            <code>
              {{
                cloudStat
                  ? `已连线 · 桶 ${cloudStat.bucket}（${cloudStat.region}）· 公共访问已关闭 · 总占用 ${formatBytes(cloudStat.totalBytes ?? cloudStat.workspaceBytes)} · 资料 ${cloudStat.materialCount ?? 0} 份 · 封面 ${cloudStat.coverCount}/${cloudStat.coverQuota} 张`
                  : cloudErr || '正在连接云存储…'
              }}
            </code>
          </div>
          <div>
            <span>当前月卡订单态</span>
            <code>
              {{
                shopStatus?.monthly?.current?.sku
                  ? `生效中（${shopStatus.monthly.current.sku}）`
                  : shopStatus?.monthly?.active
                    ? `生效中（${shopStatus.monthly.sku}）`
                    : '可在套餐中心自助开通或升级'
              }}
            </code>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.account-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.guest-card {
  padding: 46px 24px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.guest-logo {
  width: 68px;
  height: 68px;
  border-radius: 18px;
}

.profile-card,
.infra-card {
  padding: 22px;
}

.profile-top {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.avatar-wrap {
  position: relative;
  width: 60px;
  height: 60px;
  flex-shrink: 0;
}

.avatar-wrap img {
  width: 100%;
  height: 100%;
  border-radius: 16px;
  object-fit: cover;
}

.crown-dot {
  position: absolute;
  right: -5px;
  bottom: -5px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--gold-grad);
  color: #fff;
  display: grid;
  place-items: center;
  box-shadow: 0 4px 10px rgba(217, 119, 6, 0.35);
}

.profile-meta {
  flex: 1;
  min-width: 220px;
}

.name-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.name-row h2 {
  margin: 0;
  font-size: 19px;
}

.sub-line {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.profile-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.account-grid {
  margin-top: 18px;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
}

.stat-tile {
  padding: 14px;
  border-radius: 13px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stat-tile span {
  font-size: 12px;
  color: var(--text-muted);
}

.stat-tile strong {
  font-size: 17px;
  font-weight: 850;
}

.accent-num {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.stat-tile small {
  font-size: 11.5px;
  color: var(--text-secondary);
}

.infra-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.infra-head h3 {
  margin: 0;
  font-size: 15.5px;
}

.infra-rows {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.infra-rows > div {
  padding: 11px 13px;
  border-radius: 11px;
  background: var(--bg-subtle);
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 13px;
}

.infra-rows code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--accent);
}

@media (max-width: 960px) {
  .account-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
</style>
