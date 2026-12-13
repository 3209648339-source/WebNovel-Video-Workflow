(function (global) {
  'use strict';
  // Capture and automatic conversation only after the user explicitly starts a call.
  const MAX_BYTES = 8 * 1024 * 1024;
  const $ = (selector) => document.querySelector(selector);
  let disposed = false,
    generation = 0,
    draftVersion = 0,
    mic = null,
    speech = null,
    pending = null;
  let quota = null,
    quotaTicket = 0,
    lastQuotaRefresh = 0;
  let call = null,
    callPanel = null,
    inlineSettings = false;
  const recentCallTimings = [];
  let dialog = null,
    toolbar = null,
    feedback = null,
    insertBox = null,
    lastAccount = account(),
    lastScope = scope(),
    settingsTicket = 0,
    settingsReady = false,
    settingsDirty = false,
    settingsSaving = false;
  function account() {
    return global.SJAccess?.accountId?.() || null;
  }
  function scope() {
    const projectId = $('#assistant-project')?.value || '';
    return {
      projectId,
      sessionId: global.SJAssistantSession?.binding?.().sessionId || '',
      epoch: typeof assistantScopeEpoch === 'number' ? assistantScopeEpoch : 0
    };
  }
  function scopeBinding(value) {
    return value.sessionId
      ? { sessionId: value.sessionId }
      : value.projectId
        ? { projectId: value.projectId }
        : { scope: 'workspace' };
  }
  function sameScope(a, b) {
    return (
      (a.sessionId || b.sessionId ? a.sessionId === b.sessionId : a.projectId === b.projectId) &&
      a.epoch === b.epoch
    );
  }
  function snapshot() {
    return { account: account(), scope: scope(), generation };
  }
  function current(owner) {
    return (
      !disposed &&
      owner.generation === generation &&
      owner.account === account() &&
      sameScope(owner.scope, scope())
    );
  }
  function permitted() {
    if (!account() || global.SJAccess?.canUse?.() !== true) {
      global.SJAccess?.showLocked?.();
      throw Error('请登录并开通权限后使用语音。');
    }
  }
  async function command(name, args = {}) {
    if (typeof api === 'function') return api(name, args);
    global.SJAccess?.assertCommand?.(name, args);
    if (!global.studio?.command) throw Error('语音接口尚未连接，请在 REIGNIX 主窗口使用。');
    const result = await global.studio.command(name, args);
    if (!result?.ok) {
      const error = Object.assign(new Error(result?.error?.message || '语音操作未完成。'), {
        code: result?.error?.code
      });
      global.SJAccess?.rejected?.(error);
      throw error;
    }
    global.SJAccess?.observe?.(name, result.result);
    return result.result;
  }
  function voicePublicNotice(message) {
    const text = String(message || '');
    return /https?:\/\/|[a-z]:[\\/]|localhost|127\.0\.0\.1|bearer\s|\b(?:endpoint|baseUrl|api[_-]?key)\b|DeepSeek|NovelCatch|TikHub|voc_[a-z\d]+/i.test(
      text
    )
      ? '语音服务暂时不可用，请稍后重试。'
      : text;
  }
  function tell(message, error = false) {
    if (feedback) {
      feedback.textContent = voicePublicNotice(message);
      feedback.hidden = !message || !error;
      feedback.classList.toggle('voice-error', error);
    }
  }
  function publishQuota(value) {
    const status = value?.managedStatus;
    const q = status?.quota;
    quota =
      status?.available === true &&
      q &&
      Number.isInteger(q.dailyLimit) &&
      q.dailyLimit > 0 &&
      q.dailyLimit <= 100000 &&
      Number.isInteger(q.remainingCharacters) &&
      q.remainingCharacters >= 0 &&
      q.remainingCharacters <= q.dailyLimit &&
      Number.isFinite(Date.parse(q.resetsAt))
        ? {
            dailyLimit: q.dailyLimit,
            remainingCharacters: q.remainingCharacters,
            resetsAt: q.resetsAt
          }
        : null;
    global.dispatchEvent(new CustomEvent('sj-companion-quota', { detail: quota }));
    const node = dialog?.querySelector('[data-voice-quota]');
    if (node)
      node.textContent = quota
        ? `今日剩余 ${quota.remainingCharacters.toLocaleString()} / ${quota.dailyLimit.toLocaleString()} 字免费语音对话`
        : status?.requiresLogin
          ? '登录并开通后可查询免费语音额度'
          : status?.available === false
            ? '免费语音服务当前不可用，可稍后刷新'
            : '免费对话语音额度暂未读取，可点击刷新';
  }
  async function refreshStatus() {
    const owner = snapshot(),
      ticket = ++quotaTicket;
    lastQuotaRefresh = Date.now();
    if (!owner.account) {
      publishQuota(null);
      return;
    }
    try {
      const value = await command('companion.voice.status');
      if (current(owner) && ticket === quotaTicket) publishQuota(value);
    } catch {
      if (current(owner) && ticket === quotaTicket) publishQuota(null);
    }
  }
  function dialogTell(message, error = false) {
    const node = dialog?.querySelector('[data-voice-status]');
    if (node) {
      node.textContent = voicePublicNotice(message);
      node.classList.toggle('voice-error', error);
    }
  }
  function emit(level = 0, phase = 'idle') {
    global.dispatchEvent(
      new CustomEvent('sj-companion-audio', {
        detail: {
          active: phase !== 'idle',
          level: Math.max(0, Math.min(1, Number(level) || 0)),
          phase
        }
      })
    );
  }
  function refreshButtons() {
    const record = $('#companion-voice-record'),
      stopButton = $('#companion-voice-stop');
    if (record) {
      record.textContent = mic
        ? mic.phase === 'recording'
          ? '结束录音'
          : mic.phase === 'requesting'
            ? '取消授权等待'
            : '停止转写'
        : '语音输入';
      record.setAttribute('aria-pressed', String(!!mic));
      record.dataset.accessView = mic ? 'true' : '';
      if (!mic) record.removeAttribute('data-access-view');
    }
    if (stopButton) stopButton.hidden = !mic && !speech;
    const play = dialog?.querySelector('[data-voice-play]');
    if (play)
      play.disabled = !!mic || !!speech || !settingsReady || settingsDirty || settingsSaving;
  }
  function cancelRequest(job) {
    if (job?.requestId)
      void command('companion.voice.cancel', { requestId: job.requestId }).catch(() => {});
  }
  function stopTracks(job) {
    for (const track of job?.stream?.getTracks?.() || []) track.stop();
  }
  function clearMic(job) {
    clearTimeout(job?.timer);
    clearInterval(job?.meter);
    stopTracks(job);
    try {
      job?.context?.close().catch(() => {});
    } catch {}
    if (mic === job) {
      mic = null;
      emit();
    }
    refreshButtons();
  }
  function stopSpeech() {
    const job = speech;
    if (!job) return;
    speech = null;
    job.cancelled = true;
    cancelAnimationFrame(job.frame);
    clearTimeout(job.timer);
    if (job.audio) {
      job.audio.pause();
      job.audio.removeAttribute('src');
      job.audio.load();
    }
    if (job.url) URL.revokeObjectURL(job.url);
    cancelRequest(job);
    emit();
    refreshButtons();
    job.finished?.('stopped');
  }
  function stop() {
    if (call) {
      const old = call;
      call = null;
      old.cancelled = true;
      old.turn++;
      clearTimeout(old.timer);
      old.wake?.();
      if (old.runId && old.owner.account === account())
        void command('assistant.chat.cancel', { id: old.runId }).catch(() => {});
      updateCall('通话已结束');
    }
    const job = mic;
    if (job) {
      job.cancelled = true;
      job.complete?.(null);
      try {
        if (job.recorder?.state !== 'inactive') job.recorder?.stop();
      } catch {}
      cancelRequest(job);
      clearMic(job);
    }
    stopSpeech();
    tell('语音已停止，不会自动重新生成。');
  }
  function invalidate(message) {
    const settingsContainer =
      inlineSettings && dialog?.isConnected !== false ? dialog?.parentElement : null;
    generation++;
    settingsTicket++;
    quotaTicket++;
    publishQuota(null);
    stop();
    pending = null;
    if (insertBox) {
      insertBox.replaceChildren();
      insertBox.hidden = true;
    }
    if (dialog) {
      settingsReady = false;
      settingsDirty = false;
      settingsSaving = false;
      settingsEnabled(false);
      dialog.querySelector('[data-voice-key]').value = '';
      dialog.querySelector('[data-voice-key]').placeholder = '正在读取当前账号设置…';
      dialog.querySelector('[data-voice-mode]').value = 'managed';
      dialog.querySelector('[data-voice-id]').value = '';
      dialog.querySelector('[data-voice-fallback-id]').value = '';
      dialog.querySelector('[data-voice-fallback]').checked = false;
      dialog.querySelector('[data-voice-clear]').checked = false;
      dialog.querySelector('[data-voice-identity]').textContent = '';
      dialogTell('正在读取当前账号设置…');
      if (dialog.open) dialog.close();
    }
    if (callPanel) {
      callPanel.querySelector('[data-call-transcript]').textContent = '';
      if (callPanel.open) callPanel.close();
    }
    tell(message);
    if (settingsContainer && !disposed) void open(settingsContainer);
  }
  function checkScope() {
    const nextAccount = account(),
      nextScope = scope();
    if (nextAccount !== lastAccount || !sameScope(nextScope, lastScope)) {
      lastAccount = nextAccount;
      lastScope = nextScope;
      invalidate('账号或作品已切换，旧语音已停止。');
    }
  }
  const personalVoiceAvailable = () => global.SJAccess?.canConfigureModels?.() !== false;
  let previousPersonalAccess = personalVoiceAvailable();
  function accessChanged() {
    checkScope();
    const personal = personalVoiceAvailable();
    const changed = previousPersonalAccess !== personal;
    previousPersonalAccess = personal;
    if (global.SJAccess?.canUse?.() !== true) invalidate('当前只读浏览，语音已停止。');
    else if (changed) invalidate('账号的软件权益已更新，正在刷新语音设置。');
  }
  function id() {
    return (
      'voice_' +
      (global.crypto?.randomUUID?.() ||
        Date.now().toString(36) + Math.random().toString(36).slice(2))
    );
  }
  function showPending(text, owner) {
    pending = { text, owner };
    insertBox.replaceChildren();
    insertBox.hidden = false;
    const preview = document.createElement('textarea');
    preview.readOnly = true;
    preview.value = text;
    preview.setAttribute('aria-label', '待插入的转写结果');
    const insert = button('插入当前草稿', () => {
      if (!pending || !current(pending.owner)) {
        pending = null;
        insertBox.hidden = true;
        return;
      }
      try {
        permitted();
        const input = $('#assistant-input');
        if (!input || input.readOnly || input.disabled) throw Error('当前输入框不可编辑。');
        input.value += (input.value.trim() ? '\n' : '') + pending.text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        pending = null;
        insertBox.replaceChildren();
        insertBox.hidden = true;
        tell('已插入草稿，请核对后手动发送。');
      } catch (e) {
        tell(e.message, true);
      }
    });
    const discard = button(
      '丢弃转写',
      () => {
        pending = null;
        insertBox.replaceChildren();
        insertBox.hidden = true;
      },
      true
    );
    insertBox.append(preview, insert, discard);
    tell('你编辑了草稿，转写未覆盖它。可核对后插入。');
  }
  async function encode(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }
  async function finishRecording(job) {
    clearTimeout(job.timer);
    clearInterval(job.meter);
    stopTracks(job);
    try {
      await job.context?.close();
    } catch {}
    if (job.cancelled || mic !== job || !current(job.owner)) {
      clearMic(job);
      return;
    }
    job.phase = 'transcribing';
    refreshButtons();
    emit();
    tell('正在本机识别，完成后只填入草稿…');
    try {
      const blob = new Blob(job.chunks, { type: job.recorder.mimeType || job.mime });
      job.chunks = [];
      if (!blob.size || blob.size > MAX_BYTES) throw Error('录音为空或超过 8 MiB，请重新录制。');
      const audioBase64 = await encode(blob);
      if (job.cancelled || !current(job.owner)) return;
      job.requestId = id();
      const result = await command('companion.voice.transcribe', {
        requestId: job.requestId,
        audioBase64,
        mimeType: blob.type
      });
      if (job.cancelled || !current(job.owner)) return;
      const text = typeof result?.text === 'string' ? result.text.trim() : '';
      if (!text) throw Error('没有识别到清楚的文字，请重试。');
      const input = $('#assistant-input');
      if (
        input &&
        !input.readOnly &&
        !input.disabled &&
        input.value === job.draft &&
        draftVersion === job.draftVersion
      ) {
        input.value = job.draft + (job.draft.trim() ? '\n' : '') + text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        tell('转写已填入草稿，请核对后手动发送。');
      } else showPending(text, job.owner);
    } catch (e) {
      if (!job.cancelled && current(job.owner)) tell(e.message || '转写未完成，请重试。', true);
    } finally {
      clearMic(job);
    }
  }
  function endRecording() {
    const job = mic;
    if (!job) return;
    if (job.phase !== 'recording') {
      stop();
      return;
    }
    job.phase = 'stopping';
    refreshButtons();
    try {
      job.recorder.stop();
    } catch (e) {
      clearMic(job);
      tell(e.message, true);
    }
    stopTracks(job);
  }
  async function start() {
    if (disposed) return;
    checkScope();
    if (mic) {
      endRecording();
      return;
    }
    let job;
    try {
      permitted();
      if (!navigator.mediaDevices?.getUserMedia || !global.MediaRecorder)
        throw Error('当前环境不支持录音，请在 REIGNIX 桌面主窗口使用。');
      const input = $('#assistant-input');
      if (!input || input.disabled || input.readOnly) throw Error('当前输入框不可编辑。');
      stopSpeech();
      pending = null;
      insertBox.hidden = true;
      insertBox.replaceChildren();
      const mime = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4'
      ].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mime) throw Error('当前系统没有可用的录音编码器。');
      job = {
        owner: snapshot(),
        draft: input.value,
        draftVersion,
        chunks: [],
        bytes: 0,
        mime,
        phase: 'requesting',
        cancelled: false
      };
      mic = job;
      refreshButtons();
      tell('等待麦克风授权；再次点击可取消。');
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });
      job.stream = stream;
      if (job.cancelled || mic !== job || !current(job.owner)) {
        stopTracks(job);
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64000 });
      job.recorder = recorder;
      recorder.ondataavailable = (event) => {
        if (!job.cancelled && event.data?.size) {
          job.bytes += event.data.size;
          if (job.bytes > MAX_BYTES) {
            stop();
            tell('录音超过 8 MiB，已停止并丢弃。', true);
          } else job.chunks.push(event.data);
        }
      };
      recorder.onerror = () => {
        if (mic === job) {
          stop();
          tell('录音设备发生错误，请检查麦克风后重试。', true);
        }
      };
      recorder.onstop = () => void finishRecording(job);
      recorder.start(250);
      job.phase = 'recording';
      job.startedAt = Date.now();
      refreshButtons();
      tell('正在录音 · 点击结束，最多 30 秒。');
      // Stop slightly before the strict decoded 30 s limit to allow encoder padding.
      job.timer = setTimeout(endRecording, 29500);
      try {
        const context = new (global.AudioContext || global.webkitAudioContext)();
        job.context = context;
        const source = context.createMediaStreamSource(stream),
          analyser = context.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Float32Array(256);
        job.meter = setInterval(() => {
          if (mic !== job || job.phase !== 'recording') return;
          analyser.getFloatTimeDomainData(data);
          const rms = Math.sqrt(data.reduce((n, x) => n + x * x, 0) / data.length);
          emit(rms * 5, 'recording');
        }, 50);
      } catch {
        emit(0, 'recording');
      }
    } catch (e) {
      if (job) clearMic(job);
      if (!job || (!job.cancelled && current(job.owner)))
        tell(
          e.name === 'NotAllowedError'
            ? '麦克风未获授权。可在系统设置允许后重新点击录音。'
            : e.message,
          true
        );
    }
  }
  function button(label, onclick, safe = false) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.onclick = onclick;
    if (safe) node.dataset.accessView = 'true';
    return node;
  }
  function createDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.className = 'companion-voice-dialog';
    dialog.setAttribute('aria-label', '大肥鱼对话语音设置');
    dialog.innerHTML = [
      '<header><h2>语音设置</h2></header>',
      '<section class="voice-quota"><strong data-voice-quota>正在读取免费语音额度…</strong><small>仅用于内置助手与桌宠的语音对话，每个已开通账号每天免费 3,000 字，北京时间零点重置。只计算大肥鱼实际说出的回复字数（含标点）；用户输入和纯文字聊天不扣额度。</small><button type="button" data-voice-refresh data-access-view aria-label="刷新语音额度">刷新语音额度</button></section>',
      '<label>对话声音<select data-voice-mode><option value="managed">优先使用每日免费对话语音</option><option value="breeze">对话语音使用自己的 Breeze 额度</option><option value="windows">Windows 中文 · 离线备用（非大肥鱼）</option></select></label>',
      '<details data-voice-personal><summary>个人语音 API（可选）</summary><p class="voice-description">无需配置即可使用每日免费对话语音。希望用完后继续语音对话，可在 Breeze 官网开通自己的账号，再把个人 Key 填在这里；只在这台电脑加密保存。</p><div class="voice-provider-links"><a href="https://breezeblue.ai/zh" target="_blank" rel="noopener noreferrer" data-access-view>打开 Breeze 官网 ↗</a><a href="https://breezeblue.ai/zh/pricing" target="_blank" rel="noopener noreferrer" data-access-view>查看官网价格 ↗</a></div><label data-voice-auto class="voice-clear"><input data-voice-fallback type="checkbox"> 免费额度不足时，使用我的 Breeze 额度继续语音对话（会消耗我的余额）</label><label>我的 Breeze API Key<input data-voice-key type="password" autocomplete="new-password" spellcheck="false" placeholder="留空不修改已保存的个人 Key"></label><label data-voice-custom>个人音色 ID<input data-voice-id spellcheck="false"></label><label data-voice-fallback-custom hidden>免费额度用完后的个人音色 ID<input data-voice-fallback-id spellcheck="false" maxlength="68" placeholder="填写你的 Breeze 音色 ID（可选）"></label><label class="voice-clear"><input data-voice-clear type="checkbox"> 删除此账号已保存的个人 Breeze Key</label><p class="voice-description">免费额度内使用大肥鱼机灵版。开启个人续用后，可填写 Breeze 账号有权使用的音色 ID，留空沿用大肥鱼机灵版。只有免费额度明确不足时才续用个人额度，次日恢复免费优先。</p></details>',
      '<p data-voice-identity class="voice-description"></p><div class="voice-settings-actions"></div><hr>',
      '<p class="voice-description">这里只播放当前内置助手的对话回复。文章、章节和长篇结果保留在文字对话中，大肥鱼只用一句简短提示回应，不会逐章朗读或占满每日额度。</p><div class="voice-play-actions"></div><p data-voice-status role="status" aria-live="polite"></p>',
      '<p class="voice-description">点击语音通话才申请麦克风权限。通话中说完会自动发送给当前助手，回复播放后继续听；可随时静音、打断或挂断。语音不提供文章或章节朗读。没有个人 Key 或未开启续用时，用完免费额度会暂停语音回复，可继续文字交流。</p>'
    ].join('');
    dialog.querySelector('[data-voice-refresh]').onclick = () => void refreshStatus();
    const close = button('关闭', () => dialog.close(), true);
    dialog.querySelector('header').append(close);
    const save = button('保存语音设置', async () => {
      if (settingsSaving || !personalVoiceAvailable()) return;
      const owner = snapshot(),
        ticket = settingsTicket;
      settingsSaving = true;
      settingsEnabled(false);
      refreshButtons();
      try {
        permitted();
        const key = dialog.querySelector('[data-voice-key]'),
          mode = dialog.querySelector('[data-voice-mode]').value;
        const args = { mode };
        if (mode === 'managed') {
          args.personalFallback = dialog.querySelector('[data-voice-fallback]').checked;
          if (args.personalFallback)
            args.personalFallbackVoiceId = dialog.querySelector('[data-voice-fallback-id]').value.trim();
        }
        if (
          mode === 'breeze' ||
          (mode === 'managed' && dialog.querySelector('[data-voice-personal]').open)
        ) {
          if (mode === 'breeze') {
            const selectedVoice = dialog.querySelector('[data-voice-id]').value.trim();
            if (selectedVoice) args.voiceId = selectedVoice;
          }
          args.clearApiKey = dialog.querySelector('[data-voice-clear]').checked;
          if (key.value.trim()) args.apiKey = key.value.trim();
        }
        key.value = '';
        const result = await command('companion.voice.save', args);
        if (current(owner) && ticket === settingsTicket) {
          fillSettings(result);
          dialogTell('已保存。点击“播放当前对话回复”才会使用对话语音。');
        }
      } catch (e) {
        if (current(owner) && ticket === settingsTicket) dialogTell(e.message, true);
      } finally {
        if (current(owner) && ticket === settingsTicket) {
          settingsSaving = false;
          settingsEnabled(true);
          refreshButtons();
        }
      }
    });
    dialog.querySelector('.voice-settings-actions').append(save);
    const play = button('播放当前对话回复', () => void readReply());
    play.dataset.voicePlay = '';
    dialog.querySelector('.voice-play-actions').append(play, button('停止播放 / 处理', stop, true));
    const dirty = () => {
      settingsDirty = true;
      refreshButtons();
      dialogTell('设置有修改，请先保存，再播放所选声线。');
    };
    dialog.querySelector('[data-voice-mode]').onchange = () => {
      modeVisibility();
      dirty();
    };
    dialog.querySelector('[data-voice-fallback]').addEventListener('change', () => {
      showFallbackVoice();
      dirty();
    });
    for (const key of ['key', 'id', 'clear', 'fallback-id'])
      dialog
        .querySelector(`[data-voice-${key}]`)
        .addEventListener(key === 'clear' ? 'change' : 'input', dirty);
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      settingsTicket++;
      stop();
      dialog.querySelector('[data-voice-key]').value = '';
    });
    document.body.append(dialog);
    return dialog;
  }
  function showFallbackVoice() {
    dialog.querySelector('[data-voice-fallback-custom]').hidden =
      dialog.querySelector('[data-voice-mode]').value !== 'managed' ||
      !dialog.querySelector('[data-voice-fallback]').checked;
  }
  function modeVisibility() {
    const mode = dialog.querySelector('[data-voice-mode]').value;
    dialog.querySelector('[data-voice-personal]').hidden = mode === 'windows' || !personalVoiceAvailable();
    dialog.querySelector('[data-voice-auto]').hidden = mode !== 'managed';
    dialog.querySelector('[data-voice-custom]').hidden = mode !== 'breeze';
    showFallbackVoice();
    if (mode === 'breeze') dialog.querySelector('[data-voice-personal]').open = true;
    dialog.querySelector('[data-voice-key]').value = '';
    dialog.querySelector('[data-voice-clear]').checked = false;
  }
  function fillSettings(value) {
    if (!personalVoiceAvailable()) value = { mode: 'managed' };
    dialog.querySelector('[data-voice-mode]').value = value.mode || 'managed';
    dialog.querySelector('[data-voice-id]').value = value.personalVoiceId || '';
    dialog.querySelector('[data-voice-fallback-id]').value = value.personalFallbackVoiceId || '';
    dialog.querySelector('[data-voice-id]').placeholder = '留空使用已保存的音色或大肥鱼默认音色';
    dialog.querySelector('[data-voice-key]').placeholder = value.hasApiKey
      ? '已加密保存；留空保留，填写可更换'
      : '未配置；不复用其他模型的 Key';
    dialog.querySelector('[data-voice-clear]').checked = false;
    dialog.querySelector('[data-voice-fallback]').checked = value.personalFallback === true;
    dialog.querySelector('[data-voice-personal]').open =
      value.mode === 'breeze' || value.personalFallback === true;
    dialog.querySelector('[data-voice-identity]').textContent =
      value.mode === 'managed'
        ? '大肥鱼机灵版 · 每日免费对话语音。'
        : value.mode === 'windows'
          ? 'Windows 中文 · 离线备用。'
          : `${value.voiceName || '你配置的个人音色'}。使用你的个人语音额度。`;
    settingsReady = true;
    settingsDirty = false;
    settingsEnabled(true);
    modeVisibility();
    refreshButtons();
  }
  function settingsEnabled(value) {
    value = value && personalVoiceAvailable();
    for (const name of ['mode', 'key', 'id', 'clear', 'fallback', 'fallback-id'])
      dialog.querySelector(`[data-voice-${name}]`).disabled = !value;
    dialog.querySelector('.voice-settings-actions').children[0].disabled = !value;
  }
  async function open(container = null) {
    if (disposed) return;
    checkScope();
    createDialog();
    const owner = snapshot();
    const embedded = container && typeof container.append === 'function';
    if (embedded) {
      if (!inlineSettings && dialog.open) dialog.close();
      inlineSettings = true;
      container.replaceChildren(dialog);
      dialog.classList.toggle('voice-settings-inline', true);
      dialog.open = true;
    } else if (inlineSettings) {
      inlineSettings = false;
      dialog.open = false;
      document.body.append(dialog);
      dialog.classList.toggle('voice-settings-inline', false);
    }
    const closeButton = dialog.querySelector('header')?.children?.[1];
    if (closeButton) closeButton.hidden = !!embedded;
    const ticket = ++settingsTicket;
    settingsReady = false;
    settingsDirty = false;
    settingsSaving = false;
    settingsEnabled(false);
    refreshButtons();
    dialog.querySelector('[data-voice-key]').value = '';
    dialog.querySelector('[data-voice-id]').value = '';
    dialog.querySelector('[data-voice-fallback-id]').value = '';
    if (!dialog.open) dialog.showModal();
    dialogTell('正在读取当前账号的语音设置…');
    try {
      const result = await command('companion.voice.get');
      if (current(owner) && ticket === settingsTicket && dialog.open) {
        fillSettings(result);
        dialogTell(
          result.mode === 'managed'
            ? result.managedStatus?.available === false
              ? '免费对话语音暂时不可用，请稍后重试。'
              : '每日对话语音免费提供，点击播放才会合成。'
            : result.mode === 'breeze' && !result.hasApiKey
              ? '尚未配置个人语音密钥，请保存自己的连接后使用。'
              : '配置就绪。点击播放才会合成。'
        );
        void refreshStatus();
      }
    } catch (e) {
      if (current(owner) && ticket === settingsTicket) dialogTell(e.message, true);
    }
  }
  async function readReply() {
    checkScope();
    const owner = snapshot();
    try {
      permitted();
      const result = await command('assistant.chat.get', scopeBinding(owner.scope));
      if (!current(owner)) return;
      const message = [...(result.messages || [])]
        .reverse()
        .find(
          (item) =>
            item.role === 'assistant' &&
            typeof item.content === 'string' &&
            item.accountId === 'user:' + owner.account
        );
      if (!message?.id) throw Error('当前对话还没有可播放的助手回复。');
      await speak({ messageId: message.id, ...scopeBinding(owner.scope) });
    } catch (e) {
      if (current(owner)) tell(e.message, true);
    }
  }
  async function speak(reference, options = {}) {
    if (disposed) return;
    checkScope();
    let job;
    try {
      permitted();
      if (
        !reference ||
        typeof reference !== 'object' ||
        typeof reference.messageId !== 'string' ||
        Object.keys(reference).some(
          (key) => !['messageId', 'projectId', 'scope', 'sessionId'].includes(key)
        )
      )
        throw Error('语音仅用于当前助手对话，不能粘贴文章或章节朗读。');
      if (call && options.callOwner !== call) throw Error('正在语音通话，请先挂断再单独播放。');
      if (
        dialog?.open &&
        dialog.isConnected !== false &&
        (!settingsReady || settingsDirty || settingsSaving)
      )
        throw Error('请先保存当前语音设置，再播放对话回复。');
      if (mic || speech) throw Error('已有语音操作，请先停止再试。');
      const owner = snapshot();
      job = { owner, requestId: id(), cancelled: false };
      speech = job;
      refreshButtons();
      dialogTell('正在合成所选音色，请稍候…');
      tell('正在合成语音，可随时停止等待。');
      const result = await command('companion.voice.synthesize', {
        requestId: job.requestId,
        ...reference
      });
      if (speech !== job || job.cancelled || !current(owner)) return;
      void refreshStatus();
      if (
        result.mimeType !== 'audio/wav' ||
        typeof result.audioBase64 !== 'string' ||
        result.audioBase64.length > Math.ceil(MAX_BYTES / 3) * 4
      )
        throw Error('合成音频格式不完整，未播放。');
      const binary = atob(result.audioBase64),
        bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      job.url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
      job.audio = new Audio(job.url);
      const ended = new Promise((resolve) => {
        job.finished = resolve;
      });
      const finish = () => {
        if (speech === job) {
          job.finished('ended');
          stopSpeech();
          tell('');
          dialogTell('语音回复结束。');
        }
      };
      job.audio.onended = finish;
      job.audio.onerror = () => {
        if (speech === job) {
          job.finished('error');
          stopSpeech();
          tell('音频无法播放，请检查输出设备。', true);
          dialogTell('音频无法播放。', true);
        }
      };
      job.timer = setTimeout(() => {
        if (speech === job) {
          job.finished('error');
          stopSpeech();
          tell('播放等待超时，已停止。', true);
        }
      }, 125000);
      try {
        await job.audio.play();
      } catch (error) {
        if (error?.name === 'NotAllowedError')
          throw Object.assign(
            Error('系统未允许播放语音。请在主窗口点击语音通话后重试；这条回复不会自动重新合成。'),
            { code: 'VOICE_PLAYBACK_BLOCKED' }
          );
        throw error;
      }
      if (speech !== job || job.cancelled || !current(owner)) {
        job.audio.pause();
        return;
      }
      if (call && options.callOwner === call) {
        setCallPhase(call, 'speaking', '大肥鱼正在说话');
        const timing = call.timing;
        if (timing) {
          const value = {
            recognitionMs: timing.recognitionMs,
            modelMs: timing.modelMs,
            voiceReadyMs: Date.now() - timing.voiceStartedAt,
            afterSpeechMs: Date.now() - timing.startedAt
          };
          recentCallTimings.push(value);
          if (recentCallTimings.length > 20) recentCallTimings.shift();
          global.dispatchEvent(new CustomEvent('sj-voice-turn-timing', { detail: { ...value } }));
        }
      }
      const envelope = result.envelope,
        animate = () => {
          if (speech !== job || !current(owner)) {
            if (speech === job) stopSpeech();
            return;
          }
          const index = Math.floor((job.audio.currentTime * 1000) / (envelope?.stepMs || 40));
          emit(job.audio.paused ? 0 : envelope?.values?.[index] || 0, 'speaking');
          job.frame = requestAnimationFrame(animate);
        };
      animate();
      const managed =
        result.payer === 'developer' ||
        ['reignix-managed', 'breeze-managed'].includes(result.engine);
      const identity =
        managed || result.approvedVoice ? '大肥鱼机灵版' : result.voiceName || '所配置音色';
      const payment =
        result.payer === 'user'
          ? ' · 使用你的 Breeze 额度'
          : result.payer === 'developer'
            ? ' · 今日免费对话语音'
            : '';
      const delivery =
        result.deliveryMode === 'notification' ? ' · 详细内容保留为文字，只播放简短提示' : '';
      tell(`正在回复 · ${identity}${payment}${delivery}`);
      dialogTell(
        `正在回复 · ${identity}${payment}${delivery}${result.fallback ? '（离线备用，非大肥鱼机灵版）' : ''}`
      );
      if (call && options.callOwner === call) updateCall(`正在回复 · ${identity}${payment}`);
      if (options.waitForEnd) {
        const outcome = await ended;
        if (outcome === 'error') throw Error('语音播放未完成，请检查输出设备后重新通话。');
        return outcome;
      }
    } catch (e) {
      if (job?.cancelled) return 'stopped';
      if (!job || current(job.owner)) {
        tell(e.message, true);
        dialogTell(e.message, true);
        if (e.code === 'VOICE_DAILY_LIMIT') void refreshStatus();
      }
      if (speech === job) stopSpeech();
      if (options.waitForEnd) throw e;
    }
  }
  function inputChanged(event) {
    if (event.target?.id === 'assistant-input') draftVersion++;
  }
  function callCurrent(session, turn = session.turn) {
    return (
      call === session &&
      !session.cancelled &&
      session.turn === turn &&
      current(session.owner) &&
      global.SJAccess?.canUse?.() === true
    );
  }
  function updateCall(label, text) {
    if (!callPanel) return;
    callPanel.querySelector('[data-call-status]').textContent = voicePublicNotice(label);
    if (text !== undefined) callPanel.querySelector('[data-call-transcript]').textContent = text;
    const active = !!call;
    callPanel.querySelector('[data-call-mute]').disabled = !active;
    callPanel.querySelector('[data-call-mute]').textContent = call?.muted ? '恢复麦克风' : '静音';
    callPanel
      .querySelector('[data-call-mute]')
      .setAttribute('aria-pressed', String(call?.muted === true));
    callPanel.querySelector('[data-call-interrupt]').disabled =
      !active || !['synthesizing', 'speaking'].includes(call.phase);
    callPanel.querySelector('[data-call-hangup]').textContent = active ? '挂断' : '关闭';
  }
  function createCallPanel() {
    if (callPanel) return;
    callPanel = document.createElement('dialog');
    callPanel.className = 'companion-call-dialog';
    callPanel.setAttribute('aria-label', '与创作助手语音通话');
    callPanel.innerHTML =
      '<header><h2>大肥鱼 · 语音通话</h2></header><div class="call-orb" aria-hidden="true">◖ ∣∣∣ ◗</div><strong data-call-status role="status" aria-live="polite"></strong><p data-call-transcript></p><p class="call-explanation">说完自动发送，回复后继续听。使用当前对话模型与语音额度。</p><div class="call-actions"></div>';
    const mute = button(
      '静音',
      () => {
        if (!call) return;
        const session = call;
        session.muted = !session.muted;
        if (session.muted && mic?.callOwner === session) {
          const job = mic;
          job.cancelled = true;
          job.complete(null);
          cancelRequest(job);
          try {
            job.recorder?.stop();
          } catch {}
          clearMic(job);
        }
        session.wake?.();
        updateCall(session.muted ? '麦克风已静音' : '准备继续听');
      },
      true
    );
    mute.dataset.callMute = '';
    const interrupt = button(
      '打断回复',
      () => {
        if (!call || !['synthesizing', 'speaking'].includes(call.phase)) return;
        stopSpeech();
        updateCall(call.muted ? '麦克风已静音' : '你说，我在听');
      },
      true
    );
    interrupt.dataset.callInterrupt = '';
    const hangup = button(
      '挂断',
      () => {
        stop();
        callPanel.close();
        tell('');
      },
      true
    );
    hangup.dataset.callHangup = '';
    callPanel.querySelector('.call-actions').append(mute, interrupt, hangup);
    callPanel.addEventListener('close', () => {
      if (call) stop();
    });
    document.body.append(callPanel);
  }
  function setCallPhase(session, phase, label, text) {
    if (call !== session) return;
    session.phase = phase;
    callPanel.dataset.phase = phase;
    updateCall(label, text);
  }
  function callDelay(session, milliseconds) {
    return new Promise((resolve) => {
      session.wake = () => {
        clearTimeout(session.timer);
        session.wake = null;
        resolve();
      };
      session.timer = setTimeout(session.wake, milliseconds);
    });
  }
  async function captureCallTurn(session) {
    permitted();
    if (
      !navigator.mediaDevices?.getUserMedia ||
      !global.MediaRecorder ||
      !(global.AudioContext || global.webkitAudioContext)
    )
      throw Error('当前环境不支持持续语音通话，请在 REIGNIX 桌面主窗口使用。');
    const turn = session.turn,
      mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find(
        (type) => MediaRecorder.isTypeSupported(type)
      );
    if (!mime) throw Error('当前设备没有可用的录音编码器。');
    let resolveCapture, rejectCapture;
    const captured = new Promise((resolve, reject) => {
      resolveCapture = resolve;
      rejectCapture = reject;
    });
    const job = {
      owner: session.owner,
      callOwner: session,
      phase: 'requesting',
      chunks: [],
      bytes: 0,
      cancelled: false,
      complete: resolveCapture
    };
    mic = job;
    setCallPhase(session, 'listening', '正在连接麦克风…');
    try {
      job.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false
      });
      if (job.cancelled || !callCurrent(session, turn) || session.muted) {
        stopTracks(job);
        return null;
      }
      const context = new (global.AudioContext || global.webkitAudioContext)();
      job.context = context;
      await context.resume?.();
      const source = context.createMediaStreamSource(job.stream),
        analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Float32Array(512);
      const recorder = new MediaRecorder(job.stream, { mimeType: mime, audioBitsPerSecond: 64000 });
      job.recorder = recorder;
      let voiced = 0,
        silent = 0,
        samples = 0,
        finished = false;
      const finish = () => {
        if (finished || recorder.state !== 'recording') return;
        finished = true;
        job.phase = 'stopping';
        clearInterval(job.meter);
        recorder.stop();
        stopTracks(job);
      };
      recorder.ondataavailable = (event) => {
        if (!job.cancelled && event.data?.size) {
          job.bytes += event.data.size;
          if (job.bytes > MAX_BYTES) {
            job.cancelled = true;
            finish();
            rejectCapture(Error('录音超过限制，通话已停止。'));
          } else job.chunks.push(event.data);
        }
      };
      recorder.onerror = () => {
        rejectCapture(Error('麦克风录音中断，请检查设备后重新通话。'));
      };
      recorder.onstop = () => {
        if (!job.cancelled && callCurrent(session, turn))
          resolveCapture(
            voiced >= 4 ? new Blob(job.chunks, { type: recorder.mimeType || mime }) : null
          );
        else resolveCapture(null);
      };
      for (const track of job.stream.getTracks())
        track.onended = () => {
          if (job.phase === 'recording') rejectCapture(Error('麦克风已断开，通话已停止。'));
        };
      recorder.start(200);
      job.phase = 'recording';
      setCallPhase(session, 'listening', '你说，我在听');
      // 50 ms frames: require 200 ms of speech and 900 ms of trailing silence.
      job.meter = setInterval(() => {
        if (job.cancelled || !callCurrent(session, turn)) {
          resolveCapture(null);
          return;
        }
        analyser.getFloatTimeDomainData(data);
        const rms = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);
        samples++;
        if (rms >= 0.015) {
          voiced++;
          silent = 0;
        } else {
          silent++;
          if (voiced < 4) voiced = 0;
        }
        emit(Math.min(1, rms * 6), 'recording');
        if ((voiced >= 4 && silent >= 18) || samples >= 580) finish();
      }, 50);
      const blob = await captured;
      clearInterval(job.meter);
      stopTracks(job);
      await context.close().catch(() => {});
      job.context = null;
      if (!blob || job.cancelled || !callCurrent(session, turn) || session.muted) return null;
      if (!blob.size || blob.size > MAX_BYTES) throw Error('录音没有有效内容，请重试。');
      session.timing = { startedAt: Date.now() };
      job.phase = 'transcribing';
      setCallPhase(session, 'transcribing', '听到了，正在辨认…');
      const audioBase64 = await encode(blob);
      if (!callCurrent(session, turn) || job.cancelled) return null;
      job.requestId = id();
      const result = await command('companion.voice.transcribe', {
        requestId: job.requestId,
        audioBase64,
        mimeType: blob.type
      });
      if (!callCurrent(session, turn) || session.muted || job.cancelled) return null;
      session.timing.recognitionMs = Date.now() - session.timing.startedAt;
      const text = typeof result?.text === 'string' ? result.text.trim() : '';
      if (!text) throw Error('没有识别到清楚的话语，请重新开始通话。');
      return text;
    } catch (error) {
      if (job.cancelled || !callCurrent(session, turn)) return null;
      throw error;
    } finally {
      job.phase = 'closed';
      clearMic(job);
      if (job.recorder?.state === 'recording') {
        job.cancelled = true;
        try {
          job.recorder.stop();
        } catch {}
      }
    }
  }
  async function callReply(session, text) {
    const turn = session.turn,
      binding = scopeBinding(session.owner.scope);
    if (!callCurrent(session, turn)) return;
    setCallPhase(session, 'thinking', '正在想怎么回答你…', '你：' + text);
    if (typeof flushPending === 'function') await flushPending();
    if (!callCurrent(session, turn)) return;
    const modelStartedAt = Date.now();
    const run = await command('assistant.chat.start', {
      ...binding,
      providerId: session.providerId,
      message: text,
      conversationMode: 'voice_call'
    });
    if (!run?.id) throw Error('助手没有返回本轮任务编号；未自动重发。');
    if (!callCurrent(session, turn)) {
      if (session.owner.account === account())
        void command('assistant.chat.cancel', { id: run.id }).catch(() => {});
      return;
    }
    session.runId = run.id;
    if (typeof refreshAssistant === 'function') void refreshAssistant().catch(() => {});
    const deadline = Date.now() + 10 * 60000;
    while (callCurrent(session, turn)) {
      const chat = await command('assistant.chat.get', { ...binding, runId: run.id });
      if (!callCurrent(session, turn)) return;
      const own = (chat.runs || []).find((item) => item.id === run.id);
      if (!own) throw Error('当前语音任务记录不可用，未采用其他对话回复。');
      if (['failed', 'cancelled', 'interrupted'].includes(own.status))
        throw Error(
          (typeof own.error === 'string' ? own.error : own.error?.message) ||
            '本轮助手未完成，通话已停止。'
        );
      if (own.status === 'complete') {
        session.runId = null;
        const message = [...(chat.messages || [])]
          .reverse()
          .find(
            (item) =>
              item.runId === run.id &&
              item.role === 'assistant' &&
              item.accountId === 'user:' + session.owner.account &&
              item.incomplete !== true &&
              item.adoptable !== false
          );
        if (!message?.id) throw Error('本轮没有完整的助手回复，未播放其他历史消息。');
        if (typeof refreshAssistant === 'function') void refreshAssistant().catch(() => {});
        session.timing.modelMs = Date.now() - modelStartedAt;
        session.timing.voiceStartedAt = Date.now();
        setCallPhase(
          session,
          'synthesizing',
          '想好了，马上说给你听…',
          '大肥鱼：' + message.content
        );
        await speak(
          { messageId: message.id, ...binding },
          { waitForEnd: true, callOwner: session }
        );
        return;
      }
      if (Date.now() >= deadline) throw Error('等待助手回复超时，已停止；不会自动重发这句话。');
      await callDelay(session, 350);
    }
  }
  async function startCall() {
    if (disposed) return;
    if (call) {
      if (callPanel && !callPanel.open) callPanel.showModal();
      return;
    }
    let session;
    try {
      checkScope();
      permitted();
      const startingAccount = account();
      await global.SJAssistantSession?.ensure?.();
      if (startingAccount !== account()) return;
      checkScope();
      if (
        dialog?.open &&
        dialog.isConnected !== false &&
        (!settingsReady || settingsDirty || settingsSaving)
      )
        throw Error('请先保存当前语音设置，再开始通话。');
      const providerId = $('#assistant-provider')?.value;
      if (!providerId) throw Error('请先在模型设置中选择创作助手的对话模型。');
      if (
        (typeof assistantSubmitting !== 'undefined' && assistantSubmitting) ||
        (typeof assistantRun !== 'undefined' &&
          ['queued', 'running'].includes(assistantRun?.status))
      )
        throw Error('助手正在处理当前任务，请等它完成或先停止，再开始通话。');
      stop();
      tell('');
      createCallPanel();
      if (!callPanel.open) callPanel.showModal();
      session = {
        owner: snapshot(),
        providerId,
        turn: 0,
        muted: false,
        cancelled: false,
        phase: 'connecting',
        runId: null
      };
      call = session;
      updateCall('准备通话…', '');
      while (callCurrent(session)) {
        if (session.muted) {
          setCallPhase(session, 'muted', '麦克风已静音');
          await callDelay(session, 1000);
          continue;
        }
        const text = await captureCallTurn(session);
        if (!callCurrent(session)) return;
        if (!text) {
          await callDelay(session, 150);
          continue;
        }
        await callReply(session, text);
        if (callCurrent(session)) {
          session.turn++;
          await callDelay(session, 300);
        }
      }
    } catch (e) {
      if (!session || call === session) {
        stop();
        const message =
          e.name === 'NotAllowedError'
            ? '麦克风未获授权，请在系统设置允许后再开始通话。'
            : e.message || '语音通话未接通。';
        updateCall(message);
        tell(message, true);
      }
    } finally {
      if (session && call === session) stop();
    }
  }
  function visibilityChanged(event) {
    if (event.detail?.expanded === false) {
      stop();
      void refreshStatus();
    }
  }
  function mount() {
    if (disposed || toolbar) return;
    const composer = $('#assistant-rail .assistant-composer');
    if (!composer) return;
    toolbar = document.createElement('div');
    toolbar.className = 'companion-voice-toolbar';
    const callButton = button('语音通话', () => void startCall());
    callButton.id = 'companion-voice-call';
    callButton.title = '与当前助手语音通话';
    callButton.setAttribute('aria-label', '开始语音通话');
    callButton.innerHTML =
      '<svg class="voice-call-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7.3 3.5H4.9a1.4 1.4 0 0 0-1.4 1.6 17.4 17.4 0 0 0 15.4 15.4 1.4 1.4 0 0 0 1.6-1.4v-2.4a1.3 1.3 0 0 0-1-1.3l-2.7-.6a1.3 1.3 0 0 0-1.2.4l-1.2 1.3a13.5 13.5 0 0 1-6.9-6.9l1.3-1.2a1.3 1.3 0 0 0 .4-1.2l-.6-2.7a1.3 1.3 0 0 0-1.3-1Z"/><path d="M14.5 3.8a7.3 7.3 0 0 1 5.7 5.7M14.5 7.5a3.6 3.6 0 0 1 2 2"/></svg><span>语音通话</span>';
    toolbar.append(callButton);
    feedback = document.createElement('p');
    feedback.className = 'companion-voice-feedback';
    feedback.id = 'companion-voice-feedback';
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    insertBox = document.createElement('div');
    insertBox.className = 'companion-voice-pending';
    insertBox.hidden = true;
    composer.append(toolbar, feedback, insertBox);
    tell('');
  }
  function dispose() {
    if (disposed) return;
    invalidate('');
    disposed = true;
    clearInterval(watcher);
    observer.disconnect();
    global.removeEventListener('sj-assistant-session-changed', checkScope);
    global.removeEventListener('sj-access-changed', accessChanged);
    global.removeEventListener('sj-assistant-visibility', visibilityChanged);
    global.removeEventListener('pagehide', dispose);
    document.removeEventListener('input', inputChanged);
    document.removeEventListener('change', checkScope);
    toolbar?.remove();
    feedback?.remove();
    insertBox?.remove();
    dialog?.remove();
    callPanel?.remove();
  }
  global.addEventListener('sj-assistant-session-changed', checkScope);
  global.addEventListener('sj-access-changed', accessChanged);
  global.addEventListener('sj-assistant-visibility', visibilityChanged);
  global.addEventListener('pagehide', dispose);
  document.addEventListener('input', inputChanged);
  document.addEventListener('change', checkScope);
  const observer = new MutationObserver(() => {
    mount();
    checkScope();
    if (inlineSettings && dialog?.open && dialog.isConnected === false) {
      settingsTicket++;
      dialog.open = false;
      settingsReady = false;
      settingsDirty = false;
      settingsSaving = false;
      dialog.querySelector('[data-voice-key]').value = '';
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const watcher = setInterval(() => {
    checkScope();
    if (quota && Date.now() - lastQuotaRefresh > 60000) void refreshStatus();
  }, 150);
  mount();
  global.SJVoice = Object.freeze({
    open,
    start,
    stop,
    dispose,
    speak,
    readReply,
    refreshStatus,
    startCall,
    renderSettings: (container) => open(container),
    callTimings: () => recentCallTimings.map((value) => ({ ...value }))
  });
})(window);
