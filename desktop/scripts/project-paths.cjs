'use strict';
// Shared directory policy; loading it never creates, installs, or publishes anything.
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const policy = require('./project-paths.json');
function canonical(value) {
  let current = path.resolve(value),
    suffix = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    assert.notEqual(parent, current, 'No existing path ancestor');
    suffix.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync.native(current), ...suffix);
}
function contains(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
function artifactChild(parent, name) {
  const child = path.join(parent, name);
  assert(path.relative(child, canonical(child)) === '', 'Redirected artifact path: ' + child);
  return child;
}
function resolvePaths({ env = process.env, root = path.resolve(__dirname, '..') } = {}) {
  root = canonical(root);
  const requireDataDrive = (value, label) => {
    const drive = path.parse(value).root.slice(0, 2).toLowerCase();
    const system = (env.SystemDrive || 'C:').slice(0, 2).toLowerCase();
    assert(
      process.platform !== 'win32' || !['c:', system].includes(drive),
      label + ' must be on a non-system drive'
    );
    return value;
  };
  const external = (value, label) => {
    assert(path.isAbsolute(value), label + ' must be an absolute path');
    const p = canonical(value);
    assert(
      !contains(root, p) && !contains(p, root),
      label + ' must be separate from the source tree'
    );
    return requireDataDrive(p, label);
  };
  const artifactRoot = external(
    env.REIGNIX_ARTIFACT_ROOT || root + policy.artifactSiblingSuffix,
    'REIGNIX_ARTIFACT_ROOT'
  );
  const workspaceInstall = path.join(root, policy.installWorkspaceRelative);
  const configuredInstall = env.REIGNIX_INSTALL_ROOT || workspaceInstall;
  const installRoot =
    path.isAbsolute(configuredInstall) &&
    path.relative(canonical(configuredInstall), workspaceInstall) === ''
      ? requireDataDrive(workspaceInstall, 'REIGNIX_INSTALL_ROOT')
      : external(configuredInstall, 'REIGNIX_INSTALL_ROOT');
  assert(
    !contains(artifactRoot, installRoot) && !contains(installRoot, artifactRoot),
    'Installation and generated artifacts must be separate'
  );
  return {
    root,
    artifactRoot,
    releaseDir: artifactChild(artifactRoot, policy.releaseDirectory),
    qaRoot: artifactChild(artifactRoot, policy.qaDirectory),
    tempRoot: artifactChild(artifactRoot, policy.tempDirectory),
    cacheRoot: artifactChild(artifactRoot, policy.cacheDirectory),
    installRoot
  };
}
module.exports = {
  ...resolvePaths(),
  buildInputs: Object.freeze([...policy.buildInputs]),
  resolvePaths,
  artifactChild,
  contains
};
if (require.main === module) process.stdout.write(JSON.stringify(resolvePaths()) + '\n');
