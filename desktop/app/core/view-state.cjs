'use strict';
const crypto = require('node:crypto');
const VIDEO_TOOL_ROUTES = Object.freeze({
  'ai-smart-mix': 'video-external',
  'video-mix': 'video-external',
  subtitle: 'video-external',
  'image-to-video': 'video-external',
  'video-effects': 'video-batch',
  'live-clip': 'video-plan',
  'drama-mix': 'video-plan'
});
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const accountKey = (accountId) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify(accountId || null))
    .digest('hex');
const validTool = (value) =>
  object(value) &&
  Object.keys(value).every((key) => ['capabilityId', 'source'].includes(key)) &&
  Object.hasOwn(VIDEO_TOOL_ROUTES, value.capabilityId) &&
  ['external', 'project'].includes(value.source);
function publicView(record, accountId, projectIds) {
  const view = { projectId: record?.projectId || '', route: record?.route || 'home' };
  const entries = record?.videoToolsByAccount?.[accountKey(accountId)];
  const videoTools = Object.fromEntries(
    Object.entries(object(entries) ? entries : {})
      .filter(([id, value]) => projectIds.has(id) && validTool(value))
      .slice(-512)
  );
  if (Object.keys(videoTools).length) {
    view.videoToolAccountId = accountId || null;
    view.videoTools = videoTools;
  }
  return view;
}
function saveView(record, args, accountId) {
  const view = { projectId: args.projectId || '', route: args.route };
  const accounts = object(record?.videoToolsByAccount) ? record.videoToolsByAccount : {};
  if (Object.keys(accounts).length) view.videoToolsByAccount = accounts;
  if (args.videoTool !== undefined) {
    if (!args.projectId || !validTool(args.videoTool))
      throw Object.assign(new Error('剪辑工作区选项不正确，请重新选择剪辑功能。'), {
        code: 'INVALID_VIDEO_WORKSPACE'
      });
    const key = accountKey(accountId);
    const previous = object(accounts[key]) ? accounts[key] : {};
    const entries = Object.entries(previous).filter(
      ([id, value]) => id !== args.projectId && validTool(value)
    );
    entries.push([args.projectId, { ...args.videoTool }]);
    view.videoToolsByAccount = Object.fromEntries([
      ...Object.entries(accounts)
        .filter(([id]) => id !== key)
        .slice(-63),
      [key, Object.fromEntries(entries.slice(-512))]
    ]);
  }
  return view;
}
module.exports = { publicView, saveView, VIDEO_TOOL_ROUTES };
