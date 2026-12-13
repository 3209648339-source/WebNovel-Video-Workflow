/* Poster designer: 21 ECutAuto presets, background image/video, spacing, save-back. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJPosterDesigner = value;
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
  const RATIOS = {
    '9:16': { width: 1080, height: 1920, label: '竖屏 1080×1920' },
    '16:9': { width: 1920, height: 1080, label: '横屏 1920×1080' },
    '1:1': { width: 1080, height: 1080, label: '方形 1080×1080' }
  };

  function open(capability, options = {}) {
    const presets = Array.isArray(window.SJPosterPresets) ? window.SJPosterPresets : [];
    if (!presets.length) {
      options.notice?.('大字报模板没有加载，请重启软件后重试。');
      return;
    }
    const projects = Array.isArray(options.projects) ? options.projects : [];
    const current = options.currentProject || null;
    const assetUrl = options.assetUrl || window.assetUrl;
    let project = current;
    let assets = [];
    let selected = 0;
    let backgroundMode = 'gradient';
    let backgroundAssetId = '';
    let backgroundVideoTime = 0;
    let videoElement = null;
    const cards = presets
      .map(
        (preset, index) =>
          `<button type="button" class="poster-template-card${index === 0 ? ' active' : ''}" data-poster-template="${index}"><span>${esc(preset.name)}</span><span class="poster-dots">${preset.lineRules
            .slice(0, 4)
            .map((rule) => `<i style="background:${esc(rule.color)}"></i>`)
            .join('')}</span></button>`
      )
      .join('');
    const projectOptions = projects.length
      ? `<option value="">不保存到作品</option>${projects
          .map(
            (entry) =>
              `<option value="${esc(entry.id)}" ${entry.id === current?.id ? 'selected' : ''}>${esc(entry.name)}</option>`
          )
          .join('')}`
      : '<option value="">还没有作品</option>';
    const body = `<div class="poster-designer poster-designer-wide"><div class="poster-template-list">${cards}</div><div class="poster-canvas-wrap"><canvas data-poster-canvas width="1080" height="1920"></canvas><div class="poster-canvas-meta"><span data-poster-size-label>1080 × 1920</span><span data-poster-draw-note>模板预览</span></div></div><div class="poster-controls"><label>文案（每行一段，最多 4 行）<textarea data-poster-text rows="7">主标题
副标题
描述文字
行动号召</textarea></label><div class="grid two"><label>整体字号<input type="range" data-poster-size min="40" max="160" value="72"></label><label>字间距<input type="range" data-poster-letter min="-6" max="24" step="1" value="0"></label><label>行间距<input type="range" data-poster-line min="0.9" max="2.2" step="0.05" value="1.15"></label><label>对齐方式<select data-poster-align><option value="center">居中</option><option value="left">左对齐</option><option value="right">右对齐</option></select></label></div><div class="poster-block"><header><strong>背景</strong><small>渐变 / 作品图片 / 视频帧</small></header><label>来源<select data-poster-background><option value="gradient">深色渐变</option><option value="image">作品图片</option><option value="video">作品视频帧</option></select></label><label>素材<select data-poster-asset><option value="">选择素材</option></select></label><div class="grid two"><label>视频取帧时间（秒）<input type="number" data-poster-video-time min="0" max="21600" step="0.1" value="0"></label><label>画面压暗<input type="range" data-poster-dim min="0" max="0.8" step="0.05" value="0.25"></label></div><button type="button" class="small subtle" data-poster-import>导入外部图片 / 视频</button></div><div class="poster-block"><header><strong>尺寸与画布</strong></header><label>画布比例<select data-poster-ratio><option value="9:16">竖屏 1080×1920</option><option value="16:9">横屏 1920×1080</option><option value="1:1">方形 1080×1080</option></select></label><label>保存到作品<select data-poster-project>${projectOptions}</select></label></div><div class="actions poster-export-actions"><button type="button" data-poster-save-local>导出 PNG</button><button type="button" class="primary" data-poster-save-project>导出并存入作品素材</button></div><p class="muted">21 套大字报预设；可调字号、字间距、行间距和背景，保存到作品需要先选择作品。</p><p data-poster-status role="status"></p></div></div>`;
    window.modal?.(capability.title, body, async () => {}, '关闭');
    const dialog = document.querySelector('#modal');
    dialog?.classList.add('poster-wide');
    dialog?.addEventListener('close', () => dialog.classList.remove('poster-wide'), { once: true });
    const canvas = dialog?.querySelector('[data-poster-canvas]');
    if (!canvas) return;
    const context = canvas.getContext('2d');
    const textArea = dialog.querySelector('[data-poster-text]');
    const sizeInput = dialog.querySelector('[data-poster-size]');
    const letterInput = dialog.querySelector('[data-poster-letter]');
    const lineInput = dialog.querySelector('[data-poster-line]');
    const alignSelect = dialog.querySelector('[data-poster-align]');
    const backgroundSelect = dialog.querySelector('[data-poster-background]');
    const assetSelect = dialog.querySelector('[data-poster-asset]');
    const videoTime = dialog.querySelector('[data-poster-video-time]');
    const dimInput = dialog.querySelector('[data-poster-dim]');
    const ratioSelect = dialog.querySelector('[data-poster-ratio]');
    const projectSelect = dialog.querySelector('[data-poster-project]');
    const status = dialog.querySelector('[data-poster-status]');
    const sizeLabel = dialog.querySelector('[data-poster-size-label]');
    const drawNote = dialog.querySelector('[data-poster-draw-note]');
    const imageCache = new Map();
    videoElement = document.createElement('video');
    videoElement.muted = true;
    videoElement.playsInline = true;
    videoElement.preload = 'auto';
    videoElement.style.display = 'none';
    dialog.appendChild(videoElement);

    const setStatus = (text) => {
      if (status) status.textContent = text;
    };
    const activeBackground = () => {
      if (backgroundMode === 'gradient') return null;
      return assets.find((asset) => asset.id === backgroundAssetId) || null;
    };
    const ensureImage = (asset) =>
      new Promise((resolve) => {
        if (!asset) return resolve(null);
        const cached = imageCache.get(asset.id);
        if (cached) return resolve(cached);
        const image = new Image();
        image.onload = () => {
          imageCache.set(asset.id, image);
          resolve(image);
        };
        image.onerror = () => resolve(null);
        image.src = assetUrl?.(asset.id, project?.id);
      });
    const loadVideo = (asset, time) =>
      new Promise((resolve) => {
        if (!asset) return resolve(null);
        const source = assetUrl?.(asset.id, project?.id);
        if (!source) return resolve(null);
        let settled = false;
        const done = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const timer = setTimeout(() => done(null), 8000);
        videoElement.onloadedmetadata = () => {
          videoElement.currentTime = Math.min(
            Math.max(0, time),
            Math.max(0, videoElement.duration - 0.05)
          );
        };
        videoElement.onseeked = () => {
          clearTimeout(timer);
          done(videoElement);
        };
        videoElement.onerror = () => {
          clearTimeout(timer);
          done(null);
        };
        if (videoElement.src !== source) videoElement.src = source;
        else if (videoElement.readyState >= 2) done(videoElement);
        else videoElement.load();
      });
    const drawCover = (source, width, height) => {
      const sw = source.videoWidth || source.naturalWidth || source.width;
      const sh = source.videoHeight || source.naturalHeight || source.height;
      if (!sw || !sh) return false;
      const scale = Math.max(width / sw, height / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      context.drawImage(source, (width - dw) / 2, (height - dh) / 2, dw, dh);
      return true;
    };
    const drawBackground = async (width, height) => {
      const dim = Number(dimInput.value) || 0;
      if (backgroundMode === 'gradient') {
        const gradient = context.createLinearGradient(0, 0, 0, height);
        gradient.addColorStop(0, '#111a24');
        gradient.addColorStop(0.55, '#1c2733');
        gradient.addColorStop(1, '#0d141c');
        context.fillStyle = gradient;
        context.fillRect(0, 0, width, height);
        const glow = context.createRadialGradient(
          width * 0.5,
          height * 0.35,
          0,
          width * 0.5,
          height * 0.35,
          width * 0.8
        );
        glow.addColorStop(0, 'rgba(255,255,255,0.08)');
        glow.addColorStop(1, 'rgba(255,255,255,0)');
        context.fillStyle = glow;
        context.fillRect(0, 0, width, height);
        return;
      }
      const asset = activeBackground();
      if (!asset) {
        context.fillStyle = '#141c25';
        context.fillRect(0, 0, width, height);
        return;
      }
      setStatus(backgroundMode === 'video' ? '正在读取视频帧…' : '正在读取图片…');
      const source =
        backgroundMode === 'video'
          ? await loadVideo(asset, Number(videoTime.value) || 0)
          : await ensureImage(asset);
      context.fillStyle = '#0d141c';
      context.fillRect(0, 0, width, height);
      if (source) drawCover(source, width, height);
      else {
        context.fillStyle = '#1a2530';
        context.fillRect(0, 0, width, height);
        context.fillStyle = '#9fb3c8';
        context.font = '32px "Microsoft YaHei", sans-serif';
        context.textAlign = 'center';
        context.fillText('素材画面读取失败，可换一张图片', width / 2, height / 2);
      }
      if (dim > 0) {
        context.fillStyle = `rgba(0,0,0,${dim})`;
        context.fillRect(0, 0, width, height);
      }
      setStatus('');
    };
    const draw = async () => {
      const ratio = RATIOS[ratioSelect.value] || RATIOS['9:16'];
      if (canvas.width !== ratio.width || canvas.height !== ratio.height) {
        canvas.width = ratio.width;
        canvas.height = ratio.height;
      }
      if (sizeLabel) sizeLabel.textContent = `${canvas.width} × ${canvas.height}`;
      const preset = presets[selected];
      const width = canvas.width;
      const height = canvas.height;
      await drawBackground(width, height);
      context.textBaseline = 'middle';
      const align = alignSelect.value || 'center';
      context.textAlign = align;
      const base = Number(sizeInput.value) || 72;
      const letterSpacing = Number(letterInput.value) || 0;
      const lineHeight = Number(lineInput.value) || 1.15;
      const lines = String(textArea.value || '')
        .split(/\r?\n/)
        .slice(0, 4)
        .map((line, index) => ({
          text: line || ' ',
          rule: preset.lineRules[index] || preset.lineRules[0]
        }));
      const items = lines.map((item) => {
        let fontSize = Math.round(base * (item.rule.fontSizeScale || 1));
        context.letterSpacing = `${letterSpacing}px`;
        context.font = `${item.rule.fontWeight || 700} ${fontSize}px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
        while (fontSize > 20 && context.measureText(item.text).width > width * 0.9) {
          fontSize -= 4;
          context.font = `${item.rule.fontWeight || 700} ${fontSize}px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
        }
        return {
          ...item,
          fontSize,
          width: Math.min(context.measureText(item.text).width, width * 0.9)
        };
      });
      const gap = base * 0.4 * (lineHeight / 1.15);
      const total =
        items.reduce((sum, item) => sum + item.fontSize * lineHeight, 0) +
        gap * Math.max(0, items.length - 1);
      const centerX = width * ((preset.posX || 50) / 100);
      let y = height * ((preset.posY || 45) / 100) - total / 2;
      for (const item of items) {
        y += (item.fontSize * lineHeight) / 2;
        const rule = item.rule;
        const x = align === 'left' ? width * 0.08 : align === 'right' ? width * 0.92 : centerX;
        context.textAlign = align;
        context.letterSpacing = `${letterSpacing}px`;
        context.font = `${rule.fontWeight || 700} ${item.fontSize}px "Microsoft YaHei", "Noto Sans SC", sans-serif`;
        if (rule.bgColor) {
          const paddingH = (rule.bgPaddingH || 12) * 2;
          const paddingV = (rule.bgPaddingV || 4) * 2;
          const boxWidth = Math.min(item.width + paddingH, width * 0.94);
          const boxX =
            align === 'left'
              ? x - paddingH / 2
              : align === 'right'
                ? x - boxWidth + paddingH / 2
                : x - boxWidth / 2;
          context.save();
          context.shadowBlur = 0;
          context.fillStyle = rule.bgColor;
          context.fillRect(
            boxX,
            y - (item.fontSize * lineHeight) / 2 - paddingV / 2,
            boxWidth,
            item.fontSize * lineHeight + paddingV
          );
          context.restore();
        }
        context.save();
        context.shadowBlur = rule.shadowBlur || 0;
        context.shadowColor = rule.shadowColor || 'transparent';
        context.shadowOffsetX = rule.shadowOffsetX || 0;
        context.shadowOffsetY = rule.shadowOffsetY || 0;
        if (rule.outlineWidth > 0) {
          context.lineWidth = Math.max(1, rule.outlineWidth * 3);
          context.strokeStyle = rule.outlineColor || '#000000';
          context.strokeText(item.text, x, y);
        }
        context.fillStyle = rule.color || '#FFFFFF';
        context.fillText(item.text, x, y);
        context.restore();
        if (rule.underlineColor && rule.underlineHeight > 0) {
          const underlineWidth = Math.min(item.width, width * 0.9);
          const underlineX =
            align === 'left' ? x : align === 'right' ? x - underlineWidth : x - underlineWidth / 2;
          context.fillStyle = rule.underlineColor;
          context.fillRect(
            underlineX,
            y + item.fontSize * 0.62,
            underlineWidth,
            Math.max(1, rule.underlineHeight * 2)
          );
        }
        y += (item.fontSize * lineHeight) / 2 + gap;
      }
      context.letterSpacing = '0px';
      if (drawNote)
        drawNote.textContent = `${preset.name} · ${backgroundMode === 'gradient' ? '渐变背景' : '素材背景'}`;
    };

    const refreshAssets = () => {
      const kind = backgroundMode === 'video' ? 'video' : 'image';
      const rows = assets.filter((asset) => asset.type === kind);
      assetSelect.innerHTML = `<option value="">选择${kind === 'video' ? '视频' : '图片'}</option>${rows
        .map(
          (asset) =>
            `<option value="${esc(asset.id)}" ${asset.id === backgroundAssetId ? 'selected' : ''}>${esc(asset.name)}</option>`
        )
        .join('')}`;
      assetSelect.disabled = backgroundMode === 'gradient' || !rows.length;
      videoTime.disabled = backgroundMode !== 'video';
      if (backgroundAssetId && !rows.some((asset) => asset.id === backgroundAssetId)) {
        backgroundAssetId = '';
        assetSelect.value = '';
      }
    };

    const loadProject = async (id) => {
      if (!id) {
        assets = [];
        project = null;
        refreshAssets();
        void draw();
        return;
      }
      try {
        project = await options.command('project.get', { id });
        assets = Array.isArray(project.assets) ? project.assets : [];
        refreshAssets();
        void draw();
      } catch (error) {
        setStatus(error?.message || '读取作品素材失败。');
      }
    };

    dialog.querySelectorAll('[data-poster-template]').forEach((button) => {
      button.addEventListener('click', () => {
        selected = Number(button.dataset.posterTemplate) || 0;
        dialog
          .querySelectorAll('[data-poster-template]')
          .forEach((card) => card.classList.toggle('active', card === button));
        void draw();
      });
    });
    textArea.addEventListener('input', () => void draw());
    sizeInput.addEventListener('input', () => void draw());
    letterInput.addEventListener('input', () => void draw());
    lineInput.addEventListener('input', () => void draw());
    alignSelect.addEventListener('change', () => void draw());
    backgroundSelect.addEventListener('change', () => {
      backgroundMode = backgroundSelect.value;
      refreshAssets();
      void draw();
    });
    assetSelect.addEventListener('change', () => {
      backgroundAssetId = assetSelect.value;
      void draw();
    });
    videoTime.addEventListener('change', () => void draw());
    dimInput.addEventListener('input', () => void draw());
    ratioSelect.addEventListener('change', () => void draw());
    projectSelect.addEventListener('change', () => {
      void loadProject(projectSelect.value);
    });
    dialog.querySelector('[data-poster-import]')?.addEventListener('click', async () => {
      try {
        if (!projectSelect.value && !options.importExternal)
          throw new Error('请选择作品后导入素材。');
        const imported = projectSelect.value
          ? await window.studio?.importFiles?.(projectSelect.value, project?.revision)
          : await options.importExternal?.();
        if (!imported || imported.cancelled) return;
        if (!imported.ok) throw new Error(imported.error?.message || '导入素材失败。');
        if (!projectSelect.value && imported.result?.id) {
          const option = document.createElement('option');
          option.value = imported.result.id;
          option.textContent = imported.result.name;
          projectSelect.append(option);
          projectSelect.value = option.value;
        }
        await loadProject(projectSelect.value);
        setStatus(imported.error?.message || '外部素材已导入，可在「素材」里选择。');
      } catch (error) {
        setStatus(error?.message || '导入失败。');
      }
    });
    const save = async (toProject) => {
      try {
        if (toProject && !projectSelect.value) throw new Error('请先选择要保存到的作品。');
        const dataUrl = canvas.toDataURL('image/png');
        if (!toProject) {
          const result = await window.studio?.savePng?.(dataUrl, 'REIGNIX-大字报.png');
          if (result?.cancelled) return setStatus('已取消导出。');
          if (!result?.ok) throw new Error(result?.error?.message || '导出 PNG 失败。');
          return setStatus(`已导出：${result.path}`);
        }
        if (!window.studio?.savePoster)
          throw new Error('当前版本没有连接素材保存接口，请重启软件后再试。');
        const result = await window.studio.savePoster(
          dataUrl,
          projectSelect.value,
          `大字报-${selected + 1}`,
          project?.revision
        );
        if (!result?.ok) throw new Error(result?.error?.message || '保存到作品失败。');
        await loadProject(projectSelect.value);
        setStatus(
          `已存入作品素材：${result.result?.asset?.name || result.result?.name || '大字报'}`
        );
      } catch (error) {
        setStatus(error?.message || '导出失败。');
      }
    };
    dialog.querySelector('[data-poster-save-local]')?.addEventListener('click', () => save(false));
    dialog.querySelector('[data-poster-save-project]')?.addEventListener('click', () => save(true));
    if (current?.id) void loadProject(current.id);
    else {
      refreshAssets();
      void draw();
    }
  }

  return { open };
});
