'use strict';

(function (global) {
  let view = null;
  let readVersion = null;
  let busy = false;
  let feedback = '';
  let failed = false;
  let requestIds = new Map();
  const active = new Set(['queued', 'running']);
  const retryable = new Set(['failed', 'needs_review', 'interrupted', 'cancelled']);
  const host = () => document.getElementById('assistant-longform');
  const key = (value) => value && value.id + ':' + value.sha256;

  function candidate(run) {
    const artifacts = Array.isArray(run.artifacts) ? run.artifacts : [];
    return (
      artifacts.find((item) => item.id === (run.finalArtifactId || run.deliveryArtifactId)) ||
      artifacts.findLast((item) => item.adoptable) ||
      artifacts.findLast((item) => item.kind === 'chapter' || item.kind === 'manuscript')
    );
  }
  function target(run) {
    const gate = run.awaitingApproval;
    if (gate && run.status === 'waiting_approval')
      return { id: gate.artifactId, sha256: gate.sha256, title: gate.title, action: 'approve' };
    const artifact = run.status === 'ready_for_user' ? candidate(run) : null;
    if (artifact && artifact.sha256 !== run.adoptedSha) return { ...artifact, action: 'adopt' };
    return null;
  }
  function text(tag, value, cls = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = value;
    return node;
  }
  function button(label, name, listener, options = {}) {
    const node = text('button', label, options.primary ? 'small primary' : 'small');
    node.type = 'button';
    node.dataset.longformAction = name;
    if (options.readOnly) node.dataset.accessView = '';
    node.disabled = busy || !!options.disabled;
    node.addEventListener('click', listener);
    return node;
  }
  function action(name, label, options = {}) {
    return button(label, name, () => void execute(name), options);
  }
  function render() {
    const panel = host();
    if (!panel) return;
    const chat = document.querySelector('#assistant-tabs [aria-selected="true"]');
    panel.hidden = !view || (!!chat && chat.dataset.assistantTab !== 'chat');
    if (!view || panel.hidden) return;
    if (!view.isBound()) {
      panel.replaceChildren(
        text('strong', '当前长篇'),
        button('切到本书会话', 'bind', () => view?.focus(), { readOnly: true })
      );
      return;
    }
    const focused = panel.contains(document.activeElement)
      ? document.activeElement.dataset.longformAction
      : '';
    const { run } = view;
    const plotOptionsOpen = panel.querySelector('details')?.open === true;
    const source = target(run);
    const confirmedRead = key(source) && readVersion?.key === key(source);
    const sameDraft = run.status === 'waiting_start';
    const actions = document.createElement('div');
    actions.className = 'actions';
    const title = sameDraft
      ? '项目已保存，等你开始'
      : active.has(run.status)
        ? '本轮创作进行中'
        : source
          ? source.action === 'approve'
            ? '阶段材料等你确认'
            : '候选正文等你采用'
          : run.longform?.complete
            ? '本书已完成'
            : '当前长篇任务';
    let hint = sameDraft
      ? '可发「开始立项」，也可以先讨论这部作品。'
      : run.message || '查看当前阶段，再决定下一步。';
    if (run.localStateSaved === false) {
      hint = '有一份任务记录尚待保存，请先重试本机保存。';
      actions.append(action('save', '重试保存记录', { primary: true }));
    } else if (sameDraft) {
      actions.append(action('begin', '开始立项', { primary: true }));
    } else if (active.has(run.status)) {
      actions.append(action('cancel', '停止本轮执行'));
    } else if (run.authorEditRecovery?.available) {
      actions.append(action('sync', '同步已保存手改并复核', { primary: true }));
    } else if (source) {
      hint = source.title || hint;
      actions.append(
        action('read', source.action === 'approve' ? '阅读当前材料' : '阅读候选正文', {
          readOnly: true
        }),
        action(source.action, source.action === 'approve' ? '确认本版并继续' : '采用本版正文', {
          primary: true,
          disabled: !confirmedRead
        }),
        button('提修改意见', 'feedback', () => view?.focus('修改：'))
      );
    } else if (
      run.status === 'ready_for_user' &&
      run.adoptedSha &&
      !run.longform?.complete &&
      !run.bookReviewCompleted
    ) {
      actions.append(action('continue', '继续下一步', { primary: true }));
    } else if (
      retryable.has(run.status) &&
      !run.awaitingApproval &&
      !run.responseReconciliationRequired
    ) {
      actions.append(action('resume', '重试当前步骤', { primary: true }));
    }
    const proposal = run.longform?.plotProposal;
    if (proposal && !active.has(run.status))
      actions.append(action('applyPlot', '采用剧情提案'), action('discardPlot', '退回剧情提案'));
    panel.replaceChildren(text('strong', title), text('p', hint, 'muted'), actions);
    if (proposal?.note) panel.append(text('p', proposal.note, 'muted'));
    if (run.artifacts?.some((item) => ['volume_outline', 'story_blocks'].includes(item.stepId))) {
      const options = document.createElement('details');
      options.open = plotOptionsOpen;
      options.append(text('summary', '剧情协作'));
      const commands = document.createElement('div');
      commands.className = 'actions';
      commands.append(
        button('分析当前卷节奏', 'pace', () =>
          view?.focus('请查看当前卷纲和已有的剧情排布，分析当前卷的节奏与衔接。')
        )
      );
      if (run.artifacts.some((item) => item.stepId === 'story_blocks'))
        commands.append(
          button('拟一份支线排布', 'arrange', () =>
            view?.focus('请为当前卷生成支线节点排布提案，以已保存的排布为依据。')
          )
        );
      options.append(commands);
      panel.append(options);
    }
    if (feedback) {
      const result = text('p', feedback, failed ? 'status-error' : 'muted');
      result.setAttribute('role', failed ? 'alert' : 'status');
      panel.append(result);
    }
    if (focused) {
      const control = actions.querySelector(
        '[data-longform-action="' + focused + '"]:not(:disabled)'
      );
      control?.focus({ preventScroll: true });
    }
  }
  async function execute(name) {
    if (!view || busy || !view.isBound()) return;
    const context = view;
    const old = context.run;
    const args = { projectId: context.projectId, id: old.id };
    const current = () =>
      view?.projectId === context.projectId &&
      view.run.id === old.id &&
      context.current() &&
      context.isBound();
    busy = true;
    feedback = '';
    failed = false;
    render();
    try {
      if (name !== 'read') await context.beforeChange();
      if (!current()) return;
      const live = await context.command('longform.get', args, current);
      if (!current()) return;
      if (
        live?.id !== old.id ||
        live?.projectId !== args.projectId ||
        (name === 'cancel' ? !active.has(live.status) : live.status !== old.status)
      )
        throw Error('长篇任务已更新，请刷新后重试。');
      const source = target(live);
      const fingerprint = [name, old.id, live.updatedAt, key(source)].join(':');
      if (!requestIds.has(fingerprint)) requestIds.set(fingerprint, global.crypto.randomUUID());
      const requestId = requestIds.get(fingerprint);
      if (name === 'read') {
        if (!source || key(source) !== key(target(old)))
          throw Error('材料版本已变化，请刷新后阅读。');
        const work = await context.command('project.get', { id: args.projectId }, current);
        if (!current()) return;
        const artifact = await context.openArtifact(source.id, source.sha256);
        if (!current()) return;
        if (artifact?.id !== source.id || artifact?.sha256 !== source.sha256)
          throw Error('当前版本未能打开，请刷新后重试。');
        readVersion = { key: key(source), revision: work.revision };
        return;
      }
      if (name === 'approve' || name === 'adopt') {
        if (source?.action !== name || readVersion?.key !== key(source))
          throw Error('请先阅读当前版本，再执行这一步。');
        await context.command(
          'longform.' + name,
          {
            ...args,
            artifactId: source.id,
            sha256: source.sha256,
            expectedRevision: readVersion.revision
          },
          current
        );
      } else if (name === 'applyPlot' || name === 'discardPlot') {
        const proposal = live.longform?.plotProposal;
        if (!proposal || proposal.id !== old.longform?.plotProposal?.id)
          throw Error('剧情提案已更新，请重新查看。');
        await context.command(
          name === 'applyPlot' ? 'longform.plot.save' : 'longform.plot.discard',
          name === 'applyPlot'
            ? {
                ...args,
                blocks: proposal.payload.blocks,
                atoms: proposal.payload.atoms,
                threadDispositions: proposal.payload.threadDispositions,
                expectedSha256: proposal.sourceSha256,
                expectedProposalId: proposal.id
              }
            : { ...args, expectedProposalId: proposal.id },
          current
        );
      } else if (name === 'sync') {
        const recovery = live.authorEditRecovery;
        if (!recovery?.available) throw Error('手改状态已更新，请重新读取。');
        await context.command(
          'longform.syncAuthorEdits',
          {
            ...args,
            requestId,
            expectedRevision: recovery.expectedRevision,
            documentSha256: recovery.documentSha256
          },
          current
        );
      } else if (name === 'save') {
        await context.command(
          'longform.resume',
          { ...args, requestId, retryLocalSave: true },
          current
        );
      } else {
        await context.command(
          'longform.' + name,
          {
            ...args,
            ...(name === 'cancel' ? { activeOnly: true } : {}),
            ...(name === 'resume' ? { requestId } : {}),
            ...(name === 'continue' ? { requestId, chapters: 1 } : {})
          },
          current
        );
      }
      if (!current()) return;
      if (['approve', 'adopt'].includes(name)) readVersion = null;
      feedback =
        name === 'begin' ? '已提交立项，执行进度会显示在这里。' : '已提交，正在读取最新状态。';
      await context.refresh();
      if (current()) feedback = '';
    } catch (error) {
      if (current()) {
        failed = true;
        feedback = error?.message || '操作未完成，请刷新后重试。';
      }
    } finally {
      busy = false;
      render();
    }
  }
  global.SJLongformAssistant = {
    update(next) {
      const compatible =
        !!view && !!next && view.projectId === next.projectId && view.run.id === next.run.id;
      if (!compatible) {
        readVersion = null;
        feedback = '';
        failed = false;
        requestIds = new Map();
      }
      if (
        compatible &&
        view.run.updatedAt === next.run.updatedAt &&
        view.run.status === next.run.status &&
        key(target(view.run)) === key(target(next.run)) &&
        view.run.longform?.plotProposal?.id === next.run.longform?.plotProposal?.id
      ) {
        view = next;
        return;
      }
      view = next;
      render();
    },
    markRead(artifact, runId, revision) {
      if (!view || view.run.id !== runId || !Number.isSafeInteger(revision)) return;
      const source = target(view.run);
      if (!source || key(artifact) !== key(source)) return;
      readVersion = { key: key(source), revision };
      render();
    },
    render
  };
})(window);
