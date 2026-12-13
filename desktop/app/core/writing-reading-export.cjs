'use strict';

const crypto = require('node:crypto');
const { isIndonesian } = require('./writing-market.cjs');
const { parseBlocks, parseInline } = require('../ui/writing-article-preview.js');
const { parseFiction } = require('../ui/writing-reading-view.js');

const KINDS = new Set(['short', 'long', 'article']);
const DEFAULT_TITLES = { short: '短篇阅读稿', long: '长篇阅读稿', article: '文章阅读稿' };
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
const hash = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

// Static, local fonts only. No URL, import, media or script can be supplied by a manuscript.
const CSS = `
:root{color-scheme:light}
*,*::before,*::after{box-sizing:border-box}
html{background:#f1f2f5;color:#25272b}
body{margin:0;padding:28px 16px 40px;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
.reading-paper{width:720px;max-width:100%;margin:0 auto;padding:28px 36px 40px;border:1px solid #e1e4eb;border-radius:12px;background:#fffdf9;color:#25272b;font-size:17px;line-height:1.85;letter-spacing:.015em;text-align:left;overflow-wrap:anywhere;word-break:normal;box-shadow:0 8px 28px #00000012}
.reading-paper>*{min-width:0;max-width:100%}
p{padding:0;margin:0 0 .72em;color:inherit;font-size:inherit;line-height:inherit;white-space:pre-wrap}
h1,h2,h3,h4,h5,h6{color:#202329;line-height:1.55;font-weight:650;white-space:pre-wrap;overflow-wrap:anywhere;text-wrap:balance;break-after:avoid-page}
h1{font-size:25px;margin:0 0 1.1em}
h2{font-size:21px;margin:1.6em 0 .9em}
h3{font-size:19px;margin:1.4em 0 .8em}
h4,h5,h6{font-size:17px;margin:1.3em 0 .72em}
h2:first-child,h3:first-child{margin-top:0}
hr{height:1px;border:0;background:#dcdfe5;margin:1.45em 0}
.ending{text-align:center;color:#737780;margin:1.5em 0 0;font-size:14px}
ul,ol{padding-inline-start:1.5em;margin:0 0 .9em}
li{margin:0 0 .4em;white-space:pre-wrap}
blockquote{margin:1em 0;padding:.1em 0 .1em 1em;border-inline-start:3px solid #b3bdcc;color:#525967;white-space:pre-wrap}
strong{font-weight:700}
em{font-style:italic}
code{font-family:ui-monospace,Consolas,monospace;font-size:.92em;background:#edf0f4;border-radius:3px;padding:.08em .2em;overflow-wrap:anywhere}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#edf0f4;border-radius:6px;padding:.8em 1em;margin:0 0 1em}
pre code{padding:0;background:none}
.reading-paper>:last-child{margin-bottom:0}
@media(max-width:650px){html{background:#fffdf9}body{padding:0}.reading-paper{width:100%;padding:23px 19px 30px;border:0;border-radius:0;box-shadow:none}h1{font-size:23px}h2{font-size:20px}}
@page{margin:18mm}
@media print{html,body{background:#fff;color:#000}body{padding:0}.reading-paper{width:auto;max-width:none;padding:0;border:0;border-radius:0;background:#fff;box-shadow:none}p,li{orphans:2;widows:2}h1,h2,h3,h4,h5,h6{break-after:avoid-page}.ending{break-before:avoid-page}pre,blockquote{break-inside:avoid-page}}
`.trim();

function inline(text) {
  // A raw tag is quoted source text. Do not treat underscores or stars inside
  // its attributes/script example as Markdown and alter the visible example.
  if (/<\/?[a-z][^>]*>|<!--|<!doctype/i.test(text)) return escape(text);
  function tokens(items) {
    return items
      .map((token) => {
        if (token.type === 'strong' || token.type === 'em')
          return `<${token.type}>${tokens(token.children || [])}</${token.type}>`;
        if (token.type === 'code') return `<code>${escape(token.text)}</code>`;
        // Keep sources readable/copyable, but generate no clickable network or executable URL.
        if (token.type === 'link')
          return escape(token.text === token.href ? token.text : `${token.text}（${token.href}）`);
        return escape(token.text || '');
      })
      .join('');
  }
  return tokens(parseInline(text));
}

function articleBlocks(blocks) {
  return blocks
    .map((block) => {
      if (block.type === 'heading')
        return `<h${block.level}>${inline(block.text)}</h${block.level}>`;
      if (block.type === 'rule') return '<hr>';
      if (block.type === 'quote') return `<blockquote>${inline(block.text)}</blockquote>`;
      if (block.type === 'code') return `<pre><code>${escape(block.text)}</code></pre>`;
      if (block.type === 'list') {
        const ordered = block.kind === 'ordered',
          tag = ordered ? 'ol' : 'ul';
        return `<${tag}${ordered && block.start !== 1 ? ` start="${Number(block.start)}"` : ''}>${block.items.map((text) => `<li>${inline(text)}</li>`).join('')}</${tag}>`;
      }
      return `<p>${inline(block.text)}</p>`;
    })
    .join('\n');
}

function fictionBlocks(blocks) {
  return blocks
    .map((block) => {
      if (block.type === 'heading')
        return `<h${block.level}>${escape(block.text)}</h${block.level}>`;
      if (block.type === 'divider') return '<hr>';
      if (block.type === 'ending') return `<p class="ending">${escape(block.text)}</p>`;
      return `<p>${escape(block.text)}</p>`;
    })
    .join('\n');
}

function renderWritingReadingHtml(content, { kind = 'article', title, targetMarket, market } = {}) {
  if (typeof content !== 'string') throw new TypeError('阅读导出正文必须是纯文本。');
  if (content.length > 2000000)
    throw new RangeError('文稿超过阅读导出上限，请分章导出；没有截断原稿。');
  if (!KINDS.has(kind)) throw new TypeError('阅读导出类型必须是 short、long 或 article。');
  if (title !== undefined && (typeof title !== 'string' || title.length > 1000))
    throw new TypeError('阅读导出标题格式不正确。');
  const blocks = kind === 'article' ? parseBlocks(content) : parseFiction(content);
  const firstTitle = blocks.find((block) => block.type === 'heading' && block.level === 1)?.text;
  const indonesian = isIndonesian({ targetMarket, market });
  const documentTitle =
    title?.trim() || firstTitle || (indonesian ? 'Naskah bacaan' : DEFAULT_TITLES[kind]);
  const sourceSha256 = hash(content),
    cssHash = crypto.createHash('sha256').update(CSS, 'utf8').digest('base64');
  const hasTitle = blocks[0]?.type === 'heading' && blocks[0].level === 1;
  const heading = !hasTitle && title?.trim() ? `<h1>${escape(title.trim())}</h1>\n` : '';
  const body = kind === 'article' ? articleBlocks(blocks) : fictionBlocks(blocks);
  return `<!doctype html>
<html lang="${indonesian ? 'id' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'sha256-${cssHash}'; img-src 'none'; connect-src 'none'; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="source-artifact-sha256" content="${sourceSha256}">
<meta name="writing-kind" content="${kind}">
<title>${escape(documentTitle)}</title>
<style>${CSS}</style>
</head>
<body>
<main class="reading-paper reading-paper--${kind}" aria-label="${indonesian ? 'Teks cerita' : kind === 'article' ? '文章正文' : '小说正文'}">
${heading}${body}
</main>
</body>
</html>
`;
}

module.exports = { renderWritingReadingHtml };
