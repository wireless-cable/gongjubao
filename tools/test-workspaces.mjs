#!/usr/bin/env node
/**
 * The workspaces the labelled tier-2 configurations open (REQ-TST-020).
 *
 * Built here rather than committed, for REQ-TST-040's reason and one more: they are git
 * repositories, and a repository cannot sit inside this one's working tree without
 * becoming part of it. They are created once before VS Code launches; each test resets
 * what it touched and reads the outcome back out of git (REQ-TST-022).
 *
 * Every repository is built by WP-0.8's `Fixture`, so the pinned environment — no user
 * hooks, no signing key, no global config — applies here exactly as elsewhere.
 */

import { rmSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { Fixture, pinLocalConfig } from './fixtures/builder.mjs';
import { perfStream, SCALES } from './fixtures/catalogue.mjs';
import {
  binaryBlobStream, braidedStream, enclosedStream, enclosedPlacements,
} from './fixtures/testprojects.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACES = join(ROOT, 'tests', 'workspaces');

export const SCRATCH = join(WORKSPACES, 'scratch');
/** REQ-GIT-053: the scratch repository again, made with sha256 objects and reftable refs. */
export const SCRATCH_SHA256 = join(WORKSPACES, 'scratch-sha256');
/** REQ-GIT-053: what the `sha256Reftable` label sets, for the fixture and for every git the tests run. */
export const SHA256_REFTABLE_ENV = { GIT_DEFAULT_HASH: 'sha256', GIT_DEFAULT_REF_FORMAT: 'reftable' };
/**
 * The `default` suite's two halves run side by side, each on its own scratch repository and
 * remote. A directory each rather than `scratch-1`, so a test's `join(root(), '..', …)` and the
 * `scratch(-sha256)?-remote.git` it expects stay its own half's and unchanged.
 */
export const halfScratch = (label, half) => join(WORKSPACES, `${label}-${half}`, 'scratch');
export const SCRATCH_HALVES = [1, 2].map((half) => halfScratch('default', half));
/**
 * The labels that run the whole `default` suite, each also as two halves
 * side by side (`tools/test-halves.mjs`), with the VS Code each runs. `default` was split first; the
 * release ran the other three one after another at about 15 minutes each. The one place these versions are
 * written: `.vscode-test.mjs` reads them, and `test-halves` downloads each once before its halves start.
 * `minimum` is `engines.vscode`'s floor (REQ-PKG-003, asserted by UT-PKG-003).
 */
export const SPLIT_VERSIONS = { default: 'stable', insiders: 'insiders', minimum: '1.145.3', sha256Reftable: 'stable' };
export const SPLIT_LABELS = Object.keys(SPLIT_VERSIONS);
/** A split label's two halves, `<label>1` and `<label>2`; a label that has none is refused. */
export function halfLabels(label) {
  if (!SPLIT_LABELS.includes(label)) throw new Error(`${label} has no halves; these do: ${SPLIT_LABELS.join(', ')}`);
  return [`${label}1`, `${label}2`];
}
/** REQ-HIS-029's own workspace file, generated because its test rewrites it. */
export const BROWSED = join(WORKSPACES, 'browsed.code-workspace');
/** A bare repository for `scratch` to fetch from and push to — never the network. */
export const SCRATCH_REMOTE = join(WORKSPACES, 'scratch-remote.git');
export const UNTRUSTED = join(WORKSPACES, 'untrusted');
/**
 * One folder that is a *parent* of the repository, not the repository itself.
 *
 * The shape nothing else opens, and the one that broke. `toWorkspacePath` has two
 * branches: with several folders it prefixes the folder name, and with one it returns the
 * bare relative path. Every other fixture lands on the first branch or on `''` — `scratch`
 * and `untrusted` put the repository *at* the folder, `multi-root` and `nested` open more
 * than one — so `folders.length === 1 && relative !== ''` was reached by no test at all.
 * That is the middle line of the three shapes `RepositoryManager.locate` records as
 * measured-broken, and it was the only one still unpinned.
 */
export const PARENT = join(WORKSPACES, 'parent');
export const MULTI_ROOT = join(WORKSPACES, 'multi-root');
/**
 * A workspace folder four levels **below** its repository's root, `repo/a/b/c/d`,
 * the shape that showed no git at all because discovery only descends. The `containing` label
 * opens the folder, never the repository.
 */
export const CONTAINING = join(WORKSPACES, 'containing');
export const CONTAINING_FOLDER = join(CONTAINING, 'repo', 'a', 'b', 'c', 'd');
/**
 * The `medium` reference repository, as a workspace the `perf` label opens.
 *
 * Every budget in REQ-PERF-001…008 is stated against `medium` or `large`, and the tier-2
 * harness measures inside a host that has already opened its workspace — so the repository
 * has to *be* the workspace, built before VS Code launches. 20 000 commits and 5 000 files,
 * built in about three seconds by `fastImport`.
 */
export const PERF = join(WORKSPACES, 'perf');
/**
 * The `large` reference repository, as a workspace the `large` label opens.
 *
 * Its own label rather than a place beside `perf`, because it is not free: 250 000 commits,
 * 5 000 refs and 60 000 files take 29 s to import and 446 MB on disk. `createAllWorkspaces`
 * therefore does not build it — `.vscode-test.mjs` builds it only when the invocation
 * selects the label that opens it. Four of REQ-PERF-001…008's budgets are stated against
 * `large` and can be measured nowhere else.
 *
 * **Outside the repository, and that placement was measured rather than chosen for tidiness.**
 * The other six sit under `tests/workspaces/`, which `.vscodeignore` excludes — but `vsce`
 * still *walks* every path before ignoring it, and 60 000 extra files put
 * `npm run check:package` at **50.6 s against 16.7 s without them**. That is 34 s on the
 * gate this project runs most often, paid by every developer who ever ran `--label large`
 * once, for a directory nothing ships. `perf` stays where it is: 5 000 files is a walk
 * nobody notices, and moving it would be churn for no measurement.
 */
const CACHE = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'gongjubao');
export const LARGE = join(CACHE, 'workspaces', 'large');
/**
 * The stress workspace: **91 573 directories, 60 repositories inside another's working tree**.
 *
 * REQ-TST-055's, and the shape is `enclosed`'s at a user's scale: a repository of about 90 000
 * directories with nested repositories, every surface driven at once. Measured:
 * **9.7 s and 735 MB** to build, kept between runs like `large` and built only for the label
 * that opens it.
 *
 * Beside `large` under `XDG_CACHE_HOME` rather than in `tests/workspaces/`, for the reason
 * recorded there: `vsce` walks every path before ignoring it, and 90 000 more would put
 * `check:package` somewhere nobody would tolerate.
 */
export const STRESS = join(CACHE, 'workspaces', 'stress');
const STRESS_SCALE = join(CACHE, 'workspaces', 'stress.scale');
/** Areas × teams × modules, and the inner repositories spread through them. */
const STRESS_SHAPE = {
  areas: 60,
  teamsPerArea: 25,
  modulesPerTeam: 60,
  innerRepositories: 60,
  innerBranches: 3,
  innerCommits: 12,
  /**
   * **Incompressible binary, so the repository is genuinely slow to answer.**
   *
   * A large repository that is slow to answer, as one with many binary blobs is, so that
   * commands can be pressed while others still run. A directory count alone does not do
   * that — the walk is slow and every git command over it is not.
   *
   * Ten commits of twenty 2 MB blobs: **400 MB** that cannot pack down, spread over history
   * so a diff, a checkout and a log over them all have work to do, and imported a commit at a
   * time so the build never holds more than one commit's worth of bytes in memory.
   */
  binaryCommits: 10,
  blobsPerCommit: 20,
  blobBytes: 2 * 1024 * 1024,
};
/** Beside the repository, never inside it: a file in the tree would show up as a change. */
const PERF_SCALE = join(WORKSPACES, 'perf.scale');
const LARGE_SCALE = join(CACHE, 'workspaces', 'large.scale');
export const NESTED = join(WORKSPACES, 'nested');

/** The tracked files a scratch repository starts from. Small; tests add what they need. */
export const SEED = {
  'README.md': 'scratch\n\nline two\nline three\nline four\n',
  'src/main.ts': 'export const answer = 42;\n\nexport function ask(): number {\n  return answer;\n}\n',
  'docs/notes.md': 'notes\n',
};

/**
 * A bare repository beside `path`, wired up as its `origin` (REQ-TST-044).
 *
 * On disk, never the network. `Update Project` and `Fetch` are meaningless without one,
 * and a test that mocks the remote tests the mock.
 */
function withRemote(fixture, path) {
  const remote = `${path}-remote.git`;
  rmSync(remote, { recursive: true, force: true });
  mkdirSync(remote, { recursive: true });
  fixture.gitIn(remote, 'init', '-q', '--bare', '--initial-branch=main');
  fixture.git('remote', 'add', 'origin', remote);
  fixture.git('push', '-q', '-u', 'origin', 'main');
  return fixture;
}

/** One repository at `path`, seeded and committed. */
function repository(path, files = SEED) {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  const fixture = new Fixture(path);
  fixture.git('init', '-q');
  // REQ-TST-041: the pinned settings go into the repository's own config, not only onto the
  // commands `Fixture` runs. In tier 2 and tier 3 the extension is what touches this
  // repository, and it reads the machine's config — `core.autocrlf=true` on the Windows
  // runner, which is why four cases failed there and nowhere else.
  pinLocalConfig((...args) => fixture.git(...args));
  // A local identity, so any git invocation in this repository works — not only the ones
  // that go through `Fixture` with its pinned environment. A tier-2 test that commits
  // directly, to set up a base state, would otherwise fail with "Author identity unknown".
  fixture.git('config', 'user.name', 'GongJuBao Tests');
  fixture.git('config', 'user.email', 'tests@gongjubao.invalid');
  for (const [name, content] of Object.entries(files)) fixture.write(name, content);
  fixture.commit('seed');
  return fixture;
}

/**
 * A workspace file for `browsedRevision`, generated rather than committed (REQ-HIS-029).
 *
 * That label's test adds and removes a workspace folder, and `updateWorkspaceFolders`
 * **rewrites the `.code-workspace` file on disk** — measured: a run left the committed
 * `multi-root.code-workspace` reformatted, and a run that failed part-way would leave a
 * browsed folder written into a tracked fixture. This one is generated on every invocation
 * and ignored by git, so the test can corrupt it and the next run repairs it.
 */
export function createBrowsedWorkspace() {
  // The repositories are `createMultiRootWorkspace`'s; only the workspace *file* is this
  // one's, so it is not rebuilt here — `createAllWorkspaces` has already made them, and
  // rebuilding would wipe a fixture the previous line just created.
  const path = BROWSED;
  writeFileSync(path, `${JSON.stringify({
    folders: [
      { path: 'multi-root/app' },
      { path: 'multi-root/sdk' },
      { path: 'multi-root/docs' },
    ],
    settings: {},
  }, null, 2)}\n`);
  return path;
}

export function createScratchWorkspace() {
  return withRemote(repository(SCRATCH), SCRATCH);
}

/** One scratch repository and remote per half of a split label, sha256 + reftable for that label's. */
export function createHalfWorkspaces(label = 'default') {
  const make = () => [1, 2].map((half) => halfScratch(label, half)).map((path) => withRemote(repository(path), path));
  return label === 'sha256Reftable' ? withGitDefaults(SHA256_REFTABLE_ENV, make) : make();
}

/**
 * REQ-GIT-053: the scratch repository and its remote as sha256 + reftable. Built through git's own
 * defaults (`GIT_DEFAULT_HASH`, `GIT_DEFAULT_REF_FORMAT`) rather than `--object-format`, so the same
 * `repository` and `withRemote` make it, exactly as they make the SHA-1 one.
 */
export function createSha256Workspace() {
  return withGitDefaults(SHA256_REFTABLE_ENV, () => withRemote(repository(SCRATCH_SHA256), SCRATCH_SHA256));
}

/** `make()` with `env` laid over this process's environment, put back afterwards. */
function withGitDefaults(env, make) {
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    return make();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** REQ-ARC-041: opened untrusted, where anything running repository-supplied code stops. */
export function createUntrustedWorkspace() {
  return repository(UNTRUSTED);
}

/** One folder, with the repository one directory down. See `PARENT` above. */
export function createParentWorkspace() {
  rmSync(PARENT, { recursive: true, force: true });
  mkdirSync(PARENT, { recursive: true });
  return repository(join(PARENT, 'inj'));
}

/** See `CONTAINING`: a repository whose root is four levels above the folder opened. */
export function createContainingWorkspace() {
  rmSync(CONTAINING, { recursive: true, force: true });
  mkdirSync(CONTAINING, { recursive: true });
  return repository(join(CONTAINING, 'repo'), { ...SEED, 'a/b/c/d/x.ts': 'export const x = 1;\n' });
}

/** Three sibling repositories, for the `multiRoot` label. */
export function createMultiRootWorkspace() {
  rmSync(MULTI_ROOT, { recursive: true, force: true });
  // Each with its own remote: REQ-SYN-020's acceptance is three roots updated by one
  // invocation, which needs three places for something to arrive from.
  const one = (name, files) => {
    const path = join(MULTI_ROOT, name);
    return withRemote(repository(path, files), path);
  };
  return {
    app: one('app', { 'src/app.ts': 'export const app = 1;\n' }),
    sdk: one('sdk', { 'src/sdk.ts': 'export const sdk = 2;\n' }),
    docs: one('docs', { 'index.md': 'docs\n' }),
  };
}

/**
 * REQ-GIT-001's acceptance shape: a repository inside another's working tree.
 *
 * The host reports `vendor/sdk/` as untracked content of its own; the extension must
 * attribute a file there to `sdk` and nothing to `app` (REQ-GIT-032).
 */
export function createNestedWorkspace() {
  rmSync(NESTED, { recursive: true, force: true });
  const app = repository(join(NESTED, 'app'), { 'src/app.ts': 'export const app = 1;\n' });
  const sdk = repository(join(NESTED, 'app', 'vendor', 'sdk'), { 'client.ts': 'export const sdk = 2;\n' });
  const docs = repository(join(NESTED, 'docs'), { 'index.md': 'docs\n' });
  return { app, sdk, docs };
}

/**
 * What the marker records, and therefore what a change to rebuilds the repository.
 *
 * The scale alone is not enough, and that was measured rather than reasoned about: adding
 * the 5 000-line blame file changed `perfStream` and not `SCALES`, so the marker matched, the
 * build was skipped, and the "rebuilt" repository still held the old one-line file. A stale
 * fixture that reports its stated size is exactly the failure the marker exists to prevent,
 * one level down.
 *
 * The catalogue's own digest is the cheap answer: it changes whenever the stream does, needs
 * no hand-maintained version anybody can forget to bump, and over-invalidates only on an
 * unrelated edit to the same file — 25 s, once.
 */
function buildIdentity(name) {
  const source = readFileSync(join(ROOT, 'tools', 'fixtures', 'catalogue.mjs'));
  return JSON.stringify({
    scale: SCALES[name],
    catalogue: createHash('sha256').update(source).digest('hex').slice(0, 16),
  });
}

/**
 * Kept between runs, and rebuilt only when what it was built from changes.
 *
 * The others are torn down and rebuilt every run because tests mutate them. Nothing here
 * does — the budgets read, they do not commit — and rebuilding 20 000 commits on every
 * tier-2 invocation would put three seconds on labels that never open it. The marker beside
 * the repository holds `buildIdentity`, so a repository the specification or the fixture no
 * longer describes is rebuilt rather than measured.
 */
function referenceWorkspace(path, marker, name) {
  const scale = buildIdentity(name);
  if (existsSync(join(path, '.git')) && existsSync(marker)
    && readFileSync(marker, 'utf8') === scale) {
    return new Fixture(path);
  }
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  const fixture = new Fixture(path);
  fixture.git('init', '-q');
  pinLocalConfig((...args) => fixture.git(...args));
  fixture.git('config', 'user.name', 'GongJuBao Tests');
  fixture.git('config', 'user.email', 'tests@gongjubao.invalid');
  fixture.fastImport(perfStream(SCALES[name]));
  writeFileSync(marker, scale);
  return fixture;
}

export function createPerfWorkspace() {
  return referenceWorkspace(PERF, PERF_SCALE, 'perf.medium');
}

/**
 * The same, at `large`, and **not** called by `createAllWorkspaces`.
 *
 * 25 s and 404 MB is fine for a run that asked for it and not fine on every tier-2
 * invocation, so the caller is `.vscode-test.mjs`, which builds it only when the `large`
 * label is among the ones being run.
 */
export function createLargeWorkspace() {
  return referenceWorkspace(LARGE, LARGE_SCALE, 'perf.large');
}

/**
 * The stress workspace (REQ-TST-055), and **not** called by `createAllWorkspaces`.
 *
 * Built outer-first and inner-second, which is the order that matters: the inner repositories
 * then exist as untracked content of a host that has already committed its own tree, exactly
 * as a real monorepo's do. They are deliberately not submodules — nothing in the host's index
 * — because REQ-GIT-006 says nesting is ordinary and must not require either.
 *
 * Its own identity rather than `buildIdentity`, which is about `catalogue.mjs`: what this is
 * built from is the shape above and `testprojects.mjs`.
 */
export function createStressWorkspace() {
  const identity = JSON.stringify({
    shape: STRESS_SHAPE,
    source: createHash('sha256')
      .update(readFileSync(join(ROOT, 'tools', 'fixtures', 'testprojects.mjs')))
      .digest('hex').slice(0, 16),
  });
  if (existsSync(join(STRESS, '.git')) && existsSync(STRESS_SCALE)
    && readFileSync(STRESS_SCALE, 'utf8') === identity) {
    return new Fixture(STRESS);
  }

  const build = (path, stream) => {
    rmSync(path, { recursive: true, force: true });
    mkdirSync(path, { recursive: true });
    const fixture = new Fixture(path);
    fixture.git('init', '-q');
    pinLocalConfig((...args) => fixture.git(...args));
    fixture.git('config', 'user.name', 'GongJuBao Tests');
    fixture.git('config', 'user.email', 'tests@gongjubao.invalid');
    fixture.fastImport(stream);
    return fixture;
  };

  const host = build(STRESS, enclosedStream(STRESS_SHAPE));
  for (let index = 0; index < STRESS_SHAPE.binaryCommits; index += 1) {
    host.fastImport(binaryBlobStream({
      from: 'refs/heads/main^0',
      count: STRESS_SHAPE.blobsPerCommit,
      bytes: STRESS_SHAPE.blobBytes,
      message: `binary batch ${index}`,
      prefix: `assets/batch-${index}`,
    }));
  }
  const inner = braidedStream({
    branches: STRESS_SHAPE.innerBranches,
    commits: STRESS_SHAPE.innerCommits,
  });
  for (const placement of enclosedPlacements(STRESS_SHAPE)) build(join(STRESS, placement), inner);
  writeFileSync(STRESS_SCALE, identity);
  return host;
}

export function createAllWorkspaces() {
  createScratchWorkspace();
  createUntrustedWorkspace();
  createParentWorkspace();
  createContainingWorkspace();
  createMultiRootWorkspace();
  createBrowsedWorkspace();
  createNestedWorkspace();
  createPerfWorkspace();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createAllWorkspaces();
  for (const path of [
    SCRATCH, UNTRUSTED, join(PARENT, 'inj'), join(MULTI_ROOT, 'app'), join(NESTED, 'app', 'vendor', 'sdk'),
  ]) {
    console.log(`${existsSync(join(path, '.git')) ? 'ok  ' : 'MISSING '}${path}`);
  }
}
