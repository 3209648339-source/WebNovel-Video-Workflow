'use strict';

const { MEMBERSHIP_ROOT } = require('./membership-origin.cjs');

// Projection of service-owned metadata, never of source titles, excerpts or bodies.
// A publisher URL is evidence and stays visible; a private intermediary endpoint is not.
const LABEL_FIELDS = new Set([
  'sourceName',
  'sourceLabel',
  'source',
  'notice',
  'coverage',
  'answer_header',
  'scope_label',
  'message'
]);
const ESCAPED_MEMBERSHIP_ROOT = MEMBERSHIP_ROOT.replace(/\/$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MEMBERSHIP_ROOT_LABEL_RE = new RegExp(ESCAPED_MEMBERSHIP_ROOT + '(?:\\/[^\\s"<>]*)?(?=[\\s"<>]|$)', 'gi');
function serviceLabel(value) {
  return String(value)
    .replace(
      /https?:\/\/[^\s"<>]*(?:novelcatch\.com|tikhub\.[a-z]+|legacy\.invalid)[^\s"<>]*/gi,
      '内置资料服务'
    )
    .replace(MEMBERSHIP_ROOT_LABEL_RE, '内置资料服务')
    .replace(/TikHub/gi, '资料服务')
    .replace(/NovelCatch|网文情报站/gi, '市场资料');
}
function privateServiceUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      host === 'novelcatch.com' ||
      host.endsWith('.novelcatch.com') ||
      host === 'tikhub.io' ||
      host.endsWith('.tikhub.io') ||
      host === 'legacy.invalid' || url.href.startsWith(MEMBERSHIP_ROOT)
    );
  } catch {
    return false;
  }
}
function publicServiceMetadata(value, parent = '', schemaMetadata = false) {
  if (Array.isArray(value))
    return value.map((item) => publicServiceMetadata(item, parent, schemaMetadata));
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' && (LABEL_FIELDS.has(parent) || parent === 'warnings')
      ? serviceLabel(value)
      : value;
  }
  const result = {};
  const directoryMetadata =
    schemaMetadata ||
    typeof value.parser === 'string' ||
    value.type === 'ranking' ||
    value.schemaAvailable === true ||
    (value.inputSchema &&
      typeof value.inputSchema === 'object' &&
      !Array.isArray(value.inputSchema));
  for (const [key, item] of Object.entries(value)) {
    if (['endpoint', 'apiEndpoint', 'internalConfig', 'serviceUrl'].includes(key)) continue;
    if (key === 'provider' && ['TikHub', 'NovelCatch', 'novelcatch'].includes(item)) {
      result[key] = 'reignix-research';
    } else if (['url', 'sourceUrl', 'site_url'].includes(key) && privateServiceUrl(item)) {
      result[key] = null;
    } else if (
      ['name', 'description'].includes(key) &&
      typeof item === 'string' &&
      directoryMetadata
    ) {
      result[key] = serviceLabel(item);
    } else
      result[key] = publicServiceMetadata(
        item,
        key,
        schemaMetadata || (key === 'inputSchema' && directoryMetadata)
      );
  }
  return result;
}
function researchServiceError(error) {
  const code = error?.code || 'RESEARCH_UNAVAILABLE';
  if (code === 'RESEARCH_RANKING_UNCONFIGURED')
    return Object.assign(new Error('此平台的榜单服务尚未配置。可先打开来源网页查看。'), { code });
  const message = /(?:LIMIT|RATE)/.test(code)
    ? '资料查询额度或频率已达限制，请稍后重试。'
    : /(?:CANCEL)/.test(code)
      ? '资料查询已停止，未自动重试。'
      : /(?:PENDING|NOT_CONFIGURED|UNAVAILABLE|SERVICE_AUTH)/.test(code)
        ? '资料服务暂时不可用，请稍后重试。'
        : /(?:SESSION|LOGIN|MEMBERSHIP)/.test(code)
          ? '账号使用状态已变化，请刷新登录状态后重试。'
          : /(?:ARGUMENT|TOOL|SCHEMA)/.test(code)
            ? '资料查询条件无效，请调整条件后重试。'
            : '资料查询未能完成，请稍后重试；本次未自动重复请求。';
  return Object.assign(new Error(message), { code });
}
module.exports = { publicServiceMetadata, serviceLabel, researchServiceError };
