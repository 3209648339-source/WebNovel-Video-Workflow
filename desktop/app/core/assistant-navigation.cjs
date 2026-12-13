'use strict';

// These are the destinations the assistant can open. Group labels and account administration
// are intentionally absent because they are not standalone user-facing destinations.
const pages = {
  home: ['首页', '创作首页'],
  'hot-rankings': ['自媒体榜单', '全网热榜', '热点榜'],
  'novel-rankings': ['小说榜单'],
  'novel-start': ['辅助选题'],
  'long-start': ['中长篇创作', '新建长篇 / 工作台', '长篇小说', '新建长篇', '长篇创作'],
  assets: ['资产库'],
  dissections: ['拆书', '拆书库'],
  'short-start': ['中/短篇创作', '短篇小说', '短篇创作'],
  'interactive-story': ['互动剧故事'],
  'script-start': ['小说剧本', '剧本改编'],
  'interactive-script': ['互动剧剧本'],
  'video-start': ['AI 短片创作', 'AI短片创作', 'AI短片'],
  'comic-start': ['下沉剧创作', '下沉剧制作', '漫剧创作', '漫剧制作'],
  'interactive-production': ['互动剧创作', '互动剧视频创作', '互动剧制作'],
  'interactive-edit': ['互动剧剪辑'],
  'video-edit-start': ['正常剪辑'],
  projects: ['我的作品'],
  settings: ['软件设置'],
  integrations: ['Agent 设置'],
  manual: ['使用教程', '使用手册'],
  membership: ['用户', '我的账号', '会员中心'],
  exports: ['任务与结果', '任务与导出'],
  overview: ['作品总览', '项目总览'],
  'long-workbench': ['长篇工作台'],
  agent: ['编辑协作', 'Agent 与编辑讨论']
};

const normal = (value) => value.trim().toLowerCase().replace(/\s+/g, '');
const names = new Map();
for (const [route, labels] of Object.entries(pages)) {
  for (const label of [route, ...labels]) names.set(normal(label), route);
}
const guide = Object.entries(pages)
  .map(([route, [label]]) => label + '=' + route)
  .join('、');

// A discussion suggests a single user-clicked next step. Keep the established button
// labels for creation flows while sharing the same destinations as executable navigation.
const nextRoutes = Object.fromEntries(
  [
    'hot-rankings',
    'novel-rankings',
    'projects',
    'manual',
    'novel-start',
    'short-start',
    'long-start',
    'script-start',
    'video-start',
    'video-edit-start',
    'comic-start',
    'interactive-story',
    'interactive-script',
    'interactive-production',
    'interactive-edit'
  ].map((route) => [
    route,
    '打开' +
      ({ manual: '使用手册', 'short-start': '短篇创作', 'long-start': '长篇创作' }[route] ||
        pages[route][0])
  ])
);

function resolve(value) {
  if (typeof value !== 'string') return null;
  if (value === 'research') return 'home'; // A saved link from a previous release.
  return names.get(normal(value)) || null;
}

// If the user asks to open exactly one named page, preserve that destination even when a
// model proposes another valid page. Questions, negations, comparisons and multi-hop
// instructions continue through normal model planning.
function requested(message) {
  if (typeof message !== 'string') return null;
  const [first, ...rest] = message.trim().split(/[。！!]/);
  const followup = normal(rest.join('。'));
  if (/不要|改为|改成|而是|算了|先别|然后|接着|再去|再打开|依次|分别/.test(followup)) return null;
  if (followup && [...names.keys()].some((label) => followup.includes(label))) return null;
  const match = first.match(
    /^(?:(?:请|麻烦|现在|直接|帮我|给我|带我|替我)\s*)*(?:打开|切换到|进入|前往|把我带到|带我到|带我去)\s*(?:一下)?\s*[「“《"]?([^」”》"。，、！？?!]+?)[」”》"]?(?:(?:的)?(?:页面|界面))?$/
  );
  return match ? names.get(normal(match[1])) || null : null;
}

module.exports = { guide, resolve, requested, nextRoutes };
