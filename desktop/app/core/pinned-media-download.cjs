'use strict';
const https = require('node:https');
const http = require('node:http');
const net = require('node:net');
const zlib = require('node:zlib');
const { isPublicAddress } = require('./research.cjs');
const error = (code, message) => Object.assign(new Error(message), { code });
const cancelled = (signal) =>
  signal?.reason?.code === 'MEDIA_TIMEOUT'
    ? signal.reason
    : error('GENERATION_CANCELLED', '已停止本地下载');

// DNS cannot itself be aborted on all supported runtimes. Stop waiting and never
// start a socket when the operation expires; a late DNS result is discarded.
function abortable(promise, signal) {
  if (signal?.aborted) return Promise.reject(cancelled(signal));
  return new Promise((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(cancelled(signal));
    };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        signal?.aborted ? reject(cancelled(signal)) : resolve(value);
      },
      (reason) => {
        cleanup();
        reject(reason);
      }
    );
  });
}

// The socket consumes only the already checked DNS answers. Keep the URL host
// for Host/SNI/certificate verification, use no shared agent, and never follow
// redirects (a credential-bearing Google Files URL must not escape its origin).
function downloadPinnedMedia(
  value,
  { addresses, headers = {}, signal, maxBytes, onProgress, requestImpl, allowLocal = false } = {}
) {
  return new Promise((resolve, reject) => {
    const u = new URL(value),
      host = u.hostname.replace(/^\[|\]$/g, '');
    if (
      !allowLocal &&
      (u.protocol !== 'https:' ||
        !Array.isArray(addresses) ||
        !addresses.length ||
        addresses.some((r) => !isPublicAddress(r.address) || net.isIP(r.address) !== r.family))
    ) {
      reject(error('INVALID_MEDIA_URL', '媒体地址未通过公开网络校验'));
      return;
    }
    let req,
      res,
      decoded,
      done = false,
      rawBytes = 0,
      bytes = 0;
    const chunks = [];
    const finish = (failure, result) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', abort);
      if (failure) {
        decoded?.destroy();
        res?.destroy();
        req?.destroy();
        reject(failure);
      } else resolve(result);
    };
    const abort = () => finish(cancelled(signal));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    const lookup = (name, options, callback) => {
      if (name.replace(/^\[|\]$/g, '') !== host) {
        callback(error('INVALID_MEDIA_URL', '下载域名不一致'));
        return;
      }
      const matching = addresses.filter(
        (r) => !options?.family || r.family === Number(options.family)
      );
      if (!matching.length) {
        callback(error('INVALID_MEDIA_URL', '下载主机没有可用的公开地址'));
        return;
      }
      if (options?.all)
        callback(
          null,
          matching.map((r) => ({ ...r }))
        );
      else callback(null, matching[0].address, matching[0].family);
    };
    try {
      const request = requestImpl || (u.protocol === 'https:' ? https.request : http.request);
      req = request(
        u,
        {
          method: 'GET',
          agent: false,
          rejectUnauthorized: true,
          ...(addresses?.length ? { lookup } : {}),
          headers: { ...headers, 'Accept-Encoding': 'identity' }
        },
        (response) => {
          res = response;
          if (done) {
            res.destroy();
            return;
          }
          const status = Number(res.statusCode);
          if (status >= 300 && status < 400) {
            finish(error('DOWNLOAD_REDIRECT', '媒体下载地址发生跳转，已停止；请从原渠道任务恢复'));
            return;
          }
          if (status < 200 || status >= 300) {
            finish(error('DOWNLOAD_FAILED', '生成完成，但下载失败；保留任务编号可继续恢复'));
            return;
          }
          const length = Number(res.headers['content-length']);
          if (Number.isFinite(length) && length > maxBytes) {
            finish(error('MEDIA_TOO_LARGE', '生成文件超过本地下载上限'));
            return;
          }
          const encoding = String(res.headers['content-encoding'] || 'identity').toLowerCase();
          decoded =
            encoding === 'identity'
              ? res
              : encoding === 'gzip'
                ? zlib.createGunzip()
                : encoding === 'deflate'
                  ? zlib.createInflate()
                  : encoding === 'br'
                    ? zlib.createBrotliDecompress()
                    : null;
          if (!decoded) {
            finish(error('INVALID_MEDIA_CONTENT', '媒体下载使用了不支持的压缩格式'));
            return;
          }
          if (decoded !== res) {
            res.on('data', (chunk) => {
              rawBytes += chunk.length;
              if (rawBytes > maxBytes) finish(error('MEDIA_TOO_LARGE', '生成文件超过本地下载上限'));
            });
            res.pipe(decoded);
          }
          res.on('error', () =>
            finish(error('DOWNLOAD_FAILED', '媒体下载连接中断；原任务编号已保留'))
          );
          res.on('aborted', () =>
            finish(error('DOWNLOAD_FAILED', '媒体下载未完整传输；原任务编号已保留'))
          );
          decoded.on('error', () =>
            finish(error('INVALID_MEDIA_CONTENT', '媒体数据读取失败；未保存不完整产物'))
          );
          decoded.on('data', (chunk) => {
            if (done) return;
            bytes += chunk.length;
            onProgress?.(bytes);
            if (bytes > maxBytes) {
              finish(error('MEDIA_TOO_LARGE', '生成文件超过本地下载上限'));
              return;
            }
            chunks.push(chunk);
          });
          decoded.on('end', () => finish(null, Buffer.concat(chunks)));
        }
      );
      req.on('error', () => finish(error('DOWNLOAD_FAILED', '媒体下载连接失败；原任务编号已保留')));
      if (done) req.destroy();
      else req.end();
    } catch {
      finish(error('DOWNLOAD_FAILED', '无法建立媒体下载连接；原任务编号已保留'));
    }
  });
}
module.exports = { downloadPinnedMedia, abortable, isPublicAddress };
