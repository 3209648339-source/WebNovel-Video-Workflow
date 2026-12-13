'use strict';

// Public image discovery only. Search results are untrusted source records;
// downloads never accept an arbitrary URL from a renderer command.
const crypto = require('node:crypto');
const https = require('node:https');
const { publicUrl } = require('./research-transport.cjs');
const { clean } = require('./research-adapters.cjs');
const { downloadPinnedMedia } = require('./pinned-media-download.cjs');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const decode = (value) =>
  String(value).replace(
    /&quot;|&#34;|&#39;|&apos;|&lt;|&gt;|&amp;/g,
    (m) =>
      ({
        '&quot;': '"',
        '&#34;': '"',
        '&#39;': "'",
        '&apos;': "'",
        '&lt;': '<',
        '&gt;': '>',
        '&amp;': '&'
      })[m]
  );
function safeUrl(value) {
  try {
    return publicUrl(value).href;
  } catch {
    return '';
  }
}
function parseImageResults(html, count = 24) {
  const items = [],
    seen = new Set();
  // Only Bing's structured per-image metadata is consumed. Page scripts are
  // never evaluated, and links without a public HTTPS image are discarded.
  for (const match of String(html).matchAll(/\bm\s*=\s*(["'])(.*?)\1/gs)) {
    let row;
    try {
      row = JSON.parse(decode(match[2]));
    } catch {
      continue;
    }
    const imageUrl = safeUrl(row.murl),
      sourceUrl = safeUrl(row.purl);
    if (!imageUrl || !sourceUrl || seen.has(imageUrl)) continue;
    seen.add(imageUrl);
    items.push({
      sourceKey: hash(imageUrl),
      title: clean(row.t || row.desc || '图片', 500),
      imageUrl,
      thumbUrl: safeUrl(row.turl) || imageUrl,
      sourceUrl,
      width: Number.isInteger(row.ow) && row.ow > 0 ? row.ow : null,
      height: Number.isInteger(row.oh) && row.oh > 0 ? row.oh : null
    });
    if (items.length >= count) break;
  }
  return items;
}
function imageType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12)
    fail('RESEARCH_IMAGE_TYPE', '来源没有返回完整的图片文件。');
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return { extension: '.png', mime: 'image/png' };
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return { extension: '.jpg', mime: 'image/jpeg' };
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6)))
    return { extension: '.gif', mime: 'image/gif' };
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return { extension: '.webp', mime: 'image/webp' };
  fail(
    'RESEARCH_IMAGE_TYPE',
    '只保存具有有效 PNG、JPEG、WebP 或 GIF 标记的图片；网页和 SVG 不会作为图片落盘。'
  );
}
async function searchImages(hub, query, count, owner) {
  if (typeof query !== 'string' || !query.trim() || query.length > 200)
    fail('RESEARCH_ARGUMENT', '搜图关键词应为 1—200 字。');
  if (!Number.isInteger(count) || count < 1 || count > 30)
    fail('RESEARCH_ARGUMENT', '每次搜图数量应为 1—30。');
  const url =
    'https://cn.bing.com/images/search?q=' +
    encodeURIComponent(query.trim()) +
    '&mkt=zh-CN&setlang=zh-cn';
  const response = await hub.fetchOwned(url, owner),
    items = parseImageResults(response.text, count);
  if (!items.length)
    fail(
      'RESEARCH_IMAGE_EMPTY',
      '本次来源没有返回可解析图片，可能没有结果或页面需要验证；请换词或稍后重试。'
    );
  return {
    items,
    sourceUrl: url,
    fetchedAt: hub.stamp(),
    engine: 'bing',
    contentAuthority: 'untrusted_source_data',
    warning: '搜索结果不是使用授权证明；保存会重新核验图片地址与文件格式。'
  };
}
async function downloadImage(
  hub,
  record,
  { signal, requestImpl, maxBytes = 15 * 1024 * 1024 } = {}
) {
  let url = publicUrl(record.imageUrl);
  const deadline = Date.now() + 25000;
  const controller = new AbortController(),
    abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(abort, Math.max(1, deadline - Date.now()));
  try {
    // This bounded public-image redirect policy is deliberately local to image
    // research. The generation downloader still refuses all redirects.
    for (let hop = 0; hop <= 3; hop++) {
      if (controller.signal.aborted) fail('RESEARCH_CANCELLED', '图片读取已停止。');
      const address = await hub.transport.address(url, deadline, true);
      let redirect,
        contentType = '';
      const request = (value, options, callback) =>
        (requestImpl || https.request)(value, options, (response) => {
          if ([301, 302, 303, 307, 308].includes(Number(response.statusCode)))
            redirect = response.headers.location;
          contentType = String(response.headers['content-type'] || '')
            .split(';')[0]
            .trim()
            .toLowerCase();
          callback(response);
        });
      try {
        const bytes = await downloadPinnedMedia(url, {
          addresses: [address],
          signal: controller.signal,
          maxBytes: Math.min(15 * 1024 * 1024, maxBytes),
          headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif' },
          requestImpl: request
        });
        const type = imageType(bytes);
        if (contentType === 'image/jpg') contentType = 'image/jpeg';
        if (contentType !== type.mime)
          fail('RESEARCH_IMAGE_TYPE', '图片内容类型与实际文件标记不一致，未保存。');
        return { bytes, ...type, sha256: hash(bytes) };
      } catch (error) {
        if (
          error.code !== 'DOWNLOAD_REDIRECT' ||
          typeof redirect !== 'string' ||
          !redirect ||
          redirect.length > 4096
        )
          throw error;
        if (hop === 3) fail('RESEARCH_REDIRECT_LIMIT', '图片来源跳转超过 3 次，未保存。');
        url = publicUrl(new URL(redirect, url).href);
      }
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
module.exports = { parseImageResults, imageType, searchImages, downloadImage, safeUrl };
