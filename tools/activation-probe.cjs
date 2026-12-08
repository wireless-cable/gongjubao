/**
 * The activation half of REQ-PKG-023, run inside a VS Code that has the `.vsix` installed.
 *
 * Deliberately tiny and deliberately not a mocha suite: everything it can usefully say is
 * "the installed extension is there and its `activate` resolved". Anything more would be
 * re-testing behaviour tiers 1 to 3 already cover, against a slower and less debuggable
 * harness.
 *
 * `.cjs` because `extensionTestsPath` is `require`d by the test runner, which is CommonJS.
 */

const assert = require('node:assert/strict');
const vscode = require('vscode');

exports.run = async function run() {
  const extension = vscode.extensions.getExtension('wireless-cable.gongjubao');
  assert.ok(extension, 'the installed extension is not visible to the window that loaded it');

  // **From the extensions directory, not from source.** If this resolved to the development
  // copy the whole check would be circular, so the path is asserted: an installed extension
  // lives under the `--extensions-dir` the CLI wrote to, in a `<publisher>.<name>-<version>`
  // folder, and a development one is the repository root.
  const path = extension.extensionUri.fsPath;
  assert.ok(/wireless-cable\.gongjubao-\d+\.\d+\.\d+/.test(path),
    `the extension loaded from ${path}, which is not an installed copy`);

  await extension.activate();
  assert.equal(extension.isActive, true, 'activate() resolved but the extension is not active');

  // The bundle is what was loaded, so the exported API is the honest proof it ran: a
  // `require` esbuild could not resolve throws during activation, and `isActive` alone would
  // not distinguish "activated" from "activated and immediately failed".
  assert.ok(extension.exports, 'the extension activated without exporting its API');
  assert.ok(extension.exports.repositories, 'the exported API has no repository manager');

  // REQ-ARC-045: when the release installs the WSL companion too, it answers from its installed
  // copy (an installed `<publisher>.<name>-<version>` folder, like the extension above).
  const companion = vscode.extensions.getExtension('wireless-cable.gongjubao-companion');
  // Installed with `--companion`, it must be there: a skipped check would pass on a missing one.
  if (process.env.GONGJUBAO_EXPECT_COMPANION === '1') assert.ok(companion, 'the companion was installed but is not visible');
  if (companion) {
    assert.ok(/wireless-cable\.gongjubao-companion-\d+\.\d+\.\d+/.test(companion.extensionUri.fsPath),
      `the companion loaded from ${companion.extensionUri.fsPath}, which is not an installed copy`);
    const answer = await vscode.commands.executeCommand('gongjubaoCompanion.theme');
    assert.equal(answer && answer.protocol, 1, `the installed companion answered ${JSON.stringify(answer)}`);
  }
};
