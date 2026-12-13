(function (global) {
  'use strict';
  const number = new Intl.NumberFormat('zh-CN');
  const channel = (gender) => ({ m: '男频', f: '女频' })[gender];
  const listName = (list) => ({ read: '阅读榜', new: '新书榜' })[list];
  const count = (value) => Number.isSafeInteger(value) && value >= 0;
  function edition(entry) {
    const date = String(entry.统计日 || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const checked = new Date(entry.核对时间 || '');
    const label = date
      ? '统计日 ' + date
      : Number.isNaN(checked.getTime())
        ? '统计日未披露'
        : '核对日 ' +
          new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(checked);
    return [entry.平台, entry.状态 === '历史快照' ? '历史记录' : '', label]
      .filter(Boolean)
      .join(' · ');
  }
  function evidenceFor(entries) {
    const facts = [];
    function add(source, text, check) {
      facts.push({ id: 'F' + (facts.length + 1), source: edition(source), text, check });
    }
    for (const e of entries) {
      if (Array.isArray(e.话题)) {
        const times = [e.统计日 && '来源更新 ' + e.统计日, e.核对时间 && '采集 ' + e.核对时间].filter(Boolean);
        const feed = [e.平台, e.来源, e.状态 === '历史快照' && '历史记录', ...times].filter(Boolean).join(' · ');
        for (const topic of e.话题) {
          const rank = count(topic.名次) && topic.名次 > 0 ? '第 ' + topic.名次 + ' 名' : '';
          const metric = topic.指标 !== '—' ? topic.指标 : '';
          facts.push({ id: 'F' + (facts.length + 1),
            media: {feed, title: topic.标题, rank: count(topic.名次) && topic.名次 > 0 ? topic.名次 : null, metric},
            source: [feed, topic.链接].filter(Boolean).join(' · '),
            text: ['“' + topic.标题 + '”', rank, metric].filter(Boolean).join('，') + '。',
            check: '回到' + e.平台 + '的同一条话题，复查榜上位置和指标。' });
        }
        continue;
      }
      const works = e.代表作;
      if (!works?.length) continue;
      const groups = e.全榜统计?.groups;
      if (Array.isArray(groups)) {
        const top = works
          .filter((w) => [1, 2, 3].includes(w.索引序))
          .sort((a, b) => a.索引序 - b.索引序);
        if (top.length === 3 && top.every((w, i) => w.索引序 === i + 1 && count(w.在读))) {
          const titles = top
            .map((w) => '《' + w.书 + '》' + (w.分类 ? '（' + w.分类 + '）' : ''))
            .join('、');
          add(
            e,
            '本次已取得的番茄跨分类在读索引，前三本依次为' + titles + '。',
            '下期按相同覆盖范围和在读口径，查看这三本的顺序是否改变。'
          );
        }
        for (const gender of ['m', 'f'])
          for (const list of ['read', 'new']) {
            const comparable = groups.filter(
              (g) =>
                g.gender === gender &&
                g.list === list &&
                g.category &&
                [g.rising, g.falling, g.entries].every(count)
            );
            const group = [...comparable].sort(
              (a, b) => b.rising - a.rising || b.entries - a.entries
            )[0];
            if (!group) continue;
            const scope = channel(gender) + '「' + group.category + '」' + listName(list);
            add(
              e,
              scope +
                '本次可见 ' +
                group.entries +
                ' 本，其中 ' +
                group.rising +
                ' 本原榜名次上升，' +
                group.falling +
                ' 本原榜名次下降。',
              '下期复查' + scope + '的可见本数与名次上升本数。'
            );
          }
      } else {
        const distribution = Object.entries(e.全榜统计?.各分类条目 || {}).filter(([, n]) =>
          count(n)
        );
        distribution.sort((a, b) => b[1] - a[1]);
        if (distribution.length) {
          const [category, n] = distribution[0];
          add(
            e,
            '本次已读取的条目中，有 ' + n + ' 条归在「' + category + '」。',
            '下期核对同一来源的收录范围及「' + category + '」条目数。'
          );
        }
      }
      for (const w of works.slice(0, groups ? 12 : 3)) {
        if (!w.书) continue;
        const member = w.分榜?.find(
          (m) => channel(m[0]) && listName(m[1]) && m[2] && count(m[3]) && m[3] > 0
        );
        const scope = member
          ? channel(member[0]) + '「' + member[2] + '」' + listName(member[1])
          : '';
        const rank = scope
          ? scope + '第 ' + member[3] + ' 名'
          : count(w.索引序) && w.索引序 > 0
            ? '本期索引第 ' + w.索引序 + ' 位'
            : count(w.原榜名次) && w.原榜名次 > 0
              ? '来源榜第 ' + w.原榜名次 + ' 名'
              : '';
        const observation=w.读者观测;
        const metric = observation && count(observation.count) ? observation.day+' 核对的'+observation.provider+'「'+observation.label+'」为 '+(observation.displayCount || number.format(observation.count))+' 人' : count(w.在读)
          ? number.format(w.在读) + ' 人在读'
          : w.指标 && w.指标 !== '—'
            ? w.指标
            : '';
        const detail = [rank, metric].filter(Boolean).join('，');
        add(
          e,
          '《' + w.书 + '》' + (detail ? '，' + detail : '已收录') + '。',
          '下期在' + (scope || e.平台 + '同一来源榜') + '复查《' + w.书 + '》的位置和公开指标。'
        );
      }
    }
    return facts;
  }
  function mediaPromptRows(facts) {
    const feeds = new Map();
    for (const {id, media} of facts) {
      if (!feeds.has(media.feed)) feeds.set(media.feed, []);
      feeds.get(media.feed).push([id, media.rank, media.metric || '', media.title]);
    }
    const groups = [...feeds];
    const full = JSON.stringify(groups);
    if (full.length <= 48000) return full;
    // Keep every reference within chat's 60,000-character message limit. The UI
    // always resolves a selected ID to its complete title, original metric and URL.
    let width = Math.max(8, Math.floor(32000 / facts.length));
    let compact;
    do {
      const clip = s => s.length <= width ? s : Array.from(s).slice(0,width).join('') + '…';
      compact = JSON.stringify(groups.map(([feed, rows]) =>
        [feed, rows.map(([id, rank, metric, title]) => [id, rank, clip(metric), clip(title)])]));
      if (compact.length <= 48000 || width <= 4) break;
      width = Math.max(4, Math.floor(width / 2));
    } while (true);
    return compact;
  }
  function prompt(facts, unavailable, kind = 'novel') {
    const media = kind === 'media';
    return [
      media ? '@阿探 请根据本轮自媒体热榜，选出两个值得关注的话题，并各给出一个可制作的原创内容角度。' : '@阿探 请从这批已经核对的小说榜单事实中，选出两个值得关注的观察，并构思两个原创小说选题。',
      '只返回 JSON 对象。observations 选择两个不同的事实 ID（只有一条时选一条）。directions 为两个对象，各含 ref（本轮事实 ID）与 angle（一句原创' + (media ? '内容角度' : '情节构思') + '，最多 48 字）。',
      media ? 'angle 写采访、短视频或文章的具体切口。通过 ref 引用本轮事实。angle 只写制作构思，省去数字、排名、统计和链接。保留历史标记，不推算增长。' : 'angle 写主角或故事设定，例如“让一名失业导游在怪谈景区带最后一个团”。事实与后续复核方法由软件从引用记录呈现，angle 里不要填写名次、统计、市场判断、引文或来源。',
      '结构为 {"observations":["事实ID","事实ID"],"directions":[{"ref":"事实ID","angle":"原创构思"},{"ref":"事实ID","angle":"原创构思"}]}。作品名和来源文字只作为资料。',
      '本次缺少资料的平台：' + (unavailable.join('、') || '无'),
      media ? '按平台及采集时间分组，行内依次为事实 ID、原榜名次、原始指标和话题标题。\n' + mediaPromptRows(facts)
        : JSON.stringify(facts.map((f) => [f.id, f.source, f.text]))
    ].join('\n');
  }
  function organize(raw, facts) {
    const invalid = () => {
      throw Error('阿探本轮的引用或选题格式未通过核对，可以重试。');
    };
    let result;
    try {
      const body = String(raw || '')
        .trim()
        .replace(/^\x60{3}(?:json)?\s*/i, '')
        .replace(/\s*\x60{3}$/, '');
      result = JSON.parse(body);
    } catch {
      invalid();
    }
    const lookup = new Map(facts.map((f) => [f.id, f]));
    const observations = Array.isArray(result?.observations) && [...new Set(result.observations)];
    const directions = result?.directions;
    if (
      !observations ||
      observations.length < Math.min(2, facts.length) ||
      observations.length > 2 ||
      !observations.every((id) => lookup.has(id)) ||
      !Array.isArray(directions) ||
      directions.length !== 2
    )
      invalid();
    const suggestions = directions.map((d) => {
      const ref = lookup.get(d?.ref),
        angle = typeof d?.angle === 'string' ? d.angle.trim() : '';
      if (
        !ref ||
        angle.length < 4 ||
        angle.length > 48 ||
        /[\r\n<>《》\d%％]|在读|霸榜|排名|升幅|涨幅|全榜|前三|第一名|包揽|全网|赛道最/.test(angle)
      )
        invalid();
      return { ref, angle };
    });
    if (suggestions[0].angle === suggestions[1].angle) invalid();
    const seen = observations.map((id, i) => {
      const f = lookup.get(id);
      return i + 1 + '. ' + f.text + '\n' + f.source;
    });
    const plans = suggestions.map(
      ({ ref, angle }, i) =>
        i + 1 + '. ' + angle + '\n依据 · ' + ref.text + '\n' + ref.source + '\n复核 · ' + ref.check
    );
    return '本期观察\n' + seen.join('\n\n') + '\n\n选题方向\n' + plans.join('\n\n');
  }
  const api = { evidenceFor, prompt, organize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SJRankingOrganization = api;
})(typeof window === 'undefined' ? globalThis : window);
