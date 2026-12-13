'use strict';
// 统一由单一入口配置云端根地址（支持通过 REIGNIX_SERVER_ORIGIN 平滑切至备案品牌域名，零散落硬编码）。
const DEFAULT_MEMBERSHIP_ROOT = 'https://membership.invalid/reignix/';
function resolveMembershipRoot() {
  const configured = typeof process !== 'undefined' ? process.env?.REIGNIX_SERVER_ORIGIN : '';
  if (typeof configured === 'string' && configured.trim()) {
    try {
      const parsed = new URL(configured.trim());
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) {
        return parsed.href.endsWith('/') ? parsed.href : parsed.href + '/';
      }
    } catch {}
  }
  return DEFAULT_MEMBERSHIP_ROOT;
}
const MEMBERSHIP_ROOT = resolveMembershipRoot();
const RELEASE_BASE = MEMBERSHIP_ROOT + 'updates/';
// 仅保留供已签名历史更新清单验签兼容，桌面端主动请求不再访问旧地址。
const LEGACY_RELEASE_BASE = 'https://legacy.invalid/shengjiang/updates/';
module.exports = { MEMBERSHIP_ROOT, RELEASE_BASE, LEGACY_RELEASE_BASE, resolveMembershipRoot };
