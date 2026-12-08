#!/usr/bin/env node
/**
 * Install a built `.vsix` the way the README tells a user to, and prove it activates
 * (REQ-PKG-023).
 *
 * The requirement's acceptance is precise — "a CI job installs the produced VSIX with that
 * exact command into a downloaded VS Code and asserts the extension activates" — and the
 * reason is the one this project applies to every documented command: a README command
 * nobody has run is a guess in an authoritative voice.
 *
 * Two things are proved that packaging alone cannot:
 *
 * - **`code --install-extension <file>.vsix` accepts the artifact.** `vsce package` can
 *   produce a file the CLI rejects — an unsupported `engines` range, a manifest field the
 *   installer validates and the packager does not.
 * - **The installed extension activates.** Everything else in this repository runs the
 *   extension from source through `--extensionDevelopmentPath`, which reads `out/` off the
 *   disk it was built on. Nothing else loads the *bundle* the way a user's VS Code does, so
 *   a bundling defect — a missing external, a `require` esbuild could not resolve — would
 *   reach a user through the one path no test took.
 *
 * The isolation flags are additions to the README's command, not part of it: `--extensions-dir`
 * and `--user-data-dir` keep a CI runner's VS Code and a developer's own install out of each
 * other's way. `INSTALL_COMMAND` below is the part the README must match, and `UT-PKG-023`
 * compares them.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests,
} from '@vscode/test-electron';
import { sharedVSCode } from './test-cache.mjs';
import { ensureOffscreen } from './offscreen.mjs';
import { isolatedEnv } from './test-env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The documented command, as the README must spell it. See `UT-PKG-023`. */
export const INSTALL_COMMAND = 'code --install-extension gongjubao-<version>.vsix';

// The activation check opens a real VS Code; on a private display, never the desktop.
ensureOffscreen();

const archive = process.argv[2];
// `--companion <vsix>`: the WSL companion is installed beside it and asked once (REQ-ARC-045).
const companionAt = process.argv.indexOf('--companion');
const companion = companionAt > 0 ? process.argv[companionAt + 1] : undefined;
for (const file of [archive, ...(companionAt > 0 ? [companion] : [])]) {
  if (!file || !existsSync(file)) {
    console.error(`usage: node tools/check-install.mjs <path to .vsix> [--companion <path to companion .vsix>]\n  no such file: ${file}`);
    process.exit(2);
  }
}

const extensions = mkdtempSync(join(tmpdir(), 'gongjubao-ext-'));
const userData = mkdtempSync(join(tmpdir(), 'gongjubao-user-'));
// testiso: the installed extension's git reads the fixture, not the developer's config (REQ-TST-021).
const env = isolatedEnv(join(userData, 'gitenv'));

try {
  // REQ-TST-063: the shared stable build, or this checkout's own with the cache off.
  const executable = (await sharedVSCode('stable')) ?? await downloadAndUnzipVSCode();
  const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(executable);
  const isolate = ['--extensions-dir', extensions, '--user-data-dir', userData];

  console.log(`installing ${archive} …`);
  execFileSync(cli, [...cliArgs, ...isolate, '--install-extension', resolve(archive)], {
    stdio: 'inherit',
  });
  if (companion) execFileSync(cli, [...cliArgs, ...isolate, '--install-extension', resolve(companion)], { stdio: 'inherit' });

  // **The control.** `--install-extension` exits zero on a `.vsix` it declined to install in
  // some versions, so the install is confirmed by asking what is installed rather than by
  // the exit code. Without this the whole job passes on an empty extensions directory.
  const listed = spawnSync(cli, [...cliArgs, ...isolate, '--list-extensions'], { encoding: 'utf8' });
  const installed = listed.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!installed.includes('wireless-cable.gongjubao') || (companion && !installed.includes('wireless-cable.gongjubao-companion'))) {
    console.error(`FAILURE: after --install-extension, --list-extensions reports `
      + `${installed.length ? installed.join(', ') : 'nothing'}`);
    process.exit(1);
  }
  console.log(`installed: ${installed.join(', ')}`);

  // Activation, in a window that loads the *installed* extension — no
  // `--extensionDevelopmentPath`, which is what every other tier here uses and what would
  // make this test load `out/` instead of the bundle inside the archive.
  // **No `extensionDevelopmentPath`**, and that is the point rather than an omission. Passing
  // one makes VS Code load the repository as an extension, which *shadows the installed
  // copy* — the first run of this check did exactly that and the probe's path assertion
  // caught it, reporting that the extension had loaded from the working tree. A check that
  // installs an artifact and then tests the source is a check that cannot fail.
  //
  // The key is **omitted rather than set to an empty array**, and the difference is not
  // cosmetic. `runTest.js` spreads an array and interpolates anything else, so omitting it
  // sends `--extensionDevelopmentPath=undefined` — VS Code logs "Error scanning extensions
  // at /undefined", ignores it, and runs the tests. An empty array sends the flag not at
  // all, and the window then never runs them or exits: measured at 500 s and killed, twice,
  // against a 90 s run when the flag is present-and-nonsense. A stray log line is the better
  // of the two, and it is left in place rather than silenced so the next person sees why.
  await runTests({
    vscodeExecutablePath: executable,
    extensionTestsPath: join(ROOT, 'tools', 'activation-probe.cjs'),
    launchArgs: [...isolate, '--disable-workspace-trust', '--force-disable-user-env'],
    extensionTestsEnv: { ...env, ...(companion ? { GONGJUBAO_EXPECT_COMPANION: '1' } : {}) },
  });

  console.log('install checks passed — the packaged extension installs and activates.');
} finally {
  rmSync(extensions, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
}
