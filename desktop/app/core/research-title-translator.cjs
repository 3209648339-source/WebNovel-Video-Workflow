'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

const MODEL = 'reignix-hy-mt2';
const RUNTIME_SHA = 'ea684e660301cdcf1eca251e49c03782c126c7f832f934624a693a187520498c';
const IMPL_SHA = '99f652aef1f87a00502868faec9279f9285788ffb77e5566485a113a5882ce45';
const MODEL_SHA = 'dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699';
const MAX_ITEMS = 12;
const MAX_TITLE = 500;
const han = /\p{Script=Han}/u;
const nonLatin =
  /[\p{Script=Arabic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Cyrillic}\p{Script=Devanagari}\p{Script=Hebrew}\p{Script=Thai}]/u;

function foreignTitle(value) {
  if (typeof value !== 'string') return '';
  const raw = value.slice(0, MAX_TITLE).trim();
  const text = raw.replace(/https?:\/\/\S+|@[\w_]+/gi, '').trim();
  return nonLatin.test(text) || (!han.test(text) && /\p{Letter}.*\p{Letter}/u.test(text))
    ? raw
    : '';
}

function translationText(value, source) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  return text.length <= 700 && han.test(text) && text !== source && !/^\s*<think>/i.test(text)
    ? text
    : '';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}
async function matchesPinnedFile(file, expected) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex') === expected;
}

class ResearchTitleTranslator {
  constructor({ addonDir, fetchImpl = fetch, spawnImpl = spawn, getPort = freePort } = {}) {
    this.addonDir = addonDir;
    this.fetch = fetchImpl;
    this.spawn = spawnImpl;
    this.getPort = getPort;
    this.cache = new Map();
    this.failures = new Map();
    this.waiting = [];
    this.closed = false;
    this.restartAfter = 0;
  }

  async runtime() {
    if (!this.addonDir || this.closed || Date.now() < this.restartAfter) return null;
    if (!this.starting) {
      const starting = this.start()
        .catch(() => null)
        .then((runtime) => {
          if (!runtime && this.starting === starting) {
            this.starting = null;
            this.restartAfter = Date.now() + 15_000;
          }
          return runtime;
        });
      this.starting = starting;
    }
    return this.starting;
  }

  async start() {
    const dir = this.addonDir;
    const exe = path.join(dir, 'runtime', 'b12189-vulkan-x64', 'llama-server.exe');
    const model = path.join(dir, 'model', 'Hy-MT2-1.8B-Q4_K_M.gguf');
    const checked = await Promise.all([
      matchesPinnedFile(exe, RUNTIME_SHA),
      matchesPinnedFile(path.join(path.dirname(exe), 'llama-server-impl.dll'), IMPL_SHA),
      matchesPinnedFile(model, MODEL_SHA)
    ]);
    if (!checked.every(Boolean) || this.closed) return null;
    const temp = path.join(dir, 'tmp');
    fs.mkdirSync(temp, { recursive: true });
    return this.launch(exe, model, temp);
  }

  async launch(exe, model, temp) {
    const port = await this.getPort();
    if (this.closed) return null;
    const key = randomBytes(32).toString('hex');
    const origin = 'http://127.0.0.1:' + port;
    const child = this.spawn(
      exe,
      [
        '--model',
        model,
        '--alias',
        MODEL,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--offline',
        '--no-webui',
        '--no-agent',
        '--jinja',
        '--cors-origins',
        'http://127.0.0.1',
        '--ctx-size',
        '2048',
        '--parallel',
        '1',
        '--threads',
        '2',
        '--threads-batch',
        '2',
        '--threads-http',
        '2',
        '--batch-size',
        '128',
        '--ubatch-size',
        '128',
        '--prio',
        '-1',
        '--device',
        'none',
        '--gpu-layers',
        '0',
        '--no-op-offload'
      ],
      {
        cwd: path.dirname(exe),
        windowsHide: true,
        stdio: 'ignore',
        detached: false,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([k]) =>
              /^(?:SYSTEMROOT|WINDIR|PATH|COMSPEC)$/i.test(k)
            )
          ),
          TMP: temp,
          TEMP: temp,
          LLAMA_API_KEY: key
        }
      }
    );
    this.child = child;
    let stopped = false,
      ready = false;
    const clear = () => {
      stopped = true;
      if (this.child === child) {
        this.child = null;
        if (ready) this.starting = null;
      }
    };
    child.once('error', clear);
    child.once('exit', clear);
    const deadline = Date.now() + 25_000;
    while (!stopped && !this.closed && Date.now() < deadline) {
      try {
        const r = await this.fetch(origin + '/health', {
          signal: AbortSignal.timeout(1500),
          redirect: 'error'
        });
        if (r.ok && !stopped && !this.closed) {
          ready = true;
          return { origin, key };
        }
      } catch {}
      await wait(350);
    }
    if (!stopped) child.kill();
    return null;
  }

  async infer(title, runtime, signal) {
    if (this.closed) return '';
    try {
      const res = await this.fetch(runtime.origin + '/v1/chat/completions', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + runtime.key },
        body: JSON.stringify({
          model: MODEL,
          temperature: 0,
          max_tokens: 160,
          stream: false,
          messages: [
            {
              role: 'user',
              content:
                '将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释：\n\n' + title
            }
          ]
        })
      });
      if (!res.ok) return '';
      const data = await res.json();
      if (data.choices?.[0]?.finish_reason === 'length') return '';
      return translationText(data.choices?.[0]?.message?.content, title);
    } catch {
      return '';
    }
  }

  drain() {
    if (this.closed || this.working || !this.waiting.length) return;
    clearTimeout(this.idleTimer);
    this.working = Promise.resolve()
      .then(async () => {
        const runtime = await this.runtime();
        if (!runtime) {
          for (const title of this.waiting.splice(0)) this.failures.set(title, Date.now());
          return;
        }
        while (!this.closed && this.waiting.length) {
          const title = this.waiting.shift();
          const controller = new AbortController();
          this.activeTitle = title;
          this.activeController = controller;
          const result = await this.infer(title, runtime, controller.signal);
          if (result && !controller.signal.aborted && !this.closed) {
            this.cache.set(title, result);
            if (this.cache.size > 1024) this.cache.delete(this.cache.keys().next().value);
          } else if (!controller.signal.aborted) {
            this.failures.set(title, Date.now());
            if (this.failures.size > 128) this.failures.delete(this.failures.keys().next().value);
          }
          this.activeTitle = null;
          this.activeController = null;
        }
      })
      .catch(() => {
        this.waiting = [];
        this.restartAfter = Date.now() + 15_000;
      })
      .finally(() => {
        this.working = null;
        this.activeTitle = null;
        this.activeController = null;
        this.scheduleIdleStop();
      });
  }

  scheduleIdleStop() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.working && !this.waiting.length) this.child?.kill();
    }, 30_000);
    this.idleTimer.unref();
  }

  async translate(items) {
    const records = items.slice(0, MAX_ITEMS).flatMap((item) => {
      const title = foreignTitle(item.title);
      return title ? [{ id: item.id, title }] : [];
    });
    // Each call describes the current visible page. Drop obsolete queued work
    // and abort its active HTTP inference when the user moves on.
    const desired = new Set(records.map((record) => record.title));
    if (!desired.has(this.activeTitle)) this.activeController?.abort();
    this.waiting = [...desired].filter(
      (title) =>
        !this.cache.has(title) &&
        title !== this.activeTitle &&
        Date.now() - (this.failures.get(title) || 0) >= 60_000
    );
    if (this.closed || !this.addonDir) {
      this.waiting = [];
      return { status: 'unavailable', items: [], pending: false };
    }
    this.drain();
    const translated = records.flatMap(({ id, title }) => {
      const translatedTitle = this.cache.get(title);
      return translatedTitle ? [{ id, translatedTitle }] : [];
    });
    return {
      status: 'ready',
      items: translated,
      pending: Boolean(this.waiting.length || (this.activeTitle && desired.has(this.activeTitle)))
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.idleTimer);
    this.waiting = [];
    this.activeController?.abort();
    this.child?.kill();
    this.cache.clear();
  }
}

module.exports = { ResearchTitleTranslator, foreignTitle, translationText };
