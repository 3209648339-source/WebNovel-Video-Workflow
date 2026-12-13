'use strict';

const { randomUUID } = require('node:crypto');

// Only the publisher's ordinary, anonymous, publicly visible free reader is opened.
// Frames exist for the duration of an analysis. No chapter transcription is retained.
async function viewFreeChapter(BrowserWindow, session, chapter, bookId, signal) {
  if (!chapter.publicPreview || !/^[1-9]\d{4,22}$/.test(chapter.id))
    throw Error('本章没有公开试读。');
  const url = 'https://fanqienovel.com/reader/' + chapter.id;
  const isolated = session.fromPartition('fanqie-preview-' + randomUUID(), { cache: false });
  isolated.setPermissionRequestHandler((_web, _permission, answer) => answer(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.on('will-download', (event) => event.preventDefault());
  const win = new BrowserWindow({
    show: false,
    width: 1160,
    height: 1500,
    useContentSize: true,
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true,
      backgroundThrottling: false,
      webSecurity: true
    }
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-redirect'])
    wc.on(event, (e, target) => {
      if (target !== url) e.preventDefault();
    });
  const stop = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  async function capture() {
    if (signal?.aborted) throw Error('本次试读已经结束。');
    await win.loadURL(url);
    if (wc.getURL() !== url) throw Error('本章没有可见公开试读。');
    const geometry = await wc.executeJavaScript(
      '(' +
        (async () => {
          const chapter = window.__INITIAL_STATE__?.reader?.chapterData;
          const reader = document.querySelector('.muye-reader-content');
          if (
            !reader ||
            !chapter ||
            ![false, 0, '0'].includes(chapter.needPay) ||
            [chapter.isChapterLock, chapter.isPaidPublication, chapter.isPaidStory].some((v) =>
              [true, 1, '1'].includes(v)
            )
          )
            return null;
          await document.fonts.ready;
          const paragraphs = [...reader.querySelectorAll('p')].filter(
            (p) => p.getBoundingClientRect().height > 0
          );
          if (paragraphs.length < 2) return null;
          let scroller = reader;
          while (
            scroller &&
            !(
              scroller.scrollHeight > scroller.clientHeight &&
              /auto|scroll/.test(getComputedStyle(scroller).overflowY)
            )
          )
            scroller = scroller.parentElement;
          scroller ||= document.scrollingElement;
          scroller.scrollTo({ top: 0, behavior: 'instant' });
          const first = paragraphs[0].getBoundingClientRect(),
            last = paragraphs.at(-1).getBoundingClientRect();
          return {
            book: String(chapter.bookId),
            item: String(chapter.itemId),
            n: Number(chapter.realChapterOrder || chapter.order),
            top: Math.floor(first.top + scroller.scrollTop),
            bottom: Math.ceil(last.bottom + scroller.scrollTop),
            left: Math.ceil(first.left),
            width: Math.floor(first.width),
            viewport: innerHeight
          };
        }).toString() +
        ')()'
    );
    if (
      !geometry ||
      geometry.book !== bookId ||
      geometry.item !== chapter.id ||
      geometry.n !== chapter.n ||
      geometry.width < 300 ||
      geometry.bottom <= geometry.top
    )
      throw Error('公开试读与章节未能对应。');
    const height = Math.min(1260, geometry.viewport - 110);
    const length = geometry.bottom - geometry.top;
    const pages = Math.ceil(length / height);
    const picks =
      pages <= 8
        ? Array.from({ length: pages }, (_, i) => i)
        : Array.from({ length: 8 }, (_, i) => Math.round((i * (pages - 1)) / 7));
    const images = [];
    for (const page of picks) {
      if (signal?.aborted) throw Error('本次试读已经结束。');
      const top = geometry.top + page * height;
      const scroll = await wc.executeJavaScript(
        '(' +
          (async (target) => {
            const reader = document.querySelector('.muye-reader-content');
            let scroller = reader;
            while (
              scroller &&
              !(
                scroller.scrollHeight > scroller.clientHeight &&
                /auto|scroll/.test(getComputedStyle(scroller).overflowY)
              )
            )
              scroller = scroller.parentElement;
            scroller ||= document.scrollingElement;
            scroller.scrollTo({ top: target, behavior: 'instant' });
            await new Promise((done) => {
              const timer=setTimeout(done,180);
              requestAnimationFrame(()=>requestAnimationFrame(()=>{clearTimeout(timer);done();}));
            });
            return scroller.scrollTop;
          }).toString() +
          ')(' +
          Math.max(0, top - 64) +
          ')'
      );
      const y = Math.max(0, Math.round(top - scroll)),
        h = Math.floor(Math.min(height, geometry.bottom - top, geometry.viewport - y));
      if (h < 1) throw Error('公开试读没有完整显示。');
      const frame = await wc.capturePage({ x: geometry.left, y, width: geometry.width, height: h });
      if (frame.isEmpty()) throw Error('公开试读画面不可用。');
      images.push({
        label: '第' + chapter.n + '章 · 画面' + (page + 1) + '/' + pages,
        mimeType: 'image/jpeg',
        data: frame.toJPEG(85).toString('base64')
      });
    }
    return { images, pages, picks: picks.map((n) => n + 1), complete: picks.length === pages };
  }
  let interrupt;
  const interrupted = new Promise((_, reject) => { interrupt=()=>reject(Error('番茄公开试读画面未完成，可重试本章。')); });
  const deadline = setTimeout(interrupt, 26000);
  win.once('closed',interrupt);
  signal?.addEventListener('abort',interrupt,{once:true});
  try {
    return await Promise.race([capture(),interrupted]);
  } finally {
    clearTimeout(deadline);
    win.removeListener('closed',interrupt);
    signal?.removeEventListener('abort',interrupt);
    stop();
  }
}
module.exports = { viewFreeChapter };
