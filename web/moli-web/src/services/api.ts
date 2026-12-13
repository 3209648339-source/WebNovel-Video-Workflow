// 墨鲤服务端统一 API 客户端（精确对齐 desktop/services\membership\server.cjs 真实接口契约）

import type { NoticeItem } from '../data/demoData';

const TOKEN_KEY = 'moli_web_token_v1';
const USER_KEY = 'moli_web_user_v1';

export interface PublicSettings {
  schemaVersion?: number;
  tutorialUrl?: string;
  purchaseContactImage?: string;
}

export interface MoliUser {
  id: string;
  username: string;
  email?: string;
  role?: string;
  plan: string;
  active: boolean;
  expiresAt?: string | null;
  permissions: {
    create: boolean;
    [k: string]: boolean;
  };
  creditModels?: {
    balancePoints?: number;
    sponsored?: boolean;
    ids?: string[];
    tier?: { sku: string; expires: number };
    [k: string]: unknown;
  };
}

export interface ShopStatusData {
  balancePoints?: number;
  points?: number;
  developerTest?: {
    ready?: boolean;
    lastCharge?: {
      model: string;
      quotedPoints: number;
      chargedPoints: number;
    } | null;
  };
  monthly?: {
    active?: boolean;
    sku?: string;
    expiresAt?: string;
    current?: {
      sku?: string;
      title?: string;
      expires?: number;
      remainingPaidPoints?: number;
    } | null;
    offers?: Record<
      string,
      {
        state?: string;
        yuan?: number;
        paidPoints?: number;
        deductibleYuan?: number;
        bonus?: number;
        bonusPoints?: number;
      }
    >;
  };
  last?: {
    id?: string;
    sku?: string;
    status?: string;
    state?: string;
    yuan?: number;
  } | null;
}

export interface ReleaseInfo {
  version: string;
  productVersion: string;
  size: number;
  url: string;
  notes?: string;
}

export interface AssistantQuotaData {
  available?: boolean;
  managed?: boolean;
  limit?: number;
  used?: number;
  remaining?: number;
  resetsAt?: string;
  model?: string;
  notice?: string;
}

export interface VoiceStatusData {
  provider?: string;
  configured?: boolean;
  available?: boolean;
  voiceId?: string;
  voiceName?: string;
  limits?: { maxTextCharacters?: number; maxAudioBytes?: number };
  quota?: {
    day?: string;
    limit?: number;
    used?: number;
    remaining?: number;
    dailyLimit?: number;
    usedCharacters?: number;
    remainingCharacters?: number;
    resetsAt?: string;
  };
  notice?: string;
}

export interface CloudRankingBoardWire {
  boardId: string;
  snapshot: {
    id?: string;
    kind?: 'novel' | 'media';
    sourceId?: string;
    sourceName?: string;
    platform?: string;
    sourceUrl?: string;
    sourcePageUrl?: string;
    status?: string;
    stale?: boolean;
    collectedAt?: string;
    fetchedAt?: string;
    sourceUpdatedAt?: string | null;
    asOf?: string;
    check?: { sourceRead?: boolean };
    coverage?: { unavailable?: string[] };
    warnings?: string[];
    items?: Array<Record<string, unknown>>;
    error?: { message?: string };
  };
}

export interface CloudRankingsResponse {
  kind: 'novel' | 'media';
  observedAt?: string;
  refreshing?: boolean;
  refreshedCount?: number;
  cooldownRemainingMs?: number;
  boards: CloudRankingBoardWire[];
}

export function getSavedToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function saveSession(token: string, user: MoliUser | null) {
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
    else localStorage.removeItem(USER_KEY);
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    throw new Error('无法保存账号信息，请检查浏览器存储空间。');
  }
}

export function isSessionChange(event: StorageEvent) {
  return event.key === null || event.key === TOKEN_KEY;
}

function checkSession(auth: string) {
  if (auth && auth !== getSavedToken()) throw new Error('账号已变更，已忽略原会话的响应。');
}

export function getSavedUser(): MoliUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as MoliUser) : null;
  } catch {
    return null;
  }
}

async function apiJson<T>(
  path: string,
  opts: { method?: string; body?: unknown; token?: string; timeoutMs?: number } = {}
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const auth = opts.token ?? getSavedToken();
  if (auth) headers.Authorization = `Bearer ${auth}`;

  const resp = await fetch(path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(opts.timeoutMs || 15000)
  });

  const data = await resp.json().catch(() => null);
  if (path !== '/reignix/api/logout') checkSession(auth);
  if (!resp.ok || !data) {
    const msg = data?.error?.message || data?.msg || `请求失败（HTTP ${resp.status}）`;
    const err = new Error(msg) as Error & { status?: number; code?: string };
    err.status = resp.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data as T;
}

// 1. 公开接口与健康探针
export async function fetchGatewayHealth(): Promise<{ ok: boolean; latencyMs: number }> {
  const t0 = performance.now();
  const res = await apiJson<{ ok?: boolean }>('/reignix/health', { token: '', timeoutMs: 8000 });
  return { ok: Boolean(res?.ok !== false), latencyMs: Math.round(performance.now() - t0) };
}

export async function fetchPublicNotices(limit = 50): Promise<NoticeItem[]> {
  const res = await apiJson<{ code: number; data?: { items?: NoticeItem[] } }>(
    `/reignix/platform-api/public/notices?limit=${limit}`,
    { token: '' }
  );
  if (res.code !== 0 || !Array.isArray(res.data?.items)) throw new Error('公告数据格式异常');
  return res.data.items;
}

export async function fetchPublicSettings(): Promise<PublicSettings> {
  const res = await apiJson<{ code: number; data?: PublicSettings }>(
    '/reignix/platform-api/public/settings',
    { token: '' }
  );
  return res.data || {};
}

export async function fetchLatestRelease(): Promise<ReleaseInfo | null> {
  const res = await apiJson<{ available?: boolean; payload?: ReleaseInfo }>('/reignix/updates/latest.json', {
    token: '',
    timeoutMs: 8000
  });
  if (res.available === false || !res.payload) return null;
  return res.payload;
}

// 2. 认证与账号
export async function loginAccount(account: string, password: string) {
  return apiJson<{ token: string; user: MoliUser }>('/reignix/api/login', {
    method: 'POST',
    body: { username: account.trim(), password },
    token: ''
  });
}

export async function sendEmailCode(email: string, purpose: 'register-email' | 'reset' = 'register-email') {
  return apiJson<{ ok?: boolean; expiresAt?: string }>('/reignix/api/auth/code', {
    method: 'POST',
    body: { email: email.trim(), purpose },
    token: ''
  });
}

export async function registerAccount(email: string, password: string, emailCode?: string) {
  const payload: Record<string, string> = { email: email.trim(), password };
  if (emailCode?.trim()) payload.emailCode = emailCode.trim();
  return apiJson<{ token: string; user: MoliUser }>('/reignix/api/register', {
    method: 'POST',
    body: payload,
    token: ''
  });
}

export async function fetchMe(token?: string) {
  return apiJson<{ user: MoliUser }>('/reignix/api/me', { token });
}

export async function logoutAccount() {
  const token = getSavedToken();
  saveSession('', null);
  if (!token) return;
  try {
    await apiJson('/reignix/api/logout', { method: 'POST', body: {}, token });
  } catch {
    // 本地会话已结束，不再覆盖随后登录的账号。
  }
}

// 3. 套餐收银与卡密核销
export async function fetchShopStatus() {
  return apiJson<ShopStatusData>('/reignix/api/shop/status');
}

export async function redeemRightsCode(code: string) {
  return apiJson<{ ok?: boolean; sku?: string; expiresAt?: string | null; user?: MoliUser }>('/reignix/api/shop/redeem', {
    method: 'POST',
    body: { code: code.trim() }
  });
}

// 4. 云端榜单情报网（严格传 novel / media，并支持单榜刷新、单书研报与免费市场状态）
export async function fetchCloudRankings(kind: 'novel' | 'media') {
  return apiJson<CloudRankingsResponse>(
    `/reignix/api/research/cloud-rankings?kind=${encodeURIComponent(kind)}`,
    { timeoutMs: 25000 }
  );
}

export async function fetchAllCloudRankings(): Promise<{
  novel: CloudRankingsResponse | null;
  media: CloudRankingsResponse | null;
  errors: string[];
}> {
  const [nRes, mRes] = await Promise.allSettled([
    fetchCloudRankings('novel'),
    fetchCloudRankings('media')
  ]);
  const errors: string[] = [];
  if (nRes.status === 'rejected') errors.push(`小说榜：${(nRes.reason as Error)?.message || '读取失败'}`);
  if (mRes.status === 'rejected') errors.push(`自媒体榜：${(mRes.reason as Error)?.message || '读取失败'}`);
  return {
    novel: nRes.status === 'fulfilled' ? nRes.value : null,
    media: mRes.status === 'fulfilled' ? mRes.value : null,
    errors
  };
}

export async function refreshCloudRanking(boardId?: string, kind?: 'novel' | 'media') {
  const body: Record<string, string> = {};
  if (boardId) body.boardId = boardId;
  if (kind) body.kind = kind;
  return apiJson<CloudRankingsResponse>('/reignix/api/research/cloud-rankings/refresh', {
    method: 'POST',
    body,
    timeoutMs: 90000
  });
}

export async function fetchBookDossier(params: {
  platform: string;
  bookId: string;
  url?: string;
  title?: string;
  view?: string;
  snapshotId?: string;
  asOf?: string;
}) {
  const qs = new URLSearchParams();
  qs.set('platform', params.platform);
  qs.set('bookId', params.bookId);
  if (params.url) qs.set('url', params.url);
  if (params.title) qs.set('title', params.title);
  if (params.view) qs.set('view', params.view);
  if (params.asOf) qs.set('asOf', params.asOf);
  if (params.snapshotId) qs.set('snapshotId', params.snapshotId);
  // 两个专用详情接口与桌面端共用书号和榜期。保留基本详情作为原文缺失时的来源。
  if (params.platform === 'fanqie' && params.view === 'dossier') {
    const id = encodeURIComponent(params.bookId);
    try {
      return await apiJson<Record<string, unknown>>('/reignix/api/research/fanqie-dossier?bookId=' + id, { timeoutMs: 45000 });
    } catch {
      return await apiJson<Record<string, unknown>>('/reignix/api/research/fanqie-book?bookId=' + id, { timeoutMs: 20000 });
    }
  }
  if (params.platform === 'qidian' && params.view === 'dossier' && params.asOf) {
    const query = new URLSearchParams({ bookId: params.bookId, board: 'monthly', asOf: params.asOf, view: 'opening' });
    const [base, opening] = await Promise.allSettled([
      apiJson<Record<string, unknown>>('/reignix/api/research/cloud-rankings/book?' + qs, { timeoutMs: 25000 }),
      apiJson<Record<string, unknown>>('/reignix/api/research/qidian-index?' + query, { timeoutMs: 40000 })
    ]);
    if (base.status === 'rejected') throw base.reason;
    const detail = base.value;
    if (opening.status === 'fulfilled' && String(opening.value.bookId) === params.bookId &&
        (!opening.value.asOf || opening.value.asOf === params.asOf)) {
      return { ...detail, chapters: opening.value.chapters };
    }
    return detail;
  }
  return apiJson<Record<string, unknown>>(`/reignix/api/research/cloud-rankings/book?${qs.toString()}`, {
    timeoutMs: 30000
  });
}

export async function fetchNovelCatchStatus() {
  return apiJson<{ configured?: boolean; available?: boolean; notice?: string }>(
    '/reignix/api/research/novelcatch/status',
    { timeoutMs: 10000 }
  );
}

export async function searchNovelCatchBooks(keyword: string) {
  const keywords = keyword
    .trim()
    .split(/[\s,，、]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5);
  return apiJson<{
    tool?: string;
    fetchedAt?: string;
    data?: {
      answer_header?: string;
      returned_count?: number;
      books?: Array<Record<string, unknown>>;
    };
  }>('/reignix/api/research/novelcatch', {
    method: 'POST',
    body: {
      operation: 'query',
      tool: 'search_books',
      arguments: {
        keywords,
        sort: 'read',
        include_abstract: true
      }
    },
    timeoutMs: 30000
  });
}

// 5. 小鱼云端助手 & 大肥鱼托管语音（真实接入 Breeze Blue 代理）
export async function fetchAssistantQuota() {
  return apiJson<AssistantQuotaData>('/reignix/api/assistant/quota');
}

export async function sendAssistantMessage(messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>) {
  const turnId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : '00000000-0000-4000-8000-' + String(Date.now()).padStart(12, '0').slice(-12);
  const raw = await apiJson<{
    completion?: { choices?: Array<{ finish_reason?: string; message?: { role?: string; content?: string } }> };
    message?: { role: string; content: string };
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
    finish_reason?: string;
    content?: string;
    quota?: AssistantQuotaData;
  }>('/reignix/api/assistant/complete', {
    method: 'POST',
    body: {
      turnId,
      step: 0,
      messages
    },
    timeoutMs: 60000
  });
  const text =
    raw.completion?.choices?.[0]?.message?.content ||
    raw.choices?.[0]?.message?.content ||
    raw.message?.content ||
    raw.content ||
    '';
  return {
    ...raw,
    finishReason: raw.completion?.choices?.[0]?.finish_reason ?? raw.choices?.[0]?.finish_reason ?? raw.finish_reason,
    content: text
  };
}

export async function fetchVoiceStatus() {
  return apiJson<VoiceStatusData>('/reignix/api/voice/status', { timeoutMs: 12000 });
}

function makeHex64(seed: string): string {
  // Deterministic 64-hex chatId without needing subtle crypto on http origins
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    h1 ^= seed.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= seed.charCodeAt(i) + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part = ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0'));
  return (part + part + part + part).slice(0, 64);
}

export async function synthesizeAssistantVoice(opts: {
  text: string;
  chatKey?: string;
  messageId?: string;
}) {
  const clipped = opts.text.replace(/\s+/g, ' ').trim().slice(0, 290);
  if (!clipped) throw new Error('朗读内容为空。');
  const reqId = makeReqId('voice');
  const chatId = makeHex64(opts.chatKey || 'moli-web-xiaoyu-session');
  const messageId = (opts.messageId || `msg-${Date.now()}`).replace(/[^A-Za-z0-9_.:-]/g, '-').slice(0, 120);
  return apiJson<{
    requestId: string;
    audioBase64: string;
    mimeType: string;
    voiceName?: string;
  }>('/reignix/api/voice/synthesize', {
    method: 'POST',
    body: {
      requestId: reqId,
      text: clipped,
      purpose: 'assistant-dialogue',
      messageRef: { chatId, messageId }
    },
    timeoutMs: 65000
  });
}

// 6. 服务端 33 款月卡积分模型统一执行接口（文字 / 图片 / 视频全线对齐 credit-models.cjs）
function makeReqId(prefix: string) {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
      : `${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export interface CreditTextRunResult {
  finishReason?: string;
  requestId: string;
  model: string;
  chargedPoints?: number;
  quotedPoints?: number;
  funding?: string;
  content: string;
}

export async function runCreditTextModel(opts: {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
}): Promise<CreditTextRunResult> {
  const input: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    max_tokens: opts.maxTokens ?? 4096
  };
  if (opts.model.startsWith('deepseek-v4.1-flash')) {
    input.thinking = { type: 'disabled' };
  } else if (opts.model.startsWith('kimi-k3.1-pro')) {
    input.thinking = { type: 'enabled' };
    input.reasoning_effort = 'low';
  }
  const res = await apiJson<{
    requestId: string;
    model: string;
    chargedPoints?: number;
    quotedPoints?: number;
    funding?: string;
    result?: { choices?: Array<{ finish_reason?: string; message?: { content?: string } }> };
  }>('/reignix/api/shop/models/run', {
    method: 'POST',
    body: {
      model: opts.model,
      requestId: makeReqId('moli-txt'),
      input
    },
    timeoutMs: 180000
  });
  const content = res.result?.choices?.[0]?.message?.content || '';
  return {
    finishReason: res.result?.choices?.[0]?.finish_reason,
    requestId: res.requestId,
    model: res.model,
    chargedPoints: res.chargedPoints,
    quotedPoints: res.quotedPoints,
    funding: res.funding,
    content
  };
}

export interface CreditImageRunResult {
  requestId: string;
  model: string;
  chargedPoints?: number;
  quotedPoints?: number;
  funding?: string;
  imageSrc: string;
}

export async function runCreditImageModel(opts: {
  model: string;
  prompt: string;
  size?: string;
  ratio?: string;
  images?: string[];
}): Promise<CreditImageRunResult> {
  const isGpt = opts.model.startsWith('gpt-image-');
  const input: Record<string, unknown> = {
    prompt: opts.prompt,
    size: opts.size || (isGpt ? '1024x1536' : '2K'),
    ...(!isGpt ? { ratio: opts.ratio || '3:4' } : {}),
    ...(opts.images?.length ? { images: opts.images.slice(0, 2) } : {})
  };
  const res = await apiJson<{
    requestId: string;
    model: string;
    chargedPoints?: number;
    quotedPoints?: number;
    funding?: string;
    result?: { data?: Array<{ b64_json?: string; url?: string }> };
  }>('/reignix/api/shop/models/run', {
    method: 'POST',
    body: {
      model: opts.model,
      requestId: makeReqId('moli-img'),
      input
    },
    timeoutMs: 180000
  });
  const item = res.result?.data?.[0];
  const imageSrc = item?.b64_json ? `data:image/png;base64,${item.b64_json}` : item?.url || '';
  if (!imageSrc) throw new Error('模型未返回有效图片，请重试。');
  return {
    requestId: res.requestId,
    model: res.model,
    chargedPoints: res.chargedPoints,
    quotedPoints: res.quotedPoints,
    funding: res.funding,
    imageSrc
  };
}

export interface CreditVideoRunResult {
  requestId: string;
  model: string;
  chargedPoints?: number;
  quotedPoints?: number;
  funding?: string;
  videoUrl: string;
}

export async function runCreditVideoModel(opts: {
  model: string;
  prompt: string;
  seconds: number;
  resolution: string;
  ratio: '9:16' | '16:9' | '1:1' | '4:3' | '3:4';
  images?: string[];
}): Promise<CreditVideoRunResult> {
  const input: Record<string, unknown> = {
    prompt: opts.prompt.trim(),
    seconds: Math.round(opts.seconds),
    resolution: opts.resolution,
    ratio: opts.ratio
  };
  if (opts.images?.length) {
    input.images = opts.images.slice(0, 2);
  }
  const res = await apiJson<{
    requestId: string;
    model: string;
    chargedPoints?: number;
    quotedPoints?: number;
    funding?: string;
    result?: { data?: Array<{ url?: string }> };
  }>('/reignix/api/shop/models/run', {
    method: 'POST',
    body: {
      model: opts.model,
      requestId: makeReqId('moli-vid'),
      input
    },
    timeoutMs: 240000
  });
  const videoUrl = res.result?.data?.[0]?.url || '';
  if (!videoUrl) throw new Error('视频模型未返回有效播放地址，请重试。');
  return {
    requestId: res.requestId,
    model: res.model,
    chargedPoints: res.chargedPoints,
    quotedPoints: res.quotedPoints,
    funding: res.funding,
    videoUrl
  };
}

// 7. 墨鲤网页端专属全量云作品、封面与资料存储（对接云存储）
export interface CloudStorageStatus {
  enabled: boolean;
  provider: string;
  region: string;
  bucket: string;
  publicAccess: boolean;
  userPrefix?: string;
  workspaceExists: boolean;
  workspaceBytes: number;
  coverCount: number;
  coverBytes?: number;
  coverQuota: number;
  materialCount?: number;
  materialBytes?: number;
  materialQuota?: number;
  totalBytes?: number;
}

export interface VideoPlanItem {
  id: string;
  mode: 'ai-short' | 'sinking' | 'interactive';
  title: string;
  scriptInput: string;
  planOutput: string;
  videoUrl?: string;
  keyframeUrl?: string;
  updatedAt: string;
}

export interface EditPlanItem {
  id: string;
  mode: 'normal' | 'interactive';
  title: string;
  brief: string;
  planOutput: string;
  updatedAt: string;
}

export interface CloudWorkspacePayload {
  schemaVersion?: number;
  savedAt?: string;
  novelProjects: unknown[];
  scriptTitle: string;
  scriptStyle: 'sinking-ai' | 'boutique' | 'interactive';
  scriptEpisodes: unknown[];
  videoPlans?: VideoPlanItem[];
  editPlans?: EditPlanItem[];
  settings?: {
    customRules?: string;
    agentRoles?: Record<string, string>;
    checkedDays?: string[];
  };
}

export interface CloudCoverItem {
  id: string;
  size: number;
  lastModified: string;
  signedUrl: string;
  expiresAt: string;
}

export interface CloudMaterialItem {
  id: string;
  key: string;
  name: string;
  ext: string;
  mimeType: string;
  category: string;
  size: number;
  lastModified: string;
  signedUrl: string;
  expiresAt: string;
}

async function webStorageJson<T>(
  path: string,
  opts: { method?: string; body?: unknown } = {}
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const auth = getSavedToken();
  if (auth) headers.Authorization = `Bearer ${auth}`;

  const resp = await fetch(`/reignix/api/web-storage${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(20000)
  });
  const data = await resp.json().catch(() => null);
  checkSession(auth);
  if (!resp.ok || !data) {
    throw Object.assign(new Error(data?.error?.message || `云存储请求失败（HTTP ${resp.status}）`), {
      status: resp.status, code: data?.error?.code
    });
  }
  return data as T;
}

export function fetchCloudStorageStatus() {
  return webStorageJson<CloudStorageStatus>('/status');
}

export function loadCloudWorkspace() {
  return webStorageJson<{ exists: boolean; bucket: string; etag?: string; bytes?: number; workspace: CloudWorkspacePayload | null }>(
    '/workspace'
  );
}

export function saveCloudWorkspace(payload: CloudWorkspacePayload, baseEtag: string | null) {
  return webStorageJson<{
    ok: boolean;
    etag: string;
    bucket: string;
    bytes: number;
    savedAt: string;
    novelCount: number;
    episodeCount: number;
  }>('/workspace', { method: 'PUT', body: { ...payload, baseEtag } });
}

export function listCloudCovers() {
  return webStorageJson<{ bucket: string; items: CloudCoverItem[] }>('/covers');
}

export function saveCloudCover(dataUrl: string, title: string) {
  return webStorageJson<{ ok: boolean; id: string; bucket: string; bytes: number; signedUrl: string }>(
    '/covers',
    { method: 'POST', body: { dataUrl, title } }
  );
}

export function deleteCloudCover(coverId: string) {
  return webStorageJson<{ ok: boolean; deleted: boolean }>(`/covers/${encodeURIComponent(coverId)}`, {
    method: 'DELETE'
  });
}

export function listCloudMaterials() {
  return webStorageJson<{ bucket: string; prefix: string; items: CloudMaterialItem[] }>('/materials');
}

export async function uploadCloudMaterial(
  file: File,
  category: 'novel-ref' | 'character' | 'script-ref' | 'media' | 'general' = 'general'
) {
  const auth = getSavedToken();
  if (!auth) throw new Error('请先登录墨鲤账号后再上传云端资料。');
  const resp = await fetch('/reignix/api/web-storage/materials', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${auth}`,
      'Content-Type': file.type || 'application/octet-stream',
      'X-Moli-Filename': encodeURIComponent(file.name),
      'X-Moli-Category': category
    },
    body: file,
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(60000)
  });
  const data = await resp.json().catch(() => null);
  checkSession(auth);
  if (!resp.ok || !data) {
    throw new Error(data?.error?.message || `上传资料失败（HTTP ${resp.status}）`);
  }
  return data as {
    ok: boolean;
    id: string;
    key: string;
    bucket: string;
    name: string;
    ext: string;
    mimeType: string;
    category: string;
    bytes: number;
    uploadedAt: string;
    signedUrl: string;
    expiresAt: string;
  };
}

export function deleteCloudMaterial(materialId: string) {
  return webStorageJson<{ ok: boolean; deleted: boolean }>(`/materials/${encodeURIComponent(materialId)}`, {
    method: 'DELETE'
  });
}
