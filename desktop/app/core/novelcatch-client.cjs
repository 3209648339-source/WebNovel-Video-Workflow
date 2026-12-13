'use strict';
const { validateArguments } = require('./mcp-argument-validation.cjs');
const ENDPOINT = 'https://novelcatch.com/api/mcp';
const READ_TOOLS = new Set([
  'scan_books',
  'get_rank',
  'get_topic_overview',
  'get_hotwords',
  'search_books',
  'find_benchmark_books',
  'get_short_books',
  'get_books',
  'get_debut_books',
  'get_glossary'
]);
const plain = (value) => value && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
function redact(value, secret = '') {
  let text = JSON.stringify(value);
  if (secret) text = text.split(secret).join('[已隐藏]');
  return JSON.parse(text.replace(/compass_mcp_[A-Za-z0-9]+/g, '[已隐藏]'));
}
async function responseText(response, max = 2000000) {
  const reader = response.body?.getReader();
  if (!reader) fail('NOVELCATCH_RESPONSE', '接口没有返回可读取的内容。');
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) fail('NOVELCATCH_RESPONSE', '返回内容过大，请缩小查询范围。');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
}
class NovelCatchClient {
  constructor({ token, fetcher = fetch, signal }) {
    this.token = token;
    this.fetcher = fetcher;
    this.signal = signal;
    this.seq = 0;
    this.session = '';
    this.protocol = '';
  }
  async rpc(method, params, notification = false) {
    const id = ++this.seq;
    const headers = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json'
    };
    if (this.session) headers['Mcp-Session-Id'] = this.session;
    if (this.protocol) headers['MCP-Protocol-Version'] = this.protocol;
    const response = await this.fetcher(ENDPOINT, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: this.signal,
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(notification ? {} : { id }),
        method,
        ...(params ? { params } : {})
      })
    });
    if (![200, 202, 204].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      const hint =
        {
          401: '连接密钥失效，请重新配置。',
          403: '账号没有当前查询权限，请检查会员状态。',
          429: '查询额度或频率已达限制，请按来源提示稍后重试。',
          503: '来源暂时繁忙，本次没有自动重试，避免重复计次。'
        }[response.status] || '来源请求失败，请稍后手动重试。';
      throw Object.assign(new Error(`NovelCatch HTTP ${response.status}：${hint}`), {
        code: 'NOVELCATCH_HTTP',
        upstreamStatus: response.status
      });
    }
    const session = response.headers.get('mcp-session-id');
    if (session) {
      if (session.length > 4096 || /[\r\n]/.test(session))
        fail('NOVELCATCH_RESPONSE', '接口会话标识无效。');
      this.session = session;
    }
    if (notification || response.status === 204) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const text = await responseText(response);
    let message;
    try {
      if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
        const events = text.replace(/\r\n|\r/g, '\n').split('\n\n');
        const matches = events
          .map((event) =>
            event
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart())
              .join('\n')
          )
          .filter(Boolean)
          .map((event) => JSON.parse(event))
          .filter((event) => event.id === id);
        if (matches.length !== 1) throw Error('response count');
        [message] = matches;
      } else message = JSON.parse(text);
    } catch {
      fail('NOVELCATCH_RESPONSE', '接口没有返回有效 MCP 内容，本次未重试。');
    }
    if (message?.id !== id || message?.jsonrpc !== '2.0')
      fail('NOVELCATCH_RESPONSE', '接口响应与本次查询不匹配。');
    if (message.error) fail('NOVELCATCH_RPC', '来源拒绝了本次参数或查询，请检查实时工具规范。');
    return redact(message.result, this.token);
  }
  async initialize() {
    const value = await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'reignix-personal-research', version: '1.0.0' }
    });
    if (!['2024-11-05', '2025-03-26', '2025-06-18'].includes(value?.protocolVersion))
      fail('NOVELCATCH_PROTOCOL', '来源使用了尚未支持的 MCP 版本。');
    this.protocol = value.protocolVersion;
    await this.rpc('notifications/initialized', undefined, true);
  }
  async catalog() {
    const result = await this.rpc('tools/list', {});
    if (!Array.isArray(result?.tools) || result.tools.length > 64 || result.nextCursor)
      fail('NOVELCATCH_CATALOG', '工具目录不完整，请更新连接后再查。');
    this.tools = result.tools.filter(
      (tool) => READ_TOOLS.has(tool.name) && plain(tool.inputSchema)
    );
    return { endpoint: ENDPOINT, tools: this.tools, personalOnly: true };
  }
  async call(tool, args) {
    const selected = this.tools?.find((item) => item.name === tool);
    if (!selected || !READ_TOOLS.has(tool)) fail('NOVELCATCH_TOOL', '此工具未向个人只读查询开放。');
    validateArguments(args, selected.inputSchema);
    const result = await this.rpc('tools/call', { name: tool, arguments: args });
    if (result?.isError)
      fail(
        'NOVELCATCH_TOOL_ERROR',
        '来源未完成此次查询，请检查条件、会员权限或额度；本次未自动重试。'
      );
    let data = result?.structuredContent;
    if (!plain(data)) {
      try {
        data = JSON.parse(result?.content?.find((item) => item.type === 'text')?.text);
      } catch {}
    }
    if (!plain(data)) fail('NOVELCATCH_RESPONSE', '来源没有返回可核验的结构化数据。');
    if (
      (data.diagnostics || []).some((item) =>
        /quota|throttl|rate_limit|page_limit/.test(item.code || '')
      )
    )
      fail('NOVELCATCH_LIMIT', '来源已提示额度或频率限制，本次取数已停止。');
    return data;
  }
}
module.exports = { NovelCatchClient, READ_TOOLS, ENDPOINT, validateArguments };
