'use strict';
// Account login and text requests are performed by CodexAccounts. Only the
// version probe here may run without a REIGNIX account binding.
const { run } = require('./cli-process.cjs');

const BINARY = 'codex';
const MODELS = [
  { id: 'gpt-5.6-sol', name: 'Codex GPT-5.6 Sol' },
  { id: 'gpt-5.6-terra', name: 'Codex GPT-5.6 Terra' },
  { id: 'gpt-5.6-luna', name: 'Codex GPT-5.6 Luna' },
  { id: 'gpt-6.2-sol', name: 'Codex GPT-6.2 Sol（需套餐支持）' },
  { id: 'gpt-6.1-sol', name: 'Codex GPT-6.1 Sol（需套餐支持）' }
];
const MODEL = MODELS[0];

function conversationPrompt(messages) {
  const lines = [];
  const push = (role, content) => {
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    if (!text) return;
    const label = { system: '系统要求', developer: '系统要求', user: '用户', assistant: '助手' }[role] || role;
    lines.push(`【${label}】\n${text}`);
  };
  const history = [];
  for (const message of messages || []) {
    if (['system', 'developer'].includes(message.role)) push(message.role, message.content);
    else history.push(message);
  }
  const recent = history.slice(-20);
  for (const message of recent) push(message.role, message.content);
  return (
    '你是 REIGNIX 软件的本机文本模型通道。只输出给用户的最终回答正文，' +
    '不要调用工具、不要读写文件、不要输出命令行过程或解释你的内部步骤。\n\n' +
    lines.join('\n\n')
  );
}

async function detect() {
  let result;
  try {
    result = await run(BINARY, ['--version'], { timeoutMs: 30000 });
  } catch (error) {
    if (error.code !== 'CLI_NOT_INSTALLED') throw error;
    return { installed: false, version: '' };
  }
  const text = `${result.stdout}${result.stderr}`;
  const version = (text.match(/\d+\.\d+\.\d+/) || [])[0] || '';
  return { installed: result.code === 0, version };
}

module.exports = { BINARY, MODEL, MODELS, detect, conversationPrompt };
