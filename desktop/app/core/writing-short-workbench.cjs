'use strict';

const { chapterBody } = require('./writing-manuscript-view.cjs');
const { normalizeManuscriptPatch } = require('./writing-manuscript-patch.cjs');
const { requestShortFactLedger } = require('./writing-short-fact-ledger.cjs');
const { requestShortDraft } = require('./writing-short-draft.cjs');
const {
  sectionBudget,
  sectionHardBounds,
  bodyLengthIssue
} = require('./writing-short-body-budget.cjs');
const {
  requestShortAudit,
  reviewFailureMessage,
  LENGTH_CODES,
  BODY_SCOPE
} = require('./writing-short-audit.cjs');
const { countEffective, sha256, sourceOverlap } = require('./writing-validation.cjs');
const {
  buildComplianceDirectives,
  CRAFT_HARD_GATE_DIRECTIVE,
  STYLE_FINGERPRINT_RULE,
  scanFictionHardGates
} = require('./writing-compliance-rules.cjs');
const {
  buildTitleSkillsInstruction,
  normalizeTitleCandidates
} = require('./writing-title-skills.cjs');

const VERSION = 'reignix.short-workbench.v2';
const refreshLedger = (number, total) => number % 2 === 1 || number === total;
const selected = (run) => run.input?.kind === 'short' && run.input.shortWorkflowVersion === VERSION;
const digest = (value) => sha256(JSON.stringify(value));

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function referenceScope(reference) {
  const characters = Array.from(reference.trim());
  const excerpts =
    characters.length > 20000
      ? [characters.slice(0, 10000).join(''), characters.slice(-10000).join('')]
      : [characters.join('')];
  return {
    coverage: excerpts.length === 1 ? '全文' : '前后各 10,000 字符，中段未输入',
    totalCharacters: characters.length,
    excerpts
  };
}

// Keep the earlier excerpt contract for resumable tasks created before full-source reading.
function splitReference(text, limit = 16000) {
  const characters = Array.from(text.trim());
  const parts = [];
  let start = 0;
  while (start < characters.length) {
    let end = Math.min(start + limit, characters.length);
    if (end < characters.length) {
      const lastBreak = characters.slice(start, end).lastIndexOf('\n');
      if (lastBreak >= limit / 2) end = start + lastBreak + 1;
    }
    parts.push(characters.slice(start, end).join(''));
    start = end;
  }
  return parts;
}

function materialCues(evidence) {
  return (evidence?.materials || [])
    .filter((material) => material.usable)
    .slice(0, 4)
    .map((material) => ({
      sourceClaims: material.facts.slice(0, 2).map(({ statement }) => statement.slice(0, 160)),
      fictionalTransformations: material.fictionalTransformations
        .slice(0, 2)
        .map((item) => item.slice(0, 200))
    }));
}

function requiredText(value, label, maxLength = 30000) {
  if (typeof value !== 'string' || !value.trim())
    fail('WRITING_SHORT_RESPONSE', label + '缺少非空文本。');
  const text = value.trim();
  if (text.length > maxLength)
    fail(
      'WRITING_SHORT_RESPONSE',
      label + '最多 ' + maxLength + ' 字符，本次返回 ' + text.length + ' 字符。'
    );
  if (text.includes('\0')) fail('WRITING_SHORT_RESPONSE', label + '含有不可用的空字符。');
  return text;
}

function json(raw) {
  const text = requiredText(raw, '结构化材料').replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/iu, '$1');
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail('WRITING_SHORT_RESPONSE', '本步的结构化材料无法读取。');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('WRITING_SHORT_RESPONSE', '本步的结构化材料不是对象。');
  return value;
}

function textList(value, label, count, size) {
  if (!Array.isArray(value))
    fail('WRITING_SHORT_RESPONSE', label + '必须为字符串数组，没有内容时用 []。');
  if (value.length > count)
    fail(
      'WRITING_SHORT_RESPONSE',
      label + '最多 ' + count + ' 条，本次返回 ' + value.length + ' 条；请合并重复信息后完整重发。'
    );
  return value.map((item) => requiredText(item, label, size));
}

function parseProposal(raw) {
  const value = json(raw);
  return {
    premise: requiredText(value.premise, '核心冲突', 500),
    ending: requiredText(value.ending, '结局', 500),
    characters: textList(value.characters, '人物姓名和关系', 12, 160),
    foreshadows: textList(value.foreshadows, '伏笔计划', 12, 160)
  };
}

function parseOutline(raw, sectionCount) {
  const { sections } = json(raw);
  if (!Array.isArray(sections) || sections.length !== sectionCount)
    fail('WRITING_SHORT_RESPONSE', `本步需要完整的 ${sectionCount} 节提纲。`);
  return sections.map((row, i) => {
    if (row?.number !== i + 1)
      fail('WRITING_SHORT_RESPONSE', `提纲编号须从 1 至 ${sectionCount} 连续排列。`);
    const title = requiredText(row.title, '节名', 80);
    if (/[\r\n]/u.test(title)) fail('WRITING_SHORT_RESPONSE', '节名须为单行。');
    return {
      number: row.number,
      title,
      task: requiredText(row.task, '本节写作任务', 420),
      nextQuestion: i === sectionCount - 1 ? '' : requiredText(row.nextQuestion, '段末悬念', 140)
    };
  });
}

function parseLedger(raw) {
  const value = json(raw);
  return {
    facts: textList(value.facts, '当前事实', 28, 160),
    characters: textList(value.characters, '当前人物状态', 20, 160),
    foreshadows: textList(value.foreshadows, '当前伏笔状态', 20, 160)
  };
}

function parseAudit(raw, includeRepairScope, sectionCount, inferSections = false) {
  const value = json(raw);
  if (typeof value.passed !== 'boolean')
    fail('WRITING_SHORT_RESPONSE', '本步未给出明确的终审结论。');
  const issues = textList(value.issues, '终审问题', 28, 450);
  if (!value.passed && !issues.length) issues.push('模型标记有问题，未列出具体位置。');
  const localized = new Map();
  if (includeRepairScope && Array.isArray(value.localizedIssues)) {
    for (const item of value.localizedIssues.slice(0, 16)) {
      const issue = item?.issue,
        sections = item?.sections;
      if (
        Number.isInteger(issue) &&
        issue >= 1 &&
        issue <= value.issues.length &&
        Array.isArray(sections) &&
        sections.length >= 1 &&
        sections.length <= 4 &&
        sections.every(
          (number) => Number.isInteger(number) && number >= 1 && number <= sectionCount
        )
      )
        localized.set(issue, [...new Set(sections)]);
    }
  }
  if (includeRepairScope && inferSections && !localized.size) {
    for (let i = 0; i < issues.length && localized.size < 12; i++) {
      const found = [];
      for (const match of issues[i].matchAll(/第\s*(\d+)\s*[节章]/gu)) {
        const num = Number(match[1]);
        if (Number.isInteger(num) && num >= 1 && num <= sectionCount && !found.includes(num))
          found.push(num);
        if (found.length >= 4) break;
      }
      if (found.length) localized.set(i + 1, found);
    }
  }
  return {
    issues,
    localizedIssues: [...localized].map(([index, sections]) => ({
      index,
      issue: issues[index - 1],
      sections
    }))
  };
}

function applyContinuityRepair(raw, chapters, localizedIssues, frozenSources) {
  const patch = json(raw),
    allowed = new Map(localizedIssues.map(({ index, sections }) => [index, sections])),
    sources = chapters.map(({ number, text, sha256 }) => ({ chapter: number, text, sha256 }));
  if (
    sources.length !== frozenSources.length ||
    sources.some(
      (source, index) =>
        source.chapter !== index + 1 ||
        source.chapter !== frozenSources[index].number ||
        source.sha256 !== frozenSources[index].sha256 ||
        sha256(source.text) !== source.sha256
    )
  )
    fail('WRITING_SHORT_CHECKPOINT', '等待局部修订时章节已变化，未把补丁套用在其他版本。');
  if (
    Object.keys(patch).length !== 1 ||
    !Array.isArray(patch.replacements) ||
    patch.replacements.length < 1 ||
    patch.replacements.length > 16
  )
    fail('WRITING_SHORT_RESPONSE', '连贯性修订只接受至多十六处原句替换。');
  let editedCharacters = 0;
  for (const item of patch.replacements) {
    if (
      !allowed.get(item?.issue)?.includes(item.chapter) ||
      (Object.hasOwn(item, 'sourceSha256') &&
        item.sourceSha256 !== frozenSources[item.chapter - 1].sha256) ||
      typeof item.quote !== 'string' ||
      item.quote.length > 420 ||
      typeof item.replacement !== 'string' ||
      item.replacement.length > 420
    )
      fail('WRITING_SHORT_RESPONSE', '连贯性补丁超出本轮问题所指章节、原文版本或字数范围。');
    item.sourceSha256 = frozenSources[item.chapter - 1].sha256;
    editedCharacters += item.quote.length + item.replacement.length;
  }
  if (editedCharacters > 4200) fail('WRITING_SHORT_RESPONSE', '连贯性补丁改动范围过大，保留原稿。');
  let revisions;
  try {
    revisions = normalizeManuscriptPatch(patch, {
      sources,
      allowedChapters: [...new Set(localizedIssues.flatMap(({ sections }) => sections))]
    }).normalized.revisions;
  } catch (error) {
    if (!['WRITING_REVIEW', 'WRITING_REVISION_SCOPE'].includes(error.code)) throw error;
    fail('WRITING_SHORT_RESPONSE', error.message);
  }
  return {
    patch,
    chapters: chapters.map((chapter) => {
      const revision = revisions.find((item) => item.chapter === chapter.number);
      return revision
        ? {
            ...chapter,
            text: revision.text,
            sha256: sha256(revision.text),
            characters: countEffective(revision.text)
          }
        : chapter;
    })
  };
}

function parsePackaging(raw) {
  const value = json(raw),
    title = requiredText(value.title, '标题', 160);
  if (/[\r\n]/u.test(title)) fail('WRITING_SHORT_RESPONSE', '标题须为单行。');
  const titleCandidates = Array.isArray(value.titleCandidates)
    ? normalizeTitleCandidates(value.titleCandidates, title)
    : null;
  return {
    title,
    guide: requiredText(value.guide, '导语', 1200),
    description: value.description ? requiredText(value.description, '简介', 500) : '',
    ...(titleCandidates?.length ? { titleCandidates } : {})
  };
}

function softAuditFailure(error) {
  const code = error.code || '';
  return (
    code === 'WRITING_SHORT_RESPONSE' ||
    /^CREDIT_MODEL_(?:PENDING|UNAVAILABLE|REJECTED|RECEIPT)$/.test(code) ||
    (['provider', 'context'].includes(error.category) &&
      !/CHANG|MISMATCH|CANCEL|ABORT|STOP|STALE|LOCAL|SAVE|SQLITE|FINGERPRINT/u.test(code))
  );
}

function parseDraft(raw) {
  const text = requiredText(raw, '本节正文');
  if (text.startsWith('```') || /^[{\[]\s*"/u.test(text))
    fail('WRITING_SHORT_RESPONSE', '本节应返回正文，收到的却是代码或结构化数据。');
  return requiredText(
    text
      .replace(
        /^(?:#{1,6}\s*)?第[零〇一二两三四五六七八九十百\d]+[章节](?:[ \t：:、.．—-][^\n]*)?\r?\n+/u,
        ''
      )
      .replace(/\n+全文完\s*$/u, ''),
    '本节正文'
  );
}

async function runShortWorkbench(service, run, signal) {
  if (!selected(run)) fail('WRITING_SHORT_WORKBENCH', '这项任务没有选用当前短篇工作流。');
  const chief = run.editors.find((seat) => seat.role === 'chief') || run.editors[0];
  if (!chief) fail('WRITING_SHORT_WORKBENCH', '没有可用的短篇执笔模型。');
  const continuityRepair = run.shortContinuityRepair === true;
  const budget = run.input.bodyBudget;
  const sectionCount = budget?.sectionCount ?? 8;
  const planningBudget = budget ? { bodyBudget: budget } : {};
  const identity = () =>
    digest({
      input: run.input,
      ...(continuityRepair ? { continuityRepair: true } : {}),
      ...(run.shortStoryEvidence ? { storyEvidence: true } : {}),
      ...(run.shortFullReference ? { fullReference: true } : {}),
      ...(run.skills?.version ? { craft: run.skills.version } : {}),
      editor: run.shortOriginalWriter?.seat || chief,
      fingerprint:
        run.shortOriginalWriter?.fingerprint ||
        run.providerFingerprints?.[chief.providerId] ||
        null,
      baseline: run.baseline?.documentHash || null,
      research: run.researchState?.evidenceSha256 || null
    });
  const binding = identity(),
    marketTopic = run.input.marketTopic,
    selectedTopic = run.input.selectedTopic || null,
    topicExecutionCard = marketTopic?.executionCard || selectedTopic?.executionCard || null,
    complianceBlock =
      '\n' +
      buildComplianceDirectives({
        kind: 'short',
        spiritualKernel: run.input.spiritualKernel || marketTopic?.spiritualKernel || '',
        styleReference: Boolean(run.input.styleReferenceMode && run.input.reference?.content),
        categories: run.input.categories || marketTopic?.categories || [],
        tags: run.input.tags || marketTopic?.tags || [],
        prefs: run.input.prefs || []
      }),
    referenceText = run.input.reference?.content || '',
    state = (run.shortWorkbench ||= { version: VERSION, binding, checkpoints: {} }),
    artifacts = service.artifacts(run),
    revision = run.shortRevisionPending,
    canRepair = continuityRepair || Boolean(revision);
  const chosen = marketTopic || (run.shortStoryEvidence ? selectedTopic : null);
  let reference, reader, author, proposal;

  function checkSource() {
    if (signal.aborted || service.closed) fail('WRITING_CANCELLED', '已停止本次短篇创作。');
    if (state.version !== VERSION || state.binding !== binding || identity() !== binding)
      fail('WRITING_SHORT_SOURCE_CHANGED', '短篇输入或模型连接已变化，已有材料已保留。');
    if (
      run.baseline?.documentHash &&
      service.store?._get(run.projectId).documentHashes.novel !== run.baseline.documentHash
    )
      fail('WRITING_DOCUMENT_CHANGED', '当前作品正文已有编辑，已保留原有短篇材料。');
  }

  function checkConnection(seat = chief) {
    const expected = run.providerFingerprints?.[seat.providerId],
      assistant = service.assistant;
    if (!expected || !assistant?.connectionFingerprint) return;
    const provider = assistant.provider(seat.providerId);
    if (assistant.connectionFingerprint(provider, assistant.secret(provider)) !== expected)
      fail('PROVIDER_CHANGED', '本轮的模型连接已变化，原稿保留，请新建任务继续。');
  }

  async function checkpoint(key, step, label, context, produce, extra = {}) {
    checkSource();
    if (revision) key = `revision-${revision.id}-${key}`;
    const contextSha256 = digest(context),
      knownId = state.checkpoints[key],
      saved = artifacts.find((artifact) => artifact.shortWorkbenchKey === key);
    if (
      (knownId && knownId !== saved?.id) ||
      (saved &&
        (saved.stepId !== step ||
          saved.runId !== run.id ||
          saved.projectId !== run.projectId ||
          saved.shortWorkbenchBinding !== binding ||
          saved.shortWorkbenchContextSha256 !== contextSha256 ||
          saved.interrupted ||
          saved.incomplete ||
          typeof saved.content !== 'string' ||
          saved.sha256 !== sha256(saved.content)))
    )
      fail('WRITING_SHORT_CHECKPOINT', '已保存的短篇材料校验失败，当前正文已保留。');
    let artifact = saved;
    if (!artifact) {
      const content = await produce();
      checkSource();
      artifact = service.add(run, step, label, content, {
        ...extra,
        ...(run.shortOriginalWriter
          ? { writerProviderId: chief.providerId, writerModel: chief.model }
          : {}),
        shortWorkbenchKey: key,
        shortWorkbenchBinding: binding,
        shortWorkbenchContextSha256: contextSha256
      });
    }
    state.checkpoints[key] = artifact.id;
    return artifact;
  }

  async function request(step, prompt, context, maxOutputTokens, extraOptions = {}) {
    checkSource();
    checkConnection();
    const response = await service.model(run, chief, prompt, context, signal, {
      stage: step,
      maxOutputTokens,
      ...extraOptions,
      ...(step === 'short_state'
        ? {
            captureCompleteResponse: async (content) => {
              service.add(run, 'short_state_response', '事实账模型原始响应（待校验）', content, {
                adoptable: false,
                modelReviewed: false
              });
            }
          }
        : {})
    });
    checkSource();
    checkConnection();
    return response;
  }

  async function stage(step, label, prompt, context, maxOutputTokens, parse) {
    const artifact = await checkpoint(step, step, label, context, async () => {
      service.phase(run, step, label);
      const raw = await request(step, prompt, context, maxOutputTokens);
      if (!parse) return requiredText(raw, label);
      try {
        return JSON.stringify(parse(raw), null, 2);
      } catch (error) {
        if (error.code === 'WRITING_SHORT_RESPONSE' && typeof raw === 'string' && raw.length) {
          service.add(run, 'short_stage_response', label + ' · 未通过校验的模型返回', raw, {
            adoptable: false,
            modelReviewed: false,
            validationError: error.message
          });
          const retryRaw = await request(
            step,
            prompt +
              `\n【格式纠偏（唯一一次重试）】上一次返回的 JSON 未通过字段校验，原因：${error.message}。请保留原有创意、人物与情节，只修补缺失或超限字段，返回完整合法 JSON。`,
            { ...context, previousInvalidResponse: raw.slice(0, 6000) },
            maxOutputTokens
          );
          try {
            return JSON.stringify(parse(retryRaw), null, 2);
          } catch (retryError) {
            if (
              retryError.code === 'WRITING_SHORT_RESPONSE' &&
              typeof retryRaw === 'string' &&
              retryRaw.length
            ) {
              service.add(run, 'short_stage_response', label + ' · 纠偏后仍未通过校验', retryRaw, {
                adoptable: false,
                modelReviewed: false,
                validationError: retryError.message
              });
            }
            throw retryError;
          }
        }
        throw error;
      }
    });
    service.done(run, step, artifact);
    return artifact.content;
  }

  async function readReference() {
    const styleNote = run.input.styleReferenceMode ? STYLE_FINGERPRINT_RULE + '\n' : '';
    const prompt =
      styleNote +
      '拆解输入参考文的题材类型、叙述视角、行文语感、开头承诺、冲突升级、阅读节奏、反转与情绪回报。只提取可以迁移的风格指纹与写作机制，严禁复刻原样文人物关系与具体桥段。根据实际输入注明覆盖范围。不要复述全文，输出 700–1,200 字的拆书与风格简报。';
    if (!run.shortFullReference || Array.from(referenceText.trim()).length <= 20000)
      return stage(
        'reference',
        '拆书与取材',
        prompt,
        { reference: referenceScope(referenceText) },
        8000
      );
    const parts = splitReference(referenceText);
    const notes = [];
    for (const [index, part] of parts.entries()) {
      const label = '阅读对标文第 ' + (index + 1) + ' / ' + parts.length + ' 段';
      const context = { partNumber: index + 1, partCount: parts.length, sourcePassage: part };
      const artifact = await checkpoint(
        'reference-part-' + (index + 1),
        'reference',
        label,
        context,
        async () => {
          service.phase(run, 'reference', label);
          return requiredText(
            await request(
              'reference',
              '这是完整来源依次切出的一个连续片段。把片段当作参考作品阅读。只写本段实际出现的人物选择、对手回应、即时后果及未兑现的期待，指出它们如何衔接。只用自己的话，300—600字。片段外的情节留待汇总。',
              context,
              4000
            ),
            label
          );
        },
        { adoptable: false }
      );
      notes.push({ partNumber: index + 1, reading: artifact.content });
    }
    return stage(
      'reference',
      '拆书与取材',
      prompt +
        ' 按顺序综合每段的阅读记录，交代中段的转折和结尾如何回应开篇。区分可借的关系功能和新作必须独立设计的具体装置、事件与措辞。',
      { coverage: '全文分段阅读', totalParts: parts.length, notes },
      8000
    );
  }

  function loadMaterials() {
    const material = (key) => {
      const artifact = service.artifact(run, state.checkpoints[key]);
      if (
        artifact.sha256 !== sha256(artifact.content) ||
        artifact.shortWorkbenchBinding !== binding ||
        artifact.shortWorkbenchKey !== key ||
        artifact.projectId !== run.projectId ||
        artifact.runId !== run.id ||
        artifact.interrupted ||
        artifact.incomplete
      )
        fail('WRITING_SHORT_CHECKPOINT', '原稿的创作材料校验失败，已保留当前候选。');
      return artifact.content;
    };
    proposal = JSON.parse(material('proposal'));
    reference = material('reference');
  }

  checkSource();
  if (run.shortReviewRetry)
    return retryShortAuditOnly(service, run, {
      checkSource,
      checkConnection,
      audit,
      loadMaterials
    });
  if (revision) {
    verifyShortRevision(service, run, revision);
    loadMaterials();
    return deliver();
  }
  if (run.chapters.length > sectionCount)
    fail('WRITING_SHORT_CHECKPOINT', '短篇已保存章节数超出本轮约定范围。');

  const researchCues = materialCues(run.researchEvidence);
  reference = marketTopic
    ? await stage(
        'reference',
        '选定方案与阿探调研交接',
        '读完用户选定的故事、展开理由、执行卡、所引条目和阿探本批补充榜单与热点。保留主角选择、冲突升级与结局，说明可借哪种读者期待、热点如何转化成原创细节。区分作品设定、实际榜单观察、作者推断。缺少的渠道按实际资料说明。整理成供执笔使用的创作简报。' +
          complianceBlock,
        { selectedTopic: marketTopic },
        8000
      )
    : selectedTopic && !referenceText
      ? await stage(
          'reference',
          '选定选题与取材简报',
          '读完用户选定的完整故事种子与五维执行卡，梳理本作核心矛盾、人物关系与私心账本、多重反转齿轮与物证时间线，结合分类标签和精神内核整理成供执笔使用的创作简报。' +
            complianceBlock,
          { selectedTopic },
          8000
        )
      : await readReference();
  reader = await stage(
    'reader',
    '典型读者',
    (marketTopic ? '根据选定故事与阿探市场简报' : '根据拆书材料') +
      '和作者要求构建这篇中文短篇的典型读者。给出阅读期待、共情点、弃读点以及正文要兑现的承诺。以一张可用于创作的简洁读者卡交付。',
    { referenceDigest: reference.slice(0, 2500) },
    8000
  );
  author = await stage(
    'author',
    '典型作者与写作声音',
    '根据读者、参考机制和作者要求，为原创短篇设定实用写作声音。明确叙述视角、不同人物的用词与停顿、同一动作及反应怎样自然分段、人物如何在场反应、冲突推进和文风边界。以自然中文交付一张写作卡。不要要求逐字引用参考，也不要写成小说正文。',
    { referenceDigest: reference.slice(0, 2500), reader: reader.slice(0, 1800) },
    12000
  );
  proposal = JSON.parse(
    await stage(
      'proposal',
      '原创选题与方案',
      (marketTopic || selectedTopic
        ? '以用户已经选定的完整故事与执行卡为准，落实其中的人物、开场、关键选择、反转和结局，结合市场风向与参考风格（如有）细化写法，保留原选题的故事身份与反同质化微创新。'
        : '把参考的风格指纹与写作机制转成独立原创故事。重新设计人物关系、核心矛盾和因果路径，所有题材与现实素材要求依作者输入。') +
        complianceBlock +
        '联网线索只用于启发虚构处境，来源说法不能作为已核实事实。给出核心冲突、结局、人物姓名和关系及主要伏笔预计落点。premise 和 ending 各以约150到300个字符写清楚，各最多500个字符。characters 和 foreshadows 都写成字符串数组，每组最多12条，每条最多160个字符。值内的对白用中文引号，保留合法 JSON 转义，不加 Markdown 或解释。只输出 JSON 对象 {"premise":"…","ending":"…","characters":["姓名｜关系和动机"],"foreshadows":["线索｜埋设和回收时点"]}。',
      {
        requiresJson: true,
        ...(marketTopic
          ? {
              chosenTitle: marketTopic.title,
              chosenStory: marketTopic.seed,
              rationale: marketTopic.rationale
            }
          : selectedTopic
            ? { chosenTitle: selectedTopic.title, chosenStory: selectedTopic.seed }
            : {}),
        ...(topicExecutionCard ? { executionCard: topicExecutionCard } : {}),
        referenceDigest: reference.slice(0, 2500),
        reader: reader.slice(0, 1800),
        author: author.slice(0, 1800),
        ...(researchCues.length ? { researchCues } : {}),
        ...planningBudget
      },
      8000,
      parseProposal
    )
  );
  const sections = JSON.parse(
    await stage(
      'outline',
      budget ? `${sectionCount} 节提纲` : '八节提纲',
      `把原创方案拆成 ${sectionCount} 节连续的因果链。每节写清人物行动、对手回应、实际后果和下一节自然延续的悬念，按剧情轻重分配篇幅。沿用作者的题材与结局，逐节写清谁在什么处境下作了什么选择，怎样改变下一节的局面。安排关键转折和兑现，收尾给出能看得见的后果。已有的交接或发现不用重新演一遍。task 写清事件先后、人物到此知道什么、悬而未决的代价。需要倒叙或并行时区分事件顺序与揭示顺序。每节 title 单行、最多80字符，task 最多420字符，nextQuestion 最多140字符，仅末节可为空。对白用中文引号，不加 Markdown 或解释。只输出 JSON 对象 {"sections":[{"number":1,"title":"…","task":"…","nextQuestion":"…"}]}，从 1 到 ${sectionCount} 全部列出。` +
        complianceBlock,
      {
        requiresJson: true,
        proposal,
        ...(marketTopic
          ? { chosenStory: marketTopic.seed }
          : selectedTopic
            ? { chosenStory: selectedTopic.seed }
            : {}),
        ...(topicExecutionCard ? { executionCard: topicExecutionCard } : {}),
        author: author.slice(0, 1800),
        ...planningBudget
      },
      budget ? Math.max(8000, sectionCount * 800) : 8000,
      (raw) => ({ sections: parseOutline(raw, sectionCount) })
    )
  ).sections;
  run.outline = sections;

  let ledger = { characters: [], facts: [], foreshadows: [] },
    lastDraft;
  for (const row of sections) {
    const number = row.number,
      previous = run.chapters[number - 2],
      previousUnrecorded =
        continuityRepair && previous && !refreshLedger(previous.number, sectionCount),
      allocation = budget ? sectionBudget(budget, run.chapters, number) : null,
      context = {
        section: row,
        sectionCount,
        ...(allocation ? { bodyBudget: budget, sectionBudget: allocation } : {}),
        proposal,
        reader: reader.slice(0, 1200),
        author: author.slice(0, 1500),
        ...(previousUnrecorded
          ? { previousSection: { number: previous.number, text: previous.text } }
          : { previousTail: previous?.text.slice(-200) || '' }),
        previousQuestion: sections[number - 2]?.nextQuestion || '',
        continuity: ledger
      };
    lastDraft = await checkpoint(
      'draft-' + number,
      'draft',
      '第 ' + number + ' 节正文',
      context,
      async () => {
        if (run.chapters[number - 1])
          fail('WRITING_SHORT_CHECKPOINT', '本节正文存在但没有对应的已保存来源。');
        service.phase(run, 'draft', '正在创作第 ' + number + ' / ' + sectionCount + ' 节');
        const prompt =
          (allocation
            ? `只写当前一节中文小说正文。本节瞄准 ${allocation.aim} 字，严格控制在 ${allocation.minimum}—${allocation.maximum} 字内；这是本节的任务。全篇正文共 ${sectionCount} 节，目标 ${budget.target} 字，已写 ${allocation.saved} 字。严禁提前抢写下一节剧情，写完本节 section.task 核心戏份、引出 section.nextQuestion 悬念后立刻停笔！`
            : '只写当前一节中文小说正文，目标 1,100–1,400 字。严禁提前抢写下一节剧情，写完本节任务后立刻停笔。') +
          '接续上一节末尾，遵守人物姓名、前情和伏笔。让动作和对白落在具体现场，结尾兑现本节任务。直接输出正文，不附章标题、解说、分析、Markdown 代码围栏或全文完。' +
          '\n' +
          CRAFT_HARD_GATE_DIRECTIVE +
          (continuityRepair
            ? '先看 continuity、previousSection 或 previousTail，接住上节结束时人物的位置、知情和物件状态。若提纲中的事件已经发生，写它带来的新后果，别换一套措辞重演。人物只能依当时所知行动。'
            : '');
        const draft = await requestShortDraft({
          request,
          prompt,
          context,
          parse: parseDraft,
          splitRequired: state.splitDrafts?.includes(number),
          markSplit: async () => {
            state.splitDrafts = [...new Set([...(state.splitDrafts || []), number])];
            service.write(run);
          },
          part: async (segment, partContext, produce) => {
            const artifact = await checkpoint(
              'draft-' + number + '-part-' + segment,
              'draft_segment',
              '第 ' + number + ' 节第 ' + segment + '/2 段已保存正文',
              partContext,
              produce,
              { adoptable: false, modelReviewed: false, draftSegment: true }
            );
            return artifact.content;
          }
        });
        if (!allocation) return draft;
        const inRange = (text) => {
          const count = countEffective(text);
          return count >= allocation.minimum && count <= allocation.maximum;
        };
        const inHardRange = (text) => {
          const count = countEffective(text);
          const { hardMinimum, hardMaximum } = sectionHardBounds(budget, allocation, number);
          return count >= hardMinimum && count <= hardMaximum;
        };
        if (inRange(draft)) return draft;
        const draftCount = countEffective(draft);
        const adjustGuidance =
          draftCount > allocation.maximum
            ? ` 已测得草稿 ${draftCount} 字，超出本节上限 ${allocation.maximum} 字。请删去抢写下一节剧情或拖沓重复的段落，只保留本节 section.task 核心戏份并精准停在 section.nextQuestion 悬念处，把全节字数严格压缩至 ${allocation.minimum}—${allocation.maximum} 字（瞄准 ${allocation.aim} 字），保留原文声线与自然段落，返回完整替换正文。`
            : ` 已测得草稿 ${draftCount} 字，低于本节下限 ${allocation.minimum} 字。请保留已有事件与结尾承接，补写当场动作、对话交锋与实际后果，把全节扩充至 ${allocation.minimum}—${allocation.maximum} 字（瞄准 ${allocation.aim} 字），保留原文声线与自然段落，返回完整替换正文。`;
        const corrected = parseDraft(
          await request(
            'draft',
            prompt + adjustGuidance,
            { ...context, sectionDraft: draft },
            16000
          )
        );
        if (inRange(corrected)) return corrected;
        const feasible = [corrected, draft].filter(inHardRange);
        if (feasible.length) {
          feasible.sort(
            (a, b) =>
              Math.abs(countEffective(a) - allocation.aim) -
              Math.abs(countEffective(b) - allocation.aim)
          );
          return feasible[0];
        }
        const count = countEffective(corrected);
        service.add(run, 'short_draft_length_candidate', `第 ${number} 节篇幅待修稿`, corrected, {
          adoptable: false,
          modelReviewed: false,
          chapterNumber: number
        });
        fail(
          'WRITING_SHORT_RESPONSE',
          `第 ${number} 节修订后实测 ${count} 字，要求 ${allocation.minimum}—${allocation.maximum} 字。本节候选已留存；前 ${number - 1} 节已保存，可从本节重试。`
        );
      }
    );
    const entry = {
        number,
        title: row.title,
        text: lastDraft.content,
        artifactId: lastDraft.id,
        sha256: lastDraft.sha256,
        characters: countEffective(lastDraft.content)
      },
      recorded = run.chapters[number - 1];
    if (recorded) {
      if (
        recorded.number !== entry.number ||
        recorded.title !== entry.title ||
        recorded.artifactId !== entry.artifactId ||
        recorded.sha256 !== entry.sha256 ||
        recorded.text !== entry.text
      )
        fail('WRITING_SHORT_CHECKPOINT', '章节正文与其已保存来源不一致，当前正文已保留。');
    } else {
      run.chapters.push(entry);
      service.write(run);
    }

    if (refreshLedger(number, sectionCount)) {
      const batchStart = Math.max(0, number - (number % 2 === 0 || number === 1 ? 1 : 2));
      const factContext = {
        requiresJson: true,
        previousLedger: ledger,
        proposal,
        recentSections: run.chapters
          .slice(batchStart, number)
          .map(({ number, text }) => ({ number, text }))
      };
      const artifact = await checkpoint(
        'short_state-' + number,
        'short_state',
        '第 ' + number + ' 节后事实账',
        factContext,
        async () => {
          const prompt =
            '从已完成正文更新紧凑事实账。关键道具记下外形、最后谁在何处持有和交接动作；证据记下来源、能证明什么、哪些人亲眼见过或听谁告知。标明相邻章节已经发生的动作、到期会失去什么、伏笔是否兑现。正文互相矛盾时保留冲突的章节与原说法，不替人物补造经历或用计划覆盖原文。只输出 JSON 对象 {"facts":["…"],"characters":["…"],"foreshadows":["…"]}，每组不超过 12 条、每条不超过 100 字。';
          const nextLedger = await requestShortFactLedger({
            request,
            context: factContext,
            parse: parseLedger,
            prompt
          });
          return JSON.stringify(nextLedger, null, 2);
        }
      );
      ledger = JSON.parse(artifact.content);
      service.write(run);
    }
  }
  service.done(run, 'draft', lastDraft);
  return deliver();

  function manuscript(chapters) {
    const body = chapterBody(chapters, 'short', run.input);
    return {
      chapters,
      body,
      bodySha256: sha256(body),
      bodyText: chapters.map((chapter) => chapter.text).join('\n\n')
    };
  }

  async function audit(candidate, previousReview = null, firstReview = null, retry = null) {
    const { chapters: candidateChapters = run.chapters, body, bodySha256, bodyText } = candidate,
      bodyCharacters = countEffective(bodyText),
      hardGateReport = scanFictionHardGates(candidateChapters, run.input),
      step = previousReview ? 'short_continuity_review' : 'review',
      label = previousReview ? '连贯性修订后全文复核' : '完整正文终审',
      auditContext = {
        requiresJson: true,
        body,
        artifactSha256: bodySha256,
        bodyCharacters,
        hardGateStats: hardGateReport.stats,
        proposal,
        ...(chosen ? { chosenTitle: chosen.title, chosenStory: chosen.seed } : {}),
        referenceDigest: reference.slice(0, 1800),
        ...(revision
          ? {
              authorRevision: revision.instruction,
              previousCandidateReviewIssues: revision.issues
            }
          : {}),
        ...(previousReview
          ? {
              originalBodySha256: previousReview.artifactSha256,
              originalIssues: previousReview.issues
            }
          : {}),
        ...(firstReview
          ? { firstBodySha256: firstReview.artifactSha256, firstIssues: firstReview.issues }
          : {})
      };
    const conduct = async () => {
      service.phase(
        run,
        'review',
        previousReview ? '正在全文复核连贯性修订' : `正在终审 ${sectionCount} 节完整正文`
      );
      const issues = [];
      let localizedIssues = [];
      const lengthIssue = bodyLengthIssue(run.input, bodyCharacters);
      if (lengthIssue) issues.push(lengthIssue);
      if (sourceOverlap(referenceText, bodyText, { minimum: 15, limit: 1 }).length)
        issues.push('正文与保存的参考文有连续 15 字以上的相同片段，请核对具体用句。');
      if (hardGateReport.hardIssues.length) {
        const baseOffset = issues.length;
        issues.push(...hardGateReport.hardIssues);
        if (canRepair) {
          for (const item of hardGateReport.localizedIssues) {
            localizedIssues.push({
              index: item.index + baseOffset,
              issue: item.issue,
              sections: item.sections
            });
          }
        }
      }
      let status, errorCode;
      const deputyNotes = [];
      const deputies = run.input.subEditorEnabled
        ? run.editors.filter((seat) => seat.role === 'deputy')
        : [];
      if (
        run.input.subEditorEnabled &&
        (!deputies.length || deputies.length !== run.input.subEditorCount)
      )
        fail('WRITING_EDITORS', '本轮独立审读席位与已保存的选择不一致。原稿保留。');
      const scopeSha256 = digest({
        step,
        auditContext,
        binding,
        editors: run.editors,
        fingerprints: run.providerFingerprints
      });
      // A previous reviewer can be reused only from the intact report for this exact scope.
      const reusedChief =
        deputies.length > 0 &&
        retry?.report?.scopeSha256 === scopeSha256 &&
        retry.report.chiefPassed === true &&
        retry.report.status === 'unavailable';
      let chiefPassed = false;
      try {
        const raw = reusedChief
          ? null
          : await requestShortAudit({
              reduced: retry?.reduced,
              request,
              step,
              prompt:
                '通读完整正文。核对前后因果、人物行为和知情、人物塑造四大红线（防人设崩塌/防反派降智/防主角被动/防配角工具人）、2026 内容安全红线（禁美化作恶/煽动代际仇恨或群体对立/拟制亲属禁忌/私刑复仇/犯罪教学/金手指凌驾司法/迷信灵验）、段落是否读得清人物和动作（多句连写本身无错，勿把连贯的反应拆成清单）、生命度与母语词配、去AI评价腔及伏笔回收。只报告实质问题，注明所在节和可核对的原因。只输出 JSON 对象 {"passed":true或false,"issues":["…"]}，无需给分或重写。' +
                (previousReview
                  ? '这是修改后的完整新稿。逐条核对原来的问题是否真正解决，同时排查新冲突。凡未解决、无法核实或新增的实质问题都列进 issues。只有全都核实解决且无新问题时才返回 passed=true。'
                  : '') +
                (revision
                  ? '这是作者要求检查并修正的现有完整候选稿。按 authorRevision 指定的范围和目标核对，包括作者点名的开场、节奏、口语或具体情节。逐条核查 previousCandidateReviewIssues 中相关问题，确实存在的须带位置和依据重新列出。若作者只指定局部，保留范围以外的文字。'
                  : '') +
                (canRepair
                  ? '逐一回看相邻节尾和节首是否重演，物件交出去后是否又在原主手里，凭证的来历和证明力，叙述视角何时获知信息，以及截止时间失守会怎样。核对时间、许可、数量、地点与原文。issues 最多 20 条，每条不超过 400 字。可局部修订的问题在 localizedIssues 列出，例如 [{"issue":1,"sections":[2,3]}]。issue 从 1 编号，sections 为直接相关的 1 至 4 节。不清楚如何从正文核实或需要全面重写的问题只列在 issues。'
                  : ''),
              context: auditContext
            });
        const parsed = reusedChief
          ? { issues: [], localizedIssues: [] }
          : parseAudit(raw, canRepair, sectionCount);
        chiefPassed = parsed.issues.length === 0;
        const issueOffset = issues.length;
        issues.push(...parsed.issues);
        localizedIssues.push(
          ...parsed.localizedIssues.map((item) => ({
            ...item,
            index: item.index + issueOffset
          }))
        );
        for (const [depIndex, deputy] of deputies.entries()) {
          try {
            checkSource();
            checkConnection(deputy);
            const depRaw = await service.model(
              run,
              deputy,
              `你是本稿的副编 ${depIndex + 1}（独立审读）。通读完整正文，重点挑刺因果漏洞、人设一致性、节奏拖沓、AI 腔评价句、分号/破折号及合规红线。只输出 JSON 对象 {"passed":true或false,"issues":["副编${depIndex + 1}｜具体位置与问题"]}。` +
                BODY_SCOPE,
              auditContext,
              signal,
              { stage: step + '_deputy_' + (depIndex + 1), maxOutputTokens: 4000 }
            );
            checkSource();
            checkConnection(deputy);
            const depParsed = parseAudit(depRaw, canRepair, sectionCount, true);
            const depOffset = issues.length;
            for (const depIssue of depParsed.issues) {
              issues.push(
                depIssue.startsWith('副编') ? depIssue : `副编 ${depIndex + 1}审读：${depIssue}`
              );
            }
            if (canRepair) {
              for (const item of depParsed.localizedIssues) {
                if (localizedIssues.length >= 16) break;
                localizedIssues.push({
                  ...item,
                  index: item.index + depOffset
                });
              }
            }
          } catch (depError) {
            checkSource();
            checkConnection(deputy);
            if (!softAuditFailure(depError)) throw depError;
            deputyNotes.push(
              `副编 ${depIndex + 1}（${deputy.model || deputy.displayName || '独立席'}）本次暂时不可用（${depError.code || 'UNAVAILABLE'}），已保留主审与硬门结论。`
            );
          }
        }
        const missingIndependentReview =
          deputies.length > 0 && deputyNotes.length === deputies.length;
        status = issues.length ? 'issues' : missingIndependentReview ? 'unavailable' : 'passed';
        if (status === 'unavailable') {
          errorCode = 'WRITING_DEPUTY_UNAVAILABLE';
          issues.push('已启用副编，但尚无有效的独立审读结论。可保留正文，仅补审缺席的副编。');
        }
      } catch (error) {
        checkSource();
        checkConnection();
        if (!softAuditFailure(error)) throw error;
        errorCode = error.code || 'REVIEW_UNAVAILABLE';
        issues.push(reviewFailureMessage(error));
        status = 'unavailable';
      }
      return JSON.stringify(
        {
          status,
          issues,
          hardGateStats: hardGateReport.stats,
          ...(deputies.length
            ? { scopeSha256, chiefPassed, reusedChief, deputyCount: deputies.length }
            : {}),
          ...(deputyNotes.length ? { deputyNotes } : {}),
          ...(errorCode ? { errorCode } : {}),
          artifactSha256: bodySha256,
          ...(localizedIssues.length ? { localizedIssues } : {})
        },
        null,
        2
      );
    };
    if (retry) return JSON.parse(await conduct());
    return checkpoint(firstReview ? step + '-2' : step, step, label, auditContext, conduct);
  }

  async function repairCandidate(chapters, current, reviewed, firstReview = null) {
    if (current.bodySha256 !== reviewed.artifactSha256)
      fail('WRITING_SHORT_CHECKPOINT', '修订所据全文与被审稿版本不一致。');
    const step = 'short_continuity_repair',
      repairContext = {
        requiresJson: true,
        body: current.body,
        artifactSha256: current.bodySha256,
        localizedIssues: reviewed.localizedIssues,
        ...(revision ? { authorRevision: revision.instruction } : {}),
        sourceChapters: chapters.map(({ number, sha256 }) => ({ number, sha256 }))
      },
      attempt = await checkpoint(
        firstReview ? step + '-2' : step,
        step,
        '连贯性原句修订尝试',
        repairContext,
        async () => {
          service.phase(run, 'review', '正在尝试修订定位到的连贯性问题');
          try {
            const raw = await request(
              step,
              BODY_SCOPE +
                (revision
                  ? '\n遵守 authorRevision 明确范围和表达要求，保留作者未要求重写的人物、事实、设定与结局。'
                  : '') +
                '\n只修本轮已定位的正文问题。旧意见如果只要求补导语、标题等包装，不为它提交替换。先核对相关章节首次事实、物件交接、证据实际来源和视角人物何时知情；改掉矛盾的那一处，再回看前因与后果。不能凭空补出关键凭证、人证或见闻。保留情节和人物声线。issue 填本轮问题的 index，chapter 只选该问题列出的节；quote 逐字摘自当前节且全节唯一，含标点换行。每条原句及替换最多 420 字，至多 16 处，只返回 JSON {"replacements":[{"issue":1,"chapter":2,"quote":"逐字原句","replacement":"替换后句子"}]}。',
              repairContext,
              16000
            );
            const { patch } = applyContinuityRepair(
              raw,
              chapters,
              reviewed.localizedIssues,
              repairContext.sourceChapters
            );
            return JSON.stringify({ status: 'proposed', patch }, null, 2);
          } catch (error) {
            checkSource();
            checkConnection();
            if (!softAuditFailure(error)) throw error;
            return JSON.stringify({ status: 'unavailable', code: error.code });
          }
        }
      ),
      outcome = JSON.parse(attempt.content);
    if (outcome.status !== 'proposed') return null;
    const proposed = applyContinuityRepair(
      JSON.stringify(outcome.patch),
      chapters,
      reviewed.localizedIssues,
      repairContext.sourceChapters
    ).chapters;
    const candidate = manuscript(proposed);
    const recheck = await audit(candidate, reviewed, firstReview);
    return { chapters: proposed, candidate, recheck, recheckResult: JSON.parse(recheck.content) };
  }

  async function deliver() {
    let finalChapters = run.chapters,
      finalManuscript = manuscript(finalChapters),
      auditArtifact = await audit(finalManuscript),
      review = JSON.parse(auditArtifact.content);
    let lastRepair;
    if (canRepair && review.status === 'issues' && review.localizedIssues?.length) {
      let repairStatus = 'retained_original';
      let repaired = await repairCandidate(finalChapters, finalManuscript, review);
      lastRepair = repaired;
      if (
        repaired?.recheckResult.status === 'issues' &&
        repaired.recheckResult.localizedIssues?.length
      )
        repaired = await repairCandidate(
          repaired.chapters,
          repaired.candidate,
          repaired.recheckResult,
          review
        );
      if (repaired) {
        const { chapters, candidate, recheck, recheckResult } = repaired;
        lastRepair = repaired;
        if (
          recheckResult.status === 'passed' &&
          recheckResult.artifactSha256 === candidate.bodySha256
        ) {
          if (
            manuscript(run.chapters).bodySha256 !== finalManuscript.bodySha256 ||
            run.chapters.some((chapter) => sha256(chapter.text) !== chapter.sha256)
          )
            fail('WRITING_SHORT_CHECKPOINT', '全文复核期间原章节有变动，未采用修订稿。');
          finalChapters = [];
          for (const chapter of chapters) {
            const original = run.chapters[chapter.number - 1];
            if (original.sha256 === chapter.sha256) {
              finalChapters.push(chapter);
              continue;
            }
            const saved = await checkpoint(
              'short_continuity_chapter-' + chapter.number,
              'short_continuity_chapter',
              '第 ' + chapter.number + ' 节连贯性修订正文',
              {
                originalSha256: original.sha256,
                revisedSha256: chapter.sha256,
                reviewSha256: recheck.sha256
              },
              () => chapter.text,
              { chapterNumber: chapter.number, sourceArtifactId: original.artifactId }
            );
            if (saved.sha256 !== chapter.sha256)
              fail('WRITING_SHORT_CHECKPOINT', '已保存的修订正文与复核版本不一致。');
            finalChapters.push({ ...chapter, artifactId: saved.id });
          }
          finalManuscript = candidate;
          auditArtifact = recheck;
          review = recheckResult;
          repairStatus = 'applied';
        }
      }
      review.repairStatus = repairStatus;
    }
    delete review.localizedIssues;
    if (revision && review.repairStatus !== 'applied') {
      verifyShortRevision(service, run, revision);
      checkSource();
      checkConnection();
      const finalReport = lastRepair?.recheck || auditArtifact;
      service.done(run, 'review', finalReport);
      const openIssues = lastRepair?.recheckResult.issues?.length
        ? lastRepair.recheckResult.issues
        : review.issues;
      run.shortRevisionResult = {
        status: review.status === 'passed' ? 'no_changes_needed' : 'retained_original',
        sourceDeliveryArtifactId: revision.deliveryArtifactId,
        reviewArtifactId: finalReport.id,
        issues: openIssues
      };
      run.status = 'ready_for_user';
      run.currentStep = 'delivery';
      run.message =
        review.status === 'passed'
          ? '已检查当前候选，未发现本次要求范围内需要修改的问题。原稿保留。'
          : review.status === 'unavailable'
            ? '本次检查未完成，原候选保留。请查看检查记录。'
            : review.repairStatus === 'retained_original'
              ? '已检查并尝试修订，未得到通过复核的新稿，原候选保留。请查看本次复核记录。'
              : '已检查当前候选，发现的问题暂未定位到可直接修改的原句，原候选保留。';
      delete run.shortRevisionPending;
      service.write(run);
      return;
    }
    service.done(run, 'review', auditArtifact);

    const { body, bodySha256, bodyText } = finalManuscript;

    const titleSkillsPrompt =
      '\n' +
      buildTitleSkillsInstruction({
        spiritualKernel: run.input.spiritualKernel || marketTopic?.spiritualKernel || '',
        categories: run.input.categories || marketTopic?.categories || [],
        tags: run.input.tags || marketTopic?.tags || []
      });
    const packaging = revision
      ? run.packaging
      : JSON.parse(
          await stage(
            'packaging',
            '导语与标题',
            (chosen?.title ? '沿用用户选定的书名 chosenTitle。' : '') +
              '根据开头及正文材料制作标题、5 套差异化候选书名（titleCandidates）、200—400 非空白字的导语（guide）和可选简介。以实际正文为准，storyEvidence 只含各节真实节尾摘录，未提供的细节不得脑补。人物设想、选题和读者期待不能直接当成发生过的事。标题中的行动、关系、物件、数额须有原句可查。导语分成 5—8 个自然段，段间空一行，第一次产生强烈悬念就停。与第一节自然相接，避免重复开场、剧透、分号和破折号。只输出 JSON 对象 {"title":"主推书名","titleCandidates":[{"dimension":"维度名","title":"候选书名","angle":"亮点说明"}],"guide":"…","description":"…"}。' +
              titleSkillsPrompt,
            {
              requiresJson: true,
              opening: Array.from(bodyText).slice(0, 1500).join(''),
              ...(chosen?.title ? { chosenTitle: chosen.title } : {}),
              ...(run.shortStoryEvidence
                ? {
                    storyEvidence: finalChapters.map(({ number, text }) => ({
                      number,
                      ending: Array.from(text).slice(-180).join('')
                    }))
                  }
                : {}),
              premise: proposal.premise,
              reader: reader.slice(0, 1200),
              author: author.slice(0, 1200)
            },
            8000,
            (raw) => {
              const value = parsePackaging(raw);
              if (chosen?.title) value.title = chosen.title;
              return value;
            }
          )
        );
    checkConnection();
    const sourceChapters = finalChapters.map(({ number, sha256 }) => ({ number, sha256 })),
      deliveryContent =
        '# ' + packaging.title + '\n\n' + packaging.guide + '\n\n.....\n\n' + body + '\n\n全文完',
      delivery = await checkpoint(
        'delivery',
        'delivery',
        revision ? '短篇修订候选稿' : '短篇完整候选稿',
        { sourceChapters, bodySha256, packaging, review },
        async () => {
          service.phase(run, 'delivery', '正在保存短篇完整候选稿');
          return deliveryContent;
        },
        {
          kind: 'manuscript',
          adoptable: true,
          modelReviewed: review.status !== 'unavailable',
          sourceChapters,
          reviewArtifactId: auditArtifact.id,
          ...(revision ? { sourceDeliveryArtifactId: revision.deliveryArtifactId } : {})
        }
      );
    if (
      delivery.content !== deliveryContent ||
      digest(delivery.sourceChapters) !== digest(sourceChapters)
    )
      fail('WRITING_SHORT_CHECKPOINT', '完整候选稿与已保存的逐节正文不一致。');
    checkSource();
    checkConnection();
    if (revision) verifyShortRevision(service, run, revision);
    service.done(run, 'delivery', delivery);
    run.chapters = finalChapters;
    run.packaging = packaging;
    run.lastDeliveredChapterNumbers = sourceChapters.map(({ number }) => number);
    run.deliveryArtifactId = delivery.id;
    run.status = 'ready_for_user';
    run.quality = {
      artifactSha256: delivery.sha256,
      reviewedSha256: review.status !== 'unavailable' ? bodySha256 : null,
      modelReviewPassed: review.status === 'passed',
      authorApproved: false,
      shortReview: review,
      shortReviewArtifactId: auditArtifact.id
    };
    run.message = revision
      ? '已按你的意见修改并复核，修订候选和原稿都已保留。可以阅读修订版。'
      : review.status === 'passed'
        ? '完整候选稿与模型终审已保存，等待你阅读。'
        : '完整候选稿已保存，请阅读并核对终审提示。';
    if (revision) {
      run.shortRevisionResult = {
        status: 'applied',
        sourceDeliveryArtifactId: revision.deliveryArtifactId,
        reviewArtifactId: auditArtifact.id,
        deliveryArtifactId: delivery.id,
        issues: []
      };
      delete run.shortRevisionPending;
    }
    service.write(run);
  }
}

function shortRevisionSource(service, run) {
  if (!run.deliveryArtifactId || run.adoptedSha)
    fail('WRITING_SHORT_REVISION', '当前没有可返修的未采用候选稿，已保留现有作品。');
  const delivery = service.artifact(run, run.deliveryArtifactId),
    sourceChapters = run.chapters.map(({ number, sha256 }) => ({ number, sha256 })),
    body = chapterBody(run.chapters, 'short', run.input),
    bodySha256 = sha256(body),
    { title, guide } = run.packaging || {};
  if (
    run.chapters.length !== (run.input.bodyBudget?.sectionCount ?? 8) ||
    run.chapters.some((c, i) => c.number !== i + 1 || sha256(c.text) !== c.sha256) ||
    !title ||
    !guide ||
    delivery.content !== `# ${title}\n\n${guide}\n\n.....\n\n${body}\n\n全文完` ||
    delivery.sha256 !== sha256(delivery.content) ||
    delivery.sha256 !== run.quality?.artifactSha256 ||
    digest(delivery.sourceChapters) !== digest(sourceChapters) ||
    run.quality.shortReview?.artifactSha256 !== bodySha256
  )
    fail('WRITING_SHORT_CHECKPOINT', '当前候选与已保存正文或终审版本不一致，未修改原稿。');
  return { deliveryArtifactId: delivery.id, deliverySha256: delivery.sha256, bodySha256 };
}

function prepareShortRevision(service, run, { id, instruction, expectedDeliveryArtifactId }) {
  if (run.status !== 'ready_for_user')
    fail('WRITING_SHORT_REVISION', '当前短篇还没有交付完整候选稿，已保留原任务。');
  const source = shortRevisionSource(service, run);
  if (source.deliveryArtifactId !== expectedDeliveryArtifactId)
    fail('WRITING_SHORT_CHECKPOINT', '候选稿已切换，未把修改意见用到其他稿件。');
  const issues = run.quality.shortReview.issues || [];
  return { id, ...source, instruction, issues };
}

function verifyShortRevision(service, run, revision) {
  const source = shortRevisionSource(service, run);
  if (Object.keys(source).some((key) => source[key] !== revision[key]))
    fail('WRITING_SHORT_CHECKPOINT', '候选稿已变化，未把修改意见用到其他稿件。');
}

function prepareShortReviewRetry(service, run) {
  if (
    !selected(run) ||
    run.status !== 'ready_for_user' ||
    run.quality?.shortReview?.status !== 'unavailable'
  )
    fail('WRITING_SHORT_REVIEW_RETRY', '只有已保存完整候选且终审未完成时，才能单独重试终审。');
  const delivery = service.artifact(run, run.deliveryArtifactId),
    sourceChapters = run.chapters.map(({ number, sha256 }) => ({ number, sha256 })),
    body = chapterBody(run.chapters, 'short', run.input);
  if (
    run.chapters.length !== (run.input.bodyBudget?.sectionCount ?? 8) ||
    run.chapters.some((c, i) => c.number !== i + 1 || sha256(c.text) !== c.sha256) ||
    delivery.sha256 !== sha256(delivery.content) ||
    delivery.sha256 !== run.quality.artifactSha256 ||
    digest(delivery.sourceChapters) !== digest(sourceChapters) ||
    run.quality.shortReview.artifactSha256 !== sha256(body)
  )
    fail('WRITING_SHORT_CHECKPOINT', '当前候选与已保存正文来源不一致，未开始终审。');
  const lastReview = [...(run.skillUsage || [])]
    .reverse()
    .find((x) => ['review', 'short_continuity_review'].includes(x.step));
  return {
    deliveryArtifactId: delivery.id,
    deliverySha256: delivery.sha256,
    bodySha256: sha256(body),
    sourceChapters,
    reduced: LENGTH_CODES.has(
      run.quality.shortReview.errorCode || lastReview?.transport?.terminationReason
    )
  };
}

async function retryShortAuditOnly(
  service,
  run,
  { checkSource, checkConnection, audit, loadMaterials }
) {
  const pending = run.shortReviewRetry,
    delivery = service.artifact(run, pending.deliveryArtifactId),
    body = chapterBody(run.chapters, 'short', run.input),
    bodyText = run.chapters.map((c) => c.text).join('\n\n'),
    sourceChapters = run.chapters.map(({ number, sha256 }) => ({ number, sha256 }));
  const verify = () => {
    checkSource();
    checkConnection();
    if (
      run.deliveryArtifactId !== pending.deliveryArtifactId ||
      delivery.sha256 !== pending.deliverySha256 ||
      sha256(delivery.content) !== pending.deliverySha256 ||
      sha256(body) !== pending.bodySha256 ||
      sha256(chapterBody(run.chapters, 'short', run.input)) !== pending.bodySha256 ||
      digest(delivery.sourceChapters) !== digest(pending.sourceChapters) ||
      digest(sourceChapters) !== digest(pending.sourceChapters) ||
      run.chapters.some((c) => sha256(c.text) !== c.sha256)
    )
      fail('WRITING_SHORT_CHECKPOINT', '单独终审的正文来源已变化，当前正文保留。');
  };
  verify();
  loadMaterials();
  const previousId = run.quality.shortReviewArtifactId || delivery.reviewArtifactId;
  let previous = null;
  if (previousId) {
    const saved = service.artifact(run, previousId);
    if (
      saved.sha256 !== sha256(saved.content) ||
      saved.projectId !== run.projectId ||
      saved.runId !== run.id ||
      saved.interrupted ||
      saved.incomplete ||
      !['review', 'short_review_retry'].includes(saved.stepId)
    )
      fail('WRITING_SHORT_CHECKPOINT', '旧审读记录无法核实，未改变正文与终审结论。');
    previous = JSON.parse(saved.content);
    if (previous.artifactSha256 !== pending.bodySha256)
      fail('WRITING_SHORT_CHECKPOINT', '旧审读记录与当前正文不一致。');
  }
  const review = await audit(
    { chapters: run.chapters, body, bodyText, bodySha256: pending.bodySha256 },
    null,
    null,
    { reduced: pending.reduced, report: previous }
  );
  delete review.localizedIssues;
  verify();
  const report = service.add(
    run,
    'short_review_retry',
    '完整候选重新终审记录',
    JSON.stringify(review, null, 2),
    {
      adoptable: false,
      modelReviewed: review.status !== 'unavailable',
      sourceDeliveryArtifactId: delivery.id,
      sourceChapters
    }
  );
  service.done(run, 'review', report);
  let currentDelivery = delivery;
  if (review.status !== 'unavailable')
    currentDelivery = service.add(
      run,
      'delivery',
      '短篇完整候选（终审已更新，正文未变）',
      delivery.content,
      {
        kind: 'manuscript',
        adoptable: true,
        modelReviewed: true,
        sourceChapters,
        reviewArtifactId: report.id,
        sourceDeliveryArtifactId: delivery.id
      }
    );
  if (currentDelivery.sha256 !== pending.deliverySha256)
    fail('WRITING_SHORT_CHECKPOINT', '重新终审不得改变候选正文。');
  run.deliveryArtifactId = currentDelivery.id;
  run.quality = {
    ...run.quality,
    artifactSha256: currentDelivery.sha256,
    reviewedSha256: review.status === 'unavailable' ? null : pending.bodySha256,
    modelReviewPassed: review.status === 'passed',
    authorApproved: false,
    shortReview: review,
    shortReviewArtifactId: report.id
  };
  delete run.shortReviewRetry;
  delete run.error;
  run.status = 'ready_for_user';
  run.currentStep = 'delivery';
  run.message =
    review.status === 'unavailable'
      ? '完整候选保留，终审仍未完成，可单独重试。'
      : '完整候选正文未变，新终审结果已保存，等待你阅读。';
  service.done(run, 'delivery', currentDelivery);
  service.write(run);
}

module.exports = {
  VERSION,
  selected,
  runShortWorkbench,
  prepareShortReviewRetry,
  shortRevisionSource,
  prepareShortRevision
};
