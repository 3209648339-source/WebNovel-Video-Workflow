const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { AssistantKnowledge, KNOWLEDGE_COMMANDS } = require('./assistant-knowledge.cjs');
const { MembershipService, MEMBERSHIP_COMMANDS, PRIVATE_WRITING_COMMANDS } = require('./membership.cjs');
const {
  requiresCreationPermission,
  creditWorkflow,
  membershipPolicy,
  installMembershipGuards,
  isLocalPersistenceSaveRequest
} = require('./membership-policy.cjs');
const { UpdateService, UPDATE_COMMANDS } = require('./update-client.cjs');
const { CompanionMemory, HUB_COMMANDS: COMPANION_HUB_COMMANDS } = require('./companion-memory.cjs');
const { CompanionVoiceService, VOICE_COMMANDS } = require('./companion-voice.cjs');
const { StudioStore } = require('./store.cjs');
const { publicView, saveView } = require('./view-state.cjs');
const { getReleaseInfo } = require('./releases.cjs');
const { unavailableHomeAnnouncements } = require('./home-announcements.cjs');
const { AssistantService, COMMANDS: ASSISTANT_COMMANDS } = require('./assistant.cjs');
const { isManagedAssistantId, publicManagedRun } = require('./managed-assistant-client.cjs');
const { AssistantPermissions } = require('./assistant-permissions.cjs');
const { ComputerOperations } = require('./computer-operations.cjs');
const fanqieRanking = require('./fanqie-ranking.cjs');
function combineRankHistory(remote,local){
  if(!local?.points || !remote?.points || remote.bookId!==local.bookId || remote.end!==local.end ||
    remote.days!==local.days || remote.boardKind && local.boardKind && remote.boardKind!==local.boardKind)return remote || local;
  const localDays=new Map([local.previous,...local.points].filter(Boolean).map(p=>[p.day,p]));
  const combine=p=>{
    const other=localDays.get(p.day);
    if(!other)return p;
    const result={...p};
    if(other.state!=='missing' && (p.state==='missing' || (!p.observedAt && other.observedAt) ||
      (other.observedAt && p.observedAt && other.observedAt>p.observedAt))){
      for(const k of ['state','rank','sourceUrl','observedAt','rankSourceName'])result[k]=other[k];
    }
    const metric=remote.boardKind==='monthly-votes'?'monthlyVotes':'points';
    const localStamp=other.metricObservedAt || other.observedAt || '', remoteStamp=p.metricObservedAt || p.observedAt || '';
    if(other[metric]!=null && (p[metric]==null || localStamp>remoteStamp ||
      localStamp===remoteStamp && other.metricRounded===false && p.metricRounded===true)){
      for(const k of [metric,'metricRounded','metricSourceName','metricObservedAt','metricSourceUrl'])result[k]=other[k];
      result.metricObservedAt=localStamp || null;
      result.metricSourceUrl=other.metricSourceUrl || other.sourceUrl;
    }
    return result;
  };
  const points=remote.points.map(combine);
  return {...remote,points,previous:remote.previous?combine(remote.previous):local.previous,
    ranked:points.filter(p=>p.state==='ranked').length,observed:points.filter(p=>p.state!=='missing').length};
}
const { GenerationService } = require('./generation.cjs');
const { ModelCliSetup, MODEL_CLI_SETUP_COMMANDS } = require('./model-cli-setup.cjs');
const { CodexAccounts, CODEX_ACCOUNT_COMMANDS } = require('./codex-accounts.cjs');
const CODEX_DESKTOP_COMMANDS = [...CODEX_ACCOUNT_COMMANDS, 'cli.text.probe', 'cli.text.sample'];
const MEDIA_CLI_BACKGROUND_COMMANDS = new Set([
  ...MODEL_CLI_SETUP_COMMANDS,
  'cli.channels.probe',
  'cli.channels.auth',
  'cli.channels.credits'
]);
function desktopAgentSurface(command) {
  return (
    command === 'screenplay.document.read' ||
    command.startsWith('research.browser.') ||
    command.startsWith('cli.channels.')
  );
}
const MODEL_TRIAL_DESKTOP_COMMANDS = [
  ...MODEL_CLI_SETUP_COMMANDS,
  ...CODEX_DESKTOP_COMMANDS,
  'generation.trial.quote',
  'generation.trial.start'
];
const { CanvasService, CANVAS_COMMANDS } = require('./canvas-service.cjs');
const { isManualScreenplayImage } = require('./screenplay-image-conflicts.cjs');
const {
  ScreenplayService,
  SCREENPLAY_COMMANDS,
  SCREENPLAY_READ_ONLY
} = require('./screenplay-service.cjs');
const { SkillsService } = require('./skills.cjs');
const { WritingService, WRITING_COMMANDS } = require('./writing.cjs');
const { WritingDraftService, DRAFT_COMMANDS } = require('./writing-drafts.cjs');
const { NovelCatchService, NOVELCATCH_COMMANDS } = require('./novelcatch.cjs');
const { NovelTopicService, TOPIC_COMMANDS } = require('./novel-topic.cjs');
const { StudioOperator, OPERATOR_COMMANDS } = require('./studio-operator.cjs');
const { LongformService, LONGFORM_COMMANDS } = require('./longform.cjs');
const { LibraryService, COMMANDS: LIBRARY_COMMANDS } = require('./library.cjs');
const { ResearchService, RESEARCH_COMMANDS } = require('./research.cjs');
const { ResearchHub, HUB_COMMANDS, assertResearchSourceAvailable } = require('./research-hub.cjs');
async function qidianMarketSnapshot(db, snapshot, cachedOnly) {
  if (!db || ['weekly-recom','daily-month-votes','monthly-votes'].includes(snapshot?.boardKind) || !snapshot?.asOf || snapshot.marketSignalVersion >= 1 ||
      !(snapshot.indexedQidian || snapshot.schema === 'reignix.qidian.book.v1')) return snapshot;
  return require('./qidian-index.cjs').getIndex(db).withMarketSignals(snapshot, {cachedOnly}).catch(() => snapshot);
}

const { ResearchTitleTranslator } = require('./research-title-translator.cjs');
const {
  MediaResearchWorkspace,
  MEDIA_RESEARCH_COMMANDS,
  MEDIA_RESEARCH_READ_ONLY
} = require('./research-media-workspace.cjs');
const { ResearchDigestService, DIGEST_COMMANDS } = require('./research-digest.cjs');
const { WritingResearchService } = require('./writing-research.cjs');
const { isWechatArticle, validateArticleReadback } = require('./research-article.cjs');
const { ProjectTrash } = require('./project-trash.cjs');
const { RequestLedger, READ_ONLY: LEDGER_READ_ONLY } = require('./request-ledger.cjs');
const { CacheMaintenance, COMMANDS: CACHE_COMMANDS } = require('./cache-maintenance.cjs');
const { VideoToolkit, VIDEO_TOOLKIT_COMMANDS } = require('./video-toolkit.cjs');
const { JianyingDraftService, COMMANDS: JIANYING_COMMANDS } = require('./jianying-drafts.cjs');
const { detectJianyingEnvironment, publicEnvironment } = require('./jianying-environment.cjs');
const { AgentAccess, AGENT_ACCESS_COMMANDS } = require('./agent-access.cjs');
const { RuntimeSelfcheck, RUNTIME_SELFCHECK_COMMANDS } = require('./runtime-selfcheck.cjs');
const { VideoEditDrafts, COMMANDS: VIDEO_DRAFT_COMMANDS } = require('./video-edit-drafts.cjs');
const {
  ChainService,
  COMMANDS: CHAIN_COMMANDS,
  PAID: CHAIN_PAID,
  DESKTOP_ONLY: CHAIN_DESKTOP_ONLY
} = require('./chain-service.cjs');
const { installChainSchema, recoverChainRuns } = require('./chain-schema.cjs');
const COMMANDS = [
  'app.state',
  'screenplay.document.read',
  'view.save',
  'project.create',
  'project.context',
  'project.get',
  'project.save',
  'project.timeline.save',
  'project.import',
  'document.save',
  'shot.save',
  'shot.remove',
  'shots.merge',
  'canvas.save',
  'character.save',
  'review.save',
  'stage.complete',
  'project.history',
  'project.restore',
  'settings.save',
  'request.create',
  'request.get',
  'request.claim',
  'request.list',
  'request.cancel',
  'request.complete',
  'request.adopt',
  'asset.import',
  'project.export',
  'agent.catalog'
];
// Historical receipts can predate current public projections. These read-only
// operations always re-read through the current boundary after key/hash checks;
// state-changing operations must continue replaying their original receipts.
const CURRENT_READ_PROJECTION = new Set([
  'skills.list',
  'skills.get',
  'skills.read',
  'writing.get',
  'writing.list',
  'writing.artifact',
  'longform.get',
  'longform.list',
  'longform.artifact',
  'assistant.chat.get',
  'assistant.tasks.artifact',
  'assistant.market.evidence',
  'canvas.run.get',
  'canvas.run.list',
  'chain.catalog',
  'chain.state',
  'chain.run.get',
  'chain.run.list',
  'chain.budget.list',
  'narration.get',
  'video.editDraft.get'
]);
function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  throw e;
}
COMMANDS.push(
  'project.workflow',
  'project.setup',
  'project.source.bind',
  'project.source.import',
  'assistant.providers.catalog',
  'assistant.providers.models',
  'assistant.providers.list',
  'assistant.providers.save',
  'assistant.providers.remove',
  'assistant.providers.test',
  'assistant.chat.start',
  'assistant.chat.get',
  'assistant.chat.cancel',
  'assistant.chat.queue.resume',
  'assistant.chat.compact'
);
COMMANDS.push(
  'project.delete',
  'project.recover',
  'project.trash.list',
  'generation.providers.catalog',
  'generation.providers.list',
  'generation.providers.enableLegacyVideo',
  'generation.providers.save',
  'generation.providers.remove',
  'generation.providers.models',
  'generation.video.models',
  'generation.providers.test',
  'cli.channels.catalog',
  'cli.channels.probe',
  'cli.channels.auth',
  'cli.channels.credits',
  'generation.start',
  'generation.video.execute',
  'generation.video.confirmCanvas',
  'generation.get',
  'generation.list',
  'generation.cancel',
  'generation.completeExternal'
);
COMMANDS.push('research.browser.list', 'research.browser.open', 'research.browser.read');
COMMANDS.push(...CANVAS_COMMANDS, 'character.voice.bind', 'character.voice.import');
COMMANDS.push(...SCREENPLAY_COMMANDS, ...MEDIA_RESEARCH_COMMANDS);
COMMANDS.push('skills.list', 'skills.get', 'skills.read');
COMMANDS.push(...AGENT_ACCESS_COMMANDS, ...RUNTIME_SELFCHECK_COMMANDS);
COMMANDS.push(...WRITING_COMMANDS, ...LONGFORM_COMMANDS, ...RESEARCH_COMMANDS);
COMMANDS.push(...DRAFT_COMMANDS, ...NOVELCATCH_COMMANDS, ...LIBRARY_COMMANDS);
COMMANDS.push(...TOPIC_COMMANDS);
COMMANDS.push(...OPERATOR_COMMANDS);
COMMANDS.push(...HUB_COMMANDS, ...DIGEST_COMMANDS, 'assistant.roles.save');
COMMANDS.push('project.purge', 'project.trash.cleanup');
COMMANDS.push(
  ...COMPANION_HUB_COMMANDS,
  ...VOICE_COMMANDS,
  ...CACHE_COMMANDS,
  ...KNOWLEDGE_COMMANDS,
  ...MEMBERSHIP_COMMANDS,
  ...UPDATE_COMMANDS
);
for (const command of ASSISTANT_COMMANDS) if (!COMMANDS.includes(command)) COMMANDS.push(command);
COMMANDS.push('generation.accounts.save', 'generation.accounts.remove');
COMMANDS.push(...MODEL_TRIAL_DESKTOP_COMMANDS);
COMMANDS.push(...JIANYING_COMMANDS);
COMMANDS.push(...VIDEO_DRAFT_COMMANDS);
// Agent 原生漫剧链路（spec/13 §3.2）：22 条命令，门禁在 execute/perform 内按入口分级。
COMMANDS.push(...CHAIN_COMMANDS);
class StudioHost {
  constructor(dataDir, options = {}) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.store = new StudioStore(this.dataDir, {
      ffprobePath: options.ffprobePath,
      probeMedia: options.probeImportedMedia ?? Boolean(options.ffprobePath)
    });
    // 链路表随启动幂等创建；上次进程中断的 run/item 降级为 interrupted/unknown，不自动续跑。
    installChainSchema(this.store.db);
    this.chainRecovery = recoverChainRuns(this.store.db);
    this.videoToolkit = new VideoToolkit({
      store: this.store,
      dataDir: this.dataDir,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
      getAccountId: () => {
        if (!options.enforceMembership) return 'local';
        // Resolve lazily after membership initialization, and retain the calling
        // operation's session boundary even when the same account logs in again.
        this.membership.assertCurrentAuthorization();
        return this.membership.state.token ? this.membership.state.user?.id || null : null;
      },
      textComplete: async (request) => {
        if (this.options.enforceMembership) await this.membership.assertCreationAllowed();
        return this.assistant.runVideoDecision({
          ...request,
          assertCurrent: () => this.membership.assertCurrentAuthorization()
        });
      },
      textProviders: () => ({
        items: this.assistant.selectableProviders().map((provider) => ({
          id: provider.id,
          name: provider.name,
          model: provider.model,
          vendorId: provider.vendorId
        })),
        defaultProviderId: require('./assistant-team.cjs').modelSettings(this.assistant).models.editing ||
          this.assistant.roles().editing || this.assistant.providers.defaultProviderId || ''
      })
    });
    this.options = options;
    this.chain = Promise.resolve();
    this.executionScope = new AsyncLocalStorage();
    this.voiceTasks = new Set();
    this.mediaCliTasks = new Set();
    this.jobs = this.read('jobs.json', []);
    this.requestLedger = new RequestLedger(this.store.db, this.dataDir);
    this.ledger = this.requestLedger.view();
    this.membership =
      options.membershipService ||
      new MembershipService({
        dataDir: this.dataDir,
        encryptSecret: options.encryptSecret,
        decryptSecret: options.decryptSecret,
        ...options.membershipOptions
      });
    const getAccountId =
      options.workspace?.accountId ||
      (() => (this.membership.state.token ? this.membership.state.user?.id || null : null));
    this.modelActor = () => ({ id: getAccountId(), epoch: this.membership.sessionEpoch });
    const providerAccess = options.enforceMembership
      ? { current: this.modelActor, origin: () => this.executionScope.getStore()?.modelActor }
      : undefined;
    this.codexAccounts = new CodexAccounts({
      dataDir: options.settingsDataDir || this.dataDir,
      version: getReleaseInfo().version,
      getActor: this.modelActor,
      getOrigin: () => this.executionScope.getStore()?.modelActor,
      openExternal: options.modelCliOpenExternal,
      ...options.codexAccountOptions
    });
    this.videoWorkspaceAccountId = getAccountId;
    const legacyAccountId = getAccountId();
    this.videoEditDrafts = new VideoEditDrafts({ store: this.store, getAccountId });
    this.jianyingDraft = new JianyingDraftService({
      store: this.store,
      dataDir: this.dataDir,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
      ...options.jianyingOptions,
      getAccountId: options.enforceMembership ? getAccountId : () => 'local'
    });
    this.agentAccess = new AgentAccess({
      db: this.store.db,
      getAccountId,
      getGenerationTask: (args) => this.generation.task(args.id, args.projectId),
      projectExists: (id) =>
        Boolean(this.store.db.prepare('SELECT id FROM projects WHERE id=?').get(id))
    });
    this.runtimeSelfcheck = new RuntimeSelfcheck({
      dataDir: this.dataDir,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
      platformBrowser: options.platformBrowser,
      desktopHealth: options.desktopHealth,
      store: this.store,
      openExternal: options.computerOptions?.openExternal
    });
    const accountOptions = options.enforceMembership ? { getAccountId, legacyAccountId } : {};
    this.writingDrafts = new WritingDraftService({
      dataDir: options.settingsDataDir || this.dataDir,
      getAccountId
    });
    this.novelcatch = new NovelCatchService({
      dataDir: options.workspace?.accountId()
        ? options.settingsDataDir || this.dataDir
        : this.dataDir,
      getAccountId,
      encryptSecret: options.encryptSecret,
      decryptSecret: options.decryptSecret,
      managed: {
        status: () => this.membership.novelcatchStatus(),
        request: (input, signal) => this.membership.novelcatchRequest(input, signal)
      },
      ...options.novelcatchOptions
    });
    this.companionVoice = new CompanionVoiceService({
      dataDir: options.settingsDataDir || this.dataDir,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
      encryptSecret: options.encryptSecret,
      decryptSecret: options.decryptSecret,
      getAccountId,
      managedVoiceSession: () => this.membership.createManagedVoiceRequest(),
      resolveAssistantMessage: async (ref) => {
        const owner = getAccountId(),
          workspace = ref.scope === 'workspace';
        if (!owner) fail('LOGIN_REQUIRED', '请登录后使用对话语音。');
        const binding = ref.sessionId
          ? {
              sessionId: ref.sessionId,
              ...(ref.scope !== undefined ? { scope: ref.scope } : {}),
              ...(ref.projectId !== undefined ? { projectId: ref.projectId } : {})
            }
          : workspace
            ? { scope: 'workspace' }
            : { projectId: ref.projectId };
        const chat = await this.assistant.dispatch('assistant.chat.get', binding);
        if (getAccountId() !== owner) fail('SESSION_CHANGED', '登录账号已变化，旧对话未播放。');
        const message = chat.messages.find(
          (item) => item.id === ref.messageId && item.accountId === 'user:' + owner
        );
        const resolved = this.assistant.conversations.resolve(binding);
        // The chat progress list is deliberately capped. An older message may
        // still be read aloud, but its full run must belong to this exact session.
        const run =
          message &&
          this.assistant.chats.runs.find(
            (item) =>
              item.id === message.runId &&
              item.accountId === 'user:' + owner &&
              this.assistant.chatSessionKey(item) === resolved.sessionKey
          );
        const sessionId = chat.session?.id || chat.sessionId;
        if (!message || !run || (ref.sessionId && sessionId !== ref.sessionId))
          fail('VOICE_DIALOGUE_REQUIRED', '只能播放当前账号已完成的助手对话。');
        return {
          message: { ...message },
          run: {
            id: run.id,
            accountId: run.accountId,
            status: run.status,
            scope: run.scope === 'workspace' ? 'workspace' : 'project',
            projectId: run.projectId || null,
            ...(ref.sessionId ? { sessionId } : {})
          }
        };
      },
      beforeAction: async () => {
        if (options.enforceMembership) await this.membership.assertCreationAllowed();
      },
      ...options.companionVoiceOptions
    });
    const creditModels = options.enforceMembership
      ? require('./credit-model-client.cjs').workspaceModels(this.membership) : null;
    this.generation = new GenerationService({
      creditModels,
      dataDir: this.dataDir,
      providerDataDir: options.settingsDataDir,
      store: this.store,
      providerAccess,
      legacyProviderOwner: () => this.assistant?.legacyProviderOwner || '',
      getCliActor: () => this.executionScope.getStore()?.modelActor,
      getCurrentCliActor: this.modelActor,
      encryptSecret: options.encryptSecret,
      decryptSecret: options.decryptSecret,
      fetchImpl: options.fetchImpl,
      ffprobePath: options.ffprobePath,
      ...options.generationOptions
    });
    this.modelCliSetup = new ModelCliSetup({
      openExternal: options.modelCliOpenExternal,
      providerGuide: options.publicOperations?.providerGuide,
      accountScoped: true,
      getOwner: () => this.generation.cliOwner(),
      getEnvironment: (channel, owner) =>
        this.generation.cliEnvironment({ cliChannelId: channel.id }, '', owner)
    });
    this.assistant = new AssistantService({
      creditModels,
      dataDir: this.dataDir,
      providerDataDir: options.settingsDataDir,
      ...accountOptions,
      providerAccess,
      codexAccounts: this.codexAccounts,
      ...(options.enforceMembership
        ? { managedAssistantSession: () => this.membership.createManagedAssistantRequest() }
        : {}),
      execute: (command, args, key, context) =>
        this.execute(command, args, key, true, false, context),
      getContext: (projectId) => this.store.dispatch('project.context', { projectId }),
      hasWritingWorkflow: (projectId) =>
        !!this.writing &&
        !!this.store.db
          .prepare('SELECT 1 FROM writing_runs WHERE project_id=? LIMIT 1')
          .get(projectId),
      encryptSecret: options.encryptSecret,
      decryptSecret: options.decryptSecret,
      fetchImpl: options.fetchImpl
    });
    this.computer = new ComputerOperations({
      dataDir: options.settingsDataDir || this.dataDir,
      getAccountId: () => this.assistant.currentAccountId(),
      ...options.computerOptions
    });
    this.assistant.permissions = new AssistantPermissions({
      dataDir: this.dataDir,
      getAccountId: () => this.assistant.currentAccountId(),
      redact: (value) => this.assistant.redact(value),
      getCapabilities: () => this.computer.capabilities()
    });
    this.assistant.computerOperations = {
      dispatch: (command, args, context) =>
        options.enforceMembership
          ? this.membership.withCreationPermission(
              () => this.computer.dispatch(command, args, context),
              { verifyAfter: true }
            )
          : this.computer.dispatch(command, args, context)
    };
    this.attachmentReader = new (require('./assistant-attachments.cjs').AssistantAttachments)({
      store: this.store,
      assistant: this.assistant,
      dataDir: this.dataDir,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
      transcribe: (args) => {
        this.transcription ??= new (require('./media-transcription.cjs').MediaTranscriptionService)(
          {
            dataDir: this.dataDir,
            ffmpegPath: options.ffmpegPath,
            ffprobePath: options.ffprobePath
          }
        );
        return this.transcription.transcribe(args);
      }
    });
    this.assistant.readAttachments = (args) => this.attachmentReader.read(args);
    this.teamMaterials = new (require('./team-materials.cjs').TeamMaterials)(this);
    this.assistant.resolveTeamFiles = (scope, ids) => this.teamMaterials.describe(scope, ids);
    this.assistant.readTeamMaterials = (args) => this.teamMaterials.read(args);
    this.skills = new SkillsService({ dataDir: this.dataDir });
    this.store.pinCanvasSkill = (config) => this.skills.pinBundled(config);
    this.skillsReady = (async () => {
      for (const [folder, name, legacyName] of [
        ['fiction-craft', '内置小说创作'],
        ['longform-craft', '内置长篇创作'],
        ['article-craft', '内置文章创作'],
        ['id-fiction-craft', '内置印尼中短篇创作', '内置印尼小说创作'],
        ['id-longform-craft', '内置印尼长篇创作']
      ]) {
        this.skills.mountBundled({
          sourcePath: path.join(
            require('./writing-public-materials.cjs').PUBLIC_WRITING_SKILLS_ROOT,
            folder
          ),
          name,
          legacyName
        });
      }
    })();
    this.skillsReady.catch(() => {});
    this.knowledge = new AssistantKnowledge({
      dataDir: this.dataDir,
      ...accountOptions,
      withWritePermission: (operation) =>
        options.enforceMembership ? this.membership.withCreationPermission(operation) : operation(),
      store: this.store,
      skills: this.skills,
      tools: [...this.assistant.toolCommands]
    });
    this.assistant.observePreference = (args) => this.knowledge.observe(args);
    this.assistant.getKnowledge = async (projectId, contextOptions = {}) => {
      await this.skillsReady;
      return {
        memory: this.knowledge.context(projectId, contextOptions),
        persona: (await this.knowledge.dispatch('assistant.persona.get')).persona,
        skills: this.skills.list()
      };
    };
    this.companionMemory = new CompanionMemory({
      knowledge: this.knowledge,
      getChats: () => this.assistant.chats,
      getTasks: () => ({
        items: this.store.db
          .prepare('SELECT json FROM writing_runs ORDER BY rowid DESC LIMIT 500')
          .all()
          .map((row) => {
            const r = JSON.parse(row.json);
            return {
              id: r.id,
              projectId: r.projectId,
              status: r.status,
              updatedAt: r.updatedAt,
              kind: 'writing'
            };
          }),
        truncated: true
      })
    });
    this.canvas = new CanvasService({
      store: this.store,
      assistant: this.assistant,
      skills: this.skills,
      dataDir: this.dataDir
    });
    this.screenplay = new ScreenplayService({
      store: this.store,
      assistant: this.assistant,
      generation: this.generation,
      ffmpegPath: options.ffmpegPath,
      ffprobePath: options.ffprobePath,
      assemblyOptions: options.assemblyOptions
    });
    this.chainService = new ChainService({
      store: this.store,
      screenplay: this.screenplay,
      generation: this.generation,
      assistant: this.assistant,
      canvas: this.canvas,
      video: this.videoToolkit,
      dataDir: this.dataDir
    });

    this.updates = new UpdateService({
      dataDir: options.settingsDataDir || this.dataDir,
      ...options.updateOptions
    });
    this.research = new ResearchService({
      store: this.store,
      browserReader: options.platformBrowser?.read,
      browserFetcher: options.platformBrowser?.fetcher,
      ...options.researchOptions
    });
    this.researchTitleTranslator = new ResearchTitleTranslator({
      addonDir: options.researchTranslatorDir
    });
    this.researchHub = new ResearchHub({
      dataDir: this.dataDir,
      qidianEmulatorDir:path.join(options.settingsDataDir || this.dataDir,'research-hub'),
      readQidianWeb:options.readQidianWeb,
      store: this.store,
      ...(options.enforceMembership ? { getAccountId } : {}),
      searcher: (args) => this.membership.search(args),
      ranker: (args) => this.membership.ranking(args),
      sourceDetail: (args) => this.membership.publicSourceDetail(args),
      titleTranslator: this.researchTitleTranslator,
      browserFetcher: options.platformBrowser?.fetcher,
      publicQimaoRanking: options.platformBrowser?.publicQimaoRanking,
      ...options.researchHubOptions
    });
    const { createNovelCatchMarketReader } = require('./assistant-market-novelcatch.cjs');
    this.assistant.collectMarketIntelligence =
      require('./assistant-market-intelligence.cjs').createMarketIntelligenceCollector({
        hub: this.researchHub,
        readNovelCatch: createNovelCatchMarketReader(this.novelcatch, {
          readPublic: (url, signal) =>
            options.platformBrowser?.publicNovelCatchShortPage
              ? options.platformBrowser.publicNovelCatchShortPage(signal)
              : this.researchHub.publicFetcher(url)
        })
      });
    this.mediaResearch = new MediaResearchWorkspace({
      hub: this.researchHub,
      store: this.store,
      reader: this.research,
      assistant: this.assistant,
      generation: this.generation,
      authorize: options.enforceMembership
        ? () => this.membership.assertCreationAllowed()
        : undefined,
      ...options.mediaResearchOptions
    });
    this.researchMedia = new (require('./research-media.cjs').ResearchMediaReader)({
      dataDir: this.dataDir,
      detailProvider: (args, opts) => this.membership.videoDetail(args, opts),
      ...options.researchMediaOptions
    });
    this.assistant.readVideoReference = async (args) => {
      const { sessionEpoch } = this.membership;
      const { token } = this.membership.state;
      const assertCurrentSession = () => {
        if (args.signal?.aborted) fail('CANCELLED', '视频读取已停止。');
        if (
          this.options.enforceMembership &&
          (this.membership.sessionEpoch !== sessionEpoch || this.membership.state.token !== token)
        )
          fail('SESSION_CHANGED', '登录账号已变化，已忽略旧会话的视频。');
      };
      if (this.options.enforceMembership) await this.membership.assertCreationAllowed();
      assertCurrentSession();
      this.store.dispatch('project.get', { id: args.projectId });
      args.onProgress?.('正在获取明确指定的视频原文件…');
      const download = await this.researchMedia.read({ url: args.url, signal: args.signal });
      try {
        assertCurrentSession();
        if (this.options.enforceMembership) await this.membership.assertCreationAllowed();
        assertCurrentSession();
        let p = this.store.dispatch('project.get', { id: args.projectId }),
          asset = p.assets.find((a) => a.type === 'video' && a.sha256 === download.sha256);
        if (!asset) {
          p = await this.store.importAssetAsync(args.projectId, download.filePath, p.revision, {
            expectedSha256: download.sha256,
            signal: args.signal,
            beforeCommit: assertCurrentSession
          });
          asset = p.assets.find((a) => a.sha256 === download.sha256);
        }
        assertCurrentSession();
        if (!asset) fail('RESEARCH_MEDIA_IMPORT', '视频素材未能登记，未进行内容读取。');
        const reading = await this.attachmentReader.read({ ...args, assetIds: [asset.id] });
        assertCurrentSession();
        return {
          projectId: args.projectId,
          sourceUrl: download.sourceUrl,
          title: download.title,
          assetId: asset.id,
          sha256: download.sha256,
          ...reading,
          fullTextVerified: false
        };
      } catch (error) {
        assertCurrentSession();
        throw error;
      } finally {
        await download.cleanup();
      }
    };
    this.researchDigest = new ResearchDigestService({
      dataDir: this.dataDir,
      hub: this.researchHub,
      assistant: this.assistant
    });
    this.novelTopic = new NovelTopicService({
      dataDir: this.dataDir,
      assistant: this.assistant,
      getAccountId: options.enforceMembership ? getAccountId : () => 'local',
      authorize: options.enforceMembership
        ? () => this.membership.assertCreationAllowed()
        : undefined,
      collectEvidence: (args) => this.novelcatch.collectEvidence(args)
    });
    this.operator = new StudioOperator({
      dataDir: this.dataDir,
      hub: this.researchHub,
      topics: this.novelTopic,
      assistant: this.assistant,
      novelcatch: this.novelcatch,
      getAccountId: options.enforceMembership ? getAccountId : () => 'local',
      authorize: options.enforceMembership
        ? () => this.membership.assertCreationAllowed()
        : undefined
    });
    this.novelTopic.resolveScan = (scanId, owner) => this.operator.find(scanId, owner);
    this.assistant.operator = this.operator;
    this.assistant.generateMarketTopics = (args) => this.novelTopic.fromAssistantMarket(args);
    this.writingResearch = new WritingResearchService({
      dataDir: this.dataDir,
      hub: this.researchHub,
      reader: async (args) => {
        if (isWechatArticle(args.url)) {
          this.store.dispatch('project.get', { id: args.projectId });
          const value = await this.membership.articleDetail(
            { url: args.url },
            { signal: args.signal }
          );
          return validateArticleReadback(value, { projectId: args.projectId, url: args.url });
        }
        return this.research.read(args);
      },
      store: this.store,
      ...options.writingResearchOptions
    });
    this.writing = new WritingService({
      store: this.store,
      assistant: this.assistant,
      dataDir: this.dataDir,
      writingResearch: this.writingResearch,
      ...options.writingOptions
    });
    this.assistant.hasActiveWritingProvider = (id) => this.writing.hasActiveProvider(id);
    this.novelTopic.startWriting = (selection) => this.writing.startMarketTopic(selection);
    this.longform = new LongformService({ writing: this.writing });
    this.library = new LibraryService(this.store.db, {
      dataDir: this.dataDir,
      textComplete: (request) =>
        this.assistant.runLibraryAnalysis({
          ...request,
          assertCurrent: () => this.membership.assertCurrentAuthorization()
        })
    });
    if (options.enforceMembership) installMembershipGuards(this);
    this.trash = new ProjectTrash(this);
    this.maintenance = new CacheMaintenance({
      dataDir: this.dataDir,
      getRuntimeState: () => this.cacheRuntimeState(),
      clearBrowserCache: options.clearBrowserCache
    });
    // A free/offline startup must not purge existing content before its first
    // authorization check. The scheduled cleanup enters the protected queue.
    this.trashResult = options.enforceMembership
      ? { deleted: [], errors: [], retentionDays: 3, deferred: true }
      : this.trash.sweep();
    this.trashTimer = setInterval(async () => {
      try {
        await this.execute('project.trash.cleanup');
      } catch {
        // The workspace gate may reject synchronously before a command is queued.
      }
    }, 60000);
    this.trashTimer.unref?.();
  }
  read(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dataDir, name), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      fail('DATA_READ_ERROR', `无法读取 ${name}，已保留原文件，请恢复备份。`);
    }
  }
  write(name, value) {
    const f = path.join(this.dataDir, name);
    fs.writeFileSync(f + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
  }
  supportsCommand(command) {
    return COMMANDS.includes(command) || VIDEO_TOOLKIT_COMMANDS.includes(command);
  }
  assertChainGate(command, args, assistantOrigin, desktopOrigin) {
    if (CHAIN_DESKTOP_ONLY.includes(command)) {
      if (!desktopOrigin || assistantOrigin)
        fail('DESKTOP_REQUIRED', '预算授权只能由桌面用户签发或撤销。');
      return;
    }
    if (CHAIN_PAID.includes(command) && !assistantOrigin && !desktopOrigin) {
      if (typeof args?.authorizationId !== 'string' || !args.authorizationId)
        fail(
          'CHAIN_AUTHORIZATION_REQUIRED',
          '外部 Agent 启动付费链路必须由桌面签发 authorizationId。'
        );
    }
  }
  videoExecutionGrant(args, context, assistantOrigin, actor) {
    const command = 'generation.video.execute';
    const authorization = context.agentAuthorization;
    const fullMode = () => this.assistant.permissions?.account().mode === 'full';
    const assertActor = () => {
      const current = this.modelActor();
      if (current.id !== actor.id || current.epoch !== actor.epoch)
        fail('SESSION_CHANGED', '登录账号已变化，未提交原会话的视频。');
    };
    const validateMaximum = (value) => {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
        fail('INVALID_CANVAS_CREDIT_LIMIT', '即梦积分上限须为大于或等于零的整数。');
      return value;
    };
    if (authorization) {
      const checkToken = () => {
        assertActor();
        const token = this.agentAccess.authorize(
          authorization.secret,
          command,
          args,
          authorization.key,
          false
        );
        if (token.mode !== 'write' || token.videoGeneration !== true)
          fail('VIDEO_DELEGATION_REQUIRED', '当前 Agent 连接须由账号持有人开启视频生成权限。');
        return token;
      };
      const token = checkToken(),
        requested = validateMaximum(args.maxCanvasCredits),
        configured = token.canvasCreditsPerTask ?? 0;
      const creditLimit = Math.min(requested ?? configured, configured);
      return {
        principal: 'agent:' + token.id,
        maxCanvasCredits: creditLimit,
        requiresCreditLimit: requested !== undefined,
        assertCurrent: ({ canvasQuote } = {}) => {
          const current = checkToken();
          if (canvasQuote?.value > (current.canvasCreditsPerTask ?? 0))
            fail('VIDEO_DELEGATION_REQUIRED', '当前 Agent 连接的即梦积分授权已变化。');
        }
      };
    }
    const quoteOnly = context.videoQuoteOnly === true;
    if (!assistantOrigin || (!quoteOnly && context.videoExecutionApproved !== true))
      fail('VIDEO_DELEGATION_REQUIRED', '请由当前会话的已授权助手或已授权的 Agent 连接提交视频。');
    assertActor();
    const automaticallyApproved = !quoteOnly && (context.videoAutomaticApproval ?? fullMode()),
      maximum = validateMaximum(context.maxCanvasCredits);
    const shotCount = Array.isArray(args.shotIds) && args.shotIds.length ? args.shotIds.length : 1;
    return {
      principal: 'assistant:' + (actor.id || 'local'),
      quoteOnly,
      maxCanvasCredits: automaticallyApproved
        ? Math.floor((maximum ?? Infinity) / shotCount)
        : undefined,
      requiresCreditLimit: maximum !== undefined,
      assertCurrent: () => {
        assertActor();
        if (automaticallyApproved && !fullMode())
          fail('VIDEO_DELEGATION_REQUIRED', '助手的访问权限已变化，未提交此次视频。');
      }
    };
  }
  async qidianData(input) {
    if(input.board==='daily' || input.board==='monthly') {
      const tickets=require('./qidian-daily.cjs');
      const monthly=input.board==='monthly';
      const index=this.researchHub.ticketIndex(monthly);
      if(input.view==='tickets'){
        const local=index.ticketCard(input.bookId,input.asOf).catch(()=>null);
        const remote=this.membership.state.token && !(this.oldTicketServerUntil>Date.now()) ? this.membership.qidianIndex(input).catch(()=>null) : null;
        const received=await Promise.all([local,remote]);
        await tickets.waitForRemoteClock(received[1]);
        const cards=received.filter(card=>tickets.validTicketCard(card,input.bookId));
        if(!cards.length)throw Error('暂未取得此书的月票读数。');
        const ref=cards[0];
        const matching=cards.filter(c=>c.title===ref.title && c.author===ref.author);
        for(const card of matching.sort((a,b)=>String(a.observedAt || '').localeCompare(String(b.observedAt || ''))))index.acceptTicketCard(card);
        const saved=index.cards(ref.asOf).find(c=>c.id===ref.id && c.title===ref.title && c.author===ref.author);
        const result=index.ticketResult(ref,saved,ref.asOf);
        const localCard=await local;
        if(localCard?.screenshotReference && localCard.title===ref.title && localCard.author===ref.author)result.screenshotReference=localCard.screenshotReference;
        return result;
      }
      if(this.membership.state.token && !(this.oldTicketServerUntil>Date.now())){
        try {
          const requestedAt=Date.now();
          const data=await this.membership.qidianIndex(input);
          await tickets.waitForRemoteClock(data);
          if(input.bookId ? (monthly?data?.boardKind===tickets.MONTHLY:[tickets.DAILY,tickets.MONTHLY].includes(data?.boardKind)) && data.bookId===input.bookId &&
            (!input.asOf || (data.end || data.asOf)===input.asOf) : tickets.validSnapshot(data,Date.now()) && (!monthly || data.boardKind===tickets.MONTHLY)){
            if(input.bookId){
              const localBook=input.asOf ? (await index.dated(input.asOf))?.books.find(b=>b.id===input.bookId) : null;
              const enrichedHistory=async(history,book)=>{
                if(history?.boardKind!==tickets.MONTHLY || !history.points?.length)return history;
                const local=await index.history(input.bookId,history.end,history.days,input.force,book).catch(()=>null);
                return index.withMobileHistory(combineRankHistory(history,local),book);
              };
              if(monthly && input.view==='history')return enrichedHistory(data,localBook);
              if(monthly && input.view==='dossier'){
                const book=index.withMobileMonths({day:data.asOf,sourceUrl:data.rankUrl,books:[data]}).books[0];
                const history=await enrichedHistory(data.history,book);
                if(localBook?.title===book.title && localBook.author===book.author &&
                    (data.chapters?.filter(ch=>ch.text?.trim()).length!==3 || !data.profile?.complete || !history?.publications?.length)){
                  const local=await index.book(input.bookId,input.days,data.asOf,input.force).catch(()=>null);
                  if(local?.title===book.title && local.author===book.author){
                    if(local.profile?.complete || !book.profile)book.profile=local.profile;
                    if(local.history?.publications?.length && history)history.publications=local.history.publications;
                    const localChapters=(local.chapters || []).filter(ch=>ch.text?.trim());
                    if(localChapters.length===3)book.chapters=localChapters;
                    else {
                      const chapters=new Map((book.chapters || []).map(ch=>[ch.number,ch]));
                      for(const ch of localChapters){
                        const saved=chapters.get(ch.number);
                        if(!saved || !saved.text?.trim() && saved.title===ch.title)chapters.set(ch.number,ch);
                      }
                      book.chapters=[...chapters.values()].sort((a,b)=>a.number-b.number);
                    }
                  }
                }
                return {...book,observedAt:book.voteObservedAt,history};
              }
              if(!localBook || localBook.boardKind===data.boardKind && !(localBook.voteObservedAt>data.voteObservedAt))return data;
            } else {
              index.accept(data);
              const checkedForRequest=!input.force || Date.parse(data.check?.attemptedAt)>=requestedAt-2000;
              if(monthly && checkedForRequest && data.check?.sourceRead===true && !data.stale &&
                  data.asOf===require('./qidian-index.cjs').isoDay(Date.now())){
                if(data.check.officialStatus==='limited')return index.mergeMonthlySnapshot(data);
                if(input.force && index.readWeb && !tickets.officialMonthlySource(data.sourceUrl)){
                  const official=await index.rank(true).catch(()=>null);
                  if(tickets.officialMonthlySource(official?.sourceUrl) && official.check?.sourceRead && !official.stale)return official;
                }else if(input.force && data.sourceUrl!==tickets.MOBILE && !(data.items[0]?.voteMethod==='official-book' &&
                    data.check.officialBookChecks?.read>0))await index.checkMonthlyLeader(data.asOf,data.items[0]);
                return index.mergeMonthlySnapshot(data);
              }
              // Merge a cloud card with any more recent observations on this workstation.
              const local=await index.rank(data.boardKind===tickets.DAILY && data.items.length ? false : input.force).catch(()=>null);
              // The local index has accepted this edition and merged its per-book readings.
              // The monthly list clock can stay identical when a tracked book receives votes.
              if(data.boardKind===tickets.DAILY && local?.boardKind!==tickets.DAILY)return data;
              return local || data;
            }
          } else {
            this.oldTicketServerUntil=Date.now()+300000;
          }
        } catch(e) {
          if(e.httpStatus && e.httpStatus<500 && ![404,422].includes(e.httpStatus))throw e;
        }
      }
      if(!input.bookId)return index.rank(input.force);
      if(input.view==='history')return index.history(input.bookId,input.asOf,input.days,input.force);
      if(['opening','updateWords'].includes(input.view)){
        const row=await index.bookRow(input.bookId,input.asOf);
        const result=input.view==='opening'?await index.opening(input.bookId,input.asOf,input.force):await index.updateWords(input.bookId,input.asOf,input.day);
        return {...result,boardKind:row.boardKind,asOf:input.asOf};
      }
      return index.book(input.bookId,input.days,input.asOf,input.force);
    }
    if (input.board === 'weekly') {
      const weekly = require('./qidian-weekly.cjs');
      const db = this.researchHub.db;
      if (this.membership.state.token && !(this.weeklyLegacyUntil > Date.now())) {
        try {
          const data = await this.membership.qidianIndex(input);
          if (input.bookId ? data?.boardKind === weekly.BOARD && data.bookId === input.bookId &&
                (!input.asOf || (data.end || data.asOf) === input.asOf) : weekly.isWeekly(data,Date.now())) {
            if (!input.bookId) {
              const index=weekly.getIndex(db);index.accept(data);
              const saved=index.stored();
              if(saved && saved.weekStart===data.weekStart && saved.observedAt>data.fetchedAt) return index.rank(false);
            }
            return data;
          }
          this.weeklyLegacyUntil=Date.now()+300000;
        } catch (e) {
          if (e.httpStatus && e.httpStatus<500 && ![404,422].includes(e.httpStatus)) throw e;
        }
      }
      const index=weekly.getIndex(db);
      if (!input.bookId) return index.rank(input.force);
      if (input.view==='history') return index.history(input.bookId,input.asOf,input.days,input.force);
      if (input.view==='opening') return {...await index.opening(input.bookId,input.asOf,input.force),boardKind:weekly.BOARD,asOf:input.asOf};
      if (input.view==='updateWords') return {...await index.updateWords(input.bookId,input.asOf,input.day),boardKind:weekly.BOARD,asOf:input.asOf};
      return index.book(input.bookId,input.days,input.asOf,input.force);
    }
    let serverDays;
    const readers = input.view === 'readership';
    const coverage = input.view === 'coverage';
    if (this.membership.state.token && !(this.qidianServerRetryAfter > Date.now()) &&
        !(readers && this.qidianReaderRetryAfter > Date.now())) {
      try {
        let data = await this.membership.qidianIndex(input);
        const valid = coverage ? data?.schema === 'reignix.qidian.reader-coverage.v1' && data.platform === 'qidian' &&
          data.total === 50 && Array.isArray(data.gaps) && Number.isInteger(data.verified) && data.verified + data.gaps.length === data.total
          : readers ? data?.schema === 'reignix.qidian.readership.v1' && data.asOf === input.asOf &&
          data.items?.length === input.bookIds.length && data.items.every((row,i) => row.id === input.bookIds[i] &&
            ['observed','missing','unavailable'].includes(row.state) &&
            (row.state !== 'observed' || (Number.isSafeInteger(row.readership?.count) && row.readership.count >= 0 &&
              row.readership.provider && row.readership.label && row.readership.sourceUrl && row.readership.observedAt))) : input.bookId
          ? data?.bookId === input.bookId && (input.view === 'opening' ? Array.isArray(data.chapters)
              : input.view === 'history' ? data.days === input.days && data.end === input.asOf && Array.isArray(data.points) && !data.points.some(p=>p.state==='missing')
              : input.view === 'updateWords' ? data.day===input.day && Number.isSafeInteger(data.measured)
              : data.schema === 'reignix.qidian.book.v1' && data.editionVersion===2)
          : data?.indexedQidian === true && data.items?.length === 50;
        if (valid) {
          if (!coverage && !readers && (!input.view || input.view === 'dossier'))
            data = await qidianMarketSnapshot(this.researchHub.db, data, false);
          const { READERSHIP_VERSION, getIndex } = require('./qidian-index.cjs');
          const olderReader = !Number.isInteger(data.readershipVersion) || data.readershipVersion < READERSHIP_VERSION;
          if (olderReader && readers) {
            const gaps = data.items.filter(row => row.state !== 'observed' || row.readership?.stale);
            if (gaps.length) {
              const index = getIndex(this.researchHub.db);
              const extra = await index.readerBatch(input.asOf, gaps.map(row => row.id), input.force).catch(() => null);
              const checked = new Map(extra?.items.map(row => [row.id, row]));
              return { ...data, items: data.items.map(row => {
                const local = checked.get(row.id);
                if (!local) return row;
                if (!row.readership || (local.readership && (!local.readership.stale ||
                    Date.parse(local.readership.observedAt) >= Date.parse(row.readership.observedAt)))) return local;
                return { ...row, sourceChecks: local.sourceChecks };
              }) };
            }
          }
          if (olderReader && coverage && data.gaps.length) {
            const index = getIndex(this.researchHub.db);
            const record = await index.dated(data.asOf).catch(() => null);
            const books = new Map(record?.books.map(book => [book.id, book]));
            const providers = { ...data.providers };
            const gaps = data.gaps.filter(gap => {
              const book = books.get(gap.id);
              const row = book && index.readerEntry(book);
              if (row?.state !== 'observed') return true;
              const provider = row.readership.provider;
              providers[provider] = (providers[provider] || 0) + 1;
              return false;
            });
            return { ...data, providers, verified: data.total - gaps.length, gaps };
          }
          if (input.bookId && (!input.view || input.view === 'dossier') && olderReader && (!data.readership || data.readership.stale)) {
            const observations = await this.qidianData({view:'readership',asOf:data.asOf,bookIds:[input.bookId],force:input.force}).catch(()=>null);
            const observation = observations?.items[0];
            const local = observation?.readership;
            const replace = local && (!data.readership || !local.stale ||
              Date.parse(local.observedAt) >= Date.parse(data.readership.observedAt));
            const history = getIndex(this.researchHub.db).readership.history(data);
            return {...data,readership:replace ? local : data.readership || null,
              readershipState:replace || !data.readership ? observation?.state || 'unavailable' : data.readershipState,
              readershipChecks:observation?.sourceChecks || data.readershipChecks,
              readershipHistory:history.length ? history : data.readershipHistory || []};
          }
          return data;
        }
        if (readers && data?.indexedQidian && data.items?.length === 50)
          this.qidianReaderRetryAfter = Date.now() + 5 * 60000;
        if (input.view==='history' && data?.bookId===input.bookId && data.days===input.days && data.end===input.asOf && Array.isArray(data.points))
          serverDays=new Map(data.points.filter(p=>p && (p.state==='ranked' ? Number.isInteger(p.rank)&&p.rank>=1&&p.rank<=50 : p.state==='outside'&&p.rank==null) &&
            typeof p.observedAt==='string' && typeof p.sourceUrl==='string').map(p=>[p.day,p]));
      } catch (error) {
        if (error.httpStatus === 404 || error.code === 'NOT_FOUND')
          this.qidianServerRetryAfter = Date.now() + 5 * 60000;
        else if (readers && error.httpStatus === 429) this.qidianReaderRetryAfter = Date.now() + 60000;
        else if (error.httpStatus && error.httpStatus < 500) throw error;
      }
    }
    const index = require('./qidian-index.cjs').getIndex(this.researchHub.db);
    if (coverage) return {...await index.readerCoverage(), execution:'desktop_on_demand', queue:null};
    if (readers) return index.readerBatch(input.asOf,input.bookIds,input.force === true);
    if (!input.bookId) return index.rank(input.force === true);
    if (input.view === 'opening') return index.opening(input.bookId,input.asOf,input.force);
    if (input.view === 'updateWords') return index.updateWords(input.bookId,input.asOf,input.day);
    if (input.view === 'history' && input.asOf) {
      const history=await index.history(input.bookId,input.asOf,input.days,input.force);
      if (!serverDays?.size) return history;
      const points=history.points.map(point=>point.state==='missing' && serverDays.has(point.day) ? serverDays.get(point.day) : point);
      return {...history,points,observed:points.filter(p=>p.state!=='missing').length,ranked:points.filter(p=>p.state==='ranked').length};
    }
    const detail = await index.book(input.bookId, input.days, input.asOf,input.force);
    return input.view === 'history' ? detail.history : detail;
  }

  execute(
    command,
    args = {},
    idempotencyKey,
    assistantOrigin = false,
    desktopOrigin = false,
    context = {}
  ) {
    const membershipCommand = MEMBERSHIP_COMMANDS.includes(command);
    const readyWorkspace = () => {
      if (!this.options.workspace || membershipCommand) return;
      this.options.workspace.assertCurrent();
      if (!this.options.workspace.accountId() && requiresCreationPermission(command, args))
        fail('WORKSPACE_LOCKED', '请登录或在线刷新账号后再进行此项操作。');
    };
    readyWorkspace();
    const externalAgent = Boolean(context.externalAgent || context.agentAuthorization);
    const providerPresentation = desktopOrigin && !assistantOrigin && !externalAgent &&
      args?.presentation === true &&
      (command === 'assistant.providers.catalog' || command === 'generation.providers.catalog') &&
      typeof this.options.publicOperations?.providerCatalog === 'function';
    const modelActor =
      (assistantOrigin && this.executionScope.getStore()?.modelActor) || this.modelActor();
    const recoverySession =
      VIDEO_DRAFT_COMMANDS.includes(command) || command === 'view.save'
        ? { epoch: this.membership.sessionEpoch, token: this.membership.state.token }
        : null;
    if (
      VOICE_COMMANDS.includes(command) ||
      MEMBERSHIP_COMMANDS.includes(command) ||
      CODEX_DESKTOP_COMMANDS.includes(command) ||
      MEDIA_CLI_BACKGROUND_COMMANDS.has(command)
    )
      idempotencyKey = undefined;
    if (command === 'video.tools.autoMix' && !idempotencyKey && args?.requestId)
      idempotencyKey = args.requestId;
    const run = async () => {
      readyWorkspace();
      if (
        recoverySession &&
        (recoverySession.epoch !== this.membership.sessionEpoch ||
          recoverySession.token !== this.membership.state.token)
      )
        fail('SESSION_CHANGED', '登录状态已变化，旧窗口的编辑状态未写入当前会话。');
      if (this.closing) fail('HOST_CLOSED', '软件正在关闭，未执行这次操作。请重新打开后继续。');
      if (this.installingUpdate)
        fail('UPDATE_INSTALLING', '软件正在校验并准备安装更新，请等待完成后重新打开。');
      if (!args || typeof args !== 'object' || Array.isArray(args))
        fail('INVALID_ARGUMENT', '参数必须是对象。');
      if (command === 'assistant.plugins.set' && (!desktopOrigin || assistantOrigin || externalAgent))
        fail('DESKTOP_REQUIRED', '请在墨鲤内置 Agent 的插件页修改。');
      if (context.agentAuthorization)
        this.agentAccess.authorize(
          context.agentAuthorization.secret,
          command,
          args,
          context.agentAuthorization.key
        );
      if (command.startsWith('membership.shop.') && (!desktopOrigin || assistantOrigin || externalAgent))
        fail('DESKTOP_REQUIRED','请在墨鲤桌面端管理积分与付款。');
      if (PRIVATE_WRITING_COMMANDS.includes(command)) {
        if (!this.options.enforceMembership || !desktopOrigin || assistantOrigin || externalAgent)
          fail('DESKTOP_REQUIRED', '请在桌面创作页使用私用片段审读。');
        return this.membership.privateWritingReview(command, args);
      }
      if (command === 'skills.import' || command === 'skills.remove')
        fail('SKILLS_MANAGED', '技能由软件更新统一维护。');
      if (command === 'skills.read' && !assistantOrigin)
        fail('INTERNAL_CAPABILITY', '内置创作方法由软件自动使用。');
      if (MODEL_TRIAL_DESKTOP_COMMANDS.includes(command) && (!desktopOrigin || assistantOrigin))
        fail('DESKTOP_REQUIRED', '请在软件设置里操作此模型渠道。');
      if (AGENT_ACCESS_COMMANDS.includes(command) || RUNTIME_SELFCHECK_COMMANDS.includes(command)) {
        if (!desktopOrigin || assistantOrigin)
          fail('DESKTOP_REQUIRED', '请在软件设置中管理连接或运行自检。');
        return AGENT_ACCESS_COMMANDS.includes(command)
          ? this.agentAccess.dispatch(command, args)
          : this.runtimeSelfcheck.dispatch(command, args);
      }
      if (VIDEO_DRAFT_COMMANDS.includes(command) && (!desktopOrigin || assistantOrigin))
        fail('DESKTOP_REQUIRED', '时间线恢复稿仅供当前桌面编辑工作台使用。');
      if (
        command === 'view.save' &&
        args.videoTool !== undefined &&
        (!desktopOrigin || assistantOrigin)
      )
        fail('DESKTOP_REQUIRED', '剪辑工作区选项仅能由当前桌面窗口保存。');
      if (
        VIDEO_TOOLKIT_COMMANDS.includes(command) &&
        (assistantOrigin || !desktopOrigin) &&
        !(assistantOrigin && command === 'video.tools.autoMix')
      )
        fail('DESKTOP_REQUIRED', '视频工具只能在桌面剪辑页使用。');
      if (JIANYING_COMMANDS.includes(command)) {
        if (assistantOrigin || !desktopOrigin)
          fail('DESKTOP_REQUIRED', '剪映成稿只能在桌面剪辑页使用。');
        if (
          ['destinationRoot', 'metadataPath', 'executablePath', 'assertCurrent'].some(
            (key) => key in args
          )
        )
          fail('INVALID_ARGUMENT', '导入位置由本机剪映设置或目录选择窗口确定。');
        if (command === 'video.jianying.install' && !context.jianyingInstallRoot)
          fail('JIANYING_NATIVE_INSTALL_REQUIRED', '请使用剪映成稿页的导入按钮。');
      }
      if (!COMMANDS.includes(command) && !VIDEO_TOOLKIT_COMMANDS.includes(command))
        fail('UNKNOWN_COMMAND', '未开放这个操作，请查看 agent.catalog。');
      if (command.startsWith('membership.admin.') || command.startsWith('research.owner.')) {
        const { token, user } = this.membership.state;
        if (
          !this.options.ownerConsole ||
          !desktopOrigin ||
          assistantOrigin ||
          !token ||
          user?.role !== 'developer' ||
          user.permissions?.admin !== true
        )
          fail('ADMIN_REQUIRED', '此操作需要本机开发者管理端和已验证的管理权限。');
      }
      if (!args || typeof args !== 'object' || Array.isArray(args))
        fail('INVALID_ARGUMENT', '参数必须是对象。');
      if (
        assistantOrigin &&
        (DRAFT_COMMANDS.includes(command) ||
          command === 'novelcatch.configure' ||
          command === 'longform.syncAuthorEdits')
      )
        fail('AUTHOR_ACTION_REQUIRED', '个人连接、表单草稿及手改同步由用户在对应页面操作。');
      if (
        (command === 'assistant.hosted.quota' ||
          (command === 'assistant.chat.start' && isManagedAssistantId(args.providerId))) &&
        (!this.options.enforceMembership || !desktopOrigin || assistantOrigin)
      )
        fail(
          'MANAGED_ASSISTANT_DESKTOP_REQUIRED',
          '请在登录后的 REIGNIX 桌面窗口使用内置免费助手。'
        );
      if (command === 'research.owner.source') return this.researchHub.ownerSource(args);
      if (
        command === 'research.owner.distribution.open' ||
        command === 'research.owner.distribution.read'
      ) {
        if (Object.keys(args).some((key) => key !== 'sourceId'))
          fail('INVALID_ARGUMENT', '只接受榜单来源，不接受任意网址或脚本。');
        this.researchHub.ownerSource(args);
        const browser = this.options.platformBrowser;
        const method = command.endsWith('.open')
          ? 'ownerDistributionOpen'
          : 'ownerDistributionRead';
        if (typeof browser?.[method] !== 'function')
          fail('RESEARCH_DESKTOP_REQUIRED', '请在 REIGNIX 本机开发者管理端使用榜单查询。');
        const { sessionEpoch } = this.membership;
        const { token } = this.membership.state;
        const result = await browser[method](args);
        if (token !== this.membership.state.token || sessionEpoch !== this.membership.sessionEpoch)
          fail('SESSION_CHANGED', '登录账号已变化，已忽略旧会话的榜单。');
        return result;
      }
      if (command === 'research.owner.qimao.open' || command === 'research.owner.qimao.read') {
        if (Object.keys(args).length) fail('INVALID_ARGUMENT', '只读取七猫窗口的当前榜单页。');
        const browser = this.options.platformBrowser;
        const method = command.endsWith('.open') ? 'ownerQimaoOpen' : 'ownerQimaoRead';
        if (typeof browser?.[method] !== 'function')
          fail('RESEARCH_DESKTOP_REQUIRED', '请在 REIGNIX 本机开发者管理端使用七猫榜单。');
        const { sessionEpoch } = this.membership;
        const { token } = this.membership.state;
        const result = await browser[method]();
        if (token !== this.membership.state.token || sessionEpoch !== this.membership.sessionEpoch)
          fail('SESSION_CHANGED', '登录账号已变化，已忽略旧会话的榜单。');
        return result;
      }
      if (
        [
          'research.public.query',
          'research.public.zonghengPosition',
          'research.public.bookstorePosition',
          'research.public.rankings.cached',
          'research.public.open',
          'research.public.preview',
          'research.public.translate'
        ].includes(command)
      ) {
        const requireDesktop = () => {
          if (!desktopOrigin || assistantOrigin)
            fail('RESEARCH_DESKTOP_REQUIRED', '请在 REIGNIX 的情报页面使用公开查询。');
        };
        if (command === 'research.public.preview' || command === 'research.public.translate') {
          const operation = () => {
            requireDesktop();
            return command === 'research.public.preview'
              ? this.researchHub.previewPublicMedia(args)
              : this.researchHub.translatePublicMedia(args);
          };
          return this.options.enforceMembership
            ? this.membership.withCreationPermission(operation)
            : operation();
        }
        requireDesktop();
        if (command === 'research.public.bookstorePosition') {
          const {execution,platform,scan,position,channel,channelRank,edition,fetchedAt,format}=args;
          const query={platform,scan,position,...(platform==='shuqi' && {channel,channelRank,edition,fetchedAt}),...(platform==='zongheng' && {format})};
          const schema=require('./bookstore-position.cjs');
          if (!schema.valid(query) || ![undefined,'desktop','server'].includes(execution))
            fail('RESEARCH_ARGUMENT','书城、榜单或名次无效。');
          const epoch=this.membership.sessionEpoch;
          if (execution!=='desktop' && this.membership.state.token && this.membership.state.user?.permissions?.create===true) {
            try {
              const resp=await this.membership.request('research/bookstore-position?'+new URLSearchParams(query));
              if(epoch!==this.membership.sessionEpoch) fail('SESSION_CHANGED','账号已切换，请重新刷新。');
              if(resp?.schema!==schema.SCHEMA) throw Error('服务未返回逐本核对结果。');
              return {...resp,execution:'server'};
            } catch(error) {
              if(execution==='server' || epoch!==this.membership.sessionEpoch || [401,403,429].includes(error.httpStatus))throw error;
            }
          }
          const row=await this.researchHub.track(this.researchHub.bookstorePosition(query));
          if(epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已切换，请重新刷新。');
          return {...row,execution:'desktop'};
        }
        if (command === 'research.public.zonghengPosition') {
          const { position, format, execution } = args;
          if (!Number.isSafeInteger(position) || position < 1 || position > 50 || !['api','html'].includes(format) ||
            ![undefined,'desktop','server'].includes(execution)) fail('RESEARCH_ARGUMENT','纵横新书榜名次或来源无效。');
          const epoch = this.membership.sessionEpoch;
          if (execution !== 'desktop' && this.membership.state.token) {
            try {
              const row = await this.membership.request('research/zongheng-position?' + new URLSearchParams({position,format}));
              if (row?.schema === 'reignix.zongheng.position.v1') return {...row, execution:'server'};
              throw Error('服务未返回逐本核对结果。');
            } catch (error) {
              if (execution === 'server' || epoch !== this.membership.sessionEpoch || [401,403,429].includes(error.httpStatus)) throw error;
            }
          }
          const row = await this.researchHub.track(require('./zongheng-ranking.cjs').readPosition(position,format,
            this.researchHub.zonghengFetch,this.researchHub.now));
          if (epoch !== this.membership.sessionEpoch) fail('SESSION_CHANGED','账号已切换，请重新刷新。');
          return {...row, execution:'desktop'};
        }
        if (command === 'research.public.query') return this.researchHub.publicQuery(args);
        if (command === 'research.public.rankings.cached') {
          const local = this.researchHub.cachedRankings(args);
          if (this.membership?.state?.token) {
            try {
              const cloud = await Promise.race([
                this.membership.cloudRankings(args.kind),
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500))
              ]);
              if (cloud && Array.isArray(cloud.boards) && cloud.boards.length) {
                const ingested = this.researchHub.ingestCloudBoards(args.kind, cloud.boards);
                const merged = new Map((local.boards || []).map((b) => [b.boardId, b]));
                for (const entry of ingested) {
                  const current = merged.get(entry.boardId)?.snapshot;
                  if (entry.boardId === 'qidian-public' && require('./qidian-daily.cjs').keepNewerMonthly(current,entry.snapshot)) continue;
                  if (entry.snapshot?.items?.length || !merged.has(entry.boardId)) {
                    merged.set(entry.boardId, entry);
                  }
                }
                return {
                  boards: [...merged.values()].filter(entry=>entry.boardId!=='qidian-public' || require('./qidian-daily.cjs').validSnapshot(entry.snapshot,Date.now())),
                  fromCloud: true,
                  autoIntervalMs: cloud.autoIntervalMs || 3600000,
                  observedAt: cloud.observedAt
                };
              }
            } catch {
              // Fall back cleanly to local cached rankings when offline or on legacy server.
            }
          }
          return local;
        }
        if ('browserSearch' in args) {
          if (Object.keys(args).length !== 1) fail('INVALID_ARGUMENT', '请单独提交网页搜索。');
          if (typeof this.options.researchOpenExternal !== 'function')
            fail('RESEARCH_DESKTOP_REQUIRED', '当前环境无法打开系统浏览器。');
          const { browserSearchUrl } = require('./research-public-search.cjs');
          await this.options.researchOpenExternal(browserSearchUrl(args.browserSearch));
          return { opened: true };
        }
        if ('webSearch' in args) {
          if (Object.keys(args).length !== 1) fail('INVALID_ARGUMENT', '请单独提交网页搜索。');
          if (typeof this.options.researchBrowserSearch !== 'function')
            fail('RESEARCH_DESKTOP_REQUIRED', '当前环境无法打开软件内浏览器。');
          return this.options.researchBrowserSearch(args.webSearch);
        }
        const { inApp, ...source } = args;
        if (inApp !== undefined && typeof inApp !== 'boolean')
          fail('INVALID_ARGUMENT', '请选择有效的浏览方式。');
        const url = this.researchHub.publicLink(source);
        if (inApp && typeof this.options.researchOpenInApp === 'function') {
          const opened = await this.options.researchOpenInApp(url);
          if (opened) return { opened: true };
        }
        if (typeof this.options.researchOpenExternal !== 'function')
          fail('RESEARCH_DESKTOP_REQUIRED', '当前环境无法打开系统浏览器。');
        await this.options.researchOpenExternal(url);
        return { opened: true };
      }
      if (command === 'research.book.analysisCache') {
        const owner = this.researchHub.account(false), epoch = this.membership.sessionEpoch;
        const access = () => {
          if (!desktopOrigin || assistantOrigin || !owner) fail('RESEARCH_DESKTOP_REQUIRED','请从已登录的作品分析窗读取笔记。');
          if (owner !== this.researchHub.account(false) || epoch !== this.membership.sessionEpoch) fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
          return require('./book-analysis-cache.cjs').bookAnalysisCache(this.researchHub.db,owner,args);
        };
        return this.options.enforceMembership ? this.membership.withCreationPermission(access) : access();
      }
      if (command === 'research.fanqie.opening.save') {
        const account = this.researchHub.account(false), epoch = this.membership.sessionEpoch;
        const save = () => {
          if (!desktopOrigin || assistantOrigin || !account) fail('RESEARCH_DESKTOP_REQUIRED','请在已登录的作品分析窗保存本书材料。');
          if (!Array.isArray(args.chapters)) fail('RESEARCH_ARGUMENT','请提供要保存的章节。');
          if (account !== this.researchHub.account(false) || epoch !== this.membership.sessionEpoch) fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
          return require('./fanqie-book-dossier.cjs').localOpening(this.researchHub.db,args.bookId,args.chapters);
        };
        return this.options.enforceMembership ? this.membership.withCreationPermission(save) : save();
      }
      if(command==='research.query' && ['jinjiang-monthly','qimao-public','shuqi-public'].includes(args.sourceId) && args.mode==='ranking' && this.membership.state.token){
        const {query}=this.researchHub.input(args);
        const owner=this.researchHub.account(false),epoch=this.membership.sessionEpoch;
        try {
          let batch=args.force===true?null:await this.membership.cloudRankings('novel');
          const boardId=args.sourceId;
          const find=group=>group?.boards?.find(b=>b.boardId===boardId)?.snapshot;
          const verified=boardId==='shuqi-public'?require('./shuqi-ranking.cjs').valid:boardId==='qimao-public'?require('./qimao-ranking.cjs').valid:require('./jinjiang-ranking.cjs').isMonthlySnapshot;
          if(!verified(find(batch)))batch=await this.membership.refreshCloudRankings({kind:'novel',boardId});
          if(owner!==this.researchHub.account(false) || epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已变化，请重试。');
          const snapshot=find(batch);
          if(verified(snapshot)){
            const [stored]=this.researchHub.ingestCloudBoards('novel',[{boardId,snapshot}]);
            if (boardId !== 'shuqi-public' || !stored.snapshot.stale)
              return {...stored.snapshot,items:stored.snapshot.items.slice(0,query.limit),fromCloud:true};
          }
        }catch(error){if(error.code==='SESSION_CHANGED' || [401,403,429].includes(error.httpStatus))throw error;}
      }
      if (command === 'research.qidian.rank') {
        if (!desktopOrigin && !assistantOrigin) fail('RESEARCH_DESKTOP_REQUIRED', '请在情报网或阿探会话查询。');
        const owner = this.researchHub.account(false), epoch = this.membership.sessionEpoch;
        const readers = args.view === 'readership';
        const coverage = args.view === 'coverage';
        if (readers && (!Array.isArray(args.bookIds) || args.bookIds.length < 1 || args.bookIds.length > 6 ||
          args.bookIds.some(id=>typeof id !== 'string' || !/^[1-9]\d{4,14}$/.test(id)) || !/^\d{4}-\d{2}-\d{2}$/.test(args.asOf || '')))
          fail('RESEARCH_ARGUMENT','请指定本期榜单日期及一至六个起点书号。');
        const input = readers ? {view:'readership',asOf:args.asOf,bookIds:args.bookIds,force:args.force === true}
          : coverage ? {view:'coverage'} : {force:args.force === true};
        const board = args.board ?? 'monthly';
        if (!['monthly','daily','weekly'].includes(board)) fail('RESEARCH_ARGUMENT','请选择本月月票、本日月票或周推荐榜。');
        const result = await this.qidianData(readers || coverage ? input : {...input,board});
        if (this.researchHub.account(false) !== owner || epoch !== this.membership.sessionEpoch)
          fail('SESSION_CHANGED','账号已变化，请重试。');
        if (readers || coverage) return result;
        const snapshot=require('./qidian-daily.cjs').requestedBoard(result,board);
        const [edition] = this.researchHub.ingestCloudBoards('novel', [{boardId:'qidian-public', snapshot}], board);
        if (!edition) fail('RESEARCH_SOURCE','本次未取得所选起点榜的有效记录。');
        return edition.snapshot;
      }
      if (command === 'research.fanqie.rank') {
        if (!desktopOrigin && !assistantOrigin) fail('RESEARCH_DESKTOP_REQUIRED', '请在情报网或阿探会话查询。');
        const owner = this.researchHub.account(false), epoch = this.membership.sessionEpoch;
        if (args.provider && args.provider !== 'official') fail('RESEARCH_ARGUMENT','番茄榜单使用官网索引。');
        const indexed = args.index === true || !['gender','list','categoryId','provider','asOf','version'].some(key => key in args);
        const input = indexed ? { action:args.action || 'view',page:args.page ?? 1,query:args.query ?? '',indexId:args.indexId ?? '',
          ...(args.limit === 50 ? {limit:50} : {}) } : fanqieRanking.scopeOf(args);
        let snapshot;
        if (this.membership.state.token) {
          try {
            snapshot = indexed ? await this.membership.fanqieIndex(input) : await this.membership.fanqiePage(input);
            if (!snapshot?.scopedFanqie || (indexed && !snapshot.indexedFanqie) || snapshot.personalOnly || !Array.isArray(snapshot.items) ||
              (input.limit === 50 && (snapshot.pageSize !== 50 || snapshot.total > 50)))
              throw Error('服务器没有返回番茄官网榜单。');
          } catch (error) {
            snapshot=null;
            if (error.httpStatus && error.httpStatus !== 404 && error.httpStatus < 500) throw error;
          }
        }
        if (!snapshot) {
          const result = indexed ? await require('./fanqie-index.cjs').getIndex(this.researchHub.db).query(input)
            : await fanqieRanking.officialPage(input);
          snapshot={ ...result,origin:'official_direct' };
        }
        if (this.researchHub.account(false) !== owner || epoch !== this.membership.sessionEpoch)
          fail('SESSION_CHANGED', '账号已变化，请重试。');
        if (!indexed) snapshot = fanqieRanking.recordPublicObservations(this.researchHub.db, snapshot);
        return this.researchHub.ingestCloudBoards('novel', [{ boardId:'fanqie-public', snapshot }])[0].snapshot;
      }
      if (
        command === 'research.cloud.rankings' ||
        command === 'research.cloud.refresh' ||
        command === 'research.cloud.bookDetail'
      ) {
        const operation = async () => {
          if (!desktopOrigin && !assistantOrigin)
            fail('RESEARCH_DESKTOP_REQUIRED', '请在 REIGNIX 内查看或刷新云端情报。');
          if (command === 'research.cloud.bookDetail') {
            if (args.view==='periods' && ['shuqi','zongheng','faloo'].includes(args.platform)) {
              const owner=this.researchHub.account(false),epoch=this.membership.sessionEpoch;
              const data=await this.researchHub.track(require('./bookstore-periods.cjs').get(this.researchHub.db,args,fetch,this.researchHub.now));
              if(owner!==this.researchHub.account(false) || epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              return data;
            }
            if (args.platform === 'qidian' && (['dossier','history','opening','updateWords','tickets'].includes(args.view) || assistantOrigin)) {
              const owner = this.researchHub.account(false), epoch = this.membership.sessionEpoch;
              if (typeof args.bookId !== 'string' || !/^[1-9]\d{4,14}$/.test(args.bookId))
                fail('RESEARCH_ARGUMENT','起点作品编号无效。');
              if (args.view === 'updateWords' && (!desktopOrigin || assistantOrigin)) fail('RESEARCH_ARGUMENT','请从作品详情查看更新字数。');
              const board = args.view === 'tickets' ? 'daily' : (args.board ?? 'monthly');
              if (!['monthly','daily','weekly'].includes(board)) fail('RESEARCH_ARGUMENT','请选择本月月票、本日月票或周推荐榜。');
              const detail = await this.qidianData({board,bookId:args.bookId, days:args.days ?? (board==='monthly'?30:7),
                view:['history','opening','updateWords','tickets'].includes(args.view) ? args.view : 'dossier',force:args.force===true,
                ...(args.day?{day:args.day}:{}), ...(args.asOf ? {asOf:args.asOf} : {})});
              if (this.researchHub.account(false) !== owner || epoch !== this.membership.sessionEpoch)
                fail('SESSION_CHANGED','账号已变化，请重试。');
              return detail;
            }
            if (args.platform === 'fanqie' && (['dossier','history','totalWords','updateWords','openingAnalysis'].includes(args.view) || assistantOrigin)) {
              const id = args.bookId;
              if (typeof id !== 'string' || !/^[1-9]\d{4,22}$/.test(id)) fail('RESEARCH_ARGUMENT','番茄作品编号无效。');
              const account = this.researchHub.account(false), epoch = this.membership.sessionEpoch;
              const active = () => account === this.researchHub.account(false) && epoch === this.membership.sessionEpoch;
              const dossierKey = JSON.stringify([account,epoch,id]);
              if(args.view==='totalWords'){
                const opened=this.openedFanqieBooks?.get(dossierKey);
                if(!desktopOrigin || assistantOrigin || !opened || opened.evidenceId!==args.evidenceId)fail('RESEARCH_ARGUMENT','请从当前作品详情核对字数。');
                let result;
                if(this.membership.state.token && opened.history.wordAnchor && opened.origin==='cloud_hub'){
                  try{
                    const data=await this.membership.fanqieDossier(id,args.day);
                    if(data?.bookId===id && data.day===args.day && Array.isArray(data.totals))result=data;
                  }catch(e){if([401,403,429].includes(e.httpStatus))throw e;}
                }
                result ||= await require('./fanqie-history.cjs').cumulativeWords(this.researchHub.db,opened,args.day);
                if(!active())fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
                return result;
              }
              if (args.view === 'updateWords') {
                if (!desktopOrigin || assistantOrigin) fail('RESEARCH_ARGUMENT','请从作品详情查看更新字数。');
                const opened = this.openedFanqieBooks?.get(dossierKey);
                const point = opened?.history?.publications?.find(p=>p.day===args.day);
                if (!point || opened.evidenceId!==args.evidenceId) fail('RESEARCH_ARGUMENT','本日没有可核对的目录记录。');
                const result = await require('./fanqie-history.cjs').publishedWords(this.researchHub.db,id,point);
                if (!active()) fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
                return {bookId:id,...result};
              }
              if (args.view === 'openingAnalysis') {
                if (!desktopOrigin || assistantOrigin || ![1,2,3].includes(args.chapter))
                  fail('RESEARCH_ARGUMENT','请从当前作品详情打开前三章分析。');
                const opened = this.openedFanqieBooks?.get(dossierKey);
                if (!opened || opened.evidenceId !== args.evidenceId)
                  fail('RESEARCH_ARGUMENT','本书材料已更新，请重新打开作品。');
                const result=await require('./fanqie-opening-analysis.cjs').analyzeOpening(this,opened,args.chapter,args.providerId,active);
                if(active() && result.state==='ready' && this.openedFanqieBooks?.get(dossierKey)===opened) {
                  opened.agentOpening ||= {};
                  opened.agentOpening[args.chapter]={model:result.model,notes:result.notes,pages:result.pages,complete:result.complete};
                }
                return result;
              }
              const index = require('./fanqie-index.cjs').getIndex(this.researchHub.db);
              let snapshot;
              if (args.snapshotId) {
                try { snapshot = this.researchHub.getPublicSnapshot(args.snapshotId); } catch {}
              }
              if (args.view === 'history') {
                if (![7,14,30,90].includes(args.days)) fail('RESEARCH_ARGUMENT','请选择 7、14、30 或 90 天。');
                const {members,asOf} = require('./fanqie-book-dossier.cjs').selectBook(index,id,snapshot);
                const opened=this.openedFanqieBooks?.get(dossierKey);
                const member = opened?.members[0] || members[0];
                const hist = require('./fanqie-history.cjs');
                const end = opened?.history?.publicationEnd || opened?.history?.observationDay || asOf || hist.shanghaiDay(Date.now());
                const result = await hist.archiveHistory(this.researchHub.db,member,id,end,args.days,undefined,args.force===true);
                if (!active()) fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
                return {bookId:id,end,asOf,...result};
              }
              let detail;
              if (this.membership.state.token) {
                try {
                  const result = await this.membership.fanqieDossier(id);
                  if (result?.schema === 'reignix.fanqie.book.v1' && result.analysisRevision >= 4 && result.bookId === id &&
                      (!snapshot?.asOf || result.asOf === snapshot.asOf) && Array.isArray(result.chapters) && result.members?.length)
                    detail = {...result,origin:'cloud_hub'};
                } catch (e) {
                  if ([401,403,429].includes(e.httpStatus)) throw e;
                }
              }
              if (!active()) fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              detail ||= await require('./fanqie-book-dossier.cjs').bookDossier(index,id,{snapshot});
              if (!active()) fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              const known=this.openedFanqieBooks?.get(dossierKey);
              if(known?.evidenceId===detail.evidenceId && known.agentOpening) detail={...detail,agentOpening:known.agentOpening};
              if (desktopOrigin && !assistantOrigin) {
                this.openedFanqieBooks ||= new Map();
                this.openedFanqieBooks.delete(dossierKey);
                if (this.openedFanqieBooks.size >= 12) this.openedFanqieBooks.delete(this.openedFanqieBooks.keys().next().value);
                this.openedFanqieBooks.set(dossierKey,detail);
              }
              return desktopOrigin && !assistantOrigin ? { ...detail,
                supplied: require('./fanqie-book-dossier.cjs').localOpening(this.researchHub.db,id)
              } : detail;
            }
            if (args.platform === 'fanqie') {
              if (this.membership.state.token) {
                try { return await this.membership.officialFanqieBook(args.bookId); }
                catch (error) { if (error.httpStatus && error.httpStatus !== 404 && error.httpStatus < 500) throw error; }
              }
              return fanqieRanking.officialBook(args.bookId);
            }
            if(args.platform==='faloo'){
              const owner=this.researchHub.account(false),epoch=this.membership.sessionEpoch;
              const ranking=require('./faloo-ranking.cjs');
              ranking.bookUrl(args.bookId);
              if(!args.snapshotId && !ranking.selected(this.researchHub.db))
                await this.researchHub.publicQuery({kind:'novel',mode:'ranking',sourceId:ranking.ID,limit:50});
              const request=require('./faloo-dossier.cjs').get(this.researchHub.db,args,this.researchHub.readFaloo,this.researchHub.now,this.researchHub.fetch || fetch);
              const data=await this.researchHub.track(request);
              if(owner!==this.researchHub.account(false)||epoch!==this.membership.sessionEpoch)
                fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              return data;
            }
            if (args.platform==='zongheng' && (['dossier','history','opening'].includes(args.view) || assistantOrigin)) {
              const owner=this.researchHub.account(false), epoch=this.membership.sessionEpoch;
              const ranking=require('./zongheng-ranking.cjs');
              ranking.bookUrl(args.bookId);
              if (!args.snapshotId && !ranking.selected(this.researchHub.db))
                await this.researchHub.publicQuery({kind:'novel',mode:'ranking',sourceId:ranking.ID,limit:50});
              const request=require('./zongheng-dossier.cjs').get(this.researchHub.db,args,undefined,this.researchHub.now,this.researchHub.zonghengFetch);
              const historical=this.membership.state.token && args.view!=='opening' ?
                this.membership.cloudBookDetail({platform:'zongheng',bookId:args.bookId,view:'dailyPopularity',days:args.days || 7,asOf:args.asOf}).catch(()=>null):null;
              const [data,remote]=await this.researchHub.track(Promise.all([request,historical]));
              if(owner!==this.researchHub.account(false) || epoch!==this.membership.sessionEpoch)
                fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              if(remote && args.view==='history')return ranking.mergeDailyHistory(data,remote);
              if(remote && data.history) {
                data.history=ranking.mergeDailyHistory(data.history,remote);
                return require('./zongheng-dossier.cjs').supplementOpening(this.researchHub.db,data,remote,this.researchHub.now());
              }
              return data;
            }
            if (args.platform==='shuqi' && (args.board==='popularity' || /^shuqi-popularity-/.test(args.snapshotId || ''))) {
              const owner=this.researchHub.account(false),epoch=this.membership.sessionEpoch;
              const db=this.researchHub.db,ranking=require('./shuqi-popularity.cjs');
              const request=require('./shuqi-dossier.cjs').get(db,args,
                url=>this.researchHub.readShuqi(url,owner),this.researchHub.now,undefined,undefined,undefined,this.researchHub.shuqiCatalog);
              const historical=this.membership.state.token && args.view==='history' ?
                this.membership.cloudBookDetail({platform:'shuqi',bookId:args.bookId,view:'dailyPopularity',days:args.days || 7,asOf:args.asOf,board:'popularity'}).catch(()=>null):null;
              const [data,remote]=await this.researchHub.track(Promise.all([request,historical]));
              if(owner!==this.researchHub.account(false) || epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              return remote ? ranking.supplementHistory(db,data,remote,ranking.selected(db,args.snapshotId,data.end)) : data;
            }
            if (args.platform==='shuqi' && (args.channel || /^shuqi-subscribe-/.test(args.snapshotId || '') || assistantOrigin && !args.snapshotId)) {
              const owner=this.researchHub.account(), epoch=this.membership.sessionEpoch;
              const subscriptions=require('./shuqi-subscribe.cjs');
              const pinned=subscriptions.snapshotChannel(args.snapshotId);
              const channel=args.channel || pinned || 'all';
              if (!Object.hasOwn(subscriptions.BOARDS,channel))fail('RESEARCH_ARGUMENT','请选择有效的书旗订阅榜频道。');
              const result=await require('./shuqi-dossier.cjs').get(this.researchHub.db,{...args,channel},
                url=>this.researchHub.readShuqi(url,owner),this.researchHub.now,undefined,undefined,undefined,this.researchHub.shuqiCatalog);
              this.researchHub.assertAccount(owner);
              if(epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已变化，请重新打开作品。');
              return result;
            }
            if (['qimao','shuqi'].includes(args.platform)) {
              const sq=args.platform==='shuqi';
              const rich=sq?require('./shuqi-dossier.cjs'):require('./qimao-dossier.cjs'), id=args.bookId, owner=this.researchHub.account(), epoch=this.membership.sessionEpoch;
              const ranking=sq?require('./shuqi-ranking.cjs'):require('./qimao-ranking.cjs');
              ranking.bookUrl(id);
              const check=()=>{this.researchHub.assertAccount(owner);if(epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已变化，请重新打开作品。');};
              let partial;
              if(this.membership.state.token){
                try {
                  const d=await this.membership.cloudBookDetail(args);check();
                  if(args.view==='history'){
                    if(sq){
                      const merged=d && rich.savedHistory(this.researchHub.db,args,d);
                      if(merged){
                        const point=d.points.at(-1);
                        const currentChecked=d.end!==ranking.day(this.researchHub.now()) ||
                          (d.currentReadingObservedAt && point.readers!=null && point.metricObservedAt===d.currentReadingObservedAt &&
                            point.metricSourceUrl===ranking.coverUrl(id));
                        if(!args.force || (d.archiveStatus==='checked' && currentChecked))
                          return {...merged,archiveStatus:d.archiveStatus,currentReadingObservedAt:d.currentReadingObservedAt};
                      }
                      partial=merged;
                    }else if(d?.bookId===id && d.end===args.asOf && d.days===(args.days || 7) && Array.isArray(d.points) && d.points.length===d.days && d.observed>0)return d;
                  }else if(rich.isDossier(d,id) && (!args.snapshotId || d.snapshotId===args.snapshotId)){
                    if(!sq){
                      if(d.coverData || Object.hasOwn(d,'coverData') && !d.coverUrl)return d;
                      partial=d;
                    }else{
                      partial=rich.cloudCache(this.researchHub.db,args,d);
                      if(partial?.profile?.fieldVersion===2 && (!partial.coverUrl || partial.coverData) &&
                         partial.history?.publications?.length && partial.chapters.length && partial.chapters.every(c=>!c.url || c.sample) &&
                         (!args.force || !partial.profileStale && !partial.catalogStale && !partial.coverStale && rich.freshOpening(partial).length===3))return partial;
                    }
                  }
                }catch(e){if(e.code==='SESSION_CHANGED' || [401,403,429].includes(e.httpStatus))throw e;}
              }
              check();
              if(!sq){
                let d;
                try{d=await rich.get(this.researchHub.db,args,url=>this.researchHub.readQimao(url,owner),this.researchHub.now,fetch);}
                catch(e){check();if(partial)return partial;throw e;}
                check();
                if(partial && d.title===partial.title && d.author===partial.author){
                  const localMore=d.snapshotId===partial.snapshotId && d.chapters.filter(c=>c.sample).length>partial.chapters.filter(c=>c.sample).length;
                  return {...(localMore?d:partial),coverData:d.coverData,coverUrl:d.coverUrl};
                }
                return partial || d;
              }
              let local;
              try{local=await rich.get(this.researchHub.db,args,url=>this.researchHub.readShuqi(url,owner),this.researchHub.now,undefined,undefined,undefined,this.researchHub.shuqiCatalog);}
              catch(e){check();if(partial)return partial;throw e;}
              check();
              if(args.view==='history')return local;
              if(args.force)local=rich.mergeOpeningChecks(local,partial);
              return rich.cloudCache(this.researchHub.db,args,local) || partial || local;
            }
            if (args.platform === 'jinjiang') {
              const jinjiang = require('./jinjiang-book.cjs');
              const id = args.bookId;
              jinjiang.bookUrl(id);
              const owner = this.researchHub.account(), epoch = this.membership.sessionEpoch;
              const checkSession = () => {
                if (this.researchHub.account(false) !== owner || this.membership.sessionEpoch !== epoch)
                  fail('SESSION_CHANGED', '账号已变化，请重新打开作品。');
              };
              let remote;
              try {
                remote = await this.membership.cloudBookDetail({platform:'jinjiang', bookId:id, ...(args.view ? {view:args.view,days:args.days,asOf:args.asOf,snapshotId:args.snapshotId,force:args.force} : {})});
              } catch (error) {
                const status = error.httpStatus;
                const temporary = error.code === 'MEMBERSHIP_NETWORK' || [502,503,504].includes(status);
                const missingRoute = status === 404 && error.code === 'NOT_FOUND';
                if ([401,403,429].includes(status) || /(?:AUTH|SESSION|LOGIN|FORBIDDEN|PERMISSION|DEVICE|RATE_LIMIT)/.test(error.code || '') ||
                    (!temporary && !missingRoute)) throw error;
              }
              checkSession();
              if (remote !== undefined) {
                const rich = require('./jinjiang-dossier.cjs');
                const filled=async(hist,base)=>{
                  const local=await rich.get(this.researchHub.db,{...args,view:'history',asOf:hist.end,days:hist.days},url=>this.researchHub.fetchOwned(url,owner,true),Date.now,base,fetch).catch(()=>null);
                  checkSession();
                  return combineRankHistory(hist,local);
                };
                if (args.view==='history' && remote?.bookId===id && remote.end===args.asOf && remote.days===args.days && Array.isArray(remote.points) && remote.observed>0) return filled(remote);
                if (rich.isDossier(remote,id) && (!args.snapshotId || remote.snapshotId===args.snapshotId) && remote.chapters.filter(ch=>ch.sample).length===3 &&
                    (remote.coverData || Object.hasOwn(remote,'coverData') && !remote.coverUrl)) return {...remote,history:await filled(remote.history,remote)};
                if (jinjiang.isVerifiedBook(remote,id) && !['dossier','history'].includes(args.view)) return {...remote,abstract:jinjiang.synopsis(remote.abstract)};
                if (['dossier','history'].includes(args.view) && (jinjiang.isVerifiedBook(remote,id) || rich.isDossier(remote,id) || remote?.platform==='jinjiang' && remote.bookId===id && !remote.schema || args.view==='history' && remote?.bookId===id && Array.isArray(remote.points))) {
                  const base=jinjiang.isVerifiedBook(remote,id)?remote:rich.isDossier(remote,id)?{...remote,schema:jinjiang.BOOK_SCHEMA}:undefined;
                  let result;
                  try{result=await rich.get(this.researchHub.db,args,url=>this.researchHub.fetchOwned(url,owner,true),Date.now,base,fetch);}
                  catch(e){checkSession();if(rich.isDossier(remote,id) && (!args.snapshotId || remote.snapshotId===args.snapshotId))return remote;throw e;}
                  checkSession();
                  if(rich.isDossier(remote,id) && (!args.snapshotId || remote.snapshotId===args.snapshotId)){
                    const better=remote.chapters.filter(ch=>ch.sample).length>result.chapters.filter(ch=>ch.sample).length?remote:result;
                    if(remote.title===result.title && remote.author===result.author){
                      const image=result.coverData?result:remote.coverData?remote:null;
                      if(image)return {...better,coverData:image.coverData,coverUrl:image.coverUrl,history:combineRankHistory(remote.history,result.history)};
                    }
                    return {...better,history:combineRankHistory(remote.history,result.history)};
                  }
                  return result;
                }
                const legacy = remote?.platform === 'jinjiang' && remote.bookId === id && !remote.schema;
                if (!legacy) fail('RESEARCH_PARSE','晋江详情返回了无法核实的作品，请重试。');
              }
              const detail = ['dossier','history'].includes(args.view) ? await require('./jinjiang-dossier.cjs').get(this.researchHub.db,args,url=>this.researchHub.fetchOwned(url,owner,true),Date.now,undefined,fetch) : await jinjiang.officialBook(id, url => this.researchHub.fetchOwned(url,owner,true));
              checkSession();
              return { ...detail, cacheHit:false };
            }
            return this.membership.cloudBookDetail(args);
          }
          if (command === 'research.cloud.rankings') {
            const kind = args.kind === 'media' ? 'media' : 'novel';
            const result = await this.membership.cloudRankings(kind);
            if (!result) fail('LOGIN_REQUIRED', '请先登录账号。');
            const boards = this.researchHub.ingestCloudBoards(kind, result.boards || []);
            return { ...result, boards, fromCloud: true };
          }
          let result;
          try {result=await this.membership.refreshCloudRankings(args);}
          catch(error){
            if(error.code!=='BOOKSTORE_LEGACY_SERVER' || args.scope!=='bookstores' || args.kind!=='novel' || args.boardId)throw error;
            const owner=this.researchHub.account(false),epoch=this.membership.sessionEpoch;
            const {bookstorePlatforms,summarizeBookstore}=require('./ranking-workflows.cjs');
            const subscribe=require('./shuqi-subscribe.cjs');
            const platforms=bookstorePlatforms(args);
            const readJinjiang=async()=>{
              const options={kind:'novel',boardId:'jinjiang-monthly'};
              const group=await this.membership.refreshCloudRankings(options).catch(e=>{
                if([401,403,429].includes(e.httpStatus))throw e;
                return null;
              });
              const official=group?.boards?.find(b=>b.boardId===options.boardId)?.snapshot;
              const valid=require('./jinjiang-ranking.cjs').isMonthlySnapshot;
              if(valid(official) && !official.stale && !official.error)return official;
              const local=await this.researchHub.query({kind:'novel',mode:'ranking',sourceId:options.boardId,limit:50,force:true});
              if(valid(local))return local;
              if(valid(official))return {...official,stale:true};
              throw Error('晋江本次未返回可核实的月榜。');
            };
            const publicRanking=sourceId=>this.researchHub.publicQuery({kind:'novel',mode:'ranking',sourceId,limit:50,force:true});
            const readers={
              fanqie:()=>require('./fanqie-index.cjs').getIndex(this.researchHub.db).query({action:'refreshPage',page:1,limit:50}),
              qidian:()=>this.researchHub.ticketIndex(args.qidianBoard!=='daily').rank(true,args.qidianBoard),
              jinjiang:readJinjiang,
              qimao:()=>this.researchHub.query({kind:'novel',mode:'ranking',sourceId:'qimao-public',limit:50,force:true}),
              shuqi:()=>publicRanking(subscribe.BOARDS.all.id),
              zongheng:()=>publicRanking(require('./zongheng-ranking.cjs').ID),
              faloo:()=>publicRanking(require('./faloo-ranking.cjs').ID)
            };
            const checked=await Promise.allSettled(platforms.map(async platform=>readers[platform]()));
            if(owner!==this.researchHub.account(false) || epoch!==this.membership.sessionEpoch)fail('SESSION_CHANGED','账号已变化，请重试。');
            const bookstoreBoards=[],unavailable=[];
            checked.forEach((r,i)=>{
              const platform=platforms[i], snapshot=r.value;
              const ready=platform==='faloo'?require('./faloo-ranking.cjs').valid(snapshot) && !snapshot.stale && !snapshot.error:
                platform==='zongheng'?require('./zongheng-ranking.cjs').valid(snapshot) && !snapshot.stale && !snapshot.error:
                platform==='shuqi'?subscribe.valid(snapshot) && !snapshot.stale && !snapshot.error:
                snapshot?.items?.length || platform==='qidian' && snapshot?.status==='no-verified-daily';
              if(ready)bookstoreBoards.push(summarizeBookstore(platform,snapshot));
              else unavailable.push(platform==='shuqi'?subscribe.BOARDS.all.id:platform);
            });
            if(!bookstoreBoards.length)fail('RESEARCH_SOURCE','本次未取得所选书城的榜单。');
            return {kind:'novel',scope:'bookstores',observedAt:new Date().toISOString(),bookstoreBoards,unavailable,fromCloud:false};
          }
          if(result.scope==='bookstores'){
            const platforms=require('./ranking-workflows.cjs').bookstorePlatforms(args);
            if(platforms.includes('faloo') && result.unavailable?.includes('faloo')){
              const ranking=require('./faloo-ranking.cjs');
              const snap=await this.researchHub.publicQuery({kind:'novel',mode:'ranking',sourceId:ranking.ID,limit:50,force:true});
              if(ranking.valid(snap)&&!snap.stale&&!snap.error){
                result.bookstoreBoards.push({...require('./ranking-workflows.cjs').summarizeBookstore('faloo',snap),collector:'desktop'});
                result.unavailable=result.unavailable.filter(p=>p!=='faloo');
              }
            }
            if(platforms.includes('zongheng') && result.unavailable?.includes('zongheng')){
              const snap=await this.researchHub.publicQuery({kind:'novel',mode:'ranking',sourceId:require('./zongheng-ranking.cjs').ID,limit:50,force:true});
              if(require('./zongheng-ranking.cjs').valid(snap) && !snap.stale){
                result.bookstoreBoards.push({...require('./ranking-workflows.cjs').summarizeBookstore('zongheng',snap),collector:'desktop'});
                result.unavailable=result.unavailable.filter(p=>p!=='zongheng');
              }
            }
            if(platforms.includes('shuqi')){
              const subscribe=require('./shuqi-subscribe.cjs');
              const missing=[subscribe.BOARDS.all].filter(board=>result.unavailable?.includes(board.id));
              const recovered=await Promise.allSettled(missing.map(({id:sourceId})=>
                this.researchHub.publicQuery({kind:'novel',mode:'ranking',sourceId,limit:50,force:true})));
              for(const [{id},item] of missing.map((board,index)=>[board,recovered[index]])){
                const snap=item.value;
                if(subscribe.valid(snap) && !snap.stale){
                  result.bookstoreBoards.push({...require('./ranking-workflows.cjs').summarizeBookstore('shuqi',snap),collector:'desktop'});
                  result.unavailable=result.unavailable.filter(p=>p!==id);
                }
              }
            }
            if(platforms.includes('qimao') && (result.unavailable?.includes('qimao') || result.bookstoreBoards.some(b=>b.platform==='qimao' && b.partial))){
              const snap=await this.researchHub.query({kind:'novel',mode:'ranking',sourceId:'qimao-public',limit:50,force:true});
              if(require('./qimao-ranking.cjs').valid(snap) && !snap.stale){
                result.bookstoreBoards=result.bookstoreBoards.filter(b=>b.platform!=='qimao');
                result.bookstoreBoards.push({...require('./ranking-workflows.cjs').summarizeBookstore('qimao',snap),collector:'desktop'});
                result.unavailable=result.unavailable.filter(p=>p!=='qimao');
              }
            }
            return {...result,fromCloud:true};
          }
          const kind = result.kind || args.kind;
          const boards = this.researchHub.ingestCloudBoards(kind, result.boards || []);
          return { ...result, boards, fromCloud: true };
        };
        return this.options.enforceMembership
          ? this.membership.withCreationPermission(operation)
          : operation();
      }
      const localSaveFlag = ['writing.resume', 'longform.resume'].includes(command)
        ? 'retryLocalSave'
        : command === 'generation.get'
          ? 'retryPersistence'
          : null;
      if (localSaveFlag && localSaveFlag in args && !isLocalPersistenceSaveRequest(command, args))
        fail(
          'INVALID_ARGUMENT',
          '仅保存本机任务记录须使用明确的当前作品、任务及保存标识，不能混入其他操作。'
        );
      if (assistantOrigin && ['update.startup', 'update.defer'].includes(command))
        fail('DESKTOP_UPDATE_REQUIRED', '更新时机只能由用户在桌面窗口中选择。');
      // Recheck in the serialized host queue: a workflow may have been created
      // after the chat tool was emitted. Direct author/UI writes keep their path.
      if (
        assistantOrigin &&
        [
          'assistant.memory.save',
          'assistant.memory.remove',
          'assistant.memory.confirm',
          'assistant.memory.reject',
          'assistant.memory.settings',
          'assistant.persona.save',
          ...VOICE_COMMANDS
        ].includes(command)
      )
        fail('MEMORY_AUTHORITY', '记忆修改只能由用户在记忆面板操作。');
      if (assistantOrigin) this.assistant.assertWritingWorkflowWriteAllowed(command, args);
      if (assistantOrigin && command === 'writing.resume' && args.marketWriterChoice)
        fail('AUTHOR_ACTION_REQUIRED', '请在当前写作任务中确认使用新选的墨生模型。');
      if (assistantOrigin && ['screenplay.auto.start', 'screenplay.auto.resume'].includes(command))
        fail('AUTHOR_ACTION_REQUIRED', '请在下沉剧工作台确认本次全自动制作。');
      const perform = async () => {
        readyWorkspace();
        if ((externalAgent || assistantOrigin) && desktopAgentSurface(command))
          fail('DESKTOP_REQUIRED', '请在 REIGNIX 桌面窗口读取本机文件、登录阅读或检测渠道。');
        // 链路命令的入口分级：桌面专属（预算签发/撤销）与外部付费票据在会员校验之后执行，
        // 保证未开通账号先被会员门禁拦下，也不会因为外部来源直接操作付费引擎。
        if (CHAIN_COMMANDS.includes(command))
          this.assertChainGate(command, args, assistantOrigin, desktopOrigin);
        if (command === 'assistant.chat.queue.resume' && (!desktopOrigin || assistantOrigin))
          fail('AUTHOR_ACTION_REQUIRED', '请在当前会话的桌面窗口继续排队消息。');
        if (command === 'assistant.market.retry' && (!desktopOrigin || assistantOrigin))
          fail('AUTHOR_ACTION_REQUIRED', '请在当前会话的桌面窗口重试推荐。');
        if (command === 'screenplay.video.confirmCanvas' && (!desktopOrigin || assistantOrigin))
          fail('AUTHOR_ACTION_REQUIRED', '请在 REIGNIX 桌面镜头任务中确认即梦积分报价。');
        if (command === 'generation.video.confirmCanvas' && (!desktopOrigin || assistantOrigin))
          fail('AUTHOR_ACTION_REQUIRED', '请在 REIGNIX 桌面任务记录中确认即梦积分报价。');
        const videoGrant =
          command === 'generation.video.execute'
            ? this.videoExecutionGrant(args, context, assistantOrigin, modelActor)
            : undefined;
        // Desktop permission changes can happen while membership is being checked.
        // Revalidate immediately before dispatch/cache replay without charging twice.
        if (context.agentAuthorization)
          this.agentAccess.authorize(
            context.agentAuthorization.secret,
            command,
            args,
            context.agentAuthorization.key,
            false
          );
        if (externalAgent && command === 'canvas.node.run') this.canvas.assertExternalRun(args);
        const researchCommand =
          HUB_COMMANDS.includes(command) || command === 'research.digest.start';
        if (researchCommand) assertResearchSourceAvailable(args);
        if (command === 'research.digest.start') this.researchHub.getSnapshot(args.snapshotId);
        const ledgerKey =
          idempotencyKey && this.options.enforceMembership
            ? crypto
                .createHash('sha256')
                .update(
                  String(this.membership.state.token ? this.membership.state.user?.id : 'guest') +
                    '\0' +
                    idempotencyKey
                )
                .digest('hex')
            : idempotencyKey;
        const ledgerWrite =
          !!idempotencyKey &&
          !LEDGER_READ_ONLY.has(command) &&
          !SCREENPLAY_READ_ONLY.has(command) &&
          !MEDIA_RESEARCH_READ_ONLY.has(command);
        let hash;
        if (idempotencyKey) {
          if (!/^[\w.-]{1,128}$/.test(idempotencyKey)) fail('INVALID_KEY', '请求标识格式不正确。');
          hash = crypto
            .createHash('sha256')
            .update(JSON.stringify({ command, args }))
            .digest('hex');
          const old = this.requestLedger.get(ledgerKey);
          if (old) {
            if (old.hash !== hash)
              fail('IDEMPOTENCY_CONFLICT', '这个请求标识已经用于不同的操作，请更换标识。');
            if (videoGrant && !old.pending) return this.dispatch(command, args, { videoGrant });
            if (CURRENT_READ_PROJECTION.has(command))
              return this.dispatch(command, args, {
                ...context,
                externalAgent,
                internalSkills: assistantOrigin
              });
            if (old.pending)
              fail(
                'REQUEST_UNCERTAIN',
                '上次请求在处理时中断，请先读取项目当前版本，避免重复执行。'
              );
            if (command === 'research.catalog')
              return this.dispatch(command, args, {
                ...context,
                desktopOrigin,
                externalAgent,
                internalSkills: assistantOrigin
              });
            if (old.resultExpired)
              fail(
                'IDEMPOTENCY_RESULT_EXPIRED',
                '此请求已执行，完整回执已移出缓存。请读取当前作品或任务记录；旧标识不会再次执行。'
              );
            if (researchCommand) {
              for (const value of [
                old.result,
                old.result?.snapshot,
                ...(Array.isArray(old.result?.items)
                  ? old.result.items.flatMap((item) => [item, item?.snapshot])
                  : [])
              ])
                assertResearchSourceAvailable(value);
              return this.researchHub.validateReceipt(old.result, command);
            }
            if (MEDIA_RESEARCH_COMMANDS.includes(command))
              return this.mediaResearch.validateReceipt(old.result);
            return command.startsWith('assistant.chat.')
              ? publicManagedRun(old.result)
              : old.result;
          }
          if (ledgerWrite)
            this.requestLedger.put(
              ledgerKey,
              { hash, pending: true, at: new Date().toISOString() },
              args.projectId || args.id
            );
        }
        let result;
        try {
          result = await this.dispatch(command, args, {
            ...context,
            desktopOrigin,
            externalAgent,
            videoGrant,
            internalSkills: assistantOrigin,
            ...(CHAIN_COMMANDS.includes(command)
              ? {
                  chainOrigin: assistantOrigin
                    ? 'assistant'
                    : desktopOrigin
                      ? 'desktop'
                      : 'external'
                }
              : {})
          });
          if (providerPresentation) result = await this.options.publicOperations.providerCatalog(result);
          if (
            /^(?:(?:assistant|generation)\.(?:providers|accounts)\.(?:save|remove|test|addModel)|assistant\.roles\.save|assistant\.team\.models\.set)$/.test(
              command
            )
          ) {
            try {
              this.options.onProvidersChanged?.({ command });
            } catch {}
          }
        } catch (e) {
          if (ledgerWrite) this.requestLedger.delete(ledgerKey);
          throw e;
        }
        if (ledgerWrite) {
          try {
            this.requestLedger.put(
              ledgerKey,
              ['novelcatch.query', 'novelcatch.catalog', 'novelcatch.scan'].includes(command)
                ? { hash, resultExpired: true, at: new Date().toISOString() }
                : { hash, result, at: new Date().toISOString() },
              args.projectId || args.id
            );
            this.requestLedger.prune();
          } catch {
            fail(
              'REQUEST_UNCERTAIN',
              '操作可能已完成，但回执未保存。请读取项目当前状态，勿重复执行。'
            );
          }
        }
        return result;
      };
      return this.options.enforceMembership && requiresCreationPermission(command, args)
        ? this.membership.withCreationPermission(perform, { allowCreditModels: !externalAgent &&
          creditWorkflow(command, args) })
        : perform();
    };
    if (CODEX_DESKTOP_COMMANDS.includes(command))
      return this.executionScope.run({ active: false, modelActor }, run);
    // A vendor CLI may wait on the network. Keep authorization and probe work
    // out of the queue used by navigation, local saves and account changes.
    if (MEDIA_CLI_BACKGROUND_COMMANDS.has(command)) {
      const task = this.executionScope.run({ active: false, modelActor }, async () => {
        const result = await run();
        const current = this.modelActor();
        if (modelActor.id !== current.id || modelActor.epoch !== current.epoch)
          fail('SESSION_CHANGED', '账号已切换，请重新检测当前渠道。');
        return result;
      });
      this.mediaCliTasks.add(task);
      const remove = () => this.mediaCliTasks.delete(task);
      void task.then(remove, remove);
      return task;
    }
    if (providerPresentation) return run();
    if (
      RUNTIME_SELFCHECK_COMMANDS.includes(command) ||
      AGENT_ACCESS_COMMANDS.includes(command) ||
      PRIVATE_WRITING_COMMANDS.includes(command)
    )
      return run();
    if (
      command === 'research.catalog' ||
      (desktopOrigin && !assistantOrigin && (command === 'research.fanqie.rank' || command === 'research.qidian.rank')) ||
      command.startsWith('research.public.') ||
      command.startsWith('research.cloud.') ||
      command.startsWith('research.owner.qimao.') ||
      command.startsWith('research.owner.distribution.') ||
      command.startsWith('novelcatch.')
    )
      return run();
    // Audio owns its cancellable concurrency slots; never block login, cancel, or the UI behind ASR.
    if (VOICE_COMMANDS.includes(command)) {
      const task = run();
      if (['companion.voice.transcribe', 'companion.voice.synthesize'].includes(command)) {
        this.voiceTasks.add(task);
        task.finally(() => this.voiceTasks.delete(task)).catch(() => {});
      }
      return task;
    }
    // Chat progress and artifact views read child records during their parent
    // dispatch. Queueing those reads behind that parent deadlocks the host.
    // Only these side-effect-free reads may re-enter a live host dispatch;
    // background descendants lose this privilege when the parent returns.
    const nestedRead = new Set([
      'project.get',
      'project.context',
      'novel.topic.get',
      'writing.get',
      'writing.artifact',
      'writing.list',
      'longform.get',
      'longform.artifact',
      'longform.list'
    ]);
    if (this.executionScope.getStore()?.active && nestedRead.has(command)) return run();
    const queued = () => {
      const scope = { active: true, modelActor };
      return this.executionScope.run(scope, async () => {
        try {
          return await run();
        } finally {
          scope.active = false;
        }
      });
    };
    const p = this.chain.then(queued, queued);
    this.chain = p.catch(() => {});
    return p;
  }
  async dispatch(command, args, context = {}) {
    if (this.options.enforceMembership &&
        ['assistant.providers.list', 'assistant.team.models.get', 'generation.providers.list', 'generation.video.models'].includes(command))
      await this.membership.verifyModelListing();
    if (command === 'screenplay.document.read')
      return require('./screenplay-document.cjs').readScriptDocument(args);
    if (
      command === 'project.create' &&
      (args.type === 'article' || args.creation?.kind === 'article' || args.kind === 'article')
    )
      fail('WRITING_KIND_RETIRED', '文章创作已移除，已有作品仍可查看与导出。');
    if (VOICE_COMMANDS.includes(command)) return this.companionVoice.dispatch(command, args);
    if (COMPANION_HUB_COMMANDS.includes(command))
      return this.companionMemory.dispatch(command, args);
    if (MEMBERSHIP_COMMANDS.includes(command)) {
      const previous = this.assistant.currentAccountId();
      const previousEpoch = this.membership.sessionEpoch;
      try {
        const result = await this.membership.dispatch(command, args);
        if (
          !this.options.workspace &&
          (command === 'membership.status' || command === 'membership.login') &&
          result.loggedIn &&
          !result.offline &&
          result.user?.permissions?.create === true
        )
          this.executionScope.run({ active: false, modelActor: this.modelActor() }, () =>
            this.generation.resumeVisibleProviderTasks()
          );
        return result;
      } finally {
        this.assistant.permissions?.invalidateOwner();
        if (previous !== this.assistant.currentAccountId()) this.computer?.cancelActive();
        if (
          previous !== this.assistant.currentAccountId() ||
          previousEpoch !== this.membership.sessionEpoch
        ) {
          this.codexAccounts.invalidateSession();
          this.assistant.invalidateProviderSession();
          this.generation.invalidateCliSession();
          this.modelCliSetup.invalidateSession();
          this.mediaResearch?.invalidate?.('账号会话已变更');
        }
      }
    }
    if (command.startsWith('research.browser.')) {
      if (!this.options.platformBrowser)
        fail('BROWSER_DESKTOP_REQUIRED', '平台登录阅读需要在桌面软件中使用。');
      const method = command.split('.').at(-1);
      return this.options.platformBrowser[method](args);
    }
    if (UPDATE_COMMANDS.includes(command)) return this.updates.dispatch(command, args);
    if (KNOWLEDGE_COMMANDS.includes(command)) return this.knowledge.dispatch(command, args);
    if (CACHE_COMMANDS.includes(command)) return this.maintenance.dispatch(command, args);
    if (command === 'project.purge') return this.trash.purge(args);
    if (command === 'project.trash.cleanup') return (this.trashResult = this.trash.sweep());
    if (command.startsWith('skills.')) {
      await this.skillsReady;
      const result = await this.skills.execute(command, args);
      if (context.internalSkills) return result;
      const summary = ({ id, name, kind, version }) => ({ id, name, kind, version });
      return command === 'skills.list' ? { skills: result.skills.map(summary) } : summary(result);
    }
    if (WRITING_COMMANDS.includes(command)) return this.writing.dispatch(command, args);
    if (DRAFT_COMMANDS.includes(command)) return this.writingDrafts.dispatch(command, args);
    if (VIDEO_DRAFT_COMMANDS.includes(command)) return this.videoEditDrafts.dispatch(command, args);
    if (NOVELCATCH_COMMANDS.includes(command))
      return this.novelcatch.dispatch(command, args, context.signal);
    if (OPERATOR_COMMANDS.includes(command)) return this.operator.dispatch(command, args, context);
    if (TOPIC_COMMANDS.includes(command)) return this.novelTopic.dispatch(command, args);
    if (LIBRARY_COMMANDS.includes(command)) return this.library.dispatch(command, args);
    if (LONGFORM_COMMANDS.includes(command)) return this.longform.dispatch(command, args);
    if (RESEARCH_COMMANDS.includes(command)) return this.research.dispatch(command, args);
    if (
      command === 'research.catalog' &&
      context.desktopOrigin &&
      !context.internalSkills &&
      !context.externalAgent
    ) {
      const catalog = this.researchHub.catalog();
      return this.options.publicOperations?.rankingCatalog?.(catalog) ?? catalog;
    }
    if (HUB_COMMANDS.includes(command)) return this.researchHub.dispatch(command, args);
    if (MEDIA_RESEARCH_COMMANDS.includes(command))
      return this.mediaResearch.dispatch(command, args);
    if (DIGEST_COMMANDS.includes(command)) return this.researchDigest.dispatch(command, args);
    if (CHAIN_COMMANDS.includes(command))
      return this.chainService.dispatch(command, args, {
        ...context,
        origin: context.chainOrigin || 'external'
      });
    if (CANVAS_COMMANDS.includes(command))
      return this.canvas.execute(command, args, { externalAgent: context.externalAgent });
    if (VIDEO_TOOLKIT_COMMANDS.includes(command)) return this.videoToolkit.dispatch(command, args);
    if (JIANYING_COMMANDS.includes(command)) {
      if (command === 'video.jianying.environment')
        return publicEnvironment((this.options.jianyingEnvironment || detectJianyingEnvironment)());
      const session = { token: this.membership.state.token, epoch: this.membership.sessionEpoch };
      const assertCurrent = () => {
        if (this.closing) fail('HOST_CLOSED', '软件正在关闭，已停止剪映草稿操作。');
        if (
          session.token !== this.membership.state.token ||
          session.epoch !== this.membership.sessionEpoch
        )
          fail('SESSION_CHANGED', '登录账号已变化，已停止旧账号的剪映草稿操作。');
        this.membership.assertCurrentAuthorization();
      };
      return this.jianyingDraft.dispatch(
        command,
        command === 'video.jianying.install'
          ? {
              ...args,
              destinationRoot: context.jianyingInstallRoot,
              metadataPath: context.jianyingMetadataPath
            }
          : args,
        { assertCurrent }
      );
    }
    if (SCREENPLAY_COMMANDS.includes(command)) return this.screenplay.dispatch(command, args);
    if (command === 'assistant.accounts.save' || command === 'assistant.providers.save') {
      this.assistant.reloadProviders();
      const { groupProviderAccounts } = require('./provider-accounts.cjs');
      const accounts = groupProviderAccounts(this.assistant.providers.items, {
        readSecret: (p) => this.assistant.secret(p),
        publicProvider: (p) => this.assistant.publicProvider(p)
      });
      const group = accounts.find((a) => a.profileIds.includes(args.id));
      if (group?.profileIds.some((id) => this.writing?.hasActiveProvider(id)))
        fail('PROVIDER_BUSY', '这套模型连接正在执行创作任务，请等待任务结束后修改。');
    }
    if (
      ['assistant.providers.save', 'assistant.providers.remove'].includes(command) &&
      this.writing?.hasActiveProvider(args.id)
    )
      fail('PROVIDER_BUSY', '创作任务正在使用该模型，请停止或等待后再修改。');
    if (
      ['assistant.providers.save', 'assistant.providers.remove'].includes(command) &&
      this.store.db
        .prepare("SELECT 1 FROM canvas_runs WHERE status IN ('queued','running') LIMIT 1")
        .get()
    )
      fail('PROVIDER_BUSY', '画布文字任务正在使用模型配置，请等待任务结束后再修改。');
    if (command === 'generation.start' && args.kind === 'image') {
      const requestId = args.requestId || args.requestKey;
      if (
        isManualScreenplayImage(requestId) &&
        typeof args.projectId === 'string' &&
        this.screenplay.auto.hasActive(args.projectId) &&
        !this.generation.tasks.items.some(
          (task) => task.projectId === args.projectId && task.requestId === requestId
        )
      )
        fail(
          'screenplay_auto_manual_image_busy',
          '当前作品正在全自动制作。请暂停后再提交新手动图片任务，已有任务仍可查看。'
        );
    }
    if (command === 'generation.video.execute') {
      const grant = context.videoGrant;
      if (!grant) fail('VIDEO_DELEGATION_REQUIRED', '视频任务缺少当前会话的生成授权。');
      const { projectId, shotIds, maxCanvasCredits, ...spec } = args;
      this.generation.validateDelegatedVideoArgs(spec, shotIds);
      if (grant.requiresCreditLimit || grant.quoteOnly) {
        const provider = this.generation.taskProvider(spec.providerId, 'video', spec.model);
        if (provider.cliChannelId !== 'jimeng-canvas') {
          if (grant.quoteOnly)
            fail('VIDEO_DELEGATION_REQUIRED', '当前渠道需要在助手会话中批准后才能提交视频。');
          fail(
            'VIDEO_CREDIT_LIMIT_UNAVAILABLE',
            '当前渠道暂未接入用户指定的积分上限，视频尚未提交。'
          );
        }
      }
      if (shotIds !== undefined) {
        const batch = await this.screenplay.dispatch(
          'screenplay.video.start',
          { projectId, shotIds, ...spec },
          grant
        );
        return { projectId, batch };
      }
      const task = this.generation.startDelegatedVideo({ projectId, ...spec }, grant);
      return { projectId, task };
    }
    if (command.startsWith('generation.')) return this.generation.dispatch(command, args);
    if (MODEL_CLI_SETUP_COMMANDS.includes(command))
      return this.modelCliSetup.dispatch(command, args, () => {
        const actor = this.executionScope.getStore()?.modelActor;
        const current = this.modelActor();
        if (actor && (actor.id !== current.id || actor.epoch !== current.epoch))
          fail('SESSION_CHANGED', '账号已切换，请在当前窗口重新打开官方说明。');
        this.options.workspace?.assertCurrent();
        if (this.closing || this.installingUpdate)
          fail('HOST_CLOSED', '软件正在关闭，请重新打开后查看官方说明。');
        context.assertDesktopCurrent?.();
      });
    if (CODEX_ACCOUNT_COMMANDS.includes(command)) return this.codexAccounts.dispatch(command, args);
    if (command === 'cli.text.probe') return this.codexAccounts.status();
    if (command === 'cli.text.sample') return this.assistant.testLocalCliDialogue(args);
    if (command.startsWith('cli.')) return this.generation.dispatch(command, args);
    if (command === 'project.delete') {
      if (args.projectId && args.id && args.projectId !== args.id)
        fail('PROJECT_SCOPE', '作品 ID 不一致，请重新选择作品。');
      const id = args.projectId || args.id;
      args = { ...args, projectId: id };
      await this.store.dispatch('project.get', { id });
      // Store handles running external requests with the existing project_busy response.
      if (this.trash.busy(id, { includeExternalRequests: false }))
        fail('PROJECT_BUSY', '这个作品还有任务正在处理，请先完成或停止后再删除。');
      const deleted = await this.store.dispatch(command, args);
      const view = this.read('view.json', {});
      if (view.projectId === id)
        this.write('view.json', { ...view, projectId: '', route: 'projects' });
      return deleted;
    }
    if (command.startsWith('assistant.')) return this.assistant.dispatch(command, args);
    if (command === 'agent.catalog')
      return {
        ...getReleaseInfo(),
        commands: COMMANDS.filter(
          (name) =>
            !AGENT_ACCESS_COMMANDS.includes(name) &&
            !RUNTIME_SELFCHECK_COMMANDS.includes(name) &&
            !JIANYING_COMMANDS.includes(name) &&
            !VIDEO_DRAFT_COMMANDS.includes(name) &&
            (!context.externalAgent || !desktopAgentSurface(name)) &&
            name !== 'skills.read'
        ),
        membershipPolicy: membershipPolicy(),
        protocol: 'POST /api/command · Bearer token · Idempotency-Key',
        rules: [
          '读取项目后携带 expectedRevision 修改',
          '候选结果须 request.adopt 采用，不能冒充用户批准',
          '独立连接启用视频生成后，可用 generation.video.models 选择已配置的视频模型，再用 generation.video.execute 启动并将成片保存到作品',
          '外部 Agent 接口不提供 shell 或任意代码执行；桌面内置助手的电脑工具遵循当前账号审批，外部接口不能代批准',
          '不同生产体系的凭据及正文保持隔离',
          '未开通仅可浏览已有本地内容；图片任务的主动刷新要求有效会员'
        ],
        contract: context.externalAgent
          ? '外部 Agent 只使用当前命令目录中的操作。更新作品须传 expectedRevision，写请求须有 Idempotency-Key。候选经用户授权后采用。'
          : fs.readFileSync(path.join(__dirname, 'agent-contract.md'), 'utf8')
      };
    if (command === 'app.state') {
      const s = await this.store.dispatch(command, args);
      return {
        ...s,
        catalog: {
          ...s.catalog,
          projectTypes: s.catalog.projectTypes.filter((type) => type !== 'article'),
          commands: COMMANDS.filter((name) => name !== 'skills.read'),
          capabilities: { ...s.catalog.capabilities, membership: true }
        },
        membershipPolicy: membershipPolicy(),
        ...getReleaseInfo(),
        homeAnnouncements: this.options.publicOperations?.notices() ?? unavailableHomeAnnouncements(),
        trashCleanup: this.trashResult,
        jobs: [],
        generation: await this.generation.dispatch('generation.list', {}),
        view: publicView(
          this.read('view.json', { projectId: '', route: 'home' }),
          this.videoWorkspaceAccountId(),
          new Set(s.projects.map((entry) => entry.id))
        )
      };
    }
    if (command === 'view.save') {
      const routes = [
        'manual',
        'membership',
        'novel-rankings',
        'hot-rankings',
        'volumeOutline',
        'chapterOutline',
        'novel-start',
        'long-start',
        'short-start',
        'interactive-story',
        'interactive-script',
        'interactive-production',
        'interactive-edit',
        'comic-start',
        'script-start',
        'video-start',
        'video-edit-start',
        'video-workspace',
        'video-canvas',
        'video-edit',
        'video-external',
        'video-plan',
        'video-batch',
        'video-jianying',
        'text-start',
        'overview',
        'long-workbench',
        'integrations',
        'home',
        'projects',
        'foundation',
        'research',
        'dissection',
        'topic',
        'outline',
        'novel',
        'article',
        'script',
        'shots',
        'characters',
        'assets',
        'dissections',
        'canvas',
        'agent',
        'review',
        'exports',
        'settings',
        'prompts',
        'voice',
        'publish',
        'retrospective'
      ];
      if (!routes.includes(args.route)) fail('INVALID_ROUTE', '未知工作区');
      const accountId = this.videoWorkspaceAccountId();
      if (
        (Object.hasOwn(args, 'accountId') || args.videoTool !== undefined) &&
        args.accountId !== accountId
      )
        fail('SESSION_CHANGED', '登录账号已变化，未保存旧窗口的工作区选项。');
      if (args.projectId) {
        const work = await this.store.dispatch('project.get', { id: args.projectId });
        if (args.videoTool !== undefined && !['bundle', 'video', 'script'].includes(work.type))
          fail('INVALID_VIDEO_WORKSPACE', '请选择能够剪辑视频的作品。');
      }
      if (accountId !== this.videoWorkspaceAccountId())
        fail('SESSION_CHANGED', '登录账号已变化，未保存旧窗口的工作区选项。');
      const view = saveView(this.read('view.json', {}), args, accountId);
      this.write('view.json', view);
      return publicView(
        view,
        accountId,
        new Set(this.store._projectList().map((entry) => entry.id))
      );
    }
    if (command === 'asset.import') {
      if (typeof args.sourcePath !== 'string' || !path.isAbsolute(args.sourcePath))
        fail('INVALID_PATH', '导入素材需要完整本地路径。');
      return this.store.importAssetAsync(args.projectId, args.sourcePath, args.expectedRevision, {
        ...(context.externalAgent ? { protectedSourceRoots: this.externalImportRoots() } : {}),
        beforeCommit: () => {
          if (this.closing) fail('HOST_CLOSED', '软件正在关闭，已取消素材导入。');
          this.membership.assertCurrentAuthorization();
          if (context.agentAuthorization) {
            const { secret, key } = context.agentAuthorization;
            this.agentAccess.authorize(secret, command, args, key, false);
          }
        }
      });
    }
    if (command === 'project.timeline.save') return this.store.dispatch('timeline.save', args);
    if (command === 'character.voice.import') {
      if (typeof args.sourcePath !== 'string' || !path.isAbsolute(args.sourcePath))
        fail('INVALID_PATH', '导入角色音色需要完整本地路径。');
      return this.store.importCharacterVoiceAsync(
        args.projectId,
        args.characterId,
        args.sourcePath,
        args.expectedRevision,
        {
          ...(context.externalAgent ? { protectedSourceRoots: this.externalImportRoots() } : {}),
          beforeCommit: () => {
            if (this.closing) fail('HOST_CLOSED', '软件正在关闭，已取消音色导入。');
            this.membership.assertCurrentAuthorization();
          }
        }
      );
    }
    if (command === 'project.import' || command === 'project.export') {
      const beforeCommit = () => {
        if (this.closing) fail('HOST_CLOSED', '软件正在关闭，已取消项目包操作。');
        this.membership.assertCurrentAuthorization();
      };
      if (command === 'project.import') {
        if (typeof args.sourcePath !== 'string' || !path.isAbsolute(args.sourcePath))
          fail('INVALID_PATH', '导入项目包需要完整本地路径。');
        return this.store.importProject(args.sourcePath, { beforeCommit });
      }
      // Store owns exclusive output creation and failure cleanup. An extra
      // per-request directory would survive failed or subsequently purged exports.
      const out = path.join(this.dataDir, 'exports');
      return this.store.exportProject(
        args.projectId,
        args.format === 'bundle' || !args.format ? 'json' : args.format,
        out,
        { beforeCommit }
      );
    }
    return this.store.dispatch(command, args);
  }
  externalImportRoots() {
    const source = path.resolve(__dirname, '..', '..');
    return [
      ...new Set([
        this.dataDir,
        this.options.settingsDataDir || this.dataDir,
        path.basename(source) === 'app.asar' ? path.dirname(process.execPath) : source
      ])
    ];
  }
  cacheRuntimeState() {
    const services = [this.generation, this.writing, this.canvas];
    const known = !this.closing && services.every((s) => s?.workers instanceof Map);
    const pendingLocalSave = services.some(
      (s) => typeof s?.hasPendingLocalSave === 'function' && s.hasPendingLocalSave() === true
    );
    const activePaths = [];
    let mediaBusy =
      !known ||
      pendingLocalSave ||
      this.voiceTasks?.size > 0 ||
      this.companionVoice?.controllers?.size > 0 ||
      services.some((s) => s?.workers?.size > 0 || s?.controllers?.size > 0);
    if (
      this.library?.jobs?.size ||
      this.assistant?.controllers?.size ||
      this.assistant?.canvasCalls?.size ||
      this.assistant?.visionCalls?.size ||
      this.researchDigest?.controllers?.size ||
      this.researchDigest?.tasks?.size ||
      this.novelcatch?.tasks?.size ||
      this.novelTopic?.tasks?.size ||
      this.researchHub?.active?.size ||
      this.researchHub?.busy?.size ||
      this.researchHub?.watchBusy?.size ||
      this.screenplay?.workers?.size ||
      this.screenplay?.auto?.workers?.size ||
      this.screenplay?.guide?.workers?.size ||
      this.screenplay?.video?.assembly?.workers?.size ||
      this.jianyingDraft?.workers?.size ||
      this.jianyingDraft?.installing?.size ||
      this.mediaResearch?.active?.size
    )
      mediaBusy = true;
    for (const task of this.generation?.tasks?.items || [])
      if (
        (task.kind === 'image' ||
          (task.kind === 'video' && task.videoWorkflow === 'screenplay-v1')) &&
        ![
          'complete',
          'completed',
          'failed',
          'cancelled',
          'interrupted',
          'submission_unknown'
        ].includes(task.status)
      ) {
        mediaBusy = true;
        for (const key of ['outputPath', 'tempPath'])
          if (typeof task[key] === 'string' && path.isAbsolute(task[key]))
            activePaths.push(task[key]);
      }
    return { known, mediaBusy, pendingLocalSave, activePaths: [...new Set(activePaths)] };
  }
  prepareUpdateInstall(expected) {
    // Join the command queue before checking busy state. The lock remains held
    // during asynchronous hashing and shutdown so no new paid task can start
    // between validation and closing the application.
    const run = async () => {
      if (this.closing) fail('HOST_CLOSED', '软件正在关闭。');
      if (this.installingUpdate) fail('UPDATE_INSTALLING', '正在准备安装更新。');
      const busy = this.cacheRuntimeState();
      if (busy.pendingLocalSave)
        fail('UPDATE_UNSAVED_TASK', '任务记录尚未可靠保存，请先重试本机保存，再安装更新。');
      if (!busy.known || busy.mediaBusy)
        fail('UPDATE_TASK_BUSY', '请先等待正在进行的任务结束，再安装更新。');
      this.installingUpdate = true;
      try {
        const installer = await this.updates.prepareInstall(expected);
        const latest = this.cacheRuntimeState();
        if (latest.pendingLocalSave)
          fail('UPDATE_UNSAVED_TASK', '校验期间有任务记录保存失败，请先完成本机保存，再安装更新。');
        if (!latest.known || latest.mediaBusy)
          fail('UPDATE_TASK_BUSY', '校验期间有后台任务开始，请等待任务结束后再安装。');
        return installer;
      } catch (e) {
        this.installingUpdate = false;
        throw e;
      }
    };
    const task = this.chain.then(run, run);
    this.chain = task.catch(() => {});
    return task;
  }
  resumeWorkspaceProviderTasks() {
    if (
      this.options.workspace?.accountId() &&
      this.membership.state.user?.permissions?.create === true
    )
      this.executionScope.run({ active: false, modelActor: this.modelActor() }, () =>
        this.generation.resumeVisibleProviderTasks()
      );
  }
  close() {
    Promise.resolve(this.companionVoice?.dispatch('companion.voice.cancel', {})).catch(() => {});
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    clearInterval(this.trashTimer);
    // Establish the shared promise before any service can throw or reenter.
    // One failed checkpoint must not bypass cancellation and SQLite shutdown.
    this.closePromise = Promise.resolve().then(async () => {
      const errors = [],
        pending = [];
      const attempt = (fn) => {
        try {
          const p = Promise.resolve(fn()).catch((e) => {
            errors.push(e);
          });
          pending.push(p);
          return p;
        } catch (e) {
          errors.push(e);
          return Promise.resolve();
        }
      };
      await attempt(() => this.mediaResearch?.close?.());
      const services = [
        this.runtimeSelfcheck,
        this.modelCliSetup,
        this.codexAccounts,
        this.companionVoice,
        this.videoToolkit,
        this.jianyingDraft,
        this.updates,
        this.transcription,
        this.researchMedia,
        this.researchDigest,
        this.novelcatch,
        this.novelTopic,
        this.operator,
        this.researchTitleTranslator,
        this.writingResearch,
        this.researchHub,
        this.writing,
        this.generation,
        this.library,
        this.assistant,
        this.computer,
        this.canvas,
        this.screenplay
      ];
      for (const service of services) attempt(() => service?.close?.());
      await attempt(() => this.chain);
      // All background writes must settle before SQLite is closed.
      for (const service of services) attempt(() => service?.close?.());
      for (const service of services) attempt(() => service?.idle?.());
      await Promise.allSettled([...(this.voiceTasks || []), ...(this.mediaCliTasks || [])]);
      await Promise.all(pending);
      await attempt(() => this.store.close?.());
      if (errors.length)
        throw new AggregateError(errors, '软件关闭时部分记录保存失败，后台收尾已执行。');
    });
    return this.closePromise;
  }
}
module.exports = { StudioHost, COMMANDS, fail };
