'use strict';
// Independent local renderer. Only registered project assets are accepted.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
function abortError() {
  const error = new Error('已停止本次本地导出；原素材保持不变。');
  error.code = 'RENDER_CANCELLED';
  return error;
}
function checkAbort(signal) {
  if (signal?.aborted) throw abortError();
}
function run(
  binary,
  args,
  { signal, timeoutMs = 60000, onProgress, maxOutput = 4 * 1024 * 1024, cwd } = {}
) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    let child,
      stdout = '',
      stderr = '',
      settled = false,
      terminated = false,
      stopReason = null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(result);
    };
    const abort = () => {
      stopReason = abortError();
      terminated = true;
      child?.kill();
    };
    const timer = setTimeout(() => {
      stopReason = Object.assign(new Error('本地媒体处理超时，已停止此次进程。'), {
        code: 'MEDIA_TIMEOUT'
      });
      terminated = true;
      child?.kill();
    }, timeoutMs);
    try {
      child = spawn(binary, args, {
        cwd,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      finish(
        Object.assign(new Error(`无法启动本地媒体工具：${error.code || '启动失败'}`), {
          code: 'MEDIA_TOOL_UNAVAILABLE'
        })
      );
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.on('error', (error) =>
      finish(
        Object.assign(new Error(`无法启动本地媒体工具：${error.code || '启动失败'}`), {
          code: 'MEDIA_TOOL_UNAVAILABLE'
        })
      )
    );
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > maxOutput) {
        stopReason = Object.assign(new Error('媒体工具返回数据超过安全上限。'), {
          code: 'MEDIA_OUTPUT_LIMIT'
        });
        terminated = true;
        child.kill();
      }
      onProgress?.(chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-24000);
    });
    child.on('close', (code) => {
      if (terminated) return finish(stopReason);
      if (code !== 0)
        return finish(
          Object.assign(
            new Error(
              `本地媒体处理失败（退出码 ${code}）：${stderr.trim().slice(-1800) || '没有返回详细错误'}`
            ),
            { code: 'MEDIA_PROCESS_FAILED' }
          )
        );
      finish(null, { stdout, stderr, code });
    });
  });
}

async function probe(filePath, { ffprobePath = 'ffprobe', signal } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath))
    fail('INVALID_MEDIA_PATH', '媒体探测只接受本地绝对路径。');
  const stat = await fsp.stat(filePath).catch(() => null);
  if (!stat?.isFile()) fail('MEDIA_NOT_FOUND', '登记的素材文件不存在或不是普通文件。');
  const result = await run(
    ffprobePath,
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', filePath],
    { signal }
  );
  let info;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    fail('INVALID_PROBE', '无法解析媒体文件的规格信息。');
  }
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const video = streams.find((s) => s.codec_type === 'video'),
    audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(info.format?.duration || video?.duration || audio?.duration || 0);
  return {
    format: info.format || {},
    streams,
    duration: Number.isFinite(duration) ? duration : 0,
    width: Number(video?.width || 0),
    height: Number(video?.height || 0),
    hasVideo: Boolean(video),
    hasAudio: Boolean(audio)
  };
}

async function extractFrames(
  filePath,
  { outputDir, times, ffmpegPath = 'ffmpeg', ffprobePath = 'ffprobe', signal } = {}
) {
  if (typeof outputDir !== 'string' || !path.isAbsolute(outputDir))
    fail('INVALID_OUTPUT', '抽帧需要绝对输出目录。');
  if (!Array.isArray(times) || !times.length || times.length > 24)
    fail('INVALID_FRAME_TIMES', '每次抽帧需要 1 至 24 个时间点。');
  const info = await probe(filePath, { ffprobePath, signal });
  if (!info.hasVideo || info.duration <= 0) fail('INVALID_VISUAL', '原素材没有可读取的视频画面。');
  for (const time of times)
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time >= info.duration)
      fail('FRAME_RANGE', '抽帧位置必须位于原视频时长之内。');
  await fsp.mkdir(outputDir, { recursive: true });
  const result = [];
  for (let index = 0; index < times.length; index++) {
    checkAbort(signal);
    const output = path.join(outputDir, `frame-${String(index).padStart(2, '0')}.png`);
    if (fs.existsSync(output)) fail('OUTPUT_EXISTS', '抽帧目标已存在，请使用新的任务目录。');
    await run(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-n',
        '-ss',
        String(times[index]),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(960,iw)':-2",
        output
      ],
      { signal }
    );
    if (!(await fsp.stat(output).catch(() => null))?.size)
      fail('FRAME_EMPTY', '没有读到选定位置的画面，请稍微前移选区。');
    result.push({ path: output, time: times[index] });
  }
  return result;
}
module.exports = { probe, extractFrames, run };
