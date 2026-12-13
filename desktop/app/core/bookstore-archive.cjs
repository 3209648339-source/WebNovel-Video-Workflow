'use strict';

const rawFile = /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/(main|[a-f0-9]{40})\/([\w./-]+)$/;

async function readJson(url, fetcher, signal, limit, accept) {
  const response = await fetcher(url, { redirect: 'error', signal, headers: { accept, 'user-agent': 'REIGNIX-Bookstore' } });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(Error('榜单存档暂不可用'), {status: response.status});
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > limit) throw Object.assign(Error('榜单存档超过大小限制'), {oversize: true});
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function readArchiveJson(url, {fetcher = fetch, signal, limit = 2200000} = {}) {
  const parts = rawFile.exec(url);
  if (!parts || parts[4].split('/').some(p => !p || p === '.' || p === '..')) throw Error('榜单存档地址无效');
  const deadline = AbortSignal.timeout(8000);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    return await readJson(url, fetcher, AbortSignal.any([budget, AbortSignal.timeout(3200)]), limit, 'application/json');
  } catch (error) {
    if (budget.aborted || error.oversize || (error.status >= 400 && error.status < 500)) throw error;
    const canonical = 'https://api.github.com/repos/' + parts[1] + '/' + parts[2] + '/contents/' + parts[4] + '?ref=' + parts[3];
    return readJson(canonical, fetcher, budget, limit, 'application/vnd.github.raw+json');
  }
}

module.exports = {readArchiveJson};
