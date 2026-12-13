'use strict';
const { bookstorePlatforms } = require('./ranking-workflows.cjs');
const { successReceipt } = require('./assistant-receipts.cjs');
const names = { fanqie:'番茄', qidian:'起点', jinjiang:'晋江', qimao:'七猫', shuqi:'书旗', zongheng:'纵横', faloo:'飞卢' };
const allBooks = bookstorePlatforms({ includeQimao:true, includeShuqi:true, includeZongheng:true, includeFaloo:true });
const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai', dateStyle:'short', timeStyle:'short' });
function when(value) {
  return value && Number.isFinite(Date.parse(value)) ? stamp.format(new Date(value)) : '';
}
function boardSummary(kind, result, scan) {
  const novel = kind === 'novel';
  const boards = result.boards || [];
  const lines = [];
  let usable = 0;
  for (const board of boards) {
    const label = board.name || board.sourceName || names[board.platform] || board.boardId;
    const date = novel ? board.asOf : when(board.sourceUpdatedAt || board.collectedAt);
    const available = board.count > 0 || ['official-empty','no-verified-daily'].includes(board.status);
    const old = board.stale || board.error || ['error','failed','unavailable'].includes(board.status);
    if (available && !old) usable++;
    const info = [old ? '上次可用记录' : available ? '已读' : '暂无可核实条目'];
    if (date) info.push((novel ? '统计日 ' : board.sourceUpdatedAt ? '来源更新时间 ' : '采集时间 ') + date);
    if (board.count) info.push(board.count + (novel ? ' 部' : ' 条'));
    if (board.partial) info.push('部分覆盖');
    if (board.officialStatus === 'limited') info.push('官网本轮访问受限');
    const first = (board.top || board.items || [])[0];
    if (scan && first?.title) {
      const sample = novel ? '《' + first.title + '》' : first.title;
      info.push((novel ? '样本 ' : '条目 ') + sample +
        (novel && first.value != null && board.metric ? '（' + board.metric + ' ' + first.value + '）' : ''));
    }
    const url = board.sourceUrl || first?.sourceUrl || first?.url;
    lines.push(label + '：' + info.join('，') + (url && /^https?:\/\//i.test(url) ? ' [来源](' + url + ')' : ''));
  }
  if (novel) {
    const seen = new Set(boards.map(board => board.platform));
    const missing = allBooks.filter(id => !seen.has(id));
    if (missing.length) lines.push('本次未取到：' + missing.map(id => names[id]).join('、') + '。');
  } else if (Number.isSafeInteger(result.refreshedCount))
    lines.push('服务返回 ' + boards.length + ' 份榜单快照，本轮新抓取 ' + result.refreshedCount + ' 份。');
  if (result.cooldownRemainingMs > 0) lines.push('部分来源在刷新冷却期，展示服务返回的最近记录。');
  const at = when(result.observedAt);
  const title = (novel ? '阿探查了七家书城' : '阿探查了自媒体榜单') + '，取得 ' + usable + ' 份可核实的榜单。' +
    (at ? '本次核对时间为北京时间 ' + at + '。' : '');
  return { usable, text: [title, ...lines].join('\n') };
}
async function readRankings(service, run, signal) {
  const { kind, action } = run.rankingRequest;
  const kinds = kind === 'both' ? ['novel','media'] : [kind];
  const parts = [];
  let usable = 0, lastError;
  const current = () => { signal.throwIfAborted(); service.assertRunAccount(run); };
  for (const domain of kinds) {
    current();
    const command = 'research.cloud.refresh';
    const args = domain === 'novel' ? { kind:domain, scope:'bookstores', platforms:allBooks } : { kind:domain };
    service.event(run, { type:'tool_start', command, message:'阿探正在核对' + (domain === 'novel' ? '七家书城' : '自媒体') + '的榜单。' });
    run.commandReceipts ||= [];
    try {
      const result = await service.boundExecute(run, command, args, run.commandReceipts.length + 1);
      current();
      const summary = boardSummary(domain, result, action === 'scan');
      usable += summary.usable;
      parts.push(summary.text);
      run.commandReceipts.push({ ...successReceipt(command, result), ok: summary.usable > 0, kind: domain, at: new Date().toISOString() });
      service.event(run, { type:'tool_complete', command, message:'阿探取得了 ' + summary.usable + ' 份可核实的榜单。' });
    } catch (error) {
      current();
      lastError = error;
      run.commandReceipts.push({ command, kind:domain, ok:false, at:new Date().toISOString() });
      parts.push((domain === 'novel' ? '小说榜单' : '自媒体榜单') + '本次未能取得结果。' + service.redact(error.message));
      if (['TOOL_NOT_ALLOWED','ACTION_NOT_APPROVED','PERMISSION_CANCELLED','LOGIN_REQUIRED','SESSION_CHANGED'].includes(error.code)) break;
    }
  }
  current();
  return { text: parts.join('\n\n'), usable, errorCode: lastError?.code || 'RESEARCH_SOURCE' };
}
module.exports = { readRankings };
