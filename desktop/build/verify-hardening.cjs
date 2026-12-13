'use strict';
// Read-only verification of the built Windows executable and its exact ASAR.
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  assert = require('node:assert/strict');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
const asar = require('@electron/asar'),
  { NtExecutable, NtExecutableResource } = require('resedit');
const EXPECTED = Object.freeze({
  RunAsNode: false,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  EnableEmbeddedAsarIntegrityValidation: true,
  OnlyLoadAppFromAsar: true,
  EnableCookieEncryption: true,
  GrantFileProtocolExtraPrivileges: false
});
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function readPeResources(bytes) {
  // This is read-only PE parsing. Publisher trust is verified separately by Windows.
  return NtExecutableResource.from(NtExecutable.from(bytes, { ignoreCert: true })).entries;
}

function assertHardening(wire, resources, headerString) {
  const fuses = {};
  assert.equal(wire.version, '1');
  for (const [name, enabled] of Object.entries(EXPECTED)) {
    assert.equal(wire[FuseV1Options[name]], enabled ? 49 : 48, 'Unexpected release fuse: ' + name);
    fuses[name] = enabled;
  }
  const entries = resources.filter(
    (e) =>
      String(e.type).toUpperCase() === 'INTEGRITY' && String(e.id).toUpperCase() === 'ELECTRONASAR'
  );
  assert.equal(entries.length, 1, 'Exactly one embedded ASAR integrity resource is required');
  const integrity = JSON.parse(Buffer.from(entries[0].bin).toString('utf8')),
    expected = sha(headerString),
    record = integrity.find(
      (e) => e.file.replaceAll('\\', '/').toLowerCase() === 'resources/app.asar'
    );
  assert(record, 'Embedded resource has no app.asar record');
  assert.equal(record.alg.toLowerCase(), 'sha256');
  assert.equal(
    record.value.toLowerCase(),
    expected,
    'Executable ASAR header hash does not match the actual archive'
  );
  return { fuses, asarHeaderSha256: expected };
}
async function verify(appDir, executableName = '墨鲤.exe') {
  assert(
    ['墨鲤.exe', 'REIGNIX.exe', '墨笔出海.exe', '生姜自媒体.exe'].includes(executableName),
    'Unsupported application executable'
  );
  const directory = path.resolve(appDir),
    exe = path.join(directory, executableName),
    archive = path.join(directory, 'resources/app.asar');
  assert(fs.existsSync(exe) && fs.existsSync(archive), 'Windows package is incomplete');
  const wire = await getCurrentFuseWire(exe);
  const executableBytes = fs.readFileSync(exe);
  const resources = readPeResources(executableBytes);
  const { fuses, asarHeaderSha256: expected } = assertHardening(
    wire,
    resources,
    asar.getRawHeader(archive).headerString
  );
  const report = {
    pass: true,
    checkedAt: new Date().toISOString(),
    appDir: directory,
    fuses,
    asarHeaderSha256: expected,
    executableSha256: sha(executableBytes),
    archiveSha256: sha(fs.readFileSync(archive)),
    scope:
      'Binary fuse readback + PE embedded ASAR header binding; not encryption or anti-reversing guarantee'
  };
  return report;
}
async function afterAllArtifactBuild(context) {
  const report = await verify(path.join(context.outDir, 'win-unpacked'));
  fs.writeFileSync(
    path.join(context.outDir, 'hardening-verification.json'),
    JSON.stringify(report, null, 2) + '\n'
  );
  console.log('Release hardening verified: required fuses and executable/ASAR binding');
  return [];
}
module.exports = afterAllArtifactBuild;
module.exports.verify = verify;
module.exports.EXPECTED = EXPECTED;
module.exports.assertHardening = assertHardening;
module.exports.readPeResources = readPeResources;
if (require.main === module)
  verify(
    process.argv[2] || path.join(require('../scripts/project-paths.cjs').releaseDir, 'win-unpacked')
  )
    .then((r) => {
      if (process.argv[3])
        fs.writeFileSync(path.resolve(process.argv[3]), JSON.stringify(r, null, 2) + '\n');
      console.log(JSON.stringify(r));
    })
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
