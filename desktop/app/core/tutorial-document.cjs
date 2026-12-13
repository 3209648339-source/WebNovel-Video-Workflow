'use strict';

function tutorialDocumentUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    const trusted = /(?:^|\.)(?:feishu\.cn|larksuite\.com)$/.test(url.hostname);
    if (
      url.protocol !== 'https:' ||
      !trusted ||
      url.username ||
      url.password ||
      url.port ||
      !/^\/(?:docx|docs|wiki)\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

async function openTutorialDocument(value, openExternal) {
  if (!value) return { opened: false };
  const url = tutorialDocumentUrl(value);
  if (!url) return { opened: false, unavailable: true };
  try {
    await openExternal(url);
    return { opened: true };
  } catch {
    return { opened: false, unavailable: true };
  }
}
module.exports = { openTutorialDocument, tutorialDocumentUrl };
