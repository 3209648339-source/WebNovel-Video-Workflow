'use strict';

const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { MEMBERSHIP_ROOT, RELEASE_BASE } = require('./membership-origin.cjs');
const { normalizeHomeAnnouncements, unavailableHomeAnnouncements } = require('./home-announcements.cjs');
const { imageType } = require('./research-image-search.cjs');
const { tutorialDocumentUrl } = require('./tutorial-document.cjs');
const { createManagedRankingPresentation } = require('./managed-ranking-presentation.cjs');
const { verifyManifest } = require('./update-client.cjs');

const apiRoot = new URL('platform-api/public/', MEMBERSHIP_ROOT);
const publicReleaseManifest = new URL('latest.json', RELEASE_BASE);
const publicReleaseSummary = /^[\u3400-\u4dbf\u4e00-\u9fff0-9 ，。！？、；：（）《》「」“”]{1,120}$/u;
const contactPath = /^\/reignix\/platform-assets\/contact\/[A-Za-z0-9_-]{1,96}\.(png|jpe?g|webp)$/;
const contactQqPattern = /^[1-9]\d{4,14}$/;
const contactTypes = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  webp: 'image/webp'
};
const contentCacheMs = 60000;
const retryAfterMs = 5000;
const contactStaleMs = 5 * 60000;

async function fetchBytes(fetchImpl, url, mime, limit) {
  const response = await fetchImpl(url.href, {
    headers: { Accept: mime, 'Cache-Control': 'no-cache' },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(1500)
  });
  const actual = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (
    !response.ok ||
    response.redirected ||
    actual !== mime ||
    Number(response.headers.get('content-length')) > limit ||
    !response.body
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Public operations response unavailable');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new Error('Public operations response exceeds its size limit');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function fetchData(fetchImpl, resource, limit) {
  const bytes = await fetchBytes(fetchImpl, new URL(resource, apiRoot), 'application/json', limit);
  const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (payload?.code !== 0 || !payload.data || typeof payload.data !== 'object')
    throw new Error('Invalid public operations data');
  return payload.data;
}

function managedProviderHelpUrl(value, bundled) {
  if (typeof value !== 'string' || value.length > 200 ||
      /[\s\p{Cc}\p{Cf}<>\\]|%(?:2e|2f|5c|00)/iu.test(value)) return;
  try {
    const known = new URL(bundled);
    const candidate = new URL(value);
    if (candidate.href.length > 200 || known.protocol !== 'https:' || candidate.origin !== known.origin ||
        ![known.origin, known.origin + '/'].some((prefix) =>
          value === prefix || (prefix.endsWith('/') && value.startsWith(prefix))) ||
        (candidate.search && candidate.search !== known.search) ||
        (candidate.hash && candidate.hash !== known.hash)) return;
    const namespace = known.hostname === 'github.com'
      ? known.pathname.split('/').slice(0, 3).join('/')
      : known.hostname === 'liblibai-web-static.liblib.cloud' ? '/cli' : '';
    if (namespace && candidate.pathname !== namespace &&
        !candidate.pathname.startsWith(namespace + '/')) return;
    return candidate.href;
  } catch {
    return undefined;
  }
}

function helpForProvider(help, id) {
  const change = help && Object.hasOwn(help, id) ? help[id] : null;
  return change && !Array.isArray(change) && typeof change === 'object' ? change : null;
}

function projectProviderHelp(catalog, help) {
  const key = Array.isArray(catalog.vendors) ? 'vendors' : 'providers';
  if (!Array.isArray(catalog[key]) || !help) return catalog;
  return {
    ...catalog,
    [key]: catalog[key].map((provider) => {
      const change = helpForProvider(help, provider.id);
      if (!change) return provider;
      const websiteUrl = managedProviderHelpUrl(change.websiteUrl, provider.websiteUrl);
      const docsUrl = managedProviderHelpUrl(change.docsUrl, provider.docsUrl);
      const description = typeof change.description === 'string' &&
        !/[\p{Cc}\p{Cf}<>]/u.test(change.description) && change.description.length <= 140
        ? change.description.trim() : '';
      return {
        ...provider,
        ...(websiteUrl && { websiteUrl }),
        ...(docsUrl && { docsUrl }),
        ...(description && description !== 'disabled' ? { helpDescription: description } : {})
      };
    })
  };
}

function normalizeSettings(data) {
  if (
    data.schemaVersion !== 1 ||
    (data.tutorialUrl !== null && !tutorialDocumentUrl(data.tutorialUrl)) ||
    (data.purchaseContactImage !== null &&
      (typeof data.purchaseContactImage !== 'string' ||
        !contactPath.test(data.purchaseContactImage))) ||
    (data.purchaseContactQq !== undefined &&
      data.purchaseContactQq !== null &&
      (typeof data.purchaseContactQq !== 'string' ||
        !contactQqPattern.test(data.purchaseContactQq)))
  )
    throw new Error('Invalid public settings');
  return {
    tutorialUrl: tutorialDocumentUrl(data.tutorialUrl),
    purchaseContactImage: data.purchaseContactImage,
    ...(data.purchaseContactQq !== undefined ? { purchaseContactQq: data.purchaseContactQq } : {})
  };
}

function createManagedPublicOperations({
  fetchImpl = fetch,
  bundledTutorialUrl = '',
  releasePublicKey,
  now = Date.now
} = {}) {
  let latestNotices;
  let noticesPending;
  let latestSettings;
  let settingsPending;
  let nextSettingsAttempt = 0;
  let contactSettingsUntil = 0;
  let latestProviderHelp;
  let providerHelpPending;
  let nextProviderHelpAttempt = 0;
  let contactCache;
  let contactPending;
  let releaseInfo;
  let releasePending;
  let nextReleaseAttempt = 0;

  const notices = () => latestNotices ?? unavailableHomeAnnouncements();
  const rankingCatalog = createManagedRankingPresentation({
    read: () => fetchData(fetchImpl, 'settings?catalog=rankings', 12 * 1024),
    now
  });

  function refreshNotices() {
    noticesPending ??= fetchData(fetchImpl, 'notices?limit=50', 1024 * 1024)
      .then(
        (data) =>
          (latestNotices = {
            status: 'ready',
            source: 'server',
            items: normalizeHomeAnnouncements(data)
          })
      )
      .catch(() => {
        if (latestNotices) latestNotices = { ...latestNotices, source: 'cached' };
        return notices();
      })
      .finally(() => {
        noticesPending = undefined;
      });
    return noticesPending;
  }

  async function settings() {
    if (settingsPending) return settingsPending;
    if (now() < nextSettingsAttempt) return latestSettings;
    settingsPending = fetchData(fetchImpl, 'settings', 16 * 1024)
      .then((data) => {
        latestSettings = normalizeSettings(data);
        contactSettingsUntil = now() + contactStaleMs;
        if (contactCache?.path !== latestSettings.purchaseContactImage) contactCache = undefined;
        nextSettingsAttempt = now() + contentCacheMs;
        return latestSettings;
      })
      .catch(() => {
        nextSettingsAttempt = now() + retryAfterMs;
        return latestSettings;
      })
      .finally(() => {
        settingsPending = undefined;
      });
    return settingsPending;
  }

  async function supportImage() {
    const configured = await settings();
    if (!configured) return;
    const path = configured.purchaseContactImage;
    if (path === null) return { disabled: true };
    const isCurrent = () => latestSettings?.purchaseContactImage === path && now() < contactSettingsUntil;
    if (!isCurrent()) return;
    if (contactCache?.path === path && now() < contactCache.freshUntil) return contactCache;
    if (contactPending?.path === path) return contactPending.promise;
    const contentType = contactTypes[contactPath.exec(path)[1]];
    const promise = fetchBytes(
      fetchImpl,
      new URL(path, MEMBERSHIP_ROOT),
      contentType,
      2 * 1024 * 1024
    )
      .then((bytes) => {
        if (imageType(bytes).mime !== contentType)
          throw new Error('Public contact image type differs from its path');
        if (!isCurrent()) return;
        const fetchedAt = now();
        contactCache = {
          bytes, contentType, path,
          freshUntil: fetchedAt + contentCacheMs,
          staleUntil: fetchedAt + contactStaleMs
        };
        return contactCache;
      })
      .catch(() =>
        isCurrent() && contactCache?.path === path && now() < contactCache.staleUntil
          ? contactCache
          : undefined
      )
      .finally(() => {
        if (contactPending?.promise === promise) contactPending = undefined;
      });
    contactPending = { path, promise };
    return promise;
  }

  async function refreshProviderHelp() {
    if (now() >= nextProviderHelpAttempt) {
      providerHelpPending ??= fetchData(fetchImpl, 'settings?catalog=providers', 64 * 1024)
        .then(({ schemaVersion, providerHelp }) => {
          if (schemaVersion !== 1 || !providerHelp || Array.isArray(providerHelp) ||
              typeof providerHelp !== 'object' || Object.keys(providerHelp).length > 64)
            throw new Error('Invalid provider help');
          latestProviderHelp = providerHelp;
          nextProviderHelpAttempt = now() + contentCacheMs;
        })
        .catch(() => {
          nextProviderHelpAttempt = now() + retryAfterMs;
        })
        .finally(() => {
          providerHelpPending = undefined;
        });
      await providerHelpPending;
    }
  }

  async function providerCatalog(catalog) {
    await refreshProviderHelp();
    return projectProviderHelp(catalog, latestProviderHelp);
  }

  async function providerGuide({ id, docsUrl }) {
    await refreshProviderHelp();
    return managedProviderHelpUrl(helpForProvider(latestProviderHelp, id)?.docsUrl, docsUrl);
  }

  function publicRelease() {
    if (!releasePublicKey && !existsSync(join(__dirname, 'release-public-key.pem'))) return Promise.resolve(null);
    if (releasePending) return releasePending;
    if (now() < nextReleaseAttempt)
      return Promise.resolve(releaseInfo?.expiresAt > now() ? releaseInfo : null);
    releasePending = fetchBytes(fetchImpl, publicReleaseManifest, 'application/json', 16 * 1024)
      .then((bytes) => {
        const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (typeof manifest?.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(manifest.signature))
          throw new Error('Invalid public release signature');
        const key = releasePublicKey ?? readFileSync(join(__dirname, 'release-public-key.pem'));
        const payload = verifyManifest(manifest, key, manifest.payload?.version, {
          platform: 'win32', allowOlder: true
        });
        const expiresAt = Date.parse(payload.expiresAt);
        if (expiresAt <= now()) throw new Error('Public release has expired');
        const summary = payload.notes;
        releaseInfo = payload.notesPolicy === 'public-maintenance-v1' &&
          typeof payload.productVersion === 'string' &&
          typeof summary === 'string' && summary.trim() === summary && publicReleaseSummary.test(summary) &&
          /[\u3400-\u4dbf\u4e00-\u9fff]/u.test(summary) && !/[0-9]{6,}/.test(summary)
          ? { version: payload.productVersion, summary, expiresAt }
          : null;
        nextReleaseAttempt = Math.min(now() + contentCacheMs, expiresAt);
        return releaseInfo;
      })
      .catch(() => {
        releaseInfo = null;
        nextReleaseAttempt = now() + retryAfterMs;
        return null;
      })
      .finally(() => {
        releasePending = undefined;
      });
    return releasePending;
  }

  return {
    notices,
    refreshNotices,
    rankingCatalog,
    async tutorialUrl() {
      const configured = await settings();
      return configured ? configured.tutorialUrl : bundledTutorialUrl;
    },
    async contactQq() {
      const configured = await settings();
      if (!configured || !Object.hasOwn(configured, 'purchaseContactQq')) return undefined;
      return configured.purchaseContactQq;
    },
    providerCatalog,
    providerGuide,
    publicRelease,
    supportImage
  };
}

module.exports = { createManagedPublicOperations };
