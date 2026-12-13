'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { jsonOf, pick } = require('./common.cjs');

const MODEL_ID = 'star-video2';
const MODEL_NAME = 'Seedance 2.0';

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, ...details });
}

async function call(invoke, args, workDir) {
  const output = await invoke(args, { cwd: workDir, timeoutMs: 90000 });
  const payload = jsonOf(output);
  if (output.code !== 0 || !payload)
    fail('CLI_PROVIDER_ERROR', 'LibTV 未完成操作，请检查账号授权、模型权限和积分。');
  return payload;
}

function checkedId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value) ? value : '';
}

function receiptPath(workDir) {
  return path.join(workDir, 'libtv-receipt.json');
}

function outputsFrom(node) {
  const items = node.data?.results || node.node?.data?.results || [];
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => item?.url || item?.videoUrl || item?.resourceUrl || item?.video?.url)
    .filter((url) => typeof url === 'string' && /^https:\/\//.test(url))
    .slice(0, 1)
    .map((url) => ({ url }));
}

module.exports = {
  id: 'libtv',
  async detect({ invoke }) {
    const output = await invoke(['--version'], { timeoutMs: 12000 });
    return {
      installed: output.code === 0,
      version: (output.stdout + output.stderr).match(/\d+\.\d+\.\d+/)?.[0] || ''
    };
  },
  async auth({ invoke }) {
    const output = await invoke(['account', 'info'], { timeoutMs: 30000 });
    return { loggedIn: output.code === 0 && !!jsonOf(output) };
  },
  async credits() {
    return { value: null };
  },
  async models({ invoke }) {
    const output = await invoke(['model', MODEL_NAME], { timeoutMs: 30000 });
    return {
      models:
        output.code === 0 && jsonOf(output) ? [{ id: MODEL_ID, name: 'LibTV · Seedance 2.0' }] : []
    };
  },
  async submit({ provider, task, refs, workDir, invoke }) {
    if (provider.model !== MODEL_ID || !['text-to-video', 'image-to-video'].includes(task.mode))
      fail('CLI_MODE_UNSUPPORTED', 'LibTV CLI 当前支持 Seedance 2.0 的文生和图生视频。', {
        submissionRejected: true
      });
    const title = 'REIGNIX ' + task.id.slice(0, 12);
    let project;
    let node;
    try {
      const created = await call(invoke, ['project', 'create', title, '--team-id', '0'], workDir);
      project = checkedId(pick(created, ['uuid', 'projectUuid', 'data.uuid']));
      if (!project) fail('CLI_RECEIPT_MISSING', 'LibTV 没有返回画布编号。');

      const links = [];
      if (refs[0]) {
        const input = await call(
          invoke,
          ['upload', '镜头参考图', '-t', 'image', '-p', project, '--resource', refs[0].path],
          workDir
        );
        const fileNode = checkedId(pick(input, ['nodeKey', 'newNodeKey', 'data.nodeKey']));
        if (!fileNode) fail('CLI_RECEIPT_MISSING', 'LibTV 没有返回参考素材编号。');
        links.push('--left', fileNode);
      }
      const options = task.options;
      const createdNode = await call(
        invoke,
        [
          'node',
          'create',
          '镜头视频',
          '-t',
          'video',
          '-p',
          project,
          '--prompt',
          task.prompt,
          '--set',
          'model=' + MODEL_NAME,
          '--set',
          'modeType=' + (refs.length ? 'mixed2video' : 'text2video'),
          '--set',
          'count=1',
          '--set',
          'ratio=' + options.aspectRatio,
          '--set',
          'resolution=' + options.resolution,
          '--set',
          'duration=' + options.duration,
          ...links
        ],
        workDir
      );
      node = checkedId(pick(createdNode, ['nodeKey', 'newNodeKey', 'id', 'data.nodeKey']));
      if (!node) fail('CLI_RECEIPT_MISSING', 'LibTV 没有返回视频节点编号。');
      fs.writeFileSync(receiptPath(workDir), JSON.stringify({ project, node }), {
        encoding: 'utf8',
        flag: 'wx'
      });
    } catch (error) {
      throw Object.assign(error, { submissionRejected: true });
    }
    // A lost acknowledgement must never trigger a second paid run.
    try {
      await call(invoke, ['node', node, '-p', project, '--run'], workDir);
    } catch {}
    return { status: 'processing', remoteId: node };
  },
  async status({ remoteId, workDir, invoke }) {
    let receipt;
    try {
      receipt = JSON.parse(fs.readFileSync(receiptPath(workDir), 'utf8'));
    } catch {}
    const project = checkedId(receipt?.project);
    if (!project || receipt.node !== remoteId || !checkedId(remoteId))
      fail('CLI_RECEIPT_MISSING', '无法找回 LibTV 画布和节点编号。');
    const node = await call(invoke, ['node', remoteId, '-p', project], workDir);
    const outputs = outputsFrom(node);
    if (outputs.length) return { status: 'complete', remoteId, outputs };
    const state = pick(node, ['status', 'data.status', 'data.generationStatus']);
    if (['failed', 'error', 'cancelled'].includes(String(state).toLowerCase()))
      return { status: 'failed', remoteId, error: 'LibTV 视频生成失败。请打开 LibTV 核对画布。' };
    return { status: 'processing', remoteId };
  }
};
