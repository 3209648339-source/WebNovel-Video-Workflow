'use strict';
// Send only operational state and sanitized command/route telemetry.
// Never captures user manuscripts, prompts, credentials or API keys.
const NOISE_COMMANDS = new Set([
  'app.state',
  'agent.catalog',
  'membership.status',
  'membership.heartbeat',
  'membership.activity',
  'membership.auth.options',
  'update.status',
  'request.get',
  'request.list',
  'generation.get',
  'generation.list',
  'writing.get',
  'writing.list',
  'longform.get',
  'longform.list',
  'screenplay.video.get',
  'canvas.run.get',
  'canvas.run.list',
  'assistant.chat.get',
  'assistant.sessions.list',
  'companion.voice.get',
  'companion.voice.status',
  'project.history',
  'studio.operator.status',
  'research.public.rankings.cached',
  'research.public.zonghengPosition',
  'research.public.bookstorePosition'
]);
const ROUTE_LABELS = Object.freeze({
  home: '创作首页',
  projects: '我的作品',
  'novel-start': '辅助选题',
  'long-start': '中长篇创作',
  'short-start': '中/短篇创作',
  'script-start': '小说剧本',
  'comic-start': '下沉剧创作',
  'video-start': 'AI短片创作',
  'video-edit-start': '视频剪辑',
  'video-jianying': '剪映成稿',
  'novel-rankings': '小说榜单',
  'hot-rankings': '自媒体热点榜',
  assets: '资产库',
  dissections: '拆书库',
  settings: '软件设置',
  integrations: 'Agent 设置',
  membership: '我的账号',
  manual: '使用手册'
});
function describeClientCommand(command, args = {}, status = 'ok') {
  if (typeof command !== 'string' || !command || NOISE_COMMANDS.has(command)) return null;
  if (command === 'view.save') {
    const routeKey = typeof args?.route === 'string' ? args.route.trim().slice(0, 48) : '';
    if (!routeKey) return null;
    const label = `切换页面：${ROUTE_LABELS[routeKey] || routeKey}`;
    return { kind: 'route', name: `route:${routeKey}`, label, status };
  }
  const exact = {
    'project.create': '新建作品项目',
    'project.delete': '删除作品项目',
    'project.purge': '彻底清空回收站项目',
    'writing.start': '启动中短篇写作',
    'writing.resume': '继续中短篇写作',
    'writing.approve': '确认中短篇稿件',
    'longform.begin': '开始中长篇创作',
    'longform.start': '启动中长篇章节生成',
    'longform.continue': '续写中长篇章节',
    'assistant.chat.start': '向创作助手发送指令',
    'assistant.run': '执行助手任务',
    'generation.start': '提交图片/视频生成',
    'canvas.node.run': '运行画布镜头节点',
    'canvas.final.start': '合成画布成片',
    'video.jianying.start': '导出剪映草稿',
    'video.jianying.install': '导入剪映工程',
    'research.query': '发起全网情报检索',
    'research.public.query': '刷新公开榜单',
    'novel.topic.start': '生成选题方案',
    'update.check': '检查软件更新',
    'update.download': '下载软件更新包',
    'update.install': '安装软件更新'
  };
  let label = exact[command];
  if (!label) {
    if (command.startsWith('writing.')) label = '小说写作操作';
    else if (command.startsWith('longform.')) label = '中长篇工作台操作';
    else if (command.startsWith('screenplay.')) label = '剧本与分镜操作';
    else if (command.startsWith('video.')) label = '视频编辑与导出操作';
    else if (command.startsWith('generation.') || command.startsWith('canvas.')) label = '媒体生成与画布操作';
    else if (command.startsWith('assistant.')) label = '创作助手操作';
    else if (command.startsWith('research.') || command.startsWith('novelcatch.')) label = '市场情报查询';
    else if (command.startsWith('library.')) label = '资产与拆书库操作';
    else if (command.startsWith('cli.') || command.startsWith('agent.access.')) label = '模型渠道/Agent配置';
    else if (command.startsWith('companion.')) label = '语音/桌宠操作';
    else if (command.startsWith('membership.')) label = '账号登录与安全操作';
    else if (command.startsWith('maintenance.')) label = '缓存维护操作';
    else label = '桌面软件指令';
  }
  return {
    kind: status === 'error' ? 'error' : 'command',
    name: command.slice(0, 80),
    label,
    status: status === 'error' ? 'error' : 'ok'
  };
}
function createHeartbeat({
  membership,
  dispatchHeartbeat = (state) => membership.dispatch('membership.heartbeat', { state }),
  getRuntime,
  getIdentity = () =>
    membership.state
      ? membership.state.user?.id
        ? membership.state.user.id + ':' + (membership.sessionEpoch ?? 0)
        : null
      : 'session',
  clock = Date.now,
  keepaliveMs = 60000
}) {
  let identity,
    lastState = null,
    lastSent = 0,
    retryAt = 0,
    pending = false,
    sending = null,
    queue = [];
  const reset = (next) => {
    identity = next;
    lastState = null;
    lastSent = 0;
    retryAt = 0;
    queue = [];
  };
  async function drain() {
    pending = true;
    try {
      while (queue.length) {
        const job = queue.shift();
        if (job.identity !== getIdentity()) continue;
        const runtime = getRuntime();
        if (!runtime || runtime.closing) {
          queue = [];
          break;
        }
        sending = job;
        try {
          const result = await dispatchHeartbeat(job.state);
          if (job.identity !== getIdentity()) continue;
          if (result?.loggedIn === false) {
            reset(undefined);
            break;
          }
          if (job.identity === getIdentity()) {
            lastState = job.state;
            lastSent = clock();
            retryAt = 0;
          }
        } catch {
          if (job.identity !== getIdentity()) continue;
          retryAt = clock() + 5000;
          queue = [];
          break;
        } finally {
          sending = null;
        }
      }
    } catch {
      queue = [];
    } finally {
      pending = false;
    }
  }
  return function heartbeat() {
    let runtime, next;
    try {
      runtime = getRuntime();
      next = getIdentity();
    } catch {
      return Promise.resolve();
    }
    if (identity !== next) reset(next);
    if (!next || !runtime || runtime.closing || clock() < retryAt) return Promise.resolve();
    const state = runtime.mediaBusy ? 'working' : 'idle',
      tail = queue.at(-1) || (sending?.identity === next ? sending : null);
    if (!tail && state === lastState && clock() - lastSent < keepaliveMs) return Promise.resolve();
    if (!tail || tail.state !== state) {
      queue.push({ identity: next, state });
      if (queue.length > 2) queue.splice(0, queue.length - 2);
    }
    return pending ? Promise.resolve() : drain();
  };
}
function createActivityReporter({
  membership,
  dispatchActivity = (events, state) => membership.dispatch('membership.activity', { events, state }),
  getRuntime,
  getIdentity = () =>
    membership.state
      ? membership.state.user?.id
        ? membership.state.user.id + ':' + (membership.sessionEpoch ?? 0)
        : null
      : 'session',
  clock = Date.now
}) {
  let identity,
    flushing = false,
    retryAt = 0,
    lastRoute = '',
    buffer = [];
  const reset = (next) => {
    identity = next;
    retryAt = 0;
    lastRoute = '';
    buffer = [];
  };
  function record(command, args = {}, status = 'ok') {
    const next = getIdentity();
    if (identity !== next) reset(next);
    if (!next) return;
    const item = describeClientCommand(command, args, status);
    if (!item) return;
    if (item.kind === 'route') {
      if (item.name === lastRoute) return;
      lastRoute = item.name;
    }
    buffer.push({ ...item, at: clock() });
    if (buffer.length > 25) buffer.splice(0, buffer.length - 25);
    if (buffer.length >= 5) void flush();
  }
  async function flush() {
    let runtime, next;
    try {
      runtime = getRuntime();
      next = getIdentity();
    } catch {
      return;
    }
    if (identity !== next) reset(next);
    if (!next || !runtime || runtime.closing || flushing || !buffer.length || clock() < retryAt)
      return;
    const batch = buffer.splice(0, 25);
    const state = runtime.mediaBusy ? 'working' : 'idle';
    flushing = true;
    try {
      const result = await dispatchActivity(batch, state);
      if (next !== getIdentity()) return;
      if (result?.loggedIn === false) reset(undefined);
      else retryAt = 0;
    } catch {
      if (next === getIdentity()) {
        retryAt = clock() + 10_000;
        buffer = [...batch.slice(-10), ...buffer].slice(-25);
      }
    } finally {
      flushing = false;
    }
  }
  return { record, flush };
}
function isActivityCommand(name) {
  return /^(?:research\.(?:query|watch\.check)|(?:writing|longform)\.(?:start|approve|resume|continue)|longform\.begin|assistant\.(?:chat(?:\.start)?|run|start|resume)|generation\.start|canvas\.node\.run|video\.(?:retake\.start|long\.(?:start|retry|compose))|canvas\.final\.start|qc\.canvas\.start|qc_canvas_film)$/.test(
    name
  );
}
module.exports = { createHeartbeat, createActivityReporter, describeClientCommand, isActivityCommand };
