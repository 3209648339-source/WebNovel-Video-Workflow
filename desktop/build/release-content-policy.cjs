'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sourceRoot, privateDirectories, files } = require('./private-craft-policy.json');

const privateRoots = privateDirectories.map((directory) => sourceRoot + '/' + directory);
const normalize = (name) =>
  name
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();

function isPrivateWritingPath(name) {
  const candidate = normalize(name);
  return privateRoots.some((root) => candidate === root || candidate.startsWith(root + '/'));
}

function assertWritingPackagingRules(patterns) {
  assert(Array.isArray(patterns), 'Desktop build file rules must be explicit');
  const expected = privateRoots.flatMap((root) => ['!' + root, '!' + root + '/**/*']);
  for (const pattern of expected)
    assert(patterns.includes(pattern), 'Desktop build lacks a private writing exclusion');
}

function assertNoPrivateWritingPaths(paths) {
  assert(
    !paths.some(isPrivateWritingPath),
    'Private writing files are present in the desktop archive'
  );
}

function assertCleanWritingCheckout(root) {
  const core = path.join(root, sourceRoot);
  const entries = fs.readdirSync(core);
  assert(
    !entries.some((entry) => isPrivateWritingPath(sourceRoot + '/' + entry)),
    'Hosted Mac source must exclude private writing directories before checkout'
  );
}

function publicApplicationFiles(root) {
  assert(
    fs.lstatSync(path.join(root, 'app')).isDirectory(),
    'The application source is unavailable'
  );
  const files = [];
  const directories = ['app'];
  while (directories.length) {
    const directory = directories.pop();
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = directory + '/' + entry.name;
      if (isPrivateWritingPath(name)) continue;
      if (entry.isDirectory()) {
        directories.push(name);
      } else {
        assert(entry.isFile(), 'Unexpected link in the app source');
        files.push(name);
      }
    }
  }
  assert(files.length > 0, 'The public application source is empty');
  return files.sort();
}

function assertApplicationFileSet(source, archive) {
  assert(
    source.length === archive.length && source.every((name, index) => name === archive[index]),
    'The application source file inventory differs'
  );
}

function privateWritingDocuments(root) {
  const directory = path.join(root, sourceRoot);
  return files.map((name) => {
    const file = path.join(directory, name);
    assert(fs.lstatSync(file).isFile(), 'Private writing source is not an ordinary file');
    assert.equal(fs.realpathSync(file), file, 'Private writing source path is redirected');
    const bytes = fs.readFileSync(file);
    assert(bytes.length > 0, 'Private writing source document is empty');
    return bytes;
  });
}

function assertNoPrivateWritingDocument(bytes, documents) {
  assert(
    !documents.some((document) => bytes.includes(document)),
    'Private writing source text is present in a desktop archive entry'
  );
}

module.exports = {
  isPrivateWritingPath,
  assertWritingPackagingRules,
  assertNoPrivateWritingPaths,
  assertCleanWritingCheckout,
  publicApplicationFiles,
  assertApplicationFileSet,
  privateWritingDocuments,
  assertNoPrivateWritingDocument
};
