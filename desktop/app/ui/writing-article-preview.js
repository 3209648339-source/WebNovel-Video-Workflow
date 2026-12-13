(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SJWritingArticlePreview = { render: api.render };
})(typeof window === 'object' ? window : null, function () {
  'use strict';
  // Deliberately small text parser. Never feed manuscript text to innerHTML,
  // an HTML parser, a media element, a stylesheet or an executable URL.
  function safeLink(value) {
    if (typeof value !== 'string' || value.length > 4096 || /[\s\u0000-\u001f\u007f]/.test(value))
      return null;
    try {
      var url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port
        ? url.href
        : null;
    } catch {
      return null;
    }
  }
  function trimUrl(value) {
    value = value.replace(/[.,;!?，。；！？、）》】』」]+$/u, '');
    [
      ['(', ')'],
      ['[', ']'],
      ['{', '}']
    ].forEach(function (pair) {
      while (value.endsWith(pair[1]) && value.split(pair[1]).length > value.split(pair[0]).length)
        value = value.slice(0, -1);
    });
    return value;
  }
  function parseInline(value, depth) {
    depth = depth || 0;
    var tokens = [],
      plain = '',
      i = 0;
    function flush() {
      if (plain) {
        tokens.push({ type: 'text', text: plain });
        plain = '';
      }
    }
    while (i < value.length) {
      var rest = value.slice(i),
        match;
      if (value[i] === '\\' && i + 1 < value.length && /[\\`*_[\]{}()#!>+-]/.test(value[i + 1])) {
        plain += value[i + 1];
        i += 2;
        continue;
      }
      // Keep image syntax visible as text; no image element or automatic fetch.
      if ((match = rest.match(/^!\[[^\]\n]{0,500}\]\([^\n)]{0,4096}\)/))) {
        plain += match[0];
        i += match[0].length;
        continue;
      }
      if ((match = rest.match(/^\[([^\]\n]{1,500})\]\(([^\n)]{1,4096})\)/))) {
        var href = safeLink(match[2]);
        if (href) {
          flush();
          tokens.push({ type: 'link', text: match[1], href: href });
        } else plain += match[0];
        i += match[0].length;
        continue;
      }
      if (rest.startsWith('https://')) {
        match = rest.match(/^https:\/\/[^\s<>"'`]+/);
        var raw = match && trimUrl(match[0]),
          url = raw && safeLink(raw);
        if (url) {
          flush();
          tokens.push({ type: 'link', text: raw, href: url });
          i += raw.length;
          continue;
        }
      }
      var delimiter = rest.startsWith('**')
        ? '**'
        : rest.startsWith('__')
          ? '__'
          : value[i] === '*'
            ? '*'
            : value[i] === '_'
              ? '_'
              : null;
      if (delimiter && depth < 3) {
        var end = value.indexOf(delimiter, i + delimiter.length);
        if (end > i + delimiter.length) {
          flush();
          tokens.push({
            type: delimiter.length === 2 ? 'strong' : 'em',
            children: parseInline(value.slice(i + delimiter.length, end), depth + 1)
          });
          i = end + delimiter.length;
          continue;
        }
      }
      if (value[i] === '`') {
        var close = value.indexOf('`', i + 1);
        if (close > i + 1) {
          flush();
          tokens.push({ type: 'code', text: value.slice(i + 1, close) });
          i = close + 1;
          continue;
        }
      }
      plain += value[i++];
    }
    flush();
    return tokens;
  }
  function parseBlocks(content) {
    var lines = content
        .replace(/^\ufeff/, '')
        .replace(/\r\n?/g, '\n')
        .split('\n'),
      blocks = [],
      paragraph = [],
      list = null,
      quote = [],
      code = null;
    function flushParagraph() {
      if (paragraph.length) {
        blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
        paragraph = [];
      }
    }
    function flushList() {
      if (list) {
        blocks.push(list);
        list = null;
      }
    }
    function flushQuote() {
      if (quote.length) {
        blocks.push({ type: 'quote', text: quote.join('\n') });
        quote = [];
      }
    }
    lines.forEach(function (line) {
      if (code) {
        if (/^\s{0,3}```/.test(line)) {
          blocks.push({ type: 'code', text: code.join('\n') });
          code = null;
        } else code.push(line);
        return;
      }
      if (/^\s{0,3}```/.test(line)) {
        flushParagraph();
        flushList();
        flushQuote();
        code = [];
        return;
      }
      if (!line.trim()) {
        flushParagraph();
        flushList();
        flushQuote();
        return;
      }
      var match = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
      if (match) {
        flushParagraph();
        flushList();
        flushQuote();
        blocks.push({
          type: 'heading',
          level: match[1].length,
          text: match[2].replace(/\s+#+\s*$/, '')
        });
        return;
      }
      if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)) {
        flushParagraph();
        flushList();
        flushQuote();
        blocks.push({ type: 'rule' });
        return;
      }
      if ((match = line.match(/^\s{0,3}>\s?(.*)$/))) {
        flushParagraph();
        flushList();
        quote.push(match[1]);
        return;
      }
      var bullet = line.match(/^\s{0,3}[-+*]\s+(.+)$/),
        ordered = line.match(/^\s{0,3}(\d{1,4})[.)、]\s+(.+)$/);
      if (bullet || ordered) {
        flushParagraph();
        flushQuote();
        var kind = ordered ? 'ordered' : 'unordered';
        if (list && list.kind !== kind) flushList();
        if (!list)
          list = { type: 'list', kind: kind, start: ordered ? Number(ordered[1]) : 1, items: [] };
        list.items.push(ordered ? ordered[2] : bullet[1]);
        return;
      }
      if (list && /^\s{2,}\S/.test(line)) {
        list.items[list.items.length - 1] += '\n' + line.trim();
        return;
      }
      flushList();
      flushQuote();
      paragraph.push(line);
    });
    if (code) blocks.push({ type: 'code', text: code.join('\n') });
    flushParagraph();
    flushList();
    flushQuote();
    return blocks;
  }
  function render(container, options) {
    options = options || {};
    if (!container || typeof container.replaceChildren !== 'function' || !container.ownerDocument)
      throw new TypeError('文章预览需要有效的容器。');
    if (typeof options.content !== 'string') throw new TypeError('文章正文必须是纯文本。');
    if (options.content.length > 2000000)
      throw new RangeError('文章超过预览上限，请分篇查看，未截断冒充完整正文。');
    if (
      options.title !== undefined &&
      (typeof options.title !== 'string' || options.title.length > 1000)
    )
      throw new TypeError('文章预览标题格式不正确。');
    var doc = container.ownerDocument,
      root = doc.createElement('section');
    root.className = 'sj-article-preview';
    root.setAttribute('aria-label', '手机文稿阅读预览');
    function element(tag, className, text) {
      var node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function inline(parent, text) {
      appendTokens(parent, parseInline(text));
    }
    function appendTokens(parent, tokens) {
      tokens.forEach(function (token) {
        if (token.type === 'text') {
          parent.appendChild(doc.createTextNode(token.text));
          return;
        }
        var node = element(
          token.type === 'link'
            ? 'a'
            : token.type === 'strong'
              ? 'strong'
              : token.type === 'em'
                ? 'em'
                : 'code'
        );
        if (token.type === 'link') {
          node.href = token.href;
          node.target = '_blank';
          node.rel = 'noopener noreferrer';
          node.referrerPolicy = 'no-referrer';
          node.textContent = token.text;
        } else if (token.children) appendTokens(node, token.children);
        else node.textContent = token.text;
        parent.appendChild(node);
      });
    }
    var caption = element('header', 'sj-article-preview__caption');
    caption.appendChild(element('strong', '', '手机阅读预览 · 390px'));
    caption.appendChild(element('span', '', '本地阅读排版，发布后以平台显示为准。'));
    root.appendChild(caption);
    var paper = element('article', 'sj-article-preview__paper');
    paper.setAttribute('aria-label', options.title || '文章正文');
    var blocks = parseBlocks(options.content);
    if (options.title && !(blocks[0] && blocks[0].type === 'heading' && blocks[0].level === 1)) {
      var title = element('h1');
      title.textContent = options.title;
      paper.appendChild(title);
    }
    blocks.forEach(function (block) {
      var node;
      if (block.type === 'rule') node = element('hr');
      else if (block.type === 'list') {
        node = element(block.kind === 'ordered' ? 'ol' : 'ul');
        if (block.kind === 'ordered') node.start = block.start;
        block.items.forEach(function (text) {
          var item = element('li');
          inline(item, text);
          node.appendChild(item);
        });
      } else if (block.type === 'code') {
        node = element('pre');
        node.appendChild(element('code', '', block.text));
      } else {
        node = element(
          block.type === 'heading' ? 'h' + block.level : block.type === 'quote' ? 'blockquote' : 'p'
        );
        inline(node, block.text);
      }
      paper.appendChild(node);
    });
    if (!blocks.length && !options.title)
      paper.appendChild(element('p', 'sj-article-preview__empty', '还没有可预览的文章正文。'));
    root.appendChild(paper);
    container.replaceChildren(root);
    var destroyed = false;
    return {
      element: root,
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        if (root.parentNode === container) container.removeChild(root);
      }
    };
  }
  return { render: render, parseBlocks: parseBlocks, parseInline: parseInline, safeLink: safeLink };
});
