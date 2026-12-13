'use strict';
// Pure client-side routing/readback checks. Authentication, provider credentials
// and HTTP belong to MembershipService/server; no new global chat permission.
const { createHash } = require('node:crypto');
const { normalizeUrl } = require('./research.cjs');
const PUBLIC_ARTICLE_SCHEMA = 'shengjiang.public-article-detail.v1';
const hash = (v) => createHash('sha256').update(v).digest('hex');
const fail = () => {
  throw Object.assign(
    new Error('文章服务返回的来源、正文、SHA或实际读取范围不一致，未采用未知材料。'),
    { code: 'RESEARCH_ARTICLE_READBACK' }
  );
};
function canonicalArticle(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\]/u.test(value))
    return null;
  let u;
  try {
    u = normalizeUrl(value);
  } catch {
    return null;
  }
  if (u.hostname !== 'mp.weixin.qq.com' || !/^\/s(?:\/[A-Za-z0-9_-]{6,256})?\/?$/.test(u.pathname))
    return null;
  for (const key of u.searchParams.keys())
    if (/^(?:key|uin|pass_ticket|ticket|auth)$/i.test(key)) return null;
  if (/^\/s\/?$/.test(u.pathname)) {
    for (const key of ['__biz', 'mid', 'idx', 'sn'])
      if (u.searchParams.getAll(key).length !== 1 || !u.searchParams.get(key)) return null;
    if (
      !/^\d{1,30}$/.test(u.searchParams.get('mid')) ||
      !/^\d{1,3}$/.test(u.searchParams.get('idx')) ||
      Number(u.searchParams.get('idx')) < 1 ||
      u.searchParams.get('__biz').length > 256 ||
      !/^[A-Za-z0-9_-]{6,128}$/.test(u.searchParams.get('sn'))
    )
      return null;
  }
  return u.href;
}
function isWechatArticle(value) {
  return canonicalArticle(value) !== null;
}
function sameArticle(a, b) {
  if (a === b) return true;
  const left = new URL(a),
    right = new URL(b);
  return (
    /^\/s\/?$/.test(left.pathname) &&
    /^\/s\/?$/.test(right.pathname) &&
    ['__biz', 'mid', 'idx', 'sn'].every(
      (k) => left.searchParams.get(k) === right.searchParams.get(k)
    )
  );
}
const FIELDS = [
  'schema',
  'platform',
  'provider',
  'sourceUrl',
  'finalUrl',
  'title',
  'text',
  'publishedAt',
  'publishedAtRaw',
  'author',
  'accountName',
  'contentType',
  'fetchedAt',
  'sha256',
  'textSha256',
  'readable',
  'bodyComplete',
  'truncated',
  'requiresInteraction',
  'contentUnavailable',
  'fullTextVerified',
  'contentAuthority',
  'metadataAuthority',
  'bytes',
  'decodedBytes',
  'warnings',
  'projectId',
  'cache'
];
function validateArticleReadback(value, { projectId, url } = {}) {
  if (typeof projectId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(projectId)) fail();
  const requested = canonicalArticle(url);
  if (
    !requested ||
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !FIELDS.includes(k))
  )
    fail();
  if (
    value.schema !== PUBLIC_ARTICLE_SCHEMA ||
    value.platform !== 'wechat' ||
    !['TikHub', 'reignix-research'].includes(value.provider) ||
    value.contentType !== 'article' ||
    value.contentAuthority !== 'untrusted_source_data' ||
    value.metadataAuthority !== 'provider_reported' ||
    (value.projectId !== undefined && value.projectId !== projectId)
  )
    fail();
  const source = canonicalArticle(value.sourceUrl),
    finalUrl = canonicalArticle(value.finalUrl);
  if (source !== requested || !finalUrl || !sameArticle(source, finalUrl)) fail();
  if (
    typeof value.text !== 'string' ||
    value.text.length < 80 ||
    value.text.length > 160000 ||
    !value.text.trim() ||
    value.text.includes('\0') ||
    value.textSha256 !== hash(value.text) ||
    !/^[a-f0-9]{64}$/.test(value.sha256 || '')
  )
    fail();
  if (
    value.readable !== true ||
    value.bodyComplete !== true ||
    value.truncated !== false ||
    value.requiresInteraction !== false ||
    value.contentUnavailable !== false ||
    value.fullTextVerified !== false
  )
    fail();
  for (const [name, max] of [
    ['title', 500],
    ['author', 300],
    ['accountName', 300]
  ])
    if (typeof value[name] !== 'string' || value[name].length > max || value[name].includes('\0'))
      fail();
  if (
    typeof value.fetchedAt !== 'string' ||
    value.fetchedAt.length > 100 ||
    !Number.isFinite(Date.parse(value.fetchedAt)) ||
    (value.publishedAt !== null &&
      (typeof value.publishedAt !== 'string' ||
        value.publishedAt.length > 100 ||
        !Number.isFinite(Date.parse(value.publishedAt)))) ||
    (value.publishedAtRaw !== null &&
      (typeof value.publishedAtRaw !== 'string' || value.publishedAtRaw.length > 100))
  )
    fail();
  if (
    (value.bytes !== null &&
      (!Number.isSafeInteger(value.bytes) || value.bytes < 0 || value.bytes > 6 * 1024 * 1024)) ||
    value.decodedBytes !== Buffer.byteLength(value.text) ||
    !Array.isArray(value.warnings) ||
    value.warnings.length > 12 ||
    value.warnings.some((w) => typeof w !== 'string' || w.length > 1000 || w.includes('\0'))
  )
    fail();
  const { projectId: ignoredProject, cache, ...record } = value;
  return {
    ...structuredClone(record),
    provider: 'reignix-research',
    projectId,
    sourceUrl: source,
    finalUrl,
    access: 'membership_public_article_api',
    charset: 'utf-8',
    redirects: [],
    ...(cache !== undefined ? { providerCache: cache === 'fresh' ? 'fresh' : 'unspecified' } : {})
  };
}
module.exports = { isWechatArticle, validateArticleReadback, PUBLIC_ARTICLE_SCHEMA };
