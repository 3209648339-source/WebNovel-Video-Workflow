'use strict';

const { EventEmitter } = require('node:events');
const { createInterface } = require('node:readline');
const { spawnCli, terminateCli } = require('./cli-process.cjs');

function codexError(code, message) {
  return Object.assign(new Error(message), { code });
}

function scopedEnvironment(home) {
  // The official CLI inherits the OS and network environment, but never another
  // provider's credentials, login directory, config overrides or API routes.
  const safe =
    /^(?:path|pathext|systemdrive|systemroot|windir|comspec|appdata|localappdata|userprofile|home|homedrive|homepath|temp|tmp|tmpdir|https_proxy|http_proxy|no_proxy|ssl_cert_file|ssl_cert_dir|lang|lc_all)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => safe.test(key)));
  return { ...env, CODEX_HOME: home };
}

class CodexRpc extends EventEmitter {
  constructor({ directory, version, signal, launch = spawnCli }) {
    super();
    this.pending = new Map();
    this.serial = 0;
    this.signal = signal;
    const { child } = launch(
      'codex',
      [
        'app-server',
        '--listen',
        'stdio://',
        '-c',
        'cli_auth_credentials_store="keyring"',
        '-c',
        'forced_login_method="chatgpt"',
        '-c',
        'web_search="disabled"',
        '--disable',
        'shell_tool',
        '--disable',
        'unified_exec',
        '--disable',
        'apps',
        '--disable',
        'plugins'
      ],
      {
        cwd: directory,
        env: scopedEnvironment(directory),
        cleanEnv: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        signal
      }
    );
    this.child = child;
    this.lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines.on('line', (line) => this.receive(line));
    child.stdin.on('error', () => this.close('CLI_DISCONNECTED'));
    child.once('error', () => this.close('CLI_DISCONNECTED'));
    child.once('exit', () => this.close('CLI_DISCONNECTED'));
    this.abort = () => this.close('CLI_CANCELLED');
    signal?.addEventListener('abort', this.abort, { once: true });
    if (signal?.aborted) this.abort();
    this.ready = this.request('initialize', {
      clientInfo: { name: 'reignix', title: 'REIGNIX', version }
    }).then(() => this.send({ method: 'initialized' }));
  }

  send(message) {
    if (this.closed) throw codexError(this.closed, '本机 Codex 连接已经关闭。');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  receive(line) {
    if (line.length > 8 * 1024 * 1024) {
      this.close('CLI_RESPONSE_LIMIT');
      return;
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.method) {
      if ('id' in message) {
        this.send({
          id: message.id,
          error: { code: -32601, message: 'Interactive tools are unavailable.' }
        });
      } else {
        this.emit('notification', message.method, message.params || {});
      }
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      // Provider errors can contain private account information or a URL.
      pending.reject(
        codexError('CLI_RPC_FAILED', '本机 Codex 未能完成此操作，请检查登录或型号后重试。')
      );
    } else {
      pending.resolve(message.result);
    }
  }

  request(method, params, timeoutMs = 45000) {
    if (this.closed) return Promise.reject(codexError(this.closed, '本机 Codex 连接已经关闭。'));
    return new Promise((resolve, reject) => {
      const id = ++this.serial;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(codexError('CLI_TIMEOUT', '等待本机 Codex 超时，请重试。'));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, method, ...(params === undefined ? {} : { params }) });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  close(code = 'CLI_CLOSED') {
    if (this.closed) return;
    this.closed = code;
    this.signal?.removeEventListener('abort', this.abort);
    this.lines.close();
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(codexError(code, '本机 Codex 连接已经关闭。'));
    }
    this.pending.clear();
    this.emit('closed', code);
    if (code === 'CLI_CLOSED') {
      this.child.stdin.end();
      const timer = setTimeout(() => terminateCli(this.child), 2000);
      timer.unref?.();
    } else {
      terminateCli(this.child);
    }
  }
}

module.exports = { CodexRpc, codexError, scopedEnvironment };
