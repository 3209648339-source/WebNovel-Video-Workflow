'use strict';

const { addressedMember } = require('./assistant-team.cjs');

const number = /^(?:第\s*)?([1-8一二三四五六七八])\s*(?:个|套|项|号|篇)?(?:方案|选题|方向)?$/u;
const select =
  /^(?:(?:我(?:就|想)?|那就|就)?(?:选择|选定|选中|改选|选|要|采用|用|决定写|决定用|想写|要写|写)|定为|换成)\s*/u;
const proceed =
  /^(?:(?:请|就|现在|直接|让墨生|交给墨生|麻烦你|帮我)\s*)*(?:(?:开始(?:进行)?|进行|进入|继续|执行)下一步|(?:开始|继续|直接)?(?:动笔|写作|开写|写(?:正文|这篇|这部短篇))|开始(?:写|创作)|重试(?:写作)?)(?:吧)?$/u;

function requestParts(text) {
  const body = (addressedMember(String(text))?.body ?? String(text)).trim().normalize('NFKC');
  if (
    !body ||
    body.length > 2000 ||
    /[\n\r?？]|(?:先别|先不|暂不|先等等|想了解|如果|假如|是否|还是|怎么样|为什么|如何|可以吗)|(?:不想|不许|不要|不用|别)(?:再|先|现在|立即|直接)?(?:写|开始|开写|选|启动|执行|动笔)/u.test(
      body.replace(/《[^》\n]+》/gu, '《书名》')
    )
  )
    return null;
  const clean = body.replace(/[。！!]+$/u, '').trim();
  const match = /^((?:《[^》\n]+》|[^《，,。])+)(?:[，,。]\s*(.+))?$/u.exec(clean);
  return match && { head: match[1].trim(), tail: match[2]?.trim() || '' };
}

function selection(text, candidates) {
  const parts = requestParts(text);
  if (!parts) return null;
  if (proceed.test(parts.head)) return { proceed: true, requirement: parts.tail };
  const choice = parts.head
    .replace(select, '')
    .replace(/(?:吧|好了)$/u, '')
    .trim();
  const ordinal = number.exec(choice);
  let candidate;
  if (ordinal) {
    const n = Number(ordinal[1]) || '零一二三四五六七八'.indexOf(ordinal[1]);
    candidate = candidates[n - 1];
  } else {
    const title = choice.replace(/^《([^》]+)》$/u, '$1');
    const matches = candidates.filter((entry) => entry.title.normalize('NFKC') === title);
    if (matches.length === 1) candidate = matches[0];
  }
  if (
    !candidate ||
    /(?:或者|还是|先聊|只聊|再看看|比较|暂缓|稍后|先讨论|先分析|先别|不写|哪个|先记下|先记住|先收藏|只记|先保存|先看看)/u.test(
      parts.tail
    )
  )
    return null;
  return { candidate, requirement: parts.tail && !proceed.test(parts.tail) ? parts.tail : '' };
}

// Find the actual saved recommendation in this conversation. A title in a model reply
// or a matching title from another account is never sufficient to start a writing job.
function marketWritingContext(service, run, message) {
  const parts = requestParts(message);
  if (!parts || !run.sessionKey) return null;
  const messages = service.chatMessages(run);
  const current = messages.findIndex((m) => run.id && m.runId === run.id);
  const prior = current === -1 ? messages : messages.slice(0, current);
  const byId = new Map(
    service.chats.runs
      .filter((r) => r.accountId === run.accountId && service.chatSessionKey(r) === run.sessionKey)
      .map((r) => [r.id, r])
  );
  const start = prior.findLastIndex(
    (m) => m.role === 'assistant' && byId.get(m.runId)?.marketRecommendation
  );
  if (start < 0) return null;
  const source = byId.get(prior[start].runId);
  const jobId = source.marketReview?.topicJobId;
  if (!jobId || source.status !== 'complete' || source.marketReview.mode !== 'short') return null;
  const { head } = parts;
  if (
    !proceed.test(head) &&
    !select.test(head) &&
    !number.test(head) &&
    !head.startsWith('《') &&
    !prior[start].content.split('\n').some((line) => line.replace(/^\d+\. /u, '').trim() === head)
  )
    return null;
  const after = prior.slice(start + 1).filter((m) => m.role === 'user');
  const linked = after.some((m) => {
    const r = byId.get(m.runId);
    return r?.marketWriting?.jobId === jobId && r.writingRunId && r.projectId === run.projectId;
  });
  return { source, jobId, after, byId, linked };
}

async function selectedMarketWriting(service, run, message) {
  const ctx = marketWritingContext(service, run, message);
  if (!ctx) return null;
  const { source, jobId, after, byId, linked } = ctx;
  const job = await service.execute('novel.topic.get', { id: jobId });
  if (
    job?.id !== jobId ||
    job.marketRunId !== source.id ||
    job.origin !== 'assistant_market' ||
    job.input?.mode !== 'short' ||
    job.status !== 'complete' ||
    !Array.isArray(job.candidates)
  )
    return null;
  const receipt = job.lastWritingSelection;
  const card =
    receipt?.marketRunId === source.id &&
    receipt.sessionKey === run.sessionKey &&
    receipt.projectId &&
    receipt.writingRunId &&
    Number.isFinite(Date.parse(receipt.selectedAt))
      ? job.candidates.find((c) => c.id === receipt.candidateId)
      : null;
  if (
    (source.projectId || null) !== (run.projectId || null) &&
    !linked &&
    !(card && receipt.projectId === run.projectId)
  )
    return null;
  if (run.projectId && !linked && !(card && receipt.projectId === run.projectId)) return null;
  const current = selection(message, job.candidates);
  if (!current) return null;
  function plan(candidate, requirements) {
    const belongsToBoundWork =
      (card?.id === candidate.id && receipt.projectId === run.projectId) ||
      after.some((m) => {
        const prev = byId.get(m.runId);
        return (
          prev?.marketWriting?.candidateId === candidate.id &&
          prev.writingRunId &&
          prev.projectId === run.projectId
        );
      });
    if (run.projectId && !belongsToBoundWork) return null;
    return { jobId, candidateId: candidate.id, title: candidate.title, requirements };
  }
  if (current.candidate) return plan(current.candidate, current.requirement);
  let chosen = card ? { candidate: card, requirements: '' } : null,
    unrelated = false;
  for (const m of after) {
    if (card && Date.parse(m.at) <= Date.parse(receipt.selectedAt)) continue;
    const prev = byId.get(m.runId);
    if (
      !prev ||
      prev.teamFiles?.length ||
      prev.attachmentIds?.length ||
      prev.teamRound ||
      (prev.projectId && prev.projectId !== run.projectId)
    ) {
      chosen = null;
      unrelated = true;
      continue;
    }
    const action = selection(m.content, job.candidates);
    if (action?.candidate) {
      chosen = { ...action, requirements: action.requirement };
      unrelated = false;
    } else if (
      chosen &&
      /^(?:[第1-3一二三]+(?:人称|视角)|(?:用|采用|改用)(?:第[一三]人称|.{1,12}视角)|(?:正文|目标|总字数|字数|写)\s*[\d一二三四五六七八九十万千]+\s*字)/u.test(
        m.content.trim()
      ) &&
      requestParts(m.content)
    ) {
      chosen.requirements = [chosen.requirements, m.content.trim()].filter(Boolean).join('\n');
    } else if (!action?.proceed) {
      chosen = null;
      unrelated = true;
    }
  }
  if (!chosen) return unrelated ? null : { jobId, needsChoice: true };
  return plan(
    chosen.candidate,
    [chosen.requirements, current.requirement].filter(Boolean).join('\n')
  );
}

module.exports = { selectedMarketWriting };
