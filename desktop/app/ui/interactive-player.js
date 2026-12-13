(function (global) {
  'use strict';
  function mount(container, options) {
    const { story, tracks = {}, assets = [], title = '', onExit } = options,
      scenes = new Map(story.nodes.map((s) => [s.id, s])),
      media = new Map(assets.map((a) => [a.id, a]));
    let path = [],
      sceneId = story.startId,
      release = () => {},
      clipToken = 0;
    const el = (tag, text, cls) => {
      const n = document.createElement(tag);
      if (text !== undefined) n.textContent = text;
      if (cls) n.className = cls;
      return n;
    };
    function button(label, fn) {
      const b = el('button', label);
      b.type = 'button';
      b.addEventListener('click', fn);
      return b;
    }
    function clearClip() {
      clipToken++;
      release();
      release = () => {};
    }
    function render() {
      clearClip();
      container.replaceChildren();
      const scene = scenes.get(sceneId);
      if (!scene) {
        container.append(el('p', '当前场景不存在，请返回故事页核对连线。'));
        if (onExit) container.append(button('返回工作台', onExit));
        return;
      }
      container.classList.add('id-player');
      container.append(el('p', title, 'id-meta'), el('h3', scene.title));
      const stage = el('div', undefined, 'id-stage'),
        caption = el('p', '', 'id-caption'),
        body = el('p', scene.body, 'id-prose'),
        actions = el('div', undefined, 'id-actions'),
        nav = el('div', undefined, 'id-actions');
      const breadcrumb = el(
        'p',
        '我的路线　' + [...path, sceneId].map((id) => scenes.get(id)?.title).join(' → '),
        'id-meta'
      );
      container.append(stage, caption, body, actions, breadcrumb, nav);
      if (path.length)
        nav.append(
          button('返回上一幕', () => {
            sceneId = path.pop();
            render();
          })
        );
      if (path.length)
        nav.append(
          button('从头再看', () => {
            path = [];
            sceneId = story.startId;
            render();
          })
        );
      if (onExit) nav.append(button(options.exitLabel || '返回工作台', onExit));
      function choose() {
        clearClip();
        stage.replaceChildren();
        caption.textContent = '';
        actions.replaceChildren();
        if (!scene.choices.length) {
          actions.append(el('strong', '本路线已结束'));
          return;
        }
        scene.choices.forEach((c) =>
          actions.append(
            button(c.label, () => {
              path.push(sceneId);
              sceneId = c.to;
              render();
            })
          )
        );
      }
      function play(i) {
        clearClip();
        const token = clipToken,
          clip = tracks[sceneId]?.[i];
        if (!clip) {
          choose();
          return;
        }
        const source = media.get(clip.assetId);
        stage.replaceChildren();
        caption.textContent = clip.caption;
        actions.replaceChildren();
        actions.append(button(scene.choices.length ? '跳到本幕选择' : '跳到本幕结尾', choose));
        if (!source?.url) {
          stage.append(el('p', '这段素材暂时无法读取。'));
          actions.prepend(button('下一段', () => play(i + 1)));
          return;
        }
        const next = () => {
          if (token === clipToken) play(i + 1);
        };
        const failed = () => {
          if (token === clipToken) {
            stage.append(el('p', '素材无法播放。可检查格式，或跳至下一段。'));
            actions.prepend(button('下一段', next));
          }
        };
        if (source.type === 'image') {
          const img = el('img');
          img.alt = clip.caption || scene.title;
          let timer;
          img.onload = () => {
            if (token === clipToken) timer = setTimeout(next, 1000 * (clip.outPoint ?? 3));
          };
          img.onerror = failed;
          release = () => {
            clearTimeout(timer);
            img.onload = null;
            img.onerror = null;
          };
          stage.append(img);
          img.src = source.url;
          return;
        }
        const video = el('video');
        video.controls = true;
        video.playsInline = true;
        video.muted = Boolean(clip.muted);
        video.preload = 'auto';
        video.onloadedmetadata = () => {
          if (token !== clipToken) return;
          if (Number.isFinite(video.duration) && clip.inPoint >= video.duration) {
            failed();
            return;
          }
          video.currentTime = clip.inPoint;
          video.play().catch(() => {});
        };
        video.ontimeupdate = () => {
          if (clip.outPoint !== null && video.currentTime >= clip.outPoint) next();
        };
        video.onseeking = () => {
          if (token === clipToken && video.currentTime + 0.04 < clip.inPoint)
            video.currentTime = clip.inPoint;
        };
        video.onended = next;
        video.onerror = failed;
        stage.append(video);
        video.src = source.url;
        release = () => {
          video.onloadedmetadata = null;
          video.onseeking = null;
          video.ontimeupdate = null;
          video.onended = null;
          video.onerror = null;
          video.pause();
          video.removeAttribute('src');
          video.load();
        };
      }
      if (options.textOnly) choose();
      else play(0);
    }
    render();
    return {
      destroy() {
        clearClip();
        container.replaceChildren();
        container.classList.remove('id-player');
      }
    };
  }
  global.SJInteractivePlayer = { mount };
})(window);
