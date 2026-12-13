/** REIGNIX 桌宠 2.1 — 大肥鱼原声语音（Breeze 机灵版语音包）+ 轻柔互动音效 + 实时口型包络引擎。
 *
 * - 语音包由软件自带托管声音模型「大肥鱼 · 机灵版」一次性预合成并内置于 `/pet-assets/dafeiyu/voice/*.mp3`，
 *   零延迟、零日常额度消耗、离线可用，且实时驱动角色口型同步；
 * - 轻微拟真 Foley 音效（敲键盘、气球爆破、烟花绽放、弹壁缓冲、未配音自定义台词冒泡音）走零依赖 Web Audio 合成。
 */

const VOICE_BASE = '/pet-assets/dafeiyu/voice';

const VOICE_BY_TEXT = Object.freeze({
  '哎呀，别突然戳人家啦！': 'click_shy_1',
  '唔，脸都有点热了。': 'click_shy_2',
  '嗨，我在呢，随时听你召唤！': 'click_wave_1',
  '大肥鱼报道，陪你一起码字！': 'click_wave_2',
  '嘿咻，给你加个爆更祝福！': 'click_jump_1',
  '活力满格，今天一定顺顺利利！': 'click_jump_2',
  '哇呀，拎太高啦，轻点轻点！': 'drag_1',
  '安全着陆，稳稳落回桌面啦！': 'land_1',
  '哒哒哒，我也在帮你一起赶稿！': 'act_typing',
  '干饭时间到，你也别忘按时吃饭呀。': 'act_rice',
  '吹个大大的灵感气球，小心要破啦！': 'act_balloon',
  '放个小烟花，给你打打气！': 'act_firework',
  '咚咚锵，卡文退散，爆款上门！': 'act_lion',
  '这一章打算写到哪儿？': 'chatter_1',
  '卡文了？不如先把冲突往前推一拍。': 'chatter_2',
  '大肥鱼在旁边守着你呢，安心写！': 'chatter_3',
  '喝口温水，肩膀放松一下呀。': 'chatter_4',
  '我是大肥鱼，不是胖，是灵气饱满！': 'chatter_5',
  '搞定啦，快打开看看合不合心意！': 'phase_success',
  '有新进展等你确认一下哦。': 'phase_waiting'
});

const VOICE_BY_KIND = Object.freeze({
  shy: Object.freeze(['click_shy_1', 'click_shy_2']),
  wave: Object.freeze(['click_wave_1', 'click_wave_2']),
  jump: Object.freeze(['click_jump_1', 'click_jump_2']),
  drag: Object.freeze(['drag_1']),
  land: Object.freeze(['land_1']),
  typing: Object.freeze(['act_typing']),
  rice: Object.freeze(['act_rice']),
  balloon: Object.freeze(['act_balloon']),
  firework: Object.freeze(['act_firework']),
  lion: Object.freeze(['act_lion']),
  success: Object.freeze(['phase_success']),
  waiting: Object.freeze(['phase_waiting']),
  chatter: Object.freeze(['chatter_1', 'chatter_2', 'chatter_3', 'chatter_4', 'chatter_5'])
});

function clamp(value, min, max) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : min;
}

export function createPetAudio({
  getSettings = () => ({}),
  onAudioLevel = () => {},
  voiceBase = VOICE_BASE
} = {}) {
  let ctx = null;
  let lastTypingAt = 0;
  let currentVoice = null;
  let voiceMeterRaf = 0;
  let voiceCursor = 0;
  let disposed = false;

  function ensureContext() {
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!ctx) ctx = new AudioContextClass();
    if (ctx.state === 'suspended') {
      try {
        const res = ctx.resume();
        if (res && typeof res.catch === 'function') res.catch(() => {});
      } catch {}
    }
    return ctx;
  }

  function resolveVolume(options = {}) {
    const settings = getSettings() || {};
    const clickSound = settings.clickSound || settings;
    if (!options.force && clickSound && clickSound.enabled === false) return 0;
    const raw =
      options.volumeOverride !== undefined
        ? options.volumeOverride
        : clickSound && clickSound.volume !== undefined
          ? clickSound.volume
          : 0.6;
    return clamp(raw, 0, 1);
  }

  function tone(audio, { type = 'sine', from, to, start, duration, gain }) {
    const osc = audio.createOscillator();
    const env = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, from), start);
    if (to && to !== from) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, to), start + duration * 0.85);
    }
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(
      Math.max(0.0005, gain),
      start + Math.min(0.014, duration * 0.25)
    );
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(env);
    env.connect(audio.destination);
    osc.start(start);
    osc.stop(start + duration + 0.02);
  }

  function softNoise(audio, { start, duration, gain, filterFreq = 1200 }) {
    const sampleRate = audio.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * duration));
    const buffer = audio.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const src = audio.createBufferSource();
    src.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, start);
    filter.Q.setValueAtTime(1.4, start);
    const env = audio.createGain();
    env.gain.setValueAtTime(Math.max(0.0005, gain), start);
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    src.connect(filter);
    filter.connect(env);
    env.connect(audio.destination);
    src.start(start);
    src.stop(start + duration + 0.01);
  }

  function stopVoice() {
    if (voiceMeterRaf) {
      cancelAnimationFrame(voiceMeterRaf);
      voiceMeterRaf = 0;
    }
    const active = currentVoice;
    currentVoice = null;
    if (active) {
      active.stopped = true;
      try {
        active.audio.pause();
        active.audio.currentTime = 0;
      } catch {}
      try {
        active.source?.disconnect?.();
        active.analyser?.disconnect?.();
      } catch {}
    }
    try {
      onAudioLevel(0);
    } catch {}
  }

  function playVoiceClip(clipId, options = {}) {
    if (disposed || !clipId || typeof Audio !== 'function') return false;
    const vol = resolveVolume(options);
    if (vol <= 0.005) return false;
    try {
      stopVoice();
      const url = `${voiceBase.replace(/\/+$/, '')}/${clipId}.mp3`;
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.volume = clamp(vol * 0.92, 0.05, 1);
      const job = { audio, clipId, stopped: false, source: null, analyser: null };
      currentVoice = job;

      const audioCtx = ensureContext();
      let data = null;
      if (audioCtx && typeof audioCtx.createMediaElementSource === 'function') {
        try {
          const source = audioCtx.createMediaElementSource(audio);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          analyser.connect(audioCtx.destination);
          job.source = source;
          job.analyser = analyser;
          data = new Float32Array(analyser.fftSize);
        } catch {
          job.source = null;
          job.analyser = null;
        }
      }

      const meter = () => {
        if (disposed || job.stopped || currentVoice !== job) return;
        if (audio.paused || audio.ended) {
          onAudioLevel(0);
          return;
        }
        if (job.analyser && data) {
          job.analyser.getFloatTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
          const rms = Math.sqrt(sum / data.length);
          onAudioLevel(clamp(rms * 5.2, 0, 1));
        } else {
          // 降级平滑包络驱动口型
          const t = audio.currentTime || 0;
          onAudioLevel(clamp(0.28 + 0.48 * Math.abs(Math.sin(t * 14)), 0, 1));
        }
        voiceMeterRaf = requestAnimationFrame(meter);
      };

      const done = () => {
        if (currentVoice === job) stopVoice();
      };
      audio.onended = done;
      audio.onerror = done;

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (!disposed && !job.stopped && currentVoice === job) {
              voiceMeterRaf = requestAnimationFrame(meter);
            }
          })
          .catch(() => {
            if (currentVoice === job) stopVoice();
          });
      } else {
        voiceMeterRaf = requestAnimationFrame(meter);
      }
      return true;
    } catch {
      return false;
    }
  }

  function hasVoiceForText(text) {
    const key = String(text == null ? '' : text).trim();
    return Object.prototype.hasOwnProperty.call(VOICE_BY_TEXT, key);
  }

  function speakText(text, options = {}) {
    const key = String(text == null ? '' : text).trim();
    const clipId = VOICE_BY_TEXT[key];
    if (clipId && playVoiceClip(clipId, options)) return true;
    play('chatter', options);
    return false;
  }

  function unlock() {
    try {
      ensureContext();
    } catch {}
  }

  function play(kind = 'wave', options = {}) {
    try {
      const baseVol = resolveVolume(options);
      if (baseVol <= 0.005) return false;
      const name = String(kind || 'wave');

      // 明确请求人声（或点击冷却兜底）时优先播放大肥鱼机灵版原声
      if (options.voice === true && VOICE_BY_KIND[name]?.length) {
        const list = VOICE_BY_KIND[name];
        const clipId = list[voiceCursor++ % list.length];
        if (playVoiceClip(clipId, options)) return true;
      }

      const audio = ensureContext();
      if (!audio) return false;
      const now = audio.currentTime + 0.004;
      const v = baseVol * 0.2;

      switch (name) {
        case 'shy':
          tone(audio, {
            type: 'sine',
            from: 659,
            to: 880,
            start: now,
            duration: 0.085,
            gain: v * 0.8
          });
          tone(audio, {
            type: 'triangle',
            from: 880,
            to: 784,
            start: now + 0.075,
            duration: 0.11,
            gain: v * 0.68
          });
          break;
        case 'jump':
          tone(audio, {
            type: 'triangle',
            from: 392,
            to: 587,
            start: now,
            duration: 0.09,
            gain: v * 0.85
          });
          tone(audio, {
            type: 'sine',
            from: 587,
            to: 784,
            start: now + 0.06,
            duration: 0.12,
            gain: v * 0.78
          });
          break;
        case 'drag':
          tone(audio, {
            type: 'sine',
            from: 460,
            to: 820,
            start: now,
            duration: 0.1,
            gain: v * 0.72
          });
          break;
        case 'bounce':
          tone(audio, {
            type: 'sine',
            from: 340,
            to: 210,
            start: now,
            duration: 0.075,
            gain: v * 0.52
          });
          break;
        case 'land':
          tone(audio, {
            type: 'sine',
            from: 250,
            to: 115,
            start: now,
            duration: 0.11,
            gain: v * 0.75
          });
          tone(audio, {
            type: 'triangle',
            from: 320,
            to: 420,
            start: now + 0.055,
            duration: 0.07,
            gain: v * 0.36
          });
          break;
        case 'chatter':
          tone(audio, {
            type: 'sine',
            from: 660,
            to: 1020,
            start: now,
            duration: 0.075,
            gain: v * 0.4
          });
          break;
        case 'typing': {
          const stamp = Date.now();
          if (stamp - lastTypingAt < 280) return false;
          lastTypingAt = stamp;
          tone(audio, {
            type: 'triangle',
            from: 540,
            to: 320,
            start: now,
            duration: 0.028,
            gain: v * 0.3
          });
          tone(audio, {
            type: 'triangle',
            from: 680,
            to: 410,
            start: now + 0.065,
            duration: 0.028,
            gain: v * 0.25
          });
          break;
        }
        case 'rice':
          tone(audio, {
            type: 'sine',
            from: 420,
            to: 540,
            start: now,
            duration: 0.055,
            gain: v * 0.42
          });
          tone(audio, {
            type: 'sine',
            from: 460,
            to: 620,
            start: now + 0.12,
            duration: 0.055,
            gain: v * 0.42
          });
          break;
        case 'balloon':
          softNoise(audio, { start: now, duration: 0.06, gain: v * 0.52, filterFreq: 1600 });
          tone(audio, {
            type: 'sine',
            from: 580,
            to: 210,
            start: now,
            duration: 0.07,
            gain: v * 0.68
          });
          tone(audio, {
            type: 'sine',
            from: 1180,
            to: 1480,
            start: now + 0.04,
            duration: 0.08,
            gain: v * 0.35
          });
          break;
        case 'firework':
          tone(audio, {
            type: 'sine',
            from: 784,
            to: 1046,
            start: now,
            duration: 0.09,
            gain: v * 0.48
          });
          softNoise(audio, { start: now + 0.07, duration: 0.16, gain: v * 0.38, filterFreq: 2600 });
          tone(audio, {
            type: 'triangle',
            from: 1175,
            to: 1568,
            start: now + 0.09,
            duration: 0.14,
            gain: v * 0.5
          });
          break;
        case 'lion':
          tone(audio, {
            type: 'sine',
            from: 190,
            to: 95,
            start: now,
            duration: 0.09,
            gain: v * 0.72
          });
          tone(audio, {
            type: 'sine',
            from: 210,
            to: 105,
            start: now + 0.11,
            duration: 0.09,
            gain: v * 0.62
          });
          tone(audio, {
            type: 'triangle',
            from: 880,
            to: 1175,
            start: now + 0.14,
            duration: 0.11,
            gain: v * 0.46
          });
          break;
        case 'success':
          tone(audio, {
            type: 'sine',
            from: 523,
            to: 523,
            start: now,
            duration: 0.09,
            gain: v * 0.6
          });
          tone(audio, {
            type: 'sine',
            from: 659,
            to: 659,
            start: now + 0.085,
            duration: 0.09,
            gain: v * 0.64
          });
          tone(audio, {
            type: 'triangle',
            from: 784,
            to: 1046,
            start: now + 0.17,
            duration: 0.18,
            gain: v * 0.7
          });
          break;
        case 'error':
          tone(audio, {
            type: 'sine',
            from: 520,
            to: 440,
            start: now,
            duration: 0.11,
            gain: v * 0.58
          });
          tone(audio, {
            type: 'sine',
            from: 420,
            to: 330,
            start: now + 0.11,
            duration: 0.15,
            gain: v * 0.54
          });
          break;
        case 'wave':
        case 'click':
        default:
          tone(audio, {
            type: 'sine',
            from: 988,
            to: 1046,
            start: now,
            duration: 0.075,
            gain: v * 0.72
          });
          tone(audio, {
            type: 'triangle',
            from: 1318,
            to: 1480,
            start: now + 0.065,
            duration: 0.11,
            gain: v * 0.64
          });
          break;
      }
      return true;
    } catch {
      return false;
    }
  }

  function dispose() {
    disposed = true;
    stopVoice();
    if (ctx && typeof ctx.close === 'function') {
      try {
        void ctx.close().catch(() => {});
      } catch {}
    }
    ctx = null;
  }

  return { unlock, play, speakText, stopVoice, hasVoiceForText, dispose };
}
