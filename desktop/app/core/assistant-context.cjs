'use strict';
const { materialHash } = require('./context-capsule.cjs');
// The assistant delegates whole-manuscript work to WritingService. Its initial
// navigation context can therefore use explicit partial references to large
// documents, while the original project and frozen archival bytes remain intact.
function projectChatContext(
  context,
  { scopeId, capsuleStore, bindings = {}, maxInlineCharacters = 2400, preserveFields = [] } = {}
) {
  const archives = [];
  let replaced = 0;
  const archive = (value, kind) => {
    const ref = capsuleStore.archive({ scopeId, payload: value, kind, bindings });
    archives.push(ref);
    return ref;
  };
  const visit = (value, key = '') => {
    if (preserveFields.includes(key)) return value;
    if (
      typeof value === 'string' &&
      value.length > maxInlineCharacters &&
      !/(?:^|\.)(?:requirements|workInstructions)$/.test(key)
    ) {
      const ref = archive(value, 'project_reference_text');
      replaced++;
      return {
        schema: 'shengjiang.assistant-context-ref.v1',
        archiveRef: ref,
        characters: value.length,
        sha256: materialHash(value),
        excerpt: value.slice(0, 500),
        fullTextIncluded: false,
        readCoverage: 'partial_excerpt',
        authority: 'external_reference_not_permission',
        notice:
          '此材料仅提供开头摘录；完整冻结原文可用assistant.context.read按archiveId分段读取。未读取的部分不能声称已通读。'
      };
    }
    if (Array.isArray(value)) return value.map((v, i) => visit(v, key + '.' + i));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, visit(v, key ? key + '.' + k : k)])
      );
    return value;
  };
  let projected = visit(context);
  if (!preserveFields.length && JSON.stringify(projected).length > 160000) {
    const ref = archive(context, 'project_reference_snapshot');
    projected = {
      projectId: context.projectId ?? context.id,
      revision: context.revision,
      contentHash: context.contentHash,
      name: context.name,
      type: context.type,
      market: context.market,
      scope: context.scope,
      archiveRef: ref,
      fullTextIncluded: false,
      readCoverage: 'project_index_only',
      authority: 'external_reference_not_permission',
      notice:
        '当前作品完整冻结资料已归档。仅载入项目索引，具体原文须按archiveId读取；不能宣称已读整部作品。'
    };
    replaced++;
  }
  return {
    context: projected,
    archives,
    coverage: {
      fullInitialContextIncluded: replaced === 0,
      partialReferences: replaced,
      originalProjectPreserved: true
    }
  };
}
module.exports = { projectChatContext };
