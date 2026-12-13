'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const { buildInputs } = require('./project-paths.json');
const rules = require('../build/release-content-policy.cjs');
const manifest = require('../package.json');
rules.assertWritingPackagingRules(manifest.build.files);
rules.assertCleanWritingCheckout(root);
for (const file of [manifest.main, 'app/server.cjs', 'app/core/host.cjs',
  'package-lock.json', ...buildInputs]) {
  const entry = fs.lstatSync(path.join(root, file));
  assert(entry.isFile() && !entry.isSymbolicLink(), 'Expected source file: ' + file);
}
console.log('Source layout OK');

