/* Video editing capability catalog shared by the start page and the timeline editor. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJVideoCapabilities = value;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        })[c]
    );
  const CAPABILITIES = Object.freeze([
    {
      id: 'ai-smart-mix',
      group: 'creative',
      icon: '✦',
      title: 'AI 智能混剪',
      tags: ['文案驱动', '画面切分', '语义起片'],
      description:
        '用文案或音频组织素材：先按画面切镜头，再按文案语义排序；也可以按标题/台词快速起片，最后在时间线微调。',
      surface: 'editor',
      cta: '进入工作台',
      hint: '先建立主画面：从已采用镜头带入，或用「AI 语义起片」按文案挑镜头。'
    },
    {
      id: 'video-effects',
      group: 'creative',
      icon: '◈',
      title: '视频效果处理',
      tags: ['批量套效果', '裂变', '画面处理'],
      description:
        '批量导入视频，叠加 10 类效果卡、HSL、裁剪、画布、水印和裂变；作品素材与外部素材同一套管线。',
      surface: 'batch',
      cta: '打开批量处理',
      hint: '效果卡按启用顺序叠加；裂变会为每个视频生成多个差异化版本。'
    },
    {
      id: 'video-mix',
      group: 'creative',
      icon: '▷',
      title: '视频混剪',
      tags: ['随机抽片', '顺序组合', '时间线'],
      description: '从素材库挑片，按顺序或随机组合，保存为这部作品的时间线。',
      surface: 'editor',
      cta: '进入工作台',
      hint: '可用「随机顺序建立主画面」快速起片，再逐段调整。'
    },
    {
      id: 'category-mix',
      group: 'creative',
      icon: '▤',
      title: '分类混剪',
      tags: ['分类素材', '顺序拼接', '结构化成片'],
      description: '按子文件夹分类导入视频，逐类抽段，再按分类顺序拼成结构化成片。',
      surface: 'category',
      cta: '选择分类文件夹',
      hint: '每个子文件夹是一类素材；适合外部整理的素材库。'
    },
    {
      id: 'text-rewrite',
      group: 'creative',
      icon: '✎',
      title: '文案改写',
      tags: ['AI 改写', '多版本', '批量'],
      description: '把文案交给文字模型改写，生成多个版本，再带回剪辑使用。',
      surface: 'rewrite',
      cta: '开始改写',
      hint: '在弹窗里粘贴文案，选择风格和版本数，生成后复制使用。'
    },
    {
      id: 'live-clip',
      group: 'creative',
      icon: '⌕',
      title: '视频内容提炼',
      tags: ['长视频', '本机转写', '切片方案'],
      description:
        '转写长视频，按通用/带货/Vlog/裂变/自定义五种风格生成切片方案，逐组评分后渲染成片。',
      surface: 'plan',
      cta: '打开切片方案',
      hint: '支持 AI 生成方案和手动勾选字幕两种方式；结果自动登记为作品素材。'
    },
    {
      id: 'drama-mix',
      group: 'creative',
      icon: '▥',
      title: '短剧混剪',
      tags: ['整部剧集', '剧情精剪', '高光提取'],
      description:
        '导入整部短剧，按集转写后用剧情精剪或高光提取生成多组方案；保留原片原声，逐组渲染。',
      surface: 'plan',
      cta: '打开方案工作台',
      hint: '期望时长、组数、评分和片段顺序都能在方案页调整。'
    },
    {
      id: 'jianying-draft',
      group: 'creative',
      icon: '▤',
      title: '剪映成稿',
      tags: ['已完成视频', '沿用原剪辑', '手动精修'],
      description:
        '选择软件里已制作的项目和完成结果，直接加入剪映继续优化，不用重新挑素材或排时间线。',
      surface: 'editor',
      cta: '选择已完成结果',
      hint: '沿用成片对应的剪辑；按结果保留原轨道或完整画面效果，再到剪映精修。'
    },
    {
      id: 'file-rename',
      group: 'utility',
      icon: '⇄',
      title: '文件批量改名',
      tags: ['统一命名', '查找替换', '前后缀'],
      description: '统一命名、查找替换、前后缀与日期命名；先预览再执行，只改文件名。',
      surface: 'rename',
      cta: '开始改名',
      hint: '选择文件夹，预览后执行批量改名。'
    },
    {
      id: 'subtitle',
      group: 'utility',
      icon: '≡',
      title: '字幕识别',
      tags: ['本机转写', '句级', '字幕'],
      description: '在工作台选择视频或音频，本机转写音轨，生成可复制的 SRT 字幕。',
      surface: 'editor',
      cta: '进入工作台',
      hint: '在剪辑工具里选择视频/音频，本机转写后复制 SRT。'
    },
    {
      id: 'poster',
      group: 'utility',
      icon: '▧',
      title: '大字报设计',
      tags: ['模板', '文字排版', '海报'],
      description: '21 套大字报模板，输入标题/副标题/行动号召，实时预览并导出 PNG。',
      surface: 'poster',
      cta: '打开模板',
      hint: '21 套大字报预设；可调字号、字间距、行间距和背景。'
    },
    {
      id: 'image-to-video',
      group: 'utility',
      icon: '▦',
      title: '图片转视频',
      tags: ['批量图片', '画布', '素材生产'],
      description: '把图片按顺序放进视频画布或时间线，生成可剪辑的素材片段。',
      surface: 'editor',
      cta: '进入工作台',
      hint: '在剪辑工具里选择图片，设置时长和画幅后生成。'
    }
  ]);
  const GROUPS = Object.freeze([
    {
      id: 'creative',
      title: '创作中心',
      note: '把分镜、素材和文案带进同一套剪辑流程。'
    },
    {
      id: 'utility',
      title: '效率工具',
      note: '围绕素材和成片的前后处理。'
    }
  ]);
  const byId = (id) => CAPABILITIES.find((entry) => entry.id === id) || null;
  const list = () => CAPABILITIES.slice();
  const CAPABILITY_SVGS = Object.freeze({
    'ai-smart-mix':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 5.2L19.5 10l-5.3 1.8L12 17l-2.2-5.2L4.5 10l5.3-1.8L12 3z"/><path d="M18.5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z"/></svg>',
    'video-effects':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16M7 7l10 10"/></svg>',
    'video-mix':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4M10.5 9.8l4 2.2-4 2.2V9.8z"/></svg>',
    'category-mix':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><path d="M13.5 17.25h7.5M17.25 13.5v7.5"/></svg>',
    'text-rewrite':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>',
    'live-clip':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4.2-4.2M9.5 8.8l3.8 2.2-3.8 2.2V8.8z"/></svg>',
    'drama-mix':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6z"/><path d="M4 6l2.5-3h11L20 6M9 3l-1.5 3M15 3l-1.5 3M10 11l4 2.5-4 2.5V11z"/></svg>',
    'jianying-draft':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="6.5" cy="7" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><path d="M8.6 8.4L20 17M8.6 15.6L20 7"/></svg>',
    'file-rename':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h12l-3-3M20 17H8l3 3"/><path d="M4 13h7M13 11h7"/></svg>',
    subtitle:
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 11h4M13 11h4M7 15h6M15 15h2"/></svg>',
    poster:
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 8h8M12 8v8M8 18h8"/></svg>',
    'image-to-video':
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-4.5-4.5-5 5-2.5-2.5L3 18"/></svg>'
  });
  function iconMarkup(capability) {
    return CAPABILITY_SVGS[capability.id] || esc(capability.icon);
  }
  function cardMarkup(capability) {
    return `<button type="button" class="video-capability-card" data-video-capability="${esc(capability.id)}" data-surface="${esc(capability.surface)}"><span class="video-capability-icon vc-ico-${esc(capability.id)}" aria-hidden="true">${iconMarkup(capability)}</span><span class="video-capability-copy"><strong>${esc(capability.title)}</strong><span class="video-capability-tags">${capability.tags.map((tag) => `<span>${esc(tag)}</span>`).join('')}</span><span class="video-capability-desc">${esc(capability.description)}</span></span><span class="video-capability-go">${esc(capability.cta)} →</span></button>`;
  }
  function groupMarkup(group) {
    const entries = CAPABILITIES.filter((entry) => entry.group === group.id);
    return `<section class="video-capability-group" data-video-capability-group="${esc(group.id)}"><div class="video-capability-group-head"><h4>${esc(group.title)}</h4><span class="badge">${entries.length}</span><small>${esc(group.note)}</small></div><div class="video-capability-grid ${esc(group.id)}">${entries.map(cardMarkup).join('')}</div></section>`;
  }
  function renderPanel({ open = true } = {}) {
    const expanded = open !== false;
    return `<section class="video-capabilities${expanded ? ' open' : ''}" data-video-capabilities aria-label="视频剪辑能力"><header class="video-capabilities-head"><div><span class="badge">剪辑能力</span><h3>能做哪些剪辑？</h3><p>选择需要的功能，再选素材来源。</p></div><button type="button" class="subtle" data-video-cap-toggle aria-expanded="${expanded}" aria-controls="video-capability-body">${expanded ? '收起能力 ▴' : '展开能力 ▾'}</button></header><div class="video-capabilities-body" id="video-capability-body" aria-hidden="${!expanded}"${expanded ? '' : ' inert'}><div class="video-capabilities-inner">${GROUPS.map(groupMarkup).join('')}</div></div></section>`;
  }
  return { CAPABILITIES, GROUPS, byId, list, renderPanel, cardMarkup };
});
