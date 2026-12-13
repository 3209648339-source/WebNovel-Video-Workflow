<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  deleteCloudCover,
  deleteCloudMaterial,
  fetchCloudStorageStatus,
  listCloudCovers,
  listCloudMaterials,
  uploadCloudMaterial,
  type CloudCoverItem,
  type CloudMaterialItem,
  type CloudStorageStatus,
  type EditPlanItem,
  type VideoPlanItem
} from '../services/api';
import { LS_KEYS, cloudSyncMessage, cloudSyncTick, formatBytes, pushWorkspaceToCloudNow } from '../services/cloudSync';
import { exportTextFile } from '../utils/craftEngine';
import MoliIcons from './MoliIcons.vue';

const emit = defineEmits<{
  (e: 'open-work', payload: { type: 'novel' | 'script' | 'video' | 'edit'; id: string; mode?: string }): void;
  (e: 'create-new'): void;
}>();

type FilterTab = 'all' | 'novel' | 'script' | 'video' | 'materials' | 'covers';
const filter = ref<FilterTab>('all');
const q = ref('');

const cloudStat = ref<CloudStorageStatus | null>(null);
const materials = ref<CloudMaterialItem[]>([]);
const covers = ref<CloudCoverItem[]>([]);
const uploadBusy = ref(false);
const noticeMsg = ref('');

interface WorkSummary {
  id: string;
  type: 'novel' | 'script' | 'video' | 'edit';
  mode?: string;
  badge: string;
  title: string;
  meta: string;
  chars: number;
  updatedAt: string;
  rawText: string;
}

const works = computed<WorkSummary[]>(() => {
  void cloudSyncTick.value;
  const list: WorkSummary[] = [];
  try {
    const novels = JSON.parse(localStorage.getItem(LS_KEYS.novels) || '[]') as Array<{
      id: string;
      kind: string;
      title: string;
      genre: string;
      updatedAt: string;
      chapters: Array<{ title: string; content: string }>;
    }>;
    for (const n of novels) {
      const text = (n.chapters || []).map((c) => `${c.title}\n\n${c.content}`).join('\n\n');
      list.push({
        id: n.id,
        type: 'novel',
        badge: '小说',
        title: n.title || '未命名小说',
        meta: `${n.kind === 'short' ? '中短篇' : '中长篇'} · ${n.genre || '网文'} · ${(n.chapters || []).length} 章`,
        chars: text.replace(/\s+/g, '').length,
        updatedAt: n.updatedAt || '云存储 同步',
        rawText: text
      });
    }
  } catch {
    // ignore
  }
  try {
    const eps = JSON.parse(localStorage.getItem(LS_KEYS.scripts) || '[]') as Array<{
      id: string;
      title: string;
      content: string;
    }>;
    if (eps.length) {
      const sTitle = localStorage.getItem(LS_KEYS.scriptTitle) || '墨鲤分集剧本';
      const text = eps.map((e) => `【${e.title}】\n\n${e.content}`).join('\n\n');
      list.push({
        id: 'script-main',
        type: 'script',
        badge: '剧本',
        title: sTitle,
        meta: `分集剧本 · 共 ${eps.length} 集`,
        chars: text.replace(/\s+/g, '').length,
        updatedAt: '云存储 同步',
        rawText: text
      });
    }
  } catch {
    // ignore
  }
  try {
    const vPlans = JSON.parse(localStorage.getItem(LS_KEYS.videoPlans) || '[]') as VideoPlanItem[];
    for (const vp of vPlans) {
      list.push({
        id: vp.id,
        type: 'video',
        mode: vp.mode,
        badge: '视频分镜',
        title: vp.title || '望舒分镜方案',
        meta: `视频创作 · ${vp.mode === 'sinking' ? '下沉剧' : vp.mode === 'ai-short' ? 'AI 短片' : '互动剧'}`,
        chars: (vp.planOutput || '').replace(/\s+/g, '').length,
        updatedAt: vp.updatedAt || '云存储 同步',
        rawText: `${vp.scriptInput}\n\n---\n\n${vp.planOutput}`
      });
    }
    const ePlans = JSON.parse(localStorage.getItem(LS_KEYS.editPlans) || '[]') as EditPlanItem[];
    for (const ep of ePlans) {
      list.push({
        id: ep.id,
        type: 'edit',
        mode: ep.mode,
        badge: '剪辑方案',
        title: ep.title || '阿准剪辑轨道',
        meta: `视频剪辑 · ${ep.mode === 'normal' ? '正常剪辑' : '互动剧剪辑'}`,
        chars: (ep.planOutput || '').replace(/\s+/g, '').length,
        updatedAt: ep.updatedAt || '云存储 同步',
        rawText: `${ep.brief}\n\n---\n\n${ep.planOutput}`
      });
    }
  } catch {
    // ignore
  }

  return list.filter((w) => {
    if (filter.value === 'novel' && w.type !== 'novel') return false;
    if (filter.value === 'script' && w.type !== 'script') return false;
    if (filter.value === 'video' && w.type !== 'video' && w.type !== 'edit') return false;
    if (q.value.trim() && !w.title.toLowerCase().includes(q.value.trim().toLowerCase())) return false;
    return true;
  });
});

const filteredMaterials = computed(() => {
  const kw = q.value.trim().toLowerCase();
  if (!kw) return materials.value;
  return materials.value.filter((m) => m.name.toLowerCase().includes(kw));
});

async function refreshCloudFiles() {
  try {
    const [st, mat, cov] = await Promise.all([
      fetchCloudStorageStatus(),
      listCloudMaterials(),
      listCloudCovers()
    ]);
    cloudStat.value = st;
    materials.value = mat.items || [];
    covers.value = cov.items || [];
  } catch (err) {
    noticeMsg.value = `刷新云端存储失败：${(err as Error).message}`;
  }
}

async function handleDeleteWork(w: WorkSummary) {
  if (!window.confirm(`确定删除「${w.title}」并同步更新云存储 存档吗？`)) return;
  try {
    if (w.type === 'novel') {
      const list = JSON.parse(localStorage.getItem(LS_KEYS.novels) || '[]') as Array<{ id: string }>;
      localStorage.setItem(LS_KEYS.novels, JSON.stringify(list.filter((x) => x.id !== w.id)));
    } else if (w.type === 'script') {
      localStorage.setItem(LS_KEYS.scripts, '[]');
    } else if (w.type === 'video') {
      const list = JSON.parse(localStorage.getItem(LS_KEYS.videoPlans) || '[]') as Array<{ id: string }>;
      localStorage.setItem(LS_KEYS.videoPlans, JSON.stringify(list.filter((x) => x.id !== w.id)));
    } else if (w.type === 'edit') {
      const list = JSON.parse(localStorage.getItem(LS_KEYS.editPlans) || '[]') as Array<{ id: string }>;
      localStorage.setItem(LS_KEYS.editPlans, JSON.stringify(list.filter((x) => x.id !== w.id)));
    }
    cloudSyncTick.value++;
    if (!(await pushWorkspaceToCloudNow('作品删除同步'))) {
      noticeMsg.value = `已从本地移除，云端尚未确认。${cloudSyncMessage.value}`;
      return;
    }
    noticeMsg.value = `已删除「${w.title}」并同步至云存储。`;
    await refreshCloudFiles();
  } catch (err) {
    noticeMsg.value = `删除失败：${(err as Error).message}`;
  }
}

async function handleUploadFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  if (!files.length) return;
  uploadBusy.value = true;
  noticeMsg.value = `正在将 ${files.length} 份创作资料上传至云存储…`;
  try {
    let totalBytes = 0;
    for (const f of files) {
      const res = await uploadCloudMaterial(f, 'general');
      totalBytes += res.bytes;
    }
    noticeMsg.value = `上传成功：${files.length} 份资料（共 ${formatBytes(totalBytes)}）已存入云存储！`;
    filter.value = 'materials';
    await refreshCloudFiles();
  } catch (err) {
    noticeMsg.value = `上传失败：${(err as Error).message}`;
  } finally {
    uploadBusy.value = false;
  }
}

async function handleDeleteMaterial(id: string) {
  try {
    await deleteCloudMaterial(id);
    noticeMsg.value = '已从云存储 删除该资料。';
    await refreshCloudFiles();
  } catch (err) {
    noticeMsg.value = (err as Error).message;
  }
}

async function handleDeleteCover(id: string) {
  try {
    await deleteCloudCover(id);
    noticeMsg.value = '已从云存储 删除该封面图。';
    await refreshCloudFiles();
  } catch (err) {
    noticeMsg.value = (err as Error).message;
  }
}

onMounted(() => {
  void refreshCloudFiles();
});
</script>

<template>
  <div class="works-page">
    <div class="w-head moli-card">
      <div class="w-tabs">
        <button type="button" :class="{ active: filter === 'all' }" @click="filter = 'all'">全部作品</button>
        <button type="button" :class="{ active: filter === 'novel' }" @click="filter = 'novel'">小说</button>
        <button type="button" :class="{ active: filter === 'script' }" @click="filter = 'script'">剧本</button>
        <button type="button" :class="{ active: filter === 'video' }" @click="filter = 'video'">分镜与剪辑</button>
        <button type="button" :class="{ active: filter === 'materials' }" @click="filter = 'materials'">
          云端资料（{{ materials.length }}）
        </button>
        <button type="button" :class="{ active: filter === 'covers' }" @click="filter = 'covers'">
          云端封面（{{ covers.length }}）
        </button>
      </div>
      <div class="w-tools">
        <input v-model="q" class="moli-input w-search" placeholder="搜索作品或资料…" />
        <label class="moli-btn soft" :class="{ disabled: uploadBusy }">
          <MoliIcons name="cloud" :size="14" />
          {{ uploadBusy ? '上传中…' : '上传资料到雨云' }}
          <input
            type="file"
            multiple
            accept=".txt,.md,.json,.csv,.pdf,.doc,.docx,.png,.jpg,.jpeg,.webp,.mp3,.wav,.mp4"
            hidden
            :disabled="uploadBusy"
            @change="handleUploadFile"
          />
        </label>
        <button class="moli-btn primary" type="button" @click="$emit('create-new')">+ 新建作品</button>
      </div>
    </div>

    <div class="cloud-strip moli-card">
      <div class="cs-left">
        <MoliIcons name="cloud" :size="15" />
        <span>
          对象存储 <b>{{ cloudStat?.bucket || '未配置' }}</b>（私有隔离）· 当前账号已存
          <b>{{ formatBytes(cloudStat?.totalBytes ?? cloudStat?.workspaceBytes ?? 0) }}</b>
          （资料 {{ materials.length }} 份 · 封面/关键帧 {{ covers.length }} 张）
        </span>
      </div>
      <button class="moli-btn" type="button" @click="refreshCloudFiles">刷新云端列表</button>
    </div>

    <p v-if="noticeMsg" class="w-notice">{{ noticeMsg }}</p>

    <div v-if="filter === 'materials'" class="mat-list">
      <div v-if="!filteredMaterials.length" class="empty-card moli-card">
        <p>你的私有存储桶 <b>demo-workspace</b> 还没有上传过创作资料。</p>
        <p class="sub">点击右上角「上传资料到雨云」，可直传参考小说、人设大纲、参考图或音频视频素材（单文件 ≤ 20MB）。</p>
      </div>
      <div v-else class="w-grid">
        <article v-for="m in filteredMaterials" :key="m.id" class="w-card moli-card">
          <div class="w-top">
            <span class="moli-pill accent">{{ m.ext.replace('.', '').toUpperCase() || 'FILE' }}</span>
            <span class="w-date">{{ formatBytes(m.size) }}</span>
          </div>
          <img v-if="m.mimeType.startsWith('image/')" class="mat-thumb" :src="m.signedUrl" :alt="m.name" />
          <h3>{{ m.name }}</h3>
          <p class="w-meta">云端路径：{{ m.key }}</p>
          <div class="w-foot">
            <a class="moli-btn soft" :href="m.signedUrl" target="_blank" rel="noopener">
              <MoliIcons name="download" :size="14" />
              私有签名下载
            </a>
            <button class="moli-btn" type="button" @click="handleDeleteMaterial(m.id)">删除</button>
          </div>
        </article>
      </div>
    </div>

    <div v-else-if="filter === 'covers'" class="mat-list">
      <div v-if="!covers.length" class="empty-card moli-card">
        <p>暂未生成或保存云端封面 / 视频关键帧。</p>
        <p class="sub">在「文字创作 → 封面工坊」或「视频创作 → 关键帧工坊」生成图片后会自动加密存入云存储。</p>
      </div>
      <div v-else class="w-grid">
        <article v-for="c in covers" :key="c.id" class="w-card moli-card">
          <img class="cov-thumb" :src="c.signedUrl" :alt="c.id" />
          <div class="w-top">
            <span class="w-date">{{ formatBytes(c.size) }}</span>
            <span class="w-date">{{ c.id.slice(0, 18) }}</span>
          </div>
          <div class="w-foot">
            <a class="moli-btn soft" :href="c.signedUrl" target="_blank" rel="noopener">原图下载</a>
            <button class="moli-btn" type="button" @click="handleDeleteCover(c.id)">删除</button>
          </div>
        </article>
      </div>
    </div>

    <div v-else-if="!works.length" class="empty-card moli-card">
      <p>当前分类下暂无已保存作品。</p>
      <p class="sub">点击右上角「+ 新建作品」开始创作，内容会自动同步进云存储。</p>
    </div>

    <div v-else class="w-grid">
      <article v-for="w in works" :key="w.type + '-' + w.id" class="w-card moli-card interactive">
        <div class="w-top">
          <span class="moli-pill" :class="w.type === 'novel' ? 'accent' : w.type === 'script' ? 'ok' : 'warn'">
            {{ w.badge }}
          </span>
          <span class="w-date">{{ w.updatedAt }}</span>
        </div>
        <h3>{{ w.title }}</h3>
        <p class="w-meta">{{ w.meta }} · {{ w.chars.toLocaleString('zh-CN') }} 字</p>
        <div class="w-foot">
          <button
            class="moli-btn soft"
            type="button"
            @click="$emit('open-work', { type: w.type, id: w.id, mode: w.mode })"
          >
            打开继续创作
          </button>
          <button class="moli-btn" type="button" @click="exportTextFile(w.title, w.rawText, 'doc')">
            <MoliIcons name="download" :size="14" />
            Word
          </button>
          <button class="moli-btn" type="button" @click="handleDeleteWork(w)">删除</button>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.works-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.w-head {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.w-tabs {
  display: inline-flex;
  gap: 4px;
  padding: 4px;
  border-radius: 12px;
  background: var(--bg-subtle);
  flex-wrap: wrap;
}

.w-tabs button {
  border: 0;
  padding: 7px 12px;
  border-radius: 9px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
}

.w-tabs button.active {
  background: var(--bg-card-solid);
  color: var(--accent);
}

.w-tools {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.w-search {
  width: 190px;
}

.cloud-strip {
  padding: 10px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.cs-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.w-notice {
  margin: 0;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgba(14, 165, 233, 0.1);
  color: var(--accent);
  font-size: 13px;
  font-weight: 600;
}

.empty-card {
  padding: 36px 24px;
  text-align: center;
}

.empty-card p {
  margin: 0 0 8px;
  font-size: 14px;
}

.empty-card .sub {
  font-size: 12.5px;
  color: var(--text-muted);
}

.w-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 14px;
}

@media (max-width: 1080px) {
  .w-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

.w-card {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.w-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.w-date {
  font-size: 11.5px;
  color: var(--text-muted);
}

.w-card h3 {
  margin: 0;
  font-size: 15.5px;
  word-break: break-all;
}

.w-meta {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  word-break: break-all;
}

.mat-thumb,
.cov-thumb {
  width: 100%;
  height: 156px;
  object-fit: cover;
  border-radius: 10px;
  background: var(--bg-subtle);
}

.w-foot {
  margin-top: auto;
  padding-top: 8px;
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
</style>
