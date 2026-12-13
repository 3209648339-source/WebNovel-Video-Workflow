'use strict';
const path = require('node:path');
const PROFILE_TOKEN_MAX = 768,
  INSTALL_COMMAND_MAX = 1023,
  PROFILE_FLAG = '--mobi-profile=';
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function installChoice(args) {
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    typeof args.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(args.version) ||
    typeof args.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(args.sha256) ||
    typeof args.automatic !== 'boolean'
  )
    fail('UPDATE_CHOICE_REQUIRED', '请重新打开更新提示，确认要安装的版本。');
  return Object.freeze({ version: args.version, sha256: args.sha256, automatic: args.automatic });
}
function profilePath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    !/^([A-Za-z]):[\\/]/.test(value) ||
    !path.win32.isAbsolute(value) ||
    /[\x00-\x1f\x7f"<>|?*]/.test(value) ||
    value.slice(2).includes(':')
  )
    fail('UPDATE_PROFILE_INVALID', '独立资料目录不是有效的本地绝对路径，未启动更新。');
  const parts = value.slice(3).split(/[\\/]/).filter(Boolean);
  if (
    parts.some(
      (part) =>
        part === '.' ||
        part === '..' ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
  )
    fail('UPDATE_PROFILE_INVALID', '独立资料目录含有无法安全传递的路径片段，未启动更新。');
  return path.win32.normalize(value);
}
function encodeUpdateProfile(value) {
  const token = Buffer.from(profilePath(value), 'utf8').toString('base64url');
  if (token.length > PROFILE_TOKEN_MAX)
    fail('UPDATE_PROFILE_LENGTH', '独立资料目录过长，无法完整传给安装器；当前资料和软件保持不变。');
  return token;
}
function parseUpdateProfile(argv = []) {
  const options = argv.filter(
    (arg) => typeof arg === 'string' && (arg === '--mobi-profile' || arg.startsWith(PROFILE_FLAG))
  );
  if (!options.length) return null;
  try {
    if (options.length !== 1 || !argv.includes('--updated')) throw Error('invalid scope');
    const token = options[0].startsWith(PROFILE_FLAG) ? options[0].slice(PROFILE_FLAG.length) : '';
    if (!token || token.length > PROFILE_TOKEN_MAX || !/^[A-Za-z0-9_-]+$/.test(token))
      throw Error('invalid encoding');
    const bytes = Buffer.from(token, 'base64url'),
      value = bytes.toString('utf8');
    if (bytes.toString('base64url') !== token || !Buffer.from(value, 'utf8').equals(bytes))
      throw Error('noncanonical encoding');
    const resolved = profilePath(value);
    if (encodeUpdateProfile(resolved) !== token) throw Error('noncanonical path');
    return resolved;
  } catch {
    fail(
      'PROFILE_UPDATE_ARGUMENT',
      '更新传入的独立资料目录无效，未切换到默认目录。请保留原资料并使用原启动方式重新打开。'
    );
  }
}
// Pin an update to the application the user is actually running. A registry
// entry can still point at an older installation after a manual relocation.
function installerLaunch(installer, executable, { profileMode, dataDir } = {}) {
  const localAbsolute = (p) =>
    typeof p === 'string' &&
    /^[A-Za-z]:[\\/]/.test(p) &&
    path.win32.isAbsolute(p) &&
    !/[\x00-\x1f"<>|]/.test(p) &&
    !p.slice(2).includes(':') &&
    !p.split(/[\\/]/).includes('..');
  if (
    !localAbsolute(installer) ||
    !localAbsolute(executable) ||
    !['生姜自媒体.exe', '墨笔出海.exe', 'reignix.exe', '墨鲤.exe'].includes(
      path.win32.basename(executable).toLowerCase()
    )
  )
    throw Object.assign(new Error('请从已安装的 REIGNIX 中执行更新。'), {
      code: 'UPDATE_INSTALL_LOCATION'
    });
  const args = ['/S', '--updated', '--force-run'];
  if (profileMode === 'custom') args.push('/MOBI_PROFILE=' + encodeUpdateProfile(dataDir));
  args.push('/D=' + path.win32.dirname(executable));
  // The NSIS parameter buffer must never truncate the profile or install path.
  // Include the quoted executable and /D tail in the conservative 1023-char cap.
  if (('"' + installer + '" ' + args.join(' ')).length >= INSTALL_COMMAND_MAX) {
    if (profileMode !== 'custom')
      fail('UPDATE_INSTALL_LENGTH', '更新包与安装位置的路径过长，尚未关闭软件。');
    fail(
      'UPDATE_PROFILE_LENGTH',
      '更新路径和独立资料目录的组合过长，无法完整传给安装器；尚未关闭软件。'
    );
  }
  return { file: installer, args };
}
// Node reports asynchronous process creation failures through 'error'. Do not
// quit or announce installation until Windows has actually created the child.
function launchInstaller(launch, spawnImpl = require('node:child_process').spawn) {
  const installerDir = path.win32.dirname(path.win32.normalize(launch.file));
  const drive = path.win32.parse(installerDir).root.slice(0, 2).toLowerCase();
  const systemDrive = (process.env.SystemDrive || 'C:').toLowerCase();
  const tempEnv =
    process.platform === 'win32' && !['c:', systemDrive].includes(drive)
      ? { ...process.env, TEMP: installerDir, TMP: installerDir, TMPDIR: installerDir }
      : undefined;
  return new Promise((resolve, reject) => {
    let settled = false;
    const failed = (error) => {
      if (settled) return;
      settled = true;
      reject(
        Object.assign(new Error('更新安装器未能启动：' + (error?.message || '未知错误')), {
          code: 'UPDATE_INSTALL_SPAWN'
        })
      );
    };
    try {
      const child = spawnImpl(launch.file, launch.args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true,
        ...(tempEnv && { env: tempEnv }),
        argv0: '"' + launch.file + '"'
      });
      child.once('error', failed);
      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        child.unref();
        resolve(child);
      });
    } catch (error) {
      failed(error);
    }
  });
}
module.exports = {
  installerLaunch,
  launchInstaller,
  installChoice,
  encodeUpdateProfile,
  parseUpdateProfile,
  PROFILE_TOKEN_MAX
};
