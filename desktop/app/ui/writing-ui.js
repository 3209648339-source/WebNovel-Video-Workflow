/* Guided writing requests and durable, inspectable in-app writing runs. */
(function (global) {
  'use strict';
  let hooks = {};
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const uid = () => global.crypto.randomUUID();
  const KINDS = { short: '短篇小说', long: '长篇小说', article: '公众号文章' };
  const STEP_TITLES = {
    reference: '理解要求与参考',
    reader: '目标读者与阅读需求',
    author: '本篇创作声音',
    proposal: '完整核心方案',
    volume: '当前卷方案',
    volume_review: '当前卷回顾与确认',
    outline: '章节与因果规划',
    execution_card: '当前章节执行卡',
    draft: '正文写作',
    state: '章节事实与承接状态',
    review: '独立编辑审读',
    discussion: '讨论与修正',
    final_review: '同版复验',
    packaging: '导语与标题',
    delivery: '候选交稿',
    first_half: '前半正文与检查',
    plan_review: '方案独立审读',
    state_review: '章节事实核对'
  };
  const MATERIAL_TYPES = {
    ...STEP_TITLES,
    provider_interrupted_response: '未完成响应片段（不可采用）',
    partial_manuscript: '前半正文',
    manuscript: '完整正文',
    chapter: '章节正文',
    article: '文章正文',
    editor_report: '编辑审读原始报告',
    plan_editor_report: '方案独立审读报告',
    editor_error: '编辑未完成记录',
    review_summary: '审读与问题汇总',
    revision: '修正版本',
    checks: '规则候选检查',
    user_feedback: '用户补充要求',
    skill_manifest: '本轮写作技能版本',
    skill_refresh: '写作技能更新记录',
    craft_signals: '语气与段面检查线索'
  };
  const STATUS = {
    queued: '等待执行',
    running: '正在创作',
    awaiting_approval: '等你确认方案',
    waiting_approval: '等你确认方案',
    ready_for_user: '交稿待你审阅',
    needs_review: '有问题需要处理',
    failed: '执行失败',
    interrupted: '上次执行已中断',
    cancelled: '已停止',
    adopted: '已采用本版',
    historical: '历史记录'
  };
  const RESEARCH_TITLES = {
    research_plan: '确定取材方向',
    research_search: '搜索公开素材',
    research_select: '筛选本篇资料',
    research_read: '阅读来源原文',
    research_assess: '理解材料与创作转化',
    research_evidence: '取材来源与阅读范围',
    research_retry_authorization: '重试本次取材调用'
  };
  Object.assign(STEP_TITLES, RESEARCH_TITLES);
  Object.assign(MATERIAL_TYPES, RESEARCH_TITLES);
  const CONTINUITY_TITLES = {
    short_state: '核对本章事实与承接',
    short_early_read: '本章提前阅读与修正',
    short_state_invalidated: '重新核对受影响的章节状态'
  };
  Object.assign(STEP_TITLES, CONTINUITY_TITLES);
  Object.assign(MATERIAL_TYPES, CONTINUITY_TITLES);
  const ACTIVE = new Set(['queued', 'running']);
  const SCORE_POLICY = 'shengjiang.scored-review.v2';
  // Display counterpart of core/writing-score-policy.cjs; exercised against the
  // central contract in renderer tests. The browser cannot require Node code.
  function displayScorePolicy(count) {
    if (![1, 2, 3].includes(count)) return null;
    return {
      threshold: count === 2 ? 70 : 90,
      comparison: '>=',
      selectedEditors: count,
      requiredPasses: count === 1 ? 1 : 2,
      description:
        count === 1
          ? '1位编辑：主编评分至少90分。'
          : count === 2
            ? '2位编辑：两位评分分别至少70分。'
            : '3位编辑：至少两位评分分别至少90分，不要求三位全部达线。'
    };
  }
  function scoreRuleText(count) {
    return displayScorePolicy(count)?.description || '编辑人数尚未核对，不能判断评分门槛。';
  }
  function substantiveFeedbackComplete(quality) {
    return (
      quality?.substantiveFeedbackResolved === true &&
      quality.unresolvedSubstantiveCount === 0 &&
      (quality.pendingSubstantiveFeedback === undefined ||
        (Array.isArray(quality.pendingSubstantiveFeedback) &&
          quality.pendingSubstantiveFeedback.length === 0))
    );
  }
  function historicalScoreNote(quality) {
    return quality?.schema === 'shengjiang.scored-review.v1'
      ? '历史评分采用旧口径：单席>70、两席或三席各>50。原分数保留，不代表本轮新标准通过。'
      : '历史评分或尚未绑定当前评分政策：原分数保留，不据此判定本轮通过。';
  }
  const CREATION_PHASES = [
    {
      id: 'reference',
      title: '素材与参考',
      steps: [
        'research_plan',
        'research_search',
        'research_select',
        'research_read',
        'research_assess',
        'research_evidence',
        'reference'
      ]
    },
    { id: 'reader', title: '典型读者', steps: ['reader'] },
    {
      id: 'author',
      title: '典型作者',
      steps: ['author', 'proposal', 'volume', 'outline', 'volume_review', 'plan_review']
    },
    {
      id: 'draft',
      title: '成稿',
      steps: [
        'execution_card',
        'draft',
        'state',
        'state_review',
        'short_state',
        'short_early_read',
        'short_state_invalidated',
        'review',
        'discussion',
        'revision',
        'final_review',
        'checks',
        'review_summary',
        'first_half'
      ]
    },
    { id: 'packaging', title: '包装', steps: ['packaging', 'delivery'] }
  ];
  const SHORT_WORKBENCH_PHASE_TITLES = [
    '提炼风格与取材',
    '方案与立意定调',
    '导语、首章与五套书名',
    '全文全自动写作',
    '成稿质检与交付'
  ];
  const SHORT_KERNELS = Object.freeze([
    { name: '正能量结局', tag: '通用' },
    { name: '公道与底线' },
    { name: '手艺与真本事' },
    { name: '血亲守护与清醒' },
    { name: '逆境翻盘成长' },
    { name: '拆穿骗局求真' },
    { name: '代际和解与担当' }
  ]);
  const TOMATO_SHORT_CATEGORIES = Object.freeze([
    '男生生活', '婚姻家庭', '女生生活', '现实情感', '男生情感', '现言甜宠', '豪门总裁',
    '古风世情', '青春虐恋', '玄幻仙侠', '悬疑惊悚', '脑洞', '虐心婚恋', '宫斗宅斗',
    '男频衍生', '养崽文', '年代', '历史古代', '女频衍生', '都市日常', '科幻末世',
    '历史武侠', '悬疑灵异', '现实生活', '成功励志', '自然探险', '其他'
  ]);
  const TOMATO_SHORT_TAG_GROUPS = Object.freeze({
    热门强爽: [
      '反转', '打脸', '打脸逆袭', '逆袭', '爽文', '大女主', '女性成长', '励志', '救赎', '搞笑',
      '真假千金', '复仇', '现言复仇', '团宠', '万人迷', '热血', '升级流', '金手指', '系统'
    ],
    家庭婚恋: [
      '家庭', '婚恋', '婆媳', '社会伦理', '先婚后爱', '先虐后甜', '破镜重圆', '甜宠',
      '暗恋', '青梅竹马', '姐弟恋', '白月光', '替身', '追妻', '追妻火葬场', '追夫', '追夫火葬场',
      '虐恋', '虐文', '纯爱', '豪门', '霸总', '病娇', '女配', '萌宝', '奶爸', '赘婿'
    ],
    悬疑脑洞: [
      '民间奇闻', '规则怪谈', '悬疑', '推理', '惊悚', '奇妙物语', '重生', '穿越', '无限流',
      '求生', '犯罪', '科幻', '星际', '末日', '末世', '丧尸', '狼人', '都市异能', '玄学'
    ],
    古风年代: ['古代', '古代言情', '架空', '历史', '民国', '武侠', '仙侠', '玄幻', '幻想言情', '基建'],
    职业身份: [
      '现代', '现代言情', '都市江湖', '黑道', '神医', '鉴宝', '外卖员', '医生', '职场', '仕途',
      '娱乐圈', '明星', '直播', '校园', '校霸', '特种兵'
    ],
    衍生同人: [
      '同人', '游戏动漫', '影视', '红楼衍生', '三国衍生', '水浒衍生', '西游', '甄嬛衍生',
      '如懿衍生', '十日衍生', '斩神'
    ]
  });
  const TOMATO_SHORT_QUICK_TAGS = Object.freeze([
    '反转', '打脸逆袭', '民间奇闻', '真假千金', '婆媳', '家庭', '女性成长', '推理', '规则怪谈', '复仇', '救赎', '重生'
  ]);
  const TOMATO_SHORT_PREFS = Object.freeze([
    '第一人称', '第三人称', '不原谅恶有恶报', '去系统靠真本事', '快节奏强钩子', '全篇纯大白话'
  ]);
  const isCurrentShortWorkbench = (run) =>
    run?.input?.shortWorkflowVersion === 'reignix.short-workbench.v2';
  function writingStepTitle(run, stepId = run.currentStep, fallback = run.currentStepTitle) {
    if (stepId === 'reference' && run.input?.marketTopic) return '选题与市场取材';
    if (stepId === 'review' && isCurrentShortWorkbench(run)) return '终审';
    return fallback || STEP_TITLES[stepId] || '';
  }
  function currentReviewPhase(run) {
    const reviewing = [
        'review',
        'discussion',
        'revision',
        'final_review',
        'checks',
        'review_summary'
      ].includes(run.currentStep),
      target =
        run.scoreCheckpoint?.schema === 'shengjiang.score-checkpoint.v1'
          ? run.scoreCheckpoint.targetKey
          : '';
    // A saved packaging artifact may belong to an earlier attempt. Only the
    // current review checkpoint identifies whether this attempt includes it.
    const packaged = reviewing && /^body:current_body:0:(?:true|article)$/.test(target || ''),
      bodyOnly =
        reviewing && /^body:(?:current_body|first_half|second_half):\d+:false$/.test(target || '');
    return {
      step: packaged ? 'packaging' : run.currentStep,
      scope: packaged ? 'packaged' : bodyOnly ? 'body' : null,
      label: packaged ? '（正文与包装）' : bodyOnly ? '（正文）' : ''
    };
  }
  const MATERIAL_LABELS = {
    title: '标题',
    name: '名称',
    summary: '总结',
    analysis: '分析',
    structure: '结构',
    audience: '读者',
    readers: '读者',
    reader: '读者',
    profile: '工作画像',
    readerProfile: '读者画像',
    authorProfile: '作者画像',
    core: '核心',
    hook: '钩子',
    hooks: '钩子',
    premise: '故事前提',
    conflict: '冲突',
    goal: '目标',
    motivation: '动机',
    characters: '人物',
    protagonist: '主角',
    antagonist: '对手',
    plot: '主线',
    ending: '结局',
    tags: '标签',
    theme: '主题',
    evidence: '原文依据',
    reason: '理由',
    needs: '需求',
    fears: '顾虑',
    expectations: '阅读期待',
    voice: '语言与声纹',
    style: '写法',
    tone: '口吻',
    constraints: '约束',
    methods: '可迁移方法',
    methodsToUse: '本篇采用方法',
    innovations: '创新',
    source: '来源',
    boundaries: '适用边界',
    chapters: '章节',
    number: '序号',
    purpose: '作用',
    titles: '候选标题',
    description: '说明',
    content: '内容',
    text: '内容',
    body: '正文',
    guide: '导语',
    blurb: '简介',
    intro: '导语',
    payoff: '回报',
    handoff: '承接',
    knowledge: '知情边界',
    causalChange: '因果变化',
    opponent: '对手回应'
  };
  const marketEvidenceSources = new Map([
    ['input.idea', '创作想法'],
    ['input.lane', '题材方向'],
    ['input.narrativeMode', '叙述视角'],
    ['materials.project_brief.content.premise', '立项材料 · 故事前提'],
    ['materials.project_brief.content.readerPromise', '立项材料 · 给读者的长期承诺'],
    ['materials.project_brief.content.scope.创作边界', '立项材料 · 创作边界'],
    ['materials.project_brief.content.scope.全书规模', '立项材料 · 全书规模']
  ]);
  function materialView(content, stepId) {
    const host = element('div', 'wr-inline-reading');
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {}
    if (stepId === 'market_evidence' && Array.isArray(parsed?.evidence)) {
      for (const item of parsed.evidence) {
        if (!item || typeof item !== 'object') continue;
        if (marketEvidenceSources.has(item.source))
          item.source = marketEvidenceSources.get(item.source);
        if (item.sourceType === 'user_provided') item.sourceType = '用户提供';
      }
    }
    if (
      parsed?.schema === 'shengjiang.author-expression.v1' &&
      parsed.authority === 'software_runtime' &&
      parsed.payload &&
      typeof parsed.payload === 'object'
    ) {
      const p = parsed.payload,
        fields = {
          idea: '创作想法',
          requirements: '补充要求',
          topic: '主题',
          lane: '题材方向',
          audience: '读者',
          stance: '立场',
          tone: '口吻'
        };
      parsed = {
        输入依据: (Array.isArray(p.inputEvidence) ? p.inputEvidence : []).map((e) => ({
          来源: fields[e.field] || e.field,
          原句: e.quote
        })),
        表达选择: (Array.isArray(p.choices) ? p.choices : []).map((c) => ({
          选择: c.choice,
          理由: c.reason
        })),
        待定项: Array.isArray(p.unknowns) ? p.unknowns : []
      };
    }
    if (!parsed || typeof parsed !== 'object') {
      let code = false,
        buffer = [],
        paragraph = [];
      const flushParagraph = () => {
        if (paragraph.length) {
          host.append(element('p', '', paragraph.join('\n')));
          paragraph = [];
        }
      };
      for (const line of String(content).split(/\r?\n/)) {
        if (/^```/.test(line)) {
          flushParagraph();
          if (code) {
            host.append(element('pre', 'wr-inline-prose', buffer.join('\n')));
            buffer = [];
          }
          code = !code;
          continue;
        }
        if (code) {
          buffer.push(line);
          continue;
        }
        if (!line.trim()) {
          flushParagraph();
          continue;
        }
        const heading = line.match(/^#{1,6}\s+(.+)$/);
        if (heading) {
          flushParagraph();
          host.append(element('h4', '', heading[1]));
          continue;
        }
        paragraph.push(line);
      }
      flushParagraph();
      if (buffer.length) host.append(element('pre', 'wr-inline-prose', buffer.join('\n')));
      return host;
    }
    function append(parent, value, depth = 0) {
      if (value === null || value === undefined) return;
      if (typeof value !== 'object') {
        parent.append(element('p', '', String(value)));
        return;
      }
      if (depth > 12) {
        parent.append(element('pre', 'wr-inline-prose', JSON.stringify(value, null, 2)));
        return;
      }
      if (Array.isArray(value)) {
        if (!value.length && stepId === 'market_evidence') {
          parent.append(element('p', '', '暂无条目'));
          return;
        }
        const items = element('ol', 'wr-inline-list');
        for (const item of value) {
          const li = element('li');
          append(li, item, depth + 1);
          items.append(li);
        }
        parent.append(items);
        return;
      }
      for (const [key, child] of Object.entries(value)) {
        if (depth === 0 && key === 'schema') continue;
        const block = element('section', 'wr-inline-field');
        block.append(
          element(
            depth === 0 ? 'h4' : 'strong',
            '',
            MATERIAL_LABELS[key] || global.SJLongformUI?.materialLabels?.[key] || key
          )
        );
        append(block, child, depth + 1);
        parent.append(block);
      }
    }
    append(host, parsed);
    return host;
  }
  const list = (value, key) => (Array.isArray(value) ? value : value?.[key] || []);
  const runOf = (value) => value?.run || value?.task || value;
  const command = (name, args = {}, isCurrent) => {
    if (typeof hooks.command !== 'function')
      throw new Error('创作工作流尚未连接，请重新打开软件。');
    return hooks.command(name, args, isCurrent);
  };
  const countWords = (value) => [...String(value || '').replace(/\s/g, '')].length;
  function element(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function button(text, fn, primary = false) {
    const b = element('button', primary ? 'wr-primary' : '', text);
    b.type = 'button';
    b.onclick = fn;
    if (
      [
        '关闭',
        '取消',
        '查看全文',
        '阅读这次编辑意见',
        '刷新进度',
        '刷新正文',
        '手机排版',
        '宽屏阅读'
      ].includes(text)
    )
      b.dataset.accessView = 'true';
    return b;
  }
  function selectOptions(select, items, value) {
    select.replaceChildren();
    for (const item of items) {
      const option = element('option', '', item[1]);
      option.value = item[0];
      select.append(option);
    }
    if (value !== undefined) select.value = String(value);
  }
  function field(parent, title, name, tag = 'input', value = '', hint) {
    const label = element('label', 'wr-field'),
      caption = element('span', 'wr-field-label', title),
      input = element(tag);
    input.name = name;
    if (tag !== 'select') input.value = value;
    if (tag === 'textarea') {
      input.rows = 5;
      input.spellcheck = false;
    }
    label.append(caption, input);
    if (hint) label.append(element('small', 'wr-hint', hint));
    parent.append(label);
    return input;
  }
  function dialog(title, className = '', topicOwner, page) {
    const el = element('dialog', 'wr-dialog ' + className),
      form = element('form', 'wr-dialog-form'),
      head = element('header', 'wr-dialog-head'),
      body = element('div', 'wr-dialog-body'),
      feedback = element('p', 'wr-feedback'),
      footer = element('footer', 'wr-dialog-footer');
    head.append(element('h2', '', title));
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    form.append(head, body, feedback, footer);
    el.append(form);
    el.setAttribute('aria-label', title);
    const inline = page?.root;
    if (inline) {
      el.classList.add('wr-start-page');
      inline.append(el);
    } else document.body.append(el);
    let closed = false,
      pending = false,
      suspended = false,
      edited = false;
    if (inline) {
      const markEdited = () => {
        edited = true;
      };
      form.addEventListener('input', markEdited);
      form.addEventListener('change', markEdited);
    }
    const cleanups = new Set(),
      cleanup = () => {
        for (const fn of cleanups) {
          try {
            fn();
          } catch {}
        }
        cleanups.clear();
      },
      close = () => {
        if (closed || pending) return;
        closed = true;
        cleanup();
        el.close();
        el.remove();
      };
    const requestDiscard = () => {
      if (closed || pending) return;
      if (
        inline &&
        !global.confirm('确定放弃这份尚未建立作品的草稿吗？当前填写将被清空；点击“取消”继续填写。')
      )
        return;
      close();
    };
    const dismiss = button(inline ? '放弃草稿' : '关闭', requestDiscard);
    dismiss.setAttribute('aria-label', inline ? '放弃' + title + '草稿' : '关闭' + title);
    head.append(dismiss);
    el.addEventListener('cancel', (e) => {
      e.preventDefault();
      requestDiscard();
    });
    el.addEventListener('close', () => {
      cleanup();
      if (!closed) {
        closed = true;
        el.remove();
      }
    });
    if (topicOwner) {
      const hideOnAccountChange = () => {
        if (!topicOwner()) el.close();
      };
      global.addEventListener('sj-access-changed', hideOnAccountChange);
      cleanups.add(() => global.removeEventListener('sj-access-changed', hideOnAccountChange));
    }
    form.onsubmit = (e) => e.preventDefault();
    if (inline) el.setAttribute('open', '');
    else el.showModal();
    const view = {
      el,
      form,
      head,
      body,
      footer,
      feedback,
      close,
      requestDiscard,
      suspend({ force = false } = {}) {
        if (closed) return;
        if (pending && !force) return false;
        suspended = true;
        if (view.getDraft && (edited || page?.keepDraft)) page?.onPreserve?.(view.getDraft());
        closed = true;
        cleanup();
        el.close();
        el.remove();
      },
      get suspended() {
        return suspended;
      },
      onClose(fn) {
        if (closed) fn();
        else cleanups.add(fn);
      },
      get closed() {
        return closed;
      },
      get pending() {
        return pending;
      },
      lock(value) {
        pending = value;
        el.querySelectorAll('button,input,textarea,select').forEach((n) => {
          if (value) {
            n.dataset.wrDisabled = n.disabled ? 'true' : 'false';
            n.disabled = true;
          } else {
            n.disabled = n.dataset.wrDisabled === 'true';
            delete n.dataset.wrDisabled;
          }
        });
      }
    };
    page?.onMount?.(view);
    return view;
  }
  function showError(target, error) {
    target.textContent = error?.message || String(error);
    target.classList.add('wr-error');
  }
  const PRIVATE_REVIEW_CRAFTS = [
    ['article', '文章'],
    ['short-fiction', '短篇小说'],
    ['long-fiction', '长篇小说'],
    ['id-short-fiction', '印尼语短篇小说'],
    ['id-long-fiction', '印尼语长篇小说']
  ];
  const PRIVATE_REVIEW_CATEGORIES = {
    'missing-setup': '前置信息不足',
    'unclear-stakes': '人物面临的得失不清楚',
    'abrupt-transition': '转场突兀'
  };
  function openPrivateReview(binding, kind, isCurrent) {
    const d = dialog('私用片段审读', '', isCurrent);
    const craft = field(d.body, '审读类型', 'craft', 'select');
    selectOptions(craft, PRIVATE_REVIEW_CRAFTS, { short: 'short-fiction', long: 'long-fiction' }[kind] || 'article');
    const excerpt = field(d.body, '粘贴需要审读的片段', 'excerpt', 'textarea');
    const goal = field(d.body, '你希望核对什么', 'authorGoal', 'textarea');
    excerpt.maxLength = 12000;
    goal.maxLength = 2000;
    excerpt.required = goal.required = true;
    goal.rows = 3;
    const consent = element('input');
    consent.type = 'checkbox';
    const consentLabel = element('label');
    consentLabel.append(consent, element('span', '', '我同意把以上片段和审读目标发送给 REIGNIX 审读服务。'));
    d.body.append(consentLabel);
    const result = element('section', 'wr-inline-field');
    d.body.append(result);
    let attempt = null;
    let busy = false;
    const live = () => !d.closed && isCurrent();
    const clear = () => {
      excerpt.value = goal.value = '';
      consent.checked = false;
      attempt = null;
      result.replaceChildren();
    };
    d.onClose(clear);

    async function run(readReceipt) {
      if (busy || !live()) return;
      if (!readReceipt) {
        if (attempt || !consent.checked || !excerpt.value.trim() || !goal.value.trim()) {
          showError(d.feedback, new Error('请填写片段和审读目标，并确认本次发送。'));
          return;
        }
        attempt = { binding, requestId: uid(), craft: craft.value, excerpt: excerpt.value };
        craft.disabled = excerpt.disabled = goal.disabled = consent.disabled = true;
      }
      if (!attempt) return;
      busy = true;
      submit.disabled = receipt.disabled = true;
      receipt.hidden = false;
      d.feedback.classList.remove('wr-error');
      d.feedback.textContent = readReceipt ? '正在查询原审读回执…' : '正在审读这段文字…';
      try {
        const value = await command(
          readReceipt ? 'writing.privateReview.receipt' : 'writing.privateReview.submit',
          readReceipt ? attempt : { ...attempt, consent: true, authorGoal: goal.value },
          live
        );
        if (!live()) return;
        result.replaceChildren(element('h3', '', '片段审读结果'));
        if (value.status === 'no_findings') {
          result.append(element('p', '', '这段文字在本次审读范围内未发现问题。'));
        } else {
          const findings = element('ul', 'wr-inline-list');
          for (const { category, quote } of value.findings) {
            const row = element('li');
            row.append(
              element('strong', '', PRIVATE_REVIEW_CATEGORIES[category]),
              element('blockquote', 'wr-inline-prose', quote)
            );
            findings.append(row);
          }
          result.append(findings);
        }
        d.feedback.textContent = '';
        receipt.hidden = true;
      } catch (error) {
        if (live()) {
          showError(d.feedback, error);
          if (error?.code === 'MANAGED_WRITING_CONTEXT' ||
              (!readReceipt && error?.code === 'PRIVATE_REVIEW_INPUT')) {
            attempt = null;
            craft.disabled = excerpt.disabled = goal.disabled = consent.disabled = submit.disabled = false;
            receipt.hidden = true;
          }
        }
      } finally {
        busy = false;
        if (live()) receipt.disabled = false;
      }
    }
    const submit = button('发送片段审读', () => void run(false), true);
    const receipt = button('查询这次回执', () => void run(true));
    receipt.hidden = true;
    d.footer.append(receipt, submit);
    d.form.onsubmit = (event) => {
      event.preventDefault();
      if (!submit.disabled) void run(false);
    };
    return d;
  }

  function mountPrivateReviewEntry(host, kind, isCurrent) {
    const access = global.SJAccess;
    const owner = access?.accountId?.();
    if (!owner) return () => {};
    let disposed = false;
    let entry;
    let popup;
    const live = () => !disposed && host.isConnected && isCurrent() && access.accountId() === owner;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      if (entry) global.removeEventListener('sj-access-changed', check);
      popup?.close();
      entry?.remove();
    };
    const check = () => {
      if (!live()) dispose();
    };
    void Promise.resolve().then(() => command('writing.privateReview.status', {}, live)).then((capability) => {
      if (!live() || capability?.available !== true || typeof capability.binding !== 'string') return;
      entry = button('私用片段审读', () => {
        if (live() && (!popup || popup.closed)) popup = openPrivateReview(capability.binding, kind, live);
      });
      host.append(entry);
      global.addEventListener('sj-access-changed', check);
    }).catch(() => {});
    return dispose;
  }
  function message(target, text) {
    target.textContent = text;
    target.classList.remove('wr-error');
  }
  function providerLabel(p) {
    return [
      (p.modelDisplayLabel && p.accountName) || p.name || p.vendorId || '模型配置',
      p.modelDisplayLabel || p.model
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function preferredWritingChief(
    providers,
    defaultProvider,
    used = new Set(),
    writerProvider = ''
  ) {
    const available = providers.filter((p) => p.lastTest?.ok !== false && !used.has(p.id)),
      pro = (p) => p.model === 'k3.1-pro';
    return (
      available.find((p) => p.id === writerProvider) ||
      available.find((p) => p.vendorId === 'kimi-code' && pro(p)) ||
      available.find(pro) ||
      available.find((p) => p.id === defaultProvider) ||
      available[0]
    );
  }
  function writingBudgetProvider(p) {
    if (p.protocol !== 'openai') return false;
    let u;
    try {
      u = new URL(p.baseUrl);
    } catch {
      return false;
    }
    if (u.username || u.password || u.search || u.hash) return false;
    if (
      p.vendorId === 'deepseek' &&
      u.origin === 'https://api.deepseek.com' &&
      ['', '/', '/v1', '/v1/'].includes(u.pathname)
    )
      return ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-reasoner'].includes(p.model);
    if (
      p.vendorId === 'kimi-code' &&
      ['https://api.kimi.com', 'https://api.kimi.ai'].includes(u.origin) &&
      ['/coding/v1', '/coding/v1/'].includes(u.pathname)
    )
      return ['k3.1-pro', 'k3.1-pro-highspeed', 'k3', 'k3-256k', 'kimi-for-coding'].includes(
        p.model
      );
    return (
      p.vendorId === 'moonshot' &&
      ['https://api.moonshot.cn', 'https://api.moonshot.ai'].includes(u.origin) &&
      ['/v1', '/v1/'].includes(u.pathname) &&
      /thinking/i.test(p.model)
    );
  }

  function addBoardReference(parent, ctx, isActive, onlyBoard = false) {
    const mode = field(parent, '参考方式', 'referenceMode', 'select');
    selectOptions(
      mode,
      [
        ['novel', '参考小说'],
        ['board', '参考榜单']
      ],
      ctx.referenceLink ? 'board' : 'novel'
    );
    if (onlyBoard) {
      mode.value = 'board';
      mode.parentNode.hidden = true;
    }
    const novel = element('div', 'wr-reference-novel');
    const board = element('div', 'wr-reference-board');
    parent.append(novel, board);
    const link = field(
      board,
      '榜单参考链接',
      'referenceLink',
      'input',
      ctx.referenceLink || '',
      '在情报网选中条目后复制其参考链接。'
    );
    link.maxLength = 150;
    const status = element('p', 'wr-hint');
    status.setAttribute('role', 'status');
    const result = element('div', 'wr-reference-result');
    let resolved;
    let ticket = 0;
    const identify = button('识别链接', async () => {
      const value = link.value.trim();
      if (!/^reignix:\/\/reference\/[A-Za-z0-9_-]+$/.test(value)) {
        status.textContent = '请粘贴从榜单生成的条目链接。';
        return;
      }
      const currentTicket = ++ticket;
      const isCurrent = () => isActive() && currentTicket === ticket && link.value.trim() === value;
      identify.disabled = true;
      status.textContent = '正在读取本机已保存的榜单条目…';
      try {
        const item = await command('research.reference.resolve', { link: value }, isCurrent);
        if (!isCurrent()) return;
        if (item?.link !== value) throw Error('未找到对应的榜单参考。');
        resolved = item;
        const summary = [item.title, item.author, item.sourceName].filter(Boolean).join(' · ');
        result.replaceChildren(element('strong', '', summary));
        const metricLabels = {
          readCount: '在读',
          readingCount: '在读',
          readers: '在读',
          read_count: '在读',
          wordCount: '字数',
          word_count: '字数',
          words: '字数',
          score: '评分',
          rating: '评分',
          heat: '热度',
          hot: '热度',
          likes: '点赞',
          likeCount: '点赞',
          comments: '评论',
          commentCount: '评论',
          views: '播放',
          viewCount: '播放',
          favorites: '收藏',
          rank: '排名'
        };
        const metrics = [
          ...new Set(
            Object.entries(item.metrics || {})
              .filter(
                ([key, metric]) =>
                  (metricLabels[key] || /[\u3400-\u9fff]/u.test(key)) &&
                  (typeof metric === 'string' || typeof metric === 'number')
              )
              .map(([key, metric]) => `${metricLabels[key] || key} ${metric}`)
          )
        ];
        const ranking = [item.rank ? `榜单第 ${item.rank} 名` : '', ...metrics].filter(Boolean);
        if (ranking.length) result.append(element('p', 'wr-hint', ranking.join(' · ')));
        if (item.excerpt) result.append(element('p', '', item.excerpt));
        if (item.content) {
          const details = element('details');
          details.append(
            element(
              'summary',
              '',
              item.contentKind === 'novel' ? '查看已取得的小说原文' : '查看已取得的媒体资料'
            )
          );
          details.append(element('p', 'wr-reference-text', item.content));
          result.append(details);
        }
        if (item.sourceUrl)
          result.append(
            button('打开来源 ↗', async () => {
              if (!isCurrent()) return;
              try {
                await command('research.public.open', { referenceLink: value }, isCurrent);
              } catch (error) {
                if (isCurrent()) status.textContent = error.message;
              }
            })
          );
        status.textContent = item.content
          ? '已识别这条榜单参考。'
          : '已识别来源资料。该条目未提供可用原文，可打开来源或补充原文。';
      } catch (error) {
        if (isCurrent()) status.textContent = error.message || '暂时无法识别这条榜单参考。';
      } finally {
        if (isCurrent()) identify.disabled = false;
      }
    });
    board.append(identify, status, result);
    const supplement = field(
      board,
      '补充原文（可选）',
      'referenceSupplement',
      'textarea',
      '',
      '来源没有提供全文时，可以粘贴已取得的原文。'
    );
    let supplementLink = ctx.draft?.referenceSupplementLink || '';
    supplement.addEventListener('input', () => {
      supplementLink = link.value.trim();
    });
    link.addEventListener('input', () => {
      ticket++;
      identify.disabled = false;
      resolved = null;
      status.textContent = '';
      result.replaceChildren();
    });
    function sync() {
      novel.hidden = mode.value === 'board';
      board.hidden = !novel.hidden;
    }
    mode.addEventListener('change', sync);
    sync();
    return {
      novel,
      mode,
      link,
      supplement,
      supplementLink: () => supplementLink,
      sync,
      read() {
        if (mode.value !== 'board' || !link.value.trim()) return null;
        if (resolved?.link !== link.value.trim()) throw Error('请先识别本次使用的榜单参考链接。');
        const manual = supplement.value.trim();
        if (manual && supplementLink !== resolved.link)
          throw Error('补充原文属于另一条链接。请核对后重新粘贴，或清空补充原文。');
        return {
          title: resolved.title || '榜单参考',
          content: manual || resolved.content || '',
          sourceInfo: [resolved.link, resolved.sourceName, resolved.sourceUrl]
            .filter(Boolean)
            .join('\n'),
          completeness: manual || !resolved.content ? 'unknown' : 'excerpt'
        };
      }
    };
  }

  async function openStart(ctx = {}) {
    if (ctx.kind === 'article') throw Error('文章创作已移除。已有文章仍可从“我的作品”查看和导出。');
    if (ctx.kind === 'long') {
      if (!global.SJLongformUI) throw Error('长篇模块未加载，请更新或重新打开软件。');
      const view = await global.SJLongformUI.openStart(ctx, {
        element,
        button,
        field,
        selectOptions,
        dialog,
        command,
        providerLabel,
        preferredWritingChief,
        onConfigureModels: hooks.onConfigureModels,
        onError: hooks.onError
      });
      view.onClose(mountPrivateReviewEntry(view.head, 'long', () => !view.closed && ctx.topicOwner?.() !== false));
      return view;
    }
    const kind = KINDS[ctx.kind] ? ctx.kind : 'short',
      fiction = kind !== 'article',
      restored = [1, 2].includes(ctx.draft?.version) && ctx.draft.kind === kind ? ctx.draft : null,
      shortWorkbench = kind === 'short' && !!ctx.page,
      d = dialog(
        shortWorkbench ? '中/短篇创作' : '新建' + KINDS[kind],
        shortWorkbench ? 'wr-start-dialog wr-short-workbench' : 'wr-start-dialog',
        ctx.topicOwner,
        ctx.page
      );
    d.onClose(mountPrivateReviewEntry(d.head, kind, () => !d.closed && ctx.topicOwner?.() !== false));
    if (shortWorkbench && typeof ctx.page.onHistory === 'function') {
      const history = button('我的作品', () => void ctx.page.onHistory());
      history.dataset.accessView = 'true';
      d.head.insertBefore(history, d.head.querySelector('button'));
    }
    if (shortWorkbench && (ctx.page.onResumeTask || ctx.page.onHistory)) {
      const savedTasks = element('section', 'wr-start-draft-note');
      savedTasks.hidden = true;
      d.body.append(savedTasks);
      void (async () => {
        try {
          const snapshot = await command('app.state');
          if (d.closed || ctx.topicOwner?.() === false) return;
          const projects = (snapshot.projects || []).filter((p) => p.creation?.kind === 'short');
          const results = await Promise.allSettled(
            projects.map(async (project) => {
              const list = await command('writing.list', { projectId: project.id });
              return (list.items || []).map((run) => ({ run, project }));
            })
          );
          if (d.closed || ctx.topicOwner?.() === false) return;
          const unfinished = results
            .flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
            .filter(({ run }) => {
              if (['adopted', 'historical'].includes(run.status)) return false;
              const candidateId = run.finalArtifactId || run.deliveryArtifactId;
              const candidateSha =
                run.artifacts?.find((artifact) => artifact.id === candidateId)?.sha256 ||
                (candidateId ? run.quality?.artifactSha256 : null);
              return !(
                run.status === 'ready_for_user' &&
                run.adoptedSha &&
                candidateSha === run.adoptedSha
              );
            })
            .sort((a, b) =>
              String(b.run.updatedAt || b.run.createdAt || '').localeCompare(
                String(a.run.updatedAt || a.run.createdAt || '')
              )
            )
            .slice(0, 3);
          if (!unfinished.length) return;
          savedTasks.hidden = false;
          savedTasks.append(element('strong', '', '继续已有作品'));
          for (const { run, project } of unfinished) {
            const row = element('div', 'wr-actions');
            row.append(
              element(
                'span',
                '',
                `${project.name || '未命名短篇'} · ${STATUS[run.status] || '已保存'}`
              )
            );
            const open = button(
              run.status === 'ready_for_user' ? '查看候选稿' : '打开已保存任务',
              async () => {
                try {
                  await (ctx.page.onResumeTask ? ctx.page.onResumeTask(run) : ctx.page.onHistory());
                } catch (error) {
                  if (!d.closed) showError(d.feedback, error);
                }
              }
            );
            open.dataset.accessView = 'true';
            row.append(open);
            savedTasks.append(row);
          }
        } catch (error) {
          if (!d.closed && ctx.topicOwner?.() !== false) {
            savedTasks.hidden = false;
            savedTasks.textContent = '暂时无法读取已有任务，可从“我的作品”打开已保存的作品。';
          }
        }
      })();
    }
    if (restored)
      d.body.append(
        element(
          'p',
          'wr-start-draft-note',
          shortWorkbench && restored.values?.market === '印尼'
            ? '已恢复旧草稿的参考文和创作要求。当前短篇创作台生成中文作品，请核对材料后再开始。'
            : '已恢复离开前填写的创作要求和模型选择。确认后点击开始创作。'
        )
      );
    d.body.append(
      element(
        'p',
        'wr-lead',
        shortWorkbench
          ? '纯改编路线（8千—3万字）：选定辅助选题，按需附参考风格（仅提取题材语感与节奏指纹，严禁复刻剧情），完成立意与标签定调后由墨生执笔并交付导语、正文与五套候选书名。'
          : kind === 'short'
            ? '给出故事想法、想表达的情绪或参考文。可以让助手主动寻找真实素材，再提出本篇方案、创作并检查修正。'
            : kind === 'long'
              ? '给出参考文或想法，内置助手建立全书与当前卷方案，再按本轮章数写作、审读和核对承接。'
              : '给出赛道、选题或参考材料，可以让助手主动查找资料。先确认文章方案，之后写作和检查，交回给你审阅。'
      )
    );
    const formBody = element('div', 'wr-request-fields'),
      advanced = element('details', 'wr-advanced');
    advanced.append(
      element('summary', '', shortWorkbench ? '创作模型与更多设置' : '更多设置（可选）')
    );
    if (shortWorkbench) {
      const steps = element('ol', 'wr-short-steps');
      steps.setAttribute('aria-label', '五步创作流程');
      for (const [index, title] of SHORT_WORKBENCH_PHASE_TITLES.entries()) {
        const step = element('li', index === 0 ? 'is-current' : '');
        step.append(element('span', '', String(index + 1)), element('strong', '', title));
        if (index === 0) step.setAttribute('aria-current', 'step');
        steps.append(step);
      }
      d.body.append(steps);
    }
    d.body.append(formBody);
    const setupFields = shortWorkbench ? advanced : formBody;
    const top = element('div', 'wr-grid two');
    setupFields.append(top);
    const market = field(top, '目标市场', 'market', 'select');
    selectOptions(
      market,
      (shortWorkbench
        ? ['中国']
        : fiction
          ? ['中国', '印尼']
          : ['中国', '美国', '英国', '日本', '印尼']
      ).map((v) => [v, v]),
      shortWorkbench ? '中国' : ctx.market || '中国'
    );
    if (shortWorkbench) market.parentNode.hidden = true;
    let range,
      targetWords,
      targetVolumes,
      chaptersPerRun,
      minimum,
      maximum,
      chapterCount,
      lengthMode,
      targetTotalWords,
      bodyTargetWords,
      bodyMaximumWords;
    const shortLengthDrafts = copy(restored?.shortLengthDrafts || {});
    if (shortWorkbench) {
      bodyTargetWords = field(
        formBody,
        '正文目标字数（选填）',
        'bodyTargetWords',
        'input',
        ctx.bodyTargetWords ?? '',
        '可填 8,000—30,000，例如 23200。只计各节正文和标点，书名、节名、导语和空白不计；允许上浮 3%。留空沿用八节、至少 8,000 字。'
      );
      bodyTargetWords.type = 'number';
      bodyTargetWords.min = '8000';
      bodyTargetWords.max = '30000';
      bodyTargetWords.step = '1';
      bodyTargetWords.placeholder = '例如 23200';
      const presetWrap = element('div', 'rx-word-presets');
      for (const [val, label] of [
        ['9000', '9,000 字'],
        ['12000', '1.2 万字'],
        ['15000', '1.5 万字'],
        ['20000', '2 万字'],
        ['30000', '3 万字']
      ]) {
        const chip = button(label, () => {
          bodyTargetWords.value = val;
          bodyTargetWords.dispatchEvent(new Event('input', { bubbles: true }));
          for (const b of presetWrap.querySelectorAll('button')) {
            b.classList.toggle('is-on', b === chip);
          }
        });
        chip.className = 'rx-tchip' + (String(bodyTargetWords.value) === val ? ' is-on' : '');
        presetWrap.append(chip);
      }
      bodyTargetWords.parentNode.append(presetWrap);
      if (ctx.bodyMaximumWords !== undefined || restored?.values?.bodyMaximumWords !== undefined) {
        bodyMaximumWords = field(
          formBody,
          '聊天中指定的正文上限',
          'bodyMaximumWords',
          'input',
          ctx.bodyMaximumWords ?? '',
          '如调整要求，可修改或清空这个上限。'
        );
        bodyMaximumWords.type = 'number';
        bodyMaximumWords.min = '8000';
        bodyMaximumWords.max = '30000';
        bodyMaximumWords.step = '1';
      }
    }
    if (kind === 'short' && !shortWorkbench && !restored && ctx.topicPlan)
      shortLengthDrafts['中国'] = {
        lengthMode: 'range',
        targetTotalWords: '10000',
        minWords: String(ctx.topicPlan.min),
        maxWords: String(ctx.topicPlan.max),
        chapterCount: ''
      };
    if (kind === 'short' && !shortWorkbench) {
      lengthMode = field(top, '篇幅设置', 'lengthMode', 'select');
      selectOptions(
        lengthMode,
        [
          ['target', '目标总字数'],
          ['range', '自定义范围']
        ],
        'target'
      );
    } else if (kind === 'article') {
      range = field(top, '文章长度', 'wordRange', 'select');
      selectOptions(
        range,
        [
          ['800-1500', '800—1,500 字'],
          ['1500-2500', '1,500—2,500 字'],
          ['2500-4000', '2,500—4,000 字']
        ],
        '1500-2500'
      );
    } else if (kind === 'long') {
      targetWords = field(top, '全书预计字数', 'targetWords', 'input', '300000');
      targetWords.type = 'number';
      targetWords.min = '20000';
      targetWords.max = '20000000';
      targetWords.step = '10000';
    }
    if (fiction && !shortWorkbench) {
      const budgetFields = element('div', 'wr-grid two');
      setupFields.append(budgetFields);
      if (kind === 'short') {
        targetTotalWords = field(
          budgetFields,
          '目标总字数（正文 + 导语）',
          'targetTotalWords',
          'input',
          '10000'
        );
        targetTotalWords.type = 'number';
        targetTotalWords.min = '8000';
        targetTotalWords.max = '30000';
        targetTotalWords.step = '1000';
      }
      minimum = field(
        budgetFields,
        kind === 'long' ? '每章下限' : '正文下限',
        'minWords',
        'input',
        kind === 'long' ? '2000' : '10000'
      );
      maximum = field(
        budgetFields,
        kind === 'long' ? '每章上限' : '正文 + 导语上限',
        'maxWords',
        'input',
        kind === 'long' ? '3500' : '12000'
      );
      for (const control of [minimum, maximum]) {
        control.type = 'number';
        control.min = '300';
        control.max = kind === 'long' ? '10000' : '30000';
        control.step = '1';
      }
      if (kind === 'short') {
        chapterCount = field(
          budgetFields,
          '章数（中文可留空自动计算）',
          'chapterCount',
          'input',
          '',
          '中文按目标总字数或明确下限规划章数；印尼短篇需明确章数，单章不硬均分。'
        );
        chapterCount.type = 'number';
        chapterCount.min = '1';
        chapterCount.max = '100';
      }
      const budgetNote = element('p', 'wr-hint wr-length-contract');
      budgetNote.setAttribute('aria-live', 'polite');
      setupFields.append(budgetNote);
      let lengthMarket = market.value;
      const saveLengthDraft = () => {
        if (kind === 'short')
          shortLengthDrafts[lengthMarket] = {
            lengthMode: lengthMode.value,
            targetTotalWords: targetTotalWords.value,
            minWords: minimum.value,
            maxWords: maximum.value,
            chapterCount: chapterCount.value
          };
      };
      const restoreLengthDraft = () => {
        if (kind !== 'short') return;
        const saved = shortLengthDrafts[market.value] || {
          lengthMode: 'target',
          targetTotalWords: '10000',
          minWords: market.value === '印尼' ? '' : '10000',
          maxWords: market.value === '印尼' ? '' : '12000',
          chapterCount: ''
        };
        for (const [key, control] of Object.entries({
          lengthMode,
          targetTotalWords,
          minWords: minimum,
          maxWords: maximum,
          chapterCount
        }))
          if (typeof saved[key] === 'string') control.value = saved[key];
      };
      const updateMarketBudget = (changed = false) => {
        if (changed) {
          saveLengthDraft();
          lengthMarket = market.value;
          restoreLengthDraft();
        } else lengthMarket = market.value;
        const id = market.value === '印尼',
          target = kind === 'short' && !id && lengthMode.value === 'target';
        minimum.placeholder = id ? '请输入 kata 下限' : '';
        maximum.placeholder = id ? '请输入 kata 上限' : '';
        if (kind === 'short') {
          lengthMode.parentNode.hidden = id;
          targetTotalWords.parentNode.hidden = !target;
          minimum.parentNode.hidden = maximum.parentNode.hidden = target;
        }
        if (id)
          budgetNote.textContent =
            '印尼语正文按 kata 词数计量，请明确下限、上限和章数。软件以空白分词并排除纯标点，可能与平台计数器不同；不套用中文字数规则。';
        else if (kind === 'long')
          budgetNote.textContent =
            '中文长篇每一章须达到2500—3500个有效正文字符，可在这个范围内收紧，超出范围不能新建。章名和空白不计。';
        else if (target) {
          const n = Number(targetTotalWords.value),
            valid = Number.isSafeInteger(n) && n >= 8000 && n <= 30000;
          budgetNote.textContent = valid
            ? `目标总字数 ${n.toLocaleString()} 字（正文 + 导语），允许范围 ${Math.max(8000, Math.ceil(n * 0.95)).toLocaleString()}—${Math.min(30000, Math.floor(n * 1.05)).toLocaleString()} 字。默认 ±5%，受 8,000—30,000 总范围约束；正文达到范围下限，正文加导语不超过上限。含标点，不含空白、书名和章名；不把整篇目标当作每章目标。`
            : '请填写 8,000—30,000 的整数目标总字数。计数含正文、导语和标点，不含空白、书名和章名。';
        } else
          budgetNote.textContent = `自定义范围：正文下限 ${Number(minimum.value) > 0 ? Number(minimum.value).toLocaleString() : '待填写'} 字；正文 + 导语上限 ${Number(maximum.value) > 0 ? Number(maximum.value).toLocaleString() : '待填写'} 字。两个数值由你分别指定，修改下限不会改变上限。含标点，不含空白、书名和章名。`;
      };
      if (kind === 'short') {
        restoreLengthDraft();
        lengthMode.addEventListener('change', () => updateMarketBudget());
        for (const c of [targetTotalWords, minimum, maximum])
          for (const event of ['input', 'change'])
            c.addEventListener(event, () => updateMarketBudget());
        d.saveLengthDraft = saveLengthDraft;
      }
      market.addEventListener('change', () => updateMarketBudget(true));
      updateMarketBudget();
      d.updateMarketBudget = updateMarketBudget;
    }
    let idea, lane, audience, stance, tone;
    if (fiction)
      idea = field(
        formBody,
        shortWorkbench ? '补充要求' : '故事想法与创作要求',
        'idea',
        'textarea',
        [ctx.idea || '', ctx.requirements || '']
          .filter((value, index, all) => value && all.indexOf(value) === index)
          .join('\n\n'),
        shortWorkbench
          ? '选填。可以补充这次想写的题材、人物关系、情绪或要避开的内容。'
          : '一句想法也可以。想表达的情绪、人物、结局、必须保留或避开的内容，都写在这里；也可以只提供参考小说。'
      );
    else {
      const articleFields = element('div', 'wr-grid two');
      formBody.append(articleFields);
      lane = field(
        articleFields,
        '内容赛道',
        'lane',
        'input',
        '',
        '例如：育儿、生活感悟、传统文化。'
      );
      audience = field(
        articleFields,
        '写给谁看',
        'audience',
        'input',
        '',
        '填写本篇实际目标读者，不自动套用其他账号。'
      );
      idea = field(formBody, '这次想写的选题或问题', 'idea', 'textarea', ctx.idea || '');
      stance = field(articleFields, '你的立场 / 核心看法（可选）', 'stance');
      tone = field(
        articleFields,
        '口吻（可选）',
        'tone',
        'input',
        '',
        '例如：温和直接、有生活细节，避免说教。'
      );
    }
    const researchMode = shortWorkbench
        ? element('input')
        : field(formBody, '素材准备方式', 'researchMode', 'select'),
      researchHint = element(shortWorkbench ? 'small' : 'p', 'wr-hint');
    if (shortWorkbench) {
      const consent = element('label', 'wr-short-consent'),
        track = element('span', 'wr-short-switch');
      researchMode.type = 'checkbox';
      researchMode.name = 'researchMode';
      researchMode.checked = ctx.research?.mode === 'auto';
      track.setAttribute('aria-hidden', 'true');
      researchHint.textContent = '开启后优先查近 24 小时';
      consent.append(
        researchMode,
        track,
        element(
          'span',
          'wr-short-consent-label',
          '允许助手联网搜索近期热门新闻或娱乐素材，搭配原创'
        ),
        researchHint
      );
      formBody.append(consent);
    } else {
      selectOptions(
        researchMode,
        [
          ['none', '使用已有材料与想法'],
          ['auto', '让助手联网寻找素材']
        ],
        ctx.research?.mode || 'none'
      );
      formBody.append(researchHint);
    }
    const readResearchMode = () =>
      shortWorkbench ? (researchMode.checked ? 'auto' : 'none') : researchMode.value;
    const craftUpgrade =
      kind === 'short'
        ? global.SJWritingCraft?.mountCreationUpgradeBox?.(formBody, { kind: 'short' })
        : null;
    function updateResearchMode() {
      if (shortWorkbench) return;
      researchHint.textContent =
        researchMode.value === 'auto'
          ? '助手围绕本篇目标在公众号、知乎中寻找历史、新闻等公开材料，读取入选原文并保留出处，再提出创作方案。当前是平台内有限搜索，检索和资料分析需要额外时间；无法读取的来源会如实记录。'
          : '可以直接使用你的想法或参考文创作。仅保存的参考材料不代表已经联网核验。';
    }
    researchMode.addEventListener('change', updateResearchMode);
    updateResearchMode();
    const referenceDetails = element('details', 'wr-reference-details');
    if (ctx.reference?.content || ctx.referenceLink) referenceDetails.open = true;
    referenceDetails.append(
      element(
        'summary',
        '',
        shortWorkbench
          ? '榜单参考链接（可选）'
          : fiction
            ? '参考小说 / 参考榜单（可选）'
            : '提供参考文章或事实材料（可选）'
      )
    );
    (shortWorkbench ? advanced : formBody).append(referenceDetails);
    const boardReference = fiction
      ? addBoardReference(
          referenceDetails,
          ctx,
          () => !d.closed && ctx.topicOwner?.() !== false,
          shortWorkbench
        )
      : null;
    const novelReference = boardReference?.novel || referenceDetails;
    const referenceTitle = shortWorkbench
      ? null
      : field(
          novelReference,
          fiction ? '参考小说标题' : '参考材料标题 / 来源',
          'referenceTitle',
          'input',
          ctx.reference?.title || ''
        );
    if (referenceTitle) referenceTitle.maxLength = 300;
    const referenceContent = field(
      novelReference,
      shortWorkbench
        ? '参考文'
        : fiction
          ? '参考小说全文（最多 30,000 字）'
          : '参考材料正文（最多 30,000 字）',
      'referenceContent',
      'textarea',
      ctx.reference?.content || '',
      shortWorkbench
        ? undefined
        : fiction
          ? '只学习适用的写作机制，原文单独保留。重写不是换名或照搬情节。'
          : '有事实、数据或引文时请附实际材料和来源。未核实的信息会列为待确认，不冒充已联网核验。'
    );
    referenceContent.rows = 8;
    const referenceCount = element('small', 'wr-count');
    const shortReferenceMin = 500;
    const shortReferenceMax = 100000;
    const shortReferenceMinError =
      '请提供至少 500 字的参考文。可粘贴原文，或使用已识别的榜单参考原文。';
    const shortReferenceMaxError = '参考文超过本机单次可接收的 100,000 字。请缩小参考范围。';
    const originalReferenceContent = restored?.values?.referenceContent ?? ctx.reference?.content;
    const originalReferenceTitle = restored?.values?.referenceTitle ?? ctx.reference?.title;
    const workbenchReferenceTitle = () =>
      referenceContent.value.trim() === originalReferenceContent?.trim()
        ? originalReferenceTitle?.trim() || ''
        : '';
    let shortSchemeState = null;
    if (shortWorkbench) {
      const referenceField = referenceContent.parentNode;
      referenceField.classList.add('wr-short-reference');
      const refLabelEl = referenceField.querySelector('.wr-field-label');
      refLabelEl.textContent = '参考风格（可选）';
      refLabelEl.append(element('small', 'wr-short-limit', '仅提取题材语感与节奏指纹 · 绝不抄剧情'));
      referenceContent.placeholder =
        '选填：粘贴 500—100,000 字风格样文（后台仅抽离题材类型、叙述语感与冲突节奏，绝不复刻原样文人物与情节）；未选辅助选题时须提供至少 500 字。';
      const uploadBar = element('div', 'wr-short-upload-bar');
      const fileInput = element('input');
      fileInput.type = 'file';
      fileInput.accept = '.txt,.md,text/plain';
      fileInput.hidden = true;
      const uploadBtn = button('上传 .txt / .md 样文', () => fileInput.click());
      uploadBtn.className = 'wr-mini-btn';
      fileInput.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        try {
          const content = await f.text();
          referenceContent.value = content.slice(0, shortReferenceMax);
          referenceContent.dispatchEvent(new Event('input', { bubbles: true }));
          updateCount();
        } catch {}
        fileInput.value = '';
      });
      uploadBar.append(referenceCount, uploadBtn, fileInput);
      referenceField.append(uploadBar);

      // Scheme 01「双屏对标台」状态：辅助选题 + 精神内核 + 27分类/101题材/6偏好 + 是否添加副编辑
      const restoredMeta = restored?.shortSchemeMeta || {};
      shortSchemeState = {
        selectedTopic: ctx.selectedTopic || restoredMeta.selectedTopic || null,
        kernel: ctx.spiritualKernel || restoredMeta.kernel || '正能量结局',
        categories: Array.isArray(ctx.categories)
          ? ctx.categories.slice(0, 2)
          : Array.isArray(restoredMeta.categories)
            ? restoredMeta.categories.slice(0, 2)
            : [],
        tags: Array.isArray(ctx.tags)
          ? ctx.tags.slice(0, 10)
          : Array.isArray(restoredMeta.tags)
            ? restoredMeta.tags.slice(0, 10)
            : [],
        prefs: Array.isArray(restoredMeta.prefs) ? restoredMeta.prefs.slice(0, 6) : [],
        subEditorEnabled: restoredMeta.subEditorEnabled === true,
        subEditorCount: restoredMeta.subEditorCount === 2 ? 2 : 1,
        subEditorModels: Array.isArray(restoredMeta.subEditorModels)
          ? restoredMeta.subEditorModels.slice(0, 2)
          : ['', '']
      };

      const splitGrid = element('div', 'wr-short-split-grid');
      const leftCol = element('section', 'wr-short-col wr-short-col-left');
      const rightCol = element('section', 'wr-short-col wr-short-col-right');

      // Left: 辅助选题区 + 参考风格区 + 热榜内化/近24h联网开关
      const topicCard = element('section', 'wr-short-topic-box');
      const topicHead = element('div', 'wr-short-box-head');
      topicHead.append(
        element('strong', '', '辅助选题'),
        element('span', 'wr-short-req-pill', '推荐必选 · 带完整种子与执行卡')
      );
      const topicBody = element('div', 'wr-short-topic-body');
      const topicListBox = element('div', 'wr-short-topic-picker');
      topicListBox.hidden = true;
      const loadTopicsBtn = button('载入已保存的 7 套辅助选题', async () => {
        loadTopicsBtn.disabled = true;
        loadTopicsBtn.textContent = '正在读取辅助选题…';
        try {
          const res = await command('novel.topic.list', { mode: 'short' });
          const candidates = (res?.items || [])
            .filter((job) => job.status === 'complete' && job.input?.mode === 'short')
            .flatMap((job) =>
              (job.candidates || []).map((c) => ({
                jobId: job.id,
                candidateId: c.id || '',
                title: c.title,
                seed: c.seed,
                length: c.length,
                spiritualKernel: c.spiritualKernel || '',
                categories: c.categories || [],
                tags: c.tags || [],
                executionCard: c.executionCard || null
              }))
            )
            .slice(0, 14);
          topicListBox.replaceChildren();
          topicListBox.hidden = false;
          if (!candidates.length) {
            topicListBox.append(
              element('p', 'wr-hint', '当前还没有已保存的中短篇辅助选题，可先去左侧「辅助选题」生成 7 套。')
            );
          } else {
            for (const cand of candidates) {
              const row = button('', () => {
                shortSchemeState.selectedTopic = {
                  jobId: cand.jobId,
                  candidateId: cand.candidateId,
                  title: cand.title,
                  seed: cand.seed,
                  ...(cand.executionCard ? { executionCard: cand.executionCard } : {})
                };
                if (cand.spiritualKernel) {
                  shortSchemeState.kernel = cand.spiritualKernel;
                  kernelInput.value = cand.spiritualKernel;
                  syncKernelChips();
                }
                if (cand.categories.length) shortSchemeState.categories = cand.categories.slice(0, 2);
                if (cand.tags.length) shortSchemeState.tags = cand.tags.slice(0, 10);
                if (!idea.value.trim()) idea.value = cand.seed;
                topicListBox.hidden = true;
                renderSelectedTopic();
                renderTagSummary();
                d.form.dispatchEvent(new Event('change', { bubbles: true }));
              });
              row.className = 'wr-short-topic-option';
              row.append(
                element('strong', '', cand.title),
                element(
                  'small',
                  '',
                  `种子 ${String(cand.seed || '').replace(/\s+/g, '').length} 字` +
                    (cand.executionCard ? ' · 含五维执行卡' : '')
                )
              );
              topicListBox.append(row);
            }
          }
        } catch (error) {
          topicListBox.hidden = false;
          topicListBox.replaceChildren(
            element('p', 'wr-hint', error?.message || '暂时无法读取辅助选题。')
          );
        } finally {
          loadTopicsBtn.disabled = false;
          loadTopicsBtn.textContent = '载入已保存的 7 套辅助选题';
        }
      });
      loadTopicsBtn.className = 'wr-mini-btn';
      const renderSelectedTopic = () => {
        topicBody.replaceChildren();
        const st = shortSchemeState.selectedTopic;
        if (st && st.title) {
          const chosen = element('div', 'wr-short-topic-chosen');
          const info = element('div', 'wr-short-topic-chosen-info');
          info.append(
            element('strong', '', `✓ 已锁定选题：《${st.title}》`),
            element(
              'small',
              '',
              `完整故事种子 ${String(st.seed || '').replace(/\s+/g, '').length} 字` +
                (st.executionCard ? ' · 已挂载五维执行卡' : '')
            )
          );
          const clearBtn = button('清除', () => {
            shortSchemeState.selectedTopic = null;
            renderSelectedTopic();
            d.form.dispatchEvent(new Event('change', { bubbles: true }));
          });
          clearBtn.className = 'wr-mini-btn';
          chosen.append(info, clearBtn);
          topicBody.append(chosen);
        } else {
          topicBody.append(
            element(
              'p',
              'wr-hint',
              '建议先从「辅助选题」带入一套完整种子与执行卡，或点下方按钮直接载入；未选选题时可在下方粘贴参考风格。'
            )
          );
        }
      };
      renderSelectedTopic();
      topicCard.append(topicHead, topicBody, loadTopicsBtn, topicListBox);

      const hotBanner = element(
        'p',
        'wr-short-hot-banner',
        '热榜风向默认内化进后台取材链路（无需手贴榜单链接），开启下方开关可同步联网搜近 24 小时热点。'
      );
      leftCol.append(topicCard, referenceField, hotBanner);

      // Right: 精神内核 + 正文目标字数 + 27分类/101题材标签选择器 + 补充要求 + 写作规则 + 是否添加副编辑
      const kernelBox = element('section', 'wr-short-panel');
      kernelBox.append(element('strong', 'wr-short-panel-title', '精神内核（改编路线正向立意）'));
      const kernelInput = element('input');
      kernelInput.type = 'text';
      kernelInput.maxLength = 80;
      kernelInput.dataset.shortKernel = 'true';
      kernelInput.value = shortSchemeState.kernel;
      kernelInput.placeholder = '默认：正能量结局';
      const kernelChips = element('div', 'wr-chip-row');
      const kernelBtns = SHORT_KERNELS.map((item) => {
        const b = button('', () => {
          shortSchemeState.kernel = item.name;
          kernelInput.value = item.name;
          syncKernelChips();
          d.form.dispatchEvent(new Event('change', { bubbles: true }));
        });
        b.className = 'wr-chip';
        b.dataset.shortKernelChip = item.name;
        b.append(element('span', '', item.name));
        if (item.tag) b.append(element('small', 'wr-chip-badge', item.tag));
        kernelChips.append(b);
        return b;
      });
      const syncKernelChips = () => {
        const val = kernelInput.value.trim();
        for (const b of kernelBtns)
          b.classList.toggle('is-active', b.dataset.shortKernelChip === val);
      };
      kernelInput.addEventListener('input', () => {
        shortSchemeState.kernel = kernelInput.value.trim();
        syncKernelChips();
      });
      syncKernelChips();
      kernelBox.append(kernelInput, kernelChips);

      // 27分类 + 101题材 + 6偏好选择器
      const tagsBox = element('section', 'wr-short-panel');
      const tagsHead = element('div', 'wr-short-box-head');
      const tagsCountEl = element('small', 'wr-hint', '');
      tagsHead.append(element('strong', 'wr-short-panel-title', '创作要求（分类与题材标签）'), tagsCountEl);
      const selectedPills = element('div', 'wr-selected-pills');
      const quickTagRow = element('div', 'wr-chip-row');
      const prefRow = element('div', 'wr-chip-row');
      const toggleItem = (arr, value, max) => {
        const idx = arr.indexOf(value);
        if (idx >= 0) arr.splice(idx, 1);
        else if (arr.length < max) arr.push(value);
      };
      const allPickerDetails = element('details', 'wr-tag-picker-drawer');
      allPickerDetails.append(element('summary', '', '展开全部 27 官方分类 · 102 官方题材标签'));
      const pickerSearch = element('input');
      pickerSearch.type = 'search';
      pickerSearch.placeholder = '搜索分类或题材标签…';
      pickerSearch.className = 'wr-tag-search';
      const pickerBody = element('div', 'wr-tag-picker-body');
      allPickerDetails.append(pickerSearch, pickerBody);

      const renderTagPicker = () => {
        const q = pickerSearch.value.trim().toLowerCase();
        pickerBody.replaceChildren();
        const catSec = element('div', 'wr-tag-group');
        catSec.append(element('small', 'wr-tag-group-title', '官方 27 分类（最多 2 项）'));
        const catGrid = element('div', 'wr-chip-row');
        for (const c of TOMATO_SHORT_CATEGORIES) {
          if (q && !c.toLowerCase().includes(q)) continue;
          const b = button(c, () => {
            toggleItem(shortSchemeState.categories, c, 2);
            renderTagSummary();
            d.form.dispatchEvent(new Event('change', { bubbles: true }));
          });
          b.className = 'wr-chip' + (shortSchemeState.categories.includes(c) ? ' is-active' : '');
          catGrid.append(b);
        }
        catSec.append(catGrid);
        pickerBody.append(catSec);
        for (const [groupName, listTags] of Object.entries(TOMATO_SHORT_TAG_GROUPS)) {
          const matched = listTags.filter((t) => !q || t.toLowerCase().includes(q));
          if (!matched.length) continue;
          const gSec = element('div', 'wr-tag-group');
          gSec.append(element('small', 'wr-tag-group-title', `${groupName}（题材最多 10 项）`));
          const gGrid = element('div', 'wr-chip-row');
          for (const tag of matched) {
            const b = button(tag, () => {
              toggleItem(shortSchemeState.tags, tag, 10);
              renderTagSummary();
              d.form.dispatchEvent(new Event('change', { bubbles: true }));
            });
            b.className = 'wr-chip' + (shortSchemeState.tags.includes(tag) ? ' is-active' : '');
            gGrid.append(b);
          }
          gSec.append(gGrid);
          pickerBody.append(gSec);
        }
      };
      pickerSearch.addEventListener('input', renderTagPicker);

      const renderTagSummary = () => {
        const totalSelected =
          shortSchemeState.categories.length +
          shortSchemeState.tags.length +
          shortSchemeState.prefs.length;
        tagsCountEl.textContent = `27 分类 · 102 题材（已选 ${totalSelected}）`;
        selectedPills.replaceChildren();
        for (const [kindLabel, listRef, cls] of [
          ['分类', shortSchemeState.categories, 'is-cat'],
          ['题材', shortSchemeState.tags, 'is-tag'],
          ['偏好', shortSchemeState.prefs, 'is-pref']
        ]) {
          for (const item of listRef) {
            const pill = button(`${item} ×`, () => {
              const i = listRef.indexOf(item);
              if (i >= 0) listRef.splice(i, 1);
              renderTagSummary();
              d.form.dispatchEvent(new Event('change', { bubbles: true }));
            });
            pill.className = `wr-sel-pill ${cls}`;
            pill.title = `移除${kindLabel}：${item}`;
            selectedPills.append(pill);
          }
        }
        quickTagRow.replaceChildren();
        for (const tag of TOMATO_SHORT_QUICK_TAGS) {
          const b = button(tag, () => {
            toggleItem(shortSchemeState.tags, tag, 10);
            renderTagSummary();
            d.form.dispatchEvent(new Event('change', { bubbles: true }));
          });
          b.className = 'wr-chip' + (shortSchemeState.tags.includes(tag) ? ' is-active' : '');
          quickTagRow.append(b);
        }
        prefRow.replaceChildren();
        for (const pref of TOMATO_SHORT_PREFS) {
          const b = button(pref, () => {
            toggleItem(shortSchemeState.prefs, pref, 6);
            renderTagSummary();
            d.form.dispatchEvent(new Event('change', { bubbles: true }));
          });
          b.className = 'wr-chip wr-chip-pref' + (shortSchemeState.prefs.includes(pref) ? ' is-active' : '');
          prefRow.append(b);
        }
        renderTagPicker();
      };
      renderTagSummary();
      tagsBox.append(tagsHead, selectedPills, quickTagRow, prefRow, allPickerDetails);

      // 是否添加副编辑开关（不使用 name="editorCount" 或 name="editor-1"，保持既有契约 100% 兼容）
      const subBox = element('section', 'wr-short-panel wr-short-sub-box');
      const subHead = element('div', 'wr-short-box-head');
      const subLabelWrap = element('div');
      subLabelWrap.append(
        element('strong', 'wr-short-panel-title', '是否添加副编辑'),
        element('small', 'wr-hint', ' 墨生固定执笔（模型已在全局设置锁定）')
      );
      const subSwitch = element('div', 'wr-seg-row');
      const subNo = button('否', () => {
        shortSchemeState.subEditorEnabled = false;
        shortSchemeState.renderSubEditors();
        d.form.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const subYes = button('是', () => {
        shortSchemeState.subEditorEnabled = true;
        shortSchemeState.renderSubEditors();
        d.form.dispatchEvent(new Event('change', { bubbles: true }));
      });
      subNo.className = subYes.className = 'wr-seg-btn';
      subNo.dataset.shortSubToggle = 'no';
      subYes.dataset.shortSubToggle = 'yes';
      subSwitch.append(subNo, subYes);
      subHead.append(subLabelWrap, subSwitch);
      const subBody = element('div', 'wr-short-sub-body');
      const subCountRow = element('div', 'wr-seg-row');
      const subCount1 = button('1 位副编 · 独立审读', () => {
        shortSchemeState.subEditorCount = 1;
        shortSchemeState.renderSubEditors();
        d.form.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const subCount2 = button('2 位副编 · 交叉审读', () => {
        shortSchemeState.subEditorCount = 2;
        shortSchemeState.renderSubEditors();
        d.form.dispatchEvent(new Event('change', { bubbles: true }));
      });
      subCount1.className = subCount2.className = 'wr-seg-btn';
      subCountRow.append(subCount1, subCount2);
      const subSeatsBox = element('div', 'wr-short-sub-seats');
      subBody.append(subCountRow, subSeatsBox);
      subBox.append(subHead, subBody);

      shortSchemeState.renderSubEditors = () => {
        const enabled = shortSchemeState.subEditorEnabled;
        subNo.classList.toggle('is-active', !enabled);
        subYes.classList.toggle('is-active', enabled);
        subBody.hidden = !enabled;
        subCount1.classList.toggle('is-active', shortSchemeState.subEditorCount === 1);
        subCount2.classList.toggle('is-active', shortSchemeState.subEditorCount === 2);
        subSeatsBox.replaceChildren();
        if (!enabled) return;
        const chiefId = seats.querySelector('select')?.value || seatChoices[0] || '';
        const used = new Set(chiefId ? [chiefId] : []);
        for (let i = 0; i < shortSchemeState.subEditorCount; i++) {
          if (!shortSchemeState.subEditorModels[i] && providers.length) {
            const candidate = providers.find((p) => !used.has(p.id) && p.lastTest?.ok !== false);
            if (candidate) {
              shortSchemeState.subEditorModels[i] = candidate.id;
              used.add(candidate.id);
            }
          }
          const wrap = element('label', 'wr-field');
          wrap.append(element('span', 'wr-field-label', `副编 ${i + 1} · 独立审读模型`));
          const sel = element('select');
          sel.dataset.subEditorSeat = String(i + 1);
          selectOptions(
            sel,
            [
              ['', '选择副编审读模型'],
              ...providers.map((p) => [p.id, providerLabel(p)])
            ],
            shortSchemeState.subEditorModels[i] || ''
          );
          sel.addEventListener('change', () => {
            shortSchemeState.subEditorModels[i] = sel.value;
            d.form.dispatchEvent(new Event('change', { bubbles: true }));
          });
          wrap.append(sel);
          subSeatsBox.append(wrap);
        }
      };

      // Assemble Scheme 01 Two-Column Split Bench
      const existingBodyTargetField = bodyTargetWords?.parentNode;
      const existingBodyMaxField = bodyMaximumWords?.parentNode;
      const existingIdeaField = idea?.parentNode;
      const existingResearchWrap = researchMode?.parentNode;
      const existingCraftBox = formBody.querySelector('.rx-craft-box');
      if (existingResearchWrap) leftCol.append(existingResearchWrap);
      rightCol.append(kernelBox);
      if (existingBodyTargetField) rightCol.append(existingBodyTargetField);
      if (existingBodyMaxField) rightCol.append(existingBodyMaxField);
      rightCol.append(tagsBox);
      if (existingIdeaField) rightCol.append(existingIdeaField);
      if (existingCraftBox) rightCol.append(existingCraftBox);
      rightCol.append(subBox);
      splitGrid.append(leftCol, rightCol);
      formBody.prepend(splitGrid);
      if (ctx.referenceLink) advanced.open = referenceDetails.open = true;
    } else novelReference.append(referenceCount);
    const updateCount = () => {
      const n = shortWorkbench
        ? referenceContent.value.trim().length
        : countWords(referenceContent.value);
      referenceCount.textContent = shortWorkbench
        ? `已填写 ${n.toLocaleString()} 字` +
          (n > 20000 ? '。将分段读完整篇，汇总开头、中段和结尾。' : '')
        : `${n.toLocaleString()} / 30,000 字`;
      referenceCount.classList.toggle('wr-error', n > (shortWorkbench ? shortReferenceMax : 30000));
      if (
        shortWorkbench &&
        ((d.feedback.textContent === shortReferenceMinError && n >= shortReferenceMin) ||
          (d.feedback.textContent === shortReferenceMaxError && n <= shortReferenceMax))
      ) {
        message(d.feedback, '');
      }
    };
    referenceContent.addEventListener('input', updateCount);
    updateCount();
    idea.rows = shortWorkbench ? 2 : 5;
    idea.maxLength = 40002;
    formBody.append(advanced);
    const name = field(
      advanced,
      fiction ? '作品名称（可留空）' : '文章名称（可留空）',
      'name',
      'input',
      ctx.name || '',
      '留空先用工作名，正式标题在创作后确定。'
    );
    name.maxLength = 120;
    if (kind === 'long') {
      const longFields = element('div', 'wr-grid two');
      advanced.append(longFields);
      targetVolumes = field(longFields, '预计卷数', 'targetVolumes', 'input', '3');
      targetVolumes.type = 'number';
      targetVolumes.min = '1';
      targetVolumes.max = '1000';
      chaptersPerRun = field(longFields, '本轮写几章', 'chaptersPerRun', 'select');
      selectOptions(
        chaptersPerRun,
        [
          ['1', '1 章（推荐）'],
          ['2', '2 章'],
          ['3', '3 章']
        ],
        '1'
      );
      advanced.append(
        element(
          'p',
          'wr-hint',
          '先确认全书方案与当前卷，再编排滚动窗口。本轮只写所选章数，中文每章 2,500—3,500 字；印尼语按上方明确的 kata 范围，不宣称已完成整本。'
        )
      );
    }
    let executionMode;
    const modeBox = element('section', 'wr-mode-picker'),
      modeHint = element('p', 'wr-mode-explanation');
    if (fiction && !shortWorkbench) {
      executionMode = field(modeBox, '选择创作方式', 'executionMode', 'select');
      selectOptions(
        executionMode,
        [
          ['staged', '辅助创作'],
          ['auto', '全自动创作']
        ],
        ctx.executionMode || (restored ? 'staged' : 'auto')
      );
      modeBox.append(modeHint);
      formBody.prepend(modeBox);
    }
    const approval = shortWorkbench
      ? null
      : field(formBody, '确认方案后怎么继续', 'approvalMode', 'select');
    if (approval) {
      selectOptions(
        approval,
        [
          ['plan_first', '先确认方案，之后自动完成本轮'],
          ['stepwise', '每个关键阶段都交给我确认']
        ],
        'plan_first'
      );
      if (fiction) approval.parentNode.hidden = true;
    }
    if (!shortWorkbench)
      formBody.append(
        element(
          'p',
          'wr-hint',
          fiction
            ? kind === 'short'
              ? '两种模式都按所选编辑组合评分；未达线时由主编实际修稿，再由全席重新评分，实质问题须处理，可选建议保留参考。辅助创作在前半评分达标并处理实质问题后等你确认；全自动创作连续完成五阶段。技术或 API 故障会保留进度并说明原因，最终交稿仍由你审阅。'
              : '两种模式都只执行本轮选定的章数；逐章评分，低分由主编修改后请全部配置编辑重新评分。实质问题须处理，可选建议保留参考；本轮结束交你审阅，再由你决定是否继续下一轮。技术或 API 故障会保留进度。'
            : '开始后先交文章方向和结构方案。你确认后继续写作，按所选编辑组合评分；低分修改后全席重评，实质问题须处理，可选建议保留，最终仍由你审阅，不会自动发布。'
        )
      );
    const editorSection = element('section', 'wr-editors');
    editorSection.append(element('h3', '', shortWorkbench ? '选择创作模型' : '谁来创作与审读'));
    setupFields.append(editorSection);
    const editorCount = shortWorkbench
      ? null
      : field(editorSection, '编辑组合', 'editorCount', 'select');
    if (editorCount)
      selectOptions(
        editorCount,
        [
          ['1', '仅主编 · 写作与机器自审'],
          ['2', '主编 + 1 位副编'],
          ['3', '主编 + 2 位副编']
        ],
        '1'
      );
    const seats = element('div', 'wr-editor-seats'),
      scoreContract = editorCount ? element('p', 'wr-score-contract wr-hint') : null,
      editorHint = element('p', 'wr-hint', '正在读取本机已配置的文字模型…'),
      budgetBox = element('div', 'wr-budget-hint');
    if (scoreContract) editorSection.append(scoreContract);
    editorSection.append(seats, editorHint);
    const seatCount = () => (editorCount ? Number(editorCount.value) : 1);
    advanced.append(budgetBox);
    let providers = [],
      defaultProvider = '',
      writerProvider = '',
      seatChoices = restored?.seatChoices ? copy(restored.seatChoices) : [],
      seatProfiles = restored?.seatProfiles ? copy(restored.seatProfiles) : [],
      editorCountChanged = false,
      submitting = false,
      refreshingModels = false,
      leavingForConfig = false,
      created = false,
      lastFingerprint = restored?.lastFingerprint || '',
      requestId = restored?.requestId || uid();
    d.onClose(() => {
      if (!d.suspended && !leavingForConfig && !created) {
        ctx.onDiscardDraft?.({ kind });
        ctx.page?.onCancel?.();
      }
    });
    const draftFields = {
      market,
      bodyTargetWords,
      bodyMaximumWords,
      lengthMode,
      targetTotalWords,
      minWords: minimum,
      maxWords: maximum,
      chapterCount,
      wordRange: range,
      targetWords,
      targetVolumes,
      chaptersPerRun,
      idea,
      lane,
      audience,
      stance,
      tone,
      researchMode,
      referenceTitle,
      referenceContent,
      referenceMode: boardReference?.mode,
      referenceLink: boardReference?.link,
      referenceSupplement: boardReference?.supplement,
      name,
      executionMode,
      approvalMode: approval,
      editorCount
    };
    if (restored) {
      for (const [key, control] of Object.entries(draftFields)) {
        if (!control || typeof restored.values?.[key] !== 'string') continue;
        if (shortWorkbench && key === 'researchMode') {
          // The previous opt-in covered a different search scope.
          researchMode.checked = restored.version === 2 && restored.values.researchMode === 'auto';
          continue;
        }
        if (shortWorkbench && (key === 'referenceMode' || key === 'market')) continue;
        control.value = restored.values[key];
      }
      // Old forms had two independent text fields. Restore both into the one visible
      // field once; new captures no longer carry a second requirements field.
      if (typeof restored.values?.requirements === 'string' && restored.values.requirements)
        idea.value = [idea.value, restored.values.requirements]
          .filter((value, index, all) => value && all.indexOf(value) === index)
          .join('\n\n');
      if (lengthMode && !restored.values?.lengthMode) lengthMode.value = 'range';
      if (ctx.referenceLink && boardReference) {
        boardReference.link.value = ctx.referenceLink;
        boardReference.mode.value = 'board';
      }
      boardReference?.sync();
      referenceDetails.open = !!(
        restored.referenceOpen ||
        ctx.referenceLink ||
        (shortWorkbench && boardReference?.link.value)
      );
      advanced.open = !!(restored.advancedOpen || (shortWorkbench && boardReference?.link.value));
      updateCount();
      updateResearchMode();
      d.updateMarketBudget?.();
    }
    function captureDraft() {
      d.saveLengthDraft?.();
      const values = {};
      for (const [key, control] of Object.entries(draftFields))
        if (control) values[key] = key === 'researchMode' ? readResearchMode() : control.value;
      if (shortWorkbench) {
        const title = workbenchReferenceTitle();
        if (title) values.referenceTitle = title;
      }
      const choices = seatChoices.slice();
      if (providers.length)
        [...seats.querySelectorAll('select')].forEach((s, i) => (choices[i] = s.value));
      return {
        version: shortWorkbench ? 2 : 1,
        kind,
        values,
        ...(shortSchemeState
          ? {
              shortSchemeMeta: copy({
                selectedTopic: shortSchemeState.selectedTopic,
                kernel: shortSchemeState.kernel,
                categories: shortSchemeState.categories,
                tags: shortSchemeState.tags,
                prefs: shortSchemeState.prefs,
                subEditorEnabled: shortSchemeState.subEditorEnabled,
                subEditorCount: shortSchemeState.subEditorCount,
                subEditorModels: shortSchemeState.subEditorModels
              })
            }
          : {}),
        ...(kind === 'short' && !shortWorkbench
          ? { shortLengthDrafts: copy(shortLengthDrafts) }
          : {}),
        seatChoices: choices,
        seatProfiles: copy(seatProfiles),
        referenceOpen: referenceDetails.open,
        ...(boardReference ? { referenceSupplementLink: boardReference.supplementLink() } : {}),
        advancedOpen: advanced.open,
        lastFingerprint,
        requestId
      };
    }
    d.getDraft = captureDraft;
    if (ctx.page?.keepDraft) ctx.page.onPreserve?.(captureDraft());
    if (ctx.page) {
      const preserve = () => ctx.page.onPreserve?.(captureDraft());
      d.form.addEventListener('input', preserve);
      d.form.addEventListener('change', preserve);
    }
    const modelActions = element('div', 'wr-start-model-actions'),
      configureModels = ctx.onConfigureModels || hooks.onConfigureModels;
    const configure = button('去配置文字模型（保留当前填写）', async () => {
        if (submitting || refreshingModels || d.closed) return;
        const draft = captureDraft();
        leavingForConfig = true;
        d.close();
        try {
          await configureModels({ kind, draft });
        } catch (e) {
          hooks.onError?.(e);
          if (ctx.topicOwner?.() === false) return;
          const reopened = await openStart({ ...ctx, draft });
          showError(reopened.feedback, e);
        }
      }),
      refreshModels = button('刷新已配置模型', () => void loadProviders(false));
    configure.dataset.wrConfigureModels = 'true';
    refreshModels.dataset.wrRefreshModels = 'true';
    configure.hidden = typeof configureModels !== 'function';
    modelActions.append(configure, refreshModels);
    editorSection.append(modelActions);
    function renderSeats() {
      const n = seatCount();
      if (scoreContract)
        scoreContract.textContent =
          '满分100分；' +
          scoreRuleText(n) +
          '等于门槛即达线，保留小数。低分实际修稿后全席重新评分；实质问题仍须处理，可选建议保留参考。';
      // User choices, including an explicit blank or duplicate, take precedence.
      // Reserve them first, then fill only untouched seats with distinct presets.
      const selected = Array.from({ length: n }, (_, i) =>
          Object.hasOwn(seatChoices, i) ? seatChoices[i] : undefined
        ),
        used = new Set(selected.filter(Boolean));
      const preferredProviders = providers.filter((p) => p.lastTest?.ok !== false);
      for (let i = 0; i < n; i++)
        if (selected[i] === undefined) {
          const preferred =
              i === 0 && preferredWritingChief(providers, defaultProvider, used, writerProvider),
            next = preferred || preferredProviders.find((p) => !used.has(p.id));
          selected[i] = next?.id || '';
          if (selected[i]) used.add(selected[i]);
        }
      seats.replaceChildren();
      for (let index = 0; index < n; index++) {
        const seatBox = element('section', 'wr-editor-seat');
        seats.append(seatBox);
        const s = field(
          seatBox,
          shortWorkbench
            ? '文字模型'
            : index === 0
              ? '主编模型 · 写作与统稿'
              : '副编 ' + index + ' · 独立审读',
          'editor-' + index,
          'select'
        );
        const missing = selected[index] && !providers.some((p) => p.id === selected[index]);
        selectOptions(
          s,
          providers.length
            ? [
                ['', '选择已配置模型'],
                ...(missing ? [[selected[index], '原配置已移除，请重新选择']] : []),
                ...providers.map((p) => [
                  p.id,
                  providerLabel(p) +
                    (p.lastTest?.ok === false
                      ? ' · 上次连接失败'
                      : p.lastTest?.ok === true
                        ? ' · 文字连接已测试'
                        : ' · 尚未测试')
                ])
              ]
            : [['', '先在“设置 / 模型 API”配置文字模型']],
          selected[index]
        );
        s.disabled = !providers.length;
        s.onchange = () => {
          seatChoices[index] = s.value;
          renderSeats();
        };
        if (shortWorkbench) continue;
        const profile =
            seatProfiles[index] ||
            (seatProfiles[index] = { displayName: '', workInstructions: '' }),
          detail = element('details', 'wr-editor-profile');
        detail.append(element('summary', '', '编辑称呼与工作风格（可选）'));
        const displayName = field(
          detail,
          '编辑称呼',
          'editorDisplayName-' + index,
          'input',
          profile.displayName,
          '只作显示名；实际 AI 模型和主副编职责会同时保留。'
        );
        displayName.maxLength = 80;
        const workInstructions = field(
          detail,
          '工作风格与审读重点',
          'editorInstructions-' + index,
          'textarea',
          profile.workInstructions,
          index === 0
            ? '例如：先写人物欲望与对手回应，少用解释旁白。最多 2,000 字。'
            : '例如：重点复演时间、知情、物件交接，指出具体原句。最多 2,000 字。'
        );
        workInstructions.rows = 3;
        workInstructions.maxLength = 4000;
        displayName.oninput = () => {
          profile.displayName = displayName.value;
        };
        workInstructions.oninput = () => {
          profile.workInstructions = workInstructions.value;
        };
        seatBox.append(detail);
      }
      editorDescription();
      shortSchemeState?.renderSubEditors?.();
    }
    function editorDescription() {
      budgetBox.replaceChildren();
      if (!providers.length) {
        editorHint.textContent =
          typeof configureModels === 'function'
            ? '还没有文字模型。点击下方“去配置文字模型”，当前填写会暂存；设置完成后从返回入口继续。'
            : '还没有文字模型。请在“设置 / 模型 API”添加；当前窗口可保留输入，配置后点击“刷新已配置模型”。';
        return;
      }
      const chosen = [...seats.querySelectorAll('select')].map((s) => s.value).filter(Boolean),
        n = seatCount();
      editorHint.textContent = shortWorkbench
        ? '主编负责构思、写作和终审。启用副编后，至少需要一份独立审读结论，所有已提出的问题都会保留。'
        : scoreRuleText(n) +
          (n === 1
            ? '单模型会执行写作与机器自审，不等于独立副编辑或人工审读。'
            : '各席真实独立评分，技术失败或无效报告不计入达标人数。') +
          (new Set(chosen).size < chosen.length
            ? ' 当前有席位使用相同配置，请选择不同模型配置；单模型自审请选择 1 位编辑。'
            : '') +
          ' 低分由主编实际修改后全席重评；实质问题须处理，可选建议可以保留，不代表作者批准。';
      if (providers.some((p) => p.lastTest?.ok === false))
        editorHint.textContent +=
          ' 上次连接失败的配置已标出，默认不选；你仍可主动选择，或到设置重新测试。历史结果不代表当前余额或权限。';
      const budgetProviders = providers.filter(
        (p) => chosen.includes(p.id) && writingBudgetProvider(p)
      );
      if (budgetProviders.length)
        budgetBox.append(
          element(
            'p',
            'wr-hint',
            '输出额度按模型的 API 能力自动设置。正式请求会结合本次输入和上下文窗口分配输出空间。'
          )
        );
    }
    if (editorCount)
      editorCount.onchange = () => {
        editorCountChanged = true;
        renderSeats();
      };
    const submit = button(
      shortWorkbench ? '开始创作' : fiction ? '开始辅助创作' : '开始文章创作',
      () => void start(),
      true
    );
    submit.dataset.wrStartSubmit = 'true';
    submit.disabled = true;
    if (shortWorkbench)
      d.footer.append(
        element('p', 'wr-short-confirmation', '自动完成五步，阶段成果可随时查看。'),
        submit
      );
    else d.footer.append(button(ctx.page ? '放弃草稿' : '取消', d.requestDiscard), submit);
    function updateExecutionMode() {
      if (!executionMode) return;
      const automatic = executionMode.value === 'auto';
      submit.textContent = automatic ? '一键全自动创作' : '开始辅助创作';
      modeHint.textContent = automatic
        ? kind === 'short'
          ? '助手在内部逐项完成构思、细纲、分章写作与检查，全部完成后一次性交付完整候选稿；中间结果自动保存，发生故障可继续。'
          : '自动规划并完成本轮已选章节，逐章检查后交你审阅；不会越过你选定的章数或卷边界。'
        : kind === 'short'
          ? '先完成前半正文，由编辑检查和讨论问题；你阅读确认后，再继续后半与全文检查、包装。'
          : '先完成本轮选定章节及编辑检查，再交你阅读；由你决定何时继续下一批。';
    }
    if (executionMode) {
      executionMode.onchange = updateExecutionMode;
      updateExecutionMode();
    }
    async function loadProviders(initial) {
      if (submitting || refreshingModels || d.closed) return;
      refreshingModels = true;
      refreshModels.disabled = true;
      submit.disabled = true;
      if (!initial)
        [...seats.querySelectorAll('select')].forEach((s, i) => (seatChoices[i] = s.value));
      try {
        const result = await command('assistant.providers.list', {});
        if (d.closed) return;
        providers = list(result, 'providers');
        writerProvider = result.roles?.writer || '';
        defaultProvider =
          result.defaultProviderId ||
          providers.find((p) => p.isDefault)?.id ||
          providers[0]?.id ||
          '';
        if (editorCount && initial && !restored && !editorCountChanged) editorCount.value = '1';
        renderSeats();
        if (shortWorkbench && !providers.length) {
          advanced.open = true;
          message(d.feedback, '请先配置一个创作模型。');
        } else if (!initial)
          message(d.feedback, '已刷新文字模型，填写内容和你的选择保持原样。请核对后开始。');
      } catch (e) {
        if (!d.closed) {
          renderSeats();
          showError(d.feedback, e);
        }
      } finally {
        refreshingModels = false;
        if (!d.closed) {
          refreshModels.disabled = false;
          submit.disabled = false;
        }
      }
    }
    function readRequest() {
      const pastedReference = referenceContent.value.trim();
      const board = shortWorkbench && pastedReference ? null : boardReference?.read();
      const reference =
          boardReference?.mode.value === 'board' && (!shortWorkbench || board)
            ? board?.content || ''
            : pastedReference,
        ideaText = idea.value.trim();
      const hasSelectedTopic = Boolean(
        shortWorkbench && shortSchemeState?.selectedTopic?.seed?.trim()
      );
      if (shortWorkbench && !hasSelectedTopic && reference.trim().length < shortReferenceMin)
        throw new Error(shortReferenceMinError);
      if (shortWorkbench && hasSelectedTopic && reference.trim().length > 0 && reference.trim().length < shortReferenceMin)
        throw new Error('参考风格若填写请至少提供 500 字，或清空留作纯辅助选题创作。');
      if (!reference && !ideaText && !hasSelectedTopic)
        throw new Error(
          fiction
            ? '填写故事想法与创作要求，或粘贴参考小说后再开始。'
            : '填写本篇选题、补充要求，或提供参考正文后再开始。'
        );
      if (shortWorkbench && reference.trim().length > shortReferenceMax)
        throw new Error(shortReferenceMaxError);
      if (!shortWorkbench && countWords(reference) > 30000)
        throw new Error('参考正文超过 30,000 字。请缩小本轮参考范围后再开始，软件不会悄悄截断。');
      if (ideaText.length > 40002) throw new Error('故事想法与创作要求不能超过 40,000 字符。');
      const editors = [...seats.querySelectorAll('select')].map((s, i) => {
        if (shortWorkbench) return { role: 'chief', providerId: s.value };
        const profile = seatProfiles[i] || {},
          displayName = (profile.displayName || '').trim(),
          workInstructions = (profile.workInstructions || '').trim();
        if (countWords(displayName) > 40) throw new Error('编辑称呼最多 40 字。');
        if (countWords(workInstructions) > 2000) throw new Error('工作指令最多 2,000 字。');
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(displayName + workInstructions))
          throw new Error('编辑称呼或工作指令含异常控制字符。');
        return {
          role: i === 0 ? 'chief' : 'deputy',
          providerId: s.value,
          displayName,
          workInstructions
        };
      });
      if (shortWorkbench && shortSchemeState?.subEditorEnabled) {
        for (let i = 0; i < shortSchemeState.subEditorCount; i++) {
          const depId = shortSchemeState.subEditorModels[i] || '';
          if (!depId || !providers.some((p) => p.id === depId))
            throw new Error(`请为副编 ${i + 1} 选择一个已配置的独立审读模型。`);
          editors.push({ role: 'deputy', providerId: depId });
        }
      }
      if (!editors.length || editors.some((s) => !providers.some((p) => p.id === s.providerId)))
        throw new Error(
          shortWorkbench ? '请选择本机已配置的创作模型。' : '请为每位编辑选择本机已配置的文字模型。'
        );
      if (new Set(editors.map((e) => e.providerId)).size !== editors.length)
        throw new Error('独立编辑请选择不同模型配置；单模型自审请选择 1 位编辑。');
      const mode = readResearchMode();
      if (!['none', 'auto'].includes(mode)) throw new Error('请选择素材准备方式。');
      const lineBreak = ideaText.lastIndexOf('\n', 20000),
        splitAt =
          ideaText.length > 20000 && lineBreak >= ideaText.length - 20000 && lineBreak > 0
            ? lineBreak
            : 20000;
      if (ideaText.slice(splitAt).trim().length > 20000)
        throw new Error('故事想法与创作要求不能超过 40,000 字符。');
      const craftDirectives = craftUpgrade?.getSelectedDirectives?.() || '';
      const baseRequirements = ideaText.slice(splitAt).trim();
      const mergedRequirements = [baseRequirements, craftDirectives].filter(Boolean).join('\n');
      const args = {
        kind,
        ...(ctx.assistantHandoffId ? { assistantHandoffId: ctx.assistantHandoffId } : {}),
        market: market.value,
        name: name.value.trim(),
        // Preserve compatibility with the two persisted 20,000-character fields.
        idea: ideaText.slice(0, splitAt),
        requirements: mergedRequirements.slice(0, 20000),
        research: { mode },
        ...(shortWorkbench ? { shortWorkbench: true } : { approvalMode: approval.value }),
        ...(shortWorkbench && shortSchemeState?.selectedTopic?.seed
          ? { selectedTopic: copy(shortSchemeState.selectedTopic) }
          : {}),
        ...(shortWorkbench && reference ? { styleReferenceMode: true } : {}),
        ...(shortWorkbench && shortSchemeState?.kernel
          ? { spiritualKernel: shortSchemeState.kernel }
          : {}),
        ...(shortWorkbench && shortSchemeState?.categories?.length
          ? { categories: shortSchemeState.categories.slice(0, 2) }
          : {}),
        ...(shortWorkbench && shortSchemeState?.tags?.length
          ? { tags: shortSchemeState.tags.slice(0, 10) }
          : {}),
        ...(shortWorkbench && shortSchemeState?.prefs?.length
          ? { prefs: shortSchemeState.prefs.slice(0, 6) }
          : {}),
        ...(shortWorkbench && shortSchemeState?.subEditorEnabled
          ? {
              subEditorEnabled: true,
              subEditorCount: shortSchemeState.subEditorCount
            }
          : {}),
        editors
      };
      if (bodyTargetWords?.value || bodyTargetWords?.validity.badInput) {
        args.bodyTargetWords = Number(bodyTargetWords.value);
        if (
          !Number.isSafeInteger(args.bodyTargetWords) ||
          args.bodyTargetWords < 8000 ||
          args.bodyTargetWords > 30000
        )
          throw Error('正文目标请填写 8,000—30,000 的整数。');
      }
      if (bodyMaximumWords?.value || bodyMaximumWords?.validity.badInput) {
        args.bodyMaximumWords = Number(bodyMaximumWords.value);
        if (
          !args.bodyTargetWords ||
          !Number.isSafeInteger(args.bodyMaximumWords) ||
          args.bodyMaximumWords < args.bodyTargetWords ||
          args.bodyMaximumWords > 30000
        )
          throw Error('正文上限应为不低于正文目标、且不超过 30,000 的整数。');
      }
      if (executionMode) args.executionMode = executionMode.value;
      if (board) args.reference = board;
      else if (reference)
        args.reference = {
          title: shortWorkbench ? workbenchReferenceTitle() : referenceTitle.value.trim(),
          content: reference
        };
      if (kind === 'long') {
        args.targetWords = Number(targetWords.value);
        args.targetVolumes = Number(targetVolumes.value);
        args.chaptersPerRun = Number(chaptersPerRun.value);
        args.minWords = Number(minimum.value);
        args.maxWords = Number(maximum.value);
        if (
          !Number.isInteger(args.targetWords) ||
          args.targetWords < 20000 ||
          args.targetWords > 20000000 ||
          !Number.isInteger(args.targetVolumes) ||
          args.targetVolumes < 1 ||
          args.targetVolumes > 1000
        )
          throw new Error('请填写有效的预计字数和卷数。');
      } else if (kind === 'short' && !shortWorkbench) {
        if (market.value !== '印尼') {
          if (!['target', 'range'].includes(lengthMode.value))
            throw Error('请选择目标总字数或自定义范围。');
          args.lengthMode = lengthMode.value;
        }
        if (args.lengthMode === 'target') {
          args.targetTotalWords = Number(targetTotalWords.value);
          if (
            !Number.isSafeInteger(args.targetTotalWords) ||
            args.targetTotalWords < 8000 ||
            args.targetTotalWords > 30000
          )
            throw Error('目标总字数请填写 8,000—30,000 的整数。');
        } else {
          args.minWords = Number(minimum.value);
          args.maxWords = Number(maximum.value);
        }
        if (chapterCount.value.trim()) args.chapterCount = Number(chapterCount.value);
      } else if (kind === 'article') {
        const [min, max] = range.value.split('-').map(Number);
        args.minWords = min;
        args.maxWords = max;
      }
      if (fiction) {
        args.targetMarket = market.value === '印尼' ? 'ID' : 'CN';
        args.textLanguage = args.targetMarket === 'ID' ? 'id' : 'zh';
        args.countUnit = args.targetMarket === 'ID' ? 'words' : 'characters';
        if (
          !shortWorkbench &&
          args.lengthMode !== 'target' &&
          (!minimum.value.trim() || !maximum.value.trim())
        )
          throw new Error('请填写本次篇幅下限与上限。');
        if (
          kind === 'short' &&
          args.targetMarket === 'ID' &&
          !Number.isSafeInteger(args.chapterCount)
        )
          throw new Error('印尼短篇请明确填写章数。');
      }
      if (kind === 'article') {
        args.lane = lane.value.trim();
        args.audience = audience.value.trim();
        args.stance = stance.value.trim();
        args.tone = tone.value.trim();
      }
      return args;
    }
    async function start() {
      if (submitting || refreshingModels || d.closed) return;
      let args;
      try {
        args = readRequest();
      } catch (e) {
        showError(d.feedback, e);
        return;
      }
      const signature = JSON.stringify(args);
      if (signature !== lastFingerprint) {
        requestId = uid();
        lastFingerprint = signature;
      }
      args.requestId = requestId;
      submitting = true;
      d.lock(true);
      message(d.feedback, '正在建立作品与创作任务，请稍候…');
      try {
        ctx.page?.onPreserve?.(captureDraft());
        await ctx.onBeforeStart?.();
        if (d.closed || ctx.topicOwner?.() === false) return;
        const result = await command('writing.start', args);
        if (d.closed) return;
        if (typeof ctx.onCreated === 'function') await ctx.onCreated(result);
        created = true;
        d.lock(false);
        d.close();
      } catch (e) {
        if (!d.closed) showError(d.feedback, e);
      } finally {
        submitting = false;
        if (!d.closed) d.lock(false);
      }
    }
    await loadProviders(true);
    return d;
  }

  function exhaustedReaderProtocol(run) {
    const p = run?.error?.readerProtocolRecovery;
    return !!(
      p &&
      p.schema === 'shengjiang.reader-protocol-recovery.v1' &&
      p.authority === 'software_runtime' &&
      p.status === 'exhausted_invalid_responses' &&
      p.maximumCompleteRawResponses === 2 &&
      p.completeRawResponseCount === 2 &&
      p.ordinaryResumeAllowed === false &&
      p.projectId === run.projectId &&
      p.runId === run.id &&
      Array.isArray(p.responses) &&
      p.responses.length === 2
    );
  }
  function readerRequestRecovery(run) {
    return run?.readerRequestRecovery || run?.error?.readerRequestRecovery;
  }
  function blockedReaderRequest(run) {
    const p = readerRequestRecovery(run);
    return !!(
      p &&
      p.schema === 'shengjiang.reader-request-recovery.v1' &&
      p.authority === 'software_runtime' &&
      p.projectId === run.projectId &&
      p.runId === run.id &&
      p.applicability === 'reader' &&
      p.ordinaryResumeAllowed === false &&
      ['unknown', 'source_unverified'].includes(p.state)
    );
  }
  function blockedAuthorPreparation(run) {
    const p = run?.authorExpressionRecovery;
    return !!(
      p &&
      p.schema === 'shengjiang.author-expression-recovery.v1' &&
      p.authority === 'software_runtime' &&
      p.projectId === run.projectId &&
      p.runId === run.id &&
      p.applicability === 'author' &&
      p.ordinaryResumeAllowed === false
    );
  }
  function blockedPlanPreparation(run) {
    const p = run?.planPatchRecovery;
    return !!(
      p &&
      p.schema === 'shengjiang.plan-patch-recovery.v1' &&
      p.authority === 'software_runtime' &&
      p.projectId === run.projectId &&
      p.runId === run.id &&
      p.applicability === 'plan_patch' &&
      p.ordinaryResumeAllowed === false
    );
  }
  function contextFailureGuide(error, run) {
    if (
      run?.planPatchRecovery?.applicability === 'plan_patch' &&
      run.planPatchRecovery.state === 'provider_rejected'
    ) {
      const at = Date.parse(run.planPatchRecovery.retryNotBeforeAt);
      return {
        kind: 'provider-limit',
        title: '模型服务暂时拒绝了方案调整',
        message: '完整拒绝记录和已有方案已保存，未返回生成内容；费用情况仍未知。',
        hint:
          (Number.isFinite(at)
            ? '服务商建议最早在 ' +
              new Date(at).toLocaleString() +
              ' 后继续；到时请刷新任务并明确操作。'
            : '请核对该连接的额度或限流状态后，再明确继续。') + ' 软件不会自动重新提交。'
      };
    }
    if (blockedPlanPreparation(run))
      return {
        kind: 'plan-preparation-blocked',
        title: '方案调整尚未完成',
        message: ['unknown', 'partial'].includes(run.planPatchRecovery.state)
          ? '本次响应尚未确认完整，结果与费用仍未知，已有方案和请求记录已保存。'
          : '方案调整的回复或来源尚未通过核对，已有方案和回复已保存。',
        hint: '当前任务不再重复提交这份方案调整。请保留原材料，必要时新建任务并选择可用连接；已有完整回复先作本地核对，不会替旧请求补结果。'
      };
    if (run?.authorExpressionRecovery?.state === 'rejected_no_generation') {
      const at = Date.parse(run.authorExpressionRecovery.retryNotBeforeAt),
        when = Number.isFinite(at)
          ? '服务商建议最早在 ' +
            new Date(at).toLocaleString() +
            ' 后继续；到时请刷新任务并明确操作。'
          : '请核对该连接的额度或限流状态后，再明确继续。';
      return {
        kind: 'provider-limit',
        title: '模型服务暂时拒绝了表达准备',
        message: '完整拒绝记录已保存，未返回生成内容；费用情况仍未知。',
        hint: when + ' 软件不会自动重新提交；同一次继续操作只提交一次，已有材料保留。'
      };
    }
    if (blockedAuthorPreparation(run)) {
      const unknown = run.authorExpressionRecovery.state === 'unknown';
      return {
        kind: 'author-preparation-blocked',
        title: '表达准备尚未完成',
        message: unknown
          ? '本次响应尚未确认完整，结果与费用仍未知，现有材料和请求记录已保存。'
          : '本次表达准备的回复或来源尚未通过核对，原有材料和回复已保存。',
        hint: '当前任务不再提交这一步。请新建任务并选择可用连接；更改称呼、重复点击继续或追加意见不会重发原请求。已有完整回复会先作本地核对，不会替旧请求补结果。'
      };
    }
    if (exhaustedReaderProtocol(run))
      return {
        kind: 'reader-protocol-exhausted',
        title: '本轮审读的两份回复仍未通过格式核验',
        message: '两份完整回复和正文已保存，普通继续只会重读这两份回复，不会再请求第三次。',
        hint: '普通继续已停用。可以在高级恢复中明确更换编辑，或填写新的审读要求后带意见处理；可能产生新的模型费用。仅重审不会自动授权修改正文，原失败记录保留。'
      };
    if (blockedReaderRequest(run))
      return {
        kind: 'reader-request-unknown',
        title:
          readerRequestRecovery(run).state === 'source_unverified'
            ? '本次审读来源尚未核对'
            : '本次审读请求的回复尚未确认',
        message: '请求记录和正文已保留，结果与费用仍未知。普通继续不会重复提交这一次请求。',
        hint: '普通继续已停用。请先保留并核对原请求记录；真正返修正文形成新稿，或实际更换模型，才会按新来源开始审读，仍可能产生费用。只写“再试一次”、修改称呼或原样重交配置不会重发；已有完整回复会先复验并复用，不会替旧请求补结果。'
      };
    const code = String(error.code || '');
    if (code === 'PROVIDER_HTTP_429') {
      const r = error.providerRejectionRecovery;
      if (
        r?.applicability === 'not_applicable' ||
        (!r && !['review', 'final_review'].includes(error.step))
      )
        return {
          kind: 'provider-limit',
          title: '模型服务暂时拒绝了请求（429）',
          message: '已有内容和请求记录保留。',
          hint: '请核对该API的额度或限流状态后，再明确继续当前步骤；服务商未提供可验证的恢复时间时不猜测时刻。软件不会自动重发或把失败当作完成。'
        };
      const known = r?.manualRetryAvailable === true,
        at = Date.parse(r?.retryNotBeforeAt),
        when = Number.isFinite(at)
          ? '服务商建议最早在 ' +
            new Date(at).toLocaleString() +
            ' 后重试；到时刷新任务，再明确手动继续。'
          : '服务商没有提供可验证的恢复时间；请查看该账号额度后，再决定是否手动继续。';
      return {
        kind: 'provider-limit',
        title: '模型服务暂时拒绝了请求（429）',
        message: '已有内容和请求记录保留。',
        hint: known
          ? '已核对本次完整拒绝回执，未返回生成内容。' +
            when +
            ' 软件不会自动重发；再次提交仍可能消耗额度，不能保证届时服务可用。' +
            ([r.errorType, r.errorCode].filter(Boolean).length
              ? ' 服务商类型/代码：' + [r.errorType, r.errorCode].filter(Boolean).join(' / ') + '。'
              : '')
          : '当前记录缺少可核验的完整拒绝回执，普通继续保持停用，避免把结果未知的请求再次提交。请保留原记录核查；明确更换模型须走下方高级恢复，不会替旧请求补结果或评分。'
      };
    }
    if (code === 'WRITING_READER_SOURCE_UNCERTAIN')
      return {
        kind: 'reader-uncertain',
        title: '审读请求的回复尚未确认',
        message: '本次审读请求已经发起，但没有找到可核对的完整回复，结果和费用未知。',
        hint: '已有正文和审读记录已保存。请先核对本次模型请求记录；普通继续已停用，避免重复提交。若完整回复已经保存，恢复时会先核对并复用该回复。'
      };
    if (code === 'WRITING_READER_SOURCE_BINDING')
      return {
        kind: 'reader-source',
        title: '审读来源记录需要核对',
        message: '本次审读的正文、引用目录或已保存回复尚未对应到同一版本。',
        hint: '请保留当前正文与完整错误记录，核对本轮审读来源。软件只会复用来源一致的回复，不会把旧版引文当作当前正文。'
      };
    // Category groups transport and integrity failures too; only explicit capacity
    // codes establish that the complete input cannot fit in the selected window.
    if (['WRITING_READER_REVIEW', 'LONGFORM_REVIEW_READER_SOURCE'].includes(code))
      return {
        kind: 'reader-evidence',
        title: '审读观察的原文证据核验未完成',
        message: '本次读者观察尚未与当前原文、问题记录或阅读来源正确对应。',
        hint: '请展开“完整错误信息”，按具体原因核对当前审读材料，再点击“继续处理未完成步骤”。已有正文与问题继续保留；恢复可能产生新的模型调用。证据通过前不能把评分当作质量通过，也不必仅因这条错误调大模型窗口。'
      };
    if (
      [
        'CONTEXT_NEEDS_SPLIT',
        'LONGFORM_CONTEXT_NEEDS_SPLIT',
        'PROVIDER_CONTEXT_LIMIT',
        'CONTEXT_PREFLIGHT_FAILED'
      ].includes(code)
    )
      return {
        kind: 'capacity',
        title: '当前完整材料超过上下文预算',
        message: '当前必读材料无法放入所选模型的输入窗口。',
        hint: '请核对设置中的模型窗口与服务商实际支持的容量。修改配置后，在“更多设置 / 高级恢复”中勾选“使用设置中更新后的模型配置恢复”，再点击“继续处理未完成步骤”。完整正文和要求仍须通过阅读核验，不会用摘要替代。'
      };
    if (['WRITING_CONTEXT_COVERAGE', 'LONGFORM_CONTEXT_COVERAGE'].includes(code))
      return {
        kind: 'coverage',
        title: '分块审读的完整性核验未通过',
        message: '本次响应尚未证明完整覆盖了需要阅读的原文。',
        hint: '点击“继续处理未完成步骤”，重新核对未完成的审读步骤。恢复可能产生新的模型调用；只有覆盖核验通过后才会继续。若再次停在这里，请保留错误信息并检查模型响应，不必仅因这条错误调大窗口或缩小创作范围。'
      };
    if (
      [
        'WRITING_CONTEXT_SOURCE',
        'LONGFORM_CONTEXT_SOURCE_CHANGED',
        'CONTEXT_SOURCE_CHANGED'
      ].includes(code)
    )
      return {
        kind: 'source',
        title: '审读原文或来源版本需要核对',
        message: '本次审读所需的原文缺失，或来源版本已发生变化。',
        hint: '请先刷新任务、阅读当前保存的正文与材料，确认要处理的版本。不要用旧报告覆盖手改；核对来源后再点击“继续处理未完成步骤”。若仍提示来源不一致，请保留错误信息排查。'
      };
    if (code === 'WRITING_CONTEXT_ARTIFACT')
      return {
        kind: 'artifact',
        title: '审读响应记录校验未通过',
        message: '已保存的分块响应缺失或校验不一致，本次未复用。',
        hint: '请刷新任务并检查已有审读材料，再点击“继续处理未完成步骤”。恢复仍会校验响应记录；若同样报错，请保留错误信息排查，不要删除旧材料或把它当作已读通过。'
      };
    if (['WRITING_CONTEXT_DEPENDENCY', 'LONGFORM_CONTEXT_DEPENDENCY'].includes(code))
      return {
        kind: 'dependency',
        title: '本步仍有原文或前置材料需要核对',
        message: '审读所依赖的原文或前置材料尚未核实。',
        hint: '请展开“完整错误信息”，按具体原因核对待补读的原文或尚未确认的前置材料，再点击“继续处理未完成步骤”。恢复仍须完成依赖核验，不能把未找到的内容当作没有问题。'
      };
    if (code === 'WRITING_CONTEXT_ISSUE_DROPPED')
      return {
        kind: 'issues',
        title: '审读报告遗漏了已发现的实质问题',
        message: '分块中发现的问题未完整进入最终报告，本次报告未计分。',
        hint: '已有问题记录继续保留。点击“继续处理未完成步骤”，重新核对报告与问题清单；遗漏的问题处理完成前，不能据此认定质量通过。'
      };
    if (
      error.category === 'context' ||
      /^(?:WRITING_CONTEXT_|LONGFORM_CONTEXT_|CONTEXT_)/.test(code)
    )
      return {
        kind: 'integrity',
        title: '本步上下文材料核验未完成',
        message: '材料、配置或审读记录尚未通过本步核验。',
        hint: '请展开“完整错误信息”，按具体原因检查当前材料与配置，再点击“继续处理未完成步骤”。若原因仍不明确，请保留错误信息排查；目前不能仅凭这类错误认定模型窗口不足。'
      };
    return null;
  }

  function runFailureGuide(run) {
    if (
      ['queued', 'running'].includes(run.status) ||
      (!run.error &&
        !(
          blockedReaderRequest(run) ||
          blockedAuthorPreparation(run) ||
          blockedPlanPreparation(run)
        ))
    )
      return null;
    const error =
      run.error && typeof run.error === 'object'
        ? run.error
        : { message: run.error ? String(run.error) : '' };
    return contextFailureGuide({ ...error, step: error.step || run.currentStep }, run);
  }

  function scoredDisplay(run, editors) {
    if (isCurrentShortWorkbench(run)) return null;
    const q = run.quality;
    if (q?.reviewMode !== 'scored') return null;
    const cp = run.scoreCheckpoint,
      count = [1, 2, 3].includes(editors.length)
        ? editors.length
        : [1, 2, 3].includes(q.selectedEditors)
          ? q.selectedEditors
          : [1, 2, 3].includes(q.requiredEditors)
            ? q.requiredEditors
            : 0,
      policy = displayScorePolicy(count),
      historical = q.schema !== SCORE_POLICY;
    const seats = editors.length
      ? editors
      : Array.from({ length: count }, (_, i) => ({ seat: i + 1, role: i ? 'deputy' : 'chief' }));
    const configured =
      !!policy &&
      editors.length === count &&
      new Set(editors.map((e, i) => e.seat || i + 1)).size === count &&
      new Set(editors.map((e) => e.providerId)).size === count;
    const moving =
        ACTIVE.has(run.status) &&
        ![
          'review',
          'final_review',
          'discussion',
          'revision',
          'plan_review',
          'state_review'
        ].includes(run.currentStep),
      current =
        !historical &&
        configured &&
        !q.requiresCurrentReview &&
        !q.userRevisionPending &&
        /^[a-f0-9]{64}$/.test(q.reviewedSha256 || '') &&
        /^[a-f0-9]{64}$/.test(q.contextSha256 || '') &&
        !moving &&
        (!cp?.artifactSha256 || cp.artifactSha256 === q.reviewedSha256) &&
        (!cp?.contextSha256 || cp.contextSha256 === q.contextSha256);
    const rows = seats.map((editor, i) => {
      const seat = editor.seat || i + 1,
        matches = (q.scores || []).filter((s) => s?.seat === seat),
        entry = matches.length === 1 ? matches[0] : null,
        reports = (run.artifacts || []).filter(
          (a) => (a.id || a.artifactId) === entry?.reportArtifactId
        ),
        report = reports.length === 1 ? reports[0] : null,
        identity = report?.reviewer || report;
      const reportKind = q.scope === 'plan' ? 'plan_editor_report' : 'editor_report';
      const same =
        current &&
        entry?.valid === true &&
        report &&
        report.stepId === reportKind &&
        report.reviewSubject !== 'state' &&
        report.incomplete !== true &&
        report.truncated !== true &&
        report.transport?.complete !== false &&
        report.transport?.framingComplete !== false &&
        !report.errorCode &&
        editor.providerId &&
        editor.model &&
        entry.providerId === editor.providerId &&
        entry.model === editor.model &&
        identity.providerId === editor.providerId &&
        identity.model === editor.model &&
        identity.seat === seat &&
        report.reviewedSha256 === q.reviewedSha256 &&
        report.contextSha256 === q.contextSha256;
      const finite =
          typeof entry?.score === 'number' &&
          Number.isFinite(entry.score) &&
          entry.score >= 0 &&
          entry.score <= 100,
        score = finite && (historical || same) ? entry.score : null;
      return {
        editor,
        seat,
        score,
        reportArtifactId: entry?.reportArtifactId,
        reportSha256: report?.sha256,
        validScore: !!same && finite,
        passed: !!same && finite && entry.score >= policy.threshold && entry.meetsThreshold === true
      };
    });
    const passedEditors = rows.filter((row) => row.passed).length,
      scoreGatePassed =
        current &&
        !!policy &&
        passedEditors >= policy.requiredPasses &&
        q.scoreGatePassed === true &&
        q.allScoresPassed === true;
    return {
      q,
      current,
      historical,
      count,
      threshold: policy?.threshold,
      requiredPasses: policy?.requiredPasses,
      rows,
      passedEditors,
      scoreGatePassed,
      feedbackComplete: substantiveFeedbackComplete(q),
      round: Number.isSafeInteger(q.round) && q.round > 0 ? q.round : null,
      allPassed: scoreGatePassed && q.modelReviewPassed === true && substantiveFeedbackComplete(q)
    };
  }

  function reportScoreContext(run, artifact) {
    const editors = run.editors || run.input?.editors || [],
      qualities =
        run.quality?.scoreBasis === 'per_chapter'
          ? (run.quality.chapters || []).map((chapter) =>
              chapter.review && chapter.sha256 === chapter.review.reviewedSha256
                ? chapter.review
                : null
            )
          : [run.quality];
    for (const quality of qualities) {
      if (
        !quality?.scores?.some(
          (score) => score.reportArtifactId === (artifact.id || artifact.artifactId)
        )
      )
        continue;
      const rating = scoredDisplay(
          {
            ...run,
            quality,
            scoreCheckpoint: run.quality?.scoreBasis === 'per_chapter' ? null : run.scoreCheckpoint
          },
          editors
        ),
        row = rating?.rows.find(
          (value) => value.reportArtifactId === (artifact.id || artifact.artifactId)
        );
      return {
        rating,
        row,
        current: !!rating?.current && !!row?.validScore && row.reportSha256 === artifact.sha256
      };
    }
    return { rating: null, row: null, current: false };
  }

  function craftEvidenceView(craft) {
    const section = element('section', 'wr-report-craft');
    section.append(element('h3', '', '语气与段面的具体依据'));
    if (!craft || !Array.isArray(craft.findings) || !Array.isArray(craft.paragraphDecisions)) {
      section.append(
        element(
          'p',
          'wr-warning',
          '这份报告未提供新版语气与段面逐项依据，不能据此说明已完成本轮工艺复核。'
        )
      );
      return section;
    }
    section.append(
      element(
        'p',
        'wr-hint',
        '以下是模型对当前引文和段落候选的判断，仍需实际阅读；候选编号不是自动错误。'
      )
    );
    for (const finding of craft.findings) {
      if (!finding || typeof finding.quote !== 'string' || typeof finding.reason !== 'string')
        continue;
      const card = element('article', 'wr-report-issue');
      card.append(
        element(
          'h4',
          '',
          (finding.axis === 'language' ? '语气与表达' : '自然段与阅读拍') +
            ' · ' +
            (finding.decision === 'issue' ? '提出问题' : '有据保留')
        ),
        element('blockquote', 'wr-report-quote', finding.quote),
        element('p', '', finding.reason)
      );
      section.append(card);
    }
    const decisions = element('details', 'wr-report-terms');
    decisions.append(
      element(
        'summary',
        '',
        '查看段落候选处理依据（' +
          craft.paragraphDecisions.reduce(
            (n, d) => n + (Array.isArray(d?.ids) ? d.ids.length : 0),
            0
          ) +
          ' 段）'
      )
    );
    for (const d of craft.paragraphDecisions) {
      if (!d || !Array.isArray(d.ids) || typeof d.reason !== 'string') continue;
      decisions.append(
        element(
          'p',
          'wr-hint',
          d.ids.join('、') +
            ' · ' +
            (d.decision === 'issue' ? '需要处理' : '保留') +
            '：' +
            d.reason
        )
      );
    }
    section.append(decisions);
    return section;
  }
  function editorReportView(report, artifact, evidence) {
    if (
      report?.schema === 'shengjiang.editor-report.v2' &&
      typeof report.score === 'number' &&
      Number.isFinite(report.score) &&
      report.score >= 0 &&
      report.score <= 100 &&
      typeof report.summary === 'string'
    ) {
      const view = element('section', 'wr-readable-report wr-scored-report'),
        state = artifact.reviewSubject === 'state',
        plan = report.reviewTarget === 'plan' || artifact.stepId === 'plan_editor_report',
        rating = evidence?.rating,
        current =
          evidence?.current === true &&
          !state &&
          report.score === evidence.row?.score &&
          report.artifactSha256 === rating?.q.reviewedSha256 &&
          report.contextSha256 === rating?.q.contextSha256,
        passed = current && evidence.row.passed,
        scope =
          {
            first_half: '前半正文',
            second_half: '后半正文',
            current_body: '本轮实际送审内容',
            full: '本轮实际送审内容'
          }[report.reportedScope || report.reviewedScope] || '报告注明的送审内容',
        conclusion = element(
          'div',
          'wr-report-conclusion ' +
            (passed && rating.allPassed ? 'wr-report-clear' : 'wr-report-pending')
        );
      conclusion.append(
        element(
          'small',
          '',
          state ? '事实账的模型评分' : plan ? '方案的模型评分' : '正文的模型评分'
        ),
        element('h3', '', '实际评分 ' + String(report.score) + ' / 100')
      );
      if (artifact.model || artifact.reviewer?.model)
        conclusion.append(
          element('p', 'wr-hint', '模型：' + (artifact.model || artifact.reviewer.model))
        );
      conclusion.append(
        element(
          'p',
          '',
          current
            ? passed
              ? '本报告分数达线（至少' + rating.threshold + '分）；单份报告不代表任务整体通过。'
              : '本报告分数未达线；须至少' + rating.threshold + '分，等值即达线。'
            : historicalScoreNote(rating?.q)
        )
      );
      if (current && !rating.allPassed)
        conclusion.append(
          element('p', 'wr-hint', '当前任务仍须完成有效评分与实质问题处理，以任务当前状态为准。')
        );
      view.append(
        conclusion,
        element(
          'p',
          'wr-hint',
          '审读范围：' +
            scope +
            '。仅展示原报告评分与意见，不代表全书、人工审读、作者批准或问题清零。'
        ),
        element('h3', '', '评分依据'),
        element('p', 'wr-report-summary', report.summary)
      );
      const notes = [
        ...(Array.isArray(report.issues) ? report.issues : []),
        ...(Array.isArray(report.advisories) ? report.advisories : [])
      ];
      view.append(
        element('h3', '', '保留的审读意见（' + notes.length + '）'),
        element(
          'p',
          'wr-hint',
          '实质事实、因果、文字准确性及硬性要求须修复或有据裁决；纯审美与可选建议可保留，未修改不自动等于已解决。'
        )
      );
      for (const [index, note] of notes.entries()) {
        const card = element('article', 'wr-report-issue wr-report-preserved');
        card.append(element('h4', '', '意见 ' + (index + 1)));
        if (typeof note === 'string') card.append(element('p', '', note));
        else if (note && typeof note === 'object') {
          if (note.location) card.append(element('p', 'wr-report-location', String(note.location)));
          if (note.quote) card.append(element('blockquote', 'wr-report-quote', String(note.quote)));
          for (const key of ['reason', 'suggestion', 'acceptance'])
            if (typeof note[key] === 'string')
              card.append(
                element('p', '', key === 'suggestion' ? '参考建议：' + note[key] : note[key])
              );
        }
        view.append(card);
      }
      if (!notes.length) view.append(element('p', 'wr-hint', '此报告未列具体意见。'));
      return view;
    }
    if (
      !report ||
      Array.isArray(report) ||
      report.schema !== 'shengjiang.editor-report.v1' ||
      !['pass', 'revise', 'needs_review'].includes(report.verdict) ||
      typeof report.summary !== 'string' ||
      !Array.isArray(report.issues) ||
      report.issues.some(
        (i) =>
          !i ||
          ['location', 'quote', 'reason', 'suggestion', 'acceptance'].some(
            (k) => typeof i[k] !== 'string'
          )
      )
    )
      return null;
    const view = element('section', 'wr-readable-report'),
      state = artifact.reviewSubject === 'state',
      plan = report.reviewTarget === 'plan' || artifact.stepId === 'plan_editor_report',
      proof =
        report.proofreading && typeof report.proofreading === 'object' ? report.proofreading : {},
      unresolved =
        Number.isSafeInteger(proof.unresolved) && proof.unresolved >= 0 ? proof.unresolved : null;
    const complete =
        report.reviewedScope === 'full' &&
        ['reader', 'logic', 'style', 'proofreading', 'requirements'].every(
          (k) => report.coverage?.[k] === true
        ),
      clear =
        report.verdict === 'pass' &&
        !report.issues.length &&
        complete &&
        proof.completed === true &&
        proof.scope === 'full' &&
        unresolved === 0;
    const conclusion = element(
      'div',
      'wr-report-conclusion ' + (report.issues.length ? 'wr-report-revise' : 'wr-report-pending')
    );
    conclusion.append(
      element(
        'small',
        '',
        state ? '事实账的 AI 核对意见' : plan ? '方案的 AI 审读意见' : '正文的 AI 审读意见'
      ),
      element(
        'h3',
        '',
        report.issues.length
          ? '历史报告曾列问题'
          : clear
            ? '历史报告：模型当时未发现问题'
            : '历史报告：当时尚未形成完整明确结论'
      )
    );
    const model = artifact.model || artifact.reviewer?.model;
    if (typeof model === 'string' && model)
      conclusion.append(element('p', 'wr-hint', '模型：' + model));
    view.append(
      conclusion,
      element(
        'p',
        'wr-hint',
        state
          ? '按当前章正文核对候选索引；不计正文票，不是正文改写或人工核验，也不是作者批准。结论仅针对原报告注明的事实账版本。'
          : plan
            ? '以下为模型方案意见的可读呈现，不是作者批准，也不计正文通过票。结论仅针对原报告注明的受审版本。'
            : '以下为模型意见的可读呈现，不代表人工审读或作者确认。结论仅针对原报告注明的受审版本。'
      )
    );
    view.append(
      element('p', 'wr-hint', '旧版未评分：本报告没有现行 0—100 分评分，不把旧结论换算成分数。'),
      element('h3', '', '结论说明'),
      element('p', 'wr-report-summary', report.summary || '报告未填写具体说明。')
    );
    if (report.verdict === 'pass' && (report.issues.length || unresolved > 0))
      view.append(
        element('p', 'wr-warning', '报告结论与问题记录存在矛盾，仍需核对具体问题与未决项。')
      );
    if (!complete)
      view.append(
        element(
          'p',
          'wr-warning',
          '这份报告没有完整声明本次全文与各审读项覆盖，不能当作完整审读结论。'
        )
      );
    if (report.issues.length) {
      view.append(element('h3', '', '具体问题（' + report.issues.length + '）'));
      report.issues.forEach((issue, index) => {
        const card = element('article', 'wr-report-issue'),
          severity = ['P0', 'P1', 'P2'].includes(issue.severity)
            ? { P0: '严重问题（P0）', P1: '重要问题（P1）', P2: '一般问题（P2）' }[issue.severity]
            : '未标级别';
        card.append(
          element('h4', '', '问题 ' + (index + 1) + ' · ' + severity),
          element('p', 'wr-report-location', '位置：' + (issue.location || '报告未注明')),
          element('span', 'wr-report-label', '报告引用原文'),
          element('blockquote', 'wr-report-quote', issue.quote)
        );
        const details = element('dl', 'wr-report-details');
        for (const [label, key] of [
          ['问题原因', 'reason'],
          ['建议处理', 'suggestion'],
          ['修复验收', 'acceptance']
        ])
          details.append(element('dt', '', label), element('dd', '', issue[key]));
        card.append(details);
        view.append(card);
      });
    } else view.append(element('p', 'wr-hint', '此报告没有列出具体问题；这不等于已完成人工检查。'));
    const proofreading = element('section', 'wr-report-proofreading');
    proofreading.append(
      element('h3', '', '模型自报文字校对'),
      element(
        'p',
        '',
        proof.completed === true && proof.scope === 'full'
          ? '模型自报已完成本次全文慢校。'
          : '报告未提供已完成本次全文慢校的完整声明。'
      ),
      element(
        'p',
        '',
        unresolved === null ? '未决数量：未提供有效记录。' : '未决数量：' + unresolved + ' 项。'
      ),
      element('p', 'wr-hint', '这是模型自报记录，非人工慢校。问题与引用仍须核对当前稿件。')
    );
    const terms = Array.isArray(proof.standardTerms)
      ? proof.standardTerms.filter((t) => t && typeof t.term === 'string')
      : [];
    if (terms.length) {
      const words = element('details', 'wr-report-terms'),
        list = element('ul');
      words.append(element('summary', '', '模型标准词表（' + terms.length + ' 项）'));
      terms.forEach((t) => {
        const row = element('li');
        row.append(element('strong', '', t.term));
        const variants = Array.isArray(t.variants)
          ? t.variants.filter((v) => typeof v === 'string')
          : [];
        if (variants.length)
          row.append(document.createTextNode(' · 允许变体：' + variants.join('、')));
        list.append(row);
      });
      words.append(list);
      proofreading.append(words);
    }
    view.append(proofreading);
    if (!state && !plan) view.append(craftEvidenceView(report.craftReview));
    return view;
  }
  async function openArtifact(ctx) {
    const d = dialog(ctx.title || '创作材料', 'wr-artifact-dialog'),
      text = element('pre', 'wr-artifact-text', '正在读取完整材料…'),
      meta = element('p', 'wr-hint'),
      version = element('details', 'wr-version-details');
    version.append(element('summary', '', '版本校验信息'), meta);
    d.body.append(version, text);
    d.footer.append(button('关闭', d.close));
    let preview;
    const clearPreview = () => {
      preview?.destroy?.();
      preview = undefined;
    };
    d.onClose(clearPreview);
    ctx.onOpen?.(d);
    try {
      const result = await command('writing.artifact', {
          projectId: ctx.projectId,
          id: ctx.id,
          artifactId: ctx.artifactId
        }),
        artifact = result.artifact || result;
      if (!d.closed) {
        d.head.querySelector('h2').textContent = artifact.title || ctx.title || '创作材料';
        text.textContent = artifact.content ?? artifact.text ?? '';
        meta.textContent = [
          artifact.sha256 ? '材料 SHA：' + artifact.sha256 : '',
          artifact.reviewSubject === 'state'
            ? '事实账模型核对报告'
            : MATERIAL_TYPES[artifact.kind || artifact.type] || '创作材料'
        ]
          .filter(Boolean)
          .join(' · ');
        if (!text.textContent) message(d.feedback, '此材料尚无正文；请等待对应步骤完成。');
        else if (ctx.sha256 && ctx.sha256 !== artifact.sha256)
          showError(d.feedback, new Error('材料版本已经变化，请关闭并刷新任务后重新阅读。'));
        else
          d.artifact = {
            id: artifact.id || ctx.artifactId,
            sha256: artifact.sha256,
            content: text.textContent
          };
      }
      if (
        !d.closed &&
        d.artifact &&
        ((artifact.adoptable === true &&
          ['manuscript', 'chapter', 'article'].includes(artifact.kind)) ||
          artifact.kind === 'chapter_version')
      ) {
        let exporting = false;
        const folder = button('打开导出目录', async () => {
          try {
            await global.studio?.openFolder?.('exports');
          } catch (e) {
            if (!d.closed) showError(d.feedback, e);
          }
        });
        folder.hidden = true;
        folder.dataset.wrExportFolder = 'true';
        const html = button('导出 HTML 阅读版', () => void exportManuscript('html'));
        html.dataset.wrExportFormat = 'html';
        const txt = button('导出 TXT', () => void exportManuscript('txt')),
          markdown = button('导出 Markdown', () => void exportManuscript('md'));
        txt.dataset.wrExportFormat = 'txt';
        markdown.dataset.wrExportFormat = 'md';
        d.footer.prepend(txt, markdown, html, folder);
        async function exportManuscript(format) {
          if (d.closed || exporting) return;
          exporting = true;
          txt.disabled = markdown.disabled = html.disabled = true;
          try {
            const value = await command('writing.export', {
                projectId: ctx.projectId,
                id: ctx.id,
                artifactId: d.artifact.id,
                sha256: d.artifact.sha256,
                format
              }),
              saved = value.result || value;
            if (
              saved.artifactId !== d.artifact.id ||
              saved.sha256 !== d.artifact.sha256 ||
              typeof saved.filePath !== 'string' ||
              !Number.isSafeInteger(saved.bytes)
            )
              throw new Error('导出回执与当前工件版本不一致，请核对后再使用。');
            if (!d.closed) {
              d.lastExport = saved;
              message(
                d.feedback,
                `${saved.alreadyExists ? '本版成稿已保存在：' : '成稿已保存到：'}${saved.filePath}\n${saved.bytes.toLocaleString()} 字节 · 正文版本 ${saved.sha256}${format === 'html' ? '\nHTML 文件 SHA ' + saved.fileSha256 : ''}`
              );
              folder.hidden = typeof global.studio?.openFolder !== 'function';
            }
          } catch (e) {
            if (!d.closed) showError(d.feedback, e);
          } finally {
            exporting = false;
            if (!d.closed) txt.disabled = markdown.disabled = html.disabled = false;
          }
        }
      }
      const step = artifact.stepId || artifact.step || artifact.kind,
        bodyStep = ['delivery', 'draft', 'revision', 'chapter_version', 'first_half'].includes(
          step
        );
      let structured = false,
        parsedContent;
      try {
        parsedContent = JSON.parse(
          text.textContent
            .trim()
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, '')
        );
        structured = parsedContent !== null && typeof parsedContent === 'object';
      } catch {}
      if (!d.closed && d.artifact && artifact.kind === 'project_brief') {
        const reading = materialView(
          structured ? JSON.stringify(parsedContent) : d.artifact.content
        );
        const original = element('details', 'wr-version-details');
        original.append(element('summary', '', '查看原始材料'));
        d.body.insertBefore(reading, text);
        d.body.append(original);
        original.append(text);
        if (typeof global.studio?.saveTextFile === 'function') {
          const save = button('另存立项方案 TXT', async () => {
            if (save.disabled || d.closed) return;
            save.disabled = true;
            try {
              const result = await global.studio.saveTextFile({
                text: reading.innerText,
                suggestedName: (artifact.title || '长篇立项') + '.txt',
                extension: 'txt'
              });
              if (!result || (result.ok === false && !result.cancelled))
                throw Error(result?.error?.message || '保存失败，请重新选择可写入的位置。');
              if (!d.closed)
                message(
                  d.feedback,
                  result.cancelled
                    ? '已取消另存。'
                    : '立项方案已保存到：' + (result.path || result.filePath)
                );
            } catch (e) {
              if (!d.closed) showError(d.feedback, e);
            } finally {
              if (!d.closed) save.disabled = false;
            }
          });
          d.footer.prepend(save);
        }
      }
      if (!d.closed && ['editor_report', 'plan_editor_report'].includes(step)) {
        let evidence;
        try {
          const run = runOf(await command('writing.get', { projectId: ctx.projectId, id: ctx.id }));
          if (!d.closed) evidence = reportScoreContext(run, artifact);
        } catch {}
        if (d.closed) return d;
        const report = editorReportView(parsedContent, artifact, evidence);
        if (report) {
          const modes = element('div', 'wr-run-actions');
          modes.setAttribute('role', 'group');
          modes.setAttribute('aria-label', '报告阅读方式');
          modes.style.margin = '12px 0 18px';
          const readable = button('可读报告', () => setReportMode('readable')),
            raw = button('原始报告', () => setReportMode('raw'));
          readable.dataset.wrReportMode = 'readable';
          raw.dataset.wrReportMode = 'raw';
          modes.append(readable, raw);
          d.body.insertBefore(modes, text);
          d.body.append(report);
          d.onClose(() => report.replaceChildren());
          function setReportMode(mode) {
            if (d.closed) return;
            text.hidden = mode !== 'raw';
            report.hidden = mode === 'raw';
            for (const [control, value] of [
              [readable, 'readable'],
              [raw, 'raw']
            ]) {
              control.setAttribute('aria-pressed', String(mode === value));
              control.classList.toggle('wr-primary', mode === value);
            }
          }
          setReportMode('readable');
        }
      }
      let kind = ctx.runKind || ctx.kind;
      if (!d.closed && bodyStep && !structured && !kind) {
        try {
          const run = runOf(await command('writing.get', { projectId: ctx.projectId, id: ctx.id }));
          kind = run.kind || run.input?.kind;
        } catch {}
      }
      if (
        !d.closed &&
        bodyStep &&
        !structured &&
        ['short', 'long', 'article'].includes(kind) &&
        typeof global.SJWritingReadingView?.render === 'function'
      ) {
        const modes = element('div', 'wr-run-actions'),
          host = element('div', 'wr-reading-host');
        modes.setAttribute('role', 'group');
        modes.setAttribute('aria-label', '正文阅读方式');
        modes.style.margin = '12px 0 18px';
        host.hidden = true;
        const controls = [
          ['reading', '阅读版'],
          ['phone', '手机阅读预览'],
          ['raw', '原始文稿']
        ].map(([mode, label]) => {
          const control = button(label, () => setMode(mode));
          control.dataset.wrReadingMode = mode;
          modes.append(control);
          return [mode, control];
        });
        d.body.insertBefore(modes, text);
        d.body.append(host);
        function setMode(mode) {
          if (d.closed) return;
          clearPreview();
          if (mode !== 'raw') {
            try {
              preview = global.SJWritingReadingView.render(host, {
                content: text.textContent,
                kind,
                mode: mode === 'phone' ? 'phone' : 'desktop'
              });
            } catch (e) {
              showError(d.feedback, e);
              mode = 'raw';
            }
          }
          host.hidden = mode === 'raw';
          text.hidden = mode !== 'raw';
          for (const [value, control] of controls) {
            control.setAttribute('aria-pressed', String(mode === value));
            control.classList.toggle('wr-primary', mode === value);
          }
        }
        setMode('reading');
      } else if (
        !d.closed &&
        bodyStep &&
        !structured &&
        kind === 'article' &&
        typeof global.SJWritingArticlePreview?.render === 'function'
      ) {
        // Compatibility for an older host which has not loaded the shared reading module.
        const modes = element('div', 'wr-run-actions'),
          host = element('div', 'wr-article-preview-host');
        modes.setAttribute('role', 'group');
        modes.setAttribute('aria-label', '文章阅读方式');
        const raw = button('原始文稿', () => setMode('raw')),
          phone = button('手机阅读预览', () => setMode('phone'));
        raw.dataset.wrReadingMode = 'raw';
        phone.dataset.wrReadingMode = 'phone';
        modes.append(phone, raw);
        d.body.insertBefore(modes, text);
        d.body.append(host);
        function setMode(mode) {
          if (d.closed) return;
          clearPreview();
          if (mode === 'phone')
            preview = global.SJWritingArticlePreview.render(host, { content: text.textContent });
          host.hidden = mode !== 'phone';
          text.hidden = mode === 'phone';
          raw.setAttribute('aria-pressed', String(mode === 'raw'));
          phone.setAttribute('aria-pressed', String(mode === 'phone'));
        }
        setMode('raw');
      }
    } catch (e) {
      if (!d.closed) showError(d.feedback, e);
    }
    return d;
  }
  const MANUSCRIPT_PARTS = {
    first_half: '前半',
    second_half: '后半',
    body: '当前正文',
    full: '全文'
  };
  async function copyManuscriptText(content) {
    if (typeof content !== 'string' || !content) throw Error('这部分还没有可复制的正文。');
    if (typeof hooks.copyText === 'function') await hooks.copyText(content);
    else if (typeof global.studio?.copyText === 'function') await global.studio.copyText(content);
    else if (typeof global.navigator?.clipboard?.writeText === 'function')
      await global.navigator.clipboard.writeText(content);
    else throw Error('当前环境暂不能复制，请打开阅读后选中正文复制。');
  }
  function manuscriptValue(value, part) {
    const result = value?.manuscript || value;
    if (
      !result ||
      result.part !== part ||
      typeof result.available !== 'boolean' ||
      typeof result.content !== 'string' ||
      (result.available && (!result.content || !/^[a-f0-9]{64}$/.test(result.sha256 || '')))
    )
      throw Error('正文读取结果不完整，请刷新后重试。');
    return result;
  }
  const manuscriptSourceNotice = (value) =>
    value?.documentChanged
      ? value.notice ||
        '作品正文已有手改；这里显示本轮任务保留稿，未覆盖手改。可在作品正文查看实际手改。'
      : '';
  const manuscriptPartLabel = (value, part) =>
    value?.documentChanged
      ? { first_half: '任务前半', second_half: '任务后半', body: '任务正文', full: '任务全文' }[
          part
        ] || '任务保留稿'
      : part === 'body'
        ? '正文'
        : MANUSCRIPT_PARTS[part];
  function manuscriptCountText(value) {
    if (!value?.available) return '';
    const render = (m, label) => {
      if (
        !m ||
        !['bodyCharacters', 'introCharacters', 'totalCharacters'].every(
          (k) => Number.isSafeInteger(m[k]) && m[k] >= 0
        ) ||
        m.totalCharacters !== m.bodyCharacters + m.introCharacters
      )
        return '';
      const unit = m.countUnit === 'words' ? ' kata' : ' 字';
      return `${label}：正文 ${m.bodyCharacters.toLocaleString()}${unit} · 导语 ${m.introCharacters.toLocaleString()}${unit} · 合计 ${m.totalCharacters.toLocaleString()}${unit}。`;
    };
    const current =
        value.metrics?.sourceSha256 === value.sha256 ? render(value.metrics, '当前阅读范围') : '',
      saved =
        value.savedMetrics?.scope === 'saved_body_and_intro' &&
        /^[a-f0-9]{64}$/.test(value.savedMetrics.sourceSha256 || '')
          ? render(value.savedMetrics, '本任务已保存正文 + 导语')
          : '';
    if (!current && !saved) return '';
    return (
      current +
      (current && value.part !== 'full' ? '当前范围未包含的导语不计入此项。' : '') +
      (saved && value.savedMetrics.sourceSha256 !== value.sha256
        ? '\n' +
          saved +
          (value.savedMetrics.packagingReviewPending
            ? '包装仍待复验；这项统计不表示成稿或已采用。'
            : '这项统计不表示作者已采用。')
        : '') +
      '\n' +
      (value.metrics?.countUnit === 'words'
        ? '印尼语按 kata 空白分词并排除纯标点；章名不计。'
        : '计数含标点，不含空白、书名、章名及“全文完”标记。')
    );
  }
  function runLengthText(input = {}) {
    if (input.kind !== 'short') return '';
    const contract = input.lengthContract || input,
      min = contract.minWords,
      max = contract.maxWords,
      unit = input.countUnit === 'words' || input.targetMarket === 'ID' ? ' kata' : ' 字';
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)) return '';
    const target = contract.targetTotalWords || input.targetTotalWords,
      mode = contract.mode || input.lengthMode;
    return (
      (mode === 'target' && Number.isSafeInteger(target)
        ? `目标总字数 ${target.toLocaleString()}${unit}（正文 + 导语）；允许范围 ${min.toLocaleString()}—${max.toLocaleString()}${unit}。`
        : `${mode === 'range' ? '自定义范围' : '原任务范围'}：正文至少 ${min.toLocaleString()}${unit}，正文 + 导语最多 ${max.toLocaleString()}${unit}。`) +
      (contract.maxWordsSource === 'software_default'
        ? '只给下限时，上限由本软件默认为下限的 1.2 倍（最高 30,000 字）；可明确指定更大上限。'
        : '') +
      (unit === ' 字' ? '含标点，不含空白、书名和章名。' : '按本任务冻结的 kata 口径计数。')
    );
  }
  function manuscriptPreview(host, value, kind, mode) {
    host.replaceChildren();
    if (kind !== 'article' && typeof global.SJWritingReadingView?.render === 'function')
      return global.SJWritingReadingView.render(host, { content: value.content, mode });
    if (
      kind === 'article' &&
      mode === 'phone' &&
      typeof global.SJWritingArticlePreview?.render === 'function'
    )
      return global.SJWritingArticlePreview.render(host, { content: value.content });
    host.append(element('pre', 'wr-manuscript-text', value.content));
    return {
      destroy() {
        host.replaceChildren();
      }
    };
  }
  function openManuscriptReader(value, kind, onRead) {
    const d = dialog(
        value.documentChanged
          ? manuscriptPartLabel(value, value.part) + ' · 任务保留稿'
          : value.title || MANUSCRIPT_PARTS[value.part] || '正文阅读',
        'wr-manuscript-dialog'
      ),
      host = element('div', 'wr-manuscript-dialog-host'),
      tools = element('div', 'wr-run-actions');
    let preview;
    const show = (mode) => {
      preview?.destroy?.();
      preview = manuscriptPreview(host, value, kind, mode);
    };
    tools.append(
      button('手机排版', () => show('phone')),
      button('宽屏阅读', () => show('desktop'))
    );
    if (value.documentChanged)
      d.body.append(
        element('p', 'wr-manuscript-source-warning wr-warning', manuscriptSourceNotice(value))
      );
    const counts = element('p', 'wr-hint wr-manuscript-counts', manuscriptCountText(value));
    counts.style.whiteSpace = 'pre-line';
    counts.hidden = !counts.textContent;
    d.body.append(counts, tools, host);
    d.footer.prepend(
      button('复制' + manuscriptPartLabel(value, value.part), async () => {
        try {
          await copyManuscriptText(value.content);
          if (!d.closed)
            message(
              d.feedback,
              value.documentChanged
                ? '已复制任务保留稿；作品正文手改保持。'
                : '已复制当前所读版本。'
            );
        } catch (e) {
          if (!d.closed) showError(d.feedback, e);
        }
      })
    );
    d.footer.append(button('关闭', d.close));
    d.onClose(() => preview?.destroy?.());
    show('phone');
    onRead?.(value);
    return d;
  }
  function mount(container, ctx) {
    if (!container) throw new Error('找不到创作工作流容器。');
    let disposed = false,
      currentProject = ctx.project,
      currentRun,
      timer,
      loading = false,
      acting = false,
      signature = '',
      runs = [],
      selectedArtifact = '',
      artifactDialog;
    const accountId = () => global.SJAccess?.accountId?.() ?? null;
    const workspaceOwner = accountId();
    const projectId = currentProject.id;
    let historyRevoked = false;
    let historyHead = null;
    let historyOffset = null;
    let loadingOlder = false;
    let refreshingHistory = false;
    let selectedRunId = ctx.runId || '';
    const current = () =>
      !disposed && !historyRevoked && accountId() === workspaceOwner && currentProject.id === projectId;
    const instructionDrafts = new Map(),
      resumeRequests = new Map(),
      stateVerifyRequests = new Map(),
      refreshProviderDrafts = new Map(),
      refreshCraftDrafts = new Map(),
      stageDrafts = new Map(),
      replacementDrafts = new Map(),
      lengthAdjustmentDrafts = new Map(),
      inlineMaterials = new Map(),
      detailOpenDrafts = new Map(),
      advancedOpenDrafts = new Map();
    let manuscriptState = null;
    if (
      typeof ctx.runId === 'string' &&
      typeof ctx.initialFeedback === 'string' &&
      ctx.initialFeedback.length <= 20000
    )
      instructionDrafts.set(ctx.runId, ctx.initialFeedback);
    container.classList.add('wr-workbench');
    container.replaceChildren();
    const head = element('div', 'wr-workbench-head'),
      heading = element('div');
    heading.append(
      element(
        'h2',
        '',
        ctx.embeddedLongform
          ? '审阅与续写'
          : currentProject.creation?.kind === 'short'
            ? '短篇创作'
            : currentProject.creation?.kind === 'long'
              ? '长篇创作'
              : '创作工作流'
      ),
      element('p', 'wr-hint', '看当前进度，阅读正文；需要你决定或遇到问题时，会在这里说明。')
    );
    head.append(heading);
    const refresh = button('刷新进度', () => void load(true));
    head.append(refresh);
    container.append(head);
    const disposePrivateReview = mountPrivateReviewEntry(
      head,
      currentProject.creation?.kind || currentProject.type,
      () => !disposed
    );
    const empty = element('section', 'wr-empty'),
      body = element('section', 'wr-run-body'),
      feedback = element('p', 'wr-feedback');
    feedback.setAttribute('role', 'status');
    container.append(empty, body, feedback);
    const history = element('select', 'wr-history'),
      older = button('加载更早的创作任务', () => void loadOlder()),
      historyStatus = element('span', 'wr-history-status');
    history.setAttribute('aria-label', '创作任务历史');
    history.dataset.accessView = older.dataset.accessView = 'true';
    older.className = 'wr-history-more';
    older.hidden = true;
    historyStatus.setAttribute('role', 'status');
    historyStatus.setAttribute('aria-live', 'polite');
    head.append(history, older, historyStatus);
    history.onchange = () => {
      if (!current() || ![...history.options].some((option) => option.value === history.value))
        return;
      selectedRunId = history.value;
      signature = '';
      void load(false);
    };
    function revokeHistory() {
      if (historyRevoked || accountId() === workspaceOwner) return;
      historyRevoked = true;
      clearTimeout(timer);
      older.hidden = true;
      history.replaceChildren();
      runs = [];
      currentRun = undefined;
      manuscriptState?.preview?.destroy?.();
      manuscriptState = null;
      body.replaceChildren();
      feedback.textContent = '';
      artifactDialog?.close?.();
      message(historyStatus, '');
    }
    global.addEventListener?.('sj-access-changed', revokeHistory);
    function updateHistoryControls() {
      refresh.disabled = loading || loadingOlder;
      older.disabled = loadingOlder || refreshingHistory;
      older.hidden = historyOffset === null;
      older.textContent = loadingOlder ? '正在加载更早的任务…' : '加载更早的创作任务';
    }
    function showHistory() {
      const options = runs.map((r) => [r.id, runLabel(r)]);
      if (currentRun?.id === selectedRunId && !runs.some((r) => r.id === currentRun.id))
        options.push([currentRun.id, runLabel(currentRun)]);
      selectOptions(history, options, selectedRunId);
    }
    function pages(result, offset = 0) {
      const rows = list(result, 'items');
      return {
        rows: rows.length || !Array.isArray(result?.runs) ? rows : result.runs,
        next:
          Number.isSafeInteger(result?.nextOffset) && result.nextOffset > offset
            ? result.nextOffset
            : null
      };
    }
    function mergeRuns(incoming, existing) {
      const known = new Set();
      return [...incoming, ...existing].filter((run) => {
        if (known.has(run.id)) return false;
        known.add(run.id);
        return true;
      });
    }
    const listHistory = (offset) =>
      command(
        ctx.embeddedLongform ? 'longform.list' : 'writing.list',
        { projectId, view: 'summary', ...(offset ? { offset } : {}) },
        current
      );
    async function loadOlder() {
      if (!current() || loadingOlder || refreshingHistory || historyOffset === null) return;
      const offset = historyOffset;
      loadingOlder = true;
      message(historyStatus, '');
      updateHistoryControls();
      try {
        const { rows, next } = pages(await listHistory(offset), offset);
        if (!current()) return;
        const previousLength = runs.length;
        runs = mergeRuns(runs, rows);
        historyOffset = next;
        showHistory();
        const added = runs.length - previousLength;
        let notice = '本页任务已在列表中，可继续加载。';
        if (added) notice = `已加载 ${added} 条更早的任务。`;
        else if (next === null) notice = '已到最早的任务。';
        message(historyStatus, notice);
      } catch (error) {
        if (current())
          showError(historyStatus, new Error('未能加载更早的任务。' + (error?.message || '请重试。')));
      } finally {
        loadingOlder = false;
        if (current()) updateHistoryControls();
      }
    }
    function fail(e) {
      if (!disposed) showError(feedback, e);
    }
    function statusLabel(r) {
      return r.awaitingApproval?.type === 'first_half' &&
        ['awaiting_approval', 'waiting_approval'].includes(r.status)
        ? '等你确认前半正文'
        : STATUS[r.status] || r.status;
    }
    function runLabel(r) {
      return `${KINDS[r.kind || r.input?.kind] || '创作任务'} · ${statusLabel(r)} · ${r.createdAt ? new Date(r.createdAt).toLocaleString() : r.id.slice(0, 8)}`;
    }
    async function notifyProject() {
      const p = await command('project.get', { id: currentProject.id });
      if (disposed) return;
      currentProject = p;
      await ctx.onProjectChanged?.(p);
    }
    function args(extra = {}) {
      return { projectId: currentProject.id, id: currentRun.id, ...extra };
    }
    function replacementDraft(run) {
      if (!replacementDrafts.has(run.id))
        replacementDrafts.set(run.id, {
          enabled: false,
          choices: [],
          providers: [],
          defaultProviderId: '',
          loaded: false,
          loading: false,
          error: ''
        });
      return replacementDrafts.get(run.id);
    }
    async function loadReplacementProviders(run) {
      const draft = replacementDraft(run);
      if (draft.loading || disposed) return;
      draft.loading = true;
      draft.error = '';
      signature = '';
      paint();
      try {
        const result = await command('assistant.providers.list', {});
        if (disposed) return;
        draft.providers = list(result, 'providers');
        draft.defaultProviderId = result.defaultProviderId || '';
        draft.writerProviderId = result.roles?.writer || '';
        draft.loaded = true;
        const editors = run.editors || run.request?.editors || run.input?.editors || [],
          used = new Set(draft.choices.filter(Boolean));
        for (let i = 0; i < editors.length; i++)
          if (!Object.hasOwn(draft.choices, i)) {
            const preferred =
                i === 0
                  ? preferredWritingChief(
                      draft.providers,
                      draft.defaultProviderId,
                      used,
                      draft.writerProviderId
                    )
                  : draft.providers.find(
                      (p) =>
                        p.id === editors[i].providerId &&
                        p.lastTest?.ok !== false &&
                        !used.has(p.id)
                    ),
              next =
                preferred ||
                draft.providers.find((p) => p.lastTest?.ok !== false && !used.has(p.id));
            draft.choices[i] = next?.id || '';
            if (draft.choices[i]) used.add(draft.choices[i]);
          }
      } catch (e) {
        if (!disposed) draft.error = e?.message || String(e);
      } finally {
        draft.loading = false;
        if (!disposed && currentRun?.id === run.id) {
          signature = '';
          paint();
        }
      }
    }
    function replacementEditors(run) {
      const draft = replacementDraft(run);
      if (
        !draft.enabled ||
        !['failed', 'interrupted', 'needs_review', 'cancelled'].includes(run.status)
      )
        return undefined;
      const frozen = run.editors || run.request?.editors || run.input?.editors || [];
      if (!draft.loaded || draft.loading)
        throw Error('先等待本机模型列表读取完成，再明确执行更换。');
      const selected = frozen.map((_, i) => draft.providers.find((p) => p.id === draft.choices[i]));
      if (!frozen.length || selected.some((p) => !p))
        throw Error('请按本轮原有席位数为每一位编辑选择仍存在的模型配置。');
      const connection = (p) => {
        let base = p.baseUrl || '';
        try {
          base = new URL(base).href;
        } catch {}
        return JSON.stringify([p.protocol || 'openai', base.replace(/\/+$/, ''), p.model]);
      };
      if (
        new Set(selected.map((p) => p.id)).size !== selected.length ||
        new Set(selected.map(connection)).size !== selected.length
      )
        throw Error('本轮独立编辑不能重复使用同一模型配置或相同连接与型号，请重新选择。');
      return selected.map((p, i) => ({ providerId: p.id, role: i === 0 ? 'chief' : 'deputy' }));
    }
    async function readArtifact(run, artifact) {
      if (!current()) return;
      const viewer = await openArtifact({
        projectId: currentProject.id,
        id: run.id,
        artifactId: artifact.id || artifact.artifactId,
        title: artifact.title,
        sha256: artifact.sha256,
        runKind: run.kind || run.input?.kind,
        onOpen(d) {
          artifactDialog?.close?.();
          artifactDialog = d;
          if (!current()) d.close();
        }
      });
      if (!current()) {
        viewer.close();
        return;
      }
      if (viewer.artifact) {
        selectedArtifact = viewer.artifact.id + ':' + viewer.artifact.sha256;
        signature = '';
        paint();
      }
    }
    function renderManuscriptHub(run, artifacts) {
      let state = manuscriptState;
      if (!state || state.runId !== run.id) {
        state?.preview?.destroy?.();
        state = {
          runId: run.id,
          part:
            run.awaitingApproval?.type === 'first_half'
              ? 'first_half'
              : run.deliveryArtifactId
                ? 'full'
                : 'body',
          epoch: 0,
          parts: {},
          value: null,
          mode: 'phone',
          sourceKey: '',
          renderedKey: ''
        };
        manuscriptState = state;
        state.panel = element('section', 'wr-manuscript-hub');
        state.title = element('h3', '', '正文阅读');
        state.nav = element('div', 'wr-manuscript-parts');
        state.nav.setAttribute('role', 'group');
        state.nav.setAttribute('aria-label', '选择正文范围');
        state.meta = element('p', 'wr-hint');
        state.sourceWarning = element('p', 'wr-manuscript-source-warning wr-warning');
        state.sourceWarning.setAttribute('role', 'status');
        state.sourceWarning.hidden = true;
        state.notice = element('p', 'wr-manuscript-notice');
        state.host = element('div', 'wr-manuscript-host');
        state.tools = element('div', 'wr-manuscript-tools');
        state.partButtons = {};
        for (const [part, label] of Object.entries(MANUSCRIPT_PARTS)) {
          const b = button(label, () => {
            state.part = part;
            void loadManuscriptPart(state, currentRun);
          });
          b.dataset.wrManuscriptPart = part;
          state.partButtons[part] = b;
          state.nav.append(b);
        }
        state.read = button('完整阅读', () => {
          if (!state.value?.available || manuscriptState !== state) return;
          artifactDialog?.close?.();
          artifactDialog = openManuscriptReader(
            state.value,
            currentRun.kind || currentRun.input?.kind,
            (value) => {
              if (
                ['first_half', 'full'].includes(value.part) &&
                value.artifactId &&
                currentRun.artifacts?.some(
                  (a) => (a.id || a.artifactId) === value.artifactId && a.sha256 === value.sha256
                )
              ) {
                selectedArtifact = value.artifactId + ':' + value.sha256;
                signature = '';
                paint();
              }
            }
          );
        });
        state.read.dataset.wrManuscriptRead = 'true';
        state.copyCurrent = button('复制当前段', () => void copyPart(state, state.part, true));
        state.copyBody = button('复制正文', () => void copyPart(state, 'body'));
        state.copyBody.dataset.wrCopyPart = 'body';
        state.copyFull = button('复制全文', () => void copyPart(state, 'full'));
        state.copyFull.dataset.wrCopyPart = 'full';
        state.copyCurrent.dataset.wrCopyPart = 'selected';
        state.wide = button('切换宽屏', () => {
          state.mode = state.mode === 'phone' ? 'desktop' : 'phone';
          state.renderedKey = '';
          renderManuscriptValue(state);
        });
        state.wide.dataset.wrManuscriptMode = 'true';
        state.export = button('导出 TXT', () => void exportCurrentManuscript(state));
        state.export.dataset.wrManuscriptExport = 'txt';
        state.retry = button('刷新正文', () => {
          void loadManuscriptPart(state, currentRun);
        });
        state.retry.dataset.wrManuscriptRefresh = 'true';
        state.counts = element('p', 'wr-hint wr-manuscript-counts');
        state.counts.style.whiteSpace = 'pre-line';
        state.counts.hidden = true;
        state.tools.append(
          state.read,
          state.copyCurrent,
          state.copyBody,
          state.copyFull,
          state.export,
          state.wide,
          state.retry
        );
        state.panel.append(
          state.title,
          state.sourceWarning,
          state.nav,
          state.meta,
          state.counts,
          state.tools,
          state.notice
        );
        state.craftBar = global.SJWritingCraft?.mountWorkbenchToolbar?.(state.panel, {
          kind: 'short',
          scopeKey: `short-${currentProject?.id || run.id || 'default'}`,
          getText: () => state.value?.content || state.value?.text || '',
          getTitle: () => currentProject?.name || state.value?.title || '中短篇文稿',
          selectionContainer: state.host
        });
        state.panel.append(state.host);
      }
      const gateKey =
        run.awaitingApproval?.type === 'first_half'
          ? run.awaitingApproval.artifactId + ':' + run.awaitingApproval.sha256
          : '';
      if (gateKey && state.gateKey !== gateKey) state.part = 'first_half';
      state.gateKey = gateKey;
      if (
        !gateKey &&
        run.status === 'ready_for_user' &&
        run.deliveryArtifactId &&
        state.deliveryId !== run.deliveryArtifactId
      )
        state.part = 'full';
      state.deliveryId = run.deliveryArtifactId;
      body.append(state.panel);
      const sourceKey = JSON.stringify([
        run.id,
        run.status,
        run.chapterCount,
        run.deliveryArtifactId,
        gateKey,
        artifacts.map((a) => [a.id || a.artifactId, a.sha256])
      ]);
      if (state.sourceKey !== sourceKey) {
        state.sourceKey = sourceKey;
        void loadManuscriptPart(state, run);
      } else updateManuscriptTools(state);
    }
    function updateManuscriptTools(state) {
      const value = state.value,
        changed = value?.documentChanged === true,
        available = value?.available === true;
      for (const [part, b] of Object.entries(state.partButtons)) {
        b.disabled = !!state.loaded && state.parts[part]?.available !== true;
        b.setAttribute('aria-pressed', String(state.part === part));
        b.textContent = changed ? manuscriptPartLabel(value, part) : MANUSCRIPT_PARTS[part];
      }
      state.read.disabled = state.wide.disabled = !available;
      state.copyBody.disabled = state.parts.body?.available !== true;
      state.copyFull.disabled = state.parts.full?.available !== true;
      state.export.disabled = !state.parts.full?.available && !state.parts.body?.available;
      state.copyBody.textContent = changed ? '复制任务正文' : '复制正文';
      state.copyFull.textContent = changed ? '复制任务全文' : '复制全文';
      state.export.textContent = !state.parts.full?.available
        ? '导出本轮已保存正文 TXT（未完成）'
        : changed
          ? '导出任务全文 TXT'
          : '导出 TXT';
      state.retry.textContent = changed ? '刷新任务稿' : '刷新正文';
      state.copyCurrent.hidden = !['first_half', 'second_half'].includes(state.part);
      state.copyCurrent.disabled = !available;
      state.copyCurrent.textContent = '复制' + manuscriptPartLabel(value, state.part);
      state.wide.textContent = state.mode === 'phone' ? '切换宽屏' : '手机排版';
      const adopt = [...body.querySelectorAll('[data-wr-action]')].find(
          (b) => b.dataset.wrAction === 'adopt'
        ),
        candidate = currentRun?.artifacts?.find(
          (a) => a.id === (currentRun.finalArtifactId || currentRun.deliveryArtifactId)
        );
      if (adopt && candidate) {
        const adopted = currentRun.adoptedSha === candidate.sha256,
          blocked =
            changed || adopted || selectedArtifact !== candidate.id + ':' + candidate.sha256;
        adopt.disabled = acting || blocked;
        adopt.dataset.wrBlocked = String(blocked);
        adopt.textContent = changed
          ? '作品正文已有手改，未覆盖'
          : adopted
            ? '本版已采用到正文'
            : '采用本版到正文';
      }
    }
    function renderManuscriptValue(state) {
      if (manuscriptState !== state || disposed) return;
      const value = state.value;
      updateManuscriptTools(state);
      state.sourceWarning.hidden = value?.documentChanged !== true;
      state.sourceWarning.textContent = manuscriptSourceNotice(value);
      state.title.textContent = value?.documentChanged
        ? manuscriptPartLabel(value, value.part) + ' · 任务保留稿'
        : value?.title || '正文阅读';
      state.meta.textContent = value?.available
        ? value.documentChanged
          ? '以下内容来自本轮任务，不含作品正文页中后来的手改。'
          : value.complete
            ? '完整候选内容，请亲自阅读后决定是否采用。'
            : value.modelReviewed
              ? '这部分已完成本轮模型检查；仍需你亲自阅读。'
              : '这是当前已保存正文，创作和检查仍可能继续。'
        : '正文生成后会显示在这里。';
      state.counts.textContent = manuscriptCountText(value);
      state.counts.hidden = !state.counts.textContent;
      if (!value?.available) {
        state.preview?.destroy?.();
        state.preview = null;
        state.renderedKey = '';
        state.host.replaceChildren(
          element(
            'p',
            'wr-hint',
            value?.message || '这部分正文尚未生成，已保存的其它内容可以切换查看。'
          )
        );
        return;
      }
      const renderKey = value.part + ':' + value.sha256 + ':' + state.mode;
      if (renderKey !== state.renderedKey) {
        state.preview?.destroy?.();
        state.preview = manuscriptPreview(
          state.host,
          value,
          currentRun.kind || currentRun.input?.kind,
          state.mode
        );
        state.renderedKey = renderKey;
      }
      state.craftBar?.refreshGate?.();
    }
    async function loadManuscriptPart(state, run) {
      if (!run || !current() || manuscriptState !== state) return;
      const request = ++state.epoch,
        part = state.part;
      state.notice.textContent = '正在读取已保存正文…';
      state.notice.classList.remove('wr-error');
      try {
        const value = manuscriptValue(
          await command('writing.manuscript', { projectId, id: run.id, part }, current),
          part
        );
        if (
          !current() ||
          manuscriptState !== state ||
          request !== state.epoch ||
          currentRun?.id !== run.id
        )
          return;
        state.value = value;
        state.parts = value.parts || { [part]: { available: value.available } };
        state.loaded = true;
        state.notice.textContent = '';
        renderManuscriptValue(state);
      } catch (e) {
        if (current() && manuscriptState === state && request === state.epoch) {
          state.notice.textContent =
            (e?.message || String(e)) + (state.value?.available ? ' 此前阅读版本仍保留。' : '');
          state.notice.classList.add('wr-error');
        }
      }
    }
    async function copyPart(state, part, displayed = false) {
      if (disposed || manuscriptState !== state || state.copying) return;
      state.copying = true;
      const owner = currentRun.id;
      try {
        const value = displayed
          ? state.value
          : manuscriptValue(
              await command('writing.manuscript', {
                projectId: currentProject.id,
                id: owner,
                part
              }),
              part
            );
        if (disposed || manuscriptState !== state || currentRun?.id !== owner) return;
        if (!value?.available) throw Error('这部分正文尚未生成。');
        if (state.value && value.documentChanged !== state.value.documentChanged) {
          for (const key of ['documentChanged', 'source', 'sourceLabel', 'notice'])
            state.value[key] = value[key];
          renderManuscriptValue(state);
        }
        await copyManuscriptText(value.content);
        if (!disposed)
          message(
            feedback,
            '已复制' +
              manuscriptPartLabel(value, part) +
              (value.documentChanged
                ? '（任务保留稿）；作品正文手改保持，没有采用或覆盖。'
                : '，没有改变确认或采用状态。')
          );
      } catch (e) {
        fail(e);
      } finally {
        state.copying = false;
      }
    }
    async function exportCurrentManuscript(state) {
      if (disposed || manuscriptState !== state || state.exporting) return;
      state.exporting = true;
      state.export.disabled = true;
      const owner = currentRun.id;
      try {
        const part = state.parts.full?.available ? 'full' : 'body';
        const value = manuscriptValue(
          await command('writing.manuscript', {
            projectId: currentProject.id,
            id: owner,
            part
          }),
          part
        );
        if (disposed || manuscriptState !== state || currentRun?.id !== owner) return;
        if (!value.available || !value.content) throw Error('本轮尚未保存正文。');
        if (typeof global.studio?.saveTextFile === 'function') {
          const saved = await global.studio.saveTextFile({
            text: value.content,
            suggestedName:
              (currentProject.name || '作品') +
              (part === 'body' ? '-已保存正文-未完成' : '-全文') +
              '.txt',
            extension: 'txt'
          });
          if (saved?.ok === false && !saved.cancelled)
            throw Error(
              saved.error?.message || saved.error || '正文未能保存，请重新选择可写入的位置。'
            );
          if (!disposed)
            message(
              feedback,
              saved.cancelled
                ? '已取消另存，正文保持不变。'
                : (part === 'body' ? '本轮已保存正文（尚未完成创作与检查）' : '全文') +
                    '已保存到：' +
                    (saved.path || saved.filePath || '所选位置')
            );
          return;
        }
        if (!value.artifactId || (!value.adoptable && !value.documentChanged))
          throw Error('当前环境不支持另存文件，可复制已保存正文；桌面版支持直接另存。');
        const result = await command('writing.export', {
            projectId: currentProject.id,
            id: owner,
            artifactId: value.artifactId,
            sha256: value.sha256,
            format: 'txt'
          }),
          saved = result.result || result;
        if (
          saved.artifactId !== value.artifactId ||
          saved.sha256 !== value.sha256 ||
          typeof saved.filePath !== 'string'
        )
          throw Error('导出回执与当前全文版本不一致，请刷新后重试。');
        if (!disposed)
          message(
            feedback,
            (value.documentChanged ? '任务保留稿全文' : '全文') + '已导出为 TXT：' + saved.filePath
          );
      } catch (e) {
        fail(e);
      } finally {
        state.exporting = false;
        if (!disposed && manuscriptState === state) updateManuscriptTools(state);
      }
    }
    function creationProgress(run, artifacts) {
      if ((run.kind || run.input?.kind) === 'article') return;
      if (global.SJLongformUI?.isLongform(run)) {
        body.append(global.SJLongformUI.progress(run, { element }));
        return;
      }
      if ((run.kind || run.input?.kind) === 'long') {
        const panel = element('section', 'wr-creation-progress wr-legacy-longform');
        panel.append(
          element('h3', '', '历史长篇任务'),
          element(
            'p',
            'wr-hint',
            '这份任务在新版独立长篇流程上线前建立，保留当时冻结的设置、正文与审读记录。新建长篇请从“小说创作 → 长篇”建立独立项目，按阶段确认并逐章采用。'
          ),
          element(
            'p',
            'wr-progress-state',
            run.currentStepTitle ||
              STEP_TITLES[run.currentStep] ||
              run.message ||
              '查看已保存的任务材料。'
          )
        );
        body.append(panel);
        return;
      }
      const shortWorkbench = isCurrentShortWorkbench(run),
        reviewPhase = shortWorkbench
          ? { step: run.currentStep, label: '' }
          : currentReviewPhase(run),
        phaseStep = reviewPhase.step,
        currentIndex = CREATION_PHASES.findIndex((p) => p.steps.includes(phaseStep)),
        firstHalf = !shortWorkbench && run.awaitingApproval?.type === 'first_half',
        mode = run.input?.executionMode || run.executionMode;
      const panel = element('section', 'wr-creation-progress'),
        intro = element('div', 'wr-progress-title');
      intro.append(
        element('h3', '', '本篇创作过程'),
        element(
          'span',
          'wr-mode-badge',
          mode === 'auto' ? '全自动创作' : mode === 'staged' ? '辅助创作' : '按原任务设置'
        )
      );
      panel.append(intro);
      if (reviewPhase.scope) panel.dataset.wrReviewScope = reviewPhase.scope;
      if (run.input?.reference?.title)
        panel.append(element('p', 'wr-hint', '对标：《' + run.input.reference.title + '》'));
      if (run.input?.research?.mode === 'auto')
        panel.append(
          element(
            'p',
            'wr-hint',
            run.researchState?.status === 'complete'
              ? `本篇已保存 ${run.researchState.sourceCount || 0} 个来源的读取记录和取材判断，可展开查看实际范围。`
              : run.researchProgress?.message || '本篇已选择由助手主动寻找公开素材。'
          )
        );
      const bodyBudget = run.input?.bodyBudget;
      const lengthText = shortWorkbench
        ? bodyBudget
          ? `正文目标 ${bodyBudget.target.toLocaleString()}—${bodyBudget.maximum.toLocaleString()} 字，按 ${bodyBudget.sectionCount} 节规划。当前已保存正文 ${(run.savedBodyCharacters ?? 0).toLocaleString()} 字，书名、节名、导语和空白不计。`
          : '按八节创作，正文目标至少 8,000 字。'
        : runLengthText(run.input);
      if (lengthText) panel.append(element('p', 'wr-hint wr-run-length-contract', lengthText));
      const ribbon = element('ol', 'wr-phase-ribbon');
      ribbon.setAttribute('aria-label', '五阶段创作进度');
      for (const [index, phase] of CREATION_PHASES.entries()) {
        const phaseTitle = run.input?.shortWorkbench
          ? index === 0 && run.input.marketTopic
            ? '选题与市场取材'
            : SHORT_WORKBENCH_PHASE_TITLES[index]
          : phase.title;
        const members = (run.steps || []).filter(
            (s) =>
              phase.steps.includes(s.id) &&
              s.status !== 'historical' &&
              s.effectiveStatus !== 'historical'
          ),
          hasMaterial = artifacts.some((a) => phase.steps.includes(a.stepId || a.kind)),
          active = index === currentIndex && ACTIVE.has(run.status),
          blocked =
            index === currentIndex &&
            ['failed', 'needs_review', 'interrupted'].includes(run.status),
          paused = phase.id === 'draft' && firstHalf,
          done =
            !active &&
            !blocked &&
            !paused &&
            ((members.some((s) => ['complete', 'completed'].includes(s.status)) &&
              (index < currentIndex || (index === 4 && run.status === 'ready_for_user'))) ||
              (index < currentIndex && hasMaterial));
        const item = element(
          'li',
          'wr-phase wr-phase-' +
            (active
              ? 'running'
              : blocked
                ? 'blocked'
                : paused
                  ? 'paused'
                  : done
                    ? 'complete'
                    : 'pending')
        );
        item.dataset.wrPhase = phase.id;
        item.setAttribute(
          'aria-label',
          phaseTitle +
            '：' +
            (active
              ? '正在执行'
              : blocked
                ? '需要处理'
                : paused
                  ? '前半检查完成，等你确认'
                  : done
                    ? '已完成'
                    : '等待前序')
        );
        if (active) item.setAttribute('aria-current', 'step');
        item.append(
          element(
            'span',
            'wr-phase-mark',
            done ? '✓' : active ? '…' : blocked ? '!' : String(index + 1)
          ),
          element('strong', '', phaseTitle)
        );
        ribbon.append(item);
      }
      const stepLabel = (writingStepTitle(run) || '处理当前步骤') + reviewPhase.label,
        shortProgress =
          shortWorkbench && run.currentStep === 'draft' && Number.isSafeInteger(run.chapterCount)
            ? ` 已保存 ${run.chapterCount} / ${run.input?.chapterCount || 8} 节。`
            : '',
        retainedPackaging =
          reviewPhase.scope === 'body' &&
          artifacts.some((a) => (a.stepId || a.kind) === 'packaging')
            ? ' 已保存的标题与导语继续保留，待本轮正文复核完成后再继续包装步骤。'
            : '';
      panel.append(
        ribbon,
        element(
          'p',
          'wr-progress-state',
          firstHalf
            ? '前半正文已完成本轮检查。阅读后确认，内置助手再写后半。'
            : ACTIVE.has(run.status)
              ? '正在' +
                stepLabel +
                '，已完成的内容会陆续显示在下方。' +
                shortProgress +
                retainedPackaging
              : run.status === 'ready_for_user'
                ? shortWorkbench
                  ? '本轮已交稿。可以阅读正文、导语和标题，再决定是否采用本版。'
                  : '本轮创作与检查已结束，可以阅读正文及包装，提出修改或采用本版。'
                : ['failed', 'needs_review', 'interrupted'].includes(run.status)
                  ? '当前停在：' +
                    stepLabel +
                    '。' +
                    (run.error || runFailureGuide(run)
                      ? '已有材料保留，处理方式见下方提示。'
                      : run.message || '已保存当前进度。') +
                    retainedPackaging
                  : run.message || '已保存当前进度。'
        )
      );
      body.append(panel);
    }
    function inlineCreationMaterials(run, artifacts, target = body) {
      if ((run.kind || run.input?.kind) === 'article') return;
      const ids = global.SJLongformUI?.isLongform(run)
          ? ['research_evidence', ...global.SJLongformUI.materialSteps]
          : [
              'research_evidence',
              'reference',
              'reader',
              'author',
              'proposal',
              'volume',
              'outline',
              'packaging'
            ],
        latest = ids
          .map((id) => [...artifacts].reverse().find((a) => (a.stepId || a.kind) === id))
          .filter((a) => a && (a.id || a.artifactId));
      if (!latest.length) return;
      const stream = element('section', 'wr-creation-stream');
      stream.setAttribute('aria-label', '已生成的完整创作材料');
      for (const artifact of latest) {
        const id = artifact.id || artifact.artifactId,
          key = JSON.stringify([currentProject.id, run.id, id, artifact.sha256 || '']),
          step = artifact.stepId || artifact.kind,
          visible =
            (step === 'packaging' && run.status === 'ready_for_user') ||
            (step === 'proposal' && ['waiting_approval', 'awaiting_approval'].includes(run.status)),
          card = element(visible ? 'section' : 'details', 'wr-process-card wr-process-' + step),
          heading = element(visible ? 'header' : 'summary', 'wr-process-card-head');
        heading.append(
          element('h3', '', artifact.title || STEP_TITLES[step] || '创作材料'),
          button('独立阅读', () => void readArtifact(run, artifact))
        );
        card.append(heading);
        const content = element('div', 'wr-process-card-content');
        card.append(content);
        stream.append(card);
        const render = (value) => {
          if (
            disposed ||
            currentRun?.id !== run.id ||
            !currentRun.artifacts?.some(
              (a) => (a.id || a.artifactId) === id && a.sha256 === artifact.sha256
            )
          )
            return;
          content.replaceChildren();
          if (value.error) {
            content.append(element('p', 'wr-error', value.error));
            const retry = button('重新读取本步内容', () => {
              inlineMaterials.delete(key);
              signature = '';
              paint();
            });
            content.append(retry);
          } else if (typeof value.content === 'string' && value.content) {
            content.append(materialView(value.content, artifact.stepId));
          } else content.append(element('p', 'wr-hint', '此步骤尚无可展示内容。'));
        };
        const cached = inlineMaterials.get(key);
        if (cached?.value) render(cached.value);
        else {
          content.append(element('p', 'wr-hint', '正在读取本步完整内容…'));
          const pending = cached || {};
          if (!pending.promise) {
            pending.promise = command('writing.artifact', {
              projectId: currentProject.id,
              id: run.id,
              artifactId: id
            })
              .then((result) => {
                const saved = result.artifact || result;
                if (artifact.sha256 && saved.sha256 !== artifact.sha256)
                  throw Error('本步材料版本已变化，请刷新进度后重新阅读。');
                return { content: saved.content ?? saved.text ?? '' };
              })
              .catch((error) => ({ error: error?.message || String(error) }))
              .then((value) => {
                pending.value = value;
                return value;
              });
            inlineMaterials.set(key, pending);
          }
          void pending.promise.then(render);
        }
      }
      target.append(stream);
    }
    function transportLabel(run) {
      const p = run.transportProgress;
      if (!ACTIVE.has(run.status) || !p || p.step !== run.currentStep || p.complete) return '';
      const elapsed = Math.max(
          Number(p.elapsedMs) || 0,
          Date.now() - (Date.parse(p.startedAt) || Date.now())
        ),
        seconds = Math.floor(elapsed / 1000),
        time = Math.floor(seconds / 60) + '分' + (seconds % 60) + '秒',
        phase =
          p.outputCharacters > 0
            ? '模型正在输出，已接收 ' + p.outputCharacters + ' 字'
            : p.reasoningCharacters > 0 || p.bytesReceived > 0
              ? '模型正在处理，连接有响应'
              : '正在等待服务响应';
      return (
        phase + ' · 已等待 ' + time + (p.attempts?.length > 1 ? ' · 服务暂忙后进行了有限重试' : '')
      );
    }
    function updateTransportIndicator(run) {
      const label = transportLabel(run);
      let indicator = body.querySelector('.wr-transport-progress');
      if (!label) {
        indicator?.remove();
        return;
      }
      if (!indicator) {
        indicator = element('p', 'wr-hint wr-transport-progress');
        indicator.setAttribute('role', 'status');
        body.append(indicator);
      }
      if (indicator.textContent !== label) indicator.textContent = label;
    }
    function appendFailureDetails(card, run, error = {}) {
      const messages = [
          ...new Set(
            [run.message, error.message].filter(
              (value) => typeof value === 'string' && value.length
            )
          )
        ],
        diagnostics = [
          ['详细诊断', error.details],
          ['诊断记录', error.diagnostic]
        ].filter(([, value]) => value !== undefined && value !== null);
      if (!error.code && !messages.length && !diagnostics.length) return;
      const details = element('details', 'wr-error-details');
      details.open = false;
      details.append(element('summary', '', '完整错误信息（用于排查）'));
      if (error.code) details.append(element('p', 'wr-hint', '错误代码：' + String(error.code)));
      for (const text of messages) {
        const original = element('pre', 'wr-error-original', text);
        original.style.whiteSpace = 'pre-wrap';
        original.style.overflowWrap = 'anywhere';
        details.append(original);
      }
      for (const [label, value] of diagnostics) {
        let text;
        try {
          text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        } catch {
          text = String(value);
        }
        const original = element('pre', 'wr-error-diagnostic', text);
        original.style.whiteSpace = 'pre-wrap';
        original.style.overflowWrap = 'anywhere';
        details.append(element('p', 'wr-hint', label), original);
      }
      card.append(details);
    }
    function executionError(run, editors) {
      if (!run.error) {
        if (
          (blockedReaderRequest(run) ||
            blockedAuthorPreparation(run) ||
            blockedPlanPreparation(run)) &&
          !['queued', 'running'].includes(run.status)
        ) {
          const guide = contextFailureGuide({}, run),
            notice = element('section', 'wr-execution-error');
          notice.dataset.wrErrorKind = guide.kind;
          notice.setAttribute('role', 'status');
          notice.append(
            element('h3', '', guide.title),
            element('p', '', guide.message),
            element('p', 'wr-hint', guide.hint)
          );
          appendFailureDetails(notice, run);
          body.append(notice);
        }
        return;
      }
      const error = typeof run.error === 'object' ? run.error : { message: String(run.error) },
        card = element('section', 'wr-execution-error'),
        guide = contextFailureGuide({ ...error, step: error.step || run.currentStep }, run),
        provider = error.category === 'provider',
        editor =
          editors.find((e) => e.providerId === error.providerId) ||
          editors.find((e) => e.role === error.seat || e.seat === error.seat);
      card.dataset.wrErrorKind = guide?.kind || (provider ? 'provider' : 'writing');
      card.setAttribute('role', 'status');
      card.append(
        element('h3', '', guide?.title || (provider ? '模型请求未完成' : '当前写作步骤需要处理'))
      );
      if (guide || provider) {
        const identity = [
          error.providerName || editor?.providerName || editor?.name || error.providerId,
          error.model || editor?.model
        ]
          .filter(Boolean)
          .join(' · ');
        if (identity) card.append(element('p', 'wr-error-identity', identity));
        card.append(
          element(
            'p',
            'wr-hint',
            '发生在：' +
              (writingStepTitle(run, error.step || run.currentStep, '') ||
                error.step ||
                run.currentStep ||
                '当前步骤')
          )
        );
      }
      if (guide)
        card.append(
          element('p', '', guide.message),
          element('p', 'wr-hint', guide.hint),
          element(
            'p',
            'wr-hint',
            isCurrentShortWorkbench(run)
              ? '本步执行暂停。已完成的材料和正文都已保存。'
              : '这是本步执行的停点；已有评分和具体问题记录仍按原版本展示，不能把本次未完成核验当作新的质量结论。'
          )
        );
      else if (provider)
        card.append(
          element('p', '', error.message || '模型请求未能完成。'),
          element(
            'p',
            'wr-hint',
            isCurrentShortWorkbench(run)
              ? '已保存先前结果。核对这个 API 的网络、额度或配置后，可从已保存的进度恢复。'
              : '已保存先前结果。核对这个 API 的网络、额度或配置后，点击“继续处理未完成步骤”；也可以在下方更换本轮编辑模型后恢复。'
          )
        );
      else
        card.append(
          element('p', '', error.message || '当前步骤未能完成。'),
          element(
            'p',
            'wr-hint',
            isCurrentShortWorkbench(run)
              ? '先前材料和正文已保存。'
              : '先前版本和问题记录已保存。可以在下方说明想怎样调整，内置助手会按意见处理，再继续核对。'
          )
        );
      const retry =
        error.code === 'WRITING_RESEARCH_UNCERTAIN' ? error.researchPending?.retryResearch : null;
      if (
        retry &&
        ['research_plan', 'research_select', 'research_assess'].includes(retry.stage) &&
        /^[a-f0-9]{64}$/.test(retry.packetSha256 || '') &&
        retry.confirmUncertain === true
      ) {
        card.append(
          element(
            'p',
            'wr-hint',
            '这次取材模型请求没有完整回复回执，可能已产生费用。普通继续不会重复发送；你可以明确重试这一次调用。'
          )
        );
        const repeat = button('明确重试这次未确认调用', () => {
          if (disposed || currentRun?.id !== run.id || currentRun.updatedAt !== run.updatedAt)
            return fail(new Error('任务状态已变化，请刷新后核对当前调用。'));
          const key = JSON.stringify({
            id: run.id,
            updatedAt: run.updatedAt,
            researchRetry: retry
          });
          if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
          void action('writing.resume', {
            requestId: resumeRequests.get(key),
            retryResearch: copy(retry)
          });
        });
        repeat.dataset.wrAction = 'retry-research';
        repeat.disabled = acting;
        card.append(repeat);
      }
      appendFailureDetails(card, run, error);
      if (
        typeof ctx.onOpenModelSettings === 'function' &&
        (provider || guide || /MODEL|PROVIDER|CONTEXT|CONFIG|BUDGET/.test(error.code || ''))
      ) {
        const configure = button('检查模型配置（保留本轮和未提交意见）', () => {
          if (disposed || currentRun?.id !== run.id) return;
          Promise.resolve(
            ctx.onOpenModelSettings({
              projectId: run.projectId,
              id: run.id,
              initialFeedback: instructionDrafts.get(run.id) || ''
            })
          ).catch(fail);
        });
        configure.dataset.wrAction = 'configure-models';
        configure.disabled = acting;
        card.append(configure);
      }
      if (error.partialArtifactId) {
        const partial = (run.artifacts || []).find(
          (a) => (a.id || a.artifactId) === error.partialArtifactId
        );
        if (partial) card.append(button('查看未完成片段', () => void readArtifact(run, partial)));
      }
      body.append(card);
    }
    function currentIssueSummary(run) {
      const summary = run.issueSummary;
      if (
        !summary ||
        summary.current === false ||
        !['failed', 'needs_review', 'interrupted', 'cancelled'].includes(run.status) ||
        !Array.isArray(summary.items) ||
        !summary.items.length
      )
        return;
      const scored = run.quality?.reviewMode === 'scored',
        rating = scoredDisplay(run, run.editors || run.input?.editors || []),
        retained = rating?.allPassed,
        panel = element('section', 'wr-current-issues' + (retained ? ' wr-retained-feedback' : ''));
      panel.setAttribute('role', 'status');
      panel.append(element('h3', '', retained ? '当前核验后的保留建议' : '这次需要处理的具体问题'));
      if (scored)
        panel.append(
          element(
            'p',
            'wr-hint',
            retained
              ? '模型报告记录的实质问题已经过当前版本处理；可选建议保留参考，不代表作者已经认可。'
              : '分数达线不能替代实质问题处理。主编核对真实原句，实际修复或有据裁决；可选建议无需为清零而改。'
          )
        );
      for (const issue of summary.items.slice(0, 6)) {
        const row = element('article', 'wr-current-issue');
        if (issue.location) row.append(element('strong', '', String(issue.location)));
        if (issue.quote) row.append(element('blockquote', 'wr-current-quote', String(issue.quote)));
        row.append(
          element(
            'p',
            '',
            String(
              issue.reason || issue.message || issue.title || '请打开当前编辑记录查看具体意见。'
            )
          )
        );
        if (issue.suggestion) row.append(element('p', 'wr-hint', '处理建议：' + issue.suggestion));
        panel.append(row);
      }
      if (summary.items.length > 6)
        panel.append(element('p', 'wr-hint', '其余问题保留在下方创作详情中的编辑记录里。'));
      const reportId = summary.artifactId || summary.sourceArtifactId,
        report = (run.artifacts || []).find((a) => (a.id || a.artifactId) === reportId);
      if (report) panel.append(button('阅读这次编辑意见', () => void readArtifact(run, report)));
      body.append(panel);
    }
    function renderShortWorkbenchReview(run) {
      const candidates = Array.isArray(run.packaging?.titleCandidates)
        ? run.packaging.titleCandidates.filter((item) => item && item.title)
        : [];
      if (candidates.length && run.status === 'ready_for_user' && !run.adoptedSha) {
        const titleBox = element('section', 'wr-title-candidates-panel');
        titleBox.append(
          element('h3', '', '候选书名（' + candidates.length + '）'),
          element(
            'p',
            'wr-hint',
            `当前使用：《${run.packaging?.title || candidates[0].title}》。支持一键切换并同步更新候选稿抬头。`
          )
        );
        const grid = element('div', 'wr-title-candidates-grid');
        for (const cand of candidates) {
          const current = cand.title === run.packaging?.title;
          const card = element(
            'div',
            'wr-title-cand-card' + (current ? ' is-active' : '')
          );
          const head = element('div', 'wr-title-cand-head');
          head.append(
            element('span', 'wr-title-cand-dim', cand.dimension || '推荐维度'),
            current
              ? element('span', 'wr-title-cand-used', '当前采用')
              : button('选用此书名', async () => {
                  try {
                    const updated = await command('writing.short.selectTitle', {
                      id: run.id,
                      projectId: run.projectId,
                      artifactId: run.deliveryArtifactId,
                      sha256: run.quality?.artifactSha256,
                      title: cand.title
                    });
                    if (updated) await loadRun(updated.id || run.id);
                  } catch (error) {
                    showError(feedback, error);
                  }
                })
          );
          card.append(head, element('strong', '', cand.title));
          if (cand.angle) card.append(element('small', 'wr-hint', cand.angle));
          grid.append(card);
        }
        titleBox.append(grid);
        body.append(titleBox);
      }
      const review = run.quality?.shortReview;
      if (!review) return;
      const heading = {
        passed: '终审未发现明确问题',
        issues: '终审意见',
        unavailable: '本轮未能完成终审'
      }[review.status];
      if (!heading) return;
      const panel = element('section', 'wr-current-issues wr-short-review');
      panel.append(element('h3', '', heading));
      if (review.deputyCount) {
        const completed = review.deputyCount - (review.deputyNotes?.length || 0);
        if (review.chiefPassed || review.status !== 'unavailable')
          panel.append(element('p', 'wr-hint', '独立副编已完成 ' + completed + ' / ' + review.deputyCount + ' 份审读。' +
            (review.reusedChief ? '本次沿用同一版正文及上下文的主审结论。' : '')));
      }
      for (const note of review.deputyNotes || []) panel.append(element('p', 'wr-hint', note));
      if (review.repairStatus === 'applied')
        panel.append(element('p', 'wr-hint', '已局部修正前后矛盾，并用修订后的完整正文重新终审。'));
      else if (review.repairStatus === 'retained_original')
        panel.append(
          element('p', 'wr-hint', '本轮返修未达到复核要求。候选保留原稿和对应的终审意见。')
        );
      const issues = Array.isArray(review.issues)
        ? review.issues.filter((issue) => typeof issue === 'string' && issue.trim())
        : [];
      if (issues.length) {
        const list = element('ul');
        for (const issue of issues) list.append(element('li', '', issue));
        panel.append(list);
      }
      body.append(panel);
    }
    function renderScorePanel(run, editors) {
      if (run.quality?.reviewMode === 'scored' && run.quality.scoreBasis === 'per_chapter') {
        const q = run.quality,
          sources = Array.isArray(q.chapters) ? q.chapters : [],
          chapters = (Array.isArray(q.chapterScores) ? q.chapterScores : [])
            .map((chapter) => {
              const matches = sources.filter((c) => c.number === chapter.number),
                source = matches.length === 1 ? matches[0] : null,
                quality = { ...(source?.review || chapter), reviewMode: 'scored' };
              if (
                !source ||
                source.sha256 !== quality.reviewedSha256 ||
                chapter.reviewedSha256 !== quality.reviewedSha256
              )
                quality.reviewedSha256 = null;
              return {
                chapter,
                rating: scoredDisplay(
                  {
                    ...run,
                    status: 'ready_for_user',
                    currentStep: 'delivery',
                    scoreCheckpoint: null,
                    quality
                  },
                  editors
                )
              };
            })
            .sort((a, b) => a.chapter.number - b.chapter.number),
          unique = chapters.length === new Set(chapters.map((c) => c.chapter.number)).size,
          allPassed =
            q.schema === SCORE_POLICY &&
            q.modelReviewPassed === true &&
            substantiveFeedbackComplete(q) &&
            sources.length === chapters.length &&
            unique &&
            chapters.length > 0 &&
            chapters.every((c) => c.rating?.allPassed) &&
            q.scoreGatePassed === true &&
            q.allScoresPassed === true,
          panel = element(
            'section',
            'wr-score-panel wr-chapter-score-panel' + (allPassed ? ' wr-score-passed' : '')
          );
        panel.dataset.wrScoreState = allPassed
          ? 'passed'
          : q.schema !== SCORE_POLICY
            ? 'historical'
            : 'pending';
        panel.setAttribute('role', 'status');
        panel.append(
          element('h3', '', '逐章正文评分'),
          element(
            'p',
            'wr-score-rule',
            '以下是 ' +
              chapters.length +
              ' 章各自的真实评分；没有整组统一分数，事实索引的评分不作为正文分数。' +
              scoreRuleText(editors.length)
          )
        );
        if (q.schema !== SCORE_POLICY)
          panel.append(element('p', 'wr-hint', historicalScoreNote(q)));
        const renderChapter = ({ chapter, rating }) => {
          const row = element('section', 'wr-chapter-score-row');
          row.dataset.wrChapterScore = String(chapter.number);
          row.append(
            element(
              'strong',
              '',
              '第 ' +
                chapter.number +
                ' 章' +
                (rating?.round ? ' · 第 ' + rating.round + ' 轮' : '')
            ),
            element(
              'small',
              'wr-hint',
              rating?.historical ? historicalScoreNote(rating.q) : scoreRuleText(rating?.count)
            )
          );
          const seats = element('div', 'wr-chapter-score-seats');
          for (const seat of rating?.rows || []) {
            const score = element(
              'span',
              'wr-chapter-score-number' + (seat.passed ? ' wr-chapter-score-passed' : '')
            );
            score.append(
              element('strong', '', seat.seat === 1 ? '主编' : '副编 ' + (seat.seat - 1)),
              element('span', '', seat.score === null ? '待评分' : String(seat.score) + ' / 100'),
              element(
                'small',
                '',
                rating?.historical
                  ? '历史原分数'
                  : seat.score === null
                    ? '本章缺有效评分'
                    : seat.passed
                      ? '分数达线'
                      : '未达线'
              )
            );
            seats.append(score);
          }
          row.append(seats);
          return row;
        };
        if (chapters.length > 3) {
          const earlier = element('details', 'wr-earlier-chapter-scores');
          earlier.append(element('summary', '', '查看前 ' + (chapters.length - 3) + ' 章评分'));
          for (const c of chapters.slice(0, -3)) earlier.append(renderChapter(c));
          panel.append(earlier);
        }
        for (const c of chapters.slice(-3)) panel.append(renderChapter(c));
        panel.append(
          element(
            'p',
            'wr-score-summary',
            allPassed
              ? '各章当前评分及实质问题处理均已完成；可选意见保留。这不代表整部稿件得到统一评分，也不代表作者批准。'
              : '部分章节尚无有效达标评分或实质问题未处理；只展示已保存的真实章分，不从索引分或旧票数补分。'
          )
        );
        body.append(panel);
        return;
      }
      const value = scoredDisplay(run, editors);
      if (!value) return;
      const {
          q,
          rows,
          count,
          round,
          current,
          historical,
          passedEditors,
          requiredPasses,
          scoreGatePassed,
          allPassed
        } = value,
        scope =
          q.scope === 'plan'
            ? STEP_TITLES[q.planType] || '方案'
            : q.reviewScope === 'first_half'
              ? '前半正文'
              : q.reviewScope === 'second_half'
                ? '后半正文'
                : (run.kind || run.input?.kind) === 'long'
                  ? '本轮送审章节'
                  : '本轮正文',
        panel = element('section', 'wr-score-panel' + (allPassed ? ' wr-score-passed' : ''));
      panel.setAttribute('role', 'status');
      panel.dataset.wrScoreState = allPassed
        ? 'passed'
        : historical
          ? 'historical'
          : current
            ? 'pending'
            : 'awaiting_current';
      panel.append(
        element('h3', '', scope + '评分' + (round ? ' · 第 ' + round + ' 轮' : '')),
        element(
          'p',
          'wr-score-rule',
          historical ? historicalScoreNote(q) : '满分100；' + scoreRuleText(count) + '等值即达线。'
        )
      );
      const list = element('div', 'wr-score-seats');
      for (const row of rows) {
        const card = element('div', 'wr-score-seat' + (row.passed ? ' wr-score-seat-passed' : ''));
        card.dataset.wrScoreSeat = String(row.seat);
        const name =
            row.editor.displayName ||
            row.editor.name ||
            row.editor.model ||
            '第 ' + row.seat + ' 席',
          role = row.editor.role === 'chief' || row.seat === 1 ? '主编' : '副编 ' + (row.seat - 1);
        card.append(
          element('strong', '', role + ' · ' + name),
          element(
            'span',
            'wr-score-number',
            row.score === null ? (allPassed ? '未计分' : '待评分') : String(row.score) + ' / 100'
          ),
          element(
            'small',
            'wr-score-seat-state',
            historical
              ? '历史原分数'
              : row.score === null
                ? '本版没有有效评分'
                : row.passed
                  ? '分数达线'
                  : '未达线'
          )
        );
        list.append(card);
      }
      panel.append(list);
      if (allPassed)
        panel.append(
          element(
            'p',
            'wr-score-summary',
            '本轮' +
              passedEditors +
              '位分数达线，已满足至少' +
              requiredPasses +
              '位的要求，模型报告记录的实质问题已处理。可选意见原样保留，不代表作者认可或所有建议清零。'
          )
        );
      else if (historical)
        panel.append(
          element(
            'p',
            'wr-score-summary',
            '旧报告和原分数保留；当前政策须重新取得有效评分与实质问题处理记录，未自动升级为新标准通过。'
          )
        );
      else if (!current)
        panel.append(
          element(
            'p',
            'wr-score-summary',
            '正在处理当前材料；本版等待全席重新评分，旧分数保留在创作详情中。'
          )
        );
      else if (scoreGatePassed)
        panel.append(
          element(
            'p',
            'wr-score-summary',
            '数值门已达标，实质问题处理或当前模型核验尚未完成。分数不能代替问题处理。'
          )
        );
      else
        panel.append(
          element(
            'p',
            'wr-score-summary',
            '当前' +
              passedEditors +
              '位分数达线，至少需要' +
              requiredPasses +
              '位' +
              (round ? ' · 返修第 ' + round + ' 轮' : '') +
              '。主编实际修改后，全部 ' +
              count +
              ' 位配置编辑重新读稿评分；无效或技术失败的报告不计分。'
          )
        );
      if ((run.kind || run.input?.kind) === 'long')
        panel.append(
          element(
            'p',
            'wr-hint',
            '这里只展示本轮实际送审范围的评分，不代表整部或累计稿；各章记录保留在创作详情。'
          )
        );
      body.append(panel);
    }
    async function action(name, extra = {}) {
      if (disposed || acting || !currentRun) return;
      const targetRunId = currentRun.id;
      acting = true;
      paint();
      message(feedback, '正在处理，请稍候…');
      try {
        if (
          currentRun?.localStateSaved === false &&
          !(name === 'writing.resume' && extra.retryLocalSave === true) &&
          name !== 'writing.cancel'
        )
          throw Error('请先重试保存任务记录；保存成功前不会继续模型调用。');
        const result = await command(
          global.SJLongformUI?.isLongform(currentRun)
            ? name.replace(/^writing\./, 'longform.')
            : name,
          args(extra)
        );
        if (disposed) return;
        if (name === 'writing.resume' && extra.editors) replacementDrafts.delete(targetRunId);
        if (name === 'writing.resume' && extra.lengthAdjustment)
          lengthAdjustmentDrafts.delete(targetRunId);
        if (
          name === 'writing.resume' &&
          extra.stage &&
          stageDrafts.get(currentRun.id) === extra.stage
        )
          stageDrafts.delete(currentRun.id);
        const updated = runOf(result);
        if (updated?.id && updated.projectId === currentProject.id) currentRun = updated;
        signature = '';
        if (result.project) {
          currentProject = result.project;
          await ctx.onProjectChanged?.(result.project);
        } else await notifyProject();
        await load(false);
        message(
          feedback,
          extra.retryLocalSave === true ? '任务记录已保存，未重新请求模型。' : '已保存执行结果。'
        );
      } catch (e) {
        fail(e);
      } finally {
        acting = false;
        if (!disposed) paint();
      }
    }
    function paint() {
      if (disposed) return;
      body.hidden = !currentRun;
      empty.hidden = !!currentRun;
      history.hidden = !runs.length;
      if (!currentRun) {
        const kind = currentProject.creation?.kind || currentProject.type;
        empty.replaceChildren(
          element('h3', '', '把要求交给内置助手'),
          element(
            'p',
            'wr-hint',
            kind === 'short'
              ? '提供至少 500 字的参考文，助手会自动完成短篇创作。'
              : '选择一个写作方向，填写参考文或想法。先确认真实方案，再让助手继续执行。'
          )
        );
        if (kind !== 'article' && KINDS[kind] && ctx.onStart)
          empty.append(button('开始' + KINDS[kind], () => ctx.onStart(kind), true));
        return;
      }
      // Streaming counters and private usage records do not change this workbench's controls or materials.
      const run = currentRun,
        shortWorkbench = isCurrentShortWorkbench(run),
        {
          transportProgress: streamProgress,
          skillUsage: usageRecords,
          updatedAt: polledAt,
          ...renderState
        } = run,
        retryAt = Date.parse(run.error?.providerRejectionRecovery?.retryNotBeforeAt),
        nextSignature = JSON.stringify({
          ...renderState,
          providerRejectionReady: !Number.isFinite(retryAt) || Date.now() >= retryAt
        });
      if (signature === nextSignature && body.childElementCount) {
        updateTransportIndicator(run);
        body.querySelectorAll('[data-wr-action]').forEach((b) => {
          b.disabled = acting || b.dataset.wrBlocked === 'true';
        });
        body
          .querySelectorAll(
            '[name="resumeStage"],[name="refreshProviderConfig"],[name="refreshCraftSkills"],.wr-replacement-provider,.wr-replacement-toggle,.wr-length-adjustment-control'
          )
          .forEach((input) => {
            input.disabled = acting || input.dataset.wrBlocked === 'true';
          });
        return;
      }
      signature = nextSignature;
      if (run.canAdjustLength !== true) lengthAdjustmentDrafts.delete(run.id);
      const oldDetails = body.querySelector('.wr-author-details'),
        oldAdvanced = body.querySelector('.wr-advanced-recovery');
      if (oldDetails) detailOpenDrafts.set(oldDetails.dataset.wrRun || run.id, !!oldDetails.open);
      if (oldAdvanced)
        advancedOpenDrafts.set(oldAdvanced.dataset.wrRun || run.id, !!oldAdvanced.open);
      body.replaceChildren();
      const creationDetails = element('details', 'wr-author-details'),
        advancedRecovery = element('details', 'wr-advanced-recovery');
      creationDetails.dataset.wrRun = advancedRecovery.dataset.wrRun = run.id;
      creationDetails.append(element('summary', '', '创作详情'));
      advancedRecovery.append(element('summary', '', '更多设置 / 高级恢复'));
      creationDetails.open = detailOpenDrafts.get(run.id) === true;
      advancedRecovery.open = advancedOpenDrafts.get(run.id) === true;
      creationDetails.addEventListener('toggle', () =>
        detailOpenDrafts.set(run.id, !!creationDetails.open)
      );
      advancedRecovery.addEventListener('toggle', () =>
        advancedOpenDrafts.set(run.id, !!advancedRecovery.open)
      );
      const summary = element('div', 'wr-run-summary');
      summary.append(
        element(
          'strong',
          'wr-run-status',
          run.adoptedSha
            ? global.SJLongformUI?.isLongform(run)
              ? '本版已确认并提交'
              : '已采用本版，仍待作者审阅'
            : statusLabel(run) || '准备中'
        ),
        element('span', 'wr-hint', writingStepTitle(run))
      );
      body.append(summary);
      const failureGuide = runFailureGuide(run),
        errorMessage = typeof run.error === 'object' ? run.error?.message : run.error;
      if (failureGuide || (run.message && (!run.error || run.message !== errorMessage)))
        body.append(
          element('p', 'wr-run-message', failureGuide ? failureGuide.title : run.message)
        );
      if (run.contextPreflight?.warning) {
        const capacity = element('details', 'wr-context-capacity');
        capacity.append(
          element('summary', '', '模型容量说明'),
          element('p', 'wr-hint', run.contextPreflight.warning)
        );
        body.append(capacity);
      }
      updateTransportIndicator(run);
      const artifacts = run.artifacts || [];
      if (!ctx.embeddedLongform) creationProgress(run, artifacts);
      if (run.craftSkills) {
        const skill = element('details', 'wr-quality wr-internal-details');
        skill.append(element('summary', '', '创作详情 · 本轮技能与读取记录'));
        skill.append(
          element(
            'strong',
            '',
            '本轮写作技能：' +
              (run.craftSkills.name || '内置写作技能') +
              (run.craftSkills.version ? ' · ' + run.craftSkills.version : '')
          ),
          element(
            'p',
            'wr-hint',
            '已记录的技能读取 ' +
              (Number(run.craftSkills.usageCount) || 0) +
              ' 次。读取记录不等于文稿质量通过；请阅读实际正文和问题处理。'
          )
        );
        if (run.craftSkills.files?.length) {
          const details = element('details', 'wr-editor-profile');
          details.append(element('summary', '', '查看本轮技能来源与版本'));
          for (const file of run.craftSkills.files)
            details.append(
              element(
                'p',
                'wr-hint',
                (file.path || file.name || '技能文件') +
                  (file.sha256 ? ' · SHA ' + file.sha256.slice(0, 16) + '…' : '')
              )
            );
          skill.append(details);
        }
        creationDetails.append(skill);
      }
      const editors = run.editors || run.request?.editors || run.input?.editors || [];
      if (shortWorkbench) renderShortWorkbenchReview(run);
      else renderScorePanel(run, editors);
      executionError(run, editors);
      if (!shortWorkbench) currentIssueSummary(run);
      if (!ctx.embeddedLongform || run.chapterCount || currentProject.documents?.novel)
        renderManuscriptHub(run, artifacts);
      if (editors.length) {
        const seats = element('div', 'wr-run-editors');
        editors.forEach((e, i) => {
          seats.append(
            element(
              'span',
              'wr-editor-chip',
              `${e.displayName ? e.displayName + ' · ' : ''}${shortWorkbench ? '创作模型' : i === 0 ? 'AI主编' : 'AI副编 ' + i}：${e.providerName || e.name || e.providerId || '未绑定'}${e.model ? ' · ' + (e.modelDisplayLabel || e.model) : ''}`
            )
          );
        });
        creationDetails.append(seats);
        const profiles = editors
          .map((e, i) => ({
            ...e,
            workInstructions: e.workInstructions || run.input?.editors?.[i]?.workInstructions
          }))
          .filter((e) => e.workInstructions);
        if (profiles.length) {
          const details = element('details', 'wr-editor-profile wr-frozen-profiles');
          details.append(element('summary', '', '本轮冻结的编辑工作指令'));
          profiles.forEach((e) => {
            details.append(
              element('strong', '', e.displayName || e.name || e.model || 'AI编辑'),
              element('p', 'wr-hint', e.workInstructions)
            );
          });
          creationDetails.append(details);
        }
        if (!shortWorkbench && editors.length === 1)
          creationDetails.append(
            element('p', 'wr-hint', '此任务为单模型写作与机器自审，不等于独立多编辑或人工审读。')
          );
      }
      if (
        !shortWorkbench &&
        run.quality?.reviewMode !== 'scored' &&
        run.status === 'ready_for_user' &&
        (run.quality ||
          artifacts.some((a) => ['editor_report', 'plan_editor_report'].includes(a.stepId)))
      ) {
        const quality = element('div', 'wr-quality');
        quality.append(
          element('strong', '', '旧版未评分'),
          element(
            'p',
            'wr-hint',
            '历史结论和意见保留在原记录中，不换算为 0 分、100 分或当前评分达标。'
          )
        );
        creationDetails.append(quality);
      }
      inlineCreationMaterials(run, artifacts, creationDetails);
      const steps = element('ol', 'wr-steps');
      for (const step of run.steps || []) {
        const historical = step.status === 'historical' || step.effectiveStatus === 'historical',
          current = !historical && ACTIVE.has(run.status) && step.id === run.currentStep,
          blocked =
            !historical &&
            ['failed', 'needs_review'].includes(run.status) &&
            step.id === run.currentStep,
          unfinished = step.status === 'running' && !current,
          oldFailure = step.status === 'failed' && !blocked && !current,
          displayStatus = historical
            ? 'historical'
            : blocked
              ? 'failed'
              : current
                ? 'running'
                : unfinished || oldFailure
                  ? 'pending'
                  : step.status || 'pending',
          label = historical
            ? '历史记录'
            : blocked
              ? '本步未完成'
              : oldFailure
                ? run.status === 'ready_for_user'
                  ? '此前未通过，记录已保留'
                  : ACTIVE.has(run.status)
                    ? '此前失败，恢复处理中'
                    : '此前失败，记录已保留'
                : unfinished
                  ? run.status === 'ready_for_user'
                    ? '已转后续复验，记录见材料'
                    : '待复核/未完成'
                  : STATUS[displayStatus] ||
                    {
                      pending: '等待前序',
                      complete: '材料已保存',
                      completed: '材料已保存',
                      skipped: '本轮不适用'
                    }[displayStatus] ||
                    displayStatus;
        const row = element('li', 'wr-step wr-step-' + displayStatus),
          icon = element(
            'span',
            'wr-step-dot',
            displayStatus === 'complete' || displayStatus === 'completed'
              ? '✓'
              : displayStatus === 'running'
                ? '…'
                : ''
          );
        row.append(
          icon,
          element('strong', '', writingStepTitle(run, step.id, step.title || step.name || step.id)),
          element('small', '', label)
        );
        if (step.message) row.append(element('p', 'wr-hint', step.message));
        if (step.error)
          row.append(
            element('p', blocked ? 'wr-error' : 'wr-hint', step.error.message || step.error)
          );
        steps.append(row);
      }
      const stepDetails = element('details', 'wr-execution-details');
      stepDetails.append(element('summary', '', '查看逐步执行与审读记录'), steps);
      creationDetails.append(stepDetails);
      const materialBox = element('section', 'wr-materials');
      materialBox.append(element('h3', '', '本轮材料与版本'));
      if (!artifacts.length)
        materialBox.append(
          element('p', 'wr-hint', '步骤完成后，完整方案、正文和审读记录会保存在这里。')
        );
      for (const artifact of artifacts) {
        const row = element('div', 'wr-material'),
          info = element('div');
        info.append(
          element('strong', '', artifact.title || artifact.kind || artifact.id),
          element(
            'small',
            'wr-hint',
            artifact.sha256 ? 'SHA ' + artifact.sha256.slice(0, 16) + '…' : artifact.status || ''
          )
        );
        row.append(
          info,
          button('查看全文', () => void readArtifact(run, artifact))
        );
        materialBox.append(row);
      }
      const materialDetails = element('details', 'wr-execution-details');
      materialDetails.append(element('summary', '', '查看全部材料与历史版本'), materialBox);
      creationDetails.append(materialDetails);
      const approval = run.awaitingApproval;
      if (
        !shortWorkbench &&
        approval &&
        ['awaiting_approval', 'waiting_approval'].includes(run.status)
      ) {
        const firstHalf = approval.type === 'first_half',
          card = element('section', 'wr-approval');
        card.append(
          element(
            'h3',
            '',
            approval.title || (firstHalf ? '前半已检查完成，请审阅' : '请先审阅本次方案')
          ),
          element(
            'p',
            'wr-hint',
            firstHalf
              ? run.quality?.reviewMode === 'scored'
                ? '前半正文评分达标，未改意见保留。打开实际正文后，确认这版前半再继续写后半；也可以在下方提出自己的修改要求。'
                : '前半正文已经完成本轮审读。打开实际正文后，确认这版前半再继续写后半；有问题也可以在下方直接说明。'
              : '打开并阅读实际材料后再确认。确认只针对当前这一份材料与版本，不代表已批准最终正文。'
          )
        );
        const read = button(
          firstHalf ? '阅读前半正文' : '打开待确认材料',
          () => void readArtifact(run, approval)
        );
        const confirm = button(
          firstHalf
            ? '前半没问题，继续写后半'
            : approval.type === 'volume_review'
              ? '确认本卷复盘，继续执行'
              : '确认本版方案，继续执行',
          () =>
            void action('writing.approve', {
              artifactId: approval.artifactId,
              sha256: approval.sha256,
              expectedRevision: currentProject.revision
            }),
          true
        );
        confirm.disabled =
          selectedArtifact !== approval.artifactId + ':' + approval.sha256 || acting;
        confirm.dataset.wrAction = 'approve';
        confirm.dataset.wrBlocked = String(
          selectedArtifact !== approval.artifactId + ':' + approval.sha256
        );
        card.append(read, confirm);
        if (ctx.embeddedLongform) body.insertBefore(card, summary.nextSibling);
        else body.append(card);
      }
      const actions = element('div', 'wr-run-actions'),
        localUnsaved = run.localStateSaved === false;
      if (run.authorEditRecovery?.available && !localUnsaved) {
        const recovery = run.authorEditRecovery;
        const sync = button(
          '同步已保存手改并复核',
          () => {
            const key =
              'author-edits:' +
              run.id +
              ':' +
              recovery.expectedRevision +
              ':' +
              recovery.documentSha256;
            if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
            void action('longform.syncAuthorEdits', {
              requestId: resumeRequests.get(key),
              expectedRevision: recovery.expectedRevision,
              documentSha256: recovery.documentSha256
            });
          },
          true
        );
        sync.dataset.wrAction = 'sync-author-edits';
        sync.disabled = acting;
        actions.append(
          element(
            'p',
            'wr-hint',
            '作品正文已有你保存的修改。可将当前卷既有章节同步为待审稿，原文逐字保留；将调用模型重新审读和核对事实，不自动续写。保留原章号，不支持增删章或跨卷修改。'
          ),
          sync
        );
      }
      if (run.responseReconciliationRequired)
        body.append(
          element(
            'p',
            'wr-response-reconciliation',
            run.responseReconciliationRequired.artifactIds?.length
              ? '本次回复在历史材料中保留，但执行步骤的适用来源尚待核对；普通继续不会重发模型，也不会自动采用。请查看实际回复与原任务材料。'
              : '本次外部请求结果尚待核对，尚不能证明完整回复已保存，请核对原渠道。普通继续不会重发模型，也不会自动采用不明材料。'
          )
        );
      if (localUnsaved) {
        const card = element('section', 'wr-persistence-error'),
          save = button(
            '重试保存任务记录',
            () => {
              const key = JSON.stringify({
                runId: run.id,
                purpose: 'localSave',
                updatedAt: run.updatedAt
              });
              if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
              void action('writing.resume', {
                requestId: resumeRequests.get(key),
                retryLocalSave: true
              });
            },
            true
          );
        save.dataset.wrAction = 'retry-local-save';
        save.dataset.accessView = 'true';
        save.disabled = acting;
        card.append(
          element('strong', '', '本机任务记录尚未保存'),
          element(
            'p',
            'wr-hint',
            '已停止新增模型调用。当前失败和未保存材料仍在本次会话内；此按钮仅重试本机保存，不重新提交模型、不发送未提交意见。保存成功后再选择继续。'
          ),
          element('p', 'wr-error', run.persistenceError?.message || '请检查本地空间与文件权限。'),
          save
        );
        body.append(card);
      }
      if (!shortWorkbench && run.repairBudgetStatus) {
        const budget = run.repairBudgetStatus,
          length = budget.targetKey?.startsWith('length:'),
          plan = budget.targetKey?.startsWith('plan:'),
          card = element('section', 'wr-repair-budget');
        card.append(
          element(
            'strong',
            '',
            budget.status === 'awaiting_budget'
              ? length
                ? '本章候选已保存，篇幅调整额度用完'
                : plan
                  ? '当前方案已保存，返修额度用完'
                  : '当前稿已保存，自动返修额度用完'
              : '本目标自动返修额度'
          ),
          element(
            'p',
            'wr-hint',
            `已用 ${budget.used} / ${budget.limit} 轮。${length ? '每版候选按同一篇幅范围计数，合规前不入章。' : '每次改后仍须审读同版材料。'}${budget.status === 'awaiting_budget' ? '当前稿和真实意见保留，尚未通过；普通继续或重启不会自动增加额度。' : ''}`
          )
        );
        body.append(card);
      }
      if (!shortWorkbench && run.revisionAuthorizationPending) {
        const pending = run.revisionAuthorizationPending,
          cycle = pending.reason === 'repeated_reviewed_body',
          card = element('section', 'wr-scope-authorization');
        card.append(
          element(
            'strong',
            '',
            cycle ? '返修回到已审过的版本，等待新的处理意见' : '已保存当前稿，等待明确处理范围'
          ),
          element(
            'p',
            'wr-hint',
            `已保存 ${pending.savedChapterCount || run.chapterCount || 0} 章。${cycle ? '同一授权下的相同正文版本再次出现，已停止重复审改。' : '范围外意见仍保留。'}普通继续不会重复调用。${pending.packagingPending ? (ACTIVE.has(run.status) ? '已授权包装仍在处理，请等待当前步骤。' : '已授权包装仍待完成。') : '当前包装已保留；全文仍未通过审读。'}请在下方明确允许修改哪些章，或要求仅核验意见并给出正文依据。`
          )
        );
        for (const issue of pending.issues || [])
          card.append(
            element(
              'p',
              'wr-hint',
              `${issue.severity || ''} · ${issue.chapters?.length ? '第 ' + issue.chapters.join('、') + ' 章' : '来源待核'}：${issue.reason || '原意见待处理'}${issue.quote ? '\n原句：' + issue.quote : ''}`
            )
          );
        body.append(card);
      }
      if (ACTIVE.has(run.status)) {
        const stop = button('停止本轮执行', () => void action('writing.cancel'));
        stop.dataset.wrAction = 'cancel';
        stop.disabled = acting;
        actions.append(
          stop,
          element('small', 'wr-hint', '已保存材料会保留。停止本地等待不等于撤销服务商已计费调用。')
        );
      }
      const replanStages =
        !shortWorkbench &&
        !global.SJLongformUI?.isLongform(run) &&
        run.chapterCount === 0 &&
        ['failed', 'needs_review', 'waiting_approval'].includes(run.status)
          ? ['proposal', 'volume', 'outline'].filter((stage) =>
              artifacts.some((a) => (a.stepId || a.kind) === stage)
            )
          : [];
      const resumeArgs = (instruction, includeEditors = true) => {
        let lengthAdjustment;
        const lengthDraft = lengthAdjustmentDrafts.get(run.id);
        if (instruction && includeEditors && lengthDraft?.enabled && run.canAdjustLength === true) {
          const targetTotalWords = Number(lengthDraft.targetTotalWords);
          if (
            !Number.isSafeInteger(targetTotalWords) ||
            targetTotalWords < 8000 ||
            targetTotalWords > 30000
          )
            throw Error(
              '调整后的目标总字数请填写 8,000—30,000 的整数，并在意见中明确本次全篇修改要求。'
            );
          lengthAdjustment = { targetTotalWords };
        }
        const changedEditors = includeEditors ? replacementEditors(run) : undefined,
          refreshProviderConfig = !changedEditors && refreshProviderDrafts.get(run.id) === true,
          refreshCraftSkills = refreshCraftDrafts.get(run.id) === true,
          stage =
            !changedEditors && replanStages.includes(stageDrafts.get(run.id))
              ? stageDrafts.get(run.id)
              : '',
          key = JSON.stringify({
            id: run.id,
            status: run.status,
            step: run.currentStep,
            updatedAt: run.updatedAt,
            instruction,
            refreshProviderConfig,
            refreshCraftSkills,
            stage,
            editors: changedEditors,
            lengthAdjustment
          });
        if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
        if (shortWorkbench) return { requestId: resumeRequests.get(key) };
        return {
          requestId: resumeRequests.get(key),
          refreshProviderConfig,
          refreshCraftSkills,
          ...(changedEditors ? { editors: changedEditors } : {}),
          ...(instruction ? { instruction } : {}),
          ...(stage ? { stage } : {}),
          ...(lengthAdjustment ? { lengthAdjustment } : {})
        };
      };
      const resumeWith = (instruction, includeEditors = true) => {
        if (disposed || currentRun?.id !== run.id || currentRun.status !== run.status)
          return fail(new Error('创作任务或状态已经切换，请在当前任务重新核对后执行。'));
        try {
          if (run.responseReconciliationRequired)
            throw Error('本次回复的执行来源尚待核对，普通继续不会重发或自动采用。');
          if (blockedPlanPreparation(run))
            throw Error('当前方案调整不能重复提交；请保留已保存材料，必要时新建任务。');
          if (blockedAuthorPreparation(run))
            throw Error(
              '表达准备尚未完成，当前任务不再提交这一步；请新建任务并选择可用连接，原有材料已保留。'
            );
          const next = resumeArgs(instruction, includeEditors),
            rejection = run.error?.providerRejectionRecovery;
          if (
            (run.revisionAuthorizationPending ||
              run.repairBudgetStatus?.status === 'awaiting_budget') &&
            !instruction &&
            !next.editors
          )
            return;
          if (blockedReaderRequest(run) && !instruction && !next.editors)
            throw Error(
              '本次审读结果与费用仍未知，普通继续不会重发；请核对原请求，或明确真实正文返修/更换模型。'
            );
          if (exhaustedReaderProtocol(run) && !instruction && !next.editors)
            throw Error(
              '本轮两份回复仍未通过协议核验；请明确更换编辑或填写新的审读要求，普通继续不会重发。'
            );
          if (
            rejection?.manualRetryAvailable === true &&
            !instruction &&
            !next.editors &&
            !next.stage &&
            !next.refreshProviderConfig &&
            !next.refreshCraftSkills &&
            !next.lengthAdjustment
          )
            next.retryProviderRejection = {
              localRequestId: rejection.localRequestId,
              confirm: true
            };
          void action('writing.resume', next);
        } catch (e) {
          fail(e);
        }
      };
      if (
        (run.kind || run.input?.kind) === 'long' &&
        run.canVerifyStateOnly !== false &&
        run.chapterCount > 0 &&
        ['ready_for_user', 'needs_review', 'failed', 'interrupted', 'cancelled'].includes(
          run.status
        ) &&
        !run.awaitingApproval &&
        !run.pendingPlanValidation &&
        !run.pendingReplan
      ) {
        const stateBox = element('section', 'wr-state-verification'),
          verify = button('核对现有章节的事实账', () => {
            const key = JSON.stringify({
              id: run.id,
              purpose: 'verifyStateOnly',
              status: run.status,
              step: run.currentStep,
              updatedAt: run.updatedAt,
              chapterCount: run.chapterCount
            });
            if (!stateVerifyRequests.has(key)) stateVerifyRequests.set(key, uid());
            void action('writing.resume', {
              requestId: stateVerifyRequests.get(key),
              verifyStateOnly: true
            });
          });
        verify.dataset.wrAction = 'verify-state';
        verify.disabled = acting;
        stateBox.append(
          element(
            'p',
            'wr-hint',
            '不新增章节，不会发送或清空你尚未提交的修改意见。正文如发现问题会保留意见，等你处理；核对不会自动采用正文。'
          ),
          verify
        );
        advancedRecovery.append(stateBox);
      }
      const canReplaceEditors =
          !shortWorkbench &&
          ['failed', 'interrupted', 'needs_review', 'cancelled'].includes(run.status) &&
          editors.length > 0,
        editorDraft = canReplaceEditors ? replacementDraft(run) : null;
      if (run.canContinueOriginalScope === true && !localUnsaved) {
        const instruction = '继续原范围写作',
          gateArtifact = (r) => r.lastArtifactId || r.artifacts?.at(-1)?.id || '',
          sourceId = gateArtifact(run),
          resume = button(
            instruction,
            () => {
              if (
                disposed ||
                currentRun?.id !== run.id ||
                currentRun.status !== run.status ||
                currentRun.canContinueOriginalScope !== true ||
                gateArtifact(currentRun) !== sourceId
              )
                return;
              const key = JSON.stringify({ id: run.id, originalScope: sourceId });
              if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
              void action('writing.resume', { requestId: resumeRequests.get(key), instruction });
            },
            true
          );
        resume.dataset.wrAction = 'continue-original-scope';
        resume.disabled = acting;
        actions.append(
          resume,
          element('small', 'wr-hint', '沿用已确认的方案和正文要求，继续剩余步骤。')
        );
      }
      if (run.canChangeMarketWriter && !localUnsaved) {
        const choice = run.marketWriterChoice;
        if (choice) {
          const resume = button(
            '用墨生当前模型接写 · ' + choice.name + ' / ' + choice.model,
            () => {
              void action('writing.resume', {
                requestId: uid(),
                marketWriterChoice: choice.choiceId
              });
            }
          );
          resume.dataset.wrAction = 'resume-market-writer';
          resume.disabled = acting;
          actions.append(resume);
        } else {
          actions.append(
            element(
              'p',
              'wr-hint',
              '要更换执笔模型，可在创作助手的「成员 → 墨生」选择可用模型，再刷新此任务并点击接写。'
            )
          );
        }
      }
      if (
        shortWorkbench &&
        !localUnsaved &&
        run.canResume &&
        ['failed', 'interrupted', 'cancelled'].includes(run.status) &&
        run.error?.code !== 'WRITING_RESEARCH_UNCERTAIN' &&
        !run.responseReconciliationRequired
      ) {
        const resume = button('继续处理未完成步骤', () => resumeWith(), true);
        resume.dataset.wrAction = 'resume';
        resume.disabled = acting;
        actions.append(resume);
      }
      if (
        !shortWorkbench &&
        !localUnsaved &&
        (run.canResume ||
          ['failed', 'interrupted', 'needs_review', 'cancelled'].includes(run.status))
      ) {
        const recovery = element('section', 'wr-recovery'),
          label = element('label', 'wr-recovery-choice'),
          refreshConfig = element('input');
        refreshConfig.type = 'checkbox';
        refreshConfig.name = 'refreshProviderConfig';
        refreshConfig.checked = refreshProviderDrafts.get(run.id) === true;
        refreshConfig.dataset.wrBlocked = String(editorDraft?.enabled === true);
        refreshConfig.disabled = acting || editorDraft?.enabled === true;
        refreshConfig.onchange = () => refreshProviderDrafts.set(run.id, refreshConfig.checked);
        label.append(
          refreshConfig,
          element('span', '', '使用设置中更新后的模型配置恢复（重新核对配置）')
        );
        recovery.append(
          label,
          element(
            'p',
            'wr-hint',
            '默认沿用本轮冻结配置。勾选后仅重新核对原席位的配置，保留已有材料；恢复可能发起新的模型调用，不会自动批准方案。'
          )
        );
        if (canReplaceEditors) {
          const chooseLabel = element('label', 'wr-recovery-choice'),
            choose = element('input');
          choose.type = 'checkbox';
          choose.name = 'replaceRunEditors';
          choose.className = 'wr-replacement-toggle';
          choose.checked = editorDraft.enabled;
          choose.disabled = acting;
          choose.onchange = () => {
            editorDraft.enabled = choose.checked;
            if (choose.checked) {
              refreshProviderDrafts.set(run.id, false);
              stageDrafts.delete(run.id);
              if (!editorDraft.loaded && !editorDraft.loading) {
                void loadReplacementProviders(run);
                return;
              }
            }
            signature = '';
            paint();
          };
          chooseLabel.append(choose, element('span', '', '更换本轮编辑模型'));
          recovery.append(
            chooseLabel,
            element(
              'p',
              'wr-hint',
              '默认不更换。席位数量和原工作要求保留；新首席优先本机指定的文案 / 写作模型；未指定时沿用本机可用默认。明确执行恢复后才按新席位重新审当前稿，旧材料保留，可能产生模型费用；不会自动采用或替你确认方案。'
            )
          );
          if (editorDraft.enabled) {
            const picker = element('div', 'wr-editor-seats');
            if (editorDraft.loading)
              picker.append(element('p', 'wr-hint', '正在读取本机已配置文字模型…'));
            if (editorDraft.error) picker.append(element('p', 'wr-error', editorDraft.error));
            for (let i = 0; i < editors.length; i++) {
              const select = field(
                  picker,
                  i === 0 ? '本轮新首席 · 写作与统稿' : '本轮新副编 ' + i,
                  'replacementEditor-' + i,
                  'select'
                ),
                value = editorDraft.choices[i] || '',
                missing = value && !editorDraft.providers.some((p) => p.id === value);
              select.className = 'wr-replacement-provider';
              selectOptions(
                select,
                [
                  ['', '选择本机已配置模型'],
                  ...(missing ? [[value, '原选择已移除，请重新选择']] : []),
                  ...editorDraft.providers.map((p) => [
                    p.id,
                    providerLabel(p) +
                      (p.lastTest?.ok === false
                        ? ' · 上次连接失败'
                        : p.lastTest?.ok === true
                          ? ' · 文字连接已测试'
                          : ' · 尚未测试')
                  ])
                ],
                value
              );
              select.dataset.wrBlocked = String(!editorDraft.loaded || editorDraft.loading);
              select.disabled = acting || !editorDraft.loaded || editorDraft.loading;
              select.onchange = () => {
                editorDraft.choices[i] = select.value;
              };
            }
            const reload = button('刷新可更换的模型', () => void loadReplacementProviders(run));
            reload.disabled = acting || editorDraft.loading;
            picker.append(reload);
            recovery.append(
              picker,
              element(
                'p',
                'wr-hint',
                '更换席位已包含重新核对连接，不与上方旧席位刷新或上游阶段回退混用。只执行换席会保留正文和旧返修意见；本次明确提交的正文意见才会按其范围处理，不续写新章。尚无正文时只保存换席，不自动生成方案。历史失败配置可手动选择，尚未测试不等于已通过。'
              )
            );
          }
        }
        const rate429 = run.error?.code === 'PROVIDER_HTTP_429',
          rejected = run.error?.providerRejectionRecovery,
          notBefore = Date.parse(rejected?.retryNotBeforeAt),
          reader429 =
            rate429 &&
            (rejected?.applicability === 'reader' ||
              (!rejected?.applicability &&
                ['review', 'final_review'].includes(run.error.step || run.currentStep))),
          rateBlocked =
            reader429 &&
            !editorDraft?.enabled &&
            (rejected?.manualRetryAvailable !== true ||
              (Number.isFinite(notBefore) && Date.now() < notBefore)),
          protocolBlocked = exhaustedReaderProtocol(run) && !editorDraft?.enabled,
          unknownBlocked =
            blockedAuthorPreparation(run) ||
            blockedPlanPreparation(run) ||
            (blockedReaderRequest(run) && !editorDraft?.enabled),
          scopeBlocked = !!run.revisionAuthorizationPending && !editorDraft?.enabled,
          budgetBlocked =
            run.repairBudgetStatus?.status === 'awaiting_budget' && !editorDraft?.enabled,
          uncertain =
            !!run.responseReconciliationRequired ||
            budgetBlocked ||
            scopeBlocked ||
            ['WRITING_RESEARCH_UNCERTAIN', 'WRITING_READER_SOURCE_UNCERTAIN'].includes(
              run.error?.code
            ) ||
            rateBlocked ||
            protocolBlocked ||
            unknownBlocked,
          resume = button(
            unknownBlocked
              ? run.authorExpressionRecovery?.state === 'rejected_no_generation' ||
                run.planPatchRecovery?.state === 'provider_rejected'
                ? '尚在服务商建议的等待时间内'
                : blockedAuthorPreparation(run)
                  ? '表达准备未完成，当前任务不再提交'
                  : blockedPlanPreparation(run)
                    ? '方案调整未完成，当前任务不再提交'
                    : '本次回复未确认，普通继续已停用'
              : budgetBlocked
                ? '本次自动返修额度已用完'
                : protocolBlocked
                  ? '本轮审读回复次数已用完'
                  : rate429 && rejected?.manualRetryAvailable === true
                    ? '明确手动重试本次拒绝的步骤'
                    : run.status === 'cancelled'
                      ? '重新处理已停止的任务'
                      : '继续处理未完成步骤',
            () => resumeWith(),
            true
          );
        resume.dataset.wrAction = 'resume';
        resume.dataset.wrBlocked = String(uncertain);
        resume.disabled = acting || uncertain;
        actions.append(resume);
        advancedRecovery.append(recovery);
        if (
          budgetBlocked &&
          !unknownBlocked &&
          !scopeBlocked &&
          !protocolBlocked &&
          !run.responseReconciliationRequired
        ) {
          const budget = run.repairBudgetStatus,
            retry = button(
              `再返修最多${budget.additionalRounds}轮（会调用模型）`,
              () => {
                if (
                  disposed ||
                  currentRun?.id !== run.id ||
                  currentRun.repairBudgetStatus?.pendingArtifactId !== budget.pendingArtifactId
                )
                  return;
                const key = JSON.stringify({
                  runId: run.id,
                  repairBudget: budget.pendingArtifactId,
                  sha256: budget.pendingArtifactSha256
                });
                if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
                void action('writing.resume', {
                  requestId: resumeRequests.get(key),
                  retryRepairBudget: {
                    pendingArtifactId: budget.pendingArtifactId,
                    pendingArtifactSha256: budget.pendingArtifactSha256,
                    confirm: true
                  }
                });
              },
              true
            );
          retry.dataset.wrAction = 'retry-repair-budget';
          retry.disabled = acting;
          actions.append(
            retry,
            element(
              'small',
              'wr-hint',
              '仅增加当前稿和当前意见的返修额度，会产生新的模型调用费用；不发送未提交的意见，不改变正文范围或评分标准。'
            )
          );
        }
        if (protocolBlocked && !unknownBlocked && !scopeBlocked && !budgetBlocked) {
          const recheck = button(
            '重新审读当前稿（正文保持原样）',
            () => resumeWith('仅重新核验当前稿的审读报告与意见依据，正文保持原样，不续写。', false),
            true
          );
          recheck.dataset.wrAction = 'recheck-current';
          recheck.disabled = acting;
          actions.append(
            recheck,
            element(
              'small',
              'wr-hint',
              '点击会开始一轮新的模型审读，可能产生费用。旧失败与意见保留，尚未提交的修改意见不会一起发送。'
            )
          );
        }
      }
      if (run.status === 'ready_for_user') {
        if (shortWorkbench && run.canRetryShortReview && !localUnsaved) {
          const retryReview = button(
            '仅重新终审（正文保持原样）',
            () => {
              const key =
                'short-review:' +
                run.id +
                ':' +
                run.deliveryArtifactId +
                ':' +
                (run.artifacts || []).filter((a) => a.stepId === 'short_review_retry').length;
              if (!resumeRequests.has(key)) resumeRequests.set(key, uid());
              void action('writing.resume', {
                requestId: resumeRequests.get(key),
                retryShortReview: true
              });
            },
            true
          );
          retryReview.dataset.wrAction = 'retry-short-review';
          retryReview.disabled = acting;
          actions.append(
            retryReview,
            element(
              'small',
              'wr-hint',
              '会调用模型重新阅读全文；保留现有正文和旧审读记录，不自动返修或采用。'
            )
          );
        }
        actions.append(
          element(
            'p',
            'wr-hint',
            shortWorkbench
              ? '请阅读当前交稿及终审意见，再决定是否采用。'
              : '这是机器创作与审读后的交稿，仍待你确认。请查看正文和问题处理记录，不能把任务完成当作作者通过。'
          )
        );
        const candidate =
          artifacts.find((a) => a.id === (run.finalArtifactId || run.deliveryArtifactId)) ||
          [...artifacts].reverse().find((a) => a.adoptable) ||
          [...artifacts]
            .reverse()
            .find((a) => ['manuscript', 'chapter', 'article', 'delivery'].includes(a.kind));
        if (candidate) {
          const adopted = run.adoptedSha === candidate.sha256,
            documentChanged =
              manuscriptState?.runId === run.id && manuscriptState.value?.documentChanged === true,
            adopt = button(
              documentChanged
                ? '作品正文已有手改，未覆盖'
                : adopted
                  ? '本版已采用到正文'
                  : '采用本版到正文',
              () =>
                void action('writing.adopt', {
                  artifactId: candidate.id,
                  sha256: candidate.sha256,
                  expectedRevision: currentProject.revision
                }),
              true
            );
          adopt.dataset.wrAction = 'adopt';
          adopt.dataset.wrBlocked = String(
            documentChanged || adopted || selectedArtifact !== candidate.id + ':' + candidate.sha256
          );
          adopt.disabled =
            acting ||
            documentChanged ||
            adopted ||
            selectedArtifact !== candidate.id + ':' + candidate.sha256;
          actions.append(adopt);
          if (
            !documentChanged &&
            !adopted &&
            selectedArtifact !== candidate.id + ':' + candidate.sha256
          )
            actions.append(element('small', 'wr-hint', '先点击正文的“查看全文”，再决定是否采用。'));
        }
        if (
          (run.kind || run.input?.kind) === 'long' &&
          run.adoptedSha &&
          !run.longform?.complete &&
          !run.bookReviewCompleted
        ) {
          const next = element('section', 'wr-next-chapters'),
            chapters = field(next, '下一轮写几章', 'continueChapters', 'select');
          selectOptions(
            chapters,
            global.SJLongformUI?.isLongform(run)
              ? [['1', '下一章']]
              : [
                  ['1', '1 章（推荐）'],
                  ['2', '2 章'],
                  ['3', '3 章']
                ],
            '1'
          );
          const proceed = button(
            '继续下一轮章节',
            () =>
              void action('writing.continue', {
                chapters: Number(chapters.value),
                requestId: uid()
              }),
            true
          );
          proceed.dataset.wrAction = 'continue';
          const documentChanged =
            run.authorEditRecovery?.documentChanged === true ||
            (manuscriptState?.runId === run.id && manuscriptState.value?.documentChanged === true);
          proceed.disabled = acting || documentChanged;
          if (documentChanged) proceed.textContent = '先同步并复核已保存手改';
          next.append(
            element(
              'p',
              'wr-hint',
              global.SJLongformUI?.isLongform(run)
                ? '上一章确认采用后，重新核对当前章的前文和事实，再写下一章。卷末先完成复盘，确认后才进入下一卷。'
                : '按当前合法窗口执行，最多规划 3 章；窗口边界可能先停在第 5 章。到卷末先交本卷复盘，确认后才规划下一卷，新卷方案仍需另行确认。'
            ),
            proceed
          );
          actions.append(next);
        }
      }
      if (
        !shortWorkbench &&
        [
          'awaiting_approval',
          'waiting_approval',
          'needs_review',
          'failed',
          'interrupted',
          'cancelled',
          'ready_for_user'
        ].includes(run.status)
      ) {
        const notes = element('section', 'wr-run-notes');
        notes.append(element('h3', '', '补充意见'));
        if (replanStages.length) {
          const stage = field(
            notes,
            '要调整哪一步',
            'resumeStage',
            'select',
            undefined,
            '只在尚未写正文时回到已有方案阶段；旧材料保留，调整后仍需你确认。'
          );
          selectOptions(
            stage,
            [
              ['', '当前步骤（保持现有进度）'],
              ...replanStages.map((key) => [key, STEP_TITLES[key] || key])
            ],
            replanStages.includes(stageDrafts.get(run.id)) ? stageDrafts.get(run.id) : ''
          );
          stage.dataset.wrBlocked = String(editorDraft?.enabled === true);
          stage.disabled = acting || editorDraft?.enabled === true;
          stage.onchange = () => stageDrafts.set(run.id, stage.value);
        }
        const craftLabel = element('label', 'wr-recovery-choice'),
          craftCheck = element('input'),
          craftBlocked = !!run.revisionInstruction,
          recheck = button('更新技能并核对当前稿', () => resumeWith(undefined, false));
        craftCheck.type = 'checkbox';
        craftCheck.name = 'refreshCraftSkills';
        craftCheck.checked = refreshCraftDrafts.get(run.id) === true;
        craftCheck.disabled = acting;
        recheck.dataset.wrAction = 'refresh-skills';
        recheck.dataset.wrBlocked = String(!craftCheck.checked || craftBlocked);
        recheck.disabled = acting || !craftCheck.checked || craftBlocked;
        craftCheck.onchange = () => {
          refreshCraftDrafts.set(run.id, craftCheck.checked);
          recheck.dataset.wrBlocked = String(!craftCheck.checked || craftBlocked);
          recheck.disabled = acting || !craftCheck.checked || craftBlocked;
        };
        craftLabel.append(craftCheck, element('span', '', '使用更新后的写作技能重新核对'));
        advancedRecovery.append(
          craftLabel,
          element(
            'p',
            'wr-hint',
            '默认保留本轮冻结的写作技能。勾选并明确执行才加载新版，保留原文与旧记录，可能产生新的模型费用；不会自动授权正文改写。' +
              (['waiting_approval', 'awaiting_approval'].includes(run.status)
                ? approval?.type === 'first_half'
                  ? ' 当前只更新本轮技能，前半正文仍需你阅读确认。'
                  : ' 当前只更新本轮技能，待确认材料仍需你阅读确认。'
                : craftBlocked
                  ? ' 已有待处理的正文返修，不能用仅核对操作清除；请按原意见继续处理。'
                  : ' 对已有当前交稿仅重新审读，不自动写新章。')
          ),
          recheck
        );
        const instruction = field(
          notes,
          '和内置助手说说要怎么调整',
          'runInstruction',
          'textarea',
          instructionDrafts.get(run.id) || '',
          '直接写你的要求或指出具体问题。会保存旧版本，再按这次意见处理；提交意见后仍需你阅读并确认待确认的材料。'
        );
        instruction.rows = 3;
        instruction.maxLength = 20000;
        instruction.oninput = () => instructionDrafts.set(run.id, instruction.value);
        if (run.canAdjustLength === true) {
          const draft = lengthAdjustmentDrafts.get(run.id) || {
            enabled: false,
            targetTotalWords: String(run.input?.targetTotalWords || run.input?.minWords || 10000)
          };
          lengthAdjustmentDrafts.set(run.id, draft);
          const box = element('div', 'wr-length-adjustment'),
            label = element('label', 'wr-recovery-choice'),
            enabled = element('input');
          enabled.type = 'checkbox';
          enabled.name = 'adjustTargetLength';
          enabled.className = 'wr-length-adjustment-control';
          enabled.checked = draft.enabled;
          enabled.disabled = acting;
          label.append(enabled, element('span', '', '同时调整本篇目标总字数'));
          box.append(label);
          const target = field(
            box,
            '调整后的目标总字数（正文 + 导语）',
            'adjustTargetTotalWords',
            'input',
            draft.targetTotalWords
          );
          target.type = 'number';
          target.min = '8000';
          target.max = '30000';
          target.step = '1000';
          target.className = 'wr-length-adjustment-control';
          target.disabled = acting;
          const hint = element('p', 'wr-hint');
          box.append(hint);
          const update = () => {
            target.parentNode.hidden = hint.hidden = !enabled.checked;
            const n = Number(target.value);
            hint.textContent =
              Number.isSafeInteger(n) && n >= 8000 && n <= 30000
                ? `新目标 ${n.toLocaleString()} 字，范围 ${Math.max(8000, Math.ceil(n * 0.95)).toLocaleString()}—${Math.min(30000, Math.floor(n * 1.05)).toLocaleString()} 字；含正文、导语和标点，不含空白与章名。请在上方明确全篇修改要求。仅随“带意见继续处理 / 按意见返修”提交；保留原章数和已保护正文，可能产生模型费用，不自动采用。`
                : '请填写 8,000—30,000 的整数目标总字数。';
          };
          enabled.onchange = () => {
            draft.enabled = enabled.checked;
            update();
          };
          target.oninput = () => {
            draft.targetTotalWords = target.value;
            update();
          };
          update();
          notes.append(box);
        }
        const label =
          approval?.type === 'first_half'
            ? '按意见修改前半'
            : ['awaiting_approval', 'waiting_approval'].includes(run.status)
              ? '按意见修改方案'
              : run.status === 'ready_for_user'
                ? '按意见返修'
                : '带意见继续处理';
        const revise = button(label, () => {
          const value = instruction.value.trim();
          if (!value) return fail(new Error('先填写本次要调整的具体要求。'));
          resumeWith(value);
        });
        revise.disabled = acting || blockedAuthorPreparation(run) || blockedPlanPreparation(run);
        revise.dataset.wrAction = 'revise';
        notes.append(revise);
        body.append(notes);
      }
      if (run.warnings?.length)
        body.append(element('p', 'wr-warning', run.warnings.map((w) => w.message || w).join('\n')));
      body.append(actions);
      body.append(creationDetails);
      if (advancedRecovery.childElementCount > 1) body.append(advancedRecovery);
    }
    async function load(forceList) {
      if (!current() || loading || (forceList && loadingOlder)) return;
      loading = true;
      refreshingHistory = forceList || !runs.length;
      updateHistoryControls();
      clearTimeout(timer);
      let detailRequested = null;
      try {
        if (refreshingHistory) {
          const { rows, next } = pages(await listHistory());
          if (!current()) return;
          const prepended = historyHead ? rows.findIndex((run) => run.id === historyHead) : -1;
          if (prepended >= 0) {
            // New rows shift offset pages, while all previously seen older rows remain valid.
            if (historyOffset !== null)
              historyOffset = next === null ? null : historyOffset + prepended;
            runs = mergeRuns(rows, runs);
          } else {
            historyOffset = next;
            runs = mergeRuns(rows, []);
          }
          historyHead = rows[0]?.id ?? null;
          selectedRunId ||= runs[0]?.id || '';
          message(historyStatus, '');
          showHistory();
        }
        detailRequested = selectedRunId;
        if (detailRequested) {
          const result = await command(
            ctx.embeddedLongform ? 'longform.get' : 'writing.get',
            { projectId, id: detailRequested },
            current
          );
          if (!current() || selectedRunId !== detailRequested) return;
          currentRun = runOf(result);
          const index = runs.findIndex((r) => r.id === currentRun.id);
          if (index >= 0) runs[index] = currentRun;
          const option = [...history.options].find((o) => o.value === currentRun.id);
          if (option) option.textContent = runLabel(currentRun);
          else showHistory();
          ctx.onRunChanged?.(currentRun);
        }
        const manuscriptBefore = manuscriptState,
          readEpoch = manuscriptBefore?.epoch;
        paint();
        if (
          forceList &&
          manuscriptBefore &&
          manuscriptState === manuscriptBefore &&
          manuscriptState.epoch === readEpoch &&
          currentRun
        )
          void loadManuscriptPart(manuscriptState, currentRun);
        if (!feedback.classList.contains('wr-error')) feedback.textContent = '';
      } catch (e) {
        if (!current() || (detailRequested !== null && selectedRunId !== detailRequested)) return;
        if (
          ['WRITING_NOT_FOUND', 'LONGFORM_SCOPE'].includes(e?.code) &&
          !currentRun &&
          detailRequested &&
          !runs.some((run) => run.id === detailRequested)
        ) {
          selectedRunId = runs[0]?.id || '';
          showHistory();
        } else fail(e);
      } finally {
        loading = false;
        refreshingHistory = false;
        if (current()) {
          updateHistoryControls();
          if (detailRequested !== null && selectedRunId !== detailRequested) void load(false);
          else if (currentRun && ACTIVE.has(currentRun.status))
            timer = setTimeout(() => void load(false), 1800);
        }
      }
    }
    void load(true);
    return {
      refresh: () => load(true),
      update(next) {
        if (next.project?.id === currentProject.id) currentProject = next.project;
      },
      dispose() {
        disposed = true;
        global.removeEventListener?.('sj-access-changed', revokeHistory);
        disposePrivateReview();
        clearTimeout(timer);
        manuscriptState?.preview?.destroy?.();
        manuscriptState = null;
        artifactDialog?.close?.();
        container.replaceChildren();
      },
      getRun: () => currentRun && copy(currentRun)
    };
  }
  global.SJWritingUI = {
    configure(options) {
      hooks = { ...hooks, ...options };
    },
    openStart,
    mount,
    materialView,
    openArtifact
  };
})(window);
