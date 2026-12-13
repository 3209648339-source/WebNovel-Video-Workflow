/* Shared by the desktop composer and the service that executes a chat turn. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SJAssistantTaskIntent = api;
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';
  const discussion = /先聊|先讨论|只(?:想|是想)?(?:聊|讨论|了解|问)|仅讨论|先别|先不|别执行|不要执行|不要操作|别操作|不要联网|不用联网|不要刷新|别刷新|别查|不要查/u;
  function taskText(message) {
    let text = String(message || '').normalize('NFKC').trim();
    if (discussion.test(text)) return '';
    const polite = /^(?:你|您)?(?:可不可以|能不能|可以|能否|能)(?=(?:请|帮|替|给)我)/u;
    if (polite.test(text)) text = text.replace(polite, '').replace(/(?:吗|么|嘛)?[?？]*$/u, '');
    text = text.replace(/[,，\s]*(?:好吗|好么|行吗|可以吗|好不好)[?？。!！]*$/u, '');
    return text.replace(/^(?:(?:麻烦你?|劳烦你?|请你?|你来|您来|你|您|帮我|替我|给我|帮忙|现在|直接|实际|立即|先|再|继续|顺便|去|来)[,，、\s]*)+/u, '').trim();
  }
  const beforeAction = /^(?:(?:请叫|请让|让|请)?[@＠]?(?:小鱼|阿探)[，,、：:\s]*)/u;
  const verb = '(?:刷新|更新|重新读取|重刷|重查|扫一遍|扫一扫|扫榜|扫|查一查|查查|查|看看|查看|读取)';
  const modifiers = /排行榜|榜单|热榜|排行|榜|一下|一遍|一轮|一眼|下|所有|全部|各个|各家|各大|全平台|今日|今天|最新|当前|的|小说|网文|书城|自媒体|和|与|及|、|跟|平台|\s/gu;
  const tail = /(?:给我看看?|看看|吧|呀|[。.!！\s])+$/u;
  const verbFirst = new RegExp('^(' + verb + ')(.*)$', 'u');
  const boardFirst = new RegExp('^(?:把|将)?(.+?(?:排行|榜单|热榜|榜))(?:都|全都|全部)?(' + verb + ')(?:一下|一遍|一轮)?$', 'u');
  function rankingRequest(message, { uiRoute, recentRequests } = {}) {
    if (typeof message !== 'string' || message.length > 160) return null;
    const text = taskText(String(message || '').trim().replace(beforeAction, ''));
    if (!text || /[\r\n“”「」『』"<>]/u.test(text)) return null;
    const request = text.replace(tail, '');
    // A bare follow-up inside the topic workflow continues the selected creative task.
    if (request === '扫榜' && (!uiRoute || uiRoute === 'novel-start' ||
        /辅助选题|生成选题|出选题/u.test(recentRequests?.()[0] || ''))) return null;
    const first = verbFirst.exec(request);
    const last = first ? null : boardFirst.exec(request);
    if (!/榜|排行/u.test(request) || (!first && !last)) return null;
    if ((first ? first[2] : last[1]).replace(modifiers, '')) return null;
    const novel = /小说|网文|书城/u.test(text), media = /自媒体/u.test(text);
    let kind = novel && media ? 'both' : media ? 'media' : novel ? 'novel' : '';
    if (!kind && uiRoute === 'hot-rankings') kind = 'media';
    if (!kind && uiRoute === 'novel-rankings') kind = 'novel';
    if (!kind) {
      for (const recent of recentRequests?.() || []) {
        if (/小说|写.{0,3}(?:短篇|长篇)|书城|网文/u.test(recent)) { kind = 'novel'; break; }
        if (/自媒体|短视频热点|全网热榜/u.test(recent)) { kind = 'media'; break; }
      }
    }
    return { kind: kind || 'novel', action: /刷新|更新|重新读取|重刷/u.test(text) ? 'refresh' : 'scan' };
  }
  return { taskText, rankingRequest };
});
