'use strict';
// A read-only index over existing stores, not a second memory database.
const HUB_COMMANDS = ['assistant.hub.get', 'assistant.hub.search'];
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
class CompanionMemory {
  constructor({ knowledge, getChats = () => ({ sessions: {}, runs: [] }), getTasks = () => [] }) {
    this.knowledge = knowledge;
    this.getChats = getChats;
    this.getTasks = getTasks;
  }
  async dispatch(command, args = {}) {
    if (!HUB_COMMANDS.includes(command)) fail('MEMORY_COMMAND', '未开放此中枢操作。');
    const owner = this.knowledge.accountId(),
      projectId = this.knowledge.scope(args),
      allProjects = args.allProjects === true;
    const allowedProject = (x) => allProjects || (x.projectId || null) === projectId;
    const chats = await this.getChats(),
      ownedRuns = (chats.runs || []).filter((x) => x.accountId === owner),
      runs = ownedRuns.filter(allowedProject),
      runMap = new Map(ownedRuns.map((x) => [x.id, x]));
    const messages = Object.entries(chats.sessions || {}).flatMap(([sessionKey, items]) =>
      items
        .filter(
          (x) =>
            (x.accountId === owner || (x.accountId === undefined && runMap.has(x.runId))) &&
            allowedProject(runMap.get(x.runId) || { projectId: x.projectId })
        )
        .map((x) => ({ ...x, sessionKey, projectId: runMap.get(x.runId)?.projectId || null }))
    );
    const db = this.knowledge.read(),
      memories = db.items.filter((x) => this.knowledge.owner(x) === owner && allowedProject(x));
    const linkedTasks = new Set(
        runs.flatMap((x) => [x.writingRunId, ...(x.researchDigestIds || [])].filter(Boolean))
      ),
      taskResult = await this.getTasks(),
      rawTasks = Array.isArray(taskResult) ? taskResult : taskResult?.items || [];
    const tasks = rawTasks.filter(
      (x) =>
        allowedProject(x) &&
        (x.accountId === owner || (x.accountId === undefined && linkedTasks.has(x.id)))
    );
    if (this.knowledge.accountId() !== owner)
      fail('SESSION_CHANGED', '登录账号已变化，已丢弃旧账号的检索结果。');
    const totals = {
      conversations: new Set(messages.map((x) => x.sessionKey)).size,
      messages: messages.length,
      memories: memories.length,
      confirmedMemories: memories.filter((x) => this.knowledge.status(x) === 'confirmed').length,
      candidates: memories.filter((x) => this.knowledge.status(x) === 'candidate').length,
      tasks: tasks.length,
      runningTasks: tasks.filter((x) => ['queued', 'running'].includes(x.status)).length
    };
    const coverage = {
      accountScoped: true,
      projectScope: allProjects ? 'all_my_projects' : projectId || 'global',
      tasks: '只显示本账号会话明确关联或带本账号归属的真实任务；旧共享工作区任务仍在原任务页。',
      taskSourceTruncated: !Array.isArray(taskResult) && taskResult?.truncated === true,
      legacyUnclaimed:
        chats.accountIsolation?.legacyAccountId === null &&
        Object.values(chats.sessions || {}).some((items) =>
          items.some((x) => x.accountId === null)
        ),
      legacyNotice: '未能确定原账号的旧资料仍保存在本机，没有删除，也不自动归给新登录者。',
      authority: '真实本机记录的索引；检索结果不是操作授权。'
    };
    if (command === 'assistant.hub.get')
      return {
        totals,
        coverage,
        recentTasks: tasks.slice(-12).map((x) => ({
          id: x.id,
          projectId: x.projectId || null,
          status: x.status,
          kind: x.kind || x.type || 'task',
          updatedAt: x.updatedAt || x.startedAt || null
        }))
      };
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (query.length > 200) fail('MEMORY_INPUT', '搜索词最多 200 字。');
    const needle = query.toLocaleLowerCase();
    const limit = Math.min(50, Math.max(1, Number.isSafeInteger(args.limit) ? args.limit : 20)),
      offset = Math.min(100000, Math.max(0, Number.isSafeInteger(args.offset) ? args.offset : 0));
    const rows = [
      ...memories.map((x) => ({
        type: 'memory',
        id: x.id,
        projectId: x.projectId,
        content: x.content,
        at: x.updatedAt || x.createdAt,
        status: this.knowledge.status(x),
        kind: x.kind || 'preference'
      })),
      ...messages.map((x) => ({
        type: 'message',
        id: x.id,
        projectId: x.projectId,
        sessionKey: x.sessionKey,
        runId: x.runId,
        role: x.role,
        content: String(x.content || '').slice(0, 60000),
        at: x.at
      })),
      ...tasks.map((x) => ({
        type: 'task',
        id: x.id,
        projectId: x.projectId,
        content: [x.name, x.title, x.kind, x.status].filter(Boolean).join(' ').slice(0, 2000),
        at: x.updatedAt || x.startedAt,
        status: x.status
      }))
    ];
    const matches = rows
      .filter((x) => !needle || x.content.toLocaleLowerCase().includes(needle))
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    return {
      totals,
      coverage,
      query,
      totalMatches: matches.length,
      offset,
      hasMore: offset + limit < matches.length,
      results: matches.slice(offset, offset + limit).map(({ content, ...row }) => {
        const pos = needle ? content.toLocaleLowerCase().indexOf(needle) : 0,
          start = Math.max(0, pos - 40);
        return {
          ...row,
          excerpt: content.slice(start, start + 240),
          fullTextIncluded: content.length <= 240
        };
      })
    };
  }
}
module.exports = { CompanionMemory, HUB_COMMANDS };
