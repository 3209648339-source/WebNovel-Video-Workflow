'use strict';

/**
 * 墨鲤（REIGNIX）网页端全量云作品、封面与创作资料存储服务（对接云存储）
 *
 * 架构边界（严格遵循 2026-12-08 拍板）：
 * - 桌面端作品与本地素材：100% 保留在用户本地电脑硬盘，不占用云存储；
 * - 网页端所有用户产出与上传资料，全部按不可变用户 ID 哈希目录严格隔离，存入云存储：
 *   - moli-web/users/<uidHash>/workspace.json           （小说/角色卡/章节/剧本/视频分镜/剪辑方案/创作规则/Agent配置/打卡）
 *   - moli-web/users/<uidHash>/covers/<coverId>.png     （AI 3:4 封面图与视频关键帧）
 *   - moli-web/users/<uidHash>/materials/<fileId>.<ext> （用户上传的参考资料/设定集/文档/参考图/音视频素材）
 *   - moli-web/users/<uidHash>/materials-index.json     （中文原文件名与分类索引）
 * - 桶公共访问永久保持关闭；所有文件读取均由服务端即时签发 15 分钟限时私有 URL。
 */

const crypto = require('node:crypto');
const path = require('node:path');
const { RainyunS3Client } = require('./rainyun-s3.cjs');

const MAX_WORKSPACE_BYTES = 15 * 1024 * 1024; // 15 MB JSON
const MAX_COVER_BYTES = 10 * 1024 * 1024; // 10 MB 单张封面/关键帧
const MAX_COVERS_PER_USER = 100;
const MAX_MATERIAL_BYTES = 20 * 1024 * 1024; // 20 MB 单份创作资料
const MAX_MATERIALS_PER_USER = 200;

const ALLOWED_MATERIAL_EXT = new Map([
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.csv', 'text/csv; charset=utf-8'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.rtf', 'application/rtf'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm']
]);

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

// 每张目录各自检查编号。无论请求来自哪个客户端，整份存档通过前都不触碰旧对象。
function validCollection(rows, validItem) {
  if (!Array.isArray(rows)) return false;
  const ids = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id) || !validItem(row)) return false;
    ids.add(row.id);
  }
  return true;
}

function validWritingData(payload) {
  const validText = (item) => typeof item.title === 'string' && typeof item.content === 'string';
  return validCollection(payload.novelProjects, (project) =>
    (project.kind === 'short' || project.kind === 'long') &&
    ['title', 'genre', 'premise', 'characters'].every((k) => project[k] === undefined || typeof project[k] === 'string') &&
    validCollection(project.chapters, validText)
  ) && validCollection(payload.scriptEpisodes, validText);
}

function userNamespace(userId) {
  if (typeof userId !== 'string' || !userId.trim()) throw fail(401, 'LOGIN_REQUIRED', '请先登录墨鲤账号。');
  if (userId === 'demo-preview-user') return 'moli-web/demo-preview';
  const digest = crypto.createHash('sha256').update(`moli-web-v1:${userId.trim()}`).digest('hex').slice(0, 24);
  return `moli-web/users/${digest}`;
}

class WebCloudStorageService {
  /**
   * @param {object} opts
   * @param {RainyunS3Client} opts.s3
   * @param {string} [opts.bucket='demo-workspace']
   */
  constructor({ s3, bucket = 'demo-workspace' }) {
    if (!s3) throw new Error('WebCloudStorageService requires RainyunS3Client');
    if (!bucket?.trim()) throw new Error('MOLI_S3_BUCKET is required');
    this.s3 = s3;
    this.bucket = bucket;
  }

  static fromEnv(env = process.env) {
    const ak = (env.MOLI_S3_ACCESS_KEY || '').trim();
    const sk = (env.MOLI_S3_SECRET_KEY || '').trim();
    if (!ak || !sk) return null;
    const s3 = RainyunS3Client.fromEnv(env);
    return new WebCloudStorageService({
      s3,
      bucket: (env.MOLI_S3_BUCKET || env.MOLI_S3_PRIVATE_BUCKET || '').trim()
    });
  }

  workspaceKey(userId) {
    return `${userNamespace(userId)}/workspace.json`;
  }

  coverPrefix(userId) {
    return `${userNamespace(userId)}/covers/`;
  }

  materialPrefix(userId) {
    return `${userNamespace(userId)}/materials/`;
  }

  materialIndexKey(userId) {
    return `${userNamespace(userId)}/materials-index.json`;
  }

  async getStatus(userId) {
    const ns = userNamespace(userId);
    const wsKey = this.workspaceKey(userId);
    const [head, coverList, matList] = await Promise.all([
      this.s3.headObject({ bucket: this.bucket, key: wsKey }),
      this.s3.listObjects({ bucket: this.bucket, prefix: this.coverPrefix(userId), maxKeys: MAX_COVERS_PER_USER + 5 }),
      this.s3.listObjects({ bucket: this.bucket, prefix: this.materialPrefix(userId), maxKeys: MAX_MATERIALS_PER_USER + 5 })
    ]);
    const workspaceBytes = head.contentLength || 0;
    const coverBytes = coverList.items.reduce((sum, x) => sum + (x.size || 0), 0);
    const materialBytes = matList.items.reduce((sum, x) => sum + (x.size || 0), 0);
    return {
      enabled: true,
      provider: 'rainyun-ros',
      region: this.s3.region,
      bucket: this.bucket,
      publicAccess: false,
      userPrefix: `${ns}/`,
      workspaceExists: head.exists,
      workspaceBytes,
      coverCount: coverList.items.length,
      coverBytes,
      coverQuota: MAX_COVERS_PER_USER,
      materialCount: matList.items.length,
      materialBytes,
      materialQuota: MAX_MATERIALS_PER_USER,
      totalBytes: workspaceBytes + coverBytes + materialBytes
    };
  }

  async loadWorkspace(userId) {
    const wsKey = this.workspaceKey(userId);
    const obj = await this.s3.getObject({ bucket: this.bucket, key: wsKey });
    if (!obj.exists) {
      return { exists: false, bucket: this.bucket, workspace: null };
    }
    const parsed = JSON.parse(obj.body.toString('utf8'));
    return {
      exists: true,
      bucket: this.bucket,
      bytes: obj.body.length,
      etag: obj.etag,
      lastModified: obj.lastModified,
      workspace: parsed
    };
  }

  async saveWorkspace(userId, payload) {
    const wsKey = this.workspaceKey(userId);
    const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!isRecord(payload) || !Array.isArray(payload.novelProjects) || !Array.isArray(payload.scriptEpisodes) ||
        ![undefined, 1, 2, 3].includes(payload.schemaVersion) ||
        ![undefined, 'boutique', 'sinking-ai', 'interactive'].includes(payload.scriptStyle) ||
        (payload.scriptTitle !== undefined && typeof payload.scriptTitle !== 'string') ||
        (payload.videoPlans !== undefined && !Array.isArray(payload.videoPlans)) ||
        (payload.editPlans !== undefined && !Array.isArray(payload.editPlans)) ||
        (payload.settings !== undefined && !isRecord(payload.settings))) {
      throw fail(400, 'WEB_STORAGE_INVALID', '云存档数据格式无效，未覆盖原存档。');
    }
    // 兼容没有版本字段的旧客户端首次建档。更新原存档时不能通过降级版本跳过校验。
    if ((payload.schemaVersion === 3 || payload.baseEtag != null) && !validWritingData(payload)) {
      throw fail(400, 'WEB_STORAGE_INVALID', '小说、章节或剧本分集的编号或内容格式无效，未覆盖原存档。');
    }
    const rawSettings = payload.settings ?? {};
    if ((rawSettings.customRules !== undefined && typeof rawSettings.customRules !== 'string') ||
        (rawSettings.agentRoles !== undefined && !isRecord(rawSettings.agentRoles)) ||
        (rawSettings.checkedDays !== undefined &&
          (!Array.isArray(rawSettings.checkedDays) || rawSettings.checkedDays.some((d) => typeof d !== 'string')))) {
      throw fail(400, 'WEB_STORAGE_INVALID', '创作设置格式无效，未覆盖原存档。');
    }
    // 无版本的旧客户端只可新建。已有存档要求携带上次读取的版本，避免旧页面覆盖新作品。
    const baseEtag = payload.baseEtag ?? null;
    if (baseEtag !== null && (typeof baseEtag !== 'string' || !/^(?:"[A-Za-z0-9._:+/-]{1,256}"|[A-Za-z0-9._:+/-]{1,256})$/.test(baseEtag))) {
      throw fail(400, 'WEB_STORAGE_INVALID', '云存档版本标识无效。');
    }
    const clean = {
      schemaVersion: 3,
      savedAt: new Date().toISOString(),
      novelProjects: payload.novelProjects,
      scriptTitle: payload.scriptTitle ?? '',
      scriptStyle: payload.scriptStyle ?? 'sinking-ai',
      scriptEpisodes: payload.scriptEpisodes,
      videoPlans: payload.videoPlans ?? [],
      editPlans: payload.editPlans ?? [],
      settings: {
        customRules: rawSettings.customRules ?? '',
        agentRoles: rawSettings.agentRoles ?? {},
        checkedDays: rawSettings.checkedDays ?? []
      }
    };
    const buf = Buffer.from(JSON.stringify(clean), 'utf8');
    if (buf.length > MAX_WORKSPACE_BYTES) {
      throw fail(413, 'WEB_STORAGE_TOO_LARGE', '云存档超过 15MB 单账号上限，请先导出归档旧作品。');
    }
    const head = await this.s3.headObject({ bucket: this.bucket, key: wsKey });
    if ((!head.exists && head.status !== 404) || (head.exists && !head.etag)) {
      throw fail(503, 'WORKSPACE_VERSION_UNKNOWN', '暂时无法确认云存档版本，已暂停写入。');
    }
    if ((head.exists ? head.etag : null) !== baseEtag) {
      throw fail(409, 'WORKSPACE_CONFLICT', '云存档版本已变，已保留本地修改。请先导出备份，再刷新云存档。');
    }
    const put = await this.s3.putObject({
      bucket: this.bucket,
      key: wsKey,
      baseEtag,
      body: buf,
      contentType: 'application/json; charset=utf-8'
    });
    return {
      ok: true,
      bucket: this.bucket,
      key: wsKey,
      bytes: buf.length,
      etag: put.etag,
      savedAt: clean.savedAt,
      novelCount: clean.novelProjects.length,
      episodeCount: clean.scriptEpisodes.length,
      videoPlanCount: clean.videoPlans.length,
      editPlanCount: clean.editPlans.length
    };
  }

  async listCovers(userId) {
    const prefix = this.coverPrefix(userId);
    const listed = await this.s3.listObjects({ bucket: this.bucket, prefix, maxKeys: MAX_COVERS_PER_USER });
    const items = listed.items
      .sort((a, b) => (a.lastModified < b.lastModified ? 1 : -1))
      .map((item) => {
        const filename = item.key.slice(prefix.length);
        const signed = this.s3.presignGetUrl({ bucket: this.bucket, key: item.key, expiresSec: 900 });
        return {
          id: filename,
          size: item.size,
          lastModified: item.lastModified,
          signedUrl: signed.url,
          expiresAt: signed.expiresAt
        };
      });
    return { bucket: this.bucket, items };
  }

  async saveCover(userId, { dataUrl, title = 'cover' }) {
    if (typeof dataUrl !== 'string') throw fail(400, 'COVER_INVALID', '缺少有效的封面图片数据。');
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
    if (!match) throw fail(400, 'COVER_FORMAT', '仅支持 PNG / JPEG / WebP 图片。');
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const mime = `image/${match[1]}`;
    const buf = Buffer.from(match[2], 'base64');
    if (!buf.length || buf.length > MAX_COVER_BYTES) {
      throw fail(413, 'COVER_TOO_LARGE', '单张图片不可超过 10MB。');
    }

    const prefix = this.coverPrefix(userId);
    const existing = await this.s3.listObjects({ bucket: this.bucket, prefix, maxKeys: MAX_COVERS_PER_USER + 1 });
    if (existing.items.length >= MAX_COVERS_PER_USER) {
      throw fail(409, 'COVER_QUOTA_FULL', `每位用户云端最多保存 ${MAX_COVERS_PER_USER} 张封面/关键帧，请先清理旧图。`);
    }

    const safeTag = String(title || 'cover')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 24) || 'cover';
    const coverId = `${Date.now()}-${safeTag}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    const key = `${prefix}${coverId}`;

    await this.s3.putObject({
      bucket: this.bucket,
      key,
      body: buf,
      contentType: mime,
      cacheControl: 'private, max-age=3600'
    });
    const signed = this.s3.presignGetUrl({
      bucket: this.bucket,
      key,
      expiresSec: 900,
      downloadFilename: coverId
    });
    return {
      ok: true,
      id: coverId,
      key,
      bucket: this.bucket,
      bytes: buf.length,
      signedUrl: signed.url,
      expiresAt: signed.expiresAt
    };
  }

  async deleteCover(userId, coverId) {
    if (typeof coverId !== 'string' || !/^[A-Za-z0-9._-]{4,96}$/.test(coverId) || coverId.includes('..')) {
      throw fail(400, 'COVER_ID_INVALID', '封面编号无效。');
    }
    const key = `${this.coverPrefix(userId)}${coverId}`;
    await this.s3.deleteObject({ bucket: this.bucket, key });
    return { ok: true, id: coverId, deleted: true };
  }

  async _loadMaterialIndex(userId) {
    const idxKey = this.materialIndexKey(userId);
    const obj = await this.s3.getObject({ bucket: this.bucket, key: idxKey });
    if (!obj.exists) return {};
    try {
      const parsed = JSON.parse(obj.body.toString('utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  async _saveMaterialIndex(userId, map) {
    const idxKey = this.materialIndexKey(userId);
    await this.s3.putObject({
      bucket: this.bucket,
      key: idxKey,
      body: Buffer.from(JSON.stringify(map), 'utf8'),
      contentType: 'application/json; charset=utf-8'
    });
  }

  async listMaterials(userId) {
    const prefix = this.materialPrefix(userId);
    const [listed, indexMap] = await Promise.all([
      this.s3.listObjects({ bucket: this.bucket, prefix, maxKeys: MAX_MATERIALS_PER_USER }),
      this._loadMaterialIndex(userId)
    ]);
    const items = listed.items
      .sort((a, b) => (a.lastModified < b.lastModified ? 1 : -1))
      .map((item) => {
        const id = item.key.slice(prefix.length);
        const meta = indexMap[id] || {};
        const ext = path.extname(id).toLowerCase();
        const originalName = typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id;
        const mimeType = typeof meta.mimeType === 'string' ? meta.mimeType : ALLOWED_MATERIAL_EXT.get(ext) || 'application/octet-stream';
        const category = typeof meta.category === 'string' ? meta.category : 'general';
        const isImage = mimeType.startsWith('image/');
        const signed = this.s3.presignGetUrl({
          bucket: this.bucket,
          key: item.key,
          expiresSec: 900,
          downloadFilename: isImage ? undefined : id
        });
        return {
          id,
          key: item.key,
          name: originalName,
          ext,
          mimeType,
          category,
          size: item.size,
          lastModified: meta.uploadedAt || item.lastModified,
          signedUrl: signed.url,
          expiresAt: signed.expiresAt
        };
      });
    return { bucket: this.bucket, prefix, items };
  }

  async uploadMaterial(userId, { filename, buffer, category = 'general' }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) {
      throw fail(400, 'MATERIAL_EMPTY', '上传文件内容为空。');
    }
    if (buffer.length > MAX_MATERIAL_BYTES) {
      throw fail(413, 'MATERIAL_TOO_LARGE', '单份创作资料不可超过 20MB。');
    }
    const rawName = String(filename || 'untitled.txt').replace(/[\\/\r\n\0]/g, '').trim().slice(0, 120) || 'untitled.txt';
    const ext = path.extname(rawName).toLowerCase();
    const safeMime = ALLOWED_MATERIAL_EXT.get(ext);
    if (!safeMime) {
      throw fail(
        400,
        'MATERIAL_TYPE_DENIED',
        `暂不支持 ${ext || '无后缀'} 文件，请上传 txt/md/json/csv/pdf/doc/docx/png/jpg/webp/mp3/wav/mp4 格式。`
      );
    }

    const prefix = this.materialPrefix(userId);
    const existing = await this.s3.listObjects({ bucket: this.bucket, prefix, maxKeys: MAX_MATERIALS_PER_USER + 1 });
    if (existing.items.length >= MAX_MATERIALS_PER_USER) {
      throw fail(409, 'MATERIAL_QUOTA_FULL', `每位用户最多上传 ${MAX_MATERIALS_PER_USER} 份云端创作资料，请先清理旧资料。`);
    }

    const safeCat = ['novel-ref', 'character', 'script-ref', 'media', 'general'].includes(category) ? category : 'general';
    const id = `${Date.now()}-${crypto.randomBytes(5).toString('hex')}${ext}`;
    const key = `${prefix}${id}`;

    await this.s3.putObject({
      bucket: this.bucket,
      key,
      body: buffer,
      contentType: safeMime,
      cacheControl: 'private, max-age=3600'
    });

    const uploadedAt = new Date().toISOString();
    const idx = await this._loadMaterialIndex(userId);
    idx[id] = {
      name: rawName,
      mimeType: safeMime,
      category: safeCat,
      size: buffer.length,
      uploadedAt
    };
    await this._saveMaterialIndex(userId, idx);

    const isImage = safeMime.startsWith('image/');
    const signed = this.s3.presignGetUrl({
      bucket: this.bucket,
      key,
      expiresSec: 900,
      downloadFilename: isImage ? undefined : id
    });

    return {
      ok: true,
      id,
      key,
      bucket: this.bucket,
      name: rawName,
      ext,
      mimeType: safeMime,
      category: safeCat,
      bytes: buffer.length,
      uploadedAt,
      signedUrl: signed.url,
      expiresAt: signed.expiresAt
    };
  }

  async deleteMaterial(userId, materialId) {
    if (typeof materialId !== 'string' || !/^[A-Za-z0-9._-]{4,96}$/.test(materialId) || materialId.includes('..')) {
      throw fail(400, 'MATERIAL_ID_INVALID', '资料编号无效。');
    }
    const key = `${this.materialPrefix(userId)}${materialId}`;
    await this.s3.deleteObject({ bucket: this.bucket, key });
    const idx = await this._loadMaterialIndex(userId);
    if (idx[materialId]) {
      delete idx[materialId];
      await this._saveMaterialIndex(userId, idx);
    }
    return { ok: true, id: materialId, deleted: true };
  }
}

module.exports = { WebCloudStorageService, userNamespace };
