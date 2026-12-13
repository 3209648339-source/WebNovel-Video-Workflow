// node --test tests/writing-studio.test.mjs (Node 24). Vue 组件真实 setup，内存存档和延迟模型回包。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vue from 'vue';
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc';
import ts from 'typescript';
import * as craft from '../src/utils/craftEngine.ts';

const filename = 'WritingStudioView.vue';
const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8');
const { descriptor, errors } = parse(source, { filename });
assert.deepEqual(errors, []);
const { content } = compileScript(descriptor, { id: 'writing' });
const compiled = ts.transpileModule(content, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
});
const loadComponent = new Function('require', 'exports', 'localStorage', 'window', compiled.outputText);
function book(id) {
  return {
    id, kind: 'long', title: '作品' + id, premise: '天亮前归还手表', genre: '日常',
    characters: '陈佩不知手表已退回。',
    chapters: [
      { id: 'a', title: '第一章', content: '昨夜三点，母亲把手表放回了柜台。' },
      { id: 'b', title: '第二章', content: '陈佩推门进来。她手心里全是汗。 \n' },
      { id: 'c', title: '第三章', content: '后天才会得知的秘密。' }
    ],
    updatedAt: '2026-12-01'
  };
}

function mount(initial) {
  const requests = [];
  const store = { raw: initial ?? JSON.stringify([book('one'), book('two')]), writes: 0, syncs: 0, pushes: 0,
    getItem() { return this.raw; },
    setItem(_key, value) { this.raw = value; this.writes++; }
  };
  const cloud = {
    LS_KEYS: { novels: 'novels' },
    cloudSyncTick: vue.ref(0), cloudSyncState: vue.ref('idle'), cloudSyncMessage: vue.ref('待连接'),
    getAgentModelForRole: () => 'writer-x', getUserCustomRules: () => '用第三人称',
    scheduleCloudSync: () => store.syncs++, pushWorkspaceToCloudNow: () => store.pushes++,
    hydrateWorkspaceFromCloud: async () => false
  };
  const respond = (request) => new Promise((resolve, reject) => requests.push({ request, resolve, reject }));
  const modules = {
    vue,
    '../services/cloudSync': cloud,
    '../services/api': { listCloudCovers: async () => ({ items: [] }),
      runCreditTextModel: respond, sendAssistantMessage: (messages) => respond({ messages }) },
    '../utils/craftEngine': craft,
    '../data/catalog': { CREDIT_MODELS: [] },
    './MoliIcons.vue': {}
  };
  const exports = {};
  loadComponent((name) => { assert.ok(Object.hasOwn(modules, name), name); return modules[name]; },
    exports, store, { confirm: () => true });
  const renderer = vue.createRenderer({ insert() {}, remove() {}, createComment() { return {}; } });
  const app = renderer.createApp({ ...exports.default, render: () => null }, { user: { id: 'u1' }, liveConnected: true });
  const state = app.mount({}).$.setupState;
  state.activeChapterId = 'b';
  const answer = (text, reason = 'stop') =>
    requests.at(-1).resolve({ content: text, model: 'writer-x', chargedPoints: 1, finishReason: reason });
  return { state, requests, answer, store, cloud, app };
}

test('template parses and local counts make no editorial decision', () => {
  assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: 'writing' }).errors, []);
  assert.doesNotMatch(source, /硬门体检|单句号|passCount|已连接雨云/);
  assert.equal(craft.inspectNovelText(' \n......\n全文完').hasBody, false);
  assert.equal(craft.inspectNovelText('风停了。她站在玄关。').paragraphCount, 1);
});

for (const action of ['draft', 'polish', 'review']) {
  test(action + ' uses earlier chapters, role facts and scoped writing skill, excludes later chapters', async () => {
    const { state, requests, answer } = mount();
    state.instruction = '重点留意开门时间';
    const work = state.runWriteAction(action);
    const [system, user] = requests[0].request.messages;
    assert.match(system.content, /中长篇/);
    assert.match(system.content, /用第三人称/);
    assert.doesNotMatch(system.content, /单句号|最多 1 个句号|禁用「玄关」/);
    for (const text of ['重点留意开门时间', '昨夜三点', '陈佩推门进来', '陈佩不知手表已退回', '天亮前归还手表']) {
      assert.ok(user.content.includes(text), text);
    }
    assert.doesNotMatch(user.content, /后天才会得知/);
    if (action === 'draft') assert.match(user.content, /仅返回新增正文/);
    answer('回应内容');
    await work;
    assert.equal(state.currentChapter.content, book('one').chapters[1].content);
  });

  test(action + ' late response never replaces a manual edit or a later revision', async () => {
    const { state, answer, store } = mount();
    const work = state.runWriteAction(action);
    state.currentChapter.content = '作者刚刚手改。';
    answer('上一轮返回。');
    await work;
    state.adoptCandidate();
    assert.equal(state.currentChapter.content, '作者刚刚手改。');
    assert.equal(JSON.parse(store.raw)[0].chapters[1].content, '作者刚刚手改。');
    assert.equal(state.aiReviewOutput, '');
    if (action !== 'review') assert.notEqual(state.candidate.revision, state.revision);
  });
}

test('adopt, undo preserves original whitespace, later edit prevents undo', async () => {
  const { state, answer } = mount();
  const before = state.currentChapter.content;
  const work = state.runWriteAction('draft');
  answer('她按住了抽屉。');
  await work;
  state.adoptCandidate();
  assert.equal(state.currentChapter.content, before + '\n她按住了抽屉。');
  state.undoAdoption();
  assert.equal(state.currentChapter.content, before);
  const polish = state.runWriteAction('polish');
  answer('改写好的正文。');
  await polish;
  state.adoptCandidate();
  assert.equal(state.currentChapter.content, '改写好的正文。');
  state.currentChapter.content = '我又改了一次。';
  state.undoAdoption();
  assert.equal(state.currentChapter.content, '我又改了一次。');
});

test('chapter, project and return-to-original selection invalidate delayed replies', async () => {
  const { state, answer } = mount();
  for (const switchTo of [() => { state.activeChapterId = 'a'; },
    () => { state.activeProjectId = 'two'; }, () => { state.activeChapterId = 'c'; state.activeChapterId = 'b'; }]) {
    state.activeProjectId = 'one';
    state.activeChapterId = 'b';
    const work = state.runWriteAction('draft');
    switchTo();
    answer('延迟回包');
    await work;
    assert.equal(state.candidate, null);
    assert.equal(state.aiReviewOutput, '');
    assert.equal(state.aiFeedback, '');
  }
});

test('review invalidated on title, upstream chapter, body, premise or character changes', async () => {
  const { state, answer } = mount();
  for (const edit of [() => state.currentChapter.title += '甲',
    () => state.currentProject.chapters[0].content += '前文变化',
    () => state.currentChapter.content += '正文变化', () => state.currentProject.premise += '修改',
    () => state.currentProject.characters += '另有隐情']) {
    const work = state.runWriteAction('review');
    answer('前章时间待核。');
    await work;
    assert.equal(state.aiReviewOutput, '前章时间待核。');
    edit();
    assert.equal(state.aiReviewOutput, '');
  }
});

test('empty text blocks review/polish before calling model, bad output cannot be adopted', async () => {
  const { state, answer, requests } = mount();
  state.currentChapter.content = ' \n';
  await state.runWriteAction('review');
  await state.runWriteAction('polish');
  assert.equal(requests.length, 0);
  for (const model of ['builtin-free', 'writer-x']) {
    state.selectedModel = model;
    for (const [text, reason] of [[' \n', 'stop'], ['只发了半截', 'length'], ['无法输出', 'content_filter']]) {
      const work = state.runWriteAction('draft');
      answer(text, reason);
      await work;
      assert.equal(state.candidate, null);
      assert.equal(state.currentChapter.content, ' \n');
      assert.match(state.aiFeedback, /未完成/);
    }
  }
});

test('cloud failure cannot display success and storage failure blocks auto and manual push', async () => {
  const { state, store, cloud } = mount();
  cloud.cloudSyncMessage.value = '加载出错';
  await state.handleCloudPull();
  assert.equal(state.syncNote, '加载出错');
  store.setItem = () => { throw new Error('quota'); };
  state.currentChapter.content = '仍在编辑中。';
  await state.handleCloudSave();
  assert.match(state.storageError, /存储失败/);
  assert.equal(store.syncs, 0);
  assert.equal(store.pushes, 0);
});

test('topic errors never become material and multiple proposals are not merged', async () => {
  const { state, requests, answer } = mount();
  state.topicKeyword = '故乡';
  await vue.nextTick();
  const failed = state.runTopicBrainstorm();
  requests[0].reject(new Error('无响应'));
  await failed;
  state.createProjectFromTopic('short');
  assert.equal(state.projects.length, 2);
  const work = state.runTopicBrainstorm();
  answer('《家书》第一种\n---\n《回家》第二种');
  await work;
  state.createProjectFromTopic('long');
  assert.equal(state.projects.length, 2);
  state.topicResult = state.topicOptions[1];
  state.createProjectFromTopic('long');
  assert.equal(state.currentProject.title, '回家');
  assert.doesNotMatch(state.currentProject.premise, /家书/);
});

test('damaged local archives and other-tab changes are preserved', async () => {
  for (const raw of ['{', '[null]', '[{"id":"a","kind":"long","chapters":[{"id":"x"}]}]']) {
    const { state, store } = mount(raw);
    state.createNewProject('short');
    await state.handleCloudSave();
    assert.equal(store.raw, raw);
    assert.equal(store.pushes, 0);
    assert.match(state.storageError, /读取失败/);
  }
  const { state, store } = mount();
  store.raw = JSON.stringify([book('another-window')]);
  state.currentChapter.content = '本机手改';
  assert.match(state.storageError, /其他窗口/);
  assert.equal(JSON.parse(store.raw)[0].id, 'another-window');
});

test('chapter budget belongs to long-form only, previous excerpts end at exact handoff', () => {
  const short = craft.buildNovelSystemPrompt('short');
  const long = craft.buildNovelSystemPrompt('long');
  assert.match(short, /全篇目标.*8000 至 30000.*本轮只写当前节/);
  assert.match(long, /中文整章通常为 2000 至 3500/);
  assert.doesNotMatch(short + long + source, /水样|滤芯|检测原始|双句号|单句号/);
  const project = book('z');
  project.chapters[0].content = '开头并未提供' + '风'.repeat(10001) + '车钥匙在树下。';
  const task = craft.buildChapterTask(project, project.chapters[1], 'review', '');
  assert.match(task.scope, /部分前文未提供/);
  assert.doesNotMatch(task.userPrompt, /开头并未提供/);
  assert.match(task.userPrompt, /车钥匙在树下/);
});
