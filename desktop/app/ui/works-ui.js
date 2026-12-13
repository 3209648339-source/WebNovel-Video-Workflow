const worksView = {
  query: '',
  type: 'all',
  sort: 'recent',
  selectedId: '',
  trashOpen: false
};

const worksTypes = {
  short: '短篇',
  long: '长篇',
  script: '剧本',
  interactive: '互动剧',
  comic: '漫剧',
  video: '视频成品',
  other: '其他作品'
};

function refreshProjectReferencesForAccount(owner) {
  const section = $('#main .project-rank-references');
  if (!section || section.dataset.referenceAccount === (owner || '')) return;
  section.remove();
  if (project) void mountProjectReferences(project.id);
}

async function mountProjectReferences(projectId) {
  if (!state.catalog.commands?.includes('research.reference.list')) return;
  if (!['short', 'long'].includes(project?.creation?.kind || project?.type)) return;
  const owner = window.SJAccess?.accountId?.() || null;
  const section = document.createElement('section');
  section.className = 'panel project-rank-references';
  section.dataset.referenceAccount = owner || '';
  section.hidden = true;
  section.setAttribute('aria-label', '榜单参考');
  $('#main').append(section);
  const current = () =>
    section.isConnected &&
    route === 'overview' &&
    project?.id === projectId &&
    owner === (window.SJAccess?.accountId?.() || null);
  try {
    const result = await api('research.reference.list', { projectId }, current);
    if (!current() || !result?.items?.length) return;
    const references = new Map(result.items.map((item) => [item.link, item]));
    section.innerHTML = `<h3>榜单参考</h3><ul>${result.items
      .map(
        (item) =>
          `<li><strong>${esc(item.title)}</strong><small>${esc(item.sourceName)}${item.target?.eventTitle ? ' · 事件：' + esc(item.target.eventTitle) : ''}</small><div class="actions"><button type="button" data-reference-copy="${esc(item.link)}" data-access-view>复制参考链接</button>${item.sourceUrl ? `<button type="button" data-reference-source="${esc(item.link)}" data-access-view>打开来源 ↗</button>` : ''}</div></li>`
      )
      .join(
        ''
      )}</ul>${result.hasMore ? '<p class="muted">这里显示最近选入的 100 条参考。</p>' : ''}`;
    section.hidden = false;
    section.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-reference-copy], [data-reference-source]');
      if (!button || !current()) return;
      const item = references.get(button.dataset.referenceCopy || button.dataset.referenceSource);
      if (!item) return;
      try {
        if (button.dataset.referenceSource)
          await api('research.public.open', { referenceLink: item.link }, current);
        else await copyStudioText(item.link);
      } catch (error) {
        if (current()) fail(error);
      }
    });
  } catch (error) {
    if (!current()) return;
    section.hidden = false;
    section.textContent = '榜单参考暂时无法读取：' + error.message;
  }
}

function worksType(item) {
  if (item.interactiveDrama) return 'interactive';
  if (item.creation?.videoFormat === 'comic') return 'comic';
  if (item.type === 'novel' && ['short', 'long'].includes(item.creation?.kind))
    return item.creation.kind;
  if (item.type === 'script') return item.shotCount > 0 ? 'video' : 'script';
  if (['video', 'bundle'].includes(item.type)) return 'video';
  return 'other';
}

function worksTypeLabel(item) {
  if (typeof isExternalVideoWork === 'function' && isExternalVideoWork(item)) return '视频剪辑';
  if (item.type === 'video') return '旧作镜头资料';
  const type = worksType(item);
  return type === 'other' ? typeNames[item.type] || '作品' : worksTypes[type];
}

function worksTimestamp(item) {
  return Date.parse(item.updatedAt || item.createdAt) || 0;
}

function worksDate(item) {
  const timestamp = worksTimestamp(item);
  if (!timestamp) return '<span>暂无保存时间</span>';
  const date = new Date(timestamp);
  return `<time datetime="${date.toISOString()}">${esc(date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }))}</time>`;
}

function worksOpenButton(item, label, target, primary = false) {
  return `<button type="button" class="works-button${primary ? ' works-primary' : ''}" data-project="${esc(item.id)}" data-project-route="${target}">${label}</button>`;
}

function worksProjectRoute(item) {
  if (item.interactiveDrama) return 'interactive-story';
  const externalRoute =
    typeof externalVideoWorkRoute === 'function' && externalVideoWorkRoute(item);
  if (externalRoute) return externalRoute;
  if (['script', 'video'].includes(item.type)) return 'script';
  if (item.type === 'bundle') return item.shotCount ? 'video-workspace' : 'video-canvas';
  if (item.type === 'novel' && item.creation?.kind === 'long') return 'long-workbench';
  return 'overview';
}

function worksVisibleItems() {
  const query = worksView.query.trim().toLocaleLowerCase();
  return state.projects
    .filter(
      (item) =>
        (worksView.type === 'all' || worksType(item) === worksView.type) &&
        (!query || (item.name || '').toLocaleLowerCase().includes(query))
    )
    .sort((a, b) =>
      worksView.sort === 'name'
        ? (a.name || '').localeCompare(b.name || '', 'zh-CN')
        : worksTimestamp(b) - worksTimestamp(a)
    );
}

function worksSelectedItem(items) {
  const item = items.find((candidate) => candidate.id === worksView.selectedId) || items[0];
  worksView.selectedId = item?.id || '';
  return item;
}

function worksSavedContent(item) {
  if (item.interactiveDrama) {
    const progress = item.interactiveProgress;
    return Number.isSafeInteger(progress?.scenes) && Number.isSafeInteger(progress?.versions)
      ? `${progress.scenes} 幕草稿 · 已采用 ${progress.versions} 版`
      : '打开互动剧故事查看进度';
  }
  return `${Number(item.savedDocumentCount || 0)} 份已存文稿 · ${Number(item.documentCharacters || 0).toLocaleString()} 字符${item.shotCount ? ' · ' + item.shotCount + ' 镜' : ''}`;
}

function worksRows(items, selectedId) {
  if (!items.length) {
    const [title, note] = state.projects.length
      ? ['没有匹配的作品', '可以换一个作品名，或切回「全部」。']
      : ['还没有作品', '新建一部作品后，可以在这里接着创作。'];
    return `<div class="works-empty"><strong>${title}</strong><p>${note}</p>${state.projects.length ? '' : '<button type="button" class="primary" data-action="new-project">创建第一部作品</button>'}</div>`;
  }
  return items
    .map((item) => {
      const length = shortProjectLengthSummary(item);
      return `<button type="button" class="works-row" data-works-select="${esc(item.id)}" aria-pressed="${item.id === selectedId}">
        <span class="works-type" aria-hidden="true">${esc(worksTypeLabel(item))}</span>
        <span class="works-row-title"><strong>${esc(item.name)}</strong><small>${esc(worksSavedContent(item))}</small>${length ? `<small class="wr-project-length">${esc(length)}</small>` : ''}</span>
        <span class="works-row-date">${worksDate(item)}</span>
      </button>`;
    })
    .join('');
}

function worksPreview(item) {
  if (!item)
    return `<p class="works-empty">${state.projects.length ? '选择一部作品查看详情。' : '这里会显示作品进度与下一步操作。'}</p>`;
  const details = [worksTypeLabel(item), item.market, item.revision ? `版本 ${item.revision}` : '']
    .filter(Boolean)
    .map(esc)
    .join(' · ');
  const video = !item.interactiveDrama && ['script', 'bundle'].includes(item.type);
  const external = typeof isExternalVideoWork === 'function' && isExternalVideoWork(item);
  const continueVideo =
    item.shotCount > 0
      ? `<button type="button" class="works-button" data-storyboard-project="${esc(item.id)}">继续视频创作</button>`
      : worksOpenButton(item, '继续视频创作', 'video-canvas');
  return `<p class="works-eyebrow">作品预览</p><h3>${esc(item.name)}</h3><p class="works-meta">${details}</p>
    <div class="works-saved"><span>最近保存</span><strong>${worksDate(item)}</strong><p>下一步：${item.interactiveDrama ? '继续写分支和结局，检查当前采用版本' : external ? '继续剪辑并检查成片' : item.creation?.kind === 'long' ? '查看长篇阶段进度与待确认内容' : item.type === 'script' ? '编辑分集并检查分镜' : '打开创作进度，查看已保存正文与待处理任务'}</p><small>${item.interactiveDrama ? esc(worksSavedContent(item)) : '已存文稿字符统计不代表已完成或已通过审阅。'}</small>${item.brief ? `<p class="works-brief">${esc(item.brief)}</p>` : ''}</div>
    ${
      external
        ? `<section class="works-video"><h4>视频剪辑</h4>
      <div class="works-video-step"><div><strong>已导入素材</strong><small data-works-video-progress>正在读取素材…</small></div></div>
      <div class="works-video-step"><div><strong>剪辑进度</strong><small data-works-edit-progress>正在读取进度…</small></div><div class="actions">${worksOpenButton(item, '继续剪辑', worksProjectRoute(item), true)}${worksOpenButton(item, '换一种剪辑', 'video-edit')}</div></div>
    </section>`
        : video
          ? `<section class="works-video"><h4>视频成品</h4>
      <div class="works-video-step"><div><strong>视频创作</strong><small data-works-video-progress>${item.shotCount || 0} 个已保存分镜</small></div><div class="actions">${continueVideo}${worksOpenButton(item, '查看分镜视频', 'video-workspace')}</div></div>
      <div class="works-video-step"><div><strong>视频剪辑</strong><small data-works-edit-progress>读取剪辑进度…</small></div>${worksOpenButton(item, '打开视频剪辑', 'video-edit')}</div>
    </section>`
          : ''
    }
    <div class="works-actions">${item.interactiveDrama ? worksOpenButton(item, '打开互动剧故事 →', 'interactive-story', true) + worksOpenButton(item, '互动剧剧本', 'interactive-script') + worksOpenButton(item, '互动剧创作', 'interactive-production') + worksOpenButton(item, '互动剧剪辑', 'interactive-edit') : item.type === 'bundle' ? '' : worksOpenButton(item, item.type === 'script' ? '打开剧本创作 →' : item.type === 'video' ? '打开镜头资料 →' : '打开进度 →', worksProjectRoute(item), true)}
      ${worksOpenButton(item, '外接 Agent 协作', 'agent')}
      ${worksOpenButton(item, '文稿与任务导出', 'exports')}
      <button type="button" class="works-button" data-project-rename="${esc(item.id)}">重命名</button>
      <button type="button" class="works-button" data-project-delete="${esc(item.id)}">删除作品</button>
    </div>`;
}

async function worksLoadVideoProgress(preview, item) {
  if (!preview.isConnected || !item || item.interactiveDrama || !['script', 'bundle'].includes(item.type)) return;
  const videoProgress = preview.querySelector('[data-works-video-progress]');
  const editProgress = preview.querySelector('[data-works-edit-progress]');
  if (!videoProgress || !editProgress) return;
  try {
    const current = await api('project.get', { id: item.id });
    if (!editProgress.isConnected || current.id !== item.id) return;
    const assetIds = new Set(
      (current.assets || []).filter((asset) => asset.type === 'video').map((asset) => asset.id)
    );
    if (
      typeof isExternalVideoWork === 'function' &&
      (isExternalVideoWork(current) || isExternalVideoWork(item))
    ) {
      const media = (current.assets || []).filter((asset) =>
        ['video', 'image', 'audio'].includes(asset.type)
      );
      const counts = ['video', 'image', 'audio'].map(
        (type) => media.filter((asset) => asset.type === type).length
      );
      videoProgress.textContent = media.length
        ? `${counts[0]} 个视频 · ${counts[1]} 张图片 · ${counts[2]} 段音频`
        : '还没有素材，进入剪辑后可导入';
      const clips = current.timeline?.clips?.length || 0;
      const audio = current.timeline?.audio?.length || 0;
      editProgress.textContent =
        clips || audio
          ? `已保存 ${clips} 段画面 · ${audio} 段音轨，可继续剪辑`
          : media.length
            ? '素材已保存，进入剪辑后即可开始'
            : '导入素材后开始剪辑';
      return;
    }
    const shots = current.shots || [];
    const ready = shots.filter((shot) =>
      assetIds.has(current.screenplay?.shotMeta?.[shot.id]?.videoAssetId || shot.videoAssetId)
    ).length;
    videoProgress.textContent = `${shots.length} 个分镜 · ${ready} 个已选用视频`;
    editProgress.textContent =
      shots.length > 0 ? `${ready} / ${shots.length} 个分镜已选用视频` : '尚无可剪辑分镜';
  } catch {
    if (editProgress.isConnected) editProgress.textContent = '暂时无法读取剪辑进度';
  }
}

function worksTrashDeadline(item) {
  const end = Date.parse(item.deletedAt) + 3 * 24 * 60 * 60 * 1000;
  if (!Number.isFinite(end)) return '删除时间待核对';
  if (end <= Date.now()) return '待清理';
  const date = new Date(end);
  return `<time datetime="${date.toISOString()}">${esc(date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }))}</time> 到期`;
}

function worksTrash(trash) {
  const cleanup = state.trashCleanup?.errors || [];
  const open = worksView.trashOpen;
  return `<section class="works-trash" aria-label="回收站">
    <div class="works-trash-header">
      <div class="works-trash-heading">
        <button type="button" class="works-trash-toggle" data-works-trash-toggle data-access-view aria-expanded="${open}" aria-controls="works-trash-content">
          <span class="works-trash-arrow" aria-hidden="true">▸</span>回收站 <span class="works-trash-count">${trash.length}</span>
        </button>
        ${trash.length ? '<small>3 天后自动删除</small>' : ''}
      </div>
      ${trash.length ? '<button type="button" class="works-button works-error" data-project-purge-all>全部删除</button>' : ''}
    </div>
    <div id="works-trash-content"${open ? '' : ' hidden'}>
      ${cleanup.length ? `<p role="status" class="works-error">部分文件清理尚未完成。${esc(cleanup.map((error) => error.message).join('。'))} 软件将继续重试。</p>` : ''}
      ${trash.map((item) => `<div class="works-trash-item"><div><strong>${esc(item.name)}</strong><small>${worksTrashDeadline(item)}</small></div><button type="button" class="works-button" data-project-recover="${esc(item.id)}">恢复作品</button><button type="button" class="works-button works-error" data-project-purge="${esc(item.id)}">永久删除</button></div>`).join('') || '<p>回收站为空。</p>'}
    </div>
  </section>`;
}

function renderWorksWorkspace() {
  const main = $('#main');
  const recent = state.projects.reduce(
    (latest, item) => (!latest || worksTimestamp(item) > worksTimestamp(latest) ? item : latest),
    null
  );
  const trash = state.trashedProjects || [];
  const items = worksVisibleItems();
  const selected = worksSelectedItem(items);
  main.innerHTML = `<section class="works-page" aria-label="我的作品">
    <header class="works-heading"><div><p class="works-eyebrow">创作工作区</p><h2>我的作品</h2><p>找到一部作品，接着上次编辑的地方做。</p></div>
      ${button('＋ 新建作品', 'new-project', 'works-button works-primary')}
    </header>
    ${recent ? `<section class="works-recent"><div><p>最近更新 · ${esc(worksTypeLabel(recent))}</p><h3>${esc(recent.name)}</h3><small>${worksDate(recent)}</small></div>${worksOpenButton(recent, '继续创作 →', worksProjectRoute(recent), true)}</section>` : ''}
    <div class="works-board">
      <div class="works-toolbar"><div class="works-filters" role="group" aria-label="作品类型">${Object.entries(
        { all: '全部', ...worksTypes }
      )
        .map(
          ([type, label]) =>
            `<button type="button" class="works-button" data-works-type="${type}" aria-pressed="${worksView.type === type}">${label}</button>`
        )
        .join('')}</div>
        <div class="works-search"><input type="search" class="works-query" aria-label="搜索作品名" placeholder="搜索作品名" value="${esc(worksView.query)}"><select class="works-sort" aria-label="排序"><option value="recent"${worksView.sort === 'recent' ? ' selected' : ''}>最近更新</option><option value="name"${worksView.sort === 'name' ? ' selected' : ''}>按作品名</option></select></div>
      </div>
      <div class="works-split"><section aria-label="作品列表"><p class="works-count" aria-live="polite">${items.length} 部作品</p><div class="works-rows">${worksRows(items, selected?.id)}</div></section>
        <aside class="works-preview" aria-label="作品详情">${worksPreview(selected)}</aside></div>
    </div>
    ${worksTrash(trash)}
  </section>`;

  const page = main.querySelector('.works-page');
  const preview = page.querySelector('.works-preview');
  const rows = page.querySelector('.works-rows');
  const filters = page.querySelector('.works-filters');
  function updateResults() {
    const visible = worksVisibleItems();
    const previousId = worksView.selectedId;
    const item = worksSelectedItem(visible);
    page.querySelector('.works-count').textContent = `${visible.length} 部作品`;
    rows.innerHTML = worksRows(visible, item?.id);
    if (worksView.selectedId === previousId) return;
    preview.innerHTML = worksPreview(item);
    void worksLoadVideoProgress(preview, item);
  }

  page.querySelector('.works-query').addEventListener('input', (event) => {
    worksView.query = event.target.value;
    updateResults();
  });
  page.querySelector('.works-sort').addEventListener('change', (event) => {
    worksView.sort = event.target.value;
    updateResults();
  });
  filters.addEventListener('click', (event) => {
    const filter = event.target.closest('[data-works-type]');
    if (!filter) return;
    worksView.type = filter.dataset.worksType;
    for (const option of filters.querySelectorAll('[data-works-type]'))
      option.setAttribute('aria-pressed', String(option === filter));
    updateResults();
  });
  rows.addEventListener('click', (event) => {
    const row = event.target.closest('[data-works-select]');
    const item = state.projects.find((candidate) => candidate.id === row?.dataset.worksSelect);
    if (!item || item.id === worksView.selectedId) return;
    worksView.selectedId = item.id;
    for (const option of rows.querySelectorAll('[data-works-select]'))
      option.setAttribute('aria-pressed', String(option === row));
    preview.innerHTML = worksPreview(item);
    void worksLoadVideoProgress(preview, item);
  });
  const trashToggle = page.querySelector('[data-works-trash-toggle]');
  const trashContent = page.querySelector('#works-trash-content');
  trashToggle.addEventListener('click', () => {
    worksView.trashOpen = !worksView.trashOpen;
    trashToggle.setAttribute('aria-expanded', String(worksView.trashOpen));
    trashContent.hidden = !worksView.trashOpen;
  });
  void worksLoadVideoProgress(preview, selected);
}
