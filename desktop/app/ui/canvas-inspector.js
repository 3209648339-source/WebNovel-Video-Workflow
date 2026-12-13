/* Canvas node editing. Drafts stay local until the caller saves them. */
(function (global) {
  'use strict';
  const LABELS = {
    topic: '扫榜与选题',
    text: '文本资料',
    script: '剧本',
    storyboard: '文字分镜',
    prompt: '生成提示词',
    image: '图像',
    video: '视频',
    audio: '配音',
    reference_audio: '参考音频',
    asset: '素材卡',
    final: '成片',
    group: '分组'
  };
  const MODES = {
    'text-to-image': '文字生图',
    'image-to-image': '参考图生图',
    external: '外接 Agent'
  };
  const ROLES = {
    reference_image: '通用参考图',
    first_frame: '首帧',
    last_frame: '尾帧',
    character: '人物',
    scene: '场景',
    object: '道具',
    reference_video: '视频参考',
    reference_audio: '音频参考'
  };
  const TEXT_TYPES = ['topic', 'text', 'script', 'prompt'];
  let hooks = {},
    providersCache = null;
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const list = (result, key) => (Array.isArray(result) ? result : result?.[key] || []);
  const nodeText = (ctx, node) => ctx.documentContent?.(node) ?? node.content ?? '';
  function el(tag, className, text) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text !== undefined) item.textContent = text;
    return item;
  }
  function button(label, fn, primary = false) {
    const b = el('button', primary ? 'ci-primary' : '', label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function options(select, items, value) {
    select.replaceChildren();
    for (const item of items) {
      const pair = typeof item === 'string' ? [item, item] : item,
        o = el('option', '', pair[1]);
      o.value = pair[0];
      select.append(o);
    }
    if (value !== undefined) select.value = value;
  }
  function rolesFor(asset) {
    return ['reference_image', 'first_frame', 'last_frame', 'character', 'scene', 'object'];
  }
  function linked(ctx, node) {
    return (
      TEXT_TYPES.includes(node.type) &&
      Boolean(node.refId) &&
      Object.hasOwn(ctx.project?.documents || {}, node.refId)
    );
  }
  async function providerData() {
    if (!hooks.command) throw new Error('模型列表未连接；可先保存内容，再打开完整生成参数。');
    if (providersCache && Date.now() - providersCache.time < 5000) return providersCache.value;
    const [catalog, listing] = await Promise.all([
      hooks.command('generation.providers.catalog', {}),
      hooks.command('generation.providers.list', {})
    ]);
    const value = { presets: list(catalog, 'providers'), providers: list(listing, 'providers') };
    providersCache = { time: Date.now(), value };
    return value;
  }
  function referenceInputs(ctx, node) {
    const refs = clone(node.generation?.references || []),
      canvas = ctx.canvas || ctx.project.canvas || {};
    for (const edge of canvas.edges || []) {
      if (edge.target !== node.id) continue;
      const source = (canvas.nodes || []).find((n) => n.id === edge.source),
        asset = (ctx.project.assets || []).find((a) => a.id === source?.refId);
      if (!asset || asset.type !== 'image' || refs.some((r) => r.assetId === asset.id)) continue;
      refs.push({ assetId: asset.id, role: source.assetRole || rolesFor(asset)[0] });
    }
    return refs;
  }
  function editor(container, initial, { modal = false, onClose, onReplace } = {}) {
    let ctx = initial,
      pendingCtx = null,
      node = clone(ctx.node),
      disposed = false,
      changed = false,
      busy = false,
      mediaInfo = null,
      providerRows = [],
      presets = [],
      refs = referenceInputs(ctx, node),
      loadingEpoch = 0,
      modeInitialized = Boolean(node.generation?.mode);
    container.classList.add('sj-canvas-inspector');
    const form = el('form', 'ci-form'),
      heading = el('div', 'ci-heading'),
      label = el('h3', '', LABELS[node.type] || node.type),
      state = el('span', 'ci-state', ctx.savedNotice ? '已保存' : '');
    heading.append(label, state);
    form.append(heading);
    const feedback = el('p', 'ci-feedback', ctx.savedNotice || '');
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    const fields = {};
    const recovery = global.SJEditorRecovery?.bind({
      kind: 'canvas-node', projectId: ctx.project.id, slot: node.id + (modal ? ':modal' : '')
    });
    let recoveryBasis = ctx.project.revision,
      recoveryRaw = null,
      recoveryBlocked = false;
    function field(title, name, tag = 'input', value = '', items) {
      const l = el('label', 'ci-field'),
        caption = el('span', '', title),
        input = el(tag);
      input.name = name;
      if (tag === 'select') options(input, items || [], value);
      else input.value = value ?? '';
      if (tag === 'textarea') {
        input.rows = modal ? 9 : 4;
        input.maxLength = 200000;
      } else if (tag === 'input') input.maxLength = 300;
      l.append(caption, input);
      form.append(l);
      fields[name] = input;
      return input;
    }
    const name = field('节点名称', 'title', 'input', node.title || LABELS[node.type]);
    name.required = true;
    const isLinked = linked(ctx, node),
      media = node.type === 'image',
      isText = TEXT_TYPES.includes(node.type),
      hasPrompt = media || isText || ['audio', 'storyboard', 'group'].includes(node.type);
    let prompt;
    if (hasPrompt) {
      prompt = field(
        media
          ? '画面提示词'
          : node.type === 'audio'
            ? '配音台词'
            : isLinked
              ? '来源文稿（只读）'
              : '内容',
        'content',
        'textarea',
        media ? node.generation?.prompt || nodeText(ctx, node) : nodeText(ctx, node)
      );
      prompt.readOnly = isLinked;
      prompt.placeholder = media
        ? '描述画面内容、动作和镜头；留空可在生成窗口采用上游文本。'
        : '填写此节点的内容';
      if (!modal && !isLinked) form.append(button('放大编辑提示词', () => openPrompt()));
    }
    if (isLinked) {
      const hint = el('p', 'ci-hint', '此节点关联作品文稿；原文在来源环节编辑。');
      form.append(hint);
      if (ctx.onOpenSource) form.append(button('打开来源文稿', () => ctx.onOpenSource(node)));
    }
    if (isText) {
      const instruction = field(
        '文字生成要求',
        'instruction',
        'textarea',
        node.textGeneration?.instruction || ''
      );
      instruction.rows = 3;
      instruction.placeholder = '例如：按上游内容拆分逐镜提示词。';
      form.append(
        el('p', 'ci-hint', '模型、来源和技能在“文字模型与生成”窗口中选择；保存当前内容后继续。')
      );
    }
    if (media) {
      const presetsBar = el('div', 'ci-prompt-presets');
      for (const [title, values] of [
        ['风格', ['不限', '写实摄影', '电影质感', '国风插画', '漫画风格']],
        ['镜头', ['不限', '近景', '中景', '全景', '俯拍', '低机位']],
        ['色调', ['不限', '自然光', '暖色调', '冷色调', '柔和低饱和']]
      ]) {
        const select = el('select');
        select.setAttribute('aria-label', title + '提示词');
        options(select, values);
        select.addEventListener('change', () => {
          if (select.value === '不限') return;
          insertPrompt(`${title}：${select.value}。`);
          select.value = '不限';
        });
        const l = el('label', '', title);
        l.append(select);
        presetsBar.append(l);
      }
      form.append(presetsBar, el('p', 'ci-hint', '风格、镜头和色调会写入上方实际提示词。'));
      field('服务商连接', 'providerId', 'select', node.generation?.providerId || '', [
        ['', '跟随默认模型']
      ]);
      fields.providerId.disabled = true;
      field('本节点模型 ID（留空跟随默认）', 'model', 'input', node.generation?.model || '');
      const modelList = el('datalist');
      modelList.id = 'ci-models-' + global.crypto.randomUUID();
      fields.model.setAttribute('list', modelList.id);
      fields.model.spellcheck = false;
      form.append(modelList);
      const modelsButton = button('读取此服务商的模型', async () => {
        const selected =
          providerRows.find((p) => p.id === fields.providerId.value) ||
          providerRows.find((p) => p.isDefault);
        if (!selected) return showError('请先选择服务商连接。');
        const selection = fields.providerId.value;
        modelsButton.disabled = true;
        try {
          const result = await hooks.command('generation.providers.models', {
            providerId: selected.id
          });
          if (disposed || fields.providerId.value !== selection) return;
          options(
            modelList,
            list(result, 'models').map((m) => [m.id || m, m.name || m.id || m])
          );
          mediaInfo.textContent = result.message || '请选择此连接已开通的型号；无需重新填写 API。';
        } catch (e) {
          if (!disposed && fields.providerId.value === selection) showError(e.message);
        } finally {
          if (!disposed) modelsButton.disabled = false;
        }
      });
      form.append(
        modelsButton,
        el(
          'p',
          'ci-hint',
          '同一服务商连接可重复使用。本节点选型只影响下一次生成，已开始的任务保持原型号。'
        )
      );
      function syncModelOptions(reset) {
        const selected =
          providerRows.find((p) => p.id === fields.providerId.value) ||
          providerRows.find((p) => p.isDefault);
        if (reset) fields.model.value = '';
        fields.model.placeholder = selected?.model || '填写当前服务商已开通的模型 ID';
        options(
          modelList,
          (presets.find((p) => p.id === selected?.vendorId)?.models || []).map((m) => [
            m.id,
            m.name || m.id
          ])
        );
      }

      field(
        '生成方式',
        'mode',
        'select',
        node.generation?.mode || 'text-to-image',
        Object.entries(MODES).filter(([k]) =>
          ['text-to-image', 'image-to-image', 'external'].includes(k)
        )
      );
      {
        field('尺寸 / 分辨率', 'size', 'select', node.generation?.size || '2K', [
          '1K',
          '2K',
          '4K',
          '1024x1024',
          '1440x2560',
          '2560x1440'
        ]);
        form.append(el('p', 'ci-hint', '每个生成任务输出 1 张图片；可用尺寸依所选型号而定。'));
      }
      field('画面比例', 'aspectRatio', 'select', node.generation?.aspectRatio || '9:16', [
        '9:16',
        '16:9',
        '1:1',
        '4:3',
        '3:4',
        '21:9',
        ['adaptive', '自适应 / 以参考图为准']
      ]);
      mediaInfo = el('p', 'ci-hint');
      form.append(mediaInfo);
      const refHeader = el('div', 'ci-section-head');
      refHeader.append(
        el('h4', '', '参考素材 · 顺序与用途'),
        button('+ 添加参考', () => {
          if (refs.length >= 32) return showError('参考素材最多 32 项；各模型上限在生成时核验。');
          refs.push({ assetId: '', role: 'reference_image' });
          renderRefs();
          mark();
        })
      );
      form.append(refHeader);
      const refBox = el('div', 'ci-references');
      form.append(refBox);
      const insert = el('select', 'ci-mention');
      insert.setAttribute('aria-label', '插入参考资产提示词');
      options(insert, [
        ['', '@ 插入本作品参考资产'],
        ...(ctx.project.assets || [])
          .filter((a) => a.type === 'image')
          .map((a) => [a.id, a.library?.name || a.name || a.id])
      ]);
      insert.onchange = () => {
        const asset = (ctx.project.assets || []).find((a) => a.id === insert.value);
        if (!asset) return;
        let index = refs.findIndex((r) => r.assetId === asset.id);
        if (index < 0) {
          refs.push({ assetId: asset.id, role: rolesFor(asset)[0] });
          index = refs.length - 1;
          renderRefs();
        }
        insertPrompt(
          `@${asset.library?.name || asset.name || asset.id}（${ROLES[refs[index].role]}${index + 1}）`
        );
        insert.value = '';
      };
      form.append(insert);
      function renderRefs() {
        refBox.replaceChildren();
        if (!refs.length) {
          refBox.append(el('p', 'ci-hint', '可从上游连入参考图片，也可在这里选择本作品素材。'));
          return;
        }
        refs.forEach((reference, index) => {
          const row = el('div', 'ci-reference');
          row.dataset.index = String(index);
          const number = el('strong', 'ci-reference-number', String(index + 1)),
            assetSelect = el('select', 'ci-ref-asset'),
            role = el('select', 'ci-ref-role');
          assetSelect.setAttribute('aria-label', `参考素材 ${index + 1}`);
          role.setAttribute('aria-label', `参考用途 ${index + 1}`);
          const candidates = (ctx.project.assets || []).filter((a) => a.type === 'image');
          options(
            assetSelect,
            [
              ['', '请选择本作品素材'],
              ...candidates.map((a) => [a.id, (a.library?.name || a.name || a.id) + ' · ' + a.type])
            ],
            reference.assetId
          );
          if (reference.assetId && !candidates.some((a) => a.id === reference.assetId)) {
            const missing = el('option', '', '原素材不可用于当前节点，请重新选择');
            missing.value = reference.assetId;
            assetSelect.append(missing);
            assetSelect.value = reference.assetId;
          }
          const asset = candidates.find((a) => a.id === reference.assetId);
          options(
            role,
            rolesFor(asset).map((k) => [k, ROLES[k]]),
            reference.role
          );
          if (!role.value) role.value = rolesFor(asset)[0];
          assetSelect.onchange = () => {
            reference.assetId = assetSelect.value;
            reference.role = rolesFor(candidates.find((a) => a.id === assetSelect.value))[0];
            renderRefs();
            mark();
          };
          role.onchange = () => {
            reference.role = role.value;
            mark();
          };
          const up = button('↑', () => {
              [refs[index - 1], refs[index]] = [refs[index], refs[index - 1]];
              renderRefs();
              mark();
            }),
            down = button('↓', () => {
              [refs[index], refs[index + 1]] = [refs[index + 1], refs[index]];
              renderRefs();
              mark();
            }),
            remove = button('移除', () => {
              refs.splice(index, 1);
              renderRefs();
              mark();
            });
          up.disabled = index === 0;
          down.disabled = index === refs.length - 1;
          up.setAttribute('aria-label', `上移参考 ${index + 1}`);
          down.setAttribute('aria-label', `下移参考 ${index + 1}`);
          remove.setAttribute('aria-label', `移除参考 ${index + 1}`);
          row.append(number, assetSelect, role, up, down, remove);
          refBox.append(row);
        });
      }
      renderRefs();
      const epoch = ++loadingEpoch;
      providerData()
        .then((result) => {
          if (disposed || epoch !== loadingEpoch) return;
          providerRows = result.providers.filter((p) => p.kind === node.type);
          presets = result.presets;
          const value = fields.providerId.value || node.generation?.providerId || '';
          options(
            fields.providerId,
            [
              ['', '跟随默认模型'],
              ...providerRows.map((p) => [p.id, `${p.name} · ${p.model || '工作流'}`])
            ],
            value
          );
          if (value && !providerRows.some((p) => p.id === value)) {
            const unavailable = el('option', '', '原配置已不可用，请重新选择');
            unavailable.value = value;
            fields.providerId.append(unavailable);
            fields.providerId.value = value;
          }
          fields.providerId.disabled = false;
          syncModelOptions(false);
          syncParameters(false);
        })
        .catch((error) => {
          if (!disposed) mediaInfo.textContent = error.message;
        });
      fields.providerId.addEventListener('change', () => {
        syncModelOptions(true);
        syncParameters(true);
      });
      fields.model.addEventListener('change', () => syncParameters(true));
      fields.mode.addEventListener('change', () => {
        modeInitialized = true;
        syncParameters(false);
      });
    }
    const boundTypes = ['image', 'audio', 'reference_audio', 'asset', 'storyboard'];
    let preview;
    if (boundTypes.includes(node.type)) {
      const assets = ctx.project.assets || [],
        candidates =
          node.type === 'storyboard'
            ? ctx.project.shots || []
            : assets.filter((a) =>
                node.type === 'asset'
                  ? a.type === 'image'
                  : a.type ===
                    (node.type === 'reference_audio'
                      ? 'audio'
                      : node.type === 'final'
                        ? 'video'
                        : node.type)
              );
      const voiceName = (a) => {
        const owners = (ctx.project.characters || [])
          .filter((c) => (c.voiceAssetId || c.voice?.assetId) === a.id)
          .map((c) => c.name);
        return (
          (a.library?.name || a.name || a.title || a.id) +
          (owners.length ? ' · ' + owners.join('/') + ' 的音色' : '')
        );
      };
      const ref = field(
        node.type === 'storyboard'
          ? '关联图文分镜'
          : node.type === 'reference_audio'
            ? '参考音频 / 已登记音色'
            : '关联本作品素材',
        'refId',
        'select',
        node.refId || '',
        [['', '暂不关联'], ...candidates.map((a) => [a.id, voiceName(a)])]
      );
      if (node.refId && !candidates.some((a) => a.id === node.refId)) {
        const missing = el('option', '', '原关联已不可用，请重新选择');
        missing.value = node.refId;
        ref.append(missing);
        ref.value = node.refId;
      }
      if (['image', 'asset', 'reference_audio', 'audio'].includes(node.type)) {
        const asset = candidates.find((a) => a.id === ref.value),
          roles =
            node.type === 'reference_audio' || node.type === 'audio'
              ? ['reference_audio']
              : node.type === 'asset'
                ? rolesFor(asset)
                : rolesFor({ type: 'image' });
        const role = field(
          '连接下游时的素材用途',
          'assetRole',
          'select',
          node.assetRole || roles[0],
          roles.map((r) => [r, ROLES[r]])
        );
        const roleState = () => {
          const choices =
            node.type === 'asset' ? rolesFor(candidates.find((a) => a.id === ref.value)) : roles;
          if (node.type === 'asset' && !ref.value) {
            options(role, [['', '请先选择素材']], '');
            role.disabled = true;
          } else {
            role.disabled = false;
            options(
              role,
              choices.map((r) => [r, ROLES[r]]),
              choices.includes(role.value) ? role.value : choices[0]
            );
          }
        };
        roleState();
        ref.addEventListener('change', roleState);
      }
      preview = el('div', 'ci-preview');
      form.append(preview);
      ref.addEventListener('change', paintPreview);
      paintPreview();
      if (['audio', 'reference_audio'].includes(node.type))
        form.append(
          el(
            'p',
            'ci-hint',
            node.type === 'audio'
              ? '填写台词并关联已有配音音频。可关联已有音频。'
              : '用于保存作品参考音频。请先在素材中导入本地 wav / mp3 / m4a，再在这里选择。'
          )
        );
      function paintPreview() {
        if (!preview) return;
        const current = candidates.find((a) => a.id === ref.value);
        preview.replaceChildren();
        if (!current) return;
        if (node.type === 'storyboard') {
          preview.append(
            el('p', 'ci-hint', current.script || current.prompt || current.title || '')
          );
          return;
        }
        const url =
          ctx.assetUrl?.(current.id, ctx.project.id) ||
          hooks.assetUrl?.(current.id, ctx.project.id);
        if (!url) return;
        const player = el(
          current.type === 'image' ? 'img' : current.type === 'audio' ? 'audio' : 'video'
        );
        if (current.type === 'image') player.alt = current.name || '素材预览';
        else {
          player.controls = true;
          player.preload = 'metadata';
          player.setAttribute('playsinline', '');
        }
        player.src = url;
        preview.append(player);
      }
    }
    if (node.type === 'group') {
      const ids = new Set(node.memberIds || []),
        members = (ctx.canvas?.nodes || ctx.project.canvas?.nodes || []).filter((n) =>
          ids.has(n.id)
        );
      form.append(
        el(
          'p',
          'ci-hint',
          members.length
            ? '包含：' + members.map((n) => n.title || LABELS[n.type]).join('、')
            : '先在画布框选多个节点，再点“分组”建立成员。'
        )
      );
    }
    const actions = el('div', 'ci-actions');
    const save = button(modal ? '保存节点' : '保存参数', () => void saveDraft(), true);
    actions.append(save);
    if (ctx.onGenerate && (media || isText))
      actions.append(
        button(isText ? '文字模型与生成' : '完整参数 / 生成', async () => {
          try {
            if (await saveDraft()) await ctx.onGenerate(node.id);
          } catch (error) {
            if (!disposed) showError(error.message || String(error));
            else hooks.onError?.(error);
          }
        })
      );
    if (modal) actions.prepend(button('取消', () => discardDraft() && onClose?.()));
    else
      actions.append(
        button('放弃未保存修改', () => {
          if (busy || !discardDraft()) return;
          onReplace?.(pendingCtx || ctx);
        })
      );
    form.append(feedback, actions);
    container.replaceChildren(form);
    const draftFields = ['title', 'content', 'instruction', 'model'];
    if (recovery) {
      try {
        const restored = recovery.read();
        if (restored) {
          if (restored.basis !== recoveryBasis || !restored.data) {
            recoveryBlocked = true;
            showError('保留了旧版本的节点草稿，当前节点未被覆盖。');
          } else {
            for (const key of draftFields)
              if (fields[key] && !fields[key].readOnly && typeof restored.data[key] === 'string')
                fields[key].value = restored.data[key];
            changed = true;
            recoveryRaw = restored.raw;
            state.textContent = '本机草稿';
            feedback.textContent = '已恢复节点草稿，请核对后保存。';
          }
        }
      } catch (error) {
        recoveryBlocked = true;
        showError(error.message);
      }
    }
    form.addEventListener('input', mark);
    form.addEventListener('change', mark);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void saveDraft();
    });
    form.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        void saveDraft();
      }
      if (modal && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busy && discardDraft()) onClose?.();
      }
    });
    function mark() {
      changed = true;
      state.textContent = '未保存';
      feedback.textContent = '';
      if (!recovery || recoveryBlocked) return;
      try {
        const data = {};
        for (const key of draftFields)
          if (fields[key] && !fields[key].readOnly) data[key] = fields[key].value;
        recoveryRaw = recovery.save(recoveryBasis, data);
      } catch (error) {
        showError(error.message);
      }
    }
    function discardDraft() {
      if (!recoveryRaw) return true;
      try {
        recovery.clear(recoveryRaw);
        recoveryRaw = null;
        return true;
      } catch (error) {
        showError(error.message);
        return false;
      }
    }
    function showError(message) {
      feedback.textContent = message;
      feedback.classList.add('ci-error');
    }
    function insertPrompt(value) {
      if (!prompt || prompt.readOnly) return;
      const start = prompt.selectionStart ?? prompt.value.length,
        end = prompt.selectionEnd ?? start,
        separator = start > 0 && !/\s$/.test(prompt.value.slice(0, start)) ? ' ' : '';
      prompt.setRangeText(separator + value, start, end, 'end');
      prompt.focus();
      mark();
    }
    function currentPreset() {
      const base =
          providerRows.find((p) => p.id === fields.providerId?.value) ||
          providerRows.find((p) => p.isDefault),
        provider = base ? { ...base, model: fields.model?.value.trim() || base.model } : null,
        preset = provider?.creditModel ? provider : presets.find((p) => p.id === provider?.vendorId),
        model = preset?.models?.find((m) => m.id === provider?.model),
        workflow = preset?.workflows?.find((w) => w.id === provider?.workflowId);
      return {
        provider,
        preset: preset
          ? {
              ...preset,
              ...model,
              modes: workflow?.modes || model?.modes || preset.modes,
              defaultOptions: { ...preset.defaultOptions, ...model?.defaultOptions }
            }
          : null
      };
    }
    function syncParameters(reset) {
      if (!media) return;
      const { provider, preset } = currentPreset();
      if (!preset) {
        mediaInfo.textContent = provider
          ? '当前配置按完整生成窗口校验。'
          : '请在设置中配置模型，或在生成窗口使用外接 Agent。';
        return;
      }
      const inferred = refs.length ? 'image-to-image' : null;
      const mode = !modeInitialized && inferred ? inferred : fields.mode.value,
        supported = preset.modes || [];
      modeInitialized = true;
      options(
        fields.mode,
        [...supported.map((m) => [m, MODES[m] || m]), ['external', MODES.external]],
        supported.includes(mode) || mode === 'external' ? mode : supported[0]
      );
      const defaults = preset.defaultOptions || {};
      {
        const base = preset.imageSizing || {},
          matching = base.modelDefaults?.find((d) =>
            new RegExp(d.match, 'i').test(provider?.model || '')
          ),
          sizing = { ...base, ...matching },
          sizes = [
            ...new Set([
              ...(sizing.tiers || []),
              ...(sizing.nativeSizes || []),
              ...(!sizing.tiers?.length && !sizing.nativeSizes?.length
                ? ['1K', '2K', '4K', '1024x1024', '1440x2560', '2560x1440']
                : [])
            ])
          ];
        const current = fields.size.value;
        options(
          fields.size,
          sizes.map((s) => [s, s]),
          !reset && node.generation?.size && sizes.includes(current)
            ? current
            : sizing.defaultSize || defaults.size || sizes[0]
        );
        fields.size.closest('label').hidden = Boolean(
          sizing.ratioOnly || sizing.referenceSizingOnly
        );
        fields.aspectRatio.closest('label').hidden = Boolean(
          sizing.referenceSizingOnly || preset.protocol === 'openai-image'
        );
        if (reset || !node.generation?.aspectRatio) {
          fields.aspectRatio.value =
            sizing.defaultAspectRatio || defaults.aspectRatio || 'adaptive';
        }
        mediaInfo.textContent = sizing.note || '可用参数在完整生成窗口按当前型号核验。';
      }
      if (reset) {
        delete node.generation?.operation;
        delete node.generation?.subjects;
        mark();
      }
    }
    function read() {
      if (!name.value.trim()) throw new Error('请填写节点名称。');
      const updated = clone(node);
      updated.title = name.value.trim();
      if (prompt && !isLinked) updated.content = prompt.value;
      if (media) {
        if (refs.length > 32) throw new Error('参考素材不能超过 32 项。');
        const selectedRefs = refs.map((r) => {
          const a = (ctx.project.assets || []).find((a) => a.id === r.assetId);
          if (!a) throw new Error('请选择参考素材，或移除不可用的参考行。');
          if (node.type === 'image' && a.type !== 'image')
            throw new Error('图像生成仅使用图片参考，请移除非图片参考。');
          if (!rolesFor(a).includes(r.role)) throw new Error('参考素材用途与素材类型不匹配。');
          return { ...r };
        });
        if (new Set(selectedRefs.map((r) => r.assetId + '|' + r.role)).size !== selectedRefs.length)
          throw new Error('同一素材的同一用途不应重复添加。');
        const cfg = {
          ...(updated.generation || {}),
          kind: node.type,
          prompt: prompt.value,
          mode: fields.mode.value || node.generation?.mode || 'text-to-image',
          source: fields.mode.value === 'external' ? 'external' : 'provider',
          references: selectedRefs,
          aspectRatio: fields.aspectRatio.value || 'adaptive'
        };
        if (fields.providerId.value) cfg.providerId = fields.providerId.value;
        else delete cfg.providerId;
        if (fields.model.value.trim()) cfg.model = fields.model.value.trim();
        else delete cfg.model;
        cfg.size = fields.size.value || node.generation?.size || '2K';
        updated.generation = cfg;
      }
      if (isText) {
        updated.textGeneration = {
          ...(updated.textGeneration || {}),
          instruction: fields.instruction.value,
          splitOutput: updated.textGeneration?.splitOutput ?? false
        };
      }
      if (fields.refId) {
        if (fields.refId.value) updated.refId = fields.refId.value;
        else delete updated.refId;
      }
      if (fields.assetRole) {
        if (fields.assetRole.value && (node.type !== 'asset' || updated.refId))
          updated.assetRole = fields.assetRole.value;
        else delete updated.assetRole;
      }
      return updated;
    }
    async function saveDraft() {
      if (disposed || busy) return false;
      busy = true;
      const buttons = [...actions.querySelectorAll('button')];
      buttons.forEach((b) => (b.disabled = true));
      try {
        const updated = read(), submittedRaw = recoveryRaw;
        feedback.classList.remove('ci-error');
        feedback.textContent = '正在保存…';
        if (typeof ctx.onSave !== 'function')
          throw new Error('节点保存接口未连接，请返回画布重试。');
        const result = await ctx.onSave(updated);
        if (disposed) return false;
        const canonical = result?.id === updated.id ? result : updated;
        node = clone(canonical);
        recoveryBasis = pendingCtx?.project.revision ?? ctx.project.revision;
        if (submittedRaw !== recoveryRaw) {
          mark();
          state.textContent = '有新修改';
          feedback.textContent = '已保存提交的版本，新修改仍在当前节点。';
          return false;
        }
        changed = false;
        discardDraft();
        state.textContent = '已保存';
        feedback.textContent = '节点内容与参数已保存。';
        if (pendingCtx) {
          ctx = { ...pendingCtx, node: canonical };
          pendingCtx = null;
        }
        if (modal) onClose?.();
        else if (JSON.stringify(canonical) !== JSON.stringify(updated))
          onReplace?.({ ...ctx, node: canonical, savedNotice: feedback.textContent });
        return true;
      } catch (error) {
        if (!disposed) showError(error.message || String(error));
        return false;
      } finally {
        busy = false;
        if (!disposed) buttons.forEach((b) => (b.disabled = false));
      }
    }
    async function openPrompt() {
      if (disposed || busy) return;
      let draft;
      try {
        draft = read();
      } catch (error) {
        showError(error.message);
        return;
      }
      return open({
        ...ctx,
        node: draft,
        onSave: async (updated) => {
          await ctx.onSave?.(updated);
          if (disposed) return;
          node = clone(updated);
          changed = false;
          onReplace?.({ ...ctx, node: updated });
        }
      });
    }
    const controller = {
      update(next) {
        if (disposed) return;
        if (next.node?.id !== node.id) {
          onReplace?.(next);
          return;
        }
        if (changed || busy) {
          pendingCtx = next;
          ctx = { ...next, onSave: ctx.onSave };
        } else {
          ctx = next;
          if (JSON.stringify(node) !== JSON.stringify(next.node)) onReplace?.(next);
        }
      },
      pause() {
        for (const player of container.querySelectorAll('video,audio')) player.pause();
      },
      dispose() {
        disposed = true;
        loadingEpoch++;
        for (const player of container.querySelectorAll('video,audio')) {
          player.pause();
          player.removeAttribute('src');
          player.load();
        }
        container.replaceChildren();
      },
      openPrompt,
      read,
      saveDraft,
      discardDraft,
      get changed() {
        return changed;
      }
    };
    return controller;
  }
  function mount(container, ctx) {
    let current = null,
      disposed = false;
    const drafts = new Map();
    function show(next) {
      const previous = drafts.get(next.node.id);
      previous?.view.dispose();
      const holder = el('div', 'ci-node-editor'),
        entry = { holder, view: null };
      entry.view = editor(holder, next, { onReplace: show });
      drafts.set(next.node.id, entry);
      if (!current || current === previous) {
        current = entry;
        container.replaceChildren(holder);
      }
      return entry;
    }
    const api = {
      update(next) {
        if (disposed) return;
        const ids = new Set(
          (next?.canvas?.nodes || next?.project?.canvas?.nodes || []).map((n) => n.id)
        );
        if (next?.node) ids.add(next.node.id);
        for (const [id, entry] of drafts)
          if (!ids.has(id)) {
            entry.view.dispose();
            drafts.delete(id);
            if (current === entry) current = null;
          }
        if (!next?.node) {
          current?.view.pause();
          current = null;
          container.classList.add('sj-canvas-inspector');
          container.replaceChildren(
            el('p', 'ci-empty', '选择一个节点以填写提示词、调整参数或查看素材。')
          );
          return;
        }
        let entry = drafts.get(next.node.id);
        if (!entry) entry = show(next);
        else entry.view.update(next);
        entry = drafts.get(next.node.id);
        if (current !== entry) {
          current?.view.pause();
          current = entry;
          container.replaceChildren(entry.holder);
        }
      },
      dispose() {
        disposed = true;
        for (const entry of drafts.values()) entry.view.dispose();
        drafts.clear();
        current = null;
        container.replaceChildren();
      },
      openPrompt() {
        return current?.view.openPrompt();
      },
      get changed() {
        return [...drafts.values()].some((entry) => entry.view.changed);
      },
      async flush() {
        for (const entry of [...drafts.values()])
          if (entry.view.changed && !(await entry.view.saveDraft()))
            throw new Error('节点参数尚未保存，请先处理右侧提示。');
      }
    };
    api.update(ctx);
    return api;
  }
  async function open(ctx) {
    const previous = document.activeElement,
      dialog = el('dialog', 'ci-dialog'),
      panel = el('div'),
      top = el('div', 'ci-modal-heading');
    top.append(el('h2', '', `${LABELS[ctx.node.type] || ctx.node.type} · 内容与参数`));
    dialog.append(top, panel);
    document.body.append(dialog);
    let closed = false,
      view;
    const handle = {
      el: dialog,
      close() {
        if (closed) return;
        closed = true;
        view?.dispose();
        dialog.close();
        dialog.remove();
        previous?.isConnected && previous.focus();
      },
      get closed() {
        return closed;
      }
    };
    top.append(button('关闭', () => view?.discardDraft() && handle.close()));
    view = editor(panel, ctx, { modal: true, onClose: () => handle.close() });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      if (view.discardDraft()) handle.close();
    });
    dialog.addEventListener('close', () => handle.close());
    dialog.setAttribute('aria-label', `${LABELS[ctx.node.type] || ctx.node.type}内容与参数`);
    dialog.showModal();
    const focus = panel.querySelector('textarea:not([readonly])') || panel.querySelector('input');
    focus?.focus();
    return handle;
  }
  global.SJCanvasInspector = {
    configure(options) {
      hooks = { ...hooks, ...options };
      providersCache = null;
    },
    mount,
    open
  };
})(window);
