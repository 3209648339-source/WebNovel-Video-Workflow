'use strict';

const { availableParallelism } = require('node:os');
const { performance } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');
const { validSender, trustedEntry } = require('./desktop-security.cjs');

const ROUND_MS = 200;
const ROUNDS = 6;
const SERVICE_TIMEOUT_MS = 4000;
const nonnegative = (number) => Number.isFinite(number) && number >= 0;

// A loaded URL can still have an empty document. Only monitor the first view of
// this window, before it can contain a user's active editing session.
async function loadFirstView(window, url, { isCurrent, signal, onFailure, deadlineMs = 20000 }) {
  const contents = window.webContents;
  const dismissal = new AbortController();
  let stop;
  const finished = new Promise((resolve) => {
    stop = resolve;
  });
  let ended = false;
  function finish() {
    ended = true;
    stop();
    dismissal.abort();
  }
  function onMessage(event, channel) {
    if (channel === 'desktop-first-view' && isCurrent() && validSender(event, window, url))
      finish();
  }
  contents.on('ipc-message', onMessage);
  contents.once('destroyed', finish);
  signal?.addEventListener('abort', finish, { once: true });
  try {
    let retry = true;
    while (!ended && isCurrent()) {
      let timer, probeTimer, onCrash, onShow;
      let expire;
      const stalled = new Promise((resolve) => {
        expire = () => resolve('stalled');
      });
      function pause() {
        clearTimeout(timer);
      }
      function arm() {
        pause();
        if (window.isVisible() && !window.isMinimized()) {
          timer = setTimeout(expire, deadlineMs);
          timer.unref();
        }
      }
      try {
        window.on('show', arm);
        window.on('restore', arm);
        window.on('hide', pause);
        window.on('minimize', pause);
        const crashed = new Promise((resolve) => {
          onCrash = () => resolve('stalled');
        });
        contents.once('render-process-gone', onCrash);
        arm();
        const navigation = window.loadURL(url).then(
          () => finished,
          (error) => error
        );
        const outcome = await Promise.race([finished, navigation, stalled, crashed]);
        if (ended || !isCurrent()) return;
        if (outcome === 'stalled') {
          // The renderer may have drawn before its notification reached main.
          // Cap the probe too: executeJavaScript can wait for a hung navigation.
          const displayed =
            trustedEntry(contents.getURL(), url) &&
            (await Promise.race([
              finished,
              contents
                .executeJavaScript("!!document.querySelector('html:not([data-desktop-session=pending]):not([data-desktop-session=login]) #main > *, html:not([data-desktop-session=pending]):not([data-desktop-session=login]) #nav > *, #desktop-auth .membership-page, dialog[open]')")
                .catch(() => false),
              new Promise((resolve) => {
                probeTimer = setTimeout(() => resolve(false), Math.min(1200, deadlineMs));
              })
            ]));
          if (displayed || ended || !isCurrent()) return;
        } else if (
          ![-2, -3, -101].includes(outcome?.errno) &&
          !/\bERR_(FAILED|ABORTED|CONNECTION_RESET)\b/.test(outcome?.message || '')
        ) {
          throw outcome;
        }
        if (!retry) {
          // A hidden login-at-startup window must never bring a dialog forward.
          if (!window.isVisible() || window.isMinimized())
            await Promise.race([
              finished,
              new Promise((resolve) => {
                onShow = () => {
                  if (window.isVisible() && !window.isMinimized()) resolve();
                };
                window.on('show', onShow);
                window.on('restore', onShow);
              })
            ]);
          if (ended || !isCurrent()) return;
          const again = await Promise.race([finished, onFailure(dismissal.signal)]);
          if (ended || !isCurrent()) return;
          if (!again) return 'exit';
        }
        retry = false;
        await Promise.race([finished, wait(200)]);
      } finally {
        pause();
        clearTimeout(probeTimer);
        contents.removeListener('render-process-gone', onCrash);
        if (onShow) {
          window.removeListener('show', onShow);
          window.removeListener('restore', onShow);
        }
        window.removeListener('show', arm);
        window.removeListener('restore', arm);
        window.removeListener('hide', pause);
        window.removeListener('minimize', pause);
      }
    }
  } finally {
    finish();
    signal?.removeEventListener('abort', finish);
    contents.removeListener('destroyed', finish);
    contents.removeListener('ipc-message', onMessage);
  }
}

function createDesktopHealth({ app, getService, now = () => performance.now() }) {
  let currentUnresponsive = false;
  let unresponsiveCount = 0;
  let abnormalExits = 0;

  function observeWindow(window) {
    window.on('unresponsive', () => {
      if (!currentUnresponsive) unresponsiveCount++;
      currentUnresponsive = true;
    });
    window.on('responsive', () => {
      currentUnresponsive = false;
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      if (details?.reason !== 'clean-exit') abnormalExits++;
      currentUnresponsive = false;
    });
  }

  async function local(signal) {
    const started = now();
    const key = (entry) => `${entry.pid}:${entry.creationTime}`;
    const start = new Map(app.getAppMetrics().map((entry) => [key(entry), entry]));
    let worstDelayMs = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const before = now();
      await wait(ROUND_MS, undefined, { signal });
      worstDelayMs = Math.max(worstDelayMs, now() - before - ROUND_MS);
    }
    const metrics = app.getAppMetrics();
    const elapsed = (now() - started) / 1000;
    let cpuSeconds = 0;
    let measuredProcesses = 0;
    let memoryKb = 0;
    let memoryProcesses = 0;
    for (const entry of metrics) {
      const previous = start.get(key(entry));
      const before = previous?.cpu?.cumulativeCPUUsage;
      const after = entry.cpu?.cumulativeCPUUsage;
      if (nonnegative(before) && nonnegative(after) && before <= after) {
        measuredProcesses++;
        cpuSeconds += after - before;
      }
      if (nonnegative(entry.memory?.workingSetSize)) {
        memoryKb += entry.memory.workingSetSize;
        memoryProcesses++;
      }
    }
    return {
      status: worstDelayMs >= 100 || unresponsiveCount || abnormalExits ? 'warning' : 'ready',
      processCount: metrics.length,
      cpuPercent:
        measuredProcesses && elapsed > 0
          ? Math.round((cpuSeconds * 1000) / (elapsed * availableParallelism())) / 10
          : null,
      memoryMib: memoryProcesses ? Math.round(memoryKb / 1024) : null,
      worstDelayMs: Math.round(worstDelayMs),
      currentUnresponsive,
      unresponsiveCount,
      abnormalExits
    };
  }

  async function service(signal) {
    const { baseUrl, fetch } = getService() || {};
    if (!baseUrl || typeof fetch !== 'function') return { status: 'unavailable' };
    const started = now();
    const timeout = AbortSignal.timeout(SERVICE_TIMEOUT_MS);
    try {
      const serviceRoot = baseUrl.replace(/\/+$/, '').replace(/\/api$/, '');
      const result = await fetch(serviceRoot + '/health', {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: 'error',
        cache: 'no-store'
      });
      void result.body?.cancel().catch(() => {});
      return {
        status: result.ok ? 'ready' : 'warning',
        latencyMs: Math.max(0, Math.round(now() - started)),
        httpStatus: result.status
      };
    } catch {
      return {
        status: signal?.aborted ? 'unavailable' : 'warning',
        timedOut: timeout.aborted,
        latencyMs: Math.max(0, Math.round(now() - started))
      };
    }
  }

  return { observeWindow, loadFirstView, local, service };
}

module.exports = { createDesktopHealth, loadFirstView };
