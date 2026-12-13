'use strict';
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const uid = () => crypto.randomUUID(),
  clone = (v) => structuredClone(v);
const routes = [
  ['manual', '?', '使用手册'],
  ['membership', '♙', '我的账号'],
  ['novel-rankings', '▥', '小说榜单'],
  ['hot-rankings', '↗', '热点榜'],
  ['assets', '▦', '资产库'],
  ['dissections', '▤', '拆书库'],
  ['novel-start', '▥', '辅助选题'],
  ['long-start', '▥', '中长篇创作'],
  ['short-start', '▤', '中/短篇创作'],
  ['script-start', '▱', '小说剧本'],
  ['interactive-story', '◇', '互动剧故事'],
  ['interactive-script', '◇', '互动剧剧本'],
  ['interactive-production', '◇', '互动剧创作'],
  ['interactive-edit', '◇', '互动剧剪辑'],
  ['comic-start', '▦', '下沉剧创作'],
  ['video-start', '▷', 'AI短片创作'],
  ['video-edit-start', '▦', '正常剪辑'],
  ['video-workspace', '▷', '分镜视频'],
  ['video-canvas', '◇', '视频画布'],
  ['video-edit', '▦', '视频剪辑'],
  ['video-external', '▦', '剪辑工作台'],
  ['video-plan', '◫', '剪辑方案'],
  ['video-batch', '◈', '批量处理'],
  ['video-jianying', '▤', '剪映成稿'],
  ['overview', '◇', '项目总览'],
  ['long-workbench', '◧', '长篇工作台'],
  ['integrations', '✧', 'Agent 设置'],
  ['home', '◈', '创作首页', '创作空间'],
  ['projects', '▤', '我的作品'],
  ['foundation', '◇', '账号与项目定位', '内容创作'],
  ['dissection', '◫', '对标拆解'],
  ['topic', '✦', '主题设计'],
  ['outline', '≋', '故事大纲'],
  ['novel', '▥', '小说创作'],
  ['article', '▧', '公众号图文'],
  ['script', '▱', '精品剧本'],
  ['shots', '▦', '文字分镜', '剧本与分镜'],
  ['characters', '♙', '角色与音色'],
  ['agent', '✧', 'Agent 与编辑讨论', '协作与交付'],
  ['review', '✓', '质检与发布'],
  ['exports', '↗', '任务与导出'],
  ['settings', '⚙', '软件设置']
];
const typeNames = {
  novel: '小说',
  article: '自媒体文章',
  script: '剧本',
  video: '旧作镜头资料',
  bundle: '综合作品'
};
async function flushCanvas() {
  const view = canvasView;
  if (!view) return;
  await view.flush();
  if (view.getState().dirty)
    throw new Error('画布尚未保存成功，已保留当前编辑。请先处理上方保存错误。');
}
const statusNames = {
  waiting: '等待 Agent 领取',
  running: '处理中',
  completed: '候选待审',
  adopted: '已采用',
  cancelled: '已取消',
  interrupted: '已中断',
  failed: '失败',
  queued: '排队中',
  complete: '完成',
  stale: '需复核',
  pending: '待完成'
};
const template = {
  foundation:
    '【赛道与制作方式】\n\n【目标受众与真实问题】\n\n【市场与变现证据】\n\n【长期立场】\n\n【人设与人物小传】\n\n【承诺、边界与不做什么】\n',
  research:
    '【检索范围与时间窗口】\n\n【来源链接与发布时间】\n\n【平台原始热度指标】\n\n【内容摘要与公众关注点】\n\n【已核验事实 / 待确认信息】\n',
  dissection:
    '【对标来源】\n\n一、结构：开场、推进、转折、结尾\n\n二、立场：为谁说话、反对什么、证据是什么\n\n三、剧情：欲望、行动、阻力、代价、因果\n\n四、排版：信息层级、镜头、文字、声音\n\n【可迁移方法与原创改造】\n',
  topic:
    '【主题议题】\n\n【目标受众的问题】\n\n【冲突双方与最强反方】\n\n【我们的立场及依据】\n\n【故事切口与观众收益】\n\n【编辑讨论与待确认项】\n',
  outline: '【人物欲望与代价】\n\n【开端】\n\n【发展与阻力】\n\n【转折】\n\n【行动与结局回收】\n',
  script:
    '场景 01｜地点 / 时间\n人物：\n动作：\n对白：\n情绪与叙事目的：\n\n场景 02｜地点 / 时间\n',
  review:
    '【当前版本与检查范围】\n\n【事实与因果】\n\n【文字、人物与立场】\n\n【镜头、素材与声音】\n\n【发现的问题 / 修复证据 / 复验结果】\n\n【未解决项与发布结论】\n',
  publish:
    '【标题】\n\n【封面文案】\n\n【简介与配文】\n\n【平台与发布时间计划】\n\n【作者确认与实际发布记录】\n'
};
let interactiveView = null,
  interactiveOwner = null,
  intelligenceView = null,
  screenplayView = null,
  maintenanceView = null,
  runtimeSelfcheckView = null,
  petSettingsView = null,
  agentAccessSettingsView = null,
  longWorkbenchView = null,
  longWorkbenchOwner = null,
  assetsView = null,
  dissectionsView = null,
  videoWorkbenchView = null,
  videoWorkbenchOwner = null,
  navigationEpoch = 0,
  assistantSettingsReturn = null;
let boot,
  state,
  project,
  route = 'home',
  docKey = 'foundation',
  dirty = false,
  draftTimer,
  saveChain = Promise.resolve(),
  canvasView = null,
  writingView = null,
  toastTimer,
  pollBusy = false,
  uiBusy = false,
  viewSaveTicket = null,
  pendingWritingDraft = null,
  selectedWritingRun = null,
  writingResultsRequest = 0;
function hasUnsavedState(forDesktopClose = false) {
  return (
    dirty ||
    canvasView?.getState().dirty ||
    canvasView?.getState().saving ||
    interactiveView?.hasUnsaved?.() ||
    screenplayView?.hasUnsaved(forDesktopClose) ||
    longWorkbenchView?.hasUnsaved?.(forDesktopClose) ||
    videoWorkbenchView?.hasUnsaved?.() ||
    (forDesktopClose && window.SJNovelTopic?.hasUnsavedDraft?.($('#main')))
  );
}
async function flushPending({ allowDraftLeave = false, forDesktopClose = false } = {}) {
  await flushDraft();
  await flushCanvas();
  await interactiveView?.flush?.();
  await screenplayView?.flush({ forDesktopClose });
  if (forDesktopClose) await longWorkbenchView?.preserveDraft?.();
  if (longWorkbenchView?.hasUnsaved?.(forDesktopClose))
    throw new Error(
      forDesktopClose ? '剧情排布草稿未能保存，请检查后重试。' : '请先保存或取消剧情排布编辑。'
    );
  const workbench = videoWorkbenchView;
  try {
    await workbench?.flush?.();
  } catch (cause) {
    if (
      (!allowDraftLeave && !forDesktopClose) ||
      workbench !== videoWorkbenchView ||
      !(await workbench?.preserveDraft?.()) ||
      (!forDesktopClose &&
        !window.confirm(
          `${cause.message || '时间线暂时未能保存。'}\n\n你的调整已保留为本机恢复草稿，下次打开这部作品会恢复。现在离开当前工作台吗？`
        ))
    )
      throw cause;
    if (!workbench.suspendDraft?.()) throw cause;
  }
  if (workbench?.hasUnsaved?.()) throw new Error('当前剪辑仍在处理中，请完成后再切换页面。');
  await beginWriting.persistence?.flush();
}
async function withUiLock(work) {
  if (beginWriting.view?.pending) {
    notice('正在建立作品，请等待本次提交完成后再切换页面。');
    return false;
  }
  if (uiBusy) return;
  uiBusy = true;
  const restoreSidebarFocus =
    typeof preserveSidebarFocus === 'function' ? preserveSidebarFocus() : null;
  const regions = ['#main', '#nav', '.projectbar', '.topbar', '#modal-form']
    .map((s) => $(s))
    .filter(Boolean);
  const previous = regions.map((e) => e.inert);
  regions.forEach((e) => {
    e.inert = true;
  });
  try {
    return await work();
  } finally {
    regions.forEach((e, i) => {
      e.inert = previous[i];
    });
    uiBusy = false;
    restoreSidebarFocus?.();
  }
}
function isKnownRoute(key) {
  if (key === 'video-tool-draft') return true;
  if (key === 'canvas' || key === 'research' || key === 'membership-admin') return false;
  return routes.some((r) => r[0] === key) || state?.catalog?.documents?.some((d) => d.key === key);
}
// Versions before 0.0.2 could remember pages that no longer have a desktop entry.
function restoredDesktopRoute(key) {
  switch (key) {
    case 'membership-admin':
      return 'membership';
    case 'research':
      return 'home';
    case 'intelligence':
      return 'novel-rankings';
    case 'media-keywords':
    case 'media-monitor':
    case 'media-image-search':
      return 'hot-rankings';
    case 'overview':
      if (project?.interactiveDrama) return 'interactive-story';
      return externalVideoWorkRoute(project) || key;
    case 'video-tool-draft':
      return 'video-edit-start';
    case 'canvas':
      return project ? 'overview' : 'home';
    default:
      return isKnownRoute(key) ? key : 'home';
  }
}
async function persistView() {
  if (route === 'video-tool-draft') return;
  const view = { projectId: project?.id || null, route };
  const videoTool = videoToolPreference(project);
  const accountId = () => window.SJAccess?.accountId?.() || null;
  const ticket = (viewSaveTicket = { accountId: accountId() });
  const isCurrent = () =>
    viewSaveTicket === ticket &&
    ticket.accountId === accountId() &&
    view.projectId === (project?.id || null) &&
    view.route === route;
  try {
    const savedView = await api(
      'view.save',
      { ...view, accountId: ticket.accountId, ...(videoTool ? { videoTool } : {}) },
      isCurrent
    );
    if (isCurrent()) {
      state.view = savedView?.route ? savedView : { ...state.view, ...view };
      const key = JSON.stringify([ticket.accountId, view.projectId]);
      if (savedView?.videoTools?.[view.projectId] && pendingVideoTools.get(key) === videoTool)
        pendingVideoTools.delete(key);
    }
  } catch (e) {
    if (isCurrent()) notice('当前内容已保留，但工作区位置未能记住：' + e.message);
  } finally {
    if (viewSaveTicket === ticket) viewSaveTicket = null;
  }
}
async function api(command, args = {}, isCurrent = null) {
  window.SJAccess?.assertCommand(command, args);
  const resolved = command === 'timeline.save' ? 'project.timeline.save' : command;
  let r;
  if (window.studio) r = await window.studio.command(resolved, args);
  else {
    const res = await fetch(boot.baseUrl + '/api/command', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + boot.token,
        'Idempotency-Key': uid()
      },
      body: JSON.stringify({ command: resolved, args })
    });
    r = await res.json();
  }
  if (!r.ok) {
    const e = new Error(r.error?.message || '操作失败');
    e.code = r.error?.code;
    if (isCurrent?.() !== false) window.SJAccess?.rejected(e);
    throw e;
  }
  if (isCurrent?.() !== false) window.SJAccess?.observe(command, r.result);
  return r.result;
}
function toast(message, error = false) {
  $('#toast').textContent = message;
  $('#toast').className = error ? 'error' : '';
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('#toast').hidden = true), error ? 7000 : 3500);
}
function fail(e) {
  toast(e.message || e, true);
  if (['MEMBERSHIP_REQUIRED', 'LOGIN_REQUIRED'].includes(e.code)) window.SJAccess?.rejected(e);
  if (String(e.code).toLowerCase().includes('revision'))
    notice(
      '项目已在其他窗口或 Agent 中更新。你的输入还保留着，请先复制未保存内容，再重新打开项目。'
    );
}
function notice(message) {
  $('#notice').textContent = message;
  $('#notice').hidden = !message;
}
window.addEventListener('sj-preference-warning', () => notice(window.SJPreferenceError));
window.studio?.onOpenPetSettings?.(() => {
  navigate('settings')
    .then(() => document.querySelector('[data-settings-pane="pet"]')?.click())
    .catch(() => {});
});
function saved(label) {
  const video = videoWorkbenchView?.getSaveState?.();
  $('#save-status').textContent =
    label ||
    (video?.saving
      ? '保存中…'
      : video?.dirty
        ? video.error
          ? '修改已保留 · 待保存'
          : '有待保存的调整'
        : dirty
          ? '未保存'
          : '已保存');
  $('#save-status').classList.toggle('dirty', !!(dirty || video?.dirty));
}
function assetUrl(id, ownerId = project?.id) {
  if (!ownerId) return '';
  return (
    boot.baseUrl +
    '/assets/' +
    encodeURIComponent(ownerId) +
    '/' +
    encodeURIComponent(id) +
    '?key=' +
    encodeURIComponent(boot.mediaToken)
  );
}
function summaryHeader(title, description, buttons = '') {
  return `<div class="route-header"><div><h2>${title}</h2><p>${description}</p></div><div class="actions">${buttons}</div></div>`;
}
function empty(title, desc, button = '') {
  return `<div class="panel empty"><div class="symbol">◇</div><h3>${title}</h3><p>${desc}</p>${button}</div>`;
}
function button(label, action, cls = '') {
  return `<button class="${cls}" data-action="${action}">${label}</button>`;
}
async function updateState(isCurrent = null) {
  const next = await api('app.state', {}, isCurrent);
  if (isCurrent?.() === false) return;
  state = next;
  renderProjectSelect();
}
// Background dialogs may finish after the user changes works or resumes editing.
// Keep their saved result attached to its owner without advancing an unsaved draft's revision.
function acceptProjectSnapshot(next, ownerId) {
  if (project?.id !== ownerId || next?.id !== ownerId || hasUnsavedState()) return false;
  if (!Number.isSafeInteger(next.revision) || next.revision < project.revision) return false;
  project = next;
  return true;
}
async function refreshMediaProject(id) {
  if (project?.id !== id) return;
  const next = await api('project.get', { id });
  if (!acceptProjectSnapshot(next, id)) return;
  await updateState();
  renderProjectSelect();
}
async function openCharacterVoice(characterId) {
  const owner = clone(project);
  return window.SJCanvasTools.openVoice({
    project: owner,
    characterId,
    onSaved: async (next) => {
      if (!acceptProjectSnapshot(next, owner.id)) return;
      await updateState();
      if (project?.id === owner.id) render();
    }
  });
}
function renderProjectSelect() {
  const options = state.projects
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${p.id === project?.id ? 'selected' : ''}>${esc(p.name)}</option>`
    )
    .join('');
  $('#project-select').innerHTML = `<option value="">选择一部作品</option>${options}`;
  $('#project-meta').textContent = project
    ? `${typeNames[project.type]} · ${project.market} · 版本 ${project.revision}`
    : '每部作品拥有独立的文字、镜头与素材';
  $('#history-btn').disabled = !project;
  $('#rename-project').disabled = !project;
  saved();
}
async function selectProject(id, nextRoute = route, prepare, initialScreenplayEpisode = '') {
  if (uiBusy || beginWriting.view?.pending) {
    if (beginWriting.view?.pending) notice('正在建立作品，请等待本次提交完成后再切换作品。');
    renderProjectSelect();
    return false;
  }
  assistantSettingsReturn = null;
  navigationEpoch++;
  try {
    return await withUiLock(async () => {
      await flushPending({ allowDraftLeave: true });
      const oldId = project?.id,
        oldRevision = project?.revision;
      const next = id ? await api('project.get', { id }) : null;
      // Finish any input that arrived while the read was pending, before replacing its owner.
      await flushPending({ allowDraftLeave: true });
      const latest = id === oldId && project?.revision !== oldRevision ? project : next;
      project = prepare ? await prepare(latest) : latest;
      route = ['overview', 'research'].includes(nextRoute)
        ? restoredDesktopRoute(nextRoute)
        : nextRoute;
      (window.SJLocalStorage || localStorage).setItem('shengjiang.lastProject', id || '');
      dirty = false;
      notice('');
      renderProjectSelect();
      render({ initialScreenplayEpisode });
      await persistView();
    });
  } finally {
    renderProjectSelect();
  }
}
async function navigate(key) {
  if (key === 'research') key = 'home';
  if (!isKnownRoute(key)) throw new Error('这个工作区不存在。');
  if (key === 'novel-rankings' && route === key && intelligenceView) {
    void intelligenceView.refresh();
    return;
  }
  if (!['settings', 'integrations'].includes(key)) assistantSettingsReturn = null;
  navigationEpoch++;
  let savedPosition;
  const result = await withUiLock(async () => {
    await flushPending({ allowDraftLeave: true });
    if (['projects', ...startRoutes].includes(key)) await updateState();
    route = key;
    notice('');
    render();
    $('#main').scrollTop = 0;
    // The page is ready even if its remembered position is still being saved.
    savedPosition = persistView();
  });
  await savedPosition;
  return result;
}
function assistantSettingsContextMatches(saved = assistantSettingsReturn) {
  return Boolean(
    saved &&
      saved.account === (window.SJAccess?.accountId?.() || null) &&
      saved.projectId === (project?.id || null) &&
      saved.sessionId === (typeof assistantSessionId === 'undefined' ? '' : assistantSessionId) &&
      saved.assistantProject === (typeof assistantProject === 'undefined' ? '' : assistantProject)
  );
}
function canReturnToAssistant() {
  return ['settings', 'integrations'].includes(route) && assistantSettingsContextMatches();
}
async function openAssistantModelSettings() {
  if (
    !isKnownRoute(route) ||
    ['settings', 'integrations', 'membership'].includes(route)
  )
    return navigate('settings');
  assistantSettingsReturn = {
    route,
    account: window.SJAccess?.accountId?.() || null,
    projectId: project?.id || null,
    sessionId: typeof assistantSessionId === 'undefined' ? '' : assistantSessionId,
    assistantProject: typeof assistantProject === 'undefined' ? '' : assistantProject
  };
  await navigate('settings');
  if (!canReturnToAssistant()) assistantSettingsReturn = null;
}
async function returnToAssistant() {
  const saved = assistantSettingsReturn;
  if (!canReturnToAssistant()) {
    assistantSettingsReturn = null;
    notice('账号、作品或对话已变化，请从当前页面打开创作助手。');
    return false;
  }
  return withUiLock(async () => {
    await flushPending({ allowDraftLeave: true });
    if (assistantSettingsReturn !== saved || !canReturnToAssistant()) return false;
    assistantSettingsReturn = null;
    navigationEpoch++;
    route = saved.route;
    render();
    $('#main').scrollTop = 0;
    await persistView();
    if (!assistantSettingsContextMatches(saved) || route !== saved.route) return false;
    if (typeof focusAssistant === 'function') focusAssistant();
    return true;
  });
}
function render(options = {}) {
  const completingWriting = beginWriting.view && options.writingCompletion === beginWriting.view;
  if (beginWriting.view?.pending && !completingWriting) {
    notice('正在建立作品，请等待本次提交完成后再切换页面。');
    return false;
  }
  if (hasUnsavedState()) {
    notice('仍有未保存的编辑，已保留当前页面；请先完成保存。');
    return false;
  }
  if (route !== 'home' && typeof stopHomeCalendarClock === 'function') stopHomeCalendarClock();
  beginWriting.view?.suspend?.({ force: !!completingWriting });
  beginWriting.view = null;
  writingView?.dispose?.();
  writingView = null;
  intelligenceView?.dispose?.();
  intelligenceView = null;
  interactiveView?.destroy();
  interactiveView = null;
  interactiveOwner = null;
  screenplayView?.dispose();
  screenplayView = null;
  agentAccessSettingsView?.dispose?.();
  agentAccessSettingsView = null;
  runtimeSelfcheckView?.dispose?.();
  runtimeSelfcheckView = null;
  maintenanceView?.dispose?.();
  maintenanceView = null;
  petSettingsView?.dispose?.();
  petSettingsView = null;
  longWorkbenchView?.dispose?.();
  longWorkbenchView = null;
  longWorkbenchOwner = null;
  assetsView?.dispose?.();
  assetsView = null;
  dissectionsView?.dispose?.();
  dissectionsView = null;
  canvasView?.destroy();
  canvasView = null;
  videoWorkbenchView?.dispose?.();
  videoWorkbenchView = null;
  videoWorkbenchOwner = null;
  if (route === 'canvas') route = project ? 'overview' : 'home';
  if (route === 'membership-admin' && !isKnownRoute(route)) route = 'membership';
  renderWorkspaceChrome();
  applyTheme();
  const isGlobal = globalRoutes.includes(route);
  if (!project && !isGlobal) {
    const videoEntry = ['video-canvas', 'video-workspace', 'video-edit'].includes(route);
    $('#main').innerHTML = empty(
      videoEntry ? '先选择要制作的视频作品' : '先创建或选择一部作品',
      videoEntry
        ? '可以新建视频画布，或从已有剧本分镜继续。'
        : '文稿、镜头和参考素材会归属于同一个项目。',
      videoEntry
        ? '<button type="button" class="primary" data-route="video-start">新建或选择视频作品</button>'
        : button('＋ 新建作品', 'new-project', 'primary')
    );
    return;
  }
  const f = {
    'novel-start': () => renderCreationStart('novel'),
    'long-start': () => renderWritingStart('long'),
    'short-start': () => renderWritingStart('short'),
    'script-start': () => renderCreationStart('script'),
    script: () => renderScreenplay(true, undefined, options.initialScreenplayEpisode),
    'interactive-story': renderInteractiveDrama,
    'interactive-script': renderInteractiveDrama,
    'interactive-production': renderInteractiveDrama,
    'interactive-edit': renderInteractiveDrama,
    'comic-start': renderComicStart,
    'video-start': () => renderVideoStart(false),
    'video-edit-start': () => renderVideoStart(true),
    'video-tool-draft': renderVideoToolDraft,
    'video-workspace': () => renderScreenplay(true, 'video', options.initialScreenplayEpisode),
    'video-canvas': renderCanvas,
    'video-edit': () => renderScreenplay(true, 'edit', options.initialScreenplayEpisode),
    'video-external': renderVideoExternal,
    'video-plan': renderVideoPlan,
    'video-batch': renderVideoBatch,
    'video-jianying': renderVideoJianying,
    home: renderStudioHome,
    manual: renderUserManual,
    membership: () => renderMembership(false),
    'novel-rankings': () => renderRanking('novel'),
    'hot-rankings': () => renderRanking('media'),
    overview: renderProjectOverview,
    'long-workbench': renderLongWorkbench,
    assets: renderAssets,
    dissections: renderDissections,
    integrations: renderIntegrations,
    projects: renderProjects,
    shots: renderShots,
    characters: renderCharacters,
    agent: renderAgent,
    settings: renderStudioSettings,
    exports: renderExports,
    review: () => renderDocument('review')
  }[route];
  if (f) f();
  else renderDocument(route);
  if (project && route === 'overview') {
    mountWritingOverview();
    void mountProjectReferences(project.id);
  }
  if (
    project &&
    !isGlobal &&
    ![
      'overview',
      'script',
      'video-workspace',
      'video-edit',
      'video-external',
      'video-canvas',
      'video-plan',
      'video-batch'
    ].includes(route)
  )
    applyWorkflowGates(project.id, route).catch(fail);
}
function renderInteractiveDrama() {
  const owner = window.SJAccess?.accountId?.() || null;
  interactiveOwner = owner;
  interactiveView = window.SJInteractiveDrama.mount({
    root: $('#main'),
    route,
    projectId: project?.interactiveDrama ? project.id : null,
    command: api,
    navigate,
    getProjects: async () => (await api('app.state')).projects,
    onOpenProject: (id, nextRoute) => selectProject(id, nextRoute),
    onProjectSaved: (next) => {
      if (
        owner !== (window.SJAccess?.accountId?.() || null) ||
        !next?.interactiveDrama ||
        next.id !== project?.id ||
        next.revision < project.revision
      )
        return;
      project = next;
      renderProjectSelect();
    },
    assetUrl,
    importFiles: (id, revision) => window.studio.importFiles(id, revision)
  });
  const view = interactiveView;
  view.ready?.catch((error) => {
    if (interactiveView === view) fail(error);
  });
}
function renderVideoToolDraft() {
  if (!videoToolDraft) {
    renderVideoStart(true);
    return;
  }
  mountVideoWorkbench(
    videoToolRoute(videoToolDraft),
    {
      id: '',
      name: '外部素材',
      assets: [],
      shots: [],
      revision: 0
    },
    videoToolDraft
  );
}
function renderVideoExternal() {
  mountVideoWorkbench('video-external', project);
}
function renderVideoPlan() {
  mountVideoWorkbench('video-plan', project);
}
function renderVideoBatch() {
  mountVideoWorkbench('video-batch', project);
}
let videoJianyingSelection = null;
async function openVideoJianying(projectId = '', resultId = '') {
  await flushPending();
  videoJianyingSelection = { projectId, resultId };
  await navigate('video-jianying');
}
function renderVideoJianying() {
  const host = $('#main');
  if (!window.SJVideoJianying) {
    host.innerHTML = '<p class="status-error">剪映成稿组件没有加载，请重启软件后重试。</p>';
    return;
  }
  const owner = window.SJAccess?.accountId?.() || null;
  videoWorkbenchOwner = owner;
  videoWorkbenchView = window.SJVideoJianying.mount(host, {
    command: api,
    assetUrl,
    owner,
    ...(videoJianyingSelection || {}),
    onBack: () => navigate('video-edit-start').catch(fail)
  });
  videoJianyingSelection = null;
}
function mountVideoWorkbench(target, work, draft = null) {
  const host = $('#main');
  const component = {
    'video-external': window.SJVideoExternal,
    'video-plan': window.SJVideoPlan,
    'video-batch': window.SJVideoBatch
  }[target];
  if (!component) {
    host.innerHTML = '<p class="status-error">剪辑组件未加载，请重启软件后重试。</p>';
    return;
  }
  const preference = videoToolPreference(work);
  const remembered = window.SJVideoCapabilities?.byId(preference?.capabilityId);
  const defaults = {
    'video-external': 'ai-smart-mix',
    'video-plan': 'live-clip',
    'video-batch': 'video-effects'
  };
  const capability =
    draft ||
    (remembered && videoToolRoute(remembered) === target
      ? remembered
      : window.SJVideoCapabilities?.byId(defaults[target]));
  const materialSource = preference?.source || 'external';
  const source = materialSource === 'project' ? '内部项目素材' : '外部素材';
  if (!draft && capability && (!preference || capability.id !== preference.capabilityId)) {
    rememberVideoTool(work.id, capability, materialSource);
    // Persist the legacy/default selection as soon as it is displayed, including after restart.
    void persistView();
  }
  const owner = window.SJAccess?.accountId?.() || null;
  videoWorkbenchOwner = owner;
  videoWorkbenchView = component.mount(host, {
    project: work,
    capability,
    source,
    importDraft: draft ? (folder) => importVideoToolDraft(draft, folder) : null,
    command: api,
    assetUrl,
    onProjectSaved: (next) => {
      if (owner === videoWorkbenchOwner && next?.id === project?.id) project = next;
    },
    onSaveStateChange: (value) => {
      if (owner !== videoWorkbenchOwner || (window.SJAccess?.accountId?.() || null) !== owner)
        return;
      saved(
        value.saving
          ? '保存中…'
          : value.dirty
            ? value.error
              ? '修改已保留 · 待保存'
              : '有待保存的调整'
            : undefined
      );
      $('#save-status').classList.toggle('dirty', value.dirty);
    },
    onBack: () => navigate('video-edit-start').catch(fail),
    onError: fail
  });
}
function renderLongWorkbench() {
  const host = $('#main');
  if (!window.SJLongWorkbench) {
    host.innerHTML = '';
    const box = document.createElement('p');
    box.className = 'muted';
    box.textContent = '长篇工作台组件未加载，请重启软件后重试。';
    host.append(box);
    return;
  }
  try {
    const owner = project.id;
    const selected = selectedWritingRun?.projectId === owner ? selectedWritingRun : null;
    longWorkbenchOwner = window.SJAccess?.accountId?.() || null;
    const account = longWorkbenchOwner;
    const current = () =>
      route === 'long-workbench' &&
      project?.id === owner &&
      (window.SJAccess?.accountId?.() || null) === account;
    longWorkbenchView = window.SJLongWorkbench.mount(host, {
      project,
      command: api,
      selected,
      navigate: (key) => navigate(key).catch(fail),
      openAssistant: (prompt) => void focusLongAssistant(prompt).catch(assistantError),
      onArtifactRead: (artifact, runId) => {
        if (current()) window.SJLongformAssistant?.markRead(artifact, runId, project.revision);
      },
      onRun: (run) => {
        if (!current()) return;
        window.SJLongformAssistant?.update(
          run
            ? {
                run,
                projectId: owner,
                command: api,
                current,
                isBound: () => assistantProject === owner,
                beforeChange: flushPending,
                openArtifact: (id, sha256) => longWorkbenchView?.openArtifact(id, sha256),
                focus: (prompt) => void focusLongAssistant(prompt).catch(assistantError),
                refresh: async () => {
                  const work = await api('project.get', { id: owner }, current);
                  if (!current()) return;
                  if (acceptProjectSnapshot(work, owner)) renderProjectSelect();
                  await longWorkbenchView?.refresh();
                }
              }
            : null
        );
      },
      onError: fail
    });
    if (selected) delete selected.initialFeedback;
  } catch (error) {
    window.__lfwError = String(error?.stack || error);
    host.innerHTML = '';
    const box = document.createElement('p');
    box.className = 'status-error';
    box.textContent = '长篇工作台打开失败：' + (error?.message || error);
    host.append(box);
  }
}

function renderAssets() {
  const host = $('#main');
  if (!window.SJLibraryUI) {
    host.innerHTML = '<p class="muted">资产库组件未加载，请重启软件后重试。</p>';
    return;
  }
  assetsView = window.SJLibraryUI.mountAssets(host, { command: api, onError: fail });
}
function renderDissections() {
  const host = $('#main');
  if (!window.SJLibraryUI) {
    host.innerHTML = '<p class="muted">拆书库组件未加载，请重启软件后重试。</p>';
    return;
  }
  dissectionsView = window.SJLibraryUI.mountDissections(host, {
    command: api,
    openAssets: () => navigate('assets').catch(fail),
    onError: fail
  });
}
function renderMembership(allowOperator) {
  window.SJMembershipUI?.render($('#main'), {
    allowOperator,
    command: async (c, a) => {
      if (c === 'update.install') await prepareDesktopUpdate();
      return api(c, a);
    },
    onError: fail
  });
}
window.addEventListener('sj-access-changed', () => {
  const currentAccount = window.SJAccess?.accountId?.() || null;
  if (interactiveView && interactiveOwner !== currentAccount) {
    interactiveView.destroy();
    interactiveView = null;
    interactiveOwner = null;
    project = null;
    navigationEpoch++;
    route = 'home';
    renderProjectSelect();
    render();
  }
  if (assistantSettingsReturn && assistantSettingsReturn.account !== currentAccount) {
    assistantSettingsReturn = null;
    document.querySelector('[data-assistant-return]')?.remove();
  }
  if (route === 'home' && homeDraft.owner !== currentAccount) {
    const prompt = $('#home-creation-prompt');
    if (prompt) {
      prompt.value = homeDraftForAccount().text;
      syncHomeAssistantSend();
    }
    const referenceStatus = $('#home-reference-status');
    if (referenceStatus) referenceStatus.textContent = '';
    $('#home-composer-dialog')?.close();
    syncHomeAssistantModel();
  }
  if (
    route === 'settings' &&
    (studioHostedQuotaAccount !== currentAccount ||
      studioHostedQuotaEligible !== canReadStudioHostedQuota(currentAccount))
  )
    void refreshStudioHostedQuota();
  if (route === 'overview') refreshProjectReferencesForAccount(currentAccount);
  if (viewSaveTicket && viewSaveTicket.accountId !== currentAccount) viewSaveTicket = null;
  for (const [kind, draft] of Object.entries(beginWriting.drafts || {}))
    if (draft.owner !== currentAccount) delete beginWriting.drafts[kind];
  if (
    pendingWritingDraft &&
    (pendingWritingDraft.owner !== currentAccount || pendingWritingDraft.topicOwner?.() === false)
  ) {
    pendingWritingDraft = null;
    document.querySelector('.pending-writing-draft')?.remove();
  }
  renderAccountChrome();
  if (
    beginWriting.view?.owner !== currentAccount &&
    ['long-start', 'short-start'].includes(route)
  ) {
    beginWriting.view?.suspend?.({ force: true });
    beginWriting.view = null;
    render();
  }
  if (route === 'script-start' && screenplayView && screenplayView.owner !== currentAccount)
    render();
  if (longWorkbenchView && longWorkbenchOwner !== currentAccount) {
    longWorkbenchView.dispose();
    longWorkbenchView = null;
    longWorkbenchOwner = null;
    selectedWritingRun = null;
    navigationEpoch++;
    project = null;
    dirty = false;
    route = 'home';
    renderProjectSelect();
    render();
    void persistView();
  }
  if (
    route === 'video-edit' &&
    screenplayView &&
    (screenplayView.owner !== currentAccount ||
      (screenplayView.canEdit && window.SJAccess?.canUse?.() === false))
  ) {
    screenplayView.dispose();
    screenplayView = null;
    project = null;
    dirty = false;
    route = 'video-edit-start';
    (window.SJLocalStorage || localStorage).removeItem('shengjiang.lastProject');
    renderProjectSelect();
    render();
    void persistView();
  }
  if (videoWorkbenchView && videoWorkbenchOwner !== currentAccount) {
    videoWorkbenchView.dispose?.();
    videoWorkbenchView = null;
    videoWorkbenchOwner = null;
    videoToolDraft = null;
    navigationEpoch++;
    project = null;
    dirty = false;
    route = 'video-edit-start';
    renderProjectSelect();
    render();
    void persistView();
  }
  if (route === 'membership-admin' && !isKnownRoute(route)) render();
});
function renderScreenplay(openWork, surface, initialEpisodeId = '') {
  if (!window.SJScreenplay) {
    if (openWork) renderDocument('script');
    else renderCreationStart('script');
    return;
  }
  const ownerId = openWork ? project?.id : null;
  screenplayView = window.SJScreenplay.mount({
    root: $('#main'),
    command: api,
    assetUrl,
    projectId: ownerId,
    initialEpisodeId,
    surface,
    onProjectSaved: (next) => {
      if (project?.id === ownerId && next?.id === ownerId && next.revision >= project.revision) {
        project = next;
        renderProjectSelect();
      }
    },
    onOpenProject: (id, target = 'script', episodeId = '') =>
      id ? selectProject(id, target, undefined, episodeId) : navigate('script-start'),
    onOpenStoryboard: (id, episodeId) => openStoryboardProject(id, episodeId),
    onBackToProjects: () => navigate('projects'),
    onCreateProject: (mode) =>
      withUiLock(() =>
        creationWizard(
          mode === 'adapt' || mode === 'import-novel'
            ? 'script-import-novel'
            : mode === 'saved-novel'
              ? 'script-from-novel'
              : 'existing-script'
        )
      ),
    onConfigureModels: () => navigate('settings'),
    onOpenAssistant: async () => {
      const access = window.SJAccess?.accountId?.() || null;
      const epoch = navigationEpoch;
      if (typeof selectAssistantProject === 'function') await selectAssistantProject(ownerId || '');
      if (
        access !== (window.SJAccess?.accountId?.() || null) ||
        epoch !== navigationEpoch ||
        (openWork && project?.id !== ownerId) ||
        (typeof assistantProject !== 'undefined' && assistantProject !== (ownerId || ''))
      )
        return;
      return focusAssistant(
        ownerId
          ? '请基于当前作品的剧本和文字分镜继续协作。'
          : '我想创作一部剧本，请先帮我梳理故事想法与分集要求。'
      );
    }
  });
}
function applyTheme() {
  document.body.classList.remove('night-mode', 'light-mode');
  document.documentElement.dataset.uiTheme = 'garden';
  window.SJGarden?.sync?.(route);
}
function renderProjects() {
  return renderWorksWorkspace();
}
async function deleteProject(id) {
  await flushPending();
  const target = await api('project.get', { id });
  modal(
    '删除作品',
    '<p>确定将《' +
      esc(target.name) +
      '》移入回收站？</p><p>三天内可恢复，到期后永久删除。若要立即永久删除，请移入后在回收站中再次确认。</p><p class="muted">其他作品及共用素材保持不变。</p>',
    async () => {
      await api('project.delete', {
        projectId: id,
        expectedRevision: target.revision
      });
      if (project?.id === id) {
        project = null;
        (window.SJLocalStorage || localStorage).removeItem('shengjiang.lastProject');
      }
      route = 'projects';
      await updateState();
      render();
      await persistView();
      toast('已移入回收站，三天内可以恢复');
    },
    '移入回收站'
  );
}
async function renameWork(id) {
  await flushPending();
  const target = await api('project.get', { id });
  modal(
    '重命名作品',
    input('name', '作品名称', target.name),
    async (form) => {
      const name = String(form.get('name') || '').trim();
      if (!name) throw new Error('请填写作品名称。');
      const saved = await api('project.save', {
        id,
        expectedRevision: target.revision,
        patch: { name }
      });
      if (project?.id === id) project = saved;
      await updateState();
      render();
      toast('作品名称已更新');
    },
    '保存名称'
  );
}
async function purgeProject(id) {
  const p = (state.trashedProjects || []).find((p) => p.id === id);
  if (!p) throw Error('回收站记录已变化，请刷新');
  modal(
    '永久删除作品',
    '<p>确定从本机永久删除《' + esc(p.name) + '》及其专属资料？删除后无法恢复。</p>',
    async () => {
      const r = await api('project.purge', {
        projectId: id,
        expectedRevision: p.revision,
        confirmPermanent: true
      });
      await updateState();
      render();
      toast(
        r.cleanupPending ? '作品已删除，部分关联资料尚未清理；软件会自动重试' : '已从本机永久删除'
      );
    },
    '永久删除'
  );
  $('#modal [type="submit"]')?.classList.add('danger');
}
function purgeAllProjects() {
  const items = (state.trashedProjects || []).map(({ id, revision }) => ({
    projectId: id,
    expectedRevision: revision
  }));
  if (!items.length) return;
  const owner = window.SJAccess?.accountId?.();
  const epoch = navigationEpoch;
  const isCurrent = () =>
    route === 'projects' && navigationEpoch === epoch && owner === window.SJAccess?.accountId?.();
  modal(
    '清空回收站',
    `<p>永久删除回收站中的 ${items.length} 部作品？删除后无法恢复。</p>`,
    async () => {
      let deleted = 0;
      let cleanupPending = false;
      let firstError;
      for (const item of items) {
        if (!isCurrent()) return;
        try {
          const result = await api('project.purge', { ...item, confirmPermanent: true }, isCurrent);
          deleted++;
          cleanupPending ||= result.cleanupPending;
        } catch (error) {
          firstError ??= error;
        }
      }
      if (!isCurrent()) return;
      await updateState(isCurrent);
      if (!isCurrent()) return;
      render();
      $('#modal').addEventListener('close', () => {
        if (isCurrent()) $('#main [data-works-trash-toggle]')?.focus();
      }, { once: true });
      const messages = [];
      if (deleted) messages.push(`已永久删除 ${deleted} 部作品`);
      if (firstError) messages.push(`${items.length - deleted} 部删除未完成`, firstError.message);
      if (cleanupPending) messages.push('部分关联资料待自动清理');
      toast(messages.join('。'), !!firstError || cleanupPending);
    },
    '全部删除'
  );
  $('#modal [type="submit"]')?.classList.add('danger');
}

async function recoverProject(id) {
  const item = (state.trashedProjects || []).find((p) => p.id === id);
  if (!item) throw Error('回收站记录已变化，请刷新');
  await api('project.recover', { projectId: id, expectedRevision: item.revision });
  await updateState();
  render();
  toast('作品已恢复');
}

function editorCharacterLabel(value) {
  return (
    Array.from(String(value ?? '')).length.toLocaleString() + ' 原始字符（含空白与标题） · 自动保存'
  );
}
function renderDocument(key) {
  docKey = key;
  const d = state.catalog.documents.find((x) => x.key === key);
  if (!d) return;
  const text = project.documents[key] || '',
    stage = project.stages?.[key];
  const recovery = window.SJEditorRecovery?.bind({ kind: 'document', projectId: project.id, slot: key });
  let restored = null,
    recoveryMessage = '',
    readFailed = false,
    raw = null;
  try {
    restored = recovery?.read();
    if (restored && restored.data === text) {
      recovery.clear(restored.raw);
      restored = null;
    }
  } catch (error) {
    readFailed = true;
    recoveryMessage = error.message;
  }
  const matchingDraft = typeof restored?.data === 'string' && restored.basis === project.revision;
  const conflict = typeof restored?.data === 'string' && !matchingDraft;
  const initial = matchingDraft ? restored.data : text;
  $('#main').innerHTML =
    summaryHeader(
      d.title,
      d.guidance,
      button('让创作助手处理', 'ask-assistant', 'primary') +
        button('交给外接 Agent', 'request') +
        button('保存', 'save')
    ) +
    `<div class="editor-layout"><section class="panel editor-panel"><div class="editor-toolbar"><span id="word-count">${editorCharacterLabel(text)}</span><div class="actions">${button('插入提纲', 'template', 'small subtle')}${button('导出文稿包', 'export-bundle', 'small subtle')}</div></div><textarea id="document-editor" class="document-editor" spellcheck="false" aria-label="${esc(d.title)}" placeholder="在这里写下内容。也可以先插入提纲，或给 Agent 明确的创作要求。">${esc(text)}</textarea></section><aside><div class="panel editor-help"><h3>让每一步有据可依</h3><p>${esc(d.guidance)}</p><p>当前版本：${project.revision}<br>环节状态：${statusNames[stage?.status] || '待完成'}</p>${button('标记本环节完成', 'complete-stage', 'small')}<p style="margin-top:14px">修改上游内容后，相关后续环节会提示复核。编辑意见与作者批准分别记录。</p></div><div class="panel" style="margin-top:15px"><h3>制作路径</h3><ol class="flow-list">${flowForProject()
      .map(
        (s) =>
          `<li><button data-route="${s.key === 'storyboard' ? 'shots' : s.key}"><span class="step-dot ${project.stages?.[s.key]?.status || ''}"></span>${s.title}</button></li>`
      )
      .join('')}</ol></div></aside></div>`;
  const editor = $('#document-editor');
  editor.value = initial;
  $('#word-count').textContent = editorCharacterLabel(initial);
  if (matchingDraft) {
    dirty = true;
    raw = restored.raw;
    recoveryMessage = '已恢复原账号的本机草稿，请核对后保存。';
  }
  if (conflict) {
    const comparison = document.createElement('details'),
      summary = document.createElement('summary'),
      oldDraft = document.createElement('textarea');
    comparison.className = 'panel';
    summary.textContent = '查看原版本的本机恢复草稿';
    oldDraft.readOnly = true;
    oldDraft.value = restored.data;
    oldDraft.setAttribute('aria-label', '原版本的本机恢复草稿');
    comparison.append(summary, oldDraft);
    editor.closest('section').append(comparison);
    recoveryMessage = '作品版本已变化，旧草稿保留供核对。';
  }
  const status = recovery ? document.createElement('p') : null;
  if (status) {
    status.className = 'editor-help';
    status.setAttribute('role', 'status');
    status.textContent = recoveryMessage;
    editor.before(status);
  }
  if (recovery) editor.localRecovery = {
    remember() {
      if (!recovery || readFailed || conflict || (restored && typeof restored.data !== 'string')) return;
      try {
        raw = recovery.save(project.revision, editor.value);
        status.textContent = '';
      } catch (error) {
        status.textContent = error.message;
      }
    },
    clear() {
      if (!raw) return;
      try {
        recovery.clear(raw);
        status.textContent = '';
      } catch (error) {
        status.textContent = error.message;
      }
    }
  };
  editor.addEventListener('input', () => {
    dirty = true;
    editor.localRecovery?.remember();
    saved();
    $('#word-count').textContent = editorCharacterLabel(editor.value);
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => flushDraft().catch(fail), 850);
  });
}
async function flushDraft() {
  clearTimeout(draftTimer);
  saveChain = saveChain
    .catch(() => {})
    .then(async () => {
      while (dirty && $('#document-editor')) {
        const editor = $('#document-editor'),
          value = editor.value,
          key = docKey,
          id = project.id;
        saved('保存中…');
        try {
          const p = await api('document.save', {
            projectId: id,
            key,
            content: value,
            expectedRevision: project.revision
          });
          if (project.id !== id || $('#document-editor') !== editor)
            throw new Error('编辑页面已变化，请恢复本地草稿。');
          project = p;
          if (editor.value === value) {
            dirty = false;
            editor.localRecovery?.clear();
            saved();
          } else editor.localRecovery?.remember();
          await updateState();
          if (project.creation && !dirty) applyWorkflowGates(project.id, route).catch(fail);
        } catch (e) {
          saved('未保存 · 请处理错误');
          throw e;
        }
      }
    });
  return saveChain;
}
function storyboardText(work) {
  return [
    work.name + ' · 文字分镜',
    '作品版本 ' + work.revision,
    '',
    ...work.shots.map((shot, index) => {
      const image = work.assets.find((asset) => asset.id === shot.imageAssetId);
      return [
        String(index + 1).padStart(2, '0') + ' ' + (shot.title || '未命名镜头'),
        [shot.scale, shot.movement, shot.duration ? shot.duration + ' 秒' : '']
          .filter(Boolean)
          .join(' · '),
        shot.script && '动作 / 对白：' + shot.script,
        shot.prompt && '画面提示：' + shot.prompt,
        image && '参考图：' + image.name
      ]
        .filter(Boolean)
        .join('\n');
    })
  ].join('\n\n');
}
function renderShots() {
  const actions =
    (project.shots.length ? button('＋ 添加镜头', 'new-shot', 'primary') : '') +
    (project.shots.length
      ? button('复制文字分镜', 'copy-storyboard') + button('导出分镜 CSV', 'export-csv')
      : '');
  const script = project.documents?.script || project.sourceInput?.content || '';
  const source = script
    ? `<details class="panel"><summary>对照当前剧本</summary><pre class="source-reading">${esc(script)}</pre></details>`
    : '';
  const rows = project.shots
    .map(
      (s, i) =>
        `<tr><td>${String(i + 1).padStart(2, '0')} ${esc(s.title || '')}</td><td>${s.imageAssetId ? `<img class="thumb" src="${assetUrl(s.imageAssetId)}" alt="镜头参考图">` : ''}</td><td>${esc(s.scale)} · ${esc(s.movement)}<br>${esc(s.duration)} 秒</td><td class="prose">${esc(s.script)}</td><td class="prose">${esc(s.prompt)}</td><td><button class="small" data-shot-edit="${esc(s.id)}">编辑</button><button class="small danger" data-shot-remove="${esc(s.id)}">删除</button></td></tr>`
    )
    .join('');
  $('#main').innerHTML =
    summaryHeader('文字分镜表', '逐镜记录景别、运镜、动作与对白，可附参考图片。', actions) +
    source +
    (rows
      ? `<div class="table-wrap"><table><thead><tr><th>镜号与标题</th><th>参考图</th><th>拍摄说明</th><th>动作与对白</th><th>画面提示</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : empty(
          '开始拆解当前剧本',
          '对照场景和对白，添加第一个镜头。',
          button('添加第一个镜头', 'new-shot', 'primary')
        ));
}
function renderCharacters() {
  $('#main').innerHTML =
    summaryHeader(
      '角色与音色',
      '角色形象、行为动机和配音说明随项目保存，供剧本、提示词与 Agent 读取。',
      button('＋ 添加角色', 'new-character', 'primary')
    ) +
    (project.characters.length
      ? `<div class="grid three">${project.characters.map((c) => `<section class="panel"><span class="feature-icon">♙</span><h3>${esc(c.name)}</h3><p style="white-space:pre-wrap">${esc(c.description)}</p><small>音色 / 读法：${esc(c.voice || '尚未填写')}</small>${c.voiceAssetId ? `<p>已绑定：${esc(project.assets.find((a) => a.id === c.voiceAssetId)?.library?.name || project.assets.find((a) => a.id === c.voiceAssetId)?.name || '音频资产')}</p><audio controls preload="none" src="${assetUrl(c.voiceAssetId)}"></audio>` : '<p class="muted">未绑定音频资产</p>'}<div class="actions" style="margin-top:14px"><button data-character-edit="${c.id}">编辑</button><button data-character-voice="${c.id}">绑定 / 更换音色</button></div></section>`).join('')}</div>`
      : empty('还没有角色', '先定义人物，再在剧本与镜头中保持一致。'));
}
function renderCanvas() {
  const ownerId = project.id;
  let mountedView;
  const isCurrent = () =>
    canvasView === mountedView && route === 'video-canvas' && project?.id === ownerId;
  $('#main').innerHTML =
    summaryHeader(
      '视频画布',
      '拖动节点编排，连接时靠近端口吸附；右键拖动可框选。画布自动保存到当前作品。',
      button('把已有内容放入画布', 'seed-canvas') +
        button('导入素材', 'import-assets') +
        '<button type="button" data-route="video-workspace">查看分镜视频</button>'
    ) + '<div id="canvas-container" class="canvas-shell"></div>';
  if (!window.CanvasView) {
    $('#canvas-container').innerHTML = empty('画布模块正在准备', '请稍后刷新。');
    return;
  }
  mountedView = window.CanvasView.mount($('#canvas-container'), project, {
    catalog: state.catalog,
    canEdit: () => window.SJAccess?.canUse?.() !== false,
    onOpenAssets: () => handleAction('import-assets').catch(fail),
    assetUrl: (id) =>
      boot.baseUrl +
      '/assets/' +
      encodeURIComponent(ownerId) +
      '/' +
      encodeURIComponent(id) +
      '?key=' +
      encodeURIComponent(boot.mediaToken),
    mediaUI: window.SJMediaUI,
    textUI: window.SJCanvasTools,
    loadProject: () => api('project.get', { id: ownerId }),
    onProjectSynced: (fresh) => {
      if (isCurrent() && fresh?.id === ownerId && fresh.revision >= project.revision) {
        project = fresh;
        renderProjectSelect();
      }
    },
    getAsset: (id) =>
      project?.id === ownerId ? project.assets.find((a) => a.id === id) : undefined,
    onError: fail,
    save: async (canvas) => {
      if (!isCurrent()) throw new Error('项目已切换，请回原项目保存画布。');
      saved('画布保存中…');
      try {
        const next = await api('canvas.save', {
          projectId: ownerId,
          canvas,
          expectedRevision: project.revision
        });
        if (
          !isCurrent() ||
          next?.id !== ownerId ||
          !Number.isSafeInteger(next.revision) ||
          next.revision < project.revision
        )
          throw new Error('画布回执已经过期，请刷新原项目再重试。');
        project = next;
        renderProjectSelect();
        return next;
      } catch (error) {
        if (isCurrent()) saved('画布未保存 · 请处理错误');
        throw error;
      }
    },
    onEdit: (n) => {
      if (n.refId && state.catalog.documents.some((d) => d.key === n.refId))
        navigate(n.refId).catch(fail);
    }
  });
  canvasView = mountedView;
}
async function readAgentRequest(id) {
  const ownerId = project?.id,
    r = await api('request.get', { id });
  if (!ownerId || project?.id !== ownerId || r.projectId !== ownerId)
    throw Error('作品已切换，请回到原作品查看请求。');
  if (r.summaryOnly) throw Error('完整请求尚未读取，不能采用预览内容。');
  const content = typeof r.content === 'string' ? r.content : '',
    body =
      '<h3>完整要求</h3><pre>' +
      esc(r.instruction || '') +
      '</pre><h3>完整候选</h3><pre>' +
      esc(content || '尚未收到候选') +
      '</pre><p class="hint">阅读此窗口不等于人工审读通过。采用会保存为新的内容版本。</p>';
  if (r.status !== 'completed' || r.stale) {
    modal(
      '外部请求完整内容',
      body + (r.stale ? '<p class="status-error">来源已改变，不能采用这份旧候选。</p>' : ''),
      async () => {},
      '关闭'
    );
    return;
  }
  modal(
    '阅读完整候选后决定采用',
    body,
    async () => {
      if (project?.id !== ownerId) throw Error('作品已切换，未采用。');
      const live = await api('request.get', { id });
      if (
        live.projectId !== ownerId ||
        live.status !== 'completed' ||
        live.stale ||
        live.content !== r.content ||
        live.instruction !== r.instruction ||
        live.sourceHash !== r.sourceHash
      )
        throw Error('候选或来源已经改变，请重新打开完整内容。');
      const p = await api('project.get', { id: ownerId });
      if (project?.id !== ownerId) throw Error('作品已切换，未采用。');
      project = await api('request.adopt', { id, expectedRevision: p.revision });
      (window.SJLocalStorage || localStorage).setItem('shengjiang.lastProject', project.id);
      await updateState();
      render();
      await persistView();
      toast('已采用本次完整候选并保留历史版本');
    },
    '采用此候选'
  );
}
function renderAgent() {
  const requests = state.requests?.requests || state.requests || [];
  const list = (Array.isArray(requests) ? requests : []).filter((r) => r.projectId === project?.id);
  $('#main').innerHTML =
    summaryHeader(
      '编辑协作',
      '先与内置创作助手讨论当前作品；外部请求和实际审读记录另行保留。',
      button('打开内置创作助手', 'open-internal-assistant', 'primary') +
        button('记录编辑意见', 'new-review')
    ) +
    `<section class="panel internal-assistant-entry"><h3>让内置助手帮你继续</h3><p>使用设置中已连接的文字模型，读取这部作品的实际进度，说明下一步。打开后可修改要求，再点击助手中的“发送”；这里不会自动调用模型或替你确认方案。</p><div class="actions">${button('查看进度与下一步', 'open-internal-assistant', 'primary')}${button('查看项目上下文', 'project-context')}</div></section><div class="collaboration-scope"><span>当前作品：<strong>${esc(project.name)}</strong></span><div class="actions">${button('新建外接 Agent 请求', 'request')}<button data-route="integrations">外接 Agent 接入设置</button></div></div><div class="section-heading"><div><h3>外接 Agent 请求</h3><small>需要已连接的外接 Agent 领取；内置助手不会自动执行这些排队请求。</small></div><span class="badge">${list.length} 条记录</span></div>${list.length ? list.map((r) => `<section class="panel request-card"><div class="card-title"><h3>${esc(r.projectName || '')} · ${esc(state.catalog.documents.find((d) => d.key === r.target)?.title || r.target)}</h3><span class="badge ${r.status === 'completed' ? 'pink' : 'warn'}">${r.stale ? '源版本已变化' : statusNames[r.status] || r.status}</span></div><small>依据版本 ${r.sourceRevision} · ${new Date(r.createdAt).toLocaleString('zh-CN')}</small><p>${esc(r.instruction)}</p>${r.content ? `<pre>${esc(r.content)}</pre>` : ''}<div class="actions"><button data-request-read="${r.id}">查看完整要求与候选</button>${r.summaryOnly ? '<small>此卡仅为预览；完整候选在阅读窗口中采用。</small>' : ''}${['waiting', 'running'].includes(r.status) ? `<button data-request-cancel="${r.id}">取消请求</button>` : ''}</div></section>`).join('') : empty('还没有外部请求', '使用上方“打开内置创作助手”即可开始内部讨论；只在需要外部协作时新建外部请求。')}${project?.reviews.length ? `<div class="section-heading"><h3>当前项目编辑记录</h3></div>${project.reviews.map((r) => `<section class="panel request-card"><h3>${esc(r.editor)} · ${esc(r.stage)}</h3><span class="badge">${esc(r.verdict)}</span><p>${esc(r.content)}</p><small>对应内容摘要 ${esc(r.sourceHash?.slice(0, 16))}</small></section>`).join('')}` : ''}`;
}
function writingResultLabel(run) {
  return (
    {
      queued: '等待执行',
      running: '正在创作',
      waiting_approval: '等待你阅读确认方案',
      waiting_start: '等待开始立项',
      awaiting_approval: '等待你阅读确认方案',
      ready_for_user: run.adoptedSha ? '候选已采用到正文' : '候选稿待你审阅',
      needs_review: '有问题待处理',
      failed: '执行失败',
      interrupted: '执行已中断',
      cancelled: '已停止'
    }[run.status] ||
    run.status ||
    '状态待核对'
  );
}
async function loadWritingResults(projectId, container = $('#writing-results')) {
  if (!projectId || !container) return;
  const request = String(++writingResultsRequest);
  container.dataset.writingRequest = request;
  try {
    const result = await api('writing.list', { projectId, view: 'summary' });
    if (
      route !== 'exports' ||
      project?.id !== projectId ||
      $('#writing-results') !== container ||
      container.dataset.writingRequest !== request
    )
      return;
    const runs = Array.isArray(result.items)
        ? result.items
        : Array.isArray(result.runs)
          ? result.runs
          : [],
      signature = JSON.stringify(runs);
    if (container.dataset.writingSignature === signature) return;
    container.dataset.writingSignature = signature;
    container.innerHTML = runs.length
      ? runs
          .map(
            (run) =>
              `<article class="panel writing-result-card"><div class="card-title"><h3>${esc({ short: '短篇', long: '长篇', article: '文章' }[run.kind || run.input?.kind] || '文字')}创作任务</h3><span class="badge ${run.status === 'ready_for_user' ? '' : 'warn'}">${esc(writingResultLabel(run))}</span></div><p>${esc(run.message || '打开作品总览查看当前材料和下一步。')}</p>${run.error ? `<p class="status-error">${esc(typeof run.error === 'string' ? run.error : run.error.message || '执行失败，请打开任务查看详情。')}</p>` : ''}<small>${run.updatedAt ? '更新于 ' + esc(new Date(run.updatedAt).toLocaleString('zh-CN')) : ''}</small><div class="actions"><button class="primary" data-action="open-writing-result:${encodeURIComponent(projectId)}:${encodeURIComponent(run.id)}" data-writing-result="${esc(run.id)}" data-writing-project="${esc(projectId)}">${run.status === 'ready_for_user' ? '查看正文与导出' : '查看任务 / 导出已保存正文'}</button></div></article>`
          )
          .join('')
      : empty(
          '这部作品还没有内置写作任务',
          '新建短篇、长篇或文章后，会在这里保留方案、处理进度和交稿入口。'
        );
  } catch (e) {
    if (
      route === 'exports' &&
      project?.id === projectId &&
      $('#writing-results') === container &&
      container.dataset.writingRequest === request
    ) {
      delete container.dataset.writingSignature;
      container.innerHTML = `<p class="status-error">文字任务暂时未能读取：${esc(e.message)}</p>${button('重新读取文字任务', 'refresh-writing-results')}`;
    }
  }
}
async function loadMediaResults(projectId, container = $('#media-results')) {
  if (!projectId || !container) return;
  const request = String(Number(container.dataset.request || 0) + 1);
  container.dataset.request = request;
  const current = () =>
    route === 'exports' &&
    project?.id === projectId &&
    $('#media-results') === container &&
    container.dataset.request === request;
  try {
    const { tasks } = await api('generation.list', { projectId });
    if (!current()) return;
    const items = tasks.filter((task) => task.projectId === projectId);
    const html =
      items
        .map((task) => {
          const title = task.kind === 'video' ? '视频生成' : '图片生成';
          const date = task.createdAt ? new Date(task.createdAt).toLocaleString('zh-CN') : '';
          return `<article class="panel"><div class="card-title"><h3>${title}</h3><span class="badge">${esc(window.SJMediaUI.taskLabel(task))}</span></div><small>${esc(date)}</small><p>${esc(task.message || '')}</p><button type="button" data-access-view data-action="open-media-result:${esc(encodeURIComponent(projectId))}:${esc(encodeURIComponent(task.id))}">查看任务与产物</button></article>`;
        })
        .join('') || '<p class="muted">这部作品还没有图片或视频生成任务。</p>';
    if (container._mediaResultMarkup !== html) {
      container.innerHTML = html;
      container._mediaResultMarkup = html;
    }
  } catch (error) {
    if (current()) {
      delete container._mediaResultMarkup;
      container.innerHTML = `<p class="status-error">图像与视频任务暂未能读取：${esc(error.message)}</p>${button('重新读取', 'refresh-media-results')}`;
    }
  }
}
function renderExports() {
  const mediaSection = project
    ? '<section class="writing-results-section"><div class="section-heading"><h3>图像与视频任务</h3></div><div id="media-results" class="grid two" aria-live="polite"></div></section>'
    : '';
  $('#main').innerHTML =
    summaryHeader(
      '任务与结果',
      '查看当前作品的文字、图片与视频任务，也可导出文稿、分镜表或项目包。',
      button('打开默认导出目录', 'open-exports') +
        (project ? button('导出完整项目包', 'export-bundle', 'primary') : '')
    ) +
    `<section class="writing-results-section"><div class="section-heading"><div><h3>内置文字创作</h3><small>${project ? '当前作品：' + esc(project.name) : '在上方选择作品，查看它的真实文字任务。'}</small></div>${project ? button('刷新文字任务', 'refresh-writing-results') : ''}</div><div id="writing-results" aria-live="polite">${project ? '<p class="muted">正在读取这部作品的任务…</p>' : empty('先选择要查看的作品', '每部作品的方案、正文候选和编辑报告独立保存。')}</div></section>${mediaSection}<div class="section-heading"><h3>项目文稿与资料导出</h3></div><div class="grid three" style="margin-bottom:22px">${[
      ['TXT 正文', '导出当前已保存文稿，自选保存位置', 'export-txt'],
      ['Markdown 文稿', '按文稿标题整理，自选保存位置', 'export-md'],
      ['HTML 图文', '文章、文字和图文拉片的阅读版', 'export-html'],
      ['CSV 拉片', '镜号与剧本、提示词、素材对应表', 'export-csv'],
      ['JSON 项目包', '项目数据和素材副本，便于备份与交接', 'export-json']
    ]
      .map(
        ([t, d, a]) =>
          `<button class="feature" data-action="${a}" ${!project ? 'disabled' : ''}><h3>${t}</h3><p>${d}</p></button>`
      )
      .join('')}</div>`;
  if (project) {
    void loadWritingResults(project.id);
    void loadMediaResults(project.id);
  }
}
function modal(title, body, onSubmit, submit = '保存') {
  const f = $('#modal-form');
  f.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2><button type="button" data-close-modal class="subtle">×</button></div><div class="modal-body">${body}</div><div class="modal-error" role="alert"></div><div class="modal-actions"><button type="button" data-close-modal>取消</button><button type="submit" class="primary">${submit}</button></div>`;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (uiBusy) return;
    const data = new FormData(f),
      b = f.querySelector('[type=submit]');
    b.disabled = true;
    try {
      await withUiLock(() => onSubmit(data));
      $('#modal').close();
    } catch (e) {
      f.querySelector('.modal-error').textContent = e.message;
    } finally {
      b.disabled = false;
    }
  };
  $('#modal').showModal();
}
const input = (name, label, value = '', type = 'text') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${type === 'number' ? 'step="0.01"' : ''} required></label>`;
const area = (name, label, value = '') =>
  `<label>${label}<textarea name="${name}">${esc(value)}</textarea></label>`;
const select = (name, label, items, value) =>
  `<label>${label}<select name="${name}">${items.map(([v, t]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
async function newProject() {
  return creationChooser();
}
async function shotModal(id) {
  const s = project.shots.find((s) => s.id === id) || {};
  const assets = [
    ['', '暂不关联'],
    ...project.assets.filter((a) => a.type === 'image').map((a) => [a.id, a.name])
  ];
  modal(
    id ? '编辑镜头' : '添加镜头',
    input('title', '镜头标题', s.title || '') +
      `<div class="grid three">${input('scale', '景别', s.scale || '中景')}${input('movement', '运镜', s.movement || '固定')}${input('duration', '时长（秒）', s.duration || 3, 'number')}</div>` +
      area('script', '对应剧本 / 动作 / 对白', s.script) +
      area('prompt', '生成提示词', s.prompt) +
      `<div class="grid two">${select('imageAssetId', '图像资产', assets, s.imageAssetId || '')}</div>`,
    async (f) => {
      const shot = { ...s, ...Object.fromEntries(f), duration: Number(f.get('duration')) };
      project = await api('shot.save', {
        projectId: project.id,
        shot,
        expectedRevision: project.revision
      });
      await updateState();
      render();
    }
  );
}
function characterModal(id) {
  const c = project.characters.find((c) => c.id === id) || {};
  modal(
    id ? '编辑角色' : '添加角色',
    input('name', '角色名字', c.name) +
      area('description', '外观、性格、欲望与经历', c.description) +
      input('voice', '音色与读法说明', c.voice || '待确定'),
    async (f) => {
      project = await api('character.save', {
        projectId: project.id,
        character: { ...c, ...Object.fromEntries(f) },
        expectedRevision: project.revision
      });
      await updateState();
      render();
    }
  );
}
async function requestModal() {
  await flushDraft();
  await flushCanvas();
  if (!project) {
    toast('请先选择作品', true);
    return;
  }
  const target = state.catalog.documents.some((d) => d.key === docKey) ? docKey : 'topic';
  modal(
    '交给外接 Agent',
    select(
      'target',
      '产物写入环节',
      state.catalog.documents.map((d) => [d.key, d.title]),
      target
    ) +
      area(
        'instruction',
        '具体要求、长度、边界和验收标准',
        `请先完整阅读当前项目的定位与已有材料，再处理${state.catalog.documents.find((d) => d.key === target)?.title}。保留已经确认的事实与立场，结果提交为候选，说明需要作者决策的问题。`
      ) +
      `<div class="hint">请求会附带当前项目版本及文字、镜头、人物上下文。外接 Agent 领取后才能开始，内置创作助手不会自动领取。使用内置模型请关闭此窗口，打开创作助手。</div>`,
    async (f) => {
      await api('request.create', {
        projectId: project.id,
        target: f.get('target'),
        instruction: f.get('instruction'),
        expectedRevision: project.revision
      });
      await updateState();
      route = 'agent';
      render();
      await persistView();
    },
    '创建外部请求'
  );
}
async function refreshAfterAssetImport(next) {
  if (next && route === 'video-canvas' && canvasView) await canvasView.updateProject(next);
  else if (next) project = next;
  await updateState();
  if (route !== 'video-canvas' || !canvasView) render();
}
async function importAssets() {
  await flushPending();
  if (!window.studio) {
    modal('通过 Agent 导入素材', input('sourcePath', '素材完整本地路径'), async (f) => {
      const next = await api('asset.import', {
        projectId: project.id,
        sourcePath: f.get('sourcePath'),
        expectedRevision: project.revision
      });
      await refreshAfterAssetImport(next);
    });
    return;
  }
  const r = await window.studio.importFiles(project.id, project.revision);
  if (r.cancelled) return;
  await refreshAfterAssetImport(r.ok ? r.result : r.project);
  if (!r.ok) throw new Error(r.error.message);
  toast(`已导入 ${r.imported.length} 份素材${r.notice ? '；' + r.notice : ''}`);
}
async function importFolder() {
  await flushPending();
  if (!window.studio?.importFolder) {
    toast('当前窗口不支持文件夹导入，请使用「导入素材」。', true);
    return;
  }
  const r = await window.studio.importFolder(project.id, project.revision);
  if (r.cancelled) return;
  await refreshAfterAssetImport(r.ok ? r.result : r.project);
  if (!r.ok) throw new Error(r.error.message);
  toast(`已从文件夹导入 ${r.imported.length} 份素材${r.notice ? '；' + r.notice : ''}`);
}
async function importProject() {
  return withUiLock(async () => {
    await flushPending();
    const adopt = async (p) => {
      await flushPending();
      project = p;
      dirty = false;
      (window.SJLocalStorage || localStorage).setItem('shengjiang.lastProject', p.id);
      await updateState();
      route = p.interactiveDrama ? 'interactive-story' : 'overview';
      render();
      await persistView();
      toast('项目包已导入为独立作品');
    };
    if (!window.studio) {
      modal(
        '导入项目包',
        input('sourcePath', '导出的项目 JSON 完整本地路径'),
        async (f) => {
          const p = await api('project.import', { sourcePath: f.get('sourcePath') });
          await adopt(p);
        },
        '导入'
      );
      return;
    }
    const r = await window.studio.importProject();
    if (r.cancelled) return toast('已取消导入，当前作品保持不变');
    if (!r.ok) throw new Error(r.error?.message || '项目包导入失败');
    await adopt(r.result);
  });
}
async function exportProject(format) {
  await flushDraft();
  await flushCanvas();
  if (['txt', 'md'].includes(format)) {
    const current = await api('project.get', { id: project.id });
    const documents = Object.entries(current.documents || {}).filter(
      ([, text]) => typeof text === 'string' && text.trim()
    );
    if (!documents.length)
      throw new Error('作品还没有已保存文稿；未完成创作的正文可从下方文字任务中导出。');
    const text = documents
      .map(
        ([key, text]) =>
          `${format === 'md' ? '## ' : ''}${state.catalog.documents.find((entry) => entry.key === key)?.title || key}\n\n${text}`
      )
      .join('\n\n');
    if (!window.studio?.saveTextFile) throw new Error('请在桌面版保存文稿。');
    const saved = await window.studio.saveTextFile({
      text,
      extension: format,
      suggestedName: current.name + '.' + format
    });
    if (saved.cancelled) return toast('已取消保存，文稿保持不变');
    if (!saved.ok) throw new Error(saved.error?.message || '文稿保存失败');
    toast('已保存：' + saved.path);
    return;
  }
  const r = await api('project.export', { projectId: project.id, format });
  toast('已导出到本机资料目录');
  modal(
    '导出完成',
    `<p>项目版本 ${r.revision ?? project.revision} · ${r.files.length} 个文件</p><div class="code">${esc(r.directory || r.path)}</div>`,
    async () => {},
    '完成'
  );
}
// Mirrors app/core/screenplay-schema.cjs derivedShotMeta so a project without a
// persisted screenplay seeds every shot as the single legacy episode instead of
// filtering them all out. Tests assert both helpers return the same result.
function derivedShotMeta(project) {
  const episodeId = project.documents.script ? 'legacy-script' : '';
  return Object.fromEntries(project.shots.map((shot) => [shot.id, { episodeId, assetIds: [] }]));
}
async function saveCanvasSeed(
  source,
  { storyboard = false, includeDocuments = true, episodeId = '' } = {}
) {
  const c = clone(source.canvas);
  // Production links (prompt node + storyboard/image/video wiring) stay scoped to
  // down-market comic projects. Other screenplay/video projects only get the
  // document and storyboard nodes they already had.
  const linkProduction =
    storyboard && source.type === 'script' && source.creation?.videoFormat === 'comic';
  let updated = 0;
  const mappings = includeDocuments
    ? [
        ['foundation', 'text'],
        ['research', 'topic'],
        ['topic', 'topic'],
        ['outline', 'text'],
        ['novel', 'text'],
        ['article', 'text'],
        ['script', 'script'],
        ['prompts', 'prompt']
      ]
    : [];
  let added = 0,
    linked = 0;
  for (const [key, type] of mappings) {
    if (source.documents[key] && !c.nodes.some((n) => n.refId === key)) {
      const position = window.CanvasView.findOpenPosition(c.nodes, {
        x: 60 + (c.nodes.length % 3) * 340,
        y: 60 + Math.floor(c.nodes.length / 3) * 250
      });
      c.nodes.push({
        id: uid(),
        type,
        title: state.catalog.documents.find((d) => d.key === key)?.title || key,
        ...position,
        content: source.documents[key],
        refId: key
      });
      added++;
    }
  }
  if (storyboard) {
    const place = (type, refId, title, content = '', sourceNode) => {
      // A storyboard (拉片) node is keyed by its shot refId. Re-seeding updates the
      // existing node in place instead of appending another stale copy; the old
      // content remains recoverable from project history.
      if (type === 'storyboard' && refId) {
        const existing = c.nodes.find((n) => n.type === 'storyboard' && n.refId === refId);
        if (existing) {
          if (existing.title !== title || existing.content !== content) {
            existing.title = title;
            existing.content = content;
            updated++;
          }
          return existing;
        }
      }
      const previous = c.nodes.find((n) => {
        if (n.type !== type || n.refId !== refId) return false;
        if (sourceNode)
          return (
            n.title === title &&
            n.content === content &&
            c.edges.some((edge) => edge.source === sourceNode.id && edge.target === n.id)
          );
        return true;
      });
      if (previous) return previous;
      const position = window.CanvasView.findOpenPosition(c.nodes, {
        x: 60 + (c.nodes.length % 3) * 340,
        y: 60 + Math.floor(c.nodes.length / 3) * 250
      });
      const node = { id: uid(), type, ...(refId ? { refId } : {}), title, content, ...position };
      c.nodes.push(node);
      added++;
      return node;
    };
    const connect = (from, to) => {
      if (!from || !to || from.id === to.id) return;
      if (c.edges.some((edge) => edge.source === from.id && edge.target === to.id)) return;
      const pending = [to.id],
        visited = new Set();
      while (pending.length) {
        const id = pending.pop();
        if (id === from.id) return;
        if (visited.has(id)) continue;
        visited.add(id);
        for (const edge of c.edges) {
          if (edge.source === id) pending.push(edge.target);
        }
      }
      c.edges.push({ id: uid(), source: from.id, target: to.id });
      linked++;
    };
    const metadata = source.screenplay?.shotMeta || derivedShotMeta(source);
    const shots = episodeId
      ? source.shots.filter((shot) => metadata[shot.id]?.episodeId === episodeId)
      : source.shots;
    if (episodeId && !shots.length) throw Error('本集没有可带入画布的分镜。');
    for (const shot of shots) {
      const title = shot.title || '分镜';
      const storyboardNode = place(
        'storyboard',
        shot.id,
        title,
        [shot.script, shot.prompt].filter(Boolean).join('\n\n')
      );
      const selected = metadata[shot.id];
      const productionPrompt =
        selected?.videoPrompt || [shot.script, shot.prompt].filter(Boolean).join('\n\n');
      const promptNode =
        linkProduction && productionPrompt
          ? place('prompt', undefined, `视频提示 · ${title}`, productionPrompt, storyboardNode)
          : null;
      if (promptNode) connect(storyboardNode, promptNode);
      for (const [type, id] of [
        ['image', selected?.imageAssetId || shot.imageAssetId],
        ['video', selected?.videoAssetId || shot.videoAssetId]
      ]) {
        const asset = source.assets.find((a) => a.id === id && a.type === type);
        if (!asset) continue;
        const mediaNode = place(type, id, asset.name);
        if (linkProduction) {
          if (type === 'image' && promptNode) connect(mediaNode, promptNode);
          else if (type === 'image') connect(storyboardNode, mediaNode);
          else connect(promptNode || storyboardNode, mediaNode);
        }
      }
      if (promptNode) {
        for (const refId of selected?.assetIds || []) {
          const demand = source.screenplay?.assets?.find((item) => item.id === refId);
          const image = source.assets.find(
            (item) => item.id === demand?.imageAssetId && item.type === 'image'
          );
          if (image) connect(place('image', image.id, image.name), promptNode);
        }
      }
    }
  }
  if (!added && !linked && !updated) return { project: source, added, linked, updated };
  const next = await api('canvas.save', {
    projectId: source.id,
    canvas: c,
    expectedRevision: source.revision
  });
  return { project: next, added, linked, updated };
}
async function seedCanvas(options) {
  await flushCanvas();
  const { project: next, added, linked, updated } = await saveCanvasSeed(project, options);
  if (!added && !linked && !updated) {
    toast('没有需要新加入画布的内容。');
    return;
  }
  if (route === 'video-canvas' && canvasView) await canvasView.updateProject(next);
  else {
    project = next;
    renderProjectSelect();
  }
  toast(
    linked
      ? `已带入 ${added} 个节点和 ${linked} 条连线`
      : added
        ? `已添加 ${added} 个内容节点`
        : `已更新 ${updated} 个分镜节点`
  );
}

async function openStoryboardProject(id, episodeId = '') {
  const account = () => window.SJAccess?.accountId?.() || null;
  const owner = account();
  return selectProject(id, 'video-canvas', async (item) => {
    if (account() !== owner) throw Error('账号已切换，请重新选择分镜。');
    if (!item?.shots?.length) throw Error('该作品尚无已保存分镜。');
    const seeded = await saveCanvasSeed(item, {
      storyboard: true,
      includeDocuments: false,
      episodeId
    });
    if (account() !== owner) throw Error('账号已切换，请重新选择分镜。');
    if (seeded.linked) toast(`已带入 ${seeded.added} 个分镜和素材节点、${seeded.linked} 条连线`);
    else if (seeded.added) toast(`已带入 ${seeded.added} 个分镜和素材节点`);
    else if (seeded.updated) toast(`已更新 ${seeded.updated} 个分镜节点`);
    return seeded.project;
  });
}
async function showHistory() {
  await flushDraft();
  await flushCanvas();
  const r = await api('project.history', { id: project.id });
  modal(
    '作品版本记录',
    `<div class="history-list">${r.history.map((h) => `<div class="history-row"><div>版本 ${h.revision} · ${esc(h.summary)}<small>${new Date(h.date || h.createdAt).toLocaleString('zh-CN')}</small></div><button type="button" data-restore="${h.revision}" ${h.revision === project.revision ? 'disabled' : ''}>恢复为新版本</button></div>`).join('')}</div>`,
    async () => {},
    '关闭'
  );
}
async function handleAction(a) {
  if (a === 'choose-project-video-tool' && project) return chooseVideoToolForProject(project.id);
  if (a === 'jump-video-projects') {
    const list = $('#video-projects');
    list?.focus({ preventScroll: true });
    list?.scrollIntoView({ block: 'start' });
    return;
  }
  if (a === 'refresh-home-notices') return refreshHomeNotices($('#main'), { manual: true });
  if (a === 'open-tutorial') {
    const tutorial = await window.studio?.openTutorial?.();
    if (!tutorial?.opened) {
      await navigate('manual');
      toast(
        tutorial?.unavailable
          ? '飞书文档暂时打不开，可先查看本机使用说明。'
          : '飞书教程准备中，可先查看本机使用说明。'
      );
    }
    return;
  }
  if (a === 'open-home-reference') {
    if (window.SJTeam && window.teamMaterials) return window.SJTeam.pick({ home: true });
    $('#home-reference-file')?.click();
    return;
  }
  if (a === 'open-home-assistant') {
    const team = window.SJTeam;
    const rawPrompt = $('#home-creation-prompt')?.value || '';
    const prompt =
      rawPrompt.trim() || (team?.homeDraft().files.length ? '请收下这份参考资料。' : '');
    if (!prompt) return;
    const epoch = team ? assistantAccountEpoch : null;
    const sourceSession = team ? await team.ensureHome() : null;
    const sameSession = () => {
      if (!sourceSession) return true;
      const current = team.scope();
      return (
        epoch === assistantAccountEpoch &&
        sourceSession.sessionId === current.sessionId &&
        sourceSession.accountId === current.accountId
      );
    };
    if (!sameSession() || ($('#home-creation-prompt')?.value || '') !== rawPrompt) return;
    const draft = homeDraftForAccount();
    const providerId = homeAssistantProviderId();
    if (!providerId) throw Error('请选择可用的创作模型，或在设置中连接自己的模型。');
    draft.text = rawPrompt;
    // The home surface now has a visible assistant. Only an actual tool action
    // changes pages; ordinary chat keeps its input and results in this context.
    if (homeDraftForAccount() !== draft) return;
    const provider = $('#assistant-provider');
    if (
      !Array.from(provider?.options || []).some(
        (option) => option.value === providerId && !option.disabled
      )
    )
      throw Error('所选模型当前不可用。已保留首页需求，请返回首页重新选择。');
    if (team) team.followHome();
    else {
      window.SJAssistantExecutionMode = draft.executionMode || 'agent';
      focusAssistant(prompt);
      if ($('#assistant-input').value !== prompt) return;
    }
    const accepted = await sendAssistant({
      expectedProviderId: providerId,
      expectedMessage: prompt,
      ...(team ? { expectedHomeDraft: rawPrompt } : {}),
      expectedSessionId: sourceSession?.sessionId,
      homeTeam: !!team
    });
    if (accepted && homeDraftForAccount() === draft && draft.text === rawPrompt && sameSession()) {
      draft.text = '';
      delete draft.pendingFirstText;
      if (team) {
        team.homeText('');
        team.bindHome();
      }
    }
    return;
  }
  if (a.startsWith('open-writing-result:'))
    return withUiLock(async () => {
      const parts = a.split(':');
      if (parts.length !== 3) throw Error('任务入口无效，请刷新任务列表。');
      const projectId = decodeURIComponent(parts[1]),
        id = decodeURIComponent(parts[2]);
      await flushPending();
      if (!project || project.id !== projectId)
        throw Error('作品已经切换，请在任务与结果页重新读取当前作品。');
      selectedWritingRun = { projectId, id };
      route = 'overview';
      render();
      await persistView();
    });
  if (a === 'resume-writing-draft') {
    if (!pendingWritingDraft) throw Error('本次打开期间没有待继续的创作要求。');
    return beginWriting(pendingWritingDraft.kind);
  }
  if (a === 'discard-writing-draft')
    return withUiLock(async () => {
      if (!confirm('确定放弃这份尚未建立作品的草稿吗？当前填写将被清空；点击“取消”继续填写。'))
        return;
      if (pendingWritingDraft) await beginWriting.persistence?.clear(pendingWritingDraft.kind);
      if (pendingWritingDraft && beginWriting.drafts)
        delete beginWriting.drafts[pendingWritingDraft.kind];
      pendingWritingDraft = null;
      render();
      toast('已放弃这份尚未提交的创作要求；没有删除作品。');
    });
  if (a === 'refresh-writing-results') return loadWritingResults(project?.id);
  if (a === 'refresh-media-results') return loadMediaResults(project?.id);
  if (a.startsWith('open-media-result:')) {
    const [, pid, id] = a.split(':').map(decodeURIComponent);
    if (!pid || !id || route !== 'exports' || project?.id !== pid) return;
    const result = await api('generation.get', { projectId: pid, id });
    if (route === 'exports' && project?.id === pid)
      return window.SJMediaUI.openTask(result.task || result);
    return;
  }
  if (a === 'open-internal-assistant')
    return withUiLock(async () => {
      await flushPending();
      if (!project)
        return focusAssistant(
          '我还不熟悉软件，请先了解我想做什么，补齐必要要求后帮我创建作品并启动对应流程。'
        );
      const picker = $('#assistant-project');
      if (picker) picker.value = project.id;
      if (typeof selectAssistantProject === 'function') selectAssistantProject(project.id);
      return focusAssistant(
        '请读取这部作品的实际资料和已有任务，告诉我当前进度、存在的问题，以及下一步应该做什么。先不要替我确认或采用。'
      );
    });
  if (a === 'continue') return navigate('overview');
  if (['projects', 'agent'].includes(a)) return navigate(a);
  return withUiLock(() => handleActionUnlocked(a));
}
async function handleActionUnlocked(a) {
  switch (a) {
    case 'setup-creation':
      return setupCreationChooser();
    case 'bind-source':
      return sourceWizard(project.type === 'video' ? 'video' : 'script', null, true);
    case 'project-settings':
      return projectSettingsModal();
    case 'project-context':
      return projectContextModal();
    case 'copy-mcp':
      return copyStudioText(mcpClientConfig());
    case 'copy-guide':
      return copyStudioText(agentOnboarding());
    case 'test-agent': {
      const c = await api('agent.catalog');
      $('#connection-result').innerHTML =
        '本机接口检查通过 · v' +
        esc(c.version) +
        '<small>' +
        c.commands.length +
        ' 项操作可发现；外接 Agent 是否已连接需在客户端确认。</small>';
      break;
    }
    case 'open-storyboard-canvas':
      await flushPending();
      await seedCanvas({ storyboard: true });
      route = 'video-canvas';
      render();
      await persistView();
      break;
    case 'new-video-canvas':
      return modal(
        '新建视频画布',
        input('name', '项目名称'),
        async (form) => {
          const name = String(form.get('name') || '').trim();
          if (!name) throw new Error('请填写项目名称。');
          const created = await api('project.create', {
            name,
            type: 'bundle',
            creation: { kind: 'video', videoFormat: 'short-film' },
            brief: 'AI短片创作画布'
          });
          await adoptNewProject(created, 'video-canvas');
        },
        '创建画布'
      );
    case 'new-project':
      return newProject();
    case 'continue':
      return navigate('overview');
    case 'projects':
    case 'agent':
      return navigate(a);
    case 'ask-assistant':
      await flushPending();
      return focusAssistant(
        `请读取当前作品，帮我完成${state.catalog.documents.find((d) => d.key === docKey)?.title || '当前环节'}。请先说明你的计划，再按我的要求操作。`
      );
    case 'request':
      return requestModal();
    case 'save':
      await flushDraft();
      toast('已保存');
      break;
    case 'template':
      if (!$('#document-editor')) break;
      $('#document-editor').value +=
        ($('#document-editor').value ? '\n\n' : '') +
        (template[docKey] || '【创作目标】\n\n【正文】\n\n【待讨论问题】\n');
      $('#document-editor').dispatchEvent(new Event('input'));
      break;
    case 'complete-stage':
      await flushDraft();
      project = await api('stage.complete', {
        projectId: project.id,
        stage: docKey,
        expectedRevision: project.revision
      });
      await flushPending();
      await updateState();
      render();
      toast('已记录环节完成');
      break;
    case 'new-shot':
      return shotModal();
    case 'new-character':
      return characterModal();
    case 'copy-storyboard':
      if (project.shots.length) {
        await copyStudioText(storyboardText(project));
      }
      break;
    case 'import-assets':
      return importAssets();
    case 'import-folder':
      return importFolder();
    case 'seed-canvas':
      return seedCanvas();
    case 'export-csv':
      return exportProject('csv');
    case 'export-txt':
      return exportProject('txt');
    case 'export-md':
      return exportProject('md');
    case 'export-html':
      return exportProject('html');
    case 'export-json':
      return exportProject('json');
    case 'export-bundle':
      return exportProject('bundle');
    case 'open-data':
    case 'open-exports':
      if (window.studio) await window.studio.openFolder(a === 'open-data' ? 'data' : 'exports');
      else toast(boot.dataDir || '请在桌面版打开');
      break;
    case 'save-theme':
      state.settings = await api('settings.save', { patch: { theme: $('#theme').value } });
      applyTheme();
      toast('主题已保存');
      break;
    case 'new-review':
      modal(
        '记录实际编辑意见',
        select(
          'stage',
          '环节',
          state.catalog.stages.filter((s) => s.key !== 'edit').map((s) => [s.key, s.title]),
          'topic'
        ) +
          input('editor', '实际审读者', '主编') +
          select(
            'verdict',
            '结论',
            [
              ['pass', '通过'],
              ['revise', '需修订'],
              ['pending', '未完成']
            ],
            'revise'
          ) +
          area('content', '完整意见、问题与裁决依据'),
        async (f) => {
          project = await api('review.save', {
            projectId: project.id,
            review: { ...Object.fromEntries(f), sourceHash: project.contentHash },
            expectedRevision: project.revision
          });
          await updateState();
          render();
        }
      );
      break;
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || uiBusy) return;
  try {
    if (b.hasAttribute('data-close-modal')) {
      $('#modal').close();
      return;
    }
    if (b.dataset.projectDelete) return await deleteProject(b.dataset.projectDelete);
    if (b.dataset.projectRename) return await renameWork(b.dataset.projectRename);
    if (b.dataset.projectPurge) return await purgeProject(b.dataset.projectPurge);
    if (b.hasAttribute('data-project-purge-all')) return purgeAllProjects();
    if (b.dataset.projectRecover)
      return await withUiLock(() => recoverProject(b.dataset.projectRecover));
    if (b.hasAttribute('data-jianying-open'))
      return await openVideoJianying(
        b.dataset.jianyingProject || '',
        b.dataset.jianyingResult || ''
      );
    if (b.hasAttribute('data-assistant-configure')) return await openAssistantModelSettings();
    if (b.hasAttribute('data-assistant-return')) return await returnToAssistant();
    if (
      b.dataset.route === 'home' &&
      route === 'home' &&
      $('#home-creation-prompt') &&
      b.closest('#nav')
    ) {
      $('#main').scrollTop = 0;
      return;
    }
    if (b.dataset.route) return await navigate(b.dataset.route);
    if (b.dataset.editSourceProject) return chooseVideoToolForProject(b.dataset.editSourceProject);
    if (b.dataset.storyboardProject)
      return await openStoryboardProject(b.dataset.storyboardProject);
    if (b.dataset.projectRoute === 'video-edit' && b.dataset.project)
      return chooseVideoToolForProject(b.dataset.project);
    if (b.dataset.project) {
      const item = state.projects.find((p) => p.id === b.dataset.project);
      return await selectProject(
        b.dataset.project,
        b.dataset.projectRoute ||
          (item?.interactiveDrama
            ? 'interactive-story'
            : ['script', 'video'].includes(item?.type)
              ? 'script'
              : 'overview')
      );
    }
    if (b.dataset.action) return await handleAction(b.dataset.action);
    if (b.dataset.requestRead)
      return await withUiLock(() => readAgentRequest(b.dataset.requestRead));
    if (
      ![
        'shotEdit',
        'shotRemove',
        'characterEdit',
        'characterVoice',
        'requestCancel',
        'restore'
      ].some((k) => b.dataset[k])
    )
      return;
    return await withUiLock(async () => {
      if (b.dataset.shotEdit) return shotModal(b.dataset.shotEdit);
      if (b.dataset.shotRemove) {
        project = await api('shot.remove', {
          projectId: project.id,
          shotId: b.dataset.shotRemove,
          expectedRevision: project.revision
        });
        await updateState();
        return render();
      }
      if (b.dataset.characterVoice) return openCharacterVoice(b.dataset.characterVoice);
      if (b.dataset.characterEdit) return characterModal(b.dataset.characterEdit);
      if (b.dataset.requestCancel) {
        await api('request.cancel', { id: b.dataset.requestCancel });
        await updateState();
        return render();
      }
      if (b.dataset.restore) {
        await flushPending();
        project = await api('project.restore', {
          id: project.id,
          revision: Number(b.dataset.restore),
          expectedRevision: project.revision
        });
        $('#modal').close();
        await updateState();
        render();
        toast('已恢复为新版本，原历史仍保留');
      }
    });
  } catch (err) {
    fail(err);
  }
});
$('#new-project').onclick = () => withUiLock(newProject).catch(fail);
$('#project-select').onchange = (e) => selectProject(e.target.value).catch(fail);
$('#history-btn').onclick = () => withUiLock(showHistory).catch(fail);
$('#rename-project').onclick = () => withUiLock(projectSettingsModal).catch(fail);
$('#import-project')?.addEventListener('click', () => importProject().catch(fail));
$('#modal').addEventListener('cancel', (e) => {
  if (uiBusy) e.preventDefault();
});
function canCloseDesktopWindow() {
  return !(
    uiBusy ||
    beginWriting.view?.pending ||
    hasUnsavedState(true) ||
    (beginWriting.persistence
      ? beginWriting.persistence.hasUnsaved()
      : pendingWritingDraft || Object.keys(beginWriting.drafts || {}).length)
  );
}
let desktopClosePreparation;
function prepareDesktopWindowClose() {
  desktopClosePreparation ||= flushDesktopWindowClose().finally(() => {
    desktopClosePreparation = null;
  });
  return desktopClosePreparation;
}
async function flushDesktopWindowClose() {
  try {
    const waitUntil = Date.now() + 20000;
    while (
      uiBusy ||
      beginWriting.view?.pending ||
      (typeof assistantSendPreparing !== 'undefined' && assistantSendPreparing) ||
      (typeof assistantSubmitting !== 'undefined' && assistantSubmitting) ||
      (typeof assistantSessionBusy !== 'undefined' && assistantSessionBusy) ||
      window.SJTeam?.isSwitching?.() ||
      longWorkbenchView?.isSavingDraft?.() ||
      screenplayView?.isSubmitting?.()
    ) {
      if (Date.now() >= waitUntil) throw new Error('提交还在处理中，请稍后再关闭。');
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    const body = document.body;
    const wasInert = body.inert;
    body.inert = true;
    try {
      await flushPending({ forDesktopClose: true });
      await window.SJNovelTopic?.flushDraft?.($('#main'));
      await flushHomeDraftForClose();
      await flushAssistantDraftsForClose();
      if (!canCloseDesktopWindow()) throw new Error('仍有草稿尚未保存，请重试关闭。');
    } finally {
      body.inert = wasInert;
    }
    return true;
  } catch (error) {
    toast(`关闭前保存遇到问题。${error?.message || '请检查当前草稿后重试。'}`, true);
    return false;
  }
}
window.addEventListener('beforeunload', (e) => {
  if (!canCloseDesktopWindow()) {
    e.preventDefault();
    e.returnValue = pendingWritingDraft
      ? '创作要求尚未保存完成，请等保存完成后关闭。'
      : '还有未保存的内容。';
  }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    withUiLock(async () => {
      await flushPending();
      toast('已保存');
    }).catch(fail);
  }
});
function syncStatus(message) {
  let element = $('#background-sync-status');
  if (!element && message) {
    element = document.createElement('p');
    element.id = 'background-sync-status';
    element.setAttribute('role', 'status');
    element.className = 'status-error';
    document.querySelector('.topbar')?.append(element);
  }
  if (element) {
    element.textContent = message || '';
    element.hidden = !message;
  }
}
async function poll() {
  const busy = () =>
    uiBusy ||
    hasUnsavedState() ||
    Boolean(beginWriting.view && !beginWriting.view.closed) ||
    Boolean(document.querySelector('dialog[open]'));
  if (pollBusy || document.hidden || document.documentElement?.dataset?.desktopSession === 'login' || busy()) return;
  pollBusy = true;
  const oldId = project?.id,
    oldRoute = route,
    oldRevision = project?.revision,
    oldEpoch = navigationEpoch,
    oldAccount = String(window.SJAccess?.accountId?.() ?? 'guest');
  const independentPage =
    interactiveView ||
    intelligenceView ||
    ['settings', 'membership'].includes(oldRoute);
  const viewIsCurrent = () =>
    !busy() &&
    oldAccount === String(window.SJAccess?.accountId?.() ?? 'guest') &&
    navigationEpoch === oldEpoch &&
    project?.id === oldId &&
    route === oldRoute &&
    project?.revision === oldRevision;
  try {
    const next = await api('app.state');
    syncStatus('');
    if (!viewIsCurrent()) return;
    const changed = JSON.stringify(next.requests) !== JSON.stringify(state.requests);
    const projectsChanged = JSON.stringify(next.projects) !== JSON.stringify(state.projects);
    const trashChanged =
      route === 'projects' &&
      (JSON.stringify(next.trashedProjects) !== JSON.stringify(state.trashedProjects) ||
        JSON.stringify(next.trashCleanup?.errors) !== JSON.stringify(state.trashCleanup?.errors));
    state = next;
    const latest = project && state.projects.find((p) => p.id === oldId);
    if (project && !latest) {
      if (independentPage) {
        project = null;
        (window.SJLocalStorage || localStorage).removeItem('shengjiang.lastProject');
        renderProjectSelect();
        if (typeof syncAssistantChrome === 'function') syncAssistantChrome(route);
        await persistView();
      } else await selectProject(null, 'projects');
      toast('这部作品已不在当前作品列表。');
      return;
    }
    if (projectsChanged) renderProjectSelect();
    if (latest && latest.revision > oldRevision) {
      const fresh = await api('project.get', { id: oldId });
      if (!viewIsCurrent() || fresh?.id !== oldId || !Number.isSafeInteger(fresh.revision)) return;
      if (fresh.revision <= oldRevision) return;
      if (oldRoute === 'video-canvas' && canvasView) {
        await canvasView.updateProject(fresh);
      } else if (screenplayView?.syncProject) {
        await screenplayView.syncProject(fresh);
      } else {
        project = fresh;
        renderProjectSelect();
        if (!independentPage) render();
        toast('已同步 Agent 的项目更新');
      }
    } else if (
      trashChanged ||
      (changed && ['agent', 'exports'].includes(route)) ||
      (projectsChanged && ['home', 'projects', 'integrations', ...startRoutes].includes(route))
    )
      render();
    else if (route === 'exports' && project) {
      void loadWritingResults(project.id);
      void loadMediaResults(project.id);
    }
  } catch (error) {
    syncStatus(
      '进度暂未同步，当前显示的是上次保存状态：' +
        (error?.message || '连接暂时中断') +
        '。软件会自动重新读取，已有编辑保留。'
    );
  } finally {
    pollBusy = false;
  }
}
window.addEventListener('sj-assistant-video-result', (event) => {
  const detail = event.detail || {};
  if (
    !detail.resultId ||
    detail.projectId !== project?.id ||
    detail.accountId !== String(window.SJAccess?.accountId?.() ?? 'guest') ||
    hasUnsavedState()
  )
    return;
  // The existing sync path checks the account, navigation epoch, current project
  // and unsaved editor state again after each await before adopting a snapshot.
  void poll();
});
async function prepareDesktopUpdate() {
  if (document.querySelector('dialog[open]:not(.update-dialog)'))
    throw new Error('请先关闭当前编辑窗口，再安装更新。');
  if (!(await prepareDesktopWindowClose()))
    throw new Error('关闭前保存未完成，请处理页面上的保存提示后再安装。');
}
function showDesktopSignIn(status) {
  const root = document.documentElement;
  if (root.dataset.desktopSession === 'login') return;
  root.dataset.desktopSession = 'login';
  if (typeof stopHomeCalendarClock === 'function') stopHomeCalendarClock();
  for (const dialog of document.querySelectorAll('dialog[open]:not(.update-dialog)')) dialog.close();
  const entry = document.getElementById('desktop-auth');
  void window.SJMembershipUI.render(entry, {
    command: api,
    initialStatus: { loggedIn: false, error: status?.error },
    // Native account switches replace the entire renderer with the new account's workspace.
    onSignedIn: () => { if (!window.studio) location.reload(); }
  });
}
async function init() {
  if (window.studio) boot = await window.studio.bootstrap();
  else {
    const params = new URLSearchParams(location.hash.slice(1));
    boot = {
      baseUrl: location.origin,
      token: params.get('token') || sessionStorage.getItem('sj-token'),
      dataDir: '浏览器测试实例',
      discoveryPath: '当前测试实例的 agent-connection.json'
    };
    if (boot.token) sessionStorage.setItem('sj-token', boot.token);
    history.replaceState({}, '', location.pathname);
    if (!boot.token) throw new Error('此页面需要本机连接凭据。请从桌面应用打开。');
  }
  if (!boot.mediaToken) {
    const access = await fetch(boot.baseUrl + '/api/media-access', {
      headers: { Authorization: 'Bearer ' + boot.token }
    });
    if (!access.ok) throw new Error('媒体访问凭据未能读取，请重新打开软件。');
    boot.mediaToken = (await access.json()).mediaToken;
  }
  window.SJActivation?.configure(api);
  document.addEventListener('error', (event) => {
    const image = event.target;
    if (!image?.matches?.('img[src="assets/admin-contact.png"]')) return;
    const message = document.createElement('p');
    message.textContent = '联系二维码暂未提供。';
    image.replaceWith(message);
  }, true);
  window.SJCanvasInspector?.configure({ command: api });
  window.SJWritingUI?.configure({ command: api, onError: fail });
  window.SJCanvasTools?.configure({
    command: api,
    assetUrl: (id, pid) =>
      boot.baseUrl + '/assets/' + pid + '/' + id + '?key=' + encodeURIComponent(boot.mediaToken),
    onError: fail
  });
  window.SJMediaUI?.configure({
    command: api,
    assetUrl: (id, pid) =>
      boot.baseUrl +
      '/assets/' +
      (pid || project?.id) +
      '/' +
      id +
      '?key=' +
      encodeURIComponent(boot.mediaToken),
    onProjectChanged: refreshMediaProject,
    onError: fail
  });
  await updateState();
  const session = await window.SJAccess?.configure({ command: api });
  if (document.documentElement?.dataset?.desktopSession === 'pending') {
    window.addEventListener('sj-access-changed', ({ detail }) => {
      if (!detail.loggedIn || !detail.accountId) showDesktopSignIn();
    });
    if (!session?.loggedIn || !session.user?.id) showDesktopSignIn(session);
    else document.documentElement.dataset.desktopSession = 'ready';
  }
  const last =
    state.view && Object.hasOwn(state.view, 'projectId')
      ? state.view.projectId
      : (window.SJLocalStorage || localStorage).getItem('shengjiang.lastProject');
  if (last && state.projects.some((p) => p.id === last))
    project = await api('project.get', { id: last });
  route = restoredDesktopRoute(state.view?.route);
  if (document.documentElement?.dataset?.desktopSession !== 'login') {
    renderProjectSelect();
    render();
  }
  setInterval(poll, 4000);
  if (window.SJPreferenceError) notice(window.SJPreferenceError);
  const startupUpdates = window.SJUpdates?.mount({
    command: api,
    desktop: !!boot.desktop,
    checkOnly: !!boot.developerEdition,
    notify: toast,
    beforeInstall: prepareDesktopUpdate
  });
  void (startupUpdates?.startupReleased || Promise.resolve())
    .then(() => window.SJActivation?.show())
    .catch(() => {});
}
async function beginWriting(kind, prepared = {}) {
  if (kind === 'article') throw Error('文章创作已移除，已有文章仍可查看和导出。');
  const draftAccount = () => window.SJAccess?.accountId?.() || null;
  const loadingOwner = draftAccount();
  if (!beginWriting.persistence && window.SJWritingDrafts)
    beginWriting.persistence = window.SJWritingDrafts.create({
      command: (command, args) => api(command, args, () => args.accountId === draftAccount()),
      account: draftAccount,
      onState: (draftKind, value) => {
        const view = beginWriting.view;
        if (view?.draftKind === draftKind && view.owner === draftAccount()) {
          view.draftStatus.textContent = value.error
            ? '草稿未保存：' + value.error
            : value.dirty || value.saving
              ? '正在保存创作要求…'
              : value.draft
                ? '创作要求已保存到本机，下次打开可继续。'
                : '填写后自动保存到本机。';
          view.draftStatus.classList.toggle('wr-error', !!value.error);
          view.draftRetry.hidden = !value.error;
        } else if (value.error) notice('创作草稿尚未保存：' + value.error);
      }
    });
  if (beginWriting.persistence) {
    const restoredDraft = await beginWriting.persistence.load(kind);
    if (
      loadingOwner !== draftAccount() ||
      (prepared.inlineRoot && !prepared.inlineRoot.isConnected)
    )
      return;
    if (restoredDraft && !beginWriting.drafts?.[kind]) {
      const record = { kind, draft: restoredDraft, owner: loadingOwner };
      (beginWriting.drafts ||= {})[kind] = record;
      pendingWritingDraft = record;
    }
  }
  const hasSameKindDraft = () =>
    !!(beginWriting.drafts?.[kind] || pendingWritingDraft?.kind === kind);
  const hasPreparedInput = prepared.idea !== undefined || Boolean(prepared.assistantHandoff);
  if (!prepared.inlineRoot && typeof navigate === 'function' && typeof route !== 'undefined') {
    if (prepared.isTopicCurrent && !prepared.isTopicCurrent())
      throw Error('页面或账号已切换，请重新选择选题。');
    if (hasPreparedInput && hasSameKindDraft())
      throw Error('还有一份尚未提交的创作要求，请先继续或明确放弃，再带入本轮要求。');
    if (uiBusy || beginWriting.view?.pending)
      throw Error('当前正在保存或建立作品，请稍候再打开创作表单。');
    const entry = {
      kind,
      prepared: {
        ...prepared,
        isTopicCurrent: prepared.assistantHandoff ? prepared.isTopicCurrent : undefined,
        expectedAccount: window.SJAccess?.accountId?.() || null
      }
    };
    beginWriting.prepared = entry;
    try {
      await navigate(kind === 'long' ? 'long-start' : 'short-start');
      if (beginWriting.prepared === entry) return;
      return beginWriting.opening;
    } finally {
      if (beginWriting.prepared === entry) delete beginWriting.prepared;
    }
  }
  const assertAvailable = () => {
    if (
      Object.hasOwn(prepared, 'expectedAccount') &&
      prepared.expectedAccount !== (window.SJAccess?.accountId?.() || null)
    )
      throw Error('账号已切换，请重新选择创作入口。');
    if (prepared.isTopicCurrent && !prepared.isTopicCurrent())
      throw Error('页面或账号已切换，请重新选择选题。');
    if (hasPreparedInput && hasSameKindDraft() && !prepared.inlineRoot)
      throw Error('还有一份尚未提交的创作要求，请先继续或明确放弃，再带入本轮要求。');
    if (prepared.topicPlan && document.querySelector('.wr-start-dialog[open]'))
      throw Error('请先完成或关闭正在填写的创作表单，再带入新选题。');
  };
  assertAvailable();
  await flushPending();
  assertAvailable();
  if (prepared.inlineRoot && !prepared.inlineRoot.isConnected) return;
  const account = () => window.SJAccess?.accountId?.() || null;
  const owner = account();
  const cached = beginWriting.drafts?.[kind];
  const saved =
    cached?.owner === owner
      ? cached
      : pendingWritingDraft?.kind === kind && pendingWritingDraft.owner === owner
        ? pendingWritingDraft
        : null;
  const topicOwner =
    prepared.topicPlan || prepared.inlineRoot ? () => owner === account() : saved?.topicOwner;
  let startView;
  const canAdopt = () =>
    owner === account() &&
    (!prepared.inlineRoot || (startView && startView === beginWriting.view && !startView.closed));
  const assistantHandoffId = prepared.assistantHandoff?.id || saved?.draft.assistantHandoffId;
  const preserve = (draft) => {
    if (topicOwner?.() === false) return;
    if (assistantHandoffId) draft = { ...draft, assistantHandoffId };
    const record = { kind, draft: clone(draft), owner, ...(topicOwner ? { topicOwner } : {}) };
    (beginWriting.drafts ||= {})[kind] = record;
    pendingWritingDraft = record;
    beginWriting.persistence?.set(kind, draft);
  };
  const bodyTargetWords = prepared.bodyTargetWords ?? prepared.assistantHandoff?.bodyTargetWords;
  return window.SJWritingUI.openStart({
    kind,
    ...(assistantHandoffId ? { assistantHandoffId } : {}),
    ...(typeof prepared.name === 'string' ? { name: prepared.name } : {}),
    ...(typeof prepared.idea === 'string' ? { idea: prepared.idea } : {}),
    ...(bodyTargetWords
      ? { bodyTargetWords, bodyMaximumWords: prepared.assistantHandoff?.bodyMaximumWords }
      : {}),
    ...(prepared.assistantHandoff?.reference
      ? { reference: prepared.assistantHandoff.reference }
      : {}),
    ...(prepared.assistantHandoff?.research
      ? { research: prepared.assistantHandoff.research }
      : {}),
    ...(typeof prepared.requirements === 'string' ? { requirements: prepared.requirements } : {}),
    ...(typeof prepared.referenceLink === 'string'
      ? { referenceLink: prepared.referenceLink }
      : {}),
    ...(prepared.topicPlan ? { topicPlan: prepared.topicPlan } : {}),
    ...(topicOwner ? { topicOwner } : {}),
    ...(saved ? { draft: clone(saved.draft) } : {}),
    ...(prepared.inlineRoot
      ? {
          page: {
            root: prepared.inlineRoot,
            keepDraft: Boolean(
              saved ||
                prepared.name ||
                prepared.idea ||
                prepared.requirements ||
                prepared.topicPlan ||
                prepared.referenceLink ||
                prepared.assistantHandoff
            ),
            onHistory: async () => {
              worksView.type = 'short';
              worksView.query = '';
              await navigate('projects');
            },
            onResumeTask: async (run) => {
              if (!canAdopt()) return;
              await beginWriting.persistence?.flush();
              if (!canAdopt()) return;
              const p = await api('project.get', { id: run.projectId }, canAdopt);
              if (!canAdopt()) return;
              selectedWritingRun = { projectId: p.id, id: run.id };
              await adoptNewProject(p, run.input?.kind === 'long' ? 'long-workbench' : 'overview', {
                canAdopt
              });
            },
            onMount: (view) => {
              startView = view;
              beginWriting.view = view;
              view.owner = owner;
              if (beginWriting.persistence) {
                view.draftKind = kind;
                view.draftStatus = document.createElement('p');
                view.draftStatus.className = 'wr-hint';
                view.draftStatus.setAttribute('role', 'status');
                view.draftStatus.dataset.writingDraftStatus = 'true';
                const value = beginWriting.persistence.getState(kind);
                view.draftStatus.textContent = value.error
                  ? '草稿未保存：' + value.error
                  : value.dirty || value.saving
                    ? '正在保存创作要求…'
                    : saved
                      ? '已恢复本机草稿，填写后自动保存。'
                      : '填写后自动保存到本机。';
                view.draftRetry = document.createElement('button');
                view.draftRetry.type = 'button';
                view.draftRetry.textContent = '重试保存草稿';
                view.draftRetry.hidden = !value.error;
                view.draftRetry.onclick = () => void beginWriting.persistence.flush().catch(fail);
                view.head.after(view.draftStatus, view.draftRetry);
              }
            },
            onPreserve: preserve,
            onCancel: () => {
              if (topicOwner?.() !== false && route === kind + '-start')
                void navigate('projects')
                  .then(() => toast('草稿已放弃，已有作品保持不变'))
                  .catch(fail);
            }
          }
        }
      : {}),
    onBeforeStart: async () => {
      await beginWriting.persistence?.flush();
      if (!canAdopt()) throw Error('页面或账号已切换，未建立作品。');
    },
    onConfigureModels: async (value) => {
      if (topicOwner?.() === false) throw Error('账号已切换，请重新选择选题。');
      if (!value || !['short', 'long'].includes(value.kind) || !value.draft)
        throw Error('未能保留这份创作要求，请先复制内容再配置模型。');
      preserve(value.draft);
      await navigate('settings');
    },
    onDiscardDraft: () => {
      if (topicOwner?.() === false) return;
      if (!pendingWritingDraft || pendingWritingDraft.kind === kind) pendingWritingDraft = null;
      if (beginWriting.drafts) delete beginWriting.drafts[kind];
      void beginWriting.persistence?.clear(kind).catch(fail);
      if (route === 'settings') render();
    },
    onCreated: async (run) => {
      if (!canAdopt()) return;
      const p = await api('project.get', { id: run.projectId }, canAdopt);
      if (!canAdopt()) return;
      await adoptNewProject(p, run.input?.kind === 'long' ? 'long-workbench' : 'overview', {
        writingCompletion: startView,
        canAdopt,
        onAdopted: () => {
          if (pendingWritingDraft?.kind === kind) pendingWritingDraft = null;
          if (beginWriting.drafts) delete beginWriting.drafts[kind];
          void beginWriting.persistence?.clear(kind).catch(fail);
        }
      });
    }
  });
}
async function openAssistantWritingHandoff(handoff) {
  const owner = handoff?.projectId;
  const workspace =
    owner === null && ['short', 'long'].includes(handoff.kind) && handoff.mode === 'new';
  const scope = assistantScope(),
    scopeEpoch = assistantScopeEpoch,
    account = assistantAccount(),
    accountEpoch = assistantAccountEpoch;
  const current = () =>
    assistantScope() === scope &&
    assistantScopeEpoch === scopeEpoch &&
    assistantAccount() === account &&
    assistantAccountEpoch === accountEpoch &&
    (workspace
      ? !assistantProject
      : !!owner && project?.id === owner && assistantProject === owner);
  if (!current()) throw Error('会话已经切换，请重新打开创作入口。');
  await flushPending();
  if (!current()) throw Error('读取入口期间会话已经切换。');
  const chat = await api('assistant.chat.get', assistantBinding());
  if (!current()) throw Error('读取入口期间会话已经切换。');
  const run = (chat.runs || []).find((r) => r.id === handoff.chatRunId && r.projectId === owner),
    saved = run?.writingHandoff;
  if (
    !saved ||
    saved.id !== handoff.id ||
    saved.schema !== 'shengjiang.writing-handoff.v1' ||
    saved.projectId !== owner ||
    saved.kind !== handoff.kind ||
    saved.mode !== handoff.mode ||
    !['short', 'long', 'article'].includes(saved.kind) ||
    typeof saved.message !== 'string' ||
    (saved.mode === 'new' && saved.kind === 'short'
      ? typeof (saved.idea ?? saved.message) !== 'string' ||
        (saved.idea ?? saved.message).length > 20000
      : saved.message.length > 20000)
  )
    throw Error('创作入口已失效或内容变化，请刷新助手后重新打开。');
  if (
    !(chat.messages || []).some(
      (m) => m.role === 'user' && m.id === saved.sourceMessageId && m.runId === saved.chatRunId
    )
  )
    throw Error('未找到本轮原始用户要求，未采用模型另写的内容。');
  if (saved.mode === 'new')
    return beginWriting(saved.kind, {
      idea: saved.idea ?? saved.message,
      assistantHandoff: saved,
      isTopicCurrent: current
    });
  if (saved.mode !== 'existing' || typeof saved.writingRunId !== 'string')
    throw Error('创作任务入口不完整，请重新读取。');
  const task = await api('writing.get', { projectId: owner, id: saved.writingRunId });
  if (!current() || task.projectId !== owner || task.id !== saved.writingRunId)
    throw Error('任务不属于当前作品，未打开或执行。');
  selectedWritingRun = { projectId: owner, id: task.id, initialFeedback: saved.message };
  route = saved.kind === 'long' ? 'long-workbench' : 'overview';
  render();
  if (saved.kind === 'long') void focusLongAssistant(saved.message).catch(assistantError);
  await persistView();
}
async function openAssistantWritingFeedback(feedback) {
  const owner = feedback?.projectId;
  const scope = assistantScope();
  const epoch = assistantScopeEpoch;
  const current = () =>
    project?.id === owner &&
    assistantProject === owner &&
    assistantScope() === scope &&
    assistantScopeEpoch === epoch;
  if (
    !owner ||
    project?.id !== owner ||
    (typeof assistantProject !== 'undefined' && assistantProject !== owner)
  )
    throw Error('作品已经切换，请在对应作品打开反馈任务。');
  await flushPending();
  const chat = await api('assistant.chat.get', assistantBinding());
  if (!current()) throw Error('读取反馈期间作品已经切换。');
  const run = (chat.runs || []).find((r) => r.id === feedback.chatRunId && r.projectId === owner),
    saved = run?.writingFeedback;
  if (
    !saved ||
    saved.schema !== 'shengjiang.writing-feedback.v1' ||
    saved.id !== feedback.id ||
    saved.status !== 'accepted' ||
    saved.projectId !== owner ||
    !(chat.messages || []).some(
      (m) => m.id === saved.sourceMessageId && m.role === 'user' && m.runId === saved.chatRunId
    )
  )
    throw Error('未找到这次反馈的有效提交回执，请重新读取。');
  const task = await api('writing.get', { projectId: owner, id: saved.writingRunId });
  if (!current() || task.projectId !== owner || task.id !== saved.writingRunId)
    throw Error('反馈任务不属于当前作品，未打开或执行。');
  selectedWritingRun = { projectId: owner, id: task.id };
  route = (task.kind || task.input?.kind) === 'long' ? 'long-workbench' : 'overview';
  render();
  await persistView();
}
function mountWritingOverview() {
  const kind = project.creation?.kind || project.type;
  if (!['short', 'long', 'article'].includes(kind) || !window.SJWritingUI) return;
  const container = document.createElement('section');
  container.className = 'panel';
  container.id = 'writing-workflow';
  $('#main').prepend(container);
  const selected = selectedWritingRun?.projectId === project.id ? selectedWritingRun : null;
  writingView = mountProjectWritingWorkflow(container, {
    runId: selected?.id,
    initialFeedback: selected?.initialFeedback
  });
  if (selected) delete selected.initialFeedback;
}
function mountProjectWritingWorkflow(
  container,
  { runId, initialFeedback, onUpdated, onRunChanged, embeddedLongform }
) {
  const kind = project.creation?.kind || project.type;
  const ownerId = project.id;
  return window.SJWritingUI.mount(container, {
    project: clone(project),
    runId,
    initialFeedback,
    onRunChanged,
    embeddedLongform,
    onStart: () => beginWriting(kind),
    onOpenModelSettings: async (value) => {
      if (project?.id !== ownerId || value.projectId !== ownerId) return;
      selectedWritingRun = {
        projectId: ownerId,
        id: value.id,
        initialFeedback: value.initialFeedback
      };
      await navigate('settings');
    },
    onProjectChanged: async (p) => {
      if (project?.id !== ownerId || p?.id !== ownerId) return;
      onUpdated?.(p);
      if (!acceptProjectSnapshot(p, ownerId)) return;
      await updateState();
    }
  });
}

function renderRanking(kind) {
  const main = $('#main');
  main.innerHTML = '';
  const view = window.SJRankingUI;
  if (!view) {
    main.innerHTML = empty('情报工作区尚未载入', '请重新打开软件；已有资料仍保存在本机。');
    return;
  }
  const market = kind === 'media' ? currentAssistantMarketReview('hot-rankings') : null;
  const ranking = market ? document.createElement('div') : main;
  if (market) {
    main.append(window.SJNovelTopic.marketReviewPanel(market, { navigate }), ranking);
  }
  intelligenceView = view.mount(
    ranking,
    {
      command: api,
      useCollectedOnly: !!market,
      openProject: (id) => selectProject(id, 'overview'),
      onStartWriting: (prepared) => beginWriting(prepared.kind, prepared)
    },
    kind
  );
}
function captureAssistantNavigationContext() {
  return { epoch: navigationEpoch, route, projectId: project?.id || null };
}
function matchesAssistantNavigationContext(expected) {
  return (
    !!expected &&
    expected.epoch === navigationEpoch &&
    expected.route === route &&
    expected.projectId === (project?.id || null)
  );
}
let assistantMarketView = null;
function currentAssistantMarketReview(target) {
  return assistantMarketView?.target === target && assistantMarketView.isCurrent()
    ? assistantMarketView.review
    : null;
}
async function openAssistantMarketReview(review, isCurrent, expected) {
  if (
    !['short', 'long', 'media'].includes(review?.mode) ||
    (!review.candidates?.length && (!review.topicJobId || review.mode === 'media'))
  )
    return false;
  if (uiBusy || !isCurrent() || (expected && !matchesAssistantNavigationContext(expected)))
    return false;
  return withUiLock(async () => {
    await flushPending({ allowDraftLeave: true });
    if (
      !isCurrent() ||
      (expected && !matchesAssistantNavigationContext(expected)) ||
      hasUnsavedState() ||
      beginWriting.view?.pending
    )
      return false;
    if (review.topicJobId) {
      const job = await api('novel.topic.get', { id: review.topicJobId }, isCurrent);
      if (
        !isCurrent() ||
        (expected && !matchesAssistantNavigationContext(expected)) ||
        hasUnsavedState() ||
        beginWriting.view?.pending
      )
        return false;
      if (
        job?.id !== review.topicJobId ||
        job.status !== 'complete' ||
        job.input?.mode !== review.mode ||
        job.candidates?.length !== 7
      )
        throw Error('这次保存的完整选题暂时读不到，请重新查看本轮选题。');
      review = { ...review, topicJob: job };
    }
    const target = review.mode === 'media' ? 'hot-rankings' : 'novel-start';
    assistantMarketView = { target, review, isCurrent };
    navigationEpoch++;
    route = target;
    notice('');
    render();
    $('#main').scrollTop = 0;
    if (!expected || review.topicJob)
      $('#main [data-topic-handoff], #main [data-market-review]')?.scrollIntoView({
        block: 'start'
      });
    await persistView();
    return true;
  });
}
window.openAssistantMarketReview = openAssistantMarketReview;
function discardStaleAssistantMarketReview() {
  if (assistantMarketView && !assistantMarketView.isCurrent()) {
    assistantMarketView = null;
    document.querySelector('[data-market-review]')?.remove();
  }
}
window.addEventListener('sj-assistant-session-changed', discardStaleAssistantMarketReview);
window.addEventListener('sj-access-changed', discardStaleAssistantMarketReview);
window.captureAssistantNavigationContext = captureAssistantNavigationContext;
window.SJAgentNavigate = async (key) => {
  if (key === 'research') key = 'home';
  if (!isKnownRoute(key)) throw Error('助手请求打开的页面不存在。');
  if (['overview', 'long-workbench'].includes(key) && !project)
    throw Error('助手需要先绑定作品，才能打开这个页面。');
  if (route === key) return true;
  await navigate(key);
  if (route !== key) throw Error('当前有未完成的操作，暂时不能切换页面。');
  return true;
};
async function openAssistantCreatedWork(args = {}, expectedNavigation = null) {
  const owner = args.projectId;
  if (typeof owner !== 'string' || !owner) throw Error('没有找到助手建立的作品。');
  if (expectedNavigation && !matchesAssistantNavigationContext(expectedNavigation)) return false;
  return withUiLock(async () => {
    await flushPending();
    if (expectedNavigation && !matchesAssistantNavigationContext(expectedNavigation)) return false;
    const created = await api('project.get', { id: owner });
    if (expectedNavigation && !matchesAssistantNavigationContext(expectedNavigation)) return false;
    let selected = null;
    if (args.writingRunId) {
      const run = await api('writing.get', { projectId: owner, id: args.writingRunId });
      if (run.projectId !== owner) throw Error('创作任务与作品不一致，未切换当前编辑。');
      selected = { id: run.id, projectId: owner };
    }
    await flushPending();
    if (expectedNavigation && !matchesAssistantNavigationContext(expectedNavigation)) return false;
    if (selected) selectedWritingRun = selected;
    await adoptNewProject(created);
    return true;
  });
}
window.openAssistantCreatedWork = openAssistantCreatedWork;
window.addEventListener('sj-assistant-work-created', (event) => {
  const args = event.detail || {},
    context = args.navigationContext;
  if (
    context &&
    matchesAssistantNavigationContext(context) &&
    !project &&
    !hasUnsavedState() &&
    !uiBusy &&
    (typeof assistantProject === 'undefined' ||
      !assistantProject ||
      assistantProject === 'workspace')
  )
    void openAssistantCreatedWork(args, context).catch(fail);
  else toast('助手已建立创作任务，可在右侧点击查看。');
});

init().catch((e) => {
  const entry = document.getElementById('desktop-auth');
  if (document.documentElement.dataset.desktopSession === 'pending') {
    entry.innerHTML = `<div class="membership-page"><h2>墨鲤暂时无法连接</h2><p>${esc(e.message)}</p><button type="button" data-access-view>重新打开</button></div>`;
    entry.querySelector('button').onclick = () => location.reload();
  }
  $('#main').innerHTML = empty('暂时无法连接 REIGNIX', esc(e.message));
  saved('连接失败');
});
