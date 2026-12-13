/**
 * REIGNIX 主窗口「设置 → 桌宠」分区渲染模块（普通 script，全局挂载）。
 *
 *   window.SJPetSettings.mount(container, { command, onError }) -> { refresh, dispose }
 *
 * 读写全部走主窗口命令通道：`pet.preferences.get` / `pet.preferences.update`（patch 形式）。
 * 试听声音直接播放内置的「大肥鱼 · 机灵版」语音包（`/pet-assets/dafeiyu/voice/*.mp3`）。
 */
(function (root) {
  'use strict';

  const STYLE_ID = 'pet-settings-panel-style';
  const MAX_CHATTER_LINES = 50;
  const MAX_CHATTER_LINE_LENGTH = 80;
  const PREVIEW_CLIPS = [
    '/pet-assets/dafeiyu/voice/click_wave_1.mp3',
    '/pet-assets/dafeiyu/voice/click_shy_1.mp3',
    '/pet-assets/dafeiyu/voice/click_jump_1.mp3',
    '/pet-assets/dafeiyu/voice/chatter_1.mp3',
    '/pet-assets/dafeiyu/voice/act_firework.mp3'
  ];
  const DEFAULTS = Object.freeze({
    enabled: true,
    motionEnabled: true,
    autoWalk: true,
    typingAnimation: true,
    clickSound: { enabled: true, volume: 0.6 },
    chatter: { enabled: true, lines: [], intervalMinutes: 5 },
    size: 1,
    behaviorLevel: 'standard'
  });

  const CSS = `
#pet-settings-panel {
  display: block;
  min-width: 0;
}
#pet-settings-panel .pet-settings-head {
  margin: 0 0 14px;
}
#pet-settings-panel .pet-settings-head h2 {
  margin: 4px 0 6px;
  font-size: clamp(22px, 2.2vw, 28px);
  line-height: 1.25;
}
#pet-settings-panel .pet-settings-head p {
  margin: 0;
  font-size: 15px;
  color: var(--muted, #a8b4cb);
}
#pet-settings-panel .pet-settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}
#pet-settings-panel .pet-settings-card {
  min-width: 0;
  margin: 0;
  padding: 15px 17px 14px;
  border: 1px solid var(--border, rgba(211, 223, 255, 0.12));
  border-radius: 12px;
  background: var(--panel, rgba(24, 30, 47, 0.94));
  color: var(--text, #f7f8ff);
}
#pet-settings-panel .pet-settings-card legend {
  padding: 0 6px;
  font-size: 16px;
  font-weight: 650;
  color: var(--text, #f7f8ff);
}
#pet-settings-panel .pet-settings-switch {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 4px 0 2px;
  cursor: pointer;
}
#pet-settings-panel .pet-settings-switch input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: var(--accent, #f29ab5);
  cursor: pointer;
}
#pet-settings-panel .pet-settings-switch-label {
  font-size: 15.5px;
  color: var(--text, #f7f8ff);
}
#pet-settings-panel .pet-settings-note {
  margin: 3px 0 9px;
  font-size: 14px;
  line-height: 1.55;
  color: var(--muted, #a8b4cb);
}
#pet-settings-panel .pet-settings-select {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  margin: 8px 0 4px;
  font-size: 15px;
  color: var(--text, #f7f8ff);
}
#pet-settings-panel .pet-settings-select select {
  min-height: 36px;
  font-size: 15px;
}
#pet-settings-panel .pet-settings-range {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 64px;
  align-items: center;
  gap: 10px;
  margin: 8px 0 4px;
  color: var(--text, #f7f8ff);
  font-size: 15px;
}
#pet-settings-panel .pet-settings-range input[type='range'] {
  width: 100%;
  margin: 0;
  accent-color: var(--accent, #f29ab5);
}
#pet-settings-panel .pet-settings-range output {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--text, #f7f8ff);
}
#pet-settings-panel .pet-settings-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 8px 0 2px;
}
#pet-settings-panel .pet-settings-row button {
  width: auto;
  margin: 0;
}
#pet-settings-panel .pet-settings-badge {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 99px;
  border: 1px solid var(--accent-border, rgba(2, 132, 199, 0.32));
  background: var(--accent-soft, rgba(2, 132, 199, 0.12));
  color: var(--accent, #0284c7);
  font-size: 13px;
  font-weight: 700;
}
#pet-settings-panel .pet-settings-textarea {
  display: block;
  margin: 8px 0 2px;
  font-size: 14.5px;
  color: var(--text, #f7f8ff);
}
#pet-settings-panel .pet-settings-textarea span {
  display: block;
  margin-bottom: 6px;
  color: var(--muted, #a8b4cb);
  font-size: 14px;
}
#pet-settings-panel .pet-settings-textarea textarea {
  width: 100%;
  min-height: 98px;
  font-size: 15px;
  resize: vertical;
  box-sizing: border-box;
}
#pet-settings-panel .pet-settings-lines-status {
  margin: 4px 0 0;
  min-height: 18px;
  font-size: 13.5px;
  color: var(--danger, #ffafb6);
}
#pet-settings-panel .pet-settings-lines-status:empty {
  display: none;
}
#pet-settings-panel .pet-settings-size {
  grid-column: span 1;
}
#pet-settings-panel .pet-settings-status {
  margin: 14px 0 0;
  min-height: 22px;
  font-size: 14.5px;
  color: var(--muted, #a8b4cb);
}
#pet-settings-panel .pet-settings-status.status-error {
  color: var(--danger, #ffafb6);
}
#pet-settings-panel.is-busy .pet-settings-card {
  opacity: 0.72;
}
#pet-settings-panel .pet-settings-card:disabled {
  opacity: 0.72;
}
#pet-settings-panel [hidden] {
  display: none !important;
}
@media (max-width: 980px) {
  #pet-settings-panel .pet-settings-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (forced-colors: active) {
  #pet-settings-panel .pet-settings-card {
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
  }
}
`;

  const TEMPLATE = `
<section id="pet-settings-panel" aria-labelledby="pet-settings-title">
  <header class="pet-settings-head">
    <div>
      <h2 id="pet-settings-title">桌宠</h2>
      <p>大肥鱼在桌面上的样子、原声语音与互动习惯。改动会即时同步给正在运行的桌宠。</p>
    </div>
  </header>
  <div class="pet-settings-grid">
    <fieldset class="pet-settings-card" data-pet-card="general">
      <legend>显示</legend>
      <label class="pet-settings-switch">
        <input type="checkbox" data-pet-field="enabled" />
        <span class="pet-settings-switch-label">显示桌宠</span>
      </label>
      <p class="pet-settings-note">关掉后桌宠会收起；之后仍可从主窗口或托盘重新唤起。</p>
    </fieldset>
    <fieldset class="pet-settings-card" data-pet-card="behavior">
      <legend>桌宠行为</legend>
      <label class="pet-settings-switch">
        <input type="checkbox" data-pet-field="autoWalk" />
        <span class="pet-settings-switch-label">自动行走</span>
      </label>
      <p class="pet-settings-note">待机时自己走到桌面别处；关闭后待在原地做动作。</p>
      <label class="pet-settings-switch">
        <input type="checkbox" data-pet-field="typingAnimation" />
        <span class="pet-settings-switch-label">AI 生成时敲电脑</span>
      </label>
      <p class="pet-settings-note">AI 回复期间播放敲电脑动作；关闭后按普通待机处理。</p>
      <label class="pet-settings-select">
        <span>活跃度</span>
        <select data-pet-field="behaviorLevel" aria-label="桌宠活跃度">
          <option value="quiet">安静（仅待机与点击回应）</option>
          <option value="standard">标准（自然互动与偶尔走动）</option>
          <option value="active">活泼（高频动作与桌边漫步）</option>
        </select>
      </label>
    </fieldset>
    <fieldset class="pet-settings-card" data-pet-card="sound">
      <legend>原声语音与音效</legend>
      <label class="pet-settings-switch">
        <input type="checkbox" data-pet-field="clickSound.enabled" />
        <span class="pet-settings-switch-label">开启桌宠原声与互动音效</span>
      </label>
      <label class="pet-settings-range">
        <span>音量</span>
        <input type="range" min="0" max="100" step="5" data-pet-field="clickSound.volume" aria-label="点击音效音量" />
        <output data-pet-output="clickSound.volume">60%</output>
      </label>
      <div class="pet-settings-row">
        <button type="button" class="small" data-pet-test-sound>试听大肥鱼原声</button>
        <span class="pet-settings-badge">大肥鱼 · 机灵版</span>
      </div>
      <p class="pet-settings-note">使用软件自带「大肥鱼 · 机灵版」声线合成的内置语音包，零额度消耗、离线可播，点击、拖拽、放烟花与碎碎念都会自然发声。</p>
    </fieldset>
    <fieldset class="pet-settings-card" data-pet-card="chatter">
      <legend>碎碎念</legend>
      <label class="pet-settings-switch">
        <input type="checkbox" data-pet-field="chatter.enabled" />
        <span class="pet-settings-switch-label">开启碎碎念</span>
      </label>
      <label class="pet-settings-range">
        <span>闲聊间隔</span>
        <input type="range" min="1" max="30" step="1" data-pet-field="chatter.intervalMinutes" aria-label="碎碎念间隔" />
        <output data-pet-output="chatter.intervalMinutes">5 分钟</output>
      </label>
      <label class="pet-settings-textarea">
        <span>自定义台词（一行一句，留空使用内置大肥鱼原声台词）</span>
        <textarea rows="4" data-pet-field="chatter.lines" placeholder="这一章打算写到哪儿？&#10;喝口温水，肩膀放松一下呀。&#10;别写太晚啦。" spellcheck="false"></textarea>
      </label>
      <p class="pet-settings-lines-status" data-pet-lines-status role="status"></p>
      <div class="pet-settings-row">
        <button type="button" data-pet-save-lines>保存台词</button>
        <button type="button" data-pet-reset-lines>恢复内置</button>
      </div>
    </fieldset>
    <fieldset class="pet-settings-card pet-settings-size" data-pet-card="size">
      <legend>大小</legend>
      <label class="pet-settings-range">
        <span>桌宠大小</span>
        <input type="range" min="50" max="200" step="5" data-pet-field="size" aria-label="桌宠大小" />
        <output data-pet-output="size">100%</output>
      </label>
      <p class="pet-settings-note">拖动调整桌宠在桌面上的显示大小，松手后生效。</p>
    </fieldset>
    <fieldset class="pet-settings-card pet-settings-reset" data-pet-card="reset">
      <legend>恢复默认</legend>
      <p class="pet-settings-note">恢复显示、自动行走、敲电脑、原声语音与碎碎念为开启状态，活跃度标准，间隔 5 分钟，大小 100%，自定义台词清空。</p>
      <div class="pet-settings-row">
        <button type="button" class="small danger" data-pet-reset>恢复默认设置</button>
      </div>
    </fieldset>
  </div>
  <p id="pet-settings-status" class="pet-settings-status" role="status">正在读取桌宠设置…</p>
</section>`;

  function cloneDefaults() {
    return {
      enabled: DEFAULTS.enabled,
      motionEnabled: DEFAULTS.motionEnabled,
      autoWalk: DEFAULTS.autoWalk,
      typingAnimation: DEFAULTS.typingAnimation,
      clickSound: { ...DEFAULTS.clickSound },
      chatter: {
        enabled: DEFAULTS.chatter.enabled,
        lines: [],
        intervalMinutes: DEFAULTS.chatter.intervalMinutes
      },
      size: DEFAULTS.size,
      behaviorLevel: DEFAULTS.behaviorLevel
    };
  }

  function numberIn(value, fallback, min, max) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
  }

  function isObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function normalize(raw) {
    const prefs = cloneDefaults();
    if (!isObject(raw)) return prefs;
    prefs.enabled = raw.enabled !== false;
    prefs.motionEnabled = raw.motionEnabled !== false;
    prefs.autoWalk = raw.autoWalk !== false;
    prefs.typingAnimation = raw.typingAnimation !== false;
    if (isObject(raw.clickSound)) {
      prefs.clickSound.enabled = raw.clickSound.enabled !== false;
      prefs.clickSound.volume = numberIn(raw.clickSound.volume, DEFAULTS.clickSound.volume, 0, 1);
    }
    if (isObject(raw.chatter)) {
      prefs.chatter.enabled = raw.chatter.enabled !== false;
      prefs.chatter.intervalMinutes = numberIn(
        raw.chatter.intervalMinutes,
        DEFAULTS.chatter.intervalMinutes,
        1,
        60
      );
      if (Array.isArray(raw.chatter.lines)) {
        prefs.chatter.lines = raw.chatter.lines
          .filter((line) => typeof line === 'string')
          .map((line) => line.trim())
          .filter((line) => line && line.length <= MAX_CHATTER_LINE_LENGTH)
          .slice(0, MAX_CHATTER_LINES);
      }
    }
    prefs.size = numberIn(raw.size, DEFAULTS.size, 0.5, 2);
    prefs.behaviorLevel = ['quiet', 'standard', 'active'].includes(raw.behaviorLevel)
      ? raw.behaviorLevel
      : DEFAULTS.behaviorLevel;
    return prefs;
  }

  function unwrap(value) {
    if (
      isObject(value) &&
      typeof value.ok === 'boolean' &&
      ('result' in value || 'error' in value)
    ) {
      if (!value.ok) throw new Error((value.error && value.error.message) || '操作失败');
      return value.result;
    }
    return value;
  }

  function injectStyle(doc) {
    let style = doc.getElementById(STYLE_ID);
    if (style) return style;
    style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(style);
    return style;
  }

  function mount(container, options = {}) {
    if (!container || typeof container !== 'object') throw new TypeError('桌宠设置需要挂载容器');
    const doc = container.ownerDocument || root.document;
    const command = typeof options.command === 'function' ? options.command : null;
    const onError = typeof options.onError === 'function' ? options.onError : null;
    const hadStyle = !!doc.getElementById(STYLE_ID);
    injectStyle(doc);
    const createdStyle = !hadStyle;

    let prefs = cloneDefaults();
    let loaded = false;
    let busy = false;
    let disposed = false;
    let refreshTicket = 0;
    let previewIndex = 0;
    let previewAudio = null;

    const containerIsPanel = container.id === 'pet-settings-panel';
    container.textContent = '';
    container.insertAdjacentHTML(
      'afterbegin',
      containerIsPanel
        ? TEMPLATE.replace('<section id="pet-settings-panel"', '<section class="pet-settings-root"')
        : TEMPLATE
    );
    const panel = containerIsPanel ? container : container.querySelector('#pet-settings-panel');
    const statusEl = container.querySelector('#pet-settings-status');
    const linesStatusEl = container.querySelector('[data-pet-lines-status]');
    const linesField = container.querySelector('[data-pet-field="chatter.lines"]');
    const resetButton = container.querySelector('[data-pet-reset]');
    const saveLinesButton = container.querySelector('[data-pet-save-lines]');
    const resetLinesButton = container.querySelector('[data-pet-reset-lines]');
    const testSoundButton = container.querySelector('[data-pet-test-sound]');

    function setStatus(message, isError) {
      if (!statusEl || disposed) return;
      statusEl.textContent = String(message || '');
      statusEl.classList.toggle('status-error', !!isError);
    }

    function setLinesStatus(message) {
      if (!linesStatusEl) return;
      linesStatusEl.textContent = String(message || '');
    }

    function syncBusy() {
      if (!panel) return;
      panel.classList.toggle('is-busy', busy || !loaded);
      for (const control of panel.querySelectorAll('input,textarea,button,select')) {
        control.disabled = busy || !loaded;
      }
    }

    function setOutput(field, text) {
      const output = container.querySelector('[data-pet-output="' + field + '"]');
      if (output) output.textContent = text;
    }

    function percent(value) {
      return Math.round(value * 100) + '%';
    }

    function fill(options2 = {}) {
      if (disposed) return;
      const field = (name) => container.querySelector('[data-pet-field="' + name + '"]');
      const check = (name, value) => {
        const input = field(name);
        if (input) input.checked = value !== false;
      };
      check('enabled', prefs.enabled);
      check('autoWalk', prefs.autoWalk);
      check('typingAnimation', prefs.typingAnimation);
      check('clickSound.enabled', prefs.clickSound.enabled);
      check('chatter.enabled', prefs.chatter.enabled);
      const level = field('behaviorLevel');
      if (level) level.value = prefs.behaviorLevel;
      const volume = field('clickSound.volume');
      if (volume) volume.value = String(Math.round(prefs.clickSound.volume * 100));
      setOutput('clickSound.volume', percent(prefs.clickSound.volume));
      const interval = field('chatter.intervalMinutes');
      const clampedInterval = Math.min(30, Math.max(1, Math.round(prefs.chatter.intervalMinutes)));
      if (interval) interval.value = String(clampedInterval);
      setOutput('chatter.intervalMinutes', Math.round(prefs.chatter.intervalMinutes) + ' 分钟');
      const size = field('size');
      if (size) size.value = String(Math.round(prefs.size * 100));
      setOutput('size', percent(prefs.size));
      if (options2.lines && linesField) linesField.value = prefs.chatter.lines.join('\n');
    }

    function setBusy(value) {
      busy = !!value;
      syncBusy();
    }

    function playPreviewSound() {
      const volumeSlider = container.querySelector('[data-pet-field="clickSound.volume"]');
      const vol = numberIn(
        volumeSlider ? Number(volumeSlider.value) / 100 : prefs.clickSound.volume,
        0.6,
        0,
        1
      );
      try {
        if (previewAudio) {
          previewAudio.pause();
          previewAudio = null;
        }
        const url = PREVIEW_CLIPS[previewIndex++ % PREVIEW_CLIPS.length];
        if (typeof root.Audio === 'function') {
          const audio = new root.Audio(url);
          audio.volume = Math.max(0.05, Math.min(1, vol * 0.92));
          previewAudio = audio;
          const p = audio.play();
          if (p && typeof p.catch === 'function') {
            p.catch(() => setStatus('当前环境暂无法试听音频，请检查系统音量。', true));
          }
          setStatus('正在试听「大肥鱼 · 机灵版」原声语音。');
        }
      } catch {
        setStatus('试听失败，请检查系统音频输出。', true);
      }
    }

    async function save(patch, successMessage, options2 = {}) {
      if (disposed) return false;
      if (!command) {
        setStatus('当前页面没有桌面命令通道，无法保存桌宠设置。', true);
        return false;
      }
      if (!loaded || busy) return false;
      setBusy(true);
      try {
        const result = unwrap(await command('pet.preferences.update', patch));
        if (disposed) return false;
        prefs = normalize(result);
        loaded = true;
        fill({ lines: !!options2.lines });
        setStatus(successMessage || '已保存，改动会即时同步给桌宠。');
        return true;
      } catch (failure) {
        if (disposed) return false;
        fill();
        setStatus('保存失败：' + ((failure && failure.message) || '请稍后重试。'), true);
        if (onError) onError(failure);
        return false;
      } finally {
        setBusy(false);
      }
    }

    async function refresh(message) {
      if (disposed) return;
      if (!command) {
        setStatus('当前页面没有桌面命令通道，无法读取桌宠设置。', true);
        syncBusy();
        return;
      }
      const ticket = ++refreshTicket;
      setBusy(true);
      setLinesStatus('');
      try {
        const result = unwrap(await command('pet.preferences.get'));
        if (disposed || ticket !== refreshTicket) return;
        prefs = normalize(result);
        loaded = true;
        fill({ lines: true });
        setStatus(message || '改动会即时同步给正在运行的桌宠。');
      } catch (failure) {
        if (disposed || ticket !== refreshTicket) return;
        loaded = false;
        fill({ lines: true });
        setStatus('桌宠设置读取失败：' + ((failure && failure.message) || '请稍后重试。'), true);
        if (onError) onError(failure);
      } finally {
        if (!disposed && ticket === refreshTicket) {
          setBusy(false);
          syncBusy();
        }
      }
    }

    function readLines() {
      const raw = linesField ? linesField.value : '';
      const lines = raw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      if (lines.length > MAX_CHATTER_LINES) {
        setLinesStatus('最多 ' + MAX_CHATTER_LINES + ' 条台词，当前 ' + lines.length + ' 条。');
        return null;
      }
      const tooLong = lines.find((line) => line.length > MAX_CHATTER_LINE_LENGTH);
      if (tooLong) {
        setLinesStatus(
          '每条台词最多 ' + MAX_CHATTER_LINE_LENGTH + ' 个字：' + tooLong.slice(0, 20) + '…'
        );
        return null;
      }
      setLinesStatus('');
      return lines;
    }

    function bindFieldEvents() {
      const field = (name) => container.querySelector('[data-pet-field="' + name + '"]');
      field('enabled').addEventListener('change', (event) => {
        void save(
          { enabled: event.target.checked },
          event.target.checked ? '桌宠已显示。' : '桌宠已收起。'
        );
      });
      field('autoWalk').addEventListener('change', (event) => {
        void save({ autoWalk: event.target.checked }, '自动行走设置已保存。');
      });
      field('typingAnimation').addEventListener('change', (event) => {
        void save({ typingAnimation: event.target.checked }, '敲电脑设置已保存。');
      });
      field('behaviorLevel')?.addEventListener('change', (event) => {
        void save({ behaviorLevel: event.target.value }, '桌宠活跃度已保存。');
      });
      field('clickSound.enabled').addEventListener('change', (event) => {
        void save({ clickSound: { enabled: event.target.checked } }, '原声与音效开关已保存。');
      });
      field('chatter.enabled').addEventListener('change', (event) => {
        void save({ chatter: { enabled: event.target.checked } }, '碎碎念设置已保存。');
      });
      const volume = field('clickSound.volume');
      if (volume) {
        volume.addEventListener('input', () => {
          setOutput('clickSound.volume', Math.round(Number(volume.value) || 0) + '%');
        });
        volume.addEventListener('change', () => {
          const value = numberIn(Number(volume.value) / 100, prefs.clickSound.volume, 0, 1);
          void save({ clickSound: { volume: value } }, '桌宠音量已保存。');
        });
      }
      const interval = field('chatter.intervalMinutes');
      if (interval) {
        interval.addEventListener('input', () => {
          setOutput('chatter.intervalMinutes', Math.round(Number(interval.value) || 5) + ' 分钟');
        });
        interval.addEventListener('change', () => {
          const value = numberIn(Number(interval.value), prefs.chatter.intervalMinutes, 1, 60);
          void save({ chatter: { intervalMinutes: value } }, '碎碎念间隔已保存。');
        });
      }
      testSoundButton?.addEventListener('click', playPreviewSound);
      const size = field('size');
      if (size) {
        size.addEventListener('input', () => {
          setOutput('size', Math.round(Number(size.value) || 100) + '%');
        });
        size.addEventListener('change', () => {
          const value = numberIn(Number(size.value) / 100, prefs.size, 0.5, 2);
          void save({ size: value }, '桌宠大小已保存。');
        });
      }
      saveLinesButton.addEventListener('click', () => {
        const lines = readLines();
        if (!lines) return;
        void save(
          { chatter: { lines } },
          lines.length ? '碎碎念台词已保存。' : '已恢复内置大肥鱼原声碎碎念。',
          { lines: true }
        );
      });
      resetLinesButton.addEventListener('click', () => {
        setLinesStatus('');
        void save({ chatter: { lines: [] } }, '已恢复内置大肥鱼原声碎碎念。', { lines: true });
      });
      resetButton.addEventListener('click', () => {
        const confirmed =
          typeof root.confirm === 'function'
            ? root.confirm('恢复桌宠的默认设置？自定义台词会被清空。')
            : true;
        if (!confirmed) return;
        void save(
          {
            enabled: DEFAULTS.enabled,
            motionEnabled: DEFAULTS.motionEnabled,
            autoWalk: DEFAULTS.autoWalk,
            typingAnimation: DEFAULTS.typingAnimation,
            clickSound: {
              enabled: DEFAULTS.clickSound.enabled,
              volume: DEFAULTS.clickSound.volume
            },
            chatter: {
              enabled: DEFAULTS.chatter.enabled,
              lines: [],
              intervalMinutes: DEFAULTS.chatter.intervalMinutes
            },
            size: DEFAULTS.size,
            behaviorLevel: DEFAULTS.behaviorLevel
          },
          '已恢复默认设置。',
          { lines: true }
        );
      });
    }

    bindFieldEvents();
    syncBusy();
    void refresh();

    return {
      refresh,
      dispose() {
        if (disposed) return;
        disposed = true;
        refreshTicket += 1;
        if (previewAudio) {
          try {
            previewAudio.pause();
          } catch {}
          previewAudio = null;
        }
        container.textContent = '';
        const current = doc.getElementById(STYLE_ID);
        if (current && createdStyle) current.remove();
      }
    };
  }

  root.SJPetSettings = Object.freeze({ mount });
})(typeof window !== 'undefined' ? window : globalThis);
