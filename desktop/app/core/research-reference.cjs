'use strict';

const { randomUUID } = require('node:crypto');
const { publicUrl } = require('./research-transport.cjs');

const REFERENCE_READ_ONLY = ['research.reference.resolve', 'research.reference.list'];
const REFERENCE_COMMANDS = [
  ...REFERENCE_READ_ONLY,
  'research.reference.save',
  'research.reference.remove'
];
const LINK_PREFIX = 'reignix://reference/';
const LINK_PATTERN = /^reignix:\/\/reference\/([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i;
const PROJECT_REFERENCE_LIMIT = 100;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function sourceKey(snapshot, item) {
  return JSON.stringify([snapshot.kind, snapshot.resolvedSourceId || snapshot.sourceId, item.id]);
}

function sourceUrl(value) {
  if (!value) return '';
  try {
    return publicUrl(value).href;
  } catch {
    return '';
  }
}

class ResearchReferences {
  constructor(hub) {
    this.hub = hub;
    this.db = hub.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS research_references (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      source_key TEXT NOT NULL,
      json TEXT NOT NULL,
      UNIQUE(owner, source_key)
    );
    CREATE INDEX IF NOT EXISTS research_reference_work ON research_references (
      owner, json_extract(json, '$.target.projectId'), json_extract(json, '$.assignedAt') DESC
    )`);
  }

  snapshot(id, owner) {
    let value;
    try {
      value = this.hub.getPublicSnapshot(id);
    } catch (error) {
      if (error.code !== 'RESEARCH_NOT_FOUND') throw error;
      value = this.hub.getSnapshot(id);
    }
    if (value.mode !== 'ranking' || (!value.publicPreview && value.ownerAccountId !== owner))
      fail('RESEARCH_NOT_FOUND', '请从当前账号的榜单中选择参考。');
    return value;
  }

  target(args) {
    if (!args || !['short', 'long'].includes(args.kind))
      fail('RESEARCH_ARGUMENT', '请选择短篇小说或长篇小说。');
    const { kind, projectId } = args;
    if (kind === 'short' && projectId === 'short-draft') return { kind, projectId };
    if (typeof projectId !== 'string' || !projectId || projectId.length > 100)
      fail('RESEARCH_ARGUMENT', '请选择作品。');
    const project = this.hub.store?.dispatch('project.get', { id: projectId });
    if (!project || project.creation?.kind !== kind)
      fail('RESEARCH_ARGUMENT', '请选择对应类型的作品。');
    const target = { kind, projectId, projectName: project.name };
    if (kind === 'long') {
      const eventTitle = typeof args.eventTitle === 'string' ? args.eventTitle.trim() : '';
      if (!eventTitle || eventTitle.length > 160 || /[\r\n\0]/.test(eventTitle))
        fail('RESEARCH_ARGUMENT', '请填写要选入的具体事件，最多 160 字。');
      target.eventTitle = eventTitle;
    }
    return target;
  }

  list(args) {
    const keys = Object.keys(args);
    const [key] = keys;
    if (keys.length !== 1 || !['snapshotId', 'projectId'].includes(key))
      fail('RESEARCH_ARGUMENT', '请选择一个榜单快照或一个作品。');
    const id = args[key];
    if (typeof id !== 'string' || !id || id.length > 100 || /[\r\n\0]/.test(id) || id.trim() !== id)
      fail('RESEARCH_ARGUMENT', '请选择有效的榜单快照或作品。');
    const owner = this.hub.account(false);
    if (key === 'projectId') return this.listProject(id, owner);
    return owner ? this.listSnapshot(id, owner) : { items: [] };
  }

  listProject(projectId, owner) {
    if (projectId === 'short-draft') fail('RESEARCH_ARGUMENT', '请选择已创建的作品。');
    if (!owner) return { items: [], hasMore: false };
    if (!this.hub.store?.dispatch('project.get', { id: projectId }))
      fail('RESEARCH_NOT_FOUND', '该作品不存在。');
    const rows = this.db
      .prepare(
        `SELECT json FROM research_references
      WHERE owner=? AND json_extract(json, '$.target.projectId')=?
      ORDER BY json_extract(json, '$.assignedAt') DESC, rowid DESC LIMIT ?`
      )
      .all(owner, projectId, PROJECT_REFERENCE_LIMIT + 1);
    return {
      items: rows.slice(0, PROJECT_REFERENCE_LIMIT).map((row) => JSON.parse(row.json)),
      hasMore: rows.length > PROJECT_REFERENCE_LIMIT
    };
  }

  listSnapshot(snapshotId, owner) {
    const snapshot = this.snapshot(snapshotId, owner);
    const keys = new Map(snapshot.items.map((item) => [sourceKey(snapshot, item), item.id]));
    if (!keys.size) return { items: [] };
    const rows = this.db
      .prepare(
        `SELECT source_key, json FROM research_references WHERE owner=? AND source_key IN (${Array.from(keys, () => '?').join(',')})`
      )
      .all(owner, ...keys.keys());
    return {
      items: rows.flatMap((row) => {
        const record = JSON.parse(row.json);
        return record.target
          ? [{ itemId: keys.get(row.source_key), link: record.link, target: record.target }]
          : [];
      })
    };
  }

  save({ snapshotId, itemId, target }) {
    const owner = this.hub.account();
    const snapshot = this.snapshot(snapshotId, owner);
    const item = snapshot.items.find((candidate) => candidate.id === itemId);
    if (!item) fail('RESEARCH_NOT_FOUND', '榜单条目已变化，请刷新后重新选择。');
    const assigned = this.target(target);
    const key = sourceKey(snapshot, item);
    const id = randomUUID();
    const record = {
      ownerAccountId: owner,
      link: LINK_PREFIX + id,
      kind: snapshot.kind,
      title: item.title,
      author: item.author || '',
      category: item.category || '',
      rank: item.rank || null,
      metrics: item.metrics || {},
      ...(snapshot.boardKind==='daily-heat'?{bookId:item.id,asOf:snapshot.asOf,channel:item.channelLabel,channelRank:item.channelRank,rankSourceUrl:item.sourceUrl}:{}),
      ...(snapshot.sourceId==='shuqi-public' && snapshot.boardKind==='click'?{
        bookId:item.id,asOf:snapshot.asOf,rankSourceUrl:item.sourceUrl,
        ...(item.readerSourceUrl?{readerSourceUrl:item.readerSourceUrl,readerObservedAt:item.readerObservedAt}:{}),
        ...(item.currentTitle?{currentTitle:item.currentTitle}:{})
      }:{}),
      sourceName: snapshot.sourceName,
      sourceUrl: sourceUrl(item.url) || sourceUrl(snapshot.sourceUrl),
      fetchedAt: snapshot.fetchedAt || null,
      sourceUpdatedAt: snapshot.sourceUpdatedAt || null,
      origin: snapshot.origin,
      excerpt: item.excerpt || '',
      contentKind: 'metadata',
      content: '',
      assignedAt: this.hub.stamp(),
      target: assigned
    };
    this.hub.assertAccount(owner);
    const saved = this.db
      .prepare(
        `INSERT INTO research_references (id,owner,source_key,json) VALUES (?,?,?,?)
      ON CONFLICT(owner,source_key) DO UPDATE SET json=json_set(excluded.json,'$.link',? || research_references.id)
      RETURNING json`
      )
      .get(id, owner, key, JSON.stringify(record), LINK_PREFIX);
    return JSON.parse(saved.json);
  }

  read(link) {
    const id = typeof link === 'string' && LINK_PATTERN.exec(link.trim())?.[1].toLowerCase();
    if (!id) fail('RESEARCH_ARGUMENT', '链接无法识别，请从情报网复制单条内容的参考链接。');
    const owner = this.hub.account();
    const row = this.db
      .prepare('SELECT json FROM research_references WHERE id=? AND owner=?')
      .get(id, owner);
    if (!row) fail('RESEARCH_NOT_FOUND', '当前账号的本机资料中没有这条参考链接。');
    return { id, owner, record: JSON.parse(row.json) };
  }

  resolve(link) {
    return this.read(link).record;
  }

  remove(link) {
    const { id, owner, record } = this.read(link);
    // A saved link remains usable after removing its assignment from a work.
    record.target = null;
    this.db
      .prepare('UPDATE research_references SET json=? WHERE id=? AND owner=?')
      .run(JSON.stringify(record), id, owner);
    return record;
  }
}

module.exports = { ResearchReferences, REFERENCE_COMMANDS, REFERENCE_READ_ONLY };
