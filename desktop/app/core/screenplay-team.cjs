'use strict';
const { randomUUID } = require('node:crypto');
const S = require('./screenplay-schema.cjs');

function source(shot, data) {
  const meta = data.shotMeta[shot.id] || {};
  return {
    title: shot.title || '',
    script: shot.script || '',
    prompt: shot.prompt || '',
    videoPrompt: meta.videoPrompt || '',
    duration: shot.duration,
    scale: shot.scale || '',
    movement: shot.movement || '',
    episodeId: meta.episodeId || '',
    imageAssetId: shot.imageAssetId || '',
    references: (meta.assetIds || []).map((id) => data.assets.find((asset) => asset.id === id))
  };
}

function list(store, project, data) {
  const db = store.db;
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='screenplay_handoffs'")
      .get()
  )
    return { records: [] };
  const hashes = new Map();
  const currentShots = new Map(project.shots.map((shot) => [shot.id, shot]));
  const seen = new Set();
  const synchronized = data.scriptHash === S.hash(project.documents.script);
  const records = db
    .prepare('SELECT json FROM screenplay_handoffs WHERE project_id=? ORDER BY rowid DESC')
    .all(project.id)
    .map((row) => {
      const record = JSON.parse(row.json);
      const id = record.shotId;
      if (!hashes.has(id) && currentShots.has(id))
        hashes.set(id, S.hash(JSON.stringify(source(currentShots.get(id), data))));
      record.stale = !synchronized || hashes.get(id) !== record.sourceHash || seen.has(id);
      seen.add(id);
      return record;
    });
  return { records };
}

function dispatch(store, command, args) {
  const read = () => {
    const project = store._get(S.id(args.projectId));
    const data = S.view(project);
    if (command === 'screenplay.team.list') return list(store, project, data);
    S.assertSynced(project, data);
    const shot = project.shots.find((item) => item.id === S.id(args.shotId));
    if (!shot) S.fail('shot_not_found', '这个镜头已移除，请重新选择。');
    const snapshot = source(shot, data);
    const sourceHash = S.hash(JSON.stringify(snapshot));
    const db = store.db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS screenplay_handoffs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, shot_id TEXT NOT NULL, json TEXT NOT NULL)'
    );
    const last = db
      .prepare(
        'SELECT json FROM screenplay_handoffs WHERE project_id=? AND shot_id=? ORDER BY rowid DESC LIMIT 1'
      )
      .get(project.id, shot.id);
    const current = last && JSON.parse(last.json);
    if (command === 'screenplay.team.adopt') {
      store._expected(project, args.expectedRevision);
      if (![snapshot.script, snapshot.prompt, snapshot.videoPrompt].some((v) => v.trim()))
        S.fail('empty_shot', '请先填写并保存本镜对白、动作或提示词。');
      if (current?.sourceHash === sourceHash) return current;
      const record = {
        id: randomUUID(),
        projectId: project.id,
        shotId: shot.id,
        shotNumber:
          project.shots
            .filter((s) => (data.shotMeta[s.id]?.episodeId || '') === snapshot.episodeId)
            .findIndex((s) => s.id === shot.id) + 1,
        sourceRevision: project.revision,
        sourceHash,
        shot: snapshot,
        status: 'adopted',
        adoptedAt: new Date().toISOString()
      };
      db.prepare('INSERT INTO screenplay_handoffs VALUES(?,?,?,?)').run(
        record.id,
        project.id,
        shot.id,
        JSON.stringify(record)
      );
      return record;
    }
    if (!current || current.id !== args.adoptionId || current.sourceHash !== sourceHash)
      S.fail('handoff_source_changed', '采用稿与当前镜头不一致，请回到剧本核对并采用当前版本。');
    if (current.status === 'handed') return current;
    current.status = 'handed';
    current.handedAt = new Date().toISOString();
    db.prepare('UPDATE screenplay_handoffs SET json=? WHERE id=? AND project_id=?').run(
      JSON.stringify(current),
      current.id,
      project.id
    );
    return current;
  };
  return command === 'screenplay.team.list' ? read() : store._transaction(read);
}

module.exports = { list, dispatch };
