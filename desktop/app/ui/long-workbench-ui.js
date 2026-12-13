/* 长篇工作台使用独立长篇任务的阶段、工件和正文。 */
(function (global) {
  'use strict';

  const TABS = [
    { key: 'overview', label: '概览', sub: '台账', glyph: '☰' },
    { key: 'plot', label: '剧情规划', sub: '故事线与节点', glyph: '✎' },
    { key: 'characters', label: '人物', sub: '角色卡', glyph: '♙', step: 'characters' },
    { key: 'worldview', label: '世界观', sub: '设定', glyph: '▤', step: 'world' },
    { key: 'graph', label: '图谱', sub: '关系', glyph: '⌘' },
    { key: 'settings', label: '设定', sub: '约束', glyph: '≋', step: 'project_brief' },
    { key: 'chapters', label: '章节', sub: '正文', glyph: '▥' },
    { key: 'dissection', label: '拆解库', sub: '参考', glyph: '▣' },
    { key: 'decisions', label: '决策', sub: '探索', glyph: '✓' },
    { key: 'log', label: '创作日志', sub: '回顾', glyph: '◷' }
  ];

  const FLOW_STEPS = [
    { no: 1, label: '立项与证据', stage: ['project_brief', 'market_evidence'] },
    { no: 2, label: '世界与人物', stage: ['outline_preflight', 'world', 'characters'] },
    { no: 3, label: '全书总纲', stage: ['proposal'] },
    { no: 4, label: '当前卷纲', stage: ['volume'] },
    { no: 5, label: '剧情排布', stage: ['story_blocks'] },
    {
      no: 6,
      label: '章纲与写作',
      stage: ['outline', 'execution_batch', 'execution_card', 'chapter_review', 'volume_review']
    }
  ];
  const STAGE_STEP = new Map(
    FLOW_STEPS.flatMap((step) => step.stage.map((stage) => [stage, step.no]))
  );
  const STAGE_LABELS = {
    project_brief: '长篇立项',
    market_evidence: '证据与市场校准',
    outline_preflight: '大纲编译前置',
    world: '世界、地图与规则',
    characters: '人物、关系与责任资产',
    proposal: '全书总纲与上中下',
    volume: '当前卷纲',
    story_blocks: '故事块与因果原子',
    outline: '六章滚动章纲',
    execution_batch: '当前批次规划',
    execution_card: '当前章执行卡',
    chapter_review: '正文审阅与采用',
    volume_review: '本卷复盘'
  };
  const STAGE_VIEWS = {
    project_brief: 'settings',
    world: 'worldview',
    characters: 'characters',
    story_blocks: 'plot',
    chapter_review: 'chapters'
  };
  const RUN_STATUS = {
    waiting_start: '等待你开始立项',
    queued: '排队中',
    running: '进行中',
    waiting_approval: '等待你确认',
    ready_for_user: '等待审阅正文',
    needs_review: '需要处理审读意见',
    interrupted: '已中断',
    cancelled: '已停止',
    failed: '需要处理'
  };

  // 产物字段的中文标签；未登记的键原样显示，不猜测含义。
  const FIELD_LABELS = {
    worldRules: '世界规则',
    locations: '地点',
    institutions: '组织与机构',
    costsAndLimits: '代价与限制',
    characters: '人物',
    relationships: '关系',
    objects: '责任资产',
    continuityThreads: '延续线索',
    name: '姓名',
    role: '角色',
    desire: '欲望',
    flaw: '弱点',
    pair: '关系',
    tension: '张力',
    imports: '引入线索',
    exports: '带出线索',
    reentry: '复入线索',
    settles: '收束',
    defers: '延后',
    premise: '故事前提',
    readerPromise: '读者承诺',
    coreConflict: '核心冲突',
    narrativeMode: '叙述视角',
    scope: '体量范围',
    logline: '一句话故事',
    startingFacts: '开场事实',
    openQuestions: '待解问题',
    central: '核心主题',
    dimensions: '主题层次',
    stakesByVolume: '各卷代价',
    theme: '主题',
    targetWords: '目标字数',
    targetVolumes: '目标卷数',
    market: '目标市场',
    style: '风格',
    voice: '叙述声音',
    tone: '语气',
    prose: '表达方式',
    issues: '待改意见',
    resolved: '已解决意见',
    summary: '审读摘要',
    reason: '依据',
    message: '说明',
    passed: '审读结果',
    verdict: '结论',
    score: '评分',
    severity: '严重程度',
    suggestion: '修改建议',
    evidence: '原文依据',
    description: '说明',
    location: '涉及位置',
    title: '名称',
    type: '类型',
    status: '状态',
    chapter: '章节',
    volume: '卷次'
  };

  const CHAPTER_HEADING = /^(?:第\s*(\d+)\s*章|Bab\s+(\d+))\s*(.*)$/;

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function parsePayload(content) {
    if (typeof content !== 'string') return null;
    const text = content.trim();
    if (!text.startsWith('{') && !text.startsWith('[')) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  const INTERNAL_FIELD =
    /^(?:schema|reviewTarget|artifactSha256|contextSha256|reviewMode|quality|reportArtifactId|readerReviewRequired|artifactId|runId|projectId|sha256|sourceSha256|requestId)$/;
  function renderValue(value) {
    const box = el('div', 'lfw-value');
    if (value === null || value === undefined || value === '') {
      box.append(el('p', 'lfw-hint', '（空）'));
      return box;
    }
    if (Array.isArray(value)) {
      if (!value.length) {
        box.append(el('p', 'lfw-hint', '（空）'));
        return box;
      }
      const list = el('ul', 'lfw-list');
      for (const item of value) {
        const li = el('li');
        if (item && typeof item === 'object') {
          const parts = Object.entries(item)
            .filter(
              ([k, v]) => !INTERNAL_FIELD.test(k) && v !== null && v !== undefined && v !== ''
            )
            .map(([k, v]) => `${FIELD_LABELS[k] || k}：${renderInline(v)}`);
          li.textContent = parts.join(' · ');
        } else {
          li.textContent = String(item);
        }
        list.append(li);
      }
      box.append(list);
      return box;
    }
    if (typeof value === 'object') {
      const rows = el('dl', 'lfw-pairs');
      for (const [key, inner] of Object.entries(value)) {
        if (INTERNAL_FIELD.test(key)) continue;
        rows.append(el('dt', '', FIELD_LABELS[key] || key));
        rows.append(el('dd', '', renderInline(inner)));
      }
      box.append(rows);
      return box;
    }
    box.append(el('p', 'lfw-text', String(value)));
    return box;
  }

  function renderInline(value) {
    if (value === null || value === undefined) return '—';
    if (Array.isArray(value)) return value.map(renderInline).join('、') || '—';
    if (typeof value === 'object')
      return (
        Object.entries(value)
          .filter(
            ([key, inner]) =>
              !INTERNAL_FIELD.test(key) && inner !== null && inner !== undefined && inner !== ''
          )
          .map(([key, inner]) => {
            const label = Object.hasOwn(FIELD_LABELS, key) ? FIELD_LABELS[key] : key;
            return `${label}：${renderInline(inner)}`;
          })
          .join(' · ') || '—'
      );
    return String(value);
  }

  function formatTime(value) {
    const date = new Date(value);
    if (!value || Number.isNaN(date.getTime())) return '时间未知';
    return date.toLocaleString('zh-CN', { hour12: false });
  }

  function splitChapters(text) {
    const chapters = [];
    let current = null;
    for (const line of String(text || '').split(/\r?\n/)) {
      const match = CHAPTER_HEADING.exec(line.trim());
      if (match) {
        if (current) chapters.push(current);
        current = {
          number: Number(match[1] || match[2]),
          title: (match[3] || '').trim(),
          lines: []
        };
        continue;
      }
      if (current) current.lines.push(line);
    }
    if (current) chapters.push(current);
    return chapters
      .map((chapter) => {
        const body = chapter.lines.join('\n').trim();
        return {
          number: chapter.number,
          title: chapter.title,
          body,
          characters: [...body.replace(/\s/g, '')].length
        };
      })
      .filter((chapter) => chapter.body);
  }

  function mount(container, ctx) {
    const { command } = ctx;
    let project = ctx.project;
    let tab = 'overview';
    let selectedGroup = null;
    let selectedRunId = ctx.selected?.id;
    let catalog = null;
    let run = null;
    let manuscript = '';
    let manuscriptNotice = '';
    let contents = new Map();
    let material = null;
    let materialReturn = null;
    let materialEpoch = 0;
    let loading = true;
    let loadEpoch = 0;
    let pollingRun = false;
    let error = '';
    let disposed = false;
    let library = null;
    let dissections = null;
    let selectedCharacter = 0;
    let selectedWorld = 0;
    let selectedSetting = 'theme';
    let selectedChapter = 0;

    container.replaceChildren();
    const shell = el('section', 'lfw');
    const head = el('header', 'lfw-head');
    const title = el('div', 'lfw-title');
    const stages = el('nav', 'lfw-stages');
    const headActions = el('div', 'lfw-head-actions');
    const layout = el('div', 'lfw-layout');
    const side = el('aside', 'lfw-side');
    const sideTitle = el('div', 'lfw-side-title');
    const tabs = el('nav', 'lfw-tabs');
    const main = el('div', 'lfw-main');
    const body = el('div', 'lfw-body');
    stages.setAttribute('aria-label', '长篇创作阶段');
    tabs.setAttribute('aria-label', '项目导航');
    const back = el('button', 'lfw-back', '←');
    back.type = 'button';
    back.title = '返回我的作品';
    back.setAttribute('aria-label', '返回我的作品');
    back.addEventListener('click', () => openLibraryRoute('projects'));
    head.append(back, title, stages, headActions);
    sideTitle.append(el('strong', '', '项目导航'));
    side.append(sideTitle, tabs);
    main.append(body);
    layout.append(side, main);
    shell.append(head, layout);
    container.append(shell);

    function renderHead() {
      title.replaceChildren();
      const name = run?.input?.name || project?.name || '长篇项目';
      title.append(el('h2', '', name));
      const meta = [];
      if (run?.longform?.stage) {
        meta.push('当前阶段：' + stageTitle(run.longform.stage));
      }
      if (Number.isInteger(run?.longform?.currentVolume))
        meta.push('第 ' + run.longform.currentVolume + ' 卷');
      if (Number.isInteger(run?.longform?.committedChapterCount))
        meta.push('已确认 ' + run.longform.committedChapterCount + ' 章');
      if (run?.longform?.complete) meta.push('全书已完成');
      else if (Number.isInteger(run?.longform?.nextChapter))
        meta.push('下一章：第 ' + run.longform.nextChapter + ' 章');
      if (meta.length) title.append(el('p', 'lfw-meta', meta.join(' · ')));
      if (run?.status) {
        const label = run.longform?.complete ? '已完结' : RUN_STATUS[run.status] || run.status;
        title.append(el('span', 'lfw-state', label));
      }
      renderStages();
      renderHeadActions();
    }

    function switchTab(key) {
      if (tab === key && !(key === 'overview' && selectedGroup)) return;
      if (key === 'overview') selectedGroup = null;
      materialEpoch++;
      tab = key;
      renderTabs();
      renderBody();
    }

    function stageTitle(stage) {
      return (
        catalog?.stages?.find((item) => item.id === stage)?.title || STAGE_LABELS[stage] || stage
      );
    }

    function workflowStep(id) {
      const lf = run?.longform || {};
      const volume = lf.currentVolume;
      const keys = {
        volume: `volume:${volume}`,
        story_blocks: `story_blocks:${volume}`,
        outline: `outline:${volume}:${lf.window?.start}`,
        execution_batch: `execution_batch:${volume}:${lf.batch?.start}`,
        execution_card: `execution_card:${volume}:${lf.nextChapter}`,
        volume_review: `volume_review:${volume}`
      };
      const stage = lf.stage;
      const gate =
        lf.gates?.[lf.pendingGateKey?.split(':')[0] === id ? lf.pendingGateKey : keys[id] || id] ||
        (!lf.schema ? lf.gates?.[id] : null);
      const approval = run?.awaitingApproval?.type === id ? run.awaitingApproval : null;
      const artifactId =
        approval?.artifactId ||
        gate?.artifactId ||
        (id === 'chapter_review' && run?.deliveryArtifactId);
      const artifact = (run?.artifacts || []).find((item) => item.id === artifactId);
      let status = '待开始';
      if (gate?.status === 'approved') status = '已确认';
      else if (approval || gate?.status === 'reviewed') status = '待确认';
      else if (gate?.status === 'needs_review') status = '待修改';
      else if (id === 'chapter_review' && lf.complete) status = '已确认';
      else if (id === 'chapter_review' && run?.adoptedSha && stage === 'committed')
        status = '已采用';
      else if (stage === id) status = RUN_STATUS[run?.status] || '当前阶段';
      return { artifact, status, active: stage === id && !lf.complete };
    }

    function currentGroup() {
      return STAGE_STEP.get(run?.longform?.stage) || (run?.longform?.stage === 'committed' ? 6 : 1);
    }

    function openGroup(group) {
      materialEpoch++;
      tab = 'overview';
      selectedGroup = group.no;
      renderTabs();
      renderBody();
      const heading = body.querySelector('.lfw-group-heading');
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: 'nearest' });
    }

    function groupComplete(group) {
      return group.stage.every((id) => ['已确认', '已采用'].includes(workflowStep(id).status));
    }

    function renderStages() {
      stages.replaceChildren();
      const current = currentGroup();
      for (const step of FLOW_STEPS) {
        const button = el('button', 'lfw-stage');
        button.type = 'button';
        button.dataset.stage = String(step.no);
        const done = groupComplete(step);
        button.append(
          el('span', 'lfw-stage-no', done ? '✓' : String(step.no)),
          el('span', '', step.label)
        );
        if (done) button.classList.add('is-done');
        if (run && step.no === current && !run.longform?.complete) {
          button.classList.add('is-current');
          button.setAttribute('aria-current', 'step');
        }
        button.addEventListener('click', () => openGroup(step));
        stages.append(button);
      }
    }

    function renderHeadActions() {
      headActions.replaceChildren();
      if (run?.status === 'waiting_start') {
        const begin = actionButton(
          '开始立项',
          async () => {
            begin.disabled = true;
            try {
              await command('longform.begin', { projectId: project.id, id: run.id });
              await load();
            } catch (failure) {
              error = failure.message || '立项尚未开始，请重试。';
              renderBody();
            } finally {
              begin.disabled = false;
            }
          },
          true
        );
        begin.dataset.longformBegin = 'true';
        headActions.append(begin);
      }
      const refresh = el('button', 'lfw-btn lfw-btn-mini', '刷新');
      refresh.type = 'button';
      refresh.setAttribute('aria-label', '刷新长篇进度');
      refresh.addEventListener('click', () => void load());
      headActions.append(refresh);
    }

    function renderTabs() {
      tabs.replaceChildren();
      for (const item of TABS) {
        const btn = el('button', 'lfw-tab');
        btn.type = 'button';
        btn.dataset.tab = item.key;
        btn.append(
          el('span', 'lfw-tab-glyph', item.glyph || '•'),
          el('span', 'lfw-tab-copy', ''),
          el('span', 'lfw-tab-arrow', '›')
        );
        const copy = btn.querySelector('.lfw-tab-copy');
        copy.append(el('strong', '', item.label), el('small', '', item.sub));
        if (item.key === tab) {
          btn.classList.add('is-active');
          btn.setAttribute('aria-current', 'page');
        }
        btn.addEventListener('click', () => switchTab(item.key));
        tabs.append(btn);
      }
    }

    function emptyState(host, heading, text) {
      const box = el('div', 'lfw-empty');
      box.append(el('h3', '', heading), el('p', '', text));
      host.append(box);
    }

    function actionButton(label, action, primary = false) {
      const button = el('button', 'lfw-btn' + (primary ? ' lfw-btn-primary' : ''), label);
      button.type = 'button';
      button.addEventListener('click', action);
      return button;
    }

    async function readArtifact(runId, artifactId, expectedSha256) {
      const detail = await command('longform.artifact', {
        projectId: project.id,
        id: runId,
        artifactId
      });
      if (
        detail?.id !== artifactId ||
        typeof detail.content !== 'string' ||
        (expectedSha256 && detail.sha256 !== expectedSha256)
      )
        throw new Error('材料版本已变化，请刷新后打开当前版本。');
      return detail;
    }

    function artifactContent(artifact, content) {
      if (artifact.stepId === 'market_evidence') {
        return global.SJWritingUI.materialView(content, artifact.stepId);
      }
      const payload = parsePayload(content);
      if (artifact.stepId === 'skill_manifest') {
        const rows = el('dl', 'lfw-pairs');
        if (typeof payload?.name === 'string')
          rows.append(el('dt', '', '技能'), el('dd', '', payload.name));
        if (typeof payload?.version === 'string')
          rows.append(el('dt', '', '版本'), el('dd', '', payload.version.slice(0, 12)));
        if (Array.isArray(payload?.files))
          rows.append(el('dt', '', '技能文件'), el('dd', '', payload.files.length + ' 份'));
        if (payload?.automatic === true)
          rows.append(el('dt', '', '选用方式'), el('dd', '', '本轮自动选用'));
        return rows.childElementCount
          ? rows
          : el('p', 'lfw-hint', '已保存本轮写作技能的版本记录。');
      }
      return renderValue(payload ?? content);
    }

    async function openArtifact(artifactId, expectedSha256) {
      const runId = run?.id;
      if (!runId) throw new Error('请先加载当前长篇任务。');
      const epoch = ++materialEpoch;
      const detail = await readArtifact(runId, artifactId, expectedSha256);
      if (disposed || epoch !== materialEpoch || runId !== run?.id)
        throw new Error('阅读位置已切换，请重新打开材料。');
      if (tab !== 'material') materialReturn = { tab, selectedGroup, scrollTop: body.scrollTop };
      material = { detail, runId };
      tab = 'material';
      renderTabs();
      renderBody();
      body.scrollTop = 0;
      body.querySelector('.lfw-material-title')?.focus({ preventScroll: true });
      ctx.onArtifactRead?.(detail, runId);
      return detail;
    }

    function renderMaterial(host) {
      const { detail, runId } = material;
      if (runId !== run.id) {
        emptyState(host, '阅读位置已切换', '请打开当前长篇任务的材料。');
        return;
      }
      const card = el('section', 'lfw-card');
      const bar = el('div', 'lfw-workflow-actions lfw-material-head');
      const heading = el('h3', 'lfw-material-title', detail.title || '阅读材料');
      heading.tabIndex = -1;
      const back = actionButton('返回阅读前的位置', () => {
        const previous = materialReturn;
        materialEpoch++;
        material = null;
        materialReturn = null;
        tab = previous?.tab || 'overview';
        selectedGroup = previous?.selectedGroup ?? null;
        renderTabs();
        renderBody();
        body.scrollTop = previous?.scrollTop || 0;
        tabs.querySelector('.is-active')?.focus({ preventScroll: true });
      });
      bar.append(heading, back);
      card.append(bar, artifactContent(detail, detail.content));
      host.append(card);
    }

    function stageMaterial(artifact) {
      const details = el('details', 'lfw-stage-material');
      details.append(
        el('summary', '', artifact.title ? `查看材料 · ${artifact.title}` : '查看阶段材料')
      );
      const content = el('div', 'lfw-stage-material-body');
      details.append(content);
      let read = false;
      details.addEventListener('toggle', async () => {
        if (!details.open || read) return;
        read = true;
        content.replaceChildren(el('p', 'lfw-hint', '正在读取材料…'));
        const runId = run.id;
        try {
          const detail = await readArtifact(runId, artifact.id, artifact.sha256);
          if (disposed || runId !== run?.id || !details.isConnected) return;
          content.replaceChildren(artifactContent(artifact, detail.content));
          if (details.open) ctx.onArtifactRead?.(detail, runId);
          else read = false;
        } catch (error) {
          if (disposed || !details.isConnected) return;
          content.replaceChildren(el('p', 'status-error', error.message || '读取失败。'));
          read = false;
        }
      });
      return details;
    }

    function workflowGroupView(host, group) {
      const panel = el('section', 'lfw-card lfw-workflow-group');
      const header = el('div', 'lfw-workflow-actions');
      const heading = el('h3', 'lfw-group-heading', group.label);
      heading.tabIndex = -1;
      header.append(
        heading,
        actionButton('回到项目概览', () => switchTab('overview'))
      );
      panel.append(header);
      for (const id of group.stage) {
        const item = workflowStep(id);
        const row = el('section', 'lfw-workflow-step');
        row.dataset.workflowStage = id;
        const top = el('div', 'lfw-workflow-actions');
        top.append(el('h4', '', stageTitle(id)), el('span', 'lfw-state', item.status));
        row.append(top);
        if (item.artifact) row.append(stageMaterial(item.artifact));
        const actions = el('div', 'lfw-workflow-actions');
        if (item.active && ctx.openAssistant)
          actions.append(actionButton('打开创作助手', () => ctx.openAssistant()));
        if (STAGE_VIEWS[id]) {
          const view = TABS.find((entry) => entry.key === STAGE_VIEWS[id]);
          actions.append(actionButton(`打开${view.label}`, () => switchTab(view.key)));
        }
        if (actions.childElementCount) row.append(actions);
        panel.append(row);
      }
      host.append(panel);
    }

    function workflowNext(host) {
      const panel = el('section', 'lfw-card lfw-next');
      const lf = run.longform || {};
      const approval = run.awaitingApproval;
      const waiting = run.status === 'waiting_start';
      const stage = approval?.type || lf.stage;
      const next = lf.complete
        ? '全书已完成'
        : waiting
          ? '等待你开始立项'
          : approval
            ? '待你确认'
            : '当前任务';
      panel.append(el('h3', '', next));
      if (!lf.complete && stage) panel.append(el('strong', '', stageTitle(stage)));
      const fallback = lf.complete
        ? '可以在章节页阅读已确认正文。'
        : waiting
          ? '项目资料已保存，尚未调用模型。点击页头「开始立项」开始生成第一份材料，也可在创作助手讨论。'
          : '在右侧创作助手处理当前任务。';
      panel.append(el('p', 'lfw-hint', waiting ? fallback : run.message || fallback));
      const actions = el('div', 'lfw-workflow-actions');
      const candidate = approval
        ? { ...approval, id: approval.artifactId }
        : run.status === 'ready_for_user' &&
          run.artifacts?.find((item) => item.id === run.deliveryArtifactId);
      if (candidate?.id)
        actions.append(
          actionButton('阅读当前材料', () => {
            void openArtifact(candidate.id, candidate.sha256).catch((e) => ctx.onError?.(e));
          })
        );
      if (lf.complete) actions.append(actionButton('阅读章节', () => switchTab('chapters')));
      else if (ctx.openAssistant)
        actions.append(
          actionButton(
            '打开创作助手',
            () => ctx.openAssistant(waiting ? '开始长篇立项' : undefined),
            true
          )
        );
      if (actions.childElementCount) panel.append(actions);
      host.append(panel);
    }

    function overviewView(host) {
      if (selectedGroup) return workflowGroupView(host, FLOW_STEPS[selectedGroup - 1]);
      workflowNext(host);
      const brief = artifactObject('project_brief');
      const world = artifactObject('world');
      const characters = Array.isArray(artifactObject('characters').characters)
        ? artifactObject('characters').characters
        : [];
      const current = currentGroup();
      const committed = run.longform?.committedChapterCount || 0;
      const words = splitChapters(manuscript)
        .filter((item) => item.number <= committed)
        .reduce((sum, item) => sum + item.characters, 0);
      const targetWords = run.input?.targetWords || project?.creation?.targetWords;
      const targetVolumes = run.input?.targetVolumes || project?.creation?.targetVolumes;
      const protagonist =
        characters.find((item) => /主角|女主|男主/.test(String(item?.role || ''))) || characters[0];
      const antagonist = characters.find((item) => /反派|对手|敌/.test(String(item?.role || '')));
      const metrics = el('div', 'lfw-metrics');
      metrics.append(
        metric(
          '已确认正文字数',
          formatNumber(words) + ' 字',
          targetWords ? `目标 ${formatNumber(targetWords)} 字` : '目标未设置'
        ),
        metric(
          '当前卷',
          `第 ${run?.longform?.currentVolume || 1} 卷`,
          targetVolumes ? `目标 ${targetVolumes} 卷` : ''
        ),
        metric(
          '已确认章节',
          `${run?.longform?.committedChapterCount || 0} 章`,
          run.longform?.complete ? '全书已完成' : `下一章：第 ${run.longform?.nextChapter || 1} 章`
        ),
        metric(
          '资料库',
          `${library?.assets || 0} 张资产`,
          `${library?.dissectionWorks || dissections?.works?.length || 0} 本拆书`
        )
      );
      host.append(metrics);

      const grid = el('div', 'lfw-overview-grid');
      const progress = el('section', 'lfw-card');
      progress.append(
        el('h3', '', '创作流程'),
        el('p', 'lfw-hint', '点开阶段，可查看当前版本、确认状态和下一步入口。')
      );
      const flow = el('ol', 'lfw-flow');
      FLOW_STEPS.forEach((step) => {
        const row = el('li');
        const button = actionButton('', () => openGroup(step));
        button.classList.add('lfw-flow-step');
        const done = groupComplete(step);
        const active = step.no === current && !run.longform?.complete;
        if (done) button.classList.add('is-done');
        if (active) button.classList.add('is-current');
        button.append(
          el('span', 'lfw-flow-no', done ? '✓' : String(step.no)),
          el('span', '', step.label),
          el('small', '', done ? '已完成' : active ? '当前阶段' : '查看')
        );
        row.append(button);
        flow.append(row);
      });
      progress.append(flow);
      const steps = catalog?.targetSteps;
      const tolerance = catalog?.targetTolerance;
      if (Array.isArray(steps) && steps.length && tolerance)
        progress.append(
          el(
            'p',
            'lfw-hint',
            `全书目标档位：${steps.map((step) => step / 10000 + ' 万字').join(' / ')}；允许 ${
              tolerance.lowerRatio * 100
            }%—${tolerance.upperRatio * 100}% 的调整幅度。`
          )
        );
      const ledger = el('section', 'lfw-card');
      ledger.append(
        el('h3', '', '事实台账摘要'),
        el('p', 'lfw-hint', '来自项目立项、世界观和人物材料。各阶段的确认状态见创作流程。')
      );
      const facts = el('dl', 'lfw-facts');
      for (const [label, value] of [
        [
          '主角',
          protagonist
            ? `${protagonist.name || '未命名'}${protagonist.role ? ' · ' + protagonist.role : ''}`
            : '—'
        ],
        ['反派 / 对手', antagonist ? antagonist.name || '—' : '—'],
        ['核心冲突', brief.coreConflict || '—'],
        ['故事前提', brief.premise || run?.input?.idea || '—'],
        ['世界规则', Array.isArray(world.worldRules) ? world.worldRules[0] || '—' : '—'],
        ['卷数', targetVolumes ? `${run?.longform?.currentVolume || 1} / ${targetVolumes}` : '—']
      ])
        facts.append(el('dt', '', label), el('dd', '', renderInline(value)));
      ledger.append(facts);
      grid.append(progress, ledger);
      host.append(grid);

      if (run?.status === 'cancelled' || run?.status === 'failed') {
        const note = el('div', 'lfw-alert');
        note.append(
          el('h3', '', '当前写作步骤需要处理'),
          el(
            'p',
            '',
            run.status === 'cancelled'
              ? '本次任务已停止，可按下方信息继续。'
              : '本次任务未完成，请查看错误信息后重试。'
          )
        );
        if (run.error?.message) note.append(el('p', 'lfw-hint', run.error.message));
        host.append(note);
      }
    }

    function charactersView(host) {
      const payload = artifactObject('characters');
      const characters = Array.isArray(payload.characters) ? payload.characters : [];
      const relationships = Array.isArray(payload.relationships) ? payload.relationships : [];
      if (!characters.length) {
        emptyState(
          host,
          '还没有人物卡',
          '完成「人物、关系与责任资产」阶段并确认后，人物会出现在这里。'
        );
        return;
      }
      if (selectedCharacter >= characters.length) selectedCharacter = 0;
      const { master, detail } = splitLayout(host, 'lfw-characters');
      const bar = el('div', 'lfw-master-head');
      bar.append(el('strong', '', `人物 · ${characters.length}`), el('small', '', '角色卡'));
      master.append(bar);
      characters.forEach((character, index) => {
        const button = el(
          'button',
          'lfw-master-item' + (index === selectedCharacter ? ' is-active' : '')
        );
        button.type = 'button';
        button.append(
          el('strong', '', character.name || '未命名'),
          el('small', '', character.role || '角色')
        );
        button.addEventListener('click', () => {
          selectedCharacter = index;
          renderBody();
        });
        master.append(button);
      });
      const character = characters[selectedCharacter] || {};
      detail.append(
        el('h3', '', character.name || '未命名'),
        el('p', 'lfw-hint', character.role || '角色卡')
      );
      const fields = el('div', 'lfw-fields');
      for (const [key, value] of Object.entries(character)) {
        if (['name', 'role'].includes(key)) continue;
        const section = el('section', 'lfw-field');
        section.append(el('h4', '', FIELD_LABELS[key] || key), el('p', '', renderInline(value)));
        fields.append(section);
      }
      detail.append(fields);
      const related = relationships.filter((item) =>
        String(item?.pair || '').includes(String(character.name || ''))
      );
      if (related.length) {
        const box = el('section', 'lfw-field');
        box.append(el('h4', '', '关系'));
        for (const item of related)
          box.append(el('p', '', `${item.pair || ''}${item.tension ? ' · ' + item.tension : ''}`));
        detail.append(box);
      }
    }

    function worldviewView(host) {
      const payload = artifactObject('world');
      const categories = [
        ['worldRules', '世界规则'],
        ['locations', '地点'],
        ['institutions', '组织与机构'],
        ['costsAndLimits', '代价与限制'],
        ['objects', '责任资产'],
        ['continuityThreads', '延续线索']
      ].filter(([key]) => Array.isArray(payload[key]) && payload[key].length);
      if (!categories.length) {
        emptyState(
          host,
          '还没有世界观条目',
          '完成「世界、地图与规则」阶段并确认后，条目会出现在这里。'
        );
        return;
      }
      if (selectedWorld >= categories.length) selectedWorld = 0;
      const { master, detail } = splitLayout(host, 'lfw-world');
      const bar = el('div', 'lfw-master-head');
      bar.append(el('strong', '', '世界观'), el('small', '', '设定与沉淀'));
      master.append(bar);
      categories.forEach(([key, label], index) => {
        const button = el(
          'button',
          'lfw-master-item' + (index === selectedWorld ? ' is-active' : '')
        );
        button.type = 'button';
        button.append(el('strong', '', label), el('small', '', `${payload[key].length} 条`));
        button.addEventListener('click', () => {
          selectedWorld = index;
          renderBody();
        });
        master.append(button);
      });
      const [key, label] = categories[selectedWorld];
      detail.append(el('h3', '', label), el('p', 'lfw-hint', `已确认 ${payload[key].length} 条`));
      const list = el('div', 'lfw-world-list');
      payload[key].forEach((item, index) => {
        const card = el('article', 'lfw-world-item');
        card.append(el('span', 'lfw-world-no', String(index + 1)), el('p', '', renderInline(item)));
        list.append(card);
      });
      detail.append(list);
    }

    function settingsView(host) {
      const brief = artifactObject('project_brief');
      const tabs = [
        ['theme', '主题锚点', ['premise', 'readerPromise', 'coreConflict', 'narrativeMode']],
        ['constraints', '创作约束', ['scope', 'targetWords', 'targetVolumes', 'market']],
        ['style', '风格 DNA', ['style', 'voice', 'tone', 'prose']]
      ];
      const available = tabs.filter(([, , keys]) =>
        keys.some((key) => brief[key] !== undefined || project?.creation?.[key] !== undefined)
      );
      if (!available.length) {
        const artifact = latestArtifact('project_brief');
        const text = artifactText(artifact).trim();
        if (text) {
          const card = el('div', 'lfw-card');
          card.append(
            el('h3', '', artifact.title || '立项与设定'),
            el('pre', 'lfw-pre', text.slice(0, 20000))
          );
          host.append(card);
        } else emptyState(host, '还没有设定', '立项与风格确定后会显示在这里。');
        return;
      }
      if (!available.some(([key]) => key === selectedSetting)) selectedSetting = available[0][0];
      const bar = el('div', 'lfw-settings-tabs');
      for (const [key, label] of available) {
        const button = el(
          'button',
          'lfw-settings-tab' + (key === selectedSetting ? ' is-active' : ''),
          label
        );
        button.type = 'button';
        button.addEventListener('click', () => {
          selectedSetting = key;
          renderBody();
        });
        bar.append(button);
      }
      host.append(bar);
      const tab = available.find(([key]) => key === selectedSetting) || available[0];
      const card = el('section', 'lfw-card');
      card.append(el('h3', '', tab[1]));
      const fields = el('div', 'lfw-fields');
      for (const key of tab[2]) {
        const value = brief[key] ?? project?.creation?.[key];
        if (value === undefined || value === null || value === '') continue;
        const section = el('section', 'lfw-field');
        section.append(el('h4', '', FIELD_LABELS[key] || key), el('p', '', renderInline(value)));
        fields.append(section);
      }
      if (!fields.childElementCount) card.append(el('p', 'lfw-hint', '这一组暂时没有内容。'));
      card.append(fields);
      host.append(card);
    }

    function latestArtifact(step) {
      if (step === 'story_blocks' && run?.longform?.schema)
        return workflowStep(step).artifact || null;
      const items = (run?.artifacts || []).filter((a) => a && a.stepId === step);
      return items.length ? items[items.length - 1] : null;
    }

    function artifactText(artifact) {
      if (!artifact) return '';
      const cached = contents.get(artifact.id);
      return typeof cached === 'string' ? cached : '';
    }

    function artifactObject(step) {
      const artifact = latestArtifact(step);
      const payload = artifact ? parsePayload(artifactText(artifact)) : null;
      return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    }

    function formatNumber(value) {
      const n = Number(value);
      return Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
    }

    function metric(label, value, sub) {
      const card = el('div', 'lfw-metric');
      card.append(el('span', 'lfw-metric-label', label), el('strong', '', value));
      if (sub) card.append(el('small', '', sub));
      return card;
    }

    function splitLayout(host, className) {
      const layout = el('div', 'lfw-split ' + (className || ''));
      const master = el('aside', 'lfw-master');
      const detail = el('section', 'lfw-detail');
      layout.append(master, detail);
      host.append(layout);
      return { layout, master, detail };
    }

    function openLibraryRoute(routeName) {
      if (ctx.navigate) void ctx.navigate(routeName);
      else window.dispatchEvent(new CustomEvent('sj-navigate', { detail: { route: routeName } }));
    }

    function artifactView(host, step, heading) {
      const artifact = latestArtifact(step);
      if (!artifact) {
        emptyState(host, `还没有${heading}`, '完成对应阶段并确认后，内容会显示在这里。');
        return;
      }
      const card = el('div', 'lfw-card');
      card.append(el('h3', '', artifact.title || heading));
      const payload = parsePayload(artifactText(artifact));
      if (payload && typeof payload === 'object') {
        if (Array.isArray(payload)) {
          card.append(renderValue(payload));
        } else {
          const entries = Object.entries(payload);
          if (!entries.length) card.append(el('p', 'lfw-hint', '（本阶段产物为空）'));
          for (const [key, value] of entries) {
            const section = el('section', 'lfw-section');
            section.append(el('h4', '', FIELD_LABELS[key] || key), renderValue(value));
            card.append(section);
          }
        }
      } else {
        const text = String(artifactText(artifact)).trim();
        card.append(el('pre', 'lfw-pre', text ? text.slice(0, 20000) : '（本阶段产物为空）'));
      }
      host.append(card);
    }

    let plotEditing = false;
    let plotDraft = null;
    let plotError = '';
    let plotSaving = false;
    let savedPlotRecovery = null;
    let blockedPlotRecovery = false;

    const plotRecoveryStorage = global.SJLocalStorage;
    const plotAccount = global.SJAccess?.accountId?.() || null;
    function plotRecoveryKey() {
      return (
        'reignix.close-draft.long-plot.' +
        encodeURIComponent(plotAccount || 'guest') +
        '.' +
        encodeURIComponent(project.id) +
        '.' +
        encodeURIComponent(run?.id || 'pending')
      );
    }
    const plotChanged = () =>
      !!plotDraft && JSON.stringify(plotDraft.payload) !== plotDraft.original;
    const plotSnapshot = () =>
      JSON.stringify({ sourceSha: plotDraft.sourceSha, payload: plotDraft.payload });
    function restorePlotDraft(artifact, payload) {
      if (plotDraft || !artifact || !payload) return;
      try {
        const snapshot = plotRecoveryStorage?.getItem(plotRecoveryKey());
        const recovered = JSON.parse(snapshot || 'null');
        if (
          recovered?.sourceSha !== artifact.sha256 ||
          !Array.isArray(recovered.payload?.blocks) ||
          !Array.isArray(recovered.payload?.atoms)
        ) {
          if (snapshot) blockedPlotRecovery = true;
          return;
        }
        ensurePlotDraft(artifact, payload).payload = recovered.payload;
        savedPlotRecovery = snapshot;
        plotEditing = true;
      } catch {
        blockedPlotRecovery = true;
      }
    }
    function preservePlotDraft() {
      if (!plotChanged()) {
        if (plotDraft) clearPlotRecovery();
        return;
      }
      const snapshot = plotSnapshot();
      if (snapshot === savedPlotRecovery) return;
      if (blockedPlotRecovery)
        throw new Error('已保留其他剧情版本的恢复草稿。请用保存按钮保留当前版本。');
      if (new TextEncoder().encode(snapshot).byteLength > 512 * 1024)
        throw new Error('剧情排布恢复草稿超过 512 KB，请使用保存按钮。');
      if (!plotRecoveryStorage?.saveDraft) throw new Error('剧情排布草稿暂时无法写入资料目录。');
      plotRecoveryStorage.saveDraft(plotRecoveryKey(), snapshot);
      savedPlotRecovery = snapshot;
    }
    function clearPlotRecovery() {
      if (!savedPlotRecovery) return;
      plotRecoveryStorage.saveDraft(plotRecoveryKey(), null);
      savedPlotRecovery = null;
    }

    function ensurePlotDraft(artifact, payload) {
      if (plotDraft) return plotDraft;
      plotDraft = {
        runId: run.id,
        sourceSha: artifact.sha256,
        original: JSON.stringify(payload),
        payload: JSON.parse(JSON.stringify(payload))
      };
      return plotDraft;
    }

    function checkpointPlot() {
      const notice = container.querySelector('[data-plot-draft-checkpoint]');
      try {
        preservePlotDraft();
        if (notice) notice.textContent = '';
      } catch (error) {
        if (notice) notice.textContent = error.message;
      }
    }

    function inputBox(value, onChange, multiline = false) {
      const control = el(multiline ? 'textarea' : 'input', 'lfw-input');
      if (multiline) control.rows = 2;
      control.value = value === undefined || value === null ? '' : String(value);
      control.addEventListener('input', () => {
        onChange(control.value);
        checkpointPlot();
      });
      return control;
    }

    function plotEditor(host, draft) {
      const payload = draft.payload;
      const card = el('div', 'lfw-card');
      const bar = el('div', 'lfw-edit-bar');
      const save = el(
        'button',
        'lfw-btn lfw-btn-primary',
        plotSaving ? '正在保存…' : '保存剧情排布'
      );
      save.type = 'button';
      save.disabled = plotSaving;
      save.addEventListener('click', () => void savePlot());
      const cancel = el('button', 'lfw-btn', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        try {
          clearPlotRecovery();
        } catch (error) {
          plotError = error.message;
          renderBody();
          return;
        }
        plotEditing = false;
        plotDraft = null;
        plotError = '';
        renderBody();
      });
      bar.append(save, cancel);
      card.append(bar);
      const recoveryStatus = el('p', 'lfw-hint', '');
      recoveryStatus.dataset.plotDraftCheckpoint = '';
      recoveryStatus.setAttribute('role', 'status');
      card.append(recoveryStatus);
      if (savedPlotRecovery) card.append(el('p', 'lfw-hint', '已保留本机剧情排布草稿。'));
      if (plotError) {
        const alert = el('div', 'lfw-alert');
        alert.append(el('h3', '', '未能保存'), el('p', '', plotError));
        card.append(alert);
      }
      const nextId = (prefix, list) => {
        const pattern = new RegExp('^' + prefix + '(\\d+)$');
        let max = 0;
        for (const item of list) {
          const match = pattern.exec(String(item && item.id ? item.id : ''));
          if (match) max = Math.max(max, Number(match[1]));
        }
        return prefix + (max + 1);
      };
      const addBlock = el('button', 'lfw-btn', '新增剧情线');
      addBlock.type = 'button';
      addBlock.addEventListener('click', () => {
        payload.blocks.push({
          id: nextId('B', payload.blocks),
          goal: '',
          counteraction: '',
          cost: '',
          consequence: '',
          atomIds: []
        });
        renderBody();
        checkpointPlot();
      });
      bar.append(addBlock);
      for (const block of payload.blocks) {
        const box = el('article', 'lfw-block');
        const head = el('header', 'lfw-block-head');
        head.append(el('strong', '', block.id), el('span', '', '剧情线'));
        const dropBlock = el('button', 'lfw-btn lfw-btn-mini', '删除');
        dropBlock.type = 'button';
        dropBlock.addEventListener('click', () => {
          const index = payload.blocks.indexOf(block);
          if (index >= 0) payload.blocks.splice(index, 1);
          renderBody();
          checkpointPlot();
        });
        head.append(dropBlock);
        box.append(head);
        const rows = el('div', 'lfw-edit-rows');
        for (const [key, label] of [
          ['goal', '目标'],
          ['counteraction', '对抗'],
          ['cost', '代价'],
          ['consequence', '后果']
        ]) {
          const row = el('label', 'lfw-edit-row');
          row.append(
            el('span', '', label),
            inputBox(block[key], (value) => (block[key] = value), true)
          );
          rows.append(row);
        }
        box.append(rows);
        const ids = Array.isArray(block.atomIds) ? block.atomIds : [];
        const list = el('ol', 'lfw-atoms');
        for (const id of ids) {
          const atom = payload.atoms.find((item) => item.id === id);
          if (!atom) continue;
          const li = el('li', 'lfw-atom lfw-atom-edit');
          const atomHead = el('div', 'lfw-atom-head');
          atomHead.append(el('span', 'lfw-atom-id', id));
          const dropAtom = el('button', 'lfw-btn lfw-btn-mini', '删除原子');
          dropAtom.type = 'button';
          dropAtom.addEventListener('click', () => {
            const atomIndex = payload.atoms.indexOf(atom);
            if (atomIndex >= 0) payload.atoms.splice(atomIndex, 1);
            block.atomIds = (block.atomIds || []).filter((ref) => ref !== id);
            renderBody();
            checkpointPlot();
          });
          atomHead.append(dropAtom);
          li.append(atomHead);
          const fields = el('div', 'lfw-atom-fields');
          for (const [key, label] of [
            ['cause', '因'],
            ['action', '动作'],
            ['consequence', '果']
          ]) {
            const row = el('label', 'lfw-edit-row');
            row.append(
              el('span', '', label),
              inputBox(atom[key], (value) => (atom[key] = value))
            );
            fields.append(row);
          }
          li.append(fields);
          list.append(li);
        }
        if (list.childElementCount) box.append(list);
        const addAtom = el('button', 'lfw-btn lfw-btn-mini', '新增原子');
        addAtom.type = 'button';
        addAtom.addEventListener('click', () => {
          const id = nextId('A', payload.atoms);
          payload.atoms.push({ id, cause: '', action: '', consequence: '' });
          block.atomIds = [...(block.atomIds || []), id];
          renderBody();
          checkpointPlot();
        });
        box.append(addAtom);
        card.append(box);
      }
      if (!payload.blocks.length) {
        const empty = el('div', 'lfw-empty');
        empty.append(
          el('h3', '', '剧情排布已清空'),
          el('p', '', '至少保留一条剧情线才能保存；点上方「新增剧情线」继续。')
        );
        card.append(empty);
      }
      host.append(card);
      const note = el(
        'p',
        'lfw-hint',
        '保存会新增一版剧情排布，并把该阶段退回待确认；下游章纲需要基于新版本重新生成。'
      );
      host.append(note);
    }

    async function savePlot() {
      if (!plotDraft || plotSaving) return;
      if (
        plotDraft.runId !== run.id ||
        plotDraft.sourceSha !== latestArtifact('story_blocks')?.sha256
      ) {
        plotError = '剧情排布已切换到其他版本。可先复制本次编辑，再打开当前版本。';
        renderBody();
        return;
      }
      plotSaving = true;
      plotError = '';
      renderBody();
      try {
        await command('longform.plot.save', {
          projectId: project.id,
          id: run.id,
          expectedSha256: plotDraft.sourceSha,
          blocks: plotDraft.payload.blocks,
          atoms: plotDraft.payload.atoms,
          threadDispositions: plotDraft.payload.threadDispositions
        });
        try {
          clearPlotRecovery();
        } catch {}
        plotEditing = false;
        plotDraft = null;
        await load();
      } catch (e) {
        plotError = e?.message || '剧情排布保存失败。';
      } finally {
        plotSaving = false;
        if (!disposed) renderBody();
      }
    }

    function proposalBanner(proposal) {
      const box = el('div', 'lfw-card lfw-proposal');
      box.append(el('h3', '', '助手的剧情提案（未生效）'));
      if (proposal.note) box.append(el('p', 'lfw-hint', String(proposal.note)));
      box.append(
        el(
          'p',
          'lfw-hint',
          `提案包含 ${proposal.payload?.blocks?.length || 0} 条剧情线 / ${proposal.payload?.atoms?.length || 0} 个原子。采用后会新增一版剧情排布，并把该阶段退回待确认。`
        )
      );
      const details = el('details', 'lfw-stage-material');
      details.append(
        el('summary', '', '查看提案的剧情线和原子'),
        el('h4', '', '剧情线'),
        renderValue(proposal.payload.blocks),
        el('h4', '', '原子'),
        renderValue(proposal.payload.atoms)
      );
      box.append(details);
      if (ctx.openAssistant)
        box.append(actionButton('在创作助手处理提案', () => ctx.openAssistant()));
      return box;
    }

    function plotView(host) {
      const artifact = latestArtifact('story_blocks');
      const payload = artifact ? parsePayload(artifactText(artifact)) : null;
      restorePlotDraft(artifact, payload);
      const blocks = Array.isArray(payload?.blocks) ? payload.blocks : [];
      const atoms = Array.isArray(payload?.atoms) ? payload.atoms : [];
      if (plotEditing && (plotDraft || artifact))
        return plotEditor(host, plotDraft || ensurePlotDraft(artifact, payload));

      const characters = Array.isArray(artifactObject('characters').characters)
        ? artifactObject('characters').characters
        : [];
      const board = el('section', 'lfw-card lfw-board');
      const bar = el('div', 'lfw-board-head');
      const heading = el('div');
      heading.append(
        el('h3', '', `第 ${run?.longform?.currentVolume || 1} 卷 · 剧情规划`),
        el(
          'p',
          'lfw-hint',
          `${blocks.length} 条剧情线 · ${atoms.length} 个节点 · ${characters.length} 个已建人物`
        )
      );
      const actions = el('div', 'lfw-edit-bar');
      const refresh = el('button', 'lfw-btn lfw-btn-mini', '刷新');
      refresh.type = 'button';
      refresh.addEventListener('click', () => void load());
      const ask = el('button', 'lfw-btn', '在创作助手排布');
      ask.type = 'button';
      ask.addEventListener('click', () =>
        ctx.openAssistant?.(
          `帮我排布第 ${run?.longform?.currentVolume || 1} 卷的支线节点，先给候选，不要直接改。`
        )
      );
      actions.append(refresh);
      if (blocks.length && ctx.openAssistant) actions.append(ask);
      if (blocks.length) {
        const edit = el('button', 'lfw-btn', '编辑剧情排布');
        edit.type = 'button';
        edit.addEventListener('click', () => {
          plotEditing = true;
          plotError = '';
          plotDraft = null;
          renderBody();
        });
        actions.append(edit);
      }
      bar.append(heading, actions);
      board.append(bar);

      const lf = run.longform || {};
      if (lf.volume || lf.window) {
        const stage = el('div', 'lfw-workflow-actions');
        if (lf.volume)
          stage.append(
            actionButton(`本卷范围：第 ${lf.volume.startChapter}—${lf.volume.endChapter} 章`, () =>
              openGroup(FLOW_STEPS[3])
            )
          );
        if (lf.window)
          stage.append(
            actionButton(`滚动章纲：第 ${lf.window.start}—${lf.window.end} 章`, () =>
              openGroup(FLOW_STEPS[5])
            )
          );
        board.append(stage);
      }
      host.append(board);

      const proposal = run?.longform?.plotProposal;
      if (proposal?.payload) host.append(proposalBanner(proposal));

      if (!blocks.length) {
        const empty = el('div', 'lfw-card lfw-board-empty');
        empty.append(
          el('h3', '', '还没有剧情线'),
          el('p', 'lfw-hint', '完成当前卷的故事块与因果原子后，可以在这里排布和编辑。'),
          actionButton('查看剧情排布阶段', () => openGroup(FLOW_STEPS[4]))
        );
        host.append(empty);
        return;
      }

      const atomById = new Map(atoms.map((atom) => [atom?.id, atom]));
      const plot = el('section', 'lfw-card lfw-board');
      const plotHead = el('div', 'lfw-board-head');
      plotHead.append(
        el('div', '', ''),
        (() => {
          const count = el('p', 'lfw-hint', `${blocks.length} 条剧情线 · ${atoms.length} 个节点`);
          return count;
        })()
      );
      plotHead.firstElementChild.append(
        el('h3', '', '剧情排布'),
        el('p', 'lfw-hint', '可编辑每条剧情线的目标、对抗、代价、后果和原子节点。')
      );
      plot.append(plotHead);
      const lanes = el('div', 'lfw-lanes');
      for (const block of blocks) {
        const lane = el('article', 'lfw-lane');
        const laneHead = el('header', 'lfw-lane-head');
        const title = el('div', 'lfw-lane-title');
        title.append(
          el('span', 'lfw-lane-dot'),
          el('strong', '', String(block?.id || '未命名剧情线')),
          el(
            'span',
            'lfw-lane-count',
            `${Array.isArray(block?.atomIds) ? block.atomIds.length : 0} 节点`
          )
        );
        if (block?.goal) title.append(el('small', '', String(block.goal)));
        laneHead.append(title);
        lane.append(laneHead);
        const facts = el('div', 'lfw-lane-facts');
        for (const [key, label] of [
          ['counteraction', '对抗'],
          ['cost', '代价'],
          ['consequence', '后果']
        ]) {
          if (block?.[key])
            facts.append(el('span', 'lfw-lane-fact', `${label}：${String(block[key])}`));
        }
        if (facts.childElementCount) lane.append(facts);
        const ids = Array.isArray(block?.atomIds) ? block.atomIds : [];
        const rail = el('div', 'lfw-node-rail');
        if (!ids.length) rail.append(el('p', 'lfw-hint', '这条线还没有节点。'));
        for (const id of ids) {
          const atom = atomById.get(id) || {};
          const node = el('article', 'lfw-node');
          node.append(
            el('span', 'lfw-node-id', String(id)),
            el('strong', '', String(atom.action || atom.cause || '节点')),
            el(
              'small',
              '',
              [
                atom.cause ? `因：${atom.cause}` : '',
                atom.consequence ? `果：${atom.consequence}` : ''
              ]
                .filter(Boolean)
                .join(' · ') || '阶段产物未提供详情'
            )
          );
          rail.append(node);
        }
        lane.append(rail);
        lanes.append(lane);
      }
      plot.append(lanes);
      host.append(plot);
      if (payload?.threadDispositions) {
        const extra = el('div', 'lfw-card');
        extra.append(el('h3', '', '线索处置'), renderValue(payload.threadDispositions));
        host.append(extra);
      }
    }

    function graphView(host) {
      const payload = artifactObject('characters');
      const relationships = Array.isArray(payload.relationships) ? payload.relationships : [];
      if (!relationships.length) {
        emptyState(
          host,
          '还没有可显示的人物关系',
          '完成「世界、地图与规则 / 人物、关系与责任资产」阶段后，已确认的关系会出现在这里。'
        );
        return;
      }
      const names = [];
      const edges = [];
      for (const item of relationships) {
        const pair = String(item?.pair || '');
        const parts = pair.split(/\s*[-—→/]\s*/).filter(Boolean);
        if (parts.length >= 2) {
          for (const part of parts.slice(0, 2)) if (!names.includes(part)) names.push(part);
          edges.push({ from: parts[0], to: parts[1], label: String(item?.tension || '') });
        } else if (!names.includes(pair)) names.push(pair);
      }
      const card = el('div', 'lfw-card');
      card.append(
        el('h3', '', `人物关系图谱 · ${names.length} 个节点 / ${edges.length} 条关系`),
        el('p', 'lfw-hint', '节点与连线来自已确认的人物关系；没有写明的关联不会被推断。')
      );
      const graph = el('div', 'lfw-graph-canvas');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 720 420');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', '人物关系图谱');
      const positions = new Map();
      names.forEach((name, index) => {
        const angle = (Math.PI * 2 * index) / Math.max(names.length, 1) - Math.PI / 2;
        positions.set(name, {
          x: 360 + Math.cos(angle) * 260,
          y: 205 + Math.sin(angle) * 145
        });
      });
      for (const edge of edges) {
        const from = positions.get(edge.from);
        const to = positions.get(edge.to);
        if (!from || !to) continue;
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', String(from.x));
        line.setAttribute('y1', String(from.y));
        line.setAttribute('x2', String(to.x));
        line.setAttribute('y2', String(to.y));
        line.setAttribute('class', 'lfw-edge');
        svg.append(line);
        if (edge.label) {
          const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
          title.textContent = edge.label;
          line.append(title);
        }
      }
      for (const name of names) {
        const point = positions.get(name);
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('cx', String(point.x));
        circle.setAttribute('cy', String(point.y));
        circle.setAttribute('r', '34');
        circle.setAttribute('class', 'lfw-node-circle');
        const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label.setAttribute('x', String(point.x));
        label.setAttribute('y', String(point.y + 4));
        label.setAttribute('text-anchor', 'middle');
        label.textContent = name.length > 4 ? name.slice(0, 4) + '…' : name;
        group.append(circle, label);
        svg.append(group);
      }
      graph.append(svg);
      card.append(graph);
      host.append(card);
      const list = el('div', 'lfw-card');
      list.append(el('h3', '', '关系条目'));
      for (const item of relationships) {
        const row = el('p', 'lfw-relation');
        row.append(el('strong', '', String(item?.pair || renderInline(item))));
        if (item?.tension) row.append(el('span', '', ' · ' + String(item.tension)));
        list.append(row);
      }
      host.append(list);
    }

    function decisionsView(host) {
      const gates = run?.longform?.gates;
      const entries = gates && typeof gates === 'object' ? Object.entries(gates) : [];
      if (!entries.length) {
        emptyState(
          host,
          '还没有阶段确认记录',
          '每个阶段由你确认后，这里会留下确认状态与审读意见。'
        );
        return;
      }
      const card = el('div', 'lfw-card');
      card.append(el('h3', '', `阶段确认 · ${entries.length} 项`));
      const list = el('ul', 'lfw-list');
      for (const [key, gate] of entries) {
        const stage = String(key).split(':')[0];
        const title = stageTitle(stage);
        const scope = key.split(':').slice(1);
        const row = el('li', 'lfw-gate');
        row.append(
          el('strong', '', title),
          el(
            'span',
            'lfw-gate-state',
            {
              approved: '已确认',
              reviewed: '待确认',
              candidate: '待审读',
              needs_review: '待修改'
            }[gate?.status] || '待处理'
          )
        );
        if (scope[0])
          row.append(
            el(
              'small',
              'lfw-hint',
              `第 ${scope[0]} 卷${scope[1] ? ` · 从第 ${scope[1]} 章起` : ''}`
            )
          );
        const artifact = run.artifacts?.find((item) => item.id === gate?.artifactId);
        if (gate?.review) {
          const review = gate.review;
          const visible = {};
          const readableIssues = (items) =>
            (Array.isArray(items) ? items : [])
              .map((issue) => {
                if (typeof issue === 'string') return issue;
                if (!issue || typeof issue !== 'object') return null;
                const fields = {};
                for (const [label, value] of [
                  ['意见', issue.reason || issue.message || issue.summary],
                  ['建议', issue.suggestion || issue.recommendation],
                  ['原文依据', issue.quote]
                ])
                  if (typeof value === 'string' && value.trim()) fields[label] = value;
                return Object.keys(fields).length ? fields : null;
              })
              .filter(Boolean);
          for (const key of ['summary', 'verdict'])
            if (typeof review[key] === 'string' && review[key].trim()) visible[key] = review[key];
          if (typeof review.passed === 'boolean')
            visible.passed = review.passed ? '模型审读通过，仍需作者确认' : '仍有意见待处理';
          const issues = readableIssues(review.issues);
          if (issues.length) visible.issues = issues;
          const pending = readableIssues(review.quality?.pendingSubstantiveFeedback);
          const sourceMatches =
            typeof review.artifactSha256 === 'string' && review.artifactSha256 === artifact?.sha256;
          if (typeof review.modelReviewPassed === 'boolean')
            visible['模型审读结论'] = !sourceMatches
              ? '此审读记录未绑定当前材料，请重新核对。'
              : pending.length
                ? '仍有待处理问题，需处理后再确认。'
                : review.modelReviewPassed
                  ? '模型审读已通过，仍需作者阅读确认。'
                  : '当前模型审读尚未通过。';
          const scores = (
            Array.isArray(review.scores) ? review.scores : review.quality?.scores || []
          )
            .filter(
              (score) =>
                score.valid === true &&
                Number.isFinite(score.score) &&
                score.score >= 0 &&
                score.score <= 100
            )
            .map(
              (score, index) =>
                `第 ${Number.isSafeInteger(score.seat) && score.seat > 0 ? score.seat : index + 1} 位编辑：${score.score} / 100`
            );
          if (scores.length) visible[sourceMatches ? '当前编辑评分' : '历史评分记录'] = scores;
          if (pending.length) visible['待处理问题'] = pending;
          if (Object.keys(visible).length) row.append(renderValue(visible));
          else row.append(el('p', 'lfw-hint', '审读记录已保存；请打开阶段材料查看内容并确认。'));
        }
        if (artifact) row.append(stageMaterial(artifact));
        list.append(row);
      }
      card.append(list);
      host.append(card);
    }

    function logView(host) {
      const artifacts = (run?.artifacts || []).filter((a) => a && a.stepId);
      if (!artifacts.length) {
        emptyState(host, '还没有创作记录', '每个阶段产出的稿件会按时间顺序记在这里。');
        return;
      }
      const sorted = [...artifacts].sort((a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
      );
      const card = el('div', 'lfw-card');
      card.append(el('h3', '', `创作日志 · ${sorted.length} 条产出`));
      const list = el('ol', 'lfw-timeline');
      for (const item of sorted) {
        const stage = item.stepId === 'skill_manifest' ? '写作技能' : stageTitle(item.stepId);
        const row = el('li', 'lfw-timeline-item');
        row.append(
          el('span', 'lfw-time', formatTime(item.createdAt)),
          el('span', 'lfw-stage-name', stage),
          el('span', '', String(item.title || '')),
          el('small', '', String(item.sha256 || '').slice(0, 8))
        );
        row.append(stageMaterial(item));
        list.append(row);
      }
      card.append(list);
      host.append(card);
    }

    function chaptersView(host) {
      const lf = run.longform || {};
      const status = el('section', 'lfw-card lfw-chapter-status');
      status.append(
        el('h3', '', '章节创作'),
        el(
          'p',
          'lfw-hint',
          manuscriptNotice ||
            (lf.complete
              ? '末卷复盘已确认，可阅读已采用正文。'
              : run.message || '先确认本卷规划和当前章执行卡，再写作、审阅和采用正文。')
        )
      );
      const workflowActions = el('div', 'lfw-workflow-actions');
      workflowActions.append(actionButton('查看章纲与执行卡', () => openGroup(FLOW_STEPS[5])));
      if (!lf.complete && ctx.openAssistant)
        workflowActions.append(actionButton('打开创作助手', () => ctx.openAssistant()));
      status.append(workflowActions);
      host.append(status);
      const parsed = splitChapters(manuscript);
      if (!parsed.length) {
        emptyState(
          host,
          '还没有可读的章节正文',
          '每章正文经你确认采用后，会按顺序出现在这里；若刚生成，请刷新本页。'
        );
        return;
      }
      if (selectedChapter >= parsed.length) selectedChapter = 0;
      const total = parsed.reduce((sum, c) => sum + c.characters, 0);
      const { master, detail } = splitLayout(host, 'lfw-chapters');
      const bar = el('div', 'lfw-master-head');
      bar.append(
        el('strong', '', '任务保留的章节'),
        el('small', '', `${parsed.length} 章 · ${formatNumber(total)} 字`)
      );
      master.append(bar);
      const chapterStatus = (chapter) =>
        manuscriptNotice
          ? '任务保留稿'
          : Number.isInteger(lf.committedChapterCount) && chapter.number <= lf.committedChapterCount
            ? '已确认'
            : '待采用';
      parsed.forEach((chapter, index) => {
        const button = el(
          'button',
          'lfw-master-item' + (index === selectedChapter ? ' is-active' : '')
        );
        button.type = 'button';
        button.append(
          el('strong', '', `第 ${chapter.number} 章${chapter.title ? ' · ' + chapter.title : ''}`),
          el('small', '', `${formatNumber(chapter.characters)} 字 · ${chapterStatus(chapter)}`)
        );
        button.addEventListener('click', () => {
          selectedChapter = index;
          renderBody();
        });
        master.append(button);
      });
      const chapter = parsed[selectedChapter];
      const chapterBody = el('pre', 'lfw-chapter-body', chapter.body);
      detail.append(
        el('h3', '', `第 ${chapter.number} 章${chapter.title ? ' · ' + chapter.title : ''}`),
        el('p', 'lfw-hint', `${formatNumber(chapter.characters)} 字 · ${chapterStatus(chapter)}`)
      );
      global.SJWritingCraft?.mountWorkbenchToolbar?.(detail, {
        kind: 'long',
        scopeKey: `long-${project?.id || 'default'}`,
        getText: () => chapter.body,
        getTitle: () =>
          `${project?.name || '中长篇'}-第${chapter.number}章${chapter.title ? '-' + chapter.title : ''}`,
        getCharacters: () => {
          const card = findMaterial(materials, 'characters');
          const payload = parsePayload(card?.content || '');
          const list = Array.isArray(payload?.characters) ? payload.characters : [];
          return list.map((c) => c?.name || c?.title).filter(Boolean);
        },
        selectionContainer: chapterBody
      });
      detail.append(chapterBody);
    }

    function dissectionView(host) {
      const works = dissections?.works || [];
      const reports = dissections?.reports || [];
      const text = String(project?.documents?.dissection || '').trim();
      if (!works.length && !reports.length && !text) {
        emptyState(
          host,
          '还没有拆解记录',
          '打开左侧「拆书库」导入整本小说，或在作品总览保存对标拆解。'
        );
        return;
      }
      const head = el('div', 'lfw-card');
      const bar = el('div', 'lfw-edit-bar');
      const open = el('button', 'lfw-btn lfw-btn-primary', '打开拆书库');
      open.type = 'button';
      open.addEventListener('click', () => openLibraryRoute('dissections'));
      const assets = el('button', 'lfw-btn', '打开资产库');
      assets.type = 'button';
      assets.addEventListener('click', () => openLibraryRoute('assets'));
      bar.append(open, assets);
      head.append(
        el('h3', '', `拆书库 · ${works.length} 本 / ${reports.length} 份报告`),
        el('p', 'lfw-hint', '整本拆书和报告保存在本机，可在拆书库中查看章节、模块元素和六维报告。'),
        bar
      );
      host.append(head);
      if (works.length) {
        const grid = el('div', 'lfw-dissection-grid');
        for (const work of works.slice(0, 8)) {
          const card = el('button', 'lfw-dissection-card');
          card.type = 'button';
          card.append(
            el('strong', '', work.title),
            el(
              'p',
              '',
              `${formatNumber(work.chapterCount)} 章 · ${formatNumber(work.totalWords)} 字`
            ),
            el('small', '', work.calibrationStatus === 'extracted' ? '已拆解' : '未拆解')
          );
          card.addEventListener('click', () => openLibraryRoute('dissections'));
          grid.append(card);
        }
        host.append(grid);
      }
      if (text) {
        const card = el('div', 'lfw-card');
        card.append(el('h3', '', '本书对标拆解'), el('pre', 'lfw-pre', text.slice(0, 20000)));
        host.append(card);
      }
    }

    function renderBody() {
      body.replaceChildren();
      if (loading) {
        body.append(el('p', 'lfw-hint', '正在读取长篇数据…'));
        return;
      }
      if (error) {
        const box = el('div', 'lfw-empty');
        box.append(el('h3', '', '读取失败'), el('p', '', error));
        body.append(box);
        return;
      }
      if (!run) {
        emptyState(
          body,
          '这部作品还没有长篇流程记录',
          '这部旧作品和已写正文仍然保留。可以新建长篇创作项目，填写已有故事设定后开始规划。'
        );
        body.append(
          actionButton('新建长篇创作项目', () => openLibraryRoute('long-start'), true),
          actionButton('返回我的作品', () => openLibraryRoute('projects'))
        );
        return;
      }
      if (tab === 'material' && material) return renderMaterial(body);
      const item = TABS.find((t) => t.key === tab) || TABS[0];
      if (item.key === 'overview') return overviewView(body);
      if (item.key === 'plot') return plotView(body);
      if (item.key === 'characters') return charactersView(body);
      if (item.key === 'worldview') return worldviewView(body);
      if (item.key === 'settings') return settingsView(body);
      if (item.key === 'graph') return graphView(body);
      if (item.key === 'decisions') return decisionsView(body);
      if (item.key === 'log') return logView(body);
      if (item.key === 'chapters') return chaptersView(body);
      if (item.key === 'dissection') return dissectionView(body);
      if (item.step) return artifactView(body, item.step, item.label);
      emptyState(body, item.label + '正在接入', '该板块暂未接入，后续批次补齐。');
    }

    function runSignature(value) {
      return [
        value?.id,
        value?.status,
        value?.longform?.stage,
        value?.longform?.currentVolume,
        value?.longform?.committedChapterCount,
        value?.longform?.pendingGateKey,
        value?.awaitingApproval?.sha256,
        value?.artifacts?.at(-1)?.id,
        value?.longform?.plotProposal?.id,
        value?.message
      ].join(':');
    }

    function synchronizeRun(nextRun) {
      if (disposed || !nextRun?.id || runSignature(run) === runSignature(nextRun)) return;
      void load({ quiet: true, snapshot: nextRun });
    }

    async function pollRun() {
      if (pollingRun || loading || !['queued', 'running'].includes(run?.status)) return;
      pollingRun = true;
      try {
        const next = await command('longform.get', { projectId: project.id, id: run.id });
        synchronizeRun(next);
      } catch {
        // The explicit refresh action surfaces a read error and lets the user retry.
      } finally {
        pollingRun = false;
      }
    }

    async function load({ quiet = false, snapshot = null } = {}) {
      const epoch = ++loadEpoch;
      if (!quiet) loading = true;
      error = '';
      if (!quiet) renderBody();
      try {
        const nextCatalog = catalog || (await command('longform.catalog', {}));
        const list = snapshot
          ? null
          : await command('longform.list', { projectId: project.id, view: 'summary' });
        const items = Array.isArray(list?.items) ? list.items : [];
        const id =
          snapshot?.id || items.find((item) => item.id === selectedRunId)?.id || items[0]?.id;
        const nextRun =
          snapshot || (id ? await command('longform.get', { projectId: project.id, id }) : null);
        const nextContents = new Map();
        let nextBody = null;
        if (nextRun) {
          const wanted = ['project_brief', 'world', 'characters', 'story_blocks'];
          for (const step of wanted) {
            const storyGate =
              nextRun.longform?.gates?.[`story_blocks:${nextRun.longform.currentVolume}`];
            const artifact =
              step === 'story_blocks' && nextRun.longform?.schema
                ? nextRun.artifacts?.find((item) => item.id === storyGate?.artifactId)
                : nextRun.artifacts?.findLast((item) => item?.stepId === step);
            if (!artifact) continue;
            const detail = await command('longform.artifact', {
              projectId: project.id,
              id,
              artifactId: artifact.id
            }).catch(() => null);
            if (detail && typeof detail.content === 'string')
              nextContents.set(artifact.id, detail.content);
          }
          nextBody = await command('longform.manuscript', {
            projectId: project.id,
            id,
            part: 'body'
          }).catch(() => null);
        }
        const [nextLibrary, nextDissections] = await Promise.all([
          command('library.summary', {}).catch(() => null),
          command('library.dissections.list', {}).catch(() => null)
        ]);
        if (disposed || epoch !== loadEpoch) return;
        catalog = nextCatalog;
        run = nextRun;
        selectedRunId = id;
        contents = nextContents;
        manuscript = typeof nextBody?.content === 'string' ? nextBody.content : '';
        manuscriptNotice = nextBody?.notice || '';
        library = nextLibrary;
        dissections = nextDissections;
        ctx.onRun?.(run);
      } catch (e) {
        if (disposed || epoch !== loadEpoch) return;
        error = e?.message || '长篇数据读取失败。';
      } finally {
        if (!disposed && epoch === loadEpoch) {
          loading = false;
          renderHead();
          renderTabs();
          renderBody();
        }
      }
    }

    renderHead();
    renderTabs();
    renderBody();
    void load();
    const runPollTimer = setInterval(() => {
      if (!document.hidden) void pollRun();
    }, 2400);

    return {
      dispose() {
        disposed = true;
        clearInterval(runPollTimer);
        container.replaceChildren();
      },
      refresh: () => load({ quiet: true }),
      openArtifact,
      isSavingDraft: () => plotSaving,
      preserveDraft: preservePlotDraft,
      hasUnsaved: (forDesktopClose = false) =>
        plotSaving || (plotChanged() && (!forDesktopClose || plotSnapshot() !== savedPlotRecovery))
    };
  }

  global.SJLongWorkbench = { mount, TABS, splitChapters, parsePayload };
})(window);
