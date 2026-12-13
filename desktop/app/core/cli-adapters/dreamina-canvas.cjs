'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { MAX_OUTPUTS, jsonOf } = require('./common.cjs');
const { scan } = require('../media-file-io.cjs');

const USER_PROFILE = 'REIGNIX_DREAMINA_CANVAS_PROFILE';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RESOURCE_ID =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|resource_\d{1,24}(?:-\d{1,8})?)$/;
const DIGEST = /^[0-9a-f]{64}$/;
const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';
const MULTIMODAL_MODE = 'multimodal-to-video';
const MULTIMODAL_TYPES = {
  image: ['image/png', 'image/jpeg', 'image/webp', 'image/bmp', 'image/gif'],
  video: ['video/mp4', 'video/quicktime'],
  audio: ['audio/wav', 'audio/mpeg']
};
const MAX_REFERENCE_BYTES = 512 * 1024 * 1024;
const RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];
const SEEDANCE_20 = {
  minDuration: 4,
  maxDuration: 15,
  resolutions: ['720p'],
  prompt: 4000,
  maxFrames: 2,
  multimodal: { max: 12, image: 9, video: 3, audio: 3, visualRequired: true }
};
const SEEDANCE_25 = {
  minDuration: 4,
  maxDuration: 30,
  resolutions: ['480p', '720p', '1080p', '4k'],
  prompt: 15000,
  maxFrames: 2,
  multimodal: { max: 50, image: 30, video: 10, audio: 10 }
};
const MODELS = {
  seedance_pro_fast: {
    minDuration: 5,
    maxDuration: 10,
    resolutions: ['720p', '1080p'],
    prompt: 2000,
    maxFrames: 1
  },
  'seedance_2.0_mini': SEEDANCE_20,
  'seedance_2.0_fast_vip': SEEDANCE_20,
  'seedance_2.0_vip': { ...SEEDANCE_20, resolutions: ['720p', '1080p', '4k'] },
  'seedance_2.5': SEEDANCE_25,
  'seedance_2.5_draft': { ...SEEDANCE_25, resolutions: ['480p'] },
  'seedance_2.5_flash': {
    ...SEEDANCE_25,
    resolutions: ['480p', '720p'],
    multimodal: { max: 20, image: 10, video: 5, audio: 5 }
  }
};
const COMPLETE = new Set(['completed', 'complete', 'success', 'succeeded']);
const TERMINAL_FAILURE = new Set(['failed', 'canceled', 'cancelled', 'rejected']);
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, ...details });
}

function argsFor(args, environment) {
  const profile = environment?.[USER_PROFILE];
  if (!/^reignix-[a-f0-9]{64}$/.test(profile || ''))
    fail('CLI_ACCOUNT_SCOPE_UNAVAILABLE', '请先登录当前 REIGNIX 账号，再授权即梦画布。');
  return ['--format', 'json', '--non-interactive', '--profile', profile, ...args];
}

function responseData(result) {
  const response = jsonOf(result);
  return result.code === 0 && !result.timedOut && response?.ok === true ? response.data : null;
}

function commandEnvelope(result) {
  const outputs = [result?.stdout, ...(result?.code !== 0 ? [result?.stderr] : [])];
  for (const text of outputs.flatMap((output) => {
    const raw = String(output || '').trim();
    return [raw, raw.split(/\r?\n/).at(-1)];
  })) {
    try {
      return JSON.parse(text, (key, value, context) => {
        if (key !== 'userId' || typeof value !== 'number') return value;
        // Some official account replies encode 64-bit IDs as JSON numbers.
        // Use the original decimal text for account binding without precision loss.
        if (/^[1-9]\d{0,23}$/.test(context?.source || '')) return context.source;
        return Number.isSafeInteger(value) ? String(value) : null;
      });
    } catch {}
  }
  return null;
}

function officialVerificationPage(value) {
  if (typeof value !== 'string' || value.length > 4000) return '';
  try {
    const url = new URL(value);
    return url.origin === 'https://jimeng.jianying.com' &&
      url.pathname === '/ai-tool/cli-auth' &&
      !url.username &&
      !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
}

async function authorize({ execute, environment, signal, active, onChallenge }) {
  const invoke = (args, timeoutMs) =>
    execute(argsFor(args, environment), { env: environment, signal, timeoutMs });
  const profile = environment?.[USER_PROFILE];
  const initial = await invoke(['auth', 'login', '--no-browser'], 45_000);
  const data = responseData(initial);
  if (!data || data.profile !== profile) return { code: 1, timedOut: initial.timedOut };
  if (data.status === 'reused' || data.status === 'logged_in') return { code: 0 };
  const challenge = data.challenge;
  const url =
    officialVerificationPage(challenge?.verificationUriComplete) ||
    officialVerificationPage(challenge?.verificationUri);
  if (
    data.status !== 'authorization_required' ||
    !url ||
    typeof challenge?.deviceCode !== 'string' ||
    !/^[a-zA-Z0-9_.~+\/=\-]{8,2048}$/.test(challenge.deviceCode)
  )
    return { code: 1 };
  const userCode = /^[A-Za-z0-9-]{4,32}$/.test(challenge.userCode || '') ? challenge.userCode : '';
  if (!active()) fail('CLI_CANCELLED', '已取消本次操作。');
  onChallenge({ url, userCode });
  const completed = await invoke(
    ['auth', 'wait', '--device-code', challenge.deviceCode, '--timeout', '5m'],
    305_000
  );
  const final = responseData(completed);
  if (!active()) fail('CLI_CANCELLED', '已取消本次操作。');
  if (final?.status === 'logged_in' && final.profile === profile) return { code: 0 };
  return { code: 1, timedOut: completed.timedOut || jsonOf(completed)?.error?.code === 40011 };
}

async function accountInfo(invoke) {
  const result = await invoke(['auth', 'account'], { timeoutMs: 25_000 });
  const data = responseData(result);
  if (!data || typeof data.userId !== 'number' || data.userId <= 0) return null;
  return data;
}

function balance(data) {
  const amount = data?.availableCredits ?? data?.credits?.available;
  const value =
    typeof amount === 'number' || /^\d+(?:\.\d{1,4})?$/.test(String(amount || ''))
      ? Number(amount)
      : NaN;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

function identityHash(owner, task, purpose) {
  return createHash('sha256')
    .update(JSON.stringify(['reignix-dreamina-video', owner, task.projectId, task.id, purpose]))
    .digest();
}

function uuid(owner, task, purpose) {
  const bytes = identityHash(owner, task, purpose).subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const text = bytes.toString('hex');
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
}

function identities(provider, task) {
  const owner = task?.cliOwner || provider?.cliOwner;
  if (!DIGEST.test(owner || '') || (provider?.cliOwner && provider.cliOwner !== owner))
    fail('CLI_ACCOUNT_SCOPE_UNAVAILABLE', '请使用当前账号自己的即梦画布授权。');
  if (
    task?.kind !== 'video' ||
    !UUID.test(task.id || '') ||
    typeof task.projectId !== 'string' ||
    !task.projectId
  )
    fail('CLI_CANVAS_TASK_INVALID', '即梦视频任务缺少可恢复的作品和任务编号。');
  return {
    owner,
    projectId: uuid(owner, task, 'canvas'),
    nodeId: `node_${Array.from(identityHash(owner, task, 'node').subarray(0, 10), (byte) => CROCKFORD[byte & 31]).join('')}`,
    updateId: uuid(owner, task, 'update'),
    submitId: uuid(owner, task, 'submit')
  };
}

async function command(invoke, args, message, options = {}) {
  let result;
  try {
    result = await invoke(args, { timeoutMs: 45_000, ...options });
  } catch (error) {
    if (error.code === 'CLI_CANCELLED') fail('CLI_CANCELLED', '已停止当前即梦画布操作。');
    if (error.code === 'CLI_TIMEOUT') fail('CLI_TIMEOUT', message);
    fail('CLI_CANVAS_COMMAND_FAILED', message);
  }
  if (result?.code === 11)
    fail('CLI_AUTH_REQUIRED', '即梦画布授权不可用，请重新核对当前账号的授权。');
  const response = commandEnvelope(result);
  const diagnostics = response?.error?.diagnostics;
  if (
    Array.isArray(diagnostics) &&
    diagnostics.some(
      (item) => item?.detail === 'The selected model or resolution requires VIP membership.'
    )
  )
    fail(
      'CLI_CANVAS_MEMBERSHIP_REQUIRED',
      '当前授权的即梦账号没有所选模型或清晰度的会员权限。请核对即梦会员及授权账号后重新询价。'
    );
  const data =
    result?.code === 0 && !result.timedOut && response?.ok === true ? response.data : null;
  if (!data || typeof data !== 'object') fail('CLI_CANVAS_COMMAND_FAILED', message);
  return data;
}

function accountFingerprint(userId) {
  const id = String(userId ?? '');
  if ((typeof userId === 'number' && !Number.isSafeInteger(userId)) || !/^[1-9]\d{0,23}$/.test(id))
    fail('CLI_AUTH_REQUIRED', '无法确认当前授权的即梦账号。');
  return sha(`reignix-jimeng-canvas-personal:${id}`);
}

async function personalAccount(invoke) {
  const data = await command(invoke, ['space', 'current'], '暂时无法核对即梦账号所属空间。');
  if (data.kind !== 'personal')
    fail('CLI_CANVAS_PERSONAL_REQUIRED', '请在即梦画布使用已授权账号的个人空间。');
  return accountFingerprint(data.userId);
}

function verifySubject(data, account) {
  const subject = data.consumptionSubject;
  if (subject && (subject.kind !== 'personal' || accountFingerprint(subject.userId) !== account))
    fail('CLI_CANVAS_ACCOUNT_CHANGED', '即梦积分结算账号发生变化，请重新询价。');
}

function videoCapabilities(model) {
  if (!Object.hasOwn(MODELS, model)) return null;
  const { resolutions, minDuration, maxDuration, maxFrames, multimodal } = MODELS[model];
  return {
    modes: [
      'text-to-video',
      'image-to-video',
      ...(maxFrames > 1 ? ['first-last-frame'] : []),
      ...(multimodal ? [MULTIMODAL_MODE] : [])
    ],
    resolutions,
    minDuration,
    maxDuration,
    ratios: RATIOS,
    defaults: { resolution: resolutions.includes('720p') ? '720p' : resolutions[0], duration: 5 },
    ...(multimodal ? { multimodal: { ...multimodal, formats: MULTIMODAL_TYPES } } : {})
  };
}

function multimodalType(mime) {
  return Object.keys(MULTIMODAL_TYPES).find((type) => MULTIMODAL_TYPES[type].includes(mime));
}

function validateMultimodalReferences(model, refs, prompt) {
  const limits = videoCapabilities(model)?.multimodal;
  if (!limits || !refs.length || refs.length > limits.max)
    fail('CLI_CANVAS_REFERENCE_INVALID', '请选择当前即梦型号允许数量的全能参考素材。');
  const counts = { image: 0, video: 0, audio: 0 };
  for (const ref of refs) {
    const type = multimodalType(ref.mime);
    if (!type || (ref.type && ref.type !== type) || ++counts[type] > limits[type])
      fail('CLI_CANVAS_REFERENCE_INVALID', '参考素材的格式或数量超出了所选即梦型号的范围。');
    if (ref.size > MAX_REFERENCE_BYTES)
      fail('CLI_CANVAS_REFERENCE_INVALID', '单个全能参考素材须小于或等于 512 MiB。');
  }
  if (limits.visualRequired && !counts.image && !counts.video)
    fail('CLI_CANVAS_REFERENCE_INVALID', '当前即梦型号需要至少一张图片或一段视频参考。');
  if (typeof prompt === 'string') multimodalPrompt(prompt, refs);
}

const REFERENCE_LABELS = { 图片: 'image', 视频: 'video', 音频: 'audio' };
function multimodalPrompt(prompt, refs, bindings) {
  if (prompt.includes('{{'))
    fail('CLI_CANVAS_REFERENCE_INVALID', '请用 @图片、@视频或 @音频标号引用作品素材。');
  const byType = { image: [], video: [], audio: [] };
  for (const [index, ref] of refs.entries()) byType[multimodalType(ref.mime)].push(index);
  // Local workspace references alone determine what is sent to the provider.
  // Replace user-facing numbered mentions with the CLI's registered resource IDs.
  return prompt.replace(/@(图片|视频|音频)\s*([1-9]\d*)/g, (_, label, n) => {
    const index = byType[REFERENCE_LABELS[label]][Number(n) - 1];
    if (index === undefined)
      fail('CLI_CANVAS_REFERENCE_INVALID', `提示词中的 @${label}${n} 没有对应参考素材。`);
    return bindings ? `{{${bindings[index]}}}` : '';
  });
}

function videoPlan(provider, task, refs) {
  const options = task.options || {};
  const model = provider?.model || task.model;
  if (!Object.hasOwn(MODELS, model))
    fail('CLI_CANVAS_MODEL_UNSUPPORTED', '请选择已接入的即梦画布视频模型。');
  const config = MODELS[model];
  const modes = {
    'text-to-video': 't2v',
    'image-to-video': 'first_last_frame',
    'first-last-frame': 'first_last_frame',
    [MULTIMODAL_MODE]: 'm2v'
  };
  const mode = Object.hasOwn(modes, task.mode) ? modes[task.mode] : '';
  const count = options.count ?? 1;
  const duration = options.duration ?? 5;
  const ratio = options.aspectRatio || '16:9';
  const resolution = String(
    options.resolution || videoCapabilities(model).defaults.resolution
  ).toLowerCase();
  if (
    !mode ||
    (mode === 't2v' && refs.length !== 0) ||
    (task.mode === 'image-to-video' && refs.length !== 1) ||
    (task.mode === 'first-last-frame' && (refs.length < 1 || refs.length > config.maxFrames))
  )
    fail('CLI_CANVAS_REFERENCE_INVALID', '参考图数量与所选即梦模型或生成方式不符。');
  if (mode === 'm2v') validateMultimodalReferences(model, refs, task.prompt);
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_OUTPUTS ||
    !Number.isInteger(duration) ||
    duration < config.minDuration ||
    duration > config.maxDuration ||
    !RATIOS.includes(ratio) ||
    !config.resolutions.includes(resolution) ||
    typeof task.prompt !== 'string' ||
    !task.prompt.trim() ||
    task.prompt.length > config.prompt
  )
    fail('CLI_CANVAS_PARAMETERS', '即梦画布视频的提示词、时长、画幅或清晰度不符合当前型号要求。');
  return { mode, model, count, duration, ratio, resolution };
}

async function uploadReference(invoke, ids, task, ref, index) {
  const mediaType =
    task.mode === MULTIMODAL_MODE
      ? multimodalType(ref.mime)
      : ['image/png', 'image/jpeg', 'image/webp'].includes(ref.mime) && 'image';
  if (!ref?.assetId || typeof ref.path !== 'string' || !path.isAbsolute(ref.path) || !mediaType)
    fail('CLI_CANVAS_REFERENCE_INVALID', '请选用当前作品中已导入的参考素材。');
  const resourceId = uuid(ids.owner, task, `reference:${index}:${ref.assetId}`);
  const data = await command(
    invoke,
    [
      'resource',
      'upload',
      '--file',
      ref.path,
      '--type',
      mediaType,
      '--project-id',
      ids.projectId,
      '--resource-id',
      resourceId
    ],
    '参考素材未登记到即梦画布，请核对素材后重新询价。',
    { timeoutMs: 180_000 }
  );
  if (
    data.resourceId !== resourceId ||
    data.sourceProjectId !== ids.projectId ||
    data.mediaType !== mediaType
  )
    fail('CLI_CANVAS_REFERENCE_INVALID', '即梦画布没有确认当前参考素材的类型与归属。');
  return `res:${resourceId}`;
}

function fingerprintNode(node, ids) {
  if (
    node?.nodeId !== ids.nodeId ||
    (node.projectId && node.projectId !== ids.projectId) ||
    node.type !== 'video' ||
    !node.generation ||
    typeof node.generation !== 'object'
  )
    fail('CLI_CANVAS_DRAFT_INVALID', '无法核对即梦画布上本次待生成的视频草稿。');
  return sha(JSON.stringify(node.generation));
}

async function readDraft(invoke, ids) {
  const data = await command(
    invoke,
    ['node', 'show', '--project-id', ids.projectId, '--node-id', ids.nodeId],
    '暂时无法读取即梦画布的原视频草稿。'
  );
  if (data.projectId && data.projectId !== ids.projectId)
    fail('CLI_CANVAS_DRAFT_INVALID', '即梦返回的草稿不属于本次任务的画布。');
  const entry = data.nodes?.length === 1 ? data.nodes[0] : null;
  if (entry?.nodeId && entry.nodeId !== ids.nodeId)
    fail('CLI_CANVAS_DRAFT_INVALID', '即梦返回了不同的视频草稿节点。');
  return fingerprintNode(entry?.node, ids);
}

async function quoteDraft(invoke, ids, account) {
  const data = await command(
    invoke,
    ['node', 'quote', '--project-id', ids.projectId, '--node-id', ids.nodeId],
    '暂时无法获取即梦积分报价。'
  );
  verifySubject(data, account);
  const item = data.items?.length === 1 ? data.items[0] : null;
  const value = data.totalMaxCredits;
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    !Number.isSafeInteger(data.draftVersion) ||
    data.draftVersion < 0 ||
    data.confirmable === false ||
    item?.nodeId !== ids.nodeId ||
    item.maxCredits !== value ||
    item.error
  )
    fail('CLI_CANVAS_QUOTE_UNAVAILABLE', '即梦未返回完整的积分报价，请稍后重试。');
  return { value, draftVersion: data.draftVersion };
}

function storedQuote(task, ids) {
  const quote = task.canvasQuote;
  if (
    !quote ||
    quote.projectId !== ids.projectId ||
    quote.nodeId !== ids.nodeId ||
    quote.submitId !== ids.submitId ||
    !DIGEST.test(quote.accountFingerprint || '') ||
    !DIGEST.test(quote.generationFingerprint || '') ||
    !Number.isSafeInteger(quote.draftVersion) ||
    quote.draftVersion < 0 ||
    !Number.isSafeInteger(quote.value) ||
    quote.value < 0
  )
    fail('CLI_CANVAS_QUOTE_REQUIRED', '请先获取并确认当前即梦视频草稿的积分报价。');
  return quote;
}

async function prepare({ provider, task, refs = [], invoke }) {
  const ids = identities(provider, task);
  const plan = videoPlan(provider, task, refs);
  const account = await personalAccount(invoke);
  const canvas = await command(
    invoke,
    ['canvas', 'create', `REIGNIX 视频 ${task.id.slice(0, 8)}`, '--project-id', ids.projectId],
    '未能准备本次即梦个人画布，请稍后重新询价。'
  );
  if (canvas.project?.projectId !== ids.projectId)
    fail('CLI_CANVAS_DRAFT_INVALID', '即梦未确认本次视频任务的画布编号。');
  const bindings = [];
  for (const [index, ref] of refs.entries())
    bindings.push(await uploadReference(invoke, ids, task, ref, index));
  const prompt = plan.mode === 'm2v' ? multimodalPrompt(task.prompt, refs, bindings) : task.prompt;
  const data = await command(
    invoke,
    [
      'node',
      'create',
      'video',
      '--project-id',
      ids.projectId,
      '--node-id',
      ids.nodeId,
      '--update-id',
      ids.updateId,
      '--mode',
      plan.mode,
      '--title',
      'REIGNIX 视频',
      '--model',
      plan.model,
      '--prompt',
      prompt,
      '--ratio',
      plan.ratio,
      '--resolution',
      plan.resolution,
      '--duration',
      String(plan.duration),
      '--count',
      String(plan.count),
      ...bindings.flatMap((binding) => ['--ref', binding])
    ],
    '即梦画布未能保存本次视频草稿，请核对模型及参考素材。'
  );
  verifySubject(data, account);
  if (data.node?.nodeId !== ids.nodeId)
    fail('CLI_CANVAS_DRAFT_INVALID', '即梦未确认本次视频草稿节点。');
  const generationFingerprint = await readDraft(invoke, ids);
  const quote = await quoteDraft(invoke, ids, account);
  return {
    ...quote,
    projectId: ids.projectId,
    nodeId: ids.nodeId,
    submitId: ids.submitId,
    accountFingerprint: account,
    generationFingerprint
  };
}

async function submit({ provider, task, invoke, beforeSend }) {
  let sentId;
  try {
    const ids = identities(provider, task);
    const quote = storedQuote(task, ids);
    if (typeof beforeSend !== 'function' || task.canvasApprovedCredits !== quote.value)
      fail('CLI_CANVAS_QUOTE_REQUIRED', '请明确确认本次即梦视频所需的积分上限。');
    const account = await personalAccount(invoke);
    if (account !== quote.accountFingerprint)
      fail('CLI_CANVAS_ACCOUNT_CHANGED', '当前即梦账号与询价时的账号不一致，请重新询价。');
    const latest = await quoteDraft(invoke, ids, account);
    if (latest.value !== quote.value || latest.draftVersion !== quote.draftVersion)
      fail('CLI_CANVAS_QUOTE_CHANGED', '即梦视频草稿或积分报价已改变，请重新询价并确认。');
    const confirmed = await command(
      invoke,
      [
        'node',
        'confirm',
        '--project-id',
        ids.projectId,
        '--node-id',
        ids.nodeId,
        '--credit-ceiling',
        String(quote.value)
      ],
      '即梦未确认本次积分批准，请重新询价。'
    );
    verifySubject(confirmed, account);
    const token = confirmed.creditConfirmationToken;
    if (
      confirmed.creditCeiling !== quote.value ||
      typeof token !== 'string' ||
      !/^[\x21-\x7e]{1,8192}$/.test(token)
    )
      fail('CLI_CANVAS_QUOTE_CHANGED', '即梦未确认与本次报价一致的积分上限。');
    if ((await readDraft(invoke, ids)) !== quote.generationFingerprint)
      fail('CLI_CANVAS_QUOTE_CHANGED', '即梦视频草稿内容已改变，请重新询价并确认。');
    await beforeSend(ids.submitId);
    sentId = ids.submitId;
    const run = await command(
      invoke,
      [
        'node',
        'run',
        '--project-id',
        ids.projectId,
        '--node-id',
        ids.nodeId,
        '--submit-id',
        ids.submitId,
        `--credit-token=${token}`
      ],
      '即梦提交结果暂时无法确认，请从原任务继续查询。'
    );
    verifySubject(run, account);
    const item = run.items?.length === 1 ? run.items[0] : null;
    if (item?.nodeId !== ids.nodeId || item.submitId !== ids.submitId)
      fail('CLI_CANVAS_SUBMISSION_UNCERTAIN', '即梦未确认原任务是否受理，请继续查询原任务。');
    if (TERMINAL_FAILURE.has(item.state))
      return { status: 'failed', remoteId: ids.submitId, error: '即梦拒绝了这次视频任务。' };
    return { status: 'processing', remoteId: ids.submitId, progress: 10 };
  } catch (error) {
    if (sentId)
      fail(
        'CLI_CANVAS_SUBMISSION_UNCERTAIN',
        '即梦提交状态未知，请用原任务查询，避免重复提交和扣费。',
        { remoteId: sentId }
      );
    throw Object.assign(error, { submissionRejected: true });
  }
}

async function download(invoke, workDir, projectId, resourceId) {
  const directory = await fs.promises.mkdtemp(
    path.join(await fs.promises.realpath(workDir), 'jimeng-')
  );
  const file = path.join(directory, 'video.mp4');
  const data = await command(
    invoke,
    ['resource', 'download', resourceId, '--project-id', projectId, '--output', file],
    '即梦视频已生成，但这次未能下载。可继续查询原任务。',
    { timeoutMs: 180_000 }
  );
  if (
    data.resourceId !== resourceId ||
    typeof data.path !== 'string' ||
    path.resolve(data.path) !== file ||
    !DIGEST.test(data.sha256 || '') ||
    !Number.isSafeInteger(data.size) ||
    data.size <= 0 ||
    data.size > MAX_VIDEO_BYTES
  )
    fail('CLI_CANVAS_DOWNLOAD_INVALID', '即梦未返回与当前视频匹配的文件校验信息。');
  const stat = await fs.promises.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size !== data.size || (await fs.promises.realpath(file)) !== file)
    fail('CLI_CANVAS_DOWNLOAD_INVALID', '即梦下载文件的路径或大小不匹配。');
  const media = await scan(file, { maxBytes: MAX_VIDEO_BYTES, expectedSha256: data.sha256 });
  if (media.size !== data.size)
    fail('CLI_CANVAS_DOWNLOAD_INVALID', '即梦下载文件校验失败，请继续查询原任务。');
  return { file };
}

async function status({ provider, task, remoteId, workDir, invoke }) {
  const ids = identities(provider, task);
  const quote = storedQuote(task, ids);
  if (remoteId !== ids.submitId)
    fail('CLI_CANVAS_TASK_INVALID', '即梦远端任务编号与当前作品不匹配。');
  if ((await personalAccount(invoke)) !== quote.accountFingerprint)
    fail('CLI_CANVAS_ACCOUNT_CHANGED', '请切回生成时授权的即梦账号，再查询原任务。');
  const data = await command(
    invoke,
    ['operation', 'status', remoteId, '--project-id', ids.projectId],
    '暂时无法查询即梦原任务，可稍后继续查询。'
  );
  if (data.operationRef !== remoteId)
    fail('CLI_CANVAS_TASK_INVALID', '即梦返回的原任务编号无法核对。');
  const state = String(data.state || '').toLowerCase();
  if (TERMINAL_FAILURE.has(state))
    return { status: 'failed', remoteId, error: '即梦视频任务未生成完整结果，请核对原任务。' };
  if (['absent', 'unknown', 'awaiting_confirmation', 'partial_success'].includes(state))
    return { status: 'processing', remoteId, message: '即梦提交或结果待核实，请继续查询原任务。' };
  if (!COMPLETE.has(state))
    return { status: 'processing', remoteId, progress: 40, message: '即梦正在生成视频。' };
  const resources = data.resources || [];
  const count = task.options?.count ?? 1;
  if (
    !Array.isArray(resources) ||
    resources.length !== count ||
    count < 1 ||
    count > MAX_OUTPUTS ||
    new Set(resources.map((resource) => resource.resourceId)).size !== count ||
    resources.some(
      (resource) =>
        !RESOURCE_ID.test(resource.resourceId || '') ||
        (resource.sourceProjectId && resource.sourceProjectId !== ids.projectId) ||
        !COMPLETE.has(String(resource.state || '').toLowerCase())
    )
  )
    fail(
      'CLI_CANVAS_OUTPUT_UNVERIFIED',
      '即梦没有返回与本次任务匹配的完整视频结果，请继续查询原任务。',
      { remoteId }
    );
  const outputs = [];
  for (const resource of resources)
    outputs.push(await download(invoke, workDir, ids.projectId, resource.resourceId));
  return { status: 'complete', remoteId, outputs };
}

module.exports = {
  MULTIMODAL_MODE,
  MAX_REFERENCE_BYTES,
  videoCapabilities,
  validateMultimodalReferences,
  USER_PROFILE,
  argsFor,
  authorize,
  async detect({ invoke }) {
    const data = responseData(await invoke(['version'], { timeoutMs: 15_000 }));
    const version = /^\d+\.\d+\.\d+$/.test(data?.version || '') ? data.version : '';
    return { installed: !!version && data.distribution === 'cn', version };
  },
  async auth({ invoke }) {
    const data = await accountInfo(invoke);
    return { loggedIn: !!data, credit: balance(data) };
  },
  async credits({ invoke }) {
    const data = await accountInfo(invoke);
    if (!data) fail('CLI_AUTH_REQUIRED', '请先完成即梦画布授权。');
    return { value: balance(data) };
  },
  async models({ invoke }) {
    const data = await command(
      invoke,
      ['model', 'ls', '--type', 'video'],
      '暂时无法读取即梦画布可用型号。'
    );
    return {
      models: (data.items || [])
        .filter(
          (item) =>
            Object.hasOwn(MODELS, item.model) &&
            item.type === 'video' &&
            item.modes?.some((mode) => mode.name === 't2v')
        )
        .map((item) => ({
          id: item.model,
          name: String(item.displayName || item.model).slice(0, 100)
        }))
    };
  },
  prepare,
  submit,
  status
};
