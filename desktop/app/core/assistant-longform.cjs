'use strict';

const POLITE = /^(?:(?:请帮我|请|帮我|现在|直接|先|这就)\s*)+/u;
const STOPPED = ['failed', 'interrupted', 'cancelled', 'needs_review'];
const ACTIVE = ['queued', 'running'];

function longformIntent(message) {
  const prose = message.trim().replace(POLITE, '');
  const command = prose
    .replace(/[。！!]+$/u, '')
    .trim()
    .replace(/\s+/gu, '');
  if (
    /^(?:可以)?(?:开始(?:这本长篇的?)?(?:写作|创作|长篇创作|立项)?|开写)(?:吧|了)?$/u.test(command)
  )
    return 'start';
  if (
    /^(?:继续(?:写作|创作|当前步骤|下一步|下一章|写下一章)?|接着写|续写|写下一章)(?:吧|了)?$/u.test(
      command
    )
  )
    return 'continue';
  if (/^(?:暂停|停止)(?:当前|本轮)?(?:写作|创作|任务)?(?:吧|了)?$/u.test(command)) return 'pause';
  if (
    /^(?:重试(?:当前|本轮|未完成的)?(?:步骤|写作|任务)?|恢复(?:当前|本轮)?(?:写作|任务|步骤))(?:吧|了)?$/u.test(
      command
    )
  )
    return 'retry';
  if (
    /^(?:按以下意见修改|(?:修改|返修)(?:当前(?:材料|方案|稿件))?)\s*[:：]\s*\S/u.test(prose) &&
    !/[?？]/u.test(prose.split(/[:：]/u)[0])
  )
    return 'revise';
  return null;
}

function wantsPlotProposal(prose) {
  const request = prose.trim().replace(POLITE, '');
  const subject = /(?:剧情|故事块|节点|主线|支线|情节|第[一二三四五六七八九十百两\d]+章)/u;
  const change =
    /^(?:排布|调整|移动|改写|调换|安排|生成|试排|为.+生成|把.+移到|(?:给出|提交|给我|写出|拟定).+(?:提案|候选|方案))/u;
  return (
    subject.test(request) &&
    change.test(request) &&
    !/(?:不要|别|暂不|先不|无需)(?:生成|提交|给|出)?(?:提案|候选|排布)/u.test(request) &&
    !/(?:如果|假设|举例|例如|是否要|该不该|要不要|[?？])/u.test(request)
  );
}

function planLongformAction(action, task, requestId) {
  const state = task.status;
  const args = { projectId: task.projectId, id: task.id };
  if (action === 'pause') {
    if (ACTIVE.includes(state))
      return { command: 'longform.cancel', args: { ...args, activeOnly: true } };
    return { reply: '当前没有正在运行的长篇步骤。已保存的材料可以继续查看。' };
  }
  if (action === 'start') {
    if (state === 'waiting_start') return { command: 'longform.begin', args };
    return { reply: '这部作品已经有创作进度。可以查看当前任务，再决定是否继续。' };
  }
  if (state === 'waiting_start')
    return { reply: '立项设置已保存。发送「开始写作」可以启动第一步。' };
  if (ACTIVE.includes(state)) return { reply: '当前步骤正在运行，可以在这里查看进度。' };
  if (state === 'waiting_approval' || task.awaitingApproval)
    return { reply: '当前材料等你审阅。请在右侧打开这版材料，再选择确认或补充意见。' };
  if (STOPPED.includes(state)) return { command: 'longform.resume', args: { ...args, requestId } };
  if (action === 'continue' && state === 'ready_for_user' && task.adoptedSha)
    return { command: 'longform.continue', args: { ...args, requestId, chapters: 1 } };
  return { reply: '请在右侧查看当前候选和审阅状态，再决定下一步。' };
}

module.exports = { longformIntent, wantsPlotProposal, planLongformAction };
