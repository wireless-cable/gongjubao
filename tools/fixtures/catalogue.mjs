/**
 * The fixture catalogue of REQ-TST-042 — one builder per row of the specification's
 * table, shared across tiers.
 *
 * Every builder returns a `Fixture`; the caller disposes it. Nothing here is committed:
 * REQ-TST-040 requires the repositories be constructed at setup and removed at teardown.
 */

import { createFixture, createBareRemote, FIXED_DATE } from './builder.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const line = (n) => `line ${n}\n`;
const body = (count, from = 1) => Array.from({ length: count }, (_, i) => line(i + from)).join('');

/** 20 commits, one branch. */
export function linear() {
  const f = createFixture('linear');
  for (let i = 1; i <= 20; i++) {
    f.write('file.txt', body(i));
    f.commit(`commit ${i}`);
  }
  return f;
}

/** Two feature branches off a trunk, both merged. */
export function branched() {
  const f = createFixture('branched');
  f.write('trunk.txt', 'trunk\n');
  f.commit('trunk');

  for (const name of ['feature/one', 'feature/two']) {
    f.git('checkout', '-q', '-b', name, 'main');
    f.write(`${name.replace('/', '-')}.txt`, `${name}\n`);
    f.commit(`work on ${name}`);
    f.git('checkout', '-q', 'main');
    f.git('merge', '-q', '--no-ff', '-m', `Merge ${name}`, name);
  }
  return f;
}

/** One commit with three parents. */
export function octopus() {
  const f = createFixture('octopus');
  f.write('base.txt', 'base\n');
  f.commit('base');

  for (const name of ['a', 'b', 'c']) {
    f.git('checkout', '-q', '-b', name, 'main');
    f.write(`${name}.txt`, `${name}\n`);
    f.commit(`branch ${name}`);
    f.git('checkout', '-q', 'main');
  }
  f.git('merge', '-q', '--no-ff', '-m', 'Octopus merge', 'a', 'b', 'c');
  return f;
}

/** Two branches merged into each other in both directions. */
export function crisscross() {
  const f = createFixture('crisscross');
  f.write('base.txt', 'base\n');
  f.commit('base');

  f.git('checkout', '-q', '-b', 'left');
  f.write('left.txt', 'left\n');
  f.commit('left work');
  f.git('checkout', '-q', '-b', 'right', 'main');
  f.write('right.txt', 'right\n');
  f.commit('right work');

  // Each merges the other, producing the criss-cross the graph layout must survive.
  f.git('merge', '-q', '--no-ff', '-m', 'right merges left', 'left');
  f.git('checkout', '-q', 'left');
  f.git('merge', '-q', '--no-ff', '-m', 'left merges right', 'right~1');
  return f;
}

/** Shared setup for the four conflict shapes: a base commit and two divergent branches. */
function diverge(f, setup) {
  f.write('base.txt', 'base\n');
  setup.base?.(f);
  f.commit('base');

  f.git('checkout', '-q', '-b', 'theirs');
  setup.theirs(f);
  f.commit('their change');

  f.git('checkout', '-q', 'main');
  setup.ours(f);
  f.commit('our change');
  return f;
}

/** Two branches editing the same lines. */
export function conflictContent() {
  return diverge(createFixture('conflict-content'), {
    base: (f) => f.write('shared.txt', body(5)),
    theirs: (f) => f.write('shared.txt', `${line(1)}THEIRS\n${body(3, 3)}`),
    ours: (f) => f.write('shared.txt', `${line(1)}OURS\n${body(3, 3)}`),
  });
}

/** Two branches adding the same path with different content. */
export function conflictAddAdd() {
  return diverge(createFixture('conflict-addadd'), {
    theirs: (f) => f.write('added.txt', 'theirs\n'),
    ours: (f) => f.write('added.txt', 'ours\n'),
  });
}

/** One branch deletes, the other modifies. */
export function conflictDeleteModify() {
  return diverge(createFixture('conflict-deletemodify'), {
    base: (f) => f.write('target.txt', body(5)),
    theirs: (f) => f.git('rm', '-q', 'target.txt'),
    ours: (f) => f.write('target.txt', `${body(4)}modified\n`),
  });
}

/** Rename/edit conflict. */
export function conflictRename() {
  return diverge(createFixture('conflict-rename'), {
    base: (f) => f.write('original.txt', body(20)),
    theirs: (f) => f.git('mv', 'original.txt', 'renamed.txt'),
    ours: (f) => f.write('original.txt', `${body(19)}edited\n`),
  });
}

/** A file renamed twice with edits between. */
export function renames() {
  const f = createFixture('renames');
  f.write('first.txt', body(30));
  f.commit('add first');
  f.git('mv', 'first.txt', 'second.txt');
  f.commit('rename to second');
  f.write('second.txt', `${body(28)}edit\n`);
  f.commit('edit second');
  f.git('mv', 'second.txt', 'third.txt');
  f.commit('rename to third');
  return f;
}

/** Paths with non-ASCII, spaces, quotes and a newline. */
export function unicode() {
  const f = createFixture('unicode');
  f.write('plain.txt', 'plain\n');
  f.write('with space.txt', 'space\n');
  f.write('with"quote.txt', 'quote\n');
  f.write('with\nnewline.txt', 'newline\n');
  f.write('ü/ä-ö-å.txt', 'non-ascii\n');
  f.write('日本語.txt', 'cjk\n');
  f.commit('awkward paths');
  return f;
}

/** Mixed line endings with a `.gitattributes`. */
export function crlf() {
  const f = createFixture('crlf');
  f.write('.gitattributes', '*.crlf text eol=crlf\n*.lf text eol=lf\n');
  f.write('mixed.crlf', 'one\r\ntwo\r\n');
  f.write('mixed.lf', 'one\ntwo\n');
  f.commit('mixed line endings');
  f.write('mixed.crlf', 'one\r\ntwo changed\r\n');
  return f;
}

/** A binary file modified across commits. */
export function binary() {
  const f = createFixture('binary');
  f.write('image.bin', Buffer.from([0, 1, 2, 3, 255, 0, 10, 13]));
  f.commit('add binary');
  f.write('image.bin', Buffer.from([9, 8, 7, 0, 1, 2]));
  f.commit('change binary');
  return f;
}

/** A superproject with two submodules. */
export function submodule() {
  const f = createFixture('submodule');
  f.write('super.txt', 'super\n');
  f.commit('superproject');

  for (const name of ['alpha', 'beta']) {
    const inner = mkdtempSync(join(tmpdir(), `gongjubao-sub-${name}-`));
    f.gitIn(inner, 'init', '-q');
    f.gitIn(inner, 'commit', '-q', '--allow-empty', '-m', `${name} initial`);
    f.extra.push(inner);
    f.git('submodule', '--quiet', 'add', inner, `vendor/${name}`);
  }
  f.commit('add submodules');
  return f;
}

/** A repository with two linked worktrees. */
export function worktrees() {
  const f = createFixture('worktrees');
  f.write('main.txt', 'main\n');
  f.commit('initial');
  for (const name of ['wt-one', 'wt-two']) {
    const path = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
    // mkdtemp already created it; git worktree add wants a path it can create.
    f.extra.push(path);
    f.git('worktree', 'add', '-q', '--force', '-b', name, join(path, 'tree'));
  }
  return f;
}

/** Repo A, repo B nested at `a/vendor/sdk` untracked by A, repo C beside them. */
export function nested() {
  const workspace = mkdtempSync(join(tmpdir(), 'gongjubao-nested-'));
  const f = createFixture('nested-a');
  f.extra.push(workspace);

  f.write('src/main.ts', 'main\n');
  f.commit('repo A');

  // B lives inside A's working tree, tracked by nobody.
  const b = join(f.root, 'vendor', 'sdk');
  f.gitIn(f.root, 'init', '-q', b);
  f.gitIn(b, 'commit', '-q', '--allow-empty', '-m', 'repo B');

  const c = join(workspace, 'docs');
  f.gitIn(workspace, 'init', '-q', c);
  f.gitIn(c, 'commit', '-q', '--allow-empty', '-m', 'repo C');

  f.nestedRoots = { a: f.root, b, c };
  return f;
}

/** Repo A tracking a nested repository as a submodule gitlink. */
export function nestedGitlink() {
  return submodule();
}

/** 25 small repositories in one workspace. */
export function manyrepos(count = 25) {
  const workspace = mkdtempSync(join(tmpdir(), 'gongjubao-manyrepos-'));
  const f = createFixture('manyrepos-host');
  f.extra.push(workspace);
  f.roots = [];
  for (let i = 0; i < count; i++) {
    const path = join(workspace, `repo-${String(i).padStart(2, '0')}`);
    f.gitIn(workspace, 'init', '-q', path);
    f.gitIn(path, 'commit', '-q', '--allow-empty', '-m', `repo ${i}`);
    f.roots.push(path);
  }
  f.workspace = workspace;
  return f;
}

/** A `--depth 1` clone. */
export function shallow() {
  const source = linear();
  const target = mkdtempSync(join(tmpdir(), 'gongjubao-shallow-'));
  source.gitIn(target, 'clone', '-q', '--depth', '1', `file://${source.root}`, join(target, 'clone'));
  source.extra.push(target);
  source.shallowRoot = join(target, 'clone');
  return source;
}

/** Initialised, zero commits. */
export function empty() {
  return createFixture('empty');
}

/** HEAD detached at a mid-history commit. */
export function detached() {
  const f = linear();
  f.git('checkout', '-q', '--detach', 'HEAD~10');
  return f;
}

/** Paused mid-operation: the four states REQ-GIT-013 must detect. */
function pausedConflict(name, run) {
  const f = conflictContent();
  f.root && run(f);
  f.name = name;
  return f;
}

export function inprogressMerge() {
  return pausedConflict('inprogress.merge', (f) => {
    try { f.git('merge', 'theirs'); } catch { /* the conflict is the point */ }
  });
}

export function inprogressRebase() {
  return pausedConflict('inprogress.rebase', (f) => {
    try { f.git('rebase', 'theirs'); } catch { /* the conflict is the point */ }
  });
}

export function inprogressCherrypick() {
  return pausedConflict('inprogress.cherrypick', (f) => {
    try { f.git('cherry-pick', 'theirs'); } catch { /* the conflict is the point */ }
  });
}

export function inprogressRevert() {
  const f = createFixture('inprogress-revert');
  f.write('f.txt', 'v1\n');
  f.commit('c1');
  f.write('f.txt', 'v2\n');
  f.commit('c2');
  f.write('f.txt', 'v3\n');
  f.commit('c3');
  // Reverting c2 while c3 changed the same line is the shape that conflicts.
  try { f.git('revert', '--no-edit', 'HEAD~1'); } catch { /* the conflict is the point */ }
  return f;
}

/** One 5 000-line file with 300 revisions, for blame and `git log -L`. */
export function bigfile(lines = 5000, revisions = 300) {
  const f = createFixture('bigfile');
  const content = Array.from({ length: lines }, (_, i) => `line ${i}\n`);
  f.write('big.txt', content.join(''));
  f.commit('big file');
  for (let r = 1; r <= revisions; r++) {
    content[r % lines] = `line ${r % lines} revised at ${r}\n`;
    f.write('big.txt', content.join(''));
    f.commit(`revision ${r}`);
  }
  return f;
}

/**
 * The reference repositories of §23, **at the sizes §23 states**.
 *
 * | name | commits | refs | files at HEAD |
 * |---|---|---|---|
 * | `perf.small` | 500 | 10 | 200 |
 * | `perf.medium` | 20 000 | 200 | 5 000 |
 * | `perf.large` | 250 000 | 5 000 | 60 000 |
 *
 * Every budget in REQ-PERF-001…008 is stated *against these repositories*, so their size is
 * not a detail of the fixture — it is part of the requirement. They were built at 1 000 and
 * 10 000 commits with nothing saying so, and `perf.small` was an alias for `linear()`, which
 * is four commits: a measurement taken on those and recorded as passing was a claim about a
 * repository a twenty-fifth of the size.
 *
 * `git fast-import` is what makes the real sizes affordable — see `Fixture.fastImport`.
 * Measured on an idle machine, built and verified with `rev-list --count`, `for-each-ref`
 * and `ls-files`:
 *
 * | name | build | on disk |
 * |---|---|---|
 * | `perf.small` | 0.2 s | 1.3 MB |
 * | `perf.medium` | 2.9 s | 32 MB |
 * | `perf.large` | 24.6 s | 404 MB |
 *
 * Against hours for the same history one `git commit` at a time. The sizes are why
 * `perf.medium` and `perf.large` stay in `EXPENSIVE`: 400 MB of temporary repository is
 * fine for a run that asked for it and not fine on every `npm test`.
 */
export const SCALES = {
  'perf.small': { commits: 500, refs: 10, files: 200 },
  'perf.medium': { commits: 20_000, refs: 200, files: 5_000 },
  'perf.large': { commits: 250_000, refs: 5_000, files: 60_000 },
};

/** `FIXED_DATE` in the raw form fast-import takes, so the hashes stay pinned. */
const FAST_IMPORT_DATE = `${Math.floor(Date.parse(FIXED_DATE) / 1000)} +0000`;

/**
 * The one file every scale gives a real number of lines and a real number of revisions.
 *
 * REQ-PERF-007 states its budget against "a 5 000-line file on `large`", and every other
 * file here is one line long — so without this the requirement has nothing to measure and a
 * test would have had to build its own, mutating a fixture the runner deliberately keeps
 * between runs. It is `files[0]` rather than an extra path, because the file count at HEAD
 * is fixed by §22 and checked against it.
 *
 * `BLAME_REVISIONS` is what makes the measurement mean something. A 5 000-line file written
 * once and never touched blames to a single commit, which is git's fast path and the
 * extension's: one appearance, one decoration type, nothing to group. Rewriting it through
 * the history spreads the attribution over ~200 commits, which is what a file that old
 * actually looks like — and it is the grouping, not the parse, that the 2 000 ms bounds.
 */
export const BLAME_FILE_LINES = 5_000;
const BLAME_REVISIONS = 200;

/**
 * Where the n-th file lives.
 *
 * Nested, and this is not cosmetic. Every commit rewrites the tree objects on the path from
 * the root to the file it touches, so 60 000 files in **one** directory means a
 * 60 000-entry tree — about 2 MB — rewritten 250 000 times. Measured: the flat layout passed
 * 531 MB in ten minutes and was still importing. Two levels of 64 put ~15 files in a leaf,
 * which is also what a repository of this size actually looks like.
 */
const filePath = (n) => `src/d${n % 64}/d${Math.floor(n / 64) % 64}/file-${n}.ts`;

/** The 5 000-line file's path, so a test names it without re-deriving the layout. */
export const BLAME_FILE_PATH = filePath(0);

/**
 * The 5 000-line file as of its `revision`-th rewrite, one line of which differs.
 *
 * The line is `revision * 997`, and the stride is not decoration: 997 is coprime with 5 000,
 * so 200 rewrites touch 200 *distinct* lines and blame reports 201 commits. Keying it on the
 * commit index instead — the first cut — landed on four lines in total, because the rewrites
 * fall every 1 250 commits and 1 250 divides 5 000. Measured, not reasoned about: that
 * version blamed to **4** distinct commits, which is a one-appearance render wearing a
 * 5 000-line file's clothes.
 */
function blameFile(revision) {
  const revised = (revision * 997) % BLAME_FILE_LINES;
  const lines = [];
  for (let line = 0; line < BLAME_FILE_LINES; line++) {
    lines.push(line === revised
      ? `export const line${line} = ${revision}; // revised`
      : `export const line${line} = ${line};`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * One fast-import stream for a scale.
 *
 * The first commit seeds every file at HEAD; the rest touch one file each, which is what
 * gives the history a realistic number of paths without a tree rewrite per commit. The
 * extra refs are `reset` lines pointing at marks already written — a ref costs 41 bytes
 * here, and 5 000 of them is what makes `git log --all` and the branch picker honest.
 */
export function perfStream({ commits, refs, files }) {
  const author = `Fixture Author <author@fixture.invalid> ${FAST_IMPORT_DATE}`;
  const committer = `Fixture Committer <committer@fixture.invalid> ${FAST_IMPORT_DATE}`;
  const out = [];
  const blob = (path, content) =>
    `M 100644 inline ${path}\ndata ${Buffer.byteLength(content)}\n${content}\n`;
  // The blame file is `files[0]` and is touched by nothing else, so the rotation below runs
  // over `1..files-1`. Letting it come round to index 0 would replace 5 000 lines with one.
  const blameEvery = Math.max(1, Math.floor(commits / BLAME_REVISIONS));

  for (let i = 0; i < commits; i++) {
    const message = `commit ${i}\n`;
    out.push(`commit refs/heads/main\nmark :${i + 1}\n`
      + `author ${author}\ncommitter ${committer}\n`
      + `data ${Buffer.byteLength(message)}\n${message}`
      + (i > 0 ? `from :${i}\n` : ''));
    if (i === 0) {
      out.push(blob(filePath(0), blameFile(0)));
      for (let f = 1; f < files; f++) out.push(blob(filePath(f), `export const v${f} = ${f};\n`));
    } else if (i % blameEvery === 0) {
      out.push(blob(filePath(0), blameFile(i / blameEvery)));
    } else {
      out.push(blob(filePath(1 + (i % Math.max(1, files - 1))), `export const v${i} = ${i};\n`));
    }
  }

  // Spread across the history rather than clustered at the tip: a ref every N commits is
  // what makes `--decorate` and containment queries do the work they do in a real
  // repository, where branches point at all sorts of ages.
  const step = Math.max(1, Math.floor(commits / Math.max(1, refs - 1)));
  for (let r = 1; r < refs; r++) {
    const mark = Math.min(commits, r * step);
    out.push(`reset refs/heads/topic-${r}\nfrom :${mark}\n`);
  }
  out.push('done\n');
  return out.join('');
}

function perfRepository(name) {
  return createFixture(name.replace('.', '-')).fastImport(perfStream(SCALES[name]));
}

export function perfSmall() {
  return perfRepository('perf.small');
}

export function perfMedium() {
  return perfRepository('perf.medium');
}

export function perfLarge() {
  return perfRepository('perf.large');
}

/**
 * Every catalogue entry, keyed by the name the specification's table uses.
 *
 * The keys are what `UT-TST-042` checks against §23.5, so a fixture added to the
 * specification and not built here fails the suite rather than being forgotten.
 */
export const CATALOGUE = {
  linear,
  branched,
  octopus,
  crisscross,
  'conflict.content': conflictContent,
  'conflict.addadd': conflictAddAdd,
  'conflict.deletemodify': conflictDeleteModify,
  'conflict.rename': conflictRename,
  renames,
  unicode,
  crlf,
  binary,
  submodule,
  worktrees,
  nested,
  'nested.gitlink': nestedGitlink,
  manyrepos,
  shallow,
  empty,
  detached,
  'inprogress.merge': inprogressMerge,
  'inprogress.rebase': inprogressRebase,
  'inprogress.cherrypick': inprogressCherrypick,
  'inprogress.revert': inprogressRevert,
  bigfile,
  'perf.small': perfSmall,
  'perf.medium': perfMedium,
  'perf.large': perfLarge,
};

/** Fixtures too expensive to build in an ordinary test run. */
export const EXPENSIVE = new Set(['bigfile', 'perf.medium', 'perf.large']);

export { createBareRemote };
