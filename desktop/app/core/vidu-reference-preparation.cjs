'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { run } = require('./media.cjs');

// Request copies only: inputs are the bytes already verified against the frozen
// project reference SHA. No original asset path is ever passed as an output.
async function prepare({ provider, task, refs, build, ffmpegPath = 'ffmpeg', signal }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reignix-vidu-refs-'));
  try {
    const local = [];
    for (let i = 0; i < refs.length; i++) {
      if (refs[i].url) continue;
      const match = refs[i].value.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/s);
      if (!match) continue;
      const input = path.join(dir, `source-${i}.${match[1] === 'jpeg' ? 'jpg' : match[1]}`);
      await fs.writeFile(input, Buffer.from(match[2], 'base64'), { mode: 0o600 });
      local.push({ index: i, input });
    }
    if (!local.length)
      throw Object.assign(new Error('没有可以在本机压缩的Vidu参考图片。'), {
        code: 'VIDU_IMAGE_REQUEST_LIMIT'
      });
    for (const edge of [1600, 1280, 1024, 768]) {
      const prepared = refs.map((ref) => ({ ...ref }));
      for (const { index, input } of local) {
        const output = path.join(dir, `request-${index}.jpg`);
        await run(
          ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostdin',
            '-y',
            '-i',
            input,
            '-frames:v',
            '1',
            '-vf',
            `scale=w='min(${edge},iw)':h='min(${edge},ih)':force_original_aspect_ratio=decrease`,
            '-q:v',
            '2',
            '-pix_fmt',
            'yuvj444p',
            output
          ],
          { signal, timeoutMs: 30000 }
        );
        const bytes = await fs.readFile(output);
        if (bytes[0] !== 0xff || bytes[1] !== 0xd8)
          throw Object.assign(new Error('本机参考图片转换没有得到有效JPEG，未提交。'), {
            code: 'VIDU_REFERENCE_CONVERSION'
          });
        prepared[index].value = `data:image/jpeg;base64,${bytes.toString('base64')}`;
      }
      try {
        // This is the exact adapter/payload used for POST, including its byte limit.
        return build(provider, task, prepared);
      } catch (error) {
        if (!['VIDU_IMAGE_REQUEST_LIMIT', 'VIDU_IMAGE_REFERENCE_LIMIT'].includes(error.code))
          throw error;
      }
    }
    throw Object.assign(
      new Error('全部参考图的请求副本压缩后仍超过Vidu上限，未提交；原资产保留。'),
      { code: 'VIDU_IMAGE_REQUEST_LIMIT' }
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
module.exports = { prepare };
