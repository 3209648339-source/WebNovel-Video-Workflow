'use strict';
const { SCHEMA, STAGES, isLongform } = require('./longform-workflow.cjs');
const { validateRetryRequest } = require('./writing-persistence.cjs');
const {
  WRITING_LENGTH_CONTRACTS,
  LONG_TARGET_STEPS,
  LONG_TARGET_TOLERANCE
} = require('./writing-length-contract.cjs');
const LONGFORM_COMMANDS = [
  'longform.catalog',
  'longform.prepare',
  'longform.start',
  'longform.begin',
  'longform.get',
  'longform.list',
  'longform.artifact',
  'longform.manuscript',
  'longform.approve',
  'longform.resume',
  'longform.continue',
  'longform.cancel',
  'longform.adopt',
  'longform.export',
  'longform.syncAuthorEdits',
  'longform.plot.save',
  'longform.plot.propose',
  'longform.plot.discard'
];
class LongformService {
  constructor({ writing }) {
    this.writing = writing;
  }
  catalog() {
    return {
      schema: SCHEMA,
      executionModes: ['staged'],
      stages: Object.entries(STAGES).map(([id, s]) => ({
        id,
        title: s.title,
        gateCode: s.gateCode || null,
        fields: s.fields
      })),
      chapterRange: WRITING_LENGTH_CONTRACTS.CN.long.defaultRange,
      chapterRangeScope: 'CN_each_chapter',
      indonesianLength: 'fixed_kata_range',
      indonesianRange: WRITING_LENGTH_CONTRACTS.ID.long.defaultRange,
      targetSteps: [...LONG_TARGET_STEPS],
      targetTolerance: { ...LONG_TARGET_TOLERANCE },
      planningBatchMax: 3,
      candidateChaptersPerRun: 1,
      windowSize: 6,
      windowStride: 5,
      defaultChaptersPerRun: 1,
      authorGatesRequired: true,
      externalV5Commit: false
    };
  }
  async dispatch(command, args = {}) {
    if (!LONGFORM_COMMANDS.includes(command))
      throw Object.assign(Error('未知长篇操作。'), { code: 'LONGFORM_COMMAND' });
    if (command === 'longform.resume' && 'retryLocalSave' in args) validateRetryRequest(args);
    if (command === 'longform.catalog') return this.catalog();
    if (command === 'longform.start') return this.writing.startLongform({ ...args, kind: 'long' });
    if (command === 'longform.prepare')
      return this.writing.startLongform({ ...args, kind: 'long' }, { prepareOnly: true });
    if (command === 'longform.list') {
      if (args.view === 'summary') return this.writing.listSummary(args, { longformVersion: SCHEMA });
      const result = await this.writing.dispatch('writing.list', args);
      return { items: result.items.filter((r) => r.input?.longformVersion === SCHEMA) };
    }
    const r = this.writing.get(args);
    if (!isLongform(r))
      throw Object.assign(Error('该任务不是新版独立长篇；原任务请从历史创作入口读取和恢复。'), {
        code: 'LONGFORM_SCOPE'
      });
    if (command === 'longform.begin') {
      if (Object.keys(args).length !== 2)
        throw Object.assign(Error('开始立项只接受当前作品和已保存的长篇任务。'), {
          code: 'INVALID_ARGUMENT'
        });
      return this.writing.beginLongform(r);
    }
    if (command === 'longform.syncAuthorEdits')
      return require('./longform-author-edits.cjs').sync(this.writing, r, args);
    if (command === 'longform.plot.save')
      return require('./longform-plot-edit.cjs').save(this.writing, r, args);
    if (command === 'longform.plot.propose')
      return require('./longform-plot-edit.cjs').propose(this.writing, r, args);
    if (command === 'longform.plot.discard')
      return require('./longform-plot-edit.cjs').discard(this.writing, r, args);
    return this.writing.dispatch(command.replace(/^longform\./, 'writing.'), args);
  }
}
module.exports = { LongformService, LONGFORM_COMMANDS };
