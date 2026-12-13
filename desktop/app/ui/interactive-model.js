(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.SJInteractiveModel = factory();
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  'use strict';
  function reject(message) {
    throw Object.assign(new Error(message), { code: 'invalid_interactive_drama' });
  }
  function list(value, limit, name) {
    if (!Array.isArray(value) || value.length > limit) reject(name + '格式或数量不正确。');
    return value;
  }
  function string(value, max, name) {
    if (typeof value !== 'string' || value.length > max || value.includes('\0'))
      reject(name + '超过长度或格式不正确。');
    return value;
  }
  function id(value) {
    if (
      typeof value !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value) ||
      value === 'prototype' ||
      Object.hasOwn(Object.prototype, value)
    )
      reject('场景或素材标识无效。');
    return value;
  }
  function unique(rows, name) {
    if (new Set(rows.map((row) => row.id)).size !== rows.length) reject(name + '标识重复。');
  }
  function story(input) {
    if (!input || typeof input !== 'object') reject('缺少故事。');
    const nodes = list(input.nodes, 100, '场景').map((node) => {
      if (!node || typeof node !== 'object') reject('场景格式无效。');
      return {
        id: id(node.id),
        title: string(node.title, 160, '场景名'),
        body: string(node.body, 12000, '场景正文'),
        script: string(node.script, 18000, '分支剧本'),
        choices: list(node.choices, 8, '场景选项').map((c) => {
          if (!c || typeof c !== 'object') reject('选项格式无效。');
          return { label: string(c.label, 200, '选项'), to: c.to === '' ? '' : id(c.to) };
        })
      };
    });
    unique(nodes, '场景');
    return { startId: input.startId === '' ? '' : id(input.startId), nodes };
  }
  function issues(graph) {
    const messages = new Set(),
      nodes = new Map(graph.nodes.map((n) => [n.id, n])),
      seen = new Set(),
      visiting = new Set();
    if (!nodes.has(graph.startId)) messages.add('请选择一个现有场景作为开场。');
    for (const n of graph.nodes) {
      const name = n.title.trim() || '未命名场景';
      if (!n.title.trim() || !n.body.trim())
        messages.add('请补齐「' + name + '」的场景名称和故事正文。');
      const labels = new Set();
      for (const c of n.choices) {
        const label = c.label.trim();
        if (!label) messages.add('「' + name + '」有选项尚未填写行动。');
        if (label && labels.has(label)) messages.add('「' + name + '」有同名选项。');
        labels.add(label);
        if (!nodes.has(c.to))
          messages.add('请给「' + name + '」的选项「' + (label || '未命名') + '」选择有效去向。');
      }
    }
    function visit(key) {
      const n = nodes.get(key);
      if (!n) return;
      if (visiting.has(key)) {
        messages.add('「' + n.title + '」所在路径形成循环，请为观众接向结局。');
        return;
      }
      if (seen.has(key)) return;
      seen.add(key);
      visiting.add(key);
      for (const c of n.choices) visit(c.to);
      visiting.delete(key);
    }
    visit(graph.startId);
    for (const n of graph.nodes)
      if (!seen.has(n.id)) messages.add('从开场走不到「' + n.title + '」。');
    if (!graph.nodes.some((n) => seen.has(n.id) && !n.choices.length))
      messages.add('请保留至少一个从开场能走到的结局。');
    if (
      !graph.nodes.some(
        (n) =>
          seen.has(n.id) && new Set(n.choices.map((c) => c.to).filter((k) => nodes.has(k))).size > 1
      )
    )
      messages.add('请给至少一个场景设置通往不同场景的两个行动。');
    return [...messages];
  }
  function blank() {
    return {
      schema: 1,
      draft: {
        startId: 'opening',
        nodes: [{ id: 'opening', title: '开场', body: '', script: '', choices: [] }]
      },
      versions: []
    };
  }
  function checkGraph(graph) {
    const errors = issues(graph);
    if (errors.length) reject(errors.join(' '));
  }
  function clips(value, assets, remap = (x) => x) {
    const found = new Map(assets.map((a) => [a.id, a]));
    const result = list(value, 80, '场景镜头').map((c) => {
      if (!c || typeof c !== 'object') reject('镜头数据不完整。');
      const assetId = id(remap(id(c.assetId))),
        asset = found.get(assetId);
      if (!asset || !['image', 'video'].includes(asset.type))
        reject('请选择本作品已导入的图片或视频。');
      const start = c.inPoint,
        end = c.outPoint;
      if (
        !Number.isFinite(start) ||
        start < 0 ||
        start > 86400 ||
        (end !== null && (!Number.isFinite(end) || end <= start || end > 86400))
      )
        reject('出点须晚于入点，时间范围为 0 至 86400 秒。');
      if (asset.type === 'image' && start !== 0) reject('图片请使用从零开始的展示时长。');
      if (
        asset.type === 'video' &&
        Number.isFinite(asset.duration) &&
        asset.duration > 0 &&
        (start >= asset.duration || (end !== null && end > asset.duration + 0.05))
      )
        reject('剪辑时间超出了原视频长度。');
      if (typeof c.muted !== 'boolean') reject('镜头静音设置无效。');
      return {
        id: id(c.id),
        assetId,
        inPoint: start,
        outPoint: end,
        caption: string(c.caption, 1500, '镜头字幕'),
        muted: c.muted
      };
    });
    unique(result, '镜头');
    return result;
  }
  function normalize(value, assets, remap) {
    if (!value || value.schema !== 1) reject('当前版本无法读取这份互动剧作品。');
    const draft = story(value.draft);
    const versions = list(value.versions, 40, '已采用版本').map((v, i) => {
      if (v?.number !== i + 1) reject('故事版本顺序不正确。');
      const graph = story(v.story);
      checkGraph(graph);
      const tracks = {};
      if (!v.tracks || Array.isArray(v.tracks) || typeof v.tracks !== 'object')
        reject('分支镜头格式无效。');
      const nodes = new Set(graph.nodes.map((n) => n.id));
      for (const [key, items] of Object.entries(v.tracks)) {
        if (!nodes.has(key)) reject('镜头对应的场景不存在。');
        tracks[key] = clips(items, assets, remap);
      }
      return { number: v.number, story: graph, tracks };
    });
    const result = { schema: 1, draft, versions };
    if (value.sourceNovel !== undefined) {
      const source = value.sourceNovel;
      if (!Number.isSafeInteger(source?.revision) || source.revision < 1)
        reject('互动故事的来源版本无效。');
      result.sourceNovel = { title: string(source.title, 200, '来源名称'), revision: source.revision,
        content: string(source.content, 2000000, '来源正文') };
    }
    return result;
  }
  function change(state, action, assets) {
    if (!action || typeof action !== 'object') reject('未指定互动剧操作。');
    if (action.type === 'draft') {
      state.draft = story(action.story);
      return;
    }
    if (action.type === 'adopt') {
      const graph = story(action.story);
      checkGraph(graph);
      state.draft = graph;
      const previous = state.versions.at(-1);
      if (previous && JSON.stringify(previous.story) === JSON.stringify(graph)) return;
      if (state.versions.length >= 40) reject('本作品已保存 40 版，可导出项目包后新建作品。');
      const tracks = {};
      for (const node of graph.nodes) {
        const old = previous?.story.nodes.find((n) => n.id === node.id);
        if (old && JSON.stringify(old) === JSON.stringify(node) && previous.tracks[node.id])
          tracks[node.id] = JSON.parse(JSON.stringify(previous.tracks[node.id]));
      }
      state.versions.push({
        number: state.versions.length + 1,
        story: JSON.parse(JSON.stringify(graph)),
        tracks
      });
      return;
    }
    if (action.type === 'track') {
      const v = state.versions.find((v) => v.number === action.version);
      if (!v || !v.story.nodes.some((n) => n.id === action.nodeId))
        reject('请重新选择已采用的版本和场景。');
      v.tracks[action.nodeId] = clips(action.clips, assets);
      return;
    }
    reject('未知的互动剧操作。');
  }
  return { blank, story, issues, normalize, change };
});
