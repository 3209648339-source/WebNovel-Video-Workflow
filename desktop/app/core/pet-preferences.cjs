'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA = 'reignix.pet-preferences.v1';
const MAX_BYTES = 16 * 1024;
const MIN_SIZE = 0.5;
const MAX_SIZE = 2;
const MAX_CHATTER_LINES = 50;
const MAX_CHATTER_LINE_LENGTH = 80;
const MIN_CHATTER_INTERVAL_MINUTES = 1;
const MAX_CHATTER_INTERVAL_MINUTES = 60;
const CUSTOM_FILE_PATTERN = /^[A-Za-z0-9._-]{1,120}$/;
const BEHAVIOR_LEVELS = new Set(['quiet', 'standard', 'active']);
const BOOLEAN_FIELDS = ['enabled', 'motionEnabled', 'autoWalk', 'typingAnimation'];
const BOOLEAN_LABELS = {
  enabled: '桌宠总开关',
  motionEnabled: '动态形象开关',
  autoWalk: '自动行走开关',
  typingAnimation: '敲电脑动画开关'
};
const CLICK_SOUND_FIELDS = ['enabled', 'volume', 'customFile'];
const CHATTER_FIELDS = ['enabled', 'lines', 'intervalMinutes'];
const POSITION_FIELDS = ['x', 'y'];
const STORED_FIELDS = [...BOOLEAN_FIELDS, 'size', 'behaviorLevel', 'position'];

function clone(value) {
  return value === null || typeof value !== 'object' ? value : JSON.parse(JSON.stringify(value));
}

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) freezeDeep(value[key]);
    Object.freeze(value);
  }
  return value;
}

const DEFAULTS = freezeDeep({
  schema: SCHEMA,
  enabled: true,
  motionEnabled: true,
  autoWalk: true,
  typingAnimation: true,
  clickSound: { enabled: true, volume: 0.6, customFile: null },
  chatter: { enabled: true, lines: [], intervalMinutes: 5 },
  size: 1,
  behaviorLevel: 'standard',
  position: null
});

function has(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function invalidSettings(message) {
  return Object.assign(new Error(message), { code: 'INVALID_PET_SETTINGS' });
}

function preferencesUnavailable(message, cause) {
  return Object.assign(new Error(message), { code: 'PET_PREFERENCES_UNAVAILABLE', cause });
}

function expectBoolean(value, label) {
  if (typeof value !== 'boolean') throw invalidSettings(label + '需为布尔值。');
  return value;
}

function expectNumberInRange(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw invalidSettings(label + '需为 ' + min + '–' + max + ' 之间的数字。');
  return value;
}

function normalizeCustomFile(value) {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    !CUSTOM_FILE_PATTERN.test(value) ||
    path.basename(value) !== value
  )
    throw invalidSettings('点击音效文件名需为不含路径的 1–120 位字母、数字、点、下划线或连字符。');
  return value;
}

function normalizeChatterLines(value) {
  if (!Array.isArray(value)) throw invalidSettings('碎碎念台词需为数组。');
  if (value.length > MAX_CHATTER_LINES)
    throw invalidSettings('碎碎念台词最多 ' + MAX_CHATTER_LINES + ' 条。');
  const lines = [];
  for (const entry of value) {
    if (typeof entry !== 'string') throw invalidSettings('碎碎念台词需为文本。');
    const line = entry.trim();
    if (!line) continue;
    if (line.length > MAX_CHATTER_LINE_LENGTH)
      throw invalidSettings('每条碎碎念台词最多 ' + MAX_CHATTER_LINE_LENGTH + ' 个字。');
    lines.push(line);
  }
  return lines;
}

function normalizePosition(value) {
  if (value === null) return null;
  if (!isPlainObject(value)) throw invalidSettings('桌宠窗口位置需为 null 或 {x,y}。');
  for (const field of POSITION_FIELDS) {
    if (typeof value[field] !== 'number' || !Number.isFinite(value[field]))
      throw invalidSettings('桌宠窗口位置的 x、y 需为有限数字。');
  }
  return { x: value.x, y: value.y };
}

function applyPatch(current, patch) {
  if (!isPlainObject(patch)) throw invalidSettings('桌宠设置格式无效。');
  const next = clone(current);
  for (const field of BOOLEAN_FIELDS) {
    if (has(patch, field) && patch[field] !== undefined)
      next[field] = expectBoolean(patch[field], BOOLEAN_LABELS[field]);
  }
  if (has(patch, 'size') && patch.size !== undefined)
    next.size = expectNumberInRange(patch.size, MIN_SIZE, MAX_SIZE, '桌宠大小');
  if (has(patch, 'behaviorLevel') && patch.behaviorLevel !== undefined) {
    if (!BEHAVIOR_LEVELS.has(patch.behaviorLevel))
      throw invalidSettings('桌宠行为等级需为 quiet、standard 或 active。');
    next.behaviorLevel = patch.behaviorLevel;
  }
  if (patch.clickSound !== undefined) {
    if (!isPlainObject(patch.clickSound)) throw invalidSettings('点击音效设置格式无效。');
    const clickSound = patch.clickSound;
    if (has(clickSound, 'enabled') && clickSound.enabled !== undefined)
      next.clickSound.enabled = expectBoolean(clickSound.enabled, '点击音效开关');
    if (has(clickSound, 'volume') && clickSound.volume !== undefined)
      next.clickSound.volume = expectNumberInRange(clickSound.volume, 0, 1, '点击音效音量');
    if (has(clickSound, 'customFile') && clickSound.customFile !== undefined)
      next.clickSound.customFile = normalizeCustomFile(clickSound.customFile);
  }
  if (patch.chatter !== undefined) {
    if (!isPlainObject(patch.chatter)) throw invalidSettings('碎碎念设置格式无效。');
    const chatter = patch.chatter;
    if (has(chatter, 'enabled') && chatter.enabled !== undefined)
      next.chatter.enabled = expectBoolean(chatter.enabled, '碎碎念开关');
    if (has(chatter, 'lines') && chatter.lines !== undefined)
      next.chatter.lines = normalizeChatterLines(chatter.lines);
    if (has(chatter, 'intervalMinutes') && chatter.intervalMinutes !== undefined)
      next.chatter.intervalMinutes = expectNumberInRange(
        chatter.intervalMinutes,
        MIN_CHATTER_INTERVAL_MINUTES,
        MAX_CHATTER_INTERVAL_MINUTES,
        '碎碎念间隔'
      );
  }
  if (has(patch, 'position') && patch.position !== undefined)
    next.position = normalizePosition(patch.position);
  return next;
}

// 磁盘文件允许只写部分字段（缺省用默认值补齐），但出现的字段必须通过校验；
// 任何校验失败都视为文件损坏，由调用方隔离原文件后回退默认值。
function storedPatch(raw) {
  const patch = {};
  for (const field of STORED_FIELDS) if (has(raw, field)) patch[field] = raw[field];
  for (const [group, fields] of [
    ['clickSound', CLICK_SOUND_FIELDS],
    ['chatter', CHATTER_FIELDS]
  ]) {
    if (!has(raw, group)) continue;
    if (!isPlainObject(raw[group])) {
      patch[group] = raw[group];
      continue;
    }
    const nested = {};
    for (const field of fields) if (has(raw[group], field)) nested[field] = raw[group][field];
    patch[group] = nested;
  }
  return patch;
}

function normalizeStored(raw) {
  if (!isPlainObject(raw) || raw.schema !== SCHEMA) throw invalidSettings('桌宠设置 schema 不符。');
  return applyPatch(DEFAULTS, storedPatch(raw));
}

class PetPreferences {
  constructor(directory) {
    this.file = path.join(directory, 'pet-preferences.json');
    this.values = clone(DEFAULTS);
    this.quarantinePending = false;
    this.load();
  }

  load() {
    let stats;
    try {
      stats = fs.statSync(this.file);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw preferencesUnavailable('桌宠设置文件暂时不可读，原文件已保留。', error);
    }
    if (!stats.isFile()) throw preferencesUnavailable('桌宠设置路径不是普通文件，请检查资料目录。');
    if (stats.size > MAX_BYTES) {
      this.quarantine();
      return;
    }
    let bytes;
    try {
      bytes = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw preferencesUnavailable('桌宠设置文件暂时不可读，原文件已保留。', error);
    }
    let parsed;
    try {
      parsed = JSON.parse(bytes);
    } catch {
      this.quarantine();
      return;
    }
    try {
      this.values = normalizeStored(parsed);
    } catch {
      this.quarantine();
    }
  }

  // 损坏文件改名保留（pet-preferences.json.corrupt-<ts>）；改名失败时保持原文件不动，
  // 并在下次写入前重试，写不进去则按 PET_PREFERENCES_UNAVAILABLE 处理而不覆盖原文件。
  quarantine() {
    const stamp = Date.now();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const target = this.file + '.corrupt-' + String(stamp + attempt);
      if (fs.existsSync(target)) continue;
      try {
        fs.renameSync(this.file, target);
        this.quarantinePending = false;
        return target;
      } catch (error) {
        if (error.code === 'EEXIST') continue;
        break;
      }
    }
    this.quarantinePending = true;
    return null;
  }

  persist(next) {
    let payload;
    try {
      payload = JSON.stringify(next, null, 2) + '\n';
    } catch (error) {
      throw preferencesUnavailable('桌宠设置无法序列化，原文件已保留。', error);
    }
    if (Buffer.byteLength(payload, 'utf8') > MAX_BYTES)
      throw invalidSettings('桌宠设置过大，未保存。');
    if (this.quarantinePending && !this.quarantine())
      throw preferencesUnavailable('损坏的桌宠设置文件无法改名保留，暂不覆盖。');
    const temp = this.file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(temp, payload, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch (error) {
      throw preferencesUnavailable('桌宠设置未能写入，原文件已保留。', error);
    } finally {
      try {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
      } catch {
        /* 临时文件清理失败不覆盖原始写入错误。 */
      }
    }
    this.values = next;
    return this.get();
  }

  get() {
    return clone(this.values);
  }

  update(patch) {
    const next = applyPatch(this.values, patch);
    return this.persist(next);
  }

  reset() {
    return this.persist(clone(DEFAULTS));
  }

  toRenderer() {
    const values = this.values;
    return {
      enabled: values.enabled,
      motionEnabled: values.motionEnabled,
      autoWalk: values.autoWalk,
      typingAnimation: values.typingAnimation,
      clickSound: { enabled: values.clickSound.enabled, volume: values.clickSound.volume },
      chatter: {
        enabled: values.chatter.enabled,
        lines: values.chatter.lines.slice(),
        intervalMinutes: values.chatter.intervalMinutes
      },
      size: values.size,
      behaviorLevel: values.behaviorLevel
    };
  }
}

module.exports = { PetPreferences, DEFAULTS, SCHEMA };
