/* Dedicated plan workspace for drama mix and long-video clip extraction. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJVideoPlan = value;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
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
  const format = (seconds) => {
    const value = Math.max(0, Number(seconds) || 0);
    if (value < 60) return `${value.toFixed(1)} 秒`;
    const minutes = Math.floor(value / 60);
    return `${minutes} 分 ${Math.round(value % 60)} 秒`;
  };
  const timecode = (seconds) => {
    const value = Math.max(0, Number(seconds) || 0);
    const minutes = Math.floor(value / 60);
    const rest = (value % 60).toFixed(1).padStart(4, '0');
    return `${String(minutes).padStart(2, '0')}:${rest}`;
  };
  const local = (key, fallback) => {
    try {
      const value = (window.SJLocalStorage || localStorage).getItem(key);
      return value ? JSON.parse(value) : fallback;
    } catch {
      return fallback;
    }
  };
  const store = (key, value) => {
    try {
      (window.SJLocalStorage || localStorage).setItem(key, JSON.stringify(value));
    } catch {}
  };

  function mount(
    container,
    {
      project: initialProject,
      capability,
      source = '',
      importDraft,
      command,
      assetUrl,
      onProjectSaved,
      onError,
      onBack
    } = {}
  ) {
    if (!container) return null;
    let project = initialProject;
    let mode = capability?.id === 'drama-mix' ? 'drama' : 'live';
    const state = {
      mode,
      assets: [],
      selected: new Set(),
      focusId: '',
      transcripts: new Map(),
      plans: [],
      completed: [],
      checkedPlans: new Set(),
      episodes: [],
      busy: '',
      status: '',
      error: '',
      seek: null,
      style: mode === 'drama' ? 'finecut' : 'general',
      expectedDuration: mode === 'drama' ? 600 : 60,
      groupCount: 1,
      minClip: 2,
      maxClip: mode === 'drama' ? 12 : 15,
      customPrompt: '',
      watermark: false,
      bgmAssetId: '',
      processing: project.id ? local(`reignix.video.processing.${project.id}`, null) : null,
      manualOpen: false,
      manualAssetId: '',
      manualSegments: [],
      manualChecked: new Set(),
      minScore: 0,
      sortByScore: false,
      expanded: new Set()
    };
    if (!state.processing) state.processing = {};
    let processor = null;
    let disposed = false;

    const videos = () => state.assets.filter((asset) => asset.type === 'video');
    const images = () => state.assets.filter((asset) => asset.type === 'image');
    const audios = () => state.assets.filter((asset) => asset.type === 'audio');
    const assetName = (id) => state.assets.find((asset) => asset.id === id)?.name || id.slice(0, 6);
    const selectedAssets = () => videos().filter((asset) => state.selected.has(asset.id));
    const focusAsset = () =>
      videos().find((asset) => asset.id === state.focusId) || selectedAssets()[0] || videos()[0];

    function syncAssets() {
      state.assets = Array.isArray(project.assets) ? project.assets.slice() : [];
      const ids = new Set(videos().map((asset) => asset.id));
      if (!state.selected.size && videos().length) {
        if (state.mode === 'drama') videos().forEach((asset) => state.selected.add(asset.id));
        else state.selected.add(videos()[0].id);
      }
      for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
      if (!focusAsset() && videos().length) state.focusId = videos()[0].id;
    }

    async function reloadProject() {
      const next = await command('project.get', { id: project.id });
      if (next?.id === project.id) {
        project = next;
        onProjectSaved?.(next);
        syncAssets();
      }
      return project;
    }

    function settingsMarkup() {
      const styles =
        state.mode === 'drama'
          ? [
              ['finecut', '剧情精剪', '保留主线，删掉拖沓段落'],
              ['reconstruct', '高光提取', '抓冲突和反转，做成 1-3 分钟高光']
            ]
          : [
              ['general', '通用提示词', '信息密度高、开头有钩子'],
              ['sales', '带货类', '卖点、价格、使用场景'],
              ['vlog', 'Vlog 剧情', '人物情绪和自然叙事'],
              ['reorder', '成片裂变', '同素材换顺序做差异化成片'],
              ['custom', '自定义提示词', '自己写分析方向']
            ];
      return `<section class="plan-card"><header><h3>想剪成什么样？</h3><small>${state.mode === 'drama' ? '按剧集顺序理解剧情' : '按单个视频提炼切片'}</small></header><div class="plan-field-grid">
        <label>每条视频大约多长（秒）<input type="number" data-plan-field="expectedDuration" min="10" max="${state.mode === 'drama' ? 3600 : 1800}" step="10" value="${state.expectedDuration}"></label>
        <label>生成几条视频<input type="number" data-plan-field="groupCount" min="1" max="20" step="1" value="${state.groupCount}"></label>
      </div><details data-plan-section="clip-length" ${state.expanded.has('clip-length') ? 'open' : ''}><summary>镜头长度（可选）</summary><div class="plan-field-grid">
        <label>最短片段（秒）<input type="number" data-plan-field="minClip" min="0.5" max="60" step="0.5" value="${state.minClip}"></label>
        <label>最长片段（秒）<input type="number" data-plan-field="maxClip" min="1" max="180" step="1" value="${state.maxClip}"></label>
      </div></details><p class="muted">不确定怎么选，可以先用默认设置。</p><div class="plan-style-grid">${styles
        .map(
          ([id, title, note]) =>
            `<button type="button" class="plan-style${state.style === id ? ' active' : ''}" data-plan-style="${id}"><strong>${esc(title)}</strong><small>${esc(note)}</small></button>`
        )
        .join('')}</div>${
        state.style === 'custom'
          ? `<label>自定义提示词<textarea data-plan-field="customPrompt" rows="3" placeholder="例如：只挑冲突和反转，开头 3 秒必须有钩子">${esc(state.customPrompt)}</textarea></label>`
          : ''
      }${state.mode === 'drama' ? '<p class="muted">短剧保留原片原声，不合成配音；一组方案对应一条成片。</p>' : '<p class="muted">切片按组导出，每组一条成片；也可手动勾选字幕片段创建。</p>'}</section>`;
    }

    function outputMarkup() {
      const bgmOptions = audios().length
        ? `<option value="">不使用 BGM</option>${audios()
            .map(
              (asset) =>
                `<option value="${esc(asset.id)}" ${asset.id === state.bgmAssetId ? 'selected' : ''}>${esc(asset.name)}</option>`
            )
            .join('')}`
        : '<option value="">作品里还没有音频</option>';
      return `<details class="plan-card" data-plan-section="output" ${state.expanded.has('output') ? 'open' : ''}><summary>画面与背景音乐（可选）</summary><label>背景音乐<select data-plan-field="bgmAssetId">${bgmOptions}</select></label><label class="check"><input type="checkbox" data-plan-field="watermark" ${state.watermark ? 'checked' : ''}> 输出 REIGNIX 水印</label><p class="muted">画面处理与时间线成片共用；渲染后自动登记为作品素材。</p><div data-plan-processing></div></details>`;
    }

    function assetsMarkup() {
      const rows = videos()
        .map((asset) => {
          const transcript = state.transcripts.get(asset.id);
          const checked = state.selected.has(asset.id);
          return `<article class="plan-asset${asset.id === focusAsset()?.id ? ' active' : ''}" data-plan-focus="${esc(asset.id)}"><label class="check"><input type="checkbox" data-plan-asset="${esc(asset.id)}" ${checked ? 'checked' : ''}><span>${esc(asset.name)}</span></label><small data-plan-asset-duration="${esc(asset.id)}">${transcript ? `${transcript.segments.length} 段字幕` : asset.duration ? format(asset.duration) : '待转写'}</small><div class="plan-asset-actions"><button type="button" class="small subtle" data-plan-preview-asset="${esc(asset.id)}">预览素材</button></div></article>`;
        })
        .join('');
      return `<section class="plan-card plan-assets"><header><h3>${state.mode === 'drama' ? '剧集' : '视频'}</h3><span class="badge">${videos().length}</span></header>${rows || '<p class="muted">先点上方「导入视频」。软件会自动分析选中的素材。</p>'}<details data-plan-section="manual" ${state.expanded.has('manual') ? 'open' : ''}><summary>字幕与手动选片（可选）</summary><p class="muted">一键分析会自动识别声音，无需提前转写。想自己挑片段时再使用这里。</p><div class="actions">${state.mode === 'live' ? `<button type="button" data-plan-manual-selected ${state.busy || !focusAsset() ? 'disabled' : ''}>手动选择</button>` : ''}<button type="button" data-plan-transcribe-selected ${state.busy || !selectedAssets().length ? 'disabled' : ''}>只识别选中视频字幕</button></div></details></section>`;
    }

    function previewMarkup() {
      const asset = focusAsset();
      if (!asset)
        return '<section class="plan-preview empty"><p>选择左侧视频后在这里预览。</p></section>';
      const src = assetUrl?.(asset.id, project.id) || '';
      return `<section class="plan-preview"><div class="plan-preview-head"><strong>${esc(asset.name)}</strong><small data-plan-duration>${asset.duration ? format(asset.duration) : '时长读取中'}</small></div><video controls preload="metadata" data-plan-video src="${esc(src)}"></video><div class="plan-preview-hint">点击方案片段可跳到对应时间。</div></section>`;
    }

    function filterMarkup() {
      if (!state.plans.length) return '';
      return `<label>评分<select data-plan-filter><option value="0" ${state.minScore === 0 ? 'selected' : ''}>全部</option><option value="60" ${state.minScore === 60 ? 'selected' : ''}>60 分以上</option><option value="80" ${state.minScore === 80 ? 'selected' : ''}>80 分以上</option><option value="90" ${state.minScore === 90 ? 'selected' : ''}>90 分以上</option></select></label><button type="button" class="small subtle" data-plan-sort>${state.sortByScore ? '按原顺序' : '按评分排序'}</button><button type="button" class="small subtle" data-plan-check-all>全选 / 反选</button>`;
    }

    function plansMarkup() {
      if (!state.plans.length) {
        return `<section class="plan-empty"><div class="symbol">◫</div><h3>${state.mode === 'drama' ? '当前未生成剪辑方案' : '当前未创建切片组'}</h3><p>${state.mode === 'drama' ? '点底部「AI 一键分析」，软件会自动识别声音并生成方案。确认方案后再生成视频。' : '点底部「AI 一键分析」，软件会自动识别声音并挑选片段。确认方案后再生成视频。'}</p></section>`;
      }
      let visible = state.plans.filter((plan) => Number(plan.score) >= state.minScore);
      if (state.sortByScore)
        visible = [...visible].sort((a, b) => Number(b.score) - Number(a.score));
      if (!visible.length)
        return `<section class="plan-empty"><div class="symbol">◌</div><h3>没有达到评分线的方案</h3><p>降低评分筛选，或重新运行 AI 分析。</p></section>`;
      return visible
        .map((plan, index) => {
          const checked = state.checkedPlans.has(plan.id);
          return `<article class="plan-result${checked ? ' checked' : ''}" data-plan-card="${esc(plan.id)}"><header><label class="check"><input type="checkbox" data-plan-check="${esc(plan.id)}" ${checked ? 'checked' : ''}><strong>${esc(plan.name)}</strong></label><span class="plan-score">${Math.round(plan.score)} 分</span><span class="badge">${format(plan.duration)}</span></header><p>${esc(plan.summary || '未填写方案说明')}</p><ol>${plan.clips
            .map(
              (clip, clipIndex) =>
                `<li><button type="button" data-plan-clip="${esc(plan.id)}" data-plan-clip-index="${clipIndex}"><span>${esc(assetName(clip.assetId))}</span><small>${timecode(clip.start)} – ${timecode(clip.end)}</small><em>${esc(clip.reason || '')}</em></button><button type="button" class="small subtle" data-plan-remove="${esc(plan.id)}" data-plan-remove-index="${clipIndex}" title="移除此片段">×</button></li>`
            )
            .join(
              ''
            )}</ol><footer><small>方案 ${index + 1} · ${plan.clips.length} 段</small><button type="button" class="small subtle" data-plan-preview-plan="${esc(plan.id)}">预览首个片段</button></footer></article>`;
        })
        .join('');
    }

    function manualMarkup() {
      if (!state.manualOpen) return '';
      const asset = state.assets.find((entry) => entry.id === state.manualAssetId);
      return `<section class="plan-manual"><header><div><h3>手动切片 · ${esc(asset?.name || '')}</h3><small>勾选字幕后创建切片组；每段保留原文时间范围。</small></div><button type="button" class="small subtle" data-plan-manual-close>关闭</button></header>${
        state.manualSegments.length
          ? `<div class="plan-manual-list">${state.manualSegments
              .map(
                (segment, index) =>
                  `<label class="check"><input type="checkbox" data-plan-segment="${index}" ${state.manualChecked.has(index) ? 'checked' : ''}><span><strong>${timecode(segment.start)} – ${timecode(segment.end)}</strong>${esc(segment.text)}</span></label>`
              )
              .join(
                ''
              )}</div><button type="button" class="primary" data-plan-manual-create ${state.manualChecked.size ? '' : 'disabled'}>用勾选片段创建切片组（${state.manualChecked.size}）</button>`
          : `<p class="muted">还没有字幕。先点「转写」再回来手动切片。</p>`
      }</section>`;
    }

    function render() {
      if (disposed) return;
      const focus = focusAsset();
      container.innerHTML = `<div class="video-plan-page"><header class="video-plan-head"><div><span class="badge">${state.mode === 'drama' ? '短剧混剪' : '视频内容提炼'}</span>${source ? `<span class="badge">${esc(source)}</span>` : ''}<h2>${state.mode === 'drama' ? '按剧集生成剪辑方案' : '从长视频里提炼切片'}</h2><p>${state.mode === 'drama' ? '导入剧集 → 一键分析 → 生成视频。每一步完成后，底部会提示下一步。' : '导入视频 → 一键分析 → 生成视频。完成后可预览，也可送到剪映继续调整。'}</p></div><div class="actions"><button type="button" data-plan-back>返回视频剪辑</button><button type="button" class="${videos().length ? '' : 'primary'}" data-plan-add ${state.busy ? 'disabled' : ''}>导入视频</button><button type="button" data-plan-add="folder" ${state.busy ? 'disabled' : ''}>导入文件夹</button></div></header><div class="video-plan-layout"><aside class="video-plan-left">${assetsMarkup()}</aside><div class="video-plan-center">${previewMarkup()}${manualMarkup()}<section class="plan-results"><header><div><h3>${state.mode === 'drama' ? '方案列表' : '切片列表'}</h3><small>${state.plans.length ? `${state.plans.length} 组 · 已选 ${state.checkedPlans.size} 组` : '等待生成'}</small></div><div class="plan-filter-actions">${filterMarkup()}</div></header>${plansMarkup()}</section>${state.completed.length ? `<section class="plan-results video-completed-results"><h3>已完成视频</h3><ul>${state.completed.map((entry) => `<li><strong>${esc(entry.asset?.name || entry.planName)}</strong>${entry.asset?.id ? `<details class="plan-preview" data-completed-preview><summary>预览成片</summary><video controls preload="none" data-plan-result-video src="${esc(assetUrl?.(entry.asset.id, project.id) || '')}"></video></details>` : ''}${entry.resultId ? window.SJVideoJianying?.linkMarkup(project.id, entry.resultId) || '' : ''}</li>`).join('')}</ul></section>` : ''}</div><aside class="video-plan-right">${settingsMarkup()}${outputMarkup()}</aside></div><footer class="video-plan-footer"><div><strong data-plan-status>${esc(state.status || (!videos().length ? '第 1 步：导入要剪辑的视频' : !selectedAssets().length ? '请在左侧勾选视频' : state.checkedPlans.size ? '第 3 步：确认方案后，点右侧生成视频' : '第 2 步：点右侧 AI 一键分析'))}</strong><small data-plan-error role="alert">${esc(state.error)}</small></div><div class="actions"><button type="button" class="${!state.plans.length && videos().length ? 'primary' : ''}" data-plan-analyze ${state.busy || !selectedAssets().length ? 'disabled' : ''}>${state.busy === 'analyze' ? '正在分析…' : state.plans.length ? '重新分析' : 'AI 一键分析'}</button><button type="button" class="${state.plans.length ? 'primary' : ''}" data-plan-render ${state.busy || !state.checkedPlans.size ? 'disabled' : ''}>${state.busy === 'render' ? '正在生成视频…' : `生成选中视频（${state.checkedPlans.size} 条）`}</button></div></footer></div>`;
      const processingHost = container.querySelector('[data-plan-processing]');
      if (processingHost && window.SJVideoProcessing) {
        processor?.dispose?.();
        processor = window.SJVideoProcessing.mount(processingHost, {
          settings: state.processing,
          images: images(),
          onChange: (next) => {
            state.processing = next;
            if (project.id) store(`reignix.video.processing.${project.id}`, next);
          }
        });
      }
      const video = container.querySelector('[data-plan-video]');
      if (video) {
        const currentId = video.closest('.plan-preview') ? focusAsset()?.id : '';
        video.addEventListener(
          'loadedmetadata',
          () => {
            const seconds = Number(video.duration);
            if (!Number.isFinite(seconds) || seconds <= 0) return;
            const record = state.assets.find((asset) => asset.id === currentId);
            if (record) record.duration = seconds;
            const head = container.querySelector('[data-plan-duration]');
            if (head) head.textContent = format(seconds);
            const row = container.querySelector(`[data-plan-asset-duration="${currentId}"]`);
            if (row && !state.transcripts.has(currentId)) row.textContent = format(seconds);
          },
          { once: true }
        );
      }
      if (video && state.seek !== null) {
        video.addEventListener(
          'loadedmetadata',
          () => {
            if (state.seek !== null) video.currentTime = Math.min(state.seek, video.duration || 0);
            state.seek = null;
          },
          { once: true }
        );
      }
      bind();
    }

    function setStatus(status, error = '') {
      state.status = status;
      state.error = error;
      const statusBox = container.querySelector('[data-plan-status]');
      const errorBox = container.querySelector('[data-plan-error]');
      if (statusBox) statusBox.textContent = status;
      if (errorBox) errorBox.textContent = error;
    }

    async function transcribeAsset(assetId) {
      setStatus(`正在转写 ${assetName(assetId)}…`);
      const result = await command('video.tools.transcribe', {
        projectId: project.id,
        assetId
      });
      state.transcripts.set(assetId, {
        duration: result.duration,
        segments: result.segments || []
      });
      const record = state.assets.find((asset) => asset.id === assetId);
      if (record && !record.duration) record.duration = result.duration;
      setStatus(
        (result.segments || []).length
          ? `${assetName(assetId)} 字幕识别完成：${result.segments.length} 段，请试听核对。`
          : result.warning || '没有识别到可用人声，请换一段有清晰说话声的素材。'
      );
    }

    async function runAnalyze() {
      const assets = selectedAssets();
      if (!assets.length) return setStatus('', '请先勾选要分析的视频。');
      state.busy = 'analyze';
      state.error = '';
      render();
      try {
        for (const asset of assets) {
          if (!state.transcripts.has(asset.id)) await transcribeAsset(asset.id);
        }
        setStatus('正在让模型生成方案…');
        const result = await command('video.tools.analyzeClips', {
          projectId: project.id,
          assetIds: assets.map((asset) => asset.id),
          mode: state.mode,
          style: state.style,
          expectedDuration: state.expectedDuration,
          groupCount: state.groupCount,
          minClip: state.minClip,
          maxClip: state.maxClip,
          customPrompt: state.customPrompt
        });
        state.plans = result.plans || [];
        state.episodes = result.episodes || [];
        state.checkedPlans = new Set(state.plans.map((plan) => plan.id));
        state.busy = '';
        setStatus(
          state.plans.length
            ? `已生成 ${state.plans.length} 组方案。确认后点「生成选中视频」。`
            : '没有找到合适片段。可调整时长或方向，再点「AI 一键分析」。'
        );
        render();
      } catch (error) {
        state.busy = '';
        setStatus('', error?.message || String(error));
        render();
        onError?.(error);
      }
    }

    async function runRender() {
      const plans = state.plans.filter((plan) => state.checkedPlans.has(plan.id));
      if (!plans.length) return setStatus('', '请先勾选要生成视频的方案。');
      state.busy = 'render';
      render();
      try {
        const canvas = state.processing?.canvas?.mode || 'original';
        const size =
          canvas === '16:9'
            ? { width: 1920, height: 1080 }
            : canvas === '1:1'
              ? { width: 1080, height: 1080 }
              : { width: 1080, height: 1920 };
        setStatus(`正在生成 ${plans.length} 条视频…`);
        const result = await command('video.tools.renderPlans', {
          projectId: project.id,
          mode: state.mode,
          plans,
          planIds: plans.map((plan) => plan.id),
          width: size.width,
          height: size.height,
          fps: 30,
          processing: state.processing,
          watermark: state.watermark,
          bgmAssetId: state.bgmAssetId
        });
        state.completed = (result.assets || []).filter((entry) => entry.asset?.type === 'video');
        await reloadProject();
        state.busy = '';
        setStatus(
          `已生成 ${result.count} 条视频。在「已完成视频」预览成片，需要微调时点「剪映成稿」。${result.failed?.length ? `另有 ${result.failed.length} 组失败，可重新选择后再生成。` : ''}`
        );
        render();
      } catch (error) {
        state.busy = '';
        setStatus('', error?.message || String(error));
        render();
        onError?.(error);
      }
    }

    async function openManual(assetId) {
      state.manualAssetId = assetId;
      state.manualOpen = true;
      state.manualChecked = new Set();
      if (!state.transcripts.has(assetId)) {
        try {
          await transcribeAsset(assetId);
        } catch (error) {
          return setStatus('', error?.message || String(error));
        }
      }
      state.manualSegments = state.transcripts.get(assetId)?.segments || [];
      render();
    }

    function bind() {
      container.querySelectorAll('[data-plan-section]').forEach((element) =>
        element.addEventListener('toggle', () => {
          if (!element.isConnected || disposed) return;
          if (element.open) state.expanded.add(element.dataset.planSection);
          else state.expanded.delete(element.dataset.planSection);
        })
      );
      container.querySelectorAll('[data-completed-preview]').forEach((element) =>
        element.addEventListener('toggle', () => {
          if (!element.open) element.querySelector('video')?.pause();
        })
      );
      container.querySelectorAll('[data-plan-back]').forEach((element) =>
        element.addEventListener('click', () => {
          if (state.busy) return setStatus('', '正在处理，请等待完成后再返回。');
          if (typeof onBack === 'function') onBack();
          else document.querySelector('[data-route="video-edit-start"]')?.click();
        })
      );
      container.querySelectorAll('[data-plan-add]').forEach((element) =>
        element.addEventListener('click', async () => {
          try {
            const folder = element.dataset.planAdd === 'folder';
            if (importDraft) return await importDraft(folder);
            const method = folder ? window.studio?.importFolder : window.studio?.importFiles;
            const imported = await method?.(project.id, project.revision);
            if (!imported || imported.cancelled) return;
            if (!imported.ok) throw new Error(imported.error?.message || '导入视频失败。');
            await reloadProject();
            render();
          } catch (error) {
            setStatus('', error?.message || String(error));
          }
        })
      );
      container.querySelectorAll('[data-plan-field]').forEach((element) => {
        const key = element.dataset.planField;
        element.addEventListener('change', () => {
          if (key === 'watermark') state.watermark = element.checked;
          else if (element.type === 'number') state[key] = Number(element.value);
          else state[key] = element.value;
          if (key === 'style') state.style = element.value;
        });
      });
      container.querySelectorAll('[data-plan-style]').forEach((element) =>
        element.addEventListener('click', () => {
          state.style = element.dataset.planStyle;
          render();
        })
      );
      container.querySelectorAll('[data-plan-asset]').forEach((element) =>
        element.addEventListener('change', () => {
          if (element.checked) state.selected.add(element.dataset.planAsset);
          else state.selected.delete(element.dataset.planAsset);
          render();
        })
      );
      container.querySelectorAll('[data-plan-preview-asset]').forEach((element) =>
        element.addEventListener('click', () => {
          state.focusId = element.dataset.planPreviewAsset;
          state.seek = 0;
          render();
        })
      );
      container.querySelectorAll('[data-plan-focus]').forEach((element) =>
        element.addEventListener('click', (event) => {
          if (event.target.closest('input,button,label,summary')) return;
          state.focusId = element.dataset.planFocus;
          state.seek = 0;
          render();
        })
      );
      container.querySelectorAll('[data-plan-transcribe]').forEach((element) =>
        element.addEventListener('click', async () => {
          if (state.busy) return;
          state.busy = 'transcribe';
          render();
          try {
            await transcribeAsset(element.dataset.planTranscribe);
          } catch (error) {
            setStatus('', error?.message || String(error));
          } finally {
            state.busy = '';
            render();
          }
        })
      );
      container.querySelectorAll('[data-plan-transcribe-selected]').forEach((element) =>
        element.addEventListener('click', async () => {
          if (state.busy) return;
          state.busy = 'transcribe';
          render();
          try {
            for (const asset of selectedAssets()) {
              if (!state.transcripts.has(asset.id)) await transcribeAsset(asset.id);
            }
            setStatus('选中视频已全部转写。');
          } catch (error) {
            setStatus('', error?.message || String(error));
          } finally {
            state.busy = '';
            render();
          }
        })
      );
      container
        .querySelectorAll('[data-plan-analyze]')
        .forEach((element) => element.addEventListener('click', runAnalyze));
      container
        .querySelectorAll('[data-plan-render]')
        .forEach((element) => element.addEventListener('click', runRender));
      container.querySelectorAll('[data-plan-check]').forEach((element) =>
        element.addEventListener('change', () => {
          const id = element.dataset.planCheck;
          if (element.checked) state.checkedPlans.add(id);
          else state.checkedPlans.delete(id);
          render();
        })
      );
      container.querySelectorAll('[data-plan-check-all]').forEach((element) =>
        element.addEventListener('click', () => {
          const all = state.plans.every((plan) => state.checkedPlans.has(plan.id));
          state.checkedPlans = new Set(all ? [] : state.plans.map((plan) => plan.id));
          render();
        })
      );
      container.querySelectorAll('[data-plan-filter]').forEach((element) =>
        element.addEventListener('change', () => {
          state.minScore = Number(element.value) || 0;
          render();
        })
      );
      container.querySelectorAll('[data-plan-sort]').forEach((element) =>
        element.addEventListener('click', () => {
          state.sortByScore = !state.sortByScore;
          render();
        })
      );
      container.querySelectorAll('[data-plan-clip]').forEach((element) =>
        element.addEventListener('click', () => {
          const plan = state.plans.find((entry) => entry.id === element.dataset.planClip);
          const clip = plan?.clips[Number(element.dataset.planClipIndex)];
          if (!clip) return;
          state.focusId = clip.assetId;
          state.seek = clip.start;
          render();
          const video = container.querySelector('[data-plan-video]');
          if (video && video.readyState >= 1) video.currentTime = clip.start;
        })
      );
      container.querySelectorAll('[data-plan-preview-plan]').forEach((element) =>
        element.addEventListener('click', () => {
          const plan = state.plans.find((entry) => entry.id === element.dataset.planPreviewPlan);
          const first = plan?.clips?.[0];
          if (!first) return;
          state.focusId = first.assetId;
          state.seek = first.start;
          render();
        })
      );
      container.querySelectorAll('[data-plan-remove]').forEach((element) =>
        element.addEventListener('click', (event) => {
          event.stopPropagation();
          const plan = state.plans.find((entry) => entry.id === element.dataset.planRemove);
          if (!plan) return;
          plan.clips.splice(Number(element.dataset.planRemoveIndex), 1);
          plan.duration = plan.clips.reduce((sum, clip) => sum + (clip.end - clip.start), 0);
          if (!plan.clips.length) {
            state.plans = state.plans.filter((entry) => entry !== plan);
            state.checkedPlans.delete(plan.id);
          }
          render();
        })
      );
      container.querySelector('[data-plan-manual-selected]')?.addEventListener('click', () => {
        const current = focusAsset();
        if (current) void openManual(current.id);
      });
      container
        .querySelectorAll('[data-plan-manual]')
        .forEach((element) =>
          element.addEventListener('click', () => openManual(element.dataset.planManual))
        );
      container.querySelectorAll('[data-plan-manual-close]').forEach((element) =>
        element.addEventListener('click', () => {
          state.manualOpen = false;
          render();
        })
      );
      container.querySelectorAll('[data-plan-segment]').forEach((element) =>
        element.addEventListener('change', () => {
          const index = Number(element.dataset.planSegment);
          if (element.checked) state.manualChecked.add(index);
          else state.manualChecked.delete(index);
          const button = container.querySelector('[data-plan-manual-create]');
          if (button) {
            button.disabled = !state.manualChecked.size;
            button.textContent = `用勾选片段创建切片组（${state.manualChecked.size}）`;
          }
        })
      );
      container.querySelectorAll('[data-plan-manual-create]').forEach((element) =>
        element.addEventListener('click', () => {
          const clips = [...state.manualChecked]
            .sort((a, b) => a - b)
            .map((index) => state.manualSegments[index])
            .filter(Boolean)
            .map((segment) => ({
              assetId: state.manualAssetId,
              start: segment.start,
              end: segment.end,
              duration: segment.end - segment.start,
              reason: segment.text.slice(0, 120)
            }));
          if (!clips.length) return setStatus('', '请先勾选至少一段字幕。');
          const id = `manual-${Date.now()}`;
          state.plans.unshift({
            id,
            name: `手动切片 ${state.plans.length + 1}`,
            summary: `从 ${assetName(state.manualAssetId)} 勾选 ${clips.length} 段`,
            score: 100,
            duration: clips.reduce((sum, clip) => sum + clip.duration, 0),
            clips
          });
          state.checkedPlans.add(id);
          state.manualOpen = false;
          state.manualChecked = new Set();
          render();
        })
      );
    }

    async function start() {
      try {
        if (project.id) {
          const next = await command('project.get', { id: project.id });
          if (disposed) return;
          project = next;
        }
        syncAssets();
        render();
      } catch (error) {
        if (disposed) return;
        container.innerHTML = `<p class="status-error">打开方案工作台失败：${esc(error?.message || error)}</p>`;
      }
    }
    void start();
    return {
      dispose() {
        disposed = true;
        processor?.dispose?.();
        if (disposed) container.innerHTML = '';
      },
      state
    };
  }

  return { mount };
});
