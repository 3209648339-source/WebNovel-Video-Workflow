'use strict';

const {
  STAGES,
  evidenceId,
  evidenceMetricLabels,
  modelMessages,
  shortBodyTargetWords,
  usableEvidence
} = require('./assistant-market-recommendation.cjs');

function topicInput(intent) {
  const request = [intent.request, intent.subject ? '已明确的题材与要求：' + intent.subject : '']
    .filter(Boolean)
    .join('\n')
    .slice(0, 6000);
  const mode = intent.kind === 'long' ? 'long' : 'short';
  const words =
    mode === 'short'
      ? (shortBodyTargetWords(intent.request) ?? shortBodyTargetWords(intent.subject))
      : undefined;
  return {
    mode,
    count: 7,
    lengthPreference: words ? (words <= 15000 ? 'short' : 'medium') : 'all',
    request,
    ...(words ? { bodyTargetWords: words } : {})
  };
}

function topicEvidence(report, intent, provider) {
  const { included } = modelMessages(provider, intent, report);
  const limits = { novel: 16, media: 10, web: 10 };
  const coverage = {};
  const items = [];
  for (const stage of report.stages) {
    const sources = new Map(stage.sources.map((source) => [source.id, source]));
    const available = stage.items.flatMap((item, index) => {
      if (!usableEvidence(stage.stage, item) || !item.title?.trim()) return [];
      return [{ item, id: evidenceId(stage.stage, index) }];
    });
    // Keep the request-relevant rows first, then take one comparable row per
    // board before filling the rest of the stage allowance from this report.
    const boards = new Set();
    const leading = available.filter(({ item }) => {
      const board = item.boardId || item.sourceId || stage.stage;
      if (boards.has(board)) return false;
      boards.add(board);
      return true;
    });
    const ordered = [...available.filter(({ id }) => included.has(id)), ...leading, ...available];
    const seen = new Set();
    const selected = ordered
      .filter(({ id }) => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .slice(0, limits[stage.stage]);
    coverage[STAGES[stage.stage]] = {
      status: stage.status,
      read: stage.count,
      available: available.length,
      selected: selected.length
    };
    for (const { item, id } of selected) {
      const source = sources.get(item.boardId);
      const metrics = evidenceMetricLabels(item.metrics, 5);
      items.push({
        id,
        title: item.title.trim().slice(0, 500),
        sourceName: (
          item.sourceName ||
          source?.sourceName ||
          source?.name ||
          STAGES[stage.stage]
        ).slice(0, 300),
        sourceUrl: item.url || '',
        fetchedAt: report.collectedAt || '',
        excerpt: [item.category, item.excerpt].filter(Boolean).join(' · ').slice(0, 500),
        contentKind: item.contentKind || 'metadata',
        ...(Number.isInteger(item.rank) && item.rank > 0 ? { rank: item.rank } : {}),
        ...(metrics.length ? { metrics: { observed: metrics } } : {}),
        ...(source?.sourceUpdatedAt ? { sourceUpdatedAt: source.sourceUpdatedAt } : {}),
        warnings: [
          item.timestampLabel,
          item.sourceDataAt ? `来源数据日：${item.sourceDataAt}` : '',
          item.publishedAt ? `内容发布时间：${item.publishedAt}` : '',
          ...(source?.warnings || []).slice(0, 1)
        ]
          .filter(Boolean)
          .map((warning) => String(warning).slice(0, 500))
      });
    }
  }
  return {
    items,
    coverage,
    warnings: [
      `阿探市场调查（${report.date}，北京时间），仅选取本轮具有实际条目的材料。`,
      ...Object.entries(coverage)
        .filter(([, value]) => value.status === 'partial')
        .map(([name]) => name + '有来源覆盖缺口，详情可在原会话的市场调研查看。')
    ]
  };
}

module.exports = { topicEvidence, topicInput };
