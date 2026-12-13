'use strict';

// The membership service owns grant durations. Operations settings may only provide copy.
const PLAN_DAYS = Object.freeze({ free: null, trial: 7, monthly: 30, annual: 365, lifetime: null });
const PLAN_LABELS = Object.freeze({
  free: '免费账号',
  trial: '七天免费试用',
  monthly: '月度会员',
  annual: '年度会员',
  lifetime: '永久会员'
});
const PLAN_IDS = Object.freeze(Object.keys(PLAN_DAYS));
const forbiddenText = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff<>]/u;

function planText(value, maxLength) {
  if (typeof value !== 'string' || forbiddenText.test(value)) return;
  const text = value.trim();
  if (text && text.length <= maxLength) return text;
}

function buildPlanCatalog(overrides = {}) {
  return {
    schemaVersion: 1,
    plans: PLAN_IDS.map((id) => {
      const copy = overrides && Object.hasOwn(overrides, id) ? overrides[id] : null;
      return {
        id,
        label: planText(copy?.label, 32) ?? PLAN_LABELS[id],
        description: planText(copy?.description, 120) ?? '',
        durationDays: PLAN_DAYS[id]
      };
    })
  };
}

function normalizePlanCatalog(value) {
  if (value?.schemaVersion !== 1 || !Array.isArray(value.plans) || value.plans.length !== PLAN_IDS.length) return;
  const known = new Map();
  for (const plan of value.plans) {
    if (!plan || !PLAN_IDS.includes(plan.id) || known.has(plan.id)) return;
    const label = planText(plan.label, 32);
    const description = plan.description === '' ? '' : planText(plan.description, 120);
    const days = plan.durationDays;
    const timed = PLAN_DAYS[plan.id] !== null;
    if (!label || description === undefined ||
        (timed ? !Number.isInteger(days) || days < 1 || days > 3650 : days !== null)) return;
    known.set(plan.id, { id: plan.id, label, description, durationDays: days });
  }
  return { schemaVersion: 1, plans: PLAN_IDS.map((id) => known.get(id)) };
}

module.exports = { PLAN_DAYS, buildPlanCatalog, normalizePlanCatalog };
