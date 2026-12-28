import { defineConfig } from '@vscode/test-cli';
import {
  createAllWorkspaces, createLargeWorkspace, createStressWorkspace, createSha256Workspace, createHalfWorkspaces, createInsidersWorkspace,
  CONTAINING_FOLDER, SCRATCH, SCRATCH_INSIDERS, SCRATCH_SHA256, SHA256_REFTABLE_ENV, SPLIT_LABELS, SPLIT_VERSIONS, halfScratch, UNTRUSTED, PARENT, PERF, LARGE, STRESS,
} from './tools/test-workspaces.mjs';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { offscreenPlan } from './tools/offscreen.mjs';
import { isolatedEnv } from './tools/test-env.mjs';
import { resultsDir } from './tools/test-report.mjs';
import { sharedVSCode } from './tools/test-cache.mjs';
import { gitNextEnv, upcomingGit } from './tools/git-next.mjs';

/** REQ-ARC-045: the WSL companion, loaded beside GongJuBao in the `companion` label. */
const ROOT_DIR = fileURLToPath(new URL('.', import.meta.url));
const COMPANION_DIR = fileURLToPath(new URL('./companion', import.meta.url));
// IT-CMT-093: a file icon theme for the test window, contributed by a declarative development extension.
const ICON_THEME_DIR = fileURLToPath(new URL('./tests/fixtures/icon-theme', import.meta.url));

// Built before VS Code launches, because `workspaceFolder` has to exist by then and a git
// repository cannot be committed inside this one's working tree. Not when vitest imports this
// file to read the labels (`tools/runners.test.mjs`, part of `npm run check`): building wipes
// `tests/workspaces/scratch`, which broke a tier 2 run going in the same worktree.
// relscreen: tier 2 never opens its windows on the desktop. `vscode-test` reads this file and
// nothing else first, so this is the one place every invocation passes; it cannot re-run itself
// the way the scripts do (`tools/offscreen.mjs`), so it says how.
if (!process.env.VITEST && offscreenPlan(process.env, process.platform) === 'wrap') {
  throw new Error('tier 2 opens VS Code windows, and this shell would put them on the desktop: run it off screen, '
    + 'tools/offscreen.sh npx vscode-test --label <name>.');
}
// Nor when `tools/test-halves.mjs` has built them once for both halves, which would
// otherwise each wipe the other's scratch repository while it starts.
const BUILD = !process.env.VITEST && !process.env.GONGJUBAO_WORKSPACES_BUILT;
if (BUILD) createAllWorkspaces();

/** The labels this invocation selected; empty means it selected all of them. */
const selected = process.argv.flatMap((arg, index, all) =>
  arg === '--label' ? [all[index + 1]] : arg.startsWith('--label=') ? [arg.slice('--label='.length)] : []);

// REQ-TST-065: `insiders` and its halves run with the upcoming git, built when its commit is new; only a run of theirs asks.
const nextEnv = !process.env.VITEST && (selected.length === 0 || selected.some((label) => label.startsWith('insiders')))
  ? gitNextEnv(await upcomingGit()) : {};

// `large` is 250 000 commits and 404 MB, 25 s to import — built only when the invocation
// is actually going to open it, rather than beside the other seven on every tier-2 run.
// It is still built for an unfiltered invocation, because a configuration whose
// `workspaceFolder` does not exist is a broken run rather than a skipped one.
if (BUILD && (selected.length === 0 || selected.includes('large'))) createLargeWorkspace();
// The same rule for `stress`: 9.7 s and 735 MB, and only the label that opens it pays.
if (BUILD && (selected.length === 0 || selected.includes('stress'))) createStressWorkspace();
// And for the two halves of each split label.
for (const label of SPLIT_LABELS) {
  if (BUILD && (selected.length === 0 || selected.includes(`${label}1`) || selected.includes(`${label}2`))) {
    createHalfWorkspaces(label, label === 'insiders' ? nextEnv : undefined);
  }
}
if (BUILD && (selected.length === 0 || selected.includes('insiders'))) createInsidersWorkspace(nextEnv);
// REQ-GIT-053: the same rule for the sha256 + reftable scratch repository.
if (BUILD && (selected.length === 0 || selected.includes('sha256Reftable'))) createSha256Workspace();

/**
 * Tier 2 — integration tests in a real Extension Development Host (REQ-TST-020).
 *
 * Nine labelled configurations, each runnable alone with `npx vscode-test --label <name>`.
 * REQ-TST-020 names six and says "at least"; `parentFolder` is the seventh, added for the
 * one workspace shape none of the six opens — see `PARENT` in `tools/test-workspaces.mjs`.
 * `perf` and `large` are the eighth and ninth, and open the two reference repositories the
 * REQ-PERF budgets are stated against rather than a three-file scratch workspace.
 * Every one passes `--disable-extensions` (REQ-TST-021): the extension is self-contained
 * (REQ-ARC-003), so no configuration needs another extension installed, and a developer's
 * own extensions must not be able to change a result.
 */

/**
 * Each label runs its own suite, because each opens a different workspace shape.
 *
 * One glob for all nine would run the multi-root tests against a single folder and the
 * single-folder tests against three, so every label would need to skip most of what it
 * collected — and a suite that mostly skips is one nobody reads the result of.
 */
// `tests/integration` is in the path because `tsconfig.test.json`'s `rootDir` is the
// repository root — which is what lets a tier-2 test import the pure domain layer.
const suite = (name, half) => (half ? defaultHalf(half) : `out/test/tests/integration/${name}/**/*.test.js`);

/**
 * The files of `default`'s second half, chosen by measured time so the two halves take about
 * as long. The first half is every other file, so a new
 * test file runs in exactly one half without being listed; UT-TST-020 holds that the two together
 * are the `default` suite, once each.
 */
export const SECOND_HALF = [
  'annotation-actions', 'apply', 'auto-fetch', 'blame-args', 'blame-column', 'blame-editors', 'blame-pane',
  'blame-revision', 'bounded-paths', 'branch-questions', 'branches', 'commit', 'commit-message', 'commit-template',
  'commit-worktree', 'comparison-menu', 'conflict-commands', 'continue-auto', 'diagnostics', 'diff', 'diff-lenses',
  'discovery-symlinks', 'everywhere-schemes', 'explorer-menu', 'first-run', 'git-deadline', 'git-path-change',
  'history-restore', 'history-row', 'history-scope', 'host-verification', 'hunk-direction', 'ignore', 'index-lock',
  'index-storage', 'log-branch-picker', 'log-cherry-source', 'log-details-pane', 'log-filters',
  'log-highlight-inputs', 'log-incoming', 'log-lead-selection', 'log-paging', 'log-questions', 'log-reveal',
  'log-signature-badge', 'log-signed-page', 'merge-view-actions', 'modify-commit', 'notifications', 'object-format',
  'operation-actions', 'partial-commit-fault', 'pull-default', 'push', 'rebase-sequencer', 'refresh', 'resolve-row',
  'review-plans', 'rewrite-entry', 'rewrite-reword', 'rewrite-safety', 'rollback-rows', 'side-by-side-colours',
  'staged-follow', 'stash-patch', 'stash-restore-index', 'syntax-tokens', 'take-incoming', 'three-way-view',
  'variant', 'view-commands', 'view-keys', 'view-questions',
];

/**
 * One half of the `default` suite, as its compiled files, in the order the whole label runs them:
 * reverse name order, which is how glob 13 walks the directory (measured). In name order two cases
 * failed in every half run, each reading state an earlier file left (IT-BLM-025 a pane of another
 * test, IT-RWR-001 a Log selection); in the label's own order each half sees a subset of what
 * ran before it there.
 */
function defaultHalf(half) {
  return readdirSync(fileURLToPath(new URL('./tests/integration/default', import.meta.url)))
    .filter((file) => file.endsWith('.test.ts')).sort().reverse()
    .map((file) => file.slice(0, -'.test.ts'.length))
    .filter((name) => SECOND_HALF.includes(name) === (half === 2))
    .map((name) => `out/test/tests/integration/default/${name}.test.js`);
}

/**
 * A half of a label that runs the `default` suite, for `tools/test-halves.mjs` to run beside
 * the other: the whole label's VS Code and environment, half its files, and its own scratch repository and
 * remote, user-data and extensions directories (two hosts on one user-data directory are one VS Code, the
 * second handing its window to the first). Distinct across labels too, so two labels' halves can run at once.
 */
const half = (whole, n) => ({
  ...whole,
  launchArgs: [...whole.launchArgs, '--user-data-dir', `.vscode-test/user-data-${whole.label}${n}`, '--extensions-dir', `.vscode-test/extensions-${whole.label}${n}`],
  files: suite('default', n),
  label: `${whole.label}${n}`,
  workspaceFolder: halfScratch(whole.label, n),
});
/** A split label and its two halves. */
const split = (whole) => [whole, half(whole, 1), half(whole, 2)];

const shared = {
  // REQ-TST-021 — everywhere, without exception. testiso: and no environment from the developer's
  // login shell, which VS Code otherwise reads at start and lays over the runner's (measured: it put
  // the developer's SSH_AUTH_SOCK back into the host after the runner had emptied it).
  launchArgs: ['--disable-extensions', '--force-disable-user-env'],
  extensionDevelopmentPath: [ROOT_DIR, ICON_THEME_DIR],
  // REQ-TST-021 (isoconf, testiso): the git environment is added per label at the end of this file
  // (`tools/test-env.mjs`), so a label's own `env` only holds what it adds.
  // REQ-TST-065: the git of the system, whatever a run with `insiders` beside this label handed down; `nextEnv` says otherwise.
  env: { GONGJUBAO_GIT_NEXT: 'system' },
  mocha: {
    // REQ-TST-023: tests wait on predicates, so a timeout here is a failure signal
    // rather than a pacing mechanism.
    timeout: 60_000,
    ui: 'bdd',
    // A suite that collected nothing is a failure, not a pass. `check:tiers` verifies the
    // *sources* exist; this is what catches the compiled output being absent — one failed
    // `npm run build` away, and exactly the shape that let v0.1.0 ship nine defects with
    // all six configurations green. Measured: without it, deleting `out/test/default/`
    // printed "0 passing" and exited 0.
    failZero: true,
  },
};

/**
 * testiso: every label's git reads a copy of the fixture as its global config, under the label's own
 * `.vscode-test/gitenv/<label>` (so the two halves of `default` share nothing), with no system config,
 * no XDG config, fake maintenance schedulers, no ssh agent and no editor (REQ-TST-021).
 */
/**
 * REQ-TST-062: the spec reporter, which also writes the label's results for `tools/test-report.mjs`
 * (`test-results/tier2-<label>.json`, or under `GONGJUBAO_RESULTS`).
 */
const reported = (entry) => ({ ...entry, mocha: { ...entry.mocha, reporter: join(ROOT_DIR, 'tools', 'mocha-results.cjs'),
  reporterOptions: { output: join(resultsDir(ROOT_DIR, process.env), `tier2-${entry.label}.json`), label: entry.label } } });
const isolated = (entry) => reported({ ...entry, env: { ...isolatedEnv(join(ROOT_DIR, '.vscode-test', 'gitenv', entry.label)), ...entry.env } });

const entries = [
  ...split({
    ...shared,
    files: suite('default'),
    label: 'default',
    version: SPLIT_VERSIONS.default,
    // A real repository, seeded and reset per test. Without a folder the extension does
    // not activate at all — `workspaceContains:.git` has nothing to match.
    workspaceFolder: SCRATCH,
  }),
  {
    // REQ-ARC-045: GongJuBao and its first-party companion, both as development extensions;
    // `--disable-extensions` stays (REQ-TST-021): it disables installed extensions, not these.
    ...shared,
    files: suite('companion'),
    label: 'companion',
    version: 'stable',
    // The fixture icon theme too, which the companion reads and answers.
    extensionDevelopmentPath: [ROOT_DIR, COMPANION_DIR, ICON_THEME_DIR],
    workspaceFolder: SCRATCH,
  },
  ...split({
    // REQ-GIT-053: the `default` suite again, on a sha256 + reftable scratch repository, and with
    // git's defaults set the same way for every repository a test makes. A test that is SHA-1 by
    // nature skips itself when `GIT_DEFAULT_HASH` is sha256, saying why. Not a mocha `grep`: one in
    // the configuration made a `--grep` on the command line be ignored (measured: a run with
    // `--grep IT-GIT-053` ran the whole suite).
    ...shared,
    env: { ...shared.env, ...SHA256_REFTABLE_ENV },
    files: suite('default'),
    label: 'sha256Reftable',
    version: SPLIT_VERSIONS.sha256Reftable,
    workspaceFolder: SCRATCH_SHA256,
  }),
  ...split({
    // What comes next: VS Code Insiders and the upcoming git (REQ-TST-065), whose own defaults make the repository.
    ...shared,
    env: { ...shared.env, ...nextEnv },
    files: suite('default'),
    label: 'insiders',
    version: SPLIT_VERSIONS.insiders,
    workspaceFolder: SCRATCH_INSIDERS,
  }),
  ...split({
    // REQ-PKG-003: this must equal engines.vscode, and UT-PKG-003 asserts it does (SPLIT_VERSIONS).
    ...shared,
    files: suite('default'),
    label: 'minimum',
    version: SPLIT_VERSIONS.minimum,
    workspaceFolder: SCRATCH,
  }),
  {
    ...shared,
    files: suite('untrusted'),
    label: 'untrusted',
    version: 'stable',
    // A separate user-data-dir, so the trust decision cannot leak from another run.
    launchArgs: [...shared.launchArgs, '--user-data-dir', '.vscode-test/user-data-untrusted'],
    workspaceFolder: UNTRUSTED,
  },
  {
    // The middle of the three shapes `RepositoryManager.locate` records as
    // measured-broken: one folder, repository one directory down, so its workspace path
    // is `inj` rather than `''`. The other two have had a label since WP-1.9; this one
    // was documented and unguarded.
    ...shared,
    files: suite('parent'),
    label: 'parentFolder',
    version: 'stable',
    workspaceFolder: PARENT,
  },
  {
    // The workspace folder is four levels below its repository's root.
    ...shared,
    files: suite('containing'),
    label: 'containing',
    version: 'stable',
    workspaceFolder: CONTAINING_FOLDER,
  },
  {
    ...shared,
    files: suite('multi-root'),
    label: 'multiRoot',
    version: 'stable',
    workspaceFolder: 'tests/workspaces/multi-root.code-workspace',
  },
  {
    ...shared,
    files: suite('nested'),
    label: 'nestedRepos',
    version: 'stable',
    workspaceFolder: 'tests/workspaces/nested.code-workspace',
  },
  {
    // REQ-PERF-004…005, measured on the `medium` reference repository. A label of its own
    // rather than more tests in `default`, because the budgets are stated against a
    // repository of a stated size and the scratch workspace is three files.
    ...shared,
    files: suite('perf'),
    label: 'perf',
    version: 'stable',
    workspaceFolder: PERF,
  },
  {
    // REQ-PERF-001, -003, -006, -007, each stated against `large` and measurable on
    // nothing smaller. A label of its own rather than more tests under `perf`, because the
    // workspace it opens costs 25 s and 404 MB to build and every other label would pay
    // for it — see `createLargeWorkspace`.
    ...shared,
    files: suite('large'),
    label: 'large',
    version: 'stable',
    workspaceFolder: LARGE,
  },
  {
    /**
     * REQ-TST-055 — the stress pass, on 91 573 directories with 60 repositories inside
     * another's working tree.
     *
     * A tenth label rather than more tests under `large`, because the two stress opposite
     * things: `large` is one repository with 250 000 commits, this is 91 573 directories and
     * 61 repositories of tens of commits each. A workspace that was both would be slower than
     * either and would not say which of the two any number came from.
     *
     * Its own timeout, because the pass drives every surface at once and the walk alone is
     * seconds.
     */
    ...shared,
    mocha: { ...shared.mocha, timeout: 600_000 },
    files: suite('stress'),
    label: 'stress',
    version: 'stable',
    workspaceFolder: STRESS,
  },
].map(isolated);

/**
 * One VS Code per version for every checkout (tools/test-cache.mjs): each label this run selected runs on the shared
 * copy, downloaded once. `GONGJUBAO_TEST_CACHE=off` downloads into this checkout's `.vscode-test`, as before.
 */
if (!process.env.VITEST) {
  await Promise.all(entries.filter((entry) => selected.length === 0 || selected.includes(entry.label)).map(async (entry) => {
    const fromPath = await sharedVSCode(entry.version ?? 'stable');
    if (fromPath) entry.useInstallation = { fromPath };
  }));
}

/**
 * REQ-TST-003: tier 2's coverage, when a run asks for it with `--coverage --coverage-output
 * coverage-tier2/<label>` (`coverageArgs`, tools/test-halves.mjs). c8 maps the bundle back to `src/` through its
 * source map; `tools/coverage-merge.mjs` adds it to tier 1's. 0.0.15 reads the folder from the argument only,
 * so it is not set here, and the default (`coverage/`) would overwrite tier 1's.
 */
export default defineConfig({
  tests: entries,
  // No `include`: c8 filters the scripts that ran, `out/extension.js`, before the source map takes them to
  // `src/`, so `src/**` (relative or absolute) kept nothing and two default2 runs wrote 0/0 (2026-11-15).
  // `tools/coverage-merge.mjs` counts only `src/` anyway.
  coverage: { reporter: ['json', 'json-summary', 'text-summary'] },
});
