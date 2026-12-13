'use strict';
// HTTP/SSE transport only. It never executes tools, writes a project or treats a
// disconnected generation as a complete response. Retry only explicit rejection
// statuses; an uncertain POST or any partially generated response is not replayed.
const crypto = require('node:crypto');
const PROVIDER_TRANSPORT = Symbol('provider-transport');
const MAX_JSON_BYTES = 2 * 1024 * 1024,
  MAX_STREAM_BYTES = 16 * 1024 * 1024,
  MAX_FRAME_CHARACTERS = 512 * 1024;
const clone = (x) => structuredClone(x),
  hash = (x) => crypto.createHash('sha256').update(x).digest('hex');
function failure(code, message) {
  return Object.assign(new Error(message), { code, assistantError: true });
}
function header(response, name) {
  try {
    return response.headers?.get?.(name) || response.headers?.[name] || null;
  } catch {
    return null;
  }
}
function positive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}
function retryAfter(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const ms = Number(text) * 1000;
    return Number.isSafeInteger(ms) ? ms : null;
  }
  if (
    !/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      text
    )
  )
    return null;
  const at = Date.parse(text);
  return Number.isFinite(at) && new Date(at).toUTCString() === text ? Math.max(0, at - now) : null;
}
function serviceFailure(data, status) {
  const source = data?.error || data || {},
    description = [source.code, source.type, source.message]
      .filter((v) => typeof v === 'string')
      .join(' ');
  if (
    /context[_ -]length[_ -]exceeded|prompt[_ -]too[_ -]long|input[_ -]too[_ -]long|maximum context length|context window.{0,50}(?:exceed|limit)|input.{0,30}(?:exceeds?|too many).{0,20}tokens/i.test(
      description
    )
  )
    return failure(
      'PROVIDER_CONTEXT_LIMIT',
      '服务商明确报告本次输入超过上下文窗口；已保留材料，需要缩小或拆分当前请求，连接重试不能解决此限制。'
    );
  if (
    /max[_ -]tokens.{0,50}(?:too (?:large|high)|exceed|at most)|output[_ -](?:token[_ -])?limit/i.test(
      description
    )
  )
    return failure(
      'PROVIDER_OUTPUT_LIMIT',
      '服务商明确报告输出预算超出该模型限制；请按模型能力调整单次输出预算。'
    );
  if (status === 499)
    return failure(
      'PROVIDER_HTTP_499',
      '服务商或网关返回 HTTP 499，表示请求连接被取消或关闭；仅凭此状态无法确认取消方。本次没有完整结果，未自动重发生成。'
    );
  return null;
}
function abortRace(promise, signal) {
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => {});
    return Promise.reject(signal.reason || failure('CANCELLED', '已取消模型请求。'));
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || failure('CANCELLED', '已取消模型请求。'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
        clearTimeout(timer);
        reject(signal.reason || failure('CANCELLED', '已取消模型请求。'));
      },
      timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
function safeRequestId(value, redact) {
  if (
    typeof value !== 'string' ||
    value.length > 200 ||
    !/^[\w.:-]+$/.test(value) ||
    redact(value) !== value
  )
    return null;
  return value;
}
const REJECTION_SCHEMA = 'shengjiang.provider-rejection.v1';
function safeErrorToken(value, redact) {
  return typeof value === 'string' &&
    /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/.test(value) &&
    !/^sk-|^bearer|api[_-]?key/i.test(value) &&
    redact(value) === value
    ? value
    : null;
}
function rejectionProof(data, { status, localRequestId, attempt, retryAfterMs, redact }) {
  const e = data?.error;
  if (
    status !== 429 ||
    !e ||
    typeof e !== 'object' ||
    Array.isArray(e) ||
    Object.keys(data).some((k) => !['error', 'type', 'id', 'request_id'].includes(k)) ||
    (data.type !== undefined && data.type !== 'error') ||
    ['id', 'request_id'].some((k) => data[k] !== undefined && !safeRequestId(data[k], redact)) ||
    Object.keys(e).some((k) => !['type', 'code', 'message', 'param'].includes(k)) ||
    ['type', 'code', 'message', 'param'].some(
      (k) => e[k] !== undefined && e[k] !== null && typeof e[k] !== 'string'
    ) ||
    !['type', 'code', 'message'].some((k) => typeof e[k] === 'string' && e[k].trim())
  )
    return null;
  const receivedAt = new Date().toISOString(),
    safeDelay =
      Number.isSafeInteger(retryAfterMs) &&
      retryAfterMs >= 0 &&
      Date.parse(receivedAt) + retryAfterMs <= 8640000000000000
        ? retryAfterMs
        : null;
  return {
    schema: REJECTION_SCHEMA,
    disposition: 'rejected_no_generation',
    httpStatus: 429,
    localRequestId,
    attempt,
    responseCompleted: true,
    errorBodyParsed: true,
    responseFormat: 'json',
    noGenerationObserved: true,
    receivedAt,
    errorType: safeErrorToken(e.type, redact),
    errorCode: safeErrorToken(e.code, redact),
    limitKind: 'unknown',
    retryAfterMs: safeDelay,
    retryNotBeforeAt:
      safeDelay === null ? null : new Date(Date.parse(receivedAt) + safeDelay).toISOString(),
    billingOutcome: 'unknown'
  };
}
function verifiedRejectedNoGeneration(error) {
  const t = error?.transport,
    p = t?.rejection;
  if (
    error?.code !== 'PROVIDER_HTTP_429' ||
    error.partialResponse !== undefined ||
    error.partialArtifactId ||
    t?.schema !== 'shengjiang.provider-transport.v1' ||
    t.httpStatus !== 429 ||
    t.complete !== false ||
    t.partial !== false ||
    !['eventCount', 'outputCharacters', 'reasoningCharacters', 'toolArgumentCharacters'].every(
      (k) => t[k] === 0
    ) ||
    !Array.isArray(t.attempts) ||
    !t.attempts.length ||
    !p
  )
    return null;
  const valid = (x, a) =>
    x?.schema === REJECTION_SCHEMA &&
    x.disposition === 'rejected_no_generation' &&
    x.httpStatus === 429 &&
    x.localRequestId === t.localRequestId &&
    x.attempt === a.attempt &&
    x.responseCompleted === true &&
    x.errorBodyParsed === true &&
    x.responseFormat === 'json' &&
    x.noGenerationObserved === true &&
    x.billingOutcome === 'unknown' &&
    x.limitKind === 'unknown' &&
    Number.isFinite(Date.parse(x.receivedAt)) &&
    ((x.retryAfterMs === null && x.retryNotBeforeAt === null) ||
      (Number.isSafeInteger(x.retryAfterMs) &&
        x.retryAfterMs >= 0 &&
        Date.parse(x.retryNotBeforeAt) === Date.parse(x.receivedAt) + x.retryAfterMs)) &&
    ['errorType', 'errorCode'].every(
      (k) => x[k] === null || safeErrorToken(x[k], (v) => v) === x[k]
    );
  if (
    !t.attempts.every(
      (a, i) =>
        a.httpStatus === 429 &&
        a.bytesReceived > 0 &&
        (!a.retrySuppressed || a.retrySuppressed === 'retry_after_or_total_budget') &&
        valid(a.rejection, a) &&
        a.outcome ===
          (i === t.attempts.length - 1 ? 'PROVIDER_HTTP_429' : 'explicit_rejection_retry')
    ) ||
    JSON.stringify(p) !== JSON.stringify(t.attempts.at(-1).rejection)
  )
    return null;
  return clone(p);
}

class CompletionAssembler {
  constructor(protocol) {
    this.protocol = protocol;
    this.message = { role: 'assistant', content: '' };
    this.tools = new Map();
    this.blocks = new Map();
    this.usage = {};
    this.finishReason = null;
    this.terminal = false;
    this.started = false;
    this.messageId = null;
    this.model = null;
    this.eventCount = 0;
    this.outputCharacters = 0;
    this.reasoningCharacters = 0;
    this.toolArgumentCharacters = 0;
  }
  partial() {
    const text =
        this.protocol === 'anthropic'
          ? [...this.blocks.values()]
              .filter((b) => b.type === 'text')
              .map((b) => b.text || '')
              .join('\n')
          : this.message.content || '',
      toolCalls =
        this.protocol === 'anthropic'
          ? [...this.blocks.values()]
              .filter((b) => b.type === 'tool_use')
              .map((b) => ({
                id: b.id,
                name: b.name,
                arguments: b.partialJson || JSON.stringify(b.input || {})
              }))
          : Array.from(this.tools.values()).map((t) => ({
              id: t.id,
              name: t.function.name,
              arguments: t.function.arguments
            }));
    return { protocol: this.protocol, text, toolCalls, complete: false, adoptable: false };
  }
  checkSize() {
    if (
      this.outputCharacters + this.reasoningCharacters + this.toolArgumentCharacters >
      MAX_JSON_BYTES
    )
      throw failure(
        'MODEL_RESPONSE_TOO_LARGE',
        '模型生成内容超过本次处理上限，未将半份回答标记完成。'
      );
  }
  accept(name, raw) {
    this.eventCount++;
    if (raw === '[DONE]') {
      if (this.protocol !== 'openai' || !this.finishReason)
        throw failure('PROVIDER_STREAM_PROTOCOL', '流结束标记缺少有效完成原因，未计为完成。');
      this.terminal = true;
      return;
    }
    if (!raw.trim()) return;
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw failure(
        'PROVIDER_STREAM_PROTOCOL',
        '模型流返回了无效的事件 JSON，已保留可读候选，未执行工具。'
      );
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw failure('PROVIDER_STREAM_PROTOCOL', '模型流事件结构无效。');
    if (data.error || data.type === 'error' || name === 'error')
      throw (
        serviceFailure(data, 200) ||
        failure(
          'PROVIDER_STREAM_ERROR',
          '模型服务在流中报告错误；未收到完整成功响应，未自动重发生成。'
        )
      );
    if (this.protocol === 'anthropic') this.anthropic(name, data);
    else this.openai(data);
    this.checkSize();
  }
  openai(data) {
    if (typeof data.id === 'string') {
      if (this.messageId && this.messageId !== data.id)
        throw failure('PROVIDER_STREAM_PROTOCOL', '同一模型流的响应标识发生变化。');
      this.messageId = data.id;
    }
    if (typeof data.model === 'string') this.model = data.model;
    if (data.usage && typeof data.usage === 'object') Object.assign(this.usage, data.usage);
    if (!Array.isArray(data.choices)) {
      if (data.type === 'ping') return;
      throw failure('PROVIDER_STREAM_PROTOCOL', '模型流缺少 Chat Completions choices。');
    }
    for (const choice of data.choices) {
      if (choice.index !== undefined && choice.index !== 0)
        throw failure('PROVIDER_STREAM_PROTOCOL', '本次单候选请求收到额外分支，未混合多个回答。');
      const d = choice.delta;
      if (!d || typeof d !== 'object' || Array.isArray(d))
        throw failure('PROVIDER_STREAM_PROTOCOL', '模型流增量结构无效。');
      this.started = true;
      if (d.role !== undefined && d.role !== 'assistant')
        throw failure('PROVIDER_STREAM_PROTOCOL', '模型流角色无效。');
      for (const key of ['content', 'reasoning_content', 'refusal'])
        if (d[key] !== undefined && d[key] !== null) {
          if (typeof d[key] !== 'string')
            throw failure('PROVIDER_STREAM_PROTOCOL', '模型流文本字段无效。');
          this.message[key] = (this.message[key] || '') + d[key];
          if (key === 'reasoning_content') this.reasoningCharacters += d[key].length;
          else this.outputCharacters += d[key].length;
        }
      if (d.tool_calls !== undefined) {
        if (!Array.isArray(d.tool_calls))
          throw failure('PROVIDER_STREAM_PROTOCOL', '工具增量结构无效。');
        for (const t of d.tool_calls) {
          if (!Number.isSafeInteger(t.index) || t.index < 0 || t.index >= 128)
            throw failure('PROVIDER_STREAM_PROTOCOL', '工具增量缺少有效索引。');
          let target = this.tools.get(t.index);
          if (!target) {
            target = { id: '', type: 'function', function: { name: '', arguments: '' } };
            this.tools.set(t.index, target);
          }
          if (t.id !== undefined) {
            if (typeof t.id !== 'string' || (target.id && target.id !== t.id))
              throw failure('PROVIDER_STREAM_PROTOCOL', '工具流标识发生变化。');
            target.id = t.id;
          }
          if (t.type !== undefined && t.type !== 'function')
            throw failure('PROVIDER_STREAM_PROTOCOL', '工具流类型不受支持。');
          if (t.function !== undefined) {
            if (!t.function || typeof t.function !== 'object')
              throw failure('PROVIDER_STREAM_PROTOCOL', '工具函数增量无效。');
            for (const key of ['name', 'arguments'])
              if (t.function[key] !== undefined) {
                if (typeof t.function[key] !== 'string')
                  throw failure('PROVIDER_STREAM_PROTOCOL', '工具函数增量必须是文本。');
                target.function[key] += t.function[key];
                if (key === 'arguments') this.toolArgumentCharacters += t.function[key].length;
              }
          }
        }
      }
      if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
        if (
          !['stop', 'tool_calls', 'length', 'content_filter', 'function_call'].includes(
            choice.finish_reason
          ) ||
          (this.finishReason && this.finishReason !== choice.finish_reason)
        )
          throw failure('PROVIDER_STREAM_PROTOCOL', '模型流完成原因无效或互相冲突。');
        this.finishReason = choice.finish_reason;
      }
    }
  }
  anthropic(name, data) {
    const type = data.type || name;
    if (name && name !== type)
      throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 流事件名称与内容不一致。');
    if (type === 'ping') return;
    if (type === 'message_start') {
      if (
        this.started ||
        !data.message ||
        !Array.isArray(data.message.content) ||
        data.message.content.length
      )
        throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 流起始结构无效。');
      this.started = true;
      this.messageId = data.message.id;
      this.model = data.message.model;
      Object.assign(this.usage, data.message.usage || {});
      return;
    }
    if (type === 'content_block_start') {
      if (
        !this.started ||
        !Number.isSafeInteger(data.index) ||
        data.index < 0 ||
        data.index >= 128 ||
        this.blocks.has(data.index) ||
        !data.content_block
      )
        throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 内容块起始无效。');
      const b = clone(data.content_block);
      if (!['text', 'tool_use', 'thinking', 'redacted_thinking'].includes(b.type))
        throw failure(
          'PROVIDER_STREAM_PROTOCOL',
          'Messages 返回当前未支持的内容块，未猜测或执行。'
        );
      if (b.type === 'text') {
        if (typeof b.text !== 'string')
          throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 文本块无效。');
        this.outputCharacters += b.text.length;
      }
      if (b.type === 'thinking') this.reasoningCharacters += (b.thinking || '').length;
      this.blocks.set(data.index, { ...b, _open: true, partialJson: '' });
      return;
    }
    if (type === 'content_block_delta') {
      const b = this.blocks.get(data.index),
        d = data.delta;
      if (!b?._open || !d)
        throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 内容块增量缺少有效来源。');
      if (d.type === 'text_delta' && b.type === 'text' && typeof d.text === 'string') {
        b.text += d.text;
        this.outputCharacters += d.text.length;
      } else if (
        d.type === 'input_json_delta' &&
        b.type === 'tool_use' &&
        typeof d.partial_json === 'string'
      ) {
        b.partialJson += d.partial_json;
        this.toolArgumentCharacters += d.partial_json.length;
      } else if (
        d.type === 'thinking_delta' &&
        b.type === 'thinking' &&
        typeof d.thinking === 'string'
      ) {
        b.thinking = (b.thinking || '') + d.thinking;
        this.reasoningCharacters += d.thinking.length;
      } else if (
        d.type === 'signature_delta' &&
        b.type === 'thinking' &&
        typeof d.signature === 'string'
      )
        b.signature = (b.signature || '') + d.signature;
      else throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 内容块增量类型不匹配。');
      return;
    }
    if (type === 'content_block_stop') {
      const b = this.blocks.get(data.index);
      if (!b?._open) throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 内容块停止标记无效。');
      if (b.type === 'tool_use' && b.partialJson) {
        try {
          b.input = JSON.parse(b.partialJson);
        } catch {
          throw failure(
            'PROVIDER_STREAM_PROTOCOL',
            'Messages 工具输入未形成完整 JSON，未执行工具。'
          );
        }
      }
      b._open = false;
      return;
    }
    if (type === 'message_delta') {
      if (!this.started) throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 缺少流起始事件。');
      if (data.delta?.stop_reason) {
        if (
          ![
            'end_turn',
            'max_tokens',
            'stop_sequence',
            'tool_use',
            'pause_turn',
            'refusal',
            'model_context_window_exceeded'
          ].includes(data.delta.stop_reason)
        )
          throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 完成原因无效。');
        this.finishReason = data.delta.stop_reason;
      }
      Object.assign(this.usage, data.usage || {});
      return;
    }
    if (type === 'message_stop') {
      if (!this.started || !this.finishReason || [...this.blocks.values()].some((b) => b._open))
        throw failure('PROVIDER_STREAM_PROTOCOL', 'Messages 流没有完整关闭所有内容块与完成原因。');
      this.terminal = true;
      return;
    }
    // Provider versioning permits new informational events. Unknown events do
    // not create content or completion; the required terminal flow still applies.
  }
  result() {
    if (!this.terminal)
      throw failure(
        'MODEL_STREAM_INCOMPLETE',
        '模型响应流中途结束，未收到完整结束标记；已有候选已保留，未自动重发或作为成稿。'
      );
    if (this.protocol === 'anthropic') {
      const content = [...this.blocks.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, block]) => {
          const { _open, partialJson, ...value } = block;
          return value;
        });
      return {
        id: this.messageId,
        type: 'message',
        role: 'assistant',
        model: this.model,
        content,
        stop_reason: this.finishReason,
        usage: this.usage
      };
    }
    if (this.tools.size)
      this.message.tool_calls = [...this.tools.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, t]) => t);
    return {
      id: this.messageId,
      model: this.model,
      choices: [{ index: 0, message: this.message, finish_reason: this.finishReason }],
      usage: this.usage
    };
  }
}

class SseFrames {
  constructor(accept) {
    this.accept = accept;
    this.buffer = '';
    this.event = '';
    this.data = [];
    this.dataLength = 0;
    this.stopped = false;
  }
  line(line) {
    if (!line) {
      if (this.data.length && this.accept(this.event, this.data.join('\n')) === false)
        this.stopped = true;
      this.data = [];
      this.dataLength = 0;
      this.event = '';
      return;
    }
    if (line.startsWith(':')) return;
    const at = line.indexOf(':'),
      field = at < 0 ? line : line.slice(0, at);
    let value = at < 0 ? '' : line.slice(at + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      this.data.push(value);
      this.dataLength += value.length + 1;
    }
    if (field === 'event') this.event = value;
    if (this.dataLength > MAX_FRAME_CHARACTERS)
      throw failure('MODEL_RESPONSE_TOO_LARGE', '单个模型流事件超过处理上限。');
  }
  feed(text, final = false) {
    if (this.stopped) return;
    this.buffer += text;
    for (;;) {
      const at = this.buffer.search(/[\r\n]/);
      if (at < 0 || (this.buffer[at] === '\r' && at === this.buffer.length - 1 && !final)) break;
      const line = this.buffer.slice(0, at),
        width = this.buffer[at] === '\r' && this.buffer[at + 1] === '\n' ? 2 : 1;
      this.buffer = this.buffer.slice(at + width);
      if (line.length > MAX_FRAME_CHARACTERS)
        throw failure('MODEL_RESPONSE_TOO_LARGE', '单个模型流事件超过处理上限。');
      this.line(line);
      if (this.stopped) {
        this.buffer = '';
        return;
      }
    }
    if (this.buffer.length > MAX_FRAME_CHARACTERS)
      throw failure('MODEL_RESPONSE_TOO_LARGE', '未完成的模型流事件超过处理上限。');
    if (final) {
      if (this.buffer) {
        this.line(this.buffer);
        this.buffer = '';
      }
      this.line('');
    }
  }
}

async function requestProviderJson({
  fetchImpl,
  url,
  method = 'POST',
  headers = {},
  body,
  protocol = 'openai',
  signal,
  timeoutMs = 90000,
  stream = false,
  policy = {},
  onProgress,
  httpError,
  redact = (v) => String(v)
} = {}) {
  timeoutMs = positive(timeoutMs, 90000);
  const firstByteMs = positive(policy.firstByteMs, timeoutMs),
    idleMs = positive(policy.idleMs, stream ? Math.min(timeoutMs, 120000) : timeoutMs),
    totalMs = positive(policy.totalMs, stream ? Math.max(timeoutMs, 1200000) : timeoutMs),
    maxRetries = Number.isFinite(policy.maxRetries)
      ? Math.min(1, Math.max(0, Math.floor(policy.maxRetries)))
      : 1,
    maxRetryDelayMs = positive(policy.maxRetryDelayMs, 10000),
    backoffMs = Number.isFinite(policy.backoffMs) ? Math.max(0, policy.backoffMs) : 500;
  const started = Date.now(),
    controller = new AbortController(),
    abort = () => controller.abort(failure('CANCELLED', '已取消模型请求。')),
    serialized = body === undefined ? undefined : JSON.stringify(body);
  const metadata = {
    schema: 'shengjiang.provider-transport.v1',
    localRequestId: crypto.randomUUID(),
    mode: stream ? 'sse_requested' : 'json',
    protocol,
    startedAt: new Date(started).toISOString(),
    requestBytes: serialized === undefined ? 0 : Buffer.byteLength(serialized),
    firstByteTimeoutMs: firstByteMs,
    idleTimeoutMs: idleMs,
    totalTimeoutMs: totalMs,
    attempts: [],
    bytesReceived: 0,
    eventCount: 0,
    outputCharacters: 0,
    reasoningCharacters: 0,
    toolArgumentCharacters: 0,
    complete: false,
    partial: false
  };
  let phaseTimer,
    totalTimer,
    current,
    assembler,
    reader,
    response,
    jsonPartial,
    progressAt = 0,
    readIdleMs = idleMs;
  const snapshot = () => {
    const result = { ...clone(metadata), elapsedMs: Date.now() - started };
    for (const attempt of result.attempts)
      if (attempt.startedMs !== undefined) {
        attempt.elapsedMs = Date.now() - attempt.startedMs;
        delete attempt.startedMs;
      }
    return result;
  };
  const progress = (force) => {
    if (!metadata.complete && assembler)
      metadata.partial =
        assembler.outputCharacters > 0 ||
        assembler.reasoningCharacters > 0 ||
        assembler.toolArgumentCharacters > 0;
    if (typeof onProgress !== 'function' || (!force && Date.now() - progressAt < 500)) return;
    progressAt = Date.now();
    try {
      onProgress(snapshot())?.catch?.(() => {});
    } catch {}
  };
  const timeout = (phase) => {
    metadata.timeoutPhase = phase;
    controller.abort(
      failure(
        'PROVIDER_TIMEOUT',
        phase === 'first_byte'
          ? '等待模型首个响应字节超时，已停止本次请求。'
          : phase === 'idle'
            ? '模型流长时间没有新数据，连接已停止；可读候选保留，未自动重发。'
            : '模型请求达到本轮总时限，已停止并保留未完成状态，未自动重发。'
      )
    );
  };
  const arm = (ms) => {
    clearTimeout(phaseTimer);
    phaseTimer = setTimeout(() => timeout('idle'), ms);
  };
  const touch = (n) => {
    if (n <= 0) return;
    if (current.firstByteMs === undefined) {
      current.firstByteMs = Date.now() - current.startedMs;
      if (metadata.firstByteMs === undefined) metadata.firstByteMs = Date.now() - started;
    }
    current.bytesReceived += n;
    metadata.bytesReceived += n;
    arm(readIdleMs);
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  totalTimer = setTimeout(() => timeout('total'), totalMs);
  const cancelBody = () => {
    try {
      const pending = reader ? reader.cancel() : response?.body?.cancel?.();
      pending?.catch?.(() => {});
    } catch {}
  };
  async function readChunks(consume, maxBytes) {
    let size = 0;
    if (response.body?.getReader) {
      reader = response.body.getReader();
      try {
        for (;;) {
          if (controller.signal.aborted) throw controller.signal.reason;
          const chunk = await abortRace(reader.read(), controller.signal);
          if (chunk.done) break;
          const value =
            chunk.value instanceof Uint8Array ? chunk.value : new Uint8Array(chunk.value);
          size += value.byteLength;
          touch(value.byteLength);
          if (size > maxBytes)
            throw failure('MODEL_RESPONSE_TOO_LARGE', '模型响应超过本次处理上限。');
          if (consume(value) === false) {
            cancelBody();
            break;
          }
          progress(false);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {}
        reader = null;
      }
    } else {
      const text = await abortRace(response.text(), controller.signal),
        value = Buffer.from(text);
      touch(value.length);
      if (value.length > maxBytes)
        throw failure('MODEL_RESPONSE_TOO_LARGE', '模型响应超过本次处理上限。');
      consume(value);
      progress(false);
    }
  }
  async function readJson(maxBytes = MAX_JSON_BYTES, strictUtf8 = false) {
    const pieces = [];
    await readChunks((value) => pieces.push(Buffer.from(value)), maxBytes);
    const bytes = Buffer.concat(pieces),
      raw = strictUtf8
        ? new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        : bytes.toString('utf8');
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw failure(
        'INVALID_MODEL_RESPONSE',
        '模型服务返回了非 JSON 内容，请检查基础地址是否为 API 地址。'
      );
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw failure('INVALID_MODEL_RESPONSE', '模型服务返回的 JSON 格式无效。');
    return data;
  }
  async function readSse() {
    metadata.mode = 'sse';
    assembler = new CompletionAssembler(protocol);
    const frames = new SseFrames((name, raw) => {
      try {
        assembler.accept(name, raw);
      } finally {
        metadata.eventCount = assembler.eventCount;
        metadata.outputCharacters = assembler.outputCharacters;
        metadata.reasoningCharacters = assembler.reasoningCharacters;
        metadata.toolArgumentCharacters = assembler.toolArgumentCharacters;
        if (
          metadata.firstOutputMs === undefined &&
          (assembler.outputCharacters ||
            assembler.reasoningCharacters ||
            assembler.toolArgumentCharacters)
        )
          metadata.firstOutputMs = Date.now() - started;
        if (metadata.firstTextMs === undefined && assembler.outputCharacters)
          metadata.firstTextMs = Date.now() - started;
      }
      return !assembler.terminal;
    });
    const decoder = new TextDecoder('utf-8', { fatal: true });
    try {
      await readChunks((value) => {
        frames.feed(decoder.decode(value, { stream: true }));
        return !assembler.terminal;
      }, MAX_STREAM_BYTES);
      if (!assembler.terminal) frames.feed(decoder.decode(), true);
      return assembler.result();
    } catch (e) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (e.assistantError) throw e;
      throw failure(
        'MODEL_STREAM_INCOMPLETE',
        '模型响应流读取中断，未取得完整成功结果；已有候选保留，未自动重发。'
      );
    }
  }
  try {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (controller.signal.aborted) throw controller.signal.reason;
      assembler = null;
      reader = null;
      response = null;
      jsonPartial = null;
      delete metadata.rejection;
      delete metadata.retryAfterMs;
      readIdleMs = idleMs;
      current = {
        attempt: attempt + 1,
        startedAt: new Date().toISOString(),
        startedMs: Date.now(),
        bytesReceived: 0
      };
      metadata.attempts.push(current);
      clearTimeout(phaseTimer);
      phaseTimer = setTimeout(() => timeout('first_byte'), firstByteMs);
      try {
        const fetching = Promise.resolve(
          fetchImpl(url, {
            method,
            headers,
            ...(serialized === undefined ? {} : { body: serialized }),
            signal: controller.signal,
            redirect: 'error'
          })
        );
        fetching.then(
          (r) => {
            if (controller.signal.aborted)
              try {
                r.body?.cancel?.()?.catch?.(() => {});
              } catch {}
          },
          () => {}
        );
        response = await abortRace(fetching, controller.signal);
      } catch (e) {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (/unexpected redirect/i.test(String(e.cause?.message || '')))
          throw failure(
            'PROVIDER_REDIRECT',
            '服务地址返回了重定向，为避免密钥转发已停止。请填写最终 API 基础地址。'
          );
        throw failure(
          'PROVIDER_NETWORK',
          '无法连接模型服务；生成是否已开始无法确认，未自动重发以免重复生成。请检查网络、地址与代理设置。'
        );
      }
      if (response.redirected)
        throw failure(
          'PROVIDER_REDIRECT',
          '服务地址发生重定向，为避免密钥转发已停止。请填写最终 API 基础地址。'
        );
      current.httpStatus = Number(response.status);
      metadata.httpStatus = current.httpStatus;
      const requestId = safeRequestId(
        header(response, 'x-request-id') ||
          header(response, 'request-id') ||
          header(response, 'x-amzn-requestid'),
        redact
      );
      if (requestId) {
        current.providerRequestId = requestId;
        metadata.providerRequestId = requestId;
      }
      current.headersMs = Date.now() - current.startedMs;
      if (!response.ok) {
        clearTimeout(phaseTimer);
        const delay = retryAfter(header(response, 'retry-after'));
        if (delay !== null) {
          current.retryAfterMs = delay;
          metadata.retryAfterMs = delay;
        }
        let detailed;
        readIdleMs = Math.min(idleMs, 15000);
        arm(readIdleMs);
        if (/^text\/event-stream(?:\s*;|$)/i.test(String(header(response, 'content-type') || ''))) {
          current.retrySuppressed = 'non_success_sse_may_have_generated';
          await readSse();
          if (httpError) httpError(current.httpStatus);
          throw failure(
            'PROVIDER_HTTP_' + current.httpStatus,
            '模型服务返回非成功流 HTTP ' + current.httpStatus + '，已有候选保留，未自动重发。'
          );
        }
        let generationInError = false,
          rejectionBodyParsed = false;
        if ([400, 413, 422, 429, 503, 529].includes(current.httpStatus)) {
          try {
            const errorData = await readJson(64 * 1024, true);
            rejectionBodyParsed = true;
            current._parsedRejection = rejectionProof(errorData, {
              status: current.httpStatus,
              localRequestId: metadata.localRequestId,
              attempt: current.attempt,
              retryAfterMs: delay,
              redact
            });
            detailed = serviceFailure(errorData, current.httpStatus);
            const message = errorData.choices?.[0]?.message,
              blocks = Array.isArray(errorData.content) ? errorData.content : [];
            generationInError =
              (!!message &&
                (!!message.content ||
                  !!message.reasoning_content ||
                  !!message.tool_calls?.length)) ||
              errorData.type === 'message' ||
              blocks.some(
                (b) => b.type === 'text' || b.type === 'tool_use' || b.type === 'thinking'
              );
            if (generationInError) {
              current.retrySuppressed = 'non_success_json_contains_generation';
              const text =
                protocol === 'anthropic'
                  ? blocks
                      .filter((b) => b.type === 'text')
                      .map((b) => b.text || '')
                      .join('\n')
                  : typeof message?.content === 'string'
                    ? message.content
                    : '';
              jsonPartial = { protocol, text, toolCalls: [], complete: false, adoptable: false };
              metadata.outputCharacters = text.length;
              metadata.partial = true;
            }
          } catch (e) {
            if (controller.signal.aborted) throw controller.signal.reason;
            if (e.code === 'MODEL_RESPONSE_TOO_LARGE') throw e;
            current.retrySuppressed = 'unverified_error_body';
          }
          clearTimeout(phaseTimer);
        }
        cancelBody();
        if (rejectionBodyParsed && !generationInError && current._parsedRejection) {
          current.rejection = current._parsedRejection;
          metadata.rejection = clone(current.rejection);
        }
        delete current._parsedRejection;
        // A JSON object on 503/529 can be an upstream job acknowledgement or a
        // failed gateway after acceptance. Parsing it is not a no-generation
        // proof. Only the existing verified 429 refusal may replay once.
        const retryable =
            rejectionBodyParsed &&
            !generationInError &&
            current.httpStatus === 429 &&
            !!current.rejection &&
            delay !== null &&
            attempt < maxRetries,
          wait = delay ?? backoffMs;
        if (retryable && wait <= maxRetryDelayMs && Date.now() - started + wait < totalMs) {
          current.outcome = 'explicit_rejection_retry';
          current.retryDelayMs = wait;
          current.elapsedMs = Date.now() - current.startedMs;
          delete current.startedMs;
          progress(true);
          await sleep(wait, controller.signal);
          continue;
        }
        if (retryable) current.retrySuppressed = 'retry_after_or_total_budget';
        if (detailed) {
          if (
            rejectionBodyParsed &&
            !generationInError &&
            [400, 413, 422].includes(current.httpStatus) &&
            detailed.code === 'PROVIDER_CONTEXT_LIMIT'
          )
            detailed.contextPhase = 'input_rejected';
          throw detailed;
        }
        if (current.httpStatus === 499) throw serviceFailure(null, 499);
        if (httpError) httpError(current.httpStatus);
        throw failure(
          'PROVIDER_HTTP_' + current.httpStatus,
          '模型服务返回 HTTP ' + current.httpStatus + '，请检查模型与服务状态。'
        );
      }
      const contentType = String(header(response, 'content-type') || '');
      let data;
      if (/^text\/event-stream(?:\s*;|$)/i.test(contentType)) {
        data = await readSse();
      } else {
        metadata.mode = stream ? 'json_response_to_stream_request' : 'json';
        data = await readJson();
        if (data.error)
          throw (
            serviceFailure(data, current.httpStatus) ||
            failure(
              'PROVIDER_RESPONSE_ERROR',
              '模型服务在成功 HTTP 响应中返回错误，未计为完成或自动重发。'
            )
          );
      }
      if (controller.signal.aborted) throw controller.signal.reason;
      metadata.finishReason =
        assembler?.finishReason || data.choices?.[0]?.finish_reason || data.stop_reason || null;
      metadata.framingComplete = true;
      metadata.complete = ![
        'length',
        'content_filter',
        'max_tokens',
        'pause_turn',
        'model_context_window_exceeded'
      ].includes(metadata.finishReason);
      metadata.partial = !metadata.complete;
      metadata.usageReported =
        !!data.usage && Object.values(data.usage).some((v) => typeof v === 'number');
      if (!assembler) {
        const text =
          protocol === 'anthropic'
            ? data.content
                ?.filter((x) => x.type === 'text')
                .map((x) => x.text || '')
                .join('\n')
            : data.choices?.[0]?.message?.content;
        metadata.outputCharacters = typeof text === 'string' ? text.length : 0;
        metadata.reasoningCharacters =
          typeof data.choices?.[0]?.message?.reasoning_content === 'string'
            ? data.choices[0].message.reasoning_content.length
            : 0;
      }
      const responseId = safeRequestId(data.id, redact);
      if (responseId) metadata.responseId = responseId;
      current.outcome = metadata.complete ? 'complete' : 'generation_incomplete';
      current.elapsedMs = Date.now() - current.startedMs;
      delete current.startedMs;
      progress(true);
      if (controller.signal.aborted) throw controller.signal.reason;
      return { data, transport: snapshot() };
    }
  } catch (error) {
    cancelBody();
    const e = controller.signal.aborted
      ? controller.signal.reason
      : error?.assistantError
        ? error
        : failure('PROVIDER_NETWORK', '模型响应读取失败，未自动重发本次生成。');
    metadata.complete = false;
    metadata.partial =
      !!jsonPartial ||
      (!!assembler &&
        (assembler.outputCharacters > 0 ||
          assembler.reasoningCharacters > 0 ||
          assembler.toolArgumentCharacters > 0));
    metadata.terminationReason = e.code || 'PROVIDER_NETWORK';
    if (current) {
      current.outcome = e.code || 'failed';
      if (current.startedMs !== undefined) current.elapsedMs = Date.now() - current.startedMs;
      delete current.startedMs;
    }
    e.transport = snapshot();
    if (metadata.partial && (assembler || jsonPartial)) {
      const partial = assembler ? assembler.partial() : jsonPartial;
      e.partialResponse = JSON.parse(redact(JSON.stringify(partial)));
      e.partialResponse.sha256 = hash(e.partialResponse.text);
    }
    progress(true);
    throw e;
  } finally {
    clearTimeout(phaseTimer);
    clearTimeout(totalTimer);
    signal?.removeEventListener('abort', abort);
  }
}
module.exports = {
  requestProviderJson,
  PROVIDER_TRANSPORT,
  retryAfter,
  verifiedRejectedNoGeneration
};
