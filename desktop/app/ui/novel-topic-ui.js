(function (global) {
  'use strict';

  const schema = 'reignix.topic-candidates.v1';
  const directions = {
    short: { name: '中短篇选题', hint: '8千–3万字', glyph: '✦' },
    long: { name: '长篇选题', hint: '经典 / 改编长篇', glyph: '▤' }
  };
  const lengths = {
    short: { label: '短篇 · 8,000–15,000 字', min: 8000, max: 15000 },
    medium: { label: '中短篇 · 15,001–30,000 字', min: 15001, max: 30000 }
  };
  const filters = [
    ['all', '全部篇幅'],
    ['short', '短篇 · 8k–1.5w'],
    ['medium', '中短篇 · 1.5w–3w']
  ];
  const topicCount = 7;
  const currentAccount = () => global.SJAccess?.accountId?.() || null;
  const byAccount = new WeakMap();
  let assistantSessionEpoch = 0;
  const cleanText = (value, limit) =>
    typeof value === 'string' && value.trim().length <= limit ? value.trim() : '';

  function longPlan(value = {}) {
    const choices = global.SJLongformUI.topicChoices;
    const structure = choices.archetypes.find(
      ([id, label]) => id === value.editingArchetype || label === value.editingArchetype
    );
    const targetWords = Number.isInteger(value.targetWords) ? value.targetWords : 0;
    const targetVolumes = Number.isInteger(value.targetVolumes) ? value.targetVolumes : 0;
    return {
      lane: cleanText(value.lane, 100),
      stance: cleanText(value.stance, 300),
      editingArchetype: structure ? structure[0] : cleanText(value.editingArchetype, 100),
      targetWords:
        targetWords >= 20000 && targetWords <= 20000000 && targetWords % 10000 === 0
          ? targetWords
          : 5000000,
      targetVolumes: targetVolumes >= 1 && targetVolumes <= 1000 ? targetVolumes : 8
    };
  }

  const nonWhitespaceLen = (value) => String(value || '').replace(/\s+/g, '').length;
  const QUICK_PROMPTS = Object.freeze({
    short: [
      '女频现实情感，强反转不原谅，正能量结局',
      '年代老手艺传承，真本事打脸反杀偏心亲戚',
      '银发清醒反击，儿女算计拆迁款被依法反制',
      '民间奇闻微悬疑，普通人凭细心破局救人'
    ],
    long: [
      '女频年代实业创业，150万字六卷慢热成长',
      '改编向 50 万字紧凑悬疑破局，高钩子强画面感',
      '男频凡人诡修仙，200万字严谨世界观与资源账本',
      '古风女画师入官办探案，70万字单元奇案串主线'
    ]
  });

  function formatExecutionCardMarkdown(item, mode) {
    const lines = [`# 《${item.title}》选题执行卡`, ''];
    lines.push(`- 方向：${mode === 'long' ? '长篇立项' : lengths[item.length]?.label || '中短篇'}`);
    if (item.spiritualKernel) lines.push(`- 精神内核：${item.spiritualKernel}`);
    lines.push(`- 故事种子字数：${nonWhitespaceLen(item.seed)} 字（不含空白）`, '');
    lines.push('## 完整故事种子', '', item.seed, '');
    if (item.rationale) lines.push('## 展开思路', '', item.rationale, '');
    const card = item.executionCard;
    if (card) {
      lines.push('## 01 爆款定位、标签与反同质化微创新', '');
      if (card.tags?.length) lines.push(`标签：${card.tags.join(' / ')}`, '');
      if (card.positioning) lines.push(card.positioning, '');
      if (card.characters?.length) {
        lines.push('## 02 核心人物与私心账本', '');
        for (const c of card.characters)
          lines.push(`- **${c.name || '角色'}**（${c.role || '核心'}）：${c.note || ''}`);
        lines.push('');
      }
      if (card.gears?.length) {
        lines.push(`## 03 ${mode === 'long' ? '分阶段升级与主线总账' : '多重算计齿轮'}`, '');
        card.gears.forEach((g, idx) => lines.push(`${idx + 1}. ${g}`));
        lines.push('');
      }
      if (card.chapters?.length) {
        lines.push(`## 04 ${mode === 'long' ? '分卷因果推进与卷末落点' : '逐章因果推进与落点'}`, '');
        for (const ch of card.chapters) lines.push(`- **${ch.ch || '章节'}**：${ch.text || ''}`);
        lines.push('');
      }
      if (card.ledger?.length) {
        lines.push('## 05 物理/金钱/时间线铁账与合规护栏', '');
        for (const l of card.ledger) lines.push(`- ${l}`);
        lines.push('');
      }
    }
    if (item.evidence?.length) {
      lines.push('## 市场情报依据', '');
      for (const e of item.evidence) lines.push(`- ${e}`);
    }
    return lines.join('\n');
  }

  function makeCandidate(value, mode) {
    if (!value || typeof value !== 'object') return null;
    const title = cleanText(value.title, 120);
    const seed = cleanText(value.seed, mode === 'long' ? 20000 : 40002);
    if (!title || !seed) return null;
    if (
      mode === 'short' &&
      (typeof value.length !== 'string' || !Object.hasOwn(lengths, value.length))
    )
      return null;
    const executionCard =
      value.executionCard && typeof value.executionCard === 'object'
        ? value.executionCard
        : value.card && typeof value.card === 'object'
          ? value.card
          : null;
    return {
      title,
      seed,
      length: value.length,
      rationale: cleanText(value.rationale, 1200),
      ...(cleanText(value.spiritualKernel, 80)
        ? { spiritualKernel: cleanText(value.spiritualKernel, 80) }
        : {}),
      ...(Array.isArray(value.categories) && value.categories.length
        ? { categories: value.categories.slice(0, 2).map((c) => cleanText(c, 40)).filter(Boolean) }
        : {}),
      ...(Array.isArray(value.tags) && value.tags.length
        ? { tags: value.tags.slice(0, 12).map((t) => cleanText(t, 40)).filter(Boolean) }
        : {}),
      ...(executionCard ? { executionCard } : {}),
      evidence: Array.isArray(value.evidence)
        ? value.evidence
            .slice(0, 8)
            .map((entry) => cleanText(entry, 500))
            .filter(Boolean)
        : [],
      ...(mode === 'long'
        ? {
            plan: {
              ...longPlan(value),
              ...(['classic', 'adapt'].includes(value.track || value.plan?.track)
                ? { track: value.track || value.plan?.track }
                : {})
            }
          }
        : {})
    };
  }

  function readBatch(content, mode) {
    if (typeof content !== 'string') return [];
    const raw = content.match(/```(?:json)?[^\S\n]*\n([\s\S]*?)\n\s*```/i)?.[1] || content;
    let batch;
    try {
      batch = JSON.parse(raw);
    } catch {
      return [];
    }
    if (batch?.schema !== schema || batch.mode !== mode || !Array.isArray(batch.candidates))
      return [];
    return batch.candidates
      .slice(0, 8)
      .map((item) => makeCandidate(item, mode))
      .filter(Boolean);
  }

  function suggestion(mode, length) {
    const short = mode === 'short';
    const outline = short
      ? '每个故事种子写出开场冲突、主角选择、情绪递进与结局收束。'
      : '每个故事种子写出开篇事件、主角目标、世界规则、长线动力和后续升级空间。';
    const extra = short
      ? `"length":${JSON.stringify(length === 'all' ? 'short' : length)},`
      : '"lane":"","stance":"","editingArchetype":"","targetWords":5000000,"targetVolumes":8,';
    const scopeRule =
      short && length === 'all'
        ? '短篇用 short（8000–15000 字），中短篇用 medium（15001–30000 字）。'
        : short
          ? `篇幅统一使用 ${length}（${lengths[length].label}）。`
          : '题材和剪辑原型无法确定时留空，主题锚定最多 300 字，目标字数用实际字数填写，例如 500 万字写成 5000000。';
    return [
      `请给我 3 套原创${directions[mode].name}方案。先给候选，我会自己选择是否新建作品。`,
      outline,
      scopeRule,
      '本轮只输出方案，不执行工具，不读写作品，不创建项目。',
      '没有提供真实榜单资料时，evidence 留空。若我提供了材料，只列出实际收到的来源线索，不猜测名次、日期或链接。',
      '按以下 JSON 格式返回，可用一个 json 代码块。每项都要提供完整 seed，换行使用 JSON 转义。',
      `{"schema":"${schema}","mode":"${mode}","candidates":[{"title":"","seed":"",${extra}"rationale":"","evidence":[]}]}`
    ].join('\n');
  }

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function action(label, onClick, className = '') {
    const node = element('button', className, label);
    node.type = 'button';
    node.addEventListener('click', onClick);
    return node;
  }

  function expandable(label, content) {
    const details = element('details', 'novel-topic-details');
    details.append(element('summary', '', label), content);
    return details;
  }

  function renderExecutionCardPane(item, mode) {
    const pane = element('section', 'nt-exec-pane');
    const card = item.executionCard;
    if (card) {
      const addSection = (num, title) => {
        const sec = element('div', 'nt-exec-sec');
        const h = element('div', 'nt-exec-sec-head');
        h.append(element('span', 'nt-exec-num', num), element('strong', '', title));
        sec.append(h);
        pane.append(sec);
        return sec;
      };
      if (card.positioning || card.tags?.length) {
        const s1 = addSection('01', '爆款定位、标签与反同质化微创新');
        if (card.tags?.length) {
          const row = element('div', 'nt-exec-tags');
          for (const t of card.tags) row.append(element('span', 'nt-exec-tag', t));
          s1.append(row);
        }
        if (card.positioning) s1.append(element('p', '', card.positioning));
      }
      if (card.characters?.length) {
        const s2 = addSection('02', '核心人物与私心账本');
        const grid = element('div', 'nt-exec-chars');
        for (const c of card.characters) {
          const box = element('div', 'nt-exec-char');
          const top = element('div', 'nt-exec-char-top');
          top.append(element('strong', '', c.name || '角色'));
          if (c.role) top.append(element('small', '', c.role));
          box.append(top);
          if (c.note) box.append(element('p', '', c.note));
          grid.append(box);
        }
        s2.append(grid);
      }
      if (card.gears?.length) {
        const s3 = addSection('03', mode === 'long' ? '分阶段升级与主线总账' : '多重算计齿轮');
        const ul = element('ul', 'nt-exec-list');
        for (const g of card.gears) ul.append(element('li', '', g));
        s3.append(ul);
      }
      if (card.chapters?.length) {
        const s4 = addSection('04', mode === 'long' ? '分卷因果推进与卷末落点' : '逐章因果推进与落点');
        const list = element('div', 'nt-exec-chapters');
        for (const ch of card.chapters) {
          const row = element('div', 'nt-exec-ch-row');
          row.append(element('strong', '', ch.ch || '阶段'), element('span', '', ch.text || ''));
          list.append(row);
        }
        s4.append(list);
      }
      if (card.ledger?.length) {
        const s5 = addSection('05', '物理/金钱/时间线铁账与合规护栏');
        const ul = element('ul', 'nt-exec-list');
        for (const l of card.ledger) ul.append(element('li', '', l));
        s5.append(ul);
      }
    } else {
      const fallback = element('div', 'nt-exec-sec');
      const h = element('div', 'nt-exec-sec-head');
      h.append(
        element('span', 'nt-exec-num', '卡'),
        element('strong', '', mode === 'long' ? '长篇立项参数与展开思路' : '展开思路与立意亮点')
      );
      fallback.append(h);
      if (item.rationale) fallback.append(element('p', '', item.rationale));
      else fallback.append(element('p', 'muted', '新生成的 7 套选题将自动附带完整五维实战执行卡。'));
      pane.append(fallback);
    }
    return pane;
  }

  function candidateCard(item, mode, openWriting, { active = true, onDiscuss } = {}) {
    const market = directMarketWriting(mode, item);
    const card = element(
      'article',
      'novel-topic-card nt-editorial-card' + (active ? ' is-active' : '')
    );
    const seedChars = nonWhitespaceLen(item.seed);
    const inTargetBand = seedChars >= 700 && seedChars <= 1000;
    const length = item.bodyTargetWords
      ? `正文目标 ${item.bodyTargetWords.toLocaleString('zh-CN')} 字`
      : lengths[item.length]?.label;
    const trackLabel =
      mode === 'long'
        ? item.plan?.track === 'classic' || (item.plan?.targetWords || 0) >= 1000000
          ? `经典长篇 · ${((item.plan?.targetWords || 1500000) / 10000).toLocaleString('zh-CN')} 万字`
          : `改编中长篇 · ${((item.plan?.targetWords || 500000) / 10000).toLocaleString('zh-CN')} 万字`
        : length;
    const originLabel =
      item.origin === 'operator' || item.origin === 'assistant_market'
        ? '墨生全链生成'
        : item.origin === 'generated'
          ? '本机保存的选题'
          : item.origin === 'assistant'
            ? '创作助手候选'
            : '手动录入';
    const topBar = element('header', 'nt-card-head');
    const metaRow = element('div', 'nt-card-meta');
    metaRow.append(
      element('small', 'novel-topic-badge nt-badge-len', trackLabel),
      element(
        'small',
        'novel-topic-badge nt-seed-meter' + (inTargetBand ? ' is-ok' : ''),
        `故事种子 ${seedChars} 字`
      ),
      element('small', 'novel-topic-badge nt-badge-origin', originLabel)
    );
    if (item.spiritualKernel)
      metaRow.append(element('small', 'novel-topic-badge nt-kernel-pill', item.spiritualKernel));
    const titleWrap = element('div', 'nt-card-title-wrap');
    titleWrap.append(metaRow, element('h3', 'nt-card-title', item.title));
    const primaryBtn = action(
      mode === 'long'
        ? '✦ 完整带入长篇立项 →'
        : market
          ? '✦ 选这套，让墨生开写 →'
          : '✦ 带入短篇并补充参考文 →',
      openWriting,
      'novel-topic-primary'
    );
    topBar.append(titleWrap, primaryBtn);
    card.append(topBar);

    const spread = element('div', 'nt-editorial-spread');
    const seedCol = element('section', 'nt-seed-pane');
    const seedArticle = element('div', 'novel-topic-seed nt-seed-article');
    const paragraphs = String(item.seed || '')
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (paragraphs.length > 1) {
      for (const para of paragraphs) seedArticle.append(element('p', '', para));
    } else {
      seedArticle.textContent = item.seed;
    }
    const seedDetails = expandable(
      `完整故事种子 · 共 ${seedChars} 字（不含空白 · 700–1000 字标尺）`,
      seedArticle
    );
    seedDetails.classList.add('nt-seed-details');
    seedDetails.open = true;
    seedCol.append(seedDetails);
    if (item.rationale) {
      const rationale = element('div', 'novel-topic-rationale');
      rationale.append(
        element('strong', '', mode === 'long' ? '长线怎么走' : '这个题怎么展开'),
        element('p', '', item.rationale)
      );
      seedCol.append(rationale);
    }

    const rightCol = renderExecutionCardPane(item, mode);
    if (item.plan) {
      const planning = element('dl', 'novel-topic-plan');
      const structure = global.SJLongformUI.topicChoices.archetypes.find(
        ([id]) => id === item.plan.editingArchetype
      );
      for (const [label, value] of [
        ['题材', item.plan.lane || '待选'],
        ['主题锚定', item.plan.stance || '待填写'],
        ['剪辑原型', structure?.[1] || item.plan.editingArchetype || '按题材与故事推荐'],
        ['目标字数', `${(item.plan.targetWords / 10000).toLocaleString('zh-CN')} 万字`],
        ['目标卷数', `${item.plan.targetVolumes} 卷`]
      ]) {
        const cell = element('div');
        cell.append(element('dt', '', label), element('dd', '', value));
        planning.append(cell);
      }
      rightCol.append(planning);
    }
    if (item.evidence.length) {
      const list = element('ul');
      for (const entry of item.evidence) list.append(element('li', '', entry));
      rightCol.append(
        expandable(
          `${item.evidence.length} 条市场依据${item.evidenceVerified ? '' : ' · 待核验'}`,
          list
        )
      );
    }
    spread.append(seedCol, rightCol);
    card.append(spread);

    const footer = element('footer', 'novel-topic-card-footer');
    const footerInfo = element('div', 'nt-footer-info');
    footerInfo.append(
      element(
        'small',
        'muted',
        mode === 'short'
          ? market
            ? '左栏读完整故事种子，右栏核对五维实战执行卡；墨生将按本套方案与阿探调研直接写作。'
            : '左栏读完整故事种子，右栏核对执行卡；若跳过选题直写，仍需至少 500 字参考风格。'
          : '左栏读完整故事种子，右栏核对五维执行卡与分卷参数；选中后自动带入中长篇立项台。'
      )
    );
    const footerActions = element('div', 'nt-card-head-actions');
    const copyBtn = action('复制执行卡', () => {
      const md = formatExecutionCardMarkdown(item, mode);
      try {
        navigator.clipboard?.writeText?.(md);
        copyBtn.textContent = '已复制 ✓';
        setTimeout(() => {
          copyBtn.textContent = '复制执行卡';
        }, 1600);
      } catch {}
    });
    footerActions.append(copyBtn);
    if (typeof onDiscuss === 'function') {
      const discussBtn = action('发给墨生微调', () => onDiscuss(item));
      footerActions.append(discussBtn);
    }
    const confirmBtn = action(
      mode === 'long' ? '确认并带入长篇立项 →' : '确认并带入创作台 →',
      openWriting,
      'novel-topic-primary nt-footer-cta'
    );
    footerActions.append(confirmBtn);
    footer.append(footerInfo, footerActions);
    card.append(footer);
    return card;
  }

  function directMarketWriting(mode, item) {
    return mode === 'short' && item.jobId && item.id && item.evidenceVerified &&
      ['assistant_market', 'operator', 'generated'].includes(item.origin);
  }

  function marketReviewPanel(review, { navigate, choose }) {
    const panel = element('section', 'novel-topic-market-review');
    panel.dataset.marketReview = 'true';
    const heading = element('div', 'novel-topic-market-heading');
    const restricted = review.coverage?.some((stage) =>
      ['partial', 'failed', 'skipped'].includes(stage.status)
    );
    heading.append(
      element('h2', '', '本轮市场推荐'),
      element(
        'small',
        'muted',
        `${review.date} · ${restricted ? '部分来源受限' : '调研完成'}，等你选择`
      )
    );
    const boards = element('div', 'novel-topic-actions');
    const boardLinks =
      review.mode === 'media'
        ? [['novel-rankings', '看小说榜单']]
        : [
            ['novel-rankings', '看小说榜单'],
            ['hot-rankings', '看自媒体榜单']
          ];
    for (const [route, label] of boardLinks)
      boards.append(action(label, () => void navigate(route)));
    heading.append(boards);
    panel.append(heading);
    if (review.coverage?.length) {
      const scope = element('ul');
      const labels = { done: '已取得', partial: '部分取得', failed: '未取得', skipped: '未查询' };
      for (const stage of review.coverage) {
        const summary = [stage.name, `读取 ${stage.count} 条`];
        if (Number.isInteger(stage.usableCount)) summary.push(`可用于分析 ${stage.usableCount} 条`);
        summary.push(labels[stage.status] || '未核实');
        const row = element('li', '', summary.join(' · '));
        for (const source of stage.sources) {
          if (source.sourceKind !== 'novelcatch') continue;
          const label = !source.count
            ? '本轮未取得'
            : [
                `${source.count} 条`,
                source.sourceUpdatedAt
                  ? `数据日 ${new Date(source.sourceUpdatedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}`
                  : '数据日未提供'
              ].join(' · ');
          row.append(element('p', '', `NovelCatch · ${label}`));
        }
        scope.append(row);
      }
      panel.append(expandable('本轮数据范围', scope));
    }
    if (review.analysis?.length) {
      const findings = element('div', 'novel-topic-market-findings');
      for (const item of review.analysis) {
        const finding = element('div', 'novel-topic-rationale');
        finding.append(element('p', '', item.finding));
        if (item.limits) finding.append(element('small', 'muted', item.limits));
        const sources = element('ul');
        for (const entry of item.evidence) sources.append(element('li', '', entry));
        finding.append(sources);
        findings.append(finding);
      }
      const details = expandable('市场分析与依据', findings);
      details.open = true;
      panel.append(details);
    } else {
      panel.append(element('p', 'muted', '本轮没有收到可核对的分析，候选引用和已读数据仍可查看。'));
    }
    const results = element('div', 'novel-topic-results');
    for (const item of review.candidates) {
      if (review.mode === 'media') {
        const card = element('article', 'novel-topic-card');
        card.append(
          element('h3', '', item.title),
          element('p', '', item.premise),
          element('p', '', item.focus)
        );
        const sources = element('ul');
        for (const entry of item.evidence) sources.append(element('li', '', entry));
        card.append(expandable('查看参考条目', sources));
        results.append(card);
        continue;
      }
      const candidate = makeCandidate(
        {
          title: item.title,
          seed: item.premise + '\n' + item.focus,
          length: item.length === 'medium' ? 'medium' : 'short',
          evidence: item.evidence
        },
        review.mode
      );
      if (candidate && review.mode === 'short' && Number.isSafeInteger(review.bodyTargetWords))
        candidate.bodyTargetWords = review.bodyTargetWords;
      if (candidate)
        results.append(
          candidateCard(
            { ...candidate, origin: 'assistant', evidenceVerified: true },
            review.mode,
            () => choose(review.mode, candidate)
          )
        );
    }
    panel.append(results);
    return panel;
  }

  function mount(root, dependencies) {
    const { focusAssistant, beginWriting, fail, command } = dependencies;
    const owner = currentAccount();
    let state = byAccount.get(root);
    if (!state || state.owner !== owner) {
      state = {
        owner,
        mode: 'short',
        filter: 'all',
        batches: { short: [], long: [] },
        drafts: { short: { request: '' }, long: { request: '' } },
        unsavedDrafts: new Set(),
        draftRecovery: {},
        lastScan: null,
        jobs: [],
        active: {},
        hydrated: false
      };
      byAccount.set(root, state);
    }
    const marketReview = dependencies.marketReview;
    const handoff = marketReview?.topicJob;
    let selectedJob = handoff || null;
    let visibleHandoff = handoff;
    const page = element('div', 'novel-topic');
    if (marketReview) state.mode = marketReview.mode;
    root.replaceChildren(page);
    state.resetPage = () => {
      if (page.isConnected) mount(root, dependencies);
    };
    const isCurrent = () => page.isConnected && currentAccount() === owner;
    const status = element('p', 'novel-topic-status');
    status.setAttribute('role', 'status');
    const setStatus = (message) => {
      status.textContent = message;
    };
    const recovery = element('div', 'novel-topic-actions');
    const restore = action('重新读取选题记录', () => mount(root, dependencies));
    restore.dataset.accessView = 'true';
    restore.hidden = true;
    const login = action('登录 / 查看账号', () => {
      if (dependencies.navigate) void dependencies.navigate('membership');
      else document.querySelector('[data-route="membership"]')?.click();
    });
    login.dataset.accessView = 'true';
    login.hidden = !!owner;
    recovery.append(restore, login);
    let importing = false;
    let opening = false;
    let directionEpoch = 0;
    let draftVersion = 0;
    let saveTimer;
    let pollTimer;
    const pollEpochs = { short: 0, long: 0 };
    let restoring = false;
    let generating = false;
    const activeStatuses = ['queued', 'collecting', 'generating'];
    function checkpointRequest(mode) {
      const local = state.draftRecovery[mode];
      if (!isCurrent() || !local || local.blocked) return;
      try {
        local.raw = local.checkpoint.save(local.basis, state.drafts[mode]?.request || '');
      } catch (error) {
        setStatus(error.message);
      }
    }
    function restoreRequest(mode, latest) {
      const checkpoint = global.SJEditorRecovery?.bind({
        kind: 'novel-topic', projectId: 'workspace', slot: mode
      });
      if (!checkpoint) return;
      const local = state.draftRecovery[mode] = { checkpoint, basis: latest, raw: null, blocked: false };
      try {
        const previous = checkpoint.read();
        if (!previous) return;
        if (previous.data === latest) checkpoint.clear(previous.raw);
        else if (previous.basis === latest && typeof previous.data === 'string') {
          local.raw = previous.raw;
          state.drafts[mode] = { request: previous.data };
          state.unsavedDrafts.add(mode);
          setStatus('已恢复本机选题要求。');
        } else {
          local.blocked = true;
          setStatus('保留了先前版本的选题要求，当前要求未被覆盖。');
        }
      } catch (error) {
        local.blocked = true;
        setStatus(error.message);
      }
    }
    const persistDraft = (mode = state.mode, strict = false) => {
      const value = state.drafts[mode]?.request || '',
        local = state.draftRecovery[mode], raw = local?.raw;
      return command('novel.topic.save', { mode, draft: { request: value } })
        .then(() => {
          if (!isCurrent()) return;
          if (local) local.basis = value;
          if (state.drafts[mode]?.request === value) {
            state.unsavedDrafts.delete(mode);
            if (raw) local.checkpoint.clear(raw);
          } else checkpointRequest(mode);
        })
        .catch((error) => {
          if (strict) throw new Error('选题要求未能保存，请检查资料目录后重试。', { cause: error });
          if (isCurrent()) {
            setStatus('选题输入暂未保存，请检查资料目录后重试。');
            fail(error);
          }
        });
    };
    state.flushDraft = async () => {
      clearTimeout(saveTimer);
      for (const mode of state.unsavedDrafts) await persistDraft(mode, true);
    };
    function rememberInput() {
      if (!isCurrent()) return;
      draftVersion++;
      state.drafts[state.mode] = { request: request.value };
      state.unsavedDrafts.add(state.mode);
      checkpointRequest(state.mode);
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (isCurrent()) void persistDraft();
      }, 400);
    }
    function rememberJob(job, { show = true } = {}) {
      state.jobs = [job, ...state.jobs.filter((entry) => entry.id !== job.id)];
      const mode = job.input.mode;
      if (activeStatuses.includes(job.status)) state.active[mode] = job.id;
      else if (state.active[mode] === job.id) delete state.active[mode];
      if (job.status === 'complete' && show) {
        const incoming = job.candidates
          .map((candidate) => ({
            ...makeCandidate({ ...candidate, ...candidate.plan }, mode),
            id: candidate.id,
            jobId: job.id,
            origin: job.origin,
            ...(job.input.bodyTargetWords ? { bodyTargetWords: job.input.bodyTargetWords } : {}),
            evidenceVerified: candidate.evidenceVerified === true,
            evidence: (candidate.evidence || []).map((entry) =>
              typeof entry === 'string'
                ? entry
                : [
                    entry.title,
                    entry.sourceName,
                    entry.fetchedAt ? `采集 ${entry.fetchedAt}` : '',
                    entry.sourceUrl
                  ]
                    .filter(Boolean)
                    .join(' · ')
            )
          }))
          .filter((item) => item.title && item.seed);
        state.batches[mode] = [
          ...incoming,
          ...state.batches[mode].filter(
            (item) =>
              item.jobId !== job.id && (job.origin === 'manual' || item.origin !== job.origin)
          )
        ];
        if (
          mode === 'short' &&
          state.filter !== 'all' &&
          !incoming.some((item) => item.length === state.filter)
        )
          state.filter = 'all';
      }
    }
    function jobMessage(job) {
      if (job.status === 'collecting') return '正在读取本轮市场材料…';
      if (job.status === 'generating' || job.status === 'queued')
        return `正在生成 ${job.input.count || topicCount} 套完整选题方案…`;
      if (job.status === 'complete')
        return `已保存 ${job.candidates.length} 套选题。${job.evidence?.warnings?.join(' ') || ''}`;
      const saved = state.batches[job.input.mode]?.length || 0;
      return `${job.error || '本轮没有完成。'} 本轮已保存 ${job.candidates?.length || 0} 套选题。${saved ? `此前 ${saved} 套候选仍保留。` : '当前没有已保存候选。'}要求已保留，可检查模型后手动重新生成。`;
    }
    async function pollJob(id, mode, epoch = ++pollEpochs[mode]) {
      clearTimeout(pollTimer);
      if (!isCurrent()) return;
      try {
        const job = await command('novel.topic.get', { id });
        if (!isCurrent() || epoch !== pollEpochs[mode]) return;
        rememberJob(job);
        if (state.mode === mode) setStatus(jobMessage(job));
        renderResults();
        if (activeStatuses.includes(job.status))
          pollTimer = setTimeout(() => void pollJob(id, mode, epoch), 900);
      } catch (error) {
        if (isCurrent() && epoch === pollEpochs[mode]) {
          setStatus('暂时无法读取选题进度，历史候选保留。点击“重新读取进度”继续查看。');
          fail(error);
        }
      }
    }
    async function generateTopics() {
      if (!isCurrent() || generating || state.active[state.mode]) return;
      const mode = state.mode;
      selectedJob = null;
      rememberInput();
      clearTimeout(saveTimer);
      generating = true;
      renderResults();
      try {
        await persistDraft(mode);
        if (!isCurrent()) return;
        const draft = state.drafts[mode];
        const available = await command('assistant.providers.list', {});
        if (!isCurrent()) return;
        const models = Array.isArray(available) ? available : available.providers || [];
        if (!models.length)
          throw Error(
            '尚未配置选题使用的文字模型。请点击「配置文字模型」后再生成，选题要求已保存。'
          );
        let scanId;
        setStatus('正在读取公开榜单与近期热点…');
        try {
          const prepared = await command('studio.operator.prepare', {
            mode,
            request: draft.request || '',
            reuseLatest: true
          });
          if (!isCurrent()) return;
          scanId = prepared?.scanId;
          state.lastScan = prepared?.scan || null;
          setStatus(
            prepared?.reused
              ? '已复用最近的扫榜材料，正在生成选题…'
              : `已读取 ${prepared?.scan?.itemCount || 0} 条公开线索，正在生成选题…`
          );
        } catch {
          if (!isCurrent()) return;
          setStatus('公开榜单暂时不可用，将仅按你的要求生成选题…');
        }
        const job = await command('novel.topic.start', {
          mode,
          lengthPreference: state.filter,
          count: topicCount,
          request: draft.request || '',
          ...(scanId ? { scanId } : {})
        });
        if (!isCurrent()) return;
        rememberJob(job);
        if (state.mode === mode) setStatus(jobMessage(job));
        void pollJob(job.id, mode);
      } catch (error) {
        if (isCurrent()) {
          const count = state.batches[mode]?.length || 0;
          setStatus(
            `本轮未能开始，本轮已保存 0 套选题。${count ? `此前 ${count} 套候选仍保留。` : '当前没有已保存候选。'}选题要求已保留。${error.message || '检查模型后可手动重新生成。'}`
          );
          fail(error);
        }
      } finally {
        generating = false;
        if (isCurrent()) renderResults();
      }
    }
    const openWriting = async (mode, item, reviewCurrent = () => true) => {
      const canChoose = () => isCurrent() && reviewCurrent();
      if (opening || !canChoose()) return;
      opening = true;
      try {
        if (directMarketWriting(mode, item)) {
          setStatus('正在把《' + item.title + '》与调研依据交给墨生…');
          const conversation = global.SJAssistantSession?.binding();
          const navigation = global.captureAssistantNavigationContext?.();
          const task = await command('novel.topic.writeShort', {
            jobId: item.jobId, candidateId: item.id, ...(conversation ? { conversation } : {})
          });
          if (!canChoose()) return;
          setStatus('《' + item.title + '》已关联墨生的写作任务。');
          await dependencies.openWritingTask({ projectId: task.projectId, writingRunId: task.id }, navigation);
          return;
        }
        await beginWriting(mode, {
          name: item.title,
          idea: item.seed,
          topicPlan: item.plan || lengths[item.length],
          ...(item.executionCard ? { executionCard: item.executionCard } : {}),
          ...(item.spiritualKernel ? { spiritualKernel: item.spiritualKernel } : {}),
          ...(item.categories?.length ? { categories: item.categories } : {}),
          ...(item.tags?.length ? { tags: item.tags } : {}),
          ...(mode === 'short'
            ? {
                selectedTopic: {
                  jobId: item.jobId || '',
                  candidateId: item.id || '',
                  title: item.title,
                  seed: item.seed,
                  ...(item.executionCard ? { executionCard: item.executionCard } : {})
                }
              }
            : {}),
          ...(item.bodyTargetWords ? { bodyTargetWords: item.bodyTargetWords } : {}),
          isTopicCurrent: canChoose
        });
        if (mode === 'short' && currentAccount() === owner) {
          const reference =
            root.querySelector('[name="referenceContent"]') ||
            document.querySelector('.wr-start-dialog[open] [name="referenceContent"]');
          reference?.focus();
          reference?.scrollIntoView({ block: 'center' });
        }
      } catch (error) {
        if (isCurrent()) {
          if (directMarketWriting(mode, item)) setStatus(error.message || '暂时无法打开这套选题的写作任务。');
          fail(error);
        }
      } finally {
        opening = false;
      }
    };

    async function importCandidates(button) {
      if (importing) return;
      const getBinding = () => global.SJAssistantSession?.binding();
      const binding = getBinding();
      const sessionEpoch = assistantSessionEpoch;
      if (!binding?.sessionId && !binding?.projectId) {
        setStatus('请先在创作助手中发送选题要求，或切换到已有选题结果的会话。');
        return;
      }
      const mode = state.mode;
      const direction = directionEpoch;
      importing = button.disabled = true;
      setStatus('正在读取当前助手会话…');
      try {
        const chat = await command('assistant.chat.get', binding);
        if (!isCurrent()) return;
        if (
          sessionEpoch !== assistantSessionEpoch ||
          JSON.stringify(binding) !== JSON.stringify(getBinding())
        ) {
          setStatus('助手会话已切换，请重新读取候选。');
          return;
        }
        if (direction !== directionEpoch || state.mode !== mode) {
          setStatus('选题方向已切换，请重新读取当前方向的候选。');
          return;
        }
        const messages = Array.isArray(chat.messages) ? chat.messages : [];
        const replyIndex = messages.findLastIndex((message) => message.role === 'assistant');
        const userIndex = messages.findLastIndex((message) => message.role === 'user');
        const latestRunId = messages[userIndex]?.runId;
        const runs = Array.isArray(chat.runs) ? chat.runs : [];
        const latestRun = latestRunId && runs.find((run) => run.id === latestRunId);
        if (['failed', 'cancelled', 'interrupted'].includes(latestRun?.status)) {
          const label = { failed: '失败', cancelled: '取消', interrupted: '中断' }[
            latestRun.status
          ];
          setStatus(
            `助手最新一轮已${label}，没有完整候选。请在创作助手中重新发送选题要求，再读取候选。`
          );
          return;
        }
        if (
          userIndex > replyIndex ||
          (latestRunId
            ? ['queued', 'running'].includes(latestRun?.status)
            : runs.some((run) => ['queued', 'running'].includes(run.status)))
        ) {
          setStatus('助手最新一轮回复尚未完成，请等待完成后再读取候选。');
          return;
        }
        const topicId = latestRun?.status === 'complete' && latestRun.marketReview?.topicJobId;
        if (topicId) {
          if (latestRun.marketReview.mode !== mode) {
            setStatus('本轮完整选题属于另一篇幅方向。切换上方方向后可重新读取。');
            return;
          }
          const job = await command('novel.topic.get', { id: topicId });
          if (
            !isCurrent() ||
            direction !== directionEpoch ||
            sessionEpoch !== assistantSessionEpoch
          )
            return;
          if (
            job.id !== topicId ||
            job.status !== 'complete' ||
            job.input.mode !== mode ||
            job.candidates.length !== 7
          )
            throw Error('这次保存的七套选题暂时读不到。');
          selectedJob = job;
          state.filter = 'all';
          rememberJob(job);
          setStatus('已打开本轮保存的七套完整选题。');
          renderResults();
          return;
        }
        const reply = messages[replyIndex];
        const items =
          reply &&
          (!latestRunId || reply.runId === latestRunId) &&
          !reply.incomplete &&
          reply.adoptable !== false
            ? readBatch(reply.content, mode)
            : [];
        if (!items.length) {
          setStatus(
            `当前会话最近一条回复没有可读取的${directions[mode].name}。可让助手按选题格式重发，或直接使用扫榜生成。`
          );
          return;
        }
        const saved = await command('novel.topic.save', {
          mode,
          candidates: items,
          origin: 'assistant'
        });
        if (!isCurrent() || direction !== directionEpoch || sessionEpoch !== assistantSessionEpoch)
          return;
        const revealAll =
          mode === 'short' &&
          state.filter !== 'all' &&
          !items.some((item) => item.length === state.filter);
        rememberJob(saved);
        if (revealAll) state.filter = 'all';
        setStatus(`已读取 ${items.length} 套候选。${revealAll ? '已切换到全部篇幅。' : ''}`);
        renderResults();
      } catch (error) {
        if (isCurrent()) {
          setStatus('读取助手候选失败，请重试。');
          fail(error);
        }
      } finally {
        importing = button.disabled = false;
      }
    }

    const directionsBar = element('div', 'novel-topic-directions nt-dir-pills');
    directionsBar.setAttribute('aria-label', '选题方向');
    directionsBar.setAttribute('role', 'tablist');
    const modeButtons = Object.entries(directions).map(([mode, direction]) => {
      const button = action('', () => {
        clearTimeout(saveTimer);
        if (isCurrent()) void persistDraft();
        if (state.mode !== mode) directionEpoch++;
        state.mode = mode;
        try {
          (global.SJLocalStorage || localStorage).setItem('reignix.topic.mode', mode);
        } catch {}
        setStatus('');
        renderResults();
        if (state.active[mode]) void pollJob(state.active[mode], mode);
      }, 'nt-dir-pill');
      button.dataset.topicMode = mode;
      button.setAttribute('role', 'tab');
      button.append(element('strong', '', direction.name), element('small', '', direction.hint));
      directionsBar.append(button);
      return button;
    });

    const ask = action('在助手中讨论', () =>
      focusAssistant(suggestion(state.mode, state.filter))
    , 'nt-head-ghost');
    ask.dataset.topicAction = 'ask';
    const read = action('读取会话候选', () => importCandidates(read), 'nt-head-ghost');
    read.dataset.topicAction = 'import';
    const rankings = element('button', 'nt-head-ghost', '去小说榜单 ↗');
    rankings.type = 'button';
    rankings.dataset.route = 'novel-rankings';
    const configureModels = element('button', 'nt-head-ghost', '配置文字模型');
    configureModels.type = 'button';
    configureModels.dataset.route = 'settings';

    const heading = element('header', 'novel-topic-heading');
    const headLeft = element('div', 'nt-head-l');
    headLeft.append(
      element('h1', '', '辅助选题'),
      element('span', 'nt-spec-pill', '墨生全链工作流 · 700–1000字完整种子 + 详细执行卡')
    );
    const headRight = element('div', 'nt-head-r');
    headRight.append(read, ask, rankings, configureModels);
    heading.append(headLeft, headRight);

    const generate = action(
      `✦ 生成 ${topicCount} 套完整选题`,
      () => void generateTopics(),
      'novel-topic-primary nt-gen-btn'
    );
    generate.dataset.topicAction = 'generate';
    const stop = action('停止本轮', async () => {
      const mode = state.mode,
        id = state.active[mode];
      if (!id) return;
      pollEpochs[mode]++;
      clearTimeout(pollTimer);
      stop.disabled = true;
      try {
        const job = await command('novel.topic.cancel', { id });
        if (isCurrent()) {
          rememberJob(job);
          setStatus(jobMessage(job));
          renderResults();
        }
      } catch (error) {
        if (isCurrent()) fail(error);
      } finally {
        stop.disabled = false;
      }
    }, 'nt-stop-btn');
    stop.dataset.topicAction = 'cancel';
    const progress = action('重读进度', () => {
      if (state.active[state.mode]) void pollJob(state.active[state.mode], state.mode);
    }, 'nt-head-ghost');

    const generationForm = element('section', 'novel-topic-generation nt-launcher');
    const launcherTop = element('div', 'nt-launcher-top');
    const pipelineStrip = element('div', 'nt-pipeline-strip');
    const pipeChip1 = element('span', 'nt-pipe-chip');
    pipeChip1.append(element('span', 'nt-pipe-dot'), document.createTextNode('情报网七站+六站热点'));
    pipelineStrip.append(
      pipeChip1,
      element('span', '', '+'),
      element('span', 'nt-pipe-chip', '内部合规/去AI味/反同质化 Skills'),
      element('span', '', '→'),
      element('span', 'nt-pipe-chip', '7 套完整种子与执行卡')
    );
    launcherTop.append(directionsBar, pipelineStrip);

    const launcherRow = element('div', 'nt-launcher-row');
    const request = element('textarea', 'nt-req-input');
    request.rows = 1;
    request.maxLength = 6000;
    request.name = 'topicRequest';
    request.placeholder =
      '选填选题偏好（留空则由墨生结合情报网全网热榜与今日热点自动推荐 7 套差异化方向）…';
    const requestLabel = element('label', 'nt-req-label');
    const reqSpan = element('span', 'sr-only', '选题要求');
    requestLabel.append(reqSpan, request);
    launcherRow.append(requestLabel, progress, stop, generate);

    const launcherFoot = element('div', 'nt-launcher-foot');
    const quickPromptBar = element('div', 'nt-quick-prompts');
    const renderQuickPrompts = () => {
      quickPromptBar.replaceChildren();
      for (const sample of QUICK_PROMPTS[state.mode] || []) {
        const chip = action('+ ' + sample, () => {
          request.value = sample;
          rememberInput();
          request.focus();
        }, 'nt-quick-chip');
        quickPromptBar.append(chip);
      }
    };
    const defaultNote = element(
      'p',
      'novel-topic-default-note',
      '使用设置中的榜单整理与选题模型，每次自动读取公开榜单与近期热点，生成七套完整方案。'
    );
    launcherFoot.append(quickPromptBar, defaultNote);
    generationForm.append(launcherTop, launcherRow, launcherFoot);

    request.addEventListener('input', () => {
      rememberInput();
    });
    request.addEventListener('change', () => {
      rememberInput();
    });

    const toolbar = element('section', 'novel-topic-toolbar nt-bar-row');
    const filterBar = element('div', 'novel-topic-actions nt-len-tabs');
    filterBar.setAttribute('aria-label', '篇幅筛选');
    const filterButtons = filters.map(([filter, label]) => {
      const button = action(label, () => {
        state.filter = filter;
        renderResults();
      }, 'nt-len-btn');
      button.dataset.topicLength = filter;
      filterBar.append(button);
      return button;
    });
    const longDirection = element(
      'span',
      'novel-topic-badge nt-route-pill',
      '长篇立项方向（经典 100–500 万 / 改编 30–70 万）'
    );
    const history = element('select', 'nt-history-sel');
    history.name = 'topicHistory';
    history.addEventListener('change', () => {
      const job = state.jobs.find((entry) => entry.id === history.value);
      if (job) {
        selectedJob = job;
        rememberJob(job);
        setStatus('已恢复这次保存的候选。');
        renderResults();
      } else {
        selectedJob = null;
        renderResults();
      }
    });
    const historyLabel = element('label', 'novel-topic-history-label nt-history-wrap');
    historyLabel.append(element('span', '', '选题记录'), history);
    toolbar.append(filterBar, longDirection, historyLabel);

    const resultHeading = element('h2', 'sr-only');
    const results = element('div', 'novel-topic-results');
    function renderResults() {
      const mode = state.mode;
      const short = mode === 'short';
      for (const button of modeButtons) {
        const active = button.dataset.topicMode === mode;
        button.setAttribute('aria-pressed', String(active));
        button.classList.toggle('is-active', active);
      }
      for (const button of filterButtons) {
        const active = button.dataset.topicLength === state.filter;
        button.setAttribute('aria-pressed', String(active));
        button.classList.toggle('is-active', active);
      }
      filterBar.hidden = !short;
      longDirection.hidden = short;
      const draft = state.drafts[mode] || { request: '' };
      request.value = draft.request || '';
      const running = !!state.active[mode];
      generate.disabled = generating || running || restoring;
      generate.textContent = running
        ? '墨生正在全链生成 7 套…'
        : generating
          ? '正在读取榜单…'
          : `✦ 生成 ${topicCount} 套完整选题`;
      stop.hidden = progress.hidden = !running;
      history.replaceChildren(element('option', '', '查看已保存的选题'));
      history.firstChild.value = '';
      for (const job of state.jobs.filter(
        (entry) => entry.input.mode === mode && entry.status === 'complete'
      )) {
        const option = element(
          'option',
          '',
          `${new Date(job.createdAt).toLocaleString('zh-CN')} · ${job.candidates[0]?.title || '选题'}`
        );
        option.value = job.id;
        history.append(option);
      }
      const showingJob = selectedJob?.input.mode === mode ? selectedJob : null;
      history.value = showingJob?.id || '';
      resultHeading.textContent =
        showingJob?.id === visibleHandoff?.id && visibleHandoff
          ? '本轮 7 套完整选题'
          : marketReview && !handoff
            ? '已保存选题'
            : short
              ? '中短篇选题方案'
              : '长篇选题方案';
      const items = state.batches[mode].filter(
        (item) =>
          (!showingJob || item.jobId === showingJob.id) &&
          (!short || state.filter === 'all' || item.length === state.filter)
      );
      renderQuickPrompts();
      if (!items.length) {
        results.classList.remove('nt-editorial-mode');
        results.replaceChildren(
          element(
            'p',
            'novel-topic-empty',
            marketReview && !handoff
              ? '当前篇幅没有已保存的选题。'
              : '当前篇幅还没有候选。输入偏好或留空点击「生成 7 套完整选题」，由墨生结合全网情报网热榜生成 7 套完整故事种子与五维执行卡。'
          )
        );
        return;
      }
      state.selectedIndex ||= { short: 0, long: 0 };
      let activeIdx = state.selectedIndex[mode] || 0;
      if (activeIdx < 0 || activeIdx >= items.length) activeIdx = 0;
      state.selectedIndex[mode] = activeIdx;
      results.classList.add('nt-editorial-mode');
      const shell = element('div', 'nt-editorial-shell');
      const nav = element('aside', 'nt-editorial-nav');
      nav.setAttribute('aria-label', '选题目录');
      const stage = element('div', 'nt-editorial-stage');
      const cards = items.map((item, idx) =>
        candidateCard(item, mode, () => openWriting(mode, item), {
          active: idx === activeIdx,
          onDiscuss: (chosen) =>
            focusAssistant(
              `请帮我微调这套${mode === 'long' ? '长篇' : '中短篇'}选题《${chosen.title}》，强化核心反转与人物私心账本：\n\n${chosen.seed}`
            )
        })
      );
      const navButtons = items.map((item, idx) => {
        const btn = element('button', 'nt-nav-item' + (idx === activeIdx ? ' is-active' : ''));
        btn.type = 'button';
        btn.dataset.topicIndex = String(idx);
        btn.setAttribute('aria-current', idx === activeIdx ? 'true' : 'false');
        const rowTop = element('div', 'nt-nav-top');
        const badgeText =
          mode === 'long'
            ? `${((item.plan?.targetWords || 500000) / 10000).toLocaleString('zh-CN')}万`
            : item.length === 'medium'
              ? '中短篇'
              : '短篇';
        rowTop.append(
          element('span', 'nt-nav-num', String(idx + 1).padStart(2, '0')),
          element('span', 'nt-nav-pill', badgeText)
        );
        const titleEl = element('strong', 'nt-nav-title', item.title);
        const metaEl = element('div', 'nt-nav-sub');
        metaEl.append(
          element('span', '', `种子 ${nonWhitespaceLen(item.seed)} 字`),
          element('span', '', item.executionCard ? '含 5 维执行卡' : '完整方案')
        );
        btn.append(rowTop, titleEl, metaEl);
        btn.addEventListener('click', () => {
          state.selectedIndex[mode] = idx;
          navButtons.forEach((b, i) => {
            b.classList.toggle('is-active', i === idx);
            b.setAttribute('aria-current', i === idx ? 'true' : 'false');
          });
          cards.forEach((c, i) => c.classList.toggle('is-active', i === idx));
        });
        return btn;
      });
      nav.append(...navButtons);
      stage.append(...cards);
      shell.append(nav, stage);
      results.replaceChildren(shell);
    }
    page.append(
      heading,
      generationForm,
      status,
      recovery,
      ...(marketReview && !handoff
        ? [
            marketReviewPanel(marketReview, {
              navigate: dependencies.navigate,
              choose: (mode, item) => openWriting(mode, item, dependencies.marketReviewCurrent)
            })
          ]
        : []),
      resultHeading,
      toolbar,
      results
    );
    if (handoff) {
      resultHeading.dataset.topicHandoff = 'true';
      if (!state.drafts[handoff.input.mode]?.request)
        state.drafts[handoff.input.mode] = { request: handoff.input.request || '' };
      state.filter = 'all';
      rememberJob(handoff);
      setStatus(handoff.input.mode === 'short' ? '已保存本轮 7 套完整方案，选定后由墨生写作。' : '已保存本轮 7 套完整方案，选中后可带入长篇创作台。');
    }
    state.clearStaleHandoff = () => {
      if (!page.isConnected || !visibleHandoff || dependencies.marketReviewCurrent?.()) return;
      if (selectedJob?.id === visibleHandoff.id) selectedJob = null;
      visibleHandoff = null;
      delete resultHeading.dataset.topicHandoff;
      setStatus('');
      renderResults();
    };
    renderResults();
    const initialVersion = draftVersion;
    restoring = true;
    renderResults();
    void Promise.allSettled([
      command('novel.topic.list', {}),
      command('studio.operator.status', {})
    ]).then(([saved, scan]) => {
      if (!isCurrent()) return;
      if (saved.status === 'fulfilled') {
        if (!state.hydrated && draftVersion === initialVersion) {
          for (const mode of ['short', 'long']) {
            if (handoff?.input.mode === mode) continue;
            const latest = saved.value.drafts?.[mode]?.request;
            if (typeof latest === 'string') state.drafts[mode] = { request: latest };
            restoreRequest(mode, typeof latest === 'string' ? latest : '');
          }
        }
        const seen = new Set();
        for (const job of saved.value.items || []) {
          const key = `${job.input.mode}:${job.origin}`;
          const show = job.status === 'complete' && (job.origin === 'manual' || !seen.has(key));
          if (show) seen.add(key);
          rememberJob(job, { show });
        }
        if (selectedJob?.id === handoff?.id && handoff) rememberJob(handoff);
        state.hydrated = true;
        state.jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
        const latest = state.jobs.find((job) => job.input.mode === state.mode);
        if (!handoff && latest && ['failed', 'cancelled'].includes(latest.status))
          setStatus(jobMessage(latest));
      } else {
        setStatus(
          owner
            ? '暂时无法读取选题记录。输入和已保存候选保留，可以重新读取。'
            : '登录 REIGNIX 后可恢复本账号的选题记录并生成候选。'
        );
        restore.hidden = !owner;
      }
      if (scan.status === 'fulfilled') {
        state.lastScan = scan.value.lastScan || null;
        if (state.lastScan && draftVersion === initialVersion && !state.drafts[state.mode]?.request)
          state.drafts[state.mode] = { request: state.lastScan.request || '' };
      }
      restoring = false;
      renderResults();
      if (state.active[state.mode]) void pollJob(state.active[state.mode], state.mode);
    });
  }

  global.addEventListener('sj-assistant-session-changed', () => {
    assistantSessionEpoch++;
    const root = document.getElementById('main');
    if (root) byAccount.get(root)?.clearStaleHandoff?.();
  });
  global.addEventListener('sj-access-changed', () => {
    const root = document.getElementById('main');
    const state = root && byAccount.get(root);
    if (state && state.owner !== currentAccount()) {
      byAccount.delete(root);
      state.resetPage();
    }
  });
  global.SJNovelTopic = {
    mount,
    marketReviewPanel,
    hasUnsavedDraft: (root) => {
      const state = byAccount.get(root);
      return state?.owner === currentAccount() && state.unsavedDrafts.size > 0;
    },
    flushDraft: (root) => {
      const state = byAccount.get(root);
      if (state?.owner === currentAccount()) return state.flushDraft();
    }
  };
})(window);
