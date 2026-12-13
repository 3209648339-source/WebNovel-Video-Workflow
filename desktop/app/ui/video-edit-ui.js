/* The editor works on the project's persisted media timeline. */
(function (global) {
  'use strict';
  const MAX_TIME = 21600;
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        })[c]
    );
  const control = (text, action, value = '', css = '') =>
    `<button type="button" class="${css}" data-edit-action="${action}" data-value="${esc(value)}">${esc(text)}</button>`;
  const blank = () => ({ clips: [], audio: [], width: 720, height: 1280, fps: 24 });
  const copyTimeline = (project) => structuredClone(project.timeline || blank());
  const end = (clip) => Number(clip.start) + Number(clip.duration);
  const time = (value) => `${Number(value).toFixed(2)} 秒`;
  const mediaType = { image: '图片', video: '视频', audio: '音频' };
  const EFFECT_OPTIONS = [
    ['blackwhite', '黑白'],
    ['mirror', '水平镜像'],
    ['rotate90', '顺时针旋转 90°'],
    ['warm', '暖色'],
    ['cool', '冷色'],
    ['sharpen', '锐化'],
    ['vignette', '暗角'],
    ['speed15', '1.5 倍速'],
    ['speed08', '0.8 倍速'],
    ['fade', '淡入淡出']
  ];
  const RESOLUTION_OPTIONS = [
    ['portrait', '竖屏 1080×1920'],
    ['landscape', '横屏 1920×1080'],
    ['square', '方形 1080×1080']
  ];
  const outputProfileMarkup = (attribute, selected) =>
    `<label>输出质量<select ${attribute}><option value="standard" ${selected === 'standard' ? 'selected' : ''}>标准（保留所选尺寸与帧率）</option><option value="1080p60-high" ${selected === '1080p60-high' ? 'selected' : ''}>1080p · 60帧 · 高码率</option></select></label>`;
  const mutations = new Set([
    'add-picture',
    'add-all-pictures',
    'add-environment',
    'add-music',
    'seed',
    'seed-random',
    'remove',
    'compact',
    'save'
  ]);

  function mount({
    root,
    assetUrl,
    save,
    reload,
    owner,
    command,
    selectedCapability,
    importDraft,
    onSaveStateChange,
    recovery
  }) {
    let project;
    let shots = [];
    let draft;
    let baseRevision;
    let baseTimeline;
    let recoveryKey = '';
    let recoveryValue = '';
    let recoveryRevision = 0;
    let recoveryReady = Promise.resolve();
    let recoveryLoading = false;
    let recoveryReadFailed = false;
    let recoveryQueue = Promise.resolve();
    let persistedRecovery = '';
    let selectedClip = '';
    let selectedShot = '';
    let previewAssetId = '';
    let semanticSource = 'text';
    let semanticText = '';
    let autoInstruction = '';
    let autoDuration = 30;
    let autoAspectRatio = 'source';
    let autoFps = 60;
    let autoOutputProfile = 'standard';
    let timelineOutputProfile = 'standard';
    let autoAssetIds = null;
    let generatedAssetIds = new Set();
    let autoSourcesLoading = false;
    let autoSourcesError = '';
    let autoSourceSignature = '';
    let autoSourceRequest = 0;
    let autoStage = 'idle';
    let autoNotice = '';
    let autoResultId = '';
    let completedAssetId = '';
    let transcriptText = '';
    let playhead = 0;
    let positionKey = '';
    let lastStored = 0;
    let changed = false;
    let pending;
    let toolBusy = false;
    let disposed = false;
    let message = '';
    let error = '';
    let blockedReason = '';
    let processingSettings = null;
    let processingPanel = null;
    let finishedResultId = '';
    let completedResults = [];
    let resultRequest = 0;
    let resultSignature = '';
    let manualExpanded = false;
    let materialExpanded = true;
    let outputExpanded = false;
    let savingVideo = false;
    const assets = () => {
      const mode = capability()?.id;
      return project.assets.filter((entry) => {
        if (mode === 'image-to-video') return entry.type === 'image';
        if (mode === 'subtitle') return ['video', 'audio'].includes(entry.type);
        return mediaType[entry.type];
      });
    };
    const asset = (id) => project.assets.find((entry) => entry.id === id);
    const allClips = () => [...draft.clips, ...draft.audio];
    const clip = () => allClips().find((entry) => entry.id === selectedClip);
    const duration = () => allClips().reduce((max, entry) => Math.max(max, end(entry) || 0), 0);
    const contains = (entry, seconds) => entry && seconds >= entry.start && seconds < end(entry);
    const at = (seconds) => allClips().find((entry) => contains(entry, seconds));
    const relativePosition = (entry) =>
      Math.min(Math.max(0, playhead - entry.start), entry.duration) || 0;
    const adopted = (shot) => {
      const entry = asset(shot.videoAssetId);
      return entry?.type === 'video' ? entry : null;
    };
    const setDirty = () => {
      changed = true;
      message = '时间线有未保存的修改。';
      error = '';
      preserveDraft();
      if (recovery) void persistRecovery();
    };
    const sameTimeline = (left, right) => {
      const stable = (value) =>
        Array.isArray(value)
          ? value.map(stable)
          : value && typeof value === 'object'
            ? Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((key) => [key, stable(value[key])])
              )
            : value;
      return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
    };
    const currentOwner = () => (global.SJAccess?.accountId?.() || null) === (owner || null);
    function assertActive() {
      if (disposed || !currentOwner()) {
        const cause = new Error('当前工作台已关闭或账号已切换，请重新打开作品。');
        cause.code = 'STALE_VIDEO_WORKBENCH';
        throw cause;
      }
    }
    function preserveDraft() {
      if (!changed || !recoveryKey || !currentOwner() || disposed) return false;
      try {
        const value = JSON.stringify({
          projectId: project.id,
          owner: owner || null,
          baseRevision,
          baseTimeline,
          timeline: draft
        });
        (global.SJLocalStorage || global.localStorage).setItem(recoveryKey, value);
        if ((global.SJLocalStorage || global.localStorage).getItem(recoveryKey) !== value)
          return false;
        recoveryValue = value;
        return true;
      } catch {
        return false;
      }
    }
    function clearRecovery() {
      try {
        if (
          recoveryKey &&
          (global.SJLocalStorage || global.localStorage).getItem(recoveryKey) === recoveryValue
        )
          (global.SJLocalStorage || global.localStorage).removeItem(recoveryKey);
      } catch {}
      recoveryValue = '';
    }
    const recoverySnapshot = () => JSON.stringify({ baseRevision, baseTimeline, timeline: draft });
    async function persistRecovery() {
      if (!recovery) return preserveDraft();
      const value = recoverySnapshot();
      recoveryQueue = recoveryQueue
        .catch(() => {})
        .then(async () => {
          await recoveryReady;
          assertActive();
          if (!changed || value !== recoverySnapshot() || value === persistedRecovery) return;
          const record = await recovery.save(JSON.parse(value), recoveryRevision);
          assertActive();
          recoveryRevision = record.revision;
          persistedRecovery = value;
        });
      try {
        await recoveryQueue;
        return currentOwner() && !disposed && persistedRecovery === recoverySnapshot();
      } catch {
        return false;
      }
    }
    async function clearDurableRecovery() {
      if (!recovery) return true;
      try {
        await recoveryReady;
        await recoveryQueue.catch(() => {});
        assertActive();
        const record = await recovery.clear(recoveryRevision);
        assertActive();
        recoveryRevision = record.revision;
        persistedRecovery = '';
        return true;
      } catch {
        // Never delete a newer recovery written by another window.
        return false;
      }
    }
    function loadDurableRecovery() {
      if (!recovery || !project.id) return;
      recoveryLoading = true;
      recoveryReadFailed = false;
      recoveryReady = recovery
        .get()
        .then((record) => {
          assertActive();
          recoveryRevision = record.revision;
          const saved = record.draft;
          if (!saved || changed || sameTimeline(saved.timeline, draft)) return;
          draft = structuredClone(saved.timeline);
          baseTimeline = structuredClone(saved.baseTimeline);
          baseRevision = saved.baseRevision;
          persistedRecovery = recoverySnapshot();
          changed = true;
          preserveDraft();
          message = '已恢复上次未保存的时间线；继续操作时会自动尝试保存。';
          restorePosition();
        })
        .catch((cause) => {
          recoveryReadFailed = true;
          throw cause;
        })
        .finally(() => {
          recoveryLoading = false;
          if (!disposed) render();
        });
      recoveryReady.catch((cause) => {
        if (!disposed && currentOwner()) {
          error = '读取恢复稿失败，已有内容仍保留：' + (cause.message || String(cause));
          status();
        }
      });
    }
    function restoreRecovery() {
      if (!project.id || !currentOwner()) return;
      recoveryKey = `reignix.edit.recovery.${encodeURIComponent(owner || '')}.${project.id}`;
      try {
        const value = (global.SJLocalStorage || global.localStorage).getItem(recoveryKey);
        const saved = JSON.parse(value);
        if (
          saved?.projectId !== project.id ||
          saved.owner !== (owner || null) ||
          !Number.isInteger(saved.baseRevision) ||
          !saved.baseTimeline ||
          !Array.isArray(saved.timeline?.clips) ||
          !Array.isArray(saved.timeline?.audio)
        )
          return;
        recoveryValue = value;
        if (sameTimeline(saved.timeline, draft)) {
          clearRecovery();
          return;
        }
        draft = structuredClone(saved.timeline);
        baseTimeline = structuredClone(saved.baseTimeline);
        baseRevision = saved.baseRevision;
        changed = true;
        message = '已恢复上次未保存的时间线；继续操作时会自动尝试保存。';
      } catch {}
    }
    const capability = () => selectedCapability || null;

    function rememberPosition() {
      if (!positionKey || changed || (global.SJAccess?.accountId?.() || null) !== owner) return;
      lastStored = Date.now();
      try {
        (global.SJLocalStorage || global.localStorage).setItem(
          positionKey,
          JSON.stringify({ playhead, selectedClip })
        );
      } catch {
        // The work remains usable when Chromium storage is unavailable.
      }
    }

    function restorePosition() {
      if (!project.id) return;
      positionKey = `reignix.edit.position.${encodeURIComponent(owner ?? '')}.${project.id}`;
      selectedClip = at(playhead)?.id || '';
      try {
        const saved = JSON.parse(
          (global.SJLocalStorage || global.localStorage).getItem(positionKey)
        );
        if (!Number.isFinite(saved?.playhead)) return;
        playhead = Math.min(Math.max(0, saved.playhead), duration());
        selectedClip = saved.selectedClip;
        if (!contains(clip(), playhead) && end(clip() || {}) !== playhead)
          selectedClip = at(playhead)?.id || '';
      } catch {
        // Ignore invalid or inaccessible UI preferences.
      }
    }

    function assetsMarkup() {
      const utility = ['image-to-video', 'subtitle'].includes(capability()?.id);
      return `<section class="panel video-edit-assets"><header><h3>素材库</h3><div class="actions"><button type="button" data-edit-action="import-assets" data-action="import-assets">导入素材</button><button type="button" data-edit-action="import-folder" data-action="import-folder">导入文件夹</button></div></header>${
        assets().length
          ? `<ul>${assets()
              .map(
                (entry) =>
                  `<li><strong>${esc(entry.name || '未命名素材')}</strong><small>${mediaType[entry.type]}</small><div class="actions">${control('预览', 'preview-asset', entry.id)}${!utility && entry.type === 'image' ? '<button type="button" data-image-video-handoff>先转为视频</button><small>转换后再加入主画面。</small>' : !utility && entry.type !== 'audio' ? control('加到主画面', 'add-picture', entry.id) : ''}${!utility && entry.type !== 'image' ? control('加到环境音', 'add-environment', entry.id) + control('加到音乐', 'add-music', entry.id) : ''}</div></li>`
              )
              .join('')}</ul>`
          : '<p>当前没有可用素材，请点「导入素材」或「导入文件夹」。导入后即可选择素材并开始处理。</p>'
      }</section>`;
    }

    function clipPreviewDetail(chosen) {
      return `所选片段 ${time(chosen.duration)} · 素材 ${time(chosen.in)} 至 ${time(Number(chosen.in) + Number(chosen.duration))}。播放器刻度显示原素材时间；播放限于此片段。`;
    }

    function previewMarkup() {
      const utility = ['image-to-video', 'subtitle'].includes(capability()?.id);
      const chosen = utility ? null : clip();
      const shot = utility
        ? null
        : shots.find((entry) => entry.id === selectedShot) ||
          (!allClips().length ? shots[0] : null);
      const source = chosen
        ? asset(chosen.assetId)
        : assets().find((entry) => entry.id === previewAssetId) ||
          (previewAssetId === completedAssetId ? asset(previewAssetId) : null) ||
          (shot ? adopted(shot) : assets()[0]);
      const label = !chosen && shot && !previewAssetId ? shot.title : source?.name;
      const url = source && assetUrl?.(source.id, project.id);
      let media = '<p>选择素材后预览。</p>';
      if (url && source.type === 'image')
        media = `<img src="${esc(url)}" alt="${esc(source.name)}">`;
      if (url && source.type === 'video')
        media = `<video class="sp-video" controls preload="metadata" src="${esc(url)}"></video>`;
      if (url && source.type === 'audio')
        media = `<audio controls preload="metadata" src="${esc(url)}"></audio>`;
      const finished = !chosen && source?.id === completedAssetId;
      const detail = chosen
        ? clipPreviewDetail(chosen)
        : finished
          ? '这是刚刚生成的完整成片，可播放检查后带入剪映继续优化。'
          : '播放完整原素材。加入时间线后，可单独调整需要保留的片段。';
      return `<section class="panel video-preview"><h3>${chosen ? '所选片段预览' : finished ? '成片预览' : '原素材预览'}</h3><div class="video-edit-monitor">${media}</div><p>${esc(label || '')}</p><small data-preview-range>${esc(detail)}</small></section>`;
    }

    function autoMixMarkup(videos) {
      const selected =
        autoAssetIds ||
        new Set(
          autoSourcesLoading || autoSourcesError
            ? []
            : videos
                .filter(
                  (entry) => !generatedAssetIds.has(entry.id) && entry.id !== completedAssetId
                )
                .map((entry) => entry.id)
        );
      const count = videos.filter((entry) => selected.has(entry.id)).length;
      return `<div class="video-auto-mix">
        <section class="video-auto-source"><div class="video-auto-source-heading"><strong>1. 选择素材</strong><div class="actions"><button type="button" data-edit-action="import-assets">导入视频</button><button type="button" data-edit-action="import-folder">导入文件夹</button></div></div>${autoSourcesLoading ? '<p role="status">正在确认可用素材…</p>' : autoSourcesError ? `<p role="alert">${esc(autoSourcesError)} 请重试，或手动勾选要剪的素材。</p><button type="button" data-auto-refresh-sources>重新检查素材</button>` : generatedAssetIds.size ? '<p>已有成片默认不勾选；需要继续混剪时，可以手动勾选。</p>' : ''}
        <details class="video-auto-materials" ${materialExpanded ? 'open' : ''}><summary>参与混剪 <span data-auto-count>${count} / ${videos.length}</span> 条视频</summary>${videos.length ? `<div class="actions"><button type="button" data-auto-select="all">全选</button><button type="button" data-auto-select="none">取消全选</button><small>勾选要剪的视频即可，无需手动加到轨道。</small></div><div class="video-auto-material-list">${videos.map((entry) => `<div class="video-auto-material"><label><input type="checkbox" data-auto-asset="${esc(entry.id)}" ${selected.has(entry.id) ? 'checked' : ''}><span>${esc(entry.name)}${entry.duration > 0 ? `<small>${time(entry.duration)}</small>` : ''}</span></label>${control('预览', 'preview-asset', entry.id)}</div>`).join('')}</div>` : '<p>点击「导入视频」选择电脑里的视频，导入后会自动勾选。</p>'}</details></section>
        <div class="video-auto-fields"><label class="video-auto-instruction">2. 告诉助手怎么剪<textarea data-auto-instruction rows="2" maxlength="4000" placeholder="例如：剪成 30 秒，保留人物对白，删掉重复画面。也可以留空，让助手整理。">${esc(autoInstruction)}</textarea></label><label>希望多长（秒）<input type="number" data-auto-duration min="3" max="600" step="1" value="${esc(autoDuration)}"></label></div>
        <details class="video-auto-output" ${outputExpanded ? 'open' : ''}><summary>画面与清晰度（可选）</summary><div class="video-edit-tool-row"><label>成片比例<select data-auto-aspect>${[
          ['source', '保持原画幅'],
          ['9:16', '竖屏 9:16'],
          ['16:9', '横屏 16:9'],
          ['1:1', '方形 1:1']
        ]
          .map(
            ([id, label]) =>
              `<option value="${id}" ${id === autoAspectRatio ? 'selected' : ''}>${label}</option>`
          )
          .join(
            ''
          )}</select></label>${outputProfileMarkup('data-auto-output-profile', autoOutputProfile)}<label>帧率<select data-auto-fps ${autoOutputProfile === '1080p60-high' ? 'disabled' : ''}>${[24, 30, 60].map((fps) => `<option value="${fps}" ${fps === Number(autoFps) ? 'selected' : ''}>${fps} 帧</option>`).join('')}</select></label><small>高码率档视频目标 20Mbps，文件更大；60帧转换不会补回原素材细节。时长尽量接近要求，优先保留完整对白。</small></div></details>
        <div class="actions"><button type="button" class="primary" data-tool-run="auto-mix" data-tool-empty="${!count}" ${count ? '' : 'disabled'}>开始智能混剪并生成成片</button><small>${count ? '完成后在下方预览，再决定保存视频或送入剪映。' : '请先导入并勾选至少一条视频。'}</small></div><div data-auto-progress aria-live="polite">${autoProgressMarkup()}</div></div>`;
    }

    function autoProgressMarkup() {
      const done = autoStage === 'complete';
      const busy = autoStage === 'working';
      const steps = [
        ['准备素材', done || busy ? '已准备' : '待开始'],
        ['分析画面', done ? '完成' : busy ? '处理中' : '待开始'],
        ['生成成片', done ? '完成' : busy ? '随分析继续' : '待开始'],
        ['剪映精修', done ? '可继续' : '成片后可用']
      ];
      return `<ol class="video-auto-steps" aria-label="智能混剪流程">${steps.map(([name, state]) => `<li><strong>${name}</strong><span>${state}</span></li>`).join('')}</ol>${autoNotice ? `<p class="${autoStage === 'error' ? 'status-error' : ''}" role="${autoStage === 'error' ? 'alert' : 'status'}">${esc(autoNotice)}</p>` : ''}`;
    }

    function resultActionsMarkup() {
      if (!finishedResultId)
        return `<div class="video-result-actions">${global.SJVideoJianying?.linkMarkup(project.id, '', '查看本项目已完成视频') || ''}</div>`;
      return `<section class="video-result-actions" aria-label="成片后续操作"><strong>3. 检查成片，继续使用</strong>${completedResults.some((item) => item.id === finishedResultId) ? `<label>已保存的完成结果<select data-completed-result>${completedResults.map((item) => `<option value="${esc(item.id)}" ${item.id === finishedResultId ? 'selected' : ''}>${esc(item.title)} · ${Number(item.duration || 0).toFixed(1)} 秒</option>`).join('')}</select></label>` : ''}<div class="actions">${completedAssetId ? control('预览成片', 'preview-asset', completedAssetId) : ''}${typeof global.studio?.saveCompletedVideo === 'function' ? `<button type="button" data-save-completed-video="${esc(finishedResultId)}" ${savingVideo ? 'disabled' : ''}>${savingVideo ? '正在保存视频…' : '保存视频到电脑'}</button>` : ''}${global.SJVideoJianying?.linkMarkup(project.id, finishedResultId, '去剪映继续优化') || ''}</div><small>预览、保存和剪映接续使用同一条完成结果。</small><p data-video-save-message role="status"></p></section>`;
    }

    function completedResultsMarkup() {
      const utility = ['image-to-video', 'subtitle'].includes(capability()?.id);
      return `<div data-completed-results-host>${finishedResultId || !utility ? resultActionsMarkup() : ''}</div>`;
    }

    function refreshCompletedResultActions() {
      const host = root.querySelector('[data-completed-results-host]');
      if (!host) return;
      const active = document.activeElement;
      const focusSelector = host.contains(active)
        ? [
            '[data-completed-result]',
            '[data-save-completed-video]',
            '[data-jianying-open]',
            '[data-edit-action="preview-asset"]'
          ].find((selector) => active.matches(selector))
        : null;
      const savedMessage =
        host.dataset.resultId === finishedResultId
          ? host.querySelector('[data-video-save-message]')
          : null;
      const utility = ['image-to-video', 'subtitle'].includes(capability()?.id);
      host.innerHTML = finishedResultId || !utility ? resultActionsMarkup() : '';
      host.dataset.resultId = finishedResultId;
      if (savedMessage) host.querySelector('[data-video-save-message]')?.replaceWith(savedMessage);
      status();
      if (focusSelector) host.querySelector(focusSelector)?.focus({ preventScroll: true });
    }

    async function restoreCompletedResults() {
      if (!project.id || typeof command !== 'function' || capability()?.id === 'subtitle') return;
      const request = ++resultRequest,
        projectId = project.id;
      try {
        const response = await command('video.jianying.results', { projectId });
        if (disposed || request !== resultRequest || project.id !== projectId || !currentOwner())
          return;
        const items = Array.isArray(response?.items) ? response.items : [];
        completedResults = items.filter((item) => item.available && asset(item.outputAssetId));
        const selected =
          completedResults.find((item) => item.id === finishedResultId) ||
          (!finishedResultId
            ? completedResults.find((item) => item.tool === capability()?.title) ||
              completedResults[0]
            : null);
        if (selected && !finishedResultId) {
          finishedResultId = selected.id;
          completedAssetId = selected.outputAssetId;
        }
        if (!toolBusy && !pending) refreshCompletedResultActions();
      } catch {
        // Keep the current result and timeline intact; the completed-results page remains available.
      }
    }

    function updateAutoProgress() {
      const host = root.querySelector('[data-auto-progress]');
      if (host) host.innerHTML = autoProgressMarkup();
    }

    function updateAutoSelection() {
      const total = root.querySelectorAll('[data-auto-asset]').length;
      const count = root.querySelectorAll('[data-auto-asset]:checked').length;
      const label = root.querySelector('[data-auto-count]');
      if (label) label.textContent = `${count} / ${total}`;
      const button = root.querySelector('[data-tool-run="auto-mix"]');
      if (button) button.dataset.toolEmpty = String(!count);
      status();
    }

    async function loadAutoSources() {
      if (capability()?.id !== 'ai-smart-mix' || !project.id || typeof command !== 'function')
        return;
      const request = ++autoSourceRequest;
      const projectId = project.id;
      autoSourcesLoading = true;
      autoSourcesError = '';
      render();
      try {
        const result = await command('video.jianying.results', {
          projectId,
          outputAssetIdsOnly: true
        });
        assertActive();
        if (request !== autoSourceRequest || project.id !== projectId) return;
        if (!Array.isArray(result?.outputAssetIds)) throw new Error('无法确认已有成片。');
        generatedAssetIds = new Set(result.outputAssetIds);
      } catch (cause) {
        if (
          disposed ||
          request !== autoSourceRequest ||
          project.id !== projectId ||
          !currentOwner()
        )
          return;
        autoSourcesError = cause.message || '无法确认已有成片。';
      } finally {
        if (
          !disposed &&
          request === autoSourceRequest &&
          project.id === projectId &&
          currentOwner()
        ) {
          autoSourcesLoading = false;
          if (!toolBusy && !pending) render();
          else status();
        }
      }
    }

    function propertiesMarkup() {
      const chosen = clip();
      const numeric = (key, label, min, max) =>
        `<label>${label}<input type="number" data-edit-field="${key}" min="${min}" max="${max}" step="0.01" value="${esc(chosen[key])}"></label>`;
      const body = chosen
        ? `<p>${esc(asset(chosen.assetId)?.name || '未命名素材')}</p>${numeric('start', '放到成片第几秒', 0, MAX_TIME)}${numeric('in', '从素材第几秒开始', 0, MAX_TIME)}${numeric('duration', '保留多久（秒）', 0.05, MAX_TIME)}${asset(chosen.assetId)?.type !== 'image' ? numeric('volume', '原声音量（1 为原声）', 0, 4) : ''}${control('从轨道移除片段', 'remove')}`
        : '<p>点击下面时间线中的片段，调整它出现的位置和保留时长。</p>';
      return `<section class="panel video-edit-properties"><h3>片段属性</h3>${body}</section>`;
    }

    function gapWarning() {
      let cursor = 0,
        gaps = 0;
      for (const entry of [...draft.clips].sort((a, b) => a.start - b.start)) {
        if (entry.start > cursor + 0.01) gaps += entry.start - cursor;
        cursor = Math.max(cursor, end(entry));
      }
      return gaps > 0.01
        ? `主画面有 ${gaps.toFixed(2)} 秒空隙，导出时会出现黑场。可点「收拢画面空隙」；独立音轨不移动。`
        : '';
    }
    function compactPicture() {
      let cursor = 0;
      for (const entry of draft.clips) {
        entry.start = cursor;
        cursor += entry.duration;
      }
      setDirty();
    }
    function timelineMarkup() {
      const lane = (name, clips) =>
        `<div class="video-edit-lane"><strong>${name}</strong><div>${
          clips.length
            ? [...clips]
                .sort((a, b) => a.start - b.start)
                .map(
                  (entry) =>
                    `<button type="button" draggable="${draft.clips.includes(entry)}" data-edit-action="select" data-value="${esc(entry.id)}" aria-pressed="${entry.id === selectedClip}"><span>${esc(asset(entry.assetId)?.name || '素材')}</span><small data-edit-interval="${esc(entry.id)}">${time(entry.start)} · ${time(entry.duration)}</small></button>`
                )
                .join('')
            : '<span class="muted">暂无片段</span>'
        }</div></div>`;
      const audio = (track) => draft.audio.filter((entry) => (entry.track ?? 0) === track);
      const extraTracks = [
        ...new Set(draft.audio.map((entry) => entry.track ?? 0).filter((track) => track > 1))
      ].sort((a, b) => a - b);
      const sourceShots = shots
        .map(
          (shot) =>
            `<li><button type="button" data-edit-action="shot" data-value="${esc(shot.id)}" aria-pressed="${!selectedClip && (selectedShot || (!allClips().length ? shots[0]?.id : '')) === shot.id}"><strong>${esc(shot.title || '未命名镜头')}</strong><small>${adopted(shot) ? '已采用视频' : '待补视频'}</small></button></li>`
        )
        .join('');
      const total = duration();
      const mode = capability();
      const subtitle = processingPanel?.read?.()?.subtitles || processingSettings?.subtitles;
      const subtitleNote = subtitle?.enabled
        ? '已启用字幕烧录：渲染时按 SRT 时间叠加到成片。'
        : '在「剪辑工具 → 画面处理 → 字幕」粘贴 SRT；渲染时烧录，不写入时间线素材。';
      return `<section class="panel video-timeline"><header><div><h3>时间线 · 总时长 <span data-edit-total>${time(total)}</span></h3><small>可拖动画面片段调整顺序；音轨仍按原时间对齐。总时长包含片段之间的黑场空隙。</small></div><div class="actions">${shots.some((shot) => adopted(shot)) && !draft.clips.length ? control('从已采用镜头建立主画面', 'seed') + (['video-mix', 'ai-smart-mix'].includes(mode?.id) ? control('随机顺序建立主画面', 'seed-random') : '') : ''}${control('收拢画面空隙', 'compact')}${control('重新读取', 'reload')}${control('保存时间线', 'save', '', 'primary')}</div></header><label class="video-edit-playhead"><span>播放位置 <output data-edit-position>${time(playhead)}</output></span><input type="range" data-edit-playhead min="0" max="${total}" step="0.01" value="${playhead}" ${total ? '' : 'disabled'}></label><div class="video-edit-lane"><strong>字幕</strong><div>${esc(subtitleNote)}</div></div>${lane('主画面', draft.clips)}${draft.clips.some((entry) => asset(entry.assetId)?.type === 'image') ? '<p class="status-error" role="status">旧时间线含有图片，生成前请先转换为视频，再替换对应片段。现有轨道已保留。<button type="button" data-image-video-handoff>打开图片转视频</button></p>' : ''}<p data-edit-gap-warning class="status-error" role="status">${gapWarning()}</p>${lane('环境音', audio(0))}${lane('音乐', audio(1))}${extraTracks.map((track) => lane(`音轨 ${track + 1}`, audio(track))).join('')}<p data-edit-status role="status"></p><p data-edit-error role="alert"></p>${sourceShots ? `<details class="video-edit-shots" ${draft.clips.length ? '' : 'open'}><summary>当前分集的原始分镜顺序</summary><ol>${sourceShots}</ol></details>` : ''}</section>`;
    }

    function toolsMarkup() {
      const mode = capability();
      const videos = project.assets.filter((entry) => entry.type === 'video');
      const images = project.assets.filter((entry) => entry.type === 'image');
      const audios = project.assets.filter((entry) => entry.type === 'audio');
      const options = (list) =>
        list.length
          ? list
              .map((entry) => `<option value="${esc(entry.id)}">${esc(entry.name)}</option>`)
              .join('')
          : '<option value="">暂无素材</option>';
      const resolutionOptions = RESOLUTION_OPTIONS.map(
        ([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`
      ).join('');
      const rows = [];
      const utility = ['image-to-video', 'subtitle'].includes(mode?.id);
      if (mode?.id === 'video-effects')
        rows.push(
          `<div class="video-edit-tool-row"><span class="muted">选择效果</span><input type="hidden" data-tool-effect value="blackwhite"><div class="video-effect-grid">${EFFECT_OPTIONS.map(
            ([id, label], index) =>
              `<button type="button" class="video-effect-choice${index === 0 ? ' active' : ''}" data-effect-choice="${esc(id)}">${esc(label)}</button>`
          ).join(
            ''
          )}</div></div><div class="video-edit-tool-row"><label>视频素材<select data-tool-asset>${options(videos)}</select></label><button type="button" data-tool-run="effects" data-tool-empty="${videos.length ? 'false' : 'true'}" ${videos.length ? '' : 'disabled'}>生成效果视频</button></div>`
        );
      if (mode?.id === 'image-to-video')
        rows.push(
          `<div class="video-edit-tool-row"><label>图片（可多选）<select multiple data-tool-images size="4">${options(images)}</select></label><label>每张时长<input type="number" data-tool-duration min="0.5" max="10" step="0.5" value="3"></label><label>画幅<select data-tool-resolution>${resolutionOptions}</select></label><button type="button" data-tool-run="images" data-tool-empty="${images.length ? 'false' : 'true'}" ${images.length ? '' : 'disabled'}>生成视频</button></div>`
        );
      if (mode?.id === 'subtitle')
        rows.push(
          `<div class="video-edit-tool-row"><label>视频 / 音频<select data-tool-transcribe-asset>${options([...videos, ...audios])}</select></label><button type="button" data-tool-run="transcribe" data-tool-empty="${videos.length + audios.length ? 'false' : 'true'}" ${videos.length + audios.length ? '' : 'disabled'}>开始识别字幕</button><button type="button" data-tool-copy-srt ${transcriptText ? '' : 'disabled'}>复制字幕</button><button type="button" data-tool-save-srt ${transcriptText ? '' : 'disabled'}>保存字幕文件（SRT）</button></div><textarea data-tool-transcript readonly placeholder="识别完成后，这里会显示带时间的字幕，可复制或保存字幕文件。">${esc(transcriptText)}</textarea>`
        );
      if (mode?.id === 'live-clip')
        rows.push(
          `<div class="video-edit-tool-row"><label>视频素材<select data-tool-asset>${options(videos)}</select></label><label>高光条数<input type="number" data-highlight-count min="1" max="12" step="1" value="5"></label><button type="button" data-tool-run="highlights" data-tool-empty="${videos.length ? 'false' : 'true'}" ${videos.length ? '' : 'disabled'}>AI 挑高光</button></div>`
        );
      if (!utility && mode?.id !== 'ai-smart-mix')
        rows.push(
          `<div class="video-edit-tool-row"><span class="muted">时间线 ${draft.clips.length} 段</span>${outputProfileMarkup('data-timeline-output-profile', timelineOutputProfile)}<label class="check"><input type="checkbox" data-tool-watermark> 输出 REIGNIX 水印</label><button type="button" data-tool-run="mix" data-tool-empty="${draft.clips.length ? 'false' : 'true'}" ${draft.clips.length ? '' : 'disabled'}>生成时间线视频</button></div>`
        );
      if (['ai-smart-mix', 'drama-mix'].includes(mode?.id)) {
        const adoptedShots = shots.filter((shot) => adopted(shot));
        if (adoptedShots.length >= 2)
          rows.push(
            `<div class="video-edit-tool-row"><span class="muted">内置 Agent 根据镜头标题和台词安排顺序</span><button type="button" data-tool-run="plan" data-tool-empty="${adoptedShots.length >= 2 ? 'false' : 'true'}" ${adoptedShots.length >= 2 ? '' : 'disabled'}>AI 生成起片顺序</button></div>`
          );
      }
      if (mode?.id === 'ai-smart-mix')
        rows.push(
          `<div class="video-edit-tool-row"><label>匹配依据<select data-semantic-source><option value="text" ${semanticSource === 'text' ? 'selected' : ''}>文案模式</option><option value="audio" ${semanticSource === 'audio' ? 'selected' : ''}>音频模式</option></select></label><label>语义分析视频<select data-tool-semantic-asset>${options(videos)}</select></label><label>目标时长（秒）<input type="number" data-semantic-duration min="3" max="600" step="1" value="30"></label>${
            semanticSource === 'audio'
              ? `<label>参考音频<select data-semantic-audio>${options(audios)}</select></label>`
              : `<label class="video-edit-wide-field">文案 / 口播稿<textarea data-tool-semantic-script rows="3" placeholder="填写至少 10 个字。可留空使用项目分镜台词。">${esc(semanticText)}</textarea></label>${project.assets.some((entry) => entry.type === 'text') ? `<label>读取文案素材<select data-semantic-script-file><option value="">选择已导入文案</option>${options(project.assets.filter((entry) => entry.type === 'text'))}</select></label>` : ''}`
          }<button type="button" data-tool-run="semantic" data-tool-empty="${videos.length ? 'false' : 'true'}" ${videos.length ? '' : 'disabled'}>内置 Agent 匹配</button><small class="muted">本机切分镜头，内置 Agent 根据可用画面或转写内容匹配文案。</small></div>`
        );
      if (mode?.id === 'ai-smart-mix')
        return `<section class="panel video-edit-tools video-edit-smart"><div class="video-edit-tools-body">${autoMixMarkup(videos)}<details class="video-edit-advanced"><summary>按口播稿挑画面与手动生成（可选）</summary>${rows.join('')}</details><p data-tool-status role="status"></p><p data-tool-error role="alert"></p></div></section>`;
      if (utility)
        return `<section class="panel video-edit-tools"><h3>${mode.id === 'subtitle' ? '字幕识别' : '视频生成设置'}</h3><div class="video-edit-tools-body">${rows.join('')}<p data-edit-status role="status"></p><p data-edit-error role="alert"></p><p data-tool-status role="status"></p><p data-tool-error role="alert"></p>${finishedResultId ? global.SJVideoJianying?.linkMarkup(project.id, finishedResultId) || '' : ''}</div></section>`;
      return `<details class="panel video-edit-tools" ${mode ? 'open' : ''}><summary>剪辑工具${mode ? ` · ${esc(mode.title)}` : ''}</summary><div class="video-edit-tools-body">${rows.join('')}<p data-tool-status role="status"></p><p data-tool-error role="alert"></p></div></details>`;
    }

    async function runTool(kind) {
      if (!project.id || pending || toolBusy || recoveryLoading || blockedReason) return;
      const errorBox = root.querySelector('[data-tool-error]');
      const statusBox = root.querySelector('[data-tool-status]');
      const failTool = (text) => {
        if (errorBox) errorBox.textContent = text;
      };
      const execute = async (name, args) => {
        assertActive();
        const result = await command(name, args);
        assertActive();
        return result;
      };
      const acceptOutput = async (result, output) => {
        const next = await reload();
        assertActive();
        project = next;
        draft = copyTimeline(next);
        baseRevision = next.revision;
        baseTimeline = copyTimeline(next);
        completedAssetId = output?.id || result.result?.outputAssetId || '';
        previewAssetId = completedAssetId;
        selectedClip = '';
        selectedShot = '';
        render();
        root
          .querySelector('.video-result-actions')
          ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      };
      if (typeof command !== 'function') return failTool('当前窗口没有连接本地剪辑命令。');
      if (errorBox) errorBox.textContent = '';
      if (statusBox) statusBox.textContent = '正在处理…';
      toolBusy = true;
      status();
      try {
        if (recoveryReadFailed) {
          loadDurableRecovery();
          await recoveryReady;
        }
        await flush();
        assertActive();
        if (kind === 'auto-mix') {
          const projectId = project.id;
          const assetIds = [...root.querySelectorAll('[data-auto-asset]:checked')].map(
            (entry) => entry.dataset.autoAsset
          );
          if (!assetIds.length) throw new Error('请选择至少一条视频素材，再开始混剪。');
          const targetDuration = Number(root.querySelector('[data-auto-duration]')?.value);
          if (!Number.isFinite(targetDuration) || targetDuration < 3 || targetDuration > 600)
            throw new Error('目标时长请填写 3 至 600 秒。');
          autoAssetIds = new Set(assetIds);
          autoInstruction = String(
            root.querySelector('[data-auto-instruction]')?.value || ''
          ).trim();
          autoDuration = targetDuration;
          autoAspectRatio = root.querySelector('[data-auto-aspect]')?.value || 'source';
          autoFps = Number(root.querySelector('[data-auto-fps]')?.value) || 60;
          autoOutputProfile = root.querySelector('[data-auto-output-profile]')?.value || 'standard';
          if (autoOutputProfile === '1080p60-high') autoFps = 60;
          autoStage = 'working';
          autoNotice = '正在分析所选素材并生成成片，请稍候。完成后可直接带入剪映。';
          finishedResultId = '';
          autoResultId = '';
          updateAutoProgress();
          const result = await execute('video.tools.autoMix', {
            projectId,
            assetIds,
            instruction: autoInstruction,
            targetDuration,
            aspectRatio: autoAspectRatio,
            fps: autoFps,
            outputProfile: autoOutputProfile,
            requestId: global.crypto.randomUUID()
          });
          if (disposed || project.id !== projectId) return;
          if (result?.ok === false)
            throw new Error(result.error?.message || '智能混剪未完成，请重试。');
          const resultId = result.resultId || result.result?.id || result.result?.resultId || '';
          if (!resultId) throw new Error('未取得完成结果，请到「任务与结果」检查后重试。');
          const next = await reload();
          if (disposed || project.id !== projectId) return;
          if (next?.id === projectId) {
            project = next;
            if (!changed) {
              draft = copyTimeline(next);
              baseRevision = next.revision;
              baseTimeline = copyTimeline(next);
            }
          }
          finishedResultId = resultId;
          autoResultId = resultId;
          completedAssetId = result.asset?.id || result.result?.outputAssetId || '';
          previewAssetId = completedAssetId;
          selectedClip = '';
          selectedShot = '';
          autoStage = 'complete';
          autoNotice = `成片已生成${result.asset?.name ? `：${result.asset.name}` : ''}。${result.warning || ''}`;
          message = autoNotice;
          render();
          root
            .querySelector('.video-result-actions')
            ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        } else if (kind === 'effects') {
          const effect = root.querySelector('[data-tool-effect]')?.value;
          const assetId = root.querySelector('[data-tool-asset]')?.value;
          if (!assetId) throw new Error('请选择视频素材。');
          const result = await execute('video.tools.effects', {
            projectId: project.id,
            assetIds: [assetId],
            effect
          });
          message = `已生成效果视频：${result.assets?.[0]?.name || '新素材'}。`;
          finishedResultId = result.results?.[0]?.resultId || '';
          await acceptOutput(result, result.assets?.[0]);
        } else if (kind === 'images') {
          const selected = [...(root.querySelector('[data-tool-images]')?.selectedOptions || [])]
            .map((option) => option.value)
            .filter(Boolean);
          if (!selected.length) throw new Error('请选择至少一张图片。');
          const result = await execute('video.tools.imagesToVideo', {
            projectId: project.id,
            assetIds: selected,
            duration: Number(root.querySelector('[data-tool-duration]')?.value) || 3,
            resolution: root.querySelector('[data-tool-resolution]')?.value || 'portrait',
            fps: 30
          });
          message = `已生成图片视频：${result.asset?.name || '新素材'}。`;
          finishedResultId = result.resultId || '';
          await acceptOutput(result, result.asset);
          return;
        } else if (kind === 'mix') {
          const clips = draft.clips.map((entry) => ({
            assetId: entry.assetId,
            in: entry.in,
            duration: entry.duration,
            start: entry.start,
            volume: entry.volume
          }));
          if (!clips.length) throw new Error('时间线还没有片段。');
          if (clips.some((entry) => asset(entry.assetId)?.type !== 'video'))
            throw new Error('时间线里的图片或音频请先替换为视频片段，再渲染成片。');
          const settings = processingPanel?.read?.() || processingSettings || {};
          if (settings.imageWatermark?.enabled && !settings.imageWatermark.assetId)
            throw new Error('开启图片水印后，请先在画面处理里选择水印图片。');
          const result = await execute('video.tools.mix', {
            projectId: project.id,
            resultTool: capability()?.id === 'ai-smart-mix' ? 'AI 智能混剪' : '视频混剪',
            clips,
            width: draft.width,
            height: draft.height,
            fps: draft.fps,
            outputProfile: timelineOutputProfile,
            audioClips: draft.audio,
            watermark: Boolean(root.querySelector('[data-tool-watermark]')?.checked),
            processing: settings
          });
          message = `时间线已渲染为成片：${result.asset?.name || '新素材'}。`;
          finishedResultId = result.resultId || '';
          await acceptOutput(result, result.asset);
        } else if (kind === 'transcribe') {
          const assetId = root.querySelector('[data-tool-transcribe-asset]')?.value;
          if (!assetId) throw new Error('请选择视频或音频素材。');
          const result = await execute('video.tools.transcribe', {
            projectId: project.id,
            assetId
          });
          const box = root.querySelector('[data-tool-transcript]');
          transcriptText = result.srt || '';
          if (box) box.value = transcriptText || result.text || '';
          for (const button of root.querySelectorAll('[data-tool-copy-srt], [data-tool-save-srt]'))
            button.disabled = !transcriptText;
          message = transcriptText.trim()
            ? '字幕识别完成，请试听核对后保存。'
            : result.warning ||
              '没有识别到可用人声，暂无字幕可复制或保存。可换一段有清晰说话声的素材重试。';
        } else if (kind === 'highlights') {
          const assetId = root.querySelector('[data-tool-asset]')?.value;
          if (!assetId) throw new Error('请选择视频素材。');
          const result = await execute('video.tools.highlights', {
            projectId: project.id,
            assetId,
            count: Number(root.querySelector('[data-highlight-count]')?.value || 5)
          });
          if (draft.clips.length && !global.confirm('AI 会替换当前时间线的主画面，继续吗？'))
            return;
          draft.clips = [];
          let start = 0;
          for (const highlight of result.highlights) {
            const duration = Math.max(0.5, highlight.end - highlight.start);
            draft.clips.push({
              id: global.crypto.randomUUID(),
              assetId,
              start,
              in: highlight.start,
              duration,
              volume: 1
            });
            start += duration;
          }
          selectedClip = draft.clips[0]?.id || '';
          playhead = 0;
          setDirty();
          message = `AI 已挑出 ${draft.clips.length} 个高光片段。`;
          render();
          return;
        } else if (kind === 'plan') {
          const candidates = shots
            .filter((shot) => adopted(shot))
            .map((shot) => ({
              id: shot.id,
              title: shot.title,
              script: shot.script || shot.prompt || '',
              duration: shot.duration
            }));
          if (candidates.length < 2) throw new Error('至少需要 2 个已采用视频的镜头。');
          if (draft.clips.length && !global.confirm('AI 会替换当前时间线的主画面，继续吗？'))
            return;
          const targetDuration = Math.min(
            3600,
            Math.max(
              5,
              Math.round(candidates.reduce((sum, shot) => sum + (Number(shot.duration) || 0), 0))
            )
          );
          const result = await execute('video.tools.planMix', {
            projectId: project.id,
            shots: candidates,
            targetDuration,
            style: 'general'
          });
          const byId = new Map(shots.map((shot) => [shot.id, shot]));
          draft.clips = [];
          draft.audio = draft.audio || [];
          for (const shotId of result.order) {
            const shot = byId.get(shotId);
            if (shot) add(adopted(shot), null, shot);
          }
          selectedClip = draft.clips[0]?.id || '';
          playhead = draft.clips[0]?.start || 0;
          setDirty();
          message = `AI 已安排 ${draft.clips.length} 个镜头。${result.reason || ''}`;
          render();
          return;
        } else if (kind === 'semantic') {
          const assetId = root.querySelector('[data-tool-semantic-asset]')?.value;
          if (!assetId) throw new Error('请选择要按语义分析的视频素材。');
          let scriptText = String(
            root.querySelector('[data-tool-semantic-script]')?.value || ''
          ).trim();
          if (semanticSource === 'audio') {
            const audioId = root.querySelector('[data-semantic-audio]')?.value;
            if (!audioId) throw new Error('请选择用于匹配的参考音频。');
            const reference = await execute('video.tools.transcribe', {
              projectId: project.id,
              assetId: audioId
            });
            scriptText = String(reference.text || '').trim();
            if (scriptText.length < 10) throw new Error('参考音频可识别的文案不足 10 个字。');
          } else if (scriptText.length < 10)
            scriptText = shots
              .map((shot) => shot.script || shot.prompt || '')
              .filter(Boolean)
              .join('\n')
              .trim();
          if (scriptText.length < 10)
            throw new Error('请在「文案 / 口播稿」里填写至少 10 个字，或先准备分集台词。');
          if (draft.clips.length && !global.confirm('AI 会替换当前时间线的主画面，继续吗？'))
            return;
          const result = await execute('video.tools.semanticPlan', {
            projectId: project.id,
            assetId,
            script: scriptText,
            expectedDuration: Number(root.querySelector('[data-semantic-duration]')?.value) || 30
          });
          draft.clips = [];
          let cursor = 0;
          for (const shot of result.shots) {
            draft.clips.push({
              id: global.crypto.randomUUID(),
              assetId,
              start: cursor,
              in: shot.start,
              duration: Math.max(0.4, shot.duration),
              volume: 1
            });
            cursor += Math.max(0.4, shot.duration);
          }
          selectedClip = draft.clips[0]?.id || '';
          playhead = 0;
          setDirty();
          const basis = result.evidence?.mode === 'transcript-only' ? '转写文本' : '抽样画面';
          message = `内置 Agent 根据${basis}选出 ${draft.clips.length} 个镜头。${result.evidence?.warning || ''}${result.reason || ''}`;
          render();
          return;
        } else {
          throw new Error('未知剪辑工具。');
        }
      } catch (cause) {
        if (disposed) return;
        if (kind === 'auto-mix') {
          autoStage = 'error';
          autoNotice = cause.message || String(cause);
          updateAutoProgress();
        } else failTool(cause.message || String(cause));
      } finally {
        toolBusy = false;
        if (statusBox) statusBox.textContent = '';
        if (!disposed) {
          status();
          if (finishedResultId && ['auto-mix', 'effects', 'images', 'mix'].includes(kind))
            void restoreCompletedResults();
        }
      }
    }

    function status() {
      const editStatus = root.querySelector('[data-edit-status]');
      if (editStatus)
        editStatus.textContent = pending || recoveryLoading ? '正在读取或保存时间线…' : message;
      const editError = root.querySelector('[data-edit-error]');
      if (editError) editError.textContent = error || blockedReason;
      onSaveStateChange?.({
        dirty: changed,
        saving: !!pending || recoveryLoading,
        busy: toolBusy,
        error: error || blockedReason
      });
      root.querySelectorAll('[data-edit-action]').forEach((el) => {
        const action = el.dataset.editAction;
        el.disabled =
          !!pending ||
          recoveryLoading ||
          toolBusy ||
          (mutations.has(action) && !!blockedReason) ||
          (action === 'save' && !changed) ||
          (!project.id && !['import-assets', 'import-folder'].includes(action));
      });
      root.querySelectorAll('[data-edit-field]').forEach((el) => {
        el.disabled = !!pending || toolBusy || recoveryLoading || !!blockedReason;
      });
      root
        .querySelectorAll(
          '[data-tool-run], [data-tool-effect], [data-tool-asset], [data-tool-images], [data-tool-duration], [data-tool-resolution], [data-tool-transcribe-asset], [data-tool-semantic-asset], [data-semantic-duration], [data-auto-instruction], [data-auto-duration], [data-auto-aspect], [data-auto-fps], [data-auto-output-profile], [data-timeline-output-profile], [data-auto-asset], [data-auto-select]'
        )
        .forEach((el) => {
          el.disabled =
            !!pending ||
            recoveryLoading ||
            toolBusy ||
            !!blockedReason ||
            (autoSourcesLoading &&
              (el.hasAttribute('data-auto-asset') ||
                el.hasAttribute('data-auto-select') ||
                el.dataset.toolRun === 'auto-mix')) ||
            (el.hasAttribute('data-tool-run') && el.dataset.toolEmpty === 'true');
        });
      const refreshSources = root.querySelector('[data-auto-refresh-sources]');
      if (refreshSources)
        refreshSources.disabled = !!pending || recoveryLoading || toolBusy || autoSourcesLoading;
      root.setAttribute('aria-busy', String(!!pending || toolBusy || recoveryLoading));
      if (pending || recoveryLoading)
        root.querySelectorAll('button, input').forEach((el) => {
          el.disabled = true;
        });
      root.querySelectorAll('[data-save-completed-video]').forEach((el) => {
        el.disabled = savingVideo || !!pending || toolBusy || recoveryLoading;
        el.textContent = savingVideo ? '正在保存视频…' : '保存视频到电脑';
      });
    }

    function updatePlayhead() {
      const slider = root.querySelector('[data-edit-playhead]');
      if (slider) {
        slider.max = duration();
        slider.value = playhead;
      }
      const position = root.querySelector('[data-edit-position]');
      if (position) position.textContent = time(playhead);
    }

    function seekPreview(preview, entry) {
      if (preview?.readyState >= 1) {
        const desired = (Number(entry.in) || 0) + relativePosition(entry);
        preview.currentTime = Math.min(
          desired,
          Number.isFinite(preview.duration) ? preview.duration : desired
        );
      }
    }

    function bindPreview() {
      const preview = root.querySelector('.video-preview video, .video-preview audio');
      if (preview && clip()) {
        const id = selectedClip;
        const currentClip = () => {
          const current = clip();
          return preview.isConnected && current?.id === id ? current : null;
        };
        const bounds = (current) => ({
          from: Math.min(
            Math.max(0, Number(current.in) || 0),
            Number.isFinite(preview.duration) ? preview.duration : Infinity
          ),
          to: Math.min(
            Math.max(0, Number(current.in) || 0) + Math.max(0, Number(current.duration) || 0),
            Number.isFinite(preview.duration) ? preview.duration : Infinity
          )
        });
        preview.addEventListener('seeking', () => {
          const current = currentClip();
          if (!current) return;
          const { from, to } = bounds(current);
          if (preview.currentTime < from) preview.currentTime = from;
          else if (preview.currentTime > to) preview.currentTime = to;
        });
        preview.addEventListener('play', () => {
          const current = currentClip();
          if (!current) return;
          const { from, to } = bounds(current);
          if (preview.currentTime < from || preview.currentTime >= to - 0.01)
            preview.currentTime = from;
        });
        preview.addEventListener('loadedmetadata', () => {
          const current = clip();
          if (!preview.isConnected || current?.id !== id) return;
          seekPreview(preview, current);
          preview.volume = Math.min(Number(current.volume) || 0, 1);
        });
        preview.addEventListener('timeupdate', () => {
          const current = clip();
          if (!preview.isConnected || current?.id !== id || preview.paused) return;
          const offset = Math.max(0, preview.currentTime - current.in);
          playhead = current.start + Math.min(offset, current.duration);
          if (!Number.isFinite(playhead)) {
            playhead = 0;
            return;
          }
          if (offset >= current.duration) {
            preview.pause();
            const { to } = bounds(current);
            if (preview.currentTime > to) preview.currentTime = to;
          }
          updatePlayhead();
          if (Date.now() - lastStored >= 1000) rememberPosition();
        });
      }
    }

    function mountProcessing() {
      const host = root.querySelector('[data-edit-processing]');
      if (!host || !global.SJVideoProcessing) return;
      processingPanel?.dispose?.();
      processingPanel = global.SJVideoProcessing.mount(host, {
        settings: processingSettings || undefined,
        images: assets().filter((entry) => entry.type === 'image'),
        onChange: (next) => {
          processingSettings = next;
          if (project?.id) {
            try {
              (global.SJLocalStorage || global.localStorage).setItem(
                `reignix.video.processing.${project.id}`,
                JSON.stringify(next)
              );
            } catch {}
          }
          applyPreviewProcessing();
        }
      });
      applyPreviewProcessing();
    }

    function applyPreviewProcessing() {
      const monitor = root.querySelector('.video-edit-monitor');
      const media = monitor?.querySelector('video, img');
      if (
        !clip() &&
        previewAssetId &&
        (previewAssetId === completedAssetId || generatedAssetIds.has(previewAssetId))
      ) {
        if (media) {
          media.style.filter = 'none';
          media.style.transform = 'none';
        }
        monitor?.querySelector('.video-edit-watermark')?.remove();
        return;
      }
      const settings = processingPanel?.read?.() || processingSettings;
      if (!settings) return;
      if (media) {
        const filters = [];
        if (settings.hsl?.enabled) {
          filters.push(`hue-rotate(${Number(settings.hsl.hue) || 0}deg)`);
          filters.push(`saturate(${Number(settings.hsl.saturation) || 1})`);
          filters.push(`brightness(${Number(settings.hsl.brightness) || 1})`);
        }
        media.style.filter = filters.length ? filters.join(' ') : 'none';
        media.style.transform = settings.mirror ? 'scaleX(-1)' : 'none';
      }
      const existing = monitor?.querySelector('.video-edit-watermark');
      const text = settings.textWatermark;
      if (monitor && text?.enabled) {
        const node = existing || document.createElement('span');
        node.className = 'video-edit-watermark';
        node.textContent = text.text || 'REIGNIX';
        node.style.color = text.color || '#FFFFFF';
        node.style.opacity = String(Number(text.opacity) || 0.45);
        node.style.fontSize = `${Math.max(12, Number(text.fontSize) || 22)}px`;
        node.dataset.position = text.position || 'bottom-right';
        if (!existing) monitor.appendChild(node);
      } else if (existing) {
        existing.remove();
      }
    }

    function render() {
      const previousManual = root.querySelector('[data-manual-editor]');
      const previousMaterials = root.querySelector('.video-auto-materials');
      const previousOutput = root.querySelector('.video-auto-output');
      if (previousManual) manualExpanded = previousManual.open;
      if (previousMaterials) materialExpanded = previousMaterials.open;
      if (previousOutput) outputExpanded = previousOutput.open;
      root.classList.add('video-edit-surface');
      const mode = capability();
      const smart = mode?.id === 'ai-smart-mix';
      root.classList.toggle('video-edit-beginner', smart);
      const banner = mode
        ? `<div class="video-edit-capability" data-video-edit-capability="${esc(mode.id)}"><div><strong>${esc(mode.title)}</strong><small>${esc(smart ? '选素材 → 说明要求 → 预览成片 → 剪映精修' : mode.hint || mode.description)}</small></div><button type="button" data-action="choose-project-video-tool">换一种剪辑</button></div>`
        : '';
      if (['image-to-video', 'subtitle'].includes(mode?.id)) {
        root.innerHTML = `${banner}<p class="video-edit-next-step">${mode.id === 'subtitle' ? '导入视频或音频，点击「开始识别字幕」，完成后保存字幕文件。' : '导入图片，选择要用的图片，再点击「生成视频」。'}</p><div class="video-edit-grid video-edit-utility" data-video-utility="${esc(mode.id)}">${assetsMarkup()}${previewMarkup()}${toolsMarkup()}</div>${completedResultsMarkup()}`;
        bindPreview();
        status();
        return;
      }
      const processing =
        '<details class="panel video-edit-processing-panel"><summary>画面与声音调整（可选）</summary><div data-edit-processing></div></details>';
      if (smart) {
        root.innerHTML = `${banner}${toolsMarkup()}<div class="video-edit-save-state"><p data-edit-status role="status"></p><p data-edit-error role="alert"></p></div>${completedResultsMarkup()}${previewMarkup()}<details class="video-manual-editor" data-manual-editor ${manualExpanded ? 'open' : ''}><summary>手动调整片段（可选）<small>需要自己调整顺序、截取片段或加音乐时再展开</small></summary><p>这里编辑手动时间线；已生成的成片保持原样。修改后点击「生成时间线视频」另存一条结果。</p><div class="video-edit-grid video-manual-grid">${assetsMarkup()}${propertiesMarkup()}</div>${timelineMarkup()}<div class="video-edit-tool-row">${outputProfileMarkup('data-timeline-output-profile', timelineOutputProfile)}<button type="button" class="primary" data-tool-run="mix" data-tool-empty="${!draft.clips.length}" ${draft.clips.length ? '' : 'disabled'}>生成时间线视频</button><small>按上面的手动剪辑生成，可在完成后送入剪映。</small><label class="check"><input type="checkbox" data-tool-watermark> 添加墨鲤水印</label></div>${processing}</details>`;
      } else {
        root.innerHTML = `${banner}${toolsMarkup()}<div class="video-edit-grid">${assetsMarkup()}${previewMarkup()}${propertiesMarkup()}</div>${timelineMarkup()}${completedResultsMarkup()}<section class="video-jianying-continuation"><div><h3>剪映成稿</h3><p>${finishedResultId ? '这条成片已完成，可以带入剪映继续手动优化。' : '生成视频后，可选择完成结果带入剪映继续优化。'}</p></div><div class="actions">${global.SJVideoJianying?.linkMarkup(project.id, finishedResultId, finishedResultId ? '去剪映继续优化' : '查看本项目完成结果') || ''}</div></section>${processing}`;
      }
      bindPreview();
      mountProcessing();
      status();
    }

    function update(next, nextShots, reason) {
      if (
        project === next &&
        blockedReason === reason &&
        JSON.stringify(shots) === JSON.stringify(nextShots)
      )
        return;
      const first = !project;
      project = next;
      shots = nextShots;
      blockedReason = reason;
      if (!changed && !pending) {
        draft = copyTimeline(next);
        baseRevision = next.revision;
        baseTimeline = copyTimeline(next);
      }
      if (first) {
        restoreRecovery();
        restorePosition();
        loadDurableRecovery();
        try {
          processingSettings = next.id
            ? JSON.parse(
                (global.SJLocalStorage || global.localStorage).getItem(
                  `reignix.video.processing.${next.id}`
                )
              )
            : null;
        } catch {
          processingSettings = null;
        }
      }
      render();
      const sourceSignature = JSON.stringify([
        project.id,
        project.assets.filter((entry) => entry.type === 'video').map((entry) => entry.id)
      ]);
      if (capability()?.id === 'ai-smart-mix' && sourceSignature !== autoSourceSignature) {
        autoSourceSignature = sourceSignature;
        void loadAutoSources();
      }
      if (sourceSignature !== resultSignature) {
        resultSignature = sourceSignature;
        void restoreCompletedResults();
      }
    }

    function shuffle(entries) {
      const copy = [...entries];
      for (let index = copy.length - 1; index > 0; index--) {
        const pick = Math.floor(Math.random() * (index + 1));
        [copy[index], copy[pick]] = [copy[pick], copy[index]];
      }
      return copy;
    }

    function add(entry, track, shot) {
      if (entry.type === 'image' && track === null) {
        message = '图片需要先转换为视频片段，请点素材旁的「先转为视频」；已有时间线保留。';
        return;
      }
      const lane = track === null ? draft.clips : draft.audio;
      const start = lane.reduce(
        (last, current) =>
          (current.track ?? 0) === (track ?? 0) ? Math.max(last, end(current)) : last,
        0
      );
      const duration = Math.min(
        shot?.duration || entry.duration || (entry.type === 'image' ? 3 : 5),
        MAX_TIME - start
      );
      if (duration < 0.05) throw new Error('这个轨道已达到六小时上限。');
      const created = {
        id: global.crypto.randomUUID(),
        assetId: entry.id,
        start,
        in: 0,
        duration,
        volume: 1
      };
      if (track !== null) created.track = track;
      if (shot) created.shotId = shot.id;
      lane.push(created);
      selectedClip = created.id;
      playhead = start;
      setDirty();
    }

    function run(work) {
      if (pending) return pending;
      error = '';
      pending = Promise.resolve()
        .then(work)
        .finally(() => {
          pending = null;
          if (!disposed) toolBusy ? status() : render();
        });
      status();
      return pending;
    }

    function flush() {
      // A failed recovery read must not trap an untouched workbench. The saved
      // timeline and unread recovery both remain intact when navigation leaves.
      if (recoveryReadFailed && !changed) return Promise.resolve(project);
      if (recoveryReadFailed) loadDurableRecovery();
      if (recoveryLoading)
        return recoveryReady.then(
          () => flush(),
          (cause) => {
            if (!changed && !disposed && currentOwner()) return project;
            throw cause;
          }
        );
      if (pending) return pending;
      if (!changed) return Promise.resolve(project);
      if (blockedReason) return Promise.reject(new Error(blockedReason));
      return run(async () => {
        assertActive();
        for (const entry of allClips()) {
          if (
            !Number.isFinite(entry.start) ||
            !Number.isFinite(entry.in) ||
            !Number.isFinite(entry.duration) ||
            !Number.isFinite(entry.volume) ||
            entry.start < 0 ||
            entry.in < 0 ||
            entry.duration < 0.05 ||
            entry.volume < 0 ||
            entry.volume > 4 ||
            end(entry) > MAX_TIME ||
            entry.in + entry.duration > MAX_TIME
          )
            throw new Error(
              '片段属性无效。起点和入点不能为负，时长至少 0.05 秒，片段不能超出 6 小时。'
            );
        }
        let next;
        try {
          next = await save(structuredClone(draft), baseRevision);
        } catch (cause) {
          assertActive();
          if (cause.code === 'revision_conflict') {
            const latest = await reload();
            assertActive();
            if (sameTimeline(copyTimeline(latest), draft)) next = latest;
            else if (sameTimeline(copyTimeline(latest), baseTimeline)) {
              next = await save(structuredClone(draft), latest.revision);
            } else {
              cause.message =
                '时间线已在其他操作中更新。你的调整仍保留着，可重试保存，或重新读取已保存的时间线。';
              throw cause;
            }
          } else {
            if (cause.code === 'workflow_prerequisite') blockedReason = cause.message;
            throw cause;
          }
        }
        assertActive();
        if (!disposed) {
          project = next;
          draft = copyTimeline(next);
          baseRevision = next.revision;
          baseTimeline = copyTimeline(next);
          changed = false;
          clearRecovery();
          await clearDurableRecovery();
          message = '时间线已保存。';
          rememberPosition();
        }
        return next;
      }).catch((cause) => {
        if (!disposed && currentOwner()) {
          error = cause.message || String(cause);
          preserveDraft();
          status();
        }
        throw cause;
      });
    }

    async function click(event) {
      if (event.target.closest('[data-image-video-handoff]')) {
        event.preventDefault();
        await flush();
        if (!disposed && currentOwner()) global.openVideoCapability?.('image-to-video', project.id);
        return;
      }
      if (event.target.closest('[data-auto-refresh-sources]')) {
        event.preventDefault();
        if (!pending && !toolBusy && !autoSourcesLoading && !recoveryLoading)
          await loadAutoSources();
        return;
      }
      const saveVideo = event.target.closest('[data-save-completed-video]');
      if (saveVideo) {
        event.preventDefault();
        if (savingVideo || toolBusy || pending || recoveryLoading) return;
        const resultId = saveVideo.dataset.saveCompletedVideo;
        const projectId = project.id;
        const notify = (text) => {
          if (
            disposed ||
            project.id !== projectId ||
            finishedResultId !== resultId ||
            !currentOwner()
          )
            return;
          const box = root.querySelector('[data-video-save-message]');
          if (box) box.textContent = text;
        };
        savingVideo = true;
        saveVideo.disabled = true;
        saveVideo.textContent = '正在保存视频…';
        try {
          const saved = await global.studio.saveCompletedVideo(projectId, resultId);
          if (!saved?.ok) throw new Error(saved?.error?.message || '视频未能保存，请重试。');
          notify(
            saved.cancelled
              ? '已取消另存，成片仍保存在本项目中。'
              : `视频已保存：${saved.path || saved.result?.path || '你选择的位置'}`
          );
          const path = saved.path || saved.result?.path;
          if (!saved.cancelled && path) {
            const box = root.querySelector('[data-video-save-message]');
            if (
              box &&
              !disposed &&
              project.id === projectId &&
              finishedResultId === resultId &&
              currentOwner()
            ) {
              const open = document.createElement('button');
              open.type = 'button';
              open.textContent = '打开所在文件夹';
              open.onclick = () => global.studio.revealSavedFile?.(path);
              const copy = document.createElement('button');
              copy.type = 'button';
              copy.textContent = '复制路径';
              copy.onclick = () => global.studio.copyText?.(path);
              box.append(open, copy);
            }
          }
        } catch (cause) {
          notify(cause.message || '视频未能保存，请重试。');
        } finally {
          savingVideo = false;
          if (!disposed && project.id === projectId && currentOwner()) status();
        }
        return;
      }
      const autoSelect = event.target.closest('[data-auto-select]');
      if (autoSelect) {
        if (toolBusy || pending) return;
        const selectAll = autoSelect.dataset.autoSelect === 'all';
        autoAssetIds = new Set(
          selectAll
            ? assets()
                .filter((entry) => entry.type === 'video')
                .map((entry) => entry.id)
            : []
        );
        root.querySelectorAll('[data-auto-asset]').forEach((entry) => {
          entry.checked = autoAssetIds.has(entry.dataset.autoAsset);
        });
        updateAutoSelection();
        return;
      }
      const fillSubtitles = event.target.closest('[data-tool-fill-subtitles]');
      if (fillSubtitles) {
        event.preventDefault();
        const srt = String(root.querySelector('[data-tool-transcript]')?.value || '').trim();
        if (!srt) {
          message = '';
          error = '转写框还是空的，请先运行本机转写。';
          status();
          return;
        }
        const host = root.querySelector('[data-edit-processing]');
        const enabled = host?.querySelector('[data-process="subtitles.enabled"]');
        const field = host?.querySelector('[data-process="subtitles.srt"]');
        if (!enabled || !field) {
          error = '画面处理面板没有加载，请重启软件后重试。';
          status();
          return;
        }
        enabled.checked = true;
        enabled.dispatchEvent(new Event('change', { bubbles: true }));
        field.value = srt;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        message = '字幕已填入画面处理，渲染时间线时会烧录到成片。';
        error = '';
        status();
        return;
      }
      const effectChoice = event.target.closest('[data-effect-choice]');
      if (effectChoice) {
        event.preventDefault();
        const hidden = root.querySelector('[data-tool-effect]');
        if (hidden) hidden.value = effectChoice.dataset.effectChoice;
        root.querySelectorAll('[data-effect-choice]').forEach((choice) => {
          choice.classList.toggle('active', choice === effectChoice);
        });
        return;
      }
      if (event.target.closest('[data-tool-copy-srt], [data-tool-save-srt]')) {
        try {
          if (event.target.closest('[data-tool-save-srt]')) {
            const result = await global.studio?.saveSrt?.(transcriptText);
            if (result?.cancelled) return;
            if (!result?.ok) throw new Error(result?.error?.message || '当前窗口无法导出 SRT。');
            message = '已导出 SRT。';
          } else {
            if (global.studio?.copyText) await global.studio.copyText(transcriptText);
            else await navigator.clipboard.writeText(transcriptText);
            message = '已复制 SRT。';
          }
          error = '';
        } catch (cause) {
          error = cause.message;
        }
        status();
        return;
      }
      const tool = event.target.closest('[data-tool-run]');
      if (tool) {
        event.preventDefault();
        return runTool(tool.dataset.toolRun);
      }
      const target = event.target.closest('[data-edit-action]');
      if (!target || pending || toolBusy || recoveryLoading) return;
      const { editAction: action, value } = target.dataset;
      if (!project.id && !['import-assets', 'import-folder'].includes(action)) return;
      if (blockedReason && mutations.has(action)) return;
      try {
        if (action === 'import-assets' || action === 'import-folder') {
          event.preventDefault();
          event.stopPropagation();
          if (importDraft) return await importDraft(action === 'import-folder');
          await flush();
          assertActive();
          const method =
            action === 'import-folder' ? global.studio?.importFolder : global.studio?.importFiles;
          if (!method) throw new Error('当前窗口没有连接本地素材导入。');
          const imported = await method(project.id, project.revision);
          if (!imported || imported.cancelled) return;
          if (!imported.ok) throw new Error(imported.error?.message || '导入素材失败。');
          const next = await reload();
          project = next;
          draft = copyTimeline(next);
          baseRevision = next.revision;
          baseTimeline = copyTimeline(next);
          changed = false;
          selectedClip = '';
          playhead = 0;
          message = `已导入 ${imported.imported?.length || 0} 份素材。${imported.notice || ''}`;
          error = '';
          render();
          return;
        }
        if (action === 'preview-asset') {
          previewAssetId = value;
          selectedClip = '';
          selectedShot = '';
        } else if (action === 'select') {
          selectedClip = value;
          selectedShot = '';
          playhead = clip().start;
        } else if (action === 'shot') {
          selectedClip = '';
          selectedShot = value;
          previewAssetId = '';
        } else if (action === 'add-picture') add(asset(value), null);
        else if (action === 'add-all-pictures') {
          const unused = assets().filter(
            (entry) =>
              entry.type !== 'audio' && !draft.clips.some((clip) => clip.assetId === entry.id)
          );
          const addedDuration = unused.reduce(
            (total, entry) => total + (entry.duration || (entry.type === 'image' ? 3 : 5)),
            0
          );
          const last = draft.clips.reduce((total, entry) => Math.max(total, end(entry)), 0);
          if (last + addedDuration > MAX_TIME)
            throw new Error('全部加入后会超过六小时，请逐段选择需要的素材。');
          for (const entry of unused) add(entry, null);
        } else if (action === 'add-environment') add(asset(value), 0);
        else if (action === 'add-music') add(asset(value), 1);
        else if (action === 'seed') {
          const adoptedShots = shots.filter((shot) => adopted(shot));
          if (adoptedShots.reduce((seconds, shot) => seconds + shot.duration, 0) > MAX_TIME)
            throw new Error('已采用镜头的总时长超过六小时。');
          for (const shot of adoptedShots) add(adopted(shot), null, shot);
          selectedClip = draft.clips[0].id;
          playhead = draft.clips[0].start;
        } else if (action === 'seed-random') {
          const adoptedShots = shots.filter((shot) => adopted(shot));
          if (adoptedShots.reduce((seconds, shot) => seconds + shot.duration, 0) > MAX_TIME)
            throw new Error('已采用镜头的总时长超过六小时。');
          for (const shot of shuffle(adoptedShots)) add(adopted(shot), null, shot);
          selectedClip = draft.clips[0].id;
          playhead = draft.clips[0].start;
        } else if (action === 'compact') {
          draft.clips.sort((a, b) => a.start - b.start);
          compactPicture();
          message = '主画面已连续排列；独立音轨保留原来的位置，请预览核对。';
        } else if (action === 'remove') {
          draft.clips = draft.clips.filter((entry) => entry.id !== selectedClip);
          draft.audio = draft.audio.filter((entry) => entry.id !== selectedClip);
          selectedClip = '';
          setDirty();
        } else if (action === 'save') return await flush();
        else if (action === 'reload') {
          if (changed && !global.confirm('重新读取会放弃未保存的时间线修改。继续吗？')) return;
          return await run(async () => {
            const next = await reload();
            if (disposed) return;
            if (!(await clearDurableRecovery()))
              throw new Error('恢复稿暂时无法清理，当前调整仍保留，请稍后重试重新读取。');
            project = next;
            draft = copyTimeline(next);
            baseRevision = next.revision;
            baseTimeline = copyTimeline(next);
            changed = false;
            clearRecovery();
            selectedClip = '';
            playhead = 0;
            restorePosition();
            message = '已重新读取本机时间线。';
          });
        }
        rememberPosition();
        render();
        if (action === 'preview-asset')
          root.querySelector('.video-preview')?.scrollIntoView({ block: 'nearest' });
      } catch (cause) {
        if (disposed) return;
        error = cause.message || String(cause);
        status();
      }
    }

    function input(event) {
      if (event.target.matches('[data-auto-instruction]')) {
        autoInstruction = event.target.value;
        return;
      }
      if (event.target.matches('[data-auto-duration]')) {
        autoDuration = event.target.value;
        return;
      }
      if (event.target.matches('[data-tool-semantic-script]')) {
        semanticText = event.target.value;
        return;
      }
      if (pending || toolBusy || recoveryLoading) return;
      if (event.target.hasAttribute('data-edit-playhead')) {
        playhead = Number(event.target.value);
        selectedShot = '';
        const previous = clip();
        const next = contains(previous, playhead) ? previous : at(playhead);
        selectedClip = next?.id || '';
        if (previous !== next || !next) {
          root.querySelector('.video-preview').outerHTML = previewMarkup();
          root.querySelector('.video-edit-properties').outerHTML = propertiesMarkup();
          bindPreview();
        }
        root
          .querySelectorAll('[data-edit-action="select"], [data-edit-action="shot"]')
          .forEach((el) => {
            el.setAttribute(
              'aria-pressed',
              String(el.dataset.editAction === 'select' && el.dataset.value === selectedClip)
            );
          });
        if (next)
          seekPreview(root.querySelector('.video-preview video, .video-preview audio'), next);
        updatePlayhead();
        if (Date.now() - lastStored >= 1000) rememberPosition();
        return;
      }
      const field = event.target.dataset.editField;
      const current = clip();
      if (!current || !field || blockedReason) return;
      if (Object.is(current[field], event.target.valueAsNumber)) return;
      const preview = root.querySelector('.video-preview video, .video-preview audio');
      current[field] = event.target.valueAsNumber;
      const warning = root.querySelector('[data-edit-gap-warning]');
      if (warning) warning.textContent = gapWarning();
      const totalLabel = root.querySelector('[data-edit-total]');
      if (totalLabel) totalLabel.textContent = time(duration());
      const range = root.querySelector('[data-preview-range]');
      if (range && Number.isFinite(current.in) && Number.isFinite(current.duration))
        range.textContent = clipPreviewDetail(current);
      setDirty();
      const interval = root.querySelector(`[data-edit-interval="${CSS.escape(current.id)}"]`);
      if (interval && Number.isFinite(current.start) && Number.isFinite(current.duration))
        interval.textContent = `${time(current.start)} · ${time(current.duration)}`;
      if (field === 'start' && current.start >= 0) playhead = current.start;
      playhead = Math.min(playhead, duration());
      updatePlayhead();
      if (preview && field === 'volume' && current.volume >= 0 && current.volume <= 4)
        preview.volume = Math.min(current.volume, 1);
      if (preview && field === 'in' && current.in >= 0) seekPreview(preview, current);
      status();
    }

    async function change(event) {
      rememberPosition();
      if (event.target.matches('[data-completed-result]')) {
        if (toolBusy || pending || savingVideo) return;
        const item = completedResults.find((entry) => entry.id === event.target.value);
        if (item) {
          finishedResultId = item.id;
          completedAssetId = item.outputAssetId;
          previewAssetId = completedAssetId;
          selectedClip = '';
          selectedShot = '';
          refreshCompletedResultActions();
          const preview = root.querySelector('.video-preview');
          if (preview) preview.outerHTML = previewMarkup();
          bindPreview();
        }
        return;
      }
      if (event.target.matches('[data-auto-asset]')) {
        autoAssetIds = new Set(
          [...root.querySelectorAll('[data-auto-asset]:checked')].map(
            (entry) => entry.dataset.autoAsset
          )
        );
        updateAutoSelection();
        return;
      }
      if (event.target.matches('[data-auto-fps]')) {
        autoFps = Number(event.target.value);
        return;
      }
      if (event.target.matches('[data-auto-output-profile]')) {
        autoOutputProfile = event.target.value;
        if (autoOutputProfile === '1080p60-high') autoFps = 60;
        const fpsSelect = root.querySelector('[data-auto-fps]');
        if (fpsSelect) {
          fpsSelect.value = String(autoFps);
          fpsSelect.disabled = autoOutputProfile === '1080p60-high';
        }
        return;
      }
      if (event.target.matches('[data-timeline-output-profile]')) {
        timelineOutputProfile = event.target.value;
        return;
      }
      if (event.target.matches('[data-auto-aspect]')) {
        autoAspectRatio = event.target.value;
        return;
      }
      if (event.target.matches('[data-semantic-source]')) {
        semanticText = root.querySelector('[data-tool-semantic-script]')?.value || semanticText;
        semanticSource = event.target.value;
        render();
        return;
      }
      if (event.target.matches('[data-semantic-script-file]') && event.target.value) {
        const selected = asset(event.target.value);
        const field = root.querySelector('[data-tool-semantic-script]');
        if (selected?.type !== 'text' || !field) return;
        try {
          if (selected.size > 256000)
            throw new Error('文案素材超过 256 KB，请截取需要匹配的段落。');
          const response = await fetch(assetUrl(selected.id, project.id));
          if (!response.ok) throw new Error('读取文案素材失败。');
          const value = await response.text();
          if (value.length > 8000) throw new Error('文案素材超过 8000 字，请先截取所需段落。');
          field.value = semanticText = value;
        } catch (cause) {
          const box = root.querySelector('[data-tool-error]');
          if (box) box.textContent = cause.message;
        }
        return;
      }
    }
    let draggedClip = '';
    const dragStart = (event) => {
      const target = event.target.closest('[draggable="true"][data-edit-action="select"]');
      if (!target || pending || toolBusy || recoveryLoading || blockedReason)
        return event.preventDefault();
      draggedClip = target.dataset.value;
      event.dataTransfer?.setData('text/plain', draggedClip);
    };
    const dragOver = (event) => {
      if (draggedClip && event.target.closest('[draggable="true"][data-edit-action="select"]'))
        event.preventDefault();
    };
    const dragEnd = () => {
      draggedClip = '';
    };
    const dropClip = (event) => {
      const target = event.target.closest('[draggable="true"][data-edit-action="select"]');
      if (!target || !draggedClip || pending || toolBusy || recoveryLoading || blockedReason)
        return;
      event.preventDefault();
      const id = draggedClip;
      draggedClip = '';
      if (id === target.dataset.value) return;
      const ordered = [...draft.clips].sort((a, b) => a.start - b.start);
      const item = ordered.find((c) => c.id === id);
      if (!item) return;
      draft.clips = ordered.filter((c) => c !== item);
      draft.clips.splice(
        draft.clips.findIndex((c) => c.id === target.dataset.value),
        0,
        item
      );
      compactPicture();
      message = '画面顺序已调整并连续排列；独立音轨位置未变，请预览核对。';
      render();
    };
    root.addEventListener('dragstart', dragStart);
    root.addEventListener('dragover', dragOver);
    root.addEventListener('dragend', dragEnd);
    root.addEventListener('drop', dropClip);
    root.addEventListener('click', click);
    root.addEventListener('input', input);
    root.addEventListener('change', change);
    return {
      update,
      flush,
      preserveDraft: persistRecovery,
      suspendDraft() {
        if (
          pending ||
          toolBusy ||
          (recovery ? persistedRecovery !== recoverySnapshot() : !preserveDraft())
        )
          return false;
        changed = false;
        return true;
      },
      getSaveState: () => ({
        dirty: changed,
        saving: !!pending || recoveryLoading,
        busy: toolBusy,
        error: error || blockedReason
      }),
      hasUnsaved: () => changed || !!pending || toolBusy || recoveryLoading,
      isBusy: () => !!pending || toolBusy || recoveryLoading,
      dispose() {
        rememberPosition();
        processingPanel?.dispose?.();
        processingPanel = null;
        disposed = true;
        root.removeEventListener('dragstart', dragStart);
        root.removeEventListener('dragover', dragOver);
        root.removeEventListener('dragend', dragEnd);
        root.removeEventListener('drop', dropClip);
        root.removeEventListener('click', click);
        root.removeEventListener('input', input);
        root.removeEventListener('change', change);
      }
    };
  }
  global.SJVideoEdit = { mount };
})(window);
