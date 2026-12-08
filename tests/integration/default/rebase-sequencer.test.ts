import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { reset, write, git, root } from '../support/harness';
import { sequencerEnvironment, shellQuote, queuedMessages } from '../../../src/core/rewrite/sequencer-env';
import { parseTodo, buildTodo, moveRow, rebaseArgs } from '../../../src/core/rewrite/todo';
import { extractPlan, dropSelectedPlan } from '../../../src/core/rewrite/partial';

/**
 * The rebase helper, running as git actually runs it.
 *
 * @covers REQ-RWR-047
 * @covers REQ-RWR-041
 * @covers REQ-RWR-040
 *
 * This is the assumption the whole package rests on: that `process.execPath` in the
 * extension host — which is the **Electron** binary, not node — can execute the bundled
 * helper. It is asserted here rather than reasoned about, because the failure mode is
 * Electron opening a window instead of running the script, and no unit test can see that.
 */
describe('IT-RWR-047 — git drives our helper, and our helper drives the rebase', function () {
  this.timeout(90_000);

  let directory: string;
  const helper = () =>
    join(vscode.extensions.getExtension('wireless-cable.gongjubao')!.extensionPath, 'out', 'rebase-helper.js');

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'gongjubao-rebase-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  /** Four commits on top of the fixture's history, newest first. */
  const history = async (): Promise<string[]> => {
    await reset();
    for (const n of ['1', '2', '3', '4']) {
      write(`s${n}.txt`, `${n}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `s${n}`);
    }
    return git('rev-list', 'HEAD').split('\n').map((line) => line.trim()).filter(Boolean);
  };

  const environment = () =>
    sequencerEnvironment({ execPath: process.execPath, helperPath: helper(), directory });

  /**
   * git runs the editor as `sh -c '<command> "$@"' <command> <file>`, so inside the command
   * `"$1"` **is** the todo path and git also appends it. `cp -f "$1" <dest> && true` therefore
   * copies the todo and lets the appended copy fall harmlessly to `true`. Getting this wrong
   * gives `cp <file> <dest> <file>`, which is a three-argument cp and fails with
   * `Not a directory` — measured, by writing it wrongly first.
   */
  const capture = (destination: string) => `cp -f "$1" ${shellQuote(destination)} && true`;

  const rebase = (args: string[], env: Record<string, string>) =>
    execFileSync('git', args, {
      cwd: root(),
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...env },
    });

  it('runs the bundled helper under the extension host\'s own interpreter', () => {
    // The assumption the whole package rests on. In the extension host `process.execPath`
    // is the **Electron** binary; without ELECTRON_RUN_AS_NODE it opens a window instead of
    // running the script, and no unit test can see that happen.
    const env = sequencerEnvironment({ execPath: process.execPath, helperPath: helper(), directory });
    assert.equal(env.ELECTRON_RUN_AS_NODE, '1');

    writeFileSync(join(directory, 'todo'), 'pick abc1234 # written by the helper\n', 'utf8');
    const target = join(directory, 'git-rebase-todo');
    writeFileSync(target, 'pick zzz0000 # what git proposed\n', 'utf8');

    // Exactly how git invokes it: the interpreter, the script, then the file.
    execFileSync(process.execPath, [helper(), target], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });

    assert.equal(readFileSync(target, 'utf8'), 'pick abc1234 # written by the helper\n',
      'the helper replaced git\'s todo with ours');
  });

  it('leaves the file alone when it has no instructions — the control', () => {
    // Without this, the assertion above would pass on a helper that overwrote every file it
    // was handed with anything at all.
    const target = join(directory, 'COMMIT_EDITMSG');
    writeFileSync(target, 'the original message\n', 'utf8');
    execFileSync(process.execPath, [helper(), target], {
      env: {
        ...process.env,
        ...sequencerEnvironment({ execPath: process.execPath, helperPath: helper(), directory }),
      },
      encoding: 'utf8',
    });
    assert.equal(readFileSync(target, 'utf8'), 'the original message\n');
  });

  it('writes the computed todo, and git rebases exactly to it', async () => {
    const ordered = await history();
    const base = `${ordered[3] as string}^`;

    // Ask git for its todo without changing anything, by pointing the helper at a copy of it.
    const first = join(directory, 'first');
    rebase(rebaseArgs(base, false), { GIT_SEQUENCE_EDITOR: capture(first) });
    const parsed = parseTodo(readFileSync(first, 'utf8'));
    assert.equal(parsed.rows.length, 4, 'the editor lists exactly the commits after the base');

    // Reorder: bottom row to the top. REQ-RWR-042's acceptance.
    const reordered = moveRow(parsed.rows, parsed.rows.length - 1, 0);
    writeFileSync(join(directory, 'todo'), buildTodo(reordered), 'utf8');

    rebase(rebaseArgs(base, false), environment());

    const subjects = git('log', '--format=%s').split('\n').filter(Boolean).slice(0, 4);
    assert.deepEqual(subjects, ['s3', 's2', 's1', 's4'],
      'the commit that was oldest is now newest — the todo order is the history order');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  });

  it('drops a commit from the middle, which no contiguous range could express', async () => {
    // This is precisely what WP-4.2 refused and deferred here: a gapped selection.
    const ordered = await history();
    const base = `${ordered[3] as string}^`;

    const first = join(directory, 'first');
    rebase(rebaseArgs(base, false), { GIT_SEQUENCE_EDITOR: capture(first) });
    const rows = parseTodo(readFileSync(first, 'utf8')).rows;

    // Drop s2 and s4 — not next to each other.
    const planned = rows.map((row, index) => (index === 1 || index === 3 ? { ...row, action: 'drop' as const } : row));
    writeFileSync(join(directory, 'todo'), buildTodo(planned), 'utf8');

    rebase(rebaseArgs(base, false), environment());

    const subjects = git('log', '--format=%s').split('\n').filter(Boolean).slice(0, 2);
    assert.deepEqual(subjects, ['s3', 's1'], 'both scattered commits are gone, the others remain');
  });

  it('supplies a reworded message without opening an editor', async () => {
    const ordered = await history();
    const base = `${ordered[3] as string}^`;

    const first = join(directory, 'first');
    rebase(rebaseArgs(base, false), { GIT_SEQUENCE_EDITOR: capture(first) });
    const rows = parseTodo(readFileSync(first, 'utf8')).rows;

    const planned = rows.map((row, index) => (index === 0 ? { ...row, action: 'reword' as const } : row));
    writeFileSync(join(directory, 'todo'), buildTodo(planned), 'utf8');
    writeFileSync(join(directory, 'messages'), queuedMessages([[rows[0]!.hash as string, 's1 reworded by the helper\n']]), 'utf8');

    rebase(rebaseArgs(base, false), environment());

    const subjects = git('log', '--format=%s').split('\n').filter(Boolean).slice(0, 4);
    assert.deepEqual(subjects, ['s4', 's3', 's2', 's1 reworded by the helper']);
  });

  it('gives a reworded message to its own commit when a squash row comes first', async () => {
    // git opens the message editor for the squash group too; a queue consumed in call order
    // gave the s3 message to s1+s2 and left s3 as it was.
    const ordered = await history();
    const base = `${ordered[3] as string}^`;

    const first = join(directory, 'first');
    rebase(rebaseArgs(base, false), { GIT_SEQUENCE_EDITOR: capture(first) });
    const rows = parseTodo(readFileSync(first, 'utf8')).rows;
    const planned = rows.map((row, index) => (index === 1 ? { ...row, action: 'squash' as const } : index === 2 ? { ...row, action: 'reword' as const } : row));
    writeFileSync(join(directory, 'todo'), buildTodo(planned), 'utf8');
    writeFileSync(join(directory, 'messages'), queuedMessages([[rows[2]!.hash as string, 's3 reworded\n']]), 'utf8');

    rebase(rebaseArgs(base, false), environment());

    assert.deepEqual(git('log', '--format=%s', '-3').split('\n').filter(Boolean), ['s4', 's3 reworded', 's1']);
    const folded = git('log', '-1', '--format=%B', 'HEAD~2');
    assert.ok(/s1/.test(folded) && /s2/.test(folded) && !/reworded/.test(folded), `the squash got the wrong message: ${folded}`);
  });

  it('moves dependent branches with --update-refs, which a cherry-pick loop would not', async () => {
    // REQ-RWR-047's acceptance, exactly. It is also the argument for not reimplementing
    // rebase: this behaviour is git's, and nothing here recreates it.
    const ordered = await history();
    const base = `${ordered[3] as string}^`;
    git('branch', 'dependent', ordered[2] as string);
    const before = git('rev-parse', 'dependent').trim();

    const first = join(directory, 'first');
    rebase(rebaseArgs(base, true), { GIT_SEQUENCE_EDITOR: capture(first) });
    const parsed = parseTodo(readFileSync(first, 'utf8'));

    // REQ-RWR-041: Update Ref rows exist only when --update-refs is in play, and git is what
    // puts them there — their position cannot be worked out from a commit list.
    assert.ok(parsed.rows.some((row) => row.action === 'update-ref'), 'git inserted an update-ref row');

    const planned = parsed.rows.map((row) => (row.action === 'pick' ? { ...row, action: 'reword' as const } : row));
    writeFileSync(join(directory, 'todo'), buildTodo(planned), 'utf8');
    writeFileSync(join(directory, 'messages'),
      queuedMessages(planned.filter((row) => row.action === 'reword').map((row, index) => [row.hash as string, 'abcd'[index] as string])), 'utf8');

    rebase(rebaseArgs(base, true), environment());

    assert.notEqual(git('rev-parse', 'dependent').trim(), before, 'the dependent branch moved');
    git('branch', '-D', 'dependent');
  });

  it('has no update-ref rows without the flag — the control on the row above', () => {
    const parsed = parseTodo('pick abc1234 # one\npick def5678 # two\n');
    assert.equal(parsed.rows.filter((row) => row.action === 'update-ref').length, 0);
  });
});

/**
 * Taking one commit apart, by file.
 *
 * @covers REQ-RWR-050
 * @covers REQ-RWR-051
 *
 * The commit under test both **modifies** one file and **adds** another, because the added
 * one is where the obvious implementation breaks: after the pivot it is untracked, not
 * merely unstaged, so `git checkout --` cannot see it.
 */
describe('IT-RWR-050 — extract and drop selected changes', function () {
  this.timeout(60_000);

  const apply = (plan: { steps: readonly { args: string[]; stdin?: string }[] }): void => {
    for (const step of plan.steps) {
      execFileSync('git', step.args, {
        cwd: root(),
        encoding: 'utf8',
        input: step.stdin ?? '',
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
      });
    }
  };

  /** A commit that modifies `keep.txt` and adds `new.txt`, with one commit after it. */
  const mixedCommit = async (): Promise<string> => {
    await reset();
    write('keep.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');

    write('keep.txt', 'changed\n');
    write('new.txt', 'added\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'target');
    const commit = git('rev-parse', 'HEAD').trim();

    write('after.txt', 'after\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'after');
    return commit;
  };

  it('extracts one file into a commit right after the original, tree for tree', async () => {
    // REQ-RWR-050's acceptance: "Extracting one of three files yields two commits whose
    // combined tree equals the original's."
    const commit = await mixedCommit();
    const originalTree = git('rev-parse', `${commit}^{tree}`).trim();

    apply(extractPlan({ commit, branch: 'main', paths: ['new.txt'] }, 'target\n', 'extracted new.txt\n'));

    const subjects = git('log', '--format=%s').split('\n').filter(Boolean).slice(0, 3);
    assert.deepEqual(subjects, ['after', 'extracted new.txt', 'target'],
      'the extracted commit sits immediately after the original');
    assert.equal(git('rev-parse', 'HEAD~1^{tree}').trim(), originalTree,
      'and the two commits together reproduce the original tree exactly');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  });

  it('drops a file the commit added, which checkout alone cannot remove', async () => {
    // The added file is untracked after the pivot, so `git checkout -- new.txt` is
    // `error: pathspec ... did not match any file(s) known to git`. Only `git clean` removes
    // it, so the plan gives it to `clean` alone, as the command does from the commit's `A` (N1 of piv).
    const commit = await mixedCommit();

    apply(dropSelectedPlan({ commit, branch: 'main', paths: ['new.txt'], added: ['new.txt'] }, 'target\n'));

    const files = git('ls-tree', '--name-only', 'HEAD~1').split('\n').filter(Boolean);
    assert.ok(!files.includes('new.txt'), 'the added file is gone from the commit');
    assert.ok(files.includes('keep.txt'), 'and the modified one stayed');
    assert.equal(git('show', 'HEAD~1:keep.txt').trim(), 'changed', 'with its change intact');
    assert.equal(git('status', '--porcelain').trim(), '', 'the working tree is clean afterwards');
  });

  /** A root commit adding `a.txt` and `b.txt` on an orphan branch `lone`, with one commit after it. */
  const rootCommit = async (): Promise<string> => {
    await reset();
    git('checkout', '-q', '--orphan', 'lone');
    git('rm', '-rfq', '.');
    write('a.txt', 'a\n');
    write('b.txt', 'b\n');
    git('add', '--', 'a.txt', 'b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'root');
    const commit = git('rev-parse', 'HEAD').trim();
    write('c.txt', 'c\n');
    git('add', '--', 'c.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'after');
    return commit;
  };
  const leaveLone = () => {
    git('checkout', '-q', '-f', 'main');
    git('branch', '-D', 'lone');
    git('clean', '-fdq');
  };
  const filesOf = (rev: string) => git('diff-tree', '--root', '--no-commit-id', '--name-only', '-r', rev).trim().split('\n').filter(Boolean);

  it('extracts one file of a root commit: the kept part stays the root, tree for tree', async () => {
    const commit = await rootCommit();
    try {
      apply(extractPlan({ commit, branch: 'lone', paths: ['a.txt'], orphan: 'gongjubao-partial-it' }, 'root\n', 'root (a.txt)\n'));
      assert.deepEqual(git('log', '--format=%s').trim().split('\n'), ['after', 'root (a.txt)', 'root']);
      assert.equal(git('rev-list', '--max-parents=0', 'HEAD').trim(), git('rev-parse', 'HEAD~2').trim(), 'the kept part is the root');
      assert.deepEqual([filesOf('HEAD~2'), filesOf('HEAD~1')], [['b.txt'], ['a.txt']]);
      assert.equal(git('rev-parse', 'HEAD~1^{tree}').trim(), git('rev-parse', `${commit}^{tree}`).trim(), 'together the original tree');
      assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'lone');
      assert.equal(git('branch', '--list', 'gongjubao-partial-it').trim(), '', 'the orphan branch is gone');
      assert.equal(git('status', '--porcelain').trim(), '');
    } finally {
      leaveLone();
    }
  });

  it('drops one file of a root commit: the root keeps the other', async () => {
    const commit = await rootCommit();
    try {
      apply(dropSelectedPlan({ commit, branch: 'lone', paths: ['a.txt'], orphan: 'gongjubao-partial-it', added: ['a.txt'] }, 'root\n'));
      assert.deepEqual(git('log', '--format=%s').trim().split('\n'), ['after', 'root']);
      assert.deepEqual(filesOf('HEAD~1'), ['b.txt'], 'the root no longer adds a.txt');
      assert.equal(git('branch', '--list', 'gongjubao-partial-it').trim(), '', 'the orphan branch is gone');
      assert.equal(git('status', '--porcelain').trim(), '');
    } finally {
      leaveLone();
    }
  });

  it('drops a file the commit modified, leaving the parent version', async () => {
    // The other half: a tracked file, where checkout does the work and no clean runs.
    const commit = await mixedCommit();

    apply(dropSelectedPlan({ commit, branch: 'main', paths: ['keep.txt'] }, 'target\n'));

    assert.equal(git('show', 'HEAD~1:keep.txt').trim(), 'base', 'the change was removed');
    assert.match(git('ls-tree', '--name-only', 'HEAD~1'), /new\.txt/, 'the added file stayed');
    assert.equal(git('status', '--porcelain').trim(), '');
  });
});
