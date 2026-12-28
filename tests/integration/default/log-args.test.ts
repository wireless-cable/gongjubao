import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync as present, mkdtempSync, rmSync as removeTree } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath, resolve as resolvePath } from 'node:path';
import { api, reset, write, git, root, waitFor, giveBackViews, showStub } from '../support/harness';
import { graphArgs } from '../../../src/core/log/order';
import { NO_FILTERS } from '../../../src/core/log/filters';
import { streamIndexArgs, IndexStreamSplitter } from '../../../src/core/log/commit-index';
import { containedRefsArgs, parseContainedRefs } from '../../../src/core/log/details';
import { changedFilesArgs, parentDiffArgs, parseNameStatus } from '../../../src/core/log/files';
import { cherryArgs, parseCherry } from '../../../src/core/log/navigate';
import { ignorePolicyArgs } from '../../../src/core/diff/options';
import { renameProbeArgs, formerPath } from '../../../src/core/diff/revision';

/**
 * The argument lists, run against real git.
 *
 * @covers REQ-LOG-100, REQ-LOG-104, REQ-LOG-051, REQ-LOG-061, REQ-LOG-062, REQ-LOG-040
 *
 * This suite exists because of a defect it would have caught. `filterArgs` emitted
 * `--all` *after* `--end-of-options`, and every tier-1 assertion passed — they checked the
 * contents of the argument list and never ran git with it. Git refuses that combination
 * outright: `fatal: option '--all' must come before non-option arguments`. The unfiltered
 * graph, which is the default view, would not have loaded at all.
 *
 * REQ-TST-001 bans tier 1 from spawning git and requires tier 2 to assert side effects by
 * running git directly. It says nothing about imports, so the domain layer is imported
 * here and its output handed to the real thing.
 */
describe('IT-LOG-100 — the argument lists are ones git will actually accept', function () {
  this.timeout(60_000);

  const query = (filters?: Parameters<typeof graphArgs>[0]['filters']) =>
    graphArgs({ order: 'date', firstParentOnly: false, noMerges: false, limit: 20, ...(filters ? { filters } : {}) });

  beforeEach(async () => {
    await reset();
    write('only-here.txt', 'content\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a distinctive subject');
  });

  afterEach(() => {
    git('checkout', '-q', 'main');
    if (git('branch', '--list', 'side').trim()) git('branch', '-D', 'side');
  });

  it('runs the unfiltered query — the case the argv assertions missed', () => {
    const out = git(...query());
    assert.ok(out.includes('a distinctive subject'), 'the unfiltered graph loads');
  });

  it('runs a query filtered to one branch, and to two', () => {
    git('checkout', '-qb', 'side');
    write('side.txt', 'side\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'only on side');
    git('checkout', '-q', 'main');

    const one = git(...query({ ...NO_FILTERS, branches: ['main'] }));
    assert.ok(!one.includes('only on side'), 'main alone excludes the side branch');

    const both = git(...query({ ...NO_FILTERS, branches: ['main', 'side'] }));
    assert.ok(both.includes('only on side'), 'two refs give the union');
  });

  it('runs an exclusion, a text filter and a path filter', () => {
    const excluded = git(...query({ ...NO_FILTERS, excluded: ['main'] }));
    assert.ok(!excluded.includes('a distinctive subject'), '^main excludes it');

    const text = git(...query({ ...NO_FILTERS, text: 'distinctive' }));
    assert.ok(text.includes('a distinctive subject'), 'the text filter matches');

    const paths = git(...query({ ...NO_FILTERS, paths: ['only-here.txt'] }));
    assert.ok(paths.includes('a distinctive subject'), 'the path filter matches');
  });

  it('runs the indexing query, and the parser agrees with git about it', () => {
    // The build hands git the ref tips on stdin; every ref's history is the same set.
    const tips = git('for-each-ref', '--format=%(objectname)');
    const splitter = new IndexStreamSplitter();
    const parsed = [...splitter.push(execFileSync('git', streamIndexArgs(), {
      cwd: root(), input: tips, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
    })), ...splitter.end()];
    const hashes = git('log', '--format=%H', '--all')
      .split('\n').map((line) => line.trim()).filter(Boolean);
    assert.deepEqual(parsed.map((entry) => entry.hash), hashes, 'same commits, same order');

    for (const entry of parsed) {
      const real = git('show', '--name-only', '-z', '--format=', '--no-renames', entry.hash)
        .split('\0').filter(Boolean);
      assert.deepEqual(entry.paths, real, `paths for ${entry.hash}`);
    }
    // The control: the fixture really has commits with paths, so the loop is not vacuous.
    assert.ok(parsed.some((entry) => entry.paths.length > 0), 'some commit touched a file');
  });
});

/**
 * The rest of P3's argument builders, run against git for the first time.
 *
 * @covers REQ-LOG-051
 *
 * An enumeration: of roughly seventy `*Args` builders under `src/core/**`,
 * eight were ever handed to a real git — the six modules this suite and its two siblings
 * import. Every other one is asserted by its *contents* only, which is the shape that has
 * now produced three defects in this project (`--all` after `--end-of-options` in WP-3.4,
 * `git blame` refusing `--end-of-options <rev> -- <path>` in WP-3.8, and the third below).
 * These are P3's share of that list.
 */
describe('IT-LOG-051 — the argument lists P3 built and never ran', function () {
  after(giveBackViews);
  this.timeout(60_000);

  let head = '';
  let base = '';

  beforeEach(async () => {
    await reset();
    write('files/one.txt', 'alpha\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add one.txt');
    base = git('rev-parse', 'HEAD').trim();
    head = base;
  });

  afterEach(() => {
    git('checkout', '-q', 'main');
    if (git('branch', '--list', 'topic').trim()) git('branch', '-D', 'topic');
  });

  /**
   * `containedRefsArgs` against git. An earlier `git branch --all --contains --format=…`
   * had git read the format as the commit (`malformed object name`, exit 129); it is
   * `for-each-ref --contains=<hash>` over heads, remotes and tags, so tags
   * are listed as well (REQ-LOG-051's "branches and tags").
   */
  it('asks git which branches and tags contain a commit', () => {
    git('tag', '-f', 'contained-tag', head);
    try {
      const contained = parseContainedRefs(git(...containedRefsArgs(head)));
      assert.ok(contained.includes('main'), `the branch containing HEAD is listed: ${contained.join(', ')}`);
      assert.ok(contained.includes('contained-tag'), 'and the tag on it');
      // The control: a commit made after it is contained by main alone.
      write('files/later.txt', 'later\n');
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', 'later');
      const later = parseContainedRefs(git(...containedRefsArgs(git('rev-parse', 'HEAD').trim())));
      assert.ok(!later.includes('contained-tag'), 'a tag on an older commit does not contain a newer one');
    } finally {
      git('tag', '-d', 'contained-tag');
    }
  });

  it('answers the pane\'s on-demand request with the short names', async () => {
    // REQ-LOG-051 end to end: `requestContained` reaches git and comes back as `contained`.
    const posted: Array<Record<string, unknown>> = [];
    const extension = await api();
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Record<string, unknown>) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
      show: () => undefined,
    });
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the rows');
    await extension.graph.receive({ kind: 'requestContained', hash: head });
    await waitFor(() => posted.some((message) => message.kind === 'contained'), 'the answer');
    const answer = posted.find((message) => message.kind === 'contained') as { hash: string; refs: string[] };
    assert.equal(answer.hash, head);
    assert.ok(answer.refs.includes('main'), answer.refs.join(', '));
    // A request that is not a hash is refused, not run.
    const before = posted.length;
    await extension.graph.receive({ kind: 'requestContained', hash: 'main^{/x}' });
    assert.equal(posted.slice(before).filter((message) => message.kind === 'contained').length, 0);
  });

  it('lists a commit\'s changed files, including a rename', () => {
    git('mv', 'files/one.txt', 'files/renamed.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'rename');
    const renamed = git('rev-parse', 'HEAD').trim();

    const files = parseNameStatus(git(...changedFilesArgs(renamed)));
    assert.equal(files.length, 1, 'one record, not two halves of a rename read as two files');
    assert.equal(files[0]?.status.startsWith('R'), true, `status was ${files[0]?.status}`);
    assert.equal(files[0]?.path, 'files/renamed.txt');
    assert.equal(files[0]?.from, 'files/one.txt');

    // The control that the three-field rename record does not desynchronise the parser:
    // a plain modification in the same shape still reads correctly.
    write('files/renamed.txt', 'beta\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'edit');
    const edited = parseNameStatus(git(...changedFilesArgs(git('rev-parse', 'HEAD').trim())));
    assert.deepEqual(edited, [{ status: 'M', path: 'files/renamed.txt' }]);
  });

  it('diffs a merge against each parent, and refuses a parent it has not got', () => {
    git('checkout', '-qb', 'topic');
    write('files/topic.txt', 'topic\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'on topic');
    git('checkout', '-q', 'main');
    write('files/main.txt', 'main\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'on main');
    git('merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'merge topic', 'topic');
    const merge = git('rev-parse', 'HEAD').trim();

    // REQ-LOG-062: `<merge>^<n>`, one parent at a time.
    const first = parseNameStatus(git(...parentDiffArgs(merge, 1))).map((file) => file.path);
    const second = parseNameStatus(git(...parentDiffArgs(merge, 2))).map((file) => file.path);
    assert.deepEqual(first, ['files/topic.txt'], 'against the first parent, topic arrived');
    assert.deepEqual(second, ['files/main.txt'], 'against the second parent, main arrived');

    // Why this and not `git show -m`: measured, `show -m` repeats the same `%P` in every
    // section, so nothing in its output says which parent a section belongs to.
    // And the requirement's other half — asking for a parent that does not exist fails
    // cleanly rather than returning something plausible.
    assert.throws(() => git(...parentDiffArgs(merge, 3)), /unknown revision|ambiguous argument/);

    // The corner case the changed-files pane runs into first, recorded because it looks
    // like a bug: `git show --name-status` on a merge prints **nothing at all**, so
    // `changedFilesArgs` alone gives a merge an empty file list. That is git's default
    // suppression of the combined diff, not a parse failure.
    assert.equal(git(...changedFilesArgs(merge)).replace(/\0/g, ''), '');
  });

  it('asks git cherry which commits are already upstream, and reads the sign right', () => {
    // REQ-LOG-040. The first probe of this was confounded: a fixture of `--allow-empty`
    // commits shares one patch-id, so `git cherry` called unrelated commits equivalent and
    // the answer would have been read backwards. Real content, therefore.
    git('checkout', '-qb', 'topic');
    write('files/picked.txt', 'picked\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a commit to pick');
    write('files/unique.txt', 'unique\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a commit only here');
    const only = git('rev-parse', 'HEAD').trim();

    git('checkout', '-q', 'main');
    // `-x`, and it is load-bearing rather than decorative. Without it the cherry-pick
    // reproduces the source commit **byte for byte** — same tree, same parent, same author
    // and committer, so the same SHA — and the picked commit is then on both branches by
    // ancestry. `git cherry` correctly says nothing about it, and the first version of
    // this test failed asserting otherwise. The trailer makes the message differ, so the
    // commit is a genuinely different object with the same patch-id, which is the case
    // REQ-LOG-040 is actually about. Verified: patch-id 27b429e… for both.
    git('cherry-pick', '-x', '--no-gpg-sign', git('rev-parse', 'topic~1').trim());

    const { alreadyThere, notYet } = parseCherry(git(...cherryArgs('main', 'topic')));
    assert.ok(alreadyThere.length > 0, 'the cherry-picked commit is reported as equivalent');
    assert.deepEqual(notYet, [only], 'and only the one that is genuinely not upstream is `+`');
    // The control: without the cherry-pick both would be `+`, so `-` is telling us
    // something rather than being the default.
    const fromRoot = parseCherry(git(...cherryArgs(base, 'topic')));
    assert.equal(fromRoot.alreadyThere.length, 0);
    assert.equal(fromRoot.notYet.length, 2);
  });

  it('applies each whitespace policy as a different comparison, not a different rendering', () => {
    // REQ-DIF-020 is emphatic that these change the *content* of the diff. The four
    // policies must be four answers, or the setting is decoration.
    write('files/ws.txt', 'a\nb\nc\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'ws base');
    write('files/ws.txt', '  a\nb\t\nc\n\n');

    const changed = (policy: Parameters<typeof ignorePolicyArgs>[0]) =>
      git('diff', ...ignorePolicyArgs(policy), '--numstat', '--', 'files/ws.txt').trim();

    const none = changed('none');
    assert.notEqual(none, '', 'the unfiltered diff sees the change');
    assert.notEqual(changed('trim'), none, '-b is a different answer from no flag');
    assert.notEqual(changed('whitespace'), changed('trim'), '-w differs from -b');
    assert.equal(changed('whitespaceAndEmptyLines'), '',
      '-w --ignore-blank-lines reports no change at all');
  });

  it('follows a rename between two revisions', () => {
    // REQ-DIF-012: without this a renamed file diffs as an add against a delete.
    git('mv', 'files/one.txt', 'files/two.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'rename for the probe');
    const after = git('rev-parse', 'HEAD').trim();

    const records = git(...renameProbeArgs(base, after)).split('\0').filter(Boolean);
    assert.equal(formerPath(records, 'files/two.txt'), 'files/one.txt');
    // The control: a path that was not renamed has no former path, so the helper is
    // reading the record rather than returning the first thing it finds.
    assert.equal(formerPath(records, 'files/one.txt'), null);
  });
});

/**
 * IT-PERF-011 — the commit-graph offer sees a split graph from a linked worktree. `gitDir` of a linked
 * worktree has no objects/, and `--split` (git maintenance, Scalar) writes a chain under commit-graphs/
 * with no single file: without the fix the offer looked for that file under `gitDir`, and offered (or,
 * with the setting on, rewrote) a graph that was there.
 *
 * @covers REQ-PERF-011
 */
describe('IT-PERF-011 — a split graph, from a linked worktree, counts as a graph', function () {
  this.timeout(30_000);
  it('finds it under the common directory, where the old check did not', async () => {
    const base = mkdtempSync(joinPath(tmpdir(), 'gongjubao-graph-'));
    try {
      const main = joinPath(base, 'r');
      const wt = joinPath(base, 'wt');
      git('init', '-q', main);
      git('-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'one');
      git('-C', main, 'worktree', 'add', '-q', '--detach', wt);
      git('-C', main, 'commit-graph', 'write', '--reachable', '--split');
      const gitDir = git('-C', wt, 'rev-parse', '--absolute-git-dir').trim();
      const commonDir = resolvePath(wt, git('-C', wt, 'rev-parse', '--git-common-dir').trim());
      // The control: where the old check looked, nothing; and the chain is what git wrote.
      assert.equal(present(joinPath(gitDir, 'objects/info/commit-graph')), false);
      assert.ok(present(joinPath(commonDir, 'objects/info/commit-graphs/commit-graph-chain')));
      const view = (await api()).graph as unknown as { hasCommitGraph(repository: { gitDir: string; commonDir: string }): Promise<boolean> };
      assert.equal(await view.hasCommitGraph({ gitDir, commonDir }), true);
    } finally {
      removeTree(base, { recursive: true, force: true });
    }
  });
});
