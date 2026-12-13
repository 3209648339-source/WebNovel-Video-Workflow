/* Standalone external-material editing page: no screenplay wrapper. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  root.SJVideoExternal = value;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const esc = (value) =>
    String(value ?? '').replace(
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

  function mount(
    container,
    {
      project: initialProject,
      capability,
      source = '外部素材',
      importDraft,
      command,
      assetUrl,
      onProjectSaved,
      onSaveStateChange,
      onBack
    } = {}
  ) {
    if (!container) return null;
    let project = initialProject;
    let editor = null;
    let disposed = false;
    let importing = null;
    const owner = window.SJAccess?.accountId?.() || null;
    const active = () => !disposed && (window.SJAccess?.accountId?.() || null) === owner;
    const assertActive = () => {
      if (!active()) throw new Error('当前工作台已关闭或账号已切换，请重新打开作品。');
    };

    const save = async (timeline, expectedRevision) => {
      assertActive();
      const next = await command('timeline.save', {
        projectId: project.id,
        timeline,
        expectedRevision
      });
      assertActive();
      if (next?.id === project.id) {
        project = next;
        onProjectSaved?.(next);
      }
      return next;
    };
    const reload = async () => {
      assertActive();
      const next = await command('project.get', { id: project.id });
      assertActive();
      if (next?.id === project.id) {
        project = next;
        onProjectSaved?.(next);
      }
      return project;
    };

    function header() {
      return `<header class="video-external-head"><div><span class="badge">${esc(source)}</span><h2>${esc(capability?.title || '剪辑工作台')}</h2><p>${esc(importDraft ? capability?.description : project.name)}</p></div><div class="actions">${project.id ? '<button type="button" data-external-rename>修改作品名称</button>' : ''}<button type="button" data-external-back>返回视频剪辑</button></div></header>`;
    }

    function render() {
      container.innerHTML = `<div class="video-external-page">${header()}<p class="video-external-status" data-external-status role="status"></p><div class="video-external-editor" data-external-editor></div></div>`;
      const host = container.querySelector('[data-external-editor]');
      if (!host || !window.SJVideoEdit) {
        if (host)
          host.innerHTML = '<p class="status-error">剪辑组件没有加载，请重启软件后重试。</p>';
        return;
      }
      editor?.dispose?.();
      editor = window.SJVideoEdit.mount({
        root: host,
        assetUrl,
        save,
        reload,
        owner,
        command,
        selectedCapability: capability,
        importDraft: importFiles,
        onSaveStateChange,
        recovery: {
          get: () => command('video.editDraft.get', { projectId: project.id, accountId: owner }),
          save: (draft, expectedRevision) =>
            command('video.editDraft.save', {
              projectId: project.id,
              accountId: owner,
              expectedRevision,
              draft
            }),
          clear: (expectedRevision) =>
            command('video.editDraft.clear', {
              projectId: project.id,
              accountId: owner,
              expectedRevision
            })
        }
      });
      editor.update(project, project.shots || [], '');
      bind();
    }

    function setError(message) {
      const status = container.querySelector('[data-external-status]');
      if (status) status.textContent = message;
    }

    function importFiles(folder) {
      if (importDraft) return importDraft(folder);
      if (importing) return importing;
      if (editor?.isBusy?.())
        return Promise.reject(new Error('当前剪辑仍在处理中，请完成后再导入素材。'));
      const previousInert = container.inert;
      container.inert = true;
      importing = (async () => {
        assertActive();
        await editor?.flush?.();
        assertActive();
        const method = folder ? window.studio?.importFolder : window.studio?.importFiles;
        if (!method) throw new Error('当前窗口没有连接本地素材导入，请重启软件后再试。');
        const result = await method(project.id, project.revision);
        assertActive();
        if (!result || result.cancelled) return;
        if (!result.ok) throw new Error(result.error?.message || '导入素材失败。');
        project = result.result || (await reload());
        onProjectSaved?.(project);
        render();
        const status = container.querySelector('[data-external-status]');
        if (status)
          status.textContent = `已导入 ${result.imported?.length || 0} 份素材。${result.notice || ''}`;
      })()
        .catch((cause) => {
          if (active()) setError(cause.message);
          throw cause;
        })
        .finally(() => {
          importing = null;
          if (active()) container.inert = previousInert;
        });
      return importing;
    }

    function bind() {
      container.querySelector('[data-external-rename]')?.addEventListener('click', () => {
        const header = container.querySelector('.video-external-head');
        if (header.querySelector('[data-external-name]')) return;
        const form = document.createElement('form');
        form.innerHTML = `<label>作品名称 <input data-external-name maxlength="180" value="${esc(project.name)}" required></label><button type="submit">保存名称</button><button type="button" data-cancel-name>取消</button>`;
        form.querySelector('[data-cancel-name]').onclick = () => form.remove();
        form.onsubmit = async (event) => {
          event.preventDefault();
          try {
            await editor?.flush?.();
            assertActive();
            const name = form.querySelector('input').value.trim();
            if (!name) throw new Error('请输入作品名称。');
            const next = await command('project.save', {
              projectId: project.id,
              expectedRevision: project.revision,
              patch: { name }
            });
            assertActive();
            project = next;
            onProjectSaved?.(next);
            render();
            setError('作品名称已保存。');
          } catch (error) {
            if (active()) setError(error.message);
          }
        };
        header.append(form);
        form.querySelector('input').focus();
      });
      container.querySelector('[data-external-import]')?.addEventListener('click', () => {
        void importFiles(false).catch((error) => setError(error.message));
      });
      container.querySelector('[data-external-folder]')?.addEventListener('click', () => {
        void importFiles(true).catch((error) => setError(error.message));
      });
      container.querySelector('[data-external-back]')?.addEventListener('click', () => {
        if (typeof onBack === 'function') onBack();
      });
    }

    render();
    return {
      async flush() {
        if (importing) await importing;
        assertActive();
        if (editor?.getSaveState?.().busy)
          throw new Error('正在生成或处理视频，请完成后再切换页面。');
        return editor?.flush?.();
      },
      preserveDraft: () => editor?.preserveDraft?.() || false,
      suspendDraft: () => editor?.suspendDraft?.(),
      getSaveState: () => editor?.getSaveState?.(),
      hasUnsaved: () => !!importing || editor?.hasUnsaved?.() || false,
      dispose() {
        disposed = true;
        editor?.dispose?.();
        editor = null;
        if (disposed) container.innerHTML = '';
      },
      get project() {
        return project;
      }
    };
  }

  return { mount };
});
