(function (global) {
  'use strict';

  const ns = 'http://www.w3.org/2000/svg';
  const metricName={heat:'昨日热度',readers:'在读',rank:'分榜名次',points:'作品积分',popularity:'人气值',monthlyVotes:'本月月票',dailyVotes:'本日月票',
    dailyChange:'日涨跌',dailyChangePercent:'日涨跌幅',weeklyClicks:'周点击',weeklyRewards:'周打赏',weeklyVotes:'周推荐票',words:'总字数',published:'日更',publishedWords:'日更'};
  let plotSequence = 0;
  const make = (tag, attrs, text) => {
    const el = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
    if (text != null) el.textContent = text;
    return el;
  };
  function compact(n) {
    if (n >= 100000000) return +(n / 100000000).toFixed(2) + '亿';
    if (n >= 10000) return +(n / 10000).toFixed(2) + '万';
    return n.toLocaleString('zh-CN');
  }
  function percentText(value) {
    const small=value!==0 && Math.abs(value)<0.01;
    return value.toLocaleString('zh-CN',small?{maximumSignificantDigits:2}:{maximumFractionDigits:2})+'%';
  }
  function niceStep(raw, integer) {
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
    const multiples = integer ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
    return Math.max(1, multiples.find((m) => m * magnitude >= raw) * magnitude);
  }

  function create({ onPreview, onPick, onStep, bridgeGaps = true, breakOnWeek = false }) {
    const gapPattern = 'fanqie-rank-gap-' + ++plotSequence;
    let rows = [],
      metric = 'readers',
      updateMetric = 'published';
    let series;
    let left, right, plotWidth, readerY, barY, bottom, rankBand, updateBase;
    let activeDay, pinnedDay, tipOwner;
    const instant = (el, name, value) => el.setAttribute(name, String(value));
    const full = (n) => n.toLocaleString('zh-CN');
    const x = (i) => left + ((right - left) * i) / Math.max(1, rows.length - 1);

    function frame(kind, name) {
      const box = document.createElement('div');
      box.className = 'dossier-chart-frame';
      const svg = make('svg', {
        'data-plot': kind,
        role: 'slider',
        tabindex: 0,
        'aria-label': name,
        'aria-orientation': 'horizontal',
        'aria-valuemin': 1
      });
      const tip = document.createElement('div');
      tip.className = 'dossier-chart-tip';
      tip.hidden = true;
      tip.setAttribute('aria-hidden', 'true');
      const drawing = make('g', { 'aria-hidden': true });
      const hitLayer = make('g', { 'aria-hidden': true });
      svg.append(drawing, hitLayer);
      box.append(svg, tip);
      // Each column owns its complete calendar day, including a day with no measurement.
      const dayAt = (event) => event.target.closest?.('[data-day]')?.getAttribute('data-day');
      svg.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'touch') return;
        const day = dayAt(event);
        onPreview(day || null, day ? kind : null);
      });
      svg.addEventListener('pointerleave', () => onPreview(null, null));
      svg.addEventListener('click', (event) => {
        const day = dayAt(event);
        if (day) {
          svg.focus({ preventScroll: true });
          onPick(day, kind);
        }
      });
      svg.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key))
          return;
        event.preventDefault();
        onStep(event.key, kind);
      });
      return { box, svg, tip, drawing, hitLayer };
    }
    const trend = frame('trend', '榜单走势，选择观测日');
    const updates = frame('updates', '每日更新，选择观测日');
    const axes = (s, x, y, value, anchor = 'end') =>
      s.append(make('text', { x, y, 'text-anchor': anchor, class: 'dossier-axis' }, value));
    const grid = (s, y) =>
      s.append(make('line', { x1: left, x2: right, y1: y, y2: y, class: 'dossier-grid' }));
    function dates(svg, y) {
      const capacity = Math.max(2, Math.floor((right - left) / 66) + 1);
      const n = Math.min(rows.length, rows.length === 7 ? 7 : 5, capacity);
      for (let k = 0; k < n; k++) {
        const i = Math.round((k * (rows.length - 1)) / Math.max(1, n - 1));
        axes(svg, x(i), y, rows[i].day.slice(5), 'middle');
      }
    }
    function hits(frame, height) {
      const space = (right - left) / Math.max(1, rows.length - 1);
      const group = frame.hitLayer;
      // Keep the target of an in-progress click or touch mounted while a measurement arrives.
      if (
        group.childElementCount !== rows.length ||
        group.firstElementChild?.dataset.day !== rows[0]?.day
      ) {
        group.replaceChildren(
          ...rows.map((p) => make('rect', { y: 0, class: 'trend-hit', 'data-day': p.day }))
        );
      }
      rows.forEach((p, i) => {
        const start = i ? x(i) - space / 2 : left - Math.min(14, space / 2);
        const end = i === rows.length - 1 ? right + Math.min(14, space / 2) : x(i) + space / 2;
        const hit = group.children[i];
        instant(hit, 'x', start);
        instant(hit, 'width', end - start);
        instant(hit, 'height', height);
      });
    }
    function guide(svg, y2) {
      const line = make('line', { y1: 8, y2, class: 'dossier-cursor', 'aria-hidden': true });
      svg.append(line);
      return line;
    }
    function edgeLabel(svg, p, i, y, value) {
      if (i !== rows.length - 1) return;
      const label = make(
        'text',
        { x: right + 9, y: y + 4, class: 'dossier-edge-label', 'data-day': p.day },
        value
      );
      svg.append(label);
    }
    function drawTrend() {
      const svg = trend.drawing,
        rank = metric === 'rank';
      const samples = rows.map((p, i) => ({ p, i })).filter(({ p }) => p[metric] != null);
      const vals = samples.flatMap(({ p }) => {
        const reading=series?.readings.get(p.day);
        return reading?.low<reading?.high?[p[metric],reading.low,reading.high]:[p[metric]];
      });
      const signedMetric=metric==='dailyChange' || metric==='dailyChangePercent';
      const percent=metric==='dailyChangePercent';
      const labelValue=value=>percent?percentText(value):compact(value);
      const min = vals.length ? Math.min(...vals,...(signedMetric?[0]:[])) : 0,
        max = vals.length ? Math.max(...vals,...(signedMetric?[0]:[])) : 0;
      const flat = vals.length > 0 && min === max,
        top = 17;
      bottom = flat ? 73 : 153;
      rankBand = metric==='readers' ? bottom + 20 : null;
      const endY = rankBand===null ? bottom : rankBand + 12;
      const height = endY + 29;
      instant(trend.svg, 'viewBox', '0 0 ' + plotWidth + ' ' + height);
      svg.replaceChildren();
      const scale=percent && max-min<1 && max>min ? 10**(-Math.floor(Math.log10(max-min))+1) : 1;
      const step = niceStep((max - min) * scale / 3, rank)/scale;
      const lo = signedMetric ? Math.floor(min/step)*step : Math.max(rank ? 1 : 0, Math.floor(min / step) * step);
      const hi = lo + Math.max(1, Math.ceil((max - lo) / step)) * step;
      readerY = (v) =>
        flat
          ? (top + bottom) / 2
          : rank
            ? top + ((v - lo) / (hi - lo)) * (bottom - top)
            : bottom - ((v - lo) / (hi - lo)) * (bottom - top);
      if (vals.length) {
        const ticks = flat
          ? [min]
          : Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, k) => lo + k * step);
        for (const value of ticks) {
          grid(svg, readerY(value));
          axes(svg, left - 8, readerY(value) + 4, rank ? '#' + value : series && !flat && step<100 ? full(value) : labelValue(value));
        }
        let run = [];
        const flush = () => {
          if (run.length > 1) {
            const path = run
              .map(({ i, p }, k) => (k ? 'L' : 'M') + x(i) + ',' + readerY(p[metric]))
              .join(' ');
            if (!rank && !flat && !signedMetric)
              svg.append(
                make('path', {
                  d:
                    path +
                    ' L' +
                    x(run.at(-1).i) +
                    ',' +
                    bottom +
                    ' L' +
                    x(run[0].i) +
                    ',' +
                    bottom +
                    ' Z',
                  class: 'dossier-area'
                })
              );
            svg.append(make('path', { d: path, class: 'dossier-series' }));
          }
          run = [];
        };
        for (const record of samples) {
          if (run.length) {
            const before = run.at(-1);
            const phase=series?.withDaily && [before,record].map(r=>Boolean(series.readings.get(r.p.day)?.periodStart));
            const bothClosed=phase && phase.every(Boolean), betweenKinds=phase && phase[0]!==phase[1];
            const skipped = record.i !== before.i + (bothClosed?7:series?.interval || 1);
            const newWeek = (!series || phase && !phase.some(Boolean)) && breakOnWeek && Math.floor((Date.parse(record.p.day)/86400000+3)/7) !== Math.floor((Date.parse(before.p.day)/86400000+3)/7);
            if (skipped || newWeek || betweenKinds) flush();
            if((skipped || betweenKinds) && !signedMetric && bridgeGaps && !newWeek && (!rank || !rows.slice(before.i+1, record.i).some(p=>p.state==='outside'))) svg.append(
              make('line', {
                x1: x(before.i),
                y1: readerY(before.p[metric]),
                x2: x(record.i),
                y2: readerY(record.p[metric]),
                class: 'dossier-gap-bridge',
                'data-from': before.p.day,
                'data-to': record.p.day
              })
            );
          }
          run.push(record);
        }
        flush();
        for (const { p, i } of samples) {
          const reading=series?.readings.get(p.day);
          if(reading?.low<reading?.high){
            const pos=x(i),low=readerY(reading.low),high=readerY(reading.high);
            svg.append(make('path',{class:'dossier-day-range','data-day':p.day,
              d:'M'+(pos-3)+','+low+'h6 M'+pos+','+low+'V'+high+' M'+(pos-3)+','+high+'h6'}));
          }
          svg.append(
            make('circle', {
              cx: x(i),
              cy: readerY(p[metric]),
              r: rows.length > 30 && samples.length > 15 ? 1.9 : 3.3,
              class: 'dossier-dot',
              'data-day': p.day,
              ...(series?.withDaily && {'data-basis':reading?.periodStart?'week-end':'observed-day'})
            })
          );
        }
        const { p, i } = samples.at(-1);
        edgeLabel(
          svg,
          p,
          i,
          readerY(p[metric]),
          (rank ? '#' : (series?series.readings.get(p.day)?.rounded:metric==='readers'?p.rounded:metric==='words'?p.wordsEstimated:p.metricRounded) ? '≈' : '') + (rank ? p.rank : labelValue(p[metric]))
        );
      } else {
        axes(
          svg,
          (left + right) / 2,
          (top + bottom) / 2,
          '此区间暂无' + (series?.label || metricName[metric] || '指标') + '观测',
          'middle'
        );
      }
      if (rankBand!==null) {
        axes(svg, left - 8, rankBand + 10, '名次');
        const defs = make('defs', {});
        const pattern = make('pattern', {
          id: gapPattern,
          patternUnits: 'userSpaceOnUse',
          width: 6,
          height: 6
        });
        pattern.append(
          make('rect', { width: 6, height: 6, class: 'dossier-gap-background' }),
          make('path', { d: 'M-2,2 L2,-2 M0,6 L6,0 M4,8 L8,4', class: 'dossier-gap-hatch' })
        );
        defs.append(pattern);
        svg.append(defs);
        const spans = [];
        rows.forEach((p, i) => {
          const tier =
            p.rank == null
              ? 'gap'
              : p.rank === 1
                ? 'first'
                : p.rank <= 3
                  ? 'top3'
                  : p.rank <= 10
                    ? 'top10'
                    : p.rank <= 30
                      ? 'top30'
                      : 'other';
          const last = spans.at(-1);
          if (last?.tier === tier) last.end = i;
          else spans.push({ tier, start: i, end: i });
        });
        const half = (right - left) / Math.max(1, rows.length - 1) / 2;
        for (const s of spans) {
          const x1 = Math.max(left, x(s.start) - half),
            x2 = Math.min(right, x(s.end) + half);
          const band = make('rect', {
            x: x1,
            y: rankBand,
            width: Math.max(1, x2 - x1),
            height: 12,
            class: 'dossier-rank-band tier-' + s.tier
          });
          if (s.tier === 'gap' && s.start > 0 && s.end < rows.length - 1) {
            band.style.fill = 'url(#' + gapPattern + ')';
            band.dataset.from = rows[s.start - 1].day;
            band.dataset.to = rows[s.end + 1].day;
          }
          svg.append(band);
          if (s.tier !== 'gap' && x2 - x1 > 55) {
            const ranks = rows.slice(s.start, s.end + 1).map((p) => p.rank);
            const low = Math.min(...ranks),
              high = Math.max(...ranks);
            const label = low === high ? '#' + low : '#' + low + '–' + high;
            svg.append(
              make('text', { x: x1 + 4, y: rankBand + 10, class: 'dossier-band-label' }, label)
            );
          }
        }
        const ranked = rows.filter((p) => p.rank != null).at(-1);
        if (ranked) edgeLabel(svg, ranked, rows.indexOf(ranked), rankBand + 5, '#' + ranked.rank);
      }
      dates(svg, height - 5);
      trend.line = guide(svg, endY);
      trend.marker = make('circle', { r: 4.7, class: 'dossier-active-point', 'aria-hidden': true });
      svg.append(trend.marker);
      hits(trend, height);
    }
    function drawUpdates() {
      const svg = updates.drawing,
        words = updateMetric === 'publishedWords';
      const measured = rows.filter((p) => p[updateMetric] != null);
      const max = Math.max(0, ...measured.map((p) => p[updateMetric]));
      const step = niceStep(max / 2, true),
        ceiling = Math.max(1, Math.ceil(max / step) * step);
      const top = 10;
      updateBase = 67;
      barY = (n) => updateBase - (n / ceiling) * (updateBase - top);
      svg.replaceChildren();
      instant(updates.svg, 'viewBox', '0 0 ' + plotWidth + ' 96');
      const width = Math.min(24, ((right - left) / rows.length) * 0.63);
      const axisX = left - width / 2 - 5;
      grid(svg, updateBase);
      axes(svg, axisX, updateBase + 4, '0');
      if (measured.length) {
        grid(svg, top);
        axes(svg, axisX, top + 4, compact(ceiling));
      }
      rows.forEach((p, i) => {
        const value = p[updateMetric];
        if (value == null) {
          svg.append(
            make('line', {
              x1: x(i) - Math.min(3, width / 2),
              x2: x(i) + Math.min(3, width / 2),
              y1: updateBase + 3,
              y2: updateBase + 3,
              class: 'dossier-missing-mark'
            })
          );
          return;
        }
        const y = barY(value);
        svg.append(
          make('rect', {
            x: x(i) - width / 2,
            y: value === 0 ? updateBase - 1 : y,
            width,
            height: value === 0 ? 1 : updateBase - y,
            rx: Math.min(2, width / 3),
            class: 'dossier-bar',
            'data-day': p.day
          })
        );
      });
      if (!measured.length)
        axes(svg, (left + right) / 2, 38, words ? '暂无已核实字数' : '暂无更新记录', 'middle');
      dates(svg, 90);
      updates.line = guide(svg, updateBase);
      updates.marker = make('circle', { r: 3.9, class: 'dossier-active-bar', 'aria-hidden': true });
      svg.append(updates.marker);
      hits(updates, 96);
    }
    function mark(day, selected, owner) {
      activeDay = day;
      pinnedDay = selected;
      tipOwner = owner;
      const i = rows.findIndex((p) => p.day === day),
        j = rows.findIndex((p) => p.day === selected);
      if (i < 0 || !trend.marker) return;
      const p = rows[i],
        pinned = rows[Math.max(0, j)],
        px = x(i);
      for (const [f, key] of [
        [trend, metric],
        [updates, updateMetric]
      ]) {
        if (!key) continue;
        const text = (r) => {
          const v = r[key];
          if (v == null) {
            if (f === trend) return !series && r.state==='outside'?'未列前 50':'当天缺测';
            return key === 'publishedWords' && r.published != null ? '字数待核实' : '无此项记录';
          }
          if (f === trend && series) {
            const reading=series.readings.get(r.day);
            return (reading?.rounded?'约 ':'') + full(v) + series.unit +
              (reading?.low<reading?.high?'，当日实测 '+full(reading.low)+' 至 '+full(reading.high)+series.unit:'');
          }
          if(key==='dailyChange' || key==='dailyChangePercent')return (v>0?'+':'')+(key==='dailyChangePercent'?percentText(v):v.toLocaleString('zh-CN'));
          return key === 'rank'
            ? '第 ' + v + ' 名'
            : key==='heat'?(r.heatDisplay || '—')+' 热度':((key === 'readers' ? r.rounded : key==='words'?r.wordsEstimated:key==='monthlyVotes' && r.metricRounded) ? '约 ' : '') +
                full(v) +
                (key === 'readers' ? ' 人' : key === 'published' ? ' 章' : key==='points'?' 分':key==='popularity'?'':key==='weeklyClicks'?' 次':key==='weeklyRewards'?' 点':key.endsWith('Votes')?' 票':' 字');
        };
        const label=(f === trend && series?.label) || metricName[key];
        instant(f.line, 'x1', px);
        instant(f.line, 'x2', px);
        instant(f.marker, 'visibility', p[key] == null ? 'hidden' : 'visible');
        if (p[key] != null) {
          instant(f.marker, 'cx', px);
          instant(f.marker, 'cy', f === trend ? readerY(p[key]) : barY(p[key]));
        }
        instant(f.svg, 'aria-valuenow', Math.max(1, j + 1));
        instant(f.svg, 'aria-valuetext', pinned.day + '，' + label + ' ' + text(pinned));
        const visible = owner === f.svg.dataset.plot;
        f.tip.hidden = !visible;
        if (visible) {
          const rankText =
            key === 'readers' ? (p.rank == null ? ' · 名次缺测' : ' · 第 ' + p.rank + ' 名') : '';
          f.tip.textContent = day.slice(5) + '　' + label + ' ' + text(p) + rankText;
          const boxWidth = f.box.clientWidth,
            tipWidth = f.tip.offsetWidth;
          const beside = (px / plotWidth) * boxWidth + (i < rows.length / 2 ? 5 : -tipWidth - 5);
          f.tip.style.left = Math.max(2, Math.min(boxWidth - tipWidth - 2, beside)) + 'px';
        }
      }
    }
    function render(points, main, secondary, width, evidence) {
      rows = points;
      metric = main;
      updateMetric = secondary;
      series = evidence;
      plotWidth = Math.max(230, Math.round(width || 650));
      left = plotWidth < 440 ? 48 : 60;
      right = plotWidth - (plotWidth < 440 ? 58 : 76);
      for (const f of [trend, updates]) instant(f.svg, 'aria-valuemax', rows.length);
      drawTrend();
      if (secondary) drawUpdates();
      mark(activeDay || rows.at(-1)?.day, pinnedDay || rows.at(-1)?.day, tipOwner);
    }
    return { trend: trend.box, updates: updates.box, render, mark };
  }
  global.SJFanqieTrendPlot = { create, percentText };
})(window);
