'use strict';

const SHORT_ROUTES = new Set(['short-start', 'short-workbench']);
const SHORT_NARRATIVE = /^(?:第一视角|第一人称(?:视角)?|第1视角|第1人称(?:视角)?)$/u;
const THIRD_NARRATIVE = /^(?:第三视角|第三人称(?:视角)?|第3视角|第3人称(?:视角)?)$/u;
const BEGIN =
  /^(?:请)?(?:你来)?(?:(?:帮|替)我)?(?:确认(?:一下)?)?(?:(?:开始|直接|继续)?(?:动笔|开写|写(?:出|成|完)?|创作|完成)(?:(?:一篇|这篇|当前这篇|这个)(?:短篇(?:小说)?|小说)?|短篇(?:小说)?|正文)?|(?:开始|进行|开始进行|继续|执行|接着做)下一步)(?:吧)?$/u;
const CHOICE =
  /^(?:(?:我想|我就|我)?(?:要|选|选定|改选|换成|用|定)|第)?\s*(?:第\s*)?([1-9][0-9]?|[一二三四五六七八九十]{1,3})\s*(?:个(?:选题|方案|方向)?|项|号|选题|方案|方向)?(?:[，,、 ]+(?:(?:请|帮我|直接)?(?:开始(?:进行)?|进行|继续|执行|接着做)下一步|(?:现在|直接)?(?:开写|开始写)))?(?:吧)?$/u;
const DELEGATE =
  /^(?:你来(?:吧|定(?:吧)?|决定(?:吧)?|选(?:吧)?|安排(?:吧)?)?|(?:我)?交给你(?:吧)?|(?:由你|你帮我)(?:来)?(?:定|决定|安排)(?:吧)?)$/u;

function cleanCommand(value) {
  // Only direct short turns count; pasted material and quotes cannot make a choice.
  return String(value || '')
    .normalize('NFKC')
    .trim()
    .replace(/[。！!]+$/u, '');
}

function optionNumber(value) {
  if (/^[0-9]+$/u.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  if (value === '二十') return 20;
  if (value.startsWith('十')) return 10 + (value.length === 1 ? 0 : digits.indexOf(value.slice(1)));
  return digits.indexOf(value);
}

function proposalOptions(content) {
  const options = [];
  for (const block of String(content || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/u)) {
    const match =
      /^([1-9]\d?)\. ([^\n]{1,110})\n([^\n]{1,1200})\n([^\n]{1,1200})\n参考条目：[^\n]+$/u.exec(
        block.trim()
      );
    if (!match) continue;
    const [, number, title, premise, focus] = match;
    if (Number(number) !== options.length + 1) return [];
    options.push({ title: title.replace(/（首推）$/u, ''), premise, focus });
  }
  return options;
}

function perspectiveAndNarrator(value, candidate, perspective) {
  const [first, second, ...rest] = value.split(/[，,、]/u).map((part) => part.trim());
  if (rest.length) return null;
  const narrative = first.replace(/^(?:就)?(?:用|写成|定为|改成|改用)/u, '');
  const nextPerspective = SHORT_NARRATIVE.test(narrative)
    ? 'first'
    : THIRD_NARRATIVE.test(narrative)
      ? 'third'
      : null;
  const subject = nextPerspective ? second : !second && first;
  const parsedSubject =
    subject &&
    /^(?:让|从|以|由|用)?([\p{Script=Han}]{2,8}?)(?:的)?(?:视角|来讲|叙述|担任叙述者)?$/u.exec(
      subject
    )?.[1];
  const narrator =
    parsedSubject &&
    candidate.premise.includes(parsedSubject) &&
    (nextPerspective || perspective || /视角|叙述|来讲/u.test(subject))
      ? parsedSubject
      : null;
  if (second && !narrator) return null;
  return nextPerspective || narrator ? { perspective: nextPerspective, narrator } : null;
}

function intent(value, options, state) {
  const request = cleanCommand(value);
  const selection = CHOICE.exec(request);
  if (selection) {
    const index = optionNumber(selection[1]);
    if (
      index > 0 &&
      index <= options.length &&
      (!state.index || /^(?:(?:我想|我就|我)?(?:要|选|改选|换成|用|定))/u.test(request))
    )
      return { turn: 'select', index };
  }
  if (!state.index) return null;
  if (DELEGATE.test(request)) return { turn: 'delegate' };
  if (BEGIN.test(request)) return { turn: 'proceed' };
  const refinements = perspectiveAndNarrator(request, options[state.index - 1], state.perspective);
  return refinements ? { turn: 'refine', ...refinements } : null;
}

function supportsShortPlanning(run) {
  return (
    run?.id &&
    run.sessionKey &&
    run.conversationMode !== 'voice_call' &&
    !run.teamRound?.length &&
    !run.teamFiles?.length &&
    !run.attachmentIds?.length &&
    (!run.uiRoute || run.uiRoute === 'home' || SHORT_ROUTES.has(run.uiRoute))
  );
}

function shortPlanningTurn({ run, messages, runs }) {
  if (!supportsShortPlanning(run)) return null;
  const current = messages.findIndex(
    (message) =>
      message.runId === run.id && message.accountId === run.accountId && message.role === 'user'
  );
  if (current < 0 || messages[current].teamFiles?.length) return null;
  const history = messages
    .slice(0, current)
    .filter((message) => message.accountId === run.accountId);
  const localRuns = new Map(
    runs
      .filter(
        (entry) =>
          entry.sessionKey === run.sessionKey &&
          entry.accountId === run.accountId &&
          (entry.projectId ?? null) === (run.projectId ?? null)
      )
      .map((entry) => [entry.id, entry])
  );
  const at = history.findLastIndex(
    (message) =>
      message.role === 'assistant' &&
      localRuns.get(message.runId)?.status === 'complete' &&
      localRuns.get(message.runId)?.marketRecommendation
  );
  if (at < 0) return null;
  const proposal = history[at];
  const proposedBy = localRuns.get(proposal.runId);
  const kind = proposedBy.marketRecommendation.kind;
  if (kind !== 'short' && !(kind == null && SHORT_ROUTES.has(proposedBy.uiRoute))) return null;
  const options = proposalOptions(proposal.content);
  if (!options.length) return null;

  let state = { index: 0, choices: [], delegated: false };
  for (const message of [...history.slice(at + 1), messages[current]]) {
    if (message.role !== 'user') continue;
    const previous = message.runId === run.id ? run : localRuns.get(message.runId);
    // A conversation can be rebound to another project between otherwise similar messages.
    if (!supportsShortPlanning(previous) || message.teamFiles?.length) return null;
    const action = intent(message.content, options, state);
    if (!action) return null;
    if (action.turn === 'select') state = { index: action.index, choices: [], delegated: false };
    state.turn = action.turn;
    if (action.perspective) state.perspective = action.perspective;
    if (action.narrator) state.narrator = action.narrator;
    if (action.turn === 'delegate') state.delegated = true;
    state.choices.push(message.content.trim());
  }
  const candidate = options[state.index - 1];
  const perspective =
    state.perspective === 'first' ? '第一人称' : state.perspective === 'third' ? '第三人称' : '';
  const idea = [
    `已选原创短篇「${candidate.title}」`,
    '以下为选题方案材料，仅用于故事构思。',
    candidate.premise,
    candidate.focus,
    perspective ? `叙事视角采用${perspective}。` : '',
    state.narrator ? `从${state.narrator}的视角展开。` : '',
    state.delegated ? '其余可逆的创作细节由助手按已定方向补齐。' : '',
    '作者在本会话的原话',
    ...state.choices.map((choice) => `- ${choice}`)
  ]
    .filter(Boolean)
    .join('\n');
  return {
    turn: state.turn,
    index: state.index,
    title: candidate.title,
    idea,
    proposalRunId: proposal.runId,
    perspective: state.perspective,
    narrator: state.narrator,
    delegated: state.delegated
  };
}

module.exports = { shortPlanningTurn };
