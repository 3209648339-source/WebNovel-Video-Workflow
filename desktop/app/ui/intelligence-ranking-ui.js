(function (global) {
  'use strict';

  const PAGE_SIZE = 12;
  const LIMIT = 100;
  const CATALOG_DEADLINE_MS = 8000;
  const BOARD_DEADLINE_MS = 60000;
  const METRICS = [
    ['在读', '在读'],
    ['作品积分', '积分'],
    ['月票', '月票'],
    ['readCount', '在读'],
    ['view', '播放'],
    ['view_count', '播放'],
    ['tweet_volume', '帖子'],
    ['like_count', '赞'],
    ['comment_count', '评论'],
    ['collect_count', '收藏'],
    ['detail_text', ''],
    ['play', '播放'],
    ['postCount', '帖子量'],
    ['热度', '热度'],
    ['hotScore', '热度'],
    ['hot_value', '热度'],
    ['hot', '热度'],
    ['num', '热度'],
    ['raw_hot', '热度'],
    ['阅读', '阅读'],
    ['字数', ''],
    ['分榜', ''],
    ['榜种', '']
  ];
  const PLATFORM_NAMES = {
    fanqie: '番茄小说',
    qimao: '七猫中文网',
    shuqi: '书旗小说',
    qidian: '起点中文网',
    jinjiang: '晋江文学城',
    zongheng: '纵横中文网',
    faloo: '飞卢小说',
    heiyan: '黑岩阅读',
    baidu: '百度小说热搜',
    zhihu: '知乎盐言'
  };
  const NOVEL_BOARD_PLATFORM = {
    'fanqie-public': 'fanqie',
    'qimao-public': 'qimao',
    'shuqi-public': 'shuqi',
    'shuqi-subscribe': 'shuqi',
    'shuqi-popularity': 'shuqi',
    'faloo-weekly-rewards': 'faloo',
    'qidian-public': 'qidian',
    'jinjiang-monthly': 'jinjiang',
    'zongheng-new-book': 'zongheng',
    'heiyan-public': 'heiyan',
    'baidu-novel': 'baidu',
    'zhihu-salt': 'zhihu'
  };
  const FETCH_STATES = {
    empty: '来源本次没有返回榜单条目。',
    login_required: '来源要求登录或验证。',
    unsupported: '来源暂不提供可读榜单。',
    failed: '榜单读取失败。'
  };
  const shuqiSubscription = id => id === 'shuqi-subscribe';
  const officialBoards = {
    'zongheng-new-book': { kind: 'zongheng-new-book-popularity', schema: 'reignix.zongheng.new-book.v1',
      title: '新书榜', metric: '人气', field: 'popularity', source: 'popularitySourceUrl', at: 'popularityObservedAt' },
    'shuqi-popularity': { kind: 'popularity', schema: 'reignix.shuqi.popularity.v1',
      title: '人气榜', metric: '人气值', field: 'popularity', source: 'popularitySourceUrl', at: 'popularityObservedAt' },
    'faloo-weekly-rewards': { kind: 'faloo-weekly-rewards', schema: 'reignix.faloo.weekly-rewards.v1',
      title: '周打赏榜', metric: '周打赏', unit: '点', field: 'weeklyRewards', source: 'metricSourceUrl', at: 'metricObservedAt' }
  };
  const officialBookstore = id => Object.hasOwn(officialBoards, id);
  const observedBookstore=id=>shuqiSubscription(id) || id==='shuqi-public' || officialBookstore(id);
  const legacySelection = {
    'shuqi-public': 'shuqi-popularity',
    'shuqi-subscribe': 'shuqi-popularity',
    'shuqi-male-subscribe': 'shuqi-popularity',
    'shuqi-female-subscribe': 'shuqi-popularity',
    'zongheng-monthly': 'zongheng-new-book',
    'zongheng-weekly-click': 'zongheng-new-book',
    'faloo-weekly-clicks': 'faloo-weekly-rewards'
  };
  function novelBookstores(boards) {
    const allowed=new Set(['fanqie','qidian','jinjiang','qimao','shuqi','zongheng','faloo']);
    const selected=new Map();
    for(const board of boards) {
      const platform=NOVEL_BOARD_PLATFORM[board.id] || NOVEL_BOARD_PLATFORM[legacySelection[board.id]] ||
        (allowed.has(board.id) ? board.id : NOVEL_BOARD_PLATFORM[board.sourceId] || board.searchPlatform);
      if(board.legacy || !allowed.has(platform))continue;
      const prior=selected.get(platform);
      const currentOfficial=NOVEL_BOARD_PLATFORM[board.id]===platform && !legacySelection[board.id];
      if(!prior || legacySelection[prior.id]===board.id ||
          (currentOfficial && !NOVEL_BOARD_PLATFORM[prior.id]))selected.set(platform,board);
    }
    return [...selected.values()];
  }
  const bookstoreLabel = { fanqie: '番茄', qidian: '起点', jinjiang: '晋江', qimao: '七猫',
    shuqi: '书旗', zongheng: '纵横', faloo: '飞卢', heiyan: '黑岩' };
  const number = new Intl.NumberFormat('zh-CN');
  const SEARCH_PLATFORMS = new Set([
    'x',
    'youtube',
    'douyin',
    'bilibili',
    'weibo',
    'zhihu',
    'baidu',
    'toutiao',
    'xiaohongshu',
    'fanqie',
    'qimao',
    'shuqi',
    'qidian',
    'jinjiang',
    'zongheng',
    'faloo'
  ]);

  function element(tag, className = '', value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  function button(label, action, className = '', browse = false) {
    const node = element('button', className, label);
    node.type = 'button';
    node.addEventListener('click', action);
    if (browse) node.dataset.accessView = 'true';
    return node;
  }

  function loadingTrend(row) {
    const raw = (row.trendPreview || []).filter(p => Number.isFinite(Date.parse(p.observedAt)) &&
      Number.isSafeInteger(p.value) && p.value >= 0).sort((a,b) => Date.parse(a.observedAt)-Date.parse(b.observedAt));
    const beijingDay = point => Math.floor((Date.parse(point.observedAt)+8*3600000)/86400000);
    const points = [...new Map(raw.map(point=>[beijingDay(point),point])).values()];
    if (new Set(points.map(p=>p.value)).size<2) return null;
    const last = points.at(-1), label = row.trendLabel || '榜单指标', unit = row.trendUnit || '';
    const caption = label+'走势 · '+points.length+' 个观测日 · 最近 '+number.format(last.value)+unit;
    const control = element('figure','rank-initial-trend');
    control.title = caption;
    control.setAttribute('aria-label',row.title+'，'+caption);
    const ns = 'http://www.w3.org/2000/svg';
    const graphic = (tag, attrs) => {
      const el = document.createElementNS(ns, tag);
      for (const [name,value] of Object.entries(attrs)) el.setAttribute(name,String(value));
      return el;
    };
    const width=640, height=100;
    const svg = graphic('svg',{viewBox:'0 0 '+width+' '+height,'aria-hidden':'true'});
    const weekly = ['zongheng-new-book-popularity','faloo-weekly-rewards'].includes(row.boardKind);
    const values = points.map(p=>p.value), min=Math.min(...values), max=Math.max(...values);
    const start=beijingDay(points[0]), span=beijingDay(last)-start;
    const coords=points.map(p=>({
      x:span ? 4+(width-8)*(beijingDay(p)-start)/span : width/2,
      y:min===max ? height/2 : unit==='名' ? 4+(height-8)*(p.value-min)/(max-min) : height-4-(height-8)*(p.value-min)/(max-min)
    }));
    let run=[];
    const draw = () => {
      if (run.length>1) svg.append(graphic('polyline',{points:run.map(p=>p.x+','+p.y).join(' ')}));
      run=[];
    };
    for (let i=0;i<points.length;i++) {
      const before=points[i-1], next=points[i];
      if (before) {
        const previousDay=beijingDay(before), nextDay=beijingDay(next);
        if (next.breakBefore || nextDay-previousDay>1 ||
          weekly && Math.floor((previousDay+3)/7)!==Math.floor((nextDay+3)/7)) draw();
      }
      run.push(coords[i]);
    }
    draw();
    for (const p of coords) svg.append(graphic('circle',{cx:p.x,cy:p.y,r:points.length===1?3:1.9}));
    const labelDay = point => new Date(beijingDay(point)*86400000).toISOString().slice(0,10);
    const range=element('div','rank-initial-trend-range');
    range.append(element('span','',labelDay(points[0])),element('span','',labelDay(last)));
    control.append(element('figcaption','',caption),svg,range);
    return control;
  }

  function external(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port
        ? url.href
        : '';
    } catch {
      return '';
    }
  }

  function link(text, url, open, className = '') {
    const safe = external(url);
    const node = element(safe ? 'a' : 'span', className, text);
    if (safe) {
      node.href = safe;
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
      node.dataset.accessView = 'true';
      node.addEventListener('click', (event) => {
        event.preventDefault();
        void open();
      });
    }
    return node;
  }

  function field(label, input) {
    const control = element('label', 'rank-field');
    control.append(element('span', '', label), input);
    return control;
  }

  function option(value, label) {
    const node = element('option', '', label);
    node.value = value;
    return node;
  }

  function categoryOf(row) {
    const value = row.category || row.metrics?.题材 || row.metrics?.分类;
    return typeof value === 'string' ? value.trim() : '';
  }

  function translatedTitleOf(row) {
    const translated = typeof row.translatedTitle === 'string' ? row.translatedTitle.trim() : '';
    return translated && translated !== String(row.title ?? '').trim() ? translated : '';
  }

  // 来源值可能已自带单位，例如 UApi 备用源的 hot_value 为「977 万热度」。
  // 仅当值未以该标签结尾时才补标签，避免同一单元格出现「977 万热度 热度」。
  function metricOf(row) {
    if(row.boardKind==='click')return row.readers==null?'读数待核':number.format(row.readers)+' 人正在阅读';
    if(row.boardKind==='daily-heat')return row.heatDisplay+' 热度 · '+row.boardTag+(row.tied?' · 合排并列':'');
    if(row.boardKind==='daily-month-votes' && row.captureWindow)return number.format(row.dailyVotes)+' 本日月票 · '+screenshotClock(row.captureWindow);
    if(row.boardKind==='daily-month-votes') return row.method==='same-day-difference'
      ? '今日净增 '+row.dailyVotes.toLocaleString('zh-CN')+' 票' : row.dailyVotes.toLocaleString('zh-CN')+' 今日月票';
    if(row.boardKind==='monthly-votes') return row.monthDisplay==null ? '本月第 '+row.rank+' 名' : row.monthDisplay+' 本月月票';
    if(row.boardKind==='weekly-recom') return row.weeklyVotes==null ? '周推荐第 '+row.rank+' 名' : row.weeklyVotes.toLocaleString('zh-CN')+' 周推荐票';
    if(Number.isSafeInteger(row.weeklyClicks)) return number.format(row.weeklyClicks)+' 周点击';
    if(row.readership) return readerLabel(row.readership);
    for (const [id, label] of METRICS) {
      const raw = row.metrics?.[id];
      let text = '';
      if (typeof raw === 'number') text = number.format(raw);
      else if (typeof raw === 'string') text = raw.trim();
      if (!text) continue;
      return !label || text.endsWith(label) ? text : `${text} ${label}`;
    }
    return '—';
  }

  const readerCalendar = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'});
  const ticketClock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hour12:false});
  const screenshotClock=window=>'手机截图 '+ticketClock.format(new Date(window.from))+'–'+ticketClock.format(new Date(window.to));
  function readerLabel(observation) {
    const day = readerCalendar.format(new Date());
    const old = observation.day !== day;
    const label = old && observation.label === '今日阅读' ? '当日阅读' : observation.label;
    return observation.provider+' · '+(old ? observation.day+' ' : '')+(observation.displayCount || number.format(observation.count))+' 人'+
      (label === '在读人数' ? '在读' : label.replace(/人数$/,''))+(observation.stale?'（上次核实）':'');
  }

  function marketSignalFor(row, asOf, signal = row.marketSignal) {
    if (!signal || !/^\d{4}-\d\d-\d\d$/.test(asOf || '') || signal.asOf !== asOf || signal.bookId !== (row.bookId || row.id) ||
        !row.title || signal.title !== row.title || !row.author || signal.author !== row.author ||
        !external(signal.sourceUrl) || !signal.provider || !signal.period ||
        !Number.isFinite(Date.parse(signal.sourceUpdatedAt)) || !Number.isFinite(Date.parse(signal.observedAt)) ||
        typeof signal.displayValue !== 'string' || !signal.displayValue.trim()) return null;
    let text;
    if (signal.kind === 'readingIndexRank' && signal.period === asOf && signal.label === '阅读指数榜' && signal.unit === '名' &&
        Number.isSafeInteger(signal.value) && signal.value > 0 && String(signal.value) === signal.displayValue)
      text = '阅读指数榜第 ' + signal.displayValue + ' 名';
    if (signal.kind === 'monthlyVotes' && signal.period === asOf.slice(0,7) && signal.label === '本月月票' && signal.unit === '张' &&
        Number.isSafeInteger(signal.value) && signal.value >= 0 && /^\d+(?:\.\d{1,2})?[万亿]?$/.test(signal.displayValue))
      text = '本月月票 ' + signal.displayValue + ' 票';
    if (signal.kind === 'salesRankChange' && signal.period === asOf && signal.label === '畅销榜较前一日' && signal.unit === '位' &&
        external(signal.previousSourceUrl) && (signal.value === null || Number.isInteger(signal.value)) &&
        /^(?:(?:上升|下降)\s*\d+\s*位|持平|新入前\s*50)$/.test(signal.displayValue))
      text = '畅销榜较前一日 · ' + signal.displayValue;
    if (!text) return null;
    const beijing = stamp => new Date(stamp).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false});
    return {...signal, text, timing:'来源更新 ' + beijing(signal.sourceUpdatedAt) + ' · 核对 ' + beijing(signal.observedAt) +
      '（北京时间）' + (signal.precision === 'rounded' ? ' · 来源显示约数' : '')};
  }

  function hasCurrentReaders(value) {
    if (!value || value.stale) return false;
    // An already-open snapshot can outlive the backend's 75-minute freshness window.
    const now = Date.now(), age = now - Date.parse(value.observedAt);
    return age >= 0 && age <= 75 * 60000 && value.day === readerCalendar.format(now);
  }

  function currentWeeklyBoard(snapshot) {
    if (snapshot?.boardKind !== 'weekly-recom' || !snapshot.indexedQidian ||
        snapshot.error || snapshot.items?.length !== 50 || snapshot.coverage?.count !== 50) return false;
    const today = readerCalendar.format(Date.now());
    const monday = new Date(today + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    const firstDay = monday.toISOString().slice(0, 10);
    return snapshot.weekStart === firstDay && snapshot.asOf >= firstDay && snapshot.asOf <= today;
  }

  function usableQidianEdition(snapshot) {
    if(snapshot?.boardKind==='daily-month-votes' || snapshot?.boardKind==='monthly-votes'){
      const today=readerCalendar.format(Date.now());
      return snapshot.indexedQidian && !snapshot.error && snapshot.items?.length>0 &&
        (snapshot.boardKind==='daily-month-votes'?snapshot.asOf===today:snapshot.asOf?.slice(0,7)===today.slice(0,7));
    }
    return snapshot?.indexedQidian && !snapshot.error && (snapshot.boardKind === 'weekly-recom'
      ? currentWeeklyBoard(snapshot) : !snapshot.warnings?.length);
  }

  function verifiedMonthlyEdition(snapshot) {
    return snapshot?.boardKind === 'monthly-votes' && usableQidianEdition(snapshot) &&
      snapshot.asOf === readerCalendar.format(Date.now()) && !snapshot.stale && snapshot.check?.sourceRead === true;
  }

  function time(value) {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN') : '未提供';
  }

  function matchesRankSource(id,snap) {
    if (id === 'douyin-hot') return snap?.platform === 'douyin' && snap.boardKind === id;
    if (shuqiSubscription(id)) return snap?.sourceId===id && snap.schema==='reignix.shuqi.subscribe.v1' && snap.channel==='all';
    if (officialBookstore(id)) {
      const source = officialBoards[id];
      return snap?.sourceId===id && snap.schema===source.schema && snap.boardKind===source.kind;
    }
    return true;
  }

  function officialZonghengEmpty(snapshot) {
    return snapshot?.boardKind===officialBoards['zongheng-new-book'].kind && snapshot.items?.length===0 &&
      !snapshot.error && !snapshot.stale;
  }

  function snapshotQuality(snapshot) {
    if (!snapshot?.items?.length && !officialZonghengEmpty(snapshot)) return 0;
    return snapshot.stale || snapshot.error ? 1 : 2;
  }

  function shouldKeepSnapshot(current, incoming) {
    if(['daily-month-votes','monthly-votes'].includes(current?.boardKind)){
      if(!usableQidianEdition(current))return false;
      if(current.boardKind==='daily-month-votes' && incoming?.boardKind==='monthly-votes')return true;
    }
    const quality = snapshotQuality(current) - snapshotQuality(incoming);
    if (quality) return quality > 0;
    const updated = (snapshot) => Date.parse(
      snapshot?.sourceUpdatedAt || snapshot?.fetchedAt || snapshot?.collectedAt || ''
    );
    return updated(current) > updated(incoming);
  }

  function failureMessage(error, status) {
    if (error?.code === 'RESEARCH_PRIVATE_ADDRESS' || error?.code === 'RESEARCH_DNS')
      return '暂时无法连接这个来源。可以重试或打开原站。';
    if (status === 'login_required') return FETCH_STATES.login_required;
    return error?.message || FETCH_STATES[status];
  }

  function cleanBoardLabel(value, fallback = '') {
    const text = String(value || '')
      .replace(
        /\s*[·•-]\s*(?:第三方资料|第三方聚合来源|Like Polling|公开备用来源|备用来源).*$/iu,
        ''
      )
      .trim();
    return text || fallback;
  }

  function targetLabel(target) {
    if (!target) return '';
    if (target.projectId === 'short-draft') return '当前中/短篇表单';
    return [target.projectName, target.eventTitle].filter(Boolean).join(' · ');
  }

  function mount(container, ctx, kind) {
    let disposed = false;
    let board, initializing;
    const start = () => {
      if (disposed) return;
      initializing ??= initialize().finally(() => {
        initializing = null;
      });
      return initializing;
    };
    async function initialize() {
      const status = element('p', 'muted', '正在读取可用榜单平台。');
      status.setAttribute('role', 'status');
      container.replaceChildren(status);
      let timer;
      try {
        const deadline = new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                Object.assign(new Error('本机尚未返回榜单目录，可以重试。'), {
                  code: 'RANKING_CATALOG_TIMEOUT'
                })
              ),
            CATALOG_DEADLINE_MS
          );
        });
        const catalog = await Promise.race([ctx.command('research.catalog', {}), deadline]);
        if (disposed) return;
        const catalogBoards = catalog.rankings?.[kind];
        if (!Array.isArray(catalogBoards)) throw Error('当前没有已配置的榜单平台。');
        const platforms = new Map(
          (catalog.sources || []).map((source) => [source.id, source.platform])
        );
        const boards = kind === 'novel' ? novelBookstores(catalogBoards.map(board => ({
          ...board, searchPlatform: platforms.get(board.sourceId) || board.searchPlatform
        }))) : catalogBoards;
        if (!boards.length) {
          status.textContent = '当前暂无对外展示的榜单。';
          return;
        }
        board = mountBoard(
          container,
          ctx,
          kind,
          boards,
          catalog.platformSearchPlatforms
        );
      } catch (error) {
        if (disposed) return;
        const signedIn = global.SJAccess?.accountId?.();
        const notice = element(
          'p',
          'muted',
          signedIn || error.code === 'RANKING_CATALOG_TIMEOUT'
            ? error.message || '可用榜单平台读取失败。'
            : '登录 REIGNIX 后可读取已授权的平台榜单。'
        );
        container.replaceChildren(
          notice,
          button('重试', () => void start(), '', true)
        );
        if (!signedIn)
          container.append(
            button(
              '登录 / 查看账号',
              () => document.querySelector('[data-route="membership"]')?.click(),
              '',
              true
            )
          );
      } finally {
        clearTimeout(timer);
      }
    }
    void start();
    return {
      refresh: () => (board ? board.refresh() : start()),
      dispose() {
        disposed = true;
        board?.dispose();
      }
    };
  }

  function mountBoard(container, ctx, kind, boards, platformSearchPlatforms) {
    const isNovel = kind === 'novel';
    const actionName = isNovel ? '选入参考' : '转选题';
    const account = () => global.SJAccess?.accountId?.() ?? null;
    const title = isNovel ? '小说榜单' : '自媒体榜单';
    const states = new Map();
    const refreshViews = new Map();
    const boardRequests = new Map();
    let visibleNovelList, revealTimer;
    const readerJobs = new WeakMap();
    const savedBoard = (() => {
      try {
        return (window.SJLocalStorage || localStorage).getItem('reignix.ranking.' + kind) || '';
      } catch {
        return '';
      }
    })();
    let owner = account(),
      selected = Math.max(
        0,
        boards.findIndex(board => board.id === savedBoard || board.id === legacySelection[savedBoard])
      ),
      page = 1,
      disposed = false,
      generation = 0;
    let dialogGeneration = 0,
      saving = false;
    let sourceRequest = 0;
    let translationTimer,
      translationRequest = 0;
    let translatingSnapshot = null;
    let refreshBatch = null;
    let loadingEntry = false;
    const fanqieIndex = boards.findIndex((b) => b.id === 'fanqie-public');
    const shuqiBoard = i => ['shuqi-public','shuqi-subscribe'].includes(boards[i]?.id);
    const qidianBoard = i => isNovel && boards[i]?.id === 'qidian-public' && !ctx.useCollectedOnly;
    const progressiveBoard = i => isNovel && officialBookstore(boards[i]?.id) && !ctx.useCollectedOnly;
    const scopedBoard = (i) => isNovel && i >= 0 && i === fanqieIndex && !ctx.useCollectedOnly;
    let fqScope = { page:1, query:'' };
    let fqTicket = 0, fqRequest = null, searchTimer;
    let organization = null;
    let openingBatch = null;
    const currentPage = () => states.get(fanqieIndex)?.snapshot;
    
    function stopTranslation() {
      clearTimeout(translationTimer);
      translationRequest++;
      if (translatingSnapshot) {
        void ctx
          .command('research.public.translate', { snapshotId: translatingSnapshot, itemIds: [] })
          .catch(() => {});
        translatingSnapshot = null;
      }
    }

    container.classList.add('rank-workbench', 'moli-crystal-report');
    if (isNovel) container.classList.add('rank-novel-index');
    const header = element('header', 'rank-header');
    const heading = element('h2', '', title);
    const aiPick = button('阿探整理榜单', () => void openOrganization(), 'primary rank-ai-pick', true);
    const refresh = button(
      '',
      () => void refreshBoards(),
      'rank-refresh',
      true
    );
    const refreshCurrent = button(
      '刷新当页', () => void manualRefresh(selected), 'rank-refresh-current', true
    );
    const openingAction = isNovel && !ctx.useCollectedOnly && button('补齐本榜分析', () => void checkBoardOpenings(), 'rank-check-openings', true);
    const webSearch = isNovel ? null : global.SJResearchWebSearch?.create(ctx, kind, platformSearchPlatforms);
    const actions = element('div', 'rank-header-actions');
    actions.append(aiPick, refresh, refreshCurrent);
    header.append(heading, actions);

    const tabs = element('div', 'rank-platforms');
    tabs.setAttribute('aria-label', '榜单平台');
    const platformButtons = boards.map(({ id, name, searchPlatform }, index) => {
      const labelText = isNovel ? bookstoreLabel[NOVEL_BOARD_PLATFORM[id]] || name : name;
      const btn = button('', () => select(index), 'moli-crystal-tab', true);
      const iconKey = isNovel ? NOVEL_BOARD_PLATFORM[id] || id : searchPlatform || id;
      const svgHtml = global.MoliIcons?.platformIcon?.(iconKey);
      if (svgHtml) {
        const slot = element('span', 'moli-platform-ico');
        slot.setAttribute('aria-hidden', 'true');
        slot.innerHTML = svgHtml;
        btn.append(slot);
      }
      btn.append(document.createTextNode(labelText));
      return btn;
    });
    tabs.append(...platformButtons);
    const organizeDialog = element('dialog','rank-dialog rank-organize-dialog');
    organizeDialog.setAttribute('aria-label','阿探整理榜单');
    const refreshNotice = element('p','rank-context rank-refresh-notice');
    refreshNotice.setAttribute('role','status');
    const stateLine = element('p', 'rank-context');
    stateLine.setAttribute('role', 'status');
    const assignmentStatus = element('div', 'rank-provenance');
    assignmentStatus.hidden = true;
    assignmentStatus.setAttribute('role', 'status');
    const sourceStatus = element('div', 'rank-provenance');
    sourceStatus.hidden = true;
    sourceStatus.setAttribute('role', 'status');
    const results = element('section', 'rank-results');
    const dialog = element('dialog', 'rank-dialog');
    dialog.setAttribute('aria-label', isNovel ? '选入小说创作' : '转为创作选题');
    dialog.addEventListener('cancel', (event) => {
      if (saving) event.preventDefault();
    });
    dialog.addEventListener('close', () => {
      dialogGeneration++;
    });
    const bookDialog = element('dialog', 'rank-dialog rank-book-dialog');
    bookDialog.setAttribute('aria-label', '作品情报与深度分析');
    let bookDialogGeneration = 0;
    let bookHistory = [];
    let updateOpenShuqi;
    let dossierController, dossierOwner, dossierGeneration, dossierTrigger, triggerBookId;
    function bookController(token, account) {
      if (!dossierController || dossierOwner !== account || dossierGeneration !== token) {
        dossierOwner = account;
        dossierGeneration = token;
        dossierController = global.SJFanqieBookView.createController(ctx.command.bind(ctx), () => own(token,account), args => ctx.command('research.book.analysisCache',args));
      }
      return dossierController;
    }
    function matchesBook(detail, row, platform) {
      const alias = platform === 'shuqi' && detail?.rankedTitle === row.title && detail?.title === row.currentTitle;
      return detail?.schema === 'reignix.'+platform+'.dossier.'+(platform==='zongheng'?'v3':'v1') && detail.bookId === (row.bookId || row.id) &&
        (detail.title === row.title || alias) && (!row.author || detail.author === row.author);
    }
    function showOpeningProgress() {
      if (!openingAction) return;
      if (!(shuqiBoard(selected) || officialBookstore(boards[selected]?.id)) || !owner) {
        openingAction.remove();
        return;
      }
      if (!openingAction.parentNode) actions.append(openingAction);
      const batch = openingBatch?.index===selected?openingBatch:null;
      openingAction.disabled = batch?.running ? Boolean(batch.stop) : Boolean(openingBatch?.running) || loadingEntry || Boolean(refreshBatch) || Boolean(states.get(selected)?.loading);
      let label = '补齐本榜分析';
      if (batch?.running) label = batch.stop ? '正在收尾' : batch.total ? `核查 ${batch.done}/${batch.total} · 停止` : '正在刷新 · 停止';
      else if (batch?.total) label = `分析 ${batch.passed}/${batch.total} · ${batch.passed===batch.total?'复核':'续查'}`;
      else if (batch?.issue) label = '重试本榜分析';
      openingAction.textContent = label;
      openingAction.title = batch?.issue || (batch?.running ? '停止领取下一本，当前作品完成后保存。' : '先刷新本榜，再用当前阿探模型分析实测指标和可核对的公开开篇。');
    }
    async function checkBoardOpenings() {
      if (openingBatch?.running) {
        openingBatch.stop = true;
        showOpeningProgress();
        return;
      }
      const index = selected, token = generation, currentOwner = owner;
      const boardId=boards[index]?.id, platform=NOVEL_BOARD_PLATFORM[boardId];
      if (!currentOwner || !(shuqiBoard(index) || officialBookstore(boardId)) || loadingEntry || refreshBatch || states.get(index)?.loading) return;
      const batch = openingBatch = {index,running:true, stop:false, total:0, done:0, passed:0, issue:''};
      const active = () => openingBatch === batch && own(token, currentOwner);
      showOpeningProgress();
      try {
        await manualRefresh(index);
        if (!active() || batch.stop) return;
        const view = refreshViews.get(index), snapshot = view?.snapshot;
        if (view?.phase !== 'ready' || !matchesRankSource(boardId,snapshot) || !snapshot?.id || snapshot.stale) {
          throw Error(view?.message || '本次未取得最新榜单。');
        }
        const rows = snapshot.items.filter(r => r.rank >= 1 && r.rank <= 50);
        if (!rows.length) throw Error('本次榜单没有可核对的作品。');
        const controller = bookController(token, currentOwner);
        const chosen = await controller.selection();
        batch.total = rows.length;
        let next = 0;
        async function worker() {
          while (active() && !batch.stop && next < rows.length) {
            const row = rows[next++];
            try {
              const detail = await ctx.command('research.cloud.bookDetail', {platform, bookId:row.bookId || row.id,
                view:'dossier', asOf:snapshot.asOf, snapshotId:snapshot.id, days:30,force:true,...(boardId==='shuqi-popularity'?{board:'popularity'}:{})});
              if (!active()) return;
              if (!matchesBook(detail, row, platform) || detail.snapshotId !== snapshot.id || detail.asOf !== snapshot.asOf ||
                  detail.rank !== row.rank) throw Error('本次书页与原榜书名或名次未能核实。');
              const stale=detail.profileStale || detail.catalogStale || (platform==='zongheng' && Boolean(detail.catalogIssue));
              const check=detail.openingCheck;
              const checked=Number.isFinite(Date.parse(check?.checkedAt)) && Array.isArray(check?.chapterIds)
                ? new Set(check.chapterIds) : new Set();
              const fresh=stale ? [] : detail.chapters.filter(ch=>ch.sample && ch.url && ch.sampleScope!=='opening-only' &&
                (platform==='shuqi' ? checked.has(ch.id) : !ch.sampleCached && ch.readStatus==='verified'));
              if (![1,2,3].every(n=>fresh.some(ch=>ch.n===n))) {
                await controller.analyze(detail,global.SJFanqieBookView.sources(detail),undefined,chosen);
                throw Error(stale?'本次未能复核作品页或开篇目录。':'本次重新核对了覆盖章末的原文 '+fresh.length+'/3 章。');
              }
              await controller.analyzeSavedOpening(detail, chosen);
              batch.passed++;
            } catch (err) {
              batch.issue = '第 '+row.rank+' 名《'+row.title+'》'+(err?.message || '本轮未完成。');
              if (/PROVIDER_CHANGED|UNAUTHENTICATED|MEMBERSHIP_REQUIRED|MODEL_QUOTA|INSUFFICIENT_BALANCE|MANAGED_ASSISTANT_UNAVAILABLE/.test(err?.code || '')) batch.stop = true;
            } finally {
              batch.done++;
              if (active()) showOpeningProgress();
            }
          }
        }
        showOpeningProgress();
        await Promise.all([worker(), worker()]);
      } catch (err) {
        batch.issue = err?.message || '整榜分析暂未完成。';
      } finally {
        batch.running = false;
        if (active()) showOpeningProgress();
      }
    }
    bookDialog.addEventListener('close', () => {
      if (bookDialog.open) return;
      bookDialogGeneration++;
      bookHistory = [];
      updateOpenShuqi = null;
      bookDialog.classList.remove('is-dossier');
      const origin = dossierTrigger?.isConnected && dossierTrigger!==document.body ? dossierTrigger :
        [...results.querySelectorAll('[data-rank-id]')].find(el=>el.dataset.rankId===triggerBookId)?.querySelector('.rank-entry-title');
      origin?.focus({preventScroll:true});
      dossierTrigger = null;
      triggerBookId = null;
    });
    container.replaceChildren(
      header,
      tabs,
      stateLine,
      assignmentStatus,
      sourceStatus,
      results,
      organizeDialog,
      dialog,
      bookDialog
    );
    if (webSearch) container.append(webSearch.dialog);
    webSearch?.dialog.addEventListener('close', () => {
      if (!disposed) render();
    });

    function fetchFanqie(args = { ...fqScope, action:'view' }) {
      const next = { page:1, query:'', ...args };
      clearTimeout(searchTimer);
      const key = JSON.stringify(next);
      if (fqRequest?.key === key) return fqRequest.promise;
      const token=generation, identity=owner, ticket=++fqTicket;
      const before=states.get(fanqieIndex);
      const previous=before?.snapshot?.scope?.page===next.page && before.snapshot.scope.query===next.query ? before.snapshot : null;
      if (next.action === 'search' || next.action === 'view') refreshViews.delete(fanqieIndex);
      fqScope={page:next.page,query:next.query};
      states.set(fanqieIndex,{snapshot:previous,loading:true,assignments:previous?before.assignments:new Map()});
      if (selected===fanqieIndex) render();
      const current=()=>own(token,identity)&&ticket===fqTicket;
      const promise=(async()=>{
        try {
          const snap=await ctx.command('research.fanqie.rank',{ ...next, index:true, limit:50 });
          if (!current()) return;
          if (!snap?.indexedFanqie || snap.scope.query!==next.query || !Array.isArray(snap.items))
            throw Error('未取得可核对的番茄索引。');
          fqScope={page:snap.scope.page,query:snap.scope.query};
          const state={snapshot:snap,loading:false,error:'',assignments:new Map()};
          states.set(fanqieIndex,state);
          finishRefreshView(fanqieIndex,state);
          if(next.query && snap.coverage?.updatingNames && snap.coverage.namedMissing)
            searchTimer=setTimeout(()=>{if(current() && selected===fanqieIndex)void fetchFanqie({...fqScope,action:'search',indexId:snap.indexId});},8000);
          if (selected===fanqieIndex) render();
          void readAssignments(fanqieIndex,snap).then(assigned => {
            if (current() && states.get(fanqieIndex) === state) {
              Object.assign(state,assigned);
              if (selected===fanqieIndex) render();
            }
          });
        } catch(e) {
          if (current()) {
            const failed={snapshot:previous,loading:false,error:e.message || '索引读取失败。',assignments:previous?before.assignments:new Map()};
            states.set(fanqieIndex,failed);
            finishRefreshView(fanqieIndex,failed);
          }
        } finally {
          if (current()) { fqRequest=null; if (selected===fanqieIndex) render(); }
        }
      })();
      fqRequest={key,promise};
      return promise;
    }

    function organizationView(job) {
      const header=element('div','rank-search-heading');
      header.append(element('h3','','阿探整理榜单'),button('关闭',()=>organizeDialog.close(),'subtle',true));
      const feedback=element('p','muted',job.status);
      feedback.setAttribute('role','status');
      organizeDialog.replaceChildren(header,feedback);
      if (job.text) organizeDialog.append(element('div','rank-organize-answer',job.text));
      else if (job.error && job.verified?.length) {
        const facts=job.verified.slice(0,2).map(f=>f.text+'\n'+f.source);
        organizeDialog.append(element('div','rank-organize-verified','已核对的榜单记录\n'+facts.join('\n\n')));
      }
      if (job.done) organizeDialog.append(button(job.error?'重试':'重新整理',()=>{organization=null;void openOrganization();},'',true));
    }

    async function openOrganization() {
      if (!organizeDialog.open) organizeDialog.showModal();
      if (organization) { organizationView(organization);return; }
      const token=generation,identity=owner;
      const live=isNovel && Boolean(identity) && !ctx.useCollectedOnly;
      const fromTool=board=>live && ['fanqie','qidian','jinjiang','qimao','shuqi','zongheng','faloo'].includes(NOVEL_BOARD_PLATFORM[board.id] || NOVEL_BOARD_PLATFORM[board.sourceId]);
      const job={status:'正在核对各平台榜单…',text:'',done:false};
      organization=job;
      const current=()=>own(token,identity)&&organization===job;
      const show=(status)=>{job.status=status;if(current())organizationView(job);};
      try {
        show(job.status);
        const evidence=[];
        let fanqie;
        if (fanqieIndex>=0 && !ctx.useCollectedOnly && !fromTool(boards[fanqieIndex])) {
          try { fanqie=await ctx.command('research.fanqie.rank',{index:true,action:'overview'}); }
          catch(e) { evidence.push({平台:'番茄小说',状态:e.message || '来源不可用'}); }
        }
        if (!current()) return;
        // Opening the modal is an explicit request to organize the full catalog.
        if (refreshBatch?.promise) await refreshBatch.promise;
        if (!isNovel && !ctx.useCollectedOnly && current()) await loadAll(true);
        if (!current()) return;
        const need=boards.map((_,i)=>i).filter(i=>i!==fanqieIndex && !fromTool(boards[i]) && canLoad(boards[i]) && !states.get(i)?.snapshot && isNovel && !ctx.useCollectedOnly);
        const reads=async()=>{while(need.length&&current())await load(need.shift(),false);};
        await Promise.all(Array.from({length:Math.min(3,need.length)},reads));
        if (!current()) return;
        for (const [i,board] of boards.entries()) {
          if(fromTool(board))continue;
          const state=states.get(i);
          const snap=i===fanqieIndex&&!ctx.useCollectedOnly?fanqie:state?.snapshot;
          if(snap?.indexedQidian && !ctx.useCollectedOnly) await loadReaders(snap,false,i);
          if(!current()) return;
          if (!snap?.items?.length) {
            if (!evidence.some(e=>e.平台===board.name)) evidence.push({平台:board.name,状态:state?.error||'没有可核对的榜单'});
            continue;
          }
          const all=snap.items;
          if (!isNovel) {
            evidence.push({ 平台: board.name, 来源: snap.sourceName || board.name, 统计日: snap.sourceUpdatedAt,
              核对时间: snap.fetchedAt || snap.collectedAt, 状态: snap.stale || snap.error || state.error ? '历史快照' : '已读取',
              条数: all.length, 话题: all.filter(row => row.title && external(row.url)).map(row => ({
                标题: row.title, 名次: row.rank, 指标: metricOf(row), 链接: row.url
              })) });
            continue;
          }
          const counts={};
          for(const row of all){const key=categoryOf(row);if(key)counts[key]=(counts[key]||0)+1;}
          const candidates=snap.summary?all:all.slice(0,5);
          evidence.push({平台:board.name,来源:snap.sourceUrl||snap.sourcePageUrl||board.url,统计日:snap.asOf||snap.sourceUpdatedAt||null,
            核对时间:snap.fetchedAt||snap.collectedAt,状态:snap.stale||state?.error?'历史快照':'已读取',
            覆盖:snap.coverage||{条目:all.length},全榜统计:snap.summary||{各分类条目:counts},
            代表作:candidates.filter(r=>!r.titleMissing).map(r=>({书:r.title,分类:categoryOf(r),原榜名次:r.rank,索引序:r.displayPosition,
              在读:r.readers,指标:metricOf(r),读者观测:r.readership,七日在读变化:r.delta7,来源:r.url,
              分榜:r.memberships?.map(m=>[m.gender,m.list,m.category,m.rank,m.move])}))});
        }
        const hasEntries = e => (isNovel ? e.代表作 : e.话题)?.length;
        const available=evidence.filter(hasEntries);
        if(!available.length && !live) throw Error('各平台暂时没有可核对的数据，请刷新后重试。');
        const unavailable=evidence.filter(e=>!hasEntries(e)).map(e=>e.平台);
        const coverage='覆盖 '+available.length+' / '+boards.length+' 个平台'+(unavailable.length?' · 暂缺'+unavailable.join('、'):'');
        show(live?'阿探正在核对书城榜单…':coverage+'，阿探正在整理…');
        const organizer=global.SJRankingOrganization;
        job.verified=organizer.evidenceFor(available);
        const includeZongheng=boards.some(board=>board.id==='zongheng-new-book');
        const includeFaloo=boards.some(board=>board.id==='faloo-weekly-rewards');
        const names=includeFaloo?'番茄、起点、晋江、七猫、书旗、纵横和飞卢七个书城':includeZongheng?'番茄、起点、晋江、七猫、书旗和纵横六个书城':'番茄、起点、晋江、七猫和书旗五个书城';
        const input={kind:'novel',scope:'bookstores',includeQimao:true,includeShuqi:true,...(includeZongheng?{includeZongheng:true}:{}),...(includeFaloo?{includeFaloo:true}:{})};
        const prompt=(live?'@阿探 请刷新'+names+'的榜单，起点取本月月票。先调用 research.cloud.refresh，传 '+JSON.stringify(input)+'。从工具返回的 facts 中选择事实和对应的原样 id。其余平台可引用下面的 F 编号。按指定 JSON 格式回答。\n':'')+organizer.prompt(job.verified,unavailable,kind);
        const provider=await ctx.command('assistant.providers.list',{});
        if (!current()) return;
        const session=await ctx.command('assistant.sessions.create',{scope:'workspace',teamRoom:'research',title:'阿探 · '+title+'整理'});
        if (!current()) return;
        const run=await ctx.command('assistant.chat.start',{sessionId:session.id,teamSpeaker:'research',executionMode:live?'agent':'text',
          providerId:provider.roles?.research||provider.preferredAssistantId||provider.defaultProviderId||undefined,message:prompt});
        if (!run?.id) throw Error('阿探尚未开始整理，请重试。');
        while(current()) {
          const reply=await ctx.command('assistant.chat.get',{sessionId:session.id,runId:run.id});
          if(!current())return;
          const runState=reply.runs?.find(r=>r.id===run.id);
          if(runState?.status==='complete') {
            if(live && !runState.bookstoreFacts?.length)throw Error('阿探本轮尚未取得服务器的书城回执，可以重试。');
            const answer=reply.messages?.findLast(m=>m.role==='assistant'&&m.runId===run.id&&!m.incomplete&&m.content?.trim());
            if(!answer)throw Error('阿探已结束本轮，尚未返回整理结果。');
            job.verified=job.verified.concat(runState.bookstoreFacts || []);
            job.text=organizer.organize(answer.content,job.verified);
            const received=new Set((runState.bookstoreChecks || []).map(b=>b.platform));
            const missing=boards.filter(b=>fromTool(b) && !received.has(NOVEL_BOARD_PLATFORM[b.id] || NOVEL_BOARD_PLATFORM[b.sourceId])).map(b=>b.name);
            const gaps=[...unavailable,...missing];
            const localPlatforms=new Set((runState.bookstoreChecks || []).filter(b=>b.collector==='desktop').map(b=>b.platform));
            const localNames=boards.filter(b=>localPlatforms.has(NOVEL_BOARD_PLATFORM[b.id] || NOVEL_BOARD_PLATFORM[b.sourceId])).map(b=>b.name);
            job.done=true;
            show(live?'覆盖 '+(available.length+received.size)+' / '+boards.length+' 个平台'+
              (localNames.length?' · 本机核对了'+localNames.join('、'):'')+(gaps.length?' · 暂缺'+gaps.join('、'):''):coverage);
            return;
          }
          if(['failed','cancelled','interrupted'].includes(runState?.status))
            throw Error((typeof runState.error==='string'?runState.error:runState.error?.message) || '阿探本轮未完成，可以重试。');
          await new Promise(resolve=>setTimeout(resolve,900));
        }
      } catch(e) {
        if(current()){job.error=true;job.done=true;show(e.message||'整理失败，可以重试。');}
      }
    }

    function select(index) {
      if (selected === index) return;
      refreshViews.get(selected)?.releaseRow?.();
      stopTranslation();
      selected = index;
      if (observedBookstore(boards[index].id)) results.scrollTop=0;
      try {
        (window.SJLocalStorage || localStorage).setItem(
          'reignix.ranking.' + kind,
          boards[index].id
        );
      } catch {}
      sourceRequest++;
      sourceStatus.hidden = true;
      sourceStatus.replaceChildren();
      page = 1;
      if (progressiveBoard(index)) {
        // Share an in-flight scan. A completed background scan needs a new visible check.
        void load(index,true);
        render();
        return;
      }
      if (scopedBoard(index) && !states.has(index) && !refreshViews.has(index)) { void fetchFanqie(); return; }
      if (qidianBoard(index)) {
        const view = refreshViews.get(index);
        if (!view || (view.phase === 'ready' && !verifiedMonthlyEdition(view.snapshot))) {
          void manualRefresh(index);
          return;
        }
      }
      if (shuqiBoard(index) && !ctx.useCollectedOnly && states.get(index)?.snapshot &&
          states.get(index).snapshot.asOf!==readerCalendar.format(Date.now())) {
        void load(index,true);
        return;
      }
      if (
        (isNovel || !ctx.useCollectedOnly) &&
        !loadingEntry &&
        !refreshBatch &&
        canLoad(boards[index]) &&
        !states.has(index) && !refreshViews.has(index)
      )
        void load(index, false);
      else render();
    }

    function own(token, currentOwner = owner) {
      return !disposed && token === generation && currentOwner === account();
    }

    function canLoad(board) {
      return Boolean(
        !isNovel && !owner && board.sharedPlatform ? board.fallbackSourceId : board.sourceId
      );
    }

    function finishRefreshView(index, state) {
      const view = refreshViews.get(index);
      if (view?.phase !== 'waiting') return;
      const snapshot = state.snapshot;
      const latestPublished = usableQidianEdition(snapshot);
      const missedMonthlyCheck = snapshot?.boardKind === 'monthly-votes' && !verifiedMonthlyEdition(snapshot);
      const unverifiedMedia = !isNovel && (snapshot?.check?.sourceRead === false || (snapshot?.status && snapshot.status !== 'ok'));
      if (unverifiedMedia || (!snapshot?.items?.length && !officialZonghengEmpty(snapshot)) || state.error || snapshot.error || missedMonthlyCheck || (snapshot.stale && !latestPublished)) {
        view.phase = 'failed';
        view.message = state.error || snapshot?.error?.message || (missedMonthlyCheck && '本次未能核实本月月票榜。') ||
          (isNovel && snapshot?.warnings?.[0]) || '本次未能核实最新榜单。';
      } else {
        view.phase = 'ready';
        view.snapshot = snapshot;
      }
    }

    function manualRefresh(index) {
      if (progressiveBoard(index)) return load(index,true);
      if (qidianBoard(index)) {
        if (refreshViews.get(index)?.phase === 'waiting') return boardRequests.get(index)?.promise || refreshBatch?.promise;
      } else if (loadingEntry || refreshBatch) return refreshBatch?.promise;
      if (organization?.done) organization = null;
      if (!isNovel) stopTranslation();
      for (const [i, board] of boards.entries()) {
        if ((index === undefined || i === index) && canLoad(board) && !progressiveBoard(i))
          refreshViews.set(i, { phase: 'waiting', shown: 0 });
      }
      if (index === undefined || index === selected) results.scrollTop = 0;
      render();
      if (officialBookstore(boards[index]?.id) || shuqiSubscription(boards[index]?.id)) return load(index,true);
      return loadAll(true, index);
    }

    function refreshBoards() {
      return manualRefresh();
    }

    function applyCloudBoards(cloudBoards, token, currentOwner, replaceExisting = false) {
      let applied = 0;
      for (const { boardId, snapshot } of cloudBoards || []) {
        const index = boards.findIndex((board) => board.id === boardId);
        if (index < 0 || !snapshot?.id || scopedBoard(index)) continue;
        if(boards[index].id==='shuqi-public' && snapshot.schema!=='reignix.shuqi.click.v1')continue;
        if (!matchesRankSource(boards[index].id,snapshot) || progressiveBoard(index) && !recordedEdition(index,snapshot)) continue;
        if(boards[index].id==='qimao-public' && snapshot.schema!=='reignix.qimao.daily-heat.v1')continue;
        if (boards[index].id === 'qidian-public' && (!snapshot.indexedQidian ||
            snapshot.boardKind!=='monthly-votes' && !(ctx.useCollectedOnly && snapshot.boardKind==='daily-month-votes'))) continue;
        if (['daily-month-votes','monthly-votes'].includes(snapshot.boardKind) && !usableQidianEdition(snapshot)) continue;
        if (snapshot.boardKind === 'weekly-recom' && !currentWeeklyBoard(snapshot)) continue;
        const emptyZongheng=officialZonghengEmpty(snapshot);
        if (isNovel && replaceExisting && !emptyZongheng && (!snapshot.items?.length || snapshot.error || snapshot.stale ||
            (snapshot.status && snapshot.status !== 'ok'))) continue;
        if (!snapshot.items?.length && !replaceExisting && !emptyZongheng) continue;
        const current = states.get(index);
        const previous = current?.snapshot;
        const view = refreshViews.get(index);
        if (progressiveBoard(index) && (view || replaceExisting)) {
          if(view && recordedEdition(index,snapshot) && Date.parse(snapshot.fetchedAt)<view.startedAt &&
              !(snapshot.id===view.snapshot?.id && snapshot.fetchedAt===view.snapshot?.fetchedAt) &&
              (!view.previous || Date.parse(snapshot.fetchedAt)>Date.parse(view.previous.fetchedAt))){
            view.previous=snapshot;
            if(current && view.phase==='failed')current.snapshot=snapshot;
            if(current && view.phase==='partial' && (!view.partialChosen || view.showHistory)){
              view.showHistory=true;
              current.snapshot=snapshot;
            }
          }
          if(!replaceExisting && !refreshBatch && !boardRequests.has(index) && selected===index && view?.phase==='ready' &&
              !snapshot.error && !snapshot.stale && snapshot.id!==view.snapshot?.id &&
              Date.parse(snapshot.fetchedAt)>Date.parse(view.snapshot?.fetchedAt))void load(index,true);
          continue;
        }
        if (!replaceExisting && qidianBoard(index) && current && !previous &&
            (view?.phase === 'waiting' || view?.phase === 'failed')) {
          // Keep the saved edition available if the first live check fails.
          current.snapshot = snapshot;
          continue;
        }
        if (!replaceExisting && current?.loading) {
          current.checkCollectedAfterLoad = true;
          continue;
        }
        const monthly = snapshot.boardKind === 'monthly-votes' && previous?.boardKind === 'monthly-votes';
        const snapshotTime = s => Date.parse(s?.fetchedAt || s?.sourceUpdatedAt || '');
        const checkTime = s => Date.parse(s?.check?.attemptedAt || s?.collectedAt || s?.fetchedAt || '');
        const newerMonth = monthly && verifiedMonthlyEdition(snapshot) &&
          (snapshotTime(snapshot) > snapshotTime(previous) ||
            (snapshotTime(snapshot) === snapshotTime(previous) &&
             (checkTime(snapshot) > checkTime(previous) || previous.stale && checkTime(snapshot) === checkTime(previous))));
        const newerObservation=observedBookstore(boards[index].id) &&
          !snapshot.error && !snapshot.stale && snapshotTime(snapshot)>snapshotTime(previous);
        if (!replaceExisting && view) {
          const stamp=s=>Date.parse(s?.fetchedAt || s?.collectedAt || s?.sourceUpdatedAt || '');
          if (view.phase === 'waiting' || (!newerMonth && (view.phase==='failed' || !(stamp(snapshot)>stamp(previous))))) continue;
        }
        if (
          !replaceExisting &&
          ((!newerMonth && !newerObservation && previous?.id === snapshot.id) || shouldKeepSnapshot(previous, snapshot))
        )
          continue;
        const state = {
          snapshot: snapshot.items?.length || emptyZongheng ? snapshot : previous || snapshot,
          assignments: current?.assignments || new Map(),
          assignmentError: '',
          loading: false,
          error: snapshot.error?.message || ''
        };
        states.set(index, state);
        if (replaceExisting) finishRefreshView(index,state);
        else if (view) {
          if (view.phase==='ready' && view.snapshot===previous && (monthly || view.shown<previous.items.length))
            view.snapshot=snapshot;
          else if (newerMonth)
            refreshViews.set(index,{phase:'ready',snapshot,shown:0});
          else refreshViews.delete(index);
        }
        if (snapshot.items?.length || emptyZongheng) applied++;
        if (snapshot.items?.length) {
          void readAssignments(index, snapshot).then((assigned) => {
            if (!own(token, currentOwner) || states.get(index) !== state) return;
            Object.assign(state, assigned);
            if (selected === index) render();
          });
        }
      }
      return applied;
    }

    function batchLabel(batch){
      const [last]=batch.pending;
      const pending=batch.done && batch.pending.size===1 ? ' · '+(bookstoreLabel[NOVEL_BOARD_PLATFORM[boards[last].id]] || boards[last].name) : '';
      return '正在刷新 '+batch.done+'/'+batch.total+pending;
    }

    function loadAll(force, singleIndex, missingOnly = false, opening = false) {
      if (scopedBoard(singleIndex)) return fetchFanqie({ ...fqScope, action:'refreshPage', indexId:currentPage()?.indexId || '' });
      if (qidianBoard(singleIndex)) return load(singleIndex, force);
      if (refreshBatch) return refreshBatch.promise;
      const requested =
        singleIndex !== undefined
          ? [singleIndex]
          : [selected, ...boards.map((_, index) => index).filter((index) => index !== selected)];
      const order = requested.filter(
        (index) => !scopedBoard(index) && canLoad(boards[index]) &&
          !(opening && progressiveBoard(index)) &&
          (!missingOnly || (!states.get(index)?.snapshot?.items?.length && !boardRequests.has(index)))
      );
      const includeIndex = singleIndex===undefined && scopedBoard(fanqieIndex) && !ctx.useCollectedOnly && !missingOnly;
      const ownIndex = includeIndex ? fetchFanqie({ ...fqScope, action:force?'refreshAll':'view' }) : null;
      if (!order.length && !ownIndex) return;
      const progressiveJobs=new Map();
      for(const i of order)if(progressiveBoard(i) && boardRequests.has(i))progressiveJobs.set(i,boardRequests.get(i).promise);
      const batch = { done: 0, total: order.length + Number(includeIndex), pending:new Set(includeIndex?[...order,fanqieIndex]:order), cloudMode: false, progressiveJobs },
        token = generation,
        currentOwner = owner;
      refreshBatch = batch;
      function completedBoard(index) {
        if (refreshBatch === batch && own(token, currentOwner) && batch.pending.delete(index)) {
          batch.done++;
          refresh.textContent = batchLabel(batch);
        }
      }
      // When the user explicitly clicks 「刷新本榜」 or 「全部刷新」 while signed in,
      // ask the Guangzhou cloud hub to perform a real-time upstream scrape first.
      const hasIndexedBoards = isNovel && (fanqieIndex >= 0 || order.some(index => qidianBoard(index)));
      if (isNovel && force && currentOwner && !missingOnly && !(hasIndexedBoards && singleIndex===undefined) && !order.some(progressiveBoard)) {
        batch.cloudMode = true;
        render();
        refresh.textContent = singleIndex !== undefined ? '云端实时抓取中…' : '云端全部实时抓取中…';
        batch.promise = (async () => {
          try {
            const payload =
              singleIndex !== undefined ? { kind, boardId: boards[singleIndex].id } : { kind };
            const res = await ctx.command('research.cloud.refresh', payload);
            if (!own(token, currentOwner)) return;
            if (res?.fromCloud && Array.isArray(res.boards) && res.boards.length) {
              const requestedBoards=singleIndex===undefined ? res.boards : res.boards.filter(b=>b.boardId===boards[singleIndex].id);
              if (applyCloudBoards(requestedBoards, token, currentOwner, true) &&
                  order.every(i => refreshViews.get(i)?.phase !== 'waiting')) return;
            }
          } catch {
            // Fall back smoothly to local collection when offline, unauthenticated, or in isolated test mocks.
          }
          if (!own(token, currentOwner)) return;
          batch.cloudMode = false;
          render();
          async function fallbackWorker() {
            while (order.length && own(token, currentOwner)) {
              const index = order.shift();
              if (!batch.pending.has(index)) continue;
              await load(index, force);
              if (!own(token, currentOwner)) return;
              completedBoard(index);
            }
          }
          await Promise.all(Array.from({ length: Math.min(3, order.length) }, fallbackWorker));
        })().finally(() => {
          if (refreshBatch !== batch || !own(token, currentOwner)) return;
          refreshBatch = null;
          render();
        });
        return batch.promise;
      }
      render();
      async function worker() {
        while (order.length && own(token, currentOwner)) {
          const index = order.shift();
          if ((!isNovel || hasIndexedBoards) && force && currentOwner && !missingOnly && !qidianBoard(index) &&
              !officialBookstore(boards[index].id) && !shuqiSubscription(boards[index].id)) {
            let applied=0;
            try {
              const cloud=await ctx.command('research.cloud.refresh',{kind,boardId:boards[index].id});
              if (own(token,currentOwner) && (isNovel || cloud?.refreshedCount !== 0)) {
                const received = (cloud?.boards || []).filter(b => b.boardId === boards[index].id &&
                  (isNovel || b.snapshot?.items?.length && !b.snapshot.stale && !b.snapshot.error &&
                    b.snapshot.check?.sourceRead !== false && (!b.snapshot.status || b.snapshot.status === 'ok')));
                applied = applyCloudBoards(received,token,currentOwner,true);
                if (applied && selected === index) render();
              }
            } catch {}
            if(!applied && own(token,currentOwner)) await load(index,force);
          } else await (batch.progressiveJobs.get(index) || load(index, force));
          if (!own(token, currentOwner)) return;
          completedBoard(index);
        }
      }
      // Each novel platform has its own upstream and index. A slow site must not queue the other bookstores.
      const workers = Array.from({ length: Math.min(hasIndexedBoards ? 5 : 3, order.length) }, worker);
      if (ownIndex) workers.push(ownIndex.finally(()=>completedBoard(fanqieIndex)));
      batch.promise = Promise.all(workers).finally(() => {
        if (refreshBatch !== batch || !own(token, currentOwner)) return;
        refreshBatch = null;
        render();
      });
      return batch.promise;
    }

    async function readAssignments(index, snapshot, wait = (request) => request) {
      try {
        const assigned =
          !boards[index].sourceOnly && snapshot.items?.length
            ? await wait(ctx.command('research.reference.list', { snapshotId: snapshot.id }))
            : { items: [] };
        return { assignments: new Map(assigned.items.map((record) => [record.itemId, record])) };
      } catch (error) {
        return {
          assignments: new Map(),
          assignmentError: error.message || '选入记录暂时无法读取。'
        };
      }
    }

    async function hydrateCached(initial = false) {
      const token = generation;
      const currentOwner = owner;
      const entryIndex = selected;
      let result;
      try {
        result = await ctx.command('research.public.rankings.cached', { kind });
      } catch {
        return { fromCloud: false, applied: 0 };
      }
      if (!own(token, currentOwner)) return { fromCloud: false, applied: 0 };
      const applied = applyCloudBoards(result.boards || [], token, currentOwner, false);
      if (initial && ctx.useCollectedOnly && selected === entryIndex && !states.has(selected)) {
        const first = boards.findIndex((_, index) => states.get(index)?.snapshot);
        if (first >= 0) {
          refreshViews.get(selected)?.releaseRow?.();
          selected = first;
        }
      }
      render();
      return { fromCloud: Boolean(result.fromCloud), applied };
    }

    async function loadOnEntry() {
      const token = generation;
      const currentOwner = owner;
      loadingEntry = true;
      if (scopedBoard(selected)) void fetchFanqie();
      if (qidianBoard(selected)) void manualRefresh(selected);
      if (progressiveBoard(selected)) void load(selected,true);
      render();
      const hydrated = await hydrateCached(true);
      if (!own(token, currentOwner)) return;
      loadingEntry = false;
      // When the cloud hub already delivered fresh hourly snapshots, display immediately
      // without hammering local sites; the user can click 「刷新本榜 / 全部刷新」 anytime for live scraping.
      const cloudReady = hydrated?.fromCloud && hydrated.applied >= 3;
      if (shuqiBoard(selected) && !ctx.useCollectedOnly && states.get(selected)?.snapshot &&
          states.get(selected).snapshot.asOf!==readerCalendar.format(Date.now())) void load(selected,true);
      if (!ctx.useCollectedOnly && !isNovel && cloudReady &&
          (!states.get(selected)?.snapshot?.items?.length || (boards[selected]?.id === 'douyin-hot' && states.get(selected)?.snapshot?.stale)))
        void load(selected, Boolean(states.get(selected)?.snapshot?.stale));
      if (!ctx.useCollectedOnly && !cloudReady) void loadAll(isNovel, undefined, isNovel && fanqieIndex>=0 ? true : !isNovel,true);
      else if (!ctx.useCollectedOnly && isNovel && !scopedBoard(selected) && !qidianBoard(selected) && !progressiveBoard(selected) &&
          canLoad(boards[selected]) && !states.get(selected)?.snapshot?.items?.length && !states.get(selected)?.loading)
        void load(selected, false);
      if (!refreshBatch) render();
    }

    let lastAssistantRun;
    function collectedRankingsUpdated(event) {
      const detail = event?.detail || event?.data;
      if (detail) {
        if (!owner || detail.accountId !== String(owner) || ![kind, 'both'].includes(detail.kind) || !detail.runId ||
            lastAssistantRun === detail.runId) return;
        lastAssistantRun = detail.runId;
        if (scopedBoard(selected)) void fetchFanqie();
        else if (isNovel && !ctx.useCollectedOnly) void load(selected, false);
      }
      void hydrateCached();
    }

    let ticketMidnight;
    function scheduleTicketRollover() {
      if(!isNovel || disposed)return;
      const time=Date.now();
      const midnight=Date.parse(readerCalendar.format(time)+'T00:00:00+08:00')+86400000;
      ticketMidnight=setTimeout(()=>{
        if(disposed)return;
        if((boards[selected]?.id==='qimao-public' || observedBookstore(boards[selected]?.id)) && !ctx.useCollectedOnly)void load(selected,true);
        if(qidianBoard(selected)) void manualRefresh(selected);
        else if(boards[selected]?.id==='qidian-public') render();
        scheduleTicketRollover();
      }, Math.max(1,midnight-time));
    }

    function load(index, force = true, useFallback = false) {
      if (scopedBoard(index)) return fetchFanqie();
      const active = boardRequests.get(index);
      if (active && active.useFallback === useFallback && (active.force || !force)) return active.promise;
      const request = { force, useFallback };
      boardRequests.set(index, request);
      request.promise = (progressiveBoard(index) ? readOfficialPositions(index) : readBoard(index,force,useFallback)).finally(() => {
        const latest=boardRequests.get(index);
        if (latest===request) boardRequests.delete(index);
        else if (latest) return latest.promise;
      });
      if(progressiveBoard(index) && refreshBatch?.progressiveJobs && !refreshBatch.progressiveJobs.has(index))
        refreshBatch.progressiveJobs.set(index,request.promise);
      return request.promise;
    }

    function recordedEdition(index,snapshot) {
      const id=boards[index].id,metric=officialBoards[id];
      return Boolean(snapshot?.id && matchesRankSource(id,snapshot) && Number.isFinite(Date.parse(snapshot.fetchedAt)) &&
        readerCalendar.format(Date.parse(snapshot.fetchedAt))===snapshot.asOf && Array.isArray(snapshot.items) &&
        snapshot.items.length===Math.min(50,snapshot.sourcePositions) && (snapshot.items.length || officialZonghengEmpty(snapshot)) &&
        snapshot.items.every((b,i)=>b?.id && b.title && b.author && b.rank===i+1 && Number.isSafeInteger(b[metric.field]) &&
          b[metric.field]>=0 && external(b[metric.source])));
    }

    function holdVerifiedRow(view) {
      // A verified row is already rendered. Pace only the next foreground source check.
      return new Promise(resolve=>{
        let frame,timer;
        const finish=()=>{
          cancelAnimationFrame(frame);
          clearTimeout(timer);
          document.removeEventListener('visibilitychange',finish);
          delete view.releaseRow;
          resolve();
        };
        view.releaseRow=finish;
        document.addEventListener('visibilitychange',finish,{once:true});
        frame=requestAnimationFrame(()=>{timer=setTimeout(finish,100);});
      });
    }

    async function readOfficialPositions(index) {
      const token=generation, currentOwner=owner, before=states.get(index), oldView=refreshViews.get(index);
      oldView?.releaseRow?.();
      const state={...before,loading:true,error:'',assignmentError:''};
      const platform=NOVEL_BOARD_PLATFORM[boards[index].id];
      const name=bookstoreLabel[platform];
      const metric=officialBoards[boards[index].id];
      const previous=oldView && oldView.phase!=='ready' ? oldView.previous : before?.snapshot;
      const view={phase:'waiting',shown:0,startedAt:Date.now(),previous:recordedEdition(index,previous) ? previous : null};
      state.snapshot=null;
      states.set(index,state);
      refreshViews.set(index,view);
      const current=()=>own(token,currentOwner) && states.get(index)===state && refreshViews.get(index)===view;
      const paint=()=>{if(current() && selected===index)render();};
      const localEdition=platform==='shuqi' || platform==='faloo';
      let execution=localEdition?'desktop':undefined;
      try {
        // The full live edition pins the identities and supplies a usable detail link as soon as a row appears.
        for(let attempt=0;attempt<2;attempt++) {
          const scan=global.crypto.randomUUID();
          view.shown=0;view.phase='waiting';state.snapshot=null;paint();
          const snapshot=await ctx.command('research.public.query',{kind:'novel',mode:'ranking',
            sourceId:boards[index].sourceId,limit:50,force:true});
          if(!current())return;
          const recorded=recordedEdition(index,snapshot);
          if(!recorded || snapshot.error || snapshot.stale || snapshot.asOf!==readerCalendar.format(Date.now())){
            if(recorded && (!view.previous || Date.parse(snapshot.fetchedAt)>=Date.parse(view.previous.fetchedAt)))view.previous=snapshot;
            throw Error(snapshot?.error?.message || '本次未取得'+name+'官网'+metric.title+'。');
          }
          state.snapshot=snapshot;view.snapshot=snapshot;view.phase='checking';paint();
          let moved=false;
          for(const book of snapshot.items) {
            const checked=await ctx.command('research.public.bookstorePosition',{platform,scan,position:book.rank,
              ...(platform==='zongheng' && {format:snapshot.sourceUrl.startsWith('https://book.zongheng.com/')?'html':'api'}),
              ...(platform==='shuqi' && {channel:book.officialKind,channelRank:book.officialRank,edition:snapshot.id,fetchedAt:snapshot.fetchedAt}),
              ...(execution && {execution})});
            if(!current())return;
            if(checked?.schema!=='reignix.bookstore.position.v1' || checked.platform!==platform || !Number.isFinite(Date.parse(checked.observedAt)))
              throw Error('未取得该名次的官网核对回执。');
            if(!localEdition)execution=checked.execution;
            if(checked.total!==snapshot.items.length || checked.id!==book.id || checked.rank!==book.rank ||
              checked.title!==book.title || checked.author!==book.author || checked.value!==book[metric.field] ||
              (platform==='shuqi' && (checked.channel!==book.officialKind || checked.channelRank!==book.officialRank || checked.rankSourceUrl!==book.sourceUrl)) ||
              checked.sourceUrl!==book[metric.source] || readerCalendar.format(Date.parse(checked.observedAt))!==snapshot.asOf) {
              moved=true;break;
            }
            state.snapshot=snapshot;view.shown++;paint();
            if(view.shown<snapshot.items.length && selected===index && document.visibilityState==='visible')
              await holdVerifiedRow(view);
            if(!current())return;
          }
          if(moved && attempt===0)continue;
          if(moved)throw Error('核对期间官网榜单发生变化，请重新刷新。');
          state.snapshot=snapshot;view.phase='ready';
          state.assignments=new Map();
          void readAssignments(index,snapshot).then(assigned=>{if(current()){Object.assign(state,assigned);paint();}});
          return;
        }
      } catch(error) {
        if(!current())return;
        state.error=error.message || name+metric.title+'暂未核实。';
        view.phase=view.shown?'partial':'failed';
        view.message=state.error;
        view.showHistory=Boolean(view.previous);
        state.snapshot=view.previous || (view.shown?view.snapshot:null);
      } finally {
        if(current()){state.loading=false;paint();}
      }
    }

    async function readBoard(index, force, useFallback) {
      const { sharedPlatform } = boards[index];
      const fallback = qidianBoard(index) ? null : boards[index].fallbackSourceId;
      const publicOnly = !isNovel && !owner && sharedPlatform;
      const sourceId = useFallback || publicOnly ? fallback : boards[index].sourceId;
      const before = states.get(index);
      if (!sourceId) return;
      if (selected === index) stopTranslation();
      const token = generation,
        currentOwner = owner;
      const state = { ...before, loading: true, error: '', assignmentError: '', readerForce:force };
      states.set(index, state);
      if (selected === index) render();
      let timer;
      const deadlineMs=qidianBoard(index) ? 98000 : BOARD_DEADLINE_MS;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Object.assign(new Error('此平台等候超过 '+deadlineMs/1000+' 秒，可单独重试。'), {
            code: 'RANKING_PLATFORM_TIMEOUT'
          })),
          deadlineMs
        );
      });
      const wait = (task) => Promise.race([task, deadline]);
      try {
        const read = (id, shared) =>
          wait(
            ctx.command(shared ? 'research.query' : 'research.public.query', {
              kind,
              mode: 'ranking',
              sourceId: id,
              limit: LIMIT,
              force
            })
          );
        let snapshot;
        try {
          snapshot = qidianBoard(index)
            ? await wait(ctx.command('research.qidian.rank', { board:'monthly', force }))
            : await read(sourceId, (sharedPlatform || boards[index].id === 'douyin-hot' && currentOwner) && !useFallback && !publicOnly);
        } catch (error) {
          if (
            error.code === 'RANKING_PLATFORM_TIMEOUT' ||
            !fallback ||
            useFallback ||
            publicOnly ||
            !own(token, currentOwner)
          )
            throw error;
          snapshot = { error: { message: error.message }, items: [] };
        }
        if (!own(token, currentOwner) || states.get(index)!==state) return;
        if (snapshot.items?.length && !matchesRankSource(boards[index].id,snapshot)) throw Error('返回的榜单与当前书城不符，请重新读取。');
        if (qidianBoard(index) && (snapshot.boardKind!=='monthly-votes' || !usableQidianEdition(snapshot))) {
          throw Error('本次未取得本月月票榜，请重试。');
        }
        if (
          (!snapshot.items?.length || snapshot.error) &&
          fallback &&
          !useFallback &&
          !publicOnly
        ) {
          const primary = snapshot;
          try {
            const backup = await read(fallback, false);
            snapshot = shouldKeepSnapshot(primary, backup) ? primary : backup;
            if (snapshot === backup && snapshot.items?.length) {
              snapshot = {
                ...snapshot,
                warnings: [
                  ...(snapshot.warnings || []),
                  primary.error?.message
                    ? '首选来源：' + primary.error.message + ' 当前显示公开备用来源。'
                    : '当前显示公开备用来源。'
                ]
              };
            } else if (primary.items?.length || (primary.error && !snapshot.error))
              snapshot = primary;
          } catch (error) {
            if (primary.items?.length) snapshot = primary;
            else throw error;
          }
          if (!own(token, currentOwner)) return;
        }
        if (qidianBoard(index) && force && !verifiedMonthlyEdition(snapshot) &&
            usableQidianEdition(state.snapshot)) {
          state.error = failureMessage(snapshot.error) || '本次未能核实本月月票榜。';
          return;
        }
        const checkedEdition = qidianBoard(index) && usableQidianEdition(snapshot) &&
          (!before?.snapshot || snapshot.asOf > before.snapshot.asOf ||
           (snapshot.asOf === before.snapshot.asOf && Date.parse(snapshot.fetchedAt) >= Date.parse(before.snapshot.fetchedAt)));
        if (!checkedEdition && shouldKeepSnapshot(before?.snapshot, snapshot)) {
          state.error = failureMessage(snapshot.error, snapshot.status) || '本次未取得更新的榜单。';
          return;
        }
        if (states.get(index)!==state) return;
        if (qidianBoard(index) || refreshViews.get(index)?.phase==='waiting') {
          state.snapshot=snapshot;
          state.assignments=new Map();
          state.loading=false;
          finishRefreshView(index,state);
          if (snapshot.indexedQidian && !ctx.useCollectedOnly) void loadReaders(snapshot, force, index);
          if(selected===index) render();
          void readAssignments(index, snapshot).then(assigned => {
            if (own(token, currentOwner) && states.get(index) === state) {
              Object.assign(state, assigned);
              if (selected===index) render();
            }
          });
          return;
        }
        const assigned = await readAssignments(index, snapshot, wait);
        if (!own(token, currentOwner) || states.get(index)!==state) return;
        state.snapshot = snapshot;
        Object.assign(state, assigned);
      } catch (error) {
        if (!own(token, currentOwner)) return;
        state.error = failureMessage(error) || '榜单读取失败。';
        if (!global.SJAccess?.accountId?.() && sharedPlatform && !useFallback)
          state.error += ' 当前共享榜单通道需要登录，请登录后重试；小说公开榜单仍可浏览。';
      } finally {
        clearTimeout(timer);
        if (own(token, currentOwner) && states.get(index) === state) {
          state.loading = false;
          if(force) finishRefreshView(index,state);
          if (selected === index) render();
          if (state.snapshot?.indexedQidian && !state.error) void loadReaders(state.snapshot,force,index);
          if (state.checkCollectedAfterLoad) {
            delete state.checkCollectedAfterLoad;
            void hydrateCached();
          }
        }
      }
    }

    async function translateBoard(index, state, snapshot, token, currentOwner, itemIds, request) {
      try {
        const response = await ctx.command('research.public.translate', {
          snapshotId: snapshot.id,
          itemIds
        });
        if (
          !own(token, currentOwner) ||
          states.get(index) !== state ||
          state.snapshot !== snapshot ||
          request !== translationRequest ||
          selected !== index ||
          response?.status !== 'ready' ||
          !Array.isArray(response.items)
        )
          return;
        const translations = new Map(
          response.items
            .filter(
              (item) => typeof item?.id === 'string' && typeof item.translatedTitle === 'string'
            )
            .map(({ id, translatedTitle }) => [id, translatedTitle.trim()])
        );
        let changed = false;
        const items = snapshot.items.map((item) => {
          const translatedTitle = translations.get(item.id);
          if (!translatedTitle || translatedTitle === item.translatedTitle) return item;
          changed = true;
          return { ...item, translatedTitle };
        });
        if (!changed) {
          if (response.pending)
            translationTimer = setTimeout(
              () =>
                void translateBoard(index, state, snapshot, token, currentOwner, itemIds, request),
              1200
            );
          return;
        }
        state.snapshot = { ...snapshot, items };
        const focused = document.activeElement;
        const row = focused?.closest('[data-rank-id]');
        const focusIndex =
          row && results.contains(row)
            ? [...row.querySelectorAll('a,button')].indexOf(focused)
            : -1;
        render();
        if (focusIndex >= 0) {
          const next = [...results.querySelectorAll('[data-rank-id]')].find(
            (entry) => entry.dataset.rankId === row.dataset.rankId
          );
          (next?.querySelectorAll('a,button')[focusIndex] || platformButtons[selected]).focus({ preventScroll: true });
        }
      } catch {
        // The original titles are already usable.
      }
    }

    function render() {
      if(updateOpenShuqi && shuqiBoard(selected)) updateOpenShuqi(states.get(selected)?.snapshot);
      const board = boards[selected];
      const {
        id,
        sourceId,
        name: platform,
        limitation,
        sharedPlatform,
        searchPlatform
      } = board;
      const state = states.get(selected);
      const refreshView = refreshViews.get(selected);
      const quietOfficial=isNovel && officialBookstore(id);
      refreshNotice.remove();
      refreshNotice.replaceChildren();
      if(quietOfficial)stateLine.remove();
      else if(!stateLine.isConnected)assignmentStatus.before(stateLine);
      if(qidianBoard(selected) && state?.snapshot && (state.snapshot.boardKind!=='monthly-votes' || !usableQidianEdition(state.snapshot)))state.snapshot=null;
      const showingRecorded=Boolean(progressiveBoard(selected) && refreshView?.previous && state?.snapshot===refreshView.previous &&
        (refreshView.phase==='failed' || refreshView.phase==='partial' && refreshView.showHistory));
      const held = !showingRecorded && (refreshView?.phase === 'waiting' || refreshView?.phase === 'failed');
      const snapshot = held ? null : state?.snapshot;
      aiPick.disabled = !isNovel && (held || Boolean(refreshBatch));
      const limit = isNovel ? 50 : LIMIT;
      const checkingPositions=!showingRecorded && progressiveBoard(selected) && ['checking','partial'].includes(refreshView?.phase);
      const shownItems=checkingPositions ? snapshot.items.slice(0,refreshView.shown) : snapshot?.items || [];
      const rows = scopedBoard(selected) ? shownItems.filter(row=>!row.displayPosition || row.displayPosition<=limit).slice(0,limit) : shownItems
        .filter((row) => !row.rank || row.rank <= limit)
        .slice(0, limit);
      if (observedBookstore(id))
        rows.sort((a,b)=>a.rank-b.rank);
      const total = scopedBoard(selected) ? 1 : Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
      page = Math.min(page, total);
      refresh.textContent = refreshBatch
        ? refreshBatch.cloudMode
          ? '云端实时抓取中…'
          : batchLabel(refreshBatch)
        : '全部刷新';
      refresh.disabled = loadingEntry || Boolean(refreshBatch) || !boards.some(canLoad);
      if (refreshCurrent) {
        const monthly = qidianBoard(selected);
        const waiting = refreshView?.phase === 'waiting';
        const checking = ((monthly || !isNovel) && waiting) || (progressiveBoard(selected) && state?.loading === true);
        refreshCurrent.disabled = !canLoad(board) || (progressiveBoard(selected) ? Boolean(state?.loading) : monthly ? waiting : loadingEntry || Boolean(refreshBatch) || Boolean(state?.loading));
        refreshCurrent.textContent = progressiveBoard(selected) && ['partial','failed'].includes(refreshView?.phase) ? '重试刷新' :
          checking ? '正在刷新…' :
          !isNovel && refreshView?.phase==='failed' ? '重试刷新' :
          monthly && (refreshView?.phase === 'failed' || state?.error || snapshot?.stale) ? '重试刷新' : '刷新当页';
        refreshCurrent.setAttribute('aria-busy', String(checking));
      }
      showOpeningProgress();
      platformButtons.forEach((control, i) => control.setAttribute('aria-pressed', String(i===selected)));
      assignmentStatus.textContent = state?.assignmentError || '';
      assignmentStatus.hidden = held || !assignmentStatus.textContent;
      if (held) {
        clearTimeout(revealTimer);
        visibleNovelList = null;
        refreshCurrent?.removeAttribute('title');
        refreshCurrent?.removeAttribute('aria-label');
        const pending = refreshView.phase === 'waiting';
        if(quietOfficial){
          if(!pending && refreshView.message){
            refreshNotice.textContent=refreshView.message;
            header.after(refreshNotice);
          }
        }else{
          stateLine.textContent = pending ? (isNovel ? '正在核对' : '正在刷新') + platform + '最新榜单…' : refreshView.message;
          stateLine.hidden = false;
        }
        results.setAttribute('aria-busy',String(pending));
        results.replaceChildren();
        if (!pending && state?.snapshot?.items?.length) {
          results.append(button('查看上次榜单', () => { refreshView.phase='history'; render(); }, 'subtle', true));
        }
        return;
      }
      if (state?.loading && !rows.length) results.setAttribute('aria-busy','true');
      else results.removeAttribute('aria-busy');
      const info = [];
      if(snapshot && observedBookstore(id) && snapshot.asOf){
        if (officialBookstore(id)) info.push(officialBoards[id].title);
        else if (shuqiSubscription(id)) info.push('订阅榜');
        if(snapshot.stale && !state?.error)info.push('上次榜单');
      }
      if (refreshView?.phase === 'history') info.push('正在查看上次榜单。');
      if (scopedBoard(selected) && state?.error) info.push(state.error);
      if (state?.loading)
        info.push(rows.length ? '正在刷新，暂显示上次读取的条目。' : '正在读取当前平台。');
      if (rows.length && (state?.error || (!isNovel && (snapshot?.stale || snapshot?.error)))) info.push('本次刷新暂未返回最新数据，当前显示历史快照。');
      else if ((snapshot?.indexedFanqie || snapshot?.boardKind==='daily-heat') && snapshot.stale && rows.length) info.push('正在查看上次榜单。');
      if (snapshot) {
        const status =
          sharedPlatform && snapshot.error?.message ? '' : FETCH_STATES[snapshot.status];
        if (status && rows.length && !isNovel) info.push(status);
      } else if (!state?.loading && !state?.error) {
        info.push(
          limitation ||
            (sharedPlatform
              ? owner
                ? refreshBatch
                  ? '等待读取当前平台。'
                  : '点击全部刷新获取当前平台热门条目。'
                : '登录 REIGNIX 后可读取共享榜单。'
              : isNovel
                ? loadingEntry || refreshBatch
                  ? '等待读取当前平台。'
                  : '可刷新本榜或全部刷新。'
                : '等待读取当前平台。')
        );
      }
      // Keep the ranked books directly under the tabs. The refresh control carries the check result.
      const quietList = qidianBoard(selected) && rows.length && refreshView?.phase !== 'history';
      if (quietList && refreshCurrent) {
        const checked = snapshot.check?.attemptedAt || snapshot.collectedAt;
        const outcome = state?.error || snapshot.check?.message;
        refreshCurrent.title = [outcome, checked && '上次核对 '+time(checked),
          snapshot.sourceUpdatedAt && '榜单观测 '+time(snapshot.sourceUpdatedAt)].filter(Boolean).join(' · ');
        refreshCurrent.setAttribute('aria-label',refreshCurrent.textContent+(refreshCurrent.title?'，'+refreshCurrent.title:''));
      } else if (refreshCurrent) {
        refreshCurrent.removeAttribute('title');
        refreshCurrent.removeAttribute('aria-label');
      }
      if(quietOfficial){
        results.setAttribute('aria-busy',String(Boolean(state?.loading)));
        if(showingRecorded){
          const captured=new Date(refreshView.previous.fetchedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
          refreshNotice.textContent=[state.error,'当前显示上次完整榜单，采集于 '+captured+'（北京时间）。'].filter(Boolean).join(' ');
        } else if(refreshView?.phase==='partial')refreshNotice.textContent=state.error;
        if(refreshView?.phase==='partial' && refreshView.previous){
          refreshNotice.append(button(showingRecorded?'查看本轮已核实条目':'查看上次完整榜单',()=>{
            refreshView.showHistory=!showingRecorded;
            refreshView.partialChosen=true;
            state.snapshot=refreshView.showHistory?refreshView.previous:refreshView.snapshot;
            render();
          },'subtle',true));
        }
        if(refreshNotice.textContent)header.after(refreshNotice);
      }else{
        stateLine.textContent = quietList ? '' : info.join(' ');
        stateLine.hidden = !stateLine.textContent.trim();
      }
      const scrollKey=JSON.stringify([id,scopedBoard(selected)?fqScope.query:'']);
      const scrollTop=isNovel && results.dataset.scrollKey===scrollKey ? results.scrollTop : 0;
      renderTable(rows, state, board, total);
      if(isNovel){results.dataset.scrollKey=scrollKey;results.scrollTop=scrollTop;}
      const youtubeBackup =
        searchPlatform === 'youtube' &&
        board.fallbackSourceId &&
        snapshot?.sourceId === board.fallbackSourceId &&
        rows.length;
      if (rows.length && !isNovel && !refreshBatch && (state?.error || snapshot?.error || youtubeBackup)) {
        results.append(
          button(
            youtubeBackup && !snapshot.error ? '刷新 YouTube 榜单' : '重试此平台',
            () => void manualRefresh(selected),
            'rank-retry',
            true
          )
        );
      }
      if (isNovel && !scopedBoard(selected) && !rows.length && !state?.loading && board.fallbackSourceId) {
        results.append(button('读取公开备用榜', () => void load(selected, true, true), '', true));
      }
      clearTimeout(translationTimer);
      const request = ++translationRequest;
      if (
        !isNovel &&
        snapshot?.id &&
        rows.length &&
        !state.loading &&
        !webSearch?.dialog.open
      ) {
        const visible = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        translatingSnapshot = snapshot.id;
        translationTimer = setTimeout(
          () =>
            void translateBoard(
              selected,
              state,
              snapshot,
              generation,
              owner,
              visible.map((row) => row.id),
              request
            ),
          250
        );
      }
    }

    async function openSource(args, inApp = true) {
      const token = generation,
        index = selected,
        request = ++sourceRequest;
      sourceStatus.hidden = false;
      sourceStatus.replaceChildren(element('span', '', '正在打开原站网页…'));
      try {
        await ctx.command('research.public.open', { ...args, inApp });
        if (own(token) && selected === index && request === sourceRequest)
          sourceStatus.replaceChildren(element('span', '', '已请求打开原站网页。'));
      } catch (error) {
        if (!own(token) || selected !== index || request !== sourceRequest) return;
        if (error.code === 'RESEARCH_BROWSER_REPLACED') return;
        sourceStatus.hidden = false;
        sourceStatus.replaceChildren(element('span', '', error.message || '来源网页未能打开。'));
        if (inApp)
          sourceStatus.append(
            button('在系统浏览器打开此来源 ↗', () => void openSource(args, false), '', true)
          );
      }
    }

    function renderTable(
      rows,
      state,
      { id, name: platform, url, sharedPlatform, sourceOnly, sourceId, limitation },
      total
    ) {
      if (isNovel && (rows.length ||
          (scopedBoard(selected) && (fqScope.query || fqScope.page>1)))) {
        renderNovelRows(rows,state);
        return;
      }
      clearTimeout(revealTimer);
      visibleNovelList = null;
      results.replaceChildren();
      if (!rows.length) {
        if (!state?.loading) {
          const empty = element('div', 'rank-empty-state');
          empty.append(
            element(
              'p',
              'rank-empty',
              state?.snapshot
                ? (officialZonghengEmpty(state.snapshot)?'纵横官方新书榜本次暂无上榜作品。':failureMessage(state.snapshot.error, state.snapshot.status)) ||
                    '来源本次没有返回可显示的条目。'
                : !sourceId
                  ? limitation || '此平台暂不提供榜单读取，请查看来源网页。'
                  : !owner && sharedPlatform
                    ? '登录 REIGNIX 后可读取此平台的公开榜单。'
                    : state?.error
                      ? state.error
                      : isNovel
                        ? loadingEntry || refreshBatch
                          ? '等待读取此平台榜单。'
                          : '尚未读取该平台榜单。'
                        : '等待读取。可用「全部刷新」更新所有平台。'
            )
          );
          const actions = element('div', 'rank-empty-actions');
          if (!owner && sharedPlatform && sourceId) {
            const login = button(
              '登录 / 查看账号',
              () => {
                document
                  .querySelector('#nav [data-route="membership"], [data-route="membership"]')
                  ?.click();
              },
              '',
              true
            );
            actions.append(login);
          }
          if (!loadingEntry && !refreshBatch && canLoad(boards[selected])) {
            actions.append(
              button(
                id === 'qimao-public' ? '本机读取七猫榜' : shuqiBoard(selected)?'重新读取本榜':'重试此平台',
                () => void (!isNovel ? manualRefresh(selected) : id==='qimao-public' || shuqiBoard(selected) ? load(selected, true) : loadAll(true, selected)),
                'rank-retry',
                true
              )
            );
          }
          if (id === 'zhihu-salt') {
            actions.append(
              button(
                '✦ 让阿探调研盐言短篇风向',
                () => {
                  const prompt =
                    '请阿探帮我调研当前知乎盐言风格的爆款短篇题材风向（结合网文情报站短篇在读榜与近期社会情绪梗），给我整理 3 个可直接切入的短篇爆款方向。';
                  if (global.SJWritingCraft?.sendToAssistant) {
                    global.SJWritingCraft.sendToAssistant(prompt, { member: 'research' });
                  } else {
                    const restore = document.getElementById('assistant-restore');
                    const rail = document.getElementById('assistant-rail');
                    if (rail && (rail.hidden || rail.classList.contains('folded'))) restore?.click?.();
                    const input = document.getElementById('assistant-input');
                    if (input) {
                      input.value = prompt;
                      input.dispatchEvent(new Event('input', { bubbles: true }));
                      input.focus();
                    }
                  }
                },
                'primary',
                true
              )
            );
          }
          if (url) actions.append(button('打开原站 ↗', () => void openSource({ rankingBoard: id }, false), '', true));
          empty.append(actions);
          results.append(empty);
        }
        return;
      }
      const sourceOrder = new Map(state.snapshot.items.map((row, index) => [row.id, index + 1]));
      const hasRanks = rows.some((row) => Number.isInteger(row.rank) && row.rank > 0);
      const hasMetrics = rows.some((row) => metricOf(row) !== '—');
      const table = element('table', 'rank-table');
      table.setAttribute('aria-label', `${cleanBoardLabel(platform, platform)}榜单`);
      const head = element('thead'),
        headings = element('tr');
      for (const label of [
        hasRanks ? '排名' : '序号',
        isNovel ? '书名 / 题材' : '热门话题',
        ...(hasMetrics ? ['指标'] : []),
        '操作'
      ]) {
        const cell = element('th', '', label);
        cell.scope = 'col';
        headings.append(cell);
      }
      head.append(headings);
      const body = element('tbody');
      const size = state.snapshot.scopedFanqie ? state.snapshot.pageSize : PAGE_SIZE;
      const first = (page - 1) * size;
      const pageRows = rows.slice(first, first + size);
      const view = refreshViews.get(selected);
      // Remember how many rows were actually shown. Assignment and translation replies
      // can re-render this page while the refreshed rows are still arriving.
      const reveal = !isNovel && view?.phase === 'ready' && view.snapshot?.id === state.snapshot.id ? view : null;
      function appendMediaRow(row, offset, arriving) {
        const entry = element('tr', arriving ? 'rank-row-enter' : '');
        entry.dataset.rankId = row.id;
        const itemCell = element('td', 'rank-title-cell');
        const assignment = state.assignments?.get(row.id);
        const details = [
          row.author,
          categoryOf(row),
          ...(isNovel ? [row.creationStatus || row.metrics?.状态, row.boardTag || row.metrics?.榜种] : [])
        ].filter(Boolean);
        const rowUrl = external(row.url);
        const boardPlatform =
          state.snapshot?.platform ||
          NOVEL_BOARD_PLATFORM[id] ||
          boards[selected].searchPlatform ||
          '';
        const openRow = () => {
          if (isNovel) {
            void openBookDetail(state, row, boardPlatform, platform);
            return;
          }
          if (webSearch && rowUrl) {
            stopTranslation();
            if (sharedPlatform === 'x')
              webSearch.open('x', platform, { keyword: row.title, autoSearch: true });
            else
              webSearch.previewItem(state.snapshot, row, boards[selected].searchPlatform, platform);
          } else if (rowUrl)
            void openSource({ snapshotId: state.snapshot.id, itemId: row.id }, false);
        };
        const translatedTitle = isNovel ? '' : translatedTitleOf(row);
        const displayTitle = translatedTitle || row.title;
        const entryTitle = link(displayTitle, rowUrl || '', openRow, 'rank-entry-title');
        entryTitle.dir = 'auto';
        itemCell.append(entryTitle);
        if (translatedTitle) {
          const original = element('small', 'rank-original-title');
          original.append('原文：', element('bdi', '', row.title));
          itemCell.append(original);
        }
        if (details.length) {
          const detailLine = element('small', 'rank-row-detail');
          details.forEach((detail, index) => {
            if (index) detailLine.append(' · ');
            detailLine.append(element('bdi', '', detail));
          });
          itemCell.append(detailLine);
        }
        if (isNovel && Array.isArray(row.topics) && row.topics.length) {
          const tagsWrap = element('div', 'rank-row-tags');
          for (const tag of row.topics.slice(0, 4)) {
            tagsWrap.append(element('span', 'rank-tag-pill', tag));
          }
          itemCell.append(tagsWrap);
        }
        const pitch = isNovel ? String(row.logline || row.excerpt || '').trim() : '';
        if (pitch) {
          itemCell.append(element('small', 'rank-row-pitch', pitch.slice(0, 92) + (pitch.length > 92 ? '…' : '')));
        }
        if (row.encodingWarning)
          itemCell.append(element('small', 'rank-row-detail', '原站标题有编码异常'));
        if (assignment)
          itemCell.append(element('small', 'rank-assignment', targetLabel(assignment.target)));
        const actionCell = element('td', 'rank-actions-cell');
        const label = sourceOnly
          ? sharedPlatform === 'youtube'
            ? '查看视频'
            : '查看相关帖子'
          : assignment
            ? '已选入'
            : actionName;
        const action = button(
          label,
          sourceOnly ? openRow : () => void choose(state, row),
          'rank-convert',
          Boolean(sourceOnly)
        );
        action.disabled = Boolean(state.loading);
        if (!sourceOnly) action.setAttribute('aria-haspopup', 'dialog');
        action.setAttribute('aria-label', `${label}：${displayTitle}`);
        if (isNovel) {
          const detailBtn = button('详情分析', openRow, 'subtle rank-convert rank-related-posts', true);
          detailBtn.setAttribute('aria-haspopup', 'dialog');
          detailBtn.setAttribute('aria-label', `详情分析：${displayTitle}`);
          actionCell.append(detailBtn);
        } else if (!sourceOnly) {
          const related = button('预览', openRow, 'subtle rank-convert rank-related-posts', true);
          related.setAttribute('aria-label', `预览：${displayTitle}`);
          actionCell.append(related);
        }
        actionCell.append(action);
        const rankNum =
          state.snapshot.scopedFanqie ? (row.rank ?? row.displayPosition ?? null)
            : row.rank || (hasRanks ? null : (sourceOrder.get(row.id) ?? first + offset + 1));
        const rankCell = element(
          'td',
          'rank-number' + (Number.isInteger(rankNum) && rankNum <= 3 ? ' is-top' : ''),
          Number.isInteger(rankNum) ? String(rankNum).padStart(2, '0') : '—'
        );
        if (state.snapshot.scopedFanqie && row.rank == null && row.displayPosition)
          rankCell.textContent = '序 ' + row.displayPosition;
        let metricCell = null;
        if (hasMetrics) {
          metricCell = element('td', 'rank-metric');
          const primaryMetric = metricOf(row);
          metricCell.append(element('span', 'rank-metric-main', primaryMetric));
          if (isNovel) {
            const subBits = [];
            const d7 = row.metrics?.['7日增量'];
            const words = row.metrics?.字数;
            if (d7 && primaryMetric !== d7) {
              const deltaNode = element(
                'span',
                'rank-metric-delta ' + (String(d7).startsWith('+') ? 'is-up' : String(d7).startsWith('-') ? 'is-down' : ''),
                `7日 ${d7}`
              );
              subBits.push(deltaNode);
            }
            if (words && !primaryMetric.includes(words)) {
              subBits.push(element('span', '', words));
            }
            if (subBits.length) {
              const subLine = element('small', 'rank-metric-sub');
              subBits.forEach((node, idx) => {
                if (idx) subLine.append(' · ');
                subLine.append(node);
              });
              metricCell.append(subLine);
            }
          }
        }
        entry.append(
          rankCell,
          itemCell,
          ...(metricCell ? [metricCell] : []),
          actionCell
        );
        body.append(entry);
      }
      table.append(head, body);
      results.append(table);
      if (reveal && reveal.page === undefined) reveal.page = page;
      const opening = reveal?.page === page;
      let count = opening ? Math.min(reveal.shown, pageRows.length) : pageRows.length;
      for (let i = 0; i < count; i++) appendMediaRow(pageRows[i], i, false);
      if (reveal && !opening) reveal.page = null;
      if (count < pageRows.length) {
        const index = selected, token = generation;
        const appendNext = () => {
          if (!own(token) || selected !== index || states.get(index) !== state ||
              refreshViews.get(index) !== reveal || !results.contains(table)) return;
          appendMediaRow(pageRows[count], count, true);
          reveal.shown = ++count;
          if (count < pageRows.length) revealTimer = setTimeout(appendNext, 45);
          else results.removeAttribute('aria-busy');
        };
        results.setAttribute('aria-busy', 'true');
        if (!count) appendNext();
        else revealTimer = setTimeout(appendNext, 45);
      }
      if (total > 1) {
        const footer = element('nav', 'rank-pages');
        footer.setAttribute('aria-label', '榜单分页');
        const previous = button(
          '上一页',
          () => {
            stopTranslation();
            page--;
            render();
          },
          '',
          true
        );
        const next = button(
          '下一页',
          () => {
            stopTranslation();
            page++;
            render();
          },
          '',
          true
        );
        previous.disabled = page === 1;
        next.disabled = page === total;
        footer.append(
          element(
            'span',
            '',
            `第 ${first + 1}–${Math.min(first + PAGE_SIZE, rows.length)} 条，共 ${rows.length} 条`
          ),
          previous,
          element('span', '', `${page} / ${total}`),
          next
        );
        results.append(footer);
      }
    }

    function paintReaderMetric(el, row, asOf) {
      const isCurrent = hasCurrentReaders(row.readership);
      const value = row.readership && !isCurrent ? {...row.readership, stale:true} : row.readership;
      const signal = !isCurrent && marketSignalFor(row, asOf);
      if (signal) {
        const source = link(signal.text, signal.sourceUrl, () => openExternalBookUrl(signal.sourceUrl), 'rank-reader-source');
        source.setAttribute('aria-label', [row.title, signal.text, signal.provider, '查看指标来源'].join('，'));
        el.replaceChildren(source);
        el.title = [row.title + ' · ' + row.author, signal.provider + ' · ' + signal.period, signal.timing,
          row.readershipState === 'pending' ? '正在核对读者人数' : '暂无当期已核实的读者人数'].join('\n');
        return;
      }
      if (value && external(value.sourceUrl)) {
        const source = link(readerLabel(value), value.sourceUrl, () => openExternalBookUrl(value.sourceUrl), 'rank-reader-source');
        source.setAttribute('aria-label', row.title + '，' + source.textContent + '，查看来源');
        el.replaceChildren(source);
      } else {
        el.textContent=value ? readerLabel(value) : row.readershipState==='missing' ? '人数待补'
          : row.readershipState==='unavailable' ? '读数暂不可用' : '正在核对人数…';
      }
      el.title=value ? [value.provider+' · '+value.label,value.statisticWindow,'核对时间 '+time(value.observedAt),value.sourceUrl].filter(Boolean).join('\n') :
        row.readershipState==='missing' ? '这本起点作品暂缺可核对的读者人数。' : el.textContent;
    }

    function loadReaders(snap, force, index) {
      if(['daily-month-votes','monthly-votes','weekly-recom'].includes(snap?.boardKind)) return;
      if(readerJobs.has(snap)) return readerJobs.get(snap);
      if(!snap?.indexedQidian || !/^\d{4}-\d{2}-\d{2}$/.test(snap.asOf || '')) return;
      const rows=snap.items.filter(row=>/^[1-9]\d{4,14}$/.test(row.id));
      if(!rows.length) return;
      const token=generation, identity=owner;
      const current=()=>own(token,identity) && states.get(index)?.snapshot===snap;
      let next = 0;
      async function readBatches() {
        while (next < rows.length && current()) {
          const batch = rows.slice(next, next + 3);
          next += batch.length;
          let found;
          try {
            const result=await ctx.command('research.qidian.rank',{view:'readership',asOf:snap.asOf,bookIds:batch.map(row=>row.id),force});
            if(result?.schema==='reignix.qidian.readership.v1' && result.asOf===snap.asOf)
              found=new Map(result.items.map(row=>[row.id,row]));
          } catch {}
          if(!current())return;
          for(const row of batch) {
            const result=found?.get(row.id);
            row.readershipState=result?.state || 'unavailable';
            if(result?.readership)row.readership=result.readership;
            else if(row.readership)row.readership={...row.readership,stale:true};
            if(result && Object.hasOwn(result, 'marketSignal')) row.marketSignal=result.marketSignal;
          }
          if (visibleNovelList?.state?.snapshot===snap) {
            for(const line of visibleNovelList.list.children) {
              const row=batch.find(r=>r.id===line.dataset.rankId);
              if(row)paintReaderMetric(line.querySelector('.rank-index-metric'),row,snap.asOf);
            }
          }
        }
      }
      const job = Promise.all([readBatches(), readBatches()]);
      readerJobs.set(snap,job);
      return job;
    }

    function renderNovelRows(rows,state) {
      const snap=state?.snapshot, indexed=Boolean(snap?.indexedFanqie), scanning=scopedBoard(selected);
      const view=refreshViews.get(selected);
      const immediate=snap?.boardKind==='subscribe' || officialBookstore(snap?.sourceId);
      const reveal=!immediate && view?.phase==='ready' && view.snapshot===snap ? view : null;
      const scanningPositions=progressiveBoard(selected) && view?.snapshot===snap && ['checking','ready','partial'].includes(view.phase);
      const key=JSON.stringify([selected, fqScope.query, scanningPositions ? snap.id : rows.map(row=>row.id)]);
      if(visibleNovelList && visibleNovelList.key===key && visibleNovelList.state===state &&
          visibleNovelList.snapshot===snap && visibleNovelList.reveal===reveal) {
        if(scanningPositions){
          const first=visibleNovelList.list.childElementCount;
          for(let i=first;i<rows.length;i++) {
            visibleNovelList.rows.set(String(rows[i].id),rows[i]);
            visibleNovelList.appendRow(rows[i],i,true);
          }
        }
        if(visibleNovelList.assignments!==state.assignments || visibleNovelList.loading!==state.loading) {
          for(const line of visibleNovelList.list.children) {
            const control=line.querySelector('.rank-convert');
            const row=visibleNovelList.rows.get(line.dataset.rankId);
            if(!control || !row) continue;
            control.textContent=state.assignments?.has(row.id)?'已选入':'选入参考';
            control.setAttribute('aria-label',control.textContent+'：'+row.title);
            control.disabled=Boolean(state.loading || row.titleMissing);
          }
          visibleNovelList.assignments=state.assignments;
          visibleNovelList.loading=state.loading;
        }
        return;
      }
      clearTimeout(revealTimer);
      results.replaceChildren();
      const list=element('ol','rank-index-list');
      const shuqi=snap?.schema==='reignix.shuqi.click.v1';
      const subscription=snap?.schema==='reignix.shuqi.subscribe.v1';
      const board = boards[selected], official = officialBookstore(snap?.sourceId) ? officialBoards[snap.sourceId] : null;
      const platformLabel = bookstoreLabel[NOVEL_BOARD_PLATFORM[board.id]] || board.name;
      list.setAttribute('aria-label',subscription?'书旗订阅榜':shuqi?'书旗官方点击榜':platformLabel+(official?.title || '榜单'));
      function appendRow(row, offset, entering) {
        const line=element('li',entering?'rank-index-row rank-row-enter':'rank-index-row');
        line.dataset.rankId=row.id;
        const ordinal=(shuqi || subscription || official)?row.rank:row.displayPosition??row.rank??(offset+1);
        const num=element('span','rank-number'+(ordinal!=null && ordinal<=3?' is-top':''),String(ordinal ?? '—'));
        num.title=indexed?'跨分类在读索引序号':'榜单位置';
        const open=()=>void openBookDetail(state,row,snap.platform||NOVEL_BOARD_PLATFORM[boards[selected].id]||boards[selected].searchPlatform,boards[selected].name);
        const book=external(row.url)?link(row.title,row.url,open,'rank-entry-title'):button(row.title,open,'rank-entry-title',true);
        book.title=[row.title,row.author,categoryOf(row)].filter(Boolean).join(' · ');
        const officialValue = official && Number.isSafeInteger(row[official.field])
          ? number.format(row[official.field]) + (official.unit || '') + ' ' + official.metric : null;
        const metric=element('span','rank-index-metric',subscription
          ? row.popularity==null?(row.trendMetric==='rank'?'订阅榜名次':row.metricState==='delisted'?'作品已下架':'人气待核'):number.format(row.popularity)+' 人气值'
          : shuqi?'官方点击榜':officialValue || metricOf(row));
        if(subscription){
          num.title=boards[selected].name+'第 '+row.rank+' 名';
          if(row.popularity!=null && row.popularitySourceUrl){
            const source=row.popularitySourceUrl;
            metric.replaceChildren(link(metric.textContent,source,()=>openExternalBookUrl(source),'rank-reader-source'));
            metric.title='书旗作品页 · 人气值 · '+time(row.popularityObservedAt);
          } else if(row.trendMetric==='rank' && row.sourceUrl) {
            const source=row.sourceUrl;
            metric.replaceChildren(link('订阅榜第 '+row.rank+' 名',source,()=>openExternalBookUrl(source),'rank-reader-source'));
            metric.title=(row.metricState==='delisted'?'作品页已下架 · ':'')+'全站订阅榜第 '+row.rank+' 名';
          } else if(row.metricState==='delisted' && row.metricSourceUrl) {
            const source=row.metricSourceUrl;
            metric.replaceChildren(link(metric.textContent,source,()=>openExternalBookUrl(source),'rank-reader-source'));
            metric.title='书旗作品页 · '+time(row.metricObservedAt);
          }
        } else if(shuqi){
          num.title='书旗官方点击榜第 '+row.rank+' 名';
          const source=row.sourceUrl || snap.sourceUrl;
          metric.replaceChildren(link('官方点击榜',source,()=>openExternalBookUrl(source),'rank-reader-source'));
          metric.title='榜单观测 · '+time(snap.fetchedAt);
        } else if(official){
          num.title=platformLabel+official.title+'第 '+row.rank+' 名';
          const source=row[official.source] || snap.sourceUrl;
          metric.replaceChildren(link(metric.textContent,source,()=>openExternalBookUrl(source),'rank-reader-source'));
          metric.title=official.metric+' · '+time(row[official.at] || snap.fetchedAt);
        } else if(row.boardKind==='daily-heat'){
          num.title=(row.tied?'并列':'')+'合排名次 · '+row.boardTag;
          metric.replaceChildren(link(metricOf(row),row.sourceUrl,()=>openExternalBookUrl(row.sourceUrl),'rank-reader-source'));
        } else if(['daily-month-votes','monthly-votes'].includes(row.boardKind)){
          const daily=row.boardKind==='daily-month-votes';
          num.title=daily?'已核作品内排序':row.publishedRank && row.publishedRank!==row.rank
            ? '按本月月票排序 · 来源原榜第 '+row.publishedRank+' 名' : '本月月票排名';
          metric.replaceChildren(link(metricOf(row),row.voteSourceUrl,()=>openExternalBookUrl(row.voteSourceUrl),'rank-reader-source'));
          const method=row.method==='same-day-difference'?'以同日基准核算':row.method==='mobile-screenshot'?'起点手机截图':
            daily || row.voteMethod==='mobile-card'?'起点读书月票页':row.voteMethod==='mobile-detail'?'起点读书作品页':row.voteMethod==='official-book'?'起点中文网作品页':
            row.voteSourceUrl?.startsWith('https://www.qidiantu.com/')?'起点图月票曲线':'月榜收录';
          metric.title=method+' '+time(row.voteObservedAt)+(daily?' · 本月 '+(row.monthDisplay || (row.monthlyVotes ?? '—').toLocaleString('zh-CN'))+' 票':'');
        } else if(snap.boardKind==='weekly-recom'){
          const past=row.weeklyVotes!=null && row.voteObservedAt!==row.rankObservedAt;
          const label=metricOf(row)+(past?'（上次核对）':'');
          const url=row.voteSourceUrl || row.rankUrl || snap.sourceUrl;
          metric.replaceChildren(link(label,url,()=>openExternalBookUrl(url),'rank-reader-source'));
          metric.title='周推荐榜第 '+row.rank+' 名 · '+time(row.rankObservedAt || snap.fetchedAt)+(row.weeklyVotes==null?' · 本期票数待核':' · 票数核对于 '+time(row.voteObservedAt));
        } else if(snap.indexedQidian) paintReaderMetric(metric,ctx.useCollectedOnly&&!row.readership ? {...row,readershipState:'missing'} : row,snap.asOf);
        else if(row.readers!=null) metric.title=row.readers.toLocaleString('zh-CN')+' 人在读';
        const chooseButton=button(state.assignments?.get(row.id)?'已选入':'选入参考',()=>void choose(state,row),'rank-convert');
        chooseButton.setAttribute('aria-label',chooseButton.textContent+'：'+row.title);
        chooseButton.disabled=Boolean(state.loading)||Boolean(row.titleMissing);
        line.append(num,book,metric,chooseButton);list.append(line);
      }
      visibleNovelList={key,state,snapshot:snap,reveal,list,appendRow,assignments:state?.assignments,loading:state?.loading,rows:new Map(rows.map(row=>[String(row.id),row]))};
      if(rows.length) {
        results.append(list);
        let count=reveal ? Math.min(reveal.shown,rows.length) : rows.length;
        for(let i=0;i<count;i++) appendRow(rows[i],i,false);
        function appendNext() {
          if(disposed || visibleNovelList?.list!==list || count>=rows.length) return;
          appendRow(rows[count],count,true);
          reveal.shown=++count;
          if(count<rows.length) revealTimer=setTimeout(appendNext,45);
        }
        if(count<rows.length) appendNext();
      }
      if(!rows.length&&!state?.loading) results.append(element('p','rank-empty',state?.error ||
        (snap?.coverage?.namedMissing?'已核实的书目中暂时没有匹配。':'索引中没有匹配的作品。')));
      if(snap?.indexedQidian && !state.loading && !ctx.useCollectedOnly) void loadReaders(snap,Boolean(state.readerForce),selected);
      if(scanning && fqScope.query) {
        const nav=element('div','rank-pages rank-index-pages');
        nav.append(button('清除搜索',()=>void fetchFanqie({action:'view',page:1,query:''}),'subtle',true));
        results.append(nav);
      }
    }

    function footer(...controls) {
      const actions = element('div', 'rank-dialog-actions');
      actions.append(...controls);
      return actions;
    }

    function sendBookToAtan(detail, fallbackRow, platform) {
      const title = detail?.title || fallbackRow?.title || '';
      const author = detail?.author || fallbackRow?.author || '';
      const platformName = detail?.platformName || PLATFORM_NAMES[platform] || '小说书城';
      const bookId = detail?.bookId || fallbackRow?.bookId || fallbackRow?.id || '';
      const ssr = detail?.stats?.currentSsrLabel || fallbackRow?.metrics?.在读 || '';
      const d7 = detail?.stats?.delta7Label || fallbackRow?.metrics?.['7日增量'] || '';
      const words = detail?.stats?.wordCountLabel || fallbackRow?.metrics?.字数 || '';
      const topics = (detail?.topics || fallbackRow?.topics || []).slice(0, 6).join('、');
      const logline = detail?.logline || fallbackRow?.logline || '';
      const summaryLine = [
        author && `作者：${author}`,
        ssr && `在读：${ssr}`,
        d7 && `7日增量：${d7}`,
        words && `字数：${words}`,
        topics && `标签：${topics}`
      ]
        .filter(Boolean)
        .join('；');
      const lookup={platform,bookId,...(platform==='jinjiang' && detail?.schema!=='reignix.jinjiang.dossier.v1'?{}:{view:'dossier'}),
        ...(platform==='qidian' && {board:detail?.boardKind==='daily-month-votes'?'daily':'monthly'}),
        ...(detail?.snapshotId && ['fanqie','shuqi','zongheng','faloo','qimao'].includes(platform)?{snapshotId:detail.snapshotId}:{})};
      const prompt = [
        '请阿探深度拆解'+platformName+'作品，书号 '+bookId+'。',
        '作品《'+title+'》。',
        summaryLine ? `当前核心数据：${summaryLine}。` : '',
        logline ? `一句话看点：${logline}` : '',
        '请用 research.cloud.bookDetail '+JSON.stringify(lookup) +
          ' 核实同书编号、作者、章名和材料覆盖。定位前500字的入场行动、规则如何讲明白、读者与人物的信息差、能力或现实底牌首次出现及第一次实际生效。逐章写行动、对方反应、局势改变、爽虐或释放及章末未解的具体问题。用真实短引和段落或画面位置核对人物目标、关系和可迁移写法。只有简介、目录或章首时分别标明可判断的范围。最后结合本书提出一个差异化选题。'
      ]
        .filter(Boolean)
        .join('\n');
      if (bookDialog.open) bookDialog.close();
      if (global.SJTeam?.sendResearch) {
        const ticket = fqTicket, token = generation, identity = owner;
        const snap = platform==='fanqie'?states.get(fanqieIndex)?.snapshot:null;
        const evidence=snap?[snap.sourceName,'统计日 '+(snap.asOf || '未知'),'快照 '+snap.id,snap.sourceUrl]:
          [detail?.asOf && '观测日 '+detail.asOf,detail?.sourceUrl || detail?.bookstoreUrl];
        void global.SJTeam.sendResearch([prompt,...evidence.filter(Boolean)].join('\n'), () => own(token,identity) && (platform!=='fanqie' || ticket===fqTicket))
          .then((ok) => { if (own(token,identity)) { sourceStatus.hidden=false; sourceStatus.textContent=ok ? '已提交阿探会话。' : '尚未提交，请重试。'; } })
          .catch((e) => { if (own(token,identity)) { sourceStatus.hidden=false; sourceStatus.textContent=e.message; } });
        return;
      }
      if (global.SJWritingCraft?.sendToAssistant) {
        global.SJWritingCraft.sendToAssistant(prompt, { member: 'research' });
      } else {
        const restore = document.getElementById('assistant-restore');
        const rail = document.getElementById('assistant-rail');
        if (rail && (rail.hidden || rail.classList.contains('folded'))) restore?.click?.();
        const input = document.getElementById('assistant-input');
        if (input) {
          input.value = prompt;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        }
      }
    }

    function openExternalBookUrl(url, fallbackArgs) {
      const safe = external(url);
      if (safe) {
        void ctx.command('research.public.open', { bookUrl: safe, inApp: false }).catch(() => {
          if (fallbackArgs) void openSource(fallbackArgs, false);
        });
      } else if (fallbackArgs) {
        void openSource(fallbackArgs, false);
      }
    }

    function renderBookSection(titleText, ...children) {
      const sec = element('section', 'rank-book-section');
      sec.append(element('h4', 'rank-book-section-title', titleText), ...children);
      return sec;
    }

    function renderBookModalContent(state, row, basePlatform, platformLabel, detail, loadingDetail, detailError) {
      const platform = detail?.platform || basePlatform || '';
      const pName = detail?.platformName || PLATFORM_NAMES[platform] || platformLabel || '小说书城';
      const titleText = detail?.title || row?.title || '未命名作品';
      const authorText = detail?.author || row?.author || '';
      const categoryText = detail?.category || categoryOf(row || {}) || '';
      const statusText = detail?.creationStatus || row?.creationStatus || row?.metrics?.状态 || '';
      const genderText = detail?.gender || '';
      const wordsText = detail?.stats?.wordCountLabel || row?.metrics?.字数 || '';
      const ssrText = detail?.stats?.currentSsrLabel || row?.metrics?.在读 || '';
      const d7Text = detail?.stats?.delta7Label || row?.metrics?.['7日增量'] || '';
      const d30Text = detail?.stats?.delta30Label || '';
      const d30Pct = detail?.stats?.delta30Pct || '';
      const peakText = detail?.stats?.peakSsrLabel || '';
      const dailyWords = detail?.stats?.dailyWords || null;
      const score = detail?.stats?.score || null;
      const commentText = detail?.stats?.commentCountLabel || '';
      const bookstoreUrl = external(detail?.bookstoreUrl || row?.url || '');
      const analysisUrl = external(detail?.analysisUrl || row?.analysisUrl || '');
      const topics = detail?.topics?.length ? detail.topics : row?.topics || [];
      const logline = detail?.logline || row?.logline || '';
      const abstractText = detail?.abstract || row?.excerpt || '';
      const fallbackOpenArgs = state?.snapshot?.id && row?.id ? { snapshotId: state.snapshot.id, itemId: row.id } : null;

      const topBar = element('div', 'rank-book-topbar');
      const navGroup = element('div', 'rank-book-nav');
      if (bookHistory.length > 0) {
        navGroup.append(
          button(
            '← 返回上一本',
            () => {
              const prev = bookHistory.pop();
              if (prev) void openBookDetail(prev.state, prev.row, prev.platform, prev.platformLabel, true);
            },
            'subtle',
            true
          )
        );
      }
      navGroup.append(element('span', 'rank-book-platform-badge', pName));
      if (detail?.asOf) navGroup.append(element('small', 'muted', `数据日 ${detail.asOf}`));
      const closeTop = button('✕ 关闭', () => bookDialog.close(), 'subtle', true);
      topBar.append(navGroup, closeTop);

      // Hero header
      const hero = element('div', 'rank-book-hero');
      const heroMain = element('div', 'rank-book-hero-main');
      heroMain.append(element('h3', 'rank-book-title', titleText));
      const metaParts = [authorText, genderText, categoryText, statusText, wordsText].filter(Boolean);
      if (metaParts.length) heroMain.append(element('p', 'rank-book-meta', metaParts.join(' · ')));
      if (row?.memberships?.length) {
        for(const m of row.memberships) heroMain.append(element('p','rank-book-meta',
          (m.gender==='m'?'男频':'女频')+' · '+m.category+(m.list==='read'?'阅读榜':'新书榜')+' · '+(m.rank==null?'名次未提供':'官网第 '+m.rank+' 名')+' · 统计日 '+state.snapshot.asOf));
      }

      const badges = element('div', 'rank-book-badges');
      if (detail?.stats?.rankLabel && detail?.stats?.officialRank) {
        badges.append(
          element('span', 'rank-book-rank-badge', `${detail.stats.rankLabel} 第 ${detail.stats.officialRank} 名`)
        );
      } else if (row?.metrics?.榜种 || row?.metrics?.分榜) {
        badges.append(element('span', 'rank-book-rank-badge', row.metrics.榜种 || row.metrics.分榜));
      }
      if (detail?.stats?.regime) badges.append(element('span', 'rank-tag-pill', detail.stats.regime));
      if (detail?.stats?.trend && detail.stats.trend !== detail.stats.regime)
        badges.append(element('span', 'rank-tag-pill', detail.stats.trend));
      if (detail?.stats?.accelerating) badges.append(element('span', 'rank-book-hot-badge', '本周提速'));
      if (score) {
        badges.append(
          element('span', 'rank-book-score-badge', `★ ${score}${commentText ? ` · ${commentText}条评论` : ''}`)
        );
      }
      if (badges.childElementCount) heroMain.append(badges);

      if (topics.length) {
        const tagRow = element('div', 'rank-book-tags');
        for (const tag of topics) tagRow.append(element('span', 'rank-tag-pill', tag));
        for (const claim of detail?.authorClaims || [])
          tagRow.append(element('span', 'rank-tag-pill is-claim', `作者声明：${claim}`));
        for (const pub of detail?.publishClaims || [])
          tagRow.append(element('span', 'rank-tag-pill is-claim', pub));
        heroMain.append(tagRow);
      }
      if (logline) heroMain.append(element('blockquote', 'rank-book-logline', `「${logline}」`));

      // Right KPI card
      const heroKpi = element('div', 'rank-book-kpi');
      if (ssrText) {
        const kpiVal = element('div', 'rank-book-kpi-main');
        kpiVal.append(element('span', 'rank-book-kpi-label', '在读'), element('strong', '', ssrText));
        heroKpi.append(kpiVal);
        if (d7Text) {
          heroKpi.append(
            element(
              'div',
              'rank-book-kpi-chip ' + (d7Text.startsWith('+') ? 'is-up' : d7Text.startsWith('-') ? 'is-down' : ''),
              `7天 ${d7Text}`
            )
          );
        }
        if (d30Text) {
          heroKpi.append(
            element(
              'div',
              'rank-book-kpi-chip ' + (d30Text.startsWith('+') ? 'is-up' : d30Text.startsWith('-') ? 'is-down' : ''),
              `30天 ${d30Text}${d30Pct ? ` (${d30Pct})` : ''}`
            )
          );
        }
        if (peakText) heroKpi.append(element('small', 'muted', `峰值在读 ${peakText}`));
        if (dailyWords) heroKpi.append(element('small', 'muted', `日均更新 ${dailyWords.toLocaleString('zh-CN')} 字`));
      } else {
        const altMetrics = [
          row?.metrics?.月票 && ['月票', row.metrics.月票],
          row?.metrics?.热度 && ['热度', row.metrics.热度],
          detail?.stats?.collectLabel && ['收藏', detail.stats.collectLabel.replace(/收藏$/, '')],
          detail?.stats?.recommendLabel && ['推荐', detail.stats.recommendLabel.replace(/推荐$/, '')],
          detail?.stats?.pointsLabel && ['积分', detail.stats.pointsLabel.replace(/积分$/, '')],
          wordsText && ['字数', wordsText]
        ].filter(Boolean);
        for (const [k, v] of altMetrics.slice(0, 4)) {
          const line = element('div', 'rank-book-kpi-row');
          line.append(element('span', 'muted', k), element('strong', '', String(v)));
          heroKpi.append(line);
        }
        if (detail?.stats?.updatedAt) heroKpi.append(element('small', 'muted', `更新 ${detail.stats.updatedAt}`));
        if (detail?.stats?.latestChapter)
          heroKpi.append(element('small', 'muted', `最新：${detail.stats.latestChapter}`));
      }
      hero.append(heroMain);
      if (heroKpi.childElementCount) hero.append(heroKpi);

      // Action strip
      const actionBar = element('div', 'rank-book-actions');
      if (bookstoreUrl) {
        actionBar.append(
          button(`前往${pName}作品页 ↗`, () => openExternalBookUrl(bookstoreUrl, fallbackOpenArgs), 'primary', true)
        );
      }
      if (platform === 'jinjiang' && detail?.schema === 'reignix.jinjiang.book.v1' &&
          detail.sourceUrl === 'https://wap.jjwxc.net/book2/' + detail.bookId &&
          Number.isFinite(Date.parse(detail.fetchedAt))) {
        const checked = element('time', '', '详情核对于 ' + time(detail.fetchedAt));
        checked.dateTime = detail.fetchedAt;
        const source = link('', detail.sourceUrl, () => openExternalBookUrl(detail.sourceUrl), 'rank-book-meta');
        source.append(checked);
        actionBar.append(source);
      }
      if (analysisUrl) {
        actionBar.append(
          button('前往网文情报站原页 ↗', () => openExternalBookUrl(analysisUrl, null), '', true)
        );
      }
      if (state?.snapshot && row?.id && state.snapshot.items?.some((x) => x.id === row.id)) {
        const adopted = state.assignments?.get(row.id);
        actionBar.append(
          button(
            adopted ? '已选入参考' : '选入参考',
            () => {
              bookDialog.close();
              void choose(state, row);
            },
            '',
            false
          )
        );
      }
      actionBar.append(
        button('✦ 让阿探深度拆解本书', () => sendBookToAtan(detail, row, platform), 'subtle', true)
      );

      const body = element('div', 'rank-book-body');
      if (loadingDetail) {
        const loadingNote = element(
          'p',
          'rank-book-loading',
          platform === 'fanqie'
            ? '正在核对番茄官网作品页的书名、作者和简介…'
            : `正在通过服务器读取${pName}官方作品页完整档案…`
        );
        loadingNote.setAttribute('role', 'status');
        body.append(loadingNote);
      }
      if (detailError) {
        body.append(element('p', 'rank-book-notice', detailError));
      }

      // Section: 开篇速览 & 作品简介
      if (detail?.opening?.premise || abstractText) {
        const introWrap = element('div', 'rank-book-intro-wrap');
        if (detail?.opening?.premise) {
          const opCard = element('div', 'rank-book-card');
          opCard.append(
            element('strong', 'rank-book-subhead', '开篇速览'),
            element('p', 'rank-book-prose', detail.opening.premise)
          );
          if (detail.opening.sellingWarning) {
            opCard.append(element('small', 'rank-book-sell-hint', `卖点提示：${detail.opening.sellingWarning}`));
          }
          introWrap.append(opCard);
        }
        if (abstractText) {
          const absCard = element('div', 'rank-book-card');
          absCard.append(
            element('strong', 'rank-book-subhead', '作品简介'),
            element('p', 'rank-book-prose', abstractText)
          );
          introWrap.append(absCard);
        }
        body.append(renderBookSection('开篇速览与简介', introWrap));
      }

      // Section: 作品设定
      if (detail?.settings?.length) {
        const list = element('div', 'rank-book-settings');
        for (const item of detail.settings) {
          const rowEl = element('div', 'rank-book-setting-row');
          rowEl.append(element('span', 'rank-book-setting-label', item.label));
          const val = element('div', 'rank-book-setting-val');
          if (item.tags?.length) {
            for (const t of item.tags) val.append(element('span', 'rank-tag-pill is-setting', t));
          }
          if (item.phrases?.length) {
            val.append(element('span', 'rank-book-setting-text', item.phrases.join(' / ')));
          }
          rowEl.append(val);
          list.append(rowEl);
        }
        body.append(renderBookSection('作品设定', list));
      }

      // Section: 爆火脑洞
      if (detail?.hitHooks) {
        const hh = detail.hitHooks;
        const hhBox = element('div', 'rank-book-card rank-book-grid-kv');
        const addKv = (k, v) => {
          if (!v) return;
          const line = element('div', 'rank-book-kv');
          line.append(element('span', 'rank-book-kv-k', k), element('div', 'rank-book-kv-v', v));
          hhBox.append(line);
        };
        addKv('核心设定', [hh.coreSetting, hh.role].filter(Boolean).join(' · '));
        addKv('脑洞规则', hh.rules);
        if (hh.mechanics?.length) addKv('书里怎么运转', hh.mechanics.join('\n'));
        addKv('读者为什么买账', hh.whyReadersBuy);
        if (hh.whyItHolds?.length) addKv('为什么立得住', hh.whyItHolds.join('\n'));
        if (hhBox.childElementCount) body.append(renderBookSection('爆火脑洞拆解', hhBox));
      }

      // Section: 黄金三章分析
      const g3 = detail?.goldenThree;
      if (g3) {
        const g3Wrap = element('div', 'rank-book-g3');
        if (g3.origin || g3.situation) {
          const headCard = element('div', 'rank-book-card rank-book-g3-head');
          if (g3.origin) headCard.append(element('span', 'rank-book-origin-badge', g3.origin));
          if (g3.situation) headCard.append(element('p', 'rank-book-prose', g3.situation));
          g3Wrap.append(headCard);
        }
        const hookGrid = element('div', 'rank-book-two-col');
        const hookLeft = element('div', 'rank-book-card');
        hookLeft.append(element('strong', 'rank-book-subhead', '开篇钩子'));
        if (g3.firstLines) {
          const p = element('p', 'rank-book-prose');
          p.append(element('strong', '', '前 500 字：'), g3.firstLines);
          hookLeft.append(p);
        }
        if (g3.exposition) {
          const p = element('p', 'rank-book-prose');
          p.append(element('strong', '', '设定交代：'), g3.exposition);
          hookLeft.append(p);
        }
        if (g3.infoGap?.note) {
          const p = element('p', 'rank-book-prose');
          p.append(
            element('strong', '', '信息差：'),
            g3.infoGap.note,
            g3.infoGap.at ? `（${g3.infoGap.at}）` : ''
          );
          hookLeft.append(p);
        }
        const hookRight = element('div', 'rank-book-card');
        hookRight.append(element('strong', 'rank-book-subhead', '金手指与开篇节拍'));
        if (g3.cheat) {
          const p = element('p', 'rank-book-prose');
          p.append(
            element('strong', '', `金手指（${g3.cheat.kind || '说明'}）：`),
            g3.cheat.note || '前三章无显性金手指',
            g3.cheat.appear ? `（${g3.cheat.appear}）` : ''
          );
          hookRight.append(p);
        }
        if (g3.beats?.length) {
          const bl = element('ul', 'rank-book-beats');
          for (const b of g3.beats) {
            const li = element('li');
            li.append(
              element('strong', '', b.label),
              b.at ? element('small', 'muted', ` [${b.at}]`) : '',
              `：${b.note}`
            );
            bl.append(li);
          }
          hookRight.append(bl);
        }
        hookGrid.append(hookLeft, hookRight);
        g3Wrap.append(hookGrid);

        if (g3.emotions?.length) {
          const emoWrap = element('div', 'rank-book-subblock');
          emoWrap.append(element('strong', 'rank-book-subhead', `爽点、虐点明细 (${g3.emotions.length})`));
          const emoGrid = element('div', 'rank-book-two-col');
          for (const e of g3.emotions) {
            const card = element('div', 'rank-book-card rank-book-emo');
            const head = element('div', 'rank-book-emo-head');
            const isShuang = e.polarity === '爽';
            head.append(
              element('span', 'rank-book-emo-badge ' + (isShuang ? 'is-shuang' : 'is-nue'), `${e.polarity} · ${e.type}`),
              element('small', 'muted', [e.at, e.release && `${e.release}${e.releaseAt ? ` (${e.releaseAt})` : ''}`].filter(Boolean).join(' · '))
            );
            card.append(head, element('p', 'rank-book-prose', e.note));
            emoGrid.append(card);
          }
          emoWrap.append(emoGrid);
          g3Wrap.append(emoWrap);
        }

        if (g3.parts?.length) {
          const partsWrap = element('div', 'rank-book-subblock');
          partsWrap.append(element('strong', 'rank-book-subhead', '每章写了什么与章末钩子'));
          const partsGrid = element('div', 'rank-book-three-col');
          for (const part of g3.parts) {
            const card = element('div', 'rank-book-card rank-book-part');
            const top = element('div', 'rank-book-part-head');
            top.append(
              element('span', 'muted', part.chapter ? `第 ${part.chapter} 章` : '章节'),
              part.wordCount ? element('small', 'muted', `${part.wordCount} 字`) : ''
            );
            card.append(top);
            if (part.role) card.append(element('strong', 'rank-book-part-role', part.role));
            if (part.events) card.append(element('p', 'rank-book-prose', part.events));
            if (part.endingType || part.question) {
              const hookBox = element('div', 'rank-book-part-hook');
              if (part.endingType) hookBox.append(element('span', 'rank-tag-pill', `章末 · ${part.endingType}`));
              if (part.question) hookBox.append(element('p', 'rank-book-prose', part.question));
              card.append(hookBox);
            }
            partsGrid.append(card);
          }
          partsWrap.append(partsGrid);
          if (g3.readerChase) {
            const chase = element('div', 'rank-book-chase');
            chase.append(element('strong', '', '读者接下来最想看：'), element('span', '', g3.readerChase));
            partsWrap.append(chase);
          }
          g3Wrap.append(partsWrap);
        }

        if (g3.protagonist || g3.strengths?.length) {
          const craftGrid = element('div', 'rank-book-two-col');
          if (g3.protagonist) {
            const pro = g3.protagonist;
            const proCard = element('div', 'rank-book-card');
            proCard.append(element('strong', 'rank-book-subhead', `主角人设 · ${pro.name || '主角'}`));
            if (pro.identity) proCard.append(element('p', 'rank-book-prose', `身份：${pro.identity}`));
            if (pro.traits?.length) {
              const tr = element('div', 'rank-book-tags');
              for (const t of pro.traits) tr.append(element('span', 'rank-tag-pill', t));
              proCard.append(tr);
            }
            if (pro.desire) proCard.append(element('p', 'rank-book-prose', `当前目标：${pro.desire}`));
            if (pro.hook) proCard.append(element('p', 'rank-book-prose', `记忆点：${pro.hook}`));
            if (pro.entranceHow)
              proCard.append(
                element('p', 'rank-book-prose', `出场：${pro.entranceHow}${pro.entranceAt ? `（${pro.entranceAt}）` : ''}`)
              );
            if (pro.shownBy?.length) {
              proCard.append(element('strong', 'rank-book-minihead', '人设怎么立的'));
              const ul = element('ul', 'rank-book-beats');
              for (const s of pro.shownBy) {
                ul.append(element('li', '', `${s.how}${s.at ? `（${s.at}）` : ''}`));
              }
              proCard.append(ul);
            }
            craftGrid.append(proCard);
          }
          const rightCard = element('div', 'rank-book-card');
          if (g3.protagonist?.relations?.length) {
            rightCard.append(element('strong', 'rank-book-subhead', '人物关系'));
            const ul = element('ul', 'rank-book-beats');
            for (const rel of g3.protagonist.relations) {
              ul.append(element('li', '', `${rel.name}：${rel.relation}${rel.at ? `（${rel.at}）` : ''}`));
            }
            rightCard.append(ul);
          }
          if (g3.strengths?.length) {
            rightCard.append(element('strong', 'rank-book-subhead', '值得学的写法'));
            for (const st of g3.strengths) {
              const p = element('p', 'rank-book-prose');
              p.append(
                element('strong', '', `${st.technique}：`),
                st.how,
                st.at ? `（${st.at}）` : ''
              );
              rightCard.append(p);
            }
          }
          if (rightCard.childElementCount) craftGrid.append(rightCard);
          g3Wrap.append(craftGrid);
        }

        body.append(renderBookSection('黄金三章分析（第 1–3 章）', g3Wrap));
      }

      // Section: 相近作品
      const sameStage = detail?.similarBooks?.sameStage || [];
      const breakout = detail?.similarBooks?.breakout || [];
      if (sameStage.length || breakout.length) {
        const simGrid = element('div', 'rank-book-two-col');
        const renderSimCol = (colTitle, list) => {
          if (!list.length) return;
          const col = element('div', 'rank-book-card');
          col.append(element('strong', 'rank-book-subhead', colTitle));
          const ul = element('div', 'rank-book-sim-list');
          for (const sim of list) {
            const itemBtn = element('button', 'rank-book-sim-item');
            itemBtn.type = 'button';
            itemBtn.dataset.accessView = 'true';
            itemBtn.addEventListener('click', () => {
              bookHistory.push({ state, row, platform, platformLabel });
              const simRow = {
                id: sim.bookId,
                bookId: sim.bookId,
                title: sim.title,
                url: sim.bookstoreUrl,
                analysisUrl: sim.analysisUrl,
                topics: sim.sharedTopics,
                metrics: sim.recentSsrLabel ? { 在读: sim.recentSsrLabel } : {}
              };
              void openBookDetail(null, simRow, 'fanqie', '番茄小说', true);
            });
            const head = element('div', 'rank-book-sim-head');
            head.append(
              element('strong', '', sim.title),
              element('span', 'muted', [sim.similarityLabel && `相似度 ${sim.similarityLabel}`, sim.recentSsrLabel && `在读 ${sim.recentSsrLabel}`].filter(Boolean).join(' · '))
            );
            itemBtn.append(head);
            if (sim.sharedTopics?.length) {
              const tags = element('div', 'rank-book-tags');
              for (const t of sim.sharedTopics.slice(0, 5)) tags.append(element('span', 'rank-tag-pill', t));
              itemBtn.append(tags);
            }
            ul.append(itemBtn);
          }
          col.append(ul);
          simGrid.append(col);
        };
        renderSimCol('同阶段相近书', sameStage);
        renderSimCol('已跑出来的同类爆款', breakout);
        body.append(renderBookSection('相近作品（点击可原地查看深度分析）', simGrid));
      }

      bookDialog.replaceChildren(topBar, hero, actionBar, body);
    }

    async function openBookDetail(state, row, boardPlatform, platformLabel, keepHistory = false, retry = false) {
      const token = generation;
      const currentOwner = owner;
      if (!keepHistory) bookHistory = [];
      const modal = ++bookDialogGeneration;
      updateOpenShuqi = null;
      const current = () => own(token, currentOwner) && modal === bookDialogGeneration && bookDialog.open;
      const platform = boardPlatform || 'fanqie';
      const bookId = row?.bookId || row?.id || '';
      const canFetchRemote = Boolean(currentOwner && bookId && platform);
      if (!bookDialog.open) {
        dossierTrigger = document.activeElement;
        triggerBookId = row.id || bookId;
      }
      bookDialog.dataset.platform=platform;
      const richDossier=['jinjiang','qimao','shuqi','zongheng','faloo'].includes(platform) && canFetchRemote && Boolean(global.SJFanqieBookView?.paint);
      const richName=({shuqi:'书旗',qimao:'七猫',jinjiang:'晋江',zongheng:'纵横',faloo:'飞卢'})[platform];
      bookDialog.classList.toggle('is-dossier',platform === 'fanqie' || platform === 'qidian' || richDossier);
      if (platform === 'qidian' && bookId) {
        const currentDay = state?.snapshot?.asOf || row.asOf;
        const kind=row.boardKind || state?.snapshot?.boardKind;
        const board=kind==='weekly-recom'?'weekly':kind==='daily-month-votes'?'daily':'monthly';
        const get = (view,days,force=false) => ctx.command('research.cloud.bookDetail',{platform,bookId,board,view,days,force,...(currentDay?{asOf:currentDay}:{})});
        const header = element('header','rank-book-topbar dossier-header');
        const close = () => bookDialog.close();
        header.append(button('← 关闭详情',close,'subtle dossier-close',true),element('h2','',row.title || '起点作品'));
        const message = element('p','muted','正在核对本书的榜单记录…');
        message.setAttribute('role','status');
        bookDialog.replaceChildren(header,message);
        if (!bookDialog.open) bookDialog.showModal();
        bookDialog.scrollTop = 0;
        try {
          const detail = await get('dossier',board==='monthly'?30:7,retry);
          if (!current()) return;
          if (detail?.schema !== 'reignix.qidian.book.v1' || detail.bookId !== bookId) throw Error('作品资料与所选书目不符。');
          const sameRow = detail.asOf === currentDay && detail.title === row.title && detail.author === row.author;
          const reading = sameRow && hasCurrentReaders(row.readership) &&
            (!hasCurrentReaders(detail.readership) || Date.parse(row.readership.observedAt) > Date.parse(detail.readership.observedAt))
            ? row.readership : detail.readership;
          const rawSignal = Object.hasOwn(detail, 'marketSignal') ? detail.marketSignal : sameRow && row.marketSignal;
          const isCurrent = hasCurrentReaders(reading);
          const marketSignal = isCurrent ? null : marketSignalFor(detail, detail.asOf, rawSignal);
          const readership = reading && !isCurrent ? {...reading, stale:true} : reading;
          global.SJQidianBookView.paint(bookDialog,{...detail, readership, marketSignal},{
            research:()=>sendBookToAtan(detail,row,platform),
            current,close,history:(days,force)=>ctx.command('research.cloud.bookDetail',{platform,bookId,board,view:'history',days,force,asOf:detail.asOf}),
            checkTickets:board==='daily'?()=>ctx.command('research.cloud.bookDetail',{platform,bookId,view:'tickets',force:true,asOf:detail.asOf}):null,
            updateWords:detail.profile?.complete?day=>ctx.command('research.cloud.bookDetail',{platform,bookId,board,view:'updateWords',day,asOf:detail.asOf}):null,
            reload:()=>openBookDetail(state,row,platform,platformLabel,true,true),
            controller:currentOwner?bookController(token,currentOwner):null,
            choose:state?.snapshot?.items?.some(r=>r.id===row.id)?()=>{close();void choose(state,row);}:null,
            related:entry=>{bookHistory.push({state,row,platform,platformLabel});void openBookDetail(null,{...entry,asOf:detail.asOf,boardKind:detail.boardKind},platform,platformLabel,true);},
            back:bookHistory.length?()=>{const prev=bookHistory.pop();void openBookDetail(prev.state,prev.row,prev.platform,prev.platformLabel,true);}:null,
            openBook:()=>openExternalBookUrl(detail.url,null),
            openSource:url=>openExternalBookUrl(url,null)
          });
          bookDialog.querySelector('.dossier-close')?.focus({preventScroll:true});
        } catch (err) {
          if (!current()) return;
          message.textContent=err?.message || '作品资料暂未返回。';
          message.append(button('重试',()=>void openBookDetail(state,row,platform,platformLabel,true),'subtle',true));
        }
        return;
      }
      if ((platform === 'fanqie' && canFetchRemote) || richDossier) {
        const header=element('header','rank-book-topbar dossier-header');
        header.append(button('← 关闭详情',()=>bookDialog.close(),'subtle dossier-close',true),element('h2','',row.title || '作品分析'));
        const feedback=element('p','dossier-loading','正在核对'+(richDossier?richName:'番茄')+'书目、榜单履历和前三章…');
        if(richDossier) header.append(button('让阿探深度拆解本书',()=>sendBookToAtan(null,row,platform),'subtle',true));
        feedback.setAttribute('role','status');
        const firstChart=['shuqi','zongheng','faloo'].includes(platform) && loadingTrend(row);
        bookDialog.replaceChildren(header,...(firstChart?[firstChart]:[]),feedback);
        if(!bookDialog.open) bookDialog.showModal();
        try {
          const popularityBoard = platform==='shuqi' && state?.snapshot?.schema==='reignix.shuqi.popularity.v1';
          const scope=state?.snapshot;
          const loadPeriods=(popularityBoard || ['zongheng','faloo'].includes(platform)) && scope?.id
            ? force=>ctx.command('research.cloud.bookDetail',{platform,bookId,view:'periods',snapshotId:scope.id,asOf:scope.asOf,force}):null;
          const firstPeriods=platform==='zongheng'?null:loadPeriods?.(false);
          firstPeriods?.catch(()=>{});
          const detail=await ctx.command('research.cloud.bookDetail',{platform,bookId,view:'dossier',...(richDossier?{force:retry}:{}),
            ...(scope?.id?{snapshotId:scope.id}:{}),...(platform==='zongheng'?{days:30,asOf:scope?.asOf}:{}),...(popularityBoard?{board:'popularity'}:{})});
          if(!current()) return;
          if(richDossier ? !matchesBook(detail,row,platform) : (detail?.schema!=='reignix.fanqie.book.v1' || detail.bookId!==bookId))throw Error('作品资料与所选书目不符。');
          if(platform==='zongheng' && scope?.id && (detail.snapshotId!==scope.id || detail.rank!==row.rank || detail.popularity!==row.popularity))
            throw Error('作品详情与所选纵横榜单的名次或人气不符。');
          if(popularityBoard){
            if(detail.boardKind!=='popularity' || detail.snapshotId!==state.snapshot.id || detail.rank!==row.rank) throw Error('作品详情与所选书旗人气榜快照的名次不一致。');
          }
          const goBack=bookHistory.length?()=>{
            const prev=bookHistory.pop();void openBookDetail(prev.state,prev.row,prev.platform,prev.platformLabel,true);
          }:null;
          let historySnapshotId=scope?.id;
          const shuqiSourceId=popularityBoard ? 'shuqi-popularity' : state?.snapshot?.sourceId || (detail.boardKind==='subscribe'?'shuqi-subscribe':'shuqi-public');
          const currentShuqiIndex=boards.findIndex(board=>board.id===shuqiSourceId);
          const followHistory=platform==='shuqi' && !popularityBoard ? accept => {
            let observedAt=Date.parse(detail.observedAt || state?.snapshot?.fetchedAt) || 0;
            updateOpenShuqi = next => {
              const nextAt=Date.parse(next?.fetchedAt);
              if (!current() || !['reignix.shuqi.click.v1','reignix.shuqi.subscribe.v1'].includes(next?.schema) ||
                  next.sourceId!==shuqiSourceId || next.stale || next.error || !Number.isFinite(nextAt) || nextAt<=observedAt ||
                  next.asOf!==readerCalendar.format(nextAt) || next.asOf<detail.asOf) return;
              const book=next.items.find(item=>(item.bookId || item.id)===bookId);
              if (book && (book.author!==detail.author ||
                  ![detail.title,detail.rankedTitle,row.title].includes(book.title))) return;
              observedAt=nextAt;
              historySnapshotId=next.id;
              const point={
                day:next.asOf, state:book?'ranked':next.duplicates?.length===0?'outside':'missing',
                rank:book?.rank ?? null, observedAt:next.fetchedAt, sourceUrl:book?.sourceUrl || next.sourceUrl
              };
              const readerAt=Date.parse(book?.readerObservedAt);
              if (Number.isSafeInteger(book?.readers) && book.readers>=0 && book.readerSourceUrl &&
                  Number.isFinite(readerAt) && readerCalendar.format(readerAt)===next.asOf) {
                point.readers=book.readers;
                point.metricObservedAt=book.readerObservedAt;
                point.metricSourceUrl=book.readerSourceUrl;
              }
              const popularityAt=Date.parse(book?.popularityObservedAt);
              if (Number.isSafeInteger(book?.popularity) && book.popularity>=0 && book.popularitySourceUrl &&
                  Number.isFinite(popularityAt) && readerCalendar.format(popularityAt)===next.asOf) {
                point.popularity=book.popularity;
                point.popularityObservedAt=book.popularityObservedAt;
                point.popularitySourceUrl=book.popularitySourceUrl;
              }
              accept(point);
            };
          } : undefined;
          global.SJFanqieBookView.paint(bookDialog,detail,{row,current,controller:currentOwner?bookController(token,currentOwner):null,
            reload:()=>openBookDetail(platform==='shuqi'?(states.get(currentShuqiIndex) || state):state,row,boardPlatform,platformLabel,true,true),
            research:()=>sendBookToAtan(detail,row,platform),
            history:(days,force,day)=>ctx.command('research.cloud.bookDetail',{platform,bookId,view:'history',days,force,
              ...(richDossier?{asOf:platform==='shuqi' ? day : detail.asOf}:{}),...(historySnapshotId?{snapshotId:historySnapshotId}:{})}),
            periods:loadPeriods && detail.snapshotId===scope.id ? force=>force?loadPeriods(true):(firstPeriods || loadPeriods(false)):null,
            followHistory,
            updateWords:richDossier?null:day=>ctx.command('research.cloud.bookDetail',{platform,bookId,view:'updateWords',day,evidenceId:detail.evidenceId}),
            totalWords:richDossier?null:day=>ctx.command('research.cloud.bookDetail',{platform,bookId,view:'totalWords',day,evidenceId:detail.evidenceId}),
            readChapter:richDossier?null:(chapter,providerId)=>ctx.command('research.cloud.bookDetail',{platform,bookId,view:'openingAnalysis',chapter,providerId,evidenceId:detail.evidenceId}),
            open:url=>openExternalBookUrl(url,null),close:()=>bookDialog.close(),back:goBack,
            choose:state?.snapshot?.items?.some(r=>r.id===row.id) ? ()=>{bookDialog.close();void choose(state,row);} : null,
            openRelated:entry=>{bookHistory.push({state,row,platform,platformLabel});void openBookDetail(richDossier?state:null,{...entry,id:entry.bookId},platform,richDossier?platformLabel:'番茄小说',true);}
          });
          updateOpenShuqi?.(states.get(currentShuqiIndex)?.snapshot);
          bookDialog.querySelector('.dossier-close')?.focus({preventScroll:true});
        } catch(error) {
          if (!current()) return;
          feedback.textContent=error?.message || '这本书的资料暂未返回。';
          feedback.append(button('重试读取',()=>void openBookDetail(state,row,platform,platformLabel,true),'subtle',true));
        }
        return;
      }
      renderBookModalContent(state, row, platform, platformLabel, null, canFetchRemote, '');
      if (!bookDialog.open) bookDialog.showModal();
      bookDialog.scrollTop = 0;
      if (!canFetchRemote) {
        if (!currentOwner) {
          renderBookModalContent(
            state,
            row,
            platform,
            platformLabel,
            null,
            false,
            '可打开来源作品页。登录 REIGNIX 后可让阿探结合这份榜单与作品资料分析。'
          );
        }
        return;
      }
      try {
        const detail = await ctx.command('research.cloud.bookDetail', {
          platform,
          bookId,
          url: row?.url || '',
          title: row?.title || ''
        });
        if (!current()) return;
        if (platform === 'jinjiang' && (detail?.platform !== platform || detail.bookId !== bookId ||
            detail.title !== row.title || (row.author && detail.author !== row.author)))
          throw Error('晋江作品资料与选中的榜单作品未能对上。');
        renderBookModalContent(state, row, platform, platformLabel, detail, false, '');
      } catch (error) {
        if (!current()) return;
        renderBookModalContent(
          state,
          row,
          platform,
          platformLabel,
          null,
          false,
          error?.message
            ? `深度分析暂未拉取成功（${error.message}），已展示当前榜单基础档案，您仍可点击上方按钮打开原书城页面或交给阿探拆解。`
            : '深度分析暂未拉取成功，已展示当前榜单基础档案。'
        );
      }
    }

    async function choose(state, item) {
      if (global.SJAccess && !global.SJAccess.canUse()) {
        global.SJAccess.showLocked?.();
        return;
      }
      const token = generation,
        currentOwner = owner;
      const modal = ++dialogGeneration;
      const assignment = state.assignments?.get(item.id);
      const current = () => own(token, currentOwner) && modal === dialogGeneration && dialog.open;
      const heading = element('h3', '', isNovel ? '选入小说创作' : '转为创作选题');
      const notice = element('p', 'rank-dialog-status', '正在读取本机作品。');
      notice.setAttribute('role', 'status');
      const cancel = button(
        '取消',
        () => {
          if (!saving) dialog.close();
        },
        '',
        true
      );
      dialog.replaceChildren(heading, element('p', 'muted', item.title), notice, footer(cancel));
      dialog.showModal();
      let projects = [];
      try {
        ({ projects = [] } = await ctx.command('app.state', {}));
        if (!current()) return;
        notice.textContent = '';
      } catch (error) {
        if (!current()) return;
        notice.textContent = error.message || '作品目录暂时无法读取。';
      }
      let targetKind = assignment?.target?.kind || '';
      const types = element('div', 'rank-targets');
      const target = element('select');
      const event = element('input');
      event.maxLength = 160;
      event.placeholder = '填写作品中的具体事件';
      const workField = field('选择作品', target);
      const eventField = field('具体事件', event);
      const confirm = button('确认选入', () => void submit(false), 'primary');
      const remove = assignment && button('移除选入', () => void submit(true));
      const short = button('中/短篇创作', () => update('short'));
      const long = button('中长篇创作', () => update('long'));
      types.append(short, long);
      const actions = footer(...[remove, cancel, confirm].filter(Boolean));
      dialog.replaceChildren(
        heading,
        element('p', 'muted', item.title),
        types,
        workField,
        eventField,
        notice,
        actions
      );
      target.addEventListener('change', validate);
      event.addEventListener('input', validate);
      update(targetKind, assignment?.target);

      function validate() {
        eventField.hidden = targetKind !== 'long' || !target.value;
        confirm.disabled =
          saving || !target.value || (targetKind === 'long' && !event.value.trim());
      }

      function update(kind, existing) {
        targetKind = kind;
        short.setAttribute('aria-pressed', String(kind === 'short'));
        long.setAttribute('aria-pressed', String(kind === 'long'));
        workField.hidden = !kind;
        const choices = projects.filter((project) => project.creation?.kind === kind);
        const workOptions = choices.map((project) => option(project.id, project.name));
        if (kind === 'short') workOptions.unshift(option('short-draft', '当前中/短篇表单'));
        target.replaceChildren(
          option('', workOptions.length ? '请选择作品' : '暂无对应作品'),
          ...workOptions
        );
        target.value = existing?.projectId || '';
        event.value = existing?.eventTitle || '';
        validate();
      }

      async function submit(removing) {
        if (!current() || saving || (!removing && confirm.disabled)) return;
        saving = true;
        validate();
        for (const control of dialog.querySelectorAll('button,select,input'))
          control.disabled = true;
        notice.textContent = '正在保存到本机。';
        try {
          const record = removing
            ? await ctx.command('research.reference.remove', { link: assignment.link })
            : await ctx.command('research.reference.save', {
                snapshotId: state.snapshot.id,
                itemId: item.id,
                target: {
                  kind: targetKind,
                  projectId: target.value,
                  ...(targetKind === 'long' ? { eventTitle: event.value } : {})
                }
              });
          if (!current()) return;
          if (!state.assignments) state.assignments = new Map();
          if (removing) state.assignments.delete(item.id);
          else state.assignments.set(item.id, record);
          render();
          if (removing) dialog.close();
          else receipt(record, current);
        } catch (error) {
          if (current()) notice.textContent = error.message || '参考链接未保存，请重试。';
        } finally {
          if (own(token, currentOwner)) saving = false;
          if (current() && notice.isConnected) {
            for (const control of dialog.querySelectorAll('button,select,input'))
              control.disabled = false;
            validate();
          }
        }
      }
    }

    function receipt(record, current) {
      const { target } = record;
      const toDraft = target.projectId === 'short-draft';
      const input = element('input');
      input.readOnly = true;
      input.dataset.accessView = 'true';
      input.value = record.link;
      const status = element(
        'p',
        'rank-dialog-status',
        toDraft
          ? '复制此链接，在短篇的「参考榜单」中粘贴识别。'
          : target.kind === 'long'
            ? '已关联到所选事件。打开长篇作品，在总览中查看这条参考。'
            : '已选入短篇作品。打开作品，在总览中查看这条参考。'
      );
      status.setAttribute('role', 'status');
      const copy = button(
        '复制链接',
        async () => {
          try {
            await navigator.clipboard.writeText(record.link);
            if (current()) status.textContent = '参考链接已复制。';
          } catch {
            if (!current()) return;
            input.focus();
            input.select();
            status.textContent = '链接已选中，可以按 Ctrl+C 复制。';
          }
        },
        'primary',
        true
      );
      const controls = [copy];
      if (toDraft && ctx.onStartWriting) {
        controls.push(
          button('带到短篇', async () => {
            if (!current()) return;
            try {
              await ctx.onStartWriting({ kind: 'short', referenceLink: record.link });
            } catch (error) {
              if (current())
                status.textContent = error.message || '短篇暂时无法打开，请复制链接后继续。';
            }
          })
        );
      }
      if (!toDraft && ctx.openProject) {
        const openWork = button(
          '打开作品',
          async () => {
            if (!current()) return;
            openWork.disabled = true;
            try {
              await ctx.openProject(target.projectId);
            } catch (error) {
              if (current()) status.textContent = error.message || '作品暂时无法打开。';
            } finally {
              if (current()) openWork.disabled = false;
            }
          },
          '',
          true
        );
        controls.push(openWork);
      }
      controls.push(button('关闭', () => dialog.close(), '', true));
      dialog.replaceChildren(
        element('h3', '', '已生成榜单参考链接'),
        element('p', 'muted', `${record.title} · ${targetLabel(record.target)}`),
        field('榜单参考链接', input),
        status,
        footer(...controls)
      );
      copy.focus();
    }

    function accountChanged() {
      const next = account();
      if (owner === next) return;
      refreshViews.get(selected)?.releaseRow?.();
      owner = next;
      generation++;
      refreshBatch = null;
      boardRequests.clear();
      states.clear();
      refreshViews.clear();
      clearTimeout(revealTimer);
      visibleNovelList=null;
      clearTimeout(searchTimer);
      fqTicket++; fqRequest = null; fqScope={page:1,query:''};
      organization=null;
      openingBatch=null;
      dossierController = null;
      dossierOwner = null;
      dossierTrigger = null;
      if(organizeDialog.open)organizeDialog.close();
      saving = false;
      sourceStatus.hidden = true;
      sourceStatus.replaceChildren();
      if (dialog.open) dialog.close();
      if (bookDialog.open) bookDialog.close();
      webSearch?.close();
      page = 1;
      render();
      void loadOnEntry();
    }

    global.addEventListener('sj-access-changed', accountChanged);
    global.addEventListener('sj-assistant-rankings-updated', collectedRankingsUpdated);
    const assistantUpdates = typeof global.BroadcastChannel === 'function'
      ? new global.BroadcastChannel('sj-assistant-rankings-updated') : null;
    assistantUpdates?.addEventListener('message', collectedRankingsUpdated);
    const monthlyCacheTimer = isNovel && !ctx.useCollectedOnly && setInterval(() => {
      if (document.hidden || loadingEntry || states.get(selected)?.loading) return;
      const showsObservedBoard=observedBookstore(boards[selected]?.id) ||
        updateOpenShuqi && bookDialog.open;
      if ((showsObservedBoard || qidianBoard(selected)) && refreshViews.get(selected)?.phase !== 'waiting') void hydrateCached();
    }, 60000);
    scheduleTicketRollover();
    void loadOnEntry();
    return {
      refresh: refreshBoards,
      dispose() {
        stopTranslation();
        if (disposed) return;
        disposed = true;
        refreshViews.get(selected)?.releaseRow?.();
        clearTimeout(ticketMidnight);
        clearInterval(monthlyCacheTimer);
        boardRequests.clear();
        clearTimeout(revealTimer);
        visibleNovelList=null;
        refreshViews.clear();
        generation++;
        global.removeEventListener('sj-access-changed', accountChanged);
        global.removeEventListener('sj-assistant-rankings-updated', collectedRankingsUpdated);
        assistantUpdates?.close();
        if (dialog.open) dialog.close();
      if (bookDialog.open) bookDialog.close();
        webSearch?.close();
        clearTimeout(searchTimer);
        organization=null;
        dossierController=null;dossierOwner=null;
        if(organizeDialog.open)organizeDialog.close();
        container.classList.remove('rank-workbench','rank-novel-index');
        container.replaceChildren();
      }
    };
  }

  global.SJRankingUI = { mount };
})(window);
