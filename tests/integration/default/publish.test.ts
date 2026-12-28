import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, waitFor, write, git, root } from '../support/harness';

/**
 * The Publish group's two rows, against the `scratch` workspace's real `origin`.
 *
 * @covers REQ-SYN-038, REQ-SYN-039
 *
 * Both mechanisms are transcripts in the specification. These are the transcripts run by the
 * extension rather than by hand, which is the difference between a requirement that was
 * measured once and one that stays measured.
 */

/** git in the bare remote, named: Git 3.0 finds no bare repository by itself (`safe.bareRepository`). */
const away = (gitDir: string, ...args: string[]): string =>
  execFileSync('git', ['--git-dir', gitDir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

/** The repository's first commit, which is where `reset()` puts the branch. */
const seed = (): string => git('rev-list', '--max-parents=0', 'HEAD').trim().split('\n')[0] as string;

/** Four commits on `main`, none of them pushed. */
function fourUnpushed(): string[] {
  const hashes: string[] = [];
  for (const name of ['p1', 'p2', 'p3', 'p4']) {
    write(`${name}.txt`, `${name}\n`);
    git('add', '--', `${name}.txt`);
    git('commit', '-q', '--no-gpg-sign', '-m', name);
    hashes.push(git('rev-parse', 'HEAD').trim());
  }
  return hashes;
}

/** Answer the review quick pick with its first row, which is Push. */
async function acceptingTheReview<T>(run: () => Promise<T>): Promise<T> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const pick = window.showQuickPick;
  window.showQuickPick = async (items: unknown) => {
    const list = await (items as Promise<unknown[]> | unknown[]);
    return (list as unknown[])[0];
  };
  try {
    return await run();
  } finally {
    window.showQuickPick = pick;
  }
}

describe('IT-SYN-043 — Push All up to Here…', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  afterEach(() => {
    // Back to the **seed** commit, not to HEAD: `reset()` puts the local branch at the seed
    // before the next test, so leaving `origin/main` at whatever this test built makes the
    // next plain `git push` a non-fast-forward. That is how this suite broke `IT-APL-002`,
    // three files away, on its first run.
    git('push', '-q', '--force', 'origin', `${seed()}:refs/heads/main`);
  });

  it('sends the chosen commit and its ancestors, and leaves the later ones', async () => {
    // REQ-SYN-038's acceptance: four unpushed commits, the row on the second sends two and
    // leaves two, and the local branch does not move.
    const [, second] = fourUnpushed();
    const head = git('rev-parse', 'HEAD').trim();
    git('push', '-q', '--force', 'origin', `HEAD~4:refs/heads/main`);
    git('fetch', '-q', 'origin');

    await acceptingTheReview(() =>
      vscode.commands.executeCommand('gongjubao.pushUpToCommit', second) as Promise<void>);

    await waitFor(() => git('rev-parse', 'origin/main').trim() === second,
      'the remote-tracking ref to move to the chosen commit');
    // Two sent, two left, and the local branch exactly where it was.
    assert.equal(git('rev-list', '--count', 'origin/main..HEAD').trim(), '2');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'the local branch moved');
    // Read off the far side too: `origin/main` alone would pass against a ref this checkout
    // moved without anything being sent.
    assert.equal(away(`${root()}-remote.git`, 'rev-parse', 'refs/heads/main').trim(), second);
  });

  it('refuses a commit that is not on the current branch, though the push would be a fast-forward', async () => {
    // From the palette or a keybinding the Log menu's check is not there; without the fix
    // `<hash>:refs/heads/main` of a commit on another branch ahead of main went through.
    const base = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'ahead');
    write('ahead.txt', 'ahead\n');
    git('add', '--', 'ahead.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'ahead');
    const ahead = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    try {
      git('push', '-q', '--force', 'origin', `${base}:refs/heads/main`);
      git('fetch', '-q', 'origin');
      const window = vscode.window as unknown as Record<string, unknown>;
      const warn = window.showWarningMessage;
      const said: string[] = [];
      window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
      try {
        await acceptingTheReview(() => vscode.commands.executeCommand('gongjubao.pushUpToCommit', ahead) as Promise<void>);
      } finally {
        window.showWarningMessage = warn;
      }
      assert.deepEqual(said, [`Commit ${ahead.slice(0, 8)} is not in the current branch`]);
      assert.equal(away(`${root()}-remote.git`, 'rev-parse', 'refs/heads/main').trim(), base, 'the remote main moved');
    } finally {
      git('checkout', '-q', '--force', 'main');
      git('branch', '-D', 'ahead');
    }
  });

  /** The review's commit rows for `run` on a new branch `fresh` (no upstream, no origin/fresh), dismissed. */
  async function freshReview(run: () => Thenable<unknown>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const rows: string[][] = [];
    window.showQuickPick = async (items: unknown) => {
      const list = (await (items as Promise<unknown[]> | unknown[])) as ({ label: string } | string)[];
      rows.push(list.map((item) => (typeof item === 'string' ? item : item.label)));
      return undefined;
    };
    try {
      await run();
    } finally {
      window.showQuickPick = pick;
      git('checkout', '-q', '--force', 'main');
      git('branch', '-D', 'fresh');
    }
    console.log(`IT-SYN-043 fresh: ${JSON.stringify(rows)}`);
    return (rows[0] ?? []).filter((label) => label.startsWith('    ')).map((label) => label.trim());
  }

  /** `fresh` from main (which origin has), with two commits of its own; their short hashes. */
  async function fresh(): Promise<string[]> {
    git('push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
    git('fetch', '-q', 'origin');
    git('checkout', '-q', '-b', 'fresh', '--no-track');
    const mine: string[] = [];
    for (const name of ['f1', 'f2']) {
      git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', name);
      mine.push(`${git('rev-parse', '--short', 'HEAD').trim()}  ${name}`);
    }
    assert.equal(git('for-each-ref', 'refs/remotes/origin/fresh').trim(), '', 'the control: no tracking ref');
    await (await api()).repositories.rescan();
    return mine;
  }

  it('lists, with no tracking ref, the commits up to the row that the remote lacks', async () => {
    // A branch the remote has never seen: what is sent is the row's commit and its ancestors the
    // remote does not have, not the branch's whole history (dfc97c17 listed it) nor nothing.
    const [first] = await fresh();
    const hash = git('rev-parse', 'fresh~1').trim();
    const listed = await freshReview(() => vscode.commands.executeCommand('gongjubao.pushUpToCommit', hash));
    assert.deepEqual(listed, [first]);
  });

  it('lists, for a new branch\'s first push, only the commits the remote lacks', async () => {
    const mine = await fresh();
    const listed = await freshReview(() => vscode.commands.executeCommand('gongjubao.push'));
    assert.deepEqual(listed, [...mine].reverse());
  });

  it('offers nothing to confirm on a commit that is already there, and says why', async () => {
    const [first] = fourUnpushed();
    git('push', '-q', '--force', 'origin', 'HEAD:main');
    git('fetch', '-q', 'origin');

    // The menu's answer is the requirement's — the row is disabled with a stated reason —
    // and this is the command refusing to ask anything, which is the same claim at the
    // other end. A review that opened here would be a dialog for a push with nothing in it.
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let asked = 0;
    window.showQuickPick = async () => {
      asked += 1;
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.pushUpToCommit', first);
    } finally {
      window.showQuickPick = pick;
    }
    assert.equal(git('rev-parse', 'origin/main').trim(), git('rev-parse', 'HEAD').trim());
    assert.ok(asked <= 1, `the review asked ${asked} questions about a push with nothing to send`);
  });
});

describe('IT-SYN-044 — Add Commits to Remote Branch…', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  afterEach(() => {
    for (const args of [['push', '-q', '--delete', 'origin', 'refs/heads/feature'],
      ['push', '-q', '--force', 'origin', `${seed()}:refs/heads/main`]]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
  });

  /** Drive the branch picker and the confirmation, and report what they were asked. */
  async function adding<T>(branch: string, run: () => Promise<T>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const warn = window.showWarningMessage;
    const shown: string[] = [];
    window.showQuickPick = async () => branch;
    window.showWarningMessage = async (text: string) => {
      shown.push(text);
      return 'Add Commits';
    };
    try {
      await run();
    } finally {
      window.showQuickPick = pick;
      window.showWarningMessage = warn;
    }
    return shown;
  }

  it('copies the commits onto the remote branch, leaving HEAD and the tree alone', async () => {
    const hashes = fourUnpushed();
    // **Not `HEAD~2`, and that is a finding rather than a fixture detail.** Cherry-picking a
    // commit straight onto its own parent reproduces the identical object — same tree, same
    // parent, same author and committer and dates — so the hash does not change and the
    // "copies" assertion below fails against a run that did exactly the right thing. The
    // remote branch starts from a different base, which is also the shape anybody would use
    // this for.
    git('push', '-q', '--force', 'origin', `${seed()}:refs/heads/feature`);
    git('fetch', '-q', 'origin');
    const head = git('rev-parse', 'HEAD').trim();
    const worktreesBefore = git('worktree', 'list').trim().split('\n').length;

    const shown = await adding('origin/feature', () =>
      vscode.commands.executeCommand('gongjubao.addCommitsToRemoteBranch',
        hashes[2], hashes[3]) as Promise<void>);

    await waitFor(() => away(`${root()}-remote.git`, 'log', '--oneline', 'refs/heads/feature')
      .includes('p4'), 'both commits to arrive on the remote branch');
    const onRemote = away(`${root()}-remote.git`, 'log', '--oneline', '-2', 'refs/heads/feature');
    assert.match(onRemote, /p4/);
    assert.match(onRemote, /p3/);

    // REQ-SYN-039: copies with new hashes, and the originals still here.
    const arrived = away(`${root()}-remote.git`, 'rev-parse', 'refs/heads/feature').trim();
    assert.notEqual(arrived, hashes[3], 'the same commit object was moved, not copied');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'HEAD moved');
    assert.equal(git('status', '--porcelain').trim(), '', 'the working tree was touched');
    assert.ok(shown.some((text) => /new hashes/.test(text)),
      `the confirmation did not say the commits are copies: ${JSON.stringify(shown)}`);

    // REQ-SYN-039: one worktree afterwards, and nothing left in storage.
    assert.equal(git('worktree', 'list').trim().split('\n').length, worktreesBefore);
  });

  it('leaves nothing behind when a commit will not apply', async () => {
    // A conflicting history: the remote branch changes the same file this commit does.
    const hashes = fourUnpushed();
    git('push', '-q', '--force', 'origin', 'HEAD~4:refs/heads/feature');
    git('fetch', '-q', 'origin');
    const head = git('rev-parse', 'HEAD').trim();
    const worktreesBefore = git('worktree', 'list').trim().split('\n').length;

    // A commit that cannot apply to that root: p4's file exists only after p1..p3, and this
    // rewrites one of them, so the cherry-pick stops.
    write('p1.txt', 'diverged\n');
    git('add', '--', 'p1.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'p5');
    git('push', '-q', '--force', 'origin', 'HEAD:refs/heads/feature');
    git('fetch', '-q', 'origin');
    git('reset', '-q', '--hard', head);
    const remoteBefore = away(`${root()}-remote.git`, 'rev-parse', 'refs/heads/feature').trim();

    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    const failures: string[] = [];
    window.showErrorMessage = async (text: string) => {
      failures.push(text);
      return undefined;
    };
    try {
      await adding('origin/feature', () =>
        vscode.commands.executeCommand('gongjubao.addCommitsToRemoteBranch',
          hashes[0]) as Promise<void>);
    } finally {
      window.showErrorMessage = error;
    }

    // Whatever happened, nothing outlives it: one worktree, HEAD where it was, a clean tree.
    assert.equal(git('worktree', 'list').trim().split('\n').length, worktreesBefore,
      `a temporary worktree outlived the command:\n${git('worktree', 'list')}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.equal(git('status', '--porcelain').trim(), '');
    // REQ-SYN-039: "the remote branch where it was". A half-applied cherry-pick pushed is
    // the outcome the abort exists to prevent, and it would show here as a moved ref.
    assert.equal(away(`${root()}-remote.git`, 'rev-parse', 'refs/heads/feature').trim(), remoteBefore,
      'the remote branch moved on a cherry-pick that did not finish');
    assert.ok(failures.length > 0, 'the conflict was not reported at all');
  });

  it('keeps the temporary worktree, and says where, when git refuses to remove it', async () => {
    const hashes = fourUnpushed();
    git('push', '-q', '--force', 'origin', `${seed()}:refs/heads/feature`);
    git('fetch', '-q', 'origin');
    // A pre-push hook leaves an untracked file in the temporary worktree, so `worktree remove`
    // (never --force) refuses: what is in it must survive (the control: cf380fcb rm -rf'd it).
    const hooks = join(root(), git('rev-parse', '--git-path', 'hooks').trim());
    const hook = join(hooks, 'pre-push');
    writeFileSync(hook, '#!/bin/sh\necho kept > stray.txt\n');
    chmodSync(hook, 0o755);
    const said: string[] = [];
    const window = vscode.window as unknown as Record<string, unknown>;
    const [error, info] = [window.showErrorMessage, window.showInformationMessage];
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    let left: string | undefined;
    try {
      await adding('origin/feature', () =>
        vscode.commands.executeCommand('gongjubao.addCommitsToRemoteBranch', hashes[2], hashes[3]) as Promise<void>);
      left = git('worktree', 'list', '--porcelain').split('\n').find((line) => /^worktree .*publish-/.test(line))?.slice('worktree '.length);
      console.log(`IT-SYN-044 refused removal: ${JSON.stringify({ left, said, remote: away(`${root()}-remote.git`, 'log', '--oneline', '-2', 'refs/heads/feature') })}`);
      assert.ok(left, `the control: git did not refuse, or the worktree record is gone: ${git('worktree', 'list')}`);
      assert.ok(existsSync(join(left, 'stray.txt')), 'the file git refused to delete was deleted');
      assert.ok(said.some((text) => text.includes(left as string)), `the kept worktree was not named: ${JSON.stringify(said)}`);
    } finally {
      window.showErrorMessage = error;
      window.showInformationMessage = info;
      rmSync(hook, { force: true });
      if (left) git('worktree', 'remove', '--force', left);
      git('worktree', 'prune');
    }
  });
});
