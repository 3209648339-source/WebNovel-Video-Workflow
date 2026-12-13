/* Continue from a completed result; never replace or reconstruct the editing timeline. */
(function (global) {
  'use strict';
  const esc = (value) =>
    String(value ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const active = (job) => ['queued', 'running'].includes(job?.status);
  const names = {
    queued: '等待准备草稿',
    running: '正在准备草稿',
    complete: '草稿已生成',
    failed: '草稿生成失败',
    cancelled: '已取消',
    interrupted: '生成已中断'
  };
  const jobId = (job) => job?.jobId || job?.id;
  const messageOf = (error) =>
    error?.message || (typeof error === 'string' ? error : '操作没有完成，请重试。');
  const time = (value) => (Number(value) > 0 ? `${Number(value).toFixed(1)} 秒` : '时长待读取');
  const date = (value) => {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d.toLocaleString('zh-CN') : '';
  };
  const linkMarkup = (projectId, resultId = '', label = '去剪映继续优化') =>
    `<button type="button" data-jianying-open data-jianying-project="${esc(projectId)}" data-jianying-result="${esc(resultId)}">${esc(label)}</button>`;

  function mount(
    container,
    {
      command,
      assetUrl,
      owner,
      projectId: initialProjectId = '',
      resultId: initialResultId = '',
      onBack
    } = {}
  ) {
    let disposed = false,
      scope = 0,
      catalogEpoch = 0,
      jobEpoch = 0,
      timer = null;
    let items = [],
      projectId = initialProjectId,
      resultId = initialResultId;
    let loading = true,
      operation = false,
      error = '',
      notice = '',
      environment = null;
    let job = null,
      jobs = [],
      autoInstallJob = '';
    const sameAccount = () => (global.SJAccess?.accountId?.() || null) === owner;
    const current = (ticket) => !disposed && sameAccount() && scope === ticket;
    const selected = () =>
      items.find((item) => item.projectId === projectId && item.id === resultId);
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const button = (label, action, disabled = false, css = '') =>
      `<button type="button" class="${css}" data-jianying-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;

    function render() {
      if (disposed) return;
      const projects = [
        ...new Map(items.map((item) => [item.projectId, item.projectName])).entries()
      ];
      const results = items.filter((item) => item.projectId === projectId);
      const chosen = selected();
      const preview = chosen && assetUrl?.(chosen.outputAssetId, chosen.projectId);
      container.innerHTML = `<div class="video-jianying-page">
        <header class="route-header"><div><h2>剪映成稿</h2><p>选中软件里已经制作完成的视频，带入剪映继续手动优化。</p></div><div class="actions">${button('刷新结果', 'refresh', loading || operation)}${button('返回视频剪辑', 'back', operation)}</div></header>
        <div class="video-jianying-picker"><label>已制作项目<select data-jianying-project-select ${loading || operation ? 'disabled' : ''}><option value="">请选择已制作项目</option>${projects.map(([id, name]) => `<option value="${esc(id)}" ${id === projectId ? 'selected' : ''}>${esc(name || '未命名项目')}</option>`).join('')}</select></label><p class="muted">只显示有完成结果的项目。选择结果后，沿用当时的剪辑，不需要重新挑素材或排时间线。</p></div>
        ${loading ? '<p class="video-jianying-empty" role="status">正在读取已完成的视频…</p>' : !items.length ? '<section class="video-jianying-empty"><h3>还没有完成的视频结果</h3><p>先在视频剪辑中生成成片，再回到这里继续精修。未完成的时间线和单独导入的素材不会列在这里。</p></section>' : !projectId ? '<section class="video-jianying-empty"><h3>选择一部已制作项目</h3><p>上方选择项目后，会列出该项目已完成的成片。</p></section>' : `<div class="video-jianying-layout"><section class="video-jianying-results" aria-label="完成结果"><h3>完成结果 <small>${results.length} 条</small></h3><ul>${results.map((item) => `<li><button type="button" data-jianying-result-select="${esc(item.id)}" aria-pressed="${item.id === resultId}" ${operation ? 'disabled' : ''}><strong>${esc(item.title || '未命名成片')}</strong><span>${esc(time(item.duration))}${item.width && item.height ? ` · ${Number(item.width)}×${Number(item.height)}` : ''}${item.fps ? ` · ${Number(item.fps)} 帧` : ''}</span><small>${esc(date(item.createdAt))}</small></button></li>`).join('')}</ul></section><section class="video-jianying-detail" aria-label="成片预览与接续">${chosen ? `<h3>${esc(chosen.title || '未命名成片')}</h3><div data-jianying-job-region></div>${preview ? `<video class="video-jianying-preview" controls preload="metadata" src="${esc(preview)}" aria-label="所选成片预览"></video><p class="status-error" data-jianying-preview-error hidden>成片预览暂时不可用。请刷新结果后重试；原文件缺失时需先重新生成成片。</p>` : '<p class="muted">当前结果暂不支持页面预览。</p>'}<div class="video-jianying-mode"><strong>${chosen.editability === 'tracks' ? '保留原剪辑轨道' : '保留完成效果继续剪辑'}</strong><p>${chosen.editability === 'tracks' ? '使用生成这条成片时保存的画面、独立音频及字幕轨道；之后修改项目不会改变这份结果。' : '把已完成的视频原样带入剪映，可继续裁剪、拼接、调音或加文字；已经合成进画面的文字和效果不能拆成独立图层。'}</p>${chosen.available === false && chosen.message ? `<p class="status-error">${esc(chosen.message)}</p>` : ''}</div>` : '<p>请选择一条完成结果。</p>'}</section></div>`}
        <p class="status-error" role="alert" data-jianying-page-error></p>
      </div>`;
      container.querySelector('video')?.addEventListener(
        'error',
        () => {
          const box = container.querySelector('[data-jianying-preview-error]');
          if (box) box.hidden = false;
        },
        { once: true }
      );
      renderJob();
    }

    function renderJob() {
      if (disposed) return;
      const chosen = selected(),
        blocked = operation || loading || !sameAccount();
      container
        .querySelectorAll('[data-jianying-project-select], [data-jianying-result-select]')
        .forEach((node) => {
          node.disabled = blocked || loading;
        });
      for (const action of ['refresh', 'back']) {
        const node = container.querySelector(`[data-jianying-action="${action}"]`);
        if (node) node.disabled = blocked || (action === 'refresh' && loading);
      }
      const pageError = container.querySelector('[data-jianying-page-error]');
      if (pageError) pageError.textContent = error;
      const host = container.querySelector('[data-jianying-job-region]');
      if (!host || !chosen) return;
      const complete = job?.status === 'complete',
        installed = !!job?.installedPath;
      const jobError = job?.error ? messageOf(job.error) : '';
      host.innerHTML = `<div class="video-jianying-result" aria-live="polite">
        <div class="actions">${button(operation ? '正在处理…' : installed ? '再次加入剪映' : '加入剪映继续优化', 'start', blocked || active(job) || chosen.available === false, 'primary')}${active(job) ? button('取消生成', 'cancel', blocked) : ''}</div>
        <p data-jianying-job-status>${esc(installed ? '已添加到剪映' : job ? names[job.status] || '状态待刷新' : '准备好后点击加入，软件会自动准备草稿并添加到本机剪映。')}</p>
        ${job?.message ? `<p class="muted">${esc(job.message)}</p>` : ''}
        ${active(job) ? `<progress aria-label="剪映草稿生成进度" max="100" value="${Math.max(0, Math.min(100, Number(job.progress) || 0))}"></progress>` : ''}
        ${complete && job.summary ? `<p>画面 ${Number(job.summary.videoClips) || 0} 段 · 音频 ${Number(job.summary.audioClips) || 0} 段 · 字幕 ${Number(job.summary.subtitles) || 0} 条 · ${esc(time(job.summary.duration))}</p>` : ''}
        ${jobError ? `<p role="alert" class="status-error">${esc(jobError)}</p>` : ''}
        ${job?.warnings?.length ? `<ul>${job.warnings.map((warning) => `<li>${esc(typeof warning === 'object' ? warning?.message : warning)}</li>`).join('')}</ul>` : ''}
        ${complete ? `<div class="actions">${button('打开草稿文件夹', 'open', blocked)}${button(installed ? '再添加一份' : '重试添加到剪映', 'install', blocked)}${button('选择剪映草稿目录', 'choose-folder', blocked, 'subtle')}</div><p class="muted">${installed ? '打开剪映，在首页找到新增草稿继续编辑。' : '添加时请先退出剪映；未自动找到目录时，可选择剪映的草稿目录。'} 每次添加都会新建草稿。</p>` : ''}
        ${jobs.length > 1 ? `<label class="video-jianying-history">本条结果的已有草稿<select data-jianying-job-select ${blocked ? 'disabled' : ''}>${jobs.map((entry) => `<option value="${esc(jobId(entry))}" ${jobId(entry) === jobId(job) ? 'selected' : ''}>${esc(names[entry.status] || entry.status)} · ${esc(date(entry.createdAt))}</option>`).join('')}</select></label>` : ''}
        <p class="muted">${esc(environment?.message || (environment?.available ? '已找到本机剪映。' : '未自动找到剪映时，可在草稿生成后选择目录。'))}</p>
        <p role="status" data-jianying-notice>${esc(notice)}</p>
      </div>`;
    }
    function remember(next) {
      job = next;
      jobs = [next, ...jobs.filter((entry) => jobId(entry) !== jobId(next))];
      jobEpoch++;
    }
    async function install(ticket, chooseFolder = false) {
      if (!current(ticket) || job?.status !== 'complete') return;
      operation = true;
      error = '';
      notice = '正在添加到本机剪映…';
      renderJob();
      try {
        if (!global.studio?.installJianyingDraft)
          throw new Error('当前窗口无法添加草稿，请使用桌面软件。');
        const result = await global.studio.installJianyingDraft(
          projectId,
          jobId(job),
          chooseFolder
        );
        if (!current(ticket)) return;
        if (result?.cancelled) {
          notice = '已取消选择，草稿仍然保留，可稍后添加。';
          return;
        }
        if (!result?.ok)
          throw new Error(result?.error?.message || '添加没有完成，请重试或选择剪映草稿目录。');
        remember(result.result);
        notice = '草稿已添加到剪映，打开剪映首页即可继续优化。';
      } catch (cause) {
        if (current(ticket)) {
          error = messageOf(cause);
          notice = '草稿已生成并保留，处理提示后可重试添加。';
        }
      } finally {
        if (current(ticket)) {
          operation = false;
          renderJob();
        }
      }
    }
    async function settle(ticket) {
      if (!current(ticket)) return;
      renderJob();
      if (active(job)) {
        stop();
        const id = jobId(job),
          epoch = jobEpoch;
        timer = setTimeout(async () => {
          try {
            const next = await command('video.jianying.get', { projectId, jobId: id });
            if (!current(ticket) || id !== jobId(job) || epoch !== jobEpoch) return;
            remember(next);
            await settle(ticket);
          } catch (cause) {
            if (current(ticket)) {
              error = `读取生成进度失败：${messageOf(cause)} 可刷新结果继续查看。`;
              autoInstallJob = '';
              renderJob();
            }
          }
        }, 1000);
      } else {
        stop();
        if (job?.status === 'complete' && autoInstallJob === jobId(job)) {
          autoInstallJob = '';
          await install(ticket);
        }
      }
    }
    async function loadJobs(ticket) {
      if (!selected()) return;
      const epoch = jobEpoch;
      try {
        const response = await command('video.jianying.list', { projectId });
        if (!current(ticket) || epoch !== jobEpoch) return;
        jobs = (response.items || []).filter((entry) => entry.resultId === resultId);
        job = jobs[0] || null;
        await settle(ticket);
      } catch (cause) {
        if (current(ticket)) {
          error = messageOf(cause);
          renderJob();
        }
      }
    }
    function select(nextProject, nextResult = '') {
      stop();
      scope++;
      jobEpoch++;
      autoInstallJob = '';
      operation = false;
      projectId = nextProject;
      resultId = nextResult;
      job = null;
      jobs = [];
      error = '';
      notice = '';
      if (!resultId && projectId)
        resultId = items.find((item) => item.projectId === projectId)?.id || '';
      render();
      void loadJobs(scope);
    }
    async function refresh() {
      const epoch = ++catalogEpoch,
        ticket = scope;
      loading = true;
      error = '';
      renderJob();
      try {
        const response = await command('video.jianying.results', {});
        if (!current(ticket) || epoch !== catalogEpoch) return;
        items = response.items || [];
        loading = false;
        if (projectId && !items.some((item) => item.projectId === projectId)) {
          projectId = '';
          resultId = '';
          error = '这个项目暂时没有可接续的完成结果，请重新选择。';
        }
        if (resultId && !selected()) {
          resultId = '';
          error = '这条完成结果已不可用，请重新选择。';
        }
        if (projectId && !resultId)
          resultId = items.find((item) => item.projectId === projectId)?.id || '';
        render();
        await loadJobs(scope);
      } catch (cause) {
        if (current(ticket) && epoch === catalogEpoch) {
          loading = false;
          error = messageOf(cause);
          render();
        }
      }
    }
    async function click(event) {
      const target = event.target.closest('[data-jianying-action], [data-jianying-result-select]');
      if (!target || target.disabled || disposed || loading || !sameAccount()) return;
      if (target.dataset.jianyingResultSelect)
        return select(projectId, target.dataset.jianyingResultSelect);
      const action = target.dataset.jianyingAction;
      if (action === 'back') return onBack?.();
      if (action === 'refresh') return refresh();
      const chosen = selected();
      if (!chosen || operation) return;
      if (action === 'start' && chosen.available === false) return;
      const ticket = scope;
      error = '';
      notice = '';
      if (action === 'install' || action === 'choose-folder')
        return install(ticket, action === 'choose-folder');
      operation = true;
      renderJob();
      try {
        if (action === 'start') {
          if (active(job)) return;
          if (job?.status === 'complete' && !job.installedPath) {
            operation = false;
            return await install(ticket);
          }
          const next = await command('video.jianying.start', {
            projectId: chosen.projectId,
            resultId: chosen.id,
            requestId: global.crypto.randomUUID()
          });
          if (!current(ticket)) return;
          remember(next);
          autoInstallJob = jobId(next);
        } else if (action === 'cancel') {
          autoInstallJob = '';
          stop();
          const next = await command('video.jianying.cancel', { projectId, jobId: jobId(job) });
          if (!current(ticket)) return;
          remember(next);
        } else if (action === 'open') {
          if (!global.studio?.openJianyingDraftFolder)
            throw new Error('当前窗口无法打开本机文件夹。');
          const result = await global.studio.openJianyingDraftFolder(projectId, jobId(job));
          if (!current(ticket)) return;
          if (result) throw new Error(String(result));
          notice = '已打开草稿文件夹。';
        }
      } catch (cause) {
        if (current(ticket)) {
          error = messageOf(cause);
          autoInstallJob = '';
        }
      } finally {
        if (current(ticket)) {
          operation = false;
          await settle(ticket);
        }
      }
    }
    function change(event) {
      if (operation || loading || !sameAccount()) return;
      if (event.target.matches('[data-jianying-project-select]')) select(event.target.value);
      if (event.target.matches('[data-jianying-job-select]')) {
        stop();
        autoInstallJob = '';
        jobEpoch++;
        job = jobs.find((entry) => jobId(entry) === event.target.value) || null;
        void settle(scope);
      }
    }
    container.addEventListener('click', click);
    container.addEventListener('change', change);
    render();
    void refresh();
    Promise.resolve(command('video.jianying.environment', {}))
      .then((value) => {
        if (!disposed && sameAccount()) {
          environment = value;
          renderJob();
        }
      })
      .catch(() => {});
    return {
      hasUnsaved: () => operation,
      dispose() {
        disposed = true;
        scope++;
        catalogEpoch++;
        stop();
        container.querySelector('video')?.pause();
        container.removeEventListener('click', click);
        container.removeEventListener('change', change);
      }
    };
  }
  global.SJVideoJianying = { mount, linkMarkup };
})(window);
