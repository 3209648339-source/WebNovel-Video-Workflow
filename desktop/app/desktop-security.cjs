'use strict';
const { RELEASE_BASE, LEGACY_RELEASE_BASE } = require('./core/membership-origin.cjs');
// Main-process contracts. No renderer decision can authorize a privileged action.
const DEBUG_SWITCHES = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'remote-debugging-address',
  'inspect',
  'inspect-brk',
  'inspect-port'
];
function stripPackagedDebugSwitches(app) {
  if (app.isPackaged) for (const name of DEBUG_SWITCHES) app.commandLine.removeSwitch(name);
}
function trustedEntry(value, baseUrl) {
  try {
    const base = new URL(baseUrl),
      url = new URL(value);
    return (
      base.protocol === 'http:' &&
      base.hostname === '127.0.0.1' &&
      !!base.port &&
      url.origin === base.origin &&
      !url.username &&
      !url.password &&
      url.pathname === '/'
    );
  } catch {
    return false;
  }
}
function validSender(event, win, baseUrl) {
  try {
    return (
      !!win &&
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      event.senderFrame.origin === new URL(baseUrl).origin &&
      trustedEntry(event.senderFrame.url, baseUrl)
    );
  } catch {
    return false;
  }
}
function assertSender(event, win, baseUrl) {
  if (!validSender(event, win, baseUrl))
    throw Object.assign(new Error('不受信任的窗口'), { code: 'UNTRUSTED_WINDOW' });
}
function protectNavigation(contents, baseUrl) {
  const navigation = (event, url) => {
    if (!trustedEntry(url || event.url, baseUrl)) event.preventDefault();
  };
  contents.on('will-navigate', navigation);
  contents.on('will-redirect', navigation);
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !trustedEntry(event.url, baseUrl)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}
const FREE_HELP_HOSTS = new Set([
  'developers.openai.com',
  'platform.openai.com',
  'platform.claude.com',
  'docs.anthropic.com',
  'api-docs.deepseek.com',
  'platform.deepseek.com',
  'platform.moonshot.cn',
  'platform.moonshot.ai',
  'help.aliyun.com',
  'bailian.console.aliyun.com',
  'ai.google.dev',
  'aistudio.google.com',
  'docs.ollama.com',
  'ollama.com',
  'docs.bigmodel.cn',
  'open.bigmodel.cn',
  'docs.siliconflow.cn',
  'cloud.siliconflow.cn',
  'openrouter.ai',
  'ark.volcengine.com',
  'docs.volcengine.com',
  'console.volcengine.com',
  'platform.minimaxi.com',
  'docs.klingai.com',
  'platform.vidu.com',
  'platform.vidu.cn',
  'docs.vidu.com'
]);
// Preserve existing official download links in announcements after the host move.
function publicUpdateHelpUrl(value) {
  if (typeof value !== 'string') return null;
  for (const base of [RELEASE_BASE, LEGACY_RELEASE_BASE]) {
    if (!value.startsWith(base)) continue;
    const name = value.slice(base.length);
    if (name === 'downloads' ||
        /^(?:Shengjiang-Studio-\d+\.\d+\.\d+-Setup\.exe|REIGNIX-\d+\.\d+\.\d+-mac-(?:arm64|x64)\.dmg)$/.test(name))
      return RELEASE_BASE + name;
  }
  return null;
}
function freeExternalHelp(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    return FREE_HELP_HOSTS.has(u.hostname) || publicUpdateHelpUrl(value) !== null;
  } catch {
    return false;
  }
}
module.exports = {
  stripPackagedDebugSwitches,
  trustedEntry,
  validSender,
  assertSender,
  protectNavigation,
  freeExternalHelp,
  publicUpdateHelpUrl
};
