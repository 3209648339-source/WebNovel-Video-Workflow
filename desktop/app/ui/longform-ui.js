/* Long books have their own intake and stage presentation. Shared reading and
   model transport controls live in writing-ui; no short-story stages run here. */
(function (global) {
  'use strict';
  // 每章篇幅由长篇工作流固定执行，新建表单不再让用户配置。
  const CHAPTER_LENGTH = Object.freeze({ CN: [2000, 3500], ID: [1000, 1500] });
  // 全书目标字数只提供固定档位。
  const GOAL_STEPS = Object.freeze([500000, 700000, 1000000, 1500000, 2000000, 3000000, 5000000]);
  const titles = {
    project_brief: '立项与创作约定',
    market_evidence: '读者与来源证据',
    outline_preflight: '原创方向与构思',
    world: '世界与运行规则',
    characters: '人物与关系',
    proposal: '全书总纲与上中下',
    volume: '当前卷纲',
    story_blocks: '故事块与因果',
    outline: '六章滚动章纲',
    execution_batch: '本轮章节安排',
    execution_card: '当前章写作准备',
    draft: '当前章正文',
    state: '章节事实与承接',
    review: '独立审读',
    discussion: '问题处理',
    revision: '正文返修',
    final_review: '同版复验',
    state_review: '事实核对',
    chapter_review: '章节审阅',
    ready_for_user: '交你审阅',
    volume_review: '本卷复盘'
  };
  const materialSteps = [
    'project_brief',
    'market_evidence',
    'outline_preflight',
    'world',
    'characters',
    'proposal',
    'volume',
    'story_blocks',
    'outline',
    'execution_batch',
    'execution_card',
    'volume_review'
  ];
  const materialLabels = {
    readerPromise: '给读者的长期承诺',
    coreConflict: '核心矛盾',
    narrativeMode: '叙述视角',
    scope: '创作范围',
    hypotheses: '创作假设',
    unknowns: '待核验信息',
    positioning: '本书定位',
    sourceType: '来源类型',
    quote: '来源原文',
    referenceRoles: '参考材料的用途',
    originality: '原创方向',
    mainlineHealth: '主线的持续发展',
    creativeContract: '创作约定',
    risks: '需要注意的问题',
    worldRules: '世界规则',
    locations: '地点与距离',
    institutions: '机构与利益',
    costsAndLimits: '代价与限制',
    relationships: '人物关系',
    objects: '重要物件',
    continuityThreads: '长期故事线',
    projectContract: '全书约定',
    coreLoop: '推动故事持续发展的矛盾',
    macroStages: '上中下阶段',
    upper: '上部',
    middle: '中部',
    lower: '下部',
    volumePlan: '各卷方向',
    continuityContract: '跨卷承接约定',
    startChapter: '起始章',
    endChapter: '结束章',
    objective: '本卷目标',
    payoffs: '本卷需要兑现的内容',
    inheritedThreads: '承接前文的线索',
    stateChanges: '状态变化',
    blocks: '故事块',
    atoms: '因果环节',
    threadDispositions: '线索安排',
    counteraction: '对手的回应',
    cost: '付出的代价',
    consequence: '造成的后果',
    atomIds: '对应因果环节',
    cause: '起因',
    action: '人物行动',
    continuityBaseline: '本轮承接起点',
    dependencies: '前置条件',
    stopAt: '本轮停止位置',
    scenes: '场景安排',
    knowledgeBoundaries: '人物知情范围',
    continuityProof: '与前文衔接的依据',
    targetLength: '本章目标篇幅',
    settlements: '已经兑现的内容',
    unresolved: '尚未解决的问题',
    completionAudit: '全书收束检查',
    volume: '卷次',
    imports: '承接的旧线索',
    exports: '留下的后续线索',
    reentry: '重新进入故事的线索',
    settles: '本轮兑现',
    defers: '暂缓与再检查时点'
  };
  const phases = [
    ['立项与证据', ['project_brief', 'market_evidence', 'outline_preflight']],
    ['世界与人物', ['world', 'characters']],
    ['全书与当前卷', ['proposal', 'volume', 'story_blocks']],
    ['滚动章纲', ['outline', 'execution_batch']],
    [
      '逐章写作与审阅',
      [
        'execution_card',
        'draft',
        'state',
        'state_review',
        'review',
        'discussion',
        'revision',
        'final_review',
        'chapter_review',
        'ready_for_user',
        'delivery'
      ]
    ],
    ['卷末复盘', ['volume_review']]
  ];
  const archetypes = [
    ['', '按题材与故事推荐'],
    ['linear_progressive', '线性递进'],
    ['information_rewind', '先果后因、逐步揭谜'],
    ['multi_thread_weave', '多线交织'],
    ['face_slash_reveal', '实力或身份揭秘'],
    ['identity_loop', '身份伏笔与回收'],
    ['timeline_branch', '多条时间线'],
    ['emotional_rollercoaster', '情绪起伏'],
    ['siege_escalation', '压力逐层升级']
  ];
  const LONGFORM_KERNELS = Object.freeze([
    { name: '正能量结局', tag: '通用' },
    { name: '公道与底线' },
    { name: '手艺与真本事' },
    { name: '血亲守护与清醒' },
    { name: '逆境翻盘成长' },
    { name: '拆穿骗局求真' },
    { name: '代际和解与担当' }
  ]);
  const SCENE_SCALES = Object.freeze([
    ['', '按题材自然安排'],
    ['极简少场景', '极简少场景（聚焦 3—5 核心主景）'],
    ['中等场景', '中等场景（现实多场景推进）'],
    ['宏大世界', '宏大世界（跨城邦/多地理版图）']
  ]);
  const VISUAL_STYLES = Object.freeze([
    ['', '按题材自然定调'],
    ['写实生活质感', '写实生活质感'],
    ['年代胶片质感', '年代胶片质感'],
    ['国风东方美学', '国风东方美学'],
    ['冷峻悬疑电影感', '冷峻悬疑电影感']
  ]);
  const lanes = [
    '都市',
    '玄幻',
    '仙侠',
    '历史',
    '军事',
    '游戏',
    '科幻',
    '悬疑',
    '言情',
    '现实',
    '奇幻',
    '武侠'
  ];
  function isLongform(run) {
    return !!(run?.input?.longformVersion || run?.longform?.schema);
  }
  function progress(run, h) {
    const { element: e } = h,
      state = run.longform || {},
      panel = e('section', 'wr-creation-progress lf-progress');
    const header = e('div', 'wr-progress-title');
    header.append(
      e('h3', '', '这部长篇的创作进度'),
      e('span', 'wr-mode-badge', '独立长篇流程 · 半自动')
    );
    panel.append(header);
    const current = run.awaitingApproval?.type || state.stage || run.currentStep,
      activeIndex = phases.findIndex((p) => p[1].includes(current));
    const steps = e('ol', 'lf-phase-list');
    steps.setAttribute('aria-label', '长篇创作进度');
    phases.forEach(([title, ids], index) => {
      const li = e('li', index === activeIndex ? 'lf-phase-current' : '');
      li.dataset.longformPhase = ids[0];
      if (index === activeIndex) li.setAttribute('aria-current', 'step');
      li.append(e('span', '', String(index + 1)), e('strong', '', title));
      steps.append(li);
    });
    panel.append(steps);
    const facts = e('div', 'lf-state-facts');
    const complete = state.complete === true || run.bookReviewCompleted === true,
      next = state.nextChapter || run.nextChapter,
      committed = state.committedChapterCount;
    for (const value of [
      state.currentVolume ? '当前第 ' + state.currentVolume + ' 卷' : '',
      Number.isInteger(committed) ? '已确认 ' + committed + ' 章' : '',
      complete ? '全书规划已完成' : next ? '待写第 ' + next + ' 章' : ''
    ])
      if (value) facts.append(e('span', '', value));
    const window = state.window;
    if (window) {
      const start = window.startChapter ?? window.start,
        end = window.endChapter ?? window.end;
      if (Number.isInteger(start) && Number.isInteger(end))
        facts.append(e('span', '', '当前章纲 ' + start + '—' + end + ' 章'));
    }
    panel.append(facts);
    panel.append(
      e(
        'p',
        'wr-progress-state',
        complete
          ? '末卷复盘已确认，已采用的完整正文可以阅读和导出；不会继续扩写新章。'
          : state.authorEditReview?.status === 'pending' &&
              ['queued', 'running'].includes(run.status)
            ? '正在核对你已保存的手改正文。原文保持，复核后仍需再次阅读并采用，后续章纲将重新规划。'
            : run.awaitingApproval
              ? '请阅读并确认“' +
                (run.awaitingApproval.title || titles[current] || '当前材料') +
                '”，再继续下一步。'
              : run.status === 'ready_for_user'
                ? '当前章节已交回。阅读后可以提出修改意见，或确认采用这一版；确认后才继续后续章节。'
                : run.message || '从已保存的当前阶段继续。'
      )
    );
    return panel;
  }
  async function openStart(ctx, h) {
    const {
      element: e,
      button,
      field,
      selectOptions: options,
      dialog,
      command,
      providerLabel,
      preferredWritingChief
    } = h;
    const d = dialog('新建中长篇项目', 'wr-start-dialog lf-start-dialog', ctx.topicOwner, ctx.page),
      fields = {},
      topic = ctx.topicPlan || {},
      restored = ctx.draft?.version === 2 && ctx.draft.kind === 'long' ? ctx.draft : null;
    let providers = [],
      choices = restored?.seatChoices?.slice() || [],
      busy = false,
      loading = false,
      created = false,
      leaving = false,
      requestId = restored?.requestId || '',
      fingerprint = restored?.fingerprint || '',
      writer = '',
      defaultProvider = '';
    const err = (error) => {
      d.feedback.className = 'wr-feedback wr-error';
      d.feedback.textContent = error?.message || String(error);
    };
    const note = (text) => {
      d.feedback.className = 'wr-feedback';
      d.feedback.textContent = text;
    };
    d.body.append(
      e(
        'p',
        'wr-lead',
        '先保存书名、故事前提和写作设置，保存不会自动调用模型。进入工作台后点击「开始立项」推进，全书和当前卷的规划，以及各章正文，都逐步交给你审阅确认。'
      )
    );
    if (restored)
      d.body.append(
        e('p', 'wr-start-draft-note', '已恢复离开前填写的长篇要求和模型选择，请核对后再建立项目。')
      );
    const add = (parent, label, key, tag = 'input', value = '', hint) =>
      (fields[key] = field(parent, label, key, tag, restored?.values?.[key] ?? value, hint));

    // 双路线切换：改编中长篇（30–70 万字，默认 50 万字/3卷） vs 经典长篇（100–500 万字）
    const initialTrack =
      restored?.values?.track ||
      topic.track ||
      (Number(restored?.values?.targetWords ?? topic.targetWords ?? 500000) >= 1000000
        ? 'classic'
        : 'adapt');
    let activeTrack = initialTrack === 'classic' ? 'classic' : 'adapt';
    const trackBox = e('section', 'lf-track-box');
    const trackHead = e('div', 'lf-track-head');
    trackHead.append(
      e('strong', '', '创作路线'),
      e('small', 'wr-hint', '小说阶段不绑定改编载体，也不提前预估分集数；改编载体留给后续剧本阶段决定。')
    );
    const trackButtons = e('div', 'lf-track-cards');
    const makeTrackBtn = (id, titleText, subText) => {
      const btn = e('button', 'lf-track-card' + (activeTrack === id ? ' is-active' : ''));
      btn.type = 'button';
      btn.dataset.longformTrack = id;
      btn.setAttribute('aria-pressed', String(activeTrack === id));
      btn.append(e('strong', '', titleText), e('small', '', subText));
      return btn;
    };
    const btnAdapt = makeTrackBtn(
      'adapt',
      '改编中长篇 · 50–70 万字',
      '面向完本与影视/漫剧改编，强钩子、高可视化动作、静默双重合规与正向精神内核。'
    );
    const btnClassic = makeTrackBtn(
      'classic',
      '经典长篇连载 · 100–500 万字',
      '面向起点/七猫/晋江等书城连载，重世界观厚度、群像伏笔账与硬保底百万字规模。'
    );
    trackButtons.append(btnAdapt, btnClassic);
    const trackInput = e('input');
    trackInput.type = 'hidden';
    trackInput.name = 'track';
    trackInput.value = activeTrack;
    fields.track = trackInput;
    trackBox.append(trackHead, trackButtons, trackInput);
    d.body.append(trackBox);

    const localeBox = e('section', 'lf-market-choice');
    d.body.append(localeBox);
    const market = add(localeBox, '写作市场 *', 'market', 'select');
    options(
      market,
      [
        ['中国', '中国 · 中文写作'],
        ['印尼', '印尼 · Bahasa Indonesia']
      ],
      restored?.values?.market || ctx.market || '中国'
    );
    const localeSummary = e('p', 'wr-hint');
    localeBox.append(localeSummary);

    const name = add(d.body, '书名 *', 'name', 'input', ctx.name || '');
    name.maxLength = 120;
    name.placeholder = '给这本书起一个暂定书名，之后仍可调整';
    const idea = add(
      d.body,
      '故事前提 *',
      'idea',
      'textarea',
      ctx.idea || '',
      '一句话也可以：谁遇到了什么处境，想做什么，最大的阻碍是什么。'
    );
    idea.maxLength = 20000;
    idea.rows = 4;
    const researchMode = add(d.body, '素材准备方式', 'researchMode', 'select');
    options(
      researchMode,
      [
        ['none', '使用已有材料与想法'],
        ['auto', '让助手联网寻找素材']
      ],
      restored?.values?.researchMode || ctx.research?.mode || 'none'
    );
    const researchHint = e(
      'p',
      'wr-hint',
      '自主取材会围绕本书意图在公众号、知乎中搜索公开资料，读取入选原文并保留出处，再进入立项。当前是平台内有限搜索；既有设定和你的选择保持权威。'
    );
    d.body.append(researchHint);
    researchHint.hidden = researchMode.value !== 'auto';
    researchMode.onchange = () => {
      researchHint.hidden = researchMode.value !== 'auto';
    };
    const basics = e('div', 'wr-grid two');
    d.body.append(basics);
    const lane = add(basics, '题材', 'lane', 'input', topic.lane || '');
    lane.maxLength = 100;
    lane.placeholder = '选择常见题材，或填写自己的细分题材';
    const laneChoices = e('datalist');
    laneChoices.id = 'longform-lane-' + global.crypto.randomUUID();
    lane.setAttribute('list', laneChoices.id);
    for (const value of lanes) {
      const option = e('option');
      option.value = value;
      laneChoices.append(option);
    }
    basics.append(laneChoices);
    const theme = add(
      basics,
      '主题锚定 / 精神内核（可选，最多 300 字）',
      'stance',
      'input',
      topic.stance || ctx.spiritualKernel || ''
    );
    theme.maxLength = 300;
    theme.placeholder = '例如：正能量结局 · 当善意需要代价，人会如何凭真本事破局';
    const kernelBar = e('div', 'lf-kernel-bar');
    const kernelButtons = LONGFORM_KERNELS.map((item) => {
      const chip = e('button', 'lf-kernel-chip' + (theme.value.trim() === item.name ? ' is-active' : ''));
      chip.type = 'button';
      chip.dataset.longformKernel = item.name;
      chip.append(e('span', '', item.name));
      if (item.tag) chip.append(e('small', 'lf-kernel-tag', item.tag));
      chip.addEventListener('click', () => {
        theme.value = item.name;
        theme.dispatchEvent(new Event('input', { bubbles: true }));
        for (const b of kernelButtons)
          b.classList.toggle('is-active', b.dataset.longformKernel === item.name);
      });
      kernelBar.append(chip);
      return chip;
    });
    theme.parentNode.append(kernelBar);
    const proposedStructure = restored?.values?.editingArchetype ?? topic.editingArchetype ?? '';
    const selectedStructure = archetypes.find(
      ([id, label]) => id === proposedStructure || label === proposedStructure
    );
    // 冷恢复时选题建议只存在于草稿的 requirements 中，需要读回再决定提示。
    const restoredSuggestion = /^选题叙事结构建议：(.+)$/m.exec(
      String(restored?.values?.requirements || '')
    );
    const customStructure = selectedStructure
      ? ''
      : proposedStructure || (restoredSuggestion ? restoredSuggestion[1].trim() : '');
    const carriedRequirements =
      restored?.values?.requirements ||
      [ctx.requirements || '', customStructure ? '选题叙事结构建议：' + customStructure : '']
        .filter(Boolean)
        .join('\n');
    const structure = add(
      basics,
      '叙事结构',
      'editingArchetype',
      'select',
      '',
      customStructure ? '原建议未与内置原型对应，会作为补充要求原样带入工作流。' : undefined
    );
    options(structure, archetypes, selectedStructure?.[0] || '');
    const pov = add(basics, '叙述视角', 'narrativeMode', 'select');
    options(
      pov,
      [
        ['按故事与市场决定', '按故事与市场决定'],
        ['第三人称限知', '第三人称限知'],
        ['第一人称限知', '第一人称限知'],
        ['多视角限知', '多视角限知']
      ],
      restored?.values?.narrativeMode ||
        (market.value === '印尼' ? '按故事与市场决定' : '第三人称限知')
    );
    let perspectiveChosen = !!restored?.values?.narrativeMode;
    pov.onchange = () => {
      perspectiveChosen = true;
    };
    // 选题带入的字数若不在档位内，就近吸附到最接近的档位。
    const nearestGoal = (value) => {
      const input = Number(value);
      if (!Number.isFinite(input) || input <= 0) return String(GOAL_STEPS[0]);
      return String(
        GOAL_STEPS.reduce((best, step) =>
          Math.abs(step - input) < Math.abs(best - input) ? step : best
        )
      );
    };
    const goal = add(basics, '全书目标字数', 'targetWords', 'select');
    options(
      goal,
      GOAL_STEPS.map((step) => [String(step), `${step / 10000} 万字`]),
      nearestGoal(restored?.values?.targetWords ?? topic.targetWords)
    );
    const volumes = add(
      basics,
      '目标卷数',
      'targetVolumes',
      'input',
      String(topic.targetVolumes ?? 3)
    );
    volumes.type = 'number';
    volumes.min = '1';
    volumes.max = '1000';
    volumes.step = '1';
    // 档位只定基准，实际成书总量在 ±20% 内浮动。
    const goalHint = e('p', 'wr-hint');
    d.body.append(goalHint);
    const renderGoalHint = () => {
      const target = Number(goal.value);
      const lower =
        activeTrack === 'classic' && target === 1000000
          ? 100
          : Math.floor((target * 0.8) / 10000);
      const upper = Math.ceil((target * 1.2) / 10000);
      const trackNote =
        activeTrack === 'classic'
          ? '经典长篇硬保底 ≥100 万字，'
          : '改编中长篇聚焦紧凑强钩子，';
      goalHint.textContent = `${trackNote}目标 ${target / 10000} 万字是规划基准：成书总量会在 ${lower}—${upper} 万字之间调整（不超出 ±20%）。每卷写到哪里以你确认的卷纲为准，不按总字数平均分配章节。`;
    };
    const adaptExtras = e('div', 'wr-grid two lf-adapt-extras');
    const sceneScale = add(adaptExtras, '场景制作规模倾向（可选）', 'sceneScale', 'select');
    options(sceneScale, SCENE_SCALES, restored?.values?.sceneScale || '');
    const visualStyle = add(adaptExtras, '画面气质倾向（可选）', 'visualStyle', 'select');
    options(visualStyle, VISUAL_STYLES, restored?.values?.visualStyle || '');
    d.body.append(adaptExtras);
    const applyTrack = (next, adjustDefaults = false) => {
      activeTrack = next === 'classic' ? 'classic' : 'adapt';
      trackInput.value = activeTrack;
      btnAdapt.classList.toggle('is-active', activeTrack === 'adapt');
      btnClassic.classList.toggle('is-active', activeTrack === 'classic');
      btnAdapt.setAttribute('aria-pressed', String(activeTrack === 'adapt'));
      btnClassic.setAttribute('aria-pressed', String(activeTrack === 'classic'));
      adaptExtras.hidden = activeTrack !== 'adapt';
      if (adjustDefaults) {
        if (activeTrack === 'classic' && Number(goal.value) < 1000000) {
          goal.value = '1500000';
          volumes.value = '6';
        } else if (activeTrack === 'adapt' && Number(goal.value) > 700000) {
          goal.value = '500000';
          volumes.value = '3';
        }
        goal.dispatchEvent(new Event('change', { bubbles: true }));
      }
      renderGoalHint();
    };
    btnAdapt.addEventListener('click', () => applyTrack('adapt', true));
    btnClassic.addEventListener('click', () => applyTrack('classic', true));
    goal.onchange = renderGoalHint;
    applyTrack(activeTrack, false);
    d.body.append(
      e(
        'p',
        'wr-hint',
        '每次交回一章正文，阅读并确认采用后再继续下一章。章纲可以提前安排最多三章，不等于授权一次写完。'
      )
    );
    const chapterLength = e('p', 'wr-hint');
    d.body.append(chapterLength);
    function marketChanged(reset) {
      const id = market.value === '印尼';
      goal.parentNode.querySelector('.wr-field-label').textContent = id
        ? '全书目标词数（kata）'
        : '全书目标字数';
      localeBox.dataset.longformMarket = id ? 'ID' : 'CN';
      localeSummary.textContent = id
        ? '本书使用印尼本地化创作方法，内容为印尼语，按 kata 词数计量。'
        : '本书使用中国小说创作方法，内容为中文，按有效正文字符计量。';
      if (reset && !perspectiveChosen) pov.value = id ? '按故事与市场决定' : '第三人称限知';
      chapterLength.textContent = id
        ? '每章篇幅由长篇工作流固定执行：1,000—1,500 kata，无需在此设置。'
        : '每章篇幅由长篇工作流固定执行：2,000—3,500 个有效正文字符，无需在此设置。章名与空白不计，逐章检查后交你确认。';
    }
    market.onchange = () => marketChanged(true);
    marketChanged(false);
    const modelBox = e('section', 'lf-models');
    const modelHead = e('div', 'lf-models-head');
    const modelTitleWrap = e('div', 'lf-models-title');
    modelTitleWrap.append(
      e('h3', '', '执笔与副编辑设置'),
      e('small', 'wr-hint lf-chief-badge', '墨生固定执笔（模型已在全局设置锁定）')
    );
    const modelActions = e('div', 'lf-models-actions');
    modelHead.append(modelTitleWrap, modelActions);
    modelBox.append(modelHead);
    d.body.append(modelBox);
    const count = add(modelBox, '编辑人数', 'editorCount', 'select');
    options(
      count,
      [
        ['1', '1 位 · 仅墨生执笔与自审'],
        ['2', '2 位 · 墨生 + 1 位副编独立审读'],
        ['3', '3 位 · 墨生 + 2 位副编交叉审读']
      ],
      restored?.values?.editorCount || '1'
    );
    count.parentNode.hidden = true;
    const subRow = e('div', 'lf-sub-editor-row');
    const subLabel = e('div', 'lf-sub-editor-label');
    subLabel.append(
      e('strong', '', '是否添加副编辑'),
      e('small', 'wr-hint', '默认仅由墨生执笔；开启后可添加 1–2 位独立审读副编。')
    );
    const subToggle = e('div', 'lf-seg-toggle');
    const subNoBtn = e('button', 'lf-seg-btn', '否');
    const subYesBtn = e('button', 'lf-seg-btn', '是');
    subNoBtn.type = subYesBtn.type = 'button';
    subNoBtn.dataset.subEditorToggle = 'no';
    subYesBtn.dataset.subEditorToggle = 'yes';
    subToggle.append(subNoBtn, subYesBtn);
    subRow.append(subLabel, subToggle);
    const subCountWrap = e('div', 'lf-sub-count-row');
    const subOneBtn = e('button', 'lf-seg-btn', '1 位副编 · 独立审读');
    const subTwoBtn = e('button', 'lf-seg-btn', '2 位副编 · 交叉审读');
    subOneBtn.type = subTwoBtn.type = 'button';
    subOneBtn.dataset.subEditorCount = '1';
    subTwoBtn.dataset.subEditorCount = '2';
    subCountWrap.append(subOneBtn, subTwoBtn);
    const seats = e('div', 'wr-editor-seats'),
      modelHint = e('p', 'wr-hint');
    modelBox.append(subRow, subCountWrap, seats, modelHint);
    const capture = () => ({
      version: 2,
      kind: 'long',
      values: {
        ...Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value])),
        requirements: carriedRequirements
      },
      advancedOpen: false,
      seatChoices: choices.slice(),
      requestId,
      fingerprint
    });
    d.getDraft = capture;
    const craftUpgrade = global.SJWritingCraft?.mountCreationUpgradeBox?.(d.body, {
      kind: 'long'
    });
    const tools = e('section', 'lf-library-tools');
    tools.append(
      e('h3', '', '长篇资料工具'),
      e(
        'p',
        'wr-hint',
        '资产库存放可复用的场景卡、故事卡；拆书库存放整本书的章节、模块拆解和报告。两者都可以从左侧导航单独打开。'
      )
    );
    const toolActions = e('div', 'lf-library-actions');
    for (const [label, target] of [
      ['打开资产库', 'assets'],
      ['打开拆书库', 'dissections']
    ]) {
      const action = button(label, () => {
        if (busy || loading || d.closed) return;
        leaving = true;
        ctx.page?.onPreserve?.(capture());
        d.close();
        void navigate(target);
      });
      toolActions.append(action);
    }
    tools.append(toolActions);
    d.body.append(tools);
    if (ctx.page?.keepDraft) ctx.page.onPreserve?.(capture());
    if (ctx.page) {
      const preserve = () => ctx.page.onPreserve?.(capture());
      d.form.addEventListener('input', preserve);
      d.form.addEventListener('change', preserve);
    }
    function syncSubEditorUI() {
      const total = Number(count.value) || 1;
      const enabled = total > 1;
      subNoBtn.classList.toggle('is-active', !enabled);
      subYesBtn.classList.toggle('is-active', enabled);
      subNoBtn.setAttribute('aria-pressed', String(!enabled));
      subYesBtn.setAttribute('aria-pressed', String(enabled));
      subCountWrap.hidden = !enabled;
      subOneBtn.classList.toggle('is-active', total === 2);
      subTwoBtn.classList.toggle('is-active', total === 3);
      subOneBtn.setAttribute('aria-pressed', String(total === 2));
      subTwoBtn.setAttribute('aria-pressed', String(total === 3));
    }
    function renderModels() {
      const used = new Set(choices.filter(Boolean));
      const total = Number(count.value) || 1;
      seats.replaceChildren();
      for (let index = 0; index < total; index++) {
        if (choices[index] === undefined && providers.length) {
          const chosen =
            index === 0 ? preferredWritingChief(providers, defaultProvider, used, writer) : null;
          choices[index] =
            chosen?.id ||
            providers.find((p) => !used.has(p.id) && p.lastTest?.ok !== false)?.id ||
            '';
          if (choices[index]) used.add(choices[index]);
        }
        const select = field(
          seats,
          index === 0 ? '主编 · 墨生固定执笔' : '副编 ' + index + ' · 独立审读',
          'editor-' + index,
          'select'
        );
        options(
          select,
          [
            ['', index === 0 ? '选择本机文字模型' : '选择独立审读模型'],
            ...providers.map((p) => [
              p.id,
              providerLabel(p) + (p.lastTest?.ok === false ? ' · 上次连接失败' : '')
            ])
          ],
          choices[index] || ''
        );
        select.onchange = () => {
          choices[index] = select.value;
          const badge = modelBox.querySelector('.lf-chief-badge');
          const prov = providers.find((p) => p.id === choices[0]);
          if (badge && index === 0) {
            badge.textContent = prov
              ? `墨生固定执笔：${providerLabel(prov)}（全局设置已锁定）`
              : '墨生固定执笔（请先在全局设置配置文字模型）';
          }
        };
        if (index === 0) select.parentNode.hidden = true;
      }
      const chiefBadge = modelBox.querySelector('.lf-chief-badge');
      const chiefProv = providers.find((p) => p.id === choices[0]);
      if (chiefBadge) {
        chiefBadge.textContent = chiefProv
          ? `墨生固定执笔：${providerLabel(chiefProv)}（全局设置已锁定）`
          : '墨生固定执笔（请先在全局设置配置文字模型）';
      }
      syncSubEditorUI();
      modelHint.textContent = providers.length
        ? (total === 1
            ? '仅由墨生执笔并完成内置静默合规与去 AI 味自检，算力消耗最低。'
            : total === 2
              ? '墨生执笔成稿 → 副编 1 独立审读挑刺 → 墨生统一修稿收口。'
              : '墨生执笔成稿 → 双副编交叉独立审读 → 墨生裁决并统稿。') +
          ' 方案和章节仍需你阅读确认。'
        : '还没有配置文字模型。可以先保留当前填写，去设置中添加。';
    }
    subNoBtn.addEventListener('click', () => {
      count.value = '1';
      renderModels();
      ctx.page?.onPreserve?.(capture());
    });
    subYesBtn.addEventListener('click', () => {
      if (Number(count.value) <= 1) count.value = '2';
      renderModels();
      ctx.page?.onPreserve?.(capture());
    });
    subOneBtn.addEventListener('click', () => {
      count.value = '2';
      renderModels();
      ctx.page?.onPreserve?.(capture());
    });
    subTwoBtn.addEventListener('click', () => {
      count.value = '3';
      renderModels();
      ctx.page?.onPreserve?.(capture());
    });
    count.onchange = renderModels;
    const configure = ctx.onConfigureModels || h.onConfigureModels;
    const config = button('去配置文字模型（保留填写）', async () => {
      if (busy || loading || d.closed) return;
      const draft = capture();
      leaving = true;
      d.close();
      try {
        await configure({ kind: 'long', draft });
      } catch (error) {
        h.onError?.(error);
        if (ctx.topicOwner?.() === false) return;
        const next = await openStart({ ...ctx, draft }, h);
        next.feedback.textContent = error.message;
      }
    });
    config.hidden = typeof configure !== 'function';
    const refresh = button('刷新模型列表', () => void loadModels()),
      submit = button('保存长篇项目', () => void start(), true);
    submit.dataset.longformStart = 'true';
    refresh.dataset.wrRefreshModels = 'true';
    submit.disabled = true;
    modelActions.append(config, refresh);
    d.footer.append(submit);
    const submitHint = e('p', 'wr-hint');
    d.footer.prepend(submitHint);
    d.onClose(() => {
      if (!d.suspended && !created && !leaving) {
        ctx.onDiscardDraft?.();
        ctx.page?.onCancel?.();
      }
    });
    async function loadModels() {
      if (loading || busy || d.closed) return;
      loading = true;
      submit.disabled = refresh.disabled = true;
      try {
        const result = await command('assistant.providers.list', {});
        if (d.closed) return;
        providers = Array.isArray(result) ? result : result.providers || [];
        writer = result.roles?.writer || '';
        defaultProvider = result.defaultProviderId || providers.find((p) => p.isDefault)?.id || '';
        renderModels();
      } catch (error) {
        err(error);
      } finally {
        loading = false;
        if (!d.closed) {
          refresh.disabled = false;
          submit.disabled = false;
          submitHint.textContent = providers.length
            ? '保存后进入工作台，由你点击开始立项。'
            : '还需配置文字模型。可点击上方「去配置文字模型（保留填写）」，填写内容不会丢失。';
        }
      }
    }
    async function start() {
      if (busy || loading || d.closed) return;
      let args;
      try {
        if (!name.value.trim() || !idea.value.trim()) throw Error('请填写书名和故事前提。');
        if (!providers.length) throw Error('请先配置文字模型，再保存长篇项目。当前填写已保留。');
        const targetWords = Number(goal.value),
          targetVolumes = Number(volumes.value),
          indonesian = market.value === '印尼',
          [minWords, maxWords] = CHAPTER_LENGTH[indonesian ? 'ID' : 'CN'],
          editors = choices
            .slice(0, Number(count.value))
            .map((providerId, index) => ({ role: index ? 'deputy' : 'chief', providerId }));
        if (
          !Number.isInteger(targetWords) ||
          targetWords < 20000 ||
          targetWords > 20000000 ||
          !Number.isInteger(targetVolumes) ||
          targetVolumes < 1 ||
          targetVolumes > 1000
        )
          throw Error('请填写有效的全书目标字数和卷数。');
        if (
          editors.length !== Number(count.value) ||
          editors.some((v) => !providers.some((p) => p.id === v.providerId)) ||
          new Set(editors.map((v) => v.providerId)).size !== editors.length
        )
          throw Error('请为每位编辑选择不同的已配置模型；单模型请选择 1 位。');
        args = {
          kind: 'long',
          ...(ctx.assistantHandoffId ? { assistantHandoffId: ctx.assistantHandoffId } : {}),
          name: name.value.trim(),
          idea: idea.value.trim(),
          lane: lane.value,
          stance: theme.value.trim(),
          track: activeTrack,
          ...(theme.value.trim() ? { spiritualKernel: theme.value.trim() } : {}),
          ...(activeTrack === 'adapt' && sceneScale.value ? { sceneScale: sceneScale.value } : {}),
          ...(activeTrack === 'adapt' && visualStyle.value
            ? { visualStyle: visualStyle.value }
            : {}),
          ...(Number(count.value) > 1
            ? { subEditorEnabled: true, subEditorCount: Number(count.value) - 1 }
            : {}),
          narrativeMode: pov.value,
          editingArchetype: structure.value,
          market: market.value,
          targetMarket: indonesian ? 'ID' : 'CN',
          textLanguage: indonesian ? 'id' : 'zh',
          countUnit: indonesian ? 'words' : 'characters',
          targetWords,
          targetVolumes,
          minWords,
          maxWords,
          chaptersPerRun: 1,
          editors,
          requirements: [
            carriedRequirements,
            structure.value
              ? '叙事结构：' + archetypes.find((v) => v[0] === structure.value)[1]
              : '',
            craftUpgrade?.getSelectedDirectives?.() || ''
          ]
            .filter(Boolean)
            .join('\n'),
          approvalMode: 'required'
        };
        if (!['none', 'auto'].includes(researchMode.value)) throw Error('请选择素材准备方式。');
        args.research = { mode: researchMode.value };
      } catch (error) {
        err(error);
        return;
      }
      const signature = JSON.stringify(args);
      if (signature !== fingerprint) {
        fingerprint = signature;
        requestId = global.crypto.randomUUID();
      }
      args.requestId = requestId;
      busy = true;
      d.lock(true);
      note('正在保存长篇项目…');
      try {
        ctx.page?.onPreserve?.(capture());
        await ctx.onBeforeStart?.();
        if (d.closed || ctx.topicOwner?.() === false) return;
        const result = await command('longform.prepare', args);
        if (d.closed) return;
        created = true;
        await ctx.onCreated?.(result);
        d.lock(false);
        d.close();
      } catch (error) {
        err(error);
      } finally {
        busy = false;
        if (!d.closed) d.lock(false);
      }
    }
    await loadModels();
    return d;
  }
  global.SJLongformUI = {
    isLongform,
    openStart,
    progress,
    titles,
    materialSteps,
    materialLabels,
    topicChoices: { lanes, archetypes }
  };
})(window);
