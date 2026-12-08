/**
 * Tier boundaries (REQ-TST-001, REQ-TST-014).
 *
 * Tier 1 runs under plain Node with no VS Code download. That is only true while its
 * tests import no `vscode`, spawn no `git` and touch no filesystem outside a temp
 * directory — three properties that decay silently, because a test that breaks one still
 * passes. So they are enforced rather than reviewed.
 *
 * REQ-TST-023 adds a third: no fixed sleeps. It is enforced here because a sleep is
 * indistinguishable from correct code until CI is slow.
 *
 * REQ-TST-014 adds the corollary: a tier-1 test never mocks `vscode`, because tier-1 code
 * never imports it. The mock is the thing that rots; REQ-ARC-020 removes the need for one.
 *
 * Two limits, stated rather than papered over. The module check is direct-import only: a
 * test that reaches git through a helper module is not caught here — `testing.test.mjs`
 * legitimately imports the fixture catalogue to assert a builder exists for every entry,
 * without ever calling one. And the temp-directory check asks only whether a file
 * obtains a temp directory at all, not whether every path derives from it. Both catch
 * the accident; neither catches deliberate evasion, which is left to review.
 */

import ts from 'typescript';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.vscode-test', 'coverage', 'mockups']);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/**
 * Where each tier's tests live.
 *
 * Until WP-1.9 there were no tier-2 tests, so every test file in the repository was a
 * tier-1 test and the boundary never had to be written down. It does now: a tier-2 test
 * imports `vscode` and spawns git on purpose, and would fail every rule below. A tier-3
 * test drives the rendered chrome through `vscode-extension-tester` and is further out
 * still.
 *
 * A test file in no tier is itself a violation. It would be run by no tier and checked by
 * no rule, which is the quietest way for a test to stop meaning anything.
 */
export const TIER_ONE_DIR = 'tools';
export const TIER_TWO_DIR = join('tests', 'integration');
export const TIER_THREE_DIR = join('tests', 'ui');

/** Where the polling helpers live. See the REQ-TST-023 exception below. */
const SUPPORT_DIR = `${sep}support${sep}`;

const at = (path, root, dir) => relative(root, path).startsWith(`${dir}${sep}`);
export const isTierOne = (path, root) => at(path, root, TIER_ONE_DIR);
export const isTierTwo = (path, root) => at(path, root, TIER_TWO_DIR);
export const isTierThree = (path, root) => at(path, root, TIER_THREE_DIR);

/** Modules a tier-1 test may not reach for. */
const FORBIDDEN_MODULES = new Map([
  ['vscode', 'tier 1 runs without VS Code; a test needing it belongs in tier 2'],
  ['node:child_process', 'tier 1 must not spawn git; a test needing a real git belongs in tier 2'],
  ['child_process', 'tier 1 must not spawn git; a test needing a real git belongs in tier 2'],
]);

/**
 * Filesystem calls that must be rooted in a temp directory.
 *
 * The check is deliberately shallow — it asks whether the file obtains a temp directory
 * at all, not whether every path derives from it. A test that calls `mkdtempSync` and
 * then writes elsewhere is possible; a test that never calls it and still writes is the
 * common accident, and that is what this catches.
 */
const FS_WRITERS = new Set([
  'writeFileSync', 'writeFile', 'mkdirSync', 'mkdir', 'rmSync', 'rm', 'unlinkSync',
  'appendFileSync', 'copyFileSync', 'renameSync',
]);
const TEMP_SOURCES = new Set(['mkdtempSync', 'mkdtemp', 'tmpdir']);

/**
 * Waiting a fixed interval and hoping (REQ-TST-023).
 *
 * A sleep asserts that something probably happened within a guessed interval. It is both
 * slower than waiting on the event and less certain, and it is the usual cause of a suite
 * that passes on a developer's machine and fails under a loaded CI runner.
 *
 * `setImmediate` and `queueMicrotask` are not sleeps — they yield to the event loop and
 * resume deterministically — so they are allowed.
 */
const SLEEPERS = new Set(['setTimeout', 'setInterval']);

/**
 * Every name a rule below can match is in the file's text, or no rule can fire: a forbidden module, `mock` (of
 * `vscode`), a filesystem writer, a sleeper. A file with none of them is not parsed. Parsing every test file was the
 * whole cost of a check over the suite (UT-TST-023's 5 s timeout under load); two thirds of them name none.
 */
const TRIGGERS = new RegExp(`\\b(${[...FORBIDDEN_MODULES.keys(), 'mock', ...FS_WRITERS, ...SLEEPERS].join('|')})\\b`);
const DRIVEN_TRIGGERS = new RegExp([...SLEEPERS].join('|'));

export function collectTestFiles(dir, found = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) collectTestFiles(path, found);
    else if (TEST_FILE.test(name)) found.push(path);
  }
  return found;
}

/** A skip that names no reason: mocha's `this.skip()`, vitest's `ctx.skip()`, `skipIf`/`runIf`, `it.skip` and the like. */
const BARE_SKIP = /\b(?:this|ctx|context)\.skip\(|\.(?:skipIf|runIf)\(|\b(?:it|describe|test|suite)\.skip\(/;

/**
 * Every skip in a test file names its reason, which the test report lists beside the pending case.
 * Tiers 2 and 3 skip through `skipBecause(this, reason)` (`tests/*\/support`); tier 1 sets
 * `ctx.task.meta.skipReason` before `ctx.skip()`. A bare skip passes only with `skipReason` on its line or
 * the line above (REQ-TST-062).
 *
 * @param {{root: string, files: string[]}} input
 * @returns {Array<{rule: string, file: string, line: number, message: string}>}
 */
export function checkSkipReasons({ root, files }) {
  const problems = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (!BARE_SKIP.test(line) || line.includes('skipReason') || (lines[index - 1] ?? '').includes('skipReason')) return;
      problems.push({ rule: 'REQ-TST-062', file: relative(root, file), line: index + 1,
        message: 'skips without a reason; use skipBecause(this, \'<why>\') (tiers 2, 3) or set ctx.task.meta.skipReason (tier 1)' });
    });
  }
  return problems;
}

/**
 * @param {{root: string, files: string[]}} input
 * @returns {Array<{rule: string, file: string, line: number, message: string}>}
 */
export function checkTierOne({ root, files }) {
  const violations = [];

  // Everything that is not tier 2 is held to the tier-1 rules — tier 1 itself, and any
  // test file that belongs to no tier at all.
  //
  // Unclassified files are checked rather than skipped, and *additionally* reported. The
  // first cut of this exempted them, which quietly disarmed the rule fixtures in
  // `runners.test.mjs`: they write a sample into a temp directory, which is under neither
  // tier, so two control tests stopped exercising anything and still passed. A file this
  // function declines to check is a file no rule reaches.
  const driven = files.filter((path) => isTierTwo(path, root) || isTierThree(path, root));
  const rest = files.filter((path) => !isTierTwo(path, root) && !isTierThree(path, root));

  for (const file of rest) {
    if (!isTierOne(file, root)) {
      violations.push({
        rule: 'REQ-TST-001',
        file: relative(root, file),
        line: 0,
        message: `is in no tier — tier 1 lives in ${TIER_ONE_DIR}/, tier 2 in ${TIER_TWO_DIR}/, tier 3 in ${TIER_THREE_DIR}/`,
      });
    }
  }

  for (const file of rest) {
    const text = readFileSync(file, 'utf8');
    if (!TRIGGERS.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const at = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const add = (rule, node, message) =>
      violations.push({ rule, file: relative(root, file), line: at(node), message });

    let usesFsWriter = null;
    let obtainsTempDirectory = false;

    const visit = (node) => {
      // --- REQ-TST-001: no vscode, no spawned git ---------------------------------
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const specifier = node.moduleSpecifier.text;
        const reason = FORBIDDEN_MODULES.get(specifier);
        if (reason) add('REQ-TST-001', node, `imports \`${specifier}\` — ${reason}`);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        const [first] = node.arguments;

        if ((callee === 'require' || node.expression.kind === ts.SyntaxKind.ImportKeyword) &&
            first && ts.isStringLiteralLike(first)) {
          const reason = FORBIDDEN_MODULES.get(first.text);
          if (reason) add('REQ-TST-001', node, `loads \`${first.text}\` — ${reason}`);
        }

        // --- REQ-TST-014: no vscode mock, in any spelling -------------------------
        if (/(^|\.)mock$/.test(callee) && first && ts.isStringLiteralLike(first) && first.text === 'vscode') {
          add('REQ-TST-014', node, 'mocks `vscode`; tier-1 code does not import it, so this test belongs in tier 2');
        }

        const name = callee.split('.').at(-1) ?? '';
        if (FS_WRITERS.has(name)) usesFsWriter ??= node;
        if (TEMP_SOURCES.has(name)) obtainsTempDirectory = true;

        // --- REQ-TST-023: wait on an event or a polled predicate, never on the clock --
        if (SLEEPERS.has(name)) {
          add('REQ-TST-023', node,
            `calls \`${name}\` — tests wait on events or polled predicates, not on a fixed interval`);
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);

    // --- REQ-TST-001: the filesystem only inside a temp directory -----------------
    if (usesFsWriter && !obtainsTempDirectory) {
      add('REQ-TST-001', usesFsWriter,
        'writes to the filesystem without obtaining a temp directory (mkdtempSync/tmpdir)');
    }
  }

  // --- REQ-TST-023 applies to every tier, not only the first --------------------
  //
  // "Wait on an event or a polled predicate, never on the clock" is a rule about tests,
  // not about tier 1. A tier-2 test waits on the extension host and a tier-3 test on the
  // rendered chrome — where the temptation is strongest and the flake is most expensive.
  //
  // The single exception, stated rather than smuggled: a polling helper under a
  // `support/` directory may use `setTimeout` as its poll interval, because a predicate
  // poll is what the requirement *asks* for and it needs some interval to poll on. Such a
  // file holds no assertions and is not itself a test.
  for (const file of driven) {
    if (file.includes(SUPPORT_DIR)) continue;
    const text = readFileSync(file, 'utf8');
    if (!DRIVEN_TRIGGERS.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(source).split('.').at(-1) ?? '';
        if (SLEEPERS.has(name)) {
          violations.push({
            rule: 'REQ-TST-023',
            file: relative(root, file),
            line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
            message: `calls \`${name}\` — wait on the event, or poll a predicate through tests/integration/support`,
          });
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
  }

  return violations;
}

/**
 * A suite that matches no files (REQ-TST-020).
 *
 * This is the check that was missing. `.vscode-test.mjs` names `out/test/**` and nothing
 * ever compiled anything there, so all six labelled configurations ran an empty suite and
 * *reported success* — and stayed green through nine defects reaching a shipped `.vsix`.
 * A gate that cannot fail is worse than an absent one, because it is counted.
 *
 * The glob is asserted literally rather than resolved: the check must fail if someone
 * points the runner somewhere this cannot verify, instead of quietly finding nothing.
 */
const SUITE_GLOB = /^out\/test\/([A-Za-z0-9._-]+)\/\*\*\/\*\.test\.js$/;

export function checkSuitesNonEmpty({ root, files }) {
  const problems = [];
  const configPath = join(root, '.vscode-test.mjs');
  if (!existsSync(configPath)) {
    return [{ rule: 'REQ-TST-020', file: '.vscode-test.mjs', line: 0, message: 'is missing' }];
  }

  const config = readFileSync(configPath, 'utf8');
  const add = (message) =>
    problems.push({ rule: 'REQ-TST-020', file: '.vscode-test.mjs', line: 0, message });

  // Each label names its own suite through `suite('<name>')`, and every label must have
  // one: a configuration with no glob runs whatever the shared default is, which is how
  // a workspace-shaped suite ends up running against the wrong workspace.
  const labels = [...config.matchAll(/label:\s*'([^']+)'/g)].map((m) => m[1]);
  const suites = [...config.matchAll(/files:\s*suite\('([^']+)'\)/g)].map((m) => m[1]);
  const literals = [...config.matchAll(/files:\s*'([^']+)'/g)].map((m) => m[1]);

  if (labels.length !== suites.length) {
    add(`${labels.length} labelled configurations but ${suites.length} suites — every label must name its own`);
  }
  for (const glob of literals) {
    if (!SUITE_GLOB.test(glob)) {
      add(`a literal \`files\` glob "${glob}" bypasses suite(); this check cannot verify it is non-empty`);
    }
  }

  // …and each named suite must have sources, or its configurations run an empty suite and
  // report success. That is exactly what all six did until WP-1.9, straight through nine
  // defects reaching a shipped `.vsix`.
  const tierTwo = files.filter((path) => isTierTwo(path, root));
  for (const name of new Set(suites)) {
    const prefix = join(TIER_TWO_DIR, name) + sep;
    if (!tierTwo.some((path) => relative(root, path).startsWith(prefix))) {
      add(`suite "${name}" has no source under ${TIER_TWO_DIR}/${name}/ — its configurations would run an empty suite and report success`);
    }
  }
  if (suites.length === 0 && tierTwo.length === 0) {
    add(`no tier-2 sources under ${TIER_TWO_DIR}/ at all`);
  }

  return problems;
}

/** REQ-TST-014's acceptance: no `__mocks__/vscode` file exists in the repository. */
export function checkNoVscodeMock(root) {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name === '__mocks__' && ['vscode.ts', 'vscode.js', 'vscode.mjs', 'vscode']
          .some((candidate) => existsSync(join(path, candidate)))) {
          found.push(relative(root, path));
        }
        walk(path);
      }
    }
  };
  walk(root);
  return found.map((path) => ({
    rule: 'REQ-TST-014',
    file: path,
    line: 0,
    message: 'a `__mocks__/vscode` exists; the architecture rule of REQ-ARC-020 removes the need for one',
  }));
}

/**
 * Tier 3's flows, and the package that builds the surface each one drives (REQ-TST-030).
 *
 * Listed in the order the requirement lists them, because the requirement is the list.
 */
export const UI_FLOWS = [
  { flow: 'opening both tool windows', owner: 'WP-0.7', suite: 'tool-windows.test.js' },
  { flow: 'the log context menu', owner: 'WP-3.6', suite: 'log-context-menu.test.js' },
  { flow: 'the branches popup', owner: 'WP-2.4', suite: 'branches-popup.test.js' },
  { flow: 'the interactive rebase editor, including drag reorder', owner: 'WP-4.4', suite: 'rebase-editor.test.js' },
  { flow: 'the merge view', owner: 'WP-4.6', suite: 'merge-view.test.js' },
  { flow: 'keyboard-only operation', owner: 'WP-5.1', suite: 'keyboard-only.test.js' },
  { flow: 'rendering in all four themes', owner: 'WP-5.2', suite: 'themes.test.js' },
];

export const UI_BASELINE_PATH = join(TIER_THREE_DIR, 'pending.baseline');

/**
 * A tier-3 flow whose surface exists and whose suite does not (REQ-TST-030).
 *
 * This is gate 4, and until now it was the same shape as the empty tier-2 suite one tier
 * down: `run-ui-tests.mjs` printed a table and exited 0, so CI's `tier 3 (ubuntu, xvfb)`
 * job was green against zero assertions. Worse, its readiness column was hand-written and
 * had gone stale — it claimed one surface was built when six were. The list is derived
 * from the handover notes now, for the same reason the security sweep's command allow-list is
 * derived from the menu: a list maintained beside the thing it describes will disagree
 * with it.
 *
 * `pending.baseline` is a countdown, not an exemption, and it works the way
 * `tests/uncovered.baseline` does — a flow may be listed as owed, but it may not be
 * listed once its suite exists, and it may not name a flow the requirement does not.
 *
 * Pure by construction: the caller reads the handover notes and the directory, so tier 1 can
 * drive every branch on plain data.
 *
 * @param {{statuses: Map<string,string>, suites: Set<string>, baseline: Set<string>,
 *          flows?: typeof UI_FLOWS}} input
 * @returns {string[]}
 */
export function checkUiFlows({ statuses, suites, baseline, flows = UI_FLOWS }) {
  const problems = [];
  const known = new Set(flows.map((f) => f.suite));

  for (const { flow, owner, suite } of flows) {
    if (!statuses.has(owner)) {
      problems.push(`REQ-TST-030  ${flow}: ${owner} is not in the handover notes — this table has drifted from it`);
      continue;
    }
    if (statuses.get(owner) !== 'done') continue;
    if (suites.has(suite)) {
      if (baseline.has(suite)) {
        problems.push(`REQ-TST-030  ${flow}: ${TIER_THREE_DIR}/${suite} exists now — remove it from ${UI_BASELINE_PATH}`);
      }
      continue;
    }
    if (baseline.has(suite)) continue;
    problems.push(
      `REQ-TST-030  ${flow}: ${owner} is done and ${TIER_THREE_DIR}/${suite} does not exist — ` +
      `write it, or add \`${suite}\` to ${UI_BASELINE_PATH} to owe it`);
  }

  for (const suite of baseline) {
    if (!known.has(suite)) {
      problems.push(`REQ-TST-030  ${UI_BASELINE_PATH} lists \`${suite}\`, which is no flow REQ-TST-030 requires`);
    }
  }

  return problems;
}

/**
 * Which VS Code tier 3 runs against: a pinned version, and the newest tested separately.
 *
 * The gating run takes the floor `engines.vscode` promises, read from the manifest so the pin
 * moves with it: without `-c` the tester downloaded the latest stable at run time, and a VS Code
 * release could turn the gate red on a day nothing in the tree changed. `--newest` asks the
 * tester for the latest it supports, and reports rather than gates.
 */
export function uiCodeVersion(argv, manifest) {
  // `--vscode <version>`: a named one, for a check on another VS Code (the gate keeps the floor).
  const named = optionValues(argv, '--vscode');
  if (named.length > 0) return named[named.length - 1];
  if (argv.includes('--newest')) return 'max';
  const floor = /(\d+\.\d+\.\d+)/.exec(manifest.engines?.vscode ?? '');
  if (!floor) throw new Error(`engines.vscode is not a version: ${manifest.engines?.vscode}`);
  return floor[1];
}

/** Every value of `--name <value>` or `--name=<value>` in `argv`; a bare `--name`, or one followed by an option, throws. */
function optionValues(argv, name) {
  const values = [];
  argv.forEach((arg, index) => {
    if (arg.startsWith(`${name}=`)) values.push(arg.slice(name.length + 1));
    else if (arg === name) {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${name} needs a value`);
      values.push(next);
    }
  });
  return values;
}

/**
 * `--suite <file>` (repeatable): the tier-3 suites to run, out of `all` (absolute paths), each named by its
 * path from `root`, its absolute path or its file name. Without it, every suite. A name that matches no
 * suite is returned in `unknown`, for the runner to refuse rather than run nothing.
 */
/** One option's value (`--name v` or `--name=v`), null when absent; given twice is an error. */
export function optionValue(argv, name) {
  const values = optionValues(argv, name);
  if (values.length > 1) throw new Error(`${name} given ${values.length} times`);
  return values[0] ?? null;
}

/**
 * A tier-3 window's extest steps, each run as `node cli.js <step…>`. Without `vsix` it is `setup-and-run`,
 * which packages this tree. With `vsix` (`--vsix <file>`) that build is installed instead and nothing is
 * packaged: the suites of this tree run against another build (the last release, an old build for an update
 * test, a release candidate's package).
 */
export function uiWindowSteps({ vsix, extras = [], codeVersion, extensionsDir, settings, suites, resources, mochaConfig }) {
  // `-r` last: it is variadic, so anything after it would be read as another resource (run-ui-tests.mjs).
  // `-m`: REQ-TST-062's reporter, the spec output and the window's results file.
  const run = ['-c', codeVersion, '-e', extensionsDir, '-o', settings, ...(mochaConfig ? ['-m', mochaConfig] : []), ...suites, '-r', ...resources];
  // Extra extensions (the fixture grammar) go in after this one, before the window opens.
  const more = extras.map((file) => ['install-vsix', '-f', file, '-e', extensionsDir]);
  if (!vsix) return more.length === 0 ? [['setup-and-run', ...run]] : [['setup-tests', '-c', codeVersion, '-e', extensionsDir], ...more, ['run-tests', ...run]];
  return [
    ['get-vscode', '-c', codeVersion],
    ['get-chromedriver', '-c', codeVersion],
    ['install-vsix', '-f', vsix, '-e', extensionsDir],
    ...more,
    ['run-tests', ...run],
  ];
}

export function uiSuites(argv, all, root) {
  const wanted = optionValues(argv, '--suite');
  if (wanted.length === 0) return { selected: all, unknown: [] };
  const matches = (path, name) => path === name || path === `${root}/${name.replace(/^\.\//, '')}` || path.endsWith(`/${name}`);
  return {
    selected: all.filter((path) => wanted.some((name) => matches(path, name))),
    unknown: wanted.filter((name) => !all.some((path) => matches(path, name))),
  };
}

/**
 * Tier 3's windows, every one of them whatever the one before it did: a failing first window
 * used to stop the run, so the other two were not known to be green and the whole of tier 3 ran again.
 * `run` returns the exit code (null when killed by a signal) or throws when the window could not start.
 */
export function runWindows(windows) {
  const failed = [];
  const lines = [];
  for (const { name, run } of windows) {
    let outcome;
    try {
      const code = run();
      outcome = code === 0 ? 'passed' : `failed (exit ${code ?? 'by a signal'})`;
    } catch (err) {
      outcome = `failed (${err.message.split('\n')[0]})`;
    }
    if (outcome !== 'passed') failed.push(name);
    lines.push(`tier 3 ${name}: ${outcome}`);
  }
  return { failed, lines };
}
