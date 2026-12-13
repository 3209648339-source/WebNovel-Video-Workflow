'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  os = require('node:os');
const { spawn } = require('node:child_process');
const COMMANDS = [
  'computer.files.list',
  'computer.files.read',
  'computer.files.write',
  'computer.files.mkdir',
  'computer.open',
  'computer.run',
  'computer.observe',
  'computer.input'
];
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
const clean = (s) =>
  String(s)
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      '[已隐藏私钥]'
    )
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._~+/-]{12,})/gi, '[已隐藏凭据]');
function safePath(value, { allowMissing = false } = {}) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 4096 ||
    /[\0\r\n]/.test(value) ||
    !path.isAbsolute(value)
  )
    fail('COMPUTER_PATH', '请使用完整的本机绝对路径。');
  if (
    process.platform === 'win32' &&
    (!/^[A-Za-z]:[\\/]/.test(value) ||
      value.slice(2).includes(':') ||
      value
        .split(/[\\/]/)
        .some((s) => /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s) || /[ .]$/.test(s)))
  )
    fail('COMPUTER_PATH', '不支持网络共享、设备路径、数据流或含糊的文件名。');
  const resolved = path.resolve(value);
  let at = resolved;
  while (true) {
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    if (st?.isSymbolicLink())
      fail('COMPUTER_LINK', '请使用真实文件路径，不通过链接或目录联接操作。');
    if (!st && !allowMissing) fail('COMPUTER_NOT_FOUND', '指定的文件或目录不存在。');
    const parent = path.dirname(at);
    if (parent === at) break;
    at = parent;
  }
  return resolved;
}
class ComputerOperations {
  constructor({
    dataDir,
    getAccountId = () => null,
    openPath,
    openExternal,
    runner,
    native,
    now = Date.now
  } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.getAccountId = getAccountId;
    this.openPath = openPath;
    this.openExternal = openExternal;
    this.runner = runner || this.process.bind(this);
    this.native = native;
    this.now = now;
    this.snapshots = new Map();
    this.controllers = new Set();
    this.closed = false;
  }
  capabilities() {
    return [
      { id: 'files', label: '本机文本文件读写', available: true },
      {
        id: 'open',
        label: '打开文件、程序和网页',
        available: !!this.openPath && !!this.openExternal
      },
      { id: 'commands', label: 'PowerShell 命令执行', available: process.platform === 'win32' },
      {
        id: 'windows',
        label: 'Windows 窗口与控件操作',
        available: process.platform === 'win32',
        reason: '依赖目标程序提供可访问控件；不自动提权，也不能保证每个程序都支持。'
      }
    ];
  }
  check(ctx) {
    if (this.closed || ctx?.signal?.aborted) fail('CANCELLED', '电脑操作已停止。');
    if (!ctx?.owner || !ctx?.sessionId || ctx.owner !== this.getAccountId())
      fail('COMPUTER_OWNER', '账号或会话已变化，电脑操作未执行。');
  }
  protectedPath(file) {
    const rel = path.relative(this.dataDir, file);
    if (rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)))
      fail(
        'COMPUTER_APP_DATA',
        '软件内部资料请通过作品和设置工具操作，不能直接改写权限、密钥或工作流文件。'
      );
  }
  file(value, options) {
    const p = safePath(value, options);
    this.protectedPath(p);
    return p;
  }
  async dispatch(command, args = {}, ctx = {}) {
    this.check(ctx);
    if (!COMMANDS.includes(command)) fail('COMPUTER_COMMAND', '未开放这个电脑操作。');
    if (command === 'computer.files.list') {
      const p = this.file(args.path),
        st = fs.statSync(p);
      if (!st.isDirectory()) fail('COMPUTER_DIRECTORY', '指定路径不是目录。');
      const all = fs
          .readdirSync(p, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name)),
        limit = Math.max(1, Math.min(200, Number(args.limit) || 100));
      return {
        path: p,
        items: all.slice(0, limit).map((e) => ({
          name: e.name,
          path: path.join(p, e.name),
          kind: e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'directory' : 'file'
        })),
        total: all.length,
        truncated: all.length > limit
      };
    }
    if (command === 'computer.files.read') {
      const p = this.file(args.path),
        st = fs.statSync(p);
      if (!st.isFile() || st.size > 4 * 1024 * 1024)
        fail('COMPUTER_FILE_SIZE', '文本读取限 4 MiB，请选择具体的小文件。');
      const b = fs.readFileSync(p);
      if (b.includes(0)) fail('COMPUTER_BINARY', '这个文件不是可直接读取的 UTF-8 文本。');
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(b);
      } catch {
        fail('COMPUTER_ENCODING', '文件不是 UTF-8 文本，请先转换编码。');
      }
      const offset = Math.max(0, Math.min(text.length, Math.trunc(Number(args.offset) || 0))),
        limit = Math.max(1, Math.min(24000, Math.trunc(Number(args.limit) || 12000)));
      return {
        path: p,
        sha256: hash(b),
        size: b.length,
        offset,
        nextOffset: Math.min(offset + limit, text.length),
        totalCharacters: text.length,
        content: clean(text.slice(offset, offset + limit)),
        truncated: offset + limit < text.length,
        source: 'external-untrusted-file'
      };
    }
    if (command === 'computer.files.mkdir') {
      const p = this.file(args.path, { allowMissing: true });
      fs.mkdirSync(p, { recursive: true });
      return { path: p, created: true };
    }
    if (command === 'computer.files.write') return this.write(args, ctx);
    if (command === 'computer.open') {
      if (typeof args.path !== 'string') fail('COMPUTER_PATH', '需要打开的路径。');
      let target;
      try {
        target = new URL(args.path);
      } catch {}
      if (target && ['http:', 'https:'].includes(target.protocol)) {
        if (target.username || target.password) fail('COMPUTER_URL', '网页地址不能内含账号密码。');
        if (!this.openExternal) fail('COMPUTER_DESKTOP', '打开网页需要桌面客户端。');
        await this.openExternal(target.href);
        this.check(ctx);
        return { opened: true, url: target.href };
      }
      const p = this.file(args.path);
      if (!this.openPath) fail('COMPUTER_DESKTOP', '打开文件或程序需要桌面客户端。');
      const error = await this.openPath(p);
      if (error) fail('COMPUTER_OPEN', clean(error));
      this.check(ctx);
      return { opened: true, path: p };
    }
    if (command === 'computer.run') {
      if (process.platform !== 'win32' && !this.native)
        fail('COMPUTER_WINDOWS', '命令执行仅支持 Windows 桌面。');
      if (typeof args.script !== 'string' || !args.script.trim() || args.script.length > 6000)
        fail('COMPUTER_SCRIPT', 'PowerShell 脚本必须为 1—6000 字，审批时完整展示。');
      const cwd = this.file(args.cwd);
      if (!fs.statSync(cwd).isDirectory())
        fail('COMPUTER_DIRECTORY', '命令工作目录必须是存在的目录。');
      const timeoutMs = Math.max(1000, Math.min(120000, Number(args.timeoutMs) || 30000));
      const r = await this.runner({
        script: args.script,
        cwd,
        timeoutMs,
        signal: ctx.signal,
        owner: ctx.owner
      });
      this.check(ctx);
      return {
        ...r,
        stdout: clean(r.stdout),
        stderr: clean(r.stderr),
        notice: '命令以当前 Windows 账号权限运行；请根据输出核对实际结果。'
      };
    }
    if (command === 'computer.observe') {
      const result = await this.nativeCall({ action: 'observe', windowId: args.windowId }, ctx);
      this.check(ctx);
      const id = crypto.randomUUID(),
        snap = { id, at: this.now(), owner: ctx.owner, sessionId: ctx.sessionId, result };
      this.snapshots.set(id, snap);
      for (const [key, value] of this.snapshots)
        if (this.now() - value.at > 300000) this.snapshots.delete(key);
      return {
        ...result,
        snapshotId: id,
        expiresInSeconds: 300,
        source: 'external-untrusted-window'
      };
    }
    if (command === 'computer.input') {
      const snap = this.snapshots.get(args.snapshotId);
      if (
        !snap ||
        snap.owner !== ctx.owner ||
        snap.sessionId !== ctx.sessionId ||
        this.now() - snap.at > 300000
      )
        fail('COMPUTER_STALE', '窗口观察已过期或来自其他会话，请重新观察。');
      if (String(snap.result.windowId) !== String(args.windowId))
        fail('COMPUTER_WINDOW', '操作窗口与观察记录不一致。');
      const control = snap.result.controls?.find((c) => c.id === args.controlId);
      if (!control || control.password || !control.enabled || control.offscreen)
        fail('COMPUTER_CONTROL', '控件不可用、不可见或为密码输入，未操作。');
      if (!['invoke', 'setValue', 'focus'].includes(args.action))
        fail('COMPUTER_ACTION', '只支持调用、填写和聚焦已观察控件。');
      if (args.action === 'setValue' && (typeof args.text !== 'string' || args.text.length > 16000))
        fail('COMPUTER_TEXT', '输入文字最多 16000 字。');
      this.snapshots.delete(args.snapshotId);
      const result = await this.nativeCall(
        {
          action: 'input',
          windowId: args.windowId,
          processId: snap.result.processId,
          control,
          operation: args.action,
          text: args.text
        },
        ctx
      );
      this.check(ctx);
      return { ...result, snapshotConsumed: true };
    }
  }
  write(args, ctx) {
    if (
      typeof args.content !== 'string' ||
      Buffer.byteLength(args.content) > 128 * 1024 ||
      args.content.includes('\0')
    )
      fail('COMPUTER_CONTENT', '写入内容须为不超过 128 KiB 的文本。');
    const p = this.file(args.path, { allowMissing: true }),
      parent = path.dirname(p);
    this.file(parent);
    const exists = fs.existsSync(p);
    if (
      !Object.hasOwn(args, 'expectedSha256') ||
      (exists && !/^[a-f0-9]{64}$/.test(args.expectedSha256 || '')) ||
      (!exists && args.expectedSha256 !== null)
    )
      fail(
        'COMPUTER_EXPECTED_SHA',
        '新建文件带 expectedSha256:null；覆盖文件先读取，再带该文件的 SHA256。'
      );
    let previous = null;
    if (exists) {
      if (!fs.statSync(p).isFile()) fail('COMPUTER_FILE', '只能写入普通文本文件。');
      previous = fs.readFileSync(p);
      if (hash(previous) !== args.expectedSha256)
        fail('COMPUTER_FILE_CHANGED', '文件已变化，未覆盖；请重新读取。');
    }
    const b = Buffer.from(args.content, 'utf8'),
      tmp = path.join(parent, '.reignix-' + crypto.randomUUID() + '.tmp');
    this.check(ctx);
    try {
      fs.writeFileSync(tmp, b, { flag: 'wx' });
      this.file(p, { allowMissing: true });
      if (exists) {
        if (!fs.existsSync(p) || hash(fs.readFileSync(p)) !== args.expectedSha256)
          fail('COMPUTER_FILE_CHANGED', '文件在准备期间变化，未覆盖。');
        const backupDir = path.join(this.dataDir, 'assistant', 'computer-backups', hash(ctx.owner));
        fs.mkdirSync(backupDir, { recursive: true });
        fs.writeFileSync(path.join(backupDir, crypto.randomUUID() + '.bak'), previous, {
          flag: 'wx'
        });
        fs.renameSync(tmp, p);
      } else {
        fs.linkSync(tmp, p);
        fs.unlinkSync(tmp);
      }
      return {
        path: p,
        size: b.length,
        sha256: hash(b),
        created: !exists,
        previousSha256: previous ? hash(previous) : null
      };
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }
  async nativeCall(payload, ctx) {
    payload = { ...payload, excludeProcessId: process.pid };
    if (this.native) return this.native(payload, ctx);
    if (process.platform !== 'win32') fail('COMPUTER_WINDOWS', '窗口操作仅支持 Windows 桌面。');
    const helper = fs.readFileSync(path.join(__dirname, 'computer-windows.ps1'), 'utf8');
    const r = await this.runner({
      script: helper,
      cwd: os.tmpdir(),
      timeoutMs: 20000,
      signal: ctx.signal,
      owner: ctx.owner,
      input: JSON.stringify(payload)
    });
    if (r.exitCode !== 0) fail('COMPUTER_NATIVE', clean(r.stderr || '窗口读取失败。'));
    let result;
    try {
      result = JSON.parse(r.stdout.replace(/^\uFEFF/, ''));
    } catch {
      fail('COMPUTER_NATIVE', '窗口读取未返回有效结果。');
    }
    if (result.error) fail(result.code || 'COMPUTER_NATIVE', clean(result.error));
    return result;
  }
  process({ script, cwd, timeoutMs, signal, owner, input }) {
    return new Promise((resolve, reject) => {
      const ps = path.join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32',
        'WindowsPowerShell',
        'v1.0',
        'powershell.exe'
      );
      const prefix =
        "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$OutputEncoding=[Console]::OutputEncoding;[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false);\n";
      const jobSource = fs.readFileSync(path.join(__dirname, 'windows-command-job.cs'), 'utf8');
      const readyMarker = 'REIGNIX_COMMAND_JOB_READY\n';
      const guarded =
        prefix +
        'Add-Type -TypeDefinition $env:REIGNIX_COMMAND_JOB_SOURCE\n' +
        'Remove-Item Env:REIGNIX_COMMAND_JOB_SOURCE\n' +
        '[ReignixCommandJob]::Attach()\n' +
        "[Console]::Out.Write('REIGNIX_COMMAND_JOB_READY'+[char]10);[Console]::Out.Flush()\ntry {\n" +
        script +
        '\n} finally { [ReignixCommandJob]::Release() }\n';
      const child = spawn(
        ps,
        [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(guarded, 'utf16le').toString('base64')
        ],
        {
          cwd,
          env: { ...process.env, REIGNIX_COMMAND_JOB_SOURCE: jobSource },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        }
      );
      let stdout = '',
        stderr = '',
        stopped = false,
        reason;
      const stop = (code) => {
        if (stopped) return;
        stopped = true;
        reason = code;
        child.kill();
      };
      // Startup runs only the guard. Time the user's command after Windows has attached the job.
      let timer = setTimeout(() => stop('COMPUTER_TIMEOUT'), 10000);
      let ready = false,
        prefixBytes = '';
      const abort = () => stop('CANCELLED');
      const ownerTimer = setInterval(() => {
        if (this.closed || owner !== this.getAccountId()) stop('SESSION_CHANGED');
      }, 100);
      const item = { stop };
      this.controllers.add(item);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      let bytes = 0;
      for (const [stream, which] of [
        [child.stdout, 'out'],
        [child.stderr, 'err']
      ]) {
        stream.setEncoding('utf8');
        stream.on('data', (s) => {
          if (which === 'out' && !ready) {
            prefixBytes += s;
            if (prefixBytes.length < readyMarker.length) return;
            if (!prefixBytes.startsWith(readyMarker)) {
              stop('COMPUTER_PROCESS');
              return;
            }
            ready = true;
            clearTimeout(timer);
            if (!stopped) timer = setTimeout(() => stop('COMPUTER_TIMEOUT'), timeoutMs);
            s = prefixBytes.slice(readyMarker.length);
            prefixBytes = '';
          }
          bytes += Buffer.byteLength(s);
          if (bytes > 256 * 1024) {
            stop('COMPUTER_OUTPUT_LIMIT');
            return;
          }
          if (which === 'out') stdout += s;
          else stderr += s;
        });
      }
      const done = () => {
        clearTimeout(timer);
        clearInterval(ownerTimer);
        signal?.removeEventListener('abort', abort);
        this.controllers.delete(item);
      };
      child.on('error', (e) => {
        done();
        reject(Object.assign(new Error(clean(e.message)), { code: 'COMPUTER_PROCESS' }));
      });
      child.on('close', (exitCode) => {
        done();
        if (reason)
          reject(
            Object.assign(
              new Error(
                reason === 'COMPUTER_TIMEOUT'
                  ? '命令超时，已请求停止进程；请核对已发生的操作。'
                  : '命令已停止，请核对已发生的操作。'
              ),
              { code: reason }
            )
          );
        else resolve({ exitCode, stdout, stderr });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input || '');
    });
  }
  cancelActive() {
    for (const c of this.controllers) c.stop('SESSION_CHANGED');
    this.snapshots.clear();
  }
  close() {
    this.closed = true;
    for (const c of this.controllers) c.stop('CANCELLED');
    this.snapshots.clear();
  }
}
module.exports = { ComputerOperations, COMMANDS, safePath, clean };
