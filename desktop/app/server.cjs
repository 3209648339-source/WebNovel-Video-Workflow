'use strict';
const path = require('node:path');
const { StudioHost } = require('./core/host.cjs'),
  { startServer } = require('./core/http.cjs');
const { acquireProfileProcessLock } = require('./core/profile-process-lock.cjs');
async function main() {
  const configured = process.env.SJ_DATA_DIR;
  if (!configured || !path.isAbsolute(configured))
    throw Object.assign(
      new Error(
        '独立服务器必须设置 SJ_DATA_DIR 为明确的隔离资料绝对路径；默认不打开桌面用户资料。'
      ),
      { code: 'SERVER_PROFILE_REQUIRED' }
    );
  const lock = await acquireProfileProcessLock(configured, { kind: 'standalone' }),
    vendor = path.join(__dirname, '../vendor');
  let host, connection, stopping;
  const stop = () =>
    stopping ||
    (stopping = (async () => {
      try {
        await host?.close();
      } finally {
        try {
          await connection?.close();
        } finally {
          await lock.release();
        }
      }
    })());
  try {
    // Node has no Electron safeStorage; membership creation remains fail-closed.
    host = new StudioHost(lock.dataDir, {
      enforceMembership: true,
      ffmpegPath: path.join(vendor, 'ffmpeg.exe'),
      ffprobePath: path.join(vendor, 'ffprobe.exe')
    });
    connection = await startServer(host, { port: Number(process.env.SJ_PORT) || 0 });
    console.log(
      JSON.stringify({ baseUrl: connection.baseUrl, discoveryPath: connection.discoveryPath })
    );
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.on(
        signal,
        () =>
          void stop().then(
            () => process.exit(),
            (e) => {
              console.error(e.message);
              process.exitCode = 1;
            }
          )
      );
  } catch (e) {
    await stop();
    throw e;
  }
}
if (require.main === module)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { main };
