'use strict';
const { extractPage, normalizeUrl } = require('./research.cjs');

// Only fixed public genre terms may leave the PC. Manuscript text, conversation
// history and rejected examples stay local even when used to understand a brief.
const genres = [
  ['家庭', /家庭|婚姻|家长里短|亲情/u],
  ['悬疑', /悬疑|推理|探案/u],
  ['职场', /职场|职业伦理/u],
  ['古风', /古风|古言|古代言情/u],
  ['科幻', /科幻|星际/u],
  ['玄幻', /玄幻|修仙|仙侠/u],
  ['校园', /校园|青春/u],
  ['现实', /现实/u],
  ['言情', /言情|甜宠|恋爱/u],
  ['年代', /年代文/u],
  ['末世', /末世/u],
  ['无限流', /无限流/u]
];
const reject =
  /(?:这(?:一)?(?:份|次|批|轮|个)?|上次|刚才|之前|给[我的了]+)?(?:市场)?(?:情报|调研|调查|榜单|材料|资料|结果)(?:给[得的])?.{0,6}(?:不(?:太)?(?:行|对|好|准|合适|符合)|太旧|过时|不满意|跑题)|(?:重新|重做|再做|重查|重搜|再查).{0,9}(?:调研|调查|榜单|情报|市场)/u;
const vague =
  /^(?:这(?:个|些|份|次|批|一版)|感觉)?(?:感觉)?(?:不太行|不行|不太对|不合适|不满意|太旧了|跑题了|重查一下|重新查)[。！!吧\s]*$/u;
const noAction =
  /(?:只|仅|先)(?:聊|讨论|解释|分析原因)|(?:不要|别|不用|先不|暂不|无需)(?:再|重新)?(?:查|搜|调研|执行)|如果|假如|什么意思|为什么|怎么实现/u;

function wanted(text) {
  // Ignore an old or explicitly rejected direction when identifying the new one.
  return text
    .split(/[，,。；;！!]/u)
    .filter((part) => !/(?:上次|上回|之前|刚才|不想|不写|不要|排除|别给|全是|都是)/u.test(part))
    .join(' ');
}

function recentDays(text) {
  const days = text.match(/(?:近|过去|最近|只看|只要)\s*([1-7一二两三四五六七])\s*(?:个自然)?天/u);
  if (days) return Number(days[1]) || '一二三四五六七'.indexOf(days[1].replace('两', '二')) + 1;
  if (/今天|今日|当天/u.test(text)) return 1;
  if (/近一周|过去一周|近一星期/u.test(text)) return 7;
  return null;
}

function genreKeyword(genre) {
  return genres.some(([name]) => name === genre) ? genre : null;
}

function brief(text, previous = {}) {
  const request = wanted(text);
  const genre = genres.find(([, pattern]) => pattern.test(request))?.[0] || previous.genre || '';
  const kind = /中短篇|短篇/u.test(request)
    ? 'short'
    : /长篇/u.test(request)
      ? 'long'
      : previous.kind || null;
  const days = recentDays(request) || previous.days || 7;
  return { genre, kind, days };
}

function researchIntent(message, previous) {
  if (!message || noAction.test(message)) return null;
  const correctedScope =
    /(?:上次|上回|之前|刚才).{0,20}(?:长篇|短篇|过时|太旧|跑题)/u.test(message) &&
    recentDays(message) &&
    /短篇|长篇|小说|榜单/u.test(wanted(message));
  const marketContext = previous || correctedScope || /市场|情报|调研|榜单|小说/u.test(message);
  const correction =
    marketContext &&
    (correctedScope ||
      reject.test(message) ||
      (previous && vague.test(message)) ||
      (previous &&
        /(?:上次|之前|刚才).{0,15}(?:长篇|短篇|过时|太旧|跑题)/u.test(message) &&
        (recentDays(message) || genres.some(([, re]) => re.test(wanted(message))))));
  const asked =
    /(?:查|搜|调查|调研|核对).*(?:榜单|热榜|市场|短篇|长篇)|(?:小说|短篇|长篇).{0,12}(?:榜单|市场).{0,8}(?:查|搜|调研)/u.test(
      message
    );
  const recommend =
    /(?:出|生成|推荐|整理|给我).{0,8}(?:选题|小说方向|故事方向)|推荐(?:几个|一些)(?:题材|方向)/u.test(
      message
    );
  const clarified =
    previous?.clarify &&
    (/短篇|长篇/u.test(wanted(message)) ||
      genres.some(([, re]) => re.test(wanted(message))) ||
      /你(?:来)?(?:推荐|定)|都行|没想好|没方向|先比较/u.test(message));
  if (
    !correction &&
    !clarified &&
    !(asked && recentDays(message)) &&
    !(previous?.focused && recommend)
  )
    return null;
  const criteria = brief(message, previous?.criteria);
  const delegate = /你(?:来)?(?:推荐|定)|都行|没想好|没方向|先比较/u.test(message);
  const clarify = !criteria.genre && !criteria.kind && !delegate && !asked;
  return {
    scope: 'novel',
    kind: criteria.kind,
    query: '网络热梗',
    request: message,
    researchBrief: {
      criteria,
      clarify,
      recommend,
      ...(previous?.runId ? { previousRunId: previous.runId } : {})
    }
  };
}

const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });
function ageDays(timestamp, anchorDay) {
  if (!timestamp || !Number.isFinite(Date.parse(timestamp))) return Infinity;
  return (Date.parse(anchorDay) - Date.parse(day.format(Date.parse(timestamp)))) / 86400000;
}

function workPage(value) {
  if (!value) return null;
  try {
    const url = normalizeUrl(value);
    const routes = {
      'novelcatch.com': /^\/(?:short|book)\/[0-9]+\/?$/u,
      'fanqienovel.com': /^\/page\/[0-9]+\/?$/u,
      'www.qimao.com': /^\/shuku\/[0-9]+\/?$/u,
      'www.qidian.com': /^\/book\/[0-9]+\/?$/u
    };
    if (
      url.protocol !== 'https:' ||
      url.port ||
      !Object.hasOwn(routes, url.hostname) ||
      !routes[url.hostname].test(url.pathname)
    )
      return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

async function verifyWorks(report, criteria, fetchPage, assertCurrent) {
  const rows = selectedRows(report, criteria)
    .filter(({ item }) => workPage(item.url))
    .slice(0, 6);
  for (let index = 0; index < rows.length; index += 2) {
    assertCurrent();
    await Promise.all(
      rows.slice(index, index + 2).map(async ({ item }) => {
        const url = workPage(item.url);
        let checked = false;
        try {
          const page = await fetchPage(url);
          if (workPage(page.url || url) === url && (page.text || page.buffer)) {
            const read = extractPage(
              page.buffer || Buffer.from(page.text),
              page.buffer ? page.contentType : 'text/html'
            );
            checked =
              !read.requiresInteraction &&
              !read.contentUnavailable &&
              read.title.includes(item.title) &&
              Boolean(read.text);
          }
        } catch {
          /* A blocked detail page does not invalidate its dated ranking. */
        }
        assertCurrent();
        item.workPageCheck = checked ? 'title_verified' : 'unverified';
      })
    );
  }
}

function selectedRows(report, criteria) {
  const novels = report.stages.find((s) => s.stage === 'novel');
  if (!novels) return [];
  const sources = new Map(novels.sources.map((source) => [source.id, source]));
  const matcher = genres.find(([name]) => name === criteria.genre)?.[1];
  const seen = new Set();
  return novels.items
    .flatMap((item, index) => {
      if (!['today', 'recent'].includes(item.freshness)) return [];
      const source = sources.get(item.boardId);
      if (!source || source.status !== 'ok') return [];
      const date = item.sourceDataAt || source.sourceUpdatedAt;
      const age = ageDays(date, report.date);
      if (age < 0 || age >= criteria.days) return [];
      const type = [source.name, item.category, ...(item.metrics?.topics || [])].join(' ');
      if (matcher && !matcher.test(type + ' ' + (item.excerpt || ''))) return [];
      const metric = item.metrics?.wordCount;
      const words = (metric?.value ?? metric) * (metric?.unit === '万字' ? 10000 : 1);
      if (criteria.kind === 'short' && !(words > 0 ? words <= 30000 : /短篇|中篇/u.test(type)))
        return [];
      if (criteria.kind === 'long' && !(words > 0 ? words > 30000 : /长篇/u.test(type))) return [];
      const key = item.url || item.id || [item.title, item.author].join('|');
      if (seen.has(key)) return [];
      seen.add(key);
      return [
        {
          item,
          age,
          source,
          date: day.format(Date.parse(date)),
          ref: 'N' + String(index + 1).padStart(2, '0')
        }
      ];
    })
    .sort((a, b) => a.age - b.age);
}

function researchReply(report, criteria, oldReport) {
  const rows = selectedRows(report, criteria);
  const startDay = new Date(Date.parse(report.date) - (criteria.days - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
  const novel = report.stages.find((s) => s.stage === 'novel');
  const checked = novel?.checkedSourceCount || 0;
  const label =
    [criteria.genre, { short: '中短篇', long: '长篇' }[criteria.kind]].filter(Boolean).join('') ||
    '各题材';
  const lines = [
    `阿探查了 ${checked} 个小说榜来源。按${startDay} 至 ${report.date} 的榜期核对，${label}有 ${rows.length} 条可核实样本。`
  ];
  const platforms = (novel?.sources || []).filter((s) => s.attempts?.length).map((s) => s.name);
  if (platforms.length) lines.push('已查榜单 · ' + platforms.join('、'));
  for (const { item, date, source, ref } of rows.slice(0, 6)) {
    const rank = item.rank ? `，第 ${item.rank} 名` : '';
    const page =
      item.workPageCheck === 'title_verified' ? ' · 已核对作品页标题' : ' · 依据榜单条目';
    lines.push(
      `${ref} 《${item.title}》 · ${source.name}${rank} · 榜期 ${date}${item.category ? ' · ' + item.category : ''}${page}`
    );
  }
  const web = report.stages.find((s) => s.stage === 'web');
  const matcher = genres.find(([name]) => name === criteria.genre)?.[1];
  const related = (web?.items || [])
    .map((item, index) => ({ item, index, age: ageDays(item.publishedAt, report.date) }))
    .filter(
      ({ item, age }) =>
        item.url &&
        age >= 0 &&
        age < criteria.days &&
        ['today', 'recent'].includes(item.freshness) &&
        (!matcher || matcher.test([item.title, item.excerpt].filter(Boolean).join(' ')))
    )
    .sort((a, b) => a.age - b.age);
  const cited = new Set();
  for (const { item, index } of related) {
    if (cited.has(item.url)) continue;
    cited.add(item.url);
    lines.push(
      'W' +
        String(index + 1).padStart(2, '0') +
        ' 相关热点 · ' +
        item.title +
        ' · 发布于 ' +
        day.format(Date.parse(item.publishedAt))
    );
    if (cited.size === 2) break;
  }
  if (!cited.size && web?.checkedSourceCount)
    lines.push('热点来源已查，本轮没有日期与方向都可核实的例子。');
  if (oldReport) {
    const prior = selectedRows(oldReport, criteria);
    const key = ({ item }) => item.url || item.id || item.title;
    const a = new Set(prior.map(key)),
      b = new Set(rows.map(key));
    lines.push(
      `按本轮口径对照上份调研，本轮新增 ${rows.filter((r) => !a.has(key(r))).length} 条，上份有 ${prior.filter((r) => !b.has(key(r))).length} 条本轮未再入选。`
    );
  }
  lines.push(
    rows.length
      ? '榜期表示当时在榜，不能据此推断作品是当天新发。可展开情报来源核对原条目。'
      : '本轮没有同时符合日期、题材与篇幅的可核实条目。仅有采集时间的榜单、类型待核的作品没有计入。'
  );
  return lines.join('\n');
}

function focusedEvidence(report, criteria) {
  // Keep original citation indices, including rejected rows, for the evidence viewer.
  const matching = new Set(selectedRows(report, criteria).map(({ item }) => item));
  return {
    ...report,
    stages: report.stages.map((stage) => ({
      ...stage,
      items: stage.items.map((item) => ({
        ...item,
        matchesBrief:
          stage.stage === 'novel'
            ? matching.has(item)
            : ['today', 'recent'].includes(item.freshness)
      }))
    }))
  };
}

module.exports = {
  brief,
  researchIntent,
  researchReply,
  focusedEvidence,
  recentDays,
  ageDays,
  genreKeyword,
  verifyWorks
};
