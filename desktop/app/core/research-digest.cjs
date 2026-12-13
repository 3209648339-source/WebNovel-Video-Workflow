'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const DIGEST_COMMANDS = ['research.digest.start', 'research.digest.get', 'research.digest.cancel'];
const clone = (value) => JSON.parse(JSON.stringify(value));
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
class ResearchDigestService {
  constructor({ dataDir, hub, assistant }) {
    this.dir = path.join(dataDir, 'research');
    this.file = path.join(this.dir, 'digests.json');
    this.hub = hub;
    this.assistant = assistant;
    this.controllers = new Map();
    this.tasks = new Map();
    this.closed = false;
    fs.mkdirSync(this.dir, { recursive: true });
    try {
      this.jobs = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(this.jobs) || this.jobs.some((j) => !j || typeof j.id !== 'string'))
        throw Error('Invalid digest records');
    } catch (e) {
      if (e.code === 'ENOENT') this.jobs = [];
      else fail('RESEARCH_DIGEST_DATA', '选题整理记录无法读取，原文件保留，未清空。');
    }
    let recovered = false;
    for (const j of this.jobs)
      if (['queued', 'running'].includes(j.status)) {
        j.status = 'interrupted';
        j.error = '软件曾退出，这次选题整理已中断；原榜单仍可查看。';
        j.finishedAt = new Date().toISOString();
        recovered = true;
      }
    if (recovered) this.persist();
  }
  persist() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.jobs, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  public(job) {
    const { snapshot, ...safe } = job;
    return clone(safe);
  }
  get(id) {
    const job = this.jobs.find(
      (j) => j.id === id && (!j.ownerAccountId || j.ownerAccountId === this.account())
    );
    if (!job) fail('RESEARCH_DIGEST_NOT_FOUND', '没有找到这次选题整理，请刷新列表。');
    return {
      ...this.public(job),
      ...(!job.ownerAccountId ? { readOnly: true, legacyLocalHistory: true } : {})
    };
  }
  account() {
    return this.hub.account ? this.hub.account() : 'local';
  }
  assertAccount(owner) {
    if (this.account() !== owner)
      fail('RESEARCH_ACCOUNT_CHANGED', '登录账号已变化，旧账号的选题整理已停止。');
  }
  start(args = {}) {
    if (this.closed) fail('RESEARCH_DIGEST_CLOSED', '软件正在关闭，暂不能整理选题。');
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      typeof args.snapshotId !== 'string'
    )
      fail('RESEARCH_DIGEST_ARGUMENT', '请先选择一份实际采集的榜单或搜索结果。');
    const owner = this.account(),
      snapshot = clone(this.hub.getSnapshot(args.snapshotId));
    this.hub.assertOwned?.(snapshot);
    if (!snapshot || !Array.isArray(snapshot.items) || !snapshot.items.length)
      fail('RESEARCH_DIGEST_EMPTY', '本次没有可用来源，先刷新或导入真实资料，再整理选题。');
    if (
      args.request !== undefined &&
      (typeof args.request !== 'string' || args.request.length > 6000)
    )
      fail('RESEARCH_DIGEST_ARGUMENT', '选题要求最多6000字。');
    this.assistant.reloadProviders?.();
    const provider = args.providerId
      ? this.assistant.provider(args.providerId)
      : this.assistant.providerForRole('research');
    const request = this.assistant.redact(
      args.request || '从这些真实来源中整理适合创作的选题方向，并保留原始链接与判断依据。'
    );
    const duplicate = this.jobs.find(
      (j) =>
        j.snapshotId === snapshot.id &&
        j.providerId === provider.id &&
        j.request === request &&
        ['queued', 'running'].includes(j.status)
    );
    if (duplicate) return this.public(duplicate);
    if (this.controllers.size >= 2)
      fail('RESEARCH_DIGEST_BUSY', '已有两次选题整理进行中，请稍后再试。');
    // A bounded, frozen public-source packet; never pass global credentials,
    // private project documents, cookies, or unrelated accounts to this model.
    const frozen = { ...snapshot, items: snapshot.items.slice(0, 60) };
    if (JSON.stringify(frozen).length > 180000)
      fail('RESEARCH_DIGEST_SIZE', '本次来源过多，请减少结果数量后再整理。');
    const job = {
      ownerAccountId: owner,
      id: crypto.randomUUID(),
      snapshotId: snapshot.id,
      sourceSnapshotSha256:
        snapshot.sourceSha256 ||
        crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),
      sourceName: snapshot.sourceName || snapshot.sourceId,
      sourceUrl: snapshot.sourceUrl || '',
      sourceFetchedAt: snapshot.fetchedAt || snapshot.collectedAt || null,
      sourceStale: !!snapshot.stale,
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      request,
      status: 'queued',
      createdAt: new Date().toISOString(),
      modelOnly: true,
      fullTextVerified: false,
      snapshot: frozen
    };
    this.jobs.push(job);
    while (this.jobs.length > 100) {
      const index = this.jobs.findIndex((j) => !['queued', 'running'].includes(j.status));
      if (index < 0) break;
      this.jobs.splice(index, 1);
    }
    this.persist();
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    const task = Promise.resolve()
      .then(async () => {
        if (controller.signal.aborted || this.closed) return;
        this.assertAccount(owner);
        job.status = 'running';
        this.persist();
        try {
          const result = await this.assistant.generateResearchText({
            providerId: job.providerId,
            snapshot: clone(job.snapshot),
            request,
            signal: controller.signal
          });
          if (controller.signal.aborted || this.closed) return;
          this.assertAccount(owner);
          if (typeof result.text !== 'string' || !result.text.trim())
            fail('RESEARCH_DIGEST_EMPTY_OUTPUT', '模型没有返回选题整理，原始榜单保留。');
          job.text = this.assistant.redact(result.text);
          job.usage = clone(result.usage || {});
          job.status = 'complete';
          job.finishedAt = new Date().toISOString();
        } catch (e) {
          if (!controller.signal.aborted && !this.closed) {
            job.status = 'failed';
            job.error = this.assistant.redact(String(e.message || '选题整理失败')).slice(0, 1200);
            job.finishedAt = new Date().toISOString();
          }
        } finally {
          this.controllers.delete(job.id);
          if (!this.closed) this.persist();
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && !this.closed) {
          job.status = 'failed';
          job.error = this.assistant.redact(String(e.message || '本机保存失败')).slice(0, 1200);
          job.finishedAt = new Date().toISOString();
          try {
            this.persist();
          } catch {}
        }
      })
      .finally(() => {
        this.controllers.delete(job.id);
        this.tasks.delete(job.id);
      });
    this.tasks.set(job.id, task);
    return this.public(job);
  }
  cancel(id) {
    const j = this.jobs.find((j) => j.id === id);
    if (!j || (j.ownerAccountId && j.ownerAccountId !== this.account()))
      fail('RESEARCH_DIGEST_NOT_FOUND', '没有找到这次选题整理。');
    if (!j.ownerAccountId)
      fail('RESEARCH_LEGACY_READ_ONLY', '旧选题整理仅供查看，不能在当前账号修改。');
    if (['queued', 'running'].includes(j.status)) {
      this.controllers.get(id)?.abort();
      j.status = 'cancelled';
      j.finishedAt = new Date().toISOString();
      this.persist();
    }
    return this.public(j);
  }
  dispatch(command, args = {}) {
    if (command === 'research.digest.start') return this.start(args);
    if (command === 'research.digest.get') return this.get(args.id);
    if (command === 'research.digest.cancel') return this.cancel(args.id);
    fail('UNKNOWN_COMMAND', '未知选题整理操作。');
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const [id, c] of this.controllers) {
      c.abort();
      const j = this.jobs.find((j) => j.id === id);
      if (j && ['queued', 'running'].includes(j.status)) {
        j.status = 'interrupted';
        j.finishedAt = new Date().toISOString();
        j.error = '软件退出，选题整理已中断；没有采用迟到结果。';
      }
    }
    this.persist();
  }
  idle() {
    return Promise.allSettled([...this.tasks.values()]);
  }
}
module.exports = { ResearchDigestService, DIGEST_COMMANDS };
