'use strict';

const { capsuleSummary, canonical, materialHash } = require('./context-capsule.cjs');
const clone = (value) => JSON.parse(JSON.stringify(value));
const DEFAULT_OUTPUT_RESERVE = 4096;
const safetyMargin = (window) => Math.max(512, Math.ceil(window * 0.08));
function fail(code, message) {
  throw Object.assign(new Error(message), { code, category: 'context' });
}
// A deliberately conservative mixed-script estimate, not a provider tokenizer.
// Long IDs/base64-like runs are budgeted more heavily than ordinary English.
function estimateTokens(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  let count = 0,
    run = '';
  const flush = () => {
    if (run) {
      count += Math.ceil(run.length / (run.length > 32 ? 1.5 : 3));
      run = '';
    }
  };
  for (const character of text) {
    const point = character.codePointAt(0);
    if (/[A-Za-z0-9_]/.test(character)) {
      run += character;
      continue;
    }
    flush();
    if (/\s/.test(character)) count += 0.3;
    else if (point <= 127) count += 1;
    else if (point > 0xffff) count += 4;
    else count += 1.6;
  }
  flush();
  return Math.ceil(count * 1.12) + 4;
}
function explicitWindow(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 8192 || value > 2097152)
    fail('CONTEXT_CAPABILITY_INVALID', '模型上下文窗口应为8192—2097152 tokens的整数。');
  return value;
}
function knownWindow(provider) {
  let u;
  try {
    u = new URL(provider.baseUrl);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  if (
    provider.vendorId === 'deepseek' &&
    u.origin === 'https://api.deepseek.com' &&
    ((provider.protocol === 'openai' && ['', '/', '/v1', '/v1/'].includes(u.pathname)) ||
      (provider.protocol === 'anthropic' && ['/anthropic', '/anthropic/'].includes(u.pathname))) &&
    [
      'deepseek-flash',
      'deepseek-v4-flash',
      'deepseek-v4-flash-vision-exp',
      'deepseek-v4-pro'
    ].includes(provider.model)
  )
    return {
      tokens: 1000000,
      maxOutputTokens: 393216,
      source: 'official_model_documentation',
      documentation: 'https://api-docs.deepseek.com/quick_start/pricing/',
      verifiedAt: '2026-10-30'
    };
  if (
    provider.vendorId === 'kimi-code' &&
    ['https://api.kimi.com', 'https://api.kimi.ai'].includes(u.origin) &&
    ['/coding/v1', '/coding/v1/'].includes(u.pathname) &&
    [
      'k3.1-pro',
      'k3.1-pro-highspeed',
      'k3',
      'k3-256k',
      'kimi-for-coding',
      'kimi-for-coding-highspeed'
    ].includes(provider.model)
  )
    return {
      tokens: 262144,
      source: 'known_model_conservative_account_unverified',
      documentation: 'https://www.kimi.com/code/docs/kimi-code/models.html',
      verifiedAt: '2026-10-30'
    };
  if (
    provider.protocol === 'anthropic' &&
    u.origin === 'https://api.anthropic.com' &&
    ['/v1', '/v1/'].includes(u.pathname) &&
    ['claude-fable-5-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].includes(
      provider.model
    )
  )
    return {
      tokens: 1000000,
      maxOutputTokens: 128000,
      source: 'official_model_documentation',
      documentation: 'https://platform.claude.com/docs/en/models/overview',
      verifiedAt: '2026-11-08'
    };
  return null;
}
function resolveBudget(provider = {}, options = {}) {
  const configured = explicitWindow(
      options.contextWindowTokens ??
        provider.contextWindowTokens ??
        provider.capabilities?.contextWindowTokens
    ),
    known = knownWindow(provider),
    contextWindowTokens = configured || known?.tokens || 65536,
    capabilitySource = configured
      ? 'explicit_configuration'
      : known?.source || 'unknown_model_conservative_fallback';
  // This reservation protects room for an answer while projecting input. The
  // wire ceiling is calculated separately after the request messages are ready.
  const requested = options.maxOutputTokens ?? DEFAULT_OUTPUT_RESERVE;
  if (!Number.isInteger(requested) || requested < 1 || requested > 1048576)
    fail('CONTEXT_OUTPUT_INVALID', '输出预算必须是有效的正整数。');
  const margin = options.safetyMarginTokens ?? safetyMargin(contextWindowTokens);
  if (!Number.isInteger(margin) || margin < 0 || margin >= contextWindowTokens / 2)
    fail('CONTEXT_MARGIN_INVALID', '上下文安全余量无效。');
  const requiredInput =
    options.requiredInputTokens ?? Math.min(4096, Math.floor(contextWindowTokens / 3));
  if (!Number.isInteger(requiredInput) || requiredInput < 0)
    fail('CONTEXT_BUDGET_INVALID', '必须保留的输入预算无效。');
  const outputTokens = Math.min(
      requested,
      Math.max(1, contextWindowTokens - margin - requiredInput)
    ),
    available = contextWindowTokens - outputTokens - margin,
    inputLimitTokens = Math.min(available, options.maxInputTokens ?? available),
    triggerRatio = options.triggerRatio ?? 0.82,
    targetRatio = options.targetRatio ?? 0.62;
  if (
    !Number.isInteger(inputLimitTokens) ||
    inputLimitTokens < 256 ||
    !(targetRatio > 0 && targetRatio < triggerRatio && triggerRatio <= 1)
  )
    fail('CONTEXT_BUDGET_INVALID', '上下文输入预算或压缩阈值无效。');
  return {
    schema: 'shengjiang.context-budget.v1',
    contextWindowTokens,
    capabilitySource,
    capabilityDocumentation: configured ? null : known?.documentation || null,
    capabilityVerifiedAt: configured ? null : known?.verifiedAt || null,
    accountCapacityVerified: false,
    estimateMethod: 'conservative_mixed_script_estimate_not_exact_tokenizer',
    requestedOutputTokens: requested,
    outputTokens,
    outputReduced: outputTokens !== requested,
    safetyMarginTokens: margin,
    inputLimitTokens,
    triggerTokens: Math.floor(inputLimitTokens * triggerRatio),
    targetTokens: Math.floor(inputLimitTokens * targetRatio),
    triggerRatio,
    targetRatio
  };
}
const toolCalls = (m) =>
  m?.role === 'assistant'
    ? [
        ...(m.tool_calls || []).map((c) => c.id),
        ...(Array.isArray(m.content)
          ? m.content.filter((b) => b?.type === 'tool_use').map((b) => b.id)
          : [])
      ]
    : [];
const toolResults = (m) =>
  m?.role === 'tool'
    ? [m.tool_call_id]
    : Array.isArray(m?.content)
      ? m.content.filter((b) => b?.type === 'tool_result').map((b) => b.tool_use_id)
      : [];
const human = (m) => m?.role === 'user' && !toolResults(m).length;
function groupMessages(messages) {
  const groups = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!message || !['system', 'developer', 'user', 'assistant', 'tool'].includes(message.role))
      fail('CONTEXT_MESSAGE_INVALID', '上下文消息角色无效。');
    const results = toolResults(message);
    if (results.length) fail('CONTEXT_TOOL_PAIR', '工具结果没有对应的调用，未发送残缺上下文。');
    const calls = toolCalls(message),
      indexes = [i];
    if (calls.length) {
      if (calls.some((id) => typeof id !== 'string' || !id) || new Set(calls).size !== calls.length)
        fail('CONTEXT_TOOL_PAIR', '工具调用标识缺失或重复。');
      const waiting = new Set(calls);
      while (waiting.size && i + 1 < messages.length) {
        const next = messages[i + 1],
          ids = toolResults(next);
        if (!ids.length) break;
        for (const id of ids) {
          if (!waiting.delete(id)) fail('CONTEXT_TOOL_PAIR', '工具结果重复或与当前调用不匹配。');
        }
        indexes.push(++i);
      }
      if (waiting.size) fail('CONTEXT_TOOL_PAIR', '工具调用和结果不完整，未压缩为孤立结果。');
    }
    groups.push({
      indexes,
      messages: indexes.map((index) => messages[index]),
      toolPair: !!calls.length,
      human: indexes.some((index) => human(messages[index]))
    });
  }
  return groups;
}
const messageTokens = (m) => estimateTokens(m) + 12;
function estimateMessages(messages, tools = []) {
  return messages.reduce((n, m) => n + messageTokens(m), 0) + estimateTokens(tools) + 64;
}
function resolveOutputLimit(
  provider,
  messages,
  tools,
  requested,
  { preferKnownProviderLimit = false } = {}
) {
  const known = knownWindow(provider);
  // An OpenAI-compatible endpoint with no verified ceiling supplies its own
  // default. Messages requires a number even when no model limit is published.
  if (requested === undefined && !known?.maxOutputTokens)
    return provider.protocol === 'anthropic' ? DEFAULT_OUTPUT_RESERVE : undefined;

  const { contextWindowTokens, safetyMarginTokens } = resolveBudget(provider);
  let imageTokens = 0;
  const input = messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const content = message.content.map((block) => {
      if (block?.type !== 'image' && block?.type !== 'image_url') return block;
      // Match the conservative attachment allowance without counting base64 as text.
      imageTokens += 8192;
      return { type: block.type };
    });
    return { ...message, content };
  });
  const available =
    contextWindowTokens - safetyMarginTokens - estimateMessages(input, tools) - imageTokens;
  const requestedLimit = preferKnownProviderLimit && known?.maxOutputTokens ? undefined : requested;
  return Math.max(
    1,
    Math.min(requestedLimit ?? Infinity, known?.maxOutputTokens ?? Infinity, available)
  );
}
function archiveInput(store, scopeId, messages, bindings) {
  return store?.archive({ scopeId, payload: messages, kind: 'complete_wire_messages', bindings });
}
function budgetMessages({
  provider = {},
  messages,
  tools = [],
  scopeId,
  capsuleStore,
  requiredMessageIndexes = [],
  preserveUserMessages = true,
  preserveLatestTurn = false,
  keepRecentGroups = 2,
  bindings = {},
  budgetOptions = {}
} = {}) {
  if (!Array.isArray(messages) || !Array.isArray(tools) || !Array.isArray(requiredMessageIndexes))
    fail('CONTEXT_ARGUMENT', '上下文消息、工具和保护索引必须是数组。');
  const maxMessages = budgetOptions.maxMessages ?? Infinity;
  if (maxMessages !== Infinity && (!Number.isSafeInteger(maxMessages) || maxMessages < 1))
    fail('CONTEXT_ARGUMENT', '上下文消息数上限必须是正整数。');
  const original = clone(messages),
    frozenTools = clone(tools),
    groups = groupMessages(original),
    required = new Set(requiredMessageIndexes);
  let budget = resolveBudget(provider, budgetOptions);
  for (const index of required)
    if (!Number.isInteger(index) || index < 0 || index >= original.length)
      fail('CONTEXT_ARGUMENT', '必须保留的消息索引无效。');
  let latestHuman = -1;
  for (let i = 0; i < original.length; i++) if (human(original[i])) latestHuman = i;
  if (latestHuman >= 0) {
    const through = preserveLatestTurn ? original.length : latestHuman + 1;
    for (let i = latestHuman; i < through; i++) required.add(i);
  }
  const force = budgetOptions.forceCompact === true || budgetOptions.forceRollover === true,
    recent = force ? 0 : Math.max(0, Number.isInteger(keepRecentGroups) ? keepRecentGroups : 2),
    before = estimateMessages(original, frozenTools),
    sourceSha256 = materialHash(original);
  let archiveRef;
  const protectedGroups = groups.filter(
      (g, index) =>
        g.indexes.some(
          (i) =>
            required.has(i) ||
            ['system', 'developer'].includes(original[i].role) ||
            (preserveUserMessages && human(original[i]))
        ) || index >= groups.length - recent
    ),
    protectedSet = new Set(protectedGroups),
    protectedIndexes = protectedGroups.flatMap((g) => g.indexes),
    floor = estimateMessages(
      protectedGroups.flatMap((g) => g.messages),
      frozenTools
    );
  // A large output reservation must never crowd out the
  // current protected input. Reduce only the reservation, never source text.
  if (floor > budget.inputLimitTokens)
    budget = resolveBudget(provider, { ...budgetOptions, requiredInputTokens: floor });
  const overMessageLimit = original.length > maxMessages;
  const overTokenThreshold = before > budget.triggerTokens;
  const audit = {
    schema: 'shengjiang.context-audit.v1',
    sourceSha256,
    originalMessageCount: original.length,
    estimatedInputBefore: before,
    protectedInputTokens: floor,
    protectedMessageIndexes: protectedIndexes,
    estimateMethod: budget.estimateMethod,
    sourceArchiveRef: archiveRef || null,
    segment: {
      rolled: false,
      reason: force
        ? 'explicit_rollover'
        : overMessageLimit
          ? 'message_limit'
          : overTokenThreshold
            ? 'threshold'
            : 'within_budget',
      previousSegmentId: budgetOptions.segmentId || null,
      id: null
    },
    fullTranscriptPersisted: !!archiveRef
  };
  const base = {
    tools: frozenTools,
    outputTokens: budget.outputTokens,
    budget,
    archiveRef: archiveRef || null,
    audit
  };
  const ensureArchive = () => {
    if (!archiveRef && capsuleStore) {
      archiveRef = archiveInput(capsuleStore, scopeId, original, bindings);
      base.archiveRef = archiveRef;
      audit.sourceArchiveRef = archiveRef;
      audit.fullTranscriptPersisted = true;
    }
    return archiveRef;
  };
  const split = (code, message) => {
    ensureArchive();
    return {
      ...base,
      action: 'needs_split',
      messages: null,
      error: { code, message, category: 'context', retryable: false },
      coverage: {
        protectedTextIncluded: false,
        fullTranscriptIncluded: false,
        fullTextReviewAllowed: false
      },
      audit: { ...audit, estimatedInputAfter: null }
    };
  };
  if (floor > budget.inputLimitTokens)
    return split(
      'CONTEXT_NEEDS_SPLIT',
      '当前必须完整保留的系统规则、用户要求或受保护材料已超过模型窗口；需要更大窗口或明确拆分范围，不能以摘要冒充完整审读。'
    );
  if (overMessageLimit && protectedIndexes.length >= maxMessages)
    return split(
      'CONTEXT_NEEDS_SPLIT',
      '本轮需要保留的原文、工具记录及归档引用已超出内置助手消息数上限，请拆分当前任务。'
    );
  if (budget.outputTokens < Math.min(256, budget.requestedOutputTokens))
    return split(
      'CONTEXT_NEEDS_SPLIT',
      '当前必须保留的输入已占满模型窗口，无法为完整回答保留足够输出空间；请扩大窗口或明确拆分任务，未删改原文。'
    );
  if (!force && !overMessageLimit && !overTokenThreshold) {
    audit.estimatedInputAfter = before;
    return {
      ...base,
      action: 'unchanged',
      messages: original,
      coverage: {
        protectedTextIncluded: true,
        fullTranscriptIncluded: true,
        fullTextReviewAllowed: true
      }
    };
  }
  if (
    !force &&
    !overMessageLimit &&
    before <= budget.inputLimitTokens &&
    protectedGroups.length === groups.length
  ) {
    audit.estimatedInputAfter = before;
    return {
      ...base,
      action: 'unchanged',
      messages: original,
      coverage: {
        protectedTextIncluded: true,
        fullTranscriptIncluded: true,
        fullTextReviewAllowed: true
      },
      audit: { ...audit, thresholdUnreduced: true }
    };
  }
  if (!capsuleStore)
    return split(
      'CONTEXT_ARCHIVE_REQUIRED',
      '上下文达到滚动阈值，但完整归档入口尚未接通，未丢弃历史材料。'
    );
  const candidates = groups
      .filter((g) => !protectedSet.has(g))
      .sort((a, b) => {
        const priority = (g) =>
          g.human
            ? g.messages.reduce(
                (n, m) => n + (typeof m.content === 'string' ? m.content.length : 0),
                0
              ) <= 2000
              ? 2
              : 1
            : 0;
        return priority(a) - priority(b) || a.indexes[0] - b.indexes[0];
      }),
    removed = new Set();
  const maxCapsuleCharacters = Math.max(
      1200,
      Math.min(budgetOptions.maxCapsuleCharacters || 6000, Math.floor(budget.targetTokens * 0.75))
    ),
    reserve = Math.min(budget.targetTokens / 2, maxCapsuleCharacters * 1.5 + 256);
  let remaining = before,
    remainingMessages = original.length;
  for (const group of candidates) {
    // The projected archive reference occupies one message slot.
    if (
      !force &&
      remainingMessages < maxMessages &&
      (!overTokenThreshold || remaining <= budget.targetTokens - reserve)
    )
      break;
    removed.add(group);
    remaining -= group.messages.reduce((n, m) => n + messageTokens(m), 0);
    remainingMessages -= group.messages.length;
  }
  if (!removed.size) {
    audit.estimatedInputAfter = before;
    if (before > budget.inputLimitTokens)
      return split(
        'CONTEXT_NEEDS_SPLIT',
        '当前消息都属于必须保留的原文，无法在不损失要求的前提下继续压缩。'
      );
    return {
      ...base,
      action: 'unchanged',
      messages: original,
      coverage: {
        protectedTextIncluded: true,
        fullTranscriptIncluded: true,
        fullTextReviewAllowed: true
      },
      audit: { ...audit, thresholdUnreduced: true }
    };
  }
  ensureArchive();
  const removedIndexes = [...removed].flatMap((g) => g.indexes).sort((a, b) => a - b),
    summary = capsuleSummary(
      removedIndexes.map((i) => original[i]),
      archiveRef,
      { maxCharacters: maxCapsuleCharacters }
    );
  for (const entry of summary.entries) entry.messageIndex = removedIndexes[entry.messageIndex];
  for (const entry of summary.userEvidence.quotes)
    entry.messageIndex = removedIndexes[entry.messageIndex];
  summary.sourceMessageIndexes = removedIndexes.length <= 64 ? removedIndexes : undefined;
  summary.archivedMessageCount = removedIndexes.length;
  const capsuleMessage = { role: 'assistant', content: JSON.stringify(summary) },
    projected = [];
  let inserted = false;
  for (const group of groups) {
    if (removed.has(group)) {
      if (!inserted) {
        projected.push(capsuleMessage);
        inserted = true;
      }
    } else projected.push(...group.messages);
  }
  const after = estimateMessages(projected, frozenTools);
  // A short older exchange can cost less than a verifiable archive reference.
  // In an active managed tool turn, retain it intact if the full wire still fits.
  if (preserveLatestTurn && !force && !overMessageLimit && before <= after) {
    const fullBudget = resolveBudget(provider, { ...budgetOptions, requiredInputTokens: before });
    if (before <= fullBudget.inputLimitTokens &&
        fullBudget.outputTokens >= Math.min(256, fullBudget.requestedOutputTokens)) {
      return {
        ...base, budget: fullBudget, outputTokens: fullBudget.outputTokens, action: 'unchanged',
        messages: original,
        coverage: {protectedTextIncluded:true, fullTranscriptIncluded:true, fullTextReviewAllowed:true},
        audit: {...audit, estimatedInputAfter:before, thresholdUnreduced:true}
      };
    }
  }
  if (after > budget.inputLimitTokens)
    return split(
      'CONTEXT_NEEDS_SPLIT',
      '保留当前原文与可审计归档引用后仍超出窗口，未发送残缺上下文。'
    );
  groupMessages(projected);
  audit.estimatedInputAfter = after;
  audit.archivedMessageIndexes = removedIndexes;
  audit.segment = {
    ...audit.segment,
    rolled: true,
    id: materialHash({ sourceSha256, archiveId: archiveRef.id, removedIndexes }).slice(0, 24)
  };
  audit.fullTranscriptPersisted = true;
  return {
    ...base,
    action: 'compacted',
    messages: projected,
    capsule: summary,
    coverage: {
      protectedTextIncluded: true,
      fullTranscriptIncluded: false,
      fullTextReviewAllowed: false,
      archivedMessages: removedIndexes.length,
      archiveReadRequiredForOmittedText: true
    },
    audit
  };
}

// This projection never summarizes required prose. It removes exact duplicate
// strings only; optional archival must be explicitly declared by the caller.
function projectWritingContext({
  context,
  step,
  scopeId,
  capsuleStore,
  requiredPaths = [],
  archivablePaths = [],
  bindings = {}
} = {}) {
  if (!context || typeof context !== 'object' || Array.isArray(context))
    fail('CONTEXT_ARGUMENT', '写作上下文必须是对象。');
  if (
    [...requiredPaths, ...archivablePaths].some(
      (key) =>
        typeof key !== 'string' ||
        key.split('.').some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))
    )
  )
    fail('CONTEXT_PATH', '上下文材料路径无效。');
  if (
    typeof context.body === 'string' &&
    /^[a-f0-9]{64}$/.test(context.artifactSha256 || '') &&
    materialHash(context.body) !== context.artifactSha256
  )
    fail('CONTEXT_SOURCE_CHANGED', '当前受审正文与冻结工件SHA不一致，未将其他版本作为审读材料。');
  const projected = clone(context),
    full = canonical(projected),
    sourceSha256 = materialHash(projected),
    references = [],
    deduplicated = [],
    required = new Set([
      'body',
      'input.requirements',
      'input.idea',
      'revisionScope',
      'reviewOnlyFeedback',
      'issues',
      'reports',
      'artifactSha256',
      'contextSha256',
      ...requiredPaths
    ]);
  const protectedPath = (key) =>
    [...required].some((p) => key === p || key.startsWith(p + '.') || p.startsWith(key + '.')) ||
    key === 'chapters' ||
    /^chapters\.\d+(?:\.text)?$/.test(key) ||
    key === 'stageContract' ||
    key.startsWith('stageContract.');
  const get = (key) => key.split('.').reduce((v, k) => v?.[k], projected),
    set = (key, value) => {
      const parts = key.split('.'),
        leaf = parts.pop(),
        parent = parts.reduce((v, k) => v?.[k], projected);
      if (parent && typeof parent === 'object') parent[leaf] = value;
    };
  for (const key of archivablePaths) {
    if (typeof key !== 'string' || !key || protectedPath(key))
      fail(
        'CONTEXT_PROTECTED_MATERIAL',
        '当前正文、要求、审读意见或同SHA材料不能归档替代完整原文。'
      );
    const value = get(key);
    if (value === undefined) continue;
    if (!capsuleStore) fail('CONTEXT_ARCHIVE_REQUIRED', '旧材料归档入口尚未接通。');
    const ref = capsuleStore.archive({
      scopeId,
      payload: value,
      kind: 'writing_previous_material',
      bindings
    });
    references.push({ path: key, ref });
    set(key, {
      schema: 'shengjiang.context-material-ref.v1',
      archiveRef: ref,
      authority: 'external_reference_not_permission',
      fullTextIncluded: false,
      notice: '此处原文已完整归档，本次未发送全文；不能把摘要当已通读。'
    });
  }
  const strings = [];
  const visit = (value, key = '') => {
    if (typeof value === 'string' && value.length >= 512)
      strings.push({ key, value, protected: protectedPath(key) });
    else if (value && typeof value === 'object')
      for (const [name, v] of Object.entries(value)) visit(v, key ? key + '.' + name : name);
  };
  visit(projected);
  strings.sort((a, b) => Number(b.protected) - Number(a.protected) || a.key.localeCompare(b.key));
  const seen = new Map();
  for (const entry of strings) {
    const digest = materialHash(entry.value),
      previous = seen.get(digest);
    if (previous && previous.value === entry.value && !entry.protected) {
      set(entry.key, {
        schema: 'shengjiang.context-exact-reference.v1',
        path: previous.key,
        sha256: digest,
        characters: entry.value.length,
        fullTextPresentAtReferencedPath: true
      });
      deduplicated.push({ path: entry.key, fullTextPath: previous.key, sha256: digest });
    } else if (!previous) seen.set(digest, entry);
  }
  return {
    context: projected,
    sourceSha256,
    projectedSha256: materialHash(projected),
    step: step || null,
    archiveRefs: references,
    deduplicated,
    coverage: {
      protectedTextIncluded: true,
      fullOriginalContextIncluded: references.length === 0,
      fullTextReviewAllowed: references.length === 0
    },
    audit: {
      sourceCharacters: full.length,
      projectedCharacters: canonical(projected).length,
      lossySummary: false,
      archivedPaths: references.map((r) => r.path)
    }
  };
}
module.exports = {
  estimateTokens,
  estimateMessages,
  resolveBudget,
  resolveOutputLimit,
  budgetMessages,
  projectWritingContext,
  groupMessages,
  ...require('./writing-context-lossless.cjs')
};
