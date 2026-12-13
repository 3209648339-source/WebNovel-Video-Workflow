'use strict';

const { randomUUID } = require('node:crypto');
const { models, modelProfile, creditModel } = require('../ui/credit-catalog.js');

function workspaceModels(membership) {
  function choices(kind) {
    const { user, token } = membership.state;
    const access = user?.creditModels;
    if (
      !token ||
      user?.disabled ||
      !(Number(access?.until) > Date.now()) ||
      !Array.isArray(access.ids)
    )
      return [];
    return models.filter((m) => m.kind === kind && access.ids.includes(m.id)).map(modelProfile);
  }
  function requireChoice(id, kind) {
    const profile = choices(kind).find((item) => item.id === id);
    if (!profile)
      throw Object.assign(new Error('此月卡模型当前不可用，请查看本账号的积分余额和有效期。'), {
        code: 'CREDIT_MODEL_UNAVAILABLE'
      });
    return profile;
  }
  async function run(provider, input, signal, requestId = randomUUID()) {
    membership.assertCurrentAuthorization();
    requireChoice(provider.id, provider.kind);
    let data;
    try {
      data = await membership.request(
        'shop/models/run',
        { model: provider.model, requestId, input },
        true,
        { signal }
      );
    } catch (error) {
      if (
        [
          'CREDIT_MODEL_BALANCE',
          'CREDIT_MODEL_INPUT',
          'CREDIT_MODEL_REJECTED',
          'CREDIT_MODEL_UNAVAILABLE'
        ].includes(error.code)
      )
        error.submissionRejected = true;
      throw error;
    }
    membership.assertCurrentAuthorization();
    if (data?.requestId !== requestId || data.model !== provider.model || !data.result)
      throw Object.assign(new Error('月卡任务回执不匹配，请查看原任务。'), {
        code: 'CREDIT_MODEL_RECEIPT'
      });
    return data.result;
  }
  const receipt = (id) => membership.request('shop/models/receipt?id=' + encodeURIComponent(id));
  const canUsePersonal = () => membership.canConfigurePersonalModels();
  return { choices, requireChoice, run, receipt, canUsePersonal };
}
function videoCapabilities(model) {
  const resolutions = model.resolutions ? model.resolutions.map((s) => s.toLowerCase()) : ['720p'];
  const minDuration = model.clipSeconds || model.minSeconds || 4;
  const maxDuration = model.clipSeconds || model.maxSeconds || (model.resolutions ? 30 : 12);
  return {
    modes: model.clipSeconds
      ? ['text-to-video']
      : [
          'text-to-video',
          'image-to-video',
          ...(model.id === 'agnes-video-2.5-flash' ? ['first-last-frame'] : [])
        ],
    resolutions,
    minDuration,
    maxDuration,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    defaults: { duration: model.clipSeconds || 5, resolution: resolutions[0] }
  };
}
module.exports = { workspaceModels, creditModel, videoCapabilities };
