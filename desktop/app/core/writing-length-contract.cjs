'use strict';
// Public capability semantics. These describe the existing normalizer and
// validators; reading this contract never migrates a saved writing task.
const WRITING_LENGTH_SUMMARY = [
  '新建中文短篇可用 lengthMode=target 填写 targetTotalWords，合计正文和导语。软件取目标上下各 5% 的区间，并将边界限定在 8000 至 30000 字。',
  '填写明确的上下限时，用 lengthMode=range 和 minWords/maxWords。下限只统计章节正文，上限统计正文和导语。若要求文字与长度字段不一致，须校正后提交。',
  '软件使用作者指定的章数。未指定时，取目标模式的目标值或区间模式的下限，除以 1000 后向上取整。该章数用于规划全篇，单章无需平均分配字数。',
  '新建中文长篇的每章正文必须达到 2000 至 3500 有效字符。targetWords 填写全书目标，chaptersPerRun 填写本轮章数（1 至 3）。规划总量在目标档位的 80% 到 120% 之间调整。',
  '继续已有任务时，使用 writing.get 中已经保存的 input 和 chapterContract。历史正文和章数沿用该任务的保存值。',
  '印尼语作品按 kata 计数。长篇每章为 1000 至 1500 kata，短篇须填写本次使用的篇幅范围和章数。'
].join('\n');
const DEFAULT_UPPER_SUMMARY =
  '新中文短篇只给下限时，本软件默认上限为min(30000,ceil(minWords*1.2))，这是软件执行成本边界，不是用户明确提出的上限；用户可明确指定更大上限。';
const WRITING_LENGTH_CONTRACTS = {
  schema: 'shengjiang.writing-length-contracts.v1',
  summary: DEFAULT_UPPER_SUMMARY + WRITING_LENGTH_SUMMARY,
  appliesTo: 'new_tasks',
  resumeLengthAdjustment: {
    command: 'writing.resume',
    fields: {
      lengthAdjustment: { targetTotalWords: 'integer8000to30000' },
      instruction: 'explicit_whole_body_revision'
    },
    requires: 'idle_complete_CN_short_and_current_source_and_author_scope',
    preserveChapterCount: true,
    preserveBodyUntilValidatedRevision: true,
    atomicAudit: true,
    implicitMigration: false
  },
  savedTasks: {
    source: 'writing.get.input',
    chapterCountSource: 'writing.get.input.chapterContract',
    recalculateDefaults: false,
    rewriteSavedBody: false,
    summary: '续写沿用当前任务已保存的篇幅与章数。'
  },
  CN: {
    countUnit: 'effective_characters',
    counter:
      'Unicode字符计数；标点计入，空白、零宽空格和BOM不计；章名、标题、分隔标记及全文完不补正文下限。',
    short: {
      modes: ['target', 'range'],
      target: {
        field: 'targetTotalWords',
        scope: 'whole_manuscript_body_plus_intro',
        toleranceRatio: 0.05,
        clamp: [8000, 30000],
        example: { targetTotalWords: 20000, minWords: 19000, maxWords: 21000, chapterCount: 20 },
        chapterCountFormula: 'ceil(targetTotalWords/1000)'
      },
      minWordsScope: 'whole_manuscript_body',
      maxWordsScope: 'whole_manuscript_body_plus_intro',
      enforcement: 'hard',
      minimumBody: 8000,
      maximumBodyPlusIntro: 30000,
      minMaxRelation: 'minWords < maxWords，为非空导语保留空间',
      defaultMinWords: 8000,
      defaultMaxWordsFormula: 'min(30000,ceil(minWords*1.2))',
      chapterCount: {
        defaultFormula: 'max(1,ceil(minWords/1000))',
        examples: [
          { minWords: 10000, chapterCount: 10 },
          { minWords: 11000, chapterCount: 11 }
        ],
        explicitPriority: true,
        explicitSources: ['chapterCount', 'idea中的当前明确章数', 'requirements中的当前明确章数'],
        conflictingSources: 'reject_WRITING_CHAPTER_CONTRACT',
        perChapterFixedLength: false
      }
    },
    long: {
      minWordsScope: 'each_chapter_body',
      maxWordsScope: 'each_chapter_body',
      enforcement: 'hard',
      defaultRange: [2000, 3500],
      allowedEnvelope: [2000, 3500],
      explicitOverride:
        '每章区间由长篇工作流固定为2000—3500，新建表单不再单独配置；范围外新任务拒绝WRITING_LENGTH，不由模型或文字要求放宽。',
      wholeBookTargetField: 'targetWords',
      wholeBookTolerance: {
        lowerRatio: 0.8,
        upperRatio: 1.2,
        scope: 'whole_book_body',
        mode: 'target_with_tolerance',
        note: 'targetWords是全书目标基准，不是硬性字数；实际成书总量应在目标的80%—120%之间调整。'
      },
      batchChapterCountField: 'chaptersPerRun',
      allowedBatchChapterCounts: [1, 2, 3]
    }
  },
  ID: {
    countUnit: 'kata',
    counter: '空白分隔且含字母或数字的词组；是软件计数，不是平台官方词数。',
    explicitMinMaxRequired: false,
    short: {
      minWordsScope: 'whole_manuscript_body',
      maxWordsScope: 'whole_manuscript_body_plus_intro',
      explicitChapterCountRequired: true,
      explicitMinMaxRequired: true,
      inheritCnChapterFormula: false
    },
    long: {
      minWordsScope: 'each_chapter_body',
      maxWordsScope: 'each_chapter_body',
      defaultRange: [1000, 1500],
      wholeBookTolerance: {
        lowerRatio: 0.8,
        upperRatio: 1.2,
        scope: 'whole_book_body',
        mode: 'target_with_tolerance'
      },
      inheritCnRange: false
    },
    skill: 'id-fiction-craft'
  }
};
// 长篇全书目标的允许区间：档位只定基准，成书总量在其中调整。
function longTargetEnvelope(
  targetWords,
  tolerance = WRITING_LENGTH_CONTRACTS.CN.long.wholeBookTolerance
) {
  const target = Number(targetWords);
  if (!Number.isFinite(target) || target <= 0)
    throw Error('全书目标字数必须是正数，才能计算允许区间。');
  return {
    target,
    lowerRatio: tolerance.lowerRatio,
    upperRatio: tolerance.upperRatio,
    minWords: Math.floor(target * tolerance.lowerRatio),
    maxWords: Math.ceil(target * tolerance.upperRatio)
  };
}
// 长篇全书目标档位与允许幅度：界面、写作目录和长篇目录都从这里取，避免各自硬编码后漂移。
const LONG_TARGET_STEPS = Object.freeze([
  500000, 700000, 1000000, 1500000, 2000000, 3000000, 5000000
]);
const LONG_TARGET_TOLERANCE = Object.freeze({
  lowerRatio: 0.8,
  upperRatio: 1.2,
  scope: 'whole_book_body'
});

module.exports = {
  WRITING_LENGTH_CONTRACTS,
  WRITING_LENGTH_SUMMARY: DEFAULT_UPPER_SUMMARY + WRITING_LENGTH_SUMMARY,
  longTargetEnvelope,
  LONG_TARGET_STEPS,
  LONG_TARGET_TOLERANCE
};
