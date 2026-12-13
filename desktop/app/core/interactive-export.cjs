'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function within(root, target) {
  const relative = path.relative(root, target);
  return (
    !relative ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
}

async function exportInteractiveDrama({
  directory,
  projectId,
  version,
  revision,
  getProject,
  resolveAsset,
  assertActive,
  protectedDirectories = []
}) {
  const current = async () => {
    assertActive();
    const work = await getProject();
    if (work.id !== projectId || work.revision !== revision)
      throw Error('作品已变化，请重新打开后导出。');
    return work;
  };
  const project = await current();
  const edition = project.interactiveDrama?.versions.find((item) => item.number === version);
  if (!edition?.story?.nodes?.length) throw Error('请先采用一个可播放的故事版本。');
  const folder = await fs.realpath(directory);
  for (const item of protectedDirectories.filter(Boolean)) {
    if (within(await fs.realpath(item).catch(() => path.resolve(item)), folder))
      throw Error('请选择作品资料与程序目录以外的位置。');
  }
  const assets = new Map();
  const tracks = Object.create(null);
  const story = {
    startId: edition.story.startId,
    nodes: edition.story.nodes.map(({ id, title, body, choices }) => ({
      id,
      title,
      body,
      choices: choices.map(({ label, to }) => ({ label, to }))
    }))
  };
  for (const node of story.nodes) {
    const clips = edition.tracks?.[node.id];
    if (!clips?.length) throw Error('请先给场景「' + node.title + '」添加画面，再导出完整观众包。');
    tracks[node.id] = clips.map(({ id, assetId, inPoint, outPoint, caption, muted }) => {
      if (!assets.has(assetId)) {
        const record = project.assets.find((asset) => asset.id === assetId);
        if (!record || !['video', 'image'].includes(record.type))
          throw Error('有画面素材无法读取，请重新绑定后再试。');
        const source = resolveAsset(assetId);
        const ext = path.extname(source).toLowerCase();
        if (
          ![
            '.mp4',
            '.webm',
            '.m4v',
            '.mov',
            '.mkv',
            '.avi',
            '.png',
            '.jpg',
            '.jpeg',
            '.webp',
            '.bmp',
            '.gif'
          ].includes(ext)
        )
          throw Error('画面格式不支持观众包播放。');
        assets.set(assetId, {
          id: assetId,
          type: record.type,
          source,
          url: 'media/' + (assets.size + 1) + ext
        });
      }
      return { id, assetId, inPoint, outPoint, caption, muted };
    });
  }
  const suffix = randomUUID().slice(0, 8);
  const label = String(project.name || '作品')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .slice(0, 52);
  const destination = path.join(folder, '互动剧-' + label + '-v' + version + '-' + suffix);
  const stage = await fs.mkdtemp(path.join(folder, '.reignix-'));
  try {
    await fs.mkdir(path.join(stage, 'media'));
    for (const file of assets.values()) {
      assertActive();
      await fs.copyFile(file.source, path.join(stage, file.url));
    }
    const data = {
      title: project.name,
      story,
      tracks,
      assets: [...assets.values()].map(({ id, type, url }) => ({ id, type, url }))
    };
    await fs.copyFile(
      path.join(__dirname, '../ui/interactive-player.js'),
      path.join(stage, 'player.js')
    );
    await fs.writeFile(
      path.join(stage, 'show.js'),
      'window.SJInteractivePlayer.mount(document.querySelector("main"),' +
        JSON.stringify(data).replace(/</g, '\\u003c') +
        ');'
    );
    await fs.writeFile(
      path.join(stage, 'index.html'),
      '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>互动剧放映</title><style>html{color-scheme:dark;background:#101820;color:#f5f4ec;font:17px/1.65 system-ui}body{margin:0}main{max-width:960px;margin:2vh auto;padding:16px}img,video{max-width:100%;max-height:68vh;display:block;margin:auto}button{font:inherit;margin:5px;padding:8px 20px;border-radius:8px;cursor:pointer}button:focus-visible{outline:3px solid #6dedda}</style><main></main><script src="player.js"></script><script src="show.js"></script></html>'
    );
    await current();
    await fs.rename(stage, destination);
    return path.join(destination, 'index.html');
  } finally {
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
module.exports = { exportInteractiveDrama };
