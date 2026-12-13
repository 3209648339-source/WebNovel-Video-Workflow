'use strict';

// All build entrypoints use the same external output directory.
const { build, version } = require('../package.json');
const { releaseDir, tempRoot } = require('../scripts/project-paths.cjs');
const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil.js');
const { prepareNsisTemplates } = require('./nsis-template-overlay.cjs');
const { assertWritingPackagingRules } = require('./release-content-policy.cjs');

assertWritingPackagingRules(build.files);

const overlay = prepareNsisTemplates(nsis.nsisTemplatesDir, tempRoot);
nsis.nsisTemplatesDir = overlay.directory;
process.once('exit', overlay.dispose);

const approvedSigner = process.env.REIGNIX_WINDOWS_SIGNER_THUMBPRINT;
const config = {
  ...build,
  directories: { ...build.directories, output: releaseDir }
};
if (approvedSigner !== undefined) {
  if (process.platform !== 'win32' || !/^[a-fA-F0-9]{40}$/.test(approvedSigner))
    throw new Error('Windows release signing requires a certificate-store thumbprint');
  config.forceCodeSigning = true;
  config.win = {
    ...build.win,
    signExecutable: true,
    // Preserve the distributed media runtimes and other third-party executables byte for byte.
    signExts: [
      '!.exe',
      `${build.productName}.exe`,
      `REIGNIX-${version}-Setup.exe`,
      `REIGNIX-${version}-Setup.__uninstaller.exe`
    ],
    signtoolOptions: {
      ...build.win.signtoolOptions,
      certificateSha1: approvedSigner.toUpperCase(),
      signingHashAlgorithms: ['sha256']
    }
  };
}
module.exports = config;
