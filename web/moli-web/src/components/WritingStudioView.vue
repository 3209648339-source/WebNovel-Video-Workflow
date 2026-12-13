<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { CREDIT_MODELS } from '../data/catalog';
import {
  deleteCloudCover,
  listCloudCovers,
  runCreditImageModel,
  runCreditTextModel,
  saveCloudCover,
  sendAssistantMessage,
  uploadCloudMaterial,
  type CloudCoverItem,
  type MoliUser
} from '../services/api';
import {
  LS_KEYS,
  cloudSyncMessage,
  cloudSyncState,
  cloudSyncTick,
  getAgentModelForRole,
  getUserCustomRules,
  hydrateWorkspaceFromCloud,
  pushWorkspaceToCloudNow,
  scheduleCloudSync
} from '../services/cloudSync';
import {
  buildNovelSystemPrompt,
  exportTextFile,
  inspectNovelText,
  buildChapterTask,
  checkWritingReply,
  applyWritingCandidate,
  type NovelChapter,
  type NovelProject,
  type WritingAction
} from '../utils/craftEngine';
import MoliIcons from './MoliIcons.vue';

const props = defineProps<{
  user: MoliUser | null;
  liveConnected: boolean;
  incomingSeed?: { title?: string; summary?: string; category?: string } | null;
  intent?: {
    mode?: 'write' | 'topic' | 'cover';
    kind?: 'short' | 'long';
    projectId?: string;
    createNew?: boolean;
    nonce: number;
  };
}>();

const emit = defineEmits<{
  (e: 'open-login'): void;
  (e: 'refresh-account'): void;
  (e: 'clear-seed'): void;
  (e: 'send-to-script', payload: { bookTitle: string; chapterTitle: string; content: string }): void;
}>();

const storageError = ref('');
let storedKey = LS_KEYS.novels;
let storedVersion: string | null = null;
let readable = false;

function loadProjects(): NovelProject[] {
  readable = false;
  try {
    storedKey = LS_KEYS.novels;
    storedVersion = localStorage.getItem(storedKey);
    const parsed: NovelProject[] = storedVersion === null ? [] : JSON.parse(storedVersion);
    if (!Array.isArray(parsed) || !parsed.every((project) =>
      project && typeof project.id === 'string' && !!project.id &&
      ['short', 'long'].includes(project.kind) &&
      Array.isArray(project.chapters) &&
      project.chapters.every((chapter) => chapter && typeof chapter.id === 'string' && !!chapter.id &&
        typeof chapter.content === 'string' && typeof chapter.title === 'string') &&
      new Set(project.chapters.map((chapter) => chapter.id)).size === project.chapters.length
    ) || new Set(parsed.map((project) => project.id)).size !== parsed.length) {
      throw new Error('invalid novel archive');
    }
    readable = true;
    storageError.value = '';
    return parsed;
  } catch {
    storageError.value = '原存档读取失败，已暂停保存以免覆盖。请先备份原存档。';
    return [];
  }
}

const projects = ref<NovelProject[]>(loadProjects());
let disposed = false;
onBeforeUnmount(() => { disposed = true; });
const subMode = ref<'write' | 'topic' | 'cover'>('write');
const activeProjectId = ref(projects.value[0]?.id || '');
const activeChapterId = ref(projects.value[0]?.chapters?.[0]?.id || '');

const currentProject = computed<NovelProject | null>(
  () => projects.value.find((p) => p.id === activeProjectId.value) || projects.value[0] || null
);
const currentChapter = computed<NovelChapter | null>(
  () =>
    currentProject.value?.chapters.find((c) => c.id === activeChapterId.value) ||
    currentProject.value?.chapters[0] ||
    null
);

function createId() {
  return globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2);
}

function todayStr() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

function persistProjects() {
  try {
    if (!readable) return false;
    if (storedKey !== LS_KEYS.novels || localStorage.getItem(storedKey) !== storedVersion) {
      storageError.value = '账号或其他窗口已更新存档，未覆盖。请先导出当前手稿，再重新打开核对。';
      return false;
    }
    const next = JSON.stringify(projects.value);
    localStorage.setItem(storedKey, next);
    storedVersion = next;
    storageError.value = '';
    return true;
  } catch {
    storageError.value = '浏览器存储失败，修改仅保留在当前页面。请先导出备份，再清理空间并重试。';
    return false;
  }
}

function selectProject(p: NovelProject) {
  activeProjectId.value = p.id;
  activeChapterId.value = p.chapters[0]?.id || '';
}

function createNewProject(
  kind: 'short' | 'long',
  prefill?: { title?: string; genre?: string; premise?: string; characters?: string }
) {
  const ts = createId();
  const id = `proj-${ts}`;
  const chId = `ch-${ts}`;
  const proj: NovelProject = {
    id,
    kind,
    title: prefill?.title?.trim() || (kind === 'short' ? '未命名中短篇作品' : '未命名中长篇作品'),
    genre: prefill?.genre?.trim() || (kind === 'short' ? '现代悬疑' : '都市脑洞'),
    premise: prefill?.premise?.trim() || '',
    characters:
      prefill?.characters?.trim() ||
      '【主角】目标、处境与顾虑\n【其他人物】各自诉求、彼此关系、已知与未知',
    updatedAt: todayStr(),
    chapters: [
      {
        id: chId,
        title: kind === 'short' ? '导语 + 第1节' : '第1章 开篇',
        content: ''
      }
    ]
  };
  projects.value = [proj, ...projects.value];
  selectProject(proj);
  subMode.value = 'write';
}

function deleteProject(p: NovelProject) {
  if (!window.confirm(`确定删除作品《${p.title}》吗？删除后将同步更新云存档。`)) return;
  projects.value = projects.value.filter((item) => item.id !== p.id);
  if (projects.value.length) {
    selectProject(projects.value[0]);
  } else {
    activeProjectId.value = '';
    activeChapterId.value = '';
  }
}

function addChapter() {
  if (!currentProject.value) return;
  const num = currentProject.value.chapters.length + 1;
  const ch: NovelChapter = {
    id: 'ch-' + createId(),
    title: currentProject.value.kind === 'short' ? `第${num}节` : `第${num}章 新章节`,
    content: ''
  };
  currentProject.value.chapters.push(ch);
  currentProject.value.updatedAt = todayStr();
  activeChapterId.value = ch.id;
}

function deleteChapter(ch: NovelChapter) {
  if (!currentProject.value || currentProject.value.chapters.length <= 1) return;
  if (!window.confirm(`确定删除「${ch.title}」吗？`)) return;
  currentProject.value.chapters = currentProject.value.chapters.filter((c) => c.id !== ch.id);
  currentProject.value.updatedAt = todayStr();
  if (activeChapterId.value === ch.id) {
    activeChapterId.value = currentProject.value.chapters[0]?.id || '';
  }
}

// 先记录新建意图产生的本地修改，再拉取云端。回填云档时不触发反向覆盖。
let restoringProjects = false;
let localEdit = 0;
watch(projects, () => {
  if (restoringProjects) return;
  localEdit++;
  if (persistProjects() && props.user) scheduleCloudSync('小说作品', 1600);
}, { deep: true, flush: 'sync' });

function restoreProjects(loaded: NovelProject[]) {
  restoringProjects = true;
  try {
    projects.value = loaded;
    const project = loaded.find((item) => item.id === activeProjectId.value) || loaded[0];
    activeProjectId.value = project?.id || '';
    if (!project?.chapters.some((item) => item.id === activeChapterId.value)) {
      activeChapterId.value = project?.chapters[0]?.id || '';
    }
  } finally {
    restoringProjects = false;
  }
}

// 接收左侧栏子菜单 / 我的作品直达 / 顶部新建作品意图
watch(
  () => props.intent?.nonce,
  () => {
    const it = props.intent;
    if (!it || !it.nonce) return;
    if (it.mode) subMode.value = it.mode;
    if (it.projectId) {
      const target = projects.value.find((p) => p.id === it.projectId);
      if (target) selectProject(target);
      return;
    }
    if (it.createNew && it.kind) {
      createNewProject(it.kind);
      return;
    }
    if (it.kind && it.mode === 'write') {
      const existing = projects.value.find((p) => p.kind === it.kind);
      if (existing) selectProject(existing);
    }
  },
  { immediate: true }
);

// 接收来自情报网的一键立项
const topicKeyword = ref('');
const topicGenre = ref('都市悬疑 / 现实痛点');
const topicResult = ref('');
const topicBusy = ref(false);

watch(
  () => props.incomingSeed,
  (seed) => {
    if (!seed?.title) return;
    subMode.value = 'topic';
    if (seed.category) topicGenre.value = seed.category;
    topicKeyword.value = `对标热榜《${seed.title}》（${seed.category || '爆款题材'}）：\n${seed.summary || ''}`;
    emit('clear-seed');
  },
  { immediate: true }
);

const audit = computed(() => inspectNovelText(currentChapter.value?.content || ''));

// 模型选择（默认同步「设置 → Agent 设置」墨生主力模型）
const textModels = CREDIT_MODELS.filter((m) => m.kind === 'text');
const imageModels = CREDIT_MODELS.filter((m) => m.kind === 'image');
const selectedModel = ref(getAgentModelForRole('writer', 'deepseek-v4.1-flash-1017-3'));
const instruction = ref('');
const aiBusy = ref(false);
const aiFeedback = ref('');
const aiReviewOutput = ref('');
const topicStatus = ref('');
const topicOptions = computed(() => topicResult.value.split(/^\s*---+\s*$/m).map((part) => part.trim()).filter(Boolean));
const candidate = ref<{ action: 'draft' | 'polish'; text: string; revision: number } | null>(null);
const undo = ref<{ content: string; revision: number } | null>(null);
const revision = ref(0);
let selection = 0;
let writeRequest = 0;
let topicRequest = 0;

// A → B → A 也视作新选择。按次序作废，不能只在回包时比对当前 ID。
watch([activeProjectId, activeChapterId, () => props.user?.id], () => {
  selection++;
  instruction.value = '';
  candidate.value = null;
  aiFeedback.value = '';
  aiReviewOutput.value = '';
  undo.value = null;
}, { flush: 'sync' });

watch([currentProject, instruction], () => {
  revision.value++;
  if (aiReviewOutput.value) {
    aiReviewOutput.value = '';
    aiFeedback.value = '正文、设定或要求已更改，旧审稿意见已失效。';
  }
  undo.value = null;
}, { deep: true, flush: 'sync' });

watch([topicKeyword, topicGenre], () => {
  topicRequest++;
  topicResult.value = '';
  topicStatus.value = '';
  topicBusy.value = false;
});

function adoptCandidate() {
  const project = currentProject.value;
  const chapter = currentChapter.value;
  const result = candidate.value;
  if (!result || !project || !chapter || result.revision !== revision.value) return;
  const before = chapter.content;
  try {
    chapter.content = applyWritingCandidate(before, result.action, result.text);
    project.updatedAt = todayStr();
    candidate.value = null;
    undo.value = { content: before, revision: revision.value };
    aiFeedback.value = '已采纳。如需恢复，请在继续编辑前撤销。';
  } catch (err) {
    aiFeedback.value = (err as Error).message;
  }
}

function undoAdoption() {
  const previous = undo.value;
  if (!previous || previous.revision !== revision.value || !currentChapter.value) return;
  currentChapter.value.content = previous.content;
  undo.value = null;
  aiFeedback.value = '已恢复采纳前的正文。';
}

function buildSystemWithUserRules(mode: 'short' | 'long' | 'topic'): string {
  const base = buildNovelSystemPrompt(mode);
  const custom = getUserCustomRules();
  return custom ? `${base}\n\n【作者写作偏好，在本次任务范围内使用】\n${custom}` : base;
}

async function invokeModel(systemPrompt: string, userPrompt: string, maxTokens = 4096) {
  if (!props.user) {
    emit('open-login');
    throw new Error('请先登录墨鲤账号再调用模型。');
  }
  const owner = props.user.id;
  const messages = [
    { role: 'system' as const, content: systemPrompt },
    { role: 'user' as const, content: userPrompt }
  ];
  if (selectedModel.value === 'builtin-free') {
    if (messages.some((m) => m.content.length > 60000)) {
      throw new Error('材料超出内置助手单条上限，请分章处理或精简参考资料。');
    }
    const res = await sendAssistantMessage(messages);
    return { text: checkWritingReply(res.content, res.finishReason), receipt: '内置助手' };
  }
  const res = await runCreditTextModel({ model: selectedModel.value, messages, maxTokens });
  if (!disposed && props.user?.id === owner) emit('refresh-account');
  const costNote = res.funding === 'developer_test'
    ? '（开发者测试通道，实扣 0 分）'
    : typeof res.chargedPoints === 'number' ? '（本次扣减 ' + res.chargedPoints + ' 积分）' : '';
  return { text: checkWritingReply(res.content, res.finishReason), receipt: res.model + costNote };
}

async function runWriteAction(action: WritingAction) {
  const project = currentProject.value;
  const chapter = currentChapter.value;
  if (aiBusy.value || !project || !chapter || (action !== 'review' && candidate.value)) return;
  const atStart = revision.value;
  const selected = selection;
  const request = ++writeRequest;
  const isActive = () => !disposed && request === writeRequest && selected === selection;
  aiBusy.value = true;
  if (action === 'review') aiReviewOutput.value = '';
  try {
    const task = buildChapterTask(project, chapter, action, instruction.value);
    const operation = { draft: '起稿或续写', polish: '精修', review: '审读' }[action];
    aiFeedback.value = '正在' + operation + '《' + chapter.title + '》 · ' + task.scope;
    const result = await invokeModel(buildSystemWithUserRules(project.kind), task.userPrompt,
      action === 'review' ? 2800 : 4500);
    if (!isActive()) return;
    const stale = atStart !== revision.value;
    aiFeedback.value = result.receipt + ' · ' + task.scope;
    if (action === 'review') {
      if (stale) aiFeedback.value += '。稿件或要求已变化，旧审读意见已失效。';
      else aiReviewOutput.value = result.text;
    } else {
      candidate.value = { action, text: result.text, revision: atStart };
    }
  } catch (err) {
    if (isActive()) aiFeedback.value = '调用未完成，保留原文。' + (err as Error).message;
  } finally {
    if (request === writeRequest) aiBusy.value = false;
  }
}

async function runTopicBrainstorm() {
  if (!topicKeyword.value.trim() || topicBusy.value) return;
  const request = ++topicRequest;
  topicBusy.value = true;
  topicResult.value = '';
  topicStatus.value = '';
  try {
    const prompt = [
      '目标题材\n' + topicGenre.value,
      '灵感与参考\n' + topicKeyword.value,
      '提出三套差异明确的原创方案。每套以独立一行《推荐书名》开头，写清核心矛盾、主要人物的处境与选择、前三章推进和待核实的素材。方案之间单独一行写 ---。'
    ].join('\n\n');
    const result = await invokeModel(buildSystemWithUserRules('topic'), prompt, 3800);
    if (disposed || request !== topicRequest) return;
    topicResult.value = result.text;
    topicStatus.value = result.receipt;
  } catch (err) {
    if (!disposed && request === topicRequest) topicStatus.value = '选题生成失败。' + (err as Error).message;
  } finally {
    if (request === topicRequest) topicBusy.value = false;
  }
}

function createProjectFromTopic(kind: 'short' | 'long') {
  const text = topicResult.value.trim();
  if (!text) return;
  if (text.split(/^\s*---+\s*$/m).filter((part) => part.trim()).length > 1) {
    topicStatus.value = '请在下方选择一套方案后再立项。';
    return;
  }
  const titleMatch = text.match(/《([^《》]{2,32})》/);
  const extractedTitle = titleMatch?.[1] || topicKeyword.value.trim().slice(0, 18) || (kind === 'short' ? '新立项中短篇' : '新立项中长篇');
  createNewProject(kind, {
    title: extractedTitle,
    genre: topicGenre.value.trim() || '都市脑洞',
    premise: text
  });
}

// 3:4 爆款封面工坊
const coverModel = ref('gpt-image-2.6');
const coverPrompt = ref('');
const coverBusy = ref(false);
const coverStatus = ref('');
const coverImage = ref('');
const cloudCovers = ref<CloudCoverItem[]>([]);

// 云存储 云存档自动同步
const syncBusy = ref(false);
const syncNote = ref(props.user ? cloudSyncMessage.value : '暂存本机，登录后可使用云存档');
let configuredModel = selectedModel.value;
watch([cloudSyncState, cloudSyncMessage], () => {
  if (props.user) syncNote.value = cloudSyncMessage.value;
});
watch(cloudSyncTick, () => {
  const configured = getAgentModelForRole('writer', 'deepseek-v4.1-flash-1017-3');
  if (configured && configured !== configuredModel) {
    configuredModel = configured;
    selectedModel.value = configured;
  }
});

watch(
  () => props.user?.id,
  (uid, old) => {
    if (old !== undefined && uid !== old) {
      topicRequest++;
      writeRequest++;
      aiBusy.value = topicBusy.value = false;
      topicStatus.value = topicResult.value = '';
      cloudCovers.value = [];
      coverImage.value = '';
      restoreProjects(loadProjects());
    }
    if (uid) {
      void refreshCloudCovers();
    }
  },
  { immediate: true }
);

async function handleCloudSave(silent = false) {
  if (!props.user) {
    if (!silent) emit('open-login');
    return;
  }
  if (!persistProjects()) return;
  syncBusy.value = true;
  try {
    await pushWorkspaceToCloudNow('小说作品');
    syncNote.value = cloudSyncMessage.value;
  } catch (err) {
    syncNote.value = '云同步失败。' + (err as Error).message;
  } finally {
    syncBusy.value = false;
  }
}

async function handleCloudPull(silent = false) {
  if (!props.user) {
    if (!silent) emit('open-login');
    return;
  }
  if (storageError.value) return;
  const owner = props.user.id;
  const edit = localEdit;
  syncBusy.value = true;
  try {
    const ok = await hydrateWorkspaceFromCloud();
    if (disposed || props.user?.id !== owner) return;
    syncNote.value = cloudSyncMessage.value;
    if (!ok) return;
    if (edit !== localEdit) {
      syncNote.value = '加载时本地有新修改，保留当前稿。请核对云存档状态。';
      return;
    }
    const loaded = loadProjects();
    if (readable && JSON.stringify(loaded) !== JSON.stringify(projects.value)) restoreProjects(loaded);
  } catch (err) {
    syncNote.value = '云端拉取失败。' + (err as Error).message;
  } finally {
    syncBusy.value = false;
  }
}

async function handleUploadRefMaterial(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  const selected = selection;
  const project = currentProject.value;
  const premise = project?.premise;
  input.value = '';
  if (!file) return;
  if (!props.user) {
    emit('open-login');
    return;
  }
  syncBusy.value = true;
  syncNote.value = `正在将资料「${file.name}」上传至云存储…`;
  try {
    const res = await uploadCloudMaterial(file, 'novel-ref');
    if (disposed || selected !== selection) return;
    syncNote.value = `资料已存入云存储（${res.name} · ${(res.bytes / 1024).toFixed(1)} KB）`;
    if (/\.(txt|md)$/i.test(file.name) && file.size <= 300 * 1024) {
      const txt = await file.text();
      if (disposed || selected !== selection) return;
      if (txt.trim() && project && project === currentProject.value && premise === project.premise) {
        project.premise = [
          project.premise,
          `\n【云端资料参考：${file.name}】\n${txt.slice(0, 1200)}`
        ]
          .filter(Boolean)
          .join('\n');
        project.updatedAt = todayStr();
        syncNote.value = '已附上参考资料前 ' + Math.min(1200, txt.length) + ' 字。';
      } else {
        syncNote.value = '资料已上传，未改动当前梗概。';
      }
    }
  } catch (err) {
    syncNote.value = `资料上传失败：${(err as Error).message}`;
  } finally {
    syncBusy.value = false;
  }
}

async function refreshCloudCovers() {
  if (!props.user) return;
  try {
    const res = await listCloudCovers();
    cloudCovers.value = res.items || [];
  } catch {
    // quiet
  }
}

async function handleDeleteCover(id: string) {
  try {
    await deleteCloudCover(id);
    await refreshCloudCovers();
  } catch (err) {
    coverStatus.value = `删除失败：${(err as Error).message}`;
  }
}

watch(activeProjectId, () => {
  coverImage.value = coverStatus.value = coverPrompt.value = '';
});

watch(subMode, (m) => {
  if (m === 'cover') void refreshCloudCovers();
});

async function generateCover() {
  if (!coverPrompt.value.trim() || coverBusy.value) return;
  if (!props.user) {
    emit('open-login');
    return;
  }
  const owner = props.user.id;
  const project = currentProject.value;
  const title = project?.title || 'cover';
  const valid = () => !disposed && props.user?.id === owner && currentProject.value === project;
  coverBusy.value = true;
  coverStatus.value = `正在调用 ${coverModel.value} 绘制 3:4 高清封面（约 15–35 秒）…`;
  try {
    const res = await runCreditImageModel({
      model: coverModel.value,
      prompt: coverPrompt.value.trim(),
      size: coverModel.value.startsWith('gpt-image-') ? '1024x1536' : '2K',
      ratio: '3:4'
    });
    if (!valid()) return;
    coverImage.value = res.imageSrc;
    coverStatus.value = `封面绘制完成！模型：${res.model}（扣减 ${res.chargedPoints ?? 0} 积分）`;
    if (res.imageSrc.startsWith('data:image/')) {
      try {
        await saveCloudCover(res.imageSrc, title);
        if (!valid()) return;
        coverStatus.value += ' · 已自动归档至云存储';
        await refreshCloudCovers();
      } catch {
        if (valid()) coverStatus.value += ' · 云端归档失败，请下载保留。';
      }
    }
    emit('refresh-account');
  } catch (err) {
    coverStatus.value = `封面生成失败：${(err as Error).message}`;
  } finally {
    coverBusy.value = false;
  }
}

function exportBook(format: 'txt' | 'md' | 'doc') {
  const proj = currentProject.value;
  if (!proj || !proj.chapters.some((chapter) => inspectNovelText(chapter.content).hasBody)) return;
  const full = proj.chapters
    .map((c) => `${c.title}\n\n${c.content.trim()}`)
    .join('\n\n====================\n\n');
  exportTextFile(proj.title || '墨鲤作品', full, format);
}

function sendCurrentToScript() {
  if (!currentProject.value || !currentChapter.value || !audit.value.hasBody) return;
  emit('send-to-script', {
    bookTitle: currentProject.value.title,
    chapterTitle: currentChapter.value.title,
    content: currentChapter.value.content
  });
}
</script>

<template>
  <div class="writing-studio">
    <div class="subbar moli-card">
      <div class="sub-tabs">
        <button type="button" :class="{ active: subMode === 'write' }" @click="subMode = 'write'">
          中短篇 / 中长篇写作台
        </button>
        <button type="button" :class="{ active: subMode === 'topic' }" @click="subMode = 'topic'">
          辅助选题与拆书立项
        </button>
        <button type="button" :class="{ active: subMode === 'cover' }" @click="subMode = 'cover'">
          3:4 爆款封面工坊
        </button>
      </div>
      <div class="sub-right">
        <span class="cloud-pill" :class="{ error: storageError || cloudSyncState === 'error', saved: cloudSyncState === 'synced' && !storageError }" role="status" :title="storageError || syncNote">
          <MoliIcons name="cloud" :size="14" />
          <span>{{ storageError || syncNote }}</span>
        </span>
        <button class="moli-btn soft" type="button" :disabled="syncBusy" @click="handleCloudSave(false)">
          {{ syncBusy ? '同步中…' : '立即存雨云' }}
        </button>
        <label class="moli-btn" title="上传参考设定、文档或图片直存云存储">
          上传资料
          <input
            type="file"
            accept=".txt,.md,.json,.csv,.pdf,.doc,.docx,.png,.jpg,.jpeg,.webp,.mp3,.wav,.mp4"
            hidden
            @change="handleUploadRefMaterial"
          />
        </label>
        <button class="moli-btn" type="button" :disabled="syncBusy" @click="handleCloudPull(false)">
          刷新云存档
        </button>
        <select v-model="selectedModel" class="model-picker" aria-label="选择写作模型">
          <option value="builtin-free">内置助手（免费 300 轮/天 · DeepSeek V4.1）</option>
          <option v-for="m in textModels" :key="m.id" :value="m.id">
            {{ m.name }} · {{ m.rateLabel }}
          </option>
        </select>
      </div>
    </div>

    <p v-if="storageError" role="alert" class="ai-status">{{ storageError }}</p>
    <!-- 模式 1：主写作台 -->
    <div v-if="subMode === 'write'" class="write-layout">
      <aside class="book-rail moli-card">
        <div class="rail-head">
          <strong>我的作品（{{ projects.length }}）</strong>
          <div class="rail-btns">
            <button type="button" class="mini-btn" @click="createNewProject('short')">+ 短篇</button>
            <button type="button" class="mini-btn accent" @click="createNewProject('long')">+ 长篇</button>
          </div>
        </div>

        <div v-if="!projects.length" class="rail-empty">
          暂无作品，点击上方「+ 短篇」或「+ 长篇」立即开书。
        </div>
        <div v-else class="proj-list">
          <div
            v-for="p in projects"
            :key="p.id"
            class="proj-item"
            :class="{ active: p.id === currentProject?.id }"
            @click="selectProject(p)"
          >
            <span class="kind-chip" :class="p.kind">{{ p.kind === 'short' ? '短' : '长' }}</span>
            <div class="proj-meta">
              <strong>{{ p.title }}</strong>
              <span>{{ p.genre }} · {{ p.chapters.length }} 章</span>
            </div>
            <button
              type="button"
              class="del-x"
              title="删除此作品"
              @click.stop="deleteProject(p)"
            >
              ×
            </button>
          </div>
        </div>

        <template v-if="currentProject">
          <div class="rail-divider">章节列表</div>
          <div class="chapter-list">
            <div
              v-for="ch in currentProject.chapters"
              :key="ch.id"
              class="ch-item"
              :class="{ active: ch.id === currentChapter?.id }"
              @click="activeChapterId = ch.id"
            >
              <span class="ch-name">{{ ch.title }}</span>
              <small>{{ ch.content.replace(/\s+/g, '').length }} 字</small>
              <button
                v-if="currentProject.chapters.length > 1"
                type="button"
                class="del-x"
                title="删除此章节"
                @click.stop="deleteChapter(ch)"
              >
                ×
              </button>
            </div>
            <button type="button" class="add-ch-btn" @click="addChapter">+ 新建章节</button>
          </div>

          <div class="export-box">
            <span>导出全书</span>
            <div class="exp-btns">
              <button type="button" class="mini-btn" @click="exportBook('txt')">TXT</button>
              <button type="button" class="mini-btn" @click="exportBook('doc')">Word</button>
              <button type="button" class="mini-btn" @click="exportBook('md')">MD</button>
            </div>
          </div>
        </template>
      </aside>

      <!-- 空工作区引导 -->
      <section v-if="!currentProject || !currentChapter" class="editor-stage empty-stage moli-card">
        <h3>当前书架还没有作品</h3>
        <p>先建作品，设置题材和人物。登录后可同步云存档，请留意上方保存状态。</p>
        <div class="empty-btns">
          <button class="moli-btn primary" type="button" @click="createNewProject('short')">+ 新建爆款中短篇</button>
          <button class="moli-btn soft" type="button" @click="createNewProject('long')">+ 新建签约中长篇</button>
          <button class="moli-btn" type="button" @click="subMode = 'topic'">去辅助选题立项 →</button>
        </div>
      </section>

      <!-- 中栏与右栏 -->
      <template v-else>
        <section class="editor-stage moli-card">
          <div class="editor-top">
            <div class="book-inputs">
              <input v-model="currentProject.title" class="book-title-in" placeholder="作品书名" />
              <input v-model="currentProject.genre" class="genre-in" placeholder="题材" />
            </div>
            <button class="moli-btn soft" type="button" :disabled="!audit.hasBody" @click="sendCurrentToScript">
              一键导入剧本台改短剧 →
            </button>
          </div>

          <input v-model="currentChapter.title" class="moli-input ch-title-in" placeholder="输入章节标题…" />

          <div class="audit-strip">
            <span class="audit-score">{{ audit.hasBody ? '本地统计 · 不代表审稿结果' : '尚无正文' }}</span>
            <span class="audit-pill">{{ audit.effectiveChars }} 字符 · {{ audit.paragraphCount }} 段</span>
            <span v-if="audit.longParagraphCount" class="audit-pill">超过 100 字的段落 {{ audit.longParagraphCount }}</span>
            <span v-if="audit.aiClicheHits.length" class="audit-pill">措辞可复读 {{ audit.aiClicheHits.slice(0, 3).join(' / ') }}</span>
          </div>

          <textarea
            v-model="currentChapter.content"
            class="manuscript-area"
            placeholder="输入正文，或在右侧生成候选稿。采纳后才会写入本章。"
          />
        </section>

        <aside class="director-rail moli-card">
          <div class="dir-sec">
            <h4>核心梗概与参考资料</h4>
            <textarea
              v-model="currentProject.premise"
              class="moli-input small-area"
              rows="3"
              placeholder="一句话反差卖点、核心冲突、或点击顶部「上传资料」自动导入参考笔记…"
            />
          </div>

          <div class="dir-sec">
            <h4>角色卡与已知事实</h4>
            <textarea
              v-model="currentProject.characters"
              class="moli-input small-area"
              rows="4"
              placeholder="谁看见了什么？彼此什么关系？写下会影响本章的旧事与约定…"
            />
          </div>

          <div class="dir-sec">
            <h4>本章写作或审稿要求（选填）</h4>
            <textarea
              v-model="instruction"
              class="moli-input small-area"
              rows="3"
              placeholder="写下这一章要推进的事件、不能提前揭晓的信息，或希望重点复查的问题…"
            />
          </div>

          <div class="action-stack">
            <button class="moli-btn primary" type="button" :disabled="aiBusy || !!candidate" @click="runWriteAction('draft')">
              <MoliIcons name="spark" :size="15" />
              {{ aiBusy ? 'AI 创作执行中…' : '起稿 / 续写候选' }}
            </button>
            <button class="moli-btn soft" type="button" :disabled="aiBusy || !!candidate || !audit.hasBody" @click="runWriteAction('polish')">
              精修候选 · 保留原稿
            </button>
            <button class="moli-btn" type="button" :disabled="aiBusy || !audit.hasBody" @click="runWriteAction('review')">
              审读当前正文与前文
            </button>
          </div>

          <p v-if="aiFeedback" role="status" class="ai-status">{{ aiFeedback }}</p>
          <p v-else-if="aiBusy" role="status" class="ai-status">切换前的请求仍在运行，返回内容不会写入当前章节。</p>
          <button v-if="undo" class="moli-btn" type="button" @click="undoAdoption">撤销本次采纳</button>
          <div v-if="candidate" class="review-box">
            <div class="rev-head">
              <strong>{{ candidate.action === 'draft' ? '新增段落' : '精修全文' }} · 未写入</strong>
              <button type="button" class="mini-btn" @click="candidate = null">舍弃</button>
            </div>
            <p v-if="candidate.revision !== revision" role="status" class="ai-status">原稿、设定或要求已变化，旧候选仅供参考，不能直接采纳。</p>
            <pre>{{ candidate.text }}</pre>
            <button class="moli-btn primary" type="button" :disabled="candidate.revision !== revision" @click="adoptCandidate">
              {{ candidate.action === 'draft' ? '采纳并追加至本章' : '采纳并替换本章' }}
            </button>
          </div>

          <div v-if="aiReviewOutput" class="review-box">
            <div class="rev-head">
              <strong>本章模型审读意见 · 待核对</strong>
              <button type="button" class="mini-btn" @click="aiReviewOutput = ''">清空</button>
            </div>
            <pre>{{ aiReviewOutput }}</pre>
          </div>
        </aside>
      </template>
    </div>

    <!-- 模式 2：辅助选题与拆书立项 -->
    <div v-else-if="subMode === 'topic'" class="topic-card moli-card">
      <div class="topic-head">
        <div>
          <span class="moli-pill accent">选题草案 · 可编辑</span>
          <h2>辅助选题 &amp; 爆款拆书立项台</h2>
          <p>输入你从情报网看到的爆款书、热点词或脑洞，一键生成 3 套不同方向的新书方案，并直接带入立项。</p>
        </div>
      </div>

      <div class="topic-form">
        <div class="tf-row">
          <input v-model="topicGenre" class="moli-input" placeholder="目标赛道（如：都市悬疑 / 银发年代 / 悬疑灵异）" />
          <button class="moli-btn primary" type="button" :disabled="topicBusy" @click="runTopicBrainstorm">
            <MoliIcons name="spark" :size="15" />
            {{ topicBusy ? '正在策划 3 套爆款方案…' : '生成 3 套立项方案' }}
          </button>
        </div>
        <textarea
          v-model="topicKeyword"
          class="moli-input"
          rows="4"
          placeholder="输入对标热榜书名、核心情绪痛点或你想写的设定…"
        />
      </div>

      <p v-if="topicStatus" role="status" class="ai-status">{{ topicStatus }}</p>
      <div v-if="topicResult" class="topic-out">
        <div class="rev-head">
          <strong>策划产出结果</strong>
          <div class="exp-btns">
            <button class="moli-btn soft" type="button" @click="createProjectFromTopic('short')">
              带入新建中短篇 →
            </button>
            <button class="moli-btn primary" type="button" @click="createProjectFromTopic('long')">
              带入新建中长篇 →
            </button>
          </div>
        </div>
        <div v-if="topicOptions.length > 1" class="exp-btns">
          <button v-for="(part, index) in topicOptions" :key="index" type="button" class="mini-btn"
            @click="topicResult = part; topicStatus = '已选择方案 ' + (index + 1)">只保留方案 {{ index + 1 }}</button>
        </div>
        <label>可编辑下方文本，只保留要立项的方案。
          <textarea v-model="topicResult" class="moli-input" rows="12" />
        </label>
      </div>
    </div>

    <!-- 模式 3：3:4 爆款封面工坊 -->
    <div v-else class="cover-layout">
      <div class="cover-left moli-card">
        <span class="moli-pill accent">直连月卡生图算力 · 3:4 网文封面黄金比例</span>
        <h2>3:4 爆款封面一键生成工坊</h2>
        <p class="sub">
          支持 <strong>GPT Image 2.6</strong> 与 <strong>Agnes Image 2.5 Flash</strong>，成图自动存入已配置的云存储。
        </p>

        <label class="field-lbl">
          <span>选择生图模型</span>
          <select v-model="coverModel" class="moli-input">
            <option v-for="im in imageModels" :key="im.id" :value="im.id">
              {{ im.name }} · {{ im.rateLabel }}
            </option>
          </select>
        </label>

        <label class="field-lbl">
          <span>封面画面描述</span>
          <textarea v-model="coverPrompt" class="moli-input" rows="6" placeholder="写下本书的主角、场景、关键物件、画风和书名留白位置…" />
        </label>

        <button class="moli-btn primary" type="button" :disabled="coverBusy || !coverPrompt.trim()" @click="generateCover">
          <MoliIcons name="spark" :size="16" />
          {{ coverBusy ? '正在绘制高清 3:4 封面…' : '立即绘制 3:4 爆款封面' }}
        </button>

        <p v-if="coverStatus" class="ai-status">{{ coverStatus }}</p>
      </div>

      <div class="cover-right moli-card">
        <div v-if="coverImage" class="cover-preview">
          <img :src="coverImage" alt="AI 生成的 3:4 封面" />
          <a class="moli-btn primary" :href="coverImage" :download="`${currentProject?.title || '墨鲤作品'}-封面.png`">
            <MoliIcons name="download" :size="15" />
            下载高清封面 PNG
          </a>
        </div>
        <div v-else class="cover-empty">
          <strong>3:4 封面实时预览框</strong>
          <p>点击左侧立即绘制，成品实时显示在这里并自动归档进你的云存储。</p>
        </div>

        <div v-if="cloudCovers.length" class="cloud-cover-grid">
          <div class="cc-head">
            <strong>雨云私有封面库（{{ cloudCovers.length }}）</strong>
            <button type="button" class="mini-btn" @click="refreshCloudCovers">刷新</button>
          </div>
          <div class="cc-list">
            <div v-for="c in cloudCovers" :key="c.id" class="cc-item">
              <img :src="c.signedUrl" :alt="c.id" @click="coverImage = c.signedUrl" />
              <button type="button" class="cc-del" title="删除封面" @click="handleDeleteCover(c.id)">×</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.writing-studio {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.subbar {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.sub-tabs {
  display: inline-flex;
  gap: 5px;
  padding: 4px;
  border-radius: 12px;
  background: var(--bg-subtle);
}

.sub-tabs button {
  border: 0;
  padding: 7px 14px;
  border-radius: 9px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}

.sub-tabs button.active {
  background: var(--bg-card-solid);
  color: var(--accent);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
}

.sub-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cloud-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 11.8px;
  font-weight: 700;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-picker {
  padding: 7px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-subtle);
  font-size: 12.5px;
  font-weight: 600;
  max-width: 280px;
}

.write-layout {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr) 300px;
  gap: 14px;
  align-items: stretch;
  min-height: calc(100vh - 175px);
}

.book-rail,
.editor-stage,
.director-rail {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.empty-stage {
  grid-column: span 2;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 48px 24px;
}

.empty-stage h3 {
  margin: 0;
  font-size: 18px;
}

.empty-stage p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13.5px;
}

.empty-btns {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 8px;
}

.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}

.rail-head strong { font-size: 13px; }
.rail-btns { flex-shrink: 0; }

.rail-empty {
  padding: 14px 10px;
  border-radius: 10px;
  background: var(--bg-subtle);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.rail-btns,
.exp-btns {
  display: flex;
  gap: 5px;
}

.mini-btn {
  white-space: nowrap;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  border-radius: 7px;
  padding: 4px 8px;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
}

.mini-btn.accent {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: transparent;
}

.proj-list,
.chapter-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.proj-item {
  border: 1px solid transparent;
  background: var(--bg-subtle);
  border-radius: 10px;
  padding: 9px 10px;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.proj-item.active {
  background: var(--bg-active);
  border-color: rgba(56, 189, 248, 0.45);
}

.kind-chip {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 800;
  flex-shrink: 0;
  background: var(--accent-soft);
  color: var(--accent);
}

.kind-chip.long {
  background: rgba(139, 92, 246, 0.16);
  color: #7c3aed;
}

.proj-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.proj-meta strong {
  font-size: 12.8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proj-meta span {
  font-size: 11px;
  color: var(--text-muted);
}

.del-x {
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font-size: 14px;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  cursor: pointer;
  flex-shrink: 0;
}

.del-x:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

.rail-divider {
  font-size: 11.5px;
  font-weight: 750;
  color: var(--text-muted);
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.ch-item {
  border: 1px solid transparent;
  background: var(--bg-subtle);
  border-radius: 9px;
  padding: 8px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12.2px;
  cursor: pointer;
}

.ch-item.active {
  background: var(--bg-active);
  border-color: rgba(56, 189, 248, 0.45);
  color: var(--accent);
  font-weight: 750;
}

.ch-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ch-item small {
  font-size: 11px;
  color: var(--text-muted);
}

.add-ch-btn {
  border: 1px dashed var(--border-strong);
  background: transparent;
  color: var(--accent);
  border-radius: 9px;
  padding: 7px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.export-box {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-muted);
}

.editor-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.book-inputs {
  flex: 1;
  display: flex;
  gap: 8px;
  min-width: 220px;
}

.book-title-in {
  flex: 1;
  border: 0;
  background: transparent;
  font-size: 17px;
  font-weight: 850;
  outline: none;
  color: var(--text-primary);
}

.genre-in {
  width: 110px;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 12px;
  color: var(--text-secondary);
}

.ch-title-in {
  font-weight: 750;
  font-size: 14.5px;
}

.audit-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}

.audit-score {
  font-size: 11.8px;
  font-weight: 800;
  padding: 3px 9px;
  border-radius: 6px;
}

.cloud-pill.saved {
  background: var(--ok-soft);
  color: var(--ok);
}

.cloud-pill.error {
  background: var(--warn-soft);
  color: var(--warn);
}

.audit-pill {
  font-size: 11.5px;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--bg-card);
  color: var(--text-secondary);
}

.manuscript-area {
  flex: 1;
  min-height: 440px;
  width: 100%;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--bg-card-solid);
  padding: 16px 18px;
  font-size: 14.8px;
  line-height: 1.9;
  resize: vertical;
  outline: none;
}

.manuscript-area:focus {
  border-color: var(--accent);
}

.dir-sec h4 {
  margin: 0 0 6px;
  font-size: 12.8px;
  font-weight: 800;
}

.small-area {
  font-size: 12.5px;
  line-height: 1.55;
  resize: vertical;
}

.action-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.action-stack .moli-btn {
  width: 100%;
  padding: 10px;
}

.ai-status {
  margin: 0;
  font-size: 12px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--accent-soft);
  color: var(--accent);
  line-height: 1.5;
}

.review-box,
.topic-out {
  padding: 12px;
  border-radius: 12px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rev-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}

.review-box pre,
.topic-out pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: var(--font-sans);
  font-size: 12.8px;
  line-height: 1.65;
  max-height: 360px;
  overflow-y: auto;
}

.topic-card {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.topic-head h2 {
  margin: 8px 0 5px;
  font-size: 20px;
}

.topic-head p {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.topic-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tf-row {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 10px;
}

.cover-layout {
  display: grid;
  grid-template-columns: 1.1fr 0.9fr;
  gap: 16px;
}

.cover-left,
.cover-right {
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.cover-left h2 {
  margin: 0;
  font-size: 19px;
}

.cover-left .sub {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.field-lbl {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 700;
}

.cover-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.cover-preview img {
  width: 100%;
  max-width: 300px;
  border-radius: 14px;
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.16);
}

.cover-empty {
  min-height: 280px;
  border-radius: 14px;
  border: 1px dashed var(--border-strong);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 24px;
  gap: 8px;
}

.cover-empty p {
  margin: 0;
  font-size: 12.8px;
  color: var(--text-muted);
}

.cloud-cover-grid {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cc-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12.5px;
}

.cc-list {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.cc-item {
  position: relative;
  border-radius: 9px;
  overflow: hidden;
  aspect-ratio: 3 / 4;
  border: 1px solid var(--border);
  cursor: pointer;
}

.cc-item img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cc-del {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 0;
  background: rgba(15, 23, 42, 0.72);
  color: #fff;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

@media (max-width: 1080px) {
  .write-layout {
    grid-template-columns: 200px 1fr;
  }
  .director-rail {
    grid-column: 1 / -1;
  }
  .cover-layout {
    grid-template-columns: 1fr;
  }
}
</style>
