#!/usr/bin/env node
/**
 * The tier-3 runner (REQ-TST-030, REQ-TST-033).
 *
 * A real runner, and now a real gate. The first cut printed a table of flows whose
 * surfaces were not built yet and exited zero — honest as prose, useless as a check: CI's
 * `tier 3 (ubuntu, xvfb)` job went green against zero assertions, and its readiness
 * column was hand-written, so it still claimed one surface existed after six had shipped.
 *
 * Both halves are fixed here. Readiness is read out of the handover notes, and a flow whose
 * surface is done but whose suite is missing fails the build unless it is written down as
 * owed in `tests/ui/pending.baseline` — a countdown, not an exemption.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { UI_FLOWS, UI_BASELINE_PATH, checkUiFlows, uiCodeVersion, uiSuites, runWindows, optionValue, uiWindowSteps } from './tiers.mjs';
import { PUBLIC_TREE } from './spec.mjs';
import { createScratchWorkspace, createLargeWorkspace, SCRATCH, LARGE } from './test-workspaces.mjs';
import { ensureOffscreen } from './offscreen.mjs';
import { isolatedEnv } from './test-env.mjs';
import { resultsDir } from './test-report.mjs';
import { shareExtest } from './test-cache.mjs';
import { tmpdir } from 'node:os';
import { tier3ReportOptions } from './coverage-merge.mjs';

// Tier 3's windows never on the desktop; run again under tools/offscreen.sh if needed.
ensureOffscreen();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUITE = join(ROOT, 'tests', 'ui');
const EXTENSIONS_DIR = join('.vscode-test', 'ui-extensions');

/**
 * `vscode-extension-tester` lives in the dev environment (`tools/dev-env`), not in the
 * root manifest: a plain `npm ci` builds and packages the extension without the 270-odd
 * packages that drive a VS Code through Chromedriver. `extest` is run by path, and the
 * suites under `tests/ui/` reach the package through `NODE_PATH`, because Node resolves
 * `require('vscode-extension-tester')` upward from `tests/ui/` and never looks in `tools/`.
 */
const DEV_ENV = join(ROOT, 'tools', 'dev-env', 'node_modules');
const EXTEST = join(DEV_ENV, 'vscode-extension-tester', 'out', 'cli.js');
// The engines floor for the gate, the newest with `--newest`; see `uiCodeVersion`.
const CODE_VERSION = uiCodeVersion(process.argv, JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')));
if (!existsSync(EXTEST)) {
  // A fresh worktree has none: install it here, about 4 s with npm's cache warm.
  console.error('tier 3 needs the dev environment: running `npm run install:dev` (tools/dev-env/package.json).');
  execFileSync('npm', ['run', 'install:dev'], { cwd: ROOT, stdio: 'inherit' });
  if (!existsSync(EXTEST)) {
    console.error(`npm run install:dev did not provide ${relative(ROOT, EXTEST)}.`);
    process.exit(1);
  }
}
// What a window asked the desktop to open: on Linux, VS Code starts `xdg-open` by name and finds the stand-in, so no
// browser opens. A web address in the file fails the window.
const OPENED = resolve(process.env.TEST_RESOURCES || join(ROOT, '.vscode-test'), 'opened.txt');
// A function, called per window, so each window starts from the fixture again.
const devEnv = () => ({
  ...process.env,
  // testiso: git in the window and in the suites reads a copy of the fixture as its global config,
  // never the developer's ~/.gitconfig, and schedules nothing (tools/test-env.mjs, REQ-TST-021).
  // Measured before: `git config --show-origin user.name` in a suite answered file:~/.gitconfig.
  ...isolatedEnv(join(process.env.TEST_RESOURCES || join(ROOT, '.vscode-test'), 'gitenv')),
  ...(process.platform === 'linux' ? { PATH: [join(SUITE, 'support', 'bin'), process.env.PATH].filter(Boolean).join(delimiter), GONGJUBAO_OPENED: OPENED } : {}),
  NODE_PATH: [DEV_ENV, process.env.NODE_PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':'),
});

const collect = (dir) =>
  !existsSync(dir)
    ? []
    : readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? collect(path) : /\.test\.[cm]?js$/.test(name) ? [path] : [];
      });

/**
 * The suites, split by the workspace they need.
 *
 * Everything under `tests/ui/large/` runs in its own window on the 250 000-commit reference
 * repository, because `E2E-PERF-002`'s acceptance is a DOM node count *at that size* and
 * there is no way to fake it: the scratch repository has tens of commits. It is a second
 * `extest` invocation rather than a second resource on the first, because two folders in
 * one window is a multi-root workspace — a different product, with the log merging two
 * histories, and not what any of these suites is written against.
 */
const LARGE_SUITE = join(SUITE, 'large');
/**
 * Suites that measure **rendered pixels**, which need a window nobody else has been through.
 *
 * `E2E-BLM-025`'s acceptance is a position — "a line's first character sits at the same column
 * as with annotations off" — so it reads geometry out of the editor's DOM. Measured: run alone
 * it passes; run after another suite the same window has the editor, the right tab and the
 * right title and **zero** `.view-line` elements, because Monaco builds those while rendering
 * and this window stops compositing once it has been driven for a while. The failure
 * screenshot shows the file plainly on screen, which is the contradiction that named the
 * cause: capturing forces a frame the steady state was not producing.
 *
 * Its own window rather than a re-ordering, for the same reason `large` has one: a suite whose
 * assertion depends on the state of the window is a suite that has to own the window.
 */
const FRESH_SUITE = join(SUITE, 'fresh');
const allSuites = collect(SUITE).filter((path) =>
  !path.startsWith(LARGE_SUITE) && !path.startsWith(FRESH_SUITE));
const allLarge = collect(LARGE_SUITE);
const allFresh = collect(FRESH_SUITE);
// `--suite <file>` (repeatable): only those suites, each in the window its folder gives it (main, fresh,
// large). A run of chosen suites is a check, not the gate: the flow table is not asked about.
const filtered = process.argv.some((arg) => arg === '--suite' || arg.startsWith('--suite='));
const { selected, unknown } = uiSuites(process.argv, [...allSuites, ...allFresh, ...allLarge], ROOT);
if (unknown.length > 0) {
  console.error(`--suite names no suite under tests/ui/: ${unknown.join(', ')}`);
  process.exit(1);
}
const suites = allSuites.filter((path) => selected.includes(path));
const largeSuites = allLarge.filter((path) => selected.includes(path));
const freshSuites = allFresh.filter((path) => selected.includes(path));
// Public mode: no handover notes, so no flow reads as ready and the flow table is not checked.
const statuses = PUBLIC_TREE ? null : (await import('./delivery.mjs')).packageStatuses();
const baselinePath = join(ROOT, UI_BASELINE_PATH);
const baseline = new Set(
  existsSync(baselinePath)
    ? readFileSync(baselinePath, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    : [],
);

const present = new Set(allSuites.map((path) => relative(SUITE, path)));
const problems = filtered || !statuses ? [] : checkUiFlows({ statuses, suites: present, baseline });
if (filtered) console.log(`tier 3: --suite, ${selected.length} suite(s); not the gate, the flow table is not checked.`);
else if (!statuses) console.log('tier 3: public tree, no handover notes; the flow table is not checked.');
else {
  console.log('REQ-TST-030 requires these flows; readiness is the handover notes, not this file:');
  for (const { flow, owner, suite } of UI_FLOWS) {
    const ready = statuses.get(owner) === 'done';
    const mark = present.has(suite) ? '✓' : ready ? (baseline.has(suite) ? '·' : '×') : ' ';
    const note = present.has(suite) ? suite : ready ? (baseline.has(suite) ? 'owed' : 'MISSING') : 'surface not built';
    console.log(`  ${mark} ${flow.padEnd(52)} ${owner.padEnd(7)} ${note}`);
  }
  if (baseline.size) console.log(`\n${baseline.size} flow(s) owed in ${UI_BASELINE_PATH} — a countdown, not an exemption.`);
}

if (problems.length) {
  console.error('\nFAILURES:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

if (!filtered && suites.length === 0) {
  console.error(`\nNo suite under tests/ui/ at all, and every flow is baselined. That is gate 4`);
  console.error('reporting success against zero assertions, which is what it exists to prevent.');
  process.exit(1);
}

// `--vsix <file>`: install that build instead of packaging this tree (uiWindowSteps). The suites are this
// tree's; the version is printed so a run says which build it tested.
const vsixArg = optionValue(process.argv, '--vsix');
const PART = optionValue(process.argv, '--part');
const VSIX = vsixArg ? resolve(vsixArg) : null;
if (VSIX && !existsSync(VSIX)) {
  console.error(`--vsix names no file: ${VSIX}`);
  process.exit(1);
}
// REQ-TST-003: `--coverage` packages the coverage build (tools/build.mjs) and has each window's processes write V8
// coverage (NODE_V8_COVERAGE), which c8 maps back to src/ into `coverage-tier3/<window>/` after the run. Not with
// `--vsix`: that build has no source map, so nothing of it could be mapped.
const COVERAGE = process.argv.includes('--coverage');
if (COVERAGE && VSIX) {
  console.error('--coverage measures this tree\'s coverage build; --vsix installs another build, which has no source map.');
  process.exit(1);
}
const v8Dir = (window) => join(ROOT, 'coverage-tier3', '.v8', window);
const coverageEnv = (window) => {
  if (!COVERAGE) return {};
  rmSync(v8Dir(window), { recursive: true, force: true });
  mkdirSync(v8Dir(window), { recursive: true });
  return { GONGJUBAO_COVERAGE_BUILD: '1', NODE_V8_COVERAGE: v8Dir(window) };
};
if (VSIX) {
  let version = 'unknown (no extension/package.json read)';
  try { version = JSON.parse(execFileSync('unzip', ['-p', VSIX, 'extension/package.json'], { encoding: 'utf8' })).version; } catch { /* stays unknown */ }
  console.log(`tier 3: --vsix ${VSIX}, version ${version}; this tree is not packaged.`);
}

console.log(`\ntier 3: running ${suites.length + freshSuites.length + largeSuites.length} suite(s) with vscode-extension-tester on VS Code ${CODE_VERSION}`);

// A real repository, opened as the workspace. Without one the extension activates and has
// nothing to show: the branches popup returns before creating a quick pick, the log has no
// commits, and a suite written against those surfaces would pass by finding nothing. Built
// here rather than committed, for REQ-TST-040's reason — the same builder tier 2 uses, so
// the pinned fixture environment applies.
createScratchWorkspace();

// The installed extension is removed first, and this is a correctness fix rather than
// housekeeping. `code --install-extension` **skips** a `.vsix` whose version already
// matches what is installed, and this project's version does not move between builds — so
// the run silently validated whatever build happened to be installed first. Measured: a
// one-line source fix, rebuilt and repackaged, did not reach the running window at all, and
// the suite kept failing against code that no longer existed. A gate that tests a stale
// build is a gate that reports on the wrong thing.
rmSync(join(ROOT, EXTENSIONS_DIR), { recursive: true, force: true });

// An extension's grammar, not a built-in's, for E2E-DIF-106 (a Bazel grammar can come from an extension).
// Packaged here, as this tree is, so no binary is committed.
const FIXTURE_GRAMMAR = join(ROOT, '.vscode-test', 'fixture-grammar.vsix');
// vsce does not create the folder, and a fresh worktree has none: tier 3 died with ENOENT there.
mkdirSync(dirname(FIXTURE_GRAMMAR), { recursive: true });
execFileSync(process.execPath, [join(ROOT, 'node_modules', '@vscode', 'vsce', 'vsce'), 'package', '--no-dependencies',
  '--allow-missing-repository', '--skip-license', '--out', FIXTURE_GRAMMAR],
{ cwd: join(ROOT, 'tests', 'ui', 'fixtures', 'grammar-extension'), stdio: ['ignore', 'ignore', 'inherit'] });
const EXTRAS = [FIXTURE_GRAMMAR];

/**
 * One window, and the suites in the order REQ-TST-030 lists its flows.
 *
 * Order is load-bearing rather than cosmetic. A tier-3 window carries state no assertion
 * mentions — open panels, and in particular an extension operation still awaiting one:
 * `RebaseEditor.open()` returns a promise the operation awaits, and that operation holds
 * the repository's queue, so a panel left open makes every *later* suite's commands do
 * nothing. Those suites then fail with "no menu appeared", naming files that are innocent.
 *
 * A window per suite was tried and is worse: three suites that pass together began failing
 * alone, because a fresh window's first interaction races the extension's startup — a cost
 * paid once in a shared window and once *per suite* in isolated ones.
 *
 * So: one window, and the flow that leaves the heaviest state runs late, which is where
 * REQ-TST-030's own ordering already puts it. Suites the requirement does not name follow.
 */
/**
 * One tier-3 window, its extest steps in turn (uiWindowSteps): the exit code of the first that fails or of the
 * last, null when a signal ended it; throws when one could not start.
 */
const extest = ({ name: window, settings, suites: files, resources, env }) => {
  // REQ-TST-062: the spec reporter, writing this window's results for `tools/test-report.mjs`; `--part <name>` names
  // them for a run beside the gate's (the release's update case), which would overwrite that window's otherwise.
  const name = PART ?? window;
  const results = resultsDir(ROOT);
  mkdirSync(results, { recursive: true });
  const mochaConfig = join(results, `tier3-${name}.mocharc.json`);
  writeFileSync(mochaConfig, `${JSON.stringify({ reporter: join(ROOT, 'tools', 'mocha-results.cjs'),
    reporterOptions: { output: join(results, `tier3-${name}.json`), label: name } }, null, 2)}\n`);
  const stepEnv = { ...env, ...coverageEnv(name) };
  mkdirSync(dirname(OPENED), { recursive: true });
  writeFileSync(OPENED, '');
  for (const step of uiWindowSteps({ vsix: VSIX, codeVersion: CODE_VERSION, extras: EXTRAS, extensionsDir: EXTENSIONS_DIR, settings, suites: files, resources, mochaConfig })) {
    const { status, error } = spawnSync(process.execPath, [EXTEST, ...step], { cwd: ROOT, stdio: 'inherit', env: stepEnv });
    if (error) throw error;
    if (status !== 0) return status;
  }
  const opened = readFileSync(OPENED, 'utf8').split('\n').filter((line) => /^https?:/i.test(line));
  if (opened.length > 0) console.error(`tier 3 ${name}: a suite opened a web page: ${opened.join(', ')}`);
  return opened.length > 0 ? 1 : 0;
};

const order = new Map(UI_FLOWS.map((flow, index) => [flow.suite, index]));
const ordered = [...suites].sort((a, b) =>
  (order.get(relative(SUITE, a)) ?? UI_FLOWS.length) - (order.get(relative(SUITE, b)) ?? UI_FLOWS.length));

// One VS Code and ChromeDriver for every checkout's tier 3 (tools/test-cache.mjs), linked into this run's storage
// (where extest looks, TEST_RESOURCES or its default); the run's settings, logs and crashes stay its own.
await shareExtest(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), CODE_VERSION, EXTEST);

const windows = [];
if (suites.length > 0) windows.push({ name: 'main', run: () => extest({
  name: 'main',
  // REQ-CNF-021: this extension's conflict lenses stand down while the built-in
  // `merge-conflict` extension is drawing its own, which is the default. Turning the
  // built-in's off is the only configuration in which ours render, so it is the only one
  // in which the merge flow can be reached by clicking a lens.
  settings: join('tests', 'ui', 'settings.json'),
  suites: ordered,
  // `-r` goes last (uiWindowSteps), and not for tidiness: it is variadic, so anything after it
  // is read as another resource to open rather than as a suite, and `extest` exits with "No
  // test files specified" — which looks like a configuration error and is an ordering one.
  resources: [SCRATCH],
  env: devEnv(),
}) });

/**
 * The second window, on `large`.
 *
 * Its own settings file, and the setting in it is the point: `gongjubao.log.initialPageSize`
 * is **500**, which is the number `REQ-PERF-002`'s acceptance names. The manifest's default
 * is 1 000, so without this the first page is 1 000 and the comparison is against a number
 * the requirement does not state.
 *
 * `createLargeWorkspace()` is 25 s and 446 MB the first time and a marker check afterwards;
 * it is the same repository tier 2's `--label large` uses, so a developer who has run either
 * has already paid for it.
 */
if (freshSuites.length > 0) windows.push({ name: 'fresh', run: () => {
  console.log(`\ntier 3: running ${freshSuites.length} suite(s) in a window of their own`);
  // Its own settings file, and the setting in it is the point: `blame.presentation` is
  // `pane` from the start, so the suite never writes a workspace settings file mid-run and
  // never waits for one to be picked up. One mode per window is what makes the reading
  // stable.
  return extest({ name: 'fresh', settings: join('tests', 'ui', 'fresh', 'settings.json'), suites: freshSuites, resources: [SCRATCH], env: devEnv() });
} });

if (largeSuites.length > 0) windows.push({ name: 'large', run: () => {
  console.log(`\ntier 3: running ${largeSuites.length} suite(s) on the large reference repository`);
  createLargeWorkspace();
  // The suite changes the log's page size mid-run. It did so in `<large>/.vscode/settings.json`,
  // which every checkout's run shares (two lock slots run side by side) and which a run that died before its
  // `after` left behind, so the next run started at 25 000 rows and timed out waiting for 500. Now each run
  // opens `large` through a workspace file of its own, written fresh here, and the suite writes the setting
  // there. `initialPageSize` is `scope: window`, so a folder's own settings no longer apply to it; the old
  // file is removed so nothing else in it applies either.
  rmSync(join(LARGE, '.vscode'), { recursive: true, force: true });
  const workspace = join(process.env.TEST_RESOURCES || join(ROOT, '.vscode-test'), 'large.code-workspace');
  mkdirSync(dirname(workspace), { recursive: true });
  writeFileSync(workspace, `${JSON.stringify({ folders: [{ path: LARGE }], settings: {} }, null, 2)}\n`);
  return extest({ name: 'large', settings: join('tests', 'ui', 'large', 'settings.json'), suites: largeSuites, resources: [workspace],
    env: { ...devEnv(), GONGJUBAO_LARGE_WORKSPACE: workspace } });
} });

// Every window runs, then the run fails with all of their results.
const { failed, lines } = runWindows(windows);
console.log(`\n${lines.join('\n')}`);
if (COVERAGE) {
  // c8 is @vscode/test-cli's, as tier 2's coverage is: nothing new installed.
  const { Report } = await import('c8');
  for (const { name: window } of windows) {
    const name = PART ?? window;
    if (!existsSync(v8Dir(name))) continue;
    await new Report(tier3ReportOptions(v8Dir(name), join(ROOT, 'coverage-tier3', name), join(ROOT, EXTENSIONS_DIR))).run();
    console.log(`tier 3 coverage of the ${name} window: coverage-tier3/${name}/coverage-final.json`);
  }
  rmSync(join(ROOT, 'coverage-tier3', '.v8'), { recursive: true, force: true });
}
if (failed.length > 0) process.exit(1);
