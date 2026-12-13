'use strict';
// Facade for local command-line channels. Adapters stay pure: they describe how
// to call one vendor CLI and how to read its output; this module owns process
// invocation limits, response normalisation and user-facing Chinese errors.
const { run, parseJsonOutput } = require('./cli-process.cjs');
const { channelById } = require('./cli-channel-catalog.cjs');
const { profileFor } = require('./media-cli-profiles.cjs');

const ADAPTERS = {
  pippit: require('./cli-adapters/pippit.cjs'),
  kling: require('./cli-adapters/kling.cjs'),
  minimax: require('./cli-adapters/mmx.cjs'),
  jimeng: require('./cli-adapters/dreamina.cjs'),
  'jimeng-canvas': require('./cli-adapters/dreamina-canvas.cjs'),
  vidu: require('./cli-adapters/vidu.cjs'),
  pixverse: require('./cli-adapters/pixverse.cjs'),
  higgsfield: require('./cli-adapters/higgsfield.cjs'),
  bailian: require('./cli-adapters/bailian.cjs'),
  arkcli: require('./cli-adapters/arkcli.cjs'),
  runninghub: require('./cli-adapters/runninghub.cjs'),
  libtv: require('./cli-adapters/libtv.cjs')
};
const CLI_PROTOCOLS = { 'cli-image': 'image', 'cli-video': 'video' };

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function isCliProtocol(protocol) {
  return (
    typeof protocol === 'string' && Object.prototype.hasOwnProperty.call(CLI_PROTOCOLS, protocol)
  );
}

function channelFor(provider) {
  if (!provider || !isCliProtocol(provider.protocol)) return null;
  return CLI_PROTOCOLS[provider.protocol];
}

function adapterFor(provider) {
  const channelId = provider?.cliChannelId || provider?.vendorId || '';
  const channel = channelById(
    String(channelId)
      .replace(/^cli-/, '')
      .replace(/-(image|video)$/, '')
  );
  const adapter = channel ? ADAPTERS[channel.id] : null;
  if (!adapter) fail('CLI_CHANNEL_UNKNOWN', '该命令行通道尚未接入，请更新软件或重新选择服务商');
  return { channel, adapter };
}

function assertKind(provider, kind) {
  const channelKind = channelFor(provider);
  if (!channelKind) fail('CLI_CHANNEL_UNKNOWN', '不是已支持的命令行通道');
  if (kind && channelKind !== kind) fail('CLI_CHANNEL_KIND', '命令行通道类型与当前生成类别不一致');
  return channelKind;
}

async function invoke(adapter, binary, args, options = {}) {
  let result;
  try {
    result = await run(binary, args, options);
  } catch (error) {
    if (error.code === 'CLI_NOT_INSTALLED')
      fail('CLI_NOT_INSTALLED', `未在本机找到 ${binary}。请先安装该命令行工具并重新打开软件。`);
    fail('CLI_SPAWN_FAILED', `命令行工具启动失败：${error.message}`);
  }
  if (result.timedOut) fail('CLI_TIMEOUT', '命令行工具执行超时；已保留任务编号，不会自动重复下单');
  return result;
}

// Only token-based channels (Vidu) receive the decrypted provider secret, and it
// is passed as a child-process environment variable, never as an argument.
function invokerFor(adapter, channel, { secret, signal, environment } = {}) {
  return (args, options = {}) =>
    invoke(adapter, channel.binary, adapter.argsFor ? adapter.argsFor(args, environment) : args, {
      ...options,
      signal,
      env: { ...options?.env, ...environment, ...(adapter.envFor ? adapter.envFor(secret) : {}) }
    });
}

function requireToken(channel, secret) {
  if (channel.id === 'vidu' && !secret)
    fail('CLI_AUTH_REQUIRED', '请先填写当前账号自己的 Vidu 网页 Token。');
}

function cleanMessage(text, limit = 500) {
  return String(text || '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/[A-Za-z0-9_\-]{24,}/g, '[凭据已隐藏]')
    .trim()
    .slice(0, limit);
}

async function detect(provider, options = {}) {
  const { channel, adapter } = adapterFor(provider);
  const info = await adapter.detect({ invoke: invokerFor(adapter, channel, options) });
  return { channelId: channel.id, binary: channel.binary, ...info };
}

async function auth(provider, options = {}) {
  const { channel, adapter } = adapterFor(provider);
  requireToken(channel, options.secret);
  return adapter.auth({ invoke: invokerFor(adapter, channel, options) });
}

async function credits(provider, options = {}) {
  const { channel, adapter } = adapterFor(provider);
  requireToken(channel, options.secret);
  const value = await adapter.credits({ invoke: invokerFor(adapter, channel, options) });
  return { label: channel.creditLabel, value: value?.value ?? null };
}

async function quote(provider, task, options = {}) {
  const { channel, adapter } = adapterFor(provider);
  requireToken(channel, options.secret);
  if (!adapter.quote) return { value: null, label: channel.creditLabel };
  return adapter.quote({
    provider,
    task,
    invoke: invokerFor(adapter, channel, options)
  });
}

async function models(provider, options = {}) {
  const { channel, adapter } = adapterFor(provider);
  return adapter.models({
    kind: channelFor(provider),
    invoke: invokerFor(adapter, channel, options)
  });
}

// probe powers the settings card: install state, login state, balance and model
// discovery in one call. Partial failures are reported, never thrown away.
async function probe(provider, options = {}) {
  const { channel, adapter } = adapterFor(provider);
  const result = {
    channelId: channel.id,
    name: channel.name,
    binary: channel.binary,
    installed: false,
    version: '',
    loggedIn: false,
    account: '',
    creditLabel: channel.creditLabel,
    credit: null,
    models: [],
    message: ''
  };
  try {
    const info = await detect(provider, options);
    result.installed = !!info.installed;
    result.version = info.version || '';
    if (!result.installed) {
      result.message = `未安装 ${channel.binary}。${channel.windowsNote || ''}${channel.loginHint ? '安装后' + channel.loginHint : ''}`;
      return result;
    }
  } catch (error) {
    result.message = cleanMessage(error.message);
    return result;
  }
  const keyBased = options.scoped && profileFor(channel.id, channelFor(provider))?.envKey;
  if (keyBased) {
    result.credentialConfigured = !!options.secret;
    result.message = options.secret
      ? '已填写个人 API Key，生成权限以实际任务为准。'
      : '请填写当前账号自己的 API Key。';
    const presetId = channel.id === 'arkcli' ? 'ark-video' : channel.id + '-video';
    const preset = require('./video-api-adapters.cjs').PROVIDERS.find(
      (item) => item.id === presetId
    );
    result.models =
      channel.id === 'runninghub' ? (await adapter.models()).models : preset?.models || [];
    return result;
  }
  if (channel.id === 'vidu' && !options.secret) {
    result.message = '请登录 Vidu 创作站，从左下角头像菜单复制「Vidu Token」。';
    return result;
  }
  let state;
  try {
    state = await auth(provider, options);
    result.loggedIn = !!state.loggedIn;
    result.account = state.account || '';
  } catch {
    result.message = '暂时无法确认渠道授权。请重新检测或查看官方说明。';
    return result;
  }
  if (!result.loggedIn) {
    result.message =
      channel.id === 'vidu'
        ? state.message || '请填写当前账号的 Vidu 网页 Token。'
        : '请完成渠道授权，回到软件后检测授权状态。';
    return result;
  }
  if (channel.authOnly) {
    result.credit = { label: channel.creditLabel, value: state.credit ?? null };
    result.message = '即梦账号已授权。请在官方画布继续创作。';
    return result;
  }
  if (['vidu', 'jimeng-canvas'].includes(channel.id))
    result.credit = { label: channel.creditLabel, value: state.credit ?? null };
  else {
    try {
      result.credit = await credits(provider, options);
    } catch {}
  }
  try {
    const list = await models(provider, options);
    result.models = list.models || [];
  } catch {}
  result.message = `${channel.name} 已就绪${result.credit?.value != null ? `，${channel.creditLabel}剩余 ${result.credit.value}` : ''}${result.models.length ? `，可用型号 ${result.models.length} 个` : ''}。`;
  return result;
}

async function prepareCanvas(provider, task, context) {
  assertKind(provider, task.kind);
  const { channel, adapter } = adapterFor(provider);
  if (channel.id !== 'jimeng-canvas') fail('CLI_CHANNEL_UNKNOWN', '请选择即梦画布视频模型。');
  return adapter.prepare({
    provider,
    task,
    refs: context.refs,
    workDir: context.workDir,
    invoke: invokerFor(adapter, channel, context)
  });
}

async function submit(provider, task, context = {}) {
  assertKind(provider, task.kind);
  const { channel, adapter } = adapterFor(provider);
  requireToken(channel, context.secret);
  const response = await adapter.submit({
    provider,
    task,
    refs: Array.isArray(context.refs) ? context.refs : [],
    workDir: context.workDir,
    beforeSend: context.beforeSend,
    invoke: invokerFor(adapter, channel, context)
  });
  if (!response || typeof response !== 'object')
    fail('CLI_INVALID_RESPONSE', '命令行通道没有返回任务信息');
  if (!['processing', 'complete', 'failed'].includes(response.status))
    fail('CLI_INVALID_RESPONSE', '命令行通道返回了无法识别的任务状态');
  if (response.status !== 'complete' && !response.remoteId)
    fail('CLI_RECEIPT_MISSING', '命令行通道没有返回任务编号，不能自动重复提交');
  return response;
}

async function status(provider, remoteId, context = {}) {
  assertKind(provider);
  const { channel, adapter } = adapterFor(provider);
  requireToken(channel, context.secret);
  const response = await adapter.status({
    provider,
    task: context.task,
    remoteId,
    workDir: context.workDir,
    queryRunningHub: context.queryRunningHub,
    invoke: invokerFor(adapter, channel, context)
  });
  if (!response || !['processing', 'complete', 'failed'].includes(response.status))
    return { status: 'processing', remoteId, message: '命令行工具未返回可识别状态，继续等待' };
  return response;
}

async function cancel(provider, remoteId, context = {}) {
  assertKind(provider);
  const { channel, adapter } = adapterFor(provider);
  requireToken(channel, context.secret);
  if (typeof adapter.cancel !== 'function')
    return {
      ok: false,
      message: `${channel.name} 不支持撤销远端任务；已停止本机等待，远端结果仍会保留`
    };
  try {
    return await adapter.cancel({
      provider,
      remoteId,
      invoke: invokerFor(adapter, channel, context)
    });
  } catch (error) {
    return { ok: false, message: cleanMessage(error.message) };
  }
}

module.exports = {
  CLI_PROTOCOLS,
  isCliProtocol,
  channelFor,
  adapterFor,
  detect,
  auth,
  credits,
  quote,
  models,
  probe,
  prepareCanvas,
  submit,
  status,
  cancel,
  invoke,
  parseJsonOutput,
  cleanMessage
};
