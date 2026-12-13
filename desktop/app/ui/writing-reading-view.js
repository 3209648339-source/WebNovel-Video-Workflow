(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SJWritingReadingView = { render: api.render };
})(typeof window === 'object' ? window : null, function (global) {
  'use strict';
  // A view of the saved manuscript. No punctuation-based reflow and no writeback.
  function parseFiction(content) {
    if (typeof content !== 'string') throw new TypeError('阅读正文必须是纯文本。');
    var blocks = [],
      first = true;
    content
      .replace(/^\ufeff/, '')
      .replace(/\r\n?/g, '\n')
      .split(/\n[\t ]*\n+/)
      .forEach(function (raw) {
        if (!raw.trim()) return;
        var lines = raw.split('\n'),
          paragraph = [];
        function flush() {
          if (paragraph.length) {
            blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
            paragraph = [];
            first = false;
          }
        }
        lines.forEach(function (line) {
          var text = line.trim();
          if (!text) return;
          var markdown = text.match(/^(#{1,3})\s+(.+)$/),
            chapter =
              /^第[一二三四五六七八九十百零〇两\d]+[章回节卷](?:[\s｜|·:：].*|[^\s]{0,30})$/.test(
                text
              ) || /^Bab\s+\d+(?:[\s—:.-].*)?$/i.test(text);
          if (markdown || chapter || /^\.{5,}$/.test(text) || text === '全文完') {
            flush();
            blocks.push({
              type: /^\.{5,}$/.test(text) ? 'divider' : text === '全文完' ? 'ending' : 'heading',
              level: markdown ? markdown[1].length : chapter ? 2 : 1,
              text: markdown ? markdown[2] : text
            });
            first = false;
          } else if (
            first &&
            lines.length === 1 &&
            text.length <= 100 &&
            !/[。！？!?“”「」『』]/.test(text)
          ) {
            blocks.push({ type: 'heading', level: 1, text: text });
            first = false;
          } else paragraph.push(line);
        });
        flush();
      });
    return blocks;
  }
  function render(container, options) {
    options = options || {};
    if (!container || !container.ownerDocument || typeof container.replaceChildren !== 'function')
      throw new TypeError('阅读版需要有效容器。');
    if (typeof options.content !== 'string') throw new TypeError('阅读正文必须是纯文本。');
    if (options.content.length > 2000000)
      throw new RangeError('文稿超过阅读上限，请分章查看；没有截断正文。');
    var doc = container.ownerDocument,
      root = doc.createElement('section'),
      mode = options.mode === 'phone' ? 'phone' : 'desktop',
      kind = options.kind === 'article' ? 'article' : 'fiction',
      articleView;
    root.className =
      'sj-writing-reading-view sj-writing-reading-view--' +
      mode +
      ' sj-writing-reading-view--' +
      kind;
    root.setAttribute('aria-label', mode === 'phone' ? '手机文稿阅读版' : '文稿阅读版');
    function node(tag, cls, text) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    }
    var caption = node('header', 'sj-reading-caption');
    caption.appendChild(node('strong', '', mode === 'phone' ? '手机阅读 · 390px' : '阅读版'));
    caption.appendChild(node('span', '', '按保存的自然段展示；显示设置不修改原稿。'));
    root.appendChild(caption);
    var content = node('div', 'sj-reading-content');
    root.appendChild(content);
    if (
      kind === 'article' &&
      global &&
      typeof global.SJWritingArticlePreview?.render === 'function'
    ) {
      articleView = global.SJWritingArticlePreview.render(content, { content: options.content });
    } else {
      var paper = node('article', 'sj-reading-paper');
      paper.setAttribute('aria-label', '小说正文');
      parseFiction(options.content).forEach(function (block) {
        paper.appendChild(
          block.type === 'divider'
            ? node('hr')
            : node(
                block.type === 'heading' ? 'h' + block.level : 'p',
                block.type === 'ending' ? 'sj-reading-ending' : '',
                block.text
              )
        );
      });
      if (!paper.childNodes.length) paper.appendChild(node('p', '', '还没有可阅读的正文。'));
      content.appendChild(paper);
    }
    container.replaceChildren(root);
    var destroyed = false;
    return {
      element: root,
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        articleView?.destroy?.();
        if (root.parentNode === container) container.removeChild(root);
      }
    };
  }
  return { parseFiction: parseFiction, render: render };
});
