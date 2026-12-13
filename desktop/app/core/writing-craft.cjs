'use strict';

const fs = require('node:fs');
const { isIndonesian, resolveWritingMarket } = require('./writing-market.cjs');
const path = require('node:path');
const crypto = require('node:crypto');
const { extractManuscript, countEffective } = require('./writing-validation.cjs');
const { articleForm } = require('./writing-prompts.cjs');
const { continuityReadingIndex } = require('./writing-continuity-index.cjs');
const {
  PUBLIC_WRITING_SKILLS_ROOT,
  isWithdrawnWritingMaterial
} = require('./writing-public-materials.cjs');
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
const PUBLIC_SKILL_NAMES = {
  short: ['fiction-craft', 'id-fiction-craft'],
  long: ['fiction-craft', 'longform-craft', 'id-longform-craft'],
  article: ['article-craft']
};
const REVIEW = new Set([
  'review',
  'short_continuity_review',
  'final_review',
  'editor_final_report',
  'discussion',
  'revision',
  'plan_review',
  'state_review',
  'volume_review_chunk',
  'volume_review_bridge',
  'volume_review_resolution',
  'longform_context_compile'
]);

function freezeWritingSkills(kind, input = {}) {
  if (!['short', 'long', 'article'].includes(kind)) throw new Error('写作技能类型无效。');
  if (kind !== 'article') resolveWritingMarket(input);
  const name =
    kind === 'article'
      ? 'article-craft'
      : isIndonesian(input)
        ? kind === 'long'
          ? 'id-longform-craft'
          : 'id-fiction-craft'
        : kind === 'long' && input.longformVersion === 'shengjiang.longform.v5.1'
          ? 'longform-craft'
          : 'fiction-craft';
  return freezePublicWritingSkill(kind, name, kind === 'article' && articleForm(input) === 'essay');
}

function freezePublicWritingSkill(kind, name, essay) {
  if (!PUBLIC_SKILL_NAMES[kind]?.includes(name))
    throw Object.assign(new Error('请选择当前写作类型的通用说明。'), {
      code: 'WRITING_PUBLIC_GUIDE'
    });
  const names =
    kind === 'article'
      ? [
          'SKILL.md',
          'references/planning-writing.md',
          'references/revision-review.md',
          ...(essay ? ['references/essay.md'] : [])
        ]
      : [
          'SKILL.md',
          `references/${kind === 'short' ? 'short' : 'long'}-fiction.md`,
          'references/reading-and-proofreading.md'
        ];
  const files = names.map((relative) => {
    const content = fs.readFileSync(path.join(PUBLIC_WRITING_SKILLS_ROOT, name, relative), 'utf8');
    if (!content.trim() || /\u0000|\ufffd/.test(content) || isWithdrawnWritingMaterial(content))
      throw new Error('内置写作技能文件为空或无法读取。');
    return { path: `${name}/${relative}`, content, sha256: digest(content) };
  });
  const version = digest(
    JSON.stringify({ schema: 'shengjiang.writing-skills.v1', kind, name, files })
  );
  return { schema: 'shengjiang.writing-skills.v1', kind, name, version, files };
}

function selectWritingSkills(snapshot, step) {
  if (!snapshot) return null; // An old run retains its frozen methods until explicitly refreshed.
  const expected = digest(
    JSON.stringify({
      schema: snapshot.schema,
      kind: snapshot.kind,
      name: snapshot.name,
      files: snapshot.files
    })
  );
  if (
    snapshot.schema !== 'shengjiang.writing-skills.v1' ||
    expected !== snapshot.version ||
    snapshot.files.some((f) => digest(f.content) !== f.sha256)
  ) {
    throw Object.assign(new Error('本轮冻结写作技能校验失败，未调用模型。'), {
      code: 'WRITING_SKILL_CHANGED'
    });
  }
  // Keep the stored version and the author's materials intact. Only the
  // references sent to a model are replaced when a historical skill was withdrawn.
  if (snapshot.files.some((file) => isWithdrawnWritingMaterial(file.content)))
    snapshot = freezePublicWritingSkill(
      snapshot.kind,
      snapshot.name,
      snapshot.files.some((file) => file.path.endsWith('/essay.md'))
    );
  const isReview = REVIEW.has(step),
    names =
      snapshot.kind === 'article'
        ? [
            'SKILL.md',
            isReview || ['packaging', 'delivery'].includes(step)
              ? 'revision-review.md'
              : 'planning-writing.md',
            ...(snapshot.files.some((f) => f.path.endsWith('/essay.md')) ? ['essay.md'] : [])
          ]
        : [
            'SKILL.md',
            `${snapshot.kind === 'short' ? 'short' : 'long'}-fiction.md`,
            ...(isReview ? ['reading-and-proofreading.md'] : [])
          ];
  return {
    name: snapshot.name,
    version: snapshot.version,
    step,
    references: snapshot.files.filter((f) => names.some((n) => f.path.endsWith('/' + n)))
  };
}

// The automatic workbench owns its outline length and review protocol. Send only
// the craft sections for this step, leaving deterministic state extraction alone.
function selectShortWorkbenchCraft(snapshot, step) {
  if (!snapshot) return null;
  const baseStep = /_deputy_\d+$/.test(step) ? step.replace(/_deputy_\d+$/, '') : step;
  const chapters = {
    reference: ['参考、读者与创作声音阶段'],
    reader: ['参考、读者与创作声音阶段'],
    author: ['参考、读者与创作声音阶段', '正文与返修阶段'],
    proposal: ['参考、读者与创作声音阶段', '方案与细纲阶段'],
    outline: ['方案与细纲阶段'],
    draft: ['正文与返修阶段', '自然段与包装'],
    review: ['正文与返修阶段'],
    short_continuity_repair: ['正文与返修阶段'],
    short_continuity_review: ['正文与返修阶段'],
    packaging: ['自然段与包装']
  }[baseStep];
  if (!chapters) return null;
  const selected = selectWritingSkills(snapshot, baseStep);
  const source = selected.references.find((file) => file.path.endsWith('/short-fiction.md'));
  const sections = source.content.split(/^## /mu).slice(1);
  const references = chapters.map((title) => {
    const heading = sections.find((section) => section.split(/\r?\n/u, 1)[0] === title);
    if (!heading) throw new Error('找不到已冻结的短篇写作章节：' + title);
    const content = '## ' + heading.trimEnd();
    return { path: source.path + '#' + title, content, sha256: digest(content) };
  });
  if (['review', 'short_continuity_review'].includes(baseStep)) {
    const proof = selected.references.find((file) =>
      file.path.endsWith('/reading-and-proofreading.md')
    );
    if (proof) references.push(proof);
  }
  return { ...selected, references };
}

// This is a reproducible reading index, not a machine verdict or a text rewriter.
function inspectWritingCraft(value, kind, input = {}) {
  const indonesian = isIndonesian(input);
  const source = String(value ?? ''),
    { body } = extractManuscript(source);
  const blocks = body
    .split(/\n[\t ]*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const paragraphs = blocks.map((quote, i) => ({
    id: `p${i + 1}`,
    number: i + 1,
    quote,
    characters: countEffective(quote),
    periods: (quote.match(/。/g) || []).length,
    narrativeProxy: !/[“”「」『』]/.test(quote)
  }));
  const narrative = paragraphs.filter((p) => p.narrativeProxy),
    candidates = [];
  for (const p of paragraphs) {
    const reasons = [];
    if (!indonesian && p.periods > 1) reasons.push('multiple_periods');
    if (!indonesian && p.characters > (kind === 'article' ? 120 : 70))
      reasons.push('dense_paragraph');
    if (reasons.length) candidates.push({ ...p, reasons });
  }
  const adjacent = [];
  for (let i = 1; i < paragraphs.length; i++) {
    const a = paragraphs[i - 1],
      b = paragraphs[i];
    if (!indonesian && a.periods === 1 && b.periods === 1 && a.characters < 40 && b.characters < 40)
      adjacent.push({ ids: [a.id, b.id], quotes: [a.quote, b.quote] });
  }
  const expressionCandidates = [];
  if (kind === 'article')
    for (const p of paragraphs) {
      const hits = [
        ...p.quote.matchAll(/不必|也可以|没什么不对|不代表|不会让|如果|若|可以设想|假设的/g)
      ].map((m) => m[0]);
      if (hits.length >= 2)
        expressionCandidates.push({
          paragraphId: p.id,
          quote: p.quote,
          signals: hits,
          automaticVerdict: false
        });
    }
  const ratio = (list) =>
    list.length ? list.filter((p) => p.periods === 1).length / list.length : null;
  return {
    schema: 'shengjiang.craft-signals.v1',
    artifactSha256: digest(source),
    kind,
    machineOnly: true,
    metrics: {
      paragraphs: paragraphs.length,
      narrativeProxyParagraphs: narrative.length,
      zeroPeriodParagraphs: paragraphs.filter((p) => p.periods === 0).length,
      onePeriodParagraphs: paragraphs.filter((p) => p.periods === 1).length,
      multiplePeriodParagraphs: paragraphs.filter((p) => p.periods > 1).length,
      onePeriodRatio: ratio(paragraphs),
      narrativeOnePeriodRatio: ratio(narrative),
      longestParagraph: paragraphs.reduce((longest, p) => Math.max(longest, p.characters), 0)
    },
    candidateIds: candidates.map((p) => p.id),
    // Every candidate remains available, including its exact current-text quote.
    paragraphCandidates: candidates,
    adjacentSingleParagraphs: adjacent,
    expressionCandidates,
    ...(!indonesian && kind !== 'article'
      ? { continuityIndex: continuityReadingIndex(source) }
      : {}),
    ...(indonesian
      ? {
          targetMarket: 'ID',
          note: '印尼自然段按意义、语域与连续动作审读，不使用中文字数/句号候选配额。'
        }
      : {}),
    note: indonesian
      ? '印尼段落按意义、语域与连续动作审读，不适用中文字符或句号候选配额。'
      : '多句号、长段和相邻短段只是双向复看索引；不按标点切稿、不自动判错。长篇与文章不使用短篇比例作硬门。引号代理不等于语义上的叙述段。模型裁决与真人阅读分开。'
  };
}

// Optional navigation for scored reviews. The full inspection stays on disk;
// this projection never claims that its samples constitute a complete read.
function projectScoredCraftSignals(signals) {
  if (!signals || signals.schema !== 'shengjiang.craft-signals.v1')
    throw new TypeError('需要当前正文的工艺索引。');
  const sample = (values, max) =>
    values.length <= max
      ? values
      : Array.from(
          { length: max },
          (_, i) => values[Math.round((i * (values.length - 1)) / (max - 1))]
        );
  const excerpt = (value, max = 160) => {
    let result = String(value || '').slice(0, max);
    if (/[\uD800-\uDBFF]$/.test(result)) result = result.slice(0, -1);
    return result;
  };
  const paragraphs = sample(signals.paragraphCandidates || [], 12).map((p) => ({
    id: p.id,
    number: p.number,
    quote: excerpt(p.quote),
    characters: p.characters,
    periods: p.periods,
    reasons: [...(p.reasons || [])],
    excerptOnly: p.quote.length > 160,
    automaticVerdict: false
  }));
  const adjacent = sample(signals.adjacentSingleParagraphs || [], 12).map((p) => ({
    ids: [...p.ids],
    quotes: p.quotes.map((q) => excerpt(q, 120)),
    excerptOnly: p.quotes.some((q) => q.length > 120),
    automaticVerdict: false
  }));
  const expressions = sample(signals.expressionCandidates || [], 12).map((p) => ({
    paragraphId: p.paragraphId,
    quote: excerpt(p.quote),
    signals: p.signals.slice(0, 8),
    excerptOnly: p.quote.length > 160,
    automaticVerdict: false
  }));
  const continuity = signals.continuityIndex,
    candidates = continuity ? sample(continuity.candidates || [], 16).map((p) => ({ ...p })) : [];
  return {
    schema: signals.schema,
    artifactSha256: signals.artifactSha256,
    kind: signals.kind,
    machineOnly: true,
    metrics: { ...signals.metrics },
    projection: 'bounded-scored-navigation-v1',
    replacesFullText: false,
    completeCandidateCoverage: false,
    automaticVerdict: false,
    candidateIds: paragraphs.map((p) => p.id),
    paragraphCandidates: paragraphs,
    adjacentSingleParagraphs: adjacent,
    expressionCandidates: expressions,
    totals: {
      paragraphCandidates: signals.paragraphCandidates?.length || 0,
      adjacentSingleParagraphs: signals.adjacentSingleParagraphs?.length || 0,
      expressionCandidates: signals.expressionCandidates?.length || 0,
      continuityCandidates: continuity?.candidates?.length || 0
    },
    ...(continuity
      ? {
          continuityIndex: {
            schema: continuity.schema,
            sourceSha256: continuity.sourceSha256,
            coordinate: continuity.coordinate,
            sourceCharacters: continuity.sourceCharacters,
            machineOnly: true,
            automaticVerdict: false,
            replacesFullText: false,
            coverageClaim: 'bounded_search_hits_not_complete_fact_verification',
            candidates,
            groups: (continuity.groups || []).map((g) => ({
              ...g,
              originalShownParagraphs: g.shownParagraphs,
              shownParagraphs: candidates.filter((c) => c.kinds.includes(g.kind)).length,
              omittedMatchingParagraphs:
                g.totalMatchingParagraphs -
                candidates.filter((c) => c.kinds.includes(g.kind)).length
            })),
            kindsReferTo: continuity.kindsReferTo,
            ...(continuity.skippedReason ? { skippedReason: continuity.skippedReason } : {})
          }
        }
      : {}),
    ...(signals.targetMarket ? { targetMarket: signals.targetMarket } : {}),
    note: '仅有界导航：至多12段落、12相邻段、12表达候选和16连续性摘录，候选不完整且摘录可能截短；完整body仍须逐句实际审读。不逐候选强制JSON，不按候选数判错或改段，零命中不等于通过，不把该索引当已读证据。'
  };
}

function craftReviewInstruction(signals) {
  return `本轮已经载入按类型和阶段选用的内置写作技能。必须实际核对语气、段落阅读拍与文本准确性，不只填写coverage。context.craftSignals是当前正文的机器复看索引，不能把候选数当成错误数，也不能按句号/字数自动切段。对paragraphCandidates全部逐段裁决：reasons含dense_paragraph的每个候选必须单独一条paragraphDecisions，ids长度必须为1，不能和任何其他编号合组；reason须写明该段的具体阅读任务、主体或信息中心、段内有无目标/信息/因果变化，以及据此保留或调整的理由。不能只用“都是动作”“都是对白”“都是算账观察”等类别标签笼统保留密段。只有不含dense_paragraph的多句号候选，才可按相同且具体的保留或调整依据合并编号；不能以此漏掉任何当前候选。同时回看adjacentSingleParagraphs，避免同拍被拆碎。将实际问题写入正常issues并走返修；没有问题的保留也要给具体依据。报告另含craftReview：{"artifactSha256":"${signals.artifactSha256}","findings":[{"axis":"language","quote":"当前body真实连续原句","decision":"keep或issue","reason":"具体语气与内容判断","issueId":"仅issue时填对应issues的原id"},{"axis":"paragraphs","quote":"当前body真实连续原句","decision":"keep或issue","reason":"具体阅读任务与段界判断","issueId":"仅issue时填"}],"paragraphDecisions":[{"ids":["p1"],"decision":"keep或issue","reason":"该段具体阅读任务与变化，以及保留或调整的依据","issueIds":[]}]}。paragraphDecisions按context.craftSignals.candidateIds逐一覆盖且不重复；密段必须每段独立，非密段合组仍须各编号属于本次候选；没有候选时为空数组。issue裁决须引用本报告实际issues编号，keep不携带问题编号。语言与段面至少各有一条当前稿真实引文的判断；已有标准词表和全文proofreading记录仍须独立完成。软件只校验当前编号、覆盖和单段结构，不替你判断理由的文学质量。这些是模型审读证据，不得自称人工慢校或以检测网站分数定稿。`;
}

function isLayoutOnlyInstruction(instruction) {
  // Quoted source passages and historical instructions are evidence, not the
  // current authorization. In particular, a quoted "text unchanged" cannot
  // freeze a new request that actually authorizes changing words.
  const source = String(instruction).replace(
    /"(?:[^"\\]|\\.)*"|“[^”]*”|「[^」]*」|『[^』]*』/gu,
    '引文'
  );
  const clauses = source.split(/[。；;\n]/);
  if (
    clauses.some((clause) =>
      /(?:不是|不必|无需|不要|不要求|不仅|不只).{0,12}(?:仅|只|非空白字符|排版|分段|段界)/.test(
        clause
      )
    )
  )
    return false;
  const changes =
    /(?:改字|改词|换词|改写|重写|润色|(?:修改|修正|调整|优化|更改|删去|删除|去掉|增加|补充|替换|改正|修复|换|改)[^。；;\n，,]{0,10}(?:正文(?:文字)?|字词|文字|标点|词语|用词|措辞|语气|语言|句子|原句|句段|含混句|表达|台词|对话|错字|错别字|笔误|语病|重复|歧义|内容|剧情)|(?:把|将)[^。；;\n，,]{0,40}(?:改成|改为|换成|替换为|删掉))/gu;
  for (const match of source.matchAll(changes)) {
    const prefix = source.slice(Math.max(0, match.index - 16), match.index);
    if (
      !/(?:不能|不可|不得|不要|禁止|不许|无需|不必|不要求|不|勿)(?:再|重新|擅自|随意|任意|猜)?\s*$/.test(
        prefix
      )
    )
      return false;
  }
  const preservesText =
    /非空白字符(?:必须|一律|全部|逐字|都|须|保持|保留|原样|不变){0,6}(?:保持|保留|不变)/.test(
      source
    ) ||
    /(?:所有|全部)?(?:字词|文字)[^。；;\n]{0,25}标点[^。；;\n]{0,25}顺序[^。；;\n]{0,25}(?:不变|保持原样|保留原样)/.test(
      source
    );
  const explicitLegacy = clauses.some((clause) =>
    /(?<![不仅只])(?:仅仅|仅|只)(?:调整|修改|整理|优化)?(?:排版|分段|段落边界|自然段边界)(?:[，,\s]|$)/.test(
      clause
    )
  );
  const boundedLayout = clauses.some((clause) =>
    /(?<![不仅只])(?:仅仅|仅|只)[^。；;\n]{0,48}(?:局部段界|段界|分段|空白)(?:[，,\s]|$)/.test(
      clause
    )
  );
  return explicitLegacy || (preservesText && boundedLayout);
}

function stripRevokedHistoricalQuotes(instruction) {
  const source = String(instruction);
  return source.replace(/[“「『"][^”」』"]*[”」』"]/g, (quote, offset) => {
    const start = Math.max(source.lastIndexOf('。', offset), source.lastIndexOf('\n', offset)) + 1;
    const prefix = source.slice(start, offset),
      suffix = source.slice(offset + quote.length).split(/[。！？\n]/)[0];
    return /(?:前次|此前|上次|旧版|旧要求|历史要求|先前)/.test(prefix) &&
      /(?:由本次|由本轮|本次明确|本轮明确).{0,14}(?:替代|解除|撤销|覆盖|取消|不再适用)/.test(suffix)
      ? '历史引句'
      : quote;
  });
}

function assertLayoutOnlyPatch(revisions, sources) {
  const values = new Map(sources.map((s) => [s.chapter, s.text]));
  const records = [];
  for (const revision of revisions) {
    const original = values.get(revision.chapter),
      normalized = (text) => text.replace(/\s/gu, '');
    if (typeof original !== 'string' || normalized(original) !== normalized(revision.text))
      throw Object.assign(
        new Error('本次仅获准调整分段，模型改动了非空白文字；整批补丁未应用，原稿保持。'),
        { code: 'WRITING_LAYOUT_CHANGED' }
      );
    records.push({ chapter: revision.chapter, nonWhitespaceSha256: digest(normalized(original)) });
  }
  return records;
}

function validateCraftReview(raw, { body, signals, issues }) {
  let report = raw;
  if (typeof report === 'string')
    report = JSON.parse(
      report
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  const c = report.craftReview,
    problem = (message) => {
      throw Object.assign(new Error(message), { code: 'WRITING_CRAFT_REVIEW' });
    };
  if (!c || c.artifactSha256 !== signals.artifactSha256)
    problem('语气与段面审读缺少当前正文SHA，未计为当前有效通过。');
  const issueIds = new Set(issues.map((i) => i.id));
  const validText = (s) => typeof s === 'string' && !!s.trim() && s.length <= 6000;
  if (
    !Array.isArray(c.findings) ||
    c.findings.length > 100 ||
    !['language', 'paragraphs'].every((axis) => c.findings.some((f) => f.axis === axis))
  )
    problem('语气与段面缺少具体引文判断，不能只用勾选或票数放行。');
  for (const f of c.findings) {
    if (!['language', 'paragraphs'].includes(f.axis))
      problem(
        '编辑报告的检查类型不符合要求：语气与段面只接受 language（语气）或 paragraphs（段落），本轮报告未计为有效审读。'
      );
    if (
      !validText(f.quote) ||
      !body.includes(f.quote) ||
      !validText(f.reason) ||
      !['keep', 'issue'].includes(f.decision) ||
      (f.decision === 'issue' ? !issueIds.has(f.issueId) : !!f.issueId)
    )
      problem('语气与段面判断未绑定当前真实引文或具体问题。');
  }
  const required = new Set(signals.candidateIds),
    dense = new Set(
      (signals.paragraphCandidates || [])
        .filter((p) => p.reasons?.includes('dense_paragraph'))
        .map((p) => p.id)
    ),
    seen = new Set(),
    paragraphDecisions = [];
  if (!Array.isArray(c.paragraphDecisions) || c.paragraphDecisions.length > required.size)
    problem('段落候选缺少逐项处理记录。');
  for (const d of c.paragraphDecisions) {
    if (!d || typeof d !== 'object') problem('段落处理记录必须是当前候选的裁决对象。');
    const refs =
      d.issueIds === undefined && d.decision === 'keep' && d.issueId === undefined
        ? []
        : d.issueIds;
    if (
      !Array.isArray(d.ids) ||
      !d.ids.length ||
      !validText(d.reason) ||
      !['keep', 'issue'].includes(d.decision) ||
      !Array.isArray(refs) ||
      (d.decision === 'issue' ? !refs.length || refs.some((id) => !issueIds.has(id)) : refs.length)
    )
      problem('段落保留或修正的依据、问题编号不完整。');
    if (d.ids.length !== 1 && d.ids.some((id) => dense.has(id)))
      problem(
        '密段候选必须每段独立裁决，ids长度为1；不能用动作、对白或算账等大组保留代替逐段处理。'
      );
    for (const id of d.ids) {
      if (!required.has(id) || seen.has(id)) problem('段落处理记录重复或引用了旧稿编号。');
      seen.add(id);
    }
    paragraphDecisions.push({ ...d, issueIds: [...refs] });
  }
  if (seen.size !== required.size) problem('当前段落复看候选尚未全部裁决，未计有效通过。');
  return { ...c, paragraphDecisions, modelOnly: true, humanReviewed: false };
}

function scoredCraftInstruction(signals) {
  return `本轮为真实评分审读。context.craftSignals只是当前正文语气与段面的复看索引，不是错误清单，不按句号、长度或候选数自动扣分。请实读人物/观点声纹、阅读拍和句字准确性，把影响评分的观察写清；小说另有continuityIndex时，它只是当前body的有限检索命中，含真实字符坐标和是否为短摘录；回完整正文复演实际时间顺序、出发到达、人物到场与已知、物件持有人及原件/抄件/版本差别、专业量纲与结论所需前提。把同一对象的前后句放在一起比，不用“日期都对得上”概括代替。零命中、候选数、上游方案、覆盖字段或另一条高分都不证明事实一致；真实问题进入issues。检查已识别知识的人后面是否又从零作答、同一质询是否只是换人重复。不得因未建立的人物背景而按婚否/职业替作者补设定，也不得把本可并存的两句话编成矛盾。${signals.kind === 'long' ? '长篇按本书已确认视角、因果承接与自然阅读拍判断，不以比例或短段配额切稿。' : '短篇默认段长仍按已载入本轮合同；'}同一人物或动作不自动豁免多个阅读任务，先删重复再重组，不机械按句号切稿。${fictionReadingDisposition(signals.kind)}可另给craftReview:{artifactSha256:"${signals.artifactSha256}",findings:[{axis:"language或paragraphs",quote:"可选的当前真实引文",decision:"keep或issue",reason:"具体判断"}],paragraphDecisions:[]}。keep或可选观察的非当前引文会保留并标未核实，不因一条观察坏quote否定完整有效评分；它不能作改稿授权。低分返修须由主编重新核对当前正文，实际补丁仍严格匹配当前来源与SHA。不要用清单齐全或零命中冒称真人慢校或问题全解决。`;
}
function fictionReadingDisposition(kind) {
  return kind === 'article'
    ? ''
    : '对自我解释、审计口吻或换人重复同一质询，指出当前原句让人物试图取得什么、对手实际怎样回应，以及读者为何在此停顿；后场有用途不自动证明当场值得保留。发现实质阻力时，用现有issues的suggestion写明哪处应保留、压缩或重构及必要前因，acceptance写修后可从当前文本复验的变化，不只写“增强活人感/减少AI味”。若选择保留，用当前具体因果或人物反应说明，不靠读者画像、作者意图和高分代辩；不要只删限制词、堆动作或补另一段解释。前后场检查期待是否建立、兑现或因新选择改变，不设钩子次数、秒数或情绪配额。';
}

function validateScoredCraftReview(raw, { body, signals } = {}) {
  let report = raw;
  if (typeof raw === 'string')
    report = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
    );
  const c = report?.craftReview;
  if (!c || typeof c !== 'object' || Array.isArray(c))
    return { reported: false, evidenceVerified: false, modelOnly: true, humanReviewed: false };
  const same = c.artifactSha256 === signals.artifactSha256,
    mark = (f) => {
      if (!f || typeof f !== 'object' || Array.isArray(f))
        return { raw: f, evidenceVerified: false, evidenceScope: 'unverified_craft_observation' };
      const verified = same && typeof f.quote === 'string' && !!f.quote && body.includes(f.quote);
      return {
        ...f,
        evidenceVerified: verified,
        evidenceScope: verified ? 'current_body' : 'unverified_craft_observation',
        unapplied: true
      };
    };
  return {
    ...c,
    reported: true,
    evidenceVerified: same,
    findings: Array.isArray(c.findings) ? c.findings.slice(0, 100).map(mark) : [],
    paragraphDecisions: Array.isArray(c.paragraphDecisions)
      ? c.paragraphDecisions.slice(0, 500).map((d) => ({
          ...d,
          sourceIdsVerified:
            same && Array.isArray(d?.ids) && d.ids.every((id) => signals.candidateIds.includes(id)),
          unapplied: true
        }))
      : [],
    modelOnly: true,
    humanReviewed: false,
    feedbackResolutionClaimed: false
  };
}
module.exports = {
  freezeWritingSkills,
  selectWritingSkills,
  selectShortWorkbenchCraft,
  inspectWritingCraft,
  projectScoredCraftSignals,
  craftReviewInstruction,
  validateCraftReview,
  scoredCraftInstruction,
  validateScoredCraftReview,
  isLayoutOnlyInstruction,
  assertLayoutOnlyPatch,
  stripRevokedHistoricalQuotes
};
