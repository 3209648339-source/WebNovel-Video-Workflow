#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { VERSION } = require('./core/releases.cjs');
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
// Discovery follows the desktop/server profile. A connector never migrates data.
function resolveConnectionFile() {
  return args.includes('--connection')
    ? value('--connection')
    : path.join(
        process.env.SJ_DATA_DIR
          ? path.resolve(process.env.SJ_DATA_DIR)
          : require('./core/profile-default-path.cjs').readDefaultProfile(),
        'agent-connection.json'
      );
}
async function call(command, input = {}, key) {
  const connectionFile = resolveConnectionFile();
  const c = JSON.parse(fs.readFileSync(connectionFile, 'utf8'));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(c.baseUrl)) throw new Error('连接文件中的本机地址无效');
  const videoRequestId = command === 'generation.video.execute' ? input?.requestId : undefined;
  const res = await fetch(c.baseUrl + '/api/command', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + (process.env.REIGNIX_AGENT_TOKEN || c.token),
      'Content-Type': 'application/json',
      'Idempotency-Key': key || videoRequestId || crypto.randomUUID()
    },
    body: JSON.stringify({ command, args: input }),
    signal: AbortSignal.timeout(60000)
  });
  const data = await res.json();
  if (!data.ok)
    throw new Error(`${data.error?.code || 'FAILED'}: ${data.error?.message || '请求失败'}`);
  return data.result;
}
const tool = {
  name: 'shengjiang_command',
  description:
    '操作本机 REIGNIX。先用 agent.catalog 核对权限与作品范围，指定作品用 project.context。用户明确下达生成视频指令且连接已获授权时，先用 generation.video.models 读取型号，调用 generation.video.execute 并带稳定 requestId，随后查询实际任务状态和已入库素材。修改作品时带当前 expectedRevision。文字委托先领取 request 并提交候选。',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      args: { type: 'object' },
      idempotencyKey: { type: 'string' }
    },
    required: ['command'],
    additionalProperties: false
  }
};
async function handle(m) {
  if (m.method === 'initialize')
    return {
      protocolVersion: m.params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'shengjiang-studio', version: VERSION }
    };
  if (m.method === 'ping') return {};
  if (m.method === 'tools/list') return { tools: [tool] };
  if (m.method === 'tools/call') {
    if (m.params?.name !== tool.name) throw new Error('未知工具');
    try {
      const a = m.params.arguments || {},
        result = await call(a.command, a.args, a.idempotencyKey);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false };
    } catch (e) {
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }
  }
  throw new Error('不支持的方法');
}
if (args.includes('--mcp')) {
  // Electron's browser process exposes an already-ending placeholder stdin.
  // Use the inherited fd 0 pipe directly; this opens no file and needs no global Node.
  const input =
    process.versions.electron && !Number.isInteger(process.stdin.fd)
      ? fs.createReadStream(null, { fd: 0, autoClose: false })
      : process.stdin;
  input.on('error', () => {
    process.stderr.write('MCP 标准输入连接失败。\n');
    process.exit(1);
  });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('close', () => {
    if (process.versions.electron) process.exit(0);
  });
  rl.on('line', async (line) => {
    let m;
    try {
      m = JSON.parse(line);
      if (!('id' in m)) return;
      const result = await handle(m);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n');
    } catch (e) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: m?.id ?? null,
          error: { code: -32603, message: e.message }
        }) + '\n'
      );
    }
  });
} else if (args.includes('--call')) {
  const input = args.includes('--args-file')
    ? JSON.parse(fs.readFileSync(value('--args-file'), 'utf8'))
    : {};
  call(value('--call'), input, args.includes('--key') ? value('--key') : undefined)
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
} else
  console.log(
    'REIGNIX Agent 连接器\n--connection <连接文件> --call agent.catalog\n--call <命令> --args-file <参数.json> [--key <幂等标识>]\n--mcp：通过标准输入输出提供 MCP 工具；不输出访问凭据。'
  );
