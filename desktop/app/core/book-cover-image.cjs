'use strict';

function shuqiCoverUrl(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\/img-tailor\.11222\.cn\/bcv\/(?:big|720p)\/[\w-]+\.(?:jpe?g|png|webp)$/i.test(raw)) return '';
  return raw.replace(/^http:/i, 'https:');
}
function editionCoverUrl(raw, platform, bookId) {
  if (typeof raw !== 'string' || !/^[1-9]\d{0,19}$/.test(bookId)) return '';
  const value = raw.replace(/^\/\//, 'https://').replace(/^http:/i, 'https:');
  let u;
  try { u = new URL(value); } catch { return ''; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash) return '';
  if (platform === 'faloo') return u.hostname === 'img.faloo.com' && !u.search &&
    /^\/Novel\/\d+x\d+\/\d+\/\d+\/\d+\.jpg$/i.test(u.pathname) ? u.href : '';
  if (platform === 'zongheng') return u.hostname === 'static.zongheng.com' && !u.search &&
    /^\/upload\/cover\/[\da-f]{2}\/[\da-f]{2}\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(u.pathname) ? u.href : '';
  if (platform === 'qimao' && ['cdn.qimao.com','cdn.wtzw.com'].includes(u.hostname) &&
      /^\/bookimg\/(?:zww\/upload\/readerCover|public\/images\/cover)\/[\w/-]+\.(?:jpe?g|png|webp)$/i.test(u.pathname) &&
      (!u.search || /^\?time=\d+$/.test(u.search))) return u.href;
  if (platform !== 'jinjiang') return '';
  if (/^i\d+-static\.jjwxc\.net$/.test(u.hostname)) {
    if (u.pathname === '/novelimage.php' && u.searchParams.get('novelid') === bookId &&
        /^\?novelid=\d+&coverid=\d+&ver=[\da-f]+$/i.test(u.search)) return u.href;
    if (u.pathname === '/authorimagespace.php' &&
        /^\?path=[\w%+=/-]+&imageName=[\w.%-]+\.(?:jpe?g|png|webp)$/i.test(u.search)) return u.href;
    if (/^\/tmp\/backend\/authorspace\/[\w/-]+\.(?:jpe?g|png|webp)$/i.test(u.pathname) && !u.search) return u.href;
  }
  const publicArt = {
    'bbs-static.jjwxc.net': /^\/upload\/\d{6}\/\d{2}\/[\w-]+\.(?:jpe?g|png)$/i,
    'pic1.imgdb.cn': /^\/i\/[\w/-]+\.(?:jpe?g|png)$/i,
    'img12.360buyimg.com': /^\/ddimg\/jfs\/[\w/-]+\.(?:jpe?g|png)$/i,
    'pic.rmb.bdstatic.com': /^\/bjh\/portrait\/[\w-]+\.(?:jpe?g|png)$/i
  };
  return !u.search && Object.hasOwn(publicArt, u.hostname) && publicArt[u.hostname].test(u.pathname) ? u.href : '';
}
async function fetchCover(url, qidianId, { shuqi = false, platform, bookId, request = fetch } = {}) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !(platform ? u.href === editionCoverUrl(url, platform, bookId) : shuqi ? u.href === shuqiCoverUrl(url) : qidianId ? u.href === 'https://bookcover.yuewen.com/qdbimg/349573/' + qidianId + '/150.webp'
        : /^(?:[a-z0-9-]+\.)+(?:byteimg\.com|fqnovelpic\.com)$/.test(u.hostname))
    )
      return '';
    const resp = await request(u, { redirect: 'error', signal: AbortSignal.timeout(4500) });
    const limit = platform === 'jinjiang' ? 800000 : 480000;
    if (!resp.ok || Number(resp.headers.get('content-length')) > limit) return '';
    const chunks = [];
    let size = 0;
    for await (const chunk of resp.body) {
      size += chunk.length;
      if (size > limit) return '';
      chunks.push(chunk);
    }
    const b = Buffer.concat(chunks);
    const mime =
      b[0] === 255 && b[1] === 216 && b[2] === 255
        ? 'jpeg'
        : b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
          ? 'png'
          : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
            ? 'webp'
            : '';
    return mime ? 'data:image/' + mime + ';base64,' + b.toString('base64') : '';
  } catch {
    return '';
  }
}

async function editionCover(platform, bookId, sources, prior, request) {
  const candidates = [...new Set(sources.map(s => editionCoverUrl(s, platform, bookId)).filter(Boolean))];
  for (const url of candidates) {
    if (prior?.coverUrl === url && prior.coverData) return {coverUrl:url, coverData:prior.coverData};
    const data = await fetchCover(url, null, { platform, bookId, request });
    if (data) return {coverUrl:url, coverData:data};
  }
  return {coverUrl:candidates[0] || '', coverData:''};
}
module.exports = { fetchCover, shuqiCoverUrl, editionCover };
