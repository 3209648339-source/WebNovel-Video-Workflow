(function (global) {
  'use strict';
  const pages = {
    'interactive-story': '互动剧故事',
    'interactive-script': '互动剧剧本',
    'interactive-production': '互动剧创作',
    'interactive-edit': '互动剧剪辑'
  };
  const memory = new Map(),
    model = global.SJInteractiveModel;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const makeId = () => global.crypto.randomUUID();
  function node(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function mount(hooks) {
    const { root, route, command } = hooks;
    let project,
      graph,
      selection,
      version,
      notice,
      area,
      player,
      disposed = false,
      busy = false,
      errorText = '',
      dirty = 0,
      saved = 0,
      timer,
      queue = Promise.resolve(),
      seenError = false,
      cutDraft = null,
      saving = null;
    let recovery;
    root.replaceChildren();
    const shell = node('section', undefined, 'id-workbench');
    root.append(shell);
    const active = () => !disposed && shell.isConnected;
    const call = (op, args) => command(op, args);
    function report(msg, bad = false) {
      errorText = msg;
      if (!active() || !notice) return;
      notice.textContent = msg;
      notice.classList.toggle('id-alert', bad);
      notice.setAttribute('role', bad ? 'alert' : 'status');
    }
    function handle(fn) {
      return async () => {
        if (busy || !active()) return;
        busy = true;
        try {
          await fn();
        } catch (e) {
          report(e.message || String(e), true);
        } finally {
          busy = false;
        }
      };
    }
    function btn(label, fn, primary = false) {
      const b = node('button', label, primary ? 'primary' : '');
      b.type = 'button';
      b.addEventListener('click', handle(fn));
      return b;
    }
    function buttons(...items) {
      const row = node('div', undefined, 'id-actions');
      row.append(...items);
      return row;
    }
    function field(label, input) {
      const box = node('label', undefined, 'id-field');
      input.setAttribute('aria-label', label);
      box.append(node('span', label), input);
      return box;
    }
    function input(value, cb, multiline = false) {
      const x = node(multiline ? 'textarea' : 'input');
      if (!multiline) x.type = 'text';
      x.value = value;
      x.addEventListener('input', () => cb(x.value));
      return x;
    }
    function select(rows, value, cb) {
      const s = node('select');
      for (const [v, n] of rows) {
        const o = node('option', n);
        o.value = v;
        s.append(o);
      }
      s.value = value;
      s.addEventListener('change', () => {
        Promise.resolve(cb(s.value)).catch((e) => {
          s.value = value;
          report(e.message, true);
        });
      });
      return s;
    }
    function replaceProject(next) {
      project = next;
      hooks.onProjectSaved?.(next);
    }
    function readRecovery(kind, fallback) {
      const checkpoint = window.SJEditorRecovery?.bind({ kind, projectId: project.id });
      const entry = { checkpoint, raw: null, blocked: false, data: fallback };
      if (!checkpoint) return entry;
      try {
        const restored = checkpoint.read();
        if (restored) {
          if (restored.basis !== project.revision) {
            entry.blocked = true;
            report('已保留其他版本的本机互动剧草稿，当前作品版本未被覆盖。', true);
          } else {
            entry.raw = restored.raw;
            entry.data = restored.data;
          }
        }
      } catch (error) {
        entry.blocked = true;
        report(error.message, true);
      }
      return entry;
    }
    function keepRecovery(entry, data) {
      if (!entry?.checkpoint) return;
      if (entry.blocked) {
        report('已保留其他版本的本机草稿，请使用作品保存按钮。', true);
        return;
      }
      try {
        entry.raw = entry.checkpoint.save(project.revision, data);
      } catch (error) {
        report(error.message, true);
      }
    }
    function clearRecovery(entry, raw) {
      if (!raw) return;
      try {
        entry.checkpoint.clear(raw);
        if (entry.raw === raw) entry.raw = null;
      } catch (error) {
        report(error.message, true);
      }
    }
    function persist(action) {
      const job = queue.then(async () => {
        const next = await call('project.save', {
          id: project.id,
          expectedRevision: project.revision,
          patch: { interactiveDrama: action }
        });
        replaceProject(next);
        return next;
      });
      queue = job.catch(() => {});
      return job;
    }
    function edit() {
      dirty++;
      seenError = false;
      clearTimeout(timer);
      report('草稿有修改，正在保存…');
      keepRecovery(recovery?.story, graph);
      timer = setTimeout(() => flush().catch((e) => report(e.message, true)), 600);
    }
    async function flush() {
      clearTimeout(timer);
      if (saving) {
        await saving;
        return flush();
      }
      if (!project) return;
      if (cutDraft) {
        const copy = cutDraft, raw = recovery?.track.raw;
        saving = persist({
          type: 'track',
          version: copy.version,
          nodeId: copy.nodeId,
          clips: clone(copy.clips)
        });
        try {
          await saving;
          if (cutDraft === copy) {
            cutDraft = null;
            clearRecovery(recovery?.track, raw);
          } else keepRecovery(recovery?.track, cutDraft);
          if (dirty !== saved) keepRecovery(recovery?.story, graph);
        } finally {
          saving = null;
        }
        return flush();
      }
      if (dirty === saved) {
        await queue;
        return;
      }
      const mark = dirty,
        snapshot = clone(graph),
        raw = recovery?.story.raw;
      try {
        saving = persist({ type: 'draft', story: snapshot });
        await saving;
        saved = Math.max(saved, mark);
        seenError = false;
        if (dirty === saved) {
          report('当前草稿已保存在本机。');
          clearRecovery(recovery?.story, raw);
        } else keepRecovery(recovery?.story, graph);
      } catch (e) {
        seenError = true;
        report(e.message, true);
        throw e;
      } finally {
        saving = null;
      }
      if (dirty !== saved) await flush();
    }
    function remember() {
      if (project) memory.set(project.id, { selection, version });
    }
    async function rememberScene(key) {
      await flush();
      selection = key;
      remember();
      render();
    }
    async function go(to) {
      await flush();
      remember();
      await hooks.onOpenProject(project.id, to);
    }
    async function refresh() {
      replaceProject(await call('project.get', { id: project.id }));
      graph = clone(project.interactiveDrama.draft);
      dirty = saved = 0;
    }
    function frame() {
      player?.destroy();
      player = null;
      shell.replaceChildren();
      const header = node('header', undefined, 'id-head');
      const labels = node('div');
      labels.append(node('p', project?.name || '互动剧', 'id-meta'), node('h2', pages[route]));
      header.append(labels);
      if (project)
        header.append(
          btn('切换作品', async () => {
            await flush();
            await library();
          })
        );
      shell.append(header);
      notice = node('p', '', 'id-notice');
      notice.setAttribute('aria-live', 'polite');
      shell.append(notice);
      if (errorText) report(errorText, seenError);
      area = node('div', undefined, 'id-area');
      shell.append(area);
    }
    async function library() {
      project = null;
      graph = null;
      errorText = '';
      frame();
      const list = hooks.getProjects
        ? await hooks.getProjects()
        : (await call('app.state', {})).projects;
      if (!active()) return;
      area.append(node('h3', '打开互动作品'));
      const choices = node('div', undefined, 'id-work-list');
      for (const item of list.filter((x) => x.interactiveDrama)) {
        choices.append(btn(item.name, () => hooks.onOpenProject(item.id, route)));
      }
      if (!choices.children.length)
        choices.append(node('p', '还没有互动作品。先写一个开场，再给观众留下能改变去向的选择。'));
      area.append(choices);
      const form = node('form', undefined, 'id-create');
      form.append(node('h3', '新建互动作品'));
      const title = input('', () => {});
      title.required = true;
      title.maxLength = 200;
      const premise = input('', () => {}, true);
      premise.maxLength = 20000;
      const novels = list.filter((item) => item.type === 'novel');
      const sourceVersion = node('div');
      let versionSelect;
      const sourceSelect = select([['', '从新故事开始'], ...novels.map((p) => [p.id, p.name])],
        '', async (sourceId) => {
          versionSelect = null;
          sourceVersion.replaceChildren();
          if (!sourceId) return;
          const { history } = await call('project.history', {id: sourceId});
          if (!active() || sourceSelect.value !== sourceId) return;
          const rows = history.map((v) => [String(v.revision), '版本 ' + v.revision + ' · ' + v.summary]);
          versionSelect = select(rows, rows[0]?.[0] || '', () => {});
          sourceVersion.append(field('小说版本', versionSelect));
          if (!title.value.trim()) title.value = novels.find((p) => p.id === sourceId).name + ' · 互动故事';
        });
      const create = node('button', '创建作品并写故事', 'primary');
      create.type = 'submit';
      if (novels.length) form.append(field('故事来源', sourceSelect), sourceVersion);
      form.append(field('作品名称', title), field('故事想法（选填）', premise), create);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        void handle(async () => {
          const name = title.value.trim();
          if (!name) throw Error('请填写作品名称。');
          if (sourceSelect.value && !versionSelect?.value) throw Error('请先选择小说版本。');
          const p = await call('project.create', {
            name,
            brief: premise.value.trim(),
            type: 'bundle',
            interactiveDrama: true,
            ...(sourceSelect.value ? { interactiveNovelSource: {
              projectId: sourceSelect.value, revision: Number(versionSelect.value)
            } } : {})
          });
          await hooks.onOpenProject(p.id, 'interactive-story');
        })();
      });
      area.append(form);
    }
    function currentVersion() {
      return project.interactiveDrama.versions.find((v) => v.number === version);
    }
    async function adopt(to) {
      await flush();
      const problems = model.issues(graph);
      if (problems.length) {
        report(problems.join('　'), true);
        return;
      }
      await persist({ type: 'adopt', story: clone(graph) });
      version = project.interactiveDrama.versions.at(-1).number;
      remember();
      await go(to);
    }
    function preview(graphToPlay, cut, textOnly) {
      area.replaceChildren();
      const view = node('div', undefined, 'id-viewer');
      area.append(view);
      const media = project.assets.map((a) => ({
        id: a.id,
        type: a.type,
        url: ['image', 'video'].includes(a.type) ? hooks.assetUrl(a.id, project.id) : ''
      }));
      player = global.SJInteractivePlayer.mount(view, {
        story: graphToPlay,
        tracks: cut?.tracks || {},
        assets: media,
        textOnly,
        title: textOnly ? '当前草稿 · 故事试读' : '故事 v' + cut.number + ' · 观众试播',
        exitLabel: textOnly ? '返回当前草稿' : '返回故事 v' + cut.number + ' 的工作台',
        onExit: render
      });
    }
    function listScenes(parent, graphShown, detail) {
      const sidebar = node('aside', undefined, 'id-side');
      sidebar.append(node('h3', '场景与分支'));
      for (const s of graphShown.nodes) {
        const b = btn(s.title || '未命名场景', () => rememberScene(s.id));
        b.className = 'id-scene';
        b.setAttribute('aria-pressed', String(selection === s.id));
        b.append(
          node(
            'small',
            detail
              ? detail(s)
              : s.id === graphShown.startId
                ? '开场'
                : s.choices.length
                  ? s.choices.length + ' 个去向'
                  : '结局'
          )
        );
        sidebar.append(b);
      }
      parent.append(sidebar);
      return sidebar;
    }
    function draftPage() {
      const script = route === 'interactive-script',
        current = graph.nodes.find((s) => s.id === selection) || graph.nodes[0];
      if (current) selection = current.id;
      const status = node(
        'p',
        '正在编辑当前草稿' +
          (project.interactiveDrama.versions.length
            ? ' · 最近采用 v' + project.interactiveDrama.versions.at(-1).number
            : ' · 尚未采用版本'),
        'id-meta'
      );
      area.append(status);
      const source = project.interactiveDrama.sourceNovel;
      if (source) {
        const reference = node('details');
        reference.append(node('summary', '查看小说原稿 · ' + source.title + ' · 版本 ' + source.revision),
          node('pre', source.content, 'id-novel-source'));
        area.append(reference);
      }
      const layout = node('div', undefined, 'id-layout'),
        side = listScenes(layout, graph),
        panel = node('section', undefined, 'id-panel');
      layout.append(panel);
      area.append(layout);
      const add = btn('添加场景', () => {
        if (graph.nodes.length >= 100) throw Error('最多可保存 100 个场景。');
        const id = makeId();
        graph.nodes.push({ id, title: '新场景', body: '', script: '', choices: [] });
        if (!graph.startId) graph.startId = id;
        selection = id;
        edit();
        render();
      });
      side.append(add);
      if (current) {
        panel.append(node('h3', script ? '分场剧本' : '编辑场景'));
        panel.append(
          field(
            '场景名称',
            input(current.title, (v) => {
              current.title = v;
              edit();
            })
          )
        );
        if (script) {
          panel.append(
            node('p', current.body || '此场景尚未填写故事正文。', 'id-prose'),
            field(
              '分场剧本、动作和对白',
              input(
                current.script,
                (v) => {
                  current.script = v;
                  edit();
                },
                true
              )
            )
          );
          const routes = node('ul');
          for (const c of current.choices)
            routes.append(
              node(
                'li',
                c.label + ' → ' + (graph.nodes.find((x) => x.id === c.to)?.title || '未选去向')
              )
            );
          if (routes.children.length) panel.append(routes);
        } else {
          panel.append(
            field(
              '观众看到的故事',
              input(
                current.body,
                (v) => {
                  current.body = v;
                  edit();
                },
                true
              )
            )
          );
          const start = select(
            graph.nodes.map((s) => [s.id, s.title || '未命名场景']),
            graph.startId,
            (v) => {
              graph.startId = v;
              edit();
              render();
            }
          );
          panel.append(field('故事开场', start));
          panel.append(node('h4', '观众的选择'));
          if (!current.choices.length)
            panel.append(node('p', '没有选项时，本幕作为结局。', 'id-meta'));
          for (const [i, c] of current.choices.entries()) {
            const row = node('div', undefined, 'id-choice');
            row.append(
              field(
                '行动 ' + (i + 1),
                input(c.label, (v) => {
                  c.label = v;
                  edit();
                })
              ),
              field(
                '去向 ' + (i + 1),
                select(
                  [
                    ['', '选择目标场景'],
                    ...graph.nodes.map((s) => [s.id, s.title || '未命名场景'])
                  ],
                  c.to,
                  (v) => {
                    c.to = v;
                    edit();
                  }
                )
              ),
              btn('移除选项 ' + (i + 1), () => {
                current.choices.splice(i, 1);
                edit();
                render();
              })
            );
            panel.append(row);
          }
          panel.append(
            buttons(
              btn('添加选项', () => {
                if (current.choices.length >= 8) throw Error('每幕最多八个选项。');
                current.choices.push({ label: '', to: '' });
                edit();
                render();
              }),
              btn('移除场景', () => {
                if (graph.nodes.length === 1) throw Error('至少保留一个场景。');
                if (!global.confirm('移除「' + current.title + '」并清空指向它的选项去向？'))
                  return;
                graph.nodes = graph.nodes.filter((n) => n.id !== current.id);
                for (const n of graph.nodes)
                  for (const c of n.choices) if (c.to === current.id) c.to = '';
                if (graph.startId === current.id) graph.startId = graph.nodes[0].id;
                selection = graph.startId;
                edit();
                render();
              })
            )
          );
        }
      }
      const validate = () => {
        const problems = model.issues(graph);
        if (problems.length) {
          report(problems.join('　'), true);
          return false;
        }
        report('连线检查通过。所有场景均能从开场到达。');
        return true;
      };
      area.append(
        buttons(
          btn('保存当前草稿', async () => {
            await flush();
            report('当前草稿已保存在本机。');
            render();
          }),
          btn('检查连线', validate),
          btn('试读当前草稿', async () => {
            await flush();
            if (validate()) preview(graph, null, true);
          }),
          script
            ? btn('采用并进入互动剧创作', () => adopt('interactive-production'), true)
            : btn('进入互动剧剧本', () => go('interactive-script'), true)
        )
      );
      if (!script)
        area.append(buttons(btn('采用当前故事并进入制作', () => adopt('interactive-production'))));
    }
    async function trackSave(cut, s, rows) {
      if (cutDraft) {
        await flush();
      }
      await persist({ type: 'track', version: cut.number, nodeId: s.id, clips: rows });
      errorText = '已保存故事 v' + cut.number + ' 的「' + s.title + '」镜头。';
      render();
    }
    function mediaPage() {
      const editing = route === 'interactive-edit',
        versions = project.interactiveDrama.versions;
      if (!versions.length) {
        area.append(
          node('h3', '先采用一个故事版本'),
          node('p', '制作和剪辑按已采用的分支保存。当前草稿可以回到故事页继续编辑、检查和试读。'),
          btn('去当前故事草稿', () => go('interactive-story'), true)
        );
        return;
      }
      const cut = currentVersion() || versions.at(-1);
      version = cut.number;
      const header = node('div', undefined, 'id-version');
      header.append(
        field(
          '正在制作的版本',
          select(
            versions.map((v) => [String(v.number), '故事 v' + v.number]),
            String(cut.number),
            async (v) => {
              await flush();
              version = Number(v);
              selection = null;
              remember();
              errorText = '';
              render();
            }
          )
        ),
        btn('编辑当前故事草稿', () => go('interactive-story'))
      );
      area.append(header);
      const missing = cut.story.nodes.filter((n) => !cut.tracks[n.id]?.length);
      area.append(
        node(
          'p',
          '故事 v' +
            version +
            ' · ' +
            (cut.story.nodes.length - missing.length) +
            ' / ' +
            cut.story.nodes.length +
            ' 幕已配素材',
          'id-meta'
        )
      );
      const current = cut.story.nodes.find((s) => s.id === selection) || cut.story.nodes[0];
      selection = current.id;
      const layout = node('div', undefined, 'id-layout');
      listScenes(layout, cut.story, (s) => (cut.tracks[s.id]?.length || 0) + ' 段素材');
      const panel = node('section', undefined, 'id-panel');
      layout.append(panel);
      area.append(layout);
      panel.append(
        node('h3', current.title),
        node('p', current.script || current.body, 'id-prose')
      );
      const available = project.assets.filter((a) => ['image', 'video'].includes(a.type)),
        rows = cutDraft?.version === cut.number && cutDraft.nodeId === current.id
          ? cutDraft.clips
          : cut.tracks[current.id] || [];
      if (!editing) {
        const choose = select(
          [['', '选择本作品素材'], ...available.map((a) => [a.id, a.name])],
          '',
          () => {}
        );
        panel.append(
          field('分配给本幕的图片或视频', choose),
          buttons(
            btn(
              '添加到本幕',
              async () => {
                if (!choose.value) throw Error('先选择已导入的图片或视频。');
                const asset = available.find((x) => x.id === choose.value);
                await trackSave(cut, current, [
                  ...rows,
                  {
                    id: makeId(),
                    assetId: asset.id,
                    inPoint: 0,
                    outPoint: asset.type === 'image' ? 3 : null,
                    muted: false,
                    caption: ''
                  }
                ]);
              },
              true
            ),
            btn('从本机导入素材', async () => {
              if (!hooks.importFiles) throw Error('请在本机桌面端导入素材。');
              const r = await hooks.importFiles(project.id, project.revision);
              if (r?.cancelled) return;
              await refresh();
              errorText =
                r?.ok === false
                  ? r.error?.message || '部分素材未导入。'
                  : '素材已加入作品。选择素材后点“添加到本幕”。';
              render();
            }),
            btn('前往素材生成画布', async () => {
              const nid = 'drama-' + cut.number + '-' + current.id;
              const existing = project.canvas.nodes.find((n) => n.id === nid);
              if (!existing) {
                const updated = await call('canvas.node.create', {
                  projectId: project.id,
                  expectedRevision: project.revision,
                  node: {
                    id: nid,
                    type: 'video',
                    title: 'v' + cut.number + ' · ' + current.title,
                    content: current.script || current.body,
                    x: 80 + (project.canvas.nodes.length % 4) * 320,
                    y: 80 + Math.floor(project.canvas.nodes.length / 4) * 260
                  }
                });
                replaceProject(updated);
              }
              await go('video-canvas');
            })
          )
        );
      }
      if (!rows.length)
        panel.append(
          node(
            'p',
            editing
              ? '这幕还没有镜头。请先到互动剧创作为本幕分配图片或视频。'
              : '本幕尚未分配素材。',
            'id-meta'
          )
        );
      for (const [i, clip] of rows.entries()) {
        const asset = available.find((a) => a.id === clip.assetId),
          card = node('article', undefined, 'id-clip');
        card.append(node('h4', i + 1 + '. ' + (asset?.name || '素材缺失')));
        if (asset) {
          const preview = node(asset.type === 'video' ? 'video' : 'img');
          if (asset.type === 'video') {
            preview.controls = true;
            preview.preload = 'metadata';
          } else preview.alt = current.title;
          preview.src = hooks.assetUrl(asset.id, project.id);
          card.append(preview);
        }
        if (editing) {
          const begin = input(String(clip.inPoint), () => {}),
            end = input(clip.outPoint === null ? '' : String(clip.outPoint), () => {}),
            caption = input(clip.caption, () => {});
          begin.type = end.type = 'number';
          begin.min = end.min = '0';
          begin.step = end.step = '0.01';
          begin.disabled = asset?.type === 'image';
          const mute = node('input');
          mute.type = 'checkbox';
          mute.checked = clip.muted;
          const form = node('form', undefined, 'id-cut-form');
          const save = node('button', '保存本镜剪辑');
          save.type = 'submit';
          form.append(
            field('入点（秒）', begin),
            field(asset?.type === 'image' ? '图片时长（秒）' : '出点（秒，留空到结尾）', end),
            field('本镜字幕', caption),
            field('静音', mute),
            save
          );
          const stage = () => {
            const next = clone(cutDraft?.clips || currentVersion().tracks[current.id]);
            next[i] = {
              ...clip,
              inPoint: Number(begin.value),
              outPoint: end.value === '' ? null : Number(end.value),
              caption: caption.value,
              muted: mute.checked
            };
            cutDraft = { version: cut.number, nodeId: current.id, clips: next };
            report('剪辑有修改。可点“保存本镜剪辑”，离开页面时也会保存。');
            keepRecovery(recovery?.track, cutDraft);
          };
          form.addEventListener('input', stage);
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            void handle(async () => {
              stage();
              await flush();
              errorText = '本镜剪辑已保存。';
              render();
            })();
          });
          card.append(form);
        }
        const move = async (d) => {
          const next = (cutDraft?.clips || rows).slice();
          [next[i], next[i + d]] = [next[i + d], next[i]];
          await trackSave(cut, current, next);
        };
        const controls = buttons();
        if (i > 0) controls.append(btn('上移', () => move(-1)));
        if (i < rows.length - 1) controls.append(btn('下移', () => move(1)));
        controls.append(
          btn('移出本幕', () =>
            trackSave(
              cut,
              current,
              (cutDraft?.clips || rows).filter((x) => x.id !== clip.id)
            )
          )
        );
        card.append(controls);
        panel.append(card);
      }
      const checkReady = () => {
        if (missing.length) {
          report(
            '故事 v' +
              version +
              ' 仍有 ' +
              missing.length +
              ' 幕未配素材：' +
              missing.map((x) => x.title).join('、') +
              '。请到互动剧创作为各幕分配素材。',
            true
          );
          return false;
        }
        return true;
      };
      const exportResult = node('div', undefined, 'id-export-result');
      exportResult.setAttribute('aria-live', 'polite');
      area.append(
        buttons(
          editing
            ? btn('去互动剧创作配素材', () => go('interactive-production'))
            : btn('进入互动剧剪辑', () => go('interactive-edit'), true),
          btn('试播故事 v' + version, async () => {
            await flush();
            if (checkReady()) preview(currentVersion().story, currentVersion(), false);
          }),
          ...(editing
            ? [
                btn(
                  '导出离线观众包',
                  async () => {
                    exportResult.replaceChildren();
                    report('');
                    await flush();
                    if (!checkReady()) return;
                    if (!global.studio?.exportInteractiveDrama)
                      throw Error('请在桌面版导出观众包。');
                    const result = await global.studio.exportInteractiveDrama(
                      project.id,
                      cut.number,
                      project.revision
                    );
                    if (result?.cancelled) return;
                    if (!result?.ok) throw Error(result?.error?.message || '导出未完成。');
                    const reveal = btn('在文件夹中查看观众包', () =>
                      global.studio.revealSavedFile(result.path)
                    );
                    exportResult.append(node('p', '观众包已保存到 ' + result.path), reveal);
                    reveal.focus({ preventScroll: true });
                    reveal.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                  },
                  true
                )
              ]
            : [])
        )
      );
      if (editing) area.append(exportResult);
    }
    function render() {
      if (!active()) return;
      frame();
      if (!project) return;
      if (route === 'interactive-story' || route === 'interactive-script') draftPage();
      else mediaPage();
    }
    async function load() {
      const id = hooks.projectId;
      if (id) {
        const p = await call('project.get', { id });
        if (!active()) return;
        if (p.interactiveDrama) {
          project = p;
          graph = clone(p.interactiveDrama.draft);
          const last = memory.get(id) || {};
          selection = last.selection;
          version = last.version || p.interactiveDrama.versions.at(-1)?.number;
          recovery = {
            story: readRecovery('interactive-story', graph),
            track: readRecovery('interactive-track', null)
          };
          if (recovery.story.raw && Array.isArray(recovery.story.data?.nodes)) {
            graph = recovery.story.data;
            dirty++;
            report('已恢复本机互动剧草稿，请核对后保存。');
          }
          const savedTrack = recovery.track.data;
          if (recovery.track.raw && Array.isArray(savedTrack?.clips) &&
              p.interactiveDrama.versions.some((item) => item.number === savedTrack.version &&
                Array.isArray(item.tracks[savedTrack.nodeId]))) {
            cutDraft = savedTrack;
            version = savedTrack.version;
            selection = savedTrack.nodeId;
            report('已恢复本机互动剧剪辑草稿，请核对后保存。');
          }
          render();
          return;
        }
      }
      await library();
    }
    const ready = load().catch((e) => {
      if (active()) {
        frame();
        report(e.message, true);
      }
    });
    return {
      ready,
      flush,
      hasUnsaved: () => dirty !== saved || cutDraft !== null || saving !== null,
      destroy() {
        disposed = true;
        clearTimeout(timer);
        player?.destroy();
      }
    };
  }
  global.SJInteractiveDrama = { mount };
})(window);
