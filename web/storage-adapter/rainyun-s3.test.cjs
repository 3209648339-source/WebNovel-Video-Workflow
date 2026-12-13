'use strict';

const assert = require('node:assert/strict');
const { RainyunS3Client, encodeObjectKey } = require('./rainyun-s3.cjs');

// Offline test using a throwaway signing secret.
const client = new RainyunS3Client({
  endpoint: 'https://storage.invalid',
  region: 'us-east-1',
  accessKey: 'TEST_ACCESS_KEY_ONLY',
  secretKey: require('node:crypto').randomBytes(32).toString('hex')
});

const fixedNow = new Date('2026-12-08T12:00:00.000Z');

// 1. Verify encodeObjectKey preserves path segments and encodes CJK/spaces cleanly
assert.equal(encodeObjectKey('/releases/墨鲤 2.5.9.exe'), 'releases/%E5%A2%A8%E9%B2%A4%202.5.9.exe');

// 2. Verify SigV4 header signing is deterministic and path-style
const signed = client.signHeaders({
  method: 'GET',
  bucket: 'demo-releases',
  key: 'releases/latest.json',
  now: fixedNow
});
assert.equal(signed.url, 'https://storage.invalid/demo-releases/releases/latest.json');
assert.match(
  signed.headers.Authorization,
  /^AWS4-HMAC-SHA256 Credential=TEST_ACCESS_KEY_ONLY\/20261208\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[a-f0-9]{64}$/
);

// 3. Verify 15-min Presigned GET URL for installer download (anti-leech)
const dl = client.presignGetUrl({
  bucket: 'demo-releases',
  key: 'releases/Shengjiang-Studio-3.8.9-Setup.exe',
  expiresSec: 900,
  downloadFilename: '墨鲤-v2.5.9-安装包.exe',
  now: fixedNow
});
assert.equal(dl.method, 'GET');
assert.equal(dl.expiresAt, '2026-12-08T12:15:00.000Z');
assert.ok(dl.url.includes('X-Amz-Expires=900'));
assert.ok(dl.url.includes('response-content-disposition='));
assert.ok(dl.url.includes('X-Amz-Signature='));

// 4. Verify Presigned PUT URL for H5 direct browser upload
const up = client.presignPutUrl({
  bucket: 'demo-workspace',
  key: 'users/u123/covers/cover-01.png',
  contentType: 'image/png',
  expiresSec: 600,
  now: fixedNow
});
assert.equal(up.method, 'PUT');
assert.equal(up.requiredHeaders['Content-Type'], 'image/png');
assert.ok(up.url.includes('X-Amz-SignedHeaders=content-type%3Bhost'));

// 5. Verify path traversal rejection
assert.throws(() => client.presignGetUrl({ bucket: 'demo-workspace', key: '../etc/passwd' }));
assert.throws(() => client.presignGetUrl({ bucket: 'INVALID_BUCKET', key: 'ok.png' }));

console.log('ALL_RAINYUN_S3_UNIT_TESTS_PASSED (5/5)');
