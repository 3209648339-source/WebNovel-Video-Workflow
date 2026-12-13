'use strict';
const https = require('node:https'),
  zlib = require('node:zlib'),
  crypto = require('node:crypto'),
  dns = require('node:dns/promises'),
  net = require('node:net');
const douyin = require('./douyin-hot.cjs');
const { ResearchService, normalizeUrl } = require('./research.cjs');
const fail = (code, message) => Object.assign(new Error(message), { code });
function publicUrl(value) {
  return normalizeUrl(value);
}
function isProxyDnsPlaceholder(row) {
  const ip = row?.address;
  return (
    (row?.family === 4 && net.isIP(ip) === 4 && /^198\.(18|19)\./.test(ip)) ||
    (row?.family === 6 && net.isIP(ip) === 6 && /^2001:0*2:(?=:|0{1,4}:)/i.test(ip))
  );
}
async function resolvePublicDns(host) {
  const signal = AbortSignal.timeout(5000);
  const records = await Promise.all(
    [1, 28].map(async (type) => {
      const url = new URL('https://1.1.1.1/dns-query');
      url.search = new URLSearchParams({ name: host, type: String(type) });
      const response = await fetch(url, {
        headers: { Accept: 'application/dns-json' },
        redirect: 'error',
        signal
      });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('application/dns-json')) {
        await response.body?.cancel();
        throw Error('Public DNS response unavailable');
      }
      let length = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > 16384) throw Error('Public DNS response too large');
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (
        body.Status !== 0 || body.TC || body.Question?.length !== 1 ||
        body.Question[0].name?.toLowerCase().replace(/\.$/, '') !== host ||
        body.Question[0].type !== type
      )
        throw Error('Public DNS question or status mismatch');
      return (body.Answer || [])
        .filter((record) => [1, 28].includes(record.type))
        .map((record) => ({ address: record.data, family: record.type === 1 ? 4 : 6 }));
    })
  );
  return records.flat();
}
class PublicResearchTransport {
  constructor({
    requestImpl = https.request,
    lookupImpl = dns.lookup,
    publicDnsHosts = [],
    publicDnsLookup = resolvePublicDns,
    timeoutMs = 15000,
    maxBytes = 2 * 1024 * 1024,
    dnsCacheMs = 30000,
    now = () => Date.now()
  } = {}) {
    this.request = requestImpl;
    this.now = now;
    this.dnsCacheMs = Math.max(0, Math.min(60000, dnsCacheMs));
    this.dnsCache = new Map();
    this.timeout = Math.max(50, Math.min(20000, timeoutMs));
    this.maxBytes = Math.max(256, Math.min(4 * 1024 * 1024, maxBytes));
    this.resolver = new ResearchService({ lookupImpl, timeoutMs: this.timeout });
    this.publicDnsHosts = new Set(publicDnsHosts);
    this.publicResolver = new ResearchService({
      lookupImpl: async (host, options) => {
        const rows = await lookupImpl(host, options);
        // Some local proxies synthesize benchmark-range DNS answers. The ranking
        // still requires a checked public address and normal TLS verification.
        if (Array.isArray(rows) && rows.length && rows.every(isProxyDnsPlaceholder))
          return publicDnsLookup(host);
        return rows;
      },
      timeoutMs: this.timeout
    });
    this.pending = new Set();
    this.closed = false;
  }
  async get(value, { registeredSource = false } = {}) {
    if (this.closed) throw fail('RESEARCH_CLOSED', '情报服务已关闭。');
    let u = publicUrl(value);
    const started = Date.now(),
      deadline = started + this.timeout,
      redirects = [];
    for (let n = 0; n < 4; n++) {
      const pinned = await this.address(u, deadline, n > 0, registeredSource),
        r = await this.download(u, pinned, deadline);
      if (!r.redirect) return { ...r, url: u.href, requestedUrl: value, redirects };
      if (n === 3) throw fail('RESEARCH_REDIRECT_LIMIT', '来源跳转次数过多。');
      const next = publicUrl(new URL(r.redirect, u).href);
      redirects.push({ from: u.href, to: next.href });
      u = next;
    }
    throw fail('RESEARCH_REDIRECT_LIMIT', '来源跳转次数过多。');
  }
  async address(u, deadline, refresh = false, registeredSource = false) {
    const usePublicDns = registeredSource && this.publicDnsHosts.has(u.hostname),
      resolver = usePublicDns ? this.publicResolver : this.resolver,
      key = (usePublicDns ? 'registered:' : '') + u.hostname,
      cached = this.dnsCache.get(key);
    if (!refresh && cached && cached.expiresAt > this.now()) return cached.value;
    const value = await resolver.addresses(u, deadline);
    if (this.closed) throw fail('RESEARCH_CLOSED', '情报服务已关闭。');
    if (this.dnsCache.size >= 256) this.dnsCache.delete(this.dnsCache.keys().next().value);
    this.dnsCache.set(key, { value, expiresAt: this.now() + this.dnsCacheMs });
    return value;
  }
  download(u, pinned, deadline) {
    return new Promise((resolve, reject) => {
      let req,
        res,
        stream,
        timer,
        done = false,
        bytes = 0,
        compressed = 0;
      const chunks = [];
      const finish = (error, result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.pending.delete(cancel);
        if (error) {
          stream?.destroy();
          res?.destroy();
          req?.destroy();
          reject(error);
        } else resolve(result);
      };
      const cancel = () => finish(fail('RESEARCH_CLOSED', '情报请求已停止。'));
      this.pending.add(cancel);
      if (this.closed) {
        cancel();
        return;
      }
      timer = setTimeout(
        () => finish(fail('RESEARCH_TIMEOUT', '公开来源读取超时，已保留上次快照。')),
        Math.max(1, deadline - Date.now())
      );
      try {
        req = this.request(
          u,
          {
            method: 'GET',
            agent: false,
            rejectUnauthorized: true,
            family: pinned.family,
            lookup: (host, opts, cb) => {
              if (host.replace(/^\[|\]$/g, '') !== u.hostname.replace(/^\[|\]$/g, ''))
                return cb(fail('RESEARCH_DNS', '域名不一致。'));
              if (opts?.all) cb(null, [pinned]);
              else cb(null, pinned.address, pinned.family);
            },
            headers: {
              'User-Agent': 'Mozilla/5.0 ShengjiangStudio/PublicResearch',
              Accept:
                'application/json,application/rss+xml,application/atom+xml,text/xml,text/html;q=0.9,*/*;q=0.5',
              'Accept-Encoding': 'identity',
              ...(u.href === douyin.WEB ? { Accept: 'application/json', Referer: douyin.PAGE } : {})
            }
          },
          (response) => {
            res = response;
            if (done) {
              res.destroy();
              return;
            }
            const status = Number(res.statusCode);
            if ([301, 302, 303, 307, 308].includes(status)) {
              const redirect = res.headers.location;
              res.destroy();
              if (typeof redirect !== 'string')
                finish(fail('RESEARCH_REDIRECT', '来源跳转缺少地址。'));
              else finish(null, { redirect });
              return;
            }
            if (status !== 200) {
              res.destroy();
              const e = fail(
                [202, 401, 403, 412].includes(status)
                  ? 'RESEARCH_LOGIN_REQUIRED'
                  : status === 429
                    ? 'RESEARCH_RATE_LIMIT'
                    : 'RESEARCH_HTTP',
                '公开来源返回 HTTP ' + status + '；未读取浏览器 Cookie 或绕过验证。'
              );
              e.status = status;
              finish(e);
              return;
            }
            const ct = String(res.headers['content-type'] || '');
            if (
              !/^(?:application\/(?:json|rss\+xml|atom\+xml|xml)|text\/(?:html|plain|xml)|application\/xhtml\+xml)(?:\s*;|$)/i.test(
                ct
              )
            ) {
              res.destroy();
              finish(fail('RESEARCH_CONTENT_TYPE', '来源不是JSON、网页或RSS文本。'));
              return;
            }
            const declared = Number(res.headers['content-length']);
            if (Number.isFinite(declared) && declared > this.maxBytes) {
              finish(fail('RESEARCH_SIZE', '来源超过本次大小上限。'));
              return;
            }
            const enc = String(res.headers['content-encoding'] || 'identity').toLowerCase();
            stream =
              enc === 'identity'
                ? res
                : enc === 'gzip'
                  ? zlib.createGunzip()
                  : enc === 'br'
                    ? zlib.createBrotliDecompress()
                    : enc === 'deflate'
                      ? zlib.createInflate()
                      : null;
            if (!stream) {
              finish(fail('RESEARCH_ENCODING', '来源压缩方式不支持。'));
              return;
            }
            if (stream !== res) {
              res.on('data', (c) => {
                compressed += c.length;
                if (compressed > this.maxBytes)
                  finish(fail('RESEARCH_SIZE', '来源超过本次大小上限。'));
              });
              res.pipe(stream);
            }
            stream.on('data', (c) => {
              bytes += c.length;
              if (bytes > this.maxBytes) {
                finish(fail('RESEARCH_SIZE', '来源超过本次大小上限。'));
                return;
              }
              chunks.push(c);
            });
            stream.on('error', () => finish(fail('RESEARCH_NETWORK', '来源读取中断。')));
            res.on('error', () => finish(fail('RESEARCH_NETWORK', '来源连接中断。')));
            res.on('aborted', () =>
              finish(fail('RESEARCH_INCOMPLETE', '公开来源传输中断，不能作为完整结果。'))
            );
            stream.on('end', () => {
              if (done) return;
              const body = Buffer.concat(chunks);
              let text;
              try {
                const meta = /^(?:text\/html|application\/xhtml\+xml)/i.test(ct)
                  ? body
                      .subarray(0, 8192)
                      .toString('latin1')
                      .match(/<meta[^>]+charset\s*=\s*["']?([^\s"'/>;]+)/i)?.[1]
                  : null;
                text = new TextDecoder(
                  ct.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1] || meta || 'utf-8',
                  { fatal: true }
                ).decode(body);
              } catch {
                finish(fail('RESEARCH_CHARSET', '来源编码无法可靠读取。'));
                return;
              }
              finish(null, {
                text,
                contentType: ct,
                bytes: body.length,
                sha256: crypto.createHash('sha256').update(body).digest('hex'),
                responseDate: res.headers.date || null,
                status
              });
            });
          }
        );
        req.on('error', () =>
          finish(fail('RESEARCH_NETWORK', '公开来源连接失败，未使用付费接口。'))
        );
        req.end();
      } catch {
        finish(fail('RESEARCH_NETWORK', '公开来源请求失败。'));
      }
    });
  }
  close() {
    this.closed = true;
    this.dnsCache.clear();
    for (const cancel of [...this.pending]) cancel();
  }
}
module.exports = { PublicResearchTransport, publicUrl };
