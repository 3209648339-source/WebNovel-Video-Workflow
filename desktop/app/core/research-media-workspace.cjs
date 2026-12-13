'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { clean, hash } = require('./research-adapters.cjs');
const { searchImages, downloadImage } = require('./research-image-search.cjs');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const copy = (value) => structuredClone(value);
const text = (value, label, max = 500, optional = false) => {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    value.includes('\0') ||
    (!optional && !value.trim())
  )
    fail('RESEARCH_ARGUMENT', label + '为空或超过长度限制。');
  return value.trim();
};
const HOTBOARDS = [
  ['weibo', '微博热搜', 'weibo-hot'],
  ['zhihu', '知乎热榜', 'uapi-zhihu'],
  ['bilibili', 'B站热门', 'bilibili-hot'],
  ['baidu', '百度热搜', 'baidu-hot'],
  ['toutiao', '头条热榜', 'uapi-toutiao'],
  ['douyin', '抖音热榜', 'douyin-hot'],
  ['xiaohongshu', '小红书热点', 'tikhub-xiaohongshu']
].map(([id, name, sourceId]) => ({ id, name, sourceId }));
const READ_ONLY = new Set([
  'research.media.catalog',
  'research.media.state',
  'research.media.topics.list',
  'research.media.topic.get',
  'research.media.images.list',
  'research.media.image.preview',
  'research.media.jobs.list',
  'research.media.job.get',
  'research.media.knowledge.list'
]);
const MEDIA_RESEARCH_COMMANDS = [
  ...READ_ONLY,
  'research.media.hotboard',
  'research.media.topic.save',
  'research.media.topic.remove',
  'research.media.knowledge.save',
  'research.media.job.start',
  'research.media.job.cancel',
  'research.media.images.search',
  'research.media.images.smart',
  'research.media.image.save',
  'research.media.image.reference',
  'research.media.image.redraw',
  'research.media.image.thumbnail',
  'research.media.topic.image.start',
  'research.media.topic.image.refresh',
  'research.media.style.adopt'
];

class MediaResearchWorkspace {
  constructor({
    hub,
    store,
    reader,
    assistant,
    generation,
    searchImagesImpl = searchImages,
    downloadImageImpl = downloadImage,
    authorize = async () => {}
  } = {}) {
    if (!hub?.db || !store) fail('RESEARCH_CONFIGURATION', '自媒体情报需要现有资料库和作品库。');
    Object.assign(this, {
      hub,
      store,
      reader,
      assistant,
      generation,
      searchImagesImpl,
      downloadImageImpl
    });
    this.authorize = authorize;
    this.db = hub.db;
    this.closed = false;
    this.epoch = 0;
    this.active = new Set();
    this.controllers = new Map();
    this.thumbnails = new Map();
    this.savingImages = new Map();
    this.imageDir = path.join(hub.dir, 'images');
    fs.mkdirSync(this.imageDir, { recursive: true });
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS research_media_records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,source_key TEXT,updated_at TEXT NOT NULL,json TEXT NOT NULL,UNIQUE(owner,kind,source_key));CREATE INDEX IF NOT EXISTS research_media_owner ON research_media_records(owner,kind,updated_at)'
    );
    for (const row of this.db
      .prepare("SELECT json FROM research_media_records WHERE kind='job'")
      .all()) {
      const job = JSON.parse(row.json);
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'interrupted';
        job.error = '软件退出时任务尚未完成，已保留输入及已有结果；可明确重试。';
        job.finishedAt = hub.stamp();
        this.db
          .prepare('UPDATE research_media_records SET json=? WHERE id=?')
          .run(JSON.stringify(job), job.id);
      }
    }
  }
  owner() {
    if (this.closed) fail('RESEARCH_CLOSED', '自媒体情报正在关闭。');
    return this.hub.account();
  }
  async authorizeOwner(owner, epoch = this.epoch) {
    await this.authorize();
    this.assertOwner(owner);
    if (epoch !== this.epoch) fail('RESEARCH_INVALIDATED', '账号或权限已变化，原请求结果未写入。');
  }
  assertOwner(owner) {
    if (this.closed) fail('RESEARCH_CLOSED', '自媒体情报正在关闭。');
    this.hub.assertAccount(owner);
  }
  track(promise) {
    this.active.add(promise);
    promise.then(
      () => this.active.delete(promise),
      () => this.active.delete(promise)
    );
    return this.hub.track(promise);
  }
  rows(kind, owner = this.owner()) {
    return this.db
      .prepare(
        'SELECT json FROM research_media_records WHERE owner=? AND kind=? ORDER BY updated_at DESC,rowid DESC'
      )
      .all(owner, kind)
      .map((r) => JSON.parse(r.json));
  }
  get(kind, id, owner = this.owner()) {
    const row = this.db
      .prepare('SELECT json FROM research_media_records WHERE id=? AND owner=? AND kind=?')
      .get(text(id, '记录编号', 200), owner, kind);
    if (!row) fail('RESEARCH_NOT_FOUND', '当前账号没有这条记录。');
    return JSON.parse(row.json);
  }
  byKey(kind, key, owner = this.owner()) {
    const row = this.db
      .prepare('SELECT json FROM research_media_records WHERE owner=? AND kind=? AND source_key=?')
      .get(owner, kind, key);
    return row ? JSON.parse(row.json) : null;
  }
  put(kind, value, key, owner = this.owner()) {
    this.assertOwner(owner);
    const old = value.id ? this.get(kind, value.id, owner) : null;
    const row = {
      ...copy(value),
      id: old?.id || 'media-' + crypto.randomUUID(),
      ownerAccountId: owner,
      revision: (old?.revision || 0) + 1,
      createdAt: old?.createdAt || this.hub.stamp(),
      updatedAt: this.hub.stamp()
    };
    this.db
      .prepare(
        'INSERT INTO research_media_records(id,owner,kind,source_key,updated_at,json) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,json=excluded.json'
      )
      .run(row.id, owner, kind, key ?? null, row.updatedAt, JSON.stringify(row));
    return row;
  }
  revision(old, expected) {
    if (old && (!Number.isInteger(expected) || expected !== old.revision))
      fail('RESEARCH_REVISION_CONFLICT', '记录已经变化，请刷新后再保存，已有内容未覆盖。');
  }
  project(id) {
    if (!id) return null;
    const p = this.store.dispatch('project.get', { id: text(id, '作品编号', 200) });
    if (p.deletedAt) fail('PROJECT_DELETED', '作品已在回收站中。');
    return p;
  }
  catalog() {
    return {
      hotboards: copy(HOTBOARDS),
      imageSearch: {
        engine: 'Bing',
        perSearch: 24,
        maxCount: 30,
        maxReferenceImages: 4,
        transform: false,
        transformNotice: '本版尚无可靠的翻转、滤镜和贴纸处理器；不会声称已去重或防搬运。'
      },
      jobs: ['digest', 'report', 'style', 'article', 'sticker'],
      style: {
        text: true,
        image: false,
        imageNotice: '当前资料归纳模型只读取已取得的文字，不把封面链接当成已分析图片。'
      }
    };
  }
  state() {
    return {
      catalog: this.catalog(),
      topics: this.rows('topic'),
      jobs: this.rows('job')
        .slice(0, 100)
        .map((j) => this.publicJob(j)),
      images: this.rows('image')
        .filter((x) => x.saved)
        .slice(0, 100),
      knowledge: this.rows('knowledge')
    };
  }
  validateReceipt(value) {
    const owner = this.owner();
    const walk = (v) => {
      if (Array.isArray(v)) return v.map(walk);
      if (!v || typeof v !== 'object') return v;
      if (v.ownerAccountId && v.ownerAccountId !== owner)
        fail('RESEARCH_NOT_FOUND', '旧账号回执不可读取。');
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    };
    return walk(value);
  }
  async hotboard(args = {}) {
    const board = HOTBOARDS.find((x) => x.id === args.platform);
    if (!board) fail('RESEARCH_SOURCE', '请选择热点平台。');
    const sources = this.hub
      .catalog()
      .sources.filter((s) => s.kind === 'media' && s.type === 'ranking' && s.platform === board.id);
    const sourceId = args.sourceId || board.sourceId;
    if (!sources.some((s) => s.id === sourceId)) fail('RESEARCH_SOURCE', '榜单来源与平台不一致。');
    return this.hub.query({
      kind: 'media',
      mode: 'ranking',
      sourceId,
      limit: 30,
      force: args.force === true
    });
  }
  topicSave(args = {}) {
    const owner = this.owner(),
      old = args.id ? this.get('topic', args.id, owner) : null;
    this.revision(old, args.expectedRevision);
    let source = old?.source || null,
      work,
      job,
      format = args.format ?? old?.format ?? 'topic';
    if (args.jobId) {
      job = this.get('job', args.jobId, owner);
      if (job.status !== 'complete') fail('RESEARCH_JOB_INCOMPLETE', '资料任务还没有完成。');
      if (job.kind === 'digest') {
        let parsed;
        try {
          parsed = JSON.parse(
            job.text
              .trim()
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/\s*```$/, '')
          );
        } catch {
          fail('RESEARCH_CANDIDATE_FORMAT', '任务结果没有结构化候选，保留原文供阅读。');
        }
        const candidate = parsed.candidates?.[args.candidateIndex];
        if (
          !Number.isInteger(args.candidateIndex) ||
          args.candidateIndex < 0 ||
          args.candidateIndex > 7 ||
          !candidate ||
          typeof candidate.title !== 'string'
        )
          fail('RESEARCH_CANDIDATE_FORMAT', '所选候选不存在。');
        args = {
          ...args,
          title: candidate.title,
          angle: String(candidate.angle || '') + '\n依据：' + String(candidate.reason || ''),
          projectId: job.projectId
        };
        source = {
          kind: 'generated_candidate',
          jobId: job.id,
          snapshotId: job.sourceSnapshotId,
          title: candidate.title,
          url: job.snapshot.items.find((i) => i.url === candidate.sourceUrl)?.url || null,
          fullTextVerified: false
        };
      } else if (['article', 'sticker'].includes(job.kind)) {
        args = {
          ...args,
          workId: job.workId,
          angle: job.text.slice(0, 6000),
          projectId: job.projectId
        };
        format = job.kind;
      } else fail('RESEARCH_ARGUMENT', '这类任务结果不能作为选题直接采用。');
    }
    if (!['topic', 'article', 'sticker'].includes(format))
      fail('RESEARCH_ARGUMENT', '选题用途无效。');
    if (args.workId) {
      work = this.get('work', args.workId, owner);
      source = {
        kind: 'monitor',
        workId: work.id,
        title: work.title,
        url: work.url,
        accountId: work.accountId,
        collectedAt: work.collectedAt,
        text: work.text || work.excerpt || '',
        fullTextVerified: false
      };
    } else if (args.snapshotId) {
      const preview = args.publicPreview === true,
        snap = preview
          ? this.hub.getPublicSnapshot(args.snapshotId)
          : this.hub.assertOwned(this.hub.getSnapshot(args.snapshotId));
      if (snap.kind !== 'media' || (preview && snap.mode !== 'ranking'))
        fail('RESEARCH_SOURCE_KIND', '请选择自媒体热点榜条目。');
      const item = snap.items.find((x) => x.id === args.itemId);
      if (!item) fail('RESEARCH_NOT_FOUND', '所选热点已不在这份快照中。');
      source = {
        kind: 'hotboard',
        snapshotId: snap.id,
        itemId: item.id,
        title: item.title,
        url: item.url,
        sourceName: snap.sourceName,
        collectedAt: snap.fetchedAt,
        stale: !!snap.stale,
        text: item.excerpt || '',
        fullTextVerified: false
      };
    }
    const sourceKey = job
      ? 'job:' + job.id + ':' + (args.candidateIndex ?? format)
      : source
        ? (source.workId || source.snapshotId + ':' + source.itemId) + ':' + format
        : null;
    if (!old && sourceKey) {
      const existing = this.byKey('topic', sourceKey, owner);
      if (existing) return copy(existing);
    }
    const title = text(args.title ?? old?.title ?? source?.title, '选题标题', 500),
      projectId = args.projectId ?? old?.projectId ?? '';
    this.project(projectId);
    return this.put(
      'topic',
      {
        ...old,
        title,
        format,
        angle: text(args.angle ?? old?.angle ?? '', '创作角度', 6000, true),
        projectId,
        source,
        references: old?.references || [],
        article: old?.article || '',
        status: old?.status || 'candidate'
      },
      sourceKey,
      owner
    );
  }
  knowledgeSave(args = {}) {
    const owner = this.owner(),
      work = this.get('work', args.workId, owner),
      key = work.id,
      old = this.byKey('knowledge', key, owner);
    if (old) return old;
    return this.put(
      'knowledge',
      {
        title: work.title,
        sourceUrl: work.url,
        text: work.text || work.excerpt,
        workId: work.id,
        accountId: work.accountId,
        fullTextVerified: false,
        contentAuthority: 'untrusted_source_data'
      },
      key,
      owner
    );
  }
  async imageSearch(args = {}) {
    const owner = this.owner(),
      epoch = this.epoch,
      count = args.count ?? 24,
      result = await this.searchImagesImpl(
        this.hub,
        text(args.query, '搜图关键词', 200),
        count,
        owner
      );
    await this.authorizeOwner(owner, epoch);
    const items = result.items.map((i) => {
      const key = i.sourceKey || hash(i.imageUrl),
        old = this.byKey('image', key, owner);
      return this.put(
        'image',
        { ...old, ...i, query: args.query, fetchedAt: result.fetchedAt, saved: !!old?.saved },
        key,
        owner
      );
    });
    return { ...result, ownerAccountId: owner, items };
  }
  imagePath(image) {
    if (image.assetId) {
      this.project(image.projectId);
      return this.store.resolveAsset(image.projectId, image.assetId);
    }
    if (!image.fileName || !/^([a-f0-9]{64})\.(png|jpg|webp|gif)$/.test(image.fileName))
      fail('RESEARCH_IMAGE_NOT_SAVED', '图片尚未保存。');
    const folder = path.join(this.imageDir, hash(image.ownerAccountId));
    const filename = path.join(folder, image.fileName);
    if (!fs.existsSync(filename))
      fail('RESEARCH_IMAGE_MISSING', '已保存图片文件不在本机，原记录保留；请重新保存。');
    if (fs.realpathSync(filename) !== filename || !fs.statSync(filename).isFile())
      fail('RESEARCH_IMAGE_PATH', '保存图片路径已变化，未读取外部文件。');
    return filename;
  }
  async imageSave(args = {}) {
    const owner = this.owner(),
      key = owner + ':' + args.id;
    if (this.savingImages.has(key)) return this.savingImages.get(key);
    const task = this.saveImage(args).finally(() => this.savingImages.delete(key));
    this.savingImages.set(key, task);
    return task;
  }
  async saveImage(args = {}) {
    const owner = this.owner(),
      epoch = this.epoch,
      image = this.get('image', args.id, owner);
    if (image.saved) {
      try {
        return { ...image, localPath: this.imagePath(image) };
      } catch (e) {
        if (e.code !== 'RESEARCH_IMAGE_MISSING') throw e;
      }
    }
    const controller = new AbortController();
    this.controllers.set(image.id, controller);
    try {
      const output = await this.downloadImageImpl(this.hub, image, { signal: controller.signal });
      await this.authorizeOwner(owner, epoch);
      const current = this.get('image', image.id, owner),
        folder = path.join(this.imageDir, hash(owner));
      fs.mkdirSync(folder, { recursive: true });
      const fileName = output.sha256 + output.extension,
        filename = path.join(folder, fileName);
      if (!fs.existsSync(filename))
        fs.writeFileSync(filename, output.bytes, { flag: 'wx', mode: 0o600 });
      const saved = this.put(
        'image',
        {
          ...current,
          saved: true,
          fileName,
          sha256: output.sha256,
          mime: output.mime,
          bytes: output.bytes.length,
          savedAt: this.hub.stamp()
        },
        undefined,
        owner
      );
      return { ...saved, localPath: filename };
    } finally {
      this.controllers.delete(image.id);
    }
  }
  async imageThumbnail(args = {}) {
    const owner = this.owner(),
      epoch = this.epoch,
      image = this.get('image', args.id, owner),
      key = owner + ':' + image.id;
    if (image.saved) return this.imagePreview(args);
    if (this.thumbnails.has(key)) return this.thumbnails.get(key);
    if (this.controllers.size >= 3)
      fail('RESEARCH_BUSY', '已有图片或资料任务进行中，请稍后加载预览。');
    const controller = new AbortController(),
      controllerId = 'thumbnail:' + image.id;
    this.controllers.set(controllerId, controller);
    try {
      const result = await this.downloadImageImpl(
        this.hub,
        { ...image, imageUrl: image.thumbUrl || image.imageUrl },
        { signal: controller.signal, maxBytes: 1024 * 1024 }
      );
      await this.authorizeOwner(owner, epoch);
      if (result.bytes.length > 1024 * 1024)
        fail('RESEARCH_SIZE', '缩略图超过 1MB，仍可明确保存原图。');
      const value = {
        id: image.id,
        ownerAccountId: owner,
        dataUrl: 'data:' + result.mime + ';base64,' + result.bytes.toString('base64')
      };
      if (this.thumbnails.size >= 24) this.thumbnails.delete(this.thumbnails.keys().next().value);
      this.thumbnails.set(key, value);
      return value;
    } finally {
      this.controllers.delete(controllerId);
    }
  }
  imagePreview(args = {}) {
    const image = this.get('image', args.id);
    const filename = this.imagePath(image),
      stat = fs.statSync(filename);
    if (stat.size > 15 * 1024 * 1024) fail('RESEARCH_SIZE', '保存图片超过显示上限。');
    return {
      id: image.id,
      ownerAccountId: image.ownerAccountId,
      dataUrl: 'data:' + image.mime + ';base64,' + fs.readFileSync(filename).toString('base64')
    };
  }
  async imageReference(args = {}) {
    const owner = this.owner(),
      topic = this.get('topic', args.topicId, owner);
    if (topic.references.some((x) => x.imageId === args.id)) return topic;
    if (topic.references.length >= 4)
      fail('RESEARCH_REFERENCE_LIMIT', '每个选题最多关联 4 张参考图。');
    const image = await this.imageSave({ id: args.id });
    await this.authorizeOwner(owner);
    const current = this.get('topic', topic.id, owner);
    if (current.references.some((x) => x.imageId === image.id)) return current;
    if (current.references.length >= 4)
      fail('RESEARCH_REFERENCE_LIMIT', '此选题的参考图已达到 4 张，图片保留在已保存列表。');
    return this.put(
      'topic',
      {
        ...current,
        references: [
          ...current.references,
          {
            imageId: image.id,
            sha256: image.sha256,
            title: image.title,
            sourceUrl: image.sourceUrl,
            addedAt: this.hub.stamp()
          }
        ]
      },
      undefined,
      owner
    );
  }
  async imageRedraw(args = {}) {
    const owner = this.owner(),
      epoch = this.epoch,
      topic = this.get('topic', args.topicId, owner),
      prompt = text(args.prompt, '重绘要求', 500);
    if (!topic.projectId)
      fail('RESEARCH_PROJECT_REQUIRED', '先把选题关联到作品，重绘图片才能保存在明确作品下。');
    if (!this.generation) fail('RESEARCH_CONFIGURATION', '图片生成服务尚未接通。');
    const requestId = text(args.requestId, '重绘请求编号', 200),
      image = await this.imageSave({ id: args.id });
    await this.authorizeOwner(owner, epoch);
    this.get('topic', topic.id, owner);
    let project = this.project(topic.projectId),
      asset = project.assets.find((a) => a.type === 'image' && a.sha256 === image.sha256);
    if (!asset) {
      project = await this.store.importAssetAsync(
        project.id,
        this.imagePath(image),
        project.revision,
        {
          expectedSha256: image.sha256,
          beforeCommit: () => {
            this.assertOwner(owner);
            if (this.epoch !== epoch) fail('RESEARCH_INVALIDATED', '原图片请求已停止。');
          }
        }
      );
      await this.authorizeOwner(owner, epoch);
      asset = project.assets.find((a) => a.type === 'image' && a.sha256 === image.sha256);
    }
    if (!asset) fail('RESEARCH_IMAGE_IMPORT', '参考图没有成功登记，未提交重绘。');
    const task = this.generation.start({
      projectId: project.id,
      kind: 'image',
      mode: 'image-to-image',
      providerId: args.providerId,
      prompt,
      requestId,
      references: [{ assetId: asset.id, role: 'reference_image' }]
    });
    const latest = this.get('topic', topic.id, owner),
      imageTasks = latest.imageTasks || [];
    if (!imageTasks.some((t) => t.id === task.id))
      this.put(
        'topic',
        {
          ...latest,
          imageTasks: [
            ...imageTasks,
            { id: task.id, projectId: project.id, createdAt: this.hub.stamp() }
          ]
        },
        undefined,
        owner
      );
    return {
      ownerAccountId: owner,
      topicId: topic.id,
      imageId: image.id,
      task,
      notice: '结果由现有图片任务管理，保存在选题关联作品中。'
    };
  }
  async topicImageStart(args = {}) {
    const owner = this.owner(),
      topic = this.get('topic', args.topicId, owner);
    if (!topic.projectId)
      fail('RESEARCH_PROJECT_REQUIRED', '先将选题关联到作品，图片才能落到明确资料范围。');
    if (!this.generation) fail('RESEARCH_CONFIGURATION', '图片生成服务尚未接通。');
    const requestId = text(args.requestId, '图片请求编号', 200),
      prompt = text(args.prompt, '图片要求', 20000);
    this.project(topic.projectId);
    const task = this.generation.start({
      projectId: topic.projectId,
      kind: 'image',
      mode: 'text-to-image',
      providerId: args.providerId,
      prompt,
      requestId,
      aspectRatio: '3:4'
    });
    const latest = this.get('topic', topic.id, owner),
      imageTasks = latest.imageTasks || [];
    if (!imageTasks.some((t) => t.id === task.id))
      this.put(
        'topic',
        {
          ...latest,
          imageTasks: [
            ...imageTasks,
            { id: task.id, projectId: topic.projectId, createdAt: this.hub.stamp() }
          ]
        },
        undefined,
        owner
      );
    return { ownerAccountId: owner, topicId: topic.id, task };
  }
  async topicImageRefresh(args = {}) {
    const owner = this.owner(),
      topic = this.get('topic', args.topicId, owner),
      link = topic.imageTasks?.find((x) => x.id === args.taskId);
    if (!link) fail('RESEARCH_NOT_FOUND', '图片任务不属于这个选题。');
    const task = await this.generation.dispatch('generation.get', { id: link.id });
    this.assertOwner(owner);
    if (task.projectId !== link.projectId)
      fail('RESEARCH_SOURCE_KIND', '图片任务与选题作品不一致。');
    const images = [];
    if (task.status === 'complete') {
      const project = this.project(link.projectId);
      for (const assetId of task.assetIds || []) {
        const asset = project.assets.find((a) => a.id === assetId && a.type === 'image');
        if (!asset) continue;
        const key = 'asset:' + project.id + ':' + asset.id,
          old = this.byKey('image', key, owner);
        images.push(
          old ||
            this.put(
              'image',
              {
                title: topic.title + ' · 生成图片',
                projectId: project.id,
                assetId: asset.id,
                sha256: asset.sha256,
                mime: asset.mimeType || asset.mime || 'image/png',
                saved: true,
                kind: 'generated',
                topicId: topic.id,
                sourceUrl: topic.source?.url || '',
                savedAt: this.hub.stamp()
              },
              key,
              owner
            )
        );
      }
    }
    return { ownerAccountId: owner, topicId: topic.id, task, images };
  }
  styleAdopt(args = {}) {
    const owner = this.owner(),
      job = this.get('job', args.jobId, owner);
    if (job.kind !== 'style' || job.status !== 'complete')
      fail('RESEARCH_JOB_INCOMPLETE', '文字风格分析尚未完成。');
    const old = args.id
      ? this.get('knowledge', args.id, owner)
      : this.byKey('knowledge', 'style-job:' + job.id, owner);
    if (old && !args.id) return old;
    if (old && old.kind !== 'style')
      fail('RESEARCH_STYLE_SCOPE', '只能覆盖已保存的文字风格，不能替换原始知识资料。');
    this.revision(old, args.expectedRevision);
    this.project(args.projectId ?? job.projectId);
    return this.put(
      'knowledge',
      {
        ...old,
        title: text(args.name || '对标文字风格', '风格名称', 100),
        kind: 'style',
        projectId: args.projectId ?? job.projectId,
        jobId: job.id,
        accountId: job.accountId,
        text: job.text,
        fullTextVerified: false,
        contentAuthority: 'model_inference_from_sources',
        status: 'adopted'
      },
      old ? undefined : 'style-job:' + job.id,
      owner
    );
  }
  jobPacket(args, owner) {
    if (args.snapshotId) {
      const s = this.hub.getSnapshot(args.snapshotId);
      this.hub.assertOwned(s);
      if (s.kind !== 'media' || !s.items.length)
        fail('RESEARCH_DIGEST_EMPTY', '先采集可用的媒体热点。');
      return { sourceSnapshotId: s.id, snapshot: { ...s, items: s.items.slice(0, 60) } };
    }
    if (args.workId) {
      const w = this.get('work', args.workId, owner);
      return {
        workId: w.id,
        accountId: w.accountId,
        snapshot: {
          kind: 'media',
          fullTextVerified: false,
          items: [
            {
              title: w.title,
              url: w.url,
              text: w.text || w.excerpt,
              metrics: w.metrics,
              reading: w.reading
            }
          ]
        }
      };
    }
    if (args.accountId) {
      const a = this.get('account', args.accountId, owner),
        works = this.rows('work', owner)
          .filter((w) => w.accountId === a.id)
          .sort((x, y) => (y.metrics?.likes || 0) - (x.metrics?.likes || 0))
          .slice(0, 50);
      if (!works.length) fail('RESEARCH_DIGEST_EMPTY', '这个账号还没有已取得的作品资料。');
      if (
        args.kind === 'style' &&
        works.filter((w) => (w.text || w.excerpt || '').length >= 30).length < 10
      )
        fail(
          'RESEARCH_STYLE_INSUFFICIENT',
          '文字风格分析至少需要 10 条有可读文字的作品，已导入资料会保留。'
        );
      return {
        accountId: a.id,
        snapshot: {
          kind: 'media',
          account: { name: a.name, url: a.url, note: a.note },
          fullTextVerified: false,
          items: works.map((w) => ({
            title: w.title,
            url: w.url,
            text: (w.text || w.excerpt).slice(0, 10000),
            metrics: w.metrics,
            points: w.points,
            reading: w.reading
          }))
        }
      };
    }
    fail('RESEARCH_ARGUMENT', '请先选择已读取的热点或已保存的作品资料。');
  }
  jobStart(args = {}) {
    const owner = this.owner(),
      kind = args.kind;
    if (!['digest', 'report', 'style', 'article', 'sticker'].includes(kind))
      fail('RESEARCH_ARGUMENT', '资料任务类型无效。');
    if (!this.assistant?.generateResearchText)
      fail('RESEARCH_CONFIGURATION', '请先配置研究用途的文字模型。');
    if ([...this.controllers.values()].length >= 3)
      fail('RESEARCH_BUSY', '已有资料任务进行中，请等待完成或停止原任务。');
    const packet = this.jobPacket(args, owner),
      projectId = args.projectId || '',
      request = text(args.request || '', '补充要求', 6000, true);
    this.project(projectId);
    const defaults = {
      digest:
        '从来源提炼选题候选。只输出 JSON 对象 {"candidates":[{"title":"标题","angle":"创作角度","reason":"对应来源依据","sourceUrl":"原始链接"}]}，最多 8 项，不虚构来源。',
      report:
        '按实际采集日期和已有互动快照分析账号变化。没有指标或历史时明确说明，不能把缺失值当 0。',
      style:
        '分析已取得文字的主题、句式、叙述语气与读者诉求，给出带来源例证的可迁移风格建议。不要把摘要当全文，也不要声称分析过图片。',
      article:
        '把这份来源整理成原创文章的选题角度与结构提纲，保留来源事实和不确定项；不要复刻原文，不声称文章已经发表。',
      sticker:
        '把来源转成一条图片选题，给出标题、观点、3:4 单张文字图片的排版与图像提示词。只输出方案文字，不声称图片已经生成。'
    };
    const job = this.put(
        'job',
        {
          kind,
          status: 'queued',
          ...packet,
          projectId,
          request,
          providerId: args.providerId || '',
          text: '',
          error: null
        },
        null,
        owner
      ),
      controller = new AbortController();
    this.controllers.set(job.id, controller);
    const task = Promise.resolve().then(async () => {
      let current = this.get('job', job.id, owner);
      try {
        this.assertOwner(owner);
        current = this.put('job', { ...current, status: 'running' }, undefined, owner);
        const result = await this.assistant.generateResearchText({
          providerId: args.providerId,
          snapshot: copy(packet.snapshot),
          request: defaults[kind] + '\n' + request,
          signal: controller.signal
        });
        if (controller.signal.aborted || this.closed) return;
        await this.authorizeOwner(owner);
        if (!result?.text?.trim()) fail('RESEARCH_EMPTY_OUTPUT', '模型没有返回可用文字。');
        const output = this.assistant.redact ? this.assistant.redact(result.text) : result.text;
        current = this.get('job', job.id, owner);
        this.put(
          'job',
          {
            ...current,
            status: 'complete',
            text: output,
            usage: result.usage || {},
            finishedAt: this.hub.stamp()
          },
          undefined,
          owner
        );
      } catch (e) {
        if (!this.closed && this.hub.account(false) === owner && !controller.signal.aborted) {
          const latest = this.get('job', job.id, owner);
          this.put(
            'job',
            {
              ...latest,
              status: 'failed',
              error: clean(this.assistant.redact?.(e.message) || e.message, 1200),
              finishedAt: this.hub.stamp()
            },
            undefined,
            owner
          );
        }
      } finally {
        this.controllers.delete(job.id);
      }
    });
    this.track(task);
    return this.publicJob(job);
  }
  publicJob(job) {
    const { snapshot, ...rest } = job;
    return copy(rest);
  }
  jobCancel(args = {}) {
    const job = this.get('job', args.id);
    if (!['queued', 'running'].includes(job.status)) return this.publicJob(job);
    this.controllers.get(job.id)?.abort();
    return this.publicJob(
      this.put('job', { ...job, status: 'cancelled', finishedAt: this.hub.stamp() }, undefined)
    );
  }
  async smartImages(args = {}) {
    const owner = this.owner(),
      epoch = this.epoch,
      topic = this.get('topic', args.topicId, owner),
      perGroup = Number(args.perGroup ?? 6);
    if (!Number.isInteger(perGroup) || perGroup < 1 || perGroup > 10)
      fail('RESEARCH_ARGUMENT', '每组图片数量应为 1—10。');
    if (!this.assistant?.generateResearchText)
      fail('RESEARCH_CONFIGURATION', '请先配置研究用途的文字模型。');
    const controller = new AbortController(),
      controllerId = 'smart:' + crypto.randomUUID();
    this.controllers.set(controllerId, controller);
    let result;
    try {
      result = await this.assistant.generateResearchText({
        providerId: args.providerId,
        snapshot: {
          title: topic.title,
          angle: topic.angle,
          source: topic.source,
          fullTextVerified: false
        },
        request:
          '为这个选题提取 3—5 组具体可见场景的搜图关键词。只输出 JSON 数组，每项是简短字符串，不带解释。',
        signal: controller.signal
      });
    } finally {
      this.controllers.delete(controllerId);
    }
    await this.authorizeOwner(owner, epoch);
    let queries;
    try {
      queries = JSON.parse(
        result.text
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
      );
    } catch {
      fail(
        'RESEARCH_IMAGE_KEYWORDS',
        '模型关键词不是有效数组，未发起图片查询；可直接输入关键词搜索。'
      );
    }
    if (
      !Array.isArray(queries) ||
      queries.length < 1 ||
      queries.length > 5 ||
      queries.some((q) => typeof q !== 'string' || !q.trim() || q.length > 200)
    )
      fail('RESEARCH_IMAGE_KEYWORDS', '关键词数量或格式无效，未自动扩大搜索。');
    const groups = [];
    for (const query of [...new Set(queries)]) {
      await this.authorizeOwner(owner, epoch);
      try {
        groups.push({ query, ...(await this.imageSearch({ query, count: perGroup })) });
      } catch (e) {
        this.assertOwner(owner);
        groups.push({
          query,
          items: [],
          error: { code: e.code || 'RESEARCH_FAILED', message: clean(e.message, 1000) }
        });
      }
    }
    return { ownerAccountId: owner, topicId: topic.id, topicTitle: topic.title, groups };
  }
  async dispatch(command, args = {}) {
    if (!args || typeof args !== 'object' || Array.isArray(args))
      fail('RESEARCH_ARGUMENT', '自媒体参数必须是对象。');
    if (command === 'research.media.catalog') return this.catalog();
    const owner = this.owner();
    if (!READ_ONLY.has(command)) await this.authorizeOwner(owner);
    let result;
    switch (command) {
      case 'research.media.state':
        return this.state();
      case 'research.media.hotboard':
        result = this.hotboard(args);
        break;
      case 'research.media.topics.list':
        return { items: this.rows('topic') };
      case 'research.media.topic.get':
        return this.get('topic', args.id);
      case 'research.media.topic.save':
        return this.topicSave(args);
      case 'research.media.topic.remove': {
        const old = this.get('topic', args.id);
        this.revision(old, args.expectedRevision);
        this.db
          .prepare("DELETE FROM research_media_records WHERE id=? AND owner=? AND kind='topic'")
          .run(old.id, old.ownerAccountId);
        return { removed: true, id: old.id, ownerAccountId: old.ownerAccountId };
      }
      case 'research.media.knowledge.save':
        return this.knowledgeSave(args);
      case 'research.media.knowledge.list':
        return { items: this.rows('knowledge') };
      case 'research.media.images.search':
        result = this.imageSearch(args);
        break;
      case 'research.media.images.smart':
        result = this.smartImages(args);
        break;
      case 'research.media.images.list':
        return {
          items: this.rows('image')
            .filter((i) => i.saved)
            .slice(0, 100)
        };
      case 'research.media.image.save':
        result = this.imageSave(args);
        break;
      case 'research.media.image.preview':
        return this.imagePreview(args);
      case 'research.media.image.thumbnail':
        result = this.imageThumbnail(args);
        break;
      case 'research.media.image.reference':
        result = this.imageReference(args);
        break;
      case 'research.media.image.redraw':
        result = this.imageRedraw(args);
        break;
      case 'research.media.topic.image.start':
        result = this.topicImageStart(args);
        break;
      case 'research.media.topic.image.refresh':
        result = this.topicImageRefresh(args);
        break;
      case 'research.media.style.adopt':
        return this.styleAdopt(args);
      case 'research.media.job.start':
        return this.jobStart(args);
      case 'research.media.job.get':
        return this.publicJob(this.get('job', args.id));
      case 'research.media.jobs.list':
        return {
          items: this.rows('job')
            .slice(0, 100)
            .map((j) => this.publicJob(j))
        };
      case 'research.media.job.cancel':
        return this.jobCancel(args);
      default:
        fail('RESEARCH_COMMAND', '未知自媒体情报操作。');
    }
    return this.track(result);
  }
  invalidate(reason = '账号或权限已变化，原任务已停止；原资料保留。') {
    this.epoch++;
    this.thumbnails.clear();
    for (const [id, controller] of this.controllers) {
      controller.abort();
      const row = this.db
        .prepare("SELECT json FROM research_media_records WHERE id=? AND kind='job'")
        .get(id);
      if (row) {
        const job = JSON.parse(row.json);
        if (['queued', 'running'].includes(job.status)) {
          job.status = 'interrupted';
          job.error = reason;
          job.finishedAt = this.hub.stamp();
          this.db
            .prepare('UPDATE research_media_records SET json=? WHERE id=?')
            .run(JSON.stringify(job), id);
        }
      }
    }
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.invalidate('软件关闭时任务尚未完成；原资料和输入保留。');
    this.closed = true;
    this.closePromise = Promise.allSettled([...this.active]);
    return this.closePromise;
  }
}
module.exports = {
  MediaResearchWorkspace,
  MEDIA_RESEARCH_COMMANDS,
  MEDIA_RESEARCH_READ_ONLY: READ_ONLY,
  HOTBOARDS
};
