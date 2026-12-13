'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { run, resolveExecutable, managedCliRoot } = require('./cli-process.cjs');
const { channelById } = require('./cli-channel-catalog.cjs');
const { vendorById } = require('./provider-catalog.cjs');
const { profileFor } = require('./media-cli-profiles.cjs');
const { canInstallManagedTool, installManagedTool } = require('./cli-tool-installers.cjs');
const canvasCli = require('./cli-adapters/dreamina-canvas.cjs');

const COMMANDS = [
  'cli.setup.get',
  'cli.setup.install',
  'cli.setup.login',
  'cli.setup.logout',
  'cli.setup.cancel',
  'cli.setup.open'
];
const CODEX = {
  id: 'codex',
  binary: 'codex',
  docsUrl: 'https://learn.chatgpt.com/docs/codex-cli'
};
const PACKAGES = {
  codex: '@openai/codex@0.144.5',
  pippit: '@pippit-dev/cli@1.0.57',
  vidu: 'vidu-cli@0.2.39',
  kling: '@klingai/cli-cn@0.2.4',
  minimax: 'mmx-cli@1.0.29',
  pixverse: 'pixverse@1.4.22',
  higgsfield: '@higgsfield/cli@1.2.2'
};
const LOGIN = {
  pippit: ['login'],
  kling: ['login'],
  minimax: ['auth', 'login'],
  pixverse: ['auth', 'login'],
  higgsfield: ['auth', 'login']
};
// Current Dreamina builds can reuse the system login even with a fresh
// executable, working directory and home paths. Keep the vendor's guide
// accessible without binding that shared login to a REIGNIX account.
const DREAMINA_GUIDE = 'https://jimeng.jianying.com/ai-tool/install';
const DREAMINA_UNAVAILABLE =
  '即梦 CLI 当前使用系统登录，暂时无法按 REIGNIX 账号隔离。可打开官方说明了解使用方式。';
const AUTHORIZE = {
  kling: {
    hosts: /(?:^|\.)(?:klingai\.com|kling\.ai|kuaishou\.com)$/,
    link: /(?:Opening browser for login:|open this URL (?:manually|in your browser):)\s*(https:\/\/[^\s"'<>,]+)(?=[\s"'<>,])/gi,
    callback: 'redirect_uri'
  },
  libtv: {
    hosts: /(?:^|\.)(?:liblib\.tv|libtv\.cn)$/,
    link: /(https:\/\/[^\s"'<>,]+\bcallback_url=[^\s"'<>,]+)(?=[\s"'<>,])/gi,
    callback: 'callback_url',
    autoOpen: true
  }
};

function guideProvider(channel, providerId) {
  if (channel.id === 'codex')
    return providerId === undefined || providerId === 'codex-cli' ? vendorById('codex-cli') : undefined;
  const ids = channel.capabilities.map((kind) => `cli-${channel.id}-${kind}`);
  const id = providerId === undefined && ids.length === 1 ? ids[0] : providerId;
  if (ids.includes(id)) return { id, docsUrl: channel.docsUrl };
}

function verificationUrl(link, rule) {
  try {
    const url = new URL(link);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !rule.hosts.test(url.hostname)
    )
      return '';
    if (rule.callback) {
      const callback = new URL(url.searchParams.get(rule.callback));
      if (
        callback.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname) ||
        callback.username ||
        callback.password ||
        !callback.port
      )
        return '';
    }
    return url.href;
  } catch {
    return '';
  }
}

function failedMessage(activity, result, terminalLogin) {
  const diagnostic = (result?.stderr || result?.stdout || '').slice(0, 8000);
  if (result?.timedOut || /timed out|timeout|超时/i.test(diagnostic))
    return activity === 'login' ? '本次授权超时，请重新打开官方登录页。' : '操作超时，请重试。';
  if (activity === 'logout') return '退出授权未完成，请重新检测账号后重试。';
  if (activity === 'install') return 'CLI 安装未完成，请检查网络或打开官方安装说明。';
  if (/address already in use|EADDRINUSE|could not bind|loopback ports/i.test(diagnostic))
    return '授权回调端口被占用。请关闭其他正在登录的 CLI 窗口，再重新授权。';
  if (/access_denied|authorization denied|授权被拒绝/i.test(diagnostic))
    return '本次授权未获同意。重新打开官方登录页后，请确认允许授权。';
  if (/ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|network|网络/i.test(diagnostic))
    return '暂时无法连接官方授权服务，请检查网络后重试。';
  return terminalLogin
    ? '海螺授权未完成。请重新打开登录终端，并用终端提示的验证码完成授权。'
    : '本次授权未完成。请重新打开官方授权页，按网页提示完成授权。';
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

class ModelCliSetup {
  constructor({
    openExternal,
    execute = run,
    resolve = resolveExecutable,
    toolsRoot = managedCliRoot,
    installTool = installManagedTool,
    providerGuide,
    accountScoped = false,
    getOwner = () => '',
    getEnvironment
  } = {}) {
    this.openExternal = openExternal;
    this.execute = execute;
    this.resolve = resolve;
    this.toolsRoot = toolsRoot;
    this.installTool = installTool;
    this.providerGuide = providerGuide;
    this.accountScoped = accountScoped;
    this.getOwner = getOwner;
    this.getEnvironment = getEnvironment;
    this.jobs = new Map();
  }

  status(channel) {
    const owner = this.getOwner();
    const profile = profileFor(channel.id, 'video');
    const job = (owner && this.jobs.get(owner + ':' + channel.id)) || this.jobs.get(channel.id);
    return {
      channelId: channel.id,
      installed: !!this.resolve(channel.binary),
      canInstall:
        canInstallManagedTool(channel.id, this.resolve) ||
        (!!PACKAGES[channel.id] && !!this.resolve('npm') && !!this.resolve('node')),
      canLogin: this.accountScoped
        ? !!(owner && profile?.login && (!profile.loginTerminal || process.platform === 'win32'))
        : !!LOGIN[channel.id],
      canLogout: this.accountScoped && !!(owner && profile?.logout),
      ...(channel.id === 'jimeng' ? { unavailableReason: DREAMINA_UNAVAILABLE } : {}),
      ...(job
        ? {
            activity: job.activity,
            state: job.state,
            message: job.message,
            ...(job.loginTerminal ? { terminalLogin: true } : {}),
            ...(job.userCode && job.state === 'running' ? { deviceCode: job.userCode } : {}),
            ...(job.verificationUrl && job.state === 'running'
              ? { hasVerificationPage: true, verificationOpened: !!job.verificationOpened }
              : {})
          }
        : {}),
      ...(channel.windowsNote && process.platform === 'win32'
        ? { installationNote: channel.windowsNote }
        : {})
    };
  }

  async openVerification(job) {
    if (
      !job?.verificationUrl ||
      job.state !== 'running' ||
      job.controller.signal.aborted ||
      (job.owner && this.getOwner() !== job.owner)
    )
      fail('CLI_VERIFICATION_EXPIRED', '本次授权页已失效。请重新发起授权。');
    if (!this.openExternal) fail('DESKTOP_REQUIRED', '请在桌面软件中打开官方页面。');
    try {
      await this.openExternal(job.verificationUrl);
      if (!job.controller.signal.aborted) job.verificationOpened = true;
    } catch {
      fail('CLI_VERIFICATION_OPEN_FAILED', '系统浏览器未能打开授权页，请再试一次。');
    }
  }

  start(
    channel,
    activity,
    command,
    args,
    { loginTerminal = false, environment, owner = '', installTask } = {}
  ) {
    const key = owner ? owner + ':' + channel.id : channel.id;
    const prior = this.jobs.get(key);
    if (prior?.state === 'running') return this.status(channel);
    const controller = new AbortController();
    const job = {
      state: 'running',
      activity,
      controller,
      loginTerminal,
      owner,
      ...(activity === 'login'
        ? {
            message: loginTerminal
              ? '海螺登录终端会打开官方登录页。请用终端显示的验证码完成授权。'
              : '正在准备本次官方授权。'
          }
        : {})
    };
    this.jobs.set(key, job);
    const rule = activity === 'login' ? AUTHORIZE[channel.id] : null;
    let last = '';
    let autoOpenStarted = false;
    const onOutput = rule
      ? (chunk) => {
          if (
            controller.signal.aborted ||
            job.state !== 'running' ||
            (owner && this.getOwner() !== owner) ||
            this.jobs.get(key) !== job
          )
            return;
          last = (last + chunk.replace(/\u001b\[[0-9;]*m/g, '')).slice(-12000);
          if (!job.verificationUrl) {
            for (const [, link] of last.matchAll(rule.link)) {
              job.verificationUrl = verificationUrl(link, rule);
              if (job.verificationUrl) break;
            }
          }
          if (job.verificationUrl && !autoOpenStarted) {
            job.message =
              channel.id === 'kling'
                ? '请在这次可灵授权页确认授权，软件会自动检查连接。'
                : '请完成官方授权，软件会自动检查连接。';
            const cliBrowserFailed =
              /Headless environment|Could not open browser automatically/i.test(last);
            if (rule.autoOpen || cliBrowserFailed) {
              autoOpenStarted = true;
              void this.openVerification(job).catch(() => {
                if (!controller.signal.aborted && job.state === 'running')
                  job.message = '请点击「打开验证页」完成本次授权。';
              });
            }
          }
        }
      : undefined;
    job.done = Promise.resolve()
      .then(() => {
        if (owner && this.getOwner() !== owner) controller.abort();
        if (controller.signal.aborted) fail('CLI_CANCELLED', '已取消本次操作。');
        if (installTask) return installTask(controller.signal);
        if (channel.id === 'jimeng-canvas' && activity === 'login')
          return canvasCli.authorize({
            execute: (argv, options) => this.execute(command, argv, options),
            environment,
            signal: controller.signal,
            active: () =>
              this.getOwner() === owner && this.jobs.get(key) === job && !controller.signal.aborted,
            onChallenge: ({ url, userCode }) => {
              job.verificationUrl = url;
              job.userCode = userCode;
              job.message = '请完成本次即梦画布授权，软件会自动检查连接。';
              void this.openVerification(job).catch(() => {
                if (!controller.signal.aborted && job.state === 'running')
                  job.message = '请点击「打开验证页」完成本次授权。';
              });
            }
          });
        const invocation =
          channel.id === 'jimeng-canvas' ? canvasCli.argsFor(args, environment) : args;
        return this.execute(command, invocation, {
          timeoutMs: activity === 'install' ? 8 * 60 * 1000 : 10 * 60 * 1000,
          env: environment,
          signal: controller.signal,
          onOutput,
          loginTerminal
        });
      })
      .then((result) => {
        if (controller.signal.aborted) {
          job.state = 'cancelled';
          job.message = '已取消本次操作。';
        } else if (result.code === 0 && !result.timedOut) {
          job.state = 'complete';
          job.message = undefined;
        } else {
          job.state = 'failed';
          job.message = failedMessage(activity, result, loginTerminal);
        }
      })
      .catch((error) => {
        job.state = controller.signal.aborted ? 'cancelled' : 'failed';
        const managedInstallMessage =
          installTask &&
          [
            'CLI_INSTALL_OCCUPIED',
            'CLI_PYTHON_VERSION',
            'CLI_DOWNLOAD_INVALID',
            'CLI_DOWNLOAD_FAILED',
            'CLI_VERSION_MISMATCH'
          ].includes(error?.code)
            ? error.message
            : '';
        job.message = controller.signal.aborted
          ? '已取消本次操作。'
          : managedInstallMessage || failedMessage(activity, null, loginTerminal);
      })
      .finally(() => {
        delete job.verificationUrl;
        delete job.userCode;
      });
    return this.status(channel);
  }

  async dispatch(command, { channelId, page = 'guide', providerId } = {}, assertGuideCurrent) {
    const channel = channelId === 'codex' ? CODEX : channelById(channelId);
    if (!channel) fail('CLI_CHANNEL_UNKNOWN', '请先选择已支持的命令行渠道。');
    const owner = this.getOwner();
    const job = owner && this.jobs.get(owner + ':' + channel.id);
    if (command === 'cli.setup.get') return this.status(channel);
    if (command === 'cli.setup.cancel') {
      (job || this.jobs.get(channel.id))?.controller.abort();
      return this.status(channel);
    }
    if (command === 'cli.setup.open') {
      if (page === 'device' && (AUTHORIZE[channel.id] || channel.id === 'jimeng-canvas')) {
        await this.openVerification(job);
        return { opened: true };
      }
      const url =
        channel.id === 'jimeng'
          ? DREAMINA_GUIDE
          : page === 'account' && channel.keyUrl
            ? channel.keyUrl
            : channel.docsUrl;
      if (!this.openExternal) fail('DESKTOP_REQUIRED', '请在桌面软件中打开官方页面。');
      const provider = page === 'guide' && this.providerGuide && guideProvider(channel, providerId);
      const managedUrl = provider ? await this.providerGuide(provider) : undefined;
      if (provider) assertGuideCurrent?.();
      await this.openExternal(managedUrl || url);
      return { opened: true };
    }
    if (channel.id === 'jimeng') fail('CLI_ACCOUNT_SCOPE_UNAVAILABLE', DREAMINA_UNAVAILABLE);
    if (command === 'cli.setup.install') {
      if (this.resolve(channel.binary)) return this.status(channel);
      if (this.jobs.get(channel.id)?.state === 'running') return this.status(channel);
      const managed = canInstallManagedTool(channel.id, this.resolve);
      if (!managed && (!PACKAGES[channel.id] || !this.resolve('npm') || !this.resolve('node')))
        fail('CLI_INSTALL_GUIDE', '请打开官方安装说明，完成后回到软件重新检测。');
      if (
        [...this.jobs.values()].some((job) => job.state === 'running' && job.activity === 'install')
      )
        fail('CLI_INSTALL_BUSY', '正在安装另一命令行渠道，请稍候。');
      const root = this.toolsRoot();
      if (managed)
        return this.start(channel, 'install', channel.binary, [], {
          installTask: (signal) =>
            this.installTool(channel.id, {
              root,
              execute: this.execute,
              resolve: this.resolve,
              signal
            })
        });
      fs.mkdirSync(root, { recursive: true });
      return this.start(
        channel,
        'install',
        'npm',
        [
          'install',
          '--prefix',
          root,
          '--registry',
          'https://registry.npmjs.org',
          '--no-fund',
          '--no-audit',
          '--save-exact',
          PACKAGES[channel.id]
        ],
        { environment: { npm_config_cache: path.join(root, 'cache') } }
      );
    }
    if (command === 'cli.setup.login' || command === 'cli.setup.logout') {
      if (channel.id === 'codex')
        fail('CLI_VERIFICATION_REQUIRED', '请在 Codex 授权页面验证当前 REIGNIX 账号。');
      const logout = command === 'cli.setup.logout';
      const profile = profileFor(channel.id, 'video');
      const args = this.accountScoped
        ? logout
          ? profile?.logout
          : profile?.login
        : logout
          ? null
          : LOGIN[channel.id];
      if (!args || (this.accountScoped && (!owner || !this.getEnvironment)))
        fail('CLI_LOGIN_GUIDE', '请使用设置中的独立账号接入或选择服务商 API。');
      if (!this.resolve(channel.binary)) fail('CLI_NOT_INSTALLED', '请先安装该命令行工具。');
      const loginTerminal = !logout && this.accountScoped && !!profile?.loginTerminal;
      if (loginTerminal && process.platform !== 'win32')
        fail('CLI_TERMINAL_UNAVAILABLE', '该平台请使用海螺 API 接入或打开官方 CLI 说明。');
      return this.start(channel, logout ? 'logout' : 'login', channel.binary, args, {
        owner,
        environment: this.accountScoped ? this.getEnvironment(channel, owner) : undefined,
        loginTerminal
      });
    }
    fail('UNKNOWN_COMMAND', '未知的命令行设置操作。');
  }

  async close() {
    for (const job of this.jobs.values()) job.controller.abort();
    await Promise.allSettled([...this.jobs.values()].map((job) => job.done));
  }
  invalidateSession() {
    for (const [key, job] of this.jobs) {
      if (!key.includes(':')) continue;
      job.controller.abort();
      this.jobs.delete(key);
    }
  }
}

module.exports = { ModelCliSetup, MODEL_CLI_SETUP_COMMANDS: COMMANDS };
