/* REIGNIX 原生画布。使用作品内的节点、文档与资产引用。 */
(function (global) {
  'use strict';
  const TYPES = {
    topic: '扫榜与选题',
    text: '文本资料',
    script: '剧本',
    storyboard: '文字分镜',
    prompt: '生成提示词',
    image: '图像',
    audio: '配音',
    reference_audio: '参考音频',
    asset: '素材卡',
    group: '分组'
  };
  const COMPAT = {
    topic: ['text', 'script', 'storyboard', 'prompt'],
    text: ['topic', 'text', 'script', 'storyboard', 'prompt', 'audio'],
    script: ['text', 'storyboard', 'prompt', 'audio'],
    storyboard: ['text', 'prompt', 'image', 'audio'],
    prompt: ['image', 'audio'],
    image: ['prompt', 'image'],
    audio: ['audio'],
    reference_audio: ['audio'],
    asset: ['image', 'audio'],
    group: []
  };
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const uid = () =>
    global.crypto?.randomUUID?.() || `n-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const W = 248,
    H = 158;
  const CREATABLE = new Set([
    'topic',
    'text',
    'script',
    'storyboard',
    'prompt',
    'image',
    'asset',
    'group'
  ]);
  function selectionWithMembers(canvas, ids) {
    const selected = new Set(ids),
      byId = new Map(canvas.nodes.map((n) => [n.id, n]));
    const pending = [...selected];
    while (pending.length) {
      const id = pending.pop(),
        node = byId.get(id);
      if (node?.type !== 'group') continue;
      for (const child of [
        ...(node.memberIds || []),
        ...canvas.nodes.filter((n) => n.parentId === id).map((n) => n.id)
      ]) {
        if (byId.has(child) && !selected.has(child)) {
          selected.add(child);
          pending.push(child);
        }
      }
    }
    return new Set([...selected].filter((id) => byId.has(id)));
  }
  // Copies are new nodes, never new documents, assets or running generation tasks.
  function copySelection(canvas, ids, offset = { x: 40, y: 40 }) {
    const selected = selectionWithMembers(canvas, ids),
      mapping = new Map([...selected].map((id) => [id, uid()]));
    const nodes = canvas.nodes
      .filter((n) => selected.has(n.id))
      .map((node) => {
        const n = clone(node);
        n.id = mapping.get(node.id);
        delete n.instanceId;
        n.x = Math.max(-1e6, Math.min(1e6, n.x + offset.x));
        n.y = Math.max(-1e6, Math.min(1e6, n.y + offset.y));
        if (n.parentId && mapping.has(n.parentId)) n.parentId = mapping.get(n.parentId);
        else delete n.parentId;
        if (n.memberIds)
          n.memberIds = n.memberIds.filter((id) => mapping.has(id)).map((id) => mapping.get(id));
        if (
          n.textGeneration?.source?.kind === 'node' &&
          mapping.has(n.textGeneration.source.nodeId)
        )
          n.textGeneration.source.nodeId = mapping.get(n.textGeneration.source.nodeId);
        return n;
      });
    const edges = canvas.edges
      .filter((e) => mapping.has(e.source) && mapping.has(e.target))
      .map((e) => ({
        ...clone(e),
        id: uid(),
        source: mapping.get(e.source),
        target: mapping.get(e.target)
      }));
    return {
      nodes,
      edges,
      selection: [...ids].filter((id) => mapping.has(id)).map((id) => mapping.get(id))
    };
  }
  function findOpenPosition(nodes, preferred = { x: 60, y: 60 }) {
    const origin = {
        x: Math.round(Number(preferred.x) || 0),
        y: Math.round(Number(preferred.y) || 0)
      },
      gap = 28;
    const clear = (x, y) =>
      Math.abs(x) <= 1e6 &&
      Math.abs(y) <= 1e6 &&
      !(nodes || []).some(
        (n) =>
          x < Number(n.x) + W + gap &&
          x + W + gap > Number(n.x) &&
          y < Number(n.y) + H + gap &&
          y + H + gap > Number(n.y)
      );
    if (clear(origin.x, origin.y)) return origin;
    for (let ring = 1; ring <= (nodes || []).length + 2; ring++)
      for (const [dx, dy] of [
        [ring, 0],
        [0, ring],
        [-ring, 0],
        [0, -ring],
        ...Array.from({ length: ring }, (_, i) => [i + 1, ring - i])
      ]) {
        const x = origin.x + dx * (W + 48),
          y = origin.y + dy * (H + 48);
        if (clear(x, y)) return { x, y };
      }
    throw new Error('当前区域已放满节点，请先移动画布再添加。');
  }
  // Merge local edits over the current server canvas without losing Agent results.
  function mergeCanvas(base, local, remote) {
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const merge = (b, l, r, label) => {
      const result = clone(r || {});
      for (const key of new Set([...Object.keys(b || {}), ...Object.keys(l || {})])) {
        if (equal(l?.[key], b?.[key])) continue;
        if (!equal(r?.[key], b?.[key]) && !equal(r?.[key], l?.[key]))
          throw new Error(`${label}的「${key}」同时被修改，请先保留当前编辑并重新核对。`);
        if (l?.[key] === undefined) delete result[key];
        else result[key] = clone(l[key]);
      }
      return result;
    };
    const list = (key) => {
      const b = new Map((base[key] || []).map((x) => [x.id, x])),
        l = new Map((local[key] || []).map((x) => [x.id, x])),
        r = new Map((remote[key] || []).map((x) => [x.id, clone(x)]));
      for (const [id, before] of b) {
        const after = l.get(id),
          fresh = r.get(id);
        if (equal(before, after)) continue;
        if (!after) {
          if (fresh && !equal(before, fresh))
            throw new Error('待删除节点或连线已被其他操作修改，请先核对。');
          r.delete(id);
        } else if (!fresh) throw new Error('正在编辑的节点或连线已被其他操作删除，请先核对。');
        else r.set(id, merge(before, after, fresh, after.title || id));
      }
      for (const [id, after] of l)
        if (!b.has(id)) {
          if (r.has(id) && !equal(r.get(id), after))
            throw new Error('新节点编号发生冲突，请重新核对画布。');
          r.set(id, clone(after));
        }
      return [...r.values()];
    };
    const result = clone(remote);
    result.nodes = list('nodes');
    result.edges = list('edges');
    result.viewport = merge(base.viewport, local.viewport, remote.viewport, '画布视图');
    return result;
  }
  function mount(element, project, options = {}) {
    if (!element) throw new Error('找不到画布容器。');
    const doc = element.ownerDocument;
    const canEdit = () => options.canEdit?.() !== false;
    let data = clone(
      project.canvas || { nodes: [], edges: [], viewport: { x: 40, y: 40, zoom: 1 } }
    );
    data.viewport ||= { x: 40, y: 40, zoom: 1 };
    let savedBase = clone(data),
      syncing = false,
      lastSaveError = null;
    let selected = new Set(),
      selectedEdges = new Set(),
      pendingProject = null,
      renderFrame = null,
      inspectorView = null,
      inspectorSignature = '',
      undo = [],
      redo = [],
      dirty = false,
      timer,
      saving = false,
      version = 0,
      disposed = false,
      gesture = null,
      pointerCaptureTarget = null,
      editDialog = null,
      editorHandle = null,
      lastSave = Promise.resolve();
    let clipboard = null,
      copying = false,
      pasteCount = 0,
      showGrid = true,
      showEdges = true,
      canvasTool = 'pan';
    const listeners = [],
      compatibility = options.compatibility || options.catalog?.compatibility || COMPAT;
    const recovery = global.SJEditorRecovery?.bind({ kind: 'canvas', projectId: project.id });
    let recoveryRaw = null,
      recoveryBlocked = false,
      recoveryNotice = '';
    if (recovery) {
      try {
        const draft = recovery.read();
        if (draft) {
          if (JSON.stringify(draft.data) === JSON.stringify(data)) recovery.clear(draft.raw);
          else if (draft.basis === project.revision && Array.isArray(draft.data?.nodes) &&
              Array.isArray(draft.data.edges) && draft.data.viewport) {
            data = draft.data;
            recoveryRaw = draft.raw;
            dirty = true;
            recoveryNotice = '已恢复本机画布草稿，请核对后保存。';
          } else {
            recoveryBlocked = true;
            recoveryNotice = '保留了旧版本的画布草稿，当前作品版本未被覆盖。';
          }
        }
      } catch (error) {
        recoveryBlocked = true;
        recoveryNotice = error.message;
      }
    }
    const mediaUI = options.mediaUI || global.SJMediaUI;
    let tasks = new Map(),
      stopWatching = null,
      mediaDialog = null,
      mediaOpening = false;
    const textUI = options.textUI || global.SJCanvasTools;
    let textTasks = new Map(),
      stopTextWatching = null,
      textDialog = null,
      textOpening = false;
    const syncedRuns = new Set(),
      syncedMedia = new Set();
    element.innerHTML = '';
    element.classList.add('sj-canvas');
    element.tabIndex = 0;
    const style = doc.createElement('style');
    style.textContent = `.sj-canvas{position:relative;display:flex;flex-direction:column;min-height:560px;height:100%;border:1px solid #5c547a;border-radius:16px;overflow:hidden;background:#111625;color:#e8e7f8;font:14px/1.5 system-ui;isolation:isolate}.sj-canvas button,.sj-canvas select,.sj-canvas input,.sj-canvas textarea{font:inherit;color:inherit;background:#272b40;border:1px solid #5d607b;border-radius:8px;padding:6px 10px}.sj-canvas button{cursor:pointer}.sj-canvas button:disabled{opacity:.4;cursor:not-allowed}.sj-canvas button:hover:not(:disabled){border-color:#c3a9ff}.sj-canvas .sc-tools{display:flex;gap:6px;flex-wrap:wrap;align-items:center;padding:10px;background:#1e2134;border-bottom:1px solid #48435d;z-index:3}.sj-canvas .sc-save{margin-left:auto;font-size:12px}.sj-canvas .sc-message{padding:5px 12px;min-height:26px;box-sizing:border-box;color:#aeb8d1;font-size:12px;background:#181e2c}.sj-canvas .sc-message.error{color:#ffb6b9;background:#39222e}.sj-canvas .sc-stage{position:relative;flex:1;min-height:400px;overflow:hidden;touch-action:none;background-image:radial-gradient(#3b425f 1px,transparent 1px);background-size:24px 24px}.sj-canvas .sc-world{position:absolute;left:0;top:0;transform-origin:0 0;width:1px;height:1px}.sj-canvas .sc-wires{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none}.sj-canvas .sc-wire{stroke:#a4b1df;stroke-width:2.4;fill:none}.sj-canvas .sc-wire-temp{stroke:#e5c3ff;stroke-dasharray:7 4}.sj-canvas .sc-node{position:absolute;width:${W}px;height:${H}px;box-sizing:border-box;background:#20283c;border:1px solid #586581;border-radius:13px;box-shadow:0 10px 26px #0003;user-select:none}.sj-canvas .sc-node.selected{border-color:#dbbaff;box-shadow:0 0 0 2px #c69eff55}.sj-canvas .sc-node.snapped{outline:3px solid #8ce8c2}.sj-canvas .sc-node.group{background:#443447;border-style:dashed}.sj-canvas .sc-node h4{font-size:13px;line-height:1.4;margin:0;padding:11px 14px;border-bottom:1px solid #4b5267;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:grab}.sj-canvas .sc-node p{font-size:12px;white-space:pre-wrap;overflow:hidden;max-height:60px;margin:9px 14px;color:#c9d1e5;overflow-wrap:anywhere}.sj-canvas .sc-node small{position:absolute;bottom:10px;left:14px;color:#aaa9c8}.sj-canvas .sc-port{position:absolute;padding:0;top:${H / 2 - 8}px;width:16px;height:16px;border-radius:50%;background:#20283c;border:2px solid #cab3ff;z-index:2}.sj-canvas .sc-port.in{left:-9px}.sj-canvas .sc-port.out{right:-9px}.sj-canvas .sc-box{position:absolute;pointer-events:none;border:1px solid #9ec9ff;background:#71a7ff22;z-index:5}.sj-canvas .sc-foot{display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:8px 12px;background:#1b2030;color:#b7c0d5}.sj-canvas .sc-dialog-shade{position:absolute;inset:0;background:#090b19aa;display:flex;align-items:center;justify-content:center;z-index:8}.sj-canvas .sc-dialog{width:min(520px,90%);max-height:92%;overflow:auto;padding:20px;border:1px solid #9b86bf;border-radius:16px;background:#20273b;box-shadow:0 18px 60px #0008}.sj-canvas .sc-dialog label{display:block;margin:9px 0}.sj-canvas .sc-dialog input,.sj-canvas .sc-dialog textarea{box-sizing:border-box;width:100%}.sj-canvas .sc-dialog textarea{height:180px;resize:vertical}.sj-canvas .sc-dialog-buttons{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}.sj-canvas .sc-node-open{position:absolute;right:8px;bottom:6px;padding:3px 7px;font-size:11px}.sj-canvas :focus-visible{outline:2px solid #edc8ff;outline-offset:2px}`;
    const tools = doc.createElement('div');
    tools.className = 'sc-tools';
    let lastType = 'text';
    const typeSelect = doc.createElement('select');
    typeSelect.setAttribute('aria-label', '新节点类型');
    const typeHint = doc.createElement('option');
    typeHint.value = '';
    typeHint.textContent = '添加节点…';
    typeSelect.append(typeHint);
    for (const [key, label] of Object.entries(TYPES)) {
      if (!CREATABLE.has(key)) continue;
      const o = doc.createElement('option');
      o.value = key;
      o.textContent = label;
      typeSelect.append(o);
    }
    tools.append(typeSelect);
    function button(label, fn, title) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = label;
      if (title) b.title = title;
      b.addEventListener('click', fn);
      tools.append(b);
      return b;
    }
    const addButton = button('+ 节点', () => addNode(lastType, true));
    typeSelect.addEventListener('change', () => {
      if (!TYPES[typeSelect.value]) return;
      lastType = typeSelect.value;
      typeSelect.value = '';
      addNode(lastType, true);
    });
    if (options.onOpenAssets)
      button(
        '素材库',
        () => void openWorkspace(options.onOpenAssets),
        '保存当前编辑后打开本作品素材库'
      );
    button(
      '作品图片',
      () => void openImageLibrary(),
      '搜索本作品已登记图片，引用到画布，不复制图片文件'
    );
    async function openWorkspace(callback) {
      try {
        await flushWithInspector();
        if (!disposed) await callback();
      } catch (e) {
        notice(e.message || String(e), true);
      }
    }
    const undoButton = button('撤销', () => travel(false), 'Ctrl+Z');
    const redoButton = button('重做', () => travel(true), 'Ctrl+Shift+Z / Ctrl+Y');
    const connectButton = button(
      '连接所选',
      () => connectSelection(),
      '按选择顺序连接两个兼容节点'
    );
    const disconnectButton = button(
      '断开连线',
      disconnectSelection,
      '先点选连线，或选择节点后断开它的全部连线；支持撤销'
    );
    const groupButton = button('分组', () => groupSelection());
    const ungroupButton = button('解组', () => ungroupSelection(), '移除分组卡，保留成员和素材');
    const copyButton = button('复制', copyNodes, 'Ctrl+C：复制所选节点与组内成员');
    const pasteButton = button('粘贴', pasteNodes, 'Ctrl+V：粘贴本画布内已复制节点');
    const arrangeButton = button(
      '排列',
      arrangeSelection,
      '排列所选节点；未选择时排列全部，支持撤销'
    );
    const deleteButton = button('删除', () => deleteSelection(), '删除所选节点与关联连线，可撤销');
    let focused = false;
    const focusButton = button('专注', () => toggleFocus(), '放大画布工作区；Esc 退出');
    function toggleFocus(force) {
      focused = force === undefined ? !focused : Boolean(force);
      element.classList.toggle('sc-focused', focused);
      focusButton.textContent = focused ? '退出专注' : '专注';
      focusButton.setAttribute('aria-pressed', String(focused));
      scheduleRender();
    }
    button('−', () => zoomAt(0.8));
    const zoomLabel = doc.createElement('span');
    tools.append(zoomLabel);
    button('+', () => zoomAt(1.25));
    button('适配', () => fit());
    const selectButton = button('选择', () => setCanvasTool('select'), '左键拖动空白处框选');
    const panButton = button('拖动', () => setCanvasTool('pan'), '左键拖动空白处平移');
    const gridButton = button('网格', () => {
      showGrid = !showGrid;
      render();
    });
    const edgesButton = button('连线', () => {
      showEdges = !showEdges;
      render();
    });
    const searchInput = doc.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'sc-search';
    searchInput.placeholder = '查找节点';
    searchInput.setAttribute('aria-label', '搜索节点标题与内容');
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        findNext();
      }
      if (e.key === 'Escape') {
        searchInput.value = '';
        element.focus();
      }
    });
    tools.append(searchInput);
    button('查找下一个', findNext, '按标题或正文查找并定位节点');
    const shortcutsButton = button('快捷键', openShortcuts);
    const moreTools = doc.createElement('details'),
      moreSummary = doc.createElement('summary'),
      moreBody = doc.createElement('div');
    moreTools.className = 'sc-more';
    moreSummary.textContent = '更多操作';
    moreBody.append(
      copyButton,
      pasteButton,
      groupButton,
      ungroupButton,
      arrangeButton,
      connectButton,
      disconnectButton,
      deleteButton,
      gridButton,
      edgesButton,
      shortcutsButton
    );
    moreTools.append(moreSummary, moreBody);
    tools.append(moreTools);
    const saveLabel = doc.createElement('span');
    saveLabel.className = 'sc-save';
    tools.append(saveLabel);
    button(
      '保存',
      () => void flushWithInspector().catch((e) => notice(e.message || String(e), true))
    );
    const message = doc.createElement('div');
    message.className = 'sc-message';
    message.setAttribute('role', 'status');
    message.setAttribute('aria-live', 'polite');
    const stage = doc.createElement('div');
    stage.className = 'sc-stage';
    stage.setAttribute('aria-label', '可拖放节点画布');
    const world = doc.createElement('div');
    world.className = 'sc-world';
    stage.append(world);
    const foot = doc.createElement('div');
    foot.className = 'sc-foot';
    const count = doc.createElement('span'),
      help = doc.createElement('span');
    help.textContent = '选择 / 拖动切换 · 右键框选 · Alt 拖动复制 · 双击编辑';
    foot.append(count, help);
    const workspace = doc.createElement('div');
    workspace.className = 'sc-workspace';
    const palette = doc.createElement('div');
    palette.className = 'sc-palette';
    palette.setAttribute('aria-label', '添加节点');
    const paletteTitle = doc.createElement('strong');
    paletteTitle.textContent = '添加节点';
    palette.append(paletteTitle);
    for (const [key, label] of Object.entries(TYPES)) {
      if (!CREATABLE.has(key)) continue;
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.addType = key;
      b.title = '创建' + label + '并填写内容';
      b.onclick = () => {
        lastType = key;
        typeSelect.value = '';
        addNode(key, true);
      };
      palette.append(b);
    }
    const inspector = doc.createElement('aside');
    inspector.className = 'sc-inspector';
    inspector.setAttribute('aria-label', '所选节点参数');
    workspace.append(palette, stage, inspector);
    const promptbar = doc.createElement('div');
    promptbar.className = 'sc-promptbar';
    const promptType = doc.createElement('strong'),
      promptButton = doc.createElement('button'),
      generateButton = doc.createElement('button');
    promptButton.type = generateButton.type = 'button';
    promptButton.className = 'sc-prompt-edit';
    generateButton.className = 'sc-prompt-generate';
    generateButton.textContent = '生成 / 参数';
    promptButton.onclick = () => {
      const n = currentNode();
      if (n) void editPrompt(n.id);
    };
    generateButton.onclick = () => {
      const n = currentNode();
      if (n) void generateFor(n.id);
    };
    promptbar.append(promptType, promptButton, generateButton);
    element.append(style, tools, message, workspace, promptbar, foot);
    style.textContent += `.sj-canvas{container-type:inline-size;min-width:0}.sj-canvas.sc-focused{position:fixed;inset:12px;height:auto!important;min-height:0;z-index:100;box-shadow:0 0 0 40px #080c18d9}.sj-canvas .sc-workspace{display:flex;flex:1;min-height:400px;overflow:hidden}.sj-canvas .sc-stage{min-width:220px}.sj-canvas .sc-palette{width:112px;flex-shrink:0;display:flex;flex-direction:column;gap:7px;overflow:auto;padding:12px 8px;background:#171d2d;border-right:1px solid #48435d}.sj-canvas .sc-palette strong{font-size:12px;color:#aeb8d1}.sj-canvas .sc-palette button{text-align:left;font-size:12px;padding:9px 8px}.sj-canvas .sc-inspector{width:278px;flex-shrink:0;overflow:auto;padding:12px;background:#171d2d;border-left:1px solid #48435d}.sj-canvas .sc-inspector-empty{color:#aeb8d1;padding:18px 3px}.sj-canvas .sc-promptbar{display:flex;gap:10px;align-items:center;padding:10px 12px;border-top:1px solid #48435d;background:#1e2134}.sj-canvas .sc-prompt-edit{flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.sj-canvas .sc-wire-hit{stroke:transparent;stroke-width:16;fill:none;pointer-events:stroke;cursor:pointer}.sj-canvas .sc-wire.selected{stroke:#f4c6ff;stroke-width:4}.sj-canvas .sc-node video,.sj-canvas .sc-node img{cursor:zoom-in}.sj-canvas .sc-node-preview{position:absolute;right:100px;bottom:7px;padding:3px 7px;font-size:11px}.sj-canvas .sc-promptbar strong{font-size:12px;white-space:nowrap}@media(max-width:1250px){.sj-canvas .sc-palette{width:84px}.sj-canvas .sc-inspector{width:236px}}@media(max-width:900px){.sj-canvas .sc-palette{display:none}.sj-canvas .sc-inspector{width:220px}}@container(max-width:760px){.sj-canvas .sc-palette{display:none}.sj-canvas .sc-inspector{width:224px}.sj-canvas .sc-tools{gap:5px;padding:7px}.sj-canvas .sc-tools button,.sj-canvas .sc-tools select{font-size:12px;padding:6px 8px}}@container(max-width:520px){.sj-canvas .sc-inspector{display:none}.sj-canvas .sc-promptbar{flex-wrap:wrap}.sj-canvas .sc-prompt-edit{min-width:65%}.sj-canvas .sc-foot{font-size:10px}.sj-canvas .sc-foot span:last-child{display:none}}`;
    style.textContent += `.sj-canvas .sc-stage.sc-no-grid{background-image:none}.sj-canvas .sc-stage[data-tool=pan]{cursor:grab}.sj-canvas .sc-stage[data-tool=select]{cursor:crosshair}.sj-canvas .sc-tools button[aria-pressed=true]{border-color:#c3a9ff;background:#3c3554}.sj-canvas .sc-search{min-width:120px;width:160px}.sj-canvas .sc-image-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:14px}.sj-canvas .sc-image-list article{border:1px solid #5d607b;border-radius:10px;padding:10px;min-width:0}.sj-canvas .sc-image-list img{width:100%;height:140px;object-fit:contain}.sj-canvas .sc-image-list p{overflow-wrap:anywhere}.sj-canvas .sc-dialog dt{margin-top:12px}.sj-canvas .sc-dialog dd{margin:4px 0;color:#c9d1e5}`;
    style.textContent += `.sj-canvas{font:400 24px/1.5 'Segoe UI','Microsoft YaHei',sans-serif;min-height:640px}.sj-canvas *{font-weight:400}.sj-canvas .sc-tools button,.sj-canvas .sc-tools select,.sj-canvas .sc-tools input,.sj-canvas .sc-more summary,.sj-canvas .sc-promptbar button,.sj-canvas .sc-dialog button,.sj-canvas .sc-dialog input,.sj-canvas .sc-dialog select{font-size:21.33px}.sj-canvas .sc-save,.sj-canvas .sc-message,.sj-canvas .sc-foot,.sj-canvas .sc-palette strong,.sj-canvas .sc-promptbar strong{font-size:18.67px}.sj-canvas .sc-tools{gap:8px;flex-shrink:0}.sj-canvas .sc-message,.sj-canvas .sc-foot,.sj-canvas .sc-promptbar{flex-shrink:0}.sj-canvas .sc-palette{width:144px}.sj-canvas .sc-palette button{font-size:21.33px}.sj-canvas .sc-inspector{width:340px}.sj-canvas .sc-workspace{min-height:260px}.sj-canvas .sc-stage{min-height:260px}.sj-canvas .sc-foot{flex-wrap:wrap}.sj-canvas .sc-dialog{font-size:24px;width:min(760px,94%)}.sj-canvas .sc-dialog h3{font-size:29.33px}.sj-canvas .sc-node{font-size:14px}.sj-canvas .sc-node h4{font-size:16px}.sj-canvas .sc-node p{font-size:14px}.sj-canvas .sc-node small{font-size:12px}.sj-canvas .sc-node button{font-size:12px}.sj-canvas .sc-more{position:relative;font-size:21.33px}.sj-canvas .sc-more summary{padding:6px 10px;border:1px solid #5d607b;border-radius:8px;cursor:pointer}.sj-canvas .sc-more>div{display:none}.sj-canvas .sc-more[open]>div{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));position:absolute;right:0;top:calc(100% + 6px);min-width:330px;padding:12px;gap:8px;border:1px solid #5d607b;border-radius:12px;background:#1e2134;box-shadow:0 12px 30px #0006;z-index:8}.sj-canvas .sc-more button{text-align:left}@container(max-width:1100px){.sj-canvas .sc-palette{display:none}.sj-canvas .sc-inspector{width:310px}}@container(max-width:760px){.sj-canvas .sc-inspector{display:none}.sj-canvas .sc-promptbar{flex-wrap:wrap}.sj-canvas .sc-promptbar strong{width:100%}.sj-canvas .sc-foot span:last-child{display:none}}`;
    listen(element, 'pointerdown', (event) => {
      if (!moreTools.contains(event.target)) moreTools.open = false;
    });
    function notice(text, error = false) {
      message.textContent = text;
      message.classList.toggle('error', error);
      if (error) options.onError?.(text);
    }
    function listen(target, name, handler, opts) {
      target.addEventListener(name, handler, opts);
      listeners.push(() => target.removeEventListener(name, handler, opts));
    }
    function checkpointCanvas() {
      if (!recovery || recoveryBlocked) return;
      try {
        if (dirty) recoveryRaw = recovery.save(project.revision, data);
        else if (recoveryRaw) {
          recovery.clear(recoveryRaw);
          recoveryRaw = null;
        }
      } catch (error) {
        recoveryNotice = error.message;
        message.textContent = recoveryNotice;
      }
    }
    function mark() {
      version++;
      dirty = true;
      checkpointCanvas();
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 450);
      updateTools();
    }
    function record(before) {
      undo.push(before || clone(data));
      if (undo.length > 80) undo.shift();
      redo = [];
    }
    function mutate(fn) {
      const before = clone(data);
      fn();
      if (JSON.stringify(before) === JSON.stringify(data)) return;
      record(before);
      mark();
      render();
    }
    function updateTools() {
      undoButton.disabled = !undo.length;
      redoButton.disabled = !redo.length;
      connectButton.disabled = selected.size !== 2;
      groupButton.disabled = selected.size < 2;
      ungroupButton.disabled = !groupIds().size;
      copyButton.disabled = !selected.size || copying;
      pasteButton.disabled = !clipboard?.nodes.length;
      for (const [control, active] of [
        [gridButton, showGrid],
        [edgesButton, showEdges],
        [selectButton, canvasTool === 'select'],
        [panButton, canvasTool === 'pan']
      ]) {
        control.setAttribute('aria-pressed', String(active));
      }
      deleteButton.disabled = !selected.size && !selectedEdges.size;
      disconnectButton.disabled = !data.edges.some(
        (e) => selectedEdges.has(e.id) || selected.has(e.source) || selected.has(e.target)
      );
      zoomLabel.textContent = `${Math.round(data.viewport.zoom * 100)}%`;
      saveLabel.textContent = saving ? '保存中…' : dirty ? '未保存' : '已保存';
      count.textContent = `${data.nodes.length} 个节点 · ${data.edges.length} 条连线 · 已选 ${selected.size} 节点 / ${selectedEdges.size} 连线`;
    }
    async function flush() {
      clearTimeout(timer);
      if (saving) {
        await lastSave;
        if (dirty && !disposed) return flush();
        return;
      }
      if (!dirty) return;
      if (typeof options.save !== 'function') {
        lastSaveError = new Error('当前画布没有接入保存接口，修改暂留在本窗口。');
        notice(lastSaveError.message, true);
        return;
      }
      if (pendingProject && Number(pendingProject.revision) >= Number(project.revision)) {
        try {
          const latest = pendingProject;
          data = mergeCanvas(savedBase, data, latest.canvas || savedBase);
          savedBase = clone(latest.canvas || savedBase);
          project = latest;
          pendingProject = null;
          options.onProjectSynced?.(latest);
        } catch (e) {
          lastSaveError = e;
          notice('保存前发现并发修改：' + e.message + '。当前编辑仍保留。', true);
          return;
        }
      }
      const payload = clone(data),
        attempt = version;
      saving = true;
      updateTools();
      lastSave = (async () => {
        try {
          const saved = await options.save(payload),
            canonical = clone(saved?.canvas || payload),
            remaining = mergeCanvas(payload, data, canonical);
          lastSaveError = null;
          if (saved?.documents) project = saved;
          savedBase = canonical;
          data = remaining;
          dirty = JSON.stringify(data) !== JSON.stringify(savedBase);
          checkpointCanvas();
          render();
          notice(dirty ? '已保存上一版，继续保存新修改。' : '画布已保存。');
        } catch (e) {
          lastSaveError = e;
          notice(`保存未完成：${e?.message || e}。修改仍保留在画布中，请重试。`, true);
        } finally {
          saving = false;
          updateTools();
        }
      })();
      await lastSave;
      applyPending();
      if (dirty && version !== attempt && !disposed) {
        timer = setTimeout(() => void flush(), 100);
      }
    }
    function worldPoint(e) {
      const r = stage.getBoundingClientRect(),
        v = data.viewport;
      return { x: (e.clientX - r.left - v.x) / v.zoom, y: (e.clientY - r.top - v.y) / v.zoom };
    }
    function localPoint(e) {
      const r = stage.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    function path(a, b) {
      const delta = Math.max(60, Math.abs(b.x - a.x) * 0.45);
      return `M ${a.x} ${a.y} C ${a.x + delta} ${a.y}, ${b.x - delta} ${b.y}, ${b.x} ${b.y}`;
    }
    function documentRef(node) {
      return (
        node.refId &&
        ['topic', 'text', 'script', 'prompt'].includes(node.type) &&
        Object.prototype.hasOwnProperty.call(project.documents || {}, node.refId)
      );
    }
    function nodeContent(node) {
      return documentRef(node) ? project.documents[node.refId] : node.content;
    }
    function openSource(node) {
      try {
        if (typeof options.onEdit !== 'function') {
          notice('当前没有接入来源编辑入口，请到对应文稿环节查看。', true);
          return;
        }
        Promise.resolve(options.onEdit(node)).catch((e) => notice(e?.message || String(e), true));
      } catch (e) {
        notice(e?.message || String(e), true);
      }
    }
    const nodeElements = new Map();
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('sc-wires');
    world.append(svg);
    function currentNode() {
      return selected.size === 1 ? data.nodes.find((n) => selected.has(n.id)) : null;
    }
    function inspectorContext(n) {
      let base = clone(n);
      return {
        project: { ...project, canvas: clone(data) },
        node: clone(n),
        canvas: clone(data),
        documentContent: nodeContent,
        assetUrl: options.assetUrl,
        onSave: async (updated) => {
          const saved = await saveNode(n.id, updated, base);
          base = clone(saved);
          return saved;
        },
        onGenerate: () => generateFor(n.id),
        onOpenSource: () => openSource(n)
      };
    }
    async function saveNode(id, updated, base) {
      const current = data.nodes.find((n) => n.id === id);
      if (disposed || !current) throw new Error('画布或节点已关闭，请重新打开。');
      const locked = {
        ...clone(updated),
        id: current.id,
        type: current.type,
        x: base?.x ?? current.x,
        y: base?.y ?? current.y
      };
      const empty = { edges: [], viewport: {} };
      const next = base
        ? mergeCanvas(
            { ...empty, nodes: [base] },
            { ...empty, nodes: [locked] },
            { ...empty, nodes: [current] }
          ).nodes[0]
        : locked;
      mutate(() => {
        for (const key of Object.keys(current)) if (!Object.hasOwn(next, key)) delete current[key];
        Object.assign(current, next);
      });
      await flush();
      if (dirty) throw saveFailure('节点尚未保存成功，请处理错误后重试。');
      return clone(data.nodes.find((node) => node.id === id) || current);
    }
    function saveFailure(message) {
      return lastSaveError || new Error(message);
    }
    async function flushWithInspector() {
      await inspectorView?.flush?.();
      await flush();
      if (dirty) throw saveFailure('画布尚未成功保存。');
    }
    function updateInspector() {
      const n = currentNode(),
        signature = JSON.stringify(n ? [n, project.revision] : [null, [...selectedEdges]]);
      promptType.textContent = n ? TYPES[n.type] || n.type : '节点';
      promptButton.disabled = !n;
      generateButton.disabled = !n;
      promptButton.textContent = n
        ? String(nodeContent(n) || '')
            .replace(/\s+/g, ' ')
            .slice(0, 180) || '点击填写提示词 / 内容…'
        : '选择一个节点，在这里填写提示词';
      generateButton.textContent =
        n && ['image', 'topic', 'text', 'script', 'prompt'].includes(n.type) ? '生成' : '编辑参数';
      if (signature === inspectorSignature) return;
      inspectorSignature = signature;
      if (n && global.SJCanvasInspector?.mount) {
        const ctx = inspectorContext(n);
        if (inspectorView) inspectorView.update(ctx);
        else {
          inspector.innerHTML = '';
          inspectorView = global.SJCanvasInspector.mount(inspector, ctx);
        }
      } else {
        if (inspectorView) {
          inspectorView.update({
            project: { ...project, canvas: clone(data) },
            canvas: clone(data),
            node: null
          });
          return;
        }
        inspector.innerHTML = '';
        const p = doc.createElement('p');
        p.className = 'sc-inspector-empty';
        p.textContent = selectedEdges.size
          ? '已选中连线。点击“断开连线”或按 Delete 删除；可撤销。'
          : '选择一个节点查看参数；点击左侧类型立即创建，点击连线可断开。';
        inspector.append(p);
        if (n) {
          const b = doc.createElement('button');
          b.textContent = '编辑' + TYPES[n.type];
          b.onclick = () => edit(n.id);
          inspector.append(b);
        }
      }
    }
    function scheduleRender() {
      if (disposed || renderFrame !== null) return;
      renderFrame = global.requestAnimationFrame(() => {
        renderFrame = null;
        render();
      });
    }
    function render() {
      if (disposed) return;
      const v = data.viewport;
      world.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.zoom})`;
      stage.style.backgroundPosition = `${v.x}px ${v.y}px`;
      stage.style.backgroundSize = `${24 * v.zoom}px ${24 * v.zoom}px`;
      stage.classList.toggle('sc-no-grid', !showGrid);
      stage.dataset.tool = canvasTool;
      svg.style.display = showEdges || gesture?.kind === 'wire' ? '' : 'none';
      svg.replaceChildren();
      const nodes = new Map(data.nodes.map((n) => [n.id, n]));
      for (const edge of data.edges) {
        const a = nodes.get(edge.source),
          b = nodes.get(edge.target);
        if (!a || !b) continue;
        const shape = path({ x: a.x + W, y: a.y + H / 2 }, { x: b.x, y: b.y + H / 2 });
        for (const hit of [false, true]) {
          const p = doc.createElementNS(svg.namespaceURI, 'path');
          p.classList.add(hit ? 'sc-wire-hit' : 'sc-wire');
          if (!hit && selectedEdges.has(edge.id)) p.classList.add('selected');
          p.dataset.edge = edge.id;
          p.setAttribute('d', shape);
          if (hit) {
            p.setAttribute(
              'aria-label',
              (a.title || TYPES[a.type]) + ' → ' + (b.title || TYPES[b.type])
            );
            p.setAttribute('role', 'button');
            p.setAttribute('tabindex', '0');
            p.addEventListener('keydown', (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                selected.clear();
                selectedEdges = new Set([edge.id]);
                render();
              }
            });
          }
          svg.append(p);
        }
      }
      if (gesture?.kind === 'wire') {
        const n = nodes.get(gesture.source);
        if (n) {
          const p = doc.createElementNS(svg.namespaceURI, 'path');
          p.classList.add('sc-wire', 'sc-wire-temp');
          const target = nodes.get(gesture.snap);
          p.setAttribute(
            'd',
            path(
              { x: n.x + W, y: n.y + H / 2 },
              target ? { x: target.x, y: target.y + H / 2 } : gesture.current
            )
          );
          svg.append(p);
        }
      }
      for (const [id, el] of nodeElements)
        if (!nodes.has(id)) {
          el.remove();
          nodeElements.delete(id);
        }
      for (const node of data.nodes) {
        const isText = Boolean(textUI && ['topic', 'text', 'script', 'prompt'].includes(node.type)),
          canGenerate = isText || (mediaUI && node.type === 'image'),
          task = isText ? textTasks.get(node.id) : tasks.get(node.id),
          taskUI = isText ? textUI : mediaUI;
        let el = nodeElements.get(node.id);
        if (!el) {
          el = doc.createElement('div');
          el.dataset.node = node.id;
          nodeElements.set(node.id, el);
          world.append(el);
          el.addEventListener('dblclick', (e) => {
            if (e.target.closest('button,video,audio')) return;
            edit(node.id);
          });
        }
        el.className = `sc-node${selected.has(node.id) ? ' selected' : ''}${node.type === 'group' ? ' group' : ''}${canGenerate ? ' media-generation' : ''}${gesture?.snap === node.id ? ' snapped' : ''}`;
        el.style.left = `${node.x}px`;
        el.style.top = `${node.y}px`;
        // Gestures change geometry only. Defer content work to the full render on release.
        if (gesture && el._contentSignature !== undefined) continue;
        const asset =
            options.getAsset?.(node.refId) ||
            (project.assets || []).find((a) => a.id === node.refId),
          signature = JSON.stringify([
            node.type,
            node.title,
            nodeContent(node),
            node.refId,
            node.generation,
            node.textGeneration,
            task,
            asset?.id,
            asset?.type
          ]);
        if (el._contentSignature === signature) continue;
        el._contentSignature = signature;
        el.replaceChildren();
        const heading = doc.createElement('h4');
        heading.textContent = node.title || TYPES[node.type] || '节点';
        heading.title = heading.textContent;
        const body = doc.createElement('p');
        body.textContent =
          nodeContent(node) || (documentRef(node) ? '来源文档暂无内容' : '点击编辑填写内容');
        const type = doc.createElement('small');
        type.textContent = TYPES[node.type] || node.type;
        el.append(heading, body, type);
        if (
          asset &&
          ['image', 'video'].includes(asset.type) &&
          typeof options.assetUrl === 'function'
        ) {
          const media = doc.createElement(asset.type === 'image' ? 'img' : 'video');
          media.src = options.assetUrl(node.refId);
          media.setAttribute('aria-label', asset.name || '已登记素材');
          if (asset.type === 'video') {
            media.muted = true;
            media.preload = 'metadata';
          } else media.loading = 'lazy';
          Object.assign(media.style, {
            position: 'absolute',
            right: '12px',
            top: '49px',
            width: '80px',
            height: '64px',
            objectFit: 'contain',
            borderRadius: '6px',
            background: '#111625'
          });
          body.style.marginRight = '100px';
          media.onclick = () => void previewNode(node.id);
          media.onpointerdown = (e) => e.stopPropagation();
          el.append(media);
          const preview = doc.createElement('button');
          preview.type = 'button';
          preview.className = 'sc-node-preview';
          preview.textContent = asset.type === 'video' ? '播放' : '预览';
          preview.onclick = () => void previewNode(node.id);
          el.append(preview);
        }
        if (node.type !== 'group')
          for (const dir of ['in', 'out']) {
            const p = doc.createElement('button');
            p.type = 'button';
            p.className = `sc-port ${dir}`;
            p.dataset.port = dir;
            p.dataset.node = node.id;
            p.setAttribute(
              'aria-label',
              `${node.title || TYPES[node.type]}${dir === 'in' ? '输入' : '输出'}端口`
            );
            p.title =
              dir === 'in' ? '点击选择已有输入连线，再点击断开或按Delete' : '从这里拖出连线';
            el.append(p);
          }
        const open = doc.createElement('button');
        open.type = 'button';
        open.className = 'sc-node-open';
        open.textContent = '编辑';
        open.onclick = () => edit(node.id);
        el.append(open);
        if (canGenerate) {
          const status = doc.createElement('div');
          status.className = 'sc-generation';
          status.textContent = task
            ? taskUI.taskLabel(task)
            : isText
              ? node.textGeneration?.splitOutput
                ? '生成并拆出素材与提示词'
                : '配置要求与来源后生成文本'
              : node.generation?.source === 'external'
                ? '使用外接 Agent 自带模型'
                : node.generation?.mode
                  ? mediaUI.modeNames[node.generation.mode] || node.generation.mode
                  : '设置模型后生成';
          status.title = task?.error?.message || task?.error || task?.message || status.textContent;
          if (task?.error) status.textContent += ' · ' + String(task.error.message || task.error);
          status.classList.toggle(
            'error',
            ['failed', 'submission_unknown', 'interrupted', 'stale'].includes(task?.status)
          );
          el.append(status);
          const generate = doc.createElement('button');
          generate.type = 'button';
          generate.className = 'sc-node-generate';
          generate.textContent =
            task && taskUI.isActive(task)
              ? '生成中'
              : task?.status === 'waiting_external'
                ? '等产物'
                : '生成';
          generate.disabled = taskUI.isActive(task) || task?.status === 'waiting_external';
          generate.onclick = () => void generateFor(node.id);
          el.append(generate);
          if (task) {
            const details = doc.createElement('button');
            details.type = 'button';
            details.className = 'sc-node-task';
            details.textContent = '任务';
            details.onclick = () =>
              void (
                isText ? textUI.openTask(project.id, task.id, selectOutput) : mediaUI.openTask(task)
              )
                .then((d) => {
                  if (isText) textDialog = d;
                  else mediaDialog = d;
                })
                .catch((e) => notice(e.message || String(e), true));
            el.append(details);
          }
        }
        if (documentRef(node) && !isText) {
          const source = doc.createElement('button');
          source.type = 'button';
          source.className = 'sc-node-source';
          source.textContent = '打开来源';
          Object.assign(source.style, {
            position: 'absolute',
            right: '54px',
            bottom: '6px',
            padding: '3px 7px',
            fontSize: '11px'
          });
          source.onclick = () => openSource(data.nodes.find((x) => x.id === node.id) || node);
          el.append(source);
        }
      }
      updateTools();
      if (!gesture) updateInspector();
    }
    function addNode(type, openEditor = false) {
      if (!CREATABLE.has(type)) return;
      if (data.nodes.length >= 2000) return notice('画布已达到 2000 个节点，请先整理。', true);
      const v = data.viewport,
        r = stage.getBoundingClientRect();
      let id;
      mutate(() => {
        id = uid();
        const position = findOpenPosition(data.nodes, {
          x: (r.width / 2 - v.x) / v.zoom - W / 2,
          y: (r.height / 2 - v.y) / v.zoom - H / 2
        });
        data.nodes.push({ id, type, title: TYPES[type], content: '', ...position });
        selected = new Set([id]);
        selectedEdges.clear();
      });
      notice('已创建' + TYPES[type] + '，填写内容或参数后保存。');
      if (openEditor) edit(id);
      return id;
    }
    async function generateFor(id) {
      const n = data.nodes.find((n) => n.id === id);
      if (!n) return;
      if (n.type === 'image' && mediaUI) return generateNode(id);
      if (['topic', 'text', 'script', 'prompt'].includes(n.type) && textUI)
        return generateTextNode(id);
      return edit(id);
    }
    async function previewNode(id) {
      const n = data.nodes.find((n) => n.id === id);
      if (!n?.refId) return;
      const asset =
        options.getAsset?.(n.refId) || (project.assets || []).find((a) => a.id === n.refId);
      if (!asset) return;
      const shade = doc.createElement('div');
      shade.className = 'sc-dialog-shade';
      const box = doc.createElement('div');
      box.className = 'sc-dialog';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', '素材预览');
      const title = doc.createElement('h3');
      title.textContent = asset.name || n.title;
      box.append(title);
      const media = doc.createElement(
        asset.type === 'image' ? 'img' : asset.type === 'audio' ? 'audio' : 'video'
      );
      media.src = options.assetUrl(n.refId);
      if (asset.type !== 'image') {
        media.controls = true;
        media.preload = 'metadata';
        media.playsInline = true;
      } else media.alt = asset.name || '图片预览';
      Object.assign(media.style, {
        display: 'block',
        width: '100%',
        maxHeight: '65vh',
        objectFit: 'contain',
        background: '#0c1020'
      });
      box.append(media);
      const feedback = doc.createElement('p');
      feedback.setAttribute('role', 'status');
      media.addEventListener('error', () => {
        feedback.textContent = '素材暂时无法播放，请核对文件是否可用；关闭后可重新打开。';
      });
      box.append(feedback);
      const close = doc.createElement('button');
      close.textContent = '关闭预览';
      close.type = 'button';
      const dismiss = () => {
        media.pause?.();
        shade.remove();
        editDialog = null;
        element.focus();
        applyPending();
      };
      close.onclick = dismiss;
      box.append(close);
      shade.append(box);
      element.append(shade);
      editDialog = shade;
      editorHandle = { close: dismiss };
      shade.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          dismiss();
        }
      });
      close.focus();
    }
    async function generateNode(id) {
      if (mediaOpening) return;
      let node = data.nodes.find((n) => n.id === id);
      if (node?.type !== 'image') return;
      mediaOpening = true;
      try {
        await flushWithInspector();
        node = data.nodes.find((n) => n.id === id);
        if (!node) throw new Error('节点已被删除。');
        if (dirty) throw saveFailure('画布尚未成功保存，请先处理保存错误。');
        mediaDialog = await mediaUI.openGeneration({
          projectId: project.id,
          project: clone(project),
          node: clone(node),
          canvas: clone(data),
          assets: project.assets || [],
          documentContent: nodeContent,
          onSave: async (config) => {
            if (disposed) throw new Error('画布已关闭，请重新打开。');
            const current = data.nodes.find((n) => n.id === id);
            if (!current) throw new Error('节点已被删除。');
            mutate(() => {
              current.generation = clone(config);
            });
            await flush();
            if (dirty) throw saveFailure('生成参数未保存成功，请重试。');
          },
          onTask: (task) => {
            tasks.set(id, task);
            render();
            notice(mediaUI.taskLabel(task));
          }
        });
        if (disposed) mediaDialog?.close?.();
      } catch (e) {
        notice(e?.message || String(e), true);
      } finally {
        mediaOpening = false;
      }
    }
    function selectOutput(ids) {
      selected = new Set(ids.filter((id) => data.nodes.some((n) => n.id === id)));
      selectedEdges.clear();
      fit();
      render();
      notice('已选中本次生成的结果节点。');
    }
    async function generateTextNode(id) {
      if (textOpening) return;
      let node = data.nodes.find((n) => n.id === id);
      if (!node) return;
      textOpening = true;
      try {
        await flushWithInspector();
        node = data.nodes.find((n) => n.id === id);
        if (!node) throw new Error('节点已被删除。');
        if (dirty) throw saveFailure('画布尚未成功保存，请先处理保存错误。');
        textDialog = await textUI.openNode({
          node: clone(node),
          project: { ...project, canvas: clone(data) },
          catalog: options.catalog,
          content: nodeContent,
          getProject: () => project,
          onSave: async (config) => {
            if (disposed) throw new Error('画布已关闭，请重新打开。');
            const current = data.nodes.find((n) => n.id === id);
            if (!current) throw new Error('节点已删除。');
            mutate(() => {
              current.textGeneration = clone(config);
            });
            await flush();
            if (dirty) throw saveFailure('文本生成参数未保存成功。');
          },
          onTask: (task) => {
            textTasks.set(id, task);
            render();
            notice(textUI.taskLabel(task));
          },
          onSelectOutput: selectOutput
        });
        if (disposed) textDialog?.close?.();
      } catch (e) {
        notice(e.message || String(e), true);
      } finally {
        textOpening = false;
      }
    }
    async function syncResults() {
      if (disposed || syncing || gesture || editDialog || typeof options.loadProject !== 'function')
        return false;
      syncing = true;
      try {
        if (saving) await lastSave;
        const latest = await options.loadProject();
        if (disposed || gesture || editDialog || latest?.id !== project.id) return false;
        const merged = mergeCanvas(savedBase, data, latest.canvas);
        const changed = JSON.stringify(data) !== JSON.stringify(merged);
        data = merged;
        savedBase = clone(latest.canvas);
        project = latest;
        options.onProjectSynced?.(latest);
        dirty = JSON.stringify(data) !== JSON.stringify(savedBase);
        checkpointCanvas();
        if (changed) {
          undo = [];
          redo = [];
          notice('后台结果已同步，当前编辑已保留。撤销从此版本重新开始。');
        }
        if (dirty) await flush();
        return true;
      } finally {
        syncing = false;
        applyPending();
      }
    }
    async function syncTextRuns(list) {
      if (disposed) return;
      const next = new Map();
      for (const task of [...list].sort((a, b) =>
        String(a.createdAt).localeCompare(String(b.createdAt))
      ))
        if (task.nodeId) next.set(task.nodeId, task);
      textTasks = next;
      const done = list.filter(
        (t) => ['completed', 'stale'].includes(t.status) && !syncedRuns.has(t.id)
      );
      if (done.length)
        try {
          if (await syncResults()) done.forEach((t) => syncedRuns.add(t.id));
        } catch (e) {
          notice('结果同步失败：' + (e.message || e), true);
        }
      if (!gesture) render();
    }
    async function editPrompt(id) {
      if (editDialog) return;
      if (currentNode()?.id === id && inspectorView?.openPrompt) {
        try {
          const dialog = await inspectorView.openPrompt();
          if (!dialog) return;
          trackEditor(dialog);
        } catch (e) {
          notice(e.message || String(e), true);
        }
        return;
      }
      return edit(id);
    }
    function trackEditor(dialog) {
      if (disposed) {
        dialog?.close?.();
        return;
      }
      editDialog = dialog?.el || dialog;
      editorHandle = dialog;
      const reset = () => {
        if (editDialog === dialog?.el || editDialog === dialog) {
          editDialog = null;
          editorHandle = null;
          inspectorSignature = '';
          render();
          applyPending();
        }
      };
      dialog?.el?.addEventListener('close', reset, { once: true });
      const close = dialog?.close;
      if (close)
        dialog.close = () => {
          close.call(dialog);
          reset();
        };
      if (dialog?.closed) reset();
    }
    async function edit(id) {
      if (editDialog) return;
      const n = data.nodes.find((x) => x.id === id);
      if (!n) return;

      if (!global.SJCanvasInspector?.open) return legacyEdit(id);
      selected = new Set([id]);
      selectedEdges.clear();
      render();
      editDialog = { opening: true };
      try {
        const dialog = await global.SJCanvasInspector.open(inspectorContext(n));
        trackEditor(dialog);
      } catch (e) {
        editDialog = null;
        notice(e.message || String(e), true);
      }
    }
    function legacyEdit(id) {
      if (editDialog) return;
      const n = data.nodes.find((x) => x.id === id);
      if (!n) return;
      const shade = doc.createElement('div');
      shade.className = 'sc-dialog-shade';
      const form = doc.createElement('form');
      form.className = 'sc-dialog';
      form.setAttribute('role', 'dialog');
      form.setAttribute('aria-modal', 'true');
      form.setAttribute('aria-label', '编辑画布节点');
      const title = doc.createElement('h3');
      title.textContent = `编辑${TYPES[n.type]}`;
      form.append(title);
      function field(label, multiline, value) {
        const l = doc.createElement('label');
        l.textContent = label;
        const input = doc.createElement(multiline ? 'textarea' : 'input');
        input.value = value || '';
        input.maxLength = multiline ? 200000 : 160;
        l.append(input);
        form.append(l);
        return input;
      }
      const linked = documentRef(n),
        name = field('名称', false, n.title),
        content = field(linked ? '来源文档内容（只读）' : '内容', true, nodeContent(n));
      let reference = null,
        assetRole = null;
      const upstream = data.edges
          .filter((e) => e.target === id)
          .map((e) => data.nodes.find((x) => x.id === e.source))
          .filter(Boolean),
        up = doc.createElement('p');
      up.textContent =
        '上游引用：' +
        (upstream
          .map((x) => (x.title || TYPES[x.type]) + (x.assetRole ? ' · ' + x.assetRole : ''))
          .join('；') || '无');
      form.append(up);
      if (n.type === 'image') {
        const l = doc.createElement('label');
        l.textContent = '素材用途';
        assetRole = doc.createElement('select');
        for (const [value, label] of [
          ['', '自动识别'],
          ['reference_image', '通用参考'],
          ['first_frame', '首帧'],
          ['last_frame', '尾帧'],
          ['character', '人物'],
          ['scene', '场景'],
          ['object', '道具']
        ]) {
          const o = doc.createElement('option');
          o.value = value;
          o.textContent = label;
          assetRole.append(o);
        }
        assetRole.value = n.assetRole || '';
        l.append(assetRole);
        form.append(l);
      }
      if (linked) {
        content.readOnly = true;
        const hint = doc.createElement('p');
        hint.textContent = '关联来源文档，正文在原环节编辑。此处可调整节点名称，原文会随来源刷新。';
        form.append(hint);
      }
      if (['image', 'audio', 'storyboard'].includes(n.type)) {
        const label = doc.createElement('label');
        label.textContent = n.type === 'storyboard' ? '关联图文分镜' : '关联已导入素材';
        reference = doc.createElement('select');
        const empty = doc.createElement('option');
        empty.value = '';
        empty.textContent = '暂不关联';
        reference.append(empty);
        const candidates =
          n.type === 'storyboard'
            ? project.shots || []
            : (project.assets || []).filter((a) => a.type === n.type);
        for (const item of candidates) {
          const o = doc.createElement('option');
          o.value = item.id;
          o.textContent = item.name || item.title || item.id;
          reference.append(o);
        }
        reference.value = n.refId || '';
        label.append(reference);
        form.append(label);
      }
      const buttons = doc.createElement('div');
      buttons.className = 'sc-dialog-buttons';
      const cancel = doc.createElement('button');
      cancel.type = 'button';
      cancel.textContent = '取消';
      const save = doc.createElement('button');
      save.type = 'submit';
      save.textContent = '保存节点';
      buttons.append(cancel, save);
      form.append(buttons);
      shade.append(form);
      element.append(shade);
      editDialog = shade;
      const close = () => {
        shade.remove();
        editDialog = null;
        element.focus();
        applyPending();
      };
      cancel.onclick = close;
      if (linked) {
        const source = doc.createElement('button');
        source.type = 'button';
        source.textContent = '打开来源';
        source.onclick = () => {
          close();
          openSource(n);
        };
        buttons.prepend(source);
      }
      shade.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      });
      form.onsubmit = (e) => {
        e.preventDefault();
        if (!name.value.trim()) {
          name.focus();
          return;
        }
        mutate(() => {
          n.title = name.value.trim();
          if (!linked) n.content = content.value;
          if (assetRole) {
            if (assetRole.value) n.assetRole = assetRole.value;
            else delete n.assetRole;
          }
          if (reference) {
            if (reference.value) n.refId = reference.value;
            else delete n.refId;
          }
        });
        close();
      };
      if (['image', 'audio'].includes(n.type) && textUI?.openAsset) {
        const archive = doc.createElement('button');
        archive.type = 'button';
        archive.textContent = '存入项目资产库';
        archive.onclick = async () => {
          try {
            if (!name.value.trim()) {
              name.focus();
              return;
            }
            form.requestSubmit();
            await flush();
            if (dirty) throw saveFailure('请先保存画布，再存入项目资产库。');
            await textUI.openAsset({
              node: clone(n),
              project: clone(project),
              onSaved: async () => {
                if (options.loadProject) {
                  project = await options.loadProject();
                  options.onProjectSynced?.(project);
                }
                render();
                notice('已存入本作品资产库，复用原素材。');
              }
            });
          } catch (e) {
            notice(e.message, true);
            options.onError?.(e);
          }
        };
        buttons.prepend(archive);
      }
      name.focus();
    }
    function edgeError(source, target) {
      if (source === target) return '不能把节点连接到自己。';
      const a = data.nodes.find((n) => n.id === source),
        b = data.nodes.find((n) => n.id === target);
      if (!a || !b) return '节点已不存在，请重新选择。';
      if (a.type === 'group' || b.type === 'group')
        return '分组只是整理节点的容器，不能作为素材输入或输出。';
      if (!(compatibility[a.type] || []).includes(b.type))
        return `${TYPES[a.type]}不能作为${TYPES[b.type]}的输入，请先连接到兼容的下一工序。`;
      if (data.edges.some((e) => e.source === source && e.target === target))
        return '这两个节点已经连接，无需重复连接。';
      const visited = new Set(),
        queue = [target];
      while (queue.length) {
        const id = queue.pop();
        if (id === source) return '这条连线会形成循环，请让工作流沿生产方向前进。';
        if (visited.has(id)) continue;
        visited.add(id);
        data.edges.filter((e) => e.source === id).forEach((e) => queue.push(e.target));
      }
      return null;
    }
    function connect(a, b) {
      const error = edgeError(a, b);
      if (error) {
        notice(error, true);
        return false;
      }
      mutate(() => data.edges.push({ id: uid(), source: a, target: b }));
      notice('已连接。');
      return true;
    }
    function connectSelection() {
      const ids = [...selected];
      if (ids.length === 2) connect(ids[0], ids[1]);
    }
    function setCanvasTool(value) {
      canvasTool = value;
      render();
    }
    function locate(id) {
      const n = data.nodes.find((node) => node.id === id);
      if (!n) return;
      selected = new Set([id]);
      selectedEdges.clear();
      const r = stage.getBoundingClientRect(),
        z = data.viewport.zoom;
      data.viewport.x = r.width / 2 - (n.x + W / 2) * z;
      data.viewport.y = r.height / 2 - (n.y + H / 2) * z;
      mark();
      render();
    }
    function findNext() {
      const query = searchInput.value.trim().toLocaleLowerCase();
      if (!query) return notice('输入节点标题或内容后查找。');
      const matches = data.nodes.filter((n) =>
        `${n.title}\n${nodeContent(n)}`.toLocaleLowerCase().includes(query)
      );
      if (!matches.length) return notice('没有找到匹配节点。');
      const previous = matches.findIndex((n) => selected.has(n.id));
      const index = (previous + 1) % matches.length;
      locate(matches[index].id);
      notice(`找到 ${matches.length} 个节点 · 当前 ${index + 1}：${matches[index].title}`);
    }
    async function copyNodes() {
      if (!selected.size || gesture || editDialog || copying) return;
      const requested = [...selected];
      copying = true;
      clipboard = null;
      updateTools();
      try {
        await flushWithInspector();
        if (disposed) return;
        const ids = selectionWithMembers(data, requested);
        clipboard = {
          nodes: clone(data.nodes.filter((n) => ids.has(n.id))),
          edges: clone(data.edges.filter((e) => ids.has(e.source) && ids.has(e.target))),
          selection: requested.filter((id) => ids.has(id))
        };
        pasteCount = 0;
        updateTools();
        notice(
          `已复制 ${clipboard.nodes.length} 个节点。Ctrl+V 粘贴到当前画布；图片与原文仍引用同一作品记录。`
        );
      } catch (error) {
        notice(error.message || String(error), true);
      } finally {
        copying = false;
        if (!disposed) updateTools();
      }
    }
    function insertCopy(source, ids, offset) {
      const copied = copySelection(source, ids, offset);
      if (
        data.nodes.length + copied.nodes.length > 2000 ||
        data.edges.length + copied.edges.length > 8000
      )
        throw new Error('复制后将超过画布节点或连线数量限制，请减少所选内容。');
      data.nodes.push(...copied.nodes);
      data.edges.push(...copied.edges);
      selected = new Set(copied.selection);
      selectedEdges.clear();
      return copied;
    }
    function pasteNodes() {
      if (copying) return notice('正在保存待复制的节点内容，请稍后粘贴。');
      if (!clipboard?.nodes.length || gesture || editDialog) return;
      try {
        const offset = 40 * (pasteCount + 1);
        mutate(() => insertCopy(clipboard, clipboard.selection, { x: offset, y: offset }));
        pasteCount++;
        notice('已粘贴节点与内部连线，可撤销；没有复制图片文件或提交生成任务。');
      } catch (error) {
        notice(error.message || String(error), true);
      }
    }
    function groupIds() {
      const groups = new Set(
        data.nodes.filter((n) => selected.has(n.id) && n.type === 'group').map((n) => n.id)
      );
      for (const n of data.nodes) {
        if (selected.has(n.id) && n.parentId) groups.add(n.parentId);
        if (n.type === 'group' && n.memberIds?.some((id) => selected.has(id))) groups.add(n.id);
      }
      return groups;
    }
    function ungroupSelection() {
      const groups = groupIds();
      if (!groups.size || gesture || editDialog) return;
      mutate(() => {
        const members = data.nodes
          .filter(
            (n) =>
              groups.has(n.parentId) ||
              data.nodes.some((g) => groups.has(g.id) && g.memberIds?.includes(n.id))
          )
          .map((n) => n.id);
        data.nodes = data.nodes.filter((n) => !groups.has(n.id));
        for (const n of data.nodes) {
          if (groups.has(n.parentId)) delete n.parentId;
          if (n.memberIds) n.memberIds = n.memberIds.filter((id) => !groups.has(id));
        }
        selected = new Set(members.filter((id) => !groups.has(id)));
        selectedEdges.clear();
      });
      notice('已解散分组，成员、连线与素材保留，可撤销。');
    }
    function arrangeSelection() {
      if (gesture || editDialog || !data.nodes.length) return;
      const ids = selectionWithMembers(
        data,
        selected.size ? selected : data.nodes.map((n) => n.id)
      );
      const memberIds = new Set();
      for (const n of data.nodes.filter((n) => ids.has(n.id))) {
        if (ids.has(n.parentId)) memberIds.add(n.id);
        if (n.type === 'group')
          for (const id of n.memberIds || []) if (ids.has(id)) memberIds.add(id);
      }
      const roots = data.nodes.filter((n) => ids.has(n.id) && !memberIds.has(n.id));
      const units = roots.map((n) => {
        const members = selectionWithMembers(data, [n.id]);
        return data.nodes.filter((v) => members.has(v.id));
      });
      if (!units.length) return;
      const origin = {
        x: Math.min(...units.flat().map((n) => n.x)),
        y: Math.min(...units.flat().map((n) => n.y))
      };
      const bounds = units.map((nodes) => ({
        minX: Math.min(...nodes.map((n) => n.x)),
        minY: Math.min(...nodes.map((n) => n.y)),
        maxX: Math.max(...nodes.map((n) => n.x + W)),
        maxY: Math.max(...nodes.map((n) => n.y + H))
      }));
      const width = Math.max(...bounds.map((b) => b.maxX - b.minX)) + 64,
        height = Math.max(...bounds.map((b) => b.maxY - b.minY)) + 64,
        columns = Math.ceil(Math.sqrt(units.length));
      const planned = units
        .map((nodes, index) => {
          const dx = origin.x + (index % columns) * width - bounds[index].minX,
            dy = origin.y + Math.floor(index / columns) * height - bounds[index].minY;
          return nodes.map((node) => ({ node, x: node.x + dx, y: node.y + dy }));
        })
        .flat();
      if (planned.some(({ x, y }) => Math.abs(x) > 1e6 || Math.abs(y) > 1e6))
        return notice('排列范围超出画布边界，请减少选择或先移近画布中心。', true);
      mutate(() =>
        planned.forEach(({ node, x, y }) => {
          node.x = x;
          node.y = y;
        })
      );
      fit();
      notice(`已排列 ${units.length} 个节点或分组，分组内部相对位置与连线保留，可撤销。`);
    }
    function openPanel(title) {
      if (editDialog || gesture) return null;
      const shade = doc.createElement('div'),
        panel = doc.createElement('section');
      shade.className = 'sc-dialog-shade';
      panel.className = 'sc-dialog';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', title);
      panel.setAttribute('aria-modal', 'true');
      const heading = doc.createElement('h3'),
        close = doc.createElement('button');
      heading.textContent = title;
      close.type = 'button';
      close.textContent = '关闭';
      panel.append(heading, close);
      shade.append(panel);
      element.append(shade);
      editDialog = shade;
      const dismiss = () => {
        shade.remove();
        if (editDialog === shade) editDialog = null;
        editorHandle = null;
        element.focus();
        applyPending();
      };
      close.onclick = dismiss;
      shade.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          dismiss();
        }
        if (e.key === 'Tab') {
          const items = [...panel.querySelectorAll('button,input,select,textarea,a[href]')].filter(
            (n) => !n.disabled
          );
          const next = e.shiftKey ? items[items.length - 1] : items[0];
          if (
            (e.shiftKey && doc.activeElement === items[0]) ||
            (!e.shiftKey && doc.activeElement === items[items.length - 1])
          ) {
            e.preventDefault();
            next?.focus();
          }
        }
      });
      shade.addEventListener('click', (e) => {
        if (e.target === shade) dismiss();
      });
      editorHandle = { close: dismiss };
      close.focus();
      return { panel, close: dismiss };
    }
    function openShortcuts() {
      const d = openPanel('REIGNIX 画布快捷键');
      if (!d) return;
      const list = doc.createElement('dl');
      for (const [key, value] of [
        ['Ctrl / ⌘ + C、V', '复制、粘贴节点和内部连线（当前画布）'],
        ['Alt + 拖动节点', '拖出副本；Esc 取消'],
        ['Ctrl / ⌘ + G', '分组；加 Shift 解组'],
        ['Ctrl / ⌘ + F', '搜索标题与内容'],
        ['Ctrl / ⌘ + A', '选择全部节点'],
        ['Ctrl / ⌘ + Z、Shift + Z', '撤销、重做'],
        ['Ctrl / ⌘ + S', '保存作品画布'],
        ['Delete / Backspace', '删除所选节点或连线'],
        ['V / H', '选择 / 拖动工具'],
        ['右键拖动 / 滚轮', '框选 / 缩放']
      ]) {
        const term = doc.createElement('dt'),
          description = doc.createElement('dd');
        term.textContent = key;
        description.textContent = value;
        list.append(term, description);
      }
      d.panel.append(list);
    }
    async function openImageLibrary() {
      if (gesture || editDialog) return;
      try {
        await flushWithInspector();
        if (options.loadProject) await updateProject(await options.loadProject());
        if (disposed) return;
        const d = openPanel('本作品图片');
        if (!d) return;
        const search = doc.createElement('input'),
          category = doc.createElement('select'),
          list = doc.createElement('div');
        search.type = 'search';
        search.placeholder = '搜索图片名称';
        search.setAttribute('aria-label', '搜索图片名称');
        category.setAttribute('aria-label', '图片类别');
        for (const [value, label] of [
          ['', '全部图片'],
          ['character', '角色'],
          ['scene', '场景'],
          ['object', '道具']
        ]) {
          const option = doc.createElement('option');
          option.value = value;
          option.textContent = label;
          category.append(option);
        }
        list.className = 'sc-image-list';
        const paint = () => {
          list.replaceChildren();
          const query = search.value.trim().toLocaleLowerCase();
          const assets = (project.assets || []).filter(
            (a) =>
              a.type === 'image' &&
              (!category.value || a.library?.category === category.value) &&
              `${a.library?.name || ''} ${a.name || ''}`.toLocaleLowerCase().includes(query)
          );
          if (!assets.length) {
            const p = doc.createElement('p');
            p.textContent = '暂无匹配图片。可先在素材库导入，或在图片节点生成。';
            list.append(p);
          }
          for (const asset of assets) {
            const item = doc.createElement('article'),
              add = doc.createElement('button'),
              name = doc.createElement('p');
            name.textContent = asset.library?.name || asset.name || asset.id;
            const url = options.assetUrl?.(asset.id, project.id);
            if (url) {
              const image = doc.createElement('img');
              image.src = url;
              image.alt = name.textContent;
              image.loading = 'lazy';
              item.append(image);
            }
            add.type = 'button';
            add.textContent = '放入画布';
            add.dataset.assetId = asset.id;
            add.onclick = () => {
              if (data.nodes.length >= 2000) return notice('画布已达到节点数量限制。', true);
              const id = uid(),
                role = ['character', 'scene', 'object'].includes(asset.library?.category)
                  ? asset.library.category
                  : 'reference_image';
              mutate(() => {
                data.nodes.push({
                  id,
                  type: 'image',
                  title: name.textContent.slice(0, 300),
                  content: '',
                  refId: asset.id,
                  assetRole: role,
                  ...findOpenPosition(data.nodes)
                });
                selected = new Set([id]);
                selectedEdges.clear();
              });
              d.close();
              locate(id);
              notice('已引用本作品图片，文件与资产记录没有复制。');
            };
            item.append(name, add);
            list.append(item);
          }
        };
        search.addEventListener('input', paint);
        category.addEventListener('change', paint);
        d.panel.append(search, category, list);
        paint();
        search.focus();
      } catch (error) {
        notice(error.message || String(error), true);
      }
    }
    function groupSelection() {
      const members = data.nodes.filter((n) => selected.has(n.id) && n.type !== 'group');
      if (members.length < 2) {
        notice('请选择至少两个普通节点再分组。', true);
        return;
      }
      mutate(() => {
        const id = uid(),
          ids = new Set(members.map((n) => n.id));
        for (const n of data.nodes) {
          if (n.memberIds) n.memberIds = n.memberIds.filter((id) => !ids.has(id));
          if (ids.has(n.id)) delete n.parentId;
        }
        data.nodes.push({
          id,
          type: 'group',
          title: `分组 · ${members.length} 个节点`,
          content: '拖动此分组时，成员一起移动。删除分组只移除分组卡，不删除成员。',
          memberIds: [...ids],
          x: Math.min(...members.map((n) => n.x)),
          y: Math.min(...members.map((n) => n.y)) - H - 32
        });
        selected = new Set([id]);
      });
    }
    function disconnectSelection() {
      const ids = new Set(
        data.edges
          .filter(
            (e) => selectedEdges.has(e.id) || selected.has(e.source) || selected.has(e.target)
          )
          .map((e) => e.id)
      );
      if (!ids.size) {
        notice('请先点击连线，或选择一个已有连线的节点。');
        return;
      }
      mutate(() => {
        data.edges = data.edges.filter((e) => !ids.has(e.id));
        selectedEdges.clear();
      });
      notice('已断开 ' + ids.size + ' 条连线，可撤销。');
    }
    function deleteSelection() {
      if (selectedEdges.size && !selected.size) {
        disconnectSelection();
        return;
      }
      if (!selected.size) return;
      mutate(() => {
        data.nodes = data.nodes
          .filter((n) => !selected.has(n.id))
          .map((n) => {
            const result = { ...n };
            if (n.memberIds) result.memberIds = n.memberIds.filter((id) => !selected.has(id));
            if (selected.has(n.parentId)) delete result.parentId;
            return result;
          });
        data.edges = data.edges.filter((e) => !selected.has(e.source) && !selected.has(e.target));
        selected.clear();
        selectedEdges.clear();
      });
      notice('已删除所选节点及其连线，可撤销。');
    }
    function travel(forward) {
      const src = forward ? redo : undo,
        dst = forward ? undo : redo;
      if (!src.length || gesture) return;
      dst.push(clone(data));
      data = src.pop();
      selectedEdges.clear();
      selected = new Set([...selected].filter((id) => data.nodes.some((n) => n.id === id)));
      mark();
      render();
    }
    function zoomAt(factor, point) {
      const r = stage.getBoundingClientRect(),
        p = point || { x: r.width / 2, y: r.height / 2 },
        v = data.viewport,
        z = Math.max(0.2, Math.min(2.5, v.zoom * factor));
      if (z === v.zoom) return;
      data.viewport = {
        x: p.x - ((p.x - v.x) * z) / v.zoom,
        y: p.y - ((p.y - v.y) * z) / v.zoom,
        zoom: z
      };
      mark();
      render();
    }
    function fit() {
      if (!data.nodes.length) {
        data.viewport = { x: 40, y: 40, zoom: 1 };
        mark();
        render();
        return;
      }
      const r = stage.getBoundingClientRect(),
        minX = Math.min(...data.nodes.map((n) => n.x)),
        minY = Math.min(...data.nodes.map((n) => n.y)),
        maxX = Math.max(...data.nodes.map((n) => n.x + W)),
        maxY = Math.max(...data.nodes.map((n) => n.y + H)),
        z = Math.max(
          0.2,
          Math.min(1.3, (r.width - 80) / (maxX - minX), (r.height - 80) / (maxY - minY))
        );
      data.viewport = {
        x: r.width / 2 - ((minX + maxX) / 2) * z,
        y: r.height / 2 - ((minY + maxY) / 2) * z,
        zoom: z
      };
      mark();
      render();
    }
    function down(e) {
      if (!canEdit() || editDialog || gesture || e.button > 2 || e.button === 1) return;
      const edgeEl = e.target.closest('[data-edge]');
      if (edgeEl) {
        e.preventDefault();
        element.focus();
        selected.clear();
        if (e.ctrlKey || e.shiftKey) {
          if (selectedEdges.has(edgeEl.dataset.edge)) selectedEdges.delete(edgeEl.dataset.edge);
          else selectedEdges.add(edgeEl.dataset.edge);
        } else selectedEdges = new Set([edgeEl.dataset.edge]);
        render();
        notice('连线已选中；点击“断开连线”或按 Delete，可撤销。');
        return;
      }
      const nodeEl = e.target.closest('.sc-node'),
        port = e.target.closest('.sc-port'),
        point = worldPoint(e);
      if (e.target.closest('button,video,audio,input,textarea,select') && !port) return;
      e.preventDefault();
      element.focus();
      if (port?.dataset.port === 'in') {
        selected.clear();
        selectedEdges = new Set(
          data.edges.filter((edge) => edge.target === port.dataset.node).map((edge) => edge.id)
        );
        render();
        notice(
          selectedEdges.size
            ? '已选中此节点的 ' + selectedEdges.size + ' 条输入连线，点击“断开连线”或按 Delete。'
            : '这个输入端口还没有连线；从上游右侧端口拖到这里可连接。'
        );
        return;
      }
      selectedEdges.clear();
      pointerCaptureTarget = nodeEl && !port && e.button === 0 ? nodeEl : stage;
      try {
        pointerCaptureTarget.setPointerCapture(e.pointerId);
      } catch {}
      if (e.button === 2 || (!nodeEl && (e.ctrlKey || canvasTool === 'select'))) {
        const p = localPoint(e),
          box = doc.createElement('div');
        box.className = 'sc-box';
        stage.append(box);
        gesture = {
          kind: 'box',
          start: p,
          point,
          box,
          base: e.shiftKey ? new Set(selected) : new Set(),
          pointer: e.pointerId
        };
        return;
      }
      if (port) {
        gesture = { kind: 'wire', source: port.dataset.node, current: point, pointer: e.pointerId };
        render();
        return;
      }
      if (nodeEl) {
        const id = nodeEl.dataset.node;
        if (e.ctrlKey || e.shiftKey) {
          if (selected.has(id)) selected.delete(id);
          else selected.add(id);
        } else if (!selected.has(id)) selected = new Set([id]);
        const moveIds = new Set(selected),
          pending = [...selected];
        while (pending.length) {
          const parent = pending.pop(),
            n = data.nodes.find((x) => x.id === parent);
          if (n?.type !== 'group') continue;
          const children = [
            ...(n.memberIds || []),
            ...data.nodes.filter((x) => x.parentId === parent).map((x) => x.id)
          ];
          for (const child of children)
            if (!moveIds.has(child)) {
              moveIds.add(child);
              pending.push(child);
            }
        }
        gesture = {
          kind: 'nodes',
          start: point,
          before: clone(data),
          selectionBefore: [...selected],
          copyOnDrag: e.altKey,
          moveIds,
          orig: new Map(
            data.nodes.filter((n) => moveIds.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }])
          ),
          pointer: e.pointerId
        };
        render();
        return;
      }
      if (!e.shiftKey) selected.clear();
      gesture = {
        kind: 'pan',
        start: localPoint(e),
        initial: { ...data.viewport },
        pointer: e.pointerId
      };
      render();
    }
    function move(e) {
      if (!gesture || gesture.pointer !== e.pointerId) return;
      e.preventDefault();
      const g = gesture,
        p = worldPoint(e);
      if (g.kind === 'nodes') {
        if (g.copyOnDrag && !g.copied) {
          if (Math.hypot(p.x - g.start.x, p.y - g.start.y) * data.viewport.zoom < 3) return;
          try {
            insertCopy(g.before, g.selectionBefore, { x: 0, y: 0 });
            g.moveIds = selectionWithMembers(data, selected);
            g.orig = new Map(
              data.nodes.filter((n) => g.moveIds.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }])
            );
            g.copied = true;
          } catch (error) {
            up({ pointerId: g.pointer }, true);
            notice(error.message || String(error), true);
            return;
          }
        }
        for (const n of data.nodes) {
          const o = g.orig.get(n.id);
          if (o) {
            n.x = Math.max(-1e6, Math.min(1e6, Math.round(o.x + p.x - g.start.x)));
            n.y = Math.max(-1e6, Math.min(1e6, Math.round(o.y + p.y - g.start.y)));
          }
        }
        scheduleRender();
      } else if (g.kind === 'pan') {
        const q = localPoint(e);
        data.viewport.x = g.initial.x + q.x - g.start.x;
        data.viewport.y = g.initial.y + q.y - g.start.y;
        scheduleRender();
      } else if (g.kind === 'box') {
        const q = localPoint(e),
          left = Math.min(q.x, g.start.x),
          top = Math.min(q.y, g.start.y),
          width = Math.abs(q.x - g.start.x),
          height = Math.abs(q.y - g.start.y);
        Object.assign(g.box.style, {
          left: `${left}px`,
          top: `${top}px`,
          width: `${width}px`,
          height: `${height}px`
        });
        const v = data.viewport;
        selected = new Set(g.base);
        for (const n of data.nodes) {
          const nx = n.x * v.zoom + v.x,
            ny = n.y * v.zoom + v.y;
          if (
            nx <= left + width &&
            nx + W * v.zoom >= left &&
            ny <= top + height &&
            ny + H * v.zoom >= top
          )
            selected.add(n.id);
        }
        scheduleRender();
      } else if (g.kind === 'wire') {
        g.current = p;
        let nearest = null,
          best = 32;
        for (const n of data.nodes) {
          if (n.id === g.source || n.type === 'group') continue;
          const distance = Math.hypot(
            (p.x - n.x) * data.viewport.zoom,
            (p.y - n.y - H / 2) * data.viewport.zoom
          );
          if (distance < best) {
            best = distance;
            nearest = n.id;
          }
        }
        g.snap = nearest;
        scheduleRender();
      }
    }
    function up(e, cancel = false) {
      if (!gesture || gesture.pointer !== e.pointerId) return;
      const g = gesture;
      gesture = null;
      try {
        pointerCaptureTarget?.releasePointerCapture(e.pointerId);
      } catch {}
      pointerCaptureTarget = null;
      if (g.kind === 'box') {
        g.box.remove();
        render();
        applyPending();
        return;
      }
      if (cancel) {
        if (g.before) data = g.before;
        if (g.selectionBefore) selected = new Set(g.selectionBefore);
        if (g.initial) data.viewport = g.initial;
        render();
        applyPending();
        return;
      }
      if (g.kind === 'nodes') {
        if (JSON.stringify(data) !== JSON.stringify(g.before)) {
          record(g.before);
          mark();
        }
      }
      if (g.kind === 'pan' && JSON.stringify(g.initial) !== JSON.stringify(data.viewport)) mark();
      if (g.kind === 'wire') {
        if (g.snap) connect(g.source, g.snap);
        else notice('已取消连线。也可以依次选择两个节点，再点击“连接所选”。');
      }
      render();
      applyPending();
    }
    listen(stage, 'pointerdown', down);
    listen(stage, 'pointermove', move);
    listen(stage, 'pointerup', (e) => up(e, !canEdit()));
    listen(stage, 'pointercancel', (e) => up(e, true));
    listen(stage, 'lostpointercapture', (e) => {
      if (gesture) up(e, true);
    });
    listen(stage, 'contextmenu', (e) => e.preventDefault());
    listen(
      stage,
      'wheel',
      (e) => {
        if (editDialog || !canEdit()) return;
        e.preventDefault();
        if (gesture) return;
        zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, localPoint(e));
      },
      { passive: false }
    );
    listen(element, 'keydown', (e) => {
      if (
        editDialog ||
        e.target.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)
      )
        return;
      if (gesture && e.key !== 'Escape') return;
      const shortcut = e.ctrlKey || e.metaKey;
      const changesCanvas =
        ['Delete', 'Backspace'].includes(e.key) ||
        (shortcut && ['z', 'y', 's', 'v', 'g'].includes(e.key.toLowerCase()));
      if (changesCanvas && !canEdit()) {
        e.preventDefault();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelection();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        travel(e.shiftKey);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        travel(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selected = new Set(data.nodes.map((n) => n.id));
        selectedEdges.clear();
        render();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flushWithInspector().catch((error) => notice(error.message || String(error), true));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        void copyNodes();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        pasteNodes();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (e.shiftKey) ungroupSelection();
        else groupSelection();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        ['v', 'h'].includes(e.key.toLowerCase())
      ) {
        e.preventDefault();
        setCanvasTool(e.key.toLowerCase() === 'v' ? 'select' : 'pan');
      } else if (e.key === 'Escape') {
        if (gesture) {
          up({ pointerId: gesture.pointer }, true);
          return;
        }
        if (focused) {
          toggleFocus(false);
          return;
        }
        selected.clear();
        selectedEdges.clear();
        render();
      }
    });
    notice(recoveryNotice || '可直接拖动节点；连线靠近输入端口会吸附。右键拖动空白处可以框选。');
    render();
    if (mediaUI?.watch)
      stopWatching = mediaUI.watch(project.id, async (list) => {
        if (disposed) return;
        const next = new Map();
        for (const task of [...list].sort((a, b) =>
          String(a.createdAt).localeCompare(String(b.createdAt))
        ))
          if (task.nodeId) next.set(task.nodeId, task);
        tasks = next;
        const done = [...next.values()].filter(
          (t) => t.status === 'complete' && !syncedMedia.has(t.id)
        );
        if (done.length)
          try {
            if (await syncResults()) done.forEach((t) => syncedMedia.add(t.id));
          } catch (e) {
            notice(`产物已生成，但刷新项目失败：${e.message || e}`, true);
          }
        if (!gesture) render();
      });
    if (textUI?.watch) stopTextWatching = textUI.watch(project.id, syncTextRuns);
    async function updateProject(latest) {
      if (
        disposed ||
        latest?.id !== project.id ||
        Number(latest.revision) < Number(project.revision)
      )
        return false;
      if (gesture || editDialog || saving || syncing) {
        if (!pendingProject || Number(latest.revision) >= Number(pendingProject.revision))
          pendingProject = latest;
        return false;
      }
      const merged = mergeCanvas(savedBase, data, latest.canvas || savedBase),
        changed = JSON.stringify(data) !== JSON.stringify(merged);
      data = merged;
      savedBase = clone(latest.canvas || savedBase);
      project = latest;
      options.onProjectSynced?.(latest);
      dirty = JSON.stringify(data) !== JSON.stringify(savedBase);
      checkpointCanvas();
      if (changed) {
        undo = [];
        redo = [];
        selected = new Set([...selected].filter((id) => data.nodes.some((n) => n.id === id)));
        selectedEdges = new Set(
          [...selectedEdges].filter((id) => data.edges.some((e) => e.id === id))
        );
      }
      render();
      if (dirty) await flush();
      return true;
    }
    function applyPending() {
      if (!pendingProject || disposed || gesture || editDialog || saving || syncing) return;
      const fresh = pendingProject;
      pendingProject = null;
      if (Number(fresh.revision) < Number(project.revision)) return;
      void updateProject(fresh).catch((e) => notice('后台结果未覆盖当前编辑：' + e.message, true));
    }
    return {
      flush: flushWithInspector,
      getCanvas: () => clone(data),
      getState: () => ({
        dirty: dirty || Boolean(inspectorView?.changed),
        saving,
        selection: [...selected],
        edgeSelection: [...selectedEdges],
        focused,
        editing: Boolean(editDialog),
        gesture: Boolean(gesture)
      }),
      updateProject,
      destroy() {
        clearTimeout(timer);
        if (renderFrame !== null) global.cancelAnimationFrame(renderFrame);
        stopWatching?.();
        stopTextWatching?.();
        mediaDialog?.close?.();
        textDialog?.close?.();
        inspectorView?.dispose?.();
        listeners.forEach((fn) => fn());
        if (gesture?.box) gesture.box.remove();
        gesture = null;
        disposed = true;
        editorHandle?.close?.();
        editorHandle = null;
        editDialog?.remove?.();
        element.innerHTML = '';
        element.classList.remove('sj-canvas', 'sc-focused');
      }
    };
  }
  global.CanvasView = {
    mount,
    nodeTypes: TYPES,
    compatibility: COMPAT,
    findOpenPosition,
    copySelection,
    selectionWithMembers
  };
})(window);
