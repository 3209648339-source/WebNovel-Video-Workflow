(function dramaModule() {
  'use strict';

  const stages = {
    script: '剧本与分集',
    assets: '角色、场景与道具',
    shots: '分镜与镜头图',
    video: '视频与本集合成'
  };
  const statuses = {
    queued: '等待开始',
    running: '制作中',
    pausing: '当前阶段完成后暂停',
    paused: '已暂停',
    interrupted: '待继续',
    failed: '需处理',
    complete: '已完成',
    cancelled: '已取消',
    pending: '待制作',
    skipped: '沿用已有结果'
  };
  const active = new Set(['queued', 'running', 'pausing']);
  let nextTab = 'projects';
  let currentAccount = null;
  let draft = null;

  function blank() {
    return {
      name: '',
      kind: 'novel',
      body: '',
      sourceId: '',
      scriptId: '',
      style: '3D 漫剧',
      ratio: '9:16'
    };
  }

  function comic(p) {
    return p.type === 'script' && p.creation?.videoFormat === 'comic' && !p.interactiveDrama;
  }

  function launch() {
    const account = window.SJAccess?.accountId?.() || '';
    if (account !== currentAccount || !draft) {
      currentAccount = account;
      draft = blank();
      nextTab = 'projects';
    }
    const records = state.projects || [];
    const projects = records.filter(comic);
    const linked = records.filter(
      (p) => p.type === 'script' && p.shotCount && !p.interactiveDrama && !comic(p)
    );
    const novels = records.filter(
      (p) => p.type === 'novel' || ['short', 'long'].includes(p.creation?.kind)
    );
    const scripts = records.filter((p) => p.type === 'script' && !p.interactiveDrama && !comic(p));
    const main = $('#main');
    main.innerHTML =
      summaryHeader('下沉剧创作', '用小说或分集剧本开工，按集制作并交给画布或剪辑。') +
      `<section class="drama-workspace">
        <div class="actions drama-tabs" role="group" aria-label="下沉剧工作区">
          <button type="button" data-drama-tab="projects">项目</button>
          <button type="button" data-drama-tab="auto">全自动</button>
        </div>
        <div data-drama-content></div>
      </section>`;
    const root = main.querySelector('.drama-workspace');
    const content = root.querySelector('[data-drama-content]');
    const isCurrent = () => root.isConnected && (window.SJAccess?.accountId?.() || '') === account;
    const apiHere = (command, args) => api(command, args, isCurrent);
    let reading = false;
    let busy = false;
    let timer;
    let subscription = 0;
    let view = null;
    let visibleApprovals = new Map();
    const pendingApprovals = new Set();

    function listProjects() {
      content.innerHTML = `<form data-drama-create class="panel drama-create">
        <div class="section-heading"><h3>从小说或剧本开工</h3><button type="button" data-drama-assistant>交给创作助手梳理</button></div>
        <div class="drama-fields">
          <label>作品名称<input name="name" maxlength="120" required value="${esc(draft.name)}" placeholder="给这部下沉剧起个名字"></label>
          <label>素材类型<select name="kind">
            <option value="novel" ${draft.kind === 'novel' ? 'selected' : ''}>小说或故事</option>
            <option value="script" ${draft.kind === 'script' ? 'selected' : ''}>现有剧本</option>
          </select></label>
        </div>
        <label data-drama-novel>引用软件内小说（可选）
          <select name="sourceId"><option value="">使用下方粘贴或导入的文字</option>
            ${novels.map((p) => `<option value="${esc(p.id)}" ${draft.sourceId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
        </label>
        <label data-drama-script>采用软件内剧本（可选）
          <select name="scriptId"><option value="">使用下方粘贴或导入的剧本</option>
            ${scripts.map((p) => `<option value="${esc(p.id)}" ${draft.scriptId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
          </select>
        </label>
        <label data-drama-drop>原文或剧本
          <textarea name="body" rows="6" placeholder="粘贴正文，或把 TXT、MD、DOCX 拖到这里">${esc(draft.body)}</textarea>
        </label>
        <div class="actions drama-upload">
          <button type="button" data-drama-file-button>选择文字文件</button>
          <input type="file" aria-label="选择文字文件" accept=".txt,.md,.docx" data-drama-file hidden>
          <span data-drama-file-status role="status"></span>
        </div>
        <div class="drama-fields">
          <label>画面风格<select name="style">${['3D 漫剧', '真人写实', '2D 漫画', '自定义（到剧本设置填写）'].map((item) => `<option ${item === draft.style ? 'selected' : ''}>${item}</option>`).join('')}</select></label>
          <label>画幅<select name="ratio">${['9:16', '16:9', '1:1'].map((item) => `<option ${item === draft.ratio ? 'selected' : ''}>${item}</option>`).join('')}</select></label>
        </div>
        <p class="drama-help" data-drama-source-help></p>
        <div class="actions"><button type="submit" class="primary">建立项目</button></div>
      </form>
      <section class="drama-project-list">
        <div class="section-heading"><h3>已有下沉剧</h3><button type="button" data-drama-import>导入 REIGNIX 项目包</button></div>
        ${
          projects.length
            ? `<label class="drama-search">搜作品<input type="search" placeholder="输入项目名称" data-drama-query></label>
        <div class="grid two">${projects.map((p) => projectCard(p)).join('')}</div><p data-drama-no-results hidden>没有同名作品。</p>`
            : '<p>新建项目后，可以在这里继续剧本、分镜和制作。</p>'
        }
      </section>
      ${linked.length ? `<details class="panel drama-linked"><summary>已有分镜的其他剧本</summary><div class="grid two">${linked.map((p) => projectCard(p, false)).join('')}</div></details>` : ''}`;
      const create = content.querySelector('[data-drama-create]');
      const fields = create.elements;
      const drop = create.querySelector('[data-drama-drop]');
      const picker = create.querySelector('[data-drama-file]');
      const status = create.querySelector('[data-drama-file-status]');
      const submit = create.querySelector('[type="submit"]');
      const syncMode = () => {
        const script = fields.kind.value === 'script';
        const fromProject = Boolean(script ? fields.scriptId.value : fields.sourceId.value);
        create.querySelector('[data-drama-novel]').hidden = script || novels.length === 0;
        create.querySelector('[data-drama-script]').hidden = !script || scripts.length === 0;
        drop.hidden = fromProject;
        create.querySelector('.drama-upload').hidden = fromProject;
        fields.body.required = !fromProject;
        fields.body.disabled = fromProject;
        create.querySelector('[data-drama-source-help]').textContent = script
          ? '按已有剧本开工。带有分集标题的稿件会按分集读取。'
          : '原文以快照保存。可以先整理分集后选集，也可以接着试做首集。';
      };
      async function takeFile(file) {
        if (!file || reading || busy || fields.body.disabled) return;
        reading = true;
        submit.disabled = true;
        status.textContent = '正在读取文字文件…';
        const original = fields.body.value;
        try {
          const result = await window.SJScreenplay.readDocument(file, apiHere);
          if (!isCurrent() || !create.isConnected) return;
          if (fields.body.value !== original || fields.body.disabled)
            throw new Error('输入或来源在读取期间有变化，请重新选择文件。');
          if (!result?.content?.trim()) throw new Error('文件没有可读的文字。');
          fields.body.value = draft.body = result.content;
          if (!fields.name.value.trim())
            fields.name.value = draft.name = (result.title || file.name).slice(0, 120);
          status.textContent = `已读入 ${file.name}`;
        } catch (e) {
          if (isCurrent()) status.textContent = e.message;
        } finally {
          reading = false;
          submit.disabled = false;
        }
      }
      create.addEventListener('input', (event) => {
        const { name, value } = event.target;
        if (Object.hasOwn(draft, name)) draft[name] = value;
        if (['kind', 'sourceId', 'scriptId'].includes(name)) syncMode();
      });
      create.querySelector('[data-drama-file-button]').onclick = () => picker.click();
      picker.onchange = () => {
        const file = picker.files[0];
        picker.value = '';
        void takeFile(file);
      };
      drop.ondragover = (event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      };
      drop.ondrop = (event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        void takeFile(event.dataTransfer.files[0]);
      };
      create.onsubmit = (event) => {
        event.preventDefault();
        if (busy || reading) return;
        void createProject(create, submit).catch((e) => {
          if (isCurrent()) fail(e);
        });
      };
      create.querySelector('[data-drama-assistant]').onclick = () =>
        focusAssistant(
          '我想做一部下沉剧。请先帮我梳理开场冲突、人物行动和分集钩子，我确认后再开工。'
        );
      content.querySelector('[data-drama-import]').onclick = () => void importProject().catch(fail);
      const query = content.querySelector('[data-drama-query]');
      if (query)
        query.oninput = () => {
          let matches = 0;
          for (const card of content.querySelectorAll('[data-drama-searchable]')) {
            card.hidden = !card
              .querySelector('h4')
              .textContent.toLowerCase()
              .includes(query.value.trim().toLowerCase());
            if (!card.hidden) matches++;
          }
          content.querySelector('[data-drama-no-results]').hidden = matches > 0;
        };
      syncMode();
    }

    function projectCard(p, owned = true) {
      return `<article class="panel drama-project" ${owned ? 'data-drama-searchable' : ''}><h4>${esc(p.name)}</h4>
        <p>${p.shotCount || 0} 个已保存分镜</p><div class="actions">
        ${worksOpenButton(p, '分集与角色', 'script')}
        ${owned ? `<button type="button" data-drama-run="${esc(p.id)}">分集与全自动</button>` : ''}
        ${p.shotCount ? `<button type="button" data-storyboard-project="${esc(p.id)}">带入画布</button>${worksOpenButton(p, '镜头与剪辑交接', 'video-workspace')}` : ''}
        </div></article>`;
    }

    async function createProject(form, submit) {
      const values = new FormData(form);
      const name = String(values.get('name') || '').trim();
      const kind = String(values.get('kind'));
      const text = String(values.get('body') || '').trim();
      const sourceId = kind === 'novel' && String(values.get('sourceId') || '');
      const scriptId = kind === 'script' && String(values.get('scriptId') || '');
      if (!name || (!text && !sourceId && !scriptId))
        throw new Error('请填写作品名称，并输入或选择要制作的内容。');
      busy = true;
      submit.disabled = true;
      try {
        await flushPending();
        if (!isCurrent()) return;
        const screenplaySettings = { ratio: values.get('ratio'), style: values.get('style') };
        if (screenplaySettings.style.startsWith('自定义')) screenplaySettings.style = '';
        const args = {
          name,
          type: 'script',
          creation: { kind: 'script', videoFormat: 'comic' },
          screenplaySettings
        };
        if (sourceId) {
          const original = await apiHere('project.get', { id: sourceId });
          if (!original.documents?.novel?.trim())
            throw new Error('这部小说还没有已保存正文。请选择其他来源。');
          args.screenplaySource = {
            mode: 'project',
            projectId: sourceId,
            expectedRevision: original.revision
          };
        } else if (scriptId) {
          const original = await apiHere('project.get', { id: scriptId });
          if (!original.documents?.script?.trim()) throw new Error('这部作品还没有已保存剧本。');
          args.screenplaySource = {
            mode: 'project',
            document: 'script',
            projectId: scriptId,
            expectedRevision: original.revision
          };
        } else if (kind === 'novel') {
          args.screenplaySource = { mode: 'import', title: name, content: text };
        } else {
          args.scriptContent = text;
        }
        if (!isCurrent()) return;
        const created = await apiHere('project.create', args);
        if (!isCurrent()) return;
        draft = blank();
        nextTab = 'projects';
        await adoptNewProject(created, 'comic-start', { canAdopt: isCurrent });
        if (isCurrent() || route === 'comic-start') toast('已建立项目，可以审改剧本或开始按集制作');
      } finally {
        busy = false;
        submit.disabled = false;
      }
    }

    function autoView() {
      content.innerHTML = `<section class="panel drama-auto">
        <div class="section-heading"><h3>按集全自动</h3>
          ${projects.length ? `<button type="button" class="primary" data-drama-run="${projects.length === 1 ? esc(projects[0].id) : ''}">开始新任务</button>` : '<button type="button" data-drama-back>先建立项目</button>'}</div>
        <p>从原文整理分集，或者选择已有分集制作角色、场景、道具、分镜和成片。</p>
        <div data-drama-runs aria-live="polite"><p>正在读取制作任务…</p></div>
      </section>`;
      void refreshRuns(++subscription);
    }

    function renderJob(job, approvals) {
      const stepLabels = (job.steps || [])
        .map(
          (step) => `<li>
        <span>${esc(stages[step.stage] || '制作阶段')}${step.episodeId ? ` <small>${esc(step.episodeTitle || '')}</small>` : ''}</span>
        <strong>${esc(statuses[step.status] || '待处理')}</strong>
        ${step.progress?.message ? `<small>${esc(step.progress.message)}</small>` : ''}
      </li>`
        )
        .join('');
      const progress = (job.steps || []).find(
        (step) =>
          step === job.current ||
          (step.stage === job.current?.stage && step.episodeId === job.current?.episodeId)
      );
      const title =
        job.projectName || projects.find((p) => p.id === job.projectId)?.name || '下沉剧作品';
      const outputs = (job.steps || []).filter(
        (step) => step.stage === 'video' && step.status === 'complete' && step.result?.assetId
      );
      const quotes = window.SJAccess?.canUse?.() === false ? [] : (job.canvasApprovals || []);
      const quoteActions = quotes.map(({ batchId, shotId, shotTitle, canvasQuote }) => {
        const key = JSON.stringify([job.id, batchId, shotId]);
        approvals.set(key, { projectId: job.projectId, batchId, shotId, canvasQuote });
        return `<div class="actions"><span>${esc(shotTitle)}</span><button type="button" data-drama-credit="${esc(key)}" ${pendingApprovals.has(key) ? 'disabled' : ''}>确认 ${esc(canvasQuote.value)} 积分并生成</button></div>`;
      }).join('');
      return `<article class="drama-job panel">
        <div class="section-heading"><h4>${esc(title)}</h4><strong>${esc(statuses[job.status] || '待处理')}</strong></div>
        ${job.scriptOnly && job.status === 'complete' ? `<p>已保存 ${esc(job.episodeIds.length)} 集剧本，可以审改或选集制作。</p>` : ''}
        ${job.reusedSteps ? `<p>沿用已有结果 ${esc(job.reusedSteps)} 项，未重复生成。</p>` : ''}
        ${progress?.progress?.message ? `<p>${esc(progress.progress.message)}</p>` : ''}
        ${stepLabels ? `<ol class="drama-stage-list">${stepLabels}</ol>` : ''}
        ${quoteActions ? `<div class="drama-credit-approvals"><h5>即梦积分报价</h5>${quoteActions}</div>` : ''}
        ${job.error?.message ? `<p class="drama-help">${esc(job.error.message)}</p>` : ''}
        <div class="actions">
          ${job.canCancel ? `<button type="button" data-drama-job="cancel" data-run-id="${esc(job.id)}" data-run-project="${esc(job.projectId)}">取消任务</button>` : ''}
          ${job.canPause ? `<button type="button" data-drama-job="pause" data-run-id="${esc(job.id)}" data-run-project="${esc(job.projectId)}">阶段结束后暂停</button>` : ''}
          ${job.canResume ? `<button type="button" data-drama-job="resume" data-run-id="${esc(job.id)}" data-run-project="${esc(job.projectId)}">继续原任务</button>` : ''}
          ${job.scriptOnly && job.status === 'complete' ? `<button type="button" class="primary" data-drama-run="${esc(job.projectId)}">选集制作</button>` : ''}
          ${outputs.map((step) => `<button type="button" data-drama-output="${esc(step.result.assetId)}" data-run-project="${esc(job.projectId)}" data-run-episode="${esc(step.episodeId)}">查看成片 · ${esc(step.episodeTitle || '本集')}</button>`).join('')}
          <button type="button" data-project="${esc(job.projectId)}" data-project-route="script">查看剧本与分镜</button>
        </div>
      </article>`;
    }

    async function refreshRuns(epoch) {
      if (!isCurrent() || epoch !== subscription || view !== 'auto') return;
      const target = content.querySelector('[data-drama-runs]');
      try {
        const result = await apiHere('screenplay.auto.list', {});
        if (!isCurrent() || epoch !== subscription || !target.isConnected) return;
        const jobs = result.jobs || [];
        const approvals = new Map();
        const html =
          jobs.map((job) => renderJob(job, approvals)).join('') || '<p>还没有全自动任务。从一个作品选集开始。</p>';
        visibleApprovals = approvals;
        if (target.dataset.last !== html) {
          const focused = target.contains(document.activeElement)
            ? document.activeElement.dataset
            : null;
          target.innerHTML = html;
          target.dataset.last = html;
          if (focused?.runId)
            Array.from(target.querySelectorAll('[data-run-id]'))
              .find(
                (button) =>
                  button.dataset.runId === focused.runId &&
                  button.dataset.dramaJob === focused.dramaJob
              )
              ?.focus();
          if (focused?.dramaCredit)
            Array.from(target.querySelectorAll('[data-drama-credit]'))
              .find((button) => button.dataset.dramaCredit === focused.dramaCredit)
              ?.focus();
        }
        if (jobs.some((job) => active.has(job.status)))
          timer = setTimeout(() => void refreshRuns(epoch), 2000);
      } catch (e) {
        if (isCurrent() && epoch === subscription) {
          visibleApprovals.clear();
          target.innerHTML = `<p role="status">${esc(e.message)}</p><button type="button" data-drama-refresh>重新读取任务</button>`;
          delete target.dataset.last;
        }
      }
    }

    function selectTab(tab) {
      clearTimeout(timer);
      visibleApprovals.clear();
      subscription++;
      nextTab = view = tab;
      for (const item of root.querySelectorAll('[data-drama-tab]')) {
        const on = item.dataset.dramaTab === tab;
        item.classList.toggle('primary', on);
        item.setAttribute('aria-pressed', String(on));
      }
      if (tab === 'projects') listProjects();
      else autoView();
    }

    async function openRun(id) {
      if (!id) {
        modal(
          '选择要制作的作品',
          `<div class="actions">${projects.map((p) => `<button type="button" data-drama-pick="${esc(p.id)}">${esc(p.name)}</button>`).join('')}</div>`,
          async () => {},
          '关闭'
        );
        const form = $('#modal-form');
        form.querySelector('[type=submit]').hidden = true;
        form.querySelectorAll('[data-drama-pick]').forEach(
          (button) =>
            (button.onclick = () => {
              $('#modal').close();
              void openRun(button.dataset.dramaPick).catch(fail);
            })
        );
        return;
      }
      await flushPending();
      if (!isCurrent()) return;
      const {
        project: work,
        screenplay,
        needsSync
      } = await apiHere('screenplay.get', { projectId: id });
      if (!isCurrent()) return;
      if (needsSync) throw new Error('剧本全文已在别处改动。请在分集工作台核对并重新导入。');
      const usable = screenplay.episodes.filter((episode) => episode.content.trim());
      const hasSource = Boolean(
        (work.sourceInput?.content || work.documents?.novel || work.documents?.article)?.trim()
      );
      if (!usable.length && !hasSource)
        throw new Error('请先在分集工作台保存一集剧本，或为这个作品绑定小说原文。');
      if (!usable.length && screenplay.episodes.length)
        throw new Error('已有空分集。请先补齐一集剧本，再选择该集开工。');
      // A pasted full script without episode headings becomes one derived「剧本全文」.
      // It can be reorganized (scriptOnly) instead of being forced into a single episode.
      const legacyFullText =
        screenplay.episodes.length === 1 &&
        screenplay.episodes[0].id === 'legacy-script' &&
        screenplay.episodes[0].title === '剧本全文' &&
        screenplay.episodes[0].content === (work.documents?.script || '') &&
        !screenplay.episodes[0].summary?.trim() &&
        !screenplay.episodes[0].plan?.trim();
      const requestId = crypto.randomUUID();
      const content = usable.length
        ? `${legacyFullText
            ? `<fieldset class="drama-run-pick"><legend>本次做到哪一步</legend>
              <label><input type="radio" name="dramaScope" value="script" checked>先整理分集，再审改或选集</label>
              <label><input type="radio" name="dramaScope" value="episode">直接制作下方勾选的分集</label>
              </fieldset>
              <p>当前只有一集「剧本全文」；先整理会按情节重新分集并替换这一集。</p>
              <label>每集建议时长<select name="episodeTarget"><option value="">随故事节奏</option><option value="1-2">约 1 至 2 分钟</option><option value="2-3">约 2 至 3 分钟</option></select></label>`
            : ''}<div class="actions"><button type="button" data-drama-select-episodes="all">全选</button><button type="button" data-drama-select-episodes="none">清除选择</button></div>
          <fieldset class="drama-run-pick"><legend>要制作的分集</legend>${usable
            .map(
              (episode, index) =>
                `<label><input type="checkbox" name="episodeId" value="${esc(episode.id)}" ${index === 0 ? 'checked' : ''}>${esc(episode.title)}</label>`
            )
            .join('')}</fieldset>`
        : `<fieldset class="drama-run-pick"><legend>本次做到哪一步</legend>
          <label><input type="radio" name="dramaScope" value="script" checked>先整理分集剧本，再审改或选集</label>
          <label><input type="radio" name="dramaScope" value="pilot">整理分集并制作首集成片</label>
          </fieldset>
          <label>每集建议时长<select name="episodeTarget"><option value="">随故事节奏</option><option value="1-2">约 1 至 2 分钟</option><option value="2-3">约 2 至 3 分钟</option></select></label>`;
      modal(
        `开始制作 · ${work.name}`,
        `${content}
        <p data-drama-scope-help></p>
        <label class="drama-check"><input type="checkbox" name="allowPaid" required>确认按所选范围使用已配置的生成服务</label>`,
        async (form) => {
          const scope = form.elements.dramaScope?.value;
          const reorganize = legacyFullText && scope === 'script';
          const scriptOnly = reorganize || (!usable.length && scope === 'script');
          const episodeIds = reorganize ? [] : form.getAll('episodeId');
          const episodeTarget = form.get('episodeTarget');
          if (!reorganize && usable.length && !episodeIds.length) throw new Error('至少选择一集。');
          if (form.get('allowPaid') !== 'on') throw new Error('请确认本次允许的生成范围。');
          if (!isCurrent()) throw new Error('作品页面已切换，请重新确认任务。');
          await apiHere('screenplay.auto.start', {
            projectId: work.id,
            expectedRevision: work.revision,
            requestId,
            ...(scriptOnly ? { scriptOnly: true } : {}),
            ...((scriptOnly || !usable.length) && episodeTarget ? { episodeTarget } : {}),
            ...(episodeIds.length ? { episodeIds } : {})
          });
          if (isCurrent()) selectTab('auto');
        },
        '确认并开始'
      );
      const form = $('#modal-form');
      const confirmation = form.elements.allowPaid;
      const hint = form.querySelector('[data-drama-scope-help]');
      const updateScope = () => {
        confirmation.checked = false;
        const scope = form.elements.dramaScope?.value;
        const reorganize = legacyFullText && scope === 'script';
        form.querySelectorAll('[name="episodeId"]').forEach((input) => {
          input.disabled = reorganize;
        });
        hint.textContent =
          scope === 'script'
            ? legacyFullText
              ? '本次使用文字服务按情节整理剧本，并替换当前的「剧本全文」；生成图片和视频在选集后另行开始。'
              : '本次使用文字服务按情节整理剧本。生成图片和视频在选集后另行开始。'
            : '沿用软件设置中的生成服务，继续补齐缺项。服务可能计费，费用按实际用量计算。';
      };
      form.querySelectorAll('[name="dramaScope"], [name="episodeId"], [name="episodeTarget"]').forEach((input) =>
        input.addEventListener('change', updateScope)
      );
      form.querySelectorAll('[data-drama-select-episodes]').forEach((button) => {
        button.onclick = () => {
          form.querySelectorAll('[name="episodeId"]').forEach((input) => {
            input.checked = button.dataset.dramaSelectEpisodes === 'all';
          });
          updateScope();
        };
      });
      updateScope();
    }

    root.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-drama-tab]');
      if (tab) {
        selectTab(tab.dataset.dramaTab);
        return;
      }
      const goBack = event.target.closest('[data-drama-back]');
      if (goBack) {
        selectTab('projects');
        return;
      }
      const run = event.target.closest('[data-drama-run]');
      if (run) {
        void openRun(run.dataset.dramaRun).catch((e) => {
          if (isCurrent()) fail(e);
        });
        return;
      }
      if (event.target.closest('[data-drama-refresh]')) {
        clearTimeout(timer);
        void refreshRuns(++subscription);
        return;
      }
      const approval = event.target.closest('[data-drama-credit]');
      if (approval) {
        const key = approval.dataset.dramaCredit;
        const args = visibleApprovals.get(key);
        if (!isCurrent() || !args || pendingApprovals.has(key)) return;
        pendingApprovals.add(key);
        approval.disabled = true;
        void apiHere('screenplay.video.confirmCanvas', args)
          .then(() => {
            if (isCurrent() && view === 'auto') toast('已确认此镜头的即梦积分。');
          })
          .catch((error) => {
            if (isCurrent() && view === 'auto') fail(error);
          })
          .finally(() => {
            pendingApprovals.delete(key);
            if (!isCurrent() || view !== 'auto') return;
            clearTimeout(timer);
            void refreshRuns(++subscription);
          });
        return;
      }
      const output = event.target.closest('[data-drama-output]');
      if (output) {
        void openOutput(output.dataset).catch((e) => {
          if (isCurrent()) fail(e);
        });
        return;
      }
      const job = event.target.closest('[data-drama-job]');
      if (job) {
        job.disabled = true;
        void apiHere(`screenplay.auto.${job.dataset.dramaJob}`, {
          projectId: job.dataset.runProject,
          jobId: job.dataset.runId
        })
          .then(() => {
            clearTimeout(timer);
            return refreshRuns(++subscription);
          })
          .catch((e) => {
            if (isCurrent()) fail(e);
          })
          .finally(() => {
            job.disabled = false;
          });
      }
    });
    selectTab(nextTab);

    async function openOutput({ dramaOutput, runProject, runEpisode }) {
      const work = await apiHere('project.get', { id: runProject });
      if (!isCurrent()) return;
      if (!work.assets.some((asset) => asset.id === dramaOutput && asset.type === 'video'))
        throw new Error('这次成片已不在作品素材中。请到分镜工作台核对。');
      modal(
        '查看本次成片',
        `<video class="sp-video" controls preload="metadata" src="${esc(assetUrl(dramaOutput, runProject))}"></video><div class="actions"><button type="button" class="primary" data-drama-open-edit>剪辑本集</button><button type="button" data-drama-open-episode>继续本集镜头与剪辑</button><button type="button" data-drama-open-canvas>把本集分镜带入画布</button></div>`,
        async () => {},
        '关闭'
      );
      const form = $('#modal-form');
      form.querySelector('[type=submit]').hidden = true;
      const openEpisodeRoute = (target) => {
        form.querySelector('video').pause();
        $('#modal').close();
        void selectProject(runProject, target, undefined, runEpisode).catch(fail);
      };
      form.querySelector('[data-drama-open-edit]').onclick = () => openEpisodeRoute('video-edit');
      form.querySelector('[data-drama-open-episode]').onclick = () => openEpisodeRoute('video-workspace');
      form.querySelector('[data-drama-open-canvas]').onclick = () => {
        form.querySelector('video').pause();
        $('#modal').close();
        void openStoryboardProject(runProject, runEpisode).catch(fail);
      };
    }
  }

  window.SJDownstreamDrama = { render: launch };
})();
