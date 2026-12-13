// node --test tests/script-studio.test.mjs (Node 24). Vue 组件真实 setup，内存存档和延迟模型回包。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vue from 'vue';
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc';
import ts from 'typescript';
import * as craft from '../src/utils/craftEngine.ts';

const filename = 'ScriptStudioView.vue';
const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8');
const { descriptor, errors } = parse(source, { filename });
assert.deepEqual(errors, []);
const { content } = compileScript(descriptor, { id: 'script' });
const compiled = ts.transpileModule(content, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
});
const loadComponent = new Function('require', 'exports', 'localStorage', 'window', compiled.outputText);
const branches = '1-1 门外 日 外\n陈青：谁带走了她？\n【选项A】去车站寻找，耽误上班。\n【选项B】先联系朋友，暴露行踪。';
const incomingNovel = { bookTitle: '夜车', chapterTitle: '第2章', content: '父亲折好车票，放进口袋。' };
function mount({ style = 'sinking-ai', incoming = null, raw, intent, failRead = '', episodes = [
  { id: 'a', title: '第一集', content: '阿云：妈，来信了。 \n' },
  { id: 'b', title: '第二集', content: '小叶：爸呢？' }
] } = {}) {
  const requests = [];
  const transfers = [];
  const store = new Map([['style', style], ['episodes', raw ?? JSON.stringify(episodes)]]);
  const access = { syncs: 0, pushes: 0, writes: 0, failWrite: '', failRead };
  const storage = {
    getItem(key) {
      if (access.failRead === key) throw new Error('storage disabled');
      return store.get(key) ?? null;
    },
    setItem(key, value) {
      if (access.failWrite === key) throw new Error('quota');
      access.writes++;
      store.set(key, value);
    },
    removeItem(key) { store.delete(key); }
  };
  const service = (request) => new Promise((resolve, reject) => requests.push({ request, resolve, reject }));
  const modules = {
    vue, '../data/catalog': { CREDIT_MODELS: [] }, './MoliIcons.vue': {},
    '../utils/craftEngine': craft,
    '../services/api': { runCreditTextModel: service, sendAssistantMessage: (messages) => service({ messages }) },
    '../services/cloudSync': {
      LS_KEYS: { scripts: 'episodes', scriptStyle: 'style', scriptTitle: 'title' },
      cloudSyncTick: vue.ref(0), cloudHydrationTick: vue.ref(0), cloudSyncMessage: vue.ref('待同步'),
      getAgentModelForRole: () => 'test-writer', getUserCustomRules: () => '保留原有方言',
      scheduleCloudSync() { access.syncs++; },
      async pushWorkspaceToCloudNow() {
        access.pushes++;
        return { episodeCount: JSON.parse(store.get('episodes')).length };
      }
    }
  };
  const exports = {};
  loadComponent((name) => { assert.ok(Object.hasOwn(modules, name), name); return modules[name]; },
    exports, storage, { confirm: () => true });
  const renderer = vue.createRenderer({ insert() {}, remove() {}, createComment() { return {}; } });
  const app = renderer.createApp({ ...exports.default, render: () => null }, {
    user: { id: 'u1' }, liveConnected: true, incomingNovel: incoming, intent, onGoVideo: (v) => transfers.push(v)
  });
  const state = app.mount({}).$.setupState;
  const answer = (content, finishReason = 'stop') => requests.at(-1).resolve({content, finishReason});
  return { state, answer, requests, store, app, access, transfers, cloud: modules['../services/cloudSync'] };
}

test('script preview template compiles and incoming novel leaves existing episode intact', async () => {
  assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: 'script' }).errors, []);
  const { state, answer, requests, store } = mount({ incoming: incomingNovel });
  assert.equal(state.episodes.length, 3);
  assert.equal(state.currentEp.content, '');
  state.brief = '只拍车票，不揭露目的地。';
  const work = state.runScriptAI('adapt');
  const [sys, user] = requests[0].request.messages;
  assert.match(sys.content, /保留原有方言/);
  assert.match(user.content, /父亲折好车票/);
  assert.match(user.content, /不揭露目的地/);
  assert.match(user.content, /夜车/);
  answer('父亲：明天再说。');
  await work;
  assert.equal(state.currentEp.content, '');
  state.adoptScript();
  await vue.nextTick();
  assert.equal(JSON.parse(store.get('episodes'))[2].content, '父亲：明天再说。');
  assert.equal(state.episodes[0].content, '阿云：妈，来信了。 \n');
  state.undoScript();
  assert.equal(state.currentEp.content, '');
});

for (const mode of ['adapt', 'optimize', 'next']) {
  test(mode + ' waits for adoption, undo restores original body, order and selection', async () => {
    const { state, answer, requests } = mount();
    state.sourceNovelText = '来源章节与手改';
    state.brief = '保留车站';
    const original = JSON.stringify(state.episodes);
    const work = state.runScriptAI(mode);
    const text = requests[0].request.messages[1].content;
    assert.match(text, /来源章节与手改/);
    assert.match(text, /保留车站/);
    assert.match(text, /妈，来信了/);
    answer('母亲：你拆开吧。');
    await work;
    assert.equal(JSON.stringify(state.episodes), original);
    state.adoptScript();
    assert.equal(state.currentEp.content, '母亲：你拆开吧。');
    assert.equal(state.episodes.length, mode === 'next' ? 3 : 2);
    state.undoScript();
    assert.equal(JSON.stringify(state.episodes), original);
    assert.equal(state.activeEpId, 'a');
    assert.equal(state.brief, '保留车站');
  });

  test(mode + ' edit during request prevents adoption', async () => {
    const { state, answer } = mount();
    const work = state.runScriptAI(mode);
    state.currentEp.content = '保留手改。';
    answer('迟到内容');
    await work;
    state.adoptScript();
    assert.equal(state.currentEp.content, '保留手改。');
    assert.equal(state.episodes.length, 2);
    assert.notEqual(state.candidate.revision, state.revision);
  });
}

test('switching episode and back drops old request and keeps source materials separate', async () => {
  const { state, answer } = mount();
  state.sourceNovelText = '甲集原稿';
  state.brief = '甲集指令';
  const work = state.runScriptAI('optimize');
  state.activeEpId = 'b';
  assert.equal(state.brief, '');
  assert.equal(state.sourceNovelText, '');
  state.sourceNovelText = '乙集素材';
  state.activeEpId = 'a';
  assert.equal(state.sourceNovelText, '甲集原稿');
  answer('切换前结果');
  await work;
  assert.equal(state.candidate, null);
});

test('normal and free routes reject short, blank or filtered replies and cannot undo over later edits', async () => {
  const { state, answer } = mount();
  for (const model of ['test-writer', 'builtin-free']) {
    state.selectedModel = model;
    for (const reason of ['length', 'content_filter', 'stop']) {
      const work = state.runScriptAI('optimize');
      answer(reason === 'stop' ? ' \n' : '半截剧本', reason);
      await work;
      assert.equal(state.candidate, null);
    }
  }
  const work = state.runScriptAI('next');
  answer('新剧本');
  await work;
  state.adoptScript();
  state.currentEp.content = '再次手改。';
  state.undoScript();
  assert.equal(state.episodes.length, 3);
  assert.equal(state.currentEp.content, '再次手改。');
});

test('interactive format has no competing last-line constraint and cannot silently drop a branch', async () => {
  const { state, answer, requests } = mount({ style: 'interactive' });
  state.currentEp.content = branches;
  await state.runScriptAI('next');
  assert.equal(requests.length, 0);
  state.branch = 'B';
  const work = state.runScriptAI('next');
  const [system, user] = requests[0].request.messages;
  assert.doesNotMatch(system.content + user.content, /最后一行|末行|钩子台词/);
  assert.match(user.content, /只承接【选项B】/);
  answer('阿青：再等等。\n【选项A】出发');
  await work;
  assert.ok(state.candidate.error);
  state.adoptScript();
  assert.equal(state.episodes.length, 2);
  state.candidate = null;
  const polish = state.runScriptAI('optimize');
  answer(branches.replace('带走', '接走'));
  await polish;
  state.adoptScript();
  assert.match(state.currentEp.content, /接走/);
  assert.match(state.currentEp.content, /【选项B】/);
});

test('changing interactive choices clears an earlier branch and rejects malformed source', async () => {
  const { state, requests } = mount({ style: 'interactive' });
  state.currentEp.content = branches;
  state.branch = 'A';
  state.currentEp.content = branches.replace('车站', '河边');
  assert.equal(state.branch, '');
  state.currentEp.content = '陈青：去吧。\n【选项A】去河边。';
  state.branch = 'B';
  await state.runScriptAI('next');
  assert.equal(requests.length, 0);
  assert.match(state.statusMsg, /补齐/);
});

test('bad local script JSON, nested values or duplicate IDs never turn into an empty saved directory', async () => {
  const valid = { id: 'e1', title: '', content: '' };
  for (const raw of [
    '', '{', 'null', '{}', '[null]', '[[1]]', JSON.stringify([{ ...valid, id: '  ' }]),
    JSON.stringify([valid, valid]), JSON.stringify([{ ...valid, content: 1 }]),
    JSON.stringify([{ ...valid, title: {} }]), JSON.stringify([{id:'x'}])
  ]) {
    const { state, store, access } = mount({
      raw, intent: { nonce: 1, style: 'interactive', createNew: true }, incoming: incomingNovel
    });
    state.projectTitle = '改编后名称';
    await state.saveScriptToRainyun();
    assert.equal(store.get('episodes'), raw);
    assert.equal(store.get('style'), 'sinking-ai');
    assert.equal(store.has('title'), false);
    assert.equal(access.syncs + access.pushes + access.writes, 0);
    assert.match(state.storageError, /读取失败/);
  }
});

test('unreadable keys and unknown style disable both local and cloud writes', async () => {
  for (const scenario of [{style: 'unknown'}, ...['style', 'title', 'episodes'].map((failRead) => ({ failRead }))]) {
    const { state, access } = mount(scenario);
    state.addEpisode();
    await state.saveScriptToRainyun();
    assert.match(state.storageError, /暂停保存/);
    assert.equal(access.syncs + access.pushes + access.writes, 0);
  }
});

test('a valid empty directory, empty body or title and extra fields are retained', async () => {
  const first = mount({ episodes: [] });
  first.state.addEpisode();
  assert.equal(first.access.syncs, 1);
  const { state, store, access } = mount({ episodes: [{ id: 'e', title: '', content: '', extra: { keep: 1 } }] });
  assert.equal(state.storageError, '');
  state.projectTitle = '';
  await state.saveScriptToRainyun();
  assert.equal(store.get('title'), '');
  assert.equal(JSON.parse(store.get('episodes'))[0].extra.keep, 1);
  assert.equal(access.pushes, 1);
});

test('another tab changing any script key or a new account blocks stale writes even after generic sync tick', async () => {
  for (const key of ['episodes', 'style', 'title', 'account']) {
    const { state, store, access, cloud } = mount();
    if (key === 'account') cloud.LS_KEYS.scripts = 'another-id:episodes';
    else store.set(key, key === 'episodes' ? '[]' : key === 'style' ? 'boutique' : '另一个新标题');
    const before = [...store];
    cloud.cloudSyncTick.value++;
    await vue.nextTick();
    state.currentEp.content = '旧窗口尚未保存的改动';
    await state.saveScriptToRainyun();
    assert.deepEqual([...store], before);
    assert.equal(state.currentEp.content, '旧窗口尚未保存的改动');
    assert.equal(access.syncs + access.pushes + access.writes, 0);
    assert.match(state.storageError, /其他窗口/);
  }
});

test('partial local writes roll back, remain visible and can be retried without sending the old archive', async () => {
  const { state, store, access, cloud } = mount();
  const before = [...store];
  access.failWrite = 'title';
  state.currentEp.content = '手改还在当前页';
  await state.saveScriptToRainyun();
  assert.deepEqual([...store], before);
  assert.equal(access.syncs + access.pushes, 0);
  assert.match(state.storageError, /暂停同步/);
  cloud.cloudHydrationTick.value++;
  assert.equal(state.currentEp.content, '手改还在当前页');
  access.failWrite = '';
  await state.saveScriptToRainyun();
  assert.equal(access.pushes, 1);
  assert.equal(state.storageError, '');
  assert.equal(JSON.parse(store.get('episodes'))[0].content, '手改还在当前页');
});

test('confirmed cloud pull updates mounted script without uploading old data and invalidates delayed model replies', async () => {
  const { state, store, access, cloud, answer } = mount();
  state.selectedModel = 'my-selection';
  state.activeEpId = 'b';
  const work = state.runScriptAI('optimize');
  store.set('episodes', JSON.stringify([{id:'b', title:'云端新集', content:'第二集改稿'}]));
  store.set('title', '已从云端加载');
  store.set('style', 'interactive');
  cloud.cloudHydrationTick.value++;
  cloud.cloudSyncTick.value++;
  answer('上一稿的延迟回复');
  await work;
  assert.equal(state.episodes.length, 1);
  assert.equal(state.activeEpId, 'b');
  assert.equal(state.currentEp.content, '第二集改稿');
  assert.equal(state.projectTitle, '已从云端加载');
  assert.equal(state.scriptStyle, 'interactive');
  assert.equal(state.selectedModel, 'my-selection');
  assert.equal(state.candidate, null);
  assert.equal(access.syncs + access.pushes + access.writes, 0);
  store.set('episodes', JSON.stringify([{id:'x', title:'全新集', content:'正文'}]));
  cloud.cloudHydrationTick.value++;
  assert.equal(state.activeEpId, 'x');
  store.set('episodes', '[]');
  cloud.cloudHydrationTick.value++;
  assert.equal(state.currentEp, null);
  assert.equal(state.activeEpId, '');
  assert.equal(access.syncs + access.writes, 0);
  state.addEpisode();
  assert.equal(access.syncs, 1);
  assert.equal(state.storageError, '');
});

test('互动剧转分镜保留所选分支和本集标题，原始分支不改写', () => {
  const {state,app,transfers} = mount({style:'interactive',episodes:[{id:'a',title:'车站',content:branches}]});
  state.branch = 'B';
  state.sendToVideo();
  assert.equal(transfers[0].mode, 'interactive');
  assert.match(transfers[0].script, /车站[\s\S]*【选项B】先联系朋友/);
  assert.doesNotMatch(transfers[0].script, /【选项A】/);
  assert.equal(state.currentEp.content, branches);
  state.branch = '';
  state.sendToVideo();
  assert.ok(transfers[1].script.endsWith(branches));
  app.unmount();
});
