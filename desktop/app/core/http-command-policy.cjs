'use strict';
const { SCREENPLAY_READ_ONLY } = require('./screenplay-service.cjs');
const { READ_ONLY: CHAIN_READ_ONLY } = require('./chain-service.cjs');
const { MEDIA_RESEARCH_READ_ONLY } = require('./research-media-workspace.cjs');
const { REFERENCE_READ_ONLY } = require('./research-reference.cjs');

// These commands read existing local state. New commands require a request key
// until their effects have been reviewed; a name such as "get" is not proof.
// This is distinct from membership permissions and Host receipt-cache retention.
const LOCAL_READ_COMMANDS = Object.freeze([
  'app.state',
  'agent.catalog',
  'project.get',
  'project.context',
  'project.workflow',
  'project.history',
  'project.trash.list',
  'request.get',
  'request.list',
  'assistant.providers.catalog',
  'assistant.providers.list',
  'assistant.chat.get',
  'assistant.sessions.list',
  'assistant.sessions.recall',
  'assistant.tasks.artifact',
  'assistant.permissions.get',
  'assistant.approvals.list',
  'assistant.memory.list',
  'assistant.persona.get',
  'assistant.hub.get',
  'assistant.hub.search',
  'assistant.capabilities',
  'generation.providers.catalog',
  'generation.providers.list',
  'generation.video.models',
  'cli.channels.catalog',
  'generation.list',
  'canvas.get',
  'canvas.run.get',
  'canvas.run.list',
  'library.summary',
  'library.assets.list',
  'library.assets.get',
  'library.dissections.list',
  'library.dissections.get',
  'library.dissections.chapter',
  'library.dissections.elements',
  'library.dissections.report',
  'library.dissections.progress',
  ...SCREENPLAY_READ_ONLY,
  'screenplay.document.read',
  ...CHAIN_READ_ONLY,
  ...MEDIA_RESEARCH_READ_ONLY,
  ...REFERENCE_READ_ONLY,
  'skills.list',
  'skills.get',
  'skills.read',
  'writing.catalog',
  'writing.draft.get',
  'video.editDraft.get',
  'novelcatch.status',
  'novel.topic.get',
  'novel.topic.list',
  'writing.get',
  'writing.list',
  'writing.artifact',
  'writing.manuscript',
  'longform.catalog',
  'longform.get',
  'longform.list',
  'longform.artifact',
  'longform.manuscript',
  'research.catalog',
  'research.get',
  'research.list',
  'research.digest.get',
  'research.browser.list',
  'membership.status',
  'membership.admin.users',
  'membership.admin.audit',
  'companion.voice.get',
  'companion.voice.status',
  'maintenance.cache.inspect',
  'update.status'
]);
const localReads = new Set(LOCAL_READ_COMMANDS);

function requiresIdempotencyKey(command, args = {}) {
  if (command === 'generation.get') {
    // Refresh may restart remote polling/download, and retryPersistence writes
    // a failed local receipt. A plain status lookup remains freely repeatable.
    return Boolean(args?.refresh) || Boolean(args && Object.hasOwn(args, 'retryPersistence'));
  }
  if (command === 'screenplay.video.get') return Boolean(args?.refresh);
  return !localReads.has(command);
}

module.exports = { requiresIdempotencyKey, LOCAL_READ_COMMANDS };
