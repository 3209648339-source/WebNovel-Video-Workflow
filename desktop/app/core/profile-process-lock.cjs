'use strict';
// The OS owns this canonical-profile lock and releases it even after a crash.
// Never steal a live profile by deleting a PID file.
const fs = require('node:fs'),
  path = require('node:path'),
  net = require('node:net'),
  crypto = require('node:crypto');
const failure = (code, message) => Object.assign(new Error(message), { code });
// A cold Windows PowerShell can take several seconds to start under load.
const WINDOWS_PROCESS_QUERY_TIMEOUT_MS = 10000;
let ownProcessStartedAt = null;
function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
}
async function processStartTime(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  if (pid === process.pid && ownProcessStartedAt) return ownProcessStartedAt;
  try {
    if (process.platform === 'win32') {
      const executable = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      );
      const output = await new Promise((resolve, reject) =>
        require('node:child_process').execFile(
          executable,
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `$ErrorActionPreference='Stop'; [Console]::Write(([DateTimeOffset](Get-Process -Id ${pid}).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds())`
          ],
          {
            windowsHide: true,
            timeout: WINDOWS_PROCESS_QUERY_TIMEOUT_MS,
            maxBuffer: 4096,
            encoding: 'utf8'
          },
          (error, stdout) => (error ? reject(error) : resolve(stdout))
        )
      );
      const value = Number(output.trim());
      if (!Number.isSafeInteger(value) || value <= 0) return null;
      if (pid === process.pid) ownProcessStartedAt = value;
      return value;
    }
    if (process.platform === 'linux') {
      const stat = await fs.promises.readFile('/proc/' + pid + '/stat', 'utf8'),
        boot = await fs.promises.readFile('/proc/stat', 'utf8'),
        seconds = Number(/^btime\s+(\d+)$/m.exec(boot)?.[1]);
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)[19]);
      const rate = Number(
        await new Promise((resolve, reject) =>
          require('node:child_process').execFile(
            '/usr/bin/getconf',
            ['CLK_TCK'],
            { timeout: 3000, maxBuffer: 1024, encoding: 'utf8' },
            (error, stdout) => (error ? reject(error) : resolve(stdout))
          )
        )
      );
      if (
        !Number.isFinite(seconds) ||
        !Number.isFinite(ticks) ||
        !Number.isFinite(rate) ||
        rate <= 0
      )
        return null;
      const value = seconds * 1000 + (ticks * 1000) / rate;
      if (pid === process.pid) ownProcessStartedAt = value;
      return value;
    }
    if (process.platform === 'darwin') {
      const started = await new Promise((resolve, reject) =>
        require('node:child_process').execFile(
          '/bin/ps',
          ['-p', String(pid), '-o', 'lstart='],
          {
            env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
            timeout: 3000,
            maxBuffer: 1024,
            encoding: 'utf8'
          },
          (error, stdout) => (error ? reject(error) : resolve(stdout))
        )
      );
      const value = Date.parse(started.trim() + ' UTC');
      if (!Number.isSafeInteger(value) || value <= 0) return null;
      if (pid === process.pid) ownProcessStartedAt = value;
      return value;
    }
  } catch {}
  return null;
}
function inUse() {
  return failure('PROFILE_IN_USE', '此资料目录正在由另一个 REIGNIX 实例使用，请回到现有窗口。');
}
function lockUnavailable() {
  return failure('PROFILE_LOCK', '无法取得资料目录独占锁，未打开资料。');
}
function acquireDarwinLock(canonical) {
  // Darwin has no Linux abstract sockets. SQLite holds an OS file lock, so a
  // crash releases the transaction without removing the shared lock file.
  const file = path.join(canonical, '.profile-process-lock.sqlite');
  let db;
  try {
    try {
      fs.closeSync(fs.openSync(file, 'wx', 0o600));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const stat = fs.lstatSync(file);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))
    )
      throw lockUnavailable();
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file);
    db.exec('BEGIN IMMEDIATE');
  } catch (error) {
    db?.close();
    // SQLite's SQLITE_BUSY and SQLITE_LOCKED primary result codes.
    if ([5, 6].includes(error.errcode & 0xff)) throw inUse();
    throw lockUnavailable();
  }
  return async () => {
    if (!db) return;
    const connection = db;
    db = null;
    connection.close();
  };
}

async function acquireSocketLock(canonical, platform) {
  const identity = platform === 'win32' ? canonical.toLowerCase() : canonical,
    key = crypto.createHash('sha256').update(identity).digest('hex');
  const address =
    platform === 'win32'
      ? '\\\\.\\pipe\\reignix-profile-' + key
      : platform === 'linux'
        ? '\0reignix-profile-' + key
        : null;
  if (!address) throw failure('PROFILE_LOCK', '当前系统未接入资料目录独占锁，未打开资料。');
  const server = net.createServer((socket) => socket.destroy());
  let released = false;
  await new Promise((resolve, reject) => {
    const onError = (e) => reject(e.code === 'EADDRINUSE' ? inUse() : lockUnavailable());
    server.once('error', onError);
    server.listen(address, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  return () =>
    released
      ? Promise.resolve()
      : new Promise((resolve) => {
          released = true;
          server.close(() => resolve());
        });
}

async function acquireProfileProcessLock(
  dataDir,
  {
    kind = 'desktop',
    isAlive = processAlive,
    getProcessStartTime = processStartTime,
    checkLegacy = true,
    platform = process.platform
  } = {}
) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir))
    throw failure('PROFILE_LOCK', '资料目录必须是明确绝对路径。');
  fs.mkdirSync(dataDir, { recursive: true, ...(platform === 'darwin' ? { mode: 0o700 } : {}) });
  const canonical = fs.realpathSync.native(dataDir);
  const release =
    platform === 'darwin'
      ? acquireDarwinLock(canonical)
      : await acquireSocketLock(canonical, platform);
  try {
    if (checkLegacy) {
      const file = path.join(canonical, 'agent-connection.json');
      try {
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192)
          throw failure('PROFILE_LOCK', '旧连接记录无法可靠核对，未接管资料。');
        const bytes = fs.readFileSync(file),
          record = JSON.parse(bytes);
        if (!Number.isSafeInteger(record.pid) || record.pid < 1)
          throw failure('PROFILE_LOCK', '旧连接记录缺少有效进程身份，未接管资料。');
        if (isAlive(record.pid)) {
          let started = null;
          try {
            started = await getProcessStartTime(record.pid);
          } catch {}
          // PID alone is not an identity: the OS may have reused an exited app's PID.
          // Unknown identity and any concurrent receipt change remain fail-closed.
          let unchanged = false;
          try {
            const current = fs.lstatSync(file);
            unchanged =
              current.isFile() &&
              !current.isSymbolicLink() &&
              current.size === stat.size &&
              current.mtimeMs === stat.mtimeMs &&
              fs.readFileSync(file).equals(bytes);
          } catch {}
          const recordedStart = record.processStartedAtMs,
            sameIdentity =
              Number.isFinite(recordedStart) &&
              Number.isFinite(started) &&
              Math.abs(recordedStart - started) <= 2000;
          const provenReused =
            unchanged && Number.isFinite(started) && started > stat.mtimeMs + 2000 && !sameIdentity;
          if (!provenReused)
            throw failure(
              'PROFILE_IN_USE',
              '已有软件进程仍持有此资料目录的连接记录，请先正常退出原窗口。'
            );
        }
      } catch (e) {
        if (e.code !== 'ENOENT')
          throw e.code?.startsWith('PROFILE_')
            ? e
            : failure('PROFILE_LOCK', '旧连接记录无法可靠核对，未接管资料。');
      }
    }
    return { dataDir: canonical, kind, release };
  } catch (e) {
    await release();
    throw e;
  }
}
module.exports = { acquireProfileProcessLock, processAlive, processStartTime };
