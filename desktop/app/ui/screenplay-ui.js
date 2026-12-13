/* Durable screenplay workspace. All content comes from the current project and Host. */
(function (global) {
  'use strict';
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const copy = (value) => JSON.parse(JSON.stringify(value));
  function localTime(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime())
      ? date.toLocaleString('zh-CN', { hour12: false })
      : '—';
  }
  const STATUS = {
    queued: '等待执行',
    running: '正在生成',
    ready: '候选待采用',
    stale: '来源已变化',
    failed: '未完成',
    interrupted: '已中断',
    cancelled: '已停止',
    adopted: '已采用'
  };
  const KIND = {
    adapt: '原文改编',
    summary: '故事概要',
    plan: '分镜规划',
    storyboard: '文字分镜',
    assets: '资产提取'
  };
  const CATEGORY = { character: '角色', scene: '场景', object: '道具' };
  const GUIDE_STEPS = [
    ['script', '剧本', 'AI 生成剧本'],
    ['assets', '资产图', 'AI 分析资产并出图'],
    ['shots', '分镜和提示词', 'AI 生成分镜和视频提示词'],
    ['video', '视频', '自动生成视频']
  ];
  const GUIDE_HELP = {
    script: '把当前绑定的小说或文章原文改编成分集剧本。',
    assets: 'AI 从本集剧本提取角色、场景和道具，自动生成缺少的资产图。',
    shots: 'AI 按场景写分镜和每个镜头的视频提示词，再用角色、场景和道具图生成分镜图。',
    video: '按顺序用分镜图和视频提示词生成镜头，完成后自动合成这一集。'
  };
  const button = (label, action, value = '', cls = '') =>
    `<button type="button" class="${cls}" data-screenplay-action="${action}" data-value="${esc(value)}">${esc(label)}</button>`;
  const field = (key, label, value = '', options = {}) =>
    `<label>${esc(label)}${options.area ? `<textarea data-sp-field="${key}" ${options.large ? 'class="sp-manuscript"' : ''} ${options.max ? `maxlength="${options.max}"` : ''}>${esc(value)}</textarea>` : `<input data-sp-field="${key}" type="${options.type || 'text'}" value="${esc(value)}" ${options.max ? `maxlength="${options.max}"` : ''} ${options.type === 'number' ? 'step="0.05" min="0.05" max="21600"' : ''}>`}</label>`;
  const select = (key, label, values, value) =>
    `<label>${esc(label)}<select data-sp-field="${key}">${values.map(([id, name]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label>`;
  const empty = (text) => `<p class="sp-empty">${esc(text)}</p>`;
  const defaultVideoResolutions = ['540p', '720p', '1080p'];
  const MULTIMODAL_MODE = 'multimodal-to-video';
  const VIDEO_REFERENCE_LABELS = { image: '图片', video: '视频', audio: '音频' };
  const resolutionOptions = (provider) =>
    (provider?.videoCapabilities?.resolutions || defaultVideoResolutions).map((value) => [
      value,
      value
    ]);
  function fitVideoOptions(data, provider) {
    const caps = provider?.videoCapabilities;
    if (!caps) {
      if (!defaultVideoResolutions.includes(data.resolution)) data.resolution = '720p';
      if (data.ratio === 'adaptive') data.ratio = '9:16';
      if (Number(data.duration) > 10) data.duration = '5';
      if (data.mode === MULTIMODAL_MODE) data.mode = 'text-to-video';
      return;
    }
    if (!caps.resolutions.includes(data.resolution)) data.resolution = caps.defaults.resolution;
    if (data.mode && !caps.modes.includes(data.mode)) data.mode = caps.modes[0];
    if (caps.offPeak === false && data.queue === 'offPeak') data.queue = '';
    if (data.ratio && !caps.ratios.includes(data.ratio)) data.ratio = caps.ratios[0];
    if (
      data.duration &&
      (Number(data.duration) < caps.minDuration || Number(data.duration) > caps.maxDuration)
    )
      data.duration = String(caps.defaults.duration);
  }

  function supportsVideoReference(asset, limits) {
    const type = asset.type;
    return (
      limits?.[type] > 0 && (!limits.formats?.[type] || limits.formats[type].includes(asset.mime))
    );
  }

  function videoReferenceForm(data, assets, limits, usesCanvas) {
    const selectedIds = data.referenceAssetIds || [];
    const selected = selectedIds
      .map((id) => assets.find((asset) => asset.id === id))
      .filter(Boolean);
    const available = assets.filter(
      (asset) => supportsVideoReference(asset, limits) && !selectedIds.includes(asset.id)
    );
    const counts = { image: 0, video: 0, audio: 0 };
    const rows = selected.map((asset) => {
      const mention = `@${VIDEO_REFERENCE_LABELS[asset.type]}${++counts[asset.type]}`;
      return `<li>${usesCanvas ? `<strong>${esc(mention)}</strong> ` : ''}${esc(asset.name)} ${button('移除', 'removeVideoReference', asset.id)}</li>`;
    });
    const canAdd = selected.length < limits.max;
    const choices = available.filter((asset) => counts[asset.type] < limits[asset.type]);
    const note = Object.keys(VIDEO_REFERENCE_LABELS)
      .filter((type) => limits[type])
      .map((type) => `最多 ${limits[type]} ${VIDEO_REFERENCE_LABELS[type]}`)
      .join('、');
    return `<fieldset><legend>全能参考</legend><p>已选 ${selected.length} / ${limits.max} 项。${esc(note)}。</p>${rows.length ? `<ul>${rows.join('')}</ul>` : ''}${
      canAdd && choices.length
        ? select(
            'modal.nextReferenceAssetId',
            '选择作品素材',
            [
              ['', '请选择'],
              ...choices.map((asset) => [
                asset.id,
                `${VIDEO_REFERENCE_LABELS[asset.type]} · ${asset.name}`
              ])
            ],
            ''
          )
        : ''
    }${canAdd ? button('导入本机参考素材', 'importVideoReferences') : ''}${usesCanvas ? '<p>提示词可以用上方标号指定用法，例如「@图片1 的角色沿用 @视频1 的动作」。</p>' : ''}</fieldset>`;
  }

  async function readDocument(file, command) {
    if (!/\.(txt|md|docx)$/i.test(file.name) || file.size > 8 * 1024 * 1024)
      throw new Error('请选择不超过 8 MiB 的 TXT、Markdown 或 DOCX 文件。');
    const bytes = await file.arrayBuffer();
    if (/\.docx$/i.test(file.name)) {
      const array = new Uint8Array(bytes);
      const chunks = [];
      for (let offset = 0; offset < array.length; offset += 16384)
        chunks.push(String.fromCharCode(...array.subarray(offset, offset + 16384)));
      return command('screenplay.document.read', {
        name: file.name,
        dataBase64: global.btoa(chunks.join(''))
      });
    }
    try {
      return {
        title: file.name.replace(/\.(txt|md)$/i, ''),
        content: new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      };
    } catch {
      throw new Error(`${file.name} 不是 UTF-8 文本，请另存为 UTF-8 后再导入。`);
    }
  }

  function mount(hooks) {
    const root = hooks.root;
    const editSurface = hooks.surface === 'edit';
    const account = () => global.SJAccess?.accountId?.() || null;
    const canUse = () => global.SJAccess?.canUse?.() !== false;
    const accessOwner = account();
    let canEdit = canUse();
    const sameAccess = () => account() === accessOwner && (!canEdit || canUse());
    let accessInvalidated = false;
    const state = {
      project: null,
      data: null,
      projects: [],
      projectId: hooks.projectId || null,
      episodeId: hooks.initialEpisodeId || '',
      tab: 'script',
      advanced: false,
      guide: null,
      guideError: '',
      filter: '',
      sort: 'time_desc',
      listLayout: readLayout(),
      category: '',
      draft: null,
      dirty: false,
      modal: null,
      busy: false,
      error: '',
      pollError: '',
      message: '',
      runs: [],
      imageTasks: [],
      imageHistoryOpen: new Set(),
      videoTasks: [],
      assemblyJobs: [],
      assemblyOutputProfile: 'standard',
      task: null,
      selectedShots: new Set(),
      disposed: false,
      epoch: 0,
      saving: Promise.resolve(),
      loading: true,
      needsSync: false,
      searchEpoch: 0
    };
    let timer = null,
      searchTimer = null,
      videoEditor = null;
    const recovery = global.SJLocalStorage;
    const formRecoveryKey =
      'reignix.close-draft.screenplay-form.' +
      encodeURIComponent(accessOwner || 'guest') +
      '.' +
      encodeURIComponent(state.projectId || 'list');
    let recoveryLoaded = false;
    let savedForm = null;
    let formRecoveryBlocked = false;
    let episodeRecovery = null;
    let checkpointNotice = '';
    const formSnapshot = () =>
      JSON.stringify({ revision: state.project?.revision ?? null, modal: state.modal });
    function restoreFormRecovery() {
      if (recoveryLoaded) return;
      recoveryLoaded = true;
      try {
        const snapshot = recovery?.getItem(formRecoveryKey);
        const recovered = JSON.parse(snapshot || 'null');
        if (
          recovered?.revision === (state.project?.revision ?? null) &&
          recovered?.modal?.dirty === true &&
          recovered.modal.data
        ) {
          savedForm = snapshot;
          state.modal = recovered.modal;
        } else if (snapshot) formRecoveryBlocked = true;
      } catch {
        formRecoveryBlocked = true;
      }
    }
    function persistFormRecovery() {
      if (!state.modal?.dirty) return;
      const snapshot = formSnapshot();
      if (snapshot === savedForm) return;
      if (formRecoveryBlocked)
        throw new Error('保留了旧版本的剧本表单草稿，请直接保存当前表单。');
      if (new TextEncoder().encode(snapshot).byteLength > 512 * 1024)
        throw new Error('剧本表单恢复草稿超过 512 KB，请直接保存当前表单。');
      if (!recovery?.saveDraft) throw new Error('剧本表单草稿暂时无法写入资料目录。');
      recovery.saveDraft(formRecoveryKey, snapshot);
      savedForm = snapshot;
    }
    function clearFormRecovery() {
      if (!savedForm) return;
      recovery.saveDraft(formRecoveryKey, null);
      savedForm = null;
    }
    function showCheckpointError(error) {
      checkpointNotice = error?.message || '';
      const notice = root.querySelector('[data-sp-checkpoint]');
      if (notice) notice.textContent = checkpointNotice;
    }
    function markFormDirty(modal = state.modal) {
      modal.dirty = true;
      try {
        persistFormRecovery();
        showCheckpointError(null);
      } catch (error) {
        showCheckpointError(error);
      }
    }
    function restoreEpisodeRecovery() {
      episodeRecovery = null;
      if (!state.draft) return;
      const checkpoint = global.SJEditorRecovery?.bind({
        kind: 'screenplay-episode', projectId: state.projectId, slot: state.episodeId
      });
      if (!checkpoint) return;
      episodeRecovery = { checkpoint, raw: null, blocked: false };
      try {
        const restored = checkpoint.read();
        if (!restored) return;
        if (JSON.stringify(restored.data) === JSON.stringify(state.draft)) {
          checkpoint.clear(restored.raw);
          return;
        }
        if (restored.basis !== state.project.revision || restored.data?.id !== state.episodeId) {
          episodeRecovery.blocked = true;
          showCheckpointError(Error('保留了旧版本的分集草稿，当前作品版本未被覆盖。'));
          return;
        }
        episodeRecovery.raw = restored.raw;
        state.draft = restored.data;
        state.dirty = true;
        notify('已恢复本机分集草稿，请核对后保存。');
      } catch (error) {
        episodeRecovery.blocked = true;
        showCheckpointError(error);
      }
    }
    function checkpointEpisode() {
      if (!episodeRecovery || episodeRecovery.blocked) return;
      try {
        episodeRecovery.raw = episodeRecovery.checkpoint.save(state.project.revision, state.draft);
        showCheckpointError(null);
      } catch (error) {
        showCheckpointError(error);
      }
    }
    function clearEpisodeRecovery() {
      if (!episodeRecovery?.raw) return;
      try {
        episodeRecovery.checkpoint.clear(episodeRecovery.raw);
        episodeRecovery.raw = null;
      } catch (error) {
        showCheckpointError(error);
      }
    }
    function readLayout() {
      try {
        return (global.SJLocalStorage || global.localStorage).getItem(
          'reignix.screenplay.list-layout'
        ) === 'list'
          ? 'list'
          : 'grid';
      } catch {
        return 'grid';
      }
    }
    const currentAccess = () => !state.disposed && sameAccess();
    const command = (name, args = {}, isCurrent = editSurface ? currentAccess : undefined) =>
      hooks.command(name, args, isCurrent);
    const owned = (epoch, owner) =>
      !state.disposed &&
      (!editSurface || sameAccess()) &&
      state.epoch === epoch &&
      state.projectId === owner;
    const episode = () => state.data?.episodes.find((e) => e.id === state.episodeId);
    const shot = (id) => state.project.shots.find((s) => s.id === id);
    const asset = (id) => state.data.assets.find((a) => a.id === id);
    const thumbnail = (id, label) => {
      if (
        !id ||
        !hooks.assetUrl ||
        !state.project.assets.some((a) => a.id === id && a.type === 'image')
      )
        return '';
      return `<img class="sp-thumbnail" src="${esc(hooks.assetUrl(id, state.projectId))}" alt="${esc(label)}" loading="lazy">`;
    };
    const args = (extra = {}) => ({
      projectId: state.projectId,
      expectedRevision: state.project.revision,
      ...extra
    });
    const options = () => state.data.episodes.map((e) => [e.id, e.title]);
    const notify = (message) => {
      state.message = message;
      state.error = '';
    };
    function assertOpen() {
      if (state.disposed) throw new Error('剧本工作区已经关闭');
    }
    function setWorkspace(current) {
      state.project = current.project;
      state.data = current.screenplay;
      state.teamRecords = current.teamRecords || [];
      state.needsSync = current.needsSync;
      state.editBlockedReason = current.editBlockedReason;
    }
    async function accept(p, epoch, owner) {
      if (!owned(epoch, owner)) return false;
      state.project = p;
      const fresh = await command('screenplay.get', { projectId: owner });
      if (!owned(epoch, owner)) return false;
      setWorkspace(fresh);
      if (!state.data.episodes.some((e) => e.id === state.episodeId))
        state.episodeId = state.data.episodes[0]?.id || '';
      await hooks.onProjectSaved?.(state.project);
      return true;
    }
    function resetDraft() {
      const e = episode();
      state.draft = e ? copy(e) : null;
      state.dirty = false;
    }
    async function readMedia(owner) {
      const [images, videos, assembly] = await Promise.allSettled([
        command('generation.list', { projectId: owner }),
        command('screenplay.video.list', { projectId: owner }),
        command('screenplay.video.assembly.list', { projectId: owner })
      ]);
      return {
        ...(images.status === 'fulfilled'
          ? {
              imageTasks: (images.value.tasks || []).filter(
                (t) => t.kind === 'image' && /^screenplay-(?:shot-)?image:/.test(t.requestId || '')
              )
            }
          : {}),
        ...(videos.status === 'fulfilled' ? { videoTasks: videos.value.batches || [] } : {}),
        ...(assembly.status === 'fulfilled' ? { assemblyJobs: assembly.value.jobs || [] } : {})
      };
    }
    async function readGuide(owner, episodeId) {
      try {
        const guide = await command('screenplay.guide.get', {
          projectId: owner,
          ...(episodeId ? { episodeId } : {})
        });
        return { guide, guideError: '' };
      } catch (error) {
        return { guide: null, guideError: error.message || String(error) };
      }
    }
    async function load() {
      const epoch = ++state.epoch,
        owner = state.projectId;
      state.loading = true;
      render();
      try {
        if (!owner) {
          const app = await command('app.state');
          if (!owned(epoch, owner)) return;
          state.projects = (app.projects || []).filter(
            (p) => p.type === 'script' || p.type === 'bundle'
          );
        } else {
          const [current, runs, media] = await Promise.all([
            command('screenplay.get', { projectId: owner }),
            command('screenplay.run.list', { projectId: owner }),
            readMedia(owner)
          ]);
          if (!owned(epoch, owner)) return;
          setWorkspace(current);
          state.runs = runs;
          Object.assign(state, media);
          if (!state.data.episodes.some((e) => e.id === state.episodeId))
            state.episodeId = state.data.episodes[0]?.id || '';
          resetDraft();
          restoreEpisodeRecovery();
          const guide = await readGuide(owner, state.episodeId);
          if (!owned(epoch, owner)) return;
          Object.assign(state, guide);
        }
        state.loading = false;
        state.error = '';
        state.pollError = '';
        restoreFormRecovery();
        render();
        schedule();
      } catch (error) {
        if (!owned(epoch, owner)) return;
        state.loading = false;
        state.error = error.message || String(error);
        render();
      }
    }
    const mediaStatus = {
      queued: '等待提交',
      running: '正在合成',
      submitting: '正在提交',
      processing: '正在生成',
      downloading: '正在保存文件',
      complete: '已生成',
      failed: '生成未完成',
      interrupted: '已中断',
      prepared: '已准备，尚未提交',
      awaiting_credit_approval: '待确认即梦积分',
      submission_unknown: '提交结果待核实',
      cancelled: '已停止等待',
      awaiting_external: '等待外部结果'
    };
    const runningMedia = (entry) =>
      ['queued', 'submitting', 'processing', 'downloading'].includes(entry.status);
    const hasRunningMedia = () =>
      state.imageTasks.some(runningMedia) ||
      state.videoTasks.some((b) => (b.tasks || []).some(runningMedia)) ||
      state.assemblyJobs.some((j) => ['queued', 'running'].includes(j.status));
    const activeGuide = () =>
      state.guide?.jobs?.find((j) => ['queued', 'running'].includes(j.status));
    function schedule() {
      clearTimeout(timer);
      if (
        state.disposed ||
        !state.projectId ||
        (!state.runs.some((r) => ['queued', 'running'].includes(r.status)) &&
          !hasRunningMedia() &&
          !activeGuide())
      )
        return;
      timer = setTimeout(async () => {
        const epoch = state.epoch,
          owner = state.projectId;
        try {
          const selectedEpisode = state.episodeId;
          const [runs, media, guideResult] = await Promise.all([
            command('screenplay.run.list', { projectId: owner }),
            readMedia(owner),
            readGuide(owner, selectedEpisode)
          ]);
          if (!owned(epoch, owner) || selectedEpisode !== state.episodeId) return;
          const changed = Object.entries(media).some(
            ([key, value]) => JSON.stringify(value) !== JSON.stringify(state[key])
          );
          const newGuide = guideResult.guide;
          const guideChanged = newGuide && JSON.stringify(newGuide) !== JSON.stringify(state.guide);
          if (
            (changed || newGuide?.revision > state.project.revision) &&
            !state.dirty &&
            !state.modal?.dirty &&
            !videoEditor?.hasUnsaved() &&
            !state.busy
          ) {
            const current = await command('screenplay.get', { projectId: owner });
            if (!owned(epoch, owner) || selectedEpisode !== state.episodeId) return;
            if (
              !state.dirty &&
              !state.modal?.dirty &&
              !videoEditor?.hasUnsaved() &&
              !state.busy &&
              current.project.revision >= state.project.revision
            ) {
              setWorkspace(current);
              if (!episode())
                state.episodeId = newGuide?.episodeId || state.data.episodes[0]?.id || '';
              resetDraft();
              await hooks.onProjectSaved?.(state.project);
            }
          }
          if (!owned(epoch, owner)) return;
          state.runs = runs;
          Object.assign(state, media);
          if (newGuide || !state.guide) Object.assign(state, guideResult);
          if (state.pollError) {
            state.pollError = '';
            updateNotice();
          }
          // Background completion never replaces the editor or an unsaved modal.
          const status = root.querySelector('[data-sp-run-status]');
          if (status) status.textContent = runSummary();
          if (
            !state.modal &&
            !state.dirty &&
            !state.busy &&
            (!state.advanced
              ? changed || guideChanged
              : state.tab === 'runs' || (changed && ['assets', 'shots'].includes(state.tab))) &&
            ![...root.querySelectorAll('video')].some((v) => !v.paused)
          )
            render();
        } catch (error) {
          if (owned(epoch, owner)) {
            state.pollError = `任务状态暂时未能读取：${error.message}。正在重新读取已有任务。`;
            updateNotice();
          }
        } finally {
          if (owned(epoch, owner)) schedule();
        }
      }, 1800);
    }
    function runSummary() {
      const active = state.runs.filter((r) => ['queued', 'running'].includes(r.status)).length;
      const ready = state.runs.filter((r) => r.status === 'ready').length;
      return active
        ? `${active} 个文字任务正在执行`
        : ready
          ? `${ready} 个候选等待审阅`
          : hasRunningMedia()
            ? '图片或视频任务正在执行'
            : '任务与结果按本作品保存';
    }
    async function flush({ forDesktopClose = false } = {}) {
      if (editSurface && (accessInvalidated || !sameAccess())) return;
      assertOpen();
      // A typed modal must be explicitly saved or cancelled, never silently discarded by navigation.
      if (state.modal?.dirty && !forDesktopClose)
        throw new Error('当前表单尚未保存，请先保存或取消，再离开剧本工作区。');
      const editor = videoEditor;
      try {
        await editor?.flush();
      } catch (error) {
        if (editSurface && (accessInvalidated || !sameAccess())) return;
        if (
          !forDesktopClose ||
          editor !== videoEditor ||
          !(await editor?.preserveDraft?.()) ||
          !editor.suspendDraft?.()
        )
          throw error;
      }
      state.saving = state.saving
        .catch(() => {})
        .then(async () => {
          while (state.dirty && state.draft) {
            const owner = state.projectId,
              epoch = state.epoch,
              draft = copy(state.draft);
            const p = await command('screenplay.episode.save', args({ episode: draft }));
            if (!owned(epoch, owner)) return;
            // Edits arriving during the save retain the newer draft and are saved in the next iteration.
            const unchanged = JSON.stringify(state.draft) === JSON.stringify(draft);
            if (unchanged) state.dirty = false;
            await accept(p, epoch, owner);
            if (!owned(epoch, owner)) return;
            if (unchanged) {
              clearEpisodeRecovery();
              resetDraft();
            } else checkpointEpisode();
            updateNotice();
          }
        });
      await state.saving;
      if (forDesktopClose) persistFormRecovery();
      return state.project;
    }
    async function mutate(name, extra, message) {
      const owner = state.projectId,
        epoch = state.epoch;
      const value = await command(name, args(extra));
      const p = value.project || value;
      if (owned(epoch, owner) && state.modal) state.modal.dirty = false;
      if (await accept(p, epoch, owner)) {
        resetDraft();
        if (!state.advanced) {
          const guide = await readGuide(owner, state.episodeId);
          if (owned(epoch, owner)) Object.assign(state, guide);
        }
        notify(message || '已保存');
      }
      return p;
    }
    function updateNotice() {
      const error = root.querySelector('[data-sp-error]'),
        message = root.querySelector('[data-sp-message]'),
        save = root.querySelector('[data-sp-save]');
      if (error) error.textContent = state.error || state.pollError;
      if (message) message.textContent = state.message;
      if (save) save.textContent = state.dirty ? '有未保存的编辑' : '已保存到本机作品';
    }
    function listMarkup() {
      const rows = state.projects
        .filter((p) =>
          `${p.name} ${p.brief || ''}`
            .toLocaleLowerCase()
            .includes(state.filter.toLocaleLowerCase())
        )
        .sort((a, b) =>
          state.sort.startsWith('name')
            ? a.name.localeCompare(b.name, 'zh-CN') * (state.sort === 'name_asc' ? 1 : -1)
            : String(a.updatedAt).localeCompare(String(b.updatedAt)) *
              (state.sort === 'time_asc' ? 1 : -1)
        );
      return `<header class="route-header"><div><h2>剧本创作</h2><p>管理剧本作品，在同一工作台完成资产、分镜和镜头视频。</p></div><div class="actions">${button('＋ 创建剧本', 'create', '', 'primary')}${button('从现有原文改编', 'createAdapt')}${button('刷新', 'reload')}</div></header><div class="sp-filter">${field('listFilter', '搜索作品', state.filter)}${select(
        'listSort',
        '排序',
        [
          ['time_desc', '最近更新'],
          ['time_asc', '最早更新'],
          ['name_asc', '名称升序'],
          ['name_desc', '名称降序']
        ],
        state.sort
      )}${button(state.listLayout === 'grid' ? '切换列表' : '切换宫格', 'toggleLayout')}</div><div class="sp-projects ${state.listLayout === 'list' ? 'sp-projects-list' : ''}">${rows.length ? rows.map((p) => `<article class="panel sp-project"><button type="button" class="sp-project-open" data-screenplay-action="open" data-value="${esc(p.id)}"><h3>${esc(p.name)}</h3><p>${esc(p.brief || '尚未填写作品说明')}</p><small>版本 ${p.revision} · ${esc(localTime(p.updatedAt))}</small></button><div class="actions">${button('打开', 'open', p.id)}${button('重命名', 'renameProject', p.id)}${button('导出项目包', 'exportProject', p.id)}${button('移入回收站', 'trashProject', p.id, 'danger')}</div></article>`).join('') : empty(state.projects.length ? '没有匹配的作品' : '还没有剧本。可以导入已有剧本，或选择现有小说原文开始改编。')}</div>`;
    }
    function sidebar() {
      return `<aside class="sp-episodes panel"><h3>分集</h3><div class="actions">${button('新增分集', 'newEpisode')}${button('导入 TXT / MD / DOCX', 'importEpisodes')}</div><nav aria-label="剧本分集">${state.data.episodes.map((e, i) => `<button type="button" data-screenplay-action="episode" data-value="${esc(e.id)}" ${e.id === state.episodeId ? 'aria-current="true" class="active"' : ''}>${i + 1}. ${esc(e.title)}</button>`).join('')}</nav>${state.data.episodes.length ? `<div class="actions">${button('上移', 'moveEpisode', '-1')}${button('下移', 'moveEpisode', '1')}${button('删除当前集', 'removeEpisode', '', 'danger')}${button('导出全部分集 TXT', 'exportEpisodes')}</div>` : empty('导入或新建第一集')}</aside>`;
    }
    function editorMarkup() {
      const e = state.draft;
      if (!e)
        return `<section class="panel">${empty('还没有分集。新建分集可保存已有剧本；改编任务需要先绑定小说或文章原文。')}<div class="actions">${button('新增分集', 'newEpisode', '', 'primary')}${state.project.sourceInput?.document === 'script' ? '' : button('从来源改编', 'generate', 'adapt')}</div></section>`;
      return `<section class="panel sp-editor"><div class="actions">${button('保存', 'save', '', 'primary')}${button('生成故事概要', 'generate', 'summary')}${button('生成分镜规划', 'generate', 'plan')}${button('生成文字分镜', 'generate', 'storyboard')}${button('提取资产需求', 'generate', 'assets')}<span data-sp-save>${state.dirty ? '有未保存的编辑' : '已保存到本机作品'}</span></div>${field('episode.title', '分集名称', e.title, { max: 200 })}${field('episode.content', '剧本正文', e.content, { area: true, large: true, max: 2000000 })}<details><summary>故事概要</summary>${field('episode.summary', '故事概要', e.summary, { area: true, max: 100000 })}</details><details><summary>分镜规划</summary>${field('episode.plan', '分镜规划', e.plan, { area: true, max: 300000 })}</details></section>`;
    }
    function currentShots() {
      return state.project.shots.filter(
        (s) =>
          !state.episodeId ||
          state.data.shotMeta[s.id]?.episodeId === state.episodeId ||
          !state.data.shotMeta[s.id]?.episodeId
      );
    }
    function isComicProject() {
      return (
        state.project?.type === 'script' &&
        state.project.creation?.videoFormat === 'comic' &&
        !state.project.interactiveDrama
      );
    }
    // Episode-to-canvas production links are scoped to down-market comic projects,
    // matching app.js saveCanvasSeed. Other projects use the generic canvas entry.
    function episodeCanvasButton(shots, label = '本集分镜带入 AI 短片画布') {
      return hooks.onOpenStoryboard &&
        isComicProject() &&
        state.episodeId &&
        shots.some((shot) => state.data.shotMeta[shot.id]?.episodeId === state.episodeId)
        ? button(label, 'openEpisodeCanvas', state.episodeId)
        : '';
    }
    function canvasApprovalButton(task, batchId) {
      if (task.status !== 'awaiting_credit_approval' || task.canRetryPersistence || !canUse())
        return '';
      const quote = task.canvasQuote;
      if (!Number.isSafeInteger(quote?.value) || quote.draftVersion == null) return '';
      return button(
        `确认 ${quote.value} 积分并生成`,
        'videoConfirmCanvas',
        JSON.stringify([
          batchId,
          task.shotId,
          { value: quote.value, draftVersion: quote.draftVersion }
        ]),
        'primary'
      );
    }
    function videoMarkup(s) {
      const entries = state.videoTasks.flatMap((b) =>
        (b.tasks || []).filter((t) => t.shotId === s.id).map((t) => ({ task: t, batch: b }))
      );
      const adopted = state.data.shotMeta[s.id]?.videoAssetId || s.videoAssetId;
      const media = (id) =>
        id && hooks.assetUrl && state.project.assets.some((a) => a.id === id && a.type === 'video')
          ? `<video class="sp-video" controls preload="metadata" src="${esc(hooks.assetUrl(id, state.projectId))}"></video>`
          : '';
      return `<section class="sp-shot-video"><div class="actions"><h4>镜头视频</h4>${button('生成视频', 'videoGenerate', s.id, 'primary')}${button('刷新生成记录', 'refreshMedia')}</div>${adopted ? `<p>当前采用的视频</p>${media(adopted)}` : ''}${entries
        .map(({ task, batch }) => {
          const id = batch.batchId || batch.id;
          const awaitingApproval = task.status === 'awaiting_credit_approval';
          const approval = canvasApprovalButton(task, id);
          return `<details class="sp-media-record" ${awaitingApproval || (entries.length === 1 && !adopted) ? 'open' : ''}><summary>${esc(mediaStatus[task.status] || task.status || '待提交')}</summary><p>${esc(task.error?.message || task.message || '')}</p>${(task.assetIds || []).map((file) => `<div>${file !== adopted ? media(file) : ''}${file !== adopted ? button('采用此视频', 'videoAdopt', [id, s.id, file].join(':')) : '已采用'}</div>`).join('')}<div class="actions">${approval}${task.status === 'complete' && task.assetIds?.length ? button(task.assetIds.includes(adopted) ? '导出镜头视频' : '导出首个候选', 'videoExport', [id, s.id].join(':')) : ''}${task.canRetryPersistence ? button('重试保存本机任务记录', 'videoRetrySave', id) : task.canResume ? button('恢复 / 核对原任务', 'videoResume', id) : ''}${awaitingApproval ? button('停止本批视频任务', 'videoCancel', id) : runningMedia(task) ? button('停止此批本地等待', 'videoCancel', id) : ''}</div></details>`;
        })
        .join('')}</section>`;
    }
    function assemblyMarkup() {
      if (!state.episodeId) return '';
      const jobs = state.assemblyJobs.filter((j) => j.episodeId === state.episodeId);
      return `<section class="panel sp-assembly"><div class="actions"><h4>整集成片</h4>${button('按镜头顺序合成 MP4', 'assembleVideo', '', 'primary')}</div>${select(
        'assemblyOutputProfile',
        '输出质量',
        [
          ['standard', '标准 · 720p · 30帧'],
          ['1080p60-high', '1080p · 60帧 · 高码率']
        ],
        state.assemblyOutputProfile
      )}<p>需要先为当前集的每个镜头采用视频。高码率档视频目标 20Mbps；60帧转换不会补回原素材细节。</p>${jobs
        .map((j) => {
          const id = j.jobId || j.id;
          const preview =
            j.assetId &&
            hooks.assetUrl &&
            state.project.assets.some((a) => a.id === j.assetId && a.type === 'video')
              ? `<video class="sp-video" controls preload="metadata" src="${esc(hooks.assetUrl(j.assetId, state.projectId))}"></video>`
              : '';
          return `<div class="sp-media-record"><p>${esc(mediaStatus[j.status] || j.status)} · ${esc(j.error?.message || j.message || '')}</p>${j.status === 'running' && Number.isFinite(j.progress) ? `<progress max="100" value="${esc(j.progress)}" aria-label="合成进度"></progress>` : ''}${preview}${j.outputPath && j.status === 'complete' ? `<p>${esc(j.outputPath)}</p>` : ''}<div class="actions">${['queued', 'running'].includes(j.status) ? button('停止合成', 'cancelAssembly', id) : j.canResume ? button('继续本地合成', 'resumeAssembly', id) : ''}</div></div>`;
        })
        .join('')}</section>`;
    }
    function videoWorkspaceMarkup(edit) {
      const shots = currentShots();
      const title = edit ? '视频剪辑' : '分镜视频';
      const episodePicker =
        state.data.episodes.length > 1
          ? select(
              'guideEpisode',
              '当前分集',
              state.data.episodes.map((e) => [e.id, e.title]),
              state.episodeId
            )
          : '';
      const canvas =
        episodeCanvasButton(shots, '把本集分镜带进画布') ||
        '<button type="button" data-action="open-storyboard-canvas">把分镜带进画布</button>';
      const tabs = `<div class="actions"><button type="button" data-access-view data-screenplay-action="openEpisodeWorkspace" data-value="script">返回剧本与分镜</button>${edit ? '<button type="button" data-access-view data-screenplay-action="openEpisodeWorkspace" data-value="video-workspace">补充镜头视频</button>' : canvas + '<button type="button" data-action="choose-project-video-tool">进入视频剪辑</button>'}</div>`;
      const content = edit
        ? `<div data-video-edit></div><div data-video-assembly>${editAssemblyMarkup()}</div>`
        : `${handoffInbox()}<section class="video-shot-grid">${shots.map((s, i) => `<article class="panel"><small>镜头 ${String(i + 1).padStart(2, '0')} · ${esc(s.duration)} 秒</small><h3>${esc(s.title || '未命名镜头')}</h3>${thumbnail(s.imageAssetId, s.title)}<p class="sp-prose">${esc(s.script || s.prompt)}</p>${videoMarkup(s)}</article>`).join('') || empty('当前作品还没有文字分镜。可先返回剧本创作添加。')}</section>`;
      return `<section class="video-workspace"><header class="video-workspace-header"><div><small>${esc(state.project.name)}</small><h2>${title}</h2></div>${tabs}</header><div class="video-episode">${episodePicker}<span class="badge">${shots.length} 个镜头</span></div>${content}</section>`;
    }
    function editAssemblyMarkup() {
      return state.episodeId && currentShots().length
        ? `<details class="video-edit-assembly"><summary>按原始分镜顺序合成</summary><p>使用本集各镜头已采用的视频。时间线片段、剪裁和音轨不参与这项合成。</p>${assemblyMarkup()}</details>`
        : '';
    }
    function syncVideoEditor(host) {
      if (!videoEditor) {
        const projectId = state.projectId;
        const active = () => currentAccess() && state.projectId === projectId;
        const assertActive = () => {
          if (!active()) throw new Error('作品已切换，请重新进入剪辑页。');
        };
        videoEditor = global.SJVideoEdit.mount({
          root: host,
          assetUrl: hooks.assetUrl,
          owner: accessOwner,
          command: (name, args = {}) => command(name, args, active),
          async save(timeline, expectedRevision) {
            assertActive();
            if (!canUse()) throw new Error('当前账号没有剪辑权限。');
            const next = await command(
              'timeline.save',
              { projectId, expectedRevision, timeline },
              active
            );
            assertActive();
            state.project = next;
            await hooks.onProjectSaved?.(next);
            return next;
          },
          async reload() {
            assertActive();
            const fresh = await command('screenplay.get', { projectId }, active);
            assertActive();
            setWorkspace(fresh);
            syncVideoEditor(host);
            await hooks.onProjectSaved?.(state.project);
            return state.project;
          }
        });
      }
      videoEditor.update(
        state.project,
        currentShots().map((shot) => ({
          id: shot.id,
          title: shot.title,
          script: shot.script,
          prompt: shot.prompt,
          duration: shot.duration,
          videoAssetId: state.data.shotMeta[shot.id]?.videoAssetId || shot.videoAssetId
        })),
        canUse()
          ? (state.editBlockedReason ?? '暂时无法确认此作品能否剪辑，请重新读取。')
          : '当前账号没有剪辑权限。'
      );
    }
    function handoffControls(shotId) {
      const record = state.teamRecords?.find((item) => item.shotId === shotId);
      if (!record || record.stale) return button('采用本镜版本', 'teamAdopt', shotId);
      if (record.status === 'handed')
        return '<button type="button" data-route="video-workspace">去望舒的分镜视频查看</button>';
      return button('交给望舒', 'teamHandoff', shotId);
    }
    function handoffInbox() {
      const handed = (state.teamRecords || []).filter(
        (item) =>
          item.status === 'handed' &&
          (!state.episodeId ||
            item.shot.episodeId === state.episodeId ||
            !state.data.episodes.some((e) => e.id === item.shot.episodeId))
      );
      if (!handed.length) return '';
      return (
        '<section class="panel"><h3>望舒收到的分镜</h3>' +
        handed
          .map(
            (item) =>
              `<details><summary>第 ${esc(item.shotNumber)} 镜 · ${esc(item.shot.title)} · 作品版本 ${esc(item.sourceRevision)}${item.stale ? ' · 较早版本' : ''}</summary><p>墨生 → 小鱼 → 望舒</p><h4>动作与对白</h4><p class="sp-prose">${esc(item.shot.script)}</p><h4>提示词</h4><p class="sp-prose">${esc(item.shot.videoPrompt || item.shot.prompt)}</p></details>`
          )
          .join('') +
        '</section>'
      );
    }
    function shotsMarkup() {
      const shots = currentShots();
      return `<section class="sp-shots"><div class="actions">${button('新增镜头', 'editShot', '', 'primary')}${button('生成文字分镜', 'generate', 'storyboard')}${button('全选 / 取消', 'selectShots')}${button('批量生成分镜图', 'shotImageGenerate', 'selected')}${button('批量生成所选视频', 'videoGenerate', 'selected')}${button('合并所选相邻镜头', 'mergeShots')}${button('角色替换 / 换装引用', 'cast')}${button('导出分镜 CSV', 'exportCsv')}</div>${assemblyMarkup()}${shots.map((s, i) => `<article class="panel sp-shot"><header><label class="sp-check"><input type="checkbox" data-sp-shot="${esc(s.id)}" ${state.selectedShots.has(s.id) ? 'checked' : ''}>${i + 1}. ${esc(s.title || '未命名镜头')}</label><small>${esc(s.scale)} · ${esc(s.movement)} · ${s.duration} 秒</small></header>${!state.data.shotMeta[s.id]?.episodeId ? '<p class="sp-warning">这个已有镜头尚未分配分集，编辑后可归入当前集。</p>' : ''}<div class="sp-shot-body"><div><h4>动作 / 对白</h4><p class="sp-prose">${esc(s.script)}</p></div><div><h4>静态画面提示词</h4>${thumbnail(s.imageAssetId, s.title)}<p class="sp-prose">${esc(s.prompt)}</p><p>${(state.data.shotMeta[s.id]?.assetIds || []).map((id) => `<span class="sp-tag">${esc(asset(id)?.name || id)}</span>`).join('')}</p></div></div><div class="actions">${button('编辑', 'editShot', s.id)}${handoffControls(s.id)}${button('生成分镜图', 'shotImageGenerate', s.id)}${button('上移', 'moveShot', s.id + ':-1')}${button('下移', 'moveShot', s.id + ':1')}${button('在下方添加', 'insertShot', s.id)}${button('删除', 'removeShot', s.id, 'danger')}</div>${imageHistory(s, true)}${videoMarkup(s)}</article>`).join('') || empty('当前分集还没有文字分镜。')}</section>`;
    }
    const imagePrefix = (id, isShot) => `screenplay-${isShot ? 'shot-' : ''}image:${id}:`;
    function imageHistory(a, isShot = false) {
      const tasks = state.imageTasks.filter((t) =>
        t.requestId.startsWith(imagePrefix(a.id, isShot))
      );
      if (!tasks.length) return '';
      return `<details data-sp-image-history="${esc(`${state.projectId}:${isShot ? 'shot' : 'asset'}:${a.id}`)}"><summary>图片候选与任务（${tasks.length}）</summary>${tasks.map((t) => `<div class="sp-media-record"><p>${esc(mediaStatus[t.status] || t.status)} · ${esc(t.error?.message || t.message || '')}</p>${(t.assetIds || []).map((id) => `<div>${thumbnail(id, a.title || a.name)}${id === a.imageAssetId ? '<p>已采用</p>' : button('采用此图片', isShot ? 'shotImageAdopt' : 'imageAdopt', [a.id, t.id, id].join(':'))}</div>`).join('')}<div class="actions">${t.canResume ? button('核对原生成任务', 'imageResume', t.id) : ''}${runningMedia(t) ? button('停止等待', 'imageCancel', t.id) : ''}</div></div>`).join('')}</details>`;
    }
    const filteredAssets = () =>
      state.data.assets.filter((a) => !state.category || a.kind === state.category);
    function assetsMarkup() {
      const rows = filteredAssets();
      return `<section><div class="sp-filter">${select('category', '资产类别', [['', '全部'], ...Object.entries(CATEGORY)], state.category)}<div class="actions">${button('新增资产需求', 'editAsset', '', 'primary')}${button('提取当前集资产', 'generate', 'assets')}${button('导入本机图片', 'importImages')}</div><details><summary>批量处理与清单管理</summary><div class="actions">${button('批量生成当前类别缺图', 'imageGenerate', 'missing')}${button('批量维护', 'assetsBatch')}${button('导入资产清单', 'assetsImport')}${button('导出资产清单', 'assetsExport')}${button('检查缺失图片', 'checkAssets')}${button('刷新生成记录', 'refreshMedia')}</div></details><div></div></div><div class="sp-assets">${
        rows
          .map((a) => {
            const image = state.project.assets.find((item) => item.id === a.imageAssetId);
            return `<article class="panel"><small>${CATEGORY[a.kind]}</small><h3>${esc(a.name)}</h3>${thumbnail(a.imageAssetId, a.name)}<p class="sp-prose">${esc(a.description)}</p><details><summary>图片提示词</summary><p class="sp-prose">${esc(a.prompt)}</p></details><p>${image ? `已绑定图片：${esc(image.name)}` : '还没有绑定正式图片'}</p><div class="actions">${button('编辑 / 绑定图片', 'editAsset', a.id)}${button('复制需求', 'copyAsset', a.id)}${button('生成资产图', 'imageGenerate', a.id)}${button('删除需求', 'removeAsset', a.id, 'danger')}</div>${imageHistory(a)}</article>`;
          })
          .join('') || empty('没有这个类别的资产需求。可手工添加，或依据当前分集提取。')
      }</div></section>`;
    }
    function runsMarkup() {
      // A screenplay-based source cannot be adapted again; it is reorganized or edited directly.
      const screenplaySource = state.project.sourceInput?.document === 'script';
      return `<section><div class="actions">${button('刷新任务', 'refreshRuns')}${screenplaySource ? '' : button('从来源改编', 'generate', 'adapt')}</div>${screenplaySource ? '<p class="sp-muted">当前作品的来源是剧本，不能再当原文改编；请用分集整理或直接编辑分集。</p>' : ''}<p class="sp-muted" data-sp-refresh-hint role="status"></p>${state.runs.map((r) => `<article class="panel sp-run"><div><h3>${KIND[r.kind]} · ${STATUS[r.status] || r.status}</h3><p>${esc(r.model || '')} · 来源版本 ${r.sourceRevision}</p><small>${esc(localTime(r.createdAt))}</small>${r.progress ? `<p>${esc(r.progress.completed)} / ${esc(r.progress.total)} · ${esc(r.progress.message || '')}</p>` : ''}${r.error ? `<p class="sp-warning">${esc(r.error.message)}</p>` : ''}</div><div class="actions">${button('查看结果', 'task', r.id)}${r.canResume ? button('继续未完成的场景', 'resumeRun', r.id, 'primary') : ''}${['running', 'queued'].includes(r.status) ? button('停止此任务', 'cancelRun', r.id, 'danger') : ''}</div></article>`).join('') || empty('还没有剧本生成任务。手写内容不需要调用模型。')}</section>`;
    }
    function updateRunRefreshHint() {
      const refresh = root.querySelector('[data-screenplay-action="refreshRuns"]');
      if (!refresh) return;
      const hint = state.busy
        ? '正在完成当前操作，完成后可刷新任务。'
        : state.runs.some((run) => ['queued', 'running'].includes(run.status))
          ? '任务状态会自动更新，也可手动刷新；刷新不会重新生成。'
          : '刷新只重新读取已登记任务的状态，不会重新生成。';
      refresh.title = hint;
      const description = root.querySelector('[data-sp-refresh-hint]');
      if (description) description.textContent = hint;
    }
    function guideMarkup() {
      const project = state.project;
      const guide = state.guide;
      const selected = episode();
      const header = `<header class="sp-guide-header"><div><p class="sp-guide-kicker">剧本创作</p><h2>${esc(project.name)}</h2></div><div class="actions">${button('返回作品列表', 'list')}${button('分集正文', 'tab', 'script')}${button('资产', 'tab', 'assets')}${button('分镜与视频', 'tab', 'shots')}${button('高级操作', 'toggleAdvanced')}</div></header>`;
      if (state.needsSync)
        return (
          header +
          `<section class="panel"><h3>剧本正文已更新</h3><p>先核对分集与当前正文，再继续制作。</p>${button('核对并恢复分集', 'toggleAdvanced', '', 'primary')}</section>`
        );
      if (!guide)
        return (
          header +
          `<section class="panel"><p role="status">${esc(state.guideError || '正在读取制作进度…')}</p>${button('重新读取进度', 'refreshGuide', '', 'primary')}</section>`
        );
      const counts = guide.counts || {};
      const active = activeGuide();
      const current =
        active?.stage || GUIDE_STEPS.find(([id]) => !guide.stages?.[id]?.ready)?.[0] || 'done';
      const job = guide.jobs?.find((j) => j.stage === current);
      const step = GUIDE_STEPS.find(([id]) => id === current);
      const video = guide.stages?.video?.result;
      const track = `<ol class="sp-guide-track" aria-label="制作步骤">${GUIDE_STEPS.map(
        ([id, title], i) => {
          const ready = guide.stages?.[id]?.ready;
          return `<li ${id === current ? 'aria-current="step"' : ''} class="${ready ? 'sp-guide-done' : ''}"><span>${ready ? '✓' : i + 1}</span><strong>${title}</strong><small>${id === current ? '当前步骤' : ready ? '已完成' : '待制作'}</small></li>`;
        }
      ).join('')}</ol>`;
      let card;
      if (current === 'done') {
        const preview =
          video?.assetId &&
          hooks.assetUrl &&
          project.assets.some((a) => a.id === video.assetId && a.type === 'video')
            ? `<video controls preload="metadata" class="sp-video" src="${esc(hooks.assetUrl(video.assetId, project.id))}"></video>`
            : '';
        card = `<h3>本集视频已完成</h3><p>已完成 ${esc(counts.videos || 0)} 个镜头。</p>${preview}${video?.outputPath ? `<p class="sp-guide-output">${esc(video.outputPath)}</p>` : ''}`;
      } else {
        const title = current === 'script' && !guide.sourceAvailable ? '开始写第一集' : step?.[2];
        const failed = job && ['failed', 'interrupted'].includes(job.status);
        let actionButton;
        if (active) {
          const p = active.progress || {};
          const completed = Number(p.completed) || 0;
          const total = Math.max(completed, Number(p.total) || 0);
          actionButton = `<div class="sp-guide-progress" role="status"><strong>${esc(p.message || '正在处理…')}</strong>${total > 0 ? `<progress value="${completed}" max="${total}" aria-label="生成进度"></progress><small>${completed} / ${total}</small>` : ''}</div>`;
        } else if (failed && job.canResume) {
          actionButton = button('继续未完成的任务', 'resumeGuide', job.id, 'primary');
          if (
            current !== 'video' &&
            [
              'MODEL_OUTPUT_TRUNCATED',
              'PROVIDER_CONFIG_CHANGED',
              'INVALID_MODEL_RESPONSE'
            ].includes(job.error?.code)
          )
            actionButton += button('更换文字模型', 'prepareGuideResume', job.id);
        } else if (current === 'script' && !guide.sourceAvailable) {
          actionButton =
            button('开始写第一集', 'newEpisode', '', 'primary') +
            button('导入已有剧本', 'importEpisodes');
        } else {
          actionButton = button(title, 'prepareGuide', current, 'primary');
        }
        card = `<p class="sp-guide-kicker">${active ? '正在制作' : '下一步'}</p><h3>${esc(title)}</h3><p>${esc(current === 'script' && !guide.sourceAvailable ? '直接填写第一集正文；已有剧本也可导入 TXT、Markdown、DOCX 文件。' : GUIDE_HELP[current])}</p>${failed && job.error ? `<p class="sp-warning" role="alert">${esc(job.error.message || job.error)}</p>` : ''}<div class="actions">${actionButton}</div>`;
      }
      const episodePicker =
        state.data.episodes.length > 1
          ? select('guideEpisode', '当前制作分集', options(), state.episodeId)
          : selected
            ? `<p class="sp-guide-episode">${esc(selected.title)}</p>`
            : '';
      const assetIds = new Set(guide.assetIds || state.data.assets.map((a) => a.id));
      const assets = state.data.assets.filter((a) => a.imageAssetId && assetIds.has(a.id));
      const shots = currentShots().filter(
        (s) => state.data.shotMeta[s.id]?.episodeId === state.episodeId
      );
      const shotById = new Map(shots.map((shot) => [shot.id, shot]));
      const approvals = state.videoTasks.flatMap((batch) =>
        (batch.tasks || []).flatMap((task) => {
          const shot = shotById.get(task.shotId);
          const approve = shot && canvasApprovalButton(task, batch.batchId || batch.id);
          return approve
            ? [`<div class="actions"><span>${esc(shot.title)}</span>${approve}</div>`]
            : [];
        })
      );
      return (
        header +
        episodePicker +
        (shots.length && hooks.onOpenStoryboard
          ? `<div class="actions">${episodeCanvasButton(shots)}</div>`
          : '') +
        track +
        (approvals.length
          ? `<section class="panel sp-guide-card"><h3>即梦积分报价</h3>${approvals.join('')}</section>`
          : '') +
        `<section class="panel sp-guide-card">${card}</section><div class="sp-guide-results">${selected?.content ? `<details><summary>查看已保存的剧本</summary><p class="sp-prose">${esc(selected.content)}</p></details>` : ''}${counts.assets ? `<details><summary>查看资产（${esc(counts.assetImages || 0)} / ${esc(counts.assets)} 张已出图）</summary><div class="sp-guide-gallery">${assets.map((a) => `<figure>${thumbnail(a.imageAssetId, a.name)}<figcaption>${esc(a.name)}</figcaption></figure>`).join('')}</div></details>` : ''}${counts.shots ? `<details><summary>查看分镜、视频提示词和镜头视频（${esc(counts.shots)} 个镜头）</summary>${shots.map((s, i) => `<article class="sp-guide-shot"><div>${thumbnail(s.imageAssetId, s.title)}</div><div><strong>${i + 1}. ${esc(s.title)}</strong><p>${esc(state.data.shotMeta[s.id]?.videoPrompt || '')}</p>${s.videoAssetId && hooks.assetUrl ? `<video controls preload="none" class="sp-video" aria-label="${esc(s.title)}" src="${esc(hooks.assetUrl(s.videoAssetId, project.id))}"></video>` : ''}</div></article>`).join('')}</details>` : ''}</div>`
      );
    }
    function detailMarkup() {
      const p = state.project;
      const body =
        state.tab === 'script'
          ? editorMarkup()
          : state.tab === 'shots'
            ? shotsMarkup()
            : state.tab === 'assets'
              ? assetsMarkup()
              : runsMarkup();
      return `<header class="route-header sp-workspace-header"><div><small>剧本创作 · 编辑工作台</small><h2>${esc(p.name)}</h2><p>版本 ${p.revision} · ${state.data.episodes.length} 集 · ${p.shots.length} 个镜头</p></div><div class="actions">${button('回到制作流程', 'toggleAdvanced', '', 'primary')}${button('返回作品列表', 'list')}${button('全文搜索 / 替换', 'search')}${button('剧本设置', 'settings')}${button('历史版本', 'history')}${button('任务与候选', 'tab', 'runs', state.tab === 'runs' ? 'active' : '')}${button('创作助手', 'assistant')}</div></header>${p.sourceInput ? `<details class="panel"><summary>改编来源：${esc(p.sourceInput.title || '已绑定原文')}</summary><p class="sp-prose">${esc(p.sourceInput.content)}</p></details>` : ''}<nav class="sp-tabs" aria-label="剧本创作创作步骤">${[
        ['script', '1', '剧本'],
        ['assets', '2', '资产'],
        ['shots', '3', '分镜与视频'],
        ['runs', '4', '任务与候选']
      ]
        .map(
          ([id, number, name]) =>
            `<button type="button" data-screenplay-action="tab" data-value="${id}" ${state.tab === id ? 'class="active" aria-current="step"' : ''}><span class="sp-step-index">${number}</span>${name}</button>`
        )
        .join(
          ''
        )}</nav><p class="sp-muted" data-sp-run-status>${esc(runSummary())}</p>${state.needsSync ? `<section class="panel sp-warning"><h3>剧本全文在其它入口修改过</h3><p>分集保留的是旧版本。请先对照当前全文，再决定从当前全文重建分集。原分集可从历史版本恢复。</p><details><summary>查看当前全文</summary><pre class="sp-prose">${esc(p.documents.script)}</pre></details>${button('从当前全文重建分集', 'reconcile', '', 'primary')}</section>` : `<div class="sp-workspace">${sidebar()}<div class="sp-workarea">${body}${['script', 'assets'].includes(state.tab) ? `<div class="sp-next actions">${button(state.tab === 'script' ? '下一步：整理资产' : '下一步：制作分镜与视频', 'tab', state.tab === 'script' ? 'assets' : 'shots', 'primary')}</div>` : ''}</div></div>`}`;
    }
    function candidateMarkup(run) {
      if (run.kind === 'storyboard') {
        let result;
        try {
          result = JSON.parse(
            String(run.resultText || '').replace(/^```(?:json)?\s*|\s*```$/g, '')
          );
        } catch {}
        if (Array.isArray(result?.shots))
          return `${result.plan ? `<section class="panel"><h4>分镜规划</h4><p class="sp-prose">${esc(result.plan)}</p></section>` : ''}<div class="sp-candidate-shots">${result.shots.map((shot, i) => `<article class="panel"><h4>${i + 1}. ${esc(shot.title || '未命名镜头')}</h4><dl><dt>景别 / 运镜 / 时长</dt><dd>${esc(shot.scale || '')} · ${esc(shot.movement || '')} · ${esc(shot.duration || '')} 秒</dd><dt>动作与对白</dt><dd class="sp-prose">${esc(shot.script || '')}</dd><dt>画面提示词</dt><dd class="sp-prose">${esc(shot.prompt || '')}</dd>${shot.videoPrompt ? `<dt>视频提示词</dt><dd class="sp-prose">${esc(shot.videoPrompt)}</dd>` : ''}</dl></article>`).join('')}</div>`;
      }
      return `<pre class="sp-prose">${esc(run.resultText || '任务尚未返回可显示的结果。')}</pre>`;
    }
    function modalMarkup() {
      const m = state.modal;
      if (!m) return '';
      let body = '',
        title = '',
        action = '',
        submit = '保存';
      const d = m.data || {};
      if (m.type === 'episode') {
        title = '新增分集';
        action = 'saveEpisode';
        body =
          field('modal.title', '分集名称', d.title, { max: 200 }) +
          field('modal.content', '剧本正文', d.content, { area: true, large: true });
      }
      if (m.type === 'import') {
        title = '导入剧本分集';
        action = 'saveImport';
        submit = '导入';
        body =
          '<label>选择 TXT / Markdown / DOCX 文件<input type="file" accept=".txt,.md,.docx" data-sp-file="episodes" multiple></label><p>每个文件导入为一集。DOCX 读取正文、段落与表格文字，同名分集可跳过。</p>' +
          field('modal.title', '粘贴内容的分集名称', d.title, { max: 200 }) +
          field('modal.content', '也可以直接粘贴正文', d.content, { area: true, large: true }) +
          `<label class="sp-check"><input type="checkbox" data-sp-field="modal.skipExisting" ${d.skipExisting ? 'checked' : ''}>跳过已有同名分集</label><p>${(d.files || []).map((f) => esc(f.title)).join('、')}</p>`;
      }
      if (m.type === 'shot') {
        title = d.id ? '编辑文字分镜' : '新增文字分镜';
        action = 'saveShot';
        body =
          select('modal.episodeId', '所属分集', options(), d.episodeId) +
          field('modal.title', '镜头标题', d.title, { max: 200 }) +
          `<div class="sp-form-grid">${field('modal.scale', '景别', d.scale, { max: 100 })}${field('modal.movement', '机位 / 运镜描述', d.movement, { max: 200 })}${field('modal.duration', '建议时长（秒，仅文字描述）', d.duration, { type: 'number' })}</div>` +
          field('modal.script', '动作 / 对白', d.script, { area: true }) +
          field('modal.prompt', '静态画面提示词', d.prompt, { area: true }) +
          field('modal.videoPrompt', '视频提示词', d.videoPrompt, { area: true, max: 5000 }) +
          select(
            'modal.imageAssetId',
            '参考图片',
            [
              ['', '不绑定'],
              ...state.project.assets.filter((a) => a.type === 'image').map((a) => [a.id, a.name])
            ],
            d.imageAssetId
          ) +
          `<fieldset><legend>角色 / 场景 / 道具引用</legend>${state.data.assets.map((a) => `<label class="sp-check"><input type="checkbox" data-sp-ref="${esc(a.id)}" ${d.assetIds?.includes(a.id) ? 'checked' : ''}>${CATEGORY[a.kind]} · ${esc(a.name)}</label>`).join('') || '还没有资产需求'}</fieldset>`;
      }
      if (m.type === 'asset') {
        title = d.id ? '编辑资产需求' : '新建资产需求';
        action = 'saveAsset';
        body =
          select('modal.kind', '类别', Object.entries(CATEGORY), d.kind) +
          field('modal.name', '名称', d.name, { max: 200 }) +
          field('modal.description', '正文依据 / 外观 / 空间说明', d.description, { area: true }) +
          field('modal.prompt', '资产图片提示词', d.prompt, { area: true }) +
          select(
            'modal.imageAssetId',
            '绑定本作品的正式图片',
            [
              ['', '暂不绑定 / 清空绑定'],
              ...state.project.assets.filter((a) => a.type === 'image').map((a) => [a.id, a.name])
            ],
            d.imageAssetId
          );
      }
      if (m.type === 'guide') {
        title = GUIDE_STEPS.find(([id]) => id === m.stage)[2];
        action = 'startGuide';
        submit = m.stage === 'video' ? '自动生成视频' : '开始';
        const needsText = m.stage !== 'video';
        const needsImage = ['assets', 'shots'].includes(m.stage);
        const needsVideo = m.stage === 'video';
        const videoProvider = m.videos.find((provider) => provider.id === d.videoProviderId);
        const usesCanvas = needsVideo && videoProvider?.cliChannelId === 'jimeng-canvas';
        if (usesCanvas) submit = '查询即梦积分报价';
        const picker = (key, label, items, selected) =>
          items.length
            ? select(
                'modal.' + key,
                label,
                items.map((p) => [p.id, p.name || p.model]),
                selected
              )
            : `<p class="sp-warning">请先配置${label}。</p>`;
        body =
          `<p>${esc(GUIDE_HELP[m.stage])}</p>` +
          (needsText ? picker('textProviderId', '文字模型', m.text, d.textProviderId) : '') +
          (needsImage ? picker('imageProviderId', '图片模型', m.images, d.imageProviderId) : '') +
          (needsVideo ? picker('videoProviderId', '视频模型', m.videos, d.videoProviderId) : '');
        if (
          (needsText && !m.text.length) ||
          (needsImage && !m.images.length) ||
          (needsVideo && !m.videos.length)
        ) {
          action = '';
          if (needsVideo && m.reusableVideo?.length) {
            body += `<p>本机已有可用于图生视频的 Vidu 连接。</p>${button('启用已保存的 Vidu 连接', 'enableGuideVideo', m.reusableVideo[0].id, 'primary')}`;
          }
          body += button('去模型设置', 'guideModelSettings');
        } else {
          if (needsVideo) {
            body +=
              `<p>本次为 ${esc(state.guide?.counts?.shots || 0)} 个镜头生成视频。完成后自动合成本集。</p>` +
              select(
                'modal.resolution',
                '视频清晰度',
                resolutionOptions(videoProvider),
                d.resolution
              ) +
              (usesCanvas
                ? '<p>每镜 5 秒。确认每个镜头的积分报价后，软件会生成视频并自动取回。</p>'
                : '<p>每镜 5 秒，按所选服务商的实际请求计费。</p>');
          } else {
            body += '<p>会使用已配置的模型，结果自动保存到当前作品。</p>';
          }
        }
      }
      if (m.type === 'guideResume') {
        title = '更换文字模型';
        action = m.text.length ? 'resumeGuideWithModel' : '';
        submit = '继续未完成的任务';
        body =
          '<p>已保存的阶段结果会继续使用。选择模型后继续处理未完成的文字任务。</p>' +
          (m.text.length
            ? select(
                'modal.textProviderId',
                '文字模型',
                m.text.map((p) => [p.id, p.name || p.model]),
                d.textProviderId
              )
            : button('去模型设置', 'guideModelSettings'));
      }
      if (m.type === 'assetsBatch') {
        title = '批量维护资产';
        action = 'saveAssetsBatch';
        body =
          `<p>本次范围为 ${esc(state.category ? CATEGORY[state.category] : '全部资产')}，共 ${m.ids.length} 项。</p>` +
          field('modal.prefix', '给每条图片提示词加前缀', d.prefix, { area: true, max: 4000 }) +
          field('modal.suffix', '给每条图片提示词加后缀', d.suffix, { area: true, max: 4000 }) +
          `<label class="sp-check"><input type="checkbox" data-sp-field="modal.clearImages" ${d.clearImages ? 'checked' : ''}>清除这些需求的图片绑定，保留本机图片文件</label>`;
      }
      if (m.type === 'assetsImport') {
        title = '导入资产清单';
        action = 'saveAssetsImport';
        submit = '导入到当前作品';
        body =
          '<label>选择资产 JSON 清单<input type="file" accept=".json,application/json" data-sp-file="assets"></label>' +
          field('modal.content', '或粘贴导出的 JSON 清单', d.content, { area: true }) +
          select(
            'modal.duplicates',
            '同类别同名项',
            [
              ['skip', '跳过'],
              ['update', '更新描述与提示词，保留已有图片绑定']
            ],
            d.duplicates
          );
      }
      if (['imageGenerate', 'shotImageGenerate', 'videoGenerate'].includes(m.type)) {
        const video = m.type === 'videoGenerate';
        title = video
          ? '生成镜头视频'
          : m.type === 'shotImageGenerate'
            ? '生成分镜图'
            : '生成剧本资产图';
        action = video ? 'startVideo' : 'startImages';
        const provider = m.providers.find((item) => item.id === d.providerId);
        const usesCanvas = video && provider?.cliChannelId === 'jimeng-canvas';
        const usesVidu =
          video && (provider?.cliChannelId === 'vidu' || provider?.protocol === 'vidu-video');
        submit = usesCanvas ? '查询即梦积分报价' : video ? '提交视频生成' : '提交图片生成';
        const capabilities = provider?.videoCapabilities;
        const images = [
          ['', '请选择'],
          ...state.project.assets.filter((a) => a.type === 'image').map((a) => [a.id, a.name])
        ];
        body =
          `<p>${esc(m.items.map((item) => item.title || item.name).join('、'))}</p>` +
          select(
            'modal.providerId',
            video ? '视频模型' : '图片模型',
            m.providers.map((p) => [p.id, `${p.name || p.vendorId} · ${p.model}`]),
            d.providerId
          ) +
          (video
            ? select(
                'modal.mode',
                '视频方式',
                [
                  ['text-to-video', '文生视频'],
                  ['image-to-video', '以镜头参考图生成'],
                  [MULTIMODAL_MODE, '全能参考'],
                  ...(m.items.length === 1 ? [['first-last-frame', '首尾帧生成']] : [])
                ].filter(([mode]) =>
                  mode === MULTIMODAL_MODE
                    ? !!capabilities?.multimodal
                    : !capabilities || capabilities.modes.includes(mode)
                ),
                d.mode
              ) +
              select('modal.resolution', '清晰度', resolutionOptions(provider), d.resolution) +
              field('modal.duration', '镜头视频时长（秒）', d.duration, { type: 'number' }) +
              select(
                'modal.ratio',
                '画面比例',
                (capabilities?.ratios || ['9:16', '16:9', '1:1']).map((ratio) => [
                  ratio,
                  ratio === 'adaptive' ? '自动 / 跟随素材' : ratio
                ]),
                d.ratio
              ) +
              (d.mode === MULTIMODAL_MODE && capabilities?.multimodal
                ? m.items.length === 1
                  ? videoReferenceForm(
                      d,
                      state.project.assets,
                      capabilities.multimodal,
                      usesCanvas
                    ) +
                    field('modal.videoPrompt', '本次视频提示词', d.videoPrompt, {
                      area: true,
                      max: 15000
                    })
                  : '<p>批量生成会使用每个镜头已绑定的参考素材。可单独打开镜头调整素材。</p>'
                : '') +
              (usesVidu && capabilities?.offPeak !== false
                ? select(
                    'modal.queue',
                    'Vidu 提交通道',
                    [
                      ['', '跟随连接默认'],
                      ['normal', '普通（积分）'],
                      ['offPeak', '闲时']
                    ],
                    d.queue
                  )
                : '') +
              (d.mode === 'first-last-frame' && m.items.length === 1
                ? `<fieldset><legend>首尾帧参考</legend>${select('modal.firstFrame', '首帧图片', images, d.firstFrame)}${select('modal.lastFrame', '尾帧图片', images, d.lastFrame)}</fieldset>`
                : '')
            : (m.items.length === 1
                ? field('modal.prompt', '图片提示词', d.prompt, { area: true })
                : '<p>每项使用已保存的图片提示词。</p>') +
              select(
                'modal.ratio',
                '图片比例',
                [
                  ['9:16', '9:16'],
                  ['16:9', '16:9'],
                  ['1:1', '1:1']
                ],
                d.ratio
              ) +
              (m.type === 'shotImageGenerate'
                ? `<label class="sp-check"><input type="checkbox" data-sp-field="modal.useReferences" ${d.useReferences ? 'checked' : ''}>使用镜头已绑定的角色、场景和道具图片</label>`
                : '')) +
          (usesCanvas
            ? '<p>先查积分。确认各镜头的报价后，软件生成并自动取回视频。</p>'
            : '<p>提交后调用已配置的服务商，按镜头或资产项计费。生成文件先保存为候选。</p>');
        if (!m.providers.length) {
          body = `<p>还没有已配置的${video ? '视频' : '图片'}模型。请先在设置的模型 API 中添加配置，再回到这里。</p>`;
          body += button('去模型设置', 'configureModels');
          action = '';
        }
      }
      if (m.type === 'generate') {
        title = KIND[d.kind];
        action = 'startRun';
        submit = '开始模型任务';
        body =
          select(
            'modal.providerId',
            '文字模型',
            m.providers.map((p) => [p.id, p.name || p.model || p.id]),
            d.providerId
          ) +
          (d.kind !== 'adapt'
            ? select('modal.episodeId', '分集', options(), d.episodeId)
            : '<p>墨生按已绑定的小说或文章原文整理事件、分集并逐集写作。生成的分集先作为候选，采用后追加到作品。</p>') +
          (d.kind === 'storyboard'
            ? select(
                'modal.planning',
                '分镜规划',
                [
                  ['existing', '使用已保存规划'],
                  ['new', '先生成新规划，再生成分镜'],
                  ['none', '不带规划生成草稿']
                ],
                d.planning
              )
            : '') +
          field('modal.instruction', '本次补充要求', d.instruction, { area: true }) +
          '<p>调用所选真实文字模型，可能产生服务商费用。结果保存为候选，需审阅后采用。</p>';
        if (!m.providers.length) {
          body =
            '<p>还没有可用的文字模型。请先在设置中配置文字模型，再回到本页。</p>' +
            button('去模型设置', 'configureModels');
          action = '';
        }
      }
      if (m.type === 'settings') {
        title = '剧本设置';
        action = 'saveSettings';
        body =
          field('modal.style', '视觉风格与文字要求', d.style, { area: true }) +
          select(
            'modal.ratio',
            '资产图片比例',
            [
              ['9:16', '9:16'],
              ['16:9', '16:9'],
              ['1:1', '1:1']
            ],
            d.ratio
          ) +
          select(
            'modal.density',
            '文字分镜密度',
            [
              ['fewer', '少'],
              ['standard', '标准'],
              ['more', '多']
            ],
            d.density
          );
      }
      if (m.type === 'task') {
        const r = m.run;
        title = `${KIND[r.kind]} · ${STATUS[r.status]}`;
        body = `<p>来源版本 ${r.sourceRevision} · ${esc(r.model || '')}</p>${r.error ? `<p class="sp-warning">${esc(r.error.message)}</p>` : ''}${candidateMarkup(r)}${r.status === 'stale' ? '<p class="sp-warning">候选生成期间正文或资产发生变化。结果保留供对照；不能直接覆盖现有作品。</p>' : ''}`;
        if (r.status === 'ready') {
          action = 'adoptRun';
          submit = r.kind === 'storyboard' ? '追加采用分镜' : '采用候选';
        }
      }
      if (m.type === 'history') {
        title = '作品历史版本';
        body =
          '<p>恢复会产生新的当前版本，包含这部作品当时的剧本、分镜和素材关联。</p>' +
          m.history
            .map(
              (h) =>
                `<div class="sp-history"><span>版本 ${h.revision} · ${esc(h.summary)}<br><small>${esc(localTime(h.date))}</small></span>${button('恢复此版本', 'restore', String(h.revision))}</div>`
            )
            .join('');
      }
      if (m.type === 'search') {
        title = '全文搜索 / 替换';
        body =
          field('modal.query', '搜索分集、分镜提示词与资产', d.query, { max: 200 }) +
          '<div data-sp-search-results aria-live="polite"></div><hr>' +
          select(
            'modal.scope',
            '替换范围',
            [
              ['script', '剧本正文'],
              ['prompts', '分镜提示词'],
              ['assets', '资产说明与提示词']
            ],
            d.scope
          ) +
          field('modal.find', '查找', d.find, { max: 1000 }) +
          field('modal.replacement', '替换为（允许空文本）', d.replacement, { max: 10000 }) +
          '<p>按字面文字替换，保留历史版本。替换前请先用上方搜索核对命中内容。</p>';
        action = 'replace';
        submit = '执行替换';
      }
      if (m.type === 'cast') {
        title = '替换分镜角色引用';
        action = 'saveCast';
        submit = '应用角色引用替换';
        const chars = state.data.assets
          .filter((a) => a.kind === 'character')
          .map((a) => [a.id, a.name]);
        body =
          `<p>只修改选中 ${state.selectedShots.size} 个镜头的角色引用；镜头文字和正式图片保留。</p>` +
          select('modal.fromAssetId', '原角色', chars, d.fromAssetId) +
          select('modal.toAssetId', '替换角色', chars, d.toAssetId) +
          select(
            'modal.sceneAssetId',
            '场景筛选',
            [
              ['', '全部场景'],
              ...state.data.assets.filter((a) => a.kind === 'scene').map((a) => [a.id, a.name])
            ],
            d.sceneAssetId
          );
      }
      if (m.type === 'missing') {
        title = '资产图片缺失检查';
        body = m.result.missing.length
          ? m.result.missing
              .map(
                (a) =>
                  `<p>${CATEGORY[a.kind]} · ${esc(a.name)} ${button('生成资产图', 'imageGenerate', a.id)}</p>`
              )
              .join('')
          : '<p>当前范围内的资产需求均已绑定本作品的登记图片。</p>';
        if (m.result.unassignedShots.length)
          body += `<p>另有 ${m.result.unassignedShots.length} 个已有分镜尚未归入分集。</p>`;
      }
      if (m.type === 'confirm') {
        title = m.title;
        body = `<p>${esc(m.text)}</p>`;
        action = 'confirm';
        submit = m.submit || '确认';
      }
      if (m.type === 'rename') {
        title = '重命名作品';
        body = field('modal.name', '作品名称', d.name, { max: 200 });
        action = 'saveRename';
      }
      return `<section class="sp-form-page panel" aria-label="${esc(title)}"><header><h3>${esc(title)}</h3>${button('关闭', 'closeModal')}</header><div class="sp-form-body">${body}</div><p data-sp-modal-error class="sp-warning" role="alert">${esc(m.error || '')}</p><footer class="actions">${button('取消', 'closeModal')}${action ? button(submit, action, '', 'primary') : ''}</footer></section>`;
    }
    function render() {
      if (state.disposed) return;
      for (const detail of root.querySelectorAll('details[data-sp-image-history]')) {
        const key = detail.dataset.spImageHistory;
        if (detail.open) state.imageHistoryOpen.add(key);
        else state.imageHistoryOpen.delete(key);
      }
      root.classList.add('sp-root');
      const videoHost =
        videoEditor &&
        hooks.surface === 'edit' &&
        !state.modal &&
        root.querySelector('[data-video-edit]');
      if (videoHost) {
        updateNotice();
        const assembly = root.querySelector('[data-video-assembly]');
        const expanded = assembly.querySelector('details')?.open;
        assembly.innerHTML = editAssemblyMarkup();
        if (expanded && assembly.firstElementChild) assembly.firstElementChild.open = true;
        syncVideoEditor(videoHost);
        root.setAttribute('aria-busy', String(state.busy));
        root.querySelectorAll('[data-screenplay-action]').forEach((el) => {
          el.disabled = state.busy;
        });
        root.querySelectorAll('.video-workspace-header button').forEach((el) => {
          el.disabled = state.busy;
        });
        return;
      }
      videoEditor?.dispose();
      videoEditor = null;
      const content = state.loading
        ? '<p role="status">正在读取本机作品…</p>'
        : state.projectId && state.project
          ? hooks.surface
            ? videoWorkspaceMarkup(hooks.surface === 'edit')
            : state.advanced
              ? detailMarkup()
              : guideMarkup()
          : listMarkup();
      root.innerHTML = `<div class="sp-notices"><p data-sp-error role="alert">${esc(state.error || state.pollError)}</p><p data-sp-message role="status">${esc(state.message)}</p><p data-sp-checkpoint role="status">${esc(checkpointNotice)}</p>${state.error && state.dirty ? `<div class="actions">${button('导出未保存草稿', 'exportDraft')}${button('放弃本地草稿并重新读取', 'discardDraft')}</div>` : ''}</div>${state.modal ? modalMarkup() : content}`;
      for (const detail of root.querySelectorAll('details[data-sp-image-history]'))
        detail.open = state.imageHistoryOpen.has(detail.dataset.spImageHistory);
      const newVideoHost = root.querySelector('[data-video-edit]');
      if (newVideoHost) syncVideoEditor(newVideoHost);
      root.setAttribute('aria-busy', String(state.busy));
      if (state.busy)
        root.querySelectorAll('button').forEach((b) => {
          b.disabled = true;
        });
      updateRunRefreshHint();
    }
    async function download(name, content, mime = 'text/plain;charset=utf-8') {
      if (global.studio?.saveTextFile) {
        const result = await global.studio.saveTextFile({
          text: content,
          suggestedName: name,
          extension: name.split('.').pop()
        });
        if (result?.ok === false) throw new Error(result.error?.message || '导出失败，请重试。');
        notify(
          result?.cancelled ? '已取消保存，原内容仍保留。' : `已保存：${result?.path || '所选位置'}`
        );
        return result;
      }
      const url = URL.createObjectURL(new Blob([content], { type: mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
    function confirm(title, text, execute, submit) {
      state.modal = { type: 'confirm', title, text, execute, submit };
    }
    async function action(name, value) {
      assertOpen();
      if (name === 'closeModal') {
        clearFormRecovery();
        state.modal = null;
        return;
      }
      if (name === 'confirm') {
        const execute = state.modal.execute;
        await execute();
        state.modal = null;
        return;
      }
      if (name === 'teamAdopt' || name === 'teamHandoff') {
        const owner = state.projectId,
          epoch = state.epoch;
        const adoption = state.teamRecords.find((item) => item.shotId === value && !item.stale);
        await command(
          name === 'teamAdopt' ? 'screenplay.team.adopt' : 'screenplay.team.handoff',
          args({ shotId: value, adoptionId: adoption?.id })
        );
        const saved = await command('screenplay.team.list', { projectId: owner });
        if (owned(epoch, owner)) {
          state.teamRecords = saved.records;
          notify(
            name === 'teamAdopt'
              ? '已采用本镜版本。准备好后可交给望舒。'
              : '望舒已收到采用稿，可在分镜视频查看。'
          );
        }
        return;
      }
      if (name === 'create') return hooks.onCreateProject?.();
      if (name === 'createAdapt') return hooks.onCreateProject?.('adapt');
      if (name === 'open') return hooks.onOpenProject?.(value);
      if (name === 'openEpisodeCanvas') {
        await flush();
        assertOpen();
        return hooks.onOpenStoryboard?.(state.projectId, value);
      }
      if (name === 'openEpisodeWorkspace') {
        await flush();
        assertOpen();
        return hooks.onOpenProject?.(state.projectId, value, state.episodeId);
      }
      if (name === 'toggleAdvanced') {
        await flush();
        state.advanced = !state.advanced;
        if (!state.advanced) await load();
        return;
      }
      if (name === 'refreshGuide') {
        await flush();
        await load();
        return;
      }
      if (name === 'guideModelSettings' || name === 'configureModels') {
        state.modal = null;
        return hooks.onConfigureModels?.();
      }
      if (name === 'prepareGuide') {
        await flush();
        const stage = value;
        if (!GUIDE_STEPS.some(([id]) => id === stage)) throw new Error('未找到这个制作步骤。');
        const [language, media] = await Promise.all([
          stage === 'video' ? {} : command('assistant.providers.list'),
          stage === 'script' ? {} : command('generation.providers.list')
        ]);
        const text = language.providers || [];
        const images = (media.providers || []).filter((p) => p.kind === 'image');
        const videos = (media.providers || []).filter(
          (p) =>
            p.kind === 'video' &&
            (p.vendorId !== 'vidu-video' || ['viduq2-turbo', 'viduq2-pro'].includes(p.model)) &&
            (!p.videoCapabilities || p.videoCapabilities.modes.includes('image-to-video'))
        );
        state.modal = {
          type: 'guide',
          stage,
          text,
          images,
          videos,
          reusableVideo: media.reusableVideo || [],
          requestId: global.crypto.randomUUID(),
          data: {
            textProviderId:
              [
                stage === 'script' ? language.teamModels?.writing : language.teamModels?.video || language.roles?.videoPlan,
                language.roles?.writer,
                language.defaultProviderId
              ].find((id) => text.some((item) => item.id === id)) ||
              text.find((p) => !p.creditModel)?.id ||
              '',
            imageProviderId: images.find((p) => p.isDefault)?.id || images.find((p) => !p.creditModel)?.id || '',
            videoProviderId: videos.find((p) => p.isDefault)?.id || videos.find((p) => !p.creditModel)?.id || '',
            resolution: '540p'
          }
        };
        if (stage === 'video')
          fitVideoOptions(
            state.modal.data,
            videos.find((provider) => provider.id === state.modal.data.videoProviderId)
          );
        return;
      }
      if (name === 'enableGuideVideo') {
        await command('generation.providers.enableLegacyVideo', { id: value });
        state.modal = null;
        return action('prepareGuide', 'video');
      }
      if (name === 'prepareGuideResume') {
        const language = await command('assistant.providers.list');
        const text = language.providers || [];
        state.modal = {
          type: 'guideResume',
          jobId: value,
          text,
          data: {
            textProviderId:
              language.teamModels?.video || language.roles?.videoPlan || language.roles?.writer || language.defaultProviderId || text.find((p) => !p.creditModel)?.id || ''
          }
        };
        return;
      }
      if (['startGuide', 'resumeGuide', 'resumeGuideWithModel'].includes(name)) {
        const m = state.modal;
        const job =
          name !== 'startGuide'
            ? await command(
                'screenplay.guide.resume',
                args(
                  name === 'resumeGuideWithModel'
                    ? { jobId: m.jobId, textProviderId: m.data.textProviderId }
                    : { jobId: value }
                )
              )
            : await command(
                'screenplay.guide.start',
                args({
                  stage: m.stage,
                  ...(state.episodeId ? { episodeId: state.episodeId } : {}),
                  requestId: m.requestId,
                  ...(m.data.textProviderId ? { textProviderId: m.data.textProviderId } : {}),
                  ...(m.data.imageProviderId ? { imageProviderId: m.data.imageProviderId } : {}),
                  ...(m.data.videoProviderId ? { videoProviderId: m.data.videoProviderId } : {}),
                  ...(m.stage === 'video'
                    ? {
                        options: {
                          video: {
                            mode: 'image-to-video',
                            options: {
                              resolution: m.data.resolution,
                              duration: 5,
                              aspectRatio: state.data.settings.ratio
                            }
                          }
                        }
                      }
                    : {})
                })
              );
        state.modal = null;
        state.guide = {
          ...state.guide,
          jobs: [job, ...(state.guide?.jobs || []).filter((j) => j.id !== job.id)]
        };
        schedule();
        return;
      }
      if (name === 'toggleLayout') {
        state.listLayout = state.listLayout === 'grid' ? 'list' : 'grid';
        try {
          (global.SJLocalStorage || global.localStorage).setItem(
            'reignix.screenplay.list-layout',
            state.listLayout
          );
        } catch {}
        return;
      }
      if (name === 'reload') {
        await flush();
        await load();
        return;
      }
      if (name === 'exportDraft') {
        await download(
          (state.project?.name || '剧本') + '-未保存草稿.txt',
          `${state.draft.title}\n\n${state.draft.content}\n\n【概要】\n${state.draft.summary}\n\n【规划】\n${state.draft.plan}`
        );
        return;
      }
      if (name === 'discardDraft') {
        confirm(
          '放弃未保存的本地草稿',
          '建议先导出未保存草稿。此操作将读取当前已保存版本。',
          async () => {
            clearEpisodeRecovery();
            state.dirty = false;
            state.modal = null;
            await load();
          }
        );
        return;
      }
      if (name === 'renameProject') {
        const p = state.projects.find((p) => p.id === value);
        state.modal = { type: 'rename', project: p, data: { name: p.name } };
        return;
      }
      if (name === 'saveRename') {
        const m = state.modal;
        await command('project.save', {
          projectId: m.project.id,
          expectedRevision: m.project.revision,
          patch: { name: m.data.name }
        });
        state.modal = null;
        await load();
        return;
      }
      if (name === 'exportProject') {
        const result = await command('project.export', { projectId: value, format: 'json' });
        notify(
          `项目包已导出：${result.directory || result.path || result.files?.join('、') || '请到导出目录查看'}`
        );
        return;
      }
      if (name === 'trashProject') {
        const p = state.projects.find((p) => p.id === value);
        confirm('移入回收站', `将“${p.name}”移入回收站。当前工程支持三天内恢复。`, async () => {
          await command('project.delete', { projectId: p.id, expectedRevision: p.revision });
          await load();
        });
        return;
      }
      if (name === 'save') {
        await flush();
        notify('分集已保存');
        return;
      }
      if (
        [
          'list',
          'tab',
          'episode',
          'generate',
          'settings',
          'search',
          'history',
          'assistant',
          'newEpisode',
          'importEpisodes',
          'editShot',
          'insertShot',
          'editAsset',
          'assetsBatch',
          'assetsImport',
          'assetsExport',
          'copyAsset',
          'cast',
          'exportEpisodes',
          'exportCsv',
          'importImages',
          'imageGenerate',
          'shotImageGenerate',
          'videoGenerate',
          'imageAdopt',
          'shotImageAdopt',
          'videoAdopt',
          'videoConfirmCanvas'
        ].includes(name)
      )
        await flush();
      if (name === 'list')
        return hooks.onBackToProjects ? hooks.onBackToProjects() : hooks.onOpenProject?.(null);
      if (name === 'tab') {
        state.advanced = true;
        state.tab = value;
        return;
      }
      if (name === 'episode') {
        state.episodeId = value;
        resetDraft();
        restoreEpisodeRecovery();
        state.selectedShots.clear();
        Object.assign(state, await readGuide(state.projectId, state.episodeId));
        schedule();
        return;
      }
      if (name === 'assistant') return hooks.onOpenAssistant?.(state.projectId);
      if (name === 'assetsBatch') {
        const ids = filteredAssets().map((a) => a.id);
        if (!ids.length) throw new Error('当前类别没有资产可维护。');
        state.modal = {
          type: 'assetsBatch',
          ids,
          data: { prefix: '', suffix: '', clearImages: false }
        };
        return;
      }
      if (name === 'saveAssetsBatch') {
        await mutate(
          'screenplay.assets.update',
          {
            assetIds: state.modal.ids,
            ...state.modal.data
          },
          '资产维护已保存'
        );
        state.modal = null;
        return;
      }
      if (name === 'assetsExport') {
        const assets = filteredAssets().map(({ kind, name, description, prompt }) => ({
          kind,
          name,
          description,
          prompt
        }));
        if (!assets.length) throw new Error('当前类别没有资产可导出。');
        await download(
          `REIGNIX-${state.project.name}-资产清单.json`,
          JSON.stringify(
            { schema: 'reignix.screenplay-assets.v1', brand: 'REIGNIX', assets },
            null,
            2
          ),
          'application/json;charset=utf-8'
        );
        return;
      }
      if (name === 'assetsImport') {
        state.modal = { type: 'assetsImport', data: { content: '', duplicates: 'skip' } };
        return;
      }
      if (name === 'saveAssetsImport') {
        let value;
        try {
          value = JSON.parse(state.modal.data.content);
        } catch {
          throw new Error('资产清单需要有效 JSON。');
        }
        const assets = Array.isArray(value) ? value : value?.assets;
        if (!Array.isArray(assets)) throw new Error('没有找到资产清单。');
        await mutate(
          'screenplay.assets.import',
          { assets, duplicates: state.modal.data.duplicates },
          '资产清单已导入'
        );
        state.modal = null;
        return;
      }
      if (name === 'removeVideoReference') {
        const d = state.modal.data;
        d.referenceAssetIds = (d.referenceAssetIds || []).filter((id) => id !== value);
        markFormDirty();
        return;
      }
      if (name === 'importImages' || name === 'importVideoReferences') {
        if (!global.studio?.importFiles) throw new Error('请从 REIGNIX 桌面应用选择本机文件。');
        const owner = state.projectId,
          epoch = state.epoch;
        const previous = new Set(state.project.assets.map((asset) => asset.id));
        const result = await global.studio.importFiles(owner, state.project.revision);
        if (!owned(epoch, owner) || result.cancelled) return;
        await accept(result.result || result.project || state.project, epoch, owner);
        if (name === 'importVideoReferences' && state.modal?.type === 'videoGenerate') {
          const m = state.modal;
          const limits = m.providers.find((p) => p.id === m.data.providerId)?.videoCapabilities
            ?.multimodal;
          const selected = new Set(m.data.referenceAssetIds || []);
          const counts = { image: 0, video: 0, audio: 0 };
          for (const asset of state.project.assets)
            if (selected.has(asset.id)) counts[asset.type]++;
          for (const asset of state.project.assets) {
            if (
              !previous.has(asset.id) &&
              supportsVideoReference(asset, limits) &&
              selected.size < limits.max &&
              counts[asset.type] < limits[asset.type]
            ) {
              selected.add(asset.id);
              counts[asset.type]++;
            }
          }
          m.data.referenceAssetIds = [...selected];
          markFormDirty(m);
        }
        if (!result.ok) throw new Error(result.error?.message || '导入未完成，请检查文件。');
        notify(
          name === 'importVideoReferences'
            ? '素材已导入作品，符合当前规格的素材已加入参考。'
            : '已导入到当前作品。可以在资产或镜头的编辑表单中绑定图片。'
        );
        return;
      }
      if (['imageGenerate', 'shotImageGenerate', 'videoGenerate'].includes(name)) {
        const video = name === 'videoGenerate';
        const isShot = name !== 'imageGenerate';
        const items = isShot
          ? currentShots().filter((s) =>
              value === 'selected' ? state.selectedShots.has(s.id) : s.id === value
            )
          : state.data.assets.filter((a) =>
              value === 'missing'
                ? (!state.category || a.kind === state.category) &&
                  !a.imageAssetId &&
                  a.prompt.trim()
                : a.id === value
            );
        if (!items.length)
          throw new Error(isShot ? '请先选择镜头。' : '当前没有待生成且已填写提示词的资产。');
        const max = video ? 100 : 20;
        if (items.length > max) throw new Error(`单批最多提交 ${max} 项，请缩小选择范围。`);
        const listing = await command('generation.providers.list');
        const providers = (listing.providers || []).filter(
          (p) => p.kind === (video ? 'video' : 'image')
        );
        state.modal = {
          type: name,
          providers,
          items: copy(items),
          requestId: global.crypto.randomUUID(),
          data: {
            providerId: providers.find((p) => p.isDefault)?.id || providers.find((p) => !p.creditModel)?.id || '',
            ratio: state.data.settings.ratio,
            mode: video && items.every((s) => s.imageAssetId) ? 'image-to-video' : 'text-to-video',
            duration: '5',
            resolution: '720p',
            firstFrame: video ? items[0]?.imageAssetId || '' : '',
            lastFrame: '',
            ...(video
              ? {
                  queue: '',
                  referenceAssetIds: [
                    ...new Set(
                      [
                        items[0].imageAssetId,
                        ...(items[0].references || []).map((ref) => ref.assetId),
                        ...(state.data.shotMeta[items[0].id]?.assetIds || []).map(
                          (id) => asset(id)?.imageAssetId
                        )
                      ].filter(Boolean)
                    )
                  ],
                  videoPrompt: state.data.shotMeta[items[0].id]?.videoPrompt || ''
                }
              : {}),
            useReferences: name === 'shotImageGenerate',
            prompt: video ? '' : items[0].prompt
          }
        };
        if (video)
          fitVideoOptions(
            state.modal.data,
            providers.find((provider) => provider.id === state.modal.data.providerId)
          );
        return;
      }
      if (name === 'startImages') {
        const m = state.modal,
          d = m.data;
        const prompts = m.items.map((a) =>
          [
            m.items.length === 1 ? d.prompt.trim() : a.prompt.trim(),
            state.data.settings.style.trim()
          ]
            .filter(Boolean)
            .join('\n\n')
        );
        if (!d.providerId || prompts.some((p) => !p || p.length > 20000))
          throw new Error('请选择图片模型，并为每项填写不超过 20,000 字符的图片提示词。');
        const isShot = m.type === 'shotImageGenerate';
        const references = m.items.map((item) => {
          if (!isShot || !d.useReferences) return [];
          const ids = (state.data.shotMeta[item.id]?.assetIds || [])
            .map((id) => asset(id)?.imageAssetId)
            .filter(Boolean);
          return [...new Set(ids)].map((assetId) => ({ assetId, role: 'reference_image' }));
        });
        if (references.some((items) => items.length > 12))
          throw new Error('单个镜头最多使用 12 张参考图片，请调整镜头资产引用。');
        const signature = JSON.stringify([d.providerId, d.ratio, prompts, references]);
        if (m.submissionSignature && m.submissionSignature !== signature)
          throw new Error('已有提交记录。如需修改参数，请关闭后重新创建任务。');
        m.submissionSignature = signature;
        try {
          for (const [i, a] of m.items.entries()) {
            const task = await command('generation.start', {
              projectId: state.projectId,
              requestId: imagePrefix(a.id, isShot) + m.requestId,
              kind: 'image',
              providerId: d.providerId,
              mode: references[i].length ? 'image-to-image' : 'text-to-image',
              references: references[i],
              prompt: prompts[i],
              options: { aspectRatio: d.ratio }
            });
            state.imageTasks = [task, ...state.imageTasks.filter((t) => t.id !== task.id)];
          }
          state.modal = null;
          notify('图片任务已提交。完成后可在对应卡片内预览并采用。');
        } finally {
          schedule();
        }
        return;
      }
      if (name === 'startVideo') {
        const m = state.modal,
          d = m.data,
          ids = m.items.map((s) => s.id);
        if (!d.providerId) throw new Error('请选择视频模型。');
        const provider = m.providers.find((item) => item.id === d.providerId);
        const caps = provider?.videoCapabilities;
        const minDuration = caps?.minDuration || 1;
        const maxDuration = caps?.maxDuration || 10;
        if (
          !Number.isInteger(Number(d.duration)) ||
          Number(d.duration) < minDuration ||
          Number(d.duration) > maxDuration
        )
          throw new Error(
            '此型号的视频时长须为 ' + minDuration + ' 到 ' + maxDuration + ' 秒的整数。'
          );
        if (d.mode === 'image-to-video' && m.items.some((s) => !s.imageAssetId))
          throw new Error('选择图生视频时，每个镜头都需要绑定参考图片。');
        let referencesByShot;
        if (d.mode === 'first-last-frame') {
          if (!d.firstFrame || !d.lastFrame) throw new Error('请分别选择首帧和尾帧图片。');
          referencesByShot = {
            [ids[0]]: [
              { assetId: d.firstFrame, role: 'first_frame' },
              { assetId: d.lastFrame, role: 'last_frame' }
            ]
          };
        }
        const multimodalSingle = d.mode === MULTIMODAL_MODE && ids.length === 1;
        if (multimodalSingle) {
          if (!d.referenceAssetIds?.length) throw new Error('请先选择至少一项全能参考素材。');
          referencesByShot = {
            [ids[0]]: d.referenceAssetIds.map((assetId) => ({ assetId, role: 'reference' }))
          };
        }
        const usesVidu = provider?.cliChannelId === 'vidu' || provider?.protocol === 'vidu-video';
        const batch = await command(
          'screenplay.video.start',
          args({
            shotIds: ids,
            requestId: m.requestId,
            providerId: d.providerId,
            mode: d.mode,
            options: {
              resolution: d.resolution,
              aspectRatio: d.ratio,
              duration: Number(d.duration),
              ...(usesVidu && d.queue ? { offPeak: d.queue === 'offPeak' } : {})
            },
            ...(multimodalSingle && d.videoPrompt?.trim() ? { prompt: d.videoPrompt.trim() } : {}),
            ...(referencesByShot ? { referencesByShot } : {})
          })
        );
        state.videoTasks = [
          batch,
          ...state.videoTasks.filter((b) => (b.id || b.batchId) !== (batch.id || batch.batchId))
        ];
        state.modal = null;
        notify(
          provider?.cliChannelId === 'jimeng-canvas'
            ? '正在查询即梦积分，在镜头视频任务中确认报价后开始生成。'
            : '视频任务已登记。可在分镜下查看进度、预览与采用候选。'
        );
        schedule();
        return;
      }
      if (name === 'refreshMedia') {
        const owner = state.projectId,
          epoch = state.epoch;
        const media = await readMedia(owner);
        if (!Object.keys(media).length) throw new Error('无法读取生成记录，请稍后再试。');
        if (!owned(epoch, owner)) return;
        Object.assign(state, media);
        await accept(await command('project.get', { id: owner }), epoch, owner);
        schedule();
        return;
      }
      if (name === 'imageResume' || name === 'imageCancel') {
        await command(name === 'imageResume' ? 'generation.get' : 'generation.cancel', {
          projectId: state.projectId,
          id: value,
          ...(name === 'imageResume' ? { refresh: true } : {})
        });
        return action('refreshMedia');
      }
      if (name === 'imageAdopt' || name === 'shotImageAdopt') {
        const [demandId, taskId, imageAssetId] = value.split(':');
        const isShot = name === 'shotImageAdopt';
        const a = isShot ? shot(demandId) : asset(demandId),
          t = state.imageTasks.find((item) => item.id === taskId);
        if (
          !a ||
          !t?.requestId.startsWith(imagePrefix(a.id, isShot)) ||
          t.status !== 'complete' ||
          !t.assetIds?.includes(imageAssetId)
        )
          throw new Error('这个图片候选已变化，请刷新记录后重试。');
        if (isShot) {
          const meta = state.data.shotMeta[a.id];
          await mutate(
            'screenplay.shot.save',
            {
              shot: { id: a.id, imageAssetId },
              episodeId: meta?.episodeId || state.episodeId,
              assetIds: meta?.assetIds || []
            },
            '已采用分镜图'
          );
        } else {
          await mutate('screenplay.asset.save', { asset: { ...a, imageAssetId } }, '已采用图片');
        }
        return;
      }
      if (name === 'videoAdopt') {
        const [batchId, shotId, assetId] = value.split(':');
        await mutate('screenplay.video.adopt', { batchId, shotId, assetId }, '已采用镜头视频');
        return action('refreshMedia');
      }
      if (name === 'videoConfirmCanvas') {
        const [batchId, shotId, canvasQuote] = JSON.parse(value);
        const epoch = state.epoch;
        const owner = state.projectId;
        try {
          const batch = await command(
            'screenplay.video.confirmCanvas',
            args({ batchId, shotId, canvasQuote })
          );
          if (!owned(epoch, owner)) return;
          state.videoTasks = state.videoTasks.map((item) =>
            (item.batchId || item.id) === batchId ? batch : item
          );
          notify('已确认即梦积分，视频将自动保存到当前作品。');
          schedule();
        } catch (error) {
          if (error.code === 'CLI_CANVAS_QUOTE_CHANGED' && owned(epoch, owner)) {
            const media = await readMedia(owner);
            if (owned(epoch, owner)) Object.assign(state, media);
          }
          throw error;
        }
        return;
      }
      if (name === 'videoResume' || name === 'videoCancel') {
        if (name === 'videoResume') {
          confirm(
            '恢复本批视频',
            '已有服务商编号的镜头会查询原任务。本批尚未提交的镜头会按原参数提交，可能产生费用。',
            async () => {
              await command('screenplay.video.resume', {
                projectId: state.projectId,
                batchId: value
              });
              await action('refreshMedia');
            },
            '继续本批任务'
          );
        } else {
          await command('screenplay.video.cancel', { projectId: state.projectId, batchId: value });
          await action('refreshMedia');
        }
        return;
      }
      if (name === 'videoRetrySave') {
        await command('screenplay.video.retryPersistence', {
          projectId: state.projectId,
          batchId: value
        });
        return action('refreshMedia');
      }
      if (name === 'assembleVideo') {
        await flush();
        if (!state.episodeId) throw new Error('请先选择分集。');
        const requestId = global.crypto.randomUUID();
        const outputProfile = state.assemblyOutputProfile;
        confirm(
          '合成整集 MP4',
          '将采用的镜头视频按当前集顺序合成一份本地 MP4。尚有镜头未采用视频时会提示补齐。',
          async () => {
            const job = await command(
              'screenplay.video.assemble',
              args({ episodeId: state.episodeId, requestId, outputProfile })
            );
            state.assemblyJobs = [job, ...state.assemblyJobs.filter((j) => j.id !== job.id)];
            notify('本地合成已开始，可在整集成片区查看结果。');
            schedule();
          },
          '开始合成'
        );
        return;
      }
      if (name === 'resumeAssembly' || name === 'cancelAssembly') {
        const verb = name === 'resumeAssembly' ? 'resume' : 'cancel';
        await command('screenplay.video.assembly.' + verb, {
          projectId: state.projectId,
          jobId: value
        });
        return action('refreshMedia');
      }
      if (name === 'videoExport') {
        const [batchId, shotId] = value.split(':');
        const result = await command('screenplay.video.export', {
          projectId: state.projectId,
          batchId,
          shotIds: [shotId]
        });
        notify(
          `REIGNIX 镜头视频已导出：${result.directory || result.path || '请到作品导出目录查看'}`
        );
        return;
      }
      if (name === 'newEpisode') {
        state.advanced = true;
        state.tab = 'script';
        state.modal = {
          type: 'episode',
          data: { title: `第 ${state.data.episodes.length + 1} 集`, content: '' }
        };
        return;
      }
      if (name === 'saveEpisode') {
        await mutate('screenplay.episode.save', { episode: state.modal.data });
        state.episodeId = state.data.episodes.at(-1)?.id || '';
        resetDraft();
        state.modal = null;
        return;
      }
      if (name === 'moveEpisode') {
        await flush();
        await mutate('screenplay.episode.move', {
          episodeId: state.episodeId,
          delta: Number(value)
        });
        return;
      }
      if (name === 'removeEpisode') {
        await flush();
        if (!episode()) return;
        confirm(
          '删除当前分集',
          '此分集正文会从当前剧本移除，可通过历史版本恢复。有关联分镜时不能删除。',
          () => mutate('screenplay.episode.remove', { episodeId: state.episodeId })
        );
        return;
      }
      if (name === 'importEpisodes') {
        state.modal = {
          type: 'import',
          data: { title: '', content: '', files: [], skipExisting: true }
        };
        return;
      }
      if (name === 'saveImport') {
        const d = state.modal.data,
          episodes = [...d.files];
        if (d.content?.trim()) episodes.push({ title: d.title, content: d.content });
        await mutate('screenplay.episodes.import', { episodes, skipExisting: !!d.skipExisting });
        state.modal = null;
        return;
      }
      if (name === 'exportEpisodes') {
        await download(
          state.project.name + '-分集剧本.txt',
          state.data.episodes.map((e) => `【${e.title}】\n${e.content}`).join('\n\n')
        );

        return;
      }
      if (name === 'exportCsv') {
        const quote = (s) => {
          const text = String(s ?? '');
          const safe = /^[\s]*[=+\-@\t\r]/.test(text) ? "'" + text : text;
          return '"' + safe.replace(/"/g, '""') + '"';
        };
        await download(
          state.project.name + '-文字分镜.csv',
          '\ufeff' +
            [
              ['镜号', '分集', '标题', '景别', '机位', '秒数', '动作对白', '图片提示词'],
              ...state.project.shots.map((s, i) => [
                i + 1,
                state.data.episodes.find((e) => e.id === state.data.shotMeta[s.id]?.episodeId)
                  ?.title || '',
                s.title,
                s.scale,
                s.movement,
                s.duration,
                s.script,
                s.prompt
              ])
            ]
              .map((row) => row.map(quote).join(','))
              .join('\r\n'),
          'text/csv;charset=utf-8'
        );
        return;
      }
      if (name === 'editShot' || name === 'insertShot') {
        if (!episode()) throw new Error('请先添加分集');
        const s =
          name === 'editShot' && value
            ? copy(shot(value))
            : {
                title: '',
                script: '',
                scale: '',
                movement: '',
                prompt: '',
                duration: 5,
                imageAssetId: ''
              };
        const meta = state.data.shotMeta[s.id];
        state.modal = {
          type: 'shot',
          data: {
            ...s,
            videoPrompt: meta?.videoPrompt || '',
            episodeId: meta?.episodeId || state.episodeId,
            assetIds: [...(meta?.assetIds || [])],
            afterShotId: name === 'insertShot' ? value : ''
          }
        };
        return;
      }
      if (name === 'saveShot') {
        const d = state.modal.data;
        await mutate('screenplay.shot.save', {
          shot: {
            ...(d.id ? { id: d.id } : {}),
            title: d.title,
            script: d.script,
            scale: d.scale,
            movement: d.movement,
            duration: Number(d.duration),
            prompt: d.prompt,
            imageAssetId: d.imageAssetId || null
          },
          episodeId: d.episodeId,
          videoPrompt: d.videoPrompt,
          assetIds: d.assetIds,
          ...(d.afterShotId ? { afterShotId: d.afterShotId } : {})
        });
        state.modal = null;
        return;
      }
      if (name === 'removeShot') {
        confirm('删除文字分镜', '移除当前分镜，保留已登记图片。历史版本仍可恢复。', () =>
          mutate('screenplay.shot.remove', { shotId: value })
        );
        return;
      }
      if (name === 'moveShot') {
        const [shotId, delta] = value.split(':');
        await mutate('screenplay.shot.move', { shotId, delta: Number(delta) });
        return;
      }
      if (name === 'selectShots') {
        const visible = state.project.shots.filter(
          (s) =>
            !state.episodeId ||
            state.data.shotMeta[s.id]?.episodeId === state.episodeId ||
            !state.data.shotMeta[s.id]?.episodeId
        );
        const all = visible.every((s) => state.selectedShots.has(s.id));
        state.selectedShots = new Set(all ? [] : visible.map((s) => s.id));
        return;
      }
      if (name === 'mergeShots') {
        if (state.selectedShots.size < 2) throw new Error('请至少选择两个相邻镜头');
        confirm(
          '合并相邻镜头',
          '合并所选相邻镜头的文字、时长和素材引用，保留历史版本。',
          async () => {
            await mutate('screenplay.shots.merge', { shotIds: [...state.selectedShots] });
            state.selectedShots.clear();
          }
        );
        return;
      }
      if (name === 'editAsset' || name === 'copyAsset') {
        const a = value
          ? copy(asset(value))
          : { kind: 'character', name: '', description: '', prompt: '', imageAssetId: '' };
        if (name === 'copyAsset') {
          delete a.id;
          a.name += ' 副本';
        }
        state.modal = { type: 'asset', data: a };
        return;
      }
      if (name === 'saveAsset') {
        await mutate('screenplay.asset.save', { asset: state.modal.data });
        state.modal = null;
        return;
      }
      if (name === 'removeAsset') {
        confirm('移除资产需求', '仅移除这项需求，不删除原图片。分镜仍引用时不能移除。', () =>
          mutate('screenplay.asset.remove', { assetId: value })
        );
        return;
      }
      if (name === 'checkAssets') {
        state.modal = {
          type: 'missing',
          result: await command('screenplay.assets.check', {
            projectId: state.projectId,
            episodeIds: state.episodeId ? [state.episodeId] : []
          })
        };
        return;
      }
      if (name === 'settings') {
        state.modal = { type: 'settings', data: copy(state.data.settings) };
        return;
      }
      if (name === 'saveSettings') {
        await mutate('screenplay.settings.save', { settings: state.modal.data });
        state.modal = null;
        return;
      }
      if (name === 'generate') {
        const listing = await command('assistant.providers.list');
        const providers = listing.providers || [];
        state.modal = {
          type: 'generate',
          providers,
          data: {
            kind: value,
            providerId:
              [
                ['plan', 'storyboard', 'assets'].includes(value)
                  ? listing.teamModels?.video || listing.roles?.videoPlan : listing.teamModels?.writing,
                listing.roles?.writer,
                listing.defaultProviderId
              ].find((id) => providers.some((item) => item.id === id)) ||
              providers.find((p) => !p.creditModel)?.id ||
              '',
            episodeId: state.episodeId,
            planning: episode()?.plan ? 'existing' : 'none',
            instruction: ''
          }
        };
        return;
      }
      if (name === 'startRun') {
        const d = state.modal.data;
        const run = await command(
          'screenplay.run.start',
          args({
            ...d,
            episodeId: d.kind === 'adapt' ? undefined : d.episodeId,
            requestId: global.crypto.randomUUID()
          })
        );
        state.runs.unshift(run);
        state.modal = null;
        state.tab = 'runs';
        notify('文字任务已登记。完成后请查看候选并决定是否采用。');
        schedule();
        return;
      }
      if (name === 'refreshRuns') {
        state.runs = await command('screenplay.run.list', { projectId: state.projectId });
        schedule();
        return;
      }
      if (name === 'resumeRun') {
        await flush();
        const run = await command('screenplay.run.resume', args({ runId: value }));
        state.runs = [run, ...state.runs.filter((r) => r.id !== value)];
        notify('已继续未完成的场景。完成后会统一显示完整候选。');
        schedule();
        return;
      }
      if (name === 'cancelRun') {
        const stopped = await command('screenplay.run.cancel', {
          projectId: state.projectId,
          runId: value
        });
        state.runs = [stopped, ...state.runs.filter((r) => r.id !== value)];
        notify(
          stopped.status === 'cancelled'
            ? '任务已停止，已完成内容保留；需要时可继续未完成的场景。'
            : '已读取任务当前状态。'
        );
        schedule();
        return;
      }
      if (name === 'task') {
        state.message = '';
        state.modal = {
          type: 'task',
          run: await command('screenplay.run.get', { projectId: state.projectId, runId: value })
        };
        return;
      }
      if (name === 'adoptRun') {
        await mutate(
          'screenplay.run.adopt',
          { runId: state.modal.run.id },
          '候选已采用，原版本仍保留在历史中'
        );
        state.runs = await command('screenplay.run.list', { projectId: state.projectId });
        state.modal = null;
        return;
      }
      if (name === 'history') {
        const result = await command('project.history', { id: state.projectId });
        state.modal = { type: 'history', history: result.history };
        return;
      }
      if (name === 'restore') {
        confirm('恢复作品历史版本', `将版本 ${value} 恢复为新的当前版本。当前版本仍保留。`, () =>
          mutate('project.restore', { revision: Number(value) }, '已恢复历史版本')
        );
        return;
      }
      if (name === 'search') {
        state.modal = {
          type: 'search',
          data: { query: '', scope: 'script', find: '', replacement: '' }
        };
        return;
      }
      if (name === 'replace') {
        const d = copy(state.modal.data);
        confirm('执行全文替换', `将所选范围内的“${d.find}”替换为“${d.replacement}”。`, () =>
          mutate('screenplay.replace', { scope: d.scope, find: d.find, replacement: d.replacement })
        );
        return;
      }
      if (name === 'cast') {
        if (!state.selectedShots.size) throw new Error('请先选择需要替换角色的分镜');
        const chars = state.data.assets.filter((a) => a.kind === 'character');
        if (chars.length < 2) throw new Error('请先准备原角色与替换角色两项需求');
        state.modal = {
          type: 'cast',
          data: { fromAssetId: chars[0].id, toAssetId: chars[1].id, sceneAssetId: '' }
        };
        return;
      }
      if (name === 'saveCast') {
        await mutate('screenplay.cast.replace', {
          ...state.modal.data,
          shotIds: [...state.selectedShots]
        });
        state.modal = null;
        return;
      }
      if (name === 'reconcile') {
        confirm(
          '从当前全文重建分集',
          '当前全文将成为一集。原分集拆分、概要和规划可通过历史版本恢复；现有分镜与资产需求保留。',
          () => mutate('screenplay.reconcile', {}, '已按当前全文建立分集')
        );
        return;
      }
    }
    async function click(event) {
      const target = event.target.closest('[data-screenplay-action]');
      if (!target || !root.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (state.busy) return;
      state.busy = true;
      state.error = '';
      const epoch = state.epoch;
      if (state.modal) state.modal.error = '';
      root.setAttribute('aria-busy', 'true');
      root.querySelectorAll('button').forEach((b) => {
        if (!b.closest('[data-video-edit]')) b.disabled = true;
      });
      updateRunRefreshHint();
      try {
        await videoEditor?.flush();
        await action(target.dataset.screenplayAction, target.dataset.value);
        if (!state.modal?.dirty) clearFormRecovery();
      } catch (error) {
        if (!state.disposed) {
          if (state.modal) state.modal.error = error.message || String(error);
          else state.error = error.message || String(error);
        }
      } finally {
        state.busy = false;
        if (!state.disposed && (state.epoch === epoch || !state.loading)) render();
      }
    }
    async function search(query) {
      const token = ++state.searchEpoch,
        owner = state.projectId;
      const results = root.querySelector('[data-sp-search-results]');
      if (!query.trim()) {
        if (results) results.innerHTML = '';
        return;
      }
      try {
        const response = await command('screenplay.search', { projectId: owner, query });
        if (
          state.disposed ||
          token !== state.searchEpoch ||
          state.modal?.type !== 'search' ||
          state.projectId !== owner
        )
          return;
        const current = root.querySelector('[data-sp-search-results]');
        if (current)
          current.innerHTML =
            response.matches
              .map(
                (m) =>
                  `<article><h4>${esc(m.title || m.id)} · ${esc({ episode: '分集', shot: '分镜', asset: '资产' }[m.kind])}</h4><p class="sp-prose">${esc(m.excerpt)}</p></article>`
              )
              .join('') || empty('没有匹配内容');
      } catch (error) {
        if (token === state.searchEpoch && !state.disposed) {
          state.modal.error = error.message;
          const errorNode = root.querySelector('[data-sp-modal-error]');
          if (errorNode) errorNode.textContent = error.message;
        }
      }
    }
    function input(event) {
      const el = event.target;
      if (el.dataset.spShot) {
        if (el.checked) state.selectedShots.add(el.dataset.spShot);
        else state.selectedShots.delete(el.dataset.spShot);
        return;
      }
      if (el.dataset.spRef && state.modal?.type === 'shot') {
        const refs = new Set(state.modal.data.assetIds);
        if (el.checked) refs.add(el.dataset.spRef);
        else refs.delete(el.dataset.spRef);
        state.modal.data.assetIds = [...refs];
        markFormDirty();
        return;
      }
      const key = el.dataset.spField;
      if (!key) return;
      const value = el.type === 'checkbox' ? el.checked : el.value;
      if (key === 'assemblyOutputProfile') {
        state.assemblyOutputProfile = value;
        return;
      }
      if (key.startsWith('episode.') && state.draft) {
        state.draft[key.slice(8)] = value;
        state.dirty = true;
        checkpointEpisode();
        updateNotice();
        return;
      }
      if (key.startsWith('modal.') && state.modal) {
        if (key === 'modal.nextReferenceAssetId' && state.modal.type === 'videoGenerate') {
          if (!value) return;
          const m = state.modal;
          m.data.referenceAssetIds = [...new Set([...(m.data.referenceAssetIds || []), value])];
          markFormDirty(m);
          render();
          root.querySelector('[data-sp-field="modal.nextReferenceAssetId"]')?.focus();
          return;
        }
        state.modal.data[key.slice(6)] = value;
        if (!['search', 'generate'].includes(state.modal.type)) markFormDirty();
        if (key === 'modal.mode' && state.modal.type === 'videoGenerate') {
          render();
          root.querySelector('[data-sp-field="modal.mode"]')?.focus();
        }
        if (key === 'modal.providerId' && state.modal.type === 'videoGenerate') {
          fitVideoOptions(
            state.modal.data,
            state.modal.providers.find((provider) => provider.id === value)
          );
          render();
          root.querySelector('[data-sp-field="modal.providerId"]')?.focus();
        }
        if (key === 'modal.videoProviderId' && state.modal.type === 'guide') {
          fitVideoOptions(
            state.modal.data,
            state.modal.videos.find((provider) => provider.id === value)
          );
          render();
          root.querySelector('[data-sp-field="modal.videoProviderId"]')?.focus();
        }
        if (key === 'modal.query') {
          clearTimeout(searchTimer);
          searchTimer = setTimeout(() => search(value), 180);
        }
        return;
      }
      if (key === 'listFilter') {
        state.filter = value;
        const start = el.selectionStart,
          end = el.selectionEnd;
        render();
        const next = root.querySelector('[data-sp-field="listFilter"]');
        next?.focus();
        next?.setSelectionRange(start, end);
      }
      if (key === 'listSort') {
        state.sort = value;
        render();
      }
      if (key === 'category') {
        state.category = value;
        render();
      }
      if (key === 'guideEpisode' && !state.busy && state.episodeId !== value) {
        if (videoEditor?.isBusy()) {
          el.value = state.episodeId;
          return;
        }
        const epoch = ++state.epoch;
        clearTimeout(timer);
        state.episodeId = value;
        resetDraft();
        restoreEpisodeRecovery();
        state.selectedShots.clear();
        state.guide = null;
        render();
        const owner = state.projectId;
        void readGuide(owner, value).then((result) => {
          if (!owned(epoch, owner) || state.episodeId !== value) return;
          Object.assign(state, result);
          render();
          schedule();
        });
      }
    }
    async function fileChange(event) {
      const el = event.target;
      if (el.dataset.spFile === 'assets' && state.modal?.type === 'assetsImport') {
        const modal = state.modal;
        const file = el.files?.[0];
        if (!file) return;
        try {
          if (file.size > 8 * 1024 * 1024) throw new Error('请选择不超过 8 MiB 的资产清单。');
          const content = new TextDecoder('utf-8', { fatal: true }).decode(
            await file.arrayBuffer()
          );
          if (state.disposed || state.modal !== modal) return;
          modal.data.content = content;
          markFormDirty(modal);
          render();
        } catch (error) {
          if (!state.disposed && state.modal === modal) {
            modal.error = error.message;
            render();
          }
        }
        return;
      }
      if (el.dataset.spFile !== 'episodes' || state.modal?.type !== 'import') return;
      const modal = state.modal;
      try {
        const files = [];
        for (const file of el.files) files.push(await readDocument(file, command));
        if (state.disposed || state.modal !== modal) return;
        modal.data.files = files;
        markFormDirty(modal);
        render();
      } catch (error) {
        if (!state.disposed && state.modal === modal) {
          modal.error = error.message;
          render();
        }
      }
    }
    root.addEventListener('click', click);
    root.addEventListener('input', input);
    root.addEventListener('change', fileChange);
    const unsavedForm = (forDesktopClose) =>
      state.modal?.dirty && (!forDesktopClose || formSnapshot() !== savedForm);
    const beforeUnload = (event) => {
      if (state.dirty || unsavedForm(true) || videoEditor?.hasUnsaved()) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    function dispose() {
      if (state.disposed) return;
      if (editSurface && !sameAccess()) accessInvalidated = true;
      state.disposed = true;
      videoEditor?.dispose();
      videoEditor = null;
      state.epoch++;
      state.searchEpoch++;
      clearTimeout(timer);
      clearTimeout(searchTimer);
      root.removeEventListener('click', click);
      root.removeEventListener('input', input);
      root.removeEventListener('change', fileChange);
      global.removeEventListener('beforeunload', beforeUnload);
      global.removeEventListener('sj-access-changed', accessChanged);
      root.classList.remove('sp-root');
    }
    async function syncProject(next) {
      const epoch = state.epoch,
        owner = state.projectId,
        selectedEpisode = state.episodeId;
      const safe = () =>
        owned(epoch, owner) &&
        sameAccess() &&
        !state.busy &&
        !state.dirty &&
        !state.modal?.dirty &&
        !videoEditor?.hasUnsaved() &&
        state.episodeId === selectedEpisode;
      if (!next || next.id !== owner || !safe()) return false;
      const [current, runs, media] = await Promise.all([
        command('screenplay.get', { projectId: owner }),
        command('screenplay.run.list', { projectId: owner }),
        readMedia(owner)
      ]);
      if (!safe() || current.project.revision < state.project.revision) return false;
      const guide = await readGuide(owner, selectedEpisode);
      if (
        !safe() ||
        current.project.revision < Math.max(state.project.revision, next.revision || 0)
      )
        return false;
      setWorkspace(current);
      state.runs = runs;
      Object.assign(state, media, guide);
      if (!episode()) state.episodeId = state.data.episodes[0]?.id || '';
      resetDraft();
      await hooks.onProjectSaved?.(state.project);
      if (!owned(epoch, owner)) return false;
      // Keep an open candidate in place; background media cannot replace its view.
      if (!state.modal && ![...root.querySelectorAll('video')].some((v) => !v.paused)) render();
      schedule();
      return true;
    }
    function accessChanged() {
      if (state.disposed) return;
      if (sameAccess()) {
        const next = canUse();
        if (next !== canEdit) {
          canEdit = next;
          if (videoEditor) syncVideoEditor(root.querySelector('[data-video-edit]'));
        }
        return;
      }
      dispose();
      root.innerHTML = '<p role="status">账号或剪辑权限已变更，请重新选择作品。</p>';
      root.setAttribute('aria-busy', 'false');
    }
    global.addEventListener('beforeunload', beforeUnload);
    if (editSurface) global.addEventListener('sj-access-changed', accessChanged);
    void load();
    return {
      owner: accessOwner,
      get canEdit() {
        return canEdit;
      },
      flush,
      syncProject,
      isSubmitting: () => state.busy,
      hasUnsaved: (forDesktopClose = false) =>
        !state.disposed &&
        (!editSurface || sameAccess()) &&
        (state.dirty || unsavedForm(forDesktopClose) || !!videoEditor?.hasUnsaved()),
      dispose
    };
  }
  global.SJScreenplay = { mount, readDocument };
})(window);
