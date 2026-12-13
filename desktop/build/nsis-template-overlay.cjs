'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function replaceChecked(file, pattern, replacement, expected) {
  const original = fs.readFileSync(file, 'utf8');
  assert.equal(
    [...original.matchAll(pattern)].length,
    expected,
    'electron-builder changed its NSIS template: ' + path.basename(file)
  );
  fs.writeFileSync(file, original.replace(pattern, replacement));
}

function prepareNsisTemplates(source, scratchRoot) {
  fs.mkdirSync(scratchRoot, { recursive: true });
  const parent = fs.realpathSync(scratchRoot);
  const overlay = fs.mkdtempSync(path.join(parent, 'reignix-nsis-'));
  const dispose = () => {
    assert.equal(path.dirname(overlay), parent);
    assert.match(path.basename(overlay), /^reignix-nsis-/);
    fs.rmSync(overlay, { recursive: true, force: true });
  };
  try {
    fs.cpSync(source, overlay, { recursive: true });
    // REIGNIX has its own signed-update client. The Electron updater base copy
    // is unused and would duplicate the full installer on %LOCALAPPDATA%.
    replaceChecked(
      path.join(overlay, 'include', 'installer.nsh'),
      /^[ \t]*!insertmacro copyFile "\$EXEPATH" "\$LOCALAPPDATA\\\$\{APP_INSTALLER_STORE_FILE\}"\r?\n/gm,
      '',
      1
    );
    // The stock mode setter also runs when the interactive user changes modes.
    // Retain its registry and /D behavior, extending only its implicit default.
    const defaultInstall = (registryFolder) =>
      [
        '    !ifndef BUILD_UNINSTALLER',
        '      ${If} $R0 == ""',
        '      ${AndIf} $' + registryFolder + ' == ""',
        '      ${AndIfNot} ${isUpdated}',
        '        Call MobiPreferNonSystemInstall',
        '      ${EndIf}',
        '    !endif'
      ].join('\n');
    let mode = 0;
    replaceChecked(
      path.join(overlay, 'multiUser.nsh'),
      /    \$\{If\} \$R0 != ""\r?\n      StrCpy \$INSTDIR \$R0\r?\n    \$\{endif\}/g,
      (explicit) =>
        explicit +
        '\n' +
        defaultInstall(['perUserInstallationFolder', 'perMachineInstallationFolder'][mode++]),
      2
    );
    return { directory: overlay, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

module.exports = { prepareNsisTemplates };
