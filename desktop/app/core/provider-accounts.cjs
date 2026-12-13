'use strict';
const crypto = require('node:crypto');

// Group by the authenticated connection, never by a display name or an
// encrypted blob (DPAPI may produce different ciphertext for the same key).
// The credential-derived identity exists only in memory and is never returned.
function groupProviderAccounts(
  items,
  { readSecret, publicProvider = (x) => ({ ...x, secret: undefined }) } = {}
) {
  const groups = new Map();
  for (const p of items) {
    let identity;
    try {
      const key = readSecret(p);
      identity = crypto
        .createHash('sha256')
        .update(
          JSON.stringify([
            p.vendorId,
            p.protocol,
            p.baseUrl.replace(/\/$/, ''),
            p.kind || 'text',
            key,
            p.workflowId || '',
            p.workflowTemplate || null
          ])
        )
        .digest('hex');
    } catch {
      identity = 'unreadable:' + p.id;
    }
    if (!groups.has(identity)) groups.set(identity, []);
    groups.get(identity).push(p);
  }
  return [...groups.values()].map((members) => {
    const primary =
      members.find((p) => p.accountPrimaryId === p.id) ||
      members.find((p) => publicProvider(p).isDefault) ||
      members[0];
    const profiles = members.map(publicProvider);
    const models = [
      ...new Map(
        members
          .flatMap((p) => [{ id: p.model, name: p.model }, ...(p.availableModels || [])])
          .filter((m) => m?.id)
          .map((m) => [m.id, { id: m.id, name: m.name || m.id }])
      ).values()
    ];
    return {
      id: primary.id,
      vendorId: primary.vendorId,
      protocol: primary.protocol,
      baseUrl: primary.baseUrl,
      kind: primary.kind || 'text',
      name: primary.accountName || '',
      primary: publicProvider(primary),
      profileIds: members.map((p) => p.id),
      profiles,
      models
    };
  });
}
function normalizeAccountModels(value) {
  if (!Array.isArray(value) || value.length > 5000)
    throw Object.assign(new Error('模型列表格式无效或过大。'), { code: 'INVALID_MODELS' });
  const unique = new Map();
  for (const item of value) {
    const id = typeof item === 'string' ? item : item?.id;
    if (
      typeof id !== 'string' ||
      !/^[A-Za-z0-9_][A-Za-z0-9_./:-]{0,299}$/.test(id) ||
      id.includes('..') ||
      id.includes('://')
    )
      throw Object.assign(new Error('模型列表包含无效型号。'), { code: 'INVALID_MODELS' });
    unique.set(id, { id, name: typeof item?.name === 'string' ? item.name.slice(0, 300) : id });
  }
  return [...unique.values()];
}
module.exports = { groupProviderAccounts, normalizeAccountModels };
