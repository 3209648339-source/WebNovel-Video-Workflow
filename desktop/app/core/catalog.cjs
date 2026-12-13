'use strict';

const documents = [
  ['foundation', '账号与项目定位', '确定受众、立场、身份与边界；未经作者同意不改定位。'],
  ['research', '扫榜与证据', '记录来源、时间与可核验数据；不能把旧闻或猜测当热榜。'],
  ['dissection', '对标拆解', '分别拆结构、立场、剧情与排版，提取方法而非复制内容。'],
  ['topic', '主题设计', '问题、冲突、受众收益和立场，进入编辑讨论。'],
  ['outline', '故事大纲', '人物欲望、代价、因果与结尾回收。'],
  ['volumeOutline', '分卷规划', '长篇按目标卷数规划阶段目标、因果与收束；仍由作者确认。'],
  ['chapterOutline', '章节细纲', '展开当前章节的行动、信息与因果，保持现行长篇体系。'],
  ['novel', '小说正文', '中短篇与中长篇正式生产门保持各自体系；本编辑器不冒充终审。'],
  ['article', '公众号文章', '正文、证据、配图位置与读者行动；发布前由作者确认。'],
  ['script', '精品剧本', '人物行动、场景、对白与叙事节奏，进入编辑讨论。'],
  ['prompts', '镜头提示词', '与稳定镜号对应，明确人物、场景、动作和声音。'],
  ['voice', '配音与音乐', '记录声线、读法、节奏与授权来源。'],
  ['review', '质量检查', '记录发现、修复、版本与未解决项，不能只写通过。'],
  ['publish', '发布准备', '标题、封面、简介和平台检查；本地完成不等于发布。'],
  ['retrospective', '发布复盘', '记录实际结果、用户反馈与适用条件。']
].map(([key, title, guidance]) => ({ key, title, guidance }));

const stages = [
  ['foundation', '定位确认', ['foundation']],
  ['research', '扫榜核验', ['research']],
  ['dissection', '对标拆解', ['dissection']],
  ['topic', '主题设计', ['topic']],
  ['outline', '大纲设计', ['outline']],
  ['volumeOutline', '分卷规划', ['volumeOutline']],
  ['chapterOutline', '章节细纲', ['chapterOutline']],
  ['novel', '小说创作', ['novel']],
  ['article', '公众号图文', ['article']],
  ['script', '剧本设计', ['script']],
  ['storyboard', '图文拉片', ['script']],
  ['prompts', '镜头提示词', ['prompts']],
  ['assets', '正式资产', []],
  ['voice', '配音与音乐', ['voice']],
  ['edit', '视频剪辑', []],
  ['review', '质检', ['review']],
  ['publish', '发布准备', ['publish']],
  ['retrospective', '复盘', ['retrospective']]
].map(([key, title, requiredDocuments]) => ({ key, title, requiredDocuments }));

const nodeTypes = [
  ['topic', '扫榜与选题'],
  ['text', '文本资料'],
  ['script', '剧本'],
  ['storyboard', '图文拉片'],
  ['prompt', '生成提示词'],
  ['image', '图像'],
  ['video', '视频'],
  ['audio', '配音'],
  ['reference_audio', '参考音频'],
  ['asset', '素材卡'],
  ['final', '成片'],
  ['group', '分组']
].map(([key, title]) => ({ key, title }));

// Edges express usable upstream inputs. Groups are layout containers, never data sources.
const compatibility = {
  topic: ['text', 'script', 'storyboard', 'prompt', 'image', 'video'],
  text: ['topic', 'text', 'script', 'storyboard', 'prompt', 'image', 'video', 'audio'],
  script: ['text', 'storyboard', 'prompt', 'image', 'video', 'audio'],
  storyboard: ['text', 'prompt', 'image', 'video', 'audio'],
  prompt: ['text', 'prompt', 'image', 'video', 'audio'],
  image: ['prompt', 'image', 'video', 'final'],
  video: ['storyboard', 'video', 'audio', 'final'],
  audio: ['video', 'audio', 'final'],
  reference_audio: ['video', 'audio', 'final'],
  asset: ['image', 'video', 'audio', 'final'],
  final: [],
  group: []
};

module.exports = {
  documents,
  stages,
  nodeTypes,
  compatibility,
  projectSettings: [
    { key: 'audience', title: '目标人群', maxLength: 20000 },
    { key: 'stance', title: '账号立场', maxLength: 20000 },
    { key: 'persona', title: '人设与人物小传', maxLength: 20000 },
    { key: 'agentInstructions', title: '项目 Agent 要求', maxLength: 100000 }
  ],
  commands: [
    'app.state',
    'project.create',
    'project.get',
    'project.context',
    'project.workflow',
    'project.setup',
    'project.source.bind',
    'project.source.import',
    'project.save',
    'document.save',
    'shot.save',
    'shot.remove',
    'shots.merge',
    'canvas.save',
    'canvas.get',
    'canvas.node.create',
    'canvas.node.update',
    'canvas.node.remove',
    'canvas.node.saveAsset',
    'canvas.edge.connect',
    'canvas.edge.remove',
    'canvas.node.run',
    'canvas.run.get',
    'canvas.run.list',
    'character.save',
    'character.voice.bind',
    'review.save',
    'stage.complete',
    'project.history',
    'project.restore',
    'settings.save',
    'request.create',
    'request.get',
    'request.list',
    'request.claim',
    'request.cancel',
    'request.complete',
    'request.adopt'
  ],
  projectTypes: ['novel', 'article', 'script', 'bundle'],
  markets: ['中国', '美国', '英国', '日本', '印尼'],
  themes: ['sakura', 'night', 'light'],
  capabilities: {
    localProjects: true,
    localHistory: true,
    assetImport: true,
    storyboard: true,
    projectPackageImport: true,
    // Base store capabilities; StudioHost adds its membership service. Live
    // connectivity is reported by membership.status, never a static capability.
    agentRequests: true,
    membership: false,
    automaticPublication: false,
    paidGeneration: true,
    canvasTextGeneration: true,
    versionedSkills: true,
    videoWorkflows: false,
    // 链路工具面（spec/13）：22 条命令已注册；说书稿在 P0 为本地降级（不接付费 TTS）。
    agentChain: true,
    narration: true
  }
};
