'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ownerKey = (id) =>
  typeof id === 'string' && id ? crypto.createHash('sha256').update(id).digest('hex') : '';
const error = (code, message) => Object.assign(new Error(message), { code });

function readObject(file) {
  try {
    const stat = fs.lstatSync(file);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      path.relative(file, fs.realpathSync.native(file))
    )
      throw Error('Unexpected provider data path');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  }
}

function readLegacyProviderOwner(dir) {
  const file = path.join(dir, 'legacy-provider-owner.json');
  const persisted = readObject(file);
  if (persisted === undefined) return '';
  if (
    persisted?.schema !== 1 ||
    persisted.confirmation !== 'profile-owner' ||
    typeof persisted.owner !== 'string' ||
    !/^[a-f0-9]{64}$/.test(persisted.owner)
  )
    throw Error('Invalid legacy provider ownership');
  return persisted.owner;
}

class ProviderProfileStorage {
  constructor({ dir, empty, access, legacy, dataError }) {
    Object.assign(this, { dir, empty, access, legacy, dataError });
    this.legacyFile = path.join(dir, 'providers.json');
    this.ownersDir = path.join(dir, 'provider-accounts');
  }
  identity() {
    if (!this.access) return { key: 'local', file: this.legacyFile };
    const live = this.access.current();
    const origin = this.access.origin();
    const stale = !!origin && (origin.id !== live.id || origin.epoch !== live.epoch);
    const key = stale ? '' : ownerKey(live.id);
    return { key, stale, file: key ? path.join(this.ownersDir, key + '.json') : null };
  }
  read(identity = this.identity()) {
    try {
      if (!identity.file) return undefined;
      const scoped = readObject(identity.file);
      if (scoped !== undefined || !this.access) return scoped;
      return this.legacy(() => readObject(this.legacyFile), identity.key);
    } catch {
      throw error(this.dataError, '无法读取当前账号的模型配置，原文件已保留。');
    }
  }
  state() {
    const identity = this.identity();
    if (!this.cache || this.cache.key !== identity.key) {
      const value = this.read(identity);
      this.cache = { key: identity.key, value: value ?? this.empty(), seen: value !== undefined };
    }
    return this.cache;
  }
  assertActive() {
    const identity = this.identity();
    if (identity.stale) throw error('SESSION_CHANGED', '账号会话已变化，原模型操作已停止。');
    if (!identity.file) throw error('LOGIN_REQUIRED', '请先登录，再配置或使用个人模型。');
    return identity;
  }
  write(value) {
    const identity = this.assertActive();
    if (this.access) {
      fs.mkdirSync(this.ownersDir, { recursive: true, mode: 0o700 });
      if (path.relative(this.ownersDir, fs.realpathSync.native(this.ownersDir)))
        throw error(this.dataError, '模型配置目录已重定向，未写入。');
    }
    const temp = identity.file + '.' + crypto.randomUUID() + '.tmp';
    let fd;
    try {
      fd = fs.openSync(temp, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(value, null, 2));
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      fs.renameSync(temp, identity.file);
      this.state().seen = true;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
}

module.exports = { ProviderProfileStorage, readLegacyProviderOwner, ownerKey };
