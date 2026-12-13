'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const paths = require('./project-paths.cjs');

function developmentEnvironment() {
  const { artifactRoot, cacheRoot, tempRoot, artifactChild } = paths;
  const npmCache = artifactChild(cacheRoot, 'npm');
  const electronCache = artifactChild(cacheRoot, 'electron');
  const builderCache = artifactChild(cacheRoot, 'electron-builder');
  for (const directory of [tempRoot, npmCache, electronCache, builderCache]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  return {
    ...process.env,
    REIGNIX_ARTIFACT_ROOT: artifactRoot,
    TMP: tempRoot,
    TEMP: tempRoot,
    TMPDIR: tempRoot,
    npm_config_cache: npmCache,
    electron_config_cache: electronCache,
    ELECTRON_CACHE: electronCache,
    ELECTRON_BUILDER_CACHE: builderCache
  };
}

function npmCommand() {
  const npmCli =
    process.env.npm_execpath ||
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (fs.existsSync(npmCli)) return [process.execPath, npmCli, 'ci'];
  if (process.platform !== 'win32') return ['npm', 'ci'];
  throw new Error('找不到 Node 安装目录中的 npm-cli.js，请从 npm run deps:install 启动。');
}

function run() {
  const [action, ...options] = process.argv.slice(2);
  const node = (...args) => [process.execPath, ...args];
  const build = (target) =>
    node(
      require.resolve('electron-builder/out/cli/cli.js'),
      '--config',
      'build/electron-builder.cjs',
      '--win',
      target
    );
  const commands = {
    deps: npmCommand,
    postinstall: () => node('node_modules/electron/install.js'),
    start: () => node(require.resolve('electron/cli.js'), '.'),
    serve: () => node('app/server.cjs'),
    test: () =>
      node('--test', '--test-concurrency=4', ...(options.length ? options : ['tests/*.test.cjs'])),
    build: () => build('nsis'),
    'build:dir': () => build('dir')
  };
  if (!Object.hasOwn(commands, action) || (options.length && action !== 'test')) {
    throw new Error(
      '用法：node scripts/development.cjs deps|postinstall|start|serve|test|build|build:dir'
    );
  }
  const [file, ...args] = commands[action]();
  const child = spawn(file, args, {
    cwd: paths.root,
    env: developmentEnvironment(),
    stdio: 'inherit',
    windowsHide: true
  });
  child.once('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}

module.exports = { developmentEnvironment };
if (require.main === module) run();
