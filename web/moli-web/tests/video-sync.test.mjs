// node --test tests/video-sync.test.mjs — 真实 Vue setup、内存用户和延迟回执。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as vue from 'vue';
import { parse, compileScript, compileTemplate } from 'vue/compiler-sfc';
import ts from 'typescript';

function compile(filename) {
  const source = readFileSync(new URL('../src/components/' + filename, import.meta.url), 'utf8');
  const { descriptor, errors } = parse(source, { filename });
  assert.deepEqual(errors, []);
  assert.deepEqual(compileTemplate({ filename, id: 'video', source: descriptor.template.content }).errors, []);
  assert.doesNotMatch(source, /方案已自动同步|已同步至云存储 的历史|净水器/);
  const { content } = compileScript(descriptor, { id: 'video' });
  const compiled = ts.transpileModule(content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  });
  return new Function('require', 'exports', 'localStorage', compiled.outputText);
}

const video = compile('VideoStudioView.vue');
const edit = compile('VideoEditView.vue');

function mount(component, intent) {
  const store = {
    raw: JSON.stringify(Array.from({ length: 30 }, (_, i) => ({ id: String(i), planOutput: '旧内容' }))),
    fail: false, syncs: 0, writes: 0,
    getItem() { return this.raw; },
    setItem(_key, val) {
      if (this.fail) throw new Error('模拟本机空间不足');
      this.raw = val;
      this.writes++;
    }
  };
  const cloud = {
    LS_KEYS: { editPlans: 'edit-A', videoPlans: 'video-A' },
    cloudSyncTick: vue.ref(0), cloudSyncMessage: vue.ref('尚未同步'),
    getAgentModelForRole: () => 'fixture',
    scheduleCloudSync: () => { store.syncs++; }
  };
  const requests = [];
  const respond = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
  const modules = {
    vue, '../services/cloudSync': cloud,
    '../services/api': { runCreditTextModel: respond, sendAssistantMessage: respond,
      runCreditImageModel: respond, runCreditVideoModel: respond, saveCloudCover: respond },
    '../utils/craftEngine': {}, '../data/catalog': { CREDIT_MODELS: [] }, './MoliIcons.vue': {}
  };
  const exports = {};
  component((id) => { assert.ok(Object.hasOwn(modules, id)); return modules[id]; }, exports, store);
  const renderer = vue.createRenderer({ insert() {}, remove() {}, createComment() { return {}; } });
  const app = renderer.createApp({ ...exports.default, render: () => null }, { user: { id: 'A' }, intent });
  const s = app.mount({}).$.setupState;
  const answer = (data) => requests.at(-1).resolve(data);
  return { s, answer, requests, store, cloud, app };
}

for (const [name, component, input, output, run, remove, plans, note] of [
  ['分镜', video, 'scriptInput', 'planOutput', 'generateShotPlan', 'deleteSavedPlan', 'savedPlans', 'planSyncNote'],
  ['剪辑', edit, 'editBrief', 'planResult', 'makeEditPlan', 'deleteSavedEdit', 'savedEdits', 'syncNote']
]) {
  test(name + '新增不截掉历史方案，落盘后才调度云同步', async () => {
    const { s, store, answer } = mount(component);
    s[input] = '方案';
    const work = s[run]();
    answer({ content: '新内容', finishReason: 'stop' });
    await work;
    assert.equal(s[plans].length, 31);
    assert.equal(JSON.parse(store.raw).at(-1).id, '29');
    assert.equal(store.writes, 1);
    assert.equal(store.syncs, 1);
    assert.doesNotMatch(s[note], /已同步/);
  });

  test(name + '空间不足或旧缓存损坏，新增保留可导出结果，删除不丢原稿', async () => {
    const { s, store, answer } = mount(component);
    store.fail = true;
    s[input] = '规划';
    const work = s[run]();
    answer({ content: '仍可导出' });
    await work;
    assert.equal(s[output], '仍可导出');
    assert.equal(s[plans].length, 30);
    assert.match(s[note], /未写入/);
    s[remove]('0');
    assert.equal(s[plans].length, 30);
    store.fail = false;
    store.raw = '{';
    s[remove]('0');
    assert.equal(store.raw, '{');
    assert.equal(store.syncs, 0);
  });

  test(name + '在途编辑、账号切换、离开页面、截断与空回包都保护旧方案', async () => {
    for (const cause of ['edit', 'session', 'unmount', 'empty', 'length', 'newer']) {
      const { s, store, answer, app, cloud } = mount(component);
      s[input] = '原要求';
      s[output] = '原结果';
      const work = s[run]();
      if (cause === 'edit') { s[input] = '修改'; s[input] = '原要求'; }
      if (cause === 'session') cloud.LS_KEYS = { editPlans: 'edit-B', videoPlans: 'video-B' };
      if (cause === 'unmount') app.unmount();
      if (cause === 'newer') {
        store.raw = '[{"id":"新版"}]';
        cloud.cloudSyncTick.value++;
        await vue.nextTick();
      }
      answer({ content: cause === 'empty' ? ' ' : '后到回复', finishReason: cause === 'length' ? 'length' : 'stop' });
      await work;
      assert.equal(s[output], '原结果', cause);
      assert.equal(store.writes + store.syncs, 0, cause);
    }
  });
}

test('关键帧和视频迟到不覆盖新方案，也不跨账号上传', async () => {
  for (const switched of [false, true]) {
    const { s, requests, store, cloud } = mount(video);
    s.keyframePrompt = '夜景';
    s.videoPrompt = '片段';
    const frame = s.generateKeyframe();
    const clip = s.generatePreviewVideo();
    if (switched) cloud.LS_KEYS = { videoPlans: 'video-B' };
    else s.resetNewPlan();
    requests[0].resolve({ imageSrc: 'data:image/png;base64,QQ==' });
    requests[1].resolve({ videoUrl: 'memory://old' });
    await Promise.all([frame, clip]);
    assert.equal(requests.length, 2);
    assert.equal(s.keyframeImg, '');
    assert.equal(s.videoUrl, '');
    assert.equal(store.syncs, 0);
  }
});

test('打开无关键帧的项目不串图，封面未获回执时仍保留本机预览', async () => {
  const { s, requests, answer } = mount(video);
  s.keyframeImg = '原图';
  s.openSavedPlan({ id: 'fresh', mode: 'sinking', scriptInput: '', planOutput: '' });
  assert.equal(s.keyframeImg, '');
  s.keyframePrompt = '测试画面';
  const frame = s.generateKeyframe();
  answer({ imageSrc: 'data:image/png;base64,QQ==' });
  await vue.nextTick();
  requests.at(-1).reject(new Error('测试云端失败'));
  await frame;
  assert.match(s.mediaMsg, /保存失败/);
  assert.ok(s.keyframeImg);
});

test('接收互动剧进入新分镜草稿，保留原方案且不自动请求生成',()=>{
  const script = '《出发》车站\n钟声响了。\n【选项B】先联系朋友。';
  const {s,requests,store,app}=mount(video,{nonce:801,mode:'interactive',script,createNew:true});
  assert.equal(s.sub,'interactive');
  assert.equal(s.scriptInput,script);
  assert.equal(s.activePlanId,'');
  assert.equal(store.writes,0);
  assert.equal(requests.length,0);
  app.unmount();
});
