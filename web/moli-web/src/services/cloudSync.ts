import { ref } from 'vue';
import {
  getSavedToken, getSavedUser, loadCloudWorkspace, saveCloudWorkspace,
  type CloudWorkspacePayload, type EditPlanItem, type VideoPlanItem
} from './api';

// 旧版共享键没有账号归属，留在原处。不能在任意一次登录时认领或上云。
const fields = {
  novels: 'novels', scriptTitle: 'script_title', scriptStyle: 'script_style', scripts: 'scripts',
  videoPlans: 'video_plans', editPlans: 'edit_plans', customRules: 'custom_rules',
  agentRoles: 'agent_roles', checkedDays: 'checked_days', xiaoyuChat: 'xiaoyu_chat', pending: 'pending'
};

function scopedKeys(id: string) {
  const prefix = id ? `moli_web_v3:user:${encodeURIComponent(id)}:` : 'moli_web_v3:guest:';
  return Object.fromEntries(Object.entries(fields).map(([k, key]) => [k, prefix + key])) as typeof fields;
}

export let LS_KEYS = scopedKeys('');
export const DEFAULT_AGENT_ROLES: Record<string, string> = {
  assistant: 'builtin-free',
  writer: 'deepseek-v4.1-flash-1017-3',
  research: 'deepseek-v4.1-flash-1017-3',
  videoPlan: 'deepseek-v4.1-flash-1017-3',
  editing: 'deepseek-v4.1-flash-1017-3'
};

export const cloudSyncTick = ref(0);
// 组件只在成功拉取或导入后重载正文。普通保存和设置刷新不触发回填。
export const cloudHydrationTick = ref(0);
export const cloudSyncState = ref<'idle' | 'hydrating' | 'saving' | 'synced' | 'error'>('idle');
export const cloudSyncMessage = ref('等待账号验证');
export const cloudLastSavedAt = ref('');

type Session = {
  id: string;
  token: string;
  etag: string | null;
  pull: number;
  change: number;
  timer?: number;
  saves: Promise<unknown>;
  queued: number;
};
let active: Session | null = null;

function state(value: typeof cloudSyncState.value, message: string) {
  cloudSyncState.value = value;
  cloudSyncMessage.value = message;
}

function current(s: Session | null): s is Session {
  return !!s && s === active && s.token === getSavedToken() && s.id === getSavedUser()?.id;
}

// 只在登录成功或 /me 验证身份后绑定。切换时旧请求和旧计时器全部失去写入资格。
export function bindWorkspace(id: string | null) {
  if (active?.timer !== undefined) window.clearTimeout(active.timer);
  const token = getSavedToken();
  if (!id || !token || getSavedUser()?.id !== id) id = null;
  LS_KEYS = scopedKeys(id || '');
  active = id ? { id, token, etag: null, pull: 0, change: 0, saves: Promise.resolve(), queued: 0 } : null;
  cloudLastSavedAt.value = '';
  state('idle', id ? '正在核对云存档…' : '等待账号验证');
  cloudSyncTick.value++;
  if (active) {
    try {
      const pending = localStorage.getItem(LS_KEYS.pending);
      if (pending) {
        active.etag = JSON.parse(pending).etag ?? null;
        state('error', '本机有尚未同步的修改，已保留。请先保存或导出备份。');
      }
    } catch {
      state('error', '无法读取待同步记录，请先导出本地备份。');
    }
  }
}

export function hasPendingEdits() {
  return !!active && (!!active.queued || active.timer !== undefined || localStorage.getItem(LS_KEYS.pending) !== null);
}

function readJson<T>(key: string, fallback: T): T {
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  try {
    const obj = JSON.parse(raw);
    if (Array.isArray(fallback) ? Array.isArray(obj) : obj && typeof obj === 'object' && !Array.isArray(obj)) {
      return obj as T;
    }
  } catch { /* 不用空数组覆盖损坏的本地作品 */ }
  throw new Error('浏览器中的创作数据不完整，已暂停同步，请先保留本地数据。');
}

export function getAgentModelForRole(
  role: 'assistant' | 'writer' | 'research' | 'videoPlan' | 'editing', fallback?: string
): string {
  try {
    return readJson<Record<string, string>>(LS_KEYS.agentRoles, {})[role] || fallback || DEFAULT_AGENT_ROLES[role];
  } catch {
    return fallback || DEFAULT_AGENT_ROLES[role];
  }
}

export function getUserCustomRules(): string {
  return (localStorage.getItem(LS_KEYS.customRules) || '').trim();
}

// 损坏时按白名单原样导出本账号作品，排除会话、鉴权、待同步状态与其他账号。
// 文件只供找回原文，不能当成合法工作区一键写回。
function readLocalArchiveFields() {
  const names = ['novels', 'scriptTitle', 'scriptStyle', 'scripts', 'videoPlans',
    'editPlans', 'customRules', 'agentRoles', 'checkedDays'] as const;
  return Object.fromEntries(names.map(name => [name, localStorage.getItem(LS_KEYS[name])]));
}

export function localBackup() {
  if (active && !current(active)) throw new Error('账号已变更，请刷新后再导出。');
  try {
    return { kind: 'workspace' as const, data: collectLocalWorkspaceSnapshot() };
  } catch (error) {
    return { kind: 'recovery' as const, data: { recoveryFields: readLocalArchiveFields() },
      message: (error as Error).message };
  }
}

export function collectLocalWorkspaceSnapshot(): CloudWorkspacePayload {
  const style = localStorage.getItem(LS_KEYS.scriptStyle);
  if (style !== null && style !== 'sinking-ai' && style !== 'boutique' && style !== 'interactive') {
    throw new Error('本机剧本类型无法识别，未上传存档。');
  }
  const snapshot: CloudWorkspacePayload = {
    schemaVersion: 3,
    novelProjects: readJson<unknown[]>(LS_KEYS.novels, []),
    scriptTitle: localStorage.getItem(LS_KEYS.scriptTitle) ?? '未命名分集剧本',
    scriptStyle: style ?? 'sinking-ai',
    scriptEpisodes: readJson<unknown[]>(LS_KEYS.scripts, []),
    videoPlans: readJson<VideoPlanItem[]>(LS_KEYS.videoPlans, []),
    editPlans: readJson<EditPlanItem[]>(LS_KEYS.editPlans, []),
    settings: {
      customRules: localStorage.getItem(LS_KEYS.customRules) || '',
      agentRoles: readJson<Record<string, string>>(LS_KEYS.agentRoles, DEFAULT_AGENT_ROLES),
      checkedDays: readJson<string[]>(LS_KEYS.checkedDays, [])
    }
  };
  validateWorkspace(snapshot);
  return snapshot;
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function checkId(item: unknown, ids: Set<string>, location: string): asserts item is Record<string, unknown> {
  if (!record(item) || typeof item.id !== 'string' || !item.id.trim()) {
    throw new Error(`${location}的编号无效，未写入存档。`);
  }
  if (ids.has(item.id)) throw new Error(`${location}的编号重复，未写入存档。`);
  ids.add(item.id);
}

// 每本书的章节独立编号。空标题和空正文可以是未起稿的章节或分集，不能删掉或重排。
function checkTextEntries(entries: unknown[], label: string) {
  const ids = new Set<string>();
  for (const [i, entry] of entries.entries()) {
    const location = `${label}第${i + 1}项`;
    checkId(entry, ids, location);
    if (typeof entry.title !== 'string' || typeof entry.content !== 'string') {
      throw new Error(`${location}的标题或正文格式错误，未写入存档。`);
    }
  }
}

// 本地上传、手动导入和云端拉取共用同一检查，所有作品通过后才开始写入。
function validateWorkspace(ws: CloudWorkspacePayload) {
  if (!ws || ![undefined, 1, 2, 3].includes(ws.schemaVersion) ||
      !Array.isArray(ws.novelProjects) || !Array.isArray(ws.scriptEpisodes) ||
      (ws.scriptTitle !== undefined && typeof ws.scriptTitle !== 'string') ||
      (ws.scriptStyle !== undefined && !['sinking-ai', 'boutique', 'interactive'].includes(ws.scriptStyle)) ||
      (ws.videoPlans !== undefined && !Array.isArray(ws.videoPlans)) ||
      (ws.editPlans !== undefined && !Array.isArray(ws.editPlans)) ||
      (ws.settings !== undefined && !record(ws.settings)) ||
      (ws.settings?.customRules !== undefined && typeof ws.settings.customRules !== 'string') ||
      (ws.settings?.agentRoles !== undefined && !record(ws.settings.agentRoles)) ||
      (ws.settings?.checkedDays !== undefined && !Array.isArray(ws.settings.checkedDays))) {
    throw new Error('存档格式或版本不受支持，未写入存档。');
  }
  const ids = new Set<string>();
  for (const [i, project] of ws.novelProjects.entries()) {
    const label = `第${i + 1}部小说`;
    checkId(project, ids, label);
    // 旧版可缺少梗概、角色卡等辅助字段，不补写默认值。
    if ((project.kind !== 'short' && project.kind !== 'long') || !Array.isArray(project.chapters) ||
        ['title', 'genre', 'premise', 'characters'].some((k) => project[k] !== undefined && typeof project[k] !== 'string')) {
      throw new Error(`${label}的作品信息或章节目录格式错误，未写入存档。`);
    }
    checkTextEntries(project.chapters, `${label}的章节`);
  }
  checkTextEntries(ws.scriptEpisodes, '剧本分集');
}

export function applyWorkspaceToLocal(ws: CloudWorkspacePayload) {
  if (!current(active)) throw new Error('账号已变更，未写入工作区。');
  validateWorkspace(ws);
  const updates = new Map<string, string>([
    [LS_KEYS.novels, JSON.stringify(ws.novelProjects)],
    [LS_KEYS.scripts, JSON.stringify(ws.scriptEpisodes)]
  ]);
  // 旧版本未包含的字段保留本机同账号值。
  if (ws.scriptTitle !== undefined) updates.set(LS_KEYS.scriptTitle, ws.scriptTitle);
  if (ws.scriptStyle !== undefined) updates.set(LS_KEYS.scriptStyle, ws.scriptStyle);
  if (ws.videoPlans) updates.set(LS_KEYS.videoPlans, JSON.stringify(ws.videoPlans));
  if (ws.editPlans) updates.set(LS_KEYS.editPlans, JSON.stringify(ws.editPlans));
  if (ws.settings?.customRules !== undefined) updates.set(LS_KEYS.customRules, ws.settings.customRules);
  if (ws.settings?.agentRoles) updates.set(LS_KEYS.agentRoles, JSON.stringify({ ...DEFAULT_AGENT_ROLES, ...ws.settings.agentRoles }));
  if (ws.settings?.checkedDays) updates.set(LS_KEYS.checkedDays, JSON.stringify(ws.settings.checkedDays));
  const before = new Map<string, string | null>();
  try {
    for (const [key, val] of updates) {
      const old = localStorage.getItem(key);
      if (val === old) continue;
      localStorage.setItem(key, val);
      before.set(key, old);
    }
  } catch {
    for (const [key, old] of [...before].reverse()) {
      if (old === null) localStorage.removeItem(key);
      else localStorage.setItem(key, old);
    }
    throw new Error('浏览器存储空间不足，已撤回本次导入。请先导出备份。');
  }
  cloudSyncTick.value++;
  cloudHydrationTick.value++;
}

export async function hydrateWorkspaceFromCloud(replacePending = false): Promise<boolean> {
  const s = active;
  if (!current(s)) return false;
  const pull = ++s.pull;
  const revision = s.change;
  try {
    if (s.queued || s.timer !== undefined) return false;
    if (hasPendingEdits() && !replacePending) {
      state('error', '已保留未同步的修改。请先保存，或导出备份后从设置中重新拉取。');
      return false;
    }
    // 仅允许设置页明确确认后的恢复覆盖损坏档。拉取期间仍逐字段比较原始字符串。
    if (!replacePending) collectLocalWorkspaceSnapshot();
    const local = JSON.stringify(readLocalArchiveFields());
    state('hydrating', '正在核对云端作品与设置…');
    const res = await loadCloudWorkspace();
    if (!current(s) || pull !== s.pull || revision !== s.change) return false;
    if (local !== JSON.stringify(readLocalArchiveFields()) || (!replacePending && hasPendingEdits())) {
      state('error', '拉取期间本机内容有变化，已保留本地修改。');
      return false;
    }
    if (res.exists === false && res.workspace === null) {
      s.etag = null;
      cloudLastSavedAt.value = '';
      state('idle', '此账号尚无云存档，首次保存将建立存档。');
      return false;
    }
    if (res.exists !== true || !res.workspace || !res.etag) throw new Error('云端未返回完整存档及版本，请稍后重试。');
    applyWorkspaceToLocal(res.workspace);
    s.etag = res.etag;
    localStorage.removeItem(LS_KEYS.pending);
    cloudLastSavedAt.value = res.workspace.savedAt || '';
    state('synced', `已加载云存档（${formatBytes(res.bytes)}）`);
    return true;
  } catch (err) {
    if (current(s) && pull === s.pull && revision === s.change) state('error', `云端拉取失败：${(err as Error).message}`);
    return false;
  }
}

function rememberPending(s: Session) {
  localStorage.setItem(LS_KEYS.pending, JSON.stringify({ etag: s.etag }));
}

export async function pushWorkspaceToCloudNow(tag = '全站云存档') {
  const s = active;
  if (!current(s)) return null;
  if (s.timer !== undefined) window.clearTimeout(s.timer);
  s.timer = undefined;
  const revision = ++s.change;
  s.queued++;
  state('saving', `正在同步${tag}…`);
  const save = s.saves.then(async () => {
    if (!current(s) || revision !== s.change) return null;
    rememberPending(s);
    const snapshot = collectLocalWorkspaceSnapshot();
    const res = await saveCloudWorkspace(snapshot, s.etag);
    if (!current(s)) return null;
    if (!res.ok || !res.etag || !res.savedAt) throw new Error('云端未确认保存版本，请先保留本地备份。');
    s.etag = res.etag;
    if (revision !== s.change || JSON.stringify(snapshot) !== JSON.stringify(collectLocalWorkspaceSnapshot())) {
      rememberPending(s);
      state('saving', '有更新的本地修改等待同步。');
      return null;
    }
    localStorage.removeItem(LS_KEYS.pending);
    cloudLastSavedAt.value = res.savedAt;
    state('synced', `已同步至雨云（${formatBytes(res.bytes)}）`);
    cloudSyncTick.value++;
    return res;
  }).catch((err) => {
    if (current(s) && revision === s.change) state('error', `同步失败：${(err as Error).message}`);
    return null;
  }).finally(() => { s.queued--; });
  s.saves = save;
  return save;
}

export function scheduleCloudSync(tag = '作品数据', delayMs = 1800) {
  const s = active;
  if (!current(s)) return;
  s.change++;
  if (s.timer !== undefined) window.clearTimeout(s.timer);
  try {
    rememberPending(s);
    state('saving', `待同步${tag}…`);
    s.timer = window.setTimeout(() => {
      s.timer = undefined;
      if (current(s)) void pushWorkspaceToCloudNow(tag);
    }, delayMs);
  } catch {
    s.timer = undefined;
    state('error', '浏览器未能保存同步进度，请先导出本地作品。');
  }
}

export function formatBytes(bytes = 0): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
