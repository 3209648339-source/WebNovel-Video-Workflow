'use strict';
const { profileFor } = require('./media-cli-profiles.cjs');
// Official vendor command-line channels.
// Only vendors that publish a CLI for third-party agents are listed here. Each
// entry consumes the user's own membership credits through that vendor's login;
// REIGNIX stores no vendor credential of its own and never proxies another
// person's subscription.
const CHANNELS = [
  {
    id: 'pippit',
    name: '小云雀 CLI',
    binary: 'pippit-tool-cli',
    docsUrl: 'https://www.xiaoyunque.com/cli',
    capabilities: ['image', 'video'],
    loginHint: '运行 pippit-tool-cli login，在浏览器完成小云雀账号授权',
    creditLabel: '小云雀积分',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame']
    },
    note: '消耗小云雀账号自身的会员积分；CLI 首次需在浏览器登录一次。上传参考素材会先传到小云雀，再提交生成。'
  },
  {
    id: 'kling',
    name: '可灵 CLI',
    binary: 'kling',
    docsUrl: 'https://klingai.com/app/mcp/guide',
    capabilities: ['image', 'video'],
    loginHint: '运行 kling login，在浏览器完成可灵账号授权',
    creditLabel: '可灵灵感值',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video']
    },
    note: '消耗可灵会员灵感值；模型名请先运行 kling who_am_i 查看后填入，比例/分辨率按模型声明生效。'
  },
  {
    id: 'minimax',
    name: '海螺 MiniMax CLI（mmx）',
    binary: 'mmx',
    docsUrl: 'https://platform.minimax.cn/docs/m-plan/minimax-cli.md',
    capabilities: ['image', 'video'],
    loginHint: '运行 mmx auth login，在浏览器完成 MiniMax 账号授权',
    creditLabel: 'MiniMax 订阅额度',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame']
    },
    note: '消耗 MiniMax Token Plan 订阅额度；图片与视频均为同步生成，完成后直接落到本机。'
  },
  {
    id: 'jimeng',
    name: '即梦 CLI',
    binary: 'dreamina',
    docsUrl: 'https://jimeng.jianying.com/cli',
    capabilities: ['image', 'video'],
    loginHint: '运行 dreamina login，在浏览器完成即梦账号授权',
    creditLabel: '即梦积分',
    windowsNote: 'Windows 需要 Git Bash / MSYS 环境安装官方 CLI。',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame']
    },
    note: '消耗即梦账号会员积分；即梦官方 CLI 面向 Agent 使用，支持文生图、图生图、文生视频、图生视频与首尾帧。'
  },
  {
    id: 'vidu',
    name: 'Vidu CLI（网页 Token）',
    binary: 'vidu-cli',
    docsUrl:
      'https://github.com/shengshu-ai/vidu-skills/blob/main/README.zh.md#获取-vidu-api-token',
    keyUrl: 'https://www.vidu.cn/login',
    capabilities: ['image', 'video'],
    credentialType: 'token',
    loginHint: '在设置里填入 Vidu 网页头像菜单复制的 Token',
    creditLabel: 'Vidu 积分',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame', 'multimodal-to-video']
    },
    note: '使用 Vidu 网页账号的 Token 与积分；Token 在本机加密保存，只通过子进程环境变量传给 vidu-cli。'
  },
  {
    id: 'pixverse',
    name: 'PixVerse CLI',
    binary: 'pixverse',
    docsUrl: 'https://app.pixverse.ai/cli',
    capabilities: ['image', 'video'],
    loginHint: '运行 pixverse auth login，在浏览器完成 PixVerse 账号授权',
    creditLabel: 'PixVerse 积分',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video']
    },
    note: '消耗 PixVerse 账号积分；支持幂等键防重复扣费，任务结果会回到作品素材库。'
  },
  {
    id: 'higgsfield',
    name: 'Higgsfield CLI',
    binary: 'higgsfield',
    docsUrl: 'https://higgsfield.ai',
    capabilities: ['image', 'video'],
    loginHint: '运行 higgsfield auth login 并选择工作区后使用',
    creditLabel: 'Higgsfield 积分',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame']
    },
    note: '消耗 Higgsfield 订阅积分；同步等待结果，完成后回到作品素材库。'
  },
  {
    id: 'bailian',
    name: '百炼 CLI（bl）',
    binary: 'bl',
    docsUrl: 'https://bailian.console.aliyun.com/cli',
    capabilities: ['image', 'video'],
    loginHint: '运行 bl auth login，用百炼 API Key 或控制台登录',
    creditLabel: '百炼额度',
    modes: {
      image: ['text-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame']
    },
    note: '使用阿里云百炼的 API Key 与额度；图片走文生图，视频支持文生/图生/首尾帧。'
  },
  {
    id: 'arkcli',
    name: '火山方舟 arkcli',
    binary: 'arkcli',
    docsUrl: 'https://ark.volcengine.com',
    capabilities: ['image', 'video'],
    loginHint: '运行 arkcli auth login 或 arkcli auth login volc-sso',
    creditLabel: '方舟套餐额度',
    modes: {
      image: ['text-to-image', 'image-to-image'],
      video: ['text-to-video', 'image-to-video', 'first-last-frame', 'multimodal-to-video']
    },
    note: '使用当前用户自己的方舟视频推理 API Key。'
  },
  {
    id: 'runninghub',
    name: 'RunningHub CLI（rh）',
    binary: 'rh',
    docsUrl: 'https://github.com/HM-RunningHub/RH_CLI',
    keyUrl: 'https://www.runninghub.cn/',
    windowsNote: '在软件内安装官方 CLI 需要 Python 3.10 或更新版本。',
    capabilities: ['video'],
    creditLabel: 'RunningHub API 余额',
    modes: { video: ['text-to-video', 'image-to-video'] },
    note: '模型 API 使用企业级共享 API Key。'
  },
  {
    id: 'libtv',
    name: 'LibTV CLI',
    binary: 'libtv',
    docsUrl: 'https://liblibai-web-static.liblib.cloud/cli/1.0.2/libtv-cli-skill.zip',
    keyUrl: 'https://www.liblib.tv/zh',
    windowsNote: '可在软件内安装官方 CLI，官方资料包中有手动安装说明。',
    capabilities: ['video'],
    loginHint: '在软件内打开 LibTV 官方登录页，完成当前账号的授权',
    creditLabel: 'LibTV 积分',
    modes: { video: ['text-to-video', 'image-to-video'] },
    note: '使用当前用户的 LibTV 账号和画布项目。'
  },
  {
    id: 'jimeng-canvas',
    name: '即梦画布 CLI',
    binary: 'dreamina-canvas',
    docsUrl: 'https://jimeng.jianying.com/ai-tool/install?from_page=banner',
    keyUrl: 'https://jimeng.jianying.com/ai-tool/home/?createTab=canvas&need_login=true',
    capabilities: ['video'],
    requiresTaskQuote: true,
    modelsManual: false,
    loginHint: '在软件内打开即梦官方授权页，完成当前账号的授权',
    creditLabel: '即梦积分',
    modes: { video: ['text-to-video', 'image-to-video', 'first-last-frame', 'multimodal-to-video'] },
    models: {
      video: [
        { id: 'seedance_pro_fast', name: '即梦 Seedance 1.0 Fast' },
        { id: 'seedance_2.0_mini', name: '即梦 Seedance 2.0 mini' },
        { id: 'seedance_2.0_fast_vip', name: '即梦 Seedance 2.0 Fast VIP' },
        { id: 'seedance_2.0_vip', name: '即梦 Seedance 2.0 VIP' },
        { id: 'seedance_2.5', name: '即梦 Seedance 2.5' },
        { id: 'seedance_2.5_flash', name: '即梦 Seedance 2.5 Flash' },
        { id: 'seedance_2.5_draft', name: '即梦 Seedance 2.5（样片模式）' }
      ]
    },
    note: '使用当前已授权的即梦账号。生成前显示即梦报价，确认后自动取回成片。'
  }
].filter((channel) =>
  [
    'pippit',
    'kling',
    'minimax',
    'jimeng',
    'vidu',
    'pixverse',
    'higgsfield',
    'bailian',
    'arkcli',
    'runninghub',
    'libtv',
    'jimeng-canvas'
  ].includes(channel.id)
);

function channelById(id) {
  return CHANNELS.find((channel) => channel.id === id) || null;
}

// Provider presets are fed into the existing media catalog so credentials,
// defaults and the task lifecycle keep using the same storage.
function providerPresets() {
  const presets = [];
  for (const channel of CHANNELS) {
    for (const kind of channel.capabilities) {
      const profile = profileFor(channel.id, kind);
      presets.push({
        id: `cli-${channel.id}-${kind}`,
        name: `${channel.name} · ${kind === 'image' ? '图片' : '视频'}`,
        kind,
        protocol: kind === 'image' ? 'cli-image' : 'cli-video',
        baseUrl: '',
        modes: channel.modes[kind],
        modelsManual: channel.modelsManual !== false,
        keyOptional: true,
        credentialType: channel.credentialType || (profile?.key ? 'api-key' : 'cli'),
        ...(channel.authOnly ? { authOnly: true } : {}),
        ...(channel.requiresTaskQuote ? { requiresTaskQuote: true } : {}),
        ...(kind === 'video' && channel.id === 'runninghub'
          ? { keyLabel: '企业级共享 API Key' }
          : {}),
        ...(kind === 'video' && channel.id === 'bailian'
          ? { endpointLabel: '工作空间 API 地址' }
          : {}),
        cliChannelId: channel.id,
        models: channel.models?.[kind] || [],
        docsUrl: channel.docsUrl,
        keyUrl: channel.keyUrl || channel.docsUrl,
        note: channel.note
      });
    }
  }
  return presets;
}

module.exports = { CHANNELS, channelById, providerPresets };
