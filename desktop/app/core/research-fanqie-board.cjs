'use strict';

const { assignedObject, parse, json, hash } = require('./research-adapters.cjs');

// Match the public website's three ten-item pages. Do not enumerate hidden pages
// or change category/version to fill a requested limit.
async function extendFanqieBoard(parsed, response, source, { fetcher, limit, isClosed }) {
  const desired = Math.min(30, limit);
  const state = assignedObject(response.text, 'window.__INITIAL_STATE__=');
  const rank = state.rank;
  const total = Number(rank.total_num);
  const hasTotal = Number.isInteger(total) && total > 0 && total >= rank.book_list.length;
  const withCoverage = (items) => {
    if (!hasTotal) return {};
    const limitReached = total > desired && items.length >= desired;
    return {
      sourceReportedCount: total,
      ...(limitReached ? { coverage: 'limit_reached' } : {}),
      ...(!limitReached && items.length < total ? { partial: true } : {})
    };
  };
  if (parsed.items.length >= desired || isClosed())
    return { parsed: { ...parsed, ...withCoverage(parsed.items) }, response };
  const ids = [...new Set(rank.book_list.map((item) => String(item?.curent_category_id || '')))];
  const categoryId = ids.length === 1 && /^\d+$/.test(ids[0]) ? ids[0] : null;
  const channels = Object.entries(rank.rankCategoryTypeList || {}).filter(
    ([key, entries]) =>
      ['male', 'female'].includes(key) &&
      Array.isArray(entries) &&
      entries.some((entry) => String(entry?.id) === categoryId)
  );
  const route = new URL(response.url || source.url).pathname.match(
    /^\/rank\/([01])_([12])_(\d+)\/?$/
  );
  const gender = route
    ? route[1]
    : channels.length === 1
      ? channels[0][0] === 'male'
        ? '1'
        : '0'
      : null;
  const version = String(rank.rankVersion || '');
  if (
    !categoryId ||
    gender === null ||
    !/^\d{10}$/.test(version) ||
    (route && route[3] !== categoryId) ||
    rank.book_list.length !== 10 ||
    Number(rank.defaultPage) !== 1 ||
    !hasTotal
  )
    return { parsed: { ...parsed, ...withCoverage(parsed.items) }, response };
  const items = [...parsed.items],
    seen = new Set(items.map((item) => item.id));
  const hashes = [response.sha256 || hash(response.text)];
  const warnings = parsed.warnings.filter(
    (warning) => !warning.startsWith('番茄') || !warning.includes('本次仅取得')
  );
  let pages = 1;
  for (let offset = 10; offset < desired && offset < total && !isClosed(); offset += 10) {
    try {
      const params = new URLSearchParams({
        app_id: '2503',
        rank_list_type: '3',
        offset: String(offset),
        limit: '10',
        category_id: categoryId,
        rank_version: version,
        gender,
        rankMold: route?.[2] || '2'
      });
      const next = await fetcher('https://fanqienovel.com/api/rank/category/list?' + params);
      const body = json(next.text),
        data = body.data;
      if (
        body.code !== 0 ||
        !Array.isArray(data?.book_list) ||
        String(data.rankVersion) !== version ||
        data.book_list.length > 10 ||
        Number(data.total_num) !== total ||
        data.book_list.some(
          (row) =>
            String(row.curent_category_id) !== categoryId ||
            !Number.isInteger(Number(row.currentPos)) ||
            Number(row.currentPos) < offset + 1 ||
            Number(row.currentPos) > offset + 10
        )
      )
        throw new Error('分页与原分榜不一致');
      const nextParsed = parse(source, {
        ...next,
        text: 'window.__INITIAL_STATE__=' + JSON.stringify({ rank: { ...rank, ...data } }) + ';'
      });
      const fresh = nextParsed.items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
      if (!fresh.length) {
        warnings.push('后续页没有新的有效书目，已停止分页，保留已取得的条目。');
        break;
      }
      items.push(...fresh);
      hashes.push(next.sha256 || hash(next.text));
      pages++;
      if (nextParsed.items.length !== data.book_list.length)
        warnings.push('部分分页书目缺少有效标题或链接，已跳过。');
      if (data.book_list.length < 10) break;
    } catch {
      warnings.push('番茄后续公开页未能可靠读取，当前是部分结果；可稍后刷新重试。');
      break;
    }
  }
  const names = [...new Set(items.map((item) => item.category).filter(Boolean))];
  warnings.unshift(
    '番茄' +
      (names.length === 1 ? names[0] + '分榜' : '当前公开分榜') +
      '：已读取公开前' +
      pages +
      '页，共' +
      items.length +
      '条（来源标示该分榜共' +
      total +
      '条）；最多读取官网公开展示的前3页，不代表全站总榜或全部分类。'
  );
  return {
    parsed: { ...parsed, items: items.slice(0, desired), warnings, ...withCoverage(items) },
    response: { ...response, sha256: hash(JSON.stringify(hashes)) }
  };
}

module.exports = { extendFanqieBoard };
