'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const profileName = '.shengjiang-studio';
const locatorName = profileName + '-location.json';
const schema = 'reignix.default-profile.v1';
const profileError = (message) => Object.assign(new Error(message), { code: 'PROFILE_LOCATION' });

function isOrdinaryDirectory(directory) {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  return (
    stat?.isDirectory() &&
    !stat.isSymbolicLink() &&
    fs.realpathSync.native(directory).toLowerCase() === directory.toLowerCase()
  );
}

// Agent discovery reads the same location as the desktop without creating or migrating a profile.
function readDefaultProfile(home = os.homedir()) {
  const locator = path.join(home, locatorName);
  const stat = fs.lstatSync(locator, { throwIfNoEntry: false });
  if (!stat) return path.join(home, profileName);
  try {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error();
    const record = JSON.parse(fs.readFileSync(locator, 'utf8'));
    const directory = record.dataDir;
    if (
      record.schema !== schema ||
      typeof directory !== 'string' ||
      !path.isAbsolute(directory) ||
      directory !== path.normalize(directory) ||
      path.basename(directory) !== profileName ||
      !isOrdinaryDirectory(directory) ||
      !isOrdinaryDirectory(path.dirname(directory))
    )
      throw Error();
    return directory;
  } catch {
    throw profileError('已登记的默认资料目录不可用。请恢复原盘和资料目录，再打开软件。');
  }
}

function windowsDirectoryCheck(directory, create) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const shell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$p = $env:REIGNIX_PROFILE_DIRECTORY
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$trusted = @($user.Value, 'S-1-5-18', 'S-1-5-32-544')
if ($env:REIGNIX_PROFILE_CREATE -eq '1') {
  $volume = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($p))
  if ($volume.DriveType -ne 'Fixed' -or $volume.DriveFormat -ne 'NTFS') { exit 1 }
  $security = [System.Security.AccessControl.DirectorySecurity]::new()
  $security.SetOwner($user)
  $security.SetAccessRuleProtection($true, $false)
  foreach ($sid in $trusted) {
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
      [System.Security.Principal.SecurityIdentifier]::new($sid),
      'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'
    )
    $security.AddAccessRule($rule)
  }
  $null = [System.IO.Directory]::CreateDirectory($p, $security)
}
$attributes = [System.IO.File]::GetAttributes($p)
if (!($attributes -band [System.IO.FileAttributes]::Directory) -or
    ($attributes -band [System.IO.FileAttributes]::ReparsePoint)) { exit 1 }
$acl = [System.IO.Directory]::GetAccessControl($p)
$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
if (!$acl.AreAccessRulesProtected -or $owner -ne $user.Value) { exit 1 }
$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
if (!$rules.Count -or @($rules | Where-Object { $_.IdentityReference.Value -notin $trusted }).Count) { exit 1 }
`;
  return [
    shell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    {
      env: {
        ...process.env,
        REIGNIX_PROFILE_DIRECTORY: directory,
        REIGNIX_PROFILE_CREATE: create ? '1' : '0'
      },
      windowsHide: true,
      timeout: 10000
    }
  ];
}

function secureWindowsDirectory(directory, { create = false } = {}) {
  const [shell, args, options] = windowsDirectoryCheck(directory, create);
  try {
    execFileSync(shell, args, { ...options, stdio: 'ignore' });
    if (!isOrdinaryDirectory(directory)) throw Error();
  } catch {
    throw profileError('无法确认非系统盘资料目录的访问权限。请选用可写的 NTFS 固定盘资料目录。');
  }
}

function storageParent(home, executable) {
  if (process.platform !== 'win32' || !executable) return null;
  const root = path.parse(fs.realpathSync.native(executable)).root;
  const systemDrive = (process.env.SystemDrive || 'C:').toLowerCase();
  if (!/^[a-z]:\\$/i.test(root) || ['c:', systemDrive].includes(root.slice(0, 2).toLowerCase()))
    return null;
  const identity = crypto
    .createHash('sha256')
    .update(fs.realpathSync.native(home).toLowerCase())
    .digest('hex')
    .slice(0, 16);
  return path.join(root, 'REIGNIX-data-' + identity);
}

function prepareStorageParent(home, executable) {
  const parent = storageParent(home, executable);
  if (parent) secureWindowsDirectory(parent, { create: true });
  return parent;
}

async function readStorageParent(home, executable) {
  const parent = storageParent(home, executable);
  if (!parent || !fs.lstatSync(parent, { throwIfNoEntry: false })) return null;
  await execFileAsync(...windowsDirectoryCheck(parent, false));
  if (!isOrdinaryDirectory(parent)) throw profileError('非系统盘缓存目录已变化。');
  return parent;
}

function prepareDefaultProfile(home, executable) {
  const legacy = path.join(home, profileName);
  const selected = readDefaultProfile(home);
  if (selected !== legacy) {
    secureWindowsDirectory(path.dirname(selected));
    return selected;
  }
  if (
    [legacy, legacy + '.migration.json', legacy + '.migration.lock'].some((file) =>
      fs.lstatSync(file, { throwIfNoEntry: false })
    )
  )
    return legacy;
  const parent = prepareStorageParent(home, executable);
  return parent ? path.join(parent, profileName) : legacy;
}

function rememberDefaultProfile(home, dataDir) {
  if (dataDir === path.join(home, profileName)) return;
  const current = readDefaultProfile(home);
  if (current === dataDir) return;
  if (current !== path.join(home, profileName) || !isOrdinaryDirectory(dataDir))
    throw profileError('默认资料位置已变化，未覆盖原位置。');
  const locator = path.join(home, locatorName);
  const temporary = locator + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify({ schema, dataDir }), { flag: 'wx', mode: 0o600 });
  try {
    // A hard link publishes the complete record without overwriting another first launch.
    fs.linkSync(temporary, locator);
  } catch (error) {
    if (error.code !== 'EEXIST' || readDefaultProfile(home) !== dataDir)
      throw profileError('无法登记默认资料位置，原有资料和位置记录保留。');
  } finally {
    fs.unlinkSync(temporary);
  }
}

module.exports = {
  readDefaultProfile,
  prepareDefaultProfile,
  rememberDefaultProfile,
  prepareStorageParent,
  readStorageParent
};
