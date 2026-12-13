'use strict';
// Local command-line channel process runner.
// Only fixed executable paths resolved from the user's PATH are executed; no
// shell string is ever built from user prompts. npm .cmd shims are resolved to
// their JavaScript entry so arguments (including Chinese prompts) are passed as
// real argv entries and never through cmd.exe quoting.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { managedToolCommand } = require('./cli-tool-installers.cjs');

const MAX_OUTPUT = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT = 120 * 1000;
let alternateToolRoot;

function legacyCliRoot() {
  const appBase = path.resolve(__dirname, '..', '..');
  if (path.basename(appBase) === 'app.asar')
    return path.resolve(appBase, '..', '..', '..', 'model-cli-tools');
  if (process.platform === 'win32' && process.versions.electron && !process.defaultApp)
    return path.resolve(path.dirname(process.execPath), '..', 'model-cli-tools');
  return path.resolve(__dirname, '../../../REIGNIX-artifacts/model-cli-tools');
}

function managedCliRoot() {
  const desktop =
    process.versions.electron && process.type === 'browser' ? require('electron').app : null;
  const profile = desktop ? desktop.getPath('userData') : process.env.SJ_DATA_DIR;
  if (desktop?.isPackaged && process.platform === 'win32' && !process.env.SJ_DATA_DIR) {
    const home = os.homedir();
    const legacyProfile = path.join(home, '.shengjiang-studio');
    const systemDrive = (process.env.SystemDrive || 'C:').toLowerCase();
    if (
      profile.toLowerCase() === legacyProfile.toLowerCase() &&
      path.parse(profile).root.slice(0, 2).toLowerCase() === systemDrive
    ) {
      if (alternateToolRoot === undefined) {
        alternateToolRoot = null;
        try {
          const { prepareStorageParent } = require('./profile-default-path.cjs');
          const parent = prepareStorageParent(home, process.execPath);
          if (parent) alternateToolRoot = path.join(parent, 'model-cli-tools');
        } catch {
          // The existing writable profile remains available if the other disk cannot be used.
        }
      }
      if (alternateToolRoot) return alternateToolRoot;
    }
  }
  return profile && path.isAbsolute(profile)
    ? path.join(profile, 'model-cli-tools')
    : path.resolve(__dirname, '../../../REIGNIX-artifacts/model-cli-tools');
}

function cliLookupRoots() {
  // Keep previously installed binaries discoverable. All new installs use the writable profile.
  return [...new Set([managedCliRoot(), legacyCliRoot()])];
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function pathEntries() {
  const entries = String(process.env.PATH || process.env.Path || '')
    .split(path.delimiter)
    .filter(Boolean);
  for (const root of cliLookupRoots()) entries.push(path.join(root, 'node_modules', '.bin'));
  return entries;
}

function windowsExtensions() {
  return String(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter(Boolean)
    .map((x) => x.toLowerCase());
}

function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function resolveExecutable(name) {
  if (!name || typeof name !== 'string' || /[\r\n\0]/.test(name) || name.includes('..'))
    fail('CLI_COMMAND_INVALID', '命令行通道名称无效');
  const candidates = [];
  for (const root of cliLookupRoots()) {
    const managed = managedToolCommand(root, name);
    if (managed) candidates.push(managed.path);
  }
  if (path.isAbsolute(name) || name.includes(path.sep)) candidates.push(name);
  else if (process.platform === 'win32') {
    // npm installs a bash-style shim without an extension next to the .cmd one;
    // spawning that file is ENOENT, so only real PATHEXT entries are considered.
    const hasExtension = /\.[A-Za-z0-9]{1,5}$/.test(name);
    const exts = hasExtension
      ? ['']
      : windowsExtensions().filter((ext) => ext !== '.ps1' && ext !== '.psm1');
    for (const dir of pathEntries())
      for (const ext of exts) candidates.push(path.join(dir, name + ext));
  } else {
    for (const dir of pathEntries()) candidates.push(path.join(dir, name));
  }
  if (process.platform === 'win32' && !path.isAbsolute(name)) {
    // The official Dreamina installer places the binary in %USERPROFILE%\bin and
    // updates the user PATH only for new sessions; check it explicitly.
    const hasExtension = /\.[A-Za-z0-9]{1,5}$/.test(name);
    const homeExts = hasExtension
      ? ['']
      : windowsExtensions().filter((ext) => ext !== '.ps1' && ext !== '.psm1');
    for (const ext of homeExts) candidates.push(path.join(os.homedir(), 'bin', name + ext));
  }
  if (name === 'libtv')
    candidates.push(
      path.join(os.homedir(), '.libtv', process.platform === 'win32' ? 'libtv.exe' : 'libtv')
    );
  for (const candidate of candidates) {
    if (!fileExists(candidate)) continue;
    if (process.platform !== 'win32') {
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
      } catch {
        continue;
      }
    }
    return candidate;
  }
  return null;
}

// npm creates a .cmd shim and a .ps1 shim next to each other. The .cmd body
// contains the node entry it runs; reading it avoids cmd.exe entirely.
function npmShimEntry(shim) {
  try {
    const body = fs.readFileSync(shim, 'utf8');
    const patterns = [
      /"%dp0%[\\/]([^"]+\.(?:js|cjs|mjs))"/i,
      /"%~dp0[\\/](?:node_modules[\\/])?([^"]+\.(?:js|cjs|mjs))"/i,
      /node_modules[\\/]([^"\r\n\s]+\.(?:js|cjs|mjs))/i,
      /node(?:\.exe)?\s+"([^"\r\n]+\.(?:js|cjs|mjs))"/i
    ];
    for (const pattern of patterns) {
      const match = body.match(pattern);
      if (!match) continue;
      const resolved = path.resolve(path.dirname(shim), match[1]);
      if (fileExists(resolved)) return resolved;
    }
  } catch {}
  return null;
}

// Last-resort fallback for non-npm .cmd/.bat launchers. cmd.exe re-parses the
// command line, so arguments that cmd would treat as syntax are rejected
// instead of being silently altered.
function quoteForCmd(args) {
  return args.map((arg) => {
    if (/[%^&|<>!\r\n"]/.test(arg))
      fail(
        'CLI_UNSAFE_ARGUMENT',
        '该命令行工具需要通过 cmd.exe 启动，参数含有不安全的字符，已停止执行'
      );
    return `"${arg.replace(/\\+$/, (m) => m + m)}"`;
  });
}

function collect(child, timeout, limit, { signal, onOutput } = {}) {
  return new Promise((resolve, reject) => {
    const stdout = [];
    const stderr = [];
    let size = 0;
    let timedOut = false;
    const stop = () => terminateCli(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout);
    const clean = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    timer.unref?.();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    child.stdout?.on('data', (chunk) => {
      size += chunk.length;
      if (size <= limit) stdout.push(chunk);
      onOutput?.(chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 64 && stderr.reduce((n, x) => n + x.length, 0) < limit)
        stderr.push(chunk);
      onOutput?.(chunk.toString('utf8'));
    });
    child.on('error', (error) => {
      clean();
      reject(Object.assign(error, { code: error.code || 'CLI_SPAWN_FAILED' }));
    });
    child.on('close', (code, signal) => {
      clean();
      resolve({
        code: typeof code === 'number' ? code : timedOut ? 124 : 1,
        signal: signal || '',
        timedOut,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8')
      });
    });
  });
}

function terminateCli(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      }).on('error', () => child.kill());
      return;
    } catch {}
  }
  child.kill();
}

// MiniMax OAuth needs actual TTYs for stdin and stdout. Start its CLI in a
// console and keep a hidden parent alive so timeout and cancellation own it.
function spawnLoginTerminal(executable, args, env, options) {
  if (process.platform !== 'win32')
    fail('CLI_TERMINAL_UNAVAILABLE', '请查看服务商的官方 CLI 登录说明。');
  const powershell = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const encode = (script) => Buffer.from(script, 'utf16le').toString('base64');
  const consoleCommand = encode(`
    $ErrorActionPreference = 'Stop'
    $Host.UI.RawUI.WindowTitle = 'REIGNIX - MiniMax OAuth'
    $arguments = ConvertFrom-Json -InputObject $env:REIGNIX_CLI_LOGIN_ARGS
    $executable = $env:REIGNIX_CLI_LOGIN_EXECUTABLE
    Remove-Item Env:REIGNIX_CLI_LOGIN_ARGS, Env:REIGNIX_CLI_LOGIN_EXECUTABLE
    Remove-Item Env:CI -ErrorAction SilentlyContinue
    & $executable @arguments
    exit $LASTEXITCODE
  `);
  const launcher = encode(`
    $ErrorActionPreference = 'Stop'
    $window = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoLogo', '-NoProfile', '-EncodedCommand', '${consoleCommand}') -WindowStyle Normal -PassThru
    $window.WaitForExit()
    exit $window.ExitCode
  `);
  return spawn(powershell, ['-NoLogo', '-NoProfile', '-EncodedCommand', launcher], {
    cwd: options.cwd,
    env: {
      ...env,
      REIGNIX_CLI_LOGIN_EXECUTABLE: executable,
      REIGNIX_CLI_LOGIN_ARGS: JSON.stringify(args)
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function spawnCli(command, args, options = {}) {
  if (options.signal?.aborted) fail('CLI_CANCELLED', '操作已取消。');
  if (!Array.isArray(args) || args.length > 200) fail('CLI_ARGS_INVALID', '命令行通道参数无效');
  for (const arg of args) {
    if (typeof arg !== 'string') fail('CLI_ARGS_INVALID', '命令行通道参数必须是文本');
    if (/\u0000/.test(arg)) fail('CLI_ARGS_INVALID', '命令行参数不能包含空字符');
  }
  const resolved = resolveExecutable(command);
  if (!resolved) fail('CLI_NOT_INSTALLED', `未找到命令行工具 ${command}，请先安装并重新打开软件`);
  const managed = cliLookupRoots()
    .map((root) => managedToolCommand(root, command))
    .find((item) => item?.path === resolved);
  const effectiveArgs = managed ? [...managed.prefix, ...args] : args;
  const env = {
    ...(options.cleanEnv ? {} : process.env),
    NO_COLOR: '1',
    FORCE_COLOR: '0'
  };
  for (const [name, value] of Object.entries(options.env || {})) {
    if (process.platform === 'win32')
      for (const existing of Object.keys(env))
        if (existing.toLowerCase() === name.toLowerCase()) delete env[existing];
    if (value == null) delete env[name];
    else env[name] = value;
  }
  const stdio = options.stdio || ['ignore', 'pipe', 'pipe'];
  if (options.loginTerminal)
    return {
      child: spawnLoginTerminal(resolved, effectiveArgs, env, options),
      executable: resolved
    };
  const isShim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolved);
  const entry = isShim ? npmShimEntry(resolved) : null;
  let child;
  if (entry) {
    const localNode = path.join(path.dirname(resolved), 'node.exe');
    const node = fileExists(localNode) ? localNode : resolveExecutable('node');
    if (!node) fail('CLI_NODE_REQUIRED', '该命令行工具需要 Node.js，请先安装 Node.js。');
    child = spawn(node, [entry, ...effectiveArgs], {
      cwd: options.cwd,
      env,
      windowsHide: true,
      stdio
    });
  } else if (isShim) {
    const commandLine = [`"${resolved}"`, ...quoteForCmd(effectiveArgs)].join(' ');
    child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', commandLine], {
      cwd: options.cwd,
      env,
      windowsHide: true,
      stdio,
      windowsVerbatimArguments: true
    });
  } else
    child = spawn(resolved, effectiveArgs, {
      cwd: options.cwd,
      env,
      windowsHide: true,
      stdio,
      windowsVerbatimArguments: false
    });
  return { child, executable: resolved };
}

// run('pippit-tool-cli', ['status'], { timeoutMs, env })
async function run(command, args = [], options = {}) {
  const timeout = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT;
  const limit = Number(options.maxOutput) > 0 ? Number(options.maxOutput) : MAX_OUTPUT;
  const wantsInput = typeof options.input === 'string';
  const { child, executable } = spawnCli(command, args, {
    ...options,
    stdio: [wantsInput ? 'pipe' : 'ignore', 'pipe', 'pipe']
  });
  if (wantsInput) {
    child.stdin.on('error', () => {});
    child.stdin.end(String(options.input), 'utf8');
  }
  const result = await collect(child, timeout, limit, options);
  if (options.signal?.aborted) fail('CLI_CANCELLED', '操作已取消。');
  result.executable = executable;
  return result;
}

// Parse the first complete JSON value found in mixed CLI output.
function parseJsonOutput(text) {
  const source = String(text || '').trim();
  if (!source) return null;
  const candidates = [];
  const lines = source
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (
      (line.startsWith('{') && line.endsWith('}')) ||
      (line.startsWith('[') && line.endsWith(']'))
    )
      candidates.push(line);
    if (candidates.length >= 5) break;
  }
  candidates.push(source);
  const start = source.search(/[[{]/);
  if (start >= 0) candidates.push(source.slice(start));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {}
  }
  return null;
}

module.exports = {
  run,
  spawnCli,
  terminateCli,
  resolveExecutable,
  parseJsonOutput,
  npmShimEntry,
  managedCliRoot
};
