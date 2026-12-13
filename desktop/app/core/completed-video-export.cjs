'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mediaIO = require('./media-file-io.cjs');
const MAX_BYTES = 20 * 1024 ** 3;
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const identity = (value) =>
  value && [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(':');
const inside = (file, directory) => {
  const relative = path.relative(directory, file);
  return (
    !relative ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
};
const realOrResolved = (directory) => {
  try {
    return fs.realpathSync(directory);
  } catch {
    return path.resolve(directory);
  }
};

// Only a completed receipt can select the source. The renderer never supplies
// source paths or video bytes. Copy to a private sibling, verify, then commit.
function createCompletedVideoSaver({
  results,
  store,
  assertActive,
  choosePath,
  protectedDirectories = [],
  defaultDirectory = '',
  scan = mediaIO.scan
}) {
  return async function saveCompletedVideo(projectId, resultId) {
    assertActive();
    const frozen = results.get({ projectId, resultId });
    const source = fs.realpathSync(store.resolveAsset(projectId, frozen.outputAssetId));
    const extension = path.extname(source).toLowerCase();
    if (!['.mp4', '.mov', '.mkv', '.webm'].includes(extension))
      fail('VIDEO_EXPORT_FORMAT', '这条成片的格式暂不支持另存，请重新生成视频。');
    const name = (
      String(frozen.title || 'REIGNIX-成片')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/g, '')
        .slice(0, 100) || 'REIGNIX-成片'
    ).replace(/\.(mp4|mov|mkv|webm)$/i, '');
    const choice = await choosePath({
      title: '保存视频到电脑',
      defaultPath: path.join(defaultDirectory, name + extension),
      filters: [{ name: '视频文件', extensions: [extension.slice(1)] }],
      properties: ['showOverwriteConfirmation']
    });
    assertActive();
    if (choice?.canceled || !choice?.filePath) return { ok: true, cancelled: true };
    const selected = choice.filePath;
    if (
      typeof selected !== 'string' ||
      !path.isAbsolute(selected) ||
      /[\u0000-\u001f<>:"|?*]/.test(path.basename(selected)) ||
      /[. ]$/.test(selected) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(path.basename(selected)) ||
      path.extname(selected).toLowerCase() !== extension
    )
      fail('VIDEO_EXPORT_PATH', '请选择同格式视频文件的有效保存位置。');
    const parent = fs.realpathSync(path.dirname(selected));
    const destination = path.join(parent, path.basename(selected));
    const roots = [...protectedDirectories, store.dataDir].filter(Boolean).map(realOrResolved);
    const check = () => {
      assertActive();
      const current = results.get({ projectId, resultId });
      if (
        current.ownerAccountId !== frozen.ownerAccountId ||
        current.outputAssetId !== frozen.outputAssetId ||
        current.outputAsset.sha256 !== frozen.outputAsset.sha256
      )
        fail('VIDEO_EXPORT_RESULT_CHANGED', '这条成片已经变化，请重新选择完成结果。');
      if (
        fs.realpathSync(path.dirname(selected)) !== parent ||
        roots.some((root) => inside(destination, root))
      )
        fail('VIDEO_EXPORT_PROTECTED', '请保存到自己的视频文件夹，不要覆盖软件或系统资料。');
      const stat = fs.lstatSync(destination, { throwIfNoEntry: false, bigint: true });
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1n))
        fail('VIDEO_EXPORT_PROTECTED', '这个位置不是可覆盖的普通视频文件，请换一个文件名。');
      const original = fs.statSync(source, { bigint: true });
      if (
        destination === source ||
        (stat && stat.dev === original.dev && stat.ino === original.ino)
      )
        fail('VIDEO_EXPORT_SOURCE', '不能覆盖原素材，请选择其他保存位置。');
      return stat;
    };
    const before = check();
    if (before) {
      // Imported originals may be outside the managed profile. Their immutable
      // content hashes let us reject accidental overwrite without storing paths.
      const project = results.project(projectId);
      const sourceHashes = new Set(
        project.assets.filter((a) => a.id !== frozen.outputAssetId).map((a) => a.sha256)
      );
      const existing = await scan(destination, { maxBytes: MAX_BYTES });
      check();
      if (sourceHashes.has(existing.sha256))
        fail('VIDEO_EXPORT_SOURCE', '这个文件是项目使用的原素材，请换一个文件名保存成片。');
    }
    if (identity(check()) !== identity(before))
      fail('VIDEO_EXPORT_TARGET_CHANGED', '保存位置的文件刚刚发生变化，请重新选择后保存。');
    const staging = path.join(parent, `.reignix-save-${crypto.randomUUID()}.tmp`);
    let staged = false;
    try {
      await scan(source, {
        destination: staging,
        expectedSha256: frozen.outputAsset.sha256,
        maxBytes: MAX_BYTES
      });
      staged = true;
      if (identity(check()) !== identity(before))
        fail(
          'VIDEO_EXPORT_TARGET_CHANGED',
          '保存位置的文件刚刚发生变化，原文件未覆盖，请重新保存。'
        );
      // Synchronous final checks + rename have no event-loop gap in which a
      // logout/login could authorize a different account's destination commit.
      fs.renameSync(staging, destination);
      staged = false;
      return { ok: true, path: destination };
    } finally {
      if (staged) fs.unlinkSync(staging);
    }
  };
}

module.exports = { createCompletedVideoSaver };
