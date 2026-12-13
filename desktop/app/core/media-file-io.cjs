'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const fail = (code, message) => Object.assign(new Error(message), { code });
const same = (a, b) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;

async function scan(
  source,
  { destination, maxBytes = 2 * 1024 ** 3, expectedSha256, expectedSource, signal } = {}
) {
  const input = await fs.promises.open(source, 'r');
  let output,
    operationError,
    created = false,
    success = false;
  try {
    if (expectedSource) {
      const opened = await input.stat({ bigint: true });
      if (
        opened.dev !== expectedSource.dev ||
        opened.ino !== expectedSource.ino ||
        opened.nlink !== 1n
      )
        throw fail('AGENT_IMPORT_SOURCE', '外部导入的源文件位置已变化，请重新选择。');
    }
    const before = await input.stat();
    if (!before.isFile() || before.size > maxBytes)
      throw fail('MEDIA_FILE_LIMIT', '媒体必须是大小在限额内的普通文件。');
    if (destination) {
      output = await fs.promises.open(destination, 'wx', 0o600);
      created = true;
    }
    const digest = crypto.createHash('sha256'),
      buffer = Buffer.alloc(1024 * 1024);
    let total = 0;
    for (;;) {
      if (signal?.aborted) throw fail('GENERATION_CANCELLED', '本地文件处理已停止。');
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > maxBytes) throw fail('MEDIA_FILE_LIMIT', '媒体文件超过处理上限。');
      digest.update(buffer.subarray(0, bytesRead));
      if (output) {
        let offset = 0;
        while (offset < bytesRead) {
          const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, null);
          if (!bytesWritten) throw fail('MEDIA_FILE_WRITE', '媒体文件写入未完成。');
          offset += bytesWritten;
        }
      }
    }
    if (!same(before, await input.stat()) || total !== before.size)
      throw fail('MEDIA_FILE_CHANGED', '读取期间媒体文件发生变化，未采用不稳定内容。');
    const sha256 = digest.digest('hex');
    if (expectedSha256 && sha256 !== expectedSha256)
      throw fail('OUTPUT_INTEGRITY', '媒体完整内容与冻结SHA不一致。');
    if (output) await output.sync();
    success = true;
    return { sha256, size: total };
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    // Attempt every cleanup even when a preceding close fails. Only this call's
    // exclusively created destination can be removed; the source is never touched.
    const cleanupErrors = [];
    for (const handle of [input, output]) {
      if (!handle) continue;
      try {
        await handle.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (created && (!success || cleanupErrors.length)) {
      try {
        await fs.promises.unlink(destination);
      } catch (error) {
        if (error.code !== 'ENOENT') cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length) {
      if (operationError) operationError.cleanupErrors = cleanupErrors;
      else throw cleanupErrors[0];
    }
  }
}
const hashFile = async (file, options) => (await scan(file, options)).sha256;
module.exports = { scan, hashFile };
