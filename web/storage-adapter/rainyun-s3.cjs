'use strict';

/**
 * Rainyun ROS / S3-Compatible Zero-Dependency Storage Adapter (AWS SigV4)
 *
 * Designed for 墨鲤 (REIGNIX) Guangzhou backend & release tooling:
 * - Zero external npm dependencies (pure Node.js >= 20 crypto + fetch)
 * - Compatible with Rainyun ROS (Ceph RGW, https://storage.invalid, path-style)
 *   and seamlessly switchable to Alibaba OSS / Tencent COS / Cloudflare R2 via env vars.
 * - Supports:
 *   1. listBuckets / createBucket / ensureBucket
 *   2. putObject / headObject / deleteObject
 *   3. presignGetUrl (15-min anti-leech signed download links for 394MB installer & private media)
 *   4. presignPutUrl (browser direct upload from H5 without touching Guangzhou server bandwidth)
 */

const crypto = require('node:crypto');

const EMPTY_SHA256 = crypto.createHash('sha256').update('').digest('hex');

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, msg) {
  return crypto.createHmac('sha256', key).update(msg, 'utf8').digest();
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function encodeObjectKey(key) {
  return String(key)
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeRfc3986(seg))
    .join('/');
}

function formatAmzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

function assertSafeBucket(bucket) {
  if (typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('Invalid S3 bucket name: must be 3-63 lowercase letters, digits, dots, or hyphens.');
  }
}

function assertSafeKey(key) {
  if (typeof key !== 'string' || !key.trim() || key.length > 1024 || key.includes('..') || /[\x00-\x1f\x7f]/.test(key)) {
    throw new Error('Invalid S3 object key.');
  }
}

class RainyunS3Client {
  /**
   * @param {object} config
   * @param {string} config.endpoint e.g. 'https://storage.invalid'
   * @param {string} [config.region='us-east-1']
   * @param {string} config.accessKey
   * @param {string} config.secretKey
   * @param {boolean} [config.forcePathStyle=true] Rainyun Ceph RGW uses path-style by default
   * @param {string} [config.publicBaseUrl] Optional CDN / custom filed domain for public bucket
   * @param {number} [config.timeoutMs=30000]
   */
  constructor(config) {
    if (!config?.endpoint || !config?.accessKey || !config?.secretKey) {
      throw new Error('RainyunS3Client requires endpoint, accessKey, and secretKey.');
    }
    const parsed = new URL(config.endpoint);
    this.protocol = parsed.protocol;
    this.host = parsed.host;
    this.endpoint = `${parsed.protocol}//${parsed.host}`;
    this.region = config.region || 'us-east-1';
    this.accessKey = config.accessKey;
    this.secretKey = config.secretKey;
    this.forcePathStyle = config.forcePathStyle !== false;
    this.publicBaseUrl = config.publicBaseUrl ? config.publicBaseUrl.replace(/\/+$/, '') : '';
    this.timeoutMs = config.timeoutMs || 30000;
  }

  static fromEnv(env = process.env) {
    return new RainyunS3Client({
      endpoint: env.MOLI_S3_ENDPOINT,
      region: env.MOLI_S3_REGION || 'us-east-1',
      accessKey: env.MOLI_S3_ACCESS_KEY || '',
      secretKey: env.MOLI_S3_SECRET_KEY || '',
      forcePathStyle: env.MOLI_S3_PATH_STYLE !== 'false',
      publicBaseUrl: env.MOLI_S3_PUBLIC_CDN_URL || ''
    });
  }

  _signingKey(dateStamp) {
    const kDate = hmacSha256(`AWS4${this.secretKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }

  _buildTarget(bucket, key) {
    const cleanKey = key ? encodeObjectKey(key) : '';
    if (!bucket) {
      return { host: this.host, canonicalUri: '/', origin: this.endpoint };
    }
    assertSafeBucket(bucket);
    if (this.forcePathStyle) {
      const canonicalUri = cleanKey ? `/${bucket}/${cleanKey}` : `/${bucket}`;
      return { host: this.host, canonicalUri, origin: this.endpoint };
    }
    const host = `${bucket}.${this.host}`;
    const canonicalUri = cleanKey ? `/${cleanKey}` : '/';
    return { host, canonicalUri, origin: `${this.protocol}//${host}` };
  }

  signHeaders({ method, bucket = '', key = '', query = {}, extraHeaders = {}, payloadHash = EMPTY_SHA256, now = new Date() }) {
    const { host, canonicalUri, origin } = this._buildTarget(bucket, key);
    const { amzDate, dateStamp } = formatAmzDate(now);

    const queryPairs = Object.entries(query)
      .filter(([, v]) => v !== undefined && v !== null)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(String(v))}`);
    const canonicalQuery = queryPairs.join('&');

    const lowerHeaders = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) {
        lowerHeaders[k.toLowerCase()] = String(v).trim();
      }
    }

    const sortedKeys = Object.keys(lowerHeaders).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerHeaders[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      payloadHash
    ].join('\n');

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = crypto
      .createHmac('sha256', this._signingKey(dateStamp))
      .update(stringToSign, 'utf8')
      .digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const url = `${origin}${canonicalUri}${canonicalQuery ? '?' + canonicalQuery : ''}`;

    const headers = {};
    for (const [k, v] of Object.entries(lowerHeaders)) {
      if (k !== 'host') headers[k] = v;
    }
    headers.Authorization = authorization;
    return { url, headers, canonicalRequest, signature };
  }

  /**
   * Generate an AWS SigV4 Presigned URL (GET or PUT).
   * - For GET (installer / private media download): default expiresSec = 900 (15 min)
   * - For PUT (browser direct upload): default expiresSec = 600 (10 min)
   */
  presignUrl({
    method = 'GET',
    bucket,
    key,
    expiresSec = 900,
    contentType,
    downloadFilename,
    now = new Date()
  }) {
    assertSafeBucket(bucket);
    assertSafeKey(key);
    const boundedExp = Math.max(60, Math.min(7 * 86400, Math.floor(Number(expiresSec) || 900)));
    const { host, canonicalUri, origin } = this._buildTarget(bucket, key);
    const { amzDate, dateStamp } = formatAmzDate(now);
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;

    const signedHeaderMap = { host };
    if (method.toUpperCase() === 'PUT' && contentType) {
      signedHeaderMap['content-type'] = String(contentType).trim();
    }
    const sortedHeaderKeys = Object.keys(signedHeaderMap).sort();
    const signedHeaders = sortedHeaderKeys.join(';');
    const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${signedHeaderMap[k]}\n`).join('');

    const queryParams = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.accessKey}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(boundedExp),
      'X-Amz-SignedHeaders': signedHeaders
    };
    if (method.toUpperCase() === 'GET' && downloadFilename) {
      const safeName = String(downloadFilename).replace(/["\r\n\\]/g, '_');
      queryParams['response-content-disposition'] = `attachment; filename="${safeName}"`;
    }

    const sortedQuery = Object.entries(queryParams)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      sortedQuery,
      canonicalHeaders,
      signedHeaders,
      'UNSIGNED-PAYLOAD'
    ].join('\n');

    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = crypto
      .createHmac('sha256', this._signingKey(dateStamp))
      .update(stringToSign, 'utf8')
      .digest('hex');

    return {
      url: `${origin}${canonicalUri}?${sortedQuery}&X-Amz-Signature=${signature}`,
      method: method.toUpperCase(),
      expiresAt: new Date(now.getTime() + boundedExp * 1000).toISOString(),
      requiredHeaders: method.toUpperCase() === 'PUT' && contentType ? { 'Content-Type': contentType } : {}
    };
  }

  presignGetUrl(opts) {
    return this.presignUrl({ ...opts, method: 'GET' });
  }

  presignPutUrl(opts) {
    return this.presignUrl({ ...opts, method: 'PUT' });
  }

  publicObjectUrl(bucket, key) {
    assertSafeBucket(bucket);
    assertSafeKey(key);
    const encoded = encodeObjectKey(key);
    if (this.publicBaseUrl) return `${this.publicBaseUrl}/${encoded}`;
    return `${this.endpoint}/${bucket}/${encoded}`;
  }

  async _send({ method, bucket = '', key = '', query = {}, extraHeaders = {}, body }) {
    const buf = body === undefined || body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body);
    const payloadHash = buf ? sha256Hex(buf) : EMPTY_SHA256;
    const { url, headers } = this.signHeaders({ method, bucket, key, query, extraHeaders, payloadHash });
    const resp = await fetch(url, {
      method,
      headers,
      body: buf,
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    const text = method === 'HEAD' ? '' : await resp.text();
    return { status: resp.status, ok: resp.ok, headers: Object.fromEntries(resp.headers.entries()), body: text };
  }

  async listBuckets() {
    const res = await this._send({ method: 'GET' });
    if (!res.ok) throw new Error(`S3 ListBuckets failed (${res.status}): ${res.body.slice(0, 240)}`);
    const names = [];
    for (const m of res.body.matchAll(/<Name>([^<]+)<\/Name>/g)) names.push(m[1]);
    return { buckets: names, status: res.status };
  }

  async createBucket(bucket) {
    assertSafeBucket(bucket);
    const res = await this._send({ method: 'PUT', bucket });
    if (!res.ok && res.status !== 409) {
      throw new Error(`S3 CreateBucket(${bucket}) failed (${res.status}): ${res.body.slice(0, 240)}`);
    }
    return { bucket, created: res.status === 200, alreadyExists: res.status === 409 };
  }

  async putObject({ bucket, key, body, contentType = 'application/octet-stream', cacheControl, baseEtag }) {
    assertSafeBucket(bucket);
    assertSafeKey(key);
    const extraHeaders = { 'content-type': contentType };
    if (cacheControl) extraHeaders['cache-control'] = cacheControl;
    if (baseEtag === null) extraHeaders['if-none-match'] = '*';
    else if (baseEtag !== undefined) extraHeaders['if-match'] = baseEtag;
    const res = await this._send({ method: 'PUT', bucket, key, body, extraHeaders });
    if (baseEtag !== undefined && (res.status === 409 || res.status === 412)) {
      throw Object.assign(new Error('云存档已在其他窗口更新，已保留本地修改。请先导出备份，再刷新云存档。'),
        { status: 409, code: 'WORKSPACE_CONFLICT' });
    }
    if (!res.ok) throw new Error(`S3 PutObject(${bucket}/${key}) failed (${res.status}): ${res.body.slice(0, 240)}`);
    return { bucket, key, etag: res.headers.etag || '', status: res.status };
  }

  async headObject({ bucket, key }) {
    assertSafeBucket(bucket);
    assertSafeKey(key);
    const res = await this._send({ method: 'HEAD', bucket, key });
    return {
      exists: res.status === 200,
      status: res.status,
      contentLength: Number(res.headers['content-length'] || 0),
      contentType: res.headers['content-type'] || '',
      etag: res.headers.etag || ''
    };
  }

  async getObject({ bucket, key }) {
    assertSafeBucket(bucket);
    assertSafeKey(key);
    const { url, headers } = this.signHeaders({ method: 'GET', bucket, key });
    const resp = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (resp.status === 404) return { exists: false, status: 404, body: Buffer.alloc(0), contentType: '' };
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`S3 GetObject(${bucket}/${key}) failed (${resp.status}): ${errText.slice(0, 240)}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    return {
      exists: true,
      status: resp.status,
      body: buf,
      contentType: resp.headers.get('content-type') || 'application/octet-stream',
      etag: resp.headers.get('etag') || '',
      lastModified: resp.headers.get('last-modified') || ''
    };
  }

  async listObjects({ bucket, prefix = '', maxKeys = 100 }) {
    assertSafeBucket(bucket);
    const query = { 'list-type': '2', 'max-keys': String(Math.max(1, Math.min(1000, maxKeys))) };
    if (prefix) query.prefix = prefix;
    const res = await this._send({ method: 'GET', bucket, query });
    if (!res.ok) throw new Error(`S3 ListObjectsV2(${bucket}) failed (${res.status}): ${res.body.slice(0, 240)}`);
    const items = [];
    for (const block of res.body.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const inner = block[1];
      const key = inner.match(/<Key>([^<]+)<\/Key>/)?.[1] || '';
      const size = Number(inner.match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
      const lastModified = inner.match(/<LastModified>([^<]+)<\/LastModified>/)?.[1] || '';
      if (key) items.push({ key, size, lastModified });
    }
    return { bucket, prefix, items };
  }

  async deleteObject({ bucket, key }) {
    assertSafeBucket(bucket);
    assertSafeKey(key);
    const res = await this._send({ method: 'DELETE', bucket, key });
    if (!res.ok && res.status !== 204 && res.status !== 404) {
      throw new Error(`S3 DeleteObject(${bucket}/${key}) failed (${res.status}): ${res.body.slice(0, 240)}`);
    }
    return { bucket, key, deleted: true, status: res.status };
  }
}

module.exports = { RainyunS3Client, encodeObjectKey, assertSafeBucket, assertSafeKey };
