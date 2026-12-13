'use strict';
const { isMainThread, parentPort, workerData, Worker } = require('node:worker_threads');
if (!isMainThread) {
  try {
    const result = require('./profile-location.cjs').prepareProfileLocation({
      ...workerData,
      onProgress: (progress) => parentPort.postMessage({ progress })
    });
    parentPort.postMessage({ result });
  } catch (e) {
    parentPort.postMessage({
      error: { code: e.code || 'PROFILE_MIGRATION_COPY', message: e.message }
    });
  }
}
function prepareInWorker(options, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: options });
    let finished = false;
    worker.on('message', (message) => {
      if (message.progress) {
        onProgress(message.progress);
        return;
      }
      finished = true;
      if (message.error)
        reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
      else resolve(message.result);
    });
    worker.on('error', reject);
    worker.on('exit', (code) => {
      if (!finished)
        reject(
          Object.assign(new Error('资料准备进程提前退出，原资料与迁移记录已保留。'), {
            code: 'PROFILE_WORKER_EXIT'
          })
        );
    });
  });
}
module.exports = { prepareInWorker };
