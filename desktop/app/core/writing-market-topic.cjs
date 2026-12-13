'use strict';

const { STAGES, usableEvidence, evidenceId } = require('./assistant-market-recommendation.cjs');

// Topic jobs retain cited rows. Supplement them from the exact source archive.
function archivedResearch(assistant, job) {
  const run = assistant.chats.runs.find((row) =>
    row.id === job.marketRunId && assistant.ownsRun(row));
  if (!run?.marketEvidenceArchive) return [];
  const report = assistant.readMarketEvidence(run);
  return report.stages.flatMap(({ stage, items, sources = [] }) =>
    items.flatMap((item, index) => usableEvidence(stage, item) && item.title ? [{
      id: evidenceId(stage, index), title: item.title, sourceName: item.sourceName || STAGES[stage],
      fetchedAt: report.collectedAt, freshness: item.freshness, sourceUrl: item.url || '',
      excerpt: [item.category, item.excerpt].filter(Boolean).join(' · ').slice(0, 500),
      sourceUpdatedAt: sources.find((source) => source.id === item.boardId)?.sourceUpdatedAt || null,
      ...(item.rank ? { rank: item.rank } : {})
    }] : []).slice(0, 3));
}

function marketBrief(assistant, job, candidate) {
  const {
    id,
    title,
    seed,
    length,
    rationale,
    evidence,
    evidenceIds,
    executionCard,
    spiritualKernel,
    categories,
    tags
  } = candidate;
  let samples;
  let archiveUnavailable = false;
  if (job.marketRunId) {
    try {
      samples = archivedResearch(assistant, job);
      archiveUnavailable = !samples.length;
    } catch {
      archiveUnavailable = true;
    }
  }
  return {
    jobId: job.id, candidateId: id, origin: job.origin, marketRunId: job.marketRunId || null,
    topicCompletedAt: job.finishedAt, title, seed, length, rationale, evidenceIds,
    ...(executionCard ? { executionCard } : {}),
    ...(spiritualKernel ? { spiritualKernel } : {}),
    ...(Array.isArray(categories) && categories.length ? { categories } : {}),
    ...(Array.isArray(tags) && tags.length ? { tags } : {}),
    citedEvidence: evidence, researchSamples: samples?.length ? samples : job.evidence.items.filter((row) => !row.stale).slice(0, 9),
    coverage: job.evidence.coverage || {}, warnings: job.evidence.warnings || [],
    ...(archiveUnavailable ? { archiveNote: '原调研明细未能读取，仅使用选题批次中已保存的材料。' } : {})
  };
}

module.exports = { marketBrief };
