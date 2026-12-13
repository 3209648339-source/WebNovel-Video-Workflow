'use strict';

const { rankingBoards } = require('./research-ranking.cjs');

const knownIds = Object.values(rankingBoards()).flat().map(({ id }) => id);
const invisibleText = /[\p{Cc}\p{Cf}<>]/u;

function displayText(value, maxLength) {
  if (typeof value !== 'string' || invisibleText.test(value)) return;
  const text = value.trim();
  if (text && text.length <= maxLength && text !== 'inherit') return text;
}

function normalizeRankingPresentation(data) {
  const map = data?.rankingPresentation;
  if (data?.schemaVersion !== 1 || !map || typeof map !== 'object' || Array.isArray(map))
    throw new Error('Invalid ranking presentation');
  return Object.fromEntries(knownIds.flatMap((id) => {
    if (!Object.hasOwn(map, id)) return [];
    const item = map[id];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const title = displayText(item.title, 32);
    const description = displayText(item.description, 120);
    const visible = typeof item.visible === 'boolean' ? item.visible : undefined;
    return title || description || visible !== undefined ? [[id, { title, description, visible }]] : [];
  }));
}

function createManagedRankingPresentation({ read, now = Date.now }) {
  let latest = {};
  let pending;
  let nextAttempt = 0;

  function refresh() {
    if (!pending && now() >= nextAttempt) {
      pending = read()
        .then((data) => {
          latest = normalizeRankingPresentation(data);
          nextAttempt = now() + 60_000;
          return latest;
        })
        .catch(() => {
          nextAttempt = now() + 5_000;
          return latest;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending ?? Promise.resolve(latest);
  }

  return async function rankingCatalog(catalog) {
    const presentation = await refresh();
    if (!Object.keys(presentation).length) return catalog;
    const rankings = Object.fromEntries(Object.entries(catalog.rankings).map(([kind, boards]) => [
      kind,
      boards.flatMap((board) => {
        const entry = presentation[board.id];
        if (entry?.visible === false) return [];
        if (!entry) return [board];
        return [{
          ...board,
          ...(entry.title ? { name: entry.title } : {}),
          ...(entry.description ? { description: entry.description } : {})
        }];
      })
    ]));
    return { ...catalog, rankings };
  };
}

module.exports = { createManagedRankingPresentation };
