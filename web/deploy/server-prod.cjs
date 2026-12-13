'use strict';

/**
 * 墨鲤（REIGNIX）电脑网页端 + 云存储 云作品服务（moli-web-app:8790）
 * - 零外部 npm 依赖，运行于非 root 只读容器（UID 1000）
 * - 静态托管 /app/dist（墨鲤电脑网页端 SPA）
 * - 承接 /reignix/api/web-storage/*（强校验内部 membership /api/me 登录态，严禁匿名或演示绕过）
 * - 云存储 凭据仅从只读受限密钥文件 /run/secrets/storage.env 加载
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { RainyunS3Client } = require('../storage-adapter/rainyun-s3.cjs');
const { WebCloudStorageService } = require('../storage-adapter/web-cloud-storage.cjs');

const PORT = Number(process.env.PORT || 8790);
const DIST_DIR = path.resolve(process.env.MOLI_DIST_DIR || '/app/dist');
const SECRET_FILE = process.env.MOLI_STORAGE_SECRET_FILE || '/run/secrets/storage.env';
const MEMBERSHIP_INTERNAL = (process.env.MOLI_MEMBERSHIP_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');

function loadEnvFile(filePath) {
  const out = {};
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    out[k] = v;
  }
  return out;
}

const secretEnv = loadEnvFile(SECRET_FILE);
if (!secretEnv.MOLI_S3_BUCKET?.trim() || !secretEnv.MOLI_S3_ENDPOINT?.trim())
  throw new Error('MOLI_S3_ENDPOINT and MOLI_S3_BUCKET must be explicitly configured');
const s3 = new RainyunS3Client({
  endpoint: secretEnv.MOLI_S3_ENDPOINT,
  region: secretEnv.MOLI_S3_REGION || 'us-east-1',
  accessKey: secretEnv.MOLI_S3_ACCESS_KEY,
  secretKey: secretEnv.MOLI_S3_SECRET_KEY,
  forcePathStyle: secretEnv.MOLI_S3_PATH_STYLE !== 'false'
});
const storage = new WebCloudStorageService({
  s3,
  bucket: secretEnv.MOLI_S3_BUCKET
});

// Cache tokenHash -> { userId, expiresAt } for 60s (never cache raw Bearer token)
const tokenCache = new Map();
const rateMap = new Map();

function checkRate(userId) {
  const now = Date.now();
  const win = rateMap.get(userId);
  if (!win || win.resetAt <= now) {
    rateMap.set(userId, { count: 1, resetAt: now + 60000 });
    return;
  }
  win.count += 1;
  if (win.count > 60) {
    throw Object.assign(new Error('云存档操作过于频繁，请稍后再试。'), { status: 429, code: 'RATE_LIMITED' });
  }
}

async function authenticateBearer(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) {
    throw Object.assign(new Error('请先登录墨鲤账号。'), { status: 401, code: 'LOGIN_REQUIRED' });
  }
  const token = auth.slice(7).trim();
  if (!token || token.length > 512) {
    throw Object.assign(new Error('登录凭证无效，请重新登录。'), { status: 401, code: 'LOGIN_REQUIRED' });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const cached = tokenCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.userId;
  }
  const resp = await fetch(`${MEMBERSHIP_INTERNAL}/api/me`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000)
  });
  if (!resp.ok) {
    tokenCache.delete(tokenHash);
    throw Object.assign(new Error('登录态已失效，请重新登录墨鲤账号。'), { status: 401, code: 'LOGIN_REQUIRED' });
  }
  const data = await resp.json().catch(() => null);
  const uid = data?.user?.id;
  if (!uid || typeof uid !== 'string') {
    throw Object.assign(new Error('无法验证账号身份。'), { status: 401, code: 'LOGIN_REQUIRED' });
  }
  if (tokenCache.size > 4096) tokenCache.clear();
  tokenCache.set(tokenHash, { userId: uid, expiresAt: Date.now() + 60000 });
  return uid;
}

function readRawBody(req, maxBytes = 21 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('上传文件超过 20MB 大小限制。'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readJsonBody(req, maxBytes = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('提交内容超过大小限制。'), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!total) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('JSON 格式无效。'), { status: 400, code: 'BAD_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin'
  });
  res.end(JSON.stringify(data));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2'
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Method Not Allowed');
  }
  const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let target = path.resolve(DIST_DIR, cleanRel);
  if (!target.startsWith(DIST_DIR + path.sep) && target !== DIST_DIR) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA history fallback only for non-asset navigation paths
    if (cleanRel.startsWith('assets/')) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    target = path.join(DIST_DIR, 'index.html');
  }
  const ext = path.extname(target).toLowerCase();
  const isHtml = ext === '.html';
  const isHashedAsset = cleanRel.startsWith('assets/') && /-[A-Za-z0-9_-]{6,}\.(js|css)$/.test(cleanRel);
  const stat = fs.statSync(target);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': isHtml ? 'no-store' : isHashedAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, service: 'moli-web-app' });
    }

    if (pathname.startsWith('/reignix/api/web-storage')) {
      const sub = pathname.slice('/reignix/api/web-storage'.length) || '/';
      const userId = await authenticateBearer(req);
      checkRate(userId);

      if (req.method === 'GET' && sub === '/status') {
        return sendJson(res, 200, await storage.getStatus(userId));
      }
      if (req.method === 'GET' && sub === '/workspace') {
        return sendJson(res, 200, await storage.loadWorkspace(userId));
      }
      if (req.method === 'PUT' && sub === '/workspace') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await storage.saveWorkspace(userId, body));
      }
      if (req.method === 'GET' && sub === '/covers') {
        return sendJson(res, 200, await storage.listCovers(userId));
      }
      if (req.method === 'POST' && sub === '/covers') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await storage.saveCover(userId, body));
      }
      if (req.method === 'DELETE' && sub.startsWith('/covers/')) {
        const coverId = decodeURIComponent(sub.slice('/covers/'.length));
        return sendJson(res, 200, await storage.deleteCover(userId, coverId));
      }
      if (req.method === 'GET' && sub === '/materials') {
        return sendJson(res, 200, await storage.listMaterials(userId));
      }
      if (req.method === 'POST' && sub === '/materials') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (ct.includes('application/json')) {
          const body = await readJsonBody(req, 28 * 1024 * 1024);
          const rawB64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
          const buffer = Buffer.from(rawB64, 'base64');
          return sendJson(
            res,
            200,
            await storage.uploadMaterial(userId, {
              filename: body.filename,
              buffer,
              category: body.category
            })
          );
        }
        const rawHeaderName = String(req.headers['x-moli-filename'] || 'material.txt');
        let filename = rawHeaderName;
        try {
          filename = decodeURIComponent(rawHeaderName);
        } catch {
          filename = rawHeaderName;
        }
        const category = String(req.headers['x-moli-category'] || 'general');
        const buffer = await readRawBody(req, 21 * 1024 * 1024);
        return sendJson(res, 200, await storage.uploadMaterial(userId, { filename, buffer, category }));
      }
      if (req.method === 'DELETE' && sub.startsWith('/materials/')) {
        const materialId = decodeURIComponent(sub.slice('/materials/'.length));
        return sendJson(res, 200, await storage.deleteMaterial(userId, materialId));
      }
      return sendJson(res, 404, { error: { code: 'NOT_FOUND', message: '云存储接口不存在。' } });
    }

    return serveStatic(req, res, pathname);
  } catch (err) {
    const status = err.status || 500;
    return sendJson(res, status, {
      error: { code: err.code || 'INTERNAL_ERROR', message: err.message || '服务处理失败。' }
    });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(JSON.stringify({ ok: true, service: 'moli-web-app', port: PORT }));
});
