/* Text node configuration and durable run inspection. Uses the same commands as Agents. */
(function (global) {
  'use strict';
  const LABELS = {
    queued: '等待执行',
    running: '正在生成',
    completed: '已完成',
    failed: '生成失败',
    interrupted: '已中断',
    stale: '来源已变化，结果待复核'
  };
  const ACTIVE = new Set(['queued', 'running']);
  let hooks = {};
  const esc = (s) =>
    String(s ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  const command = (name, args = {}) => hooks.command(name, args);
  function dialog(title) {
    const el = document.createElement('dialog');
    el.className = 'mg-dialog ct-dialog';
    el.innerHTML = `<form><header><h2>${esc(title)}</h2><button type="button" class="mg-close" data-access-view aria-label="关闭">×</button></header><div class="mg-body"></div><p class="mg-feedback" role="status"></p><footer></footer></form>`;
    document.body.append(el);
    el.showModal();
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      el.close();
      el.remove();
    };
    el.querySelector('form').onsubmit = (e) => e.preventDefault();
    el.querySelector('.mg-close').onclick = close;
    el.addEventListener('cancel', (e) => {
      e.preventDefault();
      close();
    });
    return {
      el,
      form: el.querySelector('form'),
      body: el.querySelector('.mg-body'),
      footer: el.querySelector('footer'),
      feedback: el.querySelector('.mg-feedback'),
      close,
      get closed() {
        return closed;
      }
    };
  }
  function button(label, fn, primary = false) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (['关闭', '取消', '在画布查看结果', '重新读取任务'].includes(label))
      b.dataset.accessView = '';
    b.classList.toggle('mg-primary', primary);
    b.onclick = fn;
    return b;
  }
  function error(d, e) {
    d.feedback.textContent =
      typeof assistantPublicError === 'function'
        ? assistantPublicError(e)
        : '操作未完成，请稍后重试。';
    d.feedback.classList.add('mg-error');
  }
  function taskLabel(task) {
    return task.warning?.code === 'canvas_classification_fallback'
      ? '文字已保留，分类未完成'
      : LABELS[task.status] || task.status;
  }
  async function openNode(ctx) {
    const d = dialog('文本节点 · 生成与来源');
    d.body.textContent = '正在读取当前文字模型…';
    try {
      const listing = await command('assistant.providers.list');
      if (d.closed) return d;
      const providers = listing.providers || [],
        node = ctx.node,
        project = ctx.project,
        old = node.textGeneration || {},
        sources = [{ value: '', label: '仅使用节点内容与已连接的上游' }];
      for (const [key, value] of Object.entries(project.documents || {}))
        sources.push({
          value: 'document:' + key,
          label: '作品文档 · ' + (ctx.catalog?.documents?.find((x) => x.key === key)?.title || key),
          source: { kind: 'document', document: key },
          content: typeof value === 'string' ? value : ''
        });
      for (const n of project.canvas?.nodes || [])
        if (n.id !== node.id && ['topic', 'text', 'script', 'prompt'].includes(n.type))
          sources.push({
            value: 'node:' + n.id,
            label: '画布节点 · ' + n.title,
            source: { kind: 'node', nodeId: n.id },
            content: ctx.content?.(n) || n.content || ''
          });
      for (const [index, shot] of (project.shots || []).entries())
        for (const field of ['script', 'prompt'])
          sources.push({
            value: `shot:${shot.id}:${field}`,
            label: `镜头 ${index + 1} · ${field === 'script' ? '剧本' : '提示词'}`,
            source: { kind: 'shot', shotId: shot.id, field },
            content: shot[field] || ''
          });
      const currentSource =
        old.source?.kind === 'document'
          ? 'document:' + old.source.document
          : old.source?.kind === 'node'
            ? 'node:' + old.source.nodeId
            : old.source?.kind === 'shot'
              ? `shot:${old.source.shotId}:${old.source.field}`
              : '';
      if (currentSource && !sources.some((s) => s.value === currentSource))
        sources.push({
          value: currentSource,
          label: '原来源已不存在，请重新选择',
          source: old.source,
          missing: true
        });
      let skillError = '',
        skills = [];
      try {
        skills = (await command('skills.list')).skills.filter((s) =>
          ['text', 'general'].includes(s.kind)
        );
      } catch (e) {
        skillError = e.message || String(e);
      }
      if (d.closed) return d;
      if (
        old.skillId &&
        old.skillVersion &&
        !skills.some((s) => s.id === old.skillId && s.version === old.skillVersion)
      )
        try {
          const pinned = await command('skills.get', {
            id: old.skillId,
            version: old.skillVersion
          });
          skills.unshift({ ...pinned, pinned: true });
        } catch (e) {
          skills.unshift({
            id: old.skillId,
            version: old.skillVersion,
            name: '原创作方法暂不可用，请重新选择',
            missing: true
          });
        }
      if (d.closed) return d;
      const skillKey = (s) => s.id + '|' + s.version;
      const upstream = (project.canvas?.edges || [])
        .filter((e) => e.target === node.id)
        .map((e) => project.canvas.nodes.find((n) => n.id === e.source))
        .filter(Boolean);
      d.body.innerHTML = `<label>文字模型<select name="providerId">${providers.length ? providers.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(p.model)}</option>`).join('') : '<option value="">请先在设置中配置文字模型</option>'}</select></label><label>生成要求<textarea name="instruction" rows="4" placeholder="例如：保留原文事实，拆出人物、场景和逐镜镜头提示词。">${esc(old.instruction || '')}</textarea></label><label>内容来源<select name="source">${sources.map((s) => `<option value="${esc(s.value)}">${esc(s.label)}</option>`).join('')}</select></label><details class="ct-source"><summary>查看实际输入与上游引用</summary><h3>本节点内容</h3><pre>${esc(ctx.content?.(node) || node.content || '（暂无）')}</pre><h3>额外来源</h3><pre class="ct-source-preview"></pre><h3>已连接的上游 · ${upstream.length}</h3>${upstream.length ? upstream.map((n) => `<div class="ct-upstream"><strong>${esc(n.title || n.id)}</strong><small>${esc(n.type)}${n.assetRole ? ' · ' + esc(n.assetRole) : ''}</small><pre>${esc(ctx.content?.(n) || n.content || n.refId || '（暂无内容）')}</pre></div>`).join('') : '<p>尚未连接上游节点。</p>'}</details><label class="mg-check"><input type="checkbox" name="splitOutput" ${old.splitOutput ? 'checked' : ''}>把结果拆为正文、人物、场景、道具和镜头提示词节点</label><p class="mg-cost-note">点击生成会使用所选文字 API。原节点和原稿保留，结果写入右侧新节点；派生图片节点不会自动提交生图任务。关闭此窗口不影响已提交任务。</p>`;
      const provider = d.form.elements.providerId,
        source = d.form.elements.source;
      provider.value = old.providerId || listing.defaultProviderId || providers[0]?.id || '';
      if (!provider.value && providers.length) provider.value = providers[0].id;
      source.value = currentSource;
      d.body.insertAdjacentHTML(
        'beforeend',
        `<section class="ct-skill-config"><label>内置创作方法<select name="skillId"><option value="">使用当前生成要求</option>${skills.map((s) => `<option value="${esc(skillKey(s))}">${esc(s.name)}${s.pinned ? '（已保存版本）' : ''}</option>`).join('')}</select></label>${skillError ? '<p class="mg-error">创作方法暂时无法读取，请稍后重试。</p>' : ''}<p class="vf-hint">选择适合当前作品的创作方法；原文和你填写的生成要求会保留。</p></section>`
      );
      const skillSelect = d.form.elements.skillId;
      skillSelect.value = old.skillId
        ? skillKey({ id: old.skillId, version: old.skillVersion })
        : '';
      const preview = () => {
        const s = sources.find((x) => x.value === source.value);
        d.body.querySelector('.ct-source-preview').textContent = s?.missing
          ? '来源已丢失；请重新选择。'
          : s?.content || '（未选择额外来源）';
      };
      source.onchange = preview;
      preview();
      let busy = false,
        requestId = global.crypto.randomUUID();
      const save = async (run) => {
        if (busy) return;
        if (run && !provider.value) {
          d.feedback.textContent = '请先配置文字模型，再生成文本。当前节点内容已保留。';
          d.feedback.classList.add('mg-error');
          return;
        }
        busy = true;
        d.footer.querySelectorAll('button').forEach((b) => (b.disabled = true));
        d.feedback.classList.remove('mg-error');
        try {
          const s = sources.find((x) => x.value === source.value);
          if (s?.missing) throw new Error('原来源已不存在，请重新选择。');
          const config = {
            instruction: d.form.elements.instruction.value,
            splitOutput: d.form.elements.splitOutput.checked
          };
          if (provider.value) config.providerId = provider.value;
          if (s?.source) config.source = s.source;
          const skill = skills.find((s) => skillKey(s) === skillSelect.value);
          if (skill?.missing) throw new Error('原创作方法暂不可用，请重新选择。');
          if (skill) {
            config.skillId = skill.id;
            config.skillVersion = skill.version;
            config.skillMode = old.skillMode || 'references';
          }
          await ctx.onSave(config);
          if (run) {
            if (!provider.value) throw new Error('请先在设置中添加文字模型 API。');
            const latest = ctx.getProject();
            const task = await command('canvas.node.run', {
              projectId: project.id,
              nodeId: node.id,
              expectedRevision: latest.revision,
              requestId,
              providerId: provider.value
            });
            ctx.onTask?.(task);
            d.close();
            await openTask(project.id, task.id, ctx.onSelectOutput);
          } else d.feedback.textContent = '节点参数已保存，刷新后仍会保留。';
        } catch (e) {
          error(d, e);
        } finally {
          busy = false;
          if (!d.closed) d.footer.querySelectorAll('button').forEach((b) => (b.disabled = false));
        }
      };
      if (!providers.length) {
        d.feedback.textContent = '还没有文字模型。可以先保存节点参数，或去模型设置添加后返回。';
        const configure = button('去模型设置', () => {
          d.close();
          document.querySelector('[data-route="settings"]')?.click();
        });
        d.footer.append(configure);
      }
      d.footer.append(
        button('关闭', d.close),
        button('保存参数', () => save(false)),
        button('生成文本', () => save(true), true)
      );
      d.form.onsubmit = (e) => {
        e.preventDefault();
        void save(false);
      };
    } catch (e) {
      d.body.textContent = '无法读取文字模型配置。';
      error(d, e);
    }
    return d;
  }
  async function openTask(projectId, runId, onSelectOutput) {
    const d = dialog('文本生成任务');
    let timer;
    const refresh = async () => {
      if (d.closed) return;
      try {
        const t = await command('canvas.run.get', { projectId, runId });
        if (d.closed) return;
        d.body.innerHTML = `<p class="ct-task-status">${esc(taskLabel(t))}</p><dl><dt>任务</dt><dd>${esc(t.id)}</dd><dt>执行模型</dt><dd>${esc(t.model || '待执行')}</dd><dt>来源版本</dt><dd>${esc(t.sourceRevision ?? '—')}</dd><dt>结果节点</dt><dd>${(t.outputNodeIds || []).length} 个</dd></dl>${t.error ? `<p class="mg-error">${esc(t.error.message || t.error)}</p>` : ''}${t.warning ? `<p class="ct-task-warning" role="status">${esc(t.warning.message || t.warning)}</p>` : ''}${t.resultText ? `<details open><summary>生成结果</summary><pre>${esc(t.resultText)}</pre></details>` : ''}${t.status === 'stale' ? '<p>生成期间来源发生变化；请核对来源后再使用结果。</p>' : ''}`;
        d.footer.innerHTML = '';
        d.footer.append(button('关闭', d.close));
        if ((t.outputNodeIds || []).length && onSelectOutput)
          d.footer.append(
            button(
              '在画布查看结果',
              () => {
                d.close();
                onSelectOutput(t.outputNodeIds);
              },
              true
            )
          );
        if (ACTIVE.has(t.status)) timer = setTimeout(refresh, 1400);
      } catch (e) {
        error(d, e);
        d.footer.innerHTML = '';
        d.footer.append(button('重新读取任务', refresh), button('关闭', d.close));
      }
    };
    const close = d.close;
    d.close = () => {
      clearTimeout(timer);
      close();
    };
    d.el.querySelector('.mg-close').onclick = d.close;
    await refresh();
    return d;
  }
  function watch(projectId, callback) {
    let stopped = false,
      timer;
    const poll = async () => {
      try {
        const r = await command('canvas.run.list', { projectId });
        if (!stopped) await callback(Array.isArray(r) ? r : r.runs || r.tasks || []);
      } catch (e) {
        if (!stopped) hooks.onError?.(e);
      } finally {
        if (!stopped) timer = setTimeout(poll, 1800);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
  async function openAsset(ctx) {
    const asset = ctx.project.assets.find((a) => a.id === ctx.node.refId);
    if (!asset || !['image', 'audio'].includes(asset.type))
      throw new Error('请先为节点关联本作品的图片或音频产物。');
    const d = dialog('存入项目资产库'),
      categories =
        asset.type === 'audio'
          ? [['voice', '音色']]
          : [
              ['character', '角色'],
              ['scene', '场景'],
              ['object', '道具']
            ];
    d.body.innerHTML = `<p>复用当前素材，不会重复拷贝文件。资产仅在本作品内共享。</p><label>资产分类<select name="category">${categories.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label><label>资产名称<input name="name" maxlength="120" value="${esc(asset.library?.name || ctx.node.title || asset.name || '')}"></label><p>原素材：${esc(asset.name || asset.id)}</p>`;
    if (categories.some(([v]) => v === asset.library?.category))
      d.form.elements.category.value = asset.library.category;
    d.footer.append(
      button('取消', d.close),
      button(
        '存入项目资产库',
        async () => {
          if (d.busy) return;
          d.busy = true;
          try {
            const name = d.form.elements.name.value.trim();
            if (!name) throw new Error('请填写资产名称。');
            const p = await command('canvas.node.saveAsset', {
              projectId: ctx.project.id,
              expectedRevision: ctx.project.revision,
              nodeId: ctx.node.id,
              category: d.form.elements.category.value,
              name
            });
            await ctx.onSaved?.(p);
            d.close();
          } catch (e) {
            error(d, e);
          } finally {
            d.busy = false;
          }
        },
        true
      )
    );
    return d;
  }
  async function openVoice(ctx) {
    const c = ctx.project.characters.find((c) => c.id === ctx.characterId);
    if (!c) throw new Error('角色已不存在，请刷新作品。');
    const d = dialog('角色音色 · ' + c.name),
      assets = ctx.project.assets.filter((a) => a.type === 'audio');
    d.body.innerHTML = `<p>形象与声音使用同一角色卡复用。选择本作品已有音频，或导入新的 wav / mp3 / m4a。</p><label>已有音色<select name="assetId"><option value="">选择音频资产</option>${assets.map((a) => `<option value="${esc(a.id)}">${esc(a.library?.name || a.name || a.id)}</option>`).join('')}</select></label><div class="ct-voice-preview"></div><p class="ct-voice-current">当前绑定：${esc(assets.find((a) => a.id === c.voiceAssetId)?.library?.name || assets.find((a) => a.id === c.voiceAssetId)?.name || '未绑定')}</p>${global.studio?.importCharacterVoice ? '' : '<label>新音频完整本地路径<input name="path" placeholder="例如 E:/素材/角色声音.wav"></label>'}`;
    d.form.elements.assetId.value = c.voiceAssetId || '';
    const preview = () => {
      const a = assets.find((a) => a.id === d.form.elements.assetId.value);
      d.body.querySelector('.ct-voice-preview').innerHTML = a
        ? `<audio controls src="${esc(hooks.assetUrl(a.id, ctx.project.id))}"></audio>`
        : '';
    };
    d.form.elements.assetId.onchange = preview;
    preview();
    async function save(fn) {
      if (d.busy) return;
      d.busy = true;
      d.footer.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        const p = await fn();
        if (p) {
          await ctx.onSaved?.(p);
          d.close();
        }
      } catch (e) {
        error(d, e);
      } finally {
        d.busy = false;
        if (!d.closed) d.footer.querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    }
    d.footer.append(
      button('关闭', d.close),
      button('上传并绑定', () =>
        save(async () => {
          if (global.studio?.importCharacterVoice) {
            const r = await global.studio.importCharacterVoice(
              ctx.project.id,
              ctx.project.revision,
              c.id
            );
            if (r.cancelled) return;
            if (r.error || r.ok === false) throw new Error(r.error?.message || '导入音色失败');
            return r.project || r.result;
          }
          const path = d.form.elements.path.value.trim();
          if (!/\.(wav|mp3|m4a)$/i.test(path)) throw new Error('请选择 wav、mp3 或 m4a 音频。');
          return command('character.voice.import', {
            projectId: ctx.project.id,
            expectedRevision: ctx.project.revision,
            characterId: c.id,
            sourcePath: path
          });
        })
      ),
      button(
        '绑定所选音色',
        () =>
          save(() => {
            const assetId = d.form.elements.assetId.value;
            if (!assetId) throw new Error('请先选择音频资产。');
            return command('character.voice.bind', {
              projectId: ctx.project.id,
              expectedRevision: ctx.project.revision,
              characterId: c.id,
              assetId
            });
          }),
        true
      )
    );
    if (c.voiceAssetId)
      d.footer.append(
        button('解除音色绑定', () =>
          save(() =>
            command('character.voice.bind', {
              projectId: ctx.project.id,
              expectedRevision: ctx.project.revision,
              characterId: c.id,
              assetId: null
            })
          )
        )
      );
    return d;
  }
  global.SJCanvasTools = {
    configure: (options) => {
      hooks = { ...hooks, ...options };
    },
    openNode,
    openTask,
    openAsset,
    openVoice,
    watch,
    taskLabel,
    isActive: (task) => ACTIVE.has(task?.status)
  };
})(window);
