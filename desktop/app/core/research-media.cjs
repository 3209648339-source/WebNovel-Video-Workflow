'use strict';
// Explicit Douyin video references only. Download capability is never exposed as
// an arbitrary URL/file-path tool. The caller registers the verified file and
// invokes cleanup after transcription/import has completed.
const fs = require('node:fs'),
  path = require('node:path'),
  https = require('node:https'),
  crypto = require('node:crypto');
const { ResearchService, normalizeUrl } = require('./research.cjs');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
function videoReference(value) {
  const u = normalizeUrl(value);
  if (
    !['www.douyin.com', 'douyin.com'].includes(u.hostname) ||
    !/^\/video\/\d{8,30}\/?$/.test(u.pathname)
  )
    fail('RESEARCH_VIDEO_URL', '请提供抖音作品的完整 /video/数字ID 链接。');
  return {
    platform: 'douyin',
    videoId: u.pathname.split('/')[2],
    sourceUrl: 'https://www.douyin.com/video/' + u.pathname.split('/')[2]
  };
}
function mediaUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    fail('RESEARCH_MEDIA_URL', '视频播放地址格式无效。');
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.href.length > 8192)
    fail('RESEARCH_MEDIA_URL', '视频读取只允许标准HTTPS公开播放地址。');
  const cdn = ['zjcdn.com', 'douyinvod.com'].some(
      (d) => u.hostname === d || u.hostname.endsWith('.' + d)
    ),
    play = u.hostname === 'www.douyin.com' && /^\/aweme\/v1\/play\/?$/.test(u.pathname);
  if (!cdn && !play) fail('RESEARCH_MEDIA_URL', '播放地址不在此平台已核验的视频域名范围。');
  for (const key of u.searchParams.keys())
    if (
      /password|cookie|session|authorization|access[_-]?token|refresh[_-]?token|api[_-]?key|secret/i.test(
        key
      )
    )
      fail('RESEARCH_CREDENTIAL_URL', '播放地址不能携带登录凭据。');
  u.hash = '';
  return u;
}
class ResearchMediaReader {
  constructor({
    dataDir,
    detailProvider,
    lookupImpl,
    requestImpl = https.request,
    maxBytes = 128 * 1024 * 1024,
    timeoutMs = 90000
  } = {}) {
    if (!dataDir) fail('RESEARCH_DIRECTORY', '视频读取需要本机临时目录。');
    this.dir = path.join(path.resolve(dataDir), 'research-media');
    fs.mkdirSync(this.dir, { recursive: true });
    this.detailProvider = detailProvider;
    this.request = requestImpl;
    this.transport = new ResearchService({ lookupImpl });
    this.maxBytes = Math.min(128 * 1024 * 1024, Math.max(1024, maxBytes));
    this.timeoutMs = Math.min(90000, Math.max(50, timeoutMs));
    this.owned = new Set();
    this.active = new Set();
    this.closed = false;
  }
  async read({ url, signal } = {}) {
    if (this.closed) fail('RESEARCH_CLOSED', '视频读取服务已关闭。');
    const ref = videoReference(url);
    if (typeof this.detailProvider !== 'function')
      fail('RESEARCH_VIDEO_UNAVAILABLE', '共享视频读取服务尚未接通。');
    if (signal?.aborted) fail('RESEARCH_CANCELLED', '视频读取已取消。');
    const controller = new AbortController(),
      abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    this.active.add(controller);
    let timer;
    try {
      const detail = await Promise.race([
        this.detailProvider(
          { platform: ref.platform, videoId: ref.videoId },
          { signal: controller.signal }
        ),
        new Promise((_, reject) => {
          const stop = () =>
            reject(
              Object.assign(new Error('视频详情读取已取消。'), { code: 'RESEARCH_CANCELLED' })
            );
          controller.signal.addEventListener('abort', stop, { once: true });
          timer = setTimeout(
            () =>
              reject(Object.assign(new Error('视频详情读取超时。'), { code: 'RESEARCH_TIMEOUT' })),
            55000
          );
        })
      ]);
      clearTimeout(timer);
      if (controller.signal.aborted) fail('RESEARCH_CANCELLED', '视频读取已取消。');
      if (
        detail?.platform !== 'douyin' ||
        detail.videoId !== ref.videoId ||
        detail.sourceUrl !== ref.sourceUrl ||
        !Array.isArray(detail.mediaUrls) ||
        !detail.mediaUrls.length
      )
        fail('RESEARCH_VIDEO_UNAVAILABLE', '视频详情身份与所选作品不一致。');
      if (
        !Number.isFinite(detail.durationMs) ||
        detail.durationMs <= 0 ||
        detail.durationMs > 15 * 60000
      )
        fail('RESEARCH_VIDEO_DURATION', '当前口播读取支持15分钟内的视频。');
      if (detail.declaredBytes > this.maxBytes)
        fail('RESEARCH_SIZE', '视频超过本次128MB读取上限。');
      // One provider-supplied candidate per read, plus bounded same-platform redirects.
      // Do not silently fan out to multiple large CDN downloads on a slow connection.
      let target = mediaUrl(detail.mediaUrls[0]);
      const folder = fs.mkdtempSync(path.join(this.dir, 'capture-')),
        filePath = path.join(folder, 'source.mp4');
      this.owned.add(folder);
      const deadline = Date.now() + this.timeoutMs;
      try {
        let result;
        for (let n = 0; n <= 3; n++) {
          if (controller.signal.aborted) fail('RESEARCH_CANCELLED', '视频读取已取消。');
          const pinned = await this.transport.addresses(target, deadline);
          result = await this.download(target, pinned, filePath, deadline, controller.signal);
          if (!result.redirect) break;
          if (n === 3) fail('RESEARCH_REDIRECT_LIMIT', '视频跳转超过3次，已停止读取。');
          target = mediaUrl(new URL(result.redirect, target).href);
        }
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          this.cleanup(folder);
        };
        return {
          ...ref,
          title: String(detail.title || '').slice(0, 500),
          durationMs: detail.durationMs,
          filePath,
          mimeType: 'video/mp4',
          bytes: result.bytes,
          sha256: result.sha256,
          mediaHost: target.hostname,
          fullTextVerified: false,
          transcript: null,
          warnings: ['已下载原视频音画；标题摘要不是口播，必须完成语音转写后才能分析口播内容。'],
          cleanup
        };
      } catch (e) {
        this.cleanup(folder);
        throw e;
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      this.active.delete(controller);
    }
  }
  cleanup(folder) {
    const target = path.resolve(folder);
    if (
      !this.owned.has(target) ||
      path.dirname(target) !== this.dir ||
      !path.basename(target).startsWith('capture-')
    )
      return;
    fs.rmSync(target, { recursive: true, force: true });
    this.owned.delete(target);
  }
  async download(url, pinned, filePath, deadline, signal) {
    return new Promise((resolve, reject) => {
      let req,
        res,
        timer,
        done = false,
        fd,
        bytes = 0,
        head = Buffer.alloc(0);
      const hash = crypto.createHash('sha256');
      const finish = (err, result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        try {
          if (fd !== undefined) fs.closeSync(fd);
        } catch {}
        if (err) {
          res?.destroy();
          req?.destroy();
          try {
            fs.unlinkSync(filePath);
          } catch {}
          reject(err);
        } else resolve(result);
      };
      const error = (code, message) => finish(Object.assign(new Error(message), { code })),
        cancel = () => error('RESEARCH_CANCELLED', '视频下载已取消。');
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      const remain = deadline - Date.now();
      if (remain <= 0) return error('RESEARCH_TIMEOUT', '视频下载超时。');
      timer = setTimeout(() => error('RESEARCH_TIMEOUT', '视频下载超过90秒，已停止。'), remain);
      const lookup = (host, opts, cb) => {
        if (host !== url.hostname) return cb(new Error('域名不一致'));
        opts?.all ? cb(null, [pinned]) : cb(null, pinned.address, pinned.family);
      };
      try {
        req = this.request(
          url,
          {
            method: 'GET',
            agent: false,
            rejectUnauthorized: true,
            family: pinned.family,
            lookup,
            headers: {
              'User-Agent': 'Mozilla/5.0 ShengjiangStudio/VideoResearch',
              Accept: 'video/mp4,application/octet-stream;q=0.9',
              'Accept-Encoding': 'identity'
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
              const location = res.headers.location;
              res.destroy();
              if (typeof location !== 'string' || location.length > 8192)
                return error('RESEARCH_REDIRECT', '视频跳转地址无效。');
              return finish(null, { redirect: location });
            }
            if (status !== 200) {
              res.destroy();
              return error(
                'RESEARCH_HTTP',
                '视频源暂时不可读（HTTP ' + status + '），请重新读取作品或导入本地文件。'
              );
            }
            const type = String(res.headers['content-type'] || '')
              .split(';')[0]
              .trim()
              .toLowerCase();
            if (!['video/mp4', 'application/octet-stream'].includes(type)) {
              res.destroy();
              return error(
                'RESEARCH_CONTENT_TYPE',
                '来源没有返回MP4视频，未将网页、图片或错误页当视频。'
              );
            }
            const length = Number(res.headers['content-length']);
            if (Number.isFinite(length) && length > this.maxBytes)
              return error('RESEARCH_SIZE', '视频超过128MB下载上限。');
            if (
              !['', 'identity'].includes(
                String(res.headers['content-encoding'] || '').toLowerCase()
              )
            )
              return error('RESEARCH_ENCODING', '视频返回意外的压缩编码，已停止读取。');
            try {
              fd = fs.openSync(filePath, 'wx', 0o600);
            } catch {
              return error('RESEARCH_FILE', '无法建立本机视频临时文件。');
            }
            res.on('data', (chunk) => {
              if (done) return;
              bytes += chunk.length;
              if (bytes > this.maxBytes) return error('RESEARCH_SIZE', '视频流超过128MB下载上限。');
              if (head.length < 64)
                head = Buffer.concat([head, chunk.subarray(0, 64 - head.length)]);
              try {
                let written = 0;
                while (written < chunk.length)
                  written += fs.writeSync(fd, chunk, written, chunk.length - written);
                hash.update(chunk);
              } catch {
                return error('RESEARCH_FILE', '视频临时文件写入失败。');
              }
            });
            res.on('aborted', () =>
              error('RESEARCH_INCOMPLETE', '视频传输中断，未交付不完整文件。')
            );
            res.on('error', () => error('RESEARCH_NETWORK', '视频传输失败。'));
            res.on('end', () => {
              if (done) return;
              if (Number.isFinite(length) && length > 0 && bytes !== length)
                return error('RESEARCH_INCOMPLETE', '视频字节数与来源声明不一致。');
              if (head.length < 12 || head.toString('ascii', 4, 8) !== 'ftyp')
                return error('RESEARCH_MEDIA_TYPE', '文件没有有效MP4容器标记，未交付作为视频。');
              finish(null, { bytes, sha256: hash.digest('hex') });
            });
          }
        );
        req.on('error', () => error('RESEARCH_NETWORK', '视频连接失败，未发送账号或模型凭据。'));
        req.end();
      } catch {
        error('RESEARCH_NETWORK', '无法建立安全的视频连接。');
      }
    });
  }
  close() {
    this.closed = true;
    for (const controller of this.active)
      controller.abort(); /* Completed files remain owned by their import/transcription caller until cleanup(). */
  }
}
module.exports = { ResearchMediaReader, videoReference, mediaUrl };
