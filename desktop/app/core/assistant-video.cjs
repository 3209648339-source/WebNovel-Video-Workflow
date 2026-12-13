'use strict';

const VIDEO_EXECUTE = 'generation.video.execute';
const VIDEO_READS = ['screenplay.video.list', 'screenplay.video.get'];
const CHANNELS = [
  [/\bvidu\b|\bviu\b|生数/i, /vidu/i],
  [/即梦|dreamina/i, /dreamina|jimeng|即梦/i],
  [/可灵|快手|kling/i, /kling|可灵/i],
  [/海螺|minimax/i, /minimax|mmx|海螺/i],
  [/火山|方舟|\bark\b|volcengine/i, /ark|volcengine|火山|方舟/i],
  [/阿里|百炼|通义|dashscope/i, /bailian|dashscope|百炼/i],
  [/running\s*hub/i, /runninghub/i],
  [/lib\s*tv/i, /libtv/i],
  [/小云雀|pippit/i, /pippit|小云雀/i],
  [/pixverse|拍我/i, /pixverse|拍我/i]
];

const VIDEO_CONTRACT =
  '\n实际生成视频使用 generation.video.execute，不能只解释操作或让用户另去点提交。先用 generation.providers.list 获取已配置的模型与能力；用户点名渠道、型号或闲时模式时按原话选择，不能自行换模型或把闲时改成积分。一次调用可以同时提交所选镜头。已有镜头先用 project.get 或 project.context 读取当前作品 id、revision、shots 和 assets，再传 {projectId,shotIds,expectedRevision,providerId?,model?,mode?,referencesByShot?,options?}。单条新视频传 {projectId?,title?,prompt,providerId?,model?,mode?,references?,options?}，会自动进当前作品，空的工作区会话可创建一部新作品收纳。选用本作品参考素材 {assetId,role?}，全能参考模式是 multimodal-to-video。options 可指定 duration、resolution、aspectRatio、offPeak，其中 offPeak:true 为闲时。仅在本轮真实用户明确要求做视频时调用。已提交由后台继续取片并存入作品，查看单条用 generation.get:{projectId,id}，镜头批次用 screenplay.video.get:{projectId,batchId} 或 screenplay.video.list:{projectId}。只在读回 complete 且有登记的素材时报告已出片；其余如实说明进度、积分状态或具体错误。回复含糊任务时说明还缺什么。无需重提来查结果。';

function videoIntent(message) {
  const direct = String(message || '').trim();
  const request = direct.split(/[:：\n]/, 1)[0];
  const followUp = /(?:重新|再(?:生成|做|出)|另(?:生成|做)|新(?:生成|做)|\b(?:again|another)\b)/i;
  const statusQuery =
    /(?:查看|看一下|看下|看看|查一下|查下|检查|查询).{0,32}(?:进度|状态|是否完成|完成[了没吗]|结果|回执)|(?:视频|镜头|短片|成片).{0,15}(?:生成[了没好]|做[好完][了没吗]|完成[了没吗]|是否完成|生成进度)|\b(?:check|status)\b.{0,40}\b(?:video|generation)\b/i;
  if (statusQuery.test(request) && !followUp.test(request)) return null;
  if (
    /(?:别|不要|无需|不用|暂不|先不|停止)(?:直接)?(?:帮我)?(?:再)?(?:生成|制作|提交|出片|做(?:个|一条|一段)?视频)|只(?:想了解|要(?:提示词|步骤|教程|报价|估价)|查(?:报价|进度))|(?:怎么样|怎么|如何|能否|是否|支不支持|支持吗).{0,16}(?:生成|制作|出片)|(?:生成|制作)视频.{0,16}(?:的功能|教程|接口|按钮|权限|怎么用|如何使用)|(?:\bhow (?:do|can|to)\b|\bcan (?:it|this)\b|\bdon't (?:generate|make|create)\b)/i.test(
      request
    )
  )
    return null;
  const channel = CHANNELS.find(([name]) => name.test(request));
  if (
    !/(?:生成|制作|做|生|出|渲染).{0,16}(?:视频|短片|成片)|(?:把|将).{0,45}(?:镜头|分镜|图片|素材).{0,20}(?:生成|生|做成|变成|转成).{0,12}(?:视频|短片|成片)|(?:请|帮我|给我|直接|开始|现在|去|用|走).{0,35}(?:出片|生视频|跑视频)|\b(?:generate|create|make|render)\b.{0,45}\b(?:video|clip)\b/i.test(
      request
    ) &&
    !(channel && /(?:生成|制作|生(?:一条|一段|一支|一个)|出片|make|generate)/i.test(request)) &&
    !/(?:视频|镜头|短片|成片).{0,16}(?:重做|重新生成|再生成|重新出片)/.test(request)
  )
    return null;
  const limit =
    /(?:最多|最高|上限(?:为|是)?|不超过|不多于|至多|预算(?:为|是)?|(?:扣费|消耗)限于)\s*(\d+(?:\.\d+)?)\s*(?:个)?积分/.exec(
      direct
    );
  const noCharge =
    /(?:不要|别|不|无需|不能)(?:再)?(?:扣|花|付|用)积分|只(?:用|走)免费|\b(?:free only|no credits)\b/i.test(
      request
    );
  const offPeak =
    /(?:不用|不要|别用|不走)\s*闲时|(?:只用|使用|走)\s*(?:普通)?积分模式|\bcredits only\b/i.test(
      request
    )
      ? false
      : /闲时|\bnopeak\b|\boff[- ]peak\b/i.test(request)
        ? true
        : undefined;
  const access = /(?:CLI|网页\s*Token|账号\s*Token)/i.test(request)
    ? 'cli'
    : /\bAPI(?:\s*Key)?\b/i.test(request)
      ? 'api'
      : undefined;
  return {
    channel: channel?.[1],
    access,
    offPeak,
    maxCanvasCredits: noCharge ? 0 : limit ? Number(limit[1]) : undefined
  };
}

function startedReply({ task, batch, canvasConfirmationRequired }) {
  const tasks = batch?.tasks || [task];
  const completed = tasks.filter((item) => item.status === 'complete' && item.assetIds?.length);
  const queued = tasks.filter((item) => !item.error && (item.taskId || item.id));
  if (completed.length === tasks.length)
    return `已生成 ${completed.length} 条视频，成片已存入当前作品。`;
  if (!queued.length) return '已登记视频生成任务，提交遇到问题。可以在「任务与结果」查看具体原因。';
  if (canvasConfirmationRequired)
    return `已登记 ${queued.length} 条即梦视频任务。报价出来后，在「任务与结果」确认积分即可开始生成。`;
  const awaitingCredits = queued.some((item) => item.status === 'awaiting_credit_approval');
  return `已将 ${queued.length} 条视频任务交给后台。${awaitingCredits ? '待确认的积分报价可在任务里查看。' : '生成完成后会自动取回并保存到作品。'}进度在「任务与结果」里查看。`;
}

function selectProvider(connectionList, args, intent) {
  const available = (connectionList?.providers || []).filter(
    (item) =>
      item.kind === 'video' &&
      (!intent.access || Boolean(item.cliChannelId) === (intent.access === 'cli'))
  );
  const relevant = intent.channel
    ? available.filter((item) => intent.channel.test(`${item.vendorId} ${item.cliChannelId}`))
    : available;
  if (args.providerId) return relevant.find((item) => item.id === args.providerId);
  return (
    relevant.find((item) => item.isDefault || item.id === connectionList?.defaults?.video) ||
    (intent.channel ? relevant[0] : undefined)
  );
}

module.exports = {
  VIDEO_EXECUTE,
  VIDEO_READS,
  VIDEO_CONTRACT,
  videoIntent,
  selectProvider,
  startedReply
};
