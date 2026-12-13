'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const S = require('./screenplay-schema.cjs');
function validateImages(images) {
  S.list(images, '分镜资产图', 4);
  let total = 0;
  return images.map((image) => {
    S.object(image);
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) ||
      typeof image.data !== 'string' ||
      !image.data ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
    )
      S.fail('screenplay_asset_image_invalid', '分镜图像输入只接受实际PNG/JPEG/WebP图片');
    const bytes = Buffer.from(image.data, 'base64');
    total += bytes.length;
    if (bytes.length > 5 * 1024 * 1024 || total > 15 * 1024 * 1024)
      S.fail('screenplay_asset_image_limit', '分镜资产图过大，请先缩小图片');
    const actual = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? 'image/png'
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        ? 'image/jpeg'
        : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
          ? 'image/webp'
          : '';
    if (actual !== image.mimeType)
      S.fail('screenplay_asset_image_invalid', '资产图实际内容与登记格式不一致');
    return {
      mimeType: image.mimeType,
      data: image.data,
      label: S.text(image.label || '本作品资产图', '资产图标注', 500)
    };
  });
}
async function forBlock(service, run, block) {
  const assets = run.input.knownAssets.filter((asset) => asset.imageAssetId);
  let supported = false;
  if (typeof service.assistant.resolveVisionProvider === 'function')
    try {
      service.assistant.resolveVisionProvider(run.providerId);
      supported = true;
    } catch (error) {
      if (error.code !== 'VISION_CREDENTIAL_REQUIRED') throw error;
    }
  if (!supported || !assets.length)
    return {
      images: [],
      evidence: {
        mode: 'asset-text',
        included: [],
        omittedCount: assets.length,
        note: !supported
          ? '当前文字模型未确认支持图像输入；本次根据资产文字生成分镜，资产图交给后续分镜图生成，不声称已看图。'
          : '当前没有已绑定资产图；本次使用资产文字。'
      }
    };
  const ordered = [...assets].sort(
    (a, b) => Number(block.content.includes(b.name)) - Number(block.content.includes(a.name))
  );
  const project = service.store._get(run.projectId),
    images = [],
    included = [];
  for (const requirement of ordered.slice(0, 4)) {
    const asset = service.store._asset(project, requirement.imageAssetId, 'image');
    if (asset.size > 5 * 1024 * 1024)
      S.fail('screenplay_asset_image_limit', '分镜资产图超过5MB，请先缩小：' + requirement.name);
    const bytes = await fs.readFile(service.store.resolveAsset(project.id, asset.id));
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== asset.sha256)
      S.fail('screenplay_asset_image_changed', '资产图文件与已登记版本不一致，未发送模型');
    images.push({
      mimeType: asset.mime,
      data: bytes.toString('base64'),
      label: `${requirement.kind}：${requirement.name}；资产需求ID：${requirement.id}`
    });
    included.push({ requirementId: requirement.id, assetId: asset.id, sha256: asset.sha256 });
  }
  return {
    images: validateImages(images),
    evidence: {
      mode: 'asset-images',
      included,
      omittedCount: assets.length - images.length,
      note: '本次实际附带所列资产图；未附带资产仅使用文字说明，不能声称看过其图片。'
    }
  };
}
module.exports = { forBlock, validateImages };
