'use strict';
let assistantTab = 'chat',
  knowledgeEpoch = 0;
const knowledgeAccount = () => String(window.SJAccess?.accountId?.() ?? 'guest');
let knowledgeIdentity = knowledgeAccount();
function knowledgeTime(value) {
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : '时间未记录';
}
function knowledgeError(error) {
  if (error?.message === '账号或作品已切换，请在当前范围重新操作。') return error.message;
  return typeof assistantPublicError === 'function'
    ? assistantPublicError(error)
    : '读取或保存未完成，请稍后重试。';
}
function setupKnowledgeTabs() {
  const head = $('#assistant-rail .assistant-head');
  if (!head || $('#assistant-tabs')) return;
  const tabs = document.createElement('div');
  tabs.id = 'assistant-tabs';
  tabs.className = 'assistant-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '助手功能');
  tabs.innerHTML = [
    ['chat', '对话'],
    ['trace', '轨迹'],
    ['tools', '插件'],
    ['auto', '自动化'],
    ['members', '团队']
  ]
    .map(
      ([id, label]) =>
        `<button role="tab" data-assistant-tab="${id}" aria-selected="${id === 'chat'}">${label}</button>`
    )
    .join('');
  head.after(tabs);
  const panel = document.createElement('section');
  panel.id = 'assistant-knowledge';
  panel.hidden = true;
  tabs.after(panel);
  tabs.onclick = (e) => {
    const b = e.target.closest('[data-assistant-tab]');
    if (b) void showAssistantTab(b.dataset.assistantTab);
  };
}
async function showAssistantTab(tab) {
  if (!['chat', 'trace', 'tools', 'auto', 'members', 'memory', 'persona', 'hub'].includes(tab)) return;
  assistantTab = tab;
  const epoch = ++knowledgeEpoch,
    panel = $('#assistant-knowledge'),
    identity = knowledgeAccount(),
    projectId = assistantProject || null;
  const current = () =>
    epoch === knowledgeEpoch &&
    identity === knowledgeAccount() &&
    (assistantProject || null) === projectId;
  const assertCurrent = () => {
    if (!current()) throw Error('账号或作品已切换，请在当前范围重新操作。');
  };
  const feedback = (message) => {
    if (current()) {
      const node = $('#knowledge-feedback');
      if (node) node.textContent = message;
    }
  };
  const perform = async (button, action) => {
    if (button) button.disabled = true;
    try {
      assertCurrent();
      await action();
    } catch (e) {
      if (identity !== knowledgeAccount()) return;
      if (current()) feedback(knowledgeError(e));
      toast(knowledgeError(e), true);
    } finally {
      if (button) button.disabled = false;
    }
  };
  const section = ['hub', 'memory', 'persona'].includes(tab) ? 'members' : tab;
  $('#assistant-rail').dataset.section = section;
  for (const b of $$('#assistant-tabs button')) {
    b.setAttribute('aria-selected', String(b.dataset.assistantTab === section));
  }
  for (const selector of [
    '#rail-team-controls',
    '.assistant-selectors',
    '.assistant-messages',
    '.assistant-events',
    '.assistant-composer'
  ]) {
    const n = $('#assistant-rail ' + selector);
    if (n) n.hidden = tab !== 'chat';
  }
  if (!panel) return;
  panel.hidden = tab === 'chat';
  if (tab === 'chat') return;
  panel.innerHTML = '<p role="status">正在读取…</p>';
  try {
    if (tab === 'trace') {
      const chat = await api('assistant.chat.get', assistantBinding());
      if (current()) renderAssistantTrace(chat.runs || []);
    } else if (tab === 'auto') {
      const [memory, scripts, writing] = await Promise.all([
        api('assistant.memory.list', { projectId }),
        projectId ? api('screenplay.auto.list', { projectId }) : { jobs: [] },
        projectId ? api('writing.list', { projectId }) : { items: [] }
      ]);
      if (!current()) return;
      const jobs = scripts.jobs || [];
      const statuses = { queued: '排队中', running: '运行中', pausing: '暂停中', paused: '已暂停',
        interrupted: '已中断', failed: '未完成', cancelled: '已停止', complete: '已完成', completed: '已完成',
        waiting_approval: '待你确认', waiting_review: '待审读' };
      panel.innerHTML = '<h3>自动化</h3><label class="knowledge-switch"><span>自动提取待确认记忆</span>' +
        '<input type="checkbox" data-auto-memory ' + (memory.autoLearn ? 'checked' : '') + '></label>' +
        '<h4>当前作品的自动任务</h4>' + (jobs.length || writing.items?.length ?
          jobs.map((job, i) => '<article class="knowledge-card"><strong>' + esc(job.title || job.projectName || '下沉剧制作') +
            '</strong><small>' + esc(statuses[job.status] || job.status) + '</small>' +
            (['running','queued','paused','interrupted','failed'].includes(job.status) ?
            '<button type="button" data-auto-job="' + i + '">' + (['running','queued'].includes(job.status) ? '暂停任务' : '继续任务') + '</button>' : '') + '</article>').join('') +
          (writing.items || []).map(job => '<article class="knowledge-card"><strong>' + esc(job.title || job.name || '写作任务') +
            '</strong><small>' + esc(statuses[job.status] || job.status) + '</small></article>').join('') :
          '<p class="muted">' + (projectId ? '当前作品暂无自动制作任务。' : '在对话选项中选择作品后，可查看其自动制作任务。') + '</p>') +
        '<p id="knowledge-feedback" role="status"></p>';
      const auto = panel.querySelector('[data-auto-memory]');
      auto.onchange = () => perform(auto, async () => {
        try { await api('assistant.memory.settings', { autoLearn: auto.checked }); }
        catch (error) { auto.checked = !auto.checked; throw error; }
      });
      for (const button of panel.querySelectorAll('[data-auto-job]')) {
        const job = jobs[Number(button.dataset.autoJob)];
        button.onclick = () => perform(button, async () => {
          const action = ['running','queued'].includes(job.status) ? 'pause' : 'resume';
          await api('screenplay.auto.' + action, { projectId, jobId: job.id });
          if (current()) await showAssistantTab('auto');
        });
      }
    } else if (tab === 'members') {
      const entries = [
        ['general','小鱼','团队总规划','听你的想法，帮你找到第一步，按作品和已采用的版本交接。'],
        ['research','阿探','情报网 · 榜单与选题','读取榜单和公开来源，把参考材料交给内容成员。'],
        ['writing','墨生','执笔主编','文字创作总主编：统筹中/长篇、中短篇、互动剧与剧本创作，按需协同副编独立审读。'],
        ['video','望舒','视频创作 · 分镜视频','接收采用的镜头，处理画面、对白、声音和生成结果。'],
        ['editing','阿准','视频剪辑 · 剪映成稿','整理镜头、剪辑时间线和成片，再交回给你查看。']
      ];
      const config = await api('assistant.providers.list');
      const assignments = config.teamModels ?? (await api('assistant.team.models.get')).models;
      if (!current()) return;
      const defaults = config.teamDefaults || {};
      const roles = { fish: 'assistant', research: 'research', writing: 'writer', video: 'videoPlan', editing: 'editing' };
      const models = { ...defaults, ...assignments };
      window.SJTeam?.setModelSettings(models);
      const providers = (config.providers || []).filter(p => !assistantNonTextModel(p.model));
      panel.innerHTML = '<header class="fish-section-head"><h3>内置 Agent 团队</h3><button type="button" data-open-roles>模型用途</button></header>' +
        entries.map(([room, name, work, description]) => {
          const member = room === 'general' ? 'fish' : room;
          const role = roles[member];
          const assigned = models[member] || (role === 'assistant' && config.preferredAssistantId) || config.roles?.[role] || '';
          const choices = member === 'fish' && config.managedAssistant ? [config.managedAssistant, ...providers] : providers;
          const options = choices.map(p => '<option value="' + esc(p.id) + '"' + (assigned === p.id ? ' selected' : '') +
            '>' + esc(assistantModelLabel(p)) + '</option>').join('');
          return '<article class="fish-member"><header><div><h4>' + name + '</h4><small>' + work + '</small></div>' +
            '<button type="button" title="' + esc(description) + '" data-team-member="' + room + '">进入对话</button></header>' +
            '<select id="fish-model-' + member + '" aria-label="' + name + '的全局用途模型" data-member-model="' + member + '"><option value="">' +
            (assigned ? '跟随默认' : '跟随默认模型') + '</option>' + options + '</select></article>';
        }).join('') + '<nav class="fish-team-links"><button type="button" data-team-page="memory">记忆</button>' +
        '<button type="button" data-team-page="persona">人格</button><button type="button" data-team-history data-team-page="hub">会话与记忆记录</button></nav>' +
        '<p id="knowledge-feedback" role="status"></p>';
      panel.querySelector('[data-open-roles]').onclick = () => window.MoliHarness?.openSettings?.('roles');
      for (const b of panel.querySelectorAll('[data-team-page]')) b.onclick = () => showAssistantTab(b.dataset.teamPage);
      for (const picker of panel.querySelectorAll('[data-member-model]')) {
        picker.onchange = () => perform(picker, async () => {
          const member = picker.dataset.memberModel;
          const role = roles[member];
          try {
            await api('assistant.roles.save', { roles: { [role]: picker.value } });
            if (current()) {
              await loadAssistantProviders();
              if (current()) await showAssistantTab('members');
            }
          } catch (error) {
            if (current()) picker.value = models[member] || '';
            throw error;
          }
        });
      }
      for (const button of panel.querySelectorAll('[data-team-member]')) {
        button.onclick=()=>void perform(button,async()=>{
          const remember = route === 'home';
          await showAssistantTab('chat');
          await window.SJTeam.select(button.dataset.teamMember, assistantProject, false, { remember });
        });
      }
    } else if (tab === 'memory') {
      const result = await api('assistant.memory.list', { projectId });
      if (!current()) return;
      const scopeName = state.projects.find((p) => p.id === projectId)?.name || '通用偏好',
        items = result.items || [];
      const kindLabel = { preference: '偏好', fact: '已确认事实', inference: '推断（不当作事实）' };
      panel.innerHTML = `<h3>记忆与偏好</h3><p class="muted">当前范围：${esc(scopeName)}。仅当前账号可见，作品记忆只用于本作品。</p><label class="knowledge-check"><input type="checkbox" id="memory-auto" ${result.autoLearn ? 'checked' : ''}> 自动提取我明确表达的偏好，先列为候选</label><p class="muted">候选经你确认后才进入后续对话；人格和记忆都不能代替当次操作授权。</p><form id="memory-editor"><input type="hidden" id="memory-edit-id"><label for="memory-kind">记录类别</label><select id="memory-kind"><option value="preference">偏好</option><option value="fact">事实</option><option value="inference">推断（保持推断标记）</option></select><label for="memory-content">新增或纠正记忆</label><textarea id="memory-content" maxlength="2000" placeholder="例如：修改时保留我的手改，交流保持自然简洁。"></textarea><div class="knowledge-actions"><button type="button" id="memory-save" class="primary">保存为已确认记忆</button><button type="button" id="memory-reset" data-access-view>取消编辑</button></div></form><p id="knowledge-feedback" role="status" aria-live="polite"></p><div id="memory-list">${items.map((x) => `<article class="knowledge-card"><div class="knowledge-meta"><strong>${x.status === 'candidate' ? '待你确认' : '已确认'}</strong><span>${esc(kindLabel[x.kind] || '偏好')}</span></div><p>${esc(x.content)}</p><small>来源：${x.source === 'user_explicit' ? '你的明确表达，系统提取' : x.source === 'user_saved' ? '你手动保存或纠正' : '历史记录'} · ${esc(knowledgeTime(x.updatedAt || x.createdAt))}</small>${x.sourceMessageId ? `<details><summary data-access-view>查看来源</summary><p>${esc(x.evidence?.excerpt || x.content)}</p><small>原消息编号：${esc(x.sourceMessageId)}</small></details>` : ''}<div class="knowledge-actions">${x.status === 'candidate' ? `<button data-memory-action="confirm" data-memory-id="${esc(x.id)}">确认</button><button data-memory-action="reject" data-memory-id="${esc(x.id)}">不采用</button>` : ''}<button data-memory-action="edit" data-memory-id="${esc(x.id)}">纠正</button><button data-memory-action="remove" data-memory-id="${esc(x.id)}">撤回删除</button></div></article>`).join('') || '<p class="muted">这里还没有记忆。你可以手动保存，也可以在聊天中明确表达偏好。</p>'}</div>`;
      $('#memory-auto').onchange = async (e) => {
        const checked = e.target.checked;
        try {
          assertCurrent();
          await api('assistant.memory.settings', { autoLearn: checked });
          if (current()) feedback(checked ? '已开启候选提取，仍需你确认。' : '已关闭自动提取。');
        } catch (error) {
          if (current()) e.target.checked = !checked;
          toast(knowledgeError(error), true);
        }
      };
      const reset = () => {
        assertCurrent();
        $('#memory-edit-id').value = '';
        $('#memory-content').value = '';
        $('#memory-kind').value = 'preference';
        $('#memory-save').textContent = '保存为已确认记忆';
      };
      $('#memory-reset').onclick = reset;
      $('#memory-editor').onsubmit = (e) => e.preventDefault();
      $('#memory-save').onclick = () =>
        perform($('#memory-save'), async () => {
          const id = $('#memory-edit-id').value;
          await api('assistant.memory.save', {
            projectId,
            ...(id ? { id } : {}),
            content: $('#memory-content').value,
            kind: $('#memory-kind').value || 'preference'
          });
          if (current()) await showAssistantTab('memory');
        });
      panel.onclick = (e) => {
        const b = e.target.closest('[data-memory-action]');
        if (!b) return;
        const item = items.find((x) => x.id === b.dataset.memoryId);
        if (!item) return;
        if (b.dataset.memoryAction === 'edit') {
          try {
            assertCurrent();
            $('#memory-edit-id').value = item.id;
            $('#memory-content').value = item.content;
            $('#memory-kind').value = item.kind || 'preference';
            $('#memory-save').textContent = '保存纠正后的记忆';
            $('#memory-content').focus?.();
          } catch (error) {
            toast(knowledgeError(error), true);
          }
          return;
        }
        void perform(b, async () => {
          const action = b.dataset.memoryAction;
          if (!['confirm', 'reject', 'remove'].includes(action)) return;
          await api('assistant.memory.' + action, { projectId, id: item.id });
          if (current()) await showAssistantTab('memory');
        });
      };
    } else if (tab === 'persona') {
      const result = await api('assistant.persona.get', {});
      if (!current()) return;
      const persona = result.persona || {};
      panel.innerHTML = `<h3>大肥鱼的人格</h3><p class="muted">设置她如何和你交流。仅属于当前账号；不会改写你的作品，也不会覆盖事实或当次要求。</p><form id="persona-editor"><label for="persona-name">称呼</label><input id="persona-name" maxlength="40" value="${esc(persona.name || '大肥鱼')}" required><label for="persona-style">性格与表达方式</label><textarea id="persona-style" maxlength="2000" required>${esc(persona.style || '')}</textarea><label for="persona-preferences">相处偏好与边界</label><textarea id="persona-preferences" maxlength="1000">${esc(persona.preferences || '')}</textarea><button type="submit" id="persona-save" class="primary">保存人格</button></form><p id="knowledge-feedback" role="status" aria-live="polite"></p><p class="muted">保存后用于下一轮对话。不会自动取得发布、付费、删除或后台执行权限。</p>`;
      $('#persona-editor').onsubmit = (e) => {
        e.preventDefault();
        void perform($('#persona-save'), async () => {
          await api('assistant.persona.save', {
            persona: {
              name: $('#persona-name').value,
              style: $('#persona-style').value,
              preferences: $('#persona-preferences').value
            }
          });
          if (current()) feedback('人格已保存，下一轮对话会使用。');
        });
      };
    } else if (tab === 'hub') {
      const summary = await api('assistant.hub.get', { allProjects: true });
      if (!current()) return;
      const totals = summary.totals || {};
      panel.innerHTML = `<button type="button" data-back-to-members>返回成员</button><h3>会话与记忆记录</h3><p class="muted">当前账号的本机记录，数字来自实际会话、已存记忆与关联任务。</p><div class="knowledge-stats">${[
        ['conversations', '会话'],
        ['messages', '消息'],
        ['confirmedMemories', '确认记忆'],
        ['candidates', '待确认'],
        ['tasks', '关联任务'],
        ['runningTasks', '进行中']
      ]
        .map(
          ([key, label]) =>
            `<div><strong>${Number(totals[key]) || 0}</strong><span>${label}</span></div>`
        )
        .join(
          ''
        )}</div>${summary.coverage?.legacyUnclaimed ? '<p class="knowledge-notice">未能确定原账号的旧资料仍保存在本机，没有删除，也不会自动归给新登录者。</p>' : ''}<form id="hub-search-form"><label for="hub-query">搜索会话、记忆和任务</label><div class="knowledge-search"><input id="hub-query" maxlength="200" placeholder="输入要找的内容"><button type="submit">搜索</button></div></form><p id="knowledge-feedback" role="status" aria-live="polite"></p><div id="hub-results"></div><button id="hub-more" type="button" hidden>查看更多</button><p class="muted">${esc(summary.coverage?.tasks || '只显示与当前账号明确关联的任务。')}${summary.coverage?.taskSourceTruncated ? ' 当前任务源有数量上限，未把局部统计称为全部。' : ''}</p>`;
      let query = '',
        offset = 0,
        searchEpoch = 0;
      panel.querySelector('[data-back-to-members]').onclick = () => showAssistantTab('members');
      const search = async (append = false) => {
        assertCurrent();
        const own = ++searchEpoch;
        $('#hub-more').disabled = true;
        try {
          const next = await api('assistant.hub.search', {
            allProjects: true,
            query,
            offset,
            limit: 20
          });
          if (!current() || own !== searchEpoch) return;
          const html = (next.results || [])
            .map(
              (x) =>
                `<article class="knowledge-card"><small>${esc({ memory: '记忆', message: '对话', task: '任务' }[x.type] || '记录')} · ${esc(x.status === 'candidate' ? '待确认' : x.role === 'user' ? '你的消息' : x.role === 'assistant' ? '助手消息' : { confirmed: '已确认', rejected: '已撤回', running: '处理中', complete: '已完成', completed: '已完成', cancelled: '已停止', failed: '未完成', interrupted: '已中断', waiting_approval: '待你确认', queued: '排队中' }[x.status] || '记录')} · ${esc(knowledgeTime(x.at))}</small><p>${esc(x.excerpt)}</p><small>${x.fullTextIncluded ? '本条完整内容' : '仅显示匹配片段'}${x.projectId ? ' · 作品 ' + esc(state.projects.find((p) => p.id === x.projectId)?.name || x.projectId) : ' · 通用范围'}</small></article>`
            )
            .join('');
          if (append) $('#hub-results').insertAdjacentHTML('beforeend', html);
          else $('#hub-results').innerHTML = html || '<p class="muted">没有找到匹配记录。</p>';
          offset += next.results?.length || 0;
          $('#hub-more').hidden = !next.hasMore;
          feedback(`找到 ${next.totalMatches || 0} 条记录，已显示 ${offset} 条。`);
        } catch (e) {
          if (current()) feedback(knowledgeError(e));
        } finally {
          if (current() && own === searchEpoch) $('#hub-more').disabled = false;
        }
      };
      $('#hub-search-form').onsubmit = (e) => {
        e.preventDefault();
        query = $('#hub-query').value.trim();
        offset = 0;
        void search(false);
      };
      $('#hub-more').onclick = () => void search(true);
      if (window.SJAccess?.canUse?.() === false)
        feedback('当前可查看已有统计，搜索需要有效会员权限。');
      else await search(false);
    } else {
      const result = await api('assistant.plugins.list');
      if (!current()) return;
      panel.innerHTML = '<h3>内置插件</h3><p class="muted">选择小鱼可以调用的工具。</p>' +
        (result.plugins || []).map((plugin, i) => '<label class="knowledge-switch"><span><strong>' + esc(plugin.name) +
          '</strong><small>' + Number(plugin.count) + ' 项工具</small></span><input type="checkbox" data-plugin="' + i + '" ' +
          (plugin.enabled ? 'checked ' : '') + (plugin.count ? '' : 'disabled') + '></label>').join('') +
        '<p id="knowledge-feedback" role="status"></p>';
      for (const item of panel.querySelectorAll('[data-plugin]')) {
        const plugin = result.plugins[Number(item.dataset.plugin)];
        item.onchange = () => perform(item, async () => {
          try { await api('assistant.plugins.set', { id: plugin.id, enabled: item.checked }); }
          catch (error) { if (current()) item.checked = !item.checked; throw error; }
        });
      }
    }
  } catch (e) {
    if (current()) {
      panel.innerHTML = `<p role="alert">${esc(knowledgeError(e))}</p><button id="knowledge-retry" data-access-view>重新读取</button>`;
      $('#knowledge-retry').onclick = () => showAssistantTab(tab);
    }
  }
}
function renderAssistantTrace(runs) {
  if (assistantTab !== 'trace') return;
  const panel = $('#assistant-knowledge');
  if (!panel) return;
  const markup = [...runs].reverse().map(run =>
    '<details class="fish-trace" data-assistant-disclosure="' + esc(run.id) + '"><summary>' +
    esc(knowledgeTime(run.startedAt)) + ' · ' + esc(assistantRunModelLabel(run)) + '</summary>' +
    (run.events || []).map(event => {
      const item = assistantEventPresentation(event);
      return '<p><time>' + esc(knowledgeTime(event.at)) + '</time><strong>' + esc(item.label) + '</strong> ' + esc(item.message) + '</p>';
    }).join('') + '</details>').join('');
  if (panel.dataset.traceReady === 'true' && panel._traceMarkup === markup && panel.querySelector('[data-trace-list]')) return;
  refreshAssistantDisclosures(panel, () => {
    panel.innerHTML = '<h3>执行轨迹</h3><div data-trace-list>' + (markup || '<p class="muted">当前会话暂无执行记录。</p>') + '</div>';
  });
  panel.dataset.traceReady = 'true';
  panel._traceMarkup = markup;
}
window.SJAssistantKnowledge = {
  updateTrace: renderAssistantTrace,
  modelsChanged: () => {
    if (assistantTab === 'members') void showAssistantTab('members');
  },
  projectChanged: () => {
    if (assistantTab !== 'chat') void showAssistantTab(assistantTab);
  },
  open: (tab) => showAssistantTab(tab)
};
window.addEventListener?.('sj-access-changed', () => {
  const identity = knowledgeAccount();
  if (identity === knowledgeIdentity) return;
  knowledgeIdentity = identity;
  ++knowledgeEpoch;
  const panel = $('#assistant-knowledge');
  if (panel) panel.innerHTML = '';
  if (assistantTab !== 'chat') void showAssistantTab(assistantTab);
});
setupKnowledgeTabs();
