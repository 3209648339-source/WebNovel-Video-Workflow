'use strict';

const MANAGED_ASSISTANT_ID = 'reignix-built-in';
const LEGACY_ASSISTANT_ID = 'managed-reignix-deepseek-1017';
const MODEL = '内置助手';
const isManagedAssistantId = (id) => id === MANAGED_ASSISTANT_ID || id === LEGACY_ASSISTANT_ID;
// Only service-owned metadata is projected. User messages and personal model profiles
// remain unchanged, including personal models that happen to use the same upstream.
function publicManagedRun(run) {
  const value = structuredClone(run);
  if (isManagedAssistantId(value?.providerId)) {
    value.providerId = MANAGED_ASSISTANT_ID;
    value.providerName = 'REIGNIX 内置助手';
    value.model = MODEL;
    value.managed = true;
    delete value.transport;
    delete value.transportProgress;
    if (value.error)
      value.error = serviceError(value.errorCode, 'MANAGED_ASSISTANT_UPSTREAM').message;
    if (Array.isArray(value.events))
      value.events = value.events.map((event) => {
        const { transport, transportProgress, endpoint, ...visible } = event;
        if (event.type === 'started') visible.message = '内置助手正在处理';
        if (event.type === 'error')
          return {
            type: event.type,
            ...(event.at ? { at: event.at } : {}),
            code: serviceError(event.code, 'MANAGED_ASSISTANT_UPSTREAM').code,
            message: serviceError(event.code, 'MANAGED_ASSISTANT_UPSTREAM').message
          };
        return visible;
      });
  }
  return value;
}
const DAILY_LIMIT = 300;
const REQUEST_LIMIT = 256 * 1024;
const RESPONSE_LIMIT = 512 * 1024 + 4096; // Bounded provider completion plus the REIGNIX envelope.
const MAX_STEPS = 12;
const MAX_MESSAGES = 128;
const MANAGED_ASSISTANT = Object.freeze({
  id: MANAGED_ASSISTANT_ID,
  name: 'REIGNIX 内置助手',
  model: MODEL,
  managed: true,
  scope: 'assistant_text'
});
const MESSAGES = {
  LOGIN_REQUIRED: '请先登录后使用内置免费助手。',
  SESSION_EXPIRED: '登录状态已失效，请重新登录。',
  MEMBERSHIP_REQUIRED: '请先开通软件使用权限。',
  SESSION_CHANGED: '登录账号已变化，已忽略旧会话的回应。',
  MANAGED_ASSISTANT_LIMIT:
    '今日内置助手免费对话次数已用完。可以等待每日额度恢复，或自行选择已配置的模型。',
  MANAGED_ASSISTANT_BAD_INPUT: '本轮内容超出内置助手支持范围，请缩短内容后再试。',
  MANAGED_ASSISTANT_STEP_CONFLICT: '本轮请求已提交或续接状态已变更，未自动重复发送。',
  MANAGED_ASSISTANT_UNAVAILABLE: '内置免费助手暂时不可用。可稍后重试，或自行选择已配置的模型。',
  MANAGED_ASSISTANT_SERVICE_BUDGET: '内置助手今日服务额度已用完。你也可以自行选择已配置的模型。',
  MANAGED_ASSISTANT_UPSTREAM: '内置助手未能取得完整答复，本轮没有自动重发。',
  MANAGED_ASSISTANT_TIMEOUT: '内置助手等待超时，本轮没有自动重发。',
  MANAGED_ASSISTANT_CANCELLED: '本轮内置助手已停止。',
  MANAGED_ASSISTANT_RESPONSE: '内置助手返回了无法验证的响应，本轮没有自动重发。',
  MANAGED_ASSISTANT_NETWORK: '暂时无法连接内置助手，本轮没有自动重发。',
  CANCELLED: '已取消本轮内置助手请求。'
};

function serviceError(code, fallback = 'MANAGED_ASSISTANT_RESPONSE') {
  const safe = typeof code === 'string' && Object.hasOwn(MESSAGES, code) ? code : fallback;
  return Object.assign(new Error(MESSAGES[safe]), { code: safe });
}

function quotaView(value) {
  if (value?.available === false)
    return {
      available: false,
      managed: true,
      limit: DAILY_LIMIT,
      model: MODEL,
      notice:
        value.notice === MESSAGES.MEMBERSHIP_REQUIRED
          ? MESSAGES.MEMBERSHIP_REQUIRED
          : MESSAGES.MANAGED_ASSISTANT_UNAVAILABLE
    };
  if (
    value?.available !== true ||
    typeof value.model !== 'string' ||
    !value.model ||
    value.model.length > 200 ||
    value.limit !== DAILY_LIMIT ||
    !Number.isInteger(value.used) ||
    value.used < 0 ||
    value.used > DAILY_LIMIT ||
    value.remaining !== DAILY_LIMIT - value.used ||
    typeof value.resetsAt !== 'string' ||
    !Number.isFinite(Date.parse(value.resetsAt))
  )
    throw serviceError('MANAGED_ASSISTANT_RESPONSE');
  return {
    available: true,
    managed: true,
    model: MODEL,
    limit: DAILY_LIMIT,
    used: value.used,
    remaining: value.remaining,
    resetsAt: value.resetsAt
  };
}

async function readJson(response, signal) {
  const type = response.headers.get('content-type') || '';
  const limit = response.ok ? RESPONSE_LIMIT : 65536;
  if (
    !/^application\/json(?:\s*;|$)/i.test(type) ||
    Number(response.headers.get('content-length')) > limit ||
    !response.body
  ) {
    void response.body?.cancel().catch(() => {});
    throw serviceError('MANAGED_ASSISTANT_RESPONSE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw serviceError('MANAGED_ASSISTANT_RESPONSE');
      chunks.push(Buffer.from(part.value));
    }
    const result = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    );
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw serviceError('MANAGED_ASSISTANT_RESPONSE');
    return result;
  } catch {
    signal.throwIfAborted();
    throw serviceError('MANAGED_ASSISTANT_RESPONSE');
  } finally {
    signal.removeEventListener('abort', abort);
    abort();
    reader.releaseLock();
  }
}

function createManagedAssistantRequest({
  baseUrl,
  fetchImpl,
  token,
  assertCurrent,
  expireSession
}) {
  async function request(route, body, signal) {
    assertCurrent();
    const credentials = token();
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined && Buffer.byteLength(payload) > REQUEST_LIMIT)
      throw serviceError('MANAGED_ASSISTANT_BAD_INPUT');
    const deadline = AbortSignal.timeout(body === undefined ? 25000 : 110000);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      combined.throwIfAborted();
      const response = await fetchImpl(baseUrl + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer ' + credentials,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        ...(payload === undefined ? {} : { body: payload }),
        redirect: 'error',
        signal: combined
      });
      if (response.redirected) throw serviceError('MANAGED_ASSISTANT_RESPONSE');
      const value = await readJson(response, combined);
      assertCurrent();
      combined.throwIfAborted();
      if (!response.ok) {
        if (response.status === 401) expireSession();
        throw serviceError(
          value.error?.code,
          response.status === 401
            ? 'SESSION_EXPIRED'
            : response.status === 403
              ? 'MEMBERSHIP_REQUIRED'
              : 'MANAGED_ASSISTANT_UNAVAILABLE'
        );
      }
      return value;
    } catch (error) {
      if (signal?.aborted) throw serviceError('CANCELLED');
      if (deadline.aborted) throw serviceError('MANAGED_ASSISTANT_TIMEOUT');
      if (Object.hasOwn(MESSAGES, error?.code)) throw serviceError(error.code);
      assertCurrent();
      throw serviceError('MANAGED_ASSISTANT_NETWORK');
    }
  }

  return Object.freeze({
    assertCurrent,
    async quota({ signal } = {}) {
      return quotaView(await request('assistant/quota', undefined, signal));
    },
    async complete({ turnId, step, messages, tools }, { signal } = {}) {
      if (
        !Number.isInteger(step) ||
        step < 0 ||
        step >= MAX_STEPS ||
        !Array.isArray(messages) ||
        messages.length > MAX_MESSAGES
      )
        throw serviceError('MANAGED_ASSISTANT_BAD_INPUT');
      const value = await request(
        'assistant/complete',
        { turnId, step, messages, ...(tools?.length ? { tools } : {}) },
        signal
      );
      if (
        !value.completion ||
        typeof value.completion !== 'object' ||
        Array.isArray(value.completion)
      )
        throw serviceError('MANAGED_ASSISTANT_RESPONSE');
      quotaView(value.quota);
      return { ...value.completion, model: MODEL };
    }
  });
}

module.exports = {
  MANAGED_ASSISTANT,
  MANAGED_ASSISTANT_ID,
  isManagedAssistantId,
  publicManagedRun,
  MAX_STEPS,
  MAX_MESSAGES,
  createManagedAssistantRequest
};
