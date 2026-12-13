'use strict';

const FIELDS = new Set([
  'platform',
  'workId',
  'title',
  'channel',
  'appId',
  'appName',
  'accountId',
  'board',
  'date',
  'rank',
  'sourceUpdatedAt'
]);

function invalid(field) {
  throw Object.assign(new TypeError('分销榜记录字段无效：' + field), {
    code: 'DISTRIBUTION_OBSERVATION_INVALID'
  });
}

function exactString(value, field, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    invalid(field);
  return value;
}

function optionalString(value, field, max) {
  return value == null ? null : exactString(value, field, max);
}

function observation(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) invalid('observation');
  if (Object.keys(row).some((field) => !FIELDS.has(field))) invalid('fields');
  const { platform, workId, date, rank } = row;
  if (typeof platform !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(platform)) invalid('platform');
  if (exactString(workId, 'workId', 200) !== workId.trim()) invalid('workId');
  if (date !== null) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) invalid('date');
    const time = Date.parse(date);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date)
      invalid('date');
  }
  if (rank !== null && (!Number.isSafeInteger(rank) || rank < 1)) invalid('rank');
  return {
    platform,
    workId,
    title: exactString(row.title, 'title', 1024),
    channel: optionalString(row.channel, 'channel', 160),
    appId: optionalString(row.appId, 'appId', 200),
    appName: optionalString(row.appName, 'appName', 160),
    accountId: optionalString(row.accountId, 'accountId', 200),
    board: exactString(row.board, 'board', 160),
    date,
    rank,
    sourceUpdatedAt: optionalString(row.sourceUpdatedAt, 'sourceUpdatedAt', 100)
  };
}

function indexDistributionRankings(observations) {
  if (!Array.isArray(observations)) invalid('observations');
  const byWork = new Map();
  const byTitle = new Map();
  for (const row of observations) {
    const { platform, workId, ...occurrence } = observation(row);
    const identity = JSON.stringify([platform, workId]);
    if (!byWork.has(identity))
      byWork.set(identity, { platform, workId, titles: new Set(), occurrences: new Map() });
    const work = byWork.get(identity);
    const occurrenceKey = JSON.stringify(occurrence);
    if (work.occurrences.has(occurrenceKey)) continue;
    work.occurrences.set(occurrenceKey, occurrence);
    work.titles.add(occurrence.title);

    const title = occurrence.title.trim().normalize('NFC');
    if (!byTitle.has(title)) byTitle.set(title, new Map());
    byTitle.get(title).set(identity, { platform, workId });
  }
  return {
    works: [...byWork.values()].map(({ platform, workId, titles, occurrences }) => ({
      platform,
      workId,
      titles: [...titles],
      occurrences: [...occurrences.values()]
    })),
    sameTitleCandidates: [...byTitle]
      .filter(([, identities]) => identities.size > 1)
      .map(([title, identities]) => ({ title, identities: [...identities.values()] }))
  };
}

module.exports = { indexDistributionRankings };
