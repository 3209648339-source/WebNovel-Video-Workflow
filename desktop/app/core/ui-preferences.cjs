'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const MAX_BYTES = 16 * 1024 * 1024;
function allowedKey(key) {
  return (
    typeof key === 'string' &&
    key.length <= 500 &&
    (/^reignix\.(sidebar\.collapsed|team\.draft\..+|assistant\.((?:home-)?session\..+|draft\..+|model\..+|reasoning|layout|enter-send)|close-draft\..+|ranking\.(novel|hot|media|qidian\.[\w.%~-]+)|topic\.mode|screenplay\.list-layout|edit\.(recovery|position)\..+|video\.processing\..+|writing\.memo\.v1\..+|moli\.(theme|checkins\.[^/]+|harness\.(dock|subagentTeam)))$/.test(
      key
    ) ||
      [
        'shengjiang.lastProject',
        'mobi.garden.comfort.v1',
        'mobi.local.companionMotion',
        'reignix.cp.fontScale',
        'reignix_cyber_sfx_v1',
        'reignix.writing.craftSkills.v1',
        'reignix.writing.gachaMode.v1'
      ].includes(key))
  );
}
function editorRecoveryScope(key, accountId) {
  if (typeof key !== 'string') return null;
  const foreign = () => {
    throw Object.assign(new Error('只能读取或保存当前工作区账号的恢复草稿。'), {
      code: 'WORKSPACE_DRAFT_OWNER'
    });
  };
  const assistantDraft = 'reignix.assistant.draft.';
  const teamDraft = 'reignix.team.draft.';
  const actor = accountId || 'guest';
  if (key.startsWith(assistantDraft)) {
    let parts;
    try {
      parts = JSON.parse(key.slice(assistantDraft.length));
    } catch {
      foreign();
    }
    if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== actor || typeof parts[1] !== 'string')
      foreign();
    return 'previous';
  }
  if (key.startsWith(teamDraft)) {
    if (!/^[A-Za-z0-9_-]+$/.test(actor) || !key.startsWith(teamDraft + actor + '.')) foreign();
    return 'previous';
  }
  if (!key.startsWith('reignix.close-draft.') && !key.startsWith('reignix.edit.recovery.')) return null;
  const active = 'reignix.close-draft.active.';
  const previousPrefixes = [
    'reignix.close-draft.long-plot.',
    'reignix.close-draft.screenplay-form.',
    'reignix.close-draft.screenplay-import.',
    'reignix.edit.recovery.'
  ];
  const previous = previousPrefixes.find((prefix) => key.startsWith(prefix));
  const encodedOwner =
    typeof accountId === 'string' && accountId ? encodeURIComponent(accountId) : '';
  const owned = encodedOwner && (
    key.startsWith(active + encodedOwner.replace(/\./g, '%2E') + '.') ||
    (previous &&
      (previous === 'reignix.close-draft.screenplay-import.'
        ? key === previous + encodedOwner
        : key.startsWith(previous + encodedOwner + '.')))
  );
  if (!owned) foreign();
  return previous ? 'previous' : 'active';
}
class UIPreferences {
  constructor(directory) {
    this.file = path.join(directory, 'ui-preferences.json');
    this.values = Object.create(null);
    try {
      if (fs.existsSync(this.file)) {
        if (fs.statSync(this.file).size > MAX_BYTES)
          throw new Error('界面偏好文件过大，已保留原文件。');
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (parsed.schema !== 'reignix.ui-preferences.v1' || !parsed.values)
          throw new Error('界面偏好格式异常，已保留原文件。');
        for (const [key, value] of Object.entries(parsed.values))
          if (allowedKey(key) && (value === null || typeof value === 'string'))
            this.values[key] = value;
      }
    } catch (error) {
      throw Object.assign(new Error('界面偏好文件暂时不可读，原文件已保留。'), {
        code: 'UI_PREFERENCES_UNAVAILABLE',
        cause: error
      });
    }
  }
  get(key) {
    if (!allowedKey(key)) throw new Error('不支持保存此界面设置。');
    return Object.hasOwn(this.values, key)
      ? { found: true, value: this.values[key] }
      : { found: false, value: null };
  }
  set(key, value) {
    if (!allowedKey(key) || (value !== null && typeof value !== 'string'))
      throw new Error('界面设置格式无效。');
    if (key.startsWith('reignix.moli.checkins.')) {
      const previous = JSON.parse(this.values[key] || '[]');
      const incoming = JSON.parse(value || '[]');
      if (!Array.isArray(incoming) || !Array.isArray(previous))
        throw new Error('星历记录格式无效。');
      const dates = [...previous, ...incoming];
      if (!dates.every((date) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)))
        throw new Error('星历日期格式无效。');
      value = JSON.stringify([...new Set(dates)].sort().slice(-90));
      if (this.values[key] === value) return true;
    }
    const next = { ...this.values, [key]: value };
    const bytes = JSON.stringify({ schema: 'reignix.ui-preferences.v1', values: next });
    if (Buffer.byteLength(bytes) > MAX_BYTES)
      throw Object.assign(new Error('界面恢复草稿过大，请先保存或整理当前剪辑。'), {
        code: 'UI_PREFERENCES_UNAVAILABLE'
      });
    const temp = this.file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, bytes, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
      this.values = next;
    } catch (error) {
      throw Object.assign(new Error('界面偏好未能写入，原文件已保留。'), {
        code: 'UI_PREFERENCES_UNAVAILABLE',
        cause: error
      });
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
    return true;
  }
}
module.exports = { UIPreferences, allowedKey, editorRecoveryScope };
