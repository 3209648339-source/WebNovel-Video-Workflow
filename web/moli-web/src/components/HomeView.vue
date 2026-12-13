<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { NoticeItem } from '../data/demoData';
import type { MoliUser, PublicSettings, ReleaseInfo } from '../services/api';
import { LS_KEYS, cloudSyncTick, scheduleCloudSync } from '../services/cloudSync';
import { asset } from '../utils/asset';

const props = defineProps<{
  user: MoliUser | null;
  notices: NoticeItem[];
  noticesLoading?: boolean;
  settings: PublicSettings;
  release: ReleaseInfo | null;
  workCount: number;
  scriptCount: number;
  videoCount: number;
}>();

const emit = defineEmits<{
  (e: 'navigate', route: string): void;
  (e: 'refresh-notices'): void;
}>();

const today = new Date();
const yearNum = today.getFullYear();
const monthNum = today.getMonth() + 1;
const dayNum = today.getDate();
const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

const greetingPrefix = computed(() => {
  const h = today.getHours();
  if (h < 12) return '早上好';
  if (h < 18) return '下午好';
  return '晚上好';
});

const displayName = computed(() => {
  const u = props.user?.username || '创作者';
  return u.includes('@') ? u.split('@')[0] : u;
});

function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const todayKey = toDateKey(today);

function loadChecked(): string[] {
  try {
    const raw = localStorage.getItem(LS_KEYS.checkedDays);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function collectActivityByDate(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of checkedDays.value) {
    counts.set(d, (counts.get(d) || 0) + 2);
  }
  const bumpFromList = (lsKey: string) => {
    try {
      const items = JSON.parse(localStorage.getItem(lsKey) || '[]') as Array<{ updatedAt?: string }>;
      for (const it of items) {
        const m = String(it?.updatedAt || '').match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
        if (m) {
          const dk = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
          counts.set(dk, (counts.get(dk) || 0) + 1);
        }
      }
    } catch {
      // ignore
    }
  };
  bumpFromList(LS_KEYS.novels);
  bumpFromList(LS_KEYS.videoPlans);
  bumpFromList(LS_KEYS.editPlans);
  return counts;
}

const checkedDays = ref<string[]>(loadChecked());
const checkedToday = computed(() => checkedDays.value.includes(todayKey));

watch(cloudSyncTick, () => {
  checkedDays.value = loadChecked();
});

function handleCheckin() {
  if (checkedToday.value) return;
  checkedDays.value = [...new Set([...checkedDays.value, todayKey])].sort();
  try {
    localStorage.setItem(LS_KEYS.checkedDays, JSON.stringify(checkedDays.value));
  } catch {
    // ignore
  }
  scheduleCloudSync('星海星历打卡', 500);
}

const activityMap = computed(() => {
  void cloudSyncTick.value;
  return collectActivityByDate();
});

// 真实当月星晶点阵（仅根据真实打卡与创作记录点亮，绝无随机假亮）
const starMatrix = computed(() => {
  const map = activityMap.value;
  const cells = [];
  for (let i = 1; i <= daysInMonth; i++) {
    const dk = `${yearNum}-${String(monthNum).padStart(2, '0')}-${String(i).padStart(2, '0')}`;
    const isToday = i === dayNum;
    const score = map.get(dk) || 0;
    const level = score >= 4 ? 4 : score === 3 ? 3 : score === 2 ? 2 : score === 1 ? 1 : 0;
    cells.push({
      day: i,
      isToday,
      level,
      tip: `${monthNum}月${i}日 · ${score > 0 ? `已点亮（真实记录 ${score} 次）` : isToday ? '今日尚未打卡' : '无记录'}`
    });
  }
  return cells;
});

const activeDaysCount = computed(() => {
  const prefix = `${yearNum}-${String(monthNum).padStart(2, '0')}-`;
  let count = 0;
  for (const [k, v] of activityMap.value.entries()) {
    if (k.startsWith(prefix) && v > 0) count += 1;
  }
  return count;
});

const streakDays = computed(() => {
  const map = activityMap.value;
  let streak = 0;
  const cursor = new Date(yearNum, monthNum - 1, dayNum);
  // 若今日未打卡，从昨天起算连续天数；今日已打卡则从今日起算
  if (!map.get(toDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  for (let i = 0; i < 365; i++) {
    if ((map.get(toDateKey(cursor)) || 0) > 0) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }
  return streak;
});

const hoveredTip = ref('✦ 悬停星晶查看真实创作记录');

function shortDate(dateStr: string) {
  const m = dateStr.match(/\d{4}-(\d{2})-(\d{2})/);
  return m ? `${m[1]}/${m[2]}` : dateStr.slice(5, 10);
}
</script>

<template>
  <div class="aurora-home">
    <section class="top-row">
      <div class="hero-card moli-card">
        <img class="hero-img" :src="asset('moli-hero-aurora.jpg')" alt="墨鲤星海流霞" />
        <div class="hero-scrim" />
        <div class="hero-body">
          <div class="hero-meta">
            <img :src="asset('moli-icon.png')" alt="墨鲤" />
            <div>
              <strong>墨鲤</strong>
              <span>{{ release?.productVersion ? '桌面版 v' + release.productVersion : '网页版' }} · 故事与影像创作工作站</span>
            </div>
          </div>

          <h1 class="hero-title">
            执笔成篇，<br />
            光影<span class="grad">自生</span>
          </h1>
          <p class="hero-sub">情报 · 小说 · 漫剧 · 剪辑，一站式创作</p>

          <div class="hero-greet">
            <span class="greet-av">{{ displayName.slice(0, 1).toUpperCase() }}</span>
            <span>{{ greetingPrefix }}，{{ displayName }}，今天也一起把想法变成作品。</span>
          </div>
        </div>
      </div>

      <div class="right-stack">
        <div class="notice-strip moli-card">
          <div class="ns-left">
            <span class="ns-dot">• 通知</span>
            <p>
              快速上手与协作指南：
              <a
                :href="settings.tutorialUrl || '#updates-timeline'"
                :target="settings.tutorialUrl ? '_blank' : undefined"
                rel="noopener noreferrer"
              >
                查看 墨鲤 使用手册 →
              </a>
            </p>
          </div>
          <button
            class="ns-help"
            type="button"
            title="前往软件设置与帮助"
            @click="$emit('navigate', 'settings')"
          >
            ?
          </button>
        </div>

        <div class="almanac-card moli-card">
          <div class="al-head">
            <div class="al-stats">
              <span class="stat-link" @click="$emit('navigate', 'works')"><strong>{{ workCount }}</strong> 作品</span>
              <span class="stat-link" @click="$emit('navigate', 'script')"><strong>{{ scriptCount }}</strong> 剧本分集</span>
              <span class="stat-link" @click="$emit('navigate', 'video')"><strong>{{ videoCount }}</strong> 影像方案</span>
            </div>
            <button
              class="al-checkin"
              :class="{ done: checkedToday }"
              type="button"
              :disabled="checkedToday"
              @click="handleCheckin"
            >
              {{ checkedToday ? '✦ 今日已点亮' : '✦ 今日星光打卡' }}
            </button>
          </div>

          <div class="al-body">
            <div class="al-matrix-wrap">
              <div class="al-week-labels">
                <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
              </div>
              <div class="al-matrix">
                <span
                  v-for="cell in starMatrix"
                  :key="cell.day"
                  class="star-dot"
                  :class="['lv-' + cell.level, { today: cell.isToday }]"
                  :title="cell.tip"
                  @mouseenter="hoveredTip = cell.tip"
                  @mouseleave="hoveredTip = '✦ 悬停星晶查看真实创作记录'"
                />
              </div>
            </div>

            <div class="al-info">
              <h3>{{ monthNum }} 月星历</h3>
              <p>本月活跃 <b>{{ activeDaysCount }} 天</b> · 连续 <b>{{ streakDays }} 天</b></p>
              <span class="al-tip">{{ hoveredTip }}</span>
              <div class="al-legend">
                <span>浅</span>
                <i class="lg l0" /><i class="lg l1" /><i class="lg l2" /><i class="lg l3" /><i class="lg l4" />
                <span>炽</span>
              </div>
            </div>

            <img class="al-koi" :src="asset('moli-koi-almanac.png')" alt="星海水晶锦鲤" />
          </div>
        </div>
      </div>
    </section>

    <section class="mid-row">
      <article class="wide-card moli-card interactive" @click="$emit('navigate', 'settings')">
        <img class="wide-bg" :src="asset('moli-card-settings.webp')" alt="全局设置" />
        <div class="wide-fade" />
        <div class="wide-body">
          <span class="tag-chip blue">控制台与渠道</span>
          <h3>全局设置</h3>
          <p>模型渠道、内置 Agent 分配、权益 / Token 包、文字创作规则与云存储，一处统管。</p>
        </div>
      </article>

      <article class="sq-card moli-card interactive" @click="$emit('navigate', 'intel')">
        <div class="sq-img">
          <img :src="asset('moli-card-intel.webp')" alt="情报网" />
        </div>
        <div class="sq-body">
          <h3>情报网</h3>
          <p>小说七站 · 自媒体九站实时云端榜</p>
        </div>
      </article>

      <article class="sq-card moli-card interactive" @click="$emit('navigate', 'writing')">
        <div class="sq-img">
          <img :src="asset('moli-card-novel.webp')" alt="文字创作" />
        </div>
        <div class="sq-body">
          <h3>文字创作</h3>
          <p>中长短篇 · 辅助选题 · 剧本 · 3:4 封面</p>
        </div>
      </article>
    </section>

    <section class="bottom-row">
      <article class="wide-card moli-card interactive" @click="$emit('navigate', 'video')">
        <img class="wide-bg" :src="asset('moli-card-video.webp')" alt="视频创作" />
        <div class="wide-fade" />
        <div class="wide-body">
          <span class="tag-chip rose">望舒制片工坊</span>
          <h3>视频创作</h3>
          <p>覆盖下沉漫剧、AI 短片与互动剧分镜规划、关键帧绘制与云端视频预览生成。</p>
        </div>
      </article>

      <article class="wide-card moli-card interactive" @click="$emit('navigate', 'edit')">
        <img class="wide-bg" :src="asset('moli-card-edit.webp')" alt="视频剪辑" />
        <div class="wide-fade" />
        <div class="wide-body">
          <span class="tag-chip violet">阿准智能剪辑</span>
          <h3>视频剪辑</h3>
          <p>AI 按需求规划保对白混剪、互动剧分支剪辑与毫秒级切点清单，一键导出。</p>
        </div>
      </article>
    </section>

    <section id="updates-timeline" class="updates-section">
      <div class="up-head">
        <div>
          <h2>更新记录</h2>
          <span>实时同步服务端公开公告与版本日志</span>
        </div>
        <button class="moli-btn" type="button" :disabled="noticesLoading" @click="$emit('refresh-notices')">
          {{ noticesLoading ? '同步公告中…' : '刷新公告' }}
        </button>
      </div>

      <div v-if="noticesLoading && !notices.length" class="tl-empty moli-card">
        正在从服务端拉取最新官方公告…
      </div>
      <div v-else-if="!notices.length" class="tl-empty moli-card">
        暂无公开公告记录，点击右上角「刷新公告」重新同步。
      </div>
      <div v-else class="timeline-list">
        <div v-for="(item, idx) in notices.slice(0, 8)" :key="idx" class="tl-row">
          <div class="tl-date">{{ shortDate(item.publishedAt) }}</div>
          <div class="tl-axis">
            <span class="tl-dot" />
            <span v-if="idx < Math.min(notices.length, 8) - 1" class="tl-line" />
          </div>
          <article class="tl-card moli-card">
            <h4>{{ item.title }}</h4>
            <p>{{ item.body }}</p>
          </article>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.aurora-home {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-bottom: 24px;
}

.top-row {
  display: grid;
  grid-template-columns: 1.52fr 1fr;
  gap: 16px;
  align-items: stretch;
}

.hero-card {
  position: relative;
  overflow: hidden;
  min-height: 282px;
  border-radius: 20px;
  display: flex;
  align-items: stretch;
}

.hero-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: right center;
}

.hero-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    94deg,
    rgba(244, 249, 255, 0.94) 0%,
    rgba(244, 249, 255, 0.78) 42%,
    rgba(244, 249, 255, 0.14) 68%,
    rgba(244, 249, 255, 0) 100%
  );
}

body[data-mode="dark"] .hero-scrim {
  background: linear-gradient(
    94deg,
    rgba(11, 18, 34, 0.95) 0%,
    rgba(11, 18, 34, 0.8) 44%,
    rgba(11, 18, 34, 0.2) 72%,
    rgba(11, 18, 34, 0.05) 100%
  );
}

.hero-body {
  position: relative;
  z-index: 2;
  padding: 24px 28px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  max-width: 520px;
}

.hero-meta {
  display: flex;
  align-items: center;
  gap: 10px;
}

.hero-meta img {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  box-shadow: 0 4px 12px rgba(59, 130, 246, 0.22);
}

.hero-meta strong {
  display: block;
  font-size: 14px;
  font-weight: 800;
}

.hero-meta span {
  font-size: 11.5px;
  color: var(--text-muted);
}

.hero-title {
  margin: 14px 0 8px;
  font-size: 36px;
  line-height: 1.18;
  font-weight: 900;
  letter-spacing: -0.02em;
}

.hero-title .grad {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.hero-sub {
  margin: 0 0 18px;
  font-size: 13.5px;
  color: var(--text-secondary);
}

.hero-greet {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px 6px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.88);
  border: 1px solid rgba(203, 218, 238, 0.8);
  font-size: 12.5px;
  color: var(--text-secondary);
  width: fit-content;
}

body[data-mode="dark"] .hero-greet {
  background: rgba(17, 26, 46, 0.86);
  border-color: rgba(148, 163, 184, 0.25);
}

.greet-av {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  font-weight: 800;
  display: grid;
  place-items: center;
}

.right-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.notice-strip {
  padding: 14px 16px;
  background: var(--notice-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ns-dot {
  font-size: 12px;
  font-weight: 800;
  color: var(--accent-2);
}

.ns-left p {
  margin: 4px 0 0;
  font-size: 12.8px;
  color: var(--text-secondary);
}

.ns-left a {
  font-weight: 700;
  color: var(--accent);
}

.ns-help {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 1px solid var(--border-strong);
  background: var(--bg-card-solid);
  color: var(--accent);
  font-weight: 800;
  cursor: pointer;
  flex-shrink: 0;
}

.almanac-card {
  flex: 1;
  padding: 16px 18px;
  background: var(--notice-bg);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
}

.al-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.al-stats {
  display: flex;
  gap: 14px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.stat-link {
  cursor: pointer;
}

.stat-link:hover {
  color: var(--accent);
}

.al-stats strong {
  font-size: 18px;
  font-weight: 850;
  color: var(--accent-2);
  margin-right: 2px;
}

.al-checkin {
  border: 1px solid rgba(99, 102, 241, 0.25);
  background: rgba(255, 255, 255, 0.88);
  color: var(--accent-2);
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 12px;
  font-weight: 750;
  cursor: pointer;
  transition: all 0.18s ease;
}

body[data-mode="dark"] .al-checkin {
  background: rgba(30, 41, 68, 0.85);
}

.al-checkin:hover:not(:disabled) {
  background: var(--btn-bg);
  color: #fff;
  border-color: transparent;
}

.al-checkin.done {
  background: var(--accent-soft);
  color: var(--accent);
  cursor: default;
}

.al-body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.al-week-labels {
  display: grid;
  grid-template-columns: repeat(7, 15px);
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted);
  text-align: center;
  margin-bottom: 5px;
}

.al-matrix {
  display: grid;
  grid-template-columns: repeat(7, 15px);
  gap: 4px;
}

.star-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #e5ecf7;
  transition: transform 0.16s ease;
  cursor: pointer;
}

body[data-mode="dark"] .star-dot.lv-0 {
  background: rgba(148, 163, 184, 0.18);
}

.star-dot:hover {
  transform: scale(1.2);
}

.star-dot.lv-1 { background: #bae6fd; }
.star-dot.lv-2 { background: #60a5fa; }
.star-dot.lv-3 { background: #6366f1; }
.star-dot.lv-4 { background: #8b5cf6; }
.star-dot.today {
  box-shadow: 0 0 0 2px #fff, 0 0 0 4px #4f46e5;
}

.al-info {
  flex: 1;
  min-width: 118px;
}

.al-info h3 {
  margin: 0 0 4px;
  font-size: 15px;
  font-weight: 850;
}

.al-info p {
  margin: 0 0 4px;
  font-size: 11.8px;
  color: var(--text-secondary);
}

.al-info b {
  color: var(--accent-2);
}

.al-tip {
  display: block;
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 6px;
}

.al-legend {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted);
}

.lg {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
}

.lg.l0 { background: #e5ecf7; }
.lg.l1 { background: #bae6fd; }
.lg.l2 { background: #60a5fa; }
.lg.l3 { background: #6366f1; }
.lg.l4 { background: #8b5cf6; }

.al-koi {
  width: 78px;
  height: 78px;
  object-fit: contain;
  flex-shrink: 0;
  filter: drop-shadow(0 6px 14px rgba(59, 130, 246, 0.25));
}

.mid-row {
  display: grid;
  grid-template-columns: 1.52fr 0.72fr 0.72fr;
  gap: 16px;
}

.bottom-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

.wide-card {
  position: relative;
  overflow: hidden;
  min-height: 176px;
  border-radius: 18px;
  cursor: pointer;
  display: flex;
  align-items: flex-end;
}

.wide-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.wide-fade {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    90deg,
    rgba(255, 255, 255, 0.94) 0%,
    rgba(255, 255, 255, 0.78) 48%,
    rgba(255, 255, 255, 0.14) 100%
  );
}

body[data-mode="dark"] .wide-fade {
  background: linear-gradient(
    90deg,
    rgba(11, 18, 34, 0.94) 0%,
    rgba(11, 18, 34, 0.76) 52%,
    rgba(11, 18, 34, 0.16) 100%
  );
}

.wide-body {
  position: relative;
  z-index: 2;
  padding: 20px 22px;
  max-width: 72%;
}

.tag-chip {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 750;
  margin-bottom: 8px;
}

.tag-chip.blue { background: rgba(14, 165, 233, 0.16); color: #0284c7; }
.tag-chip.rose { background: rgba(244, 63, 94, 0.16); color: #e11d48; }
.tag-chip.violet { background: rgba(139, 92, 246, 0.16); color: #7c3aed; }

.wide-body h3 {
  margin: 0 0 6px;
  font-size: 19px;
  font-weight: 850;
}

.wide-body p {
  margin: 0;
  font-size: 12.8px;
  line-height: 1.55;
  color: var(--text-secondary);
}

.sq-card {
  border-radius: 18px;
  overflow: hidden;
  cursor: pointer;
  display: flex;
  flex-direction: column;
}

.sq-img {
  height: 118px;
  overflow: hidden;
}

.sq-img img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.sq-body {
  padding: 13px 15px;
}

.sq-body h3 {
  margin: 0 0 4px;
  font-size: 15.5px;
  font-weight: 850;
}

.sq-body p {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.updates-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.up-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.up-head h2 {
  margin: 0 0 3px;
  font-size: 18px;
  font-weight: 850;
}

.up-head span {
  font-size: 12.5px;
  color: var(--text-muted);
}

.tl-empty {
  padding: 20px;
  text-align: center;
  font-size: 13px;
  color: var(--text-muted);
}

.timeline-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tl-row {
  display: grid;
  grid-template-columns: 54px 20px 1fr;
  gap: 10px;
  align-items: stretch;
}

.tl-date {
  padding-top: 14px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
  text-align: right;
}

.tl-axis {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 17px;
}

.tl-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--accent-grad);
  flex-shrink: 0;
}

.tl-line {
  width: 2px;
  flex: 1;
  background: var(--border);
  margin-top: 4px;
}

.tl-card {
  padding: 14px 18px;
}

.tl-card h4 {
  margin: 0 0 6px;
  font-size: 14.5px;
  font-weight: 800;
}

.tl-card p {
  margin: 0;
  font-size: 13px;
  line-height: 1.62;
  color: var(--text-secondary);
  white-space: pre-wrap;
}

@media (max-width: 1040px) {
  .top-row,
  .mid-row,
  .bottom-row {
    grid-template-columns: 1fr;
  }
}
</style>
