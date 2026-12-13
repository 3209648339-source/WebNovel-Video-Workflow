/* Source selection and preview for a new screenplay. */
(function (global) {
  'use strict';
  const LIMIT = 2_000_000;
  const accountId = () => global.SJAccess?.accountId?.() || null;
  const escape = (text) =>
    String(text ?? '').replace(
      /[&<>"']/g,
      (c) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        })[c]
    );
  let importDraft = null;
  let lastChoice = null;

  function mountIntake({
    root,
    command,
    projects,
    onConvert,
    onConfigureModels,
    onBlank,
    onImport
  }) {
    const owner = accountId();
    const storage = global.SJLocalStorage;
    const draftKey = 'reignix.close-draft.screenplay-import.' + encodeURIComponent(owner || 'guest');
    let persisted = null;
    try {
      persisted = storage?.getItem(draftKey) ?? null;
    } catch {}
    let restored = null;
    try {
      const value = JSON.parse(persisted);
      if (typeof value?.title === 'string' && typeof value.content === 'string') restored = value;
    } catch {}
    if (!restored) persisted = null;
    const draft = importDraft?.owner === owner ? importDraft : restored;
    const novels = (projects || []).filter(
      ({ type, creation, deletedAt, interactiveDrama }) =>
        !deletedAt && !interactiveDrama &&
        (['novel', 'bundle'].includes(type) || ['short', 'long'].includes(creation?.kind))
    );
    const choice = lastChoice?.owner === owner ? lastChoice : null;
    let mode = choice?.mode || (draft?.content ? 'import' : 'project');
    let projectId = novels.some((novel) => novel.id === choice?.projectId) ? choice.projectId : '';
    let selected = null;
    let title = draft?.title || '';
    let content = draft?.content || '';
    let error = '';
    let loading = false;
    let submitting = false;
    let saved = false;
    let disposed = false;
    let epoch = 0;
    const current = (ticket) => !disposed && ticket === epoch && owner === accountId();
    const remember = () => {
      if (owner === accountId()) importDraft = content ? { owner, title, content } : null;
    };
    const rememberChoice = () => {
      lastChoice = { owner, mode, projectId };
    };
    const activeText = () => (mode === 'project' ? selected?.content || '' : content);
    const draftSnapshot = () => content ? JSON.stringify({ title, content }) : null;
    function persistImportDraft(snapshot = draftSnapshot()) {
      if (snapshot === persisted) return;
      if (!storage?.saveDraft) throw new Error('导入的小说草稿暂时无法写入资料目录。');
      storage.saveDraft(draftKey, snapshot);
      persisted = snapshot;
    }
    function checkpointImport() {
      if (!owner || owner !== accountId() || !storage?.saveDraft) return;
      const snapshot = draftSnapshot();
      try {
        if (snapshot && (snapshot.length > 512 * 1024 ||
            new TextEncoder().encode(snapshot).byteLength > 512 * 1024))
          throw new Error('正文超过 512 KB，请通过正常保存或关闭流程保留。');
        persistImportDraft(snapshot);
      } catch (cause) {
        error = cause.message;
      }
    }

    function render() {
      const existingSource = mode === 'project';
      const emptySourceHint = owner
        ? '当前账号还没有小说作品。'
        : '登录后，可以在这里选择账号内的小说。';
      const chooser = existingSource
        ? `<label>选择小说<select data-intake-project data-access-view><option value="">请选择</option>${novels.map((novel) => `<option value="${escape(novel.id)}" ${novel.id === projectId ? 'selected' : ''}>${escape(novel.name)}</option>`).join('')}</select></label><p>${novels.length ? '读取作品中已保存的小说正文。' : emptySourceHint}</p>`
        : `<label>选择小说文件<input data-intake-file type="file" accept=".txt,.md,.docx" /></label><p>支持 UTF-8 TXT、Markdown 和 DOCX，每个文件最多 8 MiB。也可以在右侧直接粘贴正文。</p>${title ? `<p>${escape(title)}</p>` : ''}<button type="button" data-intake-action="clear">清空导入正文</button>`;
      root.innerHTML = `<section class="screenplay-intake">
        <header><h2>小说剧本</h2><p>可以直接写剧本、导入已有剧本，或选择小说改编。</p><div class="actions">${onBlank ? '<button type="button" data-intake-action="blank">新建空白剧本</button>' : ''}${onImport ? '<button type="button" data-intake-action="existing-script">导入已有剧本</button>' : ''}</div></header>
        <div class="screenplay-intake-grid">
          <section class="panel screenplay-intake-sources" aria-label="小说来源">
            <h3>小说来源</h3>
            <div class="screenplay-intake-switch">
              <button type="button" data-intake-action="project" data-access-view aria-pressed="${existingSource}">软件已有小说</button>
              <button type="button" data-intake-action="import" aria-pressed="${!existingSource}">导入自己的小说</button>
            </div>
            ${chooser}
          </section>
          <section class="panel screenplay-intake-preview">
            <h3>${existingSource ? '小说正文预览' : '导入小说正文'}</h3>
            <textarea data-intake-preview aria-label="小说正文" ${existingSource ? 'readonly data-access-view' : ''} placeholder="${existingSource ? '选择一部作品后查看正文' : '导入文件或在此粘贴正文'}"></textarea>
            <div class="screenplay-intake-actions">
              <span data-intake-count></span>
              <div class="actions">
                ${onConfigureModels ? '<button type="button" data-intake-action="configure" data-access-view>配置文字模型</button>' : ''}
                <button type="button" class="primary" data-intake-action="convert">开始转剧本</button>
              </div>
            </div>
            <p role="status" data-intake-status></p><p role="alert" data-intake-error></p>
          </section>
        </div>
      </section>`;
      root.querySelector('[data-intake-preview]').value = activeText();
      refresh();
    }

    function refresh() {
      const text = activeText();
      const hasText = Boolean(text.trim());
      root
        .querySelector('.screenplay-intake-preview')
        .classList.toggle('is-empty', mode === 'project' && !hasText);
      const invalid =
        text.length > LIMIT
          ? '小说正文超过 200 万字符，请选取要改编的章节后重新导入。'
          : text.includes('\0')
            ? '小说正文包含无效的空字符。'
            : '';
      root.querySelector('[data-intake-count]').textContent =
        `${text.length.toLocaleString('zh-CN')} 字符`;
      root.querySelector('[data-intake-status]').textContent = submitting
        ? '正在创建剧本作品…'
        : loading
          ? '正在读取小说正文…'
          : saved
            ? '已创建剧本作品。'
            : '';
      root.querySelector('[data-intake-error]').textContent = error || invalid;
      root.querySelector('[data-intake-action="convert"]').disabled =
        submitting || loading || saved || !!invalid || !hasText;
      root.querySelector('[data-intake-preview]').readOnly = mode === 'project' || submitting;
      for (const el of root.querySelectorAll(
        '[data-intake-project], [data-intake-file], [data-intake-action]:not([data-intake-action="convert"])'
      ))
        el.disabled = submitting || (el.hasAttribute('data-intake-project') && !novels.length);
    }

    async function loadSource(input) {
      const ticket = ++epoch;
      error = '';
      loading = true;
      if (mode === 'project') {
        projectId = input.value;
        rememberChoice();
        selected = null;
        root.querySelector('[data-intake-preview]').value = '';
      }
      refresh();
      try {
        if (mode === 'project' && projectId) {
          const project = await command('project.get', { id: projectId }, () => current(ticket));
          if (!current(ticket)) return;
          selected = {
            projectId: project.id,
            expectedRevision: project.revision,
            title: project.name,
            content: project.documents?.novel || ''
          };
          if (!selected.content.trim()) error = '这部作品还没有保存小说正文。';
        } else if (mode === 'import' && input.files[0]) {
          const source = await global.SJScreenplay.readDocument(input.files[0], (name, args) =>
            command(name, args, () => current(ticket))
          );
          if (!current(ticket)) return;
          title = source.title;
          content = source.content;
          remember();
          checkpointImport();
        }
      } catch (cause) {
        if (current(ticket)) error = cause.message || String(cause);
      } finally {
        if (current(ticket)) {
          loading = false;
          if (mode === 'project') {
            root.querySelector('[data-intake-preview]').value = activeText();
            refresh();
          } else render();
        }
      }
    }

    async function click(event) {
      const target = event.target.closest('[data-intake-action]');
      if (!target || submitting || !current(epoch)) return;
      const action = target.dataset.intakeAction;
      if (action === 'blank' || action === 'existing-script') {
        try {
          await (action === 'blank' ? onBlank?.() : onImport?.());
        } catch (cause) {
          if (current(epoch)) {
            error = cause.message || String(cause);
            refresh();
          }
        }
        return;
      }
      if (action === 'project' || action === 'import') {
        if (mode === action) return;
        epoch++;
        loading = false;
        mode = action;
        if (mode === 'project' && !selected) projectId = '';
        rememberChoice();
        error = '';
        render();
        return;
      }
      if (action === 'clear') {
        try {
          persistImportDraft(null);
        } catch (cause) {
          error = cause.message;
          refresh();
          return;
        }
        epoch++;
        loading = false;
        title = content = error = '';
        remember();
        render();
        return;
      }
      if (action === 'configure') {
        onConfigureModels?.();
        return;
      }
      if (action !== 'convert' || target.disabled) return;
      const ticket = ++epoch;
      const source =
        mode === 'project'
          ? {
              mode,
              projectId: selected.projectId,
              expectedRevision: selected.expectedRevision,
              title: selected.title
            }
          : { mode, title: title.slice(0, 300) || '导入小说', content };
      const isCurrent = () => current(ticket);
      submitting = true;
      error = '';
      refresh();
      try {
        await onConvert({
          source,
          isCurrent,
          markSaved() {
            if (!isCurrent()) return;
            saved = true;
            if (source.mode === 'import') {
              importDraft = null;
              try { persistImportDraft(null); } catch {}
            }
            lastChoice = null;
          }
        });
      } catch (cause) {
        if (isCurrent()) error = cause.message || String(cause);
      } finally {
        if (isCurrent()) {
          submitting = false;
          refresh();
        }
      }
    }

    function input(event) {
      if (mode !== 'import' || submitting || !event.target.matches('[data-intake-preview]')) return;
      if (loading) {
        epoch++;
        loading = false;
      }
      content = event.target.value;
      error = '';
      remember();
      checkpointImport();
      refresh();
    }
    function change(event) {
      if (!submitting && event.target.matches('[data-intake-project], [data-intake-file]'))
        void loadSource(event.target);
    }
    function accessChanged() {
      if (disposed || owner === accountId()) return;
      epoch++;
      if (importDraft?.owner === owner) importDraft = null;
      if (lastChoice?.owner === owner) lastChoice = null;
      root.replaceChildren();
    }
    const unsavedImport = () => owner === accountId() && !saved && draftSnapshot() !== persisted;
    function beforeUnload(event) {
      if (unsavedImport()) {
        event.preventDefault();
        event.returnValue = '';
      }
    }
    root.addEventListener('click', click);
    root.addEventListener('input', input);
    root.addEventListener('change', change);
    global.addEventListener('sj-access-changed', accessChanged);
    global.addEventListener('beforeunload', beforeUnload);
    render();
    if (mode === 'project' && projectId)
      void loadSource(root.querySelector('[data-intake-project]'));
    return {
      async flush({ forDesktopClose = false } = {}) {
        if (submitting && !saved) throw new Error('正在创建剧本作品，请稍候。');
        if (forDesktopClose && unsavedImport()) persistImportDraft();
      },
      isSubmitting: () => submitting && !saved && owner === accountId(),
      hasUnsaved: (forDesktopClose) =>
        (submitting && !saved && owner === accountId()) || (forDesktopClose && unsavedImport()),
      dispose() {
        disposed = true;
        root.removeEventListener('click', click);
        root.removeEventListener('input', input);
        root.removeEventListener('change', change);
        global.removeEventListener('sj-access-changed', accessChanged);
        global.removeEventListener('beforeunload', beforeUnload);
      }
    };
  }
  global.SJScreenplay.mountIntake = mountIntake;
})(window);
