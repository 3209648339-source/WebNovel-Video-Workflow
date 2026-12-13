'use strict';

// Only an actual author's request can enable outbound research for a writing
// task. A model suggestion, fetched page or pasted reference has no authority.
function authorProse(value) {
  return String(value || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^\s*>.*$/gm, '')
    .replace(/[“「『‘"'][^”」』’"']*[”」』’"']/g, '')
    .split(
      /(?:参考(?:文(?:全文)?|作品全文|小说|全文|文章|资料|原文)?|引用(?:内容|资料)?|(?:网页|工具页面|页面)(?:原文|正文|内容|文字)?|原文|资料|粘贴内容)(?:上写着|里写着|中写着|写着|是|如下)?\s*[:：]/
    )[0];
}

function inferWritingResearch(messages, { prose = authorProse } = {}) {
  let mode = 'none';
  for (const message of messages || []) {
    if (message.role !== 'user') continue;
    const raw = String(message.content || '');
    // Classify the human text before any model-provided reference substring.
    // Otherwise a model could hide the author's choice inside reference.content.
    const value = authorProse(prose(raw));
    const stop =
      /(?:不允许|不授权|不批准|不同意|不准|不让|不能让|没(?:有)?(?:明确)?同意|未经(?:我)?同意|拒绝|不要|不用|不许|禁止|暂不|先不|别|无需|不需要).{0,16}(?:联网|上网|搜索|搜集|查询|检索|查找|取材|[搜找].{0,8}(?:素材|资料|新闻|历史|热点|娱乐))/i;
    const existing =
      /(?:只|仅|改成|改为|选择|使用).{0,8}(?:已有|现有|我提供|用户提供|提供的|当前).{0,10}(?:材料|素材|参考|想法)/;
    const delegated =
      /(?:你|助手|agent|AI|模型).{0,12}(?:自己|自主|主动|自动|独立).{0,10}(?:找|搜|检索|查|取材)/i;
    const requested =
      /(?:请|帮我|替我).{0,12}(?:联网|上网|搜索|搜集|检索|查找|寻找).{0,12}(?:素材|资料|原型|新闻|历史|事件)/i;
    const online = /(?:联网|上网|网上).{0,6}(?:取材|找素材|找资料|搜素材|搜资料)/i;
    const autonomous = /(?:自主|主动|自动)(?:取材|搜材|找素材|搜集素材)/;
    const direct =
      /(?:你|助手|agent|AI|模型).{0,5}(?:找|查找|搜(?:索|集)?|检索|寻找).{0,10}(?:素材|资料|原型|新闻|历史|事件|热点|娱乐)/i;
    for (const clause of value.split(/[。！？\n；;]|[,，](?=(?:现在|改为|改成|接着|然后|但))/)) {
      if (
        /(?:师父说|老师说|他说|她说|示例|假如|假设|如果|是否|要不要|是不是|先讨论|只讨论|考虑是否)/.test(
          clause
        )
      )
        continue;
      if (
        /(?:等.{0,15}(?:确认|同意)|确认(?:以后|之后|后)|明天.{0,10}再).{0,25}(?:联网|搜索|找|查|取材)/.test(
          clause
        )
      ) {
        mode = 'none';
        continue;
      }
      if (
        stop.test(clause) ||
        existing.test(clause) ||
        /(?:我自己|我来).{0,6}(?:找|搜|查|取材).{0,6}(?:素材|资料|新闻|历史)/.test(clause)
      ) {
        mode = 'none';
        continue;
      }
      if (
        delegated.test(clause) ||
        requested.test(clause) ||
        online.test(clause) ||
        autonomous.test(clause) ||
        direct.test(clause)
      )
        mode = 'auto';
    }
  }
  return { mode };
}

function bindChatWritingResearch(args, messages, options) {
  const research = inferWritingResearch(messages, options);
  if (args.research !== undefined) {
    const requested = args.research;
    if (
      !requested ||
      typeof requested !== 'object' ||
      Array.isArray(requested) ||
      Object.keys(requested).some((key) => key !== 'mode') ||
      !['none', 'auto'].includes(requested.mode)
    ) {
      throw Object.assign(
        new Error('取材设置只接受使用已有材料或自主取材，不接受模型附加查询、链接或其他配置。'),
        { code: 'WRITING_RESEARCH_ARGUMENT' }
      );
    }
    if (requested.mode !== research.mode) {
      throw Object.assign(
        new Error('取材方式须沿用本次真实用户选择；模型不能自行开启联网或取消已要求的自主取材。'),
        { code: 'WRITING_RESEARCH_AUTHORITY' }
      );
    }
  }
  return { ...args, research };
}

module.exports = { inferWritingResearch, bindChatWritingResearch };
