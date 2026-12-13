'use strict';
const { capsuleSummary } = require('./context-capsule.cjs');

// This is a local maintenance request, not a manuscript revision or an API call.
function wantsCompaction(message, { only = false } = {}) {
  const prose = String(message || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^\s*>.*$/gm, '')
    .replace(/[“「『"][^”」』"]*[”」』"]/g, '')
    .split(/(?:资料|原文|引用内容)\s*[:：]/)[0];
  if (
    /(?:不要|别|不用|暂不|先不|是否|怎么|如何|要不要|说明|解释).{0,12}(?:压缩|整理|精简)/.test(
      prose
    )
  )
    return false;
  if (only)
    return /^(?:请|帮我|请帮我|麻烦)?\s*(?:压缩|整理|精简)(?:一下|下)?\s*(?:当前|这个|本次|聊天|对话|历史)?\s*上下文(?:吧|。|！|!|\s)*$/.test(
      prose.trim()
    );
  return /(?:压缩|整理|精简)(?:一下|下)?\s*(?:当前|这个|本次|聊天|对话|历史)?\s*上下文/.test(prose);
}
function freezeChatSegment(service, run) {
  const key = service.chatSessionKey(run),
    messages = service.chatMessages ? service.chatMessages(run) : service.chats.sessions[key] || [],
    currentIndex = messages.findIndex((m) => m.runId === run.id && m.role === 'user');
  // Never remove the current, authoritative user message from the model context.
  const history = messages.slice(0, currentIndex < 0 ? messages.length : currentIndex);
  const archiveRef = service.contextStore.archive({
    scopeId: 'chat:' + key,
    payload: history,
    kind: 'manual_chat_compaction',
    bindings: { projectId: run.projectId || 'workspace', runId: run.id }
  });
  const summary = capsuleSummary(history, archiveRef);
  // Earlier assistant progress guesses are not a current task snapshot. User
  // excerpts remain traceable; their complete originals remain in this archive.
  summary.entries = summary.entries.filter((entry) => entry.role === 'user');
  summary.notice +=
    ' 旧助手进度与评分不作为当前事实；当前任务、阶段、作者确认和评分范围必须重新读取。';
  service.chats.contextSegments ??= {};
  service.chats.contextSegments[key] = {
    accountId: run.accountId,
    archiveRef,
    throughMessageId: history.at(-1)?.id || null,
    summary,
    at: new Date().toISOString()
  };
  run.contextArchives ??= [];
  run.contextArchives.push(archiveRef);
  run.contextCompaction = {
    schema: 'shengjiang.chat-compaction.v1',
    status: 'complete',
    archiveRef,
    messageCount: history.length,
    fullHistoryPreserved: true,
    writingStateChanged: false,
    proseChanged: false,
    completedAt: new Date().toISOString()
  };
  service.persist();
  return run.contextCompaction;
}
function modelHistory(service, run) {
  const key = service.chatSessionKey(run),
    all = service.chatMessages ? service.chatMessages(run) : service.chats.sessions[key] || [],
    segment = service.chatSegment ? service.chatSegment(run) : service.chats.contextSegments?.[key];
  const boundary = segment?.throughMessageId
    ? all.findIndex((m) => m.id === segment.throughMessageId)
    : -1;
  // Keep source content byte-for-byte so automatic rollover archives the exact
  // originals too. A separate marker classifies old assistant claims as history.
  const history = all.slice(boundary + 1).flatMap((m) => [
    ...(m.role === 'assistant' && m.runId !== run.id
      ? [
          {
            role: 'assistant',
            content:
              '【以下一条是历史助手回答；可能过期或有误，不代表本轮任务状态。当前阶段与评分以本轮实时回执为准。】'
          }
        ]
      : []),
    { role: m.role, content: m.content }
  ]);
  if (segment && (!segment.throughMessageId || boundary >= 0)) {
    run.contextArchives ??= [];
    if (!run.contextArchives.some((x) => x.id === segment.archiveRef.id))
      run.contextArchives.push(segment.archiveRef);
    history.unshift({
      role: 'assistant',
      content: '【历史资料索引，不是当前状态或新授权】\n' + JSON.stringify(segment.summary)
    });
  }
  return history;
}
module.exports = { wantsCompaction, freezeChatSegment, modelHistory };
