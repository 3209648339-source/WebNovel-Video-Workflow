'use strict';

const { countEffective } = require('./writing-validation.cjs');

function makeBodyBudget(target, upperLimit) {
  if (!Number.isSafeInteger(target) || target < 8000 || target > 30000)
    throw Object.assign(new Error('正文目标请填写 8,000—30,000 的整数。'), { code: 'WRITING_LENGTH' });
  if (upperLimit !== undefined && (!Number.isSafeInteger(upperLimit) || upperLimit < target || upperLimit > 30000))
    throw Object.assign(new Error('作者指定的正文上限应为不低于目标、且不超过 30,000 的整数。'), { code: 'WRITING_LENGTH' });
  return {
    target,
    maximum:
      upperLimit !== undefined
        ? Math.min(Math.ceil(target * 1.3), upperLimit)
        : Math.ceil(target * 1.03),
    sectionCount: Math.max(8, Math.round(target / 1350))
  };
}

function sectionBudget(budget, chapters, number) {
  const saved = chapters.slice(0, number - 1).reduce((sum, c) => sum + countEffective(c.text), 0);
  const remaining = budget.sectionCount - number + 1;
  const rawAim = Math.round(((budget.target + budget.maximum) / 2 - saved) / remaining);
  if (remaining === 1) {
    const maximum = Math.max(1, budget.maximum - saved);
    const needed = budget.target - saved;
    const minimum = needed > 0 ? Math.min(needed, maximum) : Math.min(400, maximum);
    const aim = Math.max(minimum, Math.min(maximum, rawAim > 0 ? rawAim : Math.round((minimum + maximum) / 2)));
    return { saved, aim, minimum, maximum };
  }
  const aim = rawAim;
  const minimum = Math.floor(aim * 0.72);
  const maxRoom = budget.maximum - saved - (remaining - 1) * 950;
  const maximum = Math.min(Math.ceil(aim * 1.3), Math.max(Math.ceil(aim * 1.15), maxRoom));
  return { saved, aim, minimum, maximum };
}

function sectionHardBounds(budget, allocation, number) {
  const remaining = budget.sectionCount - number + 1;
  if (remaining === 1) {
    const hardMaximum = Math.max(1, budget.maximum - allocation.saved);
    const needed = budget.target - allocation.saved;
    return {
      hardMinimum: needed > 0 ? Math.min(needed, hardMaximum) : Math.min(300, hardMaximum),
      hardMaximum
    };
  }
  const maxRoom = budget.maximum - allocation.saved - (remaining - 1) * 850;
  return {
    hardMinimum: Math.max(400, Math.floor(allocation.aim * 0.55)),
    hardMaximum: Math.max(allocation.maximum, maxRoom)
  };
}

function bodyLengthIssue(input, count) {
  const budget = input.bodyBudget;
  if (count < (budget?.target ?? 8000))
    return `正文 ${count.toLocaleString('en-US')} 字，未达到 ${(budget?.target ?? 8000).toLocaleString('en-US')} 字目标。`;
  if (budget && count > budget.maximum)
    return `正文 ${count.toLocaleString('en-US')} 字，超过本次约定上限 ${budget.maximum.toLocaleString('en-US')} 字。`;
  return '';
}

module.exports = { makeBodyBudget, sectionBudget, sectionHardBounds, bodyLengthIssue };
