(function (global) {
  'use strict';

  const stages = {
    delegate: { name: '阿探接单', action: '情报 Agent 已接到小鱼的查询任务' },
    novel: { name: '小说榜单', action: '阿探正在查小说榜单', route: 'novel-rankings' },
    media: { name: '自媒体榜', action: '阿探正在查自媒体榜单', route: 'hot-rankings' },
    web: { name: '联网搜梗', action: '阿探正在搜索近期热点与流行梗' },
    synthesis: { name: '小鱼推荐', action: '小鱼正在结合情报整理推荐' }
  };
  const collection = new Set(['novel', 'media', 'web']);
  const statusLabels = {
    waiting: '等待',
    running: '进行中',
    done: '完成',
    partial: '部分取得',
    failed: '未取得',
    skipped: '未执行',
    blocked: '暂缓推荐',
    stopped: '已停止'
  };
  const freshnessLabels = {
    today: '今日数据',
    recent: '近期数据',
    observed: '今日读取，更新日期未核实',
    stale: '历史数据',
    undated: '日期未核实'
  };
  const coverageLabels = { limit_reached: '达到本次查询上限', unavailable: '当前来源不可读取' };
  const gapLabels = {
    source_failed: (n) => `${n} 个来源读取失败`,
    source_skipped: (n) => `${n} 个来源暂无可读接口`,
    source_empty: (n) => `${n} 个来源未返回条目`,
    source_limited: (n) => `${n} 个来源只开放部分范围或达到读取上限`,
    source_no_usable_items: (n) => `${n} 个来源只返回历史或无日期条目`,
    source_date_unconfirmed: (n) => `${n} 个榜单本轮已读，源站未标更新日期`,
    item_date_unknown: (n) => `${n} 条无可核对日期`,
    stale_items: (n) => `${n} 条为历史资料`,
    no_sources: () => '该类暂时没有可查询来源'
  };
  const sourceStatuses = {
    ok: '已取得',
    empty: '来源未返回条目',
    failed: '未取得',
    skipped: '未执行'
  };
  const number = new Intl.NumberFormat('zh-CN');
  const chinaTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  });
  const mounted = new WeakMap();

  function failedSources(item) {
    return (
      (item.coverageGaps || []).find((gap) => gap.code === 'source_failed')?.count ??
      (item.sources || []).filter((source) => source.status === 'failed').length
    );
  }

  function stageStatus(stage, item) {
    if (!collection.has(stage))
      return item.status === 'failed' ? '未完成' : statusLabels[item.status];
    if (!Number.isSafeInteger(item.usableCount)) return statusLabels[item.status];
    if (!['partial', 'done', 'failed'].includes(item.status)) return statusLabels[item.status];
    const failed = failedSources(item);
    const count = number.format(item.usableCount);
    const result =
      item.count > item.usableCount
        ? `${count} / ${number.format(item.count)} 条可用`
        : `${count} 条可用`;
    return failed ? `${result} · ${number.format(failed)} 个来源失败` : result;
  }

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(text, click, className = 'small subtle') {
    const node = make('button', className, text);
    node.type = 'button';
    node.dataset.accessView = '';
    node.addEventListener('click', click);
    return node;
  }

  function formattedTime(value) {
    if (!value) return '';
    if (/^\d{4}-\d\d-\d\d$/.test(value)) return value;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? chinaTime.format(date) : '';
  }

  function presentation(event) {
    if (event?.type !== 'market_activity' || !Object.hasOwn(stages, event.stage)) return null;
    const status = stageStatus(event.stage, event);
    const stage = stages[event.stage];
    const count = typeof event.count === 'number' ? ` · ${number.format(event.count)} 条` : '';
    return {
      label: stage.name + (status ? ' · ' + status : ''),
      message:
        event.detail ||
        event.message ||
        (event.status === 'running' ? stage.action : `${status || '进度已更新'}${count}`)
    };
  }

  function snapshot(run) {
    if (!run?.id) return null;
    const events = (run.events || []).filter(presentation);
    const evidence = run.marketEvidence;
    if (!events.length && !evidence) return null;
    const active = ['queued', 'running'].includes(run.status);
    const data = Object.fromEntries(Object.keys(stages).map((id) => [id, {}]));
    for (const event of events) data[event.stage] = { ...event };
    for (const report of evidence?.stages || []) {
      if (Object.hasOwn(data, report.stage))
        data[report.stage] = {
          ...data[report.stage],
          ...report,
          ready: typeof report.count === 'number' && report.count > 0
        };
    }
    for (const [id, item] of Object.entries(data)) {
      if (!Object.hasOwn(statusLabels, item.status)) item.status = active ? 'waiting' : 'skipped';
      if (!active && item.status === 'running') item.status = 'stopped';
      // Older runs called routine sampling and freshness filtering "partial".
      if (
        collection.has(id) &&
        item.status === 'partial' &&
        item.usableCount > 0 &&
        (item.coverageGaps?.length || item.sources?.length) &&
        !failedSources(item)
      )
        item.status = 'done';
    }
    return {
      id: run.id,
      active,
      fullTopics: run.marketRecommendation?.full === true,
      date: evidence?.date,
      stages: data,
      latest: events.at(-1)?.stage || (evidence ? 'synthesis' : 'delegate')
    };
  }

  function mount(anchor) {
    const card = make('section', 'assistant-market');
    card.setAttribute('aria-label', '市场调研进度');
    const head = make('header', 'assistant-market-head');
    const title = make('strong', '', '市场调研');
    const date = make('time', 'assistant-market-date');
    date.title = '北京时间';
    const timeline = make('ol', 'assistant-market-stages');
    const current = make('div', 'assistant-market-current');
    const marker = make('span', 'assistant-market-work-marker');
    marker.setAttribute('aria-hidden', 'true');
    const detail = make('span');
    current.append(marker, detail);
    const evidence = make('details', 'assistant-market-evidence');
    evidence.append(make('summary', '', '查看情报来源与条目'));
    const body = make('div', 'assistant-market-evidence-body');
    evidence.append(body);
    const view = {
      card,
      date,
      current,
      marker,
      detail,
      evidence,
      body,
      following: true,
      pages: new Map(),
      steps: {}
    };
    view.follow = button('跟随进度', () => {
      view.following = !view.following;
      update(view);
    });
    head.append(title, date, view.follow);
    for (const [id, stage] of Object.entries(stages)) {
      const li = make('li');
      const step = button(
        '',
        () => {
          view.selected = id;
          view.following = false;
          update(view);
        },
        'assistant-market-stage'
      );
      const badge = make('small');
      const progress = make('span', 'assistant-market-stage-progress');
      progress.setAttribute('aria-hidden', 'true');
      const label = make('span', '', stage.name);
      step.append(make('span', 'assistant-market-dot'), label, badge, progress);
      step.firstElementChild.setAttribute('aria-hidden', 'true');
      li.append(step);
      timeline.append(li);
      view.steps[id] = { li, step, label, badge, progress };
    }
    evidence.addEventListener('toggle', () => {
      if (!evidence.open) return;
      view.selected = evidenceStage(view);
      view.following = false;
      update(view);
    });
    card.append(head, timeline, current, evidence);
    anchor.before(card);
    mounted.set(anchor, view);
    return view;
  }

  async function action(view, trigger, run, fallback) {
    if (!view.options.isCurrent() || !trigger.isConnected) return;
    view.feedback.textContent = '';
    trigger.disabled = true;
    try {
      await run();
    } catch (error) {
      if (view.options.isCurrent() && trigger.isConnected)
        view.feedback.textContent = view.options.notice(error, fallback);
    } finally {
      if (trigger.isConnected) trigger.disabled = false;
    }
  }

  function sourceSummary(source) {
    const freshness = Object.hasOwn(freshnessLabels, source.freshness)
      ? freshnessLabels[source.freshness]
      : '';
    const published = formattedTime(source.sourceUpdatedAt || source.publishedAt);
    const fetched = formattedTime(source.fetchedAt || source.observedAt || source.attemptedAt);
    return [
      freshness,
      typeof source.count === 'number' ? `${number.format(source.count)} 条` : '',
      Number.isSafeInteger(source.sourceReportedCount) && source.sourceReportedCount > source.count
        ? `来源标示共 ${number.format(source.sourceReportedCount)} 条`
        : '',
      Number.isSafeInteger(source.pagesRead) && Number.isSafeInteger(source.pagesRequested)
        ? `已读 ${number.format(source.pagesRead)} / ${number.format(source.pagesRequested)} 页`
        : '',
      source.hasMore === true && '来源还有后续页',
      published && `来源更新时间 ${published}`,
      fetched && `查询时间 ${fetched}`,
      coverageLabels[source.coverage],
      sourceStatuses[source.status]
    ]
      .filter(Boolean)
      .join(' · ');
  }

  function appendSources(view, item) {
    if (!item.sources?.length) return;
    const list = make('ul', 'assistant-market-sources');
    for (const source of item.sources) {
      const row = make('li');
      row.append(make('strong', '', source.name || source.title || '查询来源'));
      if (source.sourceName && source.sourceName !== source.name)
        row.append(make('small', '', source.sourceName));
      const summary = sourceSummary(source);
      if (summary) row.append(make('small', '', summary));
      if (source.error || source.reason)
        row.append(
          make(
            'small',
            '',
            view.options.notice(source.error || source.reason, '这项来源未返回可用数据。')
          )
        );
      for (const warning of source.warnings || [])
        row.append(make('small', '', view.options.notice(warning, '来源有读取限制。')));
      if (stages[view.evidenceStage].route && source.id && safeUrl(source.url)) {
        const open = button('打开来源页', (event) =>
          action(
            view,
            event.currentTarget,
            () =>
              view.options.open({
                rankingBoard: source.origin === 'public_novelcatch' ? 'novelcatch-short' : source.id
              }),
            '暂时无法打开来源页。'
          )
        );
        open.dataset.marketFocus = `source-${source.id}`;
        row.append(open);
      }
      list.append(row);
    }
    view.body.append(list);
  }

  function safeUrl(value) {
    try {
      const url = new URL(value);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password)
        return url.href;
    } catch {}
    return '';
  }

  function rows(view, page) {
    const list = make('ol', 'assistant-market-rows');
    list.setAttribute('aria-label', '本次取得的情报条目');
    for (const item of page.items) {
      const li = make('li');
      const headline = [item.evidenceId, item.rank ? `第 ${item.rank} 名` : '', item.title]
        .filter(Boolean)
        .join(' · ');
      li.append(make('strong', '', headline || '未提供标题'));
      const timestamp = formattedTime(
        item.sourceDataAt || item.publishedAt || item.sourceUpdatedAt || item.updatedAt || item.date
      );
      const date =
        timestamp &&
        `${item.timestampLabel || (item.publishedAt ? '发布时间' : '更新时间')} ${timestamp}`;
      const meta = [
        item.sourceName || item.platform,
        item.author,
        item.category,
        date,
        freshnessLabels[item.freshness]
      ]
        .filter(Boolean)
        .join(' · ');
      if (meta) li.append(make('small', '', meta));
      const metrics = (
        Array.isArray(item.metricLabels)
          ? item.metricLabels
          : Object.entries(item.metrics || {})
              .filter(([, value]) => typeof value === 'string' || typeof value === 'number')
              .map(([key, value]) => `${key} ${value}`)
      ).join(' · ');
      if (metrics) li.append(make('small', '', metrics));
      const excerpt = item.excerpt || item.summary || item.snippet;
      if (excerpt) li.append(make('p', '', excerpt));
      const url = safeUrl(item.url || item.sourceUrl);
      if (url) {
        const links = make('div', 'assistant-market-item-actions');
        const itemId = item.itemId || item.id;
        if (item.snapshotId && itemId) {
          const open = button('打开原文', (event) =>
            action(
              view,
              event.currentTarget,
              () => view.options.open({ snapshotId: item.snapshotId, itemId }),
              '暂时无法打开原文，可以复制链接后查阅。'
            )
          );
          open.dataset.marketFocus = `open-${item.evidenceId || itemId}`;
          links.append(open);
        }
        const copy = button('复制链接', (event) => {
          const trigger = event.currentTarget;
          return action(
            view,
            trigger,
            async () => {
              if (global.studio?.copyText) await global.studio.copyText(url);
              else await navigator.clipboard.writeText(url);
              if (view.options.isCurrent() && trigger.isConnected)
                view.feedback.textContent = '已复制原文链接。';
            },
            '未能复制原文链接。'
          );
        });
        copy.dataset.marketFocus = `copy-${item.evidenceId || itemId}`;
        links.append(copy);
        li.append(links);
      }
      list.append(li);
    }
    return list;
  }

  async function loadPage(view, stage, offset = 0) {
    const page = view.pages.get(stage) || { items: [] };
    if (page.loading || !view.options.isCurrent() || !view.card.isConnected) return;
    const options = view.options;
    const id = view.data.id;
    page.loading = true;
    page.error = '';
    view.pages.set(stage, page);
    updateEvidence(view);
    try {
      const result = await options.read(stage, offset);
      if (view.data.id !== id || !options.isCurrent()) return;
      page.items.push(...(result.items || []));
      page.total = result.total;
      page.next =
        Number.isInteger(result.nextOffset) && result.nextOffset > offset
          ? result.nextOffset
          : null;
    } catch (error) {
      page.error = options.notice(error, '情报条目暂时未能读出，请重试。');
    } finally {
      page.loading = false;
      if (view.selected === stage && view.data.id === id && options.isCurrent())
        updateEvidence(view);
    }
  }

  function evidenceStage(view) {
    if (collection.has(view.selected)) return view.selected;
    return [...collection].find((id) => view.data.stages[id].ready) || 'novel';
  }

  function updateEvidence(view) {
    if (!view.evidence.open) return;
    const stage = evidenceStage(view);
    const item = view.data.stages[stage];
    const page = view.pages.get(stage);
    const key = JSON.stringify([
      view.data.id,
      stage,
      item.status,
      item.count,
      item.sources,
      item.usableCount,
      item.checkedSourceCount,
      item.readSourceCount,
      item.coverageGaps,
      item.ready,
      page?.loading,
      page?.error,
      page?.items.length,
      page?.total
    ]);
    if (key === view.evidenceKey) return;
    view.evidenceKey = key;
    const focused = view.body.contains(document.activeElement)
      ? document.activeElement.dataset.marketFocus
      : null;
    const scrollTop = view.evidenceStage === stage ? view.body.scrollTop : 0;
    view.evidenceStage = stage;
    view.body.replaceChildren();
    view.feedback = make('p', 'assistant-market-feedback');
    view.feedback.setAttribute('role', 'status');
    const route = stages[stage].route;
    if (route) {
      const go = button(`打开${stage === 'media' ? '自媒体榜单' : '小说榜单'}`, (event) =>
        action(
          view,
          event.currentTarget,
          () => view.options.navigate(route),
          '当前页面暂时无法切换。'
        )
      );
      go.dataset.marketFocus = 'route';
      view.body.append(go);
    }
    view.body.append(view.feedback);
    if (typeof item.usableCount === 'number') {
      view.body.append(
        make(
          'p',
          '',
          `可用于本轮推荐 ${number.format(item.usableCount)} / ${number.format(item.count || 0)} 条`
        )
      );
    }
    if (item.sources?.length) {
      const returned =
        item.readSourceCount ??
        item.sources.filter((source) => source.status === 'ok' && source.count > 0).length;
      const checked = Number.isSafeInteger(item.checkedSourceCount)
        ? `已尝试 ${number.format(item.checkedSourceCount)} 个 · `
        : '';
      view.body.append(
        make(
          'p',
          '',
          `${checked}返回数据的来源 ${number.format(returned)} / ${number.format(item.sources.length)} 个`
        )
      );
    }
    const gaps = (item.coverageGaps || [])
      .filter(({ code, count }) => Object.hasOwn(gapLabels, code) && Number.isSafeInteger(count))
      .map(({ code, count }) => gapLabels[code](number.format(count)));
    if (gaps.length) view.body.append(make('p', '', gaps.join(' · ')));
    appendSources(view, item);
    if (page?.items.length) {
      view.body.append(
        make(
          'p',
          '',
          `已显示 ${number.format(page.items.length)} / ${number.format(page.total)} 条`
        ),
        rows(view, page)
      );
    }
    if (page?.loading) view.feedback.textContent = '正在读取情报条目…';
    if (page?.error) view.feedback.textContent = page.error;
    if (page?.error || page?.next != null) {
      const more = button(page.error ? '重试读取' : '继续查看条目', () =>
        loadPage(view, stage, page.next || 0)
      );
      more.dataset.marketFocus = 'more';
      more.setAttribute('aria-disabled', String(page.loading));
      view.body.append(more);
    } else if (page?.total === 0) view.feedback.textContent = '本次没有可展示的条目。';
    if (!item.ready && !page?.items.length) {
      if (item.count > 0)
        view.feedback.textContent = view.data.active
          ? '正在整理已取得的条目。'
          : '已记录查询结果，条目明细未保存。';
      else
        view.feedback.textContent = ['waiting', 'running'].includes(item.status)
          ? '查询结果就绪后会显示在这里。'
          : '本次没有取得可展示的条目。';
    }
    view.body.scrollTop = scrollTop;
    if (focused) {
      const restore = [...view.body.querySelectorAll('[data-market-focus]')].find(
        (control) => control.dataset.marketFocus === focused
      );
      (restore || view.evidence.firstElementChild).focus({ preventScroll: true });
    }
    if (!page && item.ready) void loadPage(view, stage);
  }

  function update(view) {
    const { data } = view;
    const stageName = (id) =>
      id === 'synthesis' && data.fullTopics ? '完整选题' : stages[id].name;
    if (view.following || !view.selected) view.selected = data.latest;
    view.follow.setAttribute('aria-pressed', String(view.following));
    view.date.textContent = data.date || '';
    view.date.dateTime = data.date || '';
    for (const [id, step] of Object.entries(view.steps)) {
      const item = data.stages[id];
      if (step.li.dataset.status !== item.status) step.li.dataset.status = item.status;
      const status = stageStatus(id, item);
      const count =
        collection.has(id) && typeof item.count === 'number'
          ? `${number.format(item.count)} 条`
          : '';
      const checked =
        Number.isInteger(item.completed) && item.total > 0
          ? `${item.completed}/${item.total} 个来源`
          : '';
      step.badge.textContent =
        count && item.status === 'done' && !Number.isSafeInteger(item.usableCount) ? count : status;
      step.label.textContent = stageName(id);
      step.step.setAttribute('aria-pressed', String(id === view.selected));
      step.step.setAttribute(
        'aria-label',
        [stageName(id), status, count, checked].filter(Boolean).join('，')
      );
      step.progress.style.setProperty(
        '--checked',
        checked ? Math.min(1, item.completed / item.total) : 0
      );
    }
    const current = data.stages[view.selected];
    const shown = presentation({ ...current, stage: view.selected, type: 'market_activity' });
    const checked =
      current.status === 'running' && current.total > 0 && Number.isInteger(current.completed)
        ? `（已查 ${current.completed}/${current.total} 个来源）`
        : '';
    const message = current.status === 'stopped' ? statusLabels.stopped : shown.message;
    const detailText = `${stageName(view.selected)} · ${view.options.notice(message, statusLabels[current.status])}${checked}`;
    if (view.detail.textContent !== detailText) {
      view.detail.textContent = detailText;
      const active = current.status === 'running';
      view.current.classList.toggle('is-working', active);
      view.marker.getAnimations().forEach((animation) => animation.cancel());
      if (active && !global.matchMedia('(prefers-reduced-motion: reduce)').matches)
        view.marker.animate(
          [
            { transform: 'translateX(-4px)', opacity: 0.25 },
            { transform: 'translateX(0)', opacity: 1 }
          ],
          { duration: 370, easing: 'cubic-bezier(.16, 1, .3, 1)' }
        );
    }
    updateEvidence(view);
  }

  function render(run, options) {
    let data;
    const signature = JSON.stringify([
      run?.id,
      run?.status,
      run?.events?.length,
      run?.events?.at(-1),
      run?.marketEvidence
    ]);
    for (const anchor of options.anchors.filter(Boolean)) {
      let view = mounted.get(anchor);
      if (run?.id && view?.signature === signature) {
        view.options = options;
        continue;
      }
      if (data === undefined) data = snapshot(run);
      if (!data || (view && view.data?.id !== data.id)) {
        view?.card.remove();
        mounted.delete(anchor);
        view = null;
      }
      if (!data) continue;
      view ||= mount(anchor);
      view.signature = signature;
      view.data = data;
      view.options = options;
      update(view);
    }
  }

  global.SJAssistantMarket = { presentation, render };
})(window);
