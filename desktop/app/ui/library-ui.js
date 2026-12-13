/* 本机资产桶、资产卡和拆书工作台。 */
(function (global) {
  'use strict';

  const ASSET_PAGE = 50;
  const CHAPTER_PAGE = 60;
  const ELEMENT_PAGE = 80;
  const FILE_LIMIT = 100 * 1024 * 1024;
  const count = (number) => Number(number || 0).toLocaleString('zh-CN');
  const words = (number) => count(number) + ' 字';
  const cardNames = {
    scene: '场景卡',
    story: '故事卡',
    routine: '套路卡',
    villain_chain: '反派链'
  };
  const bucketNames = {
    seed: '种子',
    proposed: '提案待裁决',
    stable: '正式分类',
    retired: '已退役'
  };
  const sampleNames = { hit: '热门样本', cold: '冷门样本', failure: '失败样本' };
  const scopeText = (scope) =>
    scope
      ? scope.chapterFrom === scope.chapterTo
        ? '第 ' + scope.chapterFrom + ' 章'
        : '第 ' + scope.chapterFrom + '–' + scope.chapterTo + ' 章'
      : '';
  const elementNames = {
    character: '人物',
    event: '事件',
    scene: '场景',
    plotline: '剧情线',
    plot_line: '剧情线',
    setting: '世界设定',
    world_setting: '世界设定',
    foreshadowing: '伏笔',
    conflict: '冲突',
    emotion: '情绪',
    technique: '技巧',
    chapter: '章节',
    other: '其他'
  };
  const reportNames = {
    plot_beats: '节拍反推',
    hooks: '钩子时序',
    emotion_arc: '情绪弧线',
    chapter_pattern: '章节模式',
    character_pressure: '角色施压',
    transferability: '可迁移性',
    formula_match: '公式匹配',
    key_insights: '关键洞察',
    learnings: '学习沉淀',
    raw: '原始报告'
  };
  const fieldNames = {
    ...reportNames,
    position_pct: '相对位置（%）',
    position: '位置',
    type: '类型',
    title: '标题',
    description: '说明',
    intensity: '强度',
    score: '评分',
    trigger: '触发事件',
    opening_type: '开篇类型',
    closing_type: '结尾类型',
    retention_rating: '留读评分',
    character: '角色',
    pressure_type: '施压方式',
    obstacle_type: '阻碍类型',
    transferable: '可借鉴内容',
    must_original: '须原创内容',
    verdict: '迁移判断'
  };
  const assetFields = {
    names: {
      ...fieldNames,
      technique: '写作手法',
      origin: '提炼方式',
      provenance: '来源记录',
      workId: '作品编号',
      workTitle: '作品名称',
      elementId: '拆解元素编号',
      elementType: '拆解元素类型',
      chapterFrom: '起始章节',
      chapterTo: '结束章节'
    },
    values: {
      origin: { agent: '助手提炼', imported: '随拆书结果导入' },
      elementType: elementNames
    }
  };
  const fieldName = (key, names = fieldNames) => (Object.hasOwn(names, key) ? names[key] : key);

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function btn(text, action, cls = 'lib-btn') {
    const button = el('button', cls, text);
    button.type = 'button';
    button.addEventListener('click', action);
    return button;
  }
  function active(button, isActive) {
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
    return button;
  }
  function badge(text, cls = '') {
    return el('span', 'lib-badge ' + cls, text);
  }
  function dateText(value) {
    const date = new Date(value);
    return !value || Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleDateString('zh-CN', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        });
  }
  function empty(host, title, copy) {
    const box = el('div', 'lib-empty');
    box.append(el('h3', '', title), el('p', '', copy));
    host.append(box);
  }
  function message(host, copy, error = false) {
    const status = el('p', error ? 'lib-error' : 'lib-hint', copy);
    status.setAttribute('role', error ? 'alert' : 'status');
    host.append(status);
    return status;
  }
  function jsonText(value, fields, key) {
    if (value == null || value === '') return '—';
    if (Array.isArray(value)) return value.map((item) => jsonText(item, fields, key)).join('\n') || '—';
    if (typeof value === 'object')
      return (
        Object.entries(value)
          .map(([name, item]) => fieldName(name, fields?.names) + '：' + jsonText(item, fields, name))
          .join('\n') || '—'
      );
    const choices = fields?.values && Object.hasOwn(fields.values, key) && fields.values[key];
    return choices && Object.hasOwn(choices, value) ? choices[value] : String(value);
  }
  function renderFields(host, content, fields) {
    if (!content || typeof content !== 'object' || Array.isArray(content)) {
      host.append(el('p', 'lib-text', jsonText(content, fields)));
      return;
    }
    for (const [key, value] of Object.entries(content)) {
      const row = el('section', 'lib-field');
      row.append(el('h4', '', fieldName(key, fields?.names)), el('p', '', jsonText(value, fields, key)));
      host.append(row);
    }
  }
  function meta(rows) {
    const list = el('dl', 'lib-meta');
    for (const [label, value] of rows) {
      list.append(el('dt', '', label), el('dd', '', String(value ?? '—')));
    }
    return list;
  }
  function field(label, input, cls = '') {
    const wrap = el('label', 'lib-form-field ' + cls);
    wrap.append(el('span', '', label), input);
    return wrap;
  }
  function input(placeholder, type = 'text') {
    const control = el('input', 'lib-input');
    control.type = type;
    control.placeholder = placeholder;
    return control;
  }
  function select(options, label) {
    const control = el('select', 'lib-input');
    if (label) control.setAttribute('aria-label', label);
    for (const [value, caption] of options) {
      const item = el('option', '', caption);
      item.value = value;
      control.append(item);
    }
    return control;
  }
  function filePicker(label, accept, receive) {
    const picker = el('input', 'lib-file');
    picker.type = 'file';
    picker.accept = accept;
    picker.hidden = true;
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      if (file) void receive(file);
      picker.value = '';
    });
    const open = btn(label, () => picker.click());
    return [open, picker];
  }
  async function fileText(file, extensions) {
    if (!extensions.some((extension) => file.name.toLowerCase().endsWith(extension)))
      throw new Error('请选择 ' + extensions.join(' 或 ') + ' 文件。');
    if (file.size > FILE_LIMIT) throw new Error('文件超过 100 MB。');
    const data = await file.arrayBuffer();
    const bytes = new Uint8Array(data);
    if (bytes[0] === 0xff && bytes[1] === 0xfe)
      return new TextDecoder('utf-16le', { fatal: true }).decode(data);
    if (bytes[0] === 0xfe && bytes[1] === 0xff)
      return new TextDecoder('utf-16be', { fatal: true }).decode(data);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      return new TextDecoder('gb18030', { fatal: true }).decode(data);
    }
  }
  function downloadJson(payload, title) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const link = el('a');
    link.href = url;
    link.download = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '-拆书结果.json';
    document.body.append(link);
    link.click();
    link.remove();
    global.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function mountAssets(container, { command }) {
    let buckets = [];
    let cards = [];
    let methods = [];
    let total = 0;
    let allTotal = 0;
    let bucketId = '';
    let query = '';
    let cardType = '';
    let loading = true;
    let error = '';
    let info = '';
    let disposed = false;
    let pageEpoch = 0;
    let detailEpoch = 0;
    let searchTimer = 0;
    const acting = new Set();
    const targets = new Map();

    const shell = el('section', 'lib-page lib-assets');
    const title = el('header', 'lib-head');
    title.append(el('h2', '', '资产库'));
    const introduction = el('div', 'lib-hint');
    introduction.append(
      el('p', '', '资产卡来自拆书结果：先导入作品、完成拆解，再把可复用内容整理入库。')
    );
    const importEntry = el('button', 'lib-btn', '导入作品并整理资产');
    importEntry.type = 'button';
    importEntry.dataset.route = 'dissections';
    introduction.append(importEntry);
    title.append(introduction);
    const layout = el('div', 'lib-assets-layout');
    const aside = el('aside', 'lib-column lib-bucket-panel');
    const asideHead = el('header', 'lib-list-head lib-column-head');
    const bucketsHost = el('div', 'lib-buckets');
    const body = el('section', 'lib-column lib-card-panel');
    const head = el('header', 'lib-column-head lib-card-head');
    const heading = el('h3', '', '资产卡');
    const stats = el('div', 'lib-stats');
    const search = input('搜索资产标题', 'search');
    search.setAttribute('aria-label', '搜索资产标题');
    const types = select([['', '全部卡型'], ...Object.entries(cardNames)], '按卡型筛选');
    const filters = el('div', 'lib-inline');
    filters.append(search, types);
    head.append(heading, stats, filters);
    const cardsHost = el('div', 'lib-cards');
    const detail = el('dialog', 'lib-detail lib-card-dialog');
    detail.setAttribute('aria-label', '资产卡详情');
    detail.addEventListener('close', () => {
      detailEpoch++;
    });
    aside.append(asideHead, bucketsHost);
    body.append(head, cardsHost);
    layout.append(aside, body);
    shell.append(title, layout, detail);
    container.replaceChildren(shell);

    search.addEventListener('input', () => {
      query = search.value;
      clearTimeout(searchTimer);
      searchTimer = global.setTimeout(() => void load(), 160);
    });
    types.addEventListener('change', () => {
      cardType = types.value;
      void load();
    });
    function choose(id) {
      bucketId = id;
      info = '';
      renderBuckets();
      void load();
    }
    function renderBuckets() {
      const refresh = btn('刷新', () => void load());
      refresh.disabled = loading;
      asideHead.replaceChildren(el('h3', '', '资产分类（' + count(buckets.length) + '）'), refresh);
      bucketsHost.replaceChildren();
      const all = active(
        btn('全部资产', () => choose(''), 'lib-bucket'),
        !bucketId
      );
      all.append(el('small', '', count(allTotal) + ' 张卡'));
      bucketsHost.append(all);
      for (const bucket of buckets) {
        const row = el('article', 'lib-bucket-row');
        const entry = active(
          btn('', () => choose(bucket.id), 'lib-bucket'),
          bucketId === bucket.id
        );
        entry.append(
          el('strong', '', bucket.name),
          badge(bucketNames[bucket.status] || bucket.status, 'is-' + bucket.status),
          el('small', '', count(bucket.count) + ' 卡 · 采样 ' + count(bucket.usageCount))
        );
        row.append(entry);
        if (bucket.status === 'proposed') {
          const controls = el('div', 'lib-bucket-actions');
          const target = select(
            [
              ['', '合并到…'],
              ...buckets
                .filter((item) => item.id !== bucket.id && item.status !== 'retired')
                .map((item) => [item.id, item.name])
            ],
            '合并 ' + bucket.name + ' 的目标分类'
          );
          const merge = btn('合并', () => void decide(bucket, 'merge', target.value));
          const promote = btn('晋升', () => void decide(bucket, 'promote'));
          const reject = btn('拒绝', () => void decide(bucket, 'reject'), 'lib-btn lib-btn-danger');
          target.value = targets.get(bucket.id) || '';
          target.addEventListener('change', () => {
            targets.set(bucket.id, target.value);
            merge.disabled = !target.value || acting.has(bucket.id);
          });
          merge.disabled = !target.value || acting.has(bucket.id);
          promote.disabled = reject.disabled = target.disabled = acting.has(bucket.id);
          controls.append(promote, target, merge, reject);
          row.append(controls);
          if (bucket.mechanism || bucket.proposalEvidence) {
            const evidence = el('details', 'lib-proposal-evidence');
            evidence.append(
              el('summary', '', '提案依据'),
              el('p', 'lib-text', bucket.mechanism || jsonText(bucket.proposalEvidence))
            );
            row.append(evidence);
          }
        }
        bucketsHost.append(row);
      }
    }
    async function decide(bucket, decision, targetId) {
      const target = buckets.find((item) => item.id === targetId);
      const prompts = {
        promote: '将「' + bucket.name + '」晋升为正式分类？',
        merge: '将「' + bucket.name + '」的卡片合并到「' + (target?.name || '') + '」？',
        reject: '拒绝「' + bucket.name + '」的提案并标为退役？原卡片会保留。'
      };
      if (!global.confirm(prompts[decision])) return;
      acting.add(bucket.id);
      renderBuckets();
      try {
        const result = await command('library.assets.decideBucket', {
          id: bucket.id,
          decision,
          targetId
        });
        if (disposed) return;
        if (decision === 'merge' && bucketId === bucket.id) bucketId = result.targetId;
        info =
          decision === 'merge'
            ? '已合并 ' + count(result.affectedCards) + ' 张卡。'
            : decision === 'promote'
              ? '已晋升为正式分类。'
              : '提案已退役。';
        await load();
      } catch (failure) {
        if (!disposed) {
          error = failure?.message || '裁决失败。';
          renderCards();
        }
      } finally {
        acting.delete(bucket.id);
        if (!disposed) renderBuckets();
      }
    }
    async function openCard(card) {
      const epoch = ++detailEpoch;
      detail.replaceChildren();
      const title = el('div', 'lib-list-head');
      title.append(
        el('h3', '', card.title),
        btn('关闭', () => detail.close())
      );
      detail.append(title);
      const body = el('div', 'lib-detail-body');
      detail.append(body);
      message(body, '正在读取资产详情…');
      if (!detail.open) detail.showModal();
      try {
        const record = await command('library.assets.get', { id: card.id });
        if (disposed || epoch !== detailEpoch || !detail.open) return;
        body.replaceChildren();
        body.append(
          meta([
            ['卡型', cardNames[record.cardType] || record.cardType || '未分类'],
            ['所属分类', record.bucketName || '未归类'],
            ['来源拆书', record.sourceWorkTitle || '本地资产'],
            ['采样', count(record.usage?.sample)],
            ['确认', count(record.usage?.confirm)],
            ['保留 / 拒绝', count(record.usage?.keep) + ' / ' + count(record.usage?.reject)]
          ])
        );
        if (record.sourceWorkId && record.sourceChapter) {
          const source = el('div', 'lib-source-reader');
          source.append(
            btn('查看来源第 ' + record.sourceChapter + ' 章', async () => {
              source.replaceChildren();
              message(source, '正在读取来源章节…');
              try {
                const chapter = await command('library.dissections.chapter', {
                  id: record.sourceWorkId,
                  chapterNo: record.sourceChapter
                });
                if (epoch === detailEpoch && detail.open) {
                  source.replaceChildren(
                    el('h4', '', chapter.title),
                    el('pre', '', chapter.content)
                  );
                }
              } catch (failure) {
                if (epoch === detailEpoch && detail.open) {
                  source.replaceChildren();
                  message(source, failure?.message || '来源章节暂不可用。', true);
                }
              }
            })
          );
          body.append(source);
        }
        const content = el('div', 'lib-fields');
        renderFields(content, record.content, assetFields);
        body.append(content);
      } catch (failure) {
        if (!disposed && epoch === detailEpoch) {
          body.replaceChildren();
          message(body, failure?.message || '资产详情读取失败。', true);
        }
      }
    }
    function renderCards() {
      stats.replaceChildren(
        el('strong', '', '（' + count(total) + '）'),
        el(
          'span',
          '',
          (buckets.find((bucket) => bucket.id === bucketId)?.name || '全部资产') +
            ' · 已显示 ' +
            count(cards.length) +
            ' 张'
        )
      );
      cardsHost.replaceChildren();
      if (info) message(cardsHost, info);
      if (error) message(cardsHost, error, true);
      if (!cards.length && loading) return message(cardsHost, '正在读取资产…');
      if (!cards.length && !error)
        empty(
          cardsHost,
          allTotal ? '没有匹配的资产卡' : '还没有资产卡',
          allTotal
            ? '可切换资产分类、卡型或搜索词。'
            : '点击上方“导入作品并整理资产”，在拆书库完成拆解后选择整理入库。'
        );
      const grid = el('div', 'lib-card-grid');
      for (const card of cards) {
        const entry = btn('', () => void openCard(card), 'lib-asset-card');
        const line = el('div', 'lib-card-top');
        line.append(
          el('strong', '', card.title),
          badge(cardNames[card.cardType] || card.cardType || '资产卡')
        );
        entry.append(
          line,
          el(
            'p',
            '',
            (card.bucketName || '未归类') +
              ' · 采样 ' +
              count(card.usage?.sample) +
              ' · 确认 ' +
              count(card.usage?.confirm)
          )
        );
        if (card.sourceWorkTitle) entry.append(el('small', '', '来源 · ' + card.sourceWorkTitle));
        grid.append(entry);
      }
      if (cards.length) cardsHost.append(grid);
      if (cards.length < total) {
        const more = btn(loading ? '正在读取…' : '加载更多资产卡', () => void load(true));
        more.disabled = loading;
        cardsHost.append(more);
      }
      if (!bucketId && !query.trim() && !cardType && methods.length) {
        const gallery = el('section', 'lib-methods');
        gallery.append(el('h3', '', '呈现手法'));
        for (const method of methods) {
          const details = el('details');
          details.append(
            el('summary', '', method.name),
            el('p', 'lib-text', jsonText(method.content))
          );
          gallery.append(details);
        }
        cardsHost.append(gallery);
      }
    }
    async function load(append = false) {
      if (append && loading) return;
      const epoch = ++pageEpoch;
      const offset = append ? cards.length : 0;
      if (!append) cards = [];
      loading = true;
      error = '';
      renderBuckets();
      renderCards();
      try {
        const result = await command('library.assets.list', {
          bucketId,
          cardType,
          query,
          limit: ASSET_PAGE,
          offset
        });
        if (disposed || epoch !== pageEpoch) return;
        buckets = result.buckets || [];
        methods = result.presentationMethods || [];
        cards = append ? [...cards, ...(result.cards || [])] : result.cards || [];
        total = result.total || 0;
        allTotal =
          result.libraryTotal ??
          buckets.reduce((sum, bucket) => sum + Number(bucket.count || 0), 0);
      } catch (failure) {
        if (!disposed && epoch === pageEpoch) error = failure?.message || '资产读取失败。';
      } finally {
        if (!disposed && epoch === pageEpoch) {
          loading = false;
          renderBuckets();
          renderCards();
        }
      }
    }
    void load();
    return {
      dispose() {
        disposed = true;
        clearTimeout(searchTimer);
        if (detail.open) detail.close();
        shell.remove();
      },
      refresh: () => void load()
    };
  }

  const sixDrafts = new Map();
  function mountDissections(container, { command, openAssets }) {
    const rawCommand = command;
    const draftOwner = global.SJAccess?.accountId?.() || 'guest';
    const savedSix = sixDrafts.get(draftOwner);
    let works = [];
    let reports = [];
    let summary = {};
    let selectedId = '';
    let detail = null;
    let activeView = savedSix?.activeView || 'whole';
    let tab = 'chapters';
    let chapter = null;
    let chapterOffset = 0;
    let elementType = '';
    let elements = null;
    let loading = false;
    let detailLoading = false;
    let elementLoading = false;
    let listError = '';
    let detailError = '';
    let importOpen = false;
    let disposed = false;
    let replacement = null;
    const currentOwner = () => global.SJAccess?.accountId?.() || 'guest';
    const current = () => !disposed && draftOwner === currentOwner();
    command = async (...args) => {
      if (!current()) throw Error('账号或页面已变化，请在当前账号重新操作。');
      const result = await rawCommand(...args);
      if (!current()) throw Error('账号或页面已变化，旧结果不会显示。');
      return result;
    };
    let listEpoch = 0;
    let detailEpoch = 0;
    let elementEpoch = 0;
    let chapterEpoch = 0;
    let reportEpoch = 0;
    let progress = null;
    let progressError = '';
    let progressNotice = '';
    let progressTimer;
    let progressEpoch = 0;
    const chapterRanges = new Map();
    const analyzingWorks = new Set();
    const pendingOperations = new Set();

    const shell = el('section', 'lib-page lib-dissections');
    const title = el('div');
    title.append(
      el('h2', '', '拆书库'),
      el('p', 'lib-sub', '整本拆书、模块化与剪辑台，或用文本进行六维拆解。')
    );
    const head = el('header', 'lib-head');
    const stats = el('div', 'lib-stats');
    head.append(title, stats);
    const modeBar = el('nav', 'lib-tabs lib-library-tabs');
    modeBar.setAttribute('aria-label', '拆书方式');
    const whole = el('div', 'lib-dissection-layout');
    const side = el('aside', 'lib-column lib-work-panel');
    const sideHead = el('header', 'lib-list-head lib-column-head');
    const sideList = el('div', 'lib-works');
    const primary = el('section', 'lib-column lib-workspace');
    const importHost = el('div', 'lib-import-host');
    const main = el('div', 'lib-dissection-main');
    const operations = el('section', 'lib-dissection-operations');
    operations.setAttribute('aria-label', '整本拆书进度和入库');
    const six = el('div', 'lib-six-layout');
    const sixForm = el('section', 'lib-column lib-six-form');
    const sixHistory = el('section', 'lib-column lib-six-history');
    const sixResult = el('section', 'lib-column lib-six-result');
    six.append(sixForm, sixHistory, sixResult);
    side.append(sideHead, sideList);
    primary.append(importHost, main);
    whole.append(side, primary);
    shell.append(head, modeBar, whole, six);
    container.replaceChildren(shell);

    function renderModes() {
      whole.hidden = activeView !== 'whole';
      six.hidden = activeView !== 'six';
      modeBar.replaceChildren(
        ...[
          ['whole', '整本拆书'],
          ['six', '六维拆解']
        ].map(([id, label]) =>
          active(
            btn(
              label,
              () => {
                activeView = id;
                renderModes();
                if (id === 'six') {
                  renderSixHistory();
                }
              },
              'lib-tab'
            ),
            activeView === id
          )
        )
      );
    }
    function renderStats() {
      stats.replaceChildren(
        el('strong', '', count(summary.dissectionWorks ?? works.length)),
        el('span', '', '本拆书'),
        el('strong', '', count(summary.dissectionElements)),
        el('span', '', '条元素'),
        el('strong', '', count(summary.dissectionReports ?? reports.length)),
        el('span', '', '份报告')
      );
    }
    const snapshotPicker = filePicker('导入拆书结果', '.json,application/json', async (file) => {
      try {
        const result = await command('library.dissections.importSnapshot', {
          text: await fileText(file, ['.json'])
        });
        if (!disposed) await loadList(result.id);
      } catch (failure) {
        if (!disposed) {
          listError = failure?.message || '拆书结果导入失败。';
          renderWorks();
        }
      }
    });
    function renderWorks() {
      const controls = el('div', 'lib-inline');
      const refresh = btn('刷新', () => {
        void loadList();
        void refreshProgress();
        void loadDetail({ background: true });
      });
      refresh.disabled = loading;
      controls.append(...snapshotPicker, refresh);
      sideHead.replaceChildren(el('h2', '', '我的拆书（' + count(works.length) + '）'), controls);
      sideList.replaceChildren();
      if (listError) message(sideList, listError, true);
      if (loading && !works.length) return message(sideList, '正在读取拆书…');
      if (!works.length && !listError)
        empty(sideList, '还没有拆书记录', '可从右侧新建或导入拆书结果。');
      for (const work of works) {
        const entry = active(
          btn('', () => void selectWork(work.id), 'lib-work'),
          selectedId === work.id
        );
        const extracted = ['extracted', 'calibrated', 'complete', 'completed'].includes(
          work.calibrationStatus
        );
        const currentState = work.id === selectedId ? progress?.status : '';
        const taskLabel = {
          running: '拆解中',
          paused: '已暂停',
          failed: '已中断',
          complete: '已拆解'
        }[currentState];
        entry.append(
          el('strong', '', work.title),
          badge(
            taskLabel || (extracted ? '已拆解' : '未拆解'),
            currentState === 'complete' || (!taskLabel && extracted) ? 'is-stable' : ''
          ),
          el(
            'small',
            '',
            [
              work.genre || '未分类',
              count(work.chapterCount ?? work.totalChapters) + ' 章',
              words(work.totalWords),
              dateText(work.updatedAt)
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
        sideList.append(entry);
      }
    }
    const newTitle = input('例如：重生之豪门千金');
    newTitle.required = true;
    newTitle.maxLength = 200;
    const newAuthor = input('例如：佚名');
    const newGenre = input('不限');
    const newText = el('textarea', 'lib-textarea');
    newText.placeholder = '粘贴整本小说正文，自动按「第 X 章」分章，也可以上传 txt / md。';
    newText.rows = 7;
    const importStatus = el('div');
    const importForm = el('form', 'lib-import');
    const metadata = el('div', 'lib-import-meta');
    metadata.append(
      field('书名（必填）', newTitle),
      field('作者（可选）', newAuthor),
      field('题材（可选）', newGenre)
    );
    const importActions = el('div', 'lib-import-actions');
    const submit = el('button', 'lib-btn lib-btn-primary', '创建并分章');
    submit.type = 'submit';
    importActions.append(
      ...filePicker('上传 txt / md 文件', '.txt,.md,text/plain,text/markdown', async (file) => {
        importStatus.replaceChildren();
        try {
          const source = await fileText(file, ['.txt', '.md']);
          if (disposed) return;
          newText.value = source;
          if (!newTitle.value.trim()) newTitle.value = file.name.replace(/\.[^.]+$/, '');
          message(importStatus, '已读取 ' + file.name + '，可核对正文后创建。');
        } catch (failure) {
          if (!disposed) message(importStatus, failure?.message || '文件读取失败。', true);
        }
      }),
      submit
    );
    importForm.append(metadata, field('小说文本', newText), importActions, importStatus);
    importForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      importStatus.replaceChildren();
      if (!newText.value.trim())
        return message(importStatus, '请填写小说正文或上传 txt / md。', true);
      submit.disabled = true;
      try {
        const result = await command('library.dissections.import', {
          title: newTitle.value,
          author: newAuthor.value,
          genre: newGenre.value,
          text: newText.value
        });
        if (!disposed) {
          importForm.reset();
          importOpen = false;
          renderImport();
          await loadList(result.id);
        }
      } catch (failure) {
        if (!disposed) message(importStatus, failure?.message || '创建拆书失败。', true);
      } finally {
        submit.disabled = false;
      }
    });
    function renderImport() {
      const trigger = btn(
        importOpen ? '收起新建拆书' : '＋ 新建拆书',
        () => {
          importOpen = !importOpen;
          renderImport();
          if (importOpen) newTitle.focus();
        },
        'lib-import-toggle'
      );
      trigger.setAttribute('aria-expanded', String(importOpen));
      importForm.hidden = !importOpen;
      importHost.replaceChildren(trigger, importForm);
    }

    function mainHead() {
      const work = detail.work;
      const node = el('div', 'lib-detail-title');
      const content = el('div');
      content.append(
        el('h3', '', work.title),
        el(
          'p',
          'lib-sub',
          [
            work.author || '作者未填',
            work.genre || '未分类',
            count(detail.chapterTotal) + ' 章',
            words(work.totalWords)
          ].join(' · ')
        )
      );
      const buttons = el('div', 'lib-inline');
      const exportButton = btn('导出拆书结果', async () => {
        exportButton.disabled = true;
        try {
          downloadJson(
            await command('library.dissections.exportSnapshot', { id: work.id }),
            work.title
          );
        } catch (failure) {
          if (!disposed && selectedId === work.id) {
            detailError = failure?.message || '导出失败。';
            renderMain();
          }
        } finally {
          exportButton.disabled = false;
        }
      });
      const remove = btn(
        '删除',
        async () => {
          if (!global.confirm('删除《' + work.title + '》及其章节和拆解元素？')) return;
          remove.disabled = true;
          try {
            await command('library.dissections.delete', { id: work.id });
            if (!disposed && selectedId === work.id) {
              selectedId = '';
              detail = null;
              await loadList();
            }
          } catch (failure) {
            if (!disposed && selectedId === work.id) {
              detailError = failure?.message || '删除失败。';
              renderMain();
            }
          } finally {
            remove.disabled = false;
          }
        },
        'lib-btn lib-btn-danger'
      );
      buttons.append(exportButton, remove);
      node.append(content, buttons);
      return node;
    }
    function renderOperations() {
      const focused = operations.contains(document.activeElement)
        ? document.activeElement.dataset.operation
        : '';
      const buttons = el('div', 'lib-inline');
      const busy = pendingOperations.has(selectedId);
      const running = progress?.status === 'running';
      if (progress) {
        if (running) {
          const pause = btn('暂停拆解', () => void runOperation('pause'));
          pause.dataset.operation = 'pause';
          pause.disabled = busy;
          buttons.append(pause);
        } else if (progress.canResume && progress.status !== 'complete') {
          const resume = btn(
            progress.status === 'idle' ? '开始整本拆解' : '继续拆解（断点续跑）',
            () => void runOperation('resume'),
            'lib-btn lib-btn-primary'
          );
          resume.dataset.operation = 'resume';
          resume.disabled = busy;
          buttons.append(resume);
        }
        const distill = btn('蒸馏入库', () => void runOperation('distill'));
        distill.dataset.operation = 'distill';
        distill.disabled = busy || !progress.remainingElements;
        buttons.append(distill);
        if (openAssets && progress.distilledCards > 0) {
          const assets = btn('查看资产库', openAssets);
          assets.dataset.operation = 'assets';
          buttons.append(assets);
        }
      }
      operations.replaceChildren();
      const header = el('div', 'lib-list-head');
      header.append(el('h4', '', '整本拆书进度'), buttons);
      operations.append(header);
      if (progress) {
        const partialSource = progress.availableChapters < progress.totalChapters;
        const states = {
          idle: '待拆解',
          running: '内置 Agent 正在拆解',
          paused: '已暂停',
          failed: '本次拆解已中断',
          complete: partialSource ? '已完成可用章节拆解' : '已完成整本拆解'
        };
        const next = progress.nextChapterNo
          ? ' · ' +
            (running ? '处理第 ' : '可从第 ') +
            progress.nextChapterNo +
            ' 章' +
            (progress.nextOffset ? '的已存位置' : '') +
            (running ? '' : '继续')
          : '';
        message(
          operations,
          states[progress.status] +
            ' · 已保存 ' +
            count(progress.completedChapters) +
            ' / ' +
            count(progress.totalChapters) +
            ' 章' +
            next
        );
        if (progress.totalChapters > 0) {
          const bar = el('progress', 'lib-dissection-progress');
          bar.max = progress.totalChapters;
          bar.value = progress.completedChapters;
          bar.setAttribute('aria-label', '已保存拆解章节');
          operations.append(bar);
        }
        const tally =
          '待蒸馏 ' +
          count(progress.remainingElements) +
          ' 条 · 已入库 ' +
          count(progress.distilledCards) +
          ' 张' +
          (progress.skippedElements ? ' · 已跳过 ' + count(progress.skippedElements) + ' 条' : '');
        const hint = progress.availableChapters ? tally : '这条记录暂无章节正文。' + tally;
        operations.append(el('p', 'lib-hint', hint));
        if (progress.nextDistillSize) {
          operations.append(
            el(
              'p',
              'lib-hint',
              progress.nextDistillUsesAgent
                ? '下一批由内置 Agent 蒸馏 ' + count(progress.nextDistillSize) + ' 条历史元素。'
                : '下一批将整理 ' + count(progress.nextDistillSize) + ' 条已提炼的方法。'
            )
          );
        }
        if (partialSource && progress.availableChapters) {
          operations.append(
            el('p', 'lib-hint', '当前有正文的章节 ' + count(progress.availableChapters) + ' 章。')
          );
        }
        if (progress.legacyAnalyzedChapters) {
          operations.append(
            el(
              'p',
              'lib-hint',
              '导入结果有 ' + count(progress.legacyAnalyzedChapters) + ' 章留下结构记录。'
            )
          );
        }
        if (progress.lastError) message(operations, progress.lastError, true);
      } else if (!progressError) {
        message(operations, '正在读取整本拆书进度…');
      }
      if (busy) message(operations, '正在提交操作…');
      if (progressNotice) message(operations, progressNotice);
      if (progressError) {
        message(operations, progressError, true);
        operations.append(btn('重读进度', () => void refreshProgress()));
      }
      if (focused && operations.isConnected) {
        const nextFocus = Array.from(buttons.children).find(
          (button) => button.dataset.operation === focused
        );
        const available =
          nextFocus && !nextFocus.disabled
            ? nextFocus
            : buttons.querySelector('button:not(:disabled)');
        available?.focus({ preventScroll: true });
      }
    }
    function applyProgress(result) {
      const previous = progress;
      const hadError = Boolean(progressError);
      progress = result;
      progressError = '';
      if (hadError || JSON.stringify(previous) !== JSON.stringify(result)) renderOperations();
      if (previous?.status !== result.status) renderWorks();
      if (result.status === 'running') {
        progressTimer = global.setTimeout(() => void refreshProgress(), 1400);
      }
      if (
        previous &&
        (previous.completedChapters !== result.completedChapters ||
          (previous.status !== result.status && result.status !== 'running'))
      ) {
        void loadDetail({ background: true, checkpoint: true });
        void loadList();
      }
    }
    async function refreshProgress() {
      clearTimeout(progressTimer);
      const id = selectedId;
      if (!id || pendingOperations.has(id)) return;
      const epoch = ++progressEpoch;
      try {
        const result = await command('library.dissections.progress', { id });
        if (!disposed && epoch === progressEpoch) applyProgress(result);
      } catch (failure) {
        if (!disposed && epoch === progressEpoch) {
          progressError = failure?.message || '拆书进度读取失败。';
          renderOperations();
        }
      }
    }
    async function runOperation(action) {
      const id = selectedId;
      if (!id || pendingOperations.has(id)) return;
      clearTimeout(progressTimer);
      const epoch = ++progressEpoch;
      pendingOperations.add(id);
      progressError = '';
      progressNotice = '';
      renderOperations();
      try {
        const result = await command('library.dissections.' + action, { id });
        if (!disposed && id === selectedId) {
          if (action === 'distill') {
            progressNotice = result.addedCards
              ? '已新增 ' + count(result.addedCards) + ' 张资产卡，可在资产库查看来源。'
              : '本批已处理，没有新增资产卡。';
          }
          if (epoch === progressEpoch) applyProgress(result);
        }
      } catch (failure) {
        if (!disposed && id === selectedId) {
          progressError = failure?.message || '拆书操作失败。';
        }
      } finally {
        pendingOperations.delete(id);
        if (!disposed && id === selectedId) {
          renderOperations();
          if (epoch !== progressEpoch || progress?.status === 'running') {
            clearTimeout(progressTimer);
            progressTimer = global.setTimeout(() => void refreshProgress(), 1400);
          }
        }
      }
    }
    function renderChapters() {
      if (chapter) {
        const reader = el('article', 'lib-reader');
        const toolbar = el('div', 'lib-list-head');
        toolbar.append(
          el('h4', '', '第 ' + chapter.chapterNo + ' 章 · ' + (chapter.title || '正文'))
        );
        const controls = el('div', 'lib-inline');
        const previous = btn('上一章', () => void openChapter(chapter.previousChapterNo));
        const next = btn('下一章', () => void openChapter(chapter.nextChapterNo));
        previous.disabled = !chapter.previousChapterNo;
        next.disabled = !chapter.nextChapterNo;
        controls.append(
          previous,
          next,
          btn('返回章节', () => {
            chapter = null;
            renderMain();
          })
        );
        toolbar.append(controls);
        reader.append(
          toolbar,
          el(
            'p',
            'lib-hint',
            [chapter.volumeName, words(chapter.wordCount)].filter(Boolean).join(' · ')
          ),
          el('pre', '', chapter.content || '本章未保存正文。')
        );
        main.append(reader);
        return;
      }
      if (!detail.chapters.length)
        return empty(main, '暂无章节正文', '可查看已导入的模块化元素和剪辑台。');
      const pager = el('div', 'lib-pager');
      const prev = btn('上一页', () => {
        chapterOffset -= CHAPTER_PAGE;
        void loadDetail();
      });
      const next = btn('下一页', () => {
        chapterOffset += CHAPTER_PAGE;
        void loadDetail();
      });
      prev.disabled = chapterOffset <= 0;
      next.disabled = chapterOffset + detail.chapters.length >= detail.chapterTotal;
      pager.append(
        el(
          'span',
          '',
          chapterOffset +
            1 +
            '–' +
            (chapterOffset + detail.chapters.length) +
            ' / ' +
            detail.chapterTotal
        ),
        prev,
        next
      );
      const chapters = el('div', 'lib-chapters');
      for (const item of detail.chapters) {
        const entry = btn('', () => void openChapter(item.chapterNo), 'lib-chapter');
        entry.append(
          el('span', 'lib-chapter-no', String(item.chapterNo)),
          el('strong', '', item.title || '第 ' + item.chapterNo + ' 章'),
          el('small', '', [item.volumeName, words(item.wordCount)].filter(Boolean).join(' · ')),
          el('p', '', item.preview || '')
        );
        chapters.append(entry);
      }
      main.append(pager, chapters);
    }
    function elementTitle(item) {
      return (
        item.content?.name ||
        item.content?.title ||
        elementNames[item.elementType] ||
        item.elementType
      );
    }
    function elementLocation(item) {
      const span =
        item.sourceChapterEnd && item.sourceChapterEnd !== item.sourceChapter
          ? item.sourceChapter + '–' + item.sourceChapterEnd
          : item.sourceChapter;
      return [item.sourceVolume, span ? '第 ' + span + ' 章' : '全书'].filter(Boolean).join(' · ');
    }
    function renderElements(storyboard) {
      if (!detail.elements.length)
        return empty(
          main,
          storyboard ? '剪辑台暂无结构元素' : '暂无模块化元素',
          '可先运行整本拆书，也可导入已有拆书结果。'
        );
      if (!storyboard) {
        const chips = el('div', 'lib-chips');
        for (const item of detail.elements) {
          const chip = active(
            btn(
              (elementNames[item.type] || item.type) + ' · ' + count(item.count),
              () => {
                elementType = elementType === item.type ? '' : item.type;
                void loadElements();
              },
              'lib-chip'
            ),
            elementType === item.type
          );
          chips.append(chip);
        }
        main.append(chips);
      }
      if (!elements)
        return message(main, elementLoading ? '正在读取结构元素…' : '请选择元素类型。');
      if (!elements.items.length) return empty(main, '没有匹配的元素', '换一个元素类型查看。');
      const list = el('div', storyboard ? 'lib-storyboard' : 'lib-elements');
      let section;
      let previousLocation;
      for (const item of elements.items) {
        const location = elementLocation(item);
        if (storyboard && location !== previousLocation) {
          section = el('section', 'lib-story-group');
          section.append(el('h4', '', location));
          list.append(section);
          previousLocation = location;
        }
        const card = el('article', 'lib-element');
        const top = el('div', 'lib-element-top');
        top.append(
          badge(elementNames[item.elementType] || item.elementType),
          el('span', '', location)
        );
        card.append(
          top,
          el('strong', '', elementTitle(item)),
          el('p', '', jsonText(item.content).slice(0, storyboard ? 220 : 500))
        );
        const tags = [...(item.structureTags || []), ...(item.functionTags || [])];
        if (tags.length) card.append(el('small', '', tags.map(jsonText).join(' · ')));
        if (item.sourceChapter)
          card.append(btn('阅读来源章节', () => void openChapter(item.sourceChapter)));
        if (storyboard) section.append(card);
        else list.append(card);
      }
      main.append(list);
      if (elements.items.length < elements.total) {
        const more = btn(elementLoading ? '正在读取…' : '加载更多', () => void loadElements(true));
        more.disabled = elementLoading;
        main.append(more);
      }
    }
    function renderReport(host, report) {
      if (!report) return empty(host, '暂无六维拆解报告', '可切换到「六维拆解」分析一个文本样本。');
      const bar = el('div', 'lib-list-head');
      bar.append(
        el('h3', '', report.title),
        el(
          'small',
          '',
          [
            report.model || '模型未记录',
            sampleNames[report.sampleType] || '样本',
            scopeText(report.scope),
            dateText(report.createdAt)
          ]
            .filter(Boolean)
            .join(' · ')
        )
      );
      host.append(bar);
      const sections = el('div', 'lib-report-sections');
      for (const [key, value] of Object.entries(report.result || {})) {
        const section = el('section', 'lib-report-section');
        section.append(
          el('h4', '', fieldName(key).replace(/_/g, ' ')),
          el('pre', 'lib-report-pre', jsonText(value))
        );
        sections.append(section);
      }
      host.append(sections);
      if (report.sourceText) {
        const source = el('details', 'lib-report-source');
        source.append(
          el('summary', '', '查看样本原文 · ' + words(report.sourceText.length)),
          el('pre', '', report.sourceText)
        );
        host.append(source);
      } else if (report.sourceTextLength) {
        const show = btn('读取样本原文', async () => {
          show.disabled = true;
          try {
            const record = await command('library.dissections.report', {
              id: report.id,
              includeSource: true
            });
            if (!disposed && show.isConnected) {
              const source = el('details', 'lib-report-source');
              source.open = true;
              source.append(
                el('summary', '', '样本原文'),
                el('pre', '', record.sourceText || '未保存样本原文。')
              );
              show.replaceWith(source);
            }
          } catch (failure) {
            if (!disposed && show.isConnected)
              message(host, failure?.message || '样本读取失败。', true);
          } finally {
            show.disabled = false;
          }
        });
        host.append(show);
      }
    }
    function renderRangeAnalysis() {
      if (!detail.chapterTotal) return;
      const workId = detail.work.id;
      const current = chapterRanges.get(workId) || {};
      const initial = detail.chapters[0]?.chapterNo || 1;
      const first = input('', 'number');
      const last = input('', 'number');
      for (const [control, key] of [
        [first, 'chapterFrom'],
        [last, 'chapterTo']
      ]) {
        control.min = '1';
        control.step = '1';
        control.required = true;
        control.value = current[key] || initial;
        control.addEventListener('input', () => {
          chapterRanges.set(workId, { ...chapterRanges.get(workId), [key]: control.value });
        });
      }
      const form = el('form', 'lib-range-form');
      const controls = el('div', 'lib-inline');
      const submit = el('button', 'lib-btn lib-btn-primary', '让内置 Agent 拆解');
      submit.type = 'submit';
      submit.disabled = analyzingWorks.has(workId);
      controls.append(field('起始章号', first), field('结束章号', last), submit);
      form.append(
        el('h4', '', '按章节生成六维报告'),
        controls,
        el('p', 'lib-hint', '范围内的原文全部进入分析。报告会保存在本书下，样本最多 30,000 字。')
      );
      if (submit.disabled) message(form, '正在等待内置 Agent 返回…');
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (analyzingWorks.has(workId)) return;
        analyzingWorks.add(workId);
        detailError = '';
        renderMain();
        try {
          const report = await command('library.dissections.analyze', {
            workId,
            chapterFrom: Number(first.value),
            chapterTo: Number(last.value)
          });
          if (!disposed && selectedId === workId && detail) detail.report = report;
          if (!disposed) await loadList();
        } catch (failure) {
          if (!disposed && selectedId === workId)
            detailError = failure?.message || '章节拆解失败。';
        } finally {
          analyzingWorks.delete(workId);
          if (!disposed && selectedId === workId && tab === 'report') renderMain();
        }
      });
      main.append(form);
    }
    function renderMain() {
      main.replaceChildren();
      if (detailError) message(main, detailError, true);
      if (detailLoading) return message(main, '正在读取拆书…');
      if (!detail) {
        if (!detailError)
          empty(main, '选择一本书开始拆解', '左侧是已导入的拆书。可阅读章节、查看模块化或剪辑台。');
        return;
      }
      main.append(mainHead(), operations);
      renderOperations();
      const tabs = el('nav', 'lib-tabs');
      tabs.setAttribute('aria-label', '整本拆书详情');
      for (const [id, label] of [
        ['chapters', '章节正文'],
        ['elements', moduleLabel()],
        ['storyboard', '剪辑台'],
        ['report', '拆解报告']
      ]) {
        tabs.append(
          active(
            btn(
              label,
              () => {
                const changed = tab !== id;
                tab = id;
                detailError = '';
                if (changed) chapterEpoch++;
                if (id === 'chapters') chapter = null;
                if (changed && (id === 'elements' || id === 'storyboard')) {
                  elementType = '';
                  void loadDetail({ background: true });
                } else renderMain();
              },
              'lib-tab'
            ),
            tab === id
          )
        );
        tabs.lastElementChild.dataset.detailTab = id;
      }
      main.append(tabs);
      if (tab === 'chapters') renderChapters();
      else if (tab === 'report') {
        renderRangeAnalysis();
        renderReport(main, detail.report);
      } else renderElements(tab === 'storyboard');
    }
    async function openChapter(chapterNo) {
      if (!chapterNo || !selectedId) return;
      const id = selectedId;
      const epoch = ++chapterEpoch;
      try {
        const record = await command('library.dissections.chapter', { id, chapterNo });
        if (disposed || id !== selectedId || epoch !== chapterEpoch) return;
        chapter = record;
        tab = 'chapters';
        renderMain();
      } catch (failure) {
        if (!disposed && id === selectedId && epoch === chapterEpoch) {
          detailError = failure?.message || '章节读取失败。';
          renderMain();
        }
      }
    }
    async function loadElements(append = false) {
      if (!detail || (append && elementLoading)) return;
      const epoch = ++elementEpoch;
      const id = selectedId;
      const type = tab === 'storyboard' ? '' : elementType;
      const offset = append ? elements.items.length : 0;
      if (!append) elements = null;
      elementLoading = true;
      renderMain();
      try {
        const page = await command('library.dissections.elements', {
          id,
          type,
          limit: ELEMENT_PAGE,
          offset
        });
        if (disposed || epoch !== elementEpoch || id !== selectedId) return;
        elements = {
          total: page.total,
          items: append ? [...elements.items, ...page.items] : page.items
        };
      } catch (failure) {
        if (!disposed && epoch === elementEpoch) detailError = failure?.message || '元素读取失败。';
      } finally {
        if (!disposed && epoch === elementEpoch) {
          elementLoading = false;
          renderMain();
        }
      }
    }
    async function selectWork(id) {
      clearTimeout(progressTimer);
      progressEpoch++;
      progress = null;
      progressError = '';
      progressNotice = '';
      selectedId = id;
      detail = null;
      chapter = null;
      chapterOffset = 0;
      elementType = '';
      elements = null;
      elementEpoch++;
      chapterEpoch++;
      tab = 'chapters';
      renderWorks();
      await Promise.all([loadDetail(), refreshProgress()]);
    }
    function moduleLabel() {
      return '模块化 · ' + detail.elements.length + ' 类';
    }
    async function loadDetail({ background = false, checkpoint = false } = {}) {
      if (!selectedId) return;
      const epoch = ++detailEpoch;
      const id = selectedId;
      if (!background) {
        detailLoading = true;
        detailError = '';
        renderMain();
      }
      try {
        const record = await command('library.dissections.get', {
          id,
          chapterOffset,
          chapterLimit: CHAPTER_PAGE
        });
        if (!disposed && epoch === detailEpoch) detail = record;
      } catch (failure) {
        if (!disposed && epoch === detailEpoch) detailError = failure?.message || '拆书读取失败。';
      } finally {
        if (!disposed && epoch === detailEpoch) {
          detailLoading = false;
          if (tab === 'elements' || tab === 'storyboard') void loadElements();
          else if (checkpoint && detail && !detailError) {
            const moduleTab = main.querySelector('[data-detail-tab="elements"]');
            if (moduleTab) moduleTab.textContent = moduleLabel();
          } else renderMain();
        }
      }
    }
    async function loadList(pick = '') {
      const epoch = ++listEpoch;
      loading = true;
      listError = '';
      renderWorks();
      try {
        const result = await command('library.dissections.list', {});
        if (disposed || epoch !== listEpoch) return;
        works = result.works || [];
        reports = result.reports || [];
        summary = result.summary || {};
        loading = false;
        renderStats();
        renderWorks();
        renderSixHistory();
        if (pick || !works.some((work) => work.id === selectedId)) {
          if (pick || works.length) await selectWork(pick || works[0].id);
          else {
            selectedId = '';
            detail = null;
            importOpen = true;
            renderImport();
            renderMain();
          }
        } else if (!detail) await loadDetail();
      } catch (failure) {
        if (!disposed && epoch === listEpoch) {
          loading = false;
          listError = failure?.message || '拆书库读取失败。';
          renderWorks();
          renderMain();
        }
      }
    }

    let selectedReportId = '';
    const sampleTitle = input('可选，便于回查');
    const sampleGenre = input('不限');
    const sampleType = select(Object.entries(sampleNames), '样本类型');
    const sample = el('textarea', 'lib-textarea');
    sample.rows = 8;
    sample.maxLength = 30000;
    sample.placeholder = '粘贴要拆解的小说片段，最多 30,000 字。';
    if (savedSix) {
      sample.value = savedSix.text;
      sampleTitle.value = savedSix.title;
      sampleGenre.value = savedSix.genre;
      sampleType.value = savedSix.sampleType;
    }
    const analysisStatus = el('div');
    const start = el('button', 'lib-btn lib-btn-primary', '开始六维拆解');
    start.type = 'submit';
    const analysisForm = el('form', 'lib-six-fields');
    const analysisMeta = el('div', 'lib-import-meta');
    analysisMeta.append(
      field('报告名称（可选）', sampleTitle),
      field('题材（可选）', sampleGenre),
      field('样本类型', sampleType)
    );
    analysisForm.append(
      analysisMeta,
      field('小说文本', sample),
      el(
        'p',
        'lib-hint',
        '六维拆解需要你在模型设置中配置文字模型；整本拆书的内置分析通道是另一项能力。失败后原样本保留，可调整长度并重试。'
      ),
      start,
      analysisStatus
    );
    sixForm.append(el('h3', '', '六维拆解'), analysisForm);
    analysisForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!current() || start.disabled) return;
      analysisStatus.replaceChildren();
      if (!sample.value.trim()) return message(analysisStatus, '请输入要拆解的小说文本。', true);
      const frozenSample = {
        title: sampleTitle.value,
        genre: sampleGenre.value,
        sampleType: sampleType.value,
        text: sample.value
      };
      start.disabled = true;
      message(analysisStatus, '正在用配置的文字模型生成六维结果…');
      try {
        const available = await command('assistant.providers.list', {});
        if (!current()) return;
        if (!(Array.isArray(available) ? available : available.providers || []).length)
          throw Error('六维拆解尚未配置文字模型。原样本已保留，请先配置模型再重试。');
        const result = await command('library.dissections.analyze', frozenSample);
        if (current()) {
          analysisStatus.replaceChildren();
          message(analysisStatus, '六维报告已保存。');
          selectedReportId = result.id;
          sixResult.replaceChildren();
          renderReport(sixResult, result);
          await loadList();
        }
      } catch (failure) {
        if (current()) {
          analysisStatus.replaceChildren();
          message(analysisStatus, failure?.message || '六维拆解失败。', true);
          const retry = el('button', 'lib-btn', '重试拆解');
          retry.type = 'button';
          retry.onclick = () => analysisForm.requestSubmit();
          const shorten = el('button', 'lib-btn', '调整样本范围');
          shorten.type = 'button';
          shorten.onclick = () => {
            sample.focus();
            sample.scrollIntoView({ block: 'center' });
          };
          const configure = el('button', 'lib-btn', '去配置文字模型');
          configure.type = 'button';
          configure.dataset.route = 'settings';
          analysisStatus.append(retry, shorten, configure);
        }
      } finally {
        if (current()) start.disabled = false;
      }
    });
    async function showReport(id) {
      const epoch = ++reportEpoch;
      selectedReportId = id;
      renderSixHistory();
      sixResult.replaceChildren();
      message(sixResult, '正在读取拆解报告…');
      try {
        const report = await command('library.dissections.report', { id, includeSource: true });
        if (!disposed && epoch === reportEpoch) {
          sixResult.replaceChildren();
          renderReport(sixResult, report);
        }
      } catch (failure) {
        if (!disposed && epoch === reportEpoch) {
          sixResult.replaceChildren();
          message(sixResult, failure?.message || '拆解报告读取失败。', true);
        }
      }
    }
    function renderSixHistory() {
      sixHistory.replaceChildren(el('h3', '', '历史报告（' + count(reports.length) + '）'));
      if (!reports.length) {
        message(sixHistory, '还没有六维拆解报告。');
        return;
      }
      const list = el('div', 'lib-report-list');
      for (const report of reports) {
        const entry = active(
          btn('', () => void showReport(report.id), 'lib-report-row'),
          report.id === selectedReportId
        );
        entry.append(
          el('strong', '', report.title),
          el(
            'small',
            '',
            [
              report.genre || '未分类',
              sampleNames[report.sampleType],
              scopeText(report.scope),
              dateText(report.createdAt)
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
        list.append(entry);
      }
      sixHistory.append(list);
    }

    function saveSixDraft() {
      if (!current()) return;
      sixDrafts.set(draftOwner, {
        text: sample.value,
        title: sampleTitle.value,
        genre: sampleGenre.value,
        sampleType: sampleType.value,
        activeView
      });
    }
    for (const control of [sample, sampleTitle, sampleGenre, sampleType])
      control.addEventListener('input', saveSixDraft);
    function disposeLocal(saveDraft = true) {
      if (disposed) return;
      if (saveDraft) saveSixDraft();
      disposed = true;
      global.removeEventListener('sj-access-changed', onAccountChanged);
      clearTimeout(progressTimer);
      shell.remove();
    }
    function onAccountChanged() {
      if (disposed || draftOwner === currentOwner()) return;
      disposeLocal(false);
      replacement = mountDissections(container, { command: rawCommand, openAssets });
    }
    global.addEventListener('sj-access-changed', onAccountChanged);
    renderModes();
    renderStats();
    renderImport();
    renderMain();
    renderSixHistory();
    empty(sixResult, '选择一份报告', '左侧历史报告和本次拆解结果会在这里打开。');
    void loadList();
    return {
      dispose() {
        if (replacement) replacement.dispose();
        disposeLocal();
      },
      refresh: () => (replacement ? replacement.refresh() : void loadList())
    };
  }

  global.SJLibraryUI = { mountAssets, mountDissections };
})(window);
