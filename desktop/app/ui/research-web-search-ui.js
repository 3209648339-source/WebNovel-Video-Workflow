(function (global) {
  'use strict';

  function create(ctx, kind, platformSearchPlatforms = []) {
    const isMedia = kind === 'media';
    const dialog = document.createElement('dialog');
    dialog.className = 'rank-dialog rank-search-dialog';
    dialog.setAttribute('aria-label', isMedia ? '平台搜索' : '联网搜索');
    dialog.innerHTML = `
      <header class="rank-search-heading"><h3>联网搜索</h3><button type="button" data-close data-access-view>关闭</button></header>
      <p class="muted" data-description>${isMedia ? '' : '平台搜索查询指定平台的公开结果，需要 REIGNIX 使用权限。'}</p>
      <form class="rank-toolbar">
        <label class="rank-field"><span>关键词</span><input type="search" maxlength="${isMedia ? 100 : 160}" required data-access-view></label>
        ${
          isMedia
            ? ''
            : `<label class="rank-field"><span>范围</span><select data-access-view></select></label>
        <label class="rank-field"><span>渠道</span><select data-channel data-access-view>
          <option value="web">公开索引 · 360 / 必应</option>
          <option value="platform">平台公开结果</option>
        </select></label>`
        }
        <button type="submit" class="primary" data-access-view>搜索</button>
        ${isMedia ? '' : '<button type="button" data-browser data-access-view>在系统浏览器搜索 ↗</button>'}
      </form>
      <p class="rank-dialog-status" role="status"></p>
      <button type="button" data-open-external data-access-view hidden>在系统浏览器打开这条结果 ↗</button>
      <ul class="rank-web-results"></ul>
      ${
        isMedia
          ? `<section class="rank-result-preview" aria-label="公开内容预览" data-preview hidden>
        <div class="rank-dialog-actions">
          <button type="button" data-preview-back data-access-view>返回搜索结果</button>
          <button type="button" data-preview-search data-access-view hidden>搜索视频</button>
          <button type="button" data-preview-original data-access-view hidden>在系统浏览器打开原站 ↗</button>
        </div>
        <p class="rank-dialog-status" role="status" data-preview-status></p>
        <div class="rank-result-preview-content" data-preview-content></div>
      </section>`
          : ''
      }`;
    const form = dialog.querySelector('form');
    const query = form.querySelector('input');
    const heading = dialog.querySelector('h3');
    const description = dialog.querySelector('[data-description]');
    const scope = form.querySelector('select');
    const channel = form.querySelector('[data-channel]');
    const submit = form.querySelector('[type=submit]');
    const status = dialog.querySelector('[role=status]');
    const results = dialog.querySelector('ul');
    const browser = dialog.querySelector('[data-browser]');
    const openExternal = dialog.querySelector('[data-open-external]');
    const preview = dialog.querySelector('[data-preview]');
    const previewBack = dialog.querySelector('[data-preview-back]');
    const previewOriginal = dialog.querySelector('[data-preview-original]');
    const previewSearch = dialog.querySelector('[data-preview-search]');
    const previewStatus = dialog.querySelector('[data-preview-status]');
    const previewContent = dialog.querySelector('[data-preview-content]');
    let previewSelection = null;
    let generation = 0;
    let openRequest = 0,
      externalArgs = null;
    let selectedPlatform;
    let returnToBoard = false;
    let translationTimer, translationSnapshot;
    let translationRound = 0;
    function stopTranslation() {
      translationRound++;
      clearTimeout(translationTimer);
      if (translationSnapshot)
        void ctx
          .command('research.public.translate', { snapshotId: translationSnapshot, itemIds: [] })
          .catch(() => {});
      translationSnapshot = null;
    }
    const platformSupported = new Set(platformSearchPlatforms);

    const current = (id) => dialog.open && id === generation;
    function resetResults() {
      stopTranslation();
      generation++;
      closePreview();
      externalArgs = null;
      openExternal.hidden = true;
      submit.disabled = false;
      status.textContent = '';
      results.replaceChildren();
    }
    function syncChannels() {
      const available = kind === 'media' && platformSupported.has(scope.value);
      const platform = channel.options[1];
      platform.disabled = !available;
      if (!available) channel.value = 'web';
      const site = { x: 'X', youtube: 'YouTube' }[scope.value];
      browser.textContent = site ? `在系统浏览器搜索 ${site} ↗` : '在系统浏览器用必应搜索 ↗';
    }
    scope?.addEventListener('change', () => {
      syncChannels();
      resetResults();
    });
    channel?.addEventListener('change', resetResults);
    query.addEventListener('input', resetResults);
    const close = () => {
      stopTranslation();
      generation++;
      closePreview();
      if (dialog.open) dialog.close();
    };
    dialog.querySelector('[data-close]').addEventListener('click', close);
    dialog.addEventListener('cancel', close);

    async function openLink(args, id, feedback = status, stillVisible = () => current(id)) {
      const request = ++openRequest;
      externalArgs = null;
      openExternal.hidden = true;
      try {
        await ctx.command('research.public.open', args);
      } catch (error) {
        if (
          !stillVisible() ||
          request !== openRequest ||
          error.code === 'RESEARCH_BROWSER_REPLACED'
        )
          return;
        feedback.textContent = error.message || '网页未能打开。';
        if (args.inApp === true) {
          externalArgs = { ...args, inApp: false };
          openExternal.hidden = false;
        }
      }
    }

    function closePreview(restoreFocus = false) {
      if (!previewSelection) return;
      const { trigger } = previewSelection;
      previewSelection = null;
      preview.hidden = true;
      previewStatus.textContent = '';
      previewContent.replaceChildren();
      form.hidden = false;
      status.hidden = false;
      results.hidden = false;
      if (restoreFocus && trigger.isConnected) trigger.focus();
    }

    function titleTranslation(title, translation) {
      const translated = typeof translation === 'string' ? translation.trim() : '';
      return translated && translated !== String(title ?? '').trim() ? translated : '';
    }

    function originalTitleNode(title) {
      const original = document.createElement('small');
      original.className = 'rank-original-title';
      const text = document.createElement('bdi');
      text.textContent = title;
      original.append('机译参考 · 原文：', text);
      return original;
    }

    function renderResultTitle({ item, row, title, detail, canPreview }) {
      const translated = isMedia ? titleTranslation(item.title, item.translatedTitle) : '';
      title.textContent = translated || item.title;
      if (canPreview) title.setAttribute('aria-label', `预览：${title.textContent}`);
      const original = row.querySelector('.rank-original-title');
      if (translated && !original) row.insertBefore(originalTitleNode(item.title), detail);
      else if (!translated) original?.remove();
    }

    function renderPreview(result, fallbackTranslation) {
      const originalTitle = result.title;
      const translatedTitle =
        titleTranslation(originalTitle, result.translatedTitle) ||
        titleTranslation(originalTitle, fallbackTranslation);
      const title = document.createElement('h4');
      title.dir = 'auto';
      title.textContent = translatedTitle || originalTitle;
      previewContent.replaceChildren(title);
      if (translatedTitle) previewContent.append(originalTitleNode(originalTitle));
      const facts = document.createElement('p');
      facts.className = 'muted';
      const date = new Date(result.publishedAt);
      facts.textContent = [
        result.sourceLabel || '公开来源',
        result.author,
        result.publishedAt && Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN') : ''
      ]
        .filter(Boolean)
        .join(' · ');
      previewContent.append(facts);
      const metrics = Object.entries(result.metrics || {}).filter(([key]) =>
        [
          'view_count',
          'like_count',
          'comment_count',
          'collect_count',
          'view',
          'hotScore',
          'hot_value',
          'hot',
          'postCount'
        ].includes(key)
      );
      if (metrics.length) {
        const labels = {
          view_count: '播放',
          view: '播放',
          like_count: '赞',
          comment_count: '评论',
          collect_count: '收藏',
          hotScore: '热度',
          hot_value: '热度',
          hot: '热度',
          postCount: '帖子'
        };
        const data = document.createElement('p');
        data.textContent = metrics.map(([key, value]) => `${labels[key]} ${value}`).join(' · ');
        previewContent.append(data);
      }
      if (
        typeof result.excerpt === 'string' &&
        result.excerpt.trim() &&
        result.excerpt.trim() !== originalTitle.trim()
      ) {
        const excerpt = document.createElement('p');
        excerpt.className = 'rank-preview-excerpt';
        excerpt.dir = 'auto';
        excerpt.textContent = result.excerpt;
        previewContent.append(excerpt);
      }
    }

    async function showPreview(args, id, entry) {
      if (!current(id)) return;
      const { title, excerpt, author, publishedAt, url } = entry.item;
      const summary = {
        title,
        excerpt,
        author,
        publishedAt,
        metrics: entry.item.metrics,
        sourceLabel: '已读取的公开内容'
      };
      const selection = { args, id, trigger: entry.title, entry, detail: summary };
      const stillVisible = () => current(id) && previewSelection === selection;
      previewSelection = selection;
      openRequest++;
      openExternal.hidden = true;
      form.hidden = true;
      status.hidden = true;
      results.hidden = true;
      renderPreview(summary, entry.item.translatedTitle);
      previewStatus.textContent = '正在读取详情…';
      previewOriginal.hidden = !url;
      previewSearch.hidden = !(returnToBoard && ['douyin', 'youtube'].includes(selectedPlatform) && platformSupported.has(selectedPlatform));
      preview.hidden = false;
      previewBack.focus();
      try {
        const detail = await ctx.command('research.public.preview', args);
        if (!stillVisible()) return;
        if (detail?.platform !== selectedPlatform || typeof detail.title !== 'string')
          throw Error('这条公开结果暂时无法预览。');
        selection.detail = detail;
        renderPreview(detail, entry.item.translatedTitle);
        previewStatus.textContent = '';
        previewOriginal.hidden = !detail.originalUrl;
      } catch (error) {
        if (stillVisible())
          previewStatus.textContent = error.message || '这条公开结果暂时无法预览。';
      }
    }

    async function translateResults(snapshotId, entries, id, round = translationRound) {
      try {
        translationSnapshot = snapshotId;
        const response = await ctx.command('research.public.translate', {
          snapshotId,
          itemIds: [...entries.keys()].slice(0, 12)
        });
        if (
          !current(id) ||
          round !== translationRound ||
          response?.status !== 'ready' ||
          !Array.isArray(response.items)
        )
          return;
        for (const item of response.items) {
          const entry = entries.get(item?.id);
          const translated = entry && titleTranslation(entry.item.title, item.translatedTitle);
          if (!translated) continue;
          entry.item = { ...entry.item, translatedTitle: translated };
          renderResultTitle(entry);
          if (previewSelection?.entry === entry && previewSelection.detail)
            renderPreview(previewSelection.detail, translated);
        }
        if (response.pending)
          translationTimer = setTimeout(
            () => void translateResults(snapshotId, entries, id, round),
            1200
          );
      } catch {
        // The original search results are already usable.
      }
    }

    previewBack?.addEventListener('click', () => (returnToBoard ? close() : closePreview(true)));
    previewSearch?.addEventListener('click', () => {
      if (!returnToBoard || !previewSelection) return;
      const platformName = selectedPlatform === 'douyin' ? '抖音' : 'YouTube';
      open(selectedPlatform, platformName, { keyword: previewSelection.entry.item.title.slice(0, query.maxLength) });
      query.select();
    });
    previewOriginal?.addEventListener('click', () => {
      const selection = previewSelection;
      if (!selection) return;
      void openLink(
        { ...selection.args, inApp: false },
        selection.id,
        previewStatus,
        () => current(selection.id) && previewSelection === selection
      );
    });

    openExternal.addEventListener('click', () => {
      if (externalArgs) void openLink(externalArgs, generation);
    });
    browser?.addEventListener('click', () => {
      if (!form.reportValidity() || !query.value.trim()) return;
      void openLink(
        { browserSearch: { kind, platform: scope.value, query: query.value.trim() } },
        generation
      );
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      stopTranslation();
      const keyword = query.value.trim();
      const platform = isMedia ? selectedPlatform : scope.value;
      const usePlatform = isMedia || channel.value === 'platform';
      if (!keyword) {
        status.textContent = '请输入关键词。';
        return;
      }
      if (usePlatform && keyword.length > 100) {
        status.textContent = '共享渠道支持最多 100 个字符的关键词。';
        return;
      }
      const id = ++generation;
      externalArgs = null;
      openExternal.hidden = true;
      submit.disabled = true;
      results.replaceChildren();
      status.textContent = isMedia ? '正在搜索…' : '正在搜索公开来源…';
      try {
        const snapshot = await ctx.command(
          usePlatform ? 'research.query' : 'research.public.query',
          {
            kind,
            mode: 'keyword',
            query: keyword,
            platform,
            ...(usePlatform ? { sourceId: 'shared-media-search' } : {}),
            limit: 24
          }
        );
        if (!current(id)) return;
        const canPreview = isMedia;
        const entries = new Map();
        for (const item of snapshot.items || []) {
          const row = document.createElement('li');
          const title = document.createElement('button');
          const detail = document.createElement('small');
          title.type = 'button';
          title.dataset.accessView = 'true';
          title.dir = 'auto';
          if (canPreview) title.title = '在软件内预览公开内容';
          const entry = { item, row, title, detail, canPreview };
          const args = { snapshotId: snapshot.id, itemId: item.id };
          title.addEventListener('click', () => {
            if (canPreview) void showPreview(args, id, entry);
            else void openLink({ ...args, inApp: true }, id);
          });
          let host = '';
          try {
            host = new URL(item.url).hostname;
          } catch {}
          const facts = [
            host,
            item.metrics?.搜索来源 || (selectedPlatform === 'douyin' ? snapshot.sourceName : '') || (usePlatform ? '平台公开来源' : '')
          ].filter(Boolean);
          detail.textContent = facts.join(' · ');
          if (item.excerpt) {
            const excerpt = document.createElement('bdi');
            excerpt.textContent = item.excerpt;
            detail.append(facts.length ? ' · ' : '', excerpt);
          }
          row.append(title, detail);
          renderResultTitle(entry);
          results.append(row);
          entries.set(item.id, entry);
        }
        const warning = snapshot.warnings?.find((entry) => /暂不可用|没有匹配所选平台/.test(entry));
        status.textContent = [
          snapshot.error?.message ||
            (results.childElementCount
              ? `找到 ${results.childElementCount} 条公开结果。`
              : usePlatform
                ? '平台没有返回匹配结果，可以换个关键词再试。'
                : '公开索引没有匹配结果，可换关键词或在系统浏览器搜索。'),
          warning
        ]
          .filter(Boolean)
          .join(' ');
        if (isMedia && snapshot.id && entries.size) {
          let page = 0;
          const all = [...entries.entries()];
          const pager = document.createElement('li');
          pager.className = 'rank-search-pages';
          const previous = document.createElement('button'),
            next = document.createElement('button'),
            count = document.createElement('span');
          previous.type = next.type = 'button';
          previous.textContent = '上一页';
          next.textContent = '下一页';
          function showPage() {
            stopTranslation();
            const start = page * 12;
            all.forEach(([, entry], index) => {
              entry.row.hidden = index < start || index >= start + 12;
            });
            previous.disabled = page === 0;
            next.disabled = start + 12 >= all.length;
            count.textContent = `第 ${start + 1}–${Math.min(start + 12, all.length)} 条，共 ${all.length} 条`;
            void translateResults(snapshot.id, new Map(all.slice(start, start + 12)), id);
          }
          previous.addEventListener('click', () => {
            page--;
            showPage();
          });
          next.addEventListener('click', () => {
            page++;
            showPage();
          });
          if (all.length > 12) {
            pager.append(count, previous, next);
            results.prepend(pager);
          }
          showPage();
        }
      } catch (error) {
        if (current(id))
          status.textContent =
            error.message || (isMedia ? '平台搜索暂时失败，请稍后重试。' : '公开搜索暂不可用。');
      } finally {
        if (current(id)) submit.disabled = false;
      }
    });

    function open(
      platform,
      platformName,
      { keyword = '', preferPlatform = false, autoSearch = false } = {}
    ) {
      if ((dialog.open && !returnToBoard) || (isMedia && !platformSupported.has(platform))) return;
      query.value = keyword;
      resetResults();
      returnToBoard = false;
      if (previewBack) previewBack.textContent = '返回搜索结果';
      if (isMedia) {
        selectedPlatform = platform;
        const youtube = platform === 'youtube';
        heading.textContent = youtube ? '搜索 YouTube 视频' : `搜索 ${platformName}`;
        dialog.setAttribute('aria-label', heading.textContent);
        description.textContent = youtube
          ? '搜索公开视频，点击结果可在软件内查看简介。'
          : platform === 'x'
            ? '搜索公开帖子，点击结果可在软件内预览。'
            : '搜索当前平台的公开内容，需要 REIGNIX 使用权限。';
      } else {
        scope.replaceChildren(new Option('公开小说网页', 'web'));
        if (platform && platform !== 'web') {
          scope.add(new Option(platformName, platform));
          scope.value = platform;
        }
        channel.value = preferPlatform && platformSupported.has(scope.value) ? 'platform' : 'web';
        syncChannels();
      }
      if (!dialog.open) dialog.showModal();
      query.focus();
      if (autoSearch && keyword.trim()) form.requestSubmit();
    }
    function previewItem(snapshot, item, platform, platformName) {
      if (dialog.open) return;
      const trigger = document.activeElement;
      resetResults();
      returnToBoard = true;
      previewBack.textContent = '返回榜单';
      selectedPlatform = platform;
      heading.textContent = `${platformName} · 内容预览`;
      description.textContent = '显示来源已提供的内容和数据。原站网页可从下方打开。';
      dialog.setAttribute('aria-label', heading.textContent);
      dialog.showModal();
      void showPreview({ snapshotId: snapshot.id, itemId: item.id }, generation, {
        item,
        title: trigger
      });
    }
    return { dialog, open, close, previewItem };
  }

  global.SJResearchWebSearch = { create };
})(window);
