'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { capabilities: apiCapabilities } = require('./video-api-adapters.cjs');
const canvasCli = require('./cli-adapters/dreamina-canvas.cjs');
const { USER_PROFILE: canvasProfileVariable } = canvasCli;

const profiles = {
  vidu: { key: true },
  kling: { config: 'KLING_HOME', login: ['login'], logout: ['logout'] },
  minimax: {
    config: 'MMX_CONFIG_DIR',
    loginTerminal: true,
    login: ['auth', 'login', '--recommend', '--region=cn'],
    logout: ['auth', 'logout']
  },
  arkcli: { key: true, envKey: 'ARK_API_KEY' },
  bailian: { key: true, envKey: 'DASHSCOPE_API_KEY' },
  runninghub: { key: true, envKey: 'RUNNINGHUB_API_KEY' },
  'jimeng-canvas': {
    config: 'DREAMINA_CANVAS_STATE_DIR',
    login: ['auth', 'login', '--no-browser'],
    logout: ['auth', 'logout']
  },
  libtv: { config: 'LIBTV_CONFIG_DIR', login: ['login', 'web'], logout: ['logout'] }
};

const ratios = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
const frameModes = ['text-to-video', 'image-to-video', 'first-last-frame'];
const imageModes = frameModes.slice(0, 2);
const omni = 'multimodal-to-video';
const ownedModelApis = { arkcli: 'ark-video', bailian: 'bailian-video', minimax: 'minimax-video' };

function viduVideoCapabilities(model) {
  const seedance20 = model === '3.2_a';
  const q4 = model === '3.4';
  const drama = model === 'viduq3.1-drama-std';
  const wan = model === 'viduq2-drama-std';
  const q1 = model === '3.0';
  const q2 = model === '3.1';
  const q2Pro = model === '3.1_pro';
  if (!(seedance20 || q4 || drama || wan || q1 || q2 || q2Pro || model === '3.2')) return null;
  const modes = q4 ? ['image-to-video', omni] : drama ? ['text-to-video', omni] :
    q2Pro ? [omni] : [...frameModes, omni];
  const resolutions = seedance20 ? ['480p', '720p', '1080p', '2k', '4k'] :
    q4 ? ['540p', '720p', '1080p', '2k', '4k'] :
    drama || wan ? ['480p', '720p', '1080p'] : ['1080p'];
  return {
    modes, resolutions,
    minDuration: q1 ? 5 : seedance20 || drama ? 4 : q2 || q2Pro || wan ? 2 : 1,
    maxDuration: q1 ? 5 : q2 || q2Pro ? 8 : seedance20 ? 15 : drama || wan ? 30 : 16,
    ratios: seedance20 || wan ? [...ratios, 'adaptive'] : drama ? ratios.slice(0, 5) : ratios,
    offPeak: !(seedance20 || drama || wan),
    multimodal: seedance20 ? { max: 9, image: 9, video: 3, audio: 3, visualRequired: true } :
      q4 ? { max: 15, image: 15, video: 0, audio: 3 } :
      drama ? { max: 20, image: 9, video: 3, audio: 10 } :
      wan ? { max: 20, image: 10, video: 5, audio: 5 } :
      { max: 19, image: 19, video: q2Pro ? 3 : 0, audio: 0 },
    defaults: { resolution: resolutions.includes('720p') ? '720p' : '1080p', duration: 5 }
  };
}

function videoCapabilities(provider) {
  if (provider.kind !== 'video' || !provider.cliOwner) return null;
  const channel = provider.cliChannelId;
  if (channel === 'vidu') return viduVideoCapabilities(provider.model);
  if (channel === 'jimeng-canvas') return canvasCli.videoCapabilities(provider.model);
  if (channel === 'runninghub')
    return {
      modes: imageModes,
      resolutions: ['1080p'],
      minDuration: 3,
      maxDuration: 15,
      ratios: ['16:9', '9:16', '1:1'],
      defaults: { resolution: '1080p', duration: 5 }
    };
  const protocol = ownedModelApis[channel];
  if (protocol && (channel !== 'minimax' || provider.model === 'MiniMax-H3')) {
    const spec = apiCapabilities({ ...provider, protocol });
    if (channel === 'bailian')
      return {
        ...spec,
        resolutions: ['720p', '1080p'],
        defaults: { ...spec.defaults, resolution: '720p' }
      };
    return spec;
  }
  if (!['jimeng', 'kling', 'libtv'].includes(channel)) return null;
  const vip = provider.model === 'seedance2.0_vip';
  const v25 = provider.model === 'seedance2.5';
  const resolutions =
    channel === 'jimeng'
      ? vip
        ? ['720p', '1080p', '4k']
        : v25
          ? ['480p', '720p', '1080p']
          : ['720p']
      : ['720p', '1080p'];
  return {
    modes: channel === 'jimeng' ? frameModes : imageModes,
    resolutions,
    minDuration: channel === 'kling' ? 3 : 4,
    maxDuration: v25 ? 30 : 15,
    ratios,
    defaults: { resolution: '720p', duration: 5 }
  };
}

function profileFor(channel, kind) {
  if (kind !== 'video' && channel !== 'vidu') return null;
  return Object.hasOwn(profiles, channel) ? profiles[channel] : null;
}

function environmentFor(root, owner, channel, secret, baseUrl) {
  const profile = profileFor(channel, 'video');
  if (!profile || !/^[a-f0-9]{64}$/.test(owner))
    throw Object.assign(new Error('请先登录当前 REIGNIX 账号，再配置这个 CLI。'), {
      code: 'LOGIN_REQUIRED'
    });
  if (profile.key && !profile.envKey) return {};
  const directory = path.join(root, 'cli-profiles', owner, channel);
  fs.mkdirSync(directory, { recursive: true });
  if (channel === 'jimeng-canvas') {
    const inherited = Object.fromEntries(
      Object.keys(process.env)
        .filter((name) => /^DREAMINA_CANVAS_/i.test(name))
        .map((name) => [name, null])
    );
    return {
      ...inherited,
      [profile.config]: directory,
      [canvasProfileVariable]: `reignix-${owner}`
    };
  }
  if (profile.config) {
    return {
      [profile.config]: directory,
      ...(channel === 'minimax' ? { MINIMAX_API_KEY: null, MINIMAX_BASE_URL: null } : {}),
      ...(channel === 'libtv'
        ? {
            LIBTV_TOKEN: null,
            LIBTV_ACCESS_KEY: null,
            LIBTV_API_BASE_URL: null,
            LIBTV_LOGIN_WEB_URL: null,
            LIBTV_LOGIN_WEB_PATH: null
          }
        : {})
    };
  }
  const env = { [profile.envKey]: secret || null };
  if (channel === 'arkcli') {
    env.ARK_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3';
    env.ARK_PROFILE = null;
  } else if (channel === 'bailian') {
    env.DASHSCOPE_BASE_URL = baseUrl || null;
    env.BAILIAN_WORKSPACE_ID = null;
  } else if (channel === 'runninghub') {
    env.RH_API_BASE_URL = 'https://www.runninghub.cn/openapi/v2';
  }
  return env;
}

module.exports = { profileFor, environmentFor, videoCapabilities };
