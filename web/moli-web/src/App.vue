<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import AccountView from './components/AccountView.vue';
import HomeView from './components/HomeView.vue';
import IntelView from './components/IntelView.vue';
import LoginPage from './components/LoginPage.vue';
import MoliIcons from './components/MoliIcons.vue';
import ScriptStudioView from './components/ScriptStudioView.vue';
import SettingsView from './components/SettingsView.vue';
import VideoEditView from './components/VideoEditView.vue';
import VideoStudioView from './components/VideoStudioView.vue';
import WorksView from './components/WorksView.vue';
import WritingStudioView from './components/WritingStudioView.vue';
import XiaoyuDrawer from './components/XiaoyuDrawer.vue';
import type { NoticeItem } from './data/demoData';
import {
  fetchLatestRelease,
  fetchMe,
  fetchPublicNotices,
  fetchPublicSettings,
  fetchShopStatus,
  getSavedToken,
  isSessionChange,
  logoutAccount,
  saveSession,
  type MoliUser,
  type PublicSettings,
  type ReleaseInfo,
  type ShopStatusData
} from './services/api';
import { LS_KEYS, bindWorkspace, cloudSyncTick, hydrateWorkspaceFromCloud } from './services/cloudSync';
import { asset } from './utils/asset';

type MainRoute = 'home' | 'intel' | 'writing' | 'script' | 'video' | 'edit' | 'works' | 'settings' | 'account';

const activeRoute = ref<MainRoute>('home');
const activeSubId = ref<string>('home');
const settingsTab = ref<string>('api');
const darkMode = ref(localStorage.getItem('moli_web_mode') === 'dark');
const sidebarCollapsed = ref(false);
const expandedGroup = ref<string | null>(null);
const showXiaoyu = ref(false);
const xiaoyuDock = ref<'left' | 'right'>('right');
const pendingPrompt = ref('');
const showNewModal = ref(false);

// 子路由精确联动状态（每个侧栏二级项与「我的作品」直达都真实切到对应面板与项目）
const intelKind = ref<'novel' | 'media'>('novel');
const writingIntent = ref<{
  mode?: 'write' | 'topic' | 'cover';
  kind?: 'short' | 'long';
  projectId?: string;
  createNew?: boolean;
  nonce: number;
}>({ nonce: 0 });
const scriptIntent = ref<{
  style?: 'sinking-ai' | 'boutique' | 'interactive';
  createNew?: boolean;
  nonce: number;
}>({ nonce: 0 });
const videoIntent = ref<{
  script?: string;
  mode?: 'ai-short' | 'sinking' | 'interactive';
  planId?: string;
  createNew?: boolean;
  nonce: number;
}>({ nonce: 0 });
const editIntent = ref<{
  mode?: 'normal' | 'interactive';
  planId?: string;
  createNew?: boolean;
  nonce: number;
}>({ nonce: 0 });

const writingSeed = ref<{ title?: string; summary?: string; category?: string } | null>(null);
const scriptSeed = ref<{ bookTitle: string; chapterTitle: string; content: string } | null>(null);

const user = ref<MoliUser | null>(null);
const opening = ref(!!getSavedToken());
let accountRequest = 0;
const isLoggedIn = computed(() => Boolean(user.value && getSavedToken()));
const liveConnected = ref(false);
const notices = ref<NoticeItem[]>([]);
const noticesLoading = ref(false);
const settings = ref<PublicSettings>({});
const release = ref<ReleaseInfo | null>(null);
const shopStatus = ref<ShopStatusData | null>(null);

interface NavSubItem {
  id: string;
  label: string;
  route: MainRoute;
  run: () => void;
}

interface NavGroup {
  id: MainRoute;
  label: string;
  icon: 'home' | 'intel' | 'studio' | 'video' | 'edit' | 'works';
  color: string;
  children?: NavSubItem[];
}

function openIntel(kind: 'novel' | 'media') {
  intelKind.value = kind;
  activeRoute.value = 'intel';
  activeSubId.value = `intel:${kind}`;
  expandedGroup.value = 'intel';
}

function openWriting(opts: { mode?: 'write' | 'topic' | 'cover'; kind?: 'short' | 'long'; projectId?: string; createNew?: boolean; subId?: string }) {
  writingIntent.value = {
    mode: opts.mode,
    kind: opts.kind,
    projectId: opts.projectId,
    createNew: opts.createNew,
    nonce: Date.now()
  };
  activeRoute.value = 'writing';
  activeSubId.value = opts.subId || (opts.mode === 'topic' ? 'writing:topic' : opts.kind === 'long' ? 'writing:long' : 'writing:short');
  expandedGroup.value = 'writing';
}

function openScript(style: 'sinking-ai' | 'boutique' | 'interactive' = 'sinking-ai', createNew = false) {
  scriptIntent.value = { style, createNew, nonce: Date.now() };
  activeRoute.value = 'script';
  activeSubId.value = style === 'interactive' ? 'script:interactive' : 'script:novel';
  expandedGroup.value = 'writing';
}

function openVideo(mode: 'ai-short' | 'sinking' | 'interactive' = 'sinking', planId?: string, createNew = false) {
  videoIntent.value = { mode, planId, createNew, nonce: Date.now() };
  activeRoute.value = 'video';
  activeSubId.value = `video:${mode}`;
  expandedGroup.value = 'video';
}

function openEdit(mode: 'normal' | 'interactive' = 'normal', planId?: string, createNew = false) {
  editIntent.value = { mode, planId, createNew, nonce: Date.now() };
  activeRoute.value = 'edit';
  activeSubId.value = `edit:${mode}`;
  expandedGroup.value = 'edit';
}

const navGroups: NavGroup[] = [
  { id: 'home', label: '首页', icon: 'home', color: '#0284c7' },
  {
    id: 'intel',
    label: '情报网',
    icon: 'intel',
    color: '#0891b2',
    children: [
      { id: 'intel:novel', label: '小说榜单', route: 'intel', run: () => openIntel('novel') },
      { id: 'intel:media', label: '自媒体榜单', route: 'intel', run: () => openIntel('media') }
    ]
  },
  {
    id: 'writing',
    label: '文字创作',
    icon: 'studio',
    color: '#d97706',
    children: [
      { id: 'writing:topic', label: '辅助选题', route: 'writing', run: () => openWriting({ mode: 'topic', subId: 'writing:topic' }) },
      { id: 'writing:long', label: '中长篇创作', route: 'writing', run: () => openWriting({ mode: 'write', kind: 'long', subId: 'writing:long' }) },
      { id: 'writing:short', label: '中/短篇创作', route: 'writing', run: () => openWriting({ mode: 'write', kind: 'short', subId: 'writing:short' }) },
      { id: 'script:novel', label: '小说剧本', route: 'script', run: () => openScript('sinking-ai') },
      { id: 'script:interactive', label: '互动剧剧本', route: 'script', run: () => openScript('interactive') }
    ]
  },
  {
    id: 'video',
    label: '视频创作',
    icon: 'video',
    color: '#e11d48',
    children: [
      { id: 'video:ai-short', label: 'AI 短片创作', route: 'video', run: () => openVideo('ai-short') },
      { id: 'video:sinking', label: '下沉剧创作', route: 'video', run: () => openVideo('sinking') },
      { id: 'video:interactive', label: '互动剧创作', route: 'video', run: () => openVideo('interactive') }
    ]
  },
  {
    id: 'edit',
    label: '视频剪辑',
    icon: 'edit',
    color: '#7c3aed',
    children: [
      { id: 'edit:normal', label: '正常剪辑', route: 'edit', run: () => openEdit('normal') },
      { id: 'edit:interactive', label: '互动剧剪辑', route: 'edit', run: () => openEdit('interactive') }
    ]
  },
  { id: 'works', label: '我的作品', icon: 'works', color: '#0d9488' }
];

const routeTitles: Record<MainRoute, string> = {
  home: '墨鲤 / 首页',
  intel: '墨鲤 / 情报网',
  writing: '墨鲤 / 文字创作',
  script: '墨鲤 / 剧本创作',
  video: '墨鲤 / 视频创作',
  edit: '墨鲤 / 视频剪辑',
  works: '墨鲤 / 我的作品',
  settings: '墨鲤 / 软件设置',
  account: '墨鲤 / 我的账号'
};

const displayPoints = computed(() => {
  const fromShop = shopStatus.value?.balancePoints ?? shopStatus.value?.points;
  if (typeof fromShop === 'number') return fromShop;
  return user.value?.creditModels?.balancePoints ?? 0;
});

const memberSubLabel = computed(() => {
  const u = user.value;
  if (!u) return '未登录';
  if (u.plan === 'lifetime') return '永久会员';
  if (u.plan === 'annual') return '年度会员';
  if (u.plan === 'monthly') return '月度会员';
  if (u.permissions?.create) return '已开通会员';
  return '创作账号';
});

const workCount = computed(() => {
  void cloudSyncTick.value;
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEYS.novels) || '[]');
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
});

const scriptCount = computed(() => {
  void cloudSyncTick.value;
  try {
    const arr = JSON.parse(localStorage.getItem(LS_KEYS.scripts) || '[]');
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
});

const videoCount = computed(() => {
  void cloudSyncTick.value;
  try {
    const vp = JSON.parse(localStorage.getItem(LS_KEYS.videoPlans) || '[]');
    const ep = JSON.parse(localStorage.getItem(LS_KEYS.editPlans) || '[]');
    return (Array.isArray(vp) ? vp.length : 0) + (Array.isArray(ep) ? ep.length : 0);
  } catch {
    return 0;
  }
});

const downloadHref = computed(() => {
  const raw = release.value?.url || '';
  if (!raw) return '/reignix/h5/downloads.html';
  try {
    const url = new URL(raw, window.location.origin);
    return url.pathname.startsWith('/reignix/') ? url.pathname + url.search : '/reignix/h5/downloads.html';
  } catch { return '/reignix/h5/downloads.html'; }
});

function applyTheme(dark = darkMode.value) {
  darkMode.value = dark;
  document.body.setAttribute('data-mode', dark ? 'dark' : 'light');
  localStorage.setItem('moli_web_mode', dark ? 'dark' : 'light');
}

function clickNavGroup(g: NavGroup) {
  if (g.children?.length) {
    const willExpand = expandedGroup.value !== g.id;
    expandedGroup.value = willExpand ? g.id : null;
    if (activeRoute.value !== g.id && !(g.id === 'writing' && activeRoute.value === 'script')) {
      g.children[0].run();
    }
    return;
  }
  activeRoute.value = g.id;
  activeSubId.value = g.id;
}

function goSettings(tab = 'api') {
  settingsTab.value = tab;
  activeRoute.value = 'settings';
  activeSubId.value = `settings:${tab}`;
}

function navigateFromHome(target: string) {
  if (target === 'settings') goSettings('api');
  else if (target === 'intel') openIntel('novel');
  else if (target === 'writing') openWriting({ mode: 'write' });
  else if (target === 'video') openVideo('sinking');
  else if (target === 'edit') openEdit('normal');
  else {
    activeRoute.value = target as MainRoute;
    activeSubId.value = target;
  }
}

async function loadPublicFeed() {
  noticesLoading.value = true;
  try {
    const [nRes, sRes, rRes] = await Promise.allSettled([
      fetchPublicNotices(50),
      fetchPublicSettings(),
      fetchLatestRelease()
    ]);
    if (nRes.status === 'fulfilled') {
      notices.value = nRes.value;
      liveConnected.value = true;
    }
    if (sRes.status === 'fulfilled') settings.value = sRes.value;
    if (rRes.status === 'fulfilled' && rRes.value) release.value = rRes.value;
  } finally {
    noticesLoading.value = false;
  }
}

function resetAccount() {
  accountRequest++;
  bindWorkspace(null);
  user.value = null;
  shopStatus.value = null;
  showXiaoyu.value = false;
  pendingPrompt.value = '';
  showNewModal.value = false;
  writingSeed.value = null;
  scriptSeed.value = null;
  writingIntent.value = { nonce: 0 };
  scriptIntent.value = { nonce: 0 };
  videoIntent.value = { nonce: 0 };
  editIntent.value = { nonce: 0 };
  activeRoute.value = 'home';
  activeSubId.value = 'home';
  expandedGroup.value = null;
  opening.value = false;
}

async function refreshAccount() {
  const token = getSavedToken();
  if (!token) return resetAccount();
  const request = ++accountRequest;
  const valid = () => request === accountRequest && token === getSavedToken();
  if (!user.value) opening.value = true;
  try {
    const me = await fetchMe(token);
    if (!valid()) return;
    if (!me.user?.id) throw new Error('未能识别账号');
    const first = user.value?.id !== me.user.id;
    saveSession(token, me.user);
    // 仅首次进入工作区拉取，模型扣费后的余额刷新不能覆盖正在编辑的手稿。
    if (first) {
      opening.value = true;
      bindWorkspace(me.user.id);
      await hydrateWorkspaceFromCloud();
      if (!valid()) return;
    }
    user.value = me.user;
    opening.value = false;
    liveConnected.value = true;
    try {
      const status = await fetchShopStatus();
      if (valid()) shopStatus.value = status;
    } catch {
      // optional
    }
  } catch (err) {
    if (!valid()) return;
    if ((err as { status?: number }).status === 401) {
      saveSession('', null);
      resetAccount();
    }
    liveConnected.value = false;
  } finally {
    if (request === accountRequest) opening.value = false;
  }
}

function handleLoginSuccess(payload: { token: string; user: MoliUser }) {
  if (getSavedToken() !== payload.token) return;
  resetAccount();
  void refreshAccount();
}

function handleLogout() {
  resetAccount();
  void logoutAccount();
}

function onSessionChange(event: StorageEvent) {
  if (!isSessionChange(event)) return;
  resetAccount();
  if (getSavedToken()) void refreshAccount();
}

function openXiaoyuWithPrompt(prompt?: string) {
  if (prompt) pendingPrompt.value = prompt;
  showXiaoyu.value = true;
}

function handleSeedWriting(payload: { title: string; summary: string; category?: string }) {
  writingSeed.value = payload;
  openWriting({ mode: 'topic', subId: 'writing:topic' });
}

function handleScriptVideo(payload: {mode: 'interactive' | 'sinking'; script: string}) {
  openVideo(payload.mode, undefined, true);
  videoIntent.value.script = payload.script;
}

function handleSendToScript(payload: { bookTitle: string; chapterTitle: string; content: string }) {
  let style: 'interactive' | 'sinking-ai' | 'boutique' = 'sinking-ai';
  try {
    const current = JSON.parse(localStorage.getItem(LS_KEYS.scripts) || '[]');
    if (!Array.isArray(current)) throw new Error('invalid archive');
    if (current.length) {
      const title = localStorage.getItem(LS_KEYS.scriptTitle) || '未命名分集剧本';
      const storedStyle = localStorage.getItem(LS_KEYS.scriptStyle);
      if (storedStyle === 'interactive' || storedStyle === 'boutique') style = storedStyle;
      if (!window.confirm('网页目前只保存一部剧本。确定将《' + payload.bookTitle + '》的「' + payload.chapterTitle +
        '」作为改编参考接到现有剧本《' + title + '》吗？已有正文会保留。取消可留在小说页。')) return;
    }
  } catch {
    window.alert('无法核对当前剧本，已暂停导入。请先检查备份。');
    return;
  }
  scriptSeed.value = payload;
  openScript(style);
}

function handleQuickCreate(choice: 'short' | 'long' | 'script' | 'video' | 'edit') {
  showNewModal.value = false;
  if (choice === 'short' || choice === 'long') {
    openWriting({ mode: 'write', kind: choice, createNew: true, subId: `writing:${choice}` });
  } else if (choice === 'script') {
    openScript('sinking-ai', true);
  } else if (choice === 'video') {
    openVideo('sinking', undefined, true);
  } else {
    openEdit('normal', undefined, true);
  }
}

function handleOpenWorkFromLibrary(payload: { type: 'novel' | 'script' | 'video' | 'edit'; id: string; mode?: string }) {
  if (payload.type === 'novel') {
    openWriting({ mode: 'write', projectId: payload.id });
  } else if (payload.type === 'script') {
    const style = localStorage.getItem(LS_KEYS.scriptStyle);
    openScript(style === 'boutique' || style === 'interactive' ? style : 'sinking-ai');
  } else if (payload.type === 'video') {
    openVideo((payload.mode as 'ai-short' | 'sinking' | 'interactive') || 'sinking', payload.id);
  } else {
    openEdit((payload.mode as 'normal' | 'interactive') || 'normal', payload.id);
  }
}

onMounted(() => {
  window.addEventListener('storage', onSessionChange);
  applyTheme(darkMode.value);
  void loadPublicFeed();
  if (getSavedToken()) void refreshAccount();
});
onUnmounted(() => window.removeEventListener('storage', onSessionChange));
</script>

<template>
  <!-- 未登录：1:1 全屏星海拱门水波纹独立登录页 -->
  <div v-if="opening" role="status" class="workspace-opening">正在核对账号与作品存档…</div>
  <LoginPage v-else-if="!isLoggedIn" @success="handleLoginSuccess" />

  <!-- 已登录：1:1 固定 100vh 外框（顶栏 + 左侧栏永久固定不动，仅内部工作区流畅滚动） -->
  <div v-else :key="user?.id" class="moli-shell" :class="{ collapsed: sidebarCollapsed, 'is-intel': activeRoute === 'intel' }">
    <!-- 顶部固定窗口栏（52px） -->
    <header class="moli-titlebar">
      <div class="tb-brand" @click="activeRoute = 'home'; activeSubId = 'home'">
        <img :src="asset('moli-icon.png')" alt="墨鲤" />
        <strong>墨鲤</strong>
      </div>

      <div class="tb-right">
        <button
          class="tb-theme-btn"
          type="button"
          :title="darkMode ? '切换到晴空星海模式' : '切换到暗夜星海模式'"
          @click="applyTheme(!darkMode)"
        >
          <MoliIcons :name="darkMode ? 'sun-warm' : 'moon-star'" :size="24" />
        </button>

        <button
          class="tb-agent-pill"
          :class="{ active: showXiaoyu }"
          type="button"
          @click="showXiaoyu = !showXiaoyu"
        >
          <img :src="asset('moli-icon.png')" alt="" />
          <span>小鱼助手</span>
          <i class="agent-dot" />
        </button>

        <a class="tb-download-pill" :href="downloadHref" target="_blank" rel="noopener noreferrer">
          <i class="dl-dot" />
          <span>桌面版下载</span>
        </a>
        <span class="tb-ver" title="公开桌面版">{{ release?.productVersion ? 'v' + release.productVersion : '网页版' }}</span>
      </div>
    </header>

    <!-- 下方主体区（固定高度 calc(100vh - 52px)，绝不把侧栏滚飞） -->
    <div class="moli-body">
      <aside class="moli-sidebar">
        <nav class="sb-nav" aria-label="主导航">
          <div v-for="g in navGroups" :key="g.id" class="sb-group">
            <button
              type="button"
              class="sb-item"
              :class="{
                active:
                  activeRoute === g.id ||
                  (g.id === 'writing' && activeRoute === 'script')
              }"
              :title="g.label"
              @click="clickNavGroup(g)"
            >
              <span class="sb-ico" :style="{ color: g.color }">
                <MoliIcons :name="g.icon" :size="18" />
              </span>
              <span v-if="!sidebarCollapsed" class="sb-label">{{ g.label }}</span>
              <span v-if="!sidebarCollapsed && g.children" class="sb-arrow">
                <MoliIcons :name="expandedGroup === g.id ? 'chevron-down' : 'chevron-right'" :size="13" />
              </span>
            </button>

            <div v-if="!sidebarCollapsed && g.children && expandedGroup === g.id" class="sb-sub">
              <button
                v-for="sub in g.children"
                :key="sub.id"
                type="button"
                class="sb-sub-item"
                :class="{ active: activeSubId === sub.id }"
                @click="sub.run()"
              >
                <svg v-if="sub.id === 'intel:novel'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
                  <path d="M3 20v-7h4v7zm7 0V5h4v15zm7 0V9h4v11z"/>
                </svg>
                <svg v-else-if="sub.id === 'intel:media'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
                  <path d="M13 2c2 4 1 6 0 8 2 0 3-1 4-3 7 10-1 14-5 14S1 17 8 8c0 2 1 3 2 3 2-2 0-5 3-9Z"/>
                </svg>
                {{ sub.label }}
              </button>
            </div>
          </div>
        </nav>

        <button
          class="sb-edge-toggle"
          type="button"
          :aria-label="sidebarCollapsed ? '展开左侧导航' : '收起左侧导航'"
          @click="sidebarCollapsed = !sidebarCollapsed"
        >
          <MoliIcons :name="sidebarCollapsed ? 'chevron-right' : 'chevron-left'" :size="13" />
        </button>

        <div class="sb-footer">
          <button class="sb-user-btn" type="button" @click="activeRoute = 'account'; activeSubId = 'account'">
            <span class="sb-av-wrap">
              <span class="sb-av">鲤</span>
              <span v-if="user?.permissions?.create" class="sb-crown">
                <MoliIcons name="crown" :size="9" />
              </span>
            </span>
            <span v-if="!sidebarCollapsed" class="sb-user-meta">
              <strong>{{ user?.username }}</strong>
              <span>{{ memberSubLabel }}</span>
            </span>
          </button>

          <button
            v-if="!sidebarCollapsed"
            class="sb-gear-btn"
            :class="{ active: activeRoute === 'settings' }"
            type="button"
            title="软件设置"
            @click="goSettings('api')"
          >
            <MoliIcons name="gear" :size="17" />
          </button>
        </div>
      </aside>

      <!-- 小鱼助手（支持贴左） -->
      <XiaoyuDrawer
        v-if="showXiaoyu && xiaoyuDock === 'left'"
        :open="showXiaoyu"
        dock-side="left"
        :user="user"
        :live-connected="liveConnected"
        :initial-prompt="pendingPrompt"
        @close="showXiaoyu = false"
        @set-dock="(s) => (xiaoyuDock = s)"
        @open-agents="goSettings('agent')"
        @clear-prompt="pendingPrompt = ''"
      />

      <!-- 右侧主工作区（唯一独立滚动容器） -->
      <div class="moli-workspace">
        <div v-if="activeRoute !== 'home'" class="ws-subbar">
          <div class="ws-crumb">{{ activeRoute === 'intel' ? (intelKind === 'novel' ? '墨鲤 / 小说榜单' : '墨鲤 / 自媒体榜单') : routeTitles[activeRoute] }}</div>
          <div class="ws-actions">
            <button type="button" class="ws-btn" @click="activeRoute = 'works'; activeSubId = 'works'">作品列表</button>
            <button type="button" class="ws-btn" @click="goSettings('rules')">✦ 写作规则</button>
            <button type="button" class="ws-btn" @click="goSettings('backup')">备份与恢复</button>
            <button type="button" class="ws-btn primary" @click="showNewModal = true">+ 新建作品</button>
          </div>
        </div>

        <main class="ws-scroll">
          <HomeView
            v-if="activeRoute === 'home'"
            :user="user"
            :notices="notices"
            :notices-loading="noticesLoading"
            :settings="settings"
            :release="release"
            :work-count="workCount"
            :script-count="scriptCount"
            :video-count="videoCount"
            @navigate="navigateFromHome"
            @refresh-notices="loadPublicFeed"
          />

          <IntelView
            v-else-if="activeRoute === 'intel'"
            :user="user"
            :live-connected="liveConnected"
            :initial-kind="intelKind"
            @switch-kind="openIntel"
            @open-xiaoyu="openXiaoyuWithPrompt"
            @seed-writing="handleSeedWriting"
          />

          <WritingStudioView
            v-else-if="activeRoute === 'writing'"
            :key="user?.id"
            :user="user"
            :live-connected="liveConnected"
            :incoming-seed="writingSeed"
            :intent="writingIntent"
            @refresh-account="refreshAccount"
            @clear-seed="writingSeed = null"
            @send-to-script="handleSendToScript"
          />

          <ScriptStudioView
            v-else-if="activeRoute === 'script'"
            :user="user"
            :live-connected="liveConnected"
            :incoming-novel="scriptSeed"
            :intent="scriptIntent"
            @refresh-account="refreshAccount"
            @clear-incoming="scriptSeed = null"
            @go-video="handleScriptVideo"
          />

          <VideoStudioView
            v-else-if="activeRoute === 'video'"
            :user="user"
            :intent="videoIntent"
            @refresh-account="refreshAccount"
          />

          <VideoEditView
            v-else-if="activeRoute === 'edit'"
            :user="user"
            :intent="editIntent"
            @refresh-account="refreshAccount"
          />

          <WorksView
            v-else-if="activeRoute === 'works'"
            @open-work="handleOpenWorkFromLibrary"
            @create-new="showNewModal = true"
          />

          <SettingsView
            v-else-if="activeRoute === 'settings'"
            :user="user"
            :shop-status="shopStatus"
            :settings="settings"
            :live-connected="liveConnected"
            :dark-mode="darkMode"
            :initial-tab="settingsTab"
            @toggle-theme="applyTheme"
            @refresh-account="refreshAccount"
          />

          <AccountView
            v-else
            :user="user"
            :points="displayPoints"
            :shop-status="shopStatus"
            :live-connected="liveConnected"
            @logout="handleLogout"
            @refresh-account="refreshAccount"
            @go-shop="goSettings('rights')"
          />
        </main>
      </div>

      <!-- 小鱼助手（默认贴右） -->
      <XiaoyuDrawer
        v-if="showXiaoyu && xiaoyuDock === 'right'"
        :open="showXiaoyu"
        dock-side="right"
        :user="user"
        :live-connected="liveConnected"
        :initial-prompt="pendingPrompt"
        @close="showXiaoyu = false"
        @set-dock="(s) => (xiaoyuDock = s)"
        @open-agents="goSettings('agent')"
        @clear-prompt="pendingPrompt = ''"
      />
    </div>

    <!-- 新建作品快捷弹窗 -->
    <div v-if="showNewModal" class="new-modal-mask" @click="showNewModal = false">
      <div class="new-modal moli-card" @click.stop>
        <div class="nm-head">
          <h3>新建创作项目</h3>
          <button type="button" class="nm-close" @click="showNewModal = false">
            <MoliIcons name="close" :size="16" />
          </button>
        </div>
        <p class="nm-sub">新建后即刻写入当前工作区并自动同步至云存储。</p>
        <div class="nm-grid">
          <button type="button" class="nm-opt" @click="handleQuickCreate('short')">
            <strong>中短篇小说</strong>
            <span>8,000–30,000 字 · 导语直入 + 黄金节奏</span>
          </button>
          <button type="button" class="nm-opt" @click="handleQuickCreate('long')">
            <strong>中长篇签约小说</strong>
            <span>分章连载 · 角色卡 + 番茄四大红线体检</span>
          </button>
          <button type="button" class="nm-opt" @click="handleQuickCreate('script')">
            <strong>分集短剧 / 漫剧剧本</strong>
            <span>六行低抽卡格式 · 实时切镜与钩子质检</span>
          </button>
          <button type="button" class="nm-opt" @click="handleQuickCreate('video')">
            <strong>视频分镜 / AI 短片</strong>
            <span>望舒四阶段分镜 + 关键帧 + 云端生视频</span>
          </button>
          <button type="button" class="nm-opt" @click="handleQuickCreate('edit')">
            <strong>智能剪辑轨道方案</strong>
            <span>阿准保对白时间轴 + 剪映微调清单</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.workspace-opening {
  min-height: 100vh;
  display: grid;
  place-items: center;
}
.moli-shell {
  width: 100%;
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.moli-titlebar {
  height: var(--titlebar-h);
  flex-shrink: 0;
  background: var(--bg-topbar);
  border-bottom: 1px solid var(--border);
  padding: 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  z-index: 40;
}

.tb-brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  cursor: pointer;
}

.tb-brand img {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  box-shadow: 0 3px 10px rgba(59, 130, 246, 0.22);
}

.tb-brand strong {
  font-size: 16px;
  font-weight: 850;
  letter-spacing: 0.04em;
}

.tb-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tb-theme-btn {
  border: 0;
  background: transparent;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: transform 0.2s var(--ease-spring);
}

.tb-theme-btn:hover {
  transform: scale(1.12) rotate(-8deg);
}

.tb-agent-pill {
  height: 32px;
  padding: 0 12px 0 6px;
  border-radius: 999px;
  border: 1px solid rgba(56, 189, 248, 0.36);
  background: rgba(224, 242, 254, 0.72);
  color: #0369a1;
  font-size: 12.5px;
  font-weight: 750;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

body[data-mode="dark"] .tb-agent-pill {
  background: rgba(56, 189, 248, 0.16);
  color: #7dd3fc;
}

.tb-agent-pill.active {
  background: var(--btn-bg);
  color: #fff;
  border-color: transparent;
}

.tb-agent-pill img {
  width: 20px;
  height: 20px;
  border-radius: 50%;
}

.agent-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #10b981;
}

.tb-download-pill {
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid rgba(245, 158, 11, 0.34);
  background: rgba(254, 243, 199, 0.76);
  color: #b45309;
  font-size: 12px;
  font-weight: 750;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

body[data-mode="dark"] .tb-download-pill {
  background: rgba(245, 158, 11, 0.16);
  color: #fbbf24;
}

.dl-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f59e0b;
}

.tb-ver {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.moli-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.moli-sidebar {
  position: relative;
  width: var(--sidebar-w);
  flex-shrink: 0;
  height: 100%;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
  padding: 12px 10px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  transition: width 0.2s var(--ease-out);
  z-index: 30;
}

.moli-shell.collapsed .moli-sidebar {
  width: 68px;
}

.sb-nav {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sb-item {
  width: 100%;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-primary);
  border-radius: 11px;
  padding: 10px 11px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.8px;
  font-weight: 650;
  cursor: pointer;
  transition: all 0.15s ease;
  white-space: nowrap;
}

.sb-item:hover {
  background: var(--bg-subtle);
}

.sb-item.active {
  background: var(--bg-active);
  color: var(--accent);
  border-color: rgba(56, 189, 248, 0.25);
}

.sb-ico {
  width: 22px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.sb-label {
  flex: 1;
  text-align: left;
}

.sb-arrow {
  color: var(--text-muted);
}

.sb-sub {
  margin: 4px 0 6px 14px;
  padding: 6px;
  border-radius: 12px;
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sb-sub-item {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
  text-align: left;
  padding: 7px 11px;
  border-radius: 9px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.sb-sub-item:hover {
  background: var(--bg-card-solid);
  color: var(--text-primary);
}

.sb-sub-item.active {
  background: var(--bg-active);
  color: var(--accent);
  font-weight: 750;
}

.sb-edge-toggle {
  position: absolute;
  right: -12px;
  top: 50%;
  transform: translateY(-50%);
  width: 22px;
  height: 46px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--bg-card-solid);
  color: var(--text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
  z-index: 35;
}

.sb-footer {
  padding-top: 10px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sb-user-btn {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  padding: 6px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  gap: 9px;
  cursor: pointer;
  text-align: left;
}

.sb-user-btn:hover {
  background: var(--bg-subtle);
}

.sb-av-wrap {
  position: relative;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
}

.sb-av {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: var(--accent-grad);
  color: #fff;
  font-size: 13px;
  font-weight: 850;
  display: grid;
  place-items: center;
}

.sb-crown {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #f59e0b;
  color: #fff;
  display: grid;
  place-items: center;
}

.sb-user-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.sb-user-meta strong {
  font-size: 12.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sb-user-meta span {
  font-size: 11px;
  color: var(--text-muted);
}

.sb-gear-btn {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-secondary);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.sb-gear-btn:hover,
.sb-gear-btn.active {
  background: var(--bg-active);
  color: var(--accent);
}

.moli-workspace {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ws-subbar {
  flex-shrink: 0;
  height: 48px;
  padding: 0 22px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-topbar);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ws-crumb {
  font-size: 13.5px;
  font-weight: 750;
  color: var(--text-secondary);
}

.ws-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ws-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg-card-solid);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
}

.ws-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.ws-btn.primary {
  background: var(--btn-bg);
  color: #fff;
  border-color: transparent;
}

.ws-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 22px 32px;
}

.moli-shell.is-intel { --titlebar-h: 49px; }
.is-intel .ws-subbar { height: 40px; padding: 0 20px; }
.is-intel .ws-btn { height: 33px; font-weight: 500; padding: 0 10px; background: var(--bg-subtle); }
.is-intel .ws-btn.primary { font-weight: 700; background: var(--btn-bg); }
.is-intel .ws-scroll { padding: 18px 24px 26px; }
.is-intel .sb-item { min-height: 43px; font-size: 14.5px; font-weight: 750; }
.is-intel .sb-item.active { color: var(--text-primary); background: transparent; border-color: transparent; }
.is-intel .sb-sub { padding: 0; margin: 2px 0 2px 11px; border-radius: 0; border-left: 1px solid var(--border); background: transparent; }
.is-intel .sb-sub-item { min-height: 40px; font-size: 13.5px; font-weight: 500; display: flex; align-items: center; gap: 10px; padding: 0 12px 0 32px; }
.is-intel .sb-sub-item svg { color: var(--accent); flex: none; }
.is-intel .sb-sub-item.active { color: var(--accent); background: var(--bg-active); font-weight: 700; }
.is-intel .sb-sub-item:hover { background: var(--bg-subtle); }
@media (max-width: 930px) {
  .is-intel .ws-scroll { padding: 14px; }
  .is-intel .ws-crumb { white-space: nowrap; }
  .is-intel .ws-subbar { padding: 0 14px; }
  .is-intel .ws-actions { overflow-x: auto; white-space: nowrap; }
}
@media (max-width: 740px) {
  .is-intel .moli-sidebar { display: none; }
  .is-intel .tb-brand { flex-shrink: 0; }
  .is-intel .ws-btn { padding: 0 7px; font-size: 12px; }
  .is-intel .moli-titlebar { padding: 0 10px; }
  .is-intel .tb-ver, .is-intel .tb-download-pill { display: none; }
  .is-intel .ws-scroll { padding: 12px 10px; }
}

.new-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 150;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: 20px;
}

.new-modal {
  width: min(560px, 94vw);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.nm-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.nm-head h3 {
  margin: 0;
  font-size: 18px;
  font-weight: 850;
}

.nm-close {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.nm-sub {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.nm-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}

.nm-opt {
  padding: 14px 15px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.nm-opt:hover {
  border-color: var(--accent);
  background: var(--bg-card-solid);
  transform: translateY(-1px);
}

.nm-opt strong {
  font-size: 14.5px;
  color: var(--text-primary);
}

.nm-opt span {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
