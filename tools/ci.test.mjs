/**
 * The CI workflow and the packaging gate —
 * REQ-CI-001…005, REQ-CI-008, REQ-PKG-001, REQ-PKG-002, REQ-PKG-004, REQ-PKG-005.
 *
 * The workflows are parsed as YAML, not pattern-matched: a text search would pass on a
 * workflow that mentions `npm ci` inside a comment, and fail on one that is correct but
 * formatted differently.
 */

import { describe, it, expect } from 'vitest';
import { CI_LABELS, EXPERIMENTAL_LABELS, PUBLISH_REFUSED, RELEASE_STAGES, changelogSection, releaseAssets, tierTwoSteps, releaseRecord, failingTests, releaseSummary, stepFilter, updateStep } from './release-local.mjs';
import { previousTag } from './previous-release.mjs';
import * as previousReleaseModule from './previous-release.mjs';
import { readFileSync, existsSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { COPIED, writeNotices } from './notices.mjs';
import { pivotSteps, pivotRecovery } from '../src/core/rewrite/pivot.ts';
import { resetArgs } from '../src/core/rewrite/reset.ts';
import { undoArgs } from '../src/core/rewrite/undo.ts';
import { rebaseRollbackArgs } from '../src/core/apply/rebase.ts';
import { renameRemoteArgs, removeRemoteArgs, addRemoteArgs } from '../src/core/branches/manage.ts';
import { rewriteStepTitle } from '../src/core/review/describe.ts';
import { acceptArgs } from '../src/core/conflicts/types.ts';
import { checkoutArgs } from '../src/core/branches/checkout.ts';
import { blameArgs } from '../src/core/blame/blame.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { PUBLIC_TREE } from './spec.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (name) => parseYaml(readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8'));

// The public tree holds only the release workflow: the cases that read ci.yml or perf-baseline.yml skip there.
const ONLY_RELEASE = 'the public tree holds only the release workflow';
const ci = PUBLIC_TREE ? null : load('ci.yml');
const release = load('release.yml');
const perfBaseline = PUBLIC_TREE ? null : load('perf-baseline.yml');
const itCi = (name, fn) => it(name, (ctx) => {
  ctx.task.meta.skipReason = PUBLIC_TREE ? ONLY_RELEASE : undefined;
  if (PUBLIC_TREE) ctx.skip();
  return fn(ctx);
});
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
const snapshot = readFileSync(join(ROOT, 'tests', 'vsix-files.snapshot'), 'utf8').trim().split(/\r?\n/);

/** Every `run:` line in a job, flattened. */
const runsOf = (job) => (job.steps ?? []).flatMap((step) => (step.run ? [step.run] : []));
const allRuns = (workflow) => Object.values(workflow.jobs).flatMap(runsOf);

/** @covers REQ-CI-001 */
describe('UT-CI-001 — the platform matrix', () => {
  itCi('runs tier 1 on Linux, macOS and Windows', () => {
    expect(ci.jobs.unit.strategy.matrix.os).toEqual(
      expect.arrayContaining(['ubuntu-latest', 'macos-latest', 'windows-latest']),
    );
  });

  itCi('runs tier 2 on all three platforms', () => {
    const platforms = new Set(ci.jobs.integration.strategy.matrix.include.map((entry) => entry.os));
    expect([...platforms]).toEqual(
      expect.arrayContaining(['ubuntu-latest', 'macos-latest', 'windows-latest']),
    );
  });

  itCi('runs tier 3 on Linux only', () => {
    expect(ci.jobs.ui['runs-on']).toBe('ubuntu-latest');
  });

  itCi('produces the nine checks the acceptance describes', () => {
    // 3 unit + 5 integration configurations + 1 UI. The sixth integration entry is the
    // git-version matrix REQ-CI-003 adds, which the acceptance's arithmetic predates.
    const unit = ci.jobs.unit.strategy.matrix.os.length;
    const integration = ci.jobs.integration.strategy.matrix.include.length;
    expect(unit).toBe(3);
    expect(integration).toBeGreaterThanOrEqual(5);
    expect(unit + integration + 1).toBeGreaterThanOrEqual(9);
  });
});

/** @covers REQ-TST-033 */
describe('UT-TST-033 — headless Linux', () => {
  itCi('wraps the tier-3 run in xvfb-run -a', () => {
    expect(runsOf(ci.jobs.ui).join('\n')).toContain('xvfb-run -a');
  });

  itCi('wraps the tier-2 run in xvfb on Linux', () => {
    expect(runsOf(ci.jobs.integration).join('\n')).toContain('xvfb-run -a');
  });
});

/** @covers REQ-CI-002 */
describe('UT-CI-002 — the VS Code version matrix', () => {
  const entries = ci?.jobs.integration.strategy.matrix.include ?? [];

  itCi('covers stable, insiders and the engines floor', () => {
    const versions = new Set(entries.map((entry) => entry.vscode));
    expect(versions).toContain('stable');
    expect(versions).toContain('insiders');
    expect(versions).toContain('minimum');
  });

  itCi('marks insiders as a signal rather than a blocker', () => {
    const insiders = entries.find((entry) => entry.vscode === 'insiders');
    expect(insiders.experimental).toBe(true);
    // The job-level expression must actually consume that flag.
    expect(ci.jobs.integration['continue-on-error']).toContain('matrix.experimental');
  });

  itCi('does not let any other configuration continue on error', () => {
    for (const entry of entries.filter((candidate) => candidate.vscode !== 'insiders')) {
      expect(entry.experimental, entry.vscode).toBeUndefined();
    }
  });
});

/** @covers REQ-CI-003 */
describe('UT-CI-003 — the git version matrix', () => {
  // The git-integrity check of drp (piv): on git 2.25 to 2.29 `checkout`, `reset`, `blame` and `remote rename|remove`
  // read `--end-of-options` as an operand (measured; 2.44.4 and 2.56 accept it): every replay stopped at its
  // first step with "--detach does not take a path argument '--end-of-options'", exit 128. Every other command
  // the extension terminates was probed on 2.25, 2.26, 2.29, 2.44.4, 2.45.0 and 2.56 and accepts it.
  describe('no argv of checkout, reset, blame or remote rename|remove carries --end-of-options (git 2.25 to 2.29 refuse it)', () => {
    const all = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
      ? all(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : []));
    it('in the source', () => {
      const offending = all('src').flatMap((file) => readFileSync(file, 'utf8').split('\n').map((line, index) => ({ line, at: `${file}:${index + 1}` })))
        .filter(({ line }) => /\[\s*'(checkout|reset|blame)'[^\]]*'--end-of-options'|\[\s*'remote',\s*'(rename|remove)'[^\]]*'--end-of-options'/.test(line))
        .map(({ at }) => at);
      expect(offending).toEqual([]);
    });
    it('in what the builders return: the operands straight after the options, and one that begins with a dash refused', () => {
      const hash = 'a'.repeat(40);
      expect(pivotSteps({ at: hash, oldest: 'b'.repeat(40) }).map((step) => step.args)).toEqual([
        ['checkout', '--no-overwrite-ignore', '--detach', hash, '--'],
        ['reset', '--soft', `${'b'.repeat(40)}^`, '--'],
      ]);
      expect(pivotSteps({ at: hash, oldest: hash, orphan: 'gongjubao-squash-x' })[0].args)
        .toEqual(['checkout', '--no-overwrite-ignore', '--orphan', 'gongjubao-squash-x', hash, '--']);
      expect(pivotRecovery({ at: hash, oldest: hash, orphan: 'o' }, 'work')).toContainEqual(['checkout', '--no-guess', 'work', '--']);
      expect(resetArgs('keep', hash)).toEqual(['reset', '--keep', hash, '--']);
      expect(undoArgs({ hash, parents: 1 })).toEqual([['reset', '--mixed', `${hash}^`, '--']]);
      expect(rebaseRollbackArgs(hash)).toEqual(['reset', '--keep', hash, '--']);
      expect(() => pivotSteps({ at: '--orphan=x', oldest: hash })).toThrow(/begins with "-"/);
      expect(renameRemoteArgs('origin', 'upstream')).toEqual(['remote', 'rename', 'origin', 'upstream']);
      expect(removeRemoteArgs('origin')).toEqual(['remote', 'remove', 'origin']);
      expect(acceptArgs('ours', ['a.txt'])[0]).toEqual(['checkout', '--ours', '--', 'a.txt']);
      // Built with `push`, which the scan above does not see.
      expect(checkoutArgs({ ref: 'v1.0' })).toEqual(['checkout', '--no-overwrite-ignore', '--no-guess', 'v1.0', '--']);
      expect(checkoutArgs({ ref: 'main', branch: true })).toEqual(['switch', '--no-overwrite-ignore', '--end-of-options', 'main']);
      expect(blameArgs('a.txt', { hidden: [] })).toEqual(['blame', '--porcelain', '--', 'a.txt']);
      expect(blameArgs('a.txt', { hidden: [] }, hash)).toEqual(['blame', '--porcelain', hash, '--', 'a.txt']);
      expect(() => checkoutArgs({ ref: '--orphan=x' })).toThrow(/begins with "-"/);
      expect(() => blameArgs('a.txt', { hidden: [] }, '-L1')).toThrow(/begins with "-"/);
      expect(() => addRemoteArgs('-x', 'https://x')).toThrow(/begins with "-"/);
    });
    it('titles a revision step that ends in a bare `--` by what it does, not as a path step', () => {
      const title = (argv) => rewriteStepTitle(argv).message;
      expect(title(['checkout', '--no-guess', 'feature', '--'])).toBe('Check the branch out again');
      expect(title(['checkout', '--', 'a.txt'])).toBe('Put the selected files back as the parent has them');
      expect(title(['reset', '--mixed', `${'a'.repeat(40)}^`, '--'])).toBe('Move the branch to the parent, keeping the changes in the working tree');
      expect(title(['reset', '--', 'a.txt'])).toBe('Unstage the selected files');
      // A partial plan's restore is not titled as the plan's own steps.
      expect(title(['checkout', '--no-recurse-submodules', 'a'.repeat(40), '--', 'a.txt'])).toBe('Put the selected files back as the commit has them');
      expect(title(['reset', '--no-quiet', 'a'.repeat(40), '--'])).toBe('Move HEAD back to the commit, keeping the files as they are');
      expect(title(['clean', '-f', '-q', '--end-of-options', '--', 'a.txt'])).toBe('Delete the copies of the selected files the commit deleted');
      expect(title(['clean', '-f', '--end-of-options', '--', 'a.txt'])).toBe('Delete the selected files the commit added');
      expect(() => resetArgs('hard', '--orphan=x')).toThrow(/begins with "-"/);
      expect(() => renameRemoteArgs('origin', '-x')).toThrow(/begins with "-"/);
    });
  });

  itCi('runs tier 2 against an oldest-supported git as well as the default', () => {
    const gits = ci.jobs.integration.strategy.matrix.include.map((entry) => entry.git);
    expect(gits).toContain('oldest');
    // The rest run against whatever the runner ships, which is the newest available.
    expect(gits.filter((git) => git === undefined).length).toBeGreaterThan(0);
  });

  itCi('pins the oldest version in the workflow environment', () => {
    expect(ci.env.OLDEST_GIT).toMatch(/^\d+\.\d+/);
  });

  itCi('documents that floor in the README, as the requirement demands', () => {
    const floor = ci.env.OLDEST_GIT.split('.').slice(0, 2).join('.');
    expect(readme).toContain(`git ${floor}`);
  });

  itCi('names the flags whose version floors are the reason for the matrix', () => {
    for (const flag of ['--pathspec-from-file', '--ignore-revs-file', '--update-refs']) {
      expect(readme, flag).toContain(flag);
    }
  });
});

/** @covers REQ-CI-004 */
describe('UT-CI-004 — the quality gates', () => {
  const gateRuns = ci ? runsOf(ci.jobs.gates).join('\n') : '';

  for (const [name, command] of [
    ['type check', 'npm run typecheck'],
    ['architectural lint rules', 'npm run check:architecture'],
    ['manifest and command surface', 'npm run check:manifest'],
    ['tier boundaries', 'npm run check:tiers'],
    ['traceability', 'npm run traceability'],
    ['packaging and the file-list snapshot', 'npm run check:package'],
  ]) {
    itCi(`gates on ${name}`, () => {
      expect(gateRuns).toContain(command);
    });
  }

  itCi('gates on all three tiers', () => {
    expect(allRuns(ci).join('\n')).toContain('npm test');
    expect(allRuns(ci).join('\n')).toContain('vscode-test --label');
    expect(allRuns(ci).join('\n')).toContain('npm run test:ui');
  });

  // The previous assertion only proves the *string* `vscode-test --label` appears, which
  // cannot fail on a wrong label. It did not: the matrix passed its `vscode` *version*
  // (REQ-CI-002's vocabulary) where a `.vscode-test.mjs` *label* belongs (REQ-TST-020's),
  // so every stable tier-2 job died with `Could not find a configuration with label
  // "stable"` — and only after tier 1 went green did any of them get to run.
  itCi('asks vscode-test only for labels the config actually defines', () => {
    const defined = new Set(
      [...readFileSync(join(ROOT, '.vscode-test.mjs'), 'utf8').matchAll(/label:\s*'([^']+)'/g)]
        .map((match) => match[1]),
    );
    expect(defined.size).toBeGreaterThan(0);

    // The labels CI requests come from the tier-2 matrix's `label` values, which the
    // run line interpolates into `--label`.
    const requested = ci.jobs.integration.strategy.matrix.include.map((entry) => entry.label);
    expect(requested.length).toBeGreaterThan(0);

    for (const label of requested) expect([...defined]).toContain(label);
  });

  it('enforces the coverage floors through the test command itself', () => {
    // `npm test` runs vitest with --coverage, whose thresholds fail the run.
    expect(manifest.scripts.test).toContain('--coverage');
  });
});

/** @covers REQ-CI-008 */
describe('UT-CI-008 — reproducible dependency install', () => {
  itCi('uses npm ci in every job, and npm install in none', () => {
    for (const [name, job] of Object.entries(ci.jobs)) {
      const runs = runsOf(job).join('\n');
      if (!runs.includes('npm')) continue;
      expect(runs, name).toContain('npm ci');
      expect(runs, name).not.toMatch(/npm install\b/);
    }
  });

  it('commits the lockfile it installs from', () => {
    expect(existsSync(join(ROOT, 'package-lock.json'))).toBe(true);
    expect(readFileSync(join(ROOT, '.gitignore'), 'utf8')).not.toContain('package-lock.json');
  });

  // The tier-3 driver and Stryker install only for an
  // explicit dev or CI environment. The root `npm ci` is what builds and packages; the dev
  // environment is a second manifest with its own committed lockfile, installed by
  // `npm run install:dev`, and the jobs that need it say so.
  itCi('keeps the dev-only tooling out of the root manifest and in a committed second lockfile', () => {
    const devEnv = JSON.parse(readFileSync(join(ROOT, 'tools', 'dev-env', 'package.json'), 'utf8'));
    for (const name of ['vscode-extension-tester', '@stryker-mutator/core', '@stryker-mutator/vitest-runner']) {
      expect(manifest.devDependencies, name).not.toHaveProperty(name);
      expect(devEnv.devDependencies, name).toHaveProperty(name);
    }
    expect(manifest.scripts['install:dev']).toBe('npm --prefix tools/dev-env ci');
    expect(existsSync(join(ROOT, 'tools', 'dev-env', 'package-lock.json'))).toBe(true);
    // The two jobs that run that tooling install it; the ones that only build do not pay for it.
    expect(runsOf(ci.jobs.ui).join('\n'), 'tier 3').toMatch(/npm ci[\s\S]*npm run install:dev[\s\S]*npm run test:ui/);
    // UT-TST-027 skips itself where the driver is not installed, so the one job that installs
    // it has to run that file, or the canary watches nothing anywhere.
    expect(runsOf(ci.jobs.ui).join('\n'), 'tier 3 runs the canary').toMatch(/npm run install:dev[\s\S]*tools\/runners\.test\.mjs -t UT-TST-027/);
    expect(runsOf(ci.jobs.gates).join('\n'), 'gates').toContain('npm run install:dev');
    for (const name of ['unit', 'integration']) expect(runsOf(ci.jobs[name]).join('\n'), name).not.toContain('install:dev');
  });
});

/** @covers REQ-CI-005 */
describe('UT-CI-005 — release is tag-driven, one artifact', () => {
  it('runs every job only in the public repository, directly or through needs', () => {
    const guard = "github.repository == 'wireless-cable/gongjubao'";
    for (const [file, workflow] of Object.entries(PUBLIC_TREE ? { release } : { ci, release, perfBaseline })) {
      for (const [name, job] of Object.entries(workflow.jobs)) {
        if (job.needs) expect([job.needs].flat().length, `${file} ${name}`).toBeGreaterThan(0);
        else expect(job.if, `${file} ${name}`).toBe(guard);
      }
    }
  });

  it('starts the release only on a pushed v* tag, and the CI matrix only when dispatched', () => {
    // REQ-CI-004/005: the local CI gates every push; GitHub runs no check on a push or a pull request.
    expect(release.on).toEqual({ push: { tags: ['v*'] } });
    if (!PUBLIC_TREE) expect(Object.keys(ci.on)).toEqual(['workflow_dispatch']);
  });

  itCi('runs locally every integration label the GitHub matrix runs', () => {
    const matrix = ci.jobs.integration.strategy.matrix.include.map((row) => row.label);
    for (const label of matrix) expect(CI_LABELS).toContain(label);
  });

  itCi('lets fail locally only what the GitHub matrix lets fail', () => {
    const experimental = ci.jobs.integration.strategy.matrix.include
      .filter((row) => row.experimental === true).map((row) => row.label);
    expect([...EXPERIMENTAL_LABELS].sort()).toEqual([...new Set(experimental)].sort());
  });

  // The four full-suite labels run as two halves side by side; the rest as before. Insiders stays
  // a report, and every label still gets its own step, pass/fail line and timing.
  it('runs each full-suite label as its halves, and keeps every label and its gate', () => {
    const steps = tierTwoSteps(CI_LABELS);
    expect(steps.flatMap((step) => step.labels).sort()).toEqual([...CI_LABELS].sort());
    for (const label of ['default', 'insiders', 'minimum', 'sha256Reftable']) {
      const step = steps.find((each) => each.labels.includes(label));
      expect(step.command, label).toBe('node');
      expect(step.args.slice(0, 1), label).toEqual(['tools/test-halves.mjs']);
      expect(step.args, label).toContain(label);
    }
    expect(steps.find((each) => each.labels.includes('insiders')).gate).toBe(false);
    expect(steps.find((each) => each.labels.includes('minimum')).gate).toBe(true);
    const untrusted = steps.find((each) => each.labels.includes('untrusted'));
    expect([untrusted.command, ...untrusted.args]).toEqual(['npx', 'vscode-test', '--label', 'untrusted',
      '--coverage', '--coverage-output', join('coverage-tier2', 'untrusted')]);
    // REQ-TST-003: every label collects its coverage, the halves each their own.
    for (const step of steps) expect(step.args, step.name).toContain('--coverage');
    // An experimental label never shares a step with a gating one: its failure must not fail the gate.
    for (const step of steps) expect(new Set(step.labels.map((label) => EXPERIMENTAL_LABELS.includes(label))).size).toBe(1);
  });

  // A green run records what it verified: the commit, the version and both files' sha256.
  it('refuses --publish, naming the tag push that starts the release workflow', () => {
    expect(PUBLISH_REFUSED).toContain('.github/workflows/release.yml');
    expect(PUBLISH_REFUSED).toContain('tag v<version> is pushed');
  });

  it('records a green run only when it built, validated and installed both files and passed every gate', () => {
    const files = { 'dist/i.vsix': 'aa', 'dist/c.vsix': 'bb' };
    const steps = [{ name: 'check', status: 'passed', seconds: 90, failing: [] }, { name: 'tier 2: insiders', status: 'warned', seconds: 800, failing: ['IT-CNF-052'] }];
    const run = { head: 'abc', version: '1.2.3', done: new Set(RELEASE_STAGES), vsix: 'dist/i.vsix', companionVsix: 'dist/c.vsix', hashes: files, warnings: ['insiders failed'], steps };
    const record = releaseRecord(run);
    expect(record).toEqual({ head: 'abc', version: '1.2.3', clean: true, vsix: 'dist/i.vsix', companionVsix: 'dist/c.vsix', sha256: files, warnings: ['insiders failed'], steps });
    // Only a run that built, validated and installed both, every gate passed and no step left out, writes one.
    expect(releaseRecord({ ...run, done: new Set(['gongjubao built']) })).toBeNull();
    expect(releaseRecord({ ...run, steps: [...steps, { name: 'tier 3', status: 'failed', seconds: 1, failing: [] }] })).toBeNull();
    expect(releaseRecord({ ...run, steps: [...steps, { name: 'tier 3', status: 'skipped', seconds: 0, failing: [] }] })).toBeNull();
  });

  // The release runs every step, then names every failed step and test.
  it('reads the failing test IDs out of mocha, the halves and vitest', () => {
    const text = [
      '[default1]   1 failing',
      '[default1]   1) IT-BRN-005 — Pull into and Update act on the branch that was picked',
      '  2 failing',
      '  2) IT-CNF-052 — Continue by itself',
      '  2) IT-CNF-052 — Continue by itself',
      ' FAIL  tools/delivery.test.mjs > UT-DEL-005 — vertical slices, not layers > WP-5.81 names a behaviour',
      '    ✔ IT-LOG-009 passed and is not named',
      '  3) a title with no ID',
    ].join('\n');
    expect(failingTests(text)).toEqual(['IT-BRN-005', 'IT-CNF-052', 'UT-DEL-005']);
    expect(failingTests('all 868 passing')).toEqual([]);
  });

  // The 0.11.6 release (rel-pub5): tier 3 failed three cases and the summary said "no test ID in its output".
  // Mocha prints a nested case as its outer describe on the numbered line, the ID on the next.
  it('reads the ID from the title lines of a nested mocha failure, not only the numbered line', () => {
    const text = [
      '  3 failing',
      '',
      '  1) the review page\'s look',
      '       E2E-RVW-021 — the review page uses the width it has',
      '         spans the editor with steps, the expected result and prose; at 480 px the effects wrap and the command wraps:',
      '     TimeoutError: rvp3 under Unstaged',
      '',
      '[default2]   1 failing',
      '[default2]   2) IT-CNF-021 — the conflict lenses, and Resolve Chunk',
      '[default2]        offers one set when they are off, and Accept Theirs takes the picked side:',
      '',
      '  3) a suite with no ID',
      '       a case without one either:',
      '     Error: E2E-RVW-024 named in the message is not a title',
    ].join('\n');
    expect(failingTests(text)).toEqual(['E2E-RVW-021', 'IT-CNF-021']);
  });

  // When minimum and sha256Reftable fail IT-PERF-013 only, the summary must not also
  // name IT-LOG-121, the describe printed after the failing case's progress line `1) spreads a burst…`.
  it('reads only the failure block after "N failing", per half, not the progress line of a failing case', () => {
    const text = [
      '[minimum1]   IT-PERF-013 — refreshing a repository runs one git process',
      '[minimum1]     ✔ runs exactly one invocation per repository in a rescan (65ms)',
      '[minimum2]     ✔ offers nothing outside a diff (887ms)',
      '[minimum1]     1) spreads a burst of commands across turns rather than starting them all at once',
      '[minimum1]     ✔ still reads the branch, the head and the shallow flag out of that one process',
      '[minimum1]   IT-LOG-121 — the ref chip menu reaches a command, with its ref',
      '[minimum2]   IT-DIF-049 — staging is by selection',
      '[minimum1]   572 passing (10m)',
      '[minimum1]   1 failing',
      '[minimum2]     1) IT-DIF-777 — a progress line of the other half, after this half\'s block began',
      '[minimum1]   1) IT-PERF-013 — refreshing a repository runs one git process',
      '[minimum1]        spreads a burst of commands across turns rather than starting them all at once:',
      '[minimum1]       AssertionError [ERR_ASSERTION]: sixty concurrent commands blocked the extension host for 182 ms',
    ].join('\n');
    expect(failingTests(text)).toEqual(['IT-PERF-013']);
  });

  it('summarises every failed step with its tests, and says whether a gate failed', () => {
    const steps = [
      { name: 'check', status: 'passed', seconds: 90, failing: [] },
      { name: 'tier 2: insiders', status: 'warned', seconds: 800, failing: ['IT-CNF-052'] },
      { name: 'tier 2: sha256Reftable', status: 'failed', seconds: 893, failing: ['IT-BRN-005'] },
      { name: 'tier 3', status: 'skipped', seconds: 0, failing: [] },
    ];
    const summary = releaseSummary(steps);
    expect(summary.gateFailed).toBe(true);
    expect(summary.lines).toEqual([
      '✗ tier 2: sha256Reftable (893s): IT-BRN-005',
      '⚠ tier 2: insiders (800s, not a gate): IT-CNF-052',
      '– tier 3: not run (--only / --from)',
    ]);
    expect(releaseSummary(steps.slice(0, 2)).gateFailed).toBe(false);
    expect(releaseSummary([{ name: 'tier 3', status: 'failed', seconds: 5, failing: [] }]).lines).toEqual(['✗ tier 3 (5s): no test ID in its output']);
  });

  it('runs one step with --only, or every step from one on with --from, matched by part of its name', () => {
    expect(stepFilter([])('tier 3')).toBe(true);
    const only = stepFilter(['--only', 'sha256Reftable']);
    expect(['check', 'tier 2: sha256Reftable (two halves)', 'tier 3'].map(only)).toEqual([false, true, false]);
    const from = stepFilter(['--from', 'tier 3']);
    expect(['check', 'tier 2: default (two halves)', 'tier 3', 'package once'].map(from)).toEqual([false, false, true, true]);
    expect(() => stepFilter(['--only'])).toThrow(/--only needs/);
  });

  // E2E-TW-031's update case runs from the previous release, never skipped.
  it('updates from the newest release below this version, in a tier 3 part of its own', () => {
    const tags = ['v0.11.9', 'v0.11.13', 'v0.11.12', 'v0.2.0', 'v1.0.0-rc1', 'other'];
    expect(previousTag(tags, '0.11.14')).toBe('v0.11.13');
    // A run at a released version updates from the one before it, never from itself.
    expect(previousTag(tags, '0.11.13')).toBe('v0.11.12');
    expect(previousTag(tags, '0.11.10')).toBe('v0.11.9');
    expect(previousTag(tags, '0.2.0')).toBeNull();
    const step = updateStep({ tag: 'v0.11.12', file: '/cache/releases/gongjubao-0.11.12.vsix' }, 'dist/gongjubao-0.11.13.vsix');
    expect(step.name).toBe('tier 3: update from v0.11.12 (E2E-TW-031)');
    expect(step.args).toEqual(['run', 'test:ui', '--', '--suite', 'tests/ui/worktrees-update.test.js',
      '--vsix', '/cache/releases/gongjubao-0.11.12.vsix', '--part', 'update']);
    expect(step.env.E2E_UPDATE_VSIX).toMatch(/\/dist\/gongjubao-0\.11\.13\.vsix$/);
  });

  it('takes the previous release from the public repository package.json names, every gh call with -R, the cache offline', () => {
    const root = mkdtempSync(join(tmpdir(), 'previous-release-'));
    try {
      writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.0.2', repository: { url: 'https://github.com/wireless-cable/gongjubao.git' } }));
      const env = { GONGJUBAO_TEST_CACHE: join(root, 'cache') };
      const calls = [];
      const gh = (args) => {
        calls.push(args);
        if (args[1] === 'list') return 'v1.0.2\nv1.0.1\nv0.11.23\n';
        writeFileSync(join(args[args.indexOf('--dir') + 1], 'gongjubao-1.0.1.vsix'), 'vsix');
        return '';
      };
      const previous = previousReleaseModule.previousRelease(root, env, gh);
      expect(previous.tag).toBe('v1.0.1');
      expect(previous.file).toBe(join(root, 'cache', 'releases', 'gongjubao-1.0.1.vsix'));
      previousReleaseModule.fetchPrevious(previous, gh);
      expect(readFileSync(previous.file, 'utf8')).toBe('vsix');
      expect(calls.map((args) => args.slice(0, 2).join(' '))).toEqual(['release list', 'release download']);
      for (const args of calls) expect(args.slice(args.indexOf('-R'), args.indexOf('-R') + 2)).toEqual(['-R', 'wireless-cable/gongjubao']);
      // Offline: gh fails, the cached .vsix is the previous release; with an empty cache there is none.
      const offline = () => { throw new Error('offline'); };
      expect(previousReleaseModule.previousRelease(root, env, offline).tag).toBe('v1.0.1');
      rmSync(join(root, 'cache'), { recursive: true });
      expect(previousReleaseModule.previousRelease(root, env, offline).tag).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('releases the notes of the version it releases', () => {
    const changelog = '## [Unreleased]\n\n## [1.1.0] — x\n\nNew things.\n\n## [1.0.0] — y\n\nOld.\n';
    expect(changelogSection(changelog, '1.1.0')).toBe('New things.');
    expect(changelogSection(changelog, '1.0.0')).toBe('Old.');
    expect(changelogSection(changelog, '2.0.0')).toBeNull();
  });

  // REQ-ARC-045: every release carries both, always together.
  it('records a run only with both .vsix files built, validated and installed in it', () => {
    const all = new Set(RELEASE_STAGES);
    expect(releaseAssets(all, 'dist/i.vsix', 'dist/c.vsix')).toEqual({ assets: ['dist/i.vsix', 'dist/c.vsix'] });
    // The control: GongJuBao alone is refused, naming what is missing.
    const gongjubaoOnly = new Set(['gongjubao built', 'gongjubao validated']);
    expect(releaseAssets(gongjubaoOnly, 'dist/i.vsix', undefined).refused).toMatch(/companion built, companion validated, both installed/);
    for (const stage of RELEASE_STAGES) {
      const without = new Set(RELEASE_STAGES.filter((each) => each !== stage));
      expect(releaseAssets(without, 'dist/i.vsix', 'dist/c.vsix').refused, stage).toContain(stage);
    }
    expect(releaseAssets(all, 'dist/i.vsix', undefined).refused).toBeDefined();
    expect(CI_LABELS).toContain('companion');
  });

  it('builds, validates and installs GongJuBao and the companion together on GitHub (REQ-ARC-045)', () => {
    const build = runsOf(release.jobs.build).join('\n');
    expect(build).toContain('--out "dist/gongjubao-$version.vsix"');
    expect(build).toContain('--out "../dist/gongjubao-companion-$companion.vsix"');
    const validate = runsOf(release.jobs.validate).join('\n');
    expect(validate).toContain('--snapshot tests/companion-vsix-files.snapshot');
    expect(validate).toContain('check-install.mjs in/dist/gongjubao-[0-9]*.vsix --companion in/dist/gongjubao-companion-*.vsix');
    // The release attaches every file of dist/: both .vsix and SHA256SUMS.
    expect(runsOf(release.jobs.release).join('\n')).toMatch(/gh release create "\$GITHUB_REF_NAME"[^]*in\/dist\/\*/);
  });

  it('checks the tag against the version, writes SHA256SUMS and attests every attached file', () => {
    const build = runsOf(release.jobs.build).join('\n');
    expect(build).toContain('test "v$(node -p "require(\'./package.json\').version")" = "$GITHUB_REF_NAME"');
    expect(build).toContain('sha256sum -- *.vsix > SHA256SUMS');
    const attest = release.jobs.release.steps.find((step) => String(step.uses ?? '').startsWith('actions/attest-build-provenance'));
    expect(attest.with['subject-path']).toBe('in/dist/*');
    // Least privilege: only the release job writes and gets an OIDC token (for the attestations).
    expect(release.permissions).toEqual({ contents: 'read' });
    expect(release.jobs.release.permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' });
    for (const job of ['build', 'validate']) expect(release.jobs[job].permissions, job).toBeUndefined();
    // Runs only in the public repository.
    expect(release.jobs.build.if).toBe("github.repository == 'wireless-cable/gongjubao'");
  });

  /** @covers REQ-CI-006 */
  describe('the performance baseline workflow', () => {
    const nodeOf = (job) => job.steps
      .find((step) => String(step.uses ?? '').startsWith('actions/setup-node'))?.with['node-version'];

    itCi('runs on the same runner and Node as the gate that will read it', () => {
      // **The whole point of the workflow, and the one way it can silently stop working.**
      // `check:perf` refuses a baseline whose `measuredOn` — platform, architecture and Node
      // major — is not its own, so a baseline taken on a different runner or Node is one the
      // gate rejects in turn, and the gate goes back to red for the same reason it was red
      // before. Changing either here without changing it in `gates` fails this.
      expect(perfBaseline.jobs.baseline['runs-on']).toBe(ci.jobs.gates['runs-on']);
      expect(nodeOf(perfBaseline.jobs.baseline)).toBe(nodeOf(ci.jobs.gates));
    });

    itCi('is dispatch-only, and commits nothing', () => {
      // It rewrites a committed file. Running on a push would re-baseline the gate against
      // whatever the tree currently does, which is a gate that cannot fail.
      expect(Object.keys(perfBaseline.on ?? perfBaseline[true])).toEqual(['workflow_dispatch']);
      expect(perfBaseline.permissions).toEqual({ contents: 'read' });
      const run = perfBaseline.jobs.baseline.steps.map((step) => step.run ?? '').join('\n');
      expect(run).toContain('node tools/check-perf.mjs --update');
      expect(run).not.toContain('git commit');
      expect(run).not.toContain('git push');
    });
  });

  it('builds each .vsix exactly once', () => {
    const packagings = allRuns(release).filter((run) => run.includes('vsce package'));
    expect(packagings).toHaveLength(1);
    expect(packagings[0].match(/vsce package/g)).toHaveLength(2);
    expect(release.jobs.build.steps.some((step) => step.uses?.startsWith('actions/upload-artifact'))).toBe(true);
  });

  it('downloads that artifact rather than rebuilding it', () => {
    for (const job of ['validate', 'release']) {
      const uses = release.jobs[job].steps.map((step) => step.uses ?? '');
      expect(uses.some((u) => u.startsWith('actions/download-artifact')), job).toBe(true);
      expect(runsOf(release.jobs[job]).join('\n'), job).not.toContain('vsce package');
    }
  });

  it('verifies the validated and released bytes are the built bytes', () => {
    for (const job of ['validate', 'release']) {
      expect(runsOf(release.jobs[job]).join('\n'), job).toContain('sha256sum -c SHA256SUMS');
      expect(runsOf(release.jobs[job]).join('\n'), job).toContain('checksum mismatch');
    }
  });

  it('publishes to no registry: no publish job, no vsce publish, no ovsx', () => {
    expect(Object.keys(release.jobs)).toEqual(['build', 'validate', 'release']);
    expect(allRuns(release).join('\n')).not.toMatch(/vsce publish|ovsx/);
  });

  it('pins every third-party action to a commit SHA with its version beside it, and has no Dependabot', () => {
    // A `uses: owner/repo@v4` is a tag the action's owner can repoint at any commit, so a
    // compromised or careless maintainer changes what runs in the release job, with its
    // credentials, without a change here. A 40-hex SHA runs only that commit; the `# vN.N.N`
    // comment beside it names the release for the person who moves the pin. Local `./.github/...`
    // references are this repository's own.
    const pinned = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/;
    const workflows = PUBLIC_TREE ? { release: 'release.yml' } : { ci: 'ci.yml', release: 'release.yml', perfBaseline: 'perf-baseline.yml' };
    const raw = Object.fromEntries(Object.entries(workflows).map(([name, file]) => [name, readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8')]));
    let seen = 0;
    for (const [name, workflow] of Object.entries({ ci, release, perfBaseline }).filter(([name]) => name in workflows)) {
      for (const job of Object.values(workflow.jobs)) {
        for (const uses of [job.uses, ...(job.steps ?? []).map((step) => step.uses)]) {
          if (!uses || uses.startsWith('./')) continue;
          seen += 1;
          expect(uses, `${name}: ${uses}`).toMatch(pinned);
          // The version comment is for humans; the parser drops comments, so
          // look at the text: the SHA must be followed by `# v<semver>` on its line.
          const comment = new RegExp(`${uses.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} # v\\d+\\.\\d+\\.\\d+\\b`);
          expect(raw[name], `${name}: ${uses} has no version comment`).toMatch(comment);
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
    // GitHub runs only the release workflow: no Dependabot pull requests.
    expect(existsSync(join(ROOT, '.github', 'dependabot.yml'))).toBe(false);
  });
});

/** @covers REQ-PKG-001, REQ-PKG-002, REQ-PKG-004 */
describe('UT-PKG-001 / UT-PKG-002 / UT-PKG-004 — the manifest and what ships', () => {
  it.each([
    'name', 'displayName', 'description', 'version', 'publisher', 'main',
    'categories', 'icon', 'repository', 'license', 'keywords',
    'activationEvents', 'contributes', 'capabilities', 'extensionKind',
  ])('declares %s', (field) => {
    expect(manifest[field]).toBeDefined();
  });

  it('declares engines.vscode', () => {
    expect(manifest.engines.vscode).toMatch(/^\^\d+\.\d+\.\d+$/);
  });

  it('has a valid semver version and a publisher matching the required pattern', () => {
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.publisher).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  });

  it('includes SCM Providers among its categories', () => {
    expect(manifest.categories).toContain('SCM Providers');
  });

  it('carries at most thirty keywords', () => {
    expect(manifest.keywords.length).toBeLessThanOrEqual(30);
  });

  it('uses a PNG icon, never an SVG (REQ-PKG-002)', () => {
    expect(manifest.icon).toMatch(/\.png$/);
    const bytes = readFileSync(join(ROOT, manifest.icon));
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    // The IHDR width and height, big-endian, must both clear 128.
    expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(128);
    expect(bytes.readUInt32BE(20)).toBeGreaterThanOrEqual(128);
  });

  it('references no SVG in the shipped documents', () => {
    for (const document of ['README.md', 'CHANGELOG.md']) {
      expect(readFileSync(join(ROOT, document), 'utf8'), document).not.toMatch(/\.svg/i);
    }
  });

  it('packages LICENSE, README and CHANGELOG (REQ-PKG-004)', () => {
    for (const required of ['LICENSE', 'README.md', 'CHANGELOG.md']) {
      expect(snapshot, required).toContain(required);
    }
  });

  it('carries the licence of every third-party file the build copies, not only of what it bundles', () => {
    // `onig.wasm` is Oniguruma (BSD-2-Clause) compiled to WebAssembly. It is copied, not
    // bundled, so esbuild's metafile does not name it, and the notices had shipped without it.
    const dir = mkdtempSync(join(tmpdir(), 'notices-'));
    try {
      for (const { to } of COPIED) writeFileSync(join(dir, to), '');
      writeNotices([], dir, ROOT);
      const notices = readFileSync(join(dir, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
      expect(notices).toContain('Oniguruma 6.9.8');
      expect(notices).toContain('Copyright (c) 2002-2021  K.Kosako');
      expect(notices).toContain('Emscripten 3.1.45');
      expect(notices).toContain('Copyright © 2005-2020 Rich Felker, et al.');
      for (const notice of COPIED.flatMap(({ notices: files }) => files)) {
        expect(notices).toContain(readFileSync(join(ROOT, 'tools', 'notices', notice), 'utf8').trim());
      }
      // The companion's out/ holds no copied file, so its notices name none.
      const companion = mkdtempSync(join(tmpdir(), 'notices-'));
      writeNotices([], companion, ROOT);
      expect(readFileSync(join(companion, 'THIRD-PARTY-NOTICES.txt'), 'utf8')).not.toContain('Kosako');
      rmSync(companion, { recursive: true });
    } finally {
      rmSync(dir, { recursive: true });
    }
    // An upgrade of vscode-oniguruma must re-check the notices: they name the version they were read from.
    const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
    const version = lock.packages['node_modules/vscode-oniguruma'].version;
    for (const notice of ['oniguruma.txt', 'emscripten.txt']) {
      expect(readFileSync(join(ROOT, 'tools', 'notices', notice), 'utf8'), notice).toMatch(new RegExp(`vscode-oniguruma ${version.replaceAll('.', '\\.')}\\b`));
    }
    // Every copy the build makes goes through COPIED, so none can skip its notice.
    expect(readFileSync(join(ROOT, 'tools', 'build.mjs'), 'utf8').match(/copyFileSync\(/g)).toHaveLength(1);
  });

  it('packages the bundle and the icon, and nothing from src or tools', () => {
    expect(snapshot).toContain('out/extension.js');
    expect(snapshot).toContain('assets/icon.png');
    for (const file of snapshot) {
      expect(file.startsWith('src/'), file).toBe(false);
      expect(file.startsWith('tools/'), file).toBe(false);
    }
  });
});

/** @covers REQ-PKG-005 */
describe('UT-PKG-005 — no star activation', () => {
  it('declares no "*" activation event', () => {
    expect(manifest.activationEvents).not.toContain('*');
  });

  itCi('packages without --allow-star-activation, which the gate proves by succeeding', () => {
    expect(runsOf(ci.jobs.gates).join('\n')).toContain('npm run check:package');
    expect(allRuns(ci).join('\n')).not.toContain('--allow-star-activation');
  });
});

/**
 * @covers REQ-CI-007
 *
 * Mutation testing on the safety core. The requirement is a SHOULD with one hard part —
 * "a documented minimum mutation score" — so what is asserted here is that the number
 * exists, that it is enforced rather than reported, and that the three modules being
 * mutated are the three the requirement names. A config that mutated two of them, or
 * printed a score and exited zero, would satisfy every other check in this repository.
 */
describe('CI-TST-007 — mutation testing on the three modules that must not be quietly wrong', () => {
  const config = JSON.parse(readFileSync(new URL('../stryker.config.json', import.meta.url), 'utf8'));

  it('mutates the rewrite-safety predicate, the patch builder and the graph layout', () => {
    // REQ-CI-007 names these three and gives the reason: they are where a silently wrong
    // result destroys user data or misleads about history. Not a superset and not a subset —
    // widening it would make the score a different number from the one DELIVERY documents.
    expect([...config.mutate].sort()).toEqual([
      'src/core/log/layout.ts',
      'src/core/patch/build.ts',
      'src/core/rewrite/guard.ts',
    ]);
  });

  it('breaks the build below the documented minimum, rather than reporting it', () => {
    // `break` is what makes it a gate. Without it Stryker prints a score and exits zero,
    // which is the shape this project has already found once in `tools/run-ui-tests.mjs`:
    // a green job against no assertion.
    expect(config.thresholds.break).toBe(85);
    expect(config.thresholds.break, 'a threshold below the low mark cannot fire')
      .toBeLessThanOrEqual(config.thresholds.low);
  });

  itCi('is a job in the workflow and not only a script somebody could run', () => {
    const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
    expect(workflow).toContain('npm run check:mutation');
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    // Stryker is installed by `install:dev` into `tools/dev-env`, so the script names the
    // binary by path rather than relying on a root `node_modules/.bin` it is no longer in.
    expect(manifest.scripts['check:mutation']).toBe('node tools/dev-env/node_modules/@stryker-mutator/core/bin/stryker.js run');
    expect(runsOf(ci.jobs.gates).join('\n'), 'the job installs the dev environment before it runs Stryker')
      .toMatch(/npm run install:dev[\s\S]*npm run check:mutation/);
    // Deliberately *not* in `npm run check`: 1 minute 40 against a 5-second tier-1 run is the
    // wrong trade for the gate this project runs on every change. Asserted so that adding it
    // there is a decision somebody makes on purpose.
    expect(manifest.scripts.check).not.toContain('check:mutation');
  });

  it('runs its mutants against the tests that reach those three modules', () => {
    // Stryker runs the suite once per mutant, so the subset is the difference between a gate
    // that takes minutes and one nobody waits for. Every file listed must import one of the
    // three modules — otherwise it is time spent per mutant on tests that cannot kill any.
    const subset = readFileSync(new URL('../vitest.mutation.config.mjs', import.meta.url), 'utf8');
    const files = [...subset.matchAll(/'(tools\/[^']+\.test\.mjs)'/g)].map((match) => match[1]);
    expect(files.length, 'the mutation config lists no tests at all').toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      expect(/core\/(rewrite\/guard|patch\/build|log\/layout)/.test(source), file).toBe(true);
    }
  });
});
