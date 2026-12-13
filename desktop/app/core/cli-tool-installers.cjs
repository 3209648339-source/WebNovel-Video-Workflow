'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');

// Pin the vendor artifact itself. Model setup never runs a remote installer script.
const MANAGED_TOOLS = {
  libtv: {
    binary: 'libtv',
    dir: 'libtv-1.0.2',
    executable: ['libtv.exe'],
    url: 'https://liblibai-web-static.liblib.cloud/cli/1.0.2/libtv-windows-amd64.zip',
    sha256: '5a979946a6d6a7d6e704efb91f8246ca6cf1c9a587f00460fdade4518b4d74ac',
    entry: 'libtv-win-x64/libtv.exe',
    version: /^1\.0\.2\s*$/
  },
  runninghub: {
    binary: 'rh',
    dir: 'runninghub-0.1.0',
    executable: ['Scripts', 'python.exe'],
    url: 'https://codeload.github.com/HM-RunningHub/RH_CLI/zip/0ed2b31d50fbfef114304fae78d24d4c9e371b68',
    sha256: '13259063385adb84aa5c5d8cede19168ac3d585b1dcfc71ed3d36cdfdf93a55d',
    prefix: ['-I', '-m', 'rh_cli'],
    version: /^rh-cli 0\.1\.0\s*$/
  },
  'jimeng-canvas': {
    binary: 'dreamina-canvas',
    dir: 'dreamina-canvas-1.4.2',
    executable: ['dreamina-canvas.exe'],
    // Canonical CDN target of the official Canvas installer for this release.
    url: 'https://lf3-lv-buz.vlabstatic.com/obj/image-lvweb-buz/videocut/aigc/dreamina_canvas_cli/1_0_0_72/dreamina-canvas_windows_amd64.exe',
    sha256: '9a4d93cd876513e4fd0cfa8ebe5e2f4db4ddb4c6e9bc12a8ab17dbba88b6d9e2',
    version: /\b1\.4\.2\b/
  }
};

function managedToolCommand(root, name) {
  if (process.platform !== 'win32' || process.arch !== 'x64') return null;
  const tool = Object.values(MANAGED_TOOLS).find((item) => item.binary === name);
  return tool
    ? { path: path.join(root, tool.dir, ...tool.executable), prefix: tool.prefix || [] }
    : null;
}

function pythonCommand(resolve) {
  for (const name of ['python', 'python3', 'py']) {
    const executable = resolve(name);
    if (executable) return { executable, args: name === 'py' ? ['-3'] : [] };
  }
  return null;
}

function windowsTar() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
}

function canInstallManagedTool(channel, resolve) {
  if (
    !Object.hasOwn(MANAGED_TOOLS, channel) ||
    process.platform !== 'win32' ||
    process.arch !== 'x64'
  )
    return false;
  if (channel === 'runninghub') return !!pythonCommand(resolve);
  if (channel === 'libtv') return fs.existsSync(windowsTar());
  return true;
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

async function download(tool, destination, signal, fetchImpl) {
  const response = await fetchImpl(tool.url, {
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
  });
  if (!response.ok || !response.body)
    fail('CLI_DOWNLOAD_FAILED', '暂时无法从官方地址下载 CLI，请检查网络后重试。');
  const hash = createHash('sha256');
  let bytes = 0;
  await pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.length;
        if (bytes > 100 * 1024 * 1024)
          fail('CLI_DOWNLOAD_INVALID', '下载文件超出预期大小，请查看官方安装说明。');
        hash.update(chunk);
        yield chunk;
      }
    },
    fs.createWriteStream(destination, { flags: 'wx' }),
    { signal }
  );
  if (hash.digest('hex') !== tool.sha256)
    fail('CLI_DOWNLOAD_INVALID', '下载文件未通过完整性校验，请查看官方安装说明。');
}

async function installManagedTool(channel, { root, execute, resolve, signal, fetchImpl = fetch }) {
  if (!canInstallManagedTool(channel, resolve))
    fail('CLI_INSTALL_GUIDE', '请查看此系统的官方 CLI 安装说明。');
  const tool = MANAGED_TOOLS[channel];
  fs.mkdirSync(root, { recursive: true });
  root = fs.realpathSync(root);
  const target = path.join(root, tool.dir);
  if (fs.existsSync(target))
    fail('CLI_INSTALL_OCCUPIED', '工具安装目录已存在，请先重新检测或查看官方安装说明。');
  const stage = fs.mkdtempSync(path.join(root, '.cli-install-'));
  const stagedTool = path.join(stage, 'tool');
  const executable = path.join(stagedTool, ...tool.executable);
  const env = {
    TEMP: stage,
    TMP: stage,
    TMPDIR: stage,
    PIP_CONFIG_FILE: 'NUL',
    PYTHONUTF8: '1'
  };
  const call = async (binary, args, cwd = stage, timeoutMs = 60_000) => {
    const result = await execute(binary, args, { cwd, env, signal, timeoutMs });
    if (result.timedOut || result.code !== 0)
      fail('CLI_INSTALL_STEP_FAILED', 'CLI 安装未完成，请检查运行环境或查看官方安装说明。');
    return result.stdout;
  };
  try {
    if (channel === 'runninghub') {
      const python = pythonCommand(resolve);
      const version = await call(python.executable, [
        ...python.args,
        '-I',
        '-c',
        'import sys; print(sys.version_info >= (3, 10))'
      ]);
      if (version.trim() !== 'True')
        fail('CLI_PYTHON_VERSION', '安装 RunningHub CLI 需要 Python 3.10 或更新版本。');
      const archive = path.join(stage, 'runninghub.zip');
      await download(tool, archive, signal, fetchImpl);
      await call(python.executable, [...python.args, '-I', '-m', 'venv', stagedTool]);
      await call(
        executable,
        [
          '-I',
          '-m',
          'pip',
          '--isolated',
          '--disable-pip-version-check',
          'install',
          '--index-url',
          'https://pypi.org/simple',
          '--no-input',
          '--no-cache-dir',
          archive
        ],
        stage,
        300_000
      );
    } else {
      fs.mkdirSync(stagedTool);
      if (channel === 'libtv') {
        const archive = path.join(stage, 'libtv.zip');
        await download(tool, archive, signal, fetchImpl);
        await call(
          windowsTar(),
          ['-xf', archive, '--strip-components', '1', tool.entry],
          stagedTool
        );
      } else {
        await download(tool, executable, signal, fetchImpl);
      }
    }
    const version = await call(executable, [...(tool.prefix || []), '--version']);
    if (!tool.version.test(version))
      fail('CLI_VERSION_MISMATCH', 'CLI 版本与已校验安装包不一致，请查看官方安装说明。');
    signal.throwIfAborted();
    fs.renameSync(stagedTool, target);
    return { code: 0 };
  } finally {
    // The cleanup target is the directory this run created inside the tools root.
    if (path.dirname(fs.realpathSync(stage)).toLowerCase() === root.toLowerCase())
      fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { canInstallManagedTool, installManagedTool, managedToolCommand };
