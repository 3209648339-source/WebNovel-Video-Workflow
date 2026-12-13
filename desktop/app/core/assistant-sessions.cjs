'use strict';
// Conversation metadata is additive. Legacy message arrays, IDs, account
// ownership and context capsules remain intact; every new conversation owns a
// separate message key and workspace binding.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { archivePath } = require('./assistant-event-archive.cjs');
const SESSION_COMMANDS = [
  'assistant.sessions.list',
  'assistant.sessions.create',
  'assistant.sessions.rename',
  'assistant.sessions.archive',
  'assistant.sessions.restore',
  'assistant.sessions.delete',
  'assistant.sessions.recall'
];
const copy = (value) => JSON.parse(JSON.stringify(value));
const now = () => new Date().toISOString();
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function title(value, fallback = '新想法') {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 80 ||
    /[\u0000-\u001f]/.test(value)
  )
    fail('INVALID_SESSION_TITLE', '会话名称请输入 1 至 80 个字。');
  return value.trim();
}
function removeSessionMaterials(assistantDir, accountId, sessionId) {
  const key = hash(JSON.stringify([accountId, sessionId]));
  const root = path.join(assistantDir, 'team-materials');
  const target = path.join(root, key);
  try {
    const entry = fs.lstatSync(target);
    if (!entry.isDirectory() || entry.isSymbolicLink() || fs.realpathSync(target) !== target)
      fail('SESSION_STORAGE_PATH', '附件缓存目录位置异常，无法清理。');
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
class AssistantSessions {
  constructor(service) {
    this.service = service;
    const chats = service.chats;
    if (chats.conversations === undefined) chats.conversations = [];
    if (!Array.isArray(chats.conversations))
      fail('ASSISTANT_DATA_ERROR', '会话目录无效，原始聊天保留。');
    this.indexLegacy();
  }
  owned(record, owner = this.service.currentAccountId()) {
    return record && record.accountId === owner;
  }
  find(id, owner = this.service.currentAccountId()) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(id))
      fail('INVALID_SESSION', '会话编号无效。');
    const record = this.service.chats.conversations.find(
      (r) => r.id === id && this.owned(r, owner)
    );
    if (!record) fail('NOT_FOUND', '当前账号没有这个会话。');
    return record;
  }
  runs(record) {
    const s = this.service;
    return s.chats.runs.filter(
      (r) =>
        s.chatSessionKey(r) === record.sessionKey &&
        (!s.getAccountId || r.accountId === record.accountId)
    );
  }
  messages(record) {
    const s = this.service;
    return (s.chats.sessions[record.sessionKey] || []).filter(
      (m) => !s.getAccountId || m.accountId === record.accountId
    );
  }
  indexLegacy() {
    const s = this.service,
      keys = new Set([
        ...Object.keys(s.chats.sessions),
        ...s.chats.runs.map((r) => s.chatSessionKey(r))
      ]);
    for (const key of keys) {
      const runs = s.chats.runs.filter((r) => s.chatSessionKey(r) === key),
        messages = s.chats.sessions[key] || [];
      const owners = s.getAccountId
        ? new Set(
            [...runs, ...messages].map((x) => x.accountId).filter((x) => typeof x === 'string' && x)
          )
        : new Set(['local']);
      for (const owner of owners) {
        if (s.chats.conversations.some((r) => r.sessionKey === key && r.accountId === owner))
          continue;
        const ownedRuns = runs.filter((r) => !s.getAccountId || r.accountId === owner),
          ownedMessages = messages.filter((m) => !s.getAccountId || m.accountId === owner),
          last = ownedRuns.at(-1),
          workspace = last?.scope === 'workspace' || key.endsWith('$workspace');
        const projectId = workspace
          ? s.workspaceState({ accountId: owner }).projectId || last?.projectId || null
          : last?.projectId || key.split(':').at(-1);
        s.chats.conversations.push({
          id: 'legacy-' + hash(owner + '\0' + key).slice(0, 40),
          sessionKey: key,
          accountId: owner,
          scope: workspace ? 'workspace' : 'project',
          projectId,
          title: workspace ? '之前的想法' : '作品对话',
          legacy: true,
          createdAt: ownedMessages[0]?.at || ownedRuns[0]?.startedAt || now(),
          updatedAt: ownedMessages.at(-1)?.at || last?.finishedAt || last?.startedAt || now()
        });
      }
    }
  }
  projectId(record) {
    return record.scope === 'workspace'
      ? this.service.workspaceState({ conversationId: record.id, accountId: record.accountId })
          .projectId || null
      : record.projectId;
  }
  summary(record) {
    const runs = this.runs(record),
      last = runs.at(-1),
      activities = new Set();
    const labels = {
      'project.create': '建立作品',
      'writing.start': '启动受管写作',
      'longform.start': '启动长篇写作',
      'writing.feedback': '提交写作反馈',
      'research.query': '查询资料',
      'research.read': '读取公开资料',
      'research.digest.start': '归纳资料',
      'document.save': '保存文档',
      'canvas.node.run': '运行画布创作',
      'generation.start': '提交媒体生成',
      'job.render': '导出视频'
    };
    for (const r of runs) {
      for (const receipt of r.commandReceipts || [])
        if (receipt.ok !== false && labels[receipt.command])
          activities.add(labels[receipt.command]);
      if (r.createdProjectId) activities.add('建立作品');
      if (r.writingRunId) activities.add('启动受管写作');
    }
    // A UI title may be a first-message excerpt. Never smuggle that old message
    // back into a new prompt under the name of a summary.
    return {
      kind: 'historical_work_summary',
      sessionId: record.id,
      title: record.projectName || (!record.titleFromMessage ? record.title : '想法讨论'),
      projectId: this.projectId(record),
      ...(record.projectName ? { projectName: record.projectName } : {}),
      activities: [...activities],
      turns: runs.length,
      lastRunStatus: last?.status || null,
      lastKnownAt: last?.finishedAt || last?.startedAt || record.updatedAt,
      writingTaskIds: [...new Set(runs.map((r) => r.writingRunId).filter(Boolean))].slice(-8),
      notice: '历史工作索引，不是当前状态、正文审读结论或新操作授权；当前进度须重新读取实际任务。'
    };
  }
  public(record) {
    const runs = this.runs(record),
      last = runs.at(-1);
    return {
      id: record.id,
      title: record.title,
      scope: record.scope,
      projectId: this.projectId(record),
      createdAt: record.createdAt,
      updatedAt: last?.finishedAt || last?.startedAt || record.updatedAt,
      messageCount: this.messages(record).length,
      lastRunStatus: last?.status || null,
      summary: this.summary(record),
      ...(record.teamRoom ? { teamRoom: record.teamRoom } : {}),
      ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
      legacy: record.legacy === true
    };
  }
  list(args = {}) {
    this.indexLegacy();
    if (args.archived !== undefined && typeof args.archived !== 'boolean')
      fail('INVALID_SESSION_PAGE', '请选择正在使用或已归档的会话。');
    const limit = args.limit === undefined ? 50 : args.limit,
      offset = args.offset === undefined ? 0 : args.offset;
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      fail('INVALID_SESSION_PAGE', '会话列表分页无效。');
    const items = this.service.chats.conversations
      .filter((r) => this.owned(r) && Boolean(r.archivedAt) === (args.archived === true))
      .map((r) => this.public(r))
      .sort(
        (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || a.id.localeCompare(b.id)
      );
    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      offset,
      hasMore: offset + limit < items.length
    };
  }
  async create(args = {}) {
    if (Object.keys(args).some((k) => !['title', 'scope', 'projectId', 'teamRoom'].includes(k)))
      fail('INVALID_SESSION', '新会话仅接受名称与作品范围。');
    const s = this.service,
      owner = s.currentAccountId(),
      scope = args.scope ?? (args.projectId ? 'project' : 'workspace');
    if (
      !['project', 'workspace'].includes(scope) ||
      (scope === 'workspace' && args.projectId) ||
      (scope === 'project' &&
        (typeof args.projectId !== 'string' || !args.projectId || args.projectId.length > 200))
    )
      fail('INVALID_SESSION_SCOPE', '请选择新想法或一个明确作品。');
    if (args.teamRoom !== undefined && (typeof args.teamRoom !== 'string' || !Object.hasOwn(require('./assistant-team.cjs').rooms, args.teamRoom)))
      fail('INVALID_TEAM_ROOM', '请选择已有的规划或私聊。');
    const safeTitle = title(args.title, scope === 'project' ? '作品对话' : '新想法');
    let context;
    if (scope === 'project') context = await s.getContext(args.projectId);
    if (s.currentAccountId() !== owner) fail('SESSION_CHANGED', '登录账号已变化，未创建会话。');
    const id = crypto.randomUUID(),
      at = now(),
      record = {
        id,
        sessionKey: '$session:' + hash(owner).slice(0, 32) + ':' + id,
        accountId: owner,
        scope,
        ...(args.teamRoom ? {teamRoom:args.teamRoom} : {}),
        projectId: scope === 'project' ? args.projectId : null,
        title: s.redact(safeTitle),
        customTitle: args.title !== undefined,
        createdAt: at,
        updatedAt: at,
        ...(scope === 'workspace' ? { workspace: {} } : {})
      };
    const name = context?.project?.name || context?.name;
    if (typeof name === 'string') {
      record.projectName = s.redact(name).slice(0, 200);
      if (!record.customTitle) record.title = record.projectName.slice(0, 80) || safeTitle;
    }
    s.chats.conversations.push(record);
    s.chats.sessions[record.sessionKey] = [];
    try {
      s.persist();
    } catch (e) {
      s.chats.conversations.splice(s.chats.conversations.indexOf(record), 1);
      delete s.chats.sessions[record.sessionKey];
      throw e;
    }
    return this.public(record);
  }
  rename(args = {}) {
    if (Object.keys(args).some((k) => !['sessionId', 'title'].includes(k)))
      fail('INVALID_SESSION', '重命名仅接受会话编号与名称。');
    const r = this.find(args.sessionId),
      before = copy(r);
    r.title = this.service.redact(title(args.title));
    r.customTitle = true;
    r.titleFromMessage = false;
    r.updatedAt = now();
    try {
      this.service.persist();
    } catch (e) {
      for (const key of Object.keys(r)) delete r[key];
      Object.assign(r, before);
      throw e;
    }
    return this.public(r);
  }
  assertPresent(scope) {
    const record = scope.record;
    if (record && this.find(record.id) !== record)
      fail('SESSION_CHANGED', '会话已变化，请重新选择。');
  }
  assertActive(scope) {
    this.assertPresent(scope);
    if (scope.record?.archivedAt)
      fail('SESSION_ARCHIVED', '请恢复这个会话后再继续。');
  }
  assertIdle(record) {
    const s = this.service;
    if (s.activeChatTurn(record.sessionKey) || s.pendingChatTurns(record.sessionKey).length)
      fail('ASSISTANT_BUSY', '请先完成或暂停助手、处理排队消息，再管理这个会话。');
  }
  setArchived(args, archived) {
    if (Object.keys(args).some((key) => key !== 'sessionId'))
      fail('INVALID_SESSION', '请选择一个会话。');
    const record = this.find(args.sessionId);
    if (Boolean(record.archivedAt) === archived) return this.public(record);
    this.assertIdle(record);
    const before = record.archivedAt;
    if (archived) record.archivedAt = now();
    else delete record.archivedAt;
    try {
      this.service.persist();
    } catch (error) {
      if (before) record.archivedAt = before;
      else delete record.archivedAt;
      throw error;
    }
    return this.public(record);
  }
  finishErasure(entry) {
    const s = this.service;
    const { sessionKey, runIds, accountId, sessionId } = entry;
    // A legacy workspace/project key can be reused after deletion. Finish
    // only while it still belongs exclusively to the removed conversation.
    if (sessionKey && !s.chats.conversations.some((record) => record.sessionKey === sessionKey) &&
        !s.chats.runs.some((run) => s.chatSessionKey(run) === sessionKey) &&
        !s.chats.sessions[sessionKey]?.length)
      s.contextStore.removeScope('chat:' + sessionKey);
    for (const id of runIds) {
      if (!s.chats.runs.some((run) => run.id === id))
        fs.rmSync(archivePath(s.dir, id), { force: true });
    }
    removeSessionMaterials(path.resolve(s.dir), accountId, sessionId);
    const before = s.chats.pendingErasures;
    s.chats.pendingErasures = before.filter((candidate) => candidate !== entry);
    try {
      s.persist();
    } catch (error) {
      s.chats.pendingErasures = before;
      throw error;
    }
  }
  finishPendingErasures() {
    for (const entry of this.service.chats.pendingErasures || []) {
      try {
        this.finishErasure(entry);
      } catch {
        // The deleted chat stays hidden after an I/O error. A later launch
        // retries cache cleanup without recreating its chat or touching others.
      }
    }
  }
  delete(args = {}) {
    if (Object.keys(args).some((key) => !['sessionId', 'confirm'].includes(key)) || args.confirm !== true)
      fail('INVALID_SESSION_DELETE', '请确认永久删除当前选中的会话。');
    const s = this.service;
    const accountId = s.currentAccountId();
    let entry = s.chats.pendingErasures?.find(
      (candidate) => candidate.accountId === accountId && candidate.sessionId === args.sessionId
    );
    if (!entry) {
      const record = this.find(args.sessionId);
      this.assertIdle(record);
      const { sessionKey } = record;
      const chats = s.chats;
      const runs = new Set(this.runs(record));
      const messages = new Set(this.messages(record));
      const remaining = (chats.sessions[sessionKey] || []).filter((item) => !messages.has(item));
      const segment = chats.contextSegments?.[sessionKey];
      const ownsSegment = segment && (!s.getAccountId || segment.accountId === accountId);
      const shared = remaining.length || (segment && !ownsSegment) ||
        chats.conversations.some((item) => item !== record && item.sessionKey === sessionKey) ||
        chats.runs.some((run) => !runs.has(run) && s.chatSessionKey(run) === sessionKey);
      entry = {
        sessionId: record.id,
        accountId,
        runIds: [...runs].map((run) => run.id),
        ...(shared ? {} : { sessionKey })
      };
      const before = {
        conversations: chats.conversations,
        runs: chats.runs,
        sessions: chats.sessions,
        contextSegments: chats.contextSegments,
        pendingErasures: chats.pendingErasures
      };
      const sessions = { ...chats.sessions };
      if (remaining.length) sessions[sessionKey] = remaining;
      else delete sessions[sessionKey];
      const contextSegments = { ...chats.contextSegments };
      if (ownsSegment) delete contextSegments[sessionKey];
      Object.assign(chats, {
        conversations: chats.conversations.filter((item) => item !== record),
        runs: chats.runs.filter((run) => !runs.has(run)),
        sessions,
        contextSegments,
        pendingErasures: [...(chats.pendingErasures || []), entry]
      });
      try {
        s.persist();
      } catch (error) {
        Object.assign(chats, before);
        throw error;
      }
    }
    let cleanupPending = false;
    try {
      this.finishErasure(entry);
    } catch {
      cleanupPending = true;
    }
    return { deleted: entry.sessionId, cleanupPending };
  }
  noteFirstMessage(run, message) {
    const record = run.conversationId ? this.find(run.conversationId, run.accountId) : null;
    if (!record || record.customTitle || this.messages(record).length || record.projectName) return;
    const value = this.service
      .redact(String(message))
      .replace(/```[\s\S]*?```/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (value) {
      record.title = value.slice(0, 28) + (value.length > 28 ? '…' : '');
      record.titleFromMessage = true;
      record.updatedAt = now();
    }
  }
  resolve(args = {}) {
    const s = this.service,
      owner = s.currentAccountId();
    if (args.sessionId !== undefined) {
      const record = this.find(args.sessionId, owner),
        projectId = this.projectId(record);
      if (
        (args.scope !== undefined && args.scope !== record.scope) ||
        (args.projectId !== undefined && (args.projectId || null) !== projectId)
      )
        fail('SESSION_SCOPE', '会话与作品范围不一致，请重新选择会话。');
      return {
        workspace: record.scope === 'workspace',
        projectId,
        sessionKey: record.sessionKey,
        conversationId: record.id,
        sessionId: record.id,
        record
      };
    }
    const workspace = args.scope === 'workspace' || !args.projectId,
      projectId = workspace ? s.workspaceState().projectId || null : args.projectId,
      sessionKey = s.sessionKeyFor(workspace, projectId, owner);
    const record = s.chats.conversations.find(
      (r) => r.accountId === owner && r.sessionKey === sessionKey
    );
    return {
      workspace,
      projectId,
      sessionKey,
      sessionId: record?.id || (workspace ? 'workspace' : projectId),
      ...(record ? { record, conversationId: record.id } : {})
    };
  }
  bindCreatedProject(run, project) {
    const record = run.conversationId ? this.find(run.conversationId, run.accountId) : null;
    if (!record) return;
    record.projectId = project.id;
    record.projectName = this.service.redact(String(project.name || '')).slice(0, 200);
    if (!record.customTitle && record.projectName) record.title = record.projectName.slice(0, 80);
    record.updatedAt = now();
  }
  history(run) {
    this.indexLegacy();
    return this.service.chats.conversations
      .filter(
        (r) =>
          r.accountId === run.accountId &&
          !r.archivedAt &&
          r.teamRoom !== 'private' &&
          r.sessionKey !== this.service.chatSessionKey(run) &&
          this.runs(r).length
      )
      .map((r) => this.public(r))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, 6)
      .map((r) => r.summary);
  }
  recall(args = {}, run) {
    if (Object.keys(args).some((k) => !['query', 'limit'].includes(k)))
      fail('INVALID_SESSION_QUERY', '仅支持关键词与摘要数量。');
    const query = args.query === undefined ? '' : args.query,
      limit = args.limit === undefined ? 8 : args.limit;
    if (
      typeof query !== 'string' ||
      query.length > 200 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 20
    )
      fail('INVALID_SESSION_QUERY', '工作摘要查询无效。');
    this.indexLegacy();
    const owner = run?.accountId || this.service.currentAccountId(),
      needle = query.trim().toLocaleLowerCase();
    const records = this.service.chats.conversations.filter(
      (r) =>
        r.accountId === owner &&
        !r.archivedAt &&
        (!run || r.teamRoom !== 'private') &&
        (!run || r.sessionKey !== this.service.chatSessionKey(run)) &&
        this.runs(r).length
    );
    const summaries = records
      .filter(
        (r) =>
          !needle ||
          [r.title, r.projectName, JSON.stringify(this.summary(r))]
            .join(' ')
            .toLocaleLowerCase()
            .includes(needle)
      )
      .map((r) => this.summary(r))
      .sort((a, b) => String(b.lastKnownAt).localeCompare(String(a.lastKnownAt)));
    return {
      items: summaries.slice(0, limit),
      total: summaries.length,
      truncated: summaries.length > limit,
      fullTextIncluded: false,
      authority: '历史工作摘要；不含旧聊天原文，也不代表本轮授权。'
    };
  }
  async openWork(run, args, prose) {
    const s = this.service;
    s.assertRunAccount(run);
    if (
      Object.keys(args).some((k) => k !== 'projectId') ||
      typeof args.projectId !== 'string' ||
      !args.projectId ||
      args.projectId.length > 200
    )
      fail('INVALID_WORK_SCOPE', '请指定要打开的已有作品。');
    if (
      run.scope !== 'workspace' ||
      run.projectId ||
      !run.conversationId ||
      !s.chats.runs.includes(run)
    )
      fail('SESSION_SCOPE', '只能在尚未绑定作品的新想法会话中打开旧作品。');
    const current = this.find(run.conversationId, run.accountId),
      ownRuns = this.runs(current);
    if (ownRuns.some((r) => r.writingRunId || r.createdProjectId))
      fail('SESSION_SCOPE', '本会话已有创作任务，请新建会话再切换作品。');
    if (
      !/(?:继续|接着|接续|查看|打开|回到|看看|读一下)/.test(prose) ||
      /(?:不要|不用|不许|暂不|先不|别|不想|不需要|无需|不必|不打算|暂时不|还不).{0,12}(?:继续|接着|接续|查看|打开|回到|看看|读)/.test(
        prose
      ) ||
      /(?:怎么|如何|能否|能不能|是否|可以).{0,8}(?:操作哪些|查询哪些|查看哪些|打开哪些)|(?:能做什么|有哪些|有什么)/.test(
        prose
      )
    )
      fail(
        'WORK_OPEN_INTENT',
        '只有当前明确要求打开或继续旧作品时才绑定，讨论或引用不会切换作品。'
      );
    this.indexLegacy();
    const candidates = this.service.chats.conversations
      .filter(
        (r) => r.accountId === run.accountId && r.id !== run.conversationId && this.projectId(r)
      )
      .map((r) => ({
        record: r,
        projectId: this.projectId(r),
        lastKnownAt: this.public(r).updatedAt
      }))
      .sort((a, b) => String(b.lastKnownAt).localeCompare(String(a.lastKnownAt)));
    const candidate = candidates.find((x) => x.projectId === args.projectId);
    if (!candidate) fail('PROJECT_SCOPE', '当前账号的历史会话没有关联这部作品。');
    const project = await s.execute('project.get', { id: args.projectId });
    s.assertRunAccount(run);
    if (!project || project.id !== args.projectId) fail('PROJECT_SCOPE', '旧作品读取结果不匹配。');
    const name = String(project.name || '');
    if (
      name &&
      prose.includes(name) &&
      prose
        .split(/(?:不要|不用|不许|别|不想|不需要|不是|不选)/)
        .slice(1)
        .some((part) => part.split(/[，,。;；]/)[0].includes(name))
    )
      fail('WORK_OPEN_INTENT', '当前明确排除了这部作品，未绑定。');
    const explicitName = name && prose.includes(name),
      previous = /(?:上一次|上次|上一段|上一个|之前那|刚才那|最近那)/.test(prose);
    const namedProjects = new Set(
      candidates
        .filter((x) => x.record.projectName && prose.includes(x.record.projectName))
        .map((x) => x.projectId)
    );
    const latest = candidates[0],
      sameTime = candidates.filter((x) => x.lastKnownAt === latest?.lastKnownAt);
    const latestUnique = new Set(sameTime.map((x) => x.projectId)).size === 1;
    if (
      namedProjects.size > 1 ||
      (!explicitName && !(previous && latestUnique && latest?.projectId === args.projectId))
    )
      fail('WORK_OPEN_AMBIGUOUS', '请说清要继续哪部作品；没有把含糊指代绑定到任意旧作品。');
    if (s.workspaceState(run).projectId)
      fail('SESSION_SCOPE', '此会话已绑定作品，请重新读取当前状态。');
    const before = copy(current),
      priorProject = run.projectId,
      eventCount = run.events.length;
    run.projectId = project.id;
    s.setWorkspaceState({ ...s.workspaceState(run), projectId: project.id }, run);
    this.bindCreatedProject(run, project);
    try {
      s.event(run, {
        type: 'project_opened',
        projectId: project.id,
        message: '已在当前新会话打开指定旧作品，旧聊天没有带入。'
      });
    } catch (e) {
      run.projectId = priorProject;
      run.events.splice(eventCount);
      for (const key of Object.keys(current)) delete current[key];
      Object.assign(current, before);
      throw e;
    }
    return {
      projectId: project.id,
      name: s.redact(name),
      sessionId: run.conversationId,
      opened: true,
      historyImported: false,
      authorApproved: false,
      notice: '仅绑定当前会话；继续写作、修改、确认与采用仍按当前要求和原工作流处理。'
    };
  }
}
module.exports = { AssistantSessions, SESSION_COMMANDS };
