'use strict';

const { createHash, createPublicKey, verify } = require('node:crypto');
const { performance } = require('node:perf_hooks');

// A production public key is separately provisioned and reviewed alongside
// the membership issuer. Do not substitute the update or a fixture key.
const OFFLINE_WORKSPACE_PUBLIC_KEY = null;
const SCHEMA = 'reignix.offline-workspace.v1';
const SCOPE = 'workspace:read';
const MAX_LIFETIME_MS = 4 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;
const OBSERVATION_INTERVAL_MS = 60 * 1000;
const FIELD_ORDER = [
  'schema',
  'accountId',
  'deviceId',
  'sessionSha256',
  'scope',
  'issuedAt',
  'expiresAt'
];

function exactFields(value, fields) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((name) => Object.hasOwn(value, name))
  );
}

function decode(value, maximum) {
  if (typeof value !== 'string' || value.length > maximum || !/^[A-Za-z0-9_-]+$/u.test(value))
    return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.toString('base64url') === value ? bytes : null;
}

function pinKey(value) {
  if (!value) return null;
  const key = value.type === 'public' ? value : createPublicKey(value);
  if (key.asymmetricKeyType !== 'ed25519')
    throw TypeError('Offline workspace requires an Ed25519 public key');
  return key;
}

function verifyLease(key, envelope, binding, now) {
  if (
    !exactFields(envelope, ['payload', 'signature']) ||
    !Number.isSafeInteger(now) ||
    now < 1 ||
    typeof binding.accountId !== 'string' ||
    !binding.accountId ||
    binding.accountId.length > 200 ||
    /[\u0000-\u001f\u007f]/u.test(binding.accountId) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(binding.deviceId || '') ||
    !/^[A-Za-z0-9_-]{43}$/u.test(binding.token || '')
  )
    return null;
  const bytes = decode(envelope.payload, 2048);
  const signature = decode(envelope.signature, 86);
  if (!bytes || signature?.length !== 64 || !verify(null, bytes, key, signature)) return null;
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (
    !exactFields(value, FIELD_ORDER) ||
    !Buffer.from(
      JSON.stringify(Object.fromEntries(FIELD_ORDER.map((field) => [field, value[field]])))
    ).equals(bytes) ||
    value.schema !== SCHEMA ||
    value.scope !== SCOPE ||
    value.accountId !== binding.accountId ||
    value.deviceId !== binding.deviceId ||
    value.sessionSha256 !== createHash('sha256').update(binding.token).digest('hex') ||
    !Number.isSafeInteger(value.issuedAt) ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.issuedAt < 1 ||
    value.issuedAt > now + MAX_FUTURE_SKEW_MS ||
    value.expiresAt <= value.issuedAt ||
    value.expiresAt - value.issuedAt > MAX_LIFETIME_MS ||
    now >= value.expiresAt
  )
    return null;
  return { accountId: value.accountId, expiresAt: value.expiresAt, issuedAt: value.issuedAt };
}

class OfflineWorkspaceLeaseStore {
  #loaded;
  #key;

  constructor({
    publicKey = OFFLINE_WORKSPACE_PUBLIC_KEY,
    encrypt,
    decrypt,
    clock = Date.now,
    monotonic = () => performance.now()
  } = {}) {
    this.#key = pinKey(publicKey);
    Object.assign(this, { encrypt, decrypt, clock, monotonic });
  }

  get enabled() {
    return !!this.#key && typeof this.encrypt === 'function' && typeof this.decrypt === 'function';
  }

  #binding(state) {
    return {
      accountId: state.user?.id,
      deviceId: state.deviceId,
      token: this.decrypt(state.token)
    };
  }

  #seal(envelope, observedAt) {
    const plain = JSON.stringify({ observedAt, envelope });
    const sealed = this.encrypt(plain);
    return typeof sealed === 'string' && sealed !== plain && sealed.length <= 8192 ? sealed : null;
  }

  admit(state, envelope) {
    if (!this.enabled || !state.token || state.user?.disabled === true) return null;
    try {
      const now = this.clock();
      const proof = verifyLease(this.#key, envelope, this.#binding(state), now);
      if (!proof || (this.read(state)?.issuedAt || 0) > proof.issuedAt) return null;
      return this.#seal(envelope, now);
    } catch {
      return null;
    }
  }

  #inspect(state) {
    const { token, deviceId, offlineWorkspaceLease: data } = state;
    const accountId = state.user?.id;
    if (
      !this.enabled ||
      !token ||
      state.user?.disabled === true ||
      typeof data !== 'string' ||
      !data ||
      data.length > 8192
    )
      return null;
    try {
      const now = this.clock();
      if (!Number.isSafeInteger(now) || now < 1) return null;
      let held = this.#loaded;
      if (
        held?.data !== data ||
        held.token !== token ||
        held.deviceId !== deviceId ||
        held.accountId !== accountId
      ) {
        const record = JSON.parse(this.decrypt(data));
        if (
          !exactFields(record, ['observedAt', 'envelope']) ||
          !Number.isSafeInteger(record.observedAt) ||
          record.observedAt < 1 ||
          now < record.observedAt
        )
          return null;
        const proof = verifyLease(this.#key, record.envelope, this.#binding(state), now);
        if (!proof) return null;
        held = this.#loaded = {
          proof,
          data,
          token,
          deviceId,
          accountId,
          record,
          wall: now,
          mono: this.monotonic()
        };
      }
      const effectiveNow = Math.max(now, held.wall + Math.floor(this.monotonic() - held.mono));
      return now < held.record.observedAt || effectiveNow >= held.proof.expiresAt
        ? null
        : { ...held, effectiveNow };
    } catch {
      return null;
    }
  }

  read(state) {
    return this.#inspect(state)?.proof || null;
  }

  checkpoint(state) {
    const held = this.#inspect(state);
    const now = this.clock();
    if (!held || now - held.record.observedAt < OBSERVATION_INTERVAL_MS) return null;
    try {
      return this.#seal(held.record.envelope, now);
    } catch {
      return null;
    }
  }
}

module.exports = { OfflineWorkspaceLeaseStore, MAX_LIFETIME_MS };
