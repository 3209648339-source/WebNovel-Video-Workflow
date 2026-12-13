'use strict';
// Software-owned V5 workflow. It never opens the private V5 vault or runs its scripts.
const crypto = require('node:crypto');
const { assertLongformLanguage } = require('./longform-language.cjs');
const { chapterBody } = require('./writing-manuscript-view.cjs');
const { selectGateMaterials } = require('./longform-context.cjs');
const { reviewWritingPlan } = require('./writing-plan-review.cjs');
const {
  needsCoverage,
  prepareVolumeCoverage,
  assertCoverageBundle,
  chapterWritingContext
} = require('./longform-large-context.cjs');
const SCHEMA = 'shengjiang.longform.v5.1';
const sha = (v) =>
  crypto
    .createHash('sha256')
    .update(typeof v === 'string' ? v : JSON.stringify(v))
    .digest('hex');
const fail = (code, message) => {
  throw Object.assign(new Error(message), { code });
};
const STAGES = {
  project_brief: {
    title: 'G0 长篇立项',
    fields: ['premise', 'readerPromise', 'coreConflict', 'narrativeMode', 'scope'],
    instruction:
      '明确故事前提、读者长期追读承诺、核心矛盾、叙事视角、全书规模和创作边界。此步只立项，不拆短篇，不写正文或正式导语。必须一次返回顶层 premise、readerPromise、coreConflict、narrativeMode、scope 五个非空字段；scope 写全书规模与创作边界，不能用 scale 或 boundaries 替换字段名。不要只填 premise。'
  },
  market_evidence: {
    title: 'G1 证据与市场校准',
    fields: ['evidence', 'hypotheses', 'unknowns', 'positioning'],
    instruction:
      '区分实际提供的来源、用户意图、创作假设与未知项。evidence数组每项必须含source、quote、sourceType="user_provided"，quote逐字匹配本轮提供材料。本步不具备独立联网核验授权，不能自行写verified_source。没有资料就用空数组并明确未知，禁止伪造榜单、日期、完整阅读或市场结论。'
  },
  outline_preflight: {
    title: 'O0 大纲编译前置',
    fields: ['referenceRoles', 'originality', 'mainlineHealth', 'creativeContract', 'risks'],
    instruction:
      '明确多参考各自职能、原创距离、主干能否持续生长、五句创意合同和风险。参考不是必填，不复制他书事件序列。'
  },
  world: {
    title: '世界、地图与规则',
    fields: ['worldRules', 'locations', 'institutions', 'costsAndLimits'],
    instruction:
      '搭建本书世界规则、地图与行动距离、机构利益、能力及资源代价和失效边界。只形成规划，不把未来事件列为已发生事实。'
  },
  characters: {
    title: '人物、关系与责任资产',
    fields: ['characters', 'relationships', 'objects', 'continuityThreads'],
    instruction:
      '人物有稳定id、欲望、利益、边界、对手回应、行为证明和声纹。按持续责任分配复杂度；物件、能力、关系与长期线程绑定责任资产，离场不等于关闭。'
  },
  proposal: {
    title: 'G2 全书总纲与上中下',
    fields: ['projectContract', 'coreLoop', 'macroStages', 'volumePlan', 'continuityContract'],
    instruction:
      '完整全书总纲，macroStages对象必须分别有upper/middle/lower。说明主因果链、人物长期变化、核心循环、结局回报与上中下承接。volumePlan为各卷目标概要，不提前生成后续卷细纲。continuityContract含长篇生命合同、跨卷主因果链、独立行动者、机构记忆、主题声纹和远程承诺。不套短篇前后半或导语审批。'
  },
  volume: {
    title: 'G3 当前卷纲',
    fields: [
      'number',
      'startChapter',
      'endChapter',
      'objective',
      'conflict',
      'payoffs',
      'inheritedThreads',
      'stateChanges'
    ],
    instruction:
      '只规划currentVolume指定当前卷。number、startChapter、endChapter必须为JSON number整数（如1，不用字符串或对象）；number等于currentVolume，startChapter等于nextChapter，endChapter不小于startChapter。明确本卷实际章号startChapter/endChapter，起止由内容和确认决定，不根据总字数平均分卷。继承非相邻旧债、因果父级、不可逆余波、离场角色行动、机构反应、延期成本和回流条件。'
  },
  story_blocks: {
    title: '故事块与因果原子',
    fields: ['blocks', 'atoms', 'threadDispositions'],
    instruction:
      'blocks、atoms非空数组，是本卷内容权威。每个block含id、goal、counteraction、cost、consequence、atomIds；每个atom含id、cause、action、consequence。说明imports/exports/reentry/settles/defers与责任资产，不创造平行桥段事实树。'
  },
  outline: {
    title: 'G4W 六章滚动窗口',
    fields: ['chapters', 'continuityBaseline', 'threadDispositions'],
    instruction:
      'chapters必须是JSON数组；number必须为JSON number整数，不能为字符串或对象。按window给定连续章号输出chapters；每章number/title/goal/conflict及行动、代价、状态变化、下一接口。保留anchor原对象不变。逐条核对近邻提交状态、远程事实旧后果、当前卷义务、离场人物、线程处置与封闭单元反证。'
  },
  execution_batch: {
    title: '当前最多三章规划批次',
    fields: ['chapters', 'dependencies', 'stopAt'],
    instruction:
      '仅为planningBatch指定连续章号生成执行卡骨架，最多三章，不写正文；chapters必须为JSON数组；每项含number、goal、conflict、dependencies，number为JSON number整数，按planningBatch连续。stopAt必须是JSON number类型的整数，精确等于planningBatch.end，例如3；禁止对象{afterChapter:3}、字符串"3"或说明段。它不是未来三章实时G5通过，也不是无限续写授权。'
  },
  execution_card: {
    title: 'G5 当前章实时准备',
    fields: [
      'number',
      'purpose',
      'scenes',
      'knowledgeBoundaries',
      'stateChanges',
      'continuityProof',
      'targetLength'
    ],
    instruction:
      'number必须为JSON number整数，精确等于nextChapter；targetLength必须为JSON number整数，位于context.minWords至context.maxWords闭区间，例如3000（以本轮实际范围为准），禁止{min,max,unit}对象或字符串。只为nextChapter生成实时执行卡：场景压力、独立目标、对手回应、行动代价、知情来源、时间空间物件规则、声纹与接力。continuityProof说明为何只能现在发生、消费旧余波、离场角色影响、新不可逆余波、合法暂伏、回流责任与删除具体前序单元会导致的因果失败。依据最新真实章稿和状态，不把规划写成已发生。'
  },
  volume_review: {
    title: 'GV 当前卷复盘',
    fields: ['volume', 'settlements', 'unresolved', 'handoff', 'evidence', 'completionAudit'],
    instruction:
      'volume必须是JSON number整数等于currentVolume；unresolved必须是JSON数组，无实质问题时为[]。完整阅读currentVolumeChapters中的本卷实际已采用正文。逐项复盘承诺兑现、人物变化、因果八账、旧债、桥段收割和线程交接。evidence数组每章至少一项{chapter,sourceSha256,quote}，quote必须为该章真实连续原句。unresolved数组只放阻止下一卷的实质未决问题；未解决不通过。completionAudit在末卷必须结合priorVolumeReviews已确认逐卷证据，复演跨卷因果、开放债、人物自主生命周期、八账、非人物影响、关系主题变形和删除前序单元反事实；材料不足写明，不能只凭线程closed宣称完结或把逐卷证据冒充本轮全书原文阅读。'
  }
};
const GLOBAL = [
  'project_brief',
  'market_evidence',
  'outline_preflight',
  'world',
  'characters',
  'proposal'
];
for (const definition of Object.values(STAGES)) {
  const match = /^(G\dW?|O\d|GV)\s+/.exec(definition.title);
  if (match) {
    definition.gateCode = match[1];
    definition.title = definition.title.slice(match[0].length);
  }
}
function isLongform(r) {
  return r?.input?.kind === 'long' && r.input.longformVersion === SCHEMA;
}
function initialState() {
  return {
    schema: SCHEMA,
    stage: 'project_brief',
    currentVolume: 1,
    nextChapter: 1,
    committedChapterCount: 0,
    gates: {},
    commits: [],
    volumeReviews: [],
    candidateState: null,
    committedState: null
  };
}
function parsed(content) {
  try {
    const v = JSON.parse(
      content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {}
  fail('LONGFORM_STRUCTURE', '本阶段必须返回完整JSON对象，原响应已保留。');
}
function present(v) {
  if (typeof v === 'string') return !!v.trim();
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') return Object.keys(v).length > 0;
  return false;
}
function validateStage(type, value, context = {}) {
  const def = STAGES[type];
  if (!def) fail('LONGFORM_STAGE', '未知长篇阶段。');
  const emptyAllowed = new Set(
    type === 'market_evidence'
      ? ['evidence', 'unknowns']
      : type === 'volume_review'
        ? ['unresolved']
        : []
  );
  const missing = def.fields.filter(
    (field) => !present(value[field]) && !(emptyAllowed.has(field) && Array.isArray(value[field]))
  );
  if (missing.length) fail('LONGFORM_STRUCTURE', def.title + '缺少有效字段：' + missing.join('、'));
  if (type === 'market_evidence') {
    const supplied = [context.evidenceInput?.content, context.providedBrief].filter(
      (v) => typeof v === 'string'
    );
    if (
      !Array.isArray(value.evidence) ||
      value.evidence.some(
        (e) =>
          !present(e.source) ||
          !present(e.quote) ||
          e.sourceType !== 'user_provided' ||
          !supplied.some((text) => text.includes(e.quote))
      )
    )
      fail(
        'LONGFORM_EVIDENCE',
        '证据必须逐字匹配本轮实际提供材料；模型不能自行声明已联网核验。无来源时evidence为空，并明确研究局限。'
      );
  }
  if (
    type === 'proposal' &&
    ['upper', 'middle', 'lower'].some((k) => !present(value.macroStages?.[k]))
  )
    fail('LONGFORM_STRUCTURE', '总纲必须分别包含上、中、下宏观阶段。');
  if (
    type === 'volume' &&
    (!Number.isSafeInteger(value.startChapter) ||
      !Number.isSafeInteger(value.endChapter) ||
      value.startChapter !== (context.nextChapter || 1) ||
      value.endChapter < value.startChapter ||
      value.endChapter - value.startChapter > 9999 ||
      value.number !== context.currentVolume)
  )
    fail('LONGFORM_VOLUME', '当前卷章界必须从下一未提交章开始，并与当前卷号一致。');
  if (type === 'story_blocks') {
    if (
      !Array.isArray(value.blocks) ||
      !Array.isArray(value.atoms) ||
      !value.blocks.length ||
      !value.atoms.length
    )
      fail('LONGFORM_STRUCTURE', '故事块与因果原子必须为非空数组。');
    const ids = new Set(value.atoms.map((a) => a.id));
    if (
      ids.size !== value.atoms.length ||
      value.atoms.some((a) => ['id', 'cause', 'action', 'consequence'].some((k) => !present(a[k])))
    )
      fail('LONGFORM_STRUCTURE', '因果原子必须有唯一标识与因果行动。');
    if (
      new Set(value.blocks.map((b) => b.id)).size !== value.blocks.length ||
      value.blocks.some(
        (b) =>
          ['id', 'goal', 'counteraction', 'cost', 'consequence'].some((k) => !present(b[k])) ||
          !Array.isArray(b.atomIds) ||
          !b.atomIds.length ||
          b.atomIds.some((id) => !ids.has(id))
      )
    )
      fail('LONGFORM_STRUCTURE', '故事块必须绑定本卷真实因果原子及独立反制、代价、后果。');
  }
  if (type === 'outline' || type === 'execution_batch') {
    const range = type === 'outline' ? context.window : context.planningBatch;
    if (
      !range ||
      !Array.isArray(value.chapters) ||
      value.chapters.length !== range.end - range.start + 1 ||
      value.chapters.some(
        (c, i) =>
          c.number !== range.start + i ||
          !present(c.goal) ||
          !present(c.conflict) ||
          (type === 'outline' && !present(c.title))
      )
    )
      fail('LONGFORM_RANGE', '规划必须完整覆盖当前连续章号，不能越卷、跳章或扩出当前范围。');
    if (
      type === 'execution_batch' &&
      (value.chapters.length > 3 ||
        !Number.isSafeInteger(value.stopAt) ||
        value.stopAt !== range.end)
    )
      fail(
        'LONGFORM_BATCH',
        `chapters最多三章；stopAt必须是JSON number类型整数，精确等于planningBatch.end=${range.end}。不要返回对象{afterChapter:...}、字符串或解释段；本次stopAt类型为${typeof value.stopAt}。`
      );
    if (type === 'outline' && context.anchor && sha(value.chapters[0]) !== sha(context.anchor))
      fail('LONGFORM_ANCHOR', '滚动窗口的已确认衔接章被改动；请保留锚点，不能静默改写旧规划。');
  }
  if (
    type === 'execution_card' &&
    (!Number.isSafeInteger(value.number) ||
      value.number !== context.nextChapter ||
      !Number.isSafeInteger(value.targetLength) ||
      value.targetLength < context.minWords ||
      value.targetLength > context.maxWords)
  )
    fail(
      'LONGFORM_G5',
      `number必须为JSON number整数且等于nextChapter=${context.nextChapter}；targetLength必须为JSON number整数，位于${context.minWords}至${context.maxWords}闭区间，不能是{min,max,unit}对象或字符串；本次number类型${typeof value.number}、targetLength类型${typeof value.targetLength}。`
    );
  if (
    type === 'volume_review' &&
    (value.volume !== context.currentVolume ||
      !Array.isArray(value.unresolved) ||
      value.unresolved.length)
  )
    fail('LONGFORM_VOLUME_REVIEW', '卷末仍有实质未决问题或卷号不一致，不能开启下一卷。');
  if (type === 'volume_review') {
    const chapters = context.currentVolumeChapters;
    let evidence = value.evidence;
    if (context.coverageVerification) {
      if (sha(value.evidence) !== sha(context.coverageVerification.reference))
        fail('LONGFORM_VOLUME_REVIEW', '逐块原文覆盖引用不一致。');
      evidence = context.coverageVerification.evidence;
    }
    if (
      !Array.isArray(chapters) ||
      !chapters.length ||
      !Array.isArray(evidence) ||
      evidence.some((e) => {
        const c = chapters.find((c) => c.number === e.chapter);
        return (
          !c ||
          c.sha256 !== e.sourceSha256 ||
          sha(c.text) !== c.sha256 ||
          !present(e.quote) ||
          !c.text.includes(e.quote)
        );
      }) ||
      chapters.some((c) => !evidence.some((e) => e.chapter === c.number))
    )
      fail('LONGFORM_VOLUME_REVIEW', '卷复盘须实际覆盖本卷每一章，并引用同版正文原句。');
  }
  assertLongformLanguage(value, context, {
    structured: true,
    allowedSourceQuotes: type === 'market_evidence' ? value.evidence.map((e) => e.quote) : []
  });
  return value;
}
function assertSavedSource(s, r) {
  if (!s.store) return;
  const hashes = s.store._get(r.projectId).documentHashes;
  for (const [key, value] of Object.entries(r.materialHashes || {}))
    if (
      ['foundation', 'topic', 'outline', 'volumeOutline', 'chapterOutline'].includes(key) &&
      hashes[key] !== value
    )
      fail('WRITING_MATERIAL_CHANGED', '已确认长篇材料 ' + key + ' 有用户修改，未按旧版本继续。');
  if (hashes.novel !== (r.adoptedSha || r.baseline?.documentHash))
    fail(
      'WRITING_DOCUMENT_CHANGED',
      '项目正文已有用户手改，未按旧长篇规划续写或确认；原文已保留。'
    );
}
function assertProjectSource(s, r) {
  assertSavedSource(s, r);
  for (const chapter of r.chapters) {
    assertLongformLanguage(chapter.text, r.input);
    if (chapter.title) assertLongformLanguage(chapter.title, r.input);
  }
  if (r.chapters.some((c) => typeof c.text === 'string' && sha(c.text) !== c.sha256))
    fail('LONGFORM_DEPENDENCY', '实际章节字节与冻结来源不一致。');
  if (
    r.longform.committedState &&
    sha(r.longform.committedState.content) !== r.longform.committedState.sha256
  )
    fail('LONGFORM_DEPENDENCY', '正式状态快照字节与提交SHA不符。');
}
function contextFor(s, r, { rootKeys } = {}) {
  const lf = r.longform,
    { materials, manifest } = selectGateMaterials({
      run: r,
      readArtifact: (id) => s.artifact(r, id),
      ...(rootKeys ? { rootKeys } : {})
    });
  return {
    workflow: SCHEMA,
    currentVolume: lf.currentVolume,
    nextChapter: r.chapters.length + 1,
    minWords: r.input.minWords,
    maxWords: r.input.maxWords,
    countUnit: r.input.countUnit || 'characters',
    targetMarket: r.input.targetMarket || 'CN',
    narrativeMode: r.input.narrativeMode,
    materials,
    materialSelection: manifest,
    window: lf.window,
    planningBatch: lf.batch,
    committedState: lf.committedState,
    candidateState: lf.candidateState,
    previousChapters: r.chapters.slice(-2).map((c) => ({
      number: c.number,
      text: c.text,
      sha256: c.sha256,
      authorAdopted: c.number <= lf.committedChapterCount
    })),
    evidenceInput: r.input.reference || null,
    providedBrief: [r.input.idea, r.input.requirements].filter(Boolean).join('\n')
  };
}
function gateBinding(r, parents, type) {
  return {
    parents: parents.map((key) => ({ key, sha256: r.longform.gates[key]?.sha256 || null })),
    inputSha256: sha(r.input),
    ...(type === 'outline' ? { entryStateSha256: sha(r.longform.committedState) } : {}),
    ...(type === 'execution_card' || type === 'volume_review'
      ? {
          chapters: r.chapters.map((c) => ({ number: c.number, sha256: c.sha256 })),
          committedHead: r.longform.commits.at(-1)?.sha256 || null
        }
      : {})
  };
}
function assertGate(s, r, g, seen = new Set()) {
  if (!g || seen.has(g.key)) fail('LONGFORM_DEPENDENCY', '长篇依赖缺失或循环。');
  seen.add(g.key);
  const a = s.artifact(r, g.artifactId);
  if (
    a.sha256 !== g.sha256 ||
    sha(a.content) !== g.sha256 ||
    sha(g.binding) !== g.bindingSha256 ||
    g.binding.inputSha256 !== sha(r.input)
  )
    fail('LONGFORM_DEPENDENCY', '阶段工件或已确认上游版本变化，未复用旧确认。');
  for (const p of g.binding.parents) {
    const parent = r.longform.gates[p.key];
    if (parent?.status !== 'approved' || parent.sha256 !== p.sha256)
      fail('LONGFORM_DEPENDENCY', '上游确认已撤回或改版。');
    assertGate(s, r, parent, new Set(seen));
  }
  return a;
}
function validationContext(s, r, type, context) {
  if (type !== 'volume_review' || !context.coverageReference) return context;
  const bundle = assertCoverageBundle(s, r, context.coverageReference),
    reference = context.coverageReference;
  return {
    ...context,
    currentVolumeChapters: r.chapters.filter(
      (c) => c.number >= reference.startChapter && c.number <= reference.endChapter
    ),
    coverageVerification: { reference, evidence: bundle.reports[0].report.chapterEvidence }
  };
}
function chapterDependencyContext(s, r, rootKeys) {
  const context = contextFor(s, r, { rootKeys });
  // The selected originals are stable when the newly generated G5 becomes
  // approved; counts of excluded sibling gates are not creative dependencies.
  context.materialSelection = {
    rootKeys: context.materialSelection.rootKeys,
    sources: context.materialSelection.sources,
    selection: context.materialSelection.selection
  };
  return context;
}
async function coveredVolumeGate(s, r, key, parents, signal, extra) {
  const lf = r.longform;
  let g = lf.gates[key];
  if (g?.context?.coverageReference)
    return gate(s, r, 'volume_review', key, parents, signal, g.context);
  const all = {
    ...contextFor(s, r),
    priorVolumeReviews: extra.priorVolumeReviews,
    currentVolumeChapters: extra.currentVolumeChapters
  };
  const {
    previousChapters: duplicatedVolumeTail,
    candidateState: unusedCandidateState,
    currentVolumeChapters: sourceOnly,
    ...baseContext
  } = all;
  if (
    !needsCoverage(
      s,
      r,
      all,
      'volume_review',
      STAGES.volume_review.instruction +
        '\n仅输出JSON对象，必填字段：' +
        STAGES.volume_review.fields.join(', ')
    )
  )
    try {
      return await gate(s, r, 'volume_review', key, parents, signal, extra);
    } catch (error) {
      if (error.code !== 'LONGFORM_CONTEXT_NEEDS_SPLIT' || lf.gates[key]?.status === 'approved')
        throw error;
      g = lf.gates[key];
    }
  const covered = await prepareVolumeCoverage(s, r, {
    baseContext,
    startChapter: lf.volume.startChapter,
    endChapter: lf.volume.endChapter,
    signal
  });
  const isId = r.input.targetMarket === 'ID',
    summary = covered.reports.map((item) => ({ seat: item.seat, summary: item.report.summary }));
  const value = {
    volume: lf.currentVolume,
    settlements: summary,
    unresolved: [],
    handoff: summary,
    evidence: covered.reference,
    completionAudit: {
      mode: 'independent_original_segments_then_synthesis',
      sourceChapterCount: extra.currentVolumeChapters.length,
      priorVolumeReviewCount: extra.priorVolumeReviews.length,
      statement: isId
        ? 'Setiap editor yang sah membaca semua paragraf asli secara bertahap. Ringkasan ini bukan pembacaan ulang seluruh buku dalam satu permintaan.'
        : '各有效席已独立逐块阅读同版原文及跨块接口；此处综合真实报告，不冒称本轮一次重读全书。',
      findings: summary
    }
  };
  const a = s.add(r, 'volume_review', STAGES.volume_review.title, JSON.stringify(value), {
    machineAssembledFromActualResponses: true,
    coverageReference: covered.reference,
    adoptable: false,
    authorApproved: false
  });
  if (g)
    s.add(
      r,
      'longform_coverage_mode',
      '保留原卷复盘候选，转入逐块原文审读',
      JSON.stringify({
        previousArtifactId: g.artifactId,
        coverageReference: covered.reference,
        authorApproved: false
      })
    );
  const context = {
    priorVolumeReviews: extra.priorVolumeReviews,
    ...covered.modelContext,
    coverageReference: covered.reference
  };
  const binding = gateBinding(r, parents, 'volume_review');
  lf.gates[key] = {
    key,
    type: 'volume_review',
    artifactId: a.id,
    sha256: a.sha256,
    binding,
    bindingSha256: sha(binding),
    status: 'candidate',
    context
  };
  s.write(r);
  return gate(s, r, 'volume_review', key, parents, signal, context);
}
async function gate(s, r, type, key, parents, signal, extra = {}) {
  const lf = r.longform;
  lf.stage = type;
  const context = { ...contextFor(s, r), ...extra };
  let g = lf.gates[key];
  if (g?.status === 'approved') {
    if (type === 'execution_card' && sha(gateBinding(r, parents, type)) !== g.bindingSha256)
      fail('LONGFORM_DEPENDENCY', '实时G5依据的前章或提交头已变化，未复用旧准备。');
    const approved = parsed(assertGate(s, r, g).content);
    if (type === 'volume_review' && g.context?.coverageReference)
      validateStage(type, approved, validationContext(s, r, type, context));
    return approved;
  }
  for (const parent of parents)
    if (lf.gates[parent]?.status !== 'approved')
      fail('LONGFORM_GATE', '上游阶段尚未确认：' + parent);
  const binding = gateBinding(r, parents, type),
    bindingSha256 = sha(binding);
  if (g && g.bindingSha256 !== bindingSha256)
    fail('LONGFORM_DEPENDENCY', '本阶段等待的来源已经变化，请明确重做当前阶段；旧工件保留。');
  if (!g) {
    assertSavedSource(s, r);
    const def = STAGES[type],
      revision = lf.revision?.key === key ? lf.revision : null;
    const a = await s.ask(
      r,
      type,
      def.instruction +
        '\n仅输出JSON对象，必填字段：' +
        def.fields.join(', ') +
        '。文本字段写具体完整内容，结构字段用真实数组或对象。禁止填“待补充”冒充完成。' +
        (revision ? '\n依据本轮修改意见重做当前阶段：' + revision.instruction : ''),
      {
        ...context,
        requiresJson: true,
        ...(revision
          ? {
              revisionInstruction: revision.instruction,
              previousStage: s.artifact(r, revision.previousArtifactId).content
            }
          : {})
      },
      signal
    );
    g = lf.gates[key] = {
      key,
      type,
      artifactId: a.id,
      sha256: a.sha256,
      binding,
      bindingSha256,
      status: 'candidate',
      context: extra
    };
    if (revision) delete lf.revision;
    s.write(r);
  }
  let a = assertGate(s, r, g);
  const structureContractSha256 = sha(STAGES[type]);
  if (g.structureRepairContractSha256 !== structureContractSha256) {
    g.structureRepairs = 0;
    g.structureRepairContractSha256 = structureContractSha256;
    s.write(r);
  }
  for (;;) {
    // Generation, structure repair and independent review all yield to document
    // saves. Never send another request or offer approval against stale work.
    assertSavedSource(s, r);
    try {
      validateStage(type, parsed(a.content), validationContext(s, r, type, context));
    } catch (error) {
      if (
        !/^LONGFORM_(?:STRUCTURE|EVIDENCE|VOLUME|RANGE|BATCH|ANCHOR|G5|LANGUAGE)/.test(
          error.code || ''
        ) ||
        (g.structureRepairs || 0) >= 2
      )
        throw error;
      g.structureRepairs = (g.structureRepairs || 0) + 1;
      s.write(r);
      const prior = a;
      a = await s.ask(
        r,
        type,
        STAGES[type].instruction +
          '\n修复当前阶段的确定性协议错误，再输出完整JSON。错误：' +
          error.message +
          '\n本阶段全部必填顶层字段（须逐个核对，一次补齐，不使用同义字段名替换）：' +
          STAGES[type].fields.join(', ') +
          '。每项均须有本阶段所需的有效内容。' +
          '\n只修复此类实质错误并保留其余有效信息。只有input.idea、input.requirements或实际reference原文是用户提供来源；已批准的模型规划仍是规划，不能标成user_provided证据。不得编造来源，必要时把规划归为hypotheses。',
        {
          ...context,
          requiresJson: true,
          previousStage: prior.content,
          structureError: { code: error.code, message: error.message },
          repairAttempt: g.structureRepairs
        },
        signal
      );
      Object.assign(g, { artifactId: a.id, sha256: a.sha256, status: 'candidate' });
      s.write(r);
      continue;
    }
    if (g.status === 'reviewed') break;
    s.phase(r, 'plan_review', STAGES[type].title + ' · 独立审读');
    a = await reviewWritingPlan({
      run: r,
      budgetService: s,
      artifact: a,
      type,
      signal,
      ...(context.coverageReference
        ? { eligibleSeatIds: assertCoverageBundle(s, r, context.coverageReference).eligibleSeatIds }
        : {}),
      context: {
        ...context,
        longformStage: type,
        longformStageInstruction: STAGES[type].instruction
      },
      persist: () => s.write(r),
      artifacts: () => s.artifacts(r),
      artifactById: (id) => s.artifact(r, id),
      model: (seat, prompt, ctx, signal) => {
        assertSavedSource(s, r);
        return s.model(r, seat, prompt, ctx, signal);
      },
      add: (step, title, content, extra) => {
        const item = s.add(r, step, title, content, extra);
        if (step === type) {
          g.artifactId = item.id;
          g.sha256 = item.sha256;
          s.write(r);
        }
        return item;
      }
    });
    Object.assign(g, {
      artifactId: a.id,
      sha256: a.sha256,
      status: 'reviewed',
      review: a.planReview
    });
    s.write(r);
  }
  lf.pendingGateKey = key;
  s.wait(r, a, type);
  r.awaitingApproval.longformGateKey = key;
  r.awaitingApproval.title = STAGES[type].title;
  r.message =
    '请阅读并确认「' +
    STAGES[type].title +
    '」的当前版本；确认仅授权后续合法步骤，不代表未来正文已通过。';
  s.write(r);
  return null;
}
function approvedKey(s, r, key) {
  const g = r.longform.gates[key];
  if (g?.status !== 'approved') return false;
  assertGate(s, r, g);
  if (
    g.type === 'execution_card' &&
    sha(
      gateBinding(
        r,
        g.binding.parents.map((p) => p.key),
        g.type
      )
    ) !== g.bindingSha256
  )
    fail('LONGFORM_DEPENDENCY', '实时执行卡的前章或提交头已变化。');
  return true;
}
async function runLongform(s, r, signal) {
  const lf = r.longform;
  if (!lf || lf.schema !== SCHEMA) fail('LONGFORM_STATE', '独立长篇状态缺失，未回退短篇流程。');
  assertProjectSource(s, r);
  if (r.revisionInstruction) {
    await s.applyUserRevision(r, signal);
    await s.ensureLongState(r, signal);
    return deliver(s, r);
  }
  if (lf.authorEditReview?.status === 'pending') {
    const source = lf.authorEditReview.documentSha256;
    if (chapterBody(r.chapters, 'long', r.input) !== s.store._get(r.projectId).documents.novel)
      fail('WRITING_DOCUMENT_CHANGED', '手改正文在复核前再次变化，未按旧版本继续。');
    await s.ensureLongState(r, signal, { protectedAll: 'author-saved' });
    if (sha(chapterBody(r.chapters, 'long', r.input)) !== source)
      fail('WRITING_DOCUMENT_CHANGED', '只读复核不能改变作者手改正文。');
    return deliver(s, r);
  }
  if (r.reviewOnlyFeedback) {
    await s.ensureLongState(r, signal, { protectedAll: true });
    return deliver(s, r);
  }
  let previous = [];
  for (const type of GLOBAL) {
    if (!(await gate(s, r, type, type, previous, signal))) return;
    previous = [type];
  }
  r.approvedProposal = lf.gates.proposal.sha256;
  const v = lf.currentVolume,
    volumeKey = `volume:${v}`;
  if (lf.complete) {
    const commit = lf.commits.at(-1),
      artifact = commit && s.artifact(r, commit.artifactId),
      body = chapterBody(r.chapters, 'long', r.input);
    if (
      !artifact ||
      artifact.sha256 !== commit.artifactSha256 ||
      sha(artifact.content) !== commit.artifactSha256 ||
      artifact.content !== body ||
      lf.committedChapterCount !== r.chapters.length
    )
      fail('LONGFORM_DEPENDENCY', '末卷完成稿与已采用章节或提交记录不一致，未展示错误完整稿。');
    r.deliveryArtifactId = artifact.id;
    r.adoptedSha = commit.artifactSha256;
    r.quality = {
      ...s.chapterSetQuality(r, body),
      artifactSha256: artifact.sha256,
      authorApproved: false
    };
    lf.candidateState = null;
    r.status = 'ready_for_user';
    r.message = '末卷复盘已确认，已采用的完整正文可继续阅读和导出；未自动发布。';
    s.write(r);
    return;
  }
  if (lf.volume && lf.committedChapterCount >= lf.volume.endChapter) {
    const currentVolumeChapters = r.chapters
      .filter((c) => c.number >= lf.volume.startChapter && c.number <= lf.volume.endChapter)
      .map((c) => ({ number: c.number, text: c.text, sha256: c.sha256 }));
    const priorVolumeReviews = lf.volumeReviews.map((v) => {
      const g = lf.gates[`volume_review:${v.volume}`];
      return { volume: v.volume, sha256: g.sha256, content: assertGate(s, r, g).content };
    });
    const key = `volume_review:${v}`;
    if (
      !(await coveredVolumeGate(s, r, key, [volumeKey, `story_blocks:${v}`], signal, {
        currentVolumeChapters,
        priorVolumeReviews
      }))
    )
      return;
    lf.volumeReviews.push({
      volume: v,
      artifactId: lf.gates[key].artifactId,
      sha256: lf.gates[key].sha256,
      at: new Date().toISOString()
    });
    if (v >= r.input.targetVolumes) {
      lf.complete = true;
      r.bookReviewCompleted = true;
      return runLongform(s, r, signal);
    }
    lf.currentVolume++;
    lf.volume = null;
    lf.window = null;
    lf.batch = null;
    delete r.outline;
    delete r.approvedVolume;
    delete r.approvedOutline;
    r.windowStart = lf.committedChapterCount + 1;
    s.write(r);
    return runLongform(s, r, signal);
  }
  const volume = await gate(
    s,
    r,
    'volume',
    volumeKey,
    ['proposal', ...(v > 1 ? [`volume_review:${v - 1}`] : [])],
    signal,
    { nextChapter: lf.volume?.startChapter || lf.committedChapterCount + 1 }
  );
  if (!volume) return;
  lf.volume = { number: v, startChapter: volume.startChapter, endChapter: volume.endChapter };
  r.volumeNumber = v;
  r.volumeStart = volume.startChapter;
  r.volumeEnd = volume.endChapter;
  r.approvedVolume = lf.gates[volumeKey].sha256;
  if (!(await gate(s, r, 'story_blocks', `story_blocks:${v}`, [volumeKey, 'characters'], signal)))
    return;
  const next = r.chapters.length + 1;
  lf.nextChapter = next;
  const target = r.targetChapterCount || r.input.chaptersPerRun || 1;
  if (next > target) {
    await s.ensureLongState(r, signal);
    return deliver(s, r);
  }
  if (next > r.volumeEnd) fail('LONGFORM_VOLUME', '当前卷已到末章，须采用和卷末确认后推进。');
  if (!lf.window || next > Math.min(lf.window.start + 4, r.volumeEnd)) {
    const anchor = r.outline?.[next - 1];
    lf.window = {
      start: next,
      end: Math.min(next + 5, r.volumeEnd),
      entryStateSha256: sha(lf.committedState)
    };
    lf.batch = null;
    lf.window.anchor = anchor || null;
    s.write(r);
  }
  r.windowStart = lf.window.start;
  const windowKey = `outline:${v}:${lf.window.start}`;
  const window = await gate(s, r, 'outline', windowKey, [`story_blocks:${v}`], signal, {
    window: lf.window,
    anchor: lf.window.anchor
  });
  if (!window) return;
  r.outline ||= [];
  for (const c of window.chapters) r.outline[c.number - 1] = c;
  r.approvedOutline = lf.gates[windowKey].sha256;
  if (!lf.batch || next > lf.batch.end)
    lf.batch = { start: next, end: Math.min(next + 2, lf.window.start + 4, r.volumeEnd) };
  const batchKey = `execution_batch:${v}:${lf.batch.start}`;
  if (
    !(await gate(s, r, 'execution_batch', batchKey, [windowKey], signal, {
      planningBatch: lf.batch
    }))
  )
    return;
  const dependencyBase = chapterDependencyContext(s, r, [batchKey, volumeKey, 'characters']);
  let dependency = await chapterWritingContext(s, r, next, dependencyBase, signal, {
    stage: 'execution_card',
    prompt:
      STAGES.execution_card.instruction +
      '\n仅输出JSON对象，必填字段：' +
      STAGES.execution_card.fields.join(', ')
  });
  lf.activeWritingContext = { number: next, baseContext: dependencyBase, ...dependency };
  s.write(r);
  const cardKey = `execution_card:${v}:${next}`;
  let card;
  try {
    card = await gate(
      s,
      r,
      'execution_card',
      cardKey,
      [batchKey, volumeKey, 'characters'],
      signal,
      { nextChapter: next, ...dependency.context }
    );
  } catch (error) {
    // A card can fit while its actual independent review envelope does not.
    // Only that observed final-budget failure authorizes the source compiler;
    // the already-generated candidate and upstream approvals remain intact.
    if (error.code !== 'LONGFORM_CONTEXT_NEEDS_SPLIT' || dependency.compiled || next <= 1)
      throw error;
    dependency = await chapterWritingContext(s, r, next, dependencyBase, signal, {
      stage: 'execution_card',
      prompt: STAGES.execution_card.instruction,
      forceCompile: true
    });
    lf.activeWritingContext = { number: next, baseContext: dependencyBase, ...dependency };
    const existing = lf.gates[cardKey];
    if (existing) existing.context = { nextChapter: next, ...dependency.context };
    s.write(r);
    card = await gate(
      s,
      r,
      'execution_card',
      cardKey,
      [batchKey, volumeKey, 'characters'],
      signal,
      { nextChapter: next, ...dependency.context }
    );
  }
  if (!card) return;
  r.executionCard = s.artifact(r, lf.gates[cardKey].artifactId).content;
  assertSavedSource(s, r);
  await s.writeChapter(r, next - 1, 6, null, target, signal);
  lf.nextChapter = r.chapters.length + 1;
  // A planning batch is not permission to skip author adoption of each chapter.
  return deliver(s, r);
}
function deliver(s, r) {
  assertProjectSource(s, r);
  if (!s.statesVerified(r))
    fail('WRITING_STATE_REVIEW_REQUIRED', '当前章事实索引尚未核对，不能交付或提交候选状态。');
  r.longform.candidateState = {
    source: 'model_verified_candidate',
    chapter: r.chapters.length,
    sha256: sha(r.ledger),
    content: structuredClone(r.ledger),
    authorAdopted: false
  };
  s.assertReviewOnlyFeedback(r);
  const body = chapterBody(r.chapters, 'long', r.input);
  r.quality = s.chapterSetQuality(r, body);
  const validation = s.scoredManuscriptChecks(r, body, {
    kind: 'long',
    minWords: r.input.minWords * r.chapters.length,
    maxWords: r.input.maxWords * r.chapters.length,
    complete: false
  });
  s.add(r, 'checks', '当前长篇章段检查', JSON.stringify(validation, null, 2), {
    machineOnly: true
  });
  if (validation.blocking?.length) fail('WRITING_REVIEW', '章段仍有阻断项，未标为完成。');
  r.lastDeliveredChapterNumbers = r.authorRevisionChapters?.length
    ? [...r.authorRevisionChapters]
    : r.chapters.filter((c) => c.number > r.longform.committedChapterCount).map((c) => c.number);
  const a = s.add(r, 'delivery', '长篇当前章段 · 等待作者审阅', body, {
    kind: 'chapter',
    adoptable: true,
    modelReviewed: true,
    sourceChapters: r.chapters.map((c) => ({ number: c.number, sha256: c.sha256 }))
  });
  r.deliveryArtifactId = a.id;
  r.status = 'ready_for_user';
  r.longform.stage = 'chapter_review';
  r.quality = {
    ...r.quality,
    artifactSha256: a.sha256,
    modelReviewPassed: true,
    authorApproved: false
  };
  r.message =
    '当前章段已完成模型审读；请阅读全文并采用。候选状态尚未进入正式动态账，未自动续写或发布。';
  // Persist review completion with the delivery pointer. A restart must never
  // see an adoptable delivery whose saved-text review is still pending.
  const edit = r.longform.authorEditReview;
  if (edit) {
    edit.status = 'reviewed';
    if (a.sha256 === edit.documentSha256)
      r.message =
        '手改正文已逐字保留并完成本轮模型复核。请再次阅读并采用本版；采用后重新规划后续章节，不自动续写。';
  }
  s.write(r);
}
function approveLongform(s, r, args) {
  assertProjectSource(s, r);
  const lf = r.longform,
    key = lf.pendingGateKey,
    g = lf.gates[key];
  if (
    r.status !== 'waiting_approval' ||
    !g ||
    g.status !== 'reviewed' ||
    args.artifactId !== g.artifactId ||
    args.sha256 !== g.sha256
  )
    fail('LONGFORM_STALE_APPROVAL', '请选择当前待确认阶段及其准确SHA。');
  const a = assertGate(s, r, g);
  if (
    sha(
      gateBinding(
        r,
        g.binding.parents.map((p) => p.key),
        g.type
      )
    ) !== g.bindingSha256
  )
    fail('LONGFORM_DEPENDENCY', '确认前来源或当前状态变化，不能签旧版本。');
  validateStage(
    g.type,
    parsed(a.content),
    validationContext(s, r, g.type, { ...contextFor(s, r), ...g.context })
  );
  const documents =
    g.type === 'project_brief'
      ? { foundation: a.content }
      : g.type === 'proposal'
        ? { topic: a.content, outline: a.content }
        : g.type === 'volume'
          ? { volumeOutline: a.content }
          : g.type === 'outline'
            ? { chapterOutline: a.content }
            : null;
  if (documents) s.material(r, documents);
  g.status = 'approved';
  g.approvedAt = new Date().toISOString();
  g.approvalSource = 'explicit_user_action';
  r.approvals ||= [];
  r.approvals.push({
    artifactId: a.id,
    sha256: a.sha256,
    at: g.approvedAt,
    source: 'explicit_user_action',
    longformGateKey: key
  });
  delete lf.pendingGateKey;
  delete r.awaitingApproval;
  r.status = 'queued';
  s.write(r);
  s.schedule(r);
  return s.public(r);
}
function resumeLongformGate(s, r, args) {
  if (
    args.planReplacements ||
    /其余(?:内容|部分)?逐字(?:不动|保留)|不改(?:其他|其余)/u.test(String(args.instruction || ''))
  )
    fail(
      'LONGFORM_EXACT_PLAN_SCOPE',
      '本步不能把局部逐字保护要求当成整阶段重写；请保留原工件，明确给出可重新策划的当前阶段范围。'
    );
  const key =
      r.longform.pendingGateKey ||
      Object.keys(r.longform.gates).find((k) => r.longform.gates[k].status !== 'approved'),
    g = r.longform.gates[key];
  if (!g) return null;
  const instruction = String(args.instruction || '').trim();
  if (args.stage && args.stage !== g.type)
    fail('LONGFORM_STAGE', '仅可修改当前未确认阶段；已作用于正文的上游不允许静默回退。');
  if (instruction) {
    if (instruction.length > 20000) fail('WRITING_INPUT', '修改意见过长。');
    s.add(r, 'user_feedback', '长篇当前阶段修改意见', instruction);
    r.longform.revision = { key, instruction, previousArtifactId: g.artifactId };
    delete r.longform.gates[key];
  }
  delete r.longform.pendingGateKey;
  delete r.awaitingApproval;
  delete r.error;
  r.status = 'queued';
  s.write(r);
  s.schedule(r);
  return s.public(r);
}
function commitLongform(s, r, artifact) {
  const lf = r.longform;
  const sources = r.chapters.map((c) => ({
    number: c.number,
    sha256: c.sha256,
    stateArtifactId: c.stateArtifactId
  }));
  // A reviewed author edit can restore the bytes of a previous adoption while
  // still carrying a newly reviewed state and invalidated planning dependencies.
  // Only an adoption without that pending recovery is a duplicate commit.
  if (
    lf.commits.at(-1)?.artifactSha256 === artifact.sha256 &&
    lf.authorEditReview?.status !== 'reviewed'
  )
    return;
  const commit = {
    schema: 'shengjiang.longform-software-commit.v1',
    previousCommitSha256: lf.commits.at(-1)?.sha256 || null,
    artifactId: artifact.id,
    artifactSha256: artifact.sha256,
    chapters: sources,
    stateSha256: sha(r.ledger),
    at: new Date().toISOString(),
    source: 'explicit_author_adoption',
    externalV5Commit: false
  };
  commit.sha256 = sha(commit);
  lf.commits.push(commit);
  lf.committedChapterCount = r.chapters.length;
  lf.committedState = {
    chapter: r.chapters.length,
    content: structuredClone(r.ledger),
    sha256: sha(r.ledger),
    commitSha256: commit.sha256
  };
  lf.candidateState = null;
  lf.nextChapter = r.chapters.length + 1;
  lf.stage = 'committed';
  require('./longform-author-edits.cjs').invalidateFuturePlanning(r);
  s.add(r, 'longform_commit', '作者采用与动态状态提交', JSON.stringify(commit, null, 2), {
    externalV5Commit: false
  });
  s.write(r);
}
module.exports = {
  SCHEMA,
  STAGES,
  GLOBAL,
  isLongform,
  initialState,
  validateStage,
  contextFor,
  runLongform,
  approveLongform,
  resumeLongformGate,
  commitLongform,
  approvedKey,
  assertProjectSource
};
