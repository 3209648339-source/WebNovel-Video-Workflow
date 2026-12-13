'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

// Fixed program only. Filenames and IDs arrive as JSON on stdin and are never
// interpreted as PowerShell source, command arguments, or shell fragments.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  [void][Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  [void][Windows.Storage.FileAccessMode, Windows.Storage, ContentType=WindowsRuntime]
  [void][Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  [void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  [void][Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  [void][Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation' + [char]96 + '1'
  } | Select-Object -First 1
  function AwaitResult($operation, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.Wait()
    return $task.Result
  }
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('zh-Hans'))
  if ($null -eq $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if ($null -eq $engine) {
    [Console]::WriteLine('{"available":false,"reason":"language_unavailable","frames":[]}')
    exit 0
  }
  $inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $results = @()
  foreach ($frame in $inputData.frames) {
    $stream = $null; $bitmap = $null; $converted = $null
    try {
      $file = AwaitResult ([Windows.Storage.StorageFile]::GetFileFromPathAsync([string]$frame.path)) ([Windows.Storage.StorageFile])
      $stream = AwaitResult ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
      $decoder = AwaitResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      if ($decoder.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or $decoder.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) {
        $results += @{ id=[string]$frame.id; text=''; error='image_too_large' }; continue
      }
      $bitmap = AwaitResult ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
      $converted = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($bitmap, [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)
      $recognized = AwaitResult ($engine.RecognizeAsync($converted)) ([Windows.Media.Ocr.OcrResult])
      $results += @{ id=[string]$frame.id; text=(@($recognized.Lines | ForEach-Object { $_.Text }) -join [Environment]::NewLine) }
    } catch { $results += @{ id=[string]$frame.id; text=''; error='recognition_failed' } }
    finally {
      if ($null -ne $converted) { $converted.Dispose() }
      if ($null -ne $bitmap) { $bitmap.Dispose() }
      if ($null -ne $stream) { $stream.Dispose() }
    }
  }
  [Console]::WriteLine((@{available=$true; language=$engine.RecognizerLanguage.LanguageTag; frames=@($results)} | ConvertTo-Json -Depth 6 -Compress))
} catch {
  [Console]::WriteLine('{"available":false,"reason":"runtime_unavailable","frames":[]}')
}
`;
const error = (code, message) => Object.assign(new Error(message), { code });

function run(binary, args, { input, signal, timeoutMs, maxOutput }) {
  if (signal?.aborted) return Promise.reject(error('OCR_CANCELLED', '画面文字读取已停止。'));
  return new Promise((resolve, reject) => {
    let output = '',
      reason = null,
      settled = false,
      child,
      timer;
    const finish = (failure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      failure ? reject(failure) : resolve({ stdout: output });
    };
    const stop = (why) => {
      reason = why;
      child?.kill();
    };
    const abort = () => stop(error('OCR_CANCELLED', '画面文字读取已停止。'));
    try {
      child = spawn(binary, args, {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch {
      finish(error('OCR_UNAVAILABLE', '本机画面文字读取暂不可用。'));
      return;
    }
    timer = setTimeout(() => stop(error('OCR_TIMEOUT', '画面文字读取超时。')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.on('error', () => finish(error('OCR_UNAVAILABLE', '本机画面文字读取暂不可用。')));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      output += data;
      if (Buffer.byteLength(output, 'utf8') > maxOutput)
        stop(error('OCR_OUTPUT_LIMIT', '画面文字超过读取上限。'));
    });
    child.stderr.resume();
    child.on('close', (code) =>
      finish(reason || (code ? error('OCR_UNAVAILABLE', '本机画面文字读取暂不可用。') : null))
    );
    child.stdin.end(input, 'utf8');
  });
}

async function recognizeFrames(
  frames,
  { signal, runImpl = run, platform = process.platform, timeoutMs = 45000 } = {}
) {
  if (!Array.isArray(frames) || !frames.length || frames.length > 24)
    throw error('OCR_INVALID_FRAMES', '每次需要提供 1 至 24 张抽帧图片。');
  if (signal?.aborted) throw error('OCR_CANCELLED', '画面文字读取已停止。');
  if (platform !== 'win32') return { available: false, reason: 'platform_unavailable', frames: [] };
  const ids = new Set(),
    checked = [];
  for (const frame of frames) {
    if (
      typeof frame?.id !== 'string' ||
      !frame.id ||
      frame.id.length > 128 ||
      ids.has(frame.id) ||
      typeof frame.path !== 'string' ||
      !path.isAbsolute(frame.path) ||
      /^(\\\\|\/\/)/.test(frame.path)
    )
      throw error('OCR_INVALID_FRAMES', '抽帧图片信息无效。');
    const file = path.resolve(frame.path),
      stat = await fs.lstat(file).catch(() => null);
    if (
      !stat?.isFile() ||
      stat.isSymbolicLink() ||
      !stat.size ||
      stat.size > 24 * 1024 * 1024 ||
      !['.jpg', '.jpeg', '.png', '.bmp', '.webp'].includes(path.extname(file).toLowerCase())
    )
      throw error('OCR_INVALID_FRAMES', '抽帧图片不存在、过大或格式不支持。');
    if ((await fs.realpath(file)).toLowerCase() !== file.toLowerCase())
      throw error('OCR_INVALID_FRAMES', '抽帧图片路径已改变。');
    ids.add(frame.id);
    checked.push({ id: frame.id, path: file });
  }
  const binary = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const args = [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-EncodedCommand',
    Buffer.from(SCRIPT, 'utf16le').toString('base64')
  ];
  let result;
  try {
    result = await runImpl(binary, args, {
      input: JSON.stringify({ frames: checked }),
      signal,
      timeoutMs: Math.max(1, Math.min(60000, Number(timeoutMs) || 45000)),
      maxOutput: 2 * 1024 * 1024
    });
  } catch (cause) {
    if (cause.code === 'OCR_CANCELLED' || signal?.aborted)
      throw error('OCR_CANCELLED', '画面文字读取已停止。');
    return {
      available: false,
      reason: cause.code === 'OCR_TIMEOUT' ? 'timeout' : 'runtime_unavailable',
      frames: []
    };
  }
  if (signal?.aborted) throw error('OCR_CANCELLED', '画面文字读取已停止。');
  let payload;
  try {
    payload = JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
  } catch {
    return { available: false, reason: 'invalid_result', frames: [] };
  }
  if (payload.available !== true)
    return {
      available: false,
      reason: payload.reason === 'language_unavailable' ? payload.reason : 'runtime_unavailable',
      frames: []
    };
  const rows = Array.isArray(payload.frames) ? payload.frames : [];
  return {
    available: true,
    language: String(payload.language || '').slice(0, 40),
    frames: checked.map((frame) => {
      const row = rows.find((r) => r.id === frame.id);
      return {
        id: frame.id,
        text:
          typeof row?.text === 'string'
            ? row.text.slice(0, 20000).replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '')
            : '',
        ...(row?.error || !row ? { error: 'recognition_failed' } : {})
      };
    })
  };
}

module.exports = { recognizeFrames };
