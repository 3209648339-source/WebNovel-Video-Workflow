const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { requiresIdempotencyKey } = require('./http-command-policy.cjs');
const { publicOperationError } = require('./public-operation-error.cjs');
const LOOPBACK_DRAIN_MS = 1000;
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avi': 'video/x-msvideo',
  '.svg': 'image/svg+xml'
};
function streamMedia(req, res, file, signal) {
  if (signal?.aborted) {
    res.destroy();
    return;
  }
  const size = fs.statSync(file).size;
  let start = 0,
    end = size - 1,
    status = 200;
  const headers = {
    'Content-Type': mime[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store'
  };
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (!m || (!m[1] && !m[2])) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    } else {
      start = Math.max(0, size - Number(m[2]));
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start > end ||
      start >= size
    ) {
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1);
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || !size) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  const interrupted = () => res.destroy();
  signal?.addEventListener('abort', interrupted, { once: true });
  stream.on('error', () => res.destroy());
  res.on('close', () => {
    signal?.removeEventListener('abort', interrupted);
    stream.destroy();
  });
  stream.pipe(res);
}
async function startServer(
  baseHost,
  {
    port = 0,
    uiDir = path.join(__dirname, '../ui'),
    workspace,
    discoveryDir = baseHost.dataDir,
    publicOperations
  } = {}
) {
  // A URL may be copied from a media element. Its read-only capability must
  // never authorize commands, account management, or arbitrary API reads.
  const token = crypto.randomBytes(32).toString('hex'),
    mediaToken = crypto.randomBytes(32).toString('hex');
  const scopeToken = (scope, key) =>
    scope ? crypto.createHmac('sha256', key).update(String(scope.identity)).digest('hex') : key;
  const send = (res, status, data) => {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  };
  const sendFailure = (res, status, code, message) =>
    send(res, status, { ok: false, error: { code, message } });
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const hostHeader = req.headers.host || '';
      if (!/^127\.0\.0\.1:\d+$/.test(hostHeader)) {
        sendFailure(res, 403, 'INVALID_HOST', '只接受本机连接');
        return;
      }
      if (req.headers.origin && req.headers.origin !== `http://${hostHeader}`) {
        sendFailure(res, 403, 'ORIGIN_NOT_ALLOWED', '拒绝跨站请求');
        return;
      }
      const teamPreview = /^\/team-preview\/([a-f0-9]{64})$/.exec(u.pathname);
      const privateAsset = /^\/assets\/[^/]+\/[^/]+$/.test(u.pathname);
      const localRoute = teamPreview || privateAsset || u.pathname.startsWith('/api/');
      const scope = localRoute && workspace ? workspace.capture() : null;
      const host = scope?.host || baseHost;
      const authorizedToken = scopeToken(scope, token),
        authorizedMedia = scopeToken(scope, mediaToken);
      if (scope && !scope.accountId && (teamPreview || privateAsset)) {
        sendFailure(res, 403, 'WORKSPACE_LOCKED', '请登录或在线刷新后读取当前账号的素材。');
        return;
      }
      if (
        scope?.offlineRead &&
        (u.pathname.startsWith('/api/') || (privateAsset && req.headers.authorization))
      ) {
        sendFailure(res, 403, 'WORKSPACE_OFFLINE_READ_ONLY', '离线工作区仅供本机桌面读取。');
        return;
      }
      if (teamPreview && ['GET', 'HEAD'].includes(req.method)) {
        const file = host.teamMaterials.previewFile(teamPreview[1]);
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        streamMedia(req, res, file, scope?.signal);
        return;
      }
      let managedSecret = null;
      if (u.pathname.startsWith('/api/') || privateAsset) {
        const authorization = (req.headers.authorization || '').replace(/^Bearer /, ''),
          mediaRequest = privateAsset && ['GET', 'HEAD'].includes(req.method),
          supplied = authorization || (mediaRequest ? u.searchParams.get('key') : ''),
          expected = authorization ? authorizedToken : authorizedMedia;
        const masterValid =
          supplied &&
          Buffer.byteLength(supplied) === Buffer.byteLength(expected) &&
          crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
        if (!masterValid && authorization && host.agentAccess) {
          host.agentAccess.authenticate(authorization);
          managedSecret = authorization;
          if (u.pathname !== '/api/command' || req.method !== 'POST') {
            sendFailure(res, 403, 'AGENT_PERMISSION', '此连接仅可通过命令接口访问授权内容。');
            return;
          }
        }
        if (masterValid && authorization && host.agentAccess && !host.agentAccess.legacyEnabled()) {
          sendFailure(
            res,
            401,
            'LEGACY_DISABLED',
            '旧版共享连接已停用。请在 REIGNIX 的 Agent 设置中新建独立连接，再用复制的 MCP 配置替换客户端里的旧配置。'
          );
          return;
        }
        if (
          !managedSecret &&
          (!supplied ||
            Buffer.byteLength(supplied) !== Buffer.byteLength(expected) ||
            !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)))
        ) {
          sendFailure(res, 401, 'UNAUTHORIZED', '本机访问凭据无效，请从当前软件重新打开。');
          return;
        }
      }
      if (u.pathname === '/api/media-access' && req.method === 'GET') {
        send(res, 200, { mediaToken: authorizedMedia });
        return;
      }
      if (u.pathname === '/api/command' && req.method === 'POST') {
        let size = 0;
        const chunks = [];
        for await (const c of req) {
          size += c.length;
          if (size > 2 * 1024 * 1024) {
            sendFailure(res, 413, 'REQUEST_TOO_LARGE', '请求内容过大');
            return;
          }
          chunks.push(c);
        }
        let parsed;
        try {
          const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
          parsed = JSON.parse(body);
        } catch {
          sendFailure(res, 400, 'INVALID_JSON', '请求必须是有效的 UTF-8 JSON');
          return;
        }
        const command = parsed?.command;
        if (scope) {
          workspace.assertCurrent(scope);
          if (typeof command === 'string' && command.startsWith('membership.')) {
            sendFailure(res, 403, 'DESKTOP_APPROVAL_REQUIRED', '请在 REIGNIX 桌面窗口管理登录。');
            return;
          }
        }
        // Permission changes and approval decisions require the trusted desktop
        // renderer IPC, never the bearer endpoint exposed to external agents.
        if (
          [
            'assistant.permissions.set',
            'assistant.approvals.respond',
            'assistant.sessions.delete'
          ].includes(command) ||
          (typeof command === 'string' && command.startsWith('membership.admin.'))
        ) {
          sendFailure(
            res,
            403,
            'DESKTOP_APPROVAL_REQUIRED',
            '请在 REIGNIX 桌面窗口管理账号、权限和会话删除。'
          );
          return;
        }
        if (['update.startup', 'update.defer'].includes(command)) {
          sendFailure(
            res,
            403,
            'DESKTOP_UPDATE_REQUIRED',
            '请在 REIGNIX 桌面窗口中选择更新时机，外部 Agent 不能代替你安排自动安装。'
          );
          return;
        }
        const key = req.headers['idempotency-key'];
        // Unknown operations are rejected before applying retry requirements.
        // Use the Host's actual catalog, so a new registered write still falls
        // under the default-key policy without another HTTP command list.
        if (
          typeof command !== 'string' ||
          (host.supportsCommand && !host.supportsCommand(command))
        ) {
          sendFailure(res, 400, 'UNKNOWN_COMMAND', '未开放这个操作，请查看 agent.catalog。');
          return;
        }
        const args = parsed.args === undefined ? {} : parsed.args;
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
          sendFailure(res, 400, 'INVALID_ARGUMENT', '参数必须是对象。');
          return;
        }
        if (requiresIdempotencyKey(command, args) && !key) {
          sendFailure(res, 400, 'KEY_REQUIRED', '修改操作必须提供 Idempotency-Key，避免重复执行。');
          return;
        }
        const grant = managedSecret ? host.agentAccess.authenticate(managedSecret) : null;
        const requestKey =
          grant && key
            ? crypto
                .createHash('sha256')
                .update(grant.id + '\0' + key)
                .digest('hex')
            : key;
        let result;
        const startedAt = Date.now();
        try {
          const context = {
            externalAgent: true,
            ...(managedSecret ? { agentAuthorization: { secret: managedSecret, key } } : {})
          };
          result = await (scope
            ? workspace.execute(command, args, requestKey, false, false, context, scope)
            : host.execute(command, args, requestKey, false, false, context));
          if (command === 'writing.resume' && result?.resumeOutcome?.status === 'action_required') {
            throw Object.assign(new Error(result.resumeOutcome.message), {
              code: 'WRITING_RESUME_ACTION_REQUIRED'
            });
          }
          if (grant) host.agentAccess.audit(grant.id, command, startedAt, 'ok');
        } catch (error) {
          if (grant && !scope?.signal.aborted)
            host.agentAccess.audit(grant.id, command, startedAt, error.code || 'FAILED');
          throw error;
        }
        const currentGrant = managedSecret ? host.agentAccess.authenticate(managedSecret) : null;
        if (currentGrant && command === 'agent.catalog')
          result = host.agentAccess.catalog(currentGrant, result);
        if (currentGrant && command === 'app.state' && result?.catalog)
          result = { ...result, catalog: host.agentAccess.catalog(currentGrant, result.catalog) };
        if (
          result &&
          ['chain.budget.list', 'chain.state', 'chain.run.get', 'chain.run.list'].includes(command)
        ) {
          // Desktop authorization identifiers enable paid work and are shared by the user explicitly.
          result = JSON.parse(
            JSON.stringify(result, (name, value) =>
              name === 'authorizationId' ? undefined : value
            )
          );
        }
        if (currentGrant?.projectId && command === 'request.list')
          result = {
            ...result,
            requests: result.requests.filter((item) => item.projectId === currentGrant.projectId)
          };
        send(res, 200, { ok: true, result });
        return;
      }
      if (privateAsset && ['GET', 'HEAD'].includes(req.method)) {
        const parts = u.pathname.split('/');
        if (parts.length !== 4) throw new Error('素材地址不正确');
        const f = host.store.resolveAsset(
          decodeURIComponent(parts[2]),
          decodeURIComponent(parts[3])
        );
        streamMedia(req, res, f, scope?.signal);
        return;
      }
      if (['GET', 'HEAD'].includes(req.method) && u.pathname === '/assets/admin-contact.png') {
        const contact = await publicOperations?.supportImage();
        if (res.destroyed) return;
        if (!contact || contact.disabled) {
          res.writeHead(404, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': contact.contentType,
          'Content-Length': contact.bytes.length,
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cross-Origin-Resource-Policy': 'same-origin'
        });
        res.end(req.method === 'HEAD' ? undefined : contact.bytes);
        return;
      }
      if (['GET', 'HEAD'].includes(req.method) && u.pathname === '/assets/admin-contact-meta.json') {
        const qq = await publicOperations?.contactQq?.();
        if (res.destroyed) return;
        const payload = Buffer.from(
          JSON.stringify({ qq: qq ?? null }),
          'utf8'
        );
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': payload.length,
          'Cache-Control': 'no-store',
          'Cross-Origin-Resource-Policy': 'same-origin'
        });
        res.end(req.method === 'HEAD' ? undefined : payload);
        return;
      }
      if (req.method === 'GET') {
        const rel = decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname);
        const f = path.resolve(uiDir, '.' + rel);
        if (!f.startsWith(path.resolve(uiDir) + path.sep)) {
          sendFailure(res, 403, 'PATH_NOT_ALLOWED', '路径不允许');
          return;
        }
        if (!fs.existsSync(f) || !fs.statSync(f).isFile()) {
          sendFailure(res, 404, 'NOT_FOUND', '不存在');
          return;
        }
        if (path.extname(f).toLowerCase() === '.mp4') {
          streamMedia(req, res, f);
          return;
        }
        // Local media previews can use blob URLs. Scripts stay same-origin.
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; frame-ancestors 'none'; object-src 'none'"
        );
        const stream = fs.createReadStream(f);
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        res.writeHead(200, {
          'Content-Type': mime[path.extname(f)] || 'application/octet-stream',
          'Cache-Control': 'no-store'
        });
        stream.pipe(res);
        return;
      }
      sendFailure(res, 404, 'NOT_FOUND', '未找到接口');
    } catch (e) {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status =
        e?.code === 'UNAUTHORIZED'
          ? 401
          : e?.code === 'AGENT_RATE_LIMIT'
            ? 429
            : [
                  'AGENT_PERMISSION',
                  'AGENT_READ_ONLY',
                  'AGENT_PROJECT_SCOPE',
                  'AGENT_VIDEO_PERMISSION',
                  'WORKSPACE_LOCKED'
                ].includes(e?.code)
              ? 403
              : e?.code === 'WRITING_RESUME_ACTION_REQUIRED' ||
                  e?.code === 'WORKSPACE_CHANGED' ||
                  String(e?.code).toLowerCase() === 'revision_conflict'
                ? 409
                : 400;
      send(res, status, {
        ok: false,
        error: publicOperationError(e)
      });
    }
  });
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`,
    processStartedAtMs = await require('./profile-process-lock.cjs').processStartTime(process.pid);
  const discovery = {
    version: 1,
    baseUrl,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    ...(processStartedAtMs ? { processStartedAtMs } : {})
  };
  const discoveryPath = path.join(discoveryDir, 'agent-connection.json');
  let publishedToken, closePromise;
  function removePublishedDiscovery() {
    if (!publishedToken) return;
    try {
      const current = JSON.parse(fs.readFileSync(discoveryPath, 'utf8'));
      if (
        current.pid === process.pid &&
        current.token === publishedToken &&
        current.baseUrl === baseUrl
      )
        fs.unlinkSync(discoveryPath);
    } catch {}
  }
  function writeDiscovery() {
    if (closePromise) return;
    const scope = workspace?.capture();
    if (scope?.offlineRead) {
      removePublishedDiscovery();
      return;
    }
    const currentToken = scopeToken(scope, token);
    const temporary = discoveryPath + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temporary, JSON.stringify({ ...discovery, token: currentToken }, null, 2), {
        mode: 0o600,
        flag: 'wx'
      });
      fs.renameSync(temporary, discoveryPath);
      publishedToken = currentToken;
    } finally {
      try {
        fs.unlinkSync(temporary);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  function close() {
    if (!closePromise)
      closePromise = new Promise((resolve) => {
        // Chromium can connect ahead of a request. Node's idle HTTP cleanup
        // does not include a socket that has not sent its first message.
        const deadline = setTimeout(() => {
          for (const socket of sockets) socket.destroy();
        }, LOOPBACK_DRAIN_MS);
        server.close(() => {
          clearTimeout(deadline);
          removePublishedDiscovery();
          resolve();
        });
        server.closeIdleConnections?.();
      });
    return closePromise;
  }
  try {
    writeDiscovery();
  } catch (error) {
    await close();
    throw error;
  }
  return {
    server,
    baseUrl,
    get token() {
      const scope = workspace?.capture();
      return scope?.offlineRead ? null : scopeToken(scope, token);
    },
    get mediaToken() {
      return scopeToken(workspace?.capture(), mediaToken);
    },
    discoveryPath,
    writeDiscovery,
    close
  };
}
module.exports = { startServer };
