'use strict';
// Read only the desktop editor's installation and draft-location settings.
// Never load drafts, account stores, or private application configuration wholesale.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function setting(file, key) {
  try {
    if (fs.statSync(file).size > 256 * 1024) return '';
    const line = fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .find((value) => value.trimStart().startsWith(key + '='));
    if (!line) return '';
    let value = line.slice(line.indexOf('=') + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    return value.replace(/\\\\/g, '\\');
  } catch {
    return '';
  }
}
function exists(file, directory = false) {
  try {
    const stat = fs.statSync(file);
    return directory ? stat.isDirectory() : stat.isFile();
  } catch {
    return false;
  }
}
function run(binary, args, options = {}) {
  return execFileSync(binary, args, {
    windowsHide: true,
    shell: false,
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 256 * 1024,
    ...options
  }).trim();
}
function registryExecutable() {
  try {
    const result = run('reg.exe', [
      'query',
      'HKCU\\Software\\Classes\\JianyingPro.JYPack\\shell\\open\\command',
      '/ve'
    ]);
    const command =
      result
        .split(/\r?\n/)
        .find((line) => /REG_SZ\s+/.test(line))
        ?.split(/REG_SZ\s+/)[1] || '';
    return /^"([^"]+JianyingPro\.exe)"/i.exec(command)?.[1] || '';
  } catch {
    return '';
  }
}
function fileVersion(executablePath) {
  if (!executablePath) return '';
  try {
    const value = run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-Item -LiteralPath $env:REIGNIX_JIANYING_EXE_PATH).VersionInfo.FileVersion'
      ],
      {
        env: { ...process.env, REIGNIX_JIANYING_EXE_PATH: executablePath }
      }
    );
    return /^\d+(?:\.\d+){1,3}$/.test(value) ? value : '';
  } catch {
    return '';
  }
}
function runningState() {
  try {
    const value = run('tasklist.exe', ['/FI', 'IMAGENAME eq JianyingPro.exe', '/FO', 'CSV', '/NH']);
    return { running: /"JianyingPro\.exe"/i.test(value), runningKnown: true };
  } catch {
    return { running: true, runningKnown: false };
  }
}
function detectJianyingEnvironment(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32')
    return {
      available: false,
      version: '',
      draftRoot: '',
      metadataPath: '',
      platform,
      running: false,
      runningKnown: true,
      message: '当前系统可生成草稿包；导入剪映需要 Windows 电脑版。'
    };
  const localAppData = options.localAppData || process.env.LOCALAPPDATA || '';
  const appRoot = path.join(localAppData, 'JianyingPro');
  const userData = path.join(appRoot, 'User Data');
  const config = path.join(userData, 'Config');
  const configuredExecutable = setting(
    path.join(config, 'commonSetting.ini'),
    'notification_client_app_path'
  );
  const registeredExecutable = (options.registryExecutable || registryExecutable)();
  const roots = new Set([path.join(appRoot, 'Apps'), ...(options.installRoots || [])]);
  for (const exe of [configuredExecutable, registeredExecutable]) {
    if (!exe || !path.isAbsolute(exe)) continue;
    const directory = path.dirname(exe);
    roots.add(directory);
    if (/^\d+(?:\.\d+){2,3}$/.test(path.basename(directory))) roots.add(path.dirname(directory));
  }
  const candidates = new Set([configuredExecutable, registeredExecutable].filter(Boolean));
  for (const root of roots) {
    candidates.add(path.join(root, 'JianyingPro.exe'));
    try {
      const versions = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+){2,3}$/.test(entry.name))
        .sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
        .slice(0, 32);
      for (const entry of versions) candidates.add(path.join(root, entry.name, 'JianyingPro.exe'));
    } catch {}
  }
  const files = [...candidates]
    .filter((candidate) => path.isAbsolute(candidate) && exists(candidate))
    .sort((a, b) =>
      path
        .basename(path.dirname(b))
        .localeCompare(path.basename(path.dirname(a)), undefined, { numeric: true })
    );
  const executablePath = files[0] || '';
  const configuredDraft = setting(path.join(config, 'globalSetting'), 'currentCustomDraftPath');
  const defaultDraft = path.join(userData, 'Projects', 'com.lveditor.draft');
  const draftRoot = configuredDraft
    ? path.isAbsolute(configuredDraft) && exists(configuredDraft, true)
      ? configuredDraft
      : ''
    : exists(defaultDraft, true)
      ? defaultDraft
      : '';
  const metadataPath = path.join(defaultDraft, 'root_meta_info.json');
  const version = (options.fileVersion || fileVersion)(executablePath);
  const activity = (options.runningState || runningState)();
  return {
    available: !!executablePath,
    version,
    draftRoot,
    metadataPath,
    executablePath,
    platform,
    ...activity,
    message: !executablePath
      ? '未检测到剪映电脑版；仍可生成草稿包。'
      : !activity.runningKnown
        ? '暂时无法确认剪映是否已退出，请稍后重新检测。'
        : activity.running
          ? '剪映正在运行，保存并退出剪映后再导入草稿。'
          : !draftRoot
            ? '已检测到剪映，请选择草稿保存目录。'
            : '剪映已就绪，可生成草稿后导入。'
  };
}
function publicEnvironment(value) {
  const { executablePath, metadataPath, ...publicValue } = value;
  return publicValue;
}
module.exports = { detectJianyingEnvironment, publicEnvironment };
