/* Batch effect processing page: ten parameterised cards, both material sources. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJVideoBatch = value;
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
    return `${Math.floor(value / 60)} 分 ${Math.round(value % 60)} 秒`;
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
  const clone = (value) => JSON.parse(JSON.stringify(value));

  function mount(
    container,
    {
      project: initialProject,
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
    const cards = window.SJVideoEffectCards?.CARDS || [];
    let processor = null;
    let disposed = false;
    const state = {
      assets: [],
      selected: new Set(),
      focusId: '',
      enabled: new Set(),
      active: '',
      params: {},
      processing: project.id ? local(`reignix.video.processing.${project.id}`, null) || {} : {},
      fission: 1,
      mode: 'effects',
      interval: 5,
      skipStart: 0,
      skipEnd: 0,
      minimum: 0.5,
      fps: 0,
      watermark: false,
      bgmAssetId: '',
      busy: false,
      status: '',
      error: '',
      resultLinks: new Map(),
      results: [],
      expanded: new Set()
    };
    for (const card of cards) state.params[card.id] = { ...clone(card.defaults) };
    const videos = () => state.assets.filter((asset) => asset.type === 'video');
    const images = () => state.assets.filter((asset) => asset.type === 'image');
    const audios = () => state.assets.filter((asset) => asset.type === 'audio');
    const materials = () => [...images(), ...videos()];
    const focusAsset = () =>
      videos().find((asset) => asset.id === state.focusId) || videos()[0] || null;
    const assetName = (id) => state.assets.find((asset) => asset.id === id)?.name || id.slice(0, 6);

    function sync() {
      state.assets = Array.isArray(project.assets) ? project.assets.slice() : [];
      const ids = new Set(videos().map((asset) => asset.id));
      if (!state.selected.size && videos().length) state.selected.add(videos()[0].id);
      for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
      if (!focusAsset() && videos().length) state.focusId = videos()[0].id;
    }
    async function reload() {
      const next = await command('project.get', { id: project.id });
      if (next?.id === project.id) {
        project = next;
        onProjectSaved?.(next);
        sync();
      }
    }

    function previewFilter() {
      const proc = state.processing || {};
      const parts = [];
      if (proc.hsl?.enabled) {
        parts.push(`hue-rotate(${Number(proc.hsl.hue) || 0}deg)`);
        parts.push(`saturate(${Number(proc.hsl.saturation) || 1})`);
        parts.push(`brightness(${Number(proc.hsl.brightness) || 1})`);
      }
      const adjust = state.params.picture_adjust;
      if (state.enabled.has('picture_adjust') && adjust) {
        parts.push(`brightness(${1 + Number(adjust.brightness || 0)})`);
        parts.push(`contrast(${Number(adjust.contrast) || 1})`);
        parts.push(`saturate(${Number(adjust.saturation) || 1})`);
      }
      return { filter: parts.join(' ') || 'none', mirror: Boolean(proc.mirror) };
    }

    function fieldMarkup(card, field) {
      const value = state.params[card.id]?.[field.key];
      const attribute = `data-effect-input="${esc(card.id)}.${esc(field.key)}"`;
      if (field.type === 'checkbox')
        return `<label class="check"><input type="checkbox" ${attribute} ${value ? 'checked' : ''}><span>${esc(field.label)}</span></label>`;
      if (field.type === 'select')
        return `<label class="plan-field"><span>${esc(field.label)}</span><select ${attribute}>${field.options
          .map(
            ([id, text]) =>
              `<option value="${esc(id)}" ${String(id) === String(value) ? 'selected' : ''}>${esc(text)}</option>`
          )
          .join('')}</select></label>`;
      if (field.type === 'asset') {
        const options = materials()
          .map(
            (asset) =>
              `<option value="${esc(asset.id)}" ${asset.id === value ? 'selected' : ''}>${esc(asset.name)}</option>`
          )
          .join('');
        return `<label class="plan-field"><span>${esc(field.label)}</span><select ${attribute}><option value="">不使用</option>${options}</select></label>`;
      }
      if (field.type === 'range')
        return `<label class="video-process-field"><span>${esc(field.label)}</span><span class="video-process-range"><input type="range" ${attribute} min="${field.min}" max="${field.max}" step="${field.step}" value="${value}"><output data-effect-output="${esc(card.id)}.${esc(field.key)}">${value}${esc(field.unit || '')}</output></span></label>`;
      return `<label class="plan-field"><span>${esc(field.label)}</span><input type="number" ${attribute} min="${field.min}" max="${field.max}" step="${field.step}" value="${value}"><em>${esc(field.unit || '')}</em></label>`;
    }

    function effectPanel() {
      const active = cards.find((card) => card.id === state.active);
      return `<section class="plan-card batch-effects"><header><h3>视频效果</h3><small>${state.enabled.size ? `已启用 ${state.enabled.size} 个效果` : '点一个效果即可启用，可叠加'}</small></header><div class="batch-card-grid">${cards
        .map(
          (card) =>
            `<button type="button" class="batch-effect-card${state.enabled.has(card.id) ? ' active' : ''}${state.active === card.id ? ' focused' : ''}" data-batch-card="${esc(card.id)}"><span class="batch-effect-icon">${esc(card.group.slice(0, 1))}</span><strong>${esc(card.title)}</strong><small>${esc(card.note)}</small><em>${state.enabled.has(card.id) ? '已启用' : '未启用'}</em></button>`
        )
        .join('')}</div>${
        active
          ? `<div class="batch-effect-params"><header><strong>${esc(active.title)}</strong><small>${esc(active.note)}</small><button type="button" class="small subtle" data-batch-toggle="${esc(active.id)}">${state.enabled.has(active.id) ? '停用效果' : '启用效果'}</button></header><div class="batch-field-grid">${active.fields.map((field) => fieldMarkup(active, field)).join('')}</div></div>`
          : '<p class="muted">点选一个效果，即可使用默认参数；需要时再调整细节。</p>'
      }<details data-batch-section="processing" ${state.expanded.has('processing') ? 'open' : ''}><summary>更多画面调整（可选）</summary><div data-batch-processing></div></details></section>`;
    }

    function previewMarkup() {
      const asset = focusAsset();
      if (!asset)
        return '<section class="batch-preview empty"><p>添加视频后在这里预览。</p></section>';
      const visual = previewFilter();
      const proc = state.processing || {};
      const text = proc.textWatermark?.enabled
        ? `<span class="batch-watermark-text" style="color:${esc(proc.textWatermark.color || '#fff')};opacity:${Number(proc.textWatermark.opacity) || 0.45};font-size:${Math.max(14, Number(proc.textWatermark.fontSize) || 22)}px">${esc(proc.textWatermark.text || 'REIGNIX')}</span>`
        : '';
      return `<section class="batch-preview"><div class="batch-preview-head"><strong>${esc(asset.name)}</strong><small data-batch-duration>${asset.duration ? format(asset.duration) : '时长读取中'}</small></div><div class="batch-preview-stage"><video controls preload="metadata" data-batch-video src="${esc(assetUrl?.(asset.id, project.id) || '')}" style="filter:${esc(visual.filter)};transform:${visual.mirror ? 'scaleX(-1)' : 'none'}"></video>${text}</div><p class="muted">预览只示意调色、镜像和水印；裁剪、画布、去水印以成片为准。</p></section>`;
    }

    function splitMarkup() {
      const fields = [
        ['skipStart', '跳过片头（秒）', 0, 60],
        ['skipEnd', '跳过片尾（秒）', 0, 60],
        ['minimum', '最短片段（秒）', 0.1, 30]
      ];
      if (state.mode === 'interval') fields.unshift(['interval', '分割间隔（秒）', 0.1, 600]);
      const options = [
        ['effects', '整段处理'],
        ['scene', '按场景切点'],
        ['interval', '固定间隔']
      ]
        .map(
          ([id, label]) =>
            `<option value="${id}" ${state.mode === id ? 'selected' : ''}>${label}</option>`
        )
        .join('');
      return `<details class="plan-card" data-batch-section="split" ${state.expanded.has('split') || state.mode !== 'effects' ? 'open' : ''}><summary>需要把视频拆成多段？（可选）</summary><p class="muted">默认保留完整视频。选择分割后将分别生成短片，不叠加上方效果。</p><label>处理方式<select data-batch-field="mode">${options}</select></label>${state.mode === 'effects' ? '' : `<div class="plan-field-grid">${fields.map(([name, label, min, max]) => `<label>${label}<input type="number" data-batch-field="${name}" min="${min}" max="${max}" step="0.1" value="${state[name]}"></label>`).join('')}</div>`}</details>`;
    }

    function render() {
      if (disposed) return;
      const selected = videos().filter((asset) => state.selected.has(asset.id));
      const bgmOptions = audios().length
        ? `<option value="">不使用 BGM</option>${audios()
            .map(
              (asset) =>
                `<option value="${esc(asset.id)}" ${asset.id === state.bgmAssetId ? 'selected' : ''}>${esc(asset.name)}</option>`
            )
            .join('')}`
        : '<option value="">作品里还没有音频</option>';
      container.innerHTML = `<div class="video-batch-page"><header class="video-plan-head"><div><span class="badge">视频效果处理</span>${source ? `<span class="badge">${esc(source)}</span>` : ''}<h2>给视频添加效果</h2><p>导入视频 → 点选效果 → 生成视频。完成后可预览，也可送到剪映继续调整。</p></div><div class="actions"><button type="button" data-batch-back>返回视频剪辑</button><button type="button" class="${videos().length ? '' : 'primary'}" data-batch-add ${state.busy ? 'disabled' : ''}>导入视频</button><button type="button" data-batch-add="folder" ${state.busy ? 'disabled' : ''}>导入文件夹</button></div></header><div class="video-batch-layout"><aside class="video-plan-left"><section class="plan-card plan-assets"><header><h3>视频列表</h3><span class="badge">${selected.length}/${videos().length}</span></header><div class="actions"><button type="button" class="small subtle" data-batch-select-all>全选</button><button type="button" class="small subtle" data-batch-clear>清空选择</button></div>${
        videos()
          .map(
            (asset) =>
              `<article class="plan-asset${asset.id === focusAsset()?.id ? ' active' : ''}" data-batch-focus="${esc(asset.id)}"><label class="check"><input type="checkbox" data-batch-asset="${esc(asset.id)}" ${state.selected.has(asset.id) ? 'checked' : ''}><span>${esc(asset.name)}</span></label><small>${asset.duration ? format(asset.duration) : '视频'}</small><div class="plan-asset-actions"><button type="button" class="small subtle" data-batch-preview-asset="${esc(asset.id)}">预览素材</button></div></article>`
          )
          .join('') || '<p class="muted">先点上方「导入视频」。可一次选择多个文件。</p>'
      }</section><details class="plan-card" data-batch-section="output" ${state.expanded.has('output') ? 'open' : ''}><summary>更多输出设置（可选）</summary><label class="plan-field"><span>帧率</span><select data-batch-field="fps"><option value="0" ${state.fps === 0 ? 'selected' : ''}>保持原帧率</option><option value="24" ${state.fps === 24 ? 'selected' : ''}>24 fps</option><option value="30" ${state.fps === 30 ? 'selected' : ''}>30 fps</option><option value="60" ${state.fps === 60 ? 'selected' : ''}>60 fps</option></select></label><label class="plan-field"><span>每个视频生成几版</span><input type="number" data-batch-field="fission" ${state.mode !== 'effects' ? 'disabled' : ''} min="1" max="50" step="1" value="${state.fission}"></label><label class="plan-field"><span>背景音乐</span><select data-batch-field="bgmAssetId">${bgmOptions}</select></label><label class="check"><input type="checkbox" data-batch-field="watermark" ${state.watermark ? 'checked' : ''}><span>输出 REIGNIX 水印</span></label><p class="muted">默认每个视频生成 1 版。选择多版时会随机微调亮度、镜像、倍速或运镜。</p></details></aside><div class="video-batch-center">${previewMarkup()}${splitMarkup()}<section class="plan-card batch-results"><header><h3>处理结果</h3><small>${state.results.length ? `${state.results.length} 条新素材` : '等待处理'}</small></header>${state.results.length ? `<ul>${state.results.map((asset) => `<li><strong>${esc(asset.name)}</strong><small>已保存，可以直接预览或继续在剪映调整。</small>${asset.type === 'video' && asset.id ? `<details class="plan-preview" data-completed-preview><summary>预览成片</summary><video controls preload="none" data-batch-result-video src="${esc(assetUrl?.(asset.id, project.id) || '')}"></video></details>` : ''}${state.resultLinks.has(asset.id) ? `<button type="button" data-batch-save="${esc(state.resultLinks.get(asset.id))}">保存视频到电脑</button><span data-batch-save-status="${esc(state.resultLinks.get(asset.id))}" role="status"></span>` + (window.SJVideoJianying?.linkMarkup(project.id, state.resultLinks.get(asset.id)) || '') : ''}</li>`).join('')}</ul>` : '<p class="muted">处理完成后，成片和封面会自动登记为作品素材。</p>'}</section></div><aside class="video-plan-right">${effectPanel()}</aside></div><footer class="video-plan-footer"><div><strong data-batch-status>${esc(state.status || (!videos().length ? '第 1 步：导入要处理的视频' : !selected.length ? '请在左侧勾选视频' : state.mode !== 'effects' ? '已选择分割方式，点右侧生成视频' : state.enabled.size ? '效果已启用，点右侧生成视频' : '第 2 步：在右侧点选一个视频效果'))}</strong><small data-batch-error role="alert">${esc(state.error)}</small></div><div class="actions"><span class="badge">${state.enabled.size} 个效果</span><button type="button" class="primary" data-batch-run ${state.busy || !selected.length ? 'disabled' : ''}>${state.busy ? '正在处理…' : `生成视频（${selected.length} 个）`}</button></div></footer></div>`;
      const processingHost = container.querySelector('[data-batch-processing]');
      if (processingHost && window.SJVideoProcessing) {
        processor?.dispose?.();
        processor = window.SJVideoProcessing.mount(processingHost, {
          settings: state.processing,
          images: images(),
          onChange: (next) => {
            state.processing = next;
            if (project.id) store(`reignix.video.processing.${project.id}`, next);
            updatePreview();
          }
        });
      }
      const video = container.querySelector('[data-batch-video]');
      if (video) {
        const currentId = focusAsset()?.id;
        video.addEventListener(
          'loadedmetadata',
          () => {
            const seconds = Number(video.duration);
            if (!Number.isFinite(seconds) || seconds <= 0) return;
            const record = state.assets.find((asset) => asset.id === currentId);
            if (record) record.duration = seconds;
            const head = container.querySelector('[data-batch-duration]');
            if (head) head.textContent = format(seconds);
          },
          { once: true }
        );
      }
      bind();
    }

    function updatePreview() {
      const video = container.querySelector('[data-batch-video]');
      if (video) {
        const visual = previewFilter();
        video.style.filter = visual.filter;
        video.style.transform = visual.mirror ? 'scaleX(-1)' : 'none';
      }
    }

    function setStatus(status, error = '') {
      state.status = status;
      state.error = error;
      const statusBox = container.querySelector('[data-batch-status]');
      const errorBox = container.querySelector('[data-batch-error]');
      if (statusBox) statusBox.textContent = status;
      if (errorBox) errorBox.textContent = error;
    }

    function readEffects() {
      return cards
        .filter((card) => state.enabled.has(card.id))
        .map((card) => ({ type: card.id, params: { ...state.params[card.id] } }));
    }

    function canvasSize() {
      const mode = state.processing?.canvas?.mode || 'original';
      if (mode === '9:16') return { width: 1080, height: 1920 };
      if (mode === '16:9') return { width: 1920, height: 1080 };
      if (mode === '1:1') return { width: 1080, height: 1080 };
      return {};
    }

    async function run() {
      const selected = videos().filter((asset) => state.selected.has(asset.id));
      if (!selected.length) return setStatus('', '请先勾选视频。');
      if (
        state.mode === 'effects' &&
        !state.enabled.size &&
        String(window.SJVideoProcessing?.describe(state.processing) || '').includes('未启用')
      )
        return setStatus('', '还没有选择效果。请在右侧点选一个效果，再生成视频。');
      state.busy = true;
      render();
      try {
        setStatus(`正在处理 ${selected.length} 个视频…`);
        const result =
          state.mode !== 'effects'
            ? await command('video.tools.splitScenes', {
                projectId: project.id,
                assetIds: selected.map((asset) => asset.id),
                mode: state.mode,
                interval: state.interval,
                minimum: state.minimum,
                skipStart: state.skipStart,
                skipEnd: state.skipEnd,
                processing: state.processing,
                fps: state.fps
              })
            : await command('video.tools.process', {
                projectId: project.id,
                assetIds: selected.map((asset) => asset.id),
                effects: readEffects(),
                processing: state.processing,
                output: {
                  fission: state.fission,
                  fps: state.fps || 0,
                  ...canvasSize()
                },
                watermark: state.watermark,
                bgmAssetId: state.bgmAssetId
              });
        state.results = result.assets || [];
        state.resultLinks = new Map(
          (result.results || [])
            .filter((entry) => entry.resultId && entry.asset?.type === 'video')
            .map((entry) => [entry.asset.id, entry.resultId])
        );
        await reload();
        state.busy = false;
        setStatus(
          `已生成 ${result.count} 条输出${result.covers?.length ? `，${result.covers.length} 张封面` : ''}。在「处理结果」预览成片，需要微调时点「剪映成稿」。`,
          result.failures?.length
            ? `另有 ${result.failures.length} 段失败。${result.failures[0].error}`
            : ''
        );
        render();
      } catch (error) {
        state.busy = false;
        setStatus('', error?.message || String(error));
        render();
        onError?.(error);
      }
    }

    function bind() {
      container.querySelectorAll('[data-batch-save]').forEach((button) =>
        button.addEventListener('click', async () => {
          if (button.disabled) return;
          button.disabled = true;
          const box = container.querySelector(
            `[data-batch-save-status="${CSS.escape(button.dataset.batchSave)}"]`
          );
          try {
            if (!window.studio?.saveCompletedVideo)
              throw new Error('保存功能未连接，请重启软件后重试。');
            const result = await window.studio.saveCompletedVideo(
              project.id,
              button.dataset.batchSave
            );
            if (!result?.ok) throw new Error(result?.error?.message || '保存失败，请重试。');
            if (disposed) return;
            const path = result.path || result.result?.path;
            box.textContent = result.cancelled ? '已取消保存。' : `已保存：${path || '所选位置'}`;
            if (!result.cancelled && path) {
              const open = document.createElement('button');
              open.type = 'button';
              open.textContent = '打开所在文件夹';
              open.onclick = () => window.studio.revealSavedFile?.(path);
              box.append(open);
            }
          } catch (error) {
            if (!disposed && box) box.textContent = error.message;
          } finally {
            if (!disposed) button.disabled = false;
          }
        })
      );
      container.querySelectorAll('[data-batch-section]').forEach((element) =>
        element.addEventListener('toggle', () => {
          if (!element.isConnected || disposed) return;
          if (element.open) state.expanded.add(element.dataset.batchSection);
          else state.expanded.delete(element.dataset.batchSection);
        })
      );
      container.querySelectorAll('[data-completed-preview]').forEach((element) =>
        element.addEventListener('toggle', () => {
          if (!element.open) element.querySelector('video')?.pause();
        })
      );
      container.querySelectorAll('[data-batch-back]').forEach((element) =>
        element.addEventListener('click', () => {
          if (state.busy) return setStatus('', '正在处理，请等待完成后再返回。');
          if (typeof onBack === 'function') onBack();
          else document.querySelector('[data-route="video-edit-start"]')?.click();
        })
      );
      container.querySelectorAll('[data-batch-add]').forEach((element) =>
        element.addEventListener('click', async () => {
          try {
            const folder = element.dataset.batchAdd === 'folder';
            if (importDraft) return await importDraft(folder);
            const method = folder ? window.studio?.importFolder : window.studio?.importFiles;
            const imported = await method?.(project.id, project.revision);
            if (!imported || imported.cancelled) return;
            if (!imported.ok) throw new Error(imported.error?.message || '导入视频失败。');
            await reload();
            render();
          } catch (error) {
            setStatus('', error?.message || String(error));
          }
        })
      );
      container.querySelectorAll('[data-batch-card]').forEach((element) =>
        element.addEventListener('click', () => {
          const id = element.dataset.batchCard;
          state.active = state.active === id ? '' : id;
          state.enabled.add(id);
          state.status = '';
          state.error = '';
          render();
        })
      );
      container.querySelectorAll('[data-batch-toggle]').forEach((element) =>
        element.addEventListener('click', (event) => {
          event.stopPropagation();
          const id = element.dataset.batchToggle;
          if (state.enabled.has(id)) state.enabled.delete(id);
          else state.enabled.add(id);
          state.active = id;
          render();
        })
      );
      container.querySelectorAll('[data-batch-asset]').forEach((element) =>
        element.addEventListener('change', () => {
          if (element.checked) state.selected.add(element.dataset.batchAsset);
          else state.selected.delete(element.dataset.batchAsset);
          render();
        })
      );
      container.querySelectorAll('[data-batch-preview-asset]').forEach((element) =>
        element.addEventListener('click', () => {
          state.focusId = element.dataset.batchPreviewAsset;
          render();
        })
      );
      container.querySelectorAll('[data-batch-focus]').forEach((element) =>
        element.addEventListener('click', (event) => {
          if (event.target.closest('input,button,label,summary')) return;
          state.focusId = element.dataset.batchFocus;
          render();
        })
      );
      container.querySelectorAll('[data-batch-select-all]').forEach((element) =>
        element.addEventListener('click', () => {
          state.selected = new Set(videos().map((asset) => asset.id));
          render();
        })
      );
      container.querySelectorAll('[data-batch-clear]').forEach((element) =>
        element.addEventListener('click', () => {
          state.selected = new Set();
          render();
        })
      );
      container.querySelectorAll('[data-batch-field]').forEach((element) =>
        element.addEventListener('change', () => {
          const key = element.dataset.batchField;
          if (key === 'mode') {
            state.mode = element.value;
            render();
            return;
          }
          if (key === 'watermark') state.watermark = element.checked;
          else if (element.type === 'number') state[key] = Number(element.value);
          else if (key === 'fps') state.fps = Number(element.value);
          else state[key] = element.value;
        })
      );
      container.querySelectorAll('[data-effect-input]').forEach((element) =>
        element.addEventListener('input', () => {
          const [cardId, key] = element.dataset.effectInput.split('.');
          if (!state.params[cardId]) return;
          if (element.type === 'checkbox') state.params[cardId][key] = element.checked;
          else if (element.type === 'number' || element.type === 'range')
            state.params[cardId][key] = Number(element.value);
          else if (element.tagName === 'SELECT' && key === 'rotate')
            state.params[cardId][key] = Number(element.value);
          else state.params[cardId][key] = element.value;
          const output = container.querySelector(
            `[data-effect-output="${CSS.escape(cardId)}.${CSS.escape(key)}"]`
          );
          if (output) {
            const unit = output.textContent.replace(/^[-0-9.]+/, '');
            output.textContent = `${element.value}${unit}`;
          }
          updatePreview();
        })
      );
      container
        .querySelectorAll('[data-batch-run]')
        .forEach((element) => element.addEventListener('click', run));
    }

    async function start() {
      try {
        if (project.id) {
          const next = await command('project.get', { id: project.id });
          if (disposed) return;
          if (next?.id === project.id) project = next;
        }
        sync();
        render();
      } catch (error) {
        if (disposed) return;
        container.innerHTML = `<p class="status-error">打开批量处理失败：${esc(error?.message || error)}</p>`;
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
