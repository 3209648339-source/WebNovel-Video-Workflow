'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const RUN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function archivePath(assistantDir, runId) {
  if (typeof runId !== 'string' || !runId || runId.length > 200 || /[\u0000-\u001f/\\]/.test(runId))
    throw Object.assign(new Error('助手事件归档标识无效。'), { code: 'ASSISTANT_EVENT_ID' });
  const root = path.resolve(assistantDir),
    dir = path.join(root, 'run-events');
  if (
    fs.existsSync(dir) &&
    (fs.lstatSync(dir).isSymbolicLink() ||
      path.resolve(fs.realpathSync(dir)).toLowerCase() !== dir.toLowerCase())
  )
    throw Object.assign(new Error('助手事件归档目录被重定向，已停止写入。'), {
      code: 'ASSISTANT_EVENT_PATH'
    });
  const name = RUN_ID.test(runId)
      ? runId
      : 'legacy-' + crypto.createHash('sha256').update(runId).digest('hex'),
    file = path.join(dir, name + '.jsonl');
  if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()))
    throw Object.assign(new Error('助手事件归档文件无效。'), { code: 'ASSISTANT_EVENT_PATH' });
  return file;
}
function appendEvent(assistantDir, run, event) {
  const file = archivePath(assistantDir, run.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // On the first append, archive all pre-existing hot events before trimming.
  const previous = run.eventArchive?.schema === 'reignix.assistant-events.v1';
  if (previous && !fs.existsSync(file))
    throw Object.assign(new Error('已有助手事件归档缺失，已保留当前记录并停止覆盖。'), {
      code: 'ASSISTANT_EVENT_MISSING'
    });
  const events = previous ? [event] : [...(run.events || []), event];
  fs.appendFileSync(file, events.map((item) => JSON.stringify(item) + '\n').join(''), {
    encoding: 'utf8',
    mode: 0o600
  });
  run.eventArchive = {
    schema: 'reignix.assistant-events.v1',
    file: path.basename(file),
    eventCount: (previous ? run.eventArchive.eventCount : run.events?.length || 0) + 1,
    fullEventsPreserved: true
  };
  run.events = [...(run.events || []), event].slice(-200);
}
module.exports = { archivePath, appendEvent };
