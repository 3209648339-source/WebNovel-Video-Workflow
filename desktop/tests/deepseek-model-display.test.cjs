'use strict';
// Official release annotation is display metadata, never a new API model or an
// availability promise for a relay. This suite makes no network or profile calls.
const test = require('node:test'),
  assert = require('node:assert/strict');
const { describeModel, configuredModelDisplay } = require('../app/core/provider-catalog.cjs');
const official = Object.freeze({
  vendorId: 'deepseek',
  protocol: 'openai',
  baseUrl: 'https://api.deepseek.com/v1'
});
const flash = 'deepseek-flash',
  oldName = 'DeepSeek-V4.1-Flash',
  currentName = 'DeepSeek-V4.1-Flash-1017';
const plain = (id, name) => ({ id, name });

test('configured models show the dated official alias, relay identity or a subsequently reported new name', () => {
  const p = { ...official, name: '我的工作配置', model: flash };
  assert.match(configuredModelDisplay(p).modelDisplayLabel, /DeepSeek-V4\.1-Flash-1017.*2026-10-17.*deepseek-flash/);
  const newer = configuredModelDisplay({ ...p, availableModels: [{ id: flash, name: 'DeepSeek-V5-Flash' }] });
  assert.match(newer.modelDisplayLabel, /DeepSeek-V5-Flash.*deepseek-flash/);
  assert(!newer.modelVersionNote);
  assert.deepEqual(configuredModelDisplay({ ...p, baseUrl: 'https://alias.invalid/v1' }), {});
  const relay = configuredModelDisplay({ ...p, vendorId: 'customrelay', baseUrl: 'https://relay.invalid/v1' });
  assert.match(relay.modelDisplayLabel, /deepseek-flash.*自定义中转调用 ID/);
  assert(!relay.modelDisplayLabel.includes('1017'));
});

test('official Flash live entry is labelled 1017 while retaining its callable ID and original server name', () => {
  const result = describeModel(official, flash, oldName);
  assert.equal(result.id, flash);
  assert.equal(result.name, currentName);
  assert.equal(result.serverName, oldName);
  assert.match(result.versionNote, /2026-10-17/);
  assert.match(result.versionNote, /deepseek-flash/);
  assert.match(result.versionNote, /不锁定版本/);
  assert.equal(result.docsUrl, 'https://api-docs.deepseek.com/updates/');
});

test('only equivalent official OpenAI roots receive the release annotation', () => {
  for (const baseUrl of [
    'https://api.deepseek.com',
    'https://api.deepseek.com/',
    'https://api.deepseek.com/v1',
    'https://api.deepseek.com/v1/',
    'https://API.DEEPSEEK.COM:443/v1'
  ]) {
    assert.equal(
      describeModel({ ...official, baseUrl }, flash, oldName).name,
      currentName,
      baseUrl
    );
  }
});

test('known current names and an ID-only model entry keep the same real model ID', () => {
  for (const name of [oldName, currentName, 'DeepSeek V4.1 Flash', 'deepseek-v4.1-flash', flash]) {
    const result = describeModel(official, flash, name);
    assert.equal(result.id, flash);
    assert.equal(result.name, currentName);
    assert.equal(result.serverName, name);
  }
  const withoutName = describeModel(official, flash);
  assert.equal(withoutName.serverName, flash);
  assert.equal(withoutName.id, flash);
});

test('annotation does not add a model or modify Pro, older alias IDs, or unknown IDs', () => {
  const live = [
      { id: flash, name: oldName },
      { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' }
    ],
    mapped = live.map((m) => describeModel(official, m.id, m.name));
  assert.equal(mapped.length, 2);
  assert.deepEqual(
    mapped.map((m) => m.id),
    live.map((m) => m.id)
  );
  assert.deepEqual(mapped[1], live[1]);
  for (const id of [
    'deepseek-v4-flash',
    'deepseek-v4-flash-vision-exp',
    'deepseek-v4.1-flash-1017',
    'deepseek1017',
    'future-model'
  ])
    assert.deepEqual(describeModel(official, id, id), plain(id, id));
  const onlyPro = [{ id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' }].map((m) =>
    describeModel(official, m.id, m.name)
  );
  assert.equal(onlyPro.length, 1);
  assert(!onlyPro.some((m) => m.id === flash));
});

test('a brand selection or familiar model name cannot label a custom, relay, or different protocol as official 1017', () => {
  for (const provider of [
    { ...official, vendorId: 'custom' },
    { ...official, vendorId: 'openrouter' },
    { ...official, vendorId: undefined },
    { ...official, protocol: 'anthropic' },
    { ...official, protocol: undefined },
    { ...official, baseUrl: 'https://relay.example/v1' },
    { ...official, baseUrl: 'http://127.0.0.1:8000/v1' }
  ])
    assert.deepEqual(describeModel(provider, flash, oldName), plain(flash, oldName));
});

function testUserUrl(withPassword) {
  const u = new URL('https://api.deepseek.com/v1');
  u.username = 'test';
  if (withPassword) u.password = require('node:crypto').randomUUID();
  return u.href;
}
test('lookalike hosts, nonstandard ports, credential URLs, query/hash bindings and custom paths are not official roots', () => {
  for (const baseUrl of [
    'https://api.deepseek.com.evil.example/v1',
    'https://evil-api.deepseek.com/v1',
    'https://api.deepseek.com./v1',
    'https://api.deepseek.com:8443/v1',
    'http://api.deepseek.com/v1',
    testUserUrl(false),
    testUserUrl(true),
    'https://api.deepseek.com/v1?token=example',
    'https://api.deepseek.com/v1#other',
    'https://api.deepseek.com/proxy/v1',
    'https://api.deepseek.com/v10',
    'https://api.deepseek.com/v1//',
    'https://api.deepseek.com/anthropic',
    'https://api.deepseek.com/v1/models',
    'not a URL'
  ])
    assert.deepEqual(
      describeModel({ ...official, baseUrl }, flash, oldName),
      plain(flash, oldName),
      baseUrl
    );
});

test('a future or different server-announced name is never overwritten by this dated release', () => {
  for (const name of [
    'DeepSeek-V4.2-Flash',
    'DeepSeek-V4.1-Flash-1101',
    'DeepSeek-V5-Flash',
    'Vendor-specific Flash',
    'DeepSeek-V4.1-Flash-1017-Preview',
    ''
  ]) {
    assert.deepEqual(describeModel(official, flash, name), plain(flash, name));
  }
});

test('display descriptions do not mutate the input binding or share writable result objects', () => {
  const binding = { ...official },
    before = JSON.stringify(binding),
    one = describeModel(binding, flash, oldName);
  one.name = 'changed';
  one.serverName = 'changed';
  assert.equal(JSON.stringify(binding), before);
  const two = describeModel(binding, flash, oldName);
  assert.equal(two.name, currentName);
  assert.equal(two.serverName, oldName);
  for (const provider of [null, undefined, {}, { baseUrl: 'not a URL' }])
    assert.deepEqual(describeModel(provider, flash, oldName), plain(flash, oldName));
});
