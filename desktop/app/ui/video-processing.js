/* ECutAuto-aligned processing panel: crop, HSL, canvas, fill, watermark, delogo. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJVideoProcessing = value;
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
  const DEFAULTS = {
    crop: { enabled: false, x: 0, y: 0, width: 1, height: 1 },
    hsl: { enabled: false, hue: 0, saturation: 1, brightness: 1 },
    mirror: false,
    canvas: { mode: 'original' },
    fill: { mode: 'blur' },
    zoom: { enabled: false, mode: 'pushIn', minZoom: 1.02, maxZoom: 1.08, duration: 8 },
    removeWatermark: { enabled: false, regions: [] },
    imageWatermark: {
      enabled: false,
      assetId: '',
      x: 0.72,
      y: 0.82,
      width: 0.2,
      opacity: 0.5,
      trajectory: 'none'
    },
    textWatermark: {
      enabled: false,
      text: 'REIGNIX',
      fontSize: 0,
      color: '#FFFFFF',
      opacity: 0.45,
      position: 'bottom-right',
      trajectory: 'none'
    },
    subtitles: {
      enabled: false,
      srt: '',
      fontSize: 0,
      color: '#FFFFFF',
      outlineColor: '#000000',
      outlineWidth: 2,
      position: 'bottom'
    },
    volume: 1,
    fade: { enabled: false, in: 0.4, out: 0.4 }
  };
  const defaults = () => JSON.parse(JSON.stringify(DEFAULTS));
  const TRAJECTORY_OPTIONS = [
    ['none', '静止'],
    ['horizontal', '水平'],
    ['vertical', '垂直'],
    ['diagonal', '对角'],
    ['random', '随机']
  ];
  const toggle = (path, label, checked, hint = '') =>
    `<label class="video-process-toggle"><input type="checkbox" data-process="${path}" ${checked ? 'checked' : ''}><span>${esc(label)}</span>${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
  const range = (path, label, min, max, step, value, unit = '') =>
    `<label class="video-process-field"><span>${esc(label)}</span><span class="video-process-range"><input type="range" data-process="${path}" min="${min}" max="${max}" step="${step}" value="${value}"><output data-process-output="${path}">${value}${unit}</output></span></label>`;
  const number = (path, label, min, max, step, value, unit = '') =>
    `<label class="video-process-field"><span>${esc(label)}</span><span class="video-process-number"><input type="number" data-process="${path}" min="${min}" max="${max}" step="${step}" value="${value}"><em>${esc(unit)}</em></span></label>`;
  const select = (path, label, options, value) =>
    `<label class="video-process-field"><span>${esc(label)}</span><select data-process="${path}">${options
      .map(
        ([id, text]) =>
          `<option value="${esc(id)}" ${String(id) === String(value) ? 'selected' : ''}>${esc(text)}</option>`
      )
      .join('')}</select></label>`;
  const group = (title, note, body, open = false) =>
    `<details class="video-process-group" ${open ? 'open' : ''}><summary><strong>${esc(title)}</strong><small>${esc(note)}</small></summary><div class="video-process-body">${body}</div></details>`;

  function render(settings = {}, options = {}) {
    const s = { ...defaults(), ...(settings || {}) };
    s.crop = { ...defaults().crop, ...(settings?.crop || {}) };
    s.hsl = { ...defaults().hsl, ...(settings?.hsl || {}) };
    s.canvas = { ...defaults().canvas, ...(settings?.canvas || {}) };
    s.fill = { ...defaults().fill, ...(settings?.fill || {}) };
    s.zoom = { ...defaults().zoom, ...(settings?.zoom || {}) };
    s.removeWatermark = { ...defaults().removeWatermark, ...(settings?.removeWatermark || {}) };
    s.imageWatermark = { ...defaults().imageWatermark, ...(settings?.imageWatermark || {}) };
    s.textWatermark = { ...defaults().textWatermark, ...(settings?.textWatermark || {}) };
    s.subtitles = { ...defaults().subtitles, ...(settings?.subtitles || {}) };
    s.fade = { ...defaults().fade, ...(settings?.fade || {}) };
    const images = Array.isArray(options.images) ? options.images : [];
    const regions = s.removeWatermark.regions?.length
      ? s.removeWatermark.regions
      : [{ x: 0.7, y: 0.05, width: 0.25, height: 0.15 }];
    const regionRows = [0, 1]
      .map((index) => {
        const region = regions[index];
        if (!region && index > 0) return '';
        const value = region || { x: 0.7, y: 0.05, width: 0.25, height: 0.15 };
        return `<div class="video-process-region"><strong>区域 ${index + 1}</strong><div class="video-process-grid four">${range(`removeWatermark.regions.${index}.x`, '横坐标', 0, 0.95, 0.01, value.x)}${range(`removeWatermark.regions.${index}.y`, '纵坐标', 0, 0.95, 0.01, value.y)}${range(`removeWatermark.regions.${index}.width`, '宽度', 0.01, 1, 0.01, value.width)}${range(`removeWatermark.regions.${index}.height`, '高度', 0.01, 1, 0.01, value.height)}</div></div>`;
      })
      .join('');
    const imageOptions = images.length
      ? `<option value="">选择水印图片</option>${images
          .map(
            (asset) =>
              `<option value="${esc(asset.id)}" ${asset.id === s.imageWatermark.assetId ? 'selected' : ''}>${esc(asset.name)}</option>`
          )
          .join('')}`
      : '<option value="">先在作品里导入图片</option>';
    return `<div class="video-process" data-video-process><header class="video-process-head"><div><strong>画面处理</strong><small>所有选项同时作用于批量处理和时间线成片；预览只示意调色。</small></div><div class="actions"><button type="button" class="small subtle" data-process-reset>恢复默认</button><button type="button" class="small subtle" data-process-collapse>收起全部</button></div></header><div class="video-process-summary" data-process-summary></div><div class="video-process-groups">
      ${group(
        '裁剪与画布',
        '裁切画面、切换竖屏/横屏、给非满屏素材补背景',
        `<div class="video-process-grid two">${number('crop.x', '左边距', 0, 0.95, 0.01, s.crop.x)}${number('crop.y', '上边距', 0, 0.95, 0.01, s.crop.y)}${number('crop.width', '裁剪宽度', 0.05, 1, 0.01, s.crop.width)}${number('crop.height', '裁剪高度', 0.05, 1, 0.01, s.crop.height)}</div>${toggle('crop.enabled', '启用裁剪', s.crop.enabled)}<div class="video-process-grid two">${select(
          'canvas.mode',
          '画布',
          [
            ['original', '保持原画幅'],
            ['9:16', '竖屏 1080×1920'],
            ['16:9', '横屏 1920×1080'],
            ['1:1', '方形 1080×1080']
          ],
          s.canvas.mode
        )}${select(
          'fill.mode',
          '填充方式',
          [
            ['blur', '模糊背景'],
            ['black', '黑边']
          ],
          s.fill.mode
        )}</div>`,
        true
      )}
      ${group(
        '调色与镜像',
        'HSL 调色单独开关，镜像立即生效',
        `${toggle('hsl.enabled', '启用 HSL 调色', s.hsl.enabled)}<div class="video-process-grid three">${range('hsl.hue', '色相', -180, 180, 1, s.hsl.hue, '°')}${range('hsl.saturation', '饱和度', 0, 3, 0.05, s.hsl.saturation)}${range('hsl.brightness', '亮度', 0.3, 2, 0.01, s.hsl.brightness)}</div>${toggle('mirror', '水平镜像', s.mirror)}`
      )}
      ${group(
        '运镜',
        '按设定时长推拉，到时保持终点；往返推拉每次输出相同',
        `${toggle('zoom.enabled', '启用动态缩放', s.zoom.enabled)}<div class="video-process-grid three">${select(
          'zoom.mode',
          '运镜方式',
          [
            ['pushIn', '缓慢推近'],
            ['pullOut', '缓慢拉远'],
            ['random', '往返推拉']
          ],
          s.zoom.mode
        )}${range('zoom.minZoom', '最小缩放', 1, 1.5, 0.01, s.zoom.minZoom)}${range('zoom.maxZoom', '最大缩放', 1, 1.5, 0.01, s.zoom.maxZoom)}${number('zoom.duration', '运镜时长', 1, 60, 1, s.zoom.duration, '秒')}</div>`
      )}
      ${group(
        '水印',
        '图片水印和 REIGNIX 文字水印可同时开；轨迹会在成片里运动',
        `${toggle('imageWatermark.enabled', '图片 / 视频水印', s.imageWatermark.enabled)}<label class="video-process-field"><span>水印素材</span><select data-process="imageWatermark.assetId">${imageOptions}</select></label><div class="video-process-grid three">${range('imageWatermark.x', '横坐标', 0, 0.98, 0.01, s.imageWatermark.x)}${range('imageWatermark.y', '纵坐标', 0, 0.98, 0.01, s.imageWatermark.y)}${range('imageWatermark.width', '宽度', 0.02, 0.9, 0.01, s.imageWatermark.width)}${range('imageWatermark.opacity', '透明度', 0.05, 1, 0.05, s.imageWatermark.opacity)}${select('imageWatermark.trajectory', '轨迹', TRAJECTORY_OPTIONS, s.imageWatermark.trajectory)}</div><hr>${toggle('textWatermark.enabled', 'REIGNIX 文字水印', s.textWatermark.enabled)}<div class="video-process-grid three">${number('textWatermark.fontSize', '字号（0 自动）', 0, 240, 1, s.textWatermark.fontSize, 'px')}${number('textWatermark.opacity', '透明度', 0.05, 1, 0.05, s.textWatermark.opacity)}${select(
          'textWatermark.position',
          '位置',
          [
            ['bottom-right', '右下'],
            ['bottom-left', '左下'],
            ['top-right', '右上'],
            ['top-left', '左上'],
            ['center', '居中']
          ],
          s.textWatermark.position
        )}</div><label class="video-process-field"><span>水印文字</span><input data-process="textWatermark.text" maxlength="40" value="${esc(s.textWatermark.text)}"></label><div class="video-process-grid two">${select('textWatermark.trajectory', '轨迹', TRAJECTORY_OPTIONS, s.textWatermark.trajectory)}<label class="video-process-field"><span>颜色</span><input type="color" data-process="textWatermark.color" value="${esc(s.textWatermark.color)}"></label></div>`
      )}
      ${group(
        '字幕',
        '粘贴 SRT 或每行一句；渲染时按时间烧录到画面',
        `${toggle('subtitles.enabled', '烧录字幕', s.subtitles.enabled)}<label class="video-process-field"><span>SRT / 字幕文本</span><textarea data-process="subtitles.srt" rows="4" placeholder="1\n00:00:00,000 --> 00:00:02,000\n第一句字幕">${esc(s.subtitles.srt)}</textarea></label><div class="video-process-grid three">${number('subtitles.fontSize', '字号（0 自动）', 0, 240, 1, s.subtitles.fontSize, 'px')}${number('subtitles.outlineWidth', '描边', 0, 8, 1, s.subtitles.outlineWidth)}${select(
          'subtitles.position',
          '位置',
          [
            ['bottom', '底部'],
            ['center', '居中'],
            ['top', '顶部']
          ],
          s.subtitles.position
        )}</div><div class="video-process-grid two"><label class="video-process-field"><span>颜色</span><input type="color" data-process="subtitles.color" value="${esc(s.subtitles.color)}"></label><label class="video-process-field"><span>描边颜色</span><input type="color" data-process="subtitles.outlineColor" value="${esc(s.subtitles.outlineColor)}"></label></div>`
      )}
      ${group(
        '去水印',
        '手动框出原视频水印区域，通过周边画面进行修补',
        `${toggle('removeWatermark.enabled', '启用去水印', s.removeWatermark.enabled)}${regionRows}`
      )}
      ${group(
        '声音',
        '原声音量与片头片尾淡入淡出',
        `<div class="video-process-grid two">${range('volume', '原声音量', 0, 2, 0.05, s.volume)}${toggle('fade.enabled', '淡入淡出', s.fade.enabled)}${range('fade.in', '淡入', 0, 10, 0.1, s.fade.in, ' 秒')}${range('fade.out', '淡出', 0, 10, 0.1, s.fade.out, ' 秒')}</div>`
      )}
    </div></div>`;
  }

  function read(container) {
    const value = defaults();
    if (!container) return value;
    for (const element of container.querySelectorAll('[data-process]')) {
      const path = element.dataset.process.split('.');
      if (!path.length) continue;
      let cursor = value;
      for (let index = 0; index < path.length - 1; index++) {
        const key = path[index];
        if (cursor[key] === undefined || cursor[key] === null || typeof cursor[key] !== 'object')
          cursor[key] = {};
        cursor = cursor[key];
      }
      const key = path[path.length - 1];
      if (element.type === 'checkbox') cursor[key] = element.checked;
      else if (element.type === 'number' || element.type === 'range')
        cursor[key] = Number(element.value);
      else cursor[key] = element.value;
    }
    const regions = [];
    const prefixes = new Set();
    for (const element of container.querySelectorAll(
      '[data-process^="removeWatermark.regions."]'
    )) {
      const match = element.dataset.process.match(/^removeWatermark\.regions\.(\d+)\./);
      if (match) prefixes.add(Number(match[1]));
    }
    for (const index of [...prefixes].sort((a, b) => a - b)) {
      const region = value.removeWatermark?.regions?.[index];
      if (
        region &&
        Number.isFinite(region.x) &&
        Number.isFinite(region.y) &&
        Number.isFinite(region.width) &&
        Number.isFinite(region.height)
      )
        regions.push(region);
    }
    value.removeWatermark.regions = regions;
    return value;
  }

  function describe(settings) {
    const s = settings || defaults();
    const parts = [];
    if (s.canvas?.mode && s.canvas.mode !== 'original') parts.push(`画布 ${s.canvas.mode}`);
    if (s.crop?.enabled) parts.push(`裁剪 ${Math.round((s.crop.width || 1) * 100)}%`);
    if (s.hsl?.enabled) parts.push(`HSL ${s.hsl.hue || 0}°`);
    if (s.mirror) parts.push('镜像');
    if (s.zoom?.enabled) parts.push('动态运镜');
    if (s.removeWatermark?.enabled)
      parts.push(`去水印 ${s.removeWatermark.regions?.length || 0} 区`);
    if (s.imageWatermark?.enabled) parts.push('图片水印');
    if (s.textWatermark?.enabled) parts.push(s.textWatermark.text || '文字水印');
    if (s.subtitles?.enabled) parts.push('烧录字幕');
    if (s.fade?.enabled) parts.push('声音淡入淡出');
    if (Number(s.volume) !== 1) parts.push(`音量 ${Math.round(Number(s.volume) * 100)}%`);
    return parts.length ? parts.join(' · ') : '未启用画面处理';
  }

  function refresh(container) {
    const summary = container?.querySelector('[data-process-summary]');
    if (summary) summary.textContent = describe(read(container));
    for (const output of container?.querySelectorAll('[data-process-output]') || []) {
      const path = output.dataset.processOutput;
      const input = container.querySelector(`[data-process="${path}"]`);
      if (!input) continue;
      const unit = output.textContent.replace(/^[-0-9.]+/, '');
      output.textContent = `${input.value}${unit}`;
    }
  }

  function bind(container, { onChange } = {}) {
    if (!container) return () => {};
    const handler = (event) => {
      if (event.target.matches('[data-process]')) {
        refresh(container);
        onChange?.(read(container));
      }
    };
    container.addEventListener('input', handler);
    container.addEventListener('change', handler);
    container.addEventListener('click', (event) => {
      if (event.target.closest('[data-process-reset]')) {
        container.innerHTML = render(defaults(), { images: container._images || [] });
        bind(container, { onChange });
        refresh(container);
        onChange?.(read(container));
      }
      if (event.target.closest('[data-process-collapse]')) {
        const groups = [...container.querySelectorAll('.video-process-group')];
        const anyOpen = groups.some((group) => group.open);
        groups.forEach((group) => {
          group.open = !anyOpen;
        });
        event.target.closest('[data-process-collapse]').textContent = anyOpen
          ? '展开全部'
          : '收起全部';
      }
    });
    refresh(container);
    return () => {
      container.removeEventListener('input', handler);
      container.removeEventListener('change', handler);
    };
  }

  function mount(container, { settings, images, onChange } = {}) {
    if (!container) return null;
    container._images = Array.isArray(images) ? images : [];
    container.innerHTML = render(settings, { images: container._images });
    const unbind = bind(container, { onChange });
    onChange?.(read(container));
    return {
      read: () => read(container),
      settings: () => read(container),
      summary: () => describe(read(container)),
      refresh: () => refresh(container),
      dispose: unbind
    };
  }

  return { defaults, render, read, describe, bind, mount };
});
