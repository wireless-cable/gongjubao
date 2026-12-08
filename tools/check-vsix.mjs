#!/usr/bin/env node
/**
 * Validate a built `.vsix` — the packaged bytes, not the working tree
 * (REQ-PKG-011, REQ-PKG-026, REQ-PKG-019).
 *
 * `tools/check-package.mjs` already compares `vsce ls` against the snapshot, and that runs
 * on every `npm run check`. This is the other end of the same question: `vsce ls` says what
 * *would* be packaged from this checkout, and a release is distributed as a file. The two
 * agree today; a `.vscodeignore` change, a packaging flag, or a different `vsce` could make
 * them disagree, and only this side is what a user installs.
 *
 * It is also REQ-PKG-019's "validate on every release, gate or no gate". The requirement
 * asks for `vsce publish --dry-run` equivalent validation, and **that flag does not exist** —
 * checked against `@vscode/vsce` 3.9.2, whose `publish --help` lists no dry run, as does
 * `ovsx publish`. Opening the artifact is the available equivalent.
 *
 * Reads the archive with `unzip`, which is on every runner this job uses and on every
 * developer machine that is not Windows. That is a deliberate limit rather than an
 * oversight: the job it belongs to is `ubuntu-latest`, and a pure-Node zip reader is sixty
 * lines of central-directory parsing to replace one line — see REQ-PKG-013 for why the
 * release is Linux-packaged anyway.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const archive = process.argv[2];

if (!archive || !existsSync(archive)) {
  console.error(`usage: node tools/check-vsix.mjs <path to .vsix>\n  no such file: ${archive}`);
  process.exit(2);
}

const problems = [];

/** Every path inside the archive, in the order `unzip` lists them. */
const listing = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' })
  .split('\n').map((line) => line.trim()).filter(Boolean);

/** One file's contents, as text. */
const read = (path) => execFileSync('unzip', ['-p', archive, path], { encoding: 'utf8' });

// Everything a `.vsix` ships lives under `extension/`, plus two archive-format files that
// `vsce` writes and the snapshot records. The snapshot is written in `vsce ls` form —
// paths relative to the extension root — so the prefix comes off before comparing.
const shipped = listing
  .filter((path) => path.startsWith('extension/'))
  .map((path) => path.slice('extension/'.length))
  .sort();

/**
 * The three files `vsce` **renames on the way into the archive**.
 *
 * Found by this checker's first run, and it is the whole reason the checker exists: `vsce
 * ls` — which is what the snapshot records — reports `README.md`, `CHANGELOG.md` and
 * `LICENSE`, and the archive contains `readme.md`, `changelog.md` and `LICENSE.txt`. The
 * gate that reads `vsce ls` could never have seen that, because it never opens the file a
 * user installs.
 *
 * It is `vsce`'s own behaviour and not a defect: `out/package.js` hard-codes
 * `extension/readme.md` and `extension/changelog.md` as the destination paths, because the
 * Marketplace looks for those exact names, and the licence is normalised to one of
 * `LICENSE`, `LICENSE.md` or `LICENSE.txt`. Mapped rather than tolerated — a wildcard here
 * would let a genuinely missing readme through.
 */
const PACKAGED_AS = new Map([
  ['README.md', 'readme.md'],
  ['CHANGELOG.md', 'changelog.md'],
  ['LICENSE', 'LICENSE.txt'],
]);

// `--snapshot <file>`: the companion's .vsix is held to its own list (REQ-ARC-045).
const snapshotAt = process.argv.indexOf('--snapshot');
const snapshot = readFileSync(snapshotAt > 0 ? resolve(process.argv[snapshotAt + 1]) : join(ROOT, 'tests', 'vsix-files.snapshot'), 'utf8')
  .split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
  .map((path) => PACKAGED_AS.get(path) ?? path).sort();

// REQ-PKG-011: an accidental inclusion fails the build. Reported in both directions,
// because a file that silently *stopped* shipping is the worse of the two failures — the
// extension would install and do nothing.
for (const path of shipped) {
  if (!snapshot.includes(path)) problems.push(`packaged but not in the snapshot: ${path}`);
}
for (const path of snapshot) {
  if (!shipped.includes(path)) problems.push(`in the snapshot but not packaged: ${path}`);
}

const manifest = JSON.parse(read('extension/package.json'));

// REQ-PKG-026: a packaged extension carrying `enabledApiProposals` cannot function from
// either registry. `UT-ARC-011` asserts it of the source manifest; this asserts it of the
// one that shipped, which is the copy the Marketplace reads.
if ('enabledApiProposals' in manifest) {
  problems.push('the packaged manifest declares enabledApiProposals, which REQ-PKG-026 forbids');
}

// REQ-PKG-010's acceptance, against the artifact: one extension entry file plus webview
// assets. The entry has to exist under the name the manifest points at, or the extension
// installs and fails to activate with an error naming a path nobody can see.
const entry = (manifest.main ?? '').replace(/^\.\//, '');
if (!entry) problems.push('the packaged manifest has no `main`');
else if (!shipped.includes(entry)) problems.push(`\`main\` is ${entry}, which is not in the package`);

// REQ-PKG-011 names these explicitly. Asserted as prefixes rather than by counting, so a
// new file under any of them is caught rather than only the ones that exist today.
for (const prefix of ['src/', 'out/test/', 'tests/', '.vscode-test/', 'node_modules/']) {
  const found = shipped.filter((path) => path.startsWith(prefix));
  if (found.length > 0) problems.push(`${found.length} file(s) under ${prefix}: ${found.slice(0, 3).join(', ')}`);
}

if (problems.length > 0) {
  console.error(`FAILURE: ${archive} is not a package this project would publish\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(`vsix checks passed — ${shipped.length} files, matching the snapshot; `
  + `entry ${entry}; no proposed APIs.`);
