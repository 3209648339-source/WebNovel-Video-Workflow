'use strict';
const { SCREENPLAY_READ_ONLY } = require('./screenplay-service.cjs');
const { READ_ONLY: CHAIN_READ_ONLY } = require('./chain-service.cjs');
const { MEDIA_RESEARCH_READ_ONLY } = require('./research-media-workspace.cjs');
const { REFERENCE_READ_ONLY } = require('./research-reference.cjs');
const { creditModel } = require('./credit-model-client.cjs');

// Free access is deliberately enumerated. A new command is protected until its
// data access and side effects have been reviewed; a name ending in "get" alone
// is not evidence that it is safe. The Host still rejects unknown commands.
const FREE_COMMANDS = new Set([
  'app.state',
  'screenplay.document.read',
  'view.save',
  'agent.catalog',
  'agent.access.status',
  'agent.access.create',
  'agent.access.update',
  'agent.access.rotate',
  'agent.access.revoke',
  'agent.access.settings',
  'runtime.selfcheck.status',
  'runtime.selfcheck.run',
  'runtime.selfcheck.repair',
  'project.get',
  'project.context',
  'project.workflow',
  'project.history',
  'project.trash.list',
  'request.get',
  'request.list',
  'request.cancel',
  'assistant.providers.catalog',
  'assistant.providers.list',
  'assistant.hosted.quota',
  'assistant.chat.get',
  'assistant.chat.cancel',
  'assistant.sessions.list',
  'assistant.sessions.recall',
  'assistant.tasks.artifact',
  'assistant.market.evidence',
  'assistant.permissions.get',
  'assistant.permissions.set',
  'assistant.approvals.list',
  'assistant.memory.list',
  'assistant.plugins.list',
  'assistant.persona.get',
  'assistant.hub.get',
  'assistant.capabilities',
  'companion.voice.get',
  'companion.voice.status',
  'companion.voice.cancel',
  'generation.providers.catalog',
  'generation.providers.list',
  'generation.video.models',
  'cli.channels.catalog',
  'cli.codex.enable',
  'cli.codex.cancel',
  'cli.codex.logout',
  'cli.setup.open',
  'cli.setup.cancel',
  'cli.setup.logout',
  'generation.get',
  'generation.list',
  'generation.cancel',
  'canvas.get',
  'canvas.run.get',
  'canvas.run.list',
  ...SCREENPLAY_READ_ONLY,
  ...CHAIN_READ_ONLY,
  ...MEDIA_RESEARCH_READ_ONLY,
  ...REFERENCE_READ_ONLY,
  'screenplay.run.cancel',
  'screenplay.auto.pause',
  'screenplay.auto.cancel',
  'screenplay.video.cancel',
  'screenplay.video.assembly.cancel',
  'video.jianying.get',
  'video.jianying.list',
  'video.jianying.results',
  'video.jianying.cancel',
  'video.jianying.environment',
  'research.media.job.cancel',
  'skills.list',
  'skills.get',
  'skills.read',
  'writing.catalog',
  'writing.draft.get',
  'writing.draft.save',
  'writing.draft.clear',
  'video.editDraft.get',
  'video.editDraft.save',
  'video.editDraft.clear',
  'novelcatch.status',
  'novel.topic.get',
  'novel.topic.list',
  'novel.topic.cancel',
  'writing.get',
  'writing.list',
  'writing.artifact',
  'writing.manuscript',
  'writing.cancel',
  'longform.catalog',
  'longform.get',
  'longform.list',
  'longform.artifact',
  'longform.manuscript',
  'longform.cancel',
  'research.browser.list',
  'research.catalog',
  'research.public.query',
  'research.public.zonghengPosition',
  'research.public.bookstorePosition',
  'research.public.rankings.cached',
  'research.fanqie.rank',
  'research.qidian.rank',
  'research.public.open',
  'research.get',
  'research.list',
  'research.digest.get',
  'research.digest.cancel',
  'membership.shop.status',
  'membership.shop.redeem',
  'membership.status',
  'membership.register',
  'membership.login',
  'membership.auth.options',
  'membership.auth.code',
  'membership.auth.resetPassword',
  'membership.auth.applyAdminReset',
  'membership.auth.changePassword',
  'membership.auth.verifyEmail',
  'membership.logout',
  'membership.heartbeat',
  'membership.activity',
  'membership.admin.verify',
  'membership.admin.users',
  'membership.admin.update',
  'membership.admin.deviceAuthorization',
  'membership.admin.resetPassword',
  'membership.admin.audit',
  'update.status',
  'update.check',
  'update.download',
  'update.startup',
  'update.defer'
]);

const REFRESH_COMMANDS = ['generation.get', 'screenplay.video.get'];
const LOCAL_SAVE_COMMANDS = {
  'writing.resume': 'retryLocalSave',
  'longform.resume': 'retryLocalSave',
  'generation.get': 'retryPersistence'
};
function isLocalPersistenceSaveRequest(command, args) {
  if (command === 'screenplay.video.retryPersistence')
    return (
      !!args &&
      Object.getPrototypeOf(args) === Object.prototype &&
      Reflect.ownKeys(args).length === 2 &&
      ['projectId', 'batchId'].every((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(args, key);
        return (
          descriptor &&
          Object.hasOwn(descriptor, 'value') &&
          typeof descriptor.value === 'string' &&
          /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(descriptor.value)
        );
      })
    );
  const flag = LOCAL_SAVE_COMMANDS[command];
  if (!flag || !args || typeof args !== 'object' || Array.isArray(args)) return false;
  const fields = ['projectId', 'id', ...(flag === 'retryLocalSave' ? ['requestId'] : []), flag],
    keys = Reflect.ownKeys(args);
  if (
    keys.length !== fields.length ||
    keys.some((key) => typeof key !== 'string' || !fields.includes(key))
  )
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(args);
  if (
    fields.some(
      (key) => !Object.hasOwn(descriptors, key) || !Object.hasOwn(descriptors[key], 'value')
    )
  )
    return false;
  if (descriptors[flag].value !== true) return false;
  return fields
    .filter((key) => key !== flag)
    .every(
      (key) =>
        typeof descriptors[key].value === 'string' &&
        /^[-\w.]{1,100}$/.test(descriptors[key].value) &&
        !['__proto__', 'prototype', 'constructor'].includes(descriptors[key].value)
    );
}
function requiresCreationPermission(command, args = {}) {
  if (
    (command === 'assistant.approvals.respond' && args?.decision === 'deny') ||
    isLocalPersistenceSaveRequest(command, args)
  )
    return false;
  return (
    !FREE_COMMANDS.has(command) ||
    (command === 'cli.codex.enable' && args.enabled === true) ||
    (command === 'cli.setup.open' && args.page === 'device') ||
    (REFRESH_COMMANDS.includes(command) && Boolean(args?.refresh))
  );
}
function creditWorkflow(command, args = {}) {
  if (args.source === 'external' || args.mode === 'external') return false;
  if (command === 'generation.providers.models')
    return !!creditModel(args.providerId || args.id);
  if (command === 'generation.providers.save') return args.isDefault === true &&
    !!creditModel(args.id, args.kind);
  return /^(?:project|canvas|writing|longform|screenplay)\./.test(command) ||
    /^(?:assistant\.(?:roles\.save|team\.models\.(?:set|get)|sessions\.|chat\.)|novel\.topic\.|video\.tools\.)/.test(command) ||
    ['generation.start','generation.get','generation.video.execute','research.digest'].includes(command);
}
function membershipPolicy() {
  return {
    mode: 'local_read_only',
    allowedWithoutMembership: [...FREE_COMMANDS],
    protectedArguments: [
      ...REFRESH_COMMANDS.map((command) => ({
        command,
        argument: 'refresh',
        condition: 'truthy'
      })),
      { command: 'cli.codex.enable', argument: 'enabled', condition: 'truthy' },
      { command: 'cli.setup.open', argument: 'page', condition: 'equals', value: 'device' }
    ],
    localSaveOnlyCommands: Object.entries(LOCAL_SAVE_COMMANDS).map(([command, argument]) => ({
      command,
      argument,
      condition: 'exact_local_save_request_only',
      modelCallsAllowed: false
    }))
  };
}

// A workflow can outlive its starting permission. Revalidate each model call
// and each new media submission. Receiving an already-paid result is allowed,
// so revocation cannot silently destroy a user's existing paid output.
function installMembershipGuards(host) {
  const protect = (service, method, { verifyAfter = false, cleanupResult = false } = {}) => {
    const original = service?.[method];
    if (typeof original !== 'function') return;
    service[method] = async function (...args) {
      let result;
      const operation = async () => {
        result = await original.apply(this, args);
        return result;
      };
      if (host.membership.withCreationPermission) {
        try {
          return await host.membership.withCreationPermission(operation, { verifyAfter, allowCreditModels: false });
        } catch (error) {
          if (cleanupResult) await result?.cleanup?.();
          throw error;
        }
      }
      await host.membership.assertCreationAllowed();
      return operation();
    };
  };
  const isCardProvider = (p, kind) => p?.creditModel === true && p.vendorId === 'moli-credit' &&
    typeof p.model === 'string' && creditModel(p.id, kind)?.id === p.model;
  const originalCall = host.assistant.call;
  host.assistant.call = async function (...args) {
    if (host.membership.withCreationPermission)
      return host.membership.withCreationPermission(() => originalCall.apply(this, args), { allowCreditModels: isCardProvider(args[0], 'text') });
    await host.membership.assertCreationAllowed();
    return originalCall.apply(this, args);
  };
  const originalBuild = host.generation.buildRequest;
  host.generation.buildRequest = async function (...args) {
    if (host.membership.withCreationPermission)
      return host.membership.withCreationPermission(() => originalBuild.apply(this, args), { allowCreditModels: isCardProvider(args[1], args[0]?.kind) });
    await host.membership.assertCreationAllowed();
    return originalBuild.apply(this, args);
  };
  // Reference probing and preparation may await I/O. Permission at the start
  // of preparation cannot authorize a new paid submission after revocation.
  const originalBeforeSubmit = host.generation.beforeSubmit;
  host.generation.beforeSubmit = async function (...args) {
    if (host.membership.withCreationPermission)
      return host.membership.withCreationPermission(() => originalBeforeSubmit?.apply(this, args), { allowCreditModels: isCardProvider(args[1], args[0]?.kind) });
    await host.membership.assertCreationAllowed();
    return originalBeforeSubmit?.apply(this, args);
  };
  protect(host.generation, 'prepareCanvasQuote');
  // Internal workflow reads do not enter Host.execute.
  // Check before cache access and every new transport hop, and again after I/O.
  for (const method of ['query', 'fetcher', 'browserFetcher', 'searcher', 'ranker'])
    protect(host.researchHub, method, { verifyAfter: true });
  for (const method of ['read', 'download', 'browserReader', 'browserFetcher'])
    protect(host.research, method, { verifyAfter: true });
  protect(host.researchMedia, 'read', { verifyAfter: true, cleanupResult: true });
  protect(host.researchMedia, 'download', { verifyAfter: true });
  protect(host.novelcatch, 'query', { verifyAfter: true });
  if (host.researchHub) {
    const save = host.researchHub.saveSnapshot;
    host.researchHub.saveSnapshot = function (...args) {
      host.membership.assertCurrentAuthorization?.();
      return save.apply(this, args);
    };
  }
}

module.exports = {
  creditWorkflow,
  requiresCreationPermission,
  membershipPolicy,
  installMembershipGuards,
  isLocalPersistenceSaveRequest
};
