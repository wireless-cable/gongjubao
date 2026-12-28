/**
 * The tier-2 and tier-3 runner configuration —
 * UT-TST-021, UT-TST-023, UT-TST-024, UT-PKG-003.
 *
 * The configuration is *imported*, not pattern-matched, so what is asserted is what the
 * real `@vscode/test-cli` resolves rather than what the file appears to say. Loading it
 * needs no VS Code and spawns no git, so it stays within tier 1.
 */

import { beforeEach, describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseSpecTable, PUBLIC_TREE } from './spec.mjs';

// Public mode: no handover notes, so the two UT-TST-030 cases that read them skip.
const REAL_STATUSES = PUBLIC_TREE ? new Map() : (await import('./delivery.mjs')).packageStatuses();
import { FAKE_SCHEDULERS, GIT_CONFIG_FIXTURE, isolatedEnv } from './test-env.mjs';
import {
  checkTierOne, checkSuitesNonEmpty, checkNoVscodeMock, checkUiFlows, collectTestFiles,
  UI_FLOWS, UI_BASELINE_PATH, uiCodeVersion, runWindows, uiSuites, uiWindowSteps,
} from './tiers.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/**
 * The real suite is scanned by the gate, not here (UT-TST-023): parsing every test file is CPU work whose wall time
 * follows the machine's load, and under vitest's 5 s timeout it failed three times at load averages of 7 to 41. `npm run
 * check:tiers` runs the same rules over every tier with no timeout, before `npm test`; these tests prove that it does.
 */
const scansTheRealSuite = () => {
  expect(manifest.scripts.check).toMatch(/npm run check:tiers && .*npm test/);
  const gate = readFileSync(join(ROOT, 'tools', 'check-tiers.mjs'), 'utf8');
  expect(gate).toContain('const files = collectTestFiles(ROOT);');
  expect(gate).toContain('...checkTierOne({ root: ROOT, files }),');
  expect(gate).toContain('process.exit(1)');
};
// Every builder spied on, so loading the configuration can be shown to build nothing.
vi.mock('./test-workspaces.mjs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, ...Object.fromEntries(Object.keys(actual).filter((key) => key.startsWith('create')).map((key) => [key, vi.fn()])) };
});
const workspaces = await import('./test-workspaces.mjs');
// `{ tests, coverage }`: REQ-TST-003's coverage block.
const { default: { tests: configs }, SECOND_HALF } = await import('../.vscode-test.mjs');
const { SPLIT_LABELS, halfLabels } = await import('./test-workspaces.mjs');
const config = readFileSync(join(ROOT, '.vscode-test.mjs'), 'utf8');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const contributing = readFileSync(join(ROOT, 'DEVELOPING.md'), 'utf8');

/** The labels the runner actually resolves, in declaration order. */
const labels = configs.map((entry) => entry.label);
const byLabel = new Map(configs.map((entry) => [entry.label, entry]));

/** @covers REQ-TST-020 */
describe('UT-TST-020 — the runner declares every labelled configuration', () => {
  it('declares the twenty-one configurations, the six named plus fifteen the work has needed', () => {
    // Each addition is recorded where it was made: `sha256Reftable` for REQ-GIT-053's
    // run of the default suite on sha256 + reftable repositories, `parentFolder` for the middle of
    // `RepositoryManager.locate`'s three shapes, `perf` and `large` for budgets stated against
    // repositories of a stated size, `stress` for REQ-TST-055's
    // 97 333-directory workspace, which stresses the opposite of what `large` does, and
    // `containing` for a folder four levels below its repository's root. Each was
    // measured; see the comment on that configuration. `companion` loads the
    // WSL companion beside GongJuBao (REQ-ARC-045): a second development extension, not a workspace shape.
    // `default1` and `default2` are `default` in two halves, run side by side by tools/test-halves.mjs.
    // `insiders`, `minimum` and `sha256Reftable` have their two halves too, for the release.
    expect(labels).toEqual([
      'default', 'default1', 'default2', 'companion', 'sha256Reftable', 'sha256Reftable1', 'sha256Reftable2',
      'insiders', 'insiders1', 'insiders2', 'minimum', 'minimum1', 'minimum2', 'untrusted', 'parentFolder', 'containing', 'multiRoot', 'nestedRepos',
      'perf', 'large', 'stress',
    ]);
  });

  // REQ-TST-020 says "**at least** these labelled configurations", and this assertion used
  // to demand equality — forbidding what the requirement explicitly permits, which is a
  // defect in the test rather than a rule. Containment is the requirement: every label the
  // specification names must exist, and a seventh is allowed. `parentFolder` is that
  // seventh; see `PARENT` in `tools/test-workspaces.mjs` for the shape it opens.
  it('declares every label the specification names, so one added there is not forgotten', () => {
    const specified = parseSpecTable('> **REQ-TST-020', '> **REQ-TST-021').map((row) => row[0]);
    expect(specified.length).toBeGreaterThan(0);
    for (const label of specified) expect(labels).toContain(label);
  });

  it('builds no workspace when vitest loads it, so npm run check leaves a running tier 2 alone', () => {
    // It used to: `createAllWorkspaces` wiped `tests/workspaces/scratch` under a tier 2 run in the same worktree.
    const builders = Object.keys(workspaces).filter((key) => key.startsWith('create'));
    expect(builders).toContain('createAllWorkspaces');
    for (const key of builders) expect(workspaces[key], key).not.toHaveBeenCalled();
  });

  it('splits default into two halves that hold each of its files once, isolated from each other', () => {
    const sources = readdirSync(join(ROOT, 'tests', 'integration', 'default')).filter((file) => file.endsWith('.test.ts'))
      .map((file) => `out/test/tests/integration/default/${file.replace(/\.ts$/, '.js')}`).sort();
    const [one, two] = ['default1', 'default2'].map((label) => byLabel.get(label));
    expect(one.files.length).toBeGreaterThan(0);
    expect(two.files.length).toBeGreaterThan(0);
    expect([...one.files, ...two.files].sort()).toEqual(sources);
    expect(one.files.filter((file) => two.files.includes(file))).toEqual([]);
    expect(two.files).toHaveLength(SECOND_HALF.length); // a listed name with no file is a stale split
    expect(one.workspaceFolder).not.toBe(two.workspaceFolder);
    expect([one.workspaceFolder, two.workspaceFolder]).not.toContain(byLabel.get('default').workspaceFolder);
    for (const option of ['--user-data-dir', '--extensions-dir']) {
      const dirs = [one, two].map(({ launchArgs }) => launchArgs[launchArgs.indexOf(option) + 1]);
      expect(dirs[0]).toBeTruthy();
      expect(dirs[0]).not.toBe(dirs[1]);
    }
  });

  // The release's other three full-suite labels, each in two halves.
  it('splits every full-suite label into two halves: its own VS Code and git defaults, each file once, nothing shared', () => {
    expect(SPLIT_LABELS).toEqual(['default', 'insiders', 'minimum', 'sha256Reftable']);
    const halves = SPLIT_LABELS.flatMap((label) => halfLabels(label).map((name) => byLabel.get(name)));
    for (const label of SPLIT_LABELS) {
      const whole = byLabel.get(label);
      const [one, two] = halfLabels(label).map((name) => byLabel.get(name));
      expect(one, `${label}1`).toBeDefined();
      expect(two, `${label}2`).toBeDefined();
      // The whole label runs the default suite; its halves are default's halves (default1 + default2 = default, above).
      expect(whole.files, label).toBe(byLabel.get('default').files);
      expect([one.files, two.files], label).toEqual([byLabel.get('default1').files, byLabel.get('default2').files]);
      expect([one.version, two.version], label).toEqual([whole.version, whole.version]);
      for (const half of [one, two]) {
        // The label's own git defaults; the isolated git environment is per label by design (testiso).
        for (const key of ['GIT_DEFAULT_HASH', 'GIT_DEFAULT_REF_FORMAT']) expect(half.env[key], `${half.label} ${key}`).toBe(whole.env[key]);
      }
    }
    // Two halves of one label, or of two labels run at once, share no workspace, user-data or extensions directory.
    const distinct = (values) => expect(new Set(values).size).toBe(values.length);
    distinct(halves.map((half) => half.workspaceFolder));
    for (const option of ['--user-data-dir', '--extensions-dir']) distinct(halves.map(({ launchArgs }) => launchArgs[launchArgs.indexOf(option) + 1]));
    expect(byLabel.get('sha256Reftable1').env.GIT_DEFAULT_HASH).toBe('sha256');
    // REQ-TST-065: no label takes the upcoming git of an `insiders` that runs beside it (vitest loads no upcoming git).
    for (const entry of configs) expect(entry.env.GONGJUBAO_GIT_NEXT, entry.label).toBe('system');
    expect(() => halfLabels('companion')).toThrow('companion');
  });

  it('gives the untrusted configuration its own user-data directory', () => {
    // Otherwise a trust decision leaks in from another run and the test proves nothing.
    const args = byLabel.get('untrusted').launchArgs;
    expect(args).toContain('--user-data-dir');
    expect(args.some((arg) => arg.includes('untrusted'))).toBe(true);
  });

  it('points the multi-root and nested configurations at workspace fixtures', () => {
    expect(byLabel.get('multiRoot').workspaceFolder).toContain('multi-root.code-workspace');
    expect(byLabel.get('nestedRepos').workspaceFolder).toContain('nested.code-workspace');
  });

  it('runs each configuration on the version its purpose requires', () => {
    expect(byLabel.get('default').version).toBe('stable');
    expect(byLabel.get('insiders').version).toBe('insiders');
    expect(byLabel.get('minimum').version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

/** @covers REQ-TST-021 */
describe('UT-TST-021 — --disable-extensions and an isolated git everywhere', () => {
  it.each(configs.map((entry) => [entry.label, entry]))(
    '%s passes --disable-extensions and --force-disable-user-env',
    (_label, entry) => {
      // Asserted on the resolved configuration, so a label that overrides launchArgs and
      // forgets to spread the shared ones is caught — that one would otherwise run with
      // whatever the developer has installed.
      expect(entry.launchArgs).toContain('--disable-extensions');
      // testiso: nor the developer's login shell environment laid over the runner's.
      expect(entry.launchArgs).toContain('--force-disable-user-env');
    },
  );

  it.each(configs.map((entry) => [entry.label, entry]))(
    '%s gives the extension\'s git its own copy of the fixture as global config, no system config, and schedules nothing (isoconf, testiso)',
    (label, entry) => {
      // The developer's pull.rebase / rebase.autoStash let IT-SYN-011's conflicting pull through.
      // testiso: a copy under the label's own folder, so a `git config --global` in a run writes
      // neither ~/.gitconfig nor the tracked fixture, and the two halves of `default` share nothing.
      const own = join(ROOT, '.vscode-test', 'gitenv', label);
      expect(entry.env?.GIT_CONFIG_GLOBAL).toBe(join(own, 'gitconfig'));
      expect(readFileSync(entry.env.GIT_CONFIG_GLOBAL, 'utf8')).toBe(readFileSync(GIT_CONFIG_FIXTURE, 'utf8'));
      expect(entry.env?.GIT_CONFIG_NOSYSTEM).toBe('1');
      expect(entry.env?.XDG_CONFIG_HOME).toBe(join(own, 'xdg'));
      expect(entry.env?.GIT_TEST_MAINT_SCHEDULER).toBe(FAKE_SCHEDULERS);
      expect(entry.env?.SSH_AUTH_SOCK).toBe('');
      // askpass: no askpass of the developer's is opened for credentials.
      expect([entry.env?.SSH_ASKPASS, entry.env?.GIT_ASKPASS, entry.env?.SSH_ASKPASS_REQUIRE]).toEqual(['', '', 'never']);
      // The fixture sets nothing about how pulls, rebases or merges behave.
      expect(readFileSync(GIT_CONFIG_FIXTURE, 'utf8')).not.toMatch(/^\[(pull|rebase|merge)\b/m);
    },
  );

  it('starts each run from the fixture again: a copy a run changed is rewritten, an equal one left alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-testiso-'));
    try {
      const first = isolatedEnv(dir);
      expect(readFileSync(first.GIT_CONFIG_GLOBAL, 'utf8')).toBe(readFileSync(GIT_CONFIG_FIXTURE, 'utf8'));
      expect(existsSync(first.XDG_CONFIG_HOME)).toBe(true);
      writeFileSync(first.GIT_CONFIG_GLOBAL, '[maintenance]\n\trepo = /somewhere\n');
      isolatedEnv(dir);
      expect(readFileSync(first.GIT_CONFIG_GLOBAL, 'utf8')).toBe(readFileSync(GIT_CONFIG_FIXTURE, 'utf8'));
      expect(FAKE_SCHEDULERS.split(',').map((each) => each.split(':')[0]).sort()).toEqual(['crontab', 'launchctl', 'schtasks', 'systemctl']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(configs.map((entry) => [entry.label, entry]))(
    '%s takes no editor from the caller\'s shell, so git opening one fails rather than passes or hangs',
    (_label, entry) => {
      expect([entry.env?.GIT_EDITOR, entry.env?.EDITOR, entry.env?.VISUAL]).toEqual(['false', 'false', 'false']);
    },
  );

  it('needs no third-party extension, because the extension is self-contained', () => {
    expect(manifest.extensionDependencies).toBeUndefined();
  });
});

/** @covers REQ-PKG-003 */
describe('UT-PKG-003 — the engines floor is a version that is actually tested', () => {
  it('agrees with the minimum label', () => {
    expect(manifest.engines.vscode).toBe(`^${byLabel.get('minimum').version}`);
  });

  it('types the APIs the engines promise, not newer ones', () => {
    // With `@types/node` 26 and `engines.node` `>=22.12`, `URLPattern` (a Node 24 global)
    // typechecked and would fail on Node 22; with the floor's types it does not (measured).
    // Same for `@types/vscode` and APIs newer than `engines.vscode`.
    const floor = (range) => range.match(/(\d+)\.(\d+)/).slice(1).map(Number);
    const [vscodeMajor, vscodeMinor] = floor(manifest.engines.vscode);
    expect(manifest.devDependencies['@types/vscode']).toBe(`~${vscodeMajor}.${vscodeMinor}.0`);
    expect(floor(manifest.devDependencies['@types/node'])[0]).toBe(floor(manifest.engines.node)[0]);
  });
});

/** @covers REQ-TST-023 */
describe('UT-TST-023 — deterministic waiting', () => {
  /** Write a throwaway test file and run the rule over it. */
  const ruleAgainst = (source) => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-sleep-'));
    const file = join(dir, 'sample.test.mjs');
    writeFileSync(file, source);
    try {
      return checkTierOne({ root: dir, files: [file] }).filter((p) => p.rule === 'REQ-TST-023');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('rejects a fixed sleep', () => {
    const problems = ruleAgainst('await new Promise((r) => setTimeout(r, 500));\n');
    expect(problems).toHaveLength(1);
    expect(problems[0].message).toContain('not on a fixed interval');
  });

  it('rejects a polling interval too', () => {
    expect(ruleAgainst('setInterval(() => {}, 100);\n')).toHaveLength(1);
  });

  it('allows yielding to the event loop, which resumes deterministically', () => {
    expect(ruleAgainst('await new Promise((r) => setImmediate(r));\n')).toEqual([]);
    expect(ruleAgainst('queueMicrotask(() => {});\n')).toEqual([]);
  });

  it('leaves the real suite clean: the gate runs the rule over every tier before tier 1 runs', scansTheRealSuite);

  it('is documented as forbidden, not merely enforced', () => {
    expect(contributing).toContain('Fixed `setTimeout` sleeps are');
  });
});

/**
 * @covers REQ-TST-001
 *
 * The tier boundary's *other three* rules, which had no negative control at all.
 *
 * `checkTierOne` enforces four things — no `vscode`, no spawned git, the filesystem only
 * under a temp directory, and no fixed sleeps. Without a fixture each, a rule is exercised
 * solely by "the real suite is clean", which a rule that never fires satisfies perfectly:
 * the checker whose whole job is to notice, unable to demonstrate that it can.
 *
 * REQ-TST-001 is claimed here, not by a file-level tag on `tools/check-tiers.mjs`, where
 * the checker's own source would vouch for itself.
 */
describe('UT-TST-001 — the tier-1 rules reject what they exist to reject', () => {
  /**
   * Write a throwaway test file *inside a `tools/` directory* and run the rules over it.
   *
   * The directory matters. A fixture written straight into the temp root is in neither
   * tier, so it collects the "belongs to no tier" violation on top of whatever is being
   * tested — and every assertion below would then be reading the wrong problem. Placing
   * it where tier 1 lives makes the fixture a tier-1 test, which is the subject.
   */
  const tier1 = (source) => {
    const root = mkdtempSync(join(tmpdir(), 'gongjubao-tier1-'));
    mkdirSync(join(root, 'tools'));
    const file = join(root, 'tools', 'sample.test.mjs');
    writeFileSync(file, source);
    try {
      return checkTierOne({ root, files: [file] }).filter((p) => p.rule === 'REQ-TST-001');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  /** The same, for a file deliberately placed in neither tier. */
  const stray = (source) => {
    const root = mkdtempSync(join(tmpdir(), 'gongjubao-stray-'));
    mkdirSync(join(root, 'src'));
    const file = join(root, 'src', 'sample.test.mjs');
    writeFileSync(file, source);
    try {
      return checkTierOne({ root, files: [file] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it('places a clean fixture in a tier, so the cases below read the right problem', () => {
    // The control for the helper itself: an ordinary tier-1 test raises nothing, which is
    // what makes "exactly one problem" meaningful in the cases that follow.
    expect(tier1("import { expect } from 'vitest';\nexpect(1).toBe(1);\n")).toEqual([]);
  });

  it('rejects a test that imports vscode, however it reaches for it', () => {
    expect(tier1("import * as vscode from 'vscode';\n")[0].message).toContain('belongs in tier 2');
    expect(tier1("const vscode = require('vscode');\n")).toHaveLength(1);
    expect(tier1("const vscode = await import('vscode');\n")).toHaveLength(1);
  });

  it('rejects a test that spawns git, under either module name', () => {
    expect(tier1("import { execFileSync } from 'node:child_process';\n")[0].message)
      .toContain('must not spawn git');
    expect(tier1("const cp = require('child_process');\n")).toHaveLength(1);
  });

  it('rejects a test that writes to the filesystem without a temp directory', () => {
    const problems = tier1("writeFileSync('/etc/passwd', 'x');\n");
    expect(problems).toHaveLength(1);
    expect(problems[0].message).toContain('without obtaining a temp directory');
    // Every writer, not only the one that happened to be written first.
    expect(tier1("mkdirSync('somewhere');\n")).toHaveLength(1);
    expect(tier1("rmSync('somewhere');\n")).toHaveLength(1);
  });

  it('allows a write that is rooted in one', () => {
    // The rule must not forbid the correct answer — this is the shape every fixture
    // builder in this repository uses.
    expect(tier1("const dir = mkdtempSync(join(tmpdir(), 'x-'));\nwriteFileSync(join(dir, 'a'), 'x');\n"))
      .toEqual([]);
    // And a test that merely reads is not a write.
    expect(tier1("const text = readFileSync('package.json', 'utf8');\n")).toEqual([]);
  });

  it('reports a test file that belongs to no tier at all', () => {
    // The quietest way for a test to stop meaning anything: run by no tier, checked by no
    // rule. `tools/`, `tests/integration/` and `tests/ui/` are the only three places a
    // test may live.
    const problems = stray("expect(1).toBe(1);\n");
    expect(problems.filter((problem) => problem.message.includes('is in no tier'))).toHaveLength(1);
  });

  it('still applies the tier-1 rules to an unclassified file, rather than exempting it', () => {
    // Stated in `tiers.mjs` and worth a control: an early cut exempted unclassified files,
    // which silently disarmed two of this file's own rule fixtures. A file the checker
    // declines to check is a file no rule reaches.
    const problems = stray("import * as vscode from 'vscode';\n");
    expect(problems.some((problem) => problem.message.includes('belongs in tier 2'))).toBe(true);
  });

  it('finds nothing to complain about in the real tier-1 suite: the gate runs the rules over it', () => {
    // The control the four cases above give meaning to: on its own the gate passes whether the
    // rules work or not, which is exactly how it stood before them.
    scansTheRealSuite();
  });
});

/** @covers REQ-TST-024 */
describe('UT-TST-024 — the known runner limitation is documented', () => {
  it('states that CLI tests cannot run alongside the same VS Code channel', () => {
    expect(contributing).toContain(
      'cannot run while another instance of the same VS Code channel',
    );
  });

  it('prescribes the workaround', () => {
    expect(contributing).toMatch(/develop in Insiders and run CLI tests against Stable/i);
  });
});

/**
 * REQ-TST-022's own test is `CI-TST-022`, a mutation-testing check that belongs to this
 * package's CI sitting. What is assertable now is that the rule is written down where a
 * contributor meets it, so this block deliberately claims no coverage.
 */
describe('UT-TST-022 — assert against git, not against ourselves (documented here, enforced in CI)', () => {
  it('is stated in the contributing guide, with the reason', () => {
    expect(contributing).toContain('verify the outcome by invoking');
    expect(contributing).toMatch(/never ran git at all/);
  });

  it('names the commands a tier-2 test should verify with', () => {
    for (const command of ['rev-parse', 'status --porcelain=v2 -z', 'cat-file', 'for-each-ref']) {
      expect(contributing, command).toContain(command);
    }
  });
});

// REQ-TST-033 (headless Linux under xvfb-run) is a property of the CI workflow, which is
// this package's second sitting. Nothing here would prove it, so nothing here claims it.

/**
 * The two checkers that turn the runner's gates on — and had no tests of their own.
 *
 * @covers REQ-TST-020, REQ-TST-014
 *
 * `checkSuitesNonEmpty` and `checkNoVscodeMock` are tested here, positive and negative.
 * `checkSuitesNonEmpty` exists *because* six
 * labelled configurations ran an empty suite and reported success through nine defects
 * into a shipped `.vsix`. A checker written for that failure, and never shown to catch
 * it, is the same shape one level up.
 *
 * Every case below is built as a throwaway tree and run through the real checker, so the
 * negative controls are the inputs the checker claims to reject rather than descriptions
 * of them.
 */
describe('UT-TST-020 — the empty-suite gate can fail', () => {
  /**
   * A synthetic repository: a `.vscode-test.mjs` and whichever tier-2 sources exist.
   *
   * `files` are repository-relative; they are created on disk as well as listed, because
   * `checkSuitesNonEmpty` classifies them by path and the caller in `check-tiers.mjs`
   * obtains them from `collectTestFiles`.
   */
  const treeWith = (configSource, files) => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-suites-'));
    writeFileSync(join(dir, '.vscode-test.mjs'), configSource);
    const absolute = files.map((relative) => {
      const path = join(dir, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '// a tier-2 test\n');
      return path;
    });
    try {
      return checkSuitesNonEmpty({ root: dir, files: absolute });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  const OK_CONFIG = `
    const suite = (name) => \`out/test/\${name}/**/*.test.js\`;
    export default [
      { label: 'default', files: suite('default') },
      { label: 'multiRoot', files: suite('multi-root') },
    ];
  `;

  it('passes a configuration whose every suite has sources', () => {
    expect(treeWith(OK_CONFIG, [
      join('tests', 'integration', 'default', 'a.test.ts'),
      join('tests', 'integration', 'multi-root', 'b.test.ts'),
    ])).toEqual([]);
  });

  it('rejects the exact failure it was written for — a suite with no sources', () => {
    // Delete `tests/integration/multi-root/` and the `multiRoot` label still runs, still
    // prints "0 passing", and without this check still reports success.
    const problems = treeWith(OK_CONFIG, [join('tests', 'integration', 'default', 'a.test.ts')]);
    expect(problems).toHaveLength(1);
    expect(problems[0].rule).toBe('REQ-TST-020');
    expect(problems[0].message).toContain('suite "multi-root" has no source');
  });

  it('rejects a label that names no suite of its own', () => {
    const problems = treeWith(`
      const suite = (name) => \`out/test/\${name}/**/*.test.js\`;
      export default [
        { label: 'default', files: suite('default') },
        { label: 'insiders' },
      ];
    `, [join('tests', 'integration', 'default', 'a.test.ts')]);
    expect(problems.some((p) => p.message.includes('every label must name its own'))).toBe(true);
  });

  it('rejects a literal glob, which it cannot verify is non-empty', () => {
    const problems = treeWith(`
      export default [{ label: 'default', files: 'out/**/*.js' }];
    `, [join('tests', 'integration', 'default', 'a.test.ts')]);
    expect(problems.some((p) => p.message.includes('bypasses suite()'))).toBe(true);
  });

  it('rejects a tree with no tier-2 sources at all', () => {
    const problems = treeWith('export default [];', []);
    expect(problems.some((p) => p.message.includes('no tier-2 sources'))).toBe(true);
  });

  it('rejects a missing runner configuration rather than finding nothing to check', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-suites-'));
    try {
      expect(checkSuitesNonEmpty({ root: dir, files: [] }))
        .toEqual([{ rule: 'REQ-TST-020', file: '.vscode-test.mjs', line: 0, message: 'is missing' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes this repository, which is the positive control', () => {
    expect(checkSuitesNonEmpty({ root: ROOT, files: collectTestFiles(ROOT) })).toEqual([]);
  });
});

/** @covers REQ-TST-014 */
describe('UT-TST-014 — the vscode-mock gate can fail', () => {
  const treeWith = (paths) => {
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-mocks-'));
    for (const relative of paths) {
      const path = join(dir, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'export default {};\n');
    }
    try {
      return checkNoVscodeMock(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('finds a mock in any of the three spellings', () => {
    for (const name of ['vscode.ts', 'vscode.js', 'vscode.mjs']) {
      const problems = treeWith([join('tools', '__mocks__', name)]);
      expect(problems, name).toHaveLength(1);
      expect(problems[0].rule).toBe('REQ-TST-014');
    }
  });

  it('finds one nested anywhere, not only beside the tests', () => {
    expect(treeWith([join('src', 'deep', 'nested', '__mocks__', 'vscode.ts')])).toHaveLength(1);
  });

  it('leaves an unrelated __mocks__ directory alone', () => {
    // The rule is about `vscode` specifically; mocking a network client is not its business.
    expect(treeWith([join('tools', '__mocks__', 'node-fetch.ts')])).toEqual([]);
  });

  it('leaves a file merely named vscode.ts alone when it is not a mock', () => {
    expect(treeWith([join('src', 'vscode.ts')])).toEqual([]);
  });

  it('passes this repository, which is the positive control', () => {
    expect(checkNoVscodeMock(ROOT)).toEqual([]);
  });
});

/**
 * The runner's own empty-suite guard.
 *
 * @covers REQ-TST-020
 *
 * `failZero` makes a labelled configuration that runs an empty suite fail rather than exit 0.
 * Without this test it could be deleted and every gate would stay green — the repair to a
 * gate that could not fail being itself unguarded. Asserted against the *resolved* configuration rather
 * than the file's text, so a label that stops inheriting `shared` is caught too.
 */
describe('UT-TST-020 — an empty suite is a failure in every configuration', () => {
  it('sets failZero on all twenty-one, not only the one that is usually run', () => {
    for (const entry of configs) {
      expect(entry.mocha?.failZero, entry.label).toBe(true);
    }
    expect(configs).toHaveLength(21);
  });
});

/**
 * Gate 4 — the tier-3 flow gate.
 *
 * @covers REQ-TST-030
 *
 * `run-ui-tests.mjs` used to print a table and exit 0, so CI's `tier 3 (ubuntu, xvfb)`
 * job was green against zero assertions — the same shape as the empty tier-2 suite, in
 * the tier that was supposed to be the backstop for it. Worse, the table's readiness
 * column was hand-written and had gone stale: it claimed one surface was built when six
 * were, so even read as prose it was wrong.
 *
 * Every case below drives the real checker on constructed data, and the first one is the
 * one that matters: a done surface with no suite must be a failure. If that stops firing,
 * the gate is decorative again and nothing else here would notice.
 */
describe('UT-TST-030 — tier 3 runs every window, then fails with all results', () => {
  it('runs the windows after a failing one, and reports each', () => {
    const ran = [];
    const exec = (name) => { ran.push(name); return name === 'main' ? 1 : 0; };
    const result = runWindows(['main', 'fresh', 'large'].map((name) => ({ name, run: () => exec(name) })));
    expect(ran).toEqual(['main', 'fresh', 'large']);
    expect(result.failed).toEqual(['main']);
    expect(result.lines).toEqual(['tier 3 main: failed (exit 1)', 'tier 3 fresh: passed', 'tier 3 large: passed']);
  });

  it('counts a window that could not start, or was killed, as failed', () => {
    const result = runWindows([{ name: 'main', run: () => null }, { name: 'fresh', run: () => { throw new Error('ENOENT'); } }]);
    expect(result.failed).toEqual(['main', 'fresh']);
    expect(result.lines[1]).toBe('tier 3 fresh: failed (ENOENT)');
  });
});

describe('UT-TST-030 — the tier-3 gate can fail', () => {
  const flows = [
    { flow: 'first flow', owner: 'WP-9.1', suite: 'first.test.js' },
    { flow: 'second flow', owner: 'WP-9.2', suite: 'second.test.js' },
  ];
  const check = ({ statuses, suites = [], baseline = [] }) =>
    checkUiFlows({
      statuses: new Map(Object.entries(statuses)),
      suites: new Set(suites),
      baseline: new Set(baseline),
      flows,
    });
  const both = { 'WP-9.1': 'done', 'WP-9.2': 'done' };

  it('fails the build on a done surface whose suite was never written', () => {
    const problems = check({ statuses: both, suites: ['first.test.js'] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('second flow');
    expect(problems[0]).toContain('second.test.js');
  });

  it('passes when every done surface has its suite', () => {
    expect(check({ statuses: both, suites: ['first.test.js', 'second.test.js'] })).toEqual([]);
  });

  it('asks nothing of a surface that is not built yet', () => {
    expect(check({ statuses: { ...both, 'WP-9.2': 'not started' }, suites: ['first.test.js'] })).toEqual([]);
    expect(check({ statuses: { ...both, 'WP-9.2': 'in progress' }, suites: ['first.test.js'] })).toEqual([]);
  });

  it('lets a baselined flow through, so the debt is visible rather than red', () => {
    expect(check({ statuses: both, suites: ['first.test.js'], baseline: ['second.test.js'] })).toEqual([]);
  });

  it('fails on a baseline entry whose suite exists now, so the list can only shrink', () => {
    const problems = check({
      statuses: both, suites: ['first.test.js', 'second.test.js'], baseline: ['second.test.js'],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`remove it from ${UI_BASELINE_PATH}`);
  });

  it('fails on a baseline entry naming a flow the requirement does not list', () => {
    const problems = check({
      statuses: both, suites: ['first.test.js', 'second.test.js'], baseline: ['invented.test.js'],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('no flow REQ-TST-030 requires');
  });

  // The stale-readiness failure itself. The old table said WP-0.7 was the only built
  // surface long after six had shipped, because it was hand-written beside the handover notes
  // rather than read out of it. A package that is renamed or dropped must be loud.
  it('fails when the flow table names a package the handover notes do not', () => {
    const problems = check({ statuses: { 'WP-9.1': 'done' } });
    expect(problems.some((p) => p.includes('WP-9.2') && p.includes('drifted'))).toBe(true);
  });
});

/**
 * …and the same checker against the real repository, which is the positive control.
 *
 * @covers REQ-TST-030
 *
 * Every case above builds its own data, so all seven would pass against a flow table that
 * had drifted from the handover notes — which is exactly the defect being fixed. This one reads
 * both real files.
 */
describe('UT-TST-030 — the real flow table and the real baseline agree', () => {
  const statuses = REAL_STATUSES;
  const uiDir = join(ROOT, 'tests', 'ui');
  const suites = new Set(readdirSync(uiDir).filter((name) => /\.test\.[cm]?js$/.test(name)));
  const baseline = new Set(
    readFileSync(join(ROOT, UI_BASELINE_PATH), 'utf8')
      .split('\n').map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
  );

  it('names a package the handover notes define for every flow', (ctx) => {
    if (PUBLIC_TREE) { ctx.task.meta.skipReason = 'the public tree has no handover notes'; ctx.skip(); }
    for (const { flow, owner } of UI_FLOWS) expect(statuses.has(owner), `${flow} → ${owner}`).toBe(true);
  });

  it('lists all seven flows REQ-TST-030 requires', () => {
    expect(UI_FLOWS).toHaveLength(7);
    expect(new Set(UI_FLOWS.map((f) => f.suite)).size).toBe(7);
  });

  it('has at least one suite, so the gate is not passing on an empty directory', () => {
    expect(suites.size).toBeGreaterThan(0);
  });

  it('has nothing to complain about', (ctx) => {
    if (PUBLIC_TREE) { ctx.task.meta.skipReason = 'the public tree has no handover notes'; ctx.skip(); }
    expect(checkUiFlows({ statuses, suites, baseline })).toEqual([]);
  });
});

/**
 * The tier-3 runner's own workspace-trust canary (REQ-TST-027).
 *
 * @covers REQ-TST-027
 *
 * REQ-TST-027 requires each runner to carry a test that fails the day it stops forcing
 * workspace trust. `tests/integration/untrusted/untrusted.test.ts` is tier 2's, and it can
 * read `vscode.workspace.isTrusted` directly. Tier 3 cannot: it drives the chrome, and the
 * chrome shows nothing about a feature that has been disabled at launch.
 *
 * The first cut of this was a tier-3 suite reading the command palette for
 * **Workspaces: Manage Workspace Trust**. It worked, and it was deleted anyway: opening the
 * palette through `vscode-extension-tester` succeeds about four times in five and can take
 * twenty seconds — measured, see `tests/ui/support/chrome.js` — which is not something a
 * gate can be built on. A canary that cries once a week is worse than no canary.
 *
 * What actually needs watching is not the rendered window but **the launcher's argument
 * list**, and that is a file on disk. Reading it here is faster, exact, and fails for the
 * one reason it should: the dependency changed.
 */
// `vscode-extension-tester` is installed by `npm run install:dev` into `tools/dev-env`,
// not by the root `npm ci`, so a tier-1 run on a build-only checkout has no file to read.
// Skipped, visibly, rather than failed: the canary watches a dependency the dev environment
// owns, and CI's tier-3 job runs this file after installing it (`ci.yml`, asserted by
// UT-CI-008), so the watch is kept where the dependency is.
const EXTESTER = join(ROOT, 'tools', 'dev-env', 'node_modules', 'vscode-extension-tester', 'out');
const INSTALLED = existsSync(join(EXTESTER, 'browser.js'));
describe('UT-TST-027 — the tier-3 runner still forces workspace trust (needs `npm run install:dev`)', () => {
  // The reason travels in the case's meta to the test report's Pending list.
  beforeEach((ctx) => {
    if (INSTALLED) return;
    ctx.task.meta.skipReason = 'vscode-extension-tester not installed in tools/dev-env (npm run install:dev)';
    ctx.skip();
  });
  // The body still runs at collection time when the block is skipped, so the read is guarded.
  const source = INSTALLED ? readFileSync(join(EXTESTER, 'browser.js'), 'utf8') : '';

  // The control. Every assertion below is an *absence* check one edit away from passing
  // against a file that moved, was renamed, or stopped being the launcher — and a negative
  // result from a broken probe looks exactly like a real one.
  it('is reading the file that builds the launch arguments', () => {
    expect(source).toContain('--user-data-dir=');
    expect(source).toContain('--disable-updates');
    expect(source).toContain('resourceToLaunchArg');
  });

  it('still hardcodes --disable-workspace-trust, which is why REQ-ARC-041 has no tier', () => {
    expect(
      source.includes('--disable-workspace-trust'),
      'vscode-extension-tester no longer forces trust — write the real REQ-ARC-041 test at tier 3',
    ).toBe(true);
  });

  // REQ-TST-027's obstacle is not the flag alone but that nothing can remove it. A config field for arguments is
  // harmless only in the `runner` section, which the ExTester Runner extension reads and `extest` does not. What
  // breaks that: such a field in the `setup` or `run` section, or code of the tester that reads one of them.
  const argumentFields = (config, code) => {
    const runner = /interface ExTesterRunnerConfig \{[\s\S]*?^\}/m;
    // The name anywhere, in any spelling of the field; the bare words only as a field, as the comments use them too.
    const names = (text) => [...new Set(text.match(/\w*Arg(?:s|uments)\w*|\b(?:args|arguments)\b(?=["']?\??\s*:)/g))];
    return [...names(config.replace(runner, '')).map((name) => `${name} outside the runner section`),
      ...names(runner.exec(config)?.[0] ?? '').filter((name) => new RegExp(`\\b${name}\\b`).test(code)).map((name) => `${name} is read`),
      ...(/\b(?:cfg|config)\.runner\b/.test(code) ? ['the runner section is read'] : [])];
  };

  it('still offers no way to reach that argument list from a caller', () => {
    const config = readFileSync(join(EXTESTER, 'config.d.ts'), 'utf8');
    // config.js only resolves the paths of each section; its own tests are no part of a run.
    const code = readdirSync(EXTESTER, { recursive: true }).map(String)
      .filter((file) => file.endsWith('.js') && file !== 'config.js' && !/^test[\\/]/.test(file))
      .map((file) => readFileSync(join(EXTESTER, file), 'utf8')).join('\n');
    expect(config).toContain('interface ExTesterRunConfig {');
    expect(config).toContain('interface ExTesterRunnerConfig {');
    expect(code).toContain('cfg.run');
    expect(argumentFields(config, code)).toEqual([]);
    // The controls: a field planted where a run reads it, and the runner's field read by the launcher.
    for (const spelling of ['launchArgs?: string[];', 'readonly launchArgs?: string[];', '"launchArgs"?: string[];',
      'vscode?: { launchArgs?: string[] };', 'launch?: Pick<LaunchOptions, "launchArgs">;']) {
      const planted = config.replace('interface ExTesterRunConfig {', () => `interface ExTesterRunConfig {\n    ${spelling}`);
      expect(argumentFields(planted, code), spelling).toEqual(['launchArgs outside the runner section']);
    }
    for (const name of ['launchArguments', 'extraArgs', 'additionalArgs', 'args', 'arguments']) {
      const planted = config.replace('interface ExTesterRunConfig {', () => `interface ExTesterRunConfig {\n    ${name}?: string[];`);
      expect(argumentFields(planted, code), name).toEqual([`${name} outside the runner section`]);
    }
    const field = config.replace('interface ExTesterRunnerConfig {', '$&\n    plantedArgs?: string[];');
    expect(argumentFields(field, `${code}\nargs.push(...cfg.runner.plantedArgs);`)).toEqual(['plantedArgs is read', 'the runner section is read']);
  });
});

/** @covers REQ-TST-030 */
describe('UT-TST-030 — tier 3 gates on the VS Code the engines promise', () => {
  it('pins the gating run to the engines floor, read from the manifest', () => {
    // Without `-c` the tester downloaded the latest stable at run time, so a VS Code release
    // could turn the gate red with nothing changed in the tree.
    expect(uiCodeVersion([], manifest)).toBe(manifest.engines.vscode.replace(/^\D+/, ''));
    expect(uiCodeVersion([], { engines: { vscode: '^1.140.2' } })).toBe('1.140.2');
    expect(() => uiCodeVersion([], { engines: {} })).toThrow('engines.vscode');
  });

  it('runs the newest only when asked, and the runner passes the version to every window', () => {
    expect(uiCodeVersion(['node', 'run-ui-tests.mjs', '--newest'], manifest)).toBe('max');
    const runner = readFileSync(join(ROOT, 'tools', 'run-ui-tests.mjs'), 'utf8');
    // Every window's extest steps come from uiWindowSteps (below), which puts `-c` in each.
    expect(runner).not.toMatch(/EXTEST, '(setup-and-run|run-tests)'/);
    expect(runner.match(/uiWindowSteps\(\{ vsix: VSIX, codeVersion: CODE_VERSION,/g)).toHaveLength(1);
  });

  const window = { codeVersion: '1.140.2', extensionsDir: '.vscode-test/ui-extensions', settings: 'tests/ui/settings.json',
    suites: ['/r/tests/ui/a.test.js'], resources: ['/scratch'] };

  it('packages this tree and runs in one step without --vsix', () => {
    expect(uiWindowSteps({ vsix: null, ...window })).toEqual([
      ['setup-and-run', '-c', '1.140.2', '-e', '.vscode-test/ui-extensions', '-o', 'tests/ui/settings.json', '/r/tests/ui/a.test.js', '-r', '/scratch'],
    ]);
  });

  it('with --vsix installs that build instead of packaging, then runs the same suites', () => {
    expect(uiWindowSteps({ vsix: '/builds/old.vsix', ...window })).toEqual([
      ['get-vscode', '-c', '1.140.2'],
      ['get-chromedriver', '-c', '1.140.2'],
      ['install-vsix', '-f', '/builds/old.vsix', '-e', '.vscode-test/ui-extensions'],
      ['run-tests', '-c', '1.140.2', '-e', '.vscode-test/ui-extensions', '-o', 'tests/ui/settings.json', '/r/tests/ui/a.test.js', '-r', '/scratch'],
    ]);
  });

  it('installs the extra extensions after this one and before the suites, with or without --vsix', () => {
    const extras = ['/v/fixture-grammar.vsix'];
    expect(uiWindowSteps({ vsix: null, extras, ...window })).toEqual([
      ['setup-tests', '-c', '1.140.2', '-e', '.vscode-test/ui-extensions'],
      ['install-vsix', '-f', '/v/fixture-grammar.vsix', '-e', '.vscode-test/ui-extensions'],
      ['run-tests', '-c', '1.140.2', '-e', '.vscode-test/ui-extensions', '-o', 'tests/ui/settings.json', '/r/tests/ui/a.test.js', '-r', '/scratch'],
    ]);
    expect(uiWindowSteps({ vsix: '/builds/old.vsix', extras, ...window })).toEqual([
      ['get-vscode', '-c', '1.140.2'],
      ['get-chromedriver', '-c', '1.140.2'],
      ['install-vsix', '-f', '/builds/old.vsix', '-e', '.vscode-test/ui-extensions'],
      ['install-vsix', '-f', '/v/fixture-grammar.vsix', '-e', '.vscode-test/ui-extensions'],
      ['run-tests', '-c', '1.140.2', '-e', '.vscode-test/ui-extensions', '-o', 'tests/ui/settings.json', '/r/tests/ui/a.test.js', '-r', '/scratch'],
    ]);
    // The fixture grammar (MV-ARC-045's tier 3 half) is packaged by the runner and passed to every window.
    const runner = readFileSync(join(ROOT, 'tools', 'run-ui-tests.mjs'), 'utf8');
    expect(runner).toMatch(/extras: EXTRAS/);
    expect(runner).toMatch(/tests', 'ui', 'fixtures', 'grammar-extension'/);
  });

  it('is wired into the runner: --vsix is read, checked to exist, and its version printed', () => {
    const runner = readFileSync(join(ROOT, 'tools', 'run-ui-tests.mjs'), 'utf8');
    expect(runner).toMatch(/optionValue\(process\.argv, '--vsix'\)/);
    expect(runner).toMatch(/--vsix names no file/);
    expect(runner).toMatch(/'unzip', \['-p', VSIX, 'extension\/package\.json'\]/);
  });

  it('runs a named VS Code with --vscode, and refuses one without a version', () => {
    expect(uiCodeVersion(['node', 'run-ui-tests.mjs', '--vscode', '1.144.0'], manifest)).toBe('1.144.0');
    expect(uiCodeVersion(['--vscode=1.141.0'], manifest)).toBe('1.141.0');
    expect(() => uiCodeVersion(['--vscode'], manifest)).toThrow('--vscode');
    expect(() => uiCodeVersion(['--vscode', '--newest'], manifest)).toThrow('--vscode');
  });

  const all = ['/r/tests/ui/branches.test.js', '/r/tests/ui/fresh/diff-find.test.js', '/r/tests/ui/large/log-large.test.js'];
  it('keeps every suite without --suite', () => {
    expect(uiSuites([], all, '/r')).toEqual({ selected: all, unknown: [] });
  });

  it('picks the named suites, by path from the root, by file name, or absolute, and names the unknown ones', () => {
    expect(uiSuites(['--suite', 'tests/ui/fresh/diff-find.test.js'], all, '/r').selected).toEqual(['/r/tests/ui/fresh/diff-find.test.js']);
    expect(uiSuites(['--suite', 'diff-find.test.js', '--suite=/r/tests/ui/branches.test.js'], all, '/r').selected)
      .toEqual(['/r/tests/ui/branches.test.js', '/r/tests/ui/fresh/diff-find.test.js']);
    expect(uiSuites(['--suite', 'nope.test.js'], all, '/r')).toEqual({ selected: [], unknown: ['nope.test.js'] });
    expect(() => uiSuites(['--suite'], all, '/r')).toThrow('--suite');
  });

  it('is wired into the runner: each window keeps only the selected suites, and an empty window is skipped', () => {
    const runner = readFileSync(join(ROOT, 'tools', 'run-ui-tests.mjs'), 'utf8');
    expect(runner).toMatch(/uiSuites\(process\.argv/);
  });
});

/** @covers REQ-GIT-053 */
describe('UT-GIT-053 — no tier-2 assertion takes an object name to be SHA-1 only', () => {
  // sha256Reftable failed the 0.11.6 release on three controls written as `/^[0-9a-f]{40}$/`: the entry was
  // there, a 64-digit name. A pattern for an object name takes both lengths, `(?:[0-9a-f]{64}|[0-9a-f]{40})`.
  it('pairs every 40-digit hex pattern in the tier-2 suite with the 64-digit one', () => {
    const offenders = collectTestFiles(join(ROOT, 'tests', 'integration')).flatMap((file) =>
      readFileSync(file, 'utf8').split('\n').flatMap((line, index) =>
        line.includes('[0-9a-f]{40}') && !/\{64\}|\{24\}/.test(line) ? [`${file.slice(ROOT.length + 1)}:${index + 1}`] : []));
    expect(offenders).toEqual([]);
  });
});
