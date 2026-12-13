'use strict';
// Internal planning units are persisted with their dependencies. Only the fully
// assembled plan is published as a workflow artifact and submitted for review.
const { createHash } = require('node:crypto');
const { shortChapterCount } = require('./writing-short-contract.cjs');
const { outlineInstruction } = require('./writing-prompts.cjs');
const preparation = require('./writing-short-preparation.cjs');
const VERSION = 'reignix.planning-tasks.v1';
const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
const copy = (value) => JSON.parse(JSON.stringify(value));
function fail(message) {
  throw Object.assign(new Error(message), { code: 'WRITING_PLANNING_TASK' });
}
function check(signal) {
  if (signal.aborted)
    throw Object.assign(new Error('已停止内部规划，已完成内容保留。'), {
      code: 'WRITING_CANCELLED'
    });
}
function selected(run, step) {
  return (
    ['short', 'long'].includes(run.input.kind) &&
    !run.input.longformVersion &&
    ['proposal', 'volume', 'outline'].includes(step)
  );
}
function tasks(run, step) {
  if (step === 'outline') {
    const start = run.input.kind === 'short' ? 1 : run.windowStart || 1;
    const count =
      run.input.kind === 'short'
        ? shortChapterCount(run.input)
        : Math.min(6, run.volumeEnd - start + 1);
    if (!Number.isSafeInteger(count) || count < 1) fail('本次章纲范围无效，未启动模型。');
    return Array.from({ length: count }, (_, i) => ({
      id: `chapter-${start + i}`,
      number: start + i,
      title: `第${start + i}章规划`
    }));
  }
  return step === 'volume'
    ? [
        {
          id: 'goal',
          title: '本卷目标与冲突',
          instruction:
            '只规划当前卷的目标、主要冲突、开局前态与起承转合的骨架，保持全书已确认方向。'
        },
        {
          id: 'cast',
          title: '本卷人物与应对',
          instruction:
            '只展开本卷人物私欲、关系压力、对手的独立应对和可用资源规则，不复印上一部分。'
        },
        {
          id: 'causality',
          title: '本卷主线与回报',
          instruction: '只展开本卷因果推进、关键选择、埋设与回收及主要阶段回报，不写逐章执行卡。'
        },
        {
          id: 'ending',
          title: '卷末结算与状态',
          instruction:
            '只明确本卷高潮、卷末结算、人物状态与知情、未决承诺及进入后续的前态，不规划下一卷。核对与前面部分的承接；发现冲突写清准确修正，不隐瞒。'
        }
      ]
    : [
        {
          id: 'premise',
          title: '核心梗与故事方向',
          instruction:
            '只确定本稿核心梗、情绪承诺、开局具体异常与对手、最重要的未决创作选择及选择理由。用紧凑骨架交代主线发展和最终结局方向，让后续任务能围绕同一完整故事展开。参考关系功能与标签按本次要求兑现；独特装置和事件序列必须独立重构。'
        },
        {
          id: 'characters',
          title: '人物与关系',
          instruction:
            '承接已确定核心梗，只展开主要人物的具体人设、眼下所求、资源和限制、关系压力、各方独立应对与转变依据，不复印核心梗，不写正文。'
        },
        {
          id: 'causality',
          title: '主线因果与持续看点',
          instruction:
            '承接核心梗和人物，只展开从开局到高潮前的具体因果链、对手变招、主角主动选择、实际后果、信息释放和持续新看点。说明如何走向已定结局，不用多次同功能羞辱或解释代替推进，不写逐章细纲。'
        },
        {
          id: 'ending',
          title: '高潮、结局与承接',
          instruction:
            '承接前三部分，只展开高潮的具体选择与回应、完整结局、关系与伏笔兑现、时间知情物件的关键依赖。检查前面各部分是否一致；发现冲突写出准确修正，不把未决结局留给后续。长篇另明确上中下阶段与卷划分，不输出正文或全部章节细纲。'
        }
      ];
}
function parseOutline(raw, run, task) {
  let value;
  try {
    value = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  } catch {
    fail(`${task.title}没有返回完整JSON，已完成的其他任务保留。`);
  }
  if (
    !Array.isArray(value?.chapters) ||
    value.chapters.length !== 1 ||
    value.chapters[0]?.number !== task.number ||
    !['title', 'goal', 'conflict'].every(
      (key) => typeof value.chapters[0][key] === 'string' && value.chapters[0][key].trim()
    )
  )
    fail(`${task.title}缺少本章完整目标与冲突，未把片段当作完整细纲。`);
  preparation.validateShortPreparationOutline(run, value);
  return value;
}
function validate(raw, run, step, task) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0'))
    fail(`${task.title}返回空白或无效内容。`);
  return step === 'outline' ? parseOutline(raw, run, task) : raw;
}
async function generate(service, run, step, prompt, context, signal, seat) {
  const units = tasks(run, step),
    dependencies = () =>
      hash({
        version: VERSION,
        step,
        input: run.input,
        prompt,
        context,
        guideSha256: run.guides.sha256,
        skillsVersion: run.skills?.version,
        units
      }),
    dependencySha256 = dependencies();
  const assertCurrent = () => {
    check(signal);
    if (dependencies() !== dependencySha256)
      fail('内部规划期间输入或上游材料已变化，原响应已保留，未组装或发布旧来源方案。');
  };
  run.planningTasks ||= {};
  let checkpoint = run.planningTasks[step];
  if (!checkpoint || checkpoint.dependencySha256 !== dependencySha256) {
    checkpoint = run.planningTasks[step] = { version: VERSION, dependencySha256, entries: [] };
    service.write(run);
  }
  const completed = [];
  for (const [index, task] of units.entries()) {
    assertCurrent();
    const upstreamSha256 = hash(completed.map((e) => ({ id: e.id, sha256: e.sha256 })));
    let entry = checkpoint.entries[index];
    if (
      entry &&
      (entry.id !== task.id ||
        entry.upstreamSha256 !== upstreamSha256 ||
        hash(entry.content) !== entry.sha256)
    )
      fail('内部规划检查点的来源或内容已变化，未复用不一致材料。');
    if (!entry || entry.invalid) {
      const prior = completed.map((e) => ({ id: e.id, title: e.title, content: e.content }));
      const taskContext = {
        ...context,
        requiresJson: step === 'outline',
        planningTask: {
          version: VERSION,
          step,
          id: task.id,
          index: index + 1,
          total: units.length,
          chapterNumber: task.number,
          dependencySha256,
          upstreamSha256,
          finalAssembly: 'local_only'
        },
        completedPlanningTasks: prior,
        ...(run.pendingReplan?.instruction
          ? { planningRevisionInstruction: run.pendingReplan.instruction }
          : {})
      };
      let instruction;
      if (step === 'outline') {
        instruction = outlineInstruction({
          kind: run.input.kind,
          start: task.number,
          count: 1,
          run
        });
        instruction = instruction.replace(
          '覆盖完整故事、逐章因果推进与结局，不漏后半。',
          '这是完整故事中的单章规划，本次仅输出当前章，不把全书事件压缩到一章。'
        );
        instruction += `\n本次范围共${units.length}个待规划章节，当前仅第${task.number}章。沿完整proposal和completedPlanningTasks承接；只有全书最终章兑现最终结局。每个字段具体而紧凑，keyCollisions只保留本章关键场景。creativeQuestions只补本章必要的新决定，不重复已有决定。planningRevisionInstruction若存在，是本次用户明确修改意见，必须落实；previous是旧方案参考，不是要求复印。最终只返回chapters数组中编号为${task.number}的一个章纲，不输出其他章节，程序会完整组装全部章纲再统一审读。`;
      } else {
        instruction = `当前完整阶段任务：${prompt}\n本次实际执行内部小任务 ${index + 1}/${units.length}：${task.title}。${task.instruction}\n本次只输出这个部分，建议600至1000字，允许必要细节但不复印完整方案、不输出推理过程或自评分。前面已完成部分在completedPlanningTasks中，仅作依赖；程序最终原文拼合全部部分并统一审读，不要求你再次重写全部。`;
      }
      run.message = `${step === 'outline' ? '正在整理完整章纲' : '正在完善完整方案'}（${index + 1}/${units.length}）`;
      service.write(run);
      const capture = (content, meta = {}) => {
        entry = {
          id: task.id,
          title: task.title,
          content,
          sha256: hash(content),
          upstreamSha256,
          providerId: seat.providerId,
          model: seat.model,
          seat: seat.seat,
          sourceCall: meta.sourceCall
        };
        checkpoint.entries[index] = entry;
        checkpoint.entries.length = index + 1;
        service.write(run);
      };
      const raw = await service.model(run, seat, instruction, taskContext, signal, {
        captureCompleteResponse: capture
      });
      if (!entry || entry.content !== raw) capture(raw);
      assertCurrent();
    }
    try {
      validate(entry.content, run, step, task);
    } catch (error) {
      entry.invalid = true;
      service.write(run);
      throw error;
    }
    completed.push(entry);
  }
  assertCurrent();
  const content =
    step === 'outline'
      ? JSON.stringify(
          {
            ...(preparation.sceneEnabled(run)
              ? {
                  creativeQuestions: [
                    ...new Set(
                      completed.flatMap(
                        (e, i) => parseOutline(e.content, run, units[i]).creativeQuestions
                      )
                    )
                  ]
                }
              : {}),
            chapters: completed.flatMap((e, i) => parseOutline(e.content, run, units[i]).chapters)
          },
          null,
          2
        )
      : completed.map((e) => `## ${e.title}\n\n${e.content.trim()}`).join('\n\n');
  checkpoint.assembledSha256 = hash(content);
  service.write(run);
  return {
    content,
    metadata: {
      version: VERSION,
      dependencySha256,
      assembledSha256: checkpoint.assembledSha256,
      tasks: completed.map(({ content, ...e }) => copy(e)),
      assembly: 'local_only',
      complete: true
    }
  };
}
module.exports = { VERSION, selected, generate };
