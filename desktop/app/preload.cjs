const { contextBridge, ipcRenderer } = require('electron');

// This runs before the page scripts, including on a slow or hidden first load.
// The shell's nav and main start empty in index.html and are populated by the UI.
const firstView = new MutationObserver(() => {
  if (!document.querySelector('html:not([data-desktop-session=pending]):not([data-desktop-session=login]) #main > *, html:not([data-desktop-session=pending]):not([data-desktop-session=login]) #nav > *, #desktop-auth .membership-page, dialog[open]')) return;
  firstView.disconnect();
  ipcRenderer.send('desktop-first-view');
});
firstView.observe(document, { childList: true, subtree: true, attributeFilter: ['open'] });

contextBridge.exposeInMainWorld('studio', {
  uiPreference: (action, key, value) => ipcRenderer.sendSync('ui-preference', action, key, value),
  setWindowTheme: (mode) => ipcRenderer.invoke('set-window-theme', mode),
  saveTextFile: (value) => ipcRenderer.invoke('save-text-file', value),
  revealSavedFile: (value) => ipcRenderer.invoke('reveal-saved-file', value),
  copyText: (value) => ipcRenderer.invoke('copy-text', value),
  bootstrap: () => ipcRenderer.invoke('bootstrap'),
  legacyWorkspaceStatus: () => ipcRenderer.invoke('legacy-workspace-status'),
  claimLegacyWorkspace: () => ipcRenderer.invoke('legacy-workspace-claim'),
  selectWorkspace: (kind) => ipcRenderer.invoke('legacy-workspace-select', kind),
  getPublicAnnouncements: () => ipcRenderer.invoke('public-notices'),
  getPublicRelease: () => ipcRenderer.invoke('public-release'),
  openTutorial: () => ipcRenderer.invoke('open-tutorial'),
  exportInteractiveDrama: (projectId, version, revision) =>
    ipcRenderer.invoke('export-interactive-drama', projectId, version, revision),
  runtimePreferences: () => ipcRenderer.invoke('runtime-preferences'),
  saveRuntimePreferences: (value) => ipcRenderer.invoke('save-runtime-preferences', value),
  command: (command, args) => ipcRenderer.invoke('command', command, args),
  pickTeamFiles: (scope) => ipcRenderer.invoke('team-files-pick', scope),
  discardTeamFiles: (scope, ids) => ipcRenderer.invoke('team-files-discard', scope, ids),
  previewTeamFile: (scope, id) => ipcRenderer.invoke('team-file-preview', scope, id),
  selectDirectory: () => ipcRenderer.invoke('pick-directory'),
  saveSrt: (value) => ipcRenderer.invoke('save-srt', value),
  saveCompletedVideo: (projectId, resultId) =>
    ipcRenderer.invoke('save-completed-video', projectId, resultId),
  savePng: (dataUrl, suggestedName) => ipcRenderer.invoke('save-png', dataUrl, suggestedName),
  savePoster: (dataUrl, projectId, name, expectedRevision) =>
    ipcRenderer.invoke('save-poster', dataUrl, projectId, name, expectedRevision),
  importFiles: (projectId, expectedRevision) =>
    ipcRenderer.invoke('import-files', projectId, expectedRevision),
  importFolder: (projectId, expectedRevision) =>
    ipcRenderer.invoke('import-folder', projectId, expectedRevision),
  importVideoDraft: (capabilityId, folder) =>
    ipcRenderer.invoke('import-video-draft', capabilityId, folder),
  installJianyingDraft: (projectId, jobId, chooseFolder = false) =>
    ipcRenderer.invoke('install-jianying-draft', projectId, jobId, chooseFolder),
  openJianyingDraftFolder: (projectId, jobId) =>
    ipcRenderer.invoke('open-jianying-draft-folder', projectId, jobId),
  importCharacterVoice: (projectId, expectedRevision, characterId) =>
    ipcRenderer.invoke('import-character-voice', projectId, expectedRevision, characterId),
  importProject: () => ipcRenderer.invoke('import-project'),
  importSkill: (args) => ipcRenderer.invoke('import-skill', args),
  openFolder: (kind, id) => ipcRenderer.invoke('open-folder', kind, id),
  companionShow: () => ipcRenderer.invoke('companion-show'),
  companionHide: (options) => ipcRenderer.invoke('companion-hide', options),
  companionPublishState: (state) => ipcRenderer.invoke('companion-publish-state', state),
  onCompanionRestore: (fn) => {
    if (typeof fn !== 'function') throw new TypeError('需要窗口回调');
    const h = (_event, intent) => fn(intent);
    ipcRenderer.on('companion-restore', h);
    return () => ipcRenderer.removeListener('companion-restore', h);
  },
  onOpenPetSettings: (fn) => {
    if (typeof fn !== 'function') throw new TypeError('需要设置回调');
    const h = () => fn();
    ipcRenderer.on('companion-open-pet-settings', h);
    return () => ipcRenderer.removeListener('companion-open-pet-settings', h);
  },
  onAgentUpdate: (fn) => {
    const h = () => fn();
    ipcRenderer.on('agent-update', h);
    return () => ipcRenderer.removeListener('agent-update', h);
  },
  harnessFloatOpen: (payload) => ipcRenderer.invoke('harness-float-open', payload),
  harnessFloatClose: () => ipcRenderer.invoke('harness-float-close'),
  harnessFloatPin: (pinned) => ipcRenderer.invoke('harness-float-pin', pinned),
  harnessFloatAction: (action) => ipcRenderer.invoke('harness-float-action', action),
  onHarnessFloatEvent: (fn) => {
    if (typeof fn !== 'function') throw new TypeError('需要窗口回调');
    const h = (_event, payload) => fn(payload);
    ipcRenderer.on('harness-float-event', h);
    return () => ipcRenderer.removeListener('harness-float-event', h);
  }
});
