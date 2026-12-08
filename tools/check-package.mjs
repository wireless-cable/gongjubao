#!/usr/bin/env node
/**
 * The packaging gate (REQ-PKG-001…005, REQ-PKG-028, REQ-CI-004).
 *
 * @covers REQ-PKG-001, REQ-PKG-002, REQ-PKG-004, REQ-PKG-005, REQ-PKG-028, REQ-DIF-076
 *
 * Runs `vsce package` and compares the resulting file list with the committed snapshot.
 * Packaging succeeding is not enough on its own: a `.vscodeignore` mistake that silently
 * ships `src/**`, or drops the README, still packages.
 *
 * REQ-PKG-028 adds the check the snapshot cannot make: the manifest is read back **out of the
 * archive** and must carry no proposed API, because "the tree was clean when we built" is a
 * weaker claim than "the artifact shipped clean", and it is the second one a user is affected
 * by. There is no proposed-API variant (REQ-DIF-076): the side-by-side diff stages by block without it.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { stableProblems } from './variant.mjs';
import { zipEntry, unbundledRequires } from './vsix.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const update = process.argv.includes('--update');

// covmap: `vsce package` runs `vscode:prepublish`, the production build: minified, and no source map. It is left
// in `out/` for whatever runs next, and v0.11.14's release ran tier 2 on it after `npm run check`, so c8 could not
// map the bundle back to `src/` (host lines 11.68 %). The development build goes back on every exit, a failed
// gate's too (`fail` calls `process.exit`).
process.once('exit', () => execFileSync('node', [join(ROOT, 'tools', 'build.mjs')], { cwd: ROOT, stdio: 'ignore' }));

/**
 * The two packages this repository builds, each held to every rule below: GongJuBao, and the
 * WSL companion in companion/ (REQ-ARC-045), packaged on its own with its own snapshot.
 */
const PACKAGES = [
  { label: 'gongjubao', dir: ROOT, snapshot: join(ROOT, 'tests', 'vsix-files.snapshot') },
  { label: 'gongjubao-companion', dir: join(ROOT, 'companion'), snapshot: join(ROOT, 'tests', 'companion-vsix-files.snapshot') },
];

const run = (cwd, ...args) =>
  execFileSync('npx', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Line endings vary by platform; the file list does not. */
const lines = (text) => text.trim().split(/\r?\n/);

const fail = (...message) => {
  for (const line of message) console.error(line);
  process.exit(1);
};

/** The manifest as it actually shipped, read out of the `.vsix` rather than off disk. */
async function packagedManifest(vsix) {
  const entry = zipEntry(readFileSync(vsix), 'extension/package.json');
  // A `.vsix` without its manifest is not a thing vsce produces, so this is a gate failure
  // rather than a skip: it means the archive is not what we think it is.
  if (!entry) fail(`FAILURE: ${vsix} contains no extension/package.json`);
  return JSON.parse(entry.toString('utf8'));
}

/**
 * Package the extension and hold it to every rule.
 *
 * @returns {Promise<{files: string[], bytes: number}>}
 */
async function packageIt(dir, label) {
  // A directory of its own: two gates at once (two lock slots) sharing `<tmpdir>/<label>-gate.vsix` would read each
  // other's half-written archive, `not a zip`.
  // Removed on exit, which `fail` reaches too (it calls `process.exit`, past any `finally`).
  const own = mkdtempSync(join(tmpdir(), `${label}-gate-`));
  process.once('exit', () => rmSync(own, { recursive: true, force: true }));
  const vsix = join(own, `${label}-gate.vsix`);
  let output;
  try {
    // REQ-PKG-005: no --allow-star-activation. If activationEvents regained "*", this fails.
    // The companion has no node_modules of its own: its bundle carries what it needs.
    output = run(dir, 'vsce', 'package', '--no-git-tag-version', '--no-update-package-json',
      ...(dir === ROOT ? [] : ['--no-dependencies']), '--out', vsix);
  } catch (error) {
    fail('FAILURE: vsce package did not succeed\n',
      String(error.stdout ?? '') + String(error.stderr ?? ''));
  }

  // REQ-PKG-001: no warnings other than ones explicitly waived — and none are.
  const warnings = output.split('\n').filter((line) => /WARNING/i.test(line));
  if (warnings.length) {
    fail('FAILURE: vsce package emitted unwaived warnings\n',
      ...warnings.map((warning) => `  ${warning.trim()}`));
  }

  // REQ-PKG-028: the claim that matters is about the artifact, not about the tree.
  const shipped = await packagedManifest(vsix);
  const problems = stableProblems(shipped);
  if (problems.length) {
    fail('FAILURE: the packaged manifest carries a proposed API (REQ-PKG-026, REQ-PKG-028)\n',
      ...problems.map((problem) => `  ${problem}`));
  }

  // Sorted: vsce 3 listed in walk order and vsce 4 sorts, with the same 23 files (measured). The gate is about *which* files ship; their order means nothing.
  return { files: lines(run(dir, 'vsce', 'ls', ...(dir === ROOT ? [] : ['--no-dependencies']))).sort(), bytes: statSync(vsix).size };
}

for (const { label, dir, snapshot: SNAPSHOT } of PACKAGES) {
const stable = await packageIt(dir, label);

if (update) {
  writeFileSync(SNAPSHOT, `${stable.files.join('\n')}\n`);
  console.log(`wrote ${SNAPSHOT}`);
  continue;
}

// An absent snapshot is a failure, not an invitation to write one.
//
// Written as `if (update || !existsSync(SNAPSHOT))`, deleting the snapshot would turn the
// gate off: it would write whatever the tree packages, print "wrote …" and exit 0. A gate that re-baselines itself when its baseline goes missing
// cannot fail on the one input it exists to catch — a `.vscodeignore` mistake arriving in
// the same change that loses the snapshot.
if (!existsSync(SNAPSHOT)) {
  fail(`FAILURE: ${SNAPSHOT} is missing.\n`,
    'The packaged file list has no baseline to compare against, so this gate',
    'would pass whatever the tree happens to ship. Restore the snapshot from',
    'version control, or — if the tree really is the intended contents —',
    're-create it deliberately with `node tools/check-package.mjs --update`.');
}

const expected = lines(readFileSync(SNAPSHOT, 'utf8')).sort();
if (stable.files.join('\n') !== expected.join('\n')) {
  console.error(`FAILURE: the packaged file list of ${label} has drifted from ${SNAPSHOT.slice(ROOT.length + 1)}\n`);
  const actual = new Set(stable.files);
  const before = new Set(expected);
  for (const file of actual) if (!before.has(file)) console.error(`  + ${file}`);
  for (const file of before) if (!actual.has(file)) console.error(`  - ${file}`);
  fail('\nIf the change is intended, re-run with --update and commit the snapshot.');
}

// REQ-PKG-004: all three must actually be in the package, not merely present on disk.
for (const required of ['README.md', 'LICENSE', 'CHANGELOG.md']) {
  if (!stable.files.includes(required)) {
    fail(`FAILURE: ${required} is not packaged (REQ-PKG-004)`);
  }
}

// --- CI-PKG-010: the ceiling and the exclusions (REQ-PERF-009) --------------------
//
// Stated as its own rule rather than left to the snapshot, because the snapshot can be
// re-created with --update. These two cannot be re-baselined: 5 MB is the number the
// requirement fixes, and a `src/` entry is never an intended contents change.
const FORBIDDEN = [/^src\//, /^node_modules\//, /^out\/test\//, /\.map$/, /^tsconfig/];
const shipped = stable.files.filter((file) => FORBIDDEN.some((pattern) => pattern.test(file)));
if (shipped.length) {
  fail('FAILURE: the package ships files it must not (REQ-PERF-009)\n',
    ...shipped.map((file) => `  ${file}`));
}

// REQ-PKG-010: every bundle is whole — a `require` left in one for anything but `vscode` or a
// Node builtin is a module the installed extension does not have (66630a5: no activation).
const leftOut = stable.files.filter((file) => /^out\/[^/]+\.js$/.test(file))
  .flatMap((file) => unbundledRequires(readFileSync(join(dir, file), 'utf8')).map((name) => `  ${file}: require("${name}")`));
if (leftOut.length) fail('FAILURE: a bundle requires modules it does not carry (REQ-PKG-010)\n', ...leftOut);

const CEILING = 5 * 1024 * 1024;
if (stable.bytes > CEILING) {
  fail(`FAILURE: the .vsix is ${(stable.bytes / 1024 / 1024).toFixed(2)} MB, over the 5 MB ceiling (REQ-PERF-009)`);
}

console.log(`packaging gate passed for ${label} — ${stable.files.length} files, matching the snapshot;`
  + ` ${(stable.bytes / 1024).toFixed(0)} KB of the 5 MB ceiling.`);
console.log('  the manifest read back out of the archive carries no proposed API (REQ-PKG-028).');
}
